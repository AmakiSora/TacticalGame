// 雾格：按行动点展开束搜索，再用多个敌方情景重排整轮计划。
import { __internals as rules } from './horizon.mjs';
import { modelFor, profiles, scenarioModel, forecast, path, dist, cellKey } from '../lib/fog-lattice/index.mjs';
import { deployOrigins, effectiveDeployCost } from '../lib/game-utils.mjs';

const cache = new Map();
const sight = { scout: 4, ranger: 3, infantry: 2, heavy: 1, support: 2 };
const defaults = { siege: 1, combat: 1, control: 1, guard: 1, deploy: 1, width: 7 };

// 只按与座位相关的距离打破平局。单位顺序提供镜像方向锚点，不依赖随机生成的 ID。
function prepare(m, policy) {
  const { me, board, st0, hqCell } = m;
  m.policy = policy;
  m.profiles = profiles(m);
  m.home = hqCell[me];
  m.targets = m.seats.map((_, i) => i).filter(i => i !== me);
  m.origins = deployOrigins(m.game, m.owner);
  m.cp = new Map(m.cps.map((p, i) => [p.cell, { ...p, owner: st0.cpOwner[i] }]));
  m.risk = new Float64Array(board.N);
  m.blind = new Float64Array(board.N);
  m.tie = new Float64Array(board.N);
  m.values = new Map();
  const anchors = [m.home, ...m.unitsOfSeat[me].map(i => st0.units[i].cell), ...m.targets.map(s => hqCell[s])];
  for (let c = 0; c < board.N; c++) {
    let scale = 0.0001;
    for (const a of anchors.slice(0, 6)) {
      m.tie[c] += scale * dist(m, c, a);
      scale /= 32;
    }
  }
  for (const enemy of st0.units) {
    if (enemy.seat === me) continue;
    const profile = m.profiles[enemy.seat];
    const pressure = enemy.atk * (1 + profile.weights[0]) / (1 + 0.2 * profile.otherFront);
    for (let c = 0; c < board.N; c++) {
      const d = dist(m, enemy.cell, c);
      if (d <= enemy.rng) m.risk[c] += pressure;
      else if (d <= enemy.rng + enemy.mv) m.risk[c] += pressure * 0.32;
    }
  }
  for (const ghost of m.ghosts) {
    for (const { c, probability } of ghost.options) {
      m.blind[c] += probability;
      for (let t = 0; t < board.N; t++) {
        if (dist(m, t, c) <= ghost.spec.attackRange) m.risk[t] += probability * ghost.spec.attack;
      }
    }
  }
  m.urgent = m.risk[m.home] >= st0.hqHp[me] * 0.55;
}

function canHit(m, u, from, c) {
  if (dist(m, from, c) > u.rng || c === from) return false;
  if (!m.specs[u.type].attackShape) return true;
  return !!rules.coverCells(m, from, u.type, 'attackShape', c, u.rng);
}

// 位置势能按起终点之差入账，避免同一单位在据点之间来回刷分。
function position(m, i, c) {
  const id = i * m.board.N + c;
  if (m.values.has(id)) return m.values.get(id);
  const u = m.st0.units[i];
  const policy = m.policy;
  let assault = -Infinity;
  for (const s of m.targets) {
    const target = m.hqCell[s];
    const range = dist(m, c, target);
    const d = Math.min(path(m, c, target), range + 6);
    const priority = (m.profiles[s].leader ? 3 : 0) + 9 * (1 - m.st0.hqHp[s] / m.hqMax[s]);
    const ready = canHit(m, u, c, target) ? u.atk * 1.45 : 0;
    const gain = priority + ready - d * (5 + u.atk * 0.18) - range * 1.5;
    assault = Math.max(assault, gain);
  }
  let control = 0;
  if (u.cap) {
    for (const cp of m.cps) {
      const owner = m.cp.get(cp.cell).owner;
      if (owner === m.me) continue;
      const d = path(m, c, cp.cell);
      control = Math.max(control, 23 - d * 6 + (d === 0 ? 48 + cp.income * 2
        + (cp.canDeploy ? 17 : 0) + (owner >= 0 ? 20 : 0) : 0));
    }
  }
  const radius = m.game.config.fog?.vision?.[u.type] ?? sight[u.type];
  let info = 0;
  for (let t = 0; t < m.board.N; t++) {
    if (!m.visible[t] && dist(m, c, t) <= radius) info += 0.19 + m.blind[t] * 7;
  }
  let support = 0;
  for (const other of m.st0.units) {
    if (other === u) continue;
    if (other.seat === m.me && dist(m, c, other.cell) <= 2) support += 1.2;
    if (other.seat !== m.me && canHit(m, u, c, other.cell)) {
      const defend = dist(m, other.cell, m.home) <= other.rng + 1;
      support += defend ? 22 * policy.guard : 4;
    }
  }
  const exposure = Math.min(m.risk[c], u.hp + 20) * (u.hp < 38 ? 0.54 : 0.24);
  const value = assault * policy.siege + control * policy.control + info + support - exposure;
  m.values.set(id, value);
  return value;
}

