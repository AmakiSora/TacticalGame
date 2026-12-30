// fog-weaver: belief-aware, risk-sensitive beam planner for TacticalGame fog mode.
// It consumes only the caller's already-projected player view. It never reads a
// spectator/full-state channel, hidden queues, sequence gaps, timers, or files.
import { performance } from 'node:perf_hooks';

const DIRS = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
  { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
];
const UNIT_VALUE = { support: 460, ranger: 430, scout: 350, infantry: 320, heavy: 300 };
const UNIT_RISK = { support: 6.5, ranger: 6, scout: 6.5, infantry: 4.5, heavy: 3.2 };
const VISION_DEFAULT = { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 };
const MEMORY = new Map();
const MEMORY_LIMIT = 128;
const ACTION_COST = 9;
const BEAM_WIDTH = 8;
const MAX_BRANCH = 12;
const MAX_EXPANSIONS = 160;
const MAX_BELIEF_AIMS = 10;
const SOFT_BUDGET_MS = 68;

const key = p => `${p.q},${p.r}`;
const parseKey = value => {
  const [q, r] = value.split(',').map(Number);
  return { q, r };
};
const finite = value => Number.isFinite(value);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function hexDistance(a, b) {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

function neighbors(pos) {
  return DIRS.map(d => ({ q: pos.q + d.q, r: pos.r + d.r }));
}

function living(unit) {
  return unit && unit.alive !== false && (unit.hp ?? 1) > 0;
}

function queuePayload(action) {
  return action?.payload && typeof action.payload === 'object' ? action.payload : action;
}

function shapeFor(spec, field) {
  const raw = spec?.[field];
  if (raw?.type === 'line') return { type: 'line', length: Math.max(1, raw.length ?? 2) };
  if (raw?.type === 'arc') return { type: 'arc', length: 3 };
  return { type: 'single', length: 1 };
}

function lineDirection(from, target) {
  const dq = target.q - from.q;
  const dr = target.r - from.r;
  for (const direction of DIRS) {
    const divisor = direction.q !== 0 ? dq / direction.q : dr / direction.r;
    if (!Number.isInteger(divisor) || divisor < 1) continue;
    if (direction.q * divisor === dq && direction.r * divisor === dr) return { direction, distance: divisor };
  }
  return null;
}

function aimCoverage(ctx, from, target, spec, field, range) {
  if (!finite(target.q) || !finite(target.r) || !ctx.cells.has(key(target))) return null;
  const distance = hexDistance(from, target);
  if (distance > range) return null;
  const shape = shapeFor(spec, field);
  if (shape.type === 'single') {
    if (field === 'attackShape' && distance === 0) return null;
    return [target];
  }
  if (shape.type === 'arc') {
    if (distance !== 1) return null;
    const directionIndex = DIRS.findIndex(d => d.q === target.q - from.q && d.r === target.r - from.r);
    if (directionIndex < 0) return null;
    return [
      DIRS[(directionIndex + 5) % 6], DIRS[directionIndex], DIRS[(directionIndex + 1) % 6],
    ].map(d => ({ q: from.q + d.q, r: from.r + d.r }));
  }
  const ray = lineDirection(from, target);
  const length = Math.min(shape.length, range);
  if (!ray || ray.distance > length) return null;
  const cells = [];
  for (let step = 1; step <= length; step++) {
    cells.push({ q: from.q + ray.direction.q * step, r: from.r + ray.direction.r * step });
  }
  return cells;
}

function movementReachable(ctx, from, range, deadline = Infinity) {
  const cacheKey = `${key(from)}|${range}`;
  const cached = ctx.reachCache?.get(cacheKey);
  if (cached) return cached;
  const visited = new Set([key(from)]);
  const output = [];
  const queue = [{ pos: from, distance: 0 }];
  for (let index = 0; index < queue.length; index++) {
    if ((index & 15) === 0 && performance.now() >= deadline) return output;
    const current = queue[index];
    if (current.distance >= range) continue;
    for (const next of neighbors(current.pos)) {
      const nextKey = key(next);
      if (visited.has(nextKey)) continue;
      visited.add(nextKey);
      if (!ctx.cells.has(nextKey) || ctx.terrain.get(nextKey) !== 'plain') continue;
      output.push(next);
      queue.push({ pos: next, distance: current.distance + 1 });
    }
  }
  ctx.reachCache?.set(cacheKey, output);
  return output;
}

function seatFrame(cells, ownHq, ownUnits) {
  const origin = ownHq ?? (ownUnits.length
    ? { q: Math.round(ownUnits.reduce((sum, unit) => sum + unit.q, 0) / ownUnits.length),
        r: Math.round(ownUnits.reduce((sum, unit) => sum + unit.r, 0) / ownUnits.length) }
    : { q: 0, r: 0 });
  const planeX = pos => 2 * pos.q + pos.r;
  const planeY = pos => 3 * pos.r;
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const cell of cells.values()) {
    sumX += planeX(cell);
    sumY += planeY(cell);
    count++;
  }
  const axisX = sumX - count * planeX(origin);
  const axisY = sumY - count * planeY(origin);
  const degenerate = axisX === 0 && axisY === 0;
  return pos => {
    const dx = planeX(pos) - planeX(origin);
    const dy = planeY(pos) - planeY(origin);
    if (degenerate) return { dot: -hexDistance(pos, origin), cross: 0 };
    return { dot: 3 * dx * axisX + dy * axisY, cross: dx * axisY - dy * axisX };
  };
}

function controlPriority(ctx, point) {
  const effect = ctx.config.balance?.controlPointTypes?.[point.kind] ?? {};
  if (point.kind === 'supply') return 16 + (effect.income ?? 0) * 0.5;
  if (point.kind === 'forward_base') return 13 + (effect.income ?? 0) * 0.5 + (effect.deployDiscount ?? 0) * 0.1;
  if (point.kind === 'repair') return 11 + (effect.income ?? 0) * 0.5;
  return 8 + (effect.income ?? 0) * 0.75 + (effect.deployDiscount ?? 0) * 0.1;
}

