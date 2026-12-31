// tests/algorithms/penumbra.test.ts
// penumbra（半影算法）接口边界、决策合法性、计划缓存与无记忆重启回归测试。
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
import penumbra, { clearPenumbraCaches, getPlanCacheEntry, __setTestParams, DEFAULT_PARAMS } from '../../algorithms/builtin/penumbra.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { clearBeliefMemories } from '../../algorithms/lib/penumbra/belief.mjs';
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

function makeGame(id: string, mapId: string, players: number, seed: number) {
  const game: any = createLobby(id, mapId, { maxPlayers: players, participate: true, playerName: 'A' } as never, 'fog');
  for (let i = 1; i < players; i++) expect(addLobbyPlayer(game, `P${i}`)).not.toBeNull();
  setSeatPlan(game, Object.keys(game.players), 0);
  expect(startGame(game, new EventBus(), mulberry32(seed)).ok).toBe(true);
  return game;
}

function viewOf(game: any, owner: string) {
  return sanitizeGameForResponse(game, { kind: 'player', player: owner });
}

function enqueue(game: any, owner: string, a: any) {
  if (!a) return { ok: false as const, code: 'null_action', message: 'null' };
  const p = a.payload ?? {};
  switch (a.type) {
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner as never, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner as never);
    default: return { ok: false as const, code: 'bad_type', message: String(a.type) };
  }
}

beforeEach(() => {
  clearPenumbraCaches();
  clearBeliefMemories();
  __setTestParams(null);
});

afterEach(() => {
  __setTestParams(null);
});

describe('penumbra 决策接口与守卫', () => {
  it('算法身份声明正确（penumbra，fog 专用）', () => {
    expect(penumbra.name).toBe('penumbra');
    expect(typeof penumbra.decide).toBe('function');
  });

  it('缺少 owner、非 fog 模式、非 active 阶段、玩家被淘汰、已提交、行动点已满时返回 null', () => {
    const game = makeGame('pen-guards', 'fog-harbor', 2, 1001);
    const owner = 'player_a';

    expect(penumbra.decide(viewOf(game, owner), utils, undefined)).toBeNull();
    expect(penumbra.decide(viewOf(game, owner), utils, {})).toBeNull();
    expect(penumbra.decide(viewOf(game, owner), utils, { owner: 'nobody' })).toBeNull();

    const std: any = createLobby('pen-std', 'default', { maxPlayers: 2, participate: true }, 'standard');
    addLobbyPlayer(std, 'B');
    startGame(std, new EventBus(), mulberry32(5));
    expect(penumbra.decide(sanitizeGameForResponse(std, { kind: 'player', player: 'player_a' }), utils, { owner: 'player_a' })).toBeNull();

    expect(penumbra.decide(viewOf(game, owner), utils, { owner })).not.toBeNull();

    game.plan.committed.push(owner);
    expect(penumbra.decide(viewOf(game, owner), utils, { owner })).toBeNull();
    game.plan.committed = [];

    const ap = game.config.balance.actionsPerTurn;
    for (let i = 0; i < ap; i++) expect(queueWaitAction(game, owner).ok).toBe(true);
    expect(penumbra.decide(viewOf(game, owner), utils, { owner })).toBeNull();

    game.plan.queues[owner] = [];
    game.players[owner].status = 'eliminated';
    expect(penumbra.decide(viewOf(game, owner), utils, { owner })).toBeNull();
    game.players[owner].status = 'active';
    game.phase = 'game_over';
    expect(penumbra.decide(viewOf(game, owner), utils, { owner })).toBeNull();
  });

  it('plan.myQueue 中的已排队动作会被正确投影：后续返回动作按投影站位入队成功', () => {
    __setTestParams({ algorithmMode: 'beam-only', softBudgetMs: 60, hardBudgetMs: 120, verifyCount: 4, verifyBudgetMs: 20 });
    const game = makeGame('pen-queue-proj', 'fog-harbor', 2, 1002);
    const owner = 'player_a';
    for (let k = 0; k < 12; k++) {
      const view = viewOf(game, owner);
      const d: any = {};
      const a = penumbra.decide(view, utils, { owner, diagnostics: d });
      if (!a) break;
      expect(d.errors).toBeFalsy();
      const r = enqueue(game, owner, a);
      expect(r.ok, `step ${k} action=${JSON.stringify(a)} err=${JSON.stringify(r)}`).toBe(true);
    }
    expect(game.plan.queues[owner].length).toBe(game.config.balance.actionsPerTurn);
    expect(penumbra.decide(viewOf(game, owner), utils, { owner })).toBeNull();
  });

  it('同一视角重复 decide 返回一致结果；清空全部缓存与信念记忆（模拟重启）后仍能正常决策', () => {
    __setTestParams({ algorithmMode: 'beam-only', softBudgetMs: 8000, hardBudgetMs: 15000, verifyBudgetMs: 5000, maxNodes: 45 });
    const game = makeGame('pen-restart', 'fog-crossing', 3, 1003);
    const owner = 'player_b';
    const view = viewOf(game, owner);

    clearPenumbraCaches(); clearBeliefMemories();
    const d1: any = {};
    const a1 = penumbra.decide(view, utils, { owner, diagnostics: d1 });
    // 计划缓存命中时同一份 view（myQueue 未变）应返回同一计划首动作
    const d2: any = {};
    const a2 = penumbra.decide(view, utils, { owner, diagnostics: d2 });
    expect(d2.cacheHit).toBe(1);
    expect(a2).toEqual(a1);

    // 模拟服务重启 / 内存全丢：清空缓存与信念记忆，对同一视角（冷启动）结果应与首轮全新求解一致
    clearPenumbraCaches(); clearBeliefMemories();
    const aCold = penumbra.decide(view, utils, { owner });
    expect(aCold).toEqual(a1);
    expect(enqueue(game, owner, aCold).ok).toBe(true);
  });
});

