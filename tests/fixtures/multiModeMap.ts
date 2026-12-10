// 多模式地图测试夹具：同一套地形/出生位，五种预设各有独立数值。
// 不出现在 maps/，因此不会改变线上任何地图的默认模式。
export const MULTI_MODE_MAP_ID = 'multi-mode-test';

export function multiModeMap(): Record<string, unknown> {
  return {
    mode: 'standard',
    supportedModes: ['standard', 'simultaneous', 'annihilation', 'royale', 'fog'],
    name: '多模式测试图',
    description: '同一几何，五种规则与独立平衡数值',
    grid: 'hex',
    orientation: 'pointy',
    radius: 4,
    terrainCells: [],
    controlPoints: [
      { id: 'cp_a', name: '西出生点', kind: 'forward_base', q: -2, r: 0 },
      { id: 'cp_b', name: '东出生点', kind: 'forward_base', q: 2, r: 0 },
      { id: 'cp_c', name: '中央补给', kind: 'supply', q: 0, r: 0 },
    ],
    spawnSlots: [
      {
        id: 'west', headquarters: { q: -4, r: 0 }, controlPointId: 'cp_a',
        startingUnits: [{ type: 'infantry', q: -3, r: 0 }],
      },
      {
        id: 'east', headquarters: { q: 4, r: 0 }, controlPointId: 'cp_b',
        startingUnits: [{ type: 'infantry', q: 3, r: 0 }],
      },
    ],
    layouts: { 2: ['west', 'east'] },
    units: {
      infantry: { hp: 100, attack: 40, defense: 8, moveRange: 3, attackRange: 2, cost: 45, canCapture: true },
      scout: { hp: 65, attack: 16, defense: 4, moveRange: 5, attackRange: 1, cost: 38, canCapture: true },
      heavy: { hp: 150, attack: 38, defense: 13, moveRange: 2, attackRange: 1, cost: 92, canCapture: false },
      ranger: { hp: 72, attack: 44, defense: 3, moveRange: 2, attackRange: 3, cost: 78, canCapture: false },
      support: { hp: 82, attack: 10, defense: 5, moveRange: 3, attackRange: 1, cost: 60, canCapture: false, healPower: 22 },
    },
    headquartersSpec: { hp: 180, defense: 6 },
    balance: {
      startingSupplies: 100,
      baseIncome: 10,
      damageVarianceRange: 3,
      minimumDamage: 1,
      healVarianceRange: 6,
      actionsPerTurn: 4,
      maxTurns: 12,
      komi: { supplies: 12 },
      adjudicationWeights: {
        enemyHqDamage: 4, ownHqHp: 2, controlPoint: 60, armyValue: 2, supplies: 1, killValue: 0.5,
      },
      controlPointTypes: {
        supply: { income: 12, deployDiscount: 0, repairAmount: 0 },
        forward_base: { income: 8, deployDiscount: 8, repairAmount: 0 },
        repair: { income: 8, deployDiscount: 0, repairAmount: 10 },
      },
    },
    modeOverrides: {
      simultaneous: {
        units: {
          infantry: { hp: 95, attack: 30, attackShape: { type: 'line', length: 2 } },
          support: { healShape: { type: 'arc' } },
        },
        balance: {
          actionsPerTurn: 5,
          maxTurns: 14,
          komi: null,
          adjudicationWeights: { armyValue: 3 },
          controlPointTypes: { supply: { income: 15 } },
        },
      },
      annihilation: {
        units: { infantry: { attack: 35 } },
        headquartersSpec: { hp: 1 },
        balance: {
          actionsPerTurn: 6,
          adjudicationWeights: { enemyHqDamage: 0, ownHqHp: 0, controlPoint: 0, armyValue: 4 },
        },
        annihilation: { artillery: { startRound: 4, intervalRounds: 2, damage: 20, minimumSafeRadius: 0 } },
      },
      royale: {
        units: { infantry: { hp: 90, attack: 20, attackShape: { type: 'arc' } } },
        balance: {
          actionsPerTurn: 8,
          maxTurns: null,
          komi: null,
          adjudicationWeights: { enemyHqDamage: 0, ownHqHp: 0, controlPoint: 0, armyValue: 5, killValue: 1.5 },
        },
        annihilation: { artillery: { startRound: 3, intervalRounds: 1, damage: 25, minimumSafeRadius: 1 } },
      },
      fog: {
        units: { infantry: { attack: 25 } },
        balance: { actionsPerTurn: 7, maxTurns: 10, komi: null },
        fog: { vision: { scout: 5, infantry: 3 }, revealFromRound: null },
      },
    },
  };
}
