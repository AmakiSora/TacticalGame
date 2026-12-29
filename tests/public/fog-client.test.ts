import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { getMapConfig, getMapConfigForMode, loadMaps, resetConfig } from '../../src/config/loader.js';

const read = (path: string) => readFileSync(path, 'utf8');
const PLAYER_PAGES = ['public/play.js', 'public/play-m.js'];
const SPECTATOR_PAGES = ['public/app.js', 'public/spectator-m.js'];

function slice(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from, `缺少 ${start}`).toBeGreaterThan(-1);
  expect(to, `${start} 之后缺少 ${end}`).toBeGreaterThan(from);
  return source.slice(from, to);
}

function loadRulesSheet(): { buildHtml: (config: any) => string } {
  const context: any = { window: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/rules-sheet.js'), context);
  return context.window.RulesSheet;
}

/** 在最小沙箱里执行客户端的 scoreBreakdown：隐藏分项必须提前返回，不能触碰 scoreTerms。 */
function loadScoreBreakdown(file: string): (score: any) => string {
  const fnSource = slice(read(file), 'function scoreBreakdown(score) {', 'function scoreRank(');
  const context: any = {
    scoreTerms: () => { throw new Error('hidden score must not be expanded'); },
    formatScore: (value: number) => String(value),
    esc: (value: string) => String(value),
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${fnSource}\nglobalThis.__breakdown = scoreBreakdown;`, context);
  return context.__breakdown;
}

describe('fog player pages', () => {
  it('loads the shared fog helpers and treats fog as a simultaneous mode', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);

      expect(source, page).toContain("import './fog.js';");
      // 浏览器里走 FogView；无 DOM 的 VM 沙箱回落到同口径字面量。
      expect(source, page).toContain('window.FogView.isSimultaneousMode(mode)');
      expect(source, page).toContain('window.FogView.isAnnihilationMode(mode)');
      expect(source, page).toContain("return mode === 'simultaneous' || mode === 'royale' || mode === 'fog';");
      expect(source, page).toContain("return mode === 'annihilation' || mode === 'royale';");
      // 入口谓词自带字面量（测试会单独切出执行），同样涵盖迷雾。
      expect(source, page).toMatch(/function isSimultaneous\(\) \{\r?\n  const mode = gameConfig\?\.mode;\r?\n  return mode === 'simultaneous' \|\| mode === 'royale' \|\| mode === 'fog';/);
      expect(source, page).toMatch(/function isSimultaneousLobby\(lobby\) \{\r?\n(?:.*\r?\n)?  const mode = lobby\?\.mode;\r?\n  return mode === 'simultaneous' \|\| mode === 'royale' \|\| mode === 'fog';/);
      // 模式标签可直接显示「迷雾」，而炮火/歼灭分支不因迷雾打开。
      expect(source, page).toContain("mode === 'fog' ? '迷雾+同时'");
      expect(source, page).not.toContain("mode === 'fog' || mode === 'annihilation'");
    }
  });

  it('takes units and fog projection from the authoritative GET response', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);

      expect(source, page).toContain('fog: null');
      expect(source, page).toContain("Object.prototype.hasOwnProperty.call(data, 'fog')");
      expect(source, page).toContain('window.FogView.normalizeProjection(data.fog)');
      expect(source, page).toContain('mergeFogUnits(data.units)');

      const merge = slice(source, 'function mergeFogUnits(units) {', 'function cellAt(');
      // 投影是权威集合：旧单位中被隐藏的条目要消失，只保留已阵亡记录。
      expect(merge, page).toContain('const next = new Map();');
      expect(merge, page).toContain('state.units = next;');
      expect(merge, page).toContain('unit.alive === false');
      expect(merge, page).not.toContain('ghost');
    }
  });

  it('darkens only server-hidden cells and never computes vision itself', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);
      const layer = slice(source, 'function drawFogLayer() {', 'function drawFogGhosts()');

      expect(layer, page).toContain('if (!fogEnabled() || state.fog.revealed) return;');
      expect(layer, page).toContain('window.FogView.cellHidden(state.fog, cell.q, cell.r)');
      expect(layer, page).toContain("'rgba(3, 7, 11, .64)'");
      // 地形仍可辨认：暗层是半透明填充，不是整块遮罩。
      expect(layer, page).not.toContain('globalCompositeOperation');
      expect(layer, page).not.toContain('vision');
    }
  });

  it('draws ghosts at 40% alpha with a dashed ring and question badge, outside selection', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);
      const ghosts = slice(source, 'function drawFogGhosts() {', 'function ');

      expect(ghosts, page).toContain('ctx.globalAlpha = .4;');
      expect(ghosts, page).toContain('ctx.setLineDash([4, 3]);');
      expect(ghosts, page).toContain("fillText('?'");
      expect(ghosts, page).toContain('drawUnitGlyph(ghost.type');
      // 残影只来自 lastSeen，不进 state.units，因此 entityAt 永远选不中它。
      expect(source, page).toContain('window.FogView.ghostsFor(state.fog, state.units)');
      const entityAt = slice(source, 'function entityAt(', 'function occupied(');
      expect(entityAt, page).not.toContain('ghost');
      expect(entityAt, page).not.toContain('FogView');
    }
  });

  it('marks attacks on cells without a visible unit as blind fire', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);

      expect(source, page).toContain('window.FogView.blindFireHint(state.fog, hasVisibleTarget)');
      expect(source, page).toContain("tone: 'blind'");
      expect(source, page).toContain("' | 盲射'");
      // 命中预测只遍历可见单位；残影不参与候选。
      const preview = slice(source, 'function aimPreview(', 'function drawChipAt(');
      expect(preview, page).toContain('entityAt(cell.q, cell.r)');
      expect(preview, page).not.toContain('ghostAt');
      expect(preview, page).toContain('hasVisibleTarget');
      // 迷雾不影响治疗：只有攻击才补盲射角标。
      expect(preview, page).toContain('if (!isHeal && fogEnabled())');
    }
  });

  it('shows ghost and hidden-cell notes on hover without making ghosts entities', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);

      expect(source, page).toContain('残影 ${UNIT_NAMES[ghost.type] || \'单位\'} ${ghost.hp}/${ghost.maxHp}（第${ghost.seenRound}轮）');
      expect(source, page).toContain("' | 视野外'");
      expect(source, page).toContain('window.FogView.ghostAt(state.fog, state.units');
    }
  });

  it('passes the player token on the SSE URL because EventSource cannot set headers', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);

      expect(source, page).toContain('const authQuery = myToken ?');
      expect(source, page).toContain('${authQuery}');
      expect(source, page).toContain('?after=${lastSeq}');
    }
  });
});

describe('fog score privacy', () => {
  it('renders hidden opponent breakdowns as masked copy instead of zero terms', () => {
    for (const page of [...PLAYER_PAGES, ...SPECTATOR_PAGES]) {
      const source = read(page);
      expect(source, page).toContain("if (score?.hidden) return '<div class=\"score-breakdown score-breakdown-masked\">对手分项不可见（迷雾）</div>';");

      const breakdown = loadScoreBreakdown(page);
      const html = breakdown({ hidden: true, total: 292.2 });
      expect(html, page).toContain('对手分项不可见（迷雾）');
      expect(html, page).not.toContain('敌方总部伤害');
      expect(html, page).not.toContain('×');
    }
  });

  it('styles the masked breakdown on every score panel stylesheet', () => {
    for (const file of ['public/style.css', 'public/play.css', 'public/play-m.css', 'public/spectator-m.css']) {
      expect(read(file), file).toContain('.score-breakdown.score-breakdown-masked');
    }
  });
});

describe('fog spectator pages', () => {
  it('discovers fog games anonymously, then retries with X-Spectator-Token', () => {
    for (const page of SPECTATOR_PAGES) {
      const source = read(page);
      const meta = slice(source, 'async function fetchSpectatorMeta(', 'function setFogLock(');

      expect(source, page).toContain("const SPECTATOR_TOKEN_PREFIX = 'tacticalGame.spectator.';");
      expect(source, page).toContain('new URLSearchParams(window.location.search)');
      expect(source, page).toContain("const fromUrl = stripSpectatorTokenFromUrl();");
      expect(meta, page).toContain('const token = readSpectatorTokenFor(id);');
      expect(source, page).toContain('function isSimultaneousReplay() {');
      expect(source, page).toContain("return mode === 'simultaneous' || mode === 'royale' || mode === 'fog';");
      expect(meta, page).toContain('publicData.config?.mode === \'fog\' || publicData.fog?.enabled === true');
      // 非迷雾局不受陈旧令牌影响。
      expect(meta, page).toContain('if (!fogGame) return { data: publicData, fogGame: false };');
      expect(meta, page).toContain("headers: { 'X-Spectator-Token': token }");
      expect(meta, page).toContain('authed.status === 401');
    }
  });

  it('shows a token-required lock instead of rebuilding the board from projected events', () => {
    for (const page of SPECTATOR_PAGES) {
      const source = read(page);
      const locked = slice(source, 'function showFogLocked(', 'async function loadGameState(');
      const load = slice(source, 'async function loadGameState(', 'function subscribeSse(');

      expect(source, page).toContain("'迷雾+同时对局需要观战令牌。'");
      expect(source, page).toContain("'观战令牌无效，无法查看迷雾对局。'");
      // 锁定页只消费公开字段（地图/总部/据点/轮次），并清空事件，绝不用半量事件重放。
      expect(locked, page).toContain('state.map = cloneMapPayload(data?.map || {})');
      expect(locked, page).toContain('data?.headquarters');
      expect(locked, page).toContain('allEvents = [];');
      expect(locked, page).not.toContain('/events');
      // loadGameState 在请求事件流之前就分流到锁定页。
      expect(load, page).toContain('if (meta.fogGame && meta.locked) {');
      expect(load.indexOf('meta.fogGame && meta.locked')).toBeLessThan(load.indexOf('/events'));
    }
  });

  it('never fabricates adjudication scores on the locked public view', () => {
    for (const page of SPECTATOR_PAGES) {
      const source = read(page);

      expect(source, page).toContain('let fogLockedView = false;');
      // 隐藏裁决时不再回落到本地补算，分项全 0 的"算式"不得出现在公开页。
      const live = slice(source, 'function liveAdjudicationScores(', 'function liveAdjudicationRankings(');
      expect(live, page).toContain('if (fogLockedView) return null;');
      expect(source, page).toContain('迷雾对局需观战令牌查看裁决');

      const locked = slice(source, 'function showFogLocked(', 'async function loadGameState(');
      expect(locked, page).toContain('fogLockedView = true;');
      expect(locked.indexOf('fogLockedView = true;')).toBeLessThan(locked.indexOf('renderSidebar()'));

      const clear = slice(source, 'function clearFogLock(', 'function showFogLocked(');
      expect(clear, page).toContain('fogLockedView = false;');

      // 导入回放自带事件，不再沿用锁定页的遮罩/裁决屏蔽（遮罩也要真的收起）。
      const imported = slice(source, 'function loadImportedReplay(', 'function importJson(');
      expect(imported, page).toContain('clearFogLock();');
      expect(imported, page).toContain('liveFogGame = false;');
      expect(imported, page).not.toContain('setFogLock(');
    }
  });

  it('hides the desktop fog lock once a valid token is loaded', () => {
    // 桌面端没有全局 .hidden 规则，.fog-lock 自己声明了 display:flex，必须显式收起。
    const css = read('public/style.css');
    expect(css).toMatch(/\.fog-lock\.hidden\s*\{\s*display:\s*none;?\s*\}/);
    expect(read('public/spectator-m.css')).toContain('body.spectator-m-shell .hidden');
  });

  it('uses query tokens for SSE and resets fog state when switching games', () => {
    for (const page of SPECTATOR_PAGES) {
      const source = read(page);

      expect(source, page).toContain('const token = readSpectatorTokenFor(id);');
      expect(source, page).toContain('const authQuery = liveFogGame && token && !fogPublicTerminal ?');
      expect(source, page).toContain('spectatorToken=${encodeURIComponent(token)}');
      expect(slice(source, 'function resetLoadedGame(', 'function ')).toContain('liveFogGame = false;');
      expect(slice(source, 'function resetLoadedGame(', 'function ')).toContain('fogPublicTerminal = false;');
      expect(source, page).toContain('clearFogLock();');
    }
  });

  it('offers a spectator token field on desktop and mobile settings', () => {
    expect(read('public/spectator.html')).toContain('id="settings-spectator-token"');
    expect(read('public/spectator.html')).toContain('id="btn-save-spectator-token"');
    expect(read('public/spectator-m.html')).toContain('id="settings-spectator-token"');
    expect(read('public/spectator-m.html')).toContain('id="btn-save-spectator-token"');
    expect(read('public/spectator.html')).toContain('id="fog-lock"');
    expect(read('public/spectator-m.html')).toContain('id="fog-lock"');
    expect(read('public/style.css')).toContain('.fog-lock');
    expect(read('public/spectator-m.css')).toContain('.fog-lock');
    for (const page of SPECTATOR_PAGES) {
      expect(read(page), page).toContain('function saveSpectatorTokenFromSettings()');
    }
  });
});

/**
 * 旧固化事件的匿名 game_start 可能没有公开地图（4.0.0 时期的 public 载荷只含轮号，新局带公开地形），
 * 无座用户（房主旁观）点「进入游戏」时 state.cells 为空。enterGame 必须先把
 * 无 token 用户转去观战页，不能被 cells 判空拦下弹「获取对局状态失败」。
 */
function loadEnterGame(file: string, options: { myToken: string | null; cells?: number; ok?: boolean; spectatorToken?: string | null }) {
  const source = read(file);
  // enterGame 现在经 spectatorPageUrl 拼观战链接：连同上面的助手一起切出来执行。
  const helperStart = source.indexOf('function spectatorPageUrl(page) {');
  const start = helperStart >= 0 ? helperStart : source.indexOf('async function enterGame() {');
  const end = source.indexOf('\n// 刷新/重开后用本地会话回到对局', start);
  expect(start, `${file} 缺少 enterGame`).toBeGreaterThan(-1);
  expect(end, `${file} enterGame 之后缺少 reconnectSavedSession 注释`).toBeGreaterThan(start);
  const body = source.slice(start, end);
  const toast = vi.fn();
  const location = { href: '' };
  const joinPanel = { classList: { add: vi.fn(), remove: vi.fn() } };
  const gameUI = { classList: { add: vi.fn(), remove: vi.fn() } };
  const subscribeSse = vi.fn();
  const context: any = {
    gameId: 'fog-entry-game',
    lobbyPollSession: 0,
    document: { hidden: false, getElementById: () => null },
    closeMapDialog: vi.fn(),
    startSeatSync: vi.fn(),
    loadFullState: vi.fn(async () => options.ok !== false),
    state: { cells: Array.from({ length: options.cells ?? 0 }, () => ({})) },
    myToken: options.myToken,
    spectatorToken: options.spectatorToken ?? null,
    toast,
    window: { location },
    stopLobbyPolling: vi.fn(),
    stopAvailableGamesRefresh: vi.fn(),
    sse: null,
    els: { joinPanel, gameUI },
    subscribeSse,
    drawBoard: vi.fn(),
    renderSidebar: vi.fn(),
    statusBadge: vi.fn(),
    requestAnimationFrame: vi.fn(),
    fitBoardToViewport: vi.fn(),
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${body}\nglobalThis.__enterGame = enterGame;`, context);
  return { enterGame: context.__enterGame as () => Promise<void>, toast, location, subscribeSse, joinPanel, gameUI };
}

describe('fog anonymous game entry', () => {
  it('sends a seatless host to the spectator page before the empty-map guard', async () => {
    for (const page of PLAYER_PAGES) {
      const h = loadEnterGame(page, { myToken: null, cells: 0 });
      await h.enterGame();

      expect(h.toast, page).not.toHaveBeenCalled();
      expect(h.subscribeSse, page).not.toHaveBeenCalled();
      expect(h.location.href, page).toBe(
        page === 'public/play-m.js'
          ? '/spectator-m.html?gameId=fog-entry-game'
          : '/spectator.html?gameId=fog-entry-game',
      );
    }
  });

  it('carries the host spectator token into the spectator URL and omits it without one', async () => {
    for (const page of PLAYER_PAGES) {
      const token = 'tok/en +?';
      const withToken = loadEnterGame(page, { myToken: null, cells: 0, spectatorToken: token });
      await withToken.enterGame();
      const pageName = page === 'public/play-m.js' ? 'spectator-m.html' : 'spectator.html';
      expect(withToken.location.href, page).toBe(
        `/${pageName}?gameId=fog-entry-game&spectatorToken=${encodeURIComponent(token)}`,
      );

      // 非迷雾局建房响应没有令牌（null / 空串）：链接不得留下空参数。
      const withoutToken = loadEnterGame(page, { myToken: null, cells: 0, spectatorToken: '' });
      await withoutToken.enterGame();
      expect(withoutToken.location.href, page).toBe(`/${pageName}?gameId=fog-entry-game`);
    }
  });

  it('keeps the state-load error for seated players with an empty board', async () => {
    for (const page of PLAYER_PAGES) {
      const h = loadEnterGame(page, { myToken: 'player-token', cells: 0 });
      await h.enterGame();

      expect(h.toast, page).toHaveBeenCalledWith('获取对局状态失败，请稍后重试', 'err');
      expect(h.location.href, page).toBe('');
    }
  });

  it('still enters the board for a seated player with a loaded map', async () => {
    for (const page of PLAYER_PAGES) {
      const h = loadEnterGame(page, { myToken: 'player-token', cells: 4 });
      await h.enterGame();

      expect(h.toast, page).not.toHaveBeenCalled();
      expect(h.location.href, page).toBe('');
      expect(h.subscribeSse, page).toHaveBeenCalledTimes(1);
      expect(h.joinPanel.classList.add, page).toHaveBeenCalledWith('hidden');
      expect(h.gameUI.classList.remove, page).toHaveBeenCalledWith('hidden');
    }
  });

  it('keeps the token branch ahead of the cells guard in source order', () => {
    for (const page of PLAYER_PAGES) {
      const source = read(page);
      const start = source.indexOf('async function enterGame() {');
      expect(start, page).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf('\n// 刷新/重开后用本地会话回到对局', start));
      const tokenBranch = body.indexOf('if (!myToken) {');
      const cellsGuard = body.indexOf('!state.cells.length');
      expect(tokenBranch, page).toBeGreaterThan(-1);
      expect(cellsGuard, page).toBeGreaterThan(-1);
      expect(tokenBranch, page).toBeLessThan(cellsGuard);
    }
  });
});

