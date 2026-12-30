// algorithms/lib/fog-planner.mjs
//
// mistgambit 的整轮联合规划器：
//   1. 候选动作生成（与 planning.ts 入队校验同口径：地形 BFS、队列前缀投影、
//      single/line/arc 形状、attackLock、attacksPerUnit、部署起点/平原/补给/折扣）；
//   2. 束搜索整轮联合计划：节点 = 己方队列前缀投影 + 启发式战略评估（据点未来价值、
//      总部攻防期限、军力/经济、情报、暴露、失败格记忆、剩余步数潜力）；
//   3. 多情景同步模拟评估：对每个候选完整计划，与按对手画像生成的敌方整轮计划
//      在真实规则的模拟器里逐行动计划点同时结算，计算终局/视界分差；
//   4. 风险调整聚合（加权均值 − 风险厌恶×下行波动 + 最坏情景）选出最终计划；
//   5. 软预算/硬截止时间：任何循环/模拟前检查 performance.now()，超时返回已有最佳
//      合法候选；仍无候选时回退到最高分启发式候选或空计划（提交）。

import {
  HEX_DIRS, hexDistance, coveredCells, reachableIdx, distFromState,
  visionRadiusFor, parseKey, clamp, visibleFromSources,
} from './fog-core.mjs';
import { cloneSimState, createSimStateFromView, pushSimUnit, simulateRoundInPlace, computeAdjudicationScores } from './fog-sim.mjs';
import { buildScenarioTemplates, sampleScenarioHidden } from './fog-belief.mjs';
import { generateEnemyPlan } from './fog-opponent.mjs';

const TACT_ARMY = 1.35;
const TACT_KILL = 1.7;
const TACT_KILL_BONUS = 0.55;
const BIG_WIN = 6000;
const BIG_LOSS = -6000;
const FUTURE_WIN_BONUS = 420;
const FUTURE_LOSS_PENALTY = 520;
const HQ_LETHAL_BONUS = 1300;
const DEFAULT_BUDGET_MS = 72;

const convertibleSpendCache = new Map();

/** 在 supplies 预算内、最多 slots 个单位时能做到的最大部署花费（精确少量背包）。 */
function maxConvertibleSpend(C, slots, supplies) {
  const costs = (C._deployCosts ??= Array.from(new Set(
    Object.values(C.unitsSpec).map(spec => spec?.cost ?? 0).filter(cost => cost > 0),
  )).sort((a, b) => b - a));
  if (slots <= 0 || supplies <= 0 || costs.length === 0) return 0;
  const key = `${slots}|${supplies}|${costs.join(',')}`;
  const cached = convertibleSpendCache.get(key);
  if (cached !== undefined) return cached;
  const memo = new Map();
  const best = (leftSlots, remaining) => {
    if (leftSlots <= 0 || remaining < costs[costs.length - 1]) return 0;
    const stateKey = `${leftSlots}|${remaining}`;
    const known = memo.get(stateKey);
    if (known !== undefined) return known;
    let bestValue = 0;
    for (const cost of costs) {
      if (cost > remaining) continue;
      const value = cost + best(leftSlots - 1, remaining - cost);
      if (value > bestValue) bestValue = value;
    }
    memo.set(stateKey, bestValue);
    return bestValue;
  };
  const value = best(slots, supplies);
  if (convertibleSpendCache.size > 4096) convertibleSpendCache.clear();
  convertibleSpendCache.set(key, value);
  return value;
}

// ------------------------------------------------------------------ 动作归一化

export function normalizeQueueAction(action) {
  if (!action || typeof action !== 'object') return null;
  if (action.payload && typeof action.payload === 'object') {
    return { type: action.type, payload: { ...action.payload } };
  }
  switch (action.type) {
    case 'move':
      return { type: 'move', payload: { unitId: action.unitId, q: action.q, r: action.r } };
    case 'attack':
      return { type: 'attack', payload: { attackerId: action.attackerId, q: action.q, r: action.r } };
    case 'heal':
      return { type: 'heal', payload: { supportId: action.supportId, q: action.q, r: action.r } };
    case 'deploy':
      return { type: 'deploy', payload: { unitType: action.unitType, fromId: action.fromId, q: action.q, r: action.r } };
    case 'demolish':
      return { type: 'demolish', payload: { unitId: action.unitId, q: action.q, r: action.r } };
    case 'wait':
      return { type: 'wait', payload: {} };
    default:
      return null;
  }
}

export function actionKey(action) {
  const p = action.payload ?? {};
  switch (action.type) {
    case 'move': return `move|${p.unitId}|${p.q},${p.r}`;
    case 'attack': return `attack|${p.attackerId}|${p.q},${p.r}`;
    case 'heal': return `heal|${p.supportId}|${p.q},${p.r}`;
    case 'deploy': return `deploy|${p.unitType}|${p.fromId}|${p.q},${p.r}`;
    case 'demolish': return `demolish|${p.unitId}|${p.q},${p.r}`;
    case 'wait': return 'wait';
    default: return `${action.type}|${JSON.stringify(p)}`;
  }
}

function actionUnitId(action) {
  const p = action.payload ?? {};
  return p.unitId ?? p.attackerId ?? p.supportId;
}

// ------------------------------------------------------------------ 上下文

export function buildPlanningContext(view, owner, belief, geometry) {
  const config = view.config ?? {};
  const unitsSpec = config.units ?? {};
  const W = config.balance?.adjudicationWeights ?? {};
  const balance = config.balance ?? {};
  const round = belief.round;
  const totalRounds = belief.totalRounds;
  const remainingAfter = Math.max(0, totalRounds - round);
  const flow = W.controlPointFlowRatio ?? 0.7;
  const cpW = W.controlPoint ?? 60;
  const armyW = W.armyValue ?? 0.35;
  const killW = W.killValue ?? 0.15;
  const hqDmgW = W.enemyHqDamage ?? 5;
  const ownHqW = W.ownHqHp ?? 1;
  const supplyW = W.supplies ?? 0;
  const supplyValue = supplyW + armyW * 0.45;
  const hpUtility = unit => {
    const spec = unitsSpec[unit.type] ?? {};
    const cost = unit.cost ?? spec.cost ?? 50;
    const maxHp = Math.max(1, unit.maxHp ?? spec.hp ?? 1);
    return (armyW * TACT_ARMY + killW * TACT_KILL) * cost / maxHp;
  };
  const killBonusOf = unit => {
    const spec = unitsSpec[unit.type] ?? {};
    const cost = unit.cost ?? spec.cost ?? 50;
    return (killW * TACT_KILL + TACT_KILL_BONUS) * cost;
  };
  const hqHpUtility = hqDmgW + ownHqW;

  const ownUnits = belief.own.map(unit => ({
    ...unit, idx: geometry.idxOf(unit),
    spec: unitsSpec[unit.type] ?? {},
  })).filter(unit => unit.idx >= 0);
  const ownById = new Map(ownUnits.map(unit => [unit.id, unit]));
  const visibleEnemies = belief.visibleEnemies.map(unit => ({
    ...unit, idx: geometry.idxOf(unit),
    spec: unitsSpec[unit.type] ?? {},
  })).filter(unit => unit.idx >= 0);
  const visibleById = new Map(visibleEnemies.map(unit => [unit.id, unit]));
  const visibleByIdx = new Map(visibleEnemies.map(unit => [unit.idx, unit]));
  const hqs = Object.entries(view.headquarters ?? {})
    .filter(([, hq]) => hq && hq.alive !== false && (hq.hp ?? 0) > 0)
    .map(([key, hq]) => ({
      ...hq, owner: hq.owner ?? key, idx: geometry.idxOf(hq),
      maxHp: hq.maxHp ?? hq.hp ?? config.headquartersSpec?.hp ?? 0,
    })).filter(hq => hq.idx >= 0);
  const ownHq = hqs.find(hq => hq.owner === owner) ?? null;
  const ownHqIdx = ownHq ? ownHq.idx : -1;
  const enemyHqs = hqs.filter(hq => hq.owner !== owner);
  const enemyHqByOwner = new Map(enemyHqs.map(hq => [hq.owner, hq]));
  const hqCells = new Set(hqs.map(hq => hq.idx));
  const cps = belief.cps.map(cp => ({
    ...cp, idx: geometry.idxOf(cp),
    spec: config.balance?.controlPointTypes?.[cp.kind] ?? null,
  })).filter(cp => cp.idx >= 0);
  const cpByIdx = new Map(cps.map(cp => [cp.idx, cp]));
  const cpById = new Map(cps.map(cp => [cp.id, cp]));

  const ownOccupied = new Set(ownUnits.map(unit => unit.idx));
  const visibleEnemyCells = new Set(visibleEnemies.map(unit => unit.idx));

  const cpFutureValue = cp => {
    if (!cp) return 0;
    const heldRounds = remainingAfter + 1;
    const holdPart = cpW * flow * heldRounds / Math.max(1, totalRounds);
    const finalPart = cpW * (1 - flow);
    const income = cp.spec?.income ?? balance.controlPointIncome ?? 0;
    const incomePart = income * remainingAfter * supplyValue * 0.55;
    const discount = cp.spec?.deployDiscount ?? 0;
    const discountPart = discount > 0 && remainingAfter > 0 ? discount * supplyValue * 1.1 : 0;
    const repair = cp.spec?.repairAmount ?? 0;
    const repairPart = repair > 0 && remainingAfter > 0 ? repair * 0.35 * 0.4 : 0;
    return holdPart + finalPart + incomePart + discountPart + repairPart;
  };
  for (const cp of cps) cp.futureValue = cpFutureValue(cp);

  const enemySeats = belief.enemySeats.slice();

  // 距离表（从目标格出发的 BFS 距离；地形不变时全图缓存复用）
  const distFromIdx = idx => (idx >= 0 ? geometry.distFrom(idx) : null);
  const ownHqDist = ownHqIdx >= 0 ? distFromIdx(ownHqIdx) : null;
  const cpDist = new Map();
  for (const cp of cps) cpDist.set(cp.id, distFromIdx(cp.idx));
  const enemyHqDist = new Map();
  for (const hq of enemyHqs) enemyHqDist.set(hq.owner, distFromIdx(hq.idx));
  const visibleDist = new Map();
  for (const unit of visibleEnemies) visibleDist.set(unit.id, distFromIdx(unit.idx));

  const topOccCells = [];
  for (let idx = 0; idx < geometry.n; idx++) {
    const occ = belief.occupancy[idx];
    if (occ < 0.04) continue;
    if (ownOccupied.has(idx) || hqCells.has(idx) || visibleEnemyCells.has(idx)) continue;
    topOccCells.push({ idx, occ });
  }
  topOccCells.sort((a, b) => b.occ - a.occ || a.idx - b.idx);
  const topOccLimit = geometry.n > 160 ? 14 : 10;

  const C = {
    view, owner, belief, geometry, config, balance, unitsSpec, W,
    round, totalRounds, remainingAfter, flow, cpW, armyW, killW, hqDmgW, ownHqW, supplyW,
    supplyValue, hpUtility, killBonusOf, hqHpUtility,
    ownUnits, ownById, visibleEnemies, visibleById, visibleByIdx,
    hqs, ownHq, ownHqIdx, enemyHqs, enemyHqByOwner, hqCells, hqsByIdx: hqs,
    cps, cpByIdx, cpById, cpFutureValue,
    ownOccupied, visibleEnemyCells, enemySeats,
    cpDist, enemyHqDist, ownHqDist, visibleDist,
    topOccCells: topOccCells.slice(0, topOccLimit),
    actionLimit: balance.actionsPerTurn ?? belief.actionsPerTurn ?? 5,
    attackLimit: balance.attacksPerUnit ?? 1,
    minimumDamage: balance.minimumDamage ?? 1,
    healVariance: balance.healVarianceRange ?? 0,
    memory: belief.memory,
  };
  return C;
}

// ------------------------------------------------------------------ 计划投影

function cloneMap(map) {
  return map ? new Map(map) : new Map();
}

export function cloneProjection(proj) {
  return {
    positions: new Map(proj.positions),
    deployed: proj.deployed.slice(),
    supplies: proj.supplies,
    attackCounts: new Map(proj.attackCounts),
    ownHp: new Map(proj.ownHp),
    enemyHp: new Map(proj.enemyHp),
    enemyHqHp: new Map(proj.enemyHqHp),
    enemyDead: new Set(proj.enemyDead),
    hqDamageDealt: proj.hqDamageDealt,
    killValueEarned: proj.killValueEarned,
    hiddenValue: proj.hiddenValue,
    terrainOverride: proj.terrainOverride ? new Map(proj.terrainOverride) : null,
    localDist: new Map(),
    actions: proj.actions.slice(),
    shaping: proj.shaping ?? 0,
  };
}

export function createProjection(C, belief, queueActions) {
  const proj = {
    positions: new Map(),
    deployed: [],
    supplies: C.view.resources?.[C.owner]?.supplies ?? 0,
    attackCounts: new Map(),
    ownHp: new Map(),
    enemyHp: new Map(),
    enemyHqHp: new Map(),
    enemyDead: new Set(),
    hqDamageDealt: 0,
    killValueEarned: 0,
    hiddenValue: 0,
    terrainOverride: null,
    localDist: new Map(),
    actions: [],
    shaping: 0,
  };
  for (const unit of C.ownUnits) {
    proj.positions.set(unit.id, unit.idx);
    proj.ownHp.set(unit.id, unit.hp ?? unit.maxHp ?? 1);
  }
  for (const unit of C.visibleEnemies) proj.enemyHp.set(unit.id, unit.hp ?? unit.maxHp ?? 1);
  for (const hq of C.enemyHqs) proj.enemyHqHp.set(hq.owner, hq.hp ?? hq.maxHp ?? 0);
  for (const action of queueActions) applyOwnActionProjection(C, belief, proj, action, { recordAction: true });
  return proj;
}

function projTerrain(proj, idx, geometry) {
  if (proj.terrainOverride && proj.terrainOverride.has(idx)) return 0;
  return geometry.terrain[idx];
}

function distUnderProj(C, proj, objIdx) {
  if (objIdx < 0) return null;
  if (!proj.terrainOverride || proj.terrainOverride.size === 0) return C.geometry.distFrom(objIdx);
  let cached = proj.localDist.get(objIdx);
  if (cached) return cached;
  cached = distFromState(C.geometry, { terrainOverride: proj.terrainOverride }, objIdx, Infinity);
  proj.localDist.set(objIdx, cached);
  return cached;
}

function ownOccupiedProjected(C, proj) {
  const set = new Set();
  for (const idx of proj.positions.values()) if (idx >= 0) set.add(idx);
  for (const d of proj.deployed) set.add(d.idx);
  return set;
}

function projectedEnemyAlive(C, proj, enemy) {
  if (proj.enemyDead.has(enemy.id)) return false;
  const hp = proj.enemyHp.get(enemy.id) ?? 0;
  return hp > 0;
}

function projectedHqHp(C, proj, hq) {
  return proj.enemyHqHp.get(hq.owner) ?? hq.hp ?? 0;
}

function hpRatio(unit) {
  return clamp((unit.hp ?? 1) / Math.max(1, unit.maxHp ?? 1), 0, 1);
}

