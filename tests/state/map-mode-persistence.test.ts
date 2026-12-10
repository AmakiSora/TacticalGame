import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveMapConfig, validateGeneratedMap } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobbyWithConfig, GameStore } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { EventBus } from '../../src/events/bus.js';
import { multiModeMap } from '../fixtures/multiModeMap.js';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

function makeStartedGame() {
  const base = validateGeneratedMap(multiModeMap(), 'multi-mode-persist');
  const game = createLobbyWithConfig(
    'royale-persist', 'multi-mode-persist', resolveMapConfig(base, 'royale'),
    { maxPlayers: 2, participate: true },
  );
  addLobbyPlayer(game, 'B');
  expect(startGame(game, new EventBus(), () => 0.4).ok).toBe(true);
  return game;
}

describe('selected map mode persistence', () => {
  it('restores the resolved variant and its independent values after restart', async () => {
    dir = mkdtempSync(join(tmpdir(), 'tg-map-mode-persist-'));
    const file = join(dir, 'games.json');
    const store = new GameStore({ persistenceFile: file });
    const game = makeStartedGame();
    await store.save(game);

    const restored = new GameStore({ persistenceFile: file });
    await restored.loadFromDisk();
    const loaded = restored.get(game.id)!;
    expect(loaded.config.mode).toBe('royale');
    expect(loaded.rules).toEqual({ turn: 'simultaneous', elim: 'annihilation', fog: false });
    expect(loaded.config.units.infantry.attack).toBe(20);
    expect(loaded.config.units.infantry.hp).toBe(90);
    expect(loaded.config.balance.actionsPerTurn).toBe(8);
    expect(loaded.config.balance.maxTurns).toBeNull();
    expect(loaded.config.annihilation?.artillery.damage).toBe(25);
    expect(loaded.plan).not.toBeNull();
    expect(loaded.headquarters).toEqual({});
    expect(loaded.units.every(unit => unit.type !== 'infantry' || unit.attack === 20)).toBe(true);
  });

  it('derives rules for an old snapshot that has a resolved config but no rules field', async () => {
    dir = mkdtempSync(join(tmpdir(), 'tg-map-mode-legacy-'));
    const file = join(dir, 'games.json');
    const store = new GameStore({ persistenceFile: file });
    const game = makeStartedGame();
    delete game.rules;
    await store.save(game);

    const restored = new GameStore({ persistenceFile: file });
    await restored.loadFromDisk();
    expect(restored.get(game.id)?.rules).toEqual({ turn: 'simultaneous', elim: 'annihilation', fog: false });
  });
});
