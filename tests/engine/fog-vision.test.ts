// tests/engine/fog-vision.test.ts
// 迷雾引擎验收：各兵种半径、blocker/水/地图外遮挡、共享视野、总部/据点视野、
// 1 轮残影过期、终局/揭雾轮揭晓、淘汰清空、旧档 normalize 幂等。
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../../src/events/bus.js';
import { addLobbyPlayer, createLobby, createLobbyWithConfig, createUnitFromConfig, GameStore } from '../../src/state/store.js';
import { loadMaps, resetConfig } from '../../src/config/loader.js';
import { startGame, eliminatePlayer, endGame } from '../../src/engine/engine.js';
import {
  FOG_VISION_DEFAULTS, createFogState, fogProjectionFor, isCellVisible, isFogRevealed,
  normalizeFogState, projectEventForViewer, projectFogHistoryForViewer, recordFogContact,
  unitsForViewer, updateFogMemory, visibleCellsFor, visionByPlayer, visionRadius,
} from '../../src/engine/fog.js';
import { appendEvent } from '../../src/engine/events.js';
import { hexRange } from '../../src/engine/hex.js';
import type { GameState, MapConfig, PlayerId, SpawnSlotConfig, Unit, UnitType } from '../../src/types.js';
import type { MapConfig as LoaderMapConfig, UnitSpec } from '../../src/config/loader.js';

const UNIT_SPECS: Record<UnitType, UnitSpec> = {
  infantry: { hp: 90, attack: 30, defense: 5, moveRange: 2, attackRange: 2, cost: 50, canCapture: true },
  scout: { hp: 60, attack: 15, defense: 4, moveRange: 3, attackRange: 1, cost: 40, canCapture: true },
  heavy: { hp: 140, attack: 40, defense: 8, moveRange: 2, attackRange: 1, cost: 100, canCapture: false },
  ranger: { hp: 68, attack: 38, defense: 3, moveRange: 2, attackRange: 3, cost: 80, canCapture: false },
  support: { hp: 76, attack: 10, defense: 5, moveRange: 2, attackRange: 2, cost: 68, canCapture: false, healPower: 20, healRange: 2 },
};

type ConfigOverrides = Partial<LoaderMapConfig> & { playableCells?: { q: number; r: number }[] };

function testConfig(overrides: ConfigOverrides = {}): LoaderMapConfig {
  const radius = 6;
  const slots: SpawnSlotConfig[] = [
    { id: 's1', headquarters: { q: 5, r: 0 }, startingUnits: [{ type: 'scout', q: 4, r: 0 }] },
    { id: 's2', headquarters: { q: -5, r: 0 }, startingUnits: [{ type: 'scout', q: -4, r: 0 }] },
    { id: 's3', headquarters: { q: 0, r: 5 }, startingUnits: [{ type: 'scout', q: 0, r: 4 }] },
  ];
  return {
    mode: 'fog',
    name: 'Fog Test',
    description: 'fog test map',
    grid: 'hex',
    orientation: 'pointy',
    radius,
    playableCells: hexRange({ q: 0, r: 0 }, radius),
    terrainCells: [],
    controlPoints: [],
    headquarters: { player_a: { q: 5, r: 0 }, player_b: { q: -5, r: 0 } },
    startingUnits: [],
    spawnSlots: slots,
    layouts: { 2: ['s1', 's2'], 3: ['s1', 's2', 's3'] },
    supportedPlayerCounts: [2, 3],
    units: structuredClone(UNIT_SPECS),
    headquartersSpec: { hp: 100, defense: 0 },
    fog: { vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: null },
    modelEval: false,
    balance: {
      startingSupplies: 300,
      baseIncome: 10,
      damageVarianceRange: 0,
      minimumDamage: 1,
      healVarianceRange: 0,
      actionsPerTurn: 6,
      attacksPerUnit: 1,
      maxTurns: 10,
      adjudicationWeights: {
        enemyHqDamage: 0, ownHqHp: 0, controlPoint: 0, armyValue: 0, supplies: 0,
      },
      controlPointTypes: {
        supply: { income: 0, deployDiscount: 0, repairAmount: 0 },
        forward_base: { income: 0, deployDiscount: 0, repairAmount: 0 },
        repair: { income: 0, deployDiscount: 0, repairAmount: 0 },
      },
    },
    ...overrides,
  } as LoaderMapConfig;
}

let unique = 0;
function makeGame(overrides: ConfigOverrides = {}, players: 2 | 3 = 2): { game: GameState; config: LoaderMapConfig } {
  const config = testConfig(overrides);
  const id = `fog-vision-${unique++}`;
  const game = createLobbyWithConfig(id, 'fog-test', config as MapConfig, {
    maxPlayers: players, participate: true, playerName: 'A',
  });
  for (let i = 1; i < players; i++) addLobbyPlayer(game, `P${i}`);
  const started = startGame(game, new EventBus(), () => 0.42);
  expect(started.ok).toBe(true);
  normalizeFogState(game);
  return { game, config };
}

function bump(game: GameState): void {
  game.stateVersion = (game.stateVersion ?? 0) + 1;
}

function unitOf(game: GameState, owner: PlayerId): Unit {
  const unit = game.units.find(candidate => candidate.owner === owner && candidate.alive);
  expect(unit).toBeTruthy();
  return unit!;
}

/** 把每个玩家的首个单位摆到指定格，然后统一失效索引/视野缓存。 */
function placeUnits(game: GameState, positions: Array<[PlayerId, number, number]>): void {
  for (const [owner, q, r] of positions) {
    const unit = unitOf(game, owner);
    unit.q = q;
    unit.r = r;
  }
  bump(game);
}

