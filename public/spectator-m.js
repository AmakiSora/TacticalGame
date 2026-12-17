// 共享依赖经 ESM import 保证执行顺序（替代原 classic script 标签的文档顺序）。
import './version.js';
import './ui-dialog.js';
import { applyCanvasDprTransform, clientPointToLogical, resizeCanvasForDpr, watchCanvasPixelRatio } from './canvas-dpr.js';
import { stripSpectatorTokenFromUrl } from './url-token.js';
import './error-text.js';
import './board-animation.js';
import './board-inspect.js';
import './fog.js';
import './rules-sheet.js';

const HEX_SIZE = 28;
const PAD = 42;
const SQRT3 = Math.sqrt(3);

const TERRAIN = {
  plain: '#111923',
  water: '#183a55',
  blocker: '#393f46',
};
const PLAYER_IDS = [
  'player_a', 'player_b', 'player_c', 'player_d',
  'player_e', 'player_f', 'player_g', 'player_h',
];
const OWNER_COLORS = {
  player_a: '#66ccff',
  player_b: '#ff9966',
  player_c: '#9fdf6f',
  player_d: '#d98cff',
  player_e: '#ffd166',
  player_f: '#72e0d1',
  player_g: '#f27a9a',
  player_h: '#a7b7ff',
};
const UNIT_NAMES = { infantry: '步兵', scout: '侦察兵', heavy: '重装', ranger: '远程兵', support: '支援兵' };
const UNIT_LABELS = { infantry: 'INF', scout: 'SCT', heavy: 'HVY', ranger: 'RNG', support: 'SUP', headquarters: 'HQ' };
const CONTROL_POINT_LABELS = { supply: 'SUP', forward_base: 'FWD', repair: 'REP' };
const CONTROL_POINT_NAMES = { supply: '补给站', forward_base: '前线基地', repair: '维修站' };
const UNIT_SHORT_NAMES = { infantry: '步', scout: '侦', heavy: '重', ranger: '远', support: '支', headquarters: '部' };
const CONTROL_POINT_SHORT_NAMES = { supply: '给', forward_base: '前', repair: '修' };
function entityShortName(type) {
  return UNIT_SHORT_NAMES[type] || CONTROL_POINT_SHORT_NAMES[type] || '?';
}
// 进 class="..." 的类型片段：白名单清洗，回放里的 type 带 HTML 也进不了 class。
function typeClass(type) {
  return String(type ?? '').replace(/[^A-Za-z0-9_-]/g, '');
}
function entityTokenClass(type) {
  return typeClass(type);
}
function entityTokenMarkup(type, ownerClass, title) {
  const cls = entityTokenClass(type);
  const label = entityShortName(type);
  return `<div class="visual-token ${ownerClass}">
    <span class="token-icon ${cls}" title="${esc(title)}"></span>
    <span class="token-label">${esc(label)}</span>
  </div>`;
}
const APP_VERSION = window.APP_VERSION;
const REPLAY_EXPORT_FORMAT = 'hex-v2-replay';
const REPLAY_SCHEMA_VERSION = APP_VERSION;
// 裁决分口径随版本变过两次：3.2.4 加入「功绩 × 有效行动」，3.6.0 换成「击杀价值 + 据点流量」。
// 回放按文件自带的 schemaVersion 选回当年口径，否则面板复算出的分数与文件里存档的结算分对不上。
const MERIT_ADJUDICATION_SCHEMA_VERSION = '3.2.4';
const LEGACY_ADJUDICATION_SCHEMA_VERSION = '3.6.0';
// 同时回合 / 大逃杀的攻击功绩桶从该版本起由每 20HP 一档改为每 10HP 一档。
const SIMULTANEOUS_MERIT_SCHEMA_VERSION = '3.3.4';

let gameConfig = null;
let playerNames = defaultPlayerNames();
let allEvents = [];
let currentStep = -1;
let playing = false;
let playTimer = null;
let liveSse = null;
let pinnedReplayStep = false;
let importedReplayMeta = null;
let state = null;
let hoverCell = null;
let layout = { minX: 0, minY: 0, width: 840, height: 840 };
let canvasRatio = 1;
let gamesList = [];
// 观战令牌按对局隔离：A 局的令牌绝不能带给 B 局（进行中的迷雾局会因此 401）。
// 用 localStorage['tacticalGame.spectator.<gameId>'] 存取；链接 ?spectatorToken= 只写入
// 同一链接 ?gameId= 对应的键，不再使用没有归属信息的全局键。
const SPECTATOR_TOKEN_PREFIX = 'tacticalGame.spectator.';
function spectatorTokenKey(id) {
  return `${SPECTATOR_TOKEN_PREFIX}${id}`;
}
function readSpectatorTokenFor(id) {
  if (!id) return '';
  try {
    return localStorage.getItem(spectatorTokenKey(id)) || '';
  } catch {
    return '';
  }
}
function writeSpectatorTokenFor(id, token) {
  if (!id) return false;
  try {
    if (token) localStorage.setItem(spectatorTokenKey(id), token);
    else localStorage.removeItem(spectatorTokenKey(id));
    return true;
  } catch {
    return false;
  }
}
/** 链接参数只写进同一链接对应对局的键；没有 gameId 时无从判断归属，直接忽略。 */
function ingestUrlSpectatorToken() {
  try {
    const params = new URLSearchParams(window.location.search);
    const gameId = params.get('gameId') || params.get('game');
    const fromUrl = stripSpectatorTokenFromUrl();
    if (fromUrl && gameId) writeSpectatorTokenFor(gameId, fromUrl);
    // 旧版本的全局键没有记录所属对局，无法校验归属：读取即清除，避免把 A 局令牌带到 B 局。
    localStorage.removeItem('autoSpectatorToken');
  } catch {
    // 浏览器禁用本地存储时不保留令牌；URL 已在读取后清理。
  }
}
ingestUrlSpectatorToken();
let liveFogGame = false;
// 当前迷雾局已终局（对匿名观者公开）：本地残留的观战令牌不再发给 /events 与 SSE。
let fogPublicTerminal = false;
// 迷雾锁定页：只拿到公开字段，不能本地补算裁决分（公开响应里 adjudication 是 hidden）。
let fogLockedView = false;

// mobile board transform (forked from app.js for phone shell)
let boardScale = 1;
let boardPanX = 0;
let boardPanY = 0;
const BOARD_SCALE_MIN = 0.4;
const BOARD_SCALE_MAX = 3;
const TAP_MOVE_THRESHOLD = 8;
const boardWorld = document.getElementById('board-world');
const boardViewport = document.getElementById('board-viewport');

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const terrainLayer = window.BoardAnimation.createTerrainLayer();
const boardAnimation = window.BoardAnimation.create({
  hexToPixel,
  ownerColor,
  unitSpec: type => gameConfig?.units?.[type],
  render: drawBoard,
});
watchCanvasPixelRatio(() => {
  if (state?.cells?.length) computeLayout(state.cells);
  fitBoardToViewport();
  drawBoard();
});
// 迷雾观战多玩家视野（与桌面 app.js 同构）：数据全部来自服务端（状态 fog.viewerVision / 事件 ev.vision），只消费不重算。
const VISION_MODE_ALL = 'all';
const visionResolver = window.FogView.createVisionResolver();
let visionMode = VISION_MODE_ALL;
let stateVision = null;
const gameSelect = document.getElementById('game-select');
const gamePicker = document.querySelector('.game-picker');
const gamePickerButton = document.getElementById('game-picker-button');
const gamePickerLabel = document.getElementById('game-picker-label');
const gamePickerMenu = document.getElementById('game-picker-menu');
const refreshBtn = document.getElementById('refresh-list');
const forceAdjudicateBtn = document.getElementById('force-adjudicate');
const deleteGameBtn = document.getElementById('delete-game');
const statusEl = document.getElementById('status');
const resourcesEl = document.getElementById('resources');
const scorePanelEl = document.getElementById('score-panel');
const turnInfoEl = document.getElementById('turn-info');
const eventsEl = document.getElementById('events');
const detailEl = document.getElementById('detail-content');
const cellInfoEl = document.getElementById('cell-info');
const selDetailEl = document.getElementById('selection-detail');
const btnStart = document.getElementById('btn-start');
const btnPrevTurn = document.getElementById('btn-prev-turn');
const btnPrev = document.getElementById('btn-prev');
const btnPlay = document.getElementById('btn-play');
const btnNext = document.getElementById('btn-next');
const btnNextTurn = document.getElementById('btn-next-turn');
const btnEnd = document.getElementById('btn-end');
const speedSelect = document.getElementById('speed-select');
const stepInfo = document.getElementById('step-info');
const timeline = document.getElementById('timeline');
const timelineMarkers = document.getElementById('timeline-markers');
const autoRefreshCb = document.getElementById('auto-refresh');
const followLatestCb = document.getElementById('follow-latest');
const refreshIntervalInput = document.getElementById('refresh-interval');
const btnSettings = document.getElementById('btn-settings');
const settingsPopover = document.getElementById('settings-popover');
const btnExportJson = document.getElementById('btn-export-json');
const btnImport = document.getElementById('btn-import');
const importFile = document.getElementById('import-file');
const settingsControlToken = document.getElementById('settings-control-token');
const btnSaveControlToken = document.getElementById('btn-save-control-token');
const settingsSpectatorToken = document.getElementById('settings-spectator-token');
const btnSaveSpectatorToken = document.getElementById('btn-save-spectator-token');


function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 数值清洗：回放 / 接口里的数值字段可能是任意字符串，进入运算或 innerHTML 前统一收成有限数。 */
function finiteNumber(value, fallback = 0) {
  // 对象 / Symbol 的 Number() 可能直接抛异常（valueOf / toString 不可调用），数值清洗必须先兜住。
  try {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function playerLabel(owner) {
  const index = PLAYER_IDS.indexOf(owner);
  return index >= 0 ? String.fromCharCode(65 + index) : String(owner || '?').replace(/^player_/, '').toUpperCase();
}

function defaultPlayerNames() {
  return Object.fromEntries(PLAYER_IDS.map(owner => [owner, `玩家 ${playerLabel(owner)}`]));
}

function playerName(owner) {
  return playerNames[owner] || `玩家 ${playerLabel(owner)}`;
}

function maxTurnsLabel() {
  const maxTurns = gameConfig?.balance?.maxTurns;
  if (maxTurns === null) return '∞ 无上限';
  return Number.isFinite(maxTurns) && maxTurns > 0 ? `${maxTurns}回合` : '回合上限';
}
function currentTurnNumber() {
  return state?.turn?.roundNumber || state?.turn?.turnNumber || 0;
}
function turnProgressLabel() {
  const current = currentTurnNumber();
  const maxTurns = gameConfig?.balance?.maxTurns;
  if (maxTurns === null) return `${current}/∞`;
  return Number.isFinite(maxTurns) && maxTurns > 0 ? `${current}/${maxTurns}` : String(current);
}

// 无 DOM 的测试沙箱里没有 window.FogView：字面量兜底必须与 fog.js 保持同一口径。
function isSimultaneousMode(mode) {
  if (typeof window !== 'undefined' && window.FogView) return window.FogView.isSimultaneousMode(mode);
  return mode === 'simultaneous' || mode === 'royale' || mode === 'fog';
}
function isAnnihilationMode(mode) {
  if (typeof window !== 'undefined' && window.FogView) return window.FogView.isAnnihilationMode(mode);
  return mode === 'annihilation' || mode === 'royale';
}
// 下面两个入口函数会被测试单独切出执行，字面量必须自足且与 fog.js 同口径。
function isSimultaneousReplay() {
  const mode = gameConfig?.mode;
  return mode === 'simultaneous' || mode === 'royale' || mode === 'fog';
}
function isAnnihilationRules() {
  const mode = gameConfig?.mode;
  return mode === 'annihilation' || mode === 'royale';
}

function replayActionUsageText() {
  const maxActions = gameConfig?.balance?.actionsPerTurn ?? 0;
  if (!maxActions) return '';
  if (!isSimultaneousReplay()) return `${state?.turn?.actionsUsed ?? 0}/${maxActions}`;
  const entries = Object.entries(state?.turn?.actionsUsedByPlayer || {});
  return entries.length
    ? entries.map(([owner, used]) => `${playerLabel(owner)} ${used}/${maxActions}`).join(' · ')
    : '各玩家独立计数';
}

function playerNameControl(owner) {
  // owner 来自 state / 回放（units[].owner 任意字符串），进属性同样要转义：
  return `<button class="player-name ${ownerClass(owner)}" data-rename-player="${esc(owner)}" title="更改玩家名字">${esc(playerName(owner))}</button>`;
}

// 玩家 id → CSS 类名片段。白名单清洗：只保留 [A-Za-z0-9-]，其余全部去掉——
// 所有 innerHTML 拼接（资源卡 / 回合卡 / 视野按钮 / 提交标签…）都从这里取类名，一次覆盖全部调用点，
// 回放 / 事件里的 owner 字段即便带 HTML 也不可能进 class="..."。非座位 id（neutral 等）原样透传清洗。
function ownerClass(owner) {
  if (!owner) return 'neutral';
  const cleaned = String(owner).replace(/_/g, '-').replace(/[^A-Za-z0-9-]/g, '');
  return cleaned || 'neutral';
}

function ownerColor(owner) {
  return OWNER_COLORS[owner] || '#9aa7b3';
}

function joinedPlayerIds() {
  if (!state) return [];
  const seen = new Set(Object.keys(state.players || {}));
  for (const owner of Object.keys(state.resources || {})) seen.add(owner);
  for (const hq of state.headquarters?.values?.() || []) seen.add(hq.owner);
  for (const unit of state.units?.values?.() || []) seen.add(unit.owner);
  return PLAYER_IDS.filter(owner => seen.has(owner));
}

function key(pos) { return `${pos.q},${pos.r}`; }
function hexDistance(a, b) {
  return Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs((-a.q - a.r) - (-b.q - b.r)));
}
function hexToRaw(q, r) {
  return { x: HEX_SIZE * SQRT3 * (q + r / 2), y: HEX_SIZE * 1.5 * r };
}
function hexToPixel(q, r) {
  const raw = hexToRaw(q, r);
  return { x: raw.x - layout.minX + PAD, y: raw.y - layout.minY + PAD };
}
function cubeRound(q, r) {
  let x = q, z = r, y = -x - z;
  let rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
  const xDiff = Math.abs(rx - x), yDiff = Math.abs(ry - y), zDiff = Math.abs(rz - z);
  if (xDiff > yDiff && xDiff > zDiff) rx = -ry - rz;
  else if (yDiff > zDiff) ry = -rx - rz;
  else rz = -rx - ry;
  return { q: rx, r: rz };
}
function pixelToHex(px, py) {
  const x = px + layout.minX - PAD;
  const y = py + layout.minY - PAD;
  return cubeRound((SQRT3 / 3 * x - 1 / 3 * y) / HEX_SIZE, (2 / 3 * y) / HEX_SIZE);
}
function setBoardTransform() {
  if (!boardWorld) return;
  boardWorld.style.transform = `translate(${boardPanX}px, ${boardPanY}px) scale(${boardScale})`;
}
function clampBoardScale(s) {
  return Math.min(BOARD_SCALE_MAX, Math.max(BOARD_SCALE_MIN, s));
}
function fitBoardToViewport() {
  if (!boardViewport || !layout.width) return;
  const vw = boardViewport.clientWidth;
  const vh = boardViewport.clientHeight;
  // absolute children can leave stage at 0x0 until layout stretch applies
  if (vw < 2 || vh < 2) {
    requestAnimationFrame(fitBoardToViewport);
    return;
  }
  const sx = vw / layout.width;
  const sy = vh / layout.height;
  boardScale = clampBoardScale(Math.min(sx, sy) * 0.96);
  boardPanX = (vw - layout.width * boardScale) / 2;
  boardPanY = (vh - layout.height * boardScale) / 2;
  setBoardTransform();
}
function eventToCanvasPoint(e) {
  if (!boardViewport) {
    const rect = canvas.getBoundingClientRect();
    return clientPointToLogical(e, rect, layout.width, layout.height);
  }
  const rect = boardViewport.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left - boardPanX) / boardScale,
    y: (e.clientY - rect.top - boardPanY) / boardScale,
  };
}
function hexCorners(q, r, inset = 0) {
  const c = hexToPixel(q, r);
  const size = HEX_SIZE - inset;
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI / 180 * (60 * i - 30);
    pts.push({ x: c.x + size * Math.cos(angle), y: c.y + size * Math.sin(angle) });
  }
  return pts;
}
function pathHex(q, r, inset = 0, context = ctx) {
  const pts = hexCorners(q, r, inset);
  context.beginPath();
  context.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) context.lineTo(pts[i].x, pts[i].y);
  context.closePath();
}
function computeLayout(cells) {
  const pts = cells.flatMap(c => hexCornersRaw(c.q, c.r));
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  layout = {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    width: Math.ceil(Math.max(...xs) - Math.min(...xs) + PAD * 2),
    height: Math.ceil(Math.max(...ys) - Math.min(...ys) + PAD * 2),
  };
  canvasRatio = resizeCanvasForDpr(canvas, layout.width, layout.height);
  requestAnimationFrame(fitBoardToViewport);
}
function hexCornersRaw(q, r) {
  const c = hexToRaw(q, r);
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = Math.PI / 180 * (60 * i - 30);
    pts.push({ x: c.x + HEX_SIZE * Math.cos(angle), y: c.y + HEX_SIZE * Math.sin(angle) });
  }
  return pts;
}

function createEmptyState() {
  return {
    players: {},
    map: { radius: 8, cells: [], terrainCells: [] },
    cells: [],
    controlPoints: new Map(),
    headquarters: new Map(),
    units: new Map(),
    // 无原型容器：回放里的未知 owner（尤其 __proto__）不能借普通对象写到 Object.prototype。
    resources: Object.create(null),
    turn: {
      roundNumber: 1,
      turnNumber: 1,
      currentPlayerId: null,
      currentOwner: null,
      turnOrder: [],
      phase: 'waiting_command',
      actionsUsed: 0,
      actionsUsedByPlayer: {},
    },
    plan: { committed: [] },
    winner: null,
    result: null,
    artillery: null,
    eventLog: [],
  };
}

// ---- 迷雾观战视野（桌面 / 移动同构）：当前回放步的视野、代入视角与叠加层 ----
// 空 Map：已选座位但该步没有任何视野数据。棋盘全暗、事件只留本人与公开事件——绝不回落全图。
const EMPTY_VISION_MAP = new Map();

/** 当前回放步每个座位的可见格；无数据（非迷雾 / 旧回放 / 锁定页）返回 null。 */
function currentVisionMap() {
  if (fogLockedView || gameConfig?.mode !== 'fog') return null;
  return visionResolver.at(allEvents, currentStep, stateVision);
}

/** 该步是否已明确揭雾 / 终局（事件显式带 vision: null）：此时 null 视野才代表全体全可见。 */
function currentVisionRevealed() {
  if (fogLockedView || gameConfig?.mode !== 'fog') return false;
  return visionResolver.revealedAt(allEvents, currentStep);
}

/** 代入视角用的视野 Map：缺数据时返回空 Map（棋盘全暗），揭雾步返回 null（全可见）。 */
function viewerVisionMap() {
  const map = currentVisionMap();
  if (map) return map;
  return currentVisionRevealed() ? null : EMPTY_VISION_MAP;
}

/** 有视野数据的座位（保持服务端给出的顺序；空数组座位也算，可代入但棋盘全暗）。 */
function visionSeats() {
  return window.FogView.visionPlayers(currentVisionMap());
}

