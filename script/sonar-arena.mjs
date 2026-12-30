#!/usr/bin/env node
// script/sonar-arena.mjs
//
// 迷雾模式（fog）headless 交叉对战竞技场：不启 HTTP，直接驱动真实引擎，每个决策只拿
// 「服务端玩家投影」（units = 己方 + 视野内敌军、fog = visibleCells + lastSeen、plan.myQueue），
// 动作经 planning.ts 入队校验——与线上 runner / local-worker decide 通道同口径。
//
// 用途：声呐算法（sonar）对 random-fog / fog-scout / 自身历史版本 / 自定义对手的胜率统计、
// 座位轮换、参数标定与失败案例保存。
//
// 用法：
//   node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout --games 40
//   node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout --maps fog-harbor,fog-crossing --games 60 --jobs 8 --json temp/arena.json
//   node script/sonar-arena.mjs --algo-a sonar --algo-b random-fog --maps standoff --players 3 --games 20
//   node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout --games 20 --params riskLambda=0.3,beamWidth=6
//   node script/sonar-arena.mjs --algo-a algorithms/builtin/sonar.mjs --algo-b algorithms/builtin/sonar.mjs --games 10 --params-b riskLambda=0.5
//
// 参数：
//   --algo-a NAME|PATH   算法 A（注册名或模块路径；默认 sonar）
//   --algo-b NAME|PATH   算法 B（默认 fog-scout）；也可用 counter:rush / counter:turtle / counter:push 指定
//                         tests/algorithms/sonar-counter-opponents.mjs 里的针对性反制对手
//   --maps ID[,ID]       地图（默认全部 2 人 fog 图池：fog-harbor,fog-paths,trench-run,dual-lanes,standoff；3 人时默认 fog-crossing[,standoff]）
//   --players N          参赛人数（默认按地图布局：fog-crossing 3，其余 2）
//   --games N            每张图、每个座位分配的局数（默认 20）；2 人局 A/B 互换各跑 N 局
//   --seed N             起始种子（默认 20261229）
//   --jobs N             并行 worker 数（默认 = CPU 核数 − 1，至少 1）
//   --json PATH          把完整报告写到文件
//   --save-failures PATH 把 A 失败/异常对局的摘要（种子/地图/座位/分数）写到文件
//   --params K=V,...     覆盖 A（若为 sonar）的参数
//   --params-b K=V,...   覆盖 B（若为 sonar）的参数
//   --quiet              不逐局打印
//
// 退出码：0 = 全部完赛且 0 非法动作；1 = 有非法动作 / 未完赛 / 参数错误。
//
// 引擎是 TS 源码，入口先以 `node --import tsx` 重新执行自己；worker 也带 tsx。

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const SELF = fileURLToPath(import.meta.url);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SENTINEL = 'SONAR_ARENA_UNDER_TSX';
const underTsx = process.env[SENTINEL] === '1' || process.execArgv.some(arg => arg.includes('tsx'));
if (!underTsx) {
  const child = spawnSync(process.execPath, ['--import', 'tsx', SELF, ...process.argv.slice(2)], {
    stdio: 'inherit', env: { ...process.env, [SENTINEL]: '1' },
  });
  process.exit(child.status ?? 1);
}

const { Worker, isMainThread, workerData, parentPort } = await import('node:worker_threads');

const MAP_POOL_2P = ['fog-harbor', 'fog-paths', 'trench-run', 'dual-lanes', 'standoff'];
const MAP_POOL_3P = ['fog-crossing', 'standoff'];

function parseArgs(argv) {
  const args = {
    algoA: 'sonar', algoB: 'fog-scout', maps: null, players: null, games: 20, seed: 20261229,
    jobs: Math.max(1, os.cpus().length - 1), json: null, saveFailures: null, params: {}, paramsB: {}, quiet: false,
  };
  const parseParams = text => Object.fromEntries(text.split(',').filter(Boolean).map(pair => {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new Error(`--params 需要 k=v 格式：${pair}`);
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    let value;
    try { value = JSON.parse(raw); } catch { value = raw; }
    return [key, value];
  }));
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = () => argv[++i];
    if (key === '--algo-a') args.algoA = value();
    else if (key === '--algo-b') args.algoB = value();
    else if (key === '--maps') args.maps = value().split(',').map(s => s.trim()).filter(Boolean);
    else if (key === '--players') args.players = Number(value());
    else if (key === '--games') args.games = Number(value());
    else if (key === '--seed') args.seed = Number(value());
    else if (key === '--jobs') args.jobs = Number(value());
    else if (key === '--json') args.json = value();
    else if (key === '--save-failures') args.saveFailures = value();
    else if (key === '--params') args.params = { ...args.params, ...parseParams(value()) };
    else if (key === '--params-b') args.paramsB = { ...args.paramsB, ...parseParams(value()) };
    else if (key === '--quiet') args.quiet = true;
    else throw new Error(`未知参数: ${key}`);
  }
  if (!Number.isInteger(args.games) || args.games < 1) throw new Error('--games 必须是 >=1 的整数');
  if (!Number.isInteger(args.jobs) || args.jobs < 1) throw new Error('--jobs 必须 >=1');
  if (args.players !== null && ![2, 3].includes(args.players)) throw new Error('--players 只支持 2 / 3');
  return args;
}

