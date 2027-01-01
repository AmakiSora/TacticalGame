// algorithms/builtin/sonar.mjs
//
// 声呐算法（sonar）：迷雾+同时（fog 预设）的信念推演搜索算法。
//
// 在迷雾里靠「回波」定位：把残影（fog.lastSeen）、当前视野（fog.visibleCells）、公开补给与公开
// 开局布阵汇成一个敌方兵力信念（algorithms/lib/sonar/belief.mjs），据此采样多个一致的世界，
// 再交叉对手风格（attack / capture / defend，权重按观测在线学习）得到情景；在每个情景里用
// 引擎结算镜像逐步推演，对**整轮行动队列**做束搜索（algorithms/lib/sonar/search.mjs），
// 以「终局裁决分差投影 + 攻城潜力 − 暴露风险」为价值（evaluate.mjs），按风险调整（mean −
// λ·(mean − min)）选计划。每次 decide 返回计划里当前步的动作；同一轮内复用缓存计划。
//
// 只消费服务端投影后的玩家视角（skill/fog.md）；不读事件序号、对手队列、观战视角、随机数状态；
// 不拿对手裁决总分反推分项。每次 decide 的内部软预算 80ms（硬上限前必收尾），始终持有
// 一份合法的贪心兜底计划。记忆按 (gameId, owner) 隔离、有界；无记忆时按当前观察照常决策。

import { buildContext, setParams } from '../lib/sonar/context.mjs';
import { buildBelief } from '../lib/sonar/belief.mjs';
import { planRound } from '../lib/sonar/search.mjs';
import { memoryFor } from '../lib/sonar/memory.mjs';
import { observeRound, recordPredictions, updateOpponentModels } from '../lib/sonar/learn.mjs';
import { toAction, isLegal, createProjection, generateCandidates } from '../lib/sonar/policy.mjs';
import { buildWorld, snapshotPlanPositions } from '../lib/sonar/sim.mjs';
import { cellIndex } from '../lib/sonar/board.mjs';
import { normalizePending } from '../lib/sonar/policy.mjs';

const FALLBACK_AP = 5;

function actionKeyOf(action) {
  const p = action?.payload ?? {};
  return `${action?.type}:${p.unitId ?? p.attackerId ?? p.supportId ?? ''}:${p.unitType ?? ''}:${p.fromId ?? ''}:${p.q ?? ''},${p.r ?? ''}`;
}

function candFromPending(action) {
  const unitId = action.unitId ?? action.attackerId ?? action.supportId;
  return { type: action.type, unitId, q: action.q, r: action.r, unitType: action.unitType, originId: action.fromId, score: 0 };
}

