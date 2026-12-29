import { describe, expect, it, vi } from 'vitest';
import { handleCommand } from '../../rl/training/local-worker.js';

// 迷雾投影探针：把 fog-scout 的 decide 换成记录器，拿到 worker 喂给算法的 view 本体。
// 只影响本文件；worker 经 loadAlgorithm 的 file:// 动态 import 仍会命中同一个模块 id。
const { fogDecide } = vi.hoisted(() => ({ fogDecide: vi.fn() }));
vi.mock('../../algorithms/builtin/fog-scout.mjs', () => ({
  default: {
    name: 'fog-scout',
    description: 'probe',
    decide: (...args: unknown[]) => fogDecide(...args),
  },
}));

interface WorkerState {
  phase: string;
  mapId: string;
  config: {
    mode: string;
    radius: number;
    terrainCells: Array<{ q: number; r: number; terrain: string }>;
    spawnSlots: Array<{ id: string; headquarters: { q: number; r: number }; startingUnits: Array<{ type: string; q: number; r: number }> }>;
    balance: { maxTurns: number | null; actionsPerTurn: number };
    units: Record<string, unknown>;
  };
  units: Array<{ id: string; owner: string }>;
  headquarters: Record<string, { owner: string; q: number; r: number }>;
  rngState?: unknown;
}

interface DecideResult {
  action?: { type: string; payload: Record<string, unknown> };
  endTurn?: boolean;
}

async function reset(random?: unknown): Promise<WorkerState> {
  return await handleCommand({ cmd: 'reset', mapId: 'random', random }) as WorkerState;
}

function mapFingerprint(state: WorkerState): string {
  return JSON.stringify(state.config.terrainCells)
    + JSON.stringify(state.config.spawnSlots)
    + JSON.stringify(state.config.units);
}

describe('local engine worker random maps', () => {
  it('creates a playable standard game on a random map', async () => {
    // 随机数流随 3.5.11 移除 controlPointIncome 参数而偏移，选一个仍产出开局单位的种子。
    const state = await reset({ seed: 'worker-a-2' });
    expect(state.phase).toBe('active');
    expect(state.mapId).toBe('random');
    expect(state.config.mode).toBe('standard');
    expect(state.config.spawnSlots).toHaveLength(2);
    expect(Object.values(state.headquarters)).toHaveLength(2);
    expect(state.units.length).toBeGreaterThan(0);
    for (const slot of state.config.spawnSlots) {
      expect(slot.startingUnits.length).toBeGreaterThan(0);
    }
  });

  it('is deterministic for the same seed and differs across seeds', async () => {
    const first = await reset({ seed: 'worker-det' });
    const second = await reset({ seed: 'worker-det' });
    expect(mapFingerprint(second)).toBe(mapFingerprint(first));

    const other = await reset({ seed: 'worker-other' });
    expect(mapFingerprint(other)).not.toBe(mapFingerprint(first));
  });

  it('keeps symmetric maps mirror-invariant', async () => {
    const state = await reset({ seed: 'worker-mirror', symmetric: true });
    const terrain = new Set(state.config.terrainCells.map(cell => `${cell.q},${cell.r}`));
    for (const cell of state.config.terrainCells) {
      expect(terrain.has(`${-cell.q},${-cell.r}`)).toBe(true);
    }
    const [slotA, slotB] = state.config.spawnSlots;
    expect(slotB.headquarters).toEqual({ q: -slotA.headquarters.q, r: -slotA.headquarters.r });
  });

  it('honors fixed random parameters', async () => {
    const state = await reset({ seed: 'worker-fixed', maxTurns: 30, actionsPerTurn: 4, radius: 9 });
    expect(state.config.balance.maxTurns).toBe(30);
    expect(state.config.balance.actionsPerTurn).toBe(4);
    expect(state.config.radius).toBe(9);
  });

  it('rejects malformed random options', async () => {
    await expect(handleCommand({ cmd: 'reset', mapId: 'random', random: { maxTurns: 'many' } })).rejects.toThrow('maxTurns');
    await expect(handleCommand({ cmd: 'reset', mapId: 'random', random: 'not-an-object' })).rejects.toThrow();
  });

  it('still supports static maps', async () => {
    const state = await handleCommand({ cmd: 'reset', mapId: 'default' }) as WorkerState;
    expect(state.mapId).toBe('default');
    expect(state.config.mode).toBe('standard');
    expect(state.config.radius).toBe(8);
  });

  it('honors eventTail: default keeps events, 0 drops them, invalid rejected', async () => {
    const withEvents = await handleCommand({ cmd: 'reset', mapId: 'default' }) as WorkerState & { events: unknown[] };
    await handleCommand({ cmd: 'apply', owner: 'player_a', action: { type: 'end_turn' } });
    const afterTurn = await handleCommand({ cmd: 'state' }) as WorkerState & { events: unknown[] };
    expect(afterTurn.events.length).toBeGreaterThan(withEvents.events.length);

    await handleCommand({ cmd: 'reset', mapId: 'default', eventTail: 0 });
    const trimmed = await handleCommand({ cmd: 'apply', owner: 'player_a', action: { type: 'end_turn' } }) as WorkerState & { events: unknown[] };
    expect(trimmed.events).toEqual([]);
    expect(trimmed.units.length).toBeGreaterThan(0);

    await expect(handleCommand({ cmd: 'reset', mapId: 'default', eventTail: -1 })).rejects.toThrow('eventTail');
    await expect(handleCommand({ cmd: 'reset', mapId: 'default', eventTail: 'all' })).rejects.toThrow('eventTail');
  });

  it('strips rngState from snapshots to match the REST view', async () => {
    const state = await handleCommand({ cmd: 'reset', mapId: 'default' }) as WorkerState;
    expect(state.rngState).toBeUndefined();
  });
});

