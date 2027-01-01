// algorithms/lib/mistgambit/opponent.mjs
//
// 对手策略画像的整轮计划生成器（仅用于 mistgambit 的多情景推演 / 离线陪练）：
// 输入一个「情景状态」（含按信念采样出的隐藏敌军），为某个敌方座位生成一份
// 开环的整轮计划（≤ actionsPerTurn 个动作）。动作不读取我方任何隐藏信息：
// 只基于该座位在情景里能看见的单位、公开总部/据点/资源与自己的队列投影。
//
// 画像：
//   assault 激进进攻：压向最近/最弱的敌方总部并集火
//   capture 据点控制：抢未占据点/守己方据点，兼顾经济
//   defend  防守反击：护住自家 HQ 与已占据点，拦截逼近的可见敌军
//   raid    侦察游击：低暴露游走、抓高价值/残血目标、抢边缘据点
//   brute   兵力压制：抱团推进、优先部署与正面火力交换
//   unknown 未知策略：在合理候选中确定性随机采样，保留不确定性
//
// 所有候选排序用敌方位座位局部坐标系 (dot, cross) + 固定坐标列表，旋转等变；
// 随机噪声来自本地确定性 PRNG，不使用非确定性随机源。

import {
  hexDistance, coveredCells, reachableIdx, visibleFromSources, visionRadiusFor,
  seatFrame, cellKey,
} from './core.mjs';

const PROFILE_HQ_PRIORITY = {
  assault: 1.35, capture: 0.35, defend: 0.35, raid: 0.7, brute: 0.9, unknown: 0.7,
};
const PROFILE_CP_PRIORITY = {
  assault: 0.35, capture: 1.35, defend: 0.85, raid: 0.75, brute: 0.65, unknown: 0.75,
};
const PROFILE_UNIT_PRIORITY = {
  assault: 1.0, capture: 0.9, defend: 1.15, raid: 1.3, brute: 1.05, unknown: 1.0,
};
const PROFILE_DEPLOY = {
  assault: 0.75, capture: 0.95, defend: 0.7, raid: 0.5, brute: 1.0, unknown: 0.7,
};

function actionUnitId(action) {
  return action.unitId ?? action.attackerId ?? action.supportId;
}

function cpValueOf(spec) {
  if (!spec) return 1;
  return 1 + Math.min(1, (spec.income ?? 0) / 8) * 0.6 + (spec.repairAmount ?? 0) / 20 * 0.4
    + (spec.deployDiscount ?? 0) / 10 * 0.4;
}

function enemyVisibleSet(geometry, state, owner, unitsSpec, config) {
  const sources = [];
  for (const unit of state.units) {
    if (!unit.alive || unit.owner !== owner) continue;
    const idx = unit.idx;
    if (idx >= 0) {
      const spec = unitsSpec[unit.type] ?? {};
      const radius = visionRadiusFor(config, unit.type);
      sources.push({ idx, radius: radius || 0 });
      if (radius <= 0) sources.push({ idx, radius: 0 });
    }
  }
  const hq = state.hqs[owner];
  if (hq && hq.alive && hq.idx >= 0) sources.push({ idx: hq.idx, radius: 1 });
  for (const cp of state.cps) {
    if (cp.owner === owner && cp.idx >= 0) sources.push({ idx: cp.idx, radius: 1 });
  }
  return visibleFromSources(geometry, state, sources);
}

function occupiedProjected(ctx) {
  const set = new Set();
  for (const idx of ctx.positions.values()) set.add(idx);
  for (const hq of ctx.allHqs) set.add(hq);
  return set;
}

