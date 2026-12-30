#!/usr/bin/env node
// script/mistgambit-bench.mjs
//
// mistgambit 性能基准：在真实引擎 + 真实玩家视角投影下自对弈（所有座位均用
// mistgambit 以制造最大兵力/最大搜索压力），逐 decide() 计时并汇总内部搜索统计。
//
// 覆盖全部迷雾地图/变体与 2/3/6 人布局：
//   fog-harbor(2) fog-paths(2) fog-crossing(3) dual-lanes(2) trench-run(2)
//   standoff(2/3/6)
//
// 用法：
//   node script/mistgambit-bench.mjs --games 2 --seed 20261201 --out temp/mistgambit-bench.json
//
// 退出码：0 = 全部决策 < 100ms 且完赛零非法；1 = 有超时/非法/未完赛或参数错误。

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const SENTINEL = 'MISTGAMBIT_BENCH_UNDER_TSX';
const underTsx = process.env[SENTINEL] === '1'
  || process.execArgv.some(arg => arg.includes('tsx'));
if (!underTsx) {
  const child = spawnSync(process.execPath, ['--import', 'tsx', SELF, ...process.argv.slice(2)], {
    stdio: 'inherit', env: { ...process.env, [SENTINEL]: '1' },
  });
  process.exit(child.status ?? 1);
}

const POOL = [
  { mapId: 'fog-harbor', players: 2 },
  { mapId: 'fog-paths', players: 2 },
  { mapId: 'fog-crossing', players: 3 },
  { mapId: 'dual-lanes', players: 2 },
  { mapId: 'trench-run', players: 2 },
  { mapId: 'standoff', players: 2 },
  { mapId: 'standoff', players: 3 },
  { mapId: 'standoff', players: 6 },
];

