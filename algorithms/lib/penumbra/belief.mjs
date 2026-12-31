// algorithms/lib/penumbra/belief.mjs
//
// penumbra（半影算法）迷雾信念模型 + 对手策略模型。
//
// 信息公平声明：
// - 只读取投影后的玩家视图 view（game.units = 己方+视野内敌军、fog.visibleCells / lastSeen / revealed、
//   公开地形/总部/据点/资源/玩家状态/轮号、公开 config、本人的 plan.myQueue，
//   以及服务端下发给本人的 view.events 中明确披露的 payload 字段）。
// - 不读取观战/全量接口、token、rngState、其他玩家队列；不利用事件 seq 间隙、lastEventSeq 差值、
//   stateVersion 或事件 timestamp 推断隐藏信息。事件流只按数组顺序读取显式 roundNumber 字段标注轮次。
//
// 信念组成：
// - 具体轨迹 track：weight = 当前存活且在场概率（0..1），dist = Float32Array(board.n)（存活前提下位置和为 1）。
// - 残影扩散 + 严格排除：当前可见格必无隐藏敌军、已被可见单位/HQ 占据格不可重叠、非 plain 不可站、
//   已知死亡 unitId 权重归零、已淘汰玩家全部单位归零、揭雾后无隐藏单位。
// - 出生槽先验：公开 config.spawnSlots + players[pid].spawnSlotId 给出每个玩家初始兵种与坐标（公开 config），
//   首轮生成未观测初始单位先验并与后续 unitId 绑定合并，绝不重复计数。
// - 补给守恒幽灵估计：fog 补给唯一消耗是成功部署，公开 startingSupplies + income 事件 + comeback_supply 事件
//   与公开当前 supplies 的差即累计真实部署支出；扣除已见非初始单位的造价账本后得到未入账支出，折算期望
//   幽灵质量并围绕敌方部署起点做概率扩散（weight 为小数期望质量，不当确定事实）。
// - 刚发生占点的规则演绎：captureControlPoints 后到下一轮规划前引擎不做任何移动/伤害/生成，
//   故上一轮末尾易主给敌方 pid、当前仍属 pid、且不在本人当前可见格上的据点 P 上，必站着 pid 的一个存活
//   canCapture 单位（且它就在本轮 planTimePositions 里，游侠 attackLock 点它会锁定）。记为 confirmed 轨迹。

import {
  getBoard, hexDist, reachableCellIndices, makeSeatFrame, compareFramePos, getThreatTable, getAimTable, DIRS,
} from './board.mjs';
import { createWorldFromGame, addUnitToWorld } from './sim.mjs';

const memCache = new Map();
const MEM_LIMIT = 128;

export const POLICY_KEYS = ['rush', 'objective', 'turtle', 'guerrilla', 'heavy', 'sniper'];

export function uniformPolicyWeights() {
  const out = {};
  for (const k of POLICY_KEYS) out[k] = 1 / POLICY_KEYS.length;
  return out;
}

function getMem(gameId, owner) {
  const key = `${gameId}|${owner}`;
  let m = memCache.get(key);
  if (!m) {
    if (memCache.size >= MEM_LIMIT) memCache.delete(memCache.keys().next().value);
    m = {
      gameId, owner,
      lastRound: null,
      tracks: new Map(),          // track.key -> track（unitId 轨迹 key 为 'unit:'+unitId）
      boundSpawnKeys: new Set(),  // 已实例化的 'spawn:pid:idx' 键，防重复
      spawnTrackBySpawnKey: new Map(), // spawnKey -> track 引用（绑定后仍指向同一对象）
      spawnBoundUnitIds: new Set(),    // 确认属于开局编制的敌方 unitId
      deadUnitIds: new Set(),          // 下发给本人的 unit_death 中确认的敌方 unitId
      deployedCostByPid: new Map(),    // pid -> Map<unitId, cost>（非初始单位的历史造价账本，死后保留用于守恒）
      lastEventIndex: 0,
      evRound: 1,
      incomeSum: new Map(),
      comebackSum: new Map(),
      hqDamageFrom: new Map(),
      hqHitsAnyFrom: new Map(),
      hqDmgByRound: new Map(),
      lastOwnHqHp: null,
      hqBleedEma: 0,
      capturesByPid: new Map(),
      lastCaptureRoundByPid: new Map(),
      orderCounter: 0,
    };
    memCache.set(key, m);
  }
  return m;
}

export function clearBeliefMemories() {
  memCache.clear();
}

function specOf(config, type) {
  return config.units?.[type] ?? { hp: 60, attack: 20, defense: 5, moveRange: 2, attackRange: 1, cost: 50, canCapture: false };
}

function newTrack(mem, fields) {
  const t = {
    key: fields.key,
    unitId: fields.unitId ?? null,
    owner: fields.owner,
    type: fields.type,
    hp: fields.hp ?? 60,
    maxHp: fields.maxHp ?? 60,
    weight: fields.weight ?? 1,
    seenRound: fields.seenRound ?? 1,
    lastQ: fields.lastQ,
    lastR: fields.lastR,
    dist: fields.dist ?? null,
    isGhost: Boolean(fields.isGhost),
    isConfirmed: Boolean(fields.isConfirmed),
    isSpawnPrior: Boolean(fields.isSpawnPrior),
    cost: fields.cost ?? 50,
    typeMix: fields.typeMix ?? null,
    birthSeq: mem.orderCounter++,
    lastDiffusedRound: fields.seenRound ?? 1,
    spawnKey: fields.spawnKey ?? null,
  };
  mem.tracks.set(t.key, t);
  return t;
}

function sanitizeAndNormalize(dist, validMask) {
  let sum = 0;
  for (let i = 0; i < dist.length; i++) {
    if (dist[i] !== 0) {
      if (!validMask[i]) { dist[i] = 0; continue; }
      sum += dist[i];
    }
  }
  if (sum > 1e-9) {
    const inv = 1 / sum;
    for (let i = 0; i < dist.length; i++) if (dist[i] !== 0) dist[i] *= inv;
  }
  return sum;
}

const mobilityCache = new Map();

function getMobilityTargets(board, moveRange) {
  const key = `${board.n}|${board.sumQ}|${board.sumR}|${moveRange}`;
  let entry = mobilityCache.get(key);
  if (entry) return entry;
  const targets = new Array(board.n);
  for (let i = 0; i < board.n; i++) {
    if (board.baseTerrain[i] !== 0) { targets[i] = []; continue; }
    targets[i] = reachableCellIndices(board, board.baseTerrain, i, moveRange);
  }
  entry = { targets };
  if (mobilityCache.size >= 64) mobilityCache.delete(mobilityCache.keys().next().value);
  mobilityCache.set(key, entry);
  return entry;
}

function diffuseDistribution(board, dist, moveRange, steps, pullWeights, stayProbs = null, baseStay = 0.28) {
  let cur = Float32Array.from(dist);
  if (steps <= 0) return cur;
  const n = board.n;
  const next = new Float32Array(n);
  const targets = getMobilityTargets(board, moveRange).targets;
  for (let s = 0; s < steps; s++) {
    next.fill(0);
    for (let i = 0; i < n; i++) {
      const p = cur[i];
      if (p <= 1e-5) continue;
      const pStay = stayProbs ? Math.max(stayProbs[i], baseStay) : baseStay;
      next[i] += p * pStay;
      const list = targets[i];
      if (!list.length) {
        next[i] += p * (1 - pStay);
        continue;
      }
      let wSum = 0;
      for (let k = 0; k < list.length; k++) {
        const j = list[k];
        // 距离当前源格越远的一步移动概率越低（真实移动以中短距离与驻守为主，非均匀铺满全 BFS 圆盘）
        const distK = board.distMatrix[i * n + j];
        wSum += (0.45 + (pullWeights ? pullWeights[j] : 0.5)) / (1 + 0.55 * distK);
      }
      if (wSum <= 0) continue;
      const moveP = p * (1 - pStay);
      for (let k = 0; k < list.length; k++) {
        const j = list[k];
        const distK = board.distMatrix[i * n + j];
        const wj = (0.45 + (pullWeights ? pullWeights[j] : 0.5)) / (1 + 0.55 * distK);
        next[j] += wj * (moveP / wSum);
      }
    }
    cur = Float32Array.from(next);
  }
  return cur;
}

