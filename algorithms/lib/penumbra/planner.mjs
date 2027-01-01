// algorithms/lib/penumbra/planner.mjs
//
// penumbra（半影算法）整轮联合规划器（高性能版）：
// - 训练情景上的逐行动点多情景同步分步束搜索（greedy 暖启动保底完整计划 + 逐层完整比较 + 超时贪心补全）；
// - 独立验证情景复核（re-ranking）：对束搜索胜出的若干完整计划用另一组全新采样信念/对手策略情景重打分，
//   防止搜索过拟合少数训练情景；
// - 热路径零 Map 投影、零字符串 key 查找、预分配评分暂存与预计算移动/攻击静态表，使整轮搜索在预算内确定性完成。

import {
  DIRS, reachableCellIndices, bfsDistanceField, coveredCells,
  getAimTable, getThreatTable, getRangeCellIndices, compareFramePos,
} from './board.mjs';
import { cloneWorld, copyWorldInto, prepareRoundStartWorld, resolveStepInPlace } from './sim.mjs';
import { sampleHiddenScenario, createScenarioWorld } from './belief.mjs';
import { chooseOpponentStepAction, assignScenarioPolicies } from './opponent.mjs';

const POLICY_KEYS = ['rush', 'objective', 'turtle', 'guerrilla', 'heavy', 'sniper'];

export function getStaticBoardData(board, config, view) {
  let byCfg = staticCache.get(board);
  if (!byCfg) { byCfg = new Map(); staticCache.set(board, byCfg); }
  const cpSig = (view.controlPoints ?? []).map(c => `${c.q},${c.r}`).join(';');
  const hqSig = Object.entries(view.headquarters ?? {}).map(([id, h]) => `${id}:${h.q},${h.r}`).join(';');
  const key = `${board.terrainVersion ?? 0}|${config.name ?? ''}|${cpSig}|${hqSig}|${config.balance?.damageVarianceRange}|${config.balance?.minimumDamage}`;
  const hit = byCfg.get(key);
  if (hit) return hit;

  const cpDist = (view.controlPoints ?? []).map(cp => {
    const ci = board.idxAt(cp.q, cp.r);
    return bfsDistanceField(board, board.baseTerrain, ci >= 0 ? [ci] : []);
  });
  const hqDistByPlayer = new Map();
  for (const [pid, hq] of Object.entries(view.headquarters ?? {})) {
    const ci = board.idxAt(hq.q, hq.r);
    hqDistByPlayer.set(pid, bfsDistanceField(board, board.baseTerrain, ci >= 0 ? [ci] : []));
  }
  const aimTables = new Map(), threatTables = new Map();
  for (const ty of Object.keys(config.units ?? {})) {
    aimTables.set(ty, getAimTable(board, ty, config));
    threatTables.set(ty, getThreatTable(board, config, ty));
  }
  const d = { cpDist, hqDistByPlayer, aimTables, threatTables };
  byCfg.set(key, d);
  return d;
}
const staticCache = new WeakMap();

export function computeBuildPriorities(view, owner, belief) {
  const config = view.config;
  const units = config.units ?? {};
  const counts = {};
  let total = 0, wounded = 0, capturers = 0;
  for (const u of belief.ownUnits) {
    counts[u.type] = (counts[u.type] ?? 0) + 1;
    total++;
    if (u.hp < u.maxHp * 0.85) wounded++;
    if (u.canCapture) capturers++;
  }
  const unownedCps = (view.controlPoints ?? []).filter(c => c.owner !== owner).length;
  const priorities = {};
  for (const [type, spec] of Object.entries(units)) {
    const cost = spec.cost ?? 60;
    const hp = spec.hp ?? 60;
    const atk = spec.attack ?? 20;
    const range = spec.attackRange ?? 1;
    const moveR = spec.moveRange ?? 2;
    let score = (atk * (range > 1 ? 1.25 : 1) * 0.55 + hp * 0.22 + moveR * 6 + range * 10) / Math.max(25, cost) * 22;
    if (spec.canCapture) {
      score += unownedCps > 0 ? 8 * Math.min(2, unownedCps / 2) : 2;
      if (capturers < 2) score += 12;
    }
    if (type === 'scout') {
      const vis = config.fog?.vision?.[type] ?? 4;
      score += belief.revealed ? 0 : vis * 1.3;
      score -= (counts[type] ?? 0) * 11;
    } else if (type === 'support') {
      const healPower = spec.healPower ?? 0;
      score = healPower > 0 ? (wounded >= 1 ? 22 + Math.min(3, wounded) * 9 : 8) : score;
      if ((counts[type] ?? 0) >= 2) score -= 18;
    } else if (spec.attackLock) {
      score += 10;
    }
    score -= (counts[type] ?? 0) * 4.5;
    if (total < 3) score += 10;
    priorities[type] = { score, cost };
  }
  return priorities;
}

/** 预计算本次求解用到的静态数组查找表（O(N) 级一次性构建，热循环直接查表）。 */
function buildFastTables(pctx) {
  const { board, view, belief, owner, staticData } = pctx;
  const n = board.n;
  const threatComb = new Float32Array(n);
  for (let i = 0; i < n; i++) threatComb[i] = belief.threatFieldVisible[i] + 0.85 * belief.threatFieldHidden[i];

  const targetCpIndices = [];
  (view.controlPoints ?? []).forEach((cp, idx) => { if (cp.owner !== owner) targetCpIndices.push(idx); });
  const minCpDist = new Int16Array(n).fill(999);
  for (const ti of targetCpIndices) {
    const f = staticData.cpDist[ti];
    if (!f) continue;
    for (let i = 0; i < n; i++) if (f[i] < minCpDist[i]) minCpDist[i] = f[i];
  }

  const minHqDist = new Int16Array(n).fill(999);
  for (const [, hq] of Object.entries(view.headquarters ?? {})) {
    // 仅敌方存活 HQ
  }
  for (const [pid, hq] of Object.entries(view.headquarters ?? {})) {
    if (pid === owner || hq.alive === false || (hq.hp ?? 0) <= 0) continue;
    const f = staticData.hqDistByPlayer.get(pid);
    if (!f) continue;
    for (let i = 0; i < n; i++) if (f[i] < minHqDist[i]) minHqDist[i] = f[i];
  }

  // 每兵种站位的射击预置价值（对可见敌军 + 敌方 HQ）
  const setupByType = new Map();
  const visEnemies = belief.visibleEnemies;
  const enemyHqCis = [];
  for (const [pid, h] of Object.entries(view.headquarters ?? {})) {
    if (pid !== owner && h?.alive !== false && (h.hp ?? 0) > 0) enemyHqCis.push(board.idxAt(h.q, h.r));
  }
  const visEnemyCis = visEnemies.map(u => board.idxAt(u.q, u.r)).filter(ci => ci >= 0);
  const ownTypes = new Set(pctx.ownAliveUnits.map(u => u.type));
  // 高概率隐藏格列表（用于盲射站位预评分：哪些站位能覆盖高信念密度格）
  const blindCells = [];
  for (let ci = 0; ci < n; ci++) {
    if (!belief.visibleMask[ci] && belief.hiddenPresence[ci] > 0.04) blindCells.push(ci);
  }
  blindCells.sort((a, b) => {
    const d = belief.hiddenPresence[b] - belief.hiddenPresence[a];
    if (Math.abs(d) > 1e-6) return d;
    const fa = pctx.frame(board.qArr[a], board.rArr[a]), fb = pctx.frame(board.qArr[b], board.rArr[b]);
    if (fb.inner !== fa.inner) return fb.inner - fa.inner;
    if (fa.norm !== fb.norm) return fa.norm - fb.norm;
    return fa.wedge - fb.wedge;
  });
  const topBlind = blindCells.slice(0, 24);
  const ownHqCi = view.headquarters?.[owner] ? board.idxAt(view.headquarters[owner].q, view.headquarters[owner].r) : -1;
  const hqAlert = belief.hqAlert ?? 0;

  const blindSetupByType = new Map();
  for (const ty of ownTypes) {
    const at = staticData.aimTables.get(ty);
    const arr = new Float32Array(n);
    const barr = new Float32Array(n);
    if (at) {
      for (let ci = 0; ci < n; ci++) {
        let s = 0;
        for (const eci of visEnemyCis) if (at.canHit[ci * n + eci]) s += 26;
        for (const hci of enemyHqCis) if (hci >= 0 && at.canHit[ci * n + hci]) s += 32;
        arr[ci] = s;
        let bs = 0;
        for (let k = 0; k < topBlind.length; k++) {
          const bci = topBlind[k];
          if (!at.canHit[ci * n + bci]) continue;
          let w = Math.min(0.9, belief.hiddenPresence[bci]);
          if (ownHqCi >= 0 && board.distMatrix[bci * n + ownHqCi] <= 4) w *= (1.2 + hqAlert * 0.8);
          bs += w * 18;
        }
        barr[ci] = bs;
      }
    }
    setupByType.set(ty, arr);
    blindSetupByType.set(ty, barr);
  }

  return { threatComb, minCpDist, minHqDist, setupByType, blindSetupByType, targetCpIndices };
}

/**
 * 非变异战略效用（0..100 胜率尺度；终局胜 2000 / 平 100 / 负 -6000 / 我方被淘汰 -20000）。
 * 价值尺度（board points）：一个满血步兵 ~88、游侠 ~105、重装 ~130，故损失一个单位是真实代价，
 * 不会为了蹭一炮非致命 HQ 伤害而送兵；击杀敌方 HQ 则直接赢得整局（终局大奖）。
 * 同时保留引擎裁决的流量持有/击杀价值/总部 HP 项，使领先方能守住裁决优势。
 */