function buildEnemyContext(geometry, state, owner, config) {
  const unitsSpec = config.units ?? {};
  const ownUnits = state.units.filter(unit => unit.alive && unit.owner === owner);
  const frame = seatFrame(geometry, state.hqs[owner], ownUnits);
  const visible = enemyVisibleSet(geometry, state, owner, unitsSpec, config);
  const positions = new Map(ownUnits.map(unit => [unit.id, unit.idx]));
  const attackCounts = new Map();
  const claimed = new Set();
  const allHqs = Object.values(state.hqs).filter(hq => hq.alive && hq.idx >= 0).map(hq => hq.idx);
  const enemyHqs = Object.values(state.hqs).filter(hq => hq && hq.alive && hq.owner !== owner && state.status[hq.owner] === 'active');
  const ownHq = state.hqs[owner];
  const otherUnits = state.units.filter(unit =>
    unit.alive && unit.owner !== owner && state.status[unit.owner] === 'active');
  const visibleTargets = otherUnits.filter(unit => visible[unit.idx] === 1);
  const cps = state.cps;
  const cpDists = new Map();
  for (const cp of cps) {
    if (cp.idx < 0) continue;
    cpDists.set(cp.id, geometry.distFrom(cp.idx));
  }
  const hqDists = new Map();
  for (const hq of enemyHqs) {
    hqDists.set(hq.owner, geometry.distFrom(hq.idx));
  }
  const ownHqDist = ownHq && ownHq.idx >= 0 ? geometry.distFrom(ownHq.idx) : null;
  return {
    geometry, state, owner, config, unitsSpec, frame,
    ownUnits, visible, positions, attackCounts, claimed, allHqs,
    enemyHqs, ownHq, visibleTargets, otherUnits, cps, cpDists, hqDists, ownHqDist,
    supplies: state.resources[owner]?.supplies ?? 0,
    moveRangeDists: new Map(),
    actions: [],
  };
}

function distOf(ctx, fromIdx) {
  let dist = ctx.moveRangeDists.get(fromIdx);
  if (!dist) {
    dist = ctx.geometry.distFrom(fromIdx);
    ctx.moveRangeDists.set(fromIdx, dist);
  }
  return dist;
}

function candidateTieKey(ctx, idx, unitOrder) {
  return [ctx.frame.dot[idx] ?? 0, -(ctx.frame.cross[idx] ?? 0), unitOrder ?? 0, idx];
}

function betterCandidate(a, b) {
  if (!b) return true;
  if (a.score !== b.score) return a.score > b.score;
  for (let i = 0; i < 4; i++) {
    if (a.tie[i] !== b.tie[i]) return a.tie[i] > b.tie[i];
  }
  return false;
}