/** 本局是否提供视野卡片：仅迷雾局、非锁定页；揭雾 / 终局时保留卡片并显示全图提示。 */
function visionSwitchAvailable() {
  return !fogLockedView && gameConfig?.mode === 'fog'
    && (currentVisionRevealed() || visionSeats().length >= 1 || Boolean(visionViewer()));
}

/** 当前代入视角的座位；全图模式返回 null。视野数据缺失时仍保持该座位（零视野），不回落全图。 */
function visionViewer() {
  if (visionMode === VISION_MODE_ALL) return null;
  if (fogLockedView || gameConfig?.mode !== 'fog') return null;
  // 显式 vision:null（揭雾 / 终局）= 全体全可见：真正退出代入态，
  // 历史日志、原始 payload、事件序号与裁决分都回到全图口径。缺 vision 数据不算揭雾。
  if (currentVisionRevealed()) {
    visionMode = VISION_MODE_ALL;
    return null;
  }
  // 只有座位真正不在本局玩家表里（换局 / 失效座位）才过滤；开局前玩家表未建立，不据此否定。
  const players = state?.players || {};
  if (Object.keys(players).length && !Object.hasOwn(players, visionMode)) return null;
  return visionMode;
}

/** 当前代入座位在这一步是否完全没有可见格（棋盘全暗，事件只剩本人与公开事件）。 */
function viewerHasNoVision() {
  const viewer = visionViewer();
  if (!viewer) return false;
  const map = currentVisionMap();
  if (!map) return !currentVisionRevealed();
  return (map.get(viewer)?.size ?? 0) === 0;
}

function setVisionMode(mode) {
  visionMode = mode === VISION_MODE_ALL || visionSeats().includes(mode) ? mode : VISION_MODE_ALL;
  hoverCell = null;
  // 切到某座位后当前步可能落在隐藏事件上：夹到「该视角下 ≤ 当前步的最后一个可见步」，
  // 没有则取第一个可见步并整步重建——step-info / 时间轴槽位 / 详情必须指向同一个可见步。
  if (visionMode !== VISION_MODE_ALL) {
    const steps = visibleStepsForTimeline();
    if (steps) {
      const target = steps.filter(step => step <= currentStep).at(-1) ?? steps[0] ?? -1;
      if (target !== currentStep) {
        rebuildToStep(target);
        return;
      }
    }
  }
  // 切视角后上一视角下选中的单位卡不能留着（全图选了敌军再代入 A，卡片会泄露类型 / HP / 坐标），抽屉同步清。
  clearSelection();
  // 时间轴标记与总步数按新视角的可见事件序列重建。
  buildTimelineMarkers();
  renderSidebar();
  renderDetail();
  drawBoard();
  updateControls();
}

/** 清掉选中态：选中卡回默认文案并同步到抽屉，坐标提示清空。 */
function clearSelection() {
  if (cellInfoEl) cellInfoEl.textContent = '';
  renderSelectionInfo(null, null);
}

/** 重置视野状态：换局 / 载入回放 / 回到锁定页时调用。 */
function resetVision() {
  visionMode = VISION_MODE_ALL;
  stateVision = null;
}

/** 代入视角下该单位是否对该玩家不可见（本人单位恒可见，总部位置公开不隐藏）。 */
function unitHiddenForViewer(unit) {
  const viewer = visionViewer();
  return viewer ? window.FogView.unitHiddenFor(viewerVisionMap(), viewer, unit) : false;
}

/** 代入视角下的事件日志：按「该事件发生时刻」该玩家的视野判断是否可见（不是按当前步）。 */
function eventVisibleInViewer(ev, index, viewer) {
  // 揭雾 / 终局后全体全可见；缺视野数据时按零可见格投影（只留本人与公开事件），不回落全图。
  const mapAtEvent = visionResolver.at(allEvents, index) ?? (visionResolver.revealedAt(allEvents, index) ? null : EMPTY_VISION_MAP);
  if (!mapAtEvent) return true;
  return window.FogView.eventVisibleToViewer(mapAtEvent, viewer, ev, unitId => unitPositions.positionAt(allEvents, index, unitId));
}

// 时间轴 / 日志 / 详情在代入视角下只投影「该座位看得见的事件序列」：标记、总步数、序号全按可见序列，
// 不泄露隐藏事件的存在、类型与数量。全图模式返回 null（沿用真实下标与全局 seq）。
let timelineViewCache = null;

function visibleStepsForTimeline() {
  const viewer = visionViewer();
  if (!viewer) return null;
  if (timelineViewCache?.events === allEvents && timelineViewCache.viewer === viewer && timelineViewCache.count === allEvents.length) {
    return timelineViewCache.steps;
  }
  const steps = [];
  allEvents.forEach((ev, i) => {
    if (eventVisibleInViewer(ev, i, viewer)) steps.push(i);
  });
  timelineViewCache = { events: allEvents, viewer, count: allEvents.length, steps };
  return steps;
}

/** 真实步 → 可见序列序号（1 起）；全图模式用事件自带的全局 seq。隐藏步返回 null。 */
function eventDisplaySeq(index) {
  const steps = visibleStepsForTimeline();
  if (!steps) return allEvents[index]?.seq ?? index + 1;
  const slot = steps.indexOf(index);
  return slot >= 0 ? slot + 1 : null;
}

/** 真实步 → 时间轴槽位；隐藏步落到它之前最近一条可见事件（不产生空槽）。 */
function timelineSlotOf(step) {
  const steps = visibleStepsForTimeline();
  if (!steps) return step;
  if (!steps.length) return 0;
  let slot = 0;
  for (let i = 0; i < steps.length && steps[i] <= step; i++) slot = i;
  return slot;
}

// 事件前缀里的单位最后已知格（只带 unitId 的事件反查用）；按事件数组自动重置，不算视野。
const unitPositions = window.FogView.createUnitPositionTracker();

/** 叠加层是否需要画：全图模式且至少一个座位视野未覆盖全图。 */
function visionOverlayCells() {
  if (visionViewer()) return null;
  const map = currentVisionMap();
  if (!map || !state?.cells?.length) return null;
  const owners = window.FogView.visionPlayers(map).filter(owner => !window.FogView.visionCoversAll(map, owner, state.cells));
  return owners.length ? { map, owners } : null;
}

/** 视野切换胶囊：全图 | 玩家A | 玩家B …（棋盘左上角悬浮，不挡右下角缩放键）。 */
function renderVisionSwitch() {
  const panel = document.getElementById('vision-switch');
  if (!panel) return;
  if (!visionSwitchAvailable()) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }
  panel.hidden = false;
  // 揭雾 / 终局不是「没有视野数据」：保留卡片并用与座位选项一致的胶囊显示状态，
  // 避免看起来像视野功能坏掉。回到揭雾前的历史步时仍显示座位切换。
  if (currentVisionRevealed()) {
    visionMode = VISION_MODE_ALL;
    panel.innerHTML = `<div class="vision-switch-row" role="group" aria-label="视野切换"><span class="vision-btn active vision-btn-revealed" role="status">迷雾已解除</span></div>`;
    return;
  }
  const active = visionViewer() || VISION_MODE_ALL;
  const buttons = [`<button type="button" class="vision-btn${active === VISION_MODE_ALL ? ' active' : ''}" data-vision="${VISION_MODE_ALL}" aria-pressed="${active === VISION_MODE_ALL}" title="显示全图与各玩家视野叠加" aria-label="显示全图与各玩家视野叠加"><i class="vision-dot all" aria-hidden="true"></i>全图</button>`];
  for (const owner of visionSeats()) {
    const cls = ownerClass(owner);
    const isActive = active === owner;
    buttons.push(`<button type="button" class="vision-btn ${cls}${isActive ? ' active' : ''}" data-vision="${esc(owner)}" aria-pressed="${isActive}" title="代入 ${esc(playerName(owner))} 的视野" aria-label="代入 ${esc(playerName(owner))} 的视野"><i class="vision-dot ${cls}" aria-hidden="true"></i>${esc(playerLabel(owner))}</button>`);
  }
  const hint = visionViewer()
    ? `<div class="vision-hint">代入 ${esc(playerName(visionViewer()))} 视野${viewerHasNoVision() ? ' · 当前无可见视野' : ''}</div>`
    : '';
  panel.innerHTML = `<div class="vision-switch-row" role="group" aria-label="视野切换">${buttons.join('')}</div>${hint}`;
}

function bindVisionSwitch() {
  document.addEventListener('click', event => {
    const button = event.target?.closest?.('[data-vision]');
    if (!button || !visionSwitchAvailable()) return;
    setVisionMode(button.dataset.vision);
  });
}

function entityAt(q, r) {
  for (const u of state.units.values()) {
    if (u.alive && u.q === q && u.r === r && !unitHiddenForViewer(u)) return u;
  }
  for (const h of state.headquarters.values()) if (h.alive && h.q === q && h.r === r) return h;
  return null;
}

function setCellTerrain(targetState, q, r, terrain) {
  const cell = targetState.cells.find(c => c.q === q && c.r === r);
  if (cell && cell.terrain !== terrain) {
    cell.terrain = terrain;
    targetState.terrainRevision = (targetState.terrainRevision || 0) + 1;
  }
}

function cloneMapPayload(map = {}) {
  return {
    ...map,
    cells: (map.cells || []).map(cell => ({ ...cell })),
    terrainCells: (map.terrainCells || []).map(cell => ({ ...cell })),
  };
}

/** 座位字段只认白名单里的真实玩家：回放里的未知 owner（尤其 __proto__）不能读写玩家 / 资源表。 */
function isKnownSeat(s, owner) {
  return typeof owner === 'string' && PLAYER_IDS.includes(owner) && Object.hasOwn(s.players || {}, owner);
}

function recordActionPoint(s, owner, payload) {
  if (!isKnownSeat(s, owner) || typeof payload.actionsUsed !== 'number') return;
  const player = s.players[owner];
  if (!player) return;
  if (!player.stats) player.stats = { headquartersDamage: 0, unitsDestroyed: 0, playersEliminated: 0, actionPointsUsed: 0, actionMerit: 0 };
  if (isSimultaneousReplay()) {
    const previous = s.turn.actionsUsedByPlayer?.[owner] ?? 0;
    if (payload.actionsUsed <= previous) return;
    if (!s.turn.actionsUsedByPlayer) s.turn.actionsUsedByPlayer = {};
    s.turn.actionsUsedByPlayer[owner] = payload.actionsUsed;
    player.stats.actionPointsUsed = (player.stats.actionPointsUsed ?? 0) + payload.actionsUsed - previous;
    return;
  }
  if (payload.actionsUsed <= (s.turn.actionsUsed ?? 0)) return;
  player.stats.actionPointsUsed = (player.stats.actionPointsUsed ?? 0) + payload.actionsUsed - (s.turn.actionsUsed ?? 0);
}

function ensureStats(player) {
  if (!player.stats) player.stats = { headquartersDamage: 0, unitsDestroyed: 0, playersEliminated: 0, actionPointsUsed: 0, actionMerit: 0 };
  return player.stats;
}

/** 按版本戳划口径：[3.2.4, 3.6.0) 记功绩，更早只有五项基础分。 */
function scoringEraFromVersion(version) {
  const againstLegacy = compareSemver(version, LEGACY_ADJUDICATION_SCHEMA_VERSION);
  if (!Number.isFinite(againstLegacy) || againstLegacy >= 0) return 'current';
  return compareSemver(version, MERIT_ADJUDICATION_SCHEMA_VERSION) >= 0 ? 'merit' : 'base';
}

// 最早的导出没写版本戳（只含 events 的对象、裸事件数组），无版本可依据时看存档自身的
// 结算分形态：分项里带 killValue 是 3.6.0 口径，带 actionScore 是功绩口径，都没有则更早。
function scoringEraFromScores(events) {
  const scores = events.filter(ev => ev.type === 'game_over').pop()?.payload?.scores;
  const frozen = events.find(ev => ev.payload?.score)?.payload?.score;
  const sample = (scores && Object.values(scores)[0]) || frozen || {};
  if ('killValue' in sample) return 'current';
  return 'actionScore' in sample ? 'merit' : 'base';
}

/** 回放载入时算好的口径；实时对局没有版本戳，一律按服务器当前口径。 */
function replayScoringEra() {
  return importedReplayMeta?.scoringEra ?? 'current';
}

/** 是否为 3.6.0 之前的旧口径回放（既不吃击杀分项，也不累计据点流量）。 */
function usesLegacyAdjudication() {
  return replayScoringEra() !== 'current';
}

// 3.2.4～3.5.x 的行动功绩：部署 / 爆破 +1、占领 +2、伤害与治疗按 HP 桶计分，
// 终局按「功绩 × 有效行动」加分。仅用于旧回放镜像——桶宽照当时服务器 actionMeritForEvent：
// **只有攻击**同时回合 / 大逃杀自 3.3.4 起改为每 10HP 一档；治疗与其余情况恒 20HP 一档。
// 治疗若也套细桶会高估功绩，复现不出存档里的 actionScore。
function recordActionMerit(s, owner, type, payload) {
  if (replayScoringEra() !== 'merit') return;
  const simultaneous = isSimultaneousReplay();
  const fineBucket = simultaneous && importedReplayMeta?.schemaVersion
    && compareSemver(importedReplayMeta.schemaVersion, SIMULTANEOUS_MERIT_SCHEMA_VERSION) >= 0;
  const fixed = type === 'deploy' || type === 'demolish' ? 1 : type === 'control_point_captured' ? 2 : 0;
  const amount = type === 'attack' ? payload.actualDamage ?? payload.damage : type === 'heal' ? payload.amount : 0;
  const bucket = type === 'attack' && fineBucket ? 10 : 20;
  const merit = fixed || (typeof amount === 'number' && amount > 0 ? Math.ceil(amount / bucket) : 0);
  const player = isKnownSeat(s, owner) ? s.players[owner] : null;
  if (!player || merit <= 0) return;
  ensureStats(player);
  player.stats.actionMerit = (player.stats.actionMerit ?? 0) + merit;
}

// game_start 的资源表来自回放文件：只保留已知座位，补给量强制为有限数值，
// 避免字符串进入加减运算或资源卡 innerHTML（回放不可注入可执行内容）。
function normalizeResources(resources, fallback = {}) {
  const source = resources && typeof resources === 'object' && !Array.isArray(resources) ? resources : fallback;
  const out = Object.create(null);
  for (const owner of PLAYER_IDS) {
    const resource = source?.[owner];
    if (!resource || typeof resource !== 'object' || Array.isArray(resource)) continue;
    out[owner] = { ...resource, supplies: finiteNumber(resource.supplies) };
  }
  return out;
}