// ------------------------------------------------------------------ worker

async function runWorker(task) {
  const { playFogGame } = await import('../tests/algorithms/sonar-harness.ts');
  const { loadAlgorithm } = await import('../algorithms/registry.mjs');
  const { setParams } = await import('../algorithms/lib/sonar/context.mjs');
  const { clearMemory } = await import('../algorithms/lib/sonar/memory.mjs');
  (await import('../src/config/loader.js')).loadMaps();
  const results = [];
  for (const job of task.jobs) {
    clearMemory();
    const algoA = await loadAlgo(job.algoA);
    const algoB = await loadAlgo(job.algoB);
    if (job.params && Object.keys(job.params).length) {
      if (typeof algoA.module.setParams === 'function') algoA.module.setParams(job.params);
      else setParams(job.params);
    }
    if (job.paramsB && Object.keys(job.paramsB).length) {
      if (typeof algoB.module.setParams === 'function') algoB.module.setParams(job.paramsB);
      else setParams(job.paramsB);
    }
    const algorithmOf = {};
    for (const seat of job.seats) algorithmOf[seat.player] = seat.which === 'A' ? algoA.algo : algoB.algo;
    let record;
    try {
      record = await playFogGame(job.mapId, job.players, job.seed, algorithmOf, { maxRounds: 200, seedDecisions: true });
    } catch (error) {
      record = { mapId: job.mapId, players: job.players, seed: job.seed, winner: null, reason: `crash:${error?.message ?? error}`, rounds: 0, illegal: [String(error?.stack ?? error)], illegalBySeat: {}, decideMs: {}, truncated: {}, scores: {}, seats: {}, algorithmOf: Object.fromEntries(Object.entries(algorithmOf).map(([s, a]) => [s, a.name])) };
    }
    record.which = Object.fromEntries(job.seats.map(s => [s.player, s.which]));
    results.push(record);
  }
  return results;
}

const algoCache = new Map();
async function loadAlgo(spec) {
  if (algoCache.has(spec)) return algoCache.get(spec);
  let module;
  if (spec.startsWith('counter:')) {
    const { COUNTER_OPPONENTS } = await import('../tests/algorithms/sonar-counter-opponents.mjs');
    const entry = COUNTER_OPPONENTS[spec.slice('counter:'.length)];
    if (!entry) throw new Error(`未知反制对手: ${spec}（可选 ${Object.keys(COUNTER_OPPONENTS).join(' / ')}）`);
    const counter = { module: { name: entry.name, decide: entry.decide }, algo: entry };
    algoCache.set(spec, counter);
    return counter;
  }
  if (spec.startsWith('algorithms/') || spec.startsWith('./')) {
    module = (await import(new URL(`file://${resolvePath(ROOT, spec).replace(/\\/g, '/')}`).href)).default;
  } else {
    const { loadAlgorithm } = await import('../algorithms/registry.mjs');
    module = await loadAlgorithm(spec);
  }
  const entry = { module, algo: { name: module.name ?? spec, decide: module.decide } };
  algoCache.set(spec, entry);
  return entry;
}

async function workerMain() {
  try {
    const results = await runWorker(workerData);
    parentPort.postMessage({ ok: true, results });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: error?.stack ?? String(error) });
  }
}

// ------------------------------------------------------------------ main

