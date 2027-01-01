// algorithms/lib/sonar/search.mjs
//
// 整轮联合规划：情景束搜索（scenario beam search over the round's action queue）。
//
// 一次 decide 规划整轮队列（前缀 = 已入队动作，后缀 = 待排动作），而不是逐动作贪心：
// - 情景：把信念里的隐藏敌军按几种一致的世界采样（众数 / 进攻位 / 防守位），再与对手风格
//   （attack / capture / defend，权重来自对手模型的在线学习）交叉，得到 S 个情景；
// - 每个束节点在每个情景下各持有一份世界；每步先用该情景的对手风格预测对手该步的行动
//   （同时回合：对手看不到我这一步，所以预测只依赖节点状态），再把我方候选与对手行动
//   一起送进结算镜像 simStep；
// - 候选先按启发式预打分取短名单（减少精评成本），精评 = 该步之后各情景世界的裁决投影评估
//   的风险调整值（mean − λ·(mean − min)，λ 随领先/落后自适应）；
// - 每步都允许「到此为止」（提前提交）：轮末结算后评估，与跑满行动点的方案同台比较；
// - 时间预算：每个节点展开后检查墙钟，接近截止就停止扩展，返回已找到的最佳完整计划；
//   搜索前先构造一份贪心计划兜底，保证任何时候都有合法可返回的动作。
//
// 确定性：不用全局随机源；结算掷骰用按（步, 攻击者序号, 目标序号）哈希的无状态源，
// 同一次攻击在任何候选路径下拿到同一个骰子，候选之间不引入随机噪声；排序 tie-break 全部
// 走座位坐标键与规范编号。

import { CELLS, cellIndex, cellDist, qOf, rOf } from './board.mjs';
import { buildWorld, cloneWorld, byIdOf, snapshotPlanPositions, simStep, simRoundEnd } from './sim.mjs';
import { evaluateWorld, WIN } from './evaluate.mjs';
import { POLICY_NAMES, WEIGHT_FLOOR, opponentModel } from './memory.mjs';
import { behaviorOf } from './learn.mjs';
import {
  createProjection, cloneProjection, applyToProjection, isLegal, generateCandidates,
  toAction, sortCandidates, cpCaptureValue,
} from './policy.mjs';

const SEARCH_WIN = 2000;

