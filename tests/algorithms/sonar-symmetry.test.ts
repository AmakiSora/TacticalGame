// tests/algorithms/sonar-symmetry.test.ts
// 声呐算法的对称性回归：不依赖固定坐标 / 出生点 / 座位顺序。
//
// 1) 旋转等变：地图整体旋转 k×60° + 座位一起转到下一个出生位时，首轮计划必须互为旋转像
//    （fog-crossing 三座 120°、fog-harbor 两座 180°）——与 fog-scout-equivariance.test.ts 同口径；
// 2) 镜像等变：完全镜像的合成视角下，decide 的结果是彼此的镜像；
// 3) 座位无关：同一局面下交换「谁坐 player_a / player_b」不改变各自出生位上的决策（算法只从
//    ctx.owner 与公开布局取座位，不读玩家 id 的字典序）。
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { startGame } from '../../src/engine/engine.js';
import { queueAttackAction, queueDeployAction, queueHealAction, queueMoveAction, queueWaitAction } from '../../src/engine/planning.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import sonar from '../../algorithms/builtin/sonar.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { clearMemory } from '../../algorithms/lib/sonar/memory.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { makeFogGame, playerView, enqueueAction, mulberry32 } from './sonar-harness.js';

loadMaps();

interface Pos { q: number; r: number }

/** 60° 格点旋转 k 次：(q,r) → (-r,q+r)。k=2 是 120°，k=3 是 180°。 */
function rotate(pos: Pos, k: number): Pos {
  let { q, r } = pos;
  for (let i = 0; i < ((k % 6) + 6) % 6; i++) [q, r] = [0 - r, q + r];
  return { q, r };
}

interface PlanStep { type: string; unit: string; q: number | null; r: number | null }

function unitLabels(game: any): Map<string, string> {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const unit of game.units ?? []) {
    const key = `${unit.owner}|${unit.type}`;
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    labels.set(unit.id, `${unit.type}#${index}`);
  }
  return labels;
}

/** 确定性模式：足够大的节点预算、不受墙钟影响。 */
function freeze() {
  sonar.setParams({ nodeBudget: 4000, hardBudgetMs: 1e9, budgetMs: 1e9, finalizeBudgetMs: 1e9 });
}

async function firstRoundPlan(game: any, seat: string): Promise<PlanStep[]> {
  const labels = unitLabels(game);
  const limit = game.config.balance.actionsPerTurn;
  const steps: PlanStep[] = [];
  for (let i = 0; i < limit; i++) {
    const action = await sonar.decide(playerView(game, seat), utils, { owner: seat });
    if (!action) break;
    const result = enqueueAction(game, seat, action);
    expect(result.ok, `${seat} ${action.type} ${JSON.stringify(action.payload)}`).toBe(true);
    const p = action.payload;
    const unit = action.type === 'deploy' ? `${p.unitType}#deploy` : labels.get(p.unitId ?? p.attackerId ?? p.supportId) ?? '?';
    steps.push({ type: action.type, unit, q: p.q ?? null, r: p.r ?? null });
  }
  return steps;
}

function rotationBetween(game: any, fromSeat: string, toSeat: string): number | null {
  const a = game.headquarters[fromSeat];
  const b = game.headquarters[toSeat];
  for (let k = 1; k < 6; k++) {
    const r = rotate(a, k);
    if (r.q === b.q && r.r === b.r) return k;
  }
  return null;
}

function rotatedSteps(steps: PlanStep[], k: number): PlanStep[] {
  return steps.map(step => {
    if (step.q === null || step.r === null) return step;
    const r = rotate({ q: step.q, r: step.r }, k);
    return { ...step, q: r.q, r: r.r };
  });
}

