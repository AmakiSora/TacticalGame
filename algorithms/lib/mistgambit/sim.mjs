// algorithms/lib/mistgambit/sim.mjs
//
// mistgambit 的单轮同步结算模拟器：逐条镜像 src/engine/simultaneousResolve.ts 的
// 分步结算语义（级联预检 → 到达判定/链式腾格 → 部署 → 移动 → 爆破 → 等待 →
// 治疗先结算再结算伤害 → 死亡/淘汰 → 占点 → 轮界收入/维修/翻盘补给/回合上限裁决）。
//
// 只用于「离线推演 / 多情景评估 / 差分测试」：输入是公开状态投影 + 情景里的
// 假设敌方单位，输出是推演后的假设状态；不写回真实对局、不读取任何隐藏信息。
// 伤害/治疗掷骰取期望值（damageVarianceRange=0 时与真实引擎逐值一致，供差分测试）。
//
// 本文件不 import TS 源码；所有规则参数从 view.config / view.cells 读取。

import {
  HEX_DIRS, cellKey, hexDistance, coveredCells, visionRadiusFor,
  reachableIdx, distFromState, losClearWithOverride,
} from './core.mjs';

const T_PLAIN = 0;

function actionUnitId(action) {
  return action.unitId ?? action.attackerId ?? action.supportId;
}

function specFor(config, type) {
  return config?.units?.[type] ?? {};
}

function unitFromView(geometry, raw, config) {
  const spec = specFor(config, raw.type);
  return {
    id: raw.id,
    owner: raw.owner,
    type: raw.type,
    q: raw.q,
    r: raw.r,
    idx: geometry.idxOf({ q: raw.q, r: raw.r }),
    hp: raw.hp ?? spec.hp ?? 0,
    maxHp: raw.maxHp ?? raw.hp ?? spec.hp ?? 0,
    attack: raw.attack ?? spec.attack ?? 0,
    defense: raw.defense ?? spec.defense ?? 0,
    moveRange: raw.moveRange ?? spec.moveRange ?? 0,
    attackRange: raw.attackRange ?? spec.attackRange ?? 0,
    cost: raw.cost ?? spec.cost ?? 0,
    canCapture: raw.canCapture ?? spec.canCapture ?? false,
    healPower: raw.healPower ?? spec.healPower ?? 0,
    alive: raw.alive !== false && (raw.hp ?? 1) > 0,
  };
}

function hqFromView(geometry, owner, raw, config) {
  return {
    owner: raw.owner ?? owner,
    q: raw.q,
    r: raw.r,
    idx: geometry.idxOf({ q: raw.q, r: raw.r }),
    hp: raw.hp ?? config?.headquartersSpec?.hp ?? 0,
    maxHp: raw.maxHp ?? raw.hp ?? config?.headquartersSpec?.hp ?? 0,
    defense: raw.defense ?? config?.headquartersSpec?.defense ?? 0,
    alive: raw.alive !== false && (raw.hp ?? 1) > 0,
  };
}

function cpFromView(geometry, raw) {
  return {
    id: raw.id,
    q: raw.q,
    r: raw.r,
    idx: geometry.idxOf({ q: raw.q, r: raw.r }),
    kind: raw.kind ?? null,
    owner: raw.owner ?? null,
  };
}

function emptyStats() {
  return {
    headquartersDamage: 0, controlHold: 0, controlHoldRounds: 0,
    killValue: 0, unitsDestroyed: 0, actionPointsUsed: 0,
  };
}

/**
 * 用玩家视角（view）构建模拟基础状态。隐藏敌军不在 view.units 中，由调用方按
 * 情景追加到返回的 state.units（见 pushSimUnit）。
 */