function applyEvent(s, ev) {
  if (s.eventLog.some(existing => existing.seq === ev.seq || (ev.type === 'game_start' && existing.type === 'game_start'))) return;
  s.eventLog.push(ev);
  const p = ev.payload || {};
  switch (ev.type) {
    case 'game_start':
      gameConfig = p.config || null;
      const simultaneousStart = isSimultaneousMode(p.mode)
        || isSimultaneousMode(p.config?.mode)
        || isSimultaneousMode(p.map?.mode);
      if (p.playerNames) playerNames = { ...p.playerNames };
      s.players = JSON.parse(JSON.stringify(p.players || {}));
      s.turn.turnOrder = [...(p.turnOrder || [])];
      s.turn.currentPlayerId = simultaneousStart ? null : (p.firstPlayer || s.turn.turnOrder[0] || null);
      s.turn.currentOwner = s.turn.currentPlayerId;
      s.turn.roundNumber = 1;
      s.turn.turnNumber = 1;
      s.turn.phase = 'active';
      s.turn.actionsUsed = 0;
      s.turn.actionsUsedByPlayer = {};
      s.plan = { committed: [] };
      s.map = cloneMapPayload(p.map);
      s.cells = s.map.cells || [];
      s.controlPoints = new Map((p.controlPoints || []).map(cp => [cp.id, { ...cp }]));
      s.headquarters = new Map(Object.values(p.headquarters || {}).map(h => [h.id, { ...h }]));
      s.units = new Map((p.units || []).map(u => [u.id, { ...u }]));
      s.resources = normalizeResources(p.resources, s.resources);
      s.artillery = p.artillery ? JSON.parse(JSON.stringify(p.artillery)) : null;
      computeLayout(s.cells);
      break;
    case 'deploy':
      recordActionPoint(s, p.owner, p);
      recordActionMerit(s, p.owner, ev.type, p);
      if (isKnownSeat(s, p.owner)) {
        if (!s.resources[p.owner]) s.resources[p.owner] = { supplies: 0 };
        s.resources[p.owner].supplies -= finiteNumber(p.cost);
      }
      s.units.set(p.unitId, {
        id: p.unitId, owner: p.owner, type: p.unitType, q: p.q, r: p.r,
        hp: p.hp, maxHp: p.hp, attack: p.attack, defense: p.defense,
        moveRange: p.moveRange, attackRange: p.attackRange,
        alive: true, hasMoved: true, hasActed: false, actionSpent: true,
        canCapture: !!p.canCapture, healPower: p.healPower, cost: p.unitCost ?? p.cost,
      });
      if (typeof p.actionsUsed === 'number') s.turn.actionsUsed = p.actionsUsed;
      break;
    case 'move': {
      const u = s.units.get(p.unitId);
      recordActionPoint(s, p.owner || u?.owner, p);
      if (u) { u.q = p.toQ; u.r = p.toR; u.hasMoved = true; u.actionSpent = true; }
      if (typeof p.actionsUsed === 'number') s.turn.actionsUsed = p.actionsUsed;
      break;
    }
    case 'attack': {
      const target = s.units.get(p.targetId) || s.headquarters.get(p.targetId);
      const a = s.units.get(p.attackerId);
      recordActionPoint(s, p.owner || a?.owner, p);
      recordActionMerit(s, p.owner || a?.owner, ev.type, p);
      const previousHp = target ? target.hp : null;
      if (target) target.hp = p.targetHp;
      if (a) { a.hasActed = true; a.actionSpent = true; }
      // Track cumulative HQ damage for adjudication scoring (matches server stats).
      if (target && previousHp != null && (p.targetKind === 'headquarters' || s.headquarters.has(p.targetId)) && a) {
        const player = isKnownSeat(s, a.owner) ? s.players[a.owner] : null;
        if (player) {
          ensureStats(player);
          const actualDamage = Math.max(0, previousHp - (Number(p.targetHp) || 0));
          player.stats.headquartersDamage += actualDamage;
        }
      }
      // 击杀入账：把活着的单位打到 0 血才是凶手（与服务器"最后一击归属"同口径）；
      // 同一轮内后续打在尸体上的过量击杀 targetHp 仍是 0，不能再记一次。炮火等环境击杀没有 attack 事件，自然无归属。
      // 旧回放（3.6.0 前）没有击杀分项，功绩已在上面按旧口径记账。
      if (!usesLegacyAdjudication() && target && previousHp > 0 && p.targetHp === 0 && a && s.units.has(p.targetId)) {
        const player = isKnownSeat(s, a.owner) ? s.players[a.owner] : null;
        if (player) {
          ensureStats(player);
          player.stats.killValue = (player.stats.killValue ?? 0) + (target.cost || 0);
        }
      }
      if (typeof p.actionsUsed === 'number') s.turn.actionsUsed = p.actionsUsed;
      break;
    }
    case 'heal': {
      const target = s.units.get(p.targetId);
      if (target) target.hp = p.targetHp;
      const support = s.units.get(p.supportId);
      recordActionPoint(s, p.owner || support?.owner, p);
      recordActionMerit(s, p.owner || support?.owner, ev.type, p);
      if (support) { support.hasActed = true; support.actionSpent = true; }
      if (typeof p.actionsUsed === 'number') s.turn.actionsUsed = p.actionsUsed;
      break;
    }
    case 'wait': {
      recordActionPoint(s, p.owner, p);
      recordActionMerit(s, p.owner, ev.type, p);
      if (typeof p.actionsUsed === 'number') s.turn.actionsUsed = p.actionsUsed;
      break;
    }
    case 'unit_death': {
      const u = s.units.get(p.unitId);
      if (u) u.alive = false;
      break;
    }
    case 'headquarters_destroyed': {
      const h = s.headquarters.get(p.headquartersId);
      if (h) h.alive = false;
      break;
    }
    case 'control_point_captured': {
      recordActionMerit(s, p.owner, ev.type, p);
      const cp = s.controlPoints.get(p.pointId);
      if (cp) cp.owner = p.owner;
      break;
    }
    case 'control_point_repair': {
      const u = s.units.get(p.unitId);
      if (u) u.hp = p.unitHp;
      break;
    }
    case 'income':
      if (isKnownSeat(s, p.owner)) {
        if (!s.resources[p.owner]) s.resources[p.owner] = { supplies: 0 };
        s.resources[p.owner].supplies += finiteNumber(p.amount);
      }
      break;
    case 'comeback_supply':
      if (isKnownSeat(s, p.owner)) {
        if (!s.resources[p.owner]) s.resources[p.owner] = { supplies: 0 };
        s.resources[p.owner].supplies += finiteNumber(p.amount);
      }
      break;
    case 'artillery_warning':
      s.artillery = { ...(s.artillery || {}), safeRadius: p.safeRadius, warningCells: p.warningCells || [], nextShrinkRound: p.nextShrinkRound };
      break;
    case 'artillery_shrunk':
      s.artillery = { safeRadius: p.safeRadius, dangerCells: p.dangerCells || [], warningCells: p.warningCells || [], nextShrinkRound: p.nextShrinkRound };
      break;
    case 'artillery_damage': {
      const unit = s.units.get(p.unitId);
      if (unit) unit.hp = p.unitHp;
      break;
    }
    case 'reset_actions':
      for (const u of s.units.values()) {
        if (u.owner === p.owner) { u.hasMoved = false; u.hasActed = false; u.actionSpent = false; }
      }
      if (typeof p.actionsUsed === 'number') s.turn.actionsUsed = p.actionsUsed;
      if (isSimultaneousReplay()) s.turn.actionsUsedByPlayer = {};
      break;
    case 'turn_end':
      s.turn.currentOwner = p.nextPlayerId || p.nextOwner;
      s.turn.currentPlayerId = p.nextPlayerId || p.nextOwner;
      s.turn.roundNumber = p.roundNumber || p.turnNumber;
      s.turn.turnNumber = p.turnNumber || p.roundNumber;
      s.turn.actionsUsed = 0;
      break;
    case 'round_end':
      // 整轮边界：为未淘汰玩家累计据点持有（与服务器 accumulateControlHold 同口径）。
      // 旧回放（3.6.0 前）据点按期末全额计分，不累计流量。
      if ((p.gameOver !== true || p.controlHoldCounted === true) && !usesLegacyAdjudication()) {
        for (const [pid, pl] of Object.entries(s.players || {})) {
          if (!pl || typeof pl !== 'object' || pl.status === 'eliminated') continue;
          ensureStats(pl);
          const held = [...s.controlPoints.values()].filter(cp => cp.owner === pid).length;
          pl.stats.controlHold = (pl.stats.controlHold ?? 0) + held;
          pl.stats.controlHoldRounds = (pl.stats.controlHoldRounds ?? 0) + 1;
        }
      }
      break;
    case 'round_start':
      // 同时模式没有 turn_end / reset_actions，由 round_start 携带新回合号并重置单位行动标志。
      s.turn.roundNumber = p.roundNumber || s.turn.roundNumber + 1;
      s.turn.turnNumber = s.turn.roundNumber;
      s.turn.actionsUsed = 0;
      s.turn.actionsUsedByPlayer = {};
      s.plan = { committed: Array.isArray(p.committed) ? [...p.committed] : [] };
      if (isSimultaneousReplay()) {
        s.turn.currentPlayerId = null;
        s.turn.currentOwner = null;
      }
      for (const u of s.units.values()) { u.hasMoved = false; u.hasActed = false; u.actionSpent = false; }
      break;
    case 'plan_committed':
      s.plan = { committed: Array.isArray(p.committed) ? [...p.committed] : (s.plan?.committed || []) };
      break;
    case 'round_resolved':
      s.plan = { committed: [] };
      // 同时模式的计划期与结算汇总事件：不驱动棋盘，仅入日志。
      break;
    case 'action_failed':
      // 失败/落空动作仍消耗 AP；同时模式按玩家队列位置累计。
      recordActionPoint(s, p.owner, p);
      if (typeof p.actionsUsed === 'number' && !isSimultaneousReplay()) s.turn.actionsUsed = p.actionsUsed;
      break;
    case 'turn_skipped':
      break;
    case 'player_eliminated':
      if (isKnownSeat(s, p.playerId)) {
        s.players[p.playerId].status = 'eliminated';
        if (p.score && typeof p.score === 'object') s.players[p.playerId].adjudicationScore = p.score;
      }
      for (const id of p.removedUnitIds || []) s.units.delete(id);
      for (const hq of s.headquarters.values()) {
        if (hq.owner === p.playerId) {
          hq.hp = 0;
          hq.alive = false;
        }
      }
      for (const pointId of p.neutralizedPointIds || []) {
        const cp = s.controlPoints.get(pointId);
        if (cp) cp.owner = null;
      }
      break;
    case 'control_point_neutralized': {
      const cp = s.controlPoints.get(p.pointId);
      if (cp) cp.owner = null;
      break;
    }
    case 'game_over':
      s.turn.phase = 'game_over';
      s.winner = p.winner;
      s.result = { winner: p.winner ?? null, reason: p.reason || 'headquarters_destroyed', scores: p.scores, rankings: p.rankings };
      break;
    case 'name_rename':
      if (PLAYER_IDS.includes(p.playerId)) playerNames[p.playerId] = p.name;
      break;
    case 'demolish': {
      setCellTerrain(s, p.q, p.r, p.toTerrain || 'plain');
      const u = s.units.get(p.unitId);
      recordActionPoint(s, p.owner || u?.owner, p);
      recordActionMerit(s, p.owner || u?.owner, ev.type, p);
      if (u) { u.hasActed = true; u.actionSpent = true; }
      if (typeof p.actionsUsed === 'number') s.turn.actionsUsed = p.actionsUsed;
      break;
    }
  }
}

function rebuildToStep(step) {
  gameConfig = null;
  playerNames = defaultPlayerNames();
  hoverCell = null;
  // 拖到单位不可见的步时，上一位置的选中卡（类型 / HP / 坐标）不能残留。
  clearSelection();
  state = createEmptyState();
  for (let i = 0; i <= step && i < allEvents.length; i++) applyEvent(state, allEvents[i]);
  currentStep = step;
  boardAnimation.reset();
  boardAnimation.syncState(state, { animate: false });
  drawBoard();
  renderSidebar();
  renderDetail();
  updateControls();
  // 夹取 / 跳步可能同时改变了可见事件序列（切视角），标记必须与日志、步数同源重建。
  buildTimelineMarkers();
}

function drawHpBar(x, y, width, hp, maxHp) {
  if (!maxHp || hp >= maxHp) return;
  ctx.fillStyle = '#190d0d';
  ctx.fillRect(x - width / 2, y, width, 4);
  ctx.fillStyle = hp / maxHp > 0.5 ? '#49b66d' : hp / maxHp > 0.25 ? '#d0a832' : '#d65a4a';
  ctx.fillRect(x - width / 2, y, width * Math.max(0, hp / maxHp), 4);
}

function drawUnitGlyph(type, x, y) {
  ctx.save();
  ctx.fillStyle = '#071016';
  ctx.strokeStyle = '#071016';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  switch (type) {
    case 'infantry': {
      ctx.moveTo(x, y - 5); ctx.lineTo(x, y + 5);
      ctx.moveTo(x - 5, y); ctx.lineTo(x + 5, y);
      ctx.stroke();
      break;
    }
    case 'scout': {
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x - 5, y + 4);
      ctx.lineTo(x + 5, y + 4);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'heavy': {
      ctx.fillRect(x - 5, y - 5, 10, 10);
      break;
    }
    case 'ranger': {
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x + 4, y);
      ctx.lineTo(x, y + 6);
      ctx.lineTo(x - 4, y);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'support': {
      ctx.moveTo(x - 2, y - 5); ctx.lineTo(x + 2, y - 5);
      ctx.lineTo(x + 2, y - 2); ctx.lineTo(x + 5, y - 2);
      ctx.lineTo(x + 5, y + 2); ctx.lineTo(x + 2, y + 2);
      ctx.lineTo(x + 2, y + 5); ctx.lineTo(x - 2, y + 5);
      ctx.lineTo(x - 2, y + 2); ctx.lineTo(x - 5, y + 2);
      ctx.lineTo(x - 5, y - 2); ctx.lineTo(x - 2, y - 2);
      ctx.closePath();
      ctx.fill();
      break;
    }
    default:
      break;
  }
  ctx.restore();
}

