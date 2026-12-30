// tests/algorithms/veiled-objective.test.ts
// 帷筹算法（veiled-objective）的接口边界、信息公平、动作合法性与性能压力测试。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobby } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDemolishAction, queueDeployAction,
  queueHealAction, queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { fogProjectionFor, unitsForViewer } from '../../src/engine/fog.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import veiledObjective from '../../algorithms/builtin/veiled-objective.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';

loadMaps();

const key = (pos: { q: number; r: number }) => `${pos.q},${pos.r}`;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 与 sanitizeGameForResponse 的 fog 玩家分支同口径的视角快照。 */
function view(game: any, owner: string) {
  const turn = { ...game.turn };
  delete turn.resolvedRound;
  delete turn.skipGuard;
  const myQueue = (game.plan?.queues?.[owner] ?? []).map((action: any) => ({ ...action }));
  return {
    id: game.id, mapId: game.mapId, phase: game.phase, winner: game.winner,
    rules: game.rules,
    map: {
      grid: game.map.grid, orientation: game.map.orientation, radius: game.map.radius,
      terrainCells: game.map.terrainCells.map((cell: any) => ({ ...cell })),
      cells: game.cells.map((cell: any) => ({ ...cell })),
      id: game.mapId,
    },
    cells: game.cells.map((cell: any) => ({ ...cell })),
    units: unitsForViewer(game, owner).map((unit: any) => ({ ...unit })),
    headquarters: Object.fromEntries(
      Object.entries(game.headquarters).map(([id, hq]: [string, any]) => [id, { ...hq }]),
    ),
    controlPoints: (game.controlPoints ?? []).map((point: any) => ({ ...point })),
    players: Object.fromEntries(
      Object.entries(game.players).map(([id, player]: [string, any]) => [id, {
        status: player.status, name: player.name, turnOrder: player.turnOrder,
        ...(id === owner ? { stats: { ...player.stats } } : {}),
      }]),
    ),
    playerNames: { ...game.playerNames },
    resources: structuredClone(game.resources),
    turn,
    config: game.config,
    plan: {
      queues: myQueue.length > 0 ? { [owner]: myQueue } : {},
      myQueue,
      committed: [...(game.plan?.committed ?? [])],
    },
    fog: fogProjectionFor(game, owner),
    artillery: null,
  };
}

export function enqueue(game: any, owner: string, action: any) {
  const p = action.payload ?? {};
  switch (action.type) {
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner as never, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner as never);
    default: return { ok: false as const, code: 'unknown_action', message: action.type };
  }
}

