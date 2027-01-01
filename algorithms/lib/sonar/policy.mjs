// algorithms/lib/sonar/policy.mjs
//
// 通用启发式动作生成器：给定一个情景世界 w 与玩家 p，按风格权重（attack / capture / defend）
// 生成全部结构性合法的下一步候选，并用「裁决分」口径做快速预打分。三处复用：
// - 对手情景预测：每个情景按其风格取最高分动作作为对手该步的行动；
// - 己方贪心兜底计划（搜索前的保底方案，也是束搜索的起点之一）；
// - 己方候选短名单：按预打分取前 L 个交给情景模拟精评。
//
// 合法性镜像 src/engine/planning.ts 的计划期校验（地形寻路不看单位 / 形状与射程按投影站位 /
// attacksPerUnit / 部署起点与补给 / 爆破只对重装与障碍），因此候选都能被服务器接受；
// 占用、撞格等结算期判定留给 sim.mjs。

import { CELLS, cellIndex, cellDist, qOf, rOf, reachable, canReach, aimCells, T_PLAIN, T_BLOCKER } from './board.mjs';
import { attackValue, expectedDamage, threatValueOf } from './evaluate.mjs';
import { deployOriginsFor } from './belief.mjs';

const AIM = new Int16Array(8);
const REACH_BUF = [];

/** 计划投影：己方已排动作对后续动作起点 / 地形 / 预算的影响。 */
export function createProjection(w, p) {
  return {
    p,
    pos: new Map(w.units.filter(u => u.alive && u.owner === p).map(u => [u.id, cellIndex(u.q, u.r)])),
    attacked: new Map(),
    healed: new Set(),
    moved: new Set(),
    spend: 0,
    deploys: 0,
    terrain: null,
    length: 0,
  };
}

export function cloneProjection(proj) {
  return {
    p: proj.p,
    pos: new Map(proj.pos),
    attacked: new Map(proj.attacked),
    healed: new Set(proj.healed),
    moved: new Set(proj.moved),
    spend: proj.spend,
    deploys: proj.deploys,
    terrain: proj.terrain ? new Map(proj.terrain) : null,
    length: proj.length,
  };
}

/** 把一个（已确认合法的）候选写进投影。 */
export function applyToProjection(ctx, w, proj, cand) {
  const byId = w.units.find(u => u.id === cand.unitId);
  if (cand.type === 'move') {
    proj.pos.set(cand.unitId, cellIndex(cand.q, cand.r));
    proj.moved.add(cand.unitId);
  } else if (cand.type === 'attack') {
    proj.attacked.set(cand.unitId, (proj.attacked.get(cand.unitId) ?? 0) + 1);
  } else if (cand.type === 'heal') {
    proj.healed.add(cand.unitId);
  } else if (cand.type === 'deploy') {
    const spec = ctx.cfg.specs[cand.unitType];
    const origin = deployOriginsFor(ctx.game, ctx.cfg, ctx.players[proj.p]).find(o => o.id === cand.originId);
    proj.spend += spec.cost - Math.min(spec.cost, origin?.deployDiscount ?? 0);
    proj.deploys += 1;
  } else if (cand.type === 'demolish') {
    if (!proj.terrain) proj.terrain = new Map();
    proj.terrain.set(cellIndex(cand.q, cand.r), T_PLAIN);
  }
  proj.length += 1;
  void byId;
}

