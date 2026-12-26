// src/config/randomMap.ts
// 随机地图生成器：为 AI 训练提供可播种、参数可随机/可固定的战场。
// 生成结果必须通过 loader.validateGeneratedMap 的完整校验，保证地形连通、
// 出生位合法等既有约束，任何情况下都产出可玩的地图。
import type { ControlPointKind, GameMode, Position, UnitType } from '../types.js';
import { isAnnihilationElim } from '../types.js';
import { hexDistance, hexKey, hexRange } from '../engine/hex.js';
import { createRadiusPlayableCells } from './geometry.js';
import type { MapConfig, SpawnSlotConfig, UnitSpec } from './loader.js';
import { validateGeneratedMap } from './loader.js';

/** 单个随机参数：省略=默认范围随机，数字=固定值，[min, max]=区间随机。 */
export type RandomParam = number | [number, number];

/** 生成器算法版本；生成逻辑发生影响输出的变化时必须 +1，使旧缓存键失效。 */
export const RANDOM_MAP_GENERATOR_VERSION = 2;

/**
 * 虚拟随机图 id：一个随机图必须绑定一种玩法模式，所以四种模式各有一个 id。
 * `standard` 沿用历史的 `random`（存量 `arena/matches.jsonl` 与 REST 建局都是它），
 * 其余模式带模式后缀，免得同一个 `random` 在四种规则下有不同的含义。
 *
 * **仅评估链路**：跑批批次要靠地图 id 推出模式（`round_robin.py`），`matches.jsonl`
 * 的 `map` 字段也要靠它归入对应模式榜单，所以需要这四个 id。REST 建房
 * （`POST /api/games`）不走这张表——它只认 `mapId: 'random'`，模式放在 `random.mode`
 * 里（大厅随机图面板就是这么发的），传给建房的 `random-annihilation` 等 id 会返回
 * 带指引的 400。要接进建房入口，得连同房间加入/观战页「是否随机图」的判定一起改。
 *
 * 这张表是跑批链路的单一口径：worker 用它把 id 翻成生成器的 `mode`。
 * `rl/evaluation/round_robin.py`、`rl/evaluation/evaluate_cross.py`、
 * `rl/training/local_env.py`、`script/generateArenaLeaderboard.mjs` 与
 * `public/map-labels.js` 各有一份同规则副本（跨语言/跨进程），改这里要一起改。
 */
export const RANDOM_MAP_MODES = {
  standard: 'random',
  annihilation: 'random-annihilation',
  simultaneous: 'random-simultaneous',
  royale: 'random-royale',
  // 迷雾+同时本期没有随机图：RANDOM_MAP_MODES 只覆盖四种可随机生成的玩法，
  // random.mode='fog' 在解析时明确拒绝并指向两张静态迷雾图。
} as const satisfies Record<Exclude<GameMode, 'fog'>, string>;

/** 虚拟随机图 id → 玩法模式；静态地图 id 返回 null。 */
export function randomMapModeForId(mapId: string): GameMode | null {
  const entry = Object.entries(RANDOM_MAP_MODES).find(([, id]) => id === mapId);
  return entry ? (entry[0] as GameMode) : null;
}

/** 玩法模式 → 虚拟随机图 id（standard 为历史的 `random`）。fog 本期没有随机图。 */
export function randomMapIdForMode(mode: GameMode): string {
  if (mode === 'fog') {
    throw new Error('random.mode="fog" 暂不支持：迷雾+同时请使用静态地图 maps/fog-harbor.json / maps/fog-paths.json（2 人）或 maps/fog-crossing.json（3 人）');
  }
  return RANDOM_MAP_MODES[mode];
}

export interface RandomMapOptions {
  /** 随机种子（数字或字符串）；同种子产出完全相同的地图。 */
  seed?: number | string;
  /** 游戏模式：standard（默认）/ annihilation / simultaneous / royale。 */
  mode?: GameMode;
  /**
   * 是否允许从总部部署（默认 true）。false = 只能从已占领的据点出兵——whirlpool / molten-throne
   * 这类「必须扩张」的静态图就是关掉总部部署的。省略或 true 时不写该字段，默认路径不变。
   */
  deployFromHq?: boolean;
  /** 无回合上限（默认 false）。true = 只靠淘汰或强制裁决收尾；省略时按 maxTurns 正常裁定。 */
  noTurnLimit?: boolean;
  /**
   * 补给站 / 前哨基地 / 维修站能否作为部署起点（默认 true）。false = 该类据点不可部署，
   * 与静态图 `controlPointTypes.<kind>.canDeploy` 同义（molten-throne 就禁掉了补给站与维修站）。
   */
  supplyCanDeploy?: boolean;
  forwardBaseCanDeploy?: boolean;
  repairCanDeploy?: boolean;
  /**
   * 旋转对称公平模式，默认 true。取 360/n 与六边形网格自映射角（60° 整数倍）的最小公倍角：
   * 2/4/8 人 → 180°、3 人 → 120°、6 人 → 60°；5/7 人无对称解，如实降级为非对称。
   */
  symmetric?: boolean;
  radius?: RandomParam;
  /** 水域占可玩格比例（不可通行、不可爆破）。 */
  waterDensity?: RandomParam;
  /** 阻挡（墙）占可玩格比例（不可通行，可被重装单位爆破拆除）。 */
  wallDensity?: RandomParam;
  /**
   * @deprecated 旧的合并地形密度（水+墙）。仍接受，但仅当未显式给出 `waterDensity` / `wallDensity`
   * 时生效，按水 60% / 墙 40% 拆分，等价于旧版取 `'water' : 'blocker' = 6 : 4` 的期望比例。
   */
  terrainDensity?: RandomParam;
  controlPointCount?: RandomParam;
  maxTurns?: RandomParam;
  actionsPerTurn?: RandomParam;
  /** 兵种数值围绕基准的浮动比例（0-0.5）。 */
  unitStatVariation?: RandomParam;
  startingSupplies?: RandomParam;
  baseIncome?: RandomParam;
  headquartersHp?: RandomParam;
  headquartersDefense?: RandomParam;
  /**
   * 初始单位数量（0-6，留空＝仍按 0-4 均匀随机）。3.6.2 起硬边界放宽到 6，显式传参即可覆盖
   * molten-throne（熔池王座，原 forge）3.5.11 起的每方 6 单位开局；默认随机域刻意保持 0-4
   * （改默认域会让同种子的这一项整体重排，RL 域重校准另起一批处理）。
   * v3.3.0：RL 随机域联合边角重要性采样（RL_RANDOM_CORNER_BOOST）用它把
   * 低 HQ×多据点×满编开局的熔炉系图生态位组合提频——各维边缘分布
   * 虽已拓宽，联合命中率是边缘概率的乘积 <<1%（v3.1.1 起旧版 forge 连续 0:48）。
   */
  startingUnitCount?: RandomParam;
  /**
   * 初始单位兵种权重（步兵/侦察/重装/远程，0-10，留空＝默认 2/2/1/1）。省略或固定标量都不抽随机数，
   * 区间形态各用自己的参数流抽一个权重；加权抽样按「权重比例展开成等价池」，
   * 默认 2/2/1/1 恰好展开成旧的 6 格池。support 不给权重（奶妈不适合开局硬给）。
   */
  startingWeightInfantry?: RandomParam;
  /** 初始侦察兵权重（0-10，留空＝默认 2）。省略/标量不抽随机数。 */
  startingWeightScout?: RandomParam;
  /** 初始重装权重（0-10，留空＝默认 1）。省略/标量不抽随机数。 */
  startingWeightHeavy?: RandomParam;
  /** 初始远程兵（游侠）权重（0-10，留空＝默认 1）。省略/标量不抽随机数。 */
  startingWeightRanger?: RandomParam;
  /**
   * 战斗波动：伤害 / 治疗的随机浮动幅度（0-20，省略＝固定默认 3 / 6）。省略或固定标量都不消耗
   * 随机数，只有显式区间才在自己那条参数流上抽一次。
   */
  damageVarianceRange?: RandomParam;
  healVarianceRange?: RandomParam;
  /** 每次攻击的最低伤害（0-20，省略＝1）。0 会让高防单位真正扛得住，高位则保证每次都能磨血。 */
  minimumDamage?: RandomParam;
  /**
   * 裁决计分权重：军队价值（0-10，省略＝按 1-2 随机，与旧内联采样逐位一致）与击杀分
   * （0-2，省略＝仍按军队价值的 25%~50% 推导）。补给权重恒为 0（杜绝囤补给/期末爆兵套利）。
   */
  adjudicationArmyValue?: RandomParam;
  adjudicationKillValue?: RandomParam;
  /** 裁决据点分中「每轮平均持有」的占比（0-1，省略＝引擎默认 0.7，其余按期末持有计）。 */
  adjudicationControlPointFlowRatio?: RandomParam;
  /**
   * 据点类型每回合收入：补给站（0-40）/ 前哨基地（0-20）/ 维修站（0-20）。省略＝各按
   * 8-20 / 0-8 / 0-8 随机（与旧内联采样逐位一致）。前哨部署折扣 8、维修站修复量 10 保持固定。
   */
  supplyIncome?: RandomParam;
  forwardBaseIncome?: RandomParam;
  repairIncome?: RandomParam;
  /** 前哨基地的部署折扣（0-20，省略＝8）与维修站每回合修复量（0-50，省略＝10）。 */
  forwardBaseDeployDiscount?: RandomParam;
  repairPointRepairAmount?: RandomParam;
  /**
   * 追赶补给：落后头名 ≥ scoreGapPercent% 的玩家每回合 +amountPerRound 补给（引擎
   * grantComebackSupplies 实现）。三项都不给则整块不注入（默认随机图没有追赶机制）；
   * 只给其中一项时其余按 4 / 30 / 14 补齐。
   */
  comebackStartRound?: RandomParam;
  comebackScoreGapPercent?: RandomParam;
  comebackAmountPerRound?: RandomParam;
  /**
   * 按兵种覆盖单位属性（每项均可用固定值或区间）：标量＝精确值（不消耗随机数流），区间＝区间内
   * 均匀抽一个整数（消耗 1 次），留空＝围绕基准值按 unitStatVariation 抖动（旧路径）。两方始终
   * 共用同一套单位数值。属性顺序即随机数消耗顺序（hp → attack → defense → moveRange →
   * attackRange → cost，support 末尾 healPower）。
   */
  infantryHp?: RandomParam;
  infantryAttack?: RandomParam;
  infantryDefense?: RandomParam;
  infantryMoveRange?: RandomParam;
  infantryAttackRange?: RandomParam;
  infantryCost?: RandomParam;
  scoutHp?: RandomParam;
  scoutAttack?: RandomParam;
  scoutDefense?: RandomParam;
  scoutMoveRange?: RandomParam;
  scoutAttackRange?: RandomParam;
  scoutCost?: RandomParam;
  heavyHp?: RandomParam;
  heavyAttack?: RandomParam;
  heavyDefense?: RandomParam;
  heavyMoveRange?: RandomParam;
  heavyAttackRange?: RandomParam;
  heavyCost?: RandomParam;
  rangerHp?: RandomParam;
  rangerAttack?: RandomParam;
  rangerDefense?: RandomParam;
  rangerMoveRange?: RandomParam;
  rangerAttackRange?: RandomParam;
  rangerCost?: RandomParam;
  supportHp?: RandomParam;
  supportAttack?: RandomParam;
  supportDefense?: RandomParam;
  supportMoveRange?: RandomParam;
  supportAttackRange?: RandomParam;
  supportCost?: RandomParam;
  /** 辅助兵治疗量（单次治疗回复量，0-99；留空＝围绕基准 22 抖动）。 */
  supportHealPower?: RandomParam;
  /** 辅助兵治疗射程（1-10；留空＝不写该字段，引擎回退到攻击射程）。 */
  supportHealRange?: RandomParam;
  /** 歼灭规则（annihilation / royale）：首次炮火回合（≥1）。 */
  artilleryStartRound?: RandomParam;
  /** 歼灭规则（annihilation / royale）：炮火间隔回合数（≥1）。 */
  artilleryIntervalRounds?: RandomParam;
  /** 歼灭规则（annihilation / royale）：炮火伤害（≥1）。 */
  artilleryDamage?: RandomParam;
  /** 歼灭规则（annihilation / royale）：最终安全区半径（≥0 且 < 地图半径）。 */
  artilleryMinimumSafeRadius?: RandomParam;
}

