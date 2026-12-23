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

/** 该路径是否被 git 忽略（忽略返回 true；未忽略或已跟踪返回 false）。 */
function isIgnored(relPath: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', relPath], { cwd: ROOT });
    return true;
  } catch (error) {
    // 退出码 1 = 未被忽略；其他退出码（128 = 不在仓库 / 无 git）按「无法判定」处理。
    const status = (error as { status?: number }).status;
    if (status === 1) return false;
    throw error;
  }
}

/** 该路径是否已被 git 跟踪。 */
function isTracked(relPath: string): boolean {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', relPath], { cwd: ROOT, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

describe('工具链配置文件入库', () => {
  it('biome.json 存在且未被 gitignore 忽略', () => {
    expect(existsSync(join(ROOT, 'biome.json'))).toBe(true);
    expect(isIgnored('biome.json')).toBe(false);
  });

  it('vitest.config.ts 存在且未被忽略（覆盖率阈值在其中）', () => {
    expect(existsSync(join(ROOT, 'vitest.config.ts'))).toBe(true);
    expect(isIgnored('vitest.config.ts')).toBe(false);
  });

  it('其余工程配置未被忽略', () => {
    for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts', 'playwright.config.ts']) {
      expect(isIgnored(file), `${file} 不应被 gitignore 忽略`).toBe(false);
    }
  });

  it('根目录临时快照仍被忽略（放宽规则没有波及原意）', () => {
    // 仅在仓库内验证；无 git 环境（如某些容器）跳过，避免把环境问题当成回归。
    if (!isTracked('package.json')) return;
    expect(isIgnored('tmp-debug-snapshot-should-be-ignored.json')).toBe(true);
  });
});
