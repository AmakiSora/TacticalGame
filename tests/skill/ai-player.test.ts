import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { createGameAndJoin, startTestServer } from '../helpers.js';
import { globalStore } from '../../src/state/store.js';

function runAi(args: string[]): Promise<{ code: number | null; output: string }> {
  const { promise, resolve } = Promise.withResolvers<{ code: number | null; output: string }>();
  const child = spawn(process.execPath, ['skill/ai-player.mjs', ...args], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', data => { output += data.toString(); });
  child.stderr.on('data', data => { output += data.toString(); });
  child.on('exit', code => resolve({ code, output }));
  return promise;
}

describe('AI player setup', () => {
  it('reports the original join failure instead of continuing without a token', async () => {
    const app = await startTestServer();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('server did not bind to a TCP port');

      const createRes = await app.inject({ method: 'POST', url: '/api/games' });
      const { gameId } = createRes.json() as { gameId: string };
      await app.inject({ method: 'POST', url: `/api/games/${gameId}/join` });

      const result = await runAi([
        '--url', `http://127.0.0.1:${address.port}`,
        '--side', 'b',
        '--game', gameId,
      ]);

      expect(result.code).toBe(1);
      expect(result.output).toContain('Failed to join game');
      expect(result.output).toContain('game_already_full');
      expect(result.output).not.toContain('missing token');
      expect(result.output).not.toContain('Cannot read properties');
    } finally {
      await app.close();
    }
  });

  it('rejects joining when the server assigns a different player id than requested', async () => {
    const app = await startTestServer();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('server did not bind to a TCP port');

      const createRes = await app.inject({ method: 'POST', url: '/api/games' });
      const { gameId } = createRes.json() as { gameId: string };

      const result = await runAi([
        '--url', `http://127.0.0.1:${address.port}`,
        '--side', 'a',
        '--game', gameId,
      ]);

      expect(result.code).toBe(1);
      expect(result.output).toContain('joined as player_b, expected player_a');
    } finally {
      await app.close();
    }
  });

  it('exits when an existing seat token is invalid', async () => {
    const app = await startTestServer();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('server did not bind to a TCP port');
      const createRes = await app.inject({ method: 'POST', url: '/api/games' });
      const { gameId } = createRes.json() as { gameId: string };

      const result = await runAi([
        '--url', `http://127.0.0.1:${address.port}`,
        '--side', 'a',
        '--game', gameId,
        '--token', 'invalid-token',
        '--once',
        '--delay-ms', '0',
      ]);

      expect(result.code).toBe(1);
      expect(result.output).toContain('GET');
      expect(result.output).toContain('invalid_token');
    } finally {
      await app.close();
    }
  });

  it('does not use host controls to force another player to lose a turn', async () => {
    const source = await readFile('skill/ai-player.mjs', 'utf8');
    expect(source).not.toContain('/host/skip-turn');
  });

  it('does not derive the playable boundary from map radius', async () => {
    const source = await readFile('skill/ai-player.mjs', 'utf8');

    expect(source).not.toContain('isValidHex');
    expect(source).not.toContain('game.map.radius');
  });

  it('auto-starts a full lobby when the host seat holds a host token', async () => {
    const app = await startTestServer();
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('server did not bind to a TCP port');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/games',
        payload: { mapId: 'default', maxPlayers: 2, playerName: 'AI-A' },
      });
      const created = createRes.json() as {
        gameId: string;
        hostToken: string;
        player: { id: string; token: string };
      };
      await app.inject({
        method: 'POST',
        url: `/api/games/${created.gameId}/join`,
        payload: { name: 'AI-B' },
      });

      // 固定 player_a 为先手，测试不依赖房主跳过其他玩家回合。
      const random = vi.spyOn(Math, 'random')
        .mockReturnValueOnce(0.999)
        .mockReturnValueOnce(0)
        .mockReturnValue(0);
      const result = await runAi([
        '--url', baseUrl,
        '--side', 'a',
        '--game', created.gameId,
        '--token', created.player.token,
        '--host-token', created.hostToken,
        '--once',
        '--delay-ms', '0',
        '--max-turns', '1',
      ]);
      random.mockRestore();

      expect(result.code).toBe(0);
      expect(result.output).toContain(`Started game ${created.gameId}`);
      expect(result.output).toMatch(/End turn|Game over/);
      const game = globalStore.get(created.gameId)!;
      expect(game.phase).not.toBe('lobby');
      expect(game.events.some(event => event.type === 'turn_skipped')).toBe(false);
    } finally {
      vi.restoreAllMocks();
      await app.close();
    }
  });
});

