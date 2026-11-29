// tests/api/fog-vision.test.ts
// 4.0.4 观战视野叠加：spectator / 终局 public 的状态 fog.viewerVision 与事件 vision。
// player 与进行中 public 绝不带他人视野（防泄露断言是重点）。
// 三通道：状态响应内嵌 events / 非 SSE 补拉 / SSE，× player / spectator / public。
//
// 事件 vision 的增量语义由引擎固化（recordFogVision）：缺省 = 无变化；对象 = 只列变化
// 座位（该座位完整可见格）；null = 从此全图。本文件断言服务端各通道原样透传且不泄露。
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import { startTestServer } from '../helpers.js';
import { globalStore } from '../../src/state/store.js';
import { appendEvent } from '../../src/engine/events.js';
import { globalEventBus } from '../../src/events/bus.js';
import { closeSseConnections, eventsRoutes } from '../../src/api/events.js';
import { hasFrozenVision } from '../../src/api/fog-vision.js';
import { visibleCellsFor, visionByPlayer } from '../../src/engine/fog.js';
import type { GameState, PlayerId } from '../../src/types.js';
import {
  createFogGame, fetchFogState, installFogMap, restoreMaps, sseDataLines,
} from './fog-fixtures.js';

beforeAll(() => installFogMap());
afterAll(() => restoreMaps());

let app: FastifyInstance;

afterEach(async () => {
  closeSseConnections();
  for (const id of globalStore.list()) await globalStore.delete(id);
  if (app) await app.close();
});

type Vision = Partial<Record<PlayerId, string[]>>;
type WireEvent = { seq: number; type: string; payload: Record<string, unknown>; vision?: Vision | null };
type WireView = {
  fog: { enabled: boolean; revealed: boolean; visibleCells: string[]; lastSeen: unknown[]; viewerVision?: Vision | null };
  events: WireEvent[];
  units: { id: string; owner: string; type: string; q: number; r: number; hp: number }[];
};

function sortedKeys(set: Set<string>): string[] {
  return [...set].sort((a, b) => {
    const [aq, ar] = a.split(',').map(Number);
    const [bq, br] = b.split(',').map(Number);
    return aq - bq || ar - br;
  });
}

/** 当前引擎口径下每个已入座玩家的可见格（断言基准，独立于 visionByPlayer 再算一次）。 */
function expectedVision(game: GameState): Record<string, string[]> {
  const vision: Record<string, string[]> = {};
  for (const id of Object.keys(game.players)) vision[id] = sortedKeys(visibleCellsFor(game, id as PlayerId));
  return vision;
}

function sameVision(actual: Vision | null | undefined, expected: Record<string, string[]>): void {
  expect(actual).toBeTruthy();
  expect(Object.keys(actual!).sort()).toEqual(Object.keys(expected).sort());
  for (const id of Object.keys(expected)) expect(actual![id as PlayerId]).toEqual(expected[id]);
}

function visionKey(game: GameState, viewer: PlayerId): string {
  return [...visibleCellsFor(game, viewer)].sort().join('|');
}

/**
 * 找一个 hiddenBy 看不见的 mover 单位，原地挪开并写一条 move 事件（走真实 appendEvent 固化）。
 * 座位随机分配、开局三单位挤在一起，视野是并集：只挪 1 格往往被队友覆盖、视野不变，
 * 所以按 1~3 格步长逐个候选试，只要「mover 自己的视野真的变了」就写事件。
 * 返回事件后由调用方用 expectedVision 动态计算哪些座位变了。
 * eventType 默认 'move'（隐藏事件）；传 'round_start' 则把这次视野变化挂在**公开事件**上，
 * 用来验证「A 看得见的事件带了别人视野增量」时 player 通道也不泄露——这是比隐藏事件更强的
 * 防泄露断言：player 投影对固化表事件走白名单新建对象，vision 天然不随事件流出。
 */
