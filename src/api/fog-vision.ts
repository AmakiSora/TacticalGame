// src/api/fog-vision.ts
// 观战视角的「各玩家视野」投影（4.0.4）。
//
// 契约（docs/API.md「各玩家视野叠加」）：
// - 状态接口：仅 spectator / 终局 public 的 `fog.viewerVision: Record<PlayerId, string[]>`
//   （此刻各座位完整可见格；揭雾 / 终局时 null = 全图）。player 视角与进行中 public
//   视角绝不带——玩家不能多拿别人的视野。
// - 事件流 / SSE：仅观战视角（含终局 public）的事件可带 `vision`，语义由引擎在
//   appendEvent 内固化（见 engine/fog.ts recordFogVision）：缺省 = 相对上一条带 vision
//   的事件无变化；对象 = **只列出视野变化的座位**（该座位的完整可见格）；null = 从
//   这一步起全图可见。观战流 / 回放按事件顺序累加即可还原任意时刻的全量视野。
// - 视野一律由服务端计算，客户端只消费、不重算。
//
// 本层只做三件事：把 event.vision 原样提升到线上、剥离内部固化表（fogViews / fogSeqs）、
// 对旧存档（4.0.4 之前、无固化 vision 的事件）按当前状态补一条视野。去重已在引擎完成。
import type { GameEvent, GameState, PlayerId } from '../types.js';
import { visionByPlayer } from '../engine/fog.js';

export type VisionByPlayer = Record<PlayerId, string[]>;
export type EventVision = Partial<VisionByPlayer> | null;

/** 每个已入座玩家此刻的可见格（已排序）；揭雾 / 终局返回 null（全图）。 */
export function viewerVisionFor(game: GameState): VisionByPlayer | null {
  return visionByPlayer(game) as VisionByPlayer | null;
}

/**
 * 观战事件投影：剥离内部固化表（fogViews / fogSeqs），保留引擎固化在 event.vision 上的
 * 增量视野。
 *
 * 旧档补种子：4.0.4 之前写入的局（fogViews 自 4.0.1 就有，vision 4.0.4 才有，所以不能只看
 * fogViews）整局没有任何事件带 vision，这里按**当前状态**给末条补一份，观战客户端才有累加
 * 基准；这类回放的视野只保证最新一步准确。只要局里已有任一事件带 vision（4.0.4+ 局），
 * 缺省就是「相对上一条无变化」，绝不补。
 */
export function projectSpectatorEvent(game: GameState, event: GameEvent, frozen?: boolean): GameEvent {
  const { fogViews, fogSeqs: _fogSeqs, ...rest } = event;
  void _fogSeqs;
  const out: GameEvent = { ...rest, payload: structuredClone(rest.payload) };
  if (out.vision === undefined && game.phase !== 'lobby' && !(frozen ?? hasFrozenVision(game)) && isLastEvent(game, event)) {
    out.vision = visionByPlayer(game) as EventVision;
  }
  return out;
}

/** 该局是否已有引擎固化的 vision（4.0.4+ 写入的局）；整局都没有 = 旧档，读取时补种子。 */
export function hasFrozenVision(game: GameState): boolean {
  return game.events.some(event => event.vision !== undefined);
}

/** 是否该局的最后一条事件：旧档只在末尾补一份当前视野，避免中间事件被回填成「此刻」。 */
function isLastEvent(game: GameState, event: GameEvent): boolean {
  return game.events.at(-1) === event;
}

/** 一段观战历史的投影（状态内嵌 events / 非 SSE 补拉 / SSE 历史帧共用）；旧档判定整段只算一次。 */
export function projectSpectatorEvents(game: GameState, events: GameEvent[]): GameEvent[] {
  const frozen = hasFrozenVision(game);
  return events.map(event => projectSpectatorEvent(game, event, frozen));
}

/** 是否该给这个观者下发各玩家视野：观战视角或终局 public。 */
export function shouldExposeViewerVision(
  kind: 'player' | 'spectator' | 'public',
  publicRevealed: boolean,
): boolean {
  return kind === 'spectator' || (kind === 'public' && publicRevealed);
}