function drawControlPointGlyph(kind, x, y) {
  ctx.save();
  ctx.fillStyle = '#071016';
  ctx.strokeStyle = '#071016';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  switch (kind) {
    case 'supply': {
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'forward_base': {
      ctx.moveTo(x - 3, y + 6);
      ctx.lineTo(x - 3, y - 6);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - 3, y - 6);
      ctx.lineTo(x + 6, y - 2);
      ctx.lineTo(x - 3, y + 2);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'repair': {
      ctx.arc(x, y - 1, 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + 3, y + 3);
      ctx.lineTo(x + 6, y + 6);
      ctx.stroke();
      break;
    }
    default:
      break;
  }
  ctx.restore();
}

function drawUnitMarker(u, view = null) {
  if (!u.alive && !view) return;
  const p = view || hexToPixel(u.q, u.r);
  const alpha = view?.alpha ?? 1;
  const scale = view?.scale ?? 1;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(p.x, p.y);
  ctx.scale(scale, scale);
  ctx.translate(-p.x, -p.y);
  ctx.fillStyle = ownerColor(u.owner);
  ctx.beginPath();
  ctx.arc(p.x, p.y, HEX_SIZE * 0.42, 0, Math.PI * 2);
  ctx.fill();
  drawUnitGlyph(u.type, p.x, p.y);
  if (u.hasMoved || u.hasActed) {
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.beginPath();
    ctx.arc(p.x + 12, p.y + 12, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = alpha;
  drawHpBar(p.x, p.y - 21, 34, u.hp, u.maxHp);
  ctx.restore();
}

function drawHeadquartersMarker(hq, view = null) {
  if (!hq.alive && !view) return;
  const p = view || hexToPixel(hq.q, hq.r);
  const alpha = view?.alpha ?? 1;
  const scale = view?.scale ?? 1;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(p.x, p.y);
  ctx.scale(scale, scale);
  ctx.translate(-p.x, -p.y);
  pathHex(hq.q, hq.r, 5);
  ctx.fillStyle = hq.alive ? ownerColor(hq.owner) : '#555';
  ctx.globalAlpha = alpha * (hq.alive ? 0.78 : 0.3);
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.save();
  ctx.fillStyle = '#071016';
  ctx.beginPath();
  ctx.fillRect(p.x - 6, p.y - 2, 12, 8);
  ctx.beginPath();
  ctx.moveTo(p.x, p.y - 8);
  ctx.lineTo(p.x - 7, p.y - 2);
  ctx.lineTo(p.x + 7, p.y - 2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = alpha;
  drawHpBar(p.x, p.y - 25, 42, hq.hp, hq.maxHp);
  ctx.restore();
}

function drawControlPointMarker(cp) {
  const p = hexToPixel(cp.q, cp.r);
  pathHex(cp.q, cp.r, 8);
  ctx.fillStyle = cp.owner ? ownerColor(cp.owner) : '#d6b34a';
  ctx.globalAlpha = 0.32;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = cp.owner ? ownerColor(cp.owner) : '#d6b34a';
  ctx.lineWidth = 2;
  ctx.stroke();
  if (cp.kind) {
    drawControlPointGlyph(cp.kind, p.x, p.y);
  }
}

// —— 悬停看射程：点按/滑动悬停任意存活单位即淡显其攻击/治疗覆盖范围 ——
function hoverRangeHint() {
  if (!state || !state.cells?.length || !hoverCell) return null;
  const unit = [...(state.units?.values?.() || [])].find(u => u.alive && u.q === hoverCell.q && u.r === hoverCell.r && !unitHiddenForViewer(u));
  if (!unit) return null;
  const hint = window.BoardInspect?.rangeHintFor(unit, state.cells, gameConfig);
  return hint ? { ...hint, unit } : null;
}

function drawHoverRangeHints() {
  const hint = hoverRangeHint();
  if (!hint) return;
  ctx.save();
  const heal = hint.kind === 'heal';
  ctx.fillStyle = heal ? 'rgba(62,255,200,.05)' : 'rgba(255,95,95,.06)';
  ctx.strokeStyle = heal ? 'rgba(62,255,200,.32)' : 'rgba(255,95,95,.34)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  for (const c of hint.cells) { pathHex(c.q, c.r, 3); ctx.fill(); ctx.stroke(); }
  ctx.setLineDash([]);
  const p = hexToPixel(hint.unit.q, hint.unit.r);
  ctx.strokeStyle = 'rgba(255,200,120,.7)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(p.x, p.y, HEX_SIZE * .5, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

/** 全图模式：各玩家当前视野的淡色叠加 + 边界轮廓（只描外沿，重叠区自然叠色）。 */
function drawVisionOverlay() {
  const overlay = visionOverlayCells();
  if (!overlay) return;
  const { map, owners } = overlay;
  ctx.save();
  for (const owner of owners) {
    ctx.fillStyle = window.FogView.visionRgba(ownerColor(owner), .10);
    for (const key of map.get(owner)) {
      const [q, r] = key.split(',').map(Number);
      pathHex(q, r, 1);
      ctx.fill();
    }
  }
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  for (const owner of owners) {
    ctx.strokeStyle = window.FogView.visionRgba(ownerColor(owner), .95);
    const set = map.get(owner);
    for (const cell of window.FogView.visionBoundary(map, owner)) {
      const pts = hexCorners(cell.q, cell.r, 1.5);
      for (let i = 0; i < 6; i++) {
        const dir = HEX_EDGE_NEIGHBORS[i];
        if (set.has(window.FogView.cellKey(cell.q + dir[0], cell.r + dir[1]))) continue;
        const a = pts[i], b = pts[(i + 1) % 6];
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}
// hexCorners 的顶点 i→i+1 的边正对哪个轴向邻居（pointy-top，顶点角度 -30° 起）：
// 右竖边(1,0) → 右下(0,1) → 左下(-1,1) → 左竖边(-1,0) → 左上(0,-1) → 右上(1,-1)。
const HEX_EDGE_NEIGHBORS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];

/** 代入视角：视野外格子变暗（地形仍可辨认），与玩家页 drawFogLayer 同一暗度。 */
function drawVisionMask() {
  const viewer = visionViewer();
  if (!viewer) return;
  // 缺视野数据时用空 Map：整张棋盘变暗，而不是回落到全图。
  const map = viewerVisionMap();
  if (!map || window.FogView.visionCoversAll(map, viewer, state.cells)) return;
  ctx.save();
  for (const cell of state.cells) {
    if (!window.FogView.visionHidden(map, viewer, cell.q, cell.r)) continue;
    pathHex(cell.q, cell.r, 1);
    ctx.fillStyle = 'rgba(3, 7, 11, .64)';
    ctx.fill();
  }
  ctx.restore();
}

/** 代入视角下某个像素点所在格是否对该玩家可见。 */
function pointVisibleForViewer(map, viewer, x, y) {
  const h = pixelToHex(x, y);
  return !window.FogView.visionHidden(map, viewer, h.q, h.r);
}

/** 代入视角下一条特效覆盖的**全部**点（起点、光束终点与连线采样、pierce / slash / healWave 覆盖格）
 *  是否都在视野内；有一点看不见整条特效就不画（可见攻击者射向隐藏目标的光束不会把隐藏格标出来）。 */
function effectVisibleForViewer(points) {
  const viewer = visionViewer();
  if (!viewer) return true;
  // 缺视野数据的步：空 Map 让所有特效都不可见（与全暗棋盘一致）。
  const map = viewerVisionMap();
  if (!map) return true;
  return points.every(pt => pointVisibleForViewer(map, viewer, pt.x, pt.y));
}

/** 代入视角下的单位迁移动画：若插值起点格对该玩家隐藏，就不从隐藏起点插值，直接落在终点格。 */
function unitViewForViewer(u, view) {
  const viewer = visionViewer();
  if (!viewer || !view) return view;
  const map = viewerVisionMap();
  if (!map) return view;
  if (pointVisibleForViewer(map, viewer, view.x, view.y)) return view;
  const target = Number.isFinite(view.tx) && Number.isFinite(view.ty) ? { x: view.tx, y: view.ty } : hexToPixel(u.q, u.r);
  return { ...view, x: target.x, y: target.y };
}

function drawBoard(now = performance.now()) {
  applyCanvasDprTransform(ctx, canvasRatio);
  ctx.clearRect(0, 0, layout.width, layout.height);
  ctx.fillStyle = '#0a0e14';
  ctx.fillRect(0, 0, layout.width, layout.height);
  if (!state || state.cells.length === 0) return;

  terrainLayer.draw(ctx, state.cells, state.terrainRevision, layout, context => {
    for (const cell of state.cells) {
      pathHex(cell.q, cell.r, 1, context);
      context.fillStyle = TERRAIN[cell.terrain] || TERRAIN.plain;
      context.fill();
      context.strokeStyle = '#20313d';
      context.lineWidth = 1;
      context.stroke();
    }
  });

  drawVisionOverlay();

  for (const cell of state.artillery?.warningCells || []) {
    pathHex(cell.q, cell.r, 2);
    ctx.fillStyle = 'rgba(244, 177, 66, .22)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 205, 105, .72)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  for (const cell of state.artillery?.dangerCells || []) {
    pathHex(cell.q, cell.r, 2);
    ctx.fillStyle = 'rgba(205, 55, 45, .34)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 95, 75, .68)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  drawHoverRangeHints();

  if (hoverCell) {
    pathHex(hoverCell.q, hoverCell.r, 2);
    ctx.fillStyle = 'rgba(255,255,255,.08)';
    ctx.fill();
  }

  drawVisionMask();

  for (const cp of state.controlPoints.values()) {
    drawControlPointMarker(cp);
  }

  boardAnimation.forEachHeadquarters((hq, view) => drawHeadquartersMarker(hq, view));
  // 代入视角：该玩家看不到的敌军不画（与玩家页投影一致；总部位置公开，不隐藏）。
  boardAnimation.forEachUnit((u, view) => { if (!unitHiddenForViewer(u)) drawUnitMarker(u, unitViewForViewer(u, view)); });
  boardAnimation.drawEffects(ctx, now, visionViewer() ? effectVisibleForViewer : null);
}

function unitLabel(type) {
  return { infantry: 'INF', scout: 'SCT', heavy: 'HVY', ranger: 'RNG', support: 'SUP' }[type] || '?';
}

function hpClass(ent) {
  const ratio = ent.maxHp ? ent.hp / ent.maxHp : 1;
  return ratio > 0.5 ? 'healthy' : ratio > 0.25 ? 'wounded' : 'critical';
}

function statItem(label, value, tone = '') {
  if (value == null) return '';
  return `<div class="sel-stat-card ${tone}"><span>${label}</span><strong>${esc(value)}</strong></div>`;
}

function controlPointEffect(cp) {
  if (!cp?.kind) return null;
  return gameConfig?.balance?.controlPointTypes?.[cp.kind] || null;
}

function cpDeployEnabled(cp) {
  return controlPointEffect(cp)?.canDeploy !== false;
}

function controlPointLabel(cp) {
  return CONTROL_POINT_LABELS[cp?.kind] || 'CP';
}

function controlPointStats(cp) {
  const effect = controlPointEffect(cp);
  const income = effect ? effect.income : gameConfig?.balance?.controlPointIncome ?? 12;
  return [
    statItem('类型', cp.kind ? CONTROL_POINT_NAMES[cp.kind] || cp.kind : '普通据点', ''),
    statItem('收入', `+${income}`, 'cost'),
    effect?.deployDiscount ? statItem('部署折扣', `-${effect.deployDiscount}`, 'move') : '',
    effect?.repairAmount ? statItem('维修', `+${effect.repairAmount}`, 'heal') : '',
    statItem('部署', cpDeployEnabled(cp) ? (cp.owner ? '可用' : '中立') : '不可部署', cpDeployEnabled(cp) && cp.owner ? 'move' : ''),
  ].join('');
}

function renderEntityCard(ent) {
  const type = ent.type || 'headquarters';
  const title = UNIT_NAMES[type] || '指挥部';
  const entityOwnerClass = ownerClass(ent.owner);
  const hpPct = Math.max(0, Math.min(100, ent.maxHp ? (ent.hp / ent.maxHp) * 100 : 0));
  const stats = [
    statItem('攻击', ent.attack, 'attack'),
    statItem('防御', ent.defense, 'defense'),
    statItem('移动', ent.moveRange, 'move'),
    statItem('射程', ent.attackRange, 'range'),
    statItem('治疗', ent.healPower, 'heal'),
    statItem('费用', ent.cost, 'cost'),
  ].join('');
  return `<div class="sel-card">
    <div class="sel-head">
      ${entityTokenMarkup(type, entityOwnerClass, title)}
      <div class="sel-title-wrap">
        <div class="sel-type">${esc(title)}</div>
        <div class="sel-owner">${playerNameControl(ent.owner)}</div>
      </div>
    </div>
    <div class="sel-hp-row">
      <div class="sel-hp-label"><span>生命</span><strong>${esc(Math.max(0, Number(ent.hp) || 0))} / ${esc(Number(ent.maxHp) || 0)}</strong></div>
      <div class="sel-hp-bar"><span class="sel-hp-fill ${hpClass(ent)}" style="width:${hpPct}%"></span></div>
    </div>
    ${stats ? `<div class="sel-stat-grid">${stats}</div>` : '<div class="sel-note">部署源</div>'}
    <div class="sel-coord">坐标 (${esc(ent.q)}, ${esc(ent.r)})</div>
  </div>`;
}

function renderControlPointCard(cp) {
  const owner = cp.owner ? playerName(cp.owner) : '中立';
  const cpOwnerClass = cp.owner ? ownerClass(cp.owner) : 'neutral';
  return `<div class="sel-card">
    <div class="sel-head">
      ${entityTokenMarkup(cp.kind || 'supply', cpOwnerClass, cp.name)}
      <div class="sel-title-wrap">
        <div class="sel-type">${esc(cp.name)}</div>
        <div class="sel-owner ${cpOwnerClass}">${esc(owner)}</div>
      </div>
    </div>
    <div class="sel-stat-grid">
      ${controlPointStats(cp)}
    </div>
    <div class="sel-coord">坐标 (${esc(cp.q)}, ${esc(cp.r)})</div>
  </div>`;
}

const EVENT_LABELS = {
  player_joined: '玩家加入',
  player_left: '玩家离开',
  game_start: '对局开始',
  move: '移动',
  attack: '攻击',
  heal: '治疗',
  unit_death: '单位阵亡',
  deploy: '部署单位',
  demolish: '爆破地形',
  control_point_captured: '占领据点',
  control_point_neutralized: '据点中立',
  control_point_repair: '据点维修',
  income: '收入结算',
  comeback_supply: '追赶补给',
  artillery_warning: '炮火预警',
  artillery_shrunk: '炮火收缩',
  artillery_damage: '炮火轰击',
  reset_actions: '结束回合',
  turn_skipped: '跳过回合',
  turn_end: '回合交接',
  round_end: '轮次结束',
  round_start: '轮次开始',
  round_resolved: '同时结算',
  plan_committed: '计划已确认',
  wait: '待命',
  action_failed: '动作失败',
  headquarters_destroyed: '指挥部被毁',
  player_eliminated: '玩家淘汰',
  game_over: '对局结束',
  name_rename: '玩家改名',
};

const PHASE_LABELS = {
  lobby: '等待中',
  active: '进行中',
  game_over: '已结束',
};
const MODE_LABELS = { standard: '顺序', annihilation: '歼灭', simultaneous: '同时', royale: '歼灭+同时', fog: '迷雾+同时' };

// 对局条目筛选：短码 / 完整 id / 地图 / 玩家名 / 模式与阶段（英文值与中文标签均可命中），
// 与桌面端 app.js 同口径。
function gameMatches(game, query) {
  if (!query) return true;
  const names = game.playerNames || {};
  const playerNames = (game.players || []).map(p => names[p.id] || p.name).filter(Boolean);
  const hay = [
    game.id, game.mapId, game.mode, game.phase,
    MODE_LABELS[game.mode], phaseLabel(game.phase), ...playerNames,
  ].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(query);
}

function eventLabel(type) {
  return EVENT_LABELS[type] || type;
}

function phaseLabel(phase) {
  return PHASE_LABELS[phase] || phase;
}

function formatEventShort(ev) {
  const p = ev.payload || {};
  switch (ev.type) {
    case 'game_start': return '对局开始';
    case 'deploy': return `部署 ${UNIT_NAMES[p.unitType] || p.unitType} @(${p.q},${p.r})`;
    case 'move': return `移动 ${String(p.unitId).slice(0, 6)} -> (${p.toQ},${p.toR})`;
    case 'attack': return p.hit === false ? `开火落空 (${p.q},${p.r})` : `攻击 ${String(p.targetId).slice(0, 6)} 伤害:${p.damage}`;
    case 'heal': return `治疗 ${String(p.targetId).slice(0, 6)} +${p.amount}`;
    case 'unit_death': return `单位阵亡 ${String(p.unitId).slice(0, 6)}`;
    case 'headquarters_destroyed': return `指挥部摧毁 ${playerName(p.owner)}`;
    case 'player_eliminated': return `${playerName(p.playerId)} 被淘汰`;
    case 'control_point_neutralized': return `据点中立 ${p.pointId || ''}`;
    case 'control_point_captured': return `占领 ${p.name}`;
    case 'control_point_repair': return `${p.pointName || '维修站'} 修复 ${String(p.unitId).slice(0, 6)} +${p.amount}`;
    case 'income': return `${playerName(p.owner)} 收入 +${p.amount}${p.komi ? '（先手贴目）' : ''}`;
    case 'comeback_supply': return `${playerName(p.owner)} 追赶补给 +${p.amount}（落后${p.scoreGapPercent}%）`;
    case 'artillery_warning': return `炮火预警：第 ${p.nextShrinkRound} 轮收缩`;
    case 'artillery_shrunk': return `炮火收缩：安全半径 ${p.safeRadius}`;
    case 'artillery_damage': return `${playerName(p.owner)} 单位遭炮击 -${p.damage}`;
    case 'turn_end': return `回合结束 -> ${playerName(p.nextPlayerId || p.nextOwner)} (${p.turnNumber || p.roundNumber})`;
    case 'round_end': return `第 ${p.roundNumber || '?'} 轮结束`;
    case 'round_start': return `第 ${p.roundNumber || '?'} 轮计划阶段开始`;
    case 'round_resolved': return `第 ${p.roundNumber || '?'} 轮同时结算完毕`;
    case 'plan_committed': return `${playerName(p.playerId)} 已确认本回合计划`;
    case 'wait': return `${playerName(p.owner)} 第 ${p.actionsUsed} 个行动点待命`;
    case 'action_failed': {
      const failedLabel = { deploy: '部署', move: '移动', attack: '攻击', heal: '治疗', demolish: '爆破', wait: '待命' }[p.type] || '动作';
      const failedReason = { destination_conflict: '目标格撞车', destination_blocked: '目标地形不可用', destination_occupied: '目标格仍被占用', previous_action_failed: '前一步失败，后续作废', path_blocked: '路径被阻断', artillery_zone: '炮火区内无法治疗', insufficient_supplies: '补给不足', unit_gone: '单位已不存在', out_of_range: '超出射程', already_healthy: '目标无需治疗', invalid_target: '目标无效', target_gone: '目标已消失' }[p.reason] || p.reason || '失败';
      const unitLabel = p.unitType ? `${UNIT_NAMES[p.unitType] || p.unitType}` : '';
      const from = p.detail && typeof p.detail.fromQ === 'number'
        ? `(${p.detail.fromQ},${p.detail.fromR})` : '';
      const target = typeof p.q === 'number' && typeof p.r === 'number'
        ? `(${p.q},${p.r})` : '';
      const move = from && target ? ` ${from}→${target}` : target ? ` @${target}` : '';
      const subject = unitLabel ? `${unitLabel}${move} ` : '';
      return `${playerName(p.owner)} ${subject}${failedLabel}未执行：${failedReason}`;
    }
    case 'reset_actions': return `${playerName(p.owner)} 结束回合，动作点重置`;
    case 'turn_skipped': return `${playerName(p.playerId)} 跳过回合`;
    case 'player_joined': return `${p.name || playerName(p.playerId)} 加入对局`;
    case 'player_left': return `${playerName(p.playerId)} 离开对局`;
    case 'name_rename': return `${playerName(p.playerId)} 改名为 ${p.name}`;
    case 'game_over':
      if (p.reason === 'mutual_annihilation') return '双方同归于尽';
      if (p.reason === 'forced_adjudication_draw') return '强制裁决平局';
      if (p.reason === 'forced_adjudication_score') return `强制裁决 胜者:${playerName(p.winner)}`;
      if (p.reason === 'turn_limit_draw') return `${maxTurnsLabel()}裁决平局`;
      if (p.reason === 'turn_limit_score') return `${maxTurnsLabel()}裁决 胜者:${playerName(p.winner)}`;
      if (p.reason === 'last_player_standing') return `最后存活 胜者:${playerName(p.winner)}`;
      return `游戏结束 胜者:${playerName(p.winner)}`;
    case 'demolish': return `爆破 (${p.q},${p.r})`;
    default: return ev.type;
  }
}

function playerScore(owner) {
  const weights = gameConfig?.balance?.adjudicationWeights;
  if (!weights || !state) return null;
  const preserved = state.players?.[owner]?.status === 'eliminated'
    ? state.players[owner].adjudicationScore
    : null;
  if (preserved) return { ...preserved };
  const ownHq = [...state.headquarters.values()].find(h => h.owner === owner);
  if (!ownHq && !isAnnihilationRules()) return null;
  // Prefer per-player cumulative HQ damage from attack events (server-compatible).
  // Fall back to total enemy HQ damage only when stats are unavailable (legacy replays).
  const tracked = state.players?.[owner]?.stats?.headquartersDamage;
  const headquartersDamage = typeof tracked === 'number'
    ? tracked
    : [...state.headquarters.values()]
      .filter(h => h.owner !== owner)
      .reduce((sum, hq) => sum + Math.max(0, (hq.maxHp || 0) - (hq.hp || 0)), 0);
  const ownHqHp = ownHq ? Math.max(0, ownHq.hp || 0) : 0;
  const controlPoints = [...state.controlPoints.values()].filter(p => p.owner === owner).length;
  const armyValue = [...state.units.values()]
    .filter(u => u.owner === owner && u.alive)
    .reduce((sum, unit) => sum + Math.round((unit.cost || 0) * ((unit.hp || 0) / (unit.maxHp || 1))), 0);
  const supplies = state.resources?.[owner]?.supplies || 0;
  // 旧口径回放按当年的公式复算：据点全额乘 controlPoint，3.2.4 起再叠加「功绩 × 有效行动」，
  // 且不含击杀 / 流量分项——分数明细据此落回旧口径展示分支。
  const era = replayScoringEra();
  if (era !== 'current') {
    const total =
      headquartersDamage * weights.enemyHqDamage +
      ownHqHp * weights.ownHqHp +
      controlPoints * weights.controlPoint +
      armyValue * weights.armyValue +
      supplies * weights.supplies;
    const score = {
      headquartersDamage,
      enemyHqDamage: headquartersDamage,
      ownHqHp,
      controlPoints,
      armyValue,
      supplies,
      total,
    };
    if (era === 'merit') {
      const perAction = weights.effectiveActions ?? weights.actionPoints ?? (isAnnihilationRules() ? 10 : 2);
      score.actionScore = (state.players?.[owner]?.stats?.actionMerit ?? 0) * perAction;
      score.total += score.actionScore;
    }
    return score;
  }
  const killValue = state.players?.[owner]?.stats?.killValue ?? 0;
  const flowRatio = finiteNumber(weights.controlPointFlowRatio ?? 0.7);
  const holdRounds = Math.max(1, state.players?.[owner]?.stats?.controlHoldRounds ?? 0);
  const controlHold = Math.round(((state.players?.[owner]?.stats?.controlHold ?? 0) / holdRounds) * 100) / 100;
  const controlScore = weights.controlPoint * (flowRatio * controlHold + (1 - flowRatio) * controlPoints);
  return {
    headquartersDamage,
    enemyHqDamage: headquartersDamage,
    ownHqHp,
    controlPoints,
    controlHold,
    armyValue,
    supplies,
    killValue,
    total:
      headquartersDamage * weights.enemyHqDamage +
      ownHqHp * weights.ownHqHp +
      controlScore +
      armyValue * weights.armyValue +
      supplies * weights.supplies +
      killValue * (Number(weights.killValue) || 0),
  };
}

function computeAdjudicationScores() {
  const players = joinedPlayerIds();
  if (players.length < 2) return null;
  const scores = Object.fromEntries(players.map(owner => [owner, playerScore(owner)]));
  return Object.values(scores).every(Boolean) ? scores : null;
}

/** Final `result.scores` when present, else recompute from reconstructed event state. */
function liveAdjudicationScores() {
  // 锁定页没有事件流，本地状态只有公开地图：补算出来的分项全是 0，属于伪造信息。
  if (fogLockedView) return null;
  if (state?.result?.scores && Object.keys(state.result.scores).length > 0) return state.result.scores;
  return computeAdjudicationScores();
}

function liveAdjudicationRankings() {
  const rows = state?.result?.rankings || [];
  return Array.isArray(rows)
    ? rows.filter(row => row && typeof row === 'object' && typeof row.playerId === 'string' && Number.isFinite(row.rank))
    : [];
}

const SCORE_TERM_DEFS = [
  ['敌方总部伤害', 'enemyHqDamage', score => score.headquartersDamage ?? score.enemyHqDamage ?? 0],
  ['己方总部血量', 'ownHqHp', score => score.ownHqHp ?? 0],
  ['存活兵力', 'armyValue', score => score.armyValue ?? 0],
  ['囤积补给', 'supplies', score => score.supplies ?? 0],
];

function formatScore(value) {
  const n = Math.round(finiteNumber(value) * 10) / 10;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** 逐分项：原始数值 × 地图权重 = 该项得分；权重为 0 的项不参与裁决，直接省略。 */
function scoreTerms(score) {
  const weights = gameConfig?.balance?.adjudicationWeights;
  if (!weights) return [];
  const terms = SCORE_TERM_DEFS.map(([label, weightKey, read]) => {
    const weight = finiteNumber(weights[weightKey]);
    const value = finiteNumber(read(score));
    return { label, value, weight, part: value * weight };
  });
  const cpWeight = finiteNumber(weights.controlPoint);
  // 旧口径明细：据点按全额权重列一行；带功绩分项时（3.2.4～3.5.x 的存档）再附「有效行动」一行。
  // 判据取两侧：回放文件的 schemaVersion，或分数快照本身含 actionScore（历史结算分 / 淘汰冻结分）。
  if (usesLegacyAdjudication() || (score.actionScore !== undefined && score.killValue === undefined)) {
    terms.splice(2, 0, {
      label: '占领据点', value: finiteNumber(score.controlPoints), weight: cpWeight,
      part: finiteNumber(score.controlPoints) * cpWeight,
    });
    if (score.actionScore !== undefined) {
      const perAction = finiteNumber(weights.effectiveActions ?? weights.actionPoints ?? (isAnnihilationRules() ? 10 : 2), 0);
      const actionScore = finiteNumber(score.actionScore);
      terms.push({ label: '有效行动', value: perAction > 0 ? actionScore / perAction : actionScore, weight: perAction, part: actionScore });
    }
    return terms.filter(term => term.weight > 0);
  }
  const flowRatio = Number(weights.controlPointFlowRatio ?? 0.7);
  terms.splice(2, 0,
    {
      label: '据点持有(均值)', value: finiteNumber(score.controlHold), weight: cpWeight * flowRatio,
      part: finiteNumber(score.controlHold) * cpWeight * flowRatio,
    },
    {
      label: '期末据点', value: finiteNumber(score.controlPoints), weight: cpWeight * (1 - flowRatio),
      part: finiteNumber(score.controlPoints) * cpWeight * (1 - flowRatio),
    },
  );
  const killWeight = finiteNumber(weights.killValue);
  terms.push({
    label: '击杀价值', value: finiteNumber(score.killValue), weight: killWeight,
    part: finiteNumber(score.killValue) * killWeight,
  });
  return terms.filter(term => term.weight > 0);
}

/** 权重条底色：按玩家色淡染，与卡片左边框同源。 */
function scoreTint(owner) {
  const hex = String(ownerColor(owner) || '#9aa7b3').replace('#', '');
  if (hex.length !== 6) return 'rgba(154,167,179,.16)';
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},.16)`;
}

function scoreBreakdown(score) {
  // 迷雾局对手只公开总分与名次：分项为 { hidden: true }，不能当成 0 展开成假算式。
  if (score?.hidden) return '<div class="score-breakdown score-breakdown-masked">对手分项不可见（迷雾）</div>';
  const terms = scoreTerms(score);
  if (!terms.length) return '';
  const total = Math.max(finiteNumber(score.total), terms.reduce((sum, term) => sum + Math.max(term.part, 0), 0));
  return `<div class="score-breakdown">${terms.map(term => {
    const share = total > 0 ? Math.min(100, Math.max(0, Math.round((Math.max(term.part, 0) / total) * 100))) : 0;
    const formula = `${term.label}：${formatScore(term.value)} × ${formatScore(term.weight)} = ${formatScore(term.part)}`;
    return `<div class="score-term${term.part > 0 ? '' : ' is-zero'}" style="--share:${share}%" title="${esc(formula)}">
      <span class="score-term-label">${esc(term.label)}</span>
      <span class="score-term-math"><span class="st-value">${formatScore(term.value)}</span><span class="st-weight">×${formatScore(term.weight)}</span><span class="st-eq">=</span><span class="st-part">${formatScore(term.part)}</span></span>
    </div>`;
  }).join('')}</div>`;
}

/** 代入视角下非本人座位的裁决分只给总分与名次（与服务端 projectScoresForViewer 的 { total, hidden: true } 同形状）：
 *  分项来自全量 state.units / stats，展示出去会把看不见的兵力与击杀暴露给代入者。 */
function scoreForViewer(owner, score) {
  const viewer = visionViewer();
  if (!viewer || owner === viewer || score?.hidden) return score;
  return { total: finiteNumber(score?.total), hidden: true };
}

function renderScorePanel() {
  if (!scorePanelEl) return;
  bindScoreToggles();
  if (fogLockedView) {
    scorePanelEl.innerHTML = '<h3>分数排行榜</h3><div class="score-empty">迷雾对局需观战令牌查看裁决</div>';
    return;
  }
  const scores = liveAdjudicationScores();
  if (!scores) {
    scorePanelEl.innerHTML = '<h3>分数排行榜</h3><div class="score-empty">等待对局开始</div>';
    return;
  }
  const resultRanks = new Map(liveAdjudicationRankings().map(row => [row.playerId, row.rank]));
  const rows = Object.entries(scores)
    .filter(([, score]) => score && typeof score === 'object' && !Array.isArray(score))
    .sort(([ownerA, scoreA], [ownerB, scoreB]) => {
    const rankA = resultRanks.get(ownerA);
    const rankB = resultRanks.get(ownerB);
    if (typeof rankA === 'number' && typeof rankB === 'number') return rankA - rankB;
    if (typeof rankA === 'number') return -1;
    if (typeof rankB === 'number') return 1;
    return finiteNumber(scoreB.total) - finiteNumber(scoreA.total);
  });
  scorePanelEl.innerHTML = `<h3>分数排行榜</h3>
    ${rows.map(([owner, score], index) => renderScoreRow(owner, scoreForViewer(owner, score), resultRanks.get(owner) ?? scoreRank(rows, index))).join('')}`;
}

function scoreRank(rows, index) {
  const score = finiteNumber(rows[index]?.[1]?.total);
  const firstIndex = rows.findIndex(([, rowScore]) => finiteNumber(rowScore?.total) === score);
  return firstIndex + 1;
}

function renderScoreRow(owner, score, rank) {
  if (!score || typeof score !== 'object' || Array.isArray(score)) return '';
  const cls = ownerClass(owner);
  const eliminated = state?.players?.[owner]?.status === 'eliminated';
  // 分项被遮罩（代入视角下的对手）不可展开：连「公式」按钮都不给，避免点开一个空壳。
  const masked = Boolean(score?.hidden);
  const open = !masked && isScoreRowOpen(owner, rank === 1);
  const chip = masked
    ? ''
    : `<button class="score-toggle${open ? ' open' : ''}" type="button" aria-expanded="${open}" title="${open ? '收起裁决分算式' : '展开裁决分算式'}">公式<i>${open ? '▴' : '▾'}</i></button>`;
  const rankNumber = finiteNumber(rank, NaN);
  const displayRank = Number.isFinite(rankNumber) ? Math.trunc(rankNumber) : '—';
  return `<div class="score-row ${cls}${eliminated ? ' eliminated' : ''}${open ? ' expanded' : ''}" data-score-owner="${esc(owner)}" data-score-open="${open}" style="--tint:${scoreTint(owner)}">
    <div class="score-row-head"><span><em class="score-rank">#${displayRank}</em>${playerNameControl(owner)}${eliminated ? ' <em class="score-status">已淘汰</em>' : ''}${chip}</span><strong>${formatScore(score.total)}</strong></div>
    ${open ? scoreBreakdown(score) : ''}
  </div>`;
}

/** 折叠态每人只占一行；默认展开第一名，整卡可点，手动开合后按玩家记住（重渲染不丢）。 */
const scoreRowOpen = new Map();
let scoreToggleBound = false;

function isScoreRowOpen(owner, byDefault) {
  return scoreRowOpen.has(owner) ? scoreRowOpen.get(owner) : byDefault;
}

function bindScoreToggles() {
  if (scoreToggleBound) return;
  scoreToggleBound = true;
  document.addEventListener('click', event => {
    const row = event.target?.closest?.('[data-score-owner]');
    if (!row || !state) return;
    // 「公式」按钮是键盘可达的入口；卡内的改名按钮等控件仍走各自逻辑。
    if (!event.target.closest('.score-toggle') && event.target.closest('button, a, input, select, textarea')) return;
    scoreRowOpen.set(row.dataset.scoreOwner, row.dataset.scoreOpen !== 'true');
    // 抽屉里是侧栏卡片的副本，走整侧栏重渲染才会同步过去。
    renderSidebar();
  });
}

// 镜像引擎 collectIncome：回合开始补给 = 基础收入 + 名下据点收入之和，非活跃玩家不发放。
// 追赶补给在回合末按当时的分数快照发放，无法预判，不计入。
function nextTurnIncomeFor(owner) {
  if (state?.players?.[owner]?.status !== 'active') return null;
  const balance = gameConfig?.balance || {};
  const fallback = finiteNumber(balance.controlPointIncome);
  const control = [...(state.controlPoints?.values() ?? [])]
    .filter(point => point.owner === owner)
    .reduce((sum, point) => {
      const spec = point.kind ? balance.controlPointTypes?.[point.kind] : null;
      return sum + finiteNumber(spec ? spec.income ?? fallback : fallback);
    }, 0);
  const income = finiteNumber(balance.baseIncome) + control;
  // 镜像引擎 advanceTurn 的贴目分支：顺序局第 1 回合里，排在当前行动者之后且非先手的座位，
  // 第一次行动前直接拿 komi.supplies 点补给（缺省字段 = 旧口径的一次收入）；本轮已行动过的座位，下一笔回到普通收入。
  const order = state.turn?.turnOrder || [];
  const ownerSeat = order.indexOf(owner);
  const currentSeat = order.indexOf(state.turn?.currentPlayerId);
  const pendingKomi = (gameConfig?.mode === 'standard' || gameConfig?.mode === 'annihilation')
    && state.turn?.roundNumber === 1 && ownerSeat > 0 && ownerSeat > currentSeat;
  return pendingKomi ? finiteNumber(balance.komi?.supplies, income) : income;
}

function renderSidebar() {
  if (!state) return;
  const resourceCards = Object.entries(state.resources || {})
    .filter(([owner]) => PLAYER_IDS.includes(owner))
    .map(([owner, resource]) => {
      const nextIncome = nextTurnIncomeFor(owner);
      const incomeText = nextIncome == null ? null : esc(finiteNumber(nextIncome));
      const nextIncomeHtml = incomeText == null
        ? ''
        : `<em class="resource-next" title="下回合补给收入" aria-label="下回合补给收入 +${incomeText}">+${incomeText}</em>`;
      // 大数字按位数缩字号，数字行永不换行溢出。补给量来自回放：先收成有限数再进模板。
      const supplies = finiteNumber(resource.supplies);
      const digitCount = String(supplies).length;
      const lenClass = digitCount > 6 ? ` len-${Math.min(digitCount, 9)}` : '';
      return `<div class="resource-card ${ownerClass(owner)}${lenClass}"><div class="resource-head">${playerNameControl(owner)}${nextIncomeHtml}</div><div class="resource-amount"><strong>${supplies}</strong><em>补给</em></div></div>`;
    })
    .join('');
  resourcesEl.innerHTML = `<div class="resource-grid">
      ${resourceCards || '<div class="resource-empty">等待对局开始</div>'}
    </div>`;
  renderScorePanel();

  const owner = isSimultaneousReplay() ? null : (state.turn.currentPlayerId || state.turn.currentOwner);
  const maxActions = gameConfig?.balance?.actionsPerTurn ?? 0;
  const used = state.turn.actionsUsed ?? 0;
  const remaining = maxActions ? Math.max(0, maxActions - used) : 0;
  const exhausted = !isSimultaneousReplay() && maxActions > 0 && remaining === 0;
  const commitStatus = isSimultaneousReplay() ? committedStatusHtml() : '';

  turnInfoEl.innerHTML = `
    <span class="turn-kicker">${state.result ? '已结束' : '当前回合'}</span>
    <strong class="turn-count">${esc(turnProgressLabel())}</strong>
    <span class="turn-player">${isSimultaneousReplay() ? '同时计划阶段' : esc(playerName(owner) || '—')}</span>${commitStatus}`;
  turnInfoEl.className = `turn-badge ${ownerClass(owner)}${state.result ? ' finished' : ''}`;

  const actionsDisplay = document.getElementById('actions-display');
  if (actionsDisplay) {
    if (!maxActions) {
      actionsDisplay.innerHTML = '';
    } else {
      actionsDisplay.innerHTML = `<div class="hud-chip hud-ap${exhausted ? ' exhausted' : ''}">
        <span class="hud-label">行动</span>
        <strong class="hud-value${exhausted ? ' zero' : ''}">${esc(replayActionUsageText())}</strong>
        <span class="hud-sub">${isSimultaneousReplay() ? '各玩家队列独立' : '本回合已用'}</span>
      </div>`;
    }
  }

  renderEventLog();
  renderVisionSwitch();
  syncMobileChrome();
}

function createEventLogRenderer(container, afterSelect = () => {}) {
  let source = null;
  // rows 按事件下标存放（稀疏数组）：代入某玩家视角时看不见的敌军事件不建行（rows[i] = null），
  // 但下标仍是 allEvents 的真实位置，data-step / rows[currentStep] / 点击跳转全部不变。
  let rows = [];
  let renderedCount = 0;
  let activeRow = null;
  let textKey = '';
  // 视角（全图 / 某玩家）变了就整表重建：allEvents 引用没变也要重算每行的可见性。
  let visionKey = null;
  container.addEventListener('click', event => {
    const row = event.target.closest('li[data-step]');
    if (!row || row.parentElement !== container) return;
    pausePlayback();
    // 「最新」在代入视角下是最后一条可见事件；拿真实尾部比较会把最后一条可见行误判为固定回放。
    pinnedReplayStep = Number(row.dataset.step) < (visibleStepsForTimeline()?.at(-1) ?? allEvents.length - 1);
    rebuildToStep(Number(row.dataset.step));
    afterSelect();
  });
  return () => {
    const nextVisionKey = visionViewer() || VISION_MODE_ALL;
    if (source !== allEvents || nextVisionKey !== visionKey) {
      container.replaceChildren();
      rows = [];
      renderedCount = 0;
      activeRow = null;
      textKey = '';
      source = allEvents;
      visionKey = nextVisionKey;
    }
    const nextTextKey = JSON.stringify(playerNames) + maxTurnsLabel();
    if (nextTextKey !== textKey) {
      rows.forEach(row => {
        if (!row) return;
        const ev = allEvents[Number(row.dataset.step)];
        row.textContent = `#${eventDisplaySeq(Number(row.dataset.step))} ${formatEventShort(ev)}`;
      });
      textKey = nextTextKey;
    }
    if (renderedCount < allEvents.length) {
      const viewer = visionViewer();
      const fragment = document.createDocumentFragment();
      for (let i = renderedCount; i < allEvents.length; i++) {
        const ev = allEvents[i];
        // 代入视角：按该事件发生时刻该玩家的视野过滤（本人与公开事件恒显示），行号仍是真实下标。
        if (viewer && !eventVisibleInViewer(ev, i, viewer)) { rows[i] = null; continue; }
        const li = document.createElement('li');
        li.dataset.type = ev.type;
        li.dataset.step = i;
        li.textContent = `#${eventDisplaySeq(i)} ${formatEventShort(ev)}`;
        rows[i] = li;
        fragment.prepend(li);
      }
      renderedCount = allEvents.length;
      container.prepend(fragment);
    }
    const nextActive = rows[currentStep];
    if (nextActive !== activeRow) {
      activeRow?.classList.remove('active');
      nextActive?.classList.add('active');
      activeRow = nextActive;
    }
    if (activeRow) {
      const row = activeRow.getBoundingClientRect(), box = container.getBoundingClientRect();
      if (row.top < box.top) container.scrollTop -= box.top - row.top + 8;
      else if (row.bottom > box.bottom) container.scrollTop += row.bottom - box.bottom + 8;
    }
  };
}

const renderEventLog = createEventLogRenderer(eventsEl);

const renderDrawerEventLog = createEventLogRenderer(document.getElementById('drawer-events'), closeDrawer);

function committedStatusHtml() {
  const players = joinedPlayerIds().filter(id => state.players?.[id]?.status !== 'eliminated');
  const committed = new Set((state?.plan?.committed || []).filter(id => players.includes(id)));
  if (!players.length) return '';
  const tags = players.map(id => `<span class="turn-commit-tag ${ownerClass(id)}${committed.has(id) ? ' is-committed' : ' is-pending'}" title="${esc(playerName(id))}"><span class="turn-commit-icon" aria-hidden="true">${committed.has(id) ? '✓' : ''}</span><span>${esc(playerLabel(id))}</span></span>`).join('');
  return `<div class="turn-commit-status" aria-label="计划提交状态"><span class="turn-commit-count">${committed.size}/${players.length} 已提交</span><div class="turn-commit-tags">${tags}</div></div>`;
}
function syncMobileChrome() {
  const drawerRes = document.getElementById('drawer-resources');
  if (drawerRes && resourcesEl) drawerRes.innerHTML = resourcesEl.innerHTML;
  const drawerScore = document.getElementById('drawer-score');
  if (drawerScore && scorePanelEl) drawerScore.innerHTML = scorePanelEl.innerHTML;
  const drawerSel = document.getElementById('drawer-selection');
  if (drawerSel && selDetailEl) drawerSel.innerHTML = selDetailEl.innerHTML;
  renderDrawerEventLog();
  // 抽屉「当前事件」每次都按同一助手刷新：无事件时清空，不保留上一局 payload；代入视角按可见性脱敏。
  const drawerDetail = document.getElementById('drawer-event-detail');
  if (drawerDetail) drawerDetail.innerHTML = drawerEventDetailHtml();
  renderDrawerGameList();
}

function resultText(result) {
  if (result.reason === 'forced_adjudication_draw') return '强制裁决平局';
  if (result.reason === 'forced_adjudication_score') return `强制裁决胜者: ${playerName(result.winner)}`;
  if (result.reason === 'turn_limit_draw') return `${maxTurnsLabel()}裁决平局`;
  if (result.reason === 'turn_limit_score') return `${maxTurnsLabel()}裁决胜者: ${playerName(result.winner)}`;
  return `胜者: ${playerName(result.winner)}`;
}

/** 代入视角下该步是否对该玩家不可见（按事件发生时刻的视野）。全图模式恒可见。 */
function eventHiddenInViewer() {
  const viewer = visionViewer();
  if (!viewer || currentStep < 0 || currentStep >= allEvents.length) return false;
  return !eventVisibleInViewer(allEvents[currentStep], currentStep, viewer);
}

/** 抽屉里「当前事件」的完整块：无事件 → 清空（删局 / 切局后不保留上一局 payload）；
 *  代入视角下不可见的步 → 占位；可见的步 → 只给摘要，不给原始数据（payload 含服务端对该玩家会剥掉的字段，
 *  客户端不复制字段级投影——服务端是唯一规范源，复制会漂移）；全图模式 → 完整 payload。 */
function drawerEventDetailHtml() {
  if (!state || currentStep < 0 || currentStep >= allEvents.length) return '<span style="color:#666">无操作</span>';
  const ev = allEvents[currentStep];
  if (visionViewer() && eventHiddenInViewer()) return '<span style="color:#666">该步在代入视野下不可见</span>';
  const head = `<span class="ev-type ${typeClass(ev.type)}">${esc(eventLabel(ev.type))}</span><span style="color:#888">#${esc(eventDisplaySeq(currentStep) ?? ev.seq)}</span>`;
  if (visionViewer()) return `${head}<span class="ev-payload">代入视角下不显示原始数据；切换到「全图」查看完整 payload</span>`;
  return `${head}<span class="ev-payload">${esc(JSON.stringify(ev.payload, null, 2))}</span>`;
}

function renderDetail() {
  if (!state || currentStep < 0 || currentStep >= allEvents.length) {
    detailEl.innerHTML = '<span class="sel-summary-text">选择对局后使用时间轴回放</span>';
    const drawerDetail = document.getElementById('drawer-event-detail');
    if (drawerDetail) drawerDetail.innerHTML = drawerEventDetailHtml();
    return;
  }
  if (visionViewer() && eventHiddenInViewer()) {
    detailEl.innerHTML = '<span class="sel-summary-text">该步在代入视野下不可见</span>';
    const drawerDetail = document.getElementById('drawer-event-detail');
    if (drawerDetail) drawerDetail.innerHTML = drawerEventDetailHtml();
    return;
  }
  const ev = allEvents[currentStep];
  const note = state.result && currentStep === allEvents.length - 1
    ? ` · ${resultText(state.result)}`
    : '';
  detailEl.innerHTML = `<div class="sel-summary-line">
    <strong>${esc(eventLabel(ev.type))}</strong>
    <span class="sel-summary-meta">#${esc(eventDisplaySeq(currentStep) ?? ev.seq)} · ${esc(formatEventShort(ev))}${esc(note)}</span>
    <span class="sel-summary-hint">详情 ▾</span>
  </div>`;
  const drawerDetail = document.getElementById('drawer-event-detail');
  if (drawerDetail) drawerDetail.innerHTML = drawerEventDetailHtml();
}
function updateControls() {
  // 代入视角只按可见事件序列计步：隐藏事件不占槽位、不计入总步数。
  const steps = visibleStepsForTimeline();
  const total = steps ? steps.length : allEvents.length;
  const slot = steps ? timelineSlotOf(currentStep) : Math.max(0, currentStep);
  stepInfo.textContent = total === 0 || currentStep < 0
    ? `开始前 / ${total}`
    : `${slot + 1} / ${total}`;
  timeline.min = 0;
  timeline.max = Math.max(0, total - 1);
  timeline.value = Math.max(0, Math.min(slot, Math.max(0, total - 1)));
  const playIcon = btnPlay.querySelector('.ui-icon');
  playIcon?.classList.toggle('icon-play', !playing);
  playIcon?.classList.toggle('icon-pause', playing);
  btnPlay.title = playing ? '暂停' : '播放';
  btnPlay.setAttribute('aria-label', playing ? '暂停' : '播放');
  btnPlay.classList.toggle('active', playing);
  const turnStarts = turnStartSteps();
  btnPrevTurn.disabled = !turnStarts.some(step => step < currentStep);
  btnNextTurn.disabled = !turnStarts.some(step => step > currentStep);
}

// 回合开始的边界事件：game_start 开启第 1 回合；顺序模式 turn_end 应用后进入下一玩家回合，
// 同时/royale 模式 round_start 应用后进入新一轮（收入/维修等事件都在边界事件之前入流）。
let turnStepsSource = null;
let indexedTurnEvents = 0;
let turnSteps = [];

function turnStartSteps() {
  if (turnStepsSource !== allEvents) {
    turnStepsSource = allEvents;
    indexedTurnEvents = 0;
    turnSteps = [];
  }
  for (; indexedTurnEvents < allEvents.length; indexedTurnEvents++) {
    const ev = allEvents[indexedTurnEvents];
    if (ev.type === 'game_start' || ev.type === 'turn_end' || ev.type === 'round_start') turnSteps.push(indexedTurnEvents);
  }
  return turnSteps;
}

function stepForward() {
  // 代入视角只停在可见事件上；中间隐藏事件静默应用，保证 state 与事件流一致。
  const steps = visibleStepsForTimeline();
  const target = steps
    ? steps.find(step => step > currentStep)
    : (currentStep < allEvents.length - 1 ? currentStep + 1 : undefined);
  if (target === undefined) {
    // 代入视角下没有下一条可见事件 = 停在最后一条可见事件：尾部隐藏事件一条都不应用，
    // 也不把 currentStep 推到真实尾部（否则 step-info / 时间轴 / 详情会指向隐藏事件）。
    pausePlayback();
    return;
  }
  for (let i = currentStep + 1; i < target; i++) applyEvent(state, allEvents[i]);
  const event = allEvents[target];
  applyEvent(state, event);
  currentStep = target;
  // 前进到哪一步都可能让上一位置的选中卡失效（单位移动/阵亡/视野变化），每步前进后清空。
  clearSelection();
  boardAnimation.recordEvent(event, state);
  boardAnimation.syncState(state, { animate: event.type !== 'game_start' });
  drawBoard(); renderSidebar(); renderDetail(); updateControls();
  // 前进到揭雾 / 终局事件时 visionViewer 会退出代入态，标记必须按新的全量序列重建。
  buildTimelineMarkers();
}
function stepBackward() {
  const steps = visibleStepsForTimeline();
  const target = steps
    ? steps.filter(step => step < currentStep).at(-1)
    : (currentStep > 0 ? currentStep - 1 : undefined);
  if (target === undefined) return;
  rebuildToStep(target);
}
function prevTurnStart() {
  const target = turnStartSteps().findLast(step => step < currentStep);
  if (target === undefined) return;
  pinnedReplayStep = target < (visibleStepsForTimeline()?.at(-1) ?? allEvents.length - 1);
  rebuildToStep(target);
}
function nextTurnStart() {
  const target = turnStartSteps().find(step => step > currentStep);
  if (target === undefined) return;
  pinnedReplayStep = target < (visibleStepsForTimeline()?.at(-1) ?? allEvents.length - 1);
  rebuildToStep(target);
}
function goToStart() {
  pausePlayback();
  const steps = visibleStepsForTimeline();
  rebuildToStep(steps ? steps[0] ?? -1 : (allEvents.length ? 0 : -1));
}
function goToEnd() {
  pausePlayback();
  pinnedReplayStep = false;
  const steps = visibleStepsForTimeline();
  rebuildToStep(steps ? steps.at(-1) ?? -1 : allEvents.length - 1);
}
function startPlayback() {
  if (allEvents.length === 0) return;
  const steps = visibleStepsForTimeline();
  const last = steps ? steps.at(-1) ?? -1 : allEvents.length - 1;
  if (currentStep >= last) rebuildToStep(-1);
  pinnedReplayStep = false;
  playing = true; updateControls(); scheduleNext();
}
function pausePlayback() {
  playing = false;
  if (playTimer) clearTimeout(playTimer);
  playTimer = null;
  updateControls();
}
function scheduleNext() {
  if (!playing) return;
  playTimer = setTimeout(() => { stepForward(); if (playing) scheduleNext(); }, Number(speedSelect.value) || 500);
}

let markerSource = null;
let markerViewer = null;
let markerCount = 0;

function buildTimelineMarkers() {
  // 代入视角：只为可见事件建标记，等分槽位也按可见序列（不泄露隐藏事件的存在 / 类型 / 数量）。
  const steps = visibleStepsForTimeline();
  const total = steps ? steps.length : allEvents.length;
  if (markerSource !== allEvents || markerViewer !== visionViewer()) {
    timelineMarkers.replaceChildren();
    markerSource = allEvents;
    markerViewer = visionViewer();
    markerCount = 0;
  }
  timelineMarkers.style.setProperty('--steps', Math.max(1, total - 1));
  const fragment = document.createDocumentFragment();
  for (; markerCount < total; markerCount++) {
    const index = steps ? steps[markerCount] : markerCount;
    const marker = document.createElement('div');
    marker.className = `marker marker-${allEvents[index].type}`;
    marker.style.setProperty('--step', markerCount);
    fragment.appendChild(marker);
  }
  timelineMarkers.appendChild(fragment);
}

// 选中后胶囊：短码 + 阶段（已结束显示回合数），与桌面端同款。
function gameOptionText(game) {
  const parts = [game.id.slice(0, 8)];
  if (game.phase === 'game_over') parts.push(`回合${game.turnNumber}`);
  else parts.push(phaseLabel(game.phase));
  return parts.join(' · ');
}

// 对局选择器条目与桌面端同款标签化：顶部标签行（模式/地图/回合/人数 + 右侧阶段徽标），
// 下行玩家名与胜者双栏排布。
function gameBadgesHtml(game) {
  const modeLabel = MODE_LABELS[game.mode] || game.mode || '';
  const modeBadge = modeLabel ? `<span class="record-map">${esc(modeLabel)}</span>` : '';
  const mapBadge = game.mapId ? `<span class="record-map">${esc(game.mapId)}</span>` : '';
  const turnBadge = game.phase !== 'lobby'
    ? `<span class="record-date">回合 ${esc(game.turnNumber)}</span>` : '';
  const countBadge = `<span class="record-date">${esc(game.playerCount ?? (game.players || []).length)}/${esc(game.maxPlayers ?? '?')}人</span>`;
  return `<span class="record-top">
      <span class="record-badges">${modeBadge}${mapBadge}${turnBadge}${countBadge}</span>
      <span class="phase-badge phase-${esc(game.phase || 'unknown')}">${esc(phaseLabel(game.phase))}</span>
    </span>
    <span class="game-id">${esc(game.id.slice(0, 8))}</span>`;
}

function gamePlayersLineHtml(game) {
  const names = game.playerNames || {};
  const players = (game.players || []);
  const playerLine = players.length
    ? players.map(p => names[p.id] || p.name || playerName(p.id)).filter(Boolean).join(' / ')
    : Object.values(names).filter(Boolean).join(' / ');
  const winnerId = game.phase === 'game_over' ? game.winner : null;
  const winnerName = winnerId ? (names[winnerId] || playerName(winnerId)) : null;
  const winner = winnerName ? `胜者 ${esc(winnerName)}` : '';
  return `<span class="game-meta-line"><span class="record-players">${esc(playerLine || '暂无玩家')}</span><span class="record-winner">${winner}</span></span>`;
}

function normalizeListedGame(game) {
  const id = game.id || game.gameId;
  return {
    ...game,
    id,
    gameId: game.gameId || id,
    turnNumber: game.turnNumber ?? game.roundNumber ?? 1,
  };
}

function sortGamesByLatest(games) {
  return [...games].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

function closeGamePicker() {
  if (!gamePicker || !gamePickerButton) return;
  gamePicker.classList.remove('open');
  gamePickerButton.setAttribute('aria-expanded', 'false');
}

function toggleGamePicker() {
  if (!gamePicker || !gamePickerButton) {
    openDrawer('game');
    return;
  }
  const open = !gamePicker.classList.contains('open');
  gamePicker.classList.toggle('open', open);
  gamePickerButton.setAttribute('aria-expanded', String(open));
}

function syncGamePickerLabel() {
  const selected = gamesList.find(g => g.id === gameSelect.value);
  if (gamePickerLabel) gamePickerLabel.textContent = selected ? gameOptionText(selected) : '-- 选择对局 --';
  gamePickerMenu?.querySelectorAll('.game-picker-option').forEach(option => {
    option.classList.toggle('active', option.dataset.gameId === gameSelect.value);
    option.setAttribute('aria-selected', String(option.dataset.gameId === gameSelect.value));
  });
  updateForceAdjudicateButton();
  renderDrawerGameList();
}

function updateForceAdjudicateButton() {
  if (!forceAdjudicateBtn) return;
  const selected = gamesList.find(game => game.id === gameSelect.value);
  forceAdjudicateBtn.disabled = selected?.phase !== 'active';
}

function renderGamePickerMenu() {
  if (gamePickerMenu) {
    gamePickerMenu.replaceChildren();
    if (gamesList.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'game-picker-empty';
      empty.textContent = '暂无在线对局';
      gamePickerMenu.append(empty);
    } else {
      for (const game of gamesList) {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = `game-picker-option phase-${game.phase || 'unknown'}`;
        option.dataset.gameId = game.id;
        option.setAttribute('role', 'option');
        option.innerHTML = `${gameBadgesHtml(game)}${gamePlayersLineHtml(game)}`;
        option.addEventListener('click', () => selectGame(game.id));
        gamePickerMenu.append(option);
      }
    }
  }
  syncGamePickerLabel();
}

async function selectGame(id) {
  if (!id) return;
  gameSelect.value = id;
  // 设置面板若开着：令牌输入框跟着切到本局的键（各局令牌互相隔离）。
  if (settingsSpectatorToken) settingsSpectatorToken.value = readSpectatorTokenFor(id);
  syncGamePickerLabel();
  closeGamePicker();
  const isSelected = () => gameSelect.value === id;
  if (await loadGameState(id, isSelected) === false || !isSelected()) return;
  subscribeSse(id);
}

async function fetchGameList(isCurrent = () => true) {
  let payload;
  try {
    const res = await fetch('/api/games');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    payload = await res.json();
  } catch {
    if (!isCurrent()) return null;
    statusEl.textContent = '无法获取对局列表';
    return gamesList;
  }
  if (!isCurrent()) return null;
  const { games } = payload || {};
  gamesList = sortGamesByLatest((games || []).map(normalizeListedGame)
    .filter(game => typeof game.id === 'string' && game.id.length > 0));
  const prev = gameSelect.value;
  gameSelect.innerHTML = '<option value="">-- 选择对局 --</option>';
  for (const g of gamesList) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = `${g.id.slice(0, 8)} - ${phaseLabel(g.phase)} 回合${g.turnNumber}`;
    gameSelect.appendChild(opt);
  }
  if (prev && [...gameSelect.options].some(o => o.value === prev)) gameSelect.value = prev;
  renderGamePickerMenu();
  if (prev && gameSelect.value !== prev) resetLoadedGame('当前对局已不在线');
  return gamesList;
}

function resetLoadedGame(message = '请选择在线对局') {
  gameLoadVersion++;
  stopFogUnlockPoll();
  pausePlayback();
  importedReplayMeta = null;
  liveFogGame = false;
  fogPublicTerminal = false;
  clearFogLock();
  renderVisionSwitch();
  if (liveSse) liveSse.close();
  liveSse = null;
  pinnedReplayStep = false;
  gameConfig = null;
  playerNames = defaultPlayerNames();
  allEvents = [];
  currentStep = -1;
  hoverCell = null;
  state = createEmptyState();
  boardAnimation.reset();
  boardAnimation.syncState(state, { animate: false });
  buildTimelineMarkers();
  drawBoard();
  resourcesEl.innerHTML = '';
  scorePanelEl.innerHTML = '';
  turnInfoEl.innerHTML = '';
  eventsEl.innerHTML = '';
  detailEl.textContent = '选择对局后使用时间轴回放';
  selDetailEl.textContent = '点击或悬停棋盘查看单位、总部或据点信息';
  cellInfoEl.textContent = '';
  updateControls();
  updateForceAdjudicateButton();
  syncMobileChrome();
  statusEl.textContent = message;
}

async function forceAdjudicateCurrentGame() {
  const id = gameSelect.value;
  const game = gamesList.find(item => item.id === id);
  if (!id || id === 'offline' || game?.phase !== 'active') {
    statusEl.textContent = '请选择进行中的在线对局';
    return;
  }

  const scores = pinnedReplayStep ? {} : (liveAdjudicationScores() || {});
  const standings = Object.entries(scores)
    .filter(([owner]) => state?.players?.[owner]?.status !== 'eliminated')
    .sort(([, a], [, b]) => (b.total ?? 0) - (a.total ?? 0))
    .map(([owner, score], index) => `${index + 1}. ${playerName(owner)}：${score.total ?? 0}`)
    .join('\n');
  const confirmed = await window.UIDialog.confirm({
    title: '确定强制裁决当前对局？',
    message: `裁决后对局立即结束，无法继续行动。\n\n当前排名：\n${standings || '暂无分数，将按当前分数结算'}`,
    confirmText: '强制裁决',
    tone: 'danger',
  });
  if (!confirmed) return;

  forceAdjudicateBtn.disabled = true;
  forceAdjudicateBtn.textContent = '裁决中…';
  try {
    const headers = {};
    const controlToken = localStorage.getItem('autoControlToken') || '';
    if (controlToken) headers['x-control-token'] = controlToken;
    const res = await fetch(`/api/games/${encodeURIComponent(id)}/force-adjudicate`, { method: 'POST', headers });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      statusEl.textContent = body.error || '强制裁决失败';
      return;
    }
    if (gameSelect.value === id && await loadGameState(id, () => gameSelect.value === id) !== false) subscribeSse(id);
    await fetchGameList();
    statusEl.textContent = '对局已按当前分数裁决';
  } finally {
    forceAdjudicateBtn.textContent = '强制裁决';
    updateForceAdjudicateButton();
  }
}

async function deleteCurrentGame() {
  const id = gameSelect.value;
  if (!id || id === 'offline') {
    statusEl.textContent = '请选择在线对局后再删除';
    return;
  }
  const game = gamesList.find(g => g.id === id);
  const phase = phaseLabel(game?.phase) || '未知';
  const turnNumber = game?.turnNumber ?? '未知';
  const ok = await window.UIDialog.confirm({
    title: '删除这局对局？',
    message: `对局 ${id}\n阶段：${phase} · 回合：${turnNumber}\n\n该操作会删除内存与持久化文件中的对局，不能撤销。`,
    confirmText: '删除对局',
    tone: 'danger',
  });
  if (!ok) return;

  const headers = {};
  const controlToken = localStorage.getItem('autoControlToken') || '';
  if (controlToken) headers['x-control-token'] = controlToken;
  const res = await fetch(`/api/games/${encodeURIComponent(id)}`, { method: 'DELETE', headers });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    statusEl.textContent = body.error || '删除失败';
    return;
  }
  gameSelect.value = '';
  resetLoadedGame('对局已删除');
  await fetchGameList();
}

let gameLoadVersion = 0;

/**
 * 观战元数据：匿名 fog 状态的 mode/fog 以 GET /api/games/:id 为准（历史固化 game_start 只有轮号，
 * 新局 game_start 已带 mode 与公开地图）；终局（game_over/result）后匿名即全量，不再要观战令牌；
 * 进行中的对局先匿名取公开响应，确认是迷雾局且本地有令牌时才带 X-Spectator-Token 重取全量。
 */
async function fetchSpectatorMeta(id) {
  let publicRes;
  try { publicRes = await fetch(`/api/games/${id}`); } catch { return { failed: true }; }
  if (!publicRes.ok) return { failed: true };
  const publicData = await publicRes.json().catch(() => null);
  if (!publicData) return { failed: true };
  const fogGame = publicData.config?.mode === 'fog' || publicData.fog?.enabled === true;
  if (!fogGame) return { data: publicData, fogGame: false };
  // 终局公开：迷雾局结束后匿名观者即是全量视角（服务端在 game_over 返回完整单位与事件），
  // 不再要求观战令牌；进行中的对局仍需令牌。
  if (publicData.phase === 'game_over' || publicData.result) {
    return { data: publicData, fogGame: true, locked: false, unauthorized: false };
  }
  // 令牌按对局取：本局没有令牌就锁定，绝不复用其他对局残留的令牌。
  const token = readSpectatorTokenFor(id);
  if (!token) return { data: publicData, fogGame: true, locked: true, unauthorized: false };
  let authed;
  try {
    authed = await fetch(`/api/games/${id}`, { headers: { 'X-Spectator-Token': token } });
  } catch {
    return { data: publicData, fogGame: true, locked: true, unauthorized: false };
  }
  if (authed.status === 401) return { data: publicData, fogGame: true, locked: true, unauthorized: true };
  if (!authed.ok) return { data: publicData, fogGame: true, locked: true, unauthorized: false };
  const full = await authed.json().catch(() => null);
  return { data: full || publicData, fogGame: true, locked: false };
}

// 已打开的锁定观战页要能自己醒过来：慢轮询公开元数据，终局公开后自动解锁。
const FOG_UNLOCK_POLL_MS = 25000;
let fogUnlockPollToken = 0;
let fogUnlockPollTimer = null;

function stopFogUnlockPoll() {
  fogUnlockPollToken += 1;
  if (fogUnlockPollTimer !== null) {
    clearTimeout(fogUnlockPollTimer);
    fogUnlockPollTimer = null;
  }
}

function startFogUnlockPoll(id) {
  stopFogUnlockPoll();
  const token = fogUnlockPollToken;
  const tick = async () => {
    fogUnlockPollTimer = null;
    // 单实例慢轮询：上一轮请求只在响应后才安排下一轮；令牌保证切换对局/解锁后旧 tick 不再生效。
    if (token !== fogUnlockPollToken) return;
    let meta;
    try {
      meta = await fetchSpectatorMeta(id);
    } catch {
      meta = { failed: true };
    }
    if (token !== fogUnlockPollToken) return;
    if (!meta || meta.failed || meta.locked) {
      fogUnlockPollTimer = setTimeout(() => { void tick(); }, FOG_UNLOCK_POLL_MS);
      return;
    }
    // 终局公开：停轮询，走与手动选择对局相同的匿名加载路径，不造特权头。
    stopFogUnlockPoll();
    if (await loadGameState(id, () => gameSelect.value === id) !== false) {
      statusEl.textContent = '对局已结束，已解锁完整回放';
      subscribeSse(id);
    }
  };
  fogUnlockPollTimer = setTimeout(() => { void tick(); }, FOG_UNLOCK_POLL_MS);
}

function setFogLock(message) {
  const el = document.getElementById('fog-lock');
  if (!el) return;
  const messageEl = document.getElementById('fog-lock-message');
  if (messageEl) messageEl.textContent = message;
  el.classList.remove('hidden');
}

function clearFogLock() {
  fogLockedView = false;
  document.getElementById('fog-lock')?.classList.add('hidden');
  // 离开迷雾锁定态 = 换局 / 解锁 / 载入回放：视野代入与状态视野一并归零。
  resetVision();
  visionResolver.reset();
}

/** 迷雾局无令牌：只画公开地图，不用被投影过的半量事件重建棋局。 */
function showFogLocked(data, unauthorized) {
  fogLockedView = true;
  resetVision();
  visionResolver.reset();
  gameConfig = data?.config || null;
  playerNames = defaultPlayerNames();
  for (const [pid, player] of Object.entries(data?.players || {})) {
    if (player?.name) playerNames[pid] = player.name;
  }
  allEvents = [];
  currentStep = -1;
  state = createEmptyState();
  state.map = cloneMapPayload(data?.map || {});
  state.cells = state.map.cells.length
    ? state.map.cells
    : (Array.isArray(data?.cells) ? data.cells.map(cell => ({ ...cell })) : []);
  if (data?.turn) state.turn = { ...state.turn, ...data.turn };
  for (const cp of Array.isArray(data?.controlPoints) ? data.controlPoints : Object.values(data?.controlPoints || {})) {
    if (cp?.id) state.controlPoints.set(cp.id, { ...cp });
  }
  for (const hq of Array.isArray(data?.headquarters) ? data.headquarters : Object.values(data?.headquarters || {})) {
    if (hq?.id) state.headquarters.set(hq.id, { ...hq });
  }
  // 资源与 committed 名单按规范公开：锁定页直接取公开字段展示，不依赖被投影的事件重建。
  state.resources = JSON.parse(JSON.stringify(data?.resources || {}));
  state.plan = { committed: Array.isArray(data?.plan?.committed) ? [...data.plan.committed] : [] };
  if (state.cells.length) computeLayout(state.cells);
  boardAnimation.reset();
  boardAnimation.syncState(state, { animate: false });
  buildTimelineMarkers();
  drawBoard(); renderSidebar(); renderDetail(); updateControls();
  const message = unauthorized ? '观战令牌无效，无法查看迷雾对局。' : '迷雾+同时对局需要观战令牌。';
  setFogLock(message);
  statusEl.textContent = message;
}

async function loadGameState(id, isCurrent = () => true) {
  const version = ++gameLoadVersion;
  stopFogUnlockPoll();
  pausePlayback();
  liveSse?.close();
  liveSse = null;
  importedReplayMeta = null;
  pinnedReplayStep = false;
  const meta = await fetchSpectatorMeta(id);
  if (version !== gameLoadVersion || !isCurrent()) return false;
  liveFogGame = Boolean(meta.fogGame);
  // 终局迷雾局对匿名观者已全量公开：即便本地存着别的局/已失效的令牌也不再发送（陈旧令牌会 401）。
  fogPublicTerminal = Boolean(meta.fogGame && (meta.data?.phase === 'game_over' || meta.data?.result));
  if (meta.fogGame && meta.locked) {
    showFogLocked(meta.data, meta.unauthorized);
    startFogUnlockPoll(id);
    return false;
  }
  clearFogLock();
  // 观战者 / 终局 public 的状态响应带每个座位的当前视野（玩家与进行中 public 视角没有这个字段）。
  // 这里只用赋值（不调新助手）：事件流数组换新后 visionResolver 会自行按数组重置。
  stateVision = meta.fogGame ? (meta.data?.fog?.viewerVision ?? null) : null;
  visionMode = 'all';
  const token = readSpectatorTokenFor(id);
  const headers = meta.fogGame && token && !fogPublicTerminal ? { 'X-Spectator-Token': token } : {};
  const res = await fetch(`/api/games/${id}/events`, { headers });
  const { events } = await res.json();
  if (version !== gameLoadVersion || !isCurrent()) return false;
  gameConfig = null;
  playerNames = defaultPlayerNames();
  currentStep = -1;
  allEvents = events;
  buildTimelineMarkers();
  if (allEvents.length > 0) rebuildToStep(allEvents.length - 1);
  else {
    state = createEmptyState();
    boardAnimation.reset();
    boardAnimation.syncState(state, { animate: false });
    drawBoard(); renderSidebar(); renderDetail(); updateControls();
  }
}

function subscribeSse(id) {
  if (liveSse) liveSse.close();
  const lastSeq = allEvents.at(-1)?.seq ?? 0;
  // EventSource 不能带请求头：进行中的迷雾局靠契约支持的查询参数传令牌；终局公开后不再带。
  // 令牌按当前对局取，切换对局不会把上一局的令牌带过来。
  const token = readSpectatorTokenFor(id);
  const authQuery = liveFogGame && token && !fogPublicTerminal ? `&spectatorToken=${encodeURIComponent(token)}` : '';
  const connection = new EventSource(`/api/games/${id}/events?after=${lastSeq}${authQuery}`);
  liveSse = connection;
  connection.onmessage = e => {
    if (liveSse !== connection) return;
    const ev = JSON.parse(e.data);
    if (ev.seq <= (allEvents.at(-1)?.seq ?? 0)) return;
    // 「跟随最新」在代入视角下指最后一条可见事件：尾部隐藏事件静默应用但不改 UI 位置。
    const stepsBefore = visibleStepsForTimeline();
    const latestStep = stepsBefore ? stepsBefore.at(-1) ?? -1 : allEvents.length - 1;
    const wasAtLatest = currentStep >= latestStep;
    // 在线事件与回放相同：第二个 game_start 不进入 allEvents / 日志 / 导出。
    if (ev.type === 'game_start' && allEvents.some(existing => existing.type === 'game_start')) return;
    allEvents.push(ev);
    if (!pinnedReplayStep && wasAtLatest) stepForward();
    else { renderEventLog(); renderDrawerEventLog(); updateControls(); }
    // stepForward 可能因揭雾事件退出代入态；标记要在视角切换之后再建，避免留下旧视角标记。
    buildTimelineMarkers();
    if (ev.type === 'game_over') forceAdjudicateBtn.disabled = true;
    statusEl.textContent = '实时连接中';
  };
  connection.onerror = () => {
    if (liveSse === connection) statusEl.textContent = 'SSE 断开，自动重连中';
  };
}

function updateHoverFromPoint(p) {
  if (!state || !state.cells?.length) return;
  const h = pixelToHex(p.x, p.y);
  hoverCell = state.cells.some(c => c.q === h.q && c.r === h.r) ? h : null;
  if (!hoverCell) {
    cellInfoEl.textContent = '';
  } else {
    // 与棋盘绘制同口径：代入某玩家视角时，该玩家看不见的敌军不可选中 / 不可悬停（总部位置公开）。
    const ent = entityAt(h.q, h.r);
    const cp = [...(state.controlPoints?.values?.() || [])].find(x => x.q === h.q && x.r === h.r);
    cellInfoEl.textContent = `(${h.q}, ${h.r})${cp ? ` | ${cp.name}` : ''}${ent ? ` | ${UNIT_NAMES[ent.type] || 'HQ'} ${ent.hp}/${ent.maxHp}` : ''}`;
  }
  drawBoard();
  if (hoverCell) {
    const cp = [...(state.controlPoints?.values?.() || [])].find(x => x.q === hoverCell.q && x.r === hoverCell.r);
    renderSelectionInfo(entityAt(hoverCell.q, hoverCell.r), cp);
  }
}

function handleBoardTap(cell) {
  if (!cell || !state) return;
  hoverCell = cell;
  // 点按同样走 entityAt：代入视角下看不见的敌军不出现在选中卡 / 坐标提示里。
  const ent = entityAt(cell.q, cell.r);
  const cp = [...(state.controlPoints?.values?.() || [])].find(x => x.q === cell.q && x.r === cell.r);
  cellInfoEl.textContent = `(${cell.q}, ${cell.r})${cp ? ` | ${cp.name}` : ''}${ent ? ` | ${UNIT_NAMES[ent.type] || 'HQ'} ${ent.hp}/${ent.maxHp}` : ''}`;
  renderSelectionInfo(ent || null, cp || null);
  drawBoard();
  const drawerSel = document.getElementById('drawer-selection');
  if (drawerSel && selDetailEl) drawerSel.innerHTML = selDetailEl.innerHTML;
}

const gesture = {
  pointers: new Map(),
  mode: 'none',
  startX: 0, startY: 0,
  originPanX: 0, originPanY: 0,
  originScale: 1,
  pinchDist: 0,
  moved: false,
};
function pointerList() { return [...gesture.pointers.values()]; }
function dist(a, b) {
  const dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
  return Math.hypot(dx, dy) || 1;
}
function midpoint(a, b) {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
}
function onPointerDown(e) {
  if (!boardViewport || e.target.closest?.('.zoom-controls')) return;
  boardViewport.setPointerCapture?.(e.pointerId);
  gesture.pointers.set(e.pointerId, e);
  gesture.moved = false;
  if (gesture.pointers.size === 1) {
    gesture.mode = 'pan';
    gesture.startX = e.clientX;
    gesture.startY = e.clientY;
    gesture.originPanX = boardPanX;
    gesture.originPanY = boardPanY;
  } else if (gesture.pointers.size >= 2) {
    const [a, b] = pointerList();
    gesture.mode = 'pinch';
    gesture.pinchDist = dist(a, b);
    gesture.originScale = boardScale;
    gesture.originPanX = boardPanX;
    gesture.originPanY = boardPanY;
    const mid = midpoint(a, b);
    gesture.startX = mid.x;
    gesture.startY = mid.y;
  }
  e.preventDefault();
}
function onPointerMove(e) {
  if (!gesture.pointers.has(e.pointerId)) return;
  gesture.pointers.set(e.pointerId, e);
  if (gesture.mode === 'pan' && gesture.pointers.size === 1) {
    const dx = e.clientX - gesture.startX;
    const dy = e.clientY - gesture.startY;
    if (Math.hypot(dx, dy) > TAP_MOVE_THRESHOLD) gesture.moved = true;
    if (gesture.moved) {
      boardPanX = gesture.originPanX + dx;
      boardPanY = gesture.originPanY + dy;
      setBoardTransform();
    }
  } else if (gesture.mode === 'pinch' && gesture.pointers.size >= 2) {
    gesture.moved = true;
    const [a, b] = pointerList();
    const d = dist(a, b);
    const mid = midpoint(a, b);
    const nextScale = clampBoardScale(gesture.originScale * (d / gesture.pinchDist));
    const rect = boardViewport.getBoundingClientRect();
    const vx = mid.x - rect.left;
    const vy = mid.y - rect.top;
    const worldX = (vx - gesture.originPanX) / gesture.originScale;
    const worldY = (vy - gesture.originPanY) / gesture.originScale;
    boardScale = nextScale;
    boardPanX = vx - worldX * boardScale;
    boardPanY = vy - worldY * boardScale;
    setBoardTransform();
  }
  e.preventDefault();
}
function onPointerUp(e) {
  if (!gesture.pointers.has(e.pointerId)) return;
  const wasTap = gesture.mode === 'pan' && !gesture.moved && gesture.pointers.size === 1;
  gesture.pointers.delete(e.pointerId);
  if (wasTap && state) {
    const pt = eventToCanvasPoint(e);
    const h = pixelToHex(pt.x, pt.y);
    const onBoard = state.cells?.some?.(c => c.q === h.q && c.r === h.r);
    handleBoardTap(onBoard ? h : null);
  }
  if (gesture.pointers.size === 0) gesture.mode = 'none';
  else if (gesture.pointers.size === 1) {
    const only = pointerList()[0];
    gesture.mode = 'pan';
    gesture.startX = only.clientX;
    gesture.startY = only.clientY;
    gesture.originPanX = boardPanX;
    gesture.originPanY = boardPanY;
    gesture.moved = true;
  }
}
function onPointerCancel(e) {
  gesture.pointers.delete(e.pointerId);
  if (gesture.pointers.size === 0) gesture.mode = 'none';
}

const gestureTarget = boardViewport || canvas;
gestureTarget.addEventListener('pointerdown', onPointerDown, { passive: false });
gestureTarget.addEventListener('pointermove', onPointerMove, { passive: false });
gestureTarget.addEventListener('pointerup', onPointerUp);
gestureTarget.addEventListener('pointercancel', onPointerCancel);
gestureTarget.addEventListener('contextmenu', e => e.preventDefault());
gestureTarget.addEventListener('wheel', e => {
  e.preventDefault();
  if (!boardViewport) return;
  const rect = boardViewport.getBoundingClientRect();
  const vx = e.clientX - rect.left;
  const vy = e.clientY - rect.top;
  const worldX = (vx - boardPanX) / boardScale;
  const worldY = (vy - boardPanY) / boardScale;
  boardScale = clampBoardScale(boardScale * (e.deltaY < 0 ? 1.1 : 0.9));
  boardPanX = vx - worldX * boardScale;
  boardPanY = vy - worldY * boardScale;
  setBoardTransform();
}, { passive: false });

function renderSelectionInfo(ent, cp) {
  if (!ent && !cp) {
    selDetailEl.innerHTML = '<div class="sel-note">点击棋盘查看单位、指挥部或据点信息</div>';
    const drawerSel = document.getElementById('drawer-selection');
    if (drawerSel) drawerSel.innerHTML = selDetailEl.innerHTML;
    return;
  }
  let html = '';
  if (cp) html += renderControlPointCard(cp);
  if (ent) html += renderEntityCard(ent);
  selDetailEl.innerHTML = html;
  const drawerSel = document.getElementById('drawer-selection');
  if (drawerSel) drawerSel.innerHTML = html;
}

async function renamePlayer(playerId) {
  if (window.EMBEDDED_EVENTS || importedReplayMeta || !gameSelect.value || gameSelect.value === 'offline') {
    statusEl.textContent = importedReplayMeta ? '回放模式下不能改名，请选择在线对局' : '请选择在线对局后再改名';
    return;
  }
  const current = playerName(playerId);
  const next = await window.UIDialog.prompt({
    title: '更改玩家名字',
    message: `当前名字：${current}`,
    value: current,
    confirmText: '保存',
  });
  if (next === null) return;
  const name = next.trim();
  if (!name) {
    statusEl.textContent = '名字不能为空';
    return;
  }
  const headers = { 'Content-Type': 'application/json' };
  const controlToken = localStorage.getItem('autoControlToken') || '';
  if (controlToken) headers['x-control-token'] = controlToken;
  const res = await fetch(`/api/games/${gameSelect.value}/rename`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ playerId, name }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    statusEl.textContent = body.error || '改名失败';
    return;
  }
  statusEl.textContent = '名字已更新';
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
function gameFilename(ext) {
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `tg_0_${date}.${ext}`;
}

function latestGameOverResult() {
  const gameOver = [...allEvents].reverse().find(ev => ev.type === 'game_over');
  if (!gameOver) return state?.result ?? null;
  const p = gameOver.payload || {};
  return { winner: p.winner ?? null, reason: p.reason || 'headquarters_destroyed', scores: p.scores };
}

function replayMapId() {
  const start = allEvents.find(ev => ev.type === 'game_start');
  return start?.payload?.config?.mapId || start?.payload?.config?.id || start?.payload?.map?.id || null;
}

function normalizeVersion(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return `${value}.0.0`;
  if (typeof value !== 'string') return null;
  return /^\d+\.\d+\.\d+$/.test(value) ? value : null;
}

function compareSemver(a, b) {
  const left = normalizeVersion(a);
  const right = normalizeVersion(b);
  if (!left || !right) return NaN;
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (leftParts[i] !== rightParts[i]) return leftParts[i] - rightParts[i];
  }
  return 0;
}

