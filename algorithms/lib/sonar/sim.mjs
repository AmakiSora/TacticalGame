// algorithms/lib/sonar/sim.mjs
//
// 声呐算法的对局世界与结算镜像：
// - World：把玩家视角（己方单位 + 可见敌军 + 公开的总部/据点/补给）压成紧凑的内部状态，
//   再按信念注入「幽灵单位」（推测的隐藏敌军）形成某个情景下的完整棋盘；
// - simStep / simRoundEnd：逐拍镜像 src/engine/simultaneousResolve.ts 与 simultaneous.ts 的
//   分步结算（级联预检 → 到达判定 → 部署/移动 → 爆破 → 待命 → 治疗与攻击同时净结算 →
//   死亡/淘汰 → 轮末占点/流量/翻盘补给/收入/维修），失败原因与引擎同一套字符串。
//
// 随机数由调用方注入：tests/algorithms/sonar-simulator.test.ts 用与引擎同状态的 mulberry32
// 逐值对账；搜索时用按 (情景, 步, 序号) 哈希的无状态确定性源，保证可复现与旋转等变。

import {
  cellIndex, cellDist, qOf, rOf, aimCells, canReach, T_PLAIN,
} from './board.mjs';
import { cpEffect } from './config.mjs';

const AIM_BUF = new Int16Array(8);

export function createUnit(cfg, owner, type, q, r, id, ghost = false) {
  const spec = cfg.specs[type];
  return {
    id, owner, type, ti: cfg.typeIndex[type] ?? 0, q, r,
    hp: spec.hp, maxHp: spec.hp, atk: spec.attack, def: spec.defense,
    move: spec.moveRange, range: spec.attackRange, cost: spec.cost,
    canCapture: spec.canCapture, healPower: spec.healPower,
    alive: true, attacks: 0, healed: false, ghost,
  };
}

/**
 * 由玩家视角构建世界。players 是 [me, ...enemies] 的玩家 id 数组（索引即内部玩家号）。
 * extras 是信念注入的幽灵单位 [{owner: idx, type, q, r, hp, id}]。
 */
export function buildWorld(ctx, game, players, extras = []) {
  const { cfg } = ctx;
  const units = [];
  for (const u of game.units ?? []) {
    if (!u || u.alive === false || !Number.isFinite(u.q) || !Number.isFinite(u.r)) continue;
    const p = players.indexOf(u.owner);
    if (p < 0) continue;
    const spec = cfg.specs[u.type] ?? {};
    units.push({
      id: u.id, owner: p, type: u.type, ti: cfg.typeIndex[u.type] ?? 0, q: u.q, r: u.r,
      hp: u.hp, maxHp: u.maxHp ?? spec.hp ?? u.hp,
      atk: u.attack ?? spec.attack ?? 0, def: u.defense ?? spec.defense ?? 0,
      move: u.moveRange ?? spec.moveRange ?? 0, range: u.attackRange ?? spec.attackRange ?? 0,
      cost: u.cost ?? spec.cost ?? 0,
      canCapture: u.canCapture ?? spec.canCapture ?? false,
      healPower: u.healPower ?? spec.healPower ?? 0,
      alive: true, attacks: 0, healed: false, ghost: false,
    });
  }
  for (const g of extras) {
    if (players.length <= g.owner || g.owner < 0) continue;
    const spec = cfg.specs[g.type];
    if (!spec) continue;
    const hp = Number.isFinite(g.hp) ? Math.min(g.hp, spec.hp) : spec.hp;
    units.push({
      id: g.id, owner: g.owner, type: g.type, ti: cfg.typeIndex[g.type] ?? 0, q: g.q, r: g.r,
      hp, maxHp: spec.hp, atk: spec.attack, def: spec.defense, move: spec.moveRange,
      range: spec.attackRange, cost: spec.cost, canCapture: spec.canCapture, healPower: spec.healPower,
      alive: true, attacks: 0, healed: false, ghost: true,
    });
  }

  const hqs = [];
  for (let p = 0; p < players.length; p += 1) {
    const hq = game.headquarters?.[players[p]];
    if (hq && hq.alive !== false && (hq.hp ?? 0) > 0 && Number.isFinite(hq.q)) {
      hqs.push({
        owner: p, id: hq.id, q: hq.q, r: hq.r, i: cellIndex(hq.q, hq.r),
        hp: hq.hp, maxHp: hq.maxHp ?? cfg.hqSpec.hp, def: hq.defense ?? cfg.hqSpec.defense, alive: true,
      });
    } else {
      hqs.push({ owner: p, id: hq?.id ?? `${players[p]}-hq`, q: hq?.q ?? 0, r: hq?.r ?? 0, i: -1, hp: 0, maxHp: 0, def: 0, alive: false });
    }
  }

  const cps = [];
  for (const point of game.controlPoints ?? []) {
    if (!point || !Number.isFinite(point.q) || !Number.isFinite(point.r)) continue;
    const effect = cpEffect(cfg, point.kind);
    cps.push({
      id: point.id, name: point.name ?? point.id, kind: point.kind ?? null,
      q: point.q, r: point.r, i: cellIndex(point.q, point.r),
      owner: point.owner ? players.indexOf(point.owner) : -1,
      income: effect.income, canDeploy: effect.canDeploy, deployDiscount: effect.deployDiscount,
      repairAmount: effect.repairAmount,
    });
  }

  const status = players.map(id => (game.players?.[id]?.status === 'eliminated' ? 'eliminated' : 'active'));
  const supplies = players.map(id => game.resources?.[id]?.supplies ?? 0);
  const hqDamage = players.map(id => numOr(game.players?.[id]?.stats?.headquartersDamage));
  const killValue = players.map(id => numOr(game.players?.[id]?.stats?.killValue));
  const hold = ctx.hold.slice();
  const holdRounds = ctx.holdRounds.slice();

  return {
    units, hqs, cps, status, supplies, hqDamage, killValue, hold, holdRounds,
    round: game.turn?.roundNumber ?? game.turn?.turnNumber ?? 1,
    terrainOverride: null,
    failed: new Set(), attackCounts: new Map(), planPos: null, byId: null,
    over: false, winner: undefined, outcomes: [],
  };
}

