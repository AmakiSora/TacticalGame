import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

const SPECTATOR_CLIENTS = ['public/app.js', 'public/spectator-m.js'];
const PLAYER_CLIENTS = ['public/play.js', 'public/play-m.js'];
const ALL_CLIENTS = [...SPECTATOR_CLIENTS, ...PLAYER_CLIENTS];

// 资源卡片脚本依赖 DOM 全局，无法整体加载；切出真实的 nextTurnIncomeFor 函数源码，
// 注入受控的 state / gameConfig 后执行，断言下回合收入预测的实际数值。
function loadNextTurnIncome(
  file: string,
  state: {
    players: Record<string, { status: string }>;
    controlPoints: Array<{ id: string; owner: string | null; kind?: string }>;
    turn?: Record<string, unknown>;
  },
  gameConfig: { mode?: string; balance?: Record<string, unknown> } | null,
): (owner: string) => number | null {
  const source = read(file);
  const start = source.indexOf('function nextTurnIncomeFor');
  expect(start, `${file} 应包含 nextTurnIncomeFor`).toBeGreaterThan(-1);
  // CRLF/LF 均按「行首 }」定位函数收尾，end+2 把换行与闭括号一并纳入切片。
  const end = source.indexOf('\n}', start);
  expect(end, `${file} 中 nextTurnIncomeFor 缺少收尾括号`).toBeGreaterThan(start);
  const helperStart = source.indexOf('function finiteNumber');
  expect(helperStart, `${file} 应包含 finiteNumber`).toBeGreaterThan(-1);
  const helperEnd = source.indexOf('\n}', helperStart);
  const helperSource = source.slice(helperStart, helperEnd + 2);
  const fnSource = source.slice(start, end + 2);
  const context: Record<string, unknown> = {
    state: {
      players: state.players,
      controlPoints: new Map(state.controlPoints.map(point => [point.id, { ...point }])),
      turn: state.turn ?? {},
    },
    gameConfig,
  };
  context.globalThis = context;
  vm.createContext(context);
  return vm.runInContext(`${helperSource}\n(${fnSource})`, context) as (owner: string) => number | null;
}

