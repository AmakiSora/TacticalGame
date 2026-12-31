// algorithms/lib/penumbra/sim.mjs
//
// penumbra（半影算法）的同时回合分步结算镜像 + 轮界投影。
//
// 逐子阶段对齐 src/engine/simultaneousResolve.ts 与 simultaneous.ts：
//   级联预检 → 到达求解（同格冲突 / 先出后进 / 腾格依赖链 / 步首地形 path_blocked）→
//   部署（成功才扣补给）→ 移动（复核地形 path_blocked、硬失败标记级联）→ 爆破（步内改地形）→
//   wait → 攻击与治疗（锁定按计划时站位判定、攻击次数在射程校验前扣、先治疗后扣伤、
//   伤害与击杀入账在死亡处理之前、死亡最后统一处理、HQ 毁灭立即淘汰并清场中立化据点）。
//
// 双模式：
// - varianceMode='engine'：mulberry32 与 src/engine/random.ts 同状态推进，供差分测试逐值对拍。
// - varianceMode='mean'：伤害/治疗取解析期望，供多情景搜索消除掷骰噪声。
// - 或 varianceMode='quantile'：按 varianceBias∈[-1,1] 取确定性方差分位（用于情景压力测试）。

import {
  coveredCells, expectedDamageAmount, expectedHealAmount, isTerrainReachable, getBoard,
} from './board.mjs';

const DEFAULT_FLOW_RATIO = 0.7;

