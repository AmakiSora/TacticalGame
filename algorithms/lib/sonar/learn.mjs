// algorithms/lib/sonar/learn.mjs
//
// 对手风格在线学习：每轮规划时记录「若对手是 attack / capture / defend，这一轮它会对我们做什么」
// 的预测（伤害我方单位量、对我总部伤害、占据点数、向我总部逼近量），下一轮用**实际观察到**的
// 公开/可见结果做似然更新，再归一化并保留地板权重（不把任何风格排除，防过度自信）。
// 观察全部来自玩家视角：己方单位血量差、公开总部血量、公开据点归属、残影位置。

import { cellIndex, cellDist } from './board.mjs';
import { POLICY_NAMES, WEIGHT_FLOOR, opponentModel } from './memory.mjs';

/** 从一轮结算后的世界提取对手行为（相对轮初世界）。 */
export function behaviorOf(ctx, w, initial, me) {
  const myHq = w.hqs[me];
  const myHqCell = myHq ? cellIndex(myHq.q, myHq.r) : -1;
  let damageToMe = 0;
  for (const u of initial.units) {
    if (u.owner !== me) continue;
    const now = w.units.find(x => x.id === u.id);
    damageToMe += Math.max(0, u.hp - (now ? now.hp : 0));
  }
  const hqDamage = Math.max(0, (initial.hqs[me]?.hp ?? 0) - (myHq?.hp ?? 0));
  let captures = 0;
  for (const c of initial.cps) {
    const now = w.cps.find(x => x.id === c.id);
    if (now && now.owner !== me && now.owner !== c.owner && now.owner >= 0) captures += 1;
  }
  let approach = 0;
  if (myHqCell >= 0) {
    for (const e of initial.units) {
      if (e.owner === me || e.ghost) continue;
      const now = w.units.find(x => x.id === e.id);
      if (!now || !now.alive) continue;
      approach += cellDist(cellIndex(e.q, e.r), myHqCell) - cellDist(cellIndex(now.q, now.r), myHqCell);
    }
  }
  return { damageToMe, hqDamage, captures, approach };
}

/** 把各情景的行为按风格名聚合成每个对手的风格预测（存进记忆，供下一轮更新）。 */
export function recordPredictions(ctx, memory, scenarios, behaviors) {
  for (let o = 1; o < ctx.players.length; o += 1) {
    const id = ctx.players[o];
    const model = opponentModel(memory, id);
    const perPolicy = {};
    for (let s = 0; s < scenarios.length; s += 1) {
      const name = scenarios[s].styles[o - 1] ?? 'attack';
      const b = behaviors[s];
      if (!b) continue;
      (perPolicy[name] ??= { damageToMe: 0, hqDamage: 0, captures: 0, approach: 0, weight: 0 });
      perPolicy[name].damageToMe += b.damageToMe * scenarios[s].weight;
      perPolicy[name].hqDamage += b.hqDamage * scenarios[s].weight;
      perPolicy[name].captures += b.captures * scenarios[s].weight;
      perPolicy[name].approach += b.approach * scenarios[s].weight;
      perPolicy[name].weight += scenarios[s].weight;
    }
    model.prediction = perPolicy;
  }
}

/** 用本轮实际观察更新对手风格权重。 */
export function updateOpponentModels(ctx, game, memory, observation) {
  for (let o = 1; o < ctx.players.length; o += 1) {
    const id = ctx.players[o];
    const model = opponentModel(memory, id);
    const perPolicy = model.prediction;
    if (!perPolicy) continue;
    const w = model.weights;
    const likelihoods = {};
    let best = 0;
    for (const name of POLICY_NAMES) {
      const pred = perPolicy[name];
      if (!pred || pred.weight <= 0) continue;
      const scale = pred.weight;
      const d1 = Math.abs(observation.damageToMe - pred.damageToMe / scale);
      const d2 = Math.abs(observation.hqDamage - pred.hqDamage / scale);
      const d3 = Math.abs(observation.captures - pred.captures / scale);
      const d4 = Math.abs(observation.approach - pred.approach / scale);
      // 各项尺度按「多大的偏差才算证据」定：伤害 30、总部 40、据点 1 个、逼近 6 格。
      const likelihood = Math.exp(-d1 / 30) * Math.exp(-d2 / 40) * Math.exp(-d3 / 1.0) * Math.exp(-d4 / 6);
      likelihoods[name] = likelihood;
      if (likelihood > best) best = likelihood;
    }
    // 只用相对似然更新（整体缩放不改变证据），地板只防归零，不会把所有风格重置成均匀。
    for (const name of POLICY_NAMES) {
      if (!(name in likelihoods) || best <= 0) continue;
      w[name] = Math.max(WEIGHT_FLOOR, w[name] * (likelihoods[name] / best));
    }
    normalize(w);
    model.rounds += 1;
  }
}

function normalize(w) {
  let total = 0;
  for (const name of POLICY_NAMES) total += w[name];
  for (const name of POLICY_NAMES) w[name] = Math.max(WEIGHT_FLOOR, w[name] / total);
  let again = 0;
  for (const name of POLICY_NAMES) again += w[name];
  for (const name of POLICY_NAMES) w[name] /= again;
}

/** 由记忆快照与当前视角构造本轮观察（对手整体行为；按对手再拆分时用残影归属）。 */
export function observeRound(ctx, game, memory) {
  const myHq = game.headquarters?.[ctx.owner];
  const myHqCell = myHq && Number.isFinite(myHq.q) ? cellIndex(myHq.q, myHq.r) : -1;
  let damageToMe = 0;
  const now = new Map((game.units ?? []).filter(u => u?.owner === ctx.owner && u.alive !== false).map(u => [u.id, u]));
  for (const [id, prev] of memory.myUnits ?? new Map()) {
    const cur = now.get(id);
    damageToMe += Math.max(0, prev.hp - (cur ? cur.hp : 0));
  }
  const hqDamage = Math.max(0, (memory.myHqHp ?? myHq?.hp ?? 0) - (myHq?.hp ?? 0));
  let captures = 0;
  for (const point of game.controlPoints ?? []) {
    const prev = memory.cpOwners?.[point.id];
    if (point.owner && point.owner !== ctx.owner && point.owner !== prev) captures += 1;
  }
  let approach = 0;
  const visibleNow = new Map((game.units ?? []).filter(u => u?.owner !== ctx.owner && u.alive !== false).map(u => [u.id, u]));
  const sightings = (Array.isArray(game.fog?.lastSeen) ? game.fog.lastSeen : []).slice();
  sightings.sort((a, b) => ctx.compareCells(cellIndex(a.q, a.r), cellIndex(b.q, b.r)) || (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0));
  for (const sighting of sightings) {
    if (!sighting || sighting.owner === ctx.owner || (sighting.hp ?? 1) <= 0) continue;
    const cur = visibleNow.get(sighting.unitId) ?? sighting;
    const prev = memory.tracks?.get(sighting.unitId);
    if (!prev || myHqCell < 0) continue;
    approach += cellDist(prev.cell, myHqCell) - cellDist(cellIndex(cur.q, cur.r), myHqCell);
  }
  return { damageToMe, hqDamage, captures, approach };
}
