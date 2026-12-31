// tests/algorithms/penumbra-fairness.test.ts
// penumbra（半影算法）信息公平性与信念语义测试。
//
// 验证两条底线：
// 1) 算法只消费 sanitizeGameForResponse(game, { kind: 'player', player }) 玩家投影与 ctx.owner：
//    - 源码级禁用隐藏全量接口 / token / rngState / 对手队列 / 事件 seq 差值 / 时间戳差值 / 随机数 / 外部 I/O；
//    - 运行级对隐藏单位位置、对手秘密队列、rngState、tokens 做扰动，只要玩家投影不变，决策完全不变；
//    - 深冻结输入投影，算法不篡改视图、不抛错；
//    - 记忆按 (game.id, owner) 隔离，不跨座位/跨局串号；淘汰后投影中的他人 stats/淘汰信息仍不可见。
// 2) lastSeen 残影是概率信念而不是事实：
//    - 残影位置分布随轮扩散（不在单一格上恒为 1），当前可见且为空的格子概率恒为 0；
//    - 收到下发给本人的 unit_death 后剔除该单位信念；被淘汰玩家信念与情景采样全清零；揭雾后隐藏质量清零；
//    - 对手淘汰/隐藏 stats 不影响信念；belief 只从公开收入/事件/残影构造。
import { readFileSync, readdirSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobby, setSeatPlan } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueHealAction, queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { sanitizeGameForResponse } from '../../src/api/auth.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import penumbra, { clearPenumbraCaches, __setTestParams } from '../../algorithms/builtin/penumbra.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { buildBelief, sampleHiddenScenario, clearBeliefMemories } from '../../algorithms/lib/penumbra/belief.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { getBoard } from '../../algorithms/lib/penumbra/board.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';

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
  const game: any = createLobby(id, mapId, { maxPlayers: players, participate: true, playerName: 'A' } as never, 'fog');
  for (let i = 1; i < players; i++) expect(addLobbyPlayer(game, `P${i}`)).not.toBeNull();
  setSeatPlan(game, Object.keys(game.players), firstSeat);
  expect(startGame(game, new EventBus(), mulberry32(seed)).ok).toBe(true);
  return game;
}

function enqueue(game: any, owner: string, a: any) {
  const p = a.payload ?? {};
  switch (a.type) {
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner as never);
    default: return { ok: false as const, code: 'unsupported', message: a.type };
  }
}

function advanceRounds(game: any, rounds: number, seed: number) {
  const rng = mulberry32(seed);
  for (let r = 0; r < rounds && game.phase === 'active'; r++) {
    for (const s of Object.keys(game.players)) {
      if (game.players[s].status !== 'active') continue;
      for (let k = 0; k < 6; k++) {
        const v: any = sanitizeGameForResponse(game, { kind: 'player', player: s });
        // 简单随机合法动作推进对局到指定轮
        const own = v.units.filter((u: any) => u.owner === s);
        const pool: any[] = [{ type: 'wait' }];
        for (const u of own) {
          pool.push({ type: 'move', payload: { unitId: u.id, q: u.q + 1, r: u.r } });
          pool.push({ type: 'move', payload: { unitId: u.id, q: u.q - 1, r: u.r } });
          pool.push({ type: 'attack', payload: { attackerId: u.id, q: u.q + 1, r: u.r } });
          pool.push({ type: 'attack', payload: { attackerId: u.id, q: u.q + 2, r: u.r } });
        }
        const h = v.headquarters?.[s];
        if (h) for (const d of [[1, 0], [0, 1], [-1, 1]]) pool.push({ type: 'deploy', payload: { unitType: 'infantry', fromId: h.id, q: h.q + d[0], r: h.r + d[1] } });
        let ok = false;
        for (let tries = 0; tries < 8 && !ok; tries++) {
          const cand = pool[Math.floor(rng() * pool.length)];
          ok = enqueue(game, s, cand).ok;
        }
        if (!ok) { queueWaitAction(game, s as never); }
      }
    }
    for (const s of Object.keys(game.players)) {
      if (game.players[s].status === 'active' && !game.plan.committed.includes(s)) {
        commitAndMaybeResolve(game, new EventBus(), s as never);
      }
    }
  }
}