function buildMoveCandidates(ctx, profile, profileNoise, rng) {
  const { geometry, state, owner, unitsSpec, config } = ctx;
  const out = [];
  const occupied = occupiedProjected(ctx);
  for (const hq of Object.values(state.hqs)) {
    if (hq && hq.alive && hq.idx >= 0) occupied.add(hq.idx);
  }
  const visibleEnemyCells = new Set();
  for (const unit of ctx.visibleTargets) visibleEnemyCells.add(unit.idx);
  const visibleThreat = ctx.visibleTargets;
  const cpPriority = PROFILE_CP_PRIORITY[profile] ?? 0.7;
  const hqPriority = PROFILE_HQ_PRIORITY[profile] ?? 0.7;
  const unitPriority = PROFILE_UNIT_PRIORITY[profile] ?? 1;
  const own = ctx.ownUnits;
  let order = 0;
  for (const unit of own) {
    order++;
    const fromIdx = ctx.positions.get(unit.id);
    if (fromIdx === undefined || fromIdx < 0) continue;
    const spec = unitsSpec[unit.type] ?? {};
    const moveRange = unit.moveRange ?? spec.moveRange ?? 0;
    if (!(moveRange > 0)) continue;
    const reach = reachableIdx(geometry, state, fromIdx, moveRange);
    const distFrom = distOf(ctx, fromIdx);
    const canCapture = unit.canCapture ?? spec.canCapture ?? false;
    const attackRange = unit.attackRange ?? spec.attackRange ?? 0;
    for (const toIdx of reach) {
      if (occupied.has(toIdx)) continue;
      if (visibleEnemyCells.has(toIdx)) continue;
      let score = 0;
      const toHex = { q: geometry.q[toIdx], r: geometry.r[toIdx] };
      // 据点
      for (const cp of ctx.cps) {
        if (cp.idx < 0) continue;
        const cpSpec = config.balance?.controlPointTypes?.[cp.kind];
        const value = cpValueOf(cpSpec);
        const distBefore = distFrom[cp.idx];
        const distAfterCp = ctx.cpDists.get(cp.id) ? ctx.cpDists.get(cp.id)[toIdx] : -1;
        if (cp.owner !== owner) {
          if (canCapture) {
            if (toIdx === cp.idx) score += 130 * value * cpPriority;
            if (distAfterCp >= 0 && distFrom[cp.idx] >= 0) {
              score += (distFrom[cp.idx] - distAfterCp) * 11 * value * cpPriority;
            }
          } else if (attackRange > 0) {
            const dNow = hexDistance(geometry.pos(fromIdx), geometry.pos(cp.idx));
            const dNext = hexDistance(toHex, geometry.pos(cp.idx));
            if (dNext <= attackRange && dNow > attackRange) score += 24 * cpPriority;
            score += (dNow - dNext) * 3 * cpPriority;
          }
        } else {
          // 自家据点：防守画像更愿意回防/驻守
          const defendW = profile === 'defend' ? 1 : profile === 'capture' ? 0.55 : 0.25;
          if (distAfterCp >= 0) score += (distFrom[cp.idx] - distAfterCp) * 5 * value * defendW;
          if (toIdx === cp.idx && profile === 'defend') score += 35 * value;
        }
      }
      // 敌方总部：推进/攻城位
      for (const hq of ctx.enemyHqs) {
        const hqDist = ctx.hqDists.get(hq.owner);
        if (!hqDist) continue;
        const before = hqDist[fromIdx];
        const after = hqDist[toIdx];
        if (before >= 0 && after >= 0) {
          score += (before - after) * 15 * hqPriority;
        }
        if (attackRange > 0) {
          const dNow = hexDistance(geometry.pos(fromIdx), { q: hq.q, r: hq.r });
          const dNext = hexDistance(toHex, { q: hq.q, r: hq.r });
          if (dNext <= attackRange && dNow > attackRange) score += 55 * hqPriority;
          else if (dNext < dNow) score += 4 * hqPriority;
        }
      }
      // 追击可见敌军
      for (const target of visibleThreat) {
        if (attackRange <= 0) break;
        const dNow = hexDistance(geometry.pos(fromIdx), geometry.pos(target.idx));
        const dNext = hexDistance(toHex, geometry.pos(target.idx));
        if (dNext <= attackRange && dNow > attackRange) score += 42 * unitPriority;
        else score += (dNow - dNext) * 3.5 * unitPriority;
      }
      // 防守：自家 HQ 受威胁或单位回到 HQ 附近
      if (ctx.ownHq && ctx.ownHq.idx >= 0 && ctx.ownHqDist) {
        const dNow = ctx.ownHqDist[fromIdx];
        const dNext = ctx.ownHqDist[toIdx];
        let nearThreat = 0;
        for (const target of visibleThreat) {
          const d = geometry.distance(target.idx, ctx.ownHq.idx);
          if (d >= 0 && d <= 7) nearThreat++;
        }
        const defendW = profile === 'defend' ? 10 : profile === 'brute' ? 3 : 1.5;
        if (dNow >= 0 && dNext >= 0) {
          if (dNow > 2) score += (dNow - dNext) * (nearThreat > 0 ? 12 * defendW : 2.5);
          else if (profile === 'defend' && dNext <= 1) score += 16;
          if (nearThreat > 0 && dNext <= 2) score += 22 * defendW;
        }
      }
      // 支援跟随/贴近队友
      if (unit.type === 'support') {
        let bestMate = Infinity;
        let bestMateBefore = Infinity;
        for (const mate of own) {
          if (mate.id === unit.id) continue;
          const mateIdx = ctx.positions.get(mate.id);
          if (mateIdx === undefined) continue;
          const dd = geometry.distance(toIdx, mateIdx);
          if (dd >= 0 && dd < bestMate) bestMate = dd;
          const db = geometry.distance(fromIdx, mateIdx);
          if (db >= 0 && db < bestMateBefore) bestMateBefore = db;
        }
        if (Number.isFinite(bestMate)) {
          score += (bestMateBefore - bestMate) * 12;
          if (bestMate <= 2) score += 22;
        }
      }
      // brute 抱团
      if (profile === 'brute') {
        for (const mate of own) {
          if (mate.id === unit.id) continue;
          const mateIdx = ctx.positions.get(mate.id);
          if (mateIdx === undefined) continue;
          const d = geometry.distance(toIdx, mateIdx);
          if (d >= 0 && d <= 2) score += 5;
        }
      }
      // 侦察/游击：前压与信息
      if (profile === 'raid' && (unit.type === 'scout' || unit.type === 'ranger')) {
        let nearestEnemyHq = Infinity;
        for (const hq of ctx.enemyHqs) {
          const d = hexDistance(toHex, { q: hq.q, r: hq.r });
          if (d < nearestEnemyHq) nearestEnemyHq = d;
        }
        if (Number.isFinite(nearestEnemyHq)) score += Math.max(0, 10 - nearestEnemyHq) * 1.6;
      }
      // 暴露惩罚（只基于该座位能看见的敌军）
      let exposure = 0;
      for (const target of visibleThreat) {
        const specT = unitsSpec[target.type] ?? {};
        const reachT = (target.moveRange ?? specT.moveRange ?? 2) + (target.attackRange ?? specT.attackRange ?? 1);
        const d = geometry.distance(target.idx, toIdx);
        if (d >= 0 && d <= reachT) exposure += (target.attack ?? specT.attack ?? 20) / 25;
      }
      const dangerWeight = profile === 'defend' || profile === 'raid' ? 9 : profile === 'assault' || profile === 'brute' ? 3.5 : 6;
      score -= exposure * dangerWeight;
      if (profile === 'unknown') {
        score *= 0.75 + rng() * 0.5;
      }
      if (score > 4) {
        out.push({
          action: { type: 'move', payload: { unitId: unit.id, q: geometry.q[toIdx], r: geometry.r[toIdx] } },
          score,
          tie: candidateTieKey(ctx, toIdx, order),
          apply() {
            ctx.positions.set(unit.id, toIdx);
          },
        });
      }
    }
  }
  return out;
}

