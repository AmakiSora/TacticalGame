import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { globalEventBus } from '../../src/events/bus.js';
// 算法模块为 ESM .mjs，无类型声明（与 tests/algorithms 的引用方式一致）。
// @ts-expect-error untyped .mjs module
import { loadAlgorithm, ALGORITHM_META, algorithmPlayerCounts, algorithmSupportsRules } from '../../algorithms/registry.mjs';
// @ts-expect-error untyped .mjs module
import * as algorithmUtils from '../../algorithms/lib/game-utils.mjs';
// @ts-expect-error untyped .mjs module
import { validateAlgorithm } from '../../algorithms/lib/interfaces.mjs';
import { attackTarget, healTarget } from '../../src/engine/combat.js';
import { demolishTerrain } from '../../src/engine/demolition.js';
import { endTurn } from '../../src/engine/engine.js';
import { deployUnit } from '../../src/engine/deployment.js';
import { moveUnit } from '../../src/engine/units.js';
import { buildAdjudicationSnapshot } from '../../src/engine/engine.js';
import { commitAndMaybeResolve } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDeployAction, queueDemolishAction, queueHealAction,
  queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import {
  addLobbyPlayer, createInitialGameWithConfig, createLobbyWithConfig,
  initializeLobbyGame, setSeatPlan,
} from '../../src/state/store.js';
import { isFogGame, sanitizeGameForResponse } from '../../src/api/auth.js';
import { getMapConfig, getMapConfigForMode, loadMaps } from '../../src/config/loader.js';
import { seedGameRandom } from '../../src/engine/random.js';
import { generateRandomMapConfig, randomMapModeForId, sanitizeRandomOptions } from '../../src/config/randomMap.js';
import { isGameMode, isSimultaneousTurn, PLAYER_IDS } from '../../src/types.js';
import type { GameMode, GameState, PlayerId, UnitType } from '../../src/types.js';

let game: GameState | null = null;
loadMaps();

/** 快照携带最近的事件尾部：v2.5 观测编码对手上一回合动作需要事件日志，
 * 编码只读最近一个回合，80 条足够覆盖且限制消息体积。
 * v2.8 起 reset 可用 eventTail 覆盖（训练环境不读事件，传 0 省掉序列化）。 */
const DEFAULT_SNAPSHOT_EVENT_TAIL = 80;
let snapshotEventTail = DEFAULT_SNAPSHOT_EVENT_TAIL;

function snapshot(viewer?: PlayerId): unknown {
  if (!game) throw new Error('game is not initialized');
  // 只克隆一次：事件先切尾再随整体克隆，避免此前对全量事件日志的二次 structuredClone。
  // rngState 与线上 REST 序列化（sanitizeGameForResponse）保持一致一并剥离。
  const { tokens: _tokens, hostToken: _hostToken, rngState: _rngState, events, ...rest } = game;
  const body = structuredClone({
    ...rest,
    events: snapshotEventTail > 0 ? events.slice(-snapshotEventTail) : [],
    adjudication: buildAdjudicationSnapshot(game),
  }) as Record<string, unknown>;
  // 同时模式：计划队列是秘密，与 src/api/auth.ts 的 sanitizeGameForResponse 同口径——
  // 传 viewer 只暴露该座位自己的队列（myQueue），committed 名单保持公开；不传 viewer
  // 一律视为无特权，queues 全部剥掉（apply/state/reset 的调用方只读 committed，
  // 不依赖队列内容）。
  if (isSimultaneousTurn(game.config.mode) && body.plan && typeof body.plan === 'object') {
    const plan = body.plan as { queues?: unknown; committed?: unknown };
    const myQueue = viewer && game.plan?.queues[viewer] ? game.plan.queues[viewer] : [];
    const queues: Record<string, unknown> = {};
    if (viewer && myQueue.length > 0) queues[viewer] = structuredClone(myQueue);
    body.plan = { ...plan, queues, myQueue: structuredClone(myQueue) };
  }
  return body;
}

function parseEventTail(value: unknown): number {
  if (value === undefined) return DEFAULT_SNAPSHOT_EVENT_TAIL;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error('eventTail must be a non-negative integer');
  }
  return value;
}

function owner(value: unknown): PlayerId {
  if (typeof value === 'string' && (PLAYER_IDS as readonly string[]).includes(value)) return value as PlayerId;
  throw new Error(`owner must be one of ${PLAYER_IDS.join(', ')}`);
}

function parsePlayerCount(value: unknown): number {
  if (value === undefined) return 2;
  if (value !== 2 && value !== 3) throw new Error('playerCount must be 2 or 3');
  return value;
}

