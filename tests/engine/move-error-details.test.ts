import { describe, expect, it } from 'vitest';
import { EventBus } from '../../src/events/bus.js';
import { joinGame } from '../../src/engine/engine.js';
import { hexNeighbors } from '../../src/engine/hex.js';
import { queueMoveAction } from '../../src/engine/planning.js';
import { moveUnit } from '../../src/engine/units.js';
import {
  findReachableCells, findReachableCellsIgnoringUnits, getCellOccupant, getTerrain,
  hexDistance, isInBounds,
} from '../../src/engine/validation.js';
import { createInitialGame } from '../../src/state/store.js';
import type { GameState, PlayerId } from '../../src/types.js';

function sequentialSetup(): { game: GameState; bus: EventBus; unitId: string } {
  const game = createInitialGame('move-details');
  const bus = new EventBus();
  joinGame(game, bus, 'B');
  const unit = game.units.find(candidate => candidate.owner === 'player_a' && candidate.alive)!;
  return { game, bus, unitId: unit.id };
}

function simultaneousSetup(): { game: GameState; unitId: string } {
  const game = createInitialGame('move-details-simultaneous', 'standoff');
  const bus = new EventBus();
  joinGame(game, bus, 'B');
  const unit = game.units.find(candidate => candidate.owner === 'player_a' && candidate.alive)!;
  return { game, unitId: unit.id };
}

