// tests/algorithms/fog-lattice.test.ts
// fog-lattice（雾格算法）接口边界、只读投影、隐藏信息公平与真实引擎整局回归。
// 重点：只消费服务端玩家投影；整轮 / 整局所有动作都经 planning.ts 入队校验；单次 decide 受预算约束。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobby } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueDemolishAction, queueHealAction,
  queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { sanitizeGameForResponse } from '../../src/api/auth.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import lattice from '../../algorithms/builtin/fog-lattice.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';

loadMaps();

const key = (pos: { q: number; r: number }) => `${pos.q},${pos.r}`;
let gameCounter = 0;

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

function makeGame(mapId: string, players: number, seed: number) {
  const game = createLobby(`fog-lattice-${mapId}-${seed}-${++gameCounter}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  }, 'fog');
  for (let index = 1; index < players; index++) {
    expect(addLobbyPlayer(game, `P${index}`)).not.toBeNull();
  }
  const started = startGame(game, new EventBus(), mulberry32(seed));
  expect(started.ok).toBe(true);
  return game;
}

/** 与线上 GET /api/games/:id 的 fog 玩家分支同源（sanitizeGameForResponse）。 */
function playerView(game: any, owner: string) {
  return sanitizeGameForResponse(game, owner, { events: false }) as any;
}

function enqueue(game: any, owner: string, action: any) {
  const p = action?.payload ?? {};
  switch (action?.type) {
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner as never, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner as never);
    default: return { ok: false as const, code: 'unknown_action', message: String(action?.type) };
  }
}

interface PlayResult {
  illegal: string[];
  actions: number;
  times: number[];
  finished: boolean;
  rounds: number;
  maxQueue: number;
  actionLimit: number;
}

async function play(mapId: string, players: number, seed: number, maxRounds = Infinity): Promise<PlayResult> {
  const game = makeGame(mapId, players, seed);
  const illegal: string[] = [];
  const times: number[] = [];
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
        const view = playerView(game, seat);
        const started = performance.now();
        const action = await lattice.decide(view, utils, { owner: seat, diagnostics: {} });
        times.push(performance.now() - started);
        if (!action) break;
        const result = enqueue(game, seat, action);
        if (!result.ok) {
          illegal.push(`${seat}:${action.type}:${result.code ?? 'unknown'}`);
          break;
        }
        actions++;
      }
      maxQueue = Math.max(maxQueue, game.plan?.queues?.[seat]?.length ?? 0);
    }
    if (game.phase !== 'active') break;
    if (game.turn.roundNumber > maxRounds) break;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, new EventBus(), seat);
      if (!committed.ok) illegal.push(`${seat}:commit:${committed.code ?? 'unknown'}`);
    }
  }
  return {
    illegal, actions, times, finished: game.phase === 'game_over', rounds: game.turn.roundNumber,
    maxQueue, actionLimit: ap,
  };
}

describe('fog-lattice 接口边界', () => {
  it('只在 fog 模式、进行中、未提交、有行动点且有座位时决策', async () => {
    const game = makeGame('fog-harbor', 2, 11);
    const seat = game.turn.turnOrder[0] as string;
    const view = playerView(game, seat);
    expect(await lattice.decide(view, utils, { owner: seat })).toBeTruthy();

    const nonFog = playerView(game, seat);
    nonFog.config = { ...nonFog.config, mode: 'standard' };
    expect(await lattice.decide(nonFog, utils, { owner: seat })).toBeNull();

    expect(await lattice.decide(playerView(game, seat), utils, {})).toBeNull();
    expect(await lattice.decide(null, utils, { owner: seat })).toBeNull();

    const committed = playerView(game, seat);
    committed.plan.committed = [...(committed.plan.committed ?? []), seat];
    expect(await lattice.decide(committed, utils, { owner: seat })).toBeNull();

    const exhausted = playerView(game, seat);
    exhausted.plan.myQueue = Array.from({ length: exhausted.config.balance.actionsPerTurn }, () => ({ type: 'wait', payload: {} }));
    expect(await lattice.decide(exhausted, utils, { owner: seat })).toBeNull();

    const over = playerView(game, seat);
    over.phase = 'game_over';
    expect(await lattice.decide(over, utils, { owner: seat })).toBeNull();

    const noFog = playerView(game, seat);
    delete noFog.fog;
    expect(await lattice.decide(noFog, utils, { owner: seat })).toBeNull();
  });

  it('同一玩家视角两次决策一致，且返回值符合 decide 契约', async () => {
    const game = makeGame('fog-harbor', 2, 12);
    const seat = game.turn.turnOrder[0] as string;
    const first = await lattice.decide(playerView(game, seat), utils, { owner: seat });
    const second = await lattice.decide(playerView(game, seat), utils, { owner: seat });
    expect(first).toBeTruthy();
    expect(first).toEqual(second);
    expect(['attack', 'move', 'deploy', 'heal', 'demolish', 'wait']).toContain(first.type);
    expect(typeof first.payload).toBe('object');
  });

  it('只读投影：源码不触碰全量 / 旁路接口与随机源', () => {
    for (const file of ['algorithms/builtin/fog-lattice.mjs', 'algorithms/lib/fog-lattice/index.mjs']) {
      const source = readFileSync(file, 'utf8');
      for (const forbidden of [
        'unitsForViewer', 'allUnitsForFullView', 'fogProjectionFor', 'getGameIndex', 'visibleCellsFor',
        'rngState', 'spectatorToken', 'tokens', 'idempotency', 'lastEventSeq', 'hostToken',
        'Math.random', 'Date.now', 'game.events', '.events.', 'viewerVision', 'stateVersion',
        'process.env', 'readFileSync', 'writeFileSync', 'fetch(',
      ]) {
        expect(source, `${file} must not reference ${forbidden}`).not.toContain(forbidden);
      }
    }
  });
});

describe('fog-lattice 决策合法性与整局', () => {
  const LAYOUTS: [string, number][] = [
    ['fog-harbor', 2], ['fog-paths', 2], ['fog-crossing', 3],
    ['trench-run', 2], ['dual-lanes', 2], ['standoff', 2],
  ];

  it.each(LAYOUTS)('%s %ip：两轮零非法、队列不超行动点', async (mapId, players) => {
    const result = await play(mapId, players, 21 + players, 2);
    expect(result.illegal).toEqual([]);
    expect(result.actions).toBeGreaterThan(0);
    expect(result.maxQueue).toBeLessThanOrEqual(result.actionLimit);
    expect(result.rounds).toBeGreaterThanOrEqual(2);
    expect(Math.max(0, ...result.times)).toBeLessThan(500);
  }, 120000);

  it.each(LAYOUTS)('%s %ip：真实引擎整局零非法并正常终局', async (mapId, players) => {
    const result = await play(mapId, players, 31 + players);
    expect(result.illegal).toEqual([]);
    expect(result.finished).toBe(true);
    expect(result.actions).toBeGreaterThan(0);
    const sorted = [...result.times].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    expect(p95).toBeLessThan(100);
    expect(Math.max(0, ...result.times)).toBeLessThan(500);
  }, 180000);

  it('standoff 三人 fog 布局整局零非法并正常终局', async () => {
    const result = await play('standoff', 3, 77);
    expect(result.illegal).toEqual([]);
    expect(result.finished).toBe(true);
    expect(result.actions).toBeGreaterThan(0);
  }, 120000);
});

describe('fog-lattice 迷雾公平性', () => {
  it('隐藏单位的真实站位不影响决策：玩家投影不变则决策不变', async () => {
    const game = makeGame('fog-harbor', 2, 41);
    const seat = game.turn.turnOrder[0] as string;
    const other = game.turn.turnOrder[1] as string;
    const hidden = game.units.find((unit: any) => unit.owner === other && unit.alive)!;
    expect(hidden).toBeTruthy();
    const projection = (g: any) => JSON.stringify(playerView(g, seat));
    const before = projection(game);
    expect(playerView(game, seat).units.some((unit: any) => unit.id === hidden.id)).toBe(false);

    const first = await lattice.decide(playerView(game, seat), utils, { owner: seat });
    const visibleNow = new Set<string>(playerView(game, seat).fog.visibleCells as string[]);
    const occupied = new Set(game.units.map((unit: any) => key(unit)));
    const target = game.cells.find((cell: any) => cell.terrain === 'plain'
      && !(cell.q === hidden.q && cell.r === hidden.r)
      && !visibleNow.has(key(cell)) && !occupied.has(key(cell))
      && Object.values(game.headquarters).every((hq: any) => !(hq.q === cell.q && hq.r === cell.r)));
    expect(target).toBeTruthy();
    hidden.q = target.q;
    hidden.r = target.r;
    expect(projection(game)).toBe(before);

    const second = await lattice.decide(playerView(game, seat), utils, { owner: seat });
    expect(second).toEqual(first);
  });

  it('揭雾后即使保留残影也不瞄准残影格（残影不是活单位）', async () => {
    const game = makeGame('fog-harbor', 2, 42);
    const seat = game.turn.turnOrder[0] as string;
    const other = game.turn.turnOrder[1] as string;
    const view = playerView(game, seat);
    const mine = view.units.find((unit: any) => unit.owner === seat && unit.alive)
      ?? game.units.find((unit: any) => unit.owner === seat && unit.alive);
    expect(mine).toBeTruthy();
    const cell = { q: mine.q + 1, r: mine.r };
    const sighting = {
      unitId: 'ghost-lattice', owner: other, type: 'scout', q: cell.q, r: cell.r,
      hp: 60, maxHp: 60, seenRound: game.turn.roundNumber - 1,
    };
    const revealed = {
      ...view,
      fog: { ...view.fog, revealed: true, lastSeen: [sighting] },
      plan: { ...view.plan, myQueue: [], queues: {} },
    };
    const action = await lattice.decide(revealed, utils, { owner: seat });
    if (action?.type === 'attack') {
      expect(key(action.payload)).not.toBe(key(cell));
    }
  });
});

describe('fog-lattice 性能', () => {
  it('单轮 decide 墙钟在 100ms 内且返回合法动作', async () => {
    const game = makeGame('fog-harbor', 2, 51);
    const seat = game.turn.turnOrder[0] as string;
    const view = playerView(game, seat);
    const times: number[] = [];
    for (let step = 0; step < game.config.balance.actionsPerTurn; step++) {
      const started = performance.now();
      const action = await lattice.decide(view, utils, { owner: seat, diagnostics: {} });
      times.push(performance.now() - started);
      if (!action) break;
      const result = enqueue(game, seat, action);
      expect(result.ok, JSON.stringify(action)).toBe(true);
      view.plan.myQueue.push(structuredClone(result.data));
    }
    expect(times.length).toBeGreaterThan(0);
    expect(Math.max(...times)).toBeLessThan(100);
    expect(view.plan.myQueue.length).toBeLessThanOrEqual(game.config.balance.actionsPerTurn);
  });
});
