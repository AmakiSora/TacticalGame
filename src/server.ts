import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCompress from '@fastify/compress';
import fastifyCors from '@fastify/cors';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { loadMaps, mapCount } from './config/loader.js';
import { gamesRoutes } from './api/games.js';
import { controlTokenWarnings } from './api/controlAuth.js';
import { botsRoutes, launchRestoredBots } from './api/bots.js';
import { arenaEvalRoutes } from './api/arenaEval.js';
import { actionsRoutes } from './api/actions.js';
import { closeSseConnections, eventsRoutes } from './api/events.js';
import { waitRoutes } from './api/wait.js';
import { clearBotsForGame } from './api/bots.js';
import { globalEventBus } from './events/bus.js';
import { mapsRoutes } from './api/maps.js';
import { skillRoutes } from './api/skill.js';
import { recordsRoutes } from './api/records.js';
import { globalStore, maxLobbyGames } from './state/store.js';
import { retentionTtlsFromEnv } from './state/retention.js';
import { logger } from './utils/logger.js';
import { inc, observe, renderMetrics } from './utils/metrics.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// dev（tsx 跑 src/）托管源目录 public/；生产（node dist/server.js）托管 Vite 产物 dist-public/。
const PUBLIC_DIR = join(__dirname, '..', __dirname.replace(/\\/g, '/').endsWith('/dist') ? 'dist-public' : 'public');
const DEFAULT_PROTECTED_RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;

interface RuntimeConfig {
  host: string;
  port: number;
  trustProxy: boolean;
}

function readPort(value = process.env.PORT): number {
  if (!value) return 3100;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}

function parseBoolean(value: string | undefined, name: string): boolean {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error(`${name} must be "true" or "false"`);
}

function readProtectedRateLimit(value = process.env.TACTICAL_GAME_RATE_LIMIT): number {
  if (value === undefined || value === '') return DEFAULT_PROTECTED_RATE_LIMIT;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('TACTICAL_GAME_RATE_LIMIT must be a positive integer');
  }
  return limit;
}

export function readRuntimeConfig(): RuntimeConfig {
  return {
    host: process.env.HOST || '0.0.0.0',
    port: readPort(),
    trustProxy: parseBoolean(process.env.TRUST_PROXY, 'TRUST_PROXY'),
  };
}

export function isRateLimitedPath(method: string, url: string): boolean {
  if (method === 'GET' && /\/api\/games\/[^/]+\/events$/.test(url)) return true;
  // 高成本匿名读路径（审计 #17）：回放列表/详情、模型目录、竞技场参与者都会触发
  // 同步读文件/目录扫描，按同一预算限流（120/min/IP 足够正常浏览与轮询）。
  // 对局状态 GET 不在此列：agent 合法轮询频率高，且有 ETag/304 前置。
  if (method === 'GET' && (
    url === '/api/records' || url.startsWith('/api/records/')
    || url === '/api/rl/models' || url === '/api/arena/participants'
  )) return true;
  // 随机地图预览是 CPU 生成入口；没有理由绕过限流。
  if (method === 'POST' && url === '/api/maps/random/preview') return true;
  // 所有对局写接口（动作、计划、房主管理含 PUT host/seats、删除、加入/离开）统一覆盖。
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && /^\/api\/games(\/|$)/.test(url);
}

/**
 * 访问日志必须脱敏的字段。新增任何“令牌走查询串”的入口时，同步加到这里，
 * 否则 pino 会把完整 req.query 原样写进日志。
 */
export const LOG_REDACT_PATHS = [
  'req.headers.x-player-token', 'req.headers.x-host-token', 'req.headers.x-control-token',
  'req.headers.x-metrics-token', 'req.headers.x-spectator-token', 'req.headers.authorization',
  'req.query.token', 'req.query.spectatorToken',
] as const;

/**
 * URL 查询串脱敏：玩家 `token`、控制/指标 `access_token`、迷雾观战 `spectatorToken`。
 * `spectatorToken` 大小写不敏感，但保持 `token` 原行为（包括 access_token）。
 */
