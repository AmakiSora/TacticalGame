// script/fog-arena.mts
//
// 迷雾模式真实引擎对抗竞技场（fog AI 研发标定 / 测试报告复现工具）。
//
// 真实性口径：
// - 开局：createLobby(mapId, ..., 'fog') + addLobbyPlayer + setSeatPlan + startGame（真实引擎、按种子播种掷骰）。
// - 每个座位每次 decide 拿到的输入严格等于 `sanitizeGameForResponse(game, { kind: 'player', player: seat })`
//   （与线上 GET /api/games/:id 和 local-worker.ts 的 decide 通道同一个函数，不做手工裁剪）。
// - 入队：src/engine/planning.ts 的 queue*Action（与 HTTP 路由 src/api/actions.ts 同一函数）。
// - 提交/结算：src/engine/simultaneous.ts 的 commitAndMaybeResolve（最后一位提交自动分步同步结算）。
// - 被拒动作：与 algorithms/lib/interfaces.mjs 一致——记住被拒指纹、不提前提交、继续重选（上限 20 次）；
//   首次被拒即计入 illegal（硬指标 0）。算法返回 null 即提交（同时模式 endTurn = commit）。
//
// 参与者 spec：
//   penumbra / fog-scout / random-fog ...  注册表算法（校验 modes 含 fog）
//   arch:aggro-hq | arch:hq-sniper | arch:objective | arch:turtle-counter |
//   arch:recon-harass | arch:heavy-roll | arch:multi-lane | arch:adaptive-counter
//   file:temp/xxx/penumbra-v1.mjs        直接加载 .mjs 文件（历史版本对照）
//
// 用法示例：
//   node --import tsx script/fog-arena.mts --a penumbra --b fog-scout --map fog-harbor --games 200 --jobs 10
//   node --import tsx script/fog-arena.mts --suite default --a penumbra --opponents fog-scout,random-fog,arch:aggro-hq --games-per-pair 100 --jobs 10 --out temp/fog-arena/r1.json
//   node --import tsx script/fog-arena.mts --mode melee --lineup penumbra,fog-scout,arch:aggro-hq --map standoff --players 3 --games 120
//   node --import tsx script/fog-arena.mts --mode melee --pool arch:aggro-hq,arch:objective,arch:recon-harass,fog-scout --a penumbra --map standoff --players 6 --games 120

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

// fog 地图 × 人数完整矩阵（从 maps/*.json 的 mode/supportedModes/layouts 核实，共 6 张图 8 种布局）。
export const FOG_LAYOUTS: Array<{ mapId: string; players: number }> = [
  { mapId: 'fog-harbor', players: 2 },
  { mapId: 'fog-paths', players: 2 },
  { mapId: 'dual-lanes', players: 2 },
  { mapId: 'trench-run', players: 2 },
  { mapId: 'standoff', players: 2 },
  { mapId: 'fog-crossing', players: 3 },
  { mapId: 'standoff', players: 3 },
  { mapId: 'standoff', players: 6 },
];

export const FOG_2P_LAYOUTS = FOG_LAYOUTS.filter(l => l.players === 2);
export const FOG_3P_LAYOUTS = FOG_LAYOUTS.filter(l => l.players === 3);

export interface GameTask {
  gameIndex: number;
  mapId: string;
  players: number;
  seed: number;
  blockTag?: string;
  /** 按 config.layouts[N] 的槽位顺序排列的参与者 spec（长度 = players）。 */
  slotSpecs: string[];
  trackLabels?: string[];
  ctxMode: 'arena' | 'runner';
  maxRounds: number;
  saveFailureDetail: boolean;
  traceSeed?: number | null;
  traceDir?: string | null;
}

interface RoundRecord {
  round: number;
  observation: {
    ownUnits: number;
    visibleEnemies: Array<{ type: string; q: number; r: number; hp: number; owner: string }>;
    lastSeen: Array<{ unitId: string; type: string; q: number; r: number; hp: number; seenRound: number }>;
    visibleCellsCount: number;
    hqHp: Record<string, number>;
    cpOwners: Array<string | null>;
    supplies: number;
    committed: string[];
  };
  queuedActions: Array<{ type: string; payload: Record<string, unknown> }>;
  outcomes: unknown[];
  illegal: unknown[];
}

interface SeatRunStats {
  spec: string;
  seat: string;
  slot: string | null;
  decisions: number;
  queued: number;
  illegal: Array<{ round: number; queuePos: number; type: string; code: string; message?: string; payload?: unknown }>;
  repeatRejected: number;
  earlyCommits: number;
  committedEmpty: number;
  actionMix: Record<string, number>;
  outcomes: Record<string, number>;
  timings: number[];
  cpuTimings: number[];
  maxDecideMs: number;
  maxCpuMs: number;
  over80: number;
  over100: number;
  cpuOver100: number;
  diagnostics: Record<string, number>;
  currentActions: Array<{ type: string; payload: Record<string, unknown> }>;
  rounds: RoundRecord[];
}

