// algorithms/lib/mode-rules.mjs 的类型声明。
import type { GameMode, RuleSet } from '../../src/types.js';

export declare const MODE_RULESETS: Readonly<Record<GameMode, Readonly<RuleSet>>>;
export declare function normalizeModeRules(value: unknown): RuleSet | null;
export declare function rulesKey(value: GameMode | RuleSet | string): string | null;
export declare function rulesForMode(mode: GameMode): RuleSet | null;