function scanDisclosedEvents(view, mem) {
  const events = view.events ?? [];
  // 若外部替换了全新 game（id 复用但历史重置），重建公开账本
  if (events.length < mem.lastEventIndex) {
    mem.incomeSum.clear(); mem.comebackSum.clear(); mem.hqDamageFrom.clear();
    mem.hqHitsAnyFrom.clear(); mem.capturesByPid.clear(); mem.deadUnitIds.clear();
    mem.hqDmgByRound.clear(); mem.lastOwnHqHp = null; mem.hqBleedEma = 0;
    mem.evRound = 1;
  }
  const from = Math.min(mem.lastEventIndex, events.length);
  for (let i = from; i < events.length; i++) {
    const e = events[i];
    if (!e || typeof e !== 'object') continue;
    const p = e.payload ?? {};
    if (Number.isFinite(p.roundNumber)) mem.evRound = p.roundNumber;

    switch (e.type) {
      case 'income':
        if (typeof p.owner === 'string' && Number.isFinite(p.amount)) {
          mem.incomeSum.set(p.owner, (mem.incomeSum.get(p.owner) ?? 0) + p.amount);
        }
        break;
      case 'comeback_supply':
        if (typeof p.owner === 'string' && Number.isFinite(p.amount)) {
          mem.comebackSum.set(p.owner, (mem.comebackSum.get(p.owner) ?? 0) + p.amount);
        }
        break;
      case 'unit_death':
        if (typeof p.unitId === 'string') mem.deadUnitIds.add(p.unitId);
        break;
      case 'action_failed': {
        // 只处理下发给本人的本人失败事件（owner===mem.owner），用于避免每轮重复撞同一隐藏占位格
        if (p.owner === mem.owner && (p.reason === 'destination_occupied' || p.reason === 'destination_conflict')) {
          const q = typeof p.q === 'number' ? p.q : p.detail?.q;
          const r = typeof p.r === 'number' ? p.r : p.detail?.r;
          if (typeof q === 'number' && typeof r === 'number') {
            if (!mem.arrivalFails) mem.arrivalFails = new Map();
            mem.arrivalFails.set(`${q},${r}`, { q, r, round: mem.evRound, occ: p.reason === 'destination_occupied' });
          }
        }
        break;
      }
      case 'control_point_captured':
        if (typeof p.owner === 'string') {
          mem.capturesByPid.set(p.owner, (mem.capturesByPid.get(p.owner) ?? 0) + 1);
          mem.lastCaptureRoundByPid.set(p.owner, mem.evRound);
        }
        break;
      case 'attack':
        if (p.targetKind === 'headquarters' && p.hit !== false) {
          const hq = Object.values(view.headquarters ?? {}).find(h => h.id === p.targetId);
          const targetOwner = hq?.owner ?? null;
          const attackerOwner = typeof p.owner === 'string' ? p.owner : null;
          if (attackerOwner && attackerOwner !== targetOwner) {
            mem.hqHitsAnyFrom.set(attackerOwner, (mem.hqHitsAnyFrom.get(attackerOwner) ?? 0) + 1);
            if (targetOwner === mem.owner) {
              mem.hqDamageFrom.set(attackerOwner, (mem.hqDamageFrom.get(attackerOwner) ?? 0) + (p.damage ?? 0));
            }
          } else if (!attackerOwner && targetOwner === mem.owner) {
            mem.hqDamageFrom.set('unknown', (mem.hqDamageFrom.get('unknown') ?? 0) + (p.damage ?? 0));
          }
          if (targetOwner === mem.owner) {
            const rNum = Number.isFinite(p.roundNumber) ? p.roundNumber : mem.evRound;
            const hpLost = Number.isFinite(p.actualDamage) ? p.actualDamage : (p.damage ?? 0);
            mem.hqDmgByRound.set(rNum, (mem.hqDmgByRound.get(rNum) ?? 0) + hpLost);
          }
        }
        break;
      default:
        break;
    }
  }
  mem.lastEventIndex = events.length;
}

function computeEventRounds(view) {
  const events = view.events ?? [];
  const rounds = new Array(events.length).fill(1);
  let cur = 1;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const p = e?.payload ?? {};
    if (Number.isFinite(p.roundNumber)) cur = p.roundNumber;
    rounds[i] = cur;
  }
  return rounds;
}

function getPlayerSpawnSlot(config, view, pid) {
  const slotId = view.players?.[pid]?.spawnSlotId;
  let slot = (config.spawnSlots ?? []).find(s => s.id === slotId);
  if (!slot) {
    const layoutIds = config.layouts?.[String(Object.keys(view.players ?? {}).length)] ?? [];
    const idx = view.players?.[pid]?.turnOrder;
    if (Number.isInteger(idx) && layoutIds[idx]) slot = (config.spawnSlots ?? []).find(s => s.id === layoutIds[idx]);
  }
  return slot ?? null;
}

function recordDeployedUnit(mem, pid, unitId, cost, spawnKey) {
  if (spawnKey || mem.spawnBoundUnitIds.has(unitId)) return;
  let m = mem.deployedCostByPid.get(pid);
  if (!m) { m = new Map(); mem.deployedCostByPid.set(pid, m); }
  m.set(unitId, cost);
}

function ledgerDeployedCost(mem, pid) {
  const m = mem.deployedCostByPid.get(pid);
  if (!m) return 0;
  let sum = 0;
  for (const c of m.values()) sum += c;
  return sum;
}

