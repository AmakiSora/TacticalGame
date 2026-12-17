// algorithms/lib/api-client.mjs
//
// REST API 客户端封装，提供类型安全的游戏操作接口

import { randomUUID } from 'node:crypto';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 可被外部取消信号打断的等待；取消时抛 code='aborted'。 */
function abortableSleep(ms, signal, makeAbortedError) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(makeAbortedError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// 可重试的网关类状态码：请求未必到达服务端，或服务端暂时不可用。
// POST 重试复用同一 Idempotency-Key，服务端已执行但响应丢失时不会重复生效。
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

/** 解析 Retry-After（秒数或 HTTP 日期），无法解析时返回 null。 */
function parseRetryAfterMs(value) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const dateMs = Date.parse(value);
  if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

/**
 * 游戏 REST API 客户端
 * 封装所有与游戏服务器的 HTTP 交互
 */
export class GameApiClient {
  /**
   * @param {string} baseUrl - API 基地址，如 http://localhost:3100
   * @param {string} gameId - 游戏 ID
   * @param {string} playerToken - 玩家 token
   * @param {object} options - 可选配置
   * @param {number} options.rateLimitRetryMs - 遇到 429 时的重试间隔基数（毫秒）
   * @param {number} options.retryBaseMs - 网络错误 / 502 / 503 / 504 的退避基数（毫秒）
   * @param {number} options.maxRetries - 最大重试次数
   * @param {number} options.timeoutMs - 单次请求整体超时（毫秒）；长轮询 waitForChange 按其等待时长自动放宽
   * @param {number} options.maxRetryElapsedMs - 单个逻辑请求含重试的总耗时上限（毫秒）
   * @param {AbortSignal} options.signal - 外部取消信号；触发后抛 code='aborted' 且不再重试
   */
  constructor(baseUrl, gameId, playerToken, options = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.gameId = gameId;
    this.playerToken = playerToken;
    this.rateLimitRetryMs = options.rateLimitRetryMs ?? 1500;
    this.retryBaseMs = options.retryBaseMs ?? 500;
    this.maxRetries = options.maxRetries ?? 3;
    this.timeoutMs = options.timeoutMs ?? 20000;
    this.maxRetryElapsedMs = options.maxRetryElapsedMs ?? 60000;
    this.signal = options.signal ?? null;
  }

  _abortedError(method, path, cause) {
    const error = new Error(`${method} ${path} aborted`);
    error.name = 'AbortError';
    error.code = 'aborted';
    if (cause) error.cause = cause;
    return error;
  }

  /**
   * 单次 fetch：合并外部取消信号与单请求超时。
   * 超时抛 code='request_timeout'（可重试）；外部取消抛 code='aborted'（不重试）。
   */
  async _fetchOnce(method, path, headers, body, timeoutMs) {
    if (this.signal?.aborted) throw this._abortedError(method, path);
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort(this.signal.reason);
    this.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      // body 读取同样受超时/取消约束，避免半开连接在 headers 后挂死。
      const text = await res.text();
      return { res, text };
    } catch (err) {
      if (this.signal?.aborted) throw this._abortedError(method, path, err);
      if (timedOut) {
        const error = new Error(`${method} ${path} timed out after ${timeoutMs}ms`);
        error.code = 'request_timeout';
        error.cause = err;
        throw error;
      }
      const error = new Error(`${method} ${path} network error: ${err?.message || err}`);
      error.code = 'network_error';
      error.cause = err;
      throw error;
    } finally {
      clearTimeout(timer);
      this.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  /**
   * 通用 HTTP 请求方法：429 / 502 / 503 / 504 与网络错误、超时按退避重试，
   * 尊重 Retry-After；同一逻辑动作的所有重试复用同一个幂等键。
   * @private
   */
  async _request(method, path, body, { timeoutMs = this.timeoutMs } = {}) {
    const idempotencyKey = method === 'GET' ? null : randomUUID();
    const startedAt = Date.now();
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const headers = {
        'X-Player-Token': this.playerToken,
      };
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }

      let res;
      let text;
      try {
        ({ res, text } = await this._fetchOnce(method, path, headers, body, timeoutMs));
      } catch (err) {
        // 外部取消不重试：调用方（runner）据 code='aborted' 退出且不提交计划。
        if (err.code === 'aborted' || attempt >= this.maxRetries) throw err;
        const wait = this.retryBaseMs * 2 ** attempt;
        if (Date.now() - startedAt + wait > this.maxRetryElapsedMs) throw err;
        await abortableSleep(wait, this.signal, () => this._abortedError(method, path));
        continue;
      }

      // 服务器正常返回 JSON；但代理/网关故障可能回 HTML 错误页，
      // 此时保留原始文本片段，避免 SyntaxError 掩盖真实状态码。
      let data;
      let parseFailed = false;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        parseFailed = true;
        data = { error: text.slice(0, 200) };
      }

      if (res.ok) {
        if (parseFailed) {
          const error = new Error(`${method} ${path} -> ${res.status} returned non-JSON response`);
          error.status = res.status;
          error.data = data;
          throw error;
        }
        return data;
      }

      const error = new Error(
        `${method} ${path} -> ${res.status}${data?.code ? ` ${data.code}` : ''}${data?.error ? `: ${data.error}` : ''}`
      );
      error.status = res.status;
      error.code = data?.code;
      error.data = data;

      if (!RETRYABLE_STATUSES.has(res.status) || attempt >= this.maxRetries) {
        throw error;
      }
      const base = res.status === 429 ? this.rateLimitRetryMs : this.retryBaseMs;
      const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
      const wait = retryAfterMs ?? base * (res.status === 429 ? attempt + 1 : 2 ** attempt);
      if (Date.now() - startedAt + wait > this.maxRetryElapsedMs) throw error;
      await abortableSleep(wait, this.signal, () => this._abortedError(method, path));
    }
  }

  /**
   * 获取完整游戏状态
   * @returns {Promise<object>} 游戏状态对象
   */
  async getState() {
    return this._request('GET', `/api/games/${this.gameId}`);
  }

  /**
   * 长轮询等待状态变化；超时返回 { changed: false }。
   * 旧服务器没有该端点时调用方回退到轮询。
   */
  async waitForChange(afterSeq, timeoutSeconds = 25) {
    return this._request(
      'GET',
      `/api/games/${this.gameId}/wait?afterSeq=${encodeURIComponent(afterSeq)}&timeout=${timeoutSeconds}`,
      undefined,
      // 长轮询本身就要等 timeoutSeconds，单请求超时必须放宽到其后。
      { timeoutMs: Math.max(this.timeoutMs, (timeoutSeconds + 10) * 1000) },
    );
  }

  /**
   * 攻击敌方单位或总部（standard 模式：按目标 id）
   * @param {string} attackerId - 攻击者单位 ID
   * @param {string} targetId - 目标单位或总部 ID
   * @returns {Promise<object>}
   */
  async attack(attackerId, targetId) {
    return this._request('POST', `/api/games/${this.gameId}/attack`, {
      attackerId,
      targetId,
    });
  }

  /**
   * 攻击瞄准格子（simultaneous/royale 模式：预测射击，命中结算时落在覆盖格上的敌人）
   * @param {string} attackerId - 攻击者单位 ID
   * @param {number} q - 瞄准格坐标 q
   * @param {number} r - 瞄准格坐标 r
   * @returns {Promise<object>}
   */
  async attackCell(attackerId, q, r) {
    return this._request('POST', `/api/games/${this.gameId}/attack`, {
      attackerId,
      q,
      r,
    });
  }

  /**
   * 移动单位
   * @param {string} unitId - 单位 ID
   * @param {number} q - 目标六边形坐标 q
   * @param {number} r - 目标六边形坐标 r
   * @returns {Promise<object>}
   */
  async move(unitId, q, r) {
    return this._request('POST', `/api/games/${this.gameId}/move`, {
      unitId,
      q,
      r,
    });
  }

  /**
   * 部署新单位
   * @param {string} unitType - 单位类型 (infantry, scout, heavy, ranger, support)
   * @param {string} fromId - 部署源 ID（总部或据点）
   * @param {number} q - 部署位置坐标 q
   * @param {number} r - 部署位置坐标 r
   * @returns {Promise<object>}
   */
  async deploy(unitType, fromId, q, r) {
    return this._request('POST', `/api/games/${this.gameId}/deploy`, {
      unitType,
      fromId,
      q,
      r,
    });
  }

  /**
   * 治疗友方单位（standard 模式：按目标 id）
   * @param {string} supportId - 支援单位 ID
   * @param {string} targetId - 目标友方单位 ID
   * @returns {Promise<object>}
   */
  async heal(supportId, targetId) {
    return this._request('POST', `/api/games/${this.gameId}/heal`, {
      supportId,
      targetId,
    });
  }

  /**
   * 治疗瞄准格子（simultaneous/royale 模式：结算时覆盖格上的受伤友方各自掷治疗量）
   * @param {string} supportId - 支援单位 ID
   * @param {number} q - 瞄准格坐标 q
   * @param {number} r - 瞄准格坐标 r
   * @returns {Promise<object>}
   */
  async healCell(supportId, q, r) {
    return this._request('POST', `/api/games/${this.gameId}/heal`, {
      supportId,
      q,
      r,
    });
  }

  /**
   * 爆破阻挡地形
   * @param {string} unitId - 重装单位 ID
   * @param {number} q - 目标地形坐标 q
   * @param {number} r - 目标地形坐标 r
   * @returns {Promise<object>}
   */
  async demolish(unitId, q, r) {
    return this._request('POST', `/api/games/${this.gameId}/demolish`, {
      unitId,
      q,
      r,
    });
  }

  /**
   * 待命（仅同时回合模式）：占 1 个行动点、不做任何事，
   * 用于把后续动作对齐到更晚的行动点。
   * @returns {Promise<object>}
   */
  async wait() {
    return this._request('POST', `/api/games/${this.gameId}/plan/wait`, {});
  }

  /**
   * 结束当前回合
   * @returns {Promise<object>}
   */
  async endTurn() {
    return this._request('POST', `/api/games/${this.gameId}/end-turn`, {});
  }
}