/** 对可见敌军/敌方总部的攻击投影（启发式静态估计；隐藏目标用信念概率）。 */
function applyAttackProjection(C, belief, proj, action) {
  const p = action.payload ?? {};
  const attacker = C.ownById.get(p.attackerId);
  if (!attacker) return;
  const fromIdx = proj.positions.get(attacker.id) ?? attacker.idx;
  const fromPos = { q: C.geometry.q[fromIdx], r: C.geometry.r[fromIdx] };
  const range = attacker.attackRange ?? attacker.spec.attackRange ?? 0;
  const spec = attacker.spec;
  const aim = coveredCells(C.geometry, fromPos, spec, 'attackShape', { q: p.q, r: p.r }, range);
  if (!aim) return;
  proj.attackCounts.set(attacker.id, (proj.attackCounts.get(attacker.id) ?? 0) + 1);
  let attackValue = 0;
  const attackDamage = (targetDefense) => Math.max(C.minimumDamage, (attacker.attack ?? spec.attack ?? 0) - (targetDefense ?? 0));
  // 贴近己方 HQ 的敌军是“拆家威胁”：击杀/打残的瞬时代价按威胁指数加权，
  // 让束搜索保留“先处理门口敌人”的计划。
  const hqGuardFactor = enemyUnit => {
    if (C.enemySeats.length >= 2) return 0;
    if (C.ownHqIdx < 0 || !C.ownHqDist) return 0;
    const d = C.ownHqDist[enemyUnit.idx];
    if (d < 0 || d > 12) return 0;
    return Math.exp(-d / 3.5);
  };

  // attackLock：计划时点击格上有敌军单位则锁定该单位（在射程内命中，否则落空）
  let lockedEnemy = null;
  if (spec?.attackLock) {
    const targetIdx = C.geometry.idxOf({ q: p.q, r: p.r });
    const target = C.visibleByIdx.get(targetIdx);
    if (target && projectedEnemyAlive(C, proj, target)) lockedEnemy = target;
  }
  if (lockedEnemy) {
    const dist = hexDistance(
      { q: C.geometry.q[fromIdx], r: C.geometry.r[fromIdx] },
      { q: lockedEnemy.q, r: lockedEnemy.r },
    );
    if (dist <= range) {
      const dmg = attackDamage(lockedEnemy.defense ?? lockedEnemy.spec.defense ?? 0);
      const before = proj.enemyHp.get(lockedEnemy.id) ?? lockedEnemy.hp ?? 0;
      const actual = Math.min(before, dmg);
      const after = before - dmg;
      proj.enemyHp.set(lockedEnemy.id, Math.max(0, after));
      const lockedGuard = hqGuardFactor(lockedEnemy);
      attackValue += actual * C.hpUtility(lockedEnemy) * (1 + 1.6 * lockedGuard);
      if (after <= 0 && before > 0) {
        proj.enemyDead.add(lockedEnemy.id);
        attackValue += C.killBonusOf(lockedEnemy) * (1 + 1.2 * lockedGuard);
        proj.killValueEarned += (lockedEnemy.cost ?? lockedEnemy.spec.cost ?? 50) * C.killW * TACT_KILL;
      }
    }
    proj.hiddenValue += attackValue;
    return;
  }

  const avgDefense = belief.rosterStats.avgDefense;
  const avgHp = belief.rosterStats.avgHp;
  const avgCost = belief.rosterStats.avgCost;
  for (const cell of aim.cells) {
    const idx = C.geometry.idxOf(cell);
    if (idx < 0) continue;
    const enemyUnit = C.visibleByIdx.get(idx);
    if (enemyUnit && projectedEnemyAlive(C, proj, enemyUnit)) {
      const dmg = attackDamage(enemyUnit.defense ?? enemyUnit.spec.defense ?? 0);
      const before = proj.enemyHp.get(enemyUnit.id) ?? enemyUnit.hp ?? 0;
      const actual = Math.min(before, dmg);
      const after = before - dmg;
      proj.enemyHp.set(enemyUnit.id, Math.max(0, after));
      const guard = hqGuardFactor(enemyUnit);
      attackValue += actual * C.hpUtility(enemyUnit) * (1 + 1.6 * guard);
      if (after <= 0 && before > 0) {
        proj.enemyDead.add(enemyUnit.id);
        attackValue += C.killBonusOf(enemyUnit) * (1 + 1.2 * guard);
        proj.killValueEarned += (enemyUnit.cost ?? enemyUnit.spec.cost ?? 50) * C.killW * TACT_KILL;
      }
      continue;
    }
    const hq = C.hqs.find(candidate => candidate.idx === idx && candidate.owner !== C.owner);
    if (hq) {
      const hp = projectedHqHp(C, proj, hq);
      if (hp <= 0) continue;
      const dmg = attackDamage(hq.defense ?? 0);
      const actual = Math.min(hp, dmg);
      const after = Math.max(0, hp - dmg);
      proj.enemyHqHp.set(hq.owner, after);
      proj.hqDamageDealt += actual;
      attackValue += actual * C.hqHpUtility;
      if (after <= 0) attackValue += HQ_LETHAL_BONUS;
      continue;
    }
    // 隐藏敌军期望命中
    const prob = belief.hiddenProbAt(idx);
    if (prob > 0.01) {
      const dmg = Math.max(C.minimumDamage, (attacker.attack ?? spec.attack ?? 0) - avgDefense);
      const expectedActual = prob * Math.min(avgHp, dmg);
      const dmgValue = (C.armyW * TACT_ARMY + C.killW * TACT_KILL) * avgCost / Math.max(1, avgHp)
        + prob * Math.min(1, dmg / Math.max(1, avgHp)) * TACT_KILL_BONUS * avgCost * 0.5;
      attackValue += expectedActual * dmgValue;
    }
  }
  proj.hiddenValue += attackValue;
  // 攻击次数与视野/命中略作优先级，但不改变最终模拟结果
  if (attackValue <= 0) proj.hiddenValue += 0.01;
}

function applyHealProjection(C, belief, proj, action) {
  const p = action.payload ?? {};
  const support = C.ownById.get(p.supportId);
  if (!support) return;
  const fromIdx = proj.positions.get(support.id) ?? support.idx;
  const fromPos = { q: C.geometry.q[fromIdx], r: C.geometry.r[fromIdx] };
  const spec = support.spec;
  const range = spec.healRange ?? support.attackRange ?? 0;
  const aim = coveredCells(C.geometry, fromPos, spec, 'healShape', { q: p.q, r: p.r }, range);
  if (!aim) return;
  const healAmount = (support.healPower ?? spec.healPower ?? 0) + C.healVariance / 2;
  for (const cell of aim.cells) {
    const idx = C.geometry.idxOf(cell);
    // 找到投影位置在该格的己方单位
    let target = null;
    for (const unit of C.ownUnits) {
      if (proj.positions.get(unit.id) === idx) { target = unit; break; }
    }
    if (!target) continue;
    const hp = proj.ownHp.get(target.id) ?? target.hp ?? 0;
    const maxHp = target.maxHp ?? target.spec.hp ?? 1;
    if (hp >= maxHp) continue;
    const applied = Math.min(maxHp - hp, healAmount);
    proj.ownHp.set(target.id, hp + applied);
    proj.hiddenValue += 0; // 治疗价值由军力投影自动体现
  }
}

/**
 * 应用一个动作到己方计划投影（启发式推演，不是真实结算；真实结果由模拟器给出）。
 */
export function applyOwnActionProjection(C, belief, proj, action, options = {}) {
  if (!action) return;
  if (options.recordAction) proj.actions.push(action);
  const p = action.payload ?? {};
  switch (action.type) {
    case 'move': {
      const idx = C.geometry.idxOf({ q: p.q, r: p.r });
      if (idx >= 0) proj.positions.set(p.unitId, idx);
      break;
    }
    case 'deploy': {
      const spec = C.unitsSpec[p.unitType];
      if (!spec) break;
      const originCp = C.cps.find(cp => cp.id === p.fromId && cp.owner === C.owner);
      const discount = Math.min(spec.cost, originCp?.spec?.deployDiscount ?? 0);
      const cost = Math.max(0, spec.cost - discount);
      proj.supplies -= cost;
      const idx = C.geometry.idxOf({ q: p.q, r: p.r });
      const type = p.unitType;
      proj.deployed.push({
        id: `__d${proj.deployed.length}`, type, idx,
        canCapture: spec.canCapture ?? false,
        attack: spec.attack, defense: spec.defense, attackRange: spec.attackRange,
        moveRange: spec.moveRange, cost: spec.cost, hp: spec.hp, maxHp: spec.hp,
        healPower: spec.healPower ?? 0,
      });
      break;
    }
    case 'attack':
      applyAttackProjection(C, belief, proj, action);
      break;
    case 'heal':
      applyHealProjection(C, belief, proj, action);
      break;
    case 'demolish': {
      const idx = C.geometry.idxOf({ q: p.q, r: p.r });
      if (idx >= 0) {
        if (!proj.terrainOverride) proj.terrainOverride = new Map();
        proj.terrainOverride.set(idx, 0);
        proj.localDist = new Map();
      }
      break;
    }
    case 'wait':
    default:
      break;
  }
}

// ------------------------------------------------------------------ 候选动作生成

function tieOf(C, idx, unitOrder) {
  return {
    dot: idx >= 0 ? C.belief.frame.dot[idx] : 0,
    cross: idx >= 0 ? C.belief.frame.cross[idx] : 0,
    unitOrder,
  };
}

function betterAction(a, b) {
  if (!b) return true;
  if (a.pruneScore !== b.pruneScore) return a.pruneScore > b.pruneScore;
  if (b.tie.dot !== a.tie.dot) return b.tie.dot > a.tie.dot;
  if (b.tie.cross !== a.tie.cross) return a.tie.cross < b.tie.cross;
  if (a.tie.unitOrder !== b.tie.unitOrder) return a.tie.unitOrder < b.tie.unitOrder;
  return a.order < b.order;
}

function ownUnitSeatOrder(C) {
  const map = new Map();
  C.ownUnits.forEach((unit, index) => map.set(unit.id, index));
  return map;
}