function numOr(value) {
  return Number.isFinite(value) ? value : 0;
}

/** 世界克隆（单位逐个浅拷贝；据点/总部对象也拷贝，轮末会改归属与血量）。 */
export function cloneWorld(w) {
  return {
    units: w.units.map(u => ({ ...u })),
    hqs: w.hqs.map(h => ({ ...h })),
    cps: w.cps.map(c => ({ ...c })),
    status: w.status.slice(),
    supplies: w.supplies.slice(),
    hqDamage: w.hqDamage.slice(),
    killValue: w.killValue.slice(),
    hold: w.hold.slice(),
    holdRounds: w.holdRounds.slice(),
    round: w.round,
    terrainOverride: w.terrainOverride ? new Map(w.terrainOverride) : null,
    failed: new Set(w.failed),
    attackCounts: new Map(w.attackCounts),
    planPos: w.planPos,
    byId: null,
    over: w.over,
    winner: w.winner,
    outcomes: [],
  };
}

export function byIdOf(w) {
  if (!w.byId) {
    const map = new Map();
    for (const u of w.units) map.set(u.id, u);
    w.byId = map;
  }
  return w.byId;
}

/** 轮开始时快照各单位站位：锁定射击据此判定「计划时点击格上站着敌人」。 */
export function snapshotPlanPositions(w) {
  const map = new Map();
  for (const u of w.units) {
    if (u.alive) map.set(u.id, cellIndex(u.q, u.r));
  }
  w.planPos = map;
}

/** 占位表：一格一个存活单位；总部另算。 */
function occupantMaps(w) {
  const units = new Map();
  for (const u of w.units) {
    if (!u.alive) continue;
    const i = cellIndex(u.q, u.r);
    if (!units.has(i)) units.set(i, u);
  }
  const hqs = new Map();
  for (const h of w.hqs) {
    if (!h.alive) continue;
    if (!hqs.has(h.i)) hqs.set(h.i, h);
  }
  return { units, hqs };
}

/** 掷骰键：有 ctx.ordOf 时按（施放者序号 << 12 | 目标序号）稳定取骰，否则 undefined（顺序计数）。 */
function rollKey(ctx, source, target) {
  if (typeof ctx.ordOf !== 'function') return undefined;
  return (ctx.ordOf(source.id) << 12) | ctx.ordOf(target.id);
}

function actionUnitId(a) {
  return a.unitId ?? a.attackerId ?? a.supportId;
}

