// tests/api/fog-standoff.test.ts
// 内置多模式地图 standoff（对峙之地）的迷雾变体：建局配置、三观者投影与终局公开。
// 与 fog-trench-run 同口径；本图默认模式是同时回合，几何与兵种已是迷雾口径，变体只覆盖
// 视野（3/2/2/1/1）、揭雾轮（16）、回合上限（18）与经济（基础 / 补给站收入 6）。
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startTestServer } from '../helpers.js';
import { globalStore } from '../../src/state/store.js';
import { appendEvent } from '../../src/engine/events.js';
import { globalEventBus } from '../../src/events/bus.js';
import { closeSseConnections } from '../../src/api/events.js';
import { fetchFogState, sseDataLines } from './fog-fixtures.js';

let app: FastifyInstance;

afterEach(async () => {
  closeSseConnections();
  for (const id of globalStore.list()) await globalStore.delete(id);
  if (app) await app.close();
});

interface Seat { id: string; token: string }

async function createStandoffFog(app: FastifyInstance, maxPlayers = 2) {
  const create = await app.inject({
    method: 'POST',
    url: '/api/games',
    payload: { mapId: 'standoff', mode: 'fog', maxPlayers, playerName: 'A' },
  });
  expect(create.statusCode, create.body).toBe(200);
  const created = create.json() as {
    gameId: string;
    hostToken: string;
    player: Seat;
    spectatorToken: string;
    lobby: { mode: string };
  };
  expect(created.lobby.mode).toBe('fog');
  expect(created.spectatorToken).toMatch(/^[0-9a-f]{32}$/);
  const seats: Seat[] = [created.player];
  for (let index = 1; index < maxPlayers; index++) {
    const join = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/join`,
      payload: { name: `P${index}` },
    });
    expect(join.statusCode, join.body).toBe(200);
    seats.push(join.json().player as Seat);
  }
  const start = await app.inject({
    method: 'POST',
    url: `/api/games/${created.gameId}/start`,
    headers: { 'x-host-token': created.hostToken },
  });
  expect(start.statusCode, start.body).toBe(200);
  return { ...created, seats };
}

/** 固化一条属于对方单位的移动事件：开局两侧相距 10 格互不可见，它只应进入观战流。 */
function appendHiddenMove(gameId: string) {
  const game = globalStore.get(gameId)!;
  const mover = game.units.find(unit => unit.owner === 'player_b')!;
  appendEvent(game, globalEventBus, 'move', {
    owner: 'player_b',
    unitId: mover.id,
    fromQ: mover.q,
    fromR: mover.r,
    toQ: mover.q,
    toR: mover.r - 1,
  });
  return { game, mover, hiddenUnitId: mover.id };
}

describe('standoff fog variant API', () => {
  it('creates the fog variant from the simultaneous baseline and projects state, non-SSE events and SSE per viewer', async () => {
    app = await startTestServer();
    const { gameId, seats, spectatorToken } = await createStandoffFog(app);
    const initial = await fetchFogState(app, gameId, { player: seats[0]!.token });
    expect(initial.res.statusCode).toBe(200);
    const initialBody = initial.body as typeof initial.body & {
      config: Record<string, any>;
      rules: Record<string, string | boolean>;
      headquarters: Record<string, { hp: number; q: number; r: number }>;
      turn: Record<string, unknown>;
      artillery: unknown;
    };
    expect(initialBody.config.mode).toBe('fog');
    expect(initialBody.config.supportedModes).toEqual(['simultaneous', 'fog']);
    // 基线没有贴目与炮火，变体无需显式移除；只覆盖视野、回合上限与经济。
    expect(initialBody.config.balance.komi).toBeUndefined();
    expect(initialBody.config.annihilation).toBeUndefined();
    expect(initialBody.config.fog).toEqual({
      vision: { scout: 3, ranger: 2, infantry: 2, support: 1, heavy: 1 },
      revealFromRound: 16,
    });
    expect(initialBody.config.headquartersSpec).toEqual({ hp: 200, defense: 6 });
    expect(initialBody.config.balance).toMatchObject({
      startingSupplies: 120, baseIncome: 6, actionsPerTurn: 5, maxTurns: 18,
      comebackSupply: { startRound: 4, scoreGapPercent: 40, amountPerRound: 12 },
    });
    expect(initialBody.config.balance.controlPointTypes.supply.income).toBe(6);
    expect(initialBody.rules).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: true });
    expect(initialBody.turn.currentPlayerId).toBeNull();
    expect(initialBody.artillery).toBeNull();
    expect(Object.values(initialBody.headquarters).map(hq => hq.hp)).toEqual([200, 200]);
    expect(initialBody.fog).toMatchObject({ enabled: true, revealed: false });
    // 开局只见己方 3 个初始单位；21 格视野里没有中心，也看不到对面的任何单位。
    expect(initialBody.units).toHaveLength(3);
    expect(initialBody.units.every(unit => unit.owner === seats[0]!.id)).toBe(true);
    expect(initialBody.fog.visibleCells).toHaveLength(21);
    expect(initialBody.fog.visibleCells).not.toContain('0,0');
    expect(initialBody.fog.lastSeen).toEqual([]);

    const { game, hiddenUnitId } = appendHiddenMove(gameId);
    const aHeaders = { 'x-player-token': seats[0]!.token };
    const bHeaders = { 'x-player-token': seats[1]!.token };
    const spectatorHeaders = { 'x-spectator-token': spectatorToken };

    // 玩家 A：自己的单位与己方事件；对方的单位 id 与事件一个都不泄漏（状态 / 事件列表 / SSE）。
    const { res: resA, body: viewA } = await fetchFogState(app, gameId, { player: seats[0]!.token });
    expect(resA.statusCode).toBe(200);
    expect(viewA.units.map(unit => unit.id)).toHaveLength(3);
    expect(viewA.units.every(unit => unit.owner === seats[0]!.id)).toBe(true);
    expect(resA.body).not.toContain(hiddenUnitId);
    expect(viewA.fog.enabled).toBe(true);
    expect(viewA.fog.revealed).toBe(false);
    expect(viewA.events.some(event => event.type === 'move')).toBe(false);
    expect(viewA.plan.queues.player_b).toBeUndefined();
    const eventsA = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers: aHeaders });
    expect(eventsA.statusCode).toBe(200);
    expect(eventsA.body).not.toContain(hiddenUnitId);
    expect((eventsA.json() as { events: { type: string }[] }).events.some(event => event.type === 'move')).toBe(false);
    const sseA = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events?close=true`,
      headers: { accept: 'text/event-stream', ...aHeaders },
    });
    expect(sseA.statusCode).toBe(200);
    expect(sseA.body).not.toContain(hiddenUnitId);
    expect(sseDataLines(sseA.body).some(event => event.type === 'move')).toBe(false);

    // 玩家 B：自己的单位（含移动者）与自己的行动事件可见。
    const { body: viewB } = await fetchFogState(app, gameId, { player: seats[1]!.token });
    expect(viewB.units).toHaveLength(3);
    expect(viewB.units.every(unit => unit.owner === seats[1]!.id)).toBe(true);
    expect(viewB.events.some(event => event.type === 'move')).toBe(true);
    const eventsB = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers: bHeaders });
    expect(eventsB.body).toContain(hiddenUnitId);
    expect((eventsB.json() as { events: { type: string }[] }).events.some(event => event.type === 'move')).toBe(true);

    // 匿名 public：不是全量观战，单位为空、只有公开事件。
    const { res: resPublic, body: viewPublic } = await fetchFogState(app, gameId);
    expect(resPublic.statusCode).toBe(200);
    expect(viewPublic.units).toEqual([]);
    expect(viewPublic.fog).toEqual({ enabled: true, revealed: false, visibleCells: [], lastSeen: [] });
    expect(viewPublic.events.some(event => event.type === 'move')).toBe(false);
    expect(resPublic.body).not.toContain(hiddenUnitId);
    const eventsPublic = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events` });
    expect(eventsPublic.statusCode).toBe(200);
    expect(eventsPublic.body).not.toContain(hiddenUnitId);
    expect((eventsPublic.json() as { events: { type: string }[] }).events.some(event => event.type === 'move')).toBe(false);
    const ssePublic = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events?close=true`,
      headers: { accept: 'text/event-stream' },
    });
    expect(ssePublic.statusCode).toBe(200);
    expect(ssePublic.body).not.toContain(hiddenUnitId);
    expect(sseDataLines(ssePublic.body).some(event => event.type === 'move')).toBe(false);

    // 观战令牌：全量 6 个单位、状态 / 事件列表 / SSE 都带那条移动事件。
    const { res: resSpectator, body: viewSpectator } = await fetchFogState(app, gameId, { spectator: spectatorToken });
    expect(resSpectator.statusCode).toBe(200);
    expect(viewSpectator.units).toHaveLength(6);
    expect(viewSpectator.fog.revealed).toBe(true);
    expect(viewSpectator.events.some(event => event.type === 'move')).toBe(true);
    const eventsSpectator = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events`, headers: spectatorHeaders,
    });
    expect(eventsSpectator.statusCode).toBe(200);
    expect(eventsSpectator.body).toContain(hiddenUnitId);
    const sseSpectator = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events?close=true`,
      headers: { accept: 'text/event-stream', ...spectatorHeaders },
    });
    expect(sseSpectator.statusCode).toBe(200);
    expect(sseSpectator.body).toContain(hiddenUnitId);
    expect(sseDataLines(sseSpectator.body)).toHaveLength(game.events.length);
  });

  it('serves terminal public as full state, event list and SSE without or with stale/other-game tokens', async () => {
    app = await startTestServer();
    const { gameId, hostToken, spectatorToken } = await createStandoffFog(app);
    const { game, hiddenUnitId } = appendHiddenMove(gameId);
    const other = await app.inject({
      method: 'POST',
      url: '/api/games',
      payload: { mapId: 'fog-harbor', maxPlayers: 2, playerName: 'Other' },
    });
    expect(other.statusCode).toBe(200);
    const otherToken = other.json().spectatorToken as string;
    expect(otherToken).toMatch(/^[0-9a-f]{32}$/);
    expect(otherToken).not.toBe(spectatorToken);

    const eliminated = await app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/host/eliminate`,
      headers: { 'x-host-token': hostToken },
      payload: { playerId: 'player_b' },
    });
    expect(eliminated.statusCode, eliminated.body).toBe(200);
    expect(game.phase).toBe('game_over');
    const livingUnits = game.units.filter(unit => unit.alive).length;

    const authVariants: Array<[string, Record<string, string>]> = [
      ['anonymous', {}],
      ['invalid', { 'x-spectator-token': 'deadbeefdeadbeefdeadbeefdeadbeef' }],
      ['other-game', { 'x-spectator-token': otherToken }],
    ];
    for (const [label, auth] of authVariants) {
      const state = await app.inject({ method: 'GET', url: `/api/games/${gameId}`, headers: auth });
      expect(state.statusCode, label).toBe(200);
      const body = state.json() as {
        units: unknown[];
        fog: { revealed: boolean };
        events: { seq: number; type: string }[];
        adjudication: { scores: Record<string, { armyValue?: number }> };
      };
      expect(body.units, label).toHaveLength(livingUnits);
      expect(body.fog.revealed, label).toBe(true);
      expect(body.events.map(event => event.seq), label).toEqual(game.events.map(event => event.seq));
      expect(body.events.some(event => event.type === 'move'), label).toBe(true);
      expect(state.body, label).toContain(hiddenUnitId);
      expect(typeof body.adjudication.scores.player_b?.armyValue, label).toBe('number');

      const events = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers: auth });
      expect(events.statusCode, label).toBe(200);
      expect(events.body, label).toContain(hiddenUnitId);
      const eventList = (events.json() as { events: { seq: number; type: string }[] }).events;
      expect(eventList.map(event => event.seq), label).toEqual(game.events.map(event => event.seq));
      expect(eventList.some(event => event.type === 'move'), label).toBe(true);

      const sse = await app.inject({
        method: 'GET',
        url: `/api/games/${gameId}/events?close=true`,
        headers: { accept: 'text/event-stream', ...auth },
      });
      expect(sse.statusCode, label).toBe(200);
      expect(sse.body, label).toContain(hiddenUnitId);
      const lines = sseDataLines(sse.body);
      expect(lines.map(event => event.seq), label).toEqual(game.events.map(event => event.seq));
      expect(lines.some(event => event.type === 'move'), label).toBe(true);
    }
  });

  it('opens every standoff layout (2 / 3 / 6 players) to the fog variant and keeps each seat blind at the start', async () => {
    app = await startTestServer();
    for (const count of [3, 6]) {
      const { gameId, seats } = await createStandoffFog(app, count);
      for (const seat of seats) {
        const { res, body } = await fetchFogState(app, gameId, { player: seat.token });
        expect(res.statusCode).toBe(200);
        expect(body.config.mode).toBe('fog');
        expect(body.units.map(unit => unit.owner)).toEqual([seat.id, seat.id, seat.id]);
        expect(body.fog.revealed).toBe(false);
        expect(body.fog.visibleCells).toHaveLength(21);
        expect(body.fog.visibleCells).not.toContain('0,0');
        expect(body.fog.lastSeen).toEqual([]);
      }
      const { body: viewPublic } = await fetchFogState(app, gameId);
      expect(viewPublic.units).toEqual([]);
      await globalStore.delete(gameId);
    }

    // 大厅期改人数同样按地图布局放行；未声明的模式明确拒绝并列出可选模式。
    const lobby = await app.inject({
      method: 'POST',
      url: '/api/games',
      payload: { mapId: 'standoff', mode: 'fog', maxPlayers: 2, playerName: 'A' },
    });
    expect(lobby.statusCode, lobby.body).toBe(200);
    const gameId = lobby.json().gameId as string;
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/games/${gameId}/host/max-players`,
      headers: { 'x-host-token': lobby.json().hostToken },
      payload: { maxPlayers: 6 },
    });
    expect(patched.statusCode, patched.body).toBe(200);

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/games',
      payload: { mapId: 'standoff', mode: 'royale', maxPlayers: 2, playerName: 'A' },
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().code).toBe('mode_not_supported');
    expect(rejected.json().error).toContain('可选模式：同时、迷雾+同时');
  });
});
