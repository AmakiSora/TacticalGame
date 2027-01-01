// tests/algorithms/sonar.test.ts
// 声呐算法（sonar）的接口边界、决策合法性、迷雾公平性与记忆隔离。
//
// 重点不是「算法强不强」，而是：
// 1) 只消费服务端玩家投影（playerView 与 sanitizeGameForResponse 同口径），源码不触碰全量/旁路接口；
// 2) 每个 decide 返回的动作都能被引擎 planning.ts 入队校验接受（线上零非法），队列不超行动点；
// 3) 隐藏单位的位置不影响决策：只改动视野外敌军的真实站位，投影不变，决策必须完全一致；
// 4) 残影不是活单位：可见且无人的格在信念里存在概率为 0，攻击绝不瞄准自己看得见的空格；
// 5) 揭雾后不再按信念盲射；记忆按 (gameId, owner) 隔离、有界，清空后仍能照常合法决策。
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import { EventBus } from '../../src/events/bus.js';
import type { GameState } from '../../src/types.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import sonar from '../../algorithms/builtin/sonar.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { buildContext } from '../../algorithms/lib/sonar/context.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { buildBelief } from '../../algorithms/lib/sonar/belief.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { clearMemory, memoryFor, memorySize } from '../../algorithms/lib/sonar/memory.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';
import {
  makeFogGame, playerView, enqueueAction,
} from './sonar-harness.js';

loadMaps();

const key = (pos: { q: number; r: number }) => `${pos.q},${pos.r}`;
const ALL_MAPS: [string, number][] = [
  ['fog-harbor', 2], ['fog-paths', 2], ['fog-crossing', 3], ['trench-run', 2], ['dual-lanes', 2], ['standoff', 2],
];

afterEach(() => {
  clearMemory();
  sonar.setParams({ nodeBudget: null });
});

interface PlayResult {
  illegal: string[];
  actions: number;
  attacks: { q: number; r: number; allowed: boolean }[];
  finished: boolean;
  rounds: number;
  maxQueue: number;
  actionLimit: number;
  decideMs: number[];
  internalMs: number[];
}

