// algorithms/builtin/penumbra.mjs
//
// penumbra — 半影算法（迷雾+同时 fog 专用）
//
// 命名含义：penumbra（半影）是天文学中介于全明（本影外的完全受光区）与本影（完全黑暗）之间的过渡区——
// 正如迷雾对局的认知状态既非全知也非全盲，而是带有概率结构的信念分布。半影算法据此命名：
// 在信念半影中对敌军位置、兵种与战略意图维持概率估计，并在多个合理未来情景下联合规划整轮行动。
//
// 架构：
// - board.mjs    ：几何 / LOS / 形状覆盖 / BFS / 预计算瞄准与威胁矩阵 / 座位局部整数等变坐标系。
// - belief.mjs   ：迷雾信念模型（残影移动扩散 + 严格可见排除 + 公开补给守恒幽灵估计 + 刚占点规则演绎）
//                  与对手策略模型（rush / objective / turtle / guerrilla / heavy / sniper 混合权重）。
// - opponent.mjs ：上述策略模型的假想对手 rollout 策略（仅感知对手局部视野内目标，不全知狙击雾中单位）。
// - sim.mjs      ：逐子阶段精确分步结算镜像 + 轮界占点/流量/收入/维修/裁决（engine 模式与引擎逐值对拍 0 误差）。
// - planner.mjs  ：多情景整轮联合规划（贪心暖启动 + 逐行动点束搜索 + CVaR 尾部风险效用 + 超时贪心补全）。
//
// 信息公平：只消费传入的玩家投影视图（与 GET /api/games/:id 和 local-worker decide 通道同源）与 ctx.owner；
// 不读观战/全量接口、token、rngState、对手队列或事件序号间隙/时间差。不硬编码地图 ID 或绝对坐标。
//
// 时间预算：单调时钟 performance.now() 控制，软预算默认 58ms（显著低于 100ms 硬限制），并配确定性节点预算；
// 同轮前缀一致时命中整轮计划缓存（O(队列长) 微秒级返回，并自报 cacheHit 诊断）。

import { getBoard, makeSeatFrame, reachableCellIndices } from '../lib/penumbra/board.mjs';
import { buildBelief } from '../lib/penumbra/belief.mjs';
import { synthesizePlan, getStaticBoardData, computeBuildPriorities } from '../lib/penumbra/planner.mjs';
import { toExternalAction, validateActionForQueue } from '../lib/penumbra/sim.mjs';

export const DEFAULT_PARAMS = Object.freeze({
  softBudgetMs: 48,      // 束搜索阶段专属墙钟软上限（自束循环起点计，仅作过载安全闸；正常由 maxNodes 确定性工作量控制）
  hardBudgetMs: 72,      // 自入口 decide 起点计时的绝对硬截止（覆盖搜索+终选复核），距 100ms 留 ≥28ms 余量
  verifyCount: 8,        // 独立验证情景终选复核数
  verifyBudgetMs: 14,    // 终选复核额外预算上限
  beamWidth2p: 5,
  beamWidth3p: 4,
  beamWidthMulti: 3,
  candPerNode2p: 14,
  candPerNodeMulti: 14,
  sCount: 3,             // 训练情景数（搜索用）
  maxNodes: 320,         // 2 人局整轮节点工作量预算（逐层均摊、全深度推进；经 3 种子段×300 局标定）
  maxNodes3p: 260,       // 3 人局整轮节点工作量预算
  maxNodesMulti: 120,    // 4 人及以上多人局节点工作量预算（按人数降预算保全层并留出更大墙钟余量）
  repeatMovePenalty: 0.15, // 同单位一轮内第 2 次起移动的惩罚（抑制无意义往返踱步）
  warmMaxEvals: 56,      // 暖启动贪心 rollout 固定候选评估次数上限（确定性工作量控制）
  fillMaxEvals: 40,      // 超时补全 rollout 固定候选评估次数上限
  riskWeight: 0.15,      // CVaR 下尾情景混合权重（风险控制强度）
  linearScoreWeight: 0.06, // 线性裁决分差项权重（防胜率饱和躺平，保持持续扩大战果动力）
  exchangeIncomingFactor: 0.40, // 下一轮敌方火力折减系数（考虑迷雾与走位未命中）
  exchangeOutgoingFactor: 0.32, // 下一轮我方火力折减系数
  waitPenalty: 0.03,     // 同分偏好非 wait 动作的微小倾向
  planCacheLimit: 128,   // 按 (gameId, owner) 隔离的 LRU 上限
});

const planCache = new Map(); // `${game.id}|${owner}|${testParamsTag}` -> cache entry
let testParamsOverride = null;
let testParamsTag = 'default';

function stableKeyOf(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableKeyOf).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableKeyOf(v[k])).join(',') + '}';
}