function gameMemory(gameId, owner) {
  const id = `${gameId ?? 'unknown'}|${owner}`;
  let memory = MEMORY.get(id);
  if (!memory) {
    if (MEMORY.size >= MEMORY_LIMIT) MEMORY.delete(MEMORY.keys().next().value);
    memory = { round: null, enemies: new Map(), policy: new Map() };
    MEMORY.set(id, memory);
  }
  return memory;
}

function objectiveDistance(ctx, pos, points) {
  let best = Infinity;
  for (const point of points) best = Math.min(best, hexDistance(pos, point));
  return best;
}

function policyFor(memory, enemyOwner) {
  const observed = memory.policy.get(enemyOwner) ?? { hq: 1, control: 1, pressure: 1 };
  const total = observed.hq + observed.control + observed.pressure;
  return {
    hq: observed.hq / total,
    control: observed.control / total,
    pressure: observed.pressure / total,
  };
}

// Policy adaptation uses only changes between enemy units that were actually visible
// in two player projections. It never uses event sequence values or timing.
function updateOpponentMemory(ctx, deadline) {
  const memory = ctx.memory;
  if (memory.round === ctx.round) return true;
  const nextSeen = new Map();
  const nextPolicy = new Map([...memory.policy.entries()].map(([id, value]) => [id, { ...value }]));
  for (const enemy of ctx.enemies) {
    if (performance.now() >= deadline) return false;
    const previous = memory.enemies.get(enemy.id);
    if (previous && previous.owner === enemy.owner) {
      const oldHq = ctx.ownHq ? hexDistance(previous, ctx.ownHq) : Infinity;
      const newHq = ctx.ownHq ? hexDistance(enemy, ctx.ownHq) : Infinity;
      const oldCp = objectiveDistance(ctx, previous, ctx.enemyOrNeutralPoints);
      const newCp = objectiveDistance(ctx, enemy, ctx.enemyOrNeutralPoints);
      const weights = nextPolicy.get(enemy.owner) ?? { hq: 1, control: 1, pressure: 1 };
      if (oldHq - newHq >= 1) weights.hq += Math.min(2, oldHq - newHq) * 0.35;
      if (oldCp - newCp >= 1) weights.control += Math.min(2, oldCp - newCp) * 0.35;
      if (oldHq - newHq <= 0 && oldCp - newCp <= 0) weights.pressure += 0.08;
      nextPolicy.set(enemy.owner, weights);
    }
    nextSeen.set(enemy.id, { owner: enemy.owner, q: enemy.q, r: enemy.r, type: enemy.type });
  }
  memory.enemies = nextSeen;
  memory.policy = nextPolicy;
  memory.round = ctx.round;
  return true;
}

function beliefParticles(ctx, deadline) {
  if (ctx.revealed || ctx.sightings.length === 0) return [];
  const particles = [];
  const ownKeys = new Set([...ctx.positions.values()].map(key));
  const liveEnemyKeys = new Set(ctx.enemies.map(key));
  const maxParticlesPerSighting = 18;
  for (const sighting of ctx.sightings) {
    if (performance.now() >= deadline) return null;
    if (ctx.enemies.some(enemy => enemy.id === sighting.unitId)) continue;
    const stale = Math.max(0, ctx.round - 1 - (sighting.seenRound ?? ctx.round - 1));
    const spec = ctx.specFor(sighting.type);
    // A sighting is a one-round-old observation, not a unit pinned to its old cell.
    // The two-move allowance is intentionally conservative and bounded for runtime.
    const moveRange = Math.max(0, spec.moveRange ?? 2);
    const reach = clamp(moveRange * (stale + 1), 0, 4);
    const reachable = movementReachable(ctx, sighting, reach, deadline);
    if (performance.now() >= deadline) return null;
    const candidates = [sighting, ...reachable]
      .filter(pos => {
        const cell = key(pos);
        return !ctx.visible.has(cell) && !ownKeys.has(cell) && !liveEnemyKeys.has(cell);
      });
    if (candidates.length === 0) continue;
    const weighted = candidates.map(pos => {
      const distanceFromLast = hexDistance(pos, sighting);
      const cpDistance = objectiveDistance(ctx, pos, ctx.enemyOrNeutralPoints);
      const hqDistance = objectiveDistance(ctx, pos, ctx.ownHq ? [ctx.ownHq] : []);
      const goalBias = Number.isFinite(cpDistance) ? Math.max(0, 4 - cpDistance) * 0.08 : 0;
      const hqBias = Number.isFinite(hqDistance) ? Math.max(0, 5 - hqDistance) * 0.035 : 0;
      const prior = distanceFromLast === 0 ? 0.72 : Math.exp(-distanceFromLast * 0.48);
      return { pos, weight: prior * (1 + goalBias + hqBias) };
    }).sort((a, b) => b.weight - a.weight).slice(0, maxParticlesPerSighting);
    if (performance.now() >= deadline) return null;
    const total = weighted.reduce((sum, item) => sum + item.weight, 0) || 1;
    for (const item of weighted) {
      particles.push({
        q: item.pos.q, r: item.pos.r,
        mass: item.weight / total,
        owner: sighting.owner,
        unitId: sighting.unitId,
        type: sighting.type,
        hp: sighting.hp ?? 1,
        maxHp: sighting.maxHp ?? sighting.hp ?? 1,
        stale,
        attack: spec.attack ?? 0,
        defense: spec.defense ?? 0,
        attackRange: spec.attackRange ?? 1,
        moveRange: spec.moveRange ?? 1,
      });
    }
  }
  return particles;
}