describe('local engine worker mode-specific random maps', () => {
  // 虚拟随机图 id 自带玩法模式（一张随机图只能属于一种规则）。评估控制台把
  // random-annihilation / random-simultaneous / random-royale 当成地图 id 发给
  // round_robin → evaluate_cross → 本 worker，worker 必须据此生成对应模式的配置。
  it('generates a random map in the mode named by the virtual map id', async () => {
    const cases = [
      ['random', 'standard'],
      ['random-annihilation', 'annihilation'],
      ['random-simultaneous', 'simultaneous'],
      ['random-royale', 'royale'],
    ] as const;
    for (const [mapId, mode] of cases) {
      const state = await handleCommand({
        cmd: 'reset', mapId, random: { seed: `worker-${mode}` },
      }) as WorkerState;
      expect(state.mapId, mapId).toBe(mapId);
      expect(state.config.mode, mapId).toBe(mode);
      expect(state.phase, mapId).toBe('active');
      expect(state.config.spawnSlots, mapId).toHaveLength(2);
    }
  });

  it('rejects a random.mode that contradicts the virtual map id', async () => {
    await expect(handleCommand({
      cmd: 'reset', mapId: 'random-annihilation', random: { seed: 'clash', mode: 'royale' },
    })).rejects.toThrow('不一致');
  });

  it('keeps standard random maps byte-identical with and without an explicit mode', async () => {
    // 历史顺序图评估不传 mode；显式 mode=standard 必须逐位等价，否则同盐重跑会换图、旧成绩不可复现。
    const implicit = await reset({ seed: 'worker-mode-compat' });
    const explicit = await handleCommand({
      cmd: 'reset', mapId: 'random', random: { seed: 'worker-mode-compat', mode: 'standard' },
    }) as WorkerState;
    expect(explicit.config.mode).toBe('standard');
    expect(mapFingerprint(explicit)).toBe(mapFingerprint(implicit));
  });

  it('honors noTurnLimit on a random royale map', async () => {
    // 两张静态歼灭+同时图都没有回合上限；evaluate_cross 给随机歼灭+同时图同样传 noTurnLimit。
    const state = await handleCommand({
      cmd: 'reset', mapId: 'random-royale', random: { seed: 'worker-royale-endless', noTurnLimit: true },
    }) as WorkerState;
    expect(state.config.mode).toBe('royale');
    expect(state.config.balance.maxTurns).toBeNull();
  });

  it('still rejects malformed random options on a mode-specific id', async () => {
    await expect(handleCommand({
      cmd: 'reset', mapId: 'random-royale', random: { seed: 'bad', noTurnLimit: 'yes' },
    })).rejects.toThrow('noTurnLimit');
  });
});

