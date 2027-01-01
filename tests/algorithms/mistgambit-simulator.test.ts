// tests/algorithms/mistgambit-simulator.test.ts
// 自建单轮同步结算器（algorithms/lib/mistgambit/sim.mjs）与真实引擎 simultaneousResolve.ts 的
// 差分测试：伤害/治疗方差置 0 时逐值对比回合结束状态（单位位置/HP/存活、总部、据点、
// 补给、回合号、统计/终局裁决）。覆盖：移动与占点、同格冲突与失败连锁、attackLock
// 锁定随动/脱逃、弧形治疗、部署与据点折扣、收入/维修、回合上限终局裁决、真实地图
// 多轮整轮差分（含 line/arc/部署/攻击/治疗等混合动作）。
import { describe, expect, it } from 'vitest';
import { getMapConfigForMode } from '../../src/config/loader.js';
import { createUnitFromConfig } from '../../src/state/store.js';
import { invalidateGameIndex } from '../../src/engine/gameIndex.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueHealAction, queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { EventBus } from '../../src/events/bus.js';
import { geometryFor } from '../../algorithms/lib/mistgambit/core.mjs';
import {
  createSimStateFromView, simulateRound,
} from '../../algorithms/lib/mistgambit/sim.mjs';
import { normalizeQueueAction } from '../../algorithms/lib/mistgambit/planner.mjs';
import mistgambit, { __internals } from '../../algorithms/builtin/mistgambit.mjs';
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { createFogGame, fogView, enqueue } from './mistgambit-fixtures.js';

function deterministicConfig(mapId: string, patch: (config: any) => void = () => {}) {
  const config = structuredClone(getMapConfigForMode(mapId, 'fog'));
  config.balance.damageVarianceRange = 0;
  config.balance.healVarianceRange = 0;
  patch(config);
  return config;
}

/** 测试专用全量快照：让模拟器获得与引擎相同的公开/统计初始状态（算法本身不使用它）。 */
function fullViewFromGame(game: any) {
  const turn = { ...game.turn };
  delete turn.resolvedRound;
  delete turn.skipGuard;
  return {
    id: game.id, mapId: game.mapId, phase: game.phase, winner: game.winner,
    map: {
      grid: game.map.grid, orientation: game.map.orientation, radius: game.map.radius,
      terrainCells: game.map.terrainCells.map((c: any) => ({ ...c })),
      cells: game.cells.map((c: any) => ({ ...c })), id: game.mapId,
    },
    cells: game.cells.map((c: any) => ({ ...c })),
    units: game.units.map((u: any) => ({ ...u })),
    headquarters: Object.fromEntries(
      Object.entries(game.headquarters).map(([k, h]: [string, any]) => [k, { ...h }]),
    ),
    controlPoints: game.controlPoints.map((p: any) => ({ ...p })),
    players: Object.fromEntries(Object.entries(game.players).map(([k, p]: [string, any]) => [k, {
      status: p.status, name: p.name, turnOrder: p.turnOrder,
      stats: p.stats ? { ...p.stats } : undefined,
    }])),
    resources: structuredClone(game.resources),
    turn, config: game.config,
    plan: { queues: {}, myQueue: [], committed: [] },
    fog: {
      enabled: true, revealed: true,
      visibleCells: game.cells.map((c: any) => `${c.q},${c.r}`),
      lastSeen: [],
    },
    artillery: null,
  };
}

function normalizeQueue(queue: any[]) {
  return queue.map((action: any) => normalizeQueueAction(action)).filter(Boolean);
}

function commitAll(game: any) {
  const bus = new EventBus();
  for (const seat of game.turn.turnOrder) {
    if (game.phase !== 'active') break;
    if (game.players[seat]?.status !== 'active') continue;
    if ((game.plan?.committed ?? []).includes(seat)) continue;
    const result = commitAndMaybeResolve(game, bus, seat);
    if (!result.ok) throw new Error(`commit failed ${JSON.stringify(result)}`);
  }
}