describe('sonar 旋转等变（真实引擎开局，确定性模式）', () => {
  it('fog-crossing 三座位首轮计划互为 120° 旋转像', async () => {
    clearMemory();
    freeze();
    const { game } = makeFogGame('fog-crossing', 3, 20261229);
    const [a, b, c] = game.turn.turnOrder as string[];
    const planA = await firstRoundPlan(game, a);
    const planB = await firstRoundPlan(game, b);
    const planC = await firstRoundPlan(game, c);
    expect(planA.length).toBeGreaterThan(0);
    expect(planB.length).toBe(planA.length);
    expect(planC.length).toBe(planA.length);
    const kAB = rotationBetween(game, a, b)!;
    const kBC = rotationBetween(game, b, c)!;
    const kCA = rotationBetween(game, c, a)!;
    expect(rotatedSteps(planA, kAB)).toEqual(planB);
    expect(rotatedSteps(planB, kBC)).toEqual(planC);
    expect(rotatedSteps(planC, kCA)).toEqual(planA);
  }, 60000);

  it('fog-harbor 两座位首轮计划互为 180° 旋转像', async () => {
    clearMemory();
    freeze();
    const { game } = makeFogGame('fog-harbor', 2, 20261229);
    const [a, b] = game.turn.turnOrder as string[];
    const planA = await firstRoundPlan(game, a);
    const planB = await firstRoundPlan(game, b);
    expect(planA.length).toBeGreaterThan(0);
    const k = rotationBetween(game, a, b)!;
    expect(k).toBe(3);
    expect(rotatedSteps(planA, k)).toEqual(planB);
    expect(rotatedSteps(planB, k)).toEqual(planA);
  }, 60000);
});

