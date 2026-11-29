// src/types.ts
import type { MapConfig } from './config/loader.js';

export const PLAYER_IDS = [
  'player_a', 'player_b', 'player_c', 'player_d',
  'player_e', 'player_f', 'player_g', 'player_h',
] as const;

export type PlayerId = typeof PLAYER_IDS[number];
export type PlayerRecord<T> = Partial<Record<PlayerId, T>>;

/** 玩家名称最大长度；后端入口与前端输入框（public/*.html 的 maxlength）统一使用。 */
export const MAX_PLAYER_NAME_LEN = 50;

/** 把任意输入收敛为合法玩家名；非字符串/空白返回空串，由调用方决定默认值或 400。 */
export function normalizePlayerName(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_PLAYER_NAME_LEN) : '';
}

export function isPlayerId(value: unknown): value is PlayerId {
  return typeof value === 'string' && (PLAYER_IDS as readonly string[]).includes(value);
}

export type UnitType = 'infantry' | 'scout' | 'heavy' | 'ranger' | 'support';
export type GameMode = 'standard' | 'annihilation' | 'simultaneous' | 'royale' | 'fog';

/** 回合机制轴：这些模式下全员并行计划、统一同时结算（plan 队列语义）。 */
export function isSimultaneousMode(mode: GameMode): boolean {
  return mode === 'simultaneous' || mode === 'royale' || mode === 'fog';
}

/** 歼灭规则轴：这些模式下无总部、出生绑据点、炮火缩圈、打光即淘汰（fog 不缩圈）。 */
export function isAnnihilationMode(mode: GameMode): boolean {
  return mode === 'annihilation' || mode === 'royale';
}

/** 战争迷雾轴：只隐藏敌方动态单位，地形/据点/总部公开。 */
export function isFogMode(mode: GameMode): boolean {
  return mode === 'fog';
}
export type GamePhase = 'lobby' | 'active' | 'game_over';
export type PlayerStatus = 'lobby' | 'active' | 'eliminated';
export type GameOverReason =
  | 'last_player_standing'
  | 'turn_limit_score'
  | 'turn_limit_draw'
  | 'mutual_annihilation'
  | 'forced_adjudication_score'
  | 'forced_adjudication_draw';
export type EliminationReason = 'headquarters_destroyed' | 'army_destroyed' | 'artillery_destroyed' | 'host_eliminated';
export type TerrainType = 'plain' | 'water' | 'blocker';
export type ControlPointKind = 'supply' | 'forward_base' | 'repair';

export interface Position {
  q: number;
  r: number;
}

export interface Resources {
  supplies: number;
}

export interface PlayerStats {
  headquartersDamage: number;
  unitsDestroyed: number;
  playersEliminated: number;
  actionPointsUsed: number;
  /** @deprecated 3.6.0 起行动功绩不再产生也不再计分，仅为兼容旧回放/旧存档保留。 */
  actionMerit: number;
  /** 累计击杀敌军单位的造价（按最后一击归属；炮火/环境击杀无归属）。 */
  killValue: number;
  /** 每个整轮结束时持有据点数的累计（流量口径）。 */
  controlHold: number;
  /** controlHold 已累计的整轮数。 */
  controlHoldRounds: number;
}

export interface PlayerState {
  id: PlayerId;
  name: string;
  joinedAt: number;
  status: PlayerStatus;
  spawnSlotId: string | null;
  turnOrder: number | null;
  eliminatedAt: number | null;
  eliminatedBy: PlayerId | null;
  stats: PlayerStats;
  /** Final score captured before this player's army is removed. */
  adjudicationScore?: AdjudicationScore;
}

export interface Unit {
  id: string;
  owner: PlayerId;
  type: UnitType;
  q: number;
  r: number;
  hp: number;
  maxHp: number;
  attack: number;
  defense: number;
  moveRange: number;
  attackRange: number;
  cost: number;
  alive: boolean;
  hasMoved: boolean;
  hasActed: boolean;
  actionSpent: boolean;
  canCapture: boolean;
  healPower?: number;
}

export interface Headquarters {
  id: string;
  owner: PlayerId;
  q: number;
  r: number;
  hp: number;
  maxHp: number;
  defense: number;
  alive: boolean;
}