export function buildBelief(view, owner, board) {
  const round = view.turn?.roundNumber ?? 1;
  const config = view.config;
  const mem = getMem(view.id ?? 'anon', owner);
  const revealed = Boolean(view.fog?.revealed);

  scanDisclosedEvents(view, mem);
  const eventRounds = computeEventRounds(view);

  const units = (view.units ?? []).filter(u => u && u.alive !== false);
  const ownUnits = units.filter(u => u.owner === owner);
  const visibleEnemies = units.filter(u => u.owner !== owner);
  const enemyPids = Object.keys(view.players ?? {}).filter(pid => pid !== owner && view.players[pid]?.status === 'active');
  const frame = makeSeatFrame(board, view.headquarters?.[owner] ?? null);
  // enemyPids 按「敌方 HQ 在本座位局部整数 frame 下的坐标键」排序：不依赖 players 键序（player_a/b/c 标签），
  // 保证情景策略指派 p 下标与 ghostTracks 的抽样 salt 在座位轮换/旋转下严格等变。
  enemyPids.sort((a, b) => {
    const ha = view.headquarters?.[a] ?? { q: 0, r: 0 }, hb = view.headquarters?.[b] ?? { q: 0, r: 0 };
    return compareFramePos(frame, ha.q, ha.r, hb.q, hb.r);
  });
  const allPlayerIds = Object.keys(view.players ?? {});
  const cps = view.controlPoints ?? [];

  const visibleMask = new Uint8Array(board.n);
  if (revealed) visibleMask.fill(1);
  else {
    for (const s of view.fog?.visibleCells ?? []) {
      const idx = board.keyToIdx.get(s);
      if (idx !== undefined) visibleMask[idx] = 1;
    }
  }
  const occupiedMask = new Uint8Array(board.n);
  for (const u of units) { const idx = board.idxAt(u.q, u.r); if (idx >= 0) occupiedMask[idx] = 1; }
  for (const hq of Object.values(view.headquarters ?? {})) {
    if (hq && hq.alive !== false && (hq.hp ?? 0) > 0) { const idx = board.idxAt(hq.q, hq.r); if (idx >= 0) occupiedMask[idx] = 1; }
  }

  const ownHq = view.headquarters?.[owner] ?? null;
  const isNewRoundForMem = mem.lastRound !== round;
  const curOwnHqHp = ownHq?.hp ?? 0;
  const ownHqHpDrop = (isNewRoundForMem && mem.lastOwnHqHp !== null) ? Math.max(0, mem.lastOwnHqHp - curOwnHqHp) : 0;
  if (isNewRoundForMem) {
    mem.lastOwnHqHp = curOwnHqHp;
    const rawDmg = Math.max(mem.hqDmgByRound.get(round - 1) ?? 0, ownHqHpDrop);
    mem.hqBleedEma = (mem.hqBleedEma ?? 0) * 0.35 + rawDmg;
    mem.hqRawDmgLastRound = rawDmg;
  }

  // 通用战略吸引权重与逐格停留概率（据点驻守：占住据点的单位倾向原地留守吃流量与收入，不轻易游荡离开）
  const pullWeights = new Float32Array(board.n);
  const stayProbs = new Float32Array(board.n).fill(0.28);
  const cpCells = new Set(cps.map(cp => `${cp.q},${cp.r}`));
  for (let i = 0; i < board.n; i++) {
    if (board.baseTerrain[i] !== 0) continue;
    let w = 0.2;
    for (const cp of cps) {
      const d = hexDist({ q: board.qArr[i], r: board.rArr[i] }, cp);
      if (cp.owner === null || cp.owner === undefined) w += 2.2 / (1 + d);
      else w += 0.8 / (1 + d);
    }
    pullWeights[i] = w;
    if (cpCells.has(`${board.qArr[i]},${board.rArr[i]}`)) stayProbs[i] = 0.78;
  }

  if (isNewRoundForMem) {
    mem.lastRound = round;

    // 初始化出生槽先验（第一轮生成；内存重建且轮次 <=2 时若尚未实例化也生成并立即按可见/残影绑定）
    if ((round === 1 || mem.boundSpawnKeys.size === 0) && mem.spawnInitDone !== true) {
      if (round <= 2) {
        for (const pid of Object.keys(view.players ?? {})) {
          if (pid === owner || view.players[pid]?.status !== 'active') continue;
          const slot = getPlayerSpawnSlot(config, view, pid);
          if (!slot?.startingUnits) continue;
          slot.startingUnits.forEach((su, idx) => {
            const spawnKey = `spawn:${pid}:${idx}`;
            if (mem.boundSpawnKeys.has(spawnKey)) return;
            mem.boundSpawnKeys.add(spawnKey);
            // 若当前（round 1）就在初始位置可见，则直接绑定真实 unitId
            const visMatch = visibleEnemies.find(u => u.owner === pid && u.type === su.type && u.q === su.q && u.r === su.r);
            const spec = specOf(config, su.type);
            const dist = new Float32Array(board.n);
            const ci = board.idxAt(su.q, su.r);
            if (ci >= 0) dist[ci] = 1;
            if (visMatch) {
              const t = newTrack(mem, {
                key: `unit:${visMatch.id}`, unitId: visMatch.id, owner: pid, type: su.type,
                hp: visMatch.hp, maxHp: visMatch.maxHp, weight: 1, seenRound: round,
                lastQ: su.q, lastR: su.r, dist, cost: spec.cost ?? 50, spawnKey,
              });
              mem.spawnBoundUnitIds.add(visMatch.id);
              mem.spawnTrackBySpawnKey.set(spawnKey, t);
            } else {
              const t = newTrack(mem, {
                key: spawnKey, unitId: null, owner: pid, type: su.type, hp: spec.hp, maxHp: spec.hp,
                weight: 1, seenRound: round, lastQ: su.q, lastR: su.r, dist,
                isSpawnPrior: true, cost: spec.cost ?? 50, spawnKey,
              });
              mem.spawnTrackBySpawnKey.set(spawnKey, t);
            }
          });
        }
      }
      mem.spawnInitDone = true;
    }

    // 淘汰玩家与已知死亡先清零
    for (const t of mem.tracks.values()) {
      if (view.players?.[t.owner]?.status !== 'active') t.weight = 0;
      if (t.unitId && mem.deadUnitIds.has(t.unitId)) t.weight = 0;
    }

    // 合并 lastSeen
    const rawSightings = Array.isArray(view.fog?.lastSeen)
      ? view.fog.lastSeen
      : Object.values(view.fog?.lastSeen?.[owner] ?? {});
    const seenThisRoundIds = new Set();
    for (const s of rawSightings) {
      if (!s || s.owner === owner || !s.unitId || mem.deadUnitIds.has(s.unitId)) continue;
      if (view.players?.[s.owner]?.status !== 'active') continue;
      const sr = s.seenRound ?? round;
      seenThisRoundIds.add(s.unitId);
      let t = [...mem.tracks.values()].find(x => x.unitId === s.unitId);
      if (!t) {
        // 尝试匹配未绑定的 spawn 先验（按类型与距离合理上限）
        let candidate = null;
        for (const cand of mem.tracks.values()) {
          if (!cand.isSpawnPrior || cand.unitId !== null || cand.owner !== s.owner || cand.type !== s.type) continue;
          const d = hexDist({ q: cand.lastQ, r: cand.lastR }, s);
          const moveR = specOf(config, s.type).moveRange ?? 2;
          if (d <= moveR * Math.max(1, round - 1) + 2) {
            if (!candidate || d < hexDist({ q: candidate.lastQ, r: candidate.lastR }, s)) candidate = cand;
          }
        }
        if (candidate) {
          mem.tracks.delete(candidate.key);
          candidate.unitId = s.unitId;
          candidate.key = `unit:${s.unitId}`;
          candidate.isSpawnPrior = false;
          candidate.hp = s.hp ?? candidate.hp;
          candidate.maxHp = s.maxHp ?? candidate.maxHp;
          candidate.seenRound = sr;
          candidate.lastQ = s.q; candidate.lastR = s.r;
          candidate.dist = new Float32Array(board.n);
          const ci = board.idxAt(s.q, s.r);
          if (ci >= 0) candidate.dist[ci] = 1;
          t = candidate;
          mem.tracks.set(t.key, t);
          if (candidate.spawnKey) mem.spawnBoundUnitIds.add(s.unitId);
        } else {
          const spec = specOf(config, s.type);
          const dist = new Float32Array(board.n);
          const ci = board.idxAt(s.q, s.r);
          if (ci >= 0) dist[ci] = 1;
          t = newTrack(mem, {
            key: `unit:${s.unitId}`, unitId: s.unitId, owner: s.owner, type: s.type,
            hp: s.hp ?? spec.hp, maxHp: s.maxHp ?? spec.hp, weight: 1,
            seenRound: sr, lastQ: s.q, lastR: s.r, dist, cost: s.cost ?? spec.cost ?? 50,
          });
          // 第一轮或紧贴初始位置的残影极可能是初始编制；在开局前 2 轮若恰在 spawn 起始格上则标记为初始单位
          const slot = getPlayerSpawnSlot(config, view, s.owner);
          const atSpawnStart = round <= 2 && slot?.startingUnits?.some(su => su.type === s.type && su.q === s.q && su.r === s.r);
          if (atSpawnStart) {
            mem.spawnBoundUnitIds.add(s.unitId);
            const spawnIdx = slot.startingUnits.findIndex(su => su.type === s.type && su.q === s.q && su.r === s.r);
            t.spawnKey = `spawn:${s.owner}:${spawnIdx}`;
            t.isSpawnPrior = false;
          } else {
            recordDeployedUnit(mem, s.owner, s.unitId, t.cost, null);
          }
        }
      } else if (sr >= t.seenRound) {
        // 若旧轨迹本轮已扩散过而收到更新鲜残影，重置到残影位置
        t.seenRound = sr;
        t.lastQ = s.q; t.lastR = s.r;
        t.hp = s.hp ?? t.hp;
        t.maxHp = s.maxHp ?? t.maxHp;
        t.dist = new Float32Array(board.n);
        const ci = board.idxAt(s.q, s.r);
        if (ci >= 0) t.dist[ci] = 1;
        t.lastDiffusedRound = round;
      }
    }

    // 合并当前可见敌军（位置精确）
    for (const u of visibleEnemies) {
      if (mem.deadUnitIds.has(u.id)) continue;
      seenThisRoundIds.add(u.id);
      let t = [...mem.tracks.values()].find(x => x.unitId === u.id);
      const dist = new Float32Array(board.n);
      const ci = board.idxAt(u.q, u.r);
      if (ci >= 0) dist[ci] = 1;
      if (!t) {
        let candidate = null;
        for (const cand of mem.tracks.values()) {
          if (!cand.isSpawnPrior || cand.unitId !== null || cand.owner !== u.owner || cand.type !== u.type) continue;
          const d = hexDist({ q: cand.lastQ, r: cand.lastR }, u);
          if (d <= (specOf(config, u.type).moveRange ?? 2) * Math.max(1, round - 1) + 2) {
            if (!candidate || d < hexDist({ q: candidate.lastQ, r: candidate.lastR }, u)) candidate = cand;
          }
        }
        const spec = specOf(config, u.type);
        if (candidate) {
          mem.tracks.delete(candidate.key);
          candidate.unitId = u.id; candidate.key = `unit:${u.id}`;
          candidate.isSpawnPrior = false;
          candidate.type = u.type; candidate.hp = u.hp; candidate.maxHp = u.maxHp;
          candidate.seenRound = round; candidate.lastQ = u.q; candidate.lastR = u.r;
          candidate.dist = dist; candidate.weight = 1; candidate.lastDiffusedRound = round;
          candidate.cost = u.cost ?? spec.cost ?? 50;
          t = candidate;
          mem.tracks.set(t.key, t);
          if (candidate.spawnKey) mem.spawnBoundUnitIds.add(u.id);
        } else {
          t = newTrack(mem, {
            key: `unit:${u.id}`, unitId: u.id, owner: u.owner, type: u.type,
            hp: u.hp, maxHp: u.maxHp, weight: 1, seenRound: round,
            lastQ: u.q, lastR: u.r, dist, cost: u.cost ?? spec.cost ?? 50,
          });
          const slot = getPlayerSpawnSlot(config, view, u.owner);
          const atSpawnStart = round <= 2 && slot?.startingUnits?.some(su => su.type === u.type && su.q === u.q && su.r === u.r);
          if (atSpawnStart) mem.spawnBoundUnitIds.add(u.id);
          else recordDeployedUnit(mem, u.owner, u.id, t.cost, null);
        }
      } else {
        t.type = u.type; t.hp = u.hp; t.maxHp = u.maxHp;
        t.seenRound = round; t.lastQ = u.q; t.lastR = u.r;
        t.cost = u.cost ?? t.cost;
        t.dist = dist; t.weight = 1; t.lastDiffusedRound = round;
      }
      t.isSpawnPrior = false;
    }

    // 对所有本轮未见到的轨迹做时间扩散（已见过的上面已刷新 lastDiffusedRound=round）
    for (const t of mem.tracks.values()) {
      if (t.weight <= 0) continue;
      if (t.lastDiffusedRound === round && t.seenRound === round) continue;
      const spec = specOf(config, t.type);
      const sinceDiff = Math.max(1, round - (t.lastDiffusedRound ?? round - 1));
      // 贴近我方 HQ 的残影多为在射程内蹲点轰 HQ 的敌单位，停留率调高（别一轮就均匀摊到邻域远处）
      const anchorDToOwnHq = ownHq ? hexDist({ q: t.lastQ, r: t.lastR }, ownHq) : 99;
      const baseStay = anchorDToOwnHq <= 5 ? 0.58 : 0.3;
      t.dist = diffuseDistribution(board, t.dist, spec.moveRange ?? 2, Math.min(4, sinceDiff), pullWeights, stayProbs, baseStay);
      t.lastDiffusedRound = round;
      const age = Math.max(0, round - 1 - (t.seenRound ?? round - 1));
      if (age >= 1 && !t.isSpawnPrior) t.weight = Math.max(0.08, t.weight * Math.pow(0.93, Math.min(age, 12)));
    }

    for (const [k, t] of [...mem.tracks.entries()]) {
      if (t.weight <= 0) mem.tracks.delete(k);
    }
  }

  // 每轮空间约束（同轮多次 decide 只需重跑轻量过滤，因为 planning 阶段棋盘不动）
  const validHiddenMask = new Uint8Array(board.n);
  for (let i = 0; i < board.n; i++) {
    validHiddenMask[i] = board.baseTerrain[i] === 0 && !visibleMask[i] && !occupiedMask[i] ? 1 : 0;
  }

  const activeTracks = [];
  const visibleTracks = [];
  for (const t of mem.tracks.values()) {
    if (t.weight <= 0 || t.isGhost || t.isConfirmed) continue;
    if (view.players?.[t.owner]?.status !== 'active') continue;
    if (revealed) continue;
    const visUnit = t.unitId ? visibleEnemies.find(u => u.id === t.unitId) : null;
    if (visUnit) {
      t.hp = visUnit.hp; t.lastQ = visUnit.q; t.lastR = visUnit.r;
      t.dist = new Float32Array(board.n);
      const ci = board.idxAt(visUnit.q, visUnit.r);
      if (ci >= 0) t.dist[ci] = 1;
      visibleTracks.push(t);
    } else {
      // 若 lastSeen 锚点格当前可见但单位不在 → 它已离开，强制额外扩散一次（复制副本不破坏原记忆）
      const anchorIdx = board.idxAt(t.lastQ, t.lastR);
      let dist = t.dist;
      if (anchorIdx >= 0 && visibleMask[anchorIdx] && dist[anchorIdx] > 0.05) {
        const spec = specOf(config, t.type);
        const dHq = ownHq ? hexDist({ q: t.lastQ, r: t.lastR }, ownHq) : 99;
        dist = diffuseDistribution(board, dist, spec.moveRange ?? 2, 1, pullWeights, stayProbs, dHq <= 5 ? 0.55 : 0.3);
      }
      dist = Float32Array.from(dist);
      const ok = sanitizeAndNormalize(dist, validHiddenMask);
      if (ok <= 0 && anchorIdx >= 0) {
        const spec = specOf(config, t.type);
        const wide = new Float32Array(board.n);
        for (const j of reachableCellIndices(board, board.baseTerrain, anchorIdx, (spec.moveRange ?? 2) * 3)) wide[j] = 1;
        if (sanitizeAndNormalize(wide, validHiddenMask) > 0) dist = wide;
        else continue;
      }
      if (ok > 0 || sanitizeAndNormalize(dist, validHiddenMask) > 0) {
        activeTracks.push({ ...t, dist });
      }
    }
  }
  // activeTracks 规范排序：按等变 frame 位置键 + seenRound + type（绝不依赖 UUID 字符串或 Map 插入顺序），
  // 使后续情景抽样的 salt 顺序与 confirmedTracks 匹配替换顺序严格等变。
  activeTracks.sort((a, b) => {
    const c = compareFramePos(frame, a.lastQ, a.lastR, b.lastQ, b.lastR);
    if (c !== 0) return c;
    if (a.seenRound !== b.seenRound) return (a.seenRound ?? 0) - (b.seenRound ?? 0);
    return a.type < b.type ? -1 : a.type > b.type ? 1 : 0;
  });

  if (revealed) {
    for (const u of visibleEnemies) {
      const dist = new Float32Array(board.n);
      const ci = board.idxAt(u.q, u.r);
      if (ci >= 0) dist[ci] = 1;
      visibleTracks.push({
        key: `unit:${u.id}`, unitId: u.id, owner: u.owner, type: u.type, hp: u.hp, maxHp: u.maxHp,
        weight: 1, dist, cost: u.cost ?? specOf(config, u.type).cost ?? 50, lastQ: u.q, lastR: u.r, seenRound: round,
      });
    }
  }

  // 刚发生的敌方占点 → 精确隐藏站位事实（每轮重建）
  const confirmedTracks = [];
  if (!revealed) {
    const events = view.events ?? [];
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      // 遇到上一轮 round_start 之前的记录即可停止（roundNumber 标注足够判断）
      if (eventRounds[i] < round - 1) break;
      if (e.type !== 'control_point_captured') continue;
      if (eventRounds[i] !== round - 1) continue;
      const pid = e.payload?.owner;
      const pointId = e.payload?.pointId;
      if (!pid || pid === owner || view.players?.[pid]?.status !== 'active') continue;
      const cp = cps.find(c => c.id === pointId);
      if (!cp || cp.owner !== pid) continue;
      const ci = board.idxAt(cp.q, cp.r);
      if (ci < 0 || visibleMask[ci] || occupiedMask[ci]) continue;
      if (confirmedTracks.some(t => t.q === cp.q && t.r === cp.r)) continue;
      // 若该格上已有 activeTrack 覆盖，把它的质量集中到该格并标为 confirmed 位置事实
      let existing = activeTracks.find(t => t.dist[ci] > 0.2 && t.owner === pid);
      const capType = existing ? existing.type : pickLikelyCaptureType(config, mem, pid);
      const spec = specOf(config, capType);
      const dist = new Float32Array(board.n);
      dist[ci] = 1;
      confirmedTracks.push({
        key: `confirmed:${cp.id}`, unitId: existing?.unitId ?? null, owner: pid, type: capType,
        hp: existing ? existing.hp : Math.round(spec.hp * 0.85), maxHp: spec.hp, weight: 1, dist,
        q: cp.q, r: cp.r, lastQ: cp.q, lastR: cp.r, seenRound: round, isConfirmed: true,
        cost: spec.cost ?? 50,
      });
      if (existing) {
        const idx = activeTracks.indexOf(existing);
        if (idx >= 0) activeTracks.splice(idx, 1); // 用精确 confirmed 取代模糊 track，避免重复计同一个单位
      }
    }
  }
  confirmedTracks.sort((a, b) => {
    const c = compareFramePos(frame, a.q, a.r, b.q, b.r);
    return c !== 0 ? c : (a.type < b.type ? -1 : a.type > b.type ? 1 : 0);
  });

  const oppModels = {};
  for (const pid of enemyPids) {
    oppModels[pid] = estimateOpponentModel(view, mem, pid, owner, visibleEnemies, activeTracks, round);
  }

  // 幽灵增援（未入账补给支出）
  const ghostTracks = [];
  if (!revealed) {
    const avgCost = averageUnitCost(config);
    for (const pid of enemyPids) {
      const gained = (config.balance?.startingSupplies ?? 120) + (mem.incomeSum.get(pid) ?? 0) + (mem.comebackSum.get(pid) ?? 0);
      const curSup = view.resources?.[pid]?.supplies ?? 0;
      const totalDeploySpend = Math.max(0, gained - curSup);
      const knownDeployedSpend = ledgerDeployedCost(mem, pid);
      const unattributed = Math.max(0, totalDeploySpend - knownDeployedSpend);
      if (unattributed < avgCost * 0.35) continue;

      const typeMix = buildTypeMixForEnemy(config, oppModels[pid]?.weights);
      const rawUnits = unattributed / avgCost;
      const expectedAliveUnseen = Math.min(8, rawUnits * 0.62);
      if (expectedAliveUnseen < 0.12) continue;

      const nGhost = expectedAliveUnseen >= 2.0 ? 3 : expectedAliveUnseen >= 0.9 ? 2 : 1;
      const origins = [];
      const eHq = view.headquarters?.[pid];
      if (eHq && eHq.alive !== false && config.balance?.deployFromHq !== false) origins.push({ q: eHq.q, r: eHq.r, w: 1.3 });
      for (const cp of cps) {
        if (cp.owner === pid) {
          const ct = config.balance?.controlPointTypes?.[cp.kind];
          if (ct?.canDeploy !== false) origins.push({ q: cp.q, r: cp.r, w: 1.0 });
        }
      }
      if (!origins.length) continue;
      const originMass = new Float32Array(board.n);
      for (const o of origins) {
        for (const d of DIRS) {
          const idx = board.idxAt(o.q + d.q, o.r + d.r);
          if (idx >= 0) originMass[idx] += o.w;
        }
      }
      const plainMask = new Uint8Array(board.n).map((_, i) => (board.baseTerrain[i] === 0 ? 1 : 0));
      sanitizeAndNormalize(originMass, plainMask);
      const diffusedGhost = diffuseDistribution(board, originMass, 3, 2, pullWeights, stayProbs);
      const perGhost = expectedAliveUnseen / nGhost;
      const typesSorted = Object.entries(typeMix).sort((a, b) => b[1] - a[1]);
      for (let g = 0; g < nGhost; g++) {
        const pickType = typesSorted[g % typesSorted.length][0];
        const spec = specOf(config, pickType);
        const d = Float32Array.from(diffusedGhost);
        if (sanitizeAndNormalize(d, validHiddenMask) <= 0) continue;
        ghostTracks.push({
          key: `ghost:${pid}:${g}`, unitId: null, owner: pid, type: pickType,
          typeMix, hp: spec.hp, maxHp: spec.hp, weight: perGhost, dist: d,
          lastQ: origins[0].q, lastR: origins[0].r, seenRound: round, isGhost: true, cost: avgCost,
        });
      }
    }
  }

  // 敌方视野外据点的驻守先验（guardTracks）：公开 CP 归属 + 对手策略控制/防守权重给出「守军蹲点」期望质量。
  // 若该 CP 附近已有具体追踪轨迹覆盖（或刚生成 confirmed 轨迹）则扣减/跳过，避免把同一个已知守军重复计两次。
  const guardTracks = [];
  if (!revealed) {
    for (const pid of enemyPids) {
      const wm = oppModels[pid]?.weights ?? uniformPolicyWeights();
      const guardTendency = 0.30 + (wm.objective ?? 0) * 0.55 + (wm.turtle ?? 0) * 0.55; // 0.30 ~ 0.9
      for (const cp of cps) {
        if (cp.owner !== pid) continue;
        const cpi = board.idxAt(cp.q, cp.r);
        if (cpi < 0 || visibleMask[cpi] || occupiedMask[cpi]) continue;
        // 已有轨迹在该 CP 格上的概率质量
        let alreadyHere = 0;
        for (const t of activeTracks) if (t.owner === pid) alreadyHere += (t.dist[cpi] || 0) * t.weight;
        for (const t of confirmedTracks) if (t.owner === pid) alreadyHere += (t.dist[cpi] || 0);
        const pDef = Math.max(0, Math.min(0.85, guardTendency) - alreadyHere);
        if (pDef < 0.12) continue;

        // 70% 在 CP 格本身，30% 分散到邻近未可见 plain 格（守军也可能在点旁一格开火位）
        const dist = new Float32Array(board.n);
        dist[cpi] = 0.70;
        const nbrPlain = [];
        for (const d of DIRS) {
          const ni = board.idxAt(cp.q + d.q, cp.r + d.r);
          if (ni >= 0 && board.baseTerrain[ni] === 0 && !visibleMask[ni] && !occupiedMask[ni]) nbrPlain.push(ni);
        }
        for (const ni of nbrPlain) dist[ni] += 0.30 / Math.max(1, nbrPlain.length);
        if (!nbrPlain.length) { dist[cpi] = 1; }
        if (sanitizeAndNormalize(dist, validHiddenMask) <= 0) continue;
        // 代表兵种：该地图可占点兵种中最可能的步兵/侦察（守点必为 canCapture 单位！）
        const capType = pickLikelyCaptureType(config, mem, pid);
        const spec = specOf(config, capType);
        guardTracks.push({
          key: `guard:${cp.id}`, unitId: null, owner: pid, type: capType,
          hp: spec.hp, maxHp: spec.hp, weight: pDef, dist,
          lastQ: cp.q, lastR: cp.r, seenRound: round, isGuard: true, cost: spec.cost ?? 50,
        });
      }
    }
  }
  guardTracks.sort((a, b) => compareFramePos(frame, a.lastQ, a.lastR, b.lastQ, b.lastR));

  // HQ 隐形攻击者后验（hqBleedTracks）：HQ 上一轮掉血/受击，而周围潜在开火格当前不在本人视野内时，
  // 说明有攻击者蹲在盲区持续消耗 HQ。把扣掉已有 activeTracks 覆盖后的“未解释 HQ 伤害”折算成概率轨迹，
  // 位置只落在能合法瞄准 HQ（canHit）或 HQ 邻域的非可见 plain 格，抽样兵种用可打 HQ 的兵种混合。
  const hqBleedTracks = [];
  if (!revealed && ownHq && ownHq.alive !== false && (ownHq.hp ?? 0) > 0 && enemyPids.length) {
    const hqCi = board.idxAt(ownHq.q, ownHq.r);
    const rawDmg = Math.max(mem.hqRawDmgLastRound ?? 0, mem.hqDmgByRound.get(round - 1) ?? 0);
    const ema = mem.hqBleedEma ?? 0;
    if (hqCi >= 0 && (rawDmg >= 4 || ema >= 5)) {
      // 各兵种命中 HQ 的能力矩阵与抽样混合权重
      const typeHitList = [];
      for (const ty of Object.keys(config.units ?? {}).sort()) {
        const spec = specOf(config, ty);
        if ((spec.attack ?? 0) < 12) continue;
        const at = getAimTable(board, ty, config);
        let cnt = 0;
        for (let i = 0; i < board.n; i++) if (validHiddenMask[i] && at.canHit[i * board.n + hqCi]) cnt++;
        if (cnt > 0) typeHitList.push({ type: ty, spec, canHit: at.canHit, cnt });
      }
      if (typeHitList.length) {
        const ringWeight = new Float32Array(board.n);
        let ringSum = 0;
        for (let i = 0; i < board.n; i++) {
          if (!validHiddenMask[i]) continue;
          let w = 0;
          for (const th of typeHitList) if (th.canHit[i * board.n + hqCi]) w += 1;
          const dHq = hexDist({ q: board.qArr[i], r: board.rArr[i] }, ownHq);
          if (w === 0 && dHq <= 2) w = 0.18; // 正在 HQ 周边机动寻找射界的敌单位
          if (w <= 0) continue;
          const val = w / (1 + 0.16 * dHq);
          ringWeight[i] = val;
          ringSum += val;
        }
        if (ringSum > 0) {
          for (let i = 0; i < board.n; i++) ringWeight[i] /= ringSum;
          // 已有具体轨迹覆盖在 HQ 开火环上的概率质量（避免与 activeTracks 重复计数）
          let existingOnRing = 0;
          for (const t of activeTracks) {
            for (let i = 0; i < board.n; i++) if (ringWeight[i] > 0.004) existingOnRing += t.dist[i] * t.weight * Math.min(1, ringWeight[i] * 12);
          }
          // 当前可见的敌军若本就在 HQ 开火环上，已经能解释 HQ 掉血且已在情景世界中——不再额外脑补隐形攻击者
          let visibleOnRing = 0;
          for (const u of visibleEnemies) {
            const uci = board.idxAt(u.q, u.r);
            if (uci >= 0 && ringWeight[uci] > 0.002) visibleOnRing += 1;
          }
          const signalMass = Math.min(2.5, Math.max(0.45, (ema * 0.6 + rawDmg * 0.4) / 15));
          const floorMass = rawDmg >= 4 && visibleOnRing === 0 ? 0.3 : 0;
          const extraMass = Math.min(1.8, Math.max(floorMass, signalMass - existingOnRing * 0.85 - visibleOnRing));
          if (extraMass > 0.12) {
            // 归因到最可能的敌手 pid（附近有轨迹者/激进模型/最近敌 HQ 加权，等变 tie-break）
            let bestPid = enemyPids[0], bestPidScore = -Infinity;
            for (const pid of enemyPids) {
              let nearT = 0;
              for (const t of activeTracks) if (t.owner === pid && hexDist({ q: t.lastQ, r: t.lastR }, ownHq) <= 6) nearT += t.weight;
              const wm = oppModels[pid]?.weights ?? {};
              const ehq = view.headquarters?.[pid];
              const dHq = ehq ? hexDist({ q: ehq.q, r: ehq.r }, ownHq) : 40;
              const f = frame(ehq?.q ?? ownHq.q, ehq?.r ?? ownHq.r);
              const sc = nearT * 1.4 + (wm.rush ?? 0) * 0.6 - dHq * 0.03 - f.inner * 1e-6;
              if (sc > bestPidScore) { bestPidScore = sc; bestPid = pid; }
            }
            // typeMix 按各兵种对 HQ 火力环的覆盖数与基础占比加权
            const typeMix = {};
            let mixSum = 0;
            for (const th of typeHitList) {
              const baseShare = th.type === 'infantry' ? 1.3 : th.type === 'scout' ? 1.1 : th.type === 'ranger' ? 1.0 : 0.55;
              const v = baseShare * Math.min(12, th.cnt) / 12;
              typeMix[th.type] = v;
              mixSum += v;
            }
            for (const k of Object.keys(typeMix)) typeMix[k] /= Math.max(1e-6, mixSum);
            const sortedMix = Object.entries(typeMix).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
            const mainType = sortedMix[0][0];
            const spec = specOf(config, mainType);
            const w0 = Math.min(0.96, extraMass >= 1 ? 0.94 : extraMass);
            const w1 = extraMass > 1 ? Math.min(0.85, extraMass - 1) : 0;
            const weights = w1 > 0.1 ? [w0, w1] : [w0];
            for (let b = 0; b < weights.length; b++) {
              hqBleedTracks.push({
                key: `hqbleed:${b}`, unitId: null, owner: bestPid, type: mainType, typeMix,
                hp: spec.hp, maxHp: spec.hp, weight: weights[b], dist: Float32Array.from(ringWeight),
                lastQ: ownHq.q, lastR: ownHq.r, seenRound: round - 1, isHqBleed: true, cost: spec.cost ?? 50,
              });
            }
          }
        }
      }
    }
  }

  // 预计算每条轨迹的等变候选顺序（整数 inner/norm/|wedge| 键，一次排序供所有情景二分抽样）
  const allHiddenTracks = [...activeTracks, ...confirmedTracks, ...ghostTracks, ...guardTracks, ...hqBleedTracks];
  for (const t of allHiddenTracks) {
    const cands = [];
    for (let i = 0; i < board.n; i++) if (t.dist[i] > 1e-5) cands.push(i);
    cands.sort((a, b) => {
      const fa = frame(board.qArr[a], board.rArr[a]);
      const fb = frame(board.qArr[b], board.rArr[b]);
      if (fb.inner !== fa.inner) return fb.inner - fa.inner;
      if (fa.norm !== fb.norm) return fa.norm - fb.norm;
      const aw = Math.abs(fa.wedge), bw = Math.abs(fb.wedge);
      if (aw !== bw) return aw - bw;
      return fa.wedge - fb.wedge;
    });
    t._sampleCands = cands.slice(0, 96);
    t._sampleCum = new Float64Array(t._sampleCands.length);
    let acc = 0;
    for (let k = 0; k < t._sampleCands.length; k++) {
      acc += t.dist[t._sampleCands[k]];
      t._sampleCum[k] = acc;
    }
  }

  // 汇总隐藏概率场与隐藏威胁场
  const hiddenPresence = new Float32Array(board.n);
  const hiddenPresenceByOwner = new Map();
  const threatFieldHidden = new Float32Array(board.n);
  const threatTableByType = new Map();
  for (const ty of Object.keys(config.units ?? {})) threatTableByType.set(ty, getThreatTable(board, config, ty));

  // 先按兵种聚合概率密度，再对聚合密度超阈值的源格统一累加威胁——
  // 避免每条扩散轨迹各自触发数百个懒威胁行构建导致首轮信念计算超时。
  const densityByType = new Map();
  for (const ty of Object.keys(config.units ?? {})) densityByType.set(ty, new Float32Array(board.n));

  for (const t of allHiddenTracks) {
    const w = t.weight;
    if (w <= 0) continue;
    let byO = hiddenPresenceByOwner.get(t.owner);
    if (!byO) { byO = new Float32Array(board.n); hiddenPresenceByOwner.set(t.owner, byO); }
    const dType = densityByType.get(t.type);
    const typeScale = t.isGhost ? 0.75 : t.isHqBleed ? 0.4 : 1.0;
    for (let i = 0; i < board.n; i++) {
      const m = t.dist[i] * w;
      if (m > 0) {
        hiddenPresence[i] += m;
        byO[i] += m;
        if (dType) dType[i] += m * typeScale;
      }
    }
  }

  for (const [ty, dType] of densityByType) {
    const tt = threatTableByType.get(ty);
    if (!tt) continue;
    for (let i = 0; i < board.n; i++) {
      const mass = dType[i];
      if (mass <= 0.015) continue; // 忽略微末长尾，控制懒行计算数量与耗时
      const lst = tt.list(i);
      for (let k = 0; k < lst.length; k += 2) threatFieldHidden[lst[k]] += lst[k + 1] * mass;
    }
  }

  // 本人近期到达失败的短期记忆（来自下发给本人的 action_failed）：残影置信加权与 planner 避让提示
  const arrivalFailRound = new Int32Array(board.n).fill(-999);
  if (mem.arrivalFails) {
    for (const f of mem.arrivalFails.values()) {
      const age = round - f.round;
      if (age < 0 || age > 3) continue;
      const ci = board.idxAt(f.q, f.r);
      if (ci < 0 || visibleMask[ci]) continue;
      arrivalFailRound[ci] = f.round;
      if (f.occ) hiddenPresence[ci] += 0.45 * (1 - age * 0.25);
    }
  }

  const threatFieldVisible = new Float32Array(board.n);
  for (const u of visibleEnemies) {
    const tt = threatTableByType.get(u.type);
    const ci = board.idxAt(u.q, u.r);
    if (!tt || ci < 0) continue;
    const lst = tt.list(ci);
    for (let k = 0; k < lst.length; k += 2) threatFieldVisible[lst[k]] += lst[k + 1];
  }

  // 防空反综合警戒度（0..2.5）：供候选盲射评分识别 HQ 周边盲射的额外战略价值
  let hqAlert = Math.min(1.8, hqBleedTracks.reduce((s, t) => s + t.weight, 0));
  if (ownHq && ownHq.alive !== false && (ownHq.hp ?? 0) > 0) {
    for (const t of activeTracks) {
      if (hexDist({ q: t.lastQ, r: t.lastR }, ownHq) <= 5) hqAlert += t.weight * 0.5;
    }
    for (const u of visibleEnemies) {
      if (hexDist({ q: u.q, r: u.r }, ownHq) <= 4) hqAlert += 0.8;
    }
    if ((ownHq.hp ?? 0) < (ownHq.maxHp ?? 200)) hqAlert += 0.25;
  }
  hqAlert = Math.min(2.5, hqAlert);

  return {
    board, round, revealed, owner, config,
    ownUnits, visibleEnemies, enemyPids, allPlayerIds,
    visibleMask, occupiedMask, validHiddenMask,
    activeTracks, visibleTracks, confirmedTracks, ghostTracks, guardTracks, allHiddenTracks,
    hqBleedTracks, hqAlert,
    hiddenPresence, hiddenPresenceByOwner, threatFieldHidden, threatFieldVisible,
    arrivalFailRound,
    oppModels, mem,
  };
}

