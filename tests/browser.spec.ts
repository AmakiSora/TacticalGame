import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

interface Room {
  gameId: string;
  hostToken: string;
  player: { id: string; token: string };
}

let createdIds: string[] = [];
let browserErrors: string[] = [];

async function createRoom(request: APIRequestContext, name: string): Promise<Room> {
  const response = await request.post('/api/games', {
    data: { mapId: 'default', playerName: name, participate: true, maxPlayers: 2 },
  });
  expect(response.ok()).toBe(true);
  const room: Room = await response.json();
  createdIds.push(room.gameId);
  return room;
}

async function createRoomInBrowser(page: Page): Promise<Room> {
  await page.goto('/play.html');
  await expect(page.locator('#lobby-map-name')).not.toHaveText('地图加载中…');
  await page.locator('#btn-change-map').click();
  await page.locator('.map-card[data-map-id="default"]').click();
  await page.locator('#btn-map-dialog-apply').click();
  await expect(page.locator('#map-select')).toHaveValue('default');
  await page.locator('#create-name').fill('E2E 房主');
  await page.locator('label.checkbox-field').filter({ has: page.locator('#host-participate') }).click();
  await expect(page.locator('#host-participate')).toBeChecked();
  const created = page.waitForResponse(response => response.url().endsWith('/api/games') && response.request().method() === 'POST');
  await page.locator('#btn-create').click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const room: Room = await response.json();
  createdIds.push(room.gameId);
  await expect(page.locator('#created-game-id')).toHaveText(room.gameId);
  return room;
}

async function joinRoom(request: APIRequestContext, room: Room) {
  const response = await request.post(`/api/games/${room.gameId}/join`, { data: { name: 'E2E 对手' } });
  expect(response.ok()).toBe(true);
  const joined = await response.json();
  const seats = await request.put(`/api/games/${room.gameId}/host/seats`, {
    headers: { 'x-host-token': room.hostToken },
    data: { order: [room.player.id, joined.player.id], firstSeat: 0 },
  });
  expect(seats.ok()).toBe(true);
  return joined;
}

/** 只加入、不编排座位：座位表停在 random 态（大厅不该标先手，点「设为先手」才落库）。 */
async function joinRoomUnarranged(request: APIRequestContext, room: Room) {
  const response = await request.post(`/api/games/${room.gameId}/join`, { data: { name: 'E2E 对手' } });
  expect(response.ok()).toBe(true);
  return (await response.json()) as { player: { id: string; token: string } };
}

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test.beforeEach(async ({ page }) => {
  createdIds = [];
  browserErrors = [];
  page.on('pageerror', error => browserErrors.push(error.message));
});

test.afterEach(async ({ page, request }) => {
  await page.goto('about:blank');
  for (const id of createdIds) {
    const response = await request.delete(`/api/games/${id}`, { headers: { 'x-control-token': 'isolated-browser-control' } });
    expect(response.ok()).toBe(true);
  }
  expect(browserErrors).toEqual([]);
});

test('creates a room, starts a game and receives turn changes through SSE', async ({ page, request, isMobile }) => {
  await page.addInitScript(() => {
    let terrainPaints = 0;
    const fill = CanvasRenderingContext2D.prototype.fill;
    CanvasRenderingContext2D.prototype.fill = function (...args: any[]) {
      if (!this.canvas.isConnected) terrainPaints++;
      return (fill as any).apply(this, args);
    };
    Object.defineProperty(window, '__terrainPaints', { get: () => terrainPaints });
    let sequence = 0;
    Object.defineProperty(window, '__lastSseSequence', { get: () => sequence });
    const NativeEventSource = window.EventSource;
    window.EventSource = class extends NativeEventSource {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        this.addEventListener('message', event => { sequence = Math.max(sequence, Number(event.lastEventId)); });
      }
    };
  });
  const room = await createRoomInBrowser(page);
  await joinRoom(request, room);
  await expect(page.locator('#btn-start-game')).toBeEnabled();
  await page.locator('#btn-start-game').click();
  await expect(page.locator('#board')).toBeVisible();
  const endTurn = page.locator(isMobile ? '#btn-end-turn-bar' : '#btn-end-turn');
  await expect(endTurn).toBeEnabled();
  const terrainBefore = await page.evaluate(() => (window as any).__terrainPaints);
  expect(terrainBefore).toBeGreaterThan(0);
  const response = page.waitForResponse(item => item.url().endsWith(`/api/games/${room.gameId}/end-turn`));
  await endTurn.click();
  expect((await response).ok()).toBe(true);
  const stateResponse = await request.get(`/api/games/${room.gameId}`, { headers: { 'x-player-token': room.player.token } });
  expect(stateResponse.ok()).toBe(true);
  const state = await stateResponse.json();
  expect(state.turn.currentPlayerId).toBe('player_b');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __lastSseSequence: number }).__lastSseSequence))
    .toBeGreaterThanOrEqual(state.events.at(-1).seq);
  expect(await page.evaluate(() => (window as any).__terrainPaints)).toBe(terrainBefore);
});