/**
 * 生成结果里每个随机参数的实际取值（键与 RandomMapOptions 一致），供前端在参数行内回显
 * 「本图 X」——随机区间掷出来到底是多少，不再靠看图猜。
 * null = 本图没有这一项（无回合上限 / 未注入追赶补给 / 非歼灭模式无炮火）。
 */
export type RandomParamValues = Record<string, number | null>;

interface ParamBound {
  min: number;
  max: number;
  integer: boolean;
}

/**
 * 各参数的合法边界（硬钳位，也是前端数字输入的量程）；多数参数同时是未指定时的默认随机范围
 * （走 resolveParam，见 DEFAULT_RANGES），保留旧内联采样的参数见下方注释。
 * 3.6.2 放宽两处硬边界以覆盖静态图极值（默认随机范围不变）：据点数 9→24（molten-throne）、
 * 初始单位数 4→6（molten-throne 3.5.11 起每方 6 单位起手）。
 */
const PARAM_BOUNDS: Record<string, ParamBound> = {
  radius: { min: 4, max: 12, integer: true },
  waterDensity: { min: 0, max: 0.4, integer: false },
  wallDensity: { min: 0, max: 0.4, integer: false },
  // 仅用于兼容旧调用方：解析后立即按 60/40 拆进 waterDensity / wallDensity，不参与生成。
  terrainDensity: { min: 0, max: 0.4, integer: false },
  controlPointCount: { min: 1, max: 24, integer: true },
  maxTurns: { min: 1, max: 99, integer: true },
  actionsPerTurn: { min: 1, max: 20, integer: true },
  unitStatVariation: { min: 0, max: 0.5, integer: false },
  startingSupplies: { min: 0, max: 9999, integer: true },
  baseIncome: { min: 0, max: 999, integer: true },
  headquartersHp: { min: 1, max: 9999, integer: true },
  headquartersDefense: { min: 0, max: 99, integer: true },
  startingUnitCount: { min: 0, max: 6, integer: true },
  // 初始兵种权重：0-10 的相对权重（非整数也合法），不进 DEFAULT_RANGES——省略时用标量默认 2/2/1/1
  // 且不消耗随机数，见 STARTING_WEIGHT_DEFAULTS / resolveStartingWeights。
  startingWeightInfantry: { min: 0, max: 10, integer: false },
  startingWeightScout: { min: 0, max: 10, integer: false },
  startingWeightHeavy: { min: 0, max: 10, integer: false },
  startingWeightRanger: { min: 0, max: 10, integer: false },
  // 战斗波动 / 裁决 armyValue / 据点收入 / 兵种属性覆盖：省略路径各自用固定默认或旧公式（不读
  // DEFAULT_RANGES），见 resolveFixedIntParam / resolveSampledIntParam / buildUnitSpecs。
  // 兵种属性上界按「再离谱也仍是合法数值」放宽，loader 只校验 ≥0。
  // 战斗保底与波动是「兵种差异」的护栏：区间上限刻意压得比攻击差小
  // （现役攻击差 14~26 点），否则随机区间会把攻击属性抹平。默认值本身固定。
  damageVarianceRange: { min: 0, max: 8, integer: true },
  healVarianceRange: { min: 0, max: 10, integer: true },
  minimumDamage: { min: 0, max: 3, integer: true },
  adjudicationArmyValue: { min: 0, max: 10, integer: true },
  supplyIncome: { min: 0, max: 40, integer: true },
  forwardBaseIncome: { min: 0, max: 20, integer: true },
  repairIncome: { min: 0, max: 20, integer: true },
  infantryHp: { min: 10, max: 999, integer: true },
  infantryAttack: { min: 1, max: 200, integer: true },
  infantryDefense: { min: 0, max: 99, integer: true },
  infantryMoveRange: { min: 1, max: 10, integer: true },
  infantryAttackRange: { min: 1, max: 10, integer: true },
  infantryCost: { min: 5, max: 999, integer: true },
  scoutHp: { min: 10, max: 999, integer: true },
  scoutAttack: { min: 1, max: 200, integer: true },
  scoutDefense: { min: 0, max: 99, integer: true },
  scoutMoveRange: { min: 1, max: 10, integer: true },
  scoutAttackRange: { min: 1, max: 10, integer: true },
  scoutCost: { min: 5, max: 999, integer: true },
  heavyHp: { min: 10, max: 999, integer: true },
  heavyAttack: { min: 1, max: 200, integer: true },
  heavyDefense: { min: 0, max: 99, integer: true },
  heavyMoveRange: { min: 1, max: 10, integer: true },
  heavyAttackRange: { min: 1, max: 10, integer: true },
  heavyCost: { min: 5, max: 999, integer: true },
  rangerHp: { min: 10, max: 999, integer: true },
  rangerAttack: { min: 1, max: 200, integer: true },
  rangerDefense: { min: 0, max: 99, integer: true },
  rangerMoveRange: { min: 1, max: 10, integer: true },
  rangerAttackRange: { min: 1, max: 10, integer: true },
  rangerCost: { min: 5, max: 999, integer: true },
  supportHp: { min: 10, max: 999, integer: true },
  supportAttack: { min: 1, max: 200, integer: true },
  supportDefense: { min: 0, max: 99, integer: true },
  supportMoveRange: { min: 1, max: 10, integer: true },
  supportAttackRange: { min: 1, max: 10, integer: true },
  supportCost: { min: 5, max: 999, integer: true },
  supportHealPower: { min: 0, max: 99, integer: true },
  supportHealRange: { min: 1, max: 10, integer: true },
  // 裁决权重 / 据点折扣与修复 / 追赶补给：省略路径各自保留旧硬编码或旧内联采样
  // （不读 DEFAULT_RANGES、随机数流位置不变），见 resolveFixedIntParam / resolveFixedFloatParam /
  // resolveSampledIntParam。
  adjudicationKillValue: { min: 0, max: 2, integer: false },
  adjudicationControlPointFlowRatio: { min: 0, max: 1, integer: false },
  forwardBaseDeployDiscount: { min: 0, max: 20, integer: true },
  repairPointRepairAmount: { min: 0, max: 50, integer: true },
  comebackStartRound: { min: 1, max: 20, integer: true },
  comebackScoreGapPercent: { min: 0, max: 100, integer: true },
  comebackAmountPerRound: { min: 1, max: 100, integer: true },
  artilleryStartRound: { min: 1, max: 10, integer: true },
  artilleryIntervalRounds: { min: 1, max: 3, integer: true },
  artilleryDamage: { min: 5, max: 30, integer: true },
  artilleryMinimumSafeRadius: { min: 0, max: 3, integer: true },
};

/**
 * 硬边界只读视图，供前端滑块量程等消费方对齐——`public/random-map-ui.js` 的
 * `PARAMS[].min/max` 必须与此一致，由 `tests/public/random-map-ui.test.ts` 校验，避免两份边界漂移。
 */
export const RANDOM_PARAM_BOUNDS: Readonly<Record<string, Readonly<ParamBound>>> = PARAM_BOUNDS;

/**
 * 各参数省略时的默认随机范围（仅 resolveParam 读取）。战斗波动、裁决 armyValue、据点收入、
 * 兵种属性覆盖刻意不在此表：省略时按各自的固定默认或旧公式取（不抽随机数），
 * 见 resolveFixedIntParam / resolveSampledIntParam / buildUnitSpecs。
 */
const DEFAULT_RANGES: Record<string, [number, number]> = {
  radius: [5, 10],
  // 水域 + 阻挡合计 ≈ 旧 terrainDensity 的 [0.02, 0.12]，保持默认地形总量不变。
  waterDensity: [0.01, 0.07],
  wallDensity: [0.01, 0.05],
  controlPointCount: [2, 6],
  maxTurns: [10, 30],
  actionsPerTurn: [1, 8],
  unitStatVariation: [0, 0.25],
  startingSupplies: [20, 220],
  baseIncome: [6, 14],
  headquartersHp: [80, 240],
  headquartersDefense: [3, 10],
  startingUnitCount: [0, 4],
  artilleryStartRound: [3, 8],
  artilleryIntervalRounds: [1, 2],
  artilleryDamage: [10, 25],
  artilleryMinimumSafeRadius: [0, 1],
};