/** 计划期合法性（镜像 planning.ts）；proj.length 已含当前队列前缀。 */
export function isLegal(ctx, w, proj, cand) {
  const { cfg, board } = ctx;
  const p = proj.p;
  const owner = ctx.players[p];
  if (proj.length >= cfg.balance.actionsPerTurn) return false;
  const unit = cand.unitId ? w.units.find(u => u.id === cand.unitId && u.alive && u.owner === p) : null;
  if (cand.unitId && (!unit || (p === 0 && (unit.deployed || unit.ghost)))) return false;
  switch (cand.type) {
    case 'wait':
      return true;
    case 'move': {
      if (!unit) return false;
      const from = proj.pos.get(unit.id);
      const to = cellIndex(cand.q, cand.r);
      if (from === to) return false;
      if (!board.isPlain(to, proj.terrain)) return false;
      return canReach(board, from, to, unit.move, proj.terrain);
    }
    case 'attack': {
      if (!unit || !(unit.range > 0)) return false;
      if (!board.inBounds(cellIndex(cand.q, cand.r))) return false;
      if ((proj.attacked.get(unit.id) ?? 0) >= cfg.balance.attacksPerUnit) return false;
      const from = proj.pos.get(unit.id);
      const spec = cfg.specs[unit.type];
      return aimCells(qOf(from), rOf(from), spec.attackShape, 'attackShape', cand.q, cand.r, unit.range, AIM) >= 0;
    }
    case 'heal': {
      if (!unit || unit.type !== 'support' || proj.healed.has(unit.id)) return false;
      if (!board.inBounds(cellIndex(cand.q, cand.r))) return false;
      const from = proj.pos.get(unit.id);
      const spec = cfg.specs[unit.type];
      return aimCells(qOf(from), rOf(from), spec.healShape, 'healShape', cand.q, cand.r, spec.healRange, AIM) >= 0;
    }
    case 'demolish': {
      if (!unit || unit.type !== 'heavy') return false;
      const from = proj.pos.get(unit.id);
      const to = cellIndex(cand.q, cand.r);
      if (cellDist(from, to) > 1) return false;
      return board.terrainAt(to, proj.terrain) === T_BLOCKER;
    }
    case 'deploy': {
      const spec = cfg.specs[cand.unitType];
      if (!spec) return false;
      const origins = deployOriginsFor(ctx.game, ctx.cfg, owner);
      const origin = origins.find(o => o.id === cand.originId);
      if (!origin) return false;
      const to = cellIndex(cand.q, cand.r);
      if (cellDist(cellIndex(origin.q, origin.r), to) !== 1) return false;
      if (!board.isPlain(to, proj.terrain)) return false;
      const cost = spec.cost - Math.min(spec.cost, origin.deployDiscount ?? 0);
      return cost <= w.supplies[p] - proj.spend;
    }
    default:
      return false;
  }
}

/**
 * 玩家 p 能看见的敌人单位与敌方总部（在情景世界 w 中）。
 * 迷雾对双方对称：对手也只能看见自己视野内的单位（单位/总部/据点按视野半径，这里只按
 * 六角距离近似、不跑视线），总部位置/血量公开。预测对手行动时只给它这些目标。
 */
export function foesOf(ctx, w, p) {
  const units = [];
  const hqs = w.hqs.filter(h => h.alive && h.owner !== p && w.status[h.owner] === 'active');
  const sources = [];
  for (const u of w.units) {
    if (!u.alive || u.owner !== p) continue;
    const spec = ctx.cfg.specs[u.type];
    sources.push([u.q, u.r, spec?.vision ?? 0]);
  }
  const hq = w.hqs[p];
  if (hq?.alive) sources.push([hq.q, hq.r, 1]);
  for (const c of w.cps) if (c.owner === p) sources.push([c.q, c.r, 1]);
  for (const u of w.units) {
    if (!u.alive || u.owner === p || w.status[u.owner] !== 'active') continue;
    let seen = false;
    for (const [sq, sr, vision] of sources) {
      if (vision <= 0) continue;
      if (cellDist(cellIndex(sq, sr), cellIndex(u.q, u.r)) <= vision) { seen = true; break; }
    }
    if (seen) units.push(u);
  }
  return { units, hqs };
}

/** 玩家 p 的全部敌人（不看视野；用于评估与威胁图）。 */
export function allFoesOf(w, p) {
  const units = w.units.filter(u => u.alive && u.owner !== p && w.status[u.owner] === 'active');
  const hqs = w.hqs.filter(h => h.alive && h.owner !== p && w.status[h.owner] === 'active');
  return { units, hqs };
}

/** 从某格用某单位能覆盖到的敌方目标（单位 + 总部）。 */
export function targetsInCells(ctx, w, p, cells, count) {
  const targets = [];
  for (let k = 0; k < count; k += 1) {
    const cell = cells[k];
    const unit = w.units.find(u => u.alive && u.owner !== p && cellIndex(u.q, u.r) === cell && w.status[u.owner] === 'active');
    if (unit) { targets.push({ kind: 'unit', entity: unit, def: unit.def }); continue; }
    const hq = w.hqs.find(h => h.alive && cellIndex(h.q, h.r) === cell && h.owner !== p && w.status[h.owner] === 'active');
    if (hq) targets.push({ kind: 'headquarters', entity: hq, def: hq.def });
  }
  return targets;
}