function buildAttackCandidates(ctx, profile) {
  const { geometry, state, owner, unitsSpec } = ctx;
  const out = [];
  const unitPriority = PROFILE_UNIT_PRIORITY[profile] ?? 1;
  const hqPriority = PROFILE_HQ_PRIORITY[profile] ?? 0.7;
  let order = 0;
  for (const unit of ctx.ownUnits) {
    order++;
    const used = ctx.attackCounts.get(unit.id) ?? 0;
    if (used >= state.attackLimit) continue;
    const spec = unitsSpec[unit.type] ?? {};
    const attackRange = unit.attackRange ?? spec.attackRange ?? 0;
    if (!(attackRange > 0)) continue;
    const fromIdx = ctx.positions.get(unit.id);
    if (fromIdx === undefined || fromIdx < 0) continue;
    const fromPos = { q: geometry.q[fromIdx], r: geometry.r[fromIdx] };
    const targets = [];
    for (const target of ctx.visibleTargets) {
      targets.push({ kind: 'unit', entity: target, q: target.q, r: target.r, idx: target.idx });
    }
    for (const hq of ctx.enemyHqs) {
      targets.push({ kind: 'headquarters', entity: hq, q: hq.q, r: hq.r, idx: hq.idx });
    }
    // 按计划时站位锁定：attackLock 需要 visible 目标在瞄准格
    const seenKeys = new Set();
    for (const target of targets) {
      const aimKey = `${target.q},${target.r}`;
      if (seenKeys.has(aimKey)) continue;
      seenKeys.add(aimKey);
      const aim = coveredCells(geometry, fromPos, spec, 'attackShape',
        { q: target.q, r: target.r }, attackRange);
      if (!aim) continue;
      let expected = 0;
      let lethalBonus = 0;
      let hasPotential = false;
      for (const cell of aim.cells) {
        const idx = geometry.idxOf(cell);
        if (idx < 0) continue;
        // 只评估该座位看得见的敌军与公开总部；看不见的敌军不作为瞄准依据
        const occupantUnit = state.units.find(u => u.alive && u.idx === idx && u.owner !== owner);
        let occupantHq = null;
        if (!occupantUnit) {
          occupantHq = Object.values(state.hqs).find(h => h.alive && h.idx === idx && h.owner !== owner);
        }
        const visibleUnit = occupantUnit && ctx.visible[idx] === 1 ? occupantUnit : null;
        if (visibleUnit) {
          hasPotential = true;
          const tSpec = unitsSpec[visibleUnit.type] ?? {};
          const dmg = Math.max(state.minimumDamage, (unit.attack ?? spec.attack ?? 0) - (visibleUnit.defense ?? tSpec.defense ?? 0));
          const actual = Math.min(visibleUnit.hp, dmg);
          const kill = dmg >= visibleUnit.hp;
          const value = actual * (1 + (visibleUnit.cost ?? tSpec.cost ?? 50) / 90);
          expected += value * unitPriority;
          if (kill) lethalBonus += (visibleUnit.cost ?? tSpec.cost ?? 50) * 1.1 * unitPriority;
        } else if (occupantHq) {
          hasPotential = true;
          const dmg = Math.max(state.minimumDamage, (unit.attack ?? spec.attack ?? 0) - (occupantHq.defense ?? 0));
          const actual = Math.min(occupantHq.hp, dmg);
          expected += actual * 1.6 * hqPriority;
          if (dmg >= occupantHq.hp) lethalBonus += 260 * hqPriority;
        }
      }
      if (!hasPotential) continue;
      const score = expected + lethalBonus;
      if (score <= 0.2) continue;
      out.push({
        action: { type: 'attack', payload: { attackerId: unit.id, q: target.q, r: target.r } },
        score: score * 2.2,
        tie: candidateTieKey(ctx, target.idx, order),
        apply() {
          ctx.attackCounts.set(unit.id, (ctx.attackCounts.get(unit.id) ?? 0) + 1);
        },
      });
    }
  }
  return out;
}