function compareStates(label: string, game: any, gameBefore: any, simResult: any) {
  const sim = simResult.state;
  const issues: string[] = [];
  const beforeIds = new Set((gameBefore?.units ?? []).map((u: any) => u.id));
  if (game.turn.roundNumber !== sim.round) {
    issues.push(`round engine=${game.turn.roundNumber} sim=${sim.round}`);
  }
  for (const oldUnit of gameBefore?.units ?? []) {
    const unitId = oldUnit.id;
    const engineUnit = game.units.find((u: any) => u.id === unitId);
    const simUnit = sim.unitById.get(unitId);
    if (!simUnit) { issues.push(`sim missing unit ${unitId}`); continue; }
    if (engineUnit) {
      const engineAlive = engineUnit.alive !== false && engineUnit.hp > 0 && engineUnit.owner === oldUnit.owner;
      const simAlive = simUnit.alive && (simUnit.hp ?? 0) > 0;
      if (engineAlive !== simAlive) issues.push(`alive ${unitId} engine=${engineAlive}/${engineUnit.hp} sim=${simAlive}/${simUnit.hp}`);
      if (engineUnit.q !== simUnit.q || engineUnit.r !== simUnit.r) {
        issues.push(`pos ${unitId} engine=${engineUnit.q},${engineUnit.r} sim=${simUnit.q},${simUnit.r}`);
      }
      if (Number(engineUnit.hp) !== Number(simUnit.hp)) {
        issues.push(`hp ${unitId} engine=${engineUnit.hp} sim=${simUnit.hp}`);
      }
    } else {
      // 引擎在被淘汰时会从 units 数组移除该玩家单位；模拟器只标 alive=false。
      const simAlive = simUnit.alive && (simUnit.hp ?? 0) > 0;
      if (simAlive) issues.push(`unit removed in engine but alive in sim ${unitId}`);
    }
  }
  // 新部署单位：引擎用 UUID，模拟器用 sim_*；按 (owner,type,q,r,hp) 多重集对比。
  const keyOf = (u: any) => `${u.owner}|${u.type}|${u.q},${u.r}|${Number(u.hp)}`;
  const engineNew = game.units.filter((u: any) => !beforeIds.has(u.id) && (u.alive !== false && u.hp > 0))
    .map(keyOf).sort();
  const simNew = sim.units.filter((u: any) => !beforeIds.has(u.id) && u.alive && u.hp > 0)
    .map(keyOf).sort();
  if (JSON.stringify(engineNew) !== JSON.stringify(simNew)) {
    issues.push(`deployed mismatch engine=${JSON.stringify(engineNew)} sim=${JSON.stringify(simNew)}`);
  }
  for (const [id, hq] of Object.entries(game.headquarters) as [string, any][]) {
    const simHq = sim.hqs[id];
    if (!simHq) { issues.push(`sim missing hq ${id}`); continue; }
    if (simHq.alive !== (hq.alive !== false && hq.hp > 0 && game.players[id]?.status === 'active')) {
      // 玩家被淘汰时引擎可能保留 hq 对象并标 alive=false/hp=0
      if (hq.alive !== false && (hq.hp ?? 0) > 0) {
        issues.push(`hq alive ${id} engine=${hq.alive}/${hq.hp} sim=${simHq.alive}/${simHq.hp}`);
      }
    }
    if (Number(simHq.hp) !== Number(hq.hp)) {
      issues.push(`hq hp ${id} engine=${hq.hp} sim=${simHq.hp}`);
    }
    if (simHq.alive !== (hq.alive !== false)) {
      issues.push(`hq alive flag ${id} engine=${hq.alive} sim=${simHq.alive}`);
    }
  }
  for (const cp of game.controlPoints) {
    const simCp = sim.cps.find((c: any) => c.id === cp.id);
    if (!simCp || simCp.owner !== (cp.owner ?? null)) {
      issues.push(`cp ${cp.id} engine=${cp.owner ?? null} sim=${simCp?.owner ?? '<missing>'}`);
    }
  }
  for (const [id, res] of Object.entries(game.resources) as [string, any][]) {
    const simSupply = sim.resources[id]?.supplies ?? -99999;
    if (simSupply !== res.supplies) issues.push(`supplies ${id} engine=${res.supplies} sim=${simSupply}`);
  }
  for (const [id, player] of Object.entries(game.players) as [string, any][]) {
    const simStatus = sim.status[id];
    if (simStatus !== player.status) issues.push(`status ${id} engine=${player.status} sim=${simStatus}`);
    const engineStats = player.stats ?? {};
    const simStats = sim.stats[id] ?? {};
    for (const key of ['controlHold', 'controlHoldRounds', 'headquartersDamage', 'killValue', 'unitsDestroyed']) {
      if (Number(engineStats[key] ?? 0) !== Number(simStats[key] ?? 0)) {
        issues.push(`stats ${id}.${key} engine=${engineStats[key] ?? 0} sim=${simStats[key] ?? 0}`);
      }
    }
  }
  if (issues.length > 0) {
    throw new Error(`${label} 模拟器与真实引擎不一致（${issues.length} 项）：\n${issues.slice(0, 25).join('\n')}`);
  }
}