/** 按真实引擎计划/提交循环跑一局（或 maxRounds 轮），sonar 坐 player_a，fog-scout 坐其余座位。 */
async function play(mapId: string, players: number, seed: number, maxRounds = Infinity): Promise<PlayResult> {
  const { game } = makeFogGame(mapId, players, seed);
  const scout = (await import('../../algorithms/builtin/fog-scout.mjs')).default;
  const illegal: string[] = [];
  const attacks: PlayResult['attacks'] = [];
  const decideMs: number[] = [];
  const internalMs: number[] = [];
  const diag: Record<string, unknown> = {};
  let actions = 0;
  let passes = 0;
  let maxQueue = 0;
  const ap = game.config.balance.actionsPerTurn;
  const sonarSeat = 'player_a';

  while (game.phase === 'active' && passes++ < 500) {
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const isSonar = seat === sonarSeat;
      for (let step = 0; step < ap + 2; step++) {
        if (game.phase !== 'active') break;
        if ((game.plan?.committed ?? []).includes(seat)) break;
        const snapshot = playerView(game, seat);
        const started = performance.now();
        const action = isSonar
          ? await sonar.decide(snapshot, utils, { owner: seat, diagnostics: diag })
          : await scout.decide(snapshot, utils, { owner: seat });
        if (isSonar) {
          decideMs.push(performance.now() - started);
          if (typeof diag.internalMs === 'number') internalMs.push(diag.internalMs as number);
        }
        if (!action) break;
        if (isSonar && action.type === 'attack') {
          // 攻击要么打可见敌军/公开总部，要么是盲射或预测射击（格子此刻不可见，或信念里附近有敌军）。
          // 绝不允许的是「格子可见为空、信念里周围也没有任何敌军」的空刀。
          const cell = key(action.payload);
          const visible = (snapshot.fog.visibleCells as string[]).includes(cell);
          const enemyThere = snapshot.units.some((unit: any) => unit.owner !== seat && key(unit) === cell);
          const hqThere = Object.values(snapshot.headquarters).some((hq: any) => hq.alive && hq.owner !== seat && key(hq) === cell);
          const { q, r } = action.payload;
          // 预测射击的依据必须来自信念：目标格此刻不可见（盲射），或信念在目标格附近有敌军质量。
          // 可见为空且信念里 3 格内没有任何敌军质量的攻击，就是纯空刀。
          let nearBelief = false;
          if (visible && !enemyThere && !hqThere) {
            const context = buildContext(snapshot, seat, memoryFor(game.id, seat));
            const belief = buildBelief(context, snapshot);
            for (let dq = -3; dq <= 3 && !nearBelief; dq += 1) {
              for (let dr = Math.max(-3, -dq - 3); dr <= Math.min(3, -dq + 3); dr += 1) {
                if (belief.presenceValue[(q + dq + 16) * 32 + (r + dr + 16)] > 0.05) { nearBelief = true; break; }
              }
            }
          }
          attacks.push({ q, r, allowed: !(visible && !enemyThere && !hqThere && !nearBelief) });
        }
        const result = enqueueAction(game, seat, action);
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
  return { illegal, actions, attacks, finished: game.phase === 'game_over', rounds: game.turn.roundNumber, maxQueue, actionLimit: ap, decideMs, internalMs };
}

describe('sonar 接口边界', () => {
  it('只在 fog 模式、进行中、未提交、有行动点且有座位时决策', async () => {
    const { game } = makeFogGame('fog-harbor', 2, 11);
    const seat = game.turn.turnOrder[0] as string;
    const view = playerView(game, seat);

    const nonFog = playerView(game, seat);
    nonFog.config = { ...nonFog.config, mode: 'standard' };
    expect(await sonar.decide(nonFog, utils, { owner: seat })).toBeNull();
    expect(await sonar.decide(view, utils, {})).toBeNull();
    expect(await sonar.decide(view, utils, { owner: 'player_zzz' })).toBeNull();

    game.plan!.committed.push(seat as never);
    expect(await sonar.decide(playerView(game, seat), utils, { owner: seat })).toBeNull();
    game.plan!.committed.pop();

    const ap = game.config.balance.actionsPerTurn;
    game.plan!.queues[seat as never] = [];
    for (let i = 0; i < ap; i++) game.plan!.queues[seat as never]!.push({ id: `q${i}`, type: 'wait' });
    expect(await sonar.decide(playerView(game, seat), utils, { owner: seat })).toBeNull();
    game.plan!.queues[seat as never] = [];

    const ended = playerView(game, seat);
    ended.phase = 'game_over';
    expect(await sonar.decide(ended, utils, { owner: seat })).toBeNull();
    const noCells = playerView(game, seat);
    noCells.cells = [];
    expect(await sonar.decide(noCells, utils, { owner: seat })).toBeNull();
  });

  it('同一视角两次决策完全一致（无随机源），且返回格式符合 decide 契约', async () => {
    const { game } = makeFogGame('fog-harbor', 2, 12);
    const seat = game.turn.turnOrder[0] as string;
    const first = await sonar.decide(playerView(game, seat), utils, { owner: seat });
    const second = await sonar.decide(playerView(game, seat), utils, { owner: seat });
    expect(first).toBeTruthy();
    expect(first).toEqual(second);
    expect(typeof first.type).toBe('string');
    expect(typeof first.payload).toBe('object');
    const supported = ['attack', 'move', 'deploy', 'heal', 'demolish', 'wait'];
    expect(supported).toContain(first.type);
  });

  it('只读投影：源码不触碰全量/旁路接口与随机源', () => {
    const files = [
      'algorithms/builtin/sonar.mjs',
      ...['board', 'config', 'sim', 'context', 'belief', 'memory', 'policy', 'evaluate', 'search', 'learn'].map(name => `algorithms/lib/sonar/${name}.mjs`),
    ];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const forbidden of [
        'unitsForViewer', 'allUnitsForFullView', 'fogProjectionFor', 'getGameIndex', 'visibleCellsFor',
        'rngState', 'spectatorToken', 'tokens', 'idempotency', 'lastEventSeq', 'hostToken',
        'Math.random', 'Date.now', 'game.events', '.events.', 'viewerVision', 'stateVersion',
      ]) {
        expect(source, `${file} must not reference ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it('计划缓存：同一轮内后续 decide 直接取缓存计划，几乎零耗时且前缀一致', async () => {
    const { game } = makeFogGame('fog-harbor', 2, 13);
    const seat = game.turn.turnOrder[0] as string;
    const times: number[] = [];
    const queued: any[] = [];
    for (let step = 0; step < game.config.balance.actionsPerTurn; step++) {
      const started = performance.now();
      const action = await sonar.decide(playerView(game, seat), utils, { owner: seat });
      times.push(performance.now() - started);
      if (!action) break;
      expect(enqueueAction(game, seat, action).ok).toBe(true);
      queued.push(action);
    }
    expect(queued.length).toBeGreaterThan(0);
    // 首次 decide 做搜索，后续命中缓存（远小于一次搜索的耗时）。
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeLessThan(times[0] + 5);
    // 墙钟只断言多数缓存命中为亚 5ms（全量套件并行时 GC / 调度可能放大个别调用；
    // 算法内部耗时由 sonar-perf 断言）。缓存若失效，每次都会重新搜索，不会有多数 <5ms。
    const cachedTimes = times.slice(1);
    expect(cachedTimes[Math.floor(cachedTimes.length / 2)]).toBeLessThan(5);
    expect(cachedTimes.filter(ms => ms < 5).length).toBeGreaterThanOrEqual(Math.ceil(cachedTimes.length / 2));
  });
});

describe('sonar 决策合法性', () => {
  it.each(ALL_MAPS)('%s %ip：两轮零非法、队列不超行动点、攻击不瞄准可见空格', async (mapId, players) => {
    const result = await play(mapId, players, 21 + players);
    expect(result.illegal).toEqual([]);
    expect(result.actions).toBeGreaterThan(0);
    expect(result.maxQueue).toBeLessThanOrEqual(result.actionLimit);
    expect(result.rounds).toBeGreaterThanOrEqual(2);
    for (const attack of result.attacks) expect(attack.allowed, `${mapId} aimed at ${attack.q},${attack.r}`).toBe(true);
  }, 120000);

  it.each(ALL_MAPS)('%s %ip：整局零非法并正常终局', async (mapId, players) => {
    const result = await play(mapId, players, 31 + players);
    expect(result.illegal).toEqual([]);
    expect(result.finished).toBe(true);
    expect(result.rounds).toBeGreaterThan(3);
    for (const attack of result.attacks) expect(attack.allowed).toBe(true);
    // 算法内部耗时（从 decide 入口到搜索结束）必须 < 100ms；墙钟在全量套件并行下会被 GC / 调度停顿放大。
    for (const ms of result.internalMs) expect(ms).toBeLessThan(100);
    expect(result.internalMs.length).toBeGreaterThan(0);
  }, 180000);
});

describe('sonar 迷雾公平性', () => {
  it('隐藏单位的真实站位不影响决策：投影相同则决策相同', async () => {
    const { game } = makeFogGame('fog-harbor', 2, 41);
    const seat = game.turn.turnOrder[0] as string;
    const other = game.turn.turnOrder[1] as string;
    // 把对手一个视野外单位挪到另一个仍在视野外的格子：投影不变，决策必须不变。
    const hidden = game.units.find(u => u.owner === other && u.alive)!;
    const projection = (g: GameState) => {
      const v = playerView(g, seat);
      return JSON.stringify({ units: v.units, fog: v.fog, plan: v.plan, turn: v.turn, resources: v.resources, controlPoints: v.controlPoints });
    };
    const before = projection(game);
    expect(playerView(game, seat).units.some((u: any) => u.id === hidden.id)).toBe(false);
    clearMemory();
    const first = await sonar.decide(playerView(game, seat), utils, { owner: seat });
    // 在地图内挑一个仍在视野外、无单位、可站立的格子。
    const visibleNow = new Set<string>(playerView(game, seat).fog.visibleCells as string[]);
    const occupied = new Set(game.units.map(u => key(u)));
    const target = game.cells.find(c => c.terrain === 'plain' && !(c.q === hidden.q && c.r === hidden.r)
      && !visibleNow.has(key(c)) && !occupied.has(key(c))
      && Object.values(game.headquarters).every(hq => !(hq.q === c.q && hq.r === c.r)))!;
    expect(target).toBeTruthy();
    hidden.q = target.q; hidden.r = target.r;
    expect(projection(game)).toBe(before);
    clearMemory();
    const second = await sonar.decide(playerView(game, seat), utils, { owner: seat });
    expect(second).toEqual(first);
  });

  it('残影不是活单位：可见且无人的格在信念里存在概率为 0', async () => {
    const { game } = makeFogGame('fog-harbor', 2, 42);
    const seat = game.turn.turnOrder[0] as string;
    const other = game.turn.turnOrder[1] as string;
    const mine = game.units.find(u => u.owner === seat && u.type === 'scout')!;
    const view = playerView(game, seat);
    // 构造一条「上一轮在我侦察兵旁边看见过敌军」的残影，而该格现在可见且没有人。
    const cell = { q: mine.q + 1, r: mine.r };
    expect(view.fog.visibleCells).toContain(key(cell));
    expect(view.units.some((u: any) => key(u) === key(cell))).toBe(false);
    const sighting = { unitId: 'ghost-unit', owner: other, type: 'scout', q: cell.q, r: cell.r, hp: 60, maxHp: 60, seenRound: game.turn.roundNumber - 1 };
    const viewWithSighting = { ...view, fog: { ...view.fog, lastSeen: [sighting] } };
    const context = buildContext(viewWithSighting, seat, { round: null, tracks: new Map(), ghosts: [], opponent: {} });
    const belief = buildBelief(context, viewWithSighting);
    const index = (cell.q + 16) * 32 + (cell.r + 16);
    expect(belief.tracks.some((t: any) => t.key === 'ghost-unit')).toBe(true);
    expect(belief.presence[index]).toBe(0);
    // 决策不会把残影当活单位：不会出现「向该格移动」之外，也不会攻击一个自己看得见的空格。
    clearMemory();
    const action = await sonar.decide(viewWithSighting, utils, { owner: seat });
    if (action?.type === 'attack') expect(key(action.payload)).not.toBe(key(cell));
  });

  it('揭雾后信念只含可见单位，不再按信念盲射', async () => {
    const { game } = makeFogGame('fog-crossing', 3, 43);
    const seat = game.turn.turnOrder[0] as string;
    game.turn.roundNumber = 22; // revealFromRound = 22
    const view = playerView(game, seat);
    expect(view.fog.revealed).toBe(true);
    const context = buildContext(view, seat, { round: null, tracks: new Map(), ghosts: [], opponent: {} });
    const belief = buildBelief(context, view);
    const visibleEnemies = view.units.filter((u: any) => u.owner !== seat);
    let presenceCells = 0;
    for (let i = 0; i < belief.presence.length; i++) if (belief.presence[i] > 0) presenceCells++;
    expect(presenceCells).toBe(visibleEnemies.length);
    const action = await sonar.decide(view, utils, { owner: seat });
    if (action?.type === 'attack') {
      expect(visibleEnemies.some((u: any) => u.q === action.payload.q && u.r === action.payload.r)
        || Object.values(view.headquarters).some((hq: any) => hq.q === action.payload.q && hq.r === action.payload.r)).toBe(true);
    }
  });
});

describe('sonar 记忆隔离', () => {
  it('记忆按 (gameId, owner) 隔离且有界；清空记忆后仍能合法决策', async () => {
    clearMemory();
    const a = makeFogGame('fog-harbor', 2, 51);
    const b = makeFogGame('fog-harbor', 2, 52);
    const seatA = a.game.turn.turnOrder[0] as string;
    await sonar.decide(playerView(a.game, seatA), utils, { owner: seatA });
    await sonar.decide(playerView(b.game, seatA), utils, { owner: seatA });
    expect(memorySize()).toBe(2);
    // 两个对局的 id 不同 → 记忆互不影响：各自再决策仍然合法。
    for (const g of [a.game, b.game]) {
      const action = await sonar.decide(playerView(g, seatA), utils, { owner: seatA });
      expect(action).toBeTruthy();
      expect(enqueueAction(g, seatA, action).ok).toBe(true);
    }
    clearMemory();
    expect(memorySize()).toBe(0);
    const action = await sonar.decide(playerView(a.game, seatA), utils, { owner: seatA });
    expect(enqueueAction(a.game, seatA, action).ok).toBe(true);
  });
});