function scoreMoveCandidate(C, belief, proj, unit, fromIdx, toIdx, remainingAfterMove, orderIdx) {
  const geometry = C.geometry;
  const spec = unit.spec;
  const canCapture = unit.canCapture ?? spec.canCapture ?? false;
  const attackRange = unit.attackRange ?? spec.attackRange ?? 0;
  const moveRange = Math.max(1, unit.moveRange ?? spec.moveRange ?? 1);
  const hpFrac = hpRatio(unit);
  const unitCost = unit.cost ?? spec.cost ?? 50;
  let score = 0;

  // 1) 据点：占点/推进/驻守
  for (const cp of C.cps) {
    const dist = distUnderProj(C, proj, cp.idx);
    if (!dist) continue;
    const before = dist[fromIdx];
    const after = dist[toIdx];
    const value = cp.futureValue;
    if (cp.owner !== C.owner) {
      if (canCapture) {
        if (toIdx === cp.idx) {
          score += value * 0.95 + 12;
        }
        if (before >= 0 && after >= 0) {
          const progress = before - after;
          score += progress * (value * 0.11 + 0.6);
        }
      } else if (attackRange > 0) {
        const dNow = hexDistance(geometry.pos(fromIdx), geometry.pos(cp.idx));
        const dNext = hexDistance(geometry.pos(toIdx), geometry.pos(cp.idx));
        if (dNext <= attackRange && dNow > attackRange) score += 18 + value * 0.08;
        else score += (dNow - dNext) * 1.4;
      }
    } else {
      if (canCapture && fromIdx === cp.idx && toIdx !== cp.idx) {
        // 离开自家据点：若受威胁才值得
        const threat = belief.threatMap[cp.idx] ?? 0;
        if (threat < 1.2) score -= value * 0.55;
      }
      if (canCapture && toIdx === cp.idx) {
        const threat = belief.threatMap[cp.idx] ?? 0;
        if (threat > 1) score += value * 0.16;
      }
    }
  }

  // 2) 攻城/推进敌方总部
  for (const hq of C.enemyHqs) {
    const hp = projectedHqHp(C, proj, hq);
    if (hp <= 0) continue;
    const weakFactor = 1 + 0.7 * (1 - clamp(hp / Math.max(1, hq.maxHp ?? hq.hp ?? 1), 0, 1));
    const hqDist = distUnderProj(C, proj, hq.idx);
    if (attackRange > 0) {
      const dBefore = hexDistance(geometry.pos(fromIdx), { q: hq.q, r: hq.r });
      const dAfter = hexDistance(geometry.pos(toIdx), { q: hq.q, r: hq.r });
      const dmg = Math.max(C.minimumDamage, (unit.attack ?? spec.attack ?? 0) - (hq.defense ?? 0));
      const hitValue = (Math.min(hp, dmg) * C.hqHpUtility + (dmg >= hp ? HQ_LETHAL_BONUS : 0))
        * weakFactor;
      if (hqDist) {
        const beforeT = hqDist[fromIdx];
        const afterT = hqDist[toIdx];
        if (beforeT >= 0 && afterT >= 0) {
          score += (beforeT - afterT) * Math.max(3.5, hitValue * 0.07);
        }
      }
      if (dAfter <= attackRange && dBefore > attackRange) {
        score += hitValue * 0.45 + 14;
      }
    } else if ((unit.type === 'scout' || unit.type === 'support') && hqDist) {
      const beforeT = hqDist[fromIdx];
      const afterT = hqDist[toIdx];
      if (beforeT >= 0 && afterT >= 0) score += (beforeT - afterT) * 2.2;
    }
  }

  // 3) 追击可见敌军（攻击预置）
  if (attackRange > 0 && C.visibleEnemies.length > 0) {
    for (const enemy of C.visibleEnemies) {
      if (!projectedEnemyAlive(C, proj, enemy)) continue;
      const dBefore = hexDistance(geometry.pos(fromIdx), { q: enemy.q, r: enemy.r });
      const dAfter = hexDistance(geometry.pos(toIdx), { q: enemy.q, r: enemy.r });
      const enemyValue = C.hpUtility(enemy) * Math.min(enemy.maxHp ?? 60, 40) + C.killBonusOf(enemy) * 0.35;
      if (dAfter <= attackRange && dBefore > attackRange) score += enemyValue * 0.3 + 10;
      else if (dAfter < dBefore) score += enemyValue * 0.035;
      else if (dAfter > dBefore + 1 && dBefore <= attackRange) score -= enemyValue * 0.04;
    }
  }

  // 4) 总部/据点防守
  const ownHqThreat = C.ownHqIdx >= 0 ? (belief.threatMap[C.ownHqIdx] ?? 0) : 0;
  const ownHqDamaged = C.ownHq
    ? Math.max(0, (C.ownHq.maxHp ?? C.ownHq.hp ?? 0) - (C.ownHq.hp ?? 0)) : 0;
  const hqHorizon = belief.hqHorizonThreat ?? 0;
  const defenseUrgency = Math.min(6,
    ownHqThreat + hqHorizon * 1.35
    + (ownHqDamaged > 0 ? 0.8 + ownHqDamaged / Math.max(1, C.ownHq.maxHp ?? 180) * 1.6 : 0)
    + (C.round >= 6 ? 0.2 : 0));
  if (C.ownHqIdx >= 0 && C.ownHqDist && defenseUrgency > 0.35) {
    const dBefore = C.ownHqDist[fromIdx];
    const dAfter = C.ownHqDist[toIdx];
    if (dBefore >= 0 && dAfter >= 0) {
      const guard = unit.type === 'scout' ? 0.45 : unit.type === 'support' ? 0.9 : 1.15;
      const urgency = defenseUrgency * (C.round >= C.totalRounds - 2 ? 1.3 : 1);
      if (dAfter > dBefore) score -= (dAfter - dBefore) * unitCost * 0.045 * guard * urgency;
      else score += (dBefore - dAfter) * unitCost * 0.06 * guard * urgency;
      if (dAfter <= 2) score += unitCost * 0.09 * guard * urgency;
      if (dAfter <= 1) score += unitCost * 0.06 * guard * urgency;
      // 守备单位不轻易脱岗：从 HQ 2 格内离开到 2 格之外要有很强的理由。
      if (C.enemySeats.length === 1 && dBefore <= 2 && dAfter > 2) {
        score -= (12 + unitCost * 0.35) * Math.min(2.5, Math.max(0.4, defenseUrgency));
      }
    }
  }
  // 己方受威胁据点回防
  for (const cp of C.cps) {
    if (cp.owner !== C.owner) continue;
    const threat = belief.threatMap[cp.idx] ?? 0;
    if (threat < 0.8) continue;
    const dist = distUnderProj(C, proj, cp.idx);
    if (!dist) continue;
    const before = dist[fromIdx];
    const after = dist[toIdx];
    if (before >= 0 && after >= 0) {
      score += (before - after) * cp.futureValue * 0.05 * Math.min(4, threat) * 0.25;
    }
  }

  // 5) 维修 / 支援站位
  const hpNow = proj.ownHp.get(unit.id) ?? unit.hp ?? 0;
  const maxHp = unit.maxHp ?? spec.hp ?? 1;
  if (hpNow <= maxHp * 0.65) {
    for (const cp of C.cps) {
      if (cp.owner !== C.owner || !(cp.spec?.repairAmount > 0)) continue;
      const dist = distUnderProj(C, proj, cp.idx);
      if (!dist) continue;
      const before = dist[fromIdx];
      const after = dist[toIdx];
      if (before >= 0 && after >= 0) {
        score += (before - after) * C.hpUtility(unit) * maxHp * 0.12;
        if (after <= 1) score += C.hpUtility(unit) * maxHp * 0.15;
      }
    }
  }
  if (unit.type === 'support') {
    const specHeal = spec.healRange ?? unit.attackRange ?? 0;
    let bestBefore = Infinity;
    let bestAfter = Infinity;
    for (const ally of C.ownUnits) {
      if (ally.id === unit.id) continue;
      const allyHp = proj.ownHp.get(ally.id) ?? ally.hp ?? 0;
      if (allyHp >= (ally.maxHp ?? ally.spec.hp ?? 1)) continue;
      const allyIdx = proj.positions.get(ally.id) ?? ally.idx;
      const dBefore = geometry.distance(fromIdx, allyIdx);
      const dAfter = geometry.distance(toIdx, allyIdx);
      if (dBefore >= 0 && dBefore < bestBefore) bestBefore = dBefore;
      if (dAfter >= 0 && dAfter < bestAfter) bestAfter = dAfter;
    }
    if (Number.isFinite(bestAfter)) {
      if (bestBefore < Infinity && bestBefore >= 0) {
        score += (bestBefore - bestAfter) * C.hpUtility({ ...unit, hp: maxHp }) * maxHp * 0.10;
      }
      if (bestAfter <= Math.max(1, specHeal)) score += 14;
    } else {
      // 无伤员时跟随主力
      let centroidIdx = -1;
      let bestSum = Infinity;
      for (const ally of C.ownUnits) {
        if (ally.id === unit.id) continue;
        const aIdx = proj.positions.get(ally.id) ?? ally.idx;
        const sum = geometry.distance(toIdx, aIdx);
        if (sum >= 0 && sum < bestSum) { bestSum = sum; centroidIdx = aIdx; }
      }
      if (centroidIdx >= 0) {
        score += Math.max(0, 4 - bestSum) * 1.5;
      }
    }
  }

  // 6) 侦察情报价值
  const visionR = visionRadiusFor(C.config, unit.type);
  if (visionR > 0) {
    const gain = belief.intelGain(toIdx, visionR);
    const intelWeight = unit.type === 'scout' ? 14 : unit.type === 'ranger' ? 5 : 2.5;
    score += gain * intelWeight;
    if (unit.type === 'scout') {
      // 前压到未覆盖区域
      let unseen = 0;
      const vis = geometry.visionFrom(toIdx, visionR);
      for (let i = 0; i < geometry.n; i++) if (vis[i] && !belief.visibleSet[i]) unseen++;
      score += unseen * 0.22;
      // 不要离队友太远
      let nearestMate = Infinity;
      for (const ally of C.ownUnits) {
        if (ally.id === unit.id) continue;
        const aIdx = proj.positions.get(ally.id) ?? ally.idx;
        const d = geometry.distance(toIdx, aIdx);
        if (d >= 0 && d < nearestMate) nearestMate = d;
      }
      if (Number.isFinite(nearestMate) && nearestMate > 4) score -= 8;
    }
  }

  // 7) 据点附近站位/控制通道（无攻击目标时保持推进）
  if (unit.type === 'heavy' || unit.type === 'infantry') {
    let minEnemyHqDist = Infinity;
    const before = distUnderProj(C, proj, C.enemyHqs[0]?.idx ?? -1);
    if (before) {
      const b = before[fromIdx];
      const a = before[toIdx];
      if (b >= 0 && a >= 0) minEnemyHqDist = b - a;
    }
    if (Number.isFinite(minEnemyHqDist)) score += minEnemyHqDist * 3.2;
  }

  // 8) 暴露与隐藏碰撞风险
  const threat = Math.min(6, belief.threatMap[toIdx] ?? 0);
  const exposureWeight = (7 + unitCost / 9) * (0.6 + 0.4 * hpFrac);
  score -= threat * exposureWeight;
  const hiddenHere = belief.hiddenProbAt(toIdx);
  if (hiddenHere > 0.02) score -= hiddenHere * (10 + unitCost * 0.12);
  if (belief.visibleSet[toIdx]) score += 6; // 已知安全格

  // 9) 记忆中的失败格
  const failed = C.memory?.failedCells?.get(toIdx);
  if (failed && C.round - failed.round <= 2) {
    score -= 28 * (failed.count ?? 1);
  }

  // 10) 等待/浪费行动点机会成本：保留边际收益
  if (remainingAfterMove === 0) score *= 0.98;
  return score;
}

function generateMoveCandidates(C, belief, proj, opts) {
  const geometry = C.geometry;
  const occupied = ownOccupiedProjected(C, proj);
  const visibleEnemyCellsNow = new Set();
  for (const enemy of C.visibleEnemies) {
    if (projectedEnemyAlive(C, proj, enemy)) visibleEnemyCellsNow.add(enemy.idx);
  }
  const hqBlocked = new Set();
  for (const hq of C.hqs) {
    if (hq.owner === C.owner) hqBlocked.add(hq.idx);
    else if ((proj.enemyHqHp.get(hq.owner) ?? hq.hp ?? 0) > 0) hqBlocked.add(hq.idx);
  }
  const maxPerUnit = opts.movesPerUnit ?? 6;
  const unitsOrder = ownUnitSeatOrder(C);
  const out = [];
  const stateForReach = { terrainOverride: proj.terrainOverride };
  for (const unit of C.ownUnits) {
    const fromIdx = proj.positions.get(unit.id);
    if (fromIdx === undefined || fromIdx < 0) continue;
    const spec = unit.spec;
    const moveRange = unit.moveRange ?? spec.moveRange ?? 0;
    if (!(moveRange > 0)) continue;
    const reach = reachableIdx(geometry, stateForReach, fromIdx, moveRange);
    const scored = [];
    let order = 0;
    for (const toIdx of reach) {
      order++;
      if (toIdx === fromIdx) continue;
      if (occupied.has(toIdx)) continue;
      if (visibleEnemyCellsNow.has(toIdx)) continue;
      if (hqBlocked.has(toIdx)) continue;
      const score = scoreMoveCandidate(C, belief, proj, unit, fromIdx, toIdx, opts.remainingAfter ?? 0, unitsOrder.get(unit.id) ?? 0);
      scored.push({
        action: {
          type: 'move',
          payload: { unitId: unit.id, q: geometry.q[toIdx], r: geometry.r[toIdx] },
        },
        pruneScore: score,
        tie: tieOf(C, toIdx, unitsOrder.get(unit.id) ?? 0),
        order,
        unitId: unit.id,
        toIdx,
      });
    }
    scored.sort((a, b) => (b.pruneScore - a.pruneScore)
      || (b.tie.dot - a.tie.dot)
      || (a.tie.cross - b.tie.cross)
      || (a.order - b.order));
    // 保留每单位前 K，并额外保留“能直达未占据点”的移动（避免进展分被高估的其它目标挤掉）
    const picked = [];
    const seen = new Set();
    const push = cand => {
      if (seen.has(cand.actionKey)) return;
      cand.actionKey = actionKey(cand.action);
      seen.add(cand.actionKey);
      picked.push(cand);
    };
    for (const cand of scored.slice(0, maxPerUnit)) push(cand);
    if (unit.canCapture ?? spec.canCapture) {
      for (const cand of scored) {
        if (cand.pruneScore < -40) continue;
        const cp = C.cpByIdx.get(cand.toIdx);
        if (cp && cp.owner !== C.owner && picked.length < maxPerUnit + 2) push(cand);
      }
    }
    out.push(...picked);
  }
  return out;
}

function generateAttackCandidates(C, belief, proj, opts) {
  const geometry = C.geometry;
  const out = [];
  const unitsOrder = ownUnitSeatOrder(C);
  const ownOcc = ownOccupiedProjected(C, proj);
  const sightingCells = [];
  for (const sighting of belief.sightings) {
    const idx = geometry.idxOf(sighting);
    if (idx < 0) continue;
    if (ownOcc.has(idx)) continue;
    if (C.visibleEnemyCells.has(idx) && C.visibleByIdx.has(idx)) continue;
    if (C.hqCells.has(idx)) continue;
    sightingCells.push({ idx, value: sighting.type });
  }
  const aimCellSet = new Set();
  for (const enemy of C.visibleEnemies) {
    if (projectedEnemyAlive(C, proj, enemy)) aimCellSet.add(enemy.idx);
  }
  for (const hq of C.enemyHqs) {
    if (projectedHqHp(C, proj, hq) > 0) aimCellSet.add(hq.idx);
  }
  for (const s of sightingCells) aimCellSet.add(s.idx);
  for (const item of C.topOccCells) aimCellSet.add(item.idx);
  // 覆盖面优先：若某个 occ 高的格不在射程，保留；单个单位只评估可达瞄准格
  const aimCellList = [...aimCellSet];
  // 按座位局部坐标固定顺序（旋转等变）
  aimCellList.sort((a, b) => (belief.frame.dot[b] - belief.frame.dot[a])
    || (belief.frame.cross[a] - belief.frame.cross[b]) || (a - b));

  for (const unit of C.ownUnits) {
    const used = proj.attackCounts.get(unit.id) ?? 0;
    if (used >= C.attackLimit) continue;
    const spec = unit.spec;
    const range = unit.attackRange ?? spec.attackRange ?? 0;
    if (!(range > 0)) continue;
    const fromIdx = proj.positions.get(unit.id) ?? unit.idx;
    const fromPos = { q: geometry.q[fromIdx], r: geometry.r[fromIdx] };
    const coverageSeen = new Set();
    let order = 0;
    for (const aimIdx of aimCellList) {
      if (aimIdx === fromIdx) continue;
      if (C.ownOccupied.has(aimIdx)) continue;
      const targetPos = { q: geometry.q[aimIdx], r: geometry.r[aimIdx] };
      // 快速六角距离预筛（形状 rect 更严格）
      const aim = coveredCells(geometry, fromPos, spec, 'attackShape', targetPos, range);
      if (!aim) continue;
      // 按覆盖格集合去重（同一 line 射线不同点击格结果相同；取首个）
      const coverageKey = aim.cells.map(cell => geometry.idxOf(cell)).join(',');
      if (coverageSeen.has(coverageKey)) continue;
      coverageSeen.add(coverageKey);
      const action = {
        type: 'attack',
        payload: { attackerId: unit.id, q: targetPos.q, r: targetPos.r },
      };
      const key = actionKey(action);
      // 用临时投影算攻击收益（对可见单位/HQ/隐藏概率）
      const tempProj = {
        ...proj,
        enemyHp: new Map(proj.enemyHp),
        enemyHqHp: new Map(proj.enemyHqHp),
        enemyDead: new Set(proj.enemyDead),
        attackCounts: new Map(proj.attackCounts),
        hiddenValue: 0,
      };
      applyAttackProjection(C, belief, tempProj, action);
      const value = tempProj.hiddenValue;
      if (value <= 0.002) continue;
      order++;
      out.push({
        action,
        actionKey: key,
        pruneScore: value,
        tie: tieOf(C, aimIdx, unitsOrder.get(unit.id) ?? 0),
        order,
      });
    }
  }
  return out;
}

function generateHealCandidates(C, belief, proj) {
  const geometry = C.geometry;
  const out = [];
  const unitsOrder = ownUnitSeatOrder(C);
  for (const unit of C.ownUnits) {
    if (unit.type !== 'support') continue;
    const spec = unit.spec;
    const healPower = unit.healPower ?? spec.healPower ?? 0;
    if (!(healPower > 0)) continue;
    const range = spec.healRange ?? unit.attackRange ?? 0;
    if (!(range > 0)) continue;
    const fromIdx = proj.positions.get(unit.id) ?? unit.idx;
    const fromPos = { q: geometry.q[fromIdx], r: geometry.r[fromIdx] };
    const shape = spec.healShape?.type ?? 'single';
    const wounded = [];
    for (const ally of C.ownUnits) {
      if (ally.id === unit.id) continue;
      const hp = proj.ownHp.get(ally.id) ?? ally.hp ?? 0;
      const maxHp = ally.maxHp ?? ally.spec.hp ?? 1;
      if (hp < maxHp) {
        const idx = proj.positions.get(ally.id) ?? ally.idx;
        wounded.push({ ally, idx, missing: maxHp - hp, maxHp });
      }
    }
    if (wounded.length === 0) continue;
    const aimCandidates = new Set();
    if (shape === 'arc') {
      for (const nIdx of geometry.neighborIdx[fromIdx] ?? []) aimCandidates.add(nIdx);
    } else {
      for (const w of wounded) {
        const d = hexDistance(fromPos, geometry.pos(w.idx));
        if (d <= range) {
          aimCandidates.add(w.idx);
        }
      }
    }
    const coverageSeen = new Set();
    let order = 0;
    for (const aimIdx of aimCandidates) {
      const targetPos = geometry.pos(aimIdx);
      const aim = coveredCells(geometry, fromPos, spec, 'healShape', targetPos, range);
      if (!aim) continue;
      let value = 0;
      const coverageKey = aim.cells.map(cell => geometry.idxOf(cell)).join(',');
      if (coverageSeen.has(coverageKey)) continue;
      coverageSeen.add(coverageKey);
      for (const cell of aim.cells) {
        const idx = geometry.idxOf(cell);
        const w = wounded.find(candidate => candidate.idx === idx);
        if (!w) continue;
        const applied = Math.min(w.missing, healPower + C.healVariance / 2);
        value += applied * C.hpUtility(w.ally);
      }
      if (value <= 0.001) continue;
      order++;
      const action = { type: 'heal', payload: { supportId: unit.id, q: targetPos.q, r: targetPos.r } };
      out.push({
        action,
        actionKey: actionKey(action),
        pruneScore: value,
        tie: tieOf(C, aimIdx, unitsOrder.get(unit.id) ?? 0),
        order,
      });
    }
  }
  return out;
}