// 重导出旧回放时沿用它的版本戳：事件流与结算分仍是旧口径，改戳新版本会被误判成新规则对局。
// 无戳的旧局按其口径补写该口径的起始版本；实时对局用当前版本。
function replayExportStamp() {
  if (importedReplayMeta?.schemaVersion) return importedReplayMeta.schemaVersion;
  const era = replayScoringEra();
  if (era === 'merit') return MERIT_ADJUDICATION_SCHEMA_VERSION;
  if (era === 'base') return '1.0.0';
  return REPLAY_SCHEMA_VERSION;
}

// 导出的回放不携带观战视野增量：docs/API.md 规定 vision 只出现在观战响应里，
// 归档回放保持旧格式（体积稳定，导入端也不需要按增量重放）。
function replayEventForExport(event) {
  if (!event || typeof event !== 'object' || event.vision === undefined) return event;
  const { vision, ...rest } = event;
  return rest;
}

function buildReplayExport() {
  return {
    format: REPLAY_EXPORT_FORMAT,
    schemaVersion: replayExportStamp(),
    gameId: importedReplayMeta?.gameId || gameSelect.value || 'offline',
    mapId: importedReplayMeta?.mapId || replayMapId(),
    playerNames: importedReplayMeta?.playerNames || playerNames,
    exportedAt: new Date().toISOString(),
    eventCount: allEvents.length,
    finalResult: importedReplayMeta?.finalResult ?? latestGameOverResult(),
    events: allEvents.map(replayEventForExport),
  };
}

