// tests/config/fog-map.test.ts
// 迷雾地图 schema 校验（契约 §5）与首批地图的开局冒烟。
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getMapConfig, getMapConfigForMode, loadMaps, resetConfig, type MapConfig,
} from '../../src/config/loader.js';
import {
  generateRandomMapConfig, randomMapIdForMode, sanitizeRandomOptions,
} from '../../src/config/randomMap.js';
import { createLobby, addLobbyPlayer } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { EventBus } from '../../src/events/bus.js';
import { FOG_VISION_DEFAULTS, hexLineBetween, isFogRevealed, unitsForViewer, visibleCellsFor } from '../../src/engine/fog.js';
import type { GameState, PlayerId } from '../../src/types.js';

function unitSpecs() {
  return {
    infantry: { hp: 100, attack: 30, defense: 8, moveRange: 3, attackRange: 1, cost: 45, canCapture: true },
    scout: { hp: 65, attack: 16, defense: 4, moveRange: 5, attackRange: 1, cost: 38, canCapture: true },
    heavy: { hp: 150, attack: 38, defense: 13, moveRange: 2, attackRange: 1, cost: 92, canCapture: false },
    ranger: { hp: 72, attack: 44, defense: 3, moveRange: 2, attackRange: 3, cost: 78, canCapture: false },
    support: { hp: 82, attack: 10, defense: 5, moveRange: 3, attackRange: 1, cost: 60, canCapture: false, healPower: 22 },
  };
}

function fogMap(overrides: Record<string, unknown> = {}): Record<string, any> {
  return {
    name: 'Fog Test',
    description: 'Fog test map',
    mode: 'fog',
    grid: 'hex',
    orientation: 'pointy',
    radius: 4,
    terrainCells: [],
    controlPoints: [],
    spawnSlots: [
      { id: 's1', headquarters: { q: -4, r: 0 }, startingUnits: [{ type: 'scout', q: -3, r: 0 }] },
      { id: 's2', headquarters: { q: 4, r: 0 }, startingUnits: [{ type: 'scout', q: 3, r: 0 }] },
    ],
    layouts: { 2: ['s1', 's2'] },
    units: unitSpecs(),
    headquartersSpec: { hp: 180, defense: 6 },
    fog: { vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: null },
    modelEval: false,
    balance: {
      startingSupplies: 120,
      baseIncome: 8,
      damageVarianceRange: 3,
      minimumDamage: 1,
      healVarianceRange: 6,
      actionsPerTurn: 6,
      attacksPerUnit: 1,
      maxTurns: 20,
      adjudicationWeights: {
        enemyHqDamage: 4, ownHqHp: 2, controlPoint: 120, armyValue: 2, supplies: 1,
      },
      controlPointTypes: {
        supply: { income: 12, deployDiscount: 0, repairAmount: 0 },
        forward_base: { income: 8, deployDiscount: 8, repairAmount: 0 },
        repair: { income: 8, deployDiscount: 0, repairAmount: 10 },
      },
    },
    ...overrides,
  };
}

function loadOne(map: Record<string, unknown>): MapConfig {
  const dir = mkdtempSync(join(tmpdir(), 'tactical-fog-map-'));
  writeFileSync(join(dir, 'default.json'), JSON.stringify(map));
  try {
    loadMaps(dir);
    return getMapConfig('default');
  } finally {
    resetConfig();
  }
}

function expectLoadError(map: Record<string, unknown>, message: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'tactical-fog-map-'));
  writeFileSync(join(dir, 'default.json'), JSON.stringify(map));
  try {
    expect(() => loadMaps(dir)).toThrow(message);
  } finally {
    resetConfig();
  }
}

