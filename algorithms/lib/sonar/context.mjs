// algorithms/lib/sonar/context.mjs
//
// 每次 decide 只建一次的只读上下文：棋盘、规则参数、座位映射、座位局部坐标系（规范排序与
// tie-break 用）、距离场、当前视野，以及进程内记忆的句柄。搜索期间的所有模块都从这里取
// 静态数据，避免重复计算。
//
// 座位局部坐标系与 fog-scout 同构：原点 = 自家总部（无总部时取己方单位取整重心），极轴 =
// 原点 → 棋盘重心。格子的 (dot, cross) 是平面坐标 (X = 2q + r, Y = 3r) 在该坐标系下的
// 线性不变量，棋盘整体旋转 / 镜像 + 座位一起变换时数值不变，因此所有候选排序、单位编号、
// 玩家编号都能做到旋转等变，不偏向任何绝对方向。

import { Board, cellIndex, cellDist, distanceField, qOf, rOf, CELLS } from './board.mjs';
import { readConfig } from './config.mjs';

/**
 * 参数覆盖（竞技场标定用）：全局覆盖 + 调用方传入，按一层对象深合并。
 */
let globalOverrides = {};

export function setParams(params) {
  globalOverrides = mergeParams(globalOverrides, params ?? {});
}

export function clearParams() {
  globalOverrides = {};
}