/** reset 的可选 mode：缺省 undefined（地图默认模式），否则必须是五个合法模式名之一。 */
function parseRequestedMode(value: unknown): GameMode | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !isGameMode(value)) {
    throw new Error('mode must be one of standard, annihilation, simultaneous, royale, fog');
  }
  return value;
}

function seededRandom(seed: unknown): () => number {
  const text = String(seed ?? '0');
  let hash = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 3432918353);
    hash = (hash << 13) | (hash >>> 19);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507);
  hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  let state = (hash ^ (hash >>> 16)) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function createMultiplayerGame(mapId: string, config: ReturnType<typeof generateRandomMapConfig>, command: Record<string, unknown>) {
  const playerCount = parsePlayerCount(command.playerCount);
  const players = PLAYER_IDS.slice(0, playerCount);
  const seatOrder = command.seatOrder ?? players;
  if (!Array.isArray(seatOrder) || seatOrder.length !== playerCount
    || new Set(seatOrder).size !== playerCount
    || seatOrder.some(id => !players.includes(id as PlayerId))) {
    throw new Error(`seatOrder must be a permutation of ${players.join(', ')}`);
  }
  const firstSeat = command.firstSeat ?? 0;
  if (!Number.isInteger(firstSeat) || (firstSeat as number) < 0 || (firstSeat as number) >= playerCount) {
    throw new Error(`firstSeat must be an integer in [0, ${playerCount - 1}]`);
  }
  const lobby = createLobbyWithConfig(randomUUID(), mapId, config, {
    maxPlayers: playerCount,
    participate: false,
  });
  for (let i = 0; i < playerCount; i += 1) addLobbyPlayer(lobby);
  setSeatPlan(lobby, seatOrder as PlayerId[], firstSeat as number);
  initializeLobbyGame(lobby, seededRandom(command.gameSeed));
  return lobby;
}

/** 同时模式：动作只入队，不立即执行；end_turn 表示提交本回合计划。 */
function applyPlannedAction(who: PlayerId, type: unknown, action: Record<string, unknown>) {
  if (!game) throw new Error('game is not initialized');
  if (type === 'move') {
    return queueMoveAction(game, who, String(action.unitId), Number(action.q), Number(action.r));
  }
  if (type === 'attack') {
    return queueAttackAction(game, who, String(action.attackerId), Number(action.q), Number(action.r));
  }
  if (type === 'heal') {
    return queueHealAction(game, who, String(action.supportId), Number(action.q), Number(action.r));
  }
  if (type === 'deploy') {
    return queueDeployAction(
      game,
      who,
      String(action.unitType) as UnitType,
      String(action.fromId),
      Number(action.q),
      Number(action.r),
    );
  }
  if (type === 'demolish') {
    return queueDemolishAction(game, who, String(action.unitId), Number(action.q), Number(action.r));
  }
  if (type === 'wait') {
    return queueWaitAction(game, who);
  }
  if (type === 'end_turn') {
    return commitAndMaybeResolve(game, globalEventBus, who);
  }
  throw new Error(`unknown action type: ${String(type)}`);
}

function apply(command: Record<string, unknown>): unknown {
  if (!game) throw new Error('game is not initialized');
  const who = owner(command.owner);
  const action = command.action as Record<string, unknown>;
  const type = action.type;
  let result;
  if (isSimultaneousTurn(game.config.mode)) {
    result = applyPlannedAction(who, type, action);
  } else if (type === 'move') {
    result = moveUnit(game, globalEventBus, who, String(action.unitId), Number(action.q), Number(action.r));
  } else if (type === 'attack') {
    result = attackTarget(game, globalEventBus, who, String(action.attackerId), String(action.targetId));
  } else if (type === 'heal') {
    result = healTarget(game, globalEventBus, who, String(action.supportId), String(action.targetId));
  } else if (type === 'deploy') {
    result = deployUnit(
      game,
      globalEventBus,
      who,
      String(action.unitType) as UnitType,
      String(action.fromId),
      Number(action.q),
      Number(action.r),
    );
  } else if (type === 'demolish') {
    result = demolishTerrain(game, globalEventBus, who, String(action.unitId), Number(action.q), Number(action.r));
  } else if (type === 'end_turn') {
    result = endTurn(game, globalEventBus, who);
  } else {
    throw new Error(`unknown action type: ${String(type)}`);
  }
  if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
  return snapshot();
}