/**
 * 初始兵种权重默认值（步兵/侦察/重装/远程 = 2/2/1/1）：加权抽样展开后恰好是旧的 6 格
 * STARTING_UNIT_POOL（步×2 侦×2 重×1 远×1）。刻意不进 DEFAULT_RANGES——权重省略/固定标量时
 * 不消耗随机数，区间形态才从自己的参数流里抽一次。
 */
const STARTING_WEIGHT_DEFAULTS = { infantry: 2, scout: 2, heavy: 1, ranger: 1 };

// 默认域包线按 6 张静态图的极值校准（danger-close 的 1 行动点/20 补给/零据点收入、
// dual-lanes 的 0 初始单位/208 补给、standoff / whirlpool 的 200 血总部、molten-throne（原 forge）
// 的 24 据点等），让随机图
// 本身就能覆盖全部静态图的规则空间——RL 侧 v3.0.2-v3.1.0 三代的 whack-a-mole
// （某张静态图整图崩塌）根因即这些维度从未进过训练分布。
// 3.6.2 起硬边界放宽到初始单位 0-6、据点 1-24，molten-throne（3.5.11 重做后每方 6 单位、24 据点）
// 的极值显式传参即可覆盖；默认随机域仍保持 0-4 / 2-6——改默认域等于改这批种子这一项的分布，
// RL 域重校准另起一批处理。

/** 整数区间均匀抽取：lo + floor(rng*(hi-lo+1))，与旧内联采样公式同分布。 */
function drawIntInRange(lo: number, hi: number, rng: () => number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/**
 * 省略＝固定默认值、标量＝直接用（两者都不消耗随机数）、区间＝在自己那条参数流上均匀抽一个整数。
 * 用于默认路径本身不抽随机数的参数（战斗波动）；不需要走 resolveParam——它会给省略路径也抽一次。
 */
function resolveFixedIntParam(param: RandomParam | undefined, def: number, rng: () => number): number {
  if (param === undefined) return def;
  if (typeof param === 'number') return param;
  return drawIntInRange(param[0], param[1], rng);
}

/**
 * 省略＝在传入的参数流上按默认区间抽一次、标量＝直接用（不消耗）、区间＝均匀抽一个整数。
 * 用于默认路径本来就抽一次的参数（裁决 armyValue、据点收入）。
 */
function resolveSampledIntParam(param: RandomParam | undefined, defLo: number, defHi: number, rng: () => number): number {
  if (param === undefined) return drawIntInRange(defLo, defHi, rng);
  if (typeof param === 'number') return param;
  return drawIntInRange(param[0], param[1], rng);
}

/**
 * 同 resolveFixedIntParam，用于小数参数（裁决击杀权重、据点流量占比）：省略＝固定默认、
 * 标量＝直接用（两者不消耗）、区间＝均匀抽一个值并四舍五入到两位小数。
 */
function resolveFixedFloatParam(param: RandomParam | undefined, def: number, rng: () => number): number {
  if (param === undefined) return def;
  if (typeof param === 'number') return param;
  return Math.round((param[0] + rng() * (param[1] - param[0])) * 100) / 100;
}

/** 裁决权重在静态图包线内随机：danger-close(20/1/30/1/0+kill0.25) ~ default(5/2/90/2/0+kill0.5)。
 *  3.6.0 起补给恒不计分（supplies: 0，杜绝囤补给/期末爆兵套利），
 *  击杀分默认按军队价值权重的 25%~50% 随机；armyValue / killValue 可由外部覆盖。
 *  3.6.3 起每一项各用自己的参数流：改一个权重不会牵动其他权重。 */
function sampleAdjudicationWeights(
  streams: RandomStreams,
  armyValueParam?: RandomParam,
  killValueParam?: RandomParam,
) {
  const armyValue = resolveSampledIntParam(armyValueParam, 1, 2, streams.param('adjudicationArmyValue'));
  const enemyHqDamage = 3 + Math.floor(streams.param('adjudicationEnemyHqDamage')() * 18);
  const ownHqHp = 1 + Math.floor(streams.param('adjudicationOwnHqHp')() * 2);
  const controlPoint = 30 + Math.floor(streams.param('adjudicationControlPoint')() * 61);
  // 击杀分：留空＝按军队价值推导（独立流，不受其他权重影响）；给定则用固定值 / 区间。
  const killValue = killValueParam === undefined
    ? Math.round(armyValue * (0.25 + streams.param('adjudicationKillRatio')() * 0.25) * 100) / 100
    : resolveFixedFloatParam(killValueParam, 0, streams.param('adjudicationKillValue'));
  return { enemyHqDamage, ownHqHp, controlPoint, armyValue, supplies: 0, killValue };
}

/** 据点类型收入随机：danger-close(8/0/0) ~ breach(20/8/8)。收入、前哨部署折扣与维修站修复量
 *  均可由外部覆盖；3.6.3 起每项各用自己的参数流，改一项收入不影响其他项。 */
function sampleControlPointTypes(
  streams: RandomStreams,
  config: {
    supply?: RandomParam;
    forwardBase?: RandomParam;
    repair?: RandomParam;
    forwardBaseDeployDiscount?: RandomParam;
    repairAmount?: RandomParam;
    supplyCanDeploy?: boolean;
    forwardBaseCanDeploy?: boolean;
    repairCanDeploy?: boolean;
  } = {},
) {
  return {
    supply: {
      income: resolveSampledIntParam(config.supply, 8, 20, streams.param('supplyIncome')),
      deployDiscount: 0,
      repairAmount: 0,
      canDeploy: config.supplyCanDeploy !== false,
    },
    forward_base: {
      income: resolveSampledIntParam(config.forwardBase, 0, 8, streams.param('forwardBaseIncome')),
      deployDiscount: resolveFixedIntParam(config.forwardBaseDeployDiscount, 8, streams.param('forwardBaseDeployDiscount')),
      repairAmount: 0,
      canDeploy: config.forwardBaseCanDeploy !== false,
    },
    repair: {
      income: resolveSampledIntParam(config.repair, 0, 8, streams.param('repairIncome')),
      deployDiscount: 0,
      repairAmount: resolveFixedIntParam(config.repairAmount, 10, streams.param('repairPointRepairAmount')),
      canDeploy: config.repairCanDeploy !== false,
    },
  };
}

/** 初始单位构成抽取池：现仅作全 0 权重回退（均匀抽）与文档用；基础兵种权重高，覆盖 breach(2 heavy) 等开局（molten-throne 3.5.11 起为斥候群开局，不在池内）。 */
const STARTING_UNIT_POOL: UnitType[] = ['infantry', 'infantry', 'scout', 'scout', 'heavy', 'ranger'];

/** 每方初始单位数量：默认 0-4 均匀随机（dual-lanes(0) 起，其余静态图 ≤3）；可用 options.startingUnitCount 收窄/固定。molten-throne 3.5.11 起每方 6 单位：3.6.2 起硬边界放宽到 6，显式传参可取到（默认随机域仍是 0-4）。 */
function sampleStartingUnits(
  rng: () => number,
  count: number,
  weights: typeof STARTING_WEIGHT_DEFAULTS = STARTING_WEIGHT_DEFAULTS,
): UnitType[] {
  const total = weights.infantry + weights.scout + weights.heavy + weights.ranger;
  if (total <= 0) {
    // 全 0 权重＝没有有意义的比例，回退旧池（每单位仍恰好消耗 1 次 rng，流稳定）。
    return Array.from({ length: count }, () => STARTING_UNIT_POOL[Math.floor(rng() * STARTING_UNIT_POOL.length)]);
  }
  // 加权抽样：`pick = rng()*总权重` 落累积区间选桶。默认 2/2/1/1 时总权重 6、阈值 2/4/5
  // 皆为精确整数，与旧 `POOL[floor(rng()*6)]` 的 6 格池逐位同分布（含 u*6 恰落在边界的情形），
  // 默认路径生成的地图与旧实现完全一致。
  return Array.from({ length: count }, () => {
    const pick = rng() * total;
    if (pick < weights.infantry) return 'infantry';
    if (pick < weights.infantry + weights.scout) return 'scout';
    if (pick < weights.infantry + weights.scout + weights.heavy) return 'heavy';
    return 'ranger';
  });
}

/** 校验并收敛前端/RL 传入的随机参数；非法结构直接抛错（API 返回 400）。 */
export function sanitizeRandomOptions(input: unknown): RandomMapOptions {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('随机地图参数必须是对象');
  }
  const raw = input as Record<string, unknown>;
  const options: RandomMapOptions = {};

  if (raw.seed !== undefined) {
    if (typeof raw.seed === 'number') {
      if (!Number.isFinite(raw.seed)) throw new Error('random.seed 必须是有限数值');
      options.seed = raw.seed;
    } else if (typeof raw.seed === 'string') {
      if (raw.seed.length === 0 || raw.seed.length > 64) throw new Error('random.seed 长度需为 1-64 个字符');
      options.seed = raw.seed;
    } else {
      throw new Error('random.seed 必须是数字或字符串');
    }
  }
  for (const key of ['symmetric', 'deployFromHq', 'noTurnLimit', 'supplyCanDeploy', 'forwardBaseCanDeploy', 'repairCanDeploy'] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') throw new Error(`random.${key} 必须是布尔值`);
    options[key] = value;
  }
  if (raw.mode !== undefined) {
    if (raw.mode === 'fog') {
      throw new Error('random.mode="fog" 暂不支持：迷雾+同时请使用静态地图 maps/fog-harbor.json / maps/fog-paths.json（2 人）或 maps/fog-crossing.json（3 人）');
    }
    const MODES = ['standard', 'annihilation', 'simultaneous', 'royale'];
    if (typeof raw.mode !== 'string' || !MODES.includes(raw.mode)) {
      throw new Error('random.mode 只能是 standard / annihilation / simultaneous / royale（fog 本期不支持随机图）');
    }
    options.mode = raw.mode as GameMode;
  }

  for (const [key, bound] of Object.entries(PARAM_BOUNDS)) {
    const value = raw[key];
    if (value === undefined) continue;
    options[key as Exclude<keyof RandomMapOptions, 'seed' | 'symmetric' | 'mode' | 'deployFromHq' | 'noTurnLimit' | 'supplyCanDeploy' | 'forwardBaseCanDeploy' | 'repairCanDeploy'>] = sanitizeParam(key, value, bound);
  }

  // 兼容旧的合并地形密度：仅在未显式给出 waterDensity / wallDensity 时生效，按 60/40 拆分。
  splitLegacyTerrainDensity(options);

  const known = new Set([
    'seed', 'symmetric', 'deployFromHq', 'noTurnLimit',
    'supplyCanDeploy', 'forwardBaseCanDeploy', 'repairCanDeploy',
    'mode', ...Object.keys(PARAM_BOUNDS),
  ]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) throw new Error(`未知的随机参数「${key}」`);
  }
  return options;
}

