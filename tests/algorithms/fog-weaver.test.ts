import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import fogWeaver from '../../algorithms/builtin/fog-weaver.mjs';

function board(radius = 5) {
  const cells = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = -radius; r <= radius; r++) {
      if (Math.abs(q + r) <= radius) cells.push({ q, r, terrain: 'plain' });
    }
  }
  return cells;
}

function baseGame(overrides = {}) {
  const cells = board(5);
  const config = {
    mode: 'fog',
    units: {
      scout: { hp: 60, attack: 15, defense: 4, moveRange: 2, attackRange: 1, cost: 42, canCapture: true },
      infantry: { hp: 75, attack: 18, defense: 6, moveRange: 2, attackRange: 1, cost: 60, canCapture: true, attackShape: { type: 'line', length: 2 } },
      ranger: { hp: 68, attack: 22, defense: 5, moveRange: 2, attackRange: 3, cost: 95, canCapture: false },
      support: { hp: 65, attack: 5, defense: 5, moveRange: 2, attackRange: 1, healPower: 18, healRange: 2, cost: 85, canCapture: false },
      heavy: { hp: 120, attack: 25, defense: 12, moveRange: 1, attackRange: 1, cost: 110, canCapture: false },
    },
    balance: {
      actionsPerTurn: 6, attacksPerUnit: 1, minimumDamage: 1, deployFromHq: true,
      controlPointTypes: { supply: { income: 3, canDeploy: false }, forward_base: { income: 2, canDeploy: true, deployDiscount: 8 }, repair: { repairAmount: 8, canDeploy: false } },
    },
    fog: { vision: { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 }, revealFromRound: null },
  };
  const defaults = {
    id: 'synthetic-game', mapId: 'synthetic', phase: 'active', winner: null,
    cells,
    map: { cells, terrainCells: [] },
    units: [
      { id: 's1', owner: 'player_a', type: 'scout', q: 0, r: 0, hp: 60, maxHp: 60, attack: 15, defense: 4, moveRange: 2, attackRange: 1, canCapture: true, alive: true },
    ],
    headquarters: {
      player_a: { id: 'hq-a', owner: 'player_a', q: -4, r: 0, hp: 180, alive: true },
      player_b: { id: 'hq-b', owner: 'player_b', q: 4, r: 0, hp: 180, alive: true },
    },
    controlPoints: [{ id: 'cp1', q: 0, r: 2, owner: null, kind: 'supply' }],
    players: { player_a: { status: 'active' }, player_b: { status: 'active' } },
    resources: { player_a: { supplies: 0 }, player_b: { supplies: 0 } },
    turn: { roundNumber: 1, turnNumber: 1, currentPlayerId: null, currentOwner: null },
    config,
    plan: { myQueue: [], committed: [] },
    fog: { enabled: true, revealed: false, visibleCells: ['0,0'], lastSeen: [] },
  };
  const game = { ...defaults, ...overrides };
  game.config = overrides.config ?? config;
  game.plan = overrides.plan ?? defaults.plan;
  game.fog = overrides.fog ?? defaults.fog;
  game.players = overrides.players ?? defaults.players;
  return game;
}

const owner = 'player_a';

test('只在 fog、active、有效座位、未提交且还有 AP 时行动', () => {
  const game = baseGame();
  assert.equal(fogWeaver.decide(game, {}, {}), null);
  assert.equal(fogWeaver.decide({ ...game, config: { ...game.config, mode: 'standard' } }, {}, { owner }), null);
  assert.equal(fogWeaver.decide({ ...game, phase: 'lobby' }, {}, { owner }), null);
  assert.equal(fogWeaver.decide({ ...game, players: { player_a: { status: 'eliminated' } } }, {}, { owner }), null);
  assert.equal(fogWeaver.decide({ ...game, plan: { myQueue: [], committed: [owner] } }, {}, { owner }), null);
  const full = Array.from({ length: 6 }, (_, i) => ({ id: `w${i}`, type: 'wait' }));
  assert.equal(fogWeaver.decide({ ...game, plan: { myQueue: full, committed: [] } }, {}, { owner }), null);
});