export function createSimStateFromView(view, geometry, options = {}) {
  const config = view.config ?? {};
  const units = [];
  for (const raw of view.units ?? []) {
    if (!raw || raw.alive === false) continue;
    const unit = unitFromView(geometry, raw, config);
    if (unit.alive) units.push(unit);
  }
  const hqs = {};
  for (const [ownerKey, raw] of Object.entries(view.headquarters ?? {})) {
    if (!raw) continue;
    const owner = raw.owner ?? ownerKey;
    const hq = hqFromView(geometry, owner, raw, config);
    hqs[owner] = hq;
    // 顶层 key 可能是玩家 id；保证 hqs[owner] 可用。
    if (ownerKey !== owner) hqs[ownerKey] = hq;
  }
  const cps = [];
  for (const raw of view.controlPoints ?? []) {
    if (!raw || !Number.isFinite(raw.q)) continue;
    cps.push(cpFromView(geometry, raw));
  }
  const players = view.players ?? {};
  const resourceView = view.resources ?? {};
  const resources = {};
  const status = {};
  const stats = {};
  const allOwners = new Set([
    ...Object.keys(players), ...Object.keys(resourceView), ...Object.keys(view.headquarters ?? {}),
    ...(view.turn?.turnOrder ?? []),
  ]);
  for (const owner of allOwners) {
    resources[owner] = { supplies: resourceView[owner]?.supplies ?? 0 };
    const hq = hqs[owner];
    status[owner] = players[owner]?.status ?? (hq && hq.alive ? 'active' : 'eliminated');
    stats[owner] = { ...emptyStats(), ...(players[owner]?.stats ?? {}), ...(options.stats?.[owner] ?? {}) };
  }
  let turnOrder = Array.isArray(view.turn?.turnOrder)
    ? view.turn.turnOrder.filter(id => id in status)
    : Object.keys(players).sort((a, b) => (players[a]?.turnOrder ?? 0) - (players[b]?.turnOrder ?? 0));
  if (turnOrder.length === 0) turnOrder = [...allOwners];
  const round = view.turn?.roundNumber ?? 1;
  const state = {
    geometry,
    config,
    round,
    maxTurns: config?.balance?.maxTurns ?? null,
    actionLimit: config?.balance?.actionsPerTurn ?? 5,
    attackLimit: config?.balance?.attacksPerUnit ?? 1,
    minimumDamage: config?.balance?.minimumDamage ?? 1,
    healVarianceRange: Math.max(0, config?.balance?.healVarianceRange ?? 0),
    weighths: config?.balance?.adjudicationWeights ?? {},
    units,
    unitById: new Map(units.map(unit => [unit.id, unit])),
    hqs,
    cps,
    resources,
    status,
    stats,
    players,
    turnOrder,
    terrainOverride: null,
    terrainOverrideVersion: 0,
    nextSyntheticId: 1,
  };
  return state;
}

/** 向模拟状态追加一个（情景假设的）单位；返回该单位。 */
export function pushSimUnit(state, raw) {
  const unit = raw.id
    ? unitFromView(state.geometry, raw, state.config)
    : unitFromView(state.geometry, { ...raw, id: `sim_${raw.owner}_${state.nextSyntheticId++}` }, state.config);
  state.units.push(unit);
  state.unitById.set(unit.id, unit);
  return unit;
}

export function cloneSimState(state) {
  const units = state.units.map(unit => ({ ...unit }));
  const unitById = new Map(units.map(unit => [unit.id, unit]));
  const hqs = {};
  for (const [key, hq] of Object.entries(state.hqs)) hqs[key] = { ...hq };
  const resources = {};
  for (const [key, value] of Object.entries(state.resources)) resources[key] = { ...value };
  const stats = {};
  for (const [key, value] of Object.entries(state.stats)) stats[key] = { ...value };
  return {
    geometry: state.geometry,
    config: state.config,
    round: state.round,
    maxTurns: state.maxTurns,
    actionLimit: state.actionLimit,
    attackLimit: state.attackLimit,
    minimumDamage: state.minimumDamage,
    healVarianceRange: state.healVarianceRange,
    weighths: state.weighths,
    units,
    unitById,
    hqs,
    cps: state.cps.map(cp => ({ ...cp })),
    resources,
    status: { ...state.status },
    stats,
    players: state.players,
    turnOrder: state.turnOrder,
    terrainOverride: state.terrainOverride ? new Map(state.terrainOverride) : null,
    terrainOverrideVersion: state.terrainOverrideVersion,
    nextSyntheticId: state.nextSyntheticId,
  };
}

