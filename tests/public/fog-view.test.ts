import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

// 迷雾前端共享纯函数：契约形状的投影 fixture，不依赖真实对局。
type FogView = {
  UNIT_TYPES: string[];
  DEFAULT_VISION: Record<string, number>;
  VISION_MAX: number;
  isFogMode: (mode?: string) => boolean;
  isSimultaneousMode: (mode?: string) => boolean;
  isAnnihilationMode: (mode?: string) => boolean;
  cellKey: (q: number, r: number) => string;
  normalizeVision: (vision: unknown) => Record<string, number>;
  normalizeFogConfig: (fog: unknown) => { vision: Record<string, number>; revealFromRound: number | null };
  normalizeProjection: (fog: any) => {
    enabled: boolean;
    revealed: boolean;
    visibleCells: string[];
    visibleSet: Set<string>;
    lastSeen: any[];
  } | null;
  isCellVisible: (projection: any, q: number, r: number) => boolean;
  cellHidden: (projection: any, q: number, r: number) => boolean;
  ghostsFor: (projection: any, units: any) => any[];
  ghostAt: (projection: any, units: any, q: number, r: number) => any | null;
  blindFireHint: (projection: any, hasVisibleUnit: boolean) => string | null;
};

function loadFogView(): FogView {
  const context: any = { window: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(readFileSync('public/fog.js', 'utf8'), context);
  return context.window.FogView;
}

// 契约 §2 的玩家投影形状：visibleCells 是排好序的 "q,r"，lastSeen 由服务端裁掉过期项。
const FOG_PROJECTION = {
  enabled: true,
  revealed: false,
  visibleCells: ['-1,1', '0,0', '1,0'],
  lastSeen: [
    {
      unitId: 'enemy_stale',
      owner: 'player_b',
      type: 'ranger',
      q: 4,
      r: -2,
      hp: 40,
      maxHp: 72,
      seenRound: 3,
    },
    {
      unitId: 'own_scout',
      owner: 'player_a',
      type: 'scout',
      q: 0,
      r: 0,
      hp: 65,
      maxHp: 65,
      seenRound: 4,
    },
  ],
};

describe('fog mode predicates', () => {
  it('routes fog through the simultaneous axis but never the annihilation axis', () => {
    const fog = loadFogView();

    expect(fog.isFogMode('fog')).toBe(true);
    expect(fog.isFogMode('royale')).toBe(false);

    // 迷雾沿用同时回合骨架：计划队列、同轮结算、行动点规则都按同时轴走。
    expect(fog.isSimultaneousMode('fog')).toBe(true);
    expect(fog.isSimultaneousMode('simultaneous')).toBe(true);
    expect(fog.isSimultaneousMode('royale')).toBe(true);
    expect(fog.isSimultaneousMode('annihilation')).toBe(false);
    expect(fog.isSimultaneousMode('standard')).toBe(false);

    // 迷雾没有炮火缩圈：不能因为“同时”就把歼灭轴一起打开。
    expect(fog.isAnnihilationMode('fog')).toBe(false);
    expect(fog.isAnnihilationMode('annihilation')).toBe(true);
    expect(fog.isAnnihilationMode('royale')).toBe(true);
    expect(fog.isAnnihilationMode('simultaneous')).toBe(false);
  });
});

describe('fog projection normalization', () => {
  it('consumes the server projection as-is', () => {
    const fog = loadFogView();
    const projection = fog.normalizeProjection(FOG_PROJECTION)!;

    expect(projection.enabled).toBe(true);
    expect(projection.revealed).toBe(false);
    expect(projection.visibleCells).toEqual(['-1,1', '0,0', '1,0']);
    expect(projection.visibleSet.has(fog.cellKey(1, 0))).toBe(true);
    expect(projection.lastSeen).toHaveLength(2);
  });

  it('returns null for non-fog games and tolerates a malformed payload', () => {
    const fog = loadFogView();

    expect(fog.normalizeProjection(null)).toBeNull();
    expect(fog.normalizeProjection({ enabled: false })).toBeNull();

    const empty = fog.normalizeProjection({ enabled: true, visibleCells: 'nope', lastSeen: [null, 1] })!;
    expect(empty.visibleCells).toEqual([]);
    expect(empty.lastSeen).toEqual([]);
  });

  it('treats revealed fog as a fully visible board', () => {
    const fog = loadFogView();
    const revealed = fog.normalizeProjection({ ...FOG_PROJECTION, revealed: true, lastSeen: [] })!;

    expect(fog.isCellVisible(revealed, 9, -4)).toBe(true);
    expect(fog.cellHidden(revealed, 9, -4)).toBe(false);
    expect(fog.ghostsFor(revealed, [])).toEqual([]);
  });

  it('hides only cells absent from server visibleCells', () => {
    const fog = loadFogView();
    const projection = fog.normalizeProjection(FOG_PROJECTION)!;

    expect(fog.isCellVisible(projection, 0, 0)).toBe(true);
    expect(fog.isCellVisible(projection, -1, 1)).toBe(true);
    expect(fog.isCellVisible(projection, 4, -2)).toBe(false);
    expect(fog.cellHidden(projection, 4, -2)).toBe(true);

    // 没有迷雾投影时棋盘不做任何遮挡。
    expect(fog.isCellVisible(null, 4, -2)).toBe(true);
  });
});

describe('fog ghosts', () => {
  it('derives ghosts from server lastSeen and excludes live units', () => {
    const fog = loadFogView();
    const projection = fog.normalizeProjection(FOG_PROJECTION)!;
    const units = [
      { id: 'own_scout', owner: 'player_a', type: 'scout', q: 0, r: 0, hp: 65, maxHp: 65, alive: true },
    ];

    const ghosts = fog.ghostsFor(projection, units);
    expect(ghosts.map(ghost => ghost.unitId)).toEqual(['enemy_stale']);
    // 残影保留上次确认时的兵种、血量与位置，供棋盘以 40% 透明度绘制。
    expect(ghosts[0]).toMatchObject({ type: 'ranger', q: 4, r: -2, hp: 40, maxHp: 72, seenRound: 3 });
    expect(fog.ghostAt(projection, units, 4, -2)).toMatchObject({ unitId: 'enemy_stale' });
    expect(fog.ghostAt(projection, units, 0, 0)).toBeNull();
  });

  it('does not retain or expire ghosts on the client', () => {
    const fog = loadFogView();
    const projection = fog.normalizeProjection({
      ...FOG_PROJECTION,
      lastSeen: [{ ...FOG_PROJECTION.lastSeen[0], seenRound: 1 }],
    })!;

    // 服务端已裁剪过期残影；前端必须原样保留仍在下发的条目，不按轮次自行丢弃。
    expect(fog.ghostsFor(projection, [])).toHaveLength(1);
    const source = readFileSync('public/fog.js', 'utf8');
    expect(source).toContain('绝不在客户端重算视野范围，也不自行保留或过期残影');
    expect(source).not.toMatch(/seenRound\s*[<>=]/);
  });

  it('never synthesizes vision radii on the client', () => {
    const source = readFileSync('public/fog.js', 'utf8');

    // 默认视野只用于地图编辑器表单回显，不能被棋盘用来推导可见格。
    expect(source).toContain('DEFAULT_VISION');
    expect(source).not.toContain('visionRadius');
    expect(source).not.toMatch(/for \(let [dq]|hexDistance|distance/);
  });
});

describe('blind fire hint', () => {
  it('marks a hidden target cell as blind fire only when no visible unit is there', () => {
    const fog = loadFogView();
    const projection = fog.normalizeProjection(FOG_PROJECTION)!;

    expect(fog.blindFireHint(projection, false)).toBe('盲射');
    expect(fog.blindFireHint(projection, true)).toBeNull();
    expect(fog.blindFireHint(null, false)).toBeNull();
    expect(fog.blindFireHint({ ...projection, revealed: true }, false)).toBeNull();
  });
});

describe('fog config normalization', () => {
  it('falls back to contract defaults for missing or out-of-range vision', () => {
    const fog = loadFogView();

    expect(fog.normalizeVision({ scout: 0, heavy: 9, ranger: '3' })).toEqual({
      scout: 0,
      ranger: 3,
      infantry: 2,
      support: 2,
      heavy: 1,
    });
    expect(fog.normalizeFogConfig({ vision: { scout: 5 }, revealFromRound: 0 })).toEqual({
      vision: { scout: 5, ranger: 3, infantry: 2, support: 2, heavy: 1 },
      revealFromRound: null,
    });
    expect(fog.normalizeFogConfig({ revealFromRound: 18 }).revealFromRound).toBe(18);
  });
});

describe('viewer-side event visibility', () => {
  it('keeps a headquarters hit public even when the HQ cell is outside the viewer vision', () => {
    const fog = loadFogView() as FogView & {
      normalizeVisionMap: (vision: unknown) => Map<string, Set<string>> | null;
      eventVisibleToViewer: (map: Map<string, Set<string>> | null, viewer: string, ev: any) => boolean;
    };
    const map = fog.normalizeVisionMap({ player_a: ['0,0'], player_b: ['5,5'] })!;
    const payload = { owner: 'player_b', targetId: 'hq_b', q: 5, r: 5, damage: 3 };
    // 服务端口径（engine/fog.ts）：HQ 位置 / 命中伤害公开，第三方不按格可见性隐藏。
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'attack', payload: { ...payload, targetKind: 'headquarters', hit: true } })).toBe(true);
    // 普通单位命中仍按目标格可见性隐藏。
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'attack', payload: { ...payload, targetKind: 'unit', hit: true } })).toBe(false);
    // 落空只给攻击者：HQ 公开口径不能用来泄露落空。
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'attack', payload: { ...payload, targetKind: 'headquarters', hit: false } })).toBe(false);
    // 全图 / 无视野数据：不干预。
    expect(fog.eventVisibleToViewer(null, 'player_a', { type: 'attack', payload: { ...payload, targetKind: 'unit', hit: true } })).toBe(true);
  });
});