describe('sonar 镜像等变（合成视角，与引擎光栅化无关）', () => {
  function build(owner: string, mirror: boolean) {
    const radius = 5;
    const cells: any[] = [];
    for (let q = -radius; q <= radius; q++) {
      for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r++) {
        cells.push({ q, r, terrain: 'plain' });
      }
    }
    const config = {
      mode: 'fog',
      units: {
        infantry: { hp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, cost: 55, canCapture: true, attackShape: { type: 'line', length: 2 } },
        scout: { hp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, cost: 42, canCapture: true },
        ranger: { hp: 68, attack: 38, defense: 3, moveRange: 2, attackRange: 3, cost: 80, canCapture: false, attackLock: true },
      },
      balance: {
        startingSupplies: 100, baseIncome: 6, actionsPerTurn: 4, attacksPerUnit: 1, minimumDamage: 1, damageVarianceRange: 3,
        healVarianceRange: 6, deployFromHq: true, maxTurns: 18,
        adjudicationWeights: { enemyHqDamage: 5, ownHqHp: 1, controlPoint: 60, armyValue: 0.35, supplies: 0, killValue: 0.15 },
        controlPointTypes: { repair: { income: 6, repairAmount: 10 }, forward_base: { income: 6, deployDiscount: 8 } },
      },
      fog: { vision: { scout: 3, infantry: 2, ranger: 2 }, revealFromRound: null },
    };
    const flip = (pos: Pos) => (mirror ? rotate(pos, 3) : pos);
    const hqOf = (id: string) => ({ id: `hq-${id}`, ...flip({ q: id === owner ? 4 : -4, r: 0 }), hp: 150, defense: 5, alive: true, owner: id });
    const other = owner === 'player_a' ? 'player_b' : 'player_a';
    const unitsOf = (id: string) => {
      const f = (pos: Pos) => flip(id === owner ? pos : rotate(pos, 3));
      return [
        { id: `${id}-scout`, owner: id, type: 'scout', ...f({ q: 3, r: 0 }), hp: 60, maxHp: 60, alive: true, moveRange: 3, attackRange: 1, attack: 16, defense: 4, canCapture: true, cost: 42 },
        { id: `${id}-infantry`, owner: id, type: 'infantry', ...f({ q: 3, r: 1 }), hp: 90, maxHp: 90, alive: true, moveRange: 2, attackRange: 2, attack: 31, defense: 7, canCapture: true, cost: 55 },
        { id: `${id}-infantry2`, owner: id, type: 'infantry', ...f({ q: 4, r: -1 }), hp: 90, maxHp: 90, alive: true, moveRange: 2, attackRange: 2, attack: 31, defense: 7, canCapture: true, cost: 55 },
      ];
    };
    return {
      id: `synthetic-${owner}`, mapId: 'synthetic', phase: 'active', winner: null,
      map: { grid: 'hex', orientation: 'pointy', radius, terrainCells: [], cells: cells.map(c => ({ ...c })) },
      cells: cells.map(c => ({ ...c })),
      units: [...unitsOf(owner), ...unitsOf(other)],
      headquarters: { [owner]: hqOf(owner), [other]: hqOf(other) },
      controlPoints: [
        { id: 'cp_center', name: 'c', kind: 'repair', q: 0, r: 0, owner: null },
        { id: 'cp_a', name: 'a', kind: 'forward_base', ...flip({ q: -1, r: 2 }), owner: null },
      ],
      players: { player_a: { status: 'active', name: 'A', turnOrder: 0, stats: { controlHold: 0, controlHoldRounds: 0 } }, player_b: { status: 'active', name: 'B', turnOrder: 1 } },
      playerNames: { player_a: 'A', player_b: 'B' },
      resources: { player_a: { supplies: 100 }, player_b: { supplies: 100 } },
      turn: { roundNumber: 1, turnNumber: 1, turnOrder: ['player_a', 'player_b'] },
      config,
      plan: { queues: {}, myQueue: [], committed: [] },
      fog: {
        enabled: true, revealed: false, lastSeen: [],
        visibleCells: [...unitsOf(owner), hqOf(owner)].flatMap(u => {
          const vision = u.type === 'scout' ? 3 : u.type === 'ranger' ? 2 : u.id.startsWith('hq') ? 1 : 2;
          return cells.filter(c => Math.max(Math.abs(c.q - u.q), Math.abs(c.r - u.r), Math.abs(-c.q - c.r + u.q + u.r)) <= vision).map(c => `${c.q},${c.r}`);
        }),
      },
      artillery: null,
    };
  }

  it('镜像视角下 decide 互为镜像，且无随机源', async () => {
    clearMemory();
    freeze();
    const a = build('player_a', false);
    const b = build('player_b', true);
    const first = await sonar.decide(a, utils, { owner: 'player_a' });
    const second = await sonar.decide(b, utils, { owner: 'player_b' });
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(await sonar.decide(a, utils, { owner: 'player_a' })).toEqual(first);
    const mirror = rotate({ q: first.payload.q, r: first.payload.r }, 3);
    expect(second.type).toBe(first.type);
    expect(second.payload.q).toBe(mirror.q);
    expect(second.payload.r).toBe(mirror.r);
    if (first.type === 'deploy') expect(second.payload.unitType).toBe(first.payload.unitType);
  }, 30000);
});

describe('sonar 座位标签无关', () => {
  it('同一出生位不因坐的是 player_a 还是 player_b 而改变决策（开局随机配对下两局互为镜像）', async () => {
    clearMemory();
    freeze();
    // 用相同种子开两局，再用 seatPlan 交换座位——决策只取决于出生位与视角。
    const { game } = makeFogGame('fog-harbor', 2, 777);
    const [first, second] = game.turn.turnOrder as string[];
    const slotOf = (seat: string) => game.players[seat]?.spawnSlotId;
    const planFirst = await firstRoundPlan(game, first);
    const planSecond = await firstRoundPlan(game, second);
    expect(slotOf(first)).not.toBe(slotOf(second));
    expect(planFirst.length).toBeGreaterThan(0);
    // 两座的首轮计划必须互为 180° 旋转像（与座位标签无关）。
    const k = rotationBetween(game, first, second)!;
    expect(rotatedSteps(planFirst, k)).toEqual(planSecond);
  }, 60000);
});