/**
 * 非变异战略效用：以引擎真实裁决公式为骨架的终局投影分 Proj[p]（对齐 enemyHqDamage / ownHqHp /
 * controlPoint(flow) / armyValue / killValue 真实权重，不让内部虚高兵力分误导胜率估计），
 * 叠加小尺度站位梯度、下一拍火力交换与 HQ 生存风险校正；最终用 logistic/softmax 胜率 + 线性分差共同计价，
 * 既优化整局胜率又防止大幅领先时 softmax 饱和导致空转。
 */
function scoreScenarioUtility(world, pctx, isFullRound) {
  const myIdx = pctx.ownerIdx;
  if (world.pStatus[myIdx] !== 1) return -20000;

  if (world.phase === 'game_over') {
    if (world.winnerIdx === myIdx) return 2000;
    if (world.winnerIdx === -2) return 100;
    return -6000;
  }
  let activeCount = 0;
  for (let p = 0; p < world.P; p++) if (world.pStatus[p] === 1) activeCount++;
  if (activeCount === 1) return 2000;

  const { board, config } = pctx;
  const weights = config.balance.adjudicationWeights ?? {};
  const wCp = weights.controlPoint ?? 60;
  const wHqDmg = weights.enemyHqDamage ?? 5;
  const wOwnHq = weights.ownHqHp ?? 1;
  const wArmy = weights.armyValue ?? 0.35;
  const wKill = weights.killValue ?? 0;
  const wSup = weights.supplies ?? 0;
  const flowRatio = weights.controlPointFlowRatio ?? 0.7;

  const round = world.roundNumber;
  const maxTurns = config.balance?.maxTurns ?? null;
  const futureRounds = maxTurns !== null ? Math.max(0, maxTurns - round) : 8;
  const up = pctx.uParams ?? {};
  const futureHoldRounds = futureRounds * (up.cpRetention ?? 0.72); // 现有据点在未来轮次中的期望保有折减
  const cpHoldBonus = wCp * (up.cpHoldBonusScale ?? 0.12); // 小幅据点战略加成（主价值由引擎流量公式给出，防双重计价硬撞点）

  const sc = pctx._sc;
  const effCpOwner = sc.effCpOwner;
  const cpCount = effCpOwner.length;
  for (let c = 0; c < cpCount; c++) {
    let o = world.cpOwner[c];
    const occ = world.occ[world.cpCellIdx[c]];
    if (occ >= 0 && world.uAlive[occ] && world.uCanCapture[occ] && world.pStatus[world.uOwner[occ]] === 1) {
      o = world.uOwner[occ];
    }
    effCpOwner[c] = o;
  }

  const V = sc.valV;
  for (let p = 0; p < world.P; p++) V[p] = -100000;

  // 单位额外战术兵力权重（在裁决 armyValue 之上给存活兵力小幅溢价，让单位不是纯耗材）
  // 补给残值与兵力按接近平价折算：避免「花补给部署凭空放大效用」导致每轮无脑造兵/乱造侦察兵。
  const unitValW = wArmy * (up.armyUnitScale ?? 1.15) + 0.15;
  const supplyParity = up.supplyParity ?? 0.95;

  for (let p = 0; p < world.P; p++) {
    if (world.pStatus[p] !== 1) continue;
    let cps = 0;
    for (let c = 0; c < cpCount; c++) if (effCpOwner[c] === p) cps++;

    const holdSum = world.controlHold[p] + cps * (1 + futureHoldRounds);
    const holdRoundsTotal = Math.max(1, world.controlHoldRounds[p] + 1 + futureHoldRounds);
    const avgHold = holdSum / holdRoundsTotal;
    const controlScore = wCp * (flowRatio * avgHold + (1 - flowRatio) * cps);

    let army = 0;
    for (let i = 0; i < world.U; i++) {
      if (world.uAlive[i] && world.uOwner[i] === p) army += Math.round(world.uCost[i] * (world.uHp[i] / Math.max(1, world.uMaxHp[i])));
    }

    // 引擎裁决骨架（严格对齐权重与口径）+ 少量单位战力溢价与补给转化残值
    let proj = world.stHqDmg[p] * wHqDmg
      + world.hqHp[p] * wOwnHq
      + controlScore
      + army * unitValW
      + world.supplies[p] * (wSup + unitValW * supplyParity)
      + world.stKillVal[p] * wKill;

    // 小尺度寻路梯度（裁决分量级，平滑引导走位不喧宾夺主）
    let posBonus = 0;
    if (p === myIdx) {
      for (let i = 0; i < world.U; i++) {
        if (!world.uAlive[i] || world.uOwner[i] !== myIdx) continue;
        const ci = world.uCell[i];
        if (ci < 0) continue;
        if (world.uCanCapture[i]) {
          let bestD = 999;
          for (let c = 0; c < cpCount; c++) {
            if (effCpOwner[c] === myIdx) continue;
            const f = pctx.staticData.cpDist[c];
            if (f && f[ci] < bestD) bestD = f[ci];
          }
          if (bestD < 90) posBonus += Math.max(0, 10 - Math.min(10, bestD)) * 2.2;
        }
        let dHq = 99;
        for (let q = 0; q < world.P; q++) {
          if (q === myIdx || !world.hqAlive[q] || world.pStatus[q] !== 1) continue;
          const dq = world.uQ[i] - world.hqQ[q], dr = world.uR[i] - world.hqR[q];
          const d = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
          if (d < dHq) dHq = d;
        }
        if (dHq < 90) posBonus += Math.max(0, 12 - Math.min(12, dHq)) * (world.uRange[i] > 1 ? 1.6 : 1.9);
      }
    }
    V[p] = proj + posBonus + cps * cpHoldBonus;
  }

  // 我方 HQ 生存风险（HQ 被毁即淘汰，故另加规则性生存罚，不只是 ownHqHp 权重）
  const ownHqCi = world.hqAlive[myIdx] ? pctx.ownHqCi : -1;
  const ownHqHp = Math.max(1, world.hqHp[myIdx]);
  if (ownHqCi >= 0) {
    let hqInc = 0, hqBurst = 0;
    for (let i = 0; i < world.U; i++) {
      if (!world.uAlive[i] || world.uOwner[i] === myIdx) continue;
      const tt = pctx.staticData.threatTables.get(world.uType[i]);
      const ci = world.uCell[i];
      if (!tt || ci < 0) continue;
      const d = tt.row(ci)[ownHqCi] || 0;
      hqInc += d;
      if (d > 0) hqBurst += d * 1.25 + 3;
    }
    // 非线性生存曲线 + 预期每轮 HQ 掉血速率惩罚：防止「单轮只掉十几血罚得太轻，结果 10 轮慢性磨死 HQ」
    const hqMaxHp = Math.max(1, world.hqMaxHp[myIdx] || 200);
    const projHqHp = Math.max(0, ownHqHp - hqInc * (up.hqNextDmgFactor ?? 0.8));
    let hqPen = hqInc * (wOwnHq * 1.5 + (up.hqDmgPenalty ?? 9));
    hqPen += Math.pow(1 - Math.min(1, projHqHp / hqMaxHp), 2) * (up.hqCurvePenalty ?? 420);
    if (projHqHp <= 0) hqPen += 2600; // 预计下轮被斩首：直接重罚
    else if (hqBurst >= ownHqHp) hqPen += 1800;
    else if (hqBurst > ownHqHp * 0.7) hqPen += 320 * (hqBurst / ownHqHp);
    V[myIdx] -= hqPen * (up.hqSurvivalWeight ?? 1.0);
  }

  // 下一轮双方火力交换（折算到 army 裁决分量级 + 击杀价值）
  {
    const capLen = Math.min(sc.ownThreatIn.length, world.U + 4);
    sc.ownThreatIn.fill(0, 0, capLen);
    sc.foeThreatIn.fill(0, 0, capLen);
    const ttMap = pctx.staticData.threatTables;
    for (let e = 0; e < world.U; e++) {
      if (!world.uAlive[e] || world.uOwner[e] === myIdx) continue;
      const tte = ttMap.get(world.uType[e]);
      const eci = world.uCell[e];
      if (!tte || eci < 0) continue;
      const row = tte.row(eci);
      for (let u = 0; u < world.U; u++) {
        if (!world.uAlive[u] || world.uOwner[u] !== myIdx || u >= capLen) continue;
        const v = row[world.uCell[u]];
        if (v > 0) sc.ownThreatIn[u] += v;
      }
    }
    for (let u = 0; u < world.U; u++) {
      if (!world.uAlive[u] || world.uOwner[u] !== myIdx) continue;
      const ttu = ttMap.get(world.uType[u]);
      const uci = world.uCell[u];
      if (!ttu || uci < 0) continue;
      const row = ttu.row(uci);
      for (let e = 0; e < world.U && e < capLen; e++) {
        if (!world.uAlive[e] || world.uOwner[e] === myIdx) continue;
        const v = row[world.uCell[e]];
        if (v > 0) sc.foeThreatIn[e] += v;
      }
    }
    let exch = 0;
    for (let u = 0; u < world.U; u++) {
      if (!world.uAlive[u] || world.uOwner[u] !== myIdx) continue;
      const inDmg = sc.ownThreatIn[u] * pctx.exchangeIncomingFactor;
      const hpU = world.uHp[u];
      const loss = inDmg < hpU ? inDmg : hpU;
      exch -= loss * (world.uCost[u] / Math.max(1, world.uMaxHp[u])) * unitValW + (inDmg >= hpU ? world.uCost[u] * 0.25 : 0);
    }
    for (let e = 0; e < world.U; e++) {
      if (!world.uAlive[e] || world.uOwner[e] === myIdx) continue;
      const outDmg = sc.foeThreatIn[e] * pctx.exchangeOutgoingFactor;
      const hpE = world.uHp[e];
      const loss = outDmg < hpE ? outDmg : hpE;
      exch += loss * (world.uCost[e] / Math.max(1, world.uMaxHp[e])) * (wArmy + wKill) + (outDmg >= hpE ? world.uCost[e] * wKill : 0);
    }
    V[myIdx] += exch;
  }

  // 计划期可预见的硬失败连锁与落空成本（折算为裁决分量级）
  V[myIdx] -= (world.stFailCount[myIdx] ?? 0) * (up.failPenalty ?? 30) + (world.stMissCount[myIdx] ?? 0) * (up.missPenalty ?? 2.5);

  let maxOppV = -100000, oppLen = 0;
  const oppArr = sc.oppArr;
  for (let p = 0; p < world.P; p++) {
    if (p === myIdx || world.pStatus[p] !== 1) continue;
    oppArr[oppLen++] = V[p];
    if (V[p] > maxOppV) maxOppV = V[p];
  }

  const scale = pctx.scoreScale;
  let pWin;
  if (oppLen <= 1) {
    const diff = V[myIdx] - maxOppV;
    pWin = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, diff / scale))));
  } else {
    const maxS = Math.max(V[myIdx], maxOppV);
    const temp = scale * 0.9;
    let sumExp = Math.exp((V[myIdx] - maxS) / temp);
    for (let i = 0; i < oppLen; i++) sumExp += Math.exp((oppArr[i] - maxS) / temp);
    pWin = Math.exp((V[myIdx] - maxS) / temp) / sumExp;
  }
  const linearMargin = (V[myIdx] - maxOppV) * (pctx.linearScoreWeight ?? 0.05);
  return pWin * 100 + linearMargin;
}