// 竞技场 / 测试经同一模块实例覆盖参数（避免 import 路径不同拿到另一份模块状态）。
const algorithm = {
  name: 'sonar',
  setParams,
  description: '迷雾+同时：残影回波信念定位、多情景对手推演、整轮联合计划束搜索与裁决投影风险控制',

  async decide(game, utils, ctx) {
    const owner = ctx?.owner;
    if (!owner || game?.config?.mode !== 'fog') return null;
    if (game.phase !== 'active') return null;
    if (game.players?.[owner]?.status !== 'active') return null;
    const plan = game.plan;
    if (!plan || (plan.committed ?? []).includes(owner)) return null;
    const queue = plan.myQueue ?? plan.queues?.[owner] ?? [];
    const ap = game.config?.balance?.actionsPerTurn ?? FALLBACK_AP;
    if (queue.length >= ap) return null;
    if (!Array.isArray(game.cells) || game.cells.length === 0) return null;

    const round = Number.isFinite(game.turn?.roundNumber) ? game.turn.roundNumber : (game.turn?.turnNumber ?? 1);
    const memory = memoryFor(game.id, owner);

    // ---- 同一轮内的计划缓存：视角在轮内不变（只有自己的队列会增长），前缀一致就直接取下一步
    const cached = memory.plan;
    if (cached && cached.round === round && cached.actions.length > queue.length
      && queue.every((action, index) => actionKeyOf(normalizePending(action)) === cached.actions[index])) {
      const next = cached.plan[queue.length];
      if (!next) return null;
      const action = toAction(next);
      if (strictLegal(game, owner, queue, action)) {
        if (ctx?.diagnostics && typeof ctx.diagnostics === 'object') {
          ctx.diagnostics.cacheHit = 1;
          ctx.diagnostics.cacheMiss = 0;
        }
        return action;
      }
    }
    if (ctx?.diagnostics && typeof ctx.diagnostics === 'object') {
      ctx.diagnostics.cacheHit = 0;
      ctx.diagnostics.cacheMiss = 1;
    }

    const context = buildContext(game, owner, memory);
    // ---- 新一轮：先用上一轮快照做对手风格更新（在线学习），再建信念
    if (memory.round !== null && memory.round === round - 1) {
      const observation = observeRound(context, game, memory);
      updateOpponentModels(context, game, memory, observation);
      memory.history?.push({ round, observation });
      if (memory.history?.length > 64) memory.history.shift();
    }
    const belief = buildBelief(context, context.game);
    context.belief = belief;

    const result = planRound(context, belief, { game: context.game, queue: queue.map(candFromPending) });
    if (ctx?.diagnostics && typeof ctx.diagnostics === 'object') {
      ctx.diagnostics.truncated = result.stats.truncated === true;
      ctx.diagnostics.nodes = result.stats.nodes;
      ctx.diagnostics.sims = result.stats.sims;
      ctx.diagnostics.scenarios = result.scenarios;
      ctx.diagnostics.source = result.source;
      // 自报内部耗时（从 decide 入口到搜索结束）：评估方据此区分算法耗时与 GC / 调度停顿放大的墙钟。
      ctx.diagnostics.internalMs = performance.now() - context.startedAt;
    }
    if (result.behaviors) {
      recordPredictions(context, memory, result.scenarioStyles.map((styles, index) => ({ styles, weight: result.scenarioWeights[index] })), result.behaviors);
    }

    // ---- 记忆快照（本轮首次调用时写入；同一轮后续调用幂等）
    writeSnapshot(memory, context, belief, result, round);

    const next = result.plan[queue.length];
    if (!next) return null;
    const action = toAction(next);
    if (strictLegal(game, owner, queue, action)) return action;
    // 计划里的动作在真实视角下不合法（不应发生）→ 用贪心在真实视角上重选，再过一次严格复核；
    // 复核仍不过就返回 null 提交计划——任何路径都不能把非法动作送出去。
    const fallback = fallbackAction(context, belief, queue);
    if (fallback && strictLegal(game, owner, queue, fallback)) return fallback;
    if (typeof process !== 'undefined' && process.env?.SONAR_DEBUG === '1') {
      const su = (game.units ?? []).find(u => u.id === (action.payload?.supportId ?? action.payload?.attackerId ?? action.payload?.unitId));
      console.warn(`[sonar] rejected plan action ${action.type} ${JSON.stringify(action.payload)} at R${round}; fallback=${fallback ? fallback.type : 'none'}; unit=${su ? `${su.type}@${su.q},${su.r}` : 'none'}; queue=${JSON.stringify(queue.map(a => `${a.type}:${(a.unitId ?? a.attackerId ?? a.supportId ?? '').slice(0, 6)}@${a.q},${a.r}`))}; source=${result.source} planLen=${result.plan.length}`);
    }
    return null;
  },
};

export default algorithm;