function fail(w, p, a, status, reason, unitId) {
  w.outcomes.push({ p, a, type: a.type, status, reason, unitId: unitId ?? actionUnitId(a) });
}

function eliminate(w, p, killer) {
  w.status[p] = 'eliminated';
  w.units = w.units.filter(u => {
    if (u.owner !== p) return true;
    u.alive = false;
    u.hp = 0;
    return false;
  });
  w.byId = null;
  for (const c of w.cps) if (c.owner === p) c.owner = -1;
  const hq = w.hqs[p];
  if (hq) { hq.alive = false; hq.hp = 0; }
  w.eliminatedBy = w.eliminatedBy ?? [];
  w.eliminatedBy[p] = killer;
}

function checkEnding(w) {
  const active = [];
  for (let p = 0; p < w.status.length; p += 1) if (w.status[p] === 'active') active.push(p);
  if (active.length <= 1) {
    w.over = true;
    w.winner = active.length === 1 ? active[0] : null;
  }
}

/**
 * 结算一步。actions 是 { 玩家号: 动作或 null }；order 是结算处理顺序（引擎的 turnOrder），
 * 只影响同一步内的处理次序（多头攻击的击杀归属），不影响伤害的同时性。
 * 动作格式：{ type: 'move'|'attack'|'heal'|'deploy'|'demolish'|'wait', unitId?, q?, r?, unitType?, originId? }
 */