describe('fog vision map keeps empty seats and distinguishes reveal from missing data', () => {
  it('retains a seat whose visible-cell list is empty instead of deleting it', () => {
    const fog = loadFogView() as FogView & {
      normalizeVisionMap: (vision: unknown) => Map<string, Set<string>> | null;
      createVisionResolver: () => { at: (events: any[], step: number) => Map<string, Set<string>> | null };
      visionPlayers: (map: Map<string, Set<string>> | null) => string[];
      visionCovers: (map: Map<string, Set<string>> | null, owner: string, q: number, r: number) => boolean;
    };
    // 只给一个空数组座位：整张 Map 仍成立（不能被当成「无视野数据」返回 null）。
    const onlyEmpty = fog.normalizeVisionMap({ player_a: [] })!;
    expect(onlyEmpty).not.toBeNull();
    expect(fog.visionPlayers(onlyEmpty)).toEqual(['player_a']);
    expect(onlyEmpty.get('player_a')!.size).toBe(0);
    expect(fog.visionCovers(onlyEmpty, 'player_a', 0, 0)).toBe(false);

    const map = fog.normalizeVisionMap({ player_a: [], player_b: ['1,0'] })!;
    expect(fog.visionPlayers(map)).toEqual(['player_a', 'player_b']);
    expect(fog.visionCovers(map, 'player_a', 0, 0)).toBe(false);
    expect(fog.visionCovers(map, 'player_b', 1, 0)).toBe(true);

    // 增量里的空数组同样保留座位（覆盖为空 Set，不能 delete 后回落全图）。
    const resolver = fog.createVisionResolver();
    const merged = resolver.at([
      { seq: 1, type: 'game_start', vision: { player_a: [], player_b: ['1,0'] } },
      { seq: 2, type: 'move', vision: { player_b: [] } },
    ], 1)!;
    expect(fog.visionPlayers(merged)).toEqual(['player_a', 'player_b']);
    expect(merged.get('player_b')!.size).toBe(0);
    expect(fog.visionCovers(merged, 'player_b', 1, 0)).toBe(false);
  });

  it('reports an explicit vision:null reveal separately from missing vision data', () => {
    const fog = loadFogView() as FogView & {
      createVisionResolver: () => {
        at: (events: any[], step: number, fallback?: unknown) => Map<string, Set<string>> | null;
        revealedAt: (events: any[], step: number) => boolean;
      };
    };
    const resolver = fog.createVisionResolver();
    const events: any[] = [
      { seq: 1, type: 'game_start', vision: { player_a: ['0,0'] } },
      { seq: 2, type: 'move' },
    ];
    expect(resolver.at(events, 1)).not.toBeNull();
    expect(resolver.revealedAt(events, 1)).toBe(false);

    // 旧回放 / 该步之前还没有任何 vision：null 是「缺数据」，不是揭雾。
    const legacy = [{ seq: 1, type: 'game_start' }, { seq: 2, type: 'move' }];
    expect(resolver.at(legacy, 1)).toBeNull();
    expect(resolver.revealedAt(legacy, 1)).toBe(false);

    events.push({ seq: 3, type: 'round_start', vision: null });
    expect(resolver.at(events, 2)).toBeNull();
    expect(resolver.revealedAt(events, 2)).toBe(true);
    // 揭雾只影响它之后：之前步骤仍按当时的视野还原。
    expect(resolver.revealedAt(events, 0)).toBe(false);
    expect(resolver.at(events, 0)).not.toBeNull();
    // 揭雾后继续追加事件：不再需要 vision 数据也保持全可见。
    events.push({ seq: 4, type: 'move' });
    expect(resolver.revealedAt(events, 3)).toBe(true);
  });
});