function aggregateVals(pctx, vals, count, baseSuffix, extraWait = 0) {
  let mean = 0;
  for (let s = 0; s < count; s++) mean += vals[s];
  mean /= Math.max(1, count);
  const tailN = Math.max(1, Math.floor(count / 3));
  let cvar;
  if (tailN === 1) {
    let m = Infinity;
    for (let s = 0; s < count; s++) if (vals[s] < m) m = vals[s];
    cvar = m;
  } else {
    let m1 = Infinity, m2 = Infinity, m3 = Infinity;
    for (let s = 0; s < count; s++) {
      const v = vals[s];
      if (v < m1) { m3 = m2; m2 = m1; m1 = v; }
      else if (v < m2) { m3 = m2; m2 = v; }
      else if (v < m3) m3 = v;
    }
    cvar = tailN === 2 ? (m1 + m2) / 2 : (m1 + m2 + m3) / 3;
  }
  let waits = extraWait;
  if (baseSuffix) for (let i = 0; i < baseSuffix.length; i++) if (baseSuffix[i].type === 'wait') waits++;
  return mean * (1 - pctx.riskWeight) + cvar * pctx.riskWeight - waits * pctx.waitPenalty;
}

export const __plannerProfile = { enabled: false, tGen: 0, tCand: 0, tScoreU: 0, tCopy: 0, tResolve: 0, genCalls: 0, candCalls: 0, scoreCalls: 0 };

/** 零分配候选评估：把 node.worlds 原位拷进复用暂存世界执行单步并打分，不为候选新建 world 对象。 */
function scoreCandidateAction(pctx, node, a, nSim, isFullRound) {
  const prof = __plannerProfile.enabled;
  const t0 = prof ? performance.now() : 0;
  const nextStep = pctx.myQueue.length + node.suffix.length + 1;
  const vals = pctx._sc.vals;
  let tCopy = 0, tRes = 0;
  for (let s = 0; s < nSim; s++) {
    const c0 = prof ? performance.now() : 0;
    let w = copyWorldInto(pctx._scratch[s], node.worlds[s]);
    pctx._scratch[s] = w;
    if (w.phase !== 'game_over') {
      const items = buildStepItems(w, pctx.ownerIdx, a, nextStep, pctx.policiesPerScenario[s], pctx.activeOrder);
      const r0 = prof ? performance.now() : 0;
      if (prof) tCopy += r0 - c0;
      resolveStepInPlace(w, items, nextStep, { trackDetails: false });
      if (prof) tRes += performance.now() - r0;
    } else if (prof) {
      tCopy += performance.now() - c0;
    }
    const s0 = prof ? performance.now() : 0;
    vals[s] = scoreScenarioUtility(w, pctx, isFullRound);
    if (prof) __plannerProfile.tScoreU += performance.now() - s0;
  }
  if (prof) {
    __plannerProfile.tCopy += tCopy;
    __plannerProfile.tResolve += tRes;
    __plannerProfile.tCand += performance.now() - t0;
    __plannerProfile.candCalls++;
  }
  let extraDelta = 0;
  if (pctx.repeatMovePenalty) {
    if (a.type === 'move' && a.unitId) {
      const s = pctx.ownUnitSlotMap.get(a.unitId);
      if (s !== undefined && node.proj.moves && node.proj.moves[s] > 0) extraDelta = 1;
    }
    const extraTotal = (node.proj.extraMoves ?? 0) + extraDelta;
    return aggregateVals(pctx, vals, nSim, node.suffix, a.type === 'wait' ? 1 : 0) - pctx.repeatMovePenalty * extraTotal;
  }
  return aggregateVals(pctx, vals, nSim, node.suffix, a.type === 'wait' ? 1 : 0);
}

function scoreNode(pctx, node, isFullRound, nWorlds) {
  const count = nWorlds ?? node.worlds.length;
  const vals = pctx._sc.vals;
  for (let s = 0; s < count; s++) vals[s] = scoreScenarioUtility(node.worlds[s], pctx, isFullRound);
  const base = aggregateVals(pctx, vals, count, node.suffix);
  return base - (pctx.repeatMovePenalty ? pctx.repeatMovePenalty * (node.proj?.extraMoves ?? 0) : 0);
}

// ---------------------------------------------------------------- 计划投影（typed arrays）

function createRootProj(pctx) {
  const { board, view, owner, myQueue } = pctx;
  const ownCount = pctx.ownAliveUnits.length;
  const pos = new Int16Array(ownCount);
  const atk = new Int8Array(ownCount);
  const unitSlotMap = pctx.ownUnitSlotMap; // unitId -> 0..ownCount-1
  for (let i = 0; i < ownCount; i++) pos[i] = board.idxAt(pctx.ownAliveUnits[i].q, pctx.ownAliveUnits[i].r);

  let terrain = board.baseTerrain;
  let spent = 0;

  const advance = (proj, a) => {
    const pos2 = proj.pos.slice();
    const atk2 = proj.atk.slice();
    const moves2 = proj.moves.slice();
    let extra2 = proj.extraMoves;
    let t2 = proj.terrain;
    let sp2 = proj.spent;
    if (a.type === 'move' && a.unitId !== undefined) {
      const s = unitSlotMap.get(a.unitId);
      if (s !== undefined) {
        pos2[s] = board.idxAt(a.q, a.r);
        if (moves2[s] >= 1) extra2++;
        moves2[s] = moves2[s] + 1;
      }
    } else if (a.type === 'attack' && a.attackerId) {
      const s = unitSlotMap.get(a.attackerId);
      if (s !== undefined) atk2[s] = atk2[s] + 1;
    } else if (a.type === 'demolish') {
      t2 = new Uint8Array(proj.terrain);
      const ci = board.idxAt(a.q, a.r);
      if (ci >= 0) t2[ci] = 0;
    } else if (a.type === 'deploy') {
      const spec = view.config.units?.[a.unitType];
      if (spec) sp2 += spec.cost - Math.min(spec.cost, deployDiscountLocal(view, owner, a.fromId));
    }
    return { pos: pos2, atk: atk2, moves: moves2, extraMoves: extra2, terrain: t2, spent: sp2 };
  };

  const moves = new Int8Array(ownCount);
  const rootProj = { pos, atk, moves, extraMoves: 0, terrain, spent };
  // 重放前缀 myQueue
  let cur = rootProj;
  for (const a of myQueue) cur = advance(cur, a);

  return {
    root: cur,
    advance,
  };
}

function posFromProj(pos) { return pos; }

function deployDiscountLocal(view, owner, fromId) {
  for (const cp of view.controlPoints ?? []) {
    if (cp.id === fromId && cp.owner === owner) return view.config.balance?.controlPointTypes?.[cp.kind]?.deployDiscount ?? 0;
  }
  return 0;
}

// ---------------------------------------------------------------- 候选生成（top-K 无全排序、等变 tie）

/** 比较两个候选 pre 项（整数分 + 等变整数内积/范数/外积，零对象分配）。 */
function makePreCmp(frame) {
  return (a, b) => {
    if (b.s !== a.s) return b.s - a.s;
    const ai = frame.innerOf(a.q, a.r), bi = frame.innerOf(b.q, b.r);
    if (bi !== ai) return bi - ai;
    const an = frame.normOf(a.q, a.r), bn = frame.normOf(b.q, b.r);
    if (an !== bn) return an - bn;
    const aw = Math.abs(frame.wedgeOf(a.q, a.r)), bw = Math.abs(frame.wedgeOf(b.q, b.r));
    if (aw !== bw) return aw - bw;
    const wa = frame.wedgeOf(a.q, a.r), wb = frame.wedgeOf(b.q, b.r);
    if (wa !== wb) return wa - wb;
    return a.ord - b.ord;
  };
}

/** 把候选插入固定长度 top-K 数组（K<=4，原地插入无排序开销）。 */
function insertTopK(arr, item, k, cmp) {
  if (arr.length >= k && cmp(item, arr[arr.length - 1]) >= 0) return;
  arr.push(item);
  // 冒泡到正确位置（K 极小）
  let i = arr.length - 1;
  while (i > 0 && cmp(arr[i], arr[i - 1]) < 0) {
    const tmp = arr[i]; arr[i] = arr[i - 1]; arr[i - 1] = tmp;
    i--;
  }
  if (arr.length > k) arr.pop();
}

function generateCandidates(pctx, node, maxCount) {
  const prof = __plannerProfile.enabled;
  const g0 = prof ? performance.now() : 0;
  const res = generateCandidatesInner(pctx, node, maxCount);
  if (prof) { __plannerProfile.tGen += performance.now() - g0; __plannerProfile.genCalls++; }
  return res;
}

