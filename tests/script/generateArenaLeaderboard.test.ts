import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLeague,
  buildStrata,
  collectRegistry,
  evalProfileKeyOf,
  filterLatestProfiles,
  loadMatches,
  loadMapModes,
  mulberry32,
  RANDOM_MAP_MODES as LEADERBOARD_RANDOM_MAP_MODES,
} from '../../script/generateArenaLeaderboard.mjs';
import { RETIRED_VERSIONS } from '../../script/modelStatus.mjs';
import { RANDOM_MAP_MODES } from '../../src/config/randomMap.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const VALID = 'hex_ppo_v2.2.0_20260827_120K.zip';
const RETIRED = 'hex_ppo_v2.1.8_20260827_920K.zip';
const V1 = 'hex_ppo_v1.0.0_20260824_120K.zip';

let tempDir: string | null = null;

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

function makeModelsDir(files: string[]) {
  tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-'));
  for (const f of files) writeFileSync(join(tempDir, f), 'zip');
  return tempDir;
}

describe('RETIRED_VERSIONS', () => {
  it('派生自 MODEL_STATUS_BY_VERSION 的 retired 条目', () => {
    expect([...RETIRED_VERSIONS].sort()).toEqual(['v2.1.1', 'v2.1.4', 'v2.1.5', 'v2.1.6', 'v2.1.8']);
  });
});

describe('evalProfile 最新档案过滤', () => {
  it('每个模式只保留最新出现的档案，旧口径对局不再混池；无档案模式兼容旧数据', () => {
    const rows = [
      { rulesKey: 'sequential+headquarters', evalProfileKey: 'old' },
      { rulesKey: 'sequential+headquarters', evalProfileKey: 'new' },
      { rulesKey: 'sequential+headquarters', evalProfileKey: null },
      { rulesKey: 'sequential+headquarters', evalProfileKey: 'old-2' },
      { rulesKey: 'sequential+headquarters', evalProfileKey: 'new' },
      { rulesKey: 'simultaneous+headquarters', evalProfileKey: null },
      { rulesKey: 'simultaneous+headquarters', evalProfileKey: null },
    ];
    const result = filterLatestProfiles(rows);
    expect(result.dropped).toBe(3);
    expect(result.matches.map(row => row.evalProfileKey)).toEqual(['new', 'new', null, null]);
    expect(result.profiles.get('sequential+headquarters')).toBe('new');
    expect(result.profiles.has('simultaneous+headquarters')).toBe(false);
  });

  it('档案键以键序无关的规范 JSON 表示，无档案/非法档案返回 null', () => {
    expect(evalProfileKeyOf({ b: 2, a: 1 })).toBe(evalProfileKeyOf({ a: 1, b: 2 }));
    expect(evalProfileKeyOf(null)).toBeNull();
    expect(evalProfileKeyOf([])).toBeNull();
  });
});

describe('collectRegistry 跳过作废模型', () => {
  it('作废版本不注册、也不进未参评区；v1.0.0 仍进未参评区', () => {
    const { registry, excluded } = collectRegistry(makeModelsDir([VALID, RETIRED, V1]), []);
    expect(registry.has(VALID)).toBe(true);
    expect(registry.has(RETIRED)).toBe(false);
    expect(excluded.map(x => x.id)).toEqual([V1]);
  });
});

describe('loadMatches 过滤作废模型对局', () => {
  it('作废模型参与的对局整局丢弃并计数，不计入未知模型警告', () => {
    const dir = makeModelsDir([VALID, V1]);
    const stats = join(dir, 'matches.jsonl');
    const line = (a: string, b: string, winner: string) =>
      JSON.stringify({ map: 'default', players: { player_a: a, player_b: b }, winner }) + '\n';
    writeFileSync(stats,
      line(VALID, RETIRED, VALID) +
      line(RETIRED, VALID, RETIRED) +
      line(VALID, V1, VALID));

    const registry = collectRegistry(dir, []).registry;
    const { matches, warnings, retiredDropped } = loadMatches(stats, registry);
    expect(matches).toHaveLength(1);
    expect(matches[0].playerA).toBe(VALID);
    expect(matches[0].playerB).toBe(V1);
    expect(retiredDropped).toBe(2);
    expect(warnings).toHaveLength(0);
  });
});

