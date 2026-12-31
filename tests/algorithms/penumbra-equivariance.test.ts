// tests/algorithms/penumbra-equivariance.test.ts
// penumbra（半影算法）对称性与确定性回归测试。
//
// 覆盖：
// 1) 同一玩家视角做纯几何旋转 R_k（60° 整数格点旋转，k=1..5），在确定性工作量预算下
//    （maxNodes / warmMaxEvals 控制，软/硬墙钟仅作远高于实测的安全上限且断言 truncated 未触发），
//    连续多个规划步（含已排 myQueue 前缀）的输出动作严格互为旋转像。
//    测试图包括 fog-crossing（3 人）、fog-harbor / dual-lanes fog / trench-run fog / standoff fog（2 人）
//    以及 standoff fog 6 人旋转视图。
// 2) 真实多座位同局下，各座位独立决策均合法；同座位同观察重复 decide 一致；清空记忆后冷启动一致。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

interface Pos { q: number; r: number }

/** 60° 逆时针整数格点旋转：(q, r) → (-r, q + r)。k=2 为 120°，k=3 为 180°。 */
function rotate(pos: Pos, k: number): Pos {
  let q = pos.q, r = pos.r;
  const kk = ((k % 6) + 6) % 6;
  for (let i = 0; i < kk; i++) [q, r] = [0 - r, q + r];
  return { q, r };
}

function rotKey(s: string, k: number): string {
  const [q, r] = s.split(',').map(Number);
  const p = rotate({ q, r }, k);
  return `${p.q},${p.r}`;
}

/** 把玩家视图的所有几何坐标绕原点旋转 k*60°（单位 id / 玩家 id / CP id 等标签保持不变）。
 *  必须连同 config.spawnSlots 初始出生格、map、事件 payload 等所有坐标字段一起旋转，保持物理视图自洽。 */
function rotateView(view: any, k: number) {
  const v = structuredClone(view);
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Number.isFinite(node.q) && Number.isFinite(node.r)) {
      const p = rotate({ q: node.q, r: node.r }, k);
      node.q = p.q; node.r = p.r;
    }
    if (Number.isFinite(node.aimQ) && Number.isFinite(node.aimR)) {
      const p = rotate({ q: node.aimQ, r: node.aimR }, k);
      node.aimQ = p.q; node.aimR = p.r;
    }
    if (Number.isFinite(node.fromQ) && Number.isFinite(node.fromR)) {
      const p = rotate({ q: node.fromQ, r: node.fromR }, k);
      node.fromQ = p.q; node.fromR = p.r;
    }
    if (Number.isFinite(node.toQ) && Number.isFinite(node.toR)) {
      const p = rotate({ q: node.toQ, r: node.toR }, k);
      node.toQ = p.q; node.toR = p.r;
    }
    for (const key of Object.keys(node)) {
      if (key === 'visibleCells' && Array.isArray(node[key])) {
        node[key] = node[key].map((s: string) => rotKey(String(s), k));
      } else {
        walk(node[key]);
      }
    }
  };
  walk(v);
  return v;
}

function externalToPending(a: any, idx: number) {
  const p = a.payload ?? {};
  return { id: `pend-${idx}-${a.type}`, type: a.type, ...p };
}

function enqueueReal(game: any, owner: string, a: any) {
  if (!a) return { ok: false as const, code: 'null' };
  const p = a.payload ?? {};
  switch (a.type) {
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner as never, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner as never);
    default: return { ok: false as const, code: 'bad' };
  }
}

function expectRotatedActionEqual(aRot: any, aOrig: any, k: number, ctxLabel: string) {
  if (!aOrig) { expect(aRot, ctxLabel).toBeNull(); return; }
  expect(aRot, ctxLabel).toBeTruthy();
  expect(aRot.type, `${ctxLabel} type`).toBe(aOrig.type);
  const po = aOrig.payload ?? {}, pr = aRot.payload ?? {};
  if (typeof po.q === 'number' && typeof po.r === 'number') {
    const exp = rotate({ q: po.q, r: po.r }, k);
    expect({ q: pr.q, r: pr.r }, `${ctxLabel} pos`).toEqual(exp);
  }
  for (const key of ['unitId', 'attackerId', 'supportId', 'unitType', 'fromId']) {
    if (po[key] !== undefined || pr[key] !== undefined) {
      expect(pr[key], `${ctxLabel} field ${key}`).toBe(po[key]);
    }
  }
}

function makeGame(id: string, mapId: string, players: number, seed: number, firstSeat = 0) {
  const game: any = createLobby(id, mapId, { maxPlayers: players, participate: true, playerName: 'A' } as never, 'fog');
  for (let i = 1; i < players; i++) expect(addLobbyPlayer(game, `P${i}`)).not.toBeNull();
  setSeatPlan(game, Object.keys(game.players), firstSeat);
  expect(startGame(game, new EventBus(), () => ((seed % 1000) / 1000)).ok).toBe(true);
  return game;
}

function playRounds(game: any, rounds: number) {
  for (let r = 0; r < rounds && game.phase === 'active'; r++) {
    for (const s of Object.keys(game.players)) {
      if (game.players[s].status !== 'active') continue;
      for (let k = 0; k < 6; k++) {
        const v: any = sanitizeGameForResponse(game, { kind: 'player', player: s });
        const d: any = {};
        const a = penumbra.decide(v, utils, { owner: s, diagnostics: d });
        if (!a) break;
        if (!enqueueReal(game, s, a).ok) break;
      }
    }
    for (const s of Object.keys(game.players)) {
      if (game.players[s].status === 'active' && !game.plan.committed.includes(s)) {
        commitAndMaybeResolve(game, new EventBus(), s as never);
      }
    }
  }
}