function parseArgs(argv) {
  const args = { games: 2, seed: 20261201, out: null, maps: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const next = () => argv[++i];
    if (key === '--games') args.games = Number(next());
    else if (key === '--seed') args.seed = Number(next());
    else if (key === '--out') args.out = next();
    else if (key === '--maps') args.maps = next();
    else if (key === '--help' || key === '-h') {
      console.log('用法: node script/mistgambit-bench.mjs [--games N] [--seed N] [--maps map:players,...] [--out PATH]');
      process.exit(0);
    } else throw new Error(`未知参数: ${key}`);
  }
  if (!Number.isInteger(args.games) || args.games < 1) throw new Error('--games 必须是 >=1 的整数');
  if (!Number.isInteger(args.seed) || args.seed < 0) throw new Error('--seed 必须是 >=0 的整数');
  return args;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function summarizeTiming(samples) {
  if (samples.length === 0) return { count: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const round3 = value => Math.round(value * 1000) / 1000;
  return {
    count: sorted.length,
    mean: round3(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
    p50: round3(percentile(sorted, 50)),
    p90: round3(percentile(sorted, 90)),
    p95: round3(percentile(sorted, 95)),
    p99: round3(percentile(sorted, 99)),
    max: round3(sorted[sorted.length - 1]),
    over100: sorted.filter(value => value >= 100).length,
  };
}

function pickPerf(perf) {
  return {
    decisions: perf.decisions,
    cacheHits: perf.cacheHits,
    cacheMisses: perf.cacheMisses,
    timeouts: perf.timeouts,
    nodes: perf.nodes,
    expansions: perf.expansions,
    simulations: perf.simulations,
    scenarios: perf.scenarios,
    maxMs: perf.maxMs,
    totalMs: perf.totalMs,
  };
}

async function playGame(deps, algorithm, utils, mapId, players, seed, sampleCollector) {
  const { createLobby, addLobbyPlayer, startGame, commitAndMaybeResolve, EventBus,
    sanitizeGameForResponse, queueAttackAction, queueDeployAction, queueHealAction,
    queueMoveAction, queueDemolishAction, queueWaitAction } = deps;
  const game = createLobby(`mistgambit-bench-${mapId}-${players}p-${seed}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  }, 'fog');
  for (let i = 1; i < players; i++) addLobbyPlayer(game, `P${i}`);
  const bus = new EventBus();
  const started = startGame(game, bus, mulberry32(seed));
  if (!started.ok) throw new Error(`${mapId}: 开局失败`);
  const ap = game.config.balance.actionsPerTurn;
  const illegal = [];
  let actions = 0;
  let passes = 0;
  const enqueue = (owner, action) => {
    const p = action.payload ?? {};
    switch (action.type) {
      case 'attack': return queueAttackAction(game, owner, p.attackerId, p.q, p.r);
      case 'heal': return queueHealAction(game, owner, p.supportId, p.q, p.r);
      case 'move': return queueMoveAction(game, owner, p.unitId, p.q, p.r);
      case 'deploy': return queueDeployAction(game, owner, p.unitType, p.fromId, p.q, p.r);
      case 'demolish': return queueDemolishAction(game, owner, p.unitId, p.q, p.r);
      case 'wait': return queueWaitAction(game, owner);
      default: return { ok: false, code: 'unknown_action' };
    }
  };
  while (game.phase === 'active' && passes++ < 20000) {
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      for (let step = 0; step < ap + 2; step++) {
        if (game.phase !== 'active') break;
        if ((game.plan?.committed ?? []).includes(seat)) break;
        const view = sanitizeGameForResponse(game, seat, { events: false, config: true, adjudication: true });
        const t0 = performance.now();
        const action = await algorithm.decide(view, utils, { owner: seat });
        sampleCollector.push(performance.now() - t0);
        if (!action) break;
        const res = enqueue(seat, action);
        if (!res.ok) { illegal.push(`${seat}:${action.type}:${res.code ?? 'unknown'}`); break; }
        actions++;
      }
    }
    if (game.phase !== 'active') break;
    const roundBefore = game.turn.roundNumber;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, bus, seat);
      if (!committed.ok) { illegal.push(`${seat}:commit:${committed.code ?? 'unknown'}`); break; }
      if (game.turn.roundNumber !== roundBefore) break;
    }
  }
  return {
    mapId, players, seed, actions, illegal,
    finished: game.phase === 'game_over',
    rounds: game.turn.roundNumber,
    reason: game.result?.reason ?? null,
    unitsAtEnd: game.units.filter(unit => unit.alive).length,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const deps = {
    ...(await import('../src/config/loader.js')),
    ...(await import('../src/state/store.js')),
    ...(await import('../src/engine/engine.js')),
    ...(await import('../src/engine/simultaneous.js')),
    ...(await import('../src/engine/planning.js')),
    ...(await import('../src/events/bus.js')),
    sanitizeGameForResponse: (await import('../src/api/auth.js')).sanitizeGameForResponse,
  };
  const algorithm = (await import('../algorithms/builtin/mistgambit.mjs')).default;
  const internals = (await import('../algorithms/builtin/mistgambit.mjs')).__internals;
  const utils = await import('../algorithms/lib/game-utils.mjs');
  deps.loadMaps();

  let pool = POOL;
  if (args.maps) {
    pool = args.maps.split(',').map(item => {
      const [mapId, players] = item.split(':');
      return { mapId, players: Number(players) };
    });
  }
  internals.clearMemory();
  internals.resetPerf();
  const allSamples = [];
  const groups = [];
  let totalIllegal = 0;
  let totalUnfinished = 0;
  for (const entry of pool) {
    const mapSamples = [];
    const before = pickPerf(internals.perf);
    const games = [];
    for (let index = 0; index < args.games; index++) {
      const seed = (args.seed + index * 7919) >>> 0;
      const result = await playGame(deps, algorithm, utils, entry.mapId, entry.players, seed, mapSamples);
      games.push(result);
      totalIllegal += result.illegal.length;
      totalUnfinished += result.finished ? 0 : 1;
      console.log(`[bench] ${entry.mapId} ${entry.players}p seed=${seed}: ${result.finished ? '完赛' : '未完赛'}`
        + ` 轮=${result.rounds} 动作=${result.actions} 非法=${result.illegal.length} 残存单位=${result.unitsAtEnd}`);
    }
    const after = pickPerf(internals.perf);
    const delta = Object.fromEntries(Object.entries(after).map(([key, value]) => [key, value - before[key]]));
    allSamples.push(...mapSamples);
    const timing = summarizeTiming(mapSamples);
    groups.push({
      mapId: entry.mapId, players: entry.players, games,
      timing, search: delta,
      cacheHitRate: delta.cacheHits + delta.cacheMisses > 0
        ? Math.round((delta.cacheHits / (delta.cacheHits + delta.cacheMisses)) * 10000) / 10000 : null,
    });
    console.log(`  → ${entry.mapId} ${entry.players}p 决策=${timing.count}`
      + ` p50/p90/p95/p99/max=${timing.p50}/${timing.p90}/${timing.p95}/${timing.p99}/${timing.max}ms`
      + ` >100ms=${timing.over100} 节点=${delta.nodes} 模拟=${delta.simulations}`
      + ` 缓存命中率=${groups.at(-1).cacheHitRate} 超时回退=${delta.timeouts}`);
  }
  const overallTiming = summarizeTiming(allSamples);
  const perfSnapshot = pickPerf(internals.perf);
  const report = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    algorithm: algorithm.name,
    seed: args.seed,
    gamesPerMap: args.games,
    maps: pool,
    totalIllegal,
    totalUnfinished,
    timing: overallTiming,
    search: perfSnapshot,
    cacheHitRate: perfSnapshot.cacheHits + perfSnapshot.cacheMisses > 0
      ? Math.round((perfSnapshot.cacheHits / (perfSnapshot.cacheHits + perfSnapshot.cacheMisses)) * 10000) / 10000 : null,
    nodesPerDecision: perfSnapshot.decisions ? Math.round((perfSnapshot.nodes / perfSnapshot.decisions) * 100) / 100 : 0,
    simulationsPerDecision: perfSnapshot.decisions
      ? Math.round((perfSnapshot.simulations / perfSnapshot.decisions) * 100) / 100 : 0,
    groups,
  };
  console.log('\n[mistgambit-bench] 总体性能');
  console.log(`  决策数=${overallTiming.count} mean=${overallTiming.mean}ms`
    + ` p50=${overallTiming.p50}ms p90=${overallTiming.p90}ms p95=${overallTiming.p95}ms p99=${overallTiming.p99}ms`
    + ` max=${overallTiming.max}ms >=100ms=${overallTiming.over100}`);
  console.log(`  缓存命中率=${report.cacheHitRate} 平均节点/决策=${report.nodesPerDecision}`
    + ` 平均模拟/决策=${report.simulationsPerDecision} 超时回退累计=${perfSnapshot.timeouts}`);
  console.log(`  非法动作=${totalIllegal} 未完赛=${totalUnfinished}`);

  if (args.out) {
    const outPath = isAbsolute(args.out) ? args.out : resolvePath(fileURLToPath(new URL('..', import.meta.url)), args.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
    console.log(`[mistgambit-bench] 报告已写入 ${outPath}`);
  }
  if (overallTiming.over100 > 0 || totalIllegal > 0 || totalUnfinished > 0) process.exitCode = 1;
}

main().catch(error => {
  console.error(`mistgambit-bench 失败: ${error?.stack ?? error}`);
  process.exit(1);
});
