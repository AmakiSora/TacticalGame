// src/api/actions.ts
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { globalEventBus } from '../events/bus.js';
import { authenticate, statusForCode } from './auth.js';
import { moveUnit } from '../engine/units.js';
import { attackTarget, healTarget } from '../engine/combat.js';
import { deployUnit } from '../engine/deployment.js';
import { demolishTerrain } from '../engine/demolition.js';
import { endTurn } from '../engine/engine.js';
import { commitAndMaybeResolve } from '../engine/simultaneous.js';
import {
  clearPlanActions, queueAttackAction, queueDeployAction, queueDemolishAction,
  queueHealAction, queueMoveAction, queueWaitAction, reorderPlanActions, revokePlanAction,
} from '../engine/planning.js';
import type { Failure, Result } from '../engine/result.js';
import type { AuthContext } from './auth.js';
import type { GameState, IdempotencyRecord, PlayerId, UnitType } from '../types.js';
import { isSimultaneousTurn } from '../types.js';
import { globalStore } from '../state/store.js';
import { logger } from '../utils/logger.js';
import { inc, observe } from '../utils/metrics.js';

function badRequest(reply: FastifyReply, msg: string) {
  return reply.code(400).send({ error: msg, code: 'invalid_move' });
}

function actionError(result: Failure) {
  return {
    error: result.message,
    code: result.code,
    ...(result.details ? { details: result.details } : {}),
  };
}

export interface PersistenceDegradedOptions {
  /** 低基数动作名，进日志与指标标签（如 end-turn / join / host_skip_turn）。 */
  action?: string;
  /** 内存变更是否已生效；删除回滚类失败为 false。 */
  applied?: boolean;
  /** 随 503 一并返回的对账信息（如已占座的 player 凭证、gameId），避免客户端盲目重试。 */
  extra?: Record<string, unknown>;
}

/**
 * 写出统一的持久化降级响应（审计 #20/#35）：503 + persistence_degraded + applied + requestId，
 * 并落结构化日志（requestId/gameId/action/errno）与低基数指标，客户端拿到的 requestId
 * 必须能在日志里查到。动作与非动作写接口共用，避免各路由裸抛 500 诱发盲目重试。
 */
export function sendPersistenceDegraded(
  reply: FastifyReply,
  gameId: string,
  err: unknown,
  options: PersistenceDegradedOptions = {},
): void {
  const requestId = randomUUID();
  const action = options.action ?? 'unknown';
  const applied = options.applied ?? true;
  const errno = (err as NodeJS.ErrnoException | null)?.code;
  logger.error('持久化失败，返回 persistence_degraded', {
    tag: 'persistence:degraded',
    requestId,
    gameId,
    action,
    applied,
    ...(errno ? { errno } : {}),
    error: err instanceof Error ? err.message : String(err),
  });
  inc('tactical_persist_degraded_total', { action });
  reply.code(503).send({
    error: applied
      ? '状态已生效但持久化失败，请稍后重试或重新读取状态'
      : '持久化失败，操作未生效，请稍后重试',
    code: 'persistence_degraded',
    applied,
    requestId,
    ...options.extra,
  });
}

/**
 * 动作已改内存后持久化失败：明确告诉客户端“已生效但未落盘”，不要用 500 诱发盲目重试。
 * 幂等记录会保留 persisted=false，同键回放时补写快照。
 * 返回 false 表示已写出 503 响应。
 */
export async function persistWithDegraded(
  reply: FastifyReply,
  game: Parameters<typeof globalStore.persist>[0],
  options: PersistenceDegradedOptions = {},
): Promise<boolean> {
  try {
    await globalStore.persist(game);
    return true;
  } catch (err) {
    sendPersistenceDegraded(reply, game.id, err, options);
    return false;
  }
}

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX_KEYS = 100;

