// algorithms/lib/mistgambit/belief.mjs
//
// 迷雾信念状态（Belief State）与对手模型：
// 只消费玩家视角（units = 己方 + 视野内敌军；fog.visibleCells / fog.lastSeen 由服务端投影；
// 其余公开信息：HQ、据点、资源、轮号、自己的队列）。不做任何观战/全量反推。
//
// 职责：
// 1. 记忆维护：单位轨迹（可见/残影）、公共据点持有历史、敌方补给支出→部署推断、
//    上一轮计划失败格记忆、对手策略画像权重。
// 2. 不确定性建模：对每个未观测目标维护在可达格上的概率分布；对从未见过的敌军
//    （由初始编制与敌方补给支出推断数量）维护区域分布；汇总成格子占用概率图与
//    下一轮威胁图。
// 3. 多情景采样：按策略画像模板 + 分布采样生成隐藏单位，供模拟器推演。
//
// 所有采样用本地确定性 PRNG（种子优先取 ctx.decisionSeed，否则由 gameId/座位/轮号
// 的字符串哈希派生），不使用非确定性随机源；候选格排序用座位局部坐标系（旋转等变）。

import {
  cellKey, parseKey, hexDistance, geometryFor, seatFrame, makeRng, hashString,
  visionRadiusFor, visibleFromSources, clamp,
} from './core.mjs';

export const PROFILES = ['assault', 'capture', 'defend', 'raid', 'brute', 'unknown'];

export const BASE_PROFILE_WEIGHTS = {
  assault: 1.0, capture: 1.25, defend: 1.0, raid: 0.75, brute: 0.75, unknown: 1.15,
};

export const PROFILE_LABELS = {
  assault: '激进进攻', capture: '据点控制', defend: '防守反击',
  raid: '侦察游击', brute: '兵力压制', unknown: '未知策略',
};

const MAX_TRACK_AGE = 5;
const MEMORY_TRACK_LIMIT = 24;

function emptyEnemyMemory() {
  return {
    profileWeights: { ...BASE_PROFILE_WEIGHTS },
    prevSupplies: null,
    prevRound: null,
    initialCount: null,
    cumulativeDeploySpend: 0,
    inferredDeploys: 0,
    seenIds: [],
  };
}

function initialMemory() {
  return {
    observedRound: null,
    tracks: new Map(),
    enemy: {},
    ownRoster: null,
    ownInitialCount: null,
    cpHoldHistory: [],
    snapshot: null,
    failedCells: new Map(),
    plannedMoves: new Map(),
    planCache: null,
    bannedActions: new Set(),
    lastContextSig: null,
    lastReturnedKey: null,
    rejectGuard: 0,
  };
}

export function ensureMemory(memory) {
  if (!memory) return initialMemory();
  if (!memory.beliefInit) {
    const fresh = initialMemory();
    for (const [key, value] of Object.entries(fresh)) {
      if (memory[key] === undefined) memory[key] = value;
    }
    memory.beliefInit = true;
  }
  return memory;
}

function enemySeatsFromView(view, owner) {
  const players = view.players ?? {};
  const seats = [];
  for (const [id, player] of Object.entries(players)) {
    if (id === owner) continue;
    if (player?.status === 'active') seats.push(id);
  }
  if (seats.length === 0) {
    for (const id of Object.keys(view.headquarters ?? {})) {
      if (id !== owner && view.headquarters[id]?.alive !== false) seats.push(id);
    }
  }
  return seats;
}

function ownUnitsFromView(view, owner) {
  return (view.units ?? []).filter(unit =>
    unit && unit.alive !== false && unit.owner === owner && (unit.hp ?? 1) > 0);
}

function validSightings(view, owner, round) {
  const fog = view.fog;
  if (!fog || fog.revealed === true) return [];
  const raw = Array.isArray(fog.lastSeen)
    ? fog.lastSeen
    : Object.values(fog.lastSeen?.[owner] ?? {});
  const out = [];
  for (const sighting of raw) {
    if (!sighting || sighting.owner === owner) continue;
    if (!Number.isFinite(sighting.q) || !Number.isFinite(sighting.r)) continue;
    if ((sighting.hp ?? 1) <= 0) continue;
    const seenRound = sighting.seenRound ?? round;
    if (seenRound < round - 1) continue;
    out.push({ ...sighting, seenRound });
  }
  return out;
}

function currentCpOwners(view) {
  const owners = {};
  for (const cp of view.controlPoints ?? []) owners[cp.id] = cp.owner ?? null;
  return owners;
}

function cpIncomeOf(view, cp) {
  return view.config?.balance?.controlPointTypes?.[cp.kind]?.income
    ?? view.config?.balance?.controlPointIncome ?? 0;
}

function settlePlanMemory(memory, view, owner, geometry, round) {
  if (!memory.plannedMoves || memory.plannedMoves.size === 0) return;
  const prevRound = memory.observedRound ?? round - 1;
  const alive = new Map();
  for (const unit of ownUnitsFromView(view, owner)) {
    alive.set(unit.id, geometry.idxOf(unit));
  }
  for (const [unitId, info] of memory.plannedMoves) {
    const nowIdx = alive.get(unitId);
    if (nowIdx === undefined) continue;
    if (nowIdx === info.idx) continue;
    const prev = memory.failedCells.get(info.idx);
    memory.failedCells.set(info.idx, {
      round: prevRound, count: Math.min(4, (prev?.count ?? 0) + 1),
    });
  }
  memory.plannedMoves.clear();
  for (const [idx, info] of memory.failedCells) {
    if (round - info.round > 4) memory.failedCells.delete(idx);
  }
}

