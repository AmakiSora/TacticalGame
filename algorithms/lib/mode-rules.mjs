// 玩法模式 → 规则轴：供不经过 TypeScript 编译的 Node 工具链共用
// （algorithms/runner.mjs、竞技场生成器、Python 跑批经 node 调用注册表）。
// 与 src/types.ts 的 MODE_RULESETS、rl/evaluation/mode_rules.py 同表；
// tests/algorithms/mode-rules.test.ts 与 tests/rl/test_round_robin_modes.py 对拍，改表必须三处同步。

export const MODE_RULESETS = Object.freeze({
  standard: Object.freeze({ turn: 'sequential', elim: 'headquarters', fog: false }),
  annihilation: Object.freeze({ turn: 'sequential', elim: 'annihilation', fog: false }),
  simultaneous: Object.freeze({ turn: 'simultaneous', elim: 'headquarters', fog: false }),
  royale: Object.freeze({ turn: 'simultaneous', elim: 'annihilation', fog: false }),
  fog: Object.freeze({ turn: 'simultaneous', elim: 'headquarters', fog: true }),
});

/** RuleSet | GameMode → RuleSet；非法输入返回 null，不默认成 standard。 */
export function normalizeModeRules(value) {
  if (typeof value === 'string') {
    if (!Object.hasOwn(MODE_RULESETS, value)) return null;
    const rules = MODE_RULESETS[value];
    return rules ? { ...rules } : null;
  }
  if (!value || typeof value !== 'object') return null;
  if (value.turn !== 'sequential' && value.turn !== 'simultaneous') return null;
  if (value.elim !== 'headquarters' && value.elim !== 'annihilation') return null;
  if (typeof value.fog !== 'boolean') return null;
  return { turn: value.turn, elim: value.elim, fog: value.fog };
}

/** 规则轴的稳定归组键；用于竞技场内部评分池与算法能力匹配。 */
export function rulesKey(value) {
  const rules = normalizeModeRules(value);
  if (!rules) return null;
  return `${rules.turn}+${rules.elim}${rules.fog ? '+fog' : ''}`;
}

export function rulesForMode(mode) {
  return normalizeModeRules(mode);
}
