// 迷雾视野默认值在仓库里有三份：引擎 src/engine/fog.ts（权威）、观战 public/fog.js、
// 编辑器 public/map-editor.js。浏览器端不能 import TS 源码，只能各自硬编码，所以这里像
// mode-rules.test.ts 对拍规则表那样把三份钉在一起：任何一处改动而没同步，地图编辑器下沉到
// modeOverrides 的视野值就会与引擎实际使用的默认值不一致。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { FOG_VISION_DEFAULTS } from '../../src/engine/fog.js';

const UNIT_TYPES = ['scout', 'ranger', 'infantry', 'support', 'heavy'] as const;

describe('fog vision defaults agree across engine, board and map editor', () => {
  it('engine table covers every unit type with an integer in 0..8', () => {
    expect(Object.keys(FOG_VISION_DEFAULTS).sort()).toEqual([...UNIT_TYPES].sort());
    for (const value of Object.values(FOG_VISION_DEFAULTS)) {
      expect(Number.isInteger(value) && value >= 0 && value <= 8).toBe(true);
    }
  });

  it('public/fog.js DEFAULT_VISION matches the engine', () => {
    const context: Record<string, unknown> = { window: {} };
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(readFileSync('public/fog.js', 'utf8'), context);
    const fogView = (context.window as { FogView: { DEFAULT_VISION: Record<string, number> } }).FogView;
    expect(fogView.DEFAULT_VISION).toEqual(FOG_VISION_DEFAULTS);
  });

  it('public/map-editor.js FOG_VISION_DEFAULTS matches the engine', () => {
    const source = readFileSync('public/map-editor.js', 'utf8');
    const match = /const FOG_VISION_DEFAULTS = (\{[^}]*\});/.exec(source);
    expect(match, 'map-editor.js must keep a literal FOG_VISION_DEFAULTS').not.toBeNull();
    const literal = match![1];
    const parsed = Function(`return (${literal});`)() as Record<string, number>;
    expect(parsed).toEqual(FOG_VISION_DEFAULTS);
  });
});