test('对视野内敌军生成合法的格子攻击', () => {
  const game = baseGame({
    units: [
      { id: 'r1', owner, type: 'ranger', q: 0, r: 0, hp: 68, maxHp: 68, attack: 22, defense: 5, moveRange: 2, attackRange: 3, alive: true },
      { id: 'e1', owner: 'player_b', type: 'infantry', q: 2, r: 0, hp: 25, maxHp: 75, attack: 18, defense: 6, moveRange: 2, attackRange: 1, alive: true },
    ],
    fog: { enabled: true, revealed: false, visibleCells: ['0,0', '1,0', '2,0'], lastSeen: [] },
  });
  const action = fogWeaver.decide(game, {}, { owner });
  assert.equal(action?.type, 'attack');
  assert.equal(action.payload.attackerId, 'r1');
  assert.deepEqual({ q: action.payload.q, r: action.payload.r }, { q: 2, r: 0 });
});

test('队列投影支持 move → attack 的跨步联合计划', () => {
  const units = [
    { id: 's2', owner, type: 'scout', q: 0, r: 0, hp: 60, maxHp: 60, attack: 15, defense: 4, moveRange: 2, attackRange: 1, canCapture: false, alive: true },
    { id: 'e2', owner: 'player_b', type: 'infantry', q: 3, r: 0, hp: 70, maxHp: 75, attack: 0, defense: 2, moveRange: 0, attackRange: 0, alive: true },
  ];
  const game = baseGame({ units, headquarters: {}, controlPoints: [], fog: { enabled: true, revealed: false, visibleCells: ['0,0', '3,0'], lastSeen: [] } });
  const first = fogWeaver.decide(game, {}, { owner });
  assert.equal(first?.type, 'move');
  const queued = { ...game, plan: { myQueue: [{ type: 'move', unitId: first.payload.unitId, q: first.payload.q, r: first.payload.r }], committed: [] } };
  const second = fogWeaver.decide(queued, {}, { owner });
  assert.equal(second?.type, 'attack');
  assert.equal(second.payload.attackerId, 's2');
  assert.deepEqual({ q: second.payload.q, r: second.payload.r }, { q: 3, r: 0 });
});

test('残影按概率位置建模并可用于盲射；过期和揭雾残影不参与决策', () => {
  const units = [{ id: 's3', owner, type: 'scout', q: 0, r: 0, hp: 60, maxHp: 60, attack: 15, defense: 4, moveRange: 0, attackRange: 1, canCapture: false, alive: true }];
  const base = baseGame({ units, headquarters: {}, controlPoints: [], fog: {
    enabled: true, revealed: false, visibleCells: ['0,0'],
    lastSeen: [{ unitId: 'ghost-1', owner: 'player_b', type: 'infantry', q: 1, r: 0, hp: 50, maxHp: 75, seenRound: 1 }],
  } });
  const shot = fogWeaver.decide(base, {}, { owner });
  assert.equal(shot?.type, 'attack');
  assert.equal(shot.payload.attackerId, 's3');

  const old = { ...base, turn: { roundNumber: 3 }, fog: { ...base.fog, lastSeen: [{ ...base.fog.lastSeen[0], seenRound: 1 }] } };
  assert.equal(fogWeaver.decide(old, {}, { owner }), null);
  const revealed = { ...base, fog: { ...base.fog, revealed: true } };
  assert.equal(fogWeaver.decide(revealed, {}, { owner }), null);
});

test('遵守每单位每轮攻击次数和已提交队列的行动点占用', () => {
  const game = baseGame({
    units: [
      { id: 's4', owner, type: 'scout', q: 0, r: 0, hp: 60, maxHp: 60, attack: 15, defense: 4, moveRange: 0, attackRange: 1, canCapture: false, alive: true },
      { id: 'e4', owner: 'player_b', type: 'infantry', q: 1, r: 0, hp: 60, maxHp: 75, attack: 0, defense: 5, moveRange: 0, attackRange: 0, alive: true },
    ],
    headquarters: {}, controlPoints: [],
    fog: { enabled: true, revealed: false, visibleCells: ['0,0', '1,0'], lastSeen: [] },
    plan: { myQueue: [{ type: 'attack', attackerId: 's4', q: 1, r: 0 }], committed: [] },
  });
  assert.equal(fogWeaver.decide(game, {}, { owner }), null);
});

