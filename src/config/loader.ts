// src/config/loader.ts
import { readFileSync, readdirSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ControlPointKind, GameMode, MapCell, PlayerId, Position, TerrainType, UnitType } from '../types.js';
import { isAnnihilationElim, isGameMode, isSimultaneousTurn } from '../types.js';
import { isValidHex } from '../engine/hex.js';
import { FOG_VISION_DEFAULTS } from '../engine/fog.js';
import { createMapCells, createRadiusPlayableCells } from './geometry.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..', '..');

export interface UnitSpec {
  hp: number;
  attack: number;
  defense: number;
  moveRange: number;
  attackRange: number;
  cost: number;
  canCapture: boolean;
  healPower?: number;
  /** 治疗射程；未配置时兼容回退到 attackRange。 */
  healRange?: number;
  /** 同时模式兵种改造：攻击覆盖形状（single 单格 / line 定向直线 / arc 定向相邻三格扇形）。 */
  attackShape?: ActionShapeSpec;
  /** 同时模式兵种改造：治疗覆盖形状，语义同 attackShape。 */
  healShape?: ActionShapeSpec;
  /** 同时模式兵种改造：计划时目标格有敌人则锁定该单位，结算时未逃出射程必命中。 */
  attackLock?: boolean;
}

export interface ActionShapeSpec {
  type: 'single' | 'line' | 'arc';
  /** line 形状的连续格数（默认 2）；single/arc 固定 1/3 格，忽略该字段。 */
  length?: number;
}

export interface HeadquartersSpec {
  hp: number;
  defense: number;
}

export interface TerrainCellConfig {
  q: number;
  r: number;
  terrain: TerrainType;
}

export interface ControlPointConfig {
  id: string;
  name: string;
  kind?: ControlPointKind;
  q: number;
  r: number;
}

export interface ControlPointTypeSpec {
  income: number;
  deployDiscount: number;
  repairAmount: number;
  /** false = 该类型据点不可作为部署起点；缺省允许。 */
  canDeploy?: boolean;
}

export interface ComebackSupplySpec {
  startRound: number;
  scoreGapPercent: number;
  amountPerRound: number;
}

/** 先手贴目：顺序局里除先手外每个座位在第一次行动前拿到的一笔固定补给。 */
export interface KomiSpec {
  /**
   * 贴目补给数（金币口径）：非先手座位第一次行动前直接获得这么多补给，**代替**该回合的收入结算。
   * 0 = 不贴目（所有人第一次收入都在各自第 2 回合，开局完全对称）。
   */
  supplies: number;
}

export interface StartingUnitConfig {
  owner: PlayerId;
  type: UnitType;
  q: number;
  r: number;
}

export interface SpawnUnitConfig {
  type: UnitType;
  q: number;
  r: number;
}

export interface SpawnSlotConfig {
  id: string;
  headquarters: { q: number; r: number };
  controlPointId?: string;
  startingUnits: SpawnUnitConfig[];
}

export interface ArtilleryConfig {
  startRound: number;
  intervalRounds: number;
  damage: number;
  minimumSafeRadius: number;
}

export interface AnnihilationConfig {
  artillery: ArtilleryConfig;
}

/** 迷雾（fog 预设）地图配置；加载后 `vision` 总是收敛为五兵种齐全的半径表。 */
export interface FogMapConfig {
  vision: Record<UnitType, number>;
  /** null = 全程迷雾；否则自该轮起全图可见。 */
  revealFromRound: number | null;
}

export interface MapConfig {
  /** 默认模式：不写 supportedModes 的旧图永远只用这个模式，行为不变。 */
  mode: GameMode;
  /** 本图允许创建的预设模式；加载后至少包含 mode，顺序保留供前端展示。 */
  supportedModes: GameMode[];
  /** 各模式的数值覆盖；只在解析对应模式时套用，不影响默认配置。 */
  modeOverrides?: Partial<Record<GameMode, MapModeOverride>>;
  name: string;
  description: string;
  grid: 'hex';
  orientation: 'pointy';
  radius: number;
  playableCells: Position[];
  terrainCells: TerrainCellConfig[];
  controlPoints: ControlPointConfig[];
  headquarters: Record<'player_a' | 'player_b', { q: number; r: number }>;
  startingUnits: StartingUnitConfig[];
  spawnSlots: SpawnSlotConfig[];
  layouts: Record<string, string[]>;
  supportedPlayerCounts: number[];
  units: Record<UnitType, UnitSpec>;
  headquartersSpec: HeadquartersSpec;
  annihilation?: AnnihilationConfig;
  /** 仅 fog 模式存在；其他模式出现会被 loader 拒绝。 */
  fog?: FogMapConfig;
  /**
   * false = 该图不参与 RL 模型评估（竞技场只跑算法对算法）；缺省视为参与。
   * 仅评估链路读取（`rl/evaluation/round_robin.py`），引擎行为不受影响。
   */
  modelEval?: boolean;
  /** 不参与模型评估的原因，写进跑批日志，便于事后解释被跳过的批次。 */
  modelEvalNote?: string;
  balance: {
    startingSupplies: number;
    baseIncome: number;
    /** 已废弃（普通据点概念移除）：仅旧内嵌对局/回放配置仍带此字段，引擎按回退读取。 */
    controlPointIncome?: number;
    damageVarianceRange: number;
    minimumDamage: number;
    healVarianceRange: number;
    actionsPerTurn: number;
    /** 每单位每轮最多攻击次数；同时回合可用，缺省 1。 */
    attacksPerUnit?: number;
    /** null = 无回合上限，对局永不因回合数结束。 */
    maxTurns: number | null;
    /** false = 总部不可作为部署起点（只能从己方据点部署）；缺省/true 允许。 */
    deployFromHq?: boolean;
    adjudicationWeights: {
      enemyHqDamage: number;
      ownHqHp: number;
      controlPoint: number;
      armyValue: number;
      supplies: number;
      killValue?: number;
      controlPointFlowRatio?: number;
      effectiveActions?: number;
      actionPoints?: number;
    };
    controlPointTypes?: Record<ControlPointKind, ControlPointTypeSpec>;
    comebackSupply?: ComebackSupplySpec;
    /**
     * 先手贴目（仅顺序模式生效）：先手第 1 回合不结算收入，其余每个座位在第一次行动前
     * 直接获得 `supplies` 点补给（代替该回合收入）。**缺省字段 = 历史口径**：按一次开局收入
     * 结算（老地图 / 老存档仍按原样恢复），新建地图请显式写 `supplies`。
     */
    komi?: KomiSpec;
  };
}