function buildContext(game, owner, ctxArg, deadline) {
  const cells = new Map();
  for (const cell of game.cells ?? game.map?.cells ?? []) {
    if (performance.now() >= deadline) return null;
    if (finite(cell.q) && finite(cell.r)) cells.set(key(cell), cell);
  }
  if (cells.size === 0) return null;
  const terrain = new Map();
  for (const [cellKey, cell] of cells) terrain.set(cellKey, cell.terrain ?? 'plain');
  for (const cell of game.map?.terrainCells ?? []) {
    if (performance.now() >= deadline) return null;
    if (cells.has(key(cell))) terrain.set(key(cell), cell.terrain ?? 'blocker');
  }

  const queue = game.plan?.queues?.[owner] ?? game.plan?.myQueue ?? [];
  const actionLimit = game.config?.balance?.actionsPerTurn ?? 5;
  if (queue.length >= actionLimit) return null;

  const units = [];
  for (const unit of game.units ?? []) {
    if (performance.now() >= deadline) return null;
    if (living(unit)) units.push(unit);
  }
  const own = units.filter(unit => unit.owner === owner);
  const enemies = units.filter(unit => unit.owner !== owner);
  const headquarters = [];
  for (const [id, hq] of Object.entries(game.headquarters ?? {})) {
    if (performance.now() >= deadline) return null;
    if (hq && hq.alive !== false && (hq.hp ?? 0) > 0) headquarters.push({ ...hq, owner: hq.owner ?? id });
  }
  const ownHq = headquarters.find(hq => hq.owner === owner) ?? null;
  const enemyHqs = headquarters.filter(hq => hq.owner !== owner);
  const controlPoints = [];
  for (const point of game.controlPoints ?? []) {
    if (performance.now() >= deadline) return null;
    if (finite(point.q) && finite(point.r)) controlPoints.push(point);
  }
  const enemyOrNeutralPoints = controlPoints.filter(point => point.owner !== owner);
  const ownRepairPoints = controlPoints.filter(point => point.owner === owner
    && (game.config?.balance?.controlPointTypes?.[point.kind]?.repairAmount ?? 0) > 0);
  const round = game.turn?.roundNumber ?? game.turn?.turnNumber ?? 1;
  const revealed = game.fog?.revealed === true || game.fog?.enabled === false;
  const rawSightings = Array.isArray(game.fog?.lastSeen)
    ? game.fog.lastSeen
    : Object.values(game.fog?.lastSeen?.[owner] ?? {});
  const sightings = revealed ? [] : rawSightings.filter(item => item
    && item.owner !== owner && finite(item.q) && finite(item.r)
    && (item.hp ?? 1) > 0 && (item.seenRound ?? 0) >= round - 1);
  const visible = new Set(Array.isArray(game.fog?.visibleCells) ? game.fog.visibleCells : []);
  const specFor = type => game.config?.units?.[type] ?? {};
  const positions = new Map(own.map(unit => [unit.id, { q: unit.q, r: unit.r }]));
  const moved = new Set();
  const attacks = new Map();
  const attackedAims = new Set();
  const predictedDamage = new Map();
  const predictedHeal = new Map();
  const claimed = new Set();
  let plannedSpend = 0;
  let plannedDeploys = 0;
  const ownHqByOwner = Object.fromEntries(headquarters.map(hq => [hq.owner, hq]));
  const cpByCell = new Map(controlPoints.map(point => [key(point), point]));

  for (const action of queue) {
    if (performance.now() >= deadline) return null;
    if (!action || typeof action !== 'object') continue;
    const p = queuePayload(action);
    if (action.type === 'move' && p.unitId && finite(p.q) && finite(p.r)) {
      positions.set(p.unitId, { q: p.q, r: p.r });
      moved.add(p.unitId);
      claimed.add(key(p));
    } else if (action.type === 'deploy' && finite(p.q) && finite(p.r)) {
      claimed.add(key(p));
      plannedDeploys++;
      const origin = [...headquarters, ...controlPoints].find(item => item.id === p.fromId);
      const discount = origin?.kind
        ? game.config?.balance?.controlPointTypes?.[origin.kind]?.deployDiscount ?? 0
        : 0;
      plannedSpend += Math.max(0, (specFor(p.unitType).cost ?? 0) - discount);
    } else if (action.type === 'attack' && p.attackerId && finite(p.q) && finite(p.r)) {
      attacks.set(p.attackerId, (attacks.get(p.attackerId) ?? 0) + 1);
      attackedAims.add(key(p));
      const attacker = own.find(unit => unit.id === p.attackerId);
      if (attacker) {
        const from = positions.get(attacker.id) ?? attacker;
        const coverage = aimCoverage({ cells, config: game.config }, from, p, specFor(attacker.type), 'attackShape', attacker.attackRange ?? specFor(attacker.type).attackRange ?? 0);
        if (coverage) {
          const hitCells = new Set(coverage.map(key));
          for (const enemy of enemies) {
            if (hitCells.has(key(enemy))) predictedDamage.set(`u:${enemy.id}`,
              (predictedDamage.get(`u:${enemy.id}`) ?? 0) + Math.max(1, (attacker.attack ?? 0) - (enemy.defense ?? 0)) * 0.55);
          }
          for (const hq of enemyHqs) {
            if (hitCells.has(key(hq))) predictedDamage.set(`h:${hq.owner}`,
              (predictedDamage.get(`h:${hq.owner}`) ?? 0) + Math.max(1, attacker.attack ?? 1) * 0.85);
          }
        }
      }
    } else if (action.type === 'heal' && p.supportId && finite(p.q) && finite(p.r)) {
      const support = own.find(unit => unit.id === p.supportId);
      if (support) {
        const from = positions.get(support.id) ?? support;
        const supportSpec = specFor(support.type);
        const coverage = aimCoverage({ cells, config: game.config }, from, p, supportSpec, 'healShape', supportSpec.healRange ?? support.attackRange ?? 0);
        for (const ally of own) if (coverage?.some(pos => key(pos) === key(positions.get(ally.id) ?? ally))) {
          predictedHeal.set(ally.id, (predictedHeal.get(ally.id) ?? 0) + (supportSpec.healPower ?? support.healPower ?? 0) * 0.5);
        }
      }
    }
  }

  const memory = gameMemory(game.id, owner);
  const ctx = {
    game, owner, ctxArg, deadline,
    config: game.config ?? {}, queue, actionLimit,
    remainingAP: actionLimit - queue.length,
    cells, terrain, units, own, enemies, headquarters, ownHq, enemyHqs,
    ownHqByOwner, controlPoints, cpByCell, enemyOrNeutralPoints, ownRepairPoints,
    round, revealed, sightings, visible, specFor,
    positions, moved, attacks, attackedAims, predictedDamage, predictedHeal, claimed,
    plannedSpend, plannedDeploys,
    supplies: game.resources?.[owner]?.supplies ?? 0,
    memory,
    attackLimit: game.config?.balance?.attacksPerUnit ?? 1,
    minDamage: game.config?.balance?.minimumDamage ?? 1,
    inBounds: pos => cells.has(key(pos)),
    terrainAt: pos => terrain.get(key(pos)) ?? 'blocker',
    visionFor: type => clamp(Math.trunc(game.config?.fog?.vision?.[type] ?? VISION_DEFAULT[type] ?? 0), 0, 8),
    deployCost: (type, origin) => {
      const effect = origin?.kind ? game.config?.balance?.controlPointTypes?.[origin.kind] ?? {} : {};
      return Math.max(0, (specFor(type).cost ?? Infinity) - (effect.deployDiscount ?? 0));
    },
    canDeployFrom: origin => {
      if (ownHq && origin.id === ownHq.id) return game.config?.balance?.deployFromHq !== false;
      return origin.owner === owner
        && game.config?.balance?.controlPointTypes?.[origin.kind]?.canDeploy !== false;
    },
    threatCache: new Map(),
    moveRiskCache: new Map(),
    reachCache: new Map(),
    visionCache: new Map(),
    ownOccupied: new Set([...positions.values()].map(key)),
    enemyOccupied: new Set(enemies.map(key)),
    hqOccupied: new Set(headquarters.map(key)),
    frameOf: null,
  };
  ctx.frameOf = seatFrame(cells, ownHq, own);
  if (!updateOpponentMemory(ctx, deadline)) return null;
  ctx.beliefs = beliefParticles(ctx, deadline);
  if (!ctx.beliefs || performance.now() >= deadline) return null;
  return ctx;
}