function terrainOf(state, idx) {
  if (state.terrainOverride && state.terrainOverride.has(idx)) return 0;
  return state.geometry.terrain[idx];
}

function hqAt(state, idx) {
  for (const key of state.turnOrder) {
    const hq = state.hqs[key];
    if (hq && hq.alive && hq.idx === idx) return hq;
  }
  for (const hq of Object.values(state.hqs)) {
    if (hq && hq.alive && hq.idx === idx) return hq;
  }
  return null;
}

function unitAt(state, idx) {
  for (const unit of state.units) {
    if (unit.alive && unit.idx === idx) return unit;
  }
  return null;
}

function activeOrder(state) {
  return state.turnOrder.filter(id => state.status[id] === 'active');
}

function damageFor(state, attacker, defense) {
  return Math.max(state.minimumDamage, (attacker.attack ?? 0) - (defense ?? 0));
}

function healFor(state, support) {
  return Math.max(0, (support.healPower ?? 0) + state.healVarianceRange / 2);
}

function setTerrainPlain(state, idx) {
  if (!state.terrainOverride) state.terrainOverride = new Map();
  state.terrainOverride.set(idx, 0);
  state.terrainOverrideVersion += 1;
}

function occupiedByAny(state, idx) {
  return unitAt(state, idx) !== null || hqAt(state, idx) !== null;
}

function cpSpec(state, kind) {
  return state.config?.balance?.controlPointTypes?.[kind] ?? null;
}

function cpIncome(state, cp) {
  return cpSpec(state, cp.kind)?.income ?? state.config?.balance?.controlPointIncome ?? 0;
}

function deployDiscountFor(state, owner, fromId) {
  const cp = state.cps.find(point => point.id === fromId && point.owner === owner);
  if (!cp) return 0;
  return cpSpec(state, cp.kind)?.deployDiscount ?? 0;
}

export function computeAdjudicationScores(state) {
  const weights = state.weighths ?? {};
  const flowRatio = weights.controlPointFlowRatio ?? 0.7;
  const scores = {};
  for (const owner of Object.keys(state.stats)) {
    const stats = state.stats[owner] ?? emptyStats();
    const ownHq = state.hqs[owner];
    const cpsHeld = state.cps.filter(cp => cp.owner === owner).length;
    const holdRounds = Math.max(1, stats.controlHoldRounds ?? 0);
    const holdAvg = Math.round(((stats.controlHold ?? 0) / holdRounds) * 100) / 100;
    let army = 0;
    for (const unit of state.units) {
      if (unit.alive && unit.owner === owner) {
        army += Math.round((unit.cost ?? 0) * (unit.maxHp > 0 ? unit.hp / unit.maxHp : 0));
      }
    }
    const total =
      (stats.headquartersDamage ?? 0) * (weights.enemyHqDamage ?? 0)
      + (ownHq?.hp ?? 0) * (weights.ownHqHp ?? 0)
      + (weights.controlPoint ?? 0) * (flowRatio * holdAvg + (1 - flowRatio) * cpsHeld)
      + army * (weights.armyValue ?? 0)
      + (state.resources[owner]?.supplies ?? 0) * (weights.supplies ?? 0)
      + (stats.killValue ?? 0) * (weights.killValue ?? 0);
    scores[owner] = {
      headquartersDamage: stats.headquartersDamage ?? 0,
      ownHqHp: ownHq?.hp ?? 0,
      controlPoints: cpsHeld,
      controlHold: holdAvg,
      armyValue: army,
      supplies: state.resources[owner]?.supplies ?? 0,
      killValue: stats.killValue ?? 0,
      total,
    };
  }
  return scores;
}

// ------------------------------------------------------------------ 分步结算

