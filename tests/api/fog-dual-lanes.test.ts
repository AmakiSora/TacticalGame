// tests/api/fog-dual-lanes.test.ts
// 内置多模式地图 dual-lanes 的迷雾变体：建局配置、三观者投影与终局公开。
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startTestServer } from '../helpers.js';
import { createUnitFromConfig, globalStore } from '../../src/state/store.js';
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

async function createDualLanesFog() {
  app = await startTestServer();
  const create = await app.inject({
    method: 'POST',
    url: '/api/games',
    payload: { mapId: 'dual-lanes', mode: 'fog', maxPlayers: 2, playerName: 'A' },
  });
  expect(create.statusCode, create.body).toBe(200);
  const created = create.json() as {
    gameId: string;
    hostToken: string;
    player: { id: string; token: string };
    spectatorToken: string;
  };
  expect(created.spectatorToken).toMatch(/^[0-9a-f]{32}$/);
  const join = await app.inject({
    method: 'POST',
    url: `/api/games/${created.gameId}/join`,
    payload: { name: 'B' },
  });
  expect(join.statusCode, join.body).toBe(200);
  const opponent = join.json().player as { id: string; token: string };
  const start = await app.inject({
    method: 'POST',
    url: `/api/games/${created.gameId}/start`,
    headers: { 'x-host-token': created.hostToken },
  });
  expect(start.statusCode, start.body).toBe(200);
  return { ...created, seats: [created.player, opponent] };
}

/** dual-lanes 没有初始单位；补两名远隔双线的侦察兵并固化一条隐藏移动事件。 */
function addLaneScouts(gameId: string) {
  const game = globalStore.get(gameId)!;
  const hqA = game.headquarters.player_a!;
  const hqB = game.headquarters.player_b!;
  const aQ = hqA.q + (hqA.q < 0 ? 1 : -1);
  const bQ = hqB.q + (hqB.q < 0 ? 1 : -1);
  const aScout = createUnitFromConfig(game.config, 'player_a', 'scout', aQ, hqA.r);
  const bScout = createUnitFromConfig(game.config, 'player_b', 'scout', bQ, hqB.r);
  game.units.push(aScout, bScout);
  game.stateVersion = (game.stateVersion ?? 0) + 1;
  appendEvent(game, globalEventBus, 'move', {
    owner: 'player_b',
    unitId: bScout.id,
    fromQ: bQ,
    fromR: hqB.r,
    toQ: bQ + (bQ > 0 ? -1 : 1),
    toR: hqB.r,
  });
  return { game, aScout, bScout };
}