function setupCrafted(mapId: string, seed: number, units: Array<{ owner: string; type: string; q: number; r: number; hp?: number }>, configPatch?: (config: any) => void) {
  const config = deterministicConfig(mapId, configPatch);
  const game = createFogGame(mapId, 2, seed, 'mistgambit-simdiff', config);
  game.units = units.map((spec, index) => {
    const unit = createUnitFromConfig(game.config, spec.owner as any, spec.type as any, spec.q, spec.r);
    unit.id = `crafted_${spec.owner}_${spec.type}_${index}`;
    if (spec.hp !== undefined) unit.hp = spec.hp;
    return unit;
  });
  invalidateGameIndex(game);
  return game;
}

function resolveAndCompare(label: string, game: any) {
  const initialView = fullViewFromGame(game);
  const geometry = geometryFor(initialView);
  const initialSim = createSimStateFromView(initialView, geometry);
  const plans: Record<string, any[]> = {};
  for (const seat of game.turn.turnOrder) {
    const queue = game.plan?.queues?.[seat] ?? [];
    if (queue.length > 0) plans[seat] = normalizeQueue(queue);
  }
  const before = fullViewFromGame(game);
  commitAll(game);
  const result = simulateRound(initialSim, plans);
  compareStates(label, game, before, result);
  return { game, result };
}

