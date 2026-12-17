// 审计第 3、4、5 条 API 回归：状态内嵌事件、非 SSE 补拉、SSE 历史帧
// 对 player / spectator / public 三种观者必须一致执行同一套投影：
// wait 只给本人；非本人无 step/actionsUsed/actionsRemaining；
// 第三方 unit_death 无 killer、隐藏攻击无 locked、隐藏爆破无 owner。
// 终局后 public 全量（无需观战令牌、带无效令牌仍全量不 401）。
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startTestServer } from '../helpers.js';
import { globalStore } from '../../src/state/store.js';
import { appendEvent } from '../../src/engine/events.js';
import { globalEventBus } from '../../src/events/bus.js';
import { closeSseConnections } from '../../src/api/events.js';
import {
  createFogGame, fetchFogState, installFogMap, restoreMaps, sseDataLines,
} from './fog-fixtures.js';

beforeAll(() => installFogMap());
afterAll(() => restoreMaps());

let app: FastifyInstance;

afterEach(async () => {
  closeSseConnections();
  for (const id of globalStore.list()) await globalStore.delete(id);
  if (app) await app.close();
});

type WireEvent = { seq: number; type: string; payload: Record<string, unknown> };

async function fetchEvents(gameId: string, headers: Record<string, string> = {}): Promise<WireEvent[]> {
  const res = await app.inject({ method: 'GET', url: `/api/games/${gameId}/events`, headers });
  expect(res.statusCode).toBe(200);
  return (res.json() as { events: WireEvent[] }).events;
}

async function fetchSse(gameId: string, headers: Record<string, string> = {}): Promise<WireEvent[]> {
  const res = await app.inject({
    method: 'GET',
    url: `/api/games/${gameId}/events?close=true`,
    headers: { accept: 'text/event-stream', ...headers },
  });
  expect(res.statusCode).toBe(200);
  return sseDataLines(res.body) as WireEvent[];
}

const QUEUE_FIELDS = ['step', 'actionsUsed', 'actionsRemaining'] as const;

/**
 * 三人 fog 局里摆位：A 的单位藏在 C 视野外，B 的单位站在 C 可见格，
 * 再经真实 appendEvent 固化 wait/attack/unit_death/demolish/move 五条事件。
 * 座位顺序由建房决定：seats[0]=player_a、seats[1]=player_b、seats[2]=player_c。
 */
async function fogGameWithLeakEvents() {
  app = await startTestServer();
  const fog = await createFogGame(app, 3);
  const game = globalStore.get(fog.gameId)!;
  const aUnit = game.units.find(u => u.owner === 'player_a')!;
  const bUnit = game.units.find(u => u.owner === 'player_b')!;
  const cUnit = game.units.find(u => u.owner === 'player_c')!;
  // 其余单位全部挪远，避免视野干扰；C 的单位改步兵（视野 2）站 (2,0)。
  for (const unit of game.units) {
    if (unit !== aUnit && unit !== bUnit && unit !== cUnit) { unit.q = -6; unit.r = 6; }
  }
  aUnit.type = 'ranger';
  aUnit.q = -3; aUnit.r = 0;
  bUnit.q = 0; bUnit.r = 0;
  cUnit.type = 'infantry';
  cUnit.q = 2; cUnit.r = 0;
  for (const hq of Object.values(game.headquarters)) { hq.q = -6; hq.r = -6; }
  game.stateVersion = (game.stateVersion ?? 0) + 1;

  const queue = { step: 2, actionsUsed: 2, actionsRemaining: 3 };
  appendEvent(game, globalEventBus, 'wait', {
    owner: 'player_a', actionId: 'leak-wait', roundNumber: 1, step: 1, actionsUsed: 1, actionsRemaining: 4,
  });
  appendEvent(game, globalEventBus, 'attack', {
    actionId: 'leak-attack', owner: 'player_a', attackerId: aUnit.id,
    q: 0, r: 0, hit: true, aimQ: 0, aimR: 0, shape: 'single', locked: true,
    targetId: bUnit.id, targetKind: 'unit', damage: 10, actualDamage: 10, targetHp: 0, ...queue,
  });
  appendEvent(game, globalEventBus, 'unit_death', {
    unitId: bUnit.id, owner: 'player_b', type: bUnit.type, q: 0, r: 0,
    cause: 'attack', killer: 'player_a', step: 2,
  });
  appendEvent(game, globalEventBus, 'demolish', {
    actionId: 'leak-demolish', owner: 'player_a', unitId: aUnit.id, q: 0, r: 0,
    fromTerrain: 'blocker', toTerrain: 'plain', ...queue,
  });
  appendEvent(game, globalEventBus, 'move', {
    actionId: 'leak-move', owner: 'player_a', unitId: aUnit.id,
    fromQ: -3, fromR: 0, toQ: 0, toR: 0, ...queue,
  });
  return { ...fog, game, aUnit, bUnit };
}