export interface ControlPoint {
  id: string;
  name: string;
  kind?: ControlPointKind;
  q: number;
  r: number;
  owner: PlayerId | null;
}

export interface MapCell extends Position {
  terrain: TerrainType;
}

export interface ArtilleryState {
  safeRadius: number;
  dangerCells: Position[];
  warningCells: Position[];
  nextShrinkRound: number | null;
}

export interface HexMapState {
  grid: 'hex';
  orientation: 'pointy';
  radius: number;
  terrainCells: MapCell[];
}

export interface TurnState {
  roundNumber: number;
  currentPlayerId: PlayerId | null;
  turnOrder: PlayerId[];
  actedThisRound: PlayerId[];
  phase: GamePhase;
  actionsUsed: number;
  // 旧页面和旧回放仍读取这两个字段，运行时始终与新字段同步。
  turnNumber: number;
  currentOwner: PlayerId | null;
  /**
   * 本轮是否已经结算：值 = 结算后**新**的 roundNumber；null = 本轮尚未结算。
   * 同时回合的强制结算用它做轮次守卫（`resolvedRound === roundNumber` 即拒绝重复结算）；
   * 任何新输入（入队 / 撤回 / 重排 / 提交）都会把它清成 null，等于「解锁下一轮」。
   */
  resolvedRound?: number | null;
  /** 顺序模式 host/skip-turn 的防重复：同一轮里同一个玩家只跳一次（重试不再继续跳过下一个人）。 */
  skipGuard?: { roundNumber: number; players: PlayerId[] } | null;
}

/**
 * 大厅期房主编排的座位表（3.8.8）。缺省 / null = 未编排，开局沿用服务端随机配对与随机先手。
 * 座位与席位 id 是两套概念：席位 id（player_a..h）恒按加入顺序分配且不可变，
 * 座位号只表示「谁坐哪个出生点、按什么顺序处理」。
 */
export interface SeatPlan {
  /** 索引即座位号（0 起）：order[i] 坐 config.layouts[人数][i] 出生点。长度恒等于已加入人数。 */
  order: PlayerId[];
  /**
   * 先手座位号（0 起），**仅 standard / annihilation 有意义**：turnOrder = order 从 firstSeat 循环展开。
   * simultaneous / royale 没有先手（座位序 = 出生点 + 同一步内的结算处理顺序），该字段恒 0。
   */
  firstSeat: number;
}

/** simultaneous 模式下玩家在计划阶段提交的待结算动作。 */
export interface PendingAction {
  id: string;
  type: 'deploy' | 'move' | 'attack' | 'heal' | 'demolish' | 'wait';
  /** deploy */
  unitType?: UnitType;
  fromId?: string;
  /** move / demolish */
  unitId?: string;
  /** attack */
  attackerId?: string;
  /** heal */
  supportId?: string;
  /** deploy / move / attack / heal / demolish 的目标格 */
  q?: number;
  r?: number;
  /** attack / heal 的覆盖形状方向（0-5，正六方向；single 形状为 0） */
  direction?: number;
}

/** simultaneous 模式的计划阶段状态；其他模式恒为 null。 */
export interface PlanState {
  queues: PlayerRecord<PendingAction[]>;
  committed: PlayerId[];
}

/** 迷雾模式：某一观者最后一次确认看见的敌方单位快照（残影）。 */
export interface FogSighting {
  unitId: string;
  owner: PlayerId;
  type: UnitType;
  q: number;
  r: number;
  hp: number;
  maxHp: number;
  /** 最后一次确认看见的规划轮号（结算轮）。 */
  seenRound: number;
}

export interface FogState {
  /** 按玩家隔离的"最后看见"记忆；不得互相可见。 */
  lastSeen: PlayerRecord<Record<string, FogSighting>>;
  /**
   * 迷雾事件观者序号游标（键为 playerId，匿名/公开视角为 'public'）。
   * 4.0.1 起每条新事件在发生时刻递增；旧存档缺这个字段时按事件扫描推导。
   */
  viewSeq?: Record<string, number>;
}