/** 每轮只执行一次：把新观察并入记忆并更新对手模型。 */
export function observeView(memory, view, owner, geometry) {
  ensureMemory(memory);
  const round = view.turn?.roundNumber ?? 1;
  if (memory.observedRound === round) return;
  const prevRound = memory.observedRound;
  const prevSnapshot = memory.snapshot;
  const config = view.config ?? {};
  const players = view.players ?? {};
  const seats = enemySeatsFromView(view, owner);
  const ownUnits = ownUnitsFromView(view, owner);

  if (prevRound !== null && round > prevRound) {
    settlePlanMemory(memory, view, owner, geometry, round);
    // 进入新一轮：当前据点归属 = 上一轮结算后的持有，记入上一轮控制流量估计。
    memory.cpHoldHistory.push({ round: prevRound, owners: currentCpOwners(view) });
    if (memory.cpHoldHistory.length > 48) memory.cpHoldHistory.shift();
  }

  // 初始编制（首轮己方单位 = 该座位开局编制；地图各座位对称，对称编制是公开先验）。
  if (memory.ownRoster === null) {
    const roster = {};
    for (const unit of ownUnits) roster[unit.type] = (roster[unit.type] ?? 0) + 1;
    memory.ownRoster = roster;
    memory.ownInitialCount = ownUnits.length;
  }

  // 敌方记忆槽位
  for (const seat of seats) {
    if (!memory.enemy[seat]) memory.enemy[seat] = emptyEnemyMemory();
    if (memory.enemy[seat].initialCount === null) {
      // 首轮用己方编制作为对称先验；半途接管（无记忆）时保守取己方当前规模。
      memory.enemy[seat].initialCount = round === 1
        ? (memory.ownInitialCount ?? ownUnits.length)
        : Math.max(0, ownUnits.length);
    }
  }
  for (const seat of Object.keys(memory.enemy)) {
    if (!seats.includes(seat)) delete memory.enemy[seat];
  }

  const visibleEnemyIds = new Set();
  const visiblePositions = new Map();
  for (const unit of view.units ?? []) {
    if (!unit || unit.alive === false || unit.owner === owner) continue;
    if ((unit.hp ?? 1) <= 0 || !seats.includes(unit.owner)) continue;
    const idx = geometry.idxOf(unit);
    visibleEnemyIds.add(unit.id);
    visiblePositions.set(unit.id, { idx, owner: unit.owner });
    let track = memory.tracks.get(unit.id);
    if (!track) {
      track = {
        unitId: unit.id, owner: unit.owner, type: unit.type,
        q: unit.q, r: unit.r, hp: unit.hp ?? 1, maxHp: unit.maxHp ?? unit.hp ?? 1,
        lastSeenRound: round, lastVisibleRound: round, firstSeenRound: round, seenCount: 0,
      };
      memory.tracks.set(unit.id, track);
    }
    track.owner = unit.owner;
    track.type = unit.type;
    track.q = unit.q;
    track.r = unit.r;
    track.hp = unit.hp ?? track.hp;
    track.maxHp = unit.maxHp ?? track.maxHp;
    track.lastSeenRound = round;
    track.lastVisibleRound = round;
    track.seenCount = (track.seenCount ?? 0) + 1;
    const enemyMem = memory.enemy[unit.owner];
    if (enemyMem && !enemyMem.seenIds.includes(unit.id)) enemyMem.seenIds.push(unit.id);
  }

  // 残影（不是活单位）：只更新历史轨迹，不加入可见集合。
  for (const sighting of validSightings(view, owner, round)) {
    if (!seats.includes(sighting.owner)) continue;
    let track = memory.tracks.get(sighting.unitId);
    if (!track) {
      track = {
        unitId: sighting.unitId, owner: sighting.owner, type: sighting.type,
        q: sighting.q, r: sighting.r, hp: sighting.hp ?? 1, maxHp: sighting.maxHp ?? sighting.hp ?? 1,
        lastSeenRound: sighting.seenRound, lastVisibleRound: null,
        firstSeenRound: sighting.seenRound, seenCount: 1,
      };
      memory.tracks.set(sighting.unitId, track);
    } else if (sighting.seenRound >= track.lastSeenRound && !visibleEnemyIds.has(sighting.unitId)) {
      track.owner = sighting.owner;
      track.type = sighting.type;
      track.q = sighting.q;
      track.r = sighting.r;
      track.hp = sighting.hp ?? track.hp;
      track.maxHp = sighting.maxHp ?? track.maxHp;
      track.lastSeenRound = sighting.seenRound;
    }
    const enemyMem = memory.enemy[sighting.owner];
    if (enemyMem && !enemyMem.seenIds.includes(sighting.unitId)) enemyMem.seenIds.push(sighting.unitId);
  }

  // 清理过期轨迹与被淘汰者的记忆
  for (const [unitId, track] of memory.tracks) {
    if (!seats.includes(track.owner)) { memory.tracks.delete(unitId); continue; }
    if (visibleEnemyIds.has(unitId)) continue;
    if (round - track.lastSeenRound > MAX_TRACK_AGE) memory.tracks.delete(unitId);
  }
  if (memory.tracks.size > MEMORY_TRACK_LIMIT) {
    const sorted = [...memory.tracks.entries()].sort((a, b) => a[1].lastSeenRound - b[1].lastSeenRound);
    for (const [unitId] of sorted.slice(0, memory.tracks.size - MEMORY_TRACK_LIMIT)) {
      memory.tracks.delete(unitId);
    }
  }

  // 经济推断：敌方补给只会在部署时减少；用公开收入/补给差估算部署次数。
  const unitsSpec = config.units ?? {};
  const costList = Object.values(unitsSpec).map(spec => spec?.cost).filter(v => Number.isFinite(v));
  const minCost = costList.length ? Math.min(...costList) : 50;
  const avgCost = costList.length ? costList.reduce((a, b) => a + b, 0) / costList.length : 65;
  const typicalCost = Math.max(minCost, 0.5 * (minCost + avgCost));
  const baseIncome = config.balance?.baseIncome ?? 0;
  const cps = view.controlPoints ?? [];
  for (const seat of seats) {
    const enemyMem = memory.enemy[seat];
    const currentSupplies = view.resources?.[seat]?.supplies;
    if (Number.isFinite(currentSupplies)) {
      if (enemyMem.prevSupplies !== null && prevRound !== null && round > prevRound) {
        let income = round > 1 ? baseIncome : 0;
        for (const cp of cps) if (cp.owner === seat) income += cpIncomeOf(view, cp);
        let spend = enemyMem.prevSupplies + income - currentSupplies;
        if (spend < 0) spend = 0;
        // 若期间收到翻盘补给但未知，spend 会被低估；不主动猜测，误差由残影观测修正。
        enemyMem.cumulativeDeploySpend += spend;
        const estimated = Math.floor(enemyMem.cumulativeDeploySpend / typicalCost);
        if (estimated > enemyMem.inferredDeploys) {
          enemyMem.inferredDeploys = Math.min(10, estimated);
        }
      }
      enemyMem.prevSupplies = currentSupplies;
      enemyMem.prevRound = round;
    }
  }

  // 对手策略画像更新（只用可观察的公开结果与己方状态变化）。
  const ownHq = view.headquarters?.[owner] ?? null;
  const ownHqIdx = ownHq ? geometry.idxOf(ownHq) : -1;
  const prevCp = prevSnapshot?.cpOwners ?? null;
  const currCpOwners = currentCpOwners(view);
  for (const seat of seats) {
    const enemyMem = memory.enemy[seat];
    const w = enemyMem.profileWeights;
    for (const profile of PROFILES) {
      w[profile] = Math.max(0.12, w[profile] * 0.9 + BASE_PROFILE_WEIGHTS[profile] * 0.1);
    }
    if (prevSnapshot) {
      const hqDelta = Math.max(0, (prevSnapshot.ownHqHp ?? 0) - (ownHq?.hp ?? 0));
      if (hqDelta > 0) {
        const share = 1 / Math.max(1, seats.length);
        w.assault = clamp(w.assault + hqDelta * 0.06 * share, 0.12, 9);
        w.raid = clamp(w.raid + 0.15 * share, 0.12, 9);
      }
      // 己方单位掉血/阵亡
      const prevOwn = prevSnapshot.ownUnits ?? new Map();
      let hurt = 0;
      for (const unit of ownUnits) {
        const before = prevOwn.get(unit.id);
        if (before && before.hp > unit.hp) hurt += before.hp - unit.hp;
      }
      for (const [unitId, before] of prevOwn) {
        if (!ownUnits.some(unit => unit.id === unitId)) hurt += before.maxHp ?? 70;
      }
      if (hurt > 0) {
        const share = 1 / Math.max(1, seats.length);
        w.assault = clamp(w.assault + Math.min(1.6, hurt / 80) * 0.45 * share, 0.12, 9);
        w.raid = clamp(w.raid + Math.min(1.2, hurt / 100) * 0.3 * share, 0.12, 9);
      }
      // 据点易手
      for (const cp of cps) {
        const before = prevCp?.[cp.id] ?? null;
        if (cp.owner === seat && before !== seat) {
          w.capture = clamp(w.capture + 0.55, 0.12, 9);
        }
      }
      // 可见敌军单位的移动/站位信号
      for (const unit of view.units ?? []) {
        if (!unit || unit.alive === false || unit.owner !== seat) continue;
        const idx = geometry.idxOf(unit);
        if (idx < 0) continue;
        if (ownHqIdx >= 0) {
          const d = geometry.distance(idx, ownHqIdx);
          if (d >= 0 && d <= 5) w.assault = clamp(w.assault + 0.09, 0.12, 9);
        }
        for (const cp of cps) {
          const cpIdx = geometry.idxOf(cp);
          if (cpIdx < 0) continue;
          const d = geometry.distance(idx, cpIdx);
          if (d === 0) {
            if (cp.owner !== seat) w.capture = clamp(w.capture + 0.12, 0.12, 9);
            else w.defend = clamp(w.defend + 0.1, 0.12, 9);
          } else if (d === 1 && cp.owner !== seat) {
            w.capture = clamp(w.capture + 0.05, 0.12, 9);
          }
        }
        const prevPos = prevSnapshot.visiblePositions?.get(unit.id);
        if (prevPos && ownHqIdx >= 0) {
          const distBefore = geometry.distance(prevPos.idx, ownHqIdx);
          const distNow = geometry.distance(idx, ownHqIdx);
          if (distBefore >= 0 && distNow >= 0 && distNow <= distBefore - 1 && distNow <= 8) {
            w.assault = clamp(w.assault + 0.12, 0.12, 9);
          }
        }
        if (unit.type === 'heavy' || unit.type === 'support') {
          w.brute = clamp(w.brute + 0.04, 0.12, 9);
        }
      }
      // 兵力规模信号
      const visibleCount = (view.units ?? []).filter(u => u && u.alive !== false && u.owner === seat).length;
      if (visibleCount >= Math.max(2, ownUnits.length + 1)) {
        w.brute = clamp(w.brute + 0.12, 0.12, 9);
      }
    }
    w.unknown = Math.max(0.45, Math.min(2.2, w.unknown));
  }

  // 保存快照
  const ownUnitSnap = new Map();
  for (const unit of ownUnits) {
    ownUnitSnap.set(unit.id, {
      hp: unit.hp ?? 0, maxHp: unit.maxHp ?? 0, q: unit.q, r: unit.r, idx: geometry.idxOf(unit),
    });
  }
  memory.snapshot = {
    round, ownHqHp: ownHq?.hp ?? 0, ownUnits: ownUnitSnap,
    cpOwners: currCpOwners, visiblePositions, ownUnitCount: ownUnits.length,
  };
  memory.observedRound = round;
  // 新轮：旧计划缓存与拒绝集作废
  if (prevRound !== null && round > prevRound) {
    memory.planCache = null;
    memory.bannedActions = new Set();
    memory.lastContextSig = null;
    memory.lastReturnedKey = null;
  }
}