/** 导出供测试直接调用；作为主进程运行时由下方 stdin 循环驱动。 */
export async function handleCommand(command: Record<string, unknown>): Promise<unknown> {
  if (command.cmd === 'reset') {
    snapshotEventTail = parseEventTail(command.eventTail);
    const mapId = typeof command.mapId === 'string' ? command.mapId : 'default';
    const randomMode = randomMapModeForId(mapId);
    const playerCount = parsePlayerCount(command.playerCount);
    // 多模式图的变体（4.1.10 起）：静态图显式传 mode 取该模式的配置；缺省仍是地图默认模式。
    // 传了就必须是合法模式名，不能把写错的值静默当成默认模式跑。
    const requestedMode = parseRequestedMode(command.mode);
    if (randomMode) {
      // 玩法模式由虚拟 id 决定，调用方若另传 random.mode 必须一致。
      const options = sanitizeRandomOptions(command.random);
      if (options.mode && options.mode !== randomMode) {
        throw new Error(`随机图 ${mapId} 对应模式 ${randomMode}，与 random.mode=${options.mode} 不一致`);
      }
      if (requestedMode && requestedMode !== randomMode) {
        throw new Error(`随机图 ${mapId} 对应模式 ${randomMode}，与 mode=${requestedMode} 不一致`);
      }
      const config = generateRandomMapConfig({ ...options, mode: randomMode }, playerCount);
      game = playerCount === 2
        ? createInitialGameWithConfig(randomUUID(), config, mapId)
        : createMultiplayerGame(mapId, config, command);
    } else {
      // 取加载期已套用 modeOverrides 并逐变体校验过的配置；未在 supportedModes 声明的组合由 loader 拒绝。
      const config = requestedMode ? getMapConfigForMode(mapId, requestedMode) : getMapConfig(mapId);
      game = playerCount === 2
        ? createInitialGameWithConfig(randomUUID(), config, mapId)
        : createMultiplayerGame(mapId, config, command);
    }
    if (playerCount === 2 && command.gameSeed !== undefined) {
      // 审计第 73 条：双人构造器（createInitialGame/WithConfig）不播种战斗 RNG，
      // 缺省时所有评估局共用 DEFAULT_RNG_STATE、掷骰序列同源，salt 只影响
      // 随机图布局。调用方传 gameSeed 时在此单独播种；用 'combat:' 命名空间
      // 与布局种子（random.seed）、多人路径的洗牌种子分别派生，互不串扰。
      // 不传 gameSeed（如训练环境 local_env）保持历史行为不变；线上对局
      // 走 initializeLobbyGame 播种，不受此路径影响。
      seedGameRandom(game, seededRandom(`combat:${String(command.gameSeed)}`));
    }
    // apply 通道覆盖五种模式：standard / annihilation 逐动作立即执行（轮界由引擎
    // 结算炮火伤害与淘汰）；simultaneous / royale / fog 动作入队、end_turn 提交并统一结算。
    // 调用方（Python 编排器）与本快照都是服务端同权的全量视角；fog 的按座位投影只发生在
    // decide 通道喂给算法的那一份（见 decideAlgorithmAction）。
    return snapshot();
  }
  if (command.cmd === 'state') return snapshot();
  if (command.cmd === 'apply') return apply(command);
  if (command.cmd === 'decide') return decideAlgorithmAction(command);
  throw new Error(`unknown command: ${String(command.cmd)}`);
}

// decide 通道：让内置算法 AI（algorithms/builtin/*.mjs）作为进程内评估对局的座位。
// 与 REST runner 的差别：这里每次 decide 只返回一个动作交给调用方（evaluate_cross）
// 应用并回传新快照，由 Python 侧驱动回合循环；playTurn 型接口依赖 HTTP 客户端，
// 进程内不支持。
interface DecideCtx {
  owner: PlayerId;
  /** 评估决策种子（审计第 74 条）：evaluate_cross 按 seedPrefix+参与者对+局号+座位+轮号派生；
   * 线上 runner 不传，算法须保留无种子时的旧行为。 */
  decisionSeed?: string;
  /** 由 decisionSeed 播种的 RNG，算法随机源应优先用它而非全局 Math.random。 */
  rng?: () => number;
  /** 算法自报诊断：墙钟截止被截断时置 truncated=true，随 decide 响应回评估记录。 */
  diagnostics: { truncated?: boolean };
}

const algorithmCache = new Map<string, {
  decide: (game: unknown, utils: unknown, ctx?: DecideCtx) => Promise<unknown>;
}>();

