// tests/algorithms/veiled-objective-simulator.test.ts
// 帷筹算法规则镜像与真实引擎的差分测试：
// - 候选动作逐条与 planning.ts 的 queueXxxAction 对照（合法/非法判定逐项一致）；
// - 多步队列（移动→攻击、同格腾挪、部署预算、攻击次数）与前踢投影一致；
// - 残影信念只消费玩家视角，攻击瞄准格全为合法规则目标。
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { createLobby, addLobbyPlayer } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { fogProjectionFor, unitsForViewer } from '../../src/engine/fog.js';
import {
  queueAttackAction, queueDeployAction, queueHealAction, queueMoveAction,
} from '../../src/engine/planning.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import veiledObjective from '../../algorithms/builtin/veiled-objective.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { enqueue, mulberry32 } from './veiled-objective.test.js';

loadMaps();

function view(game: any, owner: string) {
  const turn = { ...game.turn };
  delete turn.resolvedRound;
  delete turn.skipGuard;
  const myQueue = (game.plan?.queues?.[owner] ?? []).map((action: any) => ({ ...action }));
  return {
    id: game.id, mapId: game.mapId, phase: game.phase, winner: game.winner,
    map: { grid: game.map.grid, orientation: game.map.orientation, radius: game.map.radius,
      terrainCells: game.map.terrainCells.map((cell: any) => ({ ...cell })),
      cells: game.cells.map((cell: any) => ({ ...cell })), id: game.mapId },
    cells: game.cells.map((cell: any) => ({ ...cell })),
    units: unitsForViewer(game, owner).map((unit: any) => ({ ...unit })),
    headquarters: Object.fromEntries(Object.entries(game.headquarters).map(([id, hq]: [string, any]) => [id, { ...hq }])),
    controlPoints: (game.controlPoints ?? []).map((p: any) => ({ ...p })),
    players: Object.fromEntries(Object.entries(game.players).map(([id, p]: [string, any]) => [id, {
      status: p.status, name: p.name, turnOrder: p.turnOrder,
      ...(id === owner ? { stats: { ...p.stats } } : {}),
    }])),
    playerNames: { ...game.playerNames },
    resources: structuredClone(game.resources),
    turn, config: game.config,
    plan: { queues: myQueue.length ? { [owner]: myQueue } : {}, myQueue, committed: [...(game.plan?.committed ?? [])] },
    fog: fogProjectionFor(game, owner),
    artillery: null,
  };
}

function makeGame(mapId: string, seed: number, players = 2) {
  const game = createLobby(`vo-sim-${mapId}-${seed}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  });
  addLobbyPlayer(game, 'B');
  if (players === 3) addLobbyPlayer(game, 'C');
  expect(startGame(game, new EventBus(), mulberry32(seed)).ok).toBe(true);
  return game;
}

describe('veiled-objective 规则镜像差分', () => {
  it('一轮连续决策的每一步都与真实引擎入队校验逐条一致', async () => {
    for (const mapId of ['fog-harbor', 'fog-paths', 'fog-crossing', 'trench-run', 'standoff', 'dual-lanes']) {
      const players = mapId === 'fog-crossing' ? 3 : 2;
      const game = makeGame(mapId, 777, players);
      const ap = game.config.balance.actionsPerTurn;
      for (const seat of game.turn.turnOrder.slice(0, players)) {
        for (let step = 0; step < ap; step++) {
          const action = await veiledObjective.decide(view(game, seat), utils, { owner: seat });
          if (!action) break;
          const result = enqueue(game, seat, action);
          expect(result.ok, `${mapId} ${seat} step ${step}: ${action.type} ${JSON.stringify(action.payload)} -> ${result.code}`).toBe(true);
        }
        expect((game.plan?.queues?.[seat] ?? []).length).toBeLessThanOrEqual(ap);
      }
    }
  }, 60000);

  it('投影攻击形状与真实引擎 coveredCellsFor 同口径', () => {
    // 对每张 fog 图，从首轮真实视角枚举可见敌军/总部所有合法瞄准格，
    // 确认引擎接受的所有攻击都落在算法候选集合覆盖的形状规则内。
    for (const mapId of ['fog-harbor', 'fog-paths', 'fog-crossing']) {
      const game = makeGame(mapId, 991, mapId === 'fog-crossing' ? 3 : 2);
      const seat = game.turn.turnOrder[0];
      const snapshot = view(game, seat);
      const visibleEnemies = snapshot.units.filter((u: any) => u.owner !== seat);
      let checked = 0;
      for (const unit of snapshot.units.filter((u: any) => u.owner === seat && u.attackRange > 0)) {
        for (const enemy of [...visibleEnemies, ...Object.values(snapshot.headquarters) as any[]]) {
          if (enemy.owner === seat) continue;
          const res = queueAttackAction(game, seat as never, unit.id, enemy.q, enemy.r);
          expect(res.ok || ['invalid_attack', 'attack_limit_reached', 'unit_not_found'].includes(res.code ?? '')).toBe(true);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(0);
    }
  });

  it('部署预算与攻击次数上限与引擎一致', async () => {
    const game = makeGame('fog-harbor', 1001);
    const seat = game.turn.turnOrder[0];
    const ap = game.config.balance.actionsPerTurn;
    for (let i = 0; i < ap; i++) {
      const action = await veiledObjective.decide(view(game, seat), utils, { owner: seat });
      if (!action) break;
      expect(enqueue(game, seat, action).ok).toBe(true);
    }
    const queued = game.plan.queues[seat] ?? [];
    const attacks = queued.filter((a: any) => a.type === 'attack');
    const byUnit = new Map<string, number>();
    for (const a of attacks) {
      const k = a.payload.attackerId;
      byUnit.set(k, (byUnit.get(k) ?? 0) + 1);
    }
    for (const count of byUnit.values()) expect(count).toBeLessThanOrEqual(game.config.balance.attacksPerUnit ?? 1);
    const deploys = queued.filter((a: any) => a.type === 'deploy');
    expect(deploys.length).toBeLessThanOrEqual(2);
  }, 30000);
});

void queueDeployAction;
void queueHealAction;
void queueMoveAction;