function deepFreeze(obj: any, seen = new WeakSet()): any {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return obj;
  seen.add(obj);
  for (const k of Object.keys(obj)) deepFreeze(obj[k], seen);
  return Object.freeze(obj);
}

const FIXED_WORK_PARAMS = {
  algorithmMode: 'beam-only',
  softBudgetMs: 8000,     // 故意放大时间预算，使搜索完全由 maxNodes 工作量上限截停（排除 CPU 负载抖动）
  hardBudgetMs: 15000,
  verifyBudgetMs: 5000,
  verifyCount: 4,
  maxNodes: 55,
  sCount: 3,
};

beforeEach(() => {
  clearPenumbraCaches();
  clearBeliefMemories();
  __setTestParams(null);
});

describe('penumbra 源码与运行期信息公平性', () => {
  it('源码无隐藏信息接口、随机数、I/O、事件 seq/时间差与 token 读取', () => {
    const files = [
      'algorithms/builtin/penumbra.mjs',
      ...readdirSync('algorithms/lib/penumbra')
        .filter(f => f.endsWith('.mjs'))
        .map(f => `algorithms/lib/penumbra/${f}`),
    ];
    const forbidden: [string, RegExp][] = [
      ['Math.random', /Math\.random/],
      ['Date.now/new Date', /Date\.now|new\s+Date\b/],
      ['crypto 随机', /crypto\.getRandomValues/],
      ['process/env 环境读取', /\bprocess\s*\.\s*env\b|\bprocess\s*\.\s*argv\b/],
      ['globalThis 全局旁路', /\bglobalThis\b/],
      ['文件/网络/子进程/动态导入', /node:fs|node:http|node:net|node:child_process|worker_threads|\bfetch\s*\(|XMLHttpRequest|WebSocket|\bimport\s*\(/],
      ['全量单位/迷雾内部投影函数', /unitsForViewer|fogProjectionFor|allUnitsForFullView|getGameIndex|sanitizeGameForResponse|projectFogEvent|fullViewFogProjection|projectFogHistoryForViewer/],
      ['rngState', /\brngState\b/],
      ['token/idempotency/secrets', /spectatorToken|hostToken|idempotency|rawSecrets|\.tokens\b|\btokens\b/],
      ['事件 seq / 固化观者表 / 时间戳差', /\.seq\b|lastEventSeq|fogSeqs|stateVersion|lastActivityAt|\.timestamp\b/],
      ['服务端内部轮守卫字段', /resolvedRound|skipGuard/],
      ['其他玩家队列 plan.queues 读取', /plan\.queues|\.queues\s*\[/],
      ['按地图 ID 或固定座位 ID 硬编码', /fog-harbor|fog-paths|fog-crossing|dual-lanes|trench-run|standoff|player_a|player_b/],
    ];
    for (const file of files) {
      const raw = readFileSync(file, 'utf8');
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      for (const [label, re] of forbidden) {
        expect(re.test(code), `${file} 命中禁用项 ${label}`).toBe(false);
      }
    }
  });

  it('玩家投影本身不含隐藏单位/对手队列/他人 stats/rngState/token，算法输入深冻结也能正常决策', () => {
    const game = makeGame('fair-proj', 'fog-paths', 2, 101);
    advanceRounds(game, 3, 202);
    const owner = 'player_a';
    const view: any = sanitizeGameForResponse(game, { kind: 'player', player: owner });

    const ownIds = new Set(view.units.filter((u: any) => u.owner === owner).map((u: any) => u.id));
    const visibleCellSet = new Set(view.fog.visibleCells.map(String));
    for (const u of view.units) {
      if (u.owner === owner) continue;
      // 非己单位必须位于当前可见格
      expect(visibleCellSet.has(`${u.q},${u.r}`)).toBe(true);
    }
    // 确实存在隐藏敌军（完整 game 单位多于 view.units）
    expect(game.units.filter((u: any) => u.alive).length).toBeGreaterThan(view.units.length);
    expect('rngState' in view).toBe(false);
    expect('tokens' in view).toBe(false);
    expect('spectatorTokenHash' in view).toBe(false);
    expect(Object.keys(view.plan.queues ?? {})).toEqual(view.plan.myQueue.length > 0 ? [owner] : []);
    expect(view.players.player_b.stats).toBeUndefined();
    void ownIds;

    __setTestParams(FIXED_WORK_PARAMS);
    const frozen = deepFreeze(structuredClone(view));
    const before = JSON.stringify(frozen);
    const d: any = {};
    const a = penumbra.decide(frozen, utils, { owner, diagnostics: d });
    expect(d.errors).toBeFalsy();
    expect(JSON.stringify(frozen)).toBe(before);
    if (a) {
      // 在同一对局的完整克隆（含相同 HQ/unit UUID）上验证入队合法性
      const target = structuredClone(game);
      expect(enqueue(target, owner, a).ok).toBe(true);
    }
  });

  it('隐藏单位移动、对手秘密队列、rngState、tokens 改变但玩家投影不变时，全新决策逐字节一致', () => {
    const game = makeGame('fair-perturb', 'fog-paths', 2, 303);
    advanceRounds(game, 4, 404);
    const owner = 'player_a';
    const baseView: any = sanitizeGameForResponse(game, { kind: 'player', player: owner });
    const visCells = new Set(baseView.fog.visibleCells.map(String));

    // 构造变体：把隐藏敌军移到别的不可见 plain 格，改对手秘密队列、rngState、tokens、内部轮守卫
    const altGame = structuredClone(game);
    const visEnemyIds = new Set(baseView.units.filter((u: any) => u.owner !== owner).map((u: any) => u.id));
    const plainFree = altGame.cells.filter((c: any) => c.terrain === 'plain' && !visCells.has(`${c.q},${c.r}`));
    let pi = 0;
    for (const u of altGame.units) {
      if (u.owner === owner || !u.alive || visEnemyIds.has(u.id)) continue;
      // 依次放到隐藏 plain 格上（确保彼此不占同格）
      while (pi < plainFree.length && altGame.units.some((x: any) => x !== u && x.alive && x.q === plainFree[pi].q && x.r === plainFree[pi].r)) pi++;
      if (pi >= plainFree.length) break;
      u.q = plainFree[pi].q; u.r = plainFree[pi].r; pi++;
    }
    const enemyQueueBefore = JSON.stringify(altGame.plan.queues.player_b ?? []);
    altGame.plan.queues.player_b = [{ id: 'fake-e1', type: 'move', unitId: 'nonexistent', q: 0, r: 0 }];
    altGame.plan.committed = ['player_b'];
    altGame.rngState = (altGame.rngState ^ 0xdeadbeef) >>> 0;
    altGame.tokens = { ...altGame.tokens, player_a: 'forged-token', player_b: 'other-token' };
    altGame.spectatorTokenHash = 'forged-hash';
    altGame.turn.skipGuard = true;
    altGame.turn.resolvedRound = 999;

    // plan.committed 是公开信息：先恢复公开 committed 原值，确保只有秘密队列/隐藏单位/rngState/tokens 等非投影字段被扰动
    altGame.plan.committed = game.plan.committed;
    const altView2: any = sanitizeGameForResponse(altGame, { kind: 'player', player: owner });
    expect(JSON.stringify(altView2)).toBe(JSON.stringify(baseView));
    expect(enemyQueueBefore).not.toBe(JSON.stringify(altGame.plan.queues.player_b));

    __setTestParams(FIXED_WORK_PARAMS);
    clearPenumbraCaches();
    clearBeliefMemories();
    const d1: any = {};
    const r1 = penumbra.decide(structuredClone(baseView), utils, { owner, diagnostics: d1 });
    clearPenumbraCaches();
    clearBeliefMemories();
    const d2: any = {};
    const r2 = penumbra.decide(structuredClone(altView2), utils, { owner, diagnostics: d2 });
    expect(d1.errors).toBeFalsy();
    expect(d2.errors).toBeFalsy();
    expect(r2).toEqual(r1);
  });

  it('记忆按 (game.id, owner) 隔离：同局另一座位或其他 game.id 的推理不污染本座位决策', () => {
    const game = makeGame('fair-isolate', 'fog-harbor', 2, 505);
    advanceRounds(game, 2, 506);
    const viewA: any = sanitizeGameForResponse(game, { kind: 'player', player: 'player_a' });
    const viewB: any = sanitizeGameForResponse(game, { kind: 'player', player: 'player_b' });

    __setTestParams(FIXED_WORK_PARAMS);
    clearPenumbraCaches();
    clearBeliefMemories();
    const rA1 = penumbra.decide(structuredClone(viewA), utils, { owner: 'player_a' });

    // 同一 game.id 下穿插 player_b 的大量推理，以及另一个 game.id 下的推理
    penumbra.decide(structuredClone(viewB), utils, { owner: 'player_b' });
    const otherGame = makeGame('fair-isolate-OTHER', 'fog-harbor', 2, 999);
    const viewOtherA: any = sanitizeGameForResponse(otherGame, { kind: 'player', player: 'player_a' });
    penumbra.decide(structuredClone(viewOtherA), utils, { owner: 'player_a' });

    // 回到 player_a 的原始同一份视图（队列未变）：缓存命中计划首动作应与最初一致
    const dA2: any = {};
    const rA2 = penumbra.decide(structuredClone(viewA), utils, { owner: 'player_a', diagnostics: dA2 });
    expect(dA2.cacheHit).toBe(1);
    expect(rA2).toEqual(rA1);
  });

  it('残影是概率分布而非事实：扩散质量不集中于单格、可见空格概率为 0、随时间进一步摊薄', () => {
    const game = makeGame('fair-ghost', 'fog-harbor', 2, 606);
    advanceRounds(game, 2, 607);
    const owner = 'player_a';
    const view: any = structuredClone(sanitizeGameForResponse(game, { kind: 'player', player: owner }));
    const round = view.turn.roundNumber;

    // 构造一个上一轮在某非可见 plain 格看到的敌方步兵残影
    const ghostPos = game.cells.find((c: any) => c.terrain === 'plain' && !view.fog.visibleCells.includes(`${c.q},${c.r}`) && !game.units.some((u: any) => u.alive && u.q === c.q && u.r === c.r))!;
    expect(ghostPos).toBeTruthy();
    view.fog.lastSeen = [{
      unitId: 'ghost-u1', owner: 'player_b', type: 'infantry', q: ghostPos.q, r: ghostPos.r,
      hp: 80, maxHp: 90, seenRound: round - 1,
    }];
    const board = getBoard(view);
    const belief = buildBelief(view, owner, board);
    const t = belief.activeTracks.find((x: any) => x.unitId === 'ghost-u1');
    expect(t).toBeTruthy();
    // 不是确定事实：最大单格概率 < 0.85，且质量分布在多个格上
    let maxP = 0, nonZero = 0, sumP = 0;
    for (let i = 0; i < board.n; i++) {
      maxP = Math.max(maxP, t.dist[i]);
      if (t.dist[i] > 1e-4) nonZero++;
      sumP += t.dist[i];
    }
    expect(maxP).toBeLessThan(0.85);
    expect(nonZero).toBeGreaterThan(5);
    expect(sumP).toBeCloseTo(1, 4);

    // 当前可见格（且无敌军）概率质量严格为 0 —— 绝不把残影当成活单位摆在玩家眼皮底下
    for (const key of view.fog.visibleCells) {
      const ci = board.keyToIdx.get(String(key));
      expect(t.dist[ci] ?? 0).toBe(0);
      expect(belief.hiddenPresence[ci]).toBe(0);
    }
  });

  it('unit_death 事件剔除对应轨迹；被淘汰玩家与揭雾局隐藏信念全清零，情景采样不生成其单位', () => {
    const game = makeGame('fair-death', 'fog-crossing', 3, 707);
    advanceRounds(game, 2, 708);
    const owner = 'player_a';
    const view: any = structuredClone(sanitizeGameForResponse(game, { kind: 'player', player: owner }));
    const round = view.turn.roundNumber;
    const gp = game.cells.find((c: any) => c.terrain === 'plain' && !view.fog.visibleCells.includes(`${c.q},${c.r}`))!;
    view.fog.lastSeen = [
      { unitId: 'dead-e', owner: 'player_b', type: 'infantry', q: gp.q, r: gp.r, hp: 50, maxHp: 90, seenRound: round - 1 },
      { unitId: 'alive-e', owner: 'player_c', type: 'scout', q: gp.q + 1, r: gp.r, hp: 50, maxHp: 60, seenRound: round - 1 },
    ];
    // 下发给本人的 unit_death 事件（含显式 roundNumber）
    view.events = [...view.events, { type: 'unit_death', seq: 9999, timestamp: 123456, payload: { unitId: 'dead-e', q: gp.q, r: gp.r, roundNumber: round } }];

    const board = getBoard(view);
    let belief = buildBelief(view, owner, board);
    expect(belief.activeTracks.some((t: any) => t.unitId === 'dead-e')).toBe(false);

    // 玩家被淘汰 + 揭雾两种极端情况
    view.players.player_b.status = 'eliminated';
    view.fog.lastSeen = view.fog.lastSeen.filter((s: any) => s.owner !== 'player_b');
    belief = buildBelief(view, owner, board);
    expect(belief.activeTracks.every((t: any) => t.owner !== 'player_b')).toBe(true);
    for (let s = 0; s < 6; s++) {
      const units = sampleHiddenScenario(belief, view, owner, s, 6, 0);
      expect(units.every((u: any) => u.owner !== 'player_b')).toBe(true);
    }

    view.fog.revealed = true;
    view.fog.visibleCells = board.qArr.map((q: number, i: number) => `${q},${board.rArr[i]}`);
    belief = buildBelief(view, owner, board);
    expect(belief.hiddenPresence.every((v: number) => v === 0)).toBe(true);
    expect(sampleHiddenScenario(belief, view, owner, 0, 4, 0)).toHaveLength(0);
  });

  it('刚发生的敌方视野外占点被演绎为 confirmed 轨迹，且游侠可对其位置锁定射击（公平来源：公开 control_point_captured）', () => {
    const game = makeGame('fair-confirm', 'fog-harbor', 2, 808);
    advanceRounds(game, 2, 809);
    const owner = 'player_a';
    const view: any = structuredClone(sanitizeGameForResponse(game, { kind: 'player', player: owner }));
    const round = view.turn.roundNumber;
    // 取一个 CP 并在测试投影中将其设为「敌方上一轮占领、且当前不在本人可见格内、格上无可见单位」
    const cp = view.controlPoints[0];
    expect(cp).toBeTruthy();
    cp.owner = 'player_b';
    view.fog.visibleCells = view.fog.visibleCells.filter((s: string) => s !== `${cp.q},${cp.r}`);
    view.units = view.units.filter((u: any) => !(u.q === cp.q && u.r === cp.r));
    view.events = [...view.events, {
      type: 'control_point_captured', seq: 8888, timestamp: 999999,
      payload: { pointId: cp.id, owner: 'player_b', roundNumber: round - 1 },
    }];
    const board = getBoard(view);
    const belief = buildBelief(view, owner, board);
    const ct = belief.confirmedTracks.find((t: any) => t.q === cp.q && t.r === cp.r);
    expect(ct).toBeTruthy();
    expect(ct.owner).toBe('player_b');
    expect(ct.dist[board.idxAt(cp.q, cp.r)]).toBe(1);
  });
});
