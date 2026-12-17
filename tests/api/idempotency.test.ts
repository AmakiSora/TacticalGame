import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { GameState } from '../../src/types.js';
import { createGameAndJoin, startTestServer } from '../helpers.js';
import { globalStore } from '../../src/state/store.js';
import { logger } from '../../src/utils/logger.js';
import { renderMetrics, resetMetrics } from '../../src/utils/metrics.js';

describe('action idempotency', () => {
  let app: FastifyInstance;

  afterEach(async () => {
    for (const id of globalStore.list()) await globalStore.delete(id);
    if (app) await app.close();
  });

  it('replays the first response for the same key and body', async () => {
    app = await startTestServer();
    const game = await createGameAndJoin(app);
    const key = 'idem-end-turn-1';

    const first = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
      payload: {},
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
      payload: {},
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replay']).toBe('true');
    // 回合只推进一次：第二次是回放，不是第二次 end-turn。
    expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_b');
  });

  it('replays the first response after the game has ended', async () => {
    app = await startTestServer();
    const game = await createGameAndJoin(app);
    const key = 'idem-after-game-over';

    const first = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
      payload: {},
    });
    expect(first.statusCode).toBe(200);

    // 动作之后对局结束：客户端丢响应重试时仍应拿到首次响应，而不是 409 game_over。
    const adjudicated = await app.inject({
      method: 'POST',
      url: `http://localhost/api/games/${game.gameId}/force-adjudicate`,
    });
    expect(adjudicated.statusCode).toBe(200);
    const eventCount = globalStore.get(game.gameId)!.events.length;

    const retry = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
      payload: {},
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.headers['idempotent-replay']).toBe('true');
    expect(globalStore.get(game.gameId)!.events).toHaveLength(eventCount);
  });

  it('keeps the same raw key independent per player', async () => {
    app = await startTestServer();
    const game = await createGameAndJoin(app);
    const key = 'shared-raw-key';

    const first = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
      payload: {},
    });
    expect(first.statusCode).toBe(200);
    expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_b');

    const second = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerBToken, 'idempotency-key': key },
      payload: {},
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replay']).toBeUndefined();
    // B 的结束回合真正执行，而不是回放 A 的响应。
    expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_a');
  });

  it('rejects the same key with a different body', async () => {
    app = await startTestServer();
    const game = await createGameAndJoin(app);
    const key = 'idem-end-turn-conflict';

    const first = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
      payload: {},
    });
    expect(first.statusCode).toBe(200);

    const conflict = await app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
      payload: { unexpected: true },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('idempotency_conflict');
  });

  it('waits for persistence, serializes same-game mutations and serves unrelated reads', async () => {
    app = await startTestServer();
    const game = await createGameAndJoin(app);
    const original = globalStore.persist.bind(globalStore);
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const persist = vi.spyOn(globalStore, 'persist').mockImplementationOnce(async state => {
      entered.resolve();
      await gate.promise;
      await original(state);
    });
    let completed = 0;
    const first = app.inject({
      method: 'POST', url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerAToken, 'idempotency-key': 'concurrent-a' }, payload: {},
    }).then(response => { completed++; return response; });
    await entered.promise;
    const second = app.inject({
      method: 'POST', url: `/api/games/${game.gameId}/end-turn`,
      headers: { 'x-player-token': game.playerBToken }, payload: {},
    }).then(response => { completed++; return response; });
    try {
      expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
      expect(completed).toBe(0);
      expect(persist).toHaveBeenCalledTimes(1);
      expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_b');
      gate.resolve();
      const responses = await Promise.all([first, second]);
      expect(responses.map(response => response.statusCode)).toEqual([200, 200]);
      expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_a');
      const replay = await app.inject({
        method: 'POST', url: `/api/games/${game.gameId}/end-turn`,
        headers: { 'x-player-token': game.playerAToken, 'idempotency-key': 'concurrent-a' }, payload: {},
      });
      expect(replay.headers['idempotent-replay']).toBe('true');
      expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_a');
    } finally {
      gate.resolve();
      await Promise.all([first, second]);
      persist.mockRestore();
    }
  });

  it('returns persistence_degraded when the state was applied but could not be flushed', async () => {
    app = await startTestServer();
    const game = await createGameAndJoin(app);
    resetMetrics();
    const logError = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const flush = vi.spyOn(globalStore, 'persist').mockRejectedValue(new Error('disk full'));
    try {
      const res = await app.inject({
        method: 'POST',
        url: `/api/games/${game.gameId}/end-turn`,
        headers: { 'x-player-token': game.playerAToken },
        payload: {},
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().code).toBe('persistence_degraded');
      expect(res.json().applied).toBe(true);
      expect(typeof res.json().requestId).toBe('string');
      expect(renderMetrics()).toContain('tactical_persist_degraded_total{action="end-turn"} 1');
      // requestId 必须能在结构化日志里找到（审计 #35），且带 gameId/action。
      const logged = logError.mock.calls.map(call => JSON.stringify(call)).join('\n');
      expect(logged).toContain(res.json().requestId);
      expect(logged).toContain(game.gameId);
      expect(logged).toContain('end-turn');
      // 内存状态已经生效；客户端可据此对账而不是盲目重试。
      expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_b');
    } finally {
      flush.mockRestore();
      logError.mockRestore();
    }
  });

  it('non-action write routes return persistence_degraded instead of a bare 500', async () => {
    app = await startTestServer();
    const createRes = await app.inject({ method: 'POST', url: '/api/games', payload: { playerName: 'A' } });
    const created = createRes.json() as { gameId: string; hostToken: string };
    const flush = vi.spyOn(globalStore, 'persist').mockRejectedValue(new Error('disk full'));
    try {
      const join = await app.inject({
        method: 'POST', url: `/api/games/${created.gameId}/join`, payload: { name: 'B' },
      });
      expect(join.statusCode).toBe(503);
      expect(join.json()).toMatchObject({ code: 'persistence_degraded', applied: true });
      expect(typeof join.json().requestId).toBe('string');
      // 已占座的玩家凭证随 degraded 响应返回，客户端不必盲目重试再占一座。
      expect(join.json().player.id).toBe('player_b');
      expect(typeof join.json().player.token).toBe('string');

      const start = await app.inject({
        method: 'POST', url: `/api/games/${created.gameId}/start`,
        headers: { 'x-host-token': created.hostToken },
      });
      expect(start.statusCode).toBe(503);
      expect(start.json()).toMatchObject({ code: 'persistence_degraded', applied: true });
      expect(globalStore.get(created.gameId)!.phase).toBe('active');
    } finally {
      flush.mockRestore();
    }
  });

  it('re-persists when replaying a record whose write previously failed', async () => {
    app = await startTestServer();
    const game = await createGameAndJoin(app);
    const key = 'idem-degraded-replay';
    const original = globalStore.persist.bind(globalStore);
    let calls = 0;
    let failing = true;
    const spy = vi.spyOn(globalStore, 'persist').mockImplementation(async (game: GameState) => {
      calls += 1;
      if (failing) throw new Error('disk full');
      await original(game);
    });
    try {
      const first = await app.inject({
        method: 'POST',
        url: `/api/games/${game.gameId}/end-turn`,
        headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
        payload: {},
      });
      expect(first.statusCode).toBe(503);
      expect(calls).toBe(1);
      expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_b');

      failing = false;
      const retry = await app.inject({
        method: 'POST',
        url: `/api/games/${game.gameId}/end-turn`,
        headers: { 'x-player-token': game.playerAToken, 'idempotency-key': key },
        payload: {},
      });
      expect(retry.statusCode).toBe(200);
      expect(retry.headers['idempotent-replay']).toBe('true');
      // 回放补写快照，而不是二次执行 end-turn。
      expect(calls).toBe(2);
      expect(globalStore.get(game.gameId)!.turn.currentPlayerId).toBe('player_b');
    } finally {
      spy.mockRestore();
    }
  });
});