/**
 * 测试/离线消融专用参数钩子（生产运行不调用即为纯 DEFAULT_PARAMS）。
 * 缓存键按参数内容生成稳定命名空间（同一参数集重复 set 不会清空其缓存，便于新旧版本包装器在同一进程交错对战）。
 * 仅在内存中生效，不读环境变量、不做 I/O。
 */
export function __setTestParams(override) {
  testParamsOverride = override && typeof override === 'object' ? { ...override } : null;
  testParamsTag = testParamsOverride ? stableKeyOf(testParamsOverride) : 'default';
}

/** 测试专用：清空全部计划缓存与统计记忆。 */
export function clearPenumbraCaches() {
  planCache.clear();
}

/** 测试专用：只读计划缓存条目（供缓存行为单元测试断言）。 */
export function getPlanCacheEntry(gameId, owner) {
  return planCache.get(`${gameId}|${owner}|${testParamsTag}`) ?? null;
}

function actionKeyOf(a) {
  return `${a.type}|${a.unitId ?? a.attackerId ?? a.supportId ?? ''}|${a.unitType ?? ''}|${a.fromId ?? ''}|${a.q ?? ''},${a.r ?? ''}`;
}

/** 视图状态指纹：防止同 game.id 同轮但不同盘面（如外部替换/镜像测试）误命中计划缓存。 */
function stateFingerprint(game, owner, round) {
  const parts = [`r${round}`];
  const units = game.units ?? [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u && u.alive !== false) parts.push(`${u.id}:${u.q},${u.r}:${u.hp}`);
  }
  const hqs = game.headquarters ?? {};
  for (const id of Object.keys(hqs).sort()) {
    const h = hqs[id];
    if (h) parts.push(`h${id}:${h.q},${h.r}:${h.hp}:${h.alive ? 1 : 0}`);
  }
  for (const cp of game.controlPoints ?? []) parts.push(`c${cp.id}:${cp.owner ?? '-'}`);
  parts.push(`s${game.resources?.[owner]?.supplies ?? 0}`);
  for (const s of game.fog?.lastSeen ?? []) parts.push(`l${s.unitId}:${s.q},${s.r}:${s.hp}:${s.seenRound}`);
  return parts.join(';');
}

/** 兜底合法候选生成（搜索异常或超时极早截断时按简单优先级给出经过严格镜像校验的合法动作）。 */
function fallbackLegalAction(game, owner, queue) {
  const board = getBoard(game);
  const config = game.config;
  const units = (game.units ?? []).filter(u => u.alive !== false && u.owner === owner);
  const attackLimit = config.balance?.attacksPerUnit ?? 1;

  // 1) 射程内攻击可见敌军/敌方总部
  const targets = [
    ...units.filter(() => false),
    ...(game.units ?? []).filter(u => u.alive !== false && u.owner !== owner),
    ...Object.entries(game.headquarters ?? {}).filter(([id, h]) => id !== owner && h?.alive !== false && (h.hp ?? 0) > 0).map(([, h]) => h),
  ];
  for (const u of units) {
    if (!(u.attackRange > 0)) continue;
    for (const t of targets) {
      const cand = { type: 'attack', attackerId: u.id, q: t.q, r: t.r };
      if (validateActionForQueue(board, config, game, queue, cand, owner)) return toExternalAction(cand);
    }
  }
  // 2) 移动到可达空格（避开总部/已知占位格，朝最近未占领据点或敌方总部靠近）
  const blockedKeys = new Set();
  for (const u of game.units ?? []) if (u?.alive !== false) blockedKeys.add(`${u.q},${u.r}`);
  for (const h of Object.values(game.headquarters ?? {})) if (h?.alive !== false) blockedKeys.add(`${h.q},${h.r}`);
  for (const item of queue) if ((item.type === 'move' || item.type === 'deploy') && Number.isFinite(item.q)) blockedKeys.add(`${item.q},${item.r}`);

  const goals = [
    ...(game.controlPoints ?? []).filter(c => c.owner !== owner),
    ...Object.entries(game.headquarters ?? {}).filter(([id, h]) => id !== owner && h?.alive !== false).map(([, h]) => h),
  ];
  let bestCand = null, bestD = Infinity;
  for (const u of units) {
    const fromIdx = board.idxAt(u.q, u.r);
    if (fromIdx < 0 || !(u.moveRange > 0)) continue;
    const reach = reachableCellIndices(board, board.baseTerrain, fromIdx, u.moveRange);
    for (const ci of reach) {
      const q = board.qArr[ci], r = board.rArr[ci];
      if (blockedKeys.has(`${q},${r}`)) continue;
      let dGoal = 0;
      if (goals.length) {
        dGoal = Math.min(...goals.map(g => Math.max(Math.abs(q - g.q), Math.abs(r - g.r), Math.abs(q + r - g.q - g.r))));
      }
      const cand = { type: 'move', unitId: u.id, q, r };
      if (dGoal < bestD && validateActionForQueue(board, config, game, queue, cand, owner)) {
        bestD = dGoal;
        bestCand = toExternalAction(cand);
      }
    }
  }
  if (bestCand) return bestCand;
  // wait 在所有守卫通过且 AP 未满时恒合法
  return { type: 'wait', payload: {} };
}

