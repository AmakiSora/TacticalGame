// tests/algorithms/sonar-simulator.test.ts
// 声呐算法自建结算镜像（algorithms/lib/sonar/sim.mjs）与真实引擎
// （src/engine/simultaneousResolve.ts + simultaneous.ts）的差分测试：
// 真实引擎开局 → 每轮给每个座位排一份随机合法计划（含移动/攻击/盲射/治疗/部署/爆破/待命，
// 故意制造撞格、占用、级联作废等失败）→ 先用镜像结算一遍（随机数与引擎同状态逐值对账），
// 再让引擎真正结算 → 逐项比对单位站位/血量/存活、总部、据点归属、补给、每个动作的结果与
// 失败原因、统计计数、轮号与终局。
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueDemolishAction, queueHealAction,
  queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import type { GameState } from '../../src/types.js';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { Board } from '../../algorithms/lib/sonar/board.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { readConfig } from '../../algorithms/lib/sonar/config.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import {
  buildWorld, snapshotPlanPositions, simStep, simRoundEnd,
} from '../../algorithms/lib/sonar/sim.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import { decidePlanAction } from '../../algorithms/lib/random-plan.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { makeFogGame, mulberry32 } from './sonar-harness.js';

loadMaps();

/** 与 src/engine/random.ts nextGameRandom 同一口径的掷骰克隆（不碰 game.rngState）。 */
function engineRngClone(initialState: number) {
  let state = initialState >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Queued { id: string; type: string; owner: string; payload: any }

/** 全量视角（差分测试只验结算镜像，不给算法用）。 */
function fullView(game: GameState, owner: string) {
  const myQueue = (game.plan?.queues?.[owner as keyof typeof game.plan.queues] ?? []).map(action => ({ ...action }));
  return {
    cells: game.cells.map(cell => ({ ...cell })),
    map: { terrainCells: game.map.terrainCells.map((cell: any) => ({ ...cell })) },
    units: game.units.map(unit => ({ ...unit })),
    headquarters: structuredClone(game.headquarters),
    controlPoints: game.controlPoints.map(point => ({ ...point })),
    config: game.config,
    resources: structuredClone(game.resources),
    plan: { myQueue, committed: [...(game.plan?.committed ?? [])] },
    turn: { roundNumber: game.turn.roundNumber },
    fog: { revealed: true, lastSeen: [] },
    artillery: null,
  };
}

/** 随机合法计划：以 random-plan 枚举为主，随机掺入待命与重装爆破。 */
function randomPlan(game: GameState, owner: string, rng: () => number, earlierPlans?: Record<string, Queued[]>): Queued[] {
  const queued: Queued[] = [];
  const ap = game.config.balance.actionsPerTurn;
  const queueOf = () => (game.plan!.queues as Record<string, any[]>)[owner] ?? [];
  const push = (result: any) => {
    if (!result?.ok) return false;
    const stored = queueOf().at(-1);
    queued.push({ id: stored.id, type: stored.type, owner, payload: toPayload(stored) });
    return true;
  };
  // 对抗性开头（约一半概率）：故意制造结算期才判定失败的动作——
  // a) 踩向敌方单位/总部所在格（destination_occupied，且该单位后续动作全部级联作废）；
  // b) 对空格盲射（missed）；
  // c) 两名玩家都可能踩向的中央格（destination_conflict）。
  const mine = game.units.filter(u => u.owner === owner && u.alive);
  const foes = game.units.filter(u => u.owner !== owner && u.alive);
  const view0 = fullView(game, owner);
  const roll0 = rng();
  if (roll0 < 0.35 && mine.length > 0) {
    const unit = mine[Math.floor(rng() * mine.length)];
    const targets = [
      ...foes.map(u => ({ q: u.q, r: u.r })),
      ...Object.values(game.headquarters).filter(hq => hq.alive && hq.owner !== owner).map(hq => ({ q: hq.q, r: hq.r })),
    ];
    const reach = targets.filter(t =>
      utils.hexDistance(unit, t) <= unit.moveRange && !(unit.q === t.q && unit.r === t.r)
      && utils.terrainAt(view0, t) === 'plain');
    if (reach.length > 0) {
      const t = reach[Math.floor(rng() * reach.length)];
      push(queueMoveAction(game, owner as never, unit.id, t.q, t.r));
    }
  } else if (roll0 < 0.5 && mine.length > 0) {
    const unit = mine[Math.floor(rng() * mine.length)];
    if (unit.attackRange > 0) {
      const empties = utils.neighbors(unit).filter((pos: any) =>
        utils.terrainAt(view0, pos) === 'plain' && !game.units.some(u => u.alive && u.q === pos.q && u.r === pos.r));
      if (empties.length > 0) {
        const t = empties[Math.floor(rng() * empties.length)];
        push(queueAttackAction(game, owner as never, unit.id, t.q, t.r));
      }
    }
  } else if (roll0 < 0.65 && mine.length > 0) {
    const unit = mine[Math.floor(rng() * mine.length)];
    const center = { q: 0, r: 0 };
    if (utils.hexDistance(unit, center) <= unit.moveRange
      && game.cells.some((c: any) => c.q === 0 && c.r === 0 && c.terrain === 'plain')
      && !(unit.q === 0 && unit.r === 0)) {
      push(queueMoveAction(game, owner as never, unit.id, 0, 0));
    }
  }
  const length = queued.length + Math.floor(rng() * ap);
  // d) 踩向己方单位/总部所在格：destination_occupied，并让该单位后续动作级联作废；
  // e) 部署到已占格：destination_occupied（部署失败不扣补给）；
  // f) 与先前玩家同一步踩同一格：destination_conflict。
  if (roll0 >= 0.65 && roll0 < 0.85 && mine.length > 0) {
    const unit = mine[Math.floor(rng() * mine.length)];
    const ownCells = [
      ...mine.filter(u => u.id !== unit.id).map(u => ({ q: u.q, r: u.r })),
      ...Object.values(game.headquarters).filter(hq => hq.alive && hq.owner === owner).map(hq => ({ q: hq.q, r: hq.r })),
    ];
    const reach = ownCells.filter(t => utils.hexDistance(unit, t) <= unit.moveRange && utils.terrainAt(view0, t) === 'plain');
    if (reach.length > 0) {
      const t = reach[Math.floor(rng() * reach.length)];
      if (push(queueMoveAction(game, owner as never, unit.id, t.q, t.r)) && rng() < 0.8) {
        // 同一单位在下一步继续行动（计划期按投影站位合法）→ 结算时级联作废 previous_action_failed。
        const follow = utils.neighbors(t).filter((pos: any) => utils.terrainAt(view0, pos) === 'plain')[0];
        if (follow && unit.attackRange > 0) {
          push(queueAttackAction(game, owner as never, unit.id, follow.q, follow.r));
        } else if (follow) {
          push(queueMoveAction(game, owner as never, unit.id, follow.q, follow.r));
        }
      }
    }
  } else if (roll0 >= 0.85 && roll0 < 0.93) {
    const hq = Object.values(game.headquarters).find(h => h.alive && h.owner === owner);
    if (hq) {
      const occupied = utils.neighbors(hq).filter((pos: any) =>
        utils.terrainAt(view0, pos) === 'plain' && mine.some(u => u.q === pos.q && u.r === pos.r));
      const types = Object.keys(game.config.units).filter(type => game.config.units[type as keyof typeof game.config.units].cost <= (game.resources[owner as keyof typeof game.resources]?.supplies ?? 0));
      if (occupied.length > 0 && types.length > 0) {
        const t = occupied[Math.floor(rng() * occupied.length)];
        const type = types[Math.floor(rng() * types.length)];
        push(queueDeployAction(game, owner as never, type, hq.id, t.q, t.r));
      }
    }
  } else if (roll0 >= 0.93 && earlierPlans) {
    const targets = Object.values(earlierPlans).flat()
      .filter(a => a.type === 'move' && a.payload.q !== undefined && a.payload.r !== undefined)
      .map(a => ({ q: a.payload.q, r: a.payload.r }));
    for (const unit of mine) {
      const hit = targets.find(t => utils.hexDistance(unit, t) <= unit.moveRange && utils.terrainAt(view0, t) === 'plain');
      if (hit && push(queueMoveAction(game, owner as never, unit.id, hit.q, hit.r))) break;
    }
  }
  for (let i = 0; i < length; i += 1) {
    const view = fullView(game, owner);
    const roll = rng();
    let result: any = null;
    let action: any = null;
    if (roll < 0.08) {
      action = { type: 'wait', payload: {} };
      result = queueWaitAction(game, owner as never);
    } else if (roll < 0.16) {
      const heavy = game.units.find(u => u.owner === owner && u.alive && u.type === 'heavy');
      if (heavy) {
        const candidates = utils.neighbors(heavy).filter((pos: any) =>
          utils.terrainAt(view, pos) === 'blocker' && game.cells.some((c: any) => c.q === pos.q && c.r === pos.r));
        if (candidates.length > 0) {
          const target = candidates[Math.floor(rng() * candidates.length)];
          action = { type: 'demolish', payload: { unitId: heavy.id, q: target.q, r: target.r } };
          result = queueDemolishAction(game, owner as never, heavy.id, target.q, target.r);
        }
      }
    }
    if (!action) {
      // 续排偏向中线与交战，让双方单位在几轮内相遇（撞格 / 踩占等分支才有机会出现）。
      let bestScore = -Infinity;
      for (let k = 0; k < 6; k += 1) {
        const candidate = decidePlanAction(view, utils, { owner, rng });
        if (!candidate) break;
        let score = rng();
        if (candidate.type === 'move') score += 10 - utils.hexDistance(candidate.payload, { q: 0, r: 0 });
        if (candidate.type === 'attack') score += 8;
        if (candidate.type === 'heal') score += 6;
        if (score > bestScore) { bestScore = score; action = candidate; }
      }
      if (!action) break;
      const p = action.payload;
      if (action.type === 'attack') result = queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
      else if (action.type === 'heal') result = queueHealAction(game, owner as never, p.supportId, p.q, p.r);
      else if (action.type === 'move') result = queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
      else result = queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    }
    if (!push(result)) break;
  }
  return queued;
}

function toPayload(stored: any) {
  return {
    unitId: stored.unitId, attackerId: stored.attackerId, supportId: stored.supportId,
    unitType: stored.unitType, fromId: stored.fromId, q: stored.q, r: stored.r,
  };
}

function byOwnerPos(a: { owner: string; q: number; r: number }, b: { owner: string; q: number; r: number }) {
  return a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : a.q - b.q || a.r - b.r;
}

function snapshotReal(game: GameState) {
  return {
    units: game.units.map(u => ({ owner: u.owner, type: u.type, q: u.q, r: u.r, hp: u.hp, alive: u.alive })),
    hqs: Object.fromEntries(Object.entries(game.headquarters).map(([id, hq]) => [id, { hp: hq.hp, alive: hq.alive }])),
    cps: Object.fromEntries(game.controlPoints.map(cp => [cp.id, cp.owner])),
    supplies: Object.fromEntries(Object.entries(game.resources).map(([id, r]) => [id, r.supplies])),
    stats: Object.fromEntries(Object.entries(game.players).map(([id, p]) => [id, {
      headquartersDamage: p.stats.headquartersDamage, killValue: p.stats.killValue,
      controlHold: p.stats.controlHold, controlHoldRounds: p.stats.controlHoldRounds,
    }])),
    round: game.turn.roundNumber,
    phase: game.phase,
    winner: game.winner,
    status: Object.fromEntries(Object.entries(game.players).map(([id, p]) => [id, p.status])),
    terrain: game.map.terrainCells.map((c: any) => `${c.q},${c.r}:${c.terrain}`).sort(),
  };
}

function runMirror(game: GameState, players: string[], plans: Record<string, Queued[]>, rngState: number) {
  const board = new Board(fullView(game, players[0]));
  const cfg = readConfig(game);
  const ctx = {
    board, cfg,
    hold: players.map(id => game.players[id as keyof typeof game.players]?.stats.controlHold ?? 0),
    holdRounds: players.map(id => game.players[id as keyof typeof game.players]?.stats.controlHoldRounds ?? 0),
  };
  const w = buildWorld(ctx, {
    units: game.units, headquarters: game.headquarters, controlPoints: game.controlPoints,
    players: game.players, resources: game.resources, turn: game.turn,
  }, players, []);
  snapshotPlanPositions(w);
  const order = game.turn.turnOrder.map(id => players.indexOf(id));
  const rng = engineRngClone(rngState);
  const maxSteps = Math.max(...players.map(id => plans[id].length));
  for (let step = 1; step <= maxSteps && !w.over; step += 1) {
    const actions: Record<number, any> = {};
    for (const id of players) {
      const queued = plans[id][step - 1];
      if (!queued) continue;
      actions[players.indexOf(id)] = { ...queued.payload, type: queued.type, ref: queued };
    }
    simStep(ctx, w, actions, order, step, rng);
  }
  if (!w.over) simRoundEnd(ctx, w, order);
  return { w, ctx, order };
}

function mirrorSnapshot(w: any, players: string[]) {
  const unitOf = (p: number) => players[p];
  return {
    units: w.units.filter((u: any) => u.alive).map((u: any) => ({
      owner: unitOf(u.owner), type: u.type, q: u.q, r: u.r, hp: u.hp,
    })).sort(byOwnerPos),
    hqHp: players.map((_, p) => w.hqs[p].hp),
    hqAlive: players.map((_, p) => w.hqs[p].alive),
    cps: w.cps.map((c: any) => [c.id, c.owner < 0 ? null : players[c.owner]]),
    supplies: players.map((_, p) => w.supplies[p]),
    hqDamage: players.map((_, p) => w.hqDamage[p]),
    killValue: players.map((_, p) => w.killValue[p]),
    hold: players.map((_, p) => w.hold[p]),
    holdRounds: players.map((_, p) => w.holdRounds[p]),
    round: w.round,
    over: w.over,
    winner: w.winner === undefined || w.winner === null ? null : players[w.winner],
    status: players.map((_, p) => w.status[p]),
    outcomes: w.outcomes.map((o: any) => ({
      id: o.a?.ref?.id,
      status: o.status, reason: o.reason ?? null,
    })),
  };
}

function realSnapshotAfter(game: GameState, before: ReturnType<typeof snapshotReal>, players: string[], resolved: any) {
  const after = snapshotReal(game);
  const outcomes: { id: string; status: string; reason: string | null }[] = [];
  for (const id of players) {
    for (const o of resolved?.results?.[id] ?? []) outcomes.push({ id: o.actionId, status: o.status, reason: o.reason ?? null });
  }
  return { after, outcomes, before };
}

const failureReasons = new Map<string, number>();

describe('sonar 结算镜像差分（自建 sim vs 真实引擎）', () => {
  const POOL: [string, number][] = [
    ['fog-harbor', 2], ['fog-paths', 2], ['fog-crossing', 3], ['trench-run', 2], ['standoff', 2], ['dual-lanes', 2],
  ];
  for (const [mapId, players] of POOL) {
    it(`${mapId} ${players}p：随机合法计划逐轮结算与引擎逐项一致`, async () => {
      const { game, bus } = makeFogGame(mapId, players, 2026 + players);
      const ids = Object.keys(game.players);
      const rng = mulberry32(99 + players);
      let rounds = 0;
      while (game.phase === 'active' && rounds < 6) {
        const plans: Record<string, Queued[]> = {};
        for (const id of ids) plans[id] = randomPlan(game, id, rng, plans);
        const before = snapshotReal(game);
        const rngState = game.rngState!;
        const { w } = runMirror(game, ids, plans, rngState);
        for (const id of game.turn.turnOrder) {
          if (game.phase !== 'active') break;
          const committed = commitAndMaybeResolve(game, bus, id as never);
          expect(committed.ok).toBe(true);
          if (game.turn.roundNumber !== before.round || game.phase === 'game_over') break;
        }
        const resolved = game.events.findLast(e => e.type === 'round_resolved');
        const real = realSnapshotAfter(game, before, ids, resolved?.payload);
        const mirror = mirrorSnapshot(w, ids);

        // 1) 存活单位：站位 / 血量
        const realUnits = real.after.units.filter(u => u.alive)
          .map(u => ({ owner: u.owner, type: u.type, q: u.q, r: u.r, hp: u.hp })).sort(byOwnerPos);
        expect(mirror.units, `round ${before.round} units`).toEqual(realUnits);
        // 2) 总部 / 据点 / 补给 / 统计 / 轮号 / 终局
        expect(mirror.hqHp, `round ${before.round} hq hp`).toEqual(ids.map(id => real.after.hqs[id].hp));
        expect(mirror.hqAlive).toEqual(ids.map(id => real.after.hqs[id].alive));
        expect(mirror.cps).toEqual(game.controlPoints.map(cp => [cp.id, cp.owner]));
        expect(mirror.supplies).toEqual(ids.map(id => real.after.supplies[id]));
        expect(mirror.hqDamage).toEqual(ids.map(id => real.after.stats[id].headquartersDamage));
        expect(mirror.killValue).toEqual(ids.map(id => real.after.stats[id].killValue));
        expect(mirror.hold).toEqual(ids.map(id => real.after.stats[id].controlHold));
        expect(mirror.holdRounds).toEqual(ids.map(id => real.after.stats[id].controlHoldRounds));
        expect(mirror.round).toBe(real.after.round);
        expect(mirror.over).toBe(real.after.phase === 'game_over');
        expect(mirror.winner).toBe(real.after.winner);
        expect(mirror.status).toEqual(ids.map(id => real.after.status[id]));
        // 3) 每个动作的结果与失败原因（按 actionId 对账）
        const realById = new Map(real.outcomes.map(o => [o.id, o]));
        for (const o of mirror.outcomes) {
          const r = realById.get(o.id);
          if (!r) continue; // 部署动作的 actionId 只存在于引擎队列里，镜像用坐标键，跳过
          expect({ status: o.status, reason: o.reason }, `round ${before.round} action ${o.id}`).toEqual({ status: r.status, reason: r.reason });
          if (r.status !== 'executed') failureReasons.set(`${r.status}:${r.reason ?? ''}`, (failureReasons.get(`${r.status}:${r.reason ?? ''}`) ?? 0) + 1);
        }
        // 引擎侧的失败数应与镜像一致（总数层面）
        const realFailed = real.outcomes.filter(o => o.status === 'failed').length;
        const mirrorFailed = w.outcomes.filter((o: any) => o.status === 'failed').length;
        expect(mirrorFailed, `round ${before.round} failed count`).toBe(realFailed);
        rounds += 1;
      }
    }, 120000);
  }
});

describe('sonar 结算镜像差分：失败分支覆盖', () => {
  it('六图随机对抗计划覆盖到占用/撞格/级联/落空等结算期分支', () => {
    const keys = [...failureReasons.keys()];
    const has = (reason: string) => keys.some(key => key.endsWith(reason));
    expect(has('destination_occupied')).toBe(true);
    expect(has('destination_conflict')).toBe(true);
    expect(has('previous_action_failed')).toBe(true);
    expect(has('missed') || keys.some(key => key.startsWith('missed'))).toBe(true);
  });
});
