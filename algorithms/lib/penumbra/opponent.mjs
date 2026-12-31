// algorithms/lib/penumbra/opponent.mjs
//
// penumbra 的对手策略模型（scenario rollout 用）：
// 为每个敌方座位在候选剧本策略（rush / objective / turtle / guerrilla / heavy / sniper）下生成每一步动作，
// 使假想敌人会移动、占点、射击、治疗与部署，而不是静止挨打。
//
// 感知公平约束：假想 rollout 中的敌方策略只“感知”到自身单位/HQ/己方据点视野范围内的我方单位
// （按 config.fog.vision 半径与 LOS 计算），HQ 与据点公开可见——避免对手模型在假想世界里变成全知神枪手。
//
// 性能：热循环全部走 getAimTable 的 standAims（预算覆盖格 cellIdx 与规范点击格）与 canHit 矩阵、
// distMatrix 距离矩阵，零 coveredCells 分配、零 Set 分配。

import { DIRS, visionRadiusFor, hasLineOfSight, getAimTable, getRangeCellIndices, coveredCells, makeSeatFrame, compareFramePos } from './board.mjs';

const POLICY_SPECS = {
  rush: {
    hqW: 3.4, cpW: 0.55, riskA: 0.5, attackW: 1.4, kite: 0.4, healW: 0.8, defend: 0.2, spread: -0.2,
    build: { infantry: 1.7, ranger: 1.3, scout: 0.7, heavy: 0.5, support: 0.25 },
  },
  objective: {
    hqW: 0.8, cpW: 2.5, riskA: 0.85, attackW: 1.05, kite: 0.9, healW: 1.1, defend: 0.6, spread: 0.1,
    build: { infantry: 2.1, scout: 1.1, ranger: 1.2, heavy: 0.9, support: 0.8 },
  },
  turtle: {
    hqW: 0.4, cpW: 1.0, riskA: 1.35, attackW: 1.1, kite: 1.2, healW: 1.4, defend: 2.4, spread: 0.2,
    build: { heavy: 1.6, ranger: 1.7, infantry: 1.3, support: 1.2, scout: 0.5 },
  },
  guerrilla: {
    hqW: 0.9, cpW: 1.4, riskA: 1.05, attackW: 0.95, kite: 2.0, healW: 0.8, defend: 0.2, spread: 1.5,
    build: { scout: 2.6, infantry: 1.2, ranger: 1.2, heavy: 0.25, support: 0.35 },
  },
  heavy: {
    hqW: 1.4, cpW: 1.3, riskA: 0.6, attackW: 1.25, kite: 0.2, healW: 1.6, defend: 0.6, spread: -0.8,
    build: { heavy: 2.6, support: 1.4, infantry: 1.1, ranger: 0.5, scout: 0.3 },
  },
  sniper: {
    hqW: 2.8, cpW: 0.7, riskA: 0.95, attackW: 1.15, kite: 1.6, healW: 1.0, defend: 0.2, spread: 0.3,
    build: { ranger: 2.6, scout: 1.1, infantry: 0.6, support: 0.5, heavy: 0.3 },
  },
};

export function getPolicySpec(kind) {
  return POLICY_SPECS[kind] ?? POLICY_SPECS.objective;
}

for (const k of Object.keys(POLICY_SPECS)) {
  POLICY_SPECS[k].buildTop3 = Object.entries(POLICY_SPECS[k].build).slice(0, 3);
}

// 共享热路径缓冲：chooseOpponentStepAction 同步非递归执行，掩码/索引只在本函数内立即消费，绝不跨调用保留。
let sharedMaskBuf = new Uint8Array(1024);
const OPP_PERCEIVED_CI = new Int16Array(1024);
const OPP_MY_UNITS = new Int16Array(1024);
const OPP_MY_CIS = new Int16Array(1024);
const OPP_EHQ_P = new Int16Array(16);
const OPP_EHQ_CI = new Int16Array(16);

