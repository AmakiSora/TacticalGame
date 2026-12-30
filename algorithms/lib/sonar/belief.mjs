// algorithms/lib/sonar/belief.mjs
//
// 迷雾信念模型（Belief State）：只从玩家视角合法获得的信息出发，对每个敌方玩家的隐藏兵力做
// 概率化估计，并随时间衰减、随新观测更新。
//
// 信息源（全部是服务端投影给本人的数据，见 skill/fog.md「公开信息边界」）：
// - game.units：己方全部单位 + 当前视野内敌军（精确位置）；
// - fog.lastSeen：残影（上一轮结算期间最后一次确认看见的快照：位置/兵种/血量/轮号）；
// - fog.visibleCells：当前视野——可见格里没有的敌军一定不在那里（硬约束）；
// - 公开地图配置 spawnSlots：开局布阵是公开的，首轮敌军位置可由其总部位置反查；
// - 公开补给 resources[o]：结合公开收入（基础收入 + 公开据点收入）做消费 accounting，
//   推断「从未被看见过的隐藏单位」的数量与兵种（幽灵单位）；
// - 公开总部血量 / 据点归属。
//
// 不读取：事件序号差、wait 时序、对手队列、观战视角、服务端随机数状态；也不拿对手裁决总分
// 做代数反推兵力分项（那是旁路泄漏，违反信息公平）。
//
// 成本口径的兵力 accounting（每个敌方玩家 o）：
//   已支付成本 = 开局编制成本 + Σ 各轮消费（公开补给差 + 公开收入）
//   未见成本   = 已支付成本 − 存活已知 track 成本 − 已知阵亡成本
//   幽灵数量   = decompose(未见成本)，每轮与真实 track 互相抵消、自动增删（自校正）。
// 被跟踪单位超过 MAX_TRACK_AGE 轮未见 → 转为 lost 幽灵，从最后站位继续扩散。
//
// 输出：
// - tracks：已知敌军的粒子集 {cells, weights}，半径按「未被看见的轮数 × 移动力」扩散并带方向
//   先验（朝我总部 / 我单位 / 可占据点 / 其总部，权重取对手风格）；
// - ghosts：从未被看见的隐藏单位，粒子集从部署起点（或最后站位）扩散；
// - presence / presenceValue / threatNow / threatNext：逐格的存在概率、目标价值与威胁强度。

import { CELLS, cellIndex, cellDist, qOf, rOf, DIRS, T_PLAIN } from './board.mjs';
import { cpEffect } from './config.mjs';
import { opponentModel } from './memory.mjs';

export const MAX_TRACK_AGE = 4;
const MAX_PARTICLES = 24;
const MAX_GHOST_RADIUS = 4;
const DEPLOY_PRIOR = { infantry: 0.34, ranger: 0.26, heavy: 0.12, scout: 0.16, support: 0.12 };
const STAY_WEIGHT_CONTACT = 0.45;
const STAY_WEIGHT_OLD = 0.15;
const TRACK_ALIVE_DECAY = 0.8;

const BFS_VISIT = new Uint32Array(CELLS);
const BFS_DIST = new Int16Array(CELLS);
const BFS_QUEUE = new Int16Array(CELLS);
let bfsGeneration = 0;

/**
 * 以 from 为中心、只穿平原格的 BFS，半径 stepLimit；对每个到达格调用 visit(cell, steps)。
 * blocked(cell) → true 表示该格不能站（粒子扩散的硬约束，不影响穿过）。
 */
function bfs(board, from, stepLimit, blocked, visit) {
  bfsGeneration += 1;
  const gen = bfsGeneration;
  BFS_VISIT[from] = gen;
  let head = 0;
  let tail = 0;
  BFS_QUEUE[tail] = from;
  BFS_DIST[tail] = 0;
  tail += 1;
  const terrain = board.terrain;
  while (head < tail) {
    const cur = BFS_QUEUE[head];
    const d = BFS_DIST[head];
    head += 1;
    if (!blocked(cur)) visit(cur, d);
    if (d >= stepLimit) continue;
    const cq = qOf(cur);
    const cr = rOf(cur);
    for (let k = 0; k < 6; k += 1) {
      const dir = DIRS[k];
      const nq = cq + dir[0];
      const nr = cr + dir[1];
      if (Math.abs(nq) > 15 || Math.abs(nr) > 15) continue;
      const n = cellIndex(nq, nr);
      if (BFS_VISIT[n] === gen) continue;
      BFS_VISIT[n] = gen;
      if (terrain[n] !== T_PLAIN) continue;
      BFS_QUEUE[tail] = n;
      BFS_DIST[tail] = d + 1;
      tail += 1;
    }
  }
}