function setRound(game: GameState, round: number): void {
  game.turn.roundNumber = round;
  game.turn.turnNumber = round;
  bump(game);
}

/** 读档往返用的隔离存档目录（系统临时目录，CI 干净检出时也存在；用完即删，不碰真实 runtime/）。 */
let roundTripDir: string | null = null;
afterEach(() => {
  if (roundTripDir) rmSync(roundTripDir, { recursive: true, force: true });
  roundTripDir = null;
});

/** 真实持久化往返：写盘 → 全新 GameStore 读回，得到与原对象无任何共享的新 GameState（WeakMap 必空）。 */
async function reloadThroughDisk(game: GameState): Promise<GameState> {
  roundTripDir = mkdtempSync(join(tmpdir(), 'fog-vision-reload-'));
  const file = join(roundTripDir, 'games.json');
  const writer = new GameStore({ persistenceFile: file });
  await writer.save(game);
  const reader = new GameStore({ persistenceFile: file });
  await reader.loadFromDisk();
  const loaded = reader.get(game.id);
  expect(loaded).toBeDefined();
  expect(loaded).not.toBe(game);
  return loaded!;
}

describe('fog vision radii', () => {
  it('uses the default radii table', () => {
    expect(FOG_VISION_DEFAULTS).toEqual({ scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 });
    const { game } = makeGame();
    expect(visionRadius(game, { kind: 'unit', type: 'scout' })).toBe(4);
    expect(visionRadius(game, { kind: 'unit', type: 'ranger' })).toBe(3);
    expect(visionRadius(game, { kind: 'unit', type: 'infantry' })).toBe(2);
    expect(visionRadius(game, { kind: 'unit', type: 'support' })).toBe(2);
    expect(visionRadius(game, { kind: 'unit', type: 'heavy' })).toBe(1);
    expect(visionRadius(game, { kind: 'headquarters' })).toBe(1);
    expect(visionRadius(game, { kind: 'controlPoint' })).toBe(1);
  });

  it('applies per-map vision overrides', () => {
    const { game } = makeGame({ fog: { vision: { ...FOG_VISION_DEFAULTS, scout: 0 }, revealFromRound: null } });
    const scout = unitOf(game, 'player_a');
    placeUnits(game, [['player_a', 0, 0]]);
    expect(visionRadius(game, { kind: 'unit', type: scout.type })).toBe(0);
    // 0 半径：自身所在格仍可见，相邻格不可见。
    expect(isCellVisible(game, 'player_a', 0, 0)).toBe(true);
    expect(isCellVisible(game, 'player_a', 0, 1)).toBe(false);
  });

  it.each([
    ['scout', 4],
    ['ranger', 3],
    ['infantry', 2],
    ['support', 2],
    ['heavy', 1],
  ] as Array<[UnitType, number]>)('%s sees up to %i cells away', (type, radius) => {
    const { game } = makeGame();
    const unit = unitOf(game, 'player_a');
    unit.type = type;
    placeUnits(game, [['player_a', 0, 0]]);
    expect(isCellVisible(game, 'player_a', 0, radius)).toBe(true);
    expect(isCellVisible(game, 'player_a', 0, radius + 1)).toBe(false);
  });
});

describe('fog line of sight', () => {
  it('blockers block sight, water does not', () => {
    const { game } = makeGame({
      terrainCells: [{ q: 0, r: 1, terrain: 'blocker' }, { q: 0, r: -1, terrain: 'water' }],
    });
    const unit = unitOf(game, 'player_a');
    unit.type = 'scout';
    placeUnits(game, [['player_a', 0, 0]]);
    // blocker 在视线中间 → 后方不可见
    expect(isCellVisible(game, 'player_a', 0, 2)).toBe(false);
    // 水不挡视线 → 后方仍可见
    expect(isCellVisible(game, 'player_a', 0, -2)).toBe(true);
  });

  it('treats unavailable cells (holes) as blocking', () => {
    const playable = hexRange({ q: 0, r: 0 }, 6).filter(cell => !(cell.q === 0 && cell.r === 1));
    const { game } = makeGame({ playableCells: playable });
    const unit = unitOf(game, 'player_a');
    unit.type = 'scout';
    placeUnits(game, [['player_a', 0, 0]]);
    expect(isCellVisible(game, 'player_a', 0, 1)).toBe(false);
    expect(isCellVisible(game, 'player_a', 0, 2)).toBe(false);
  });

  it('shares vision across all own sources', () => {
    const { game } = makeGame();
    const a = unitOf(game, 'player_a');
    a.type = 'heavy';
    placeUnits(game, [['player_a', 0, 0], ['player_b', -5, 5]]);
    const hq = game.headquarters.player_a!;
    const inward = hq.q > 0 ? -1 : 1;
    // 总部提供 1 格：其相邻格可见（排除己方单位视野）。
    expect(isCellVisible(game, 'player_a', hq.q + inward, hq.r)).toBe(true);
    expect(isCellVisible(game, 'player_a', hq.q, hq.r + 1)).toBe(true);
    // 重装自身只照 1 格。
    expect(isCellVisible(game, 'player_a', 0, 1)).toBe(true);
    expect(isCellVisible(game, 'player_a', 0, 2)).toBe(false);
  });

  it('gives owned control points 1-cell vision', () => {
    const { game } = makeGame({
      controlPoints: [{ id: 'cp', name: 'CP', kind: 'supply', q: 0, r: 0 }],
    });
    // 把 A 的单位挪远，避免单位视野干扰据点断言。
    placeUnits(game, [['player_a', 5, -1], ['player_b', -5, 5]]);
    game.controlPoints[0]!.owner = 'player_a';
    bump(game);
    expect(isCellVisible(game, 'player_a', 0, 1)).toBe(true);
    expect(isCellVisible(game, 'player_a', 0, 2)).toBe(false);
  });

  it('keeps own units visible even outside every vision source', () => {
    const { game } = makeGame({ fog: { vision: { ...FOG_VISION_DEFAULTS, scout: 0 }, revealFromRound: null } });
    placeUnits(game, [['player_a', 0, 0]]);
    const own = unitsForViewer(game, 'player_a').filter(unit => unit.owner === 'player_a');
    expect(own).toHaveLength(1);
    expect(own[0]!.q).toBe(0);
  });

  it('hides enemy units outside vision and shows them inside', () => {
    const { game } = makeGame();
    const scout = unitOf(game, 'player_a');
    scout.type = 'infantry'; // 2 格
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    expect(unitsForViewer(game, 'player_a').some(unit => unit.owner === 'player_b')).toBe(false);
    placeUnits(game, [['player_b', 0, 2]]);
    expect(unitsForViewer(game, 'player_a').some(unit => unit.owner === 'player_b')).toBe(true);
    expect(visibleCellsFor(game, 'player_a').has('0,2')).toBe(true);
  });
});