export function simStep(ctx, w, actions, order, step, rng) {
  const { board, cfg } = ctx;
  const balance = cfg.balance;
  const byId = byIdOf(w);

  const kept = [];
  for (const p of order) {
    if (w.status[p] !== 'active') continue;
    let a = actions[p];
    if (!a) continue;
    // 字段兼容：允许用统一的 unitId 表示攻击者 / 支援单位。
    if (a.unitId && !a.attackerId && !a.supportId) {
      if (a.type === 'attack') a = { ...a, attackerId: a.unitId };
      else if (a.type === 'heal') a = { ...a, supportId: a.unitId };
    }
    const uid = actionUnitId(a);
    if (uid) {
      const unit = byId.get(uid);
      if (!unit || !unit.alive) {
        fail(w, p, a, 'failed', 'unit_gone', uid);
        w.failed.add(uid);
        continue;
      }
      if (w.failed.has(uid)) {
        fail(w, p, a, 'failed', 'previous_action_failed', uid);
        continue;
      }
    }
    kept.push({ p, a, uid });
  }
  if (kept.length === 0) return;

  // ---- 到达判定（部署与移动同时到达）
  const arrivals = [];
  const byCell = new Map();
  const moverAction = new Map();
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'move' && a.type !== 'deploy') continue;
    if (!Number.isFinite(a.q) || !Number.isFinite(a.r)) continue;
    const unit = a.type === 'move' ? byId.get(a.unitId) : undefined;
    const arrival = { item, to: cellIndex(a.q, a.r), unit };
    arrivals.push(arrival);
    const list = byCell.get(arrival.to);
    if (list) list.push(arrival); else byCell.set(arrival.to, [arrival]);
    if (a.type === 'move' && a.unitId) moverAction.set(a.unitId, a);
  }
  const { units: occUnits, hqs: occHqs } = occupantMaps(w);
  const failedArrivals = new Map();
  for (const [cell, list] of byCell) {
    if (list.length > 1) {
      for (const arrival of list) failedArrivals.set(arrival.item.a, 'destination_conflict');
      continue;
    }
    const arrival = list[0];
    if (!board.isPlain(cell, w.terrainOverride)) {
      failedArrivals.set(arrival.item.a, 'destination_blocked');
      continue;
    }
    if (occHqs.has(cell)) {
      failedArrivals.set(arrival.item.a, 'destination_occupied');
      continue;
    }
    const occupant = occUnits.get(cell);
    if (occupant && !moverAction.has(occupant.id)) {
      failedArrivals.set(arrival.item.a, 'destination_occupied');
    }
  }
  for (const arrival of arrivals) {
    if (arrival.item.a.type !== 'move' || !arrival.unit) continue;
    if (failedArrivals.has(arrival.item.a)) continue;
    if (!canReach(board, cellIndex(arrival.unit.q, arrival.unit.r), arrival.to, arrival.unit.move, w.terrainOverride)) {
      failedArrivals.set(arrival.item.a, 'path_blocked');
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const arrival of arrivals) {
      if (failedArrivals.has(arrival.item.a)) continue;
      const occupant = occUnits.get(arrival.to);
      if (!occupant) continue;
      const dependency = moverAction.get(occupant.id);
      if (dependency && failedArrivals.has(dependency)) {
        failedArrivals.set(arrival.item.a, 'destination_occupied');
        changed = true;
      }
    }
  }

  // ---- 部署
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'deploy') continue;
    const failure = failedArrivals.get(a);
    if (failure) { fail(w, item.p, a, 'failed', failure); continue; }
    const spec = cfg.specs[a.unitType];
    if (!spec) { fail(w, item.p, a, 'failed', 'unknown_unit'); continue; }
    const origin = w.hqs.find(h => h.id === a.originId) ?? w.cps.find(c => c.id === a.originId);
    const discount = origin?.deployDiscount ? Math.min(spec.cost, origin.deployDiscount) : 0;
    const cost = spec.cost - discount;
    if (w.supplies[item.p] < cost) { fail(w, item.p, a, 'failed', 'insufficient_supplies'); continue; }
    w.supplies[item.p] -= cost;
    const unit = createUnit(cfg, item.p, a.unitType, a.q, a.r, `deploy:${step}:${item.p}:${a.q},${a.r}`);
    unit.deployed = true; // 本轮部署的单位在计划期没有 id 可引用，不能再给它排动作
    w.units.push(unit);
    byId.set(unit.id, unit);
    w.outcomes.push({ p: item.p, a, type: 'deploy', status: 'executed', unitId: unit.id });
  }

  // ---- 移动
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'move') continue;
    const unit = byId.get(a.unitId);
    if (!unit || unit.owner !== item.p || !unit.alive) {
      fail(w, item.p, a, 'failed', 'unit_gone', a.unitId);
      w.failed.add(a.unitId);
      continue;
    }
    const failure = failedArrivals.get(a);
    if (failure) {
      fail(w, item.p, a, 'failed', failure, a.unitId);
      w.failed.add(a.unitId);
      continue;
    }
    unit.q = a.q;
    unit.r = a.r;
    w.outcomes.push({ p: item.p, a, type: 'move', status: 'executed', unitId: unit.id });
  }

  // ---- 爆破（地形从下一步起生效）
  const cleared = new Set();
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'demolish') continue;
    const unit = byId.get(a.unitId);
    const target = cellIndex(a.q, a.r);
    const occupantNow = w.units.some(u => u.alive && u.q === a.q && u.r === a.r)
      || w.hqs.some(h => h.alive && h.q === a.q && h.r === a.r);
    if (!unit || unit.owner !== item.p || !unit.alive || unit.type !== 'heavy'
      || cellDist(cellIndex(unit.q, unit.r), target) > 1
      || board.terrainAt(target, w.terrainOverride) !== 2
      || cleared.has(target) || occupantNow) {
      fail(w, item.p, a, 'failed', 'invalid_target', a.unitId);
      w.failed.add(a.unitId);
      continue;
    }
    if (!w.terrainOverride) w.terrainOverride = new Map();
    w.terrainOverride.set(target, T_PLAIN);
    cleared.add(target);
    w.outcomes.push({ p: item.p, a, type: 'demolish', status: 'executed', unitId: unit.id });
  }

  // ---- 攻击与治疗
  const strikes = [];
  const heals = [];
  for (const item of kept) {
    const a = item.a;
    if (a.type === 'attack') {
      const attacker = byId.get(a.attackerId);
      if (!attacker || attacker.owner !== item.p || !attacker.alive) {
        fail(w, item.p, a, 'failed', 'unit_gone', a.attackerId);
        w.failed.add(a.attackerId);
        continue;
      }
      const used = w.attackCounts.get(attacker.id) ?? 0;
      if (used >= balance.attacksPerUnit) {
        fail(w, item.p, a, 'failed', 'attack_limit_reached', attacker.id);
        w.failed.add(attacker.id);
        continue;
      }
      w.attackCounts.set(attacker.id, used + 1);
      const spec = cfg.specs[attacker.type];
      const count = aimCells(attacker.q, attacker.r, spec.attackShape, 'attackShape', a.q, a.r, attacker.range, AIM_BUF);
      if (count < 0) {
        fail(w, item.p, a, 'failed', 'out_of_range', attacker.id);
        w.failed.add(attacker.id);
        continue;
      }
      const strike = { item, attacker, cells: Array.from(AIM_BUF.subarray(0, count)), locked: null, lockedId: null };
      if (spec.attackLock && w.planPos) {
        const clicked = cellIndex(a.q, a.r);
        for (const u of w.units) {
          if (u.owner !== item.p && u.alive && w.planPos.get(u.id) === clicked) {
            strike.lockedId = u.id;
            strike.locked = u;
            break;
          }
        }
      }
      strikes.push(strike);
    } else if (a.type === 'heal') {
      const support = byId.get(a.supportId);
      if (!support || support.owner !== item.p || !support.alive || support.type !== 'support') {
        fail(w, item.p, a, 'fizzled', 'out_of_range', a.supportId);
        continue;
      }
      const spec = cfg.specs[support.type];
      const count = aimCells(support.q, support.r, spec.healShape, 'healShape', a.q, a.r, spec.healRange, AIM_BUF);
      if (count < 0) { fail(w, item.p, a, 'fizzled', 'out_of_range', support.id); continue; }
      heals.push({ item, support, cells: Array.from(AIM_BUF.subarray(0, count)) });
    }
  }

  for (const heal of heals) {
    let applied = 0;
    // 与引擎同序：按覆盖格顺序逐格找友军并各自掷骰（多目标时掷骰分配才逐值一致）。
    for (const cell of heal.cells) {
      const target = w.units.find(u => u.alive && u.owner === heal.item.p && cellIndex(u.q, u.r) === cell);
      if (!target || target.hp >= target.maxHp) continue;
      const amount = heal.support.healPower + Math.floor(rng(rollKey(ctx, heal.support, target)) * (balance.healVariance + 1));
      target.hp += Math.min(target.maxHp - target.hp, amount);
      applied += 1;
    }
    w.outcomes.push({
      p: heal.item.p, a: heal.item.a, type: 'heal', status: applied > 0 ? 'executed' : 'fizzled',
      reason: applied > 0 ? undefined : 'out_of_range', unitId: heal.support.id,
    });
  }
  for (const item of kept) {
    if (item.a.type === 'wait') w.outcomes.push({ p: item.p, a: item.a, type: 'wait', status: 'executed' });
  }

  const { units: occNow, hqs: hqNow } = occupantMaps(w);
  const deaths = [];
  const recorded = new Set();
  for (const strike of strikes) {
    const { item, attacker } = strike;
    const targets = [];
    if (strike.lockedId) {
      const entity = strike.locked;
      if (entity && entity.alive && byId.get(entity.id) === entity && cellDist(cellIndex(attacker.q, attacker.r), cellIndex(entity.q, entity.r)) <= attacker.range) {
        targets.push({ kind: 'unit', entity, def: entity.def });
      } else {
        fail(w, item.p, item.a, 'missed', entity ? 'target_escaped' : 'target_gone', attacker.id);
        continue;
      }
    } else {
      for (const cell of strike.cells) {
        const u = occNow.get(cell);
        if (u && u.owner !== item.p) { targets.push({ kind: 'unit', entity: u, def: u.def }); continue; }
        const h = hqNow.get(cell);
        if (h && h.owner !== item.p) targets.push({ kind: 'headquarters', entity: h, def: h.def });
      }
    }
    if (targets.length === 0) {
      fail(w, item.p, item.a, 'missed', undefined, attacker.id);
      continue;
    }
    const hits = [];
    for (const target of targets) {
      const entity = target.entity;
      const damage = Math.max(
        balance.minimumDamage,
        attacker.atk - target.def + Math.floor(rng(rollKey(ctx, attacker, entity)) * (2 * balance.damageVariance + 1)) - balance.damageVariance,
      );
      const actual = Math.min(entity.hp, damage);
      entity.hp = Math.max(0, entity.hp - damage);
      if (target.kind === 'headquarters') {
        w.hqDamage[item.p] += actual;
      } else if (entity.hp === 0 && !recorded.has(entity.id)) {
        recorded.add(entity.id);
        deaths.push({ kind: 'unit', entity, killer: item.p });
        w.killValue[item.p] += entity.cost;
      }
      hits.push({ id: entity.id, kind: target.kind, damage, actual });
    }
    if (targets.some(t => t.kind === 'headquarters' && t.entity.hp === 0 && !recorded.has(t.entity.id))) {
      const hq = targets.find(t => t.kind === 'headquarters' && t.entity.hp === 0).entity;
      recorded.add(hq.id);
      deaths.push({ kind: 'headquarters', entity: hq, killer: item.p });
    }
    w.outcomes.push({ p: item.p, a: item.a, type: 'attack', status: 'executed', unitId: attacker.id, hits });
  }

  for (const death of deaths) {
    if (death.kind === 'unit') {
      death.entity.alive = false;
    } else {
      eliminate(w, death.entity.owner, death.killer);
    }
  }
  if (deaths.length > 0) checkEnding(w);
}

