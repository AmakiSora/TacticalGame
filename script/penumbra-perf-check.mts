// 半影算法（penumbra）独立串行性能压测脚本：
// 在无并行测试 worker 竞争的条件下，逐次调用测量 performance.now() 墙钟与 process.threadCpuUsage() 线程 CPU，
// 硬断言「每次 decide 墙钟 ≤100ms 且线程 CPU ≤100ms」，并输出完整分位数、节点、模拟、截断与缓存命中率。
//
// 运行：node --import tsx script/penumbra-perf-check.mts [输出JSON路径]
// 注意：运行本脚本时不要同时在同机跑重负载批处理，否则 OS 调度等待会抬高墙钟（CPU 时间不受抢占影响）。

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMaps } from '../src/config/loader.js';
import { createLobby, addLobbyPlayer, setSeatPlan } from '../src/state/store.js';
import { startGame } from '../src/engine/engine.js';
import { commitAndMaybeResolve } from '../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDemolishAction, queueDeployAction, queueHealAction, queueMoveAction, queueWaitAction,
} from '../src/engine/planning.js';
import { sanitizeGameForResponse } from '../src/api/auth.js';
import { EventBus } from '../src/events/bus.js';
// @ts-expect-error ESM .mjs
import penumbra from '../algorithms/builtin/penumbra.mjs';
// @ts-expect-error ESM .mjs
import * as utils from '../algorithms/lib/game-utils.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const outArg = process.argv[2] ?? 'temp/perf-check-standalone.json';
const outPath = isAbsolute(outArg) ? outArg : resolve(ROOT, outArg);

loadMaps();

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

function makeGame(id: string, mapId: string, players: number, seed: number, firstSeat = 0) {
  const game: any = createLobby(id, mapId, { maxPlayers: players, participate: true } as never, 'fog');
  for (let i = 1; i < players; i++) addLobbyPlayer(game, `P${i}`);
  setSeatPlan(game, Object.keys(game.players), firstSeat);
  const r = startGame(game, new EventBus(), mulberry32(seed));
  if (!r.ok) throw new Error('startGame failed');
  return game;
}

function enqueue(game: any, owner: string, a: any) {
  const p = a.payload ?? {};
  switch (a.type) {
    case 'move': return queueMoveAction(game, owner, p.unitId, p.q, p.r);
    case 'attack': return queueAttackAction(game, owner, p.attackerId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner, p.unitType, p.fromId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner, p.supportId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner);
    default: return { ok: false, code: 'bad_type' };
  }
}

interface Row { wall: number; cpu: number; fresh: boolean; hit: boolean; truncated: boolean; nodes: number; sims: number; errors: number; fallbacks: number; illegal: number }

const allRows: Row[] = [];
const byScenario = new Map<string, Row[]>();

function record(scenario: string, game: any, owner: string, ctxExtra: any = {}) {
  const view: any = sanitizeGameForResponse(game, { kind: 'player', player: owner });
  const diagnostics: any = {};
  const ctx = { owner, diagnostics, ...ctxExtra };
  const u0 = process.threadCpuUsage();
  const w0 = performance.now();
  const a = penumbra.decide(view, utils, ctx);
  const w1 = performance.now();
  const u1 = process.threadCpuUsage();
  const wall = w1 - w0;
  const cpu = ((u1.user - u0.user) + (u1.system - u0.system)) / 1000;

  let illegal = 0;
  const qlen = game.plan.queues[owner]?.length ?? 0;
  const ap = game.config.balance.actionsPerTurn;
  if (a) {
    const res = enqueue(game, owner, a);
    if (!res.ok) illegal++;
  } else if (qlen < ap && !game.plan.committed.includes(owner) && game.phase === 'active') {
    // 返回 null 即提交（由上层 commit）合法；本压测不强制每步必出动作
  }
  const row: Row = {
    wall, cpu, fresh: !diagnostics.cacheHit && diagnostics.planMs !== undefined, hit: Boolean(diagnostics.cacheHit),
    truncated: Boolean(diagnostics.truncated), nodes: diagnostics.nodes ?? 0, sims: diagnostics.simulations ?? 0,
    errors: diagnostics.errors ?? 0, fallbacks: diagnostics.fallbacks ?? 0, illegal,
  };
  allRows.push(row);
  const arr = byScenario.get(scenario) ?? [];
  arr.push(row); byScenario.set(scenario, arr);
  return row;
}