describe('fog memory (residuals)', () => {
  it('records sightings and expires them after one full planning round', () => {
    const { game } = makeGame();
    unitOf(game, 'player_a').type = 'scout';
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 2]]);
    updateFogMemory(game);
    const first = fogProjectionFor(game, 'player_a');
    expect(first.lastSeen.map(s => s.unitId)).toContain(unitOf(game, 'player_b').id);
    expect(first.lastSeen[0]!.seenRound).toBe(1);

    // 第 2 轮：目标移出视野，残影仍返回旧位置。
    const oldQ = 0;
    const oldR = 2;
    placeUnits(game, [['player_b', 0, -5]]);
    setRound(game, 2);
    updateFogMemory(game);
    const second = fogProjectionFor(game, 'player_a');
    const sighting = second.lastSeen.find(s => s.owner === 'player_b');
    expect(sighting).toMatchObject({ q: oldQ, r: oldR, seenRound: 1 });

    // 第 3 轮：过期丢弃（即使不再调用 updateFogMemory，读取时也过滤）。
    setRound(game, 3);
    expect(fogProjectionFor(game, 'player_a').lastSeen).toHaveLength(0);
    updateFogMemory(game);
    expect(fogProjectionFor(game, 'player_a').lastSeen).toHaveLength(0);
  });

  it('recordFogContact writes a one-round snapshot without changing visibility', () => {
    const { game } = makeGame();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 5]]);
    const enemy = unitOf(game, 'player_b');
    recordFogContact(game, 'player_a', enemy);
    const projection = fogProjectionFor(game, 'player_a');
    expect(projection.lastSeen).toHaveLength(1);
    expect(projection.lastSeen[0]).toMatchObject({ unitId: enemy.id, q: 0, r: 5, seenRound: 1 });
    // 残影不等于可见：units 列表里仍然没有敌军。
    expect(unitsForViewer(game, 'player_a').some(unit => unit.owner === 'player_b')).toBe(false);
  });

  it('clears an eliminated player\'s own memory but keeps others\' residuals until expiry', () => {
    const { game } = makeGame({}, 3);
    const bus = new EventBus();
    unitOf(game, 'player_a').type = 'scout';
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 2], ['player_c', 0, -4]]);
    updateFogMemory(game);
    expect(game.fog!.lastSeen.player_a).toBeTruthy();
    expect(fogProjectionFor(game, 'player_a').lastSeen.some(s => s.owner === 'player_b')).toBe(true);

    const eliminated = eliminatePlayer(game, bus, 'player_a', 'headquarters_destroyed', 'player_b');
    expect(eliminated.ok).toBe(true);
    expect(game.fog!.lastSeen.player_a).toBeUndefined();
    // 其他人对 A 的残影按自然过期保留（第 1 轮看见 → 第 2 轮仍在）。
    setRound(game, 2);
    const bSees = fogProjectionFor(game, 'player_b').lastSeen.some(s => s.owner === 'player_a');
    expect(bSees).toBe(true);
  });
});

describe('fog reveal', () => {
  it('reveals from revealFromRound', () => {
    const { game } = makeGame({ fog: { vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: 3 } });
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 5]]);
    expect(isFogRevealed(game)).toBe(false);
    setRound(game, 2);
    expect(isFogRevealed(game)).toBe(false);
    setRound(game, 3);
    expect(isFogRevealed(game)).toBe(true);
    expect(fogProjectionFor(game, 'player_a').revealed).toBe(true);
    expect(unitsForViewer(game, 'player_a').some(unit => unit.owner === 'player_b')).toBe(true);
    expect(fogProjectionFor(game, 'player_a').visibleCells).toHaveLength(game.cells.length);
  });

  it('reveals everything on game over', () => {
    const { game } = makeGame();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 5]]);
    expect(unitsForViewer(game, 'player_a').some(unit => unit.owner === 'player_b')).toBe(false);
    endGame(game, new EventBus(), 'player_a', 'last_player_standing');
    expect(isFogRevealed(game)).toBe(true);
    expect(unitsForViewer(game, 'player_a').some(unit => unit.owner === 'player_b')).toBe(true);
  });
});