/**
 * 单个模式的平衡覆盖。只覆盖数值与规则参数，不允许改地形、出生位、布局等结构；
 * `null` 的 komi / annihilation / fog 表示该模式移除对应规则块。
 */
export interface MapModeOverride {
  units?: Partial<Record<UnitType, Partial<UnitSpec>>>;
  headquartersSpec?: Partial<HeadquartersSpec>;
  balance?: Partial<Omit<MapConfig['balance'], 'adjudicationWeights' | 'controlPointTypes' | 'komi'>> & {
    adjudicationWeights?: Partial<MapConfig['balance']['adjudicationWeights']>;
    controlPointTypes?: Partial<Record<ControlPointKind, Partial<ControlPointTypeSpec>>>;
    komi?: KomiSpec | null;
  };
  annihilation?: { artillery?: Partial<ArtilleryConfig> } | null;
  fog?: { vision?: Partial<Record<UnitType, number>>; revealFromRound?: number | null } | null;
}

// 地图文件允许省略可用格和新旧出生格式；加载后统一收敛为上面的 MapConfig。
export type MapFileConfig = Omit<
  MapConfig,
  'mode' | 'supportedModes' | 'playableCells' | 'supportedPlayerCounts' | 'headquarters' | 'startingUnits' | 'spawnSlots' | 'layouts'
> & {
  mode?: GameMode;
  supportedModes?: GameMode[];
  playableCells?: Position[];
  supportedPlayerCounts?: number[];
  headquarters?: Record<'player_a' | 'player_b', { q: number; r: number }>;
  startingUnits?: StartingUnitConfig[];
  spawnSlots?: SpawnSlotConfig[];
  layouts?: Record<string, string[]>;
};

export interface MapPreview {
  mode: GameMode;
  radius: number;
  /** null = 无回合上限。 */
  maxTurns: number | null;
  actionsPerTurn: number;
  /** 每单位每轮最多攻击次数；缺省 1。 */
  attacksPerUnit: number;
  cells: MapCell[];
  terrainCells: TerrainCellConfig[];
  controlPoints: ControlPointConfig[];
  headquarters: Record<'player_a' | 'player_b', { q: number; r: number }>;
  spawnSlots: SpawnSlotConfig[];
  supportedPlayerCounts: number[];
  artillery?: ArtilleryConfig;
  /** 本图兵种数值：大厅预览悬停初始单位时展示，避免前端硬编码一套与地图脱节的数值。 */
  units: Record<UnitType, UnitSpec>;
  /** 本图据点数值（收入 / 部署折扣 / 维修 / 是否可部署），悬停据点时展示。 */
  controlPointTypes: Record<ControlPointKind, ControlPointTypeSpec>;
  /** 本图总部的血量与防御，悬停总部时展示。 */
  headquartersSpec: HeadquartersSpec;
  /** false = 本图总部不可作为部署起点。 */
  deployFromHq: boolean;
}

export interface MapListItem {
  id: string;
  name: string;
  description: string;
  /** 可选模式；单模式图就是 [preview.mode]。 */
  supportedModes: GameMode[];
  /** 默认模式预览，保持旧客户端兼容。 */
  preview: MapPreview;
  /** 多模式图附全部模式的预览，便于切换时显示各自数值；单模式图省略。 */
  previews?: Partial<Record<GameMode, MapPreview>>;
}

const CONTROL_POINT_KINDS = ['supply', 'forward_base', 'repair'] as const satisfies readonly ControlPointKind[];

const maps = new Map<string, MapConfig>();
/**
 * 每张图各声明模式「套用覆盖、完整校验并归一化之后」的配置（单模式图即仅默认模式一份）。
 * getMapConfigForMode / listMaps().previews 直接返回其副本：未显式覆盖的字段沿用地图文件里各模式
 * 共享的基线，不会静默继承默认模式调过的数值；fog.vision 补全、revealFromRound 落 null 等归一化
 * 结果也与加载期校验过的完全一致，运行时不必再合并一遍。与 maps 中的默认配置互不共享引用。
 */
const mapVariants = new Map<string, Map<GameMode, MapConfig>>();

function normalizeMapConfig(config: unknown): unknown {
  const c = asRecord(config, 'Map');
  const mode = c.mode ?? 'standard';
  const supportedModes = c.supportedModes ?? [mode];
  const playableCells = 'playableCells' in c
    ? c.playableCells
    : typeof c.radius === 'number' && Number.isInteger(c.radius) && c.radius > 0
      ? createRadiusPlayableCells(c.radius)
      : [];
  if (Array.isArray(c.spawnSlots)) {
    const slots = c.spawnSlots as SpawnSlotConfig[];
    const first = slots[0];
    const second = slots[1] ?? slots[0];
    return {
      ...c,
      mode,
      supportedModes,
      playableCells,
      headquarters: c.headquarters ?? {
        player_a: first?.headquarters,
        player_b: second?.headquarters,
      },
      startingUnits: c.startingUnits ?? [
        ...(first?.startingUnits ?? []).map(unit => ({ ...unit, owner: 'player_a' })),
        ...(second?.startingUnits ?? []).map(unit => ({ ...unit, owner: 'player_b' })),
      ],
      layouts: c.layouts ?? { 2: slots.slice(0, 2).map(slot => slot.id) },
      supportedPlayerCounts: c.supportedPlayerCounts,
    };
  }

  const headquarters = asRecord(c.headquarters, 'headquarters');
  const startingUnits = Array.isArray(c.startingUnits) ? c.startingUnits as StartingUnitConfig[] : [];
  const spawnSlots: SpawnSlotConfig[] = ['player_a', 'player_b'].map(player => ({
    id: `slot_${player.slice(-1)}`,
    headquarters: { ...(headquarters[player] as { q: number; r: number }) },
    startingUnits: startingUnits
      .filter(unit => unit.owner === player)
      .map(({ owner: _owner, ...unit }) => ({ ...unit })),
  }));
  return {
    ...c,
    mode,
    supportedModes,
    playableCells,
    spawnSlots,
    layouts: { 2: spawnSlots.map(slot => slot.id) },
    supportedPlayerCounts: [2],
  };
}