function summarize(rows: Row[]) {
  const w = rows.map(r => r.wall).sort((a, b) => a - b);
  const c = rows.map(r => r.cpu).sort((a, b) => a - b);
  const q = (arr: number[], p: number) => Number((arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] ?? 0).toFixed(3));
  const fresh = rows.filter(r => r.fresh);
  const hits = rows.filter(r => r.hit).length;
  const sum = (f: (r: Row) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    calls: rows.length, freshSolves: fresh.length,
    cacheHitRate: rows.length ? Number((hits / rows.length).toFixed(4)) : 0,
    wallMs: { mean: Number((sum(r => r.wall) / Math.max(1, rows.length)).toFixed(3)), p50: q(w, 0.5), p90: q(w, 0.9), p95: q(w, 0.95), p99: q(w, 0.99), max: Number((w.at(-1) ?? 0).toFixed(3)) },
    cpuMs: { mean: Number((sum(r => r.cpu) / Math.max(1, rows.length)).toFixed(3)), p50: q(c, 0.5), p90: q(c, 0.9), p95: q(c, 0.95), p99: q(c, 0.99), max: Number((c.at(-1) ?? 0).toFixed(3)) },
    wallOver100: rows.filter(r => r.wall > 100).length, cpuOver100: rows.filter(r => r.cpu > 100).length,
    truncatedFresh: fresh.filter(r => r.truncated).length,
    errors: sum(r => r.errors), fallbacks: sum(r => r.fallbacks), illegal: sum(r => r.illegal),
    avgNodesPerFresh: fresh.length ? Number((fresh.reduce((s, r) => s + r.nodes, 0) / fresh.length).toFixed(1)) : 0,
    avgSimulationsPerFresh: fresh.length ? Number((fresh.reduce((s, r) => s + r.sims, 0) / fresh.length).toFixed(1)) : 0,
  };
}

const LAYOUTS = [
  { mapId: 'fog-harbor', pc: 2 }, { mapId: 'fog-paths', pc: 2 }, { mapId: 'dual-lanes', pc: 2 },
  { mapId: 'trench-run', pc: 2 }, { mapId: 'standoff', pc: 2 }, { mapId: 'fog-crossing', pc: 3 },
  { mapId: 'standoff', pc: 3 }, { mapId: 'standoff', pc: 6 },
];

const tStart = Date.now();

// A) 真实整局自然推进压测：覆盖全部 8 种布局（penumbra 对 penumbra 双座位，串行无抢占），测常规+中后期单位密集决策
for (let li = 0; li < LAYOUTS.length; li++) {
  const { mapId, pc } = LAYOUTS[li];
  for (let gi = 0; gi < 4; gi++) {
    const g = makeGame(`perfchk-${mapId}-${gi}`, mapId, pc, 130000 + li * 100 + gi, gi % pc);
    const seats = Object.keys(g.players).slice(0, 2);
    const maxR = Math.min(g.config.balance?.maxTurns ?? 20, 22);
    while (g.phase === 'active' && g.turn.roundNumber <= maxR) {
      for (const s of seats) {
        if (g.players[s].status !== 'active') continue;
        const extra = gi % 2 === 0 ? {} : { decisionSeed: `${s}|${g.turn.roundNumber}`, rng: mulberry32(g.turn.roundNumber * 31 + li) };
        let guard = 0;
        while (guard++ < 12) {
          const before = g.plan.queues[s]?.length ?? 0;
          if (before >= g.config.balance.actionsPerTurn) break;
          record('A-real-game-all-layouts', g, s, extra);
          const after = g.plan.queues[s]?.length ?? 0;
          if (after <= before) break; // decide 返回 null 提前提交时安全结束本轮计划循环
        }
      }
      for (const s of Object.keys(g.players)) {
        if (g.players[s].status === 'active' && !g.plan.committed.includes(s)) commitAndMaybeResolve(g, new EventBus(), s);
      }
    }
  }
}