describe('fog state normalization', () => {
  it('is idempotent and backfills player memories', () => {
    const { game } = makeGame();
    delete game.fog;
    normalizeFogState(game);
    expect(game.fog).toBeTruthy();
    expect(game.fog!.lastSeen.player_a).toEqual({});
    expect(game.fog!.lastSeen.player_b).toEqual({});
    const snapshot = structuredClone(game.fog);
    normalizeFogState(game);
    expect(game.fog).toEqual(snapshot);
  });

  it('creates the same empty shape via createFogState', () => {
    expect(createFogState()).toEqual({ lastSeen: {} });
  });

  it('does not add fog state to non-fog games', () => {
    const { game } = makeGame({ mode: 'standard' } as ConfigOverrides);
    delete game.fog;
    normalizeFogState(game);
    expect(game.fog).toBeUndefined();
  });
});

// 视线性在棋盘对称变换下必须等变：hex 线段光栅化若带固定方向的 tie-break，
// 严格镜像的两个座位会看到格数不同的视野（T3 标定定位的真实缺陷）。
// fog-harbor 是 180° 对称，fog-crossing 是三座 120° 旋转对称。
describe('fog line of sight symmetry', () => {
  const sorted = (cells: Iterable<string>): string[] => [...cells].sort();
  const mirror180Key = (key: string): string => {
    const [q, r] = key.split(',').map(Number) as [number, number];
    return `${0 - q},${0 - r}`;
  };
  const rot120Key = (key: string): string => {
    const [q, r] = key.split(',').map(Number) as [number, number];
    return `${0 - q - r},${q}`;
  };

  function startRealGame(mapId: string, players: 2 | 3): GameState {
    loadMaps();
    const game = createLobby(`fog-vision-sym-${unique++}`, mapId, {
      maxPlayers: players, participate: true, playerName: 'A',
    });
    for (let i = 1; i < players; i++) addLobbyPlayer(game, `P${i}`);
    const started = startGame(game, new EventBus(), () => 0.42);
    expect(started.ok).toBe(true);
    normalizeFogState(game);
    return game;
  }

  function ownerAt(game: GameState, q: number, r: number): PlayerId {
    const owner = game.turn.turnOrder.find(id => {
      const hq = game.headquarters[id];
      return hq?.q === q && hq?.r === r;
    });
    expect(owner).toBeTruthy();
    return owner!;
  }

  it('gives fog-paths mirrored starting vision under its 1–2 cell overrides', () => {
    const game = startRealGame('fog-paths', 2);
    const east = ownerAt(game, 4, -4);
    const west = ownerAt(game, -4, 4);
    const eastCells = visibleCellsFor(game, east);
    const westCells = visibleCellsFor(game, west);
    expect(eastCells.size).toBe(16);
    expect(westCells.size).toBe(eastCells.size);
    expect(sorted(westCells)).toEqual(sorted([...eastCells].map(mirror180Key)));
    // 地图把默认视野压到 1–2 格：只有侦察/游侠 2，其余 1。
    expect(visionRadius(game, { kind: 'unit', type: 'scout' })).toBe(2);
    expect(visionRadius(game, { kind: 'unit', type: 'ranger' })).toBe(2);
    expect(visionRadius(game, { kind: 'unit', type: 'infantry' })).toBe(1);
    expect(visionRadius(game, { kind: 'unit', type: 'support' })).toBe(1);
    expect(visionRadius(game, { kind: 'unit', type: 'heavy' })).toBe(1);
  });

  it('gives mirrored scouts identical (mirrored) vision on fog-harbor', () => {
    const game = startRealGame('fog-harbor', 2);
    const east = ownerAt(game, 8, 0);
    const west = ownerAt(game, -8, 0);
    // 每边只留一个侦察兵，位置严格 180° 镜像：(1,0) / (-1,0)。
    const templates = new Map<PlayerId, Unit>([
      [east, unitOf(game, east)],
      [west, unitOf(game, west)],
    ]);
    game.units = ([
      [east, 1, 0],
      [west, -1, 0],
    ] as Array<[PlayerId, number, number]>).map(([owner, q, r]) => {
      const template = templates.get(owner)!;
      return { ...template, id: `${owner}-mirror`, owner, q, r, alive: true, hp: template.maxHp };
    });
    bump(game);

    const eastCells = visibleCellsFor(game, east);
    const westCells = visibleCellsFor(game, west);
    expect(eastCells.size).toBe(westCells.size);
    expect(sorted(westCells)).toEqual(sorted([...eastCells].map(mirror180Key)));
  });

  it('rotates vision across the three seats on fog-crossing', () => {
    const game = startRealGame('fog-crossing', 3);
    const east = ownerAt(game, 8, 0);
    const northwest = ownerAt(game, -8, 8);
    const south = ownerAt(game, 0, -8);

    const eastCells = sorted(visibleCellsFor(game, east));
    const northwestCells = sorted(visibleCellsFor(game, northwest));
    const southCells = sorted(visibleCellsFor(game, south));

    // T: (q,r) → (-q-r, q) 把 east 座位转到 northwest，再转一次到 south。
    expect(northwestCells).toEqual(sorted(eastCells.map(rot120Key)));
    expect(southCells).toEqual(sorted(northwestCells.map(rot120Key)));
    expect(eastCells).toEqual(sorted(southCells.map(rot120Key)));
  });
});

