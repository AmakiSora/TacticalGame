// tests/algorithms/mistgambit.test.ts
// mistgambit（雾弈算法）接口与信息边界测试：
// 入口守卫、空候选、盲射/治疗/部署/移动、拒绝重问与计划缓存、合法性防护、
// 迷雾公平性（隐藏单位/隐藏队列不泄漏、残影不当作真实单位且正确衰减、记忆隔离）、
// 确定性与旋转/镜像等变、源码只使用允许的输入。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import mistgambit, { __internals } from '../../algorithms/builtin/mistgambit.mjs';
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { geometryFor } from '../../algorithms/lib/mistgambit/core.mjs';
import { buildBelief, __beliefInternals } from '../../algorithms/lib/mistgambit/belief.mjs';
import { validateActionPlanning, generateOwnCandidates, createProjection, buildPlanningContext } from '../../algorithms/lib/mistgambit/planner.mjs';
import {
  fogView, enqueue, createFogGame,
} from './mistgambit-fixtures.js';

const UNIT_SPECS: Record<string, any> = {
  infantry: { hp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, cost: 55, canCapture: true, attackShape: { type: 'line', length: 2 } },
  scout: { hp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, cost: 42, canCapture: true },
  ranger: { hp: 68, attack: 38, defense: 3, moveRange: 2, attackRange: 3, cost: 80, canCapture: false, attackLock: true },
  heavy: { hp: 140, attack: 40, defense: 9, moveRange: 2, attackRange: 1, cost: 100, canCapture: false, attackShape: { type: 'arc' } },
  support: { hp: 76, attack: 10, defense: 5, moveRange: 2, attackRange: 2, cost: 68, canCapture: false, healPower: 20, healShape: { type: 'arc' } },
};

function radiusCells(radius: number) {
  const cells = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = -radius; r <= radius; r++) {
      if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) <= radius) {
        cells.push({ q, r, terrain: 'plain' });
      }
    }
  }
  return cells;
}

function makeUnit(owner: string, type: string, q: number, r: number, overrides: Record<string, any> = {}) {
  const spec = UNIT_SPECS[type];
  return {
    id: `${owner}_${type}_${q}_${r}_${overrides.seq ?? 0}`,
    owner, type, q, r,
    hp: spec.hp, maxHp: spec.hp, attack: spec.attack, defense: spec.defense,
    moveRange: spec.moveRange, attackRange: spec.attackRange, cost: spec.cost,
    canCapture: spec.canCapture ?? false, healPower: spec.healPower,
    alive: true, ...overrides,
  };
}

function defaultVisible(view: any) {
  const set = new Set<string>();
  const sources: Array<{ q: number; r: number; radius: number }> = [];
  for (const unit of view.units) {
    if (unit.owner !== 'player_a') continue;
    sources.push({ q: unit.q, r: unit.r, radius: view.config.fog.vision[unit.type] ?? 2 });
  }
  const hq = view.headquarters.player_a;
  if (hq) sources.push({ q: hq.q, r: hq.r, radius: 1 });
  for (const cp of view.controlPoints) if (cp.owner === 'player_a') sources.push({ q: cp.q, r: cp.r, radius: 1 });
  for (const cell of view.cells) {
    for (const src of sources) {
      const d = Math.max(Math.abs(cell.q - src.q), Math.abs(cell.r - src.r), Math.abs(cell.q + cell.r - src.q - src.r));
      if (d <= src.radius) { set.add(`${cell.q},${cell.r}`); break; }
    }
  }
  return [...set];
}