function solveArrivals(state, kept) {
  const arrivals = [];
  for (const item of kept) {
    const action = item.action;
    if (action.type !== 'move' && action.type !== 'deploy') continue;
    if (typeof action.q !== 'number' || typeof action.r !== 'number') continue;
    const idx = state.geometry.idxOf({ q: action.q, r: action.r });
    const unit = action.type === 'move' && action.unitId
      ? state.unitById.get(action.unitId) : undefined;
    arrivals.push({ item, toIdx: idx, unit });
  }
  const byIdx = new Map();
  for (const arrival of arrivals) {
    const list = byIdx.get(arrival.toIdx);
    if (list) list.push(arrival);
    else byIdx.set(arrival.toIdx, [arrival]);
  }
  const moverByUnit = new Map();
  for (const arrival of arrivals) {
    if (arrival.item.action.type === 'move' && arrival.item.action.unitId) {
      moverByUnit.set(arrival.item.action.unitId, arrival.item);
    }
  }
  const failed = new Map();
  for (const [idx, list] of byIdx) {
    if (list.length > 1) {
      for (const arrival of list) failed.set(arrival.item.action, 'destination_conflict');
      continue;
    }
    const arrival = list[0];
    if (idx < 0 || terrainOf(state, idx) !== T_PLAIN) {
      failed.set(arrival.item.action, 'destination_blocked');
      continue;
    }
    const occupantUnit = unitAt(state, idx);
    const occupantHq = occupantUnit ? null : hqAt(state, idx);
    if (occupantUnit) {
      if (!moverByUnit.has(occupantUnit.id)) {
        failed.set(arrival.item.action, 'destination_occupied');
      }
      continue;
    }
    if (occupantHq) {
      failed.set(arrival.item.action, 'destination_occupied');
      continue;
    }
  }
  // 路径可达性（步首地形/站位，爆破尚未生效）
  for (const arrival of arrivals) {
    if (arrival.item.action.type !== 'move' || !arrival.unit) continue;
    if (failed.has(arrival.item.action)) continue;
    if (arrival.toIdx < 0) { failed.set(arrival.item.action, 'path_blocked'); continue; }
    const distFrom = distFromState(state.geometry, state, arrival.unit.idx, arrival.unit.moveRange);
    if (!distFrom || distFrom[arrival.toIdx] < 0 || distFrom[arrival.toIdx] > arrival.unit.moveRange) {
      failed.set(arrival.item.action, 'path_blocked');
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const arrival of arrivals) {
      if (failed.has(arrival.item.action)) continue;
      const occupantUnit = unitAt(state, arrival.toIdx);
      if (!occupantUnit) continue;
      const dependency = moverByUnit.get(occupantUnit.id);
      if (dependency && failed.has(dependency.action)) {
        failed.set(arrival.item.action, 'destination_occupied');
        changed = true;
      }
    }
  }
  return failed;
}

function markFailedUnit(state, action, failedUnits) {
  const uid = actionUnitId(action);
  if (uid) failedUnits.add(uid);
}

/**
 * 执行一轮分步结算（原地修改 state）。plansByOwner: { owner: actions[] }。
 * options.expectedRandom=true 时伤害/治疗取期望（默认）；current sim 始终用期望值。
 */
