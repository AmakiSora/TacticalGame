import { describe, expect, it } from 'vitest';
// @ts-expect-error 单文件 ESM 策略
import mcts from '../../algorithms/builtin/mcts.mjs';

// 审计第 74 条：mcts 模拟随机源改走 ctx.rng（评估按 decisionSeed 播种），
// 不再用全局 Math.random——同种子同局面动作一致，换种子动作可变。

function seededRng(text: string): () => number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fixture() {
  const mine = [0, 1, 2].map(i => ({
    id: `m${i}`, owner: 'player_a', type: 'infantry', q: 0, r: i,
    hp: 100, maxHp: 100, attack: 34, defense: 0, attackRange: 3, cost: 50,
    hasActed: false, hasMoved: true, alive: true, canCapture: true,
  }));
  const foes = [0, 1, 2].map(i => ({
    id: `e${i}`, owner: 'player_b', type: 'infantry', q: 2, r: i,
    hp: [30, 55, 90][i], maxHp: 100, attack: 20, defense: 0, attackRange: 2,
    cost: [50, 80, 120][i], hasActed: false, hasMoved: false, alive: true,
  }));
  const game = {
    id: 'g1',
    turn: { currentPlayerId: 'player_a', roundNumber: 1 },
    units: [...mine, ...foes],
    headquarters: {
      player_a: { id: 'ha', owner: 'player_a', hp: 200, maxHp: 200, alive: true },
      player_b: { id: 'hb', owner: 'player_b', hp: 200, maxHp: 200, alive: true },
    },
    controlPoints: [],
    config: { units: {} },
  };
  const utils = {
    deployDecision: () => null,
    livingUnits: (s: any, o: string) => s.units.filter((u: any) => u.alive && u.owner === o),
    enemyTargets: (s: any, o: string) => s.units
      .filter((u: any) => u.alive && u.owner !== o)
      .map((u: any) => ({ kind: 'unit', entity: u })),
    actionsRemaining: () => 5,
    reachableCells: () => [],
    movementGoal: () => ({ q: 2, r: 1 }),
    hexDistance: (a: any, b: any) => Math.max(
      Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r)),
    enemySeats: () => ['player_b'],
  };
  return { game, utils };
}

describe('mcts decision seed (audit #74)', () => {
  it('same seeded rng gives the same action on the same state', async () => {
    const { game, utils } = fixture();
    const first = await mcts.decide(structuredClone(game), utils,
      { owner: 'player_a', rng: seededRng('seed-3') });
    const second = await mcts.decide(structuredClone(game), utils,
      { owner: 'player_a', rng: seededRng('seed-3') });
    expect(second).toEqual(first);
    expect(first?.type).toBe('attack');
  });

  it('different seeds can change the chosen action', async () => {
    const { game, utils } = fixture();
    const actions = new Set<string>();
    for (let i = 0; i < 24; i++) {
      const action = await mcts.decide(structuredClone(game), utils,
        { owner: 'player_a', rng: seededRng(`seed-${i}`) });
      actions.add(JSON.stringify(action));
    }
    expect(actions.size).toBeGreaterThan(1);
  });

  it('without ctx.rng it still decides deterministically (online fallback)', async () => {
    const { game, utils } = fixture();
    const first = await mcts.decide(structuredClone(game), utils, { owner: 'player_a' });
    const second = await mcts.decide(structuredClone(game), utils, { owner: 'player_a' });
    expect(second).toEqual(first);
  });
});