/**
 * 兼容旧的合并地形密度 `terrainDensity`：按水域 60% / 阻挡 40% 拆进 `waterDensity` / `wallDensity`
 * （等价于旧版逐轨道取 `'water' : 'blocker' = 6 : 4` 的期望比例）。`sanitizeRandomOptions` 与
 * `generateRandomMapConfig` 都会调用它——后者可被直接调用、绕过 sanitize。与新的细分参数同给则报错。
 */
function splitLegacyTerrainDensity(options: RandomMapOptions): void {
  if (options.terrainDensity === undefined) return;
  if (options.waterDensity !== undefined || options.wallDensity !== undefined) {
    throw new Error('random.terrainDensity 已废弃，不能与 waterDensity / wallDensity 同时使用');
  }
  const share = (param: RandomParam, ratio: number): RandomParam => {
    const round = (value: number): number => Number(value.toFixed(4));
    return Array.isArray(param) ? [round(param[0] * ratio), round(param[1] * ratio)] : round(param * ratio);
  };
  options.waterDensity = share(options.terrainDensity, 0.6);
  options.wallDensity = share(options.terrainDensity, 0.4);
  delete options.terrainDensity;
}

function sanitizeParam(key: string, value: unknown, bound: ParamBound): RandomParam {
  const clamp = (v: number): number => {
    const clamped = Math.min(bound.max, Math.max(bound.min, v));
    return bound.integer ? Math.round(clamped) : Number(clamped.toFixed(4));
  };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`random.${key} 必须是有限数值`);
    return clamp(value);
  }
  if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number') {
    if (!Number.isFinite(value[0]) || !Number.isFinite(value[1])) throw new Error(`random.${key} 的区间必须是有限数值`);
    const lo = clamp(Math.min(value[0], value[1]));
    const hi = clamp(Math.max(value[0], value[1]));
    return lo === hi ? lo : [lo, hi];
  }
  throw new Error(`random.${key} 必须是数字或 [min, max] 区间`);
}

/**
 * 一张随机图的随机源。两类流严格分开：
 * - `rng`：结构性随机——地形抽样、出生位角度、据点摆放、初始单位构成、未开放为参数的内部权重。
 * - `param(key)`：每个参数自己的独立流，只由「种子 + 参数名」决定。
 * 因此改一个参数的取值（或把它设成固定值）不会牵动其他参数：它们各自从自己的流里取值，
 * 互不消耗、互不错位。`param(key)` 每次调用都返回一条从头开始的新流（每个参数只取一次值）。
 */
export interface RandomStreams {
  seedText: string;
  rng: () => number;
  param: (key: string) => () => number;
}

// ---------- 种子化 PRNG ----------

function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createRng(seed: number | string | undefined): RandomStreams {
  const seedText = seed === undefined
    ? Math.floor(Math.random() * 1e12).toString(36)
    : String(seed);
  return {
    seedText,
    rng: mulberry32(xmur3(`random-map:${seedText}`)()),
    param: (key: string) => mulberry32(xmur3(`random-map:${seedText}:param:${key}`)()),
  };
}

// ---------- 参数解析 ----------

function resolveParam(
  param: RandomParam | undefined,
  key: string,
  streams: RandomStreams,
): number {
  const bound = PARAM_BOUNDS[key];
  const [defMin, defMax] = DEFAULT_RANGES[key];
  let lo: number;
  let hi: number;
  if (param === undefined) {
    lo = defMin;
    hi = defMax;
  } else if (typeof param === 'number') {
    return param;
  } else {
    lo = param[0];
    hi = param[1];
  }
  const value = lo + streams.param(key)() * (hi - lo);
  if (bound.integer) return Math.round(value);
  // 小数参数与提交口径同精度（四位）：生成出来的值就是能原样提交回来的值，
  // 面板显示的现值、锁进固定框的数、地图实际用的数三者完全一致。
  return Number(value.toFixed(4));
}

/**
 * 解析初始兵种权重：省略＝标量默认、固定标量直接用——这两条路径不消耗随机数；
 * 区间形态各用自己的参数流抽一个权重，改一条权重不影响其余三条。
 */