describe('local engine worker three-player standard games', () => {
  it('initializes three seats with an explicit spawn order and first player', async () => {
    const state = await handleCommand({
      cmd: 'reset', mapId: 'multiplayer-ring', playerCount: 3,
      seatOrder: ['player_c', 'player_a', 'player_b'], firstSeat: 1, gameSeed: 'three-seat',
    }) as WorkerState & { turn: { currentPlayerId: string; turnOrder: string[] } };
    expect(state.phase).toBe('active');
    expect(state.config.mode).toBe('standard');
    expect(Object.keys(state.headquarters).sort()).toEqual(['player_a', 'player_b', 'player_c']);
    expect(state.turn.turnOrder).toEqual(['player_a', 'player_b', 'player_c']);
    expect(state.turn.currentPlayerId).toBe('player_a');
    expect(state.headquarters.player_c).toMatchObject({ q: 8, r: 0 });
  });

  it('lets the third seat decide and apply a legal turn', async () => {
    await handleCommand({
      cmd: 'reset', mapId: 'multiplayer-ring', playerCount: 3,
      seatOrder: ['player_a', 'player_b', 'player_c'], firstSeat: 0, gameSeed: 7,
    });
    await handleCommand({ cmd: 'apply', owner: 'player_a', action: { type: 'end_turn' } });
    await handleCommand({ cmd: 'apply', owner: 'player_b', action: { type: 'end_turn' } });
    for (let step = 0; step < 100; step++) {
      const result = await handleCommand({ cmd: 'decide', owner: 'player_c', algorithm: 'greedy' }) as DecideResult;
      if (result.endTurn) break;
      expect(step).toBeLessThan(99);
      await handleCommand({
        cmd: 'apply', owner: 'player_c',
        action: { type: result.action!.type, ...result.action!.payload },
      });
    }
    const state = await handleCommand({ cmd: 'apply', owner: 'player_c', action: { type: 'end_turn' } }) as {
      turn: { currentPlayerId: string };
    };
    expect(state.turn.currentPlayerId).toBe('player_a');
  });

  for (const algorithm of ['threat', 'greedy', 'random', 'field', 'mcts', 'verdict', 'parallax']) {
    it(`${algorithm} plays a legal third-seat turn`, async () => {
      await handleCommand({
        cmd: 'reset', mapId: 'multiplayer-ring', playerCount: 3,
        seatOrder: ['player_a', 'player_b', 'player_c'], firstSeat: 0, gameSeed: 11,
      });
      await handleCommand({ cmd: 'apply', owner: 'player_a', action: { type: 'end_turn' } });
      await handleCommand({ cmd: 'apply', owner: 'player_b', action: { type: 'end_turn' } });
      for (let step = 0; step < 100; step++) {
        const result = await handleCommand({ cmd: 'decide', owner: 'player_c', algorithm }) as DecideResult;
        if (result.endTurn) return;
        await handleCommand({
          cmd: 'apply', owner: 'player_c',
          action: { type: result.action!.type, ...result.action!.payload },
        });
      }
      throw new Error(`${algorithm} did not end its third-seat turn`);
    });
  }

  it('reproduces the same three-player opening for the same game seed', async () => {
    const command = {
      cmd: 'reset', mapId: 'random', playerCount: 3,
      random: { seed: 'three-random', startingUnitCount: 2 },
      seatOrder: ['player_b', 'player_c', 'player_a'], firstSeat: 2, gameSeed: 'repeatable',
    };
    const first = await handleCommand(command) as WorkerState & { turn: unknown };
    const second = await handleCommand(command) as WorkerState & { turn: unknown };
    expect(mapFingerprint(second)).toBe(mapFingerprint(first));
    expect(second.turn).toEqual(first.turn);
    expect(second.units.map(({ id: _id, ...unit }) => unit)).toEqual(
      first.units.map(({ id: _id, ...unit }) => unit),
    );
    const headquarters = (state: WorkerState) => Object.fromEntries(
      Object.entries(state.headquarters).map(([seat, hq]) => [seat, { ...hq, id: undefined }]),
    );
    expect(headquarters(second)).toEqual(headquarters(first));
    expect(first.config.spawnSlots).toHaveLength(3);
  });

  it('rejects unsupported three-player maps and malformed seat plans', async () => {
    await expect(handleCommand({ cmd: 'reset', mapId: 'default', playerCount: 3 })).rejects.toThrow('不支持');
    await expect(handleCommand({
      cmd: 'reset', mapId: 'multiplayer-ring', playerCount: 3,
      seatOrder: ['player_a', 'player_b', 'player_b'],
    })).rejects.toThrow('seatOrder');
    await expect(handleCommand({ cmd: 'reset', mapId: 'default', playerCount: 4 })).rejects.toThrow('playerCount');
  });
});

interface PlanState {
  config: { mode: string };
  phase: string;
  turn: { roundNumber: number };
  plan: { committed: string[]; queues: Record<string, unknown[]>; myQueue?: unknown[] } | null;
}

/** 让一个座位用指定算法排满一轮计划并提交，返回提交后的状态。 */
async function planAndCommit(seat: string, algorithm = 'random-sim'): Promise<PlanState> {
  for (let step = 0; step < 40; step++) {
    const result = await handleCommand({ cmd: 'decide', owner: seat, algorithm }) as DecideResult;
    if (result.endTurn) {
      return await handleCommand({ cmd: 'apply', owner: seat, action: { type: 'end_turn' } }) as PlanState;
    }
    if (!result.action) throw new Error('decide returned neither action nor endTurn');
    // 中间状态无人读取，只为推进 worker；最终状态由 end_turn 分支返回。
    await handleCommand({
      cmd: 'apply', owner: seat, action: { type: result.action.type, ...result.action.payload },
    });
  }
  throw new Error(`${seat} did not commit within 40 actions`);
}

