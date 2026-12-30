// tests/algorithms/sonar-harness.ts
// 声呐算法测试共用的 headless 迷雾对局工具：真实引擎开局、与线上 sanitizeGameForResponse
// 同口径的玩家视角投影、与 HTTP 入队端点同源的 planning.ts 入队，以及按座位分配算法的
// 整局驱动循环。被 tests/algorithms/sonar-*.test.ts 与 script/sonar-arena.mjs 共用。
import { addLobbyPlayer, createLobby } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueDemolishAction, queueHealAction,
  queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import type { GameState, GameMode, PlayerId } from '../../src/types.js';
import { EventBus } from '../../src/events/bus.js';
import { fogProjectionFor, unitsForViewer } from '../../src/engine/fog.js';

export interface SeatAlgorithm {
  name: string;
  decide: (game: any, utils: any, ctx?: any) => Promise<any>;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 与 src/api/auth.ts sanitizeGameForResponse 的 fog 玩家分支同口径的视角快照。 */
export function playerView(game: GameState, owner: string, extra: Record<string, unknown> = {}) {
  // 延迟 import 以便与 vitest 的模块图解耦（fog.js 是纯引擎模块，直接 import 亦可）。
  const turn = { ...(game.turn as any) };
  delete turn.resolvedRound;
  delete turn.skipGuard;
  const myQueue = ((game as any).plan?.queues?.[owner] ?? []).map((action: any) => ({ ...action }));
  return {
    id: game.id,
    mapId: game.mapId,
    phase: game.phase,
    winner: game.winner,
    map: {
      grid: game.map.grid,
      orientation: game.map.orientation,
      radius: game.map.radius,
      terrainCells: game.map.terrainCells.map(cell => ({ ...cell })),
      cells: game.cells.map(cell => ({ ...cell })),
      id: game.mapId,
    },
    cells: game.cells.map(cell => ({ ...cell })),
    units: unitsForViewer(game, owner as PlayerId).map(unit => ({ ...unit })),
    headquarters: Object.fromEntries(
      Object.entries(game.headquarters).map(([id, hq]) => [id, { ...hq }]),
    ),
    controlPoints: game.controlPoints.map(point => ({ ...point })),
    players: Object.fromEntries(
      Object.entries(game.players).map(([id, player]) => [id, {
        status: player.status,
        name: player.name,
        turnOrder: player.turnOrder,
        spawnSlotId: player.spawnSlotId,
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
    fog: fogProjectionFor(game, owner as PlayerId),
    artillery: null,
    ...extra,
  };
}

/** 与 HTTP 入队端点同源的规划函数；返回 Result。 */
export function enqueueAction(game: GameState, owner: string, action: any) {
  const p = action?.payload ?? {};
  switch (action?.type) {
    case 'attack':
      return queueAttackAction(game, owner as PlayerId, p.attackerId, p.q, p.r);
    case 'heal':
      return queueHealAction(game, owner as PlayerId, p.supportId, p.q, p.r);
    case 'move':
      return queueMoveAction(game, owner as PlayerId, p.unitId, p.q, p.r);
    case 'deploy':
      return queueDeployAction(game, owner as PlayerId, p.unitType, p.fromId, p.q, p.r);
    case 'demolish':
      return queueDemolishAction(game, owner as PlayerId, p.unitId, p.q, p.r);
    case 'wait':
      return queueWaitAction(game, owner as PlayerId);
    default:
      return { ok: false as const, code: 'unknown_action' as const, message: String(action?.type) };
  }
}

export function makeFogGame(mapId: string, players: number, seed: number, idPrefix = 'sonar') {
  // 多模式图（trench-run / standoff / dual-lanes）必须显式选 fog 变体。
  const game = createLobby(`${idPrefix}-${mapId}-${seed}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  }, 'fog' as GameMode);
  for (let index = 1; index < players; index += 1) {
    const added = addLobbyPlayer(game, `P${index}`);
    if (!added) throw new Error(`${mapId}: 加入第 ${index + 1} 名玩家失败`);
  }
  const bus = new EventBus();
  const started = startGame(game, bus, mulberry32(seed));
  if (!started.ok) throw new Error(`${mapId}: 开局失败 ${JSON.stringify(started)}`);
  return { game, bus };
}

export interface GameRecord {
  mapId: string;
  players: number;
  seed: number;
  algorithmOf: Record<string, string>;
  winner: string | null;
  reason: string | null;
  rounds: number;
  illegal: string[];
  illegalBySeat: Record<string, number>;
  decideMs: Record<string, number[]>;
  truncated: Record<string, number>;
  scores: Record<string, number>;
  scoreDetails?: Record<string, Record<string, number>>;
  seats: Record<string, string>;
  timeline?: unknown[];
}

/**
 * 驱动一局：每个座位用 algorithmOf[seat] 的 decide，经真实入队校验与真实结算；
 * 每个决策只拿该座位的玩家投影。返回结果与逐决策耗时。
 */
export async function playFogGame(
  mapId: string,
  players: number,
  seed: number,
  algorithmOf: Record<string, SeatAlgorithm>,
  options: { maxRounds?: number; seedDecisions?: boolean; recordTimeline?: (game: GameState) => unknown } = {},
): Promise<GameRecord> {
  const { game, bus } = makeFogGame(mapId, players, seed);
  const utils = await import('../../algorithms/lib/game-utils.mjs');
  const illegal: string[] = [];
  const illegalBySeat: Record<string, number> = {};
  const decideMs: Record<string, number[]> = {};
  const truncated: Record<string, number> = {};
  const timeline: unknown[] = [];
  const seats: Record<string, string> = {};
  for (const [id, player] of Object.entries(game.players)) seats[id] = player.spawnSlotId ?? id;
  const ap = game.config.balance.actionsPerTurn;
  let passes = 0;
  const decisionRng = mulberry32((seed ^ 0x5bd1e995) >>> 0);

  while (game.phase === 'active' && passes++ < 20000) {
    if (options.maxRounds !== undefined && game.turn.roundNumber > options.maxRounds) break;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const algorithm = algorithmOf[seat];
      if (!algorithm) throw new Error(`没有为座位 ${seat} 指定算法`);
      for (let step = 0; step < ap + 2; step += 1) {
        if (game.phase !== 'active') break;
        if ((game.plan?.committed ?? []).includes(seat)) break;
        const view = playerView(game, seat);
        const ctx: Record<string, unknown> = { owner: seat, diagnostics: {} };
        if (options.seedDecisions) {
          const decisionSeed = `${seed}:${seat}:${game.turn.roundNumber}:${(game.plan?.queues?.[seat] ?? []).length}`;
          ctx.decisionSeed = decisionSeed;
          ctx.rng = mulberry32(hashString(decisionSeed));
        }
        const started = performance.now();
        const action = await algorithm.decide(view, utils, ctx);
        const elapsed = performance.now() - started;
        (decideMs[seat] ??= []).push(elapsed);
        if ((ctx.diagnostics as any)?.truncated === true) truncated[seat] = (truncated[seat] ?? 0) + 1;
        if (!action) break;
        const result = enqueueAction(game, seat, action);
        if (!result.ok) {
          illegal.push(`${seat}:${algorithm.name}:${action.type}:${result.code ?? 'unknown'}:${JSON.stringify(action.payload)}`);
          illegalBySeat[seat] = (illegalBySeat[seat] ?? 0) + 1;
          break;
        }
      }
    }
    if (game.phase !== 'active') break;
    const roundBefore = game.turn.roundNumber;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, bus, seat);
      if (!committed.ok) {
        illegal.push(`${seat}:commit:${committed.code ?? 'unknown'}`);
        break;
      }
      if (game.turn.roundNumber !== roundBefore) break;
    }
    if (options.recordTimeline) timeline.push(options.recordTimeline(game));
    // 让决策随机源按局推进（只在 seedDecisions 时有意义；这里保证同种子同序列）。
    void decisionRng;
  }
  if (passes >= 20000) illegal.push('loop_guard:exceeded');

  const scores: Record<string, number> = {};
  const scoreDetails: Record<string, Record<string, number>> = {};
  for (const [id, score] of Object.entries(game.result?.scores ?? {})) {
    scores[id] = Math.round((score as any).total);
    scoreDetails[id] = Object.fromEntries(Object.entries(score as any).map(([k, v]) => [k, typeof v === 'number' ? v : v]));
  }
  return {
    mapId,
    players,
    seed,
    algorithmOf: Object.fromEntries(Object.entries(algorithmOf).map(([seat, algo]) => [seat, algo.name])),
    winner: game.winner ?? null,
    reason: game.phase === 'game_over' ? (game.result?.reason ?? null) : 'unfinished',
    rounds: game.turn.roundNumber,
    illegal,
    illegalBySeat,
    decideMs,
    truncated,
    scores,
    scoreDetails,
    seats,
    ...(options.recordTimeline ? { timeline } : {}),
  };
}

export function hashString(text: string): number {
  let hash = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 3432918353);
    hash = (hash << 13) | (hash >>> 19);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  return (hash ^ (hash >>> 16)) >>> 0;
}

export type { GameState };