export function makeGame(mapId: string, players: number, seed: number, mode = 'fog') {
  const game = createLobby(`vo-${mapId}-${seed}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  }, mode);
  for (let index = 1; index < players; index++) {
    expect(addLobbyPlayer(game, `P${index}`)).not.toBeNull();
  }
  expect(startGame(game, new EventBus(), mulberry32(seed)).ok).toBe(true);
  return game;
}

export { view, mulberry32 };

interface PlayResult {
  illegal: string[];
  actions: number;
  attacks: { owner: string; q: number; r: number; allowed: Set<string> }[];
  rounds: number;
  finished: boolean;
  perSeat: Record<string, number>;
  maxQueue: number;
  actionLimit: number;
  decideMs: number[];
}

export async function play(mapId: string, players: number, seed: number, maxRounds = Infinity, mode = 'fog'): Promise<PlayResult> {
  const game = makeGame(mapId, players, seed, mode);
  const illegal: string[] = [];
  const attacks: PlayResult['attacks'] = [];
  const perSeat: Record<string, number> = {};
  const decideMs: number[] = [];
  let actions = 0;
  let passes = 0;
  let maxQueue = 0;
  const ap = game.config.balance.actionsPerTurn;

  while (game.phase === 'active' && passes++ < 500) {
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;

      for (let step = 0; step < ap + 2; step++) {
        if (game.phase !== 'active') break;
        if ((game.plan?.committed ?? []).includes(seat)) break;
        const snapshot = view(game, seat);
        const allowed = new Set<string>();
        for (const unit of snapshot.units) {
          if (unit.alive && unit.owner !== seat) allowed.add(key(unit));
        }
        for (const hq of Object.values(snapshot.headquarters) as any[]) {
          if (hq.alive && hq.owner !== seat) allowed.add(key(hq));
        }
        for (const sighting of snapshot.fog.lastSeen) allowed.add(key(sighting));

        const t0 = performance.now();
        const action = await veiledObjective.decide(snapshot, utils, { owner: seat });
        decideMs.push(performance.now() - t0);
        if (!action) break;
        if (action.type === 'attack') {
          if (!allowed.has(key(action.payload))) {
            illegal.push(`${seat}:attack_unpriced:${key(action.payload)}`);
            break;
          }
          attacks.push({ owner: seat, ...action.payload, allowed });
        }
        const result = enqueue(game, seat, action);
        if (!result.ok) {
          illegal.push(`${seat}:${action.type}:${result.code ?? 'unknown'}`);
          break;
        }
        actions++;
        perSeat[seat] = (perSeat[seat] ?? 0) + 1;
        maxQueue = Math.max(maxQueue, game.plan?.queues?.[seat]?.length ?? 0);
      }
    }

    if (game.phase !== 'active') break;
    if (game.turn.roundNumber > maxRounds) break;

    const roundBefore = game.turn.roundNumber;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, new EventBus(), seat);
      if (!committed.ok) {
        illegal.push(`${seat}:commit:${committed.code ?? 'unknown'}`);
        break;
      }
      if (game.turn.roundNumber !== roundBefore) break;
    }
  }

  return {
    illegal, actions, attacks,
    rounds: game.turn.roundNumber,
    finished: game.phase === 'game_over',
    perSeat, maxQueue, actionLimit: ap, decideMs,
  };
}

describe('veiled-objective 接口与信息公平', () => {
  it('只在 fog 模式、进行中、未提交且有行动点时决策', async () => {
    const game = makeGame('fog-harbor', 2, 11);
    const seat = game.turn.turnOrder[0];
    const nonFog = view(game, seat);
    nonFog.config = { ...nonFog.config, mode: 'standard' };
    expect(await veiledObjective.decide(nonFog, utils, { owner: seat })).toBeNull();
    expect(await veiledObjective.decide(view(game, seat), utils, {})).toBeNull();
    game.plan.committed.push(seat);
    expect(await veiledObjective.decide(view(game, seat), utils, { owner: seat })).toBeNull();
    game.plan.committed.pop();
    const ap = game.config.balance.actionsPerTurn;
    game.plan.queues[seat] = [];
    for (let i = 0; i < ap; i++) game.plan.queues[seat].push({ id: `q${i}`, type: 'wait', payload: {} });
    expect(await veiledObjective.decide(view(game, seat), utils, { owner: seat })).toBeNull();
  });

  it('同一视角两次决策完全一致（确定性，无隐藏随机源）', async () => {
    const game = makeGame('fog-harbor', 2, 12);
    const seat = game.turn.turnOrder[0];
    const first = await veiledObjective.decide(view(game, seat), utils, { owner: seat });
    const second = await veiledObjective.decide(view(game, seat), utils, { owner: seat });
    expect(first).toEqual(second);
    expect(first).toBeTruthy();
  });

  it('只读投影：源码不触碰全量/旁路接口', () => {
    const source = readFileSync('algorithms/builtin/veiled-objective.mjs', 'utf8');
    for (const forbidden of [
      'unitsForViewer', 'allUnitsForFullView', 'fogProjectionFor', 'getGameIndex',
      'rngState', 'spectatorToken', 'tokens', 'idempotency', 'viewerVision',
    ]) {
      expect(source, `must not reference ${forbidden}`).not.toContain(forbidden);
    }
    expect(source).toContain('game.units');
  });

  it('隐藏敌军不出现在玩家视角，盲射只瞄准可见敌军/公开总部/残影格', async () => {
    const result = await play('fog-crossing', 3, 33, 6);
    expect(result.illegal).toEqual([]);
    expect(result.attacks.length).toBeGreaterThan(0);
    for (const attack of result.attacks) {
      expect(attack.allowed.has(key(attack)), `${attack.owner} aimed at ${key(attack)}`).toBe(true);
    }
  }, 60000);

  it('残影不当作活单位，揭雾后停止残影盲射', async () => {
    const config = {
      mode: 'fog',
      units: {
        scout: { hp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, cost: 42, canCapture: true },
      },
      balance: { actionsPerTurn: 6, attacksPerUnit: 1, minimumDamage: 1, controlPointTypes: {} },
      fog: { vision: { scout: 4 }, revealFromRound: null },
    };
    const build = (revealed: boolean) => ({
      id: 'synthetic', mapId: 'synthetic', phase: 'active', winner: null,
      map: { grid: 'hex', orientation: 'pointy', radius: 2, terrainCells: [],
        cells: [{ q: 0, r: 0, terrain: 'plain' }, { q: 1, r: 0, terrain: 'plain' }] },
      cells: [{ q: 0, r: 0, terrain: 'plain' }, { q: 1, r: 0, terrain: 'plain' }],
      units: [{ id: 's1', owner: 'player_a', type: 'scout', q: 0, r: 0,
        hp: 60, maxHp: 60, defense: 4, attack: 16, moveRange: 3, attackRange: 1, canCapture: true, alive: true }],
      headquarters: {}, controlPoints: [],
      players: { player_a: { status: 'active' }, player_b: { status: 'active' } },
      playerNames: { player_a: 'A', player_b: 'B' },
      resources: { player_a: { supplies: 0 }, player_b: { supplies: 0 } },
      turn: { roundNumber: 1, phase: 'active', actionsUsed: 0, turnOrder: ['player_a', 'player_b'],
        currentPlayerId: null, currentOwner: null, actedThisRound: [] },
      config,
      plan: { queues: {}, myQueue: [], committed: [] },
      fog: { enabled: true, revealed, visibleCells: ['0,0'], lastSeen: [{
        unitId: 'ghost', owner: 'player_b', type: 'ranger',
        q: 1, r: 0, hp: 40, maxHp: 68, seenRound: 1,
      }] },
      artillery: null,
    });
    expect(await veiledObjective.decide(build(false), utils, { owner: 'player_a' })).toEqual({
      type: 'attack', payload: { attackerId: 's1', q: 1, r: 0 },
    });
    expect(await veiledObjective.decide(build(true), utils, { owner: 'player_a' })).toBeNull();
  });
});

describe('veiled-objective 动作合法性与整局', () => {
  it.each([
    ['fog-harbor', 2, 21],
    ['fog-paths', 2, 22],
    ['fog-crossing', 3, 23],
    ['trench-run', 2, 24],
    ['standoff', 2, 25],
    ['dual-lanes', 2, 26],
  ] as const)('%s %ip 整轮零非法且队列不超行动点', async (mapId, players, seed) => {
    const result = await play(mapId, players, seed, 2);
    expect(result.illegal).toEqual([]);
    expect(result.actions).toBeGreaterThan(0);
    expect(result.maxQueue).toBeLessThanOrEqual(result.actionLimit);
    for (const seat of Object.keys(result.perSeat)) expect(result.perSeat[seat]).toBeGreaterThan(0);
  }, 60000);

  it('全部 fog 地图二人/三人整局完赛且零非法', async () => {
    for (const [mapId, players, seed] of [
      ['fog-harbor', 2, 31], ['fog-paths', 2, 32], ['fog-crossing', 3, 33],
      ['trench-run', 2, 34], ['standoff', 2, 35], ['dual-lanes', 2, 36],
    ] as const) {
      const result = await play(mapId, players, seed);
      expect(result.illegal, `${mapId} ${players}p`).toEqual([]);
      expect(result.finished, `${mapId} ${players}p`).toBe(true);
      expect(result.rounds).toBeGreaterThan(3);
    }
  }, 180000);

  it('性能压力：所有决策耗时不超过 100ms（含多人/大图/复杂战斗）', async () => {
    const allMs: number[] = [];
    for (const [mapId, players, seed] of [
      ['fog-harbor', 2, 41], ['fog-paths', 2, 42], ['fog-crossing', 3, 43],
      ['standoff', 3, 44], ['standoff', 6, 45], ['trench-run', 2, 46],
    ] as const) {
      const result = await play(mapId, players, seed, 6);
      expect(result.illegal).toEqual([]);
      allMs.push(...result.decideMs);
    }
    expect(allMs.length).toBeGreaterThan(100);
    const sorted = allMs.slice().sort((a, b) => a - b);
    const p = (q: number) => sorted[Math.floor(q * (sorted.length - 1))];
    console.log(`[veiled-objective perf] n=${allMs.length} p50=${p(0.5).toFixed(2)}ms p90=${p(0.9).toFixed(2)}ms p95=${p(0.95).toFixed(2)}ms p99=${p(0.99).toFixed(2)}ms max=${sorted.at(-1)!.toFixed(2)}ms`);
    expect(sorted.at(-1)!).toBeLessThan(100);
  }, 180000);
});