function deployOriginsOf(C, proj) {
  const origins = [];
  if (C.ownHq && C.balance.deployFromHq !== false) {
    origins.push({ id: C.ownHq.id ?? C.owner, idx: C.ownHqIdx, discount: 0, label: 'hq' });
  }
  for (const cp of C.cps) {
    if (cp.owner !== C.owner) continue;
    if (cp.spec?.canDeploy === false) continue;
    origins.push({
      id: cp.id, idx: cp.idx,
      discount: cp.spec?.deployDiscount ?? 0, kind: cp.kind, label: 'cp',
    });
  }
  return origins;
}

function scoreDeployCandidate(C, belief, proj, type, origin, toIdx, opts) {
  const spec = C.unitsSpec[type];
  if (!spec) return -Infinity;
  const cost = Math.max(0, (spec.cost ?? 50) - (origin.discount ?? 0));
  if (cost > proj.supplies) return -Infinity;
  const geometry = C.geometry;
  const value = spec.cost ?? 50;
  // 1) 编制缺口与角色：经济效率优先，避免「两个重装吃掉全部补给」式首轮。
  const counts = {};
  for (const unit of C.ownUnits) counts[unit.type] = (counts[unit.type] ?? 0) + 1;
  for (const deployed of proj.deployed) counts[deployed.type] = (counts[deployed.type] ?? 0) + 1;
  const totalUnits = C.ownUnits.length + proj.deployed.length;
  const desired = Math.min(8, Math.max(4, Math.min(C.actionLimit, 3 + Math.floor(C.round / 2) + (C.round <= 2 ? 2 : 0))));
  const remainingSlots = Math.max(0, C.actionLimit - proj.actions.length);
  const need = Math.max(0, desired - totalUnits);
  let score = 6;
  if (need > 0) score += 26 + (totalUnits === 0 ? 26 : 0) + (need >= 2 ? 6 : 0);
  const roleScore = { scout: 10, infantry: 12, ranger: 9, support: 7, heavy: 6 };
  score += roleScore[type] ?? 8;
  const countOf = key => counts[key] ?? 0;
  const wounded = C.ownUnits.some(unit => hpRatio(unit) < 0.72);
  if (type === 'scout') {
    if (countOf('scout') === 0) score += 10;
    if (countOf('scout') >= 2) score -= 14;
    if (countOf('scout') >= 3) score -= 24;
  } else if (type === 'infantry') {
    if (countOf('infantry') < 2) score += 8;
  } else if (type === 'ranger') {
    if (countOf('ranger') === 0) score += 9;
    if (countOf('ranger') >= 2) score -= 12;
  } else if (type === 'support') {
    if (countOf('support') === 0 && (wounded || C.round >= 3)) score += 10;
    if (countOf('support') >= 1) score -= 12;
  } else if (type === 'heavy') {
    if (countOf('heavy') >= 1) score -= 18;
    if (countOf('heavy') >= 2) score -= 30;
  }
  // 经济效率：在还想补员且还有行动点时，过贵兵种占用过多预算要扣分。
  if (remainingSlots > 0 && proj.supplies > 0) {
    const slotsToFill = Math.max(1, Math.min(remainingSlots, Math.max(1, need)));
    const fairShare = proj.supplies / slotsToFill;
    if (cost > fairShare) score -= (cost - fairShare) * (need > 0 ? 0.5 : 0.2);
  }
  score -= cost * 0.12;
  score += value * (C.armyW * TACT_ARMY - C.supplyValue) * 0.06;

  // 2) 位置价值：占点、攻城位、防守位、视野
  const toPos = geometry.pos(toIdx);
  const canCapture = spec.canCapture ?? false;
  const attackRange = spec.attackRange ?? 0;
  for (const cp of C.cps) {
    const dist = distUnderProj(C, proj, cp.idx);
    if (!dist) continue;
    const d = dist[toIdx];
    if (cp.owner !== C.owner) {
      if (d >= 0) score += Math.max(0, 8 - d) * (cp.futureValue * 0.012 + 0.8);
      if (canCapture && toIdx === cp.idx) score += cp.futureValue * 0.28;
    } else {
      const threat = belief.threatMap[cp.idx] ?? 0;
      if (d >= 0 && threat > 0.6) score += Math.max(0, 4 - d) * 2.2 * Math.min(3, threat);
    }
  }
  for (const hq of C.enemyHqs) {
    if (projectedHqHp(C, proj, hq) <= 0) continue;
    const dist = distUnderProj(C, proj, hq.idx);
    const hqDist = dist ? dist[toIdx] : hexDistance(toPos, { q: hq.q, r: hq.r });
    if (hqDist >= 0) score += Math.max(0, 10 - hqDist) * (0.9 + C.hqHpUtility * 0.12);
  }
  if (C.ownHqIdx >= 0 && C.ownHqDist) {
    const hqThreat = belief.threatMap[C.ownHqIdx] ?? 0;
    const hqHorizon = belief.hqHorizonThreat ?? 0;
    const hqDamaged = C.ownHq
      ? Math.max(0, (C.ownHq.maxHp ?? C.ownHq.hp ?? 0) - (C.ownHq.hp ?? 0)) / Math.max(1, C.ownHq.maxHp ?? 180)
      : 0;
    const d = C.ownHqDist[toIdx];
    const defendW = unitDefenseRole(type) * (0.5 + Math.min(3, hqThreat) * 0.4
      + hqHorizon * 0.8 + hqDamaged * 1.2);
    if (d >= 0) score += Math.max(0, 5 - d) * 2.6 * defendW;
  }
  const visR = visionRadiusFor(C.config, type);
  if (visR > 0) score += belief.intelGain(toIdx, visR) * 5;
  const threat = Math.min(6, belief.threatMap[toIdx] ?? 0);
  score -= threat * (6 + value / 12) * 0.55;
  if (origin.idx === toIdx) score -= 5;
  return score;
}

function unitDefenseRole(type) {
  if (type === 'heavy') return 1.4;
  if (type === 'infantry') return 1.15;
  if (type === 'ranger') return 0.9;
  if (type === 'support') return 0.65;
  return 0.5;
}

function generateDeployCandidates(C, belief, proj, opts) {
  const geometry = C.geometry;
  const out = [];
  if (proj.deployed.length >= C.actionLimit) return out;
  const occupied = ownOccupiedProjected(C, proj);
  for (const hq of C.hqs) occupied.add(hq.idx);
  for (const enemy of C.visibleEnemies) {
    if (projectedEnemyAlive(C, proj, enemy)) occupied.add(enemy.idx);
  }
  const origins = deployOriginsOf(C, proj);
  if (origins.length === 0) return out;
  const types = Object.keys(C.unitsSpec);
  let order = 0;
  const candidates = [];
  for (const origin of origins) {
    for (const nIdx of geometry.plainNeighborIdx[origin.idx] ?? []) {
      if (occupied.has(nIdx)) continue;
      for (const type of types) {
        const spec = C.unitsSpec[type];
        if (!spec) continue;
        const cost = Math.max(0, (spec.cost ?? 50) - (origin.discount ?? 0));
        if (cost > proj.supplies) continue;
        const score = scoreDeployCandidate(C, belief, proj, type, origin, nIdx, opts);
        if (!Number.isFinite(score)) continue;
        order++;
        const toPos = geometry.pos(nIdx);
        candidates.push({
          action: {
            type: 'deploy',
            payload: { unitType: type, fromId: origin.id, q: toPos.q, r: toPos.r },
          },
          pruneScore: score,
          tie: tieOf(C, nIdx, order),
          order,
          toIdx: nIdx,
          type,
        });
      }
    }
  }
  candidates.sort((a, b) => (b.pruneScore - a.pruneScore)
    || (b.tie.dot - a.tie.dot) || (a.tie.cross - b.tie.cross) || (a.order - b.order));
  const maxDeploy = opts.deployLimit ?? 10;
  // 每个兵种至少保留其最佳落点，再用全局高分补足，避免高价/单兵种候选挤掉多样性。
  const bestByType = new Map();
  for (const cand of candidates) {
    if (!bestByType.has(cand.type)) bestByType.set(cand.type, cand);
  }
  const picked = [];
  const pickedKeys = new Set();
  const pushCand = cand => {
    if (!cand || picked.length >= maxDeploy) return;
    if (pickedKeys.has(cand)) return;
    pickedKeys.add(cand);
    picked.push(cand);
  };
  const guaranteed = [...bestByType.values()].sort((a, b) => (b.pruneScore - a.pruneScore)
    || (b.tie.dot - a.tie.dot) || (a.tie.cross - b.tie.cross) || (a.order - b.order));
  for (const cand of guaranteed) pushCand(cand);
  for (const cand of candidates) pushCand(cand);
  for (const cand of picked) {
    cand.actionKey = actionKey(cand.action);
    out.push(cand);
  }
  return out;
}

function generateDemolishCandidates(C, belief, proj, opts) {
  const geometry = C.geometry;
  const out = [];
  const unitsOrder = ownUnitSeatOrder(C);
  const unitsState = { terrainOverride: proj.terrainOverride };
  for (const unit of C.ownUnits) {
    if (unit.type !== 'heavy') continue;
    const fromIdx = proj.positions.get(unit.id) ?? unit.idx;
    let order = 0;
    for (const nIdx of geometry.neighborIdx[fromIdx] ?? []) {
      if (projTerrain(proj, nIdx, geometry) !== 2) continue;
      if (proj.positions && [...proj.positions.values()].includes(nIdx)) continue;
      if (proj.deployed.some(d => d.idx === nIdx)) continue;
      if (C.hqCells.has(nIdx)) continue;
      const enemyHere = C.visibleByIdx.get(nIdx);
      if (enemyHere && projectedEnemyAlive(C, proj, enemyHere)) continue;
      const override = new Map(proj.terrainOverride ?? []);
      override.set(nIdx, 0);
      const stateAfter = { terrainOverride: override };
      // 粗略收益：拆掉后重装到最近敌方据点/总部的路径是否缩短
      let gain = 0;
      const distBeforeCp = [];
      for (const cp of C.cps) {
        if (cp.owner === C.owner) continue;
        const before = distFromState(geometry, unitsState, fromIdx, 99)[cp.idx];
        const after = distFromState(geometry, stateAfter, fromIdx, 99)[cp.idx];
        if (before >= 0 && after >= 0 && after < before) {
          gain = Math.max(gain, (before - after) * cp.futureValue * 0.06);
        }
      }
      for (const hq of C.enemyHqs) {
        if (projectedHqHp(C, proj, hq) <= 0) continue;
        const before = distFromState(geometry, unitsState, fromIdx, 99)[hq.idx];
        const after = distFromState(geometry, stateAfter, fromIdx, 99)[hq.idx];
        if (before >= 0 && after >= 0 && after < before) {
          gain += (before - after) * (C.hqHpUtility * 4 + 2);
        }
      }
      const prob = belief.hiddenProbAt(nIdx);
      if (gain < 1 && prob <= 0.2) continue;
      order++;
      const to = geometry.pos(nIdx);
      const action = { type: 'demolish', payload: { unitId: unit.id, q: to.q, r: to.r } };
      out.push({
        action,
        actionKey: actionKey(action),
        pruneScore: gain * 0.8 - prob * 8 - 4,
        tie: tieOf(C, nIdx, unitsOrder.get(unit.id) ?? 0),
        order,
      });
    }
  }
  return out;
}

/**
 * 生成当前投影下的候选动作（已做同单位 movesPerUnit 剪枝）。
 * 返回的每一项含 action / pruneScore / tie / order。
 */
export function generateOwnCandidates(C, belief, proj, opts = {}) {
  const localOpts = {
    movesPerUnit: opts.movesPerUnit ?? 6,
    deployLimit: opts.deployLimit ?? 10,
    remainingAfter: opts.remainingAfter ?? 0,
  };
  const cands = [];
  const seen = new Set();
  const pushAll = list => {
    for (const cand of list) {
      const key = cand.actionKey ?? actionKey(cand.action);
      if (seen.has(key)) continue;
      seen.add(key);
      cand.actionKey = key;
      cand.tie = cand.tie ?? { dot: 0, cross: 0, unitOrder: 0 };
      cand.tie = { dot: cand.tie.dot ?? 0, cross: cand.tie.cross ?? 0, unitOrder: cand.tie.unitOrder ?? 0 };
      cand.order = cand.order ?? 0;
      cand.pruneScore = cand.pruneScore ?? 0;
      cands.push(cand);
    }
  };
  pushAll(generateMoveCandidates(C, belief, proj, localOpts));
  pushAll(generateAttackCandidates(C, belief, proj, localOpts));
  pushAll(generateHealCandidates(C, belief, proj));
  pushAll(generateDeployCandidates(C, belief, proj, localOpts));
  pushAll(generateDemolishCandidates(C, belief, proj, localOpts));
  cands.push({
    action: { type: 'wait', payload: {} }, actionKey: 'wait',
    pruneScore: -1, tie: { dot: 0, cross: 0, unitOrder: 9999 }, order: 9999,
  });
  cands.sort((a, b) => (b.pruneScore - a.pruneScore)
    || (b.tie.dot - a.tie.dot)
    || (a.tie.cross - b.tie.cross)
    || (a.tie.unitOrder - b.tie.unitOrder) || (a.order - b.order));
  return cands;
}

// ------------------------------------------------------------------ 启发式局面评估

function cpEndOwnership(C, belief, proj) {
  const owners = new Map();
  for (const cp of C.cps) owners.set(cp.id, cp.owner ?? null);
  // 可见敌方占据点且可占领 → 结算时敌方会夺走（静态）
  for (const enemy of C.visibleEnemies) {
    if (!projectedEnemyAlive(C, proj, enemy)) continue;
    const spec = C.unitsSpec[enemy.type] ?? {};
    if (!(enemy.canCapture ?? spec.canCapture)) continue;
    const cp = C.cpByIdx.get(enemy.idx);
    if (!cp) continue;
    const hp = proj.enemyHp.get(enemy.id) ?? enemy.hp ?? 0;
    if (hp > 0 && owners.get(cp.id) !== enemy.owner) owners.set(cp.id, enemy.owner);
  }
  // 己方位于据点上的可占领单位（存活，占领优先于敌方静态？同格不能共存；按先我方）
  for (const cp of C.cps) {
    const ownThere = C.ownUnits.some(unit => {
      if (!(unit.canCapture ?? unit.spec.canCapture)) return false;
      return proj.positions.get(unit.id) === cp.idx
        && (proj.ownHp.get(unit.id) ?? unit.hp ?? 0) > 0;
    }) || proj.deployed.some(d => d.canCapture && d.idx === cp.idx);
    if (ownThere && owners.get(cp.id) !== C.owner) owners.set(cp.id, C.owner);
  }
  return owners;
}


