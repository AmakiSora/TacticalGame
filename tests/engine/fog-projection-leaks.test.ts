// 审计第 3、4、5 条回归：迷雾事件投影旁路。
// - unit_death 对第三方保留 killer；
// - wait 对所有人公开、step/actionsUsed/actionsRemaining 泄露对手队列位置；
// - 隐藏攻击保留 locked、隐藏爆破保留 owner。
// 口径：非行动者本人的投影统一剥离 step 三件套；wait 只给本人；
// 本人视角、原始事件（回放/观战全量）不变。
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../src/events/bus.js';
import { addLobbyPlayer, createLobbyWithConfig } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { appendEvent } from '../../src/engine/events.js';
import { resolveRoundSteps } from '../../src/engine/simultaneousResolve.js';
import {
  FOG_VISION_DEFAULTS, normalizeFogState, projectEventForViewer, updateFogMemory, visibleCellsFor,
} from '../../src/engine/fog.js';
import { hexRange } from '../../src/engine/hex.js';
import type {
  GameState, MapConfig, PendingAction, PlayerId, SpawnSlotConfig, Unit, UnitType,
} from '../../src/types.js';
import type { MapConfig as LoaderMapConfig, UnitSpec } from '../../src/config/loader.js';

const UNIT_SPECS: Record<UnitType, UnitSpec> = {
  infantry: { hp: 90, attack: 30, defense: 5, moveRange: 2, attackRange: 2, cost: 50, canCapture: true },
  scout: { hp: 60, attack: 15, defense: 4, moveRange: 3, attackRange: 1, cost: 40, canCapture: true },
  heavy: { hp: 140, attack: 40, defense: 8, moveRange: 2, attackRange: 1, cost: 100, canCapture: false },
  ranger: { hp: 68, attack: 38, defense: 3, moveRange: 2, attackRange: 3, cost: 80, canCapture: false, attackLock: true },
  support: { hp: 76, attack: 10, defense: 5, moveRange: 2, attackRange: 2, cost: 68, canCapture: false, healPower: 20, healRange: 2 },
};

function testConfig(): LoaderMapConfig {
  const slots: SpawnSlotConfig[] = [
    { id: 's1', headquarters: { q: 5, r: 0 }, startingUnits: [{ type: 'scout', q: 4, r: 0 }] },
    { id: 's2', headquarters: { q: -5, r: 0 }, startingUnits: [{ type: 'scout', q: -4, r: 0 }] },
    { id: 's3', headquarters: { q: 0, r: 5 }, startingUnits: [{ type: 'scout', q: 0, r: 4 }] },
  ];
  return {
    mode: 'fog',
    name: 'Fog Leak Test',
    description: 'fog projection leak test map',
    grid: 'hex',
    orientation: 'pointy',
    radius: 6,
    playableCells: hexRange({ q: 0, r: 0 }, 6),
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
      adjudicationWeights: { enemyHqDamage: 0, ownHqHp: 0, controlPoint: 0, armyValue: 0, supplies: 0 },
      controlPointTypes: {
        supply: { income: 0, deployDiscount: 0, repairAmount: 0 },
        forward_base: { income: 0, deployDiscount: 0, repairAmount: 0 },
        repair: { income: 0, deployDiscount: 0, repairAmount: 0 },
      },
    },
  } as LoaderMapConfig;
}

let unique = 0;
function makeGame(): GameState {
  const game = createLobbyWithConfig(`fog-leak-${unique++}`, 'fog-leak-test', testConfig() as MapConfig, {
    maxPlayers: 3, participate: true, playerName: 'A',
  });
  addLobbyPlayer(game, 'B');
  addLobbyPlayer(game, 'C');
  expect(startGame(game, new EventBus(), () => 0.42).ok).toBe(true);
  normalizeFogState(game);
  return game;
}

function unitOf(game: GameState, owner: PlayerId): Unit {
  const unit = game.units.find(candidate => candidate.owner === owner && candidate.alive);
  expect(unit).toBeTruthy();
  return unit!;
}

function retype(game: GameState, unit: Unit, type: UnitType): void {
  const spec = game.config.units[type]!;
  unit.type = type;
  unit.maxHp = spec.hp;
  unit.hp = spec.hp;
  unit.attack = spec.attack;
  unit.defense = spec.defense;
  unit.moveRange = spec.moveRange;
  unit.attackRange = spec.attackRange;
  unit.cost = spec.cost;
  unit.canCapture = spec.canCapture;
  if (spec.healPower !== undefined) unit.healPower = spec.healPower;
  else delete unit.healPower;
}

function place(unit: Unit, q: number, r: number): void {
  unit.q = q;
  unit.r = r;
}