// ------------------------------------------------------------------ 信念构建

function weightedPick(cells, weights, rng) {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i];
  if (total <= 0) return null;
  let r = rng() * total;
  for (let i = 0; i < cells.length; i++) {
    r -= weights[i];
    if (r <= 0) return cells[i];
  }
  return cells[cells.length - 1];
}

function normalize(cells, weights) {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i];
  if (total <= 0) return { cells, weights: weights.map(() => 1 / Math.max(1, cells.length)), total: cells.length ? 1 : 0 };
  return { cells, weights: weights.map(w => w / total), total: 1 };
}

function orderedCells(geometry, frame) {
  const idxs = Array.from({ length: geometry.n }, (_, i) => i);
  idxs.sort((a, b) => {
    const da = frame.dot[a];
    const db = frame.dot[b];
    if (db !== da) return db - da;
    const ca = frame.cross[a];
    const cb = frame.cross[b];
    if (ca !== cb) return ca - cb;
    return a - b;
  });
  return idxs;
}

function typeStatsFromRoster(roster, unitsSpec) {
  const stats = { hpSum: 0, hpCount: 0, defenseSum: 0, hqValueSum: 0, attackSum: 0 };
  for (const [type, count] of Object.entries(roster ?? {})) {
    const spec = unitsSpec?.[type];
    if (!spec) continue;
    for (let i = 0; i < count; i++) {
      stats.hpSum += spec.hp ?? 60;
      stats.hpCount++;
      stats.defenseSum += spec.defense ?? 5;
      stats.hqValueSum += spec.cost ?? 60;
      stats.attackSum += spec.attack ?? 20;
    }
  }
  if (stats.hpCount === 0) {
    stats.hpSum = 60; stats.hpCount = 1; stats.defenseSum = 5; stats.hqValueSum = 60; stats.attackSum = 20;
  }
  return {
    avgHp: stats.hpSum / stats.hpCount,
    avgDefense: stats.defenseSum / stats.hpCount,
    avgCost: stats.hqValueSum / stats.hpCount,
    avgAttack: stats.attackSum / stats.hpCount,
  };
}