/**
 * 玩家 p 视角的逐格威胁：下一轮（对方先移动再攻击）能打到该格的期望伤害。
 */
export function threatMapFor(ctx, w, p) {
  // 一个敌军一轮只能开一次火：威胁取「最坏单次打击」+ 0.35 × 其余可达敌军的伤害，
  // 而不是把所有够得着的敌军伤害都加在同一格上（那会把任何接触都估成灾难）。
  const maxMap = new Float32Array(CELLS);
  const sumMap = new Float32Array(CELLS);
  const { units } = allFoesOf(w, p);
  for (const e of units) {
    const eq = e.q;
    const er = e.r;
    const reach = e.move + e.range;
    const dmg = expectedDamage(ctx.cfg, e.atk, 5);
    for (let dq = -reach; dq <= reach; dq += 1) {
      const minDr = Math.max(-reach, -dq - reach);
      const maxDr = Math.min(reach, -dq + reach);
      for (let dr = minDr; dr <= maxDr; dr += 1) {
        const q = eq + dq;
        const r = er + dr;
        if (Math.abs(q) > 15 || Math.abs(r) > 15) continue;
        const i = cellIndex(q, r);
        if (ctx.board.terrain[i] !== T_PLAIN) continue;
        sumMap[i] += dmg;
        if (dmg > maxMap[i]) maxMap[i] = dmg;
      }
    }
  }
  const map = new Float32Array(CELLS);
  for (let i = 0; i < CELLS; i += 1) map[i] = maxMap[i] + 0.35 * (sumMap[i] - maxMap[i]);
  return map;
}

/** 据点价值（裁决分）：据点分外推 + 收入折算兵力。 */
export function cpCaptureValue(ctx, w, p, cp) {
  const weights = ctx.cfg.balance.weights;
  const maxTurns = ctx.cfg.balance.maxTurns ?? 20;
  const remaining = Math.max(1, maxTurns - w.round + 1);
  const flow = weights.controlPointFlowRatio;
  const holdRounds = Math.max(1, w.holdRounds[p] + remaining);
  const controlHold = (w.hold[p] + remaining) / holdRounds;
  const scorePart = weights.controlPoint * (flow * controlHold + (1 - flow));
  const incomePart = cp.income * remaining * weights.armyValue * ctx.params.incomeArmyRate;
  return (scorePart + incomePart) * ctx.params.captureBase;
}

function fragility(ctx, unit) {
  const weights = ctx.cfg.balance.weights;
  return (unit.cost / unit.maxHp) * weights.armyValue + (weights.killValue * unit.cost) / unit.maxHp;
}

/** 引擎队列里的 PendingAction → decide 的 {type, payload} 形态（缓存键对账用）。 */
export function normalizePending(action) {
  return {
    type: action?.type,
    payload: {
      unitId: action?.unitId, attackerId: action?.attackerId, supportId: action?.supportId,
      unitType: action?.unitType, fromId: action?.fromId, q: action?.q, r: action?.r,
    },
  };
}

/** 候选转引擎动作格式。 */
export function toAction(cand) {
  switch (cand.type) {
    case 'attack':
      return { type: 'attack', payload: { attackerId: cand.unitId, q: cand.q, r: cand.r } };
    case 'heal':
      return { type: 'heal', payload: { supportId: cand.unitId, q: cand.q, r: cand.r } };
    case 'move':
      return { type: 'move', payload: { unitId: cand.unitId, q: cand.q, r: cand.r } };
    case 'deploy':
      return { type: 'deploy', payload: { unitType: cand.unitType, fromId: cand.originId, q: cand.q, r: cand.r } };
    case 'demolish':
      return { type: 'demolish', payload: { unitId: cand.unitId, q: cand.q, r: cand.r } };
    default:
      return { type: 'wait', payload: {} };
  }
}

/**
 * 生成玩家 p 的下一步候选（已按预打分降序、按座位坐标键 tie-break）。
 * style = { attack, capture, defend }；options.blindCells 给出盲射高概率格（仅己方）。
 */