/** 对真实玩家视角做一次严格的计划期合法性复核（镜像 planning.ts，独立于搜索内部状态）。 */
function strictLegal(game, owner, queue, action) {
  if (!action || typeof action.type !== 'string') return false;
  if (queue.length >= (game.config?.balance?.actionsPerTurn ?? FALLBACK_AP)) return false;
  const p = action.payload ?? {};
  const mine = (game.units ?? []).filter(u => u.alive !== false && u.owner === owner);
  const terrainAt = (q, r) => {
    const override = (game.map?.terrainCells ?? []).find(c => c.q === q && c.r === r);
    if (override) return override.terrain;
    return (game.cells ?? []).find(c => c.q === q && c.r === r)?.terrain ?? 'blocker';
  };
  const inBounds = (q, r) => Number.isFinite(q) && Number.isFinite(r) && (game.cells ?? []).some(c => c.q === q && c.r === r);
  const dist = (a, b) => Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(-a.q - a.r + b.q + b.r));
  // 队列前缀投影
  const positions = new Map(mine.map(u => [u.id, { q: u.q, r: u.r }]));
  const attacked = new Map();
  const healed = new Set();
  let spend = 0;
  const specOf = type => game.config?.units?.[type] ?? {};
  const discountOf = fromId => {
    const point = (game.controlPoints ?? []).find(c => c.id === fromId && c.owner === owner);
    return point ? (game.config?.balance?.controlPointTypes?.[point.kind]?.deployDiscount ?? 0) : 0;
  };
  for (const a of queue) {
    const uid = a.unitId ?? a.attackerId ?? a.supportId;
    if (a.type === 'move' && uid) positions.set(uid, { q: a.q, r: a.r });
    else if (a.type === 'attack' && a.attackerId) attacked.set(a.attackerId, (attacked.get(a.attackerId) ?? 0) + 1);
    else if (a.type === 'heal' && a.supportId) healed.add(a.supportId);
    else if (a.type === 'deploy' && a.unitType) spend += Math.max(0, (specOf(a.unitType).cost ?? 0) - Math.min(specOf(a.unitType).cost ?? 0, discountOf(a.fromId)));
  }
  const projectedTerrain = (q, r) => {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const a = queue[i];
      if (a.type === 'demolish' && a.q === q && a.r === r) return 'plain';
    }
    return terrainAt(q, r);
  };
  const reachableFrom = (from, range) => {
    const visited = new Set([`${from.q},${from.r}`]);
    const queue2 = [{ q: from.q, r: from.r, d: 0 }];
    const out = [];
    for (let i = 0; i < queue2.length; i += 1) {
      const cur = queue2[i];
      if (cur.d >= range) continue;
      for (const [dq, dr] of [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]]) {
        const nq = cur.q + dq;
        const nr = cur.r + dr;
        const key = `${nq},${nr}`;
        if (visited.has(key)) continue;
        visited.add(key);
        if (!inBounds(nq, nr) || projectedTerrain(nq, nr) !== 'plain') continue;
        out.push(key);
        queue2.push({ q: nq, r: nr, d: cur.d + 1 });
      }
    }
    return out;
  };
  const aim = (from, type, kind, q, r, range) => {
    if (!inBounds(q, r)) return false;
    const d = dist(from, { q, r });
    if (d > range) return false;
    const shape = specOf(type)[kind];
    if (!shape || shape.type === 'single') return kind === 'healShape' || d > 0;
    if (shape.type === 'arc') return d === 1;
    const length = Math.min(shape.length ?? 2, range);
    const dq = q - from.q;
    const dr = r - from.r;
    for (const [sq, sr] of [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]]) {
      const k = sq !== 0 ? dq / sq : dr / sr;
      if (Number.isInteger(k) && k >= 1 && k <= length && sq * k === dq && sr * k === dr) return true;
    }
    return false;
  };
  switch (action.type) {
    case 'attack': {
      const unit = mine.find(u => u.id === p.attackerId);
      if (!unit || !(unit.attackRange > 0)) return false;
      if ((attacked.get(unit.id) ?? 0) >= (game.config?.balance?.attacksPerUnit ?? 1)) return false;
      return aim(positions.get(unit.id) ?? unit, unit.type, 'attackShape', p.q, p.r, unit.attackRange);
    }
    case 'heal': {
      const unit = mine.find(u => u.id === p.supportId);
      if (!unit || unit.type !== 'support' || healed.has(unit.id)) return false;
      const range = specOf(unit.type).healRange ?? unit.attackRange;
      return aim(positions.get(unit.id) ?? unit, unit.type, 'healShape', p.q, p.r, range);
    }
    case 'move': {
      const unit = mine.find(u => u.id === p.unitId);
      if (!unit || !inBounds(p.q, p.r) || projectedTerrain(p.q, p.r) !== 'plain') return false;
      const from = positions.get(unit.id) ?? unit;
      if (from.q === p.q && from.r === p.r) return false;
      return reachableFrom(from, unit.moveRange).includes(`${p.q},${p.r}`);
    }
    case 'deploy': {
      const spec = specOf(p.unitType);
      if (!spec || spec.cost === undefined) return false;
      const hq = game.headquarters?.[owner];
      let origin = null;
      if (hq && hq.id === p.fromId && hq.alive !== false && game.config?.balance?.deployFromHq !== false) origin = hq;
      const point = (game.controlPoints ?? []).find(c => c.id === p.fromId && c.owner === owner);
      if (!origin && point && game.config?.balance?.controlPointTypes?.[point.kind]?.canDeploy !== false) origin = point;
      if (!origin || !inBounds(p.q, p.r) || dist(origin, p) !== 1 || projectedTerrain(p.q, p.r) !== 'plain') return false;
      const cost = Math.max(0, spec.cost - Math.min(spec.cost, discountOf(p.fromId)));
      return cost <= (game.resources?.[owner]?.supplies ?? 0) - spend;
    }
    case 'demolish': {
      const unit = mine.find(u => u.id === p.unitId);
      if (!unit || unit.type !== 'heavy' || !inBounds(p.q, p.r)) return false;
      const from = positions.get(unit.id) ?? unit;
      return dist(from, p) <= 1 && projectedTerrain(p.q, p.r) === 'blocker';
    }
    case 'wait':
      return true;
    default:
      return false;
  }
}