function pickLikelyCaptureType(config, mem, pid) {
  const counts = { infantry: 0, scout: 0 };
  for (const t of mem.tracks.values()) {
    if (t.owner !== pid || !config.units?.[t.type]?.canCapture) continue;
    counts[t.type] = (counts[t.type] ?? 0) + 1;
  }
  if (counts.scout && !(config.units?.infantry?.canCapture)) return 'scout';
  return (counts.scout ?? 0) > (counts.infantry ?? 0) * 1.5 ? 'scout' : (config.units?.infantry ? 'infantry' : 'scout');
}

function averageUnitCost(config) {
  const entries = Object.values(config.units ?? {});
  if (!entries.length) return 60;
  const costs = entries.map(u => u.cost ?? 60).sort((a, b) => a - b);
  const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
  const lowMedian = costs[Math.floor(costs.length / 3)] ?? mean;
  return 0.5 * mean + 0.5 * lowMedian;
}

function buildTypeMixForEnemy(config, weights) {
  const w = weights ?? uniformPolicyWeights();
  const raw = {
    scout: 0.18 * w.guerrilla + 0.10 * w.rush + 0.12,
    infantry: 0.30 * w.objective + 0.25 * w.rush + 0.15 * w.turtle + 0.15,
    ranger: 0.35 * w.sniper + 0.15 * w.turtle + 0.12,
    heavy: 0.45 * w.heavy + 0.10 * w.turtle + 0.06,
    support: 0.30 * w.heavy + 0.15 * w.turtle + 0.05,
  };
  const out = {};
  let sum = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (config.units?.[k]) { out[k] = v; sum += v; }
  }
  for (const k of Object.keys(out)) out[k] /= Math.max(1e-6, sum);
  return out;
}