describe('fog map schema', () => {
  it('loads a fog map and fills vision defaults', () => {
    const config = loadOne(fogMap());
    expect(config.mode).toBe('fog');
    expect(config.fog).toEqual({ vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: null });
    expect(config.supportedPlayerCounts).toEqual([2]);
    expect(config.headquarters).toEqual({ player_a: { q: -4, r: 0 }, player_b: { q: 4, r: 0 } });
  });

  it('merges partial vision overrides with defaults and accepts an explicit reveal round', () => {
    const config = loadOne(fogMap({ fog: { vision: { scout: 0, heavy: 8 }, revealFromRound: 18 } }));
    expect(config.fog!.vision).toEqual({ ...FOG_VISION_DEFAULTS, scout: 0, heavy: 8 });
    expect(config.fog!.revealFromRound).toBe(18);
  });

  it('rejects a fog block on a non-fog map', () => {
    expectLoadError(fogMap({ mode: 'simultaneous' }), 'fog is only valid in fog mode');
  });

  it('requires a fog block in fog mode', () => {
    expectLoadError(fogMap({ fog: undefined }), 'Map "default".fog is required in fog mode');
  });

  it.each([
    [{ scout: 4, medic: 2 }, 'fog.vision.medic is not a unit type'],
    [{ scout: 9 }, 'fog.vision.scout must be an integer from 0 to 8'],
    [{ scout: -1 }, 'fog.vision.scout must be an integer from 0 to 8'],
    [{ scout: 1.5 }, 'fog.vision.scout must be an integer from 0 to 8'],
    [{ scout: '4' }, 'fog.vision.scout must be an integer from 0 to 8'],
  ])('rejects invalid vision %j', (vision, message) => {
    expectLoadError(fogMap({ fog: { vision, revealFromRound: null } }), message);
  });

  it.each([
    [0, 'fog.revealFromRound must be null or an integer >= 1'],
    [1.5, 'fog.revealFromRound must be null or an integer >= 1'],
    ['18', 'fog.revealFromRound must be null or an integer >= 1'],
    [21, 'fog.revealFromRound must not exceed maxTurns (20)'],
  ])('rejects invalid revealFromRound %j', (revealFromRound, message) => {
    expectLoadError(fogMap({ fog: { vision: { ...FOG_VISION_DEFAULTS }, revealFromRound } }), message);
  });

  it('rejects komi and annihilation configuration on fog maps', () => {
    expectLoadError(fogMap({
      balance: { ...fogMap().balance, komi: { supplies: 20 } },
    }), 'balance.komi is only valid in sequential modes');
    expectLoadError(fogMap({
      annihilation: {
        artillery: { startRound: 5, intervalRounds: 3, damage: 10, radius: 2 },
      },
    }), 'annihilation is only valid in annihilation/royale modes');
  });
});

describe('fog random map rejection', () => {
  it('rejects random.mode="fog" in every entry point with an actionable message', () => {
    const expected = 'random.mode="fog" 暂不支持';
    expect(() => sanitizeRandomOptions({ mode: 'fog' })).toThrow(expected);
    expect(() => generateRandomMapConfig({ mode: 'fog' }, 2)).toThrow(expected);
    expect(() => randomMapIdForMode('fog')).toThrow(expected);
  });
});