/** 真实视角上的贪心兜底（只会在计划动作意外不合法时用到）。 */
function fallbackAction(context, belief, queue) {
  const world = buildWorld(context, context.game, context.players, []);
  snapshotPlanPositions(world);
  const proj = createProjection(world, 0);
  for (const a of queue) {
    const c = candFromPending(a);
    const spec = context.cfg.specs[c.unitType];
    if (c.type === 'move') proj.pos.set(c.unitId, cellIndex(c.q, c.r));
    else if (c.type === 'attack') proj.attacked.set(c.unitId, (proj.attacked.get(c.unitId) ?? 0) + 1);
    else if (c.type === 'heal') proj.healed.add(c.unitId);
    else if (c.type === 'deploy' && spec) proj.spend += spec.cost;
    proj.length += 1;
  }
  const cands = generateCandidates(context, world, 0, { attack: 0.4, capture: 0.4, defend: 0.2 }, proj, {});
  const pick = cands.find(c => c.type !== 'wait' && isLegal(context, world, proj, c));
  return pick ? toAction(pick) : null;
}

function writeSnapshot(memory, context, belief, result, round) {
  const game = context.game;
  memory.plan = {
    round,
    actions: result.plan.map(toAction).map(actionKeyOf),
    plan: result.plan,
  };
  memory.tracks = new Map(belief.tracks.map(t => [t.key, { ...t, particles: null }]));
  memory.ghosts = belief.ghosts.map(g => ({ ...g, particles: null }));
  memory.supplies = Object.fromEntries(Object.entries(game.resources ?? {}).map(([id, r]) => [id, r?.supplies ?? 0]));
  memory.cpOwners = Object.fromEntries((game.controlPoints ?? []).map(p => [p.id, p.owner ?? null]));
  memory.myUnits = new Map((game.units ?? []).filter(u => u?.owner === context.owner && u.alive !== false).map(u => [u.id, { hp: u.hp, q: u.q, r: u.r, type: u.type }]));
  memory.myHqHp = game.headquarters?.[context.owner]?.hp ?? null;
  memory.hold = Object.fromEntries(context.players.map((id, index) => [id, context.hold[index]]));
  memory.holdRounds = Object.fromEntries(context.players.map((id, index) => [id, context.holdRounds[index]]));
  memory.round = round;
  memory.lastStats = result.stats;
}