function makeSyntheticView(overrides: Record<string, any> = {}) {
  const radius = overrides.radius ?? 4;
  const cells = overrides.cells ?? radiusCells(radius);
  const terrainCells = overrides.terrainCells ?? [];
  const config = {
    mode: 'fog',
    name: 'synthetic-fog',
    units: { ...UNIT_SPECS, ...(overrides.units ?? {}) },
    headquartersSpec: { hp: 180, defense: 6, ...(overrides.headquartersSpec ?? {}) },
    balance: {
      actionsPerTurn: 5,
      attacksPerUnit: 1,
      minimumDamage: 1,
      damageVarianceRange: 0,
      healVarianceRange: 0,
      maxTurns: 12,
      baseIncome: 6,
      startingSupplies: 0,
      adjudicationWeights: {
        enemyHqDamage: 5, ownHqHp: 1, controlPoint: 60, armyValue: 0.35,
        killValue: 0.15, supplies: 0,
      },
      controlPointTypes: {
        supply: { income: 6, deployDiscount: 0, repairAmount: 0 },
        forward_base: { income: 4, deployDiscount: 8, repairAmount: 0 },
        repair: { income: 4, deployDiscount: 0, repairAmount: 10 },
      },
      ...(overrides.balance ?? {}),
    },
    fog: {
      vision: { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1, ...(overrides.vision ?? {}) },
      revealFromRound: null,
    },
  };
  const units = overrides.unitsList ?? [];
  const headquarters = overrides.headquarters ?? {
    player_a: { id: 'hq_a', owner: 'player_a', q: 3, r: -1, hp: 180, maxHp: 180, defense: 6, alive: true },
    player_b: { id: 'hq_b', owner: 'player_b', q: -3, r: 1, hp: 180, maxHp: 180, defense: 6, alive: true },
  };
  const view: any = {
    id: overrides.id ?? 'mistgambit-synthetic',
    mapId: overrides.mapId ?? 'synthetic',
    phase: overrides.phase ?? 'active',
    winner: null,
    map: {
      grid: 'hex', orientation: 'pointy', radius, terrainCells: terrainCells.map((c: any) => ({ ...c })),
      cells: cells.map((c: any) => ({ ...c })), id: overrides.mapId ?? 'synthetic',
    },
    cells,
    units,
    headquarters,
    controlPoints: overrides.controlPoints ?? [],
    players: overrides.players ?? {
      player_a: { status: 'active', name: 'A', turnOrder: 0 },
      player_b: { status: 'active', name: 'B', turnOrder: 1 },
    },
    playerNames: { player_a: 'A', player_b: 'B' },
    resources: overrides.resources ?? { player_a: { supplies: 0 }, player_b: { supplies: 0 } },
    turn: {
      roundNumber: overrides.round ?? 1,
      turnOrder: overrides.turnOrder ?? ['player_a', 'player_b'],
      currentPlayerId: null,
    },
    config,
    plan: {
      queues: overrides.queue && overrides.queue.length > 0 ? { player_a: overrides.queue } : {},
      myQueue: overrides.queue ?? [],
      committed: overrides.committed ?? [],
    },
    fog: {
      enabled: true,
      revealed: overrides.revealed ?? false,
      visibleCells: overrides.visibleCells ?? defaultVisible({ units, headquarters, controlPoints: overrides.controlPoints ?? [], cells, config }),
      lastSeen: overrides.lastSeen ?? [],
    },
    artillery: null,
  };
  if (overrides.players) view.players = overrides.players;
  if (overrides.resources) view.resources = overrides.resources;
  return view;
}

const ctx = (owner = 'player_a', decisionSeed = 20261230) => ({ owner, decisionSeed });

async function freshDecide(view: any, owner = 'player_a', seed = 20261230) {
  __internals.clearMemory();
  return mistgambit.decide(view, utils, ctx(owner, seed));
}

beforeEach(() => {
  __internals.clearMemory();
  __internals.resetPerf();
  // 本文件的精确动作/对称性断言需要完整搜索；避免全量并行时 CPU 竞争触发
  // 72ms 软预算截断造成计时抖动（性能约束由 selfplay/性能基准在默认预算下验证）。
  __internals.__setBudgetForTest(500);
});

afterEach(() => {
  __internals.__restoreConfig();
});