describe('loadMatches winner 校验（审计 #76）', () => {
  it('winner 必须是座位选手/draw/null：第三名注册选手、未知名字、缺失、非字符串整行丢弃+warning', () => {
    const dir = makeModelsDir([VALID]);
    const stats = join(dir, 'matches.jsonl');
    const a = VALID;
    const b = 'algo_threat@v1';
    const line = (winner: unknown, omit = false) => JSON.stringify({
      map: 'default',
      players: { player_a: a, player_b: b },
      ...(omit ? {} : { winner }),
    }) + '\n';
    writeFileSync(stats,
      line(a) +                    // 合法：座位 a 胜
      line(b) +                    // 合法：座位 b 胜
      line('draw') +               // 合法：平局
      line(null) +                 // 合法：无胜者
      line('algo_greedy@v1') +     // 第三名已注册选手（旧逻辑会被当 player_b 获胜）
      line('no-such-participant') + // 未知名字
      line(undefined, true) +      // 缺失 winner
      line(42));                   // 非字符串
    const { registry } = collectRegistry(dir);
    expect(registry.has('algo_greedy@v1')).toBe(true); // 确认是已注册的第三名，而非未知名字
    const { matches, warnings } = loadMatches(stats, registry);
    expect(matches.map(m => m.winner)).toEqual([a, b, 'draw', null]);
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toContain('line 5');
    expect(warnings[0]).toContain('winner');
    expect(warnings[0]).toContain('algo_greedy@v1');
    expect(warnings[1]).toContain('line 6');
    expect(warnings[2]).toContain('line 7');
    expect(warnings[3]).toContain('line 8');
  });
});

describe('按玩法模式归档对局', () => {
  // 跨语言副本：src/config/randomMap.ts（权威）、本脚本、rl/evaluation/{round_robin,evaluate_cross}.py
  // 各有一份 RANDOM_MAP_MODES，Python 两份已有 tests/rl 互等断言，本脚本此前没有任何锁定。
  // 漏改的后果很具体：随机图对局会掉进「未知地图按 standard」的兜底，把歼灭/歼灭+同时局
  // 算进顺序榜，所以这里直接对齐权威表。
  it('随机图 id → 模式与 src/config/randomMap.ts 完全一致', () => {
    expect(LEADERBOARD_RANDOM_MAP_MODES).toEqual(RANDOM_MAP_MODES);
  });

  it('loadMapModes 读取地图 mode，未知地图按 standard 兼容', () => {
    const modes = loadMapModes();
    expect(modes.get('default')).toBe('standard');
    expect(modes.get('standoff')).toBe('simultaneous');
    expect(modes.get('snowflake')).toBe('royale');
    expect(modes.get('random')).toBe('standard');
    expect(modes.get('unknown-map')).toBeUndefined();
  });

  it('loadMatches 给每条对局写入地图对应模式', () => {
    const dir = makeModelsDir([VALID]);
    const stats = join(dir, 'matches.jsonl');
    const line = (map: string, a: string, b: string, winner: string) =>
      JSON.stringify({ map, players: { player_a: a, player_b: b }, winner }) + '\n';
    writeFileSync(stats,
      line('default', VALID, 'algo_threat@v1', VALID) +
      line('standoff', 'algo_dest-prob@v2', 'algo_kriegspiel@v2', 'algo_dest-prob@v2'));
    const { registry } = collectRegistry(dir);
    const { matches } = loadMatches(stats, registry, loadMapModes());
    expect(matches.map(m => m.mode)).toEqual(['standard', 'simultaneous']);
  });

  it('主脚本把不同模式的参与者与评分池完全分开', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-modes-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    const line = (map: string, a: string, b: string, winner: string) =>
      JSON.stringify({ map, players: { player_a: a, player_b: b }, winner }) + '\n';
    writeFileSync(statsFile,
      line('default', VALID, 'algo_threat@v1', VALID) +
      line('standoff', 'algo_dest-prob@v2', 'algo_kriegspiel@v2', 'algo_dest-prob@v2'));

    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.maps).toBeUndefined();
    expect(payload.modes.map((m: { id: string }) => m.id)).toEqual(['standard', 'simultaneous']);

    const standard = payload.modes.find((m: { id: string }) => m.id === 'standard');
    const simultaneous = payload.modes.find((m: { id: string }) => m.id === 'simultaneous');
    expect(standard.maps.all.models.map((m: { id: string }) => m.id)).toContain(VALID);
    expect(standard.maps.all.models.map((m: { id: string }) => m.id)).toContain('algo_threat@v1');
    expect(standard.maps.all.models.map((m: { id: string }) => m.id)).not.toContain('algo_dest-prob@v2');
    expect(simultaneous.maps.all.models.map((m: { id: string }) => m.id)).toEqual(
      expect.arrayContaining(['algo_dest-prob@v2', 'algo_kriegspiel@v2', 'algo_matrix-eq@v2', 'algo_random-sim@v2']),
    );
    expect(simultaneous.maps.all.models.map((m: { id: string }) => m.id)).not.toContain(VALID);
    expect(simultaneous.games).toBe(1);
    expect(simultaneous.maps.all.models.find((m: { id: string }) => m.id === 'algo_dest-prob@v2').games).toBe(1);
  });
});

