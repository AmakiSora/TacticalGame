// algorithms/lib/sonar/evaluate.mjs
//
// 战略评估：把一个情景世界（己方 + 该情景下假设的敌军）换算成「我方 − 对手」的裁决分差，
// 并叠加对未来的潜力项。所有权重都从 game.config.balance.adjudicationWeights 读取——评估的
// 单位就是终局裁决分，而不是手工拍脑袋的启发分：
// - 当前分项：对敌总部伤害 × enemyHqDamage、己方总部血量 × ownHqHp、据点分（流量按
//   「当前归属保持到终局」外推）、兵力 × armyValue（按兵种效用重估）、击杀 × killValue；
// - 攻城潜力：己方战斗单位离敌总部「几轮能走到」越近、剩余轮数越多，未来能砸下的总部伤害
//   期望越高（按攻防权重不对称计价，对手同理取负）；
// - 威胁价值：敌军单位的未来输出期望（打我总部按 6:1 攻防权重，打我单位按兵力权重），
//   击杀/逼退它们直接减少我方未来的失分；我方单位的威胁价值对称计入；
// - 暴露惩罚：下一轮能被敌军打到的己方单位按期望伤害 × 兵力权重扣分（每个敌军一轮只能开火
//   一次，按「集火最优目标 + 按权重分摊」估计，远程单位能边打边撤故打折）；
// - 未花补给按折扣算成潜在兵力（补给本身权重为 0，但能变成兵；单位会阵亡、补给不会）。
// 终局：独胜 +WIN，他人独胜 −WIN，平局 0。
//
// 性能：这是搜索最热的路径（每候选每情景一次），用单遍累加 + 复用暂存区，不分配临时对象。

import { cellIndex, cellDist, aimCells } from './board.mjs';

export const WIN = 1e6;

const AIM = new Int16Array(8);
const SCRATCH_HIT_U = new Int32Array(256);
const SCRATCH_HIT_W = new Float64Array(256);

/** 期望伤害（不含方差）：max(minimumDamage, atk − def)。 */
export function expectedDamage(cfg, atk, def) {
  return Math.max(cfg.balance.minimumDamage, atk - def);
}

function siegeDistance(field, cell, range) {
  if (!field) return 99;
  const d = field[cell];
  if (d < 0) return 99;
  return Math.max(0, d - range);
}

/**
 * 兵种效用：裁决分只按造价算兵力，无法表达「弓手比两个侦察兵有用」「第二个重装用处不大」。
 * 按战斗有效性给每种兵一个相对造价的效用系数，并对同兵种边际递减（第 k 个乘 decay^k）。
 */
export function unitUtility(ctx, w, p) {
  const { params } = ctx;
  const byType = new Map();
  for (const u of w.units) {
    if (!u.alive || u.owner !== p) continue;
    const list = byType.get(u.type);
    if (list) list.push(u); else byType.set(u.type, [u]);
  }
  let sum = 0;
  for (const [type, list] of byType) {
    if (list.length > 1) list.sort((a, b) => b.hp / b.maxHp - a.hp / a.maxHp);
    const factor = params.utilityFactor[type] ?? 1;
    const decay = params.utilityDecay[type] ?? 0.85;
    let weight = factor;
    for (const u of list) {
      sum += u.cost * (u.hp / u.maxHp) * weight;
      weight *= decay;
    }
  }
  return sum;
}

/** 一次攻击在裁决分上的即时价值：打单位按兵力/击杀权重，打总部按 enemyHqDamage。 */
export function attackValue(ctx, attacker, targets, hqDefense) {
  const weights = ctx.cfg.balance.weights;
  let value = 0;
  for (const target of targets) {
    const dmg = expectedDamage(ctx.cfg, attacker.atk, target.def);
    if (target.kind === 'headquarters') {
      value += Math.min(dmg, target.entity.hp) * weights.enemyHqDamage;
      if (dmg >= target.entity.hp) value += WIN * 0.5;
    } else {
      const e = target.entity;
      value += Math.min(dmg, e.hp) * (e.cost / e.maxHp) * weights.armyValue;
      if (dmg >= e.hp) value += e.cost * weights.killValue + e.cost * weights.armyValue * 0.5;
    }
  }
  void hqDefense;
  return value;
}