/** 在最小沙箱里执行观战元数据探测：终局迷雾局匿名不得再被锁。 */
function loadSpectatorMeta(file: string, publicData: any, options: { token?: string | null; tokens?: Record<string, string>; authed?: any } = {}) {
  const source = read(file);
  const start = source.indexOf('async function fetchSpectatorMeta(');
  const end = source.indexOf('function setFogLock(', start);
  expect(start, `${file} 缺少 fetchSpectatorMeta`).toBeGreaterThan(-1);
  expect(end, `${file} fetchSpectatorMeta 之后缺少 setFogLock`).toBeGreaterThan(start);
  const body = source.slice(start, end);
  const calls: Array<{ url: string; authed: boolean }> = [];
  const fetchMock = vi.fn(async (url: string, init?: { headers?: unknown }) => {
    const authed = Boolean(init?.headers);
    calls.push({ url, authed });
    if (!authed) return { ok: true, status: 200, json: async () => publicData };
    return options.authed ?? { ok: true, status: 200, json: async () => ({ ...publicData, authed: true }) };
  });
  // 令牌按对局取：默认对任何 id 都给 options.token；tokens 用来看 A 局令牌不会出现在 B 局。
  const context: any = {
    fetch: fetchMock,
    readSpectatorTokenFor: (id: string) => options.tokens?.[id] ?? options.token ?? '',
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${body}\nglobalThis.__meta = fetchSpectatorMeta;`, context);
  return { meta: context.__meta as (id: string) => Promise<any>, calls };
}

describe('fog finished games are public', () => {
  it('unlocks a finished fog game for an anonymous spectator', async () => {
    for (const page of SPECTATOR_PAGES) {
      const publicData = {
        phase: 'game_over',
        config: { mode: 'fog' },
        fog: { enabled: true, revealed: true },
        result: { winner: 'player_b' },
      };
      const h = loadSpectatorMeta(page, publicData);
      const meta = await h.meta('finished-game');

      expect(meta, page).toMatchObject({ fogGame: true, locked: false, unauthorized: false });
      expect(meta.data, page).toBe(publicData);
      // 终局不造特权头：只做一次匿名 GET，全量事件交给匿名 /events。
      expect(h.calls, page).toEqual([{ url: '/api/games/finished-game', authed: false }]);
    }
  });

  it('treats a stored terminal result as finished even without phase', async () => {
    for (const page of SPECTATOR_PAGES) {
      const publicData = { config: { mode: 'fog' }, fog: { enabled: true }, result: { winner: 'player_a' } };
      const meta = await loadSpectatorMeta(page, publicData).meta('finished-game');

      expect(meta, page).toMatchObject({ fogGame: true, locked: false, unauthorized: false });
    }
  });

  it('keeps an in-progress fog game locked without a token', async () => {
    for (const page of SPECTATOR_PAGES) {
      const publicData = { phase: 'active', config: { mode: 'fog' }, fog: { enabled: true, revealed: false }, result: null };
      const h = loadSpectatorMeta(page, publicData);
      const meta = await h.meta('live-game');

      expect(meta, page).toMatchObject({ fogGame: true, locked: true, unauthorized: false });
      expect(h.calls, page).toHaveLength(1);
    }
  });

  it('keeps the token path for live games and the unlocked data for finished ones', async () => {
    for (const page of SPECTATOR_PAGES) {
      const live = { phase: 'active', config: { mode: 'fog' }, fog: { enabled: true }, result: null };
      const withToken = loadSpectatorMeta(page, live, { token: 'spectator-token' });
      const liveMeta = await withToken.meta('live-game');

      expect(liveMeta, page).toMatchObject({ fogGame: true, locked: false });
      expect(liveMeta.data, page).toMatchObject({ authed: true });
      expect(withToken.calls.map(call => call.authed), page).toEqual([false, true]);

      const finished = { phase: 'game_over', config: { mode: 'fog' }, fog: { enabled: true }, result: { winner: 'player_a' } };
      const finishedMeta = await loadSpectatorMeta(page, finished, { token: 'spectator-token' }).meta('finished-game');
      expect(finishedMeta, page).toMatchObject({ fogGame: true, locked: false, unauthorized: false });
    }
  });

  it('still reports a bad token on a live fog game', async () => {
    for (const page of SPECTATOR_PAGES) {
      const live = { phase: 'active', config: { mode: 'fog' }, fog: { enabled: true }, result: null };
      const h = loadSpectatorMeta(page, live, {
        token: 'bad-token',
        authed: { ok: false, status: 401, json: async () => ({}) },
      });
      const meta = await h.meta('live-game');

      expect(meta, page).toMatchObject({ fogGame: true, locked: true, unauthorized: true });
    }
  });

  it('never sends another game token when probing this game', async () => {
    for (const page of SPECTATOR_PAGES) {
      const live = { phase: 'active', config: { mode: 'fog' }, fog: { enabled: true }, result: null };
      const h = loadSpectatorMeta(page, live, { tokens: { 'game-a': 'token-a' } });
      const meta = await h.meta('game-b');

      // A 局令牌不得出现在 B 局的探测请求里（否则 B 局会 401，甚至跨局带权限）。
      expect(meta, page).toMatchObject({ fogGame: true, locked: true, unauthorized: false });
      expect(h.calls, page).toEqual([{ url: '/api/games/game-b', authed: false }]);
    }
  });

  it('loads unlocked games through the anonymous events path without privileged headers', () => {
    for (const page of SPECTATOR_PAGES) {
      const source = read(page);
      const load = slice(source, 'async function loadGameState(', 'function subscribeSse(');
      // 无令牌与终局都走匿名 /events：终局不再出示本地残留令牌，也不另造特权头。
      expect(load, page).toContain("fogPublicTerminal = Boolean(meta.fogGame && (meta.data?.phase === 'game_over' || meta.data?.result));");
      expect(load, page).toContain('const token = readSpectatorTokenFor(id);');
      expect(load, page).toContain('const headers = meta.fogGame && token && !fogPublicTerminal ?');
      expect(load, page).toContain("{ 'X-Spectator-Token': token } : {}");
    }
  });
});

/** 抽出真实 loadGameState + subscribeSse：终局加载与 SSE 都不得再出示本地残留令牌。 */
function loadSpectatorLoad(file: string, options: { token?: string | null; tokens?: Record<string, string>; meta: any; events?: any[] }) {
  const source = read(file);
  const start = source.indexOf('async function loadGameState(');
  const endMarker = file === 'public/app.js' ? "canvas.addEventListener('mousemove'" : 'function updateHoverFromPoint(';
  const end = source.indexOf(endMarker, start);
  expect(start, `${file} 缺少 loadGameState`).toBeGreaterThan(-1);
  expect(end, `${file} loadGameState/subscribeSse 之后缺少分节标记`).toBeGreaterThan(start);
  const body = source.slice(start, end);
  const urls: string[] = [];
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ events: options.events ?? [] }) }));
  class FakeEventSource {
    onmessage: ((e: any) => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    constructor(readonly url: string) { urls.push(url); }
    close() { this.closed = true; }
  }
  const fetchSpectatorMeta = vi.fn(async () => options.meta);
  const showFogLocked = vi.fn();
  const startFogUnlockPoll = vi.fn();
  const stopFogUnlockPoll = vi.fn();
  const factory = new Function(
    'fetchSpectatorMeta', 'fetch', 'EventSource', 'readSpectatorTokenFor',
    'showFogLocked', 'startFogUnlockPoll', 'stopFogUnlockPoll',
    `let gameLoadVersion = 0;
     let liveSse = null;
     let importedReplayMeta = null;
     let pinnedReplayStep = false;
     let liveFogGame = false;
     let fogPublicTerminal = false;
     let gameConfig = null;
     let playerNames = Object.fromEntries(['player_a','player_b','player_c','player_d'].map(o => [o, '玩家 ' + o.slice(-1).toUpperCase()]));
     let currentStep = -1;
     let allEvents = [];
     let state = { cells: [] };
     const statusEl = { textContent: '' };
     const forceAdjudicateBtn = { disabled: false };
     function pausePlayback() {}
     function clearFogLock() {}
     function defaultPlayerNames() { return {}; }
     function buildTimelineMarkers() {}
     function rebuildToStep() {}
     function renderEventLog() {}
     function renderDrawerEventLog() {}
     function updateControls() {}
     function stepForward() {}
     function createEmptyState() { return { cells: [] }; }
     function drawBoard() {}
     function renderSidebar() {}
     function renderDetail() {}
     const boardAnimation = { reset() {}, syncState() {} };
     ${body}
     return {
       loadGameState, subscribeSse, statusEl,
       snapshot: () => ({ liveFogGame, fogPublicTerminal, allEvents }),
     };`,
  );
  const api = factory(
    fetchSpectatorMeta, fetchMock, FakeEventSource,
    (id: string) => options.tokens?.[id] ?? options.token ?? '',
    showFogLocked, startFogUnlockPoll, stopFogUnlockPoll,
  );
  return { ...api, urls, fetchMock, fetchSpectatorMeta, showFogLocked, startFogUnlockPoll, stopFogUnlockPoll };
}

describe('fog terminal games drop any leftover spectator token', () => {
  it('sends no token to /events or SSE once the fog game is over', async () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadSpectatorLoad(page, {
        token: 'stale-token',
        meta: { fogGame: true, locked: false, unauthorized: false, data: { phase: 'game_over', result: { winner: 'player_a' } } },
        events: [{ seq: 1, type: 'game_start' }, { seq: 2, type: 'game_over' }],
      });

      expect(await h.loadGameState('finished-game'), page).toBeUndefined();
      expect(h.snapshot().fogPublicTerminal, page).toBe(true);
      expect(h.fetchMock, page).toHaveBeenCalledTimes(1);
      expect(h.fetchMock.mock.calls[0][0], page).toBe('/api/games/finished-game/events');
      // 终局匿名分支：本地陈旧令牌不进请求头，页面不会被它打进 401。
      expect(h.fetchMock.mock.calls[0][1]?.headers, page).toEqual({});
      expect(h.showFogLocked, page).not.toHaveBeenCalled();
      expect(h.statusEl.textContent, page).not.toContain('观战令牌');
      expect(h.snapshot().allEvents, page).toHaveLength(2);

      h.subscribeSse('finished-game');
      expect(h.urls, page).toEqual(['/api/games/finished-game/events?after=2']);
    }
  });

  it('keeps the anonymous finished-game load when no token is stored', async () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadSpectatorLoad(page, {
        token: null,
        meta: { fogGame: true, locked: false, unauthorized: false, data: { phase: 'game_over' } },
        events: [{ seq: 1 }],
      });
      await h.loadGameState('finished-game');

      expect(h.fetchMock.mock.calls[0][1]?.headers, page).toEqual({});
      h.subscribeSse('finished-game');
      expect(h.urls, page).toEqual(['/api/games/finished-game/events?after=1']);
    }
  });

  it('still sends the token for a live fog game and keeps the 401 lock', async () => {
    for (const page of SPECTATOR_PAGES) {
      const live = loadSpectatorLoad(page, {
        token: 'live-token',
        meta: { fogGame: true, locked: false, data: { phase: 'active', config: { mode: 'fog' } } },
        events: [{ seq: 7 }],
      });
      await live.loadGameState('live-game');

      expect(live.snapshot().fogPublicTerminal, page).toBe(false);
      expect(live.fetchMock.mock.calls[0][1]?.headers, page).toEqual({ 'X-Spectator-Token': 'live-token' });
      live.subscribeSse('live-game');
      expect(live.urls, page).toEqual(['/api/games/live-game/events?after=7&spectatorToken=live-token']);

      const bad = loadSpectatorLoad(page, {
        token: 'bad-token',
        meta: { fogGame: true, locked: true, unauthorized: true, data: { phase: 'active' } },
      });
      expect(await bad.loadGameState('live-game'), page).toBe(false);
      expect(bad.showFogLocked, page).toHaveBeenCalledWith({ phase: 'active' }, true);
      expect(bad.startFogUnlockPoll, page).toHaveBeenCalledWith('live-game');
      expect(bad.fetchMock, page).not.toHaveBeenCalled();
    }
  });

  it('sends each game only its own token on /events and SSE', async () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadSpectatorLoad(page, {
        tokens: { 'game-a': 'token-a' },
        meta: { fogGame: true, locked: false, data: { phase: 'active' } },
        events: [{ seq: 1 }],
      });

      await h.loadGameState('game-b');
      expect(h.fetchMock.mock.calls[0][1]?.headers, page).toEqual({});
      h.subscribeSse('game-b');
      expect(h.urls.at(-1), page).toBe('/api/games/game-b/events?after=1');

      await h.loadGameState('game-a');
      expect(h.fetchMock.mock.calls[1][1]?.headers, page).toEqual({ 'X-Spectator-Token': 'token-a' });
      h.subscribeSse('game-a');
      expect(h.urls.at(-1), page).toBe('/api/games/game-a/events?after=1&spectatorToken=token-a');
    }
  });

  it('clears the terminal flag when a later selection is a live game', async () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadSpectatorLoad(page, {
        token: 'live-token',
        meta: { fogGame: true, locked: false, data: { phase: 'game_over' } },
      });
      await h.loadGameState('finished-game');
      expect(h.snapshot().fogPublicTerminal, page).toBe(true);

      h.fetchSpectatorMeta.mockResolvedValueOnce({ fogGame: true, locked: false, data: { phase: 'active' } });
      await h.loadGameState('live-game');
      expect(h.snapshot().fogPublicTerminal, page).toBe(false);
      expect(h.fetchMock.mock.calls[1][1]?.headers, page).toEqual({ 'X-Spectator-Token': 'live-token' });
      h.subscribeSse('live-game');
      expect(h.urls.at(-1), page).toContain('spectatorToken=live-token');
    }
  });
});

/** 抽出终局解锁慢轮询块，外部注入元数据探测与加载桩，便于 fake timers 驱动。 */
function loadFogUnlockPoll(file: string) {
  const source = read(file);
  const start = source.indexOf('// 已打开的锁定观战页要能自己醒过来');
  const end = source.indexOf('function setFogLock(', start);
  expect(start, `${file} 缺少终局解锁轮询块`).toBeGreaterThan(-1);
  expect(end, `${file} 轮询块之后缺少 setFogLock`).toBeGreaterThan(start);
  const block = source.slice(start, end);
  const gameSelect = { value: '' };
  const statusEl = { textContent: '' };
  const fetchSpectatorMeta = vi.fn(async () => ({ fogGame: true, locked: true }));
  const loadGameState = vi.fn(async () => true);
  const subscribeSse = vi.fn();
  const factory = new Function(
    'fetchSpectatorMeta', 'loadGameState', 'subscribeSse', 'gameSelect', 'statusEl',
    `${block}\nreturn { startFogUnlockPoll, stopFogUnlockPoll, FOG_UNLOCK_POLL_MS };`,
  );
  const api = factory(fetchSpectatorMeta, loadGameState, subscribeSse, gameSelect, statusEl);
  return { ...api, fetchSpectatorMeta, loadGameState, subscribeSse, gameSelect, statusEl };
}

describe('fog locked spectator page auto-unlocks when the game ends', () => {
  it('unlocks on the next poll and loads the full anonymous view', async () => {
    vi.useFakeTimers();
    try {
      for (const page of SPECTATOR_PAGES) {
        const h = loadFogUnlockPoll(page);
        h.gameSelect.value = 'game-1';
        h.fetchSpectatorMeta
          .mockResolvedValueOnce({ fogGame: true, locked: true })
          .mockResolvedValue({ fogGame: true, locked: false });

        h.startFogUnlockPoll('game-1');
        // 慢轮询：先等一轮，不在锁定页渲染时立刻请求。
        expect(h.fetchSpectatorMeta, page).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(1);
        expect(h.loadGameState, page).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(2);
        expect(h.loadGameState, page).toHaveBeenCalledTimes(1);
        expect(h.loadGameState.mock.calls[0][0], page).toBe('game-1');
        expect(h.subscribeSse, page).toHaveBeenCalledWith('game-1');
        expect(h.statusEl.textContent, page).toContain('已解锁');

        // 解锁后不再轮询。
        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS * 3);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(2);
        h.stopFogUnlockPoll();
        vi.clearAllTimers();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps polling quietly while the fog game is still live', async () => {
    vi.useFakeTimers();
    try {
      for (const page of SPECTATOR_PAGES) {
        const h = loadFogUnlockPoll(page); // 每轮都 locked
        h.startFogUnlockPoll('game-1');

        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS * 2);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(2);
        expect(h.loadGameState, page).not.toHaveBeenCalled();
        expect(h.statusEl.textContent, page).toBe('');
        h.stopFogUnlockPoll();
        vi.clearAllTimers();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps exactly one timer when the locked page re-initializes', async () => {
    vi.useFakeTimers();
    try {
      for (const page of SPECTATOR_PAGES) {
        const h = loadFogUnlockPoll(page);
        h.startFogUnlockPoll('game-1');
        h.startFogUnlockPoll('game-1');
        h.startFogUnlockPoll('game-1');

        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(1);
        h.stopFogUnlockPoll();
        vi.clearAllTimers();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the pending poll when the page or game changes', async () => {
    vi.useFakeTimers();
    try {
      for (const page of SPECTATOR_PAGES) {
        const h = loadFogUnlockPoll(page);
        h.startFogUnlockPoll('game-1');
        h.stopFogUnlockPoll(); // 切走/卸载
        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS * 2);
        expect(h.fetchSpectatorMeta, page).not.toHaveBeenCalled();

        // 换局后旧 tick 不生效，只为新对局保留一个定时器。
        h.startFogUnlockPoll('game-1');
        h.startFogUnlockPoll('game-2');
        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(1);
        expect(h.fetchSpectatorMeta.mock.calls[0][0], page).toBe('game-2');
        h.stopFogUnlockPoll();
        vi.clearAllTimers();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('survives a failed poll with a single timer', async () => {
    vi.useFakeTimers();
    try {
      for (const page of SPECTATOR_PAGES) {
        const h = loadFogUnlockPoll(page);
        h.fetchSpectatorMeta
          .mockRejectedValueOnce(new Error('network'))
          .mockResolvedValueOnce({ fogGame: true, locked: true })
          .mockResolvedValue({ fogGame: true, locked: false });
        h.startFogUnlockPoll('game-1');

        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(2);
        expect(h.loadGameState, page).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(h.FOG_UNLOCK_POLL_MS);
        expect(h.fetchSpectatorMeta, page).toHaveBeenCalledTimes(3);
        expect(h.loadGameState, page).toHaveBeenCalledTimes(1);
        h.stopFogUnlockPoll();
        vi.clearAllTimers();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts the poll only on the locked branch and clears it on every reset path', () => {
    for (const page of SPECTATOR_PAGES) {
      const source = read(page);
      const load = slice(source, 'async function loadGameState(', 'function subscribeSse(');
      expect(load, page).toContain('stopFogUnlockPoll();');
      expect(load, page).toContain('startFogUnlockPoll(id);');
      expect(load.indexOf('startFogUnlockPoll(id);'), page)
        .toBeGreaterThan(load.indexOf('showFogLocked(meta.data, meta.unauthorized);'));

      expect(slice(source, 'function resetLoadedGame(', 'function forceAdjudicateCurrentGame('), page)
        .toContain('stopFogUnlockPoll();');
      expect(slice(source, 'function loadImportedReplay(', 'function importJson('), page)
        .toContain('stopFogUnlockPoll();');
      expect(source, page).toContain("window.addEventListener('pagehide', stopFogUnlockPoll);");
    }
  });
});

describe('fog presentation', () => {
  it('labels fog on home, stats, arena-stats and — since 4.2.0 — the arena eval console', () => {
    expect(read('public/index.html')).toContain('mode-badge mode-fog');
    expect(read('public/index.html')).toContain('同时回合 × 视野迷雾');
    expect(read('public/index.css')).toContain('.mode-fog {');
    expect(read('public/stats.js')).toContain("fog: '迷雾+同时'");
    expect(read('public/arena-stats.js')).toContain("fog: '迷雾+同时'");
    // 4.2.0 起迷雾进入竞技场：评估控制台的本地模式表、清空旧局筛选与三人模式表都带 fog，
    // 标签与其他页面同口径「迷雾+同时」。
    const arena = read('public/arena.js');
    expect(arena).toContain("fog: '迷雾+同时'");
    expect(arena).toContain("['fog', '迷雾+同时']");
    expect(arena).toContain("'simultaneous', 'royale', 'fog']");
  });

  it('renders fog rules and event copy from the server config only', () => {
    const RulesSheet = loadRulesSheet();
    const fogHarbor = JSON.parse(read('maps/fog-harbor.json'));
    const html = RulesSheet.buildHtml(fogHarbor);

    expect(html).toContain('迷雾+同时（同时 × 视野迷雾）');
    expect(html).toContain('全程迷雾，终局公开');
    expect(html).toContain('侦察兵 4 · 远程兵 3 · 步兵 2 · 支援兵 2 · 重装 1');
    expect(html).toContain('阻挡地形挡视线，水域不挡');
    expect(html).toContain('本模式无炮火、无先手贴目');
    expect(html).toContain('揭雾');
    // 追赶补给参数来自地图 balance.comebackSupply（雾港第 5 轮起）。
    expect(html).toContain('第 5 轮起落后领先者 40%');
    expect(html).toContain('追赶补给 +12');
    expect(html).not.toContain('炮火规则');

    // 同时回合的覆盖形状列对迷雾同样生效。
    expect(html).toContain('直线 2 格');
    const source = read('public/rules-sheet.js');
    expect(source).toContain("mode === 'simultaneous' || mode === 'royale' || mode === 'fog'");
  });

  it('renders the dual-lanes fog variant from its resolved server config', () => {
    loadMaps();
    try {
      const fog = getMapConfigForMode('dual-lanes', 'fog');
      const html = loadRulesSheet().buildHtml(fog);
      expect(html).toContain('迷雾+同时（同时 × 视野迷雾）');
      expect(html).toContain('全程迷雾，终局公开');
      expect(html).toContain('侦察兵 4 · 远程兵 3 · 步兵 2 · 支援兵 2 · 重装 1');
      expect(html).toContain('本模式无炮火、无先手贴目');
      expect(html).not.toContain('炮火规则');
    } finally {
      resetConfig();
    }
  });

  it('renders the standoff fog variant with its compressed vision, reveal round and tempered economy', () => {
    loadMaps();
    try {
      const fog = getMapConfigForMode('standoff', 'fog');
      const html = loadRulesSheet().buildHtml(fog);
      expect(html).toContain('迷雾+同时（同时 × 视野迷雾）');
      // 按图压缩的视野与第 16 轮揭雾；经济覆盖按变体显示（基础收入 / 补给站收入 6，18 轮）。
      expect(html).toContain('第 16 轮起全图公开');
      expect(html).toContain('侦察兵 3 · 远程兵 2 · 步兵 2 · 支援兵 1 · 重装 1');
      expect(html).toContain('<b>第 16 轮</b>揭雾');
      expect(html).toContain('<b>18</b>回合上限');
      expect(html).toContain('<b>6</b>基础收入');
      expect(html).toContain('<td>+6</td>');
      expect(html).toContain('第 4 轮起落后领先者 40% 时每轮追赶补给 +12。');
      expect(html).toContain('本模式无炮火、无先手贴目');
      // 默认同时模式仍按基线渲染：15 轮、基础收入 8、没有迷雾说明。
      const simultaneous = loadRulesSheet().buildHtml(getMapConfig('standoff'));
      expect(simultaneous).toContain('<b>15</b>回合上限');
      expect(simultaneous).toContain('<b>8</b>基础收入');
      expect(simultaneous).not.toContain('视野半径');
    } finally {
      resetConfig();
    }
  });
});

/** 在最小沙箱里执行 fogRevealBadge：注入 gameConfig / state / currentTurnNumber。 */
function loadFogRevealBadge(file: string): (cfg: any, st: any, round: number) => string {
  const fnSource = slice(read(file), 'function fogRevealBadge() {', 'function statusBadge(');
  const context: any = {};
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${fnSource}\nglobalThis.__badge = fogRevealBadge;`, context);
  return (cfg, st, round) => {
    context.gameConfig = cfg;
    context.state = st;
    context.currentTurnNumber = () => round;
    return context.__badge();
  };
}