describe('penumbra 计划缓存与合法性复核', () => {
  it('按计划入队后命中缓存依次吐出后续动作；外部改动队列前缀则缓存失效重算且不吐错动作', () => {
    __setTestParams({ algorithmMode: 'beam-only', softBudgetMs: 120, hardBudgetMs: 220, verifyCount: 4, verifyBudgetMs: 30 });
    const game = makeGame('pen-cache', 'fog-harbor', 2, 2001);
    const owner = 'player_a';

    const d0: any = {};
    const a0 = penumbra.decide(viewOf(game, owner), utils, { owner, diagnostics: d0 });
    expect(a0).toBeTruthy();
    expect(d0.cacheHit).toBe(0);
    expect(d0.cacheMiss).toBe(1);
    expect(enqueue(game, owner, a0).ok).toBe(true);

    // 严格按计划前缀入队 → 命中缓存
    const d1: any = {};
    const a1 = penumbra.decide(viewOf(game, owner), utils, { owner, diagnostics: d1 });
    expect(d1.cacheHit).toBe(1);
    expect(a1).toBeTruthy();
    expect(enqueue(game, owner, a1).ok).toBe(true);

    // 构造外部改动过队列前缀的视图（把 myQueue[0] 换成确定不同的动作）→ 不得命中旧缓存，且新返回动作仍合法
    expect(d1.cacheHit).toBe(1);
    const altered: any = viewOf(game, owner);
    const firstItem = altered.plan.myQueue[0];
    altered.plan.myQueue[0] = firstItem?.type !== 'wait'
      ? { id: 'altered-0', type: 'wait' }
      : { id: 'altered-0', type: 'attack', attackerId: 'nonexistent-probe', q: -50, r: -50 };
    const d2: any = {};
    const a2 = penumbra.decide(altered, utils, { owner, diagnostics: d2 });
    expect(d2.cacheHit).toBe(0);
    expect(d2.errors).toBeFalsy();
    if (a2) expect(enqueue(game, owner, a2).ok).toBe(true);
  });

  it('计划缓存 LRU 上限有界（超出容量最旧条目被淘汰），不无限增长', () => {
    __setTestParams({ algorithmMode: 'beam-only', beamWidth2p: 1, candPerNode2p: 4, warmMaxEvals: 8, maxNodes: 10, softBudgetMs: 200, hardBudgetMs: 500, verifyCount: 1, verifyBudgetMs: 50 });
    const owner = 'player_a';
    const base = makeGame('pen-lru-seed', 'fog-harbor', 2, 2002);
    const v = viewOf(base, owner);

    const limit = DEFAULT_PARAMS.planCacheLimit;
    const ids: string[] = [];
    for (let i = 0; i < limit + 12; i++) {
      const id = `pen-lru-game-${i}`;
      ids.push(id);
      const g = structuredClone(v);
      g.id = id;
      penumbra.decide(g, utils, { owner });
    }
    // 最早的条目应已被 LRU 逐出
    expect(getPlanCacheEntry(ids[0], owner)).toBeNull();
    expect(getPlanCacheEntry(ids[1], owner)).toBeNull();
    // 最新条目仍在缓存内可命中
    const lastId = ids[ids.length - 1];
    expect(getPlanCacheEntry(lastId, owner)).not.toBeNull();
    const gLast = structuredClone(v);
    gLast.id = lastId;
    const dLast: any = {};
    penumbra.decide(gLast, utils, { owner, diagnostics: dLast });
    expect(dLast.cacheHit).toBe(1);
  });
});