function buildEnemySeatAffinities(ctx) {
  const { geometry, view, own, cps, ownHqIdx } = ctx;
  const n = geometry.n;
  const aff = { assault: new Float32Array(n), capture: new Float32Array(n), defend: new Float32Array(n), raid: new Float32Array(n), brute: new Float32Array(n) };
  const ownUnitDist = new Array(own.length);
  for (let i = 0; i < own.length; i++) {
    const idx = geometry.idxOf(own[i]);
    if (idx >= 0) ownUnitDist[i] = geometry.distFrom(idx);
  }
  const cpDists = cps.map(cp => {
    const idx = geometry.idxOf(cp);
    return idx >= 0 ? geometry.distFrom(idx) : null;
  });
  const hqDist = ownHqIdx >= 0 ? geometry.distFrom(ownHqIdx) : null;
  for (let cell = 0; cell < n; cell++) {
    let assault = 0;
    if (hqDist && hqDist[cell] >= 0) assault = Math.exp(-hqDist[cell] / 5);
    let capture = 0;
    for (let c = 0; c < cps.length; c++) {
      const dist = cpDists[c];
      if (!dist || dist[cell] < 0) continue;
      capture = Math.max(capture, Math.exp(-dist[cell] / 4.5));
    }
    let raid = capture * 0.4;
    for (let i = 0; i < own.length; i++) {
      const dist = ownUnitDist[i];
      if (dist && dist[cell] >= 0) raid = Math.max(raid, Math.exp(-dist[cell] / 5));
    }
    aff.assault[cell] = assault;
    aff.capture[cell] = capture;
    aff.defend[cell] = 0.35; // 无己方 HQ 距离时由调用方叠加（按敌方座位补）
    aff.raid[cell] = raid;
    aff.brute[cell] = 0.6 * assault + 0.4 * capture;
  }
  return aff;
}

function profileMix(weights) {
  const entries = PROFILES.map(profile => ({ profile, weight: Math.max(0, weights[profile] ?? 0) }));
  const total = entries.reduce((sum, item) => sum + item.weight, 0) || 1;
  return entries.map(item => ({ profile: item.profile, weight: item.weight / total }));
}

/**
 * 构建当前轮信念。
 * @returns belief 对象（含 geometry/frame/own/enemies/sightings/hidden distributions/threatMap 等）
 */
