import { describe, expect, it } from 'vitest';
import { createGameAndJoin, startTestServer } from '../helpers.js';
import { getCellOccupant, getTerrain, hexDistance } from '../../src/engine/validation.js';
import { globalStore } from '../../src/state/store.js';

describe('move error details over HTTP', () => {
  it('forwards the structured reason for a sequential move rejection', async () => {
    const app = await startTestServer();
    try {
      const { gameId, playerAToken } = await createGameAndJoin(app);
      const game = globalStore.get(gameId)!;
      const unit = game.units.find(candidate => candidate.owner === 'player_a' && candidate.alive)!;
      const target = game.cells.find(cell =>
        getTerrain(game, cell.q, cell.r) === 'plain' && !getCellOccupant(game, cell.q, cell.r)
        && hexDistance(unit, cell) > unit.moveRange)!;
      const distance = hexDistance(unit, target);
      const res = await app.inject({
        method: 'POST',
        url: `/api/games/${gameId}/move`,
        headers: { 'X-Player-Token': playerAToken },
        payload: { unitId: unit.id, q: target.q, r: target.r },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'invalid_move',
        details: { reason: 'out_of_range', moveRange: unit.moveRange, distance },
      });
      expect((res.json() as { error: string }).error).toContain('移动范围');
    } finally {
      await app.close();
    }
  });

  it('forwards the structured reason for a simultaneous plan-time move rejection', async () => {
    const app = await startTestServer();
    try {
      const createdRes = await app.inject({
        method: 'POST',
        url: '/api/games',
        payload: { mapId: 'standoff', maxPlayers: 2, playerName: 'A' },
      });
      expect(createdRes.statusCode).toBe(200);
      const created = createdRes.json() as {
        gameId: string;
        hostToken: string;
        player: { token: string };
      };
      const joinRes = await app.inject({
        method: 'POST',
        url: `/api/games/${created.gameId}/join`,
        payload: { name: 'B' },
      });
      expect(joinRes.statusCode).toBe(200);
      const startRes = await app.inject({
        method: 'POST',
        url: `/api/games/${created.gameId}/start`,
        headers: { 'X-Host-Token': created.hostToken },
      });
      expect(startRes.statusCode).toBe(200);
      const game = globalStore.get(created.gameId)!;
      const unit = game.units.find(candidate => candidate.owner === 'player_a' && candidate.alive)!;

      const res = await app.inject({
        method: 'POST',
        url: `/api/games/${created.gameId}/move`,
        headers: { 'X-Player-Token': created.player.token },
        payload: { unitId: unit.id, q: 999, r: 999 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({
        code: 'invalid_move',
        details: { reason: 'out_of_bounds' },
      });
      expect((res.json() as { error: string }).error).toContain('地图之外');
    } finally {
      await app.close();
    }
  });
});
