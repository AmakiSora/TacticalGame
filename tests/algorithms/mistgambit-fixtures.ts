// tests/algorithms/mistgambit-fixtures.ts
// mistgambit 测试共用的真实引擎对局夹具：迷雾玩家视角投影与 fog-selfplay.mjs 同口径
// （units=unitsForViewer 只含己方+视野内敌军；fog=fogProjectionFor 只含本题可见格/残影；
// plan.myQueue 只含自己队列），任何入队都走 engine/planning.ts 的正式校验。
import { expect } from 'vitest';
import { addLobbyPlayer, createLobby, createLobbyWithConfig } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueDemolishAction, queueHealAction,
  queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { fogProjectionFor, unitsForViewer } from '../../src/engine/fog.js';
import { EventBus } from '../../src/events/bus.js';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fogView(game: any, owner: string) {
  const turn = { ...game.turn };
  delete turn.resolvedRound;
  delete turn.skipGuard;
  const myQueue = (game.plan?.queues?.[owner] ?? []).map((action: any) => ({ ...action }));
  return {
    id: game.id, mapId: game.mapId, phase: game.phase, winner: game.winner,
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
    controlPoints: (game.controlPoints || []).map((point: any) => ({ ...point })),
    players: Object.fromEntries(
      Object.entries(game.players).map(([id, player]: [string, any]) => [id, {
        status: player.status, name: player.name, turnOrder: player.turnOrder,
        ...(id === owner && player.stats ? { stats: { ...player.stats } } : {}),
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
  const p = action.payload || {};
  switch (action.type) {
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner as never, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner as never);
    default: return { ok: false as const, code: 'unknown_action', message: `未知动作类型 ${action.type}` };
  }
}

export function createFogGame(
  mapId: string, players: number, seed: number, idPrefix = 'mistgambit-test',
  configOverride?: any,
) {
  const id = `${idPrefix}-${mapId}-${players}p-${seed}`;
  const game = configOverride
    ? createLobbyWithConfig(id, mapId, configOverride, { maxPlayers: players, participate: true, playerName: 'A' })
    : createLobby(id, mapId, { maxPlayers: players, participate: true, playerName: 'A' }, 'fog');
  for (let index = 1; index < players; index++) {
    expect(addLobbyPlayer(game, `P${index}`)).not.toBeNull();
  }
  const bus = new EventBus();
  const started = startGame(game, bus, mulberry32(seed));
  expect(started.ok).toBe(true);
  (game as any)._bus = bus;
  return game;
}

export interface GameRunOptions {
  mapId: string;
  players: number;
  seed: number;
  algorithmForSeat: (seat: string) => { decide: (game: any, utils: any, ctx: any) => Promise<any> };
  utils: any;
  idPrefix?: string;
  maxRounds?: number;
  maxDecisions?: number;
  onDecision?: (info: { seat: string; elapsedMs: number; cpuMs: number; action: any; round: number }) => void;
}

/**
 * 按真实引擎计划/提交循环跑一局（或指定轮数）：所有 decide 拿 fogView 玩家投影，
 * 所有动作经 planning.queueXxxAction 校验；返回非法动作、动作分布与逐决策耗时。
 */
export async function playFogGame(options: GameRunOptions) {
  const game = createFogGame(options.mapId, options.players, options.seed, options.idPrefix ?? 'mistgambit-game');
  const ap = game.config.balance.actionsPerTurn;
  const illegal: string[] = [];
  const perSeatActions: Record<string, number> = {};
  const actionMix: Record<string, number> = {};
  const timings: number[] = [];
  const cpuTimings: number[] = [];
  const decisionsBySeat: Record<string, number> = {};
  const maxQueueLengths: Record<string, number> = {};
  let decisions = 0;
  let actions = 0;
  let passes = 0;
  const algorithms = new Map<string, any>();
  for (const seat of game.turn.turnOrder) algorithms.set(seat, options.algorithmForSeat(seat));
  while (game.phase === 'active' && passes++ < 500
    && (options.maxRounds === undefined || game.turn.roundNumber <= options.maxRounds)) {
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const algo = algorithms.get(seat)!;
      for (let step = 0; step < ap + 2; step++) {
        if (game.phase !== 'active') break;
        if ((game.plan?.committed ?? []).includes(seat)) break;
        if (options.maxDecisions !== undefined && decisions >= options.maxDecisions) break;
        const view = fogView(game, seat);
        const cpuStarted = process.threadCpuUsage();
        const started = performance.now();
        const action = await algo.decide(view, options.utils, { owner: seat });
        const elapsedMs = performance.now() - started;
        const cpuUsed = process.threadCpuUsage();
        const cpuMs = ((cpuUsed.user - cpuStarted.user) + (cpuUsed.system - cpuStarted.system)) / 1000;
        decisions++;
        decisionsBySeat[seat] = (decisionsBySeat[seat] ?? 0) + 1;
        timings.push(elapsedMs);
        cpuTimings.push(cpuMs);
        options.onDecision?.({ seat, elapsedMs, cpuMs, action, round: game.turn.roundNumber });
        if (!action) break;
        const result = enqueue(game, seat, action);
        if (!result.ok) {
          illegal.push(`${seat}:${action.type}:${result.code ?? 'unknown'}`);
          break;
        }
        actions++;
        perSeatActions[seat] = (perSeatActions[seat] ?? 0) + 1;
        actionMix[action.type] = (actionMix[action.type] ?? 0) + 1;
        const queueLen = game.plan?.queues?.[seat]?.length ?? 0;
        maxQueueLengths[seat] = Math.max(maxQueueLengths[seat] ?? 0, queueLen);
      }
    }
    if (game.phase !== 'active') break;
    const roundBefore = game.turn.roundNumber;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, (game as any)._bus ?? new EventBus(), seat);
      if (!committed.ok) {
        illegal.push(`${seat}:commit:${committed.code ?? 'unknown'}`);
        break;
      }
      if (game.turn.roundNumber !== roundBefore) break;
    }
  }
  return {
    game, illegal, decisions, actions, actionMix, perSeatActions,
    timings, cpuTimings, decisionsBySeat, maxQueueLengths, passes,
    finished: game.phase === 'game_over',
    reason: game.result?.reason ?? null,
    rounds: game.turn.roundNumber,
    winner: game.winner ?? null,
  };
}