/** 轮末：占点 → 流量累计 → 回合上限裁决 → 翻盘补给 → 轮号 +1 → 收入与维修。 */
export function simRoundEnd(ctx, w, order) {
  const { cfg } = ctx;
  const balance = cfg.balance;
  const active = order.filter(p => w.status[p] === 'active');
  for (const p of active) {
    for (const u of w.units) {
      if (!u.alive || u.owner !== p || !u.canCapture) continue;
      const i = cellIndex(u.q, u.r);
      for (const c of w.cps) if (c.i === i && c.owner !== p) c.owner = p;
    }
  }
  for (const p of active) {
    w.hold[p] += w.cps.filter(c => c.owner === p).length;
    w.holdRounds[p] += 1;
  }
  if (balance.maxTurns !== null && w.round >= balance.maxTurns) {
    const scores = adjudicationScores(ctx, w);
    const top = Math.max(...active.map(p => scores[p].total));
    const leaders = active.filter(p => scores[p].total === top);
    w.over = true;
    w.winner = leaders.length === 1 ? leaders[0] : null;
    w.endReason = leaders.length === 1 ? 'turn_limit_score' : 'turn_limit_draw';
    return;
  }
  const comeback = balance.comebackSupply;
  if (comeback && w.round >= comeback.startRound && active.length > 0) {
    const scores = adjudicationScores(ctx, w);
    const leader = Math.max(...active.map(p => scores[p].total));
    if (leader > 0) {
      for (const p of active) {
        const gap = leader - scores[p].total;
        if (gap > 0 && gap * 100 >= leader * comeback.scoreGapPercent) w.supplies[p] += comeback.amountPerRound;
      }
    }
  }
  w.round += 1;
  for (const p of active) {
    let income = balance.baseIncome;
    for (const c of w.cps) if (c.owner === p) income += c.income;
    w.supplies[p] += income;
    const repaired = new Set();
    for (const c of w.cps) {
      if (c.owner !== p || !(c.repairAmount > 0)) continue;
      for (const u of w.units) {
        if (!u.alive || u.owner !== p || u.hp >= u.maxHp || repaired.has(u.id)) continue;
        if (cellDist(cellIndex(u.q, u.r), c.i) > 1) continue;
        u.hp += Math.min(c.repairAmount, u.maxHp - u.hp);
        repaired.add(u.id);
      }
    }
  }
}

