// tests/algorithms/penumbra-selfplay.test.ts
// penumbra（半影算法）真实引擎整局集成测试：
// - 全部 8 种 fog 地图×人数布局（fog-harbor / fog-paths / fog-crossing / dual-lanes fog / trench-run fog /
//   standoff fog 2p·3p·6p）完整整局跑完，0 非法入队、0 算法异常、正常终局（reason 非空、轮数不超 maxTurns）；
// - 对基线 fog-scout / random-fog 的多局对抗统计与 Wilson 95% 置信区间口径自检；
// - 固定种子 + 相同实体 ID 序列 + 确定性工作量预算下整局逐动作重放完全一致。
//   注：引擎 store/planning 用 randomUUID() 生成单位/动作 ID，而规划器对「位置与类型都相同的同分动作」
//   最终用 unitId/fromId 字符串打破平局；因此跨次开新大厅若 UUID 不同，同分平局选择会随 UUID 字典序变化。
//   本文件统一给 randomUUID 一个确定性序列（每局开局重置计数器），消除测试层面的 ID 噪声。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const uuidCtl = vi.hoisted(() => ({ counter: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const randomUUID = () => {
    uuidCtl.counter += 1;
    return `00000000-0000-4000-8000-${uuidCtl.counter.toString(16).padStart(12, '0')}` as `${string}-${string}-${string}-${string}-${string}`;
  };
  return { ...actual, default: { ...actual.default, randomUUID }, randomUUID };
});
import { loadMaps } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobby, setSeatPlan } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDemolishAction, queueDeployAction, queueHealAction, queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { sanitizeGameForResponse } from '../../src/api/auth.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import penumbra, { clearPenumbraCaches, __setTestParams } from '../../algorithms/builtin/penumbra.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { clearBeliefMemories } from '../../algorithms/lib/penumbra/belief.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';

loadMaps();

// 覆盖率模式只验证功能与统计门，不对时间上限做断言（V8 插桩会放大算法耗时）。
const UNDER_COVERAGE = process.env.TACTICAL_VITEST_COVERAGE === '1';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wilson95(wins: number, n: number): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 1 };
  const z = 1.959963984540054;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}


let cachedFogs: Record<string, any> | null = null;
async function loadBaseline(name: string) {
  if (!cachedFogs) cachedFogs = {};
  if (!cachedFogs[name]) {
    // @ts-expect-error registry 为 ESM .mjs
    const reg = await import('../../algorithms/registry.mjs');
    cachedFogs[name] = await reg.loadAlgorithm(name);
  }
  return cachedFogs[name];
}

function enqueue(game: any, owner: string, a: any) {
  if (!a) return { ok: false as const, code: 'null' };
  const p = a.payload ?? {};
  switch (a.type) {
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner as never, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner as never);
    default: return { ok: false as const, code: 'unknown' };
  }
}

interface GameOutcome {
  seed: number;
  winner: string | null;
  reason: string | null;
  finished?: boolean;
  rounds: number;
  illegal: string[];
  errors: number;
  fallbacks: number;
  maxDecideMs: number;
  maxCpuMs: number;
  over100: number;
  decisions: number;
  perSpecWins: Record<string, number>;
  actionTrace: string[];
  finalScores?: unknown;
}