function generateCandidatesInner(pctx, node, maxCount) {
  const { board, view, config, owner, belief, staticData, fast, frame } = pctx;
  const apLimit = config.balance?.actionsPerTurn ?? 5;
  const queueLen = pctx.myQueue.length + node.suffix.length;
  if (queueLen >= apLimit) return [];

  const proj = node.proj;
  const attackLimit = config.balance?.attacksPerUnit ?? 1;
  const minD = config.balance?.minimumDamage ?? 1;
  const supplies = (view.resources?.[owner]?.supplies ?? 0) - proj.spent;
  const refW = node.worlds[0];
  const ownUnits = pctx.ownAliveUnits;
  const unitSlotMap = pctx.ownUnitSlotMap;
  const cmp = pctx._cmpPre;

  const atkPre = pctx._pool.atk; atkPre.length = 0;
  const mvPre = pctx._pool.mv; mvPre.length = 0;
  const hlPre = pctx._pool.hl; hlPre.length = 0;
  const dpPre = pctx._pool.dp; dpPre.length = 0;
  const dmPre = pctx._pool.dm; dmPre.length = 0;

  return buildCandidateList(pctx, node, maxCount, { atkPre, mvPre, hlPre, dpPre, dmPre, cmp, supplies, attackLimit, minD, refW, unitSlotMap });
}