describe('local engine worker simultaneous mode', () => {
  it('accepts simultaneous maps and resolves a round after both seats commit', async () => {
    const initial = await handleCommand({ cmd: 'reset', mapId: 'standoff' }) as PlanState;
    expect(initial.config.mode).toBe('simultaneous');
    expect(initial.phase).toBe('active');

    let state = await planAndCommit('player_a');
    expect(state.plan?.committed).toContain('player_a');
    expect(state.turn.roundNumber).toBe(1);

    state = await planAndCommit('player_b');
    // 全员提交后引擎自动结算：要么进入下一轮，要么本轮直接终局。
    expect(state.phase === 'game_over' || state.turn.roundNumber > 1).toBe(true);
  });

  it('strips plan queues from viewer-less snapshots', async () => {
    await handleCommand({ cmd: 'reset', mapId: 'standoff' });
    // 排一个确定性动作，保证 player_a 的队列非空，脱敏才有东西可剥。
    const afterApply = await handleCommand({
      cmd: 'apply', owner: 'player_a', action: { type: 'wait' },
    }) as PlanState;
    expect(afterApply.plan?.queues).toEqual({});
    expect(afterApply.plan?.myQueue).toEqual([]);
    const state = await handleCommand({ cmd: 'state' }) as PlanState;
    expect(state.plan?.queues).toEqual({});
    expect(state.plan?.myQueue).toEqual([]);
    // committed 名单不是秘密，保持公开。
    expect(state.plan?.committed).toEqual([]);
  });

  it('accepts royale plan maps and resolves a round after both seats commit', async () => {
    const initial = await handleCommand({ cmd: 'reset', mapId: 'snowflake' }) as PlanState;
    expect(initial.config.mode).toBe('royale');
    expect(initial.phase).toBe('active');

    let state = await planAndCommit('player_a', 'random-royale');
    expect(state.plan?.committed).toContain('player_a');

    state = await planAndCommit('player_b', 'random-royale');
    expect(state.phase === 'game_over' || state.turn.roundNumber > 1).toBe(true);
  });

  it('honors algorithm modes in plan modes', async () => {
    await handleCommand({ cmd: 'reset', mapId: 'snowflake' });
    // 顺序算法不能坐进歼灭+同时对局。
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'threat' }))
      .rejects.toThrow('mode');
    // 同时算法同样不能跨到歼灭+同时。
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-sim' }))
      .rejects.toThrow('mode');
  });

  it('accepts fog plan maps and resolves a round after both seats commit', async () => {
    const initial = await handleCommand({ cmd: 'reset', mapId: 'fog-harbor' }) as PlanState;
    expect(initial.config.mode).toBe('fog');
    expect(initial.phase).toBe('active');

    let state = await planAndCommit('player_a', 'random-fog');
    expect(state.plan?.committed).toContain('player_a');

    state = await planAndCommit('player_b', 'random-fog');
    expect(state.phase === 'game_over' || state.turn.roundNumber > 1).toBe(true);
  });

  it('keeps fog algorithms and other plan-mode algorithms apart', async () => {
    await handleCommand({ cmd: 'reset', mapId: 'fog-harbor' });
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-sim' }))
      .rejects.toThrow('mode');
    await handleCommand({ cmd: 'reset', mapId: 'standoff' });
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-fog' }))
      .rejects.toThrow('mode');
  });

  it('serves the fog variant of a multi-mode map with an explicit mode', async () => {
    const initial = await handleCommand({ cmd: 'reset', mapId: 'trench-run', mode: 'fog' }) as PlanState;
    expect(initial.config.mode).toBe('fog');
    const result = await handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-fog' }) as DecideResult;
    expect(result.action || result.endTurn).toBeTruthy();
  });
});