function estimateOpponentModel(view, mem, pid, owner, visibleEnemies, activeTracks, round) {
  const ev = { rush: 0, objective: 0, turtle: 0, guerrilla: 0, heavy: 0, sniper: 0 };

  const hqHits = mem.hqHitsAnyFrom.get(pid) ?? 0;
  const hqDmgOnUs = mem.hqDamageFrom.get(pid) ?? 0;
  ev.rush += Math.min(4, hqHits * 0.55) + Math.min(3, hqDmgOnUs / 60);
  ev.sniper += Math.min(2, hqHits * 0.25);

  const ownedCps = (view.controlPoints ?? []).filter(c => c.owner === pid).length;
  const caps = mem.capturesByPid.get(pid) ?? 0;
  ev.objective += ownedCps * 0.28 + Math.min(4, caps * 0.35);

  const typeCounts = {};
  let totalT = 0;
  for (const t of activeTracks) {
    if (t.owner !== pid) continue;
    typeCounts[t.type] = (typeCounts[t.type] ?? 0) + t.weight;
    totalT += t.weight;
  }
  for (const u of visibleEnemies) {
    if (u.owner !== pid) continue;
    typeCounts[u.type] = (typeCounts[u.type] ?? 0) + 1;
    totalT += 1;
  }
  if (totalT > 0) {
    const frac = k => (typeCounts[k] ?? 0) / totalT;
    ev.guerrilla += frac('scout') * 3.2;
    ev.sniper += frac('ranger') * 3.0;
    ev.heavy += frac('heavy') * 2.8 + frac('support') * 1.6;
    ev.objective += frac('infantry') * 1.4;
    ev.turtle += frac('support') * 1.2 + frac('heavy') * 0.8;
  }

  const ownHq = view.headquarters?.[owner];
  const theirHq = view.headquarters?.[pid];
  let nearOurHq = 0, nearOwnBase = 0, spreadFar = 0;
  const positions = [
    ...visibleEnemies.filter(u => u.owner === pid).map(u => ({ q: u.q, r: u.r, w: 1 })),
    ...activeTracks.filter(t => t.owner === pid).map(t => ({ q: t.lastQ, r: t.lastR, w: t.weight })),
  ];
  for (const p of positions) {
    if (ownHq && hexDist(p, ownHq) <= 6) nearOurHq += p.w * (1 - hexDist(p, ownHq) / 8);
    if (theirHq && hexDist(p, theirHq) <= 5) nearOwnBase += p.w;
    if (ownHq && hexDist(p, ownHq) > 8 && theirHq && hexDist(p, theirHq) > 6) spreadFar += p.w * 0.3;
  }
  ev.rush += nearOurHq * 0.5;
  ev.turtle += nearOwnBase * 0.18;
  ev.guerrilla += spreadFar * 0.3;
  if (round <= 2) ev.objective += 0.5;

  const keys = POLICY_KEYS;
  const maxEv = Math.max(...keys.map(k => ev[k]));
  const exps = keys.map(k => Math.exp((ev[k] - maxEv) / 1.6));
  const sumExp = exps.reduce((a, b) => a + b, 0);
  const weights = {};
  keys.forEach((k, i) => { weights[k] = 0.82 * (exps[i] / sumExp) + 0.18 / keys.length; });

  return { weights, evidence: ev, ownedCps, nearOurHq, hqDamageOnUs: hqDmgOnUs };
}