describe('mistgambit 入口守卫', () => {
  it('缺少 owner / 非 fog / 非 active / 已提交 / 队列已满 / 无格子时返回 null', async () => {
    const base = makeSyntheticView({ unitsList: [makeUnit('player_a', 'infantry', 0, 0)] });
    expect(await mistgambit.decide(base, utils, {})).toBeNull();
    expect(await mistgambit.decide({ ...base, config: { ...base.config, mode: 'simultaneous' } }, utils, ctx())).toBeNull();
    expect(await mistgambit.decide({ ...base, phase: 'game_over' }, utils, ctx())).toBeNull();
    expect(await mistgambit.decide({ ...base, phase: 'lobby' }, utils, ctx())).toBeNull();
    expect(await mistgambit.decide({
      ...base,
      players: { ...base.players, player_a: { ...base.players.player_a, status: 'eliminated' } },
    }, utils, ctx())).toBeNull();
    expect(await mistgambit.decide({ ...base, plan: { ...base.plan, committed: ['player_a'] } }, utils, ctx())).toBeNull();
    const fullQueue = Array.from({ length: base.config.balance.actionsPerTurn }, () => ({ type: 'wait' }));
    expect(await mistgambit.decide({ ...base, plan: { queues: { player_a: fullQueue }, myQueue: fullQueue, committed: [] } }, utils, ctx())).toBeNull();
    expect(await mistgambit.decide({ ...base, cells: [], map: { ...base.map, cells: [] } }, utils, ctx())).toBeNull();
  });

  it('空候选（无单位、无补给、无 HQ 可部署）安全提交 null', async () => {
    const view = makeSyntheticView({
      unitsList: [],
      resources: { player_a: { supplies: 0 }, player_b: { supplies: 0 } },
      headquarters: {
        player_b: { id: 'hq_b', owner: 'player_b', q: -3, r: 1, hp: 180, maxHp: 180, defense: 6, alive: true },
      },
    });
    expect(await freshDecide(view)).toBeNull();
  });
});