test('不读取投影之外的附加状态字段', async () => {
  const source = await readFile(new URL('../../algorithms/builtin/fog-weaver.mjs', import.meta.url), 'utf8');
  for (const forbidden of ['unitsForViewer', 'fullState', 'spectatorState', 'spectatorToken', 'rngState', 'hiddenUnits', 'opponentQueue']) {
    assert.equal(source.includes(forbidden), false, `forbidden reference: ${forbidden}`);
  }
  const game = baseGame({
    units: [{ id: 's5', owner, type: 'scout', q: 0, r: 0, hp: 60, maxHp: 60, attack: 0, defense: 4, moveRange: 0, attackRange: 0, alive: true }],
    headquarters: {}, controlPoints: [],
    fog: { enabled: true, revealed: false, visibleCells: ['0,0'], lastSeen: [] },
    privateSnapshot: { units: [{ id: 'hidden', owner: 'player_b', q: 1, r: 0 }] },
  });
  assert.equal(fogWeaver.decide(game, {}, { owner }), null);
});


test('开局无己方单位时仍能从总部部署', () => {
  const game = baseGame({
    units: [], controlPoints: [],
    resources: { player_a: { supplies: 208 }, player_b: { supplies: 208 } },
    fog: { enabled: true, revealed: false, visibleCells: [], lastSeen: [] },
  });
  const action = fogWeaver.decide(game, {}, { owner });
  assert.equal(action?.type, 'deploy');
  assert.equal(action.payload.fromId, 'hq-a');
});

test('同观察旋转 120° 后，首步动作按同样方向旋转', () => {
  const rotate = pos => ({ q: -pos.q - pos.r, r: pos.q });
  const source = baseGame({ id: 'symmetry-source', units: [
    { id: 'sym-scout', owner, type: 'scout', q: 0, r: 0, hp: 60, maxHp: 60, attack: 15, defense: 4, moveRange: 2, attackRange: 1, canCapture: true, alive: true },
  ], fog: { enabled: true, revealed: false, visibleCells: ['0,0'], lastSeen: [] } });
  const transformed = structuredClone(source);
  transformed.id = 'symmetry-rotated';
  transformed.cells = transformed.cells.map(cell => ({ ...cell, ...rotate(cell) }));
  transformed.map.cells = transformed.map.cells.map(cell => ({ ...cell, ...rotate(cell) }));
  transformed.units = transformed.units.map(unit => ({ ...unit, ...rotate(unit) }));
  transformed.headquarters = Object.fromEntries(Object.entries(transformed.headquarters).map(([id, hq]) => [id, { ...hq, ...rotate(hq) }]));
  transformed.controlPoints = transformed.controlPoints.map(point => ({ ...point, ...rotate(point) }));
  transformed.fog.visibleCells = transformed.fog.visibleCells.map(value => {
    const [q, r] = value.split(',').map(Number);
    const next = rotate({ q, r });
    return `${next.q},${next.r}`;
  });
  const first = fogWeaver.decide(source, {}, { owner });
  const second = fogWeaver.decide(transformed, {}, { owner });
  assert.equal(first?.type, second?.type);
  assert.equal(first?.payload.unitId, second?.payload.unitId);
  assert.deepEqual(rotate({ q: first.payload.q, r: first.payload.r }), { q: second.payload.q, r: second.payload.r });
});

test('支持兵种使用当前配置的 healRange 与 healShape 治疗己方伤员', () => {
  const game = baseGame({
    units: [
      { id: 'medic', owner, type: 'support', q: 0, r: 0, hp: 65, maxHp: 65, attack: 5, defense: 5, moveRange: 0, attackRange: 2, healPower: 18, healRange: 2, alive: true },
      { id: 'wounded', owner, type: 'infantry', q: 1, r: 0, hp: 18, maxHp: 75, attack: 18, defense: 6, moveRange: 0, attackRange: 1, alive: true },
    ],
    headquarters: {}, controlPoints: [], resources: { player_a: { supplies: 0 } },
    fog: { enabled: true, revealed: false, visibleCells: ['0,0', '1,0'], lastSeen: [] },
  });
  const action = fogWeaver.decide(game, {}, { owner });
  assert.equal(action?.type, 'heal');
  assert.equal(action.payload.supportId, 'medic');
  assert.deepEqual({ q: action.payload.q, r: action.payload.r }, { q: 1, r: 0 });
});

