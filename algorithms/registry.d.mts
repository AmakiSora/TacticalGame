// algorithms/registry.d.mts
//
// registry.mjs 的类型声明（无 allowJs，src/ 下的 TS 模块经此消费注册表）。

export interface AlgorithmDisplayMeta {
  displayName: string;
  description: string;
  version: string;
  /** 算法可参与的对局模式（standard / simultaneous / royale / annihilation / fog），缺省视为 ['standard']。 */
  modes?: string[];
  /** 已通过端到端验证的参赛人数，缺省视为 [2]。 */
  playerCounts?: number[];
}

export interface AlgorithmModule {
  name: string;
  description?: string;
  decide?: (game: unknown, utils: unknown, ctx?: { owner?: string }) => Promise<{ type: string; payload?: Record<string, unknown> } | null>;
  playTurn?: (game: unknown, apiClient: unknown, utils: unknown) => Promise<void>;
}

export interface AlgorithmMeta {
  name: string;
  path: string;
  displayName: string;
  description: string;
  version: string;
  modes: string[];
  /** modes 展开后的规则轴归组键。 */
  ruleKeys: string[];
  playerCounts: number[];
}

export interface RuleSetLike {
  turn: 'sequential' | 'simultaneous';
  elim: 'headquarters' | 'annihilation';
  fog: boolean;
}

export declare const ALGORITHMS: Record<string, string>;
export declare const ALGORITHM_META: Record<string, AlgorithmDisplayMeta>;
/** 历史算法版本：只用于榜单/统计解析旧对局，不加载模块、不进大厅。 */
export declare const ALGORITHM_HISTORY: Record<string, Array<{
  version: string;
  displayName?: string;
  description?: string;
  modes?: string[];
  playerCounts?: number[];
}>>;

export declare function loadAlgorithm(name: string): Promise<AlgorithmModule>;
export declare function listAlgorithms(): string[];
export declare function listAlgorithmInfo(): Array<{ name: string; displayName: string; description: string; version: string; modes: string[]; ruleKeys: string[]; playerCounts: number[] }>;
export declare function listHistoricalAlgorithmInfo(): Array<{ name: string; displayName: string; description: string; version: string; modes: string[]; playerCounts: number[]; historical: true }>;
export declare function algorithmVersion(name: string): string;
export declare function algorithmModes(name: string): string[];
export declare function algorithmPlayerCounts(name: string): number[];
export declare function algorithmSupportsMode(name: string, mode: string): boolean;
export declare function algorithmRuleKeys(name: string): string[];
export declare function algorithmSupportsRules(name: string, rules: string | RuleSetLike): boolean;
export declare function algorithmParticipantId(name: string): string;
export declare function algorithmVersionedId(name: string, version?: string): string;
export declare function getAlgorithmMeta(name: string): AlgorithmMeta | null;
export declare function registerAlgorithm(name: string, path: string): void;