/** 无状态确定性骰子：同一 (step, attacker, target, nth) 在任何路径下同值。 */
function roll(step, a, b, nth) {
  let h = (step * 0x9e3779b1) ^ (a * 0x85ebca6b) ^ (b * 0xc2b2ae35) ^ (nth * 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function makeStepRng(step) {
  let counter = 0;
  return key => {
    if (key !== undefined) return roll(step, (key >>> 12) & 0xfff, key & 0xfff, 0);
    counter += 1;
    return roll(step, counter, 0, 0);
  };
}

/** 把信念里的隐藏敌军按某种采样放进世界：mode = modal | aggressive | defensive。 */
export function sampleExtras(ctx, belief, mode, game) {
  const extras = [];
  const myHq = ctx.fields.myHq ? indexOfMin(ctx.fields.myHq) : -1;
  const push = (track, particles) => {
    if (!particles || particles.length === 0 || track.dead || track.age === 0) return;
    let pick = particles[0];
    if (mode !== 'modal') {
      let bestScore = -Infinity;
      for (const p of particles) {
        const target = mode === 'aggressive' ? myHq : cellIndex(game.headquarters?.[track.ownerId]?.q ?? 0, game.headquarters?.[track.ownerId]?.r ?? 0);
        const score = -cellDist(p.i, target) + p.w * 3;
        if (score > bestScore) { bestScore = score; pick = p; }
      }
    }
    extras.push({ owner: ctx.playerIdx.get(track.ownerId), type: track.type, q: qOf(pick.i), r: rOf(pick.i), hp: track.hp, id: `ghost:${track.key}` });
  };
  for (const track of belief.tracks) push(track, track.particles);
  for (const g of belief.ghosts) push(g, g.particles);
  // 同格冲突：两个采样落到同一格时后者挪到其次优粒子（引擎不允许叠格）。
  const used = new Set();
  const occupied = new Set();
  for (const u of game.units ?? []) if (u.alive !== false) occupied.add(cellIndex(u.q, u.r));
  const result = [];
  for (const e of extras) {
    const cell = cellIndex(e.q, e.r);
    if (used.has(cell) || occupied.has(cell)) continue;
    used.add(cell);
    result.push(e);
  }
  return result;
}

function indexOfMin(field) {
  let best = -1;
  // 只需要一个「我总部」的格：距离 0 的格。
  for (let i = 0; i < CELLS; i += 1) if (field[i] === 0) return i;
  return best;
}

/** 对手风格权重 → 排序后的策略档案（含权重）。 */
function policyProfiles(ctx, memory) {
  const perEnemy = ctx.enemies.map(id => {
    const w = opponentModel(memory, id).weights;
    return POLICY_NAMES.map(name => ({ name, weight: Math.max(WEIGHT_FLOOR, w[name]) }))
      .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  });
  // 笛卡尔积按权重乘积排序（最多 2 个对手 → 9 个档案）。
  let profiles = [{ styles: [], weight: 1 }];
  for (const list of perEnemy) {
    const next = [];
    for (const profile of profiles) {
      for (const entry of list) next.push({ styles: [...profile.styles, entry.name], weight: profile.weight * entry.weight });
    }
    profiles = next;
  }
  profiles.sort((a, b) => b.weight - a.weight);
  const total = profiles.reduce((s, p) => s + p.weight, 0);
  for (const profile of profiles) profile.weight /= total;
  return profiles;
}

function styleOf(name) {
  return { attack: name === 'attack' ? 1 : 0.15, capture: name === 'capture' ? 1 : 0.25, defend: name === 'defend' ? 1 : 0.15 };
}

/** 把引擎队列里的动作转成候选格式（前缀重放用）。 */
function candFromPending(action) {
  const unitId = action.unitId ?? action.attackerId ?? action.supportId;
  return { type: action.type, unitId, q: action.q, r: action.r, unitType: action.unitType, originId: action.fromId, score: 0 };
}

/** 规范计划键：用于同分计划的确定性选择（旋转等变）。 */
function planKey(ctx, plan) {
  return plan.map(c => {
    const cell = c.q !== undefined ? ctx.frameKey(cellIndex(c.q, c.r)) : { dot: 0, cross: 0 };
    return `${c.type}:${c.unitType ?? ''}:${ctx.unitOrder.get(c.unitId) ?? -1}:${cell.dot},${cell.cross}:${c.originId ? (ctx.fields.cp.length && ctx.game.controlPoints.findIndex(p => p.id === c.originId)) : ''}`;
  }).join('|');
}

/**
 * 规划整轮。返回 { plan, value, fallback, stats }，plan 是候选数组（含前缀）。
 */
export function planRound(ctx, belief, options = {}) {
  const { cfg, params, memory } = ctx;
  const game = options.game ?? ctx.game;
  const queue = options.queue ?? [];
  const started = performance.now();
  const budgetMs = options.budgetMs ?? params.budgetMs;
  const stats = { nodes: 0, sims: 0, evaluations: 0, truncated: false, steps: 0, scenarios: 0, timing: { opponent: 0, candidates: 0, sims: 0, finalize: 0, root: 0, greedy: 0 } };
  const tick = () => performance.now();
  const debug = typeof process !== 'undefined' && process.env?.SONAR_DEBUG === '1';

  // ---- 基础世界与情景
  const baseExtras = { modal: null, aggressive: null };
  const scenarios = [];
  if (ctx.revealed) {
    scenarios.push({ mode: 'modal', styles: [], weight: 1 });
  } else {
    const profiles = policyProfiles(ctx, memory);
    const worldPrior = { modal: 0.7, aggressive: 0.3 };
    for (const profile of profiles.slice(0, ctx.enemies.length > 1 ? 3 : 3)) {
      scenarios.push({ mode: 'modal', styles: profile.styles, weight: worldPrior.modal * profile.weight });
    }
    scenarios.push({ mode: 'aggressive', styles: profiles[0].styles, weight: worldPrior.aggressive * profiles[0].weight });
  }
  const total = scenarios.reduce((s, sc) => s + sc.weight, 0);
  for (const sc of scenarios) sc.weight /= total;
  stats.scenarios = scenarios.length;

  const buildScenarioWorld = mode => {
    const extras = ctx.revealed ? [] : sampleExtras(ctx, belief, mode, game);
    const w = buildWorld(ctx, game, ctx.players, extras);
    snapshotPlanPositions(w);
    return w;
  };
  const worlds = new Map();
  for (const sc of scenarios) {
    if (!worlds.has(sc.mode)) worlds.set(sc.mode, buildScenarioWorld(sc.mode));
  }
  for (const mode of worlds.keys()) baseExtras[mode] = true;
  // 敌方单位的规范编号（按内部玩家号、兵种、初始位置），用于骰子键与 tie-break。
  const unitOrderAll = new Map(ctx.unitOrder);
  {
    const all = [];
    for (const w of worlds.values()) {
      for (const u of w.units) if (u.owner !== 0 && !unitOrderAll.has(u.id)) all.push(u);
    }
    all.sort((a, b) => a.owner - b.owner || a.ti - b.ti || ctx.compareCells(cellIndex(a.q, a.r), cellIndex(b.q, b.r)));
    for (const u of all) if (!unitOrderAll.has(u.id)) unitOrderAll.set(u.id, unitOrderAll.size);
  }
  ctx.unitOrderAll = unitOrderAll;
  ctx.ordOf = id => { const o = unitOrderAll.get(id); return o === undefined ? 0 : o; };
  const ordOf = (w, id) => {
    const o = unitOrderAll.get(id);
    if (o !== undefined) return o;
    const n = unitOrderAll.size;
    unitOrderAll.set(id, n);
    return n;
  };

  // ---- 我的姿态（领先/落后 → 风险厌恶与风格）
  const lead = estimateLead(ctx, game);
  const myStyle = options.style ?? postureStyle(ctx, game, lead);
  const riskLambda = Math.max(0.05, Math.min(0.7, params.riskLambda + clamp(lead / 400, -0.15, 0.25)));

  // ---- 盲射候选格 / 视野覆盖（己方专用选项）
  const blindCells = [];
  if (!ctx.revealed) {
    const seen = new Set();
    for (const u of game.units ?? []) if (u.owner !== ctx.owner && u.alive !== false) seen.add(cellIndex(u.q, u.r));
    const candidates = [];
    for (const i of ctx.board.cells) {
      if (seen.has(i) || !(belief.presenceValue[i] > 0)) continue;
      candidates.push({ i, v: belief.presenceValue[i] });
    }
    candidates.sort((a, b) => b.v - a.v || ctx.compareCells(a.i, b.i));
    for (const c of candidates.slice(0, 10)) blindCells.push(c);
  }
  const coverage = makeCoverage(ctx, game);
  // 真实玩家视角里当前可见的敌军 / 敌方总部格：除此之外的可见空格在本轮开局是明知的空地，
  // 即使情景模拟把隐藏敌军预测移动进去也不应作为攻击候选（否则时间截断改变搜索路径时
  // 会偶发把「空刀」选进计划）。不可见格仍可按信念质量盲射。
  const realTargetCells = new Set();
  for (const u of ctx.game?.units ?? []) {
    if (u && u.alive !== false && u.owner !== ctx.owner) realTargetCells.add(cellIndex(u.q, u.r));
  }
  for (const hq of Object.values(ctx.game?.headquarters ?? {})) {
    if (hq && hq.alive !== false && hq.owner !== ctx.owner) realTargetCells.add(cellIndex(hq.q, hq.r));
  }
  const candOptions = { blindCells, presenceValue: belief.presenceValue, coverage, realTargetCells };

  // ---- 贪心兜底计划（含前缀）
  const prefix = queue.map(candFromPending);
  const fallback = greedyPlan(ctx, scenarios, worlds, prefix, myStyle, candOptions, stats);
  let best = { plan: fallback.plan, value: fallback.value, source: 'greedy' };

  // ---- 束搜索
  const order = ctx.players.map((_, i) => i);
  const k0 = prefix.length;
  const ap = cfg.balance.actionsPerTurn;
  const deadline = ctx.startedAt + budgetMs;
  const hardDeadline = ctx.startedAt + params.hardBudgetMs;
  const agg = values => {
    // 只评估了部分情景时按已评估情景的权重归一化。
    let weightTotal = 0;
    let mean = 0;
    let min = Infinity;
    for (let s = 0; s < values.length; s += 1) weightTotal += scenarios[s].weight;
    for (let s = 0; s < values.length; s += 1) {
      mean += (scenarios[s].weight / weightTotal) * values[s];
      if (values[s] < min) min = values[s];
    }
    return mean - riskLambda * (mean - min);
  };

  // 重放前缀：各情景从各自世界出发，逐步用对手风格预测对手行动。
  const rootStarted = tick();
  const rootStates = [];
  for (const sc of scenarios) {
    const w = cloneWorld(worlds.get(sc.mode));
    const oppProj = new Map();
    for (let step = 1; step <= k0; step += 1) {
      const actions = { 0: toSimAction(prefix[step - 1]) };
      for (let o = 1; o < ctx.players.length; o += 1) {
        if (w.status[o] !== 'active') continue;
        const key = `${sc.mode}:${o}:${sc.styles[o - 1]}`;
        if (!oppProj.has(key)) oppProj.set(key, createProjection(w, o));
        const proj = oppProj.get(key);
        const cands = generateCandidates(ctx, w, o, styleOf(sc.styles[o - 1]), proj, { fast: true });
        const pick = cands.find(c => c.type === 'wait' || isLegal(ctx, w, proj, c)) ?? cands[0];
        actions[o] = toSimAction(pick);
        applyToProjection(ctx, w, proj, pick);
      }
      const rng = makeStepRng(step);
      simStep(ctx, w, actions, order, step, rng);
    }
    rootStates.push(w);
  }
  const rootProj = createProjection(rootStates[0], 0);
  for (const c of prefix) applyToProjection(ctx, rootStates[0], rootProj, c);
  stats.timing.root = tick() - rootStarted;

  const midRoundPartial = Number.isFinite(params.partialScenarios) ? params.partialScenarios : 0;
  const partialCount = midRoundPartial > 0 ? Math.min(midRoundPartial, scenarios.length) : scenarios.length;
  const evaluateNode = (states, step, midRound) => {
    const values = [];
    const endStates = [];
    for (let s = 0; s < (midRound ? partialCount : scenarios.length); s += 1) {
      const w = states[s];
      const w2 = midRound ? w : (() => { const c = cloneWorld(w); if (!c.over) simRoundEnd(ctx, c, order); return c; })();
      const v = evaluateWorld(ctx, w2, 0, midRound);
      values.push(w2.over ? Math.sign(v) * SEARCH_WIN + clampMag(v, 10) : v);
      endStates.push(w2);
      stats.evaluations += 1;
    }
    return { value: agg(values), values, endStates };
  };
  const clampMag = (v, m) => Math.max(-m, Math.min(m, v / WIN));

  // 终结评估（轮末结算后）
  // 提前提交也要把对手剩余的步数推演完：引擎里轮长取双方队列的最大值，我方排队短并不会
  // 让对手停手。每个情景按其风格预测对手后续每步的行动，我方这些步不行动。
  const finalize = (plan, states, failPenalty, oppProj) => {
    const completed = [];
    for (let si = 0; si < scenarios.length; si += 1) {
      const sc = scenarios[si];
      const w = cloneWorld(states[si]);
      for (let step = plan.length + 1; step <= ap && !w.over; step += 1) {
        const actions = {};
        for (let o = 1; o < ctx.players.length; o += 1) {
          if (w.status[o] !== 'active') continue;
          const key = `${si}:${o}`;
          const proj = oppProj?.get(key) ? cloneProjection(oppProj.get(key)) : createProjection(w, o);
          // 硬截止后对手按「待命」近似续排，不再花时间做候选生成。
          if (performance.now() > hardDeadline) { stats.truncated = true; actions[o] = { type: 'wait' }; continue; }
          const cands = generateCandidates(ctx, w, o, styleOf(sc.styles[o - 1]), proj, { fast: true });
          const pick = cands.find(c => c.type === 'wait' || isLegal(ctx, w, proj, c)) ?? cands[0];
          actions[o] = toSimAction(pick);
          applyToProjection(ctx, w, proj, pick);
        }
        if (Object.keys(actions).length === 0) break;
        simStep(ctx, w, actions, order, step, makeStepRng(step));
      }
      completed.push(w);
    }
    const { value, values, endStates } = evaluateNode(completed, plan.length, false);
    return { plan, value: value - failPenalty, values, states: endStates, endStates, failPenalty };
  };

  let beam = [{ plan: prefix.slice(), proj: cloneProjection(rootProj), states: rootStates, failPenalty: 0, partial: k0 > 0 ? evaluateNode(rootStates, k0, true).value : 0, oppProj: new Map() }];
  // 各深度的最优节点（「到此为止」候选）与终束节点最后统一 finalize。
  const stopCandidates = [beam[0]];
  const beamWidth = options.beamWidth ?? params.beamWidth;
  const shortlistSize = options.shortlist ?? params.shortlist;

  const nodeBudget = Number.isFinite(params.nodeBudget) ? params.nodeBudget : Infinity;
  for (let step = k0 + 1; step <= ap; step += 1) {
    const now = performance.now();
    // 节点预算（竞技场确定性模式）或墙钟预算，任一触发即停止扩展。
    if (stats.nodes >= nodeBudget || now > deadline || now > hardDeadline) { stats.truncated = true; break; }
    const next = [];
    const referenceWorld = beam[0].states[0];
    // 对手预测共享：每步只按束首节点的状态预测一次对手行动，所有节点复用（近似：对手本来也
    // 看不到我这一步的动作，节点间的差异只来自我方前面的动作）。省掉 B 倍的对手候选生成。
    const sharedPredict = params.sharedOpponentPrediction !== false && beam.length > 1;
    let sharedActions = null;
    let sharedProjs = null;
    for (const node of beam) {
      if (performance.now() > deadline) { stats.truncated = true; break; }
      let mark = tick();
      if (sharedPredict && sharedActions) {
        const states = [];
        let failPenalty = node.failPenalty;
        const mine = generateCandidates(ctx, referenceWorld, 0, myStyle, node.proj, candOptions);
        const shortlist = pickShortlist(mine, shortlistSize, node.proj, ctx, referenceWorld);
        stats.timing.candidates += tick() - mark;
        mark = tick();
        stats.nodes += 1;
        for (const cand of shortlist) {
          const plan = [...node.plan, cand];
          for (let s = 0; s < scenarios.length; s += 1) {
            const w = cloneWorld(node.states[s]);
            const actions = { ...sharedActions[s], 0: toSimAction(cand) };
            const rng = makeStepRng(step);
            w.outcomes = [];
            simStep(ctx, w, actions, order, step, rng);
            for (const o of w.outcomes) {
              if (o.p !== 0) continue;
              if (o.status === 'failed') failPenalty += params.failPenalty;
            }
            states.push(w);
            stats.sims += 1;
          }
          const proj = cloneProjection(node.proj);
          applyToProjection(ctx, referenceWorld, proj, cand);
          const oppProj = new Map();
          for (let s = 0; s < scenarios.length; s += 1) for (const [o, pr] of Object.entries(sharedProjs[s])) oppProj.set(`${s}:${o}`, pr);
          const mid = evaluateNode(states, step, true);
          next.push({ plan, proj, states, failPenalty, oppProj, partial: mid.value - failPenalty });
        }
        stats.timing.sims += tick() - mark;
        continue;
      }
      // 对手每情景的行动预测（硬截止后剩余情景按「对手待命」近似，保证本节点仍能产出候选）
      const oppActions = [];
      const oppProjs = [];
      for (let s = 0; s < scenarios.length; s += 1) {
        const sc = scenarios[s];
        const w = node.states[s];
        const actions = {};
        const projs = {};
        const late = performance.now() > hardDeadline;
        for (let o = 1; o < ctx.players.length; o += 1) {
          if (w.status[o] !== 'active') continue;
          const key = `${s}:${o}`;
          const proj = node.oppProj?.get(key) ?? createProjection(w, o);
          projs[o] = proj;
          if (late) { actions[o] = { type: 'wait' }; continue; }
          const cands = generateCandidates(ctx, w, o, styleOf(sc.styles[o - 1]), proj, { fast: true });
          actions[o] = toSimAction(cands[0]);
          applyToProjection(ctx, w, proj, cands[0]);
        }
        if (late) stats.truncated = true;
        oppActions.push(actions);
        oppProjs.push(projs);
      }
      stats.timing.opponent += tick() - mark;
      if (sharedPredict && !sharedActions) { sharedActions = oppActions; sharedProjs = oppProjs; }
      mark = tick();
      // 己方候选短名单（用众数情景的世界做预打分）
      const mine = generateCandidates(ctx, referenceWorld, 0, myStyle, node.proj, candOptions);
      const shortlist = pickShortlist(mine, shortlistSize, node.proj, ctx, referenceWorld);
      stats.timing.candidates += tick() - mark;
      mark = tick();
      stats.nodes += 1;
      for (const cand of shortlist) {
        const states = [];
        let failPenalty = node.failPenalty;
        const plan = [...node.plan, cand];
        // 候选中途超过硬截止：剩余情景复用上一个情景的世界（近似），不再做模拟。
        let lastWorld = null;
        for (let s = 0; s < scenarios.length; s += 1) {
          if (lastWorld && performance.now() > hardDeadline) {
            stats.truncated = true;
            states.push(lastWorld);
            continue;
          }
          const w = cloneWorld(node.states[s]);
          const actions = { ...oppActions[s], 0: toSimAction(cand) };
          const rng = makeStepRng(step);
          w.outcomes = [];
          simStep(ctx, w, actions, order, step, rng);
          for (const o of w.outcomes) {
            if (o.p !== 0) continue;
            if (o.status === 'failed') failPenalty += params.failPenalty;
            // 落空/无目标：浪费了一个行动点（本可移动/部署），按小额计价，避免与 wait 等值时被 tie-break 选中。
            else if (o.status === 'missed' || o.status === 'fizzled') failPenalty += params.missPenalty;
          }
          states.push(w);
          lastWorld = w;
          stats.sims += 1;
        }
        const proj = cloneProjection(node.proj);
        applyToProjection(ctx, referenceWorld, proj, cand);
        const oppProj = new Map();
        for (let s = 0; s < scenarios.length; s += 1) for (const [o, pr] of Object.entries(oppProjs[s])) oppProj.set(`${s}:${o}`, pr);
        const mid = evaluateNode(states, step, true);
        next.push({ plan, proj, states, failPenalty, oppProj, partial: mid.value - failPenalty });
        // 硬截止在节点内部也检查：已评估的候选照常进入 next，只停止继续扩展。
        if (performance.now() > hardDeadline) { stats.truncated = true; break; }
      }
      stats.timing.sims += tick() - mark;
      if (performance.now() > hardDeadline) { stats.truncated = true; break; }
    }
    if (next.length === 0) break;
    next.sort((a, b) => (b.partial - a.partial) || comparePlanKeys(planKey(ctx, a.plan), planKey(ctx, b.plan)));
    // 多样性：同一单位同一类型的动作最多保留 2 个
    const diverse = [];
    const seen = new Map();
    for (const node of next) {
      const last = node.plan[node.plan.length - 1];
      const sig = last.type === 'move' || last.type === 'attack' || last.type === 'deploy'
        ? `${last.type}:${last.unitType ?? ''}:${last.q},${last.r}`
        : `${last.type}:${last.unitId ?? ''}`;
      const n = seen.get(sig) ?? 0;
      if (n >= 2) continue;
      seen.set(sig, n + 1);
      diverse.push(node);
      if (diverse.length >= beamWidth) break;
    }
    beam = diverse;
    stats.steps = step;
    stopCandidates.push(beam[0]);
    if (debug) {
      console.log(`  step ${step}: candidates ${next.length}`);
      for (const node of next.slice(0, 8)) {
        const last = node.plan[node.plan.length - 1];
        console.log(`    ${last.type}${last.unitType ? ':' + last.unitType : ''}@${last.q},${last.r} partial=${node.partial.toFixed(1)} fail=${node.failPenalty.toFixed(1)}`);
      }
    }
  }
  const finalized = [];
  const finalizeStarted = tick();
  // 先终结评估束里的完整计划（真正的候选，只受硬截止约束；至少评估第一个），
  // 再按深度从深到浅评估「到此为止」候选（可选精修，受 finalizeBudgetMs 约束）。
  // 顺序很重要：若先评估浅的「空计划」就超时退出，会把手头最好的完整计划丢掉。
  for (let index = 0; index < beam.length; index += 1) {
    if (index > 0 && performance.now() > hardDeadline) { stats.truncated = true; break; }
    finalized.push(finalize(beam[index].plan, beam[index].states, beam[index].failPenalty, beam[index].oppProj));
  }
  const stopDeadline = Math.min(hardDeadline, ctx.startedAt + params.finalizeBudgetMs);
  for (let index = stopCandidates.length - 1; index >= 0; index -= 1) {
    const node = stopCandidates[index];
    if (node === beam[beam.length - 1] || node === beam[0] || finalized.some(f => f.plan === node.plan)) continue;
    if (performance.now() > stopDeadline) { stats.truncated = true; break; }
    finalized.push(finalize(node.plan, node.states, node.failPenalty, node.oppProj));
  }

  if (debug) for (const f of finalized) console.log(`  final len=${f.plan.length} value=${f.value.toFixed(1)} :: ${f.plan.slice(k0).map(c => c.type + (c.unitType ? ':' + c.unitType : '') + (c.q !== undefined ? '@' + c.q + ',' + c.r : '')).join(' | ')}`);
  stats.timing.finalize = tick() - finalizeStarted;
  finalized.sort((a, b) => (b.value - a.value) || comparePlanKeys(planKey(ctx, a.plan), planKey(ctx, b.plan)));
  if (finalized.length > 0 && finalized[0].value > best.value) {
    best = { plan: finalized[0].plan, value: finalized[0].value, source: 'beam', values: finalized[0].values, states: finalized[0].endStates };
  }
  while (best.plan.length > k0 && best.plan[best.plan.length - 1].type === 'wait') best.plan.pop();
  stats.elapsedMs = performance.now() - started;
  // 行为预测：最佳方案在各情景下对手会对我们做什么（供下一轮的对手风格更新）
  const behaviors = best.states
    ? best.states.map((w, s) => behaviorOf(ctx, w, worlds.get(scenarios[s].mode), 0))
    : null;
  return {
    plan: best.plan, value: best.value, source: best.source, fallback: fallback.plan, stats, riskLambda,
    scenarios: scenarios.length, scenarioStyles: scenarios.map(sc => sc.styles),
    scenarioWeights: scenarios.map(sc => sc.weight), behaviors,
  };
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function comparePlanKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 候选 → 结算镜像的动作格式（与引擎 PendingAction 同字段：attack 用 attackerId、heal 用 supportId）。 */
function toSimAction(cand) {
  if (cand.type === 'wait') return { type: 'wait' };
  if (cand.type === 'deploy') return { type: 'deploy', unitType: cand.unitType, originId: cand.originId, q: cand.q, r: cand.r };
  if (cand.type === 'attack') return { type: 'attack', attackerId: cand.unitId, q: cand.q, r: cand.r };
  if (cand.type === 'heal') return { type: 'heal', supportId: cand.unitId, q: cand.q, r: cand.r };
  return { type: cand.type, unitId: cand.unitId, q: cand.q, r: cand.r };
}

/** 短名单：预打分前 L，兼顾类型多样（攻击 / 移动 / 部署 / 其他至少各有代表）。 */
function pickShortlist(mine, limit, proj, ctx, world) {
  const legal = [];
  for (const c of mine) {
    if (c.type !== 'wait' && !isLegal(ctx, world, proj, c)) continue;
    legal.push(c);
  }
  if (legal.length <= limit) return legal;
  const picked = [];
  const buckets = { attack: 0, move: 0, deploy: 0, heal: 0, demolish: 0, wait: 0 };
  const quota = { attack: Math.ceil(limit * 0.45), move: Math.ceil(limit * 0.45), deploy: 2, heal: 2, demolish: 1, wait: 1 };
  // 先放「保命候选」：残血单位的撤退格（预打分低但决定下轮是否还活着）。
  for (const c of legal) {
    if (!c.retreat) continue;
    picked.push(c);
    buckets.move += 1;
  }
  for (const c of legal) {
    if (buckets[c.type] >= quota[c.type] || picked.includes(c)) continue;
    buckets[c.type] += 1;
    picked.push(c);
  }
  for (const c of legal) {
    if (picked.length >= limit) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked.slice(0, limit);
}

/** 贪心整轮计划：每步取预打分最高且在众数情景下合法的动作。 */
function greedyPlan(ctx, scenarios, worlds, prefix, style, candOptions, stats) {
  const order = ctx.players.map((_, i) => i);
  const states = [];
  for (const sc of scenarios) states.push(cloneWorld(worlds.get(sc.mode)));
  const proj = createProjection(states[0], 0);
  for (const c of prefix) applyToProjection(ctx, states[0], proj, c);
  const plan = prefix.slice();
  const oppProj = new Map();
  let failPenalty = 0;
  for (let step = prefix.length + 1; step <= ctx.ap; step += 1) {
    const w0 = states[0];
    const actions = [];
    for (let s = 0; s < scenarios.length; s += 1) {
      const sc = scenarios[s];
      const a = {};
      for (let o = 1; o < ctx.players.length; o += 1) {
        if (states[s].status[o] !== 'active') continue;
        const key = `${s}:${o}`;
        if (!oppProj.has(key)) oppProj.set(key, createProjection(states[s], o));
        const pr = oppProj.get(key);
        const cands = generateCandidates(ctx, states[s], o, styleOf(sc.styles[o - 1]), pr, {});
        const pick = cands.find(c => c.type === 'wait' || isLegal(ctx, states[s], pr, c)) ?? cands[0];
        a[o] = toSimAction(pick);
        applyToProjection(ctx, states[s], pr, pick);
      }
      actions.push(a);
    }
    const mine = generateCandidates(ctx, w0, 0, style, proj, candOptions);
    const legal = mine.filter(c => c.type === 'wait' || isLegal(ctx, w0, proj, c));
    // 贪心也只接受正分动作（避免为凑满行动点而走出负分移动）。
    const chosen = legal.find(c => c.type !== 'wait' && c.score > 0) ?? null;
    if (!chosen) break;
    for (let s = 0; s < scenarios.length; s += 1) {
      const rng = makeStepRng(step);
      states[s].outcomes = [];
      simStep(ctx, states[s], { ...actions[s], 0: toSimAction(chosen) }, order, step, rng);
      for (const o of states[s].outcomes) {
        if (o.p !== 0) continue;
        if (o.status === 'failed') failPenalty += ctx.params.failPenalty;
        else if (o.status === 'missed' || o.status === 'fizzled') failPenalty += ctx.params.missPenalty;
      }
    }
    applyToProjection(ctx, w0, proj, chosen);
    plan.push(chosen);
    stats.sims += scenarios.length;
  }
  const values = [];
  for (let s = 0; s < scenarios.length; s += 1) {
    const c = cloneWorld(states[s]);
    for (let step = plan.length + 1; step <= ctx.ap && !c.over; step += 1) {
      const actions = {};
      for (let o = 1; o < ctx.players.length; o += 1) {
        if (c.status[o] !== 'active') continue;
        const key = `${s}:${o}`;
        if (!oppProj.has(key)) oppProj.set(key, createProjection(c, o));
        const pr = cloneProjection(oppProj.get(key));
        const cands = generateCandidates(ctx, c, o, styleOf(scenarios[s].styles[o - 1]), pr, { fast: true });
        const pick = cands.find(cd => cd.type === 'wait' || isLegal(ctx, c, pr, cd)) ?? cands[0];
        actions[o] = toSimAction(pick);
        applyToProjection(ctx, c, pr, pick);
      }
      if (Object.keys(actions).length === 0) break;
      simStep(ctx, c, actions, order, step, makeStepRng(step));
    }
    if (!c.over) simRoundEnd(ctx, c, order);
    const v = evaluateWorld(ctx, c, 0, false);
    values.push(c.over ? Math.sign(v) * SEARCH_WIN + clampMag2(v / WIN, 10) : v);
  }
  let mean = 0;
  for (let s = 0; s < scenarios.length; s += 1) mean += scenarios[s].weight * values[s];
  return { plan, value: mean - failPenalty };
}

function clampMag2(v, m) {
  return Math.max(-m, Math.min(m, v));
}

/** 领先幅度（裁决总分差；缺 adjudication 时为 0）。只用于姿态，不反推任何分项。 */
function estimateLead(ctx, game) {
  const scores = game.adjudication?.scores;
  if (!scores) return 0;
  const mine = scores[ctx.owner]?.total;
  if (!Number.isFinite(mine)) return 0;
  let best = -Infinity;
  for (const id of ctx.enemies) {
    const t = scores[id]?.total;
    if (Number.isFinite(t)) best = Math.max(best, t);
  }
  return Number.isFinite(best) ? mine - best : 0;
}

function postureStyle(ctx, game, lead) {
  const foes = (game.units ?? []).filter(u => u.owner !== ctx.owner && u.alive !== false);
  const hq = game.headquarters?.[ctx.owner];
  let hqPressure = 0;
  if (hq) {
    for (const u of foes) if (cellDist(cellIndex(u.q, u.r), cellIndex(hq.q, hq.r)) <= 5) hqPressure += 1;
  }
  const late = ctx.maxTurns !== null && ctx.round >= ctx.maxTurns - 3;
  let attack = 0.45 + (late ? 0.1 : 0) - clamp(lead / 600, -0.15, 0.15);
  let defend = 0.15 + Math.min(0.35, hqPressure * 0.15) + clamp(lead / 600, -0.1, 0.2);
  let capture = 0.4;
  const total = attack + defend + capture;
  attack /= total;
  defend /= total;
  capture /= total;
  return { attack, capture, defend };
}

/** 视野覆盖估计：站到 cell 后，vision 半径内当前看不见的平原格数（按六角距离，不跑视线）。 */
function makeCoverage(ctx, game) {
  const visible = ctx.visible;
  return (cell, vision) => {
    if (!(vision > 0) || ctx.revealed) return 0;
    let count = 0;
    const cq = qOf(cell);
    const cr = rOf(cell);
    for (let dq = -vision; dq <= vision; dq += 1) {
      const minDr = Math.max(-vision, -dq - vision);
      const maxDr = Math.min(vision, -dq + vision);
      for (let dr = minDr; dr <= maxDr; dr += 1) {
        const q = cq + dq;
        const r = cr + dr;
        if (Math.abs(q) > 15 || Math.abs(r) > 15) continue;
        const i = cellIndex(q, r);
        if (ctx.board.terrain[i] !== 0 || visible[i]) continue;
        count += 1;
      }
    }
    return count;
  };
}

export { cpCaptureValue };
