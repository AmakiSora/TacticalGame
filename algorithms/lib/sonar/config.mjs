// algorithms/lib/sonar/config.mjs
//
// 规则参数读取：把玩家视角里的 `game.config`（地图定义 + 模式覆盖，已由服务端套用）
// 整理成算法内部使用的紧凑结构。所有数值都从 config 读，不写死任何地图的兵种 / 经济 /
// 裁决权重——新地图、模式变体、甚至运行时改过参数的对局都自动适配。

/** 兵种的固定全局序（只用于稳定的遍历顺序，与坐标无关）。 */
export const TYPE_ORDER = Object.freeze(['infantry', 'scout', 'heavy', 'ranger', 'support']);

/** 与 src/engine/fog.ts FOG_VISION_DEFAULTS 同口径；地图可在 fog.vision 覆盖。 */
const VISION_FALLBACK = { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 };

const num = (value, fallback) => (Number.isFinite(value) ? value : fallback);

export function readConfig(game) {
  const config = game?.config ?? {};
  const units = config.units ?? {};
  const balance = config.balance ?? {};
  const weights = balance.adjudicationWeights ?? {};
  const cpTypes = balance.controlPointTypes ?? {};
  const types = TYPE_ORDER.filter(type => units[type] && Number.isFinite(units[type].cost));

  const specs = {};
  for (const type of types) {
    const spec = units[type];
    specs[type] = {
      type,
      hp: num(spec.hp, 1),
      attack: num(spec.attack, 0),
      defense: num(spec.defense, 0),
      moveRange: num(spec.moveRange, 0),
      attackRange: num(spec.attackRange, 0),
      cost: num(spec.cost, 0),
      canCapture: spec.canCapture === true,
      healPower: num(spec.healPower, 0),
      healRange: num(spec.healRange, num(spec.attackRange, 0)),
      attackShape: spec.attackShape ?? null,
      healShape: spec.healShape ?? null,
      attackLock: spec.attackLock === true,
      // 视野半径：地图覆盖 → 默认值，clamp 0..8（与 visionRadius 同口径）。
      vision: Math.max(0, Math.min(8, Math.trunc(num(config.fog?.vision?.[type], VISION_FALLBACK[type] ?? 0)))),
    };
  }

  const cpSpecs = {};
  for (const [kind, spec] of Object.entries(cpTypes)) {
    cpSpecs[kind] = {
      kind,
      income: num(spec?.income, 0),
      deployDiscount: num(spec?.deployDiscount, 0),
      repairAmount: num(spec?.repairAmount, 0),
      canDeploy: spec?.canDeploy !== false,
    };
  }

  return {
    mode: config.mode,
    specs,
    types,
    typeIndex: Object.fromEntries(types.map((type, index) => [type, index])),
    hqSpec: {
      hp: num(config.headquartersSpec?.hp, 0),
      defense: num(config.headquartersSpec?.defense, 0),
    },
    balance: {
      startingSupplies: num(balance.startingSupplies, 0),
      baseIncome: num(balance.baseIncome, 0),
      damageVariance: num(balance.damageVarianceRange, 0),
      minimumDamage: num(balance.minimumDamage, 1),
      healVariance: num(balance.healVarianceRange, 0),
      actionsPerTurn: num(balance.actionsPerTurn, 5),
      attacksPerUnit: num(balance.attacksPerUnit, 1),
      maxTurns: balance.maxTurns === null ? null : num(balance.maxTurns, null),
      deployFromHq: balance.deployFromHq !== false,
      legacyCpIncome: num(balance.controlPointIncome, 0),
      weights: {
        enemyHqDamage: num(weights.enemyHqDamage, 0),
        ownHqHp: num(weights.ownHqHp, 0),
        controlPoint: num(weights.controlPoint, 0),
        armyValue: num(weights.armyValue, 0),
        supplies: num(weights.supplies, 0),
        killValue: num(weights.killValue, 0),
        controlPointFlowRatio: num(weights.controlPointFlowRatio, 0.7),
      },
      cpTypes: cpSpecs,
      comebackSupply: balance.comebackSupply
        ? {
          startRound: num(balance.comebackSupply.startRound, 0),
          scoreGapPercent: num(balance.comebackSupply.scoreGapPercent, 0),
          amountPerRound: num(balance.comebackSupply.amountPerRound, 0),
        }
        : null,
    },
    fog: {
      revealFromRound: config.fog?.revealFromRound ?? null,
      enabled: config.mode === 'fog',
    },
  };
}

/** 据点的类型效果（无类型的据点回落到旧版 balance.controlPointIncome）。 */
export function cpEffect(cfg, kind) {
  const spec = cfg.balance.cpTypes[kind];
  if (spec) return spec;
  return { kind, income: cfg.balance.legacyCpIncome, deployDiscount: 0, repairAmount: 0, canDeploy: true };
}