function buildHealCandidates(ctx, profile) {
  const { geometry, state, owner, unitsSpec } = ctx;
  const out = [];
  const supports = ctx.ownUnits.filter(unit => unit.type === 'support');
  if (supports.length === 0) return out;
  const wounded = ctx.ownUnits.filter(unit => (unit.hp ?? 0) < (unit.maxHp ?? 0));
  if (wounded.length === 0) return out;
  const healW = profile === 'defend' || profile === 'brute' ? 1.25 : 1;
  let order = 0;
  for (const support of supports) {
    order++;
    const spec = unitsSpec[support.type] ?? {};
    const range = spec.healRange ?? support.attackRange ?? 0;
    if (!(range > 0)) continue;
    const fromIdx = ctx.positions.get(support.id);
    if (fromIdx === undefined || fromIdx < 0) continue;
    const fromPos = { q: geometry.q[fromIdx], r: geometry.r[fromIdx] };
    const aimCells = new Set();
    for (const ally of wounded) {
      const idx = ctx.positions.get(ally.id);
      if (idx === undefined) continue;
      for (const center of [idx, ...geometry.neighborIdx[idx]]) aimCells.add(center);
    }
    const chosen = new Set();
    for (const centerIdx of aimCells) {
      const center = { q: geometry.q[centerIdx], r: geometry.r[centerIdx] };
      if (chosen.has(`${center.q},${center.r}`)) continue;
      const aim = coveredCells(geometry, fromPos, spec, 'healShape', center, range);
      if (!aim) continue;
      let healed = 0;
      for (const cell of aim.cells) {
        const idx = geometry.idxOf(cell);
        if (idx < 0) continue;
        const ally = wounded.find(u => ctx.positions.get(u.id) === idx);
        if (!ally) continue;
        const amount = Math.min(ally.maxHp - ally.hp, (support.healPower ?? spec.healPower ?? 0) + (state.healVarianceRange ?? 0) / 2);
        healed += amount * (1 + (ally.cost ?? 50) / 140);
      }
      if (healed <= 0.2) continue;
      chosen.add(`${center.q},${center.r}`);
      out.push({
        action: { type: 'heal', payload: { supportId: support.id, q: center.q, r: center.r } },
        score: healed * 1.5 * healW,
        tie: candidateTieKey(ctx, centerIdx, order),
        apply() {
          // 治疗不影响投影站位；同一支援可跨行动点多次治疗，但同一目标疗量上限由模拟器处理。
        },
      });
    }
  }
  return out;
}

function chooseDeployType(ctx, profile) {
  const { config, owner, state } = ctx;
  const unitsSpec = config.units ?? {};
  const orderByProfile = {
    assault: ['infantry', 'ranger', 'heavy', 'scout', 'support'],
    capture: ['scout', 'infantry', 'support', 'ranger', 'heavy'],
    defend: ['infantry', 'support', 'ranger', 'heavy', 'scout'],
    raid: ['scout', 'ranger', 'infantry', 'support', 'heavy'],
    brute: ['heavy', 'infantry', 'support', 'ranger', 'scout'],
    unknown: ['infantry', 'scout', 'ranger', 'heavy', 'support'],
  }[profile] ?? ['infantry', 'scout', 'ranger', 'heavy', 'support'];
  const ownCount = ctx.ownUnits.length;
  const desired = profile === 'defend' ? 5 : profile === 'brute' ? 7 : 5;
  if (ownCount >= desired + 2) return null;
  for (const type of orderByProfile) {
    const spec = unitsSpec[type];
    if (!spec) continue;
    const minCost = spec.cost - Math.max(0, ...ctx.cps.filter(cp => cp.owner === owner)
      .map(cp => config.balance?.controlPointTypes?.[cp.kind]?.deployDiscount ?? 0));
    if (ctx.supplies >= minCost) return type;
  }
  return null;
}

