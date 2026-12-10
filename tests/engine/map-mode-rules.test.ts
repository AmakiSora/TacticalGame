import { describe, expect, it } from 'vitest';
import { resolveMapConfig, validateGeneratedMap } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobbyWithConfig } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { EventBus } from '../../src/events/bus.js';
import type { GameMode, GameState } from '../../src/types.js';
import { isAnnihilationElim, isFogEnabled, isSimultaneousTurn, MODE_RULESETS, rulesForMode } from '../../src/types.js';
import { multiModeMap } from '../fixtures/multiModeMap.js';

function start(mode: GameMode): GameState {
  const base = validateGeneratedMap(multiModeMap(), 'multi-mode-engine');
  const config = resolveMapConfig(base, mode);
  const game = createLobbyWithConfig(`engine-${mode}`, 'multi-mode-engine', config, { maxPlayers: 2, participate: true });
  addLobbyPlayer(game, 'B');
  const result = startGame(game, new EventBus(), () => 0.25);
  expect(result.ok).toBe(true);
  return game;
}

describe('multi-mode map starts with the selected rule axes and balance', () => {
  it('keeps sequential headquarters play on the original mode', () => {
    const game = start('standard');
    expect(game.config.mode).toBe('standard');
    expect(game.rules).toEqual({ turn: 'sequential', elim: 'headquarters', fog: false });
    expect(game.plan).toBeNull();
    expect(Object.keys(game.headquarters)).toHaveLength(2);
    expect(game.headquarters.player_a?.hp).toBe(180);
    expect(game.artillery).toBeNull();
    expect(game.fog).toBeUndefined();
    expect(game.units.every(unit => unit.type !== 'infantry' || unit.attack === 40)).toBe(true);
    expect(game.turn.currentPlayerId).toBe(game.turn.turnOrder[0]);
  });

  it('uses simultaneous plans and its own unit stats without changing headquarters rules', () => {
    const game = start('simultaneous');
    expect(game.rules).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: false });
    expect(game.plan).toEqual({ queues: {}, committed: [] });
    expect(game.turn.currentPlayerId).toBeNull();
    expect(Object.keys(game.headquarters)).toHaveLength(2);
    expect(game.artillery).toBeNull();
    expect(game.units.every(unit => unit.type !== 'infantry' || unit.attack === 30)).toBe(true);
    expect(game.units.every(unit => unit.type !== 'infantry' || unit.hp === 95)).toBe(true);
    expect(game.config.balance.komi).toBeUndefined();
  });

  it('uses sequential annihilation with artillery and no headquarters', () => {
    const game = start('annihilation');
    expect(game.rules).toEqual({ turn: 'sequential', elim: 'annihilation', fog: false });
    expect(game.plan).toBeNull();
    expect(game.headquarters).toEqual({});
    expect(game.artillery?.safeRadius).toBe(4);
    expect(game.artillery?.nextShrinkRound).toBe(4);
    const westOwner = game.units.find(unit => unit.q === -3 && unit.r === 0)?.owner;
    const eastOwner = game.units.find(unit => unit.q === 3 && unit.r === 0)?.owner;
    expect(game.controlPoints.find(point => point.id === 'cp_a')?.owner).toBe(westOwner);
    expect(game.controlPoints.find(point => point.id === 'cp_b')?.owner).toBe(eastOwner);
    expect(westOwner).not.toBe(eastOwner);
    expect(game.units.every(unit => unit.type !== 'infantry' || unit.attack === 35)).toBe(true);
  });

  it('combines simultaneous and annihilation with a third independent balance', () => {
    const game = start('royale');
    expect(game.rules).toEqual({ turn: 'simultaneous', elim: 'annihilation', fog: false });
    expect(isSimultaneousTurn(game)).toBe(true);
    expect(isAnnihilationElim(game)).toBe(true);
    expect(isFogEnabled(game)).toBe(false);
    expect(game.plan).not.toBeNull();
    expect(game.headquarters).toEqual({});
    expect(game.artillery?.nextShrinkRound).toBe(3);
    expect(game.config.annihilation?.artillery.damage).toBe(25);
    expect(game.config.balance.maxTurns).toBeNull();
    expect(game.units.every(unit => unit.type !== 'infantry' || unit.attack === 20)).toBe(true);
    expect(game.units.every(unit => unit.type !== 'infantry' || unit.hp === 90)).toBe(true);
  });

  it('stacks fog on simultaneous headquarters play with the fog-specific stats', () => {
    const game = start('fog');
    expect(game.rules).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: true });
    expect(isFogEnabled(game)).toBe(true);
    expect(game.plan).not.toBeNull();
    expect(game.fog).toBeDefined();
    expect(Object.keys(game.headquarters)).toHaveLength(2);
    expect(game.artillery).toBeNull();
    expect(game.config.fog?.vision.scout).toBe(5);
    expect(game.units.every(unit => unit.type !== 'infantry' || unit.attack === 25)).toBe(true);
  });

  it('embeds the resolved mode and values in game_start for replay', () => {
    for (const [mode, attack] of [['standard', 40], ['simultaneous', 30], ['royale', 20], ['fog', 25]] as const) {
      const game = start(mode);
      const event = game.events.find(item => item.type === 'game_start')!;
      expect(event.payload.mode).toBe(mode);
      const config = event.payload.config as any;
      expect(config.mode).toBe(mode);
      expect(config.units.infantry.attack).toBe(attack);
      expect(config.balance.actionsPerTurn).toBe(game.config.balance.actionsPerTurn);
      expect(config.annihilation ?? null).toEqual(game.config.annihilation ?? null);
      expect(config.fog ?? null).toEqual(game.config.fog ?? null);
    }
  });

  it('hands out frozen rule sets so callers cannot rewrite the global preset table', () => {
    // 4.1.0 注释承诺「返回冻结副本」但实现只是浅拷贝；4.1.1 起预设表与副本都真正冻结。
    expect(Object.isFrozen(MODE_RULESETS.royale)).toBe(true);
    expect(Object.isFrozen(rulesForMode('royale'))).toBe(true);
    expect(() => { (MODE_RULESETS.royale as any).elim = 'headquarters'; }).toThrow();
    expect(MODE_RULESETS.royale.elim).toBe('annihilation');
    expect(rulesForMode('royale')).not.toBe(MODE_RULESETS.royale);
  });
});
