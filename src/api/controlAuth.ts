// src/api/controlAuth.ts
import type { FastifyReply, FastifyRequest } from 'fastify';
import { safeEqual } from './auth.js';

/** 请求里出现任何一个转发头，就说明它大概率是反代转来的，不能当「本机控制台」。 */
const FORWARDING_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip'] as const;

function hasForwardingHeader(headers: FastifyRequest['headers'] | undefined): boolean {
  if (!headers) return false;
  for (const name of FORWARDING_HEADERS) {
    const value = headers[name];
    const text = Array.isArray(value) ? value.join(',') : value;
    if (typeof text === 'string' && text.trim() !== '') return true;
  }
  return false;
}

/**
 * 回环地址判定。IPv6 映射形式先剥 `::ffff:` 前缀，点分（127.0.0.1）与十六进制（7f00:1）
 * 两种写法都归一成点分再判；整段 127.0.0.0/8 都是 RFC 1122 回环。
 */
export function isLocalSocketAddress(address: string | null | undefined): boolean {
  if (typeof address !== 'string') return false;
  const normalized = address.trim().toLowerCase();
  if (!normalized) return false;
  let bare = normalized.startsWith('::ffff:') ? normalized.slice('::ffff:'.length) : normalized;
  // Node 正常情况下给点分形式；手工构造/某些平台会给 7f00:1 这种两段十六进制。
  const hextets = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare);
  if (hextets) {
    const hi = Number.parseInt(hextets[1]!, 16);
    const lo = Number.parseInt(hextets[2]!, 16);
    bare = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  if (bare === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}

/**
 * 连接对端的真实地址。**不要用 req.ip**：req.ip 在 trustProxy 下来自可被客户端伪造成任意值的
 * X-Forwarded-For，拿它判断「请求来自本机」等于把控制接口直接开放给公网。
 */
export function controlSocketAddressOf(req: FastifyRequest): string | null {
  const direct = req.socket?.remoteAddress;
  if (typeof direct === 'string' && direct) return direct;
  const raw = (req as unknown as { raw?: { socket?: { remoteAddress?: string } } }).raw;
  const fallback = raw?.socket?.remoteAddress;
  return typeof fallback === 'string' && fallback ? fallback : null;
}

/**
 * 「本机免令牌」的完整判据：**socket 对端是回环** 且 **不带任何转发头**。
 * 这一条与 TRUST_PROXY 取值无关——同机反代但忘了开 trustProxy 时，socket 同样是 127.0.0.1，
 * 只看 socket 会把反代转来的公网请求当成本机。
 * socket 地址缺失（unix socket / 已断连）一律按非本机处理（fail-closed）。
 */
export function isLocalSocketRequest(req: FastifyRequest): boolean {
  const address = controlSocketAddressOf(req);
  if (!address) return false;
  if (!isLocalSocketAddress(address)) return false;
  return !hasForwardingHeader(req.headers);
}

/** 从 Host 头 / Origin / Referer 里抽主机名（去端口、去 IPv6 方括号、小写）。 */
function hostnameOf(value: string | string[] | undefined): string | null {
  const text = Array.isArray(value) ? value[0] : value;
  if (typeof text !== 'string' || text.trim() === '') return null;
  let host = text.trim();
  // Origin/Referer 是完整 URL；Host 是 authority（localhost:3100 会被 URL 当 scheme 解析，
  // 必须按有没有 :// 分流）。
  try {
    host = new URL(host.includes('://') ? host : `http://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return host === '' ? null : host;
}

/**
 * 本机免令牌允许的 Host 白名单（审计 #11，防 DNS rebinding）：
 * 恶意网页把域名重绑定到 127.0.0.1 后 socket 仍是回环、无转发头，
 * 只看 socket 会放行；但浏览器发出的 Host/Origin 仍是攻击者域名。
 * 默认只认 localhost / *.localhost / 回环 IP；部署在局域网域名下时用
 * TACTICAL_GAME_CONTROL_ALLOWED_HOSTS（逗号分隔主机名）显式追加。
 */
function isAllowedControlHost(hostname: string | null): boolean {
  if (!hostname) return false;
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (isLocalSocketAddress(hostname)) return true;
  const configured = (process.env.TACTICAL_GAME_CONTROL_ALLOWED_HOSTS ?? '')
    .split(',')
    .map(entry => hostnameOf(entry.trim()))
    .filter((entry): entry is string => entry !== null);
  return configured.includes(hostname);
}

/**
 * 免令牌请求的来源校验：Host 必须在白名单内（缺失也拒绝，fail-closed），
 * Origin/Referer 若出现也必须落在白名单内（跨站页面借本机浏览器发请求时
 * Host 可能伪装成本地名，但 Origin 仍是攻击者站点）。
 */
export function isAllowedLocalControlOrigin(req: FastifyRequest): boolean {
  if (!isAllowedControlHost(hostnameOf(req.headers?.host))) return false;
  for (const name of ['origin', 'referer'] as const) {
    const value = req.headers?.[name];
    if (value === undefined) continue;
    if (!isAllowedControlHost(hostnameOf(value))) return false;
  }
  return true;
}

/** 空白配置等同于未设置：避免 `AUTO_CONTROL_TOKEN=" "` 把控制接口锁死或放开。 */
function configuredControlToken(): string | null {
  const raw = process.env.AUTO_CONTROL_TOKEN;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

/** 启动自检用：返回控制凭证本身的部署告警（不拦启动，只提醒）。 */
export function controlTokenWarnings(): string[] {
  const warnings: string[] = [];
  const trustProxy = process.env.TRUST_PROXY === 'true';
  const token = configuredControlToken();
  if (trustProxy && !token) {
    warnings.push('TRUST_PROXY=true 且未设置 AUTO_CONTROL_TOKEN：控制接口只接受不带转发头的本机请求，反代转来的请求一律 401。');
  }
  if (token && token.length < 16) {
    warnings.push('AUTO_CONTROL_TOKEN 长度小于 16，建议换成更长的随机串（控制接口可拉起训练子进程）。');
  }
  if (!process.env.METRICS_TOKEN?.trim()) {
    warnings.push('未设置 METRICS_TOKEN：/metrics 无鉴权开放，任何可达来源都能读取指标，请用防火墙/反代限制该路径或设置 METRICS_TOKEN。');
  }
  return warnings;
}

export function authorizeControlRequest(req: FastifyRequest, reply: FastifyReply): boolean {
  const configured = configuredControlToken();
  // 只收 X-Control-Token 头（审计 #13）：查询串会进地址栏/历史/反代日志，不再接受 ?token=。
  const headerToken = req.headers['x-control-token'];
  const supplied = typeof headerToken === 'string' ? headerToken : undefined;

  if (configured) {
    // 定长常量时间比较：避免按字符前缀泄露凭证。已设 token 时 Host/Origin 不参与判定。
    if (typeof supplied === 'string' && safeEqual(supplied, configured)) return true;
    reply.code(401).send({ error: '管理凭证无效', code: 'invalid_control_token' });
    return false;
  }

  if (isLocalSocketRequest(req) && isAllowedLocalControlOrigin(req)) return true;
  reply.code(401).send({ error: '远程管理需要服务端配置 AUTO_CONTROL_TOKEN', code: 'control_token_required' });
  return false;
}