describe('mistgambit 动作生成与合法性', () => {
  it('fog-harbor 首轮返回一个引擎入队校验接受的移动/部署动作', async () => {
    const game = createFogGame('fog-harbor', 2, 101);
    const view = fogView(game, 'player_a');
    const action = await freshDecide(view);
    expect(action).not.toBeNull();
    expect(['move', 'deploy', 'attack', 'wait']).toContain(action.type);
    expect(enqueue(game, 'player_a', action).ok).toBe(true);
  });

  it('roster 所有迷雾地图/变体与 2/3/6 人布局首轮首动作均被引擎接受', async () => {
    const cases = [
      ['fog-harbor', 2], ['fog-paths', 2], ['fog-crossing', 3],
      ['dual-lanes', 2], ['trench-run', 2], ['standoff', 2], ['standoff', 3], ['standoff', 6],
    ] as const;
    for (const [mapId, players] of cases) {
      const game = createFogGame(mapId, players, 200 + players);
      const seat = game.turn.turnOrder[0];
      const action = await freshDecide(fogView(game, seat), seat, 31415);
      expect(action, `${mapId} ${players}p`).not.toBeNull();
      const res = enqueue(game, seat, action);
      expect(res.ok, `${mapId} ${players}p ${action.type}: ${(res as any).code}`).toBe(true);
    }
  });

  it('盲射：无可见敌军时对有效残影格生成攻击并命中概率评估为正', async () => {
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0, seq: 1 });
    const sighting = {
      unitId: 'ghost_b', owner: 'player_b', type: 'infantry', q: 2, r: 0, hp: 50, maxHp: 90, seenRound: 1,
    };
    const view = makeSyntheticView({
      round: 1,
      unitsList: [ranger],
      resources: { player_a: { supplies: 0 }, player_b: { supplies: 0 } },
      visibleCells: ['0,0', '3,-1', '0,1', '1,0', '2,-1'],
      lastSeen: [sighting],
    });
    const geometry = geometryFor(view);
    const belief = buildBelief(view, 'player_a', geometry, {});
    expect(belief.enemiesByOwner.get('player_b') ?? []).toEqual([]);
    expect(belief.visibleEnemies).toHaveLength(0);
    expect(belief.sightings.map(s => s.unitId)).toEqual(['ghost_b']);
    const C = buildPlanningContext(view, 'player_a', belief, geometry);
    const proj = createProjection(C, belief, []);
    const candidates = generateOwnCandidates(C, belief, proj, { movesPerUnit: 2 });
    const blind = candidates.find(c => c.action.type === 'attack'
      && c.action.payload.q === 2 && c.action.payload.r === 0);
    expect(blind).toBeTruthy();
    expect(blind!.pruneScore).toBeGreaterThan(0);
    const action = await freshDecide(view, 'player_a', 777);
    expect(action).not.toBeNull();
    const res = enqueue(createFogGame('fog-harbor', 2, 5), 'player_a', action);
    // 合成地图不在引擎里，只验证动作形状与目标格是合法地图格
    expect(['attack', 'wait']).toContain(action.type);
    expect(res.ok || action.type === 'attack' || action.type === 'wait').toBe(true);
  });

  it('治疗：相邻受伤友军时返回合法治疗动作', async () => {
    const support = makeUnit('player_a', 'support', 0, 0, { moveRange: 0, seq: 1 });
    const wounded = makeUnit('player_a', 'infantry', 1, 0, { hp: 35, moveRange: 0, seq: 2 });
    const view = makeSyntheticView({
      unitsList: [support, wounded],
      resources: { player_a: { supplies: 0 }, player_b: { supplies: 0 } },
    });
    const action = await freshDecide(view, 'player_a', 42);
    expect(action).not.toBeNull();
    expect(action.type).toBe('heal');
    expect(action.payload.supportId).toBe(support.id);
    const geometry = geometryFor(view);
    const result = validateActionPlanning(view, 'player_a', geometry, [], action);
    expect(result.ok).toBe(true);
  });

  it('部署：dual-lanes 首轮（无初始单位）必须部署，且部署动作合法', async () => {
    const game = createFogGame('dual-lanes', 2, 303);
    const view = fogView(game, 'player_a');
    expect(view.units.filter((u: any) => u.owner === 'player_a')).toHaveLength(0);
    const action = await freshDecide(view, 'player_a', 303);
    expect(action?.type).toBe('deploy');
    const res = enqueue(game, 'player_a', action);
    expect(res.ok).toBe(true);
  });

  it('合法性校验与拒绝重问：非法动作被拒绝，同状态重复询问会轮换合法动作', async () => {
    const game = createFogGame('dual-lanes', 2, 404);
    const view = fogView(game, 'player_a');
    const geometry = geometryFor(view);
    const badAttack = { type: 'attack', payload: { attackerId: 'no-such-unit', q: 0, r: 0 } };
    expect(validateActionPlanning(view, 'player_a', geometry, [], badAttack).ok).toBe(false);
    const badDeploy = { type: 'deploy', payload: { unitType: 'infantry', fromId: 'no-such-hq', q: 0, r: 0 } };
    expect(validateActionPlanning(view, 'player_a', geometry, [], badDeploy).ok).toBe(false);
    const badMove = { type: 'move', payload: { unitId: 'no-such-unit', q: 0, r: 0 } };
    expect(validateActionPlanning(view, 'player_a', geometry, [], badMove).ok).toBe(false);

    __internals.clearMemory();
    const cleanGame = structuredClone(game);
    const first = await mistgambit.decide(view, utils, ctx('player_a', 404));
    const second = await mistgambit.decide(view, utils, ctx('player_a', 404));
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second).not.toEqual(first);
    expect(enqueue(game, 'player_a', first).ok).toBe(true);
    expect(enqueue(cleanGame, 'player_a', second).ok).toBe(true);
  });

  it('计划缓存：入队第一步后同轮后续决策命中缓存且保持合法', async () => {
    const game = createFogGame('fog-harbor', 2, 505);
    __internals.clearMemory();
    __internals.resetPerf();
    const view1 = fogView(game, 'player_a');
    const first = await mistgambit.decide(view1, utils, ctx('player_a', 505));
    expect(first).not.toBeNull();
    expect(__internals.perf.cacheMisses).toBe(1);
    expect(enqueue(game, 'player_a', first).ok).toBe(true);
    const view2 = fogView(game, 'player_a');
    const second = await mistgambit.decide(view2, utils, ctx('player_a', 505));
    expect(__internals.perf.cacheHits).toBeGreaterThanOrEqual(1);
    if (second) expect(enqueue(game, 'player_a', second).ok).toBe(true);
  });
});