function createRoot(ctx) {
  return {
    positions: new Map(ctx.positions),
    moved: new Set(ctx.moved),
    attacks: new Map(ctx.attacks),
    attackedAims: new Set(ctx.attackedAims),
    predictedDamage: new Map(ctx.predictedDamage),
    predictedHeal: new Map(ctx.predictedHeal),
    claimed: new Set(ctx.claimed),
    deployments: [],
    plannedSpend: ctx.plannedSpend,
    plannedDeploys: ctx.plannedDeploys,
    reward: 0,
    firstAction: null,
    depth: 0,
  };
}

function unitPosition(state, unit) {
  return state.positions.get(unit.id) ?? { q: unit.q, r: unit.r };
}

function attackDamage(attacker, target, ctx) {
  return Math.max(ctx.minDamage, (attacker.attack ?? ctx.specFor(attacker.type).attack ?? 0) - (target.defense ?? 0));
}

function targetUnitValue(type) {
  return UNIT_VALUE[type] ?? 300;
}

function uniqueCells(items) {
  const result = [];
  const seen = new Set();
  for (const item of items) {
    const itemKey = key(item);
    if (!seen.has(itemKey)) { seen.add(itemKey); result.push(item); }
  }
  return result;
}

function attackAimPoints(ctx) {
  const points = [
    ...ctx.enemies.map(unit => ({ q: unit.q, r: unit.r })),
    ...ctx.enemyHqs.map(hq => ({ q: hq.q, r: hq.r })),
    ...ctx.beliefs.filter(particle => particle.mass >= 0.025)
      .sort((a, b) => b.mass - a.mass).slice(0, MAX_BELIEF_AIMS * 3)
      .map(particle => ({ q: particle.q, r: particle.r })),
  ];
  return uniqueCells(points);
}

function moveFailureRisk(ctx, pos) {
  const cellKey = key(pos);
  const cached = ctx.moveRiskCache.get(cellKey);
  if (cached !== undefined) return cached;
  let risk = ctx.beliefs.reduce((sum, particle) => sum + (key(particle) === cellKey ? particle.mass : 0), 0);
  for (const enemy of ctx.enemies) {
    const moveRange = enemy.moveRange ?? ctx.specFor(enemy.type).moveRange ?? 0;
    if (moveRange > 0 && hexDistance(enemy, pos) <= moveRange) risk += 0.045;
  }
  if (!ctx.visible.has(cellKey)) risk += 0.035;
  const value = clamp(risk, 0, 0.55);
  ctx.moveRiskCache.set(cellKey, value);
  return value;
}