describe('AI player skill documentation', () => {
  it('teaches the manual turn loop and decision autonomy instead of delegating play to the script', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');

    expect(skill).toContain('## Manual Turn Loop');
    expect(skill).toContain('## Decision autonomy');
    expect(skill).toContain('Do **not** run `ai-player.mjs`');
    expect(skill).toContain('confirm the mode entry and skeleton are loaded; choose any legal action');
    expect(skill).toContain('/end-turn` ends your turn (or commits your plan in simultaneous games); unused AP does not carry over');
    expect(skill).toContain('Refresh state after every success and decide the next action');
    expect(skill).not.toContain('Brief rationale, then the matching endpoint');
    expect(skill).not.toContain('no useful legal action remains');
  });

  it('is written for general agents instead of a Codex-specific client', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');

    expect(skill).toContain('description: Use when an agent is asked');
    expect(skill).not.toMatch(/\bCodex\b/);
  });

  it('documents multiplayer lobby flow and host/player separation', async () => {
    const [skill, pkg] = await Promise.all([
      readFile('skill/SKILL.md', 'utf8'),
      readFile('package.json', 'utf8'),
    ]);
    const version = JSON.parse(pkg).version as string;

    expect(skill).toContain(`app version \`${version}\``);
    expect(skill).toContain('## Multiplayer Setup');
    expect(skill).toContain('player_a');
    expect(skill).toContain('player_h');
    expect(skill).toContain('maxPlayers');
    expect(skill).toContain('hostToken');
    expect(skill).toContain('X-Host-Token');
    expect(skill).toContain('POST /api/games/:id/start');
    expect(skill).toContain('GET /api/games/:id/lobby');
    expect(skill).toContain('POST /api/games/:id/leave');
    expect(skill).toContain('last_player_standing');
    expect(skill).toContain('multiplayer-ring');
    expect(skill).toContain('standoff');
    expect(skill).toContain('GET /api/maps');
    expect(skill).toContain('preview.supportedPlayerCounts');
    expect(skill).toContain('never hardcode `player_b`');
    expect(skill).toContain('Trust live `adjudication`');
    expect(skill).not.toContain('Score only against living rivals');
  });

  it('explains typed control point strategy', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');

    expect(skill).toContain('controlPointTypes');
    expect(skill).toContain('supply');
    expect(skill).toContain('forward_base');
    expect(skill).toContain('repair');
  });

  it('documents percentage-based comeback supplies and their tactical use', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');

    expect(skill).toContain('comebackSupply');
    expect(skill).toContain('startRound');
    expect(skill).toContain('amountPerRound');
    expect(skill).toContain('shared leader snapshot');
    expect(skill).toContain('after non-final rounds');
  });

  it('documents simultaneous-mode exceptions and deterministic resolution rules', async () => {
    const [skill, rawSimultaneous] = await Promise.all([
      readFile('skill/SKILL.md', 'utf8'),
      readFile('skill/simultaneous.md', 'utf8'),
    ]);
    const simultaneous = rawSimultaneous.replace(/\r\n/g, '\n');

    expect(skill).toContain('legacy V1 production queues');
    expect(skill).toContain('Standard: income is awarded');
    expect(skill).toContain('Simultaneous games (simultaneous / royale / fog): income and repair are issued together');
    expect(simultaneous).toContain('plan.myQueue.length');
    expect(simultaneous).toContain('turn.currentPlayerId` and `turn.currentOwner` are always `null`');
    expect(simultaneous).toContain('Queue position = action point');
    expect(simultaneous).toContain('Deterministic step phases');
    expect(simultaneous).toContain('Each step: cascade check');
    expect(simultaneous).toContain('destination_conflict');
    expect(simultaneous).toContain('Once resolution\n   begins, do not try to revoke or clear');
  });

  it('documents mode-specific movement blocking rules', async () => {
    const [skill, standard, annihilation, simultaneous, royale, fog] = await Promise.all([
      readFile('skill/SKILL.md', 'utf8'),
      readFile('skill/standard.md', 'utf8'),
      readFile('skill/annihilation.md', 'utf8'),
      readFile('skill/simultaneous.md', 'utf8'),
      readFile('skill/royale.md', 'utf8'),
      readFile('skill/fog.md', 'utf8'),
    ]);

    expect(skill).toContain('Occupancy blocking depends on the mode');
    expect(skill).not.toContain('Pathfinding blocked by water, blockers, units, and HQs');
    // 4.1.2：移动阻挡等共用规则只在骨架里定义一次，入口文件只写自己那一层。
    const sequentialSkeleton = await readFile('skill/sequential.md', 'utf8');
    expect(sequentialSkeleton).toContain('friendly and enemy');
    expect(sequentialSkeleton).toContain('no plan queue');
    expect(sequentialSkeleton).toContain('Living HQs also block');
    expect(standard).toContain('Runtime **creates headquarters**');
    expect(annihilation).toContain('There are no HQs at runtime');
    expect(simultaneous).toContain('Queued moves never unlock a path');
    for (const doc of [royale, fog]) {
      expect(doc).toContain('simultaneous.md');
    }
  });

  it('documents state shape, curl diagnostics, and idempotent retries', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');

    expect(skill).toContain('returns the game object **directly**');
    expect(skill).toContain('seat-keyed object, not an array');
    expect(skill).toContain('Idempotency-Key');
    expect(skill).toContain('Idempotent-Replay');
    expect(skill).toContain('discards the response body on HTTP 4xx/5xx');
    expect(skill).toContain('same key + different body');
  });

  it('documents heavy terrain demolition controls and constraints', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');

    expect(skill).toContain('POST /api/games/:id/demolish');
    expect(skill).toContain('{ "unitId": "...", "q": 0, "r": 0 }');
    expect(skill).toContain('**Only** `type === "heavy"`');
    expect(skill).toContain('**blocker**');
    expect(skill).toContain('demolish');
    expect(skill).toContain('costs 1 AP');
  });

  it('uses game cells as the authoritative map boundary', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');

    expect(skill).toContain('`game.cells` is the playable set');
    expect(skill).toContain('Do not treat `map.radius` as a walkable disk');
    expect(skill).toContain('Move/deploy/demolish targets must exist in `game.cells`');
  });
});