describe('fog reveal countdown', () => {
  it('counts down to the reveal round, switches to revealed, and stays silent otherwise', () => {
    for (const page of PLAYER_PAGES) {
      const badge = loadFogRevealBadge(page);
      const cfg = { mode: 'fog', fog: { revealFromRound: 22 } };
      expect(badge(cfg, { fog: { revealed: false } }, 20), page).toContain('距揭雾 2 轮');
      expect(badge(cfg, { fog: { revealed: false } }, 22), page).toContain('已揭雾');
      expect(badge(cfg, { fog: { revealed: true } }, 5), page).toContain('已揭雾');
      // 全程迷雾（revealFromRound: null）与非 fog 模式不显示角标。
      expect(badge({ mode: 'fog', fog: { revealFromRound: null } }, { fog: {} }, 3), page).toBe('');
      expect(badge({ mode: 'simultaneous' }, { fog: {} }, 3), page).toBe('');
      // 回合栏确实插入该角标。
      expect(read(page), page).toContain('${fogRevealBadge()}');
    }
  });
});

describe('fog locked spectator public info', () => {
  it('populates public resources and the committed list on the locked view', () => {
    for (const page of SPECTATOR_PAGES) {
      const locked = slice(read(page), 'function showFogLocked(', 'async function loadGameState(');
      expect(locked, page).toContain('state.resources = JSON.parse(JSON.stringify(data?.resources || {}));');
      expect(locked, page).toContain('state.plan = { committed: Array.isArray(data?.plan?.committed) ? [...data.plan.committed] : [] };');
    }
  });
});

// ---------------------------------------------------------------------------
// 迷雾观战：各玩家视野叠加 + 单玩家视角切换（桌面 app.js / 移动 spectator-m.js 同构）。
// 视野数据全部由服务端给定（状态 fog.viewerVision、事件 ev.vision），这里只验证消费逻辑。
// ---------------------------------------------------------------------------

type FogVisionApi = FogView & {
  normalizeVisionMap: (vision: unknown) => Map<string, Set<string>> | null;
  visionPlayers: (map: Map<string, Set<string>> | null) => string[];
  visionCovers: (map: Map<string, Set<string>> | null, owner: string, q: number, r: number) => boolean;
  visionHidden: (map: Map<string, Set<string>> | null, owner: string, q: number, r: number) => boolean;
  visionOwnersAt: (map: Map<string, Set<string>> | null, q: number, r: number) => string[];
  visionCoversAll: (map: Map<string, Set<string>> | null, owner: string, cells: Array<{ q: number; r: number }>) => boolean;
  visionBoundary: (map: Map<string, Set<string>> | null, owner: string) => Array<{ q: number; r: number }>;
  createVisionResolver: () => { reset(): void; at(events: any[], step: number, fallback?: unknown): Map<string, Set<string>> | null };
  unitHiddenFor: (map: Map<string, Set<string>> | null, viewer: string, unit: any) => boolean;
  visionRgba: (hex: string, alpha: number) => string;
};