async function loadDecideAlgorithm(name: string) {
  const cached = algorithmCache.get(name);
  if (cached) return cached;
  const module = await loadAlgorithm(name);
  validateAlgorithm(module);
  if (typeof module.playTurn === 'function') {
    throw new Error(`algorithm "${name}" implements playTurn(); the in-process decide channel requires decide()`);
  }
  const entry = {
    decide: module.decide as (game: unknown, utils: unknown, ctx?: DecideCtx) => Promise<unknown>,
  };
  algorithmCache.set(name, entry);
  return entry;
}

async function decideAlgorithmAction(command: Record<string, unknown>): Promise<unknown> {
  if (!game) throw new Error('game is not initialized');
  const who = owner(command.owner);
  if (!game.players[who]) throw new Error(`owner is not seated in this game: ${who}`);
  const name = typeof command.algorithm === 'string' ? command.algorithm : '';
  if (!name) throw new Error('decide requires an algorithm name');
  // 注册表声明先展开成规则轴：同一组合的新预设无需修改这里；缺省仍仅 standard。
  const declared = ALGORITHM_META[name]?.modes;
  const modes = Array.isArray(declared) && declared.length ? declared : ['standard'];
  if (!algorithmSupportsRules(name, game.rules ?? game.config.mode)) {
    throw new Error(
      `algorithm "${name}" supports mode(s) [${modes.join(', ')}]; current game mode is "${game.config.mode}"`,
    );
  }
  const playerCount = PLAYER_IDS.filter(id => game!.players[id]).length;
  if (!algorithmPlayerCounts(name).includes(playerCount)) {
    throw new Error(`algorithm "${name}" does not support ${playerCount}-player games`);
  }
  const algorithm = await loadDecideAlgorithm(name);
  // 同时模式没有 currentPlayerId，算法只能从 ctx.owner 得知自己的座位；
  // 快照也按座位做计划保密（只暴露 myQueue）。
  // 迷雾局（4.2.0 起进入竞技场）：算法只能拿到本人座位的服务端玩家投影，与线上
  // GET /api/games/:id 同一个 sanitizeGameForResponse——视野外敌军不在 units 里、事件与
  // 裁决按观者过滤、残影只在 fog.lastSeen；不做投影就等于让算法透视隐藏单位。
  // 非迷雾对局保持原快照路径，输出不变。
  const view = isFogGame(game)
    ? sanitizeGameForResponse(game, { kind: 'player', player: who })
    : snapshot(who);
  // 决策种子（审计第 74 条）：调用方传 decisionSeed 时经 ctx 注入种子与播种
  // RNG，算法随机源自此可复现；不传保持旧行为。diagnostics 供墙钟截止算法
  // 自报截断，decisionMs 为 worker 实测 decide 耗时，两者随响应进评估记录。
  const decisionSeed = typeof command.decisionSeed === 'string' && command.decisionSeed
    ? command.decisionSeed : undefined;
  const diagnostics: DecideCtx['diagnostics'] = {};
  const ctx: DecideCtx = {
    owner: who,
    diagnostics,
    ...(decisionSeed ? { decisionSeed, rng: seededRandom(`decision:${decisionSeed}`) } : {}),
  };
  const startedAt = performance.now();
  const action = await algorithm.decide(view, algorithmUtils, ctx);
  const decisionMs = Math.round((performance.now() - startedAt) * 1000) / 1000;
  const meta = {
    decisionMs,
    truncated: diagnostics.truncated === true,
    ...(decisionSeed ? { decisionSeed } : {}),
  };
  // decide 返回 null 即结束回合（与 algorithms/lib/interfaces.mjs 的适配器语义一致）。
  if (!action) return { endTurn: true, ...meta };
  const { type, payload } = action as { type?: unknown; payload?: unknown };
  if (typeof type !== 'string' || !type) {
    throw new Error(`algorithm "${name}" returned an action without a valid type`);
  }
  return { action: { type, payload: typeof payload === 'object' && payload ? payload : {} }, ...meta };
}

// 仅当作为主进程运行时才监听 stdin（vitest 直接导入 handleCommand 不启动循环）。
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  // decide 是异步的：handle 串行 await 后才写响应，且调用方（Python）本就
  // 一问一答阻塞收线，响应顺序天然与请求顺序一致。
  let chain: Promise<void> = Promise.resolve();
  input.on('line', line => {
    chain = chain.then(async () => {
      try {
        const command = JSON.parse(line) as Record<string, unknown>;
        process.stdout.write(`${JSON.stringify({ ok: true, state: await handleCommand(command) })}\n`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
      }
    });
  });
}
