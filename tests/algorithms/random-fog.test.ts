// tests/algorithms/random-fog.test.ts
// 迷雾随机算法（algorithms/builtin/random-fog.mjs）核心行为单元测试：
// 只消费服务端投影后的玩家视角——视野内敌军与残影格一起作为随机瞄准点（盲射）、
// 过期/己方/揭雾后的残影不再瞄准、隐藏单位不在 units 里就永远不会被瞄准，
// 以及真实 fog-harbor 对局上「按座位投影喂给算法、每个动作都被引擎入队校验接受」
// 的整轮回归。
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../src/events/bus.js';
import { startGame } from '../../src/engine/engine.js';
import {
  queueAttackAction, queueDeployAction, queueHealAction, queueMoveAction,
} from '../../src/engine/planning.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import { sanitizeGameForResponse } from '../../src/api/auth.js';
import { addLobbyPlayer, createLobby } from '../../src/state/store.js';
import type { GameState, PlayerId } from '../../src/types.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import randomFog from '../../algorithms/builtin/random-fog.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';

const UNIT_SPECS: Record<string, Record<string, unknown>> = {
  infantry: { hp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, cost: 55, canCapture: true, attackShape: { type: 'line', length: 2 } },
  scout: { hp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, cost: 42, canCapture: true },
  ranger: { hp: 68, attack: 38, defense: 3, moveRange: 2, attackRange: 3, cost: 80, canCapture: false, attackLock: true },
  support: { hp: 76, attack: 10, defense: 5, moveRange: 2, attackRange: 2, cost: 68, canCapture: false, healPower: 20 },
};

interface Sighting {
  unitId: string;
  owner: string;
  type: string;
  q: number;
  r: number;
  hp: number;
  maxHp: number;
  seenRound: number;
}

let unitSeq = 0;

function makeUnit(owner: string, type: string, q: number, r: number, overrides: Record<string, unknown> = {}) {
  const spec = UNIT_SPECS[type]!;
  unitSeq += 1;
  return {
    id: `u${unitSeq}_${owner}_${type}`,
    owner,
    type,
    q,
    r,
    hp: spec.hp,
    maxHp: spec.hp,
    moveRange: spec.moveRange,
    attackRange: spec.attackRange,
    alive: true,
    ...overrides,
  };
}

interface FogGameOverrides {
  /** 玩家视角里能看到的单位：自己全部 + 视野内敌军。隐藏敌军不在数组里。 */
  units?: Array<Record<string, unknown>>;
  lastSeen?: Sighting[];
  revealed?: boolean;
  round?: number;
  myQueue?: Array<Record<string, unknown>>;
  committed?: string[];
  supplies?: number;
}

/** 镜像服务端投影给某一座位的 fog 视角形状（units 过滤 + game.fog.lastSeen 数组）。 */
function makeFogView(overrides: FogGameOverrides = {}) {
  return {
    phase: 'active',
    config: {
      mode: 'fog',
      units: UNIT_SPECS,
      balance: {
        actionsPerTurn: 5,
        controlPointTypes: {
          supply: { income: 8, deployDiscount: 0 },
          forward_base: { income: 0, deployDiscount: 7 },
          repair: { income: 6, deployDiscount: 0 },
        },
      },
    },
    rules: { turn: 'simultaneous', elim: 'headquarters', fog: true },
    turn: { roundNumber: overrides.round ?? 1 },
    cells: [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }],
    map: { terrainCells: [] },
    units: overrides.units ?? [],
    headquarters: { player_b: { id: 'hq_b', q: 9, r: 9, alive: true, hp: 200, maxHp: 200 } },
    controlPoints: [],
    resources: { player_a: { supplies: overrides.supplies ?? 0 }, player_b: { supplies: 0 } },
    players: { player_a: { status: 'active' }, player_b: { status: 'active' } },
    plan: { queues: {}, myQueue: overrides.myQueue ?? [], committed: overrides.committed ?? [] },
    artillery: null,
    fog: {
      enabled: true,
      revealed: overrides.revealed ?? false,
      visibleCells: ['0,0', '1,0', '2,0', '3,0'],
      lastSeen: overrides.lastSeen ?? [],
    },
  };
}

const ghost = (q: number, r: number, seenRound = 1, owner = 'player_b') => ({
  unitId: `ghost_${owner}_${q}_${r}`, owner, type: 'scout', q, r, hp: 60, maxHp: 60, seenRound,
});