function loadFogVision(): FogVisionApi {
  const context: any = { window: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/fog.js'), context);
  return context.window.FogView;
}

/** 三行地图：(0,-1) (0,0) (0,1) 竖排 + (1,-1) (1,0)；A 只看得见左列，B 只看得见右列。 */
const VISION_CELLS = [
  { q: 0, r: -1, terrain: 'plain' }, { q: 0, r: 0, terrain: 'plain' }, { q: 0, r: 1, terrain: 'plain' },
  { q: 1, r: -1, terrain: 'plain' }, { q: 1, r: 0, terrain: 'plain' },
];
const VISION_A = ['0,-1', '0,0', '0,1'];
const VISION_B = ['1,-1', '1,0', '0,0'];

describe('fog spectator vision helpers (fog.js)', () => {
  it('normalizes the server vision map without recomputing anything', () => {
    const fog = loadFogVision();
    const map = fog.normalizeVisionMap({ player_a: VISION_A, player_b: VISION_B, bad: 'nope', empty: [] })!;

    expect(fog.visionPlayers(map)).toEqual(['player_a', 'player_b']);
    expect(fog.visionCovers(map, 'player_a', 0, 1)).toBe(true);
    expect(fog.visionHidden(map, 'player_a', 1, 0)).toBe(true);
    // 重叠格：A 与 B 都看得见 (0,0)。
    expect(fog.visionOwnersAt(map, 0, 0)).toEqual(['player_a', 'player_b']);
    expect(fog.visionOwnersAt(map, 1, 0)).toEqual(['player_b']);
    expect(fog.normalizeVisionMap(null)).toBeNull();
    expect(fog.normalizeVisionMap({ player_a: 'nope' })).toBeNull();

    // 铁律不变：消费 helper 里没有视野半径 / 距离推导。
    const source = read('public/fog.js');
    expect(source).toContain('绝不在客户端重算视野范围');
    expect(source).not.toContain('visionRadius');
    expect(source).not.toMatch(/hexDistance|distance/);
  });

  it('derives the vision boundary from adjacency only (outer edges of the visible region)', () => {
    const fog = loadFogVision();
    const map = fog.normalizeVisionMap({ player_a: VISION_A })!;
    // A 的三格竖排互为邻格，三格都在边界上（各自至少一条边朝外）。
    const boundary = fog.visionBoundary(map, 'player_a').map(cell => fog.cellKey(cell.q, cell.r)).sort();
    expect(boundary).toEqual(['0,-1', '0,0', '0,1']);

    const inner = fog.normalizeVisionMap({ player_a: ['0,0', '0,1', '0,-1', '1,0', '1,-1', '-1,1', '-1,0'] })!;
    // (0,0) 的六个邻格全部可见 → 不是边界；其余格都有朝外的边。
    expect(fog.visionBoundary(inner, 'player_a').map(cell => fog.cellKey(cell.q, cell.r))).not.toContain('0,0');

    expect(fog.visionBoundary(null, 'player_a')).toEqual([]);
  });

  it('detects a seat whose vision covers the whole map (revealed / terminal)', () => {
    const fog = loadFogVision();
    const all = VISION_CELLS.map(cell => fog.cellKey(cell.q, cell.r));
    const map = fog.normalizeVisionMap({ player_a: all, player_b: VISION_A })!;

    expect(fog.visionCoversAll(map, 'player_a', VISION_CELLS)).toBe(true);
    expect(fog.visionCoversAll(map, 'player_b', VISION_CELLS)).toBe(false);
    expect(fog.visionCoversAll(null, 'player_a', VISION_CELLS)).toBe(false);
    expect(fog.visionCoversAll(map, 'player_a', [])).toBe(false);
  });

  it('hides only enemies outside the viewer vision and never the viewer own units', () => {
    const fog = loadFogVision();
    const map = fog.normalizeVisionMap({ player_a: VISION_A, player_b: VISION_B })!;
    expect(fog.unitHiddenFor(map, 'player_a', { owner: 'player_b', q: 1, r: 0 })).toBe(true);
    expect(fog.unitHiddenFor(map, 'player_a', { owner: 'player_b', q: 0, r: 0 })).toBe(false);
    // 本人单位永远可见，即使站在所有视野源之外。
    expect(fog.unitHiddenFor(map, 'player_a', { owner: 'player_a', q: 9, r: 9 })).toBe(false);
    expect(fog.unitHiddenFor(null, 'player_a', { owner: 'player_b', q: 9, r: 9 })).toBe(false);
  });

  it('resolves the vision at a replay step by accumulating event deltas', () => {
    const fog = loadFogVision();
    const resolver = fog.createVisionResolver();
    const v0 = { player_a: VISION_A };
    const v1 = { player_a: ['0,0', '1,0'] };
    const events = [
      { seq: 1, type: 'game_start', vision: v0 },
      { seq: 2, type: 'move' },                 // 视野未变化：服务端省略 vision
      { seq: 3, type: 'move', vision: v1 },
      { seq: 4, type: 'attack' },               // 沿用 v1
      { seq: 5, type: 'round_start', vision: { player_a: ['0,0'] } },
    ];

    expect(resolver.at(events, 0)).toEqual(fog.normalizeVisionMap(v0));
    expect(resolver.at(events, 1)).toEqual(fog.normalizeVisionMap(v0));
    expect(resolver.at(events, 2)).toEqual(fog.normalizeVisionMap(v1));
    expect(resolver.at(events, 3)).toEqual(fog.normalizeVisionMap(v1));
    expect(resolver.at(events, 4)).toEqual(fog.normalizeVisionMap({ player_a: ['0,0'] }));
    // 开始前（step < 0）用状态响应给的当前视野兜底；没有兜底则为 null。
    expect(resolver.at(events, -1, v1)).toEqual(fog.normalizeVisionMap(v1));
    expect(resolver.at(events, -1)).toBeNull();

    // 增量追加：旧事件前缀缓存仍有效，新事件按最后一条带 vision 的事件续上。
    events.push({ seq: 6, type: 'wait' });
    expect(resolver.at(events, 5)).toEqual(fog.normalizeVisionMap({ player_a: ['0,0'] }));
    // 换了一局（新数组）自动重置，不会把上一局的视野带过来。
    expect(resolver.at([{ seq: 1, type: 'game_start' }], 0)).toBeNull();

    // 旧回放（事件从不带 vision）→ 全程 null：不画叠加层，也不显示切换。
    const legacy = [{ seq: 1, type: 'game_start' }, { seq: 2, type: 'move' }];
    expect(fog.createVisionResolver().at(legacy, 1)).toBeNull();
    // 实时局事件流从不带 vision：只有最新一步用状态响应的 viewerVision 兜底，中间步不冒充历史。
    const liveResolver = fog.createVisionResolver();
    expect(liveResolver.at(legacy, 1, v1)).toEqual(fog.normalizeVisionMap(v1));
    expect(liveResolver.at(legacy, 0, v1)).toBeNull();
  });

  it('keeps unchanged seats when an event only lists the seats whose vision changed', () => {
    const fog = loadFogVision();
    const resolver = fog.createVisionResolver();
    const v0 = { player_a: VISION_A, player_b: VISION_B };
    const events: any[] = [
      { seq: 1, type: 'game_start', vision: v0 },
      // 只有 A 的视野变了：B 没被列出，必须沿用上一条的 B。
      { seq: 2, type: 'move', vision: { player_a: ['1,0'] } },
      { seq: 3, type: 'move' },
      // B 的视野变成空（出局 / 无视野源）：空数组覆盖为空 Set，仍保留为可代入的座位（不能删除）。
      { seq: 4, type: 'move', vision: { player_b: [] } },
      // B 重新有视野：只覆盖 B，A 仍是上一条的 ['1,0']。
      { seq: 5, type: 'move', vision: { player_b: ['1,-1'] } },
      // 值是完整可见格而不是差集：A 直接覆盖为两格。
      { seq: 6, type: 'round_start', vision: { player_a: ['0,-1', '0,0'] } },
    ];

    const expected = (value: Record<string, string[]>) => fog.normalizeVisionMap(value);
    expect(resolver.at(events, 1)).toEqual(expected({ player_a: ['1,0'], player_b: VISION_B }));
    // 键缺省：与上一条带 vision 的事件完全一致（包括座位顺序）。
    expect(fog.visionPlayers(resolver.at(events, 2))).toEqual(['player_a', 'player_b']);
    expect(resolver.at(events, 2)).toEqual(expected({ player_a: ['1,0'], player_b: VISION_B }));
    expect(resolver.at(events, 3)).toEqual(expected({ player_a: ['1,0'], player_b: [] }));
    expect(resolver.at(events, 4)).toEqual(expected({ player_a: ['1,0'], player_b: ['1,-1'] }));
    expect(resolver.at(events, 5)).toEqual(expected({ player_a: ['0,-1', '0,0'], player_b: ['1,-1'] }));
    // 回到更早的步骤仍按前缀还原，不受后面的增量影响。
    expect(resolver.at(events, 0)).toEqual(expected(v0));

    // 拖动时间轴到中间步：只累加 ≤ step 的增量，未变的座位不丢。
    expect(resolver.at(events, 1)).toEqual(expected({ player_a: ['1,0'], player_b: VISION_B }));
  });

  it('clears the accumulated vision on an explicit vision: null (reveal / terminal)', () => {
    const fog = loadFogVision();
    const resolver = fog.createVisionResolver();
    const before = { player_a: VISION_A, player_b: VISION_B };
    const events = [
      { seq: 1, type: 'game_start', vision: before },
      { seq: 2, type: 'move', vision: { player_a: ['0,0'] } },
      // 揭雾轮 / 终局：null 不是「无变化」，必须清空已有叠加。
      { seq: 3, type: 'round_start', vision: null },
      { seq: 4, type: 'move' },
    ];

    expect(resolver.at(events, 1)).toEqual(fog.normalizeVisionMap({ player_a: ['0,0'], player_b: VISION_B }));
    expect(resolver.at(events, 2)).toBeNull();
    expect(resolver.at(events, 3)).toBeNull();
    // 已明确「全体全可见」时，状态响应的当前视野兜底不能把它覆盖回半量视野。
    expect(resolver.at(events, 3, before)).toBeNull();
    // 揭雾前的步骤仍能还原（null 只影响它之后的步）。
    expect(resolver.at(events, 0)).toEqual(fog.normalizeVisionMap(before));
    expect(resolver.at(events, -1, before)).toEqual(fog.normalizeVisionMap(before));
  });
});

/** 记录型 2D 上下文：按 fillStyle 记录每次填充，便于断言遮罩 / 叠加层画了哪些格。 */
class RecordingCtx {
  fills: Array<{ style: string; cell: string | null }> = [];
  strokes: Array<{ style: string; from: string | null; to: string | null }> = [];
  currentPath: string | null = null;
  lastPoint: { x: number; y: number } | null = null;
  globalAlpha = 1;
  lineWidth = 1;
  lineJoin = 'miter';
  setLineDash() {}
  #style = '';
  set fillStyle(value: string) { this.#style = value; }
  get fillStyle() { return this.#style; }
  #stroke = '';
  set strokeStyle(value: string) { this.#stroke = value; }
  get strokeStyle() { return this.#stroke; }
  save() {}
  restore() {}
  setTransform() {}
  beginPath() { this.currentPath = null; }
  closePath() {}
  clearRect() {}
  fillRect() {}
  moveTo() {}
  lineTo() {}
  arc() {}
  // 测试用：页面 pathHex 会把当前格登记进来，fill/stroke 直接按格记录。
  __cell(key: string) { this.currentPath = key; }
  fill() { this.fills.push({ style: this.#style, cell: this.currentPath }); }
  stroke() { this.strokes.push({ style: this.#stroke, from: this.currentPath, to: this.currentPath }); }
}

type VisionHarness = {
  api: any;
  ctx: RecordingCtx;
  drawnUnits: string[];
  drawnHq: string[];
  effectPredicate: (() => boolean) | null;
  dom: { visionSwitch: any; scorePanel: any };
  clickHandlers: Array<(e: any) => void>;
};

/**
 * 在最小沙箱里执行观战页真实的视野消费代码：切出 fog.js + 页面里的视野助手 / 棋盘绘制函数，
 * 注入记录型 ctx 与地图 / 单位夹具。桌面与移动页面各跑一遍，保证两端同构。
 */
function loadVisionHarness(file: string): VisionHarness {
  const source = read(file).replace(/\r\n/g, '\n');
  const visionBlock = slice(source, '// ---- 迷雾观战视野', 'function setCellTerrain(');
  const drawBlock = slice(source, '/** 全图模式：各玩家当前视野的淡色叠加', 'function unitLabel(');
  const geometry = ['hexToRaw', 'hexToPixel', 'cubeRound', 'pixelToHex', 'hexCorners', 'pathHex', 'hexCornersRaw', 'computeLayout', 'hoverRangeHint']
    .map(name => slice(source, `function ${name}(`, '\nfunction ')).join('\n');
  const names = ['esc', 'playerLabel', 'playerName', 'ownerClass', 'ownerColor', 'playerNameControl'].map(name => slice(source, `function ${name}(`, '\nfunction ')).join('\n');
  // 计分卡：真实 renderScorePanel / renderScoreRow / scoreForViewer，只桩掉数据源与点击绑定。
  const scoreConsts = slice(source, 'const SCORE_TERM_DEFS = [', 'function formatScore(');
  const scoreFns = ['finiteNumber', 'replayScoringEra', 'usesLegacyAdjudication', 'isAnnihilationRules', 'formatScore', 'scoreTerms', 'scoreTint', 'scoreBreakdown', 'scoreForViewer', 'renderScorePanel', 'scoreRank', 'renderScoreRow', 'isScoreRowOpen']
    .map(name => fnSource(source, name)).join('\n');
  const ctx = new RecordingCtx();
  const visionSwitch: any = {
    hidden: true, innerHTML: '',
    listeners: new Map<string, Array<(e: any) => void>>(),
  };
  const scorePanel: any = { hidden: false, innerHTML: '' };
  const drawnUnits: string[] = [];
  const drawnHq: string[] = [];
  let effectPredicate: (() => boolean) | null = null;
  const clickHandlers: Array<(e: any) => void> = [];
  const documentMock = {
    getElementById: (id: string) => (id === 'vision-switch' ? visionSwitch : id === 'score-panel' ? scorePanel : null),
    addEventListener: (type: string, fn: (e: any) => void) => { if (type === 'click') clickHandlers.push(fn); },
  };
  const context: any = {
    window: {},
    console,
    performance: { now: () => 0 },
    requestAnimationFrame: () => {},
    document: documentMock,
    canvas: { width: 840, height: 840 },
    ctx,
    HEX_SIZE: 28, PAD: 42, SQRT3: Math.sqrt(3),
    TERRAIN: { plain: '#111923', water: '#183a55', blocker: '#393f46' },
    PLAYER_IDS: ['player_a', 'player_b', 'player_c', 'player_d'],
    OWNER_COLORS: { player_a: '#66ccff', player_b: '#ff9966', player_c: '#9fdf6f', player_d: '#d98cff' },
    UNIT_NAMES: {}, UNIT_SHORT_NAMES: {}, CONTROL_POINT_SHORT_NAMES: {},
    renderSidebar: () => {},
    renderDetail: () => {},
    updateControls: () => {},
    drawControlPointMarker: () => {},
    drawUnitMarker: (u: any) => { drawnUnits.push(u.id); },
    drawHeadquartersMarker: (hq: any) => { drawnHq.push(hq.id); },
    drawHoverRangeHints: () => {},
    hoverCell: null,
    layout: { minX: 0, minY: 0, width: 840, height: 840 },
    terrainLayer: { draw: (_c: unknown, cells: Array<{ q: number; r: number }>, _rev: unknown, _layout: unknown, paint: (c: unknown) => void) => { void cells; paint(_c); } },
    boardAnimation: {
      forEachHeadquarters: (fn: (hq: any, view: unknown) => void) => { for (const hq of state.headquarters.values()) fn(hq, null); },
      forEachUnit: (fn: (u: any, view: unknown) => void) => { for (const u of state.units.values()) if (u.alive) fn(u, null); },
      drawEffects: (_c: unknown, _now: number, visibleAt?: (() => boolean) | null) => { effectPredicate = visibleAt ?? null; },
    },
  };
  const state: any = {
    cells: VISION_CELLS,
    terrainRevision: 0,
    artillery: null,
    controlPoints: new Map(),
    headquarters: new Map([
      ['hq_a', { id: 'hq_a', owner: 'player_a', q: 0, r: -1, hp: 100, maxHp: 100, alive: true }],
      ['hq_b', { id: 'hq_b', owner: 'player_b', q: 1, r: 0, hp: 100, maxHp: 100, alive: true }],
    ]),
    units: new Map([
      ['u_a', { id: 'u_a', owner: 'player_a', q: 0, r: 0, hp: 10, maxHp: 10, alive: true, type: 'infantry' }],
      // (1,-1) 只在 B 的视野内：代入 A 时必须隐藏。
      ['u_b_hidden', { id: 'u_b_hidden', owner: 'player_b', q: 1, r: -1, hp: 10, maxHp: 10, alive: true, type: 'scout' }],
      // (0,0) A、B 都看得见：代入 A 时仍可见。
      ['u_b_seen', { id: 'u_b_seen', owner: 'player_b', q: 0, r: 0, hp: 10, maxHp: 10, alive: true, type: 'ranger' }],
    ]),
  };
  context.state = state;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/fog.js'), context);
  const factory = new Function(
    'window', 'ctx', 'canvas', 'document', 'performance', 'requestAnimationFrame', 'renderSidebar', 'renderDetail', 'updateControls',
    'drawControlPointMarker', 'drawUnitMarker', 'drawHeadquartersMarker', 'drawHoverRangeHints', 'terrainLayer', 'boardAnimation',
    `let HEX_SIZE = 28, PAD = 42, SQRT3 = Math.sqrt(3);
     const TERRAIN = { plain: '#111923', water: '#183a55', blocker: '#393f46' };
     const PLAYER_IDS = ['player_a', 'player_b', 'player_c', 'player_d'];
     const OWNER_COLORS = { player_a: '#66ccff', player_b: '#ff9966', player_c: '#9fdf6f', player_d: '#d98cff' };
     let gameConfig = null;
     let playerNames = {};
     let allEvents = [];
     let currentStep = -1;
     let hoverCell = null;
     let layout = { minX: 0, minY: 0, width: 840, height: 840 };
     let canvasRatio = 1;
     const resizeCanvasForDpr = (target, width, height) => { target.width = width; target.height = height; return 1; };
     const applyCanvasDprTransform = (target, ratio) => target.setTransform(ratio, 0, 0, ratio, 0, 0);
     let state = null;
     let fogLockedView = false;
     // 选中态 / 坐标提示 / 事件详情的 DOM 桩：setVisionMode 会清选中态并重渲染详情。
     const cellInfoEl = { textContent: '' };
     const selDetailEl = { textContent: '' };
     const detailEl = { innerHTML: '' };
     const VISION_MODE_ALL = 'all';
     const visionResolver = window.FogView.createVisionResolver();
     let visionMode = VISION_MODE_ALL;
     let stateVision = null;
     const EVENT_LABELS = {};
     const eventLabel = type => type;
     const formatEventShort = () => '';
     function renderSelectionInfo() { selDetailEl.textContent = ''; }
     function buildTimelineMarkers() {}
     function renderDetail() { detailEl.innerHTML = ''; }
     // 计分卡依赖：数据源与点击绑定用桩，其余（遮罩 / 展开 / 排序）走页面真实函数。
     let importedReplayMeta = { scoringEra: 'current' };
     const scorePanelEl = window.__scorePanel;
     const scoreRowOpen = new Map();
     function bindScoreToggles() {}
     function liveAdjudicationScores() { return state?.result?.scores || null; }
     function liveAdjudicationRankings() { return state?.result?.rankings || []; }
     // setVisionMode 夹到可见步时调用；记录并在沙箱内推进 currentStep（与真实 rebuildToStep 的可观测结果一致）。
     const rebuiltSteps = [];
     function rebuildToStep(step) { rebuiltSteps.push(step); currentStep = step; }
     ${names}
     ${geometry}
     ${visionBlock}
     ${scoreConsts}
     ${scoreFns}
     ${drawBlock}
     // 测试钩子：pathHex 登记当前格，fill / stroke 直接按格记录。
     const __origPathHex = pathHex;
     pathHex = function (q, r, inset, context2) { const out = __origPathHex(q, r, inset, context2); (context2 || ctx).__cell?.(q + ',' + r); return out; };
     return {
       currentVisionMap, currentVisionRevealed, viewerVisionMap, viewerHasNoVision, visionSeats,
       visionSwitchAvailable, visionViewer, setVisionMode, resetVision, hexToPixel,
       unitHiddenForViewer, eventVisibleInViewer, visionOverlayCells, renderVisionSwitch, bindVisionSwitch, entityAt,
       hoverRangeHint, drawVisionOverlay, drawVisionMask, effectVisibleForViewer, drawBoard,
       renderScorePanel, scoreForViewer,
       setState(next) { state = next; },
       setPlayers(players) { state.players = players; },
       setScores(scores) { state.result = { scores }; },
       setConfig(next) { gameConfig = next; },
       setEvents(next, step) { allEvents = next; currentStep = step; },
       setStep(step) { currentStep = step; },
       setLocked(next) { fogLockedView = next; },
       setStateVision(next) { stateVision = next; },
       getMode: () => visionMode,
       getStep: () => currentStep,
       rebuilt: () => rebuiltSteps.slice(),
     };`,
  );
  context.window.__scorePanel = scorePanel;
  const api = factory(
    context.window, ctx, context.canvas, documentMock, context.performance, context.requestAnimationFrame,
    () => {}, () => {}, () => {},
    () => {}, (u: any) => drawnUnits.push(u.id), (hq: any) => drawnHq.push(hq.id), () => {},
    context.terrainLayer, context.boardAnimation,
  );
  api.setState(state);
  return { api, ctx, drawnUnits, drawnHq, clickHandlers, get effectPredicate() { return effectPredicate; }, dom: { visionSwitch, scorePanel } } as unknown as VisionHarness;
}

function visionEvents() {
  return [
    { seq: 1, type: 'game_start', vision: { player_a: VISION_A, player_b: VISION_B } },
    { seq: 2, type: 'move' },
    { seq: 3, type: 'move', vision: { player_a: ['0,0'], player_b: VISION_B } },
  ];
}

// 逐步前进夹具：A 的可见事件 = 0 (game_start) / 1 (自己的 move) / 2 (round_start)，
// 尾部 3 / 4 是 B 在视野外的 move 与失败事件（代入 A 必须一条都不应用）。
const STEP_EVENTS = [
  { seq: 1, type: 'game_start', payload: { players: { player_a: {}, player_b: {} } }, vision: { player_a: VISION_A, player_b: VISION_B } },
  { seq: 2, type: 'move', payload: { owner: 'player_a', unitId: 'u_a', fromQ: 0, fromR: 1, toQ: 0, toR: 0 } },
  { seq: 3, type: 'round_start', payload: { roundNumber: 2 } },
  { seq: 4, type: 'move', payload: { owner: 'player_b', unitId: 'u_b', fromQ: 1, fromR: 1, toQ: 1, toR: 0 } },
  { seq: 5, type: 'action_failed', payload: { owner: 'player_b', reason: 'destination_conflict' } },
];

/** 沙箱执行真实 stepForward / setVisionMode：应用事件、清选中、暂停与重建全部记录。 */
function loadStepForwardHarness(file: string) {
  const source = read(file).replace(/\r\n/g, '\n');
  const visionBlock = slice(source, '// ---- 迷雾观战视野', 'function setCellTerrain(');
  const stepForwardSource = fnSource(source, 'stepForward');
  const context: any = { window: {}, console };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/fog.js'), context);
  const factory = new Function(
    'window',
    `const VISION_MODE_ALL = 'all';
     const visionResolver = window.FogView.createVisionResolver();
     let visionMode = VISION_MODE_ALL;
     let stateVision = null;
     let gameConfig = { mode: 'fog' };
     let fogLockedView = false;
     let allEvents = [];
     let currentStep = -1;
     let hoverCell = null;
     let state = { players: { player_a: {}, player_b: {} }, units: new Map() };
     let paused = 0;
     let cleared = 0;
     const applied = [];
     const rebuiltSteps = [];
     let markerBuilds = 0;
     const cellInfoEl = { textContent: '' };
     const selDetailEl = { textContent: '' };
     function renderSelectionInfo() {}
     function pausePlayback() { paused += 1; }
     function buildTimelineMarkers() { markerBuilds += 1; }
     function renderSidebar() {}
     function renderDetail() {}
     function updateControls() {}
     function drawBoard() {}
     const boardAnimation = { recordEvent() {}, syncState() {} };
     ${visionBlock}
     // visionBlock 自带真实的 clearSelection：包一层计数，保留原有清卡行为。
     const __realClearSelection = clearSelection;
     clearSelection = function () { cleared += 1; __realClearSelection(); };
     function applyEvent(_s, ev) { applied.push(ev.seq); }
     function rebuildToStep(step) { rebuiltSteps.push(step); currentStep = step; }
     ${stepForwardSource}
     return {
       setEvents(next, step) { allEvents = next; currentStep = step; },
       setStep(step) { currentStep = step; },
       setMode: setVisionMode,
       stepForward,
       getStep: () => currentStep,
       applied: () => applied.slice(),
       rebuilt: () => rebuiltSteps.slice(),
       paused: () => paused,
       cleared: () => cleared,
       markerBuilds: () => markerBuilds,
     };`,
  );
  const api = factory(context.window);
  return { api };
}

describe('fog replay stepping stops at the visible tail and clamps on view switch', () => {
  it('applies no hidden tail event and keeps currentStep when stepping past the last visible event', () => {
    for (const page of SPECTATOR_PAGES) {
      const { api } = loadStepForwardHarness(page);
      api.setEvents(STEP_EVENTS, 1);
      api.setMode('player_a');
      // 切视角时当前步本身就可见：不触发重建，但会清掉上一视角的选中卡。
      expect(api.rebuilt(), page).toEqual([]);
      expect(api.getStep(), page).toBe(1);
      const clearedBefore = api.cleared();

      // 前进到下一条可见事件（index 2，round_start），并清空选中卡。
      api.stepForward();
      expect(api.applied(), page).toEqual([3]);
      expect(api.getStep(), page).toBe(2);
      expect(api.cleared(), page).toBe(clearedBefore + 1);

      // 已在最后一条可见事件：再前进只暂停，隐藏尾部一条都不应用，currentStep / 选中态不变。
      const appliedBefore = api.applied();
      api.stepForward();
      expect(api.paused(), page).toBe(1);
      expect(api.applied(), page).toEqual(appliedBefore);
      expect(api.getStep(), page).toBe(2);
      expect(api.cleared(), page).toBe(clearedBefore + 1);

      // 全图模式不被误伤：仍能逐步走到真实尾部。
      api.setMode('all');
      api.setStep(2);
      api.stepForward();
      expect(api.getStep(), page).toBe(3);
      expect(api.applied().at(-1), page).toBe(4);
    }
  });

  it('rebuilds timeline markers when a reveal event exits the seat view during stepForward', () => {
    for (const page of SPECTATOR_PAGES) {
      const { api } = loadStepForwardHarness(page);
      api.setEvents([
        { seq: 1, type: 'game_start', payload: { players: { player_a: {}, player_b: {} } }, vision: { player_a: ['0,0'], player_b: ['1,1'] } },
        { seq: 2, type: 'move', payload: { owner: 'player_b', unitId: 'u_b', toQ: 1, toR: 1 } },
        { seq: 3, type: 'round_start', payload: { roundNumber: 2 }, vision: null },
      ], 0);
      api.setMode('player_a');
      const before = api.markerBuilds();
      api.stepForward();
      expect(api.getStep(), page).toBe(2);
      // 揭雾事件让 visionViewer 退出代入态后，标记必须按全量事件重建一次。
      expect(api.markerBuilds(), page).toBeGreaterThan(before);
    }
  });

  it('clamps the replay step into the visible sequence when switching to a seat on a hidden step', () => {
    for (const page of SPECTATOR_PAGES) {
      const { api } = loadStepForwardHarness(page);
      // 当前步 4 是隐藏尾部：切到 A 后夹到最后一条可见步（2），并整步重建。
      api.setEvents(STEP_EVENTS, 4);
      api.setMode('player_a');
      expect(api.rebuilt(), page).toEqual([2]);
      expect(api.getStep(), page).toBe(2);

      // 当前步之前没有任何可见事件：夹到第一条可见事件，而不是停在 -1 / 隐藏步。
      api.setEvents([
        { seq: 1, type: 'move', payload: { owner: 'player_b', unitId: 'u_b', toQ: 1, toR: 0 }, vision: { player_a: VISION_A } },
        { seq: 2, type: 'move', payload: { owner: 'player_b', unitId: 'u_b', toQ: 1, toR: 0 } },
        { seq: 3, type: 'round_start', payload: { roundNumber: 2 } },
      ], 1);
      api.setMode('player_a');
      expect(api.rebuilt(), page).toEqual([2, 2]);
      expect(api.getStep(), page).toBe(2);

      // 切回全图不做夹取：隐藏步原样保留。
      api.setStep(1);
      api.setMode('all');
      expect(api.getStep(), page).toBe(1);
      expect(api.rebuilt(), page).toEqual([2, 2]);
    }
  });
});

describe('fog spectator vision overlay and per-player view switch', () => {
  it('shows the switch only for an unlocked fog game that carries per-seat vision', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      // 非迷雾局：即便事件里带了 vision 也不显示（gameConfig 不是 fog）。
      h.api.setEvents(visionEvents(), 2);
      h.api.setConfig({ mode: 'simultaneous' });
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.hidden, page).toBe(true);
      expect(h.api.visionSwitchAvailable(), page).toBe(false);

      // 迷雾局 + 有视野数据：全图 / A / B 三个按钮，默认全图按下。
      h.api.setConfig({ mode: 'fog' });
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.hidden, page).toBe(false);
      expect(h.api.visionSwitchAvailable(), page).toBe(true);
      expect(h.dom.visionSwitch.innerHTML, page).toContain('data-vision="all"');
      expect(h.dom.visionSwitch.innerHTML, page).toContain('data-vision="player_a"');
      expect(h.dom.visionSwitch.innerHTML, page).toContain('data-vision="player_b"');
      expect(h.dom.visionSwitch.innerHTML, page).toMatch(/data-vision="all"[^>]*aria-pressed="true"/);
      expect(h.dom.visionSwitch.innerHTML, page).toMatch(/data-vision="player_a"[^>]*aria-pressed="false"/);
      // 按钮颜色与资源卡同一套玩家类名。
      expect(h.dom.visionSwitch.innerHTML, page).toContain('vision-btn player-b');

      // 锁定页：即使配置是迷雾也不显示（没有事件流，更不能靠它推视野）。
      h.api.setLocked(true);
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.hidden, page).toBe(true);
      expect(h.api.currentVisionMap(), page).toBeNull();
      h.api.setLocked(false);

      // 旧回放 / 无视野数据：不显示切换。
      h.api.setEvents([{ seq: 1, type: 'game_start' }], 0);
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.hidden, page).toBe(true);
    }
  });

  it('switches to one player view: dims hidden cells, hides unseen enemies, keeps own units and HQs', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      h.api.setConfig({ mode: 'fog' });
      h.api.setEvents(visionEvents(), 0); // game_start 视野：A = 左列三格

      // 全图：所有单位都画，没有遮罩，叠加层用玩家色描边。
      h.api.drawBoard();
      expect(h.drawnUnits, page).toEqual(['u_a', 'u_b_hidden', 'u_b_seen']);
      expect(h.ctx.fills.filter(f => f.style === 'rgba(3, 7, 11, .64)'), page).toHaveLength(0);
      expect(h.ctx.fills.some(f => f.style === 'rgba(102,204,255,0.1)' && f.cell === '0,0'), page).toBe(true);
      expect(h.ctx.fills.some(f => f.style === 'rgba(255,153,102,0.1)' && f.cell === '1,0'), page).toBe(true);
      expect(h.effectPredicate, page).toBeNull();

      // 代入 A：(1,-1) 的敌军隐藏，(0,0) 的敌军（A 看得见）保留；两个总部都画（位置公开）。
      h.api.setVisionMode('player_a');
      expect(h.api.visionViewer(), page).toBe('player_a');
      h.drawnUnits.length = 0;
      h.drawnHq.length = 0;
      h.ctx.fills.length = 0;
      h.api.drawBoard();
      expect(h.drawnUnits, page).toEqual(['u_a', 'u_b_seen']);
      expect(h.drawnHq, page).toEqual(['hq_a', 'hq_b']);
      const masked = h.ctx.fills.filter(f => f.style === 'rgba(3, 7, 11, .64)').map(f => f.cell);
      expect(masked.sort(), page).toEqual(['1,-1', '1,0']);
      // 代入视角下叠加层不再画，特效走可见性谓词。
      expect(h.ctx.fills.some(f => f.style === 'rgba(102,204,255,0.1)'), page).toBe(false);
      // 特效谓词按覆盖点判定：(0,0) 在 A 视野内可见，(1,0) 不可见；任一点不可见整条不画。
      expect(typeof h.effectPredicate, page).toBe('function');
      const visiblePx = h.api.hexToPixel(0, 0), hiddenPx = h.api.hexToPixel(1, 0);
      expect(h.effectPredicate!([visiblePx]), page).toBe(true);
      expect(h.effectPredicate!([hiddenPx]), page).toBe(false);
      expect(h.effectPredicate!([visiblePx, hiddenPx]), page).toBe(false);
      expect(h.api.renderVisionSwitch && h.dom.visionSwitch.innerHTML, page).toBe('');
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.innerHTML, page).toMatch(/data-vision="player_a"[^>]*aria-pressed="true"/);
      expect(h.dom.visionSwitch.innerHTML, page).toMatch(/data-vision="all"[^>]*aria-pressed="false"/);
      expect(h.dom.visionSwitch.innerHTML, page).toContain('玩家 A');

      // 选中 / 悬停也看不到隐藏的敌军。
      expect(h.api.entityAt(1, -1), page).toBeNull();
      expect(h.api.entityAt(0, 0)?.id, page).toBe('u_a');
      expect(h.api.hoverRangeHint(), page).toBeNull();

      // 切回全图：全部恢复。
      h.api.setVisionMode('all');
      expect(h.api.visionViewer(), page).toBeNull();
      expect(h.api.entityAt(1, -1)?.id, page).toBe('u_b_hidden');
    }
  });

  it('follows the replay step: the vision comes from the event at that step, not the latest one', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      h.api.setConfig({ mode: 'fog' });
      h.api.setEvents(visionEvents(), 0);
      h.api.setVisionMode('player_b');

      // 第 0 步 B 看得见 (1,0) → 不遮罩。
      h.ctx.fills.length = 0;
      h.api.drawBoard();
      expect(h.ctx.fills.filter(f => f.style === 'rgba(3, 7, 11, .64)').map(f => f.cell).sort(), page).toEqual(['0,-1', '0,1']);

      // 第 2 步 A 的视野缩成 (0,0)：B 不变，但叠加层里 A 的边界随之变化。
      h.api.setEvents(visionEvents(), 2);
      h.api.setVisionMode('all');
      h.ctx.fills.length = 0;
      h.api.drawBoard();
      const aFills = h.ctx.fills.filter(f => f.style === 'rgba(102,204,255,0.1)').map(f => f.cell);
      expect(aFills, page).toEqual(['0,0']);

      // 实时局最新一步：事件没带 vision 时回落到状态响应的 fog.viewerVision。
      h.api.setEvents([{ seq: 1, type: 'game_start' }, { seq: 2, type: 'move' }], 1);
      expect(h.api.currentVisionMap(), page).toBeNull();
      h.api.setStateVision({ player_a: VISION_A, player_b: VISION_B });
      expect(h.api.currentVisionMap(), page).not.toBeNull();
      h.api.setVisionMode('player_a');
      expect(h.api.unitHiddenForViewer({ owner: 'player_b', q: 1, r: 0 }), page).toBe(true);
    }
  });

  it('keeps the chosen seat dark when its vision is empty or missing, and filters it only when the seat is truly gone', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      h.api.setConfig({ mode: 'fog' });
      // 空数组座位（出局 / 无视野源）：仍在切换列表里，可以代入，但棋盘全暗——不能回落全图。
      h.api.setEvents([{ seq: 1, type: 'game_start', vision: { player_a: [], player_b: VISION_B } }], 0);
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.innerHTML, page).toContain('data-vision="player_a"');
      h.api.setVisionMode('player_a');
      expect(h.api.visionViewer(), page).toBe('player_a');
      expect(h.api.viewerHasNoVision(), page).toBe(true);
      expect(h.api.currentVisionMap(), page).not.toBeNull();
      h.drawnUnits.length = 0;
      h.ctx.fills.length = 0;
      h.api.drawBoard();
      // 只画自己的单位；敌军全部隐藏，整张棋盘都遮罩。
      expect(h.drawnUnits, page).toEqual(['u_a']);
      expect(h.ctx.fills.filter(f => f.style === 'rgba(3, 7, 11, .64)').map(f => f.cell).sort(), page)
        .toEqual(VISION_CELLS.map(c => `${c.q},${c.r}`).sort());
      // 事件日志按零可见格投影：敌军移动不显示（不因空视野放大成公开信息）。
      expect(h.api.eventVisibleInViewer({ type: 'move', payload: { owner: 'player_b', toQ: 0, toR: 0 } }, 0, 'player_a'), page).toBe(false);

      // 视野数据整体缺失（旧回放 / 该步之前还没有 vision）：已选座位保持零视野，不回落全图。
      h.api.setEvents([{ seq: 1, type: 'game_start' }], 0);
      expect(h.api.currentVisionMap(), page).toBeNull();
      expect(h.api.currentVisionRevealed(), page).toBe(false);
      expect(h.api.visionViewer(), page).toBe('player_a');
      h.drawnUnits.length = 0;
      h.api.drawBoard();
      expect(h.drawnUnits, page).toEqual(['u_a']);
      h.api.setPlayers({ player_a: {}, player_b: {} });
      expect(h.api.visionViewer(), page).toBe('player_a');

      // 座位真正不在本局玩家表里（换局 / 失效座位）：才回落全图。
      h.api.setPlayers({ player_b: {} });
      expect(h.api.visionViewer(), page).toBeNull();
      h.drawnUnits.length = 0;
      h.api.drawBoard();
      expect(h.drawnUnits, page).toEqual(['u_a', 'u_b_hidden', 'u_b_seen']);

      // resetVision：换局 / 载入回放 / 锁定页统一走这里。
      h.api.setEvents(visionEvents(), 0);
      h.api.setVisionMode('player_b');
      h.api.resetVision();
      expect(h.api.getMode(), page).toBe('all');
      expect(h.api.visionViewer(), page).toBeNull();
    }
  });

  it('exits the seat view on an explicit vision:null reveal and restores the full-board history', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      h.api.setConfig({ mode: 'fog' });
      h.api.setEvents([
        { seq: 1, type: 'game_start', vision: { player_a: VISION_A, player_b: VISION_B } },
        { seq: 2, type: 'round_start', vision: null },
      ], 0);
      h.api.setVisionMode('player_a');
      expect(h.api.visionViewer(), page).toBe('player_a');
      h.api.setStep(1);
      expect(h.api.currentVisionMap(), page).toBeNull();
      expect(h.api.currentVisionRevealed(), page).toBe(true);
      // 揭雾 / 终局 = 全体全可见：真正退出代入态，而不是只隐藏面板。
      expect(h.api.visionViewer(), page).toBeNull();
      expect(h.api.getMode(), page).toBe('all');
      expect(h.api.viewerHasNoVision(), page).toBe(false);
      // 揭雾后不隐藏卡片，而是明确显示「全图可见」，避免被误判为功能故障。
      expect(h.api.visionSwitchAvailable(), page).toBe(true);
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.hidden, page).toBe(false);
      expect(h.dom.visionSwitch.innerHTML, page).toContain('迷雾已解除');
      expect(h.dom.visionSwitch.innerHTML, page).toContain('vision-btn-revealed');
      expect(h.dom.visionSwitch.innerHTML, page).not.toContain('data-vision');
      // 终局同样用这 5 个字，不再切换成另一套文案。
      h.api.setScores({ player_a: { total: 1 } });
      h.api.renderVisionSwitch();
      expect(h.dom.visionSwitch.innerHTML, page).toContain('迷雾已解除');
      // 回到揭雾前的历史步：仍是全图模式，不会意外重新代入 A；切换入口重新出现。
      h.api.setStep(0);
      expect(h.api.getMode(), page).toBe('all');
      expect(h.api.visionViewer(), page).toBeNull();
      expect(h.api.visionSwitchAvailable(), page).toBe(true);
      h.api.setStep(1);
      h.drawnUnits.length = 0;
      h.ctx.fills.length = 0;
      h.api.drawBoard();
      // 揭雾 / 终局后全体全可见：不遮罩、不隐藏敌军。
      expect(h.drawnUnits, page).toEqual(['u_a', 'u_b_hidden', 'u_b_seen']);
      expect(h.ctx.fills.filter(f => f.style === 'rgba(3, 7, 11, .64)'), page).toHaveLength(0);
    }
  });

  it('masks opponent score breakdowns in a player view while keeping totals, ranks and the own breakdown', () => {
    const weights = { enemyHqDamage: 1, ownHqHp: 1, armyValue: 1, supplies: 1, controlPoint: 1, controlPointFlowRatio: 0.7, killValue: 1 };
    const scoreA = { total: 30, headquartersDamage: 9, ownHqHp: 4, armyValue: 6, supplies: 2, controlHold: 1, controlPoints: 1, killValue: 11 };
    const scoreB = { total: 20, headquartersDamage: 99, ownHqHp: 88, armyValue: 77, supplies: 66, controlHold: 55, controlPoints: 44, killValue: 33 };
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      h.api.setConfig({ mode: 'fog', balance: { adjudicationWeights: weights } });
      h.api.setEvents(visionEvents(), 0);
      h.api.setPlayers({ player_a: {}, player_b: {} });
      h.api.setVisionMode('player_a');
      h.api.setScores({ player_a: scoreA, player_b: scoreB });

      // 纯函数口径：对手只剩 { total, hidden }，本人拿回原分项。
      expect(h.api.scoreForViewer('player_b', scoreB), page).toEqual({ total: 20, hidden: true });
      expect(h.api.scoreForViewer('player_a', scoreA), page).toBe(scoreA);

      h.api.renderScorePanel();
      const html = h.dom.scorePanel.innerHTML as string;
      const rowA = html.slice(html.indexOf('data-score-owner="player_a"'));
      const rowB = html.slice(html.indexOf('data-score-owner="player_b"'));
      // 本人（A）可展开：公式按钮 + 真实分项仍渲染。
      expect(rowA, page).toContain('score-toggle');
      expect(rowA, page).toContain('敌方总部伤害');
      expect(rowA, page).toContain('击杀价值');
      // 对手（B）只给总分与名次：没有公式按钮、没有分项，具体兵力 / 击杀数值不出现在面板里。
      expect(rowB, page).not.toContain('score-toggle');
      expect(rowB, page).not.toContain('score-breakdown');
      expect(rowB, page).not.toContain('敌方总部伤害');
      expect(rowB, page).not.toContain('99');
      expect(rowB, page).not.toContain('33');
      expect(rowB, page).toContain('<strong>20</strong>');
      expect(rowB, page).toMatch(/data-score-open="false"/);
      expect(rowB, page).toContain('score-rank">#2');
      expect(rowA, page).toContain('score-rank">#1');

      // 切回全图：对手恢复原始分项（排序 / 展开都不受影响）。
      h.api.setVisionMode('all');
      h.api.renderScorePanel();
      const full = h.dom.scorePanel.innerHTML as string;
      const fullB = full.slice(full.indexOf('data-score-owner="player_b"'));
      expect(fullB, page).toContain('score-toggle');
      expect(h.api.scoreForViewer('player_b', scoreB), page).toBe(scoreB);
    }
  });

  it('filters null score rows and survives object-valued totals in both spectators', () => {
    const weights = { enemyHqDamage: 1, ownHqHp: 1, armyValue: 1, supplies: 1, controlPoint: 1, controlPointFlowRatio: 0.7, killValue: 1 };
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      h.api.setConfig({ mode: 'fog', balance: { adjudicationWeights: weights } });
      h.api.setEvents(visionEvents(), 0);
      h.api.setPlayers({ player_a: {}, player_b: {} });

      // scores 里的 null 项必须被丢弃，而不是在排序 / 渲染时访问 .total。
      h.api.setScores({ player_a: null, player_b: { total: 10 } });
      expect(() => h.api.renderScorePanel(), page).not.toThrow();
      let html = h.dom.scorePanel.innerHTML as string;
      expect(html, page).toContain('player_b');
      expect(html, page).not.toContain('player_a');

      // 对象型 total（valueOf / toString 不可调用）不能让 Number() 抛异常。
      const evil = { valueOf: null, toString: null };
      h.api.setScores({ player_a: { total: evil }, player_b: { total: 10 } });
      expect(() => h.api.renderScorePanel(), page).not.toThrow();
      html = h.dom.scorePanel.innerHTML as string;
      expect(html, page).toContain('player_a');
      expect(html, page).toContain('player_b');
      expect(html, page).not.toContain('NaN');
    }
  });

  it('wires the switch buttons through a delegated click handler on both pages', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadVisionHarness(page);
      h.api.setConfig({ mode: 'fog' });
      h.api.setEvents(visionEvents(), 0);
      h.api.bindVisionSwitch();
      // 绑定走 document 级委托（与侧栏内其他按钮一致），非迷雾局时点击不生效。
      expect(h.clickHandlers.length, page).toBe(1);
      expect(read(page), page).toContain('bindVisionSwitch();');
      h.clickHandlers[0]({ target: { closest: () => ({ dataset: { vision: 'player_b' } }) } });
      expect(h.api.visionViewer(), page).toBe('player_b');
      h.api.setConfig({ mode: 'standard' });
      h.clickHandlers[0]({ target: { closest: () => ({ dataset: { vision: 'player_a' } }) } });
      expect(h.api.visionSwitchAvailable(), page).toBe(false);
      expect(h.api.visionViewer(), page).toBeNull();
    }
  });

  it('ships the switch markup and styles on desktop and mobile without touching the player pages', () => {
    expect(read('public/spectator.html')).toContain('id="vision-switch"');
    expect(read('public/spectator-m.html')).toContain('id="vision-switch"');
    expect(read('public/style.css')).toContain('.vision-switch[hidden] { display: none; }');
    expect(read('public/style.css')).toContain('.vision-btn.active');
    expect(read('public/spectator-m.css')).toContain('body.spectator-m-shell .vision-switch[hidden] { display: none; }');
    expect(read('public/spectator-m.css')).toContain('body.spectator-m-shell .vision-btn.active');
    // 玩家页不碰：它们仍只消费本人投影，不出现多玩家视野切换。
    for (const page of PLAYER_PAGES) {
      expect(read(page), page).not.toContain('viewerVision');
      expect(read(page), page).not.toContain('renderVisionSwitch');
    }
    // 消费的是服务端定稿的字段名。
    for (const page of SPECTATOR_PAGES) {
      expect(read(page), page).toContain('meta.data?.fog?.viewerVision');
      expect(read(page), page).toContain('boardAnimation.drawEffects(ctx, now, visionViewer() ? effectVisibleForViewer : null)');
    }
    // 特效层新增的可见性谓词是可选参数，接收一条特效覆盖的全部点；不传时行为不变。
    expect(read('public/board-animation.js')).toContain('function drawEffects(context, now, visibleAt = null)');
    expect(read('public/board-animation.js')).toContain('if (visibleAt && !visibleAt(coveredPoints(effect))) continue;');
  });
});