export function simulateRoundInPlace(state, plansByOwner, options = {}) {
  const geometry = state.geometry;
  // 算法/对手画像产出的是 REST 风格的 { type, payload } 动作；引擎内部是平铺字段。
  // 这里统一解包成平铺动作，模拟器其余部分与引擎字段保持一一对应。
  const plans = {};
  for (const [owner, actions] of Object.entries(plansByOwner ?? {})) {
    plans[owner] = (actions ?? []).map(action => {
      if (!action) return action;
      if (action.payload && typeof action.payload === 'object') {
        return { ...action.payload, type: action.type };
      }
      return action;
    });
  }
  const maxSteps = Math.max(
    0,
    ...state.turnOrder.map(id => plans[id]?.length ?? 0),
  );
  const failedUnits = new Set();
  const attackCounts = new Map();
  const planTimePositions = [];
  for (const unit of state.units) {
    if (unit.alive) planTimePositions.push({ unit, q: unit.q, r: unit.r });
  }
  const events = {
    captures: [], damageDealt: {}, kills: {}, healed: {}, revealed: [],
    failed: [],
  };
  for (const id of Object.keys(state.status)) {
    events.damageDealt[id] = 0;
    events.kills[id] = 0;
    events.healed[id] = 0;
  }

  const applyDeaths = (deaths, attackerOf) => {
    for (const death of deaths) {
      const entity = death.entity;
      if (!entity.alive || entity.hp > 0) continue;
      if (death.kind === 'unit') {
        entity.alive = false;
        events.kills[death.killer] = (events.kills[death.killer] ?? 0) + 1;
        const killerStats = state.stats[death.killer];
        if (killerStats) {
          killerStats.unitsDestroyed = (killerStats.unitsDestroyed ?? 0) + 1;
          killerStats.killValue = (killerStats.killValue ?? 0) + (entity.cost ?? 0);
        }
      } else {
        const hq = entity;
        hq.alive = false;
        const owner = hq.owner;
        state.status[owner] = 'eliminated';
        for (const unit of state.units) {
          if (unit.owner === owner && unit.alive) {
            unit.alive = false;
            unit.hp = 0;
          }
        }
        for (const cp of state.cps) {
          if (cp.owner === owner) cp.owner = null;
        }
      }
    }
    // 同一批死亡（含多家总部同一步被毁）全部处理完，再按剩余存活者判定终局。
    const remaining = activeOrder(state);
    if (remaining.length === 0) {
      return { winner: null, reason: 'mutual_annihilation' };
    }
    if (remaining.length === 1) {
      return { winner: remaining[0], reason: 'last_player_standing' };
    }
    return null;
  };

  let ending = null;
  for (let step = 1; step <= maxSteps; step++) {
    if (ending) break;
    const stepActions = [];
    for (const owner of state.turnOrder) {
      if (state.status[owner] !== 'active') continue;
      const action = plans[owner]?.[step - 1];
      if (action) stepActions.push({ owner, action, step });
    }
    if (stepActions.length === 0) continue;

    // 1. 级联预检
    const kept = [];
    for (const item of stepActions) {
      const uid = actionUnitId(item.action);
      if (!uid) { kept.push(item); continue; }
      const unit = state.unitById.get(uid);
      if (!unit || !unit.alive) {
        events.failed.push({ owner: item.owner, step, type: item.action.type, reason: 'unit_gone' });
        failedUnits.add(uid);
        continue;
      }
      if (failedUnits.has(uid)) {
        events.failed.push({ owner: item.owner, step, type: item.action.type, reason: 'previous_action_failed' });
        continue;
      }
      kept.push(item);
    }

    // 2. 到达判定
    const failedArrivals = solveArrivals(state, kept);

    // 3. 部署
    for (const item of kept) {
      const action = item.action;
      if (action.type !== 'deploy') continue;
      if (failedArrivals.has(action)) {
        events.failed.push({ owner: item.owner, step, type: 'deploy', reason: failedArrivals.get(action) });
        continue;
      }
      const spec = specFor(state.config, action.unitType);
      if (!spec || spec.cost === undefined) {
        events.failed.push({ owner: item.owner, step, type: 'deploy', reason: 'unknown_unit' });
        continue;
      }
      const discount = Math.min(spec.cost, deployDiscountFor(state, item.owner, action.fromId));
      const cost = spec.cost - discount;
      const resources = state.resources[item.owner];
      if (!resources || resources.supplies < cost) {
        events.failed.push({ owner: item.owner, step, type: 'deploy', reason: 'insufficient_supplies' });
        continue;
      }
      const idx = state.geometry.idxOf({ q: action.q, r: action.r });
      if (idx < 0 || terrainOf(state, idx) !== T_PLAIN) {
        events.failed.push({ owner: item.owner, step, type: 'deploy', reason: 'destination_blocked' });
        continue;
      }
      resources.supplies -= cost;
      const unit = pushSimUnit(state, {
        owner: item.owner, type: action.unitType, q: action.q, r: action.r,
        hp: spec.hp, maxHp: spec.hp, attack: spec.attack, defense: spec.defense,
        moveRange: spec.moveRange, attackRange: spec.attackRange, cost: spec.cost,
        canCapture: spec.canCapture, healPower: spec.healPower,
      });
      events.deployed = (events.deployed ?? 0) + 1;
      if (!unit) continue;
    }

    // 4. 移动
    for (const item of kept) {
      const action = item.action;
      if (action.type !== 'move') continue;
      const unit = state.unitById.get(action.unitId);
      if (!unit || unit.owner !== item.owner || !unit.alive) {
        failedUnits.add(action.unitId);
        events.failed.push({ owner: item.owner, step, type: 'move', reason: 'unit_gone' });
        continue;
      }
      const fail = failedArrivals.get(action);
      if (fail) {
        failedUnits.add(action.unitId);
        events.failed.push({ owner: item.owner, step, type: 'move', reason: fail });
        continue;
      }
      const idx = state.geometry.idxOf({ q: action.q, r: action.r });
      // 防御性复核：与引擎一致，真实地形仍须可达。
      const distFrom = distFromState(state.geometry, state, unit.idx, unit.moveRange);
      if (idx < 0 || !distFrom || distFrom[idx] < 0 || distFrom[idx] > unit.moveRange) {
        failedUnits.add(action.unitId);
        events.failed.push({ owner: item.owner, step, type: 'move', reason: 'path_blocked' });
        continue;
      }
      unit.q = action.q;
      unit.r = action.r;
      unit.idx = idx;
    }

    // 5. 爆破
    const clearedThisStep = new Set();
    for (const item of kept) {
      const action = item.action;
      if (action.type !== 'demolish') continue;
      const unit = state.unitById.get(action.unitId);
      if (!unit || unit.owner !== item.owner || !unit.alive) {
        failedUnits.add(action.unitId);
        continue;
      }
      const idx = state.geometry.idxOf({ q: action.q, r: action.r });
      const ok = unit.type === 'heavy' && idx >= 0
        && hexDistance({ q: unit.q, r: unit.r }, { q: action.q, r: action.r }) <= 1
        && terrainOf(state, idx) === 2
        && !clearedThisStep.has(idx)
        && !occupiedByAny(state, idx);
      if (!ok) {
        failedUnits.add(action.unitId);
        events.failed.push({ owner: item.owner, step, type: 'demolish', reason: 'invalid_target' });
        continue;
      }
      setTerrainPlain(state, idx);
      clearedThisStep.add(idx);
      events.demolished = (events.demolished ?? 0) + 1;
    }

    // 6. 等待：仅消耗行动点，无状态变化。

    // 7. 攻击 / 治疗
    const strikes = [];
    const heals = [];
    for (const item of kept) {
      const action = item.action;
      if (action.type !== 'attack') continue;
      const attacker = state.unitById.get(action.attackerId);
      if (!attacker || attacker.owner !== item.owner || !attacker.alive) {
        events.failed.push({ owner: item.owner, step, type: 'attack', reason: 'unit_gone' });
        failedUnits.add(action.attackerId);
        continue;
      }
      const used = attackCounts.get(attacker.id) ?? 0;
      if (used >= state.attackLimit) {
        events.failed.push({ owner: item.owner, step, type: 'attack', reason: 'attack_limit_reached' });
        failedUnits.add(attacker.id);
        continue;
      }
      attackCounts.set(attacker.id, used + 1);
      const spec = specFor(state.config, attacker.type);
      const aim = coveredCells(
        geometry, { q: attacker.q, r: attacker.r }, spec, 'attackShape',
        { q: action.q, r: action.r }, attacker.attackRange,
      );
      if (!aim) {
        events.failed.push({ owner: item.owner, step, type: 'attack', reason: 'out_of_range' });
        failedUnits.add(attacker.id);
        continue;
      }
      const strike = { item, attacker, aim };
      if (spec?.attackLock) {
        const locked = planTimePositions.find(entry =>
          entry.unit.owner !== item.owner && entry.q === action.q && entry.r === action.r);
        if (locked) {
          strike.wasLocked = true;
          strike.lockedTargetId = locked.unit.id;
          if (locked.unit.alive && state.unitById.get(locked.unit.id) === locked.unit) {
            strike.lockedEntity = locked.unit;
          }
        }
      }
      strikes.push(strike);
    }
    for (const item of kept) {
      const action = item.action;
      if (action.type !== 'heal') continue;
      const support = state.unitById.get(action.supportId);
      if (!support || support.owner !== item.owner || !support.alive || support.type !== 'support') {
        events.failed.push({ owner: item.owner, step, type: 'heal', reason: 'out_of_range' });
        continue;
      }
      const spec = specFor(state.config, support.type);
      const healRange = spec.healRange ?? support.attackRange;
      const aim = coveredCells(
        geometry, { q: support.q, r: support.r }, spec, 'healShape',
        { q: action.q, r: action.r }, healRange,
      );
      if (!aim) {
        events.failed.push({ owner: item.owner, step, type: 'heal', reason: 'out_of_range' });
        continue;
      }
      heals.push({ item, support, aim });
    }

    // 先治疗（按最终站位覆盖格内的全部受伤友军）
    for (const heal of heals) {
      const { item, support, aim } = heal;
      const seen = new Set();
      const applied = [];
      for (const cell of aim.cells) {
        const idx = geometry.idxOf(cell);
        if (idx < 0) continue;
        const target = unitAt(state, idx);
        if (!target || target.owner !== item.owner || seen.has(target.id)) continue;
        seen.add(target.id);
        if (target.hp >= target.maxHp) continue;
        const amount = Math.min(target.maxHp - target.hp, healFor(state, support));
        if (amount > 0) {
          target.hp += amount;
          applied.push({ target, amount });
          events.healed[item.owner] = (events.healed[item.owner] ?? 0) + amount;
        }
      }
      if (applied.length === 0) {
        events.failed.push({ owner: item.owner, step, type: 'heal', reason: 'already_healthy' });
      }
    }

    // 再结算伤害；死亡在所有攻击施加完后统一处理
    const deaths = [];
    const recordedDeaths = new Set();
    for (const strike of strikes) {
      const { item, attacker, aim } = strike;
      const action = item.action;
      const targets = [];
      if (strike.wasLocked) {
        const entity = strike.lockedEntity;
        const dist = entity ? hexDistance(
          { q: attacker.q, r: attacker.r }, { q: entity.q, r: entity.r },
        ) : Infinity;
        if (entity && entity.alive && dist <= attacker.attackRange) {
          targets.push(entity);
        }
      } else {
        for (const cell of aim.cells) {
          const idx = geometry.idxOf(cell);
          if (idx < 0) continue;
          const occupantUnit = unitAt(state, idx);
          let occupant = null;
          if (occupantUnit) occupant = { kind: 'unit', entity: occupantUnit };
          else {
            const occupantHq = hqAt(state, idx);
            if (occupantHq) occupant = { kind: 'headquarters', entity: occupantHq };
          }
          if (!occupant || occupant.entity.owner === item.owner) continue;
          targets.push(occupant.entity);
        }
      }
      if (targets.length === 0) continue;
      for (const entity of targets) {
        const isHq = state.hqs[entity.owner] === entity;
        const defense = entity.defense ?? 0;
        const dmg = damageFor(state, attacker, defense);
        const before = entity.hp ?? 0;
        const actual = Math.min(before, dmg);
        entity.hp = Math.max(0, before - dmg);
        if (isHq || state.hqs[entity.owner] === entity) {
          const stats = state.stats[item.owner];
          if (stats) stats.headquartersDamage = (stats.headquartersDamage ?? 0) + actual;
          events.damageDealt[item.owner] = (events.damageDealt[item.owner] ?? 0) + actual;
        }
        if ((entity.hp ?? 0) <= 0 && !recordedDeaths.has(entity)) {
          recordedDeaths.add(entity);
          if (state.hqs[entity.owner] === entity) {
            deaths.push({ kind: 'headquarters', entity, killer: item.owner });
          } else {
            deaths.push({ kind: 'unit', entity, killer: item.owner });
          }
        }
      }
    }
    ending = applyDeaths(deaths, null);
    if (ending) break;
  }

  if (ending) {
    return { state, terminal: true, winner: ending.winner, reason: ending.reason, events };
  }

  // ---------------------------------------------------------------- 轮末占点
  for (const owner of activeOrder(state)) {
    for (const cp of state.cps) {
      if (cp.owner === owner) continue;
      const capturer = state.units.find(unit =>
        unit.alive && unit.owner === owner && unit.canCapture && unit.idx === cp.idx);
      if (!capturer) continue;
      const previousOwner = cp.owner;
      cp.owner = owner;
      events.captures.push({ pointId: cp.id, owner, previousOwner });
    }
  }
  // 控制流量累计（只对存活玩家）
  for (const owner of activeOrder(state)) {
    const held = state.cps.filter(cp => cp.owner === owner).length;
    const stats = state.stats[owner];
    if (stats) {
      stats.controlHold = (stats.controlHold ?? 0) + held;
      stats.controlHoldRounds = (stats.controlHoldRounds ?? 0) + 1;
    }
  }

  // ---------------------------------------------------------------- 回合上限裁决
  if (state.maxTurns !== null && state.round >= state.maxTurns) {
    const scores = computeAdjudicationScores(state);
    const active = activeOrder(state);
    let top = -Infinity;
    for (const id of active) top = Math.max(top, scores[id]?.total ?? 0);
    const leaders = active.filter(id => (scores[id]?.total ?? 0) === top);
    return {
      state,
      terminal: true,
      winner: leaders.length === 1 ? leaders[0] : null,
      reason: leaders.length === 1 ? 'turn_limit_score' : 'turn_limit_draw',
      events,
      finalScores: scores,
    };
  }

  // ---------------------------------------------------------------- 翻盘补给 / 新回合
  const comeback = state.config?.balance?.comebackSupply;
  if (comeback && state.round >= comeback.startRound) {
    const scores = computeAdjudicationScores(state);
    const active = activeOrder(state);
    const leaderScore = Math.max(...active.map(id => scores[id]?.total ?? 0));
    if (leaderScore > 0) {
      for (const owner of active) {
        const gap = leaderScore - (scores[owner]?.total ?? 0);
        if (gap > 0 && gap * 100 >= leaderScore * comeback.scoreGapPercent) {
          if (state.resources[owner]) state.resources[owner].supplies += comeback.amountPerRound;
        }
      }
    }
  }
  state.round += 1;
  // 新回合收入与维修（只对存活玩家）
  for (const owner of activeOrder(state)) {
    const resources = state.resources[owner];
    if (resources) {
      let income = state.config?.balance?.baseIncome ?? 0;
      for (const cp of state.cps) if (cp.owner === owner) income += cpIncome(state, cp);
      resources.supplies += income;
    }
    const repaired = new Set();
    for (const cp of state.cps) {
      if (cp.owner !== owner) continue;
      const repairAmount = cpSpec(state, cp.kind)?.repairAmount ?? 0;
      if (!(repairAmount > 0)) continue;
      for (const unit of state.units) {
        if (!unit.alive || unit.owner !== owner || unit.hp >= unit.maxHp || repaired.has(unit.id)) continue;
        const dist = hexDistance({ q: cp.q, r: cp.r }, { q: unit.q, r: unit.r });
        if (dist > 1) continue;
        const amount = Math.min(repairAmount, unit.maxHp - unit.hp);
        if (amount <= 0) continue;
        unit.hp += amount;
        repaired.add(unit.id);
        events.healed[owner] = (events.healed[owner] ?? 0) + amount;
      }
    }
  }
  return { state, terminal: false, winner: null, reason: null, events };
}

export function simulateRound(state, plansByOwner, options = {}) {
  const working = options.inPlace ? state : cloneSimState(state);
  return simulateRoundInPlace(working, plansByOwner, options);
}

export const __simInternals = {
  actionUnitId, specFor, terrainOf, unitAt, hqAt, activeOrder,
  solveArrivals, damageFor, healFor,
};