function nextRng(world) {
  world.prngState = (world.prngState + 0x6d2b79f5) >>> 0;
  let t = world.prngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function rollDamage(world, attack, defense) {
  const minD = world.config.balance.minimumDamage;
  const V = world.config.balance.damageVarianceRange;
  if (world.varianceMode === 'mean') return expectedDamageAmount(world.config, attack, defense);
  if (world.varianceMode === 'quantile') {
    // varianceBias ∈ [-1, 1] → [-V, V] 的整数偏移（均值不为 0 的轻量情景偏移）
    const vOff = Math.round(world.varianceBias * V);
    return Math.max(minD, attack - defense + vOff);
  }
  const r = Math.floor(nextRng(world) * (2 * V + 1)) - V;
  return Math.max(minD, attack - defense + r);
}

function rollHealAmount(world, healPower) {
  const vr = world.config.balance.healVarianceRange;
  if (world.varianceMode === 'mean') return expectedHealAmount(world.config, healPower);
  if (world.varianceMode === 'quantile') {
    const vrInt = Math.max(0, Math.trunc(vr));
    return (healPower ?? 0) + Math.round(((world.varianceBias + 1) / 2) * vrInt);
  }
  return (healPower ?? 0) + Math.floor(nextRng(world) * (vr + 1));
}

function allocUnitArrays(cap) {
  return {
    uQ: new Int16Array(cap), uR: new Int16Array(cap), uCell: new Int16Array(cap),
    uHp: new Float64Array(cap), uMaxHp: new Float64Array(cap),
    uAlive: new Uint8Array(cap), uCanCapture: new Uint8Array(cap),
    uMove: new Int16Array(cap), uRange: new Int16Array(cap),
    uAtk: new Float64Array(cap), uDef: new Float64Array(cap),
    uCost: new Float64Array(cap), uHeal: new Float64Array(cap),
    uHealRange: new Float64Array(cap),
    uOwner: new Int16Array(cap),
    uType: new Array(cap), uSpec: new Array(cap), unitIds: new Array(cap),
    rsValid: new Uint8Array(cap), rsQ: new Int16Array(cap), rsR: new Int16Array(cap),
    failed: new Uint8Array(cap), atkCount: new Int16Array(cap),
    typeIsSupport: new Uint8Array(cap),
  };
}

function copySlice(arr, newLen) {
  const out = arr.slice ? arr.slice(0, newLen) : arr.slice(0, newLen);
  return out;
}

function ensureCap(world, needed) {
  if (needed <= world.cap) return;
  let newCap = world.cap;
  while (newCap < needed) newCap *= 2;
  const a = allocUnitArrays(newCap);
  const oldN = world.U;
  const fields = Object.keys(a);
  for (const f of fields) {
    const target = a[f];
    if (target.set && typeof target.set === 'function' && typeof target !== 'string') {
      // TypedArray
      if (typeof target.BYTES_PER_ELEMENT === 'number') {
        target.set(world[f].subarray(0, Math.min(oldN, newCap)));
        world[f] = target;
        continue;
      }
    }
    for (let i = 0; i < oldN; i++) target[i] = world[f][i];
    world[f] = target;
  }
  world.cap = newCap;
}

/**
 * 从真实 GameState 构造模拟 world（仅复制传入字段；调用方决定传入全量还是投影单位——
 * 规划器在 belief 采样后构造假设世界，差分测试传入完整 game）。
 */
export function createWorldFromGame(game, options = {}) {
  const board = getBoard(game);
  const config = game.config;
  const playerIds = Object.keys(game.players ?? {});
  // 保证 playerIds 顺序稳定且 turnOrder 引用一致
  const pIdxOf = new Map(playerIds.map((id, i) => [id, i]));
  const P = playerIds.length;
  const unitsInit = (game.units ?? []).filter(u => u.alive !== false);
  const cap = Math.max(64, unitsInit.length + P * (config.balance?.actionsPerTurn ?? 5) * 2 + 32);
  const w = {
    board, config, playerIds, pIdxOf, P,
    ...allocUnitArrays(cap),
    U: 0, cap,
    nextSynth: 1,
    hqHp: new Float64Array(P), hqAlive: new Uint8Array(P),
    hqIds: new Array(P).fill(null),
    hqQ: new Int16Array(P), hqR: new Int16Array(P), hqDef: new Float64Array(P), hqMaxHp: new Float64Array(P),
    cpIds: (game.controlPoints ?? []).map(c => c.id),
    cpKind: (game.controlPoints ?? []).map(c => c.kind ?? null),
    cpOwner: new Int16Array((game.controlPoints ?? []).length).fill(-1),
    cpQ: new Int16Array((game.controlPoints ?? []).length),
    cpR: new Int16Array((game.controlPoints ?? []).length),
    cpCellIdx: new Int32Array((game.controlPoints ?? []).length),
    supplies: new Float64Array(P),
    hasResources: new Uint8Array(P),
    stHqDmg: new Float64Array(P), stKillVal: new Float64Array(P),
    stUnitsDestroyed: new Float64Array(P), stPlayersElim: new Float64Array(P), stApUsed: new Float64Array(P),
    stFailCount: new Int32Array(P), stMissCount: new Int32Array(P),
    controlHold: new Float64Array(P), controlHoldRounds: new Float64Array(P),
    pStatus: new Uint8Array(P), // 1 active, 0 other/eliminated
    frozenScore: new Array(P).fill(null),
    turnOrder: [],
    cellTerrain: new Uint8Array(board.baseTerrain),
    terrainStamp: 0,
    occ: new Int32Array(board.n).fill(-1),
    occStepStart: new Int32Array(board.n).fill(-1),
    dangerMask: null,
    roundNumber: game.turn?.roundNumber ?? 1,
    maxTurns: config.balance?.maxTurns ?? null,
    phase: game.phase ?? 'active',
    winnerIdx: -1,
    reason: null,
    resultScores: null,
    resultRankings: null,
    prngState: (options.seedState ?? 0x9e3779b9) >>> 0,
    varianceMode: options.varianceMode ?? 'mean',
    varianceBias: options.varianceBias ?? 0,
    trackOutcomes: options.trackOutcomes ?? false,
    outcomes: Array.from({ length: P }, () => []),
    isAnnihilationElim: Boolean(game.rules ? game.rules.elim === 'annihilation' : config.mode === 'annihilation' || config.mode === 'royale'),
    annihilationCfg: config.annihilation ?? null,
  };

  for (let p = 0; p < P; p++) {
    const id = playerIds[p];
    const ps = game.players[id];
    w.pStatus[p] = ps?.status === 'active' ? 1 : 0;
    w.supplies[p] = game.resources?.[id]?.supplies ?? 0;
    w.hasResources[p] = game.resources?.[id] ? 1 : 0;
    const st = ps?.stats ?? {};
    w.stHqDmg[p] = st.headquartersDamage ?? 0;
    w.stKillVal[p] = st.killValue ?? 0;
    w.stUnitsDestroyed[p] = st.unitsDestroyed ?? 0;
    w.stPlayersElim[p] = st.playersEliminated ?? 0;
    w.stApUsed[p] = st.actionPointsUsed ?? 0;
    w.controlHold[p] = st.controlHold ?? 0;
    w.controlHoldRounds[p] = st.controlHoldRounds ?? 0;
    if (ps?.adjudicationScore) w.frozenScore[p] = { ...ps.adjudicationScore };

    const hq = game.headquarters?.[id];
    if (hq) {
      w.hqIds[p] = hq.id ?? null;
      w.hqQ[p] = hq.q; w.hqR[p] = hq.r;
      w.hqHp[p] = hq.hp; w.hqMaxHp[p] = hq.maxHp;
      w.hqDef[p] = hq.defense;
      w.hqAlive[p] = hq.alive !== false && hq.hp > 0 ? 1 : 0;
    }
  }

  for (const id of game.turn?.turnOrder ?? playerIds) {
    if (pIdxOf.has(id)) w.turnOrder.push(pIdxOf.get(id));
  }
  for (let p = 0; p < P; p++) if (!w.turnOrder.includes(p)) w.turnOrder.push(p);

  for (let c = 0; c < (game.controlPoints ?? []).length; c++) {
    const cp = game.controlPoints[c];
    w.cpQ[c] = cp.q; w.cpR[c] = cp.r;
    w.cpCellIdx[c] = board.idxAt(cp.q, cp.r);
    w.cpOwner[c] = cp.owner && pIdxOf.has(cp.owner) ? pIdxOf.get(cp.owner) : -1;
  }

  if (game.artillery?.dangerCells?.length) {
    w.dangerMask = new Uint8Array(board.n);
    for (const dc of game.artillery.dangerCells) {
      const idx = board.idxAt(dc.q, dc.r);
      if (idx >= 0) w.dangerMask[idx] = 1;
    }
  }

  for (const u of unitsInit) {
    addUnitToWorld(w, {
      id: u.id, ownerIdx: pIdxOf.get(u.owner), type: u.type,
      q: u.q, r: u.r, hp: u.hp, maxHp: u.maxHp,
      spec: config.units[u.type] ?? {},
      alive: u.alive !== false, atRoundStart: true,
    });
  }

  return w;
}

export function addUnitToWorld(world, params) {
  ensureCap(world, world.U + 1);
  const i = world.U++;
  const spec = params.spec;
  world.unitIds[i] = params.id;
  world.uOwner[i] = params.ownerIdx;
  world.uType[i] = params.type;
  world.uSpec[i] = spec;
  world.uQ[i] = params.q; world.uR[i] = params.r;
  world.uCell[i] = world.board.idxAt(params.q, params.r);
  world.uHp[i] = params.hp; world.uMaxHp[i] = params.maxHp;
  world.uAlive[i] = params.alive ? 1 : 0;
  world.uCanCapture[i] = spec.canCapture ? 1 : 0;
  world.uMove[i] = spec.moveRange ?? 0;
  world.uRange[i] = spec.attackRange ?? 0;
  world.uAtk[i] = spec.attack ?? 0;
  world.uDef[i] = spec.defense ?? 0;
  world.uCost[i] = spec.cost ?? 0;
  world.uHeal[i] = spec.healPower ?? 0;
  world.uHealRange[i] = spec.healRange ?? spec.attackRange ?? 0;
  world.typeIsSupport[i] = params.type === 'support' ? 1 : 0;
  world.failed[i] = 0;
  world.atkCount[i] = 0;
  world.rsValid[i] = params.atRoundStart !== false ? 1 : 0;
  world.rsQ[i] = params.q; world.rsR[i] = params.r;
  return i;
}

const COPY_TYPED_FIELDS = [
  'uQ', 'uR', 'uCell', 'uHp', 'uMaxHp', 'uAlive', 'uCanCapture', 'uMove', 'uRange',
  'uAtk', 'uDef', 'uCost', 'uHeal', 'uHealRange', 'uOwner', 'rsValid', 'rsQ', 'rsR',
  'failed', 'atkCount', 'typeIsSupport',
  'hqHp', 'hqAlive', 'hqQ', 'hqR', 'hqDef', 'hqMaxHp',
  'cpOwner', 'supplies', 'hasResources',
  'stHqDmg', 'stKillVal', 'stUnitsDestroyed', 'stPlayersElim', 'stApUsed',
  'stFailCount', 'stMissCount', 'controlHold', 'controlHoldRounds', 'pStatus',
  'cellTerrain', 'occ', 'occStepStart',
];

/** 原位拷贝 world（复用 dst 已分配的全部 typed arrays / 数组 / Map，零堆分配用于候选评估暂存世界）。 */
export function copyWorldInto(dst, src) {
  if (dst === src) return dst;
  if (dst.cap < src.U) {
    // 目标容量不足时直接退化克隆（罕见：源本步部署了很多单位）
    const c = cloneWorld(src);
    return c;
  }
  dst.U = src.U;
  dst.nextSynth = src.nextSynth;
  dst.P = src.P;
  for (let fi = 0; fi < COPY_TYPED_FIELDS.length; fi++) {
    const f = COPY_TYPED_FIELDS[fi];
    if (dst[f].length === src[f].length) dst[f].set(src[f]);
    else for (let i = 0; i < src[f].length; i++) dst[f][i] = src[f][i];
  }
  for (let i = 0; i < src.U; i++) {
    dst.uType[i] = src.uType[i]; dst.uSpec[i] = src.uSpec[i]; dst.unitIds[i] = src.unitIds[i];
  }
  for (let p = 0; p < src.P; p++) {
    dst.hqIds[p] = src.hqIds[p];
    dst.frozenScore[p] = src.frozenScore[p]; // 冻结分数一旦写入不再修改
  }
  dst.turnOrder = src.turnOrder; // turnOrder 模拟中不变
  dst.roundNumber = src.roundNumber;
  dst.phase = src.phase;
  dst.winnerIdx = src.winnerIdx;
  dst.reason = src.reason;
  dst.prngState = src.prngState;
  dst.varianceMode = src.varianceMode;
  dst.varianceBias = src.varianceBias;
  dst.resultScores = src.resultScores;
  dst.resultRankings = src.resultRankings;
  dst.terrainStamp = src.terrainStamp ?? 0;
  if (src._extraFailedIds && src._extraFailedIds.size) {
    if (!dst._extraFailedIds) dst._extraFailedIds = new Set(); else dst._extraFailedIds.clear();
    for (const x of src._extraFailedIds) dst._extraFailedIds.add(x);
  } else if (dst._extraFailedIds) dst._extraFailedIds.clear();
  dst._zeroAtStart = src._zeroAtStart;
  return dst;
}

export function cloneWorld(world) {
  const w = {
    ...world,
    uQ: world.uQ.slice(), uR: world.uR.slice(), uCell: world.uCell.slice(),
    uHp: world.uHp.slice(), uMaxHp: world.uMaxHp.slice(),
    uAlive: world.uAlive.slice(), uCanCapture: world.uCanCapture.slice(),
    uMove: world.uMove.slice(), uRange: world.uRange.slice(),
    uAtk: world.uAtk.slice(), uDef: world.uDef.slice(),
    uCost: world.uCost.slice(), uHeal: world.uHeal.slice(),
    uHealRange: world.uHealRange.slice(),
    uOwner: world.uOwner.slice(),
    uType: world.uType.slice(), uSpec: world.uSpec.slice(), unitIds: world.unitIds.slice(),
    rsValid: world.rsValid.slice(), rsQ: world.rsQ.slice(), rsR: world.rsR.slice(),
    failed: world.failed.slice(), atkCount: world.atkCount.slice(),
    typeIsSupport: world.typeIsSupport.slice(),
    hqIds: world.hqIds.slice(),
    hqHp: world.hqHp.slice(), hqAlive: world.hqAlive.slice(),
    hqQ: world.hqQ.slice(), hqR: world.hqR.slice(), hqDef: world.hqDef.slice(), hqMaxHp: world.hqMaxHp.slice(),
    cpOwner: world.cpOwner.slice(),
    supplies: world.supplies.slice(), hasResources: world.hasResources.slice(),
    stHqDmg: world.stHqDmg.slice(), stKillVal: world.stKillVal.slice(),
    stUnitsDestroyed: world.stUnitsDestroyed.slice(), stPlayersElim: world.stPlayersElim.slice(), stApUsed: world.stApUsed.slice(),
    stFailCount: world.stFailCount.slice(), stMissCount: world.stMissCount.slice(),
    controlHold: world.controlHold.slice(), controlHoldRounds: world.controlHoldRounds.slice(),
    pStatus: world.pStatus.slice(), frozenScore: world.frozenScore.slice(),
    cellTerrain: world.cellTerrain.slice(),
    occ: world.occ.slice(), occStepStart: world.occStepStart.slice(),
    turnOrder: world.turnOrder.slice(),
    outcomes: world.trackOutcomes ? world.outcomes.map(a => a.slice()) : world.outcomes,
    resultScores: world.resultScores ? { ...world.resultScores } : null,
    resultRankings: world.resultRankings ? [...world.resultRankings] : null,
  };
  w.idToSlot = null;
  w._extraFailedIds = world._extraFailedIds ? new Set(world._extraFailedIds) : undefined;
  w._zeroAtStart = world._zeroAtStart ? new Set(world._zeroAtStart) : undefined;
  return w;
}

export function rebuildOccupancy(world, targetArr) {
  const occ = targetArr ?? world.occ;
  occ.fill(-1);
  const { board } = world;
  for (let i = 0; i < world.U; i++) {
    if (!world.uAlive[i]) continue;
    const ci = world.uCell ? world.uCell[i] : board.idxAt(world.uQ[i], world.uR[i]);
    if (ci >= 0 && occ[ci] === -1) occ[ci] = i;
  }
  for (let p = 0; p < world.P; p++) {
    if (!world.hqAlive[p]) continue;
    const ci = board.idxAt(world.hqQ[p], world.hqR[p]);
    if (ci >= 0 && occ[ci] === -1) occ[ci] = -(p + 2);
  }
  return occ;
}

export function findSlotById(world, id) {
  if (!id) return -1;
  for (let i = 0; i < world.U; i++) if (world.unitIds[i] === id) return i;
  return -1;
}

function findFriendlyUnitOnCell(world, ownerIdx, q, r) {
  for (let i = 0; i < world.U; i++) {
    if (world.uAlive[i] && world.uOwner[i] === ownerIdx && world.uQ[i] === q && world.uR[i] === r) return i;
  }
  return -1;
}

function unitIdOfAction(a) {
  return a.unitId ?? a.attackerId ?? a.supportId ?? null;
}

function isArtilleryAt(world, q, r) {
  if (!world.dangerMask) return false;
  const idx = world.board.idxAt(q, r);
  return idx >= 0 && world.dangerMask[idx] === 1;
}

function scorePlayerWorld(world, pIdx) {
  const weights = world.config.balance.adjudicationWeights;
  const headquartersDamage = world.stHqDmg[pIdx];
  const ownHqHp = world.hqHp[pIdx] ?? 0;
  let controlPoints = 0;
  for (let c = 0; c < world.cpOwner.length; c++) if (world.cpOwner[c] === pIdx) controlPoints++;
  let army = 0;
  for (let i = 0; i < world.U; i++) {
    if (world.uAlive[i] && world.uOwner[i] === pIdx) {
      army += Math.round(world.uCost[i] * (world.uHp[i] / world.uMaxHp[i]));
    }
  }
  const supplies = world.supplies[pIdx] ?? 0;
  const killValue = world.stKillVal[pIdx] ?? 0;
  const flowRatio = weights.controlPointFlowRatio ?? DEFAULT_FLOW_RATIO;
  const holdRounds = Math.max(1, world.controlHoldRounds[pIdx] ?? 0);
  const controlHold = Math.round(((world.controlHold[pIdx] ?? 0) / holdRounds) * 100) / 100;
  const controlScore = weights.controlPoint * (flowRatio * controlHold + (1 - flowRatio) * controlPoints);
  return {
    headquartersDamage, ownHqHp, controlPoints, controlHold,
    armyValue: army,
    supplies, killValue,
    total:
      headquartersDamage * weights.enemyHqDamage +
      ownHqHp * weights.ownHqHp +
      controlScore +
      army * weights.armyValue +
      supplies * weights.supplies +
      killValue * (weights.killValue ?? 0),
  };
}

export { scorePlayerWorld };

export function buildScoresWorld(world) {
  const scores = {};
  for (let p = 0; p < world.P; p++) {
    const id = world.playerIds[p];
    scores[id] = world.pStatus[p] !== 1 && world.frozenScore[p]
      ? { ...world.frozenScore[p] }
      : scorePlayerWorld(world, p);
  }
  return scores;
}

function buildRankingsWorld(world, scores) {
  const entries = [];
  for (let p = 0; p < world.P; p++) entries.push(p);
  // engine.ts buildRankings：joinedPlayerIds 顺序（PLAYER_IDS 顺序）下 stable sort：
  // active 优先，再按分数降序。JS Array.prototype.sort 稳定，基准顺序取 playerIds 原顺序。
  entries.sort((a, b) => {
    const ad = Number(world.pStatus[b] === 1) - Number(world.pStatus[a] === 1);
    if (ad !== 0) return ad;
    return (scores[world.playerIds[b]]?.total ?? 0) - (scores[world.playerIds[a]]?.total ?? 0);
  });
  return entries.map((p, index) => ({
    playerId: world.playerIds[p], rank: index + 1,
    status: world.pStatus[p] === 1 ? 'active' : 'eliminated',
    score: scores[world.playerIds[p]],
  }));
}

function endGameWorld(world, winnerIdx, reason) {
  if (world.phase === 'game_over') return;
  const scores = buildScoresWorld(world);
  const rankings = buildRankingsWorld(world, scores);
  world.phase = 'game_over';
  world.winnerIdx = winnerIdx === null || winnerIdx === undefined ? -2 : winnerIdx;
  world.reason = reason;
  world.resultScores = scores;
  world.resultRankings = rankings;
}

function activePlayerIndices(world) {
  const out = [];
  for (const p of world.turnOrder) if (world.pStatus[p] === 1) out.push(p);
  return out;
}

function captureControlPointsWorld(world) {
  for (const owner of activePlayerIndices(world)) {
    for (let c = 0; c < world.cpOwner.length; c++) {
      if (world.cpOwner[c] === owner) continue;
      // 找站在 CP 上的 canCapture 友军
      const q = world.cpQ[c], r = world.cpR[c];
      for (let i = 0; i < world.U; i++) {
        if (world.uAlive[i] && world.uOwner[i] === owner && world.uCanCapture[i] && world.uQ[i] === q && world.uR[i] === r) {
          world.cpOwner[c] = owner;
          break;
        }
      }
    }
  }
}

function accumulateControlHoldWorld(world) {
  for (let p = 0; p < world.P; p++) {
    if (world.pStatus[p] !== 1) continue;
    let held = 0;
    for (let c = 0; c < world.cpOwner.length; c++) if (world.cpOwner[c] === p) held++;
    world.controlHold[p] += held;
    world.controlHoldRounds[p] += 1;
  }
}

function adjudicateAtTurnLimitWorld(world) {
  if (world.maxTurns === null || world.roundNumber < world.maxTurns) return false;
  const scores = buildScoresWorld(world);
  const active = activePlayerIndices(world);
  let top = -Infinity;
  for (const p of active) top = Math.max(top, scores[world.playerIds[p]]?.total ?? 0);
  const leaders = active.filter(p => (scores[world.playerIds[p]]?.total ?? 0) === top);
  endGameWorld(world, leaders.length === 1 ? leaders[0] : null, leaders.length === 1 ? 'turn_limit_score' : 'turn_limit_draw');
  return true;
}

function grantComebackSuppliesWorld(world) {
  const config = world.config.balance.comebackSupply;
  if (!config || world.roundNumber < config.startRound) return;
  const active = activePlayerIndices(world);
  if (!active.length) return;
  const scores = active.map(p => scorePlayerWorld(world, p));
  let leaderScore = -Infinity;
  for (const s of scores) leaderScore = Math.max(leaderScore, s.total);
  if (!(leaderScore > 0)) return;
  for (let i = 0; i < active.length; i++) {
    const p = active[i];
    const playerScore = scores[i].total;
    const scoreGap = leaderScore - playerScore;
    if (scoreGap > 0 && scoreGap * 100 >= leaderScore * config.scoreGapPercent) {
      if (world.hasResources[p]) world.supplies[p] += config.amountPerRound;
    }
  }
}

function collectIncomeAndRepairWorld(world) {
  const active = activePlayerIndices(world);
  const cpTypes = world.config.balance.controlPointTypes ?? {};
  for (const owner of active) {
    if (!world.hasResources[owner]) continue;
    const base = world.config.balance.baseIncome;
    let control = 0;
    for (let c = 0; c < world.cpOwner.length; c++) {
      if (world.cpOwner[c] !== owner) continue;
      const kind = world.cpKind ? world.cpKind[c] : null;
      const spec = kind ? cpTypes[kind] : null;
      control += spec?.income ?? world.config.balance.controlPointIncome ?? 0;
    }
    world.supplies[owner] += base + control;
  }
  for (const owner of active) {
    const repaired = new Set();
    for (let c = 0; c < world.cpOwner.length; c++) {
      if (world.cpOwner[c] !== owner) continue;
      const kind = world.cpKind ? world.cpKind[c] : null;
      const repairAmount = kind ? (cpTypes[kind]?.repairAmount ?? 0) : 0;
      if (repairAmount <= 0) continue;
      if (isArtilleryAt(world, world.cpQ[c], world.cpR[c])) continue;
      for (let i = 0; i < world.U; i++) {
        if (!world.uAlive[i] || world.uOwner[i] !== owner || world.uHp[i] >= world.uMaxHp[i] || repaired.has(i)) continue;
        if (isArtilleryAt(world, world.uQ[i], world.uR[i])) continue;
        const d = Math.max(Math.abs(world.uQ[i] - world.cpQ[c]), Math.abs(world.uR[i] - world.cpR[c]), Math.abs((world.uQ[i] - world.cpQ[c]) + (world.uR[i] - world.cpR[c])));
        if (d > 1) continue;
        const amount = Math.min(repairAmount, world.uMaxHp[i] - world.uHp[i]);
        if (amount <= 0) continue;
        world.uHp[i] += amount;
        repaired.add(i);
      }
    }
  }
}

/** 记录 outcome 辅助（仅 trackOutcomes 时写入数组，避免搜索热路径分配）。 */
function pushOutcome(world, owner, type, status, step, reason, unitId, extraDetail) {
  if (status === 'failed') world.stFailCount[owner] += 1;
  else if (status === 'missed' || status === 'fizzled') world.stMissCount[owner] += 1;
  if (!world.trackOutcomes) return;
  const o = { owner: world.playerIds[owner], type, status, step };
  if (reason !== undefined) o.reason = reason;
  if (unitId !== undefined && unitId !== null) o.unitId = unitId;
  if (extraDetail !== undefined) o.detail = extraDetail;
  world.outcomes[owner].push(o);
}

function markFailedUnit(world, slot, unitId) {
  if (slot >= 0) world.failed[slot] = 1;
  if (unitId) world._extraFailedIds?.add(unitId);
}

function isUnitFailed(world, slot, unitId) {
  if (slot >= 0 && world.failed[slot]) return true;
  if (unitId && world._extraFailedIds && world._extraFailedIds.has(unitId)) return true;
  return false;
}

function deployDiscountFor(world, ownerIdx, fromId) {
  for (let c = 0; c < world.cpOwner.length; c++) {
    if (world.cpIds[c] === fromId && world.cpOwner[c] === ownerIdx) {
      const kind = world.cpKind?.[c];
      const spec = kind ? world.config.balance.controlPointTypes?.[kind] : null;
      return spec?.deployDiscount ?? 0;
    }
  }
  return 0;
}

/**
 * 单步结算（在给定的 world 副本上原地执行，返回 ending 或 null）。
 * stepItems: Array<{ owner: playerIdx, a: {type, unitId?, attackerId?, supportId?, unitType?, fromId?, q?, r?} }>
 * 调用方保证 stepItems 按 world.turnOrder 的活跃顺序排列、每个玩家至多 1 条（与 activeAtStep 一致）。
 * roundStartMark: 是否在调用前已捕获 occStepStart / planTimePositions（用 rsValid/rsQ/rsR）。
 */
export function resolveStepInPlace(world, stepItems, stepNum, opts = {}) {
  const { board } = world;

  // 1) 级联预检
  const kept = [];
  for (const item of stepItems) {
    const a = item.a;
    const unitId = unitIdOfAction(a);
    if (!unitId) { kept.push(item); continue; }
    const slot = findSlotById(world, unitId);
    if (slot < 0 || !world.uAlive[slot]) {
      world.stApUsed[item.owner] += 1;
      pushOutcome(world, item.owner, a.type, 'failed', stepNum, 'unit_gone', unitId, opts.trackDetails ? buildDetail(world, a, unitId) : undefined);
      if (slot >= 0) world.failed[slot] = 1;
      else {
        if (!world._extraFailedIds) world._extraFailedIds = new Set();
        world._extraFailedIds.add(unitId);
      }
      continue;
    }
    if (isUnitFailed(world, slot, unitId)) {
      world.stApUsed[item.owner] += 1;
      pushOutcome(world, item.owner, a.type, 'failed', stepNum, 'previous_action_failed', unitId, opts.trackDetails ? buildDetail(world, a, unitId) : undefined);
      continue;
    }
    item._slot = slot;
    kept.push(item);
  }

  // 2) 步首占位快照 + 到达求解
  const occStart = world.occStepStart;
  rebuildOccupancy(world, occStart);

  const arrivals = [];
  for (const item of kept) {
    if (item.a.type === 'move' || item.a.type === 'deploy') arrivals.push(item);
  }
  const moverBySlot = new Map(); // unitSlot -> item（move 声明者）
  for (const item of arrivals) {
    if (item.a.type === 'move' && item.a.unitId) moverBySlot.set(item._slot, item);
  }

  const byCellLists = new Map();
  for (const item of arrivals) {
    const q = item.a.q, r = item.a.r;
    if (typeof q !== 'number' || typeof r !== 'number') continue;
    const key = q + ',' + r;
    let list = byCellLists.get(key);
    if (!list) { list = []; byCellLists.set(key, list); }
    list.push(item);
  }

  const failReason = new Map(); // item -> reason
  const clashReason = new Map(); // cellKey -> 'destination_conflict'
  for (const [key, list] of byCellLists) {
    if (list.length > 1) {
      for (const it of list) failReason.set(it, 'destination_conflict');
      clashReason.set(key, 'destination_conflict');
      continue;
    }
    const item = list[0];
    const { q, r } = item.a;
    const ci = board.idxAt(q, r);
    if (ci < 0 || world.cellTerrain[ci] !== 0) {
      failReason.set(item, 'destination_blocked');
      continue;
    }
    const occupant = occStart[ci];
    if (occupant === -1) continue;
    if (occupant <= -2) { // 总部
      failReason.set(item, 'destination_occupied');
      continue;
    }
    if (!moverBySlot.has(occupant)) {
      failReason.set(item, 'destination_occupied');
    }
  }

  // path_blocked 预检（使用步首地形 cellTerrain，不含本步后续爆破）
  for (const item of arrivals) {
    if (item.a.type !== 'move' || item._slot === undefined) continue;
    if (failReason.has(item)) continue;
    const slot = item._slot;
    const fromIdx = board.idxAt(world.uQ[slot], world.uR[slot]);
    const toIdx = board.idxAt(item.a.q, item.a.r);
    if (!isTerrainReachable(board, world.cellTerrain, fromIdx, toIdx, world.uMove[slot])) {
      failReason.set(item, 'path_blocked');
    }
  }

  // 腾格依赖链传播至稳定
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of arrivals) {
      if (failReason.has(item)) continue;
      const ci = board.idxAt(item.a.q, item.a.r);
      if (ci < 0) continue;
      const occupant = occStart[ci];
      if (occupant < 0) continue;
      const depItem = moverBySlot.get(occupant);
      if (depItem && failReason.has(depItem)) {
        failReason.set(item, 'destination_occupied');
        changed = true;
      }
    }
  }
  // 3) 部署（先于移动）
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'deploy') continue;
    world.stApUsed[item.owner] += 1;
    const failure = failReason.get(item);
    if (failure) {
      pushOutcome(world, item.owner, 'deploy', 'failed', stepNum, failure, null, opts.trackDetails ? { q: a.q, r: a.r } : undefined);
      continue;
    }
    const spec = world.config.units[a.unitType];
    if (!spec) {
      pushOutcome(world, item.owner, 'deploy', 'failed', stepNum, 'unknown_unit', null, opts.trackDetails ? { q: a.q, r: a.r } : undefined);
      continue;
    }
    const discount = Math.min(spec.cost, deployDiscountFor(world, item.owner, a.fromId));
    const cost = spec.cost - discount;
    if (!world.hasResources[item.owner] || world.supplies[item.owner] < cost) {
      pushOutcome(world, item.owner, 'deploy', 'failed', stepNum, 'insufficient_supplies', null, opts.trackDetails ? { q: a.q, r: a.r } : undefined);
      continue;
    }
    world.supplies[item.owner] -= cost;
    const newId = a._assignedUnitId ?? `sim-u${world.nextSynth++}`;
    const newSlot = addUnitToWorld(world, {
      id: newId, ownerIdx: item.owner, type: a.unitType,
      q: a.q, r: a.r, hp: spec.hp, maxHp: spec.hp, spec, alive: true, atRoundStart: false,
    });
    world.uHp[newSlot] = spec.hp;
    pushOutcome(world, item.owner, 'deploy', 'executed', stepNum, undefined, newId, opts.trackDetails ? { q: a.q, r: a.r, unitType: a.unitType, cost } : undefined);
  }

  // 4) 移动
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'move') continue;
    world.stApUsed[item.owner] += 1;
    const slot = item._slot;
    const unitId = unitIdOfAction(a);
    if (slot === undefined || slot < 0 || world.uOwner[slot] !== item.owner || !world.uAlive[slot]) {
      pushOutcome(world, item.owner, 'move', 'failed', stepNum, 'unit_gone', unitId);
      if (slot >= 0) world.failed[slot] = 1;
      else { if (!world._extraFailedIds) world._extraFailedIds = new Set(); world._extraFailedIds.add(unitId); }
      continue;
    }
    const failure = failReason.get(item);
    const destIdx = board.idxAt(a.q, a.r);
    const fromIdx = board.idxAt(world.uQ[slot], world.uR[slot]);
    if (failure) {
      pushOutcome(world, item.owner, 'move', 'failed', stepNum, failure, unitId, opts.trackDetails ? { q: a.q, r: a.r } : undefined);
      world.failed[slot] = 1;
      continue;
    }
    if (!isTerrainReachable(board, world.cellTerrain, fromIdx, destIdx, world.uMove[slot])) {
      pushOutcome(world, item.owner, 'move', 'failed', stepNum, 'path_blocked', unitId, opts.trackDetails ? { q: a.q, r: a.r } : undefined);
      world.failed[slot] = 1;
      continue;
    }
    world.uQ[slot] = a.q; world.uR[slot] = a.r;
    world.uCell[slot] = destIdx;
    pushOutcome(world, item.owner, 'move', 'executed', stepNum, undefined, unitId, opts.trackDetails ? { toQ: a.q, toR: a.r } : undefined);
  }

  // 移动/部署结束后刷新实时占位表（供爆破与攻击 getCellOccupant 使用）
  rebuildOccupancy(world, world.occ);

  // 5) 爆破
  const clearedThisStep = new Set();
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'demolish') continue;
    world.stApUsed[item.owner] += 1;
    const slot = item._slot;
    const unitId = unitIdOfAction(a);
    const ci = board.idxAt(a.q, a.r);
    const bad = slot === undefined || slot < 0 || world.uOwner[slot] !== item.owner || !world.uAlive[slot]
      || world.uType[slot] !== 'heavy'
      || Math.max(Math.abs(world.uQ[slot] - a.q), Math.abs(world.uR[slot] - a.r), Math.abs((world.uQ[slot] - a.q) + (world.uR[slot] - a.r))) > 1
      || ci < 0 || world.cellTerrain[ci] !== 2
      || clearedThisStep.has(ci)
      || (ci >= 0 && world.occ[ci] !== -1);
    if (bad) {
      pushOutcome(world, item.owner, 'demolish', 'failed', stepNum, 'invalid_target', unitId);
      if (slot >= 0) world.failed[slot] = 1;
      else { if (!world._extraFailedIds) world._extraFailedIds = new Set(); world._extraFailedIds.add(unitId); }
      continue;
    }
    clearedThisStep.add(ci);
    world.cellTerrain[ci] = 0;
    world.terrainStamp = (world.terrainStamp ?? 0) + 1;
    pushOutcome(world, item.owner, 'demolish', 'executed', stepNum, undefined, unitId, opts.trackDetails ? { q: a.q, r: a.r } : undefined);
  }

  // 6) wait
  for (const item of kept) {
    if (item.a.type !== 'wait') continue;
    world.stApUsed[item.owner] += 1;
    pushOutcome(world, item.owner, 'wait', 'executed', stepNum, undefined, undefined);
  }

  // 7) 攻击与治疗
  const strikes = [];
  const attackLimit = world.config.balance.attacksPerUnit ?? 1;
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'attack') continue;
    world.stApUsed[item.owner] += 1;
    const slot = item._slot;
    const unitId = a.attackerId;
    if (slot === undefined || slot < 0 || world.uOwner[slot] !== item.owner || !world.uAlive[slot]) {
      pushOutcome(world, item.owner, 'attack', 'failed', stepNum, 'unit_gone', unitId);
      if (slot >= 0) world.failed[slot] = 1;
      else { if (!world._extraFailedIds) world._extraFailedIds = new Set(); world._extraFailedIds.add(unitId); }
      continue;
    }
    const used = world.atkCount[slot];
    if (used >= attackLimit) {
      pushOutcome(world, item.owner, 'attack', 'failed', stepNum, 'attack_limit_reached', unitId);
      world.failed[slot] = 1;
      continue;
    }
    world.atkCount[slot] = used + 1;
    const spec = world.uSpec[slot];
    const aim = coveredCells(board, world.uQ[slot], world.uR[slot], spec, 'attackShape', a.q, a.r, world.uRange[slot]);
    if (!aim) {
      pushOutcome(world, item.owner, 'attack', 'failed', stepNum, 'out_of_range', unitId);
      world.failed[slot] = 1;
      continue;
    }
    let wasLocked = false;
    let lockedSlot = -1; // lockedEntity（strike 构建时仍存活才非 -1）
    if (spec?.attackLock) {
      for (let j = 0; j < world.U; j++) {
        if (!world.rsValid[j]) continue;
        if (world.uOwner[j] === item.owner) continue;
        if (world.rsQ[j] === a.q && world.rsR[j] === a.r) {
          wasLocked = true;
          // 引擎在 strike 构建时检查 locked.unit.alive && getGameIndex(game).unitById.get(id) === unit
          if (world.uAlive[j]) lockedSlot = j;
          break;
        }
      }
    }
    strikes.push({ item, slot, aim, wasLocked, lockedSlot, atk: world.uAtk[slot], range: world.uRange[slot], spec });
  }

  const heals = [];
  for (const item of kept) {
    const a = item.a;
    if (a.type !== 'heal') continue;
    world.stApUsed[item.owner] += 1;
    const slot = item._slot;
    const unitId = a.supportId;
    if (slot === undefined || slot < 0 || world.uOwner[slot] !== item.owner || !world.uAlive[slot] || !world.typeIsSupport[slot]) {
      pushOutcome(world, item.owner, 'heal', 'fizzled', stepNum, 'out_of_range', unitId);
      continue;
    }
    const healRange = world.uHealRange[slot] ?? world.uRange[slot];
    const aim = coveredCells(board, world.uQ[slot], world.uR[slot], world.uSpec[slot], 'healShape', a.q, a.r, healRange);
    if (!aim) {
      pushOutcome(world, item.owner, 'heal', 'fizzled', stepNum, 'out_of_range', unitId);
      continue;
    }
    if (isArtilleryAt(world, world.uQ[slot], world.uR[slot])
      || aim.cells.some(c => board.idxAt(c.q, c.r) >= 0 && isArtilleryAt(world, c.q, c.r))) {
      pushOutcome(world, item.owner, 'heal', 'fizzled', stepNum, 'artillery_zone', unitId);
      continue;
    }
    heals.push({ item, slot, aim });
  }

  // 先施放全部治疗
  for (const heal of heals) {
    const targets = [];
    for (const c of heal.aim.cells) {
      const t = findFriendlyUnitOnCell(world, heal.item.owner, c.q, c.r);
      if (t >= 0) targets.push(t);
    }
    const appliedList = [];
    for (const t of targets) {
      if (world.uHp[t] >= world.uMaxHp[t]) continue;
      const rolled = rollHealAmount(world, world.uHeal[heal.slot]);
      const applied = Math.min(world.uMaxHp[t] - world.uHp[t], rolled);
      if (applied > 0) appliedList.push({ t, amount: applied });
    }
    if (appliedList.length === 0) {
      pushOutcome(world, heal.item.owner, 'heal', 'fizzled', stepNum, targets.length > 0 ? 'already_healthy' : 'out_of_range', world.unitIds[heal.slot]);
      continue;
    }
    for (const { t, amount } of appliedList) world.uHp[t] += amount;
    pushOutcome(world, heal.item.owner, 'heal', 'executed', stepNum, undefined, world.unitIds[heal.slot], opts.trackDetails ? { healed: appliedList.length } : undefined);
  }

  // 再结算全部攻击伤害（alive 标志在本步伤害全部结算后才改）
  const deaths = [];
  const recordedDeaths = new Set();
  for (const strike of strikes) {
    const item = strike.item;
    const a = item.a;
    const targets = []; // { kind: 'unit'|'headquarters', idx }
    let lockMissReason;
    if (strike.wasLocked) {
      const ls = strike.lockedSlot;
      if (ls >= 0 && world.uAlive[ls] && hexDistCoords(world.uQ[strike.slot], world.uR[strike.slot], world.uQ[ls], world.uR[ls]) <= strike.range) {
        targets.push({ kind: 'unit', idx: ls });
      } else {
        lockMissReason = ls >= 0 ? 'target_escaped' : 'target_gone';
      }
    } else {
      for (const c of strike.aim.cells) {
        const ci = board.idxAt(c.q, c.r);
        const occ = ci >= 0 ? world.occ[ci] : -1;
        if (occ === -1) continue;
        if (occ >= 0) {
          if (world.uOwner[occ] !== item.owner) targets.push({ kind: 'unit', idx: occ });
        } else {
          const hpP = -occ - 2;
          if (hpP !== item.owner) targets.push({ kind: 'headquarters', idx: hpP });
        }
      }
    }

    if (targets.length === 0) {
      pushOutcome(world, item.owner, 'attack', 'missed', stepNum, lockMissReason, world.unitIds[strike.slot], opts.trackDetails ? { q: a.q, r: a.r, locked: Boolean(strike.wasLocked) } : undefined);
      continue;
    }

    for (const target of targets) {
      if (target.kind === 'unit') {
        const t = target.idx;
        const dmg = rollDamage(world, strike.atk, world.uDef[t]);
        const hpBefore = world.uHp[t];
        const actual = Math.min(hpBefore, dmg);
        world.uHp[t] = Math.max(0, hpBefore - dmg);
        const key = 'u' + t;
        if (world.uHp[t] === 0 && !recordedDeaths.has(key)) {
          recordedDeaths.add(key);
          deaths.push({ kind: 'unit', idx: t, killer: item.owner });
          world.stUnitsDestroyed[item.owner] += 1;
          if (world.pStatus[item.owner] === 1) world.stKillVal[item.owner] += world.uCost[t];
        }
        void actual;
      } else {
        const p = target.idx;
        const dmg = rollDamage(world, strike.atk, world.hqDef[p]);
        const hpBefore = world.hqHp[p];
        const actual = Math.min(hpBefore, dmg);
        world.hqHp[p] = Math.max(0, hpBefore - dmg);
        world.stHqDmg[item.owner] += actual;
        const key = 'h' + p;
        if (world.hqHp[p] === 0 && !recordedDeaths.has(key)) {
          recordedDeaths.add(key);
          deaths.push({ kind: 'headquarters', idx: p, killer: item.owner });
        }
      }
    }
    pushOutcome(world, item.owner, 'attack', 'executed', stepNum, undefined, world.unitIds[strike.slot], opts.trackDetails ? { q: a.q, r: a.r, hits: targets.length } : undefined);
  }

  // 死亡与淘汰（HQ 被摧毁立即标记淘汰并移除其单位/中立化其据点）
  for (const death of deaths) {
    if (death.kind === 'unit') {
      world.uAlive[death.idx] = 0;
      world.uHp[death.idx] = Math.max(0, world.uHp[death.idx]);
    } else {
      const p = death.idx;
      world.hqAlive[p] = 0;
      world.hqHp[p] = 0;
      // markPlayerEliminated：先按当前状态冻结分数（此时其他未处理死亡单位仍 alive）
      const elimScore = scorePlayerWorld(world, p);
      world.frozenScore[p] = elimScore;
      world.pStatus[p] = 0;
      world.stPlayersElim[death.killer] = (world.stPlayersElim[death.killer] ?? 0) + 1;
      for (let i = 0; i < world.U; i++) {
        if (world.uOwner[i] === p) { world.uAlive[i] = 0; world.uHp[i] = 0; }
      }
      for (let c = 0; c < world.cpOwner.length; c++) {
        if (world.cpOwner[c] === p) world.cpOwner[c] = -1;
      }
      world.hqAlive[p] = 0; world.hqHp[p] = 0;
    }
  }

  if (world.isAnnihilationElim) {
    for (let p = 0; p < world.P; p++) {
      if (world.pStatus[p] !== 1) continue;
      let hasUnit = false;
      for (let i = 0; i < world.U; i++) if (world.uOwner[i] === p && world.uAlive[i]) { hasUnit = true; break; }
      if (!hasUnit && !world._zeroAtStart?.has(p)) {
        world.frozenScore[p] = scorePlayerWorld(world, p);
        world.pStatus[p] = 0;
      }
    }
  }

  // 步末刷新一次干净占用表（清掉本步死亡单位），保证规划/评估读 world.occ 与活单位一致
  rebuildOccupancy(world, world.occ);

  // endingFor
  const active = activePlayerIndices(world);
  if (active.length === 0) return { winner: null, reason: 'mutual_annihilation' };
  if (active.length === 1) {
    if (world.isAnnihilationElim && world._zeroAtStart?.has(active[0])) {
      let hasU = false;
      for (let i = 0; i < world.U; i++) if (world.uOwner[i] === active[0] && world.uAlive[i]) hasU = true;
      if (!hasU) return null;
    }
    return { winner: world.playerIds[active[0]], reason: 'last_player_standing' };
  }
  return null;
}

