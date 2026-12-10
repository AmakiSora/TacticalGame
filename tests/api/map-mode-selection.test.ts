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
