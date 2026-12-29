import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getMapConfig, getMapConfigForMode, listMaps, loadMaps, resolveMapConfig, validateGeneratedMap,
} from '../../src/config/loader.js';
import { multiModeMap, MULTI_MODE_MAP_ID } from '../fixtures/multiModeMap.js';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tactical-map-modes-'));
});
afterAll(() => {
  loadMaps();
});

function install(map: Record<string, unknown> = multiModeMap()): void {
  writeFileSync(join(dir, `${MULTI_MODE_MAP_ID}.json`), JSON.stringify(map));
  loadMaps(dir);
}

describe('map supportedModes and per-mode balance overrides', () => {
  it('keeps built-in maps restricted to their original mode except dual-lanes, trench-run and standoff', () => {
    loadMaps();
    for (const map of listMaps()) {
      if (map.id === 'dual-lanes') {
        expect(map.supportedModes).toEqual(['standard', 'simultaneous', 'fog']);
        expect(map.preview.mode).toBe('standard');
        expect(map.previews?.standard).toEqual(map.preview);
        expect(map.previews?.simultaneous?.mode).toBe('simultaneous');
        expect(map.previews?.fog?.mode).toBe('fog');
        continue;
      }
      if (map.id === 'trench-run') {
        // 歼灭图开「歼灭+同时」与「迷雾+同时」：默认仍是顺序歼灭，变体各自带独立数值。
        expect(map.supportedModes).toEqual(['annihilation', 'royale', 'fog']);
        expect(map.preview.mode).toBe('annihilation');
        expect(map.previews?.annihilation).toEqual(map.preview);
        expect(map.previews?.royale?.mode).toBe('royale');
        expect(map.previews?.fog?.mode).toBe('fog');
        expect(map.previews?.simultaneous).toBeUndefined();
        continue;
      }
      if (map.id === 'standoff') {
        // 同时图开「迷雾+同时」：默认仍是同时回合，变体带压缩视野与独立经济数值。
        expect(map.supportedModes).toEqual(['simultaneous', 'fog']);
        expect(map.preview.mode).toBe('simultaneous');
        expect(map.previews?.simultaneous).toEqual(map.preview);
        expect(map.previews?.fog?.mode).toBe('fog');
        expect(map.previews?.fog?.maxTurns).toBe(18);
        expect(map.preview.maxTurns).toBe(15);
        expect(map.previews?.royale).toBeUndefined();
        continue;
      }
      expect(map.supportedModes, map.id).toEqual([map.preview.mode]);
      expect(map.previews, map.id).toBeUndefined();
    }
  });

  it('adds simultaneous to dual-lanes by dropping only komi from the standard baseline', () => {
    loadMaps();
    const standard = getMapConfig('dual-lanes');
    expect(standard.mode).toBe('standard');
    expect(standard.balance.komi).toEqual({ supplies: 2 });
    const simultaneous = getMapConfigForMode('dual-lanes', 'simultaneous');
    const { modeOverrides: _overrides, ...standardRuntime } = standard;
    const { komi: _komi, ...simultaneousBalance } = standardRuntime.balance;
    expect(simultaneous).toEqual({
      ...standardRuntime,
      mode: 'simultaneous',
      balance: simultaneousBalance,
    });
    expect(simultaneous.balance.komi).toBeUndefined();
    expect(simultaneous.balance.startingSupplies).toBe(208);
    expect(simultaneous.balance.actionsPerTurn).toBe(5);
    expect(simultaneous.units).toEqual(standard.units);
    expect(simultaneous.terrainCells).toEqual(standard.terrainCells);
    expect(simultaneous.controlPoints).toEqual(standard.controlPoints);
    expect(simultaneous.spawnSlots).toEqual(standard.spawnSlots);
    expect(standard.balance.komi).toEqual({ supplies: 2 });
  });

  it('hands out exactly the config that was validated and normalized at load time', () => {
    // 运行时直接取加载期校验过的变体，而不是从「覆盖前基线」重新合并：补全的 fog.vision、
    // 落成 null 的 revealFromRound 必须与 getMapConfig 的归一化结果一致，建房拿到的才是校验过的那份。
    loadMaps();
    for (const map of listMaps()) {
      const { modeOverrides: _overrides, ...runtimeDefault } = getMapConfig(map.id);
      expect(getMapConfigForMode(map.id), map.id).toEqual(runtimeDefault);
    }
    // fog 为默认模式且没有任何 fog 覆盖；地图文件只写一个兵种的视野并省略 revealFromRound。
    const map = multiModeMap();
    map.mode = 'fog';
    map.supportedModes = ['fog', 'standard'];
    map.fog = { vision: { scout: 6 } };
    delete (map.balance as Record<string, unknown>).komi;
    map.modeOverrides = { standard: { fog: null, balance: { komi: { supplies: 12 } } } };
    install(map);
    const { modeOverrides, ...normalizedDefault } = getMapConfig(MULTI_MODE_MAP_ID);
    expect(modeOverrides).toBeDefined();
    for (const selected of [undefined, 'fog'] as const) {
      const runtime = getMapConfigForMode(MULTI_MODE_MAP_ID, selected);
      expect(runtime, String(selected)).toEqual(normalizedDefault);
      expect(runtime.fog, String(selected)).toEqual({
        vision: { scout: 6, ranger: 3, infantry: 2, support: 2, heavy: 1 },
        revealFromRound: null,
      });
    }
  });

  it('resolves independent unit and economy values for each supported mode', () => {
    install();
    const expected = [
      ['standard', 40, 100, 4, 12],
      ['simultaneous', 30, 95, 5, 14],
      ['annihilation', 35, 100, 6, 12],
      ['royale', 20, 90, 8, null],
      ['fog', 25, 100, 7, 10],
    ] as const;
    for (const [mode, attack, hp, actions, maxTurns] of expected) {
      const config = getMapConfigForMode(MULTI_MODE_MAP_ID, mode);
      expect(config.mode).toBe(mode);
      expect(config.units.infantry.attack).toBe(attack);
      expect(config.units.infantry.hp).toBe(hp);
      expect(config.balance.actionsPerTurn).toBe(actions);
      expect(config.balance.maxTurns).toBe(maxTurns);
    }
    // A（顺序）高、B（同时）中、A+B（歼灭+同时）低；嵌套表也按模式独立合并。
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'standard').units.infantry.attack).toBeGreaterThan(
      getMapConfigForMode(MULTI_MODE_MAP_ID, 'simultaneous').units.infantry.attack,
    );
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'simultaneous').units.infantry.attack).toBeGreaterThan(
      getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale').units.infantry.attack,
    );
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'simultaneous').balance.adjudicationWeights.armyValue).toBe(3);
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'simultaneous').balance.controlPointTypes?.supply.income).toBe(15);
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'simultaneous').balance.controlPointTypes?.forward_base.income).toBe(8);
  });

  it('keeps the original mode as default and never mutates the map registry', () => {
    install();
    const before = getMapConfig(MULTI_MODE_MAP_ID);
    const serialized = JSON.stringify(before);
    expect(before.mode).toBe('standard');
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID).units.infantry.attack).toBe(40);
    const royale = getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale');
    royale.units.infantry.attack = 999;
    royale.balance.baseIncome = 999;
    expect(JSON.stringify(getMapConfig(MULTI_MODE_MAP_ID))).toBe(serialized);
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale').units.infantry.attack).toBe(20);
  });

  it('adds and removes rule blocks per mode, including explicit fog reveal null', () => {
    install();
    const standard = getMapConfigForMode(MULTI_MODE_MAP_ID, 'standard');
    expect(standard.annihilation).toBeUndefined();
    expect(standard.fog).toBeUndefined();
    expect(standard.balance.komi).toEqual({ supplies: 12 });

    const simultaneous = getMapConfigForMode(MULTI_MODE_MAP_ID, 'simultaneous');
    expect(simultaneous.balance.komi).toBeUndefined();
    expect(simultaneous.units.infantry.attackShape).toEqual({ type: 'line', length: 2 });
    expect(simultaneous.units.support.healShape).toEqual({ type: 'arc' });

    const royale = getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale');
    expect(royale.annihilation?.artillery.damage).toBe(25);
    expect(royale.balance.komi).toBeUndefined();
    expect(royale.fog).toBeUndefined();

    const fog = getMapConfigForMode(MULTI_MODE_MAP_ID, 'fog');
    expect(fog.fog?.vision.scout).toBe(5);
    expect(fog.fog?.vision.infantry).toBe(3);
    expect(fog.fog?.vision.heavy).toBe(1); // 未写的兵种走默认视野
    expect(fog.fog?.revealFromRound).toBeNull();
    expect(fog.annihilation).toBeUndefined();
  });

  it('publishes every supported mode preview while preserving the default preview field', () => {
    install();
    const [map] = listMaps();
    expect(map.preview.mode).toBe('standard');
    expect(map.preview.units.infantry.attack).toBe(40);
    expect(map.supportedModes).toEqual(['standard', 'simultaneous', 'annihilation', 'royale', 'fog']);
    expect(map.previews?.simultaneous?.units.infantry.attack).toBe(30);
    expect(map.previews?.royale?.units.infantry.attack).toBe(20);
    expect(map.previews?.royale?.artillery?.damage).toBe(25);
    expect(map.previews?.fog?.maxTurns).toBe(10);
  });

  it('rejects a mode that the map did not explicitly declare', () => {
    install();
    expect(() => getMapConfigForMode(MULTI_MODE_MAP_ID, 'standard')).not.toThrow();
    expect(() => getMapConfigForMode(MULTI_MODE_MAP_ID, 'bad' as never)).toThrow('does not support mode');
    const single = multiModeMap();
    single.supportedModes = ['standard'];
    single.modeOverrides = {};
    install(single);
    expect(() => getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale')).toThrow('supported: standard');
  });

  it('validates every declared variant, not only the default mode', () => {
    const missingArtillery = multiModeMap();
    delete (missingArtillery.modeOverrides as any).royale.annihilation;
    expect(() => install(missingArtillery)).toThrow('annihilation must be an object');

    const residualKomi = multiModeMap();
    delete (residualKomi.modeOverrides as any).simultaneous.balance.komi;
    expect(() => install(residualKomi)).toThrow('komi is only valid in sequential modes');

    const missingFog = multiModeMap();
    delete (missingFog.modeOverrides as any).fog.fog;
    expect(() => install(missingFog)).toThrow('fog is required in fog mode');

    const badShape = multiModeMap();
    (badShape.modeOverrides as any).simultaneous.units.infantry.attackShape = { type: 'line', length: 9 };
    expect(() => install(badShape)).toThrow('length must be an integer from 1 to 6');
  });

  it('rejects annihilation and royale variants without spawn control points', () => {
    // 没有出生据点就无法部署补充；多模式让「同图再开歼灭」成为常规操作，不能静默放行。
    for (const mode of ['annihilation', 'royale'] as const) {
      const map = multiModeMap();
      map.supportedModes = ['standard', mode];
      map.controlPoints = [];
      for (const slot of map.spawnSlots as Array<Record<string, unknown>>) delete slot.controlPointId;
      map.modeOverrides = {
        [mode]: {
          annihilation: { artillery: { startRound: 4, intervalRounds: 2, damage: 20, minimumSafeRadius: 0 } },
          headquartersSpec: { hp: 1 },
          balance: { komi: null },
          ...(mode === 'royale' ? { units: { infantry: { attackShape: { type: 'line', length: 2 } } } } : {}),
        },
      };
      expect(() => install(map), mode).toThrow('must contain at least one spawn control point');
    }
  });

  it('rejects malformed matrices and unknown or structural override fields', () => {
    const cases: Array<(map: any) => void> = [
      map => { map.supportedModes = []; },
      map => { map.supportedModes = ['standard', 'standard']; },
      map => { map.supportedModes = ['simultaneous']; },
      map => { map.supportedModes = ['standard', 'unknown']; },
      map => { map.modeOverrides.unknown = {}; },
      map => { map.modeOverrides.standard = { radius: 9 }; },
      map => { map.modeOverrides.standard = { units: { infantry: { attack: -1 } } }; },
      map => { map.modeOverrides.standard = { units: { infantry: { typo: 1 } } }; },
      map => { map.modeOverrides.standard = { balance: { adjudicationWeights: { typo: 1 } } }; },
      map => { map.modeOverrides.standard = { fog: { vision: { unknown: 2 } } }; },
    ];
    for (const mutate of cases) {
      const map = multiModeMap();
      mutate(map);
      expect(() => install(map)).toThrow();
    }
  });

  it('allows a default-mode override and applies it during initial validation', () => {
    const map = multiModeMap();
    (map.modeOverrides as any).standard = {
      units: { infantry: { attack: 44 } },
      balance: { startingSupplies: 123 },
    };
    install(map);
    expect(getMapConfig(MULTI_MODE_MAP_ID).units.infantry.attack).toBe(44);
    expect(getMapConfig(MULTI_MODE_MAP_ID).balance.startingSupplies).toBe(123);
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale').units.infantry.attack).toBe(20);
    // 默认模式覆盖不得泄漏到其他模式
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale').balance.startingSupplies).toBe(100);
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'simultaneous').units.infantry.defense).toBe(8);
    // 列表预览与建房走同一条「覆盖前基线」路径
    const [listed] = listMaps();
    expect(listed.preview.units.infantry.attack).toBe(44);
    expect(listed.previews?.royale?.units.infantry.attack).toBe(20);
    expect(listed.previews?.simultaneous?.units.infantry.attack).toBe(30);
  });

  it('keeps per-variant invariants intact when the default mode overrides maxTurns', () => {
    // 加载期按各变体自己的 maxTurns 校验；运行期配置必须与校验时一致，
    // 否则「基线 20 轮 + 默认覆盖 5 轮 + fog 变体第 15 轮揭雾」会绕过 revealFromRound <= maxTurns。
    const map = multiModeMap();
    map.supportedModes = ['standard', 'fog'];
    delete (map.balance as any).komi;
    (map.balance as any).maxTurns = 20;
    map.modeOverrides = {
      standard: { balance: { maxTurns: 5, komi: { supplies: 12 } } },
      fog: { fog: { revealFromRound: 15 } },
    };
    install(map);
    expect(getMapConfig(MULTI_MODE_MAP_ID).balance.maxTurns).toBe(5);
    const fog = getMapConfigForMode(MULTI_MODE_MAP_ID, 'fog');
    expect(fog.balance.maxTurns).toBe(20);
    expect(fog.fog?.revealFromRound).toBe(15);
  });

  it('resolves variants from an untouched baseline even after callers mutate returned copies', () => {
    const map = multiModeMap();
    (map.modeOverrides as any).standard = { balance: { startingSupplies: 123 } };
    install(map);
    const first = getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale');
    first.balance.startingSupplies = -1;
    first.controlPoints.length = 0;
    (first as any).modeOverrides = { royale: { balance: { startingSupplies: -1 } } };
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale').balance.startingSupplies).toBe(100);
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale').controlPoints).toHaveLength(3);
    expect(listMaps()[0].previews?.royale?.controlPoints).toHaveLength(3);
  });

  it('validateGeneratedMap with a registered map id keeps the registered variant cache intact', () => {
    install();
    expect(() => validateGeneratedMap(multiModeMap(), MULTI_MODE_MAP_ID)).not.toThrow();
    expect(getMapConfigForMode(MULTI_MODE_MAP_ID, 'royale').units.infantry.attack).toBe(20);
    expect(() => listMaps()).not.toThrow();
  });

  it('validateGeneratedMap with a built-in map id keeps the built-in variant cache', () => {
    loadMaps();
    expect(() => validateGeneratedMap(multiModeMap(), 'default')).not.toThrow();
    expect(getMapConfigForMode('default').mode).toBe('standard');
    expect(() => listMaps()).not.toThrow();
  });

  it('does not leak a default-mode override through validateGeneratedMap + resolveMapConfig', () => {
    const map = multiModeMap();
    (map.modeOverrides as any).standard = { balance: { baseIncome: 99, startingSupplies: 123 } };
    const base = validateGeneratedMap(map, 'generated-default-override');
    expect(base.modeOverrides?.standard).toBeDefined();
    const standard = resolveMapConfig(base, 'standard');
    expect(standard.balance.baseIncome).toBe(99);
    expect(standard.balance.startingSupplies).toBe(123);
    const royale = resolveMapConfig(base, 'royale');
    expect(royale.balance.baseIncome).toBe(10);
    expect(royale.balance.startingSupplies).toBe(100);
  });

  it('reports missing baseline controlPointTypes instead of throwing when an override supplies it', () => {
    const map = multiModeMap();
    delete (map.balance as any).controlPointTypes;
    map.supportedModes = ['standard'];
    map.modeOverrides = {
      standard: {
        balance: {
          controlPointTypes: {
            supply: { income: 12, deployDiscount: 0, repairAmount: 0 },
            forward_base: { income: 8, deployDiscount: 8, repairAmount: 0 },
            repair: { income: 8, deployDiscount: 0, repairAmount: 10 },
          },
        },
      },
    };
    expect(() => install(map)).toThrow('controlPointTypes is required');
  });
});
