// 审计第 1、2 条回归：
// 1) 到达求解遗漏 path_blocked 时，依赖腾格的移动/部署会与未离开的单位叠格；
// 2) 锁定目标在更早步骤死亡后，锁定射击退化为格射击命中新占格者。
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../src/events/bus.js';
import { startGame } from '../../src/engine/engine.js';
import {
  queueAttackAction, queueDemolishAction, queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import { addLobbyPlayer, createLobby } from '../../src/state/store.js';
import type { GameState, PlayerId, Unit } from '../../src/types.js';

function createGame(mapId: string, players = 2): { game: GameState; bus: EventBus } {
  const bus = new EventBus();
  const game = createLobby(`${mapId}-arrival-lock-${Math.random().toString(36).slice(2, 8)}`, mapId, {
    maxPlayers: players,
    participate: true,
    playerName: 'A',
  });
  for (let i = 1; i < players; i++) expect(addLobbyPlayer(game, `P${i}`)).not.toBeNull();
  expect(startGame(game, bus, () => 0).ok).toBe(true);
  return { game, bus };
}

function place(unit: Unit, q: number, r: number): void {
  unit.q = q;
  unit.r = r;
}

function unitOf(game: GameState, owner: PlayerId, type: Unit['type']): Unit {
  const unit = game.units.find(u => u.owner === owner && u.type === type && u.alive);
  expect(unit, `${owner} 的 ${type}`).toBeTruthy();
  return unit!;
}

function commitAll(game: GameState, bus: EventBus, players: PlayerId[]): void {
  for (const player of players) expect(commitAndMaybeResolve(game, bus, player).ok).toBe(true);
}

function outcomes(game: GameState) {
  const resolved = game.events.find(e => e.type === 'round_resolved')!;
  return resolved.payload.results as Record<string, Array<{
    type: string; step: number; status: string; reason?: string; unitId?: string;
  }>>;
}

/**
 * mistpine 剧本（与 simultaneous-steps 的 path_blocked 用例同几何）：
 * A 的 heavy 第 1 步撞占位失败 → 第 2 步爆破被级联作废 → scout 第 3 步
 * 借投影拆除的移动 path_blocked，留在 (-7,4)。B 的动作对齐到第 3 步，
 * 试图进入 scout 原格 (-7,4)。
 */
function setupPathBlockedScout() {
  const { game, bus } = createGame('mistpine');
  const [a, b] = game.turn.turnOrder as [PlayerId, PlayerId];
  const heavy = unitOf(game, a, 'heavy');
  const infantry = unitOf(game, a, 'infantry');
  const scout = unitOf(game, a, 'scout');
  place(heavy, -8, 4);
  place(infantry, -6, 3);
  place(scout, -7, 4);
  expect(queueMoveAction(game, a, heavy.id, -6, 3).ok).toBe(true);
  expect(queueDemolishAction(game, a, heavy.id, -6, 4).ok).toBe(true);
  expect(queueMoveAction(game, a, scout.id, -4, 3).ok).toBe(true);
  expect(queueWaitAction(game, b).ok).toBe(true);
  expect(queueWaitAction(game, b).ok).toBe(true);
  return { game, bus, a, b, scout };
}

describe('arrival solving includes path_blocked (audit #1)', () => {
  it('fails a move into a cell whose occupant stays due to path_blocked, without stacking', () => {
    const { game, bus, a, b, scout } = setupPathBlockedScout();
    const entrant = unitOf(game, b, 'scout');
    place(entrant, -7, 3);
    expect(queueMoveAction(game, b, entrant.id, -7, 4).ok).toBe(true);

    commitAll(game, bus, [a, b]);

    expect(outcomes(game)[a]!.map(e => e.reason)).toEqual([
      'destination_occupied', 'previous_action_failed', 'path_blocked',
    ]);
    // scout 留在原格， entrant 依赖腾格失败、也留在原格，两单位不重合。
    expect([scout.q, scout.r]).toEqual([-7, 4]);
    expect(outcomes(game)[b]![2]).toMatchObject({ type: 'move', status: 'failed', reason: 'destination_occupied' });
    expect([entrant.q, entrant.r]).toEqual([-7, 3]);
    const aliveAtCell = game.units.filter(u => u.alive && u.q === -7 && u.r === 4);
    expect(aliveAtCell.map(u => u.id)).toEqual([scout.id]);
  });

  it('fails a deploy into a cell whose occupant stays due to path_blocked', () => {
    const { game, bus, a, b, scout } = setupPathBlockedScout();
    // 把 B 总部挪到 scout 原格旁，使部署到 (-7,4) 在计划期合法（依赖腾格）。
    const hqB = game.headquarters[b]!;
    hqB.q = -7;
    hqB.r = 3;
    game.resources[b]!.supplies = 999;
    // 计划期会拒绝部署到敌占格，这里直测结算器不变量（旧计划/重排后仍可能出现）：
    // 把部署动作直接塞进 B 的第 3 步队列。
    game.plan!.queues[b]!.push({
      id: 'deploy-into-vacating-cell', type: 'deploy', unitType: 'infantry', fromId: hqB.id, q: -7, r: 4,
    });

    commitAll(game, bus, [a, b]);

    expect([scout.q, scout.r]).toEqual([-7, 4]);
    expect(outcomes(game)[b]![2]).toMatchObject({ type: 'deploy', status: 'failed', reason: 'destination_occupied' });
    expect(game.events.some(e => e.type === 'deploy' && e.payload.owner === b)).toBe(false);
    const aliveAtCell = game.units.filter(u => u.alive && u.q === -7 && u.r === 4);
    expect(aliveAtCell.map(u => u.id)).toEqual([scout.id]);
  });
});

describe('locked shot never degrades to a cell shot (audit #2)', () => {
  it('misses when the locked target died earlier and another enemy moved into its cell', () => {
    const { game, bus } = createGame('standoff');
    const [a, b] = game.turn.turnOrder as [PlayerId, PlayerId];

    const target = unitOf(game, b, 'infantry');
    place(target, 0, 0);
    target.hp = 1;
    target.defense = 0;
    const replacement = unitOf(game, b, 'scout');
    place(replacement, 1, 0);
    const replacementHp = replacement.hp;

    // 第 1 步 A 的 scout 击杀锁定目标；第 2 步 B 的 replacement 移入原格，
    // A 的 ranger 同一步对原格开火（计划时锁定的是已死的 target）。
    const killer = unitOf(game, a, 'scout');
    place(killer, 0, 1);
    killer.attack = 999;
    const ranger = game.units.filter(u => u.owner === a && u.type === 'infantry')[0]!;
    ranger.type = 'ranger';
    ranger.attackRange = 3;
    place(ranger, 0, 2);

    expect(queueAttackAction(game, a, killer.id, 0, 0).ok).toBe(true);
    expect(queueAttackAction(game, a, ranger.id, 0, 0).ok).toBe(true);
    expect(queueWaitAction(game, b).ok).toBe(true);
    expect(queueMoveAction(game, b, replacement.id, 0, 0).ok).toBe(true);

    commitAll(game, bus, [a, b]);

    expect(target.alive).toBe(false);
    expect([replacement.q, replacement.r]).toEqual([0, 0]);
    // 新占格者不得被替代命中。
    expect(replacement.hp).toBe(replacementHp);
    const lockShot = game.events.filter(e => e.type === 'attack' && e.payload.attackerId === ranger.id);
    expect(lockShot).toHaveLength(1);
    expect(lockShot[0]!.payload).toMatchObject({
      hit: false, locked: true, targetId: target.id, damage: 0,
    });
    expect(outcomes(game)[a]![1]).toMatchObject({ type: 'attack', status: 'missed', reason: 'target_gone' });
  });
});