/** 敌军单位 e 对我方的未来威胁值（击杀它的额外收益，按距离衰减）。不依赖缓存索引。 */
export function threatValueOf(ctx, w, me, e) {
  const weights = ctx.cfg.balance.weights;
  const ei = cellIndex(e.q, e.r);
  let value = 0;
  const myHq = w.hqs[me];
  if (myHq?.alive) {
    const d = ctx.fieldsByOwner[me - 1]?.[ei] ?? 99;
    value += expectedDamage(ctx.cfg, e.atk, myHq.def) * (weights.enemyHqDamage + weights.ownHqHp) * Math.exp(-Math.max(0, d - e.range) / 3);
  }
  const reach = e.move + e.range;
  for (const u of w.units) {
    if (!u.alive || u.owner !== me) continue;
    if (cellDist(ei, cellIndex(u.q, u.r)) > reach) continue;
    value += expectedDamage(ctx.cfg, e.atk, u.def) * (u.cost / u.maxHp) * weights.armyValue * 0.5;
  }
  return value;
}

/** 与 threatValueOf 同口径，但使用 evaluateWorld 预先刷新的 _i 索引（热路径）。 */
function threatValueFast(ctx, w, me, e, ei, mine) {
  const weights = ctx.cfg.balance.weights;
  let value = 0;
  const myHq = w.hqs[me];
  if (myHq?.alive) {
    const d = ctx.fieldsByOwner[me - 1]?.[ei] ?? 99;
    value += expectedDamage(ctx.cfg, e.atk, myHq.def) * (weights.enemyHqDamage + weights.ownHqHp) * Math.exp(-Math.max(0, d - e.range) / 3);
  }
  const reach = e.move + e.range;
  for (let k = 0; k < mine.length; k += 1) {
    const u = mine[k];
    if (cellDist(ei, u._i) > reach) continue;
    value += expectedDamage(ctx.cfg, e.atk, u.def) * (u.cost / u.maxHp) * weights.armyValue * 0.5;
  }
  return value;
}

/**
 * 评估世界（从玩家 me 的视角）。midRound=true 表示处于轮中（未做轮末结算）。
 */