/** 场景采样：确定性分层分位从预排等变候选中抽取，不叠格、不撞可见占位。 */
export function sampleHiddenScenario(belief, view, owner, scenarioIdx, numScenarios, phaseShift = 0) {
  const { board } = belief;
  const sampleFrame = makeSeatFrame(board, view.headquarters?.[owner] ?? null);
  const results = [];
  const usedCells = new Set();
  for (const u of belief.ownUnits) usedCells.add(board.idxAt(u.q, u.r));
  for (const u of belief.visibleEnemies) usedCells.add(board.idxAt(u.q, u.r));
  for (const h of Object.values(view.headquarters ?? {})) {
    if (h?.alive !== false && (h?.hp ?? 0) > 0) usedCells.add(board.idxAt(h.q, h.r));
  }

  const quantile = (k, salt) => {
    const h = (Math.imul(k + 1, 2654435761) ^ Math.imul(salt + 17, 2246822519)) >>> 0;
    const phase = (h / 4294967296) * 0.38196601125; // 确定性相位偏移
    const sIdx = ((scenarioIdx + phaseShift) % numScenarios + numScenarios) % numScenarios;
    return Math.min(0.9999, Math.max(0, ((sIdx + phase) % numScenarios) / numScenarios));
  };

  const pickCell = (track, uQuant) => {
    const cands = track._sampleCands ?? [];
    const cum = track._sampleCum ?? [];
    const total = cum[cum.length - 1] ?? 0;
    if (total <= 0) return -1;
    // 先按分位直接找，若被占则在邻近分位向两侧线性探测未占用格
    const target = uQuant * total;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    for (let offset = 0; offset < 16; offset++) {
      for (const idx of [lo + offset, lo - offset]) {
        if (idx >= 0 && idx < cands.length && !usedCells.has(cands[idx])) return cands[idx];
      }
    }
    // 兜底全表扫（不受 96 截断限制）
    for (let i = 0; i < board.n; i++) if (track.dist[i] > 0 && !usedCells.has(i)) return i;
    return -1;
  };

  let salt = 1;
  for (const t of belief.activeTracks) {
    if (view.players?.[t.owner]?.status !== 'active') continue;
    if (t.weight < 0.12) { salt++; continue; }
    // 按存活/在场置信分层决定是否在该情景实例化
    const appearU = (((scenarioIdx + phaseShift) % numScenarios + numScenarios) % numScenarios + 0.5) / numScenarios;
    const appearProb = Math.min(0.96, 0.35 + t.weight * 0.65);
    if (appearU > appearProb) { salt++; continue; }

    const ci = pickCell(t, quantile(salt, 3));
    salt++;
    if (ci < 0) continue;
    usedCells.add(ci);
    results.push({
      trackKey: t.key, owner: t.owner, type: t.type,
      q: board.qArr[ci], r: board.rArr[ci], hp: t.hp, maxHp: t.maxHp, cost: t.cost,
    });
  }

  for (const t of belief.confirmedTracks) {
    const q = t.q ?? t.lastQ, r = t.r ?? t.lastR;
    const ci = board.idxAt(q, r);
    if (ci < 0 || usedCells.has(ci)) continue;
    usedCells.add(ci);
    results.push({
      trackKey: t.key, owner: t.owner, type: t.type,
      q, r, hp: t.hp, maxHp: t.maxHp, cost: t.cost, confirmed: true,
    });
  }

  for (const t of belief.ghostTracks) {
    // weight ∈ (0,1] 的期望质量：第 s 个情景在层内均匀抽样，若 u < weight 则物化 1 个单位
    const uMat = ((((scenarioIdx + phaseShift) % numScenarios + numScenarios) % numScenarios) + ((salt * 0.61803398875) % 1)) % numScenarios / numScenarios;
    salt++;
    if (uMat >= t.weight && t.weight < 1) continue;
    const ci = pickCell(t, quantile(salt, 7));
    if (ci < 0) continue;
    usedCells.add(ci);
    const mixEntries = Object.entries(t.typeMix ?? { [t.type]: 1 }).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const mTotal = mixEntries.reduce((s, e) => s + e[1], 0);
    let mu = quantile(salt, 11) * mTotal;
    let chosenType = t.type;
    for (const [ty, p] of mixEntries) { mu -= p; if (mu <= 0) { chosenType = ty; break; } }
    const spec = specOf(view.config, chosenType);
    results.push({
      trackKey: t.key + ':' + scenarioIdx, owner: t.owner, type: chosenType,
      q: board.qArr[ci], r: board.rArr[ci], hp: spec.hp, maxHp: spec.hp, cost: spec.cost ?? t.cost, isGhost: true,
    });
  }

  // 敌方视野外据点驻守先验轨迹：按 weight 概率在守点位置物化 canCapture 守军
  for (const t of (belief.guardTracks ?? [])) {
    const sPos = ((scenarioIdx + phaseShift) % numScenarios + numScenarios) % numScenarios;
    const uMat = (sPos + ((salt * 0.61803398875) % 1)) % numScenarios / numScenarios;
    salt++;
    if (uMat >= t.weight && t.weight < 1) continue;
    const ci = pickCell(t, quantile(salt, 13));
    if (ci < 0) continue;
    usedCells.add(ci);
    results.push({
      trackKey: t.key + ':' + scenarioIdx, owner: t.owner, type: t.type,
      q: board.qArr[ci], r: board.rArr[ci], hp: t.hp, maxHp: t.maxHp, cost: t.cost, isGuard: true,
    });
  }

  // HQ 隐形攻击者后验轨迹：独立固定盐值分位抽样（不随其他轨迹数量漂移，保证旋转/座位等变）
  for (let bi = 0; bi < (belief.hqBleedTracks?.length ?? 0); bi++) {
    const t = belief.hqBleedTracks[bi];
    const sPos = ((scenarioIdx + phaseShift) % numScenarios + numScenarios) % numScenarios;
    const uMat = (sPos + ((bi * 0.5 + 0.23) % 1)) % numScenarios / numScenarios;
    if (uMat >= t.weight && t.weight < 1) continue;
    // 为 hqBleed 构造轻量伪轨迹对象以复用 pickCell
    const pseudo = t._sampleCands ? t : (() => {
      const cands = [];
      for (let i = 0; i < board.n; i++) if (t.dist[i] > 1e-5) cands.push(i);
      cands.sort((a, b) => {
        const fa = sampleFrame(board.qArr[a], board.rArr[a]);
        const fb = sampleFrame(board.qArr[b], board.rArr[b]);
        if (fb.inner !== fa.inner) return fb.inner - fa.inner;
        if (fa.norm !== fb.norm) return fa.norm - fb.norm;
        return Math.abs(fa.wedge) - Math.abs(fb.wedge);
      });
      const cc = cands.slice(0, 96);
      const cum = new Float64Array(cc.length);
      let acc = 0;
      for (let k = 0; k < cc.length; k++) { acc += t.dist[cc[k]]; cum[k] = acc; }
      return { dist: t.dist, _sampleCands: cc, _sampleCum: cum };
    })();
    const ci = pickCell(pseudo, quantile(211 + bi * 13, 17));
    if (ci < 0) continue;
    usedCells.add(ci);
    const mixEntries = Object.entries(t.typeMix ?? { [t.type]: 1 }).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const mTotal = mixEntries.reduce((s, e) => s + e[1], 0);
    let mu = quantile(223 + bi * 13, 19) * mTotal;
    let chosenType = t.type;
    for (const [ty, p] of mixEntries) { mu -= p; if (mu <= 0) { chosenType = ty; break; } }
    const spec = specOf(view.config, chosenType);
    results.push({
      trackKey: t.key + ':' + scenarioIdx, owner: t.owner, type: chosenType,
      q: board.qArr[ci], r: board.rArr[ci], hp: spec.hp, maxHp: spec.hp, cost: spec.cost ?? t.cost, isHqBleed: true,
    });
  }

  return results;
}