// 观战视野（4.0.4）：visionByPlayer 的每座位当前视野，以及事件上的增量固化。
// 观战页/回放只消费这些数据，不在前端重算视野。
describe('spectator vision (visionByPlayer + event freeze)', () => {
  function sortedCells(cells: Iterable<string>): string[] {
    return [...cells].sort((a, b) => {
      const [aq, ar] = a.split(',').map(Number);
      const [bq, br] = b.split(',').map(Number);
      return aq - bq || ar - br;
    });
  }

  it('returns sorted per-seat cells matching visibleCellsFor', () => {
    const { game } = makeGame({}, 3);
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3], ['player_c', -3, 0]]);
    const vision = visionByPlayer(game);
    expect(vision).not.toBeNull();
    expect(Object.keys(vision!).sort()).toEqual(['player_a', 'player_b', 'player_c']);
    for (const id of ['player_a', 'player_b', 'player_c'] as PlayerId[]) {
      expect(vision![id]).toEqual(sortedCells(visibleCellsFor(game, id)));
      expect(vision![id]).toContain(`${unitOf(game, id).q},${unitOf(game, id).r}`);
    }
    // 三个座位位置不同，视野集合必须互不相同（否则前端切换无意义）。
    expect(vision!.player_a).not.toEqual(vision!.player_b);
    expect(vision!.player_b).not.toEqual(vision!.player_c);
  });

  it('only lists seated players', () => {
    const { game } = makeGame();
    expect(Object.keys(visionByPlayer(game)!).sort()).toEqual(['player_a', 'player_b']);
  });

  it('reuses the vision cache and recomputes after a unit moves', () => {
    const { game } = makeGame();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    const before = visionByPlayer(game)!;
    expect(visionByPlayer(game)!.player_a).toEqual(before.player_a);
    const scout = unitOf(game, 'player_a');
    scout.q = 2;
    scout.r = 2;
    bump(game);
    const after = visionByPlayer(game)!;
    expect(after.player_a).not.toEqual(before.player_a);
    expect(after.player_a).toContain('2,2');
  });

  it('returns null once revealed or outside fog mode', () => {
    const revealed = makeGame({ fog: { vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: 2 } });
    placeUnits(revealed.game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    expect(visionByPlayer(revealed.game)).not.toBeNull();
    setRound(revealed.game, 2);
    expect(visionByPlayer(revealed.game)).toBeNull();

    const over = makeGame();
    placeUnits(over.game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    endGame(over.game, new EventBus(), 'player_a', 'last_player_standing');
    expect(visionByPlayer(over.game)).toBeNull();

    const standard = makeGame({ mode: 'standard' } as ConfigOverrides);
    expect(visionByPlayer(standard.game)).toBeNull();
    expect(standard.game.events.find(event => event.type === 'game_start')?.vision).toBeUndefined();
  });

  it('freezes a full baseline on game_start', () => {
    const { game } = makeGame({}, 3);
    const start = game.events.find(event => event.type === 'game_start');
    expect(start?.vision).toEqual(visionByPlayer(game));
    expect(Object.keys(start!.vision!).sort()).toEqual(['player_a', 'player_b', 'player_c']);
  });

  it('freezes a delta on a move: only the mover, and it is the post-move state', () => {
    const { game } = makeGame();
    const bus = new EventBus();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    // 先发一条事件，把“直接摆位后”的视野固化成新基线；随后只移动 A，增量应只有 A。
    const baseline = appendEvent(game, bus, 'round_start', { roundNumber: 1 });
    expect(baseline.vision).toBeTruthy();
    const scout = unitOf(game, 'player_a');
    scout.q = 2;
    scout.r = 1;
    const move = appendEvent(game, bus, 'move', {
      owner: 'player_a', unitId: scout.id, fromQ: 0, fromR: 0, toQ: 2, toR: 1,
    });
    expect(Object.keys(move.vision!)).toEqual(['player_a']);
    // 固化发生在状态变更之后：目的地已在可见格内。
    expect(move.vision!.player_a).toContain('2,1');
    expect(move.vision!.player_a).toEqual(visionByPlayer(game)!.player_a);

    // 视野没变的事件不携带 vision（前端沿用上一条）。
    const quiet = appendEvent(game, bus, 'round_start', { roundNumber: 1 });
    expect(quiet.vision).toBeUndefined();
  });

  it('declares all visible (null) at the reveal round, without repeating afterwards', () => {
    const { game } = makeGame({ fog: { vision: { ...FOG_VISION_DEFAULTS }, revealFromRound: 2 } });
    const bus = new EventBus();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    game.turn.roundNumber = 2;
    game.turn.turnNumber = 2;
    const reveal = appendEvent(game, bus, 'round_start', { roundNumber: 2 });
    expect(reveal.vision).toBeNull();
    const after = appendEvent(game, bus, 'income', { amount: 10 });
    expect(after.vision).toBeUndefined();
  });

  it('freezes null on game_over and exposes it to terminal public only', () => {
    const { game } = makeGame();
    const bus = new EventBus();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    appendEvent(game, bus, 'round_start', { roundNumber: 1 });
    endGame(game, bus, 'player_a', 'last_player_standing');
    const over = [...game.events].reverse().find(event => event.type === 'game_over')!;
    expect(over.vision).toBeNull();
    expect(projectEventForViewer(game, over, null)?.vision).toBeNull();
  });

  it('keeps vision out of player and in-progress public projections', () => {
    const { game } = makeGame();
    const bus = new EventBus();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3]]);
    const event = appendEvent(game, bus, 'round_start', { roundNumber: 1 });
    expect(event.vision).toBeTruthy();
    expect(projectEventForViewer(game, event, 'player_a')).not.toHaveProperty('vision');
    expect(projectEventForViewer(game, event, null)).not.toHaveProperty('vision');
    for (const projected of projectFogHistoryForViewer(game, 'player_a', 0)) {
      expect(projected).not.toHaveProperty('vision');
    }
  });

  // ---------------------------------------------------------------- 读档后基线自愈
  // recordFogVision 用 WeakMap<GameState, …> 记上一条事件的视野做增量；服务重启 / 从
  // runtime/store/<gameId>.json 读档后是新对象，WeakMap 为空 → 读档后第一条事件走
  // hadBaseline === false 分支发**全量快照**重建基线。这是设计允许的冗余，用测试写死。

  it('reloads from disk: the first event after reload re-broadcasts a full baseline that matches the pre-reload accumulation', async () => {
    const { game } = makeGame({}, 3);
    const bus = new EventBus();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3], ['player_c', -3, 0]]);
    const first = appendEvent(game, bus, 'round_start', { roundNumber: 1 });
    expect(Object.keys(first.vision!).sort()).toEqual(['player_a', 'player_b', 'player_c']);
    // 第 2 条：只移动 A，增量仅含 A（观战者累加后的全量 = first ∪ delta）。
    const scout = unitOf(game, 'player_a');
    scout.q = 2;
    scout.r = 1;
    const second = appendEvent(game, bus, 'move', {
      owner: 'player_a', unitId: scout.id, fromQ: 0, fromR: 0, toQ: 2, toR: 1,
    });
    expect(Object.keys(second.vision!)).toEqual(['player_a']);
    const accumulated: Record<string, string[]> = { ...first.vision!, ...second.vision };
    expect(accumulated.player_a).not.toEqual(first.vision!.player_a);
    const visionBeforeReload = visionByPlayer(game)!;

    const reloaded = await reloadThroughDisk(game);
    expect(reloaded.events.length).toBe(game.events.length);
    // 读档后第 3 条：WeakMap 为空 → 全量快照（含所有座位，而不是只含“变化”的座位）。
    const thirdBus = new EventBus();
    const third = appendEvent(reloaded, thirdBus, 'round_start', { roundNumber: 1 });
    expect(third.vision).not.toBeNull();
    expect(Object.keys(third.vision!).sort()).toEqual(['player_a', 'player_b', 'player_c']);
    // 基线重建正确：全量里每个座位都与读档前累加结果完全一致（没有因 WeakMap 丢失而漏座位/用旧格）。
    for (const id of ['player_a', 'player_b', 'player_c'] as PlayerId[]) {
      expect(third.vision![id]).toEqual(accumulated[id]);
      expect(third.vision![id]).toEqual(visionBeforeReload[id]);
    }
    // 原对象上 WeakMap 仍有基线（同一局、不同对象互不影响）。
    const originalNext = appendEvent(game, bus, 'round_start', { roundNumber: 1 });
    expect(originalNext.vision).toBeUndefined();
  });

  it('reloads from disk: an event with no vision change still re-broadcasts the full baseline (hadBaseline === false)', async () => {
    const { game } = makeGame({}, 3);
    const bus = new EventBus();
    placeUnits(game, [['player_a', 0, 0], ['player_b', 0, 3], ['player_c', -3, 0]]);
    appendEvent(game, bus, 'round_start', { roundNumber: 1 });
    const visionBeforeReload = visionByPlayer(game);
    const reloaded = await reloadThroughDisk(game);
    expect(visionByPlayer(reloaded)).toEqual(visionBeforeReload);
    // 不动任何单位：视野与读档前完全相同，但读档后第一条仍发全量（设计允许的冗余，勿被“优化”掉）。
    const third = appendEvent(reloaded, new EventBus(), 'income', { roundNumber: 1 });
    expect(third.vision).toEqual(visionBeforeReload);
    expect(Object.keys(third.vision!).sort()).toEqual(['player_a', 'player_b', 'player_c']);
    // 之后的无变化事件恢复为省略（基线已重建）。
    const fourth = appendEvent(reloaded, new EventBus(), 'income', { roundNumber: 1 });
    expect(fourth.vision).toBeUndefined();
  });
});