function mergeParams(base, patch) {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = { ...out[key], ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function buildContext(game, owner, memory, params = {}) {
  const board = new Board(game);
  const cfg = readConfig(game);
  const round = Number.isFinite(game.turn?.roundNumber) ? game.turn.roundNumber : (game.turn?.turnNumber ?? 1);
  const revealed = game.fog?.revealed === true || cfg.fog.revealFromRound !== null && round >= cfg.fog.revealFromRound;

  // ---- 座位局部坐标系
  const ownHq = game.headquarters?.[owner];
  const ownUnits = (game.units ?? []).filter(u => u && u.alive !== false && u.owner === owner);
  let originQ;
  let originR;
  if (ownHq && ownHq.alive !== false && Number.isFinite(ownHq.q)) {
    originQ = ownHq.q;
    originR = ownHq.r;
  } else if (ownUnits.length > 0) {
    originQ = Math.round(ownUnits.reduce((s, u) => s + u.q, 0) / ownUnits.length);
    originR = Math.round(ownUnits.reduce((s, u) => s + u.r, 0) / ownUnits.length);
  } else {
    originQ = 0;
    originR = 0;
  }
  const planeX = i => 2 * qOf(i) + rOf(i);
  const planeY = i => 3 * rOf(i);
  const originX = 2 * originQ + originR;
  const originY = 3 * originR;
  // 未归一化极轴（N 倍）：只需序关系，保持整数精确。
  const axisX = board.centroidX - board.cellCount * originX;
  const axisY = board.centroidY - board.cellCount * originY;
  const degenerate = axisX === 0 && axisY === 0;
  const originI = cellIndex(originQ, originR);
  const frameKey = i => {
    if (degenerate) return { dot: -cellDist(i, originI), cross: 0 };
    const dx = planeX(i) - originX;
    const dy = planeY(i) - originY;
    return { dot: 3 * dx * axisX + dy * axisY, cross: dx * axisY - dy * axisX };
  };
  // 比较：dot 大者优先（靠中心），再 cross 小者；退化时用绝对坐标补成全序。
  const compareCells = (a, b) => {
    const ka = frameKey(a);
    const kb = frameKey(b);
    if (kb.dot !== ka.dot) return kb.dot - ka.dot;
    if (ka.cross !== kb.cross) return ka.cross - kb.cross;
    if (qOf(a) !== qOf(b)) return qOf(a) - qOf(b);
    return rOf(a) - rOf(b);
  };

  // ---- 玩家映射：0 = 自己，其余为存活对手，按其总部在座位坐标系里的键排序（旋转等变）。
  const enemies = Object.keys(game.players ?? {})
    .filter(id => id !== owner && game.players[id]?.status === 'active');
  const enemyHqCell = id => {
    const hq = game.headquarters?.[id];
    return hq && Number.isFinite(hq.q) ? cellIndex(hq.q, hq.r) : -1;
  };
  enemies.sort((a, b) => {
    const ca = enemyHqCell(a);
    const cb = enemyHqCell(b);
    if (ca >= 0 && cb >= 0 && ca !== cb) return compareCells(ca, cb);
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const players = [owner, ...enemies];
  const playerIdx = new Map(players.map((id, index) => [id, index]));

  // ---- 距离场（只穿平原格）
  const fields = { myHq: null, enemyHq: [], cp: [] };
  const myHqCell = ownHq && ownHq.alive !== false && Number.isFinite(ownHq.q) ? cellIndex(ownHq.q, ownHq.r) : -1;
  fields.myHq = myHqCell >= 0 ? distanceField(board, [myHqCell]) : null;
  for (const id of enemies) {
    const cell = enemyHqCell(id);
    fields.enemyHq.push(cell >= 0 ? distanceField(board, [cell]) : null);
  }
  for (const point of game.controlPoints ?? []) {
    if (!point || !Number.isFinite(point?.q)) continue;
    fields.cp.push(distanceField(board, [cellIndex(point.q, point.r)]));
  }
  // 到最近敌方总部的步数（多对手取最小）。
  const nearestEnemyHq = new Int16Array(CELLS).fill(-1);
  for (const field of fields.enemyHq) {
    if (!field) continue;
    for (let i = 0; i < CELLS; i += 1) {
      if (field[i] < 0) continue;
      if (nearestEnemyHq[i] < 0 || field[i] < nearestEnemyHq[i]) nearestEnemyHq[i] = field[i];
    }
  }

  // ---- 当前视野（服务端给的 visibleCells；揭雾后全图可见）
  const visible = new Uint8Array(CELLS);
  if (revealed) {
    for (const i of board.cells) visible[i] = 1;
  } else if (Array.isArray(game.fog?.visibleCells)) {
    for (const key of game.fog.visibleCells) {
      const [q, r] = key.split(',');
      const qi = Number(q);
      const ri = Number(r);
      if (Number.isFinite(qi) && Number.isFinite(ri) && Math.abs(qi) < 16 && Math.abs(ri) < 16) {
        visible[cellIndex(qi, ri)] = 1;
      }
    }
  }

  // ---- 己方单位的规范编号（按兵种固定序 + 座位坐标键），搜索期间用稳定序号做 tie-break。
  const ownSorted = ownUnits.slice().sort((a, b) => {
    const ta = cfg.typeIndex[a.type] ?? 99;
    const tb = cfg.typeIndex[b.type] ?? 99;
    if (ta !== tb) return ta - tb;
    return compareCells(cellIndex(a.q, a.r), cellIndex(b.q, b.r));
  });
  const unitOrder = new Map(ownSorted.map((u, index) => [u.id, index]));

  // ---- 据点流量：自己的 stats 精确；对手只能靠记忆（公开归属逐轮累计）。
  const hold = players.map(id => Number.isFinite(game.players?.[id]?.stats?.controlHold) ? game.players[id].stats.controlHold : (memory?.hold?.[id] ?? estimateHold(game, id, round)));
  const holdRounds = players.map(id => Number.isFinite(game.players?.[id]?.stats?.controlHoldRounds) ? game.players[id].stats.controlHoldRounds : (memory?.holdRounds?.[id] ?? Math.max(0, round - 1)));

  const ctx = {
    game, owner, board, cfg, round, revealed, players, playerIdx, enemies,
    frameKey, compareCells, degenerate,
    fields, fieldsByOwner: fields.enemyHq, nearestEnemyHq, visible, unitOrder,
    hold, holdRounds,
    memory,
    params: mergeParams(mergeParams(DEFAULT_PARAMS, globalOverrides), params ?? {}),
    ap: cfg.balance.actionsPerTurn,
    maxTurns: cfg.balance.maxTurns,
    startedAt: performance.now(),
    stats: { nodes: 0, sims: 0, evaluations: 0, cacheHits: 0, truncated: false },
  };
  return ctx;
}

/**
 * 可调参数（全部有默认值，离线对抗测试再标定）。
 * 评估项以裁决分为单位；搜索项控制束宽 / 候选数 / 风险厌恶。
 */
export const DEFAULT_PARAMS = Object.freeze({
  // 评估
  siegePotential: 0.5,        // 攻城潜力系数（未来总部伤害期望）
  exposureReach: 0.5,         // 敌军可达范围内真正开火的比率
  exposureWeight: 1.0,        // 暴露惩罚权重
  focusShare: 0.6,            // 对手集火最优目标的概率（其余按权重分摊）
  threatValueWeight: 0.6,     // 双方单位威胁价值（未来输出期望）的权重
  supplyValue: 0.8,           // 未花补给折算兵力的比率：单位会阵亡、补给不会，存钱并不亏
  midRoundAttackPotential: 0.5,
  // 兵种效用系数（相对造价）与同兵种边际递减；侦察的价值主要在第 1 个（视野）。
  utilityFactor: { infantry: 1.2, scout: 0.75, heavy: 0.95, ranger: 1.35, support: 0.8 },
  utilityDecay: { infantry: 0.92, scout: 0.25, heavy: 0.7, ranger: 0.9, support: 0.6 },
  utilityWeight: 1.0,
  // 启发式走位（策略 / 候选预打分）
  advanceStep: 0.05,          // 朝目标每近一步的价值 = advanceStep × enemyHqDamage × 期望伤害
  kiteBonus: 6,               // 远程单位保持射程距离的奖励（裁决分）
  tooClosePenalty: 8,         // 远程单位被近战贴身的惩罚
  isolationPenalty: 4,        // 孤军（2 格内无友军）惩罚
  scoutVisionValue: 0.25,     // 侦察每多看一格的价值
  captureBase: 1.0,           // 占点价值的总体系数
  contestedCpDiscount: 1.0,   // 争议据点折扣（1 = 关闭；实测开启会让部队被动驻点、整体胜率大幅下降）
  incomeArmyRate: 0.5,        // 据点收入折算兵力的比率
  deployCompositionBonus: 12, // 补齐编制缺口的奖励
  blindFireFactor: 0.5,       // 盲射预打分折扣
  // 搜索
  beamWidth: 6,
  shortlist: 16,
  partialScenarios: 2,         // 中间深度剪枝只评估前 N 个情景（0 = 全部）；减少热路径评估次数
  sharedOpponentPrediction: false, // 对手预测按节点各自算：共享预测会让搜索忽略「我走进对手射程」的反制，实测 2 人胜率从 ~95% 跌到 ~26%
  riskLambda: 0.15,           // 风险厌恶：value = mean − λ × (mean − min)
  failPenalty: 6,             // 每个失败/作废动作的扣分
  missPenalty: 1.5,           // 攻击落空 / 治疗无目标（浪费一个行动点）的扣分
  nodeBudget: null,           // 非 null 时按节点数而非墙钟停止扩展（竞技场确定性模式）
  // 时间预算（墙钟，从 decide 入口算起）。硬性上限 100ms；并发跑批时单个不可中断片段
  // （候选生成 / 一次评估 / GC）会被 CPU 争抢拉长 2–3 倍，所以硬截止留 ~30% 余量。
  budgetMs: 48,               // 束搜索软预算：超过后不再开新节点
  hardBudgetMs: 60,           // 硬截止：候选 / 对手预测 / 情景循环内检查，超过即停止扩展
  finalizeBudgetMs: 54,       // 「到此为止」候选的终结评估最晚开始时间
});

/** 无记忆时的据点流量估计：假定当前归属自开局起未变（只在进程重启后首轮回退用）。 */
function estimateHold(game, id, round) {
  const owned = (game.controlPoints ?? []).filter(point => point?.owner === id).length;
  return owned * Math.max(0, round - 1);
}

export { cellIndex, cellDist };