describe('resource card next-turn income forecast', () => {
  it('mirrors engine collectIncome: base income plus per-point income with legacy fallbacks', () => {
    for (const file of ALL_CLIENTS) {
      const forecast = loadNextTurnIncome(
        file,
        {
          players: { player_a: { status: 'active' }, player_b: { status: 'eliminated' } },
          controlPoints: [
            // player_a 名下四类据点：按类型 income、类型无 income 字段回退、未知类型回退、无类型回退。
            { id: 'cp1', owner: 'player_a', kind: 'supply' },
            { id: 'cp2', owner: 'player_a', kind: 'forward_base' },
            { id: 'cp3', owner: 'player_a', kind: 'repair' },
            { id: 'cp4', owner: 'player_a' },
            // 敌方与中立据点不计入。
            { id: 'cp5', owner: 'player_b', kind: 'supply' },
            { id: 'cp6', owner: null, kind: 'supply' },
          ],
        },
        {
          balance: {
            baseIncome: 8,
            controlPointIncome: 3,
            controlPointTypes: {
              supply: { income: 6 },
              forward_base: { income: 4 },
              repair: { repairAmount: 10 },
            },
          },
        },
      );
      // 8 + 6 + 4 + 3（repair 无 income 字段回退）+ 3（无类型回退）= 24。
      expect(forecast('player_a')).toBe(24);
      // 非活跃玩家不发放（引擎 collectIncome 的 status 门控）。
      expect(forecast('player_b')).toBeNull();
      expect(forecast('player_c')).toBeNull();
    }
  });

  it('falls back to controlPointIncome for every point without controlPointTypes', () => {
    for (const file of ALL_CLIENTS) {
      const legacy = loadNextTurnIncome(
        file,
        {
          players: { player_a: { status: 'active' } },
          controlPoints: [
            { id: 'cp1', owner: 'player_a', kind: 'supply' },
            { id: 'cp2', owner: 'player_a' },
          ],
        },
        { balance: { baseIncome: 7, controlPointIncome: 5 } },
      );
      expect(legacy('player_a')).toBe(17);

      // 完全没有 controlPointIncome 的配置：无类型据点按 0 兜底，不产生 NaN。
      const bare = loadNextTurnIncome(
        file,
        {
          players: { player_a: { status: 'active' } },
          controlPoints: [{ id: 'cp1', owner: 'player_a' }],
        },
        { balance: { baseIncome: 6, controlPointTypes: { supply: { income: 6 } } } },
      );
      expect(bare('player_a')).toBe(6);
    }
  });

  it('mirrors the flat komi while a seat still has its opening grant pending', () => {
    const players = {
      player_a: { status: 'active' },
      player_b: { status: 'active' },
      player_c: { status: 'active' },
    };
    // 每人一个 supply 据点：普通收入 = 10 + 4 = 14；贴目是固定 20，与据点收入无关。
    const controlPoints = [
      { id: 'cp1', owner: 'player_b', kind: 'supply' },
      { id: 'cp2', owner: 'player_c', kind: 'supply' },
    ];
    const balance = {
      baseIncome: 10,
      controlPointIncome: 0,
      controlPointTypes: { supply: { income: 4 } },
      komi: { supplies: 20 },
    };

    for (const file of ALL_CLIENTS) {
      const at = (
        currentPlayerId: string | null,
        turnOverrides: Record<string, unknown> = {},
        config: { mode: string; balance: Record<string, unknown> } = { mode: 'annihilation', balance },
      ) => loadNextTurnIncome(file, {
        players,
        controlPoints,
        turn: { roundNumber: 1, turnOrder: ['player_a', 'player_b', 'player_c'], currentPlayerId, ...turnOverrides },
      }, config);

      // 先手自己第 1 回合不结算收入（且名下无据点，只有基础收入 10），
      // 其余两座的下一笔就是贴目：固定 20，不再按据点收入折算。
      let forecast = at('player_a');
      expect(forecast('player_a'), file).toBe(10);
      expect(forecast('player_b'), file).toBe(20);
      expect(forecast('player_c'), file).toBe(20);

      // 轮到后手：它自己的下一笔已是第 2 回合普通收入，尚未行动的第三位仍是贴目。
      forecast = at('player_b');
      expect(forecast('player_b'), file).toBe(14);
      expect(forecast('player_c'), file).toBe(20);

      // 第三位行动中：前两位本轮都已结算，没有人再拿贴目。
      forecast = at('player_c');
      expect(forecast('player_b'), file).toBe(14);
      expect(forecast('player_c'), file).toBe(14);

      // 第 2 回合起贴目不再参与预估。
      forecast = at('player_b', { roundNumber: 2 });
      expect(forecast('player_c'), file).toBe(14);

      // 未声明 komi = 旧口径（一次开局收入 = 14）；0 则第 1 回合没有预估收入。
      forecast = at('player_a', {}, { mode: 'standard', balance: { ...balance, komi: undefined } });
      expect(forecast('player_b'), file).toBe(14);
      forecast = at('player_a', {}, { mode: 'standard', balance: { ...balance, komi: { supplies: 0 } } });
      expect(forecast('player_b'), file).toBe(0);

      // 同时回合 / 大逃杀没有先手位置：恒按普通收入预估。
      forecast = at('player_a', {}, { mode: 'simultaneous', balance });
      expect(forecast('player_b'), file).toBe(14);
      forecast = at('player_a', {}, { mode: 'royale', balance });
      expect(forecast('player_b'), file).toBe(14);
    }
  });

  it('renders the forecast on every client with per-kind styles in all stylesheets', () => {
    // 补给量与收入都来自接口 / 回放，进模板前先收成有限数并转义。
    const badge = '<em class="resource-next" title="下回合补给收入" aria-label="下回合补给收入 +${incomeText}">+${incomeText}</em>';
    for (const file of SPECTATOR_CLIENTS) {
      const source = read(file);
      expect(source).toContain(badge);
      expect(source).toContain('const incomeText = nextIncome == null ? null : esc(finiteNumber(nextIncome));');
      // 两行结构：头行「改名按钮 + 收入徽标」，次行「补给量 + 标签」。
      expect(source).toContain('<div class="resource-head">${playerNameControl(owner)}${nextIncomeHtml}</div><div class="resource-amount"><strong>${supplies}</strong><em>补给</em></div>');
      expect(source).toContain('const supplies = finiteNumber(resource.supplies);');
      // 补给量按位数缩字号（7 位起），大数字不破版。
      expect(source).toContain('Math.min(digitCount, 9)');
    }
    for (const file of PLAYER_CLIENTS) {
      const source = read(file);
      expect(source).toContain(badge);
      expect(source).toContain('const supplies = finiteNumber(state.resources?.[id]?.supplies);');
      expect(source).toContain('const incomeText = nextIncome == null ? null : esc(finiteNumber(nextIncome));');
      // 胶囊两行结构：头行「名字（含（你）/已确认后缀）+ 收入徽标」，次行补给量。
      expect(source).toContain('<div class="resource-head"><span>${esc(playerName(id))}');
      expect(source).toContain(`</span>\${nextIncomeHtml}</div><strong>\${supplies}</strong>`);
      expect(source).toContain('Math.min(digitCount, 9)');
    }
    for (const file of ['public/style.css', 'public/spectator-m.css']) {
      const css = read(file);
      expect(css).toContain('.resource-head .player-name');
      expect(css).toContain('.resource-card.len-7 strong');
      expect(css).toContain('.resource-card .resource-next');
      // 名字省略号截断来自存量 .player-name 规则（overflow + ellipsis）。
      expect(css).toContain('text-overflow: ellipsis');
    }
    for (const file of ['public/play.css', 'public/play-m.css']) {
      const css = read(file);
      expect(css).toContain('.resource-pill .resource-head span');
      expect(css).toContain('.resource-pill.len-7 strong');
      const next = css.slice(css.indexOf('.resource-pill .resource-next'));
      // 徽标固定宽不参与挤压、不换行，圆角胶囊样式。
      expect(next).toContain('flex: none');
      expect(next).toContain('border-radius: 8px');
      expect(next).toContain('white-space: nowrap');
    }
  });
});