// ---------------------------------------------------------------------------
// 代入玩家视角时，事件日志按「事件发生时刻」该玩家的可见性过滤（桌面 app.js / 移动 spectator-m.js 同构）。
// 口径镜像服务端对该玩家自己的事件披露（engine/fog.ts projectEventFromState）：本人与公开事件恒显示，
// 看不见的敌军事件不渲染；行仍保留真实 step（data-step / rows[currentStep] / 点击跳转不变）。
// ---------------------------------------------------------------------------

type FogEventVisibilityApi = FogView & {
  eventVisibleToViewer: (map: Map<string, Set<string>> | null, viewer: string, ev: any, positionOf?: ((unitId: string) => any) | null) => boolean;
  createUnitPositionTracker: () => { reset(): void; positionAt(events: any[], i: number, unitId: string): any };
  normalizeVisionMap: (vision: unknown) => Map<string, Set<string>> | null;
};

function loadFogEventVisibility(): FogEventVisibilityApi {
  const context: any = { window: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/fog.js'), context);
  return context.window.FogView;
}

/** 最小 DOM：li / 文档片段 / 容器，记录 prepend 顺序与 replaceChildren 次数。 */
function miniDom() {
  const created: any[] = [];
  class ClassList {
    values = new Set<string>();
    add(...names: string[]) { names.forEach(n => this.values.add(n)); }
    remove(...names: string[]) { names.forEach(n => this.values.delete(n)); }
    contains(name: string) { return this.values.has(name); }
  }
  class Node {
    children: any[] = [];
    parentElement: any = null;
    classList = new ClassList();
    dataset: Record<string, string> = {};
    textContent = '';
    scrollTop = 0;
    append(child: any) { this.children.unshift(child); child.parentElement = this; }
    prepend(child: any) {
      if (child?.isFragment) {
        // 与真实 DOM 一致：片段子元素按自身顺序整体放到前面。
        for (const c of child.children) c.parentElement = this;
        this.children = [...child.children, ...this.children];
        child.children = [];
      } else {
        child.parentElement = this;
        this.children = [child, ...this.children];
      }
    }
    replaceChildren() { this.children = []; }
    getBoundingClientRect() { return { top: 0, bottom: 10 }; }
  }
  const container = new Node();
  const clicks: Array<(e: any) => void> = [];
  container.addEventListener = (_type: string, fn: (e: any) => void) => { clicks.push(fn); };
  const documentMock = {
    createElement: (tag: string) => { const el = new Node(); el.tag = tag; created.push(el); return el; },
    createDocumentFragment: () => { const f = new Node(); f.isFragment = true; return f; },
  };
  return { container, clicks, created, documentMock };
}

/** 在沙箱里执行页面真实的 createEventLogRenderer + 视野助手，事件流与回放步由测试注入。 */
function loadEventLogHarness(file: string, events: any[]) {
  const source = read(file).replace(/\r\n/g, '\n');
  const visionBlock = slice(source, '// ---- 迷雾观战视野', 'function setCellTerrain(');
  const renderer = slice(source, 'function createEventLogRenderer(container, afterSelect = () => {}) {', '\nconst renderEventLog');
  // 真实的事件文案：日志行的 textContent 走页面自己的 formatEventShort。
  const formatter = slice(source, 'function formatEventShort(ev) {', '\nfunction ');
  const dom = miniDom();
  const rebuilt: number[] = [];
  const context: any = { window: {}, console, document: dom.documentMock };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/fog.js'), context);
  const factory = new Function(
    'window', 'document', 'rebuildToStep',
    `const VISION_MODE_ALL = 'all';
     const visionResolver = window.FogView.createVisionResolver();
     let visionMode = VISION_MODE_ALL;
     let stateVision = null;
     let gameConfig = { mode: 'fog' };
     let fogLockedView = false;
     let allEvents = [];
     let currentStep = -1;
     let hoverCell = null;
     let state = { units: new Map(), headquarters: new Map() };
     let pinnedReplayStep = false;
     let playing = false;
     let playTimer = null;
     let playerNames = {};
     let paused = 0;
     const UNIT_NAMES = { infantry: '步兵', scout: '侦察兵', heavy: '重装', ranger: '远程兵', support: '支援兵' };
     const ownerClass = owner => owner || 'neutral';
     const esc = s => String(s);
     const playerName = owner => ({ player_a: 'A', player_b: 'B' }[owner] || owner);
     const maxTurnsLabel = () => '回合上限';
     function pausePlayback() { paused += 1; }
     ${visionBlock}
     ${formatter}
     ${renderer}
     const container = window.__container;
     const clicks = window.__clicks;
     const rebuilt = window.__rebuilt;
     const render = createEventLogRenderer(container);
     return {
       render,
       setEvents(next, step) { allEvents = [...next]; currentStep = step; },
       // 实时 SSE 推送：往同一个数组里追加（引用不变，走增量路径）。
       pushEvents(more, step) { allEvents.push(...more); currentStep = step ?? currentStep; },
       setStep(step) { currentStep = step; },
       setMode(mode) { visionMode = mode; },
       getMode: () => visionMode,
       eventVisibleInViewer,
       rowsFor: () => container.children.map(li => Number(li.dataset.step)),
       textsFor: () => container.children.map(li => li.textContent),
       typesFor: () => container.children.map(li => li.dataset.type),
       activeStep: () => { const li = container.children.find(c => c.classList.contains('active')); return li ? Number(li.dataset.step) : null; },
       click(step) { const li = container.children.find(c => Number(c.dataset.step) === step); clicks[0]({ target: { closest: sel => (sel === 'li[data-step]' ? li : null) } }); },
       clicks: () => clicks.length,
       rebuilt: () => rebuilt.slice(),
       paused: () => paused,
       pinned: () => pinnedReplayStep,
     };`,
  );
  const clicks: Array<(e: any) => void> = [];
  dom.container.addEventListener = (_type: string, fn: (e: any) => void) => { clicks.push(fn); };
  context.window.__container = dom.container;
  context.window.__clicks = clicks;
  context.window.__rebuilt = rebuilt;
  const api = factory(context.window, dom.documentMock, (step: number) => { rebuilt.push(step); });
  api.setEvents(events, events.length - 1);
  return { api, dom, rebuilt, clicks };
}

/** 事件夹具：A 视野 = (0,0)(0,1)；B 视野 = (1,0)(0,0)。第 3 条起 A 的视野缩成 (0,0)。 */
const LOG_EVENTS = [
  { seq: 1, type: 'game_start', payload: { players: { player_a: {}, player_b: {} } }, vision: { player_a: ['0,0', '0,1'], player_b: ['1,0', '0,0'] } },
  { seq: 2, type: 'round_start', payload: { roundNumber: 1 } },
  // B 在 A 视野外移动：(2,3)→(2,4) 都看不见 → 代入 A 时不渲染。
  { seq: 3, type: 'move', payload: { owner: 'player_b', unitId: 'u_b1', fromQ: 2, fromR: 3, toQ: 2, toR: 4 } },
  // A 自己的移动：恒显示。
  { seq: 4, type: 'move', payload: { owner: 'player_a', unitId: 'u_a1', fromQ: 0, fromR: 1, toQ: 0, toR: 0 } },
  // B 移进 (0,0)：A 看得见 → 显示。
  { seq: 5, type: 'move', payload: { owner: 'player_b', unitId: 'u_b1', fromQ: 2, fromR: 4, toQ: 0, toR: 0 } },
  // B 在 (3,3) 攻击落空：第三方永远收不到 → 不显示。
  { seq: 6, type: 'attack', payload: { owner: 'player_b', attackerId: 'u_b2', q: 3, r: 3, hit: false, targetId: null, damage: 0 } },
  // B 攻击 (0,0) 的 A 单位命中：格可见 → 显示。
  { seq: 7, type: 'attack', payload: { owner: 'player_b', attackerId: 'u_b1', q: 0, r: 0, hit: true, targetId: 'u_a1', damage: 12 } },
  // B 的动作失败：失败原因可能泄露位置 → 只给本人 → 不显示。
  { seq: 8, type: 'action_failed', payload: { owner: 'player_b', type: 'move', reason: 'destination_conflict', q: 0, r: 0 } },
  // B 单位在 (1,0) 阵亡（A 看不见 (1,0)，凶手也不是 A）→ 不显示。
  { seq: 9, type: 'unit_death', payload: { owner: 'player_b', unitId: 'u_b2', q: 1, r: 0, killer: null } },
  // B 单位在 (1,0) 阵亡，凶手是 A → 显示（凶手知道）。
  { seq: 10, type: 'unit_death', payload: { owner: 'player_b', unitId: 'u_b3', q: 1, r: 0, killer: 'player_a' } },
  // 公开事件：据点易手 / 收入 / 轮次 → 恒显示。
  { seq: 11, type: 'control_point_captured', payload: { owner: 'player_b', pointId: 'cp_east', q: 5, r: 5 } },
  { seq: 12, type: 'income', payload: { owner: 'player_b', amount: 12 } },
  // 从这一步起 A 的视野缩成 (0,0)：之后 B 在 (0,1) 的移动不再可见。
  { seq: 13, type: 'round_start', payload: { roundNumber: 2 }, vision: { player_a: ['0,0'] } },
  { seq: 14, type: 'move', payload: { owner: 'player_b', unitId: 'u_b1', fromQ: 0, fromR: 0, toQ: 0, toR: 1 } },
];

describe('fog event log visibility helpers (fog.js)', () => {
  const fog = loadFogEventVisibility();
  const map = fog.normalizeVisionMap({ player_a: ['0,0', '0,1'], player_b: ['1,0', '0,0'] })!;

  it('always shows public events and the viewer own events', () => {
    for (const type of ['round_start', 'round_end', 'round_resolved', 'income', 'comeback_supply', 'plan_committed', 'wait', 'turn_end',
      'artillery_warning', 'artillery_shrunk', 'artillery_damage', 'control_point_captured', 'control_point_neutralized',
      'headquarters_destroyed', 'player_eliminated', 'player_joined', 'name_rename', 'game_over']) {
      expect(fog.eventVisibleToViewer(map, 'player_a', { type, payload: { owner: 'player_b', q: 9, r: 9 } }), type).toBe(true);
    }
    // 本人的动作：即使坐标在本人视野之外也显示（自己的动作自己知道）。
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'move', payload: { owner: 'player_a', toQ: 9, toR: 9 } })).toBe(true);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'action_failed', payload: { owner: 'player_a', reason: 'x' } })).toBe(true);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'attack', payload: { owner: 'player_a', q: 9, r: 9, hit: false } })).toBe(true);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'player_left', payload: { playerId: 'player_a' } })).toBe(true);
    // 没有视野数据 / 没有代入视角：不过滤。
    expect(fog.eventVisibleToViewer(null, 'player_a', { type: 'move', payload: { owner: 'player_b', toQ: 9, toR: 9 } })).toBe(true);
    expect(fog.eventVisibleToViewer(map, null, { type: 'move', payload: { owner: 'player_b', toQ: 9, toR: 9 } })).toBe(true);
  });

  it('shows enemy move / deploy / demolish / heal / attack only on cells inside the vision at that moment', () => {
    const at = (type: string, payload: any) => fog.eventVisibleToViewer(map, 'player_a', { type, payload: { owner: 'player_b', ...payload } });
    expect(at('move', { toQ: 0, toR: 1 })).toBe(true);
    expect(at('move', { toQ: 2, toR: 4 })).toBe(false);
    // 缺目标坐标的敌军 move 不显示（没有可靠可见依据）。
    expect(at('move', {})).toBe(false);
    expect(at('deploy', { q: 0, r: 0 })).toBe(true);
    expect(at('deploy', { q: 1, r: 1 })).toBe(false);
    expect(at('demolish', { q: 0, r: 1 })).toBe(true);
    expect(at('heal', { q: 1, r: 0 })).toBe(false);
    // heal / control_point_repair 不带坐标时反查单位所在格（heal 查 targetId，repair 查 unitId）；查不到回落为可见。
    expect(at('heal', { targetId: 'u_b1' })).toBe(true);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'heal', payload: { owner: 'player_b', targetId: 'u_b1' } }, () => ({ q: 1, r: 0, owner: 'player_b' }))).toBe(false);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'heal', payload: { owner: 'player_b', targetId: 'u_b1' } }, () => ({ q: 0, r: 1, owner: 'player_b' }))).toBe(true);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'control_point_repair', payload: { owner: 'player_b', unitId: 'u_b1' } })).toBe(true);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'control_point_repair', payload: { owner: 'player_b', unitId: 'u_b1' } }, () => ({ q: 1, r: 0, owner: 'player_b' }))).toBe(false);
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'control_point_repair', payload: { owner: 'player_b', unitId: 'u_b1' } }, () => ({ q: 0, r: 0, owner: 'player_b' }))).toBe(true);
    expect(at('attack', { q: 0, r: 0, hit: true })).toBe(true);
    expect(at('attack', { q: 1, r: 0, hit: true })).toBe(false);
    // 开火落空按规范只给开火者：即使那一格看得见，第三方也收不到。
    expect(at('attack', { q: 0, r: 0, hit: false })).toBe(false);
    // 失败原因只给行动者本人。
    expect(at('action_failed', { q: 0, r: 0, reason: 'destination_conflict' })).toBe(false);
    // 未知事件类型：不藏。
    expect(at('some_future_event', { q: 9, r: 9 })).toBe(true);
  });

  it('shows unit_death by own unit, by killer, or by the dying cell being visible; falls back to the last known position', () => {
    const death = (payload: any, positionOf?: (unitId: string) => any) =>
      fog.eventVisibleToViewer(map, 'player_a', { type: 'unit_death', payload: { owner: 'player_b', ...payload } }, positionOf ?? null);
    expect(death({ unitId: 'u_b2', q: 0, r: 0, killer: 'player_a' })).toBe(true);
    expect(death({ unitId: 'u_b2', q: 0, r: 1, killer: null })).toBe(true);     // 死亡格可见
    expect(death({ unitId: 'u_b2', q: 1, r: 0, killer: 'player_b' })).toBe(false); // 死亡格不可见，凶手也不是本人
    expect(fog.eventVisibleToViewer(map, 'player_a', { type: 'unit_death', payload: { owner: 'player_a', unitId: 'u_a1', q: 9, r: 9 } })).toBe(true);
    // 旧事件没有坐标：按最后已知格反查。
    expect(death({ unitId: 'u_b2', killer: 'player_b' }, () => ({ q: 0, r: 1, owner: 'player_b' }))).toBe(true);
    expect(death({ unitId: 'u_b2', killer: 'player_b' }, () => ({ q: 2, r: 4, owner: 'player_b' }))).toBe(false);
    // 反查不到（残缺事件）：回落为可见，不误藏公开信息。
    expect(death({ unitId: 'u_unknown', killer: 'player_b' }, () => null)).toBe(true);
    expect(death({ unitId: 'u_unknown', killer: 'player_b' })).toBe(true);
  });

  it('tracks the last known position of each unit across the event prefix', () => {
    const tracker = fog.createUnitPositionTracker();
    const events = [
      { seq: 1, type: 'game_start', payload: { units: [{ id: 'u_a1', owner: 'player_a', q: 0, r: 0 }, { id: 'u_b1', owner: 'player_b', q: 1, r: 1 }] } },
      { seq: 2, type: 'move', payload: { unitId: 'u_b1', owner: 'player_b', fromQ: 1, fromR: 1, toQ: 2, toR: 2 } },
      { seq: 3, type: 'wait', payload: { owner: 'player_b' } },
      { seq: 4, type: 'deploy', payload: { unitId: 'u_b2', owner: 'player_b', q: 5, r: 5 } },
      { seq: 5, type: 'unit_death', payload: { unitId: 'u_b1', owner: 'player_b', q: 2, r: 2 } },
      { seq: 6, type: 'player_eliminated', payload: { playerId: 'player_b', removedUnitIds: ['u_b2'] } },
    ];
    // 事件时刻的位置：move 之前还是 (1,1)，之后是 (2,2)。
    expect(tracker.positionAt(events, 0, 'u_b1')).toEqual({ q: 1, r: 1, owner: 'player_b' });
    expect(tracker.positionAt(events, 1, 'u_b1')).toEqual({ q: 2, r: 2, owner: 'player_b' });
    expect(tracker.positionAt(events, 3, 'u_b1')).toEqual({ q: 2, r: 2, owner: 'player_b' });
    expect(tracker.positionAt(events, 3, 'u_b2')).toEqual({ q: 5, r: 5, owner: 'player_b' });
    // 淘汰后移除；未知 id / 空流 / 非 string id 都给 null。
    expect(tracker.positionAt(events, 5, 'u_b2')).toBeNull();
    expect(tracker.positionAt(events, 5, 'nope')).toBeNull();
    expect(tracker.positionAt([], 0, 'u_b1')).toBeNull();
    expect(tracker.positionAt(events, 0, 1 as unknown as string)).toBeNull();
    // 不改事件、不算视野：只读 payload。
    expect(events[1].payload).toEqual({ unitId: 'u_b1', owner: 'player_b', fromQ: 1, fromR: 1, toQ: 2, toR: 2 });
  });
});

