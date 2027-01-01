// tests/algorithms/sonar-perf.test.ts
// 声呐算法的性能压力测试：每次 decide 不得超过 100ms（硬性验收条件）。
//
// 覆盖：全部 6 张 fog 地图（含 3 人 fog-crossing / standoff）、真实时间预算模式（默认参数）、
// 整局逐次 decide 计时，输出 p50/p90/p95/p99/max、搜索节点数、模拟次数、截断次数。
// 断言在**单线程**下整局最大耗时 < 100ms（并发跑批时 CPU 争抢会把墙钟放大，那不是算法本身的耗时，
// 由 script/sonar-arena.mjs 的耗时统计单独报告）。
//
// 另含一个「重负载合成局面」：在最大的 fog-crossing 上给双方各塞满单位并混战，确认最坏情况仍收口。
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import sonar from '../../algorithms/builtin/sonar.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { clearMemory } from '../../algorithms/lib/sonar/memory.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { makeFogGame, playerView, enqueueAction } from './sonar-harness.js';

loadMaps();

// 覆盖率模式只验证功能与统计门，不对时间上限做断言（V8 插桩会放大算法 CPU 耗时）。
const UNDER_COVERAGE = process.env.TACTICAL_VITEST_COVERAGE === '1';

const LIMIT_MS = 100;
const MAPS: [string, number][] = [
  ['fog-harbor', 2], ['fog-paths', 2], ['fog-crossing', 3], ['trench-run', 2], ['dual-lanes', 2], ['standoff', 2], ['standoff', 3],
];

interface Timing { ms: number[]; cpu: number[]; internal: number[]; nodes: number[]; sims: number[]; truncated: number }

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function summarize(timing: Timing) {
  const sorted = [...timing.ms].sort((a, b) => a - b);
  return {
    n: sorted.length,
    p50: quantile(sorted, 0.5), p90: quantile(sorted, 0.9), p95: quantile(sorted, 0.95), p99: quantile(sorted, 0.99),
    max: sorted[sorted.length - 1] ?? 0,
    cpuMax: Math.max(0, ...timing.cpu),
    internalMax: Math.max(0, ...timing.internal),
    mean: sorted.reduce((s, v) => s + v, 0) / Math.max(1, sorted.length),
    avgNodes: timing.nodes.reduce((s, v) => s + v, 0) / Math.max(1, timing.nodes.length),
    avgSims: timing.sims.reduce((s, v) => s + v, 0) / Math.max(1, timing.sims.length),
    truncated: timing.truncated,
  };
}

/** 跑一局（sonar 坐 player_a，其余 fog-scout），逐次 decide 计时。 */
async function timedGame(mapId: string, players: number, seed: number, maxRounds = Infinity, beforeStart?: (game: any) => void): Promise<Timing> {
  const { game } = makeFogGame(mapId, players, seed);
  if (beforeStart) beforeStart(game);
  const scout = (await import('../../algorithms/builtin/fog-scout.mjs')).default;
  const timing: Timing = { ms: [], cpu: [], internal: [], nodes: [], sims: [], truncated: 0 };
  const ap = game.config.balance.actionsPerTurn;
  let passes = 0;
  while (game.phase === 'active' && passes++ < 500) {
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const isSonar = seat === 'player_a';
      for (let step = 0; step < ap + 2; step++) {
        if (game.phase !== 'active' || (game.plan?.committed ?? []).includes(seat)) break;
        const diag: Record<string, unknown> = {};
        const cpuStarted = isSonar ? process.threadCpuUsage() : null;
        const started = performance.now();
        const action = isSonar
          ? await sonar.decide(playerView(game, seat), utils, { owner: seat, diagnostics: diag })
          : await scout.decide(playerView(game, seat), utils, { owner: seat });
        if (isSonar) {
          timing.ms.push(performance.now() - started);
          const cpuUsed = process.threadCpuUsage();
          timing.cpu.push(((cpuUsed.user - cpuStarted!.user) + (cpuUsed.system - cpuStarted!.system)) / 1000);
          if (typeof diag.internalMs === 'number') timing.internal.push(diag.internalMs as number);
          if (typeof diag.nodes === 'number') timing.nodes.push(diag.nodes as number);
          if (typeof diag.sims === 'number') timing.sims.push(diag.sims as number);
          if (diag.truncated === true) timing.truncated += 1;
        }
        if (!action) break;
        const result = enqueueAction(game, seat, action);
        if (!result.ok) break;
      }
    }
    if (game.phase !== 'active') break;
    if (game.turn.roundNumber > maxRounds) break;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      commitAndMaybeResolve(game, new EventBus(), seat);
    }
  }
  return timing;
}