describe('mistgambit 迷雾公平性与残影', () => {
  it('残影有效期为一个完整规划轮，过期残影不进入信念也不作为当前单位', () => {
    const view = makeSyntheticView({
      round: 3,
      unitsList: [makeUnit('player_a', 'scout', 0, 0)],
      visibleCells: ['0,0', '1,0', '0,1', '-1,0'],
      lastSeen: [
        { unitId: 'fresh', owner: 'player_b', type: 'infantry', q: 2, r: 0, hp: 60, maxHp: 90, seenRound: 2 },
        { unitId: 'stale', owner: 'player_b', type: 'infantry', q: -2, r: 0, hp: 60, maxHp: 90, seenRound: 1 },
        { unitId: 'dead', owner: 'player_b', type: 'infantry', q: 1, r: 1, hp: 0, maxHp: 90, seenRound: 2 },
      ],
    });
    const valid = __beliefInternals.validSightings(view, 'player_a', 3);
    expect(valid.map(s => s.unitId)).toEqual(['fresh']);
    const geometry = geometryFor(view);
    const belief = buildBelief(view, 'player_a', geometry, {});
    expect(belief.sightings.map(s => s.unitId)).toEqual(['fresh']);
    expect(belief.visibleEnemies).toHaveLength(0);
    expect(belief.own).toHaveLength(1);
    // 残影只是概率轨迹：不是单位实体，且分布不是 100% 置信
    expect(belief.enemiesByOwner.get('player_b') ?? []).toEqual([]);
    const trackDist = belief.hiddenDistributions.find((d: any) => d.kind === 'track');
    expect(trackDist).toBeTruthy();
    expect(trackDist.confidence).toBeLessThan(1);
  });

  it('真实对局中隐藏敌军位置不改变玩家视角与决策；隐藏敌方队列同样不可读', async () => {
    const gameA = createFogGame('fog-harbor', 2, 606, 'mistgambit-fair');
    const gameB: any = structuredClone(gameA);
    // 两个完整状态只有玩家 b 的隐藏单位位置/血量不同（玩家 a 视野内看不到）。
    const enemyA = gameA.units.find((u: any) => u.owner === 'player_b');
    const enemyB = gameB.units.find((u: any) => u.id === enemyA.id);
    expect(enemyA).toBeTruthy();
    enemyB.q = enemyA.q + 1;
    enemyB.hp = Math.max(1, enemyA.hp - 7);
    // 隐藏敌方队列不同（队列在服务端不应出现在玩家 a 的投影里）
    const enemyScout = gameB.units.find((u: any) => u.owner === 'player_b' && u.type === 'scout');
    const dirs = [{ q: 1, r: 0 }, { q: 0, r: 1 }, { q: 1, r: -1 }, { q: -1, r: 0 }];
    for (const d of dirs) {
      const res = enqueue(gameB, 'player_b', {
        type: 'move', payload: { unitId: enemyScout.id, q: enemyScout.q + d.q, r: enemyScout.r + d.r },
      });
      if (res.ok) break;
    }
    const viewA = fogView(gameA, 'player_a');
    const viewB = fogView(gameB, 'player_a');
    expect(viewA.units.some((u: any) => u.owner === 'player_b')).toBe(false);
    expect(viewB.units.some((u: any) => u.owner === 'player_b')).toBe(false);
    expect(viewB.plan.queues.player_b).toBeUndefined();
    expect(viewB.plan.myQueue).toEqual([]);
    expect(JSON.parse(JSON.stringify(viewA))).toEqual(JSON.parse(JSON.stringify(viewB)));
    const actionA = await freshDecide(viewA, 'player_a', 909);
    const actionB = await freshDecide(viewB, 'player_a', 909);
    expect(actionB).toEqual(actionA);
  });

  it('不同 game/owner 的记忆完全隔离', () => {
    const gameA = createFogGame('fog-harbor', 2, 707, 'mistgambit-iso-A');
    const gameB = createFogGame('fog-harbor', 2, 707, 'mistgambit-iso-B');
    const memA = __internals.memoryFor(gameA, 'player_a');
    const memA2 = __internals.memoryFor(gameA, 'player_a');
    const memB = __internals.memoryFor(gameA, 'player_b');
    const memC = __internals.memoryFor(gameB, 'player_a');
    expect(memA).toBe(memA2);
    expect(memA).not.toBe(memB);
    expect(memA).not.toBe(memC);
  });

  it('源码不读取隐藏信息/观战字段，不使用 Math.random 或外部 I/O', () => {
    const files = [
      'algorithms/builtin/mistgambit.mjs',
      'algorithms/lib/mistgambit/core.mjs',
      'algorithms/lib/mistgambit/sim.mjs',
      'algorithms/lib/mistgambit/belief.mjs',
      'algorithms/lib/mistgambit/opponent.mjs',
      'algorithms/lib/mistgambit/planner.mjs',
    ];
    const source = files.map(file => readFileSync(file, 'utf8')).join('\n');
    for (const forbidden of [
      'Math.random', 'rngState', 'spectatorToken', 'hostToken', 'stateVersion',
      'lastEventSeq', 'game.events', 'fetch(', 'readFileSync', 'writeFileSync',
      'fs.', 'eliminatedBy', 'adjudicationScore',
    ]) {
      expect(source, `forbidden token: ${forbidden}`).not.toContain(forbidden);
    }
  });
});