function asRecord(value: unknown, ctx: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${ctx} must be an object`);
  }
  return value as Record<string, unknown>;
}

function assertString(obj: Record<string, unknown>, key: string, ctx: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${ctx}.${key} must be a non-empty string`);
  }
  return value;
}

function assertNumber(obj: Record<string, unknown>, key: string, ctx: string, min = 0): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    throw new Error(`${ctx}.${key} must be a number >= ${min}`);
  }
  return value;
}

function assertPosition(obj: Record<string, unknown>, ctx: string, radius: number): { q: number; r: number } {
  const q = assertNumber(obj, 'q', ctx, -Infinity);
  const r = assertNumber(obj, 'r', ctx, -Infinity);
  if (!Number.isInteger(q) || !Number.isInteger(r)) throw new Error(`${ctx} q/r must be integers`);
  if (!isValidHex({ q, r }, radius)) throw new Error(`${ctx} (${q},${r}) is outside radius ${radius}`);
  return { q, r };
}

const UNIT_TYPES = ['infantry', 'scout', 'heavy', 'ranger', 'support'] as const satisfies readonly UnitType[];
const UNIT_OVERRIDE_KEYS = new Set([
  'hp', 'attack', 'defense', 'moveRange', 'attackRange', 'cost', 'canCapture',
  'healPower', 'healRange', 'attackShape', 'healShape', 'attackLock',
]);
const BALANCE_OVERRIDE_KEYS = new Set([
  'startingSupplies', 'baseIncome', 'controlPointIncome', 'damageVarianceRange', 'minimumDamage',
  'healVarianceRange', 'actionsPerTurn', 'attacksPerUnit', 'maxTurns', 'deployFromHq',
  'adjudicationWeights', 'controlPointTypes', 'comebackSupply', 'komi',
]);
const WEIGHT_OVERRIDE_KEYS = new Set([
  'enemyHqDamage', 'ownHqHp', 'controlPoint', 'armyValue', 'supplies', 'killValue',
  'controlPointFlowRatio', 'effectiveActions', 'actionPoints',
]);

function assertKeys(obj: Record<string, unknown>, allowed: Set<string>, ctx: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`${ctx}.${key} is not an allowed override field`);
  }
}

/** 覆盖表的结构校验；数值合法性在套用覆盖后走与单模式图相同的完整校验。 */
function validateModeMatrix(id: string, c: Record<string, unknown>): void {
  const mode = c.mode as GameMode;
  if (!Array.isArray(c.supportedModes) || c.supportedModes.length === 0) {
    throw new Error(`Map "${id}".supportedModes must be a non-empty array`);
  }
  const supportedModes: GameMode[] = [];
  for (const value of c.supportedModes) {
    if (!isGameMode(value)) throw new Error(`Map "${id}".supportedModes contains an invalid mode`);
    if (supportedModes.includes(value)) throw new Error(`Map "${id}".supportedModes contains duplicate ${value}`);
    supportedModes.push(value);
  }
  if (!supportedModes.includes(mode)) {
    throw new Error(`Map "${id}".supportedModes must contain the default mode ${mode}`);
  }
  c.supportedModes = supportedModes;
  if (c.modeOverrides === undefined) return;
  const overrides = asRecord(c.modeOverrides, `Map "${id}".modeOverrides`);
  for (const [overrideMode, raw] of Object.entries(overrides)) {
    const ctx = `Map "${id}".modeOverrides.${overrideMode}`;
    if (!isGameMode(overrideMode) || !supportedModes.includes(overrideMode)) {
      throw new Error(`${ctx} must name a mode in supportedModes`);
    }
    const override = asRecord(raw, ctx);
    assertKeys(override, new Set(['units', 'headquartersSpec', 'balance', 'annihilation', 'fog']), ctx);
    if ('units' in override) {
      const units = asRecord(override.units, `${ctx}.units`);
      for (const [type, spec] of Object.entries(units)) {
        if (!(UNIT_TYPES as readonly string[]).includes(type)) throw new Error(`${ctx}.units.${type} is not a unit type`);
        assertKeys(asRecord(spec, `${ctx}.units.${type}`), UNIT_OVERRIDE_KEYS, `${ctx}.units.${type}`);
      }
    }
    if ('headquartersSpec' in override) {
      assertKeys(asRecord(override.headquartersSpec, `${ctx}.headquartersSpec`), new Set(['hp', 'defense']), `${ctx}.headquartersSpec`);
    }
    if ('balance' in override) {
      const balance = asRecord(override.balance, `${ctx}.balance`);
      assertKeys(balance, BALANCE_OVERRIDE_KEYS, `${ctx}.balance`);
      if ('adjudicationWeights' in balance) {
        assertKeys(asRecord(balance.adjudicationWeights, `${ctx}.balance.adjudicationWeights`), WEIGHT_OVERRIDE_KEYS, `${ctx}.balance.adjudicationWeights`);
      }
      if ('controlPointTypes' in balance) {
        const types = asRecord(balance.controlPointTypes, `${ctx}.balance.controlPointTypes`);
        for (const [kind, spec] of Object.entries(types)) {
          if (!(CONTROL_POINT_KINDS as readonly string[]).includes(kind)) throw new Error(`${ctx}.balance.controlPointTypes.${kind} is not a control point kind`);
          assertKeys(asRecord(spec, `${ctx}.balance.controlPointTypes.${kind}`), new Set(['income', 'deployDiscount', 'repairAmount', 'canDeploy']), `${ctx}.balance.controlPointTypes.${kind}`);
        }
      }
    }
    if ('annihilation' in override && override.annihilation !== null) {
      const annihilation = asRecord(override.annihilation, `${ctx}.annihilation`);
      assertKeys(annihilation, new Set(['artillery']), `${ctx}.annihilation`);
      if ('artillery' in annihilation) {
        assertKeys(asRecord(annihilation.artillery, `${ctx}.annihilation.artillery`), new Set(['startRound', 'intervalRounds', 'damage', 'minimumSafeRadius']), `${ctx}.annihilation.artillery`);
      }
    }
    if ('fog' in override && override.fog !== null) {
      const fog = asRecord(override.fog, `${ctx}.fog`);
      assertKeys(fog, new Set(['vision', 'revealFromRound']), `${ctx}.fog`);
      if ('vision' in fog) {
        const vision = asRecord(fog.vision, `${ctx}.fog.vision`);
        for (const type of Object.keys(vision)) {
          if (!(UNIT_TYPES as readonly string[]).includes(type)) throw new Error(`${ctx}.fog.vision.${type} is not a unit type`);
        }
      }
    }
  }
}