describe('dual-lanes fog variant', () => {
  it('starts in fog with default full-game vision and hides enemy scouts across the lanes', () => {
    loadMaps();
    try {
      const game = createLobby('fog-vision-dual-lanes', 'dual-lanes', {
        maxPlayers: 2, participate: true, playerName: 'A',
      }, 'fog');
      addLobbyPlayer(game, 'B');
      const started = startGame(game, new EventBus(), () => 0.42);
      expect(started.ok).toBe(true);
      expect(game.config.mode).toBe('fog');
      expect(game.config.balance.komi).toBeUndefined();
      expect(game.config.fog).toMatchObject({ vision: FOG_VISION_DEFAULTS, revealFromRound: null });
      expect(game.fog).toBeTruthy();
      expect(isFogRevealed(game)).toBe(false);
      expect(game.units).toEqual([]);

      // 零初始单位；在两条线的远端各放一名侦察兵，验证视野按阵营隐藏敌军。
      const hqA = game.headquarters.player_a!;
      const hqB = game.headquarters.player_b!;
      const aScout = createUnitFromConfig(
        game.config, 'player_a', 'scout', hqA.q + (hqA.q < 0 ? 1 : -1), hqA.r,
      );
      const bScout = createUnitFromConfig(
        game.config, 'player_b', 'scout', hqB.q + (hqB.q < 0 ? 1 : -1), hqB.r,
      );
      game.units.push(aScout, bScout);
      game.stateVersion = (game.stateVersion ?? 0) + 1;
      expect(unitsForViewer(game, 'player_a').map(unit => unit.id)).toEqual([aScout.id]);
      expect(unitsForViewer(game, 'player_b').map(unit => unit.id)).toEqual([bScout.id]);
      expect(visionByPlayer(game)!.player_a).not.toContain(`${bScout.q},${bScout.r}`);
      expect(visionByPlayer(game)!.player_b).not.toContain(`${aScout.q},${aScout.r}`);
    } finally {
      resetConfig();
    }
  });
});

