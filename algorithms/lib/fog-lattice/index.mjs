// 复用 horizon 的格子索引、队列校验和同步结算；本模块只构造玩家可知的局面。
// algorithms/lib/fog-lattice/index.mjs
// fog-lattice（雾格算法）专用模型：只把玩家投影整理成局面模型与公开残影信念。
import { __internals as rules } from '../../builtin/horizon.mjs';
import { hexDistance } from '../game-utils.mjs';

export const cellKey = p => p.q + ',' + p.r;
export const dist = (m, a, b) => hexDistance(m.game.cells[a], m.game.cells[b]);
export const path = (m, a, b) => m.board.dist[a * m.board.N + b];

export function modelFor(game, owner) {
  const visible = new Set(game.fog.visibleCells);
  const units = game.units.filter(u => u.alive && (u.owner === owner || game.fog.revealed || visible.has(cellKey(u))));
  const players = {};
  for (const [id, player] of Object.entries(game.players)) players[id] = { status: player.status };
  const m = rules.buildModel({
    players, units, cells: game.cells, map: game.map, config: game.config,
    turn: game.turn, resources: game.resources, headquarters: game.headquarters,
    controlPoints: game.controlPoints,
  }, owner);
  m.visible = game.cells.map(c => game.fog.revealed || visible.has(cellKey(c)));
  m.totals = m.seats.map(id => game.adjudication?.scores?.[id]?.total ?? 0);
  m.ghosts = beliefs(m, game.fog);
  return m;
}

// 观测质量随时间衰减；每条残影都保留「已死亡或离开局部区域」的概率。
export function beliefs(m, fog) {
  if (fog.revealed) return [];
  const ghosts = [];
  for (const sighting of fog.lastSeen ?? []) {
    const age = m.round - sighting.seenRound;
    const seat = m.seatIndex.get(sighting.owner);
    const from = m.board.index.get(cellKey(sighting));
    const spec = m.specs[sighting.type];
    if (seat === undefined || seat === m.me || from === undefined || !spec || age < 0 || age > 1
      || sighting.hp <= 0 || m.unitIndexById.has(sighting.unitId)) continue;
    const options = [];
    const home = m.hqCell[m.me];
    for (let c = 0; c < m.board.N; c++) {
      if (m.visible[c] || m.hqCell.includes(c) || m.planTimeAt[c] >= 0 || path(m, from, c) > spec.moveRange) continue;
      const progress = dist(m, from, home) - dist(m, c, home);
      options.push({ c, weight: 1 + Math.max(0, progress) });
    }
    if (!options.length) continue;
    const still = options.find(o => o.c === from);
    if (still) still.weight = Math.max(3, options.length * 1.6);
    const sum = options.reduce((n, o) => n + o.weight, 0);
    const mass = 0.86 * 0.72 ** age;
    for (const o of options) o.probability = mass * o.weight / sum;
    ghosts.push({ seat, from, spec, sighting, mass, options });
  }
  return ghosts;
}

// 只存边际概率和公开目标；对手可同时倾向突袭、争点或防守，保留未知策略权重。
export function profiles(m) {
  const home = m.hqCell[m.me];
  const top = Math.max(...m.totals);
  return m.seats.map((_, seat) => {
    const troops = m.unitsOfSeat[seat].map(i => m.st0.units[i]);
    const raid = troops.filter(u => dist(m, u.cell, home) <= u.rng + u.mv).length;
    const guard = troops.filter(u => dist(m, u.cell, m.hqCell[seat]) <= 3).length;
    const control = m.st0.cpOwner.filter(s => s === seat).length;
    const otherFront = troops.filter(u => m.hqCell.some((c, i) => i !== seat && i !== m.me
      && dist(m, u.cell, c) < dist(m, u.cell, home))).length;
    const weights = [1 + 2 * raid, 1 + control, 1 + guard, 1];
    const total = weights.reduce((a, b) => a + b, 0);
    return { weights: weights.map(w => w / total), raid, otherFront, leader: m.totals[seat] === top };
  });
}