// 静态表缓存：挂在 board 对象弱引用上（同一棋盘地形 hash 共享同一个 board 对象）
const tableCache = new WeakMap();
function getTables(world) {
  let byConfig = tableCache.get(world.config);
  if (!byConfig) {
    byConfig = new Map();
    for (const ty of Object.keys(world.config.units ?? {})) {
      byConfig.set(ty, getAimTable(world.board, ty, world.config));
    }
    tableCache.set(world.config, byConfig);
  }
  return byConfig;
}

// 可见格列表缓存：key = terrainStamp，value = Map<ci * 16 + lim, Int16Array>
// 视野可见格只取决于静态地形遮挡（同地形版本下所有单位/视角共用同一份 LOS 结果），预计算一次后 O(可见格数) 标记。
const visListCache = new WeakMap();
function visibleListFor(board, terr, ci, lim, stamp) {
  let byStamp = visListCache.get(board);
  if (!byStamp) { byStamp = new Map(); visListCache.set(board, byStamp); }
  let byCell = byStamp.get(stamp);
  if (!byCell) { byCell = new Map(); byStamp.set(stamp, byCell); }
  const key = ci * 16 + lim;
  const hit = byCell.get(key);
  if (hit) return hit;
  const cells = getRangeCellIndices(board, ci, lim);
  const list = [];
  for (let k = 0; k < cells.length; k++) {
    const j = cells[k];
    if (hasLineOfSight(board, terr, ci, j)) list.push(j);
  }
  const arr = Int16Array.from(list);
  if (byCell.size > 12000) byCell.clear();
  byCell.set(key, arr);
  return arr;
}

export function computePerceivedMask(world, pidIdx, outBuf = null) {
  const { board, config } = world;
  const mask = outBuf && outBuf.length >= board.n ? outBuf : new Uint8Array(board.n);
  mask.fill(0, 0, board.n);
  const terr = world.cellTerrain;
  const stamp = world.terrainStamp ?? 0;

  const addSource = (ci, radius) => {
    if (ci < 0) return;
    const lim = Math.min(8, radius);
    if (lim <= 0) { mask[ci] = 1; return; }
    const list = visibleListFor(board, terr, ci, lim, stamp);
    for (let k = 0; k < list.length; k++) mask[list[k]] = 1;
  };

  for (let i = 0; i < world.U; i++) {
    if (!world.uAlive[i] || world.uOwner[i] !== pidIdx) continue;
    addSource(world.uCell[i], visionRadiusFor(config, world.uType[i]));
  }
  if (world.hqAlive[pidIdx]) addSource(board.idxAt(world.hqQ[pidIdx], world.hqR[pidIdx]), 1);
  for (let c = 0; c < world.cpOwner.length; c++) {
    if (world.cpOwner[c] === pidIdx) addSource(world.cpCellIdx[c], 1);
  }
  return mask;
}