function getCachedPlan(cacheKey, round, stateSig, queueKeys, queueLen) {
  const entry = planCache.get(cacheKey);
  if (!entry) return null;
  if (entry.round !== round || entry.stateSig !== stateSig) return null;
  if (queueLen >= entry.fullKeys.length) return null;
  for (let i = 0; i < queueLen; i++) {
    if (queueKeys[i] !== entry.fullKeys[i]) return null;
  }
  // LRU 触碰：移到末尾
  planCache.delete(cacheKey);
  planCache.set(cacheKey, entry);
  return entry;
}

function storePlanCache(cacheKey, entry) {
  if (planCache.has(cacheKey)) planCache.delete(cacheKey);
  planCache.set(cacheKey, entry);
  while (planCache.size > DEFAULT_PARAMS.planCacheLimit) {
    planCache.delete(planCache.keys().next().value);
  }
}

export default {
  name: 'penumbra',
  description: '迷雾+同时：概率信念与对手策略建模、多情景同步分步模拟的整轮联合规划与风险约束搜索',

  __setTestParams,

  decide(game, _utils, ctx) {
    const params = testParamsOverride ? { ...DEFAULT_PARAMS, ...testParamsOverride } : DEFAULT_PARAMS;
    const tStart = performance.now();
    const owner = ctx?.owner;
    const diagnostics = ctx?.diagnostics ?? null;
    const diag = (k, v) => { if (diagnostics && typeof diagnostics === 'object') diagnostics[k] = v; };

    if (!owner || !game || game.config?.mode !== 'fog') return null;
    if (game.phase !== 'active') return null;
    if (game.players?.[owner]?.status !== 'active') return null;
    const plan = game.plan;
    if (!plan || (plan.committed ?? []).includes(owner)) return null;

    const queue = Array.isArray(plan.myQueue) ? plan.myQueue : [];
    const apLimit = game.config?.balance?.actionsPerTurn ?? 5;
    if (queue.length >= apLimit) return null;

    const round = game.turn?.roundNumber ?? 1;
    const cacheKey = `${game.id ?? 'no-id'}|${owner}|${testParamsTag}`;
    const queueKeys = queue.map(actionKeyOf);
    const stateSig = stateFingerprint(game, owner, round);

    const cached = getCachedPlan(cacheKey, round, stateSig, queueKeys, queue.length);
    if (cached) {
      const pick = cached.externalActions[queue.length - cached.baseLen];
      if (pick) {
        diag('cacheHit', 1);
        diag('cacheMiss', 0);
        return cloneExternal(pick);
      }
    }

    diag('cacheHit', 0);
    diag('cacheMiss', 1);

    const board = getBoard(game);
    if (!board.n) return fallbackLegalAction(game, owner, queue);

    try {
      const tBelief0 = performance.now();
      const belief = buildBelief(game, owner, board);
      const beliefMs = performance.now() - tBelief0;
      const playersCount = Object.keys(game.players ?? {}).length;
      const ownHq = game.headquarters?.[owner] ?? null;
      const frame = makeSeatFrame(board, ownHq);

      // 规范等变的我方单位顺序：按 (type, inner desc, wedge asc) 排序——不依赖 view.units 顺序或随机 UUID。
      const ownAliveUnits = (game.units ?? []).filter(u => u && u.owner === owner && u.alive !== false);
      const canonSorted = [...ownAliveUnits].sort((a, b) => {
        if (a.type !== b.type) return a.type < b.type ? -1 : 1;
        const fa = frame(a.q, a.r), fb = frame(b.q, b.r);
        if (fb.inner !== fa.inner) return fb.inner - fa.inner;
        if (fa.wedge !== fb.wedge) return fa.wedge - fb.wedge;
        if (fa.norm !== fb.norm) return fa.norm - fb.norm;
        if (a.hp !== b.hp) return (a.hp ?? 0) - (b.hp ?? 0);
        return 0;
      });

      const w = configWeights(game.config);
      const scoreScale = computeScoreScale(game.config, w);

      const searchStats = { nodes: 0, simulations: 0, warmStartMs: 0, totalPlanMs: 0 };
      const staticData = getStaticBoardData(board, game.config, game);
      const elapsedAfterStatic = performance.now() - tStart;
      const planBudget = Math.max(8, Math.min(params.softBudgetMs, params.hardBudgetMs - elapsedAfterStatic - params.verifyBudgetMs - 2));
      const pctx = {
        view: game, owner, board, config: game.config, belief, frame,
        myQueue: queue, apLimit,
        ownAliveUnits: canonSorted,
        buildPriorities: computeBuildPriorities(game, owner, belief),
        sCount: params.sCount,
        beamWidth: playersCount <= 2 ? params.beamWidth2p : playersCount === 3 ? params.beamWidth3p : params.beamWidthMulti,
        candPerNode: playersCount <= 2 ? params.candPerNode2p : params.candPerNodeMulti,
        maxNodes: playersCount <= 2 ? params.maxNodes : playersCount === 3 ? (params.maxNodes3p ?? params.maxNodes) : (params.maxNodesMulti ?? params.maxNodes),
        riskWeight: params.riskWeight,
        waitPenalty: params.waitPenalty,
        scoreScale,
        linearScoreWeight: params.linearScoreWeight ?? 0.06,
        softBudgetMs: planBudget,
        hardDeadlineMs: tStart + params.hardBudgetMs,
        staticData,
        stats: searchStats,
        diagnostics: diagnostics ?? {},
      };

      const suffix = synthesizePlan(pctx, params);
      const externalActions = suffix.map(toExternalAction).filter(Boolean);
      if (!externalActions.length) {
        diag('fallbacks', 1);
        const fb = fallbackLegalAction(game, owner, queue);
        diag('totalDecideMs', Number((performance.now() - tStart).toFixed(3)));
        return fb;
      }

      // 对外动作逐一做合法性镜像复核；通过首动作后才写入缓存并返回，保证缓存首动作与实际下发严格一致
      for (let idx = 0; idx < Math.min(3, externalActions.length); idx++) {
        const ext = externalActions[idx];
        const internal = toInternal(ext);
        if (internal && validateActionForQueue(board, game.config, game, queue, internal, owner)) {
          if (idx === 0) {
            storePlanCache(cacheKey, {
              round, stateSig, baseLen: queue.length,
              fullKeys: [...queueKeys, ...suffix.map(actionKeyOf)],
              externalActions,
            });
          }
          diag('nodes', searchStats.nodes);
          diag('simulations', searchStats.simulations);
          diag('completedFullDepth', searchStats.completedFullDepth ?? 0);
          diag('beliefMs', Number(beliefMs.toFixed(3)));
          diag('planMs', searchStats.totalPlanMs);
          diag('warmMs', searchStats.warmStartMs);
          diag('prePlanMs', Number(elapsedAfterStatic.toFixed(3)));
          if (searchStats.workBudgetStop) diag('workBudgetStops', searchStats.workBudgetStop);
          diag('totalDecideMs', Number((performance.now() - tStart).toFixed(3)));
          return ext;
        }
      }
      diag('fallbacks', 1);
      diag('nodes', searchStats.nodes);
      diag('simulations', searchStats.simulations);
      return fallbackLegalAction(game, owner, queue);
    } catch (err) {
      // 任何未预期异常都必须退化为合法动作，绝不抛给 runner 造成回合重试风暴或非法计划。
      diag('errors', 1);
      diag('errorFlag', 1);
      diag('fallbacks', 1);
      diag('totalDecideMs', Number((performance.now() - tStart).toFixed(3)));
      if (diagnostics) diagnostics.errorMessage = String(err?.message ?? err).slice(0, 200);
      return fallbackLegalAction(game, owner, queue);
    }
  },
};

function cloneExternal(a) {
  if (!a) return null;
  return { type: a.type, payload: { ...(a.payload ?? {}) } };
}

function toInternal(ext) {
  if (!ext || !ext.type) return null;
  const p = ext.payload ?? {};
  switch (ext.type) {
    case 'move': return { type: 'move', unitId: p.unitId, q: p.q, r: p.r };
    case 'attack': return { type: 'attack', attackerId: p.attackerId, q: p.q, r: p.r };
    case 'heal': return { type: 'heal', supportId: p.supportId, q: p.q, r: p.r };
    case 'deploy': return { type: 'deploy', unitType: p.unitType, fromId: p.fromId, q: p.q, r: p.r };
    case 'demolish': return { type: 'demolish', unitId: p.unitId, q: p.q, r: p.r };
    case 'wait': return { type: 'wait' };
    default: return null;
  }
}

function configWeights(config) {
  return config.balance?.adjudicationWeights ?? {};
}

function computeScoreScale(config, w) {
  // 引擎裁决总分尺度：典型分差 80–200 分，logistic 尺度取 ~115–140
  const wCp = w.controlPoint ?? 60;
  return Math.max(95, Math.min(170, 120 * (wCp / 60)));
}
