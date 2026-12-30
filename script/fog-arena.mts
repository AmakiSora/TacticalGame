// script/fog-arena.mts
//
// 真实引擎迷雾对战 harness：每步只给算法「服务端玩家视角投影」，全部入队动作走
// planning.ts 的真实校验，记录逐次 decide 耗时、非法动作与终局结果。
//
// 用法：
//   node --import tsx script/fog-arena.mts --a <algo|file:path> --b <algo|file:path> \
//     --map fog-harbor --games 30 --seed-base 20000 --out temp/fog-arena/run.jsonl
//
// 参数：
//   --a / --b      注册算法名，或 file:相对/绝对路径（开发版本 .mjs）
//   --map ID       地图 ID（默认 fog-harbor）
//   --players N    席位数（默认 2；多人时 A 坐一席，其余均为 B）
//   --games N      局数（默认 10；偶/奇数局 A/B 换座，同种子成对）
//   --seed-base S  种子基（默认 20000，第 i 局种子 = S + floor(i/2)*7919）
//   --max-rounds N 回合上限兜底（默认 80）
//   --out FILE     每局一行 JSONL 追加写入
//   --quiet        不打印逐局摘要
//   --measure      把每次 decide 的耗时单独记录（默认开启）
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadMaps } from '../src/config/loader.js';
import { addLobbyPlayer, createLobby } from '../src/state/store.js';
import { buildAdjudicationScores, buildAdjudicationSnapshot, startGame } from '../src/engine/engine.js';
import { commitAndMaybeResolve } from '../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDemolishAction, queueDeployAction,
  queueHealAction, queueMoveAction, queueWaitAction,
} from '../src/engine/planning.js';
import { fogProjectionFor, unitsForViewer } from '../src/engine/fog.js';
import { globalEventBus } from '../src/events/bus.js';
import type { GameState, PlayerId } from '../src/types.js';
// @ts-expect-error 注册表为 ESM .mjs，无类型声明
import { ALGORITHM_META, loadAlgorithm } from '../algorithms/registry.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../algorithms/lib/game-utils.mjs';

loadMaps();

interface Args {
  a: string; b: string; map: string; players: number; games: number;
  seedBase: number; maxRounds: number; out?: string; quiet: boolean; mode?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    a: 'fog-scout', b: 'random-fog', map: 'fog-harbor', players: 2,
    games: 10, seedBase: 20000, maxRounds: 80, quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const val = () => argv[++i]!;
    if (key === '--a') args.a = val();
    else if (key === '--b') args.b = val();
    else if (key === '--map') args.map = val();
    else if (key === '--players') args.players = Number(val());
    else if (key === '--games') args.games = Number(val());
    else if (key === '--seed-base') args.seedBase = Number(val());
    else if (key === '--max-rounds') args.maxRounds = Number(val());
    else if (key === '--out') args.out = val();
    else if (key === '--mode') args.mode = val();
    else if (key === '--quiet') args.quiet = true;
    else throw new Error(`未知参数: ${key}`);
  }
  return args;
}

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

interface Decider {
  name: string;
  decide: (game: unknown, u: unknown, ctx: { owner: string }) => Promise<any>;
}

async function loadDecider(spec: string): Promise<Decider> {
  if (spec.startsWith('file:')) {
    const raw = spec.slice(5);
    const path = isAbsolute(raw) ? raw : resolve(raw);
    const mod = await import(pathToFileURL(path).href);
    return { name: mod.default?.name ?? spec, decide: mod.default.decide.bind(mod.default) };
  }
  if (!ALGORITHM_META[spec]) throw new Error(`未知算法: ${spec}`);
  const mod = await loadAlgorithm(spec);
  return { name: spec, decide: mod.decide.bind(mod) };
}