describe('random-fog blind fire', () => {
  it('aims at a last-seen cell when no enemy is visible — the ghost cell is a legal blind-fire aim point', async () => {
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0 });
    const view = makeFogView({ units: [ranger], lastSeen: [ghost(2, 0)] });
    for (let i = 0; i < 10; i++) {
      expect(await randomFog.decide(view, utils, { owner: 'player_a' })).toEqual({
        type: 'attack',
        payload: { attackerId: ranger.id, q: 2, r: 0 },
      });
    }
  });

  it('still respects shape and range for ghost cells', async () => {
    // ranger 射程 3：残影在射程外 → 没有任何候选，提交。
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0 });
    const view = makeFogView({ units: [ranger], lastSeen: [ghost(3, 1)] });
    view.cells.push({ q: 3, r: 1 });
    expect(await randomFog.decide(view, utils, { owner: 'player_a' })).toBeNull();
  });

  it('mixes visible enemies and ghost cells into one uniform draw', async () => {
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0 });
    const visible = makeUnit('player_b', 'scout', 1, 0);
    const view = makeFogView({ units: [ranger, visible], lastSeen: [ghost(2, 0)] });
    const aimed = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const action = await randomFog.decide(view, utils, { owner: 'player_a' }) as { payload: { q: number; r: number } };
      expect(action.type).toBe('attack');
      aimed.add(`${action.payload.q},${action.payload.r}`);
    }
    expect(aimed).toEqual(new Set(['1,0', '2,0']));
  });

  it('ignores sightings that expired, belong to own side, or appear after the fog is revealed', async () => {
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0 });
    // 残影只保留一个完整规划轮：第 3 轮看不到第 1 轮的残影。
    expect(await randomFog.decide(
      makeFogView({ units: [ranger], round: 3, lastSeen: [ghost(2, 0, 1)] }), utils, { owner: 'player_a' },
    )).toBeNull();
    // 第 2 轮仍能看到第 1 轮的残影。
    expect((await randomFog.decide(
      makeFogView({ units: [ranger], round: 2, lastSeen: [ghost(2, 0, 1)] }), utils, { owner: 'player_a' },
    ))?.type).toBe('attack');
    // 己方单位的「残影」不是目标；揭雾后残影清空，没有可见敌军就没有攻击。
    expect(await randomFog.decide(
      makeFogView({ units: [ranger], lastSeen: [ghost(2, 0, 1, 'player_a')] }), utils, { owner: 'player_a' },
    )).toBeNull();
    expect(await randomFog.decide(
      makeFogView({ units: [ranger], lastSeen: [ghost(2, 0)], revealed: true }), utils, { owner: 'player_a' },
    )).toBeNull();
  });

  it('never aims at a hidden enemy that is absent from the projected view', async () => {
    // 隐藏敌军站在 (1,0)，但投影里既没有它也没有残影：算法无从得知，只会原地提交。
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0 });
    expect(await randomFog.decide(makeFogView({ units: [ranger] }), utils, { owner: 'player_a' })).toBeNull();
  });
});

describe('random-fog plan constraints', () => {
  it('returns null without an owner, after committing, or once the action budget is spent', async () => {
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0 });
    const sighted = { units: [ranger], lastSeen: [ghost(1, 0)] };
    expect(await randomFog.decide(makeFogView(sighted), utils)).toBeNull();
    expect(await randomFog.decide(makeFogView({ ...sighted, committed: ['player_a'] }), utils, { owner: 'player_a' })).toBeNull();
    const filler = { type: 'wait' };
    expect(await randomFog.decide(
      makeFogView({ ...sighted, myQueue: [filler, filler, filler, filler, filler] }), utils, { owner: 'player_a' },
    )).toBeNull();
  });

  it('respects the per-unit attack limit for blind fire too', async () => {
    const ranger = makeUnit('player_a', 'ranger', 0, 0, { moveRange: 0 });
    const view = makeFogView({
      units: [ranger],
      lastSeen: [ghost(1, 0), ghost(2, 0)],
      myQueue: [{ type: 'attack', attackerId: ranger.id, q: 1, r: 0 }],
    });
    expect(await randomFog.decide(view, utils, { owner: 'player_a' })).toBeNull();
  });

  it('declares the fog rules axis and the fog mode only', async () => {
    // @ts-expect-error 注册表为 ESM .mjs，无类型声明
    const registry = await import('../../algorithms/registry.mjs');
    expect(registry.algorithmModes('random-fog')).toEqual(['fog']);
    expect(registry.algorithmRuleKeys('random-fog')).toEqual(['simultaneous+headquarters+fog']);
    expect(registry.algorithmSupportsMode('random-fog', 'fog')).toBe(true);
    expect(registry.algorithmSupportsMode('random-fog', 'simultaneous')).toBe(false);
    expect(registry.algorithmVersionedId('random-fog')).toBe('algo_random-fog@v1');
  });
});