function exportJson() {
  downloadFile(gameFilename('json'), JSON.stringify(buildReplayExport(), null, 2), 'application/json');
}

/** 回放里的数值字段必须是真正的有限数；字符串（即使看起来像数字）在导入边界就拒绝。 */
function assertReplayNumber(value, path) {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`回放数值无效: ${path}`);
}

// 回放事件里的座位字段只认 8 个合法座位：未知座位（尤其 __proto__）会让状态重建时的玩家 / 资源表
// 落到 Object.prototype 上，在导入边界直接拒绝。null 合法（如 eliminatedBy 无人可归）。
const REPLAY_SEAT_KEYS = ['owner', 'playerId', 'nextPlayerId', 'nextOwner', 'eliminatedBy'];
function assertReplaySeat(value, path) {
  if (value == null) return;
  if (!PLAYER_IDS.includes(value)) throw new Error(`回放包含未知座位: ${path}`);
}
function assertReplaySeats(events) {
  events.forEach((ev, index) => {
    const payload = ev.payload || {};
    for (const key of REPLAY_SEAT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(payload, key)) assertReplaySeat(payload[key], `events[${index}].payload.${key}`);
    }
    if (ev.type !== 'game_start') return;
    const players = payload.players;
    if (players != null && (typeof players !== 'object' || Array.isArray(players))) {
      throw new Error(`回放玩家数据无效: events[${index}].payload.players`);
    }
    for (const owner of Object.keys(players || {})) {
      assertReplaySeat(owner, `events[${index}].payload.players.${owner}`);
      const record = players[owner];
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new Error(`回放玩家数据无效: events[${index}].payload.players.${owner}`);
      }
    }
    if (payload.units != null && !Array.isArray(payload.units)) {
      throw new Error(`回放单位表无效: events[${index}].payload.units`);
    }
    for (const unit of payload.units ?? []) {
      if (!unit || typeof unit !== 'object' || Array.isArray(unit)) {
        throw new Error(`回放单位数据无效: events[${index}].payload.units[]`);
      }
      assertReplaySeat(unit.owner, `events[${index}].payload.units[].owner`);
    }
    if (payload.controlPoints != null && !Array.isArray(payload.controlPoints)) {
      throw new Error(`回放据点表无效: events[${index}].payload.controlPoints`);
    }
    for (const point of payload.controlPoints ?? []) {
      if (!point || typeof point !== 'object' || Array.isArray(point)) {
        throw new Error(`回放据点数据无效: events[${index}].payload.controlPoints[]`);
      }
    }
    if (payload.headquarters != null && (typeof payload.headquarters !== 'object' || Array.isArray(payload.headquarters))) {
      throw new Error(`回放总部表无效: events[${index}].payload.headquarters`);
    }
    for (const hq of Object.values(payload.headquarters ?? {})) {
      if (!hq || typeof hq !== 'object' || Array.isArray(hq)) {
        throw new Error(`回放总部数据无效: events[${index}].payload.headquarters`);
      }
    }
    if (payload.map != null) {
      if (typeof payload.map !== 'object' || Array.isArray(payload.map) || !Array.isArray(payload.map.cells)) {
        throw new Error(`回放地图数据无效: events[${index}].payload.map`);
      }
      for (const cell of payload.map.cells) {
        if (!cell || typeof cell !== 'object' || Array.isArray(cell)) {
          throw new Error(`回放地图格数据无效: events[${index}].payload.map.cells[]`);
        }
      }
    }
    if (payload.turnOrder != null && !Array.isArray(payload.turnOrder)) {
      throw new Error(`回放行动顺序无效: events[${index}].payload.turnOrder`);
    }
  });
}