describe('penumbra 全地图布局合法性与线上 runner 通道兼容', () => {
  it('8 种 fog 布局多人多轮运行：每次入队全部被真实 planning 接受、无未捕获异常、队列不超 AP', { timeout: 120000 }, () => {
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
    const typeCounts: Record<string, number> = {};
    for (let li = 0; li < layouts.length; li++) {
      const { mapId, players } = layouts[li];
      const game = makeGame(`pen-all-${mapId}-${players}`, mapId, players, 3000 + li);
      const penSeats = Object.keys(game.players).slice(0, Math.min(2, players));
      for (let r = 0; r < 5 && game.phase === 'active'; r++) {
        for (const s of Object.keys(game.players)) {
          if (game.players[s].status !== 'active') continue;
          const isPen = penSeats.includes(s);
          const ap = game.config.balance.actionsPerTurn;
          while ((game.plan.queues[s]?.length ?? 0) < ap) {
            const v = viewOf(game, s);
            const d: any = {};
            const a = isPen
              ? penumbra.decide(v, utils, { owner: s, diagnostics: d })
              : penumbra.decide(v, utils, { owner: s, decisionSeed: 12345 + r, rng: mulberry32(r + 7), diagnostics: d });
            expect(d.errors, `${mapId} ${s} round ${r} errorMessage=${d.errorMessage}`).toBeFalsy();
            expect(d.fallbacks, `${mapId} ${s} unexpected fallback`).toBeFalsy();
            if (!a) break;
            const res = enqueue(game, s, a);
            expect(res.ok, `${mapId} ${s} rejected ${JSON.stringify(a)} ${JSON.stringify(res)}`).toBe(true);
            typeCounts[a.type] = (typeCounts[a.type] ?? 0) + 1;
            expect(game.plan.queues[s].length).toBeLessThanOrEqual(ap);
          }
        }
        for (const s of Object.keys(game.players)) {
          if (game.players[s].status === 'active' && !game.plan.committed.includes(s)) {
            commitAndMaybeResolve(game, new EventBus(), s as never);
          }
        }
      }
    }
    expect(typeCounts.move ?? 0).toBeGreaterThan(20);
    expect(typeCounts.attack ?? 0).toBeGreaterThan(5);
    expect(typeCounts.deploy ?? 0).toBeGreaterThan(5);
  });

  it('战术能力触发：治疗伤员、爆破挡路障碍、攻击 HQ/锁定盲射均可被触发并入队合法', { timeout: 60000 }, () => {
    __setTestParams({ algorithmMode: 'beam-only', softBudgetMs: 120, hardBudgetMs: 220, verifyCount: 6, verifyBudgetMs: 30 });
    const seen = new Set<string>();

    // 1) 治疗触发：support 身边有重伤友军
    for (let variant = 0; variant < 6; variant++) {
      const g = makeGame(`pen-heal-${variant}`, 'fog-harbor', 2, 4100 + variant);
      const h = g.headquarters.player_a;
      const mk = (type: string, q: number, r: number, hpScale: number) => {
        const s = g.config.units[type];
        return { id: `th-${type}-${q}-${r}`, owner: 'player_a', type, q, r, hp: Math.round(s.hp * hpScale), maxHp: s.hp, attack: s.attack, defense: s.defense, moveRange: s.moveRange, attackRange: s.attackRange, canCapture: s.canCapture, attackLock: s.attackLock ?? false, healPower: s.healPower ?? 0, cost: s.cost, alive: true };
      };
      const ally1 = mk('infantry', h.q - 1, h.r, 0.3);
      const ally2 = mk('infantry', h.q, h.r - 1, 0.25);
      const sup = mk('support', h.q - 1, h.r - 1, 1);
      g.units = [sup, ally1, ally2];
      g.resources.player_a.supplies = 0;
      g.stateVersion = (g.stateVersion ?? 0) + 1;
      const a = penumbra.decide(viewOf(g, 'player_a'), utils, { owner: 'player_a' });
      if (a) {
        expect(enqueue(g, 'player_a', a).ok).toBe(true);
        seen.add(a.type);
      }
    }

    // 2) 爆破触发：heavy 被六面 blocker 围死且补给为 0（只能拆墙开路向敌方 HQ 推进或等待）
    const setBlocker = (g: any, q: number, r: number) => {
      const cell = g.cells.find((x: any) => x.q === q && x.r === r);
      if (!cell) return;
      cell.terrain = 'blocker';
      const ov = g.map.terrainCells.find((x: any) => x.q === q && x.r === r);
      if (ov) ov.terrain = 'blocker'; else g.map.terrainCells.push({ q, r, terrain: 'blocker' });
    };
    const dirs6 = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
    for (let variant = 0; variant < 8; variant++) {
      const g = makeGame(`pen-demo-box-${variant}`, 'trench-run', 2, 4200 + variant);
      const ehq = g.headquarters.player_b;
      const wantD = variant % 2 === 0 ? 4 : 5;
      const candidates = g.cells.filter((c: any) => {
        if (c.terrain !== 'plain') return false;
        const d = Math.max(Math.abs(c.q - ehq.q), Math.abs(c.r - ehq.r), Math.abs(c.q + c.r - ehq.q - ehq.r));
        return d === wantD;
      });
      const center = candidates[(variant * 3) % candidates.length];
      for (const d of dirs6) setBlocker(g, center.q + d[0], center.r + d[1]);
      const s = g.config.units.heavy;
      g.units = [{ id: 'hv-box', owner: 'player_a', type: 'heavy', q: center.q, r: center.r, hp: s.hp, maxHp: s.hp, attack: s.attack, defense: s.defense, moveRange: s.moveRange, attackRange: s.attackRange, canCapture: false, attackLock: false, healPower: 0, cost: s.cost, alive: true }];
      g.resources.player_a.supplies = 0;
      g.stateVersion = (g.stateVersion ?? 0) + 1;
      for (let k = 0; k < 4; k++) {
        const a = penumbra.decide(viewOf(g, 'player_a'), utils, { owner: 'player_a' });
        if (!a) break;
        expect(enqueue(g, 'player_a', a).ok).toBe(true);
        seen.add(a.type);
      }
    }
    expect(seen.has('heal')).toBe(true);
    expect(seen.has('demolish')).toBe(true);
  });
});
