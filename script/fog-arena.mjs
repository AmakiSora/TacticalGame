#!/usr/bin/env node
// script/fog-arena.mjs
//
// 迷雾模式跨算法评测跑批（不启 HTTP 服务，直接驱动真实引擎 + 服务端玩家视角投影）。
//
// 与 script/fog-selfplay.mjs（同算法自对弈/逐轮诊断）互补：本脚本用于把候选算法
// 与任意对手放到同一张迷雾地图上按真实同时回合规则对战，并输出：
//   - 按地图/人数/目标座位拆分的目标算法胜率与 Wilson 95% 置信区间；
//   - 非法动作数量（目标与对手分列）、未完赛局数、终局原因；
//   - 每次 decide() 的 p50/p90/p95/p99/最大耗时分位数（目标与对手分列）；
//   - 完整 JSON 报告（--out）。
//
// 座位轮换：默认开启。第 i 局的“目标算法”座位 = turnOrder[i % 参赛人数]（开局后
// turnOrder 已随机洗牌），对手坐其余座位；同一 (map, seed) 跨目标座位轮换，避免
// 只测一个座位。--no-rotate 可固定目标坐 turnOrder[0]。
//
// 视角投影：目标算法与对手算法每次 decide 只拿到 sanitizeGameForResponse 生成的
// 该座位玩家视角（events:false 以减少无关开销，config/adjudication 保留，与真实
// 服务器 GET /api/games/:id 的 player 视角同一实现）；隐藏单位/隐藏队列/他人 stats
// 不会出现在参数里。
//
// 用法：
//   node script/fog-arena.mjs --algo mistgambit --opponent fog-scout --games 20 --seed 1000
//   node script/fog-arena.mjs --algo mistgambit --opponent random-fog --map fog-harbor --games 40
//   node script/fog-arena.mjs --algo algorithms/builtin/mistgambit.mjs --opponent fog-scout \
//        --maps fog-harbor,fog-paths,fog-crossing,trench-run,dual-lanes,standoff --games 20 \
//        --detail --out temp/fog-arena-mistgambit.json
//   node script/fog-arena.mjs --algo mistgambit --opponent fog-scout --map standoff --players 6 --games 12
//
// 参数：
//   --algo SPEC       目标算法：注册名（mistgambit / fog-scout / random-fog）或模块路径
//   --opponent SPEC   对手算法：同上，也支持逗号分隔多个（按对手座位轮换）
//   --games N         每张图的对局数（默认 4；每局种子 = seed + index*7919）
//   --seed N          起始种子（默认 20261201）
//   --map ID / --maps ID,ID   只跑指定地图（默认全部迷雾地图/变体）
//   --players N       覆盖参赛人数（需与 --map 同用，用于 standoff 的 3/6 人等布局）
//   --no-rotate       固定目标算法坐 turnOrder[0]
//   --detail          输出分座位/分地图明细与样例失败记录
//   --max-decisions-ms N  仅记录超过该毫秒数的决策（诊断，默认 0=全记）
//   --out PATH        写完整 JSON 报告
//   --json            结束时打印完整 JSON（与 --out 内容相同）
//   --help, -h
//
// 退出码：0 = 全部完赛；1 = 有未完赛/参数错误（非法动作数单独统计，不改变退出码；
// 目标算法非法动作数 > 0 时 --strict 可让其非零退出）。

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const TSX_SENTINEL = 'FOG_ARENA_UNDER_TSX';
const underTsx = process.env[TSX_SENTINEL] === '1'
  || process.execArgv.some(arg => arg.includes('tsx'));
if (!underTsx) {
  const child = spawnSync(
    process.execPath,
    ['--import', 'tsx', SELF, ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, [TSX_SENTINEL]: '1' } },
  );
  process.exit(child.status ?? 1);
}

const ALL_MAPS = [
  { mapId: 'fog-harbor', players: 2 },
  { mapId: 'fog-paths', players: 2 },
  { mapId: 'fog-crossing', players: 3 },
  { mapId: 'trench-run', players: 2 },
  { mapId: 'dual-lanes', players: 2 },
  { mapId: 'standoff', players: 2 },
  // standoff 的 3 人 / 6 人布局（--map standoff --players 3/6 或 --all-standoff）
];
const EXTRA_LAYOUTS = [
  { mapId: 'standoff', players: 3 },
  { mapId: 'standoff', players: 6 },
];
const DEFAULT_SEED = 20261201;
const MAX_PASSES = 20000;