function resolveStartingWeights(options: RandomMapOptions, streams: RandomStreams): typeof STARTING_WEIGHT_DEFAULTS {
  const resolve = (key: string, param: RandomParam | undefined, def: number): number => {
    if (param === undefined) return def;
    if (typeof param === 'number') return param;
    const rng = streams.param(key);
    // 与提交口径同精度（四位），锁进固定框的权重可以原样复现。
    return Number((param[0] + rng() * (param[1] - param[0])).toFixed(4));
  };
  return {
    infantry: resolve('startingWeightInfantry', options.startingWeightInfantry, STARTING_WEIGHT_DEFAULTS.infantry),
    scout: resolve('startingWeightScout', options.startingWeightScout, STARTING_WEIGHT_DEFAULTS.scout),
    heavy: resolve('startingWeightHeavy', options.startingWeightHeavy, STARTING_WEIGHT_DEFAULTS.heavy),
    ranger: resolve('startingWeightRanger', options.startingWeightRanger, STARTING_WEIGHT_DEFAULTS.ranger),
  };
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// ---------- 六边形几何 ----------

/** 尖顶六边形轴向坐标：像素方向角 -> 最近格子。 */
function axialFromAngle(angle: number, distance: number): Position {
  const x = Math.cos(angle) * distance;
  const y = Math.sin(angle) * distance;
  const qf = (Math.sqrt(3) / 3) * x - (1 / 3) * y;
  const rf = (2 / 3) * y;
  return cubeRound(qf, rf);
}

function cubeRound(qf: number, rf: number): Position {
  const sf = -qf - rf;
  let q = Math.round(qf);
  let r = Math.round(rf);
  let s = Math.round(sf);
  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(s - sf);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  // Math.round(-0.4) 会得到 -0；不归一就会让 hexKey 出现 "-0,3" 与 "0,3" 两套键而查表失配。
  return { q: nz(q), r: nz(r) };
}

/** 归一 -0：避免 hexKey 出现 "-0,3" 与 "0,3" 两套键，令格位查表失配。 */
function nz(value: number): number {
  return value === 0 ? 0 : value;
}

/** 180° 点对称（绕中心），等价于旋转 3×60°；也用于「朝中心」方向计算。 */
function mirror(pos: Position): Position {
  return { q: nz(-pos.q), r: nz(-pos.r) };
}

/** 60° 旋转在六边形网格上恰好是整格映射（轴向坐标）：(q, r) → (-r, q + r)。 */
function rotate60(pos: Position): Position {
  return { q: nz(-pos.r), r: nz(pos.q + pos.r) };
}

/** 绕中心旋转 steps×60°（steps 可为负）。 */
function rotateSteps(pos: Position, steps: number): Position {
  const normalized = ((steps % 6) + 6) % 6;
  let result = { q: pos.q, r: pos.r };
  for (let i = 0; i < normalized; i++) result = rotate60(result);
  return result;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

interface Symmetry {
  /** 对称扇区数 m：地图切成 m 个全等扇区，绕中心旋转 360/m 度互为镜像。 */
  sectors: number;
  /** 每个扇区对应的 60° 步数 r = 6/m。 */
  step60: number;
}

/**
 * 玩家数可用的旋转对称。六边形网格只在 60° 的整数倍旋转下自映射，而 n 个等分出生位需要
 * 每 360/n 度互相对应；两者取最小公倍角 r×60°（r = 6/gcd(n,6)）。r 取到 6 即只剩恒等变换，
 * 说明该人数在这张网格上根本没有对称解（5、7 人），返回 null 交由调用方如实降级。
 * 结果：2/4/8 人 → 180°（m=2）；3 人 → 120°（m=3）；6 人 → 60°（m=6）。
 */
function symmetryFor(playerCount: number): Symmetry | null {
  const step60 = 6 / gcd(playerCount, 6);
  if (step60 >= 6) return null;
  return { sectors: 6 / step60, step60 };
}

/** 单个格子所在的对称轨道（绕中心旋转整圈的 m 个落点；中心点轨道退化为自身）。 */
function orbitOf(pos: Position, symmetry: Symmetry): Position[] {
  return Array.from({ length: symmetry.sectors }, (_, j) => rotateSteps(pos, j * symmetry.step60));
}

function pixelAngle(pos: Position): number {
  const x = Math.sqrt(3) * (pos.q + pos.r / 2);
  const y = 1.5 * pos.r;
  return Math.atan2(y, x);
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}

// ---------- 生成主体 ----------

const UNIT_BASE: Record<UnitType, UnitSpec> = {
  infantry: { hp: 100, attack: 30, defense: 8, moveRange: 3, attackRange: 1, cost: 45, canCapture: true },
  scout: { hp: 65, attack: 16, defense: 4, moveRange: 5, attackRange: 1, cost: 38, canCapture: true },
  heavy: { hp: 150, attack: 38, defense: 13, moveRange: 2, attackRange: 1, cost: 92, canCapture: false },
  ranger: { hp: 72, attack: 44, defense: 3, moveRange: 2, attackRange: 3, cost: 78, canCapture: false },
  support: { hp: 82, attack: 10, defense: 5, moveRange: 3, attackRange: 1, cost: 60, canCapture: false, healPower: 22 },
};

const KIND_CYCLE: ControlPointKind[] = ['supply', 'forward_base', 'repair'];

const KIND_NAMES: Record<ControlPointKind, string> = {
  supply: '补给站',
  forward_base: '前哨基地',
  repair: '维修站',
};

const HEX_OFFSETS: Position[] = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
  { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
];

/**
 * 生成一张随机地图配置。playerCount 决定出生位数量（2-8）。
 * 内部会反复重试地形抽样直到所有出生位/据点经可通行格互相连通，
 * 因此返回值始终可玩；失败兜底是清空障碍地形。
 */
export function generateRandomMapConfig(
  rawOptions: RandomMapOptions,
  playerCount: number,
  /** 传入即回填每个参数的实际取值（预览接口用它回显「本图 X」）；纯输出，不影响随机数流。 */
  resolved?: RandomParamValues,
): MapConfig {
  if (!Number.isInteger(playerCount) || playerCount < 2 || playerCount > 8) {
    throw new Error('玩家人数必须是 2-8 的整数');
  }
  // 本函数可被直接调用（RL/测试）而绕过 sanitize，故旧地形密度在这里也要归一化；
  // 用浅拷贝避免改写调用方传入的对象。
  const options = { ...rawOptions };
  if (options.mode === 'fog') {
    throw new Error('random.mode="fog" 暂不支持：迷雾+同时请使用静态地图 maps/fog-harbor.json / maps/fog-paths.json（2 人）或 maps/fog-crossing.json（3 人）');
  }
  splitLegacyTerrainDensity(options);
  const streams = createRng(options.seed);
  // 结构性随机源：地形、出生位、据点摆放、初始单位构成。参数一律从各自独立的流里取值，
  // 所以把某个参数改区间或改成固定值，不会让别的参数跟着变。
  const { rng, seedText } = streams;
  const requestedSymmetric = options.symmetric ?? true;
  const mode: GameMode = options.mode ?? 'standard';
  // 实际生效的对称：请求对称但该人数在六边形网格上无解时（5、7 人）如实降级为非对称，
  // 避免产出「标称对称、实则出生位与地形都不镜像」的假对称图。
  const symmetry = requestedSymmetric ? symmetryFor(playerCount) : null;
  const symmetric = symmetry !== null;

  // 半径：多人局保证足够空间。
  let radius = Math.round(resolveParam(options.radius, 'radius', streams));
  radius = Math.max(radius, playerCount <= 4 ? 5 : playerCount <= 6 ? 6 : 7);

  const playableCells = createRadiusPlayableCells(radius);
  const playableSet = new Set(playableCells.map(hexKey));

  // 出生位：均分角度，保证偶数玩家时两两中心对称。
  const spawnDistance = Math.max(3, radius - 1);
  const baseAngle = rng() * Math.PI * 2;
  const spawnPositions: Position[] = [];
  const taken = new Set<string>();
  for (let i = 0; i < playerCount; i++) {
    const ideal = axialFromAngle(baseAngle + (i * 2 * Math.PI) / playerCount, spawnDistance);
    const pos = findFreeCell(ideal, playableSet, taken, radius);
    spawnPositions.push(pos);
    taken.add(hexKey(pos));
  }
  // 对称模式：只保留每条旋转轨道（基本扇区内的 index < stride）的实测落点，
  // 其余出生位由轨道代表点绕中心旋转精确得出——findFreeCell 的避让会让落点偏离
  // 理想角位，若不归一化，地形/据点即使镜像、出生位也不镜像，公平性无从谈起。
  if (symmetry) {
    const stride = playerCount / symmetry.sectors;
    for (let i = 0; i < stride; i++) {
      for (let j = 1; j < symmetry.sectors; j++) {
        spawnPositions[i + j * stride] = rotateSteps(spawnPositions[i], j * symmetry.step60);
      }
    }
  }

  // 据点：中心（数量为奇数时）+ 环形分布；对称模式按旋转轨道整体放置。
  let cpCount = Math.round(resolveParam(options.controlPointCount, 'controlPointCount', streams));
  // 歼灭规则（annihilation / royale）：每个出生位必须绑定唯一据点（loader 硬约束），请求量至少与出生位数持平。
  if (isAnnihilationElim(mode)) cpCount = Math.max(cpCount, playerCount);
  let controlPoints = placeControlPoints(cpCount, radius, symmetry, rng, spawnPositions, playableSet, taken);
  // 放置失败可能少于请求量：不足出生位数时放宽间距规则补放，保证绑定可行性。
  if (isAnnihilationElim(mode) && controlPoints.length < spawnPositions.length) {
    controlPoints = topUpControlPoints(
      controlPoints, spawnPositions, spawnPositions.length, playableSet, taken, symmetry,
    );
  }

  // 回合/行动点/经济/总部参数：每项从自己的参数流取值，互不影响。
  // 无回合上限时 maxTurns 抽到的值直接丢弃（它只影响自己的流，不会波及别的参数）。
  const maxTurnsRoll = Math.round(resolveParam(options.maxTurns, 'maxTurns', streams));
  const maxTurns = options.noTurnLimit === true ? null : maxTurnsRoll;
  const actionsPerTurn = Math.round(resolveParam(options.actionsPerTurn, 'actionsPerTurn', streams));
  const startingSupplies = Math.round(resolveParam(options.startingSupplies, 'startingSupplies', streams));
  const baseIncome = Math.round(resolveParam(options.baseIncome, 'baseIncome', streams));
  const headquartersHp = Math.round(resolveParam(options.headquartersHp, 'headquartersHp', streams));
  const headquartersDefense = Math.round(resolveParam(options.headquartersDefense, 'headquartersDefense', streams));
  const variation = resolveParam(options.unitStatVariation, 'unitStatVariation', streams);

  // 炮火参数（仅歼灭规则（annihilation / royale）注入配置）：各用自己的参数流。
  const artillery = {
    startRound: Math.round(resolveParam(options.artilleryStartRound, 'artilleryStartRound', streams)),
    intervalRounds: Math.round(resolveParam(options.artilleryIntervalRounds, 'artilleryIntervalRounds', streams)),
    damage: Math.round(resolveParam(options.artilleryDamage, 'artilleryDamage', streams)),
    minimumSafeRadius: Math.round(resolveParam(options.artilleryMinimumSafeRadius, 'artilleryMinimumSafeRadius', streams)),
  };

  // 地形：水域与阻挡各自独立密度（旧 terrainDensity 已在 sanitize 时按 60/40 拆开）。
  const waterDensity = resolveParam(options.waterDensity, 'waterDensity', streams);
  const wallDensity = resolveParam(options.wallDensity, 'wallDensity', streams);
  const terrainCells = sampleTerrain(
    waterDensity, wallDensity, symmetry, rng, playableCells, playableSet, spawnPositions,
    controlPoints.map(cp => ({ q: cp.q, r: cp.r })),
  );

  // 出生位配置（总部 + 初始单位）。初始单位数量/构成全局抽一次、全员共享（公平性）。
  // startingUnitCount 收窄/固定数量（v3.3.0 边角采样用），省略时走默认范围 [0,4] 均匀随机。
  const startingUnitCount = Math.round(resolveParam(options.startingUnitCount, 'startingUnitCount', streams));
  const startingWeights = resolveStartingWeights(options, streams);
  const startingUnits = sampleStartingUnits(rng, startingUnitCount, startingWeights);
  const blockedCells = new Set(terrainCells.map(hexKey));
  const spawnSlots = buildSpawnSlots(
    mode, spawnPositions, playableSet, controlPoints, symmetry, startingUnits, blockedCells,
  );
  // 出生位相邻格可能被其他出生位的单位/据点占用；极端配置下补位仍可能不足。
  // 此时统一降级到最少的一方，避免同一张图里有人少单位开局（公平性优先于请求数量）。
  const actualUnitCount = Math.min(...spawnSlots.map(slot => slot.startingUnits.length));
  if (actualUnitCount < startingUnits.length) {
    for (const slot of spawnSlots) slot.startingUnits = slot.startingUnits.slice(0, actualUnitCount);
  }
  // 追赶补给：三项都不给则整块不注入（默认随机图没有追赶机制，与改动前逐位一致）。
  const comebackRequested = options.comebackStartRound !== undefined
    || options.comebackScoreGapPercent !== undefined
    || options.comebackAmountPerRound !== undefined;

  const config = {
    mode,
    name: '随机战场',
    description: `种子 ${seedText} · 半径 ${radius} · ${playerCount} 人 · ${symmetric ? '对称' : '非对称'}`,
    grid: 'hex',
    orientation: 'pointy',
    radius,
    playableCells,
    terrainCells,
    controlPoints,
    headquarters: {
      player_a: { ...spawnSlots[0].headquarters },
      player_b: { ...spawnSlots[1].headquarters },
    },
    startingUnits: [
      ...spawnSlots[0].startingUnits.map(unit => ({ ...unit, owner: 'player_a' as const })),
      ...spawnSlots[1].startingUnits.map(unit => ({ ...unit, owner: 'player_b' as const })),
    ],
    spawnSlots,
    layouts: { [playerCount]: spawnSlots.map(slot => slot.id) },
    supportedPlayerCounts: [playerCount],
    units: buildUnitSpecs(variation, options, streams),
    headquartersSpec: { hp: headquartersHp, defense: headquartersDefense },
    balance: {
      startingSupplies,
      baseIncome,
      // 战斗波动：省略＝固定 3/6，只有显式区间才在自己那条参数流上抽一次。
      damageVarianceRange: resolveFixedIntParam(options.damageVarianceRange, 3, streams.param('damageVarianceRange')),
      minimumDamage: resolveFixedIntParam(options.minimumDamage, 1, streams.param('minimumDamage')),
      healVarianceRange: resolveFixedIntParam(options.healVarianceRange, 6, streams.param('healVarianceRange')),
      actionsPerTurn,
      maxTurns,
      // 「只能从据点部署」仅在显式关闭时写入，默认路径不产生该字段。
      ...(options.deployFromHq === false ? { deployFromHq: false } : {}),
      // 追赶补给：三项都不给则不注入整块（默认路径无该字段）。
      ...(comebackRequested
        ? {
            comebackSupply: {
              startRound: resolveFixedIntParam(options.comebackStartRound, 4, streams.param('comebackStartRound')),
              scoreGapPercent: resolveFixedIntParam(options.comebackScoreGapPercent, 30, streams.param('comebackScoreGapPercent')),
              amountPerRound: resolveFixedIntParam(options.comebackAmountPerRound, 14, streams.param('comebackAmountPerRound')),
            },
          }
        : {}),
      adjudicationWeights: {
        ...sampleAdjudicationWeights(streams, options.adjudicationArmyValue, options.adjudicationKillValue),
        // 流量占比留空＝不写该字段（引擎默认 0.7）；显式给出时才写入。
        ...(options.adjudicationControlPointFlowRatio === undefined
          ? {}
          : {
              controlPointFlowRatio: resolveFixedFloatParam(
                options.adjudicationControlPointFlowRatio, 0.7, streams.param('adjudicationControlPointFlowRatio'),
              ),
            }),
      },
      controlPointTypes: sampleControlPointTypes(streams, {
        supply: options.supplyIncome,
        forwardBase: options.forwardBaseIncome,
        repair: options.repairIncome,
        forwardBaseDeployDiscount: options.forwardBaseDeployDiscount,
        repairAmount: options.repairPointRepairAmount,
        supplyCanDeploy: options.supplyCanDeploy,
        forwardBaseCanDeploy: options.forwardBaseCanDeploy,
        repairCanDeploy: options.repairCanDeploy,
      }),
    },
    // 歼灭规则（annihilation / royale）注入炮火收缩圈配置；minimumSafeRadius < radius 已由边界表保证（radius ≥ 5）。
    ...(isAnnihilationElim(mode) ? { annihilation: { artillery } } : {}),
  };

  // 最终兜底校验：任何生成结果都必须通过与静态地图相同的验证。
  const validated = validateGeneratedMap(config, 'random') as MapConfig;
  if (resolved) {
    Object.assign(resolved, resolveParamValues(validated, {
      waterDensity, wallDensity, variation, startingWeights,
    }));
  }
  return validated;
}

/** 配置里不落字段、只能从生成时局部变量带出的几个参数。 */
interface ResolvedLocals {
  waterDensity: number;
  wallDensity: number;
  variation: number;
  startingWeights: typeof STARTING_WEIGHT_DEFAULTS;
}

/**
 * 反推每个随机参数的实际取值（键与 RandomMapOptions / 前端 PARAMS 一致）。
 * 纯读取、不消耗随机数：预览接口用它把「掷出来的数值」回传给前端参数行。
 */
function resolveParamValues(cfg: MapConfig, locals: ResolvedLocals): RandomParamValues {
  const balance = cfg.balance;
  const points = balance.controlPointTypes;
  const comeback = balance.comebackSupply;
  const adjudication = balance.adjudicationWeights;
  const artillery = cfg.annihilation?.artillery;
  const actualStartingUnitCount = cfg.spawnSlots.length > 0
    ? Math.min(...cfg.spawnSlots.map(slot => slot.startingUnits.length))
    : 0;
  const values: RandomParamValues = {
    radius: cfg.radius,
    waterDensity: locals.waterDensity,
    wallDensity: locals.wallDensity,
    // 据点数是实际落成的数量（歼灭系会被出生位数抬升，才是本图真实值）。
    controlPointCount: cfg.controlPoints.length,
    maxTurns: balance.maxTurns,
    actionsPerTurn: balance.actionsPerTurn,
    startingSupplies: balance.startingSupplies,
    baseIncome: balance.baseIncome,
    supplyIncome: points?.supply.income ?? null,
    forwardBaseIncome: points?.forward_base.income ?? null,
    repairIncome: points?.repair.income ?? null,
    forwardBaseDeployDiscount: points?.forward_base.deployDiscount ?? null,
    repairPointRepairAmount: points?.repair.repairAmount ?? null,
    comebackStartRound: comeback?.startRound ?? null,
    comebackScoreGapPercent: comeback?.scoreGapPercent ?? null,
    comebackAmountPerRound: comeback?.amountPerRound ?? null,
    // 取最小值而不是 slot_a：若未来生成回归导致某个出生位短缺，回显不应掩盖它。
    startingUnitCount: actualStartingUnitCount,
    startingWeightInfantry: locals.startingWeights.infantry,
    startingWeightScout: locals.startingWeights.scout,
    startingWeightHeavy: locals.startingWeights.heavy,
    startingWeightRanger: locals.startingWeights.ranger,
    unitStatVariation: locals.variation,
    damageVarianceRange: balance.damageVarianceRange,
    healVarianceRange: balance.healVarianceRange,
    minimumDamage: balance.minimumDamage,
    adjudicationArmyValue: adjudication.armyValue,
    adjudicationKillValue: adjudication.killValue ?? null,
    // 留空＝引擎默认 0.7，这里回显真正生效的占比。
    adjudicationControlPointFlowRatio: adjudication.controlPointFlowRatio ?? 0.7,
    headquartersHp: cfg.headquartersSpec.hp,
    headquartersDefense: cfg.headquartersSpec.defense,
    artilleryStartRound: artillery?.startRound ?? null,
    artilleryIntervalRounds: artillery?.intervalRounds ?? null,
    artilleryDamage: artillery?.damage ?? null,
    artilleryMinimumSafeRadius: artillery?.minimumSafeRadius ?? null,
  };
  // 兵种属性：键＝兵种 + 属性名（infantryHp / scoutMoveRange …），与面板 PARAMS 同名。
  const STAT_SUFFIX: Record<string, string> = {
    hp: 'Hp', attack: 'Attack', defense: 'Defense', moveRange: 'MoveRange',
    attackRange: 'AttackRange', cost: 'Cost', healPower: 'HealPower',
  };
  for (const [type, spec] of Object.entries(cfg.units) as [UnitType, UnitSpec][]) {
    for (const [stat, suffix] of Object.entries(STAT_SUFFIX)) {
      const value = (spec as unknown as Record<string, unknown>)[stat];
      if (typeof value === 'number') values[`${type}${suffix}`] = value;
    }
  }
  // 治疗射程留空时引擎回退攻击射程，这里回显真正生效的射程。
  values.supportHealRange = cfg.units.support.healRange ?? cfg.units.support.attackRange;
  return values;
}

function findFreeCell(ideal: Position, playableSet: Set<string>, taken: Set<string>, radius: number): Position {
  const isValid = (pos: Position): boolean =>
    playableSet.has(hexKey(pos)) && !taken.has(hexKey(pos)) && hexDistance(pos, { q: 0, r: 0 }) >= 2;
  if (isValid(ideal)) return ideal;
  // 由近及远螺旋搜索最近的可用格。
  const candidates: Position[] = [];
  for (let range = 1; range <= radius; range++) {
    for (let dq = -range; dq <= range; dq++) {
      for (let dr = Math.max(-range, -dq - range); dr <= Math.min(range, -dq + range); dr++) {
        if (Math.max(Math.abs(dq), Math.abs(dr), Math.abs(-dq - dr)) !== range) continue;
        candidates.push({ q: ideal.q + dq, r: ideal.r + dr });
      }
    }
    for (const candidate of candidates) {
      if (isValid(candidate)) return candidate;
    }
    candidates.length = 0;
  }
  throw new Error('没有可用的空格放置出生位');
}

interface GeneratedControlPoint {
  id: string;
  name: string;
  kind: ControlPointKind;
  q: number;
  r: number;
}

function topUpControlPoints(
  existing: GeneratedControlPoint[],
  spawnPositions: Position[],
  target: number,
  playableSet: Set<string>,
  taken: Set<string>,
  symmetry: Symmetry | null,
): GeneratedControlPoint[] {
  const points = [...existing];
  // 在已有据点/出生位的邻近格补放，保持分布相对均匀；间距规则放宽，只要求格位空闲。
  const claimable = (pos: Position): boolean => playableSet.has(hexKey(pos)) && !taken.has(hexKey(pos));
  // 对称模式整轨道补放：单个据点会让据点集失去旋转闭合，对称局的领土分配随之无法镜像。
  const orbit = (pos: Position): Position[] => (symmetry ? orbitOf(pos, symmetry) : [pos]);
  const accept = (pos: Position): boolean => {
    const members = orbit(pos);
    const keys = new Set(members.map(hexKey));
    if (keys.size !== members.length) return false; // 退化为中心点（轨道只剩自身）时不补
    return members.every(claimable);
  };
  const candidatePool = (): Position[] => {
    const anchors = [...points.map(cp => ({ q: cp.q, r: cp.r })), ...spawnPositions];
    const seen = new Set<string>();
    const list: Position[] = [];
    for (const anchor of anchors) {
      for (const offset of HEX_OFFSETS) {
        const cell = { q: anchor.q + offset.q, r: anchor.r + offset.r };
        const key = hexKey(cell);
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(cell);
      }
    }
    return list;
  };
  while (points.length < target) {
    let placed = false;
    for (const pos of candidatePool()) {
      if (!accept(pos)) continue;
      for (const cell of orbit(pos)) {
        const kind = KIND_CYCLE[points.length % KIND_CYCLE.length];
        points.push({
          id: `cp_${points.length + 1}`,
          name: `${KIND_NAMES[kind]} ${points.length + 1}`,
          kind,
          q: cell.q,
          r: cell.r,
        });
        taken.add(hexKey(cell));
      }
      placed = true;
      break;
    }
    if (!placed) break;
  }
  return points;
}

/**
 * 对称模式下的据点计划：据点须整轨道放置（中心点轨道为 1），故总数只能取 m×k 或 m×k+1。
 * 取不小于请求量的最小可达值——宁可略多，也不要把据点削到远少于请求（6 人局 m=6 时若取最近，
 * 请求 2 个据点会只剩中心 1 个）。m=2 时任意整数都可达，行为与旧版完全一致。
 */
function symmetricControlPointPlan(count: number, sectors: number): { orbits: number; center: boolean } {
  const achievable: number[] = [];
  for (let orbits = 0; orbits <= Math.ceil(count / sectors) + 1; orbits++) {
    achievable.push(orbits * sectors, orbits * sectors + 1);
  }
  const sorted = [...new Set(achievable)].filter(total => total >= 1).sort((a, b) => a - b);
  const chosen = sorted.find(total => total >= count) ?? sorted[sorted.length - 1];
  return { orbits: Math.floor(chosen / sectors), center: chosen % sectors === 1 };
}

function placeControlPoints(
  count: number,
  radius: number,
  symmetry: Symmetry | null,
  rng: () => number,
  spawnPositions: Position[],
  playableSet: Set<string>,
  taken: Set<string>,
): GeneratedControlPoint[] {
  const points: GeneratedControlPoint[] = [];
  const claimable = (pos: Position): boolean =>
    playableSet.has(hexKey(pos)) && !taken.has(hexKey(pos))
    && !spawnPositions.some(spawn => hexDistance(spawn, pos) < 3);
  const claim = (pos: Position, kind: ControlPointKind): boolean => {
    if (!claimable(pos)) return false;
    taken.add(hexKey(pos));
    const index = points.length;
    points.push({ id: `cp_${index + 1}`, name: `${KIND_NAMES[kind]} ${index + 1}`, kind, q: pos.q, r: pos.r });
    return true;
  };
  // 据点轨道必须整条原子放置：只放一半会在旋转下失衡（中心点轨道退化为自身，不参与）。
  const claimOrbit = (pos: Position, kind: ControlPointKind): boolean => {
    const members = symmetry ? orbitOf(pos, symmetry) : [pos];
    const keys = new Set(members.map(hexKey));
    if (keys.size !== members.length) return false;
    if (!members.every(claimable)) return false;
    for (const member of members) claim(member, kind);
    return true;
  };

  const ringDistance = Math.max(2, Math.round(radius / 2));
  const ringBase = rng() * Math.PI * 2;

  if (symmetry) {
    // 据点按轨道（扇区）放置：轨数 × m（外加可选中心点）。退避按「距离近→远→更近」×
    // 「角度扫满一个扇区」二维搜索，避免小半径下可放格子集中在边缘时整轨落空。
    const plan = symmetricControlPointPlan(count, symmetry.sectors);
    if (plan.center) {
      const centerKind = KIND_CYCLE[Math.floor(rng() * KIND_CYCLE.length)];
      claim({ q: 0, r: 0 }, centerKind);
    }
    const wedge = (2 * Math.PI) / symmetry.sectors;
    for (let i = 0; i < plan.orbits; i++) {
      const kind = KIND_CYCLE[i % KIND_CYCLE.length];
      const angle = ringBase + (i * wedge) / Math.max(1, plan.orbits);
      outer:
      for (let ringTry = 0; ringTry < 4; ringTry++) {
        const distance = Math.min(radius, Math.max(1, ringDistance + [0, 1, -1, 2][ringTry]));
        for (let sweep = 0; sweep < 12; sweep++) {
          const pos = axialFromAngle(angle + sweep * (wedge / 12), distance);
          if (claimOrbit(pos, kind)) break outer;
        }
      }
    }
  } else {
    const includeCenter = count % 2 === 1;
    const ringCount = count - (includeCenter ? 1 : 0);
    if (includeCenter) {
      const centerKind = KIND_CYCLE[Math.floor(rng() * KIND_CYCLE.length)];
      if (!claim({ q: 0, r: 0 }, centerKind)) {
        // 中心不可用时退化为环形多放一个（偶数化）。
        return placeControlPoints(count + 1, radius, null, rng, spawnPositions, playableSet, new Set([...taken].filter(key => key !== '0,0')));
      }
    }
    for (let i = 0; i < ringCount; i++) {
      const kind = KIND_CYCLE[i % KIND_CYCLE.length];
      const angle = ringBase + (i * 2 * Math.PI) / ringCount + (rng() - 0.5) * (Math.PI / ringCount);
      const distance = ringDistance + Math.floor(rng() * 3) - 1;
      const pos = axialFromAngle(angle, Math.max(1, distance));
      if (!claim(pos, kind)) claim(axialFromAngle(angle, ringDistance), kind);
    }
  }
  // 保底：极端小半径下环形落点可能全部失败，全局扫描任意可放轨道；
  // 连轨道都放不下（出生位贴中心）时退化为可放单点，至少保证有占点博弈。
  if (points.length === 0) {
    let matched = false;
    for (const key of playableSet) {
      const [q, r] = key.split(',').map(Number);
      if (claimOrbit({ q, r }, 'supply')) { matched = true; break; }
    }
    if (!matched) {
      for (const key of playableSet) {
        const [q, r] = key.split(',').map(Number);
        if (claim({ q, r }, 'supply') && points.length >= 2) break;
      }
    }
  }
  return points;
}

function sampleTerrain(
  waterDensity: number,
  wallDensity: number,
  symmetry: Symmetry | null,
  rng: () => number,
  playableCells: Position[],
  playableSet: Set<string>,
  spawnPositions: Position[],
  controlPointPositions: Position[],
): { q: number; r: number; terrain: 'water' | 'blocker' }[] {
  const protectedCells = new Set<string>();
  for (const cell of playableCells) {
    // 出生位只保护到 1 环：初始单位优先落在总部邻格；极端拥挤时补位到 2 环，补位会过滤地形；
    // 保护 2 环会在出生位较多时连成一整条带，把整个中圈挤出采样域（障碍只剩外圈）。
    const nearSpawn = spawnPositions.some(spawn => hexDistance(spawn, cell) <= 1);
    // 据点只保单格：部署单位只需据点本身可走，相邻连通性由 allReachable 兜底；
    // 若连相邻也保护，据点数量多且均分时（如 6 据点）会整环吃掉三层，中圈再无地形。
    const nearCenterOrCp = hexDistance(cell, { q: 0, r: 0 }) === 0
      || controlPointPositions.some(cp => hexDistance(cp, cell) === 0);
    if (nearSpawn || nearCenterOrCp) protectedCells.add(hexKey(cell));
  }
  // 基本域：每条旋转轨道只留一个代表格（按 (q,r) 取最小）。代表格抽样后整轨道复刻，
  // 只要出生位/据点集本身旋转闭合，保护格也闭合，复刻就不会落回受保护区域。
  const orbit = (pos: Position): Position[] => (symmetry ? orbitOf(pos, symmetry) : [pos]);
  const canonicalKey = (pos: Position): string => {
    if (!symmetry) return hexKey(pos);
    let best = pos;
    for (const member of orbit(pos)) {
      if (member.q < best.q || (member.q === best.q && member.r < best.r)) best = member;
    }
    return hexKey(best);
  };

  const sectors = symmetry ? symmetry.sectors : 1;
  // 水的占比在连通性重抽时保持不变，只整体摊薄总密度（每次重抽减 0.03）。
  const initialTotal = waterDensity + wallDensity;
  const waterShare = initialTotal > 0 ? waterDensity / initialTotal : 0;
  let currentTotal = initialTotal;
  for (let attempt = 0; attempt < 200; attempt++) {
    if (attempt > 0 && attempt % 50 === 0) currentTotal = Math.max(0, currentTotal - 0.03);
    const waterTarget = Math.floor(playableCells.length * currentTotal * waterShare);
    const wallTarget = Math.floor(playableCells.length * currentTotal * (1 - waterShare));
    const terrain = new Map<string, 'water' | 'blocker'>();

    if (currentTotal > 0 && (waterDensity > 0 || wallDensity > 0)) {
      const candidates = playableCells.filter(cell =>
        !protectedCells.has(hexKey(cell)) && hexKey(cell) === canonicalKey(cell));
      shuffleInPlace(candidates, rng);
      // 水域与阻挡各占前 / 后若干轨道（candidates 已打乱，故两类在空间上都是随机子集）。
      // 密度为 0 的一类整局不出现；正值密度至少给一组轨道——小地图上 floor 会把
      // 「设了 0.01 水域」算成 0 格，出现「请求水域却没有水」的观感 bug。
      const picksOf = (target: number, density: number): number =>
        (density > 0 ? Math.max(1, Math.ceil(target / sectors)) : 0);
      const waterPicks = picksOf(waterTarget, waterDensity);
      const wallPicks = picksOf(wallTarget, wallDensity);
      const picks = candidates.slice(0, waterPicks + wallPicks);
      for (let index = 0; index < picks.length; index++) {
        const kind: 'water' | 'blocker' = index < waterPicks ? 'water' : 'blocker';
        for (const member of orbit(picks[index])) {
          if (playableSet.has(hexKey(member))) terrain.set(hexKey(member), kind);
        }
      }
    }

    if (allReachable(playableCells, terrain, spawnPositions, controlPointPositions)) {
      return [...terrain.entries()].map(([key, kind]) => {
        const [q, r] = key.split(',').map(Number);
        return { q, r, terrain: kind };
      }).sort((a, b) => a.q - b.q || a.r - b.r);
    }
  }
  // 兜底：不放任何障碍地形，保证可玩。
  return [];
}

/** 从第一个出生位出发，全部可通行格必须连通（出生位/据点受保护必为 plain，自然覆盖）。 */
function allReachable(
  playableCells: Position[],
  terrain: Map<string, 'water' | 'blocker'>,
  spawnPositions: Position[],
  controlPointPositions: Position[],
): boolean {
  const passable = new Set(playableCells.map(hexKey).filter(key => !terrain.has(key)));
  const start = hexKey(spawnPositions[0]);
  if (!passable.has(start)) return false;
  for (const target of [...spawnPositions, ...controlPointPositions]) {
    if (!passable.has(hexKey(target))) return false;
  }
  const visited = new Set<string>([start]);
  const queue: Position[] = [spawnPositions[0]];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    for (const [dq, dr] of [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]]) {
      const next = { q: current.q + dq, r: current.r + dr };
      const key = hexKey(next);
      if (!passable.has(key) || visited.has(key)) continue;
      visited.add(key);
      queue.push(next);
    }
  }
  return visited.size === passable.size;
}