describe('collectRegistry 内置算法混池注册', () => {
  it('缺省注册全部算法为 algo_<name>@<版本>，与模型同池且带展示元数据', () => {
    const { registry } = collectRegistry(makeModelsDir([VALID]));
    const threat = registry.get('algo_threat@v1');
    expect(threat).toMatchObject({
      kind: 'algorithm', name: 'threat', displayName: '威胁感知算法', version: 'v1',
    });
    expect(registry.get('algo_greedy@v1')).toBeTruthy();
    expect(registry.get(VALID).kind).toBe('model');
  });

  it('loadMatches 接受带版本 id 的模型×算法/算法×算法对局并按参与者校验', () => {
    const dir = makeModelsDir([VALID]);
    const stats = join(dir, 'matches.jsonl');
    const { registry } = collectRegistry(dir);
    const line = (a: string, b: string, winner: string) =>
      JSON.stringify({ map: 'default', players: { player_a: a, player_b: b }, winner }) + '\n';
    writeFileSync(stats,
      line('algo_threat@v1', 'algo_greedy@v1', 'algo_threat@v1') +
      line(VALID, 'algo_threat@v1', 'algo_threat@v1'));
    const { matches, warnings } = loadMatches(stats, registry);
    expect(matches).toHaveLength(2);
    expect(warnings).toHaveLength(0);
    expect(matches[1].winner).toBe('algo_threat@v1');
  });

  it('不带版本的旧式算法 id（algo_<name>）不在注册表中', () => {
    const { registry } = collectRegistry(makeModelsDir([VALID]));
    expect(registry.has('algo_threat')).toBe(false);
  });

  it('只注册当前算法版本，不再登记 verdict v1', () => {
    const { registry } = collectRegistry(makeModelsDir([VALID]));
    expect(registry.has('algo_verdict@v2')).toBe(true);
    expect(registry.has('algo_verdict@v1')).toBe(false);
  });

  it('清空某算法数据后只出现当前版本行', () => {
    const dir = makeModelsDir([VALID]);
    const stats = join(dir, 'matches.jsonl');
    const out = join(dir, 'lb.json');
    const line = (a: string, b: string, winner: string) =>
      JSON.stringify({ map: 'default', players: { player_a: a, player_b: b }, winner }) + '\n';
    writeFileSync(stats, line('algo_threat@v1', VALID, 'algo_threat@v1'));
    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', stats, '--out', out,
        '--models-dir', dir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(out, 'utf8'));
    const rows = payload.modes.find((m: { id: string }) => m.id === 'standard').maps.all.models;
    expect(rows.some((r: { id: string }) => r.id === 'algo_verdict@v1')).toBe(false);
    expect(rows.some((r: { id: string }) => r.id === 'algo_verdict@v2')).toBe(true);
  });
});