// 分层情景：一组仅采用当前可见兵力，另两组取残影众数和朝我方前压的分支。
// 追加假设棋子时保持已知单位下标稳定，避免把推测回写到真实候选生成阶段。
export function scenarioModel(m, kind) {
  if (!kind || !m.ghosts.length) return m;
  const units = [...m.st0.units];
  const planTimeAt = m.planTimeAt.slice();
  const unitsOfSeat = m.unitsOfSeat.map(list => [...list]);
  for (const { seat, spec, sighting, options } of m.ghosts) {
    let best = -Infinity;
    let cell = -1;
    for (const { c, probability } of options) {
      if (planTimeAt[c] >= 0) continue;
      const score = probability - (kind === 2 ? 0.4 * dist(m, c, m.hqCell[m.me]) : 0);
      if (score > best) { cell = c; best = score; }
    }
    if (cell < 0) continue;
    planTimeAt[cell] = units.length;
    unitsOfSeat[seat].push(units.length);
    units.push({
      id: sighting.unitId, seat, type: sighting.type, ti: m.typeIdx.get(sighting.type), cell,
      hp: sighting.hp, maxHp: spec.hp, atk: spec.attack, def: spec.defense, mv: spec.moveRange,
      rng: spec.attackRange, cap: spec.canCapture, cost: spec.cost, heal: spec.healPower ?? 0,
      lock: !!spec.attackLock, alive: true,
    });
  }
  return { ...m, unitsOfSeat, planTimeAt, st0: { ...m.st0, units } };
}

// 对手各自选择目标。每个行动点优先兑现可用火力，否则向总部、据点或截击位置推进。
export function forecast(m, seat, style, deadline) {
  const plans = [];
  const positions = m.st0.units.map(u => u.cell);
  const spent = new Set();
  const taken = new Set([...positions, ...m.hqCell]);
  const goals = Array.from(m.hqCell).filter(c => c !== m.hqCell[seat]);
  if (style === 1) goals.unshift(...m.cps.filter((_, i) => m.st0.cpOwner[i] !== seat).map(cp => cp.cell));
  if (style === 2) goals.push(...m.st0.units.filter(u => u.seat !== seat).map(u => u.cell));
  const force = m.unitsOfSeat[seat];
  const ownHq = m.hqCell[seat];
  for (let step = 0; step < m.A && performance.now() < deadline; step++) {
    let score = 0;
    let best;
    for (const i of force) {
      const u = m.st0.units[i];
      if (spent.has(i)) continue;
      const from = positions[i];
      for (const { click, cover } of rules.aimsFrom(m, from, u.type, 'attackShape', u.rng)) {
        let value = 0;
        for (const c of cover) {
          if (c !== ownHq && m.hqCell.includes(c)) value += 100 + u.atk;
          const enemy = m.st0.units[m.planTimeAt[c]];
          if (enemy && enemy.seat !== seat) value += u.atk + (enemy.hp <= u.atk ? 40 : 0);
        }
        if (value > score) { score = value; best = { k: 'attack', u: i, c: click }; }
      }
      if (score >= 10) continue;
      let nearest = Infinity;
      let target;
      for (const goal of goals) {
        const cost = path(m, from, goal) - (style === 1 && u.cap && !m.hqCell.includes(goal) ? 5 : 0);
        if (cost < nearest) { nearest = cost; target = goal; }
      }
      if (target === undefined || from === target) continue;
      for (let c = 0; c < m.board.N; c++) {
        if (taken.has(c) || path(m, from, c) > u.mv) continue;
        const gain = path(m, from, target) - path(m, c, target) + u.atk / 100;
        if (gain > score) { score = gain; best = { k: 'move', u: i, c }; }
      }
    }
    if (!best) break;
    if (best.k === 'attack') spent.add(best.u);
    else {
      taken.delete(positions[best.u]);
      positions[best.u] = best.c;
      taken.add(best.c);
    }
    plans.push(best);
  }
  return plans;
}
