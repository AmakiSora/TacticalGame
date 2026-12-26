// tests/api/fog-paths.test.ts
// fog-paths 真实地图的保密 / 终局公开回归：状态、非 SSE 事件、SSE × player / spectator / public。
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startTestServer } from '../helpers.js';
import { globalStore } from '../../src/state/store.js';
import { loadMaps } from '../../src/config/loader.js';
import { closeSseConnections } from '../../src/api/events.js';
import { fetchFogState, sseDataLines } from './fog-fixtures.js';

let app: FastifyInstance;

beforeAll(() => loadMaps());
afterAll(() => loadMaps());
afterEach(async () => {
  closeSseConnections();
  for (const id of globalStore.list()) await globalStore.delete(id);
  if (app) await app.close();
});

async function createFogPathsGame() {
  app = await startTestServer();
  const create = await app.inject({
    method: 'POST',
    url: '/api/games',
    payload: { mapId: 'fog-paths', maxPlayers: 2, playerName: 'A' },
  });
  expect(create.statusCode).toBe(200);
  const created = create.json() as {
    gameId: string; hostToken: string; player: { token: string }; spectatorToken: string;
  };
  const join = await app.inject({
    method: 'POST', url: `/api/games/${created.gameId}/join`, payload: { name: 'B' },
  });
  expect(join.statusCode).toBe(200);
  const start = await app.inject({
    method: 'POST', url: `/api/games/${created.gameId}/start`,
    headers: { 'x-host-token': created.hostToken },
  });
  expect(start.statusCode).toBe(200);
  return created;
}

async function fetchEvents(gameId: string, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers });
  expect(res.statusCode).toBe(200);
  return (res.json() as { events: { seq: number; type: string; payload: Record<string, unknown> }[] }).events;
}

async function fetchSse(gameId: string, headers: Record<string, string> = {}) {
  const res = await app.inject({
    method: 'GET', url: `/api/games/${gameId}/events?close=true`,
    headers: { accept: 'text/event-stream', ...headers },
  });
  expect(res.statusCode).toBe(200);
  return sseDataLines(res.body);
}

describe('fog-paths API projection', () => {
  it('hides enemy units from player in state, non-SSE events and SSE; spectator sees all; public sees none', async () => {
    const created = await createFogPathsGame();
    const game = globalStore.get(created.gameId)!;
    const enemy = game.units.find(unit => unit.owner === 'player_b')!;
    const allUnits = game.units.length;
    expect(allUnits).toBe(6);

    // player：状态与两个事件通道都看不到隐藏敌军。
    const playerState = await fetchFogState(app, created.gameId, { player: created.player.token });
    expect(playerState.body.units.length).toBeLessThan(allUnits);
    expect(playerState.body.units.some(unit => unit.owner === 'player_b')).toBe(false);
    expect(JSON.stringify(playerState.body)).not.toContain(enemy.id);
    const playerHeaders = { 'x-player-token': created.player.token };
    expect(JSON.stringify(await fetchEvents(created.gameId, playerHeaders))).not.toContain(enemy.id);
    expect(JSON.stringify(await fetchSse(created.gameId, playerHeaders))).not.toContain(enemy.id);

    // spectator：全量。
    const spectatorState = await fetchFogState(app, created.gameId, { spectator: created.spectatorToken });
    expect(spectatorState.body.units).toHaveLength(allUnits);
    expect(spectatorState.body.fog.revealed).toBe(true);

    // public：进行中只有安全投影。
    const publicState = await fetchFogState(app, created.gameId);
    expect(publicState.body.units).toEqual([]);
    expect(publicState.body.fog.revealed).toBe(false);
    expect(JSON.stringify(await fetchEvents(created.gameId))).not.toContain(enemy.id);
    expect(JSON.stringify(await fetchSse(created.gameId))).not.toContain(enemy.id);
  });

  it('terminal public is full in state, non-SSE events and SSE with no token or a bogus / other-game token', async () => {
    const created = await createFogPathsGame();
    const game = globalStore.get(created.gameId)!;
    const other = await app.inject({
      method: 'POST', url: '/api/games',
      payload: { mapId: 'fog-harbor', maxPlayers: 2, playerName: 'Other' },
    });
    const otherToken = (other.json() as { spectatorToken: string }).spectatorToken;

    const adjudicated = await app.inject({
      method: 'POST', url: `/api/games/${created.gameId}/force-adjudicate`,
    });
    expect(adjudicated.statusCode).toBe(200);
    expect(game.phase).toBe('game_over');
    const expectedSeqs = game.events.map(event => event.seq);

    const headersList: Record<string, string>[] = [
      {},
      { 'x-spectator-token': 'deadbeefdeadbeefdeadbeefdeadbeef' },
      { 'x-spectator-token': otherToken },
    ];
    for (const headers of headersList) {
      const stateRes = await app.inject({ method: 'GET', url: `/api/games/${created.gameId}`, headers });
      expect(stateRes.statusCode).toBe(200);
      const state = stateRes.json() as { units: unknown[]; events: { seq: number }[] };
      expect(state.units).toHaveLength(game.units.length);
      expect(state.events.map(event => event.seq)).toEqual(expectedSeqs);

      expect((await fetchEvents(created.gameId, headers)).map(event => event.seq)).toEqual(expectedSeqs);
      expect((await fetchSse(created.gameId, headers)).map(event => event.seq)).toEqual(expectedSeqs);
    }
  });
});