function moveHiddenUnit(game: GameState, hiddenBy: PlayerId, mover: PlayerId, eventType: 'move' | 'round_start' = 'move') {
  const hiddenSet = visibleCellsFor(game, hiddenBy);
  const moverBefore = visionKey(game, mover);
  const candidates = game.units.filter(u => u.owner === mover && u.alive && !hiddenSet.has(`${u.q},${u.r}`));
  for (const step of [1, 2, 3]) {
    for (const unit of candidates) {
      for (const [dq, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]] as const) {
        const fromQ = unit.q;
        const fromR = unit.r;
        unit.q += dq * step;
        unit.r += dr * step;
        game.stateVersion = (game.stateVersion ?? 0) + 1;
        const moverChanged = visionKey(game, mover) !== moverBefore;
        if (!moverChanged) {
          unit.q = fromQ;
          unit.r = fromR;
          continue;
        }
        if (eventType === 'round_start') {
          return appendEvent(game, globalEventBus, 'round_start', { roundNumber: game.turn.roundNumber });
        }
        return appendEvent(game, globalEventBus, 'move', {
          owner: mover, unitId: unit.id, fromQ, fromR, toQ: unit.q, toR: unit.r,
        });
      }
    }
  }
  throw new Error('no movable hidden unit changes mover vision on this map');
}

/** 两份视野相比，哪些座位的可见格变了（增量 vision 的期望键集）。 */
function changedSeats(before: Record<string, string[]>, after: Record<string, string[]>): string[] {
  return Object.keys(after).filter(id => JSON.stringify(after[id]) !== JSON.stringify(before[id]));
}

/** 第一条带 vision 的事件（player_joined 等大厅事件不带）。 */
function firstVision(events: WireEvent[]): WireEvent {
  return events.find(e => e.vision !== undefined)!;
}

async function nonSseEvents(gameId: string, headers: Record<string, string> = {}): Promise<WireEvent[]> {
  const res = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers });
  expect(res.statusCode).toBe(200);
  return (res.json() as { events: WireEvent[] }).events;
}

async function sseEvents(gameId: string, query: string, headers: Record<string, string>): Promise<WireEvent[]> {
  const res = await app.inject({
    method: 'GET', url: `/api/games/${gameId}/events?close=true${query}`,
    headers: { accept: 'text/event-stream', ...headers },
  });
  expect(res.statusCode).toBe(200);
  expect(res.body).not.toContain('fogViews');
  expect(res.body).not.toContain('fogSeqs');
  return sseDataLines(res.body) as WireEvent[];
}

async function forceOver(gameId: string): Promise<void> {
  const res = await app.inject({ method: 'POST', url: `/api/games/${gameId}/force-adjudicate` });
  expect(res.statusCode).toBe(200);
}