function evaluateAttack(ctx, state, attacker, from, aim) {
  const spec = ctx.specFor(attacker.type);
  const reliability = state.moved.has(attacker.id) ? 1 - moveFailureRisk(ctx, from) : 1;
  const coverage = aimCoverage(ctx, from, aim, spec, 'attackShape', attacker.attackRange ?? spec.attackRange ?? 0);
  if (!coverage) return null;
  const coverageKeys = new Set(coverage.map(key));
  let score = 0;
  const damageUpdates = [];
  const lock = spec.attackLock === true || attacker.attackLock === true;
  for (const enemy of ctx.enemies) {
    if (!coverageKeys.has(key(enemy))) continue;
    const hp = Math.max(0, (enemy.hp ?? 1) - (state.predictedDamage.get(`u:${enemy.id}`) ?? 0));
    if (hp <= 0) continue;
    const probability = (lock ? 0.9 : ((enemy.moveRange ?? ctx.specFor(enemy.type).moveRange ?? 0) > 0 ? 0.62 : 0.82)) * reliability;
    const damage = attackDamage(attacker, enemy, ctx);
    const expected = Math.min(hp, damage * probability);
    score += expected * 7.5 + targetUnitValue(enemy.type) * 0.12 * probability;
    if (damage * probability >= hp * 0.82) score += targetUnitValue(enemy.type) * 0.22;
    damageUpdates.push([`u:${enemy.id}`, expected]);
  }
  for (const hq of ctx.enemyHqs) {
    if (!coverageKeys.has(key(hq))) continue;
    const hp = Math.max(0, (hq.hp ?? 1) - (state.predictedDamage.get(`h:${hq.owner}`) ?? 0));
    if (hp <= 0) continue;
    const damage = Math.max(ctx.minDamage, attacker.attack ?? spec.attack ?? 1);
    const expected = Math.min(hp, damage * 0.94 * reliability);
    score += 260 + expected * 24;
    if (expected >= hp * 0.85) score += 900;
    damageUpdates.push([`h:${hq.owner}`, expected]);
  }

  // Belief particles are mutually exclusive positions for each stale sighting.
  // Their probability mass is integrated; a snapshot is never treated as a live unit.
  const grouped = new Map();
  for (const particle of ctx.beliefs) {
    if (!coverageKeys.has(key(particle))) continue;
    const entry = grouped.get(particle.unitId) ?? { mass: 0, sample: particle };
    entry.mass += particle.mass;
    grouped.set(particle.unitId, entry);
  }
  for (const [unitId, belief] of grouped) {
    const expectedMass = clamp(belief.mass, 0, 1);
    const already = state.predictedDamage.get(`b:${unitId}`) ?? 0;
    const remaining = Math.max(0, belief.sample.hp - already);
    if (remaining <= 0) continue;
    const damage = Math.max(ctx.minDamage, attacker.attack ?? spec.attack ?? 1);
    const expected = Math.min(remaining, damage * expectedMass * 0.56 * reliability);
    score += expected * 6 + targetUnitValue(belief.sample.type) * expectedMass * 0.08 + expectedMass * 9;
    damageUpdates.push([`b:${unitId}`, expected]);
  }
  if (score <= 0) return null;
  return { score, damageUpdates, coverageKeys };
}

function candidate(kind, action, quickScore, data = {}) {
  return { kind, action, quickScore, ...data };
}

function generateAttackCandidates(ctx, state, output, deadline) {
  const aims = attackAimPoints(ctx);
  for (const unit of ctx.own) {
    if (performance.now() >= deadline) return;
    if ((state.attacks.get(unit.id) ?? 0) >= ctx.attackLimit) continue;
    const from = unitPosition(state, unit);
    const spec = ctx.specFor(unit.type);
    for (const aim of aims) {
      if (performance.now() >= deadline) return;
      const aimKey = key(aim);
      if (state.attackedAims.has(aimKey)) continue;
      const evaluated = evaluateAttack(ctx, state, unit, from, aim);
      if (!evaluated) continue;
      output.push(candidate('attack', {
        type: 'attack', payload: { attackerId: unit.id, q: aim.q, r: aim.r },
      }, evaluated.score - ACTION_COST, { attackerId: unit.id, aimKey, damageUpdates: evaluated.damageUpdates, scoreDelta: evaluated.score }));
    }
  }
}

function generateHealCandidates(ctx, state, output, deadline) {
  const supports = ctx.own.filter(unit => unit.type === 'support');
  if (supports.length === 0) return;
  for (const support of supports) {
    if (performance.now() >= deadline) return;
    const spec = ctx.specFor(support.type);
    const power = spec.healPower ?? support.healPower ?? 0;
    const range = spec.healRange ?? support.healRange ?? support.attackRange ?? 0;
    if (power <= 0 || range <= 0) continue;
    const from = unitPosition(state, support);
    for (const ally of ctx.own) {
      const target = unitPosition(state, ally);
      const missing = Math.max(0, (ally.maxHp ?? ally.hp ?? 0) - (ally.hp ?? 0) - (state.predictedHeal.get(ally.id) ?? 0));
      if (missing <= 0) continue;
      const coverage = aimCoverage(ctx, from, target, spec, 'healShape', range);
      if (!coverage) continue;
      let effective = 0;
      const heals = [];
      for (const friend of ctx.own) {
        const friendPos = unitPosition(state, friend);
        if (!coverage.some(cell => key(cell) === key(friendPos))) continue;
        const wound = Math.max(0, (friend.maxHp ?? friend.hp ?? 0) - (friend.hp ?? 0) - (state.predictedHeal.get(friend.id) ?? 0));
        if (wound <= 0) continue;
        const amount = Math.min(wound, power * 0.72);
        effective += amount;
        heals.push([friend.id, amount, friend.type, wound]);
      }
      if (effective <= 0) continue;
      const score = effective * 5.5 + heals.reduce((sum, item) => sum + (item[3] >= (ctx.own.find(u => u.id === item[0])?.maxHp ?? 1) * 0.55 ? 24 : 0), 0);
      output.push(candidate('heal', {
        type: 'heal', payload: { supportId: support.id, q: target.q, r: target.r },
      }, score - ACTION_COST, { heals, scoreDelta: score }));
    }
  }
}

function visionGain(ctx, pos, radius) {
  if (radius <= 0) return 0;
  const cacheKey = `${key(pos)}|${radius}`;
  const cached = ctx.visionCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let count = 0;
  for (const cellKey of ctx.cells.keys()) {
    if (ctx.visible.has(cellKey)) continue;
    if (hexDistance(pos, parseKey(cellKey)) <= radius) count++;
  }
  ctx.visionCache.set(cacheKey, count);
  return count;
}