/** 由总部位置反查出生槽。 */
function slotForHq(game, hq) {
  for (const slot of game.config?.spawnSlots ?? []) {
    if (slot?.headquarters?.q === hq?.q && slot.headquarters?.r === hq?.r) return slot;
  }
  return null;
}

/** 部署起点：存活总部（deployFromHq !== false）+ 己方允许部署的据点。 */
export function deployOriginsFor(game, cfg, ownerId) {
  const origins = [];
  const hq = game.headquarters?.[ownerId];
  if (hq && hq.alive !== false && (hq.hp ?? 0) > 0 && cfg.balance.deployFromHq) origins.push({ id: hq.id, q: hq.q, r: hq.r, deployDiscount: 0, isHq: true });
  for (const point of game.controlPoints ?? []) {
    if (!point || point.owner !== ownerId || !Number.isFinite(point.q)) continue;
    const effect = cpEffect(cfg, point.kind);
    if (!effect.canDeploy) continue;
    origins.push({ id: point.id, q: point.q, r: point.r, deployDiscount: effect.deployDiscount, isHq: false });
  }
  return origins;
}

/** 把一笔补给拆成最可能的兵种组合（精确匹配优先；否则 ±1 容差内取先验最大者）。 */
export function decomposeSpend(cfg, origins, amount) {
  if (!(amount > 0)) return [];
  const options = [];
  for (const type of cfg.types) {
    const spec = cfg.specs[type];
    const costs = new Set([spec.cost]);
    for (const origin of origins) costs.add(spec.cost - Math.min(spec.cost, origin.deployDiscount ?? 0));
    for (const cost of costs) if (cost > 0) options.push({ type, cost, prior: DEPLOY_PRIOR[type] ?? 0.1 });
  }
  let best = null;
  const current = [];
  const dfs = (index, remaining, logPrior) => {
    if (current.length > 4) return;
    if (remaining >= -1 && remaining <= 1) {
      const score = logPrior - Math.abs(remaining) * 0.5 + current.length * 0.1;
      if (!best || score > best.score) best = { score, units: current.map(entry => entry.type) };
    }
    if (index >= options.length || current.length >= 4) return;
    // 同一选项可重复（多支同兵种）。
    for (let k = index; k < options.length; k += 1) {
      const option = options[k];
      if (option.cost > remaining + 1) continue;
      current.push(option);
      dfs(k, remaining - option.cost, logPrior + Math.log(option.prior));
      current.pop();
    }
  };
  dfs(0, amount, 0);
  return best ? best.units : [];
}

function cheapestType(cfg) {
  let best = cfg.types[0];
  for (const type of cfg.types) if (cfg.specs[type].cost < cfg.specs[best].cost) best = type;
  return best;
}

/** 翻盘补给估算：按公开总分（缺 adjudication 时按 0）。只用于补给 accounting 的容差。 */
function estimateComeback(game, id, cfg) {
  const config = cfg.balance.comebackSupply;
  if (!config) return 0;
  const scores = game.adjudication?.scores;
  if (!scores) return 0;
  const total = scores[id]?.total;
  if (!Number.isFinite(total)) return 0;
  let leader = -Infinity;
  for (const [other, score] of Object.entries(scores)) {
    if (other === id || game.players?.[other]?.status !== 'active') continue;
    const t = score?.total;
    if (Number.isFinite(t)) leader = Math.max(leader, t);
  }
  if (!Number.isFinite(leader) || leader <= 0) return 0;
  const gap = leader - total;
  return gap > 0 && gap * 100 >= leader * config.scoreGapPercent ? config.amountPerRound : 0;
}

function normalize(particles, compareCells, limit) {
  if (particles.length === 0) return particles;
  particles.sort((a, b) => (b.w - a.w) || compareCells(a.i, b.i));
  if (particles.length > limit) particles.length = limit;
  let sum = 0;
  for (const p of particles) sum += p.w;
  if (!(sum > 0)) return [{ i: particles[0].i, w: 1 }];
  for (const p of particles) p.w /= sum;
  return particles;
}