/**
 * 出生位 → 居留据点的唯一分配（歼灭规则（annihilation / royale）专用，store 据此设开局据点归属）。
 * 采用「就近优先」贪心：每轮挑当前总距离最小的一对；对称局以整条旋转轨道整体计分，
 * 保证每个出生位绑定的是空间上邻近的据点（而非索引对位的据点），且对称局领土严格旋转闭合。
 */
function bindControlPoints(
  mode: GameMode,
  spawnPositions: Position[],
  controlPoints: GeneratedControlPoint[],
  symmetry: Symmetry | null,
): (string | undefined)[] {
  const count = spawnPositions.length;
  const bindings: (string | undefined)[] = new Array(count).fill(undefined);
  // 仅歼灭系需要据点归属；据点数不足以覆盖全部出生位时交由 loader 校验兜底（与旧行为一致）。
  if (!isAnnihilationElim(mode) || controlPoints.length < count) return bindings;

  const used = new Set<string>();
  const at = (cp: GeneratedControlPoint): Position => ({ q: cp.q, r: cp.r });
  const cpByKey = new Map(controlPoints.map(cp => [hexKey({ q: cp.q, r: cp.r }), cp]));
  const remaining = new Set(spawnPositions.map((_, index) => index));
  // 对称局：一条轨道内的出生位索引步长（把 360°/n 的角序换成 360°/m 的轨道序）。
  const stride = symmetry ? count / symmetry.sectors : 0;
  const orbitIndices = (index: number): number[] => (symmetry
    ? Array.from({ length: symmetry.sectors }, (_, j) => (index + j * stride) % count)
    : [index]);

  while (remaining.size > 0) {
    let best: {
      score: number;
      index: number;
      orbitIndices: number[];
      cpOrbit: GeneratedControlPoint[];
    } | null = null;
    for (const index of remaining) {
      const hq = spawnPositions[index];
      const orbitIdx = orbitIndices(index);
      // 出生位轨道落点：轨道代表点绕中心旋转（与 buildSpawnSlots 写入的 HQ 同源）。
      const spawnOrbit = symmetry
        ? orbitIdx.map((_, j) => (j === 0 ? hq : rotateSteps(hq, j * symmetry.step60)))
        : [hq];
      for (const cp of controlPoints) {
        if (used.has(cp.id)) continue;
        let cpOrbit: GeneratedControlPoint[];
        if (symmetry) {
          cpOrbit = [];
          let feasible = true;
          for (let j = 0; j < spawnOrbit.length; j++) {
            const member = cpByKey.get(hexKey(rotateSteps(at(cp), j * symmetry.step60)));
            if (member === undefined || used.has(member.id)) { feasible = false; break; }
            cpOrbit.push(member);
          }
          // 中心据点自映射（轨道退化为自身），不参与轨道绑定，留作公共争夺点。
          if (!feasible || new Set(cpOrbit.map(m => m.id)).size !== spawnOrbit.length) continue;
        } else {
          cpOrbit = [cp];
        }
        let score = 0;
        for (let j = 0; j < spawnOrbit.length; j++) score += hexDistance(spawnOrbit[j], at(cpOrbit[j]));
        if (best === null || score < best.score) best = { score, index, orbitIndices: orbitIdx, cpOrbit };
      }
    }
    if (best === null) {
      // 对称局无可用轨道（据点集不闭合的极端情形）：退化为各自就近唯一分配。
      for (const index of [...remaining]) {
        let pick: GeneratedControlPoint | null = null;
        let pickDistance = Number.POSITIVE_INFINITY;
        for (const cp of controlPoints) {
          if (used.has(cp.id)) continue;
          const distance = hexDistance(spawnPositions[index], at(cp));
          if (distance < pickDistance || (distance === pickDistance && pick !== null && cp.id < pick.id)) {
            pickDistance = distance;
            pick = cp;
          }
        }
        if (pick === null) break;
        bindings[index] = pick.id;
        used.add(pick.id);
        remaining.delete(index);
      }
      break;
    }
    for (let j = 0; j < best.orbitIndices.length; j++) {
      const slotIndex = best.orbitIndices[j];
      const cp = best.cpOrbit[j];
      bindings[slotIndex] = cp.id;
      used.add(cp.id);
      if (remaining.has(slotIndex)) remaining.delete(slotIndex);
    }
  }
  return bindings;
}