describe('决策耗时字段（matches.jsonl decisionSec/decisionCount）', () => {
  it('loadMatches 保留 per-seat 决策计时，旧记录缺字段记 null', () => {
    const dir = makeModelsDir([VALID]);
    const stats = join(dir, 'matches.jsonl');
    writeFileSync(stats,
      JSON.stringify({ map: 'default', players: { player_a: VALID, player_b: 'algo_threat@v1' }, winner: VALID,
        decisionSec: { player_a: 0.9, player_b: 0.1 }, decisionCount: { player_a: 30, player_b: 10 } }) + '\n' +
      JSON.stringify({ map: 'default', players: { player_a: 'algo_threat@v1', player_b: VALID }, winner: 'algo_threat@v1' }) + '\n');
    const { registry } = collectRegistry(dir);
    const { matches, warnings } = loadMatches(stats, registry);
    expect(warnings).toHaveLength(0);
    expect(matches[0].decisionSec).toEqual({ player_a: 0.9, player_b: 0.1 });
    expect(matches[0].decisionCount).toEqual({ player_a: 30, player_b: 10 });
    expect(matches[1].decisionSec).toEqual({ player_a: null, player_b: null });
    expect(matches[1].decisionCount).toEqual({ player_a: null, player_b: null });
  });

  it('主脚本按座位聚合 avgDecisionMs，不带计时的对局不稀释均值', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-decision-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    writeFileSync(statsFile,
      JSON.stringify({ map: 'default', players: { player_a: VALID, player_b: 'algo_threat@v1' }, winner: VALID,
        decisionSec: { player_a: 0.9, player_b: 0.1 }, decisionCount: { player_a: 30, player_b: 10 } }) + '\n' +
      JSON.stringify({ map: 'default', players: { player_a: 'algo_threat@v1', player_b: VALID }, winner: 'algo_threat@v1' }) + '\n');

    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    const rows = payload.modes.find((m: { id: string }) => m.id === 'standard').maps.all.models;
    expect(rows.find((m: { id: string }) => m.id === VALID).avgDecisionMs).toBe(30); // 0.9s / 30 次
    expect(rows.find((m: { id: string }) => m.id === 'algo_threat@v1').avgDecisionMs).toBe(10); // 0.1s / 10 次
  });
});

describe('先手胜率与换座胜率差（2026-10-30）', () => {
  it('overview 带先手胜率，h2h 带换座胜率差', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-seat-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    const line = (a: string, b: string, winner: string) =>
      JSON.stringify({ map: 'default', players: { player_a: a, player_b: b }, winner }) + '\n';
    // algo_threat 先手赢、后手输（强先手依赖）；两局均为先手（player_a 座）胜。
    writeFileSync(statsFile,
      line('algo_threat@v1', VALID, 'algo_threat@v1') +
      line(VALID, 'algo_threat@v1', VALID));
    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    const all = payload.modes.find((m: { id: string }) => m.id === 'standard').maps.all;
    expect(all.overview.firstSeatWinRate).toBe(1); // 两局均为先手胜
    const h = all.h2h.find((x: { a: string }) => x.a === 'algo_threat@v1');
    // algo_threat 先手 1/1 赢、后手 0/1 赢 → 换座胜率差 1.0。
    expect(h.aFirstWinRate).toBe(1);
    expect(h.aSecondWinRate).toBe(0);
    expect(h.aSeatSwing).toBe(1);
  });
});