describe('fog spectator event log follows the player view', () => {
  it('filters enemy events outside the viewer vision at the moment they happened, keeping real step indexes', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadEventLogHarness(page, LOG_EVENTS);

      // 全图：14 条全部渲染，倒序（最新在上），data-step 即真实下标。
      h.api.render();
      expect(h.api.rowsFor(), page).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
      expect(h.api.getMode(), page).toBe('all');

      // 代入 A：seq 3（B 视野外移动）、6（B 落空）、8（B 失败）、9（B 单位在不可见格阵亡，凶手不是 A）、
      // 14（视野缩小后 B 进 (0,1)）不渲染；本人与公开事件保留，其余下标不变。
      h.api.setMode('player_a');
      h.api.render();
      expect(h.api.rowsFor(), page).toEqual([12, 11, 10, 9, 6, 4, 3, 1, 0]);
      // 代入视角下序号按可见序列重编（第 9 条），不暴露全局 seq 的缺口。
      expect(h.api.textsFor()[0], page).toContain('#9');
      expect(h.api.typesFor(), page).toEqual(['round_start', 'income', 'control_point_captured', 'unit_death', 'attack', 'move', 'move', 'round_start', 'game_start']);
      // 每行 data-step 都指向真实事件下标，点击跳转仍用真实下标。
      h.api.click(10);
      expect(h.api.rebuilt(), page).toEqual([10]);
      expect(h.api.paused(), page).toBe(1);

      // 代入 B：B 的全部动作都显示；A 的 move 到 (0,0)（B 看得见）显示。
      h.api.setMode('player_b');
      h.api.render();
      expect(h.api.rowsFor(), page).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);

      // 切回全图：整表重建，行数恢复 14。
      h.api.setMode('all');
      h.api.render();
      expect(h.api.rowsFor(), page).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    }
  });

  it('keeps the active row bound to the real step even when that step is filtered out', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadEventLogHarness(page, LOG_EVENTS);
      h.api.setStep(10);
      h.api.render();
      expect(h.api.activeStep(), page).toBe(10);

      // seq 11（index 10）是公开事件，代入 A 仍显示并高亮。
      h.api.setMode('player_a');
      h.api.render();
      expect(h.api.activeStep(), page).toBe(10);

      // 当前步是被过滤的敌军 move（index 2）：没有高亮行，但不报错。
      h.api.setStep(2);
      h.api.render();
      expect(h.api.activeStep(), page).toBeNull();
      h.api.setStep(3);
      h.api.render();
      expect(h.api.activeStep(), page).toBe(3);
    }
  });

  it('does not pin the replay when the latest visible log row is clicked', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadEventLogHarness(page, LOG_EVENTS);
      h.api.setMode('player_a');
      h.api.setEvents(LOG_EVENTS, 12);
      h.api.render();
      // A 的可见序列最后一条是 index 12：点它等于继续跟随最新，不算固定回放。
      h.api.click(12);
      expect(h.api.pinned(), page).toBe(false);
      expect(h.api.rebuilt(), page).toEqual([12]);
      // 隐藏尾部（index 13）不在可见日志里，点击最新可见行也不会把它应用进来。
      expect(h.api.rebuilt(), page).not.toContain(13);
      // 点更早的可见行才固定回放。
      h.api.click(10);
      expect(h.api.pinned(), page).toBe(true);
      expect(h.api.rebuilt(), page).toEqual([12, 10]);
    }
  });

  it('rebuilds the cached rows when the view changes even though allEvents keeps the same reference', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadEventLogHarness(page, LOG_EVENTS);
      h.api.render();
      const before = h.dom.container.children.slice();
      // 同一数组引用再渲染：不重建（缓存命中）。
      h.api.render();
      expect(h.dom.container.children[0], page).toBe(before[0]);
      expect(h.dom.created.length, page).toBe(14);

      // 切视角：即使 allEvents 引用不变也整表重建（新的 li 节点）。
      h.api.setMode('player_a');
      h.api.render();
      expect(h.dom.container.children.length, page).toBe(9);
      expect(h.dom.created.length, page).toBe(14 + 9);
      expect(h.dom.container.children.some(li => before.includes(li)), page).toBe(false);
    }
  });

  it('appends only the newly visible events on a live SSE push while a view is active', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadEventLogHarness(page, LOG_EVENTS);
      h.api.setMode('player_a');
      h.api.render();
      expect(h.api.rowsFor(), page).toEqual([12, 11, 10, 9, 6, 4, 3, 1, 0]);

      // 实时推三条：B 视野外移动（隐藏）、B 进 (0,0)（显示）、round_start（公开）。
      const pushed = [
        { seq: 15, type: 'move', payload: { owner: 'player_b', unitId: 'u_b1', fromQ: 0, fromR: 1, toQ: 4, toR: 4 } },
        { seq: 16, type: 'move', payload: { owner: 'player_b', unitId: 'u_b1', fromQ: 4, fromR: 4, toQ: 0, toR: 0 } },
        { seq: 17, type: 'round_start', payload: { roundNumber: 3 } },
      ];
      h.api.pushEvents(pushed, 16);
      h.api.render();
      expect(h.api.rowsFor(), page).toEqual([16, 15, 12, 11, 10, 9, 6, 4, 3, 1, 0]);
      expect(h.api.textsFor()[0], page).toContain('#11');
      // 旧节点保留（增量追加，不是整表重建）。
      expect(h.dom.created.length, page).toBe(9 + 2);
      expect(h.api.activeStep(), page).toBe(16);
    }
  });

  it('keeps the full-board log untouched in all-map mode and for non-fog games', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadEventLogHarness(page, LOG_EVENTS);
      h.api.render();
      expect(h.api.rowsFor().length, page).toBe(14);
      // 全图模式下 eventVisibleInViewer 不参与：源码里过滤只在 viewer 存在时进入。
      const renderer = slice(read(page).replace(/\r\n/g, '\n'), 'function createEventLogRenderer(container, afterSelect = () => {}) {', '\nfunction ');
      expect(renderer, page).toContain('if (viewer && !eventVisibleInViewer(ev, i, viewer)) { rows[i] = null; continue; }');
      expect(renderer, page).toContain('const nextVisionKey = visionViewer() || VISION_MODE_ALL;');
      expect(renderer, page).toContain('if (source !== allEvents || nextVisionKey !== visionKey) {');
      // 回归锚点保留：最新在上、真实下标、当前步按真实下标取行。
      expect(renderer, page).toContain('li.dataset.step = i');
      expect(renderer, page).toContain('rows[currentStep]');
      expect(renderer, page).toContain('fragment.prepend(li)');
      expect(renderer, page).toContain('container.prepend(fragment)');
      // 过滤口径走 fog.js 的纯函数，页面不在客户端算视野。
      expect(renderer, page).not.toContain('visibleCellsFor');
      expect(read('public/fog.js')).toContain('function eventVisibleToViewer(map, viewer, ev, positionOf = null)');
    }
  });
});