function seatProjectedValue(C, belief, proj, owners, seat, ownHpMapOverride) {
  const isOwn = seat === C.owner;
  let value = 0;
  // 据点
  for (const cp of C.cps) {
    let owner = owners.get(cp.id);
    if (owner && !isOwn) {
      const hq = C.enemyHqByOwner.get(owner);
      if (hq && (proj.enemyHqHp.get(owner) ?? hq.hp ?? 0) <= 0 && owner === seat) {
        // 该座位已被淘汰：不计据点
        owner = null;
      }
    }
    if (owner === seat && !(owner !== C.owner && (proj.enemyHqHp.get(owner) ?? C.enemyHqByOwner.get(owner)?.hp ?? 1) <= 0)) {
      value += cp.futureValue;
    }
  }
  // 军力
  let army = 0;
  let unitCount = 0;
  let supply = isOwn ? proj.supplies : (C.view.resources?.[seat]?.supplies ?? 0);
  for (const unit of C.ownUnits) {
    if (!isOwn) continue;
    const hp = proj.ownHp.get(unit.id) ?? unit.hp ?? 0;
    const cost = unit.cost ?? unit.spec.cost ?? 50;
    const maxHp = unit.maxHp ?? unit.spec.hp ?? 1;
    army += cost * clamp(hp / Math.max(1, maxHp), 0, 1);
    unitCount++;
  }
  for (const deployed of proj.deployed) {
    if (!isOwn) continue;
    army += deployed.cost ?? 0;
    unitCount++;
  }
  if (!isOwn) {
    for (const unit of C.visibleEnemies) {
      if (unit.owner !== seat) continue;
      if (!projectedEnemyAlive(C, proj, unit)) continue;
      const hp = proj.enemyHp.get(unit.id) ?? unit.hp ?? 0;
      const cost = unit.cost ?? unit.spec.cost ?? 50;
      const maxHp = unit.maxHp ?? unit.spec.hp ?? 1;
      army += cost * clamp(hp / Math.max(1, maxHp), 0, 1);
      unitCount++;
    }
    // 隐藏敌军按信念期望规模计（各计划共享的常数，用于多人局判断领先者）
    // 这里只计已知隐藏轨迹的期望兵力（粗略）
    let hiddenArmy = 0;
    for (const dist of belief.hiddenDistributions) {
      if (dist.seat !== seat) continue;
      const type = dist.kind === 'track' ? dist.type : null;
      if (type) {
        const spec = C.unitsSpec[type] ?? {};
        hiddenArmy += (spec.cost ?? 50) * (dist.confidence ?? 1);
        unitCount += (dist.confidence ?? 1);
      } else {
        hiddenArmy += (dist.count ?? 0) * (dist.avgCost ?? belief.rosterStats.avgCost);
        unitCount += (dist.count ?? 0);
      }
    }
    if (hiddenArmy > 0) army += hiddenArmy;
  }
  value += army * C.armyW * TACT_ARMY;
  value += unitCount * 6;
  if (C.supplyW > 0 || C.supplyValue > 0) {
    value += supply * C.supplyValue;
  }
  // 总部血量 / 总部伤害
  if (isOwn) {
    if (C.ownHq) {
      const ownHqHp = Math.max(0, C.ownHq.hp ?? 0);
      value += ownHqHp * C.ownHqW;
    }
    value += proj.hqDamageDealt * C.hqDmgW;
    value += proj.killValueEarned * C.killW;
  } else {
    const hq = C.enemyHqByOwner.get(seat);
    if (hq) {
      const hp = proj.enemyHqHp.get(seat) ?? hq.hp ?? 0;
      value += Math.max(0, hp) * C.ownHqW;
    }
  }
  return value;
}

/** 启发式局面价值：相对最强对手的投影终局分差 + 剩余步数潜力 + 风险。 */
export function stateHeuristic(C, belief, proj, remainingSteps) {
  const geometry = C.geometry;
  const owners = cpEndOwnership(C, belief, proj);
  let ownValue = seatProjectedValue(C, belief, proj, owners, C.owner);
  let bestEnemy = -Infinity;
  let secondEnemy = -Infinity;
  for (const seat of C.enemySeats) {
    if ((proj.enemyHqHp.get(seat) ?? C.enemyHqByOwner.get(seat)?.hp ?? 1) <= 0) {
      // 被淘汰的对手退出竞争
      continue;
    }
    const value = seatProjectedValue(C, belief, proj, owners, seat);
    if (value > bestEnemy) { secondEnemy = bestEnemy; bestEnemy = value; }
    else if (value > secondEnemy) { secondEnemy = value; }
  }
  if (!Number.isFinite(bestEnemy)) bestEnemy = 0;
  let utility = ownValue - bestEnemy + proj.hiddenValue;
  if (Number.isFinite(secondEnemy)) utility -= 0.08 * Math.max(0, secondEnemy);
  // 未花补给在本轮剩余行动点内可转化为军力：按可部署上限计入，避免高价单位一次性
  // 吃光预算的中间节点被高估（否则束搜索会系统性偏向重装/游侠）。
  if (remainingSteps > 0 && proj.supplies > 0 && C.ownHq) {
    const costs = Object.values(C.unitsSpec).map(spec => spec?.cost ?? 0).filter(cost => cost > 0);
    const minCost = costs.length ? Math.min(...costs) : 0;
    const maxCost = costs.length ? Math.max(...costs) : 0;
    const slots = Math.min(remainingSteps, Math.floor(proj.supplies / Math.max(1, minCost)));
    if (slots > 0) {
      const convertible = maxConvertibleSpend(C, slots, proj.supplies);
      utility += convertible * Math.max(0, C.armyW * TACT_ARMY - C.supplyValue) + slots * 7;
    }
  }

  // 平滑态势潜力：按当前投影站位计算（不累计历史动作，来回移动不会刷分）。
  // 只作方向引导；真实收益由基础投影价值与多情景模拟兑现。
  {
    // 可占领单位对未占据点的进度：每个据点取贡献最大的前两个单位，避免单点堆人过拟合。
    const cpContrib = new Map(C.cps.map(cp => [cp.id, []]));
    for (const unit of C.ownUnits) {
      if (!(unit.canCapture ?? unit.spec.canCapture)) continue;
      const hp = proj.ownHp.get(unit.id) ?? unit.hp ?? 0;
      if (hp <= 0) continue;
      const fromIdx = proj.positions.get(unit.id) ?? unit.idx;
      const moveRange = Math.max(1, unit.moveRange ?? unit.spec.moveRange ?? 1);
      for (const cp of C.cps) {
        if (owners.get(cp.id) === C.owner) continue;
        const dist = distUnderProj(C, proj, cp.idx);
        if (!dist) continue;
        const d = dist[fromIdx];
        if (d < 0) continue;
        const steps = Math.ceil(d / moveRange);
        cpContrib.get(cp.id).push(cp.futureValue * 0.155 * Math.pow(0.7, Math.max(0, steps - 1)));
      }
      // 已占据点受威胁时，回防/驻守也有小幅势能
      for (const cp of C.cps) {
        if (cp.owner !== C.owner) continue;
        const threat = belief.threatMap[cp.idx] ?? 0;
        if (threat < 0.8) continue;
        const dist = distUnderProj(C, proj, cp.idx);
        if (!dist) continue;
        const d = dist[fromIdx];
        if (d < 0) continue;
        const moveRange2 = Math.max(1, unit.moveRange ?? unit.spec.moveRange ?? 1);
        const steps = Math.ceil(d / moveRange2);
        utility += cp.futureValue * 0.09 * Math.min(2.5, threat) * Math.pow(0.66, Math.max(0, steps));
      }
    }
    for (const contributions of cpContrib.values()) {
      contributions.sort((a, b) => b - a);
      utility += contributions.slice(0, 2).reduce((a, b) => a + b, 0);
    }
    // 每个可攻击单位对敌方总部 / 可见敌军的站位进度（按单位加总，鼓励多单位展开）
    for (const unit of C.ownUnits) {
      if ((unit.attackRange ?? unit.spec.attackRange ?? 0) <= 0) continue;
      const hp = proj.ownHp.get(unit.id) ?? unit.hp ?? 0;
      if (hp <= 0) continue;
      const fromIdx = proj.positions.get(unit.id) ?? unit.idx;
      const spec = unit.spec;
      const range = unit.attackRange ?? spec.attackRange ?? 0;
      const moveRange = Math.max(1, unit.moveRange ?? spec.moveRange ?? 1);
      const attack = unit.attack ?? spec.attack ?? 0;
      let bestPotential = 0;
      for (const hq of C.enemyHqs) {
        const hpLeft = proj.enemyHqHp.get(hq.owner) ?? hq.hp ?? 0;
        if (hpLeft <= 0) continue;
        const dist = distUnderProj(C, proj, hq.idx);
        if (!dist) continue;
        const d = dist[fromIdx];
        if (d < 0) continue;
        const steps = Math.max(0, Math.ceil((Math.max(0, d - range)) / moveRange));
        const dmg = Math.max(C.minimumDamage, attack - (hq.defense ?? 0));
        const weakFactor = 1 + 0.7 * (1 - clamp(hpLeft / Math.max(1, hq.maxHp ?? hq.hp ?? 1), 0, 1));
        const value = (Math.min(hpLeft, dmg) * C.hqHpUtility * 0.95
          + (dmg >= hpLeft ? HQ_LETHAL_BONUS * 0.3 : 0)) * weakFactor;
        const potential = value * 0.32 * Math.pow(0.72, steps);
        if (potential > bestPotential) bestPotential = potential;
      }
      for (const enemy of C.visibleEnemies) {
        if (!projectedEnemyAlive(C, proj, enemy)) continue;
        const dist = distUnderProj(C, proj, enemy.idx);
        if (!dist) continue;
        const d = dist[fromIdx];
        if (d < 0) continue;
        const steps = Math.max(0, Math.ceil((Math.max(0, d - range)) / moveRange));
        const dmg = Math.max(C.minimumDamage, attack - (enemy.defense ?? enemy.spec.defense ?? 0));
        const hpLeft = proj.enemyHp.get(enemy.id) ?? enemy.hp ?? 0;
        const value = Math.min(hpLeft, dmg) * C.hpUtility(enemy) * 0.8
          + (dmg >= hpLeft ? C.killBonusOf(enemy) : 0);
        const potential = value * 0.11 * Math.pow(0.72, steps);
        if (potential > bestPotential) bestPotential = potential;
      }
      utility += bestPotential;
    }
    // 支援站位与侦察信息的小幅势能
    for (const unit of C.ownUnits) {
      const fromIdx = proj.positions.get(unit.id) ?? unit.idx;
      const visionR = visionRadiusFor(C.config, unit.type);
      if (visionR > 0) {
        utility += belief.intelGain(fromIdx, visionR) * (unit.type === 'scout' ? 1.2 : 0.45);
      }
      if (unit.type === 'support') {
        const range = unit.spec.healRange ?? unit.attackRange ?? 0;
        if (!(range > 0)) continue;
        for (const ally of C.ownUnits) {
          if (ally.id === unit.id) continue;
          const hp = proj.ownHp.get(ally.id) ?? ally.hp ?? 0;
          const maxHp = ally.maxHp ?? ally.spec.hp ?? 1;
          if (hp >= maxHp) continue;
          const allyIdx = proj.positions.get(ally.id) ?? ally.idx;
          const d = hexDistance(geometry.pos(fromIdx), geometry.pos(allyIdx));
          if (d <= range) {
            const applied = Math.min(maxHp - hp, (unit.healPower ?? unit.spec.healPower ?? 0) + C.healVariance / 2);
            utility += applied * C.hpUtility(ally) * 0.1;
          }
        }
      }
    }
  }

  // 多轮攻城/守城期限潜力
  if (C.remainingAfter > 0) {
    const ownSiege = futureSiegeDamage(C, belief, proj, C.owner, C.enemyHqs);
    for (const enemySeat of C.enemySeats) {
      const hq = C.enemyHqByOwner.get(enemySeat);
      if (!hq) continue;
      const hpLeft = proj.enemyHqHp.get(enemySeat) ?? hq.hp ?? 0;
      if (hpLeft <= 0) continue;
      const potential = ownSiege.get(enemySeat) ?? 0;
      const ratio = potential / Math.max(1, hpLeft);
      utility += C.enemySeats.length >= 2
        ? Math.min(340, potential * 0.08 + (ratio >= 1 ? 40 : 0))
        : potential * 0.035 + (ratio >= 1 ? 28 : 0);
    }
    // 敌方对我方总部的潜在威胁
    const enemyAttackers = [];
    for (const enemy of C.visibleEnemies) {
      if (!projectedEnemyAlive(C, proj, enemy)) continue;
      enemyAttackers.push(enemy);
    }
    for (const dist of belief.hiddenDistributions) {
      if (dist.kind === 'track') {
        const kind = 'track';
        const type = dist.type;
        const spec = C.unitsSpec[type] ?? {};
        enemyAttackers.push({
          hidden: kind, type, owner: dist.seat, q: null, idx: null,
          attack: spec.attack ?? belief.rosterStats.avgAttack,
          attackRange: spec.attackRange ?? 2, moveRange: spec.moveRange ?? 2,
          confidence: dist.confidence ?? 1,
        });
      } else {
        for (let i = 0; i < dist.count; i++) {
          enemyAttackers.push({
            hidden: 'unknown', type: 'infantry', owner: dist.seat, idx: null,
            attack: belief.rosterStats.avgAttack, attackRange: 2, moveRange: 2,
            confidence: 1,
          });
        }
      }
    }
    let threatDamage = 0;
    if (C.ownHq && C.ownHqIdx >= 0) {
      // 对隐藏单位用威胁图近似：已在 threatMap 中体现；对可见单位精确估算
      for (const enemy of C.visibleEnemies) {
        if (!projectedEnemyAlive(C, proj, enemy)) continue;
        const dist = distUnderProj(C, proj, C.ownHqIdx);
        if (!dist) continue;
        const d = dist[enemy.idx];
        if (d < 0) continue;
        const range = enemy.attackRange ?? enemy.spec.attackRange ?? 0;
        if (!(range > 0)) continue;
        const moveRange = Math.max(1, enemy.moveRange ?? enemy.spec.moveRange ?? 1);
        const closing = moveRange * (C.enemySeats.length >= 2
          ? 1 : Math.max(1, Math.min(3, C.actionLimit - 2)));
        const steps = d <= range ? 1 : Math.max(1, Math.ceil((d - range) / closing));
        if (steps > C.remainingAfter) continue;
        const dmg = Math.max(C.minimumDamage, (enemy.attack ?? enemy.spec.attack ?? 0) - (C.ownHq.defense ?? 0));
        const rounds = C.remainingAfter - steps + 1;
        threatDamage += dmg * rounds * Math.min(1, C.round / Math.max(1, C.totalRounds) + 0.3);
      }
      // 隐藏威胁按威胁图占位估算一个上界折扣
      const hiddenThreat = belief.threatMap[C.ownHqIdx] ?? 0;
      if (hiddenThreat > 0) {
        threatDamage += Math.min(4, hiddenThreat) * belief.rosterStats.avgAttack * 0.35
          * (C.remainingAfter + 1) * (1 - Math.min(0.85, (C.ownHq.hp ?? 0) / Math.max(1, C.ownHq.maxHp ?? 200)) * 0.3);
      }
    }
    if (threatDamage > 0 && C.ownHq) {
      const hpLeft = Math.max(1, C.ownHq.hp ?? 0);
      const ratio = threatDamage / hpLeft;
      utility -= Math.min(1.5, ratio) * 42 + (ratio >= 1 ? 35 : 0);
      utility -= Math.min(45, threatDamage * C.ownHqW * 0.035);
    }
  }

  // 风险：暴露、HQ 受威胁、领域丢失
  let exposure = 0;
  for (const unit of C.ownUnits) {
    const hp = proj.ownHp.get(unit.id) ?? unit.hp ?? 0;
    if (hp <= 0) continue;
    const idx = proj.positions.get(unit.id) ?? unit.idx;
    const threat = Math.min(6, belief.threatMap[idx] ?? 0);
    const cost = unit.cost ?? unit.spec.cost ?? 50;
    exposure += threat * (6 + cost / 10) * (0.5 + 0.5 * hpRatio(unit));
  }
  utility -= exposure * 0.55;

  if (C.ownHqIdx >= 0) {
    const hqThreat = Math.min(8, belief.threatMap[C.ownHqIdx] ?? 0);
    const hqHorizon = belief.hqHorizonThreat ?? 0;
    const hqDamaged = C.ownHq
      ? Math.max(0, (C.ownHq.maxHp ?? C.ownHq.hp ?? 0) - (C.ownHq.hp ?? 0)) : 0;
    const damagedFrac = hqDamaged / Math.max(1, C.ownHq?.maxHp ?? 180);
    if (hqThreat > 0 || hqHorizon > 0 || hqDamaged > 0) {
      let defendPower = 0;
      const nearestDists = [];
      const hqDistArr = C.ownHqDist;
      for (const unit of C.ownUnits) {
        const idx = proj.positions.get(unit.id) ?? unit.idx;
        const d = hqDistArr ? hqDistArr[idx] : geometry.distance(idx, C.ownHqIdx);
        if (d >= 0) {
          nearestDists.push(d);
          if (d <= 3) defendPower += 1 + (unit.attack ?? 20) / 40;
        }
      }
      for (const deployed of proj.deployed) {
        const d = hqDistArr ? hqDistArr[deployed.idx] : geometry.distance(deployed.idx, C.ownHqIdx);
        if (d >= 0) nearestDists.push(d);
      }
      nearestDists.sort((a, b) => a - b);
      const unguarded = Math.max(0, 1 - Math.min(0.8,
        defendPower / (hqThreat * 1.6 + hqHorizon * 1.2 + 1)));
      utility -= hqThreat * C.ownHqW * 4.2 * unguarded;
      utility -= hqHorizon * C.ownHqW * 12 * unguarded;
      // 平滑守备势能：最靠近 HQ 的两个单位，越近价值越高；不累计历史，来回移动不刷分。
      const guardUrgency = Math.min(3,
        hqHorizon * 1.2 + (hqDamaged > 0 ? 0.9 + damagedFrac * 1.4 : 0)
        + (C.round >= 5 ? 0.35 : 0) + hqThreat * 0.25);
      if (guardUrgency > 0.25) {
        const take = Math.min(2, nearestDists.length);
        for (let i = 0; i < take; i++) {
          utility += guardUrgency * 26 * Math.exp(-nearestDists[i] / 3.4);
        }
      }
      // 守备名额缺口：威胁临近/总部受损/多人局至少留 1–2 个单位在 HQ 2 格内。
      const enemyNearHq = hqThreat > 0.4;
      const ownFielded = C.ownUnits.length + proj.deployed.length;
      let guardNeed = 1;
      if (C.enemySeats.length >= 2) guardNeed = 0;
      else if (enemyNearHq) {
        guardNeed = Math.min(ownFielded, (hqDamaged > 0 || hqHorizon > 0.55) ? 4 : 3);
      }
      else if (hqDamaged > 0 || hqHorizon > 0.75) guardNeed = 2;
      const inZone = nearestDists.filter(d => d <= 2).length;
      const deficit = Math.max(0, guardNeed - inZone);
      const deficitUrgency = Math.min(3,
        0.35 + hqHorizon * 1.3 + (hqDamaged > 0 ? 1.0 + damagedFrac * 1.5 : 0)
        + (enemyNearHq ? 0.8 : 0) + (C.round >= 4 ? 0.2 : 0));
      if (C.enemySeats.length === 1 && deficit > 0 && deficitUrgency > 0.4) {
        utility -= deficit * 64 * deficitUrgency;
      }
    }
  }
  return utility;
}