export function buildBelief(view, owner, geometry, memory) {
  ensureMemory(memory);
  observeView(memory, view, owner, geometry);
  const round = view.turn?.roundNumber ?? 1;
  const config = view.config ?? {};
  const fog = view.fog;
  const revealed = !fog || fog.revealed === true;
  const own = ownUnitsFromView(view, owner);
  const ownHq = view.headquarters?.[owner] ?? null;
  const ownHqIdx = ownHq ? geometry.idxOf(ownHq) : -1;
  const seats = enemySeatsFromView(view, owner);
  const enemiesByOwner = new Map(seats.map(seat => [seat, []]));
  const visibleEnemies = [];
  const visibleEnemyIds = new Set();
  for (const unit of view.units ?? []) {
    if (!unit || unit.alive === false || unit.owner === owner) continue;
    if ((unit.hp ?? 1) <= 0) continue;
    visibleEnemies.push(unit);
    visibleEnemyIds.add(unit.id);
    if (!enemiesByOwner.has(unit.owner)) enemiesByOwner.set(unit.owner, []);
    enemiesByOwner.get(unit.owner).push(unit);
  }
  const frame = seatFrame(geometry, ownHq, own);
  const order = orderedCells(geometry, frame);

  // 当前视野：优先用服务端投影的 visibleCells（已按观者计算）；缺失时用同口径几何重算。
  const visibleSet = new Uint8Array(geometry.n);
  if (revealed) {
    visibleSet.fill(1);
  } else if (Array.isArray(fog?.visibleCells)) {
    for (const key of fog.visibleCells) {
      const idx = geometry.keyToIdx.get(key);
      if (idx !== undefined) visibleSet[idx] = 1;
    }
  } else {
    const sources = [];
    for (const unit of own) {
      const idx = geometry.idxOf(unit);
      if (idx >= 0) sources.push({ idx, radius: visionRadiusFor(config, unit.type) });
    }
    if (ownHqIdx >= 0 && ownHq.alive !== false) sources.push({ idx: ownHqIdx, radius: 1 });
    for (const cp of view.controlPoints ?? []) {
      if (cp.owner !== owner) continue;
      const idx = geometry.idxOf(cp);
      if (idx >= 0) sources.push({ idx, radius: 1 });
    }
    const vis = visibleFromSources(geometry, null, sources);
    visibleSet.set(vis);
  }

  const ownOccupied = new Set();
  for (const unit of own) {
    const idx = geometry.idxOf(unit);
    if (idx >= 0) ownOccupied.add(idx);
  }
  if (ownHqIdx >= 0) ownOccupied.add(ownHqIdx);
  const hqCells = new Set();
  for (const hq of Object.values(view.headquarters ?? {})) {
    if (!hq || hq.alive === false) continue;
    const idx = geometry.idxOf(hq);
    if (idx >= 0) hqCells.add(idx);
  }
  const visibleEnemyCells = new Set();
  for (const unit of visibleEnemies) {
    const idx = geometry.idxOf(unit);
    if (idx >= 0) visibleEnemyCells.add(idx);
  }
  const sightings = validSightings(view, owner, round).filter(s =>
    geometry.idxOf(s) >= 0 && !ownOccupied.has(geometry.idxOf(s)));

  const cps = (view.controlPoints ?? []).filter(cp => Number.isFinite(cp.q) && Number.isFinite(cp.r) && cp);
  const aff = buildEnemySeatAffinities({ geometry, view, own, cps, ownHqIdx });
  const weights = config.balance?.adjudicationWeights ?? {};
  const totalRounds = config.balance?.maxTurns ?? (round + 10);
  const remainingAfter = Math.max(0, totalRounds - round);
  const unitsSpec = config.units ?? {};
  const actionsPerTurn = config.balance?.actionsPerTurn ?? 5;
  const movesFactor = 1 + Math.min(3, Math.max(1, Math.ceil(actionsPerTurn / 2)));

  const occupancy = new Float32Array(geometry.n);
  const hiddenDistributions = [];

  // 每个敌方座位的编制均值统计
  const rosterStats = typeStatsFromRoster(memory.ownRoster, unitsSpec);

  for (const seat of seats) {
    const enemyMem = memory.enemy[seat];
    if (!enemyMem) continue;
    const profileWeights = enemyMem.profileWeights;
    const mix = profileMix(profileWeights);
    const enemyHq = view.headquarters?.[seat] ?? null;
    const enemyHqIdx = enemyHq ? geometry.idxOf(enemyHq) : -1;
    // 该座位攻击/防守倾向的归一化画像
    const profileAffinity = (cell, profile) => {
      if (profile === 'unknown') return 0.2;
      if (profile === 'defend') {
        let value = enemyHqIdx >= 0 && aff.assault[cell] > 0
          ? Math.exp(-geometry.distance(cell, enemyHqIdx) / 4) : 0.15;
        for (const cp of cps) {
          if (cp.owner !== seat) continue;
          const cpIdx = geometry.idxOf(cp);
          if (cpIdx < 0) continue;
          value = Math.max(value, Math.exp(-geometry.distance(cell, cpIdx) / 4));
        }
        return value;
      }
      return aff[profile][cell] ?? 0.2;
    };
    // 观测到的单位（存活/可能存活）ID 集合（含可见与未过期轨迹）
    const knownTracks = [];
    for (const track of memory.tracks.values()) {
      if (track.owner !== seat) continue;
      if (visibleEnemyIds.has(track.unitId)) continue;
      const age = round - track.lastSeenRound;
      if (age < 0 || age > MAX_TRACK_AGE) continue;
      knownTracks.push({ track, age });
    }
    const knownObservedCount = visibleEnemyIds.size > 0
      ? [...visibleEnemyIds].filter(id => memory.tracks.get(id)?.owner === seat).length + knownTracks.length
      : knownTracks.length;
    const estimatedTotal = Math.max(0, (enemyMem.initialCount ?? 0) + (enemyMem.inferredDeploys ?? 0));
    const unseenCount = clamp(estimatedTotal - knownObservedCount, 0, 10);

    // 轨迹分布
    for (const { track, age } of knownTracks) {
      const fromIdx = geometry.idxOf(track);
      if (fromIdx < 0) continue;
      const spec = unitsSpec[track.type] ?? {};
      const moveRange = Math.max(1, spec.moveRange ?? 2);
      const maxTravel = Math.min(40, Math.max(1, age) * moveRange * movesFactor);
      const distFrom = geometry.distFrom(fromIdx);
      const cells = [];
      const weightsList = [];
      for (const idx of order) {
        if (geometry.terrain[idx] !== 0) continue;
        if (visibleSet[idx]) continue;
        if (ownOccupied.has(idx) || hqCells.has(idx) || visibleEnemyCells.has(idx)) continue;
        const dist = distFrom[idx];
        if (dist < 0 || dist > maxTravel) continue;
        let affinity = 0;
        for (const { profile, weight } of mix) affinity += weight * profileAffinity(idx, profile);
        const bw = Math.exp(-dist / Math.max(1.4, moveRange * 0.85 * Math.max(1, age)));
        const w = bw * (1 + 2.2 * affinity) + 0.015;
        cells.push(idx);
        weightsList.push(w);
      }
      if (cells.length === 0) continue;
      const norm = normalize(cells, weightsList);
      // 即使上一轮刚看见，也只是历史位置（本规划轮开始前可能已移动），置信度 < 1。
      const confidence = 0.82 * Math.exp(-0.28 * Math.max(0, age - 1));
      hiddenDistributions.push({
        seat, kind: 'track', unitId: track.unitId, type: track.type,
        hp: track.hp ?? spec.hp ?? 60, maxHp: track.maxHp ?? spec.hp ?? track.hp ?? 60,
        cells: norm.cells, weights: norm.weights, confidence, age,
        avgCost: spec.cost ?? rosterStats.avgCost,
      });
      for (let i = 0; i < norm.cells.length; i++) {
        occupancy[norm.cells[i]] += norm.weights[i] * confidence;
      }
    }

    // 未观测单位分布（由初始编制 + 补给支出推断）
    if (unseenCount > 0) {
      const origins = [];
      if (enemyHqIdx >= 0) origins.push(enemyHqIdx);
      for (const cp of cps) {
        if (cp.owner !== seat) continue;
        const spec = config.balance?.controlPointTypes?.[cp.kind];
        if (spec?.canDeploy === false) continue;
        const idx = geometry.idxOf(cp);
        if (idx >= 0) origins.push(idx);
      }
      const originDists = origins.map(idx => geometry.distFrom(idx));
      const maxTravel = Math.min(60, (Math.max(0, round - 1) * Math.max(2, rosterStats.avgHp > 0 ? 2 : 2) * movesFactor)
        + 3 + (config.units?.scout?.moveRange ?? 3) * 2);
      const cells = [];
      const weightsList = [];
      for (const idx of order) {
        if (geometry.terrain[idx] !== 0) continue;
        if (visibleSet[idx]) continue;
        if (ownOccupied.has(idx) || hqCells.has(idx) || visibleEnemyCells.has(idx)) continue;
        let bestDist = Infinity;
        let originFactor = 0;
        for (const dist of originDists) {
          if (dist[idx] >= 0 && dist[idx] <= maxTravel && dist[idx] < bestDist) bestDist = dist[idx];
        }
        if (!Number.isFinite(bestDist)) continue;
        originFactor = Math.exp(-bestDist / (2.5 + Math.max(0, round - 1) * 1.3));
        let affinity = 0;
        for (const { profile, weight } of mix) affinity += weight * profileAffinity(idx, profile);
        const bw = originFactor * (1 + 1.5 * affinity) + 0.04;
        cells.push(idx);
        weightsList.push(bw);
      }
      if (cells.length > 0) {
        const norm = normalize(cells, weightsList);
        // 未观测单位类型池：从初始编制中扣除已观测类型（不足时按初始编制比例补齐）。
        const pool = [];
        const baseRoster = memory.ownRoster ?? {};
        const observedTypeCount = {};
        for (const track of memory.tracks.values()) {
          if (track.owner === seat) observedTypeCount[track.type] = (observedTypeCount[track.type] ?? 0) + 1;
        }
        const remaining = { ...baseRoster };
        for (const [type, count] of Object.entries(observedTypeCount)) {
          remaining[type] = Math.max(0, (remaining[type] ?? 0) - count);
        }
        for (const [type, count] of Object.entries(remaining)) {
          for (let i = 0; i < count; i++) pool.push(type);
        }
        if (pool.length === 0) {
          for (const [type, count] of Object.entries(baseRoster)) {
            for (let i = 0; i < count; i++) pool.push(type);
          }
        }
        if (pool.length === 0) pool.push('infantry');
        hiddenDistributions.push({
          seat, kind: 'unknown', typePool: pool,
          cells: norm.cells, weights: norm.weights, count: unseenCount,
          avgCost: rosterStats.avgCost,
        });
        for (let i = 0; i < norm.cells.length; i++) {
          occupancy[norm.cells[i]] += norm.weights[i] * unseenCount;
        }
      }
    }
  }

  // 威胁图：下一轮（移动 + 攻击）可覆盖某格的敌方期望火力权重
  const threatWeights = { ranger: 3.0, heavy: 2.2, infantry: 1.6, scout: 1.0, support: 0.6 };
  const threatMap = new Float32Array(geometry.n);
  const addThreat = (sourceIdx, mass, type, moveRange, attackRange) => {
    if (sourceIdx < 0 || mass <= 0) return;
    const reach = Math.max(0, (moveRange ?? 2) + (attackRange ?? 1));
    const tw = threatWeights[type] ?? 1;
    const dist = geometry.distFrom(sourceIdx);
    for (let cell = 0; cell < geometry.n; cell++) {
      if (dist[cell] >= 0 && dist[cell] <= reach) threatMap[cell] += mass * tw;
    }
  };
  for (const unit of visibleEnemies) {
    const spec = unitsSpec[unit.type] ?? {};
    addThreat(geometry.idxOf(unit), 1, unit.type,
      unit.moveRange ?? spec.moveRange ?? 2, unit.attackRange ?? spec.attackRange ?? 1);
  }
  for (const dist of hiddenDistributions) {
    if (dist.kind === 'track') {
      const spec = unitsSpec[dist.type] ?? {};
      for (let i = 0; i < dist.cells.length; i++) {
        addThreat(dist.cells[i], dist.weights[i] * dist.confidence, dist.type,
          spec.moveRange ?? 2, spec.attackRange ?? 1);
      }
    } else {
      const avgSpec = rosterStats;
      for (let i = 0; i < dist.cells.length; i++) {
        addThreat(dist.cells[i], dist.weights[i] * dist.count, 'infantry',
          Math.round(avgSpec.avgHp > 80 ? 2 : 2), 2);
      }
    }
  }
  // 己方 HQ / 据点威胁度
  const ownCpThreat = new Map();
  for (const cp of cps) {
    if (cp.owner !== owner) continue;
    const idx = geometry.idxOf(cp);
    if (idx >= 0) ownCpThreat.set(cp.id, threatMap[idx] ?? 0);
  }

  // 总部“多轮威胁”标量：隐藏/未观测敌军按期望抵达时间估算可造成伤害 / 我方 HQ 血量。
  // 用于识别“敌人正在绕过视野逼近 HQ”这类下一轮威胁图看不见的风险。
  let hqHorizonThreat = 0;
  if (ownHq && ownHqIdx >= 0) {
    const hqHp = Math.max(1, ownHq.hp ?? 0);
    const ownHqDistArr = geometry.distFrom(ownHqIdx);
    const seatAggression = new Map();
    for (const seat of seats) {
      const weights = memory.enemy[seat]?.profileWeights ?? BASE_PROFILE_WEIGHTS;
      const total = PROFILES.reduce((sum, profile) => sum + (weights[profile] ?? 0), 0) || 1;
      const aggression = ((weights.assault ?? 0) + 0.45 * (weights.raid ?? 0)
        + 0.25 * (weights.brute ?? 0)) / total;
      seatAggression.set(seat, aggression);
    }
    const roundsLeft = Math.max(0, remainingAfter);
    if (roundsLeft > 0) {
      const damageBySeat = new Map();
      const addSeatDamage = (seat, value) => {
        damageBySeat.set(seat, (damageBySeat.get(seat) ?? 0) + value);
      };
      const actionsPerTurn = config.balance?.actionsPerTurn ?? 5;
      // 多人局不假定对手集中全部行动点长驱直入：沿用单步抵达估算，
      // 仅 2 人局启用连续移动的最坏情形到达速度。
      const movesPerRound = seats.length >= 2 ? 1 : Math.max(1, Math.min(3, actionsPerTurn - 2));
      for (const dist of hiddenDistributions) {
        const aggression = Math.max(0.12, seatAggression.get(dist.seat) ?? 0.3);
        let weightedDist = 0;
        let weightSum = 0;
        for (let i = 0; i < dist.cells.length; i++) {
          const d = ownHqDistArr[dist.cells[i]];
          if (d < 0) continue;
          weightedDist += dist.weights[i] * d;
          weightSum += dist.weights[i];
        }
        if (weightSum <= 0) continue;
        const expectedDist = weightedDist / weightSum;
        if (dist.kind === 'track') {
          const spec = unitsSpec[dist.type] ?? {};
          const moveRange = Math.max(1, spec.moveRange ?? 2);
          const range = spec.attackRange ?? 2;
          const attack = spec.attack ?? rosterStats.avgAttack;
          const dmg = Math.max(config.balance?.minimumDamage ?? 1, attack - (ownHq.defense ?? 6));
          const closing = moveRange * movesPerRound;
          const arrival = expectedDist <= range ? 1
            : Math.max(1, Math.ceil((expectedDist - range) / closing));
          if (arrival <= roundsLeft) {
            addSeatDamage(dist.seat, dmg * (roundsLeft - arrival + 1)
              * (dist.confidence ?? 0.5) * aggression * 0.34);
          }
        } else {
          const moveRange = Math.max(1, Math.round(unitsSpec.infantry?.moveRange ?? 2));
          const range = 2;
          const dmg = Math.max(config.balance?.minimumDamage ?? 1,
            rosterStats.avgAttack - (ownHq.defense ?? 6));
          const closing = moveRange * movesPerRound;
          const arrival = expectedDist <= range ? 1
            : Math.max(1, Math.ceil((expectedDist - range) / closing));
          if (arrival <= roundsLeft) {
            addSeatDamage(dist.seat, dmg * (roundsLeft - arrival + 1)
              * (dist.count ?? 0) * aggression * 0.28);
          }
        }
      }
      // 多对手不假定合作：取单个最强敌方座位的威胁，而不是把两家求和。
      let estimatedDamage = 0;
      for (const value of damageBySeat.values()) estimatedDamage = Math.max(estimatedDamage, value);
      hqHorizonThreat = Math.min(3, estimatedDamage / hqHp);
    }
  }

  const intelCache = new Map();
  const ownIdxSet = new Set();
  for (const unit of own) {
    const idx = geometry.idxOf(unit);
    if (idx >= 0) ownIdxSet.add(idx);
  }

  const belief = {
    view, owner, geometry, memory, round, config, revealed, frame,
    own, ownHq, ownHqIdx, enemiesByOwner, visibleEnemies, enemySeats: seats,
    sightings, visibleSet, ownOccupied, hqCells, visibleEnemyCells, ownIdxSet,
    cps, weights, totalRounds, remainingAfter,
    unitsSpec, actionsPerTurn, movesFactor,
    rosterStats, hiddenDistributions, occupancy, threatMap, ownCpThreat, hqHorizonThreat,
    profileWeights: Object.fromEntries(seats.map(seat => [seat, { ...(memory.enemy[seat]?.profileWeights ?? BASE_PROFILE_WEIGHTS) }])),
    trackByUnitId: memory.tracks,
    /** 目标格当前是否被我方视野覆盖 */
    isVisible(pos) {
      const idx = geometry.idxOf(pos);
      return idx >= 0 && visibleSet[idx] === 1;
    },
    /** 某格可能站着的隐藏敌军期望数量（不超过 1 的命中概率用 missProb 时另算） */
    occAt(idx) {
      return idx >= 0 ? occupancy[idx] : 0;
    },
    /** 该格可能有隐藏敌军的概率（泊松近似，多单位时趋于 1） */
    hiddenProbAt(idx) {
      const m = occupancy[idx];
      if (m <= 0) return 0;
      return 1 - Math.exp(-m);
    },
    /** 站位信息价值：从 posIdx 以 radius 视野能新看到的隐藏敌军期望数 */
    intelGain(posIdx, radius) {
      if (posIdx < 0 || radius <= 0) return 0;
      const cacheKey = `${posIdx}|${radius}`;
      const cached = intelCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const vis = geometry.visionFrom(posIdx, radius);
      let gain = 0;
      for (let i = 0; i < geometry.n; i++) {
        if (vis[i] && !visibleSet[i]) gain += occupancy[i];
      }
      if (intelCache.size > 5000) intelCache.clear();
      intelCache.set(cacheKey, gain);
      return gain;
    },
  };
  return belief;
}