describe('mistgambit 模拟器差分', () => {
  it('移动 + 两次移动占点 + 轮末占领/收入/维修与真实引擎一致', () => {
    const game = setupCrafted('fog-harbor', 11, [
      { owner: 'player_a', type: 'scout', q: 7, r: 0 },
      { owner: 'player_a', type: 'infantry', q: 7, r: 1, hp: 40 },
      { owner: 'player_b', type: 'infantry', q: -7, r: 0 },
    ]);
    const scout = game.units.find((u: any) => u.owner === 'player_a' && u.type === 'scout');
    const inf = game.units.find((u: any) => u.owner === 'player_a' && u.type === 'infantry');
    const enemy = game.units.find((u: any) => u.owner === 'player_b');
    expect(queueMoveAction(game, 'player_a', scout.id, 5, 0).ok).toBe(true);
    expect(queueMoveAction(game, 'player_a', scout.id, 4, -1).ok).toBe(true); // 占 forward_base
    expect(queueMoveAction(game, 'player_a', inf.id, 6, 2).ok).toBe(true);
    expect(queueMoveAction(game, 'player_b', enemy.id, -5, 0).ok).toBe(true);
    resolveAndCompare('move/capture', game);
  });

  it('同一目的格双方移动 destination_conflict，后续动作按 previous_action_failed 连锁作废', () => {
    const game = setupCrafted('fog-harbor', 12, [
      { owner: 'player_a', type: 'scout', q: 1, r: 0 },
      { owner: 'player_b', type: 'scout', q: -1, r: 0 },
      { owner: 'player_b', type: 'infantry', q: -6, r: 0 },
    ]);
    const scoutA = game.units.find((u: any) => u.owner === 'player_a');
    const scoutB = game.units.find((u: any) => u.owner === 'player_b' && u.type === 'scout');
    expect(queueMoveAction(game, 'player_a', scoutA.id, 0, 0).ok).toBe(true);
    expect(queueMoveAction(game, 'player_b', scoutB.id, 0, 0).ok).toBe(true);
    expect(queueMoveAction(game, 'player_a', scoutA.id, 2, 0).ok).toBe(true); // 依赖上一步移动的投影
    resolveAndCompare('destination-conflict/cascade', game);
  });

  it('attackLock：锁定计划时目标格上的敌军，目标移动后在射程内仍命中、逃出射程落空', () => {
    // 命中随动
    let game = setupCrafted('fog-harbor', 13, [
      { owner: 'player_a', type: 'ranger', q: 0, r: 0 },
      { owner: 'player_b', type: 'infantry', q: 2, r: 0 },
    ]);
    let ranger = game.units.find((u: any) => u.owner === 'player_a');
    let target = game.units.find((u: any) => u.owner === 'player_b');
    expect(queueAttackAction(game, 'player_a', ranger.id, target.q, target.r).ok).toBe(true);
    expect(queueMoveAction(game, 'player_b', target.id, 1, -1).ok).toBe(true);
    let { game: g1 } = resolveAndCompare('attackLock-follow', game);
    expect(g1.units.find((u: any) => u.id === target.id).hp).toBeLessThan(90);

    // 逃出射程落空
    game = setupCrafted('fog-harbor', 14, [
      { owner: 'player_a', type: 'ranger', q: 0, r: 0 },
      { owner: 'player_b', type: 'infantry', q: 2, r: 0 },
    ]);
    ranger = game.units.find((u: any) => u.owner === 'player_a');
    target = game.units.find((u: any) => u.owner === 'player_b');
    expect(queueAttackAction(game, 'player_a', ranger.id, target.q, target.r).ok).toBe(true);
    expect(queueMoveAction(game, 'player_b', target.id, 4, 0).ok).toBe(true); // 射程 3 之外
    const { game: g2 } = resolveAndCompare('attackLock-escape', game);
    expect(g2.units.find((u: any) => u.id === target.id).hp).toBe(90);
  });

  it('弧形治疗：覆盖相邻多格友军，先治疗后承伤', () => {
    const game = setupCrafted('fog-harbor', 15, [
      { owner: 'player_a', type: 'support', q: 0, r: 0 },
      { owner: 'player_a', type: 'infantry', q: 1, r: 0, hp: 30 },
      { owner: 'player_a', type: 'infantry', q: 0, r: 1, hp: 40 },
      { owner: 'player_b', type: 'ranger', q: -2, r: 0 },
    ]);
    const support = game.units.find((u: any) => u.owner === 'player_a' && u.type === 'support');
    const allyA = game.units.find((u: any) => u.owner === 'player_a' && u.q === 1 && u.r === 0);
    const allyB = game.units.find((u: any) => u.owner === 'player_a' && u.q === 0 && u.r === 1);
    const enemyRanger = game.units.find((u: any) => u.owner === 'player_b');
    expect(queueHealAction(game, 'player_a', support.id, 1, 0).ok).toBe(true);
    // ranger 射程 3，从 (-2,0) 打 (1,0) 的步兵；同一步治疗先结算
    expect(queueAttackAction(game, 'player_b', enemyRanger.id, 1, 0).ok).toBe(true);
    const { game: resolved } = resolveAndCompare('arc-heal-before-damage', game);
    expect(resolved.units.find((u: any) => u.id === allyA.id).hp).toBe(30 + 20 - (38 - 7));
    expect(resolved.units.find((u: any) => u.id === allyB.id).hp).toBe(40 + 20);
  });

  it('部署：据点折扣、到达判定、空投部队本回合不能行动且下回合收入正确', () => {
    const game = createFogGame('dual-lanes', 2, 16, 'mistgambit-simdiff', deterministicConfig('dual-lanes'));
    const cp = game.controlPoints.find((p: any) => p.kind === 'forward_base' && p.q < 0);
    cp.owner = 'player_a';
    const res = queueDeployAction(game, 'player_a', 'infantry', cp.id, cp.q + 1, cp.r);
    expect(res.ok).toBe(true);
    // 若无折扣，40 补给买不起两辆步兵；有 8 折每辆 37，80 恰好两辆（起点 HQ 无折扣不满足）
    const res2 = queueDeployAction(game, 'player_a', 'scout', cp.id, cp.q - 1, cp.r);
    expect(res2.ok).toBe(true);
    expect(queueWaitAction(game, 'player_a').ok).toBe(true);
    resolveAndCompare('deploy-discount', game);
  });

  it('回合上限裁决：第 1 轮结束触发 turn_limit_score，终局 winner/reason/分数逐项一致', () => {
    const game = setupCrafted('fog-harbor', 17, [
      { owner: 'player_a', type: 'scout', q: 5, r: 0 },
      { owner: 'player_b', type: 'scout', q: -5, r: 0 },
    ], config => { config.balance.maxTurns = 1; });
    const scoutA = game.units.find((u: any) => u.owner === 'player_a');
    const scoutB = game.units.find((u: any) => u.owner === 'player_b');
    // A 移动并占领东侧 forward_base；B 向北移动不占点 → A 在裁决中领先。
    expect(queueMoveAction(game, 'player_a', scoutA.id, 4, -1).ok).toBe(true);
    expect(queueMoveAction(game, 'player_b', scoutB.id, -6, 0).ok).toBe(true);
    const initialView = fullViewFromGame(game);
    const initialSim = createSimStateFromView(initialView, geometryFor(initialView));
    const plans = {
      player_a: [{ type: 'move', payload: { unitId: scoutA.id, q: 4, r: -1 } }],
      player_b: [{ type: 'move', payload: { unitId: scoutB.id, q: -6, r: 0 } }],
    };
    const before = fullViewFromGame(game);
    commitAll(game);
    const simResult = simulateRound(initialSim, plans);
    compareStates('turn-limit', game, before, simResult);
    expect(simResult.terminal).toBe(true);
    expect(game.phase).toBe('game_over');
    expect(simResult.reason).toBe(game.result.reason);
    expect(simResult.winner).toBe(game.winner);
    expect(simResult.reason).toBe('turn_limit_score');
    const engineScores = Object.fromEntries(
      Object.entries(game.result.scores).map(([id, score]: [string, any]) => [id, score.total]),
    );
    for (const [id, score] of Object.entries(simResult.finalScores) as [string, any][]) {
      expect(Math.round(score.total * 1000) / 1000).toBe(Math.round(engineScores[id] * 1000) / 1000);
    }
  });

  it('真实地图整轮差分：算法双方实际计划（方差 0）在 fog-harbor / dual-lanes / standoff 3p 与引擎逐轮一致', async () => {
    const configs = [
      { mapId: 'fog-harbor', players: 2, seed: 701, rounds: 3 },
      { mapId: 'dual-lanes', players: 2, seed: 702, rounds: 3 },
      { mapId: 'standoff', players: 3, seed: 703, rounds: 2 },
    ];
    for (const spec of configs) {
      const game = createFogGame(spec.mapId, spec.players, spec.seed, 'mistgambit-simdiff',
        deterministicConfig(spec.mapId));
      __internals.clearMemory();
      for (let round = 0; round < spec.rounds && game.phase === 'active'; round++) {
        // 先用算法真实计划（只拿到玩家视角投影）
        for (const seat of game.turn.turnOrder) {
          if (game.phase !== 'active' || game.players[seat]?.status !== 'active') continue;
          for (let step = 0; step < game.config.balance.actionsPerTurn + 2; step++) {
            if (game.phase !== 'active') break;
            if ((game.plan?.committed ?? []).includes(seat)) break;
            const action = await mistgambit.decide(fogView(game, seat), utils, {
              owner: seat, decisionSeed: spec.seed + round * 131,
            });
            if (!action) break;
            const res = enqueue(game, seat, action);
            expect(res.ok, `${spec.mapId} round${round} ${seat} ${action.type} ${(res as any).code}`).toBe(true);
          }
        }
        if (game.phase !== 'active') break;
        const initialView = fullViewFromGame(game);
        const initialSim = createSimStateFromView(initialView, geometryFor(initialView));
        const plans: Record<string, any[]> = {};
        for (const seat of game.turn.turnOrder) {
          const queue = game.plan?.queues?.[seat] ?? [];
          if (queue.length > 0) plans[seat] = normalizeQueue(queue);
        }
        const before = fullViewFromGame(game);
        commitAll(game);
        const simResult = simulateRound(initialSim, plans);
        compareStates(`${spec.mapId}#${round}`, game, before, simResult);
      }
    }
  }, 120_000);
});