// ---------------------------------------------------------------------------
// 回放数值硬化：资源 / 收入字段可能被构造成任意字符串，导入边界拒绝、渲染层收敛为有限数。
// ---------------------------------------------------------------------------

/** 切出真实的 finiteNumber + normalizeResources，验证任意 payload 不会以字符串形态留在 state 里。 */
function loadNumberSanitizer(file: string) {
  const source = read(file).replace(/\r\n/g, '\n');
  const take = (name: string) => {
    const start = source.indexOf(`function ${name}(`);
    expect(start, `${file} 缺少 ${name}`).toBeGreaterThan(-1);
    const end = source.indexOf('\n}', start);
    expect(end, `${file} 的 ${name} 缺少收尾括号`).toBeGreaterThan(start);
    return source.slice(start, end + 2);
  };
  const context: Record<string, unknown> = { PLAYER_IDS: ['player_a', 'player_b'] };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${take('finiteNumber')}\n${take('normalizeResources')}`, context);
  return context as unknown as {
    finiteNumber: (value: unknown, fallback?: number) => number;
    normalizeResources: (resources: unknown, fallback?: unknown) => Record<string, { supplies: number }>;
  };
}

/** 切出真实的 assertReplayNumber，验证导入边界的数值校验。 */
function loadReplayNumberCheck(file: string): (value: unknown, path: string) => void {
  const source = read(file).replace(/\r\n/g, '\n');
  const start = source.indexOf('function assertReplayNumber');
  expect(start, `${file} 应包含 assertReplayNumber`).toBeGreaterThan(-1);
  const end = source.indexOf('\n}', start);
  const context: Record<string, unknown> = {};
  context.globalThis = context;
  vm.createContext(context);
  return vm.runInContext(`(${source.slice(start, end + 2)})`, context) as (value: unknown, path: string) => void;
}

/** 按 `function name(` 切出整个顶层函数（列首 `\n}` 收尾）。 */
function takeFn(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start, `缺少 ${name}`).toBeGreaterThan(-1);
  const end = source.indexOf('\n}', start);
  expect(end, `${name} 缺少收尾括号`).toBeGreaterThan(start);
  return source.slice(start, end + 2);
}

/** 切出导入边界的座位校验：PLAYER_IDS 白名单 + REPLAY_SEAT_KEYS + assertReplaySeat(s)。 */
function loadReplaySeatCheck(file: string): (events: any[]) => void {
  const source = read(file).replace(/\r\n/g, '\n');
  const idsStart = source.indexOf('const PLAYER_IDS = [');
  expect(idsStart, `${file} 应包含 PLAYER_IDS`).toBeGreaterThan(-1);
  const ids = source.slice(idsStart, source.indexOf('];', idsStart) + 2);
  const keysStart = source.indexOf('const REPLAY_SEAT_KEYS = [');
  expect(keysStart, `${file} 应包含 REPLAY_SEAT_KEYS`).toBeGreaterThan(-1);
  const keys = source.slice(keysStart, source.indexOf('\n', keysStart) + 1);
  const context: Record<string, unknown> = {};
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${ids}\n${keys}\n${takeFn(source, 'assertReplaySeat')}\n${takeFn(source, 'assertReplaySeats')}\nglobalThis.__assertReplaySeats = assertReplaySeats;`, context);
  return context.__assertReplaySeats as (events: any[]) => void;
}