function parseArgs(argv) {
  const args = {
    algo: null, opponent: null, games: 4, seed: DEFAULT_SEED,
    maps: null, players: null, rotate: true, detail: false, out: null, json: false,
    strict: false, allLayouts: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = () => argv[++i];
    if (key === '--algo') args.algo = value();
    else if (key === '--opponent' || key === '--opponents') args.opponent = value();
    else if (key === '--games') args.games = Number(value());
    else if (key === '--seed') args.seed = Number(value());
    else if (key === '--map') args.maps = value();
    else if (key === '--maps') args.maps = value();
    else if (key === '--players') args.players = Number(value());
    else if (key === '--no-rotate') args.rotate = false;
    else if (key === '--detail') args.detail = true;
    else if (key === '--out') args.out = value();
    else if (key === '--json') args.json = true;
    else if (key === '--strict') args.strict = true;
    else if (key === '--all-layouts' || key === '--all-standoff') args.allLayouts = true;
    else if (key === '--help' || key === '-h') { printHelp(); process.exit(0); }
    else throw new Error(`未知参数: ${key}`);
  }
  if (!args.algo) throw new Error('需要 --algo');
  if (!args.opponent) args.opponent = args.algo;
  if (!Number.isInteger(args.games) || args.games < 1) throw new Error('--games 必须是 >=1 的整数');
  if (!Number.isInteger(args.seed) || args.seed < 0) throw new Error('--seed 必须是 >=0 的整数');
  if (args.players !== null && !args.maps) throw new Error('--players 需要同时指定 --map');
  if (args.players !== null && (!Number.isInteger(args.players) || args.players < 2 || args.players > 8)) {
    throw new Error('--players 必须是 2-8 的整数');
  }
  return args;
}

