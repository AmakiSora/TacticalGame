import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { validateGeneratedMap } from '../../src/config/loader.js';
import { multiModeMap } from '../fixtures/multiModeMap.js';

function loadCore(): any {
  const source = readFileSync('public/map-editor.js', 'utf8').replace(/^import\s+.*;\s*$/gm, '');
  const context: any = {
    console, window: {}, navigator: { clipboard: null }, Blob: class Blob {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
    resizeCanvasForDpr: (canvas: any, width: number, height: number) => { canvas.width = width; canvas.height = height; return 1; },
    applyCanvasDprTransform: (ctx: any, ratio: number) => ctx.setTransform?.(ratio, 0, 0, ratio, 0, 0),
    clientPointToLogical: (point: any, rect: any, width: number, height: number) => ({
      x: (point.clientX - rect.left) * (width / rect.width),
      y: (point.clientY - rect.top) * (height / rect.height),
    }),
    watchCanvasPixelRatio: () => () => {},
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.MapEditorCore;
}

describe('map editor preserves multi-mode declarations', () => {
  it('round-trips supportedModes and every per-mode override without dropping values', () => {
    const core = loadCore();
    const imported = core.normalizeImportedMap(multiModeMap());
    expect(imported.supportedModes).toEqual(['standard', 'simultaneous', 'annihilation', 'royale', 'fog']);
    expect(imported.modeOverrides.royale.units.infantry.attack).toBe(20);
    const exported = core.serializeMapConfig(imported);
    expect(exported.supportedModes).toEqual(['standard', 'simultaneous', 'annihilation', 'royale', 'fog']);
    expect(exported.modeOverrides).toEqual((multiModeMap() as any).modeOverrides);
    // 导出结果仍须通过服务端同一份完整校验（含全部模式变体）。
    expect(() => validateGeneratedMap(exported, 'editor-multi')).not.toThrow();
  });

  it('keeps single-mode maps single and does not invent extra fields', () => {
    const core = loadCore();
    const exported = core.serializeMapConfig(core.createDefaultMapConfig());
    expect(exported.supportedModes).toBeUndefined();
    expect(exported.modeOverrides).toBeUndefined();
    const switched = core.configureMapMode(core.createDefaultMapConfig(), 'simultaneous');
    expect(switched.supportedModes).toBeUndefined();
  });

  it('can change the default mode of a multi-mode map without dropping other modes', () => {
    const core = loadCore();
    const imported = core.normalizeImportedMap(multiModeMap());
    const switched = core.configureMapMode(imported, 'simultaneous');
    expect(switched.mode).toBe('simultaneous');
    expect(switched.supportedModes).toEqual(['simultaneous', 'standard', 'annihilation', 'royale', 'fog']);
    expect(switched.modeOverrides.royale.units.infantry.attack).toBe(20);
    const exported = core.serializeMapConfig(switched);
    expect(exported.mode).toBe('simultaneous');
    expect(exported.supportedModes).toContain('standard');
  });

  it('moves the old default mode\'s rule blocks into its override when switching default mode', () => {
    const core = loadCore();
    // 默认 standard 带 komi 12：切到同时后基线不得残留贴目，但 standard 变体必须保住它。
    const imported = core.normalizeImportedMap(multiModeMap());
    const exported = core.serializeMapConfig(core.configureMapMode(imported, 'simultaneous'));
    expect(exported.balance.komi).toBeUndefined();
    expect(exported.modeOverrides.standard.balance.komi).toEqual({ supplies: 12 });
    expect(core.validateMapConfig(exported, 'editor')).toEqual([]);
    expect(() => validateGeneratedMap(exported, 'switch-komi')).not.toThrow();
  });

  it('keeps artillery reachable by annihilation variants when switching away from an annihilation default', () => {
    const core = loadCore();
    // 作者把默认改成歼灭：炮火写在基线，非歼灭变体显式 annihilation:null。
    const map: any = multiModeMap();
    map.mode = 'annihilation';
    map.annihilation = { artillery: { startRound: 4, intervalRounds: 2, damage: 20, minimumSafeRadius: 0 } };
    delete map.modeOverrides.annihilation;
    map.modeOverrides.standard = { annihilation: null };
    map.modeOverrides.simultaneous.annihilation = null;
    map.modeOverrides.fog.annihilation = null;
    expect(() => validateGeneratedMap(structuredClone(map), 'orig')).not.toThrow();

    const exported = core.serializeMapConfig(core.configureMapMode(core.normalizeImportedMap(map), 'simultaneous'));
    // 导出必须仍能被服务端接受：royale 变体从覆盖里拿到完整炮火，而不是依赖已被清理的基线。
    expect(exported.annihilation).toBeUndefined();
    expect(exported.modeOverrides.royale.annihilation.artillery).toEqual({
      startRound: 3, intervalRounds: 1, damage: 25, minimumSafeRadius: 1,
    });
    expect(exported.modeOverrides.annihilation.annihilation.artillery).toEqual({
      startRound: 4, intervalRounds: 2, damage: 20, minimumSafeRadius: 0,
    });
    expect(core.validateMapConfig(exported, 'editor')).toEqual([]);
    expect(() => validateGeneratedMap(exported, 'switch-annihilation')).not.toThrow();
  });

  it('flags a declared variant that lost its required rule block instead of showing it as exportable', () => {
    const core = loadCore();
    const broken = core.serializeMapConfig(core.normalizeImportedMap(multiModeMap()));
    delete broken.modeOverrides.royale.annihilation;
    const errors = core.validateMapConfig(broken, 'editor');
    expect(errors).toContain('Map "editor".modeOverrides.royale.annihilation.artillery is required in royale mode');

    // 默认 fog 的图：基线带 fog，simultaneous 变体必须显式 fog:null 才合法。
    const fogDefault = core.serializeMapConfig(core.normalizeImportedMap(multiModeMap()));
    fogDefault.mode = 'fog';
    fogDefault.supportedModes = ['fog', 'simultaneous'];
    delete fogDefault.balance.komi;
    fogDefault.fog = { vision: { scout: 5 }, revealFromRound: null };
    fogDefault.modeOverrides = { simultaneous: { fog: null, balance: { komi: null } } };
    expect(() => validateGeneratedMap(structuredClone(fogDefault), 'fog-default')).not.toThrow();
    delete fogDefault.modeOverrides.simultaneous.fog;
    expect(core.validateMapConfig(fogDefault, 'editor')).toContain(
      'Map "editor".modeOverrides.simultaneous.fog must be null to remove fog in simultaneous mode',
    );
  });

  it('keeps every default-mode switch exportable when the new default owns annihilation/fog blocks', () => {
    const core = loadCore();
    for (const target of ['simultaneous', 'royale', 'annihilation', 'fog']) {
      const imported = core.normalizeImportedMap(multiModeMap());
      const switched = core.configureMapMode(imported, target);
      if (core.isSimultaneousMode(target)) expect(switched.balance.komi).toBeUndefined();
      const exported = core.serializeMapConfig(switched);
      expect(core.validateMapConfig(exported, 'editor'), target).toEqual([]);
      expect(() => validateGeneratedMap(structuredClone(exported), `switch-${target}`), target).not.toThrow();
    }
    const simultaneousDefault = core.configureMapMode(core.normalizeImportedMap(multiModeMap()), 'simultaneous');
    const royale = core.serializeMapConfig(core.configureMapMode(simultaneousDefault, 'royale'));
    expect(core.validateMapConfig(royale, 'editor')).toEqual([]);
    expect(() => validateGeneratedMap(structuredClone(royale), 'switch-sim-royale')).not.toThrow();
  });

  it('mirrors the server mode matrix and per-variant validation instead of marking bad maps exportable', () => {
    const core = loadCore();
    const base = core.serializeMapConfig(core.normalizeImportedMap(multiModeMap()));
    expect(core.validateMapConfig(base, 'editor')).toEqual([]);
    const cases: Array<[string, (map: any) => void]> = [
      ['unknown override key', map => { map.modeOverrides.bogus = {}; }],
      ['unknown unit type', map => { map.modeOverrides.simultaneous.units.bogus = { attack: 1 }; }],
      ['duplicate supported mode', map => { map.supportedModes = ['standard', 'standard']; }],
      ['invalid supported mode', map => { map.supportedModes = ['standard', 'bogus']; }],
      ['supportedModes missing default', map => { map.supportedModes = ['simultaneous']; }],
      ['fog override vision out of range', map => { map.modeOverrides.fog.fog.vision.scout = 99; }],
      ['shape length exceeds attackRange', map => {
        map.modeOverrides.simultaneous.units.infantry.attackShape = { type: 'line', length: 9 };
      }],
      ['default simultaneous override adds komi', map => {
        map.mode = 'simultaneous';
        map.supportedModes = ['simultaneous', 'standard'];
        delete map.balance.komi;
        map.modeOverrides = { simultaneous: { balance: { komi: { supplies: 5 } } } };
      }],
      ['annihilation variant has no control point', map => {
        map.controlPoints = [];
        for (const slot of map.spawnSlots) delete slot.controlPointId;
        map.modeOverrides = {
          annihilation: {
            annihilation: { artillery: { startRound: 3, intervalRounds: 1, damage: 25, minimumSafeRadius: 1 } },
            balance: { komi: null },
          },
        };
        map.supportedModes = ['standard', 'annihilation'];
      }],
      ['annihilation variant minimumSafeRadius is not below radius', map => {
        map.modeOverrides.annihilation.annihilation.artillery.minimumSafeRadius = 99;
      }],
    ];
    for (const [index, [label, mutate]] of cases.entries()) {
      const map = structuredClone(base);
      mutate(map);
      expect(core.validateMapConfig(map, 'editor').length, label).toBeGreaterThan(0);
      expect(() => validateGeneratedMap(structuredClone(map), `editor-case-${index}`), label).toThrow();
    }
  });
});