function buildCandidateList(pctx, node, maxCount, env) {
  const { board, view, config, owner, belief, staticData, fast, frame } = pctx;
  const { atkPre, mvPre, hlPre, dpPre, dmPre, cmp, supplies, attackLimit, minD, refW, unitSlotMap } = env;
  const ownUnits = pctx.ownAliveUnits;
  const proj = node.proj;

  const ownHqCi = pctx.ownHqCi ?? -1;
  const hqAlert = belief.hqAlert ?? 0;
  const specialAtkPre = []; // 每单位保底：最佳防空/信念盲射、游侠 confirmedTracks / 高密度残影锁定射击

  // ---------- 攻击 ----------
  for (let ui = 0; ui < ownUnits.length; ui++) {
    const unit = ownUnits[ui];
    if (proj.atk[ui] >= attackLimit) continue;
    const fromCi = proj.pos[ui];
    if (fromCi < 0) continue;
    const at = staticData.aimTables.get(unit.type);
    if (!at) continue;
    const shots = at.standAims[fromCi];
    if (!shots.length) continue;
    const atkVal = unit.attack ?? config.units[unit.type]?.attack ?? 20;
    const top3 = [];
    const edAvg = Math.max(minD, atkVal - 6);
    let bestBlindIt = null, bestBlindScore = 5.5;
    let bestLockIt = null, bestLockScore = 0;

    for (let s = 0; s < shots.length; s++) {
      const shot = shots[s];
      const cells = shot.cells;
      let expScore = 0, visTargets = 0, blindExp = 0, blindExpHq = 0;
      for (let k = 0; k < cells.length; k++) {
        const ci = cells[k];
        if (ci < 0) continue;
        const occ = refW.occ[ci];
        if (occ >= 0 && refW.uAlive[occ] && refW.uOwner[occ] !== owner) {
          const eHp = refW.uHp[occ];
          const ed = expectedDmgLocal(config, atkVal, refW.uDef[occ]);
          const dmg = eHp < ed ? eHp : ed;
          const typeVal = 0.85 + (refW.uCost[occ] || 50) / 110;
          expScore += (dmg * 2.2 + (ed >= eHp ? 55 : 0)) * typeVal;
          visTargets++;
        } else if (occ <= -2) {
          const hpP = -occ - 2;
          if (hpP !== pctx.ownerIdx && refW.hqAlive[hpP]) {
            const hqHp = refW.hqHp[hpP];
            const ed = expectedDmgLocal(config, atkVal, refW.hqDef[hpP]);
            const dmg = hqHp < ed ? hqHp : ed;
            expScore += dmg * 3.2 + (ed >= hqHp ? 4000 : 0) + (hqHp < 80 ? dmg * 2 : 0);
            visTargets++;
          }
        }
        if (!belief.visibleMask[ci]) {
          const pHere = Math.min(0.92, belief.hiddenPresence[ci]);
          blindExp += pHere * edAvg;
          if (ownHqCi >= 0 && board.distMatrix[ci * board.n + ownHqCi] <= 4) blindExpHq += pHere * edAvg;
        }
      }

      let score = expScore;
      if (blindExp > 0.5 && !belief.revealed) {
        const blindVal = blindExp * 2.1 + blindExpHq * (1.2 + hqAlert * 1.4);
        score = visTargets > 0 ? expScore + blindVal * 0.35 : blindVal;
      }
      const blindOnlyScore = blindExp * 2.1 + blindExpHq * (1.2 + hqAlert * 1.4);
      const blindPosBetter = bestBlindIt !== null && compareFramePos(frame, shot.q, shot.r, bestBlindIt.q, bestBlindIt.r) < 0;
      if ((blindOnlyScore > bestBlindScore || (blindOnlyScore === bestBlindScore && blindPosBetter)) && (visTargets === 0 || blindOnlyScore > expScore * 0.6)) {
        bestBlindScore = blindOnlyScore;
        bestBlindIt = { s: Math.round(blindOnlyScore * 16), q: shot.q, r: shot.r, ord: ui, a: { type: 'attack', attackerId: unit.id, q: shot.q, r: shot.r } };
      }

      // attackLock：点 round-start 位置格追踪目标；confirmedTracks 是精确轮首站位，高密锚点次之
      if (config.units[unit.type]?.attackLock) {
        for (let c = 0; c < belief.confirmedTracks.length; c++) {
          const ct = belief.confirmedTracks[c];
          if ((ct.q ?? ct.lastQ) === shot.q && (ct.r ?? ct.lastR) === shot.r) {
            const ls = 95 + (ct.hp <= edAvg ? 50 : 0);
            if (ls > bestLockScore) {
              bestLockScore = ls;
              bestLockIt = { s: Math.round(ls * 16), q: shot.q, r: shot.r, ord: ui, a: { type: 'attack', attackerId: unit.id, q: shot.q, r: shot.r } };
            }
          }
        }
        if (bestLockScore < 40) {
          const lockAnchorMass = shotAnchorMass(belief, board, shot.q, shot.r);
          if (lockAnchorMass > 0.3) {
            const ls = 25 + lockAnchorMass * 75;
            if (ls > bestLockScore || (ls === bestLockScore && bestLockIt && compareFramePos(frame, shot.q, shot.r, bestLockIt.q, bestLockIt.r) < 0)) {
              bestLockScore = ls;
              bestLockIt = { s: Math.round(ls * 16), q: shot.q, r: shot.r, ord: ui, a: { type: 'attack', attackerId: unit.id, q: shot.q, r: shot.r } };
            }
          }
        }
      }
      if (score <= 0.5) continue;
      insertTopK(top3, { s: Math.round(score * 16), q: shot.q, r: shot.r, ord: ui, a: { type: 'attack', attackerId: unit.id, q: shot.q, r: shot.r } }, 3, cmp);
    }
    for (const it of top3) atkPre.push(it);
    if (bestBlindIt) specialAtkPre.push(bestBlindIt);
    if (bestLockIt) specialAtkPre.push(bestLockIt);
  }
  specialAtkPre.sort(cmp);

  // ---------- 移动（交错每单位 top3） ----------
  const targetCps = fast.targetCpIndices;
  for (let ui = 0; ui < ownUnits.length; ui++) {
    const unit = ownUnits[ui];
    const fromCi = proj.pos[ui];
    if (fromCi < 0 || !(unit.moveRange > 0)) continue;
    const reach = reachableCellIndices(board, proj.terrain, fromCi, unit.moveRange);
    if (!reach.length) continue;
    const canCap = Boolean(unit.canCapture);
    const unitDef = unit.defense ?? config.units[unit.type]?.defense ?? 5;
    const defScale = Math.max(0.5, Math.min(1.8, (30 - unitDef) / 18));
    const typeDangerW = unit.type === 'heavy' ? 0.35 : unit.type === 'scout' ? 0.85 : 1.0;
    const hpFrac = (unit.hp ?? 60) / (unit.maxHp || 60);
    const setupArr = fast.setupByType.get(unit.type);
    const bSetupArr = fast.blindSetupByType ? fast.blindSetupByType.get(unit.type) : null;
    const vRad = config.fog?.vision?.[unit.type] ?? 2;
    let sA = null, sB = null, ciA = null, ciB = null;
    let setupBest = null, setupS = 0, ciSetup = null;
    let bSetupBest = 0, ciBSetup = null;
    let cpBest = null, ciCp = null;
    const hiddenMovePen = pctx.uParams?.hiddenMovePenalty ?? 60;

    for (let r = 0; r < reach.length; r++) {
      const ci = reach[r];
      if (ci === fromCi) continue;
      let s = 0;
      const dFromCp = fast.minCpDist[fromCi], dToCp = fast.minCpDist[ci];

      // CP 落点价值（直接查 CP cell 映射）
      const occRef = refW.occ[ci];
      // 找 ci 是否为 CP 格（cpCellIdx 小数组，预存在 pctx.cpCellToIdx）
      const cpHere = pctx.cpIndexByCell[ci];
      if (cpHere !== undefined && canCap) {
        if ((view.controlPoints[cpHere].owner ?? null) !== owner) s += 115;
        else s += 32;
      }
      if (canCap && targetCps.length && dFromCp < 90 && dToCp < 90) {
        s += (dFromCp - dToCp) * 18 + Math.max(0, 8 - (dToCp < 8 ? dToCp : 8)) * 5;
      }

      const dHqNow = fast.minHqDist[fromCi], dHqNew = fast.minHqDist[ci];
      if (dHqNow < 90 && dHqNew < 90) {
        const hqPush = unit.type === 'ranger' || unit.type === 'heavy' || unit.type === 'infantry' ? 7.5 : 3.0;
        s += (dHqNow - dHqNew) * hqPush;
      }

      if (setupArr && proj.atk[ui] < attackLimit) s += setupArr[ci] * 0.85;

      // 队友已在本次队列投影中占位/计划占位的格子：撞上去大概率 destination_occupied 并级联失败
      let teammateProj = false;
      for (let k = 0; k < ownUnits.length; k++) {
        if (k !== ui && proj.pos[k] === ci) { teammateProj = true; break; }
      }
      if (teammateProj) s -= 180;
      // 不可见格可能有蹲点敌军：按信念占位概率扣减盲走撞格风险
      if (!belief.visibleMask[ci]) s -= Math.min(0.9, belief.hiddenPresence[ci]) * hiddenMovePen;

      const threatHere = fast.threatComb[ci] * defScale * typeDangerW;
      s -= threatHere * 0.85 * (hpFrac < 0.5 ? 1.6 : 1);
      // 本人近期撞格失败格：短期避开机械重试（残影仍在同一位置蹲点的典型信号）
      const afRound = belief.arrivalFailRound?.[ci];
      if (afRound !== undefined && afRound > -900) {
        const rNow = view.turn?.roundNumber ?? 1;
        const age = Math.max(0, rNow - afRound);
        s -= Math.max(15, 65 - age * 18);
      }

      if (occRef !== -1) {
        if (occRef <= -2) s -= 100;
        else if (refW.uOwner[occRef] === owner) s -= 20;
        else s -= 18;
      }
      if (hpFrac < 0.55) {
        for (let c = 0; c < pctx.repairCpCis.length; c++) {
          const rci = pctx.repairCpCis[c];
          s += (board.distMatrix[fromCi * board.n + rci] - board.distMatrix[ci * board.n + rci]) * 12;
        }
      }
      if (!belief.revealed && vRad > 0) {
        const cellsR = getRangeCellIndices(board, ci, vRad);
        let newVis = 0;
        for (let k = 0; k < cellsR.length; k++) if (!belief.visibleMask[cellsR[k]]) newVis++;
        s += newVis * (unit.type === 'scout' ? 2.6 : 0.55);
      }

      const posBetterCi = (c1, c2) => compareFramePos(frame, board.qArr[c1], board.rArr[c1], board.qArr[c2], board.rArr[c2]) < 0;
      // 标量 top-2 综合 + 最佳开火预置 + 最佳抢点（同分一律用座位局部等变坐标键决胜，不依赖 BFS 访问顺序）
      if (sA === null || s > sA || (s === sA && posBetterCi(ci, ciA))) { sB = sA; ciB = ciA; sA = s; ciA = ci; }
      else if (sB === null || s > sB || (s === sB && posBetterCi(ci, ciB))) { sB = s; ciB = ci; }

      const setupV = setupArr ? setupArr[ci] : 0;
      if (setupV > 0 && (setupBest === null || setupV > setupBest || (setupV === setupBest && (s > setupS || (s === setupS && posBetterCi(ci, ciSetup)))))) {
        setupBest = setupV; setupS = s; ciSetup = ci;
      }
      if (canCap) {
        const onUnowned = cpHere !== undefined && (view.controlPoints[cpHere].owner ?? null) !== owner ? 1 : 0;
        const cpSc = onUnowned * 1000 - (dToCp < 900 ? dToCp : 50) * 25 + s * 0.2 - (teammateProj ? 500 : 0);
        if (cpBest === null || cpSc > cpBest || (cpSc === cpBest && posBetterCi(ci, ciCp))) { cpBest = cpSc; ciCp = ci; }
      }
      if (bSetupArr && proj.atk[ui] < attackLimit) {
        const bv = bSetupArr[ci] - (teammateProj ? 60 : 0);
        if (bv > bSetupBest || (bv > 0 && bv === bSetupBest && ciBSetup !== null && posBetterCi(ci, ciBSetup))) { bSetupBest = bv; ciBSetup = ci; }
      }
    }
    const pushCell = ci => {
      if (ci === null || ci === undefined || ci === fromCi) return;
      if (pickedCis.includes(ci)) return;
      pickedCis.push(ci);
      const q = board.qArr[ci], r = board.rArr[ci];
      mvPre.push({ s: 0, q, r, ord: ui, a: { type: 'move', unitId: unit.id, q, r } });
    };
    const pickedCis = [];
    pushCell(ciA);
    pushCell(ciSetup);
    pushCell(ciCp);
    pushCell(ciBSetup);
    pushCell(ciB);
  }

  // ---------- 治疗 ----------
  for (let ui = 0; ui < ownUnits.length; ui++) {
    const unit = ownUnits[ui];
    if (unit.type !== 'support') continue;
    const spec = config.units[unit.type];
    const healPower = spec?.healPower ?? unit.healPower ?? 0;
    if (healPower <= 0) continue;
    const fromCi = proj.pos[ui];
    if (fromCi < 0) continue;
    const fq = board.qArr[fromCi], fr = board.rArr[fromCi];
    const healRange = spec?.healRange ?? unit.attackRange ?? 1;
    const top2 = [];
    for (let d = -1; d < 6; d++) {
      const aq = d === -1 ? fq : fq + DIRS[d].q;
      const ar = d === -1 ? fr : fr + DIRS[d].r;
      if (board.idxAt(aq, ar) < 0) continue;
      const aim = coveredCells(board, fq, fr, spec, 'healShape', aq, ar, healRange);
      if (!aim) continue;
      let amount = 0, count = 0;
      for (const ci of aim.cellIdx) {
        if (ci < 0) continue;
        for (let k = 0; k < ownUnits.length; k++) {
          if (proj.pos[k] === ci && ownUnits[k].hp < ownUnits[k].maxHp) {
            const miss = ownUnits[k].maxHp - ownUnits[k].hp;
            amount += Math.min(miss, healPower + (config.balance?.healVarianceRange ?? 0) / 2);
            count++;
          }
        }
      }
      if (amount > 0) insertTopK(top2, { s: Math.round((amount * 3.2 + count * 8) * 16), q: aq, r: ar, ord: ui, a: { type: 'heal', supportId: unit.id, q: aq, r: ar } }, 2, cmp);
    }
    for (const it of top2) hlPre.push(it);
  }

  // ---------- 部署 ----------
  if (supplies > 0) {
    const origins = pctx.deployOrigins;
    const typePrior = pctx.buildPriorities;
    const sortedTypes = pctx.sortedTypesByCost(supplies);
    for (let o = 0; o < origins.length; o++) {
      const origin = origins[o];
      const oi = origin.ci;
      if (oi < 0) continue;
      const discount = origin.discount;
      for (let ti = 0; ti < Math.min(3, sortedTypes.length); ti++) {
        const type = sortedTypes[ti];
        const spec = config.units[type];
        if (!spec) continue;
        const cost = Math.max(0, spec.cost - Math.min(spec.cost, discount));
        if (cost > supplies) continue;
        for (let d = 0; d < 6; d++) {
          const ci = board.neighborsIdx[oi * 6 + d];
          if (ci < 0 || proj.terrain[ci] !== 0) continue;
          let penalty = 0;
          for (let k = 0; k < ownUnits.length; k++) if (proj.pos[k] === ci) { penalty += 140; break; }
          if (refW.occ[ci] <= -2 && refW.occ[ci] !== -1) penalty += 50;
          const bestGoalD = Math.min(fast.minCpDist[ci], fast.minHqDist[ci]);
          const q = board.qArr[ci], r = board.rArr[ci];
          const score = (typePrior[type].score + Math.max(0, 18 - (bestGoalD < 25 ? bestGoalD : 25)) * 3 + (origin.isHq ? 0 : 10) - penalty - fast.threatComb[ci] * 1.2) * 0.55;
          dpPre.push({ s: Math.round(score * 16), q, r, ord: 1000 + o * 10 + ti, a: { type: 'deploy', unitType: type, fromId: origin.id, q, r } });
        }
      }
    }
    dpPre.sort(cmp);
  }

  // ---------- 爆破 ----------
  for (let ui = 0; ui < ownUnits.length; ui++) {
    const unit = ownUnits[ui];
    if (unit.type !== 'heavy') continue;
    const fromCi = proj.pos[ui];
    if (fromCi < 0) continue;
    const goals = pctx.goalCis ?? [];
    let dFromGoal = Infinity;
    for (let g = 0; g < goals.length; g++) {
      const d = board.distMatrix[fromCi * board.n + goals[g]];
      if (d < dFromGoal) dFromGoal = d;
    }
    let bestDmCi = null, bestDmS = -Infinity;
    for (let d = 0; d < 6; d++) {
      const ci = board.neighborsIdx[fromCi * 6 + d];
      if (ci < 0 || proj.terrain[ci] !== 2) continue;
      // blocker 格自身在 plain BFS 距离场中恒为不可达（30000），改用朝战略目标的 hex 距离判断拆墙收益
      let dBlkGoal = Infinity;
      for (let g = 0; g < goals.length; g++) {
        const dg = board.distMatrix[ci * board.n + goals[g]];
        if (dg < dBlkGoal) dBlkGoal = dg;
      }
      if (goals.length && dBlkGoal >= dFromGoal) continue;
      const s = 35 + (goals.length ? (dFromGoal - dBlkGoal) * 16 : 0) - fast.threatComb[ci] * 0.4;
      if (s > bestDmS || (s === bestDmS && bestDmCi !== null && compareFramePos(frame, board.qArr[ci], board.rArr[ci], board.qArr[bestDmCi], board.rArr[bestDmCi]) < 0)) {
        bestDmS = s; bestDmCi = ci;
      }
    }
    if (bestDmCi !== null) {
      const q = board.qArr[bestDmCi], r = board.rArr[bestDmCi];
      dmPre.push({ s: Math.round(bestDmS * 16), q, r, ord: ui, a: { type: 'demolish', unitId: unit.id, q, r } });
    }
  }

  atkPre.sort(cmp);
  // mvPre 保持每单位 [综合最佳, 开火位最佳, 抢点最佳, 次佳] 的筛选顺序，不按单一 s 重排

  const out = [];
  const seen = new Set();
  const pushItem = it => {
    if (!it || out.length >= maxCount) return false;
    const a = it.a;
    const k = a.type + '|' + (a.unitId ?? a.attackerId ?? a.supportId ?? a.unitType ?? '') + '|' + (a.q ?? '') + ',' + (a.r ?? '') + '|' + (a.fromId ?? '');
    if (seen.has(k)) return false;
    seen.add(k);
    out.push(a);
    return true;
  };

  // 移动按 ui 分组（每个单位内部顺序：[综合最佳, 开火位最佳, 抢点最佳, 盲射站位最佳, 次佳]）
  const mvByUnit = new Map();
  for (const it of mvPre) {
    const key = it.ord;
    let arr = mvByUnit.get(key);
    if (!arr) { arr = []; mvByUnit.set(key, arr); }
    arr.push(it);
  }

  const atkInter = interleavePre(atkPre, 3);
  const quotaAtk = Math.max(3, Math.floor(maxCount * 0.34));
  const quotaMv = Math.max(3, Math.floor(maxCount * 0.40));
  for (let i = 0; i < specialAtkPre.length && i < 4 && countType(out, 'attack') < quotaAtk; i++) pushItem(specialAtkPre[i]);
  for (let i = 0; i < atkInter.length && countType(out, 'attack') < quotaAtk; i++) pushItem(atkInter[i]);
  for (let r = 0; r < 5 && countType(out, 'move') < quotaMv; r++) {
    for (let ui = 0; ui < ownUnits.length && countType(out, 'move') < quotaMv; ui++) {
      const arr = mvByUnit.get(ui);
      if (arr && r < arr.length) pushItem(arr[r]);
    }
  }
  for (let i = 0; i < hlPre.length && i < 2; i++) pushItem(hlPre[i]);
  const seenDep = new Set();
  for (const it of dpPre) {
    const dk = it.a.fromId + ':' + it.a.unitType + ':' + it.a.q + ',' + it.a.r;
    if (seenDep.has(dk)) continue;
    seenDep.add(dk);
    pushItem(it);
    if (seenDep.size >= 3) break;
  }
  for (let i = 0; i < dmPre.length && i < 2; i++) pushItem(dmPre[i]);
  for (const it of atkInter) { if (out.length >= maxCount - 1) break; pushItem(it); }
  for (const it of mvPre) { if (out.length >= maxCount - 1) break; pushItem(it); }
  pushItem({ a: { type: 'wait' } });
  return out;
}