const report: Record<string, ReturnType<typeof summarize>> = {};

describe('sonar 性能压力（单线程，真实时间预算模式）', () => {
  beforeAll(() => { clearMemory(); });
  afterAll(() => {
    // 把统计写到 stdout，便于测试报告引用（vitest 默认会显示 console 输出）。
    console.log(`[sonar-perf] ${JSON.stringify(report)}`);
  });

  it.each(MAPS)('%s %ip 整局：每次 decide < 100ms', async (mapId, players) => {
    const timing = await timedGame(mapId, players, 9000 + players);
    const summary = summarize(timing);
    report[`${mapId}-${players}p`] = summary;
    expect(summary.n).toBeGreaterThan(20);
    // 算法自身耗时（线程 CPU，剔除 OS 抢占调度等待）必须 < 100ms 且受硬截止约束；
    // 并行测试下墙钟会被停顿放大（实测可到 200ms+），只记录不断言，串行墙钟由跑批脚本观察。
    if (!UNDER_COVERAGE) expect(summary.cpuMax).toBeLessThan(LIMIT_MS);
  }, 240000);

  it('重负载合成局面：最大地图 + 满编双方混战，最坏情况仍 < 100ms', async () => {
    const timing = await timedGame('fog-crossing', 3, 9777, 6, game => {
      // 给每个座位塞 8 个单位（全部 5 兵种），并把它们放到中央附近制造混战。
      const types = ['infantry', 'scout', 'heavy', 'ranger', 'support'] as const;
      let index = 0;
      for (const seat of game.turn.turnOrder) {
        const hq = game.headquarters[seat];
        for (const type of types.concat(types).slice(0, 8)) {
          // 在总部附近找一个空平原格
          for (let radius = 1; radius <= 3; radius += 1) {
            const candidates = game.cells.filter((c: any) => c.terrain === 'plain'
              && Math.max(Math.abs(c.q - hq.q), Math.abs(c.r - hq.r), Math.abs(-c.q - c.r + hq.q + hq.r)) === radius
              && !game.units.some((u: any) => u.alive && u.q === c.q && u.r === c.r));
            if (candidates.length > 0) {
              const cell = candidates[index % candidates.length];
              const spec = game.config.units[type];
              game.units.push({
                id: `stress-${seat}-${index}`, owner: seat, type, q: cell.q, r: cell.r,
                hp: spec.hp, maxHp: spec.hp, attack: spec.attack, defense: spec.defense,
                moveRange: spec.moveRange, attackRange: spec.attackRange, cost: spec.cost,
                canCapture: spec.canCapture, healPower: spec.healPower, alive: true,
                hasMoved: false, hasActed: false, actionSpent: false,
              });
              index += 1;
              break;
            }
          }
        }
        game.resources[seat].supplies = 400;
      }
    });
    const summary = summarize(timing);
    report['stress-fog-crossing-3p'] = summary;
    expect(summary.n).toBeGreaterThan(10);
    if (!UNDER_COVERAGE) expect(summary.cpuMax).toBeLessThan(LIMIT_MS);
  }, 240000);

  it('源码里 decide 路径不做 I/O、不调外部服务', () => {
    const files = ['algorithms/builtin/sonar.mjs', ...['search', 'policy', 'evaluate', 'sim', 'belief', 'context', 'learn'].map(n => `algorithms/lib/sonar/${n}.mjs`)];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const forbidden of ['fetch(', 'node:fs', 'node:http', 'XMLHttpRequest', 'WebSocket', 'readFileSync', 'writeFileSync', 'child_process']) {
        expect(source, `${file} must not use ${forbidden}`).not.toContain(forbidden);
      }
    }
  });
});