describe('三人顺序模式独立 PL 分榜', () => {
  const lineup = ['algo_greedy@v1', 'algo_random@v1', 'algo_threat@v1'];

  function threePlayerLines(options: {
    map?: string;
    rulesVersion?: string;
    lineup?: string[];
  } = {}) {
    const {
      map = 'multiplayer-ring',
      rulesVersion = 'standard-3p-v1',
      lineup: seats = lineup,
    } = options;
    const rotations = [[0, 1, 2], [1, 2, 0], [2, 0, 1]];
    const lines = [];
    let gameIndex = 1;
    for (const [direction, base] of [
      ['forward', [0, 1, 2]],
      ['reverse', [0, 2, 1]],
    ] as const) {
      for (const [rotation, order] of rotations.entries()) {
        const seatOrder = order.map(index => seats[base[index]]);
        const schedule = {
          gameIndex, lineupId: 'lineup-1', superblockId: 'sb-1',
          blockId: `sb-1-${direction}`, direction, rotation,
          seatOrder, firstSeat: 0, mapSeed: null, gameSeed: 'seed-1', manifestHash: 'manifest-1',
        };
        lines.push(JSON.stringify({
          map,
          players: { player_a: seatOrder[0], player_b: seatOrder[1], player_c: seatOrder[2] },
          winner: seatOrder[0], playerCount: 3, rulesVersion,
          rankGroups: [[seatOrder[0]], [seatOrder[1]], [seatOrder[2]]],
          manifestHash: 'manifest-1', schedule, rounds: 12, seed: null,
        }));
        gameIndex += 1;
      }
    }
    return lines;
  }

  it('三人 winner 与座位/rankGroups 不一致整行丢弃+warning（审计 #76）', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-three-winner-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    const base = JSON.parse(threePlayerLines()[0]);
    const variant = (patch: Record<string, unknown>, omitWinner = false) => {
      const record = { ...base, ...patch };
      if (omitWinner) delete record.winner;
      return JSON.stringify(record);
    };
    writeFileSync(statsFile, [
      variant({ winner: 'algo_matrix-eq@v2' }), // 已注册但不在座位上
      variant({ winner: base.rankGroups[1][0] }), // 在座位上但不是头名组
      variant({ winner: 'draw' }), // 同归于尽：draw 而头名组单人，合法
      variant({}, true), // 缺失 winner 的旧行兼容（评分依据是 rankGroups）
      variant({ winner: base.rankGroups[0][0] }), // 合法头名
    ].join('\n') + '\n');
    const registry = collectRegistry(modelsDir).registry;
    expect(registry.has('algo_matrix-eq@v2')).toBe(true);
    const loaded = loadMatches(statsFile, registry, loadMapModes());
    expect(loaded.multiplayerMatches).toHaveLength(3);
    expect(loaded.warnings).toHaveLength(2);
    expect(loaded.warnings[0]).toContain('line 1');
    expect(loaded.warnings[0]).toContain('winner');
    expect(loaded.warnings[1]).toContain('line 2');
  });

  it('三人记录与双人 BT 池分离，并生成完整 superblock 的独立分榜', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-three-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    writeFileSync(statsFile, threePlayerLines().join('\n') + '\n');

    const registry = collectRegistry(modelsDir).registry;
    const loaded = loadMatches(statsFile, registry, loadMapModes());
    expect(loaded.matches).toHaveLength(0);
    expect(loaded.multiplayerMatches).toHaveLength(6);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.multiplayerMatches[0].rankGroups).toHaveLength(3);

    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.modes).toEqual([]);
    expect(payload.divisions).toHaveLength(1);
    const division = payload.divisions[0];
    expect(division).toMatchObject({
      mode: 'standard', playerCount: 3, rulesVersion: 'standard-3p-v1', games: 6,
    });
    expect(division.maps.all.overview).toMatchObject({
      games: 6, superblockCount: 1, quarantinedSuperblocks: 0,
    });
    const played = division.maps.all.models.filter((model: { games: number }) => model.games > 0);
    expect(played).toHaveLength(3);
    expect(played.every((model: { games: number }) => model.games === 6)).toBe(true);
    expect(division.maps.all.models.filter((model: { games: number }) => model.games === 0)).toHaveLength(4);
    expect(payload.registry['algo_threat@v1'].playerCounts).toEqual([2, 3]);
    expect(payload.registry['algo_verdict@v2'].playerCounts).toEqual([2, 3]);
  });

  it('歼灭模式三人记录自成一份分榜，不与顺序三人榜合并', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-three-annihilation-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    writeFileSync(statsFile, threePlayerLines({
      map: 'artillery-zone',
      rulesVersion: 'annihilation-3p-v1',
      lineup: ['algo_random-annihilation@v1', 'algo_shrinkroll@v1', 'algo_vortex@v1'],
    }).join('\n') + '\n');

    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.modes).toEqual([]);
    expect(payload.divisions).toHaveLength(1);
    expect(payload.divisions[0]).toMatchObject({
      id: 'annihilation-3p-annihilation-3p-v1',
      label: '歼灭模式 · 三人',
      mode: 'annihilation',
      playerCount: 3,
      rulesVersion: 'annihilation-3p-v1',
      games: 6,
    });
    expect(payload.divisions[0].maps.all.overview).toMatchObject({
      games: 6, superblockCount: 1, quarantinedSuperblocks: 0,
    });
    // 歼灭三人榜只列歼灭算法（3 个上场 + 2 个零局），不把顺序算法拉进名册。
    expect(payload.divisions[0].maps.all.models).toHaveLength(5);
    expect(payload.divisions[0].maps.all.models.filter((model: { games: number }) => model.games > 0))
      .toHaveLength(3);
    expect(payload.registry['algo_shrinkroll@v1'].playerCounts).toEqual([2, 3]);
  });

  it('同时回合三人记录自成一份分榜，规则版本用 simultaneous-3p-v1', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-three-simultaneous-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    writeFileSync(statsFile, threePlayerLines({
      map: 'standoff',
      rulesVersion: 'simultaneous-3p-v1',
      lineup: ['algo_dest-prob@v2', 'algo_random-sim@v2', 'algo_tempo@v1'],
    }).join('\n') + '\n');

    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.modes).toEqual([]);
    expect(payload.divisions).toHaveLength(1);
    const division = payload.divisions[0];
    expect(division).toMatchObject({
      id: 'simultaneous-3p-simultaneous-3p-v1',
      label: '同时模式 · 三人',
      mode: 'simultaneous',
      playerCount: 3,
      rulesVersion: 'simultaneous-3p-v1',
      games: 6,
    });
    expect(division.maps.all.overview).toMatchObject({
      games: 6, superblockCount: 1, quarantinedSuperblocks: 0,
    });
    // 同时回合三人榜列全部 8 个同时回合算法（3 个上场 + 5 个零局），不混入顺序/歼灭算法。
    expect(division.maps.all.models).toHaveLength(8);
    expect(division.maps.all.models.filter((model: { games: number }) => model.games > 0)).toHaveLength(3);
    expect(payload.registry['algo_tempo@v1'].playerCounts).toEqual([2, 3]);
    expect(payload.registry['algo_tempo@v1'].modes).toEqual(['simultaneous']);
  });

  it('歼灭+同时三人记录自成一份分榜，规则版本用 royale-3p-v1', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-three-royale-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    writeFileSync(statsFile, threePlayerLines({
      map: 'snowflake',
      rulesVersion: 'royale-3p-v1',
      lineup: ['algo_random-royale@v1', 'algo_echelon@v1', 'algo_apex@v1'],
    }).join('\n') + '\n');

    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.modes).toEqual([]);
    expect(payload.divisions).toHaveLength(1);
    const division = payload.divisions[0];
    expect(division).toMatchObject({
      id: 'royale-3p-royale-3p-v1',
      label: '歼灭+同时 · 三人',
      mode: 'royale',
      playerCount: 3,
      rulesVersion: 'royale-3p-v1',
      games: 6,
    });
    expect(division.maps.all.overview).toMatchObject({
      games: 6, superblockCount: 1, quarantinedSuperblocks: 0,
    });
    // 歼灭+同时三人榜列全部 5 个歼灭+同时算法（3 个上场 + 2 个零局），不混入其它模式算法。
    expect(division.maps.all.models).toHaveLength(5);
    expect(division.maps.all.models.filter((model: { games: number }) => model.games > 0)).toHaveLength(3);
    expect(payload.registry['algo_apex@v1'].playerCounts).toEqual([2, 3]);
    expect(payload.registry['algo_apex@v1'].modes).toEqual(['royale']);
  });

  it('残缺三人块不进入评分但保留隔离计数', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-three-partial-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    writeFileSync(statsFile, threePlayerLines().slice(0, 5).join('\n') + '\n');
    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.divisions[0].maps.all.overview).toMatchObject({
      games: 0, superblockCount: 0, quarantinedSuperblocks: 1,
    });
  });
});