function countType(out, t) {
  let c = 0;
  for (let i = 0; i < out.length; i++) if (out[i].type === t) c++;
  return c;
}

function interleavePre(sortedPre, perUnit) {
  const groups = new Map();
  for (const it of sortedPre) {
    let g = groups.get(it.ord);
    if (!g) { g = []; groups.set(it.ord, g); }
    g.push(it);
  }
  const out = [];
  for (const g of groups.values()) if (g.length > perUnit) g.length = perUnit;
  const lists = [...groups.values()];
  for (let r = 0; r < perUnit; r++) {
    for (const l of lists) if (r < l.length) out.push(l[r]);
  }
  return out;
}

function expectedDmgLocal(config, atk, def) {
  const b = config.balance ?? {};
  const minD = b.minimumDamage ?? 1;
  const V = Math.max(0, Math.trunc(b.damageVarianceRange ?? 0));
  const raw = atk - def;
  if (V === 0) return Math.max(minD, raw);
  if (raw - V >= minD) return raw;
  if (raw + V <= minD) return minD;
  let sum = 0;
  for (let v = -V; v <= V; v++) { const d = raw + v; sum += d < minD ? minD : d; }
  return sum / (2 * V + 1);
}

// ---------------------------------------------------------------- 情景步模拟与节点推进

function buildStepItems(world, ownerIdx, myActionAtStep, stepNum, policyByEnemyPid, activeOrder) {
  const stepItems = [];
  for (let i = 0; i < activeOrder.length; i++) {
    const p = activeOrder[i];
    if (world.pStatus[p] !== 1) continue;
    if (p === ownerIdx) {
      if (myActionAtStep) stepItems.push({ owner: p, a: myActionAtStep });
    } else {
      const pid = world.playerIds[p];
      const pol = policyByEnemyPid?.get(pid) ?? 'objective';
      stepItems.push({ owner: p, a: chooseOpponentStepAction(world, p, pol, stepNum) });
    }
  }
  return stepItems;
}

const WAIT_ACT = { type: 'wait' };

function advanceNode(pctx, node, action, nSim) {
  const count = nSim ?? pctx.sCount;
  const nextStep = pctx.myQueue.length + node.suffix.length + 1;
  const suffix = [...node.suffix, action];
  const proj = pctx.projCtl.advance(node.proj, action);
  const worlds = new Array(count);
  for (let s = 0; s < count; s++) {
    const w = cloneWorld(node.worlds[s]);
    if (w.phase !== 'game_over') {
      const stepItems = buildStepItems(w, pctx.ownerIdx, action, nextStep, pctx.policiesPerScenario[s], pctx.activeOrder);
      resolveStepInPlace(w, stepItems, nextStep, { trackDetails: false });
    }
    worlds[s] = w;
  }
  return { suffix, proj, worlds, score: 0 };
}

/** 从轮首前缀已模拟好的 rootWorlds 出发完整模拟 suffix（所有训练情景），返回统一口径计划分。 */
function scoreCompleteFromRoot(pctx, rootWorlds, suffix) {
  const sCount = rootWorlds.length;
  const vals = new Array(sCount);
  const prefixLen = pctx.myQueue.length;
  if (!pctx._rootScratch || pctx._rootScratch.length < sCount) {
    pctx._rootScratch = rootWorlds.map(w => cloneWorld(w));
  }
  for (let s = 0; s < sCount; s++) {
    const w = copyWorldInto(pctx._rootScratch[s], rootWorlds[s]);
    for (let k = 0; k < suffix.length; k++) {
      if (w.phase === 'game_over') break;
      const stepNum = prefixLen + k + 1;
      const items = buildStepItems(w, pctx.ownerIdx, suffix[k], stepNum, pctx.policiesPerScenario[s], pctx.activeOrder);
      resolveStepInPlace(w, items, stepNum, { trackDetails: false });
    }
    vals[s] = scoreScenarioUtility(w, pctx, true);
  }
  const base = aggregateVals(pctx, vals, sCount, suffix);
  if (!pctx.repeatMovePenalty) return base;
  // 统计整份队列（myQueue + suffix）中各单位第 2 次起的额外移动次数
  let extra = 0;
  const seenMovers = new Set();
  for (const a of [...pctx.myQueue, ...suffix]) {
    if (a.type !== 'move' || !a.unitId) continue;
    if (seenMovers.has(a.unitId)) extra++;
    else seenMovers.add(a.unitId);
  }
  return base - pctx.repeatMovePenalty * extra;
}

/** 快速 rollout 完成剩余队列（用于暖启动与超时前补全）。逐候选做 1 步前瞻模拟，预算内可随时安全截断补 wait。 */
function greedyRollout(pctx, rootNode, startNode, nSim, maxCands, deadlineMs, stats, maxEvals = Infinity) {
  let cur = startNode;
  const apLimit = pctx.apLimit;
  const maxSuffix = apLimit - pctx.myQueue.length;
  let timedOut = false;
  let evals = 0, workStopped = false;

  while (cur.suffix.length < maxSuffix && !workStopped) {
    if (performance.now() >= deadlineMs) { timedOut = true; break; }
    const cands = generateCandidates(pctx, cur, maxCands);
    if (!cands.length) {
      cur = { suffix: [...cur.suffix, WAIT_ACT], proj: cur.proj, worlds: cur.worlds, score: 0 };
      continue;
    }
    let bestSc = -Infinity, bestA = null;
    for (let i = 0; i < cands.length; i++) {
      if (evals >= maxEvals) { workStopped = true; break; }
      if ((i & 1) === 1 && performance.now() >= deadlineMs) { timedOut = true; break; }
      const a = cands[i];
      const sc = scoreCandidateAction(pctx, cur, a, nSim, false);
      stats.simulations += nSim;
      evals++;
      if (sc > bestSc + 1e-9 || (Math.abs(sc - bestSc) <= 1e-9 && bestA && preTieBetter(pctx.frame, a, bestA))) {
        bestSc = sc; bestA = a;
      }
    }
    if (!bestA) { if (!workStopped) timedOut = true; break; }
    // 只为贪心选中的胜者物化一个新节点（本步候选评估全部走暂存世界零分配）
    cur = advanceNode(pctx, cur, bestA, nSim);
  }

  // 若因截止中断，尾部以 wait 补齐到整轮长度（零模拟，微秒级）
  if (cur.suffix.length < maxSuffix) {
    const suffix = cur.suffix.slice();
    while (suffix.length < maxSuffix) suffix.push(WAIT_ACT);
    cur = { ...cur, suffix };
  }

  // 完整计划统一在全部训练情景上从 rootWorlds 重放打分（与 beam 末层完全同口径）
  cur.score = scoreCompleteFromRoot(pctx, rootNode.worlds, cur.suffix);
  cur.timedOut = timedOut;
  return cur;
}

function preTieBetter(frame, a, b) {
  return compareFramePos(frame, a.q ?? 0, a.r ?? 0, b.q ?? 0, b.r ?? 0) < 0;
}

const ACTION_TYPE_RANK = { move: 1, attack: 2, deploy: 3, heal: 4, demolish: 5, wait: 6 };