describe('trench-run fog variant', () => {
  function startTrenchFog(): { game: GameState; west: PlayerId; east: PlayerId } {
    loadMaps();
    const game = createLobby(`fog-vision-trench-${unique++}`, 'trench-run', {
      maxPlayers: 2, participate: true, playerName: 'A',
    }, 'fog');
    addLobbyPlayer(game, 'B');
    const started = startGame(game, new EventBus(), () => 0.42);
    expect(started.ok).toBe(true);
    normalizeFogState(game);
    const west = game.turn.turnOrder.find(id => game.headquarters[id]?.q === -7)!;
    const east = game.turn.turnOrder.find(id => game.headquarters[id]?.q === 7)!;
    expect(west).toBeTruthy();
    expect(east).toBeTruthy();
    return { game, west, east };
  }

  function sortedKeys(cells: Iterable<string>): string[] {
    return [...cells].sort((a, b) => {
      const [aq, ar] = a.split(',').map(Number);
      const [bq, br] = b.split(',').map(Number);
      return aq - bq || ar - br;
    });
  }

  function mirror180(key: string): string {
    const [q, r] = key.split(',').map(Number);
    return `${-q},${-r}`;
  }

  /** 只留指定阵营的一名侦察兵在 (q,r)（其余单位阵亡、视野缓存失效），用于隔离单体视线断言。 */
  function singleScoutAt(game: GameState, owner: PlayerId, q: number, r: number): void {
    const own = game.units.filter(unit => unit.owner === owner);
    const scout = own[0]!;
    scout.type = 'scout';
    scout.q = q;
    scout.r = r;
    scout.alive = true;
    for (const unit of own.slice(1)) unit.alive = false;
    bump(game);
  }

  it('runs without artillery and cuts sight at blockers while water never blocks', () => {
    const { game, west, east } = startTrenchFog();
    try {
      expect(game.config.mode).toBe('fog');
      expect(game.artillery).toBeNull();
      expect(game.config.annihilation).toBeUndefined();
      expect(game.config.fog).toEqual({
        vision: { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 },
        revealFromRound: 18,
      });
      expect(isFogRevealed(game)).toBe(false);

      // 西侧长廊：(-8,3) → (-6,3) blocker → (-5,3)，blocker 本身可见、其后方格被切断。
      singleScoutAt(game, west, -8, 3);
      expect(isCellVisible(game, west, -7, 3)).toBe(true);
      expect(isCellVisible(game, west, -6, 3)).toBe(true);
      expect(isCellVisible(game, west, -5, 3)).toBe(false);
      expect(isCellVisible(game, west, -4, 3)).toBe(false);

      // 东侧 180° 镜像对称位置：(8,-3) → (6,-3) blocker → (5,-3)。
      singleScoutAt(game, east, 8, -3);
      expect(isCellVisible(game, east, 7, -3)).toBe(true);
      expect(isCellVisible(game, east, 6, -3)).toBe(true);
      expect(isCellVisible(game, east, 5, -3)).toBe(false);

      // 水域不挡视线：(-7,4) 侦察兵越过 (-6,4) 与水域 (-5,4) 仍能看到 (-4,4) / (-3,4)。
      singleScoutAt(game, west, -7, 4);
      expect(isCellVisible(game, west, -6, 4)).toBe(true);
      expect(isCellVisible(game, west, -5, 4)).toBe(true);
      expect(isCellVisible(game, west, -4, 4)).toBe(true);
      expect(isCellVisible(game, west, -3, 4)).toBe(true);
    } finally {
      resetConfig();
    }
  });

  it('gives mirrored starting and mirrored scout positions identical (180°-mirrored) vision', () => {
    const { game, west, east } = startTrenchFog();
    try {
      // 开局自带 2 步兵 + 1 重装，180° 镜像下两侧视野完全一致，且互不可见敌军。
      const westStart = visibleCellsFor(game, west);
      const eastStart = visibleCellsFor(game, east);
      expect(westStart.size).toBe(16);
      expect(sortedKeys([...westStart].map(mirror180))).toEqual(sortedKeys(eastStart));
      expect(unitsForViewer(game, west).filter(unit => unit.owner === east)).toEqual([]);
      expect(unitsForViewer(game, east).filter(unit => unit.owner === west)).toEqual([]);

      // 两侧各留一名侦察兵，摆在严格 180° 镜像的 (-8,3) / (8,-3)，视野集合互为 180° 镜像。
      const template = structuredClone(unitOf(game, west));
      for (const unit of game.units) unit.alive = false;
      const wScout = { ...template, id: 'w-scout', owner: west, type: 'scout' as UnitType, q: -8, r: 3, alive: true, hp: template.maxHp };
      const eScout = { ...template, id: 'e-scout', owner: east, type: 'scout' as UnitType, q: 8, r: -3, alive: true, hp: template.maxHp };
      game.units = [wScout, eScout];
      bump(game);

      const westVision = visibleCellsFor(game, west);
      const eastVision = visibleCellsFor(game, east);
      expect(westVision.size).toBeGreaterThan(0);
      expect(sortedKeys([...westVision].map(mirror180))).toEqual(sortedKeys(eastVision));
      expect(isCellVisible(game, west, 8, -3)).toBe(false);
      expect(unitsForViewer(game, west).map(unit => unit.id)).toEqual(['w-scout']);
      expect(unitsForViewer(game, east).map(unit => unit.id)).toEqual(['e-scout']);
    } finally {
      resetConfig();
    }
  });
});