let playGameSeq = 0;
async function playOneGame(opts: {
  mapId: string; players: number; seed: number; firstSeat?: number;
  lineup: string[]; // 每个槽位对应的 spec 名（penumbra / fog-scout / random-fog）
}): Promise<GameOutcome> {
  uuidCtl.counter = 0; // 每局重置 UUID 序列，使同布局多次重放拿到完全相同的 unitId / action.id
  const { mapId, players, seed, lineup } = opts;
  // game.id 每局唯一，避免 fog-scout 等基线按 `${game.id}|${owner}` 缓存的记忆跨局残留污染重放
  const game: any = createLobby(`ps-${mapId}-${seed}-${++playGameSeq}`, mapId, { maxPlayers: players, participate: true, playerName: 'A' } as never, 'fog');
  for (let i = 1; i < players; i++) addLobbyPlayer(game, `P${i}`);
  const baseOrder = Object.keys(game.players);
  setSeatPlan(game, baseOrder, opts.firstSeat ?? (seed % players));
  startGame(game, new EventBus(), mulberry32(seed));

  const seats = Object.keys(game.players);
  const specBySeat: Record<string, string> = {};
  seats.forEach((s, i) => { specBySeat[s] = lineup[i % lineup.length]!; });
  // 若 lineup 长度等于 players，按指定槽位分配；startGame 的 seatPlan order 已映射到对应槽位。
  const algoCache: Record<string, any> = {};
  for (const sp of new Set(Object.values(specBySeat))) {
    if (sp !== 'penumbra') algoCache[sp] = await loadBaseline(sp);
  }

  const out: GameOutcome = {
    seed, winner: null, reason: null, rounds: 0, illegal: [], errors: 0, fallbacks: 0,
    maxDecideMs: 0, maxCpuMs: 0, over100: 0, decisions: 0, perSpecWins: {}, actionTrace: [],
  };

  let guard = 0;
  const maxRounds = (game.config.balance?.maxTurns ?? 20) + 2;
  while (game.phase === 'active' && guard++ < maxRounds) {
    const roundBefore = game.turn.roundNumber;
    const activeSeats = game.turn.turnOrder.filter((s: string) => game.players[s]?.status === 'active');
    for (const s of activeSeats) {
      if (game.phase !== 'active') break;
      const sp = specBySeat[s]!;
      const ap = game.config.balance.actionsPerTurn;
      const rejectedFingerprints = new Set<string>();
      let rejected = 0;
      for (let step = 0; step < ap + 2; step++) {
        const qlen = game.plan.queues[s]?.length ?? 0;
        if (qlen >= ap) break;
        const view = sanitizeGameForResponse(game, { kind: 'player', player: s });
        const d: any = {};
        const u0 = process.threadCpuUsage();
        const t0 = performance.now();
        const a = sp === 'penumbra'
          ? penumbra.decide(view, utils, { owner: s, decisionSeed: `${seed}|${s}|${roundBefore}|${qlen}`, diagnostics: d })
          : await algoCache[sp].decide(view, utils, { owner: s, decisionSeed: `${seed}|${s}|${roundBefore}|${qlen}` });
        const dt = performance.now() - t0;
        const u1 = process.threadCpuUsage();
        const cpuMs = ((u1.user - u0.user) + (u1.system - u0.system)) / 1000;
        out.decisions++;
        if (sp === 'penumbra' && cpuMs > out.maxCpuMs) out.maxCpuMs = cpuMs;
        if (dt > out.maxDecideMs) out.maxDecideMs = dt;
        if (dt > 100) out.over100++;
        if (d.errors) out.errors++;
        if (d.fallbacks) out.fallbacks++;
        if (!a) break;
        const fp = JSON.stringify(a);
        if (rejectedFingerprints.has(fp)) break;
        const res = enqueue(game, s, a);
        if (!res.ok) {
          rejected++;
          rejectedFingerprints.add(fp);
          if (sp === 'penumbra') out.illegal.push(`r${roundBefore}:${s}:${a.type}:${(res as any).code}`);
          if (rejected >= 3) break;
          continue;
        }
        rejected = 0;
        out.actionTrace.push(`${s}|r${roundBefore}|q${qlen}|${fp}`);
      }
    }
    for (const s of activeSeats) {
      if (game.phase !== 'active') break;
      if (game.players[s]?.status !== 'active' || game.plan.committed.includes(s)) continue;
      const c = commitAndMaybeResolve(game, new EventBus(), s as never);
      if (!c.ok) { out.illegal.push(`commit:${c.code}`); break; }
    }
    if (game.phase === 'active' && game.turn.roundNumber === roundBefore) {
      // 不应出现所有人均已提交却未推进的情况
      out.illegal.push(`stuck-round:${roundBefore}`);
      break;
    }
  }

  out.winner = game.result?.winner ?? null;
  out.finalScores = game.result?.scores ?? null;
  out.reason = game.result?.reason ?? null;
  out.rounds = game.turn.roundNumber;
  out.finished = game.phase === 'game_over';
  if (game.phase === 'game_over') {
    for (const s of Object.keys(game.players)) {
      const w = game.result?.winner;
      if (w === s) out.perSpecWins[specBySeat[s]!] = (out.perSpecWins[specBySeat[s]!] ?? 0) + 1;
      else if (!w && game.result?.reason === 'draw') out.perSpecWins.draw = (out.perSpecWins.draw ?? 0) + 1;
    }
  }
  return out;
}