// ------------------------------------------------------------------ 情景采样

/**
 * 生成场景模板：每个敌方座位分配一个策略画像；模板固定覆盖激进/据点/防守/游击/
 * 压制/未知与按当前权重的最可能组合（多人局额外混合）。
 */
export function buildScenarioTemplates(belief, memory) {
  const seats = belief.enemySeats;
  if (seats.length === 0) return [];
  const argmaxProfile = seat => {
    const weights = belief.profileWeights[seat] ?? BASE_PROFILE_WEIGHTS;
    let best = 'unknown';
    let bestW = -1;
    for (const profile of PROFILES) {
      const w = weights[profile] ?? 0;
      if (w > bestW) { bestW = w; best = profile; }
    }
    return best;
  };
  const all = profile => Object.fromEntries(seats.map(seat => [seat, profile]));
  const templates = [];
  const likely = Object.fromEntries(seats.map(seat => [seat, argmaxProfile(seat)]));
  templates.push({ name: 'likely', profiles: likely, weight: 1.5 });
  templates.push({ name: 'assault', profiles: all('assault'), weight: 1.0 });
  templates.push({ name: 'capture', profiles: all('capture'), weight: 1.0 });
  templates.push({ name: 'defend', profiles: all('defend'), weight: 0.8 });
  templates.push({ name: 'raid', profiles: all('raid'), weight: 0.7 });
  if (seats.length >= 2) {
    // 多线/混合：一半座位激进、一半据点/防守，模拟对手相互交战或两线受敌。
    for (let shift = 0; shift < Math.min(2, seats.length); shift++) {
      const profiles = {};
      seats.forEach((seat, i) => {
        const option = (i + shift) % 3;
        profiles[seat] = option === 0 ? 'assault' : option === 1 ? 'capture' : 'defend';
      });
      templates.push({ name: `mixed-${shift}`, profiles, weight: 0.7 });
    }
  }
  templates.push({ name: 'brute', profiles: all('brute'), weight: 0.55 });
  templates.push({ name: 'unknown', profiles: all('unknown'), weight: 0.6 });
  return templates;
}