/**
 * 切出真实的 applyEvent 与它在 income / deploy / attack 分支上依赖的助手（不含渲染与 DOM）。
 * 观战页与玩家页的助手命名不同：观战页走 isSimultaneousReplay + recordActionMerit，玩家页走 isSimultaneous。
 */
function loadApplyEventHarness(file: string): (state: any, ev: any) => void {
  const source = read(file).replace(/\r\n/g, '\n');
  const playerClient = file.endsWith('play.js') || file.endsWith('play-m.js');
  const names = playerClient
    ? ['finiteNumber', 'normalizeResources', 'isKnownSeat', 'recordActionPoint', 'ensureStats', 'isSimultaneous', 'applyEvent']
    : ['finiteNumber', 'normalizeResources', 'isKnownSeat', 'recordActionPoint', 'recordActionMerit', 'ensureStats', 'isSimultaneousReplay', 'replayScoringEra', 'usesLegacyAdjudication', 'applyEvent'];
  const context: Record<string, unknown> = {
    PLAYER_IDS: ['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f', 'player_g', 'player_h'],
    playerNames: {},
    gameConfig: null,
    importedReplayMeta: null,
    SIMULTANEOUS_MERIT_SCHEMA_VERSION: '3.3.4',
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${names.map(name => takeFn(source, name)).join('\n')}\nglobalThis.__applyEvent = applyEvent;`, context);
  return context.__applyEvent as (state: any, ev: any) => void;
}

/** 切出 createEmptyState，验证资源容器从一开始就没有原型。 */
function loadCreateEmptyState(file: string): () => any {
  const source = read(file).replace(/\r\n/g, '\n');
  const context: Record<string, unknown> = {};
  context.globalThis = context;
  vm.createContext(context);
  return vm.runInContext(`(${takeFn(source, 'createEmptyState')})`, context) as () => any;
}

describe('replay resource / income hardening', () => {
  it('coerces resources to finite numbers, drops unknown seats and uses a null-prototype container', () => {
    for (const file of ALL_CLIENTS) {
      const h = loadNumberSanitizer(file);
      expect(h.finiteNumber('<img src=x onerror=window.__pwned=1>'), file).toBe(0);
      expect(h.finiteNumber('12'), file).toBe(12);
      expect(h.finiteNumber(NaN, 7), file).toBe(7);
      expect(h.finiteNumber(undefined, 3), file).toBe(3);
      const normalized = h.normalizeResources(JSON.parse('{"__proto__":{"supplies":1},"player_a":{"supplies":"<img src=x onerror=window.__pwned=1>","extra":"x"},"player_b":{"supplies":12},"<script>":{"supplies":5}}'));
      expect(normalized, file).toEqual({ player_a: { supplies: 0, extra: 'x' }, player_b: { supplies: 12 } });
      // 无原型容器：__proto__ 之类的键不可能成为资源表原型或污染 Object.prototype。
      expect(Object.getPrototypeOf(normalized), file).toBeNull();
      expect(Object.hasOwn(normalized, '__proto__'), file).toBe(false);
      expect(({} as any).supplies, file).toBeUndefined();
      // 旧局缺资源表时沿用当前 state，不把整张表清空。
      expect(h.normalizeResources(undefined, { player_a: { supplies: 9 } }), file).toEqual({ player_a: { supplies: 9 } });
    }
  });

  it('rejects string resources / balance numbers at the import boundary', () => {
    for (const file of SPECTATOR_CLIENTS) {
      const check = loadReplayNumberCheck(file);
      expect(() => check('<img src=x onerror=window.__pwned=1>', 'resources.player_a.supplies'), file).toThrow('回放数值无效');
      expect(() => check(NaN, 'balance.baseIncome'), file).toThrow('回放数值无效');
      expect(() => check(null, 'balance.komi.supplies'), file).toThrow('回放数值无效');
      expect(() => check(null, 'resources.player_a.supplies'), file).toThrow('回放数值无效');
      expect(() => check(undefined, 'balance.komi.supplies'), file).not.toThrow();
      expect(() => check(12, 'resources.player_a.supplies'), file).not.toThrow();
      // 校验挂在 game_start 的资源表与收入字段上。
      const source = read(file);
      expect(source, file).toContain('assertReplayNumber(resource.supplies, `resources.${owner}.supplies`)');
      expect(source, file).toContain("assertReplayNumber(balance.baseIncome, 'balance.baseIncome')");
      expect(source, file).toContain("assertReplayNumber(balance.komi?.supplies, 'balance.komi.supplies')");
    }
  });

  it('rejects unknown replay seats (especially __proto__) at the import boundary', () => {
    // 回放导入只在观战页（桌面 / 移动）；玩家页没有导入边界，靠 applyEvent 的运行时白名单。
    for (const file of SPECTATOR_CLIENTS) {
      const check = loadReplaySeatCheck(file);
      const one = (payload: any, type = 'move') => [{ seq: 1, type, payload }];
      // income / deploy 的 owner 是座位字段：未知座位（尤其 __proto__）在导入时直接拒绝。
      expect(() => check(one({ owner: '__proto__', amount: 5 }, 'income')), file).toThrow('回放包含未知座位: events[0].payload.owner');
      expect(() => check(one({ owner: '__proto__', cost: 5, unitId: 'u' }, 'deploy')), file).toThrow('events[0].payload.owner');
      expect(() => check(one({ owner: 'player_i' }, 'wait')), file).toThrow('未知座位');
      expect(() => check(one({ playerId: '__proto__' }, 'player_eliminated')), file).toThrow('events[0].payload.playerId');
      expect(() => check(one({ nextPlayerId: '__proto__' }, 'turn_end')), file).toThrow('events[0].payload.nextPlayerId');
      expect(() => check(one({ nextOwner: '__proto__' }, 'turn_end')), file).toThrow('events[0].payload.nextOwner');
      expect(() => check(one({ eliminatedBy: '__proto__' }, 'player_eliminated')), file).toThrow('events[0].payload.eliminatedBy');
      // null 合法（淘汰无人可归）；真实座位放行。
      expect(() => check(one({ eliminatedBy: null }, 'player_eliminated')), file).not.toThrow();
      expect(() => check(one({ owner: 'player_a' }, 'income')), file).not.toThrow();
      // game_start 的玩家表键与 units[].owner 同样校验；attackerId / targetId / unitId 是单位 id，不是座位，不在此列。
      expect(() => check([{ seq: 1, type: 'game_start', payload: { players: JSON.parse('{"__proto__":{}}') } }]), file).toThrow('未知座位');
      expect(() => check([{ seq: 1, type: 'game_start', payload: { units: [{ owner: '__proto__' }] } }]), file).toThrow('events[0].payload.units[].owner');
      // 玩家/单位的值也必须是对象：null 会让 round_end 等重建路径崩在 pl.status 上。
      expect(() => check([{ seq: 1, type: 'game_start', payload: { players: { player_a: null } } }]), file).toThrow('回放玩家数据无效');
      expect(() => check([{ seq: 1, type: 'game_start', payload: { units: [null] } }]), file).toThrow('回放单位数据无效');
      expect(() => check(one({ owner: 'player_a', attackerId: '__proto__', targetId: 'nope', unitId: 'u' }, 'attack')), file).not.toThrow();
      // 边界真的挂在导入流程上，而不是只定义了一个没人调用的助手。
      expect(read(file), file).toContain('assertReplaySeats(events);');
    }
  });

  it('rejects malformed game_start containers before state rebuild', () => {
    for (const file of SPECTATOR_CLIENTS) {
      const check = loadReplaySeatCheck(file);
      const start = (payload: any) => [{ seq: 1, type: 'game_start', payload }];
      expect(() => check(start({ units: {} })), file).toThrow('回放单位表无效');
      expect(() => check(start({ controlPoints: [null] })), file).toThrow('回放据点数据无效');
      expect(() => check(start({ headquarters: { hq: null } })), file).toThrow('回放总部数据无效');
      expect(() => check(start({ map: { cells: [null] } })), file).toThrow('回放地图格数据无效');
      expect(() => check(start({ turnOrder: {} })), file).toThrow('回放行动顺序无效');
    }
  });

  it('rejects duplicate game_start events at the import boundary and in state rebuild', () => {
    for (const file of SPECTATOR_CLIENTS) {
      const source = read(file);
      expect(source, file).toContain('starts.length > 1');
      expect(source, file).toContain("(ev.type === 'game_start' && existing.type === 'game_start')");
      // 在线 SSE 入口也在入 allEvents 前丢弃重复 game_start。
      expect(source, file).toContain("ev.type === 'game_start' && allEvents.some");
    }
  });

  it('never writes Object.prototype through income / deploy / attack with an unknown owner', () => {
    for (const file of ALL_CLIENTS) {
      expect(({} as any).supplies, `${file} 前置干净`).toBeUndefined();
      expect(({} as any).stats, `${file} 前置干净`).toBeUndefined();
      const applyEvent = loadApplyEventHarness(file);
      const state: any = {
        eventLog: [],
        players: { player_a: { status: 'active', stats: {} } },
        // 与 createEmptyState 一致：资源容器无原型。
        resources: Object.create(null),
        turn: { actionsUsed: 0, actionsUsedByPlayer: {} },
        units: new Map([
          ['u_evil', { id: 'u_evil', owner: '__proto__', type: 'infantry', q: 0, r: 0, hp: 10, alive: true }],
          ['u_a', { id: 'u_a', owner: 'player_a', type: 'infantry', q: 0, r: 1, hp: 10, alive: true }],
          ['u_target', { id: 'u_target', owner: 'player_b', type: 'ranger', q: 1, r: 0, hp: 10, cost: 5, alive: true }],
          ['u_target2', { id: 'u_target2', owner: 'player_b', type: 'ranger', q: 1, r: 1, hp: 10, cost: 7, alive: true }],
        ]),
        headquarters: new Map(),
        controlPoints: new Map(),
        plan: { committed: [] },
      };
      applyEvent(state, { seq: 1, type: 'income', payload: { owner: '__proto__', amount: 7 } });
      applyEvent(state, { seq: 2, type: 'deploy', payload: { owner: '__proto__', unitId: 'u_new', unitType: 'infantry', q: 0, r: 0, hp: 10, cost: 3, actionsUsed: 1 } });
      applyEvent(state, { seq: 3, type: 'attack', payload: { owner: '__proto__', attackerId: 'u_evil', targetId: 'u_target', targetHp: 0, actionsUsed: 2 } });
      applyEvent(state, { seq: 4, type: 'wait', payload: { owner: '__proto__', actionsUsed: 3 } });
      expect(Object.hasOwn(state.resources, '__proto__'), file).toBe(false);
      expect(Object.hasOwn(state.players, '__proto__'), file).toBe(false);
      expect(({} as any).supplies, file).toBeUndefined();
      expect(({} as any).stats, file).toBeUndefined();
      expect((Object.prototype as any).supplies, file).toBeUndefined();
      expect((Object.prototype as any).stats, file).toBeUndefined();
      // 正常座位不受影响：收入入账，击杀仍按最后一击入账（防过度收紧）。
      applyEvent(state, { seq: 5, type: 'income', payload: { owner: 'player_a', amount: 5 } });
      expect(state.resources.player_a.supplies, file).toBe(5);
      applyEvent(state, { seq: 6, type: 'attack', payload: { owner: 'player_a', attackerId: 'u_a', targetId: 'u_target2', targetHp: 0, actionsUsed: 1 } });
      expect(state.players.player_a.stats.killValue, file).toBe(7);
    }
  });

  it('creates empty state resources without a prototype on every client', () => {
    for (const file of ALL_CLIENTS) {
      const createEmptyState = loadCreateEmptyState(file);
      const state = createEmptyState();
      expect(Object.getPrototypeOf(state.resources), file).toBeNull();
      expect(Object.hasOwn(state.resources, '__proto__'), file).toBe(false);
      expect(({} as any).supplies, file).toBeUndefined();
    }
  });
});
