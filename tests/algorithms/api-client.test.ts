// tests/algorithms/api-client.test.ts
// 算法 AI 的 REST 客户端：非 JSON 响应不再抛裸 SyntaxError；429 / 502 / 503 /
// 504 与网络错误、超时按退避重试（同幂等键、尊重 Retry-After），外部取消
// 抛 code='aborted' 且不重试（审计第 71 条）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApiClient } from '../../algorithms/lib/api-client.mjs';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(text: string, status = 200): Response {
  return new Response(text, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GameApiClient response handling', () => {
  it('returns parsed JSON on success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: 1, units: [] })));
    const client = new GameApiClient('http://test', 'g1', 'token');
    const state = await client.getState();
    expect(state).toEqual({ ok: 1, units: [] });
  });

  it('throws a status-preserving error when a 2xx response is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('<html>gateway hiccup</html>')));
    const client = new GameApiClient('http://test', 'g1', 'token');
    await expect(client.getState()).rejects.toThrow(/returned non-JSON response/);
  });

  it('keeps the HTTP status when an error response is not JSON', async () => {
    const fetchMock = vi.fn(async () => textResponse('<html>502 Bad Gateway</html>', 502));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { retryBaseMs: 1, maxRetries: 2 });
    await expect(client.getState()).rejects.toMatchObject({ status: 502 });
    // 502 属可重试网关错误：重试耗尽后才抛出。
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('still retries 429 responses before giving up', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'too many requests' }, 429));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { rateLimitRetryMs: 1, maxRetries: 2 });
    await expect(client.getState()).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('recovers when a 429 is followed by a success', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'too many requests' }, 429))
      .mockResolvedValueOnce(jsonResponse({ phase: 'active' }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { rateLimitRetryMs: 1 });
    await expect(client.getState()).resolves.toEqual({ phase: 'active' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('GameApiClient retry / timeout / abort (audit #71)', () => {
  it('retries 503 then succeeds, reusing the same idempotency key', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'service unavailable' }, 503))
      .mockResolvedValueOnce(jsonResponse({ queued: true }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { retryBaseMs: 1 });
    await expect(client.move('u1', 1, 0)).resolves.toEqual({ queued: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const keys = fetchMock.mock.calls.map(call => call[1].headers['Idempotency-Key']);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('retries network errors then succeeds', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(new TypeError('socket hang up'))
      .mockResolvedValueOnce(jsonResponse({ phase: 'active' }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { retryBaseMs: 1 });
    await expect(client.getState()).resolves.toEqual({ phase: 'active' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry non-retryable 4xx errors', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'bad move', code: 'invalid_move' }, 400));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { retryBaseMs: 1 });
    await expect(client.move('u1', 1, 0)).rejects.toMatchObject({ status: 400, code: 'invalid_move' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('times out a hung request with a recognizable error', async () => {
    // 永不返回、只响应 abort 信号的假 fetch（半开连接）。
    const fetchMock = vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted by signal')), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { timeoutMs: 10, maxRetries: 0 });
    await expect(client.getState()).rejects.toMatchObject({ code: 'request_timeout' });
  });

  it('retries after a timeout and can still succeed', async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted by signal')), { once: true });
      }))
      .mockResolvedValueOnce(jsonResponse({ phase: 'active' }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', { timeoutMs: 10, retryBaseMs: 1 });
    await expect(client.getState()).resolves.toEqual({ phase: 'active' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('honors Retry-After over the default backoff', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'slow down' }), {
        status: 503,
        headers: { 'content-type': 'application/json', 'retry-after': '0' },
      }))
      .mockResolvedValueOnce(jsonResponse({ phase: 'active' }));
    vi.stubGlobal('fetch', fetchMock);
    // 默认退避基数拉到 60s：若不尊重 Retry-After: 0，本用例会超时。
    const client = new GameApiClient('http://test', 'g1', 'token', { retryBaseMs: 60000 });
    await expect(client.getState()).resolves.toEqual({ phase: 'active' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('external abort throws code=aborted and is not retried', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted by signal')), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', {
      retryBaseMs: 1,
      signal: controller.signal,
    });
    const pending = client.endTurn();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up when the total retry budget would be exceeded', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'service unavailable' }, 503));
    vi.stubGlobal('fetch', fetchMock);
    const client = new GameApiClient('http://test', 'g1', 'token', {
      retryBaseMs: 1000,
      maxRetryElapsedMs: 10,
    });
    await expect(client.getState()).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