/** 套用单个模式的覆盖；返回独立副本，不改地图表里的默认配置。 */
export function resolveMapConfig(base: MapConfig, mode: GameMode): MapConfig {
  const resolved = structuredClone(base) as MapConfig;
  const override = base.modeOverrides?.[mode];
  delete resolved.modeOverrides;
  resolved.mode = mode;
  const normalizeResolvedFog = (): void => {
    if (!resolved.fog) return;
    resolved.fog = {
      vision: { ...FOG_VISION_DEFAULTS, ...resolved.fog.vision },
      revealFromRound: resolved.fog.revealFromRound ?? null,
    };
  };
  if (!override) {
    normalizeResolvedFog();
    return resolved;
  }
  if (override.units) {
    for (const [type, spec] of Object.entries(override.units)) {
      resolved.units[type as UnitType] = { ...resolved.units[type as UnitType], ...spec };
    }
  }
  if (override.headquartersSpec) {
    resolved.headquartersSpec = { ...resolved.headquartersSpec, ...override.headquartersSpec };
  }
  if (override.balance) {
    const { adjudicationWeights, controlPointTypes, komi, ...scalar } = override.balance;
    Object.assign(resolved.balance, scalar);
    if (adjudicationWeights) {
      resolved.balance.adjudicationWeights = { ...resolved.balance.adjudicationWeights, ...adjudicationWeights };
    }
    if (controlPointTypes) {
      // 基线缺少 controlPointTypes 时不要在这里解引用；留给后面的完整校验报
      // 「controlPointTypes is required」，而不是抛 TypeError。
      if (resolved.balance.controlPointTypes) {
        for (const [kind, spec] of Object.entries(controlPointTypes)) {
          const key = kind as ControlPointKind;
          resolved.balance.controlPointTypes![key] = { ...resolved.balance.controlPointTypes![key], ...spec };
        }
      }
    }
    if (komi === null) delete resolved.balance.komi;
    else if (komi) resolved.balance.komi = { ...komi };
  }
  if (override.annihilation === null) delete resolved.annihilation;
  else if (override.annihilation) {
    resolved.annihilation = {
      artillery: { ...resolved.annihilation?.artillery, ...override.annihilation.artillery } as ArtilleryConfig,
    };
  }
  if (override.fog === null) delete resolved.fog;
  else if (override.fog) {
    resolved.fog = {
      vision: { ...FOG_VISION_DEFAULTS, ...resolved.fog?.vision, ...override.fog.vision },
      revealFromRound: 'revealFromRound' in override.fog
        ? (override.fog.revealFromRound ?? null)
        : (resolved.fog?.revealFromRound ?? null),
    };
  }
  normalizeResolvedFog();
  return resolved;
}