export type EventType =
  | 'player_joined'
  | 'player_left'
  | 'game_start'
  | 'move'
  | 'attack'
  | 'heal'
  | 'unit_death'
  | 'deploy'
  | 'demolish'
  | 'control_point_captured'
  | 'control_point_neutralized'
  | 'control_point_repair'
  | 'income'
  | 'comeback_supply'
  | 'artillery_warning'
  | 'artillery_shrunk'
  | 'artillery_damage'
  | 'reset_actions'
  | 'turn_skipped'
  | 'turn_end'
  | 'round_end'
  | 'round_start'
  | 'round_resolved'
  | 'plan_committed'
  | 'wait'
  | 'action_failed'
  | 'headquarters_destroyed'
  | 'player_eliminated'
  | 'game_over'
  | 'name_rename'
  | 'bot_failed';

export interface GameEvent {
  seq: number;
  type: EventType;
  timestamp: number;
  payload: Record<string, unknown>;
  /**
   * 迷雾局：事件发生时刻按观者固化的投影载荷，键为 playerId 或 'public'（匿名视角）。
   * 值为该观者可见的 payload 副本；null 表示整条事件对该观者隐藏。
   * 非迷雾局不写这两个字段；对外投影必须剥离，不能把固化表回传给客户端。
   */
  fogViews?: Record<string, Record<string, unknown> | null>;
  /** 迷雾局：该事件在各观者事件流中的序号（1 起）；隐藏的观者没有条目。 */
  fogSeqs?: Record<string, number>;
  /**
   * 迷雾局观战视角：事件发生时刻各座位的可见格（"q,r"，已排序），供观战页回放
   * 逐事件还原视野。增量语义：缺省 = 相对上一条带 vision 的事件无变化；
   * 对象 = 只列出视野变化的座位；null = 从此刻起全图可见（揭雾轮/终局）。
   * 只在原始事件上保存；玩家与进行中的公开投影不会携带该字段。
   */
  vision?: Record<string, string[]> | null;
}

/** 已成功动作的幂等回放记录；按（玩家, 键）隔离，每局保留最近 N 条。 */
export interface IdempotencyRecord {
  bodyHash: string;
  response: unknown;
  expiresAt: number;
  /** 记录对应的状态是否已成功落盘；false/缺省时回放会补写一次快照。 */
  persisted?: boolean;
}

export interface AdjudicationScore {
  headquartersDamage: number;
  ownHqHp: number;
  /** 期末当前持有据点数（存量口径）。 */
  controlPoints: number;
  /** 每整轮平均持有据点数（流量口径，= stats.controlHold / controlHoldRounds）。 */
  controlHold: number;
  armyValue: number;
  supplies: number;
  /** 累计击杀敌军单位的造价。 */
  killValue: number;
  total: number;
}

export interface GameRanking {
  playerId: PlayerId;
  rank: number;
  status: PlayerStatus;
  score: AdjudicationScore;
}

export interface GameResult {
  winner: PlayerId | null;
  reason: GameOverReason;
  scores: PlayerRecord<AdjudicationScore>;
  rankings: GameRanking[];
}

export interface AdjudicationWeights {
  enemyHqDamage: number;
  ownHqHp: number;
  controlPoint: number;
  armyValue: number;
  supplies: number;
  /** 每点击杀造价的分数；缺省 0（不计击杀分）。 */
  killValue?: number;
  /**
   * 据点分中"流量"（每轮平均持有）的占比，0..1，缺省 0.7；
   * 其余 (1 - ratio) 按期末当前持有计。
   */
  controlPointFlowRatio?: number;
  /** @deprecated 3.6.0 起不再参与计分（行动功绩已移除），仅为兼容旧地图配置保留。 */
  effectiveActions?: number;
  /** @deprecated effectiveActions 的旧别名，同样不再参与计分。 */
  actionPoints?: number;
}

/** Live adjudication snapshot attached to GET /api/games/:id responses. */
export interface AdjudicationSnapshot {
  /** null = 无回合上限，永不按回合裁定。 */
  maxTurns: number | null;
  weights: AdjudicationWeights;
  scores: PlayerRecord<AdjudicationScore>;
  rankings: GameRanking[];
  /** Highest-scoring living players; falls back to all joined seats in lobby. */
  leaders: PlayerId[];
  /** Score gap from rank-1 total to rank-2 total among the same contender pool. */
  margin: number;
}