function buildDeployCandidates(ctx, profile) {
  const { geometry, state, owner, config } = ctx;
  const out = [];
  const deployW = PROFILE_DEPLOY[profile] ?? 0.7;
  if (ctx.actions.filter(action => action.type === 'deploy').length >= 1) return out;
  const type = chooseDeployType(ctx, profile);
  if (!type) return out;
  const spec = config.units?.[type];
  if (!spec) return out;
  const occupied = occupiedProjected(ctx);
  const origins = [];
  const ownHq = state.hqs[owner];
  if (ownHq && ownHq.alive && config.balance?.deployFromHq !== false) origins.push({ id: ownHq.id ?? owner, idx: ownHq.idx });
  for (const cp of state.cps) {
    if (cp.owner !== owner) continue;
    const cpSpec = config.balance?.controlPointTypes?.[cp.kind];
    if (cpSpec?.canDeploy === false) continue;
    origins.push({ id: cp.id, idx: cp.idx });
  }
  let order = 0;
  for (const origin of origins) {
    if (origin.idx < 0) continue;
    const discount = Math.min(spec.cost, config.balance?.controlPointTypes?.[state.cps.find(cp => cp.id === origin.id)?.kind]?.deployDiscount ?? 0);
    const cost = spec.cost - discount;
    if (cost > ctx.supplies) continue;
    for (const toIdx of geometry.plainNeighborIdx[origin.idx]) {
      if (occupied.has(toIdx)) continue;
      const to = geometry.pos(toIdx);
      let score = 40 * deployW;
      // 位于目标方向更靠前/据点附近加分
      for (const hq of ctx.enemyHqs) {
        const d = hexDistance(to, { q: hq.q, r: hq.r });
        score += Math.max(0, 14 - d) * 1.4 * (PROFILE_HQ_PRIORITY[profile] ?? 0.7);
      }
      for (const cp of ctx.cps) {
        if (cp.owner === owner || cp.idx < 0) continue;
        const d = hexDistance(to, { q: cp.q, r: cp.r });
        score += Math.max(0, 10 - d) * 2.2 * (PROFILE_CP_PRIORITY[profile] ?? 0.7);
      }
      if (profile === 'defend' || profile === 'brute') {
        if (ctx.ownHqDist) {
          const d = ctx.ownHqDist[toIdx];
          if (d >= 0) score += Math.max(0, 4 - d) * 6;
        }
      }
      score -= (spec.cost / 60) * 3;
      if (score > 8) {
        order++;
        out.push({
          action: {
            type: 'deploy',
            payload: { unitType: type, fromId: origin.id, q: to.q, r: to.r },
          },
          score,
          tie: candidateTieKey(ctx, toIdx, order),
          apply() {
            ctx.supplies -= cost;
            ctx.claimed.add(toIdx);
            ctx.positions.set(`deploy:${ctx.actions.length}`, toIdx);
          },
        });
      }
    }
  }
  return out;
}

/**
 * 为一个敌方座位按策略画像生成整轮计划。
 * @returns Array<action>（<= actionsPerTurn）
 */
export function generateEnemyPlan(geometry, state, owner, profile, config, rng) {
  const ctx = buildEnemyContext(geometry, state, owner, config);
  const ap = state.actionLimit ?? config?.balance?.actionsPerTurn ?? 5;
  for (let step = 0; step < ap; step++) {
    const candidates = [
      ...buildAttackCandidates(ctx, profile),
      ...buildHealCandidates(ctx, profile),
      ...buildDeployCandidates(ctx, profile),
      ...buildMoveCandidates(ctx, profile, 0, rng),
    ];
    let best = null;
    for (const candidate of candidates) {
      if (profile === 'unknown') candidate.score *= 0.65 + rng() * 0.7;
      if (betterCandidate(candidate, best)) best = candidate;
    }
    if (!best || best.score <= 2) break;
    best.apply();
    ctx.actions.push(best.action);
    // 投影后重新计算占用：deploy 占位已通过 ctx.positions 记录
  }
  return ctx.actions;
}

export const __opponentInternals = { enemyVisibleSet, cpValueOf, PROFILE_HQ_PRIORITY, PROFILE_CP_PRIORITY };
