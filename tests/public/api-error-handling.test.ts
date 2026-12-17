// tests/public/api-error-handling.test.ts
// 审计第 50 条：玩家页（桌面/手机）API 封装统一捕获网络错误与非 JSON
// 响应，返回 { ok:false, status, data:{ error, code } } 受控结构，动作/
// 刷新失败有 toast 且保留旧状态，不产生 unhandledrejection。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, Script } from 'node:vm';
import { describe, expect, it } from 'vitest';

function read(publicPath: string): string {
  return readFileSync(join(process.cwd(), 'public', publicPath), 'utf-8');
}

type ApiResult = {
  ok: boolean;
  status: number;
  data: { error?: string; code?: string; [key: string]: unknown } | null;
  notModified?: boolean;
};
type PlayerApi = {
  post(path: string, body: unknown): Promise<ApiResult>;
  get(path: string): Promise<ApiResult>;
};

/** 从玩家页源码切出 apiRequest + API 封装，在 vm 里以假 fetch 运行。 */
function loadApi(file: string, fetchImpl: (path: string, init?: unknown) => Promise<unknown>): PlayerApi {
  const source = read(file);
  const start = source.indexOf('// 统一请求封装');
  const end = source.indexOf('async function loadMapList()');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const scope: Record<string, unknown> = { fetch: fetchImpl, myToken: 'tok' };
  createContext(scope);
  return new Script(`${source.slice(start, end)}\nAPI;`).runInContext(scope) as PlayerApi;
}

function fakeResponse(status: number, text: string) {
  return { status, ok: status >= 200 && status < 300, text: async () => text };
}

const PLAYER_CLIENTS = ['play.js', 'play-m.js'];

describe.each(PLAYER_CLIENTS)('%s API error handling (audit #50)', file => {
  it('returns parsed JSON on success and passes the player token', async () => {
    let seenInit: { headers?: Record<string, string> } | undefined;
    const api = loadApi(file, async (_path, init) => {
      seenInit = init as { headers?: Record<string, string> };
      return fakeResponse(200, JSON.stringify({ queued: true }));
    });
    await expect(api.post('/api/games/g1/move', {})).resolves.toEqual({
      ok: true,
      status: 200,
      data: { queued: true },
    });
    expect(seenInit?.headers?.['X-Player-Token']).toBe('tok');
  });

  it('converts a fetch rejection into a controlled network_error result', async () => {
    const api = loadApi(file, async () => {
      throw new TypeError('Failed to fetch');
    });
    const result = await api.post('/api/games/g1/end-turn', {});
    expect(result.ok).toBe(false);
    expect(result.status).toBe(0);
    expect(result.data?.code).toBe('network_error');
    expect(result.data?.error).toContain('网络不可用');
  });

  it('converts a 502 HTML error page into invalid_response with the HTTP status', async () => {
    const api = loadApi(file, async () => fakeResponse(502, '<html>Bad Gateway</html>'));
    const result = await api.get('/api/games/g1');
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(result.data?.code).toBe('invalid_response');
    expect(result.data?.error).toContain('HTTP 502');
  });

  it('converts a non-JSON 2xx body into invalid_response instead of throwing', async () => {
    const api = loadApi(file, async () => fakeResponse(200, '<html>gateway hiccup</html>'));
    const result = await api.get('/api/games/g1/events');
    expect(result).toMatchObject({ ok: false, status: 200 });
    expect(result.data?.code).toBe('invalid_response');
  });

  it('passes through server { error, code } failures unchanged', async () => {
    const api = loadApi(file, async () =>
      fakeResponse(503, JSON.stringify({ error: '落盘失败', code: 'persistence_degraded', applied: true })));
    const result = await api.post('/api/games/g1/move', {});
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(result.data).toMatchObject({ error: '落盘失败', code: 'persistence_degraded', applied: true });
  });

  it('keeps the 304 notModified contract and tolerates an empty 200 body', async () => {
    const api304 = loadApi(file, async () => fakeResponse(304, ''));
    await expect(api304.get('/api/games/g1')).resolves.toEqual({
      ok: true,
      status: 304,
      data: null,
      notModified: true,
    });
    const apiEmpty = loadApi(file, async () => fakeResponse(200, ''));
    await expect(apiEmpty.post('/api/games/g1/end-turn', {})).resolves.toEqual({
      ok: true,
      status: 200,
      data: {},
    });
  });

  it('refresh failure keeps old state and reports instead of claiming success', () => {
    const source = read(file);
    // loadFullState 在校验 events 前不重置 state，失败保留旧棋盘。
    expect(source).toContain('if (!ok || !Array.isArray(data?.events)) return false;');
    // 刷新按钮按 loadFullState 结果报成功/失败，不再无条件「状态已刷新」。
    expect(source).toContain("refreshed ? '状态已刷新' : '刷新失败，已保留当前状态，请检查网络后重试'");
    // apiAction 兜底 toast，动作失败有用户可见反馈。
    expect(source).toContain("toast('操作失败：网络不可用，请检查连接后重试', 'err');");
  });
});