export interface GameState {
  id: string;
  mapId: string;
  config: MapConfig;
  /** 大厅创建时间（毫秒时间戳）。旧版持久化档案没有这个字段，读取时按首个事件兜底。 */
  createdAt?: number;
  /** 最后一次成功写操作时间；读请求不续命，供生命周期 GC 使用。 */
  lastActivityAt?: number;
  /**
   * 房主名（大厅列表展示用）。参战建房时取房主席位名，未参战时取创建表单填的名字；
   * 房主之后加入战斗 / 改名会同步到这里。旧版持久化档案没有这个字段。
   */
  hostName?: string;
  phase: GamePhase;
  maxPlayers: number;
  hostToken: string;
  players: PlayerRecord<PlayerState>;
  map: HexMapState;
  cells: MapCell[];
  controlPoints: ControlPoint[];
  headquarters: PlayerRecord<Headquarters>;
  units: Unit[];
  resources: PlayerRecord<Resources>;
  tokens: PlayerRecord<string>;
  playerNames: PlayerRecord<string>;
  turn: TurnState;
  /**
   * 大厅期房主编排的座位表；缺省 / null 时开局走原随机路径（对旧行为零影响）。
   * 旧存档没有这两个字段，读取时由 normalizeLoadedGame 补默认值。
   */
  seatPlan?: SeatPlan | null;
  /** 座位表版本号：每次成功改动 +1，用于并发控制（ifVersion 乐观锁）与前端条件提交。 */
  seatVersion?: number;
  plan: PlanState | null;
  events: GameEvent[];
  /** 最近的成功动作幂等记录（键为“玩家:原始键”）；有界，旧存档缺省为空。 */
  idempotency?: Record<string, IdempotencyRecord>;
  /**
   * 派生索引/缓存的失效版本：每次成功追加事件 +1（少量不发事件的配置变更也会显式 +1）。
   * 旧存档缺省时按 0 处理。不要用它做客户端协议版本（公开 revision 是另一件事）。
   */
  stateVersion?: number;
  winner: PlayerId | null;
  result: GameResult | null;
  artillery: ArtilleryState | null;
  /** 仅 fog 模式初始化；旧档缺省不影响其他模式行为。 */
  fog?: FogState;
  /** 观战令牌哈希（v1:<HMAC>），仅新房有；明文只在建房响应出现一次。 */
  spectatorTokenHash?: string;
  /**
   * 战斗伤害/治疗掷骰的 mulberry32 状态（32 位无符号整数，随每次掷骰步进）。
   * 可 JSON 序列化，重启恢复后掷骰序列延续；对客户端响应必须剥离，
   * 否则玩家可预测后续掷骰。startGame 时由注入的 random 播种；
   * 未走 startGame 的旧构造路径按固定种子惰性初始化（见 engine/random.ts）。
   */
  rngState?: number;
}

export interface ApiError {
  error: string;
  code: ApiErrorCode;
}

export type ApiErrorCode =
  | 'not_your_turn'
  | 'insufficient_supplies'
  | 'out_of_deploy_range'
  | 'cell_occupied'
  | 'invalid_terrain'
  | 'unit_not_found'
  | 'headquarters_not_found'
  | 'target_not_found'
  | 'invalid_move'
  | 'invalid_attack'
  | 'invalid_heal'
  | 'invalid_deploy'
  | 'invalid_token'
  | 'invalid_host_token'
  | 'game_not_found'
  | 'game_already_full'
  | 'game_already_started'
  | 'game_not_started'
  | 'game_over'
  | 'player_eliminated'
  | 'lobby_not_ready'
  | 'unsupported_player_count'
  | 'action_limit_reached'
  | 'attack_limit_reached'
  | 'invalid_demolish'
  | 'invalid_plan_order'
  | 'not_simultaneous_game'
  | 'already_committed'
  | 'bot_not_supported'
  | 'model_not_found'
  | 'invalid_seat_layout'
  | 'seat_conflict'
  /** 本轮已经结算/跳过，等新输入后再来（轮次守卫）。 */
  | 'round_already_resolved'
  | 'lobby_capacity';