describe('fog viewerVision on the state endpoint', () => {
  it('spectator gets fog.viewerVision matching the engine for every seated player', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const { res, body } = await fetchFogState(app, fog.gameId, { spectator: fog.spectatorToken });
    expect(res.statusCode).toBe(200);
    sameVision((body as unknown as WireView).fog.viewerVision, expectedVision(game));
    expect(visionByPlayer(game)).toEqual(expectedVision(game));
    // 观战者自己的 visibleCells 仍是全图（不受 viewerVision 影响）。
    expect(body.fog.revealed).toBe(true);
    expect(body.fog.visibleCells).toHaveLength(game.cells.length);
  });

  it('player view never carries viewerVision (no other player\'s vision leaks)', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app, 3);
    const game = globalStore.get(fog.gameId)!;
    for (const seat of fog.seats) {
      const { res, body } = await fetchFogState(app, fog.gameId, { player: seat.token });
      expect(res.statusCode).toBe(200);
      expect((body as unknown as WireView).fog.viewerVision).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('viewerVision');
      // 玩家自己的 visibleCells 必须仍只包含自己的视野（不是别人的）。
      expect(body.fog.visibleCells).toEqual(sortedKeys(visibleCellsFor(game, seat.id)));
    }
  });

  it('active public view never carries viewerVision; terminal public does (full board, stale token ok)', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const { body: active } = await fetchFogState(app, fog.gameId);
    expect((active as unknown as WireView).fog.viewerVision).toBeUndefined();
    expect(active.fog.visibleCells).toEqual([]);

    await forceOver(fog.gameId);
    expect(game.phase).toBe('game_over');
    // 终局 public 与 spectator 同权：带 viewerVision；揭雾后为 null（全图）。
    const { res, body: terminal } = await fetchFogState(app, fog.gameId);
    expect(res.statusCode).toBe(200);
    expect((terminal as unknown as WireView).fog.viewerVision).toBeNull();
    expect(JSON.stringify(terminal)).toContain('"viewerVision":null');
    // 终局带无效/他局观战令牌仍返回全量，不 401。
    const stale = await fetchFogState(app, fog.gameId, { spectator: 'deadbeefdeadbeefdeadbeefdeadbeef' });
    expect(stale.res.statusCode).toBe(200);
    expect((stale.body as unknown as WireView).fog.viewerVision).toBeNull();
    // 终局 spectator 同样 null。
    const spec = await fetchFogState(app, fog.gameId, { spectator: fog.spectatorToken });
    expect((spec.body as unknown as WireView).fog.viewerVision).toBeNull();
  });

  it('ETag for spectator keeps the same version segment as before (viewerVision does not bump it)', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const first = await app.inject({
      method: 'GET', url: `/api/games/${fog.gameId}`, headers: { 'x-spectator-token': fog.spectatorToken },
    });
    const etag = first.headers.etag as string;
    expect(etag).toMatch(new RegExp(`^"${fog.gameId}-\\d+-[^-]+-all-spectator"$`));
    const second = await app.inject({
      method: 'GET', url: `/api/games/${fog.gameId}`,
      headers: { 'x-spectator-token': fog.spectatorToken, 'if-none-match': etag },
    });
    expect(second.statusCode).toBe(304);
  });

  it('include=state omits events but keeps fog.viewerVision for spectator', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const res = await app.inject({
      method: 'GET', url: `/api/games/${fog.gameId}?include=state`,
      headers: { 'x-spectator-token': fog.spectatorToken },
    });
    const body = res.json() as WireView & { events?: unknown };
    expect(body.events).toBeUndefined();
    sameVision(body.fog.viewerVision, expectedVision(game));
  });
});