// ---------------------------------------------------------------------------
// 代入视角的收口：审查发现的 5 处泄露 / 残留 + 1 处快捷键冲突（桌面 app.js / 移动 spectator-m.js 同构）。
// ---------------------------------------------------------------------------

/** 按 `^function name(` 切出整个顶层函数（到列首的 `\n}` 为止）。 */
function fnSource(source: string, name: string): string {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(source);
  if (!match) throw new Error(`Missing ${name}`);
  return source.slice(match.index, source.indexOf('\n}', match.index) + 2);
}

const HARDENING_FILES = ['public/app.js', 'public/spectator-m.js'];

/** 最小 DOM 元素：记 textContent / innerHTML / classList，够渲染函数与选中态用。 */
function miniEl(id = ''): any {
  const listeners = new Map<string, Array<(e: any) => void>>();
  let text = '';
  let html = '';
  return {
    id, value: '', hidden: false, disabled: false,
    get textContent() { return text; }, set textContent(value) { text = String(value); html = ''; },
    get innerHTML() { return html; }, set innerHTML(value) { html = String(value); text = ''; },
    dataset: {} as Record<string, string>,
    classList: { values: new Set<string>(), add(...n: string[]) { n.forEach(x => this.values.add(x)); }, remove(...n: string[]) { n.forEach(x => this.values.delete(x)); }, contains(n: string) { return this.values.has(n); } },
    addEventListener(type: string, fn: (e: any) => void) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type)!.push(fn); },
    dispatch(type: string, e: any) { for (const fn of listeners.get(type) || []) fn(e); },
    querySelector: () => null, closest: () => null, focus() {}, getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    style: { setProperty() {} },
  };
}

type HardeningHarness = {
  api: any;
  els: Record<string, any>;
  document: any;
  keyboardHandlers: Array<(e: any) => void>;
  played: () => number;
};

/**
 * 在沙箱里执行页面真实函数：视野助手 + 事件详情 + 选中卡 + 移动端点按 / 悬停 + 快捷键。
 * DOM 全是桩，只看函数对 innerHTML / textContent / 选中态的影响。
 */