function wilson(wins, n, z = 1.96) {
  if (n === 0) return [0, 0];
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function quantiles(values) {
  if (values.length === 0) return { n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const q = p => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  return {
    n: sorted.length, p50: q(0.5), p90: q(0.9), p95: q(0.95), p99: q(0.99), max: sorted[sorted.length - 1], mean: sorted.reduce((s, v) => s + v, 0) / sorted.length,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const playersOf = mapId => args.players ?? (mapId === 'fog-crossing' ? 3 : 2);
  const maps = args.maps ?? (args.players === 3 ? MAP_POOL_3P : MAP_POOL_2P);
  const jobs = [];
  let gameIndex = 0;
  for (const mapId of maps) {
    const players = playersOf(mapId);
    for (let g = 0; g < args.games; g += 1) {
      const seed = (args.seed + gameIndex * 7919) >>> 0;
      gameIndex += 1;
      const seats = [];
      for (let p = 0; p < players; p += 1) {
        // 2 人：按局号奇偶互换 A/B 座位；3 人：A 轮转三个位置，其余为 B。
        const aIndex = players === 2 ? g % 2 : g % 3;
        seats.push({ player: `player_${String.fromCharCode(97 + p)}`, which: p === aIndex ? 'A' : 'B' });
      }
      jobs.push({ mapId, players, seed, seats, algoA: args.algoA, algoB: args.algoB, params: args.params, paramsB: args.paramsB });
    }
  }
  // 按 job 数均分给 worker（每 worker 串行跑自己的分片）。
  const shards = Array.from({ length: Math.min(args.jobs, jobs.length) }, () => []);
  jobs.forEach((job, index) => shards[index % shards.length].push(job));
  if (!args.quiet) {
    console.log(`[sonar-arena] A=${args.algoA} B=${args.algoB} maps=${maps.join(',')} games=${args.games}/map jobs=${shards.length} total=${jobs.length}`);
    if (Object.keys(args.params).length) console.log(`  A params: ${JSON.stringify(args.params)}`);
    if (Object.keys(args.paramsB).length) console.log(`  B params: ${JSON.stringify(args.paramsB)}`);
  }
  const startedAt = Date.now();
  const records = [];
  await Promise.all(shards.map(async (shard, index) => {
    const worker = new Worker(SELF, { workerData: { jobs: shard }, execArgv: ['--import', 'tsx'], env: { ...process.env, [SENTINEL]: '1' } });
    const messages = await new Promise((resolve, reject) => {
      worker.on('message', resolve);
      worker.on('error', reject);
    });
    const message = Array.isArray(messages) ? messages.at(-1) : messages;
    if (!message?.ok) throw new Error(`worker ${index} failed: ${message?.error}`);
    for (const record of message.results) {
      records.push(record);
      if (!args.quiet && records.length % 20 === 0) console.log(`  … ${records.length}/${jobs.length} 局（${((Date.now() - startedAt) / 1000).toFixed(0)}s）`);
    }
    await worker.terminate();
  }));

  // ---- 汇总
  const byMap = new Map();
  const failures = [];
  let totalIllegal = 0;
  let totalUnfinished = 0;
  const timeByAlgo = { A: {}, B: {} };
  let truncatedA = 0;
  for (const record of records) {
    const key = `${record.mapId}:${record.players}`;
    if (!byMap.has(key)) byMap.set(key, []);
    byMap.get(key).push(record);
    totalIllegal += record.illegal?.length ?? 0;
    if (record.reason === 'unfinished' || record.reason?.startsWith('crash')) totalUnfinished += 1;
    const aSeat = Object.entries(record.which ?? {}).find(([, w]) => w === 'A')?.[0];
    for (const [seat, which] of Object.entries(record.which ?? {})) {
      for (const ms of record.decideMs?.[seat] ?? []) (timeByAlgo[which][record.algorithmOf?.[seat] ?? which] ??= []).push(ms);
      if (which === 'A') truncatedA += record.truncated?.[seat] ?? 0;
    }
    const aWon = record.winner && record.which?.[record.winner] === 'A';
    const aScore = record.scores?.[aSeat] ?? 0;
    const bBest = Math.max(...Object.entries(record.scores ?? {}).filter(([s]) => record.which?.[s] === 'B').map(([, v]) => v), 0);
    if (!aWon && !(record.reason === 'turn_limit_draw') && (record.illegal?.length || record.reason === 'unfinished' || aScore < bBest)) {
      failures.push({ mapId: record.mapId, players: record.players, seed: record.seed, aSeat, slot: record.seats?.[aSeat], winner: record.winner, reason: record.reason, rounds: record.rounds, scores: record.scores, illegal: record.illegal?.slice(0, 3) });
    }
  }
  const summary = [];
  let allWins = 0;
  let allDraws = 0;
  let allLosses = 0;
  let allGames = 0;
  for (const [key, group] of byMap) {
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let aScore = 0;
    let bScore = 0;
    let hqDestroyedA = 0;
    for (const record of group) {
      const aSeat = Object.entries(record.which).find(([, w]) => w === 'A')?.[0];
      aScore += record.scores?.[aSeat] ?? 0;
      for (const [seat, which] of Object.entries(record.which)) if (which === 'B') bScore += record.scores?.[seat] ?? 0;
      if (record.reason === 'unfinished' || record.reason?.startsWith('crash')) { losses += 1; continue; }
      if (record.winner === null) draws += 1;
      else if (record.which[record.winner] === 'A') wins += 1;
      else losses += 1;
    }
    const decided = wins + losses;
    const [lo, hi] = wilson(wins, decided);
    summary.push({
      mapId: group[0].mapId, players: group[0].players, games: group.length, wins, draws, losses,
      winRate: decided ? wins / decided : 0, ci95: [lo, hi],
      avgScoreA: aScore / group.length, avgScoreB: bScore / group.length,
      illegal: group.reduce((s, r) => s + (r.illegal?.length ?? 0), 0),
      avgRounds: group.reduce((s, r) => s + r.rounds, 0) / group.length,
    });
    allWins += wins; allDraws += draws; allLosses += losses; allGames += group.length;
    void hqDestroyedA;
  }
  const [loAll, hiAll] = wilson(allWins, allWins + allLosses);
  console.log('\n[sonar-arena] 结果（A 视角；胜率按决胜局计，平局单列）');
  console.log('地图            人数  局数   胜   平   负   胜率   95%CI          A均分   B均分  非法  均轮');
  for (const row of summary) {
    console.log(`${row.mapId.padEnd(15)} ${String(row.players).padStart(4)} ${String(row.games).padStart(5)} ${String(row.wins).padStart(4)} ${String(row.draws).padStart(4)} ${String(row.losses).padStart(4)} ${(row.winRate * 100).toFixed(1).padStart(5)}% [${(row.ci95[0] * 100).toFixed(0)}–${(row.ci95[1] * 100).toFixed(0)}%] ${row.avgScoreA.toFixed(0).padStart(7)} ${row.avgScoreB.toFixed(0).padStart(7)} ${String(row.illegal).padStart(5)} ${row.avgRounds.toFixed(1).padStart(5)}`);
  }
  console.log(`合计 ${allGames} 局：胜 ${allWins} / 平 ${allDraws} / 负 ${allLosses}，胜率 ${(allWins / Math.max(1, allWins + allLosses) * 100).toFixed(1)}% [${(loAll * 100).toFixed(1)}–${(hiAll * 100).toFixed(1)}%]，非法动作 ${totalIllegal}，未完赛 ${totalUnfinished}，A 截断 ${truncatedA}，耗时 ${((Date.now() - startedAt) / 1000).toFixed(0)}s`);
  console.log('\n[sonar-arena] decide 耗时（ms）');
  for (const [which, byAlgo] of Object.entries(timeByAlgo)) {
    for (const [name, values] of Object.entries(byAlgo)) {
      const q = quantiles(values);
      console.log(`  ${which} ${name.padEnd(12)} n=${q.n} p50=${q.p50.toFixed(1)} p90=${q.p90.toFixed(1)} p95=${q.p95.toFixed(1)} p99=${q.p99.toFixed(1)} max=${q.max.toFixed(1)} mean=${q.mean.toFixed(2)}`);
    }
  }
  if (failures.length) console.log(`\n[sonar-arena] A 失败/异常对局 ${failures.length} 局${args.saveFailures ? `，摘要写入 ${args.saveFailures}` : '（用 --save-failures 保存摘要）'}`);
  if (args.saveFailures) {
    const out = resolvePath(ROOT, args.saveFailures);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify({ generatedAt: new Date().toISOString(), args, failures }, null, 1)}\n`, 'utf8');
  }
  if (args.json) {
    const out = resolvePath(ROOT, args.json);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify({
      generatedAt: new Date().toISOString(), args, summary, totals: { games: allGames, wins: allWins, draws: allDraws, losses: allLosses, ci95: [loAll, hiAll], illegal: totalIllegal, unfinished: totalUnfinished, truncatedA },
      timing: Object.fromEntries(Object.entries(timeByAlgo).map(([w, m]) => [w, Object.fromEntries(Object.entries(m).map(([n, v]) => [n, quantiles(v)]))])),
      records: records.map(r => ({ mapId: r.mapId, players: r.players, seed: r.seed, which: r.which, seats: r.seats, winner: r.winner, reason: r.reason, rounds: r.rounds, scores: r.scores, illegal: r.illegal?.length ?? 0, illegalList: (r.illegal ?? []).slice(0, 3) })),
    }, null, 1)}\n`, 'utf8');
    console.log(`[sonar-arena] 报告已写入 ${args.json}`);
  }
  if (totalIllegal > 0 || totalUnfinished > 0) process.exitCode = 1;
}

if (isMainThread) {
  main().catch(error => {
    console.error(`sonar-arena 失败: ${error?.stack ?? error}`);
    process.exit(1);
  });
} else {
  workerMain();
}