const DETERMINISTIC_RAILS = {
  softBudgetMs: 20000,
  hardBudgetMs: 40000,
  verifyBudgetMs: 15000,
};

beforeEach(() => {
  clearPenumbraCaches();
  clearBeliefMemories();
  __setTestParams(DETERMINISTIC_RAILS);
});

afterEach(() => {
  __setTestParams(null);
  clearPenumbraCaches();
  clearBeliefMemories();
});

describe('penumbra 旋转等变与重复决策一致性', () => {
  it('fog-crossing（3p 地图半径大）视角纯旋转 k=1..5 时，多步 myQueue 前缀下的连续动作互为严格旋转像', { timeout: 120000 }, () => {
    const game = makeGame('eq-fc', 'fog-crossing', 3, 6101, 0);
    playRounds(game, 2);
    const baseView = sanitizeGameForResponse(game, { kind: 'player', player: 'player_b' });
    const maxSteps = Math.min(4, game.config.balance.actionsPerTurn - 1);

    for (const k of [1, 2, 3, 4, 5]) {
      // 每个 k 独立从头构建前缀，避免 planCache 跨 k 命中（每步清缓存强制纯规划函数验证）
      const qOrig: any[] = [];
      const qRot: any[] = [];
      for (let step = 0; step < maxSteps; step++) {
        const vo = structuredClone(baseView);
        vo.plan.myQueue = structuredClone(qOrig);
        clearPenumbraCaches(); clearBeliefMemories();
        const do1: any = {};
        const ao = penumbra.decide(vo, utils, { owner: 'player_b', diagnostics: do1 });
        expect(do1.errors).toBeFalsy();
        expect(do1.truncated, `k=${k} step=${step} 不应触发墙钟截断`).toBeFalsy();

        const vr = rotateView(baseView, k);
        vr.plan.myQueue = structuredClone(qRot);
        clearPenumbraCaches(); clearBeliefMemories();
        const dr1: any = {};
        const ar = penumbra.decide(vr, utils, { owner: 'player_b', diagnostics: dr1 });
        expect(dr1.errors).toBeFalsy();
        expect(dr1.truncated, `rot k=${k} step=${step} 不应触发墙钟截断`).toBeFalsy();

        expectRotatedActionEqual(ar, ao, k, `k=${k} step=${step}`);
        if (!ao) break;
        qOrig.push(externalToPending(ao, step));
        qRot.push(externalToPending(ar, step));
      }
    }
  });

  it('5 种 2p fog 布局（含 dual-lanes/trench-run fog 变体）与 standoff 6p 在旋转 k 下多步计划等变', { timeout: 120000 }, () => {
    const cases = [
      { mapId: 'fog-harbor', pc: 2, ks: [1, 3, 5] },
      { mapId: 'dual-lanes', pc: 2, ks: [2, 3, 4] },
      { mapId: 'trench-run', pc: 2, ks: [1, 2, 3] },
      { mapId: 'standoff', pc: 2, ks: [3, 2, 5] },
      { mapId: 'standoff', pc: 6, ks: [1, 2, 4] },
    ];
    for (const c of cases) {
      const game = makeGame(`eq-${c.mapId}-${c.pc}`, c.mapId, c.pc, 6200 + c.pc, 0);
      playRounds(game, c.pc >= 6 ? 1 : 3);
      const owner = Object.keys(game.players)[0];
      const baseView = sanitizeGameForResponse(game, { kind: 'player', player: owner });
      for (const k of c.ks) {
        clearPenumbraCaches(); clearBeliefMemories();
        const do1: any = {};
        const ao = penumbra.decide(structuredClone(baseView), utils, { owner, diagnostics: do1 });
        clearPenumbraCaches(); clearBeliefMemories();
        const dr1: any = {};
        const ar = penumbra.decide(rotateView(baseView, k), utils, { owner, diagnostics: dr1 });
        expect(do1.errors).toBeFalsy();
        expect(dr1.errors).toBeFalsy();
        expect(do1.truncated, `${c.mapId} k=${k} orig trunc`).toBeFalsy();
        expect(dr1.truncated, `${c.mapId} k=${k} rot trunc`).toBeFalsy();
        expectRotatedActionEqual(ar, ao, k, `${c.mapId} k=${k}`);
      }
    }
  });

  it('同观察重复 decide 一致、清缓存冷启动一致，且真实多座位各座位输出均可入队', () => {
    const game = makeGame('eq-repeat', 'fog-crossing', 3, 6301, 1);
    playRounds(game, 2);
    const owner = 'player_c';
    const view = sanitizeGameForResponse(game, { kind: 'player', player: owner });

    clearPenumbraCaches(); clearBeliefMemories();
    const a1 = penumbra.decide(view, utils, { owner });
    const a2 = penumbra.decide(structuredClone(view), utils, { owner });
    expect(a2).toEqual(a1); // 缓存命中路径与首解严格一致

    clearPenumbraCaches(); clearBeliefMemories();
    const a3 = penumbra.decide(structuredClone(view), utils, { owner });
    expect(a3).toEqual(a1); // 无记忆冷启动一致

    // 每个座位都返回真实引擎可入队的动作
    for (const s of Object.keys(game.players)) {
      if (game.players[s].status !== 'active') continue;
      const a = penumbra.decide(sanitizeGameForResponse(game, { kind: 'player', player: s }), utils, { owner: s });
      expect(a).toBeTruthy();
      expect(enqueueReal(game, s, a).ok).toBe(true);
    }
  });
});