function loadHardeningHarness(file: string, options: { events?: any[]; step?: number } = {}): HardeningHarness {
  const mobile = file.endsWith('spectator-m.js');
  const source = read(file).replace(/\r\n/g, '\n');
  const visionBlock = slice(source, '// ---- 迷雾观战视野', 'function setCellTerrain(');
  const names = ['esc', 'playerLabel', 'playerName', 'ownerClass', 'typeClass', 'entityTokenClass', 'entityTokenMarkup', 'entityShortName',
    'playerNameControl', 'hpClass', 'statItem', 'controlPointEffect', 'cpDeployEnabled', 'controlPointLabel', 'controlPointStats',
    'renderEntityCard', 'renderControlPointCard', 'eventLabel', 'formatEventShort', 'resultText', 'maxTurnsLabel',
    'renderDetail', 'eventHiddenInViewer', 'clearSelection',
    'pointVisibleForViewer', 'effectVisibleForViewer', 'unitViewForViewer',
    ...(mobile ? ['drawerEventDetailHtml', 'handleBoardTap', 'updateHoverFromPoint', 'renderSelectionInfo'] : ['renderSelectionInfo']),
  ].map(name => fnSource(source, name)).join('\n');
  const geometry = ['hexToRaw', 'hexToPixel', 'cubeRound', 'pixelToHex', 'hexCorners', 'pathHex', 'hexCornersRaw', 'computeLayout']
    .map(name => fnSource(source, name)).join('\n');
  const constants = slice(source, 'const UNIT_NAMES =', 'function entityShortName(');
  const labelsBlock = slice(source, 'const EVENT_LABELS = {', 'const PHASE_LABELS');
  const phasBlock = slice(source, 'const PHASE_LABELS = {', 'const MODE_LABELS');

  const elsById: Record<string, any> = {
    'detail-content': miniEl('detail-content'), 'selection-detail': miniEl('selection-detail'), 'cell-info': miniEl('cell-info'),
    'drawer-event-detail': miniEl('drawer-event-detail'), 'drawer-selection': miniEl('drawer-selection'), 'turn-info': miniEl('turn-info'),
  };
  const els = {
    detail: elsById['detail-content'], sel: elsById['selection-detail'], cellInfo: elsById['cell-info'],
    drawerDetail: elsById['drawer-event-detail'], drawerSel: elsById['drawer-selection'], turnInfo: elsById['turn-info'],
  };
  const keyboardHandlers: Array<(e: any) => void> = [];
  const documentMock = {
    getElementById: (id: string) => elsById[id] ?? null,
    addEventListener: (type: string, fn: (e: any) => void) => { if (type === 'keydown') keyboardHandlers.push(fn); },
    createElement: () => miniEl(),
    createDocumentFragment: () => miniEl(),
  };
  const context: any = { window: {}, console, document: documentMock, performance: { now: () => 0 }, requestAnimationFrame: () => {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/fog.js'), context);
  const keyboardSource = (() => {
    const idx = source.indexOf("document.addEventListener('keydown', e => {\n  // 焦点在表单控件");
    if (idx < 0) return '';
    return source.slice(idx, source.indexOf('\n});', idx) + 4);
  })();
  const factory = new Function(
    'window', 'document', 'performance', 'requestAnimationFrame',
    `const HEX_SIZE = 28, PAD = 42, SQRT3 = Math.sqrt(3);
     const TERRAIN = { plain: '#111923', water: '#183a55', blocker: '#393f46' };
     const PLAYER_IDS = ['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f', 'player_g', 'player_h'];
     const OWNER_COLORS = { player_a: '#66ccff', player_b: '#ff9966', player_c: '#9fdf6f', player_d: '#d98cff' };
     const OWNER_COLOR = OWNER_COLORS;
     ${constants}
     ${labelsBlock}
     ${phasBlock}
     let gameConfig = { mode: 'fog', balance: { maxTurns: 30, actionsPerTurn: 6, adjudicationWeights: { enemyHqDamage: 1, ownHqHp: 1, controlPoint: 1, armyValue: 1, supplies: 1, killValue: 1 } } };
     let playerNames = { player_a: '玩家 A', player_b: '玩家 B' };
     let allEvents = [];
     let currentStep = -1;
     let hoverCell = null;
     let layout = { minX: 0, minY: 0, width: 840, height: 840 };
     let state = null;
     let fogLockedView = false;
     let playing = false;
     let playTimer = null;
     let canvas = { width: 840, height: 840 };
     const ctx = {};
     let boardScale = 1, boardPanX = 0, boardPanY = 0;
     let boardViewport = null;
     const cellInfoEl = window.__els.cellInfo;
     const selDetailEl = window.__els.sel;
     const detailEl = window.__els.detail;
     const eventsEl = { addEventListener() {} };
     const VISION_MODE_ALL = 'all';
     const visionResolver = window.FogView.createVisionResolver();
     let visionMode = VISION_MODE_ALL;
     let stateVision = null;
     const VISION_RAW_HINT = '<div class="ev-raw ev-raw-masked">代入视角下不显示原始数据；切换到「全图」查看完整 payload</div>';
     const VISION_HIDDEN_STEP = '<div class="ev-empty">该步在代入视野下不可见</div>';
     function pausePlayback() { playing = false; }
     function startPlayback() { playing = true; window.__played += 1; }
     function stepForward() {}
     function stepBackward() {}
     function rebuildToStep() {}
     function buildTimelineMarkers() {}
     function renderSidebar() {}
     function updateControls() {}
     function drawBoard() {}
     function drawBoardOnly() {}
     function syncMobileChrome() {}
     function eventToCanvasPoint() { return { x: 0, y: 0 }; }
     ${geometry}
     ${names}
     ${visionBlock}
     ${keyboardSource}
     return {
       setEvents(next, step) { allEvents = next; currentStep = step; },
       setStep(step) { currentStep = step; },
       setState(next) { state = next; },
       setMode: setVisionMode,
       getMode: () => visionMode,
       renderDetail, eventHiddenInViewer, clearSelection,
       entityAt, unitHiddenForViewer, effectVisibleForViewer, unitViewForViewer, pointVisibleForViewer,
       ${mobile ? 'handleBoardTap, updateHoverFromPoint, renderSelectionInfo, drawerEventDetailHtml,' : 'renderSelectionInfo,'}
       setViewport() { boardViewport = window.__els.viewport; },
       renderEntityCard, renderControlPointCard, ownerClass, typeClass, playerNameControl,
     };`,
  );
  context.window.__els = { ...els, viewport: miniEl('board-viewport') };
  context.window.__played = 0;
  const api = factory(context.window, documentMock, context.performance, context.requestAnimationFrame);
  const events = options.events ?? [];
  api.setEvents(events, options.step ?? events.length - 1);
  api.setState({
    cells: VISION_CELLS,
    units: new Map([
      ['u_a', { id: 'u_a', owner: 'player_a', q: 0, r: 0, hp: 10, maxHp: 10, alive: true, type: 'infantry' }],
      ['u_b_hidden', { id: 'u_b_hidden', owner: 'player_b', q: 1, r: -1, hp: 10, maxHp: 10, alive: true, type: 'scout' }],
      ['u_b_seen', { id: 'u_b_seen', owner: 'player_b', q: 0, r: 0, hp: 10, maxHp: 10, alive: true, type: 'ranger' }],
    ]),
    headquarters: new Map([['hq_b', { id: 'hq_b', owner: 'player_b', q: 1, r: 0, hp: 100, maxHp: 100, alive: true }]]),
    controlPoints: new Map(),
    result: null,
  });
  return { api, els, document: documentMock, keyboardHandlers, played: () => context.window.__played };
}

/** 恶意回放：vision 键带 HTML、格键乱写、事件 owner / type / 坐标 / 名字都带 HTML。 */
const MALICIOUS_VISION = {
  player_a: VISION_A,
  ['<img src=x onerror=window.__pwned=1>']: ['0,0', '<b>'],
  ['player_b"><script>window.__pwned=1</script>']: ['1,0'],
  ['player_b']: ['1,-1', '1,0', '0,0', '"><img src=x>'],
};

describe('fog spectator view hardening', () => {
  describe('1) XSS: vision / owner / type keys cannot reach class or markup', () => {
    it('normalizeVisionMap and mergeVision only accept the server playerId whitelist and well-formed cell keys', () => {
      const fog = loadFogVision();
      const map = fog.normalizeVisionMap(MALICIOUS_VISION)!;
      // 只有 player_a / player_b 成为座位；格键只保留 "q,r"。
      expect(fog.visionPlayers(map)).toEqual(['player_a', 'player_b']);
      expect([...map.get('player_b')!]).toEqual(['1,-1', '1,0', '0,0']);
      expect(fog.normalizeVisionMap({ '<img src=x>': ['0,0'] })).toBeNull();
      expect(fog.isPlayerId('player_a')).toBe(true);
      expect(fog.isPlayerId('<img src=x>')).toBe(false);
      expect(fog.isPlayerId('player_i')).toBe(false);
      // 增量路径同样白名单：恶意座位不会借 SSE / 回放增量混进来。
      const resolver = fog.createVisionResolver();
      const events = [
        { seq: 1, type: 'game_start', vision: { player_a: VISION_A } },
        { seq: 2, type: 'move', vision: { ['<img src=x onerror=1>']: ['9,9'], player_b: ['1,0'] } },
      ];
      const merged = resolver.at(events, 1)!;
      expect(fog.visionPlayers(merged)).toEqual(['player_a', 'player_b']);
      expect([...merged.get('player_a')!]).toEqual(VISION_A);
    });

    it('ownerClass / typeClass strip everything but [A-Za-z0-9-] so no markup can enter class="..."', () => {
      for (const page of HARDENING_FILES) {
        const h = loadHardeningHarness(page);
        expect(h.api.ownerClass('<img src=x onerror=window.__pwned=1>'), page).toBe('imgsrcxonerrorwindow--pwned1');
        expect(h.api.ownerClass('player_a'), page).toBe('player-a');
        expect(h.api.ownerClass('player_b"><script>x</script>'), page).toBe('player-bscriptxscript');
        expect(h.api.ownerClass(''), page).toBe('neutral');
        expect(h.api.ownerClass(null), page).toBe('neutral');
        expect(h.api.typeClass('move"><img src=x>'), page).toBe('moveimgsrcx');
        expect(h.api.typeClass('round_start'), page).toBe('round_start');
        expect(h.api.typeClass(undefined), page).toBe('');
      }
    });

    it('renders the vision switch from a malicious replay without injecting nodes and with only whitelisted classes', () => {
      for (const page of HARDENING_FILES) {
        const h = loadVisionHarness(page);
        h.api.setConfig({ mode: 'fog' });
        h.api.setEvents([{ seq: 1, type: 'game_start', vision: MALICIOUS_VISION }], 0);
        h.api.renderVisionSwitch();
        const html = h.dom.visionSwitch.innerHTML as string;
        expect(html, page).not.toContain('<img');
        expect(html, page).not.toContain('<script');
        expect(html, page).not.toContain('onerror');
        // 座位数正确：只有 A、B 两个按钮 + 全图。
        expect((html.match(/data-vision="player_[ab]"/g) || []).length, page).toBe(2);
        expect(html, page).not.toContain('player_i');
        // 所有 class 属性值只含白名单字符。
        for (const m of html.matchAll(/class="([^"]*)"/g)) expect(m[1], page).toMatch(/^[A-Za-z0-9 _-]*$/);
        // 代入某个座位时按钮仍只有合法 data-vision。
        h.api.setVisionMode('player_b');
        h.api.renderVisionSwitch();
        expect(h.dom.visionSwitch.innerHTML, page).toMatch(/data-vision="player_b"[^>]*aria-pressed="true"/);
      }
    });

    it('escapes entity / control point coordinates and types coming from state or a replay', () => {
      for (const page of HARDENING_FILES) {
        const h = loadHardeningHarness(page);
        const evil = {
          id: 'u_x', owner: 'player_b', type: 'scout"><img src=x onerror=window.__pwned=1>', q: '"><img src=x>', r: 1,
          hp: '<b>hp</b>', maxHp: 20, attack: '<i>', defense: 2, moveRange: 3, attackRange: 1, healPower: 0, cost: 5,
        };
        const html = h.api.renderEntityCard(evil) as string;
        expect(html, page).not.toContain('<img');
        expect(html, page).not.toContain('<b>hp</b>');
        expect(html, page).toContain('&lt;img src=x&gt;');
        expect(html, page).toContain('class="token-icon scoutimgsrcxonerrorwindow__pwned1"');
        const cpHtml = h.api.renderControlPointCard({ id: 'cp', name: '<script>x</script>', q: '<x>', r: 0, kind: 'supply', owner: null }) as string;
        expect(cpHtml, page).not.toContain('<script>');
        expect(cpHtml, page).toContain('&lt;script&gt;x&lt;/script&gt;');
      // 类型进 class 的另一处：事件详情 ev-type 也走 typeClass。
        const source = read(page);
        expect(source, page).not.toMatch(/class="ev-type \$\{ev\.type\}"/);
        expect(source, page).toContain('class="ev-type ${typeClass(ev.type)}"');
        expect(source, page).not.toContain('坐标 (${ent.q}, ${ent.r})');
        expect(source, page).not.toContain('坐标 (${cp.q}, ${cp.r})');
      }
    });

    it('escapes the owner that goes into the rename button attribute, so an imported replay cannot inject a handler', () => {
      // 威胁模型同 vision 键：回放里 units[].owner 是任意字符串，选中卡 / 资源卡 / 计分卡都会渲染改名按钮。
      // 属性值不转义时 `x" onmouseover="...` 会闭合 data-rename-player 并新增事件属性，悬停即执行。
      const payloads = [
        'x" onmouseover="window.__pwned=1',
        'x" onfocus="window.__pwned=1" autofocus="',
        '"><img src=x onerror=window.__pwned=1>',
        "x' onmouseover='window.__pwned=1",
      ];
      for (const page of HARDENING_FILES) {
        const h = loadHardeningHarness(page);
        for (const evil of payloads) {
          const html = h.api.playerNameControl(evil) as string;
          // 双引号属性集：整段标签只允许模板自带的 3 个属性 × 2 个引号。
          // 多一个引号就意味着 payload 闭合了某个属性、掺进了新属性或标签。
          expect((html.match(/"/g) || []).length, `${page} ${evil}`).toBe(6);
          expect(html, `${page} ${evil}`).not.toContain('<img');
          expect(html, `${page} ${evil}`).not.toContain('<script');
          // 结构断言：只有模板自带的三个属性，不会多出事件属性或新标签。
          const attrs = [...html.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)];
          expect(attrs.map(match => match[1]), `${page} ${evil}`).toEqual(['class', 'data-rename-player', 'title']);
          expect(attrs[0][2], `${page} ${evil}`).toMatch(/^[A-Za-z0-9 _-]*$/);
          expect(attrs[1][2], `${page} ${evil}`).toBe(
            evil.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
          );
        }
        // 合法座位 id 不受影响：类名走 ownerClass，属性值原样回读给 renamePlayer。
        const ok = h.api.playerNameControl('player_b') as string;
        expect(ok, page).toContain('class="player-name player-b"');
        expect(ok, page).toContain('data-rename-player="player_b"');
      }
    });
  });

  describe('2) mobile tap / hover respect the player view', () => {
    it('does not surface an unseen enemy unit on tap or hover while a view is active', () => {
      const page = 'public/spectator-m.js';
      const h = loadHardeningHarness(page, { events: [{ seq: 1, type: 'game_start', vision: { player_a: VISION_A, player_b: VISION_B } }], step: 0 });
      h.api.setViewport();
      // (1,-1) 只有 B 的 u_b_hidden：代入 A 时点按 / 悬停不得出现它的类型 / HP / 坐标。
      h.api.setMode('player_a');
      h.api.handleBoardTap({ q: 1, r: -1 });
      expect(h.els.cellInfo.textContent).toBe('(1, -1)');
      expect(h.els.sel.innerHTML, page).not.toContain('侦察兵');
      expect(h.els.sel.innerHTML, '').not.toContain('u_b_hidden');
      // 悬停走同一口径：选中卡不出敌军。
      h.els.sel.innerHTML = '';
      // 悬停像素按 hexToPixel 公式复算到 (1,-1)。
      const px = (() => { const HEX = 28, SQ = Math.sqrt(3); return { x: HEX * SQ * (1 + -1 / 2) + 42, y: HEX * 1.5 * -1 + 42 }; })();
      h.api.updateHoverFromPoint(px);
      expect(h.els.cellInfo.textContent, 'hover cell info').not.toContain('侦察兵');
      // 总部位置公开：代入 A 点 B 总部仍能看到。
      h.api.handleBoardTap({ q: 1, r: 0 });
      expect(h.els.cellInfo.textContent).toContain('100/100');
      // 全图：敌军可见。
      h.api.setMode('all');
      h.api.handleBoardTap({ q: 1, r: -1 });
      expect(h.els.cellInfo.textContent).toContain('侦察兵 10/10');
    });

    it('sources the mobile tap / hover through entityAt (no raw state.units scan left)', () => {
      const source = read('public/spectator-m.js');
      const tap = fnSource(source, 'handleBoardTap');
      const hover = fnSource(source, 'updateHoverFromPoint');
      expect(tap).toContain('const ent = entityAt(cell.q, cell.r);');
      expect(hover).toContain('const ent = entityAt(h.q, h.r);');
      expect(hover).toContain('renderSelectionInfo(entityAt(hoverCell.q, hoverCell.r), cp);');
      for (const fn of [tap, hover]) expect(fn).not.toContain('state.units?.values?.()');
    });
  });

  describe('3) event detail: hidden step placeholder, no raw payload in a view, full board unchanged', () => {
    const DETAIL_EVENTS = LOG_EVENTS;

    it('desktop: hidden step shows a placeholder; visible step hides raw data; full board restores it', () => {
      const page = 'public/app.js';
      const h = loadHardeningHarness(page, { events: DETAIL_EVENTS, step: 2 });
      // 全图：原始数据折叠块存在，含 payload。
      h.api.renderDetail();
      expect(h.els.detail.innerHTML).toContain('<details class="ev-raw">');
      expect(h.els.detail.innerHTML).toContain('&quot;unitId&quot;: &quot;u_b1&quot;');
      // 代入 A：第 2 步是 B 在视野外的 move → 占位，不渲染 payload。
      h.api.setMode('player_a');
      h.api.renderDetail();
      expect(h.els.detail.innerHTML).toBe('<div class="ev-empty">该步在代入视野下不可见</div>');
      expect(h.els.detail.innerHTML).not.toContain('u_b1');
      expect(h.api.eventHiddenInViewer()).toBe(true);
      // 可见步（B 攻击 (0,0) 命中，index 6）：有标题与摘要，但没有原始数据，只有提示。
      h.api.setStep(6);
      h.api.renderDetail();
      expect(h.els.detail.innerHTML).toContain('ev-detail-head');
      expect(h.els.detail.innerHTML).not.toContain('<details');
      expect(h.els.detail.innerHTML).not.toContain('&quot;attackerId&quot;');
      expect(h.els.detail.innerHTML).toContain('代入视角下不显示原始数据');
      expect(h.els.detail.innerHTML).toContain('切换到「全图」');
      // 切回全图：原始数据恢复。
      h.api.setMode('all');
      h.api.renderDetail();
      expect(h.els.detail.innerHTML).toContain('<details class="ev-raw">');
      expect(h.els.detail.innerHTML).toContain('&quot;attackerId&quot;: &quot;u_b1&quot;');
    });

    it('mobile: strip summary and drawer follow the same rule, and the drawer clears when there is no event', () => {
      const page = 'public/spectator-m.js';
      const h = loadHardeningHarness(page, { events: DETAIL_EVENTS, step: 2 });
      h.api.renderDetail();
      expect(h.els.drawerDetail.innerHTML).toContain('&quot;unitId&quot;: &quot;u_b1&quot;');
      h.api.setMode('player_a');
      h.api.renderDetail();
      expect(h.els.detail.innerHTML).toContain('该步在代入视野下不可见');
      expect(h.els.drawerDetail.innerHTML).toBe('<span style="color:#666">该步在代入视野下不可见</span>');
      expect(h.els.drawerDetail.innerHTML).not.toContain('u_b1');
      h.api.setStep(6);
      h.api.renderDetail();
      expect(h.els.detail.innerHTML).toContain('sel-summary-line');
      expect(h.els.drawerDetail.innerHTML).toContain('代入视角下不显示原始数据');
      expect(h.els.drawerDetail.innerHTML).not.toContain('&quot;attackerId&quot;');
      h.api.setMode('all');
      h.api.renderDetail();
      expect(h.els.drawerDetail.innerHTML).toContain('&quot;attackerId&quot;: &quot;u_b1&quot;');
      // 删局 / 切局：事件清空 → 抽屉「当前事件」清空而不是保留上一局 payload。
      h.api.setEvents([], -1);
      h.api.renderDetail();
      expect(h.els.drawerDetail.innerHTML).toBe('<span style="color:#666">无操作</span>');
      expect(h.els.drawerDetail.innerHTML).not.toContain('u_b1');
      expect(h.api.drawerEventDetailHtml()).toBe('<span style="color:#666">无操作</span>');
      // syncMobileChrome 不再自己拼 payload，统一走助手（源码级断言）。
      const sync = fnSource(read(page).replace(/\r\n/g, '\n'), 'syncMobileChrome');
      expect(sync).toContain('drawerDetail.innerHTML = drawerEventDetailHtml();');
      expect(sync).not.toContain('JSON.stringify(ev.payload');
    });
  });

  describe('4) effects and move animation never mark a hidden cell', () => {
    it('drawEffects passes every covered point (origin, beam end + line samples, pierce/slash/heal cells) to the predicate', () => {
      const source = read('public/board-animation.js');
      expect(source).toContain('function coveredPoints(effect)');
      expect(source).toContain('if (visibleAt && !visibleAt(coveredPoints(effect))) continue;');
      // 行为：用真实 board-animation 记录谓词收到的点。
      const harness = loadEffectsHarness();
      // 光束 (0,0)→(300,0)：采样点应覆盖连线中段，且终点隐藏时整条不画。
      const seen: Array<Array<{ x: number; y: number }>> = [];
      harness.attack({ attackerId: 'u1', q: 3, r: 0, aimQ: 3, aimR: 0, hit: true, targetId: 't1', shape: 'single', locked: true, actualDamage: 5 });
      harness.draw(100, points => { seen.push(points); return points.every(pt => pt.x < 250); });
      const beam = seen.find(points => points.some(pt => pt.x >= 300));
      expect(beam, 'beam covered points recorded').toBeTruthy();
      expect(beam!.length).toBeGreaterThan(5);
      expect(beam!.some(pt => pt.x > 50 && pt.x < 250), 'samples along the beam').toBe(true);
      expect(beam, 'beam end is a covered point').toContainEqual({ x: 300, y: 0 });
      expect(beam!.at(-1).x, 'samples stop before the end point').toBeLessThan(300);
      expect(seen.length, 'only one effect family drawn').toBeGreaterThanOrEqual(1);
      // 谓词拒绝（终点隐藏）：整条特效不画。
      expect(harness.count()).toBe(0);
      // 不传谓词：全部照画（旧行为不变）。
      harness.draw(100, null as any);
      expect(harness.count()).toBeGreaterThan(0);
    });

    it('unitViewForViewer drops a hidden interpolation origin instead of sliding in from it', () => {
      for (const page of HARDENING_FILES) {
        const h = loadHardeningHarness(page);
        h.api.setEvents([{ seq: 1, type: 'game_start', vision: { player_a: VISION_A, player_b: VISION_B } }], 0);
        h.api.setMode('player_a');
        // 插值起点在 (1,0)（A 看不见），终点 (0,0)（可见）：视图应直接落在终点。
        const view = { x: 1000, y: 1000, tx: 200, ty: 300, alpha: 1, scale: 1 };
        // 让起点像素落在 (1,0)：用 hexToPixel 公式复算。
        const HEX = 28, SQ = Math.sqrt(3);
        const px = (q: number, r: number) => ({ x: HEX * SQ * (q + r / 2) + 42, y: HEX * 1.5 * r + 42 });
        const hiddenOrigin = px(1, 0);
        const visibleEnd = px(0, 0);
        const moved = h.api.unitViewForViewer({ q: 0, r: 0 }, { ...view, x: hiddenOrigin.x, y: hiddenOrigin.y, tx: visibleEnd.x, ty: visibleEnd.y });
        expect(moved, page).toMatchObject({ x: visibleEnd.x, y: visibleEnd.y });
        // 起点可见：原视图原样返回。
        const keptView = { ...view, x: visibleEnd.x, y: visibleEnd.y, tx: visibleEnd.x, ty: visibleEnd.y };
        expect(h.api.unitViewForViewer({ q: 0, r: 0 }, keptView), page).toBe(keptView);
        // 覆盖点谓词（仍在代入 A）：任一点不可见 → false。
        const far = px(1, 0);
        expect(h.api.effectVisibleForViewer([visibleEnd]), page).toBe(true);
        expect(h.api.effectVisibleForViewer([visibleEnd, far]), page).toBe(false);
        // 全图：不干预。
        h.api.setMode('all');
        expect(h.api.unitViewForViewer({ q: 0, r: 0 }, view), page).toBe(view);
        expect(h.api.effectVisibleForViewer([far]), page).toBe(true);
      }
    });
  });

  describe('5) switching view clears the selection; 6) keyboard does not steal Space on buttons', () => {
    it('setVisionMode clears the selected unit card and the coordinate hint on both pages', () => {
      for (const page of HARDENING_FILES) {
        const h = loadHardeningHarness(page, { events: LOG_EVENTS, step: 3 });
        // 全图选中敌军后再代入 A：卡片与坐标提示都要清掉。
        h.api.renderSelectionInfo({ id: 'u_b_hidden', owner: 'player_b', type: 'scout', q: 1, r: -1, hp: 10, maxHp: 10, attack: 1, defense: 1, moveRange: 1, attackRange: 1, cost: 1 }, null);
        expect(h.els.sel.innerHTML).toContain('侦察兵');
        h.els.cellInfo.textContent = '(1, -1) | 侦察兵 10/10';
        h.api.setMode('player_a');
        expect(h.els.sel.innerHTML + h.els.sel.textContent, page).not.toContain('侦察兵');
        expect(h.els.sel.innerHTML + h.els.sel.textContent, page).toContain('点击');
        expect(h.els.cellInfo.textContent, page).toBe('');
        if (page.endsWith('spectator-m.js')) expect(h.els.drawerSel.innerHTML, page).not.toContain('侦察兵');
      }
    });

    it('ignores the global playback shortcuts while focus is on a button or form control', () => {
      for (const page of HARDENING_FILES) {
        const h = loadHardeningHarness(page);
        expect(h.keyboardHandlers.length, page).toBe(1);
        const handler = h.keyboardHandlers[0];
        const on = (selector: string | null) => ({ key: ' ', preventDefault: vi.fn(), target: { tagName: 'DIV', closest: (sel: string) => (selector && sel.split(',').some(s => s.trim() === selector) ? {} : null) } });
        // 焦点在视野按钮 / 播放按钮上：Space 不触发播放。
        handler(on('button'));
        expect(h.played(), page).toBe(0);
        handler(on('input'));
        handler(on('select'));
        handler(on('[role="button"]'));
        expect(h.played(), page).toBe(0);
        // 焦点在页面上：照旧播放。
        handler(on(null));
        expect(h.played(), page).toBe(1);
        expect(read(page), page).toContain("if (e.target.closest?.('input, select, textarea, button, a, [role=\"button\"]')) return;");
      }
    });
  });
});

/** 用真实 board-animation 驱动一条攻击特效，记录 drawEffects 传给谓词的覆盖点。 */
function loadEffectsHarness() {
  const source = read('public/board-animation.js');
  const context: any = {
    window: { matchMedia: () => ({ matches: false }) },
    document: { hidden: false, addEventListener() {}, createElement: () => ({ getContext: () => ({}), width: 0, height: 0 }) },
    performance: { now: () => 0 }, requestAnimationFrame: () => {}, cancelAnimationFrame() {},
  };

  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  const recording = {
    calls: [] as Array<{ name: string; args: unknown[] }>,
    fillStyles: [] as string[], strokeStyles: [] as string[], texts: [] as string[],
    globalAlpha: 1, lineWidth: 1, lineCap: 'butt', shadowColor: '', shadowBlur: 0, font: '', textAlign: 'start',
    set fillStyle(v: string) { this.fillStyles.push(v); }, get fillStyle() { return ''; },
    set strokeStyle(v: string) { this.strokeStyles.push(v); }, get strokeStyle() { return ''; },
    save() {}, restore() {}, translate() {}, rotate() {}, createLinearGradient() { return { addColorStop() {} }; },
    beginPath() {}, closePath() {}, stroke() { this.calls.push({ name: 'stroke', args: [] }); },
    fill() { this.calls.push({ name: 'fill', args: [] }); }, moveTo() {}, lineTo() {}, arc() {}, fillRect() {}, clearRect() {},
    strokeText(t: string) { this.texts.push(t); }, fillText(t: string) { this.texts.push(t); }, setLineDash() {},
    drawImage() {}, getImageData() { return { data: [] }; },
  };
  const px = (q: number, r: number) => ({ x: 100 * q, y: 0 * r });
  const animation = context.window.BoardAnimation.create({ hexToPixel: px, ownerColor: () => '#fff', render: () => {} });
  let drawn = 0;
  const state = { units: new Map([['u1', { id: 'u1', q: 0, r: 0, alive: true }], ['t1', { id: 't1', q: 3, r: 0, alive: true }]]), headquarters: new Map(), controlPoints: new Map() } as any;
  animation.syncState(state, { animate: false });
  return {
    attack(payload: Record<string, unknown>) {
      animation.recordEvent({ type: 'attack', seq: 1, payload }, state);
    },
    draw(now: number, visibleAt: (points: Array<{ x: number; y: number }>) => boolean) {
      animation.drawEffects(recording as any, now, visibleAt as any);
    },
    count() { drawn = recording.calls.length; return drawn; },
  };
}

// ---------------------------------------------------------------------------
// 代入视角的时间轴投影：标记、总步数、序号只按可见事件序列，隐藏事件不占槽位也不暴露数量。
// ---------------------------------------------------------------------------

function timelineNode(isFragment = false): any {
  return {
    isFragment,
    children: [] as any[],
    style: { props: {}, setProperty(key: string, value: unknown) { this.props[key] = value; } },
    appendChild(child: any) {
      // 与真实 DOM 一致：片段子元素按自身顺序展开到容器。
      if (child?.isFragment) { this.children.push(...child.children); child.children = []; }
      else this.children.push(child);
    },
    replaceChildren() { this.children = []; },
  };
}

/** 在沙箱里执行页面真实的可见序列 / 序号 / 标记构建函数，事件流由测试注入。 */
function loadTimelineHarness(file: string, events: any[]) {
  const source = read(file).replace(/\r\n/g, '\n');
  const helpers = slice(source, 'let timelineViewCache = null;', '// 事件前缀里的单位最后已知格');
  const markersStart = source.indexOf('function buildTimelineMarkers() {');
  expect(markersStart, `${file} 缺少 buildTimelineMarkers`).toBeGreaterThan(-1);
  const markers = source.slice(markersStart, source.indexOf('\nfunction ', markersStart));
  const markerEl = timelineNode();
  const documentMock = {
    createElement: () => ({ className: '', style: { setProperty() {} } }),
    createDocumentFragment: () => timelineNode(true),
  };
  const factory = new Function(
    'window', 'document',
    `let allEvents = [];
     let visionMode = 'all';
     let markerSource = null;
     let markerViewer = null;
     let markerCount = 0;
     const visionResolver = window.FogView.createVisionResolver();
     const EMPTY_VISION_MAP = new Map();
     const timelineMarkers = window.__markerEl;
     function visionViewer() { return visionMode === 'all' ? null : visionMode; }
     ${fnSource(source, 'eventVisibleInViewer')}
     const unitPositions = window.FogView.createUnitPositionTracker();
     ${helpers}
     ${markers}
     return {
       setEvents(next) { allEvents = [...next]; },
       setMode(mode) { visionMode = mode; },
       steps: visibleStepsForTimeline,
       displaySeq: eventDisplaySeq,
       slotOf: timelineSlotOf,
       build: buildTimelineMarkers,
     };`,
  );
  const context: any = { window: {}, document: documentMock };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('public/fog.js'), context);
  context.window.__markerEl = markerEl;
  const api = factory(context.window, documentMock);
  api.setEvents(events);
  return { api, markerEl };
}

describe('fog viewer timeline projects the visible event sequence', () => {
  it('counts only visible events and renumbers them contiguously', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadTimelineHarness(page, LOG_EVENTS);
      // 全图：真实下标，序号用事件自带的全局 seq。
      expect(h.api.steps(), page).toBeNull();
      expect(h.api.displaySeq(12), page).toBe(13);
      // 代入 A：隐藏事件不占槽位；序号 1..9 连续，不暴露全局 seq 的缺口。
      h.api.setMode('player_a');
      expect(h.api.steps(), page).toEqual([0, 1, 3, 4, 6, 9, 10, 11, 12]);
      expect(h.api.displaySeq(0), page).toBe(1);
      expect(h.api.displaySeq(12), page).toBe(9);
      expect(h.api.displaySeq(2), page).toBeNull();
      // 隐藏步落到它之前最近的可见步（时间轴不会出现空槽）。
      expect(h.api.slotOf(2), page).toBe(1);
      expect(h.api.slotOf(12), page).toBe(8);
    }
  });

  it('builds markers only for visible events and rebuilds when the view changes', () => {
    for (const page of SPECTATOR_PAGES) {
      const h = loadTimelineHarness(page, LOG_EVENTS);
      h.api.build();
      expect(h.markerEl.children.length, page).toBe(14);
      expect(h.markerEl.style.props['--steps'], page).toBe(13);
      expect(h.markerEl.children[2].className, page).toBe('marker marker-move');

      h.api.setMode('player_a');
      h.api.build();
      expect(h.markerEl.children.length, page).toBe(9);
      expect(h.markerEl.style.props['--steps'], page).toBe(8);
      // 槽位 2 对应真实下标 3（A 自己的移动），隐藏的 B 移动不再占位。
      expect(h.markerEl.children[2].className, page).toBe('marker marker-move');
      // 隐藏的失败事件与隐藏的阵亡不生成标记类型。
      expect(h.markerEl.children.some(m => m.className === 'marker marker-action_failed'), page).toBe(false);
      expect(h.markerEl.children.some(m => m.className === 'marker marker-deploy'), page).toBe(false);

      h.api.setMode('all');
      h.api.build();
      expect(h.markerEl.children.length, page).toBe(14);
      expect(h.markerEl.style.props['--steps'], page).toBe(13);
    }
  });

  it('wires updateControls / the scrubber / rebuildToStep through the visible sequence', () => {
    for (const page of SPECTATOR_PAGES) {
      const source = read(page).replace(/\r\n/g, '\n');
      const controls = fnSource(source, 'updateControls');
      expect(controls, page).toContain('const steps = visibleStepsForTimeline();');
      expect(controls, page).toContain('const total = steps ? steps.length : allEvents.length;');
      expect(controls, page).toContain('const slot = steps ? timelineSlotOf(currentStep) : Math.max(0, currentStep);');
      expect(controls, page).toContain('timeline.max = Math.max(0, total - 1);');
      expect(source, page).toContain('const step = steps ? steps[slot] ?? steps.at(-1) ?? -1 : slot;');
      // 拖到不可见的步：选中卡不能残留。
      const rebuild = fnSource(source, 'rebuildToStep');
      expect(rebuild, page).toContain('clearSelection();');
      expect(rebuild, page).not.toContain("cellInfoEl.textContent = ''");
    }
  });
});