function printHelp() {
  console.log(`迷雾模式跨算法评测（真实引擎 + 玩家视角投影）

用法：
  node script/fog-arena.mjs --algo mistgambit --opponent fog-scout --games 20
  node script/fog-arena.mjs --algo mistgambit --opponent fog-scout --map fog-harbor --games 40
  node script/fog-arena.mjs --algo mistgambit --opponent random-fog --all-layouts --games 10

目标算法 / 对手 SPEC：注册名（mistgambit / fog-scout / random-fog）或 .mjs 模块路径；
--opponent 可用逗号分隔多个对手，按对手座位轮换。
默认地图池：fog-harbor(2) fog-paths(2) fog-crossing(3) trench-run(2) dual-lanes(2) standoff(2)；
--all-layouts 额外加入 standoff 的 3 人与 6 人布局。
默认座位轮换：第 i 局目标算法坐 turnOrder[i % 人数]。`);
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

function timingSummary(samples) {
  if (!samples || samples.length === 0) {
    return { count: 0, p50: null, p90: null, p95: null, p99: null, max: null, mean: null };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    p50: Math.round(percentile(sorted, 50) * 1000) / 1000,
    p90: Math.round(percentile(sorted, 90) * 1000) / 1000,
    p95: Math.round(percentile(sorted, 95) * 1000) / 1000,
    p99: Math.round(percentile(sorted, 99) * 1000) / 1000,
    max: Math.round(sorted[sorted.length - 1] * 1000) / 1000,
    mean: Math.round((sum / sorted.length) * 1000) / 1000,
  };
}

function wilson(wins, n, z = 1.959963984540054) {
  if (n === 0) return { rate: null, low: null, high: null };
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return {
    rate: Math.round(p * 10000) / 10000,
    low: Math.round(Math.max(0, center - margin) * 10000) / 10000,
    high: Math.round(Math.min(1, center + margin) * 10000) / 10000,
  };
}

async function loadAlgoSpec(spec, deps, projectRoot) {
  if (spec.startsWith('sparring:')) {
  const module = await import(pathToFileURL(resolvePath(projectRoot, 'algorithms/lib/mistgambit/sparring.mjs')).href);
    const profile = spec.slice('sparring:'.length);
    if (typeof module.createSparringAlgorithm !== 'function') throw new Error('mistgambit/sparring 模块缺少 createSparringAlgorithm');
    const algorithm = module.createSparringAlgorithm(profile);
    if (!algorithm?.decide) throw new Error(`未知陪练画像: ${profile}`);
    return algorithm;
  }
  if (spec.includes('/') || spec.includes('\\') || spec.endsWith('.mjs')) {
    const modulePath = isAbsolute(spec) ? spec : resolvePath(projectRoot, spec);
    const algorithm = (await import(pathToFileURL(modulePath).href)).default;
    if (typeof algorithm?.decide !== 'function') throw new Error(`算法模块缺少 decide(): ${spec}`);
    return algorithm;
  }
  return deps.loadAlgorithm(spec);
}

function makeEnqueue(deps) {
  const { planning } = deps;
  return function enqueue(game, owner, action) {
    const payload = action.payload ?? {};
    switch (action.type) {
      case 'attack': return planning.queueAttackAction(game, owner, payload.attackerId, payload.q, payload.r);
      case 'heal': return planning.queueHealAction(game, owner, payload.supportId, payload.q, payload.r);
      case 'move': return planning.queueMoveAction(game, owner, payload.unitId, payload.q, payload.r);
      case 'deploy': return planning.queueDeployAction(game, owner, payload.unitType, payload.fromId, payload.q, payload.r);
      case 'demolish': return planning.queueDemolishAction(game, owner, payload.unitId, payload.q, payload.r);
      case 'wait': return planning.queueWaitAction(game, owner);
      default: return { ok: false, code: 'unknown_action', message: `未知动作类型 ${action.type}` };
    }
  };
}

async function playOne(ctx, targetAlgo, opponentAlgos, targetSeatChoice, detail) {
  const { deps, utils, mapId, players, seed, enqueue, rotate } = ctx;
  const { createLobby, addLobbyPlayer, startGame, commitAndMaybeResolve, EventBus, sanitizeGameForResponse } = deps;
  const game = createLobby(`fog-arena-${mapId}-${players}p-${seed}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  }, 'fog');
  for (let index = 1; index < players; index++) {
    const added = addLobbyPlayer(game, `P${index}`);
    if (!added) throw new Error(`${mapId}: 加入第 ${index + 1} 名玩家失败`);
  }
  const bus = new EventBus();
  const started = startGame(game, bus, mulberry32(seed));
  if (!started.ok) throw new Error(`${mapId}: 开局失败 ${JSON.stringify(started)}`);

  const order = [...game.turn.turnOrder];
  // 按出生槽位排序后再轮换，避免与开局随机洗牌叠加导致总测同一座位。
  const slotOrder = [...order].sort((a, b) => {
    const sa = String(game.players?.[a]?.spawnSlotId ?? a);
    const sb = String(game.players?.[b]?.spawnSlotId ?? b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
  const targetSeat = rotate ? slotOrder[targetSeatChoice % players] : order[0];
  const seatAlgo = new Map();
  let opponentCursor = 0;
  for (const seat of order) {
    if (seat === targetSeat) seatAlgo.set(seat, { name: targetAlgo.name ?? 'target', algo: targetAlgo, isTarget: true });
    else {
      const chosen = opponentAlgos[opponentCursor % opponentAlgos.length];
      opponentCursor++;
      seatAlgo.set(seat, { name: chosen.name ?? 'opponent', algo: chosen, isTarget: false });
    }
  }

  const timing = {
    target: [], opponent: [],
    targetOver100: 0, opponentOver100: 0,
  };
  const illegal = { target: [], opponent: [] };
  const actions = { target: {}, opponent: {} };
  const decisions = { target: 0, opponent: 0 };
  let passes = 0;
  const ap = game.config.balance.actionsPerTurn;
  const startedAt = performance.now();

  while (game.phase === 'active' && passes++ < MAX_PASSES) {
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const entry = seatAlgo.get(seat);
      const side = entry.isTarget ? 'target' : 'opponent';
      for (let step = 0; step < ap + 2; step++) {
        if (game.phase !== 'active') break;
        if ((game.plan?.committed ?? []).includes(seat)) break;
        const view = sanitizeGameForResponse(game, seat, { events: false, config: true, adjudication: true });
        const t0 = performance.now();
        const action = await entry.algo.decide(view, utils, { owner: seat });
        const elapsed = performance.now() - t0;
        timing[side].push(Math.round(elapsed * 1000) / 1000);
        if (elapsed > 100) timing[side === 'target' ? 'targetOver100' : 'opponentOver100']++;
        decisions[side]++;
        if (!action) break;
        const result = enqueue(game, seat, action);
        if (!result.ok) {
          illegal[side].push(`${seat}:${action.type}:${result.code ?? 'unknown'}`);
          if (detail) illegal[`${side}Detail`] = [...(illegal[`${side}Detail`] ?? []), {
            seat, action, code: result.code, round: game.turn.roundNumber,
          }];
          break;
        }
        actions[side][action.type] = (actions[side][action.type] ?? 0) + 1;
      }
    }
    if (game.phase !== 'active') break;
    const roundBefore = game.turn.roundNumber;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, bus, seat);
      if (!committed.ok) {
        illegal.opponent.push(`${seat}:commit:${committed.code ?? 'unknown'}`);
        break;
      }
      if (game.turn.roundNumber !== roundBefore) break;
    }
  }
  const elapsedMs = Math.round(performance.now() - startedAt);
  const finished = game.phase === 'game_over';
  const winner = game.winner ?? null;
  const targetWon = finished && winner === targetSeat;
  const targetEliminated = game.players[targetSeat]?.status !== 'active';
  const scores = finished && game.result?.scores
    ? Object.fromEntries(Object.entries(game.result.scores).map(([id, score]) => [id, Math.round(score.total)]))
    : null;
  return {
    mapId, players, seed, finished, winner, targetSeat, targetSlot: game.players?.[targetSeat]?.spawnSlotId ?? targetSeat, targetWon,
    targetEliminated,
    reason: finished ? (game.result?.reason ?? 'unknown') : 'unfinished',
    rounds: game.turn.roundNumber,
    elapsedMs,
    decisions, actions,
    illegal: { target: illegal.target, opponent: illegal.opponent },
    illegalDetail: detail ? {
      target: illegal.targetDetail ?? [], opponent: illegal.opponentDetail ?? [],
    } : undefined,
    timing: {
      target: timing.target, opponent: timing.opponent,
      targetOver100: timing.targetOver100, opponentOver100: timing.opponentOver100,
    },
    targetFinal: {
      hqHp: game.headquarters?.[targetSeat]?.hp ?? 0,
      kills: game.players?.[targetSeat]?.stats?.unitsDestroyed ?? 0,
      hqDamage: game.players?.[targetSeat]?.stats?.headquartersDamage ?? 0,
      cps: (game.controlPoints ?? []).filter(cp => cp.owner === targetSeat).length,
      units: (game.units ?? []).filter(unit => unit.alive && unit.owner === targetSeat).length,
    },
    scores,
  };
}

function summarizeGroup(games, meta) {
  const n = games.length;
  const wins = games.filter(game => game.targetWon).length;
  const finished = games.filter(game => game.finished).length;
  const targetIllegal = games.reduce((sum, game) => sum + game.illegal.target.length, 0);
  const opponentIllegal = games.reduce((sum, game) => sum + game.illegal.opponent.length, 0);
  const allTargetTiming = games.flatMap(game => game.timing.target);
  const allOppTiming = games.flatMap(game => game.timing.opponent);
  const over100Target = games.reduce((sum, game) => sum + game.timing.targetOver100, 0);
  const over100Opp = games.reduce((sum, game) => sum + game.timing.opponentOver100, 0);
  const reasons = {};
  for (const game of games) reasons[game.reason] = (reasons[game.reason] ?? 0) + 1;
  const byTargetSeat = {};
  for (const game of games) {
    const slot = game.seatSlotLabel ?? game.targetSeat;
    const row = byTargetSeat[slot] ?? (byTargetSeat[slot] = { games: 0, wins: 0 });
    row.games++;
    if (game.targetWon) row.wins++;
  }
  for (const row of Object.values(byTargetSeat)) Object.assign(row, wilson(row.wins, row.games));
  const targetActions = {};
  for (const game of games) {
    for (const [type, count] of Object.entries(game.actions.target)) {
      targetActions[type] = (targetActions[type] ?? 0) + count;
    }
  }
  const avgRounds = n ? games.reduce((sum, game) => sum + game.rounds, 0) / n : 0;
  return {
    ...meta,
    games: n,
    finished,
    unfinished: n - finished,
    wins,
    losses: n - wins,
    winRate: wilson(wins, n),
    endReasons: reasons,
    illegal: { target: targetIllegal, opponent: opponentIllegal },
    decisions: games.reduce((sum, game) => sum + game.decisions.target, 0),
    targetActions,
    avgRounds: Math.round(avgRounds * 100) / 100,
    avgElapsedMs: n ? Math.round(games.reduce((sum, game) => sum + game.elapsedMs, 0) / n) : 0,
    timing: {
      target: timingSummary(allTargetTiming),
      opponent: timingSummary(allOppTiming),
      targetOver100: over100Target,
      opponentOver100: over100Opp,
    },
    targetTimingSamples: allTargetTiming.map(value => Math.round(value * 1000) / 1000),
    byTargetSeat,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const deps = {
    ...(await import('../src/config/loader.js')),
    ...(await import('../src/state/store.js')),
    ...(await import('../src/engine/engine.js')),
    ...(await import('../src/engine/simultaneous.js')),
    planning: await import('../src/engine/planning.js'),
    ...(await import('../src/engine/fog.js')),
    ...(await import('../src/events/bus.js')),
    sanitizeGameForResponse: (await import('../src/api/auth.js')).sanitizeGameForResponse,
  };
  const { loadAlgorithm } = await import('../algorithms/registry.mjs');
  deps.loadAlgorithm = loadAlgorithm;
  const utils = await import('../algorithms/lib/game-utils.mjs');
  const projectRoot = fileURLToPath(new URL('..', import.meta.url));
  deps.loadMaps();

  const targetAlgo = await loadAlgoSpec(args.algo, deps, projectRoot);
  const opponentSpecs = args.opponent.split(',').map(s => s.trim()).filter(Boolean);
  const opponentAlgos = [];
  for (const spec of opponentSpecs) opponentAlgos.push(await loadAlgoSpec(spec, deps, projectRoot));
  console.log(`[fog-arena] 目标算法 ${targetAlgo.name ?? args.algo} vs 对手 ${opponentAlgos.map(a => a.name ?? 'opponent').join(', ')}`);

  let pool;
  if (args.maps) {
    const wanted = args.maps.split(',').map(s => s.trim()).filter(Boolean);
    for (const mapId of wanted) {
      if (!ALL_MAPS.some(entry => entry.mapId === mapId)) {
        throw new Error(`--maps 含未知迷雾地图: ${mapId}`);
      }
    }
    pool = wanted.map(mapId => {
      const base = ALL_MAPS.find(entry => entry.mapId === mapId);
      return { mapId, players: args.players ?? base.players };
    });
  } else {
    pool = [...ALL_MAPS];
    if (args.allLayouts) pool.push(...EXTRA_LAYOUTS);
  }

  const groups = [];
  let totalGames = 0;
  let totalTargetIllegal = 0;
  let totalUnfinished = 0;
  for (const entry of pool) {
    console.log(`\n=== ${entry.mapId}（${entry.players} 人，种子基准 ${args.seed}） ===`);
    const games = [];
    for (let index = 0; index < args.games; index++) {
      const seed = (args.seed + index * 7919) >>> 0;
      const ctx = {
        deps, utils, mapId: entry.mapId, players: entry.players, seed,
        enqueue: makeEnqueue(deps), rotate: args.rotate,
      };
      const result = await playOne(ctx, targetAlgo, opponentAlgos, index, args.detail);
      result.seatSlotLabel = result.targetSlot;
      games.push(result);
      totalGames++;
      totalTargetIllegal += result.illegal.target.length;
      totalUnfinished += result.finished ? 0 : 1;
      console.log(
        `  #${index + 1} seed=${seed} 目标座位=${result.targetSeat}`
        + ` ${result.finished ? '完赛' : '未完赛'} 胜者=${result.winner ?? '无'}`
        + ` 原因=${result.reason} 轮=${result.rounds}`
        + ` 目标${result.targetWon ? '胜' : '负'} 决策=${result.decisions.target}`
        + ` 非法(目标/对手)=${result.illegal.target.length}/${result.illegal.opponent.length}`
        + ` 耗时=${(result.elapsedMs / 1000).toFixed(2)}s`
        + (result.scores ? ` 分=${JSON.stringify(result.scores)}` : ''),
      );
    }
    const summary = summarizeGroup(games, { mapId: entry.mapId, players: entry.players });
    groups.push({
      ...summary,
      gamesDetail: args.detail ? games : undefined,
    });
    console.log(
      `  → ${entry.mapId} ${entry.players}p: ${summary.wins}/${summary.games} 胜`
      + ` 胜率 ${(summary.winRate.rate * 100).toFixed(1)}%`
      + ` [${(summary.winRate.low * 100).toFixed(1)}%, ${(summary.winRate.high * 100).toFixed(1)}%]`
      + ` 目标非法=${summary.illegal.target} 目标decide p95=${summary.timing.target.p95}ms`
      + ` max=${summary.timing.target.max}ms >100ms=${summary.timing.targetOver100}`,
    );
  }

  // 聚合 2 人 / 3 人 / 6 人（按参赛人数分组，不混合暴露短板）
  const byPlayers = {};
  for (const group of groups) {
    const key = String(group.players);
    if (!byPlayers[key]) byPlayers[key] = { games: [], summaryMeta: { players: group.players } };
    // 从 group 的汇总重建聚合需要原始局；若没保存 detail 则用 group 的 wins/games 汇总近似
    byPlayers[key].groupSummaries = [...(byPlayers[key].groupSummaries ?? []), group];
  }
  const playerGroups = Object.entries(byPlayers).map(([players, bucket]) => {
    const rows = bucket.groupSummaries;
    const games = rows.reduce((sum, row) => sum + row.games, 0);
    const wins = rows.reduce((sum, row) => sum + row.wins, 0);
    const illegalTarget = rows.reduce((sum, row) => sum + row.illegal.target, 0);
    const timingMerged = rows.flatMap(row => row.targetTimingSamples ?? []);
    return {
      players: Number(players),
      games,
      wins,
      winRate: wilson(wins, games),
      illegal: { target: illegalTarget },
      timing: timingMerged.length ? timingSummary(timingMerged) : null,
    };
  });

  const overall = {
    games: totalGames,
    targetIllegal: totalTargetIllegal,
    unfinished: totalUnfinished,
    targetSpec: args.algo,
    opponentSpecs,
    seed: args.seed,
    generatedAt: new Date().toISOString(),
    timingNote: '耗时由评测脚本在每次 algo.decide() 外使用 performance.now() 测量；包含算法内缓存命中与首次规划。',
  };

  console.log('\n[fog-arena] 汇总（按地图/人数拆分）');
  console.log('地图          人数  局数  目标胜  胜率    95%CI              目标非法  对手非法  p50/p95/p99/max(ms)');
  for (const group of groups) {
    const t = group.timing.target;
    console.log(
      `${group.mapId.padEnd(13)} ${String(group.players).padStart(4)} ${String(group.games).padStart(5)}`
      + ` ${String(group.wins).padStart(6)} ${(group.winRate.rate * 100).toFixed(1).padStart(6)}%`
      + ` [${(group.winRate.low * 100).toFixed(1).padStart(4)}%,${(group.winRate.high * 100).toFixed(1).padStart(5)}%]`
      + ` ${String(group.illegal.target).padStart(8)} ${String(group.illegal.opponent).padStart(8)}`
      + `  ${t.p50 ?? '-'}/${t.p95 ?? '-'}/${t.p99 ?? '-'}/${t.max ?? '-'}`
      + `  >100ms=${group.timing.targetOver100}`,
    );
  }
  console.log('\n[fog-arena] 按人数聚合');
  for (const row of playerGroups) {
    console.log(
      `  ${row.players} 人: ${row.wins}/${row.games} 胜`
      + ` 胜率 ${(row.winRate.rate * 100).toFixed(1)}%`
      + ` [${(row.winRate.low * 100).toFixed(1)}%, ${(row.winRate.high * 100).toFixed(1)}%]`
      + ` 目标非法=${row.illegal.target}`
      + (row.timing ? ` p95=${row.timing.p95}ms max=${row.timing.max}ms` : ''),
    );
  }
  console.log(`\n[fog-arena] 总计 ${totalGames} 局，目标非法动作 ${totalTargetIllegal}，未完赛 ${totalUnfinished}。`);

  const report = {
    ...overall,
    groups,
    byPlayers: playerGroups,
  };
  if (args.out) {
    const outPath = isAbsolute(args.out) ? args.out : resolvePath(projectRoot, args.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
    console.log(`[fog-arena] 报告已写入 ${outPath}`);
  }
  if (args.json) console.log(JSON.stringify(report));

  if (totalUnfinished > 0) process.exitCode = 1;
  if (args.strict && totalTargetIllegal > 0) process.exitCode = 1;
}

main().catch(error => {
  console.error(`fog-arena 失败: ${error?.stack ?? error}`);
  process.exit(1);
});