function actions(m, node, deadline) {
  const { board, st0, me, policy } = m;
  const pos = st0.units.map(u => u.cell);
  const hp = st0.units.map(u => u.hp);
  const hq = st0.hqHp.slice();
  const attacks = new Map();
  const reserved = new Set(m.hqCell);
  const fired = new Set();
  let budget = st0.sup[me];
  let recruits = 0;
  let capture = m.unitsOfSeat[me].some(i => st0.units[i].cap);
  for (const a of node.plan) {
    if (a.k === 'move') pos[a.u] = a.c;
    if (a.k === 'deploy') {
      budget -= a.cost;
      reserved.add(a.c);
      recruits++;
      if (m.specs[a.ut].canCapture) capture = true;
    }
    if (a.k !== 'attack' && a.k !== 'heal') continue;
    const u = st0.units[a.u];
    const heal = a.k === 'heal';
    const range = heal ? m.specs[u.type].healRange ?? u.rng : u.rng;
    if (!heal) attacks.set(a.u, (attacks.get(a.u) ?? 0) + 1);
    for (const c of rules.coverCells(m, pos[a.u], u.type, a.k + 'Shape', a.c, range) ?? []) {
      const j = pos.indexOf(c);
      if (heal) {
        if (j >= 0 && st0.units[j].seat === me) hp[j] = Math.min(st0.units[j].maxHp, hp[j] + u.heal);
        continue;
      }
      fired.add(c);
      const s = m.hqCell.indexOf(c);
      if (s >= 0 && s !== me) hq[s] -= Math.max(m.minDmg, u.atk - m.hqDef[s]);
      if (j >= 0 && st0.units[j].seat !== me) hp[j] -= Math.max(m.minDmg, u.atk - st0.units[j].def);
    }
  }
  for (const c of pos) reserved.add(c);
  const candidates = [];
  const offer = (action, score) => {
    if (score > 0) candidates.push({ action, score: score + m.tie[action.c] });
  };
  for (const i of m.unitsOfSeat[me]) {
    if (performance.now() >= deadline) break;
    const u = st0.units[i];
    const from = pos[i];
    const armed = (attacks.get(i) ?? 0) < m.attackLimit;
    if (armed) {
      for (const { click, cover } of rules.aimsFrom(m, from, u.type, 'attackShape', u.rng)) {
        let score = 0;
        for (const c of cover) {
          const s = m.hqCell.indexOf(c);
          if (s >= 0 && s !== me && hq[s] > 0) {
            const hit = Math.max(m.minDmg, u.atk - m.hqDef[s]);
            score += policy.siege * (hit * m.W.dmg + 36) + (hit >= hq[s] ? 1600 : 0);
          }
          const j = m.planTimeAt[c];
          const enemy = st0.units[j];
          if (enemy && enemy.seat !== me && hp[j] > 0) {
            const hit = Math.max(m.minDmg, u.atk - enemy.def);
            const danger = canHit(m, enemy, c, m.home);
            const guard = danger ? policy.guard * (m.urgent ? 4 : 1.6) : 1;
            score += (Math.min(hit, hp[j]) * 1.7 + (hit >= hp[j] ? 52 : 0) + enemy.atk * 0.3)
              * (u.lock ? 1.14 : 1) * guard * policy.combat;
          }
          if (!fired.has(c)) score += m.blind[c] * u.atk * 1.55;
        }
        offer({ k: 'attack', u: i, c: click }, score);
      }
    }
    if (u.type === 'support') {
      for (const { click, cover } of rules.aimsFrom(m, from, u.type, 'healShape', m.specs.support.healRange ?? u.rng)) {
        let gain = 0;
        for (const j of m.unitsOfSeat[me]) {
          if (cover.includes(pos[j])) gain += Math.min(st0.units[j].maxHp - hp[j], u.heal);
        }
        offer({ k: 'heal', u: i, c: click }, 1.55 * gain);
      }
    }
    const start = position(m, i, from);
    for (let c = 0; c < board.N; c++) {
      if (reserved.has(c) || path(m, from, c) > u.mv) continue;
      const risk = m.blind[c] * 75 + (m.failed.has(c) ? 55 : 0);
      let gain = position(m, i, c) - start - risk;
      if (armed && node.plan.length + 1 < m.A && m.targets.some(s => canHit(m, u, c, m.hqCell[s]))) gain += 32;
      offer({ k: 'move', u: i, c }, gain);
    }
  }
  for (const origin of m.origins) {
    const cell = board.index.get(cellKey(origin));
    for (const ut of m.types) {
      const cost = effectiveDeployCost(m.game, ut, origin);
      if (cost > budget) continue;
      const spec = m.specs[ut];
      for (let d = 0; d < 6; d++) {
        const c = board.nbr[cell * 6 + d];
        if (c < 0 || reserved.has(c) || !board.passable[c]) continue;
        const near = Math.min(...m.targets.map(s => dist(m, c, m.hqCell[s])));
        const cp = m.cp.get(c);
        let value = spec.attack * 0.85 + spec.attackRange * 6 + spec.moveRange * 3 - cost * 0.16;
        if (spec.canCapture && !capture) value += 26;
        if (spec.canCapture && cp && cp.owner !== me) value += 80;
        if (near <= spec.attackRange) value += 35;
        if (m.urgent && dist(m, c, m.home) <= 2) value += spec.attackRange * 12;
        value += 13 - near * 2.2 + m.W.army * cost * 0.25 - recruits * 6;
        offer({ k: 'deploy', ut, from: origin.id, c, cost }, value * policy.deploy - m.blind[c] * 60);
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const result = [];
  const counts = new Map();
  for (const candidate of candidates) {
    const a = candidate.action;
    const group = a.k + (a.u ?? a.ut);
    const n = counts.get(group) ?? 0;
    if (n >= 2 || !rules.isLegalNext(m, me, node.plan, a)) continue;
    counts.set(group, n + 1);
    result.push(candidate);
    if (result.length >= 9) break;
  }
  // 空拍可将到达或盲射错开一拍，连续空拍直接提交。
  if (result.length && node.plan.at(-1)?.k !== 'wait' && node.plan.length + 1 < m.A) {
    result.push({ action: { k: 'wait' }, score: -1 });
  }
  return result;
}

function evaluate(m, state) {
  const { me, st0, W, policy } = m;
  if (!state.active[me]) return state.active.some(Boolean) ? -10000 : -100;
  if (state.over) return 10000;
  let value = state.hqDmg[me] * (W.dmg + 1) * policy.siege;
  value -= (st0.hqHp[me] - state.hqHp[me]) * (m.P === 2 ? W.dmg + W.hp : 3) * policy.guard;
  value += state.kills[me] * (W.kill + 0.65);
  for (const s of m.targets) {
    if (!state.active[s]) value += 850;
    else if (m.P > 2 && m.profiles[s].leader) value -= state.hqDmg[s] * 1.2;
  }
  for (let i = 0; i < state.units.length; i++) {
    const u = state.units[i];
    const before = st0.units[i];
    const delta = (u.alive ? u.hp : 0) - (before?.hp ?? 0);
    const price = W.army * u.cost / u.maxHp;
    if (u.seat === me) {
      value += delta * (price + (before ? 1 : 0.15));
      if (u.alive && before) value += 0.35 * (position(m, i, u.cell) - position(m, i, before.cell));
    } else value -= delta * (price + 1) * policy.combat / (m.P === 2 ? 1 : 1.5);
  }
  for (let i = 0; i < m.cps.length; i++) {
    const cp = m.cps[i];
    const change = Number(state.cpOwner[i] === me) - Number(st0.cpOwner[i] === me);
    value += change * (W.cp * (1 - W.flow + W.flow / m.round) + Math.min(5, m.remaining) * cp.income * 1.8
      + (cp.canDeploy && m.remaining ? 24 : 0)) * policy.control;
  }
  return value;
}

function search(m, prefix, deadline, stats) {
  let beam = [{ plan: prefix, score: 0 }];
  let best = prefix;
  for (let step = prefix.length; step < m.A; step++) {
    const next = [];
    for (const node of beam) {
      if (performance.now() >= deadline) return best;
      const options = actions(m, node, deadline);
      if (!options.length) next.push(node);
      for (const { action, score } of options) {
        stats.nodes++;
        next.push({ plan: [...node.plan, action], score: node.score + score * (1 - 0.035 * step) });
      }
    }
    next.sort((a, b) => b.score - a.score);
    beam = next.slice(0, m.policy.width);
    best = beam[0].plan;
    if (best.length <= step) break;
  }
  const scenarios = [];
  for (let kind = 0; kind < 4 && performance.now() < deadline; kind++) {
    const world = scenarioModel(m, kind === 3 ? 0 : kind);
    const queues = m.seats.map((_, s) => s === m.me ? [] : forecast(world, s, kind, deadline));
    const weight = m.targets.reduce((sum, s) => sum + m.profiles[s].weights[kind], 0) / m.targets.length;
    scenarios.push({ world, queues, weight });
  }
  let high = -Infinity;
  for (const node of beam) {
    let expected = 0;
    let worst = Infinity;
    for (const { world, queues, weight } of scenarios) {
      if (performance.now() >= deadline) return best;
      queues[m.me] = node.plan;
      const value = evaluate(world, rules.simulate(world, queues));
      stats.simulations++;
      expected += value * weight;
      worst = Math.min(worst, value);
    }
    const score = node.score * 0.42 + expected * 0.74 + worst * 0.26;
    if (score > high) { high = score; best = node.plan; }
  }
  return best;
}

// 缓存只在玩家观察与实际队列前缀都匹配时命中。跨轮仅用已确认的移动估计碰撞。
export function decideWithPolicy(game, ctx, overrides = {}) {
  const deadline = performance.now() + 48;
  const owner = ctx?.owner;
  const plan = game?.plan;
  if (!owner || game?.config?.mode !== 'fog' || game.phase !== 'active' || !plan
    || game.players?.[owner]?.status !== 'active' || plan.committed?.includes(owner)
    || !Array.isArray(game.fog?.visibleCells) || !Array.isArray(game.fog.lastSeen)) return null;
  const queue = plan.myQueue ?? plan.queues?.[owner] ?? [];
  if (queue.length >= game.config.balance.actionsPerTurn || !game.cells?.length) return null;
  const stats = ctx.diagnostics ?? {};
  Object.assign(stats, { nodes: 0, simulations: 0, hit: false, truncated: false });
  const key = JSON.stringify([game.id, owner, overrides]);
  const round = game.turn.roundNumber;
  const fingerprint = JSON.stringify([round, game.units, game.headquarters, game.controlPoints, game.resources,
    game.fog.visibleCells, game.fog.lastSeen, game.fog.revealed, game.map?.terrainCells, game.cells,
    game.config.balance, game.config.units, game.config.fog, game.turn.turnOrder, game.adjudication?.scores]);
  let entry = cache.get(key);
  if (!entry || entry.fingerprint !== fingerprint) {
    const failed = new Set();
    const m = modelFor(game, owner);
    if (m.me === undefined || m.P < 2 || m.hqCell[m.me] < 0) return null;
    if (entry?.round === round - 1) {
      for (const [id, dest] of entry.confirmed) {
        const unit = game.units.find(u => u.id === id);
        if (unit && cellKey(unit) !== dest && m.board.index.has(dest)) failed.add(m.board.index.get(dest));
      }
    }
    m.failed = failed;
    prepare(m, { ...defaults, ...overrides });
    entry = { m, fingerprint, round, confirmed: new Map(), actions: [] };
    if (cache.size >= 32) cache.delete(cache.keys().next().value);
    cache.set(key, entry);
  }
  const { m } = entry;
  const prefix = rules.parseQueue(m, queue);
  entry.confirmed.clear();
  for (const a of queue) if (a.type === 'move') entry.confirmed.set(a.unitId, cellKey(a));
  const same = prefix.every((a, i) => {
    const b = entry.actions[i];
    return b && a.k === b.k && a.c === b.c && a.u === b.u && a.ut === b.ut && a.from === b.from;
  });
  if (same && entry.actions.length > prefix.length) stats.hit = true;
  else entry.actions = search(m, prefix, deadline, stats);
  stats.truncated = performance.now() >= deadline;
  const action = entry.actions[prefix.length];
  if (!action || !rules.isLegalNext(m, m.me, prefix, action)) return null;
  return rules.toAction(m, action);
}

export default {
  name: 'fog-lattice',
  description: '迷雾+同时：残影概率扩散、整轮束搜索与多情景攻防推演',
  async decide(game, _utils, ctx) {
    return decideWithPolicy(game, ctx);
  },
};