/** 与 engine.ts scorePlayer 同口径的裁决分（killValue 缺省 0、流量占比缺省 0.7）。 */
export function adjudicationScores(ctx, w) {
  const { cfg } = ctx;
  const weights = cfg.balance.weights;
  const flowRatio = weights.controlPointFlowRatio;
  const scores = [];
  for (let p = 0; p < w.status.length; p += 1) {
    let army = 0;
    for (const u of w.units) {
      if (u.owner !== p || !u.alive) continue;
      army += Math.round(u.cost * (u.hp / u.maxHp));
    }
    const owned = w.cps.filter(c => c.owner === p).length;
    const holdRounds = Math.max(1, w.holdRounds[p]);
    const controlHold = Math.round((w.hold[p] / holdRounds) * 100) / 100;
    const controlScore = weights.controlPoint * (flowRatio * controlHold + (1 - flowRatio) * owned);
    const hqHp = w.hqs[p]?.hp ?? 0;
    scores.push({
      headquartersDamage: w.hqDamage[p], ownHqHp: hqHp, controlPoints: owned, controlHold,
      armyValue: army, supplies: w.supplies[p], killValue: w.killValue[p],
      total: w.hqDamage[p] * weights.enemyHqDamage + hqHp * weights.ownHqHp + controlScore
        + army * weights.armyValue + w.supplies[p] * weights.supplies + w.killValue[p] * weights.killValue,
    });
  }
  return scores;
}