function normalizeImportedReplay(data) {
  const events = Array.isArray(data) ? data : data.events;
  const schemaVersion = Array.isArray(data) ? '1.0.0' : data.schemaVersion ?? '1.0.0';
  if (!Array.isArray(data) && data.format && data.format !== REPLAY_EXPORT_FORMAT) {
    throw new Error(`不支持的回放格式: ${data.format}`);
  }
  if (!normalizeVersion(schemaVersion)) throw new Error('回放版本号无效');
  if (compareSemver(schemaVersion, REPLAY_SCHEMA_VERSION) > 0) throw new Error(`回放版本 ${schemaVersion} 高于当前支持版本 ${REPLAY_SCHEMA_VERSION}`);
  if (!Array.isArray(events)) throw new Error('JSON 必须是事件数组或包含 events 数组的回放对象');
  const seenSeq = new Set();
  let previousSeq = null;
  events.forEach((ev, index) => {
    if (!ev || typeof ev !== 'object') throw new Error(`第 ${index + 1} 个事件不是对象`);
    if (typeof ev.seq !== 'number' || !Number.isFinite(ev.seq)) throw new Error(`第 ${index + 1} 个事件缺少有效 seq`);
    if (!Number.isInteger(ev.seq) || ev.seq <= 0) throw new Error(`第 ${index + 1} 个事件的 seq 必须是正整数`);
    if (seenSeq.has(ev.seq) || (previousSeq !== null && ev.seq <= previousSeq)) throw new Error(`第 ${index + 1} 个事件的 seq 重复或乱序`);
    seenSeq.add(ev.seq);
    previousSeq = ev.seq;
    if (typeof ev.type !== 'string' || !ev.type) throw new Error(`第 ${index + 1} 个事件缺少有效 type`);
    if (!ev.payload || typeof ev.payload !== 'object' || Array.isArray(ev.payload)) throw new Error(`第 ${index + 1} 个事件缺少有效 payload`);
  });
  assertReplaySeats(events);
  const starts = events.filter(ev => ev.type === 'game_start');
  if (starts.length > 1) throw new Error('回放包含多个 game_start');
  const start = starts[0];
  if (start && (!start.payload.map || !Array.isArray(start.payload.map.cells) || !start.payload.config || typeof start.payload.config !== 'object')) {
    throw new Error('回放包含不兼容的旧版 game_start 数据');
  }
  // 资源 / 收入字段会直接进资源卡 innerHTML 与下回合收入预估：数值类型在入口校验。
  const resources = start?.payload?.resources;
  if (resources != null) {
    if (typeof resources !== 'object' || Array.isArray(resources)) throw new Error('回放资源数据无效');
    for (const [owner, resource] of Object.entries(resources)) {
      if (!resource || typeof resource !== 'object' || Array.isArray(resource)) throw new Error(`回放资源数据无效: ${owner}`);
      assertReplayNumber(resource.supplies, `resources.${owner}.supplies`);
    }
  }
  const balance = start?.payload?.config?.balance;
  if (balance && typeof balance === 'object' && !Array.isArray(balance)) {
    assertReplayNumber(balance.baseIncome, 'balance.baseIncome');
    assertReplayNumber(balance.controlPointIncome, 'balance.controlPointIncome');
    assertReplayNumber(balance.komi?.supplies, 'balance.komi.supplies');
    for (const [kind, spec] of Object.entries(balance.controlPointTypes || {})) {
      assertReplayNumber(spec?.income, `balance.controlPointTypes.${kind}.income`);
    }
  }
  return {
    format: Array.isArray(data) ? 'legacy-event-array' : data.format || 'legacy-replay-object',
    schemaVersion,
    // 早期导出根本没写版本号，此时不能拿兜底的 1.0.0 当依据去判口径。
    hasSchemaVersion: !Array.isArray(data) && typeof data.schemaVersion === 'string',
    gameId: Array.isArray(data) ? 'offline' : data.gameId,
    mapId: Array.isArray(data) ? null : data.mapId ?? null,
    playerNames: Array.isArray(data) ? null : data.playerNames ?? null,
    finalResult: Array.isArray(data) ? null : data.finalResult ?? null,
    events,
  };
}

