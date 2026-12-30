// tests/algorithms/sonar-counter-opponents.mjs
// 声呐算法对抗测试用的「针对性反制策略」对手（仅测试/跑批用，不注册进算法表）。
//
// 三个对手都只消费服务端玩家投影（与 fog-scout 同口径），都是确定性的逐动作启发式：
// - rusher：全体朝敌方总部直冲、能打总部就打总部（HQ 突袭）；
// - turtler：开局占住离自己最近的据点后蹲守，只打进入射程的敌人（据点固守 / 防守反击）；
// - pusher：以重装 + 步兵为主力、缓慢推进、优先集火最脆弱目标（重装推进）。
import { decidePlanAction } from '../../algorithms/lib/random-plan.mjs';

const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const dist = (a, b) => Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(-a.q - a.r + b.q + b.r));
const key = p => `${p.q},${p.r}`;

function context(game, owner) {
  const mine = (game.units ?? []).filter(u => u.alive !== false && u.owner === owner);
  const foes = (game.units ?? []).filter(u => u.alive !== false && u.owner !== owner);
  const enemyHqs = Object.values(game.headquarters ?? {}).filter(h => h.alive !== false && h.owner !== owner);
  const ownHq = game.headquarters?.[owner];
  const queue = game.plan?.myQueue ?? game.plan?.queues?.[owner] ?? [];
  const positions = new Map(mine.map(u => [u.id, { q: u.q, r: u.r }]));
  const attacked = new Map();
  for (const a of queue) {
    if (a.type === 'move' && a.unitId) positions.set(a.unitId, { q: a.q, r: a.r });
    if (a.type === 'attack' && a.attackerId) attacked.set(a.attackerId, (attacked.get(a.attackerId) ?? 0) + 1);
  }
  const terrainAt = pos => (game.map?.terrainCells ?? []).find(c => c.q === pos.q && c.r === pos.r)?.terrain
    ?? (game.cells ?? []).find(c => c.q === pos.q && c.r === pos.r)?.terrain ?? 'blocker';
  const reachable = (from, range) => {
    const seen = new Set([key(from)]);
    const out = [];
    const q = [{ p: from, d: 0 }];
    for (let i = 0; i < q.length; i++) {
      const cur = q[i];
      if (cur.d >= range) continue;
      for (const [dq, dr] of DIRS) {
        const n = { q: cur.p.q + dq, r: cur.p.r + dr };
        if (seen.has(key(n))) continue;
        seen.add(key(n));
        if (terrainAt(n) !== 'plain') continue;
        out.push(n);
        q.push({ p: n, d: cur.d + 1 });
      }
    }
    return out;
  };
  const canAim = (unit, from, target) => {
    const d = dist(from, target);
    if (d > unit.attackRange || d === 0) return false;
    const shape = game.config.units[unit.type]?.attackShape;
    if (!shape || shape.type === 'single') return true;
    if (shape.type === 'arc') return d === 1;
    const length = Math.min(shape.length ?? 2, unit.attackRange);
    const dq = target.q - from.q;
    const dr = target.r - from.r;
    return DIRS.some(([sq, sr]) => {
      const k = sq !== 0 ? dq / sq : dr / sr;
      return Number.isInteger(k) && k >= 1 && k <= length && sq * k === dq && sr * k === dr;
    });
  };
  const limit = game.config.balance.actionsPerTurn ?? 5;
  const attackLimit = game.config.balance.attacksPerUnit ?? 1;
  return { mine, foes, enemyHqs, ownHq, queue, positions, attacked, terrainAt, reachable, canAim, limit, attackLimit };
}

/** 攻击：按打分函数选最优的一次可瞄准攻击。 */
function bestAttack(game, ctx, score) {
  let best = null;
  const targets = [...ctx.foes.map(u => ({ kind: 'unit', e: u })), ...ctx.enemyHqs.map(h => ({ kind: 'headquarters', e: h }))];
  for (const unit of ctx.mine) {
    if (!(unit.attackRange > 0) || (ctx.attacked.get(unit.id) ?? 0) >= ctx.attackLimit) continue;
    const from = ctx.positions.get(unit.id);
    for (const t of targets) {
      if (!ctx.canAim(unit, from, t.e)) continue;
      const s = score(unit, t, from);
      if (!best || s > best.s) best = { s, action: { type: 'attack', payload: { attackerId: unit.id, q: t.e.q, r: t.e.r } } };
    }
  }
  return best?.action ?? null;
}

/** 朝目标推进：每个未移动的单位选一个离目标最近的可达格。 */
function advance(game, ctx, goalOf, avoid) {
  const claimed = new Set(ctx.queue.filter(a => a.type === 'move' || a.type === 'deploy').map(a => key(a)));
  const occupied = new Set([...ctx.mine.map(u => key(ctx.positions.get(u.id))), ...ctx.foes.map(u => key(u))]);
  let best = null;
  for (const unit of ctx.mine) {
    if (ctx.queue.some(a => a.type === 'move' && a.unitId === unit.id) || !(unit.moveRange > 0)) continue;
    const from = ctx.positions.get(unit.id);
    const goal = goalOf(unit);
    const cells = ctx.reachable(from, unit.moveRange);
    for (const to of cells) {
      if (claimed.has(key(to)) || occupied.has(key(to))) continue;
      if (avoid && avoid(unit, to)) continue;
      const gain = dist(from, goal) - dist(to, goal);
      const s = gain * 10 - dist(to, goal) * 0.1;
      if (!best || s > best.s) best = { s, action: { type: 'move', payload: { unitId: unit.id, q: to.q, r: to.r } } };
    }
  }
  return best?.action ?? null;
}