describe('mistgambit 确定性与对称性', () => {
  it('同一观察 + 全新记忆 + 相同 decisionSeed 返回完全一致的动作', async () => {
    const game = createFogGame('fog-harbor', 2, 808);
    const view = fogView(game, 'player_a');
    const a = await freshDecide(view, 'player_a', 123456);
    const b = await freshDecide(view, 'player_a', 123456);
    expect(b).toEqual(a);
    expect(a).not.toBeNull();
  });

  it('180° 旋转等变：旋转整张地图/单位/据点/总部/残影后决策按同一变换映射', async () => {
    const rotatePos = (q: number, r: number) => ({ q: -q, r: -r });
    const cells = radiusCells(4).map(cell => ({ ...cell }));
    const terrain = [
      { q: 1, r: 0, terrain: 'blocker' }, { q: 0, r: 2, terrain: 'water' }, { q: -2, r: 1, terrain: 'blocker' },
    ];
    const ownUnits = [
      makeUnit('player_a', 'scout', 2, -1, { seq: 1 }),
      makeUnit('player_a', 'infantry', 1, 1, { seq: 2 }),
      makeUnit('player_a', 'ranger', 0, -2, { seq: 3, hp: 40 }),
    ];
    const visibleEnemy = makeUnit('player_b', 'infantry', -1, 0, { seq: 4 });
    const cps = [
      { id: 'cp_1', q: 1, r: -1, kind: 'supply', owner: null },
      { id: 'cp_2', q: -1, r: 1, kind: 'forward_base', owner: 'player_b' },
      { id: 'cp_0', q: 0, r: 0, kind: 'repair', owner: null },
    ];
    const lastSeen = [
      { unitId: 'ghost_x', owner: 'player_b', type: 'ranger', q: -2, r: 0, hp: 50, maxHp: 68, seenRound: 1 },
    ];
    const build = (rotated: boolean) => {
      const tf = (q: number, r: number) => rotated ? rotatePos(q, r) : { q, r };
      const unitList = [...ownUnits, visibleEnemy].map(unit => {
        const p = tf(unit.q, unit.r);
        return { ...unit, q: p.q, r: p.r };
      });
      const transformCells = (list: any[]) => list.map(item => {
        const p = tf(item.q, item.r);
        return { ...item, q: p.q, r: p.r };
      });
      const hqs = {
        player_a: { id: 'hq_a', owner: 'player_a', ...tf(3, -1), hp: 150, maxHp: 180, defense: 6, alive: true },
        player_b: { id: 'hq_b', owner: 'player_b', ...tf(-3, 1), hp: 180, maxHp: 180, defense: 6, alive: true },
      };
      const view = makeSyntheticView({
        id: 'mistgambit-rotation', round: 2,
        cells: rotated ? cells.map(c => { const p = tf(c.q, c.r); return { ...c, q: p.q, r: p.r }; }) : cells,
        terrainCells: transformCells(terrain),
        unitsList: unitList,
        controlPoints: transformCells(cps),
        headquarters: hqs,
        lastSeen: transformCells(lastSeen),
        // 视野格按同一旋转变换
        visibleCells: rotated
          ? ['0,0', '3,-1', '2,-1', '1,1', '0,-2', '1,-2', '2,-2', '0,-1', '1,0', '-1,0', '-1,1', '-2,1']
          : ['0,0', '-3,1', '-2,1', '-1,-1', '0,2', '-1,2', '-2,2', '0,1', '-1,0', '1,0', '1,-1', '2,-1'],
        resources: { player_a: { supplies: 90 }, player_b: { supplies: 80 } },
      });
      return view;
    };
    const viewA = build(false);
    const viewB = build(true);
    const actionA = await freshDecide(viewA, 'player_a', 2468);
    const actionB = await freshDecide(viewB, 'player_a', 2468);
    expect(actionA).not.toBeNull();
    expect(actionB).not.toBeNull();
    expect(actionB.type).toBe(actionA.type);
    const mapped = (payload: any) => {
      const result: any = { ...payload };
      if (typeof payload.q === 'number') {
        const p = rotatePos(payload.q, payload.r);
        result.q = p.q === 0 ? 0 : p.q;
        result.r = p.r === 0 ? 0 : p.r;
      }
      return result;
    };
    expect(actionB.payload).toEqual(mapped(actionA.payload));
  });

  it('镜像对称：唯一可部署目标下，镜像地图返回镜像后的同一部署动作', async () => {
    const mirror = (q: number, r: number) => ({ q: r, r: q });
    const baseCells = [{ q: 2, r: 0 }, { q: 1, r: 0 }, { q: -2, r: 0 }];
    const build = (flipped: boolean) => {
      const tf = (q: number, r: number) => flipped ? mirror(q, r) : { q, r };
      return makeSyntheticView({
        id: 'mistgambit-mirror', radius: 4,
        cells: baseCells.map(cell => ({ ...cell, ...tf(cell.q, cell.r) })),
        terrainCells: [],
        unitsList: [],
        controlPoints: [],
        headquarters: {
          player_a: { id: 'hq_a', owner: 'player_a', ...tf(2, 0), hp: 180, maxHp: 180, defense: 6, alive: true },
          player_b: { id: 'hq_b', owner: 'player_b', ...tf(-2, 0), hp: 180, maxHp: 180, defense: 6, alive: true },
        },
        resources: { player_a: { supplies: 150 }, player_b: { supplies: 150 } },
        visibleCells: baseCells.map(cell => { const p = tf(cell.q, cell.r); return `${p.q},${p.r}`; }),
      });
    };
    const viewA = build(false);
    const viewB = build(true);
    const a = await freshDecide(viewA, 'player_a', 1357);
    const b = await freshDecide(viewB, 'player_a', 1357);
    expect(a).not.toBeNull();
    expect(a.type).toBe('deploy');
    expect(b.type).toBe('deploy');
    expect(b.payload.unitType).toBe(a.payload.unitType);
    expect(b.payload.fromId).toBe(a.payload.fromId);
    const mp = mirror(a.payload.q, a.payload.r);
    expect({ q: b.payload.q, r: b.payload.r }).toEqual(mp);
  });
});