test('line 攻击只接受配置射线上的瞄准格', () => {
  const game = baseGame({
    units: [
      { id: 'line-unit', owner, type: 'infantry', q: 0, r: 0, hp: 75, maxHp: 75, attack: 18, defense: 6, moveRange: 0, attackRange: 2, alive: true },
      { id: 'line-target', owner: 'player_b', type: 'infantry', q: 2, r: 0, hp: 28, maxHp: 75, attack: 0, defense: 6, moveRange: 0, attackRange: 0, alive: true },
    ],
    headquarters: {}, controlPoints: [],
    fog: { enabled: true, revealed: false, visibleCells: ['0,0', '2,0'], lastSeen: [] },
  });
  const action = fogWeaver.decide(game, {}, { owner });
  assert.equal(action?.type, 'attack');
  assert.deepEqual({ q: action.payload.q, r: action.payload.r }, { q: 2, r: 0 });
});

test('terrain-only BFS 不会穿越水格', () => {
  const cells = [
    { q: 0, r: 0, terrain: 'plain' },
    { q: 1, r: 0, terrain: 'water' },
    { q: 2, r: 0, terrain: 'plain' },
  ];
  const game = baseGame({
    cells, map: { cells, terrainCells: [] },
    units: [{ id: 'path-scout', owner, type: 'scout', q: 0, r: 0, hp: 60, maxHp: 60, attack: 0, defense: 4, moveRange: 3, attackRange: 0, canCapture: true, alive: true }],
    headquarters: {}, controlPoints: [{ id: 'far-cp', q: 2, r: 0, owner: null, kind: 'supply' }],
    resources: { player_a: { supplies: 0 } },
    fog: { enabled: true, revealed: false, visibleCells: ['0,0'], lastSeen: [] },
  });
  assert.equal(fogWeaver.decide(game, {}, { owner }), null);
});