describe('local engine worker multi-mode map variants', () => {
  // 多模式图（supportedModes）进竞技场时按变体评估：round_robin 给 evaluate_cross 带 --mode，
  // 最终落到 reset 的 mode 字段。不传时仍是地图默认模式，历史评估的 reset 命令逐字不变。
  interface VariantState extends WorkerState {
    rules: { turn: string; elim: string; fog: boolean };
    turn: { roundNumber: number; currentPlayerId: string | null };
    plan: PlanState['plan'];
  }

  it('builds the trench-run royale variant with its own unit and economy overrides', async () => {
    const royale = await handleCommand({ cmd: 'reset', mapId: 'trench-run', mode: 'royale' }) as VariantState;
    expect(royale.mapId).toBe('trench-run');
    expect(royale.config.mode).toBe('royale');
    expect(royale.rules).toEqual({ turn: 'simultaneous', elim: 'annihilation', fog: false });
    expect(royale.phase).toBe('active');
    // 歼灭系规则不建总部；同时回合没有先手位置，贴目随变体移除。
    expect(royale.headquarters).toEqual({});
    expect(royale.config.balance).not.toHaveProperty('komi');
    expect(royale.config.balance).toMatchObject({ actionsPerTurn: 5, maxTurns: 22 });
    expect(royale.config.units.infantry).toMatchObject({
      attackRange: 2, attackShape: { type: 'line', length: 2 },
    });
    expect(royale.plan).toMatchObject({ queues: {}, committed: [] });
    expect(royale.turn.currentPlayerId).toBeNull();
  });

  it('keeps the default mode when no mode is requested, byte-identical to an explicit default', async () => {
    const implicit = await handleCommand({ cmd: 'reset', mapId: 'trench-run' }) as VariantState;
    const explicit = await handleCommand({
      cmd: 'reset', mapId: 'trench-run', mode: 'annihilation',
    }) as VariantState;
    expect(implicit.config.mode).toBe('annihilation');
    expect(implicit.rules).toEqual({ turn: 'sequential', elim: 'annihilation', fog: false });
    expect(implicit.config.balance.komi).toEqual({ supplies: 12 });
    expect(implicit.plan).toBeNull();
    expect(mapFingerprint(explicit)).toBe(mapFingerprint(implicit));
  });

  it('runs the dual-lanes simultaneous variant through the plan loop', async () => {
    const initial = await handleCommand({ cmd: 'reset', mapId: 'dual-lanes', mode: 'simultaneous' }) as VariantState;
    expect(initial.config.mode).toBe('simultaneous');
    expect(Object.keys(initial.headquarters)).toEqual(['player_a', 'player_b']);
    expect(initial.config.balance).not.toHaveProperty('komi');

    // 同时算法按变体规则入队，全员提交后引擎结算下一轮。
    await planAndCommit('player_a');
    const resolved = await planAndCommit('player_b');
    expect(resolved.phase === 'game_over' || resolved.turn.roundNumber > 1).toBe(true);
  });

  it('builds the standoff fog variant with compressed vision and tempered economy, then runs it through the plan loop', async () => {
    // 4.2.1 起同时图 standoff 开迷雾变体：显式 mode=fog 取到变体，视野 / 回合上限 / 经济按覆盖表解析。
    const initial = await handleCommand({ cmd: 'reset', mapId: 'standoff', mode: 'fog' }) as VariantState & {
      config: { fog: unknown; balance: Record<string, unknown>; supportedModes: string[] };
      units: { owner: string }[];
    };
    expect(initial.mapId).toBe('standoff');
    expect(initial.config.mode).toBe('fog');
    expect(initial.config.supportedModes).toEqual(['simultaneous', 'fog']);
    expect(initial.rules).toEqual({ turn: 'simultaneous', elim: 'headquarters', fog: true });
    expect(initial.config.fog).toEqual({
      vision: { scout: 3, ranger: 2, infantry: 2, support: 1, heavy: 1 },
      revealFromRound: 16,
    });
    expect(initial.config.balance).toMatchObject({ actionsPerTurn: 5, maxTurns: 18, baseIncome: 6, startingSupplies: 120 });
    expect(initial.config.balance).not.toHaveProperty('komi');
    expect(Object.keys(initial.headquarters)).toEqual(['player_a', 'player_b']);
    // 开局 6 个单位全量在快照里（worker 快照是服务端同权视角，投影只发生在 decide 通道）。
    expect(initial.units).toHaveLength(6);

    // 同时算法不能坐进迷雾变体；迷雾算法可以，全员提交后引擎结算下一轮。
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-sim' }))
      .rejects.toThrow('mode');
    await planAndCommit('player_a', 'random-fog');
    const resolved = await planAndCommit('player_b', 'random-fog');
    expect(resolved.phase === 'game_over' || resolved.turn.roundNumber > 1).toBe(true);

    // 不传 mode 仍是默认的同时模式，不受变体影响。
    const defaults = await handleCommand({ cmd: 'reset', mapId: 'standoff' }) as VariantState;
    expect(defaults.config.mode).toBe('simultaneous');
    expect(defaults.rules.fog).toBe(false);
    expect(defaults.config.balance).toMatchObject({ maxTurns: 15, baseIncome: 8 });
  });

  it('lets the mode-matching algorithm play the variant and keeps other modes out', async () => {
    await handleCommand({ cmd: 'reset', mapId: 'trench-run', mode: 'royale' });
    // 顺序歼灭与同时回合算法都不能坐进歼灭+同时的变体对局。
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-annihilation' }))
      .rejects.toThrow('mode');
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-sim' }))
      .rejects.toThrow('mode');
    await planAndCommit('player_a', 'random-royale');
  });

  it('rejects undeclared modes, malformed values and modes that contradict a random map id', async () => {
    // 未在 supportedModes 声明的组合直接报错，而不是静默回落到默认模式。
    await expect(handleCommand({ cmd: 'reset', mapId: 'trench-run', mode: 'simultaneous' }))
      .rejects.toThrow('does not support mode "simultaneous"');
    await expect(handleCommand({ cmd: 'reset', mapId: 'snowflake', mode: 'royale' }))
      .resolves.toBeTruthy();
    await expect(handleCommand({ cmd: 'reset', mapId: 'snowflake', mode: 'annihilation' }))
      .rejects.toThrow('does not support mode');
    // 写错的模式名不能被当成默认模式跑。
    for (const mode of ['bogus', 3, '']) {
      await expect(handleCommand({ cmd: 'reset', mapId: 'trench-run', mode })).rejects.toThrow('mode must be');
    }
    // 随机图的模式由虚拟 id 决定。
    await expect(handleCommand({ cmd: 'reset', mapId: 'random-royale', random: { seed: 'x' }, mode: 'royale' }))
      .resolves.toBeTruthy();
    await expect(handleCommand({ cmd: 'reset', mapId: 'random-royale', random: { seed: 'x' }, mode: 'standard' }))
      .rejects.toThrow('不一致');
    // 三人路径同样走变体配置：没有三人布局的变体照旧被拒。
    await expect(handleCommand({ cmd: 'reset', mapId: 'trench-run', mode: 'royale', playerCount: 3 }))
      .rejects.toThrow('不支持');
  });
});