describe('fog event vision (spectator only, incremental)', () => {
  it('spectator stream: game_start carries the full baseline, a changed seat re-attaches only itself', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const visionAtStart = expectedVision(game);
    // 挪开一个 A 看不见的 B 单位：至少 B 的视野变化（A 可能同时变化）。
    moveHiddenUnit(game, 'player_a', 'player_b');
    const visionAfterMove = expectedVision(game);
    const changed = changedSeats(visionAtStart, visionAfterMove);
    expect(changed).toContain('player_b');
    expect(changed.length).toBeGreaterThan(0);

    const events = await nonSseEvents(fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    expect(events.length).toBe(game.events.length);
    const withVision = events.filter(e => e.vision !== undefined);
    // 开局基线全量；中间公开事件无变化全部省略；移动后只附带变化的座位。
    expect(withVision.map(e => e.type)).toEqual(['game_start', 'move']);
    sameVision(firstVision(events).vision, visionAtStart);
    expect(Object.keys(withVision[1]!.vision!).sort()).toEqual([...changed].sort());
    for (const id of changed) expect(withVision[1]!.vision![id as PlayerId]).toEqual(visionAfterMove[id]);
  });

  it('public events without movement emit no vision at all', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    appendEvent(game, globalEventBus, 'round_start', { roundNumber: game.turn.roundNumber });
    appendEvent(game, globalEventBus, 'income', { roundNumber: game.turn.roundNumber });
    const events = await nonSseEvents(fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    expect(events.filter(e => e.vision !== undefined).map(e => e.type)).toEqual(['game_start']);
  });

  it('spectator (4.0.4+ game): events with no seat change carry no vision KEY at all, incl. the last one (legacy seeding never applies)', async () => {
    // 回归：旧档兜底（!hasFrozenVision && isLastEvent）只要局里有一条带 vision 就绝不触发；
    // 中间/末条无变化事件必须是「键不存在」而非 undefined 占位或被填上全量。
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    expect(hasFrozenVision(game)).toBe(true);
    // 两条公开事件、不动任何单位：没有任何座位视野变化。
    appendEvent(game, globalEventBus, 'round_start', { roundNumber: game.turn.roundNumber });
    appendEvent(game, globalEventBus, 'income', { roundNumber: game.turn.roundNumber });

    const http = await nonSseEvents(fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    const types = http.map(e => e.type);
    expect(types.slice(-3)).toEqual(['game_start', 'round_start', 'income']);
    expect(types.slice(0, -3).every(t => t === 'player_joined')).toBe(true);
    expect(http.find(e => e.type === 'game_start')!.vision).toBeDefined();
    for (const e of http.filter(e => e.type !== 'game_start')) {
      expect('vision' in e).toBe(false);
      expect(e).not.toHaveProperty('vision');
    }
    // 末条（income）是最容易被兜底填上全量的位置：显式断言。
    expect('vision' in http.at(-1)!).toBe(false);

    const sse = await sseEvents(fog.gameId, '', { 'x-spectator-token': fog.spectatorToken });
    expect(sse.filter(e => 'vision' in e).map(e => e.type)).toEqual(['game_start']);
    const { body } = await fetchFogState(app, fog.gameId, { spectator: fog.spectatorToken });
    expect((body as unknown as WireView).events.filter(e => 'vision' in e).map(e => e.type)).toEqual(['game_start']);
    // 原文里没有 "vision":undefined / null 占位。注意不能数 "vision" 出现次数：
    // game_start.payload.config.fog.vision 是兵种视野半径配置（公开规则，契约必带），与事件级键同名。
    const raw = await app.inject({
      method: 'GET', url: `/api/games/${fog.gameId}/events`, headers: { 'x-spectator-token': fog.spectatorToken },
    });
    expect(raw.body).not.toContain('"vision":undefined');
    expect(raw.body).not.toContain('"vision":null');
    const parsed = raw.json() as { events: WireEvent[] };
    expect(parsed.events.filter(e => 'vision' in e).map(e => e.type)).toEqual(['game_start']);
    // 事件级 vision（座位可见格）与 config.fog.vision（半径表）是两个东西，不能混为一谈。
    expect(Object.keys(parsed.events.find(e => e.type === 'game_start')!.vision!)).toContain('player_a');
    const cfg = (parsed.events.find(e => e.type === 'game_start')!.payload.config as { fog: { vision: Record<string, number> } });
    expect(cfg.fog.vision).toBeDefined();
    expect(cfg.fog.vision.player_a).toBeUndefined();
  });

  it('vision becomes null on the first event after revealFromRound and stays omitted afterwards', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    game.config.fog!.revealFromRound = game.turn.roundNumber;
    appendEvent(game, globalEventBus, 'round_start', { roundNumber: game.turn.roundNumber });
    appendEvent(game, globalEventBus, 'income', { roundNumber: game.turn.roundNumber });
    const events = await nonSseEvents(fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    const lastTwo = events.slice(-2);
    expect(lastTwo[0]!.type).toBe('round_start');
    expect(lastTwo[0]!.vision).toBeNull();
    expect(lastTwo[1]!.vision).toBeUndefined();
    const raw = (await app.inject({
      method: 'GET', url: `/api/games/${fog.gameId}/events`, headers: { 'x-spectator-token': fog.spectatorToken },
    })).body;
    expect(raw).not.toContain('fogViews');
    expect(raw).not.toContain('fogSeqs');
  });

  it('spectator SSE: history frames carry the same incremental vision; after= cursor resumes correctly', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const visionAtStart = expectedVision(game);
    moveHiddenUnit(game, 'player_a', 'player_b');
    const all = await sseEvents(fog.gameId, '', { 'x-spectator-token': fog.spectatorToken });
    expect(all.filter(e => e.vision !== undefined).map(e => e.type)).toEqual(['game_start', 'move']);
    sameVision(firstVision(all).vision, visionAtStart);
    // 续传 after=game_start.seq：增量是引擎全局固化，与客户端重连状态无关 → 补发帧里 move 仍带增量。
    const startSeq = game.events.find(e => e.type === 'game_start')!.seq;
    const resumed = await sseEvents(fog.gameId, `&after=${startSeq}`, { 'x-spectator-token': fog.spectatorToken });
    expect(resumed).toHaveLength(game.events.length - startSeq);
    expect(resumed.some(e => e.type === 'game_start')).toBe(false);
    expect(resumed.filter(e => e.vision !== undefined).map(e => e.type)).toEqual(['move']);
  });

  it('terminal public stream carries vision like spectator; player stream never does', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    moveHiddenUnit(game, 'player_a', 'player_b');
    await forceOver(fog.gameId);

    const pub = await nonSseEvents(fog.gameId);
    expect(pub.some(e => e.type === 'move')).toBe(true);
    expect(pub.filter(e => e.vision !== undefined).map(e => e.type)).toEqual(['game_start', 'move', 'game_over']);
    expect(pub.at(-1)!.vision).toBeNull();
    const pubSse = await sseEvents(fog.gameId, '', {});
    expect(pubSse.filter(e => e.vision !== undefined).map(e => e.type)).toEqual(['game_start', 'move', 'game_over']);

    // 终局 public 状态内嵌事件同样带 vision；fog.viewerVision 为 null（全图）。
    const { body: pubState } = await fetchFogState(app, fog.gameId);
    const embedded = (pubState as unknown as WireView).events;
    expect(embedded.filter(e => e.vision !== undefined).map(e => e.type)).toEqual(['game_start', 'move', 'game_over']);
    expect((pubState as unknown as WireView).fog.viewerVision).toBeNull();

    // 玩家三通道都不带 vision，整个响应体也不含该键。
    const { body: playerState } = await fetchFogState(app, fog.gameId, { player: fog.seats[0]!.token });
    for (const e of (playerState as unknown as WireView).events) expect(e.vision).toBeUndefined();
    expect((playerState as unknown as WireView).fog.viewerVision).toBeUndefined();
    const playerEvents = await nonSseEvents(fog.gameId, { 'x-player-token': fog.seats[0]!.token });
    for (const e of playerEvents) expect(e.vision).toBeUndefined();
    const playerSse = await sseEvents(fog.gameId, '', { 'x-player-token': fog.seats[0]!.token });
    for (const e of playerSse) expect(e.vision).toBeUndefined();
  });

  it('active public (anonymous) never carries vision on any channel', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    moveHiddenUnit(game, 'player_a', 'player_b');
    const pub = await nonSseEvents(fog.gameId);
    for (const e of pub) expect(e.vision).toBeUndefined();
    const pubSse = await sseEvents(fog.gameId, '', {});
    for (const e of pubSse) expect(e.vision).toBeUndefined();
    const { body } = await fetchFogState(app, fog.gameId);
    for (const e of (body as unknown as WireView).events) expect(e.vision).toBeUndefined();
    expect((body as unknown as WireView).fog.viewerVision).toBeUndefined();
  });

  it('a PUBLIC event carrying another seat\'s vision increment never leaks it to the active player', async () => {
    // 回归：引擎把 vision 增量固化在原始事件上，公开事件（round_start）也会带。player 投影对
    // 有固化表的事件走白名单新建对象（seq/type/timestamp/payload），vision 不随事件流出；
    // 此前用例只覆盖隐藏事件（整条被丢弃）与终局 player，未覆盖这条更强的路径。
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    moveHiddenUnit(game, 'player_a', 'player_b', 'round_start');
    // 前提：这条公开事件确实带了 B 的视野增量，且 A 的观者序号存在（A 看得见它）。
    const publicEv = game.events.find(e => e.type === 'round_start')!;
    expect(publicEv.vision).toBeDefined();
    expect(Object.keys(publicEv.vision!)).toContain('player_b');
    expect(publicEv.fogSeqs).toBeDefined();
    const seatA = (Object.keys(game.players) as PlayerId[]).find(id => id !== 'player_b')!;
    expect(typeof publicEv.fogSeqs![seatA]).toBe('number');
    const tokenA = fog.seats.find(s => s.id === seatA)!.token;

    const { res, body } = await fetchFogState(app, fog.gameId, { player: tokenA });
    expect(res.statusCode).toBe(200);
    for (const e of (body as unknown as WireView).events) expect(e.vision).toBeUndefined();
    expect((body as unknown as WireView).fog.viewerVision).toBeUndefined();
    // 注意不做全文 not.toContain('"vision"')：地图配置 fog.vision（兵种视野半径）是公开规则字段，同名。
    const http = await nonSseEvents(fog.gameId, { 'x-player-token': tokenA });
    expect(http.some(e => e.type === 'round_start')).toBe(true);
    for (const e of http) expect(e.vision).toBeUndefined();
    const sse = await sseEvents(fog.gameId, '', { 'x-player-token': tokenA });
    expect(sse.some(e => e.type === 'round_start')).toBe(true);
    for (const e of sse) expect(e.vision).toBeUndefined();
    // 对照：同一事件对观战者可见且带增量。
    const spec = await nonSseEvents(fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    const specEv = spec.find(e => e.type === 'round_start')!;
    expect(Object.keys(specEv.vision ?? {})).toContain('player_b');
  });

  it('legacy archive (fogViews but no vision, 4.0.1–4.0.3): only the last event is seeded with current vision', async () => {
    // 4.0.1 起就有 fogViews，所以不能用「无 fogViews」判旧档；判据是整局没有任何事件带 vision。
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    moveHiddenUnit(game, 'player_a', 'player_b');
    // 模拟旧档：抹掉全部 vision，保留 fogViews / fogSeqs。
    for (const e of game.events) { delete e.vision; expect(e.fogViews).toBeDefined(); }
    const current = expectedVision(game);

    const spec = await nonSseEvents(fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    const withVision = spec.filter(e => e.vision !== undefined);
    expect(withVision).toHaveLength(1);
    expect(spec.at(-1)!.vision).toBeDefined();
    sameVision(spec.at(-1)!.vision, current);
    // 三通道一致；观战状态 viewerVision 仍是此刻全量。
    const sse = await sseEvents(fog.gameId, '', { 'x-spectator-token': fog.spectatorToken });
    expect(sse.filter(e => e.vision !== undefined)).toHaveLength(1);
    sameVision(sse.at(-1)!.vision, current);
    const { body } = await fetchFogState(app, fog.gameId, { spectator: fog.spectatorToken });
    expect((body as unknown as WireView).events.filter(e => e.vision !== undefined)).toHaveLength(1);
    // 进行中 player 仍不带（旧档补种子只针对观战）。
    const http = await nonSseEvents(fog.gameId, { 'x-player-token': fog.seats[0]!.token });
    for (const e of http) expect(e.vision).toBeUndefined();

    // 对照：4.0.4+ 的局（已有固化 vision）末条无变化时绝不补。
    app = await startTestServer();
    const fresh = await createFogGame(app);
    const g2 = globalStore.get(fresh.gameId)!;
    appendEvent(g2, globalEventBus, 'income', { roundNumber: g2.turn.roundNumber });
    const spec2 = await nonSseEvents(fresh.gameId, { 'x-spectator-token': fresh.spectatorToken });
    expect(spec2.at(-1)!.type).toBe('income');
    expect(spec2.at(-1)!.vision).toBeUndefined();
  });

  it('spectator state embedded events match the non-SSE list and end at fog.viewerVision', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const visionAtStart = expectedVision(game);
    moveHiddenUnit(game, 'player_a', 'player_b');
    const { body } = await fetchFogState(app, fog.gameId, { spectator: fog.spectatorToken });
    const events = (body as unknown as WireView).events;
    sameVision(firstVision(events).vision, visionAtStart);
    expect(events.filter(e => e.vision !== undefined).map(e => e.type)).toEqual(['game_start', 'move']);
    // 状态里的 fog.viewerVision 是「此刻」各座位完整视野（移动后）。
    sameVision((body as unknown as WireView).fog.viewerVision, expectedVision(game));
    // 与非 SSE 列表逐条一致。
    const list = await nonSseEvents(fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    expect(list.map(e => [e.seq, e.type, e.vision])).toEqual(events.map(e => [e.seq, e.type, e.vision]));
  });
});