test('六人雾战对局按独立对手建模，且不读取未投影的隐藏阵营单位', () => {
  const cells = board(5);
  const hq = {
    player_a: { id: 'hq-a', owner: 'player_a', q: 5, r: 0, hp: 200, alive: true },
    player_b: { id: 'hq-b', owner: 'player_b', q: 0, r: 5, hp: 200, alive: true },
    player_c: { id: 'hq-c', owner: 'player_c', q: -5, r: 5, hp: 200, alive: true },
    player_d: { id: 'hq-d', owner: 'player_d', q: -5, r: 0, hp: 200, alive: true },
    player_e: { id: 'hq-e', owner: 'player_e', q: 0, r: -5, hp: 200, alive: true },
    player_f: { id: 'hq-f', owner: 'player_f', q: 5, r: -5, hp: 200, alive: true },
  };
  const units = [
    { id: 'a-inf-1', owner, type: 'infantry', q: 4, r: 1, hp: 90, maxHp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, canCapture: true, alive: true },
    { id: 'a-scout', owner, type: 'scout', q: 4, r: 0, hp: 60, maxHp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, canCapture: true, alive: true },
    { id: 'a-inf-2', owner, type: 'infantry', q: 5, r: -1, hp: 90, maxHp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, canCapture: true, alive: true },
    // Only this enemy is currently visible. Hidden players' units are absent from game.units.
    { id: 'b-inf-visible', owner: 'player_b', type: 'infantry', q: 2, r: 1, hp: 70, maxHp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, canCapture: true, alive: true },
  ];
  const game = baseGame({
    id: 'standoff-six-player-fog', mapId: 'standoff',
    cells,
    map: { cells, terrainCells: [
      { q: -5, r: 2, terrain: 'blocker' }, { q: -5, r: 3, terrain: 'blocker' },
      { q: -3, r: -2, terrain: 'blocker' }, { q: -3, r: 5, terrain: 'blocker' },
      { q: -2, r: -3, terrain: 'blocker' }, { q: -2, r: 5, terrain: 'blocker' },
      { q: 2, r: -5, terrain: 'blocker' }, { q: 2, r: 3, terrain: 'blocker' },
      { q: 3, r: -5, terrain: 'blocker' }, { q: 3, r: 2, terrain: 'blocker' },
      { q: 5, r: -3, terrain: 'blocker' }, { q: 5, r: -2, terrain: 'blocker' },
    ] },
    units,
    headquarters: hq,
    controlPoints: [
      { id: 'cp1', q: 3, r: 0, owner: null, kind: 'supply' },
      { id: 'cp2', q: 0, r: 3, owner: null, kind: 'supply' },
      { id: 'cp3', q: -3, r: 3, owner: null, kind: 'supply' },
      { id: 'cp4', q: -3, r: 0, owner: null, kind: 'supply' },
      { id: 'cp5', q: 0, r: -3, owner: null, kind: 'supply' },
      { id: 'cp6', q: 3, r: -3, owner: null, kind: 'supply' },
      { id: 'cp-center', q: 0, r: 0, owner: null, kind: 'repair' },
    ],
    players: Object.fromEntries(['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f']
      .map(id => [id, { status: 'active' }])),
    resources: Object.fromEntries(['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f']
      .map(id => [id, { supplies: 120 }])),
    turn: { roundNumber: 2, currentPlayerId: null, currentOwner: null },
    config: {
      ...baseGame().config,
      units: {
        ...baseGame().config.units,
        infantry: { hp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, cost: 55, canCapture: true, attackShape: { type: 'line', length: 2 } },
        scout: { hp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, cost: 42, canCapture: true },
        heavy: { hp: 140, attack: 40, defense: 9, moveRange: 2, attackRange: 1, cost: 100, canCapture: false, attackShape: { type: 'arc' } },
        ranger: { hp: 68, attack: 38, defense: 3, moveRange: 2, attackRange: 3, cost: 80, canCapture: false, attackLock: true },
        support: { hp: 76, attack: 10, defense: 5, moveRange: 2, attackRange: 2, cost: 68, canCapture: false, healPower: 20, healShape: { type: 'arc' } },
      },
      balance: { ...baseGame().config.balance, actionsPerTurn: 5, startingSupplies: 120, baseIncome: 6,
        controlPointTypes: { supply: { income: 6 }, repair: { income: 6, repairAmount: 10 } } },
      fog: { vision: { scout: 3, ranger: 2, infantry: 2, support: 1, heavy: 1 }, revealFromRound: 16 },
    },
    fog: {
      enabled: true, revealed: false,
      visibleCells: cells.filter(cell => units.filter(unit => unit.owner === owner).some(unit => {
        const dq = Math.abs(cell.q - unit.q), dr = Math.abs(cell.r - unit.r);
        return Math.max(dq, dr, Math.abs((cell.q + cell.r) - (unit.q + unit.r))) <= (unit.type === 'scout' ? 3 : 2);
      })).map(cell => `${cell.q},${cell.r}`),
      lastSeen: [
        { unitId: 'c-ghost', owner: 'player_c', type: 'ranger', q: 0, r: 3, hp: 50, maxHp: 68, seenRound: 1 },
        { unitId: 'd-ghost', owner: 'player_d', type: 'infantry', q: -3, r: 0, hp: 70, maxHp: 90, seenRound: 1 },
        { unitId: 'e-ghost', owner: 'player_e', type: 'scout', q: 0, r: -3, hp: 45, maxHp: 60, seenRound: 1 },
        { unitId: 'f-ghost', owner: 'player_f', type: 'heavy', q: 3, r: -3, hp: 110, maxHp: 140, seenRound: 1 },
      ],
    },
  });

  const action = fogWeaver.decide(game, {}, { owner });
  assert.ok(action, 'six-player fog view should produce an action');
  assert.ok(['attack', 'move', 'heal', 'deploy'].includes(action.type));
  if (action.type === 'attack') assert.ok(units.some(unit => unit.owner === owner && unit.id === action.payload.attackerId));
  if (action.type === 'move') assert.ok(units.some(unit => unit.owner === owner && unit.id === action.payload.unitId));
  if (action.type === 'heal') assert.ok(units.some(unit => unit.owner === owner && unit.id === action.payload.supportId));

  // The full snapshot is deliberately different; the player's decision must not change.
  game.privateSnapshot = { units: [
    { id: 'hidden-c', owner: 'player_c', q: 1, r: 1 },
    { id: 'hidden-d', owner: 'player_d', q: -1, r: 1 },
    { id: 'hidden-e', owner: 'player_e', q: -1, r: -1 },
  ], opponentQueues: { player_b: [{ type: 'attack', payload: { q: 5, r: 0 } }] } };
  assert.deepEqual(fogWeaver.decide(game, {}, { owner }), action);

  const start = performance.now();
  fogWeaver.decide(game, {}, { owner, budgetMs: 12 });
  const boundedMs = performance.now() - start;
  assert.ok(boundedMs < 100, `short-budget decision took ${boundedMs.toFixed(2)}ms`);
});