/** 与 src/api/auth.ts sanitizeGameForResponse 的 fog 玩家分支同口径。 */
function playerView(game: GameState, viewer: PlayerId): Record<string, unknown> {
  const turn = { ...game.turn } as Record<string, unknown>;
  delete turn.resolvedRound;
  delete turn.skipGuard;
  const myQueue = (game.plan?.queues?.[viewer] ?? []).map(a => ({ ...a }));
  return {
    id: game.id, mapId: game.mapId, phase: game.phase, winner: game.winner,
    rules: game.rules,
    map: {
      grid: game.map.grid, orientation: game.map.orientation, radius: game.map.radius,
      terrainCells: game.map.terrainCells.map(c => ({ ...c })),
      cells: game.cells.map(c => ({ ...c })),
      id: game.mapId,
    },
    cells: game.cells.map(c => ({ ...c })),
    units: unitsForViewer(game, viewer).map(u => ({ ...u })),
    headquarters: Object.fromEntries(
      Object.entries(game.headquarters).map(([id, hq]) => [id, { ...hq }]),
    ),
    controlPoints: (game.controlPoints ?? []).map(p => ({ ...p })),
    players: Object.fromEntries(
      Object.entries(game.players).map(([id, p]) => [id, {
        status: p.status, name: p.name, turnOrder: p.turnOrder,
        ...(id === viewer ? { stats: { ...p.stats } } : {}),
      }]),
    ),
    playerNames: { ...game.playerNames },
    resources: structuredClone(game.resources),
    turn,
    config: game.config,
    adjudication: buildAdjudicationSnapshot(game),
    plan: {
      queues: myQueue.length ? { [viewer]: myQueue } : {},
      myQueue,
      committed: [...(game.plan?.committed ?? [])],
    },
    fog: fogProjectionFor(game, viewer),
    artillery: game.artillery ? structuredClone(game.artillery) : null,
  };
}

function enqueue(game: GameState, owner: PlayerId, action: any) {
  const p = action.payload ?? {};
  switch (action.type) {
    case 'attack': return queueAttackAction(game, owner, p.attackerId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner, p.supportId, p.q, p.r);
    case 'move': return queueMoveAction(game, owner, p.unitId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner, p.unitType, p.fromId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner);
    default: return { ok: false as const, code: 'unknown_action', message: action.type };
  }
}

interface SeatStats {
  algo: string;
  decideCalls: number;
  decideMs: number[];
  illegal: string[];
  queued: Record<string, number>;
}

async function playGame(args: Args, deciders: { A: Decider; B: Decider }, index: number) {
  const seed = args.seedBase + Math.floor(index / 2) * 7919;
  const swap = index % 2 === 1;
  const opts = { maxPlayers: args.players, participate: true, playerName: 'P0' };
  const game = args.mode
    ? createLobby(`fog-arena-${args.map}-${index}-${seed}`, args.map, opts, args.mode)
    : createLobby(`fog-arena-${args.map}-${index}-${seed}`, args.map, opts);
  for (let i = 1; i < args.players; i++) addLobbyPlayer(game, `P${i}`);
  const started = startGame(game, globalEventBus, mulberry32(seed));
  if (!started.ok) throw new Error(`开局失败 ${started.code}`);
  const seats = Object.keys(game.players) as PlayerId[];
  const aSeat = args.players === 2
    ? (swap ? seats[1]! : seats[0]!)
    : seats[index % seats.length]!;
  const algoOf = (seat: PlayerId) => (seat === aSeat ? deciders.A : deciders.B);
  const stats: Record<string, SeatStats> = {};
  for (const seat of seats) {
    stats[seat] = { algo: algoOf(seat).name, decideCalls: 0, decideMs: [], illegal: [], queued: {} };
  }

  let passes = 0;
  while (game.phase === 'active' && passes++ < args.maxRounds) {
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const algo = algoOf(seat);
      const st = stats[seat]!;
      const rejected = new Set<string>();
      let rejectedCount = 0;
      let count = 0;
      const ap = game.config.balance.actionsPerTurn;
      while (count < ap + 2 && rejectedCount < 20) {
        const view = playerView(game, seat);
        const viewPlan = view.plan as { queues: Record<string, unknown> };
        if (Object.keys(viewPlan.queues).some(k => k !== seat)) throw new Error('opponent queue leaked into player view');
        const t0 = performance.now();
        const action = await algo.decide(view, utils, { owner: seat });
        const dt = performance.now() - t0;
        st.decideCalls++;
        st.decideMs.push(dt);
        if (!action) break;
        const key = JSON.stringify({ type: action.type, payload: action.payload ?? {} });
        if (rejected.has(key)) { rejectedCount++; continue; }
        const result = enqueue(game, seat, action);
        if (!result.ok) {
          st.illegal.push(`r${game.turn.roundNumber}:${action.type}:${(result as { code: string }).code}`);
          if (args.out === 'TRACE') console.log('  REJECT', seat, `r${game.turn.roundNumber}`, JSON.stringify(action), (result as { code: string }).code,
            'q=', game.plan?.queues?.[seat]?.length, 'ap=', game.config.balance.actionsPerTurn,
            'detail=', (result as { message?: string }).message);
          rejected.add(key);
          rejectedCount++;
          continue;
        }
        st.queued[action.type] = (st.queued[action.type] ?? 0) + 1;
        count++;
      }
    }
    if (game.phase !== 'active') break;
    const roundBefore = game.turn.roundNumber;
    for (const seat of game.turn.turnOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      if ((game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, globalEventBus, seat);
      if (!committed.ok) {
        stats[seat]!.illegal.push(`r${roundBefore}:commit:${(committed as { code: string }).code}`);
        break;
      }
      if (game.turn.roundNumber !== roundBefore) break;
    }
  }

  const scores = buildAdjudicationScores(game);
  const aStats = stats[aSeat]!;
  const aMs = aStats.decideMs.slice().sort((x, y) => x - y);
  const pct = (p: number) => aMs.length ? aMs[Math.min(aMs.length - 1, Math.floor(p * aMs.length))] : 0;
  return {
    index, seed, map: args.map, players: args.players, aSeat,
    finished: game.phase === 'game_over',
    winner: game.winner ?? null,
    reason: game.result?.reason ?? 'unfinished',
    rounds: game.turn.roundNumber,
    aWon: game.winner === aSeat,
    aScore: scores[aSeat]?.total ?? 0,
    bestOppScore: Math.max(...seats.filter(s => s !== aSeat).map(s => scores[s]?.total ?? 0)),
    aIllegals: aStats.illegal,
    allIllegals: Object.values(stats).flatMap(s => s.illegal),
    aDecideCalls: aStats.decideCalls,
    aP50: pct(0.5), aP90: pct(0.9), aP95: pct(0.95), aP99: pct(0.99), aMax: aMs.at(-1) ?? 0,
    aQueued: aStats.queued,
  };
}

