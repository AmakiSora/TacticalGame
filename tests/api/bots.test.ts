// tests/api/bots.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { startTestServer } from '../helpers.js';
import { EventEmitter } from 'node:events';
import Fastify from 'fastify';
import { addLobbyPlayer, createLobby, globalStore } from '../../src/state/store.js';
import { verifyToken } from '../../src/state/tokens.js';
import {
  ALGORITHM_BOT_MEMORY_MB,
  DEFAULT_BOT_MEMORY_BUDGET_MB,
  RL_BOT_MEMORY_MB,
  botMemoryBudgetMb,
  botsRoutes,
  buildBotChildEnv,
  clearBotsForGame,
  launchBotsForGame,
  launchRestoredBots,
} from '../../src/api/bots.js';
interface CreatedGame {
  gameId: string;
  hostToken: string;
  player: { id: string; token: string };
}

async function createTwoPlayerLobby(
  app: FastifyInstance,
  payload: Record<string, unknown> = {},
): Promise<CreatedGame> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/games',
    payload: { maxPlayers: 2, participate: true, playerName: 'Host', ...payload },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as CreatedGame;
}

describe('RL bot endpoints', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    for (const id of globalStore.list()) await globalStore.delete(id);
    if (app) await app.close();
  });

  it('lists rl model files with python resolution', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/rl/models' });
    expect(res.statusCode).toBe(200);
    const data = res.json() as { models: Array<{ file: string; mtimeMs: number }>; python: string };
    expect(Array.isArray(data.models)).toBe(true);
    for (const model of data.models) {
      expect(model.file.endsWith('.zip')).toBe(true);
      expect(typeof model.mtimeMs).toBe('number');
    }
    // newest first
    const times = data.models.map(model => model.mtimeMs);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(typeof data.python).toBe('string');
  });

  it('supports ETag/304 for the model list', async () => {
    const first = await app.inject({ method: 'GET', url: '/api/rl/models' });
    expect(first.statusCode).toBe(200);
    const etag = first.headers.etag;
    expect(typeof etag).toBe('string');
    const second = await app.inject({
      method: 'GET',
      url: '/api/rl/models',
      headers: { 'if-none-match': etag as string },
    });
    expect(second.statusCode).toBe(304);
    expect(second.body).toBe('');
  });

  it('rejects bot creation without host token', async () => {
    const created = await createTwoPlayerLobby(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots`,
      payload: { name: 'Bot', model: 'whatever.zip' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('invalid_host_token');
  });

  it('rejects unknown models', async () => {
    const created = await createTwoPlayerLobby(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { name: 'Bot', model: 'definitely-not-on-disk.zip' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('model_not_found');
  });

  it('adds a bot seat to the lobby without leaking its token', async () => {
    const created = await createTwoPlayerLobby(app);
    const listRes = await app.inject({ method: 'GET', url: '/api/rl/models' });
    const models = (listRes.json() as { models: Array<{ file: string }> }).models;
    if (!models.length) return; // nothing to add on machines without weights

    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { name: '强化AI', model: models[0]!.file },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      ok: boolean;
      bot: { id: string; name: string; model: string };
      lobby: { players: Array<{ id: string; name: string }> };
    };
    expect(body.ok).toBe(true);
    expect(body.bot.model).toBe(models[0]!.file);
    expect(body.lobby.players.some(player => player.name === '强化AI')).toBe(true);

    // The seat token must never appear in any response.
    const game = globalStore.get(created.gameId)!;
    const serialized = JSON.stringify(body);
    for (const [playerId, token] of Object.entries(game.tokens)) {
      if (playerId === created.player.id) continue;
      expect(serialized).not.toContain(token as string);
    }
    // 持久化用的 bots 绑定是服务端内部元数据，不随观者状态响应外泄（含模型/算法身份）。
    const stateRes = await app.inject({
      method: 'GET', url: `/api/games/${created.gameId}`,
      headers: { 'X-Player-Token': created.player.token },
    });
    expect(stateRes.statusCode).toBe(200);
    expect(stateRes.json()).not.toHaveProperty('bots');
  });

  it('rejects bots on simultaneous maps and multi-player lobbies', async () => {
    const standoff = await createTwoPlayerLobby(app, { mapId: 'standoff' });
    const listRes = await app.inject({ method: 'GET', url: '/api/rl/models' });
    const modelFile = (listRes.json() as { models: Array<{ file: string }> }).models[0]?.file ?? 'x.zip';
    const simRes = await app.inject({
      method: 'POST',
      url: `/api/games/${standoff.gameId}/bots`,
      headers: { 'X-Host-Token': standoff.hostToken },
      payload: { model: modelFile },
    });
    expect(simRes.statusCode).toBe(400);
    expect(simRes.json().code).toBe('bot_not_supported');

    // 4-player lobbies are only possible on maps that support them; the runner
    // is 2-seat-only either way, so any maxPlayers !== 2 lobby must be refused.
    const fourPlayers = await createTwoPlayerLobby(app, { mapId: 'multiplayer-ring', maxPlayers: 3 });
    const fourRes = await app.inject({
      method: 'POST',
      url: `/api/games/${fourPlayers.gameId}/bots`,
      headers: { 'X-Host-Token': fourPlayers.hostToken },
      payload: { model: modelFile },
    });
    expect(fourRes.statusCode).toBe(400);
    expect(fourRes.json().code).toBe('bot_not_supported');
  });

  it('rejects bots once the game has started', async () => {
    const created = await createTwoPlayerLobby(app);
    await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/join`,
      payload: { name: 'B' },
    });
    const startRes = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/start`,
      headers: { 'X-Host-Token': created.hostToken },
    });
    expect(startRes.statusCode).toBe(200);

    const listRes = await app.inject({ method: 'GET', url: '/api/rl/models' });
    const modelFile = (listRes.json() as { models: Array<{ file: string }> }).models[0]?.file ?? 'x.zip';
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { model: modelFile },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('game_already_started');
  });

  it('allows re-adding a bot after the previous one was kicked', async () => {
    const created = await createTwoPlayerLobby(app);
    const listRes = await app.inject({ method: 'GET', url: '/api/rl/models' });
    const models = (listRes.json() as { models: Array<{ file: string }> }).models;
    if (!models.length) return;

    const add = async () => app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { model: models[0]!.file },
    });
    const first = await add();
    expect(first.statusCode).toBe(200);
    const botId = (first.json() as { bot: { id: string } }).bot.id;

    const kick = await app.inject({
      method: 'DELETE',
      url: `/api/games/${created.gameId}/players/${botId}`,
      headers: { 'X-Host-Token': created.hostToken },
    });
    expect(kick.statusCode).toBe(200);

    const second = await add();
    expect(second.statusCode).toBe(200);
  });
});

describe('RL bot legacy model support', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    for (const id of globalStore.list()) await globalStore.delete(id);
    if (app) await app.close();
  });

  it('exposes per-model runner routing and supported action spaces', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/rl/models' });
    expect(res.statusCode).toBe(200);
    const data = res.json() as {
      models: Array<{ file: string; actionSpace: number | null; runner: string; label: string; supported: boolean }>;
      supportedActionSpaces: number[];
    };
    expect(data.supportedActionSpaces).toEqual(expect.arrayContaining([155, 54, 38]));
    for (const model of data.models) {
      expect(typeof model.runner).toBe('string');
      expect(model.supported).toBe(model.actionSpace === 155 || model.actionSpace === 54 || model.actionSpace === 38 || model.actionSpace === 512);
      // 每个动作空间都走训练时期对应的快照运行器。
      if (model.actionSpace === 155) {
        expect(model.runner.endsWith('run_model.py')).toBe(true);
        expect(model.label).toBe('v3.0');
      }
      // 54 动作有五个观测世代：v2.7/v2.8（6205 维）走 env_v27 冻结运行器，
      // v2.6（5974 维，回退）走 env_v26 兼容运行器，
      // v2.5（6024 维）走 env_v25 快照运行器，v2.3/v2.4（5974 维）走 env_v24，
      // v2.1/v2.2（3922 维）走 env_v22 快照运行器。
      if (model.actionSpace === 54) {
        const versionMatch = /v(\d+)\.(\d+)\./.exec(model.file);
        const major = versionMatch !== null ? Number(versionMatch[1]) : 0;
        const minor = versionMatch !== null ? Number(versionMatch[2]) : 0;
        const atLeast = (m: number) => versionMatch !== null && (major > 2 || (major === 2 && minor >= m));
        if (atLeast(7)) {
          expect(model.runner.endsWith('run_model_v27.py')).toBe(true);
          expect(model.label).toBe('v2.7');
        } else if (atLeast(6)) {
          expect(model.runner.endsWith('run_model_v26.py')).toBe(true);
          expect(model.label).toBe('v2.6');
        } else if (atLeast(5)) {
          expect(model.runner.endsWith('run_model_v25.py')).toBe(true);
          expect(model.label).toBe('v2.5');
        } else if (atLeast(3)) {
          expect(model.runner.endsWith('run_model_v24.py')).toBe(true);
          expect(model.label).toBe('v2.3');
        } else {
          expect(model.runner.endsWith('run_model_v22.py')).toBe(true);
          expect(model.label).toBe('v2.2');
        }
      }
      if (model.actionSpace === 38) expect(model.runner.endsWith('run_model_v200.py')).toBe(true);
      if (model.actionSpace === 512) {
        expect(model.runner.endsWith('run_model_v100.py')).toBe(true);
        expect(model.supported).toBe(true);
      }
    }
  });

  it('accepts adding a legacy v2.0 model as a bot', async () => {
    const created = await createTwoPlayerLobby(app);
    const listRes = await app.inject({ method: 'GET', url: '/api/rl/models' });
    const models = (listRes.json() as { models: Array<{ file: string }> }).models;
    const legacy = models.find(model => /v2\.0\./.test(model.file));
    if (!legacy) return; // nothing to verify on machines without legacy weights

    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { name: '旧版AI', model: legacy.file },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { bot: { model: string } }).bot.model).toBe(legacy.file);
  });

  it('accepts the original 512-action random-opponent models', async () => {
    const created = await createTwoPlayerLobby(app);
    const listRes = await app.inject({ method: 'GET', url: '/api/rl/models' });
    const models = (listRes.json() as { models: Array<{ file: string; actionSpace: number | null }> }).models;
    const legacy = models.find(model => /random_opponent/.test(model.file));
    if (!legacy) return;
    expect(legacy.actionSpace).toBe(512);

    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { name: '早期AI', model: legacy.file },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe('Algorithm bot endpoints', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await startTestServer();
  });

  afterEach(async () => {
    for (const id of globalStore.list()) await globalStore.delete(id);
    if (app) await app.close();
  });

  it('adds an algorithm bot with a custom name', async () => {
    const created = await createTwoPlayerLobby(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_greedy', name: '我的贪心' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      ok: boolean;
      bot: { id: string; name: string; algorithm: string };
      lobby: { players: Array<{ name: string }> };
    };
    expect(body.ok).toBe(true);
    expect(body.bot.name).toBe('我的贪心');
    expect(body.bot.algorithm).toBe('greedy');
    expect(body.lobby.players.some(player => player.name === '我的贪心')).toBe(true);
  });

  it('defaults the algorithm bot name to the Chinese algorithm name', async () => {
    const created = await createTwoPlayerLobby(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_mcts' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { bot: { name: string } }).bot.name).toBe('蒙特卡洛树搜索');
  });

  it('slices overlong bot names to the player name limit', async () => {
    const created = await createTwoPlayerLobby(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random', name: '名'.repeat(60) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { bot: { name: string } };
    expect(body.bot.name).toBe('名'.repeat(50));
  });

  it('rejects unknown algorithm bot types', async () => {
    const created = await createTwoPlayerLobby(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_minimax' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('bot_not_found');
  });

  it('rejects algorithm bots on non-standard mode maps', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'artillery-zone' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_greedy' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('bot_not_supported');
    expect(res.json().error).toContain('顺序');
  });

  it('rejects simultaneous-only algorithms on standard maps', async () => {
    const created = await createTwoPlayerLobby(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random-sim' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('bot_not_supported');
    expect(res.json().error).toContain('同时模式');
  });

  it('allows simultaneous-mode algorithm bots on simultaneous maps', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'standoff' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random-sim' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { bot: { name: string; algorithm: string } };
    expect(body.bot.algorithm).toBe('random-sim');
    expect(body.bot.name).toBe('同时随机算法');
  });

  it('allows dest-prob algorithm bots on simultaneous maps', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'standoff' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_dest-prob' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { bot: { name: string; algorithm: string } };
    expect(body.bot.algorithm).toBe('dest-prob');
    expect(body.bot.name).toBe('落点概率算法');
  });

  it('allows matrix-eq algorithm bots on simultaneous maps', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'standoff' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_matrix-eq' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { bot: { name: string; algorithm: string } };
    expect(body.bot.algorithm).toBe('matrix-eq');
    expect(body.bot.name).toBe('矩阵均衡算法');
  });

  it('allows the annihilation random bot on annihilation maps', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'artillery-zone' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random-annihilation' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { bot: { name: string; algorithm: string } };
    expect(body.bot.algorithm).toBe('random-annihilation');
    expect(body.bot.name).toBe('歼灭随机算法');
  });

  it('allows the royale random bot on royale maps (plan-queue path)', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'snowflake' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random-royale' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { bot: { name: string; algorithm: string } };
    expect(body.bot.algorithm).toBe('random-royale');
    expect(body.bot.name).toBe('同时随机算法（歼灭+同时）');
  });

  it('allows apex on royale maps and rejects it in other modes', async () => {
    for (const mapId of ['snowflake', 'standoff', 'artillery-zone']) {
      const created = await createTwoPlayerLobby(app, { mapId });
      const res = await app.inject({
        method: 'POST',
        url: `/api/games/${created.gameId}/bots/algorithm`,
        headers: { 'X-Host-Token': created.hostToken },
        payload: { botType: 'algo_apex' },
      });
      expect(res.statusCode).toBe(mapId === 'snowflake' ? 200 : 400);
      if (mapId === 'snowflake') expect(res.json().bot).toMatchObject({ algorithm: 'apex', name: '绝境算法' });
      else expect(res.json().code).toBe('bot_not_supported');
    }
  });

  it('still rejects the standard random bot on annihilation maps (separate entries)', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'artillery-zone' });
    const res = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('bot_not_supported');
  });

  it('lists per-algorithm supported modes in the catalog', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/algorithms' });
    expect(res.statusCode).toBe(200);
    const { algorithms } = res.json() as { algorithms: Array<{ id: string; modes: string[]; name: string }> };
    const randomSim = algorithms.find(a => a.id === 'algo_random-sim');
    expect(randomSim?.modes).toEqual(['simultaneous']);
    const destProb = algorithms.find(a => a.id === 'algo_dest-prob');
    expect(destProb?.modes).toEqual(['simultaneous']);
    expect(destProb?.name).toBe('落点概率算法');
    const matrixEq = algorithms.find(a => a.id === 'algo_matrix-eq');
    expect(matrixEq?.modes).toEqual(['simultaneous']);
    expect(matrixEq?.name).toBe('矩阵均衡算法');
    const greedy = algorithms.find(a => a.id === 'algo_greedy');
    expect(greedy?.modes).toEqual(['standard']);
    // 三个随机基线是独立条目，名字与模式一一对应。
    expect(algorithms.find(a => a.id === 'algo_random')).toMatchObject({
      name: '随机算法',
      modes: ['standard'],
    });
    expect(algorithms.find(a => a.id === 'algo_random-annihilation')).toMatchObject({
      name: '歼灭随机算法',
      modes: ['annihilation'],
    });
    expect(algorithms.find(a => a.id === 'algo_random-royale')).toMatchObject({
      name: '同时随机算法（歼灭+同时）',
      modes: ['royale'],
    });
  });

  it('auto-suffixed duplicate bot names stay distinguishable and within the length limit', async () => {
    const created = await createTwoPlayerLobby(app, { mapId: 'multiplayer-ring', maxPlayers: 6, participate: false });

    const first = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_greedy' },
    });
    expect(first.statusCode).toBe(200);
    expect((first.json() as { bot: { name: string } }).bot.name).toBe('贪心算法');

    const second = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_greedy' },
    });
    expect(second.statusCode).toBe(200);
    expect((second.json() as { bot: { name: string } }).bot.name).toBe('贪心算法 (2)');

    // 顶格长度的基础名与占用名冲突时，序号后不应超过玩家名上限。
    const longName = '名'.repeat(50);
    const third = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random', name: longName },
    });
    expect(third.statusCode).toBe(200);

    const fourth = await app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_random', name: longName },
    });
    expect(fourth.statusCode).toBe(200);
    const name = (fourth.json() as { bot: { name: string } }).bot.name;
    expect(name.length).toBeLessThanOrEqual(50);
    expect(name).not.toBe(longName);
  });
});

describe('Bot 子进程内存预算（审计 #16）', () => {
  let app: FastifyInstance;
  const ENV_KEY = 'TACTICAL_GAME_BOT_MEMORY_BUDGET_MB';
  let savedEnv: string | undefined;

  beforeEach(async () => {
    savedEnv = process.env[ENV_KEY];
    app = await startTestServer();
  });

  afterEach(async () => {
    if (savedEnv === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = savedEnv;
    for (const id of globalStore.list()) await globalStore.delete(id);
    if (app) await app.close();
  });

  it('默认预算只够 1 个 RL bot（可带 1 个算法 bot）或 8 个算法 bot', () => {
    expect(botMemoryBudgetMb(undefined)).toBe(DEFAULT_BOT_MEMORY_BUDGET_MB);
    expect(RL_BOT_MEMORY_MB + ALGORITHM_BOT_MEMORY_MB).toBeLessThanOrEqual(DEFAULT_BOT_MEMORY_BUDGET_MB);
    expect(2 * RL_BOT_MEMORY_MB).toBeGreaterThan(DEFAULT_BOT_MEMORY_BUDGET_MB);
    expect(8 * ALGORITHM_BOT_MEMORY_MB).toBeLessThanOrEqual(DEFAULT_BOT_MEMORY_BUDGET_MB);
    expect(9 * ALGORITHM_BOT_MEMORY_MB).toBeGreaterThan(DEFAULT_BOT_MEMORY_BUDGET_MB);
    expect(botMemoryBudgetMb('2560')).toBe(2560);
    expect(() => botMemoryBudgetMb('0')).toThrow(/positive integer/);
    expect(() => botMemoryBudgetMb('abc')).toThrow(/positive integer/);
  });

  it('超预算添加算法 bot 返回 503 bot_capacity，踢出后释放名额可再加', async () => {
    process.env[ENV_KEY] = String(2 * ALGORITHM_BOT_MEMORY_MB);
    const created = await createTwoPlayerLobby(app, {
      mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
    });
    const add = () => app.inject({
      method: 'POST',
      url: `/api/games/${created.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': created.hostToken },
      payload: { botType: 'algo_greedy' },
    });

    expect((await add()).statusCode).toBe(200);
    const second = await add();
    expect(second.statusCode).toBe(200);
    const secondBotId = (second.json() as { bot: { id: string } }).bot.id;

    const third = await add();
    expect(third.statusCode).toBe(503);
    expect(third.json().code).toBe('bot_capacity');

    const kick = await app.inject({
      method: 'DELETE',
      url: `/api/games/${created.gameId}/players/${secondBotId}`,
      headers: { 'X-Host-Token': created.hostToken },
    });
    expect(kick.statusCode).toBe(200);
    expect((await add()).statusCode).toBe(200);
  });

  it('对局结束后预算自动释放，其他大厅可再加 bot', async () => {
    process.env[ENV_KEY] = String(ALGORITHM_BOT_MEMORY_MB);
    const first = await createTwoPlayerLobby(app, {
      mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
    });
    const addTo = (game: CreatedGame) => app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': game.hostToken },
      payload: { botType: 'algo_greedy' },
    });
    expect((await addTo(first)).statusCode).toBe(200);

    const second = await createTwoPlayerLobby(app, {
      mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
    });
    expect((await addTo(second)).statusCode).toBe(503);

    globalStore.get(first.gameId)!.phase = 'game_over';
    expect((await addTo(second)).statusCode).toBe(200);
  });

  it('跨对局的并发请求只能有一个通过预算检查', async () => {
    process.env[ENV_KEY] = String(ALGORITHM_BOT_MEMORY_MB);
    const first = await createTwoPlayerLobby(app, {
      mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
    });
    const second = await createTwoPlayerLobby(app, {
      mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
    });
    const originalPersist = globalStore.persist.bind(globalStore);
    // 模拟慢盘：在旧实现里两个请求都会在 await 期间越过预算检查，随后各写一条登记。
    const persistSpy = vi.spyOn(globalStore, 'persist').mockImplementation(async game => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return originalPersist(game);
    });
    const addTo = (game: CreatedGame) => app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': game.hostToken },
      payload: { botType: 'algo_greedy' },
    });
    try {
      const responses = await Promise.all([addTo(first), addTo(second)]);
      expect(responses.map(response => response.statusCode).sort()).toEqual([200, 503]);
      expect(responses.find(response => response.statusCode === 503)!.json().code).toBe('bot_capacity');
    } finally {
      persistSpy.mockRestore();
    }
  });

  it('落盘失败返回 persistence_degraded 且座位已生效，预算由真实座位占用（审计 #20）', async () => {
    process.env[ENV_KEY] = String(ALGORITHM_BOT_MEMORY_MB);
    const first = await createTwoPlayerLobby(app, {
      mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
    });
    const second = await createTwoPlayerLobby(app, {
      mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
    });
    const persistSpy = vi.spyOn(globalStore, 'persist').mockRejectedValueOnce(new Error('disk full'));
    const addTo = (game: CreatedGame) => app.inject({
      method: 'POST',
      url: `/api/games/${game.gameId}/bots/algorithm`,
      headers: { 'X-Host-Token': game.hostToken },
      payload: { botType: 'algo_greedy' },
    });
    try {
      const degraded = await addTo(first);
      expect(degraded.statusCode).toBe(503);
      expect(degraded.json()).toMatchObject({
        code: 'persistence_degraded', applied: true,
        bot: { id: expect.any(String) },
      });
      // 座位与登记已在内存生效（非幽灵记录），预算被真实占用，第二个大厅加不进。
      const blocked = await addTo(second);
      expect(blocked.statusCode).toBe(503);
      expect(blocked.json().code).toBe('bot_capacity');
    } finally {
      persistSpy.mockRestore();
    }
  });
});