// B) 极端合成压力：最大 3 人图 30+ 单位 + 多重信念残影/幽灵 + HQ 受袭 + 队列前缀 0..AP-1 高分支（纯新求解清缓存）
for (let rep = 0; rep < 24; rep++) {
  const g = makeGame(`perfchk-stress-${rep}`, 'fog-crossing', 3, 135000 + rep, rep % 3);
  const owner = Object.keys(g.players)[rep % 3]!;
  const h = g.headquarters[owner];
  h.hp = 80; // HQ 受袭后残血 → 高警戒信念分支
  g.resources[owner].supplies = 500;
  const plain = g.cells.filter((c: any) => c.terrain === 'plain' && !g.units.some((u: any) => u.alive && u.q === c.q && u.r === c.r) && !Object.values(g.headquarters).some((x: any) => x.q === c.q && x.r === c.r));
  const types = ['infantry', 'scout', 'ranger', 'heavy', 'support'];
  let pi = 0;
  for (const [seat, count] of [[owner, 14], [Object.keys(g.players).find(s => s !== owner)!, 10], [Object.keys(g.players).filter(s => s !== owner)[1]!, 10]] as [string, number][]) {
    for (let k = 0; k < count && pi < plain.length; k++) {
      const cell = plain[pi++], ty = types[k % types.length], s = g.config.units[ty];
      g.units.push({ id: `pc-u-${seat}-${k}`, owner: seat, type: ty, q: cell.q, r: cell.r, hp: Math.max(10, Math.round(s.hp * 0.7)), maxHp: s.hp, attack: s.attack, defense: s.defense, moveRange: s.moveRange, attackRange: s.attackRange, canCapture: s.canCapture, attackLock: s.attackLock ?? false, healPower: s.healPower ?? 0, cost: s.cost, alive: true });
    }
  }
  const view: any = sanitizeGameForResponse(g, { kind: 'player', player: owner });
  view.turn.roundNumber = 4;
  view.fog.lastSeen = plain.slice(0, 14).map((c: any, i: number) => ({ unitId: `gh-${i}`, owner: Object.keys(g.players).filter(s => s !== owner)[i % 2], type: types[i % 5], q: c.q, r: c.r, hp: 60, maxHp: 90, seenRound: 3 }));
  for (let prefixLen = 0; prefixLen < (g.config.balance.actionsPerTurn ?? 6); prefixLen++) {
    const v = structuredClone(view);
    const prefix = Array.from({ length: prefixLen }, (_, i) => ({ id: `pw-${i}`, type: 'wait' }));
    v.plan.myQueue = prefix;
    // 先清该 gameId 的计划缓存确保全新求解
    (penumbra as any).__setTestParams(null);
    const mod = await import('../algorithms/builtin/penumbra.mjs');
    (mod as any).clearPenumbraCaches();
    const diagnostics: any = {};
    const ctx = rep % 2 ? { owner, diagnostics } : { owner, decisionSeed: `s-${rep}-${prefixLen}`, diagnostics };
    const u0 = process.threadCpuUsage();
    const w0 = performance.now();
    const a = (mod as any).default.decide(v, utils, ctx);
    const w1 = performance.now();
    const u1 = process.threadCpuUsage();
    const wall = w1 - w0, cpu = ((u1.user - u0.user) + (u1.system - u0.system)) / 1000;
    // 在真实 game 上按同样前缀入队后验证 a 合法
    const gCheck = structuredClone(g);
    gCheck.plan.queues[owner] = structuredClone(prefix);
    const ok = a ? enqueue(gCheck, owner, a).ok : false;
    const row: Row = { wall, cpu, fresh: !diagnostics.cacheHit, hit: Boolean(diagnostics.cacheHit), truncated: Boolean(diagnostics.truncated), nodes: diagnostics.nodes ?? 0, sims: diagnostics.simulations ?? 0, errors: diagnostics.errors ?? 0, fallbacks: diagnostics.fallbacks ?? 0, illegal: ok ? 0 : 1 };
    allRows.push(row);
    const skey = 'B-synthetic-30units-belief-prefix';
    const arrB = byScenario.get(skey) ?? [];
    arrB.push(row);
    byScenario.set(skey, arrB);
  }
}

const elapsedSec = (Date.now() - tStart) / 1000;
const overall = summarize(allRows);
const scenarios: Record<string, unknown> = {};
for (const [k, rows] of byScenario.entries()) scenarios[k] = summarize(rows);

const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  cpuModel: (await import('node:os')).cpus()[0]?.model,
  elapsedSec: Number(elapsedSec.toFixed(1)),
  limitMs: 100,
  overall,
  scenarios,
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

if (overall.wallOver100 > 0 || overall.cpuOver100 > 0 || overall.errors > 0 || overall.illegal > 0) {
  console.error(`PERF CHECK FAILED: wallOver100=${overall.wallOver100}, cpuOver100=${overall.cpuOver100}, errors=${overall.errors}, illegal=${overall.illegal}`);
  process.exit(1);
}
console.log(`PERF CHECK PASSED: ${overall.calls} 次 decide 全部墙钟 ≤100ms 且 CPU ≤100ms（墙钟 max=${overall.wallMs.max}ms，CPU max=${overall.cpuMs.max}ms，非法 ${overall.illegal}）`);