function attackSetups(ctx, state, unit, pos) {
  if ((state.attacks.get(unit.id) ?? 0) >= ctx.attackLimit) return 0;
  const spec = ctx.specFor(unit.type);
  let count = 0;
  for (const target of [...ctx.enemies, ...ctx.enemyHqs]) {
    if (aimCoverage(ctx, pos, target, spec, 'attackShape', unit.attackRange ?? spec.attackRange ?? 0)) {
      count++;
      if (count >= 3) return count;
    }
  }
  return count;
}

function objectivePotential(ctx, state, unit, pos) {
  let value = 0;
  if (unit.canCapture) {
    let best = 0;
    for (const point of ctx.enemyOrNeutralPoints) {
      const distance = hexDistance(pos, point);
      const priority = controlPriority(ctx, point);
      let potential = priority * 19 / (distance + 1);
      if (distance === 0) potential += 130 + priority * 7;
      const friends = ctx.own.filter(other => other.id !== unit.id)
        .filter(other => hexDistance(unitPosition(state, other), point) <= distance);
      potential /= 1 + friends.length * 0.42;
      best = Math.max(best, potential);
    }
    value += best;
  }
  if (ctx.enemyHqs.length > 0 && (unit.attackRange ?? ctx.specFor(unit.type).attackRange ?? 0) > 0) {
    let nearest = Infinity;
    for (const hq of ctx.enemyHqs) nearest = Math.min(nearest, hexDistance(pos, hq));
    if (Number.isFinite(nearest)) value += Math.max(0, 11 - nearest) * 3.8;
  }
  const setups = attackSetups(ctx, state, unit, pos);
  value += setups * 27;
  if (unit.type === 'scout') value += visionGain(ctx, pos, ctx.visionFor('scout')) * 0.16;
  if ((unit.hp ?? 0) < (unit.maxHp ?? unit.hp ?? 1) * 0.6 && ctx.ownRepairPoints.length > 0) {
    const before = objectiveDistance(ctx, pos, ctx.ownRepairPoints);
    value += Math.max(0, 4 - before) * 8;
  }
  return value;
}

function threatDamageFor(ctx, state, ally, pos, opponentOwner, profile) {
  let damage = 0;
  const threats = [];
  for (const enemy of ctx.enemies) if (enemy.owner === opponentOwner) threats.push({
    q: enemy.q, r: enemy.r, type: enemy.type, mass: 1,
    attack: enemy.attack ?? ctx.specFor(enemy.type).attack ?? 0,
    defense: enemy.defense ?? 0,
    attackRange: enemy.attackRange ?? ctx.specFor(enemy.type).attackRange ?? 0,
    moveRange: enemy.moveRange ?? ctx.specFor(enemy.type).moveRange ?? 0,
  });
  for (const particle of ctx.beliefs) if (particle.owner === opponentOwner) threats.push(particle);
  for (const enemy of threats) {
    const distance = hexDistance(pos, enemy);
    const reach = enemy.attackRange + Math.min(4, enemy.moveRange * 2);
    if (distance > reach) continue;
    const baseProbability = distance <= enemy.attackRange ? 0.72 : 0.34;
    const damageValue = Math.max(ctx.minDamage, enemy.attack - (ally.defense ?? 0));
    let focus = 1;
    if (profile === 'hq' && ctx.ownHq && hexDistance(pos, ctx.ownHq) <= 3) focus = 1.42;
    if (profile === 'control' && ctx.controlPoints.some(point => point.owner !== opponentOwner && hexDistance(pos, point) <= 1)) focus = 1.34;
    if (profile === 'pressure' && ['support', 'ranger', 'scout'].includes(ally.type)) focus = 1.25;
    const mobilityPenalty = enemy.moveRange > 0 && distance > enemy.attackRange ? 0.8 : 1;
    damage += damageValue * baseProbability * enemy.mass * focus * mobilityPenalty;
  }
  return damage;
}

function robustThreat(ctx, state, ally, pos) {
  const cacheKey = `${ally.id}|${key(pos)}`;
  const cached = ctx.threatCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const byOpponent = new Map();
  for (const enemy of ctx.enemies) if (!byOpponent.has(enemy.owner)) byOpponent.set(enemy.owner, true);
  for (const particle of ctx.beliefs) if (!byOpponent.has(particle.owner)) byOpponent.set(particle.owner, true);
  const ownerRisks = [];
  for (const opponentOwner of byOpponent.keys()) {
    const weights = policyFor(ctx.memory, opponentOwner);
    const scenarios = [
      threatDamageFor(ctx, state, ally, pos, opponentOwner, 'hq'),
      threatDamageFor(ctx, state, ally, pos, opponentOwner, 'control'),
      threatDamageFor(ctx, state, ally, pos, opponentOwner, 'pressure'),
    ];
    const average = scenarios[0] * weights.hq + scenarios[1] * weights.control + scenarios[2] * weights.pressure;
    ownerRisks.push(average * 0.55 + Math.max(...scenarios) * 0.45);
  }
  if (ownerRisks.length === 0) { ctx.threatCache.set(cacheKey, 0); return 0; }
  ownerRisks.sort((a, b) => b - a);
  // In multiplayer games the strongest independent threat matters most; the
  // remainder contributes a smaller background term, not an assumed coalition.
  const result = ownerRisks[0] + ownerRisks.slice(1).reduce((sum, item) => sum + item * 0.28, 0);
  ctx.threatCache.set(cacheKey, result);
  return result;
}

function evaluateState(ctx, state) {
  let score = state.reward;
  for (const unit of ctx.own) {
    const pos = unitPosition(state, unit);
    score += objectivePotential(ctx, state, unit, pos);
    const threat = robustThreat(ctx, state, unit, pos);
    score -= threat * (UNIT_RISK[unit.type] ?? 4.5);
    if (state.moved.has(unit.id)) score -= moveFailureRisk(ctx, pos) * 150;
    const healed = state.predictedHeal.get(unit.id) ?? 0;
    if (healed > 0) score += Math.min(healed, (unit.maxHp ?? unit.hp ?? 1) - (unit.hp ?? 0)) * 0.35;
  }
  for (const deployment of state.deployments) {
    const quality = UNIT_VALUE[deployment.type] ?? 250;
    score += 42 + quality * 0.22;
    const synthetic = { ...deployment, id: `new:${deployment.id}`, type: deployment.type, canCapture: deployment.canCapture, attackRange: deployment.attackRange };
    score += objectivePotential(ctx, state, synthetic, deployment);
  }
  return score;
}