describe('dual-lanes fog variant API', () => {
  it('creates the fog variant and projects state, non-SSE events and SSE for every viewer', async () => {
    const { gameId, seats, spectatorToken } = await createDualLanesFog();
    const initial = await fetchFogState(app, gameId, { player: seats[0]!.token });
    expect(initial.res.statusCode).toBe(200);
    const initialBody = initial.body as typeof initial.body & { config: Record<string, any> };
    expect(initialBody.config.mode).toBe('fog');
    expect(initialBody.config.supportedModes).toEqual(['standard', 'simultaneous', 'fog']);
    expect(initialBody.config.balance.komi).toBeUndefined();
    expect(initialBody.config.balance.startingSupplies).toBe(208);
    expect(initialBody.config.balance.actionsPerTurn).toBe(5);
    expect(initialBody.config.fog).toEqual({
      vision: { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 },
      revealFromRound: null,
    });
    expect(initialBody.fog).toMatchObject({ enabled: true, revealed: false });
    expect(initialBody.units).toEqual([]);

    const { game, aScout, bScout } = addLaneScouts(gameId);
    const aHeaders = { 'x-player-token': seats[0]!.token };
    const bHeaders = { 'x-player-token': seats[1]!.token };
    const spectatorHeaders = { 'x-spectator-token': spectatorToken };

    // 玩家 A：只看得到自己的侦察兵和己方视野事件。
    const { res: resA, body: viewA } = await fetchFogState(app, gameId, { player: seats[0]!.token });
    expect(resA.statusCode).toBe(200);
    expect(viewA.units.map(unit => unit.id)).toEqual([aScout.id]);
    expect(resA.body).not.toContain(bScout.id);
    expect(viewA.fog.enabled).toBe(true);
    expect(viewA.fog.revealed).toBe(false);
    expect(viewA.events.some(event => event.type === 'move')).toBe(false);
    expect(viewA.plan.queues.player_b).toBeUndefined();
    const eventsA = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers: aHeaders });
    expect(eventsA.statusCode).toBe(200);
    expect(eventsA.body).not.toContain(bScout.id);
    expect((eventsA.json() as { events: { type: string }[] }).events.some(event => event.type === 'move')).toBe(false);
    const sseA = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events?close=true`,
      headers: { accept: 'text/event-stream', ...aHeaders },
    });
    expect(sseA.statusCode).toBe(200);
    expect(sseA.body).not.toContain(bScout.id);
    expect(sseDataLines(sseA.body).some(event => event.type === 'move')).toBe(false);

    // 玩家 B：自己的单位与自己的行动事件可见。
    const { body: viewB } = await fetchFogState(app, gameId, { player: seats[1]!.token });
    expect(viewB.units.map(unit => unit.id)).toEqual([bScout.id]);
    expect(viewB.events.some(event => event.type === 'move')).toBe(true);
    const eventsB = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers: bHeaders });
    expect(eventsB.body).toContain(bScout.id);
    expect((eventsB.json() as { events: { type: string }[] }).events.some(event => event.type === 'move')).toBe(true);

    // 匿名 public：不是全量观战，单位为空、只有公开事件。
    const { res: resPublic, body: viewPublic } = await fetchFogState(app, gameId);
    expect(resPublic.statusCode).toBe(200);
    expect(viewPublic.units).toEqual([]);
    expect(viewPublic.fog).toEqual({ enabled: true, revealed: false, visibleCells: [], lastSeen: [] });
    expect(viewPublic.events.some(event => event.type === 'move')).toBe(false);
    expect(resPublic.body).not.toContain(bScout.id);
    const eventsPublic = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events` });
    expect(eventsPublic.statusCode).toBe(200);
    expect(eventsPublic.body).not.toContain(bScout.id);
    expect((eventsPublic.json() as { events: { type: string }[] }).events.some(event => event.type === 'move')).toBe(false);
    const ssePublic = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events?close=true`,
      headers: { accept: 'text/event-stream' },
    });
    expect(ssePublic.statusCode).toBe(200);
    expect(ssePublic.body).not.toContain(bScout.id);
    expect(sseDataLines(ssePublic.body).some(event => event.type === 'move')).toBe(false);

    // 观战令牌：全量状态、事件列表与 SSE。
    const { res: resSpectator, body: viewSpectator } = await fetchFogState(app, gameId, { spectator: spectatorToken });
    expect(resSpectator.statusCode).toBe(200);
    expect(viewSpectator.units).toHaveLength(2);
    expect(viewSpectator.fog.revealed).toBe(true);
    expect(viewSpectator.events.some(event => event.type === 'move')).toBe(true);
    const eventsSpectator = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events`, headers: spectatorHeaders,
    });
    expect(eventsSpectator.statusCode).toBe(200);
    expect(eventsSpectator.body).toContain(bScout.id);
    const sseSpectator = await app.inject({
      method: 'GET', url: `/api/games/${gameId}/events?close=true`,
      headers: { accept: 'text/event-stream', ...spectatorHeaders },
    });
    expect(sseSpectator.statusCode).toBe(200);
    expect(sseSpectator.body).toContain(bScout.id);
    expect(sseDataLines(sseSpectator.body)).toHaveLength(game.events.length);
  });

  it('serves terminal public as full state, event list and SSE without or with stale/other-game tokens', async () => {
    const { gameId, hostToken, seats, spectatorToken } = await createDualLanesFog();
    const { game, bScout } = addLaneScouts(gameId);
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
      expect(state.body, label).toContain(bScout.id);
      expect(typeof body.adjudication.scores.player_b?.armyValue, label).toBe('number');

      const events = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers: auth });
      expect(events.statusCode, label).toBe(200);
      expect(events.body, label).toContain(bScout.id);
      const eventList = (events.json() as { events: { seq: number; type: string }[] }).events;
      expect(eventList.map(event => event.seq), label).toEqual(game.events.map(event => event.seq));
      expect(eventList.some(event => event.type === 'move'), label).toBe(true);

      const sse = await app.inject({
        method: 'GET',
        url: `/api/games/${gameId}/events?close=true`,
        headers: { accept: 'text/event-stream', ...auth },
      });
      expect(sse.statusCode, label).toBe(200);
      expect(sse.body, label).toContain(bScout.id);
      const lines = sseDataLines(sse.body);
      expect(lines.map(event => event.seq), label).toEqual(game.events.map(event => event.seq));
      expect(lines.some(event => event.type === 'move'), label).toBe(true);
    }
  });
});