/** 完整后缀的严格全序比较（反对称、传递，且所有主键在纯几何旋转下精确不变）。 */
function canonicalSuffixCompare(pctx, sa, sb) {
  const f = pctx.frame;
  const len = Math.min(sa.length, sb.length);
  for (let i = 0; i < len; i++) {
    const aa = sa[i], ab = sb[i];
    const c = compareFramePos(f, aa.q ?? 0, aa.r ?? 0, ab.q ?? 0, ab.r ?? 0);
    if (c !== 0) return c;
    const ta = ACTION_TYPE_RANK[aa.type] ?? 9, tb = ACTION_TYPE_RANK[ab.type] ?? 9;
    if (ta !== tb) return ta - tb;
    const uta = aa.unitType ?? '', utb = ab.unitType ?? '';
    if (uta !== utb) return uta < utb ? -1 : 1;
    const ua = aa.unitId ?? aa.attackerId ?? aa.supportId ?? '', ub = ab.unitId ?? ab.attackerId ?? ab.supportId ?? '';
    if (ua !== ub) return ua < ub ? -1 : 1;
    const fa = aa.fromId ?? '', fb = ab.fromId ?? '';
    if (fa !== fb) return fa < fb ? -1 : 1;
  }
  return sa.length - sb.length;
}

function planTieBetter(pctx, a, b) {
  return canonicalSuffixCompare(pctx, a.suffix, b.suffix) < 0;
}

function betterPlan(pctx, a, b) {
  if (!b) return true;
  const sa = Math.round(a.score * 1000), sb = Math.round(b.score * 1000);
  if (sa !== sb) return sa > sb;
  return planTieBetter(pctx, a, b);
}

/** 独立验证情景复核：检查粒度为单情景（<0.5ms），严格在 deadlineMs 前收口。 */
function rerankPlans(pctx, candidatesPlans, verifyCount, deadlineMs) {
  const view = pctx.view, owner = pctx.owner, belief = pctx.belief;
  const biasList = [0.0, -0.3, 0.3, -0.65, 0.65, -0.15, 0.15, 0.45];
  const verifyWorlds = [];
  const verifyPolicies = [];
  const myQueue = pctx.myQueue;
  const prefixLen = myQueue.length;

  for (let s = 0; s < verifyCount; s++) {
    if (performance.now() >= deadlineMs - 1) return null; // 建池都来不及则直接沿用原 best
    const hidden = sampleHiddenScenario(belief, view, owner, s, verifyCount, 0.5);
    const w = createScenarioWorld(view, owner, belief, hidden, 100 + s);
    w.varianceMode = 'quantile';
    w.varianceBias = biasList[s % biasList.length];
    prepareRoundStartWorld(w);
    const polMap = assignScenarioPolicies(belief.oppModels, belief.enemyPids, s + 3, verifyCount, POLICY_KEYS);
    if (s === verifyCount - 1) {
      for (const pid of belief.enemyPids) {
        const wm = belief.oppModels[pid]?.weights;
        if (wm && wm.rush + wm.sniper >= 0.25) polMap.set(pid, 'rush');
      }
    }
    verifyPolicies.push(polMap);
    let cw = w;
    for (let step = 1; step <= prefixLen; step++) {
      if (cw.phase === 'game_over') break;
      const items = buildStepItems(cw, pctx.ownerIdx, myQueue[step - 1], step, polMap, pctx.activeOrder);
      const nw = cloneWorld(cw);
      resolveStepInPlace(nw, items, step, { trackDetails: false });
      cw = nw;
    }
    verifyWorlds.push(cw);
  }

  const scratchW = verifyWorlds.map(w => cloneWorld(w));
  let best = null, bestScore = -Infinity, bestFull = false;
  for (const plan of candidatesPlans) {
    if (performance.now() >= deadlineMs) { pctx.diagnostics.truncated = true; break; }
    const vals = [];
    let s = 0;
    for (; s < verifyCount; s++) {
      if ((s & 1) === 0 && performance.now() >= deadlineMs) break;
      const w = copyWorldInto(scratchW[s], verifyWorlds[s]);
      for (let k = 0; k < plan.suffix.length; k++) {
        if (w.phase === 'game_over') break;
        const stepNum = prefixLen + k + 1;
        const items = buildStepItems(w, pctx.ownerIdx, plan.suffix[k], stepNum, verifyPolicies[s], pctx.activeOrder);
        resolveStepInPlace(w, items, stepNum, { trackDetails: false });
      }
      vals.push(scoreScenarioUtility(w, pctx, true));
    }
    if (vals.length === 0) continue;
    const full = vals.length === verifyCount;
    // 若本计划只模拟了部分情景且已有完整计划胜出，则不再用部分均值替换完整评估
    if (!full && bestFull) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sorted = [...vals].sort((a, b) => a - b);
    const tailN = Math.max(1, Math.floor(vals.length / 4));
    let tail = 0;
    for (let i = 0; i < tailN; i++) tail += sorted[i];
    tail /= tailN;
    const sc = mean * (1 - pctx.riskWeight) + tail * pctx.riskWeight;
    if (!best || sc > bestScore + 0.001 || (Math.abs(sc - bestScore) <= 0.001 && planTieBetter(pctx, plan, best))) {
      if (full || !best) { best = plan; bestScore = sc; bestFull = full; }
    }
    if (!full) { pctx.diagnostics.truncated = true; break; }
  }
  return best;
}

// ---------------------------------------------------------------- 主入口