function hexDistCoords(q1, r1, q2, r2) {
  const dq = q1 - q2, dr = r1 - r2;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

function buildDetail(world, a, unitId) {
  const d = { unitId };
  if (a.type === 'deploy') { d.unitType = a.unitType; d.fromId = a.fromId; }
  if (typeof a.q === 'number') d.q = a.q;
  if (typeof a.r === 'number') d.r = a.r;
  return d;
}

/** 轮首准备：捕获 planTimePositions（锁定用）、清零级联/攻击计数。一轮只调用一次。 */
export function prepareRoundStartWorld(world) {
  world.failed.fill(0);
  world.atkCount.fill(0);
  world.stFailCount.fill(0);
  world.stMissCount.fill(0);
  if (world._extraFailedIds) world._extraFailedIds.clear();
  if (world.trackOutcomes) for (let p = 0; p < world.P; p++) world.outcomes[p] = [];

  for (let i = 0; i < world.U; i++) {
    if (world.uAlive[i]) {
      world.rsValid[i] = 1;
      world.rsQ[i] = world.uQ[i];
      world.rsR[i] = world.uR[i];
    } else {
      world.rsValid[i] = 0;
    }
  }

  if (world.isAnnihilationElim) {
    world._zeroAtStart = new Set(world.turnOrder.filter(p => {
      if (world.pStatus[p] !== 1) return false;
      for (let i = 0; i < world.U; i++) if (world.uOwner[i] === p && world.uAlive[i]) return false;
      return true;
    }));
  }
}

/** 完整一轮的分步结算（在给定 world 副本上原地跑全部步，不执行轮界收入/占点/裁决）。 */
export function resolveRoundStepsWorld(world, queuesByOwnerIdx, opts = {}) {
  prepareRoundStartWorld(world);
  const order = world.turnOrder.filter(p => world.pStatus[p] === 1);

  let maxSteps = 0;
  for (const p of order) {
    const q = queuesByOwnerIdx[p] ?? [];
    if (q.length > maxSteps) maxSteps = q.length;
  }

  let steps = 0;
  let ending = null;
  for (let step = 1; step <= maxSteps; step++) {
    if (world.phase === 'game_over') break;
    const stepItems = [];
    for (const owner of order) {
      if (world.pStatus[owner] !== 1) continue;
      const a = (queuesByOwnerIdx[owner] ?? [])[step - 1];
      if (a) stepItems.push({ owner, a });
    }
    if (stepItems.length === 0) continue;
    steps = step;
    ending = resolveStepInPlace(world, stepItems, step, opts);
    if (ending) break;
  }

  return { steps, ending, outcomes: world.outcomes };
}

/** 完整一轮结算（镜像 simultaneous.ts resolveRound 全部流程，含轮界与终局），原地修改 world。 */
export function resolveRoundWorld(world, queuesByOwnerIdx, opts = {}) {
  const roundNumber = world.roundNumber;
  const { ending } = resolveRoundStepsWorld(world, queuesByOwnerIdx, opts);

  if (ending) {
    endGameWorld(world, ending.winner === null ? -2 : world.pIdxOf.get(ending.winner), ending.reason);
    return { gameOver: true, reason: ending.reason };
  }
  if (world.phase === 'game_over') {
    if (!world.resultScores) endGameWorld(world, world.winnerIdx, world.reason ?? 'last_player_standing');
    return { gameOver: true, reason: world.reason };
  }

  captureControlPointsWorld(world);
  accumulateControlHoldWorld(world);
  if (adjudicateAtTurnLimitWorld(world)) {
    return { gameOver: true, reason: world.reason };
  }

  grantComebackSuppliesWorld(world);
  world.roundNumber += 1;
  collectIncomeAndRepairWorld(world);
  void roundNumber;
  return { gameOver: false };
}

/**
 * 为轮界评估准备：占点 + 流量累计（模拟若现在结束一轮的控制点归属与流量），
 * 但不改轮号/补给（供 planner 评估 round 末净结果）。
 */
export function applyEndOfRoundForEval(world) {
  captureControlPointsWorld(world);
  accumulateControlHoldWorld(world);
  if (world.maxTurns !== null && world.roundNumber >= world.maxTurns) {
    adjudicateAtTurnLimitWorld(world);
    return true;
  }
  return false;
}

/** 若轮未因 maxTurns 结束，投影进入下一轮的收入/维修/翻盘补给（用于战略层跨轮评估）。 */
export function advanceRoundBoundaryForEval(world) {
  if (world.phase === 'game_over') return;
  grantComebackSuppliesWorld(world);
  world.roundNumber += 1;
  collectIncomeAndRepairWorld(world);
  world.failed.fill(0);
  world.atkCount.fill(0);
}

/**
 * 从内部动作对象构造对外 decide 返回格式。
 */
export function toExternalAction(a) {
  if (!a) return null;
  switch (a.type) {
    case 'move': return { type: 'move', payload: { unitId: a.unitId, q: a.q, r: a.r } };
    case 'attack': return { type: 'attack', payload: { attackerId: a.attackerId, q: a.q, r: a.r } };
    case 'heal': return { type: 'heal', payload: { supportId: a.supportId, q: a.q, r: a.r } };
    case 'deploy': return { type: 'deploy', payload: { unitType: a.unitType, fromId: a.fromId, q: a.q, r: a.r } };
    case 'demolish': return { type: 'demolish', payload: { unitId: a.unitId, q: a.q, r: a.r } };
    case 'wait': return { type: 'wait', payload: {} };
    default: return null;
  }
}

/**
 * 计划期合法性镜像（与 planning.ts queue*Action 的 check* 完全一致）。
 * 输入 plain 参数：
 *   game 或 board/config + positions 投影 Map + terrain 投影 Map/Uint8Array。
 * 我们提供一个直接基于真实 `game` 视图（sanitized）与前缀队列的校验器供 planner 候选自检：
 */
export function validateActionForQueue(board, config, viewState, queue, a, owner) {
  // viewState: { units (own visible list with id), headquarters, controlPoints, resources, players }
  const limit = config.balance?.actionsPerTurn ?? 5;
  if ((queue?.length ?? 0) >= limit) return false;
  if (a.type === 'wait') return true;

  const ownUnitById = new Map();
  for (const u of viewState.units ?? []) if (u.owner === owner && u.alive !== false) ownUnitById.set(u.id, u);

  // 投影位置与投影地形（镜像 projectPlanQueue）
  const positions = new Map();
  const terrainOverride = new Map();
  for (const item of queue ?? []) {
    const uid = item.unitId ?? item.attackerId ?? item.supportId;
    if (item.type === 'move' && item.unitId && Number.isFinite(item.q) && Number.isFinite(item.r)) {
      positions.set(item.unitId, { q: item.q, r: item.r });
    } else if (item.type === 'demolish' && Number.isFinite(item.q) && Number.isFinite(item.r)) {
      terrainOverride.set(item.q + ',' + item.r, 0);
    }
    void uid;
  }
  const terrainAtIdx = idx => {
    if (idx < 0) return 2;
    const key = board.qArr[idx] + ',' + board.rArr[idx];
    return terrainOverride.has(key) ? terrainOverride.get(key) : board.baseTerrain[idx];
  };
  const projectedPosOf = uid => positions.get(uid) ?? (ownUnitById.get(uid) ? { q: ownUnitById.get(uid).q, r: ownUnitById.get(uid).r } : null);

  if (a.type === 'move') {
    const u = ownUnitById.get(a.unitId);
    if (!u) return false;
    const from = projectedPosOf(a.unitId);
    if (!from || (from.q === a.q && from.r === a.r)) return false;
    const toIdx = board.idxAt(a.q, a.r);
    if (toIdx < 0 || terrainAtIdx(toIdx) !== 0) return false;
    // 需要按投影地形 BFS：若 queue 有 demolish，构造临时地形数组
    let terrArr = board.baseTerrain;
    if (terrainOverride.size > 0) {
      terrArr = new Uint8Array(board.baseTerrain);
      for (const [k] of terrainOverride) terrArr[board.idxAt(...k.split(',').map(Number))] = 0;
    }
    const fromIdx = board.idxAt(from.q, from.r);
    return isTerrainReachable(board, terrArr, fromIdx, toIdx, u.moveRange ?? config.units[u.type]?.moveRange ?? 0);
  }

  if (a.type === 'attack') {
    const u = ownUnitById.get(a.attackerId);
    if (!u) return false;
    const attLimit = config.balance.attacksPerUnit ?? 1;
    let used = 0;
    for (const item of queue ?? []) if (item.type === 'attack' && item.attackerId === a.attackerId) used++;
    if (used >= attLimit) return false;
    const from = projectedPosOf(a.attackerId);
    if (!from) return false;
    const range = u.attackRange ?? config.units[u.type]?.attackRange ?? 0;
    return Boolean(coveredCells(board, from.q, from.r, config.units[u.type], 'attackShape', a.q, a.r, range) && board.idxAt(a.q, a.r) >= 0);
  }

  if (a.type === 'heal') {
    const u = ownUnitById.get(a.supportId);
    if (!u || u.type !== 'support') return false;
    const from = projectedPosOf(a.supportId);
    if (!from) return false;
    const spec = config.units[u.type] ?? {};
    const range = spec.healRange ?? u.attackRange ?? 0;
    return Boolean(coveredCells(board, from.q, from.r, spec, 'healShape', a.q, a.r, range) && board.idxAt(a.q, a.r) >= 0);
  }

  if (a.type === 'deploy') {
    const spec = config.units[a.unitType];
    if (!spec) return false;
    const ownHq = viewState.headquarters?.[owner];
    let origin = null;
    if (ownHq && ownHq.id === a.fromId && ownHq.alive !== false && config.balance?.deployFromHq !== false) origin = ownHq;
    if (!origin) {
      for (const cp of viewState.controlPoints ?? []) {
        if (cp.id !== a.fromId || cp.owner !== owner) continue;
        const ct = config.balance?.controlPointTypes?.[cp.kind];
        if (ct?.canDeploy === false) continue;
        origin = cp;
        break;
      }
    }
    if (!origin) return false;
    const toIdx = board.idxAt(a.q, a.r);
    if (toIdx < 0 || terrainAtIdx(toIdx) !== 0) return false;
    if (hexDistSimple(origin.q, origin.r, a.q, a.r) !== 1) return false;
    let discount = 0;
    for (const cp of viewState.controlPoints ?? []) {
      if (cp.id === a.fromId && cp.owner === owner) {
        discount = config.balance?.controlPointTypes?.[cp.kind]?.deployDiscount ?? 0;
        break;
      }
    }
    const cost = spec.cost - Math.min(spec.cost, discount);
    let spend = 0;
    for (const item of queue ?? []) {
      if (item.type !== 'deploy') continue;
      const ispec = config.units[item.unitType];
      if (!ispec) continue;
      let d2 = 0;
      for (const cp of viewState.controlPoints ?? []) {
        if (cp.id === item.fromId && cp.owner === owner) { d2 = config.balance?.controlPointTypes?.[cp.kind]?.deployDiscount ?? 0; break; }
      }
      spend += ispec.cost - Math.min(ispec.cost, d2);
    }
    const supplies = viewState.resources?.[owner]?.supplies;
    if (supplies === undefined || supplies - spend < cost) return false;
    return true;
  }

  if (a.type === 'demolish') {
    const u = ownUnitById.get(a.unitId);
    if (!u || u.type !== 'heavy') return false;
    const toIdx = board.idxAt(a.q, a.r);
    if (toIdx < 0 || terrainAtIdx(toIdx) !== 2) return false;
    const from = projectedPosOf(a.unitId);
    if (!from || hexDistSimple(from.q, from.r, a.q, a.r) > 1) return false;
    return true;
  }

  return false;
}

function hexDistSimple(q1, r1, q2, r2) {
  const dq = q1 - q2, dr = r1 - r2;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}
