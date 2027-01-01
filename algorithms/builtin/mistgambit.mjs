// algorithms/builtin/mistgambit.mjs
//
// 雾弈算法（Mistgambit）——迷雾+同时（fog 预设）的信念条件整轮联合规划算法。
//
// 名称含义：把迷雾中不确定的敌军位置/意图当作经线，把己方整轮行动队列当作纬线，
// 在「信念—多情景—同步推演」的织机上把两者织成一份风险可控的完整计划。
//
// 信息边界（skill/fog.md）：只读玩家视角投影——game.units（己方 + 视野内敌军）、
// game.fog.visibleCells / fog.lastSeen、公开总部/据点/资源/地形/配置、plan.myQueue。
// 不读观战/全量状态、隐藏单位、对手队列、随机数内部状态，也不用事件序号差等旁路。
//
// 架构：
//   1. mistgambit/core：精确 LOS/视野、形状瞄准、地形 BFS、座位局部坐标系；
//   2. mistgambit/sim：逐条镜像 simultaneousResolve 的分步同步结算器；
//   3. mistgambit/belief：轨迹/残影记忆、敌方部署支出推断、策略画像权重、隐藏单位情景采样；
//   4. mistgambit/opponent：六种策略画像的对手整轮计划生成；
//   5. mistgambit/planner：队列前缀投影、候选生成、整轮束搜索、启发式战略评估、多情景模拟、
//      风险调整聚合与单动作合法性防护；
//   6. 本文件：入口守卫、按 (gameId, owner) 隔离的短期记忆、计划缓存与拒绝重问防护、
//      80ms 软预算/100ms 硬上限时间控制、性能计数。
//
// 注册名：mistgambit（展示名「雾弈算法」），仅支持 fog，支持 2/3/6 人。

import { geometryFor, makeRng, hashString } from '../lib/mistgambit/core.mjs';
import { ensureMemory, buildBelief } from '../lib/mistgambit/belief.mjs';
import {
  buildPlanningContext, normalizeQueueAction, actionKey, choosePlan,
  validateActionPlanning, createProjection, generateOwnCandidates,
} from '../lib/mistgambit/planner.mjs';

const clock = () => performance.now();

const MEMORY_LIMIT = 64;
const memoryStore = new Map();