export function chooseOpponentStepAction(world, pidIdx, policyKind, stepNum, perceivedMask, tablesByType) {
  const P = POLICY_SPECS[policyKind] ?? POLICY_SPECS.objective;
  const { board, config } = world;
  const n = board.n;
  const distM = board.distMatrix;
  const tables = tablesByType ?? getTables(world);

  // 感知掩码：复用共享缓冲（仅本函数内消费）
  let mask = perceivedMask;
  if (!mask) {
    if (sharedMaskBuf.length < board.n) sharedMaskBuf = new Uint8Array(board.n * 2);
    mask = computePerceivedMask(world, pidIdx, sharedMaskBuf);
  }

  const attackLimit = config.balance?.attacksPerUnit ?? 1;
  const minD = config.balance?.minimumDamage ?? 1;

  // 收集可感知到的敌军（cellIdx 列表）与存活敌方 HQ（预存 cellIdx 避免内层字符串键查询）
  const perceivedIdx = OPP_PERCEIVED_CI;
  let perceivedCount = 0;
  for (let i = 0; i < world.U; i++) {
    if (!world.uAlive[i] || world.uOwner[i] === pidIdx) continue;
    const ci = world.uCell[i];
    if (ci >= 0 && mask[ci]) perceivedIdx[perceivedCount++] = ci;
  }
  const enemyHqP = OPP_EHQ_P;
  const enemyHqCi = OPP_EHQ_CI;
  let enemyHqCount = 0;
  for (let p = 0; p < world.P; p++) {
    if (p !== pidIdx && world.hqAlive[p] && world.pStatus[p] === 1) {
      enemyHqP[enemyHqCount] = p;
      enemyHqCi[enemyHqCount] = board.idxAt(world.hqQ[p], world.hqR[p]);
      enemyHqCount++;
    }
  }

  const myUnits = OPP_MY_UNITS;
  const myUnitCi = OPP_MY_CIS;
  let myCount = 0;
  for (let u = 0; u < world.U; u++) {
    if (world.uAlive[u] && world.uOwner[u] === pidIdx) {
      myUnits[myCount] = u;
      myUnitCi[myCount] = world.uCell[u];
      myCount++;
    }
  }

  let bestScore = 1.0;
  let bestType = 'wait', bestQ = 0, bestR = 0, bestUnitId = null, bestUnitType = null, bestFromId = null;
  // 对手自身 HQ 为原点的局部等变 frame：同分时用等变位置键决胜，消除 standAims / BFS 绝对方向顺序带来的旋转偏置
  const oppFrame = getOppFrame(board, world.hqQ[pidIdx], world.hqR[pidIdx]);
  const selPrLess = (cA, pA, cB, pB) => pA < pB || (pA === pB && compareFramePos(oppFrame, board.qArr[cA], board.rArr[cA], board.qArr[cB], board.rArr[cB]) < 0);

  const commitBest = (score, type, q, r, unitId, unitType, fromId) => {
    if (score > bestScore || (score === bestScore && bestType !== 'wait' && compareFramePos(oppFrame, q ?? 0, r ?? 0, bestQ, bestR) < 0)) {
      bestScore = score;
      bestType = type; bestQ = q ?? 0; bestR = r ?? 0;
      bestUnitId = unitId ?? null; bestUnitType = unitType ?? null; bestFromId = fromId ?? null;
    }
  };

  // 1) 攻击（用预计算 standAims，无 coveredCells 分配）
  for (let mi = 0; mi < myCount; mi++) {
    const u = myUnits[mi];
    if (world.failed[u] || world.atkCount[u] >= attackLimit || world.uRange[u] <= 0) continue;
    const fromCi = world.uCell[u];
    if (fromCi < 0) continue;
    const at = tables.get(world.uType[u]);
    if (!at) continue;
    const shots = at.standAims[fromCi];
    const atk = world.uAtk[u];
    const isLock = Boolean(world.uSpec[u]?.attackLock);

    for (let s = 0; s < shots.length; s++) {
      const shot = shots[s];
      const cells = shot.cells;
      let score = 0;
      let any = false;
      if (isLock && shot.isLockCandidate === undefined) {
        // 锁定候选标记：standAims 未标 isLockCandidate，直接对锁定单位做下面精确判断
      }
      for (let k = 0; k < cells.length; k++) {
        const ci = cells[k];
        if (ci < 0) continue;
        const occ = world.occ[ci];
        if (occ === -1) continue;
        if (occ >= 0) {
          if (world.uOwner[occ] === pidIdx) continue;
          // 非锁定目标可能移动走开（锁定射击若该格在计划时就是目标位置则由 sim 精确结算；这里给概率估计）
          const stayP = isLock ? 0.85 : (world.uMove[occ] > 0 ? 0.55 : 0.85);
          const ed = Math.max(minD, atk - world.uDef[occ]);
          const hpBefore = world.uHp[occ];
          const dmg = hpBefore < ed ? hpBefore : ed;
          const valScale = 1 + (world.uCost[occ] || 50) / 120;
          score += stayP * (dmg * 2.5 * valScale + (ed >= hpBefore ? 42 * valScale : 0)) * P.attackW;
          any = true;
        } else {
          const hpOwner = -occ - 2;
          if (hpOwner === pidIdx || !world.hqAlive[hpOwner]) continue;
          const ed = Math.max(minD, atk - world.hqDef[hpOwner]);
          const hqHp = world.hqHp[hpOwner];
          const dmg = hqHp < ed ? hqHp : ed;
          score += (dmg * 3.4 * P.hqW + (ed >= hqHp ? 3000 : 0)) * P.attackW;
          any = true;
        }
      }
      if (!any) continue;
      commitBest(score, 'attack', shot.q, shot.r, world.unitIds[u], null, null);
    }

    // attackLock 特例：点击可见敌军当前格会锁定该 unitId（即使它离开点击格仍可命中）——
    // standAims 已包含点击敌军当前格的单格瞄准，上面 stayP=0.85 已体现。
  }

  // 2) 治疗（support 专属，少量方向）
  for (let mi = 0; mi < myCount; mi++) {
    const u = myUnits[mi];
    if (world.uType[u] !== 'support' || world.failed[u]) continue;
    const healPower = world.uHeal[u];
    if (!(healPower > 0)) continue;
    const fq = world.uQ[u], fr = world.uR[u];
    const spec = world.uSpec[u];
    const healRange = world.uHealRange[u] || world.uRange[u] || 1;
    // 直接枚举 self + 6 邻格方向（arc）或伤员位置（single），最多 8 次 coveredCells
    for (let d = -1; d < 6; d++) {
      const aq = d === -1 ? fq : fq + DIRS[d].q;
      const ar = d === -1 ? fr : fr + DIRS[d].r;
      if (board.idxAt(aq, ar) < 0) continue;
      const aim = aimForHeal(board, fq, fr, spec, aq, ar, healRange);
      if (!aim) continue;
      let totalHeal = 0;
      for (let ci = 0; ci < aim.length; ci++) {
        const c = aim[ci];
        if (c < 0) continue;
        for (let k = 0; k < myCount; k++) {
          const w = myUnits[k];
          if (world.uHp[w] < world.uMaxHp[w] && myUnitCi[k] === c) {
            const miss = world.uMaxHp[w] - world.uHp[w];
            totalHeal += miss < healPower + 3 ? miss : healPower + 3;
          }
        }
      }
      if (totalHeal > 0) commitBest(totalHeal * 2.8 * P.healW, 'heal', aq, ar, world.unitIds[u], null, null);
    }
  }

  // 3) 移动
  // 预取我方 HQ 受威胁状态（防守反击用）
  const ownHqCi = world.hqAlive[pidIdx] ? board.idxAt(world.hqQ[pidIdx], world.hqR[pidIdx]) : -1;
  let ownHqThreatened = false;
  if (P.defend > 0.5 && world.hqAlive[pidIdx] && ownHqCi >= 0) {
    for (let k = 0; k < perceivedCount; k++) {
      if (distM[perceivedIdx[k] * n + ownHqCi] <= 7) { ownHqThreatened = true; break; }
    }
  }

  for (let mi = 0; mi < myCount; mi++) {
    const u = myUnits[mi];
    if (world.failed[u] || world.uMove[u] <= 0) continue;
    const fromCi = myUnitCi[mi];
    if (fromCi < 0) continue;
    const at = tables.get(world.uType[u]);
    const canHitRowBase = fromCi * n;
    const moveR = world.uMove[u], range = world.uRange[u];
    const atk = world.uAtk[u], def = world.uDef[u], hpFrac = world.uHp[u] / world.uMaxHp[u];

    const scoreAt = pi => {
      let v = 0;
      if (enemyHqCount) {
        let minHqD = 99, hqBonusHp = 1;
        for (let h = 0; h < enemyHqCount; h++) {
          const d = distM[pi * n + enemyHqCi[h]];
          if (d < minHqD) {
            minHqD = d;
            const hpP = enemyHqP[h];
            hqBonusHp = 1 + (150 - world.hqHp[hpP] > 0 ? 150 - world.hqHp[hpP] : 0) / 150;
          }
        }
        v -= minHqD * 5.2 * P.hqW * hqBonusHp;
        if (range > 0 && at) {
          for (let h = 0; h < enemyHqCount; h++) {
            if (at.canHit[pi * n + enemyHqCi[h]]) { v += 14 * P.hqW; break; }
          }
        }
      }
      for (let c = 0; c < world.cpOwner.length; c++) {
        const cpci = world.cpCellIdx[c];
        const d = distM[pi * n + cpci];
        const cpOwner = world.cpOwner[c];
        if (world.uCanCapture[u]) {
          if (cpOwner !== pidIdx) {
            v += (12 - (d < 12 ? d : 12)) * 3.2 * P.cpW;
            if (d === 0) v += 28 * P.cpW;
          } else if (P.defend > 0.5) {
            v += (6 - (d < 6 ? d : 6)) * 1.5 * P.defend;
          }
        } else if (P.healW > 1.3) {
          v -= d * 0.4 * P.cpW;
        }
      }
      let threat = 0, nearestP = 99;
      for (let k = 0; k < perceivedCount; k++) {
        const eci = perceivedIdx[k];
        const d = distM[pi * n + eci];
        if (d < nearestP) nearestP = d;
        if (d <= moveR + range) threat += (atk * 0.5) * (d <= range ? 1 : 0.45);
      }
      v -= threat * 0.5 * P.riskA * (hpFrac < 0.45 ? 1.6 : 1);
      if (P.kite > 0.5 && range > 1 && nearestP < 99) {
        const comfort = range < 3 ? range : 3;
        if (nearestP < comfort && world.uType[u] !== 'heavy') v -= (comfort - nearestP) * 8 * P.kite;
      }
      if (world.atkCount[u] < attackLimit && range > 0 && at) {
        for (let k = 0; k < perceivedCount; k++) {
          const eci = perceivedIdx[k];
          if (at.canHit[pi * n + eci]) { v += 18 * P.attackW; break; }
        }
      }
      if (P.spread !== 0) {
        let minMate = 99;
        for (let k = 0; k < myCount; k++) {
          if (myUnits[k] === u) continue;
          const d = distM[pi * n + myUnitCi[k]];
          if (d < minMate) minMate = d;
        }
        if (minMate < 99) v += P.spread > 0 ? (minMate < 4 ? minMate : 4) * 2.5 * P.spread : -Math.abs(minMate - 2) * 3 * Math.abs(P.spread);
      }
      if (ownHqThreatened) {
        v -= distM[pi * n + ownHqCi] * 5.0 * P.defend;
      }
      return v;
    };

    const curV = scoreAt(fromCi);
    const reach = reachableCellsFast(board, fromCi, moveR);

    // 粗筛代理目标格：重装/游击看分配目标，通用取最近敌方 HQ 或最近非己据点
    let goalCi = enemyHqCi[0] ?? -1;
    if (P.hqW < 1.6 || goalCi === undefined) {
      let bestCpD = 999, bestCpi = -1;
      for (let c = 0; c < world.cpOwner.length; c++) {
        if (world.cpOwner[c] === pidIdx) continue;
        const d = distM[fromCi * n + world.cpCellIdx[c]];
        if (d < bestCpD) { bestCpD = d; bestCpi = world.cpCellIdx[c]; }
      }
      if (bestCpi >= 0) goalCi = bestCpi;
    }
    if (goalCi === undefined || goalCi < 0) goalCi = fromCi;

    const selCi = OPP_SEL_CI, selPr = OPP_SEL_PR;
    let selN = 0;
    const K = 8;
    for (let k = 0; k < reach.length; k++) {
      const ci = reach[k];
      if (world.occ[ci] !== -1 || ci === fromCi) continue;
      // 粗代理分：朝 goalCi 距离缩短 + CP 落点加成 + 减相邻敌威胁粗权重
      let pr = distM[ci * n + goalCi] * 10;
      for (let c = 0; c < world.cpOwner.length; c++) {
        if (world.cpCellIdx[c] === ci && world.cpOwner[c] !== pidIdx && world.uCanCapture[u]) { pr -= 35 * P.cpW; break; }
      }
      if (P.defend > 1 && ownHqThreatened) pr += distM[ci * n + ownHqCi] * 6 * P.defend;
      if (selN < K) {
        selCi[selN] = ci; selPr[selN] = pr; selN++;
        let j = selN - 1;
        while (j > 0 && selPrLess(selCi[j], selPr[j], selCi[j - 1], selPr[j - 1])) {
          const tc = selCi[j]; selCi[j] = selCi[j - 1]; selCi[j - 1] = tc;
          const tp = selPr[j]; selPr[j] = selPr[j - 1]; selPr[j - 1] = tp;
          j--;
        }
      } else if (selPrLess(ci, pr, selCi[K - 1], selPr[K - 1])) {
        selCi[K - 1] = ci; selPr[K - 1] = pr;
        let j = K - 1;
        while (j > 0 && selPrLess(selCi[j], selPr[j], selCi[j - 1], selPr[j - 1])) {
          const tc = selCi[j]; selCi[j] = selCi[j - 1]; selCi[j - 1] = tc;
          const tp = selPr[j]; selPr[j] = selPr[j - 1]; selPr[j - 1] = tp;
          j--;
        }
      }
    }

    let bestGain = 4.0, moveQ = 0, moveR2 = 0, hasMove = false;
    for (let k = 0; k < selN; k++) {
      const ci = selCi[k];
      const gain = scoreAt(ci) - curV;
      if (gain > bestGain) {
        bestGain = gain; moveQ = board.qArr[ci]; moveR2 = board.rArr[ci]; hasMove = true;
      }
    }
    if (hasMove) commitBest(bestGain, 'move', moveQ, moveR2, world.unitIds[u], null, null);
    void canHitRowBase;
  }

  // 4) 部署
  if (world.supplies[pidIdx] > 0) {
    // 部署粗筛：最多评估 3 个起点 × 前 3 个兵种（按 policy build 插入序），减少部署内层循环
    const origins = [];
    if (world.hqAlive[pidIdx] && config.balance?.deployFromHq !== false && world.hqIds[pidIdx]) {
      origins.push({ id: world.hqIds[pidIdx], ci: board.idxAt(world.hqQ[pidIdx], world.hqR[pidIdx]), isHq: true, kind: null });
    }
    for (let c = 0; c < world.cpOwner.length && origins.length < 3; c++) {
      if (world.cpOwner[c] !== pidIdx) continue;
      const kind = world.cpKind?.[c];
      const ct = kind ? config.balance?.controlPointTypes?.[kind] : null;
      if (ct?.canDeploy === false) continue;
      origins.push({ id: world.cpIds[c], ci: world.cpCellIdx[c], isHq: false, kind });
    }
    const buildEntries = P.buildTop3;
    const typeCounts = null;
    const countOfType = (ty) => { let c = 0; for (let k = 0; k < myCount; k++) if (world.uType[myUnits[k]] === ty) c++; return c; };
    let wounded = 0;
    for (let k = 0; k < myCount; k++) if (world.uHp[myUnits[k]] < world.uMaxHp[myUnits[k]]) wounded++;

    for (let o = 0; o < origins.length; o++) {
      const origin = origins[o];
      if (origin.ci < 0) continue;
      const discount = origin.isHq ? 0 : (config.balance?.controlPointTypes?.[origin.kind]?.deployDiscount ?? 0);
      for (const [type, baseWRaw] of buildEntries) {
        const spec = config.units?.[type];
        if (!spec) continue;
        const cost = Math.max(0, spec.cost - Math.min(spec.cost, discount));
        if (world.supplies[pidIdx] < cost) continue;
        const baseW = baseWRaw;
        const typeCnt = countOfType(type);
        const wType = type === 'support' && wounded === 0 && typeCnt >= 1 ? baseW * 0.2 : baseW;
        const nbrs = board.neighborsIdx;
        for (let d = 0; d < 6; d++) {
          const ci = nbrs[origin.ci * 6 + d];
          if (ci < 0 || world.cellTerrain[ci] !== 0 || world.occ[ci] !== -1) continue;
          let nearestEnemyHq = 30;
          for (let h = 0; h < enemyHqCount; h++) {
            const dd = distM[ci * n + enemyHqCi[h]];
            if (dd < nearestEnemyHq) nearestEnemyHq = dd;
          }
          let cpVal = 0;
          for (let c = 0; c < world.cpOwner.length; c++) {
            if (world.cpOwner[c] !== pidIdx) {
              const dd = distM[ci * n + world.cpCellIdx[c]];
              const v = 10 - (dd < 10 ? dd : 10);
              if (v > cpVal) cpVal = v;
            }
          }
          void baseWRaw;
          const score = wType * 8 + (16 - (nearestEnemyHq < 16 ? nearestEnemyHq : 16)) * P.hqW * 0.9 + cpVal * P.cpW * 0.7 - typeCnt * 1.5;
          commitBest(score, 'deploy', board.qArr[ci], board.rArr[ci], null, type, origin.id);
        }
      }
    }
  }

  if (bestType === 'wait') return { type: 'wait' };
  if (bestType === 'move') return { type: 'move', unitId: bestUnitId, q: bestQ, r: bestR };
  if (bestType === 'attack') return { type: 'attack', attackerId: bestUnitId, q: bestQ, r: bestR };
  if (bestType === 'heal') return { type: 'heal', supportId: bestUnitId, q: bestQ, r: bestR };
  if (bestType === 'deploy') return { type: 'deploy', unitType: bestUnitType, fromId: bestFromId, q: bestQ, r: bestR };
  return { type: 'wait' };
}