function buildSpawnSlots(
  mode: GameMode,
  spawnPositions: Position[],
  playableSet: Set<string>,
  controlPoints: GeneratedControlPoint[],
  symmetry: Symmetry | null,
  startingUnits: UnitType[],
  blockedCells: ReadonlySet<string>,
): SpawnSlotConfig[] {
  // 歼灭规则（annihilation / royale）的出生位绑定居留据点（store 据此设据点归属）：按空间就近唯一分配，
  // 对称局按旋转轨道成组处理，保证开局领土与静态图「老家据点」语义一致且旋转闭合。
  const bindings = bindControlPoints(mode, spawnPositions, controlPoints, symmetry);
  // 所有总部先入占用集：补位可能用到 2 环，避免把单位放到尚未处理的总部格上。
  const occupied = new Set<string>([
    ...controlPoints.map(cp => hexKey(cp)),
    ...spawnPositions.map(hexKey),
  ]);
  const slots: SpawnSlotConfig[] = new Array(spawnPositions.length);
  const placed: boolean[] = new Array(spawnPositions.length).fill(false);
  const count = spawnPositions.length;
  const stride = symmetry ? count / symmetry.sectors : 0;
  const orbitIndices = (index: number): number[] => (symmetry
    ? Array.from({ length: symmetry.sectors }, (_, j) => (index + j * stride) % count)
    : [index]);

  // 初始单位优先放在最靠近地图中心的邻格：从正对中心起按角度依次取格。
  // 相邻格不足时（多人局出生位相距 2 格会共享邻格）用 2 环空格补位；
  // 2 环可能有地形，按 blockedCells 过滤，绝不把单位放进水域/阻挡。
  const unitCellsFor = (hq: Position): Position[] => {
    const hqAngle = pixelAngle(mirror(hq));
    const candidates = [
      ...HEX_OFFSETS.map(offset => ({ q: hq.q + offset.q, r: hq.r + offset.r })),
      ...hexRange(hq, 2).filter(cell => hexDistance(cell, hq) === 2),
    ].map((cell, order) => ({ cell, order }));
    return candidates
      .filter(({ cell }) => playableSet.has(hexKey(cell))
        && !occupied.has(hexKey(cell))
        && !blockedCells.has(hexKey(cell)))
      .sort((a, b) => hexDistance(a.cell, hq) - hexDistance(b.cell, hq)
        || angleDiff(pixelAngle({ q: a.cell.q - hq.q, r: a.cell.r - hq.r }), hqAngle)
          - angleDiff(pixelAngle({ q: b.cell.q - hq.q, r: b.cell.r - hq.r }), hqAngle)
        || a.order - b.order)
      .slice(0, startingUnits.length)
      .map(({ cell }) => cell);
  };
  const assignUnits = (cells: Position[]) => cells.map((cell, unitIndex) => {
    occupied.add(hexKey(cell));
    return { type: startingUnits[unitIndex], q: cell.q, r: cell.r };
  });

  for (let index = 0; index < count; index++) {
    if (placed[index]) continue;
    const hq = spawnPositions[index];
    occupied.add(hexKey(hq));
    const orbit = orbitIndices(index);
    // 对称局：整条轨道一次处理，H Q 取轨道代表点旋转，单位布局同取旋转，
    // 规避「最靠中心方向」出现角度平局时两侧站位不镜像的边角情况。
    if (symmetry && orbit.every(i => !placed[i])) {
      for (let j = 1; j < orbit.length; j++) occupied.add(hexKey(spawnPositions[orbit[j]]));
      const cells = unitCellsFor(hq);
      for (let j = 0; j < orbit.length; j++) {
        const slotIndex = orbit[j];
        const slotHq = spawnPositions[slotIndex];
        const boundId = bindings[slotIndex];
        const slotCells = j === 0 ? cells : cells.map(cell => rotateSteps(cell, j * symmetry.step60));
        slots[slotIndex] = {
          id: `slot_${String.fromCharCode(97 + slotIndex)}`,
          headquarters: { q: slotHq.q, r: slotHq.r },
          ...(boundId !== undefined ? { controlPointId: boundId } : {}),
          startingUnits: assignUnits(slotCells),
        };
        placed[slotIndex] = true;
      }
    } else {
      const boundId = bindings[index];
      slots[index] = {
        id: `slot_${String.fromCharCode(97 + index)}`,
        headquarters: { q: hq.q, r: hq.r },
        ...(boundId !== undefined ? { controlPointId: boundId } : {}),
        startingUnits: assignUnits(unitCellsFor(hq)),
      };
      placed[index] = true;
    }
  }
  return slots;
}