describe('standoff fog variant', () => {
  function startStandoffFog(): { game: GameState; east: PlayerId; west: PlayerId } {
    loadMaps();
    const game = createLobby(`fog-vision-standoff-${unique++}`, 'standoff', {
      maxPlayers: 2, participate: true, playerName: 'A',
    }, 'fog');
    addLobbyPlayer(game, 'B');
    const started = startGame(game, new EventBus(), () => 0.42);
    expect(started.ok).toBe(true);
    normalizeFogState(game);
    const east = game.turn.turnOrder.find(id => game.headquarters[id]?.q === 5)!;
    const west = game.turn.turnOrder.find(id => game.headquarters[id]?.q === -5)!;
    expect(east).toBeTruthy();
    expect(west).toBeTruthy();
    return { game, east, west };
  }

  it('compresses vision for the radius-5 board so the opening is blind and the centre stays dark', () => {
    const { game, east, west } = startStandoffFog();
    try {
      expect(game.config.mode).toBe('fog');
      expect(game.artillery).toBeNull();
      expect(game.config.annihilation).toBeUndefined();
      expect(game.config.balance.komi).toBeUndefined();
      expect(game.config.fog).toEqual({
        vision: { scout: 3, ranger: 2, infantry: 2, support: 1, heavy: 1 },
        revealFromRound: 16,
      });
      expect(game.config.balance.maxTurns).toBe(18);
      // 按兵种读图覆盖值：侦察 3、游侠 2、步兵 2、支援 1、重装 1，总部仍只照亮 1 格。
      expect(visionRadius(game, { kind: 'unit', type: 'scout' })).toBe(3);
      expect(visionRadius(game, { kind: 'unit', type: 'ranger' })).toBe(2);
      expect(visionRadius(game, { kind: 'unit', type: 'infantry' })).toBe(2);
      expect(visionRadius(game, { kind: 'unit', type: 'support' })).toBe(1);
      expect(visionRadius(game, { kind: 'unit', type: 'heavy' })).toBe(1);
      expect(visionRadius(game, { kind: 'headquarters' })).toBe(1);

      // 开局（HQ + 2 步兵 + 1 侦察）两侧各看 21 格、互为 180° 镜像，中心 (0,0) 不在任一侧视野内，
      // 敌军一个都看不见——默认视野（侦察 4）下侦察开局就能望到中心，这里不会。
      const eastStart = visibleCellsFor(game, east);
      const westStart = visibleCellsFor(game, west);
      expect(eastStart.size).toBe(21);
      const mirror = (key: string) => {
        const [q, r] = key.split(',').map(Number);
        return `${-q},${-r}`;
      };
      expect([...eastStart].map(mirror).sort()).toEqual([...westStart].sort());
      expect(eastStart.has('0,0')).toBe(false);
      expect(westStart.has('0,0')).toBe(false);
      expect(unitsForViewer(game, east).filter(unit => unit.owner === west)).toEqual([]);
      expect(unitsForViewer(game, west).filter(unit => unit.owner === east)).toEqual([]);
      expect(game.fog!.lastSeen[east]).toEqual({});

      // 揭雾边界：第 15 轮仍有迷雾，第 16 轮起玩家投影 revealed 并返回全量单位。
      game.turn.roundNumber = 15;
      expect(isFogRevealed(game)).toBe(false);
      expect(fogProjectionFor(game, east).revealed).toBe(false);
      game.turn.roundNumber = 16;
      expect(isFogRevealed(game)).toBe(true);
      expect(fogProjectionFor(game, east).revealed).toBe(true);
      expect(unitsForViewer(game, east).filter(unit => unit.owner === west)).toHaveLength(3);
      game.turn.roundNumber = 1;

      // 中央轴线通透：侦察兵在 (4,0) 沿轴能看到 3 格外的 (1,0) 与侧翼 2 格的 (2,1)，
      // 但看不到第 4 格的中心 (0,0) 与侧翼 4 格的 (0,1)。
      const template = structuredClone(unitOf(game, east));
      for (const unit of game.units) unit.alive = false;
      const scout = { ...template, id: 'axis-scout', owner: east, type: 'scout' as UnitType, q: 4, r: 0, alive: true, hp: template.maxHp };
      game.units = [scout];
      bump(game);
      expect(isCellVisible(game, east, 1, 0)).toBe(true);
      expect(isCellVisible(game, east, 2, 1)).toBe(true);
      expect(isCellVisible(game, east, 0, 0)).toBe(false);
      expect(isCellVisible(game, east, 0, 1)).toBe(false);

      // 边缘阻挡切断相邻角落之间的视线：(5,0) → (5,-1) → blocker (5,-2) → (5,-3) 被挡；
      // 阻挡格本身可见，其后方格不可见。
      scout.q = 5;
      bump(game);
      expect(isCellVisible(game, east, 5, -1)).toBe(true);
      expect(isCellVisible(game, east, 5, -2)).toBe(true);
      expect(isCellVisible(game, east, 5, -3)).toBe(false);
    } finally {
      resetConfig();
    }
  });
});