function aimForHeal(board, fq, fr, spec, aq, ar, healRange) {
  const aim = coveredCells(board, fq, fr, spec, 'healShape', aq, ar, healRange);
  return aim ? aim.cellIdx : null;
}

const oppFrameCache = new WeakMap();
function getOppFrame(board, hqQ, hqR) {
  let m = oppFrameCache.get(board);
  if (!m) { m = new Map(); oppFrameCache.set(board, m); }
  const key = hqQ * 1024 + hqR;
  let f = m.get(key);
  if (!f) { f = makeSeatFrame(board, { q: hqQ, r: hqR }); m.set(key, f); }
  return f;
}

const OPP_SEL_CI = new Int32Array(16);
const OPP_SEL_PR = new Float64Array(16);
const fastReachCache = new WeakMap();
function reachableCellsFast(board, fromIdx, moveRange) {
  let m = fastReachCache.get(board);
  if (!m) { m = new Map(); fastReachCache.set(board, m); }
  const key = fromIdx * 16 + moveRange;
  const hit = m.get(key);
  if (hit) return hit;
  // 用 board.mjs 的实现（忽略单位）
  const out = bfsPlain(board, fromIdx, moveRange);
  m.set(key, out);
  return out;
}

function bfsPlain(board, fromIdx, moveRange) {
  const n = board.n;
  const seen = new Int32Array(n).fill(-1);
  const q = new Int32Array(n * 2);
  let head = 0, tail = 0;
  q[tail++] = fromIdx; seen[fromIdx] = 0;
  const out = [];
  const nb = board.neighborsIdx;
  while (head < tail) {
    const cur = q[head++];
    const d = seen[cur];
    if (d >= moveRange) continue;
    for (let k = 0; k < 6; k++) {
      const nx = nb[cur * 6 + k];
      if (nx < 0 || seen[nx] !== -1 || board.baseTerrain[nx] !== 0) continue;
      seen[nx] = d + 1;
      q[tail++] = nx;
      out.push(nx);
    }
  }
  return out;
}

export function assignScenarioPolicies(oppModels, enemyPids, scenarioIdx, numScenarios, keys) {
  const out = new Map();
  for (let p = 0; p < enemyPids.length; p++) {
    const pid = enemyPids[p];
    const weights = oppModels[pid]?.weights;
    if (!weights) { out.set(pid, 'objective'); continue; }
    const frac = ((p * 0.37 + scenarioIdx * 0.19) % 1 + 1) % 1;
    const u = (scenarioIdx + frac) / numScenarios;
    let acc = 0;
    let chosen = keys[0];
    for (const k of keys) {
      acc += weights[k] ?? 0;
      if (u <= acc) { chosen = k; break; }
    }
    out.set(pid, chosen);
  }
  return out;
}