function deploy(game, ctx, type, nearTarget) {
  const spec = game.config.units[type];
  if (!spec) return null;
  const origins = [ctx.ownHq, ...(game.controlPoints ?? []).filter(c => c.owner === ctx.owner && game.config.balance?.controlPointTypes?.[c.kind]?.canDeploy !== false)].filter(Boolean);
  const planned = ctx.queue.filter(a => a.type === 'deploy').reduce((sum, a) => sum + (game.config.units[a.unitType]?.cost ?? 0), 0);
  for (const origin of origins) {
    const cost = spec.cost - Math.min(spec.cost, (game.config.balance?.controlPointTypes?.[origin.kind]?.deployDiscount) ?? 0);
    if (cost > (game.resources?.[ctx.owner]?.supplies ?? 0) - planned) continue;
    const cells = DIRS.map(([dq, dr]) => ({ q: origin.q + dq, r: origin.r + dr }))
      .filter(c => ctx.terrainAt(c) === 'plain' && !ctx.mine.some(u => key(ctx.positions.get(u.id)) === key(c)));
    if (cells.length === 0) continue;
    cells.sort((a, b) => dist(a, nearTarget) - dist(b, nearTarget));
    return { type: 'deploy', payload: { unitType: type, fromId: origin.id, q: cells[0].q, r: cells[0].r } };
  }
  return null;
}

/** rusher：能打总部就打；否则全员朝最近敌方总部推进；有补给就买最快的兵。 */
export function rusherDecide(game, utils, ctx) {
  const owner = ctx?.owner;
  if (!owner || game.config?.mode !== 'fog' || game.phase !== 'active' || (game.plan?.committed ?? []).includes(owner)) return null;
  const c = context(game, owner);
  if (c.queue.length >= c.limit) return null;
  c.owner = owner;
  const attack = bestAttack(game, c, (unit, t) => (t.kind === 'headquarters' ? 1e6 : 100 + (t.e.maxHp - t.e.hp)));
  if (attack) return attack;
  const nearestHq = unit => c.enemyHqs.slice().sort((a, b) => dist(unit, a) - dist(unit, b))[0];
  const move = advance(game, c, nearestHq);
  if (move) return move;
  const hq = c.ownHq;
  const scout = deploy(game, c, 'scout', nearestHq(hq) ?? hq);
  if (scout) return scout;
  return null;
}

/** turtler：开局抢占离自己最近的据点并驻守，只打进入射程的敌人，有补给就补步兵。 */
export function turtlerDecide(game, utils, ctx) {
  const owner = ctx?.owner;
  if (!owner || game.config?.mode !== 'fog' || game.phase !== 'active' || (game.plan?.committed ?? []).includes(owner)) return null;
  const c = context(game, owner);
  if (c.queue.length >= c.limit) return null;
  c.owner = owner;
  const attack = bestAttack(game, c, (unit, t) => (t.kind === 'unit' ? 1000 - t.e.hp : 100));
  if (attack) return attack;
  const cps = (game.controlPoints ?? []).filter(p => p.owner !== owner);
  const ownCps = (game.controlPoints ?? []).filter(p => p.owner === owner);
  const goal = cps.length > 0 ? cps.slice().sort((a, b) => dist(c.ownHq, a) - dist(c.ownHq, b))[0] : c.ownHq;
  const capturers = c.mine.filter(u => u.canCapture);
  if (cps.length > 0 && capturers.length > 0 && dist(capturers[0], goal) > 0 && c.queue.length === 0) {
    const move = advance(game, c, () => goal, (unit, to) => c.foes.some(f => dist(to, f) <= f.moveRange + f.attackRange + 1));
    if (move) return move;
  }
  // 驻守：站在据点或总部旁不动；有补给就买步兵
  if (ownCps.length > 0 || (game.resources?.[owner]?.supplies ?? 0) >= game.config.units.infantry.cost) {
    const d = deploy(game, c, 'infantry', goal);
    if (d) return d;
  }
  return null;
}

/** pusher：重装/步兵主力，朝敌总部缓慢推进，优先集火最脆弱目标。 */
export function pusherDecide(game, utils, ctx) {
  const owner = ctx?.owner;
  if (!owner || game.config?.mode !== 'fog' || game.phase !== 'active' || (game.plan?.committed ?? []).includes(owner)) return null;
  const c = context(game, owner);
  if (c.queue.length >= c.limit) return null;
  c.owner = owner;
  const attack = bestAttack(game, c, (unit, t) => (t.kind === 'unit' ? 1000 + (1 - t.e.hp / t.e.maxHp) * 500 - t.e.defense * 5 : 200));
  if (attack) return attack;
  const nearestHq = unit => c.enemyHqs.slice().sort((a, b) => dist(unit, a) - dist(unit, b))[0];
  const move = advance(game, c, nearestHq, (unit, to) => c.foes.some(f => f.type === 'ranger' && dist(to, f) <= f.attackRange + f.moveRange));
  if (move) return move;
  const counts = {};
  for (const u of c.mine) counts[u.type] = (counts[u.type] ?? 0) + 1;
  const want = (counts.heavy ?? 0) < 2 && (game.resources?.[owner]?.supplies ?? 0) >= game.config.units.heavy.cost ? 'heavy' : 'infantry';
  const d = deploy(game, c, want, nearestHq(c.ownHq) ?? c.ownHq);
  if (d) return d;
  return null;
}

export const COUNTER_OPPONENTS = {
  rush: { name: 'counter-rush', decide: rusherDecide },
  turtle: { name: 'counter-turtle', decide: turtlerDecide },
  push: { name: 'counter-push', decide: pusherDecide },
  'random-fog-fallback': { name: 'random-fog', decide: (game, utils, ctx) => decidePlanAction(game, utils, ctx) },
};
