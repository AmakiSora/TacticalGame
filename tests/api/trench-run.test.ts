import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { getMapConfig, getMapConfigForMode, loadMaps } from '../../src/config/loader.js';
import { artilleryStateForRound } from '../../src/engine/artillery.js';
import { globalStore } from '../../src/state/store.js';
import type { PlayerId } from '../../src/types.js';
import { startTestServer } from '../helpers.js';

const hexDist = (aq: number, ar: number, bq: number, br: number) => {
  const q = aq - bq, r = ar - br;
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
};
const ringOf = (q: number, r: number) => Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));

async function createStartedLobby(app: FastifyInstance, maxPlayers: number, mode?: string) {
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/games',
    payload: { mapId: 'trench-run', maxPlayers, participate: true, playerName: 'P1', ...(mode ? { mode } : {}) },
  });
  expect(createRes.statusCode).toBe(200);
  const created = createRes.json() as { gameId: string; hostToken: string; player: { id: PlayerId; token: string } };
  const tokens: Record<PlayerId, string> = { [created.player.id]: created.player.token };
  let seat = 2;
  while (Object.keys(tokens).length < maxPlayers) {
    const joinRes = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/join`,
      payload: { name: `P${seat}` },
    });
    expect(joinRes.statusCode).toBe(200);
    const joined = joinRes.json() as { player: { id: PlayerId; token: string } };
    tokens[joined.player.id] = joined.player.token;
    seat += 1;
  }
  const startRes = await app.inject({
    method: 'POST',
    url: `/api/games/${created.gameId}/start`,
    headers: { 'X-Host-Token': created.hostToken },
  });
  expect(startRes.statusCode).toBe(200);
  return { gameId: created.gameId, hostToken: created.hostToken, tokens };
}

async function getState(app: FastifyInstance, gameId: string, token: string) {
  const res = await app.inject({ method: 'GET', url: `/api/games/${gameId}`, headers: { 'X-Player-Token': token } });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function endTurn(app: FastifyInstance, gameId: string, token: string) {
  return app.inject({ method: 'POST', url: `/api/games/${gameId}/end-turn`, headers: { 'X-Player-Token': token } });
}

describe('歼灭地图「战壕」trench-run', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    for (const id of globalStore.list()) await globalStore.delete(id);
    if (app) await app.close();
    app = undefined;
  });

  it('地形与配置：83 格长廊（含两条对角侧路）、8 段障碍、8 据点、2 出生槽，仅支持双人', () => {
    loadMaps();
    const cfg = getMapConfig('trench-run')!;
    expect(cfg.mode).toBe('annihilation');
    expect(cfg.radius).toBe(8);
    expect(cfg.playableCells).toHaveLength(83);
    expect(cfg.terrainCells).toHaveLength(8);
    expect(cfg.controlPoints).toHaveLength(8);
    expect(cfg.controlPoints.filter(p => p.kind === 'forward_base')).toHaveLength(2);
    expect(cfg.spawnSlots).toHaveLength(2);
    expect(cfg.supportedPlayerCounts).toEqual([2]);
    expect(cfg.balance.maxTurns).toBe(22);
    // 先手贴目：本图显式声明后手第一次行动前拿 12 补给（= 旧口径的一跳开局收入）。
    expect(cfg.balance.komi).toEqual({ supplies: 12 });
    // 长廊必须横穿圆心，且每一环都有立足地（两端先没、中段最后）
    expect(cfg.playableCells.filter(c => c.q === 0 && c.r === 0)).toHaveLength(1);
    for (let d = 0; d <= 8; d++) {
      const standable = cfg.playableCells.filter(c => ringOf(c.q, c.r) === d)
        .filter(c => !cfg.terrainCells.some(t => t.q === c.q && t.r === c.r));
      expect(standable.length, `第 ${d} 环可站格`).toBeGreaterThan(0);
    }
  });

  it('出生槽：两槽 180° 对称、HQ 与绑定基地相邻、开局兵力落在空地上', () => {
    loadMaps();
    const cfg = getMapConfig('trench-run')!;
    const impassable = new Set(cfg.terrainCells.filter(t => t.terrain !== 'plain').map(t => `${t.q},${t.r}`));
    const cpCells = new Set(cfg.controlPoints.map(p => `${p.q},${p.r}`));
    const occupied = new Set<string>();
    for (const slot of cfg.spawnSlots) {
      const point = cfg.controlPoints.find(p => p.id === slot.controlPointId)!;
      expect(hexDist(slot.headquarters.q, slot.headquarters.r, point.q, point.r), slot.id).toBe(1);
      expect(impassable.has(`${slot.headquarters.q},${slot.headquarters.r}`)).toBe(false);
      expect(slot.startingUnits).toHaveLength(3);
      for (const unit of slot.startingUnits) {
        const key = `${unit.q},${unit.r}`;
        expect(impassable.has(key), `${slot.id} 开局单位压地形`).toBe(false);
        expect(cpCells.has(key), `${slot.id} 开局单位压据点`).toBe(false);
        expect(occupied.has(key), `开局单位位置重复 ${key}`).toBe(false);
        occupied.add(key);
      }
    }
    // 两槽互为 180° 旋转镜像（无先后手差异）
    const [a, b] = cfg.spawnSlots;
    expect({ q: -a.headquarters.q, r: -a.headquarters.r }).toEqual(b.headquarters);
  });

  it('炮火时间线：第 3 轮起每 2 轮推进一圈，第 17 轮只剩圆心一格', () => {
    loadMaps();
    const cfg = getMapConfig('trench-run')!;
    const game = { config: cfg, map: { radius: cfg.radius }, cells: cfg.playableCells } as never;
    const standable = cfg.playableCells.filter(c => !cfg.terrainCells.some(t => t.terrain !== 'plain' && t.q === c.q && t.r === c.r));
    const safeAt = (round: number) => {
      const a = artilleryStateForRound(game, round)!;
      return { radius: a.safeRadius, cells: standable.filter(c => ringOf(c.q, c.r) <= a.safeRadius).length };
    };
    expect(cfg.annihilation?.artillery).toEqual({ startRound: 3, intervalRounds: 2, damage: 20, minimumSafeRadius: 0 });
    expect(safeAt(1)).toEqual({ radius: 8, cells: 75 });
    expect(safeAt(3)).toEqual({ radius: 7, cells: 65 });
    expect(safeAt(11)).toEqual({ radius: 3, cells: 27 });
    expect(safeAt(15)).toEqual({ radius: 1, cells: 7 });
    expect(safeAt(17)).toEqual({ radius: 0, cells: 1 });
    expect(safeAt(22)).toEqual({ radius: 0, cells: 1 });
    expect(artilleryStateForRound(game, 17)!.nextShrinkRound).toBeNull();

    const danger = new Set(artilleryStateForRound(game, 17)!.dangerCells.map(c => `${c.q},${c.r}`));
    expect(danger.has('8,-4')).toBe(true);
    expect(danger.has('1,0')).toBe(true);
    expect(danger.has('0,0')).toBe(false);
  });

  it('只支持双人：3/4/5 人创建被拒', async () => {
    app = await startTestServer();
    for (const maxPlayers of [3, 4, 5]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/games',
        payload: { mapId: 'trench-run', maxPlayers, participate: true, playerName: 'X' },
      });
      expect(res.statusCode, `${maxPlayers} 人应被拒`).toBe(400);
      expect(res.json().code).toBe('unsupported_player_count');
    }
  });

  it('双人局：可开局、各占自己的前沿基地，首轮无危险区', async () => {
    app = await startTestServer();
    const { gameId, tokens } = await createStartedLobby(app, 2);
    const state = await getState(app, gameId, Object.values(tokens)[0]);
    expect(state.config.mode).toBe('annihilation');
    expect(state.units.filter((u: { alive: boolean }) => u.alive)).toHaveLength(6);
    const owned = state.controlPoints.filter((p: { owner: string | null }) => p.owner);
    expect(owned.map((p: { id: string }) => p.id).sort()).toEqual(['fb_e', 'fb_w']);
    expect(state.artillery.safeRadius).toBe(8);
    expect(state.artillery.dangerCells).toHaveLength(0);
    expect(state.headquarters).toEqual({});
  });

  it('双人局：先手第 1 回合无收入，后手第一回合行动前先拿到一次贴目收入', async () => {
    app = await startTestServer();
    const { gameId, tokens } = await createStartedLobby(app, 2);
    const seatIds = Object.keys(tokens) as PlayerId[];
    let state = await getState(app, gameId, tokens[seatIds[0]!]);
    const first = state.turn.currentPlayerId as PlayerId;
    const second = seatIds.find(id => id !== first)!;
    // 先手开局只有起始补给，第 1 回合不结算收入。
    expect(state.resources[first].supplies).toBe(45);

    expect((await endTurn(app, gameId, tokens[first])).statusCode).toBe(200);

    const eventsRes = await app.inject({
      method: 'GET',
      url: `/api/games/${gameId}/events`,
      headers: { 'X-Player-Token': tokens[second] },
    });
    expect(eventsRes.statusCode).toBe(200);
    const incomes = (eventsRes.json() as { events: Array<{ type: string; payload: Record<string, unknown> }> })
      .events.filter(event => event.type === 'income' && event.payload.owner === second);
    expect(incomes).toHaveLength(1);
    expect(incomes[0]!.payload).toMatchObject({ komi: true, base: 12, control: 0, amount: 12 });

    state = await getState(app, gameId, tokens[second]);
    expect(state.turn.currentPlayerId).toBe(second);
    expect(state.resources[second].supplies).toBe(57);
  });

  it('双人局推进：进入收缩后，驻守两端开局的单位开始被炮火削血', async () => {
    app = await startTestServer();
    const { gameId, tokens } = await createStartedLobby(app, 2);
    let state = await getState(app, gameId, Object.values(tokens)[0]);
    const startHp = new Map(state.units.map((u: { id: string; hp: number }) => [u.id, u.hp]));

    for (let i = 0; i < 20 && state.turn.roundNumber < 3; i++) {
      const actor = state.turn.currentPlayerId as PlayerId;
      const res = await endTurn(app, gameId, tokens[actor]);
      expect(res.statusCode, `第 ${state.turn.roundNumber} 轮由 ${actor} 结束回合`).toBe(200);
      state = await getState(app, gameId, tokens[actor]);
    }
    expect(state.turn.roundNumber).toBeGreaterThanOrEqual(3);
    expect(state.artillery.safeRadius).toBe(7);
    const wounded = state.units.filter((u: { alive: boolean; hp: number; id: string }) =>
      u.alive && u.hp < (startHp.get(u.id) as number));
    expect(wounded.length, '驻守第 8 环的开局单位应已被炮火削血').toBeGreaterThan(0);
    const danger = new Set(state.artillery.dangerCells.map((c: { q: number; r: number }) => `${c.q},${c.r}`));
    expect(danger.has('0,0')).toBe(false);
  });
});

describe('战壕多模式：歼灭+同时（royale）与迷雾+同时（fog）变体', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    for (const id of globalStore.list()) await globalStore.delete(id);
    if (app) await app.close();
    app = undefined;
  });

  it('配置层：三个变体共享地形与出生槽，royale 去贴目换同时兵种，fog 去炮火换真实总部', () => {
    loadMaps();
    const annihilation = getMapConfig('trench-run')!;
    const royale = getMapConfigForMode('trench-run', 'royale')!;
    const fog = getMapConfigForMode('trench-run', 'fog')!;
    expect(annihilation.supportedModes).toEqual(['annihilation', 'royale', 'fog']);

    // 共享基线：地形、据点、出生槽、人数、回合上限不变。
    for (const variant of [royale, fog]) {
      expect(variant.playableCells).toEqual(annihilation.playableCells);
      expect(variant.terrainCells).toEqual(annihilation.terrainCells);
      expect(variant.controlPoints).toEqual(annihilation.controlPoints);
      expect(variant.spawnSlots).toEqual(annihilation.spawnSlots);
      expect(variant.supportedPlayerCounts).toEqual([2]);
      expect(variant.balance.komi).toBeUndefined();
    }

    // royale：同时回合没有先手位置，贴目必须移除；炮火圈与默认模式同参数。
    expect(royale.mode).toBe('royale');
    expect(royale.annihilation?.artillery).toEqual(annihilation.annihilation?.artillery);
    expect(royale.fog).toBeUndefined();
    expect(royale.units.infantry).toMatchObject({ hp: 90, attack: 31, attackRange: 2, attackShape: { type: 'line', length: 2 } });
    expect(royale.units.heavy.attackShape).toEqual({ type: 'arc' });
    expect(royale.units.ranger.attackLock).toBe(true);
    expect(royale.units.support).toMatchObject({ healPower: 20, healShape: { type: 'arc' } });
    expect(royale.balance.actionsPerTurn).toBe(5);
    expect(royale.balance.adjudicationWeights).toMatchObject({ armyValue: 2, killValue: 0.5 });

    // fog：没有炮火，总部从 1 血出生元数据变成 180 血真实总部；第 18 轮（maxTurns - 2）揭雾。
    expect(fog.mode).toBe('fog');
    expect(fog.annihilation).toBeUndefined();
    expect(fog.fog).toEqual({
      vision: { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 },
      revealFromRound: 18,
    });
    expect(fog.headquartersSpec).toEqual({ hp: 180, defense: 6 });
    expect(fog.balance.maxTurns).toBe(20);

    // 默认模式不受变体影响。
    expect(annihilation.mode).toBe('annihilation');
    expect(annihilation.balance.komi).toEqual({ supplies: 12 });
    expect(annihilation.headquartersSpec).toEqual({ hp: 1, defense: 0 });
    expect(annihilation.units.infantry.attackShape).toBeUndefined();
  });

  it('royale 变体：无总部、各占出生基地、无贴目、首轮炮火未收缩，双方提交后进入第 2 轮', async () => {
    app = await startTestServer();
    const { gameId, tokens } = await createStartedLobby(app, 2, 'royale');
    const seatIds = Object.keys(tokens) as PlayerId[];
    const state = await getState(app, gameId, tokens[seatIds[0]!]);
    expect(state.config.mode).toBe('royale');
    expect(state.config.supportedModes).toEqual(['annihilation', 'royale', 'fog']);
    expect(state.rules).toEqual({ turn: 'simultaneous', elim: 'annihilation', fog: false });
    expect(state.config.balance.komi).toBeUndefined();
    expect(state.config.balance.actionsPerTurn).toBe(5);
    expect(state.config.annihilation.artillery).toEqual({ startRound: 3, intervalRounds: 2, damage: 20, minimumSafeRadius: 0 });
    expect(state.headquarters).toEqual({});
    expect(state.units.filter((u: { alive: boolean }) => u.alive)).toHaveLength(6);
    const owned = state.controlPoints.filter((p: { owner: string | null }) => p.owner);
    expect(owned.map((p: { id: string }) => p.id).sort()).toEqual(['fb_e', 'fb_w']);
    expect(state.artillery.safeRadius).toBe(8);
    expect(state.artillery.dangerCells).toHaveLength(0);
    expect(state.turn.currentPlayerId).toBeNull();
    expect(state.turn.currentOwner).toBeNull();
    expect(state.plan).toEqual({ queues: {}, committed: [], myQueue: [] });
    // 同时模式第 1 轮没有收入，也没有贴目：双方都只有起始补给。
    expect(Object.values(state.resources).map((r: { supplies: number }) => r.supplies)).toEqual([90, 90]);

    const wait = await app.inject({
      method: 'POST',
      url: `/api/games/${gameId}/plan/wait`,
      headers: { 'x-player-token': tokens[seatIds[0]!] },
      payload: {},
    });
    expect(wait.statusCode, wait.body).toBe(200);
    expect(wait.json().queue).toHaveLength(1);
    const commitA = await endTurn(app, gameId, tokens[seatIds[0]!]);
    expect(commitA.statusCode, commitA.body).toBe(200);
    expect(commitA.json().resolved).toBe(false);
    const commitB = await endTurn(app, gameId, tokens[seatIds[1]!]);
    expect(commitB.statusCode, commitB.body).toBe(200);
    expect(commitB.json()).toMatchObject({ committed: true, resolved: true });

    const next = await getState(app, gameId, tokens[seatIds[0]!]);
    expect(next.turn.roundNumber).toBe(2);
    expect(next.config.mode).toBe('royale');
    // 第 2 轮起同时结算收入（无先手贴目）。
    expect(Object.values(next.resources).every((r: { supplies: number }) => (r as { supplies: number }).supplies >= 90)).toBe(true);
  });

  it('fog 变体：建房返回观战令牌，开局有总部、无炮火', async () => {
    app = await startTestServer();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/games',
      payload: { mapId: 'trench-run', mode: 'fog', maxPlayers: 2, participate: true, playerName: 'P1' },
    });
    expect(createRes.statusCode).toBe(200);
    const created = createRes.json() as { spectatorToken: string };
    expect(created.spectatorToken).toMatch(/^[0-9a-f]{32}$/);
    await globalStore.delete(createRes.json().gameId);

    const { gameId, tokens } = await createStartedLobby(app, 2, 'fog');
    const state = await getState(app, gameId, Object.values(tokens)[0]!);
    expect(state.config.mode).toBe('fog');
    expect(state.rules).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: true });
    expect(state.config.annihilation).toBeUndefined();
    expect(state.artillery).toBeNull();
    expect(Object.values(state.headquarters).map((hq: { hp: number; q: number; r: number }) => [hq.hp, hq.q, hq.r]))
      .toEqual([[180, -7, 3], [180, 7, -3]]);
    expect(state.fog).toMatchObject({ enabled: true, revealed: false });
  });

  it('未声明的模式仍被拒：standard / simultaneous 返回 mode_not_supported 并列出可选模式', async () => {
    app = await startTestServer();
    for (const mode of ['standard', 'simultaneous']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/games',
        payload: { mapId: 'trench-run', mode, maxPlayers: 2, participate: true, playerName: 'X' },
      });
      expect(res.statusCode, mode).toBe(400);
      expect(res.json().code).toBe('mode_not_supported');
      expect(res.json().error).toContain('可选模式：歼灭、歼灭+同时、迷雾+同时');
    }
  });

  it('GET /api/maps：三个模式各带预览，默认预览仍是顺序歼灭', async () => {
    app = await startTestServer();
    const res = await app.inject({ method: 'GET', url: '/api/maps' });
    expect(res.statusCode).toBe(200);
    const map = (res.json().maps as Array<{ id: string; supportedModes: string[]; previews: Record<string, any>; preview: any }>)
      .find(item => item.id === 'trench-run')!;
    expect(map.supportedModes).toEqual(['annihilation', 'royale', 'fog']);
    expect(map.preview.mode).toBe('annihilation');
    expect(map.previews.annihilation).toEqual(map.preview);
    expect(map.previews.royale).toMatchObject({ mode: 'royale', actionsPerTurn: 5, maxTurns: 22, artillery: { startRound: 3 } });
    expect(map.previews.royale.headquartersSpec).toEqual({ hp: 1, defense: 0 });
    expect(map.previews.fog).toMatchObject({ mode: 'fog', actionsPerTurn: 5, maxTurns: 20 });
    expect(map.previews.fog.artillery).toBeUndefined();
    expect(map.previews.fog.headquartersSpec).toEqual({ hp: 180, defense: 6 });
    for (const mode of ['royale', 'fog'] as const) {
      expect(map.previews[mode].units.infantry.attackShape).toEqual({ type: 'line', length: 2 });
    }
  });
});