function expectLeakFreeForThirdParty(events: WireEvent[]): void {
  // wait 不出现；其余四条可见但无队列字段与隐藏身份字段。
  expect(events.some(e => e.type === 'wait')).toBe(false);
  for (const type of ['attack', 'unit_death', 'demolish', 'move']) {
    const event = events.find(e => e.payload.actionId === `leak-${type}` || e.type === type);
    expect(event, type).toBeTruthy();
    for (const field of QUEUE_FIELDS) expect(event!.payload).not.toHaveProperty(field);
  }
  const attack = events.find(e => e.type === 'attack')!;
  for (const field of ['attackerId', 'owner', 'locked', 'actionId']) {
    expect(attack.payload).not.toHaveProperty(field);
  }
  const death = events.find(e => e.type === 'unit_death')!;
  expect(death.payload).not.toHaveProperty('killer');
  const demolish = events.find(e => e.type === 'demolish')!;
  for (const field of ['owner', 'unitId', 'actionId']) {
    expect(demolish.payload).not.toHaveProperty(field);
  }
}

describe('fog projection leaks over HTTP (audit #3/#4/#5)', () => {
  it('applies the same redaction to state, event list and SSE for player/spectator/public', async () => {
    const { gameId, seats, spectatorToken } = await fogGameWithLeakEvents();
    const cHeaders = { 'x-player-token': seats[2]!.token };
    const aHeaders = { 'x-player-token': seats[0]!.token };
    const spectatorHeaders = { 'x-spectator-token': spectatorToken };

    // 第三方玩家 C：三种读取一致脱敏。
    const { body: stateC } = await fetchFogState(app, gameId, { player: seats[2]!.token });
    expectLeakFreeForThirdParty(stateC.events as WireEvent[]);
    expectLeakFreeForThirdParty(await fetchEvents(gameId, cHeaders));
    expectLeakFreeForThirdParty(await fetchSse(gameId, cHeaders));

    // 匿名 public：wait/attack/unit_death/demolish/move 全部不出现。
    const { body: statePublic } = await fetchFogState(app, gameId);
    for (const events of [statePublic.events as WireEvent[], await fetchEvents(gameId), await fetchSse(gameId)]) {
      for (const type of ['wait', 'attack', 'unit_death', 'demolish', 'move']) {
        expect(events.some(e => e.type === type), type).toBe(false);
      }
    }

    // 行动者 A 本人：wait 与队列字段保留。
    const eventsA = await fetchEvents(gameId, aHeaders);
    expect(eventsA.find(e => e.type === 'wait')!.payload).toMatchObject({ step: 1, actionsUsed: 1 });
    expect(eventsA.find(e => e.type === 'attack')!.payload)
      .toMatchObject({ locked: true, step: 2, actionsUsed: 2 });

    // 观战：全量，wait/killer/locked/step 都在。
    for (const events of [
      (await fetchFogState(app, gameId, { spectator: spectatorToken })).body.events as WireEvent[],
      await fetchEvents(gameId, spectatorHeaders),
      await fetchSse(gameId, spectatorHeaders),
    ]) {
      expect(events.find(e => e.type === 'wait')!.payload).toMatchObject({ owner: 'player_a', step: 1 });
      expect(events.find(e => e.type === 'attack')!.payload).toMatchObject({ locked: true, step: 2 });
      expect(events.find(e => e.type === 'unit_death')!.payload).toMatchObject({ killer: 'player_a', step: 2 });
      expect(events.find(e => e.type === 'demolish')!.payload).toMatchObject({ owner: 'player_a', step: 2 });
    }
  });

  it('terminal public gets the full log in state, event list and SSE, even with a bogus spectator token', async () => {
    const { gameId, game } = await fogGameWithLeakEvents();
    const adjudicated = await app.inject({ method: 'POST', url: `/api/games/${gameId}/force-adjudicate` });
    expect(adjudicated.statusCode).toBe(200);
    expect(game.phase).toBe('game_over');

    const bogus = { 'x-spectator-token': 'deadbeefdeadbeefdeadbeefdeadbeef' };
    const stateRes = await app.inject({ method: 'GET', url: `/api/games/${gameId}`, headers: bogus });
    expect(stateRes.statusCode).toBe(200);
    const stateEvents = (stateRes.json() as { events: WireEvent[] }).events;

    for (const events of [stateEvents, await fetchEvents(gameId, bogus), await fetchSse(gameId, bogus)]) {
      expect(events.map(e => e.seq)).toEqual(game.events.map(e => e.seq));
      expect(events.find(e => e.type === 'wait')!.payload).toMatchObject({ owner: 'player_a', step: 1 });
      expect(events.find(e => e.type === 'attack')!.payload).toMatchObject({ locked: true, step: 2 });
      expect(events.find(e => e.type === 'unit_death')!.payload).toMatchObject({ killer: 'player_a' });
    }
    // 无令牌同样全量。
    const anonymous = await fetchEvents(gameId);
    expect(anonymous.map(e => e.seq)).toEqual(game.events.map(e => e.seq));
  });
});