describe('Bot 环境白名单 / 绑定持久化 / spawn error（审计 #12/#24/#25）', () => {
  afterEach(async () => {
    vi.useRealTimers();
    for (const id of globalStore.list()) {
      clearBotsForGame(id);
      await globalStore.delete(id);
    }
  });

  it('子进程环境只含白名单与 bot 自身 token，不含服务端密钥 (#12)', () => {
    const env = buildBotChildEnv(
      { TACTICAL_GAME_BOT_TOKEN: 'bot-token' },
      {
        PATH: '/usr/bin', HOME: '/home/x', TEMP: '/tmp',
        AUTO_CONTROL_TOKEN: 'control-secret',
        METRICS_TOKEN: 'metrics-secret',
        TACTICAL_GAME_TOKEN_PEPPER: 'pepper-secret',
        SOME_API_KEY: 'third-party-secret',
      },
    );
    expect(env.PATH).toBe('/usr/bin');
    expect(env.TACTICAL_GAME_BOT_TOKEN).toBe('bot-token');
    expect(env.AUTO_CONTROL_TOKEN).toBeUndefined();
    expect(env.METRICS_TOKEN).toBeUndefined();
    expect(env.TACTICAL_GAME_TOKEN_PEPPER).toBeUndefined();
    expect(env.SOME_API_KEY).toBeUndefined();
  });

  it('添加算法 bot 时绑定随 GameState 落盘，踢出后移除 (#24)', async () => {
    const app = await startTestServer();
    try {
      const created = await createTwoPlayerLobby(app, {
        mapId: 'multiplayer-ring', maxPlayers: 6, participate: false,
      });
      const added = await app.inject({
        method: 'POST',
        url: `/api/games/${created.gameId}/bots/algorithm`,
        headers: { 'X-Host-Token': created.hostToken },
        payload: { botType: 'algo_greedy' },
      });
      expect(added.statusCode).toBe(200);
      const botId = (added.json() as { bot: { id: string } }).bot.id;
      const game = globalStore.get(created.gameId)!;
      expect(game.bots).toEqual([{ playerId: botId, kind: 'algorithm', algorithm: 'greedy' }]);
      // 明文 token 不进 GameState（落盘内容）。
      expect(JSON.stringify(game)).not.toContain('bot-token');

      const kick = await app.inject({
        method: 'DELETE',
        url: `/api/games/${created.gameId}/players/${botId}`,
        headers: { 'X-Host-Token': created.hostToken },
      });
      expect(kick.statusCode).toBe(200);
      expect(globalStore.get(created.gameId)!.bots ?? []).toEqual([]);
    } finally {
      await app.close();
    }
  });

  let seedSeq = 0;
  function seedBotGame(phase: 'lobby' | 'active') {
    const game = createLobby(`bot-restore-${phase}-${Date.now()}-${seedSeq++}`, 'default', {
      maxPlayers: 2, participate: true, playerName: 'Host',
    });
    const joined = addLobbyPlayer(game, '算法AI')!;
    game.bots = [{ playerId: joined.id, kind: 'algorithm', algorithm: 'greedy' }];
    if (phase === 'active') {
      game.phase = 'active';
      for (const player of Object.values(game.players)) player.status = 'active';
    }
    globalStore.get(game.id); // no-op: persist below registers it
    return { game, botId: joined.id, oldToken: joined.token };
  }

  it('重启恢复 active 对局绑定：轮换 token 并幂等拉起 (#24)', async () => {
    const { game, botId, oldToken } = seedBotGame('active');
    await globalStore.persist(game);
    const spawns: Array<{ cmd: string; env?: NodeJS.ProcessEnv }> = [];
    const app = Fastify();
    await app.register(botsRoutes, {
      spawner: (cmd: string, _args: string[], _cwd: string, env?: NodeJS.ProcessEnv) => {
        spawns.push({ cmd, env });
        const child = new EventEmitter() as never as Record<string, unknown>;
        child.stdout = null; child.stderr = null; child.kill = () => true;
        return child as never;
      },
    });
    await app.ready();
    try {
      expect(spawns).toHaveLength(1);
      const token = spawns[0]!.env?.TACTICAL_GAME_BOT_TOKEN;
      expect(typeof token).toBe('string');
      expect(token).not.toBe(oldToken);
      expect(verifyToken(token, game.tokens[botId])).toBe(true);
      expect(verifyToken(oldToken, game.tokens[botId])).toBe(false);
      expect(spawns[0]!.env?.AUTO_CONTROL_TOKEN).toBeUndefined();
      // 再次 launch（开局路径）不重复拉起。
      launchBotsForGame('http://127.0.0.1:3100', app.log, game);
      expect(spawns).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('重启恢复大厅绑定：不开局不拉起，开局 launch 能拉起 (#24)', async () => {
    const { game } = seedBotGame('lobby');
    await globalStore.persist(game);
    const spawns: string[] = [];
    const app = Fastify();
    await app.register(botsRoutes, {
      spawner: (cmd: string) => {
        spawns.push(cmd);
        const child = new EventEmitter() as never as Record<string, unknown>;
        child.stdout = null; child.stderr = null; child.kill = () => true;
        return child as never;
      },
    });
    await app.ready();
    try {
      expect(spawns).toHaveLength(0);
      game.phase = 'active';
      for (const player of Object.values(game.players)) player.status = 'active';
      launchBotsForGame('http://127.0.0.1:3100', app.log, game);
      expect(spawns).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('deferRestoreLaunch 把 active bot 的 spawn 推迟到 listen 之后显式调用', async () => {
    const { game } = seedBotGame('active');
    await globalStore.persist(game);
    const spawns: string[] = [];
    const app = Fastify();
    await app.register(botsRoutes, {
      deferRestoreLaunch: true,
      spawner: (cmd: string) => {
        spawns.push(cmd);
        const child = new EventEmitter() as never as Record<string, unknown>;
        child.stdout = null; child.stderr = null; child.kill = () => true;
        return child as never;
      },
    });
    await app.ready();
    try {
      expect(spawns).toHaveLength(0);
      launchRestoredBots(app.log);
      expect(spawns).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('重启恢复超预算时不 spawn 所有待启动 bot，而是写 bot_failed', async () => {
    const previous = process.env.TACTICAL_GAME_BOT_MEMORY_BUDGET_MB;
    process.env.TACTICAL_GAME_BOT_MEMORY_BUDGET_MB = String(ALGORITHM_BOT_MEMORY_MB);
    const first = seedBotGame('active');
    const second = seedBotGame('active');
    await globalStore.persist(first.game);
    await globalStore.persist(second.game);
    const spawns: string[] = [];
    const app = Fastify();
    await app.register(botsRoutes, {
      spawner: (cmd: string) => {
        spawns.push(cmd);
        const child = new EventEmitter() as never as Record<string, unknown>;
        child.stdout = null; child.stderr = null; child.kill = () => true;
        return child as never;
      },
    });
    await app.ready();
    try {
      expect(spawns).toHaveLength(1);
      const failed = [first.game, second.game]
        .flatMap(game => game.events.filter(event => event.type === 'bot_failed').map(event => ({ game, event })));
      expect(failed).toHaveLength(1);
      expect(failed[0]!.event.payload.reason).toBe('memory_budget');
    } finally {
      if (previous === undefined) delete process.env.TACTICAL_GAME_BOT_MEMORY_BUDGET_MB;
      else process.env.TACTICAL_GAME_BOT_MEMORY_BUDGET_MB = previous;
      await app.close();
    }
  });

  it('spawn 异步 error 走重试退避，error+exit 不双计，耗尽发 bot_failed (#25)', async () => {
    vi.useFakeTimers();
    const { game } = seedBotGame('active');
    await globalStore.persist(game);
    const children: EventEmitter[] = [];
    const app = Fastify();
    await app.register(botsRoutes, {
      spawner: () => {
        const child = new EventEmitter() as never as Record<string, unknown>;
        child.stdout = null; child.stderr = null; child.kill = () => true;
        children.push(child as unknown as EventEmitter);
        return child as never;
      },
    });
    await app.ready();
    try {
      expect(children).toHaveLength(1);
      // 第 1 次失败：error 后紧跟 exit，只计一次，500ms 后重试。
      children[0]!.emit('error', new Error('spawn node ENOENT'));
      children[0]!.emit('exit', null);
      await vi.advanceTimersByTimeAsync(499);
      expect(children).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(children).toHaveLength(2);
      // 第 2、3 次失败退避 1s / 2s。
      children[1]!.emit('error', new Error('spawn node ENOENT'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(children).toHaveLength(3);
      children[2]!.emit('exit', 1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(children).toHaveLength(4);
      // 第 4 次失败超限：不再重试，写 bot_failed。
      children[3]!.emit('error', new Error('spawn node ENOENT'));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(children).toHaveLength(4);
      expect(game.events.some(event => event.type === 'bot_failed')).toBe(true);
    } finally {
      await app.close();
    }
  });
});