/** 兵种属性键（＝UNIT_BASE 的属性顺序）。 */
type UnitStatKey = 'hp' | 'attack' | 'defense' | 'moveRange' | 'attackRange' | 'cost' | 'healPower';

/**
 * 兵种数值：每一项（如 infantryHp / scoutCost）都从自己的参数流取值——
 * 留空＝围绕基准值按 unitStatVariation 抖动，标量＝精确值（不抽随机数），区间＝区间内均匀抽一个整数。
 * 因此固定「步兵血量」不会改变步兵攻击，也不会改变其他兵种。
 */
function buildUnitSpecs(
  variation: number,
  options: RandomMapOptions,
  streams: RandomStreams,
): Record<UnitType, UnitSpec> {
  const stat = (key: string, override: RandomParam | undefined, base: number, floor: number): number => {
    if (typeof override === 'number') return override;
    const rng = streams.param(key);
    if (override === undefined) {
      return Math.max(floor, Math.round(base * (1 + (rng() * 2 - 1) * variation)));
    }
    return drawIntInRange(override[0], override[1], rng);
  };
  const overrides: Record<UnitType, Partial<Record<UnitStatKey, RandomParam>>> = {
    infantry: {
      hp: options.infantryHp,
      attack: options.infantryAttack,
      defense: options.infantryDefense,
      moveRange: options.infantryMoveRange,
      attackRange: options.infantryAttackRange,
      cost: options.infantryCost,
    },
    scout: {
      hp: options.scoutHp,
      attack: options.scoutAttack,
      defense: options.scoutDefense,
      moveRange: options.scoutMoveRange,
      attackRange: options.scoutAttackRange,
      cost: options.scoutCost,
    },
    heavy: {
      hp: options.heavyHp,
      attack: options.heavyAttack,
      defense: options.heavyDefense,
      moveRange: options.heavyMoveRange,
      attackRange: options.heavyAttackRange,
      cost: options.heavyCost,
    },
    ranger: {
      hp: options.rangerHp,
      attack: options.rangerAttack,
      defense: options.rangerDefense,
      moveRange: options.rangerMoveRange,
      attackRange: options.rangerAttackRange,
      cost: options.rangerCost,
    },
    support: {
      hp: options.supportHp,
      attack: options.supportAttack,
      defense: options.supportDefense,
      moveRange: options.supportMoveRange,
      attackRange: options.supportAttackRange,
      cost: options.supportCost,
      healPower: options.supportHealPower,
    },
  };
  const result = {} as Record<UnitType, UnitSpec>;
  for (const [type, base] of Object.entries(UNIT_BASE) as [UnitType, UnitSpec][]) {
    const override = overrides[type];
    const spec: UnitSpec = {
      hp: stat(`${type}Hp`, override.hp, base.hp, 10),
      attack: stat(`${type}Attack`, override.attack, base.attack, 1),
      defense: stat(`${type}Defense`, override.defense, base.defense, 0),
      moveRange: stat(`${type}MoveRange`, override.moveRange, base.moveRange, 1),
      attackRange: stat(`${type}AttackRange`, override.attackRange, base.attackRange, 1),
      cost: stat(`${type}Cost`, override.cost, base.cost, 5),
      canCapture: base.canCapture,
    };
    if (base.healPower !== undefined) {
      spec.healPower = stat('supportHealPower', override.healPower, base.healPower, 5);
      // 治疗射程留空＝不写该字段（引擎回退攻击射程）；显式给出时才写入。
      if (options.supportHealRange !== undefined) {
        spec.healRange = resolveFixedIntParam(options.supportHealRange, base.attackRange, streams.param('supportHealRange'));
      }
    }
    result[type] = spec;
  }
  return result;
}
