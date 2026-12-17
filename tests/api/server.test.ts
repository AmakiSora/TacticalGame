import { describe, expect, it } from 'vitest';
import { buildServer, readRuntimeConfig } from '../../src/server.js';

describe('production server configuration', () => {
  it('uses safe defaults for container deployment', () => {
    const originalPort = process.env.PORT;
    const originalHost = process.env.HOST;
    delete process.env.PORT;
    delete process.env.HOST;

    expect(readRuntimeConfig()).toMatchObject({ host: '0.0.0.0', port: 3100, trustProxy: false });

    process.env.PORT = '3123';
    expect(readRuntimeConfig()).toMatchObject({ port: 3123 });

    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;
    if (originalHost === undefined) delete process.env.HOST;
    else process.env.HOST = originalHost;
  });

  it('rejects invalid port values', () => {
    const originalPort = process.env.PORT;
    const originalTrustProxy = process.env.TRUST_PROXY;
    process.env.PORT = 'not-a-port';
    expect(() => readRuntimeConfig()).toThrow('PORT must be an integer');
    process.env.PORT = '3100';
    process.env.TRUST_PROXY = 'invalid';
    expect(() => readRuntimeConfig()).toThrow('TRUST_PROXY must be "true" or "false"');
    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;
    if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = originalTrustProxy;
  });

  it('serves liveness and readiness endpoints', async () => {
    const app = await buildServer();
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    const ready = await app.inject({ method: 'GET', url: '/readyz' });

    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: 'ready' });
    await app.close();
  });

  it('exposes Prometheus metrics and honors METRICS_TOKEN', async () => {
    const previous = process.env.METRICS_TOKEN;
    const app = await buildServer();
    try {
      const open = await app.inject({ method: 'GET', url: '/healthz' });
      expect(open.statusCode).toBe(200);
      const metrics = await app.inject({ method: 'GET', url: '/metrics' });
      expect(metrics.statusCode).toBe(200);
      expect(metrics.headers['content-type']).toContain('text/plain');
      expect(metrics.body).toContain('tactical_http_requests_total');

      process.env.METRICS_TOKEN = 'metrics-secret';
      const rejected = await app.inject({ method: 'GET', url: '/metrics' });
      expect(rejected.statusCode).toBe(401);
      const accepted = await app.inject({
        method: 'GET',
        url: '/metrics',
        headers: { 'x-metrics-token': 'metrics-secret' },
      });
      expect(accepted.statusCode).toBe(200);
    } finally {
      if (previous === undefined) delete process.env.METRICS_TOKEN;
      else process.env.METRICS_TOKEN = previous;
      await app.close();
    }
  });

  it('rejects wrong-length and Bearer metrics tokens correctly (#18)', async () => {
    const previous = process.env.METRICS_TOKEN;
    process.env.METRICS_TOKEN = 'metrics-secret';
    const app = await buildServer();
    try {
      for (const headers of [
        { 'x-metrics-token': 'x' },
        { 'x-metrics-token': 'metrics-secret-but-longer' },
        { authorization: 'Bearer wrong' },
      ]) {
        const res = await app.inject({ method: 'GET', url: '/metrics', headers });
        expect(res.statusCode).toBe(401);
      }
      const bearer = await app.inject({
        method: 'GET', url: '/metrics', headers: { authorization: 'Bearer metrics-secret' },
      });
      expect(bearer.statusCode).toBe(200);
    } finally {
      if (previous === undefined) delete process.env.METRICS_TOKEN;
      else process.env.METRICS_TOKEN = previous;
      await app.close();
    }
  });

  it('rate-limits PUT host seats like other game writes (#17)', async () => {
    const previous = process.env.TACTICAL_GAME_RATE_LIMIT;
    process.env.TACTICAL_GAME_RATE_LIMIT = '1';
    const app = await buildServer();
    try {
      const created = await app.inject({
        method: 'POST', url: '/api/games', payload: { maxPlayers: 2, participate: true, playerName: 'A' },
      });
      const { gameId, hostToken } = created.json() as { gameId: string; hostToken: string };
      await app.inject({ method: 'POST', url: `/api/games/${gameId}/join`, payload: { name: 'B' } });
      const put = () => app.inject({
        method: 'PUT',
        url: `/api/games/${gameId}/host/seats`,
        headers: { 'X-Host-Token': hostToken },
        payload: { order: ['player_a', 'player_b'] },
      });
      expect((await put()).statusCode).toBe(200);
      expect((await put()).statusCode).toBe(429);
    } finally {
      if (previous === undefined) delete process.env.TACTICAL_GAME_RATE_LIMIT;
      else process.env.TACTICAL_GAME_RATE_LIMIT = previous;
      await app.close();
    }
  });

  it('keeps different record ids in one rate-limit bucket', async () => {
    const previous = process.env.TACTICAL_GAME_RATE_LIMIT;
    process.env.TACTICAL_GAME_RATE_LIMIT = '1';
    const app = await buildServer();
    try {
      const first = await app.inject({ method: 'GET', url: '/api/records/V3/not-a-record-a.json' });
      const second = await app.inject({ method: 'GET', url: '/api/records/V3/not-a-record-b.json' });
      expect(first.statusCode).toBe(404);
      expect(second.statusCode).toBe(429);
    } finally {
      if (previous === undefined) delete process.env.TACTICAL_GAME_RATE_LIMIT;
      else process.env.TACTICAL_GAME_RATE_LIMIT = previous;
      await app.close();
    }
  });
});