export function redactRequestUrl(url: string): string {
  return url.replace(/([?&](?:token|access_token|spectatorToken)=)[^&]*/gi, '$1[REDACTED]');
}

export interface BuildServerOptions {
  /** 测试用：让 pino 写入自定义流，便于断言脱敏后的真实日志。 */
  loggerStream?: NodeJS.WritableStream;
  /** 测试用：覆盖日志级别（默认沿用 LOG_LEVEL / NODE_ENV）。 */
  logLevel?: string;
}

export async function buildServer(options: BuildServerOptions = {}): Promise<FastifyInstance> {
  let ready = false;
  const production = process.env.NODE_ENV === 'production';
  const logLevel = options.logLevel || process.env.LOG_LEVEL || (production ? 'info' : 'warn');
  // The default protects a public server from accidental request floods.
  // Local RL experiments can explicitly raise it because one environment
  // step may issue several authenticated action requests per minute.
  const protectedRateLimit = readProtectedRateLimit();
  const requestCounts = new Map<string, { count: number; resetAt: number }>();

  loadMaps();
  await globalStore.loadFromDisk();
  const runtimeConfig = readRuntimeConfig();
  // 部署自检：trustProxy / 控制凭证 / 指标凭证的组合最容易配错成「控制接口对公网敞开」。
  for (const warning of controlTokenWarnings()) logger.warn(warning);
  // 大厅容量上限的取值在启动时就要校验，别等到第一个建房请求才炸。
  maxLobbyGames();
  const app = Fastify({
    logger: {
      level: logLevel,
      redact: {
        paths: [...LOG_REDACT_PATHS],
        censor: '[REDACTED]',
      },
      ...(options.loggerStream ? { stream: options.loggerStream } : {}),
      serializers: {
        // pino 默认 req serializer 会输出完整 req.url；控制 token/SSE token 允许走
        // 查询串，因此必须在这里按参数名脱敏，而不是只依赖上面的 redact 路径。
        // 同时记 peer（不可伪造的 socket 对端）与 claimed（客户端自称的 XFF），
        // 两者不一致就是「经过反代 / 有人在伪造转发头」，排障时一眼能看出来。
        req(request: {
          method?: string; url?: string; host?: string;
          headers?: Record<string, string | string[] | undefined>;
          socket?: { remotePort?: number; remoteAddress?: string };
        }) {
          const rawUrl = typeof request.url === 'string' ? request.url : '';
          const claimed = request.headers?.['x-forwarded-for'];
          return {
            method: request.method,
            url: redactRequestUrl(rawUrl),
            host: request.host,
            peer: request.socket?.remoteAddress,
            claimed: Array.isArray(claimed) ? claimed.join(',') : claimed,
            remotePort: request.socket?.remotePort,
          };
        },
      },
    },
    trustProxy: runtimeConfig.trustProxy,
    bodyLimit: 64 * 1024,
  });

  // Enable gzip/brotli compression for all responses (especially large JSON files)
  await app.register(fastifyCompress, {
    global: true,
    threshold: 1024, // Only compress responses > 1KB
    encodings: ['gzip', 'deflate', 'br'],
  });

  // Enable CORS for cross-origin requests (configurable via env)
  // 逐项 trim 并丢弃空段，避免 "a.com, b.com" 里带空格的源匹配失败。
  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);
  await app.register(fastifyCors, {
    origin: allowedOrigins.length > 0 ? allowedOrigins : false,
    credentials: true,
  });

  // 纵深防御（审计 #13）：页面 meta 之外，响应头也禁止把带令牌的 URL 带进 Referer。
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Referrer-Policy', 'no-referrer');
  });

  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?')[0]!;
    if (!isRateLimitedPath(req.method, url)) return;
    // 回放详情按 URL 模板归并到一个桶：否则每个 records/<id> 都是独立预算，轮换 id 即绕过。
    const bucketUrl = url.startsWith('/api/records/') ? '/api/records/:id' : url
      .replace(/\/api\/games\/[^/]+/, '/api/games/:id')
      .replace(/\/players\/[^/]+/, '/players/:playerId');
    const key = `${req.ip}:${req.method}:${bucketUrl}`;
    const now = Date.now();
    const entry = requestCounts.get(key);
    if (!entry || entry.resetAt <= now) {
      requestCounts.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
      // 固定窗口计数表必须有界：超过上限先清过期桶，再从最旧条目开始丢弃。
      if (requestCounts.size > 10_000) {
        for (const [bucketKey, bucket] of requestCounts) {
          if (bucket.resetAt <= now) requestCounts.delete(bucketKey);
          if (requestCounts.size <= 9_000) break;
        }
        while (requestCounts.size > 10_000) {
          const oldest = requestCounts.keys().next().value;
          if (oldest === undefined) break;
          requestCounts.delete(oldest);
        }
      }
      return;
    }
    entry.count += 1;
    if (entry.count > protectedRateLimit) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      reply.header('Retry-After', String(retryAfter));
      inc('tactical_rate_limited_total');
      reply.code(429).send({ error: '请求过于频繁，请稍后再试', code: 'rate_limit' });
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    // 路由模板而非原始 URL：避免把 gameId 等动态段带进指标标签。
    const route = req.routeOptions?.url ?? 'unknown';
    const labels = { method: req.method, route, status: String(reply.statusCode) };
    observe('tactical_http_duration_ms', reply.elapsedTime, labels);
    inc('tactical_http_requests_total', labels);
  });

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => {
    if (!ready) return reply.code(503).send({ status: 'starting' });
    // 磁盘队列积压时不能宣称 ready：探针应等到持久化能力恢复。
    if (globalStore.hasPendingWrites()) {
      return reply.code(503).send({ status: 'persisting' });
    }
    // 成功响应必须保持 CI smoke 精确断言的 {"status":"ready"}；降级时才附带 checks。
    const checks = {
      maps: mapCount() > 0 ? 'ok' : 'missing',
      persistence: globalStore.isPersistenceWritable() ? 'ok' : 'unwritable',
    };
    if (checks.maps !== 'ok' || checks.persistence !== 'ok') {
      return reply.code(503).send({ status: 'degraded', checks });
    }
    return { status: 'ready' };
  });
  app.get('/metrics', async (req, reply) => {
    const expected = process.env.METRICS_TOKEN?.trim();
    if (expected) {
      const header = req.headers['x-metrics-token'];
      const provided = typeof header === 'string'
        ? header
        : (typeof req.headers.authorization === 'string'
          ? req.headers.authorization.replace(/^Bearer\s+/i, '')
          : undefined);
      // 定长摘要后常量时间比较（审计 #18）：不同长度/数组头也走同一路径，不泄露前缀。
      const digest = (value: string) => createHash('sha256').update(value).digest();
      if (typeof provided !== 'string' || !timingSafeEqual(digest(provided), digest(expected))) {
        return reply.code(401).send({ error: '指标凭证无效', code: 'invalid_metrics_token' });
      }
    }
    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(renderMetrics());
  });
  const gameMutations = new Map<string, Promise<void>>();
  app.addHook('onRoute', route => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (!route.url.startsWith('/api/games/:id') || !methods.some(method => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method))) return;
    const handler = route.handler;
    route.handler = async function (req, reply) {
      const { id } = req.params as { id: string };
      const previous = gameMutations.get(id);
      let release!: () => void;
      const pending = new Promise<void>(resolve => { release = resolve; });
      gameMutations.set(id, pending);
      // await 落盘会让出事件循环，同局变更必须保持原有的串行执行顺序。
      await previous;
      try {
        return await handler.call(this, req, reply);
      } finally {
        release();
        if (gameMutations.get(id) === pending) gameMutations.delete(id);
      }
    };
  });

  await app.register(mapsRoutes);
  await app.register(gamesRoutes);
  // Bot 恢复只登记绑定；真实 spawn 要等 HTTP listen 成功，否则 runner 首请求会连接失败。
  await app.register(botsRoutes, { deferRestoreLaunch: true });
  await app.register(arenaEvalRoutes);
  await app.register(actionsRoutes);
  await app.register(eventsRoutes);
  await app.register(waitRoutes);
  await app.register(skillRoutes);
  await app.register(recordsRoutes);
  // 静态资源缓存策略（cacheControl: false 关闭默认的 public, max-age=0，
  // 否则它会在 setHeaders 之后再次写入并覆盖自定义值）：
  //  - /assets/*：Vite 产物，文件名含内容 hash，可永久缓存；
  //  - /icons/*：极少变化的图标，按天缓存；
  //  - HTML 与 /data/*.json（stats 脚本可重新生成）：no-cache，走协商缓存保证新鲜。
  await app.register(fastifyStatic, {
    root: PUBLIC_DIR,
    prefix: '/',
    cacheControl: false,
    setHeaders(res, filePath) {
      // filePath 为磁盘绝对路径；windows 下是反斜杠，统一成斜杠再判断。
      const normalized = filePath.replace(/\\/g, '/');
      if (normalized.includes('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (normalized.includes('/icons/')) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  });

  let retentionTimer: NodeJS.Timeout | undefined;
  let retentionRun: Promise<void> | undefined;
  // 生命周期 GC：lobby / 终局对局按最后活动时间归档并移除；active 不自动删除。
  if (!process.env.VITEST) {
    // 保留期解析收敛到 state/retention.ts 的纯函数（默认 2h / 3d，环境变量可覆盖）。
    const { lobbyTtlMs, gameOverTtlMs } = retentionTtlsFromEnv(process.env, message => logger.warn(message, { tag: 'game:retention' }));
    if (lobbyTtlMs > 0 || gameOverTtlMs > 0) {
      retentionTimer = setInterval(() => {
        if (retentionRun) return;
        retentionRun = globalStore.pruneInactive({ lobbyTtlMs, gameOverTtlMs })
          .then(removed => {
            for (const gameId of removed) {
              globalEventBus.clear(gameId);
              clearBotsForGame(gameId);
              closeSseConnections(gameId);
              app.log.info({ gameId }, 'archived and removed inactive game');
            }
          })
          .catch(err => app.log.error(err, 'failed to prune inactive games'))
          .finally(() => { retentionRun = undefined; });
      }, 10 * 60_000);
      retentionTimer.unref();
    }
  }

  ready = true;
  // 服务 close() 时强制落定一次全量 games.json（去抖窗口里关服务不该丢最后几次变更）。
  app.addHook('onClose', async () => {
    clearInterval(retentionTimer);
    await retentionRun;
    await globalStore.drain();
    try {
      await globalStore.flushNow();
    } catch (err) {
      logger.error('服务关闭时落盘 games.json 失败', err);
    }
  });
  return app;
}

const isMain = process.argv[1] !== undefined && (import.meta.url === pathToFileURL(resolve(process.argv[1])).href || import.meta.url.endsWith('/dist/server.js'));
if (isMain) {
  const config = readRuntimeConfig();
  buildServer()
    .then(async app => {
      let closing = false;
      const shutdown = (signal: string) => {
        if (closing) return;
        closing = true;
        app.log.info({ signal }, 'shutting down server');
        closeSseConnections();
        app.close()
          .then(() => process.exit(0))
          .catch(err => { app.log.error(err, 'failed to shut down cleanly'); process.exit(1); });
      };
      process.once('SIGTERM', () => shutdown('SIGTERM'));
      process.once('SIGINT', () => shutdown('SIGINT'));
      const addr = await app.listen({ port: config.port, host: config.host });
      launchRestoredBots(app.log, `http://127.0.0.1:${config.port}`);
      app.log.info({ addr, host: config.host, port: config.port }, 'Tactical Game server listening');
    })
    .catch(err => { logger.error('Server startup failed', err); process.exit(1); });
}