export function evaluateWorld(ctx, w, me, midRound = false) {
  if (w.over) {
    if (w.winner === me) return WIN;
    if (w.winner === null || w.winner === undefined) return 0;
    return -WIN;
  }
  const { cfg, params } = ctx;
  const weights = cfg.balance.weights;
  const flowRatio = weights.controlPointFlowRatio;
  const maxTurns = cfg.balance.maxTurns ?? 20;
  const remaining = Math.max(1, maxTurns - w.round + 1);
  const players = w.status.length;
  const units = w.units;

  // ---- 单遍：单位索引、兵力、效用、各玩家据点数
  const hqHp = new Float64Array(players);
  const owned = new Int32Array(players);
  const utility = new Float64Array(players);
  const byType = new Map();
  const mine = [];
  const foes = [];
  for (let p = 0; p < players; p += 1) {
    const hq = w.hqs[p];
    hqHp[p] = hq?.alive ? hq.hp : 0;
  }
  for (const c of w.cps) if (c.owner >= 0) owned[c.owner] += 1;
  for (const u of units) {
    if (!u.alive) continue;
    u._i = cellIndex(u.q, u.r);
    const key = u.owner * 8 + (cfg.typeIndex[u.type] ?? 0);
    let list = byType.get(key);
    if (!list) { list = []; byType.set(key, list); }
    list.push(u);
    if (u.owner === me) mine.push(u); else foes.push(u);
  }
  for (const [key, list] of byType) {
    const p = key >> 3;
    const type = list[0].type;
    if (list.length > 1) list.sort((a, b) => b.hp / b.maxHp - a.hp / a.maxHp);
    let weight = params.utilityFactor[type] ?? 1;
    const decay = params.utilityDecay[type] ?? 0.85;
    for (const u of list) {
      utility[p] += u.cost * (u.hp / u.maxHp) * weight;
      weight *= decay;
    }
  }

  // ---- 争议据点：敌方能占点的单位够得着、而本方没有单位站在上面 → 这一轮末很可能易手，
  // 「当前归属保持到终局」的投影要打折；反之我方能去争的敌方据点也按同样口径折。
  const cpKeep = new Float64Array(w.cps.length);
  if (params.contestedCpDiscount < 1) {
    for (let k = 0; k < w.cps.length; k += 1) {
      const c = w.cps[k];
      let keep = 1;
      if (c.owner >= 0) {
        let defended = false;
        let contested = false;
        for (const u of units) {
          if (!u.alive) continue;
          const d = cellDist(c.i, u._i);
          if (u.owner === c.owner) { if (d === 0 && u.canCapture) defended = true; continue; }
          if (u.canCapture && d <= u.move * 2 + 1 && w.status[u.owner] === 'active') contested = true;
        }
        if (contested && !defended) keep = params.contestedCpDiscount;
      }
      cpKeep[k] = keep;
    }
  } else {
    cpKeep.fill(1);
  }
  const effectiveOwned = new Float64Array(players);
  for (let k = 0; k < w.cps.length; k += 1) if (w.cps[k].owner >= 0) effectiveOwned[w.cps[k].owner] += cpKeep[k];

  // ---- 外推到终局的分差（当前归属保持不变；争议据点按折扣）
  const controlScore = p => {
    const holdRounds = Math.max(1, w.holdRounds[p] + remaining);
    const controlHold = (w.hold[p] + remaining * effectiveOwned[p]) / holdRounds;
    return weights.controlPoint * (flowRatio * controlHold + (1 - flowRatio) * effectiveOwned[p]);
  };
  const totalOf = p => w.hqDamage[p] * weights.enemyHqDamage + hqHp[p] * weights.ownHqHp + controlScore(p)
    + utility[p] * weights.armyValue + w.supplies[p] * weights.supplies + w.killValue[p] * weights.killValue;
  const myTotal = totalOf(me);
  let best = -Infinity;
  for (let p = 0; p < players; p += 1) {
    if (p === me || w.status[p] !== 'active') continue;
    const t = totalOf(p);
    if (t > best) best = t;
  }
  let value = myTotal - (best === -Infinity ? 0 : best);

  // ---- 攻城潜力（按「几轮能走到」衰减，机动性高的单位更可能兑现）
  const horizon = Math.min(remaining, 8) / 8;
  const siegeOf = (u, field) => {
    const nearest = siegeDistance(field, u._i, u.range);
    if (nearest >= 99) return 0;
    const dmg = expectedDamage(cfg, u.atk, cfg.hqSpec.defense);
    return dmg * Math.exp(-(nearest / Math.max(1, u.move)) / 2.2) * horizon;
  };
  const fieldsByOwner = ctx.fieldsByOwner;
  for (const u of mine) {
    if (!(u.atk > 0)) continue;
    for (let k = 0; k < fieldsByOwner.length; k += 1) {
      if (k + 1 === me || w.status[k + 1] !== 'active' || !fieldsByOwner[k]) continue;
      value += siegeOf(u, fieldsByOwner[k]) * weights.enemyHqDamage * params.siegePotential;
    }
  }
  const myHqField = fieldsByOwner[me - 1];
  if (myHqField) {
    for (const e of foes) {
      if (!(e.atk > 0)) continue;
      value -= siegeOf(e, myHqField) * (weights.enemyHqDamage + weights.ownHqHp) * params.siegePotential;
    }
  }

  // ---- 威胁价值（敌军的未来输出取负；我方的取正）
  let enemyThreat = 0;
  for (const e of foes) enemyThreat += threatValueFast(ctx, w, me, e, e._i, mine) * (e.ghost ? 0.6 : 1);
  value -= enemyThreat * params.threatValueWeight;
  let myThreat = 0;
  for (const u of mine) {
    let bestThreat = 0;
    for (let o = 0; o < players; o += 1) {
      if (o === me || w.status[o] !== 'active') continue;
      const field = fieldsByOwner[o - 1];
      const hq = w.hqs[o];
      if (!field || !hq?.alive) continue;
      const d = field[u._i] ?? 99;
      let v = expectedDamage(cfg, u.atk, hq.def) * weights.enemyHqDamage * Math.exp(-Math.max(0, d - u.range) / (2 * Math.max(1, u.move)));
      const reach = u.move + u.range;
      for (const t of units) {
        if (!t.alive || t.owner !== o) continue;
        if (cellDist(u._i, t._i) > reach) continue;
        v += expectedDamage(cfg, u.atk, t.def) * (t.cost / t.maxHp) * weights.armyValue * 0.5;
      }
      if (v > bestThreat) bestThreat = v;
    }
    myThreat += bestThreat;
  }
  value += myThreat * params.threatValueWeight;

  // ---- 暴露惩罚：每个敌军一轮只能开火一次，按「集火最优目标 + 按权重分摊」分摊到可达的己方单位
  const incoming = new Float64Array(mine.length);
  for (const e of foes) {
    let totalWeight = 0;
    let count = 0;
    for (let k = 0; k < mine.length && k < 256; k += 1) {
      const u = mine[k];
      if (cellDist(e._i, u._i) > e.move + e.range) continue;
      const dmg = expectedDamage(cfg, e.atk, u.def);
      const weight = (u.cost / u.maxHp) * (1 + 2 * (1 - u.hp / u.maxHp)) * (dmg / Math.max(1, e.atk));
      SCRATCH_HIT_U[count] = k;
      SCRATCH_HIT_W[count] = dmg * weight;
      totalWeight += weight;
      count += 1;
    }
    if (totalWeight <= 0 || count === 0) continue;
    let bestIdx = 0;
    for (let k = 1; k < count; k += 1) if (SCRATCH_HIT_W[k] > SCRATCH_HIT_W[bestIdx]) bestIdx = k;
    for (let k = 0; k < count; k += 1) {
      const u = mine[SCRATCH_HIT_U[k]];
      const kite = u.range > e.range ? 0.55 : u.range >= 2 ? 0.75 : 1;
      const focus = k === bestIdx ? params.focusShare : 0;
      incoming[SCRATCH_HIT_U[k]] += (focus + (1 - params.focusShare) * SCRATCH_HIT_W[k] / totalWeight) * params.exposureReach * kite;
    }
  }
  let exposure = 0;
  for (let k = 0; k < mine.length; k += 1) {
    const u = mine[k];
    const inc = incoming[k];
    exposure += Math.min(inc, u.hp) * (u.cost / u.maxHp) * weights.armyValue;
    if (inc >= u.hp) exposure += u.cost * (weights.killValue + weights.armyValue * 0.5);
  }
  value -= exposure * params.exposureWeight;

  // 未花补给的潜在兵力（打折）。
  value += w.supplies[me] * weights.armyValue * params.supplyValue;

  // 轮中：还没开火的单位若有可打目标，保留一部分攻击价值（引导剪枝）。
  if (midRound) {
    let potential = 0;
    const attackLimit = cfg.balance.attacksPerUnit;
    for (const u of mine) {
      if (!(u.atk > 0) || u.attacks >= attackLimit) continue;
      const spec = cfg.specs[u.type];
      let bestShot = 0;
      for (const target of foes) {
        const count = aimCells(u.q, u.r, spec.attackShape, 'attackShape', target.q, target.r, u.range, AIM);
        if (count < 0) continue;
        let v = 0;
        for (let k = 0; k < count; k += 1) {
          for (const t of foes) {
            if (t._i !== AIM[k]) continue;
            v += attackValue(ctx, u, [{ kind: 'unit', entity: t, def: t.def }], cfg.hqSpec.defense);
            break;
          }
        }
        if (v > bestShot) bestShot = v;
      }
      for (const hq of w.hqs) {
        if (!hq.alive || hq.owner === me) continue;
        const count = aimCells(u.q, u.r, spec.attackShape, 'attackShape', hq.q, hq.r, u.range, AIM);
        if (count < 0) continue;
        const v = attackValue(ctx, u, [{ kind: 'headquarters', entity: hq, def: hq.def }], cfg.hqSpec.defense);
        if (v > bestShot) bestShot = v;
      }
      potential += bestShot;
    }
    value += potential * params.midRoundAttackPotential;
  }
  return value;
}