export function createScenarioWorld(view, owner, belief, hiddenUnits, scenarioIdx) {
  const pseudoGame = {
    players: view.players,
    headquarters: view.headquarters,
    units: view.units,
    controlPoints: view.controlPoints,
    resources: view.resources,
    turn: view.turn,
    config: view.config,
    map: view.map,
    cells: view.cells,
    phase: view.phase,
    rules: view.rules,
    artillery: view.artillery ?? null,

  };
  const world = createWorldFromGame(pseudoGame, { varianceMode: 'mean', trackOutcomes: false });
  const hqDmgByPid = estimatePublicHqDamageFromEvents(view);
  for (let p = 0; p < world.P; p++) {
    const pid = world.playerIds[p];
    world.stHqDmg[p] = pid === owner
      ? (view.players[owner]?.stats?.headquartersDamage ?? 0)
      : (hqDmgByPid.get(pid) ?? 0);
    if (pid !== owner) {
      world.stKillVal[p] = estimateKnownKillValueForOwner(view, pid);
      const curRound = view.turn?.roundNumber ?? 1;
      world.controlHold[p] = (view.controlPoints ?? []).filter(c => c.owner === pid).length * Math.max(1, curRound - 1);
      world.controlHoldRounds[p] = Math.max(1, curRound - 1);
    }
  }

  let hiddenSeq = 0;
  for (const hu of hiddenUnits) {
    const spec = specOf(view.config, hu.type);
    addUnitToWorld(world, {
      id: `belief-h${scenarioIdx}-${hiddenSeq++}`,
      ownerIdx: world.pIdxOf.get(hu.owner),
      type: hu.type, q: hu.q, r: hu.r,
      hp: Math.min(hu.hp ?? spec.hp, spec.hp), maxHp: spec.hp,
      spec, alive: true, atRoundStart: true,
    });
  }
  return world;
}

export function estimatePublicHqDamageFromEvents(view) {
  const map = new Map();
  const hqOwnerById = new Map(Object.values(view.headquarters ?? {}).map(h => [h.id, h.owner]));
  for (const e of view.events ?? []) {
    if (e.type !== 'attack') continue;
    const p = e.payload ?? {};
    if (p.targetKind !== 'headquarters' || p.hit === false) continue;
    if (typeof p.owner === 'string') {
      map.set(p.owner, (map.get(p.owner) ?? 0) + (p.actualDamage ?? p.damage ?? 0));
    } else {
      const victimOwner = hqOwnerById.get(p.targetId);
      const others = Object.keys(view.players ?? {}).filter(pid => pid !== victimOwner);
      if (others.length === 1) {
        map.set(others[0], (map.get(others[0]) ?? 0) + (p.actualDamage ?? p.damage ?? 0));
      }
    }
  }
  return map;
}

function estimateKnownKillValueForOwner(view, pid) {
  let kv = 0;
  for (const e of view.events ?? []) {
    if (e.type !== 'unit_death') continue;
    const p = e.payload ?? {};
    if (p.killer === pid && p.owner !== pid) kv += view.config.units?.[p.type]?.cost ?? 50;
  }
  return kv;
}