function validateMap(
  id: string,
  config: unknown,
  checkVariants = true,
  options: { registerVariants?: boolean; applyDefault?: boolean } = {},
): asserts config is MapConfig {
  const c = asRecord(config, `Map "${id}"`);
  const registerVariants = options.registerVariants !== false;
  const applyDefault = options.applyDefault !== false;
  if (c.mode !== 'standard' && c.mode !== 'annihilation' && c.mode !== 'simultaneous'
    && c.mode !== 'royale' && c.mode !== 'fog') {
    throw new Error(`Map "${id}".mode must be standard, annihilation, simultaneous, royale, or fog`);
  }
  // 多模式图：默认配置与每个变体都走下方同一套完整校验。这样「同时图开歼灭」必须
  // 自带炮火与出生据点绑定，「歼灭图开同时」也必须显式用 annihilation:null 移除炮火，
  // 不会出现只在某个模式下才暴露的非法配置。
  if (checkVariants) {
    validateModeMatrix(id, c);
    const overrides = c.modeOverrides as Partial<Record<GameMode, MapModeOverride>> | undefined;
    // 每个变体都从原始 c 出发合并并独立完整校验；resolveMapConfig 每次返回深拷贝，
    // 校验时的就地归一化不会在变体之间或与 c 互相串改。
    const variants = new Map<GameMode, MapConfig>();
    for (const variantMode of c.supportedModes as GameMode[]) {
      const variant = resolveMapConfig(c as unknown as MapConfig, variantMode);
      validateMap(id, variant, false);
      variants.set(variantMode, variant);
    }
    // 加载器对外的默认配置就是「默认模式覆盖已套用」的版本；保留原始覆盖表供其他模式解析。
    const defaultVariant = variants.get(c.mode as GameMode)!;
    if (applyDefault) {
      for (const key of Object.keys(c)) delete c[key];
      Object.assign(c, structuredClone(defaultVariant));
      if (overrides !== undefined) c.modeOverrides = overrides;
    } else if (!overrides?.[c.mode as GameMode]) {
      // 没有默认模式覆盖时，默认变体就是套用共享归一化（fog 默认值、supportedPlayerCounts）
      // 后的配置；保留覆盖表，供调用方继续用 resolveMapConfig 解析其他模式。
      for (const key of Object.keys(c)) delete c[key];
      Object.assign(c, structuredClone(defaultVariant));
      if (overrides !== undefined) c.modeOverrides = overrides;
    } else {
      // 默认模式有自己的覆盖：不能把它套进基线，否则其他模式会继承默认覆盖。
      // 只同步跨模式共享且不受覆盖影响的归一化结果。
      c.supportedPlayerCounts = [...defaultVariant.supportedPlayerCounts];
      if (c.mode === 'fog' && !('fog' in (overrides?.[c.mode as GameMode] ?? {}))) {
        c.fog = structuredClone(defaultVariant.fog);
      }
    }
    if (registerVariants) mapVariants.set(id, variants);
    return;
  }
  const name = assertString(c, 'name', `Map "${id}"`);
  const description = assertString(c, 'description', `Map "${id}"`);
  if (c.grid !== 'hex') throw new Error(`Map "${id}" grid must be "hex"`);
  if (c.orientation !== 'pointy') throw new Error(`Map "${id}" orientation must be "pointy"`);
  const radius = assertNumber(c, 'radius', `Map "${id}"`, 1);
  if (!Number.isInteger(radius)) throw new Error(`Map "${id}" radius must be an integer`);

  if (!Array.isArray(c.playableCells) || c.playableCells.length === 0) {
    throw new Error(`Map "${id}".playableCells must be a non-empty array`);
  }
  const playableKeys = new Set<string>();
  for (let i = 0; i < c.playableCells.length; i++) {
    const cell = asRecord(c.playableCells[i], `playableCells[${i}]`);
    const pos = assertPosition(cell, `playableCells[${i}]`, radius);
    const key = `${pos.q},${pos.r}`;
    if (playableKeys.has(key)) throw new Error(`playableCells[${i}] duplicates ${key}`);
    playableKeys.add(key);
  }
  function assertPlayablePosition(obj: Record<string, unknown>, ctx: string): { q: number; r: number } {
    const pos = assertPosition(obj, ctx, radius);
    if (!playableKeys.has(`${pos.q},${pos.r}`)) {
      throw new Error(`${ctx} (${pos.q},${pos.r}) is outside playableCells`);
    }
    return pos;
  }

  const units = asRecord(c.units, `Map "${id}".units`) as Record<UnitType, UnitSpec>;
  for (const type of ['infantry', 'scout', 'heavy', 'ranger', 'support'] as UnitType[]) {
    const spec = asRecord(units[type], `units.${type}`);
    for (const key of ['hp', 'attack', 'defense', 'moveRange', 'attackRange', 'cost']) {
      assertNumber(spec, key, `units.${type}`, 0);
    }
    if (typeof spec.canCapture !== 'boolean') throw new Error(`units.${type}.canCapture must be boolean`);
    if ('healPower' in spec) assertNumber(spec, 'healPower', `units.${type}`, 0);
    if ('healRange' in spec) assertNumber(spec, 'healRange', `units.${type}`, 0);
    if ('attackLock' in spec && typeof spec.attackLock !== 'boolean') {
      throw new Error(`units.${type}.attackLock must be boolean`);
    }
    const validateShape = (key: 'attackShape' | 'healShape'): void => {
      if (!(key in spec)) return;
      const shape = asRecord(spec[key], `units.${type}.${key}`);
      if (shape.type !== 'single' && shape.type !== 'line' && shape.type !== 'arc') {
        throw new Error(`units.${type}.${key}.type must be single, line, or arc`);
      }
      if ('length' in shape) {
        const length = assertNumber(shape, 'length', `units.${type}.${key}`, 1);
        if (!Number.isInteger(length) || length > 6) {
          throw new Error(`units.${type}.${key}.length must be an integer from 1 to 6`);
        }
        if (shape.type === 'line') {
          const range = key === 'healShape'
            ? ((spec.healRange as number | undefined) ?? (spec.attackRange as number))
            : (spec.attackRange as number);
          const rangeName = key === 'healShape' && 'healRange' in spec ? 'healRange' : 'attackRange';
          if (length > range) {
            throw new Error(`units.${type}.${key}.length must not exceed ${rangeName}`);
          }
        }
      }
    };
    validateShape('attackShape');
    validateShape('healShape');
  }

  const hqSpec = asRecord(c.headquartersSpec, `Map "${id}".headquartersSpec`);
  assertNumber(hqSpec, 'hp', `Map "${id}".headquartersSpec`, 1);
  assertNumber(hqSpec, 'defense', `Map "${id}".headquartersSpec`, 0);

  const balance = asRecord(c.balance, `Map "${id}".balance`);
  for (const key of ['startingSupplies', 'baseIncome', 'damageVarianceRange', 'minimumDamage', 'healVarianceRange']) {
    assertNumber(balance, key, `Map "${id}".balance`, 0);
  }
  if (!('actionsPerTurn' in balance)) throw new Error(`Map "${id}".balance.actionsPerTurn is required`);
  assertNumber(balance, 'actionsPerTurn', `Map "${id}".balance`, 1);
  if (!('maxTurns' in balance)) throw new Error(`Map "${id}".balance.maxTurns is required`);
  // null = 无回合上限；0/NaN/Infinity/字符串仍按原规则拒绝。
  if (balance.maxTurns !== null) assertNumber(balance, 'maxTurns', `Map "${id}".balance`, 1);
  if ('attacksPerUnit' in balance) {
    assertNumber(balance, 'attacksPerUnit', `Map "${id}".balance`, 1);
  }
  if ('deployFromHq' in balance && typeof balance.deployFromHq !== 'boolean') {
    throw new Error(`Map "${id}".balance.deployFromHq must be boolean`);
  }
  if (!('adjudicationWeights' in balance)) {
    throw new Error(`Map "${id}".balance.adjudicationWeights is required`);
  }
  const weights = asRecord(balance.adjudicationWeights, `Map "${id}".balance.adjudicationWeights`);
  for (const key of ['enemyHqDamage', 'ownHqHp', 'controlPoint', 'armyValue', 'supplies']) {
    assertNumber(weights, key, `Map "${id}".balance.adjudicationWeights`, 0);
  }
  if ('actionPoints' in weights) {
    assertNumber(weights, 'actionPoints', `Map "${id}".balance.adjudicationWeights`, 0);
  }
  if ('effectiveActions' in weights) {
    assertNumber(weights, 'effectiveActions', `Map "${id}".balance.adjudicationWeights`, 0);
  }
  if ('killValue' in weights) {
    assertNumber(weights, 'killValue', `Map "${id}".balance.adjudicationWeights`, 0);
  }
  if ('controlPointFlowRatio' in weights) {
    assertNumber(weights, 'controlPointFlowRatio', `Map "${id}".balance.adjudicationWeights`, 0);
    if ((weights.controlPointFlowRatio as number) > 1) {
      throw new Error(`Map "${id}".balance.adjudicationWeights.controlPointFlowRatio must be a number between 0 and 1`);
    }
  }
  const controlPointTypes = 'controlPointTypes' in balance
    ? asRecord(balance.controlPointTypes, `Map "${id}".balance.controlPointTypes`)
    : null;
  if (!controlPointTypes) {
    throw new Error(`Map "${id}".balance.controlPointTypes is required`);
  }
  for (const kind of CONTROL_POINT_KINDS) {
    const spec = asRecord(controlPointTypes[kind], `Map "${id}".balance.controlPointTypes.${kind}`);
    assertNumber(spec, 'income', `Map "${id}".balance.controlPointTypes.${kind}`, 0);
    assertNumber(spec, 'deployDiscount', `Map "${id}".balance.controlPointTypes.${kind}`, 0);
    assertNumber(spec, 'repairAmount', `Map "${id}".balance.controlPointTypes.${kind}`, 0);
    if ('canDeploy' in spec && typeof spec.canDeploy !== 'boolean') {
      throw new Error(`Map "${id}".balance.controlPointTypes.${kind}.canDeploy must be boolean`);
    }
  }
  if ('comebackSupply' in balance) {
    const comeback = asRecord(balance.comebackSupply, `Map "${id}".balance.comebackSupply`);
    for (const key of ['startRound', 'scoreGapPercent', 'amountPerRound']) {
      const value = assertNumber(comeback, key, `Map "${id}".balance.comebackSupply`, 1);
      if (!Number.isInteger(value)) {
        throw new Error(`Map "${id}".balance.comebackSupply.${key} must be an integer`);
      }
    }
    if ((comeback.scoreGapPercent as number) > 100) {
      throw new Error(`Map "${id}".balance.comebackSupply.scoreGapPercent must be <= 100`);
    }
  }
  if ('komi' in balance) {
    // 贴目只存在于顺序回合（顺序 / 顺序×歼灭）；同时回合、乱斗与迷雾都没有「先手」这个位置。
    if (isSimultaneousTurn(c.mode)) {
      throw new Error(`Map "${id}".balance.komi is only valid in sequential modes (standard/annihilation)`);
    }
    const komi = asRecord(balance.komi, `Map "${id}".balance.komi`);
    const supplies = assertNumber(komi, 'supplies', `Map "${id}".balance.komi`, 0);
    if (!Number.isInteger(supplies)) {
      throw new Error(`Map "${id}".balance.komi.supplies must be an integer`);
    }
    if (supplies > 999) {
      throw new Error(`Map "${id}".balance.komi.supplies must be <= 999`);
    }
  }

  // ---------------------------------------------------------------- 迷雾配置
  if ('fog' in c && c.mode !== 'fog') {
    throw new Error(`Map "${id}".fog is only valid in fog mode`);
  }
  if (c.mode === 'fog') {
    // 迷雾没有炮火缩圈，annihilation 配置会被静默忽略，直接拒绝以免误配。
    if ('annihilation' in c) {
      throw new Error(`Map "${id}".annihilation is only valid in annihilation/royale modes`);
    }
    if (!('fog' in c)) throw new Error(`Map "${id}".fog is required in fog mode`);
    const fog = asRecord(c.fog, `Map "${id}".fog`);
    const rawVision = 'vision' in fog ? asRecord(fog.vision, `Map "${id}".fog.vision`) : {};
    const vision: Record<UnitType, number> = { ...FOG_VISION_DEFAULTS };
    for (const [type, value] of Object.entries(rawVision)) {
      if (!(type in FOG_VISION_DEFAULTS)) {
        throw new Error(`Map "${id}".fog.vision.${type} is not a unit type (scout/ranger/infantry/support/heavy)`);
      }
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 8) {
        throw new Error(`Map "${id}".fog.vision.${type} must be an integer from 0 to 8`);
      }
      vision[type as UnitType] = value;
    }
    const revealFromRound = fog.revealFromRound ?? null;
    if (revealFromRound !== null) {
      if (typeof revealFromRound !== 'number' || !Number.isInteger(revealFromRound) || revealFromRound < 1) {
        throw new Error(`Map "${id}".fog.revealFromRound must be null or an integer >= 1`);
      }
      const maxTurns = balance.maxTurns as number | null;
      if (maxTurns !== null && revealFromRound > maxTurns) {
        throw new Error(`Map "${id}".fog.revealFromRound must not exceed maxTurns (${maxTurns})`);
      }
    }
    c.fog = { vision, revealFromRound };
  }

  // 竞技场模型评估开关：只影响 rl/evaluation/round_robin.py 的组批，不参与引擎判定。
  if ('modelEval' in c && typeof c.modelEval !== 'boolean') {
    throw new Error(`Map "${id}".modelEval must be boolean`);
  }
  if ('modelEvalNote' in c && typeof c.modelEvalNote !== 'string') {
    throw new Error(`Map "${id}".modelEvalNote must be a string`);
  }

  if (isAnnihilationElim(c.mode)) {
    const annihilation = asRecord(c.annihilation, `Map "${id}".annihilation`);
    const artillery = asRecord(annihilation.artillery, `Map "${id}".annihilation.artillery`);
    for (const key of ['startRound', 'intervalRounds', 'damage']) {
      const value = assertNumber(artillery, key, `Map "${id}".annihilation.artillery`, 1);
      if (!Number.isInteger(value)) throw new Error(`Map "${id}".annihilation.artillery.${key} must be an integer`);
    }
    // minimumSafeRadius 允许 0：最终安全区收缩到只剩中心点。
    const minimumSafeRadius = assertNumber(artillery, 'minimumSafeRadius', `Map "${id}".annihilation.artillery`, 0);
    if (!Number.isInteger(minimumSafeRadius)) {
      throw new Error(`Map "${id}".annihilation.artillery.minimumSafeRadius must be an integer`);
    }
    if (minimumSafeRadius >= radius) {
      throw new Error(`Map "${id}".annihilation.artillery.minimumSafeRadius must be smaller than radius`);
    }
  } else if ('annihilation' in c) {
    throw new Error(`Map "${id}".annihilation is only valid in annihilation or royale mode`);
  }

  const hq = asRecord(c.headquarters, `Map "${id}".headquarters`);
  for (const player of ['player_a', 'player_b'] as PlayerId[]) {
    assertPlayablePosition(asRecord(hq[player], `headquarters.${player}`), `headquarters.${player}`);
  }

  const occupied = new Set<string>();
  function claim(pos: { q: number; r: number }, ctx: string) {
    const key = `${pos.q},${pos.r}`;
    if (occupied.has(key)) throw new Error(`${ctx} overlaps another fixed map object at ${key}`);
    occupied.add(key);
  }
  claim(hq.player_a as { q: number; r: number }, 'headquarters.player_a');
  claim(hq.player_b as { q: number; r: number }, 'headquarters.player_b');

  if (!Array.isArray(c.terrainCells)) throw new Error(`Map "${id}".terrainCells must be an array`);
  for (let i = 0; i < c.terrainCells.length; i++) {
    const cell = asRecord(c.terrainCells[i], `terrainCells[${i}]`);
    assertPlayablePosition(cell, `terrainCells[${i}]`);
    if (cell.terrain !== 'water' && cell.terrain !== 'blocker' && cell.terrain !== 'plain') {
      throw new Error(`terrainCells[${i}].terrain must be plain, water, or blocker`);
    }
  }

  if (!Array.isArray(c.controlPoints)) {
    throw new Error(`Map "${id}".controlPoints must be an array`);
  }
  const controlPoints = c.controlPoints as ControlPointConfig[];
  // pointId 是运行、恢复与回放共用的索引；重复 ID 会让收入/持有在重启前后不一致。
  const controlPointIds = new Set<string>();
  for (let i = 0; i < controlPoints.length; i++) {
    const cp = asRecord(controlPoints[i], `controlPoints[${i}]`);
    const controlPointId = assertString(cp, 'id', `controlPoints[${i}]`);
    if (controlPointIds.has(controlPointId)) {
      throw new Error(`controlPoints[${i}].id must be unique`);
    }
    controlPointIds.add(controlPointId);
    assertString(cp, 'name', `controlPoints[${i}]`);
    // 普通据点已移除：地图文件的每个据点都必须声明类型。
    if (!('kind' in cp)) {
      throw new Error(`controlPoints[${i}].kind is required`);
    }
    if (!CONTROL_POINT_KINDS.includes(cp.kind as ControlPointKind)) {
      throw new Error(`controlPoints[${i}].kind must be supply, forward_base, or repair`);
    }
    const pos = assertPlayablePosition(cp, `controlPoints[${i}]`);
    claim(pos, `controlPoints[${i}]`);
  }

  if (!Array.isArray(c.startingUnits)) throw new Error(`Map "${id}".startingUnits must be an array`);
  for (let i = 0; i < c.startingUnits.length; i++) {
    const unit = asRecord(c.startingUnits[i], `startingUnits[${i}]`);
    if (unit.owner !== 'player_a' && unit.owner !== 'player_b') throw new Error(`startingUnits[${i}].owner invalid`);
    if (!['infantry', 'scout', 'heavy', 'ranger', 'support'].includes(String(unit.type))) {
      throw new Error(`startingUnits[${i}].type invalid`);
    }
    const pos = assertPlayablePosition(unit, `startingUnits[${i}]`);
    claim(pos, `startingUnits[${i}]`);
  }

  if (!Array.isArray(c.spawnSlots) || c.spawnSlots.length < 2 || c.spawnSlots.length > 8) {
    throw new Error(`Map "${id}".spawnSlots must contain 2-8 slots`);
  }
  const spawnIds = new Set<string>();
  const spawnControlPointIds = new Set<string>();
  for (let i = 0; i < c.spawnSlots.length; i++) {
    const slot = asRecord(c.spawnSlots[i], `spawnSlots[${i}]`);
    const slotId = assertString(slot, 'id', `spawnSlots[${i}]`);
    if (spawnIds.has(slotId)) throw new Error(`spawnSlots[${i}].id must be unique`);
    spawnIds.add(slotId);
    if (isAnnihilationElim(c.mode)) {
      // 歼灭规则下出生槽必须绑定唯一且真实存在的据点：没有据点就无法部署补充，掉兵即等于淘汰。
      // 随机图生成器已保证每出生位至少一个据点，这里不再对「零据点」静默放行。
      if (!Array.isArray(c.controlPoints) || c.controlPoints.length === 0) {
        throw new Error(`Map "${id}".controlPoints must contain at least one spawn control point in ${c.mode} mode`);
      }
      const controlPointId = assertString(slot, 'controlPointId', `spawnSlots[${i}]`);
      if (!(c.controlPoints as ControlPointConfig[]).some(point => point.id === controlPointId)) {
        throw new Error(`spawnSlots[${i}].controlPointId must reference a control point`);
      }
      if (spawnControlPointIds.has(controlPointId)) {
        throw new Error(`spawnSlots[${i}].controlPointId must be unique`);
      }
      spawnControlPointIds.add(controlPointId);
    }
    assertPlayablePosition(asRecord(slot.headquarters, `spawnSlots[${i}].headquarters`), `spawnSlots[${i}].headquarters`);
    if (!Array.isArray(slot.startingUnits)) throw new Error(`spawnSlots[${i}].startingUnits must be an array`);
    for (let j = 0; j < slot.startingUnits.length; j++) {
      const unit = asRecord(slot.startingUnits[j], `spawnSlots[${i}].startingUnits[${j}]`);
      if (!['infantry', 'scout', 'heavy', 'ranger', 'support'].includes(String(unit.type))) {
        throw new Error(`spawnSlots[${i}].startingUnits[${j}].type invalid`);
      }
      assertPlayablePosition(unit, `spawnSlots[${i}].startingUnits[${j}]`);
    }
  }
  const layouts = asRecord(c.layouts, `Map "${id}".layouts`);
  const supportedCounts: number[] = [];
  const impassable = new Set((c.terrainCells as TerrainCellConfig[])
    .filter(cell => cell.terrain === 'water' || cell.terrain === 'blocker')
    .map(cell => `${cell.q},${cell.r}`));
  const controlPointPositions = new Set((c.controlPoints as ControlPointConfig[])
    .map(point => `${point.q},${point.r}`));
  for (const [countText, value] of Object.entries(layouts)) {
    const count = Number(countText);
    if (!Number.isInteger(count) || count < 2 || count > 8 || !Array.isArray(value) || value.length !== count) {
      throw new Error(`Map "${id}".layouts.${countText} must contain exactly ${countText} slots`);
    }
    const unique = new Set(value);
    if (unique.size !== value.length || value.some(slotId => typeof slotId !== 'string' || !spawnIds.has(slotId))) {
      throw new Error(`Map "${id}".layouts.${countText} contains invalid slots`);
    }
    const layoutOccupied = new Set(controlPointPositions);
    for (const slotId of value as string[]) {
      const slotIndex = (c.spawnSlots as SpawnSlotConfig[]).findIndex(slot => slot.id === slotId);
      const slot = (c.spawnSlots as SpawnSlotConfig[])[slotIndex];
      const objects = [
        { ...slot.headquarters, ctx: `spawnSlots[${slotIndex}].headquarters` },
        ...slot.startingUnits.map((unit, unitIndex) => ({
          ...unit,
          ctx: `spawnSlots[${slotIndex}].startingUnits[${unitIndex}]`,
        })),
      ];
      for (const object of objects) {
        const key = `${object.q},${object.r}`;
        if (impassable.has(key)) throw new Error(`${object.ctx} is on impassable terrain at ${key}`);
        if (layoutOccupied.has(key)) throw new Error(`${object.ctx} overlaps another fixed map object at ${key}`);
        layoutOccupied.add(key);
      }
    }
    supportedCounts.push(count);
  }
  supportedCounts.sort((a, b) => a - b);
  c.supportedPlayerCounts = supportedCounts;

  void name;
  void description;
}