function futureSiegeDamage(C, belief, proj, seat, enemyHqs) {
  const out = new Map();
  if (seat !== C.owner) return out;
  for (const hq of enemyHqs) {
    const hpLeft = proj.enemyHqHp.get(hq.owner) ?? hq.hp ?? 0;
    if (hpLeft <= 0) { out.set(hq.owner, 0); continue; }
    let total = 0;
    for (const unit of C.ownUnits) {
      const hp = proj.ownHp.get(unit.id) ?? unit.hp ?? 0;
      if (hp <= 0) continue;
      const spec = unit.spec;
      const range = unit.attackRange ?? spec.attackRange ?? 0;
      if (!(range > 0)) continue;
      const fromIdx = proj.positions.get(unit.id) ?? unit.idx;
      const dist = distUnderProj(C, proj, hq.idx);
      if (!dist) continue;
      const d = dist[fromIdx];
      if (d < 0) continue;
      const moveRange = Math.max(1, unit.moveRange ?? spec.moveRange ?? 1);
      const movesPerRound = C.enemySeats.length >= 2
        ? 1 : Math.max(1, Math.min(3, C.actionLimit - 2));
      const arrival = d <= range ? 1 : Math.max(1, Math.ceil((d - range) / (moveRange * movesPerRound)));
      const rounds = C.remainingAfter - arrival + 1;
      if (rounds <= 0) continue;
      const dmg = Math.max(C.minimumDamage, (unit.attack ?? spec.attack ?? 0) - (hq.defense ?? 0));
      total += dmg * Math.min(rounds, C.attackLimit * rounds) * 0.75;
    }
    for (const deployed of proj.deployed) {
      const range = deployed.attackRange ?? 0;
      if (!(range > 0)) continue;
      const dist = distUnderProj(C, proj, hq.idx);
      if (!dist) continue;
      const d = dist[deployed.idx];
      if (d < 0) continue;
      const moveRange = Math.max(1, deployed.moveRange ?? 1);
      const movesPerRound = C.enemySeats.length >= 2
        ? 1 : Math.max(1, Math.min(3, C.actionLimit - 2));
      const arrival = d <= range ? 1 : Math.max(1, Math.ceil((d - range) / (moveRange * movesPerRound)));
      const rounds = C.remainingAfter - arrival + 1;
      if (rounds <= 0) continue;
      const dmg = Math.max(C.minimumDamage, (deployed.attack ?? 0) - (hq.defense ?? 0));
      total += dmg * rounds * 0.5;
    }
    out.set(hq.owner, total);
  }
  return out;
}

export const __plannerInternals = {
  scoreMoveCandidate, generateMoveCandidates, generateAttackCandidates,
  generateHealCandidates, generateDeployCandidates, generateDemolishCandidates,
  cpEndOwnership, seatProjectedValue, futureSiegeDamage, historicalStats,
};

// ------------------------------------------------------------------ 模拟状态与历史统计

function historicalStats(C, belief, memory) {
  const out = {};
  const owners = new Set([
    C.owner, ...C.enemySeats, ...Object.keys(C.view.players ?? {}),
    ...Object.keys(C.view.resources ?? {}), ...Object.keys(C.view.headquarters ?? {}),
  ]);
  const roundsCompleted = Math.max(0, C.round - 1);
  const history = Array.isArray(memory?.cpHoldHistory) ? memory.cpHoldHistory : [];
  for (const seat of owners) {
    let holdSum = 0;
    let recorded = 0;
    for (const entry of history) {
      recorded++;
      let held = 0;
      for (const cp of C.cps) if (entry.owners?.[cp.id] === seat) held++;
      holdSum += held;
    }
    const currentHeld = C.cps.filter(cp => cp.owner === seat).length;
    const missing = Math.max(0, roundsCompleted - recorded);
    holdSum += missing * currentHeld;
    const stats = { controlHold: holdSum, controlHoldRounds: roundsCompleted };
    const viewStats = C.view.players?.[seat]?.stats;
    if (viewStats) {
      for (const key of ['controlHold', 'controlHoldRounds', 'headquartersDamage', 'killValue', 'unitsDestroyed']) {
        if (Number.isFinite(viewStats[key])) stats[key] = viewStats[key];
      }
    }
    if (seat === C.owner) {
      if (!Number.isFinite(stats.headquartersDamage)) {
        if (C.enemySeats.length === 1) {
          let dmg = 0;
          for (const hq of C.enemyHqs) dmg += Math.max(0, (hq.maxHp ?? hq.hp ?? 0) - (hq.hp ?? 0));
          stats.headquartersDamage = dmg;
        } else {
          stats.headquartersDamage = 0;
        }
      }
      if (!Number.isFinite(stats.killValue)) stats.killValue = 0;
    } else if (C.enemySeats.length === 1 && C.ownHq) {
      // 双人局：己方总部的损失全部来自唯一对手，可公开推断其总部伤害统计。
      stats.headquartersDamage = Math.max(0, (C.ownHq.maxHp ?? C.ownHq.hp ?? 0) - (C.ownHq.hp ?? 0));
    }
    if (!Number.isFinite(stats.controlHold)) stats.controlHold = holdSum;
    if (!Number.isFinite(stats.controlHoldRounds)) stats.controlHoldRounds = roundsCompleted;
    out[seat] = stats;
  }
  return out;
}

/**
 * 为一个场景构建模拟基础状态：玩家视角 + 隐藏敌军采样 + 历史统计估计。
 * 返回 createSimStateFromView 的状态（调用方再追加隐藏单位）。
 */
export function prepareScenarioBase(C, belief, memory, rng, templateProfiles = null) {
  const statsOverrides = historicalStats(C, belief, memory);
  const base = createSimStateFromView(C.view, C.geometry, { stats: statsOverrides });
  const hidden = sampleScenarioHidden(belief, C.geometry, templateProfiles, rng);
  for (const raw of hidden) pushSimUnit(base, raw);
  return base;
}

export function prepareScenarios(C, belief, memory, rng, deadline, perf) {
  const templates = buildScenarioTemplates(belief, memory);
  const maxScenarios = C.enemySeats.length >= 5 ? 3 : C.enemySeats.length >= 2 ? 5 : 7;
  const indexed = templates.map((template, index) => ({ template, index }));
  indexed.sort((a, b) => (b.template.weight - a.template.weight) || (a.index - b.index));
  const chosen = indexed.slice(0, maxScenarios).map(item => item.template);
  const scenarios = [];
  for (const template of chosen) {
    if (deadline && performance.now() > deadline && scenarios.length > 0) {
      if (perf) perf.timeouts++;
      break;
    }
    const baseState = prepareScenarioBase(C, belief, memory, rng, template.profiles);
    const enemyPlans = {};
    for (const seat of C.enemySeats) {
      if (deadline && performance.now() > deadline) {
        if (perf) perf.timeouts++;
        break;
      }
      const profile = template.profiles[seat] ?? 'unknown';
      enemyPlans[seat] = generateEnemyPlan(C.geometry, baseState, seat, profile, C.config, rng);
    }
    scenarios.push({
      name: template.name, profiles: template.profiles,
      weight: Math.max(0.05, template.weight),
      baseState, enemyPlans,
    });
    if (deadline && performance.now() > deadline && scenarios.length > 0) break;
  }
  return scenarios;
}

// ------------------------------------------------------------------ 模拟结果评估

function distBetweenState(state, aIdx, bIdx) {
  if (aIdx < 0 || bIdx < 0) return -1;
  if (aIdx === bIdx) return 0;
  const geometry = state.geometry;
  if (!state.terrainOverride || state.terrainOverride.size === 0) {
    return geometry.distance(aIdx, bIdx);
  }
  const dist = distFromState(geometry, state, aIdx, Infinity);
  return dist ? dist[bIdx] : -1;
}

function cpSecurityFor(state, cp, seat, remaining) {
  if (remaining <= 0) return 1;
  const geometry = state.geometry;
  let ownAtCp = false;
  let ownNearest = Infinity;
  let enemyNearest = Infinity;
  let enemyCapturersNear = 0;
  for (const unit of state.units) {
    if (!unit.alive) continue;
    if (state.status[unit.owner] !== 'active') continue;
    const d = distBetweenState(state, cp.idx, unit.idx);
    if (d < 0) continue;
    if (unit.owner === seat) {
      if (unit.canCapture && unit.idx === cp.idx) ownAtCp = true;
      if (d < ownNearest) ownNearest = d;
    } else {
      if (d < enemyNearest) enemyNearest = d;
      if (unit.canCapture && d <= 4) enemyCapturersNear++;
    }
  }
  let security;
  if (ownAtCp) {
    if (enemyNearest > 6) security = 0.93;
    else if (enemyNearest > 3) security = 0.8;
    else if (enemyNearest > 1) security = 0.63;
    else security = 0.48;
  } else {
    if (enemyNearest <= 2) security = 0.32;
    else if (ownNearest <= 2) security = 0.68;
    else security = 0.52;
  }
  if (enemyCapturersNear >= 2) security = Math.max(0.2, security - 0.12);
  return security;
}

function futureCaptureExpectation(state, cp, seat, remaining) {
  if (remaining <= 0) return { hold: 0, final: 0 };
  let ownBest = null;
  let enemyNearest = Infinity;
  for (const unit of state.units) {
    if (!unit.alive || state.status[unit.owner] !== 'active') continue;
    const d = distBetweenState(state, cp.idx, unit.idx);
    if (d < 0) continue;
    if (unit.owner === seat) {
      if (!unit.canCapture) continue;
      const moveRange = Math.max(1, unit.moveRange ?? 1);
      if (!ownBest || d < ownBest.d) ownBest = { d, moveRange };
    } else if (unit.canCapture) {
      if (d < enemyNearest) enemyNearest = d;
    }
  }
  if (!ownBest || ownBest.d <= 0) return { hold: 0, final: 0 };
  const roundsNeeded = Math.ceil(ownBest.d / ownBest.moveRange);
  if (roundsNeeded > remaining) return { hold: 0, final: 0 };
  const closer = enemyNearest === Infinity || ownBest.d <= enemyNearest;
  const base = closer ? 0.75 : 0.32;
  const prob = base * Math.pow(0.58, Math.max(0, roundsNeeded - 1));
  const holdingRounds = Math.max(0, remaining - roundsNeeded);
  return { hold: prob * holdingRounds * 0.5, final: prob * 0.42 };
}