test('does not overlap slow lobby polls and refreshes when visibility returns', async ({ page }) => {
  await page.clock.install();
  const room = await createRoomInBrowser(page);
  let requests = 0;
  let release!: () => void;
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const firstFinished = new Promise<void>(resolve => { finish = resolve; });
  await page.route(`**/api/games/${room.gameId}/lobby`, async route => {
    requests += 1;
    if (requests === 1) await gate;
    await route.continue();
    finish();
  });
  try {
    await page.clock.runFor(1500);
    await expect.poll(() => requests).toBe(1);
    await page.clock.runFor(6000);
    expect(requests).toBe(1);
    await setHidden(page, true);
    const response = page.waitForResponse(item => item.url().endsWith(`/api/games/${room.gameId}/lobby`));
    release();
    await firstFinished;
    await (await response).finished();
    await page.clock.runFor(6000);
    expect(requests).toBe(1);
    await setHidden(page, false);
    await expect.poll(() => requests).toBe(2);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('auto-follow updates the selected room label and adjudication availability', async ({ page, request, isMobile }) => {
  await page.clock.install();
  const first = await createRoom(request, 'E2E 旧大厅');
  await page.goto('/spectator.html');
  await page.locator('#game-select').selectOption(first.gameId, { force: true });
  await expect(page.locator('#force-adjudicate')).toBeDisabled();
  await page.locator('#btn-settings').click();
  const follow = page.locator(isMobile ? '#follow-latest-drawer' : '#follow-latest');
  await page.locator('label.toggle-row').filter({ has: follow }).click();
  await expect(follow).toBeChecked();
  await page.locator(isMobile ? '#drawer-close' : '#btn-settings').click();
  const next = await createRoom(request, 'E2E 新对局');
  await joinRoom(request, next);
  const started = await request.post(`/api/games/${next.gameId}/start`, { headers: { 'x-host-token': next.hostToken } });
  expect(started.ok()).toBe(true);
  await page.clock.runFor(5000);
  await expect(page.locator('#game-select')).toHaveValue(next.gameId);
  await expect(page.locator(isMobile ? '#game-picker-label' : '#picker-current-body')).toContainText(next.gameId.slice(0, 8));
  await expect(page.locator('#force-adjudicate')).toBeEnabled();
  await expect(page.locator('#board')).toBeVisible();
});

test('starts with the seat chosen in the lobby even when the seat sync is slow', async ({ page, request }) => {
  const room = await createRoomInBrowser(page);
  const second = await joinRoomUnarranged(request, room);
  // 座位编排的 PUT 故意慢：客户端必须先等它落库再发「开始」，否则服务端会用旧座位表开局。
  await page.route(`**/api/games/${room.gameId}/host/seats`, async route => {
    await new Promise(resolve => setTimeout(resolve, 600));
    await route.continue();
  });
  const requests: string[] = [];
  page.on('request', item => {
    const url = item.url();
    if (url.endsWith(`/api/games/${room.gameId}/host/seats`)) requests.push('seats');
    if (url.endsWith(`/api/games/${room.gameId}/start`)) requests.push('start');
  });
  await expect(page.locator('.lobby-seat-row')).toHaveCount(2);
  await expect(page.locator('#btn-start-game')).toBeEnabled();
  await page.locator('[data-seat-first="1"]').click();
  await page.locator('#btn-start-game').click();
  await expect(page.locator('#board')).toBeVisible();
  expect(requests.slice(0, 2)).toEqual(['seats', 'start']);
  const stateResponse = await request.get(`/api/games/${room.gameId}`, { headers: { 'x-player-token': room.player.token } });
  expect(stateResponse.ok()).toBe(true);
  const state = await stateResponse.json();
  expect(state.turn.currentPlayerId).toBe(second.player.id);
});

test('resumes spectator SSE after history and reuses log rows while pinned', async ({ page, request, isMobile }) => {
  await page.addInitScript(() => {
    const urls: string[] = [];
    const sequences: number[] = [];
    Object.assign(window, { __sseProbe: { urls, sequences } });
    const Native = window.EventSource;
    window.EventSource = class extends Native {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        urls.push(String(url));
        this.addEventListener('message', event => sequences.push(JSON.parse(event.data).seq));
      }
    };
  });
  const room = await createRoom(request, 'E2E 增量日志');
  const joined = await joinRoom(request, room);
  expect((await request.post(`/api/games/${room.gameId}/start`, { headers: { 'x-host-token': room.hostToken } })).ok()).toBe(true);
  const initial = (await (await request.get(`/api/games/${room.gameId}/events`)).json()).events;
  const lastSeq = initial.at(-1).seq;
  await page.goto('/spectator.html');
  await page.locator('#game-select').selectOption(room.gameId, { force: true });
  const log = isMobile ? '#drawer-events' : '#events';
  await expect(page.locator(`${log} li`)).toHaveCount(initial.length);
  await expect.poll(() => page.evaluate(() => (window as any).__sseProbe.urls.at(-1)))
    .toBe(`/api/games/${room.gameId}/events?after=${lastSeq}`);
  await page.evaluate(log => {
    Object.assign(window, { __originalRow: document.querySelector(`${log} li[data-step="0"]`),
      __originalMarker: document.querySelector('#timeline-markers .marker') });
    const timeline = document.querySelector<HTMLInputElement>('#timeline')!;
    timeline.value = '0';
    timeline.dispatchEvent(new Event('input', { bubbles: true }));
  }, log);
  expect((await request.post(`/api/games/${room.gameId}/end-turn`, { headers: { 'x-player-token': room.player.token } })).ok()).toBe(true);
  const updated = (await (await request.get(`/api/games/${room.gameId}/events`)).json()).events;
  await expect(page.locator(`${log} li`)).toHaveCount(updated.length);
  await expect(page.locator('#timeline')).toHaveValue('0');
  await expect(page.locator(`${log} li.active`)).toHaveAttribute('data-step', '0');
  expect(await page.evaluate(log => ({
    sameRow: (window as any).__originalRow === document.querySelector(`${log} li[data-step="0"]`),
    sameMarker: (window as any).__originalMarker === document.querySelector('#timeline-markers .marker'),
    sequences: (window as any).__sseProbe.sequences,
  }), log)).toEqual({ sameRow: true, sameMarker: true, sequences: updated.filter((event: any) => event.seq > lastSeq).map((event: any) => event.seq) });
  if (isMobile) await page.locator('.bar-btn[data-drawer="events"]').click();
  await page.locator(`${log} li`).first().click();
  await expect(page.locator('#timeline')).toHaveValue(String(updated.length - 1));
  expect(await page.locator('#timeline-markers').evaluate(container => {
    const last = container.lastElementChild!;
    return Math.abs(parseFloat(getComputedStyle(last).left) - container.getBoundingClientRect().width) < 1;
  })).toBe(true);
  expect((await request.patch(`/api/games/${room.gameId}/player`, {
    headers: { 'x-player-token': joined.player.token }, data: { name: 'E2E 改名' },
  })).ok()).toBe(true);
  await expect(page.locator(`${log} li[data-type="turn_end"]`).first()).toContainText('E2E 改名');
  expect(await page.evaluate(log => (window as any).__originalRow === document.querySelector(`${log} li[data-step="0"]`), log)).toBe(true);
});

test('follows a lobby with no history through game start and resets the log on room change', async ({ page, request, isMobile }) => {
  const room = await createRoom(request, 'E2E 空历史');
  const other = await createRoom(request, 'E2E 另一局');
  await page.goto('/spectator.html');
  await page.locator('#game-select').selectOption(room.gameId, { force: true });
  const log = isMobile ? '#drawer-events' : '#events';
  await expect(page.locator(`${log} li`)).toHaveCount(0);
  await joinRoom(request, room);
  expect((await request.post(`/api/games/${room.gameId}/start`, { headers: { 'x-host-token': room.hostToken } })).ok()).toBe(true);
  await expect(page.locator(`${log} li[data-type="game_start"]`)).toHaveCount(1);
  await expect(page.locator('#timeline')).not.toHaveValue('0');
  // 切换到另一局（空大厅）：增量日志必须清空旧行，而不是残留上一局的行。
  await page.locator('#game-select').selectOption(other.gameId, { force: true });
  await expect(page.locator(`${log} li`)).toHaveCount(0);
  await expect(page.locator('#timeline-markers .marker')).toHaveCount(0);
});

test('invalidates cached terrain on demolition and restores it when seeking backwards', async ({ page, request, isMobile }) => {
  await page.addInitScript(() => {
    const fill = CanvasRenderingContext2D.prototype.fill;
    CanvasRenderingContext2D.prototype.fill = function (...args: any[]) {
      if (!this.canvas.isConnected) Object.assign(window, { __terrainCanvas: this.canvas });
      return (fill as any).apply(this, args);
    };
  });
  const room = await createRoom(request, 'E2E 地形缓存');
  await joinRoom(request, room);
  expect((await request.post(`/api/games/${room.gameId}/start`, { headers: { 'x-host-token': room.hostToken } })).ok()).toBe(true);
  const events = (await (await request.get(`/api/games/${room.gameId}/events`)).json()).events;
  const start = events.find((event: any) => event.type === 'game_start');
  start.seq = 1;
  const cell = start.payload.map.cells[0];
  cell.terrain = 'blocker';
  const replay = [start, ...Array.from({ length: 1000 }, (_, i) => ({
    seq: i + 2, type: 'wait', payload: { owner: 'player_a' }, timestamp: start.timestamp + i + 1,
  })), { seq: 1002, type: 'demolish', payload: { q: cell.q, r: cell.r, toTerrain: 'plain' }, timestamp: start.timestamp + 1001 }];
  await page.goto('/spectator.html');
  await page.locator('#import-file').setInputFiles({ name: 'terrain-replay.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(replay)) });
  const log = isMobile ? '#drawer-events' : '#events';
  await expect(page.locator(`${log} li`)).toHaveCount(1002);
  const terrain = () => page.evaluate(() => (window as any).__terrainCanvas.toDataURL());
  const demolished = await terrain();
  await page.locator('#btn-prev').click();
  await expect(page.locator('#timeline')).toHaveValue('1000');
  const restored = await terrain();
  expect(restored).not.toBe(demolished);
  await page.locator('#btn-next').click();
  await expect(page.locator('#timeline')).toHaveValue('1001');
  expect(await terrain()).toBe(demolished);
  await page.locator('#btn-prev').click();
  expect(await terrain()).toBe(restored);
});

test('shows per-player fog vision on the spectator board and follows replay steps', async ({ page, request }) => {
  const response = await request.post('/api/games', {
    data: { mapId: 'fog-harbor', playerName: 'E2E 雾主', participate: true, maxPlayers: 2 },
  });
  expect(response.ok()).toBe(true);
  const room: Room & { spectatorToken: string } = await response.json();
  createdIds.push(room.gameId);
  expect(room.spectatorToken).toBeTruthy();
  const joined = await request.post(`/api/games/${room.gameId}/join`, { data: { name: 'E2E 雾客' } });
  expect(joined.ok()).toBe(true);
  const guest = (await joined.json()) as { player: { id: string; token: string } };
  expect((await request.post(`/api/games/${room.gameId}/start`, { headers: { 'x-host-token': room.hostToken } })).ok()).toBe(true);

  // 走一步并结算，制造一条只列一个座位的增量 vision（未被列出的座位必须沿用）。
  // 玩家视角的 units 会隐藏迷雾中的敌军，占位与总部判断改用观战全量状态；
  // 同时结算要求目标格是 plain，撞上总部 / 未见的单位都会变成 action_failed、不会产生 move 事件。
  const before = await (await request.get(`/api/games/${room.gameId}`, { headers: { 'x-player-token': room.player.token } })).json();
  const truth = await (await request.get(`/api/games/${room.gameId}`, { headers: { 'x-spectator-token': room.spectatorToken } })).json();
  const cellKeys = new Set(truth.cells.map((cell: { q: number; r: number }) => `${cell.q},${cell.r}`));
  const terrainAt = new Map(truth.cells.map((cell: { q: number; r: number; terrain: string }) => [`${cell.q},${cell.r}`, cell.terrain]));
  const occupied = new Set([
    ...truth.units.map((unit: { q: number; r: number }) => `${unit.q},${unit.r}`),
    ...Object.values(truth.headquarters ?? {}).map((hq: any) => `${hq.q},${hq.r}`),
    ...(truth.controlPoints ?? []).map((point: { q: number; r: number }) => `${point.q},${point.r}`),
  ]);
  const unit = before.units[0];
  const target = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]]
    .map(([dq, dr]) => ({ q: unit.q + dq, r: unit.r + dr }))
    .find(cell => cellKeys.has(`${cell.q},${cell.r}`)
      && terrainAt.get(`${cell.q},${cell.r}`) === 'plain'
      && !occupied.has(`${cell.q},${cell.r}`));
  expect(target).toBeTruthy();
  expect((await request.post(`/api/games/${room.gameId}/move`, {
    headers: { 'x-player-token': room.player.token }, data: { unitId: unit.id, q: target!.q, r: target!.r },
  })).ok()).toBe(true);
  expect((await request.post(`/api/games/${room.gameId}/end-turn`, { headers: { 'x-player-token': room.player.token }, data: {} })).ok()).toBe(true);
  expect((await request.post(`/api/games/${room.gameId}/end-turn`, { headers: { 'x-player-token': guest.player.token }, data: {} })).ok()).toBe(true);

  const events = (await (await request.get(`/api/games/${room.gameId}/events`, {
    headers: { 'x-spectator-token': room.spectatorToken },
  })).json()).events;
  expect(events.some((event: any) => event.type === 'move')).toBe(true);
  const deltaIndex = events.findIndex((event: any, index: number) =>
    index > 0 && event.vision && typeof event.vision === 'object' && Object.keys(event.vision).length === 1);
  expect(deltaIndex).toBeGreaterThan(0);

  await page.goto(`/spectator.html?gameId=${room.gameId}&spectatorToken=${room.spectatorToken}`);
  const visionSwitch = page.locator('#vision-switch');
  await expect(visionSwitch).toBeVisible();
  await expect(visionSwitch.locator('[data-vision]')).toHaveCount(3);
  await expect(visionSwitch.locator('[data-vision="all"]')).toHaveAttribute('aria-pressed', 'true');

  // 代入某座位：按钮状态切换，棋盘遮罩 / 叠加随之变化。
  const boardImage = () => page.locator('#board').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  const fullBoard = await boardImage();
  await visionSwitch.locator('[data-vision="player_a"]').click();
  await expect(visionSwitch.locator('[data-vision="player_a"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(visionSwitch.locator('[data-vision="all"]')).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(boardImage).not.toBe(fullBoard);

  // 回放到「只有 A 变化」的增量事件：B 的按钮仍在（增量只覆盖变化的座位）。
  await page.locator('#timeline').evaluate((element: HTMLInputElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, String(deltaIndex));
  await expect(visionSwitch.locator('[data-vision]')).toHaveCount(3);
  await expect(visionSwitch.locator('[data-vision="player_b"]')).toBeVisible();
  // 回到 game_start：仍是两侧座位，代入状态保持。
  await page.locator('#timeline').evaluate((element: HTMLInputElement) => {
    element.value = '1';
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(visionSwitch.locator('[data-vision]')).toHaveCount(3);
  await expect(visionSwitch.locator('[data-vision="player_a"]')).toHaveAttribute('aria-pressed', 'true');

  // 终局公开：全图可见，视野卡片保留并明确提示，不再静默消失。
  // 强制结算走控制接口（x-control-token），房主令牌无效。
  expect((await request.post(`/api/games/${room.gameId}/force-adjudicate`, {
    headers: { 'x-control-token': 'isolated-browser-control' },
  })).ok()).toBe(true);
  await page.reload();
  await expect(page.locator('#board')).toBeVisible();
  await expect(visionSwitch).toBeVisible();
  await expect(visionSwitch).toContainText('迷雾已解除');
});

/**
 * 代入视角收口（审查项 2 / 3）：移动端点按 A 视野外 B 的单位不出现在选中卡 / 坐标提示里；
 * 时间轴拖到代入视角下看不见的那一步时，「当前事件」只给占位不给 payload；切回全图恢复。
 */
test('player view: tapping an unseen enemy reveals nothing and hidden steps show no payload', async ({ page, request }) => {
  const response = await request.post('/api/games', {
    data: { mapId: 'fog-harbor', playerName: 'E2E 视野房主', participate: true, maxPlayers: 2 },
  });
  expect(response.ok()).toBe(true);
  const room: Room & { spectatorToken: string } = await response.json();
  createdIds.push(room.gameId);
  const joined = await request.post(`/api/games/${room.gameId}/join`, { data: { name: 'E2E 视野客人' } });
  expect(joined.ok()).toBe(true);
  const guest = (await joined.json()) as { player: { id: string; token: string } };
  expect((await request.post(`/api/games/${room.gameId}/start`, { headers: { 'x-host-token': room.hostToken } })).ok()).toBe(true);

  // B 挪一步：开局 A 在左角、B 在右角，互不在视野内 → 这条 move 在代入 A 时必须被过滤。
  const truth = await (await request.get(`/api/games/${room.gameId}`, { headers: { 'x-spectator-token': room.spectatorToken } })).json();
  const cellKeys = new Set<string>(truth.cells.map((cell: { q: number; r: number }) => `${cell.q},${cell.r}`));
  const terrainAt = new Map<string, string>(truth.cells.map((cell: { q: number; r: number; terrain: string }) => [`${cell.q},${cell.r}`, cell.terrain]));
  const occupied = new Set<string>([
    ...truth.units.map((unit: { q: number; r: number }) => `${unit.q},${unit.r}`),
    ...Object.values(truth.headquarters ?? {}).map((hq: any) => `${hq.q},${hq.r}`),
    ...(truth.controlPoints ?? []).map((point: { q: number; r: number }) => `${point.q},${point.r}`),
  ]);
  const enemyUnit = truth.units.find((unit: { owner: string }) => unit.owner === guest.player.id);
  const visionOfA = new Set<string>(truth.fog.viewerVision[room.player.id]);
  const target = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]]
    .map(([dq, dr]) => ({ q: enemyUnit.q + dq, r: enemyUnit.r + dr }))
    .find(cell => cellKeys.has(`${cell.q},${cell.r}`)
      && terrainAt.get(`${cell.q},${cell.r}`) === 'plain'
      && !occupied.has(`${cell.q},${cell.r}`)
      && !visionOfA.has(`${cell.q},${cell.r}`));
  expect(target).toBeTruthy();
  expect((await request.post(`/api/games/${room.gameId}/move`, {
    headers: { 'x-player-token': guest.player.token }, data: { unitId: enemyUnit.id, q: target!.q, r: target!.r },
  })).ok()).toBe(true);
  expect((await request.post(`/api/games/${room.gameId}/end-turn`, { headers: { 'x-player-token': room.player.token }, data: {} })).ok()).toBe(true);
  expect((await request.post(`/api/games/${room.gameId}/end-turn`, { headers: { 'x-player-token': guest.player.token }, data: {} })).ok()).toBe(true);
  const events = (await (await request.get(`/api/games/${room.gameId}/events`, {
    headers: { 'x-spectator-token': room.spectatorToken },
  })).json()).events as Array<{ seq: number; type: string; payload: any }>;
  const hiddenMoveIndex = events.findIndex(event => event.type === 'move' && event.payload.owner === guest.player.id);
  expect(hiddenMoveIndex).toBeGreaterThan(0);
  const after = await (await request.get(`/api/games/${room.gameId}`, { headers: { 'x-spectator-token': room.spectatorToken } })).json();
  const movedUnit = after.units.find((unit: { id: string }) => unit.id === enemyUnit.id);

  await page.goto(`/spectator.html?gameId=${room.gameId}&spectatorToken=${room.spectatorToken}`);
  const visionSwitch = page.locator('#vision-switch');
  await expect(visionSwitch).toBeVisible();
  await visionSwitch.locator('[data-vision="player_a"]').click();
  await expect(visionSwitch.locator('[data-vision="player_a"]')).toHaveAttribute('aria-pressed', 'true');

  // 3) 时间轴拖到 B 的那条 move：代入 A 下「当前事件」只给占位，不给 payload；切回全图恢复。
  const seek = async (index: number) => {
    await page.locator('#timeline').evaluate((element: HTMLInputElement, value: string) => {
      element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }, String(index));
  };
  // 代入视角的时间轴只按可见事件序列分槽：隐藏步没有槽位（拖到该值只会落到它之前的可见步），
  // 因此「当前事件」不可能停到隐藏步，也不会出现「该步不可见」这种暴露存在性的占位。
  await seek(hiddenMoveIndex);
  await expect(page.locator('#detail-content')).not.toContainText('该步在代入视野下不可见');
  await expect(page.locator('#detail-content').locator('details')).toHaveCount(0);
  await expect(page.locator('#detail-content')).not.toContainText('unitId');
  await expect(page.locator('#events li[data-step="' + hiddenMoveIndex + '"]')).toHaveCount(0);
  const activeHidden = await page.locator('#events li.active').getAttribute('data-step');
  expect(activeHidden).not.toBe(String(hiddenMoveIndex));
  // 时间轴步数与标记数都等于可见事件数，不泄露隐藏事件的数量。
  const visibleCount = await page.locator('#events li').count();
  await expect(page.locator('#timeline-markers .marker')).toHaveCount(visibleCount);
  await expect(page.locator('#step-info')).toContainText(`/ ${visibleCount}`);
  // 可见的步（开局事件）也不显示原始数据，只给提示：桌面在「当前事件」卡片，移动端在事件抽屉（顶部条只放紧凑摘要）。
  await seek(1);
  const mobileProject = test.info().project.name.includes('mobile');
  if (mobileProject) await page.locator('.bar-btn[data-drawer="events"]').click();
  const detailPane = mobileProject ? '#drawer-event-detail' : '#detail-content';
  await expect(page.locator(detailPane)).toContainText('代入视角下不显示原始数据');
  await expect(page.locator(detailPane)).not.toContainText('unitId');
  if (mobileProject) await page.locator('#drawer-close').click();
  await visionSwitch.locator('[data-vision="all"]').click();
  await seek(hiddenMoveIndex);
  if (mobileProject) {
    await page.locator('.bar-btn[data-drawer="events"]').click();
    await expect(page.locator(detailPane)).toContainText('unitId');
    await page.locator('#drawer-close').click();
  } else {
    await expect(page.locator(detailPane).locator('details')).toHaveCount(1);
    await expect(page.locator(detailPane)).toContainText('unitId');
  }
  await expect(page.locator('#events li[data-step="' + hiddenMoveIndex + '"]')).toHaveCount(1);

  // 在全图的隐藏步切回 A：夹取重建后标记数也必须按可见序列重建，不能留下全图标记。
  await visionSwitch.locator('[data-vision="player_a"]').click();
  const clampedVisible = await page.locator('#events li').count();
  await expect(page.locator('#timeline-markers .marker')).toHaveCount(clampedVisible);
  await expect(page.locator('#step-info')).toContainText(`/ ${clampedVisible}`);

  // 2) 移动端点按（仅 mobile 项目）：代入 A 后点 B 单位所在格，选中卡 / 坐标提示不得出现它的类型 / HP。
  if (test.info().project.name.includes('mobile')) {
    await page.goto(`/spectator-m.html?gameId=${room.gameId}&spectatorToken=${room.spectatorToken}`);
    await expect(page.locator('#vision-switch')).toBeVisible();
    await page.locator('#vision-switch [data-vision="player_a"]').click();
    await expect(page.locator('#vision-switch [data-vision="player_a"]')).toHaveAttribute('aria-pressed', 'true');
    // 屏幕坐标：按页面同口径复算布局（HEX_SIZE 28 / PAD 42，minX/minY 取地图格六角顶点极值），
    // 再叠加 #board-world 的 transform（translate + scale）与 #board-viewport 的位置。
    const screen = await page.evaluate(({ q, r, cells }) => {
      const HEX = 28, SQ = Math.sqrt(3), PAD = 42;
      const raw = (cq: number, cr: number) => ({ x: HEX * SQ * (cq + cr / 2), y: HEX * 1.5 * cr });
      const corners = (cq: number, cr: number) => {
        const c = raw(cq, cr);
        return [0, 1, 2, 3, 4, 5].map(i => {
          const angle = Math.PI / 180 * (60 * i - 30);
          return { x: c.x + HEX * Math.cos(angle), y: c.y + HEX * Math.sin(angle) };
        });
      };
      const pts = (cells as Array<{ q: number; r: number }>).flatMap(cell => corners(cell.q, cell.r));
      const minX = Math.min(...pts.map(p => p.x));
      const minY = Math.min(...pts.map(p => p.y));
      const center = raw(q, r);
      const matrix = new DOMMatrix(getComputedStyle(document.querySelector('#board-world')!).transform);
      const viewport = document.querySelector('#board-viewport')!.getBoundingClientRect();
      return {
        x: viewport.left + matrix.e + (center.x - minX + PAD) * matrix.a,
        y: viewport.top + matrix.f + (center.y - minY + PAD) * matrix.a,
      };
    }, { q: movedUnit.q, r: movedUnit.r, cells: truth.cells });
    await page.mouse.click(screen.x, screen.y);
    await expect(page.locator('#cell-info')).not.toContainText('侦察兵');
    await expect(page.locator('#cell-info')).not.toContainText(`/${movedUnit.maxHp}`);
    // 两个容器各自断言：多元素定位器在 strict mode 下必报错，而且任一元素含文本都会让整体判定失败。
    await expect(page.locator('#selection-detail')).not.toContainText('侦察兵');
    await expect(page.locator('#drawer-selection')).not.toContainText('侦察兵');
    // 全图：同一格点按能看到敌军。
    await page.locator('#vision-switch [data-vision="all"]').click();
    await page.mouse.click(screen.x, screen.y);
    await expect(page.locator('#cell-info')).toContainText(`/${movedUnit.maxHp}`);
  }
});

test('keeps an idle board asleep and wakes it after a game event', async ({ page, request }) => {
  await page.addInitScript(() => {
    const original = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const pending = new Set<number>();
    let completed = 0;
    Object.defineProperty(window, '__animationProbe', { value: { pending, get completed() { return completed; } } });
    window.requestAnimationFrame = callback => {
      const id = original(time => {
        pending.delete(id);
        completed += 1;
        callback(time);
      });
      pending.add(id);
      return id;
    };
    window.cancelAnimationFrame = id => {
      pending.delete(id);
      cancel(id);
    };
  });
  const room = await createRoom(request, 'E2E 动画');
  await joinRoom(request, room);
  expect((await request.post(`/api/games/${room.gameId}/start`, { headers: { 'x-host-token': room.hostToken } })).ok()).toBe(true);
  await page.goto('/spectator.html');
  await page.locator('#game-select').selectOption(room.gameId, { force: true });
  await expect(page.locator('#board')).toBeVisible();
  const frameState = () => page.evaluate(() => {
    const probe = (window as unknown as { __animationProbe: { pending: Set<number>; completed: number } }).__animationProbe;
    return { pending: probe.pending.size, completed: probe.completed };
  });
  await expect.poll(async () => (await frameState()).pending).toBe(0);
  const before = (await frameState()).completed;
  expect((await request.post(`/api/games/${room.gameId}/end-turn`, { headers: { 'x-player-token': room.player.token } })).ok()).toBe(true);
  await expect.poll(async () => (await frameState()).completed).toBeGreaterThan(before);
  await expect.poll(async () => (await frameState()).pending).toBe(0);
});
