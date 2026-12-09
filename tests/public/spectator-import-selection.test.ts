import { readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const FILES = ['app.js', 'spectator-m.js'] as const;
const read = (file: string) => readFileSync(new URL(`../../public/${file}`, import.meta.url), 'utf8');

// 这些用例只执行顶层函数本身；UI 与回放渲染依赖用桩替换，避免把整页脚本塞进 VM。
function fn(source: string, name: string) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(source);
  if (!match) throw new Error(`Missing ${name}`);
  return source.slice(match.index, source.indexOf('\n}', match.index) + 2);
}

function loadReplayHarness(file: string) {
  const source = read(file);
  const sync = vi.fn();
  const gameSelect = { value: 'live-room' };
  const context = createContext({
    gameSelect,
    pausePlayback: vi.fn(),
    buildTimelineMarkers: vi.fn(),
    rebuildToStep: vi.fn(),
    createEmptyState: () => ({}),
    boardAnimation: { reset: vi.fn(), syncState: vi.fn() },
    drawBoard: vi.fn(),
    renderSidebar: vi.fn(),
    renderDetail: vi.fn(),
    updateControls: vi.fn(),
    defaultPlayerNames: () => ({}),
    scoringEraFromVersion: () => 'current',
    scoringEraFromScores: () => 'current',
    syncPickerCurrent: sync,
    syncGamePickerLabel: sync,
    clearFogLock: vi.fn(),
    stopFogUnlockPoll: vi.fn(),
  });
  const run = (code: string) => new Script(code).runInContext(context);
  run(`
    let gameLoadVersion = 0;
    let activeRecordId = null;
    let importedReplayMeta = null;
    let allEvents = [];
    let pinnedReplayStep = true;
    let liveSse = null;
    let liveFogGame = false;
    let currentStep = -1;
    let state = {};
    let playerNames = {};
    // 迷雾观战视野状态（loadImportedReplay 只做赋值）
    let stateVision = null;
    let visionMode = 'all';
    ${fn(source, 'loadImportedReplay')}
  `);
  return { run, gameSelect, sync };
}

function renameHarness(file: string, importedReplay = true) {
  const source = read(file);
  const prompt = vi.fn(async () => '新名字');
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  const statusEl = { textContent: '' };
  const gameSelect = { value: 'live-room' };
  const context = createContext({
    window: { EMBEDDED_EVENTS: false, UIDialog: { prompt } },
    gameSelect,
    statusEl,
    importedReplayMeta: importedReplay ? { gameId: 'imported-room' } : null,
    playerName: () => '旧名字',
    localStorage: { getItem: () => 'control-token' },
    fetch: fetchMock,
  });
  const run = (code: string) => new Script(code).runInContext(context);
  run(`let playerNames = {}; ${fn(source, 'renamePlayer')}`);
  return { run, prompt, fetchMock, statusEl };
}

for (const file of FILES) {
  describe(`${file} imported replay selection`, () => {
    it('clears a previously selected live game before showing the replay', () => {
      const h = loadReplayHarness(file);
      h.run(`loadImportedReplay(${JSON.stringify({
        gameId: 'imported-room',
        mapId: 'mistpine',
        playerNames: null,
        finalResult: null,
        hasSchemaVersion: true,
        schemaVersion: '3.9.11',
        events: [],
      })})`);

      expect(h.gameSelect.value).toBe('');
      expect(h.run('activeRecordId')).toBeNull();
      expect(h.run('importedReplayMeta.gameId')).toBe('imported-room');
      expect(h.sync).toHaveBeenCalledTimes(1);
    });

    it('does not PATCH an imported player name to a live game', async () => {
      const h = renameHarness(file);
      await h.run("renamePlayer('player_a')");

      expect(h.prompt).not.toHaveBeenCalled();
      expect(h.fetchMock).not.toHaveBeenCalled();
      expect(h.statusEl.textContent).toContain('回放');
    });

    it('keeps renaming available for a real live game', async () => {
      const h = renameHarness(file, false);
      await h.run("renamePlayer('player_a')");

      expect(h.prompt).toHaveBeenCalledTimes(1);
      expect(h.fetchMock).toHaveBeenCalledWith('/api/games/live-room/rename', expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ playerId: 'player_a', name: '新名字' }),
      }));
    });
  });
}

/**
 * 观战页「对局」卡片里的开局时间（仅桌面 app.js；手机是原生 select，不显示）。
 * 直接执行页面里的真实函数：gameCreatedLabel / gameRowHtml / pickerCurrentHtml。
 */