/** 随机地图等运行时生成的配置复用与静态地图相同的完整校验。 */
export function validateGeneratedMap(config: unknown, id = 'random'): MapConfig {
  const normalized = normalizeMapConfig(config);
  // 随机/脚本生成的配置不注册进地图表，也不覆盖同名已注册地图的变体缓存。
  // 返回值保留覆盖前的基线（及 modeOverrides），调用方用 resolveMapConfig 选择模式。
  validateMap(id, normalized, true, { registerVariants: false, applyDefault: false });
  return normalized as MapConfig;
}

export function loadMaps(mapsDir?: string): void {
  const dir = mapsDir ?? join(PROJECT_ROOT, 'maps');
  let files: string[];
  try {
    files = readdirSync(dir).filter(f => f.endsWith('.json'));
  } catch {
    throw new Error(`Cannot read maps directory at ${dir}`);
  }
  if (files.length === 0) throw new Error(`No map files found in ${dir}`);
  maps.clear();
  mapVariants.clear();
  for (const file of files) {
    const id = basename(file, '.json');
    const raw = readFileSync(join(dir, file), 'utf-8');
    const parsed = normalizeMapConfig(JSON.parse(raw) as unknown);
    validateMap(id, parsed);
    maps.set(id, parsed as MapConfig);
  }
}