function generateMoveCandidates(ctx, state, output, deadline) {
  for (const unit of ctx.own) {
    if (performance.now() >= deadline) return;
    if (state.moved.has(unit.id)) continue;
    const spec = ctx.specFor(unit.type);
    const range = unit.moveRange ?? spec.moveRange ?? 0;
    if (range <= 0) continue;
    const from = unitPosition(state, unit);
    const reachable = movementReachable(ctx, from, range, deadline);
    for (const to of reachable) {
      if (performance.now() >= deadline) return;
      const cell = key(to);
      if (state.claimed.has(cell) || state.attackedAims.has(cell)) continue;
      if (ctx.enemyOccupied.has(cell) || ctx.hqOccupied.has(cell)) continue;
      if ([...state.positions.entries()].some(([id, pos]) => id !== unit.id && key(pos) === cell)) continue;
      // A stale contact is not a live occupant, but moving directly into its
      // highest-probability cells is a avoidable failed-arrival risk.
      const staleRisk = ctx.beliefs.filter(p => key(p) === cell).reduce((sum, p) => sum + p.mass, 0);
      if (staleRisk >= 0.09) continue;
      const positionDelta = objectivePotential(ctx, state, unit, to) - objectivePotential(ctx, state, unit, from);
      const riskDelta = robustThreat(ctx, state, unit, to) - robustThreat(ctx, state, unit, from);
      const failureRisk = moveFailureRisk(ctx, to);
      const quick = positionDelta - riskDelta * (UNIT_RISK[unit.type] ?? 4.5) - failureRisk * 150 - ACTION_COST;
      if (quick < -24) continue;
      output.push(candidate('move', {
        type: 'move', payload: { unitId: unit.id, q: to.q, r: to.r },
      }, quick, { unitId: unit.id, destination: to }));
    }
  }
}

function deployTypes(ctx, state) {
  const counts = {};
  for (const unit of ctx.own) counts[unit.type] = (counts[unit.type] ?? 0) + 1;
  const order = [];
  if ((counts.scout ?? 0) === 0) order.push('scout');
  if ((counts.ranger ?? 0) === 0) order.push('ranger');
  if ((counts.support ?? 0) === 0 && ctx.own.some(unit => (unit.hp ?? 0) < (unit.maxHp ?? 0) * 0.75)) order.push('support');
  order.push('infantry', 'ranger', 'heavy', 'scout');
  return [...new Set(order)].filter(type => Boolean(ctx.config.units?.[type]));
}

function generateDeployCandidates(ctx, state, output, deadline) {
  // Two deployments per plan is a search heuristic (not an engine rule); it keeps
  // the AP budget available for tactical actions while still allowing reinforcement.
  if (state.plannedDeploys >= 2) return;
  const origins = [];
  if (ctx.ownHq && ctx.canDeployFrom(ctx.ownHq)) origins.push(ctx.ownHq);
  for (const point of ctx.controlPoints) if (ctx.canDeployFrom(point)) origins.push(point);
  const usableOrigins = origins.filter(origin => {
    const discount = origin.kind ? ctx.config.balance?.controlPointTypes?.[origin.kind]?.deployDiscount ?? 0 : 0;
    return ctx.supplies - state.plannedSpend >= 0 && discount >= 0;
  });
  if (usableOrigins.length === 0) return;
  const types = deployTypes(ctx, state).slice(0, 3);
  for (const type of types) {
    if (performance.now() >= deadline) return;
    for (const origin of usableOrigins) {
      const cost = ctx.deployCost(type, origin);
      if (!finite(cost) || cost > ctx.supplies - state.plannedSpend) continue;
      for (const pos of neighbors(origin)) {
        if (performance.now() >= deadline) return;
        const cell = key(pos);
        if (!ctx.cells.has(cell) || ctx.terrain.get(cell) !== 'plain') continue;
        const currentlyOccupiedByAlly = [...state.positions.values()].some(ownPos => key(ownPos) === cell);
        if (state.claimed.has(cell) || currentlyOccupiedByAlly || ctx.enemyOccupied.has(cell) || ctx.hqOccupied.has(cell)) continue;
        if (ctx.beliefs.some(p => key(p) === cell && p.mass >= 0.12)) continue;
        const quick = 55 + (UNIT_VALUE[type] ?? 250) * 0.16 - cost * 0.08 - ACTION_COST;
        output.push(candidate('deploy', {
          type: 'deploy', payload: { unitType: type, fromId: origin.id, q: pos.q, r: pos.r },
        }, quick, {
          typeName: type, cost, destination: pos,
          deployment: {
            id: `${origin.id}:${type}:${cell}`, q: pos.q, r: pos.r,
            type, canCapture: ctx.config.units[type]?.canCapture === true,
            attackRange: ctx.config.units[type]?.attackRange ?? 0,
          },
        }));
      }
    }
  }
}

function generateCandidates(ctx, state, deadline) {
  const output = [];
  generateAttackCandidates(ctx, state, output, deadline);
  generateHealCandidates(ctx, state, output, deadline);
  generateMoveCandidates(ctx, state, output, deadline);
  generateDeployCandidates(ctx, state, output, deadline);
  output.sort((a, b) => {
    if (Math.abs(b.quickScore - a.quickScore) > 1e-9) return b.quickScore - a.quickScore;
    const pa = a.action.payload ?? {};
    const pb = b.action.payload ?? {};
    if (finite(pa.q) && finite(pa.r) && finite(pb.q) && finite(pb.r)) {
      const ta = ctx.frameOf({ q: pa.q, r: pa.r });
      const tb = ctx.frameOf({ q: pb.q, r: pb.r });
      if (ta.dot !== tb.dot) return tb.dot - ta.dot;
      if (ta.cross !== tb.cross) return ta.cross - tb.cross;
    }
    return 0;
  });
  return output.slice(0, MAX_BRANCH);
}