describe('local engine worker algorithm decide channel', () => {
  // 与线上 REST 适配器语义一致：decide 返回动作或 null（=结束回合）；
  // 动作合法性由 apply 把关——apply 对非法动作抛错，因此"整回合 decide 循环
  // 全部被接受"就是合法性回归。
  async function playTurnWithAlgorithm(algorithm: string, seat: string, cap = 100): Promise<number> {
    let acted = 0;
    for (let step = 0; step < cap; step++) {
      const result = await handleCommand({ cmd: 'decide', owner: seat, algorithm }) as DecideResult;
      if (result.endTurn) return acted;
      if (!result.action) throw new Error(`decide returned neither action nor endTurn: ${JSON.stringify(result)}`);
      // apply 非法动作会抛错，让用例失败。
      await handleCommand({ cmd: 'apply', owner: seat, action: { type: result.action.type, ...result.action.payload } });
      acted += 1;
    }
    throw new Error(`${algorithm} did not end its turn within ${cap} actions`);
  }

  for (const algorithm of ['threat', 'greedy', 'random', 'field', 'mcts']) {
    it(`${algorithm} plays a legal opening turn on a static map`, async () => {
      await handleCommand({ cmd: 'reset', mapId: 'default' });
      const acted = await playTurnWithAlgorithm(algorithm, 'player_a');
      expect(acted).toBeGreaterThanOrEqual(0);
      // 回合结束由调用方驱动 end_turn；这里补一手，验证座位状态机未被破坏。
      await handleCommand({ cmd: 'apply', owner: 'player_a', action: { type: 'end_turn' } });
      const state = await handleCommand({ cmd: 'state' }) as { turn?: { currentPlayerId?: string } };
      expect(state.turn?.currentPlayerId).toBe('player_b');
    });
  }

  it('ends the turn (null decide) when it is not the algorithm-side actor anymore', async () => {
    await handleCommand({ cmd: 'reset', mapId: 'default' });
    await playTurnWithAlgorithm('greedy', 'player_a');
    await handleCommand({ cmd: 'apply', owner: 'player_a', action: { type: 'end_turn' } });
    // player_b 开局无行动机会限制：decide 应仍能给出动作或主动结束。
    const result = await handleCommand({ cmd: 'decide', owner: 'player_b', algorithm: 'greedy' }) as DecideResult;
    expect(result.endTurn === true || typeof result.action?.type === 'string').toBe(true);
  });

  it('plays a legal annihilation turn with the mode-specific baseline', async () => {
    const initial = await handleCommand({ cmd: 'reset', mapId: 'artillery-zone' }) as {
      config: { mode: string };
    };
    expect(initial.config.mode).toBe('annihilation');
    await playTurnWithAlgorithm('random-annihilation', 'player_a');
    const state = await handleCommand({
      cmd: 'apply', owner: 'player_a', action: { type: 'end_turn' },
    }) as { turn?: { currentPlayerId?: string } };
    // 歼灭是逐人轮流：结束回合后轮到 player_b。
    expect(state.turn?.currentPlayerId).toBe('player_b');
    // 顺序随机算法不能坐进歼灭对局。
    await expect(handleCommand({ cmd: 'decide', owner: 'player_b', algorithm: 'random' }))
      .rejects.toThrow('mode');
  });

  it('rejects unknown algorithms and missing arguments', async () => {
    await handleCommand({ cmd: 'reset', mapId: 'default' });
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'nope' })).rejects.toThrow('Unknown algorithm');
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a' })).rejects.toThrow('algorithm');
    await expect(handleCommand({ cmd: 'decide', owner: 'player_c', algorithm: 'greedy' })).rejects.toThrow('owner');
  });

  it('rejects algorithms whose registry modes do not cover the game mode', async () => {
    await handleCommand({ cmd: 'reset', mapId: 'default' });
    // random-sim 声明 modes: ['simultaneous']，在顺序模式对局里走 decide 即混用。
    await expect(handleCommand({ cmd: 'decide', owner: 'player_a', algorithm: 'random-sim' }))
      .rejects.toThrow('mode');
  });
});