export function getMapConfig(id: string): MapConfig {
  const config = maps.get(id);
  if (!config) throw new Error(`Map "${id}" not found. Available: ${[...maps.keys()].join(', ')}`);
  return config;
}

/**
 * 取指定模式的完整地图配置：即加载期「套用覆盖、完整校验并归一化」过的那份的副本。
 * 缺省仍返回地图原模式；未在 supportedModes 声明的组合一律拒绝。
 * 未写字段沿用地图文件里各模式共享的基线，而不是默认模式调过的数值。
 * 返回独立副本，调用方（建房 / 测试）可以安全持有。
 */
export function getMapConfigForMode(id: string, mode?: GameMode): MapConfig {
  const registered = getMapConfig(id);
  const selected = mode ?? registered.mode;
  const variant = mapVariants.get(id)?.get(selected);
  if (!variant) {
    throw new Error(`Map "${id}" does not support mode "${selected}"; supported: ${registered.supportedModes.join(', ')}`);
  }
  return structuredClone(variant);
}

/** 由完整地图配置构造前端预览数据；静态地图列表与随机地图预览共用。 */
export function previewForConfig(cfg: MapConfig): MapPreview {
  return {
    mode: cfg.mode,
    radius: cfg.radius,
    maxTurns: cfg.balance.maxTurns,
    actionsPerTurn: cfg.balance.actionsPerTurn,
    attacksPerUnit: cfg.balance.attacksPerUnit ?? 1,
    cells: createMapCells(cfg.playableCells, cfg.terrainCells),
    terrainCells: cfg.terrainCells.map(cell => ({ ...cell })),
    controlPoints: cfg.controlPoints.map(point => ({ ...point })),
    headquarters: {
      player_a: { ...cfg.headquarters.player_a },
      player_b: { ...cfg.headquarters.player_b },
    },
    spawnSlots: cfg.spawnSlots.map(slot => ({
      ...slot,
      headquarters: { ...slot.headquarters },
      startingUnits: slot.startingUnits.map(unit => ({ ...unit })),
    })),
    supportedPlayerCounts: [...cfg.supportedPlayerCounts],
    artillery: cfg.annihilation?.artillery ? { ...cfg.annihilation.artillery } : undefined,
    units: Object.fromEntries(
      Object.entries(cfg.units).map(([type, spec]) => [type, { ...spec }]),
    ) as Record<UnitType, UnitSpec>,
    controlPointTypes: Object.fromEntries(
      Object.entries(cfg.balance.controlPointTypes ?? {}).map(([kind, spec]) => [kind, { ...spec }]),
    ) as Record<ControlPointKind, ControlPointTypeSpec>,
    headquartersSpec: { ...cfg.headquartersSpec },
    deployFromHq: cfg.balance.deployFromHq !== false,
  };
}

export function listMaps(): MapListItem[] {
  return [...maps.entries()].map(([id, cfg]) => ({
    id,
    name: cfg.name,
    description: cfg.description,
    supportedModes: [...cfg.supportedModes],
    preview: previewForConfig(cfg),
    ...(cfg.supportedModes.length > 1 ? {
      previews: Object.fromEntries(cfg.supportedModes.map(mode => [mode, previewForConfig(getMapConfigForMode(id, mode))])) as Partial<Record<GameMode, MapPreview>>,
    } : {}),
  }));
}

/** 已加载的静态地图数量（/readyz 深检用，避免为了探针构造全部 preview）。 */
export function mapCount(): number {
  return maps.size;
}

export function getDefaultMapConfig(): MapConfig {
  return getMapConfig('default');
}

export function resetConfig(): void {
  maps.clear();
  mapVariants.clear();
}
