import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startTestServer } from '../helpers.js';
import { loadMaps } from '../../src/config/loader.js';
import { globalStore } from '../../src/state/store.js';
import { multiModeMap, MULTI_MODE_MAP_ID } from '../fixtures/multiModeMap.js';

const MAPS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'maps');

let app: FastifyInstance;
let dir = '';
beforeEach(async () => {
  app = await startTestServer();
  dir = mkdtempSync(join(tmpdir(), 'tactical-map-mode-api-'));
  for (const file of readdirSync(MAPS_DIR)) {
    if (file.endsWith('.json')) copyFileSync(join(MAPS_DIR, file), join(dir, file));
  }
  writeFileSync(join(dir, `${MULTI_MODE_MAP_ID}.json`), JSON.stringify(multiModeMap()));
  loadMaps(dir);
});
afterEach(async () => {
  for (const id of globalStore.list()) await globalStore.delete(id);
  if (app) await app.close();
  loadMaps();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function create(payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/api/games', payload: { mapId: MULTI_MODE_MAP_ID, maxPlayers: 2, ...payload } });
}

describe('static map mode selection API', () => {
  it('lists all supported modes with independent previews and keeps the default first-class', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/maps' });
    expect(res.statusCode).toBe(200);
    const map = res.json().maps.find((item: { id: string }) => item.id === MULTI_MODE_MAP_ID);
    expect(map.supportedModes).toEqual(['standard', 'simultaneous', 'annihilation', 'royale', 'fog']);
    expect(map.preview).toMatchObject({ mode: 'standard', actionsPerTurn: 4 });
    expect(map.preview.units.infantry.attack).toBe(40);
    expect(map.previews.simultaneous.units.infantry.attack).toBe(30);
    expect(map.previews.royale.units.infantry.attack).toBe(20);
    expect(map.previews.annihilation.units.infantry.attack).toBe(35);
    expect(map.previews.fog.units.infantry.attack).toBe(25);

    // 现有地图没有隐式开放任何新模式，响应仍保持单模式。
    const standard = res.json().maps.find((item: { id: string }) => item.id === 'default');
    expect(standard.supportedModes).toEqual(['standard']);
    expect(standard.previews).toBeUndefined();
  });

  it('lists dual-lanes as a built-in multi-mode map supporting simultaneous', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/maps' });
    expect(res.statusCode).toBe(200);
    const dual = res.json().maps.find((item: { id: string }) => item.id === 'dual-lanes');
    expect(dual.supportedModes).toEqual(['standard', 'simultaneous', 'fog']);
    expect(dual.preview.mode).toBe('standard');
    expect(dual.previews.standard.mode).toBe('standard');
    expect(dual.previews.simultaneous.mode).toBe('simultaneous');
    expect(dual.previews.fog.mode).toBe('fog');
    expect(dual.previews.simultaneous.actionsPerTurn).toBe(5);
    expect(dual.previews.simultaneous.maxTurns).toBe(15);
    expect(dual.previews.simultaneous.units.infantry.attackRange).toBe(1);
    expect(dual.previews.simultaneous.controlPoints.map((cp: { id: string }) => cp.id)).toEqual(
      dual.previews.standard.controlPoints.map((cp: { id: string }) => cp.id),
    );
  });

  it('creates dual-lanes in simultaneous mode without komi and resolves a planning round', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/games',
      payload: { mapId: 'dual-lanes', mode: 'simultaneous', maxPlayers: 2, participate: true, playerName: 'A' },
    });
    expect(create.statusCode, create.body).toBe(200);
    const created = create.json();
    expect(created.lobby.mode).toBe('simultaneous');
    const join = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/join`,
      payload: { name: 'B' },
    });
    expect(join.statusCode).toBe(200);
    const opponent = join.json().player;
    const start = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/start`,
      headers: { 'x-host-token': created.hostToken },
    });
    expect(start.statusCode, start.body).toBe(200);

    const stateRes = await app.inject({
      method: 'GET',
      url: `/api/games/${created.gameId}`,
      headers: { 'x-player-token': created.player.token },
    });
    expect(stateRes.statusCode).toBe(200);
    const state = stateRes.json();
    expect(state.config.mode).toBe('simultaneous');
    expect(state.config.supportedModes).toEqual(['standard', 'simultaneous', 'fog']);
    expect(state.config.balance.komi).toBeUndefined();
    expect(state.config.balance.startingSupplies).toBe(208);
    expect(state.config.balance.actionsPerTurn).toBe(5);
    expect(state.config.units.infantry).toMatchObject({
      hp: 100, attack: 30, defense: 8, moveRange: 3, attackRange: 1,
    });
    expect(state.rules).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: false });
    expect(state.turn.currentPlayerId).toBeNull();
    expect(state.turn.currentOwner).toBeNull();
    expect(state.units).toEqual([]);
    expect(state.plan).toEqual({ queues: {}, committed: [], myQueue: [] });

    const wait = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/plan/wait`,
      headers: { 'x-player-token': created.player.token },
      payload: {},
    });
    expect(wait.statusCode, wait.body).toBe(200);
    expect(wait.json().queue).toHaveLength(1);
    expect(wait.json().queue[0].type).toBe('wait');

    const commitA = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/end-turn`,
      headers: { 'x-player-token': created.player.token },
      payload: {},
    });
    expect(commitA.statusCode).toBe(200);
    const commitB = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/end-turn`,
      headers: { 'x-player-token': opponent.token },
      payload: {},
    });
    expect(commitB.statusCode, commitB.body).toBe(200);
    expect(commitB.json().committed).toBe(true);
    expect(commitB.json().resolved).toBe(true);

    const nextState = await app.inject({
      method: 'GET',
      url: `/api/games/${created.gameId}`,
      headers: { 'x-player-token': created.player.token },
    });
    expect(nextState.json().turn.roundNumber).toBe(2);
    expect(nextState.json().config.mode).toBe('simultaneous');
  });

  it('uses the original mode when mode is omitted', async () => {
    const res = await create({ participate: true });
    expect(res.statusCode).toBe(200);
    const created = res.json();
    expect(created.lobby.mode).toBe('standard');
    const state = await app.inject({
      method: 'GET', url: `/api/games/${created.gameId}`,
      headers: { 'X-Player-Token': created.player.token },
    });
    expect(state.json().config.mode).toBe('standard');
    expect(state.json().rules).toEqual({ turn: 'sequential', elim: 'headquarters', fog: false });
    expect(state.json().config.units.infantry.attack).toBe(40);
    expect(state.json().config.balance.actionsPerTurn).toBe(4);
  });

  it('creates the explicitly selected mode with its own balance and rule blocks', async () => {
    for (const [mode, attack, actions] of [
      ['simultaneous', 30, 5], ['annihilation', 35, 6], ['royale', 20, 8], ['fog', 25, 7],
    ] as const) {
      const res = await create({ mode, participate: true });
      expect(res.statusCode, res.body).toBe(200);
      const created = res.json();
      expect(created.lobby.mode).toBe(mode);
      const state = await app.inject({
        method: 'GET', url: `/api/games/${created.gameId}`,
        headers: { 'X-Player-Token': created.player.token },
      });
      expect(state.statusCode).toBe(200);
      expect(state.json().config.mode).toBe(mode);
      expect(state.json().config.units.infantry.attack).toBe(attack);
      expect(state.json().config.balance.actionsPerTurn).toBe(actions);
      if (mode === 'royale' || mode === 'annihilation') {
        expect(state.json().config.annihilation.artillery.damage).toBe(mode === 'royale' ? 25 : 20);
      } else {
        expect(state.json().config.annihilation).toBeUndefined();
      }
      if (mode === 'fog') {
        expect(created.spectatorToken).not.toBe('');
        expect(state.json().config.fog.vision.scout).toBe(5);
      } else {
        expect(created.spectatorToken).toBe('');
      }
      await globalStore.delete(created.gameId);
    }
  });

  it('rejects undeclared or malformed modes without creating a lobby', async () => {
    const before = globalStore.size();
    const unsupported = await create({ mode: 'standard' });
    expect(unsupported.statusCode).toBe(200); // 默认模式显式写出也合法
    await globalStore.delete(unsupported.json().gameId);

    const notOpen = await app.inject({
      method: 'POST', url: '/api/games', payload: { mapId: 'default', mode: 'royale', maxPlayers: 2 },
    });
    expect(notOpen.statusCode).toBe(400);
    expect(notOpen.json()).toMatchObject({ code: 'mode_not_supported' });
    expect(notOpen.json().error).toContain('可选模式：顺序');

    const unknown = await create({ mode: 'free-for-all' });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('mode_not_supported');
    expect(globalStore.size()).toBe(before);
  });

  it('keeps random map mode selection on random.mode and rejects a conflicting top-level mode', async () => {
    const random = await app.inject({
      method: 'POST', url: '/api/games',
      payload: { mapId: 'random', mode: 'royale', random: { seed: 'mode-api', mode: 'royale' } },
    });
    expect(random.statusCode).toBe(400);
    expect(random.json().error).toContain('random.mode');

    const valid = await app.inject({
      method: 'POST', url: '/api/games',
      payload: { mapId: 'random', random: { seed: 'mode-api', mode: 'royale' } },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json().lobby.mode).toBe('royale');
  });
});
