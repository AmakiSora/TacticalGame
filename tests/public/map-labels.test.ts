import { afterEach, describe, expect, it, vi } from 'vitest';

const MAPS = [
  {
    id: 'trench-run', name: '战壕', supportedModes: ['annihilation', 'royale', 'fog'],
    preview: { mode: 'annihilation' },
  },
  { id: 'snowflake', name: '雪花', supportedModes: ['royale'], preview: { mode: 'royale' } },
];

/** 用固定清单替身 /api/maps。map-labels 在模块级缓存这次请求，每个用例都重置模块注册表拿新实例。 */
async function loadLabels(fetchImpl: unknown) {
  vi.resetModules();
  vi.stubGlobal('fetch', fetchImpl);
  const labels = await import('../../public/map-labels.js');
  await labels.loadMapLabels();
  return labels;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('map-labels：多模式图的变体识别', () => {
  it('只有多模式图的非默认模式才算变体', async () => {
    const labels = await loadLabels(async () => ({ ok: true, json: async () => ({ maps: MAPS }) }));
    expect(labels.mapLabel('trench-run')).toBe('战壕');
    expect(labels.mapLabel('snowflake')).toBe('雪花');
    // 战壕声明了三种模式：默认是顺序歼灭，歼灭+同时是变体。
    expect(labels.isMapVariant('trench-run', 'royale')).toBe(true);
    expect(labels.isMapVariant('trench-run', 'annihilation')).toBe(false);
    // 未声明的模式不算变体：调用方照常显示地图名。
    expect(labels.isMapVariant('trench-run', 'simultaneous')).toBe(false);
    // 单模式图在自己的模式下运行不是变体。
    expect(labels.isMapVariant('snowflake', 'royale')).toBe(false);
    expect(labels.isMapVariant('unknown-map', 'royale')).toBe(false);
    expect(labels.isMapVariant('trench-run', undefined)).toBe(false);
  });

  it('清单拉不到时保留 id 与内置随机图标签，变体识别恒为 false', async () => {
    const labels = await loadLabels(async () => {
      throw new Error('offline');
    });
    expect(labels.mapLabel('trench-run')).toBe('trench-run');
    expect(labels.mapLabel('random-royale')).toBe('随机图（歼灭+同时）');
    expect(labels.isMapVariant('trench-run', 'royale')).toBe(false);
  });
});