function loadGameCardHarness() {
  const source = read('app.js');
  const context = createContext({
    MODE_LABELS: { standard: '顺序', fog: '迷雾+同时' },
    RECORD_MODE_LABELS: { standard: '顺序', fog: '迷雾+同时' },
    phaseLabel: (phase: string) => ({ active: '进行中', lobby: '等待中', game_over: '已结束' } as Record<string, string>)[phase] || phase,
    esc: (value: unknown) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    playerName: (owner: string) => owner,
    recordDateText: () => '',
  });
  const run = (code: string): any => new Script(code).runInContext(context);
  run(`
    let gamesList = [];
    const gameSelect = { value: '' };
    let activeRecordId = null;
    let recordsList = [];
    ${fn(source, 'gameCreatedLabel')}
    ${fn(source, 'gameRowHtml')}
    ${fn(source, 'pickerCurrentHtml')}
  `);
  return { run };
}

describe('spectator game card created time', () => {
  // 本地时区构造，避免用例受运行机器时区影响。
  const at = (year: number, month: number, day: number, hour: number, minute: number) =>
    new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
  const activeGame = (createdAt?: number | null) => ({
    id: 'game-aaaa1111',
    phase: 'active',
    mode: 'fog',
    mapId: 'fog-harbor',
    mapName: '雾港',
    playerCount: 2,
    maxPlayers: 2,
    turnNumber: 8,
    players: [],
    ...(createdAt === undefined ? {} : { createdAt }),
  });

  it('formats createdAt as YY/MM/DD HH:mm in local time', () => {
    const h = loadGameCardHarness();

    expect(h.run(`gameCreatedLabel(${at(2026, 12, 7, 12, 24)})`)).toBe('26/12/07 12:24');
    expect(h.run(`gameCreatedLabel(${at(2026, 1, 5, 9, 4)})`)).toBe('26/01/05 09:04');
    // 跨年 / 午夜补零。
    expect(h.run(`gameCreatedLabel(${at(2027, 2, 9, 0, 0)})`)).toBe('27/02/09 00:00');
  });

  it('omits the segment for a missing or invalid createdAt', () => {
    const h = loadGameCardHarness();

    for (const value of ['null', 'undefined', '""', 'NaN', '"not-a-date"', '0', '-1', '"  "']) {
      expect(h.run(`gameCreatedLabel(${value})`), value).toBe('');
    }
  });

  it('appends the created time to the collapsed card', () => {
    const h = loadGameCardHarness();
    h.run(`gamesList = [${JSON.stringify(activeGame(at(2026, 12, 7, 12, 24)))}]`);
    h.run("gameSelect.value = 'game-aaaa1111'");

    const html = h.run('pickerCurrentHtml()');
    expect(html).toContain('迷雾+同时 · 雾港 · 2/2 人 · 26/12/07 12:24');
    expect(html).not.toContain('Invalid');
  });

  it('appends the created time to the expanded list and drops it when createdAt is absent', () => {
    const h = loadGameCardHarness();
    const withTime = h.run(`gameRowHtml(${JSON.stringify(activeGame(at(2026, 12, 7, 12, 24)))})`);
    expect(withTime).toContain('迷雾+同时 · 雾港 · 2/2 人 · 回合 8 · 26/12/07 12:24');
    expect(withTime).not.toContain('Invalid');

    const withoutTime = h.run(`gameRowHtml(${JSON.stringify(activeGame())})`);
    expect(withoutTime).toContain('迷雾+同时 · 雾港 · 2/2 人 · 回合 8');
    expect(withoutTime).not.toContain('Invalid');
    expect(withoutTime).not.toMatch(/ · <\/span>| · · /);
  });

  it('keeps the imported replay card on its own date text', () => {
    const h = loadGameCardHarness();
    h.run("recordsList = [{ id: 'rec-1', mode: 'fog', gameId: 'g', seq: 7, mapId: 'fog-harbor', date: '20261207' }]");
    h.run("activeRecordId = 'rec-1'");
    h.run("gameSelect.value = ''");

    const html = h.run('pickerCurrentHtml()');
    expect(html).toContain('#7');
    expect(html).not.toContain('Invalid');
    // 回放卡片不因本次改动多出 created 段（仍只走 record 自己的日期）。
    expect(html).not.toContain('26/12/07 12:24');
  });
});