function projectedSeatTotals(C, belief, state, afterRound) {
  const remaining = Math.max(0, C.totalRounds - afterRound);
  const totals = new Map();
  const activeSeats = Object.keys(state.status).filter(id => state.status[id] === 'active');
  for (const seat of activeSeats) {
    const stats = state.stats[seat] ?? {};
    const hq = state.hqs[seat];
    let futureHold = 0;
    let finalCps = 0;
    let cpsHeld = 0;
    for (const cp of state.cps) {
      if (cp.owner === seat) {
        cpsHeld++;
        if (remaining <= 0) {
          finalCps += 1;
        } else {
          const sec = cpSecurityFor(state, cp, seat, remaining);
          futureHold += sec * remaining;
          finalCps += sec;
        }
      } else if (remaining > 0) {
        const exp = futureCaptureExpectation(state, cp, seat, remaining);
        futureHold += exp.hold;
        finalCps += exp.final;
      }
    }
    const holdRoundsTotal = Math.max(1, (stats.controlHoldRounds ?? 0) + remaining);
    const computedHoldAvg = ((stats.controlHold ?? 0) + futureHold) / holdRoundsTotal;
    const holdAvg = remaining <= 0 && stats.controlHoldRounds > 0
      ? stats.controlHold / Math.max(1, stats.controlHoldRounds)
      : computedHoldAvg;
    const effectiveFinalCps = remaining <= 0 ? cpsHeld : finalCps;
    const cpScore = C.cpW * (C.flow * holdAvg + (1 - C.flow) * effectiveFinalCps);
    let army = 0;
    let unitCount = 0;
    for (const unit of state.units) {
      if (!unit.alive || unit.owner !== seat) continue;
      army += (unit.cost ?? 0) * clamp(unit.hp / Math.max(1, unit.maxHp), 0, 1);
      unitCount++;
    }
    const supplies = state.resources[seat]?.supplies ?? 0;
    let deployableUpside = 0;
    if (remaining > 0 && supplies > 0) {
      const costs = Object.values(C.unitsSpec).map(spec => spec?.cost ?? 0).filter(cost => cost > 0);
      const minCost = costs.length ? Math.min(...costs) : Infinity;
      if (supplies >= minCost) {
        deployableUpside = supplies * Math.max(0, C.armyW * TACT_ARMY - C.supplyValue);
      }
    }
    const total =
      cpScore
      + (stats.headquartersDamage ?? 0) * C.hqDmgW
      + ((hq && hq.alive !== false) ? Math.max(0, hq.hp ?? 0) : 0) * C.ownHqW
      + army * C.armyW * TACT_ARMY
      + unitCount * 6
      + supplies * C.supplyValue
      + deployableUpside
      + (stats.killValue ?? 0) * C.killW * TACT_KILL;
    totals.set(seat, total);
  }
  return { totals, remaining };
}

function siegePotentialFromState(C, state, seat, targetSeat, remainingRounds) {
  if (remainingRounds <= 0) return 0;
  const targetHq = state.hqs[targetSeat];
  if (!targetHq || targetHq.alive === false || (targetHq.hp ?? 0) <= 0) return 0;
  let total = 0;
  for (const unit of state.units) {
    if (!unit.alive || unit.owner !== seat || state.status[seat] !== 'active') continue;
    const range = unit.attackRange ?? 0;
    if (!(range > 0)) continue;
    const d = distBetweenState(state, unit.idx, targetHq.idx);
    if (d < 0) continue;
    const moveRange = Math.max(1, unit.moveRange ?? 1);
    const arrival = Math.ceil(Math.max(0, d - range) / moveRange);
    const shootingRounds = remainingRounds - arrival;
    if (shootingRounds <= 0) continue;
    const dmg = Math.max(state.minimumDamage, (unit.attack ?? 0) - (targetHq.defense ?? 0));
    total += dmg * shootingRounds * 0.72;
  }
  return total;
}

/**
 * 估算一组攻击方在剩余轮数内的拆 HQ 时间：考虑同时回合可用行动点连续移动
 * （AP 支持单回合多次移动后攻击），累积各轮可输出期望伤害，返回最早击毁轮次、
 * 总期望伤害与目标当前 HP。用于“HQ 击杀竞速”评估，避免只看单轮/饱和上限。
 */
function estimateHqKillRounds(C, state, attackerPredicate, targetSeat, remainingRounds) {
  const hq = state.hqs[targetSeat];
  if (!hq || hq.alive === false || (hq.hp ?? 0) <= 0) {
    return { killRound: 0, totalDamage: 0, currentHp: 0 };
  }
  const hp = hq.hp ?? 0;
  const rounds = Math.max(0, remainingRounds);
  if (rounds <= 0) return { killRound: Infinity, totalDamage: 0, currentHp: hp };
  const movesPerRound = Math.max(1, Math.min(3, C.actionLimit - 2));
  const damageByRound = new Float64Array(rounds + 2);
  let totalDamage = 0;
  const attacksPerRound = Math.max(1, state.attackLimit ?? 1);
  for (const unit of state.units) {
    if (!unit.alive || state.status[unit.owner] !== 'active') continue;
    if (!attackerPredicate(unit)) continue;
    const range = unit.attackRange ?? 0;
    if (!(range > 0)) continue;
    const d = distBetweenState(state, unit.idx, hq.idx);
    if (d < 0) continue;
    const dmg = Math.max(state.minimumDamage, (unit.attack ?? 0) - (hq.defense ?? 0));
    if (!(dmg > 0)) continue;
    const moveRange = Math.max(1, unit.moveRange ?? 1);
    const closing = moveRange * movesPerRound;
    const firstShoot = d <= range ? 1 : Math.max(1, Math.ceil((d - range) / closing));
    if (firstShoot > rounds) continue;
    const perRound = dmg * attacksPerRound;
    for (let r = firstShoot; r <= rounds; r++) damageByRound[r] += perRound;
    totalDamage += perRound * (rounds - firstShoot + 1);
  }
  let cumulative = 0;
  let killRound = Infinity;
  for (let r = 1; r <= rounds; r++) {
    cumulative += damageByRound[r];
    if (cumulative >= hp) { killRound = r; break; }
  }
  return { killRound, totalDamage, currentHp: hp };
}

export function evaluateSimulation(C, belief, memory, result, scenario) {
  const state = result.state;
  const owner = C.owner;
  if (result.terminal) {
    if (result.winner === owner) {
      return BIG_WIN + (result.finalScores ? 1 : 0);
    }
    if (result.winner === null) {
      if (result.reason === 'turn_limit_draw') {
        const scores = result.finalScores ?? computeAdjudicationScores(state);
        const active = Object.keys(state.status).filter(id => state.status[id] === 'active');
        if (active.includes(owner)) {
          const mine = scores[owner]?.total ?? 0;
          const best = Math.max(...active.map(id => scores[id]?.total ?? 0));
          return clamp(mine - best, -160, 160);
        }
      }
      return -BIG_LOSS * 0.6;
    }
    return -BIG_LOSS;
  }
  const afterRound = state.round - 1;
  const { totals, remaining } = projectedSeatTotals(C, belief, state, afterRound);
  if (!totals.has(owner)) return -BIG_LOSS * 0.8;
  const myTotal = totals.get(owner);
  let maxEnemy = -Infinity;
  let secondEnemy = -Infinity;
  for (const seat of C.enemySeats) {
    if (!totals.has(seat)) continue;
    const value = totals.get(seat);
    if (value > maxEnemy) { secondEnemy = maxEnemy; maxEnemy = value; }
    else if (value > secondEnemy) secondEnemy = value;
  }
  if (!Number.isFinite(maxEnemy)) maxEnemy = 0;
  let utility = myTotal - maxEnemy;
  if (Number.isFinite(secondEnemy)) utility -= 0.08 * Math.max(0, secondEnemy);

  if (C.enemySeats.length >= 2) {
    // 多人局（3/6 人）：沿用以“单轮进攻潜力”为主的视界，不假定两个对手合作拆家；
    // 这样 3 人局维持积极抢点/拆 HQ 的评分梯度（实证对 fog-scout 3 人 90%）。
    for (const seat of C.enemySeats) {
      if (!totals.has(seat)) continue;
      const hq = state.hqs[seat];
      if (!hq || hq.alive === false || (hq.hp ?? 0) <= 0) continue;
      const potential = siegePotentialFromState(C, state, owner, seat, remaining);
      const ratio = potential / Math.max(1, hq.hp ?? 0);
      utility += Math.min(360, potential * 0.08 + (ratio >= 1 ? 45 : 0));
    }
    if (state.hqs[owner] && state.hqs[owner].alive !== false) {
      let worstThreat = 0;
      for (const seat of C.enemySeats) {
        if (!totals.has(seat)) continue;
        worstThreat = Math.max(worstThreat,
          siegePotentialFromState(C, state, seat, owner, remaining));
      }
      const hpLeft = Math.max(1, state.hqs[owner].hp ?? 0);
      const ratio = worstThreat / hpLeft;
      utility -= Math.min(1.5, ratio) * 55 + (ratio >= 1 ? 45 : 0);
      utility -= Math.min(40, worstThreat * C.ownHqW * 0.03);
    }
  } else {
    // 2 人局：HQ 击杀竞速 + 未来期望 HQ 伤害（线性，保留“击杀/打残威胁单位”的边际价值），
    // 专门覆盖直扑/换家的快攻画像。
    let bestOurKill = Infinity;
    let bestOurDamage = 0;
    let bestOurTargetHp = 1;
    for (const seat of C.enemySeats) {
      if (!totals.has(seat)) continue;
      const hq = state.hqs[seat];
      if (!hq || hq.alive === false || (hq.hp ?? 0) <= 0) continue;
      const assess = estimateHqKillRounds(C, state, unit => unit.owner === owner, seat, remaining);
      if (assess.killRound < bestOurKill) bestOurKill = assess.killRound;
      if (assess.totalDamage > bestOurDamage) {
        bestOurDamage = assess.totalDamage;
        bestOurTargetHp = hq.hp ?? 1;
      }
    }
    const enemyAssess = estimateHqKillRounds(
      C, state, unit => unit.owner !== owner, owner, remaining);
    if (bestOurDamage > 0) {
      utility += Math.min(bestOurTargetHp * 2.5, bestOurDamage) * C.hqHpUtility * 0.05;
    }
    if (enemyAssess.totalDamage > 0 && state.hqs[owner] && state.hqs[owner].alive !== false) {
      utility -= Math.min(enemyAssess.currentHp * 2.5, enemyAssess.totalDamage) * C.ownHqW * 0.12;
    }
    if (bestOurKill <= remaining) utility += 85;
    if (enemyAssess.killRound <= remaining) {
      const weKillFaster = bestOurKill <= remaining && bestOurKill < enemyAssess.killRound;
      if (!weKillFaster) {
        const diff = Number.isFinite(bestOurKill)
          ? Math.max(0, enemyAssess.killRound - bestOurKill) : 3;
        utility -= 110 + Math.min(140, diff * 45);
      }
    }
  }

  // 本场景内新暴露的隐藏敌军（信息价值）
  let discovered = 0;
  const already = new Set(C.visibleEnemies.map(unit => unit.id));
  const visibleNow = visibleFromSourcesForState(C.geometry, state, owner);
  for (const unit of state.units) {
    if (!unit.alive || unit.owner === owner || already.has(unit.id)) continue;
    if (state.status[unit.owner] !== 'active') continue;
    if (visibleNow[unit.idx]) discovered++;
  }
  if (discovered > 0) utility += discovered * 14;
  return utility;
}

function visibleFromSourcesForState(geometry, state, owner) {
  const sources = [];
  for (const unit of state.units) {
    if (!unit.alive || unit.owner !== owner) continue;
    const radius = visionRadiusFor(state.config, unit.type);
    if (unit.idx >= 0) sources.push({ idx: unit.idx, radius });
  }
  const hq = state.hqs[owner];
  if (hq && hq.alive !== false && hq.idx >= 0) sources.push({ idx: hq.idx, radius: 1 });
  for (const cp of state.cps) {
    if (cp.owner === owner && cp.idx >= 0) sources.push({ idx: cp.idx, radius: 1 });
  }
  return visibleFromSources(geometry, state, sources);
}

// ------------------------------------------------------------------ 束搜索

function planKey(actions) {
  return actions.map(actionKey).join('|');
}

function beamDedupeKey(node, baseActionLength) {
  const actions = node.proj.actions.slice(baseActionLength);
  if (actions.length > 0 && actions.every(action => action.type === 'deploy' || action.type === 'wait')) {
    // 纯部署/等待：动作顺序不影响之后的状态，用部署集合去重，避免同编制排列占满束宽。
    const deploys = actions.filter(action => action.type === 'deploy').map(actionKey).sort();
    return `deployOnly|${deploys.join('|')}`;
  }
  return planKey(actions);
}