interface GameResult {
  gameIndex: number;
  blockTag?: string;
  mapId: string;
  players: number;
  seed: number;
  finished: boolean;
  winnerSeat: string | null;
  winnerSlot: string | null;
  winnerSpec: string | null;
  reason: string;
  rounds: number;
  slots: Array<{ slot: string | null; seat: string; spec: string }>;
  turnOrderSlots: Array<string | null>;
  rankings: Array<{ seat: string; slot: string | null; spec: string; rank: number; total: number; status: string }>;
  scoresBySeat: Record<string, { total: number }>;
  seatStats: Record<string, {
    spec: string; slot: string | null; decisions: number; queued: number; illegalCount: number;
    earlyCommits: number; committedEmpty: number; actionMix: Record<string, number>;
    outcomes: Record<string, number>; maxDecideMs: number; maxCpuMs: number; over80: number; over100: number; cpuOver100: number;
  }>;
  timingsBySpec: Record<string, number[]>;
  cpuTimingsBySpec: Record<string, number[]>;
  diagBySpec: Record<string, Record<string, number>>;
  failureDetail?: unknown;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(...parts: Array<string | number>): number {
  let h = 2166136261 >>> 0;
  const text = parts.join('|');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

type Decider = { name: string; decide: (game: any, utils: any, ctx?: any) => Promise<any> | any };

async function loadParticipant(spec: string, cache: Map<string, Decider>): Promise<Decider> {
  if (cache.has(spec)) return cache.get(spec)!;
  let mod: { name?: string; decide?: Function };
  if (spec.startsWith('arch:')) {
    const { getArchetypeOpponent } = await import('./lib/fog-opponents.mjs');
    mod = getArchetypeOpponent(spec.slice(5));
  } else if (spec.startsWith('file:') || spec.endsWith('.mjs')) {
    const p = spec.startsWith('file:') ? spec.slice(5) : spec;
    const full = isAbsolute(p) ? p : resolve(ROOT, p);
    const imported = await import(pathToFileURL(full).href);
    mod = imported.default;
  } else {
    const registry = await import('../algorithms/registry.mjs');
    if (!registry.ALGORITHMS[spec]) throw new Error(`未注册的算法: ${spec}`);
    if (!registry.algorithmSupportsMode(spec, 'fog')) throw new Error(`算法 ${spec} 未声明支持 fog`);
    mod = await registry.loadAlgorithm(spec);
  }
  if (typeof mod?.decide !== 'function') throw new Error(`参与者 ${spec} 缺少 decide()`);
  // 离线消融参数注入由跑批脚本读取环境变量后调用测试钩子，算法模块自身不读 env。
  if (typeof (mod as any).__setTestParams === 'function') {
    const raw = process.env.PENUMBRA_PARAMS_JSON;
    (mod as any).__setTestParams(raw ? JSON.parse(raw) : null);
  }
  const wrapped: Decider = { name: mod.name ?? spec, decide: mod.decide.bind(mod) };
  cache.set(spec, wrapped);
  return wrapped;
}

function enqueue(planning: any, game: any, seat: string, action: { type: string; payload?: Record<string, unknown> }) {
  const p = action.payload ?? {};
  switch (action.type) {
    case 'move': return planning.queueMoveAction(game, seat, p.unitId, p.q, p.r);
    case 'attack': return planning.queueAttackAction(game, seat, p.attackerId, p.q, p.r);
    case 'deploy': return planning.queueDeployAction(game, seat, p.unitType, p.fromId, p.q, p.r);
    case 'heal': return planning.queueHealAction(game, seat, p.supportId, p.q, p.r);
    case 'demolish': return planning.queueDemolishAction(game, seat, p.unitId, p.q, p.r);
    case 'wait': return planning.queueWaitAction(game, seat);
    default: return { ok: false, code: 'unknown_action', message: String(action.type) };
  }
}

async function runOneGame(task: GameTask): Promise<GameResult> {
  const { loadMaps } = await import('../src/config/loader.js');
  loadMaps();
  const { createLobby, addLobbyPlayer, setSeatPlan } = await import('../src/state/store.js');
  const { startGame } = await import('../src/engine/engine.js');
  const { commitAndMaybeResolve } = await import('../src/engine/simultaneous.js');
  const planning = await import('../src/engine/planning.js');
  const { EventBus } = await import('../src/events/bus.js');
  const { sanitizeGameForResponse } = await import('../src/api/auth.js');
  const utils = await import('../algorithms/lib/game-utils.mjs');

  const bus = new EventBus();
  const gameId = `fog-arena-${task.mapId}-${task.players}-${task.gameIndex}-${task.seed}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  const game: any = createLobby(gameId, task.mapId, {
    maxPlayers: task.players, participate: true, playerName: 'Seat0',
  }, 'fog');
  for (let i = 1; i < task.players; i++) {
    if (!addLobbyPlayer(game, `Seat${i}`)) throw new Error(`加人失败 ${task.mapId} ${task.players}p`);
  }
  // setSeatPlan(order): initializeLobbyGame 中 layout[index] 分给 order[index]。
  // baseSeats[i] = player_(i)，故 order = baseSeats 时 layout[i] 上的玩家恰为 baseSeats[i]。
  const baseSeats = Object.keys(game.players).slice(0, task.players);
  setSeatPlan(game, [...baseSeats], 0);
  const started = startGame(game, bus, mulberry32(task.seed));
  if (!started.ok) throw new Error(`开局失败: ${JSON.stringify(started)}`);

  const seats = baseSeats;
  const specBySeat: Record<string, string> = {};
  const deciderBySeat: Record<string, Decider> = {};
  const cache = new Map<string, Decider>();
  for (let i = 0; i < seats.length; i++) {
    const seat = seats[i]!;
    specBySeat[seat] = task.slotSpecs[i]!;
    deciderBySeat[seat] = await loadParticipant(task.slotSpecs[i]!, cache);
  }

  const seatStats: Record<string, SeatRunStats> = {};
  for (const seat of seats) {
    seatStats[seat] = {
      spec: specBySeat[seat]!, seat, slot: game.players[seat].spawnSlotId ?? null,
      decisions: 0, queued: 0, illegal: [], repeatRejected: 0, earlyCommits: 0, committedEmpty: 0,
      actionMix: {}, outcomes: {}, timings: [], cpuTimings: [], maxDecideMs: 0, maxCpuMs: 0, over80: 0, over100: 0, cpuOver100: 0,
      diagnostics: {}, currentActions: [], rounds: [],
    };
  }

  const apLimit: number = game.config.balance?.actionsPerTurn ?? 5;
  const isTraceGame = task.traceSeed != null && task.seed === task.traceSeed;
  if (isTraceGame && task.traceDir) mkdirSync(task.traceDir, { recursive: true });

  let guard = 0;
  const maxPasses = task.maxRounds + 5;
  while (game.phase === 'active' && guard++ < maxPasses) {
    const round: number = game.turn.roundNumber;
    const eventsBefore = game.events.length;
    for (const seat of seats) seatStats[seat]!.currentActions = [];

    const activeOrder: string[] = game.turn.turnOrder.filter((id: string) => game.players[id]?.status === 'active');
    const rot = (round - 1 + task.gameIndex) % Math.max(1, activeOrder.length);
    const planningOrder = [...activeOrder.slice(rot), ...activeOrder.slice(0, rot)];

    // 第一阶段：所有存活座位在计划窗口内秘密排队（此间 plan.committed 恒为空，座位间无先后信息差）。
    for (const seat of planningOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active') continue;
      const st = seatStats[seat]!;
      const algo = deciderBySeat[seat]!;
      const rejected = new Set<string>();
      let rejectedCount = 0;

      for (let iter = 0; iter < 200 && rejectedCount < 20; iter++) {
        if (game.phase !== 'active') break;
        const view: any = sanitizeGameForResponse(game, { kind: 'player', player: seat });
        const diagnostics: Record<string, unknown> = {};
        const ctx: Record<string, unknown> = { owner: seat, diagnostics };
        if (task.ctxMode === 'arena') {
          ctx.decisionSeed = `${task.seed}|${seat}|r${round}`;
          ctx.rng = mulberry32(hashSeed(task.seed, seat, round, 'decision-rng'));
        }

        const t0 = performance.now();
        const c0 = process.threadCpuUsage();
        const action = await algo.decide(view, utils, ctx) as { type: string; payload?: Record<string, unknown> } | null;
        const c1 = process.threadCpuUsage();
        const dt = performance.now() - t0;
        const cpuDt = ((c1.user - c0.user) + (c1.system - c0.system)) / 1000;

        st.decisions++;
        st.timings.push(dt);
        st.cpuTimings.push(cpuDt);
        if (cpuDt > st.maxCpuMs) st.maxCpuMs = cpuDt;
        if (cpuDt > 100) st.cpuOver100++;
        if (dt > st.maxDecideMs) st.maxDecideMs = dt;
        if (dt > 80) st.over80++;
        if (dt > 100) st.over100++;
        for (const [k, v] of Object.entries(diagnostics)) {
          if (typeof v === 'number' && Number.isFinite(v)) st.diagnostics[k] = (st.diagnostics[k] ?? 0) + v;
        }

        if (isTraceGame && task.traceDir) {
          const line = JSON.stringify({
            round, seat, spec: st.spec, dt, decision: action, diagnostics,
            view,
          }) + '\n';
          appendFileSync(join(task.traceDir, `trace-${task.mapId}-${task.players}p-seed${task.seed}-${seat}.jsonl`), line);
        }

        if (!action) {
          if ((game.plan?.queues?.[seat]?.length ?? 0) < apLimit) {
            st.earlyCommits++;
            if ((game.plan?.queues?.[seat]?.length ?? 0) === 0) st.committedEmpty++;
          }
          break;
        }

        const key = JSON.stringify({ type: action.type, payload: action.payload ?? {} });
        if (rejected.has(key)) {
          rejectedCount++;
          st.repeatRejected++;
          continue;
        }

        const result = enqueue(planning, game, seat, action);
        if (!result.ok) {
          st.illegal.push({
            round, queuePos: (game.plan?.queues?.[seat]?.length ?? 0) + 1,
            type: action.type, code: (result as any).code ?? 'unknown', message: (result as any).message, payload: action.payload,
          });
          rejected.add(key);
          rejectedCount++;
          continue;
        }

        st.queued++;
        st.actionMix[action.type] = (st.actionMix[action.type] ?? 0) + 1;
        st.currentActions.push({ type: action.type, payload: { ...(action.payload ?? {}) } });
      }
    }

    // 第二阶段：统一提交（最后一位提交触发引擎同时结算）。
    for (const seat of planningOrder) {
      if (game.phase !== 'active') break;
      if (game.players[seat]?.status !== 'active' || game.plan?.committed?.includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, bus, seat);
      if (!committed.ok) {
        seatStats[seat]!.illegal.push({ round, queuePos: -1, type: 'commit', code: (committed as any).code ?? 'commit_failed' });
      }
    }

    // 本轮 trace（失败案例复盘用）
    const roundEvents = game.events.slice(eventsBefore);
    const resolved = roundEvents.find((e: any) => e.type === 'round_resolved' && e.payload?.roundNumber === round) as any;
    for (const seat of seats) {
      const st = seatStats[seat]!;
      const outcomes = resolved?.payload?.results?.[seat] ?? [];
      for (const o of outcomes) {
        const k = o.status === 'executed' ? 'executed' : `${o.status}:${o.reason ?? ''}`;
        st.outcomes[k] = (st.outcomes[k] ?? 0) + 1;
      }
      if (task.saveFailureDetail || isTraceGame) {
        const view: any = sanitizeGameForResponse(game, { kind: 'player', player: seat });
        st.rounds.push({
          round,
          observation: {
            ownUnits: view.units.filter((u: any) => u.owner === seat).length,
            visibleEnemies: view.units.filter((u: any) => u.owner !== seat).map((u: any) => ({ type: u.type, q: u.q, r: u.r, hp: u.hp, owner: u.owner })),
            lastSeen: (view.fog?.lastSeen ?? []).map((s: any) => ({ unitId: s.unitId, type: s.type, q: s.q, r: s.r, hp: s.hp, seenRound: s.seenRound })),
            visibleCellsCount: (view.fog?.visibleCells ?? []).length,
            hqHp: Object.fromEntries(Object.entries(view.headquarters ?? {}).map(([k, h]: [string, any]) => [k, h.hp])),
            cpOwners: (view.controlPoints ?? []).map((p: any) => p.owner),
            supplies: view.resources?.[seat]?.supplies ?? 0,
            committed: [...(view.plan?.committed ?? [])],
          },
          queuedActions: st.currentActions,
          outcomes,
          illegal: st.illegal.filter(x => x.round === round),
        });
      }
    }
  }

  const finished = game.phase === 'game_over';
  const reason = finished ? (game.result?.reason ?? 'unknown') : 'unfinished';
  const scores = game.result?.scores ?? {};
  const rankingsRaw = game.result?.rankings ?? [];
  const rankings = rankingsRaw.length
    ? rankingsRaw.map((r: any) => ({
        seat: r.playerId, slot: game.players[r.playerId]?.spawnSlotId ?? null,
        spec: specBySeat[r.playerId]!, rank: r.rank, total: r.score?.total ?? 0, status: r.status,
      }))
    : Object.keys(game.players)
        .filter(id => game.players[id]?.status === 'active')
        .sort((a, b) => (scores[b]?.total ?? 0) - (scores[a]?.total ?? 0))
        .map((id, idx) => ({
          seat: id, slot: game.players[id]?.spawnSlotId ?? null, spec: specBySeat[id]!,
          rank: idx + 1, total: scores[id]?.total ?? 0, status: game.players[id]?.status ?? 'eliminated',
        }));

  const outSeatStats: GameResult['seatStats'] = {};
  const timingsBySpec: Record<string, number[]> = {};
  const cpuTimingsBySpec: Record<string, number[]> = {};
  const diagBySpec: Record<string, Record<string, number>> = {};
  for (const seat of seats) {
    const st = seatStats[seat]!;
    outSeatStats[seat] = {
      spec: st.spec, slot: st.slot, decisions: st.decisions, queued: st.queued,
      illegalCount: st.illegal.length, earlyCommits: st.earlyCommits, committedEmpty: st.committedEmpty,
      actionMix: st.actionMix, outcomes: st.outcomes, maxDecideMs: st.maxDecideMs, maxCpuMs: Number(st.maxCpuMs.toFixed(3)),
      over80: st.over80, over100: st.over100, cpuOver100: st.cpuOver100,
    };
    (timingsBySpec[st.spec] ??= []).push(...st.timings);
    (cpuTimingsBySpec[st.spec] ??= []).push(...st.cpuTimings);
    const d = (diagBySpec[st.spec] ??= {});
    for (const [k, v] of Object.entries(st.diagnostics)) d[k] = (d[k] ?? 0) + v;
  }

  let failureDetail: unknown;
  const trackLabels = task.trackLabels;
  const trackedSeats = seats.filter(s => !trackLabels || trackLabels.includes(specBySeat[s]!));
  const hasIllegal = Object.values(seatStats).some(s => s.illegal.length > 0);
  const anyOver100 = Object.values(seatStats).some(s => s.over100 > 0);
  const trackedWon = trackedSeats.length > 0 && trackedSeats.includes(game.winner);
  if (task.saveFailureDetail && (!finished || hasIllegal || anyOver100 || (trackedSeats.length > 0 && !trackedWon))) {
    failureDetail = {
      gameIndex: task.gameIndex, seed: task.seed, mapId: task.mapId, players: task.players,
      slotSpecs: task.slotSpecs,
      slots: seats.map(s => ({ seat: s, slot: game.players[s].spawnSlotId, spec: specBySeat[s] })),
      config: game.config, finished, reason, winner: game.winner, rounds: game.turn.roundNumber,
      scores: Object.fromEntries(seats.map(s => [s, scores[s]?.total ?? null])),
      seatStats: Object.fromEntries(seats.map(s => {
        const st = seatStats[s]!;
        return [s, {
          spec: st.spec, slot: st.slot, illegal: st.illegal, earlyCommits: st.earlyCommits,
          actionMix: st.actionMix, outcomes: st.outcomes, maxDecideMs: st.maxDecideMs,
          over80: st.over80, over100: st.over100, rounds: st.rounds,
        }];
      })),
    };
  }

  return {
    gameIndex: task.gameIndex,
    mapId: task.mapId,
    players: task.players,
    seed: task.seed,
    blockTag: task.blockTag,
    finished, winnerSeat: game.winner ?? null,
    winnerSlot: game.winner ? (game.players[game.winner]?.spawnSlotId ?? null) : null,
    winnerSpec: game.winner ? (specBySeat[game.winner] ?? null) : null,
    reason, rounds: game.turn.roundNumber,
    slots: seats.map(s => ({ slot: game.players[s]?.spawnSlotId ?? null, seat: s, spec: specBySeat[s]! })),
    turnOrderSlots: (game.turn.turnOrder ?? []).map((id: string) => game.players[id]?.spawnSlotId ?? null),
    rankings, scoresBySeat: Object.fromEntries(seats.map(s => [s, { total: scores[s]?.total ?? 0 }])),
    seatStats: outSeatStats, timingsBySpec, cpuTimingsBySpec, diagBySpec, failureDetail,
  };
}

// ---------------------------------------------------------------- 统计工具（导出供测试复用）

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export function wilson95(wins: number, n: number, z = 1.959963984540054): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 0 };
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

export function timingSummary(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    count: s.length,
    mean: s.length ? Number((sum / s.length).toFixed(3)) : 0,
    p50: Number(percentile(s, 50).toFixed(3)),
    p90: Number(percentile(s, 90).toFixed(3)),
    p95: Number(percentile(s, 95).toFixed(3)),
    p99: Number(percentile(s, 99).toFixed(3)),
    max: Number((s.at(-1) ?? 0).toFixed(3)),
    over80: s.filter(x => x > 80).length,
    over100: s.filter(x => x > 100).length,
  };
}

// ---------------------------------------------------------------- 主进程调度与聚合

interface CliOptions {
  mode: 'duel' | 'melee' | 'suite';
  a: string;
  b: string;
  lineup: string[];
  pool: string[];
  poolUnique: boolean;
  map: string | null;
  players: number | null;
  suite: string;
  opponents: string[];
  games: number;
  gamesPerPair: number;
  seedBase: number;
  jobs: number;
  ctxMode: 'arena' | 'runner';
  maxRounds: number;
  out: string | null;
  gamesOut: string | null;
  failureDir: string | null;
  maxFailures: number;
  saveFailureDetail: boolean;
  quiet: boolean;
  traceSeed: number | null;
  traceDir: string | null;
}

function parseCli(argv: string[]): CliOptions {
  const opts: CliOptions = {
    mode: 'duel', a: 'fog-scout', b: 'fog-scout', lineup: [], pool: [], poolUnique: true,
    map: null, players: null, suite: 'all', opponents: ['fog-scout', 'random-fog'],
    games: 20, gamesPerPair: 50, seedBase: 100000, jobs: Math.max(1, Math.min(10, os.cpus().length - 2)),
    ctxMode: 'arena', maxRounds: 60, out: null, gamesOut: null, failureDir: null,
    maxFailures: 60, saveFailureDetail: false, quiet: false, traceSeed: null, traceDir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const next = () => argv[++i]!;
    if (k === '--mode') opts.mode = next() as CliOptions['mode'];
    else if (k === '--a') opts.a = next();
    else if (k === '--b') opts.b = next();
    else if (k === '--lineup') { opts.lineup = next().split(',').map(s => s.trim()).filter(Boolean); opts.mode = 'melee'; }
    else if (k === '--pool') opts.pool = next().split(',').map(s => s.trim()).filter(Boolean);
    else if (k === '--pool-repeat') opts.poolUnique = false;
    else if (k === '--map') opts.map = next();
    else if (k === '--players') opts.players = Number(next());
    else if (k === '--suite') { opts.suite = next(); opts.mode = 'suite'; }
    else if (k === '--opponents') opts.opponents = next().split(',').map(s => s.trim()).filter(Boolean);
    else if (k === '--games') opts.games = Number(next());
    else if (k === '--games-per-pair') opts.gamesPerPair = Number(next());
    else if (k === '--seed-base') opts.seedBase = Number(next());
    else if (k === '--jobs') opts.jobs = Number(next());
    else if (k === '--ctx') opts.ctxMode = next() as 'arena' | 'runner';
    else if (k === '--max-rounds') opts.maxRounds = Number(next());
    else if (k === '--out') opts.out = next();
    else if (k === '--games-out') opts.gamesOut = next();
    else if (k === '--failure-dir') { opts.failureDir = next(); opts.saveFailureDetail = true; }
    else if (k === '--max-failures') opts.maxFailures = Number(next());
    else if (k === '--save-failures') opts.saveFailureDetail = true;
    else if (k === '--quiet') opts.quiet = true;
    else if (k === '--trace-seed') opts.traceSeed = Number(next());
    else if (k === '--trace-dir') opts.traceDir = next();
    else throw new Error(`未知参数: ${k}`);
  }
  return opts;
}

export function buildTasks(opts: CliOptions): GameTask[] {
  const tasks: GameTask[] = [];
  let gameIndex = 1;

  const pushTask = (mapId: string, players: number, slotSpecs: string[], seedTag: string, ordinal: number) => {
    const seed = (opts.seedBase + (hashSeed(seedTag, mapId, players, ordinal) % 1000000000)) >>> 0;
    tasks.push({
      gameIndex: gameIndex++,
      mapId, players, seed,
      blockTag: `${mapId}|${players}p|${seedTag}`,
      slotSpecs: [...slotSpecs],
      trackLabels: [opts.a],
      ctxMode: opts.ctxMode, maxRounds: opts.maxRounds,
      saveFailureDetail: opts.saveFailureDetail,
      traceSeed: opts.traceSeed, traceDir: opts.traceDir,
    });
  };

  const addBalancedBlock = (mapId: string, players: number, slotSpecs: string[], count: number, seedTag: string) => {
    // 循环旋转阵容在 layout 槽位中的位置，保证每个参与者均匀坐每个出生槽
    for (let i = 0; i < count; i++) {
      const shift = i % players;
      const rotated = slotSpecs.map((_, s) => slotSpecs[(s + shift) % players]!);
      pushTask(mapId, players, rotated, seedTag, i);
    }
  };

  if (opts.mode === 'duel' || opts.mode === 'melee') {
    let layouts: Array<{ mapId: string; players: number }>;
    if (opts.map) layouts = [{ mapId: opts.map, players: opts.players ?? (opts.map === 'fog-crossing' ? 3 : 2) }];
    else if (opts.players) {
      layouts = FOG_LAYOUTS.filter(l => l.players === opts.players);
      if (!layouts.length) throw new Error(`没有 ${opts.players} 人 fog 地图`);
    } else layouts = FOG_LAYOUTS;

    for (const { mapId, players } of layouts) {
      if (opts.lineup.length === players) {
        addBalancedBlock(mapId, players, opts.lineup, opts.games, `lineup:${opts.lineup.join(',')}`);
      } else if (players === 2) {
        const pool = opts.pool.length ? opts.pool : [opts.b];
        for (const opp of pool) addBalancedBlock(mapId, 2, [opts.a, opp], opts.games, `duel:${opts.a}:${opp}`);
      } else {
        const pool = opts.pool.length ? opts.pool : [opts.b];
        const rng = mulberry32(hashSeed(opts.seedBase, mapId, players, 'melee-pool'));
        for (let g = 0; g < opts.games; g++) {
          const others: string[] = [];
          if (opts.poolUnique) {
            const shuffled = [...pool];
            for (let j = shuffled.length - 1; j > 0; j--) {
              const k = Math.floor(rng() * (j + 1));
              [shuffled[j], shuffled[k]] = [shuffled[k]!, shuffled[j]!];
            }
            for (let j = 0; j < players - 1; j++) others.push(shuffled[j % shuffled.length]!);
          } else {
            for (let j = 0; j < players - 1; j++) others.push(pool[Math.floor(rng() * pool.length)]!);
          }
          // A 的槽位也轮转，避免 A 固定坐 layout[0]
          const slotSpecs = [opts.a, ...others];
          const shift = g % players;
          const rotated = slotSpecs.map((_, s) => slotSpecs[(s + shift) % players]!);
          pushTask(mapId, players, rotated, `melee-pool-${g}`, g);
        }
      }
    }
  } else {
    let layouts: Array<{ mapId: string; players: number }>;
    if (opts.map) layouts = [{ mapId: opts.map, players: opts.players ?? (opts.map === 'fog-crossing' ? 3 : 2) }];
    else if (opts.suite === '2p') layouts = FOG_2P_LAYOUTS;
    else if (opts.suite === '3p') layouts = FOG_3P_LAYOUTS;
    else if (opts.suite === '6p') layouts = [{ mapId: 'standoff', players: 6 }];
    else layouts = FOG_LAYOUTS;

    for (const { mapId, players } of layouts) {
      if (opts.lineup.length === players) {
        addBalancedBlock(mapId, players, opts.lineup, opts.gamesPerPair, `suite-lineup:${opts.lineup.join(',')}`);
        continue;
      }
      for (const opp of opts.opponents) {
        if (opp.startsWith('lineup:')) {
          const l = opp.slice(7).split(',');
          if (l.length === players) addBalancedBlock(mapId, players, l, opts.gamesPerPair, `suite-lineup:${l.join(',')}`);
          continue;
        }
        const specs = [opts.a, ...Array.from({ length: players - 1 }, () => opp)];
        addBalancedBlock(mapId, players, specs, opts.gamesPerPair, `suite:${opts.a}:${opp}`);
      }
    }
  }
  return tasks;
}

interface Bucket {
  games: number;
  finished: number;
  unfinished: number;
  draws: number;
  illegal: number;
  over80: number;
  over100: number;
  reasons: Record<string, number>;
  winsBySpec: Record<string, number>;
  placements: Record<string, { sum: number; games: number; scoreSum: number }>;
  timingsBySpec: Record<string, number[]>;
  cpuTimingsBySpec: Record<string, number[]>;
  diagBySpec: Record<string, Record<string, number>>;
  illegalDetails: string[];
}

function emptyBucket(): Bucket {
  return {
    games: 0, finished: 0, unfinished: 0, draws: 0, illegal: 0, over80: 0, over100: 0,
    reasons: {}, winsBySpec: {}, placements: {}, timingsBySpec: {}, cpuTimingsBySpec: {}, diagBySpec: {}, illegalDetails: [],
  };
}

function addToBucket(b: Bucket, r: GameResult) {
  b.games++;
  if (r.finished) b.finished++;
  else b.unfinished++;
  b.reasons[r.reason] = (b.reasons[r.reason] ?? 0) + 1;
  if (r.winnerSpec) b.winsBySpec[r.winnerSpec] = (b.winsBySpec[r.winnerSpec] ?? 0) + 1;
  else b.draws++;

  const n = r.players;
  const ranksBySeat = new Map(r.rankings.map(x => [x.seat, x]));
  for (const s of r.slots) {
    const rk = ranksBySeat.get(s.seat);
    const rank = rk?.rank ?? n;
    const p = (b.placements[s.spec] ??= { sum: 0, games: 0, scoreSum: 0 });
    p.sum += 1 - (rank - 1) / Math.max(1, n - 1);
    p.games++;
    p.scoreSum += r.scoresBySeat[s.seat]?.total ?? 0;
  }

  for (const st of Object.values(r.seatStats)) {
    b.illegal += st.illegalCount;
    b.over80 += st.over80;
    b.over100 += st.over100;
  }
  for (const [spec, arr] of Object.entries(r.timingsBySpec)) (b.timingsBySpec[spec] ??= []).push(...arr);
  for (const [spec, arr] of Object.entries(r.cpuTimingsBySpec ?? {})) (b.cpuTimingsBySpec[spec] ??= []).push(...arr);
  for (const [spec, d] of Object.entries(r.diagBySpec)) {
    const target = (b.diagBySpec[spec] ??= {});
    for (const [k, v] of Object.entries(d)) target[k] = (target[k] ?? 0) + v;
  }
}

function summarizeBucket(b: Bucket) {
  const bySpec: Record<string, unknown> = {};
  for (const [spec, p] of Object.entries(b.placements)) {
    const wins = b.winsBySpec[spec] ?? 0;
    const ci = wilson95(wins, p.games);
    bySpec[spec] = {
      appearances: p.games,
      wins,
      winRate: Number((wins / Math.max(1, p.games)).toFixed(4)),
      winRateCI95: { low: Number(ci.low.toFixed(4)), high: Number(ci.high.toFixed(4)) },
      meanPlacementScore: Number((p.sum / Math.max(1, p.games)).toFixed(4)),
      meanFinalScore: Number((p.scoreSum / Math.max(1, p.games)).toFixed(1)),
      timing: timingSummary(b.timingsBySpec[spec] ?? []),
      cpuTiming: timingSummary(b.cpuTimingsBySpec[spec] ?? []),
      diag: b.diagBySpec[spec] ?? {},
    };
  }
  return {
    games: b.games, finished: b.finished, unfinished: b.unfinished, draws: b.draws,
    illegal: b.illegal, over80: b.over80, over100: b.over100, reasons: b.reasons, bySpec,
  };
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  const tasks = buildTasks(opts);
  if (!tasks.length) throw new Error('任务为空');

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const startedAt = Date.now();

  const bucketAll = emptyBucket();
  const byMapPlayers = new Map<string, Bucket>();
  const byMapSpecSlot = new Map<string, { mapId: string; players: number; slot: string | null; spec: string; games: number; wins: number; draws: number; rankSum: number; scoreSum: number }>();
  const addSlotCell = (r: GameResult) => {
    for (const s of r.slots) {
      const key = `${r.mapId} (${r.players}p)|${s.slot}|${s.spec}`;
      let c = byMapSpecSlot.get(key);
      if (!c) { c = { mapId: r.mapId, players: r.players, slot: s.slot, spec: s.spec, games: 0, wins: 0, draws: 0, rankSum: 0, scoreSum: 0 }; byMapSpecSlot.set(key, c); }
      c.games++;
      if (r.winnerSlot === s.slot) c.wins++;
      else if (!r.winnerSlot) c.draws++;
      const rk = r.rankings.find(x => x.seat === s.seat);
      c.rankSum += rk?.rank ?? r.players;
      c.scoreSum += r.scoresBySeat?.[s.seat]?.total ?? rk?.total ?? 0;
    }
  };
  const slotSummaryObject = () => {
    const out: Record<string, unknown> = {};
    for (const [k, c] of byMapSpecSlot.entries()) {
      const ci = wilson95(c.wins, c.games);
      out[k] = {
        mapId: c.mapId, players: c.players, slot: c.slot, spec: c.spec,
        games: c.games, wins: c.wins, draws: c.draws,
        winRate: Number((c.wins / Math.max(1, c.games)).toFixed(4)),
        winRateCI95: { low: Number(ci.low.toFixed(4)), high: Number(ci.high.toFixed(4)) },
        meanRank: Number((c.rankSum / Math.max(1, c.games)).toFixed(3)),
        meanFinalScore: Number((c.scoreSum / Math.max(1, c.games)).toFixed(1)),
      };
    }
    return out;
  };
  const byPlayerCount = new Map<number, Bucket>();
  const byBlock = new Map<string, Bucket>();
  const failures: unknown[] = [];
  const gameRows: string[] = [];
  let gameRowsHeaderWritten = false;

  const total = tasks.length;
  let completed = 0;
  let savedFailures = 0;
  let nextTask = 0;

  const flushGames = () => {
    if (!opts.gamesOut || !gameRows.length) return;
    const full = isAbsolute(opts.gamesOut) ? opts.gamesOut : resolve(ROOT, opts.gamesOut);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, gameRows.join(''), { flag: gameRowsHeaderWritten ? 'a' : 'w' });
    gameRowsHeaderWritten = true;
    gameRows.length = 0;
  };

  const handleResult = (r: GameResult) => {
    completed++;
    addToBucket(bucketAll, r);
    const mpKey = `${r.mapId} (${r.players}p)`;
    addToBucket(byMapPlayers.get(mpKey) ?? byMapPlayers.set(mpKey, emptyBucket()).get(mpKey)!, r);
    const pcB = byPlayerCount.get(r.players) ?? byPlayerCount.set(r.players, emptyBucket()).get(r.players)!;
    addToBucket(pcB, r);
    if (r.blockTag) addToBucket(byBlock.get(r.blockTag) ?? byBlock.set(r.blockTag, emptyBucket()).get(r.blockTag)!, r);
    addSlotCell(r);
    if (opts.gamesOut) {
      gameRows.push(JSON.stringify({
        gameIndex: r.gameIndex, mapId: r.mapId, players: r.players, seed: r.seed,
        finished: r.finished, winnerSlot: r.winnerSlot, winnerSpec: r.winnerSpec, reason: r.reason, rounds: r.rounds,
        slots: r.slots, rankings: r.rankings.map(x => ({ slot: x.slot, spec: x.spec, rank: x.rank, total: x.total, status: x.status })),
        seatStats: r.seatStats,
      }) + '\n');
      if (gameRows.length >= 50) flushGames();
    }
    if (r.failureDetail && savedFailures < opts.maxFailures) {
      savedFailures++;
      failures.push(r.failureDetail);
      if (opts.failureDir) {
        mkdirSync(opts.failureDir, { recursive: true });
        writeFileSync(
          join(opts.failureDir, `loss-${r.mapId}-${r.players}p-seed${r.seed}-idx${r.gameIndex}.json`),
          JSON.stringify(r.failureDetail, null, 2),
        );
      }
    }
    if (!opts.quiet && (completed % Math.max(1, Math.floor(total / 40)) === 0 || completed === total)) {
      const elapsed = (Date.now() - startedAt) / 1000;
      process.stdout.write(`\r[fog-arena] 进度 ${completed}/${total} (${elapsed.toFixed(1)}s, 非法=${bucketAll.illegal}, >100ms=${bucketAll.over100})   `);
      if (completed === total) process.stdout.write('\n');
    }
  };

  const jobs = Math.min(Math.max(1, opts.jobs), total);
  if (jobs <= 1) {
    for (const t of tasks) handleResult(await runOneGame({ ...t, saveFailureDetail: savedFailures < opts.maxFailures }));
  } else {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let finishedWorkers = 0;
      let settled = false;
      for (let w = 0; w < jobs; w++) {
        const worker = new Worker(fileURLToPath(import.meta.url), {
          workerData: { isFogArenaWorker: true },
        });
        worker.on('message', (msg: { type: string; result?: GameResult; error?: string }) => {
          if (settled) return;
          if (msg.type === 'next') {
            const t = tasks[nextTask++];
            if (t) worker.postMessage({ type: 'run', task: { ...t, saveFailureDetail: savedFailures < opts.maxFailures } });
            else worker.postMessage({ type: 'stop' });
          } else if (msg.type === 'result' && msg.result) {
            handleResult(msg.result);
          }
        });
        worker.on('error', err => { if (!settled) { settled = true; rejectPromise(err); } });
        worker.on('exit', code => {
          if (settled) return;
          if (code !== 0) { settled = true; rejectPromise(new Error(`worker 退出码 ${code}`)); }
          else {
            finishedWorkers++;
            if (finishedWorkers === jobs) { settled = true; resolvePromise(); }
          }
        });
      }
    });
  }

  flushGames();

  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      cpu: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
      platform: `${process.platform} ${process.arch}`,
      packageVersion: pkg.version,
    },
    config: {
      mode: opts.mode, a: opts.a, b: opts.b, lineup: opts.lineup, opponents: opts.opponents,
      map: opts.map, players: opts.players, suite: opts.suite,
      games: opts.games, gamesPerPair: opts.gamesPerPair, seedBase: opts.seedBase,
      jobs: opts.jobs, ctxMode: opts.ctxMode, maxRounds: opts.maxRounds,
    },
    totalTasks: total,
    elapsedSec: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    summary: summarizeBucket(bucketAll),
    byPlayerCount: Object.fromEntries([...byPlayerCount.entries()].sort((a, b) => a[0] - b[0]).map(([k, b]) => [`${k}p`, summarizeBucket(b)])),
    byMapAndPlayers: Object.fromEntries([...byMapPlayers.entries()].map(([k, b]) => [k, summarizeBucket(b)])),
    byBlock: Object.fromEntries([...byBlock.entries()].map(([k, b]) => [k, summarizeBucket(b)])),
    byMapSlotAndSpec: slotSummaryObject(),
    savedFailureCount: savedFailures,
    failures: opts.failureDir ? undefined : failures,
  };

  if (opts.out) {
    const full = isAbsolute(opts.out) ? opts.out : resolve(ROOT, opts.out);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, JSON.stringify(report, null, 2), 'utf8');
    console.log(`[fog-arena] 报告已写入 ${full}`);
  }

  for (const [tag, b] of byBlock.entries()) {
    const s = summarizeBucket(b) as any;
    const aRow = s.bySpec[opts.a];
    const others = Object.entries(s.bySpec)
      .filter(([sp]) => sp !== opts.a)
      .map(([sp, m]: [string, any]) => `${sp}:${m.wins}胜(${m.meanFinalScore}分)`)
      .join(' ');
    const t = aRow?.timing ?? { p50: 0, p95: 0, max: 0 };
    console.log(`[块] ${tag} | 局=${b.games} 非完赛=${b.unfinished} 非法=${b.illegal} 平=${s.draws} | ${opts.a} 胜=${aRow?.wins ?? 0}/${aRow?.appearances ?? 0} (${((aRow?.winRate ?? 0) * 100).toFixed(1)}%, 均分=${aRow?.meanFinalScore ?? 0}) | ${others} | ${opts.a} 耗时 p50=${t.p50} p95=${t.p95} max=${t.max} >100=${t.over100} cpuMax=${aRow?.cpuTiming?.max ?? 0} cpu>100=${aRow?.cpuTiming?.over100 ?? 0} nodes=${aRow?.diag?.nodes ?? 0} err=${aRow?.diag?.errors ?? 0} fb=${aRow?.diag?.fallbacks ?? 0}`);
  }
  console.log(JSON.stringify({
    games: report.summary.games, finished: report.summary.finished, illegal: report.summary.illegal,
    over100: report.summary.over100, elapsedSec: report.elapsedSec,
    byPlayerCount: Object.fromEntries(Object.entries(report.byPlayerCount).map(([k, v]: [string, any]) => [k, {
      games: v.games, illegal: v.illegal,
      bySpec: Object.fromEntries(Object.entries(v.bySpec).map(([s, m]: [string, any]) => [s, {
        wins: m.wins, app: m.appearances, winRate: m.winRate, ci: m.winRateCI95, place: m.meanPlacementScore,
        p50: m.timing.p50, p95: m.timing.p95, max: m.timing.max,
      }])),
    }])),
  }, null, 2));
}

// ---------------------------------------------------------------- Worker 入口

if (!isMainThread && workerData?.isFogArenaWorker) {
  parentPort!.on('message', async (msg: { type: string; task?: GameTask }) => {
    if (msg.type === 'stop') {
      process.exit(0);
    }
    if (msg.type === 'run' && msg.task) {
      try {
        const result = await runOneGame(msg.task);
        parentPort!.postMessage({ type: 'result', result });
        parentPort!.postMessage({ type: 'next' });
      } catch (err) {
        console.error('[fog-arena worker error]', err);
        process.exit(1);
      }
    }
  });
  parentPort!.postMessage({ type: 'next' });
} else if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