function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalValue(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function actionBodyHash(action: string, body: unknown): string {
  // 只用于比对，不对外暴露；用真哈希避免日志/调试输出里出现完整动作参数。
  return createHash('sha256').update(`${action}|${canonicalValue(body ?? null)}`).digest('hex');
}

function pruneIdempotency(records: NonNullable<AuthContext['game']['idempotency']>, now: number): void {
  for (const [key, record] of Object.entries(records)) {
    if (record.expiresAt <= now) delete records[key];
  }
  const keys = Object.keys(records);
  if (keys.length <= IDEMPOTENCY_MAX_KEYS) return;
  keys.sort((a, b) => records[a]!.expiresAt - records[b]!.expiresAt);
  for (const key of keys.slice(0, keys.length - IDEMPOTENCY_MAX_KEYS)) delete records[key];
}

/** 幂等键按玩家隔离：不同玩家可以用同一个原始键，互不冲突、互不回放。 */
export function scopedIdempotencyKey(player: string, key: string): string {
  return `${player}:${key}`;
}

export type ReplayLookup =
  | { response: unknown; record: IdempotencyRecord }
  | { conflict: true }
  | null;

export function findReplay(game: GameState, key: string, bodyHash: string): ReplayLookup {
  const records = game.idempotency ?? {};
  const existing = records[key];
  if (!existing) return null;
  if (existing.expiresAt <= Date.now()) {
    delete records[key];
    return null;
  }
  if (existing.bodyHash !== bodyHash) return { conflict: true };
  return { response: existing.response, record: existing };
}

/**
 * 幂等记录里的响应可能包含动作当时的 plan queue。重放时动作早已生效，
 * 队列可能被后续动作/撤回改变；把 queue 换成当前值，避免客户端被旧快照回滚。
 */
function replayWithCurrentQueue(game: GameState, player: PlayerId, response: unknown): unknown {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return response;
  const record = response as Record<string, unknown>;
  if (!Array.isArray(record.queue)) return response;
  return { ...record, queue: [...(game.plan?.queues[player] ?? [])] };
}

export function rememberAction(
  game: GameState, key: string, bodyHash: string, response: unknown,
): IdempotencyRecord {
  const records = game.idempotency ?? {};
  const now = Date.now();
  const record: IdempotencyRecord = {
    bodyHash,
    response,
    expiresAt: now + IDEMPOTENCY_TTL_MS,
    // 快照写出成功后才置 true；回放时发现 false 会补写一次。
    persisted: false,
  };
  records[key] = record;
  pruneIdempotency(records, now);
  game.idempotency = records;
  return record;
}

function isUnitType(value: unknown): value is UnitType {
  return value === 'infantry' || value === 'scout' || value === 'heavy' || value === 'ranger' || value === 'support';
}

/** 返回 false 表示已写出错误响应。 */
function basicGate(ctx: AuthContext, reply: FastifyReply): boolean {
  if (ctx.game.phase === 'game_over') {
    reply.code(statusForCode('game_over')).send({ error: '对局已结束', code: 'game_over' });
    return false;
  }
  if (ctx.game.phase !== 'active') {
    reply.code(statusForCode('game_not_started')).send({ error: '对局尚未开始', code: 'game_not_started' });
    return false;
  }
  if (ctx.game.players[ctx.player]?.status !== 'active') {
    reply.code(statusForCode('player_eliminated')).send({ error: '该玩家已被淘汰', code: 'player_eliminated' });
    return false;
  }
  return true;
}

/**
 * 动作端点统一入口。顺序模式走 sequentialAction（行为与历史版本完全一致）；
 * simultaneous 模式改走 planAction：动作入队而不执行，响应回显自己的计划队列。
 */
async function dispatchAction(
  req: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
  sequentialAction: (ctx: AuthContext) => Result<unknown>,
  planAction: (ctx: AuthContext) => Result<unknown>,
): Promise<unknown> {
  const ctx = authenticate(req, reply);
  if (!ctx) return;
  const action = req.url.split('?')[0]!.split('/').pop() ?? 'unknown';
  const mode = ctx.game.config.mode;
  const rawKey = req.headers['idempotency-key'];
  const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : null;
  if (idempotencyKey && idempotencyKey.length > 200) {
    return reply.code(400).send({ error: 'Idempotency-Key 不能超过 200 个字符', code: 'invalid_idempotency_key' });
  }
  const scopedKey = idempotencyKey ? scopedIdempotencyKey(ctx.player, idempotencyKey) : null;
  const bodyHash = scopedKey ? actionBodyHash(action, req.body) : null;
  // 幂等回放必须先于对局阶段/玩家状态门槛：动作本身可能已经触发终局，
  // 客户端丢响应后重试时如果先被 game_over 拦住，就再也拿不到首次响应。
  if (scopedKey && bodyHash) {
    const replay = findReplay(ctx.game, scopedKey, bodyHash);
    if (replay) {
      if ('conflict' in replay) {
        return reply.code(409).send({ error: '同一幂等键对应了不同的请求内容', code: 'idempotency_conflict' });
      }
      if (replay.record.persisted !== true) {
        if (!await persistWithDegraded(reply, ctx.game, { action })) return;
        replay.record.persisted = true;
      }
      reply.header('Idempotent-Replay', 'true');
      return replayWithCurrentQueue(ctx.game, ctx.player, replay.response);
    }
  }
  if (!basicGate(ctx, reply)) return;
  const remember = (response: unknown): IdempotencyRecord | null => (
    scopedKey && bodyHash ? rememberAction(ctx.game, scopedKey, bodyHash, response) : null
  );
  const started = Date.now();
  inc('tactical_action_total', { action, mode });
  try {
    if (isSimultaneousTurn(mode)) {
      if (ctx.game.plan?.committed.includes(ctx.player)) {
        inc('tactical_action_failed_total', { action, mode, code: 'not_your_turn' });
        return reply.code(statusForCode('not_your_turn')).send({ error: '本轮计划已提交', code: 'not_your_turn' });
      }
      const result = planAction(ctx);
      if (!result.ok) {
        inc('tactical_action_failed_total', { action, mode, code: result.code });
        return reply.code(statusForCode(result.code)).send(actionError(result));
      }
      const response = {
        ok: true,
        queued: result.data ?? null,
        queue: [...(ctx.game.plan?.queues[ctx.player] ?? [])],
      };
      const record = remember(response);
      if (!await persistWithDegraded(reply, ctx.game, { action })) return;
      if (record) record.persisted = true;
      return response;
    }
    if (ctx.game.turn.currentPlayerId !== ctx.player) {
      inc('tactical_action_failed_total', { action, mode, code: 'not_your_turn' });
      return reply.code(statusForCode('not_your_turn')).send({ error: '还没轮到你', code: 'not_your_turn' });
    }
    const result = sequentialAction(ctx);
    if (!result.ok) {
      inc('tactical_action_failed_total', { action, mode, code: result.code });
      return reply.code(statusForCode(result.code)).send(actionError(result));
    }
    const response = { ok: true };
    const record = remember(response);
    if (!await persistWithDegraded(reply, ctx.game, { action })) return;
    if (record) record.persisted = true;
    return response;
  } finally {
    observe('tactical_action_duration_ms', Date.now() - started, { action, mode });
  }
}

interface DeployBody { unitType: UnitType; fromId: string; q: number; r: number }
interface MoveBody { unitId: string; q: number; r: number }
interface AttackBody { attackerId: string; targetId: string; q: number; r: number }
interface HealBody { supportId: string; targetId: string; q: number; r: number }
interface DemolishBody { unitId: string; q: number; r: number }
interface RevokeBody { actionId: string }

export async function actionsRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { id: string }; Body: DeployBody }>('/api/games/:id/deploy', async (req, reply) => {
    const { unitType, fromId, q, r } = req.body || {};
    if (!isUnitType(unitType) || !fromId || typeof q !== 'number' || typeof r !== 'number') {
      return badRequest(reply, '需要提供 unitType、fromId、q、r');
    }
    return dispatchAction(req, reply,
      ({ game, player }) => deployUnit(game, globalEventBus, player, unitType, fromId, q, r),
      ({ game, player }) => queueDeployAction(game, player, unitType, fromId, q, r));
  });

  app.post<{ Params: { id: string }; Body: MoveBody }>('/api/games/:id/move', async (req, reply) => {
    const { unitId, q, r } = req.body || {};
    if (!unitId || typeof q !== 'number' || typeof r !== 'number') {
      return badRequest(reply, '需要提供 unitId、q、r');
    }
    return dispatchAction(req, reply,
      ({ game, player }) => moveUnit(game, globalEventBus, player, unitId, q, r),
      ({ game, player }) => queueMoveAction(game, player, unitId, q, r));
  });

  app.post<{ Params: { id: string }; Body: AttackBody }>('/api/games/:id/attack', async (req, reply) => {
    const { attackerId, targetId, q, r } = req.body || {};
    if (!attackerId) return badRequest(reply, '需要提供 attackerId');
    // 两种模式的请求体不同：顺序模式指定目标实体 targetId，
    // 同时模式改为指定目标格子 q/r（预测性开火，不要求格内有敌）。
    return dispatchAction(req, reply,
      ({ game, player }) => {
        if (!targetId) return { ok: false, code: 'invalid_move', message: '需要提供 attackerId 与 targetId' };
        return attackTarget(game, globalEventBus, player, attackerId, targetId);
      },
      ({ game, player }) => {
        if (typeof q !== 'number' || typeof r !== 'number') {
          return { ok: false, code: 'invalid_attack', message: '需要提供 attackerId、q、r' };
        }
        return queueAttackAction(game, player, attackerId, q, r);
      });
  });

  app.post<{ Params: { id: string }; Body: HealBody }>('/api/games/:id/heal', async (req, reply) => {
    const { supportId, targetId, q, r } = req.body || {};
    if (!supportId) return badRequest(reply, '需要提供 supportId');
    // 顺序模式指定友方单位 targetId；同时模式改为指定格子/方向 q/r（区域治疗）。
    return dispatchAction(req, reply,
      ({ game, player }) => {
        if (!targetId) return { ok: false, code: 'invalid_move', message: '需要提供 supportId 与 targetId' };
        return healTarget(game, globalEventBus, player, supportId, targetId);
      },
      ({ game, player }) => {
        if (typeof q !== 'number' || typeof r !== 'number') {
          return { ok: false, code: 'invalid_heal', message: '需要提供 supportId、q、r' };
        }
        return queueHealAction(game, player, supportId, q, r);
      });
  });

  app.post<{ Params: { id: string }; Body: DemolishBody }>('/api/games/:id/demolish', async (req, reply) => {
    const { unitId, q, r } = req.body || {};
    if (!unitId || typeof q !== 'number' || typeof r !== 'number') {
      return badRequest(reply, '需要提供 unitId、q、r');
    }
    return dispatchAction(req, reply,
      ({ game, player }) => demolishTerrain(game, globalEventBus, player, unitId, q, r),
      ({ game, player }) => queueDemolishAction(game, player, unitId, q, r));
  });

  // 待命：占 1 个行动点、不做任何事，用于把关键动作对齐到更晚的行动点。
  app.post<{ Params: { id: string } }>('/api/games/:id/plan/wait', async (req, reply) => {
    const ctx = authenticate(req, reply);
    if (!ctx) return;
    if (!isSimultaneousTurn(ctx.game)) {
      return reply.code(statusForCode('not_simultaneous_game')).send({ error: '该对局不是同时回合模式', code: 'not_simultaneous_game' });
    }
    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : null;
    if (idempotencyKey && idempotencyKey.length > 200) {
      return reply.code(400).send({ error: 'Idempotency-Key 不能超过 200 个字符', code: 'invalid_idempotency_key' });
    }
    const scopedKey = idempotencyKey ? scopedIdempotencyKey(ctx.player, idempotencyKey) : null;
    const bodyHash = scopedKey ? actionBodyHash('plan/wait', req.body) : null;
    if (scopedKey && bodyHash) {
      const replay = findReplay(ctx.game, scopedKey, bodyHash);
      if (replay) {
        if ('conflict' in replay) {
          return reply.code(409).send({ error: '同一幂等键对应了不同的请求内容', code: 'idempotency_conflict' });
        }
        if (replay.record.persisted !== true) {
          if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/wait' })) return;
          replay.record.persisted = true;
        }
        reply.header('Idempotent-Replay', 'true');
        return replayWithCurrentQueue(ctx.game, ctx.player, replay.response);
      }
    }
    if (!basicGate(ctx, reply)) return;
    const result = queueWaitAction(ctx.game, ctx.player);
    if (!result.ok) {
      return reply.code(statusForCode(result.code)).send({ error: result.message, code: result.code });
    }
    const response = {
      ok: true,
      queued: result.data,
      queue: [...(ctx.game.plan?.queues[ctx.player] ?? [])],
    };
    const record = scopedKey && bodyHash ? rememberAction(ctx.game, scopedKey, bodyHash, response) : null;
    if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/wait' })) return;
    if (record) record.persisted = true;
    return response;
  });

  // 原子重排：只接受当前队列的一个排列，非法顺序不会清空或改动原计划。
  app.post<{ Params: { id: string }; Body: { actionIds?: string[] } }>('/api/games/:id/plan/reorder', async (req, reply) => {
    const ctx = authenticate(req, reply);
    if (!ctx) return;
    if (!isSimultaneousTurn(ctx.game)) {
      return reply.code(statusForCode('not_simultaneous_game')).send({ error: '该对局不是同时回合模式', code: 'not_simultaneous_game' });
    }
    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : null;
    if (idempotencyKey && idempotencyKey.length > 200) {
      return reply.code(400).send({ error: 'Idempotency-Key 不能超过 200 个字符', code: 'invalid_idempotency_key' });
    }
    const scopedKey = idempotencyKey ? scopedIdempotencyKey(ctx.player, idempotencyKey) : null;
    const bodyHash = scopedKey ? actionBodyHash('plan/reorder', req.body) : null;
    if (scopedKey && bodyHash) {
      const replay = findReplay(ctx.game, scopedKey, bodyHash);
      if (replay) {
        if ('conflict' in replay) {
          return reply.code(409).send({ error: '同一幂等键对应了不同的请求内容', code: 'idempotency_conflict' });
        }
        if (replay.record.persisted !== true) {
          if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/reorder' })) return;
          replay.record.persisted = true;
        }
        reply.header('Idempotent-Replay', 'true');
        return replayWithCurrentQueue(ctx.game, ctx.player, replay.response);
      }
    }
    if (!basicGate(ctx, reply)) return;
    const actionIds = req.body?.actionIds;
    if (!Array.isArray(actionIds) || actionIds.some(id => typeof id !== 'string' || id.length === 0)) {
      return badRequest(reply, '需要提供 actionIds 数组');
    }
    const result = reorderPlanActions(ctx.game, ctx.player, actionIds);
    if (!result.ok) {
      return reply.code(statusForCode(result.code)).send({ error: result.message, code: result.code });
    }
    const response = { ok: true, queue: result.data };
    const record = scopedKey && bodyHash ? rememberAction(ctx.game, scopedKey, bodyHash, response) : null;
    if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/reorder' })) return;
    if (record) record.persisted = true;
    return response;
  });

  // 顺序模式 = 结束当前回合；simultaneous 模式 = 确认锁定本回合计划队列，
  // 当所有存活玩家都已确认时立即触发统一结算。
  app.post<{ Params: { id: string } }>('/api/games/:id/end-turn', async (req, reply) => {
    const ctx = authenticate(req, reply);
    if (!ctx) return;
    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : null;
    if (idempotencyKey && idempotencyKey.length > 200) {
      return reply.code(400).send({ error: 'Idempotency-Key 不能超过 200 个字符', code: 'invalid_idempotency_key' });
    }
    const scopedKey = idempotencyKey ? scopedIdempotencyKey(ctx.player, idempotencyKey) : null;
    const bodyHash = scopedKey ? actionBodyHash('end-turn', req.body) : null;
    if (scopedKey && bodyHash) {
      const replay = findReplay(ctx.game, scopedKey, bodyHash);
      if (replay) {
        if ('conflict' in replay) {
          return reply.code(409).send({ error: '同一幂等键对应了不同的请求内容', code: 'idempotency_conflict' });
        }
        if (replay.record.persisted !== true) {
          if (!await persistWithDegraded(reply, ctx.game, { action: 'end-turn' })) return;
          replay.record.persisted = true;
        }
        reply.header('Idempotent-Replay', 'true');
        return replayWithCurrentQueue(ctx.game, ctx.player, replay.response);
      }
    }
    if (!basicGate(ctx, reply)) return;
    const remember = (response: unknown): IdempotencyRecord | null => (
      scopedKey && bodyHash ? rememberAction(ctx.game, scopedKey, bodyHash, response) : null
    );
    if (isSimultaneousTurn(ctx.game)) {
      // 结算可能推进到下一轮；响应里的 roundNumber 必须指向本次确认/结算的回合。
      const roundNumber = ctx.game.turn.roundNumber;
      const result = commitAndMaybeResolve(ctx.game, globalEventBus, ctx.player);
      if (!result.ok) {
        return reply.code(statusForCode(result.code)).send({ error: result.message, code: result.code });
      }
      const response = {
        ok: true,
        committed: true,
        resolved: result.data ? result.data.resolved : false,
        roundNumber,
        phase: ctx.game.phase,
      };
      const record = remember(response);
      if (!await persistWithDegraded(reply, ctx.game, { action: 'end-turn' })) return;
      if (record) record.persisted = true;
      return response;
    }
    if (ctx.game.turn.currentPlayerId !== ctx.player) {
      return reply.code(statusForCode('not_your_turn')).send({ error: '还没轮到你', code: 'not_your_turn' });
    }
    const result = endTurn(ctx.game, globalEventBus, ctx.player);
    if (!result.ok) {
      return reply.code(statusForCode(result.code)).send({ error: result.message, code: result.code });
    }
    const response = { ok: true };
    const record = remember(response);
    if (!await persistWithDegraded(reply, ctx.game, { action: 'end-turn' })) return;
    if (record) record.persisted = true;
    return response;
  });

  app.post<{ Params: { id: string }; Body: RevokeBody }>('/api/games/:id/plan/revoke', async (req, reply) => {
    const ctx = authenticate(req, reply);
    if (!ctx) return;
    if (!isSimultaneousTurn(ctx.game)) {
      return reply.code(statusForCode('not_simultaneous_game')).send({ error: '该对局不是同时回合模式', code: 'not_simultaneous_game' });
    }
    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : null;
    if (idempotencyKey && idempotencyKey.length > 200) {
      return reply.code(400).send({ error: 'Idempotency-Key 不能超过 200 个字符', code: 'invalid_idempotency_key' });
    }
    const scopedKey = idempotencyKey ? scopedIdempotencyKey(ctx.player, idempotencyKey) : null;
    const bodyHash = scopedKey ? actionBodyHash('plan/revoke', req.body) : null;
    if (scopedKey && bodyHash) {
      const replay = findReplay(ctx.game, scopedKey, bodyHash);
      if (replay) {
        if ('conflict' in replay) {
          return reply.code(409).send({ error: '同一幂等键对应了不同的请求内容', code: 'idempotency_conflict' });
        }
        if (replay.record.persisted !== true) {
          if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/revoke' })) return;
          replay.record.persisted = true;
        }
        reply.header('Idempotent-Replay', 'true');
        return replayWithCurrentQueue(ctx.game, ctx.player, replay.response);
      }
    }
    if (!basicGate(ctx, reply)) return;
    const actionId = req.body?.actionId;
    if (typeof actionId !== 'string' || actionId.length === 0) {
      return badRequest(reply, '需要提供 actionId');
    }
    const result = revokePlanAction(ctx.game, ctx.player, actionId);
    if (!result.ok) {
      return reply.code(statusForCode(result.code)).send({ error: result.message, code: result.code });
    }
    const response = { ok: true, queue: result.data };
    const record = scopedKey && bodyHash ? rememberAction(ctx.game, scopedKey, bodyHash, response) : null;
    if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/revoke' })) return;
    if (record) record.persisted = true;
    return response;
  });

  app.post<{ Params: { id: string } }>('/api/games/:id/plan/clear', async (req, reply) => {
    const ctx = authenticate(req, reply);
    if (!ctx) return;
    if (!isSimultaneousTurn(ctx.game)) {
      return reply.code(statusForCode('not_simultaneous_game')).send({ error: '该对局不是同时回合模式', code: 'not_simultaneous_game' });
    }
    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : null;
    if (idempotencyKey && idempotencyKey.length > 200) {
      return reply.code(400).send({ error: 'Idempotency-Key 不能超过 200 个字符', code: 'invalid_idempotency_key' });
    }
    const scopedKey = idempotencyKey ? scopedIdempotencyKey(ctx.player, idempotencyKey) : null;
    const bodyHash = scopedKey ? actionBodyHash('plan/clear', req.body) : null;
    if (scopedKey && bodyHash) {
      const replay = findReplay(ctx.game, scopedKey, bodyHash);
      if (replay) {
        if ('conflict' in replay) {
          return reply.code(409).send({ error: '同一幂等键对应了不同的请求内容', code: 'idempotency_conflict' });
        }
        if (replay.record.persisted !== true) {
          if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/clear' })) return;
          replay.record.persisted = true;
        }
        reply.header('Idempotent-Replay', 'true');
        return replayWithCurrentQueue(ctx.game, ctx.player, replay.response);
      }
    }
    if (!basicGate(ctx, reply)) return;
    const result = clearPlanActions(ctx.game, ctx.player);
    if (!result.ok) {
      return reply.code(statusForCode(result.code)).send({ error: result.message, code: result.code });
    }
    const response = { ok: true, queue: result.data };
    const record = scopedKey && bodyHash ? rememberAction(ctx.game, scopedKey, bodyHash, response) : null;
    if (!await persistWithDegraded(reply, ctx.game, { action: 'plan/clear' })) return;
    if (record) record.persisted = true;
    return response;
  });
}