function wilson(wins: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const p = wins / n;
  const d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const h = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / d;
  return [c - h, c + h];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [A, B] = await Promise.all([loadDecider(args.a), loadDecider(args.b)]);
  const rows = [];
  for (let i = 0; i < args.games; i++) {
    const row = await playGame(args, { A, B }, i);
    rows.push(row);
    if (!args.quiet) {
      console.log(
        `#${i + 1} seed=${row.seed} A=${row.aSeat} ${row.aWon ? 'WIN ' : row.winner ? 'LOSS' : 'DRAW'}`
        + ` score=${Math.round(row.aScore)}/${Math.round(row.bestOppScore)}`
        + ` reason=${row.reason} rounds=${row.rounds}`
        + ` p50=${row.aP50.toFixed(1)}ms p99=${row.aP99.toFixed(1)}ms max=${row.aMax.toFixed(1)}ms`
        + ` illegal=${row.aIllegals.length}`,
      );
    }
  }
  const wins = rows.filter(r => r.aWon).length;
  const draws = rows.filter(r => !r.aWon && !r.winner).length;
  const losses = rows.length - wins - draws;
  const [lo, hi] = wilson(wins, rows.length);
  const allMs = rows.flatMap(() => [] as number[]);
  const maxMs = Math.max(0, ...rows.map(r => r.aMax));
  const allIllegal = rows.reduce((s, r) => s + r.aIllegals.length, 0);
  const summary = {
    a: A.name, b: B.name, map: args.map, players: args.players,
    games: rows.length, wins, losses, draws,
    winRate: rows.length ? wins / rows.length : 0,
    wilson95: [lo, hi],
    finished: rows.filter(r => r.finished).length,
    aIllegal: allIllegal,
    maxDecideMs: maxMs,
    avgRounds: rows.length ? rows.reduce((s, r) => s + r.rounds, 0) / rows.length : 0,
    avgScore: rows.length ? rows.reduce((s, r) => s + r.aScore, 0) / rows.length : 0,
    avgOppScore: rows.length ? rows.reduce((s, r) => s + r.bestOppScore, 0) / rows.length : 0,
  };
  console.log('\n[summary]', JSON.stringify(summary));
  if (args.out) {
    const outPath = isAbsolute(args.out) ? args.out : resolve(args.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`, 'utf-8');
    console.log(`[out] ${outPath}`);
  }
  void allMs;
  void appendFileSync;
}

main().catch(error => {
  console.error(error?.stack ?? error);
  process.exit(1);
});