function loadImportedReplay(replay) {
  gameLoadVersion++;
  pausePlayback();
  // 导入的回放自带完整事件，不再是锁定页；也不该给这个离线视图挂在线令牌。
  clearFogLock();
  stopFogUnlockPoll();
  liveFogGame = false;
  fogPublicTerminal = false;
  // 回放离线：视野状态归零（只用赋值，不调新助手，保持函数可被单独切出执行）。
  visionMode = 'all';
  stateVision = null;
  // 回放不是在线对局：清掉上次选择，避免改名/删除等管理操作仍发往旧对局。
  gameSelect.value = '';
  importedReplayMeta = {
    gameId: replay.gameId || 'offline',
    mapId: replay.mapId || null,
    playerNames: replay.playerNames || null,
    finalResult: replay.finalResult ?? null,
    schemaVersion: replay.hasSchemaVersion ? replay.schemaVersion : null,
    scoringEra: replay.hasSchemaVersion
      ? scoringEraFromVersion(replay.schemaVersion)
      : scoringEraFromScores(replay.events ?? []),
  };
  allEvents = replay.events;
  pinnedReplayStep = false;
  buildTimelineMarkers();
  if (allEvents.length) rebuildToStep(allEvents.length - 1);
  else {
    state = createEmptyState();
    currentStep = -1;
    boardAnimation.reset();
    boardAnimation.syncState(state, { animate: false });
    drawBoard();
    renderSidebar();
    renderDetail();
    updateControls();
  }
  if (replay.playerNames) playerNames = { ...defaultPlayerNames(), ...replay.playerNames };
  renderSidebar();
  renderDetail();
  if (liveSse) liveSse.close();
  liveSse = null;
  syncGamePickerLabel();
}

function importJson() { importFile.click(); }
importFile.addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      const replay = normalizeImportedReplay(data);
      loadImportedReplay(replay);
      statusEl.textContent = `已导入 ${allEvents.length} 事件`;
    } catch (err) {
      statusEl.textContent = `导入失败: ${window.ErrorText.describe(err)}`;
    } finally {
      importFile.value = '';
    }
  };
  reader.onerror = () => {
    statusEl.textContent = '导入失败: 无法读取文件';
    importFile.value = '';
  };
  reader.readAsText(file);
});

let refreshTimer = null;
let refreshInterval = 5000;
let refreshSession = null;
let refreshInFlight = false;
function scheduleAutoRefresh(delay = refreshInterval) {
  if (!refreshSession || !autoRefreshCb.checked || document.hidden
    || refreshInFlight || refreshTimer !== null) return;
  refreshTimer = setTimeout(autoRefreshTick, delay);
}
async function autoRefreshTick() {
  refreshTimer = null;
  const session = refreshSession;
  if (!session || !autoRefreshCb.checked || document.hidden || refreshInFlight) return;
  session.refreshNow = false;
  refreshInFlight = true;
  const selectedId = gameSelect.value;
  const isCurrent = () => refreshSession === session && autoRefreshCb.checked && !document.hidden;
  try {
    // 用户在慢请求期间选了别局，不让旧列表触发自动跟随覆盖这次选择。
    const games = await fetchGameList(() => isCurrent() && gameSelect.value === selectedId);
    if (!games || !isCurrent()) return;
    if (followLatestCb.checked && games[0] && games[0].id !== gameSelect.value) {
      await selectGame(games[0].id);
    }
  } catch {
    if (isCurrent()) statusEl.textContent = '载入最新对局失败';
  } finally {
    refreshInFlight = false;
    scheduleAutoRefresh(refreshSession?.refreshNow ? 0 : refreshInterval);
  }
}
function stopAutoRefresh() {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = null;
  refreshSession = null;
}
function startAutoRefresh() {
  stopAutoRefresh();
  refreshSession = { refreshNow: false };
  scheduleAutoRefresh();
}
document.addEventListener('visibilitychange', () => {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = null;
  if (!document.hidden && refreshSession) {
    refreshSession.refreshNow = true;
    scheduleAutoRefresh(0);
  }
});
// 页面卸载/切走时停掉终局解锁轮询，避免关页后还在请求。
window.addEventListener('pagehide', stopFogUnlockPoll);

gameSelect.addEventListener('change', async () => {
  await selectGame(gameSelect.value);
});
gamePickerButton?.addEventListener('click', e => { e.stopPropagation(); toggleGamePicker(); });
gamePickerButton?.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    toggleGamePicker();
  }
  if (e.key === 'Escape') closeGamePicker();
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (!gamePicker || !gamePickerButton) return;
    gamePicker.classList.add('open');
    gamePickerButton.setAttribute('aria-expanded', 'true');
    gamePickerMenu?.querySelector('.game-picker-option')?.focus();
  }
});
gamePickerMenu?.addEventListener('click', e => e.stopPropagation());
gamePickerMenu?.addEventListener('keydown', e => e.stopPropagation());
refreshBtn.addEventListener('click', () => fetchGameList());
forceAdjudicateBtn?.addEventListener('click', forceAdjudicateCurrentGame);
deleteGameBtn.addEventListener('click', deleteCurrentGame);
btnStart.addEventListener('click', goToStart);
btnPrevTurn.addEventListener('click', () => { pausePlayback(); prevTurnStart(); });
btnPrev.addEventListener('click', () => { pausePlayback(); stepBackward(); });
btnPlay.addEventListener('click', () => playing ? pausePlayback() : startPlayback());
btnNext.addEventListener('click', () => { pausePlayback(); stepForward(); });
btnNextTurn.addEventListener('click', () => { pausePlayback(); nextTurnStart(); });
btnEnd.addEventListener('click', goToEnd);
timeline.addEventListener('input', () => {
  const slot = Number(timeline.value);
  // 代入视角下时间轴槽位是可见序列下标：映射回真实事件下标，拖不到隐藏步骤。
  const steps = visibleStepsForTimeline();
  const step = steps ? steps[slot] ?? steps.at(-1) ?? -1 : slot;
  pausePlayback();
  pinnedReplayStep = step < (steps ? steps.at(-1) ?? -1 : allEvents.length - 1);
  rebuildToStep(step);
});
btnExportJson.addEventListener('click', exportJson);
btnImport.addEventListener('click', importJson);
autoRefreshCb.addEventListener('change', () => { if (autoRefreshCb.checked) startAutoRefresh(); else stopAutoRefresh(); });
refreshIntervalInput.addEventListener('change', () => {
  refreshInterval = Math.max(1, Math.min(60, Number(refreshIntervalInput.value) || 5)) * 1000;
  if (autoRefreshCb.checked) startAutoRefresh();
});
// mobile: settings open via data-drawer; keep desktop popover path only if present
if (settingsPopover && btnSettings && !btnSettings.dataset.drawer) {
  btnSettings.addEventListener('click', e => {
    e.stopPropagation();
    fillControlTokenSettings();
    settingsPopover.classList.toggle('open');
  });
  document.addEventListener('click', e => {
    if (!settingsPopover.contains(e.target) && e.target !== btnSettings) settingsPopover.classList.remove('open');
  });
}
btnSaveControlToken?.addEventListener('click', saveControlTokenFromSettings);
btnSaveSpectatorToken?.addEventListener('click', saveSpectatorTokenFromSettings);

function fillControlTokenSettings() {
  if (settingsControlToken) {
    try {
      settingsControlToken.value = localStorage.getItem('autoControlToken') || '';
    } catch {
      settingsControlToken.value = '';
    }
  }
  if (settingsSpectatorToken) {
    const id = gameSelect.value;
    settingsSpectatorToken.value = id && id !== 'offline' ? readSpectatorTokenFor(id) : '';
  }
}

function saveControlTokenFromSettings() {
  if (!settingsControlToken) return;
  try {
    localStorage.setItem('autoControlToken', settingsControlToken.value);
    statusEl.textContent = 'Control token 已保存';
  } catch {
    statusEl.textContent = '无法写入本地存储';
  }
}

/** 保存观战令牌后立即用新令牌重载当前对局（迷雾局从锁定页切到全量视角）。 */
async function saveSpectatorTokenFromSettings() {
  if (!settingsSpectatorToken) return;
  const token = settingsSpectatorToken.value.trim();
  const id = gameSelect.value;
  if (!id || id === 'offline') {
    statusEl.textContent = '请先选择一局对局，再保存观战令牌';
    return;
  }
  // 只写当前对局的键：换局后输入框会跟着切换，不会把令牌带到别的对局。
  if (!writeSpectatorTokenFor(id, token)) {
    statusEl.textContent = '无法写入本地存储';
    return;
  }
  statusEl.textContent = token ? '观战令牌已保存（只用于本局）' : '观战令牌已清空';
  if (await loadGameState(id) !== false) subscribeSse(id);
}
document.addEventListener('click', e => { if (gamePicker && !gamePicker.contains(e.target)) closeGamePicker(); });
document.addEventListener('click', e => {
  const target = e.target.closest('[data-rename-player]');
  if (!target) return;
  renamePlayer(target.dataset.renamePlayer);
});
document.addEventListener('keydown', e => {
  // 焦点在表单控件 / 按钮上时不抢快捷键：视野按钮、播放按钮等聚焦时按 Space 应是点击按钮本身。
  if (e.target.closest?.('input, select, textarea, button, a, [role="button"]')) return;
  if (e.key === ' ') { e.preventDefault(); playing ? pausePlayback() : startPlayback(); }
  if (e.key === 'ArrowRight') { e.preventDefault(); pausePlayback(); stepForward(); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); pausePlayback(); stepBackward(); }
});

async function initializeApp() {
  bindVisionSwitch();
  const games = await fetchGameList();
  const params = new URLSearchParams(window.location.search);
  const requestedGameId = params.get('gameId') || params.get('game');
  if (requestedGameId) {
    const game = games.find(item => item.id === requestedGameId);
    if (game) await selectGame(game.id);
    else statusEl.textContent = `未找到对局 ${requestedGameId}`;
  }
  startAutoRefresh();
}

initializeApp();

// mobile chrome drawers
let drawerFocusTrap = null;
const DRAWER_TITLES = { game: '对局', situation: '局势', events: '事件', settings: '设置' };
function openDrawer(name) {
  const drawer = document.getElementById('drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  if (!drawer) return;
  syncMobileChrome();
  if (name === 'settings') fillControlTokenSettings();
  drawer.querySelectorAll('.drawer-panel').forEach(p => p.classList.add('hidden'));
  const panel = document.getElementById(`drawer-panel-${name}`);
  if (panel) panel.classList.remove('hidden');
  const title = document.getElementById('drawer-title');
  if (title) title.textContent = DRAWER_TITLES[name] || name;
  const wasHidden = drawer.classList.contains('hidden');
  const returnFocus = wasHidden ? document.activeElement : null;
  drawer.classList.remove('hidden');
  backdrop?.classList.remove('hidden');
  drawer.setAttribute('aria-hidden', 'false');
  document.body.classList.add('drawer-open');
  if (wasHidden) {
    drawerFocusTrap = window.FocusTrap.activate(drawer, {
      initialFocus: document.getElementById('drawer-close'),
      returnFocus,
      exclude: [backdrop],
      onEscape: () => {
      const input = document.getElementById('drawer-game-filter');
      if (document.activeElement === input && input.value) {
        input.value = '';
        renderDrawerGameList();
        input.focus();
        return false;
      }
      closeDrawer();
    },
    });
  }
}
function closeDrawer() {
  const drawer = document.getElementById('drawer');
  if (!drawer || drawer.classList.contains('hidden')) return;
  drawer.classList.add('hidden');
  document.getElementById('drawer-backdrop')?.classList.add('hidden');
  drawer.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('drawer-open');
  drawerFocusTrap?.();
  drawerFocusTrap = null;
}
function renderDrawerGameList() {
  const list = document.getElementById('drawer-game-list');
  if (!list) return;
  const current = gameSelect?.value || '';
  if (!gamesList.length) {
    list.innerHTML = '<div class="drawer-game-option">暂无对局</div>';
    return;
  }
  const query = document.getElementById('drawer-game-filter')?.value?.trim().toLowerCase() || '';
  const matches = gamesList.filter(g => gameMatches(g, query));
  if (!matches.length) {
    list.innerHTML = '<div class="drawer-game-option">无匹配对局</div>';
    return;
  }
  list.innerHTML = matches.map(g => {
    const id = g.id || g.gameId || '';
    const active = id === current ? ' active' : '';
    return `<button type="button" class="drawer-game-option${active}" data-id="${esc(id)}">
      ${gameBadgesHtml({ ...g, id })}
      ${gamePlayersLineHtml({ ...g, id })}
    </button>`;
  }).join('');
  list.querySelectorAll('.drawer-game-option[data-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      if (!id) return;
      await selectGame(id);
      closeDrawer();
    });
  });
}
document.querySelectorAll('[data-drawer]').forEach(btn => {
  btn.addEventListener('click', () => openDrawer(btn.dataset.drawer));
});
document.getElementById('drawer-close')?.addEventListener('click', closeDrawer);
document.getElementById('drawer-backdrop')?.addEventListener('click', closeDrawer);
// 本局规则速查：观战/回放均可查看该局内嵌配置的规则与数值。
window.RulesSheet?.attach({ triggerEl: document.getElementById('btn-rules'), getConfig: () => gameConfig });
document.getElementById('btn-refresh-list-drawer')?.addEventListener('click', () => refreshBtn?.click());
document.getElementById('drawer-game-filter')?.addEventListener('input', renderDrawerGameList);
// 抽屉筛选框 Esc：先清筛选，再关抽屉（与桌面端筛选框连续 Esc 体验一致）。
document.getElementById('drawer-game-filter')?.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key !== 'Escape') return;
  const input = document.getElementById('drawer-game-filter');
  if (input.value) {
    input.value = '';
    renderDrawerGameList();
    input.focus();
  } else closeDrawer();
});
document.getElementById('btn-delete-drawer')?.addEventListener('click', () => deleteGameBtn?.click());
document.getElementById('btn-export-drawer')?.addEventListener('click', () => btnExportJson?.click());
document.getElementById('btn-import-drawer')?.addEventListener('click', () => btnImport?.click());

// mirror settings between hidden desktop controls and drawer
function bindMirrorCheckbox(src, dst) {
  if (!src || !dst) return;
  dst.checked = src.checked;
  dst.addEventListener('change', () => { src.checked = dst.checked; src.dispatchEvent(new Event('change')); });
  src.addEventListener('change', () => { dst.checked = src.checked; });
}
function bindMirrorNumber(src, dst) {
  if (!src || !dst) return;
  dst.value = src.value;
  dst.addEventListener('change', () => { src.value = dst.value; src.dispatchEvent(new Event('change')); });
  src.addEventListener('change', () => { dst.value = src.value; });
}
bindMirrorCheckbox(autoRefreshCb, document.getElementById('auto-refresh-drawer'));
bindMirrorCheckbox(followLatestCb, document.getElementById('follow-latest-drawer'));
bindMirrorNumber(refreshIntervalInput, document.getElementById('refresh-interval-drawer'));

document.getElementById('btn-zoom-in')?.addEventListener('click', () => {
  if (!boardViewport) return;
  const rect = boardViewport.getBoundingClientRect();
  const vx = rect.width / 2, vy = rect.height / 2;
  const worldX = (vx - boardPanX) / boardScale;
  const worldY = (vy - boardPanY) / boardScale;
  boardScale = clampBoardScale(boardScale * 1.2);
  boardPanX = vx - worldX * boardScale;
  boardPanY = vy - worldY * boardScale;
  setBoardTransform();
});
document.getElementById('btn-zoom-out')?.addEventListener('click', () => {
  if (!boardViewport) return;
  const rect = boardViewport.getBoundingClientRect();
  const vx = rect.width / 2, vy = rect.height / 2;
  const worldX = (vx - boardPanX) / boardScale;
  const worldY = (vy - boardPanY) / boardScale;
  boardScale = clampBoardScale(boardScale / 1.2);
  boardPanX = vx - worldX * boardScale;
  boardPanY = vy - worldY * boardScale;
  setBoardTransform();
});
document.getElementById('btn-zoom-reset')?.addEventListener('click', () => fitBoardToViewport());
window.addEventListener('resize', () => fitBoardToViewport());