export function generateCandidates(ctx, w, p, style, proj, options = {}) {
  const { cfg, params } = ctx;
  const weights = cfg.balance.weights;
  const balance = cfg.balance;
  const cands = [];
  const isMe = p === 0;
  const fast = options.fast === true;
  // 威胁图按全部敌军算（安全第一），可打击目标只算对手/自己看得见的。
  const threat = threatMapFor(ctx, w, p);
  const foes = isMe || options.omniscient ? allFoesOf(w, p) : foesOf(ctx, w, p);
  const myHq = w.hqs[p];
  const myHqCell = myHq?.alive ? cellIndex(myHq.q, myHq.r) : -1;
  const hqThreatened = myHqCell >= 0 && foes.units.some(e => cellDist(cellIndex(e.q, e.r), myHqCell) <= e.move + e.range + 2);
  const maxTurns = cfg.balance.maxTurns ?? 20;
  const remaining = Math.max(1, maxTurns - w.round + 1);
  // 本轮部署出来的单位与幽灵（推测单位）不能被我方排动作。
  const ownUnits = w.units.filter(u => u.alive && u.owner === p && !(p === 0 && (u.deployed || u.ghost)));

  // 目标集合：攻击风格朝最近敌军单位，否则朝敌总部；用六角距离近似（精确步数留给评估的距离场）。
  const approachTarget = cell => {
    let best = Infinity;
    for (const e of foes.units) best = Math.min(best, cellDist(cell, cellIndex(e.q, e.r)));
    for (const h of foes.hqs) best = Math.min(best, cellDist(cell, cellIndex(h.q, h.r)) + 2);
    return best;
  };
  const nearestFoeDist = cell => {
    let best = Infinity;
    for (const e of foes.units) best = Math.min(best, cellDist(cell, cellIndex(e.q, e.r)));
    return best;
  };
  const cpAt = cell => w.cps.find(c => c.i === cell);

  for (const u of ownUnits) {
    const spec = cfg.specs[u.type];
    const from = proj.pos.get(u.id) ?? cellIndex(u.q, u.r);
    const fromQ = qOf(from);
    const fromR = rOf(from);
    const frag = fragility(ctx, u);
    const canAttack = u.atk > 0 && (proj.attacked.get(u.id) ?? 0) < balance.attacksPerUnit;
    const hasAttacked = (proj.attacked.get(u.id) ?? 0) > 0;

    // ---- 攻击：所有可瞄准的敌方单位 / 总部格
    if (canAttack) {
      const aimPoints = new Map();
      for (const e of foes.units) aimPoints.set(cellIndex(e.q, e.r), { q: e.q, r: e.r });
      for (const h of foes.hqs) aimPoints.set(cellIndex(h.q, h.r), { q: h.q, r: h.r });
      for (const [cell, pt] of aimPoints) {
        // 己方：当前可见的空格不能因模拟情景里的预测敌军而成为攻击目标；真实可见敌军 / 敌方总部不受限。
        if (isMe && options.realTargetCells && ctx.visible[cell] === 1 && !options.realTargetCells.has(cell)) continue;
        const count = aimCells(fromQ, fromR, spec.attackShape, 'attackShape', pt.q, pt.r, u.range, AIM);
        if (count < 0) continue;
        const targets = targetsInCells(ctx, w, p, AIM, count);
        if (targets.length === 0) continue;
        let value = attackValue(ctx, u, targets, cfg.hqSpec.defense);
        for (const t of targets) {
          if (t.kind === 'unit') value += threatValueOf(ctx, w, p, t.entity) * params.blindFireFactor;
        }
        const locked = spec.attackLock && targets.some(t => t.kind === 'unit' && t.entity.q === pt.q && t.entity.r === pt.r);
        const hitProb = locked ? 0.9 : 0.6;
        cands.push({ type: 'attack', unitId: u.id, q: pt.q, r: pt.r, score: value * hitProb, attackValue: value * hitProb });
      }
      // ---- 盲射（仅己方，且只对信念里高概率的格）
      if (isMe && options.blindCells) {
        for (const entry of options.blindCells) {
          if (aimPoints.has(entry.i)) continue;
          const count = aimCells(fromQ, fromR, spec.attackShape, 'attackShape', qOf(entry.i), rOf(entry.i), u.range, AIM);
          if (count < 0) continue;
          let value = 0;
          for (let k = 0; k < count; k += 1) value += (options.presenceValue?.[AIM[k]] ?? 0);
          if (value <= 0) continue;
          const dmg = expectedDamage(cfg, u.atk, 5);
          const unitValue = value * (dmg / 60) * weights.armyValue + value * weights.killValue * (dmg / 60);
          cands.push({ type: 'attack', unitId: u.id, q: qOf(entry.i), r: rOf(entry.i), score: unitValue * params.blindFireFactor, blind: true, attackValue: unitValue * params.blindFireFactor });
        }
      }
    }

    // ---- 移动
    if (!proj.moved.has(u.id) && u.move > 0) {
      const cells = reachable(ctx.board, from, u.move, proj.terrain, REACH_BUF);
      const fromApproach = approachTarget(from);
      const fromFoe = nearestFoeDist(from);
      // 残血单位：记下威胁最低的可达格，短名单阶段保证它入选（否则预打分会把撤退挤掉）。
      let safest = null;
      let safestThreat = Infinity;
      for (const to of cells) {
        const toQ = qOf(to);
        const toR = rOf(to);
        if (threat[to] < safestThreat) { safestThreat = threat[to]; safest = to; }
        // 同步占位：己方单位（按投影）站在那里且本步不动的格不进（结算必失败）。
        const occupied = ownUnits.some(o => o.id !== u.id && (proj.pos.get(o.id) ?? cellIndex(o.q, o.r)) === to);
        if (occupied) continue;
        let v = 0;
        const toApproach = approachTarget(to);
        if (style.attack > 0 && Number.isFinite(fromApproach)) {
          const dmg = expectedDamage(cfg, u.atk, cfg.hqSpec.defense);
          v += style.attack * params.advanceStep * weights.enemyHqDamage * dmg * (fromApproach - toApproach);
        }
        const cp = cpAt(to);
        if (cp && cp.owner !== p && u.canCapture) {
          v += cpCaptureValue(ctx, w, p, cp) * (0.35 + 0.65 * style.capture);
        }
        if (style.defend > 0 && hqThreatened) {
          const dFrom = cellDist(from, myHqCell);
          const dTo = cellDist(to, myHqCell);
          v += style.defend * params.advanceStep * weights.enemyHqDamage * expectedDamage(cfg, u.atk, cfg.hqSpec.defense) * 2 * (dFrom - dTo);
        }
        // 风筝：远程单位保持在射程上、不被贴脸
        if (u.range >= 2) {
          const d = nearestFoeDist(to);
          if (Number.isFinite(d)) {
            if (d >= u.range && d <= u.range + 1) v += params.kiteBonus * (0.3 + 0.7 * style.attack);
            const meleeReach = foes.units.some(e => cellDist(to, cellIndex(e.q, e.r)) <= e.range);
            if (meleeReach) v -= params.tooClosePenalty;
          }
        }
        // 攻击预置：走到能打到目标的位置
        if (canAttack) {
          let setup = 0;
          for (const e of [...foes.units, ...foes.hqs]) {
            const count = aimCells(toQ, toR, spec.attackShape, 'attackShape', e.q, e.r, u.range, AIM);
            if (count < 0) continue;
            const targets = targetsInCells(ctx, w, p, AIM, count);
            if (targets.length === 0) continue;
            setup = Math.max(setup, attackValue(ctx, u, targets, cfg.hqSpec.defense));
          }
          v += setup * 0.6 * (0.3 + 0.7 * style.attack);
        }
        // 支援站位
        if (u.type === 'support' && !proj.healed.has(u.id)) {
          for (const ally of ownUnits) {
            if (ally.id === u.id || ally.hp >= ally.maxHp) continue;
            const ap = proj.pos.get(ally.id) ?? cellIndex(ally.q, ally.r);
            const count = aimCells(toQ, toR, spec.healShape, 'healShape', qOf(ap), rOf(ap), spec.healRange, AIM);
            if (count < 0) continue;
            const missing = ally.maxHp - ally.hp;
            v += Math.min(missing, spec.healPower + balance.healVariance / 2) * (ally.cost / ally.maxHp) * weights.armyValue * 0.8;
          }
        }
        // 维修：残血单位朝己方维修点靠拢（对手快速模式跳过）
        if (!fast && u.hp <= u.maxHp * 0.6) {
          const repair = w.cps.filter(c => c.owner === p && c.repairAmount > 0);
          if (repair.length > 0) {
            const dFrom = Math.min(...repair.map(c => cellDist(from, c.i)));
            const dTo = Math.min(...repair.map(c => cellDist(to, c.i)));
            v += (dFrom - dTo) * weights.armyValue * u.cost * 0.02 + (dTo <= 1 && dFrom > 1 ? weights.armyValue * u.cost * 0.1 : 0);
          }
        }
        // 侦察：只对己方，按信念里当前看不见的格数计
        if (isMe && spec.vision > 0 && options.coverage) {
          v += options.coverage(to, spec.vision) * params.scoutVisionValue * (u.type === 'scout' ? 1 : 0.3);
        }
        // 孤军（对手快速模式跳过）
        const lonely = fast ? 0 : ownUnits.some(o => o.id !== u.id && cellDist(to, proj.pos.get(o.id) ?? cellIndex(o.q, o.r)) <= 2) ? 0 : 1;
        v -= lonely * params.isolationPenalty * (u.type === 'scout' ? 0.5 : 1);
        // 安全
        v -= threat[to] * frag * (1 + 0.5 * style.defend);
        cands.push({ type: 'move', unitId: u.id, q: toQ, r: toR, score: v, retreat: to === safest && u.hp < u.maxHp * 0.6 && threat[safest] < threat[from] * 0.6 });
      }
      // 原地不动不是动作；但「不走」的安全项用于对比（搜索里不排队自然就是不动）。
    }

    // ---- 治疗（支援单位）
    if (u.type === 'support' && !proj.healed.has(u.id) && spec.healPower > 0) {
      const aims = new Set();
      for (const ally of ownUnits) {
        if (ally.id === u.id || ally.hp >= ally.maxHp) continue;
        const ap = proj.pos.get(ally.id) ?? cellIndex(ally.q, ally.r);
        const count = aimCells(fromQ, fromR, spec.healShape, 'healShape', qOf(ap), rOf(ap), spec.healRange, AIM);
        if (count < 0) continue;
        for (let k = 0; k < count; k += 1) aims.add(AIM[k]);
      }
      // 单格形状：每个受伤友军一格；扇形：按方向去重（取覆盖格集合的规范代表 = 瞄准格本身）。
      const seen = new Set();
      for (const cell of aims) {
        if (!ctx.board.inBounds(cell)) continue;
        const tq = qOf(cell);
        const tr = rOf(cell);
        const count = aimCells(fromQ, fromR, spec.healShape, 'healShape', tq, tr, spec.healRange, AIM);
        if (count < 0) continue;
        const key = Array.from(AIM.subarray(0, count)).sort((a, b) => a - b).join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        let v = 0;
        for (let k = 0; k < count; k += 1) {
          const ally = ownUnits.find(o => o.id !== u.id && o.hp < o.maxHp && (proj.pos.get(o.id) ?? cellIndex(o.q, o.r)) === AIM[k]);
          if (!ally) continue;
          v += Math.min(ally.maxHp - ally.hp, spec.healPower + balance.healVariance / 2) * (ally.cost / ally.maxHp) * weights.armyValue;
        }
        if (v <= 0) continue;
        cands.push({ type: 'heal', unitId: u.id, q: tq, r: tr, score: v });
      }
    }

    // ---- 爆破（重装）：只在能明显缩短到目标的路时考虑
    if (u.type === 'heavy' && !hasAttacked) {
      for (let k = 0; k < 6; k += 1) {
        const dq = [1, 1, 0, -1, -1, 0][k];
        const dr = [0, -1, -1, 0, 1, 1][k];
        const tq = fromQ + dq;
        const tr = fromR + dr;
        const to = cellIndex(tq, tr);
        if (ctx.board.terrainAt(to, proj.terrain) !== T_BLOCKER) continue;
        // 拆掉后从相邻平原格到最近敌总部的步数 vs 现在的步数
        let via = Infinity;
        for (const field of ctx.fieldsByOwner) {
          if (!field) continue;
          let best = Infinity;
          for (let m = 0; m < 6; m += 1) {
            const nq = tq + [1, 1, 0, -1, -1, 0][m];
            const nr = tr + [0, -1, -1, 0, 1, 1][m];
            const ni = cellIndex(nq, nr);
            if (ctx.board.terrainAt(ni, proj.terrain) !== T_PLAIN) continue;
            if (field[ni] >= 0) best = Math.min(best, field[ni]);
          }
          if (best < Infinity) via = Math.min(via, best + 2);
        }
        const now = Math.min(...ctx.fieldsByOwner.map(f => f ? f[from] : 99));
        const shortcut = Number.isFinite(via) ? now - via : 0;
        if (shortcut <= 0) continue;
        const dmg = expectedDamage(cfg, u.atk, cfg.hqSpec.defense);
        cands.push({ type: 'demolish', unitId: u.id, q: tq, r: tr, score: shortcut * params.advanceStep * weights.enemyHqDamage * dmg * 0.8 });
      }
    }
  }

  // ---- 部署（采购计划：按编制缺口决定「下一个该买的兵」，买不起就存钱，不买凑数的弱兵）
  if (proj.length < balance.actionsPerTurn && proj.deploys < 2) {
    const counts = {};
    for (const u of ownUnits) counts[u.type] = (counts[u.type] ?? 0) + 1;
    const wounded = ownUnits.filter(u => u.hp < u.maxHp).length;
    const openCps = w.cps.filter(c => c.owner !== p).length;
    const origins = deployOriginsFor(ctx.game, ctx.cfg, ctx.players[p]);
    const budget = w.supplies[p] - proj.spend;
    const minCost = type => Math.min(...origins.map(o => cfg.specs[type].cost - Math.min(cfg.specs[type].cost, o.deployDiscount ?? 0)), cfg.specs[type].cost);
    // 想买的兵：步兵 ×2 → 游侠 → 侦察 → （伤员多）支援 → 重装（兵力够时）→ 步兵/游侠循环。
    const has = type => Boolean(cfg.specs[type]);
    // 地图经济自适应：据点多、仍中立、且单个据点收入相对基础收入很高时，先买「快而便宜、能占点」的兵
    // 去抢点（dual-lanes：6 据点 × 12 收入 vs 基础 10；fog-harbor 则只有 3 个据点，照常建军）。
    // 抢点模式只在「兵力真空」开局触发：开局没有任何单位、而中立据点的总分值很高
    // （dual-lanes：0 单位 + 90×6）。有开局部队的图（fog-harbor / trench-run / standoff）走建军路线。
    const neutralCps = w.cps.filter(c => c.owner < 0).length;
    const cpPrize = neutralCps * weights.controlPoint;
    const armyNow = ownUnits.reduce((s, u) => s + u.cost, 0) + proj.deploys * 0;
    const rushCps = ownUnits.length === 0 && neutralCps >= 3 && cpPrize >= 300 && (counts.scout ?? 0) < Math.min(3, neutralCps);
    let wanted = null;
    if (rushCps && has('scout') && (counts.scout ?? 0) < Math.min(3, neutralCps)) wanted = 'scout';
    else if ((counts.infantry ?? 0) < 2 && has('infantry')) wanted = 'infantry';
    else if ((counts.ranger ?? 0) < 1 && has('ranger')) wanted = 'ranger';
    else if ((counts.scout ?? 0) < 1 && has('scout')) wanted = 'scout';
    else if (wounded >= 3 && (counts.support ?? 0) < 1 && has('support')) wanted = 'support';
    else if ((counts.infantry ?? 0) < 3 && has('infantry')) wanted = 'infantry';
    else if ((counts.ranger ?? 0) < 2 && has('ranger')) wanted = 'ranger';
    else if (ownUnits.length >= 5 && (counts.heavy ?? 0) < 1 && remaining > 8 && has('heavy')) wanted = 'heavy';
    else if ((counts.infantry ?? 0) < 5 && has('infantry')) wanted = 'infantry';
    else wanted = has('ranger') ? 'ranger' : (has('infantry') ? 'infantry' : null);
    if (!cfg.specs[wanted]) wanted = cfg.types[0];
    // 买不起想要的兵就不部署（存钱），除非补给充裕到买完还剩 60 以上。
    const wantedCost = wanted ? minCost(wanted) : Infinity;
    // 买得起想要的兵才部署（否则存钱）；不限制可买兵种——搜索会在全部兵种里比较，
    // 想要的兵种通过 need 加成在预打分里占优。
    const allowDeploy = wanted !== null && budget >= wantedCost;
    for (const type of allowDeploy ? cfg.types : []) {
      const spec = cfg.specs[type];
      let need = 0;
      // 编制缺口（软需求）：能占点的便宜兵种优先，其次远程锁定，再按侦察/伤员需要补。
      const count = counts[type] ?? 0;
      if (type === 'infantry' && count < 2) need += 0.6;
      if (type === 'ranger' && count < 1 && ownUnits.length >= 2) need += 0.5;
      if (type === 'scout' && count < 1) need += 0.5;
      if (type === 'support' && wounded >= 2 && (counts.support ?? 0) < 1) need += 0.5;
      if (type === 'heavy' && count < 1 && ownUnits.length >= 4 && remaining > 8) need += 0.25;
      if (spec.canCapture && openCps > 0 && !isMe) need += 0.15;
      // 抢点图开局：侦察兵是唯一「便宜 + 快 + 能占点」的兵种，大幅加权让它进入短名单。
      if (type === wanted && wanted === 'scout' && rushCps) need += 1.2;
      for (const origin of origins) {
        const cost = spec.cost - Math.min(spec.cost, origin.deployDiscount ?? 0);
        if (cost > budget) continue;
        for (let k = 0; k < 6; k += 1) {
          const tq = origin.q + [1, 1, 0, -1, -1, 0][k];
          const tr = origin.r + [0, -1, -1, 0, 1, 1][k];
          const to = cellIndex(tq, tr);
          if (!ctx.board.isPlain(to, proj.terrain)) continue;
          if (ownUnits.some(o => (proj.pos.get(o.id) ?? cellIndex(o.q, o.r)) === to)) continue;
          if (w.hqs.some(h => h.alive && cellIndex(h.q, h.r) === to)) continue;
          const frag = fragility(ctx, { cost: spec.cost, maxHp: spec.hp });
          const utility = (params.utilityFactor[type] ?? 1) * Math.pow(params.utilityDecay[type] ?? 0.85, counts[type] ?? 0);
          let v = spec.cost * utility * weights.armyValue * 0.45 + need * params.deployCompositionBonus;
          v -= threat[to] * frag;
          // 靠近前线（最近敌总部）略有加分
          let front = 99;
          for (const field of ctx.fieldsByOwner) if (field && field[to] >= 0) front = Math.min(front, field[to]);
          v -= Math.max(0, front - 6) * 0.3;
          cands.push({ type: 'deploy', unitType: type, originId: origin.id, q: tq, r: tr, score: v });
        }
      }
    }
  }

  cands.push({ type: 'wait', score: 0 });
  // tie-break 用全体单位（含敌军）的规范编号，不能用 UUID 哈希（跨进程不可复现）。
  const order = ctx.unitOrderAll ?? ctx.unitOrder;
  sortCandidates(ctx, cands, order);
  return cands;
}