describe('local engine worker combat RNG seeding (audit #73)', () => {
  // mistpine 固定剧本：player_a 侦察兵 (-6,7) 两轮绕水走到 (-2,7)，
  // 第三轮攻击 (-1,7) 的 player_b 侦察兵；伤害含战斗掷骰，
  // 目标剩余 hp 即掷骰序列的可观察投影（快照不暴露 rngState）。
  async function scriptedAttackHp(gameSeed?: string): Promise<number> {
    interface Unit { id: string; owner: string; q: number; r: number; hp: number }
    let state = await handleCommand({
      cmd: 'reset', mapId: 'mistpine', ...(gameSeed ? { gameSeed } : {}),
    }) as { units: Unit[] };
    const attacker = state.units.find(u => u.owner === 'player_a' && u.q === -6 && u.r === 7)!;
    const target = state.units.find(u => u.owner === 'player_b' && u.q === -1 && u.r === 7)!;
    const apply = async (owner: string, action: Record<string, unknown>) => {
      state = await handleCommand({ cmd: 'apply', owner, action }) as { units: Unit[] };
    };
    for (const [q, r] of [[-4, 8], [-2, 7]]) {
      await apply('player_a', { type: 'move', unitId: attacker.id, q, r });
      await apply('player_a', { type: 'end_turn' });
      await apply('player_b', { type: 'wait' });
      await apply('player_b', { type: 'end_turn' });
    }
    await apply('player_a', { type: 'attack', attackerId: attacker.id, q: -1, r: 7 });
    await apply('player_a', { type: 'end_turn' });
    await apply('player_b', { type: 'wait' });
    await apply('player_b', { type: 'end_turn' });
    return state.units.find(u => u.id === target.id)!.hp;
  }

  it('seeds two-player combat dice from gameSeed: reproducible per seed, different across seeds', async () => {
    const first = await scriptedAttackHp('combat-seed-1');
    // 同种子同剧本必须逐位复现。
    expect(await scriptedAttackHp('combat-seed-1')).toBe(first);
    // 不同种子应给出不同掷骰结果（旧实现全部同源、恒为同一值）。
    // worker 是单局全局状态，剧本必须串行跑，不能 Promise.all。
    const others: number[] = [];
    for (const seed of ['combat-seed-2', 'combat-seed-3', 'combat-seed-4']) {
      others.push(await scriptedAttackHp(seed));
    }
    expect(new Set([first, ...others]).size).toBeGreaterThan(1);
  });

  it('keeps the historical unseeded behaviour when gameSeed is absent', async () => {
    // 训练环境 local_env 不传 gameSeed：两次 reset 掷骰序列仍一致（旧口径不变）。
    expect(await scriptedAttackHp()).toBe(await scriptedAttackHp());
  });
});

describe('local engine worker decision seed (audit #74)', () => {
  interface DecideMeta extends DecideResult {
    decisionMs?: number;
    truncated?: boolean;
    decisionSeed?: string;
  }

  async function decideSeeded(mapId: string, algorithm: string, seed?: string): Promise<DecideMeta> {
    await handleCommand({ cmd: 'reset', mapId, gameSeed: 'decision-seed-probe' });
    return await handleCommand({
      cmd: 'decide', owner: 'player_a', algorithm,
      ...(seed ? { decisionSeed: seed } : {}),
    }) as DecideMeta;
  }

  it('echoes decisionSeed with measured decisionMs and truncation flag', async () => {
    const result = await decideSeeded('default', 'mcts', 'rr-salt|a vs b|g1|player_a|r1');
    expect(result.decisionSeed).toBe('rr-salt|a vs b|g1|player_a|r1');
    expect(typeof result.decisionMs).toBe('number');
    expect(result.decisionMs!).toBeGreaterThanOrEqual(0);
    expect(typeof result.truncated).toBe('boolean');
    expect(result.action?.type).toBeTruthy();
  });

  it('matrix-eq plan no longer depends on the random game.id when seeded', async () => {
    // 两次 reset 的 game.id 与单位 id 都是随机 UUID；同 decisionSeed 应给出
    // 同一首动作（按 type+落点比，id 不可比）。旧实现以 game.id 播种，
    // 同参数重跑计划不可复现。
    const shape = (r: DecideMeta) => r.action
      ? `${r.action.type}:${r.action.payload.q},${r.action.payload.r}`
      : 'endTurn';
    const first = await decideSeeded('standoff', 'matrix-eq', 'rr-salt|a vs b|g1|player_a|r1');
    const second = await decideSeeded('standoff', 'matrix-eq', 'rr-salt|a vs b|g1|player_a|r1');
    expect(shape(second)).toBe(shape(first));
    expect(second.truncated).toBe(false);
  });

  it('without decisionSeed the decide channel keeps the old shape', async () => {
    const result = await decideSeeded('default', 'greedy');
    expect(result.decisionSeed).toBeUndefined();
    expect(typeof result.decisionMs).toBe('number');
    expect(result.action?.type).toBeTruthy();
  });

  it('random family follows decisionSeed instead of global Math.random', async () => {
    const shape = (r: DecideMeta) => r.action
      ? `${r.action.type}:${r.action.payload.q},${r.action.payload.r}`
      : 'endTurn';
    for (const [mapId, algorithm] of [
      ['default', 'random'],
      ['artillery-zone', 'random-annihilation'],
      ['standoff', 'random-sim'],
      ['snowflake', 'random-royale'],
      ['fog-harbor', 'random-fog'],
    ] as const) {
      const first = await decideSeeded(mapId, algorithm, 'rr-salt|random|player_a|r1');
      const second = await decideSeeded(mapId, algorithm, 'rr-salt|random|player_a|r1');
      expect(shape(second), `${algorithm} same seed`).toBe(shape(first));
    }
  });
});