describe('端到端冒烟：spawn 真脚本覆盖 main() 独有路径', () => {
  const line = (a: string, b: string, winner: string) =>
    JSON.stringify({ map: 'default', players: { player_a: a, player_b: b }, winner }) + '\n';
  const EXTRA_ZIP = 'hex_ppo_v2.3.2_20260829_340K.zip';

  it('main() 全链路出榜，模型/算法两类状态都走到（registry 组装仅 main 里有，曾因常量迁移漏 import 裸引用）', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-lb-smoke-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'lb.json');
    // 参与者用注册算法 + 自建模型 zip：v2.2.0 / v2.3.2 走默认 legacy、
    // 算法走 builtin；两条分支都在 main() 的 registry 组装里。
    writeFileSync(statsFile,
      line(VALID, EXTRA_ZIP, EXTRA_ZIP) +
      line(VALID, 'algo_threat@v1', VALID));

    // --models-dir 指向自建临时目录：真 rl/models 是 gitignored 的本机产物，CI 检出上没有。
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    writeFileSync(join(modelsDir, EXTRA_ZIP), 'zip');

    const result = spawnSync(
      process.execPath,
      ['script/generateArenaLeaderboard.mjs', '--stats-file', statsFile, '--out', outFile,
        '--models-dir', modelsDir],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.registry[VALID].status).toBe('legacy');
    expect(payload.registry[EXTRA_ZIP].status).toBe('legacy');
    expect(payload.registry['algo_threat@v1'].status).toBe('builtin');
  });
});

describe('bootstrap 分层包含规则轴', () => {
  it('does not let another rulesKey on the same pair/map contaminate the confidence interval', () => {
    const ids = ['apex', 'rival'];
    const indexOf = new Map(ids.map((id, index) => [id, index]));
    const gamesA = Array.from({ length: 20 }, () => ({
      playerA: 'apex', playerB: 'rival', map: 'shared-map',
      rulesKey: 'sequential+headquarters', winner: 'apex',
    }));
    const gamesB = Array.from({ length: 20 }, () => ({
      playerA: 'apex', playerB: 'rival', map: 'shared-map',
      rulesKey: 'simultaneous+annihilation', winner: 'rival',
    }));
    const strata = buildStrata([...gamesA, ...gamesB]);
    expect(strata.size).toBe(2);
    const league = buildLeague(gamesA, ids, indexOf, strata, 200, () => mulberry32(123));
    const apex = league.models.find(model => model.id === 'apex')!;
    expect(apex.rating).toBe(1823);
    expect(apex.rating!).toBeGreaterThanOrEqual(apex.ratingLo!);
    expect(apex.rating!).toBeLessThanOrEqual(apex.ratingHi!);
  });
});