describe('AI player strategy', () => {
  it('rejects a radius-contained coordinate that is absent from game cells', async () => {
    const game = {
      map: { radius: 9, terrainCells: [] },
      cells: [{ q: 0, r: 0, terrain: 'plain' }],
    };
    const coordinate = { q: 9, r: 0 };
    const s = -coordinate.q - coordinate.r;
    expect(Math.max(Math.abs(coordinate.q), Math.abs(coordinate.r), Math.abs(s))).toBeLessThanOrEqual(game.map.radius);

    const ai = await import('../../skill/ai-player.mjs');

    expect(ai.isPassable(game, coordinate)).toBe(false);
    expect(ai.isPassable(game, { q: 0, r: 0 })).toBe(true);
  });

  it('deploys strategically before ordinary movement when supplies and actions remain', async () => {
    const app = await startTestServer();
    try {
      const { gameId } = await createGameAndJoin(app);
      const game = globalStore.get(gameId)! as any;
      game.resources.player_a.supplies = 120;

      const ai = await import('../../skill/ai-player.mjs');

      expect(ai.shouldStrategicDeploy(game, 'player_a')).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('targets the enemy headquarters in endgame push mode after turn 8 with three control points', async () => {
    const app = await startTestServer();
    const { gameId } = await createGameAndJoin(app);
    const game = globalStore.get(gameId)! as any;
    game.turn.turnNumber = 8;
    game.controlPoints[0].owner = 'player_a';
    game.controlPoints[1].owner = 'player_a';
    game.controlPoints[2].owner = 'player_a';
    const scout = game.units.find((u: any) => u.owner === 'player_a' && u.type === 'scout');

    const ai = await import('../../skill/ai-player.mjs');
    const goal = ai.movementGoal(game, 'player_a', scout);

    expect(goal.id).toBe(game.headquarters.player_b.id);
    await app.close();
  });

  it('moves damaged units toward owned repair points on typed maps', async () => {
    const app = await startTestServer();
    try {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/games',
        payload: { mapId: 'dual-lanes', playerName: 'A' },
      });
      const created = createRes.json() as { gameId: string; hostToken: string };
      const { gameId } = created;
      await app.inject({ method: 'POST', url: `/api/games/${gameId}/join`, payload: { name: 'B' } });
      await app.inject({
        method: 'POST',
        url: `/api/games/${gameId}/start`,
        headers: { 'X-Host-Token': created.hostToken },
      });
      const game = globalStore.get(gameId)! as any;
      const repair = game.controlPoints.find((point: any) => point.id === 'cp_nc');
      repair.owner = 'player_a';
      const damaged = {
        id: 'damaged',
        owner: 'player_a',
        type: 'infantry',
        q: -2,
        r: -4,
        hp: 40,
        maxHp: 100,
        attack: 30,
        defense: 8,
        moveRange: 3,
        attackRange: 1,
        cost: 45,
        alive: true,
        hasMoved: false,
        hasActed: false,
        actionSpent: false,
        canCapture: true,
      };
      game.units.push(damaged);

      const ai = await import('../../skill/ai-player.mjs');
      const goal = ai.movementGoal(game, 'player_a', damaged);

      expect(goal.id).toBe('cp_nc');
    } finally {
      await app.close();
    }
  });

  it('captures supplies early and targets the nearest enemy army afterward in annihilation mode', async () => {
    const app = await startTestServer();
    try {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/games',
        payload: { mapId: 'artillery-zone', maxPlayers: 2, playerName: 'A' },
      });
      const created = createRes.json() as { gameId: string; hostToken: string };
      await app.inject({ method: 'POST', url: `/api/games/${created.gameId}/join`, payload: { name: 'B' } });
      await app.inject({
        method: 'POST',
        url: `/api/games/${created.gameId}/start`,
        headers: { 'X-Host-Token': created.hostToken },
      });
      const game = globalStore.get(created.gameId)! as any;
      const owner = game.turn.currentPlayerId;
      const unit = game.units.find((candidate: any) => candidate.owner === owner && candidate.type === 'infantry');
      const ai = await import('../../skill/ai-player.mjs');

      expect(game.headquarters).toEqual({});
      const earlyGoal = ai.movementGoal(game, owner, unit);
      expect(earlyGoal.kind).toBe('supply');
      expect(earlyGoal.owner).toBeNull();

      game.turn.roundNumber = 5;
      game.turn.turnNumber = 5;
      const middleGoal = ai.movementGoal(game, owner, unit);
      expect(middleGoal.owner).not.toBe(owner);
      expect(middleGoal.alive).toBe(true);
    } finally {
      await app.close();
    }
  });
});
