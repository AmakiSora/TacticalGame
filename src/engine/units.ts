// src/engine/units.ts
import type { GameState, PlayerId } from '../types.js';
import type { EventBus } from '../events/bus.js';
import type { Result } from './result.js';
import {
  findReachableCells, findReachableCellsIgnoringUnits, consumeAction, actionsRemaining,
  getCellOccupant, getTerrain, hexDistance, invalidMoveFailure, isInBounds, terrainLabel,
} from './validation.js';
import { getGameIndex } from './gameIndex.js';
import { appendEvent } from './events.js';

export function moveUnit(
  game: GameState,
  bus: EventBus,
  owner: PlayerId,
  unitId: string,
  q: number,
  r: number,
): Result {
  const unit = getGameIndex(game).unitById.get(unitId);
  if (!unit || unit.owner !== owner || !unit.alive) {
    return {
      ok: false,
      code: 'unit_not_found',
      message: '找不到该单位（不存在、不属于你或已阵亡）',
      details: { reason: 'unit_not_found' },
    };
  }
  if (unit.hasMoved) return invalidMoveFailure('unit_already_moved', '该单位本回合已经移动过');
  if (unit.q === q && unit.r === r) return invalidMoveFailure('same_cell', '目标格就是当前所在格');
  if (!isInBounds(game, q, r)) {
    return invalidMoveFailure('out_of_bounds', `目标格 (${q},${r}) 在地图之外`);
  }
  const terrain = getTerrain(game, q, r);
  if (terrain !== 'plain') {
    return invalidMoveFailure('terrain_blocked', `目标格是${terrainLabel(terrain)}，无法进入`, { terrain });
  }
  const occupant = getCellOccupant(game, q, r);
  if (occupant) {
    const kind = occupant.kind === 'headquarters' ? '总部' : '单位';
    const side = occupant.entity.owner === owner ? '我方' : '敌方';
    return invalidMoveFailure('destination_occupied', `目标格已被${side}${kind}占用`, {
      occupant: occupant.kind,
      owner: occupant.entity.owner,
    });
  }

  const reachable = findReachableCells(game, unit);
  if (!reachable.some(pos => pos.q === q && pos.r === r)) {
    const distance = hexDistance(unit, { q, r });
    if (distance > unit.moveRange) {
      return invalidMoveFailure(
        'out_of_range',
        `目标格超出该单位的移动范围（移动力 ${unit.moveRange}，距离 ${distance}）`,
        { moveRange: unit.moveRange, distance },
      );
    }
    if (findReachableCellsIgnoringUnits(game, unit).some(pos => pos.q === q && pos.r === r)) {
      return invalidMoveFailure(
        'path_blocked',
        `路径被单位或总部阻挡，无法在移动力 ${unit.moveRange} 内到达目标格`,
        { moveRange: unit.moveRange, distance },
      );
    }
    return invalidMoveFailure(
      'terrain_blocked',
      `路径被地形阻挡，无法在移动力 ${unit.moveRange} 内到达目标格`,
      { moveRange: unit.moveRange, distance },
    );
  }

  const spent = consumeAction(game, unit);
  if (!spent.ok) return spent;

  const fromQ = unit.q;
  const fromR = unit.r;
  unit.q = q;
  unit.r = r;
  unit.hasMoved = true;
  appendEvent(game, bus, 'move', {
    unitId: unit.id, owner, fromQ, fromR, toQ: q, toR: r,
    actionsUsed: game.turn.actionsUsed, actionsRemaining: actionsRemaining(game),
  });
  return { ok: true };
}