function envNumber(name, fallback) {
  if (typeof process === 'undefined' || !process.env) return fallback;
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

const TUNING = {
  budgetMs: envNumber('MISTGAMBIT_BUDGET_MS', 72),
  beamFraction: envNumber('MISTGAMBIT_BEAM_FRACTION', 0.42),
  beamWidth: envNumber('MISTGAMBIT_BEAM', 0),
  branchLimit: envNumber('MISTGAMBIT_BRANCH', 0),
  movesPerUnit: envNumber('MISTGAMBIT_MOVES', 0),
  maxFinalists: envNumber('MISTGAMBIT_FINALISTS', 0),
};

const perf = {
  decisions: 0,
  cacheHits: 0,
  cacheMisses: 0,
  timeouts: 0,
  nodes: 0,
  expansions: 0,
  simulations: 0,
  scenarios: 0,
  totalMs: 0,
  maxMs: 0,
  lastMs: 0,
  lastSource: null,
  lastPlanLength: 0,
};

export function resetPerf() {
  for (const key of Object.keys(perf)) {
    perf[key] = (key === 'maxMs' || key === 'totalMs' || key === 'lastMs' || key === 'decisions'
      || key === 'cacheHits' || key === 'cacheMisses' || key === 'timeouts' || key === 'nodes'
      || key === 'expansions' || key === 'simulations' || key === 'scenarios'
      || key === 'lastPlanLength') ? 0 : null;
  }
}

export function clearMemory() {
  memoryStore.clear();
}

function memoryFor(game, owner) {
  const gameId = game?.id ?? `anon:${game?.mapId ?? 'map'}`;
  const key = `${gameId}|${owner}`;
  let memory = memoryStore.get(key);
  if (memory) {
    memoryStore.delete(key);
    memoryStore.set(key, memory);
    return memory;
  }
  if (memoryStore.size >= MEMORY_LIMIT) {
    const oldest = memoryStore.keys().next().value;
    if (oldest !== undefined) memoryStore.delete(oldest);
  }
  memory = {};
  ensureMemory(memory);
  memoryStore.set(key, memory);
  return memory;
}

function computeSeed(ctx, game, owner, round) {
  const decisionSeed = ctx?.decisionSeed;
  const base = [decisionSeed ?? '', game?.id ?? 'anon', game?.mapId ?? '', owner ?? '', round ?? 0].join('|');
  return hashString(base);
}

function queueKeys(queueNorm) {
  return queueNorm.map(actionKey);
}

function recordedPlannedMoves(memory, queueNorm, remainingActions, geometry) {
  // 记录本轮计划最终要把每个己方单位移动到哪一格，用于下一轮识别失败格。
  const moves = new Map();
  for (const action of [...queueNorm, ...remainingActions]) {
    if (action.type === 'move') {
      const idx = geometry.idxOf({ q: action.payload.q, r: action.payload.r });
      if (idx >= 0) moves.set(action.payload.unitId, { idx });
    }
  }
  if (moves.size > 0) {
    for (const [unitId, info] of moves) memory.plannedMoves.set(unitId, info);
  }
}

function emergencyAction(C, belief, memory, queueNorm, geometry) {
  // 兜底：候选生成取最高分且结构合法的未禁用动作；失败返回 wait（合法且恒可用）。
  const proj = createProjection(C, belief, queueNorm);
  const bannedKeys = memory.bannedActions ?? new Set();
  let cands = [];
  try {
    cands = generateOwnCandidates(C, belief, proj, {
      movesPerUnit: 2, deployLimit: 2, remainingAfter: 0,
    });
  } catch {
    cands = [];
  }
  for (const cand of cands) {
    const key = actionKey(cand.action);
    if (bannedKeys.has(key)) continue;
    if (validateActionPlanning(C.view, C.owner, geometry, queueNorm, cand.action).ok) {
      return cand.action;
    }
  }
  const wait = { type: 'wait', payload: {} };
  if (!bannedKeys.has('wait') && validateActionPlanning(C.view, C.owner, geometry, queueNorm, wait).ok) {
    return wait;
  }
  return null;
}

export default {
  name: 'mistgambit',
  description: '迷雾+同时：信念条件整轮联合规划、多情景同步推演、对手画像与风险调整',

  async decide(game, _utils, ctx) {
    const started = clock();
    const owner = ctx?.owner;
    if (!owner || game?.config?.mode !== 'fog') return null;
    if (game.phase !== 'active') return null;
    if (game.players?.[owner]?.status !== 'active') return null;
    const plan = game.plan;
    if (!plan || (plan.committed ?? []).includes(owner)) return null;
    const actionLimit = game.config?.balance?.actionsPerTurn ?? 5;
    const rawQueue = plan.queues?.[owner] ?? plan.myQueue ?? [];
    if (rawQueue.length >= actionLimit) return null;
    if (!Array.isArray(game.cells) || game.cells.length === 0) return null;

    perf.decisions++;
    const geometry = geometryFor(game);
    const memory = memoryFor(game, owner);
    ensureMemory(memory);
    const queueNorm = [];
    for (const raw of rawQueue) {
      const normalized = normalizeQueueAction(raw);
      if (normalized) queueNorm.push(normalized);
    }
    if (queueNorm.length !== rawQueue.length) return null;
    const signature = `${game.turn?.roundNumber ?? 1}|${queueNorm.length}|${queueKeys(queueNorm).join('&')}`;
    if (memory.lastContextSig === signature && memory.lastReturnedKey) {
      // 同一状态再次被问：上次返回的动作被服务器拒绝（或未入队），禁掉后重选。
      memory.bannedActions.add(memory.lastReturnedKey);
      memory.planCache = null;
    }
    memory.lastContextSig = signature;

    let chosen = null;
    let source = null;
    const queueKeyList = queueKeys(queueNorm);

    // 1) 计划缓存命中：同一轮内前缀一致直接吐下一条。
    const cache = memory.planCache;
    if (cache && cache.round === (game.turn?.roundNumber ?? 1)
      && cache.prefixKeys.length === queueKeyList.length
      && cache.prefixKeys.every((key, index) => key === queueKeyList[index])
      && Array.isArray(cache.remaining) && cache.remaining.length > 0) {
      const candidate = cache.remaining[0];
      const key = actionKey(candidate);
      if (candidate && !memory.bannedActions.has(key)
        && validateActionPlanning(game, owner, geometry, queueNorm, candidate).ok) {
        chosen = candidate;
        source = 'cache';
        perf.cacheHits++;
      } else {
        memory.planCache = null;
      }
    }

    // 2) 未命中：构建信念与上下文，跑束搜索 + 多情景推演。
    if (!chosen) {
      perf.cacheMisses++;
      const belief = buildBelief(game, owner, geometry, memory);
      const C = buildPlanningContext(game, owner, belief, geometry);
      const elapsedBeforePlan = clock() - started;
      const budgetLeft = Math.max(8, TUNING.budgetMs - elapsedBeforePlan - 3);
      const rng = makeRng(computeSeed(ctx, game, owner, belief.round));
      const planPerf = { nodes: 0, expansions: 0, simulations: 0, timeouts: 0, scenarios: 0 };
      const options = {
        budgetMs: budgetLeft,
        beamFraction: TUNING.beamFraction,
        rng,
        perf: planPerf,
      };
      if (TUNING.beamWidth > 0) options.beamWidth = Math.trunc(TUNING.beamWidth);
      if (TUNING.branchLimit > 0) options.branchLimit = Math.trunc(TUNING.branchLimit);
      if (TUNING.movesPerUnit > 0) options.movesPerUnit = Math.trunc(TUNING.movesPerUnit);
      if (TUNING.maxFinalists > 0) options.maxFinalists = Math.trunc(TUNING.maxFinalists);
      let result = null;
      try {
        result = choosePlan(C, belief, memory, queueNorm, options);
      } catch (error) {
        result = null;
      }
      if (result && result.remaining.length > 0
        && result.remaining.every(action => action.type === 'wait')) {
        result = { ...result, remaining: [] };
      }
      perf.nodes += planPerf.nodes;
      perf.expansions += planPerf.expansions;
      perf.simulations += planPerf.simulations;
      perf.timeouts += planPerf.timeouts;
      perf.scenarios += planPerf.scenarios;
      if (result && result.remaining.length > 0) {
        // 过滤被禁动作（被禁动作不改变计划结构的前提：只禁第一步；若后续步骤依赖它则由兜底重选）
        let nextRemaining = result.remaining;
        if (memory.bannedActions.size > 0) {
          if (memory.bannedActions.has(actionKey(nextRemaining[0]))) {
            const alt = emergencyAction(C, belief, memory, queueNorm, geometry);
            nextRemaining = alt ? [alt] : [];
            source = 'fallback-banned';
          }
        }
        if (nextRemaining.length > 0) {
          const first = nextRemaining[0];
          if (!memory.bannedActions.has(actionKey(first))
            && validateActionPlanning(game, owner, geometry, queueNorm, first).ok) {
            chosen = first;
            source = source ?? result.source;
            memory.planCache = {
              round: belief.round,
              prefixKeys: queueKeyList,
              fullPlan: result.plan,
              remaining: nextRemaining,
            };
            recordedPlannedMoves(memory, queueNorm, result.remaining, geometry);
          } else {
            const alt = emergencyAction(C, belief, memory, queueNorm, geometry);
            if (alt) {
              chosen = alt;
              source = 'fallback-illegal';
              memory.planCache = null;
            }
          }
        } else if (!chosen) {
          source = 'empty';
        }
      } else if (!chosen) {
        source = 'empty';
      }
    }

    if (chosen) {
      // 推进计划缓存到“这一步已入队”的下一前缀
      if (memory.planCache && memory.planCache.remaining.length > 0
        && actionKey(memory.planCache.remaining[0]) === actionKey(chosen)) {
        const prefix = [...queueKeyList, actionKey(chosen)];
        memory.planCache = {
          round: memory.planCache.round,
          prefixKeys: prefix,
          fullPlan: memory.planCache.fullPlan,
          remaining: memory.planCache.remaining.slice(1),
        };
      } else if (!memory.planCache) {
        // emergency/兜底动作：不缓存后续，下一步重新规划
      }
      memory.lastReturnedKey = actionKey(chosen);
    } else {
      memory.lastReturnedKey = null;
    }

    const elapsed = clock() - started;
    perf.lastMs = elapsed;
    perf.totalMs += elapsed;
    if (elapsed > perf.maxMs) perf.maxMs = elapsed;
    perf.lastSource = source;
    perf.lastPlanLength = memory.planCache?.remaining?.length ?? 0;
    return chosen;
  },
};

export const __internals = {
  perf,
  resetPerf,
  clearMemory,
  memoryFor,
  TUNING,
  // 供测试直接检查的只读内部：不用于运行链路
  __setBudgetForTest(ms) { TUNING.budgetMs = ms; },
  __restoreConfig() {
    TUNING.budgetMs = envNumber('MISTGAMBIT_BUDGET_MS', 72);
    TUNING.beamFraction = envNumber('MISTGAMBIT_BEAM_FRACTION', 0.42);
    TUNING.beamWidth = envNumber('MISTGAMBIT_BEAM', 0);
    TUNING.branchLimit = envNumber('MISTGAMBIT_BRANCH', 0);
    TUNING.movesPerUnit = envNumber('MISTGAMBIT_MOVES', 0);
    TUNING.maxFinalists = envNumber('MISTGAMBIT_FINALISTS', 0);
  },
};
