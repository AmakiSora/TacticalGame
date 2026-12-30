// Real-engine smoke integration for the fog-weaver patch.
// Run inside TacticalGame with the repository's supported Node 24 runtime.
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobby } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueHealAction, queueMoveAction,
} from '../../src/engine/planning.js';
import { fogProjectionFor, unitsForViewer } from '../../src/engine/fog.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error Built-in algorithm modules are ESM .mjs files.
import fogWeaver from '../../algorithms/builtin/fog-weaver.mjs';
// @ts-expect-error Utility library is an ESM .mjs file.
import * as utils from '../../algorithms/lib/game-utils.mjs';

loadMaps();

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGame(mapId: string, players: number, seed: number) {
  // Explicitly select the fog variant for multi-mode maps such as standoff.
  const game = createLobby(`fog-weaver-${mapId}-${seed}`, mapId, {
    maxPlayers: players, participate: true, playerName: 'A',
  }, 'fog');
  for (let index = 1; index < players; index++) {
    expect(addLobbyPlayer(game, `P${index}`)).not.toBeNull();
  }
  const started = startGame(game, new EventBus(), mulberry32(seed));
  expect(started.ok).toBe(true);
  return game;
}

// Same player-side projection shape used by fog-scout's real-engine tests.
function playerView(game: any, owner: string) {
  const turn = { ...game.turn };
  delete turn.resolvedRound;
  delete turn.skipGuard;
  const myQueue = (game.plan?.queues?.[owner] ?? []).map((action: any) => ({ ...action }));
  return {
    id: game.id, mapId: game.mapId, phase: game.phase, winner: game.winner,
    map: {
      grid: game.map.grid, orientation: game.map.orientation, radius: game.map.radius,
      terrainCells: game.map.terrainCells.map((cell: any) => ({ ...cell })),
      cells: game.cells.map((cell: any) => ({ ...cell })), id: game.mapId,
    },
    cells: game.cells.map((cell: any) => ({ ...cell })),
    units: unitsForViewer(game, owner).map((unit: any) => ({ ...unit })),
    headquarters: Object.fromEntries(
      Object.entries(game.headquarters).map(([id, hq]: [string, any]) => [id, { ...hq }]),
    ),
    controlPoints: (game.controlPoints ?? []).map((point: any) => ({ ...point })),
    players: Object.fromEntries(
      Object.entries(game.players).map(([id, player]: [string, any]) => [id, {
        status: player.status, name: player.name, turnOrder: player.turnOrder,
      }]),
    ),
    resources: structuredClone(game.resources), turn, config: game.config,
    plan: {
      queues: myQueue.length > 0 ? { [owner]: myQueue } : {},
      myQueue, committed: [...(game.plan?.committed ?? [])],
    },
    fog: fogProjectionFor(game, owner), artillery: null,
  };
}

function enqueue(game: any, owner: string, action: any) {
  const p = action.payload ?? {};
  switch (action.type) {
    case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    default: return { ok: false as const, code: 'unsupported_action' };
  }
}

async function playRounds(mapId: string, playerCount: number, seed: number, rounds: number) {
  const game = makeGame(mapId, playerCount, seed);
  const illegal: string[] = [];
  let actions = 0;
  const perSeat: Record<string, number> = {};
  let guard = 0;
  while (game.phase === 'active' && game.turn.roundNumber <= rounds && guard++ < rounds + 3) {
    const round = game.turn.roundNumber;
    const seats = [...game.turn.turnOrder];
    for (const seat of seats) {
      if (game.phase !== 'active' || game.turn.roundNumber !== round) break;
      if (game.players[seat]?.status !== 'active' || (game.plan?.committed ?? []).includes(seat)) continue;
      const limit = game.config.balance.actionsPerTurn;
      for (let step = 0; step < limit; step++) {
        const view = playerView(game, seat);
        const visibleCells = new Set(view.fog?.visibleCells ?? []);
        for (const unit of view.units) {
          if (unit.owner !== seat) expect(visibleCells.has(`${unit.q},${unit.r}`), `enemy ${unit.id} must be inside the player projection`).toBe(true);
        }
        for (const queueOwner of Object.keys(view.plan.queues ?? {})) {
          expect(queueOwner).toBe(seat);
        }
        const action = fogWeaver.decide(view, utils, { owner: seat });
        if (!action) break;
        const result = enqueue(game, seat, action);
        if (!result.ok) {
          illegal.push(`${seat}:${action.type}:${result.code ?? 'unknown'}`);
          break;
        }
        actions++;
        perSeat[seat] = (perSeat[seat] ?? 0) + 1;
      }
    }
    if (game.phase !== 'active' || game.turn.roundNumber !== round) continue;
    for (const seat of seats) {
      if (game.phase !== 'active' || game.turn.roundNumber !== round) break;
      if (game.players[seat]?.status !== 'active' || (game.plan?.committed ?? []).includes(seat)) continue;
      const committed = commitAndMaybeResolve(game, new EventBus(), seat);
      if (!committed.ok) illegal.push(`${seat}:commit:${committed.code ?? 'unknown'}`);
    }
  }
  return { illegal, actions, perSeat, roundsPlayed: game.turn.roundNumber, phase: game.phase };
}

describe('fog-weaver 真实引擎迷雾地图矩阵', () => {
  it.each([
    ['fog-harbor', 2],
    ['fog-paths', 2],
    ['fog-crossing', 3],
    ['trench-run', 2],
    ['dual-lanes', 2],
    ['standoff', 2],
    ['standoff', 3],
    ['standoff', 6],
  ] as const)('%s fog / %i 人：3 轮内所有座位只提交引擎接受的动作', async (mapId, players) => {
    const seed = 20261240 + players + mapId.length * 31;
    const result = await playRounds(mapId, players, seed, 3);
    expect(result.illegal).toEqual([]);
    expect(result.actions).toBeGreaterThan(0);
    expect(Object.keys(result.perSeat)).toHaveLength(players);
    for (const count of Object.values(result.perSeat)) expect(count).toBeGreaterThan(0);
  }, 120000);
});