// ------------------------------------------------------------------ 常驻 SSE 连接
// 现有 SSE 用例全部用 close=true 一次拿完整流（握手期历史帧）。常驻连接（不带 close）
// 的实时帧走 events.ts 里的 subscribe 回调：观战用 projectSpectatorEvent(game, ev, true)
// （frozen=true：只透传引擎固化的 vision，永不补种子），玩家/匿名走固化表白名单投影。
// 这里直接调路由 handler + 伪造 raw（与 fog-sse.test.ts 同法）：appendEvent 同步触发
// bus.emit → pump → raw.write，所以 appendEvent 返回后帧已落盘，不需要等待。

class LiveRaw extends EventEmitter {
  frames: string[] = [];
  writableLength = 0;
  writableEnded = false;
  destroyed = false;
  writeHead(): void {}
  write(frame: string): boolean {
    this.frames.push(frame);
    return true;
  }
  end(): void {
    this.writableEnded = true;
    this.emit('close');
  }
  destroy(): void {
    this.destroyed = true;
    this.emit('close');
  }
}

async function connectLive(raw: LiveRaw, gameId: string, headers: Record<string, string>): Promise<void> {
  let handler: ((req: unknown, reply: unknown) => Promise<unknown>) | undefined;
  await eventsRoutes({
    get: (_path: string, route: typeof handler) => { handler = route; },
  } as unknown as FastifyInstance);
  await handler!({
    params: { id: gameId },
    query: {},
    headers: { accept: 'text/event-stream', ...headers },
    ip: '127.0.0.1',
  }, { raw, hijack() {} });
}