describe('first-party fog maps', () => {
  it('loads the dedicated fog maps with the contract settings', () => {
    loadMaps();
    try {
      const harbor = getMapConfig('fog-harbor');
      expect(harbor.mode).toBe('fog');
      expect(harbor.radius).toBe(8);
      expect(harbor.balance.maxTurns).toBe(20);
      expect(harbor.balance.actionsPerTurn).toBe(6);
      expect(harbor.fog).toEqual({ vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: null });
      expect(harbor.supportedPlayerCounts).toEqual([2]);
      expect(harbor.modelEval).toBe(false);

      const crossing = getMapConfig('fog-crossing');
      expect(crossing.mode).toBe('fog');
      expect(crossing.radius).toBe(9);
      expect(crossing.balance.maxTurns).toBe(24);
      expect(crossing.balance.actionsPerTurn).toBe(6);
      expect(crossing.fog).toEqual({ vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: 22 });
      expect(crossing.supportedPlayerCounts).toEqual([3]);
      expect(crossing.modelEval).toBe(false);

      const paths = getMapConfig('fog-paths');
      expect(paths.mode).toBe('fog');
      expect(paths.radius).toBe(6);
      expect(paths.balance.maxTurns).toBe(20);
      expect(paths.balance.actionsPerTurn).toBe(5);
      // 本图刻意压低视野：只有侦察与游侠能看 2 格，其余兵种只照亮自身周围。
      expect(paths.fog).toEqual({
        vision: { scout: 2, ranger: 2, infantry: 1, support: 1, heavy: 1 },
        revealFromRound: null,
      });
      // 低经济 + 高兵价，用资源自然限制可部署的部队规模。
      expect(paths.balance.startingSupplies).toBe(50);
      expect(paths.balance.baseIncome).toBe(4);
      expect(paths.balance.comebackSupply).toBeUndefined();
      expect(paths.balance.controlPointTypes.repair.income).toBe(4);
      // 四处补给站：北/南、西/东两对 180° 对称。
      expect(paths.controlPoints).toHaveLength(4);
      expect(paths.controlPoints.map(point => [point.name, point.kind, point.q, point.r])).toEqual([
        ['北岭补给站', 'supply', 0, -2],
        ['南岭补给站', 'supply', 0, 2],
        ['西翼补给站', 'supply', -2, -1],
        ['东翼补给站', 'supply', 2, 1],
      ]);
      expect(paths.balance.controlPointTypes.supply.income).toBe(3);
      // 重装 110（fog-harbor 为 100，本图更贵）；arc 只能点相邻格，射程写 1（写 2 是死值）。
      expect(paths.units.heavy.cost).toBe(110);
      expect(paths.units.heavy.attackRange).toBe(1);
      for (const type of ['infantry', 'scout', 'heavy', 'ranger', 'support'] as const) {
        expect(paths.units[type].attackRange, type).toBeLessThanOrEqual(3);
      }
      expect(paths.balance.controlPointTypes.supply.canDeploy).toBe(false);
      expect(paths.supportedPlayerCounts).toEqual([2]);
      expect(paths.modelEval).toBe(false);
    } finally {
      resetConfig();
    }
  });

  it('keeps blockers cutting sight and water transparent in the shipped maps', () => {
    loadMaps();
    try {
      const terrainAt = (map: MapConfig, q: number, r: number) =>
        map.terrainCells.find(cell => cell.q === q && cell.r === r)?.terrain ?? 'plain';
      const losClear = (map: MapConfig, from: { q: number; r: number }, to: { q: number; r: number }) =>
        hexLineBetween(from, to).every(cell => {
          if (!map.playableCells.some(c => c.q === cell.q && c.r === cell.r)) return false;
          return terrainAt(map, cell.q, cell.r) !== 'blocker';
        });

      const harbor = getMapConfig('fog-harbor');
      // 中央仓库墙真实切割南北视线；西南水面不挡视线。
      expect(losClear(harbor, { q: 0, r: -3 }, { q: 0, r: 3 })).toBe(false);
      expect(losClear(harbor, { q: -4, r: 3 }, { q: -4, r: 7 })).toBe(true);
      // 固定对象都落在平地。
      for (const slot of harbor.spawnSlots) {
        const objects = [slot.headquarters, ...slot.startingUnits];
        for (const object of objects) expect(terrainAt(harbor, object.q, object.r)).toBe('plain');
      }
      for (const point of harbor.controlPoints) expect(terrainAt(harbor, point.q, point.r)).toBe('plain');

      const crossing = getMapConfig('fog-crossing');
      // 石梁挡视线；水环不挡，桥位保持平地。
      expect(losClear(crossing, { q: 2, r: -1 }, { q: 2, r: -4 })).toBe(false);
      expect(losClear(crossing, { q: 7, r: 1 }, { q: 5, r: 1 })).toBe(true);
      expect(losClear(crossing, { q: 7, r: 0 }, { q: 5, r: 0 })).toBe(true);
      for (const slot of crossing.spawnSlots) {
        const objects = [slot.headquarters, ...slot.startingUnits];
        for (const object of objects) expect(terrainAt(crossing, object.q, object.r)).toBe('plain');
      }
      for (const point of crossing.controlPoints) expect(terrainAt(crossing, point.q, point.r)).toBe('plain');

      const paths = getMapConfig('fog-paths');
      // 断墙真实切割南北视线；水面不挡视线。
      expect(losClear(paths, { q: 0, r: -4 }, { q: 0, r: 4 })).toBe(false);
      expect(losClear(paths, { q: -3, r: -4 }, { q: -3, r: -1 })).toBe(true);
      for (const slot of paths.spawnSlots) {
        for (const object of [slot.headquarters, ...slot.startingUnits]) {
          expect(terrainAt(paths, object.q, object.r)).toBe('plain');
        }
      }
      for (const point of paths.controlPoints) expect(terrainAt(paths, point.q, point.r)).toBe('plain');
    } finally {
      resetConfig();
    }
  });

  it('starts all dedicated maps and hides every enemy at deployment', () => {
    loadMaps();
    try {
      for (const [mapId, count] of [['fog-harbor', 2], ['fog-crossing', 3], ['fog-paths', 2]] as const) {
        const game: GameState = createLobby(`fog-map-start-${mapId}`, mapId, {
          maxPlayers: count, participate: true, playerName: 'A',
        });
        for (let i = 1; i < count; i++) addLobbyPlayer(game, `P${i}`);
        const started = startGame(game, new EventBus(), () => 0.42);
        expect(started.ok).toBe(true);
        expect(game.config.mode).toBe('fog');
        expect(game.fog).toBeTruthy();
        expect(isFogRevealed(game)).toBe(false);
        const owners = game.turn.turnOrder as PlayerId[];
        // 出生点相隔很远：开局每个玩家都看不到任何敌军。
        for (const viewer of owners) {
          const enemiesVisible = unitsForViewer(game, viewer)
            .filter(unit => unit.owner !== viewer && unit.alive);
          expect(enemiesVisible).toHaveLength(0);
          expect(game.fog!.lastSeen[viewer]).toEqual({});
        }
      }
    } finally {
      resetConfig();
    }
  });

  it('keeps fog-paths rotationally symmetric with reachable mirrored control points', () => {
    loadMaps();
    try {
      const map = getMapConfig('fog-paths');
      const rotate = (position: { q: number; r: number }) => ({ q: -position.q, r: -position.r });
      const key = (position: { q: number; r: number }) => `${position.q},${position.r}`;
      const terrainAt = (position: { q: number; r: number }) =>
        map.terrainCells.find(cell => cell.q === position.q && cell.r === position.r)?.terrain ?? 'plain';
      for (const cell of map.terrainCells) expect(terrainAt(rotate(cell))).toBe(cell.terrain);
      for (const point of map.controlPoints) {
        expect(map.controlPoints.find(candidate => candidate.q === -point.q && candidate.r === -point.r)?.kind)
          .toBe(point.kind);
      }

      const steps = (from: { q: number; r: number }, to: { q: number; r: number }, demolished?: { q: number; r: number }) => {
        const frontier = [{ position: from, steps: 0 }];
        const visited = new Set([key(from)]);
        const directions = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
        for (let index = 0; index < frontier.length; index++) {
          const current = frontier[index];
          if (key(current.position) === key(to)) return current.steps;
          for (const [dq, dr] of directions) {
            const next = { q: current.position.q + dq, r: current.position.r + dr };
            const isDemolished = demolished && key(next) === key(demolished);
            if (visited.has(key(next)) || (terrainAt(next) !== 'plain' && !isDemolished)) continue;
            if (!map.playableCells.some(cell => cell.q === next.q && cell.r === next.r)) continue;
            visited.add(key(next));
            frontier.push({ position: next, steps: current.steps + 1 });
          }
        }
        return Number.POSITIVE_INFINITY;
      };
      for (const point of map.controlPoints) {
        const distances = map.spawnSlots.map(slot => steps(slot.headquarters, point));
        expect(distances[0], `${point.id} must be reachable from both headquarters`).toBeLessThan(Infinity);
        expect(distances[1]).toBeLessThan(Infinity);
        const counterpart = map.controlPoints.find(candidate => candidate.q === -point.q && candidate.r === -point.r)!;
        expect(distances[0]).toBe(steps(map.spawnSlots[1].headquarters, counterpart));
      }
      // 核心考验：双方总部之间必须存在可步行路径，且往返距离对称。
      const [eastHq, westHq] = map.spawnSlots.map(slot => slot.headquarters);
      expect(steps(eastHq, westHq)).toBe(steps(westHq, eastHq));
      expect(steps(eastHq, westHq)).toBeLessThan(Infinity);

      const game: GameState = createLobby('fog-paths-vision', 'fog-paths', {
        maxPlayers: 2, participate: true, playerName: 'A',
      });
      addLobbyPlayer(game, 'B');
      expect(startGame(game, new EventBus(), () => 0.42).ok).toBe(true);
      const [first, second] = game.turn.turnOrder as PlayerId[];
      const firstVision = visibleCellsFor(game, first);
      const secondVision = visibleCellsFor(game, second);
      expect(firstVision.size).toBe(secondVision.size);
      for (const cell of firstVision) {
        const [q, r] = cell.split(',').map(Number);
        expect(secondVision.has(`${-q},${-r}`)).toBe(true);
      }
    } finally {
      resetConfig();
    }
  });

  it('loads the dual-lanes fog variant with default full-game fog and no komi', () => {
    loadMaps();
    try {
      const standard = getMapConfig('dual-lanes');
      const fog = getMapConfigForMode('dual-lanes', 'fog');
      expect(standard.supportedModes).toEqual(['standard', 'simultaneous', 'fog']);
      expect(standard.mode).toBe('standard');
      expect(standard.annihilation).toBeUndefined();
      expect(fog.mode).toBe('fog');
      expect(fog.supportedPlayerCounts).toEqual([2]);
      expect(fog.fog).toEqual({ vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: null });
      expect(fog.balance.komi).toBeUndefined();
      expect(fog.annihilation).toBeUndefined();
      expect(fog.balance.startingSupplies).toBe(208);
      expect(fog.balance.actionsPerTurn).toBe(5);
      expect(fog.balance.maxTurns).toBe(15);
      expect(fog.units).toEqual(standard.units);
      expect(fog.terrainCells).toEqual(standard.terrainCells);
      expect(fog.controlPoints).toEqual(standard.controlPoints);
      expect(fog.spawnSlots).toEqual(standard.spawnSlots);
      expect(standard.balance.komi).toEqual({ supplies: 2 });
    } finally {
      resetConfig();
    }
  });

  it('loads the trench-run fog variant: no artillery/komi, real HQ, late reveal, mirrored board and vision', () => {
    loadMaps();
    try {
      const annihilation = getMapConfig('trench-run');
      const fog = getMapConfigForMode('trench-run', 'fog');
      expect(annihilation.supportedModes).toEqual(['annihilation', 'royale', 'fog']);
      expect(fog.mode).toBe('fog');
      expect(fog.supportedPlayerCounts).toEqual([2]);
      // 基线是顺序歼灭：变体必须显式移除炮火与贴目，并把 1 血的出生元数据换成真实总部。
      expect(fog.annihilation).toBeUndefined();
      expect(fog.balance.komi).toBeUndefined();
      expect(fog.headquartersSpec).toEqual({ hp: 180, defense: 6 });
      expect(fog.fog).toEqual({ vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: 18 });
      expect(fog.balance.maxTurns).toBe(20);
      expect(fog.balance.actionsPerTurn).toBe(5);
      expect(fog.balance.startingSupplies).toBe(90);
      expect(fog.balance.baseIncome).toBe(6);
      expect(fog.balance.controlPointTypes?.forward_base.deployDiscount).toBe(8);
      expect(fog.balance.comebackSupply).toEqual({ startRound: 6, scoreGapPercent: 40, amountPerRound: 12 });
      expect(fog.balance.adjudicationWeights).toMatchObject({ enemyHqDamage: 5, ownHqHp: 1, controlPoint: 60, armyValue: 0.35, killValue: 0.15 });
      // 同时回合形状：步兵直线 2、重装扇形、游侠锁定、支援扇形治疗。
      expect(fog.units.infantry.attackShape).toEqual({ type: 'line', length: 2 });
      expect(fog.units.heavy.attackShape).toEqual({ type: 'arc' });
      expect(fog.units.ranger.attackLock).toBe(true);
      expect(fog.units.support.healShape).toEqual({ type: 'arc' });
      expect(fog.units.support.healPower).toBe(20);
      // 地形、据点、出生槽与默认模式共享，不得按模式改写。
      expect(fog.terrainCells).toEqual(annihilation.terrainCells);
      expect(fog.controlPoints).toEqual(annihilation.controlPoints);
      expect(fog.spawnSlots).toEqual(annihilation.spawnSlots);
      expect(fog.playableCells).toEqual(annihilation.playableCells);
      // 默认歼灭模式不受变体影响。
      expect(annihilation.annihilation?.artillery).toEqual({ startRound: 3, intervalRounds: 2, damage: 20, minimumSafeRadius: 0 });
      expect(annihilation.balance.komi).toEqual({ supplies: 12 });

      // 180° 旋转对称：地形、据点类型与开局视野都必须镜像。
      const rotate = (position: { q: number; r: number }) => ({ q: -position.q, r: -position.r });
      const terrainAt = (position: { q: number; r: number }) =>
        fog.terrainCells.find(cell => cell.q === position.q && cell.r === position.r)?.terrain ?? 'plain';
      for (const cell of fog.terrainCells) expect(terrainAt(rotate(cell))).toBe(cell.terrain);
      for (const point of fog.controlPoints) {
        expect(fog.controlPoints.find(candidate => candidate.q === -point.q && candidate.r === -point.r)?.kind).toBe(point.kind);
      }
      const game: GameState = createLobby('trench-run-fog-symmetry', 'trench-run', {
        maxPlayers: 2, participate: true, playerName: 'A',
      }, 'fog');
      addLobbyPlayer(game, 'B');
      expect(startGame(game, new EventBus(), () => 0.42).ok).toBe(true);
      const [first, second] = game.turn.turnOrder as PlayerId[];
      const firstVision = visibleCellsFor(game, first);
      const secondVision = visibleCellsFor(game, second);
      expect(firstVision.size).toBe(secondVision.size);
      expect(firstVision.size).toBeGreaterThan(0);
      for (const cell of firstVision) {
        const [q, r] = cell.split(',').map(Number);
        expect(secondVision.has(`${-q},${-r}`)).toBe(true);
      }
      // 开局互相看不见：长廊两端的初始单位都在对方视野之外。
      for (const seat of [first, second]) {
        const seen = unitsForViewer(game, seat);
        expect(seen.every(unit => unit.owner === seat)).toBe(true);
        expect(seen).toHaveLength(3);
      }
      expect(isFogRevealed(game)).toBe(false);
      game.turn.roundNumber = 17;
      expect(isFogRevealed(game)).toBe(false);
      game.turn.roundNumber = 18;
      expect(isFogRevealed(game)).toBe(true);
    } finally {
      resetConfig();
    }
  });
});