export function buildBelief(ctx, game) {
  const { board, cfg, playerIdx, visible, round, memory, compareCells } = ctx;
  const revealed = ctx.revealed;

  // ---- 硬约束：己方单位 / 任意总部所在格不可能有敌军
  const occupiedByUs = new Uint8Array(CELLS);
  for (const u of game.units ?? []) {
    if (u?.owner === ctx.owner && u.alive !== false) occupiedByUs[cellIndex(u.q, u.r)] = 1;
  }
  for (const hq of Object.values(game.headquarters ?? {})) {
    if (hq && hq.alive !== false && Number.isFinite(hq.q)) occupiedByUs[cellIndex(hq.q, hq.r)] = 1;
  }
  const enemyNowByCell = new Map();
  for (const u of game.units ?? []) {
    if (u?.owner !== ctx.owner && u.alive !== false) enemyNowByCell.set(cellIndex(u.q, u.r), u);
  }
  // 可见但没人的格：敌军一定不在（揭雾后所有格都可见，等价于全知）。
  const blocked = cell => board.terrain[cell] !== T_PLAIN || occupiedByUs[cell] === 1
    || (visible[cell] === 1 && !enemyNowByCell.has(cell));

  // ---- 1. 实 tracks：可见敌军 + 残影 + 记忆里更早的
  const tracks = new Map();
  const prevTracks = memory.tracks ?? new Map();
  const pushTrack = (unitId, ownerId, type, q, r, hp, maxHp, seenRound) => {
    const spec = cfg.specs[type];
    if (!spec || !Number.isFinite(q) || !Number.isFinite(r)) return null;
    const prev = prevTracks.get(unitId);
    const cell = cellIndex(q, r);
    const track = {
      key: unitId, ownerId, owner: playerIdx.get(ownerId) ?? -1, type,
      hp: Number.isFinite(hp) ? hp : spec.hp, maxHp: maxHp ?? spec.hp, cost: spec.cost,
      cell, seenRound, age: round - seenRound,
      dead: Number.isFinite(hp) && hp <= 0,
      ghost: false, initial: false, particles: null,
      dq: prev && prev.cell !== cell ? qOf(cell) - qOf(prev.cell) : (prev?.dq ?? 0),
      dr: prev && prev.cell !== cell ? rOf(cell) - rOf(prev.cell) : (prev?.dr ?? 0),
    };
    tracks.set(unitId, track);
    return track;
  };
  for (const u of game.units ?? []) {
    if (!u || u.owner === ctx.owner || u.alive === false) continue;
    pushTrack(u.id, u.owner, u.type, u.q, u.r, u.hp, u.maxHp, round);
  }
  const rawSightings = Array.isArray(game.fog?.lastSeen) ? game.fog.lastSeen : Object.values(game.fog?.lastSeen?.[ctx.owner] ?? {});
  for (const sighting of rawSightings) {
    if (!sighting || sighting.owner === ctx.owner) continue;
    if ((sighting.seenRound ?? 0) < round - 1) continue;
    if (tracks.has(sighting.unitId)) continue;
    pushTrack(sighting.unitId, sighting.owner, sighting.type, sighting.q, sighting.r, sighting.hp, sighting.maxHp, sighting.seenRound ?? round - 1);
  }
  // 记忆里更早的 tracks：保留几轮并衰减；超过上限的转成 lost 幽灵继续扩散。
  const lostTracks = [];
  for (const [unitId, prev] of prevTracks) {
    if (tracks.has(unitId)) continue;
    if (prev.dead) continue;
    if (playerIdx.get(prev.ownerId) === undefined) continue;
    if (ctx.game.players?.[prev.ownerId]?.status !== 'active') continue;
    const age = round - prev.seenRound;
    if (age > MAX_TRACK_AGE) {
      if (!prev.initial) lostTracks.push(prev);
      continue;
    }
    tracks.set(unitId, {
      key: unitId, ownerId: prev.ownerId, owner: playerIdx.get(prev.ownerId), type: prev.type,
      hp: prev.hp, maxHp: prev.maxHp, cost: prev.cost, cell: prev.cell, seenRound: prev.seenRound,
      age, dead: false, ghost: false, initial: prev.initial ?? false, particles: null,
      dq: prev.dq ?? 0, dr: prev.dr ?? 0,
    });
  }
  // 已知阵亡：残影 hp ≤ 0 的单位（我打死的会在交火快照里以 0 血出现）。
  memory.deadUnits ??= {};
  for (const track of tracks.values()) {
    if (!track.dead) continue;
    (memory.deadUnits[track.ownerId] ??= new Set()).add(track.key);
  }

  // ---- 2. 开局布阵（公开配置）：建立一次，之后与真实 tracks 按兵种计数抵消。
  if (memory.round === null || round <= 2) {
    const initial = [];
    for (const id of ctx.enemies) {
      const slot = slotForHq(game, game.headquarters?.[id]);
      for (const [index, unit] of (slot?.startingUnits ?? []).entries()) {
        initial.push({ key: `init:${id}:${unit.type}:${index}`, ownerId: id, type: unit.type, q: unit.q, r: unit.r });
      }
    }
    memory.initial = initial;
  }
  const realByOwnerType = new Map();
  for (const track of tracks.values()) {
    if (track.initial || track.dead) continue;
    const k = `${track.ownerId}|${track.type}`;
    realByOwnerType.set(k, (realByOwnerType.get(k) ?? 0) + 1);
  }
  const remainingInitial = [];
  let usedReal = new Map();
  for (const item of memory.initial ?? []) {
    const k = `${item.ownerId}|${item.type}`;
    const real = realByOwnerType.get(k) ?? 0;
    const used = usedReal.get(k) ?? 0;
    if (used < real) { usedReal.set(k, used + 1); continue; }
    remainingInitial.push(item);
  }
  memory.initial = remainingInitial;
  for (const item of remainingInitial) {
    const spec = cfg.specs[item.type];
    if (!spec) continue;
    tracks.set(item.key, {
      key: item.key, ownerId: item.ownerId, owner: playerIdx.get(item.ownerId), type: item.type,
      hp: spec.hp, maxHp: spec.hp, cost: spec.cost, cell: cellIndex(item.q, item.r), seenRound: 1,
      age: round - 1, dead: false, ghost: false, initial: true, particles: null, dq: 0, dr: 0,
    });
  }

  // ---- 3. 补给 accounting（成本口径，自校正）
  memory.spentTotal ??= {};
  if (memory.round === round - 1) {
    for (const id of ctx.enemies) {
      const before = memory.supplies[id];
      const now = game.resources?.[id]?.supplies;
      if (!Number.isFinite(before) || !Number.isFinite(now)) continue;
      let income = cfg.balance.baseIncome;
      for (const point of game.controlPoints ?? []) if (point?.owner === id) income += cpEffect(cfg, point.kind).income;
      const comeback = estimateComeback(game, id, cfg);
      const spent = before + income + comeback - now;
      if (spent >= 5) memory.spentTotal[id] = (memory.spentTotal[id] ?? 0) + spent;
    }
  }
  const ghosts = [];
  for (const g of memory.ghosts ?? []) {
    if (ctx.game.players?.[g.ownerId]?.status !== 'active') continue;
    ghosts.push({ ...g, particles: null });
  }
  for (const prev of lostTracks) {
    ghosts.push({
      key: `lost:${prev.key}`, ownerId: prev.ownerId, type: prev.type, lost: true,
      cell: prev.cell, seenRound: prev.seenRound, bornRound: prev.seenRound, dq: prev.dq ?? 0, dr: prev.dr ?? 0, particles: null,
    });
  }
  for (const id of ctx.enemies) {
    const slot = slotForHq(game, game.headquarters?.[id]);
    let paid = 0;
    for (const unit of slot?.startingUnits ?? []) paid += cfg.specs[unit.type]?.cost ?? 0;
    paid += memory.spentTotal[id] ?? 0;
    let known = 0;
    for (const track of tracks.values()) {
      if (track.ownerId !== id || track.dead) continue;
      known += track.cost;
    }
    for (const key of memory.deadUnits[id] ?? []) known += prevTracks.get(key)?.cost ?? 0;
    for (const g of ghosts) if (g.ownerId === id) known += cfg.specs[g.type]?.cost ?? 0;
    const unseen = paid - known;
    if (unseen >= 5) {
      const origins = deployOriginsFor(game, cfg, id);
      const units = decomposeSpend(cfg, origins, unseen);
      for (const type of units.length > 0 ? units : [cheapestType(cfg)]) {
        ghosts.push({
          key: `ghost:${id}:${round}:${ghosts.length}:${type}`, ownerId: id, type, lost: false,
          bornRound: round - 1, dq: 0, dr: 0, particles: null,
        });
      }
    } else if (unseen <= -5) {
      // 已知多于已支付（残影把阵亡单位当活着的、或 accounting 高估）：撤掉最新的幽灵。
      let over = -unseen;
      for (let index = ghosts.length - 1; index >= 0 && over > 0; index -= 1) {
        const g = ghosts[index];
        if (g.ownerId !== id || g.lost) continue;
        over -= cfg.specs[g.type]?.cost ?? 0;
        ghosts.splice(index, 1);
      }
    }
  }

  // ---- 规范排序：按（玩家, 兵种, 座位坐标键, 轮号）。残影数组按 UUID 排序，跨进程不可复现；
  // 之后所有遍历与浮点求和都按这个顺序，才能同种子逐局复现并保持旋转等变。
  const typeIndex = cfg.typeIndex;
  const canonical = (x, y) => (x.owner - y.owner) || ((typeIndex[x.type] ?? 9) - (typeIndex[y.type] ?? 9))
    || compareCells(x.cell ?? 0, y.cell ?? 0) || ((x.seenRound ?? 0) - (y.seenRound ?? 0)) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0);
  const trackList = [...tracks.values()];
  trackList.sort(canonical);
  ghosts.sort(canonical);

  // ---- 4. 粒子扩散
  const myHq = game.headquarters?.[ctx.owner];
  const myHqCell = myHq && myHq.alive !== false && Number.isFinite(myHq.q) ? cellIndex(myHq.q, myHq.r) : -1;
  const myUnitCells = (game.units ?? []).filter(u => u?.owner === ctx.owner && u.alive !== false).map(u => cellIndex(u.q, u.r));
  const capturable = (game.controlPoints ?? []).filter(p => p && Number.isFinite(p.q));
  const diffuse = (track, radiusSteps, stayWeight, seedCell, moveRange) => {
    const particles = [];
    const w = opponentModel(memory, track.ownerId).weights;
    const goals = [];
    if (myHqCell >= 0) goals.push({ cell: myHqCell, weight: 0.55 * (w.attack + 0.3) });
    if (myUnitCells.length > 0) goals.push({ cells: myUnitCells, weight: 0.3 * w.attack });
    const ownHq = game.headquarters?.[track.ownerId];
    if (ownHq && ownHq.alive !== false) goals.push({ cell: cellIndex(ownHq.q, ownHq.r), weight: 0.5 * w.defend });
    const targets = capturable.filter(p => p.owner !== track.ownerId).map(p => cellIndex(p.q, p.r));
    if (targets.length > 0) goals.push({ cells: targets, weight: 0.45 * w.capture });
    const distTo = (cell, goal) => goal.cell !== undefined ? cellDist(cell, goal.cell)
      : goal.cells.reduce((best, c) => Math.min(best, cellDist(cell, c)), Infinity);
    const goalDist = goals.map(goal => distTo(seedCell, goal));
    const scale = Math.max(1, radiusSteps);
    // 步数衰减：一轮内可能移动多次（每次 1 行动点），质量集中在 1 次移动力内，尾部延伸到 2 次。
    const decayScale = Math.max(1, moveRange * 0.9);
    const visit = (cell, steps) => {
      let prior = 1;
      for (let k = 0; k < goals.length; k += 1) {
        const d = distTo(cell, goals[k]);
        prior += goals[k].weight * Math.max(-0.6, Math.min(1, (goalDist[k] - d) / scale));
      }
      if (steps === 0) {
        particles.push({ i: cell, w: stayWeight });
        return;
      }
      particles.push({ i: cell, w: (1 - stayWeight) * prior * Math.exp(-steps / decayScale) });
    };
    bfs(board, seedCell, radiusSteps, blocked, visit);
    track.particles = normalize(particles, compareCells, MAX_PARTICLES);
    if (track.particles.length === 0) track.particles = [{ i: seedCell, w: 1 }];
  };
  for (const track of trackList) {
    const spec = cfg.specs[track.type];
    if (!spec) continue;
    track.aliveW = track.dead ? 0 : (track.age <= 1 ? 1 : Math.pow(TRACK_ALIVE_DECAY, track.age - 1));
    if (track.dead) { track.particles = []; continue; }
    if (track.age === 0) {
      track.particles = [{ i: track.cell, w: 1 }];
    } else {
      const radius = track.age === 1 ? spec.moveRange * 2 : Math.min(spec.moveRange * 2 * (track.age - 1), spec.moveRange * 2 + MAX_GHOST_RADIUS);
      diffuse(track, radius, track.age === 1 ? STAY_WEIGHT_CONTACT : STAY_WEIGHT_OLD, track.cell, spec.moveRange);
    }
  }
  for (const g of ghosts) {
    const spec = cfg.specs[g.type];
    if (!spec) continue;
    const age = Math.max(0, round - (g.bornRound ?? round) - 1);
    const radius = Math.min(spec.moveRange * 2 * age, spec.moveRange * 2 + MAX_GHOST_RADIUS);
    g.aliveW = g.lost ? Math.pow(0.85, round - g.seenRound) : Math.pow(0.92, age);
    const seeds = [];
    if (g.lost) {
      seeds.push(g.cell);
    } else {
      for (const origin of deployOriginsFor(game, cfg, g.ownerId)) {
        for (let k = 0; k < 6; k += 1) {
          const cell = cellIndex(origin.q + DIRS[k][0], origin.r + DIRS[k][1]);
          if (board.terrain[cell] !== T_PLAIN) continue;
          seeds.push(cell);
        }
      }
    }
    if (seeds.length === 0) { g.particles = []; continue; }
    if (radius === 0) {
      const allowed = seeds.filter(c => !blocked(c));
      g.particles = normalize((allowed.length > 0 ? allowed : seeds).map(i => ({ i, w: 1 })), compareCells, MAX_PARTICLES * 2);
    } else {
      // 多起点：对每个起点跑一次扩散后合并。
      const merged = new Map();
      const fake = { ...g, ownerId: g.ownerId, type: g.type, particles: null };
      for (const seed of seeds) {
        fake.particles = null;
        diffuse(fake, radius, g.lost ? STAY_WEIGHT_OLD : 0.2, seed, spec.moveRange);
        for (const p of fake.particles) merged.set(p.i, (merged.get(p.i) ?? 0) + p.w / seeds.length);
      }
      g.particles = normalize([...merged].map(([i, w]) => ({ i, w })), compareCells, MAX_PARTICLES * 2);
    }
  }

  // ---- 5. 逐格地图
  const presence = new Float32Array(CELLS);
  const presenceValue = new Float32Array(CELLS);
  const threatNow = new Float32Array(CELLS);
  const threatNext = new Float32Array(CELLS);
  const hexRangeCache = new Map();
  const cellsWithin = (center, r) => {
    const key = center * 64 + r;
    let list = hexRangeCache.get(key);
    if (!list) {
      list = [];
      const cq = qOf(center);
      const cr = rOf(center);
      for (let dq = -r; dq <= r; dq += 1) {
        const minDr = Math.max(-r, -dq - r);
        const maxDr = Math.min(r, -dq + r);
        for (let dr = minDr; dr <= maxDr; dr += 1) {
          const q = cq + dq;
          const rr = cr + dr;
          if (Math.abs(q) > 15 || Math.abs(rr) > 15) continue;
          const i = cellIndex(q, rr);
          if (board.terrain[i] !== T_PLAIN) continue;
          list.push(i);
        }
      }
      hexRangeCache.set(key, list);
    }
    return list;
  };
  const allTracks = revealed
    ? (game.units ?? []).filter(u => u && u.owner !== ctx.owner && u.alive !== false)
      .map(u => ({ type: u.type, aliveW: 1, particles: [{ i: cellIndex(u.q, u.r), w: 1 }] }))
    : [...trackList, ...ghosts];
  for (const track of allTracks) {
    if (!track.particles || track.particles.length === 0 || !(track.aliveW > 0)) continue;
    const spec = cfg.specs[track.type];
    if (!spec) continue;
    const dmg = Math.max(cfg.balance.minimumDamage, spec.attack - 5);
    for (const p of track.particles) {
      const w = track.aliveW * p.w;
      presence[p.i] += w;
      presenceValue[p.i] += w * spec.cost;
      for (const c of cellsWithin(p.i, spec.attackRange)) threatNow[c] += w * dmg;
      for (const c of cellsWithin(p.i, spec.attackRange + spec.moveRange)) threatNext[c] += w * dmg;
    }
  }

  return {
    tracks: trackList,
    ghosts,
    presence,
    presenceValue,
    threatNow,
    threatNext,
    blocked,
    cellsWithin,
  };
}