export function beamSearchPlans(C, belief, initialProj, remaining, deadline, perf, options = {}) {
  const seatsCount = Math.max(2, C.enemySeats.length + 1);
  const openingDeployOnly = C.ownUnits.length === 0;
  const beamWidth = options.beamWidth ?? (seatsCount >= 6 ? 2 : seatsCount >= 3 ? 4 : openingDeployOnly ? 18 : 8);
  const branchLimit = options.branchLimit ?? (seatsCount >= 6 ? 5 : seatsCount >= 3 ? 8 : openingDeployOnly ? 12 : 10);
  const movesPerUnit = options.movesPerUnit ?? (seatsCount >= 6 ? 3 : seatsCount >= 3 ? 4 : 5);
  const deployLimit = options.deployLimit ?? (seatsCount >= 6 ? 5 : 10);
  const groupKeyOf = action => {
    const payload = action.payload ?? {};
    if (action.type === 'deploy') return `deploy:${payload.unitType}`;
    if (action.type === 'move') return `move:${payload.unitId}`;
    if (action.type === 'attack') return `attack:${payload.attackerId}`;
    if (action.type === 'heal') return `heal:${payload.supportId}`;
    if (action.type === 'demolish') return `demolish:${payload.unitId}`;
    return action.type;
  };
  const baseActionLength = initialProj.actions.length;
  let beam = [{ proj: initialProj, heur: stateHeuristic(C, belief, initialProj, remaining) }];
  const finalists = [{ proj: initialProj, heur: beam[0].heur }];
  for (let depth = 0; depth < remaining; depth++) {
    if (deadline && performance.now() > deadline) {
      if (perf) perf.timeouts++;
      break;
    }
    const next = [];
    const stepsLeft = remaining - depth - 1;
    for (const node of beam) {
      if (deadline && performance.now() > deadline) break;
      const cands = generateOwnCandidates(C, belief, node.proj, {
        movesPerUnit, deployLimit, remainingAfter: stepsLeft,
      });
      if (perf) perf.nodes++;
      // 分支多样性：先为每个「兵种/单位」分组保留其最优候选，再按分值补足。
      const bestByGroup = new Map();
      for (const cand of cands) {
        const groupKey = groupKeyOf(cand.action);
        if (!bestByGroup.has(groupKey)) bestByGroup.set(groupKey, cand);
      }
      const limited = [];
      const limitedKeys = new Set();
      for (const cand of bestByGroup.values()) {
        if (limited.length >= branchLimit) break;
        const key = cand.actionKey ?? actionKey(cand.action);
        if (limitedKeys.has(key)) continue;
        limitedKeys.add(key);
        limited.push(cand);
      }
      for (const cand of cands) {
        if (limited.length >= branchLimit) break;
        const key = cand.actionKey ?? actionKey(cand.action);
        if (limitedKeys.has(key)) continue;
        limitedKeys.add(key);
        limited.push(cand);
      }
      for (const cand of limited) {
        if (deadline && performance.now() > deadline) {
          if (perf) perf.timeouts++;
          break;
        }
        const newProj = cloneProjection(node.proj);
        applyOwnActionProjection(C, belief, newProj, cand.action, { recordAction: true });
        const heur = stateHeuristic(C, belief, newProj, stepsLeft);
        const entry = { proj: newProj, heur };
        next.push(entry);
        finalists.push(entry);
        if (perf) perf.expansions++;
      }
    }
    if (next.length === 0) break;
    next.sort((a, b) => b.heur - a.heur);
    // 去重（相同剩余动作序列）；先按“首个剩余动作分组”各保留最优节点，再补足 beamWidth。
    // 这样重装/高价单位的高军力估值不会挤掉廉价多单位路线，后续由多情景模拟裁决。
    const seen = new Set();
    const bySignature = new Map();
    for (const node of next) {
      const key = beamDedupeKey(node, baseActionLength);
      if (seen.has(key)) continue;
      seen.add(key);
      const firstRemaining = node.proj.actions[baseActionLength];
      const signature = firstRemaining ? groupKeyOf(firstRemaining) : 'none';
      if (!bySignature.has(signature)) bySignature.set(signature, node);
    }
    beam = [];
    const beamKeys = new Set();
    for (const node of bySignature.values()) {
      if (beam.length >= beamWidth) break;
      const key = beamDedupeKey(node, baseActionLength);
      if (beamKeys.has(key)) continue;
      beamKeys.add(key);
      beam.push(node);
    }
    for (const node of next) {
      if (beam.length >= beamWidth) break;
      const key = beamDedupeKey(node, baseActionLength);
      if (beamKeys.has(key)) continue;
      beamKeys.add(key);
      beam.push(node);
    }
    if (beam.length === 0) break;
  }
  // 去重 finalists 并按启发式排序
  const dedup = new Map();
  for (const node of finalists) {
    const key = planKey(node.proj.actions);
    const existing = dedup.get(key);
    if (!existing || node.heur > existing.heur) dedup.set(key, node);
  }
  const sorted = [...dedup.values()].sort((a, b) => b.heur - a.heur);
  return { finalists: sorted, beamWidth, branchLimit };
}

// ------------------------------------------------------------------ 单动作合法性校验（与 planning.ts 同口径）

export function validateActionPlanning(view, owner, emptyGeometry, queueNormalized, action) {
  const geometry = emptyGeometry;
  const config = view.config ?? {};
  const unitsSpec = config.units ?? {};
  const balance = config.balance ?? {};
  if (!action || typeof action.type !== 'string') return { ok: false, reason: 'invalid_action' };
  const actionLimit = balance.actionsPerTurn ?? 5;
  if (queueNormalized.length >= actionLimit) return { ok: false, reason: 'action_limit_reached' };
  const ownUnits = new Map();
  for (const unit of view.units ?? []) {
    if (unit && unit.owner === owner && unit.alive !== false && (unit.hp ?? 1) > 0) ownUnits.set(unit.id, unit);
  }
  const positions = new Map();
  for (const [id, unit] of ownUnits) positions.set(id, geometry.idxOf(unit));
  const attackCounts = new Map();
  let deploySpend = 0;
  let terrainOverride = null;
  const terrainAt = idx => (terrainOverride && terrainOverride.has(idx) ? 0 : geometry.terrain[idx]);
  const discountFor = fromId => {
    const cp = (view.controlPoints ?? []).find(point => point.id === fromId && point.owner === owner);
    if (!cp) return 0;
    return config.balance?.controlPointTypes?.[cp.kind]?.deployDiscount ?? 0;
  };
  for (const prev of queueNormalized) {
    const p = prev.payload ?? {};
    if (prev.type === 'move' && p.unitId) {
      const idx = geometry.idxOf({ q: p.q, r: p.r });
      if (idx >= 0) positions.set(p.unitId, idx);
    } else if (prev.type === 'attack' && p.attackerId) {
      attackCounts.set(p.attackerId, (attackCounts.get(p.attackerId) ?? 0) + 1);
    } else if (prev.type === 'deploy' && p.unitType && p.fromId) {
      const spec = unitsSpec[p.unitType];
      if (spec) {
        const discount = Math.min(spec.cost ?? 0, discountFor(p.fromId));
        deploySpend += Math.max(0, (spec.cost ?? 0) - discount);
      }
    } else if (prev.type === 'demolish') {
      const idx = geometry.idxOf({ q: p.q, r: p.r });
      if (idx >= 0) {
        if (!terrainOverride) terrainOverride = new Map();
        terrainOverride.set(idx, 0);
      }
    }
  }
  const p = action.payload ?? {};
  switch (action.type) {
    case 'wait':
      return { ok: true };
    case 'move': {
      const unit = ownUnits.get(p.unitId);
      if (!unit) return { ok: false, reason: 'unit_not_found' };
      const fromIdx = positions.get(p.unitId);
      if (fromIdx === undefined || fromIdx < 0) return { ok: false, reason: 'unit_not_found' };
      const targetIdx = geometry.idxOf({ q: p.q, r: p.r });
      if (targetIdx < 0) return { ok: false, reason: 'out_of_bounds' };
      if (targetIdx === fromIdx) return { ok: false, reason: 'same_cell' };
      if (terrainAt(targetIdx) !== 0) return { ok: false, reason: 'terrain_blocked' };
      const dist = distFromState(geometry, { terrainOverride }, fromIdx, unit.moveRange ?? 0);
      if (!dist || dist[targetIdx] < 0 || dist[targetIdx] > (unit.moveRange ?? 0)) {
        return { ok: false, reason: 'out_of_range' };
      }
      return { ok: true };
    }
    case 'attack': {
      const attacker = ownUnits.get(p.attackerId);
      if (!attacker) return { ok: false, reason: 'unit_not_found' };
      if ((attackCounts.get(p.attackerId) ?? 0) >= (balance.attacksPerUnit ?? 1)) {
        return { ok: false, reason: 'attack_limit_reached' };
      }
      if (geometry.idxOf({ q: p.q, r: p.r }) < 0) return { ok: false, reason: 'invalid_attack' };
      const fromIdx = positions.get(p.attackerId);
      const fromPos = geometry.pos(fromIdx);
      const spec = unitsSpec[attacker.type];
      const aim = coveredCells(geometry, fromPos, spec, 'attackShape', { q: p.q, r: p.r }, attacker.attackRange ?? 0);
      if (!aim) return { ok: false, reason: 'invalid_attack' };
      return { ok: true };
    }
    case 'heal': {
      const support = ownUnits.get(p.supportId);
      if (!support) return { ok: false, reason: 'unit_not_found' };
      if (support.type !== 'support') return { ok: false, reason: 'invalid_heal' };
      if (geometry.idxOf({ q: p.q, r: p.r }) < 0) return { ok: false, reason: 'invalid_heal' };
      const fromIdx = positions.get(p.supportId);
      const fromPos = geometry.pos(fromIdx);
      const spec = unitsSpec[support.type];
      const range = spec?.healRange ?? support.attackRange ?? 0;
      const aim = coveredCells(geometry, fromPos, spec, 'healShape', { q: p.q, r: p.r }, range);
      if (!aim) return { ok: false, reason: 'invalid_heal' };
      return { ok: true };
    }
    case 'deploy': {
      const spec = unitsSpec[p.unitType];
      if (!spec) return { ok: false, reason: 'invalid_deploy' };
      const hq = view.headquarters?.[owner];
      const hqOrigin = hq && hq.alive !== false && (hq.id ?? owner) === p.fromId;
      const cpOrigin = (view.controlPoints ?? []).find(cp =>
        cp.id === p.fromId && cp.owner === owner && config.balance?.controlPointTypes?.[cp.kind]?.canDeploy !== false);
      const origin = hqOrigin ? hq : cpOrigin;
      if (!origin || (hqOrigin && balance.deployFromHq === false)) {
        return { ok: false, reason: 'invalid_deploy' };
      }
      const targetIdx = geometry.idxOf({ q: p.q, r: p.r });
      if (targetIdx < 0) return { ok: false, reason: 'invalid_deploy' };
      if (hexDistance({ q: origin.q, r: origin.r }, { q: p.q, r: p.r }) !== 1) {
        return { ok: false, reason: 'out_of_deploy_range' };
      }
      if (terrainAt(targetIdx) !== 0) return { ok: false, reason: 'invalid_terrain' };
      const discount = Math.min(spec.cost ?? 0, discountFor(p.fromId));
      const actualCost = Math.max(0, (spec.cost ?? 0) - discount);
      const supplies = view.resources?.[owner]?.supplies ?? 0;
      if (supplies - deploySpend < actualCost) return { ok: false, reason: 'insufficient_supplies' };
      return { ok: true };
    }
    case 'demolish': {
      const unit = ownUnits.get(p.unitId);
      if (!unit) return { ok: false, reason: 'unit_not_found' };
      if (unit.type !== 'heavy') return { ok: false, reason: 'invalid_demolish' };
      const targetIdx = geometry.idxOf({ q: p.q, r: p.r });
      if (targetIdx < 0) return { ok: false, reason: 'invalid_demolish' };
      const fromIdx = positions.get(p.unitId);
      if (hexDistance(geometry.pos(fromIdx), { q: p.q, r: p.r }) > 1) {
        return { ok: false, reason: 'invalid_demolish' };
      }
      if (terrainAt(targetIdx) !== 2) return { ok: false, reason: 'invalid_demolish' };
      return { ok: true };
    }
    default:
      return { ok: false, reason: 'unknown_action' };
  }
}

// ------------------------------------------------------------------ 主计划选择

export function choosePlan(C, belief, memory, queueNormalized, opts = {}) {
  const started = performance.now();
  const budgetMs = opts.budgetMs ?? DEFAULT_BUDGET_MS;
  const deadline = started + budgetMs;
  const perf = opts.perf ?? { nodes: 0, expansions: 0, simulations: 0, timeouts: 0, scenarios: 0 };
  const remaining = Math.max(0, C.actionLimit - queueNormalized.length);
  if (remaining <= 0) {
    return { plan: queueNormalized.slice(), remaining: [], source: 'full', perf };
  }
  const initialProj = createProjection(C, belief, queueNormalized);
  const beamDeadline = Math.min(deadline, started + budgetMs * (opts.beamFraction ?? 0.42));
  const { finalists } = beamSearchPlans(C, belief, initialProj, remaining, beamDeadline, perf, opts);
  perf.nodes = perf.nodes ?? 0;

  let best = { proj: finalists[0]?.proj ?? initialProj, score: -Infinity, evals: 0 };
  let bestHeuristic = finalists[0] ?? { proj: initialProj, heur: -Infinity };
  if (opts.useScenarios === false || performance.now() > deadline - 4) {
    best.proj = bestHeuristic.proj;
    return {
      plan: best.proj.actions.slice(),
      remaining: best.proj.actions.slice(queueNormalized.length),
      source: 'heuristic', perf,
    };
  }

  const rng = opts.rng;
  const scenarioDeadline = Math.min(deadline - 3, started + budgetMs * 0.68);
  const scenarios = prepareScenarios(C, belief, memory, rng, scenarioDeadline, perf);
  perf.scenarios = scenarios.length;
  if (scenarios.length === 0) {
    best.proj = bestHeuristic.proj;
    return {
      plan: best.proj.actions.slice(),
      remaining: best.proj.actions.slice(queueNormalized.length),
      source: 'heuristic-no-scenario', perf,
    };
  }
  const maxFinalists = opts.maxFinalists
    ?? (C.enemySeats.length >= 4 ? 4 : C.enemySeats.length >= 2 ? 8 : 12);
  const selected = [];
  const seenKeys = new Set();
  for (const node of finalists) {
    const key = planKey(node.proj.actions);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    selected.push(node);
    if (selected.length >= maxFinalists) break;
  }
  const weights = scenarios.map(s => s.weight);
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
  let evaluatedAny = false;
  for (const node of selected) {
    if (performance.now() > deadline - 1.5) {
      perf.timeouts++;
      break;
    }
    const fullPlan = node.proj.actions.slice();
    const remainingActions = fullPlan.slice(queueNormalized.length);
    const utilities = [];
    let totalWeight = 0;
    let aborted = false;
    for (let s = 0; s < scenarios.length; s++) {
      if (performance.now() > deadline - 1.5) {
        perf.timeouts++;
        aborted = true;
        break;
      }
      const scenario = scenarios[s];
      const state = cloneSimState(scenario.baseState);
      const plans = { ...scenario.enemyPlans, [C.owner]: fullPlan };
      const result = simulateRoundInPlace(state, plans);
      perf.simulations++;
      const utility = evaluateSimulation(C, belief, memory, result, scenario);
      utilities.push({ utility, weight: scenario.weight });
      totalWeight += scenario.weight;
    }
    if (utilities.length === 0) continue;
    evaluatedAny = true;
    let mean = 0;
    for (const item of utilities) mean += item.utility * (item.weight / totalWeight);
    let variance = 0;
    for (const item of utilities) variance += item.weight * Math.pow(item.utility - mean, 2);
    variance /= totalWeight;
    const std = Math.sqrt(Math.max(0, variance));
    let worst = Infinity;
    let bestUtil = -Infinity;
    for (const item of utilities) {
      if (item.utility < worst) worst = item.utility;
      if (item.utility > bestUtil) bestUtil = item.utility;
    }
    const score = 0.64 * (mean - 0.32 * std) + 0.36 * worst + node.heur * 0.0008;
    const rank = aborted ? score - 12 : score;
    if (rank > best.score) {
      best = { proj: node.proj, score: rank, mean, std, worst, evals: utilities.length };
    }
  }
  if (!evaluatedAny) {
    best.proj = bestHeuristic.proj;
    return {
      plan: best.proj.actions.slice(),
      remaining: best.proj.actions.slice(queueNormalized.length),
      source: 'heuristic-timeout', perf,
    };
  }
  return {
    plan: best.proj.actions.slice(),
    remaining: best.proj.actions.slice(queueNormalized.length),
    source: 'scenario-beam',
    score: best.score,
    perf,
  };
}

export const __evaluationInternals = {
  projectedSeatTotals, cpSecurityFor, futureCaptureExpectation, siegePotentialFromState,
};