describe('move error details', () => {
  it('distinguishes the reasons a sequential destination is unreachable', () => {
    const { game, bus, unitId } = sequentialSetup();
    const owner: PlayerId = 'player_a';
    const unit = game.units.find(candidate => candidate.id === unitId)!;
    const reachable = findReachableCells(game, unit);
    const empty = (cell: { q: number; r: number }) => !getCellOccupant(game, cell.q, cell.r);

    expect(moveUnit(structuredClone(game), bus, owner, unitId, unit.q, unit.r))
      .toMatchObject({ ok: false, code: 'invalid_move', details: { reason: 'same_cell' } });

    const moved = structuredClone(game);
    moved.units.find(candidate => candidate.id === unitId)!.hasMoved = true;
    expect(moveUnit(moved, bus, owner, unitId, reachable[0]!.q, reachable[0]!.r))
      .toMatchObject({ ok: false, code: 'invalid_move', details: { reason: 'unit_already_moved' } });

    expect(moveUnit(structuredClone(game), bus, owner, unitId, 999, 999))
      .toMatchObject({ ok: false, code: 'invalid_move', details: { reason: 'out_of_bounds' } });

    const friendly = game.units.find(candidate =>
      candidate.id !== unitId && candidate.alive && candidate.owner === owner
      && hexDistance(unit, candidate) <= unit.moveRange)!;
    expect(moveUnit(structuredClone(game), bus, owner, unitId, friendly.q, friendly.r))
      .toMatchObject({
        ok: false,
        code: 'invalid_move',
        details: { reason: 'destination_occupied', occupant: 'unit', owner },
      });

    const far = game.cells.find(cell =>
      getTerrain(game, cell.q, cell.r) === 'plain' && empty(cell)
      && hexDistance(unit, cell) > unit.moveRange)!;
    const farDistance = hexDistance(unit, far);
    expect(moveUnit(structuredClone(game), bus, owner, unitId, far.q, far.r))
      .toMatchObject({
        ok: false,
        code: 'invalid_move',
        details: { reason: 'out_of_range', moveRange: unit.moveRange, distance: farDistance },
      });

    // 目标格为空地、直线距离在移动力内，但地形本身让它在移动力内不可达。
    const detour = game.cells.find(cell =>
      getTerrain(game, cell.q, cell.r) === 'plain' && empty(cell)
      && hexDistance(unit, cell) > 0 && hexDistance(unit, cell) <= unit.moveRange
      && !findReachableCellsIgnoringUnits(game, unit).some(pos => pos.q === cell.q && pos.r === cell.r))!;
    expect(moveUnit(structuredClone(game), bus, owner, unitId, detour.q, detour.r))
      .toMatchObject({
        ok: false,
        code: 'invalid_move',
        details: { reason: 'terrain_blocked', moveRange: unit.moveRange, distance: hexDistance(unit, detour) },
      });

    // 忽略占位时可达（地形本身允许），只有单位/总部挡住路径。
    const blockedByUnit = findReachableCellsIgnoringUnits(game, unit).find(cell =>
      empty(cell) && !reachable.some(pos => pos.q === cell.q && pos.r === cell.r))!;
    expect(moveUnit(structuredClone(game), bus, owner, unitId, blockedByUnit.q, blockedByUnit.r))
      .toMatchObject({
        ok: false,
        code: 'invalid_move',
        details: { reason: 'path_blocked', moveRange: unit.moveRange },
      });

    // 把目标格改为水域：目的地地形错误应直接返回具体地形。
    const terrainExample = game.cells.find(cell =>
      getTerrain(game, cell.q, cell.r) === 'plain' && hexNeighbors(cell).some(neighbor =>
        isInBounds(game, neighbor.q, neighbor.r)
        && getTerrain(game, neighbor.q, neighbor.r) === 'plain' && empty(neighbor)))!;
    const origin = hexNeighbors(terrainExample).find(neighbor =>
      isInBounds(game, neighbor.q, neighbor.r)
      && getTerrain(game, neighbor.q, neighbor.r) === 'plain' && empty(neighbor))!;
    const waterMove = structuredClone(game);
    const waterTarget = waterMove.cells.find(cell => cell.q === terrainExample.q && cell.r === terrainExample.r)!;
    waterTarget.terrain = 'water';
    const waterUnit = waterMove.units.find(candidate => candidate.id === unitId)!;
    waterUnit.q = origin.q;
    waterUnit.r = origin.r;
    expect(moveUnit(waterMove, bus, owner, unitId, terrainExample.q, terrainExample.r))
      .toMatchObject({
        ok: false,
        code: 'invalid_move',
        details: { reason: 'terrain_blocked', terrain: 'water' },
      });
  });

  it('returns unit_not_found and action_limit_reached with structured reasons', () => {
    const { game, bus, unitId } = sequentialSetup();
    const unit = game.units.find(candidate => candidate.id === unitId)!;
    const reachable = findReachableCells(game, unit);

    expect(moveUnit(structuredClone(game), bus, 'player_a', 'missing-unit', 0, 0))
      .toMatchObject({ ok: false, code: 'unit_not_found', details: { reason: 'unit_not_found' } });

    const spent = structuredClone(game);
    spent.turn.actionsUsed = spent.config.balance.actionsPerTurn;
    expect(moveUnit(spent, bus, 'player_a', unitId, reachable[0]!.q, reachable[0]!.r)).toMatchObject({
      ok: false,
      code: 'action_limit_reached',
      details: { reason: 'action_limit_reached', actionsPerTurn: spent.config.balance.actionsPerTurn },
    });
  });

  it('distinguishes simultaneous planning-time terrain, range and bounds failures', () => {
    const { game, unitId } = simultaneousSetup();
    const unit = game.units.find(candidate => candidate.id === unitId)!;

    expect(queueMoveAction(structuredClone(game), 'player_a', unitId, unit.q, unit.r))
      .toMatchObject({ ok: false, code: 'invalid_move', details: { reason: 'same_cell' } });

    expect(queueMoveAction(structuredClone(game), 'player_a', unitId, 999, 999))
      .toMatchObject({ ok: false, code: 'invalid_move', details: { reason: 'out_of_bounds' } });

    const far = game.cells.find(cell =>
      getTerrain(game, cell.q, cell.r) === 'plain' && hexDistance(unit, cell) > unit.moveRange)!;
    expect(queueMoveAction(structuredClone(game), 'player_a', unitId, far.q, far.r)).toMatchObject({
      ok: false,
      code: 'invalid_move',
      details: { reason: 'out_of_range', moveRange: unit.moveRange, distance: hexDistance(unit, far) },
    });

    const terrain = game.cells.find(cell => getTerrain(game, cell.q, cell.r) !== 'plain')!;
    const terrainKind = getTerrain(game, terrain.q, terrain.r);
    expect(queueMoveAction(structuredClone(game), 'player_a', unitId, terrain.q, terrain.r)).toMatchObject({
      ok: false,
      code: 'invalid_move',
      details: { reason: 'terrain_blocked', terrain: terrainKind },
    });
  });
});