/** 按预打分降序；tie-break 用座位坐标键 + 己方单位规范编号，保证旋转等变与确定性。 */
export function sortCandidates(ctx, cands, unitOrder = null) {
  const { compareCells } = ctx;
  cands.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ta = TYPE_RANK[a.type] ?? 9;
    const tb = TYPE_RANK[b.type] ?? 9;
    if (ta !== tb) return ta - tb;
    const ua = unitOrder?.get(a.unitId) ?? (a.unitId ? stableHash(a.unitId) : -1);
    const ub = unitOrder?.get(b.unitId) ?? (b.unitId ? stableHash(b.unitId) : -1);
    if (ua !== ub) return ua - ub;
    if (a.q !== undefined && b.q !== undefined) {
      const c = compareCells(cellIndex(a.q, a.r), cellIndex(b.q, b.r));
      if (c !== 0) return c;
    }
    if (a.unitType !== b.unitType) return (a.unitType ?? '') < (b.unitType ?? '') ? -1 : 1;
    if (a.originId !== b.originId) return (a.originId ?? '') < (b.originId ?? '') ? -1 : 1;
    return 0;
  });
}

const TYPE_RANK = { attack: 0, heal: 1, deploy: 2, demolish: 3, move: 4, wait: 5 };

function stableHash(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return hash;
}