describe('random-fog on a real fog-harbor game with the server projection', () => {
  function createFogGame(): GameState {
    const game = createLobby(`rfog-${Math.random().toString(36).slice(2, 8)}`, 'fog-harbor', {
      maxPlayers: 2,
      participate: true,
      playerName: 'A',
    });
    expect(addLobbyPlayer(game, 'B')).not.toBeNull();
    expect(startGame(game, new EventBus(), () => 0).ok).toBe(true);
    return game;
  }

  /** 与 local-worker decide 通道同口径：算法只拿本人座位的玩家投影。 */
  function playerView(game: GameState, seat: PlayerId) {
    return sanitizeGameForResponse(game, { kind: 'player', player: seat }) as Record<string, unknown>;
  }

  function enqueue(game: GameState, owner: string, action: { type: string; payload: Record<string, unknown> }) {
    const p = action.payload;
    if (action.type === 'attack') {
      return queueAttackAction(game, owner as never, String(p.attackerId), Number(p.q), Number(p.r));
    }
    if (action.type === 'heal') {
      return queueHealAction(game, owner as never, String(p.supportId), Number(p.q), Number(p.r));
    }
    if (action.type === 'move') {
      return queueMoveAction(game, owner as never, String(p.unitId), Number(p.q), Number(p.r));
    }
    if (action.type === 'deploy') {
      return queueDeployAction(game, owner as never, p.unitType as never, String(p.fromId), Number(p.q), Number(p.r));
    }
    throw new Error(`unexpected action type: ${action.type}`);
  }

  it('plans and commits a full round from projected views, for both seats, accepted by the engine', async () => {
    const bus = new EventBus();
    const game = createFogGame();
    const allUnitIds = new Set(game.units.map(unit => unit.id));

    for (const seat of ['player_a', 'player_b'] as const) {
      const view = playerView(game, seat);
      // 投影形状契约：fog.lastSeen 是数组，units 只含本单位与视野内敌军，对手计划队列被剥掉。
      const fog = view.fog as { enabled: boolean; lastSeen: unknown[]; visibleCells: string[] };
      expect(fog.enabled).toBe(true);
      expect(Array.isArray(fog.lastSeen)).toBe(true);
      // 视野内敌军必须站在 visibleCells 里：算法看到的敌军没有一个来自视野之外。
      for (const unit of view.units as Array<{ owner: string; q: number; r: number }>) {
        if (unit.owner !== seat) expect(fog.visibleCells, `敌军 ${unit.q},${unit.r} 不在视野内`).toContain(`${unit.q},${unit.r}`);
      }
      const plan = view.plan as { myQueue: unknown[]; queues: Record<string, unknown> };
      expect(plan.myQueue).toEqual([]);
      expect(Object.keys(plan.queues)).toEqual([]);

      let queued = 0;
      for (let step = 0; step < 10; step++) {
        const action = await randomFog.decide(view, utils, { owner: seat }) as
          { type: string; payload: Record<string, unknown> } | null;
        if (!action) break;
        // 盲射/攻击只瞄准格子，引用的单位 id 只可能是自己的（隐藏单位 id 从未进入视角）。
        const referenced = [action.payload.attackerId, action.payload.unitId, action.payload.supportId]
          .filter((id): id is string => typeof id === 'string');
        for (const id of referenced) {
          expect(game.units.find(unit => unit.id === id)?.owner, `${seat} 引用了别人的单位 ${id}`).toBe(seat);
          expect(allUnitIds.has(id), `${seat} 引用了不存在的单位 ${id}`).toBe(true);
        }
        expect(enqueue(game, seat, action).ok, `${seat} 的 ${action.type} 被引擎拒绝`).toBe(true);
        queued += 1;
        // 入队后重新取投影：myQueue 要反映刚排进去的动作。
        Object.assign(view, playerView(game, seat));
      }
      // 开局有兵有钱，随机算法至少能排一个动作（移动/部署/攻击）。
      expect(queued).toBeGreaterThan(0);
    }

    const before = game.turn.roundNumber;
    for (const seat of ['player_a', 'player_b'] as const) {
      commitAndMaybeResolve(game, bus, seat);
    }
    expect(game.turn.roundNumber).toBe(before + 1);
    expect(game.plan?.committed).toEqual([]);
  });
});