test('standoff fog 六重旋转：同构玩家观察下的首步动作严格随地图旋转', () => {
  const rotate = pos => ({ q: -pos.r, r: pos.q + pos.r });
  const makeSixView = id => {
    const cells = board(5);
    const units = [
      { id: 'a-inf-1', owner, type: 'infantry', q: 4, r: 1, hp: 90, maxHp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, canCapture: true, alive: true },
      { id: 'a-scout', owner, type: 'scout', q: 4, r: 0, hp: 60, maxHp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, canCapture: true, alive: true },
      { id: 'a-inf-2', owner, type: 'infantry', q: 5, r: -1, hp: 90, maxHp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, canCapture: true, alive: true },
      { id: 'b-inf-visible', owner: 'player_b', type: 'infantry', q: 2, r: 1, hp: 70, maxHp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, canCapture: true, alive: true },
    ];
    const hq = {
      player_a: { id: 'hq-a', owner: 'player_a', q: 5, r: 0, hp: 200, alive: true },
      player_b: { id: 'hq-b', owner: 'player_b', q: 0, r: 5, hp: 200, alive: true },
      player_c: { id: 'hq-c', owner: 'player_c', q: -5, r: 5, hp: 200, alive: true },
      player_d: { id: 'hq-d', owner: 'player_d', q: -5, r: 0, hp: 200, alive: true },
      player_e: { id: 'hq-e', owner: 'player_e', q: 0, r: -5, hp: 200, alive: true },
      player_f: { id: 'hq-f', owner: 'player_f', q: 5, r: -5, hp: 200, alive: true },
    };
    const config = {
      ...baseGame().config,
      units: {
        infantry: { hp: 90, attack: 31, defense: 7, moveRange: 2, attackRange: 2, cost: 55, canCapture: true, attackShape: { type: 'line', length: 2 } },
        scout: { hp: 60, attack: 16, defense: 4, moveRange: 3, attackRange: 1, cost: 42, canCapture: true },
        heavy: { hp: 140, attack: 40, defense: 9, moveRange: 2, attackRange: 1, cost: 100, canCapture: false, attackShape: { type: 'arc' } },
        ranger: { hp: 68, attack: 38, defense: 3, moveRange: 2, attackRange: 3, cost: 80, canCapture: false, attackLock: true },
        support: { hp: 76, attack: 10, defense: 5, moveRange: 2, attackRange: 2, cost: 68, canCapture: false, healPower: 20, healShape: { type: 'arc' } },
      },
      balance: { ...baseGame().config.balance, actionsPerTurn: 5, startingSupplies: 120, baseIncome: 6,
        controlPointTypes: { supply: { income: 6 }, repair: { income: 6, repairAmount: 10 } } },
      fog: { vision: { scout: 3, ranger: 2, infantry: 2, support: 1, heavy: 1 }, revealFromRound: 16 },
    };
    const lastSeen = [
      { unitId: 'c-ghost', owner: 'player_c', type: 'ranger', q: 0, r: 3, hp: 50, maxHp: 68, seenRound: 1 },
      { unitId: 'd-ghost', owner: 'player_d', type: 'infantry', q: -3, r: 0, hp: 70, maxHp: 90, seenRound: 1 },
      { unitId: 'e-ghost', owner: 'player_e', type: 'scout', q: 0, r: -3, hp: 45, maxHp: 60, seenRound: 1 },
      { unitId: 'f-ghost', owner: 'player_f', type: 'heavy', q: 3, r: -3, hp: 110, maxHp: 140, seenRound: 1 },
    ];
    const visibleCells = cells.filter(cell => units.filter(unit => unit.owner === owner).some(unit =>
      Math.max(Math.abs(cell.q - unit.q), Math.abs(cell.r - unit.r), Math.abs(cell.q + cell.r - unit.q - unit.r)) <= (unit.type === 'scout' ? 3 : 2),
    )).map(cell => `${cell.q},${cell.r}`);
    return {
      ...baseGame(), id, mapId: 'standoff', cells, map: { cells, terrainCells: [] }, units,
      headquarters: hq,
      controlPoints: [
        { id: 'cp1', q: 3, r: 0, owner: null, kind: 'supply' },
        { id: 'cp2', q: 0, r: 3, owner: null, kind: 'supply' },
        { id: 'cp3', q: -3, r: 3, owner: null, kind: 'supply' },
        { id: 'cp4', q: -3, r: 0, owner: null, kind: 'supply' },
        { id: 'cp5', q: 0, r: -3, owner: null, kind: 'supply' },
        { id: 'cp6', q: 3, r: -3, owner: null, kind: 'supply' },
        { id: 'cp-center', q: 0, r: 0, owner: null, kind: 'repair' },
      ],
      players: Object.fromEntries(['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f'].map(id => [id, { status: 'active' }])),
      resources: Object.fromEntries(['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f'].map(id => [id, { supplies: 120 }])),
      turn: { roundNumber: 2, currentPlayerId: null, currentOwner: null }, config,
      plan: { myQueue: [], committed: [] },
      fog: { enabled: true, revealed: false, visibleCells, lastSeen },
    };
  };
  const transform = (source, id) => {
    const game = structuredClone(source);
    game.id = id;
    const apply = obj => ({ ...obj, ...rotate(obj) });
    game.cells = game.cells.map(apply);
    game.map.cells = game.map.cells.map(apply);
    game.map.terrainCells = game.map.terrainCells.map(apply);
    game.units = game.units.map(apply);
    game.headquarters = Object.fromEntries(Object.entries(game.headquarters).map(([seat, hq]) => [seat, apply(hq)]));
    game.controlPoints = game.controlPoints.map(apply);
    game.fog.lastSeen = game.fog.lastSeen.map(apply);
    game.fog.visibleCells = game.fog.visibleCells.map(value => {
      const [q, r] = value.split(',').map(Number);
      const next = rotate({ q, r });
      return `${next.q},${next.r}`;
    });
    return game;
  };

  let view = makeSixView('standoff-sixfold-0');
  const baseAction = fogWeaver.decide(view, {}, { owner });
  assert.ok(baseAction);
  const rotateAction = (action, times) => {
    if (!action?.payload) return action;
    const next = { ...action, payload: { ...action.payload } };
    for (let i = 0; i < times; i++) {
      if (Number.isFinite(next.payload.q) && Number.isFinite(next.payload.r)) {
        Object.assign(next.payload, rotate(next.payload));
      }
    }
    return next;
  };
  for (let step = 1; step < 6; step++) {
    const rotatedView = makeSixView(`standoff-sixfold-${step}`);
    let cumulative = rotatedView;
    for (let i = 0; i < step; i++) cumulative = transform(cumulative, `standoff-sixfold-${step}-${i}`);
    const action = fogWeaver.decide(cumulative, {}, { owner });
    assert.deepEqual(action, rotateAction(baseAction, step), `rotation step ${step}`);
  }
});
