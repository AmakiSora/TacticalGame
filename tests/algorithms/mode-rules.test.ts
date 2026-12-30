// 规则轴跨实现一致性：src/types.ts（引擎）、algorithms/lib/mode-rules.mjs（Node 工具链）
// 与 rl/evaluation/mode_rules.py（Python 跑批）必须是同一张表、同一套归组键。
// 任何一处漏改都会让算法能力匹配或评分分池在某条路径上漂移。
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { MODE_RULESETS as TS_RULESETS, GAME_MODES, rulesKey as tsRulesKey, rulesKeyForMode } from '../../src/types.js';
// @ts-expect-error 纯 ESM 工具模块，类型声明见 mode-rules.d.mts
import { MODE_RULESETS as JS_RULESETS, normalizeModeRules, rulesKey as jsRulesKey } from '../../algorithms/lib/mode-rules.mjs';
// @ts-expect-error 同上
import { algorithmSupportsMode, algorithmSupportsRules, algorithmRuleKeys } from '../../algorithms/registry.mjs';

const REPO_ROOT = join(__dirname, '..', '..');

/** 优先用 rl/.venv，其次 PATH 上的 Python；找不到解释器时直接失败，避免 CI 静默跳过。 */
function resolvePython(): string {
  const win = process.platform === 'win32';
  const candidates = [
    join(REPO_ROOT, 'rl', '.venv', win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python'),
    ...(win ? ['python', 'py'] : ['python3', 'python']),
  ];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-c', 'import sys; sys.exit(0)'], {
      cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true, timeout: 10_000,
    });
    if (!probe.error && probe.status === 0) return candidate;
  }
  throw new Error('mode-rules parity test requires Python (rl/.venv or python3/python on PATH)');
}

function runPython(code: string): string {
  const python = resolvePython();
  const result = spawnSync(python, ['-c', code], {
    cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (result.status !== 0) throw new Error(result.stderr || `python exited ${result.status}`);
  return result.stdout.trim();
}

describe('mode rule axes are identical across TypeScript, Node and Python', () => {
  it('exposes the same five presets with the same axes', () => {
    expect(Object.keys(JS_RULESETS).sort()).toEqual([...GAME_MODES].sort());
    for (const mode of GAME_MODES) {
      expect(JS_RULESETS[mode], mode).toEqual(TS_RULESETS[mode]);
      expect(jsRulesKey(mode), mode).toBe(tsRulesKey(TS_RULESETS[mode]));
    }
  });

  it('keeps the historical preset layout intact', () => {
    expect(TS_RULESETS.standard).toEqual({ turn: 'sequential', elim: 'headquarters', fog: false });
    expect(TS_RULESETS.annihilation).toEqual({ turn: 'sequential', elim: 'annihilation', fog: false });
    expect(TS_RULESETS.simultaneous).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: false });
    expect(TS_RULESETS.royale).toEqual({ turn: 'simultaneous', elim: 'annihilation', fog: false });
    expect(TS_RULESETS.fog).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: true });
  });

  it('rejects malformed rule sets instead of silently defaulting to standard', () => {
    for (const bad of [null, undefined, 1, 'nope', 'constructor', 'toString', '__proto__', {}, { turn: 'sequential' }, { turn: 'both', elim: 'headquarters', fog: false }, { turn: 'sequential', elim: 'headquarters', fog: 'yes' }]) {
      expect(normalizeModeRules(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('groups modes by axes without merging distinct rule sets', () => {
    expect(rulesKeyForMode('standard')).toBe('sequential+headquarters');
    expect(rulesKeyForMode('annihilation')).toBe('sequential+annihilation');
    expect(rulesKeyForMode('simultaneous')).toBe('simultaneous+headquarters');
    expect(rulesKeyForMode('royale')).toBe('simultaneous+annihilation');
    expect(rulesKeyForMode('fog')).toBe('simultaneous+headquarters+fog');
    const keys = GAME_MODES.map(rulesKeyForMode);
    expect(new Set(keys).size).toBe(GAME_MODES.length);
  });

  it('matches algorithms by rule axes and keeps their existing scope', () => {
    for (const [name, modes] of [
      ['greedy', ['standard']],
      ['random-annihilation', ['annihilation']],
      ['random-sim', ['simultaneous']],
      ['random-royale', ['royale']],
      ['fog-scout', ['fog']],
      ['fog-weaver', ['fog']],
      ['veiled-objective', ['fog']],
    ] as const) {
      expect(algorithmRuleKeys(name)).toEqual(modes.map(mode => rulesKeyForMode(mode)));
      for (const mode of GAME_MODES) {
        expect(algorithmSupportsMode(name, mode), `${name} @ ${mode}`).toBe((modes as readonly string[]).includes(mode));
        expect(algorithmSupportsRules(name, mode), `${name} @ ${mode}`).toBe((modes as readonly string[]).includes(mode));
      }
    }
    // 同一规则轴组合的等价写法可复用声明，但不同组合绝不混用。
    expect(algorithmSupportsRules('random-sim', { turn: 'simultaneous', elim: 'headquarters', fog: false })).toBe(true);
    expect(algorithmSupportsRules('random-sim', { turn: 'simultaneous', elim: 'annihilation', fog: false })).toBe(false);
    expect(algorithmSupportsRules('random-royale', { turn: 'simultaneous', elim: 'annihilation', fog: false })).toBe(true);
    expect(algorithmSupportsRules('fog-scout', { turn: 'simultaneous', elim: 'headquarters', fog: true })).toBe(true);
    expect(algorithmSupportsRules('fog-scout', { turn: 'simultaneous', elim: 'headquarters', fog: false })).toBe(false);
  });

  it('keeps the Python table in sync with the TypeScript table', () => {
    const out = runPython([
      'import json, sys',
      'sys.path.insert(0, "rl/evaluation")',
      'import mode_rules',
      'print(json.dumps({',
      '  "table": mode_rules.MODE_RULESETS,',
      '  "keys": {m: mode_rules.rules_key(m) for m in mode_rules.MODE_RULESETS},',
      '  "plan": [m for m in mode_rules.MODE_RULESETS if mode_rules.is_plan_mode(m)],',
      '}))',
    ].join('\n'));
    const data = JSON.parse(out) as {
      table: Record<string, { turn: string; elim: string; fog: boolean }>;
      keys: Record<string, string>;
      plan: string[];
    };
    expect(data.table).toEqual(JSON.parse(JSON.stringify(TS_RULESETS)));
    for (const mode of GAME_MODES) expect(data.keys[mode], mode).toBe(rulesKeyForMode(mode));
    expect(new Set(data.plan)).toEqual(new Set(GAME_MODES.filter(mode => TS_RULESETS[mode].turn === 'simultaneous')));
  });
});