function applyCandidate(state, nextCandidate) {
  const next = {
    ...state,
    positions: new Map(state.positions),
    moved: new Set(state.moved),
    attacks: new Map(state.attacks),
    attackedAims: new Set(state.attackedAims),
    predictedDamage: new Map(state.predictedDamage),
    predictedHeal: new Map(state.predictedHeal),
    claimed: new Set(state.claimed),
    deployments: [...state.deployments],
    depth: state.depth + 1,
  };
  next.reward = state.reward - ACTION_COST;
  switch (nextCandidate.kind) {
    case 'attack':
      next.attacks.set(nextCandidate.attackerId, (next.attacks.get(nextCandidate.attackerId) ?? 0) + 1);
      next.attackedAims.add(nextCandidate.aimKey);
      next.reward += nextCandidate.scoreDelta ?? 0;
      for (const [id, damage] of nextCandidate.damageUpdates) {
        next.predictedDamage.set(id, (next.predictedDamage.get(id) ?? 0) + damage);
      }
      break;
    case 'heal':
      next.reward += nextCandidate.scoreDelta ?? 0;
      for (const [id, amount] of nextCandidate.heals) {
        next.predictedHeal.set(id, (next.predictedHeal.get(id) ?? 0) + amount);
      }
      break;
    case 'move':
      next.positions.set(nextCandidate.unitId, nextCandidate.destination);
      next.moved.add(nextCandidate.unitId);
      next.claimed.add(key(nextCandidate.destination));
      break;
    case 'deploy':
      next.plannedSpend += nextCandidate.cost;
      next.plannedDeploys++;
      next.claimed.add(key(nextCandidate.destination));
      next.deployments.push(nextCandidate.deployment);
      next.reward += 65 + (UNIT_VALUE[nextCandidate.typeName] ?? 250) * 0.12;
      break;
    default:
      break;
  }
  next.firstAction = state.firstAction ?? nextCandidate.action;
  return next;
}

function stateSignature(ctx, state) {
  const positions = ctx.own.map(unit => {
    const pos = unitPosition(state, unit);
    return `${pos.q},${pos.r}`;
  }).join(';');
  const attacks = [...state.attacks.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .map(([id, count]) => `${id}:${count}`).join(',');
  const moved = [...state.moved].sort().join(',');
  const aimed = [...state.attackedAims].sort().join(',');
  const healed = [...state.predictedHeal.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .map(([id, amount]) => `${id}:${Math.round(amount * 2)}`).join(',');
  const claimed = [...state.claimed].sort().join(',');
  const damage = [...state.predictedDamage.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([id, amount]) => `${id}:${Math.round(amount * 2)}`).join(',');
  const deploys = state.deployments.map(item => `${item.type}:${item.q},${item.r}`).join(';');
  return `${positions}|${attacks}|${moved}|${aimed}|${healed}|${claimed}|${damage}|${deploys}`;
}

function beamPlan(ctx, root, fallback, deadline) {
  let beam = [root];
  let best = null;
  let bestScore = -Infinity;
  const seenAtDepth = new Set();
  let expandedCount = 0;
  for (let depth = 0; depth < ctx.remainingAP && expandedCount < MAX_EXPANSIONS; depth++) {
    if (performance.now() >= deadline) break;
    const expanded = [];
    for (const node of beam) {
      if (performance.now() >= deadline) break;
      const options = depth === 0 && node === root && fallback.length
        ? fallback
        : generateCandidates(ctx, node, deadline);
      for (const option of options) {
        if (performance.now() >= deadline || expandedCount >= MAX_EXPANSIONS) break;
        const next = applyCandidate(node, option);
        expandedCount++;
        const score = evaluateState(ctx, next);
        next.score = score;
        if (score > bestScore) { bestScore = score; best = next; }
        expanded.push(next);
      }
    }
    if (expanded.length === 0) break;
    expanded.sort((a, b) => b.score - a.score);
    const nextBeam = [];
    seenAtDepth.clear();
    for (const node of expanded) {
      const signature = stateSignature(ctx, node);
      if (seenAtDepth.has(signature)) continue;
      seenAtDepth.add(signature);
      nextBeam.push(node);
      if (nextBeam.length >= BEAM_WIDTH) break;
    }
    beam = nextBeam;
  }
  return best?.firstAction ?? fallback[0]?.action ?? null;
}

function decideInternal(game, utils, ctxArg) {
  const startedAt = performance.now();
  const owner = ctxArg?.owner;
  if (!owner || game?.config?.mode !== 'fog' || game.phase !== 'active') return null;
  if (game.players && game.players[owner]?.status !== 'active') return null;
  if (!game.plan || (game.plan.committed ?? []).includes(owner)) return null;
  const budgetMs = clamp(ctxArg?.budgetMs ?? SOFT_BUDGET_MS, 12, SOFT_BUDGET_MS);
  const deadline = startedAt + budgetMs;
  const ctx = buildContext(game, owner, ctxArg, deadline);
  if (!ctx || ctx.remainingAP <= 0 || performance.now() >= deadline) return null;
  const root = createRoot(ctx);
  const fallback = generateCandidates(ctx, root, deadline);
  if (fallback.length === 0) return null;
  if (performance.now() >= deadline) return fallback[0].action;
  return beamPlan(ctx, root, fallback, deadline);
}

export default {
  name: 'fog-weaver',
  description: '迷雾+同时：残影概率信念、对手策略情景与限时联合队列束搜索',
  decide(game, utils, ctx) {
    return decideInternal(game, utils, ctx);
  },
};