export function synthesizePlan(pctx, params) {
  const startMs = performance.now();
  const apLimit = pctx.apLimit;
  const maxSuffix = Math.max(0, apLimit - pctx.myQueue.length);
  const stats = pctx.stats;
  if (maxSuffix === 0) return [];

  const hardMs = pctx.hardDeadlineMs ?? (startMs + (params?.hardBudgetMs ?? 60));
  const verifyBudgetMs = params?.verifyBudgetMs ?? 12;
  const safetyDeadlineMs = hardMs - verifyBudgetMs - 1;

  pctx._cmpPre = makePreCmp(pctx.frame);
  pctx._pool = { atk: [], mv: [], hl: [], dp: [], dm: [] };
  pctx._sc = {
    effCpOwner: new Int16Array(pctx.view.controlPoints?.length ?? 0),
    valV: new Float64Array(16),
    oppArr: new Float64Array(16),
    vals: new Float64Array(16),
    ownThreatIn: new Float64Array(256),
    foeThreatIn: new Float64Array(256),
  };
  pctx.uParams = params ?? {};
  pctx.exchangeIncomingFactor = params?.exchangeIncomingFactor ?? 0.4;
  pctx.exchangeOutgoingFactor = params?.exchangeOutgoingFactor ?? 0.32;
  pctx.riskWeight = params?.riskWeight ?? (pctx.sCount <= 3 ? 0.15 : 0.24);
  pctx.ownUnitSlotMap = new Map(pctx.ownAliveUnits.map((u, i) => [u.id, i]));
  pctx.ownHqCi = pctx.view.headquarters?.[pctx.owner] ? pctx.board.idxAt(pctx.view.headquarters[pctx.owner].q, pctx.view.headquarters[pctx.owner].r) : -1;

  const worldPids = Object.keys(pctx.view.players ?? {});
  pctx.enemyHqCis = worldPids.map(pid => {
    const h = pctx.view.headquarters?.[pid];
    return h ? pctx.board.idxAt(h.q, h.r) : -1;
  });
  pctx.goalCis = [];
  for (const cp of pctx.view.controlPoints ?? []) {
    if (cp.owner === pctx.owner) continue;
    const ci = pctx.board.idxAt(cp.q, cp.r);
    if (ci >= 0) pctx.goalCis.push(ci);
  }
  for (const pid of worldPids) {
    if (pid === pctx.owner) continue;
    const h = pctx.view.headquarters?.[pid];
    if (h && h.alive !== false && (h.hp ?? 0) > 0) {
      const ci = pctx.board.idxAt(h.q, h.r);
      if (ci >= 0) pctx.goalCis.push(ci);
    }
  }
  pctx.hqDistFields = [];
  for (const pid of worldPids) {
    const h = pctx.view.headquarters?.[pid];
    if (pid !== pctx.owner && h?.alive !== false && (h?.hp ?? 0) > 0) {
      const f = pctx.staticData.hqDistByPlayer.get(pid);
      if (f) pctx.hqDistFields.push(f);
    }
  }
  pctx.cpIndexByCell = new Array(pctx.board.n);
  (pctx.view.controlPoints ?? []).forEach((cp, idx) => { const ci = pctx.board.idxAt(cp.q, cp.r); if (ci >= 0) pctx.cpIndexByCell[ci] = idx; });
  pctx.repairCpCis = [];
  for (const cp of pctx.view.controlPoints ?? []) {
    if (cp.owner === pctx.owner && (pctx.config.balance?.controlPointTypes?.[cp.kind]?.repairAmount ?? 0) > 0) {
      const ci = pctx.board.idxAt(cp.q, cp.r);
      if (ci >= 0) pctx.repairCpCis.push(ci);
    }
  }
  pctx.deployOrigins = [];
  {
    const ownHq = pctx.view.headquarters?.[pctx.owner];
    if (ownHq && ownHq.alive !== false && pctx.config.balance?.deployFromHq !== false) {
      pctx.deployOrigins.push({ id: ownHq.id, ci: pctx.board.idxAt(ownHq.q, ownHq.r), isHq: true, discount: 0 });
    }
    for (const cp of pctx.view.controlPoints ?? []) {
      if (cp.owner !== pctx.owner) continue;
      if (pctx.config.balance?.controlPointTypes?.[cp.kind]?.canDeploy === false) continue;
      const discount = pctx.config.balance?.controlPointTypes?.[cp.kind]?.deployDiscount ?? 0;
      pctx.deployOrigins.push({ id: cp.id, ci: pctx.board.idxAt(cp.q, cp.r), isHq: false, discount });
    }
  }
  const allTypesByPrior = Object.entries(pctx.buildPriorities).sort((a, b) => b[1].score - a[1].score).map(([t]) => t);
  pctx.sortedTypesByCost = supplies => allTypesByPrior.filter(t => (pctx.buildPriorities[t]?.cost ?? Infinity) <= supplies);
  pctx.fast = buildFastTables(pctx);

  // 训练情景初始化与前缀模拟（预算保护）
  const sCount = pctx.sCount;
  pctx.sCount = sCount;
  const scenWorlds = [];
  pctx.policiesPerScenario = [];
  for (let s = 0; s < sCount; s++) {
    const polMap = assignScenarioPolicies(pctx.belief.oppModels, pctx.belief.enemyPids, s, sCount, POLICY_KEYS);
    if (s === sCount - 1 && sCount >= 3) {
      for (const pid of pctx.belief.enemyPids) {
        const wm = pctx.belief.oppModels[pid]?.weights;
        if (wm && wm.rush + wm.sniper >= 0.28) polMap.set(pid, 'rush');
      }
    }
    pctx.policiesPerScenario.push(polMap);
    const hidden = sampleHiddenScenario(pctx.belief, pctx.view, pctx.owner, s, sCount);
    const w = createScenarioWorld(pctx.view, pctx.owner, pctx.belief, hidden, s);
    w.varianceMode = 'quantile';
    w.varianceBias = [-0.65, 0.0, 0.65][s % 3];
    prepareRoundStartWorld(w);
    scenWorlds.push(w);
  }
  pctx.ownerIdx = scenWorlds[0].pIdxOf.get(pctx.owner);
  pctx.activeOrder = scenWorlds[0].turnOrder.filter(p => scenWorlds[0].pStatus[p] === 1);

  const rootWorlds = scenWorlds.map(w => cloneWorld(w));
  for (let step = 1; step <= pctx.myQueue.length; step++) {
    for (let s = 0; s < sCount; s++) {
      const cw = rootWorlds[s];
      if (cw.phase === 'game_over') continue;
      const items = buildStepItems(cw, pctx.ownerIdx, pctx.myQueue[step - 1], step, pctx.policiesPerScenario[s], pctx.activeOrder);
      resolveStepInPlace(cw, items, step, { trackDetails: false });
    }
  }
  pctx.projCtl = createRootProj(pctx);
  const rootNode = { suffix: [], proj: pctx.projCtl.root, worlds: rootWorlds, score: 0 };
  pctx._scratch = rootWorlds.map(w => cloneWorld(w));

  pctx.repeatMovePenalty = params?.repeatMovePenalty ?? 0;

  // 1) 暖启动：固定候选评估次数的快速贪心 rollout（墙钟仅作安全上限）。
  //    暖启动上限随软预算同比缩放（默认 48ms → 12ms），测试放宽 softBudgetMs 时
  //    不能仍被固定的 12ms 截断，否则确定性工作量预算下重放轨迹会随机器负载漂移。
  const warmBudgetMs = Math.max(12, Math.round((pctx.softBudgetMs ?? 48) * 0.25));
  const warmDeadline = Math.min(safetyDeadlineMs, performance.now() + warmBudgetMs);
  const warmNode = greedyRollout(pctx, rootNode, rootNode, Math.min(2, sCount), params?.warmCands ?? 10, warmDeadline, stats, params?.warmMaxEvals ?? 56);
  let bestPlan = warmNode;
  stats.warmStartMs = Number((performance.now() - startMs).toFixed(3));

  // 2) 逐层预算分配的确定性全深度束搜索：
  //    每层分到剩余工作量预算的均摊份额 layerCap，到份额只缩当层候选宽度并进入下一层，
  //    绝不在第 2~3 层半路耗尽全部预算丢掉深回合；墙钟 deadlineMs 仅作过载安全闸。
  //    正常机器上由确定性 maxNodes 控制，跨次/跨座位/旋转结果严格一致。
  let beam = [rootNode];
  const beamWidth = pctx.beamWidth;
  const candPerNode = pctx.candPerNode;
  let completedFullDepth = false;
  const fullPlansPool = [];

  const beamStartMs = performance.now();
  const beamDeadlineMs = Math.min(beamStartMs + pctx.softBudgetMs, safetyDeadlineMs);
  for (let layer = 1; layer <= maxSuffix; layer++) {
    if (performance.now() >= beamDeadlineMs) {
      pctx.diagnostics.truncated = true;
      break;
    }
    const layersLeft = maxSuffix - layer + 1;
    const layerCap = Math.max(beamWidth * 2, Math.floor(Math.max(pctx.maxNodes - stats.nodes, beamWidth * 2) / layersLeft));
    const expanded = [];
    let timeCapped = false, budgetCapped = false;
    let layerExpanded = 0;

    for (let bi = 0; bi < beam.length; bi++) {
      if (layerExpanded >= layerCap) { budgetCapped = true; break; }
      if (performance.now() >= beamDeadlineMs) { timeCapped = true; pctx.diagnostics.truncated = true; break; }
      const node = beam[bi];
      const cands = generateCandidates(pctx, node, candPerNode);
      for (const a of cands) {
        if (layerExpanded >= layerCap) { budgetCapped = true; break; }
        if ((layerExpanded & 7) === 0 && performance.now() >= beamDeadlineMs) { timeCapped = true; pctx.diagnostics.truncated = true; break; }
        const sc = scoreCandidateAction(pctx, node, a, sCount, layer === maxSuffix);
        stats.nodes++; layerExpanded++;
        stats.simulations += sCount;
        expanded.push({ parent: node, a, score: sc, suffixWith: [...node.suffix, a] });
      }
      if (budgetCapped || timeCapped) break;
    }

    if (expanded.length === 0) break;

    expanded.sort((a, b) => {
      const sa = Math.round(a.score * 1000), sb = Math.round(b.score * 1000);
      if (sb !== sa) return sb - sa;
      // 比完整后缀（不仅比较末动作），同分排序严格反对称且不依赖插入顺序
      const sufA = a.suffixWith ? a.suffixWith : [...a.parent.suffix, a.a];
      const sufB = b.suffixWith ? b.suffixWith : [...b.parent.suffix, b.a];
      return canonicalSuffixCompare(pctx, sufA, sufB);
    });

    // 先去重选出 beamWidth 个胜者，再只为胜者物化后续层要用的 world 列表
    const winnerEntries = [];
    const seenSig = new Set();
    for (const e of expanded) {
      const sig = suffixSignature(suffixOfEntry(e));
      if (seenSig.has(sig)) continue;
      seenSig.add(sig);
      winnerEntries.push(e);
      if (winnerEntries.length >= beamWidth) break;
    }
    const nextBeam = winnerEntries.map(e => {
      const mat = advanceNode(pctx, e.parent, e.a, sCount);
      mat.score = e.score;
      return mat;
    });
    beam = nextBeam;

    if (layer === maxSuffix) {
      for (const n of beam) if (betterPlan(pctx, n, bestPlan)) bestPlan = n;
      fullPlansPool.push(...beam.slice(0, 3));
      completedFullDepth = true;
    }
    if (budgetCapped) stats.workBudgetStops = (stats.workBudgetStops ?? 0) + 1;
    if (timeCapped) break;
  }

  // 3) 独立验证情景终选复核（严格受 hardMs 上限约束）
  const finalPool = [];
  const seenPlans = new Set();
  const addCandidate = suffix => {
    if (!suffix || !suffix.length) return;
    const key = suffixSignature(suffix);
    if (!seenPlans.has(key)) { seenPlans.add(key); finalPool.push({ suffix }); }
  };
  addCandidate(bestPlan.suffix);
  for (const p of fullPlansPool) addCandidate(p.suffix);
  if (!completedFullDepth && performance.now() < hardMs - verifyBudgetMs) {
    const fillDeadline = Math.min(hardMs - verifyBudgetMs - 1, startMs + pctx.softBudgetMs);
    const comp = greedyRollout(pctx, rootNode, beam[0], Math.min(2, sCount), 10, fillDeadline, stats, params?.fillMaxEvals ?? 40);
    addCandidate(comp.suffix);
  }

  const verifyCount = params?.verifyCount ?? 8;
  if (finalPool.length > 1 && performance.now() < hardMs - 4) {
    const rerankDeadline = Math.min(hardMs - 2, performance.now() + verifyBudgetMs);
    const chosen = rerankPlans(pctx, finalPool, verifyCount, rerankDeadline);
    if (chosen) bestPlan = { suffix: chosen.suffix };
  }

  stats.totalPlanMs = Number((performance.now() - startMs).toFixed(3));
  stats.completedFullDepth = completedFullDepth ? 1 : 0;
  return bestPlan.suffix.length ? bestPlan.suffix : [WAIT_ACT];
}

function shotAnchorMass(belief, board, q, r) {
  const ci = board.idxAt(q, r);
  if (ci < 0 || belief.visibleMask[ci]) return 0;
  let m = 0;
  for (const t of belief.activeTracks) {
    if (t.dist[ci] > 0.05) m += t.dist[ci] * t.weight * 1.6;
  }
  return m;
}



function suffixOfEntry(e) {
  const chain = [];
  let cur = e;
  while (cur && cur.a) { chain.push(cur.a); cur = cur.parent; }
  const base = cur && cur.suffix ? cur.suffix : [];
  const out = new Array(base.length + chain.length);
  for (let i = 0; i < base.length; i++) out[i] = base[i];
  for (let i = 0; i < chain.length; i++) out[base.length + i] = chain[chain.length - 1 - i];
  return out;
}

export const __plannerInternals = {
  generateCandidates,
  scoreScenarioUtility,
  scoreCandidateAction,
  advanceNode,
  scoreCompleteFromRoot,
};

export function suffixSignature(suffix) {
  const parts = new Array(suffix.length);
  for (let i = 0; i < suffix.length; i++) {
    const a = suffix[i];
    parts[i] = `${a.type}:${a.unitId ?? a.attackerId ?? a.supportId ?? a.unitType ?? ''}:${a.q ?? ''},${a.r ?? ''}:${a.fromId ?? ''}`;
  }
  return parts.join('|');
}
