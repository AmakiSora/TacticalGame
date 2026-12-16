// src/engine/validation.ts
import type { GameState, PlayerId, Position, Unit, Headquarters, TerrainType } from '../types.js';
import type { Failure, Result } from './result.js';
import { hexDistance, hexKey, hexNeighbors } from './hex.js';
import { cacheReachableText, getGameIndex } from './gameIndex.js';
import { kindAllowsDeploy } from './controlPoints.js';

export type Occupant =
  | { kind: 'unit'; entity: Unit }
  | { kind: 'headquarters'; entity: Headquarters };

export { hexDistance };

export function getTerrain(game: GameState, q: number, r: number): TerrainType {
  return getGameIndex(game).terrain.get(hexKey({ q, r })) ?? 'blocker';
}

export function isInBounds(game: GameState, q: number, r: number): boolean {
  return getGameIndex(game).cells.has(hexKey({ q, r }));
}

export function isPassable(game: GameState, q: number, r: number): boolean {
  return isInBounds(game, q, r) && getTerrain(game, q, r) === 'plain';
}

export function isDeployable(game: GameState, q: number, r: number): boolean {
  return isPassable(game, q, r) && getCellOccupant(game, q, r) === null;
}

export function getCellOccupant(game: GameState, q: number, r: number): Occupant | null {
  return getGameIndex(game).occupants.get(hexKey({ q, r })) ?? null;
}

export function terrainLabel(terrain: TerrainType): string {
  if (terrain === 'water') return '水域';
  if (terrain === 'blocker') return '障碍地形';
  return '平原';
}

/** 移动失败的统一返回：code 保持 invalid_move，details.reason 给出可编程判断的具体原因。 */
export function invalidMoveFailure(
  reason: string,
  message: string,
  extra: Record<string, unknown> = {},
): Failure {
  return { ok: false, code: 'invalid_move', message, details: { reason, ...extra } };
}

export function findReachableCells(game: GameState, unit: Unit): Position[] {
  const index = getGameIndex(game);
  const cacheKey = `${unit.id}:${unit.q},${unit.r}:${unit.moveRange}`;
  const cached = index.reachable.get(cacheKey);
  if (cached) return cached;

  const visited = new Set<string>([hexKey(unit)]);
  const result: Position[] = [];
  const queue: { pos: Position; distance: number }[] = [{ pos: { q: unit.q, r: unit.r }, distance: 0 }];

  for (let index2 = 0; index2 < queue.length; index2++) {
    const current = queue[index2];
    if (current.distance >= unit.moveRange) continue;
    for (const next of hexNeighbors(current.pos)) {
      const key = hexKey(next);
      if (visited.has(key)) continue;
      visited.add(key);
      if (!index.cells.has(key)) continue;
      if ((index.terrain.get(key) ?? 'blocker') !== 'plain') continue;
      if (index.occupants.has(key)) continue;
      result.push(next);
      queue.push({ pos: next, distance: current.distance + 1 });
    }
  }

  return cacheReachableText(index, cacheKey, result);
}

/** 只看地形与移动力的可达格（忽略所有占位）；仅在报错时用于区分地形/单位阻挡。 */
export function findReachableCellsIgnoringUnits(game: GameState, unit: Unit): Position[] {
  const index = getGameIndex(game);
  const visited = new Set<string>([hexKey(unit)]);
  const result: Position[] = [];
  const queue: { pos: Position; distance: number }[] = [{ pos: { q: unit.q, r: unit.r }, distance: 0 }];

  for (let index2 = 0; index2 < queue.length; index2++) {
    const current = queue[index2]!;
    if (current.distance >= unit.moveRange) continue;
    for (const next of hexNeighbors(current.pos)) {
      const key = hexKey(next);
      if (visited.has(key)) continue;
      visited.add(key);
      if (!index.cells.has(key)) continue;
      if ((index.terrain.get(key) ?? 'blocker') !== 'plain') continue;
      result.push(next);
      queue.push({ pos: next, distance: current.distance + 1 });
    }
  }
  return result;
}

export function findAdjacentDeployCell(game: GameState, origin: Position): Position | null {
  return hexNeighbors(origin).find(pos => isDeployable(game, pos.q, pos.r)) ?? null;
}

/**
 * 部署起点：己方存活总部（地图 `balance.deployFromHq: false` 时禁用）或己方据点，
 * 据点类型 `canDeploy: false` 的除外。deployment（standard 逐行动）与 planning
 * （simultaneous 计划期）共用同一份判定。
 */
export function deployOriginFor(game: GameState, owner: PlayerId, fromId: string): Position | null {
  const hq = game.headquarters[owner];
  if (hq?.id === fromId && hq.alive && game.config.balance.deployFromHq !== false) return hq;
  const point = game.controlPoints.find(p => p.id === fromId && p.owner === owner);
  if (!point) return null;
  return kindAllowsDeploy(game, point) ? point : null;
}

/**
 * Spend one action point on a unit. Each unit consumes at most one action per
 * turn: activating it (first move/attack/deploy/heal) costs a point, and any
 * further action by that same unit is free. Returns the limit-reached error
 * when the per-turn action budget is exhausted and the unit has not yet been
 * activated.
 */
export function consumeAction(game: GameState, unit: Unit): Result {
  if (unit.actionSpent) return { ok: true };
  const limit = game.config.balance.actionsPerTurn;
  if (game.turn.actionsUsed >= limit) {
    return {
      ok: false,
      code: 'action_limit_reached',
      message: `每回合最多行动 ${limit} 次`,
      details: { reason: 'action_limit_reached', actionsPerTurn: limit, actionsUsed: game.turn.actionsUsed },
    };
  }
  game.turn.actionsUsed += 1;
  const stats = game.players[unit.owner]?.stats;
  if (stats) stats.actionPointsUsed = (stats.actionPointsUsed ?? 0) + 1;
  unit.actionSpent = true;
  return { ok: true };
}

export function actionsRemaining(game: GameState): number {
  return Math.max(0, game.config.balance.actionsPerTurn - game.turn.actionsUsed);
}
