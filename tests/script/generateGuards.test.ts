import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { writeJsonAtomic } from '../../script/lib/generateCommon.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VALID = 'hex_ppo_v2.2.0_20260827_120K.zip';
const SENTINEL = '{"sentinel":true}\n';

let tempDir: string | null = null;

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

function makeTempDir() {
  tempDir = mkdtempSync(join(tmpdir(), 'gen-guards-'));
  return tempDir;
}

function run(script: string, args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
}

function hash(file: string) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** 预置哨兵产物，断言拒绝生成时哈希不变。 */
function sentinelOut(dir: string) {
  const out = join(dir, 'out.json');
  writeFileSync(out, SENTINEL);
  return { out, before: hash(out) };
}

const line = (a: string, b: string, winner: string, extra: object = {}) =>
  JSON.stringify({ map: 'default', players: { player_a: a, player_b: b }, winner, ...extra }) + '\n';

describe('审计 78：源数据缺失拒绝覆盖已跟踪产物', () => {
  it('榜单：matches.jsonl 缺失时非零退出且产物不变，--allow-incomplete 才放行', () => {
    const dir = makeTempDir();
    const modelsDir = join(dir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    const { out, before } = sentinelOut(dir);
    const args = [
      '--stats-file', join(dir, 'no-matches.jsonl'), '--out', out,
      '--models-dir', modelsDir, '--bootstrap', '0', '--bootstrap-per-map', '0',
    ];
    const refused = run('script/generateArenaLeaderboard.mjs', args);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('拒绝覆盖');
    expect(hash(out)).toBe(before);

    const allowed = run('script/generateArenaLeaderboard.mjs', [...args, '--allow-incomplete']);
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(hash(out)).not.toBe(before);
  });

  it('榜单：模型目录缺失时即使对局全是算法也拒绝（防 RL 模型整段抹掉）', () => {
    const dir = makeTempDir();
    const statsFile = join(dir, 'matches.jsonl');
    writeFileSync(statsFile, line('algo_threat@v1', 'algo_verdict@v2', 'algo_threat@v1'));
    const { out, before } = sentinelOut(dir);
    const result = run('script/generateArenaLeaderboard.mjs', [
      '--stats-file', statsFile, '--out', out,
      '--models-dir', join(dir, 'no-models'),
      '--bootstrap', '0', '--bootstrap-per-map', '0',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('模型目录不可读');
    expect(hash(out)).toBe(before);
  });

  it('榜单：模型目录存在但没有任何合法模型时同样拒绝（空目录绕过缺失检查）', () => {
    const dir = makeTempDir();
    const modelsDir = join(dir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, 'not-a-model.txt'), 'placeholder');
    const statsFile = join(dir, 'matches.jsonl');
    writeFileSync(statsFile, line('algo_threat@v1', 'algo_verdict@v2', 'algo_threat@v1'));
    const { out, before } = sentinelOut(dir);
    const args = [
      '--stats-file', statsFile, '--out', out, '--models-dir', modelsDir,
      '--bootstrap', '0', '--bootstrap-per-map', '0',
    ];
    const result = run('script/generateArenaLeaderboard.mjs', args);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('没有任何可识别的 RL 模型');
    expect(hash(out)).toBe(before);

    const allowed = run('script/generateArenaLeaderboard.mjs', [...args, '--allow-incomplete']);
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(hash(out)).not.toBe(before);
  });

  it('榜单：未知参与者占比异常时拒绝', () => {
    const dir = makeTempDir();
    const modelsDir = join(dir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    const statsFile = join(dir, 'matches.jsonl');
    let content = line(VALID, 'algo_threat@v1', VALID);
    for (let i = 0; i < 9; i++) {
      content += line(`hex_ppo_v9.9.${i}_20260101_1K.zip`, 'algo_threat@v1', 'algo_threat@v1');
    }
    writeFileSync(statsFile, content);
    const { out, before } = sentinelOut(dir);
    const result = run('script/generateArenaLeaderboard.mjs', [
      '--stats-file', statsFile, '--out', out, '--models-dir', modelsDir,
      '--bootstrap', '0', '--bootstrap-per-map', '0',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('未知参与者');
    expect(hash(out)).toBe(before);
  });

  it('榜单：winner 非法行占比异常时拒绝，不能静默截断评分池', () => {
    const dir = makeTempDir();
    const modelsDir = join(dir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    const statsFile = join(dir, 'matches.jsonl');
    let content = line(VALID, 'algo_threat@v1', VALID);
    for (let i = 0; i < 9; i++) content += line(VALID, 'algo_threat@v1', 'algo_greedy@v1');
    writeFileSync(statsFile, content);
    const { out, before } = sentinelOut(dir);
    const result = run('script/generateArenaLeaderboard.mjs', [
      '--stats-file', statsFile, '--out', out, '--models-dir', modelsDir,
      '--bootstrap', '0', '--bootstrap-per-map', '0',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('winner 非法行');
    expect(hash(out)).toBe(before);
  });

  it('玩法统计：明细覆盖率不足时拒绝，--no-details 显式降级可生成', () => {
    const dir = makeTempDir();
    const modelsDir = join(dir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, VALID), 'zip');
    const statsFile = join(dir, 'matches.jsonl');
    writeFileSync(statsFile, line(VALID, 'algo_threat@v1', VALID, {
      detailFile: 'arena/details/no-such-detail.jsonl', gameIndex: 0,
    }));
    const notesFile = join(dir, 'notes.md');
    writeFileSync(notesFile, '# notes\n');
    const leaderboardFile = join(dir, 'leaderboard.json');
    writeFileSync(leaderboardFile, '{}');
    const { out, before } = sentinelOut(dir);
    const args = [
      '--stats-file', statsFile, '--out', out, '--models-dir', modelsDir,
      '--notes', notesFile, '--leaderboard', leaderboardFile,
    ];
    const refused = run('script/generateArenaStats.mjs', args);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('明细覆盖率');
    expect(hash(out)).toBe(before);

    const allowed = run('script/generateArenaStats.mjs', [...args, '--no-details']);
    expect(allowed.status, allowed.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(out, 'utf8'));
    expect(payload.source.matchCount).toBe(1);
    expect(payload.source.detailCoverage).toBeNull();
  });

  it('回放统计：无有效回放时拒绝覆盖（stats / fun-stats）', () => {
    const dir = makeTempDir();
    const records = join(dir, 'records');
    mkdirSync(records, { recursive: true });
    const { out, before } = sentinelOut(dir);
    const stats = run('script/generateStats.mjs', [
      '--records', records, '--out', out, '--no-cache',
    ]);
    expect(stats.status).not.toBe(0);
    expect(hash(out)).toBe(before);

    const matchesFile = join(dir, 'matches.json');
    writeFileSync(matchesFile, JSON.stringify({ matches: [], warnings: [] }));
    const fun = run('script/generateFunStats.mjs', [
      '--matches-file', matchesFile, '--out', out, '--no-cache',
    ]);
    expect(fun.status).not.toBe(0);
    expect(hash(out)).toBe(before);
  });

  it('地图指纹：地图目录缺失时拒绝，--allow-incomplete 才写 error 条目', () => {
    const dir = makeTempDir();
    const { out, before } = sentinelOut(dir);
    const args = ['--maps-dir', join(dir, 'no-maps'), '--out', out];
    const refused = run('script/generateArenaMapFingerprint.mjs', args);
    expect(refused.status).not.toBe(0);
    expect(hash(out)).toBe(before);

    const allowed = run('script/generateArenaMapFingerprint.mjs', [...args, '--allow-incomplete']);
    expect(allowed.status, allowed.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(out, 'utf8'));
    expect(payload.maps[0].error).toContain('cannot read');
  });
});

describe('审计 88：严格参数解析', () => {
  const scripts = [
    'script/generateStats.mjs',
    'script/generateFunStats.mjs',
    'script/generateArenaLeaderboard.mjs',
    'script/generateArenaStats.mjs',
    'script/generateArenaMapFingerprint.mjs',
    'script/statsAll.mjs',
  ];

  it.each(scripts)('%s 未知选项非零退出并打印 usage', (script) => {
    const result = run(script, ['--outt', 'x.json']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('未知选项');
    expect(result.stderr).toContain('Usage:');
  });

  it.each(scripts)('%s --help 退出 0 并打印 usage', (script) => {
    const result = run(script, ['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage:');
  });

  it('缺值、重复指定、非法数值、位置参数一律拒绝', () => {
    const dir = makeTempDir();
    const { out, before } = sentinelOut(dir);
    const cases: string[][] = [
      ['--out'],
      ['--out', out, '--out', out],
      ['--bootstrap', '-1'],
      ['--bootstrap', 'abc'],
      ['--bootstrap', '1.5'],
      ['--target-games', '0'],
      ['--', 'extra'],
      ['positional'],
    ];
    for (const args of cases) {
      const result = run('script/generateArenaLeaderboard.mjs', args);
      expect(result.status, args.join(' ')).not.toBe(0);
      expect(result.stderr, args.join(' ')).toContain('Usage:');
    }
    expect(hash(out)).toBe(before);
  });
});

describe('审计 80：writeJsonAtomic', () => {
  it('写入与覆盖后内容完整且不留临时文件', () => {
    const dir = makeTempDir();
    const file = join(dir, 'nested', 'data.json');
    writeJsonAtomic(file, { a: 1 });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ a: 1 });
    writeJsonAtomic(file, { a: 2, b: [1, 2, 3] });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ a: 2, b: [1, 2, 3] });
    expect(readdirSync(join(dir, 'nested'))).toEqual(['data.json']);
  });

  it('目标不可替换时抛错且清理临时文件', () => {
    const dir = makeTempDir();
    const target = join(dir, 'occupied');
    mkdirSync(target);
    writeFileSync(join(target, 'keep.txt'), 'keep');
    expect(() => writeJsonAtomic(target, { a: 1 })).toThrow();
    expect(existsSync(join(target, 'keep.txt'))).toBe(true);
    expect(readdirSync(dir)).toEqual(['occupied']);
  });
});