/**
 * 为一个场景采样隐藏敌军并构建完整模拟状态。
 * rng 必须是确定性本地 PRNG；occupied 会被更新以避免重叠。
 */
export function sampleScenarioHidden(belief, geometry, templateProfiles, rng) {
  const view = belief.view;
  const occupied = new Set();
  for (const unit of belief.own) {
    const idx = geometry.idxOf(unit);
    if (idx >= 0) occupied.add(idx);
  }
  for (const hq of Object.values(view.headquarters ?? {})) {
    if (!hq || hq.alive === false) continue;
    const idx = geometry.idxOf(hq);
    if (idx >= 0) occupied.add(idx);
  }
  for (const unit of belief.visibleEnemies) {
    const idx = geometry.idxOf(unit);
    if (idx >= 0) occupied.add(idx);
  }
  const hidden = [];
  const visibleIds = new Set(belief.visibleEnemies.map(unit => unit.id));
  const unitsSpec = belief.unitsSpec ?? {};

  const biasCache = new Map();
  const profileBiasFor = dist => {
    const profile = templateProfiles?.[dist.seat] ?? 'unknown';
    if (profile === 'unknown') return null;
    const cacheKey = `${dist.seat}|${profile}`;
    if (biasCache.has(cacheKey)) return biasCache.get(cacheKey);
    const ourHqIdx = belief.ownHqIdx ?? -1;
    const ownHqDist = ourHqIdx >= 0 ? geometry.distFrom(ourHqIdx) : null;
    const enemyHq = belief.view.headquarters?.[dist.seat];
    const enemyHqIdx = enemyHq ? geometry.idxOf(enemyHq) : -1;
    const enemyHqDist = enemyHqIdx >= 0 ? geometry.distFrom(enemyHqIdx) : null;
    const ourCps = belief.cps.filter(cp => cp.owner === belief.owner && cp.idx >= 0).map(cp => geometry.distFrom(cp.idx));
    const enemyCps = belief.cps.filter(cp => cp.idx >= 0 && cp.owner !== dist.seat).map(cp => geometry.distFrom(cp.idx));
    const ourUnitDists = belief.own.map(unit => {
      const idx = geometry.idxOf(unit);
      return idx >= 0 ? geometry.distFrom(idx) : null;
    }).filter(Boolean);
    const biasByCell = new Map();
    const cellWeight = cellIdx => {
      const cachedWeight = biasByCell.get(cellIdx);
      if (cachedWeight !== undefined) return cachedWeight;
      let factor = 1;
      if (profile === 'assault') {
        if (ownHqDist && ownHqDist[cellIdx] >= 0) factor += 5.5 * Math.exp(-ownHqDist[cellIdx] / 2.6);
        for (const arr of ourCps) {
          if (arr[cellIdx] >= 0) factor += 1.4 * Math.exp(-arr[cellIdx] / 2.2);
        }
      } else if (profile === 'capture') {
        for (const arr of enemyCps) {
          if (arr[cellIdx] >= 0) factor += 4.5 * Math.exp(-arr[cellIdx] / 2.2);
        }
      } else if (profile === 'defend') {
        if (enemyHqDist && enemyHqDist[cellIdx] >= 0) factor += 4 * Math.exp(-enemyHqDist[cellIdx] / 3);
        for (const arr of ourCps) {
          if (arr[cellIdx] >= 0) factor += 1.5 * Math.exp(-arr[cellIdx] / 2.4);
        }
      } else if (profile === 'raid' || profile === 'mixed') {
        for (const arr of ourUnitDists) {
          if (arr[cellIdx] >= 0) factor += 3.5 * Math.exp(-arr[cellIdx] / 2.4);
        }
        for (const arr of ourCps) {
          if (arr[cellIdx] >= 0) factor += 1.5 * Math.exp(-arr[cellIdx] / 2.6);
        }
      } else if (profile === 'brute') {
        if (ownHqDist && ownHqDist[cellIdx] >= 0) factor += 2.2 * Math.exp(-ownHqDist[cellIdx] / 3.2);
        for (const arr of enemyCps) {
          if (arr[cellIdx] >= 0) factor += 1.6 * Math.exp(-arr[cellIdx] / 2.6);
        }
      }
      const weight = 1 + (factor - 1) * 2.2;
      biasByCell.set(cellIdx, weight);
      return weight;
    };
    const result = { biasByCell, cellWeight };
    biasCache.set(cacheKey, result);
    return result;
  };

  const pickFromDistribution = dist => {
    const cells = dist.cells;
    const base = dist.weights;
    // 情景画像偏置：同一份历史观测可以对应不同战略意图（突袭 HQ / 抢点 / 防守 / 游击），
    // 采样时按该座位在模板里的画像重新加权，避免多轮隐藏行军永远只落在残影附近。
    const bias = profileBiasFor(dist);
    // 排除已被其他采样单位占用的格子（确定性过滤）
    const freeCells = [];
    const freeWeights = [];
    for (let i = 0; i < cells.length; i++) {
      if (occupied.has(cells[i])) continue;
      freeCells.push(cells[i]);
      freeWeights.push(base[i] * (bias ? bias.cellWeight(cells[i]) : 1));
    }
    if (freeCells.length === 0) return null;
    return weightedPick(freeCells, freeWeights, rng);
  };

  const pickUnknownType = pool => {
    const index = Math.floor(rng() * pool.length);
    return pool[Math.max(0, Math.min(pool.length - 1, index))];
  };

  for (const dist of belief.hiddenDistributions) {
    if (dist.kind === 'track') {
      if (visibleIds.has(dist.unitId)) continue;
      const idx = pickFromDistribution(dist);
      if (idx === null) continue;
      occupied.add(idx);
      hidden.push({
        synthetic: true,
        id: dist.unitId,
        owner: dist.seat,
        type: dist.type,
        q: geometry.q[idx],
        r: geometry.r[idx],
        hp: Math.max(1, Math.round(dist.hp)),
        maxHp: Math.max(1, Math.round(dist.maxHp)),
        ...unitSpecFields(unitsSpec, dist.type),
      });
    } else if (dist.kind === 'unknown') {
      for (let k = 0; k < dist.count; k++) {
        const idx = pickFromDistribution(dist);
        if (idx === null) break;
        const type = pickUnknownType(dist.typePool);
        occupied.add(idx);
        hidden.push({
          synthetic: true,
          owner: dist.seat,
          type,
          q: geometry.q[idx],
          r: geometry.r[idx],
          hp: unitsSpec[type]?.hp ?? belief.rosterStats.avgHp,
          maxHp: unitsSpec[type]?.hp ?? belief.rosterStats.avgHp,
          ...unitSpecFields(unitsSpec, type),
        });
      }
    }
  }
  return hidden;
}

function unitSpecFields(unitsSpec, type) {
  const spec = unitsSpec[type] ?? {};
  return {
    attack: spec.attack, defense: spec.defense, moveRange: spec.moveRange,
    attackRange: spec.attackRange, cost: spec.cost,
    canCapture: spec.canCapture, healPower: spec.healPower,
  };
}

export const __beliefInternals = {
  validSightings, currentCpOwners, orderedCells, weightedPick, profileMix,
  emptyEnemyMemory, initialMemory,
};