type LiveFrame = { type: string; event: WireEvent; text: string };

/** 把 raw 里累积的帧按 SSE 事件边界（空行）切开；只保留带 data: 的事件帧，忽略 retry/心跳。 */
function liveFrames(raw: LiveRaw): LiveFrame[] {
  const out: LiveFrame[] = [];
  for (const block of raw.frames.join('').split('\n\n')) {
    const dataLine = block.split('\n').find(line => line.startsWith('data: '));
    if (!dataLine) continue;
    out.push({ type: '', event: JSON.parse(dataLine.slice(6)) as WireEvent, text: block });
    out.at(-1)!.type = out.at(-1)!.event.type;
  }
  return out;
}

describe('resident SSE connection (no close): live vision frames', () => {
  /** 挪 A 自己的一个单位，且挑一个「B 的视野也不变」的步长，使增量严格只含 A。 */
  function moveOwnUnitOnlyA(game: GameState): Record<string, string[]> {
    const before = expectedVision(game);
    const seatA = 'player_a' as PlayerId;
    const others = (Object.keys(game.players) as PlayerId[]).filter(id => id !== seatA);
    for (const step of [1, 2, 3]) {
      for (const unit of game.units.filter(u => u.owner === seatA && u.alive)) {
        for (const [dq, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]] as const) {
          const fromQ = unit.q;
          const fromR = unit.r;
          unit.q += dq * step;
          unit.r += dr * step;
          game.stateVersion = (game.stateVersion ?? 0) + 1;
          const after = expectedVision(game);
          const changed = changedSeats(before, after);
          if (changed.length === 1 && changed[0] === seatA) {
            appendEvent(game, globalEventBus, 'move', {
              owner: seatA, unitId: unit.id, fromQ, fromR, toQ: unit.q, toR: unit.r,
            });
            return after;
          }
          unit.q = fromQ;
          unit.r = fromR;
          game.stateVersion = (game.stateVersion ?? 0) + 1;
        }
      }
    }
    throw new Error('no move changes only player_a\'s vision on this map');
  }

  it('spectator: baseline → A-only delta → quiet event without vision key, all on one open connection', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const raw = new LiveRaw();
    await connectLive(raw, fog.gameId, { 'x-spectator-token': fog.spectatorToken });

    // 1) 握手期历史帧：首条带 vision 的是 game_start 全量基线（含所有已入座座位）。
    const history = liveFrames(raw);
    const baseline = history.find(f => f.event.vision !== undefined)!;
    expect(baseline.type).toBe('game_start');
    sameVision(baseline.event.vision!, expectedVision(game));
    const historyCount = history.length;
    raw.frames.length = 0;

    // 2) 只影响 A 的事件：同一连接上只收到 A 增量（只含 A 的键，其他座位不出现）。
    const afterMove = moveOwnUnitOnlyA(game);
    const deltaFrames = liveFrames(raw);
    expect(deltaFrames).toHaveLength(1);
    expect(deltaFrames[0]!.type).toBe('move');
    expect(Object.keys(deltaFrames[0]!.event.vision!)).toEqual(['player_a']);
    expect(deltaFrames[0]!.event.vision!.player_a).toEqual(afterMove.player_a);
    for (const id of Object.keys(game.players)) {
      if (id !== 'player_a') expect(id in (deltaFrames[0]!.event.vision ?? {})).toBe(false);
    }
    raw.frames.length = 0;

    // 3) 无视野变化的事件：不带 vision 键（不是 undefined/null 占位）。
    appendEvent(game, globalEventBus, 'income', { roundNumber: game.turn.roundNumber });
    const quiet = liveFrames(raw);
    expect(quiet).toHaveLength(1);
    expect(quiet[0]!.type).toBe('income');
    expect('vision' in quiet[0]!.event).toBe(false);
    expect(quiet[0]!.text).not.toContain('"vision":undefined');
    expect(quiet[0]!.text).not.toContain('"vision":null');
    // 帧原文里不应有任何事件级 vision 键（payload 里也没有同名配置字段，income 很干净）。
    expect(quiet[0]!.text).not.toContain('"vision"');
    expect(raw.destroyed).toBe(false);
    expect(raw.writableEnded).toBe(false);
  });

  it('spectator: after game over the live frame carries vision null, later frames omit the key', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const raw = new LiveRaw();
    await connectLive(raw, fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    raw.frames.length = 0;
    await forceOver(fog.gameId);
    // 引擎在 game_over 上固化 null（终局 = 全图），常驻观战帧原样透传。
    const over = liveFrames(raw);
    expect(over.map(f => f.type)).toContain('game_over');
    expect(over.find(f => f.type === 'game_over')!.event.vision).toBeNull();
    raw.frames.length = 0;
    // 终局后再发事件：两侧都是全图 → 不再重复携带。
    appendEvent(game, globalEventBus, 'income', { roundNumber: game.turn.roundNumber });
    const after = liveFrames(raw);
    expect(after).toHaveLength(1);
    expect('vision' in after[0]!.event).toBe(false);
  });

  it('player and anonymous resident connections never carry a vision key on any live frame', async () => {
    app = await startTestServer();
    const fog = await createFogGame(app);
    const game = globalStore.get(fog.gameId)!;
    const playerRaw = new LiveRaw();
    const anonRaw = new LiveRaw();
    await connectLive(playerRaw, fog.gameId, { 'x-player-token': fog.seats[0]!.token });
    await connectLive(anonRaw, fog.gameId, {});
    // 握手期历史帧就已不得带键（防泄露回归从连接一开始就生效）。
    for (const r of [playerRaw, anonRaw]) {
      for (const f of liveFrames(r)) expect('vision' in f.event).toBe(false);
      r.frames.length = 0;
    }
    // 同一时刻观战连接上会看到 A 增量与公开事件，用来证明事件确实发生了且确实带键。
    const specRaw = new LiveRaw();
    await connectLive(specRaw, fog.gameId, { 'x-spectator-token': fog.spectatorToken });
    specRaw.frames.length = 0;
    moveOwnUnitOnlyA(game);
    appendEvent(game, globalEventBus, 'round_start', { roundNumber: game.turn.roundNumber });
    const specTypes = liveFrames(specRaw).filter(f => 'vision' in f.event).map(f => f.type);
    expect(specTypes).toEqual(['move']);

    // 玩家（A 自己挪动，A 看得见自己的 move；round_start 公开）与匿名（只有公开事件）
    for (const r of [playerRaw, anonRaw]) {
      const frames = liveFrames(r);
      expect(frames.length).toBeGreaterThan(0);
      for (const f of frames) {
        expect('vision' in f.event).toBe(false);
        expect(f.text).not.toContain('"vision"');
      }
    }
    expect(liveFrames(playerRaw).map(f => f.type)).toContain('move');
    expect(liveFrames(anonRaw).map(f => f.type)).toContain('round_start');
    expect(liveFrames(anonRaw).map(f => f.type)).not.toContain('move');
  });
});
