// tests/script/toolchain-files.test.ts
// 4.1.8：工具链配置文件是否真的入库。
//
// 背景：.gitignore 的 `/*.json`（为根目录临时调试快照而设）会连带忽略任何新增的根目录
// .json。package.json / tsconfig.json 靠「已跟踪」身份绕过，但新加的 biome.json 曾在
// 本地 lint 全绿、CI 上因缺配置直接失败（Biome 无配置时退回默认规则，对 node_modules
// 报出 4 万+ 错误）。这里用 git 自身判定，避免同类陷阱重演。
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const HAS_GIT = (() => {
  try {
    execFileSync('git', ['--version'], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/**
 * 该路径是否被 .gitignore 规则本身忽略。
 * 必须带 --no-index：否则已跟踪文件会被 git 直接判为未忽略，规则被删也测不出来。
 */
function isIgnoredByRule(relPath: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--no-index', '--', relPath], { cwd: ROOT });
    return true;
  } catch (error) {
    // 退出码 1 = 未被规则忽略。
    const status = (error as { status?: number }).status;
    if (status === 1) return false;
    throw error;
  }
}

/** 该路径是否已被 git 跟踪（已跟踪文件不受 /*.json 规则影响）。 */
function isTracked(relPath: string): boolean {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', relPath], { cwd: ROOT, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!HAS_GIT)('工具链配置文件入库', () => {
  it('biome.json 存在、已跟踪且未被 gitignore 规则忽略', () => {
    expect(existsSync(join(ROOT, 'biome.json'))).toBe(true);
    expect(isTracked('biome.json')).toBe(true);
    expect(isIgnoredByRule('biome.json')).toBe(false);
  });

  it('vitest.config.ts 存在、已跟踪且未被规则忽略（覆盖率阈值在其中）', () => {
    expect(existsSync(join(ROOT, 'vitest.config.ts'))).toBe(true);
    expect(isTracked('vitest.config.ts')).toBe(true);
    expect(isIgnoredByRule('vitest.config.ts')).toBe(false);
  });

  it('其余工程配置已跟踪入库（靠已跟踪身份绕过根目录 /*.json）', () => {
    for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts', 'playwright.config.ts']) {
      expect(isTracked(file), `${file} 应已被 git 跟踪`).toBe(true);
    }
  });

  it('根目录临时快照仍被规则忽略（放宽规则没有波及原意）', () => {
    expect(isIgnoredByRule('tmp-debug-snapshot-should-be-ignored.json')).toBe(true);
  });
});
