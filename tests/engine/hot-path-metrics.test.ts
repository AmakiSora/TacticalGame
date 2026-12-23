// tests/engine/hot-path-metrics.test.ts
// 4.1.8 新增的两处热点埋点回归：同时回合分步结算与迷雾投影此前在 /metrics 里完全不可见，
// 这里锁住「指标存在 + 标签基数有界」，避免后续重构把埋点删掉或把高基数值塞进标签。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { EventBus } from '../../src/events/bus.js';
import { createInitialGame, globalStore } from '../../src/state/store.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import { startTestServer } from '../helpers.js';
import { createFogGame, fetchFogState, installFogMap, restoreMaps } from '../api/fog-fixtures.js';
import { renderMetrics, resetMetrics } from '../../src/utils/metrics.js';

/** 读某个直方图的 _count（无标签时只有一行）。 */
function histogramCount(name: string): number {
  let total = 0;
  for (const line of renderMetrics().split('\n')) {
    if (!line.startsWith(`${name}_count`)) continue;
    total += Number(line.slice(line.indexOf(' ') + 1));
  }
  return total;
}

/** 某个指标名下出现过的所有 series 标签集合（用于断言标签基数有界）。 */
function seriesLabels(name: string): string[] {
  return renderMetrics().split('\n')
    .filter(line => line.startsWith(name) && line.includes('{'))
    .map(line => line.slice(line.indexOf('{') + 1, line.indexOf('}')));
}

/** 去掉 le="…" 之后剩下的标签部分。 */
function withoutBucket(label: string): string {
  return label.split(',').filter(part => !part.startsWith('le=')).join(',');
}

describe('热点埋点（4.1.8）', () => {
  it('同时回合分步结算记录耗时与步数，且不带标签', () => {
    resetMetrics();
    const game = createInitialGame('metrics-probe', 'standoff');
    const bus = new EventBus();
    for (const seat of game.turn.turnOrder) commitAndMaybeResolve(game, bus, seat);

    expect(histogramCount('tactical_round_resolve_duration_ms')).toBe(1);
    expect(histogramCount('tactical_round_resolve_steps')).toBe(1);
    // steps 没有上限（actionsPerTurn 只校验下界 1），当标签会让基数无界。
    for (const name of ['tactical_round_resolve_duration_ms', 'tactical_round_resolve_steps']) {
      expect(seriesLabels(name).map(withoutBucket).filter(Boolean)).toEqual([]);
    }
  });
});

describe('迷雾投影埋点（4.1.8）', () => {
  beforeAll(() => installFogMap());
  afterAll(() => restoreMaps());

  let app: FastifyInstance;
  beforeAll(async () => { app = await startTestServer(); });
  afterAll(async () => {
    for (const id of globalStore.list()) await globalStore.delete(id);
    await app.close();
  });

  it('状态接口按 surface/viewer 打标签，标签取值有界', async () => {
    resetMetrics();
    const { gameId, seats } = await createFogGame(app);
    await fetchFogState(app, gameId, { player: seats[0]!.token });
    await fetchFogState(app, gameId);
    await fetchFogState(app, gameId, { spectator: '' });

    expect(histogramCount('tactical_fog_projection_duration_ms')).toBeGreaterThan(0);
    const labels = new Set(seriesLabels('tactical_fog_projection_duration_ms').map(withoutBucket));
    // 只允许 surface 与 viewer 两个维度，且取值来自固定枚举。
    for (const label of labels) {
      for (const part of label.split(',')) {
        const [key, raw] = part.split('=');
        const value = raw?.replaceAll('"', '');
        if (key === 'surface') expect(['state', 'events_list', 'sse_handshake']).toContain(value);
        else if (key === 'viewer') expect(['player', 'spectator', 'public']).toContain(value);
        else throw new Error(`意外的指标标签：${part}`);
      }
    }
  });
});
