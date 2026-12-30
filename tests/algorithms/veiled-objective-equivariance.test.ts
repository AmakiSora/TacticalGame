// tests/algorithms/veiled-objective-equivariance.test.ts
// 帷筹算法的旋转/镜像等变与信息公平回归。
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobby } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { fogProjectionFor, unitsForViewer } from '../../src/engine/fog.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法模块为 ESM .mjs，无类型声明
import veiledObjective from '../../algorithms/builtin/veiled-objective.mjs';
// @ts-expect-error 工具库为 ESM .mjs，无类型声明
import * as utils from '../../algorithms/lib/game-utils.mjs';
import { enqueue, mulberry32, view } from './veiled-objective.test.js';

loadMaps();

interface Pos { q: number; r: number }
interface PlanStep { type: string; unit: string; q: number; r: number }

function rotate(pos: Pos, k: number): Pos {
  let { q, r } = pos;
  for (let i = 0; i < ((k % 6) + 6) % 6; i++) [q, r] = [0 - r, q + r];
  return { q, r };
}

function makeGame(mapId: string, players: number, seed: number) {
  const game = createLobby(`vo-equiv-${mapId}-${seed}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  });
  for (let i = 1; i < players; i++) expect(addLobbyPlayer(game, `P${i}`)).not.toBeNull();
  expect(startGame(game, new EventBus(), mulberry32(seed)).ok).toBe(true);
  return game;
}

function unitLabels(game: any): Map<string, string> {
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const unit of game.units ?? []) {
    const k = `${unit.owner}|${unit.type}`;
    const index = counts.get(k) ?? 0;
    counts.set(k, index + 1);
    labels.set(unit.id, `${unit.type}#${index}`);
  }
  return labels;
}

async function firstRoundPlan(game: any, seat: string) {
  const labels = unitLabels(game);
  const limit = game.config.balance?.actionsPerTurn ?? 5;
  const steps: PlanStep[] = [];
  for (let i = 0; i < limit; i++) {
    const action = await veiledObjective.decide(view(game, seat), utils, { owner: seat });
    if (!action) break;
    const result = enqueue(game, seat, action);
    expect(result.ok, `${seat} ${action.type} ${JSON.stringify(action.payload)}`).toBe(true);
    const p = action.payload;
    const unit = action.type === 'deploy'
      ? `${p.unitType}#deploy`
      : labels.get(p.unitId ?? p.attackerId ?? p.supportId) ?? '?';
    steps.push({ type: action.type, unit, q: p.q, r: p.r });
  }
  return steps;
}

function rotationBetween(game: any, fromSeat: string, toSeat: string): number | null {
  const a = game.headquarters[fromSeat];
  const b = game.headquarters[toSeat];
  for (let k = 1; k < 6; k++) {
    const r = rotate(a, k);
    if (r.q === b.q && r.r === b.r) return k;
  }
  return null;
}

function rotatedSteps(steps: PlanStep[], k: number): PlanStep[] {
  return steps.map(step => ({ ...step, ...rotate(step, k) }));
}

describe('veiled-objective 旋转等变', () => {
  it('fog-crossing 三座位首轮计划互为 120° 旋转像', async () => {
    const game = makeGame('fog-crossing', 3, 20261120);
    const [a, b, c] = game.turn.turnOrder;
    const planA = await firstRoundPlan(game, a);
    const planB = await firstRoundPlan(game, b);
    const planC = await firstRoundPlan(game, c);
    expect(planA.length).toBeGreaterThan(0);
    expect(planB.length).toBe(planA.length);
    expect(planC.length).toBe(planA.length);
    const kAB = rotationBetween(game, a, b)!;
    const kBC = rotationBetween(game, b, c)!;
    const kCA = rotationBetween(game, c, a)!;
    expect(rotatedSteps(planA, kAB)).toEqual(planB);
    expect(rotatedSteps(planB, kBC)).toEqual(planC);
    expect(rotatedSteps(planC, kCA)).toEqual(planA);
  }, 30000);

  it('fog-harbor 两座位首轮计划互为 180° 旋转像', async () => {
    const game = makeGame('fog-harbor', 2, 20261120);
    const [a, b] = game.turn.turnOrder;
    const planA = await firstRoundPlan(game, a);
    const planB = await firstRoundPlan(game, b);
    expect(planA.length).toBeGreaterThan(0);
    expect(planB.length).toBe(planA.length);
    expect(rotationBetween(game, a, b)).toBe(3);
    expect(rotatedSteps(planA, 3)).toEqual(planB);
    expect(rotatedSteps(planB, 3)).toEqual(planA);
  }, 30000);
});

describe('veiled-objective 视角公平', () => {
  it('玩家视角不含隐藏敌军与对手队列', async () => {
    const game = makeGame('fog-harbor', 2, 99);
    const seat = game.turn.turnOrder[0];
    const other = game.turn.turnOrder[1];
    game.plan.queues[other] = [{ id: 'secret', type: 'wait', payload: {} }];
    const snapshot = view(game, seat);
    const hidden = game.units.filter(u => u.owner === other && !snapshot.units.some((v: any) => v.id === u.id));
    expect(hidden.length).toBeGreaterThan(0);
    expect(snapshot.plan.queues[other]).toBeUndefined();
    expect(snapshot.plan.myQueue).toEqual([]);
    const action = await veiledObjective.decide(snapshot, utils, { owner: seat });
    expect(action).toBeTruthy();
  });
});

void unitsForViewer;
void fogProjectionFor;