beforeEach(() => {
  clearPenumbraCaches();
  clearBeliefMemories();
  __setTestParams(null);
});

afterEach(() => {
  __setTestParams(null);
});

describe('penumbra 整局自对弈与基线对抗（真实引擎同步结算）', () => {
  it('Wilson 95% 置信区间公式自检', () => {
    const ci = wilson95(50, 100);
    expect(ci.low).toBeCloseTo(0.4038, 3);
    expect(ci.high).toBeCloseTo(0.5962, 3);
    expect(wilson95(0, 20).low).toBe(0);
    expect(wilson95(20, 20).high).toBe(1);
  });

  it('全 8 种 fog 布局完整整局完赛、零非法、零异常兜底，且终局原因合法', { timeout: 300000 }, async () => {
    const layouts = [
      { mapId: 'fog-harbor', players: 2 },
      { mapId: 'fog-paths', players: 2 },
      { mapId: 'fog-crossing', players: 3 },
      { mapId: 'dual-lanes', players: 2 },
      { mapId: 'trench-run', players: 2 },
      { mapId: 'standoff', players: 2 },
      { mapId: 'standoff', players: 3 },
      { mapId: 'standoff', players: 6 },
    ];
    const summary: any[] = [];
    for (let i = 0; i < layouts.length; i++) {
      const { mapId, players } = layouts[i];
      const lineup = players === 2 && i % 2 === 1
        ? ['penumbra', 'penumbra']
        : ['penumbra', ...Array.from({ length: players - 1 }, () => (i % 3 === 0 ? 'fog-scout' : 'random-fog'))];
      const seed = 91000 + i * 37;
      const r = await playOneGame({ mapId, players, seed, firstSeat: i % players, lineup });
      summary.push({ mapId, players, seed, winner: r.winner, reason: r.reason, rounds: r.rounds, maxWallMs: Number(r.maxDecideMs.toFixed(1)), maxCpuMs: Number(r.maxCpuMs.toFixed(1)) });
      expect(r.illegal, `${mapId} ${players}p illegal: ${r.illegal.join('; ')}`).toEqual([]);
      expect(r.errors).toBe(0);
      expect(r.fallbacks).toBe(0);
      // 并行 vitest 下墙钟含 OS 抢占等待，CPU 计算时间才是硬指标；独立串行墙钟 max ≤100ms 见 penumbra-perf-check.mts。
      // 覆盖率插桩会放大全部脚本（含 algorithms/）的 CPU 耗时，时间上限仅在非覆盖率运行断言。
      if (!UNDER_COVERAGE) expect(r.maxCpuMs, `${mapId} ${players}p maxCpuMs`).toBeLessThanOrEqual(100);
      expect(r.finished).toBe(true);
      expect(r.reason).not.toBeNull();
      expect(['turn_limit_score', 'turn_limit_draw', 'last_player_standing', 'mutual_annihilation']).toContain(r.reason);
    }
    console.log('[penumbra-selfplay] all-layout completion:', JSON.stringify(summary));
  });

  it('对 fog-scout / random-fog 的多局对抗统计（2p 与 3p 分开，附 Wilson 95% CI）', { timeout: 300000 }, async () => {
    // 统计回归门依赖稳定的搜索完成度：放宽墙钟安全阀，让默认 maxNodes 确定性工作量主控，
    // 避免全量并发 / V8 覆盖率插桩拖慢单次 decide 后截断搜索、把胜率波动误判成回归。
    __setTestParams({ softBudgetMs: 500, hardBudgetMs: 800, verifyBudgetMs: 200 });
    const blocks: { tag: string; games: GameOutcome[]; wins: number; n: number; ci: { low: number; high: number } }[] = [];

    // 2p：5 张 2p 地图对 fog-scout 每图 6 局共 30 局（槽位轮换已由 firstSeat 覆盖）
    const twoPMaps = ['fog-harbor', 'fog-paths', 'dual-lanes', 'trench-run', 'standoff'];
    const g2: GameOutcome[] = [];
    let w2 = 0;
    for (let mi = 0; mi < twoPMaps.length; mi++) {
      for (let k = 0; k < 6; k++) {
        const seed = 92000 + mi * 101 + k * 13;
        const r = await playOneGame({ mapId: twoPMaps[mi], players: 2, seed, firstSeat: (k + mi) % 2, lineup: ['penumbra', 'fog-scout'] });
        expect(r.illegal).toEqual([]);
        expect(r.errors).toBe(0);
        g2.push(r);
        if (r.winner && Object.keys(r.perSpecWins).includes('penumbra') && r.perSpecWins.penumbra > 0) w2++;
      }
    }
    blocks.push({ tag: '2p vs fog-scout', games: g2, wins: w2, n: g2.length, ci: wilson95(w2, g2.length) });

    // 2p vs random-fog 10 局
    let wrWins = 0;
    for (let k = 0; k < 10; k++) {
      const r = await playOneGame({ mapId: k % 2 ? 'fog-harbor' : 'fog-paths', players: 2, seed: 93000 + k * 17, firstSeat: k % 2, lineup: ['penumbra', 'random-fog'] });
      expect(r.illegal).toEqual([]);
      if (r.perSpecWins.penumbra > 0) wrWins++;
    }

    // 3p：fog-crossing 与 standoff fog 3p，penumbra vs 两 fog-scout，各 4 局
    let w3 = 0, n3 = 0;
    for (const mapId of ['fog-crossing', 'standoff']) {
      for (let k = 0; k < 4; k++) {
        const r = await playOneGame({ mapId, players: 3, seed: 94000 + n3 * 19, firstSeat: k % 3, lineup: ['penumbra', 'fog-scout', 'fog-scout'] });
        expect(r.illegal).toEqual([]);
        expect(r.errors).toBe(0);
        n3++;
        if (r.perSpecWins.penumbra > 0) w3++;
      }
    }

    const ci2 = wilson95(w2, g2.length), ciR = wilson95(wrWins, 10), ci3 = wilson95(w3, n3);
    console.log('[penumbra-selfplay] baseline win rates:', JSON.stringify({
      twoP_vs_fogScout: { wins: w2, n: g2.length, rate: w2 / g2.length, ci95: ci2 },
      twoP_vs_randomFog: { wins: wrWins, n: 10, rate: wrWins / 10, ci95: ciR },
      threeP_vs_2fogScout: { wins: w3, n: n3, rate: w3 / n3, ci95: ci3 },
    }));

    // 宽下限统计回归门（真实离线跑批胜率远高于此；宽门避免有限样本波动误报）
    expect(w2 / g2.length).toBeGreaterThanOrEqual(0.5);
    expect(w3 / n3).toBeGreaterThanOrEqual(0.25);
  });

  it('固定种子 + 相同 ID 序列 + 确定性工作量预算下整局逐动作精确重放', { timeout: 120000 }, async () => {
    // 放宽墙钟安全阀，保证全量并行 vitest 高负载下也不会因软/硬时间安全闸偶发截断而产生路径差异；
    // 节点预算 maxNodes、暖启动次数 warmMaxEvals、复核数 verifyCount 等核心工作量预算保持生产默认。
    __setTestParams({ softBudgetMs: 20000, hardBudgetMs: 40000, verifyBudgetMs: 15000 });
    const cases = [
      { mapId: 'fog-harbor', players: 2, seed: 95231, firstSeat: 1, lineup: ['penumbra', 'fog-scout'] },
      { mapId: 'fog-paths', players: 2, seed: 82877632, firstSeat: 0, lineup: ['fog-scout', 'penumbra'] },
    ];
    for (const opts of cases) {
      clearPenumbraCaches(); clearBeliefMemories();
      const r1 = await playOneGame(opts);
      clearPenumbraCaches(); clearBeliefMemories();
      const r2 = await playOneGame(opts);
      expect(r2.winner).toBe(r1.winner);
      expect(r2.reason).toBe(r1.reason);
      expect(r2.rounds).toBe(r1.rounds);
      expect(r2.finalScores).toEqual(r1.finalScores);
      expect(r2.actionTrace.length).toBeGreaterThan(30);
      expect(r2.actionTrace).toEqual(r1.actionTrace);
      expect(r1.illegal).toEqual([]);
    }
  });
});
