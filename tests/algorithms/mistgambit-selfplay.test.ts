// tests/algorithms/mistgambit-selfplay.test.ts
// mistgambit 整局回归与性能压力测试：
// - 所有实际迷雾地图/模式变体与 2/3/6 人布局整局自对弈，零非法动作、完整完赛；
// - 对 random-fog / fog-scout / 陪练画像的跨算法整局回归；
// - 每次 decide() 在真实 Node 环境下计时（3 人 fog-crossing 与 6 人 standoff），
//   验证硬上限 < 100ms，并检查内部搜索节点/模拟次数/缓存命中/超时回退计数。
import { describe, expect, it } from 'vitest';
import mistgambit, { __internals } from '../../algorithms/builtin/mistgambit.mjs';
import randomFog from '../../algorithms/builtin/random-fog.mjs';
import fogScout from '../../algorithms/builtin/fog-scout.mjs';
import { createSparringAlgorithm } from '../../algorithms/lib/mistgambit/sparring.mjs';
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { playFogGame } from './mistgambit-fixtures.js';

function timingStats(timings: number[]) {
  const sorted = [...timings].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  const mean = sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length);
  return {
    count: sorted.length,
    p50: pick(50), p90: pick(90), p95: pick(95), p99: pick(99),
    max: sorted[sorted.length - 1] ?? 0, mean,
  };
}

describe('mistgambit 整局迷雾对弈回归', () => {
  it('所有实际迷雾地图/变体与 2/3/6 人布局：自对弈零非法且完赛', async () => {
    const cases = [
      { mapId: 'fog-harbor', players: 2, seed: 20261201 },
      { mapId: 'fog-paths', players: 2, seed: 20261202 },
      { mapId: 'fog-crossing', players: 3, seed: 20261203 },
      { mapId: 'dual-lanes', players: 2, seed: 20261204 },
      { mapId: 'trench-run', players: 2, seed: 20261205 },
      { mapId: 'standoff', players: 2, seed: 20261206 },
      { mapId: 'standoff', players: 3, seed: 20261207 },
      { mapId: 'standoff', players: 6, seed: 20261208 },
    ];
    for (const spec of cases) {
      __internals.clearMemory();
      const result = await playFogGame({
        mapId: spec.mapId, players: spec.players, seed: spec.seed,
        algorithmForSeat: () => mistgambit,
        utils,
        idPrefix: `mistgambit-selfplay-${spec.mapId}-${spec.players}p`,
      });
      const label = `${spec.mapId} ${spec.players}p`;
      expect(result.illegal, label).toEqual([]);
      expect(result.finished, label).toBe(true);
      expect(result.reason, label).not.toBeNull();
      expect(result.rounds, label).toBeGreaterThan(3);
      expect(result.actions, label).toBeGreaterThan(20);
      expect(result.decisions, label).toBeGreaterThanOrEqual(result.actions);
      const ap = result.game.config.balance.actionsPerTurn;
      for (const [seat, maxQueue] of Object.entries(result.maxQueueLengths)) {
        expect(maxQueue, `${label} ${seat} maxQueue`).toBeLessThanOrEqual(ap);
      }
      for (const count of Object.values(result.perSeatActions)) {
        expect(count, label).toBeGreaterThan(0);
      }
      expect(result.actionMix.move, label).toBeGreaterThan(0);
      expect(result.actionMix.attack, label).toBeGreaterThan(0);
    }
  }, 240_000);

  it('跨算法整局：对 random-fog / fog-scout / 陪练画像（cp_control、anti）均零非法完赛', async () => {
    const scenarios = [
      { mapId: 'fog-harbor', players: 2, seed: 31001, opponent: randomFog },
      { mapId: 'fog-paths', players: 2, seed: 31002, opponent: fogScout },
      { mapId: 'dual-lanes', players: 2, seed: 31003, opponent: createSparringAlgorithm('cp_control') },
      { mapId: 'fog-crossing', players: 3, seed: 31004, opponent: fogScout },
      { mapId: 'standoff', players: 3, seed: 31005, opponent: createSparringAlgorithm('anti') },
    ];
    for (const spec of scenarios) {
      __internals.clearMemory();
      let seatCursor = 0;
      const result = await playFogGame({
        mapId: spec.mapId, players: spec.players, seed: spec.seed,
        algorithmForSeat: () => {
          // 目标算法坐一个固定座位，其余座位用对手；保证对局中有目标算法参与。
          const seat = resultSeatOrder(spec, seatCursor++);
          return seat ? mistgambit : spec.opponent;
        },
        utils,
        idPrefix: `mistgambit-cross-${spec.mapId}-${spec.players}p`,
      });
      const label = `${spec.mapId} vs ${spec.opponent.name}`;
      expect(result.illegal, label).toEqual([]);
      expect(result.finished, label).toBe(true);
      expect(result.reason, label).not.toBeNull();
    }
  }, 180_000);

  it('性能压力：3 人 fog-crossing 与 6 人 standoff 每次决策最大耗时 < 100ms 且搜索统计有效', async () => {
    const stress = [
      { mapId: 'fog-crossing', players: 3, seed: 41001 },
      { mapId: 'standoff', players: 6, seed: 41002 },
    ];
    for (const spec of stress) {
      __internals.clearMemory();
      __internals.resetPerf();
      let maxSeen = 0;
      const result = await playFogGame({
        mapId: spec.mapId, players: spec.players, seed: spec.seed,
        algorithmForSeat: () => mistgambit,
        utils,
        idPrefix: `mistgambit-perf-${spec.mapId}-${spec.players}p`,
        onDecision: info => { if (info.elapsedMs > maxSeen) maxSeen = info.elapsedMs; },
      });
      const label = `${spec.mapId} ${spec.players}p`;
      expect(result.illegal, label).toEqual([]);
      expect(result.finished, label).toBe(true);
      const stats = timingStats(result.timings);
      // 项目实际 Node 环境下的硬约束：每一次 decide 都不得超过 100ms。
      expect(maxSeen, `${label} max=${maxSeen}`).toBeLessThan(100);
      expect(stats.max, `${label} stats.max`).toBeLessThan(100);
      expect(stats.p95, `${label} p95`).toBeLessThan(100);
      expect(__internals.perf.maxMs, `${label} internal max`).toBeLessThan(100);
      expect(__internals.perf.decisions).toBeGreaterThan(0);
      expect(__internals.perf.cacheHits).toBeGreaterThan(0);
      expect(__internals.perf.cacheMisses).toBeGreaterThan(0);
      expect(__internals.perf.simulations).toBeGreaterThan(0);
      expect(__internals.perf.nodes).toBeGreaterThan(0);
    }
  }, 180_000);
});

// 辅助：跨算法用例按座位顺序分配（偶数座位为目标算法，其余为对手），与实际测试调用顺序无关。
function resultSeatOrder(spec: { players: number }, cursor: number): boolean {
  // player id 的字母序固定：player_a、player_b、player_c...
  return cursor % spec.players === 0;
}
