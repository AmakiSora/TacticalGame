import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { auditReadme } from '../../script/check-readme-skill.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('README skill drift guard', () => {
  it('keeps the current README free of rule detail copies', () => {
    const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
    expect(auditReadme(readme, { root: REPO_ROOT })).toEqual([]);
  });

  it('rejects rule details copied back into a skill summary section', () => {
    const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
    const drifted = readme.replace(
      '## 单位\n',
      '## 单位\n\n- 顺序模式先手第一回合不结算收入，其余座位拿 balance.komi.supplies 点补给。\n',
    );
    const errors = auditReadme(drifted, { root: REPO_ROOT });
    expect(errors.some(error => error.includes('README:'))).toBe(true);
    expect(errors.some(error => error.includes('## 单位 条目'))).toBe(true);
  });

  it('rejects copied skill prose even without rule tokens', () => {
    const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
    const phrase = 'The first seat gets nothing on turn 1; every later seat receives a flat';
    const drifted = readme.replace(
      '## 核心规则\n',
      `## 核心规则\n\n- 摘要 ${phrase}（见 [skill/sequential.md](skill/sequential.md)）。\n`,
    );
    const errors = auditReadme(drifted, {
      root: REPO_ROOT,
      skillTexts: [{ name: 'skill/illustrative.md', text: phrase.replace(/\s+/g, '') }],
    });
    expect(errors.some(error => error.includes('逐字重合'))).toBe(true);
  });

  it('rejects per-map numeric details with Chinese unit suffix', () => {
    const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
    const drifted = readme.replace(
      '## 单位\n',
      '## 单位\n\n- 步兵 68 血（见 [skill/standard.md](skill/standard.md)）。\n',
    );
    const errors = auditReadme(drifted, { root: REPO_ROOT });
    expect(errors.some(error => error.includes('逐图数值'))).toBe(true);
  });
});
