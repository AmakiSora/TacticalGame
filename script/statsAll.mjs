#!/usr/bin/env node
// stats-all 编排：回放解析只做一次，generateStats 把 matches 落临时文件，
// generateFunStats 直接复用；arena 两条链路保持独立。
//
// 事务口径（审计 78/80）：五阶段全部先输出到 temp/ 下的暂存目录，逐个校验
// JSON 可解析后才统一发布到 public/data/。任一阶段失败（包括源数据缺失被
// 预检拒绝）时正式产物保持上一版，不留部分新、部分旧的混合版本；发布本身
// 是逐文件原子 rename（同文件系统），跨文件仍非严格原子，但窗口只剩五次
// rename。--allow-incomplete 透传给各生成器，显式允许降级生成。
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStrictArgs, runGeneratorMain } from './lib/generateCommon.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = dirname(SCRIPT_DIR);
const node = process.execPath;

function main() {
  const values = parseStrictArgs(process.argv.slice(2), {
    usage: 'node script/statsAll.mjs [--allow-incomplete]',
    options: {
      '--allow-incomplete': { key: 'allowIncomplete', kind: 'flag' },
    },
  });
  const passthrough = values.allowIncomplete ? ['--allow-incomplete'] : [];

  const stagingDir = join(
    PROJECT_DIR, 'temp', `stats-all-staging-${process.pid}-${Date.now()}`,
  );
  mkdirSync(stagingDir, { recursive: true });
  const staged = name => join(stagingDir, name);
  const matchesFile = staged('stats-matches.json');

  // [脚本, 参数, 暂存产物, 正式产物]；arena-stats 的榜单输入指向暂存榜单，
  // 与旧顺序（先写正式榜单再读）口径一致，但不提前触碰正式产物。
  const steps = [
    ['script/generateStats.mjs',
      ['--out', staged('stats.json'), '--dump-matches', matchesFile, ...passthrough],
      staged('stats.json'), join(PROJECT_DIR, 'public', 'data', 'stats.json')],
    ['script/generateFunStats.mjs',
      ['--out', staged('fun-stats.json'), '--matches-file', matchesFile, ...passthrough],
      staged('fun-stats.json'), join(PROJECT_DIR, 'public', 'data', 'fun-stats.json')],
    ['script/generateArenaLeaderboard.mjs',
      ['--out', staged('arena-leaderboard.json'), ...passthrough],
      staged('arena-leaderboard.json'), join(PROJECT_DIR, 'public', 'data', 'arena-leaderboard.json')],
    ['script/generateArenaStats.mjs',
      ['--out', staged('arena-stats.json'), '--leaderboard', staged('arena-leaderboard.json'), ...passthrough],
      staged('arena-stats.json'), join(PROJECT_DIR, 'public', 'data', 'arena-stats.json')],
    ['script/generateArenaMapFingerprint.mjs',
      ['--out', staged('arena-map-fingerprint.json'), ...passthrough],
      staged('arena-map-fingerprint.json'), join(PROJECT_DIR, 'public', 'data', 'arena-map-fingerprint.json')],
  ];

  try {
    for (const [script, args] of steps) {
      const result = spawnSync(node, [join(PROJECT_DIR, script), ...args], {
        cwd: PROJECT_DIR,
        stdio: 'inherit',
      });
      if (result.status !== 0) {
        console.error(`stats-all: ${script} 失败（exit ${result.status ?? 'signal'}），正式产物未改动`);
        process.exitCode = result.status ?? 1;
        return;
      }
    }
    // 发布前校验：五份暂存产物都必须是可解析 JSON。
    for (const [, , stagedFile] of steps) {
      JSON.parse(readFileSync(stagedFile, 'utf8'));
    }
    for (const [, , stagedFile, formalFile] of steps) {
      mkdirSync(dirname(formalFile), { recursive: true });
      renameSync(stagedFile, formalFile);
    }
    console.log('stats-all: 五份统计产物已统一发布到 public/data/');
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

runGeneratorMain(main);