function bump(game: GameState): void {
  game.stateVersion = (game.stateVersion ?? 0) + 1;
}

function clearMemory(game: GameState): void {
  for (const id of game.turn.turnOrder) {
    if (game.fog) game.fog.lastSeen[id] = {};
  }
  updateFogMemory(game);
}

function queuesFor(
  game: GameState,
  actions: Partial<Record<PlayerId, PendingAction[]>>,
): Map<PlayerId, PendingAction[]> {
  return new Map(game.turn.turnOrder.map(id => [id, actions[id] ?? []]));
}

const QUEUE_FIELDS = ['step', 'actionsUsed', 'actionsRemaining'] as const;

function expectNoQueueFields(payload: Record<string, unknown>): void {
  for (const field of QUEUE_FIELDS) expect(payload).not.toHaveProperty(field);
}

describe('fog projection leaks (audit #3/#4/#5)', () => {
  it('hides killer, locked and queue position from a third party who sees the death cell', () => {
    const game = makeGame();
    const bus = new EventBus();
    const a = unitOf(game, 'player_a');
    const b = unitOf(game, 'player_b');
    const c = unitOf(game, 'player_c');
    retype(game, a, 'ranger');
    retype(game, b, 'heavy');
    retype(game, c, 'infantry');
    b.hp = 5;
    // A 在 (-3,0) 锁射 (0,0) 的 B；C 在 (2,0) 视野 2 看得见死亡格、看不见 A。
    place(a, -3, 0);
    place(b, 0, 0);
    place(c, 2, 0);
    bump(game);
    clearMemory(game);
    expect(visibleCellsFor(game, 'player_c').has('0,0')).toBe(true);
    expect(visibleCellsFor(game, 'player_c').has('-3,0')).toBe(false);

    // 第 1 步 wait、第 2 步锁射击杀：wait 与 step 都不得泄露给 B/C/public。
    resolveRoundSteps(game, bus, game.turn.turnOrder, queuesFor(game, {
      player_a: [
        { id: 'a-wait', type: 'wait' },
        { id: 'a-attack', type: 'attack', attackerId: a.id, q: 0, r: 0 },
      ],
    }));

    const wait = game.events.find(e => e.type === 'wait')!;
    const hit = [...game.events].reverse().find(e => e.type === 'attack')!;
    const death = [...game.events].reverse().find(e => e.type === 'unit_death')!;
    // 原始事件全量不变（回放/观战）。
    expect(hit.payload).toMatchObject({ locked: true, step: 2, actionsUsed: 2 });
    expect(death.payload).toMatchObject({ killer: 'player_a', step: 2 });

    // wait 只给本人。
    expect(projectEventForViewer(game, wait, 'player_a')!.payload).toMatchObject({ step: 1, actionsUsed: 1 });
    expect(projectEventForViewer(game, wait, 'player_b')).toBeNull();
    expect(projectEventForViewer(game, wait, 'player_c')).toBeNull();
    expect(projectEventForViewer(game, wait, null)).toBeNull();

    // 第三方 C：看得见命中/死亡格，但拿不到攻击者身份、locked、killer 与队列位置。
    const hitForC = projectEventForViewer(game, hit, 'player_c')!;
    expect(hitForC).not.toBeNull();
    expect(hitForC.payload).toMatchObject({ hit: true, q: 0, r: 0 });
    for (const field of ['attackerId', 'owner', 'aimQ', 'aimR', 'shape', 'locked', 'actionId']) {
      expect(hitForC.payload).not.toHaveProperty(field);
    }
    expectNoQueueFields(hitForC.payload);
    const deathForC = projectEventForViewer(game, death, 'player_c')!;
    expect(deathForC).not.toBeNull();
    expect(deathForC.payload).toMatchObject({ unitId: b.id, owner: 'player_b', cause: 'attack' });
    expect(deathForC.payload).not.toHaveProperty('killer');
    expectNoQueueFields(deathForC.payload);

    // 被攻击者 B：保留攻击者身份与 killer（交火揭示），但不拿 A 的队列位置。
    const hitForB = projectEventForViewer(game, hit, 'player_b')!;
    expect(hitForB.payload.attackerId).toBe(a.id);
    expect(hitForB.payload.locked).toBe(true);
    expectNoQueueFields(hitForB.payload);
    const deathForB = projectEventForViewer(game, death, 'player_b')!;
    expect(deathForB.payload.killer).toBe('player_a');
    expectNoQueueFields(deathForB.payload);

    // 行动者 A 本人全量；匿名 public 两条都拿不到。
    expect(projectEventForViewer(game, hit, 'player_a')!.payload).toMatchObject({ locked: true, step: 2 });
    expect(projectEventForViewer(game, death, 'player_a')!.payload).toMatchObject({ killer: 'player_a', step: 2 });
    expect(projectEventForViewer(game, hit, null)).toBeNull();
    expect(projectEventForViewer(game, death, null)).toBeNull();
  });

  it('strips queue fields from move/deploy/heal/demolish and owner from a hidden demolish', () => {
    const game = makeGame();
    const bus = new EventBus();
    const a = unitOf(game, 'player_a');
    const c = unitOf(game, 'player_c');
    retype(game, a, 'heavy');
    retype(game, c, 'infantry');
    // A 在 (-1,0)：C（(2,0)，视野 2）看得见 (0,0)、看不见 A。
    place(a, -1, 0);
    place(c, 2, 0);
    bump(game);
    clearMemory(game);
    expect(visibleCellsFor(game, 'player_c').has('0,0')).toBe(true);
    expect(visibleCellsFor(game, 'player_c').has('-1,0')).toBe(false);

    const queue = { step: 3, actionsUsed: 3, actionsRemaining: 3 };
    const move = appendEvent(game, bus, 'move', {
      actionId: 'm1', owner: 'player_a', unitId: a.id, fromQ: -1, fromR: 0, toQ: 0, toR: 0, ...queue,
    });
    const deploy = appendEvent(game, bus, 'deploy', {
      actionId: 'd1', owner: 'player_a', unitId: a.id, unitType: 'heavy', q: 0, r: 0, ...queue,
    });
    const heal = appendEvent(game, bus, 'heal', {
      actionId: 'h1', owner: 'player_a', supportId: a.id, targetId: c.id, q: 2, r: 0,
      amount: 5, targetHp: 50, ...queue,
    });
    const demolish = appendEvent(game, bus, 'demolish', {
      actionId: 'x1', owner: 'player_a', unitId: a.id, q: 0, r: 0,
      fromTerrain: 'blocker', toTerrain: 'plain', ...queue,
    });

    for (const event of [move, deploy, heal, demolish]) {
      const forC = projectEventForViewer(game, event, 'player_c')!;
      expect(forC, event.type).not.toBeNull();
      expectNoQueueFields(forC.payload);
      // 本人保留队列字段；匿名拿不到行动事件。
      expect(projectEventForViewer(game, event, 'player_a')!.payload).toMatchObject(queue);
      expect(projectEventForViewer(game, event, null)).toBeNull();
    }
    // 隐藏爆破者：owner/unitId/actionId 一并剥离，地形结果保留。
    const demolishForC = projectEventForViewer(game, demolish, 'player_c')!;
    expect(demolishForC.payload).toMatchObject({ q: 0, r: 0, toTerrain: 'plain' });
    for (const field of ['owner', 'unitId', 'actionId']) {
      expect(demolishForC.payload).not.toHaveProperty(field);
    }
    // 隐藏治疗者同理（既有脱敏 + actionId）。
    const healForC = projectEventForViewer(game, heal, 'player_c')!;
    for (const field of ['owner', 'supportId', 'actionId']) {
      expect(healForC.payload).not.toHaveProperty(field);
    }
  });

  it('strips locked and queue fields from a hidden HQ attack for third parties and public', () => {
    const game = makeGame();
    const bus = new EventBus();
    const a = unitOf(game, 'player_a');
    const c = unitOf(game, 'player_c');
    retype(game, a, 'ranger');
    retype(game, c, 'infantry');
    place(a, -3, 0);
    place(c, 2, 0);
    bump(game);
    clearMemory(game);
    const hqB = game.headquarters.player_b!;

    const hit = appendEvent(game, bus, 'attack', {
      actionId: 'hq1', owner: 'player_a', attackerId: a.id,
      q: hqB.q, r: hqB.r, hit: true, aimQ: hqB.q, aimR: hqB.r, shape: 'single',
      locked: true, targetId: hqB.id, targetKind: 'headquarters',
      damage: 10, actualDamage: 10, targetHp: 90,
      step: 4, actionsUsed: 4, actionsRemaining: 2,
    });

    for (const viewer of ['player_c', null] as const) {
      const projected = projectEventForViewer(game, hit, viewer)!;
      expect(projected).not.toBeNull();
      expect(projected.payload).toMatchObject({ hit: true, targetId: hqB.id, targetKind: 'headquarters' });
      for (const field of ['attackerId', 'owner', 'aimQ', 'aimR', 'shape', 'locked', 'actionId']) {
        expect(projected.payload).not.toHaveProperty(field);
      }
      expectNoQueueFields(projected.payload);
    }
    // 总部主人保留攻击者身份，但不拿队列位置；攻击者本人全量。
    const forB = projectEventForViewer(game, hit, 'player_b')!;
    expect(forB.payload.attackerId).toBe(a.id);
    expectNoQueueFields(forB.payload);
    expect(projectEventForViewer(game, hit, 'player_a')!.payload)
      .toMatchObject({ locked: true, step: 4, actionsUsed: 4 });
  });

  it('re-sanitizes legacy frozen fogViews that were stored before the redaction fix', () => {
    const game = makeGame();
    const bus = new EventBus();
    const a = unitOf(game, 'player_a');
    const b = unitOf(game, 'player_b');
    const c = unitOf(game, 'player_c');
    retype(game, a, 'ranger');
    retype(game, b, 'heavy');
    retype(game, c, 'infantry');
    place(a, -3, 0);
    place(b, 0, 0);
    place(c, 2, 0);
    bump(game);
    clearMemory(game);

    // 旧版本的错误固化载荷：隐藏攻击者已删 attackerId/owner，却仍有 locked/actionId/step 三件套。
    const hit = appendEvent(game, bus, 'attack', {
      actionId: 'old-hit', owner: 'player_a', attackerId: a.id, q: 0, r: 0, hit: true,
      aimQ: 0, aimR: 0, shape: 'single', locked: true, targetId: b.id, targetKind: 'unit',
      damage: 10, actualDamage: 10, targetHp: 1, step: 2, actionsUsed: 2, actionsRemaining: 1,
    });
    hit.fogViews!.player_c = {
      hit: true, q: 0, r: 0, targetId: b.id, targetKind: 'unit',
      damage: 10, actualDamage: 10, targetHp: 1,
      locked: true, actionId: 'old-hit', step: 2, actionsUsed: 2, actionsRemaining: 1,
    };
    const hitForC = projectEventForViewer(game, hit, 'player_c')!;
    expect(hitForC.payload).toMatchObject({ hit: true, q: 0, r: 0, targetId: b.id });
    for (const field of ['locked', 'actionId', 'step', 'actionsUsed', 'actionsRemaining']) {
      expect(hitForC.payload).not.toHaveProperty(field);
    }

    // 旧版 unit_death 对看得见死亡格的第三方保留了 killer。
    const death = appendEvent(game, bus, 'unit_death', {
      unitId: b.id, owner: 'player_b', type: 'heavy', q: 0, r: 0, cause: 'attack',
      killer: 'player_a', step: 2, actionsUsed: 2, actionsRemaining: 1,
    });
    death.fogViews!.player_c = {
      ...(death.fogViews!.player_c as Record<string, unknown>),
      killer: 'player_a', step: 2, actionsUsed: 2, actionsRemaining: 1,
    };
    const deathForC = projectEventForViewer(game, death, 'player_c')!;
    expect(deathForC.payload).toMatchObject({ unitId: b.id, owner: 'player_b', cause: 'attack' });
    for (const field of ['killer', 'step', 'actionsUsed', 'actionsRemaining']) {
      expect(deathForC.payload).not.toHaveProperty(field);
    }

    // 旧版隐藏爆破保留了 owner/actionId；旧版 wait 对所有人公开。
    const demolish = appendEvent(game, bus, 'demolish', {
      actionId: 'old-demolish', owner: 'player_a', unitId: a.id, q: 0, r: 0,
      fromTerrain: 'blocker', toTerrain: 'plain', step: 3, actionsUsed: 3, actionsRemaining: 1,
    });
    demolish.fogViews!.player_c = {
      q: 0, r: 0, fromTerrain: 'blocker', toTerrain: 'plain',
      owner: 'player_a', actionId: 'old-demolish', step: 3, actionsUsed: 3, actionsRemaining: 1,
    };
    const demolishForC = projectEventForViewer(game, demolish, 'player_c')!;
    expect(demolishForC.payload).toMatchObject({ q: 0, r: 0, toTerrain: 'plain' });
    for (const field of ['owner', 'actionId', 'step', 'actionsUsed', 'actionsRemaining']) {
      expect(demolishForC.payload).not.toHaveProperty(field);
    }
    const wait = appendEvent(game, bus, 'wait', {
      owner: 'player_a', actionId: 'old-wait', step: 1, actionsUsed: 1, actionsRemaining: 5,
    });
    wait.fogViews!.player_c = {
      owner: 'player_a', actionId: 'old-wait', step: 1, actionsUsed: 1, actionsRemaining: 5,
    };
    expect(projectEventForViewer(game, wait, 'player_c')).toBeNull();
  });
});