// 4.2.0 迷雾进入竞技场：decide 通道在 fog 局只给算法本人座位的玩家投影，
// 与线上 GET 状态同一个 sanitizeGameForResponse；编排器读的 apply/state 快照仍是全量。
describe('local engine worker fog decide channel projects the player view', () => {
  interface FogView {
    units: Array<{ id: string; owner: string; q: number; r: number }>;
    fog: { enabled: boolean; revealed: boolean; visibleCells: string[]; lastSeen: unknown[] };
    plan: { myQueue: unknown[]; queues: Record<string, unknown>; committed: string[] };
    events: Array<{ seq: number; type: string }>;
    tokens?: unknown;
    hostToken?: unknown;
    rngState?: unknown;
    idempotency?: unknown;
  }

  async function probeView(mapId: string, seat: string, mode?: string): Promise<FogView> {
    await handleCommand({ cmd: 'reset', mapId, ...(mode ? { mode } : {}) });
    fogDecide.mockReset();
    fogDecide.mockResolvedValue(null);
    const result = await handleCommand({ cmd: 'decide', owner: seat, algorithm: 'fog-scout' }) as DecideResult;
    expect(result.endTurn).toBe(true);
    expect(fogDecide).toHaveBeenCalledTimes(1);
    const [view, , ctx] = fogDecide.mock.calls[0] as unknown as [FogView, unknown, { owner: string }];
    expect(ctx.owner).toBe(seat);
    return view;
  }

  it('hides enemy units outside the seat vision while the orchestrator snapshot keeps everything', async () => {
    const view = await probeView('fog-harbor', 'player_a');
    const full = await handleCommand({ cmd: 'state' }) as { units: Array<{ id: string; owner: string; q: number; r: number }> };

    expect(full.units.some(unit => unit.owner === 'player_b')).toBe(true);
    expect(view.fog.enabled).toBe(true);
    expect(view.fog.revealed).toBe(false);
    expect(Array.isArray(view.fog.lastSeen)).toBe(true);
    const visible = new Set(view.fog.visibleCells);
    const viewIds = new Set(view.units.map(unit => unit.id));
    // 视野外的敌军一个都不在 view.units 里；视野内的敌军照常出现。
    const hidden = full.units.filter(unit => unit.owner === 'player_b' && !visible.has(`${unit.q},${unit.r}`));
    const seen = full.units.filter(unit => unit.owner === 'player_b' && visible.has(`${unit.q},${unit.r}`));
    expect(hidden.length).toBeGreaterThan(0);
    for (const unit of hidden) expect(viewIds.has(unit.id), `隐藏单位 ${unit.id} 泄露给了算法`).toBe(false);
    for (const unit of seen) expect(viewIds.has(unit.id)).toBe(true);
    // 自己的单位全部可见。
    for (const unit of full.units.filter(unit => unit.owner === 'player_a')) expect(viewIds.has(unit.id)).toBe(true);
  });

  it('strips server-only state and the other seats plan queues from the decide view', async () => {
    const view = await probeView('fog-harbor', 'player_b');
    expect(view.tokens).toBeUndefined();
    expect(view.hostToken).toBeUndefined();
    expect(view.rngState).toBeUndefined();
    expect(view.idempotency).toBeUndefined();
    expect(view.plan.myQueue).toEqual([]);
    expect(Object.keys(view.plan.queues)).toEqual([]);
    // 事件按观者投影后仍是数组（开局只有 game_start 等公开/本人事件）。
    expect(Array.isArray(view.events)).toBe(true);
  });

  it('projects per seat: each seat sees all of its own units and only the enemies in its vision', async () => {
    type Unit = { owner: string; type?: string; q: number; r: number };
    const key = (unit: Unit) => `${unit.type ?? ''}:${unit.q},${unit.r}`;
    const of = (units: Unit[], seat: string) => units.filter(unit => unit.owner === seat).map(key).sort();
    const a = await probeView('fog-harbor', 'player_a');
    const full = await handleCommand({ cmd: 'state' }) as { units: Unit[] };
    const b = await probeView('fog-harbor', 'player_b');
    // 自己的单位全部在；开局两座互不可见，对方单位一个都不出现。
    expect(of(a.units, 'player_a')).toEqual(of(full.units, 'player_a'));
    expect(of(b.units, 'player_b')).toEqual(of(full.units, 'player_b'));
    expect(of(a.units, 'player_b')).toEqual([]);
    expect(of(b.units, 'player_a')).toEqual([]);
    // 各座的视野集合围绕自己的出生点，不会相同。
    expect(a.fog.visibleCells).not.toEqual(b.fog.visibleCells);
  });
});
