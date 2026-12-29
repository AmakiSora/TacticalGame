// src/api/arenaEval.ts
//
// AI 竞技场评估控制台后端：让排行榜页面可以直接网页启动/监控/停止
// rl/evaluation/round_robin.py 跑批（RL 模型 × 内置算法混合循环赛），
// 结束后自动重算榜单数据。
// 跑批依赖 rl/.venv 的 Python 与本地 rl/models 模型，属于本地开发功能；镜像按设计只带
// 服务端本体（见 Dockerfile 的 script/ COPY 清单），缺跑批链路时写接口返回 501。
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { authorizeControlRequest } from './controlAuth.js';
import { ALGORITHM_BOTS, refreshRlModels } from './bots.js';
import { algorithmParticipantId, algorithmSupportsRules } from '../../algorithms/registry.mjs';
import { rulesKey } from '../../algorithms/lib/mode-rules.mjs';
import { RANDOM_MAP_MODES } from '../config/randomMap.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..', '..');
const ROUND_ROBIN_SCRIPT = join(PROJECT_ROOT, 'rl', 'evaluation', 'round_robin.py');
const LEADERBOARD_SCRIPT = join(PROJECT_ROOT, 'script', 'generateArenaLeaderboard.mjs');
const ARENA_STATS_SCRIPT = join(PROJECT_ROOT, 'script', 'generateArenaStats.mjs');
const DEFAULT_STATS_FILE = join(PROJECT_ROOT, 'arena', 'matches.jsonl');
const DEFAULT_STATE_FILE = join(PROJECT_ROOT, 'runtime', 'arena-eval-state.json');

/**
 * 评估链路三件套：跑批脚本 + 跑批结束后要 spawn 的榜单/统计脚本。
 * 镜像只带服务端本体，缺件时相关写接口返回 501 说明「本部署不带这套工具」，
 * 而不是让 spawn ENOENT 冒成一个读不懂的 500。
 */
const EVAL_TOOLCHAIN = [ROUND_ROBIN_SCRIPT, LEADERBOARD_SCRIPT, ARENA_STATS_SCRIPT];

// 评估链路已接入全部五种模式：跑批脚本缺省地图池（STANDARD_EVAL_MAPS）与
// round_robin.py 的 DEFAULT_MAPS 保持一致；前四种模式各有自己的静态地图与虚拟随机图
// （`random` / `random-annihilation` / `random-simultaneous` / `random-royale`，见
// `RANDOM_MAP_MODES`），迷雾没有随机图，只有 fog-harbor / fog-paths / fog-crossing 与多模式图
// 的 fog 变体；各模式只纳入注册表声明该模式的算法（RL 模型目前只覆盖顺序模式）。
// 各模式的算法条目：歼灭 random-annihilation / shrinkroll / vortex / crucible / sovereign，
// 歼灭+同时 random-royale / echelon / apex / ark，迷雾+同时 random-fog / fog-scout，
// 各模式均 ≥ 2 个可组批；「少于 2 个参评算法」的启动请求仍会被拦下。
export const STANDARD_EVAL_MAPS = ['random', 'default', 'breach', 'danger-close', 'dual-lanes'] as const;
export const SIMULTANEOUS_EVAL_MAPS = ['standoff', 'molten-throne', 'mistpine', 'longbow-gallery'] as const;

export const EVAL_MODES = [
  { id: 'standard', label: '顺序模式', supported: true },
  { id: 'annihilation', label: '歼灭模式', supported: true },
  { id: 'simultaneous', label: '同时模式', supported: true },
  { id: 'royale', label: '歼灭+同时', supported: true },
  { id: 'fog', label: '迷雾+同时', supported: true },
].map(mode => ({ ...mode, rulesKey: rulesKey(mode.id)! }));

/** 模式展示名；多模式图的变体条目用它做标签后缀（「战壕（歼灭+同时）」）。 */
function modeLabel(mode: string): string {
  return EVAL_MODES.find(item => item.id === mode)?.label ?? mode;
}

/**
 * 已接入三人跑批的模式；与 `rl/evaluation/round_robin.py` 的 `THREE_PLAYER_MODES`
 * 同口径（五种模式均已有三人分榜）。三人局一律不参评 RL 模型。
 */
export const THREE_PLAYER_EVAL_MODES = new Set(['standard', 'annihilation', 'simultaneous', 'royale', 'fog']);

export interface EvalMapInfo {
  id: string;
  label: string;
  mode: string;
  /** 该地图可玩人数；随机图支持 2–8 人。 */
  playerCounts: number[];
  /**
   * 多模式图按非默认模式展开出的变体条目（如 `trench-run` 的歼灭+同时）。
   * 默认模式条目与虚拟随机图不带该字段；目录里同一地图按 (id, mode) 唯一。
   */
  variant?: boolean;
}

/** 同一模式内的展示顺序：虚拟随机图排在最前，其余既有顺序在前，未列出的新地图按 id 追加在后。 */
const MAP_DISPLAY_ORDER = [
  'random', 'random-annihilation', 'random-simultaneous', 'random-royale',
  'default', 'breach', 'danger-close', 'dual-lanes',
  'artillery-zone', 'trench-run',
  'standoff', 'molten-throne', 'mistpine', 'longbow-gallery',
  'snowflake', 'narrow-road', 'mirror-lake',
  'fog-harbor', 'fog-paths', 'fog-crossing',
  'multiplayer-ring', 'whirlpool',
];

/**
 * 虚拟随机图的显示名。与 `public/map-labels.js` 的内置标签保持一致——榜单/玩法统计
 * 直接按地图 id 显示中文名，两处文案不能分叉。
 */
const RANDOM_MAP_LABELS: Record<string, string> = {
  random: '随机图',
  'random-annihilation': '随机图（歼灭）',
  'random-simultaneous': '随机图（同时）',
  'random-royale': '随机图（歼灭+同时）',
};

/** 四种模式各自的虚拟随机图条目（id ↔ 模式的权威映射在 `RANDOM_MAP_MODES`）。 */
function virtualRandomMaps(): EvalMapInfo[] {
  return Object.entries(RANDOM_MAP_MODES).map(([mode, id]) => ({
    id,
    label: RANDOM_MAP_LABELS[id] ?? id,
    mode,
    playerCounts: [2, 3, 4, 5, 6, 7, 8],
  }));
}

/**
 * 控制台展示用地图目录：直接读 maps/*.json，显示名取地图自身的 name，另加四种模式的
 * 虚拟「随机图」。地图文件是唯一事实源——新增或下线地图时控制台自动跟随，不再靠手改
 * 清单（歼灭图 trench-run 就曾因此漏列）。
 *
 * 多模式图（声明 `supportedModes`）按模式展开成多条：默认模式条目沿用地图名，非默认
 * 变体带模式后缀（「战壕（歼灭+同时）」）并排在所属模式地图池的末尾。单模式图与不写
 * `supportedModes` 的旧图仍只有一条。
 */
export function readEvalMaps(mapsDir = join(PROJECT_ROOT, 'maps')): EvalMapInfo[] {
  const maps: EvalMapInfo[] = virtualRandomMaps();
  // 评估/竞技场只接受 EVAL_MODES 里的模式：未接入评估链路的玩法，
  // 对应地图既不能出现在控制台地图池，也不能被当作可跑批目标。
  const evalModeIds = new Set<string>(EVAL_MODES.map(item => item.id));
  try {
    for (const file of readdirSync(mapsDir)) {
      if (!/\.json$/i.test(file)) continue;
      const id = file.replace(/\.json$/i, '');
      let config: Record<string, unknown> | null = null;
      try {
        config = JSON.parse(readFileSync(join(mapsDir, file), 'utf8')) as Record<string, unknown>;
      } catch {
        config = null;
      }
      const name = typeof config?.name === 'string' ? config.name.trim() : '';
      const defaultMode = typeof config?.mode === 'string' && config.mode ? config.mode : 'standard';
      const layouts = (config?.layouts ?? {}) as Record<string, unknown>;
      const declaredCounts = Array.isArray(config?.supportedPlayerCounts)
        ? (config!.supportedPlayerCounts as unknown[]).map(Number).filter(Number.isInteger)
        : [];
      const playerCounts = Object.keys(layouts).map(Number).filter(count => Number.isInteger(count)).sort((a, b) => a - b);
      // 声明表总会含默认模式（加载器硬约束），这里仍兜底并集，坏文件不至于丢掉默认条目。
      const declaredModes = Array.isArray(config?.supportedModes) ? config.supportedModes : [];
      const supported = [...new Set([
        ...declaredModes.filter((mode): mode is string => typeof mode === 'string' && Boolean(mode)),
        defaultMode,
      ])];
      for (const mode of supported) {
        if (!evalModeIds.has(mode)) continue;
        const variant = mode !== defaultMode;
        maps.push({
          id,
          label: variant ? `${name || id}（${modeLabel(mode)}）` : name || id,
          mode,
          playerCounts: playerCounts.length ? playerCounts : (declaredCounts.length ? declaredCounts : [2]),
          ...(variant ? { variant: true } : {}),
        });
      }
    }
  } catch {
    // 地图目录不可读时只剩四种虚拟随机图兜底；与 readMapModes 同向（少列，不误判）。
  }
  const modeRank = (mode: string) => {
    const index = EVAL_MODES.findIndex(item => item.id === mode);
    return index < 0 ? EVAL_MODES.length : index;
  };
  const orderRank = (id: string) => {
    const index = MAP_DISPLAY_ORDER.indexOf(id);
    return index < 0 ? MAP_DISPLAY_ORDER.length : index;
  };
  return maps.sort((a, b) =>
    modeRank(a.mode) - modeRank(b.mode)
    // 同一模式内原生地图（含默认模式条目）保持既有顺序，变体追加在最后。
    || Number(Boolean(a.variant)) - Number(Boolean(b.variant))
    || orderRank(a.id) - orderRank(b.id)
    || a.id.localeCompare(b.id));
}

/** 控制台地图目录（五种模式各自成池），进程启动时按 maps/ 目录生成一次。 */
export const EVAL_MAPS = readEvalMaps();

// 可跑批的地图（五种模式全部接入，故即完整目录）；保留导出名兼容既有调用方。
// 多模式图在目录里有多条，这里只留不重复的 id 清单。
export const KNOWN_MAPS = [...new Set(EVAL_MAPS.map(map => map.id))];

/** 控制台的模式目录：每个模式只带自己的地图，供前端切换与地图/算法联动过滤。 */
export function buildEvalModeCatalog() {
  return EVAL_MODES.map(mode => ({
    ...mode,
    maps: EVAL_MAPS.filter(map => map.mode === mode.id),
    // supported 恒为 true；字段保留给前端"暂不支持"分支的未来扩展。
    reason: mode.supported ? null : '该模式暂不支持跑批',
  }));
}

/** 地图在控制台目录里的显示名（不带变体后缀）；不在目录时回退 id。 */
function mapName(id: string): string {
  return EVAL_MAPS.find(map => map.id === id)?.label ?? id;
}

/** 地图可进竞技场评估的模式（未接入评估链路的模式不列）；目录里没有则为空串。 */
function evaluableModes(id: string): string {
  return [...new Set(EVAL_MAPS.filter(map => map.id === id).map(map => modeLabel(map.mode)))].join(' / ');
}

/**
 * maps/*.json 的 mode 字段（缺省/损坏按 standard）加四种虚拟随机图（`RANDOM_MAP_MODES`），
 * 与 generateArenaLeaderboard.loadMapModes 同规则；「清空旧局」按模式过滤时用它把
 * 对局记录的 map 字段归到模式。目录不可读时只剩虚拟随机图兜底。
 */
export function readMapModes(mapsDir = join(PROJECT_ROOT, 'maps')): Map<string, string> {
  const modes = new Map<string, string>(
    Object.entries(RANDOM_MAP_MODES).map(([mode, id]) => [id, mode]));
  try {
    for (const file of readdirSync(mapsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const config = JSON.parse(readFileSync(join(mapsDir, file), 'utf8'));
        modes.set(file.replace(/\.json$/i, ''), typeof config?.mode === 'string' && config.mode ? config.mode : 'standard');
      } catch {
        modes.set(file.replace(/\.json$/i, ''), 'standard');
      }
    }
  } catch {
    // 地图目录不可读时仅虚拟随机图可用；模式过滤会匹配不到未知地图，属安全方向（少删）。
  }
  return modes;
}

/** 「清空旧局」的范围过滤：各维度取交集，留空 = 该维度不限制。 */
export interface ClearFilter {
  mode?: string | null;
  map?: string | null;
  /**
   * 参与者 id（模型 zip 文件名或 algo_<name>@<version>），匹配任一座位。
   * 模型文件名与带版本的算法 id 精确匹配；不带版本的 algo_<name>（控制台算法下拉的
   * 形式）匹配该算法的全部版本，算法升版后也能清掉留在旧版本 id 上的历史旧局。
   */
  participant?: string | null;
}

/** 记录可声明的模式全集（与榜单解析同口径：有效 record.mode 优先）。 */
const RECORD_MODES = new Set(['standard', 'annihilation', 'simultaneous', 'royale', 'fog']);

/**
 * 对局记录的模式归属（审计 #77）：记录自带的有效 mode 优先，缺失/非法才回退
 * 地图当前默认模式，未知地图按 standard。清空过滤与榜单解析共用同一口径，
 * 多模式地图/地图改版后同一行不再被两边判成不同模式。
 */
export function resolveRecordMode(
  record: { map?: unknown; mode?: unknown } | null | undefined,
  mapModes: Map<string, string>,
): string {
  if (typeof record?.mode === 'string' && RECORD_MODES.has(record.mode)) return record.mode;
  const mapId = typeof record?.map === 'string' ? record.map : 'unknown';
  return mapModes.get(mapId) ?? 'standard';
}

/**
 * 清空旧局的参与者匹配：控制台算法下拉给的是当前命名空间的 `algo_<name>`（不带版本），
 * 而 matches.jsonl 里的算法参与者是 `algo_<name>@<version>`（算法升版后历史对局仍留在
 * 旧版本 id 上）。不带版本的算法过滤项按算法名匹配全部版本，避免下拉选中的算法永远
 * 命中 0 局；带版本的算法 id 与模型文件名仍按原样精确匹配。
 */
function participantMatchesFilter(playerId: unknown, filterId: string): boolean {
  if (typeof playerId !== 'string' || !playerId) return false;
  if (playerId === filterId) return true;
  return filterId.startsWith('algo_') && !filterId.includes('@')
    && playerId.startsWith(`${filterId}@`);
}

/** 清空旧局任务日志里的范围描述（用原始 id，控制台另有带中文名的版本）。 */
function describeClearFilter(filter: ClearFilter): string {
  const parts: string[] = [];
  if (filter.mode) parts.push(`模式=${filter.mode}`);
  if (filter.map) parts.push(`地图=${filter.map}`);
  if (filter.participant) parts.push(`参与者=${filter.participant}`);
  return parts.length ? parts.join(' 且 ') : '全部对局';
}

export type EvalRunStatus = 'idle' | 'running' | 'finished' | 'failed' | 'stopped' | 'interrupted';

/**
 * 控制台的「维护任务」：跑批之外的写操作（重算榜单、清空旧局）也走同一条状态通道，
 * 前端用同一个进度条 + 日志区展示。跑批本身仍由 `EvalRunState` 表示（它有批次进度）。
 */
export type AuxTaskKind = 'regen' | 'clear';
export type AuxTaskStatus = 'running' | 'finished' | 'failed';
export interface AuxTaskState {
  kind: AuxTaskKind;
  /** 面向界面的任务名：重算榜单 / 清空旧局。 */
  label: string;
  status: AuxTaskStatus;
  /** 已完成步骤数与总步骤数（进度条的分子/分母，不是百分比）。 */
  step: number;
  steps: number;
  /** 当前步骤说明，直接显示在进度条下方。 */
  stepLabel: string;
  startedAt: string;
  finishedAt: string | null;
  /** 最近输出行（子脚本 stdout/stderr 原样），供控制台日志区滚动展示。 */
  outputTail: string[];
  /** 任务结果摘要：clear → { removed, total }；regen → { scripts }。 */
  detail: Record<string, unknown> | null;
  error: string | null;
}

const AUX_LABELS: Record<AuxTaskKind, string> = { regen: '重算榜单', clear: '清空旧局' };
const AUX_OUTPUT_LIMIT = 200;

/** 让出事件循环：清空旧局是同步文件操作，分步 yield 才能让状态接口报出中间进度。 */
const yieldTick = () => new Promise<void>(resolve => setImmediate(resolve));

export interface EvalRunParams {
  /**
   * 本批对局模式：显式给出时地图池每张图都必须支持（多模式图取对应变体）；
   * 缺省由地图池的默认模式推断，同一批不允许混模式。
   */
  mode?: string;
  /** 参赛人数；缺省 2。三人走独立 PL 分榜（顺序/歼灭/同时/歼灭+同时各一份），只收注册表声明 3 人的内置算法。 */
  playerCount?: 2 | 3;
  maps: string[];
  /**
   * 参评者过滤：null = 全部可对战模型 + 全部注册算法（round_robin 缺省行为）。
   * 列表项两种写法：`algo:<注册名>` 精确纳入算法；其余按模型文件名子串过滤。
   * 指定列表时未列出的算法不参与。
   */
  participants: string[] | null;
  games: number;
  jobs: number;
  salt: string | null;
  dryRun: boolean;
}

/** 榜单/统计脚本的重算上限。三人 PL 的大样本 superblock bootstrap 是本机 CPU 重活，
 *  1000 次抽样在正式数据上已超过旧 60s 上限；给足时间，避免维护任务被误判失败。 */
const REGEN_SCRIPT_TIMEOUT_MS = 300_000;

/** 把 participants 过滤列表翻译成 round_robin 的 --models / --algorithms 参数。 */
export function buildParticipantArgs(params: EvalRunParams): string[] {
  if (!params.participants) return [];
  const modelFilters: string[] = [];
  const algoNames: string[] = [];
  for (const item of params.participants) {
    if (item.startsWith('algo:')) algoNames.push(item.slice('algo:'.length));
    else modelFilters.push(item);
  }
  const args: string[] = [];
  if (modelFilters.length) {
    args.push('--models', modelFilters.join(','));
  } else if (params.playerCount === 3 || (params.mode ?? 'standard') === 'standard') {
    // 顺序模式下「不传 --models」的语义是「全部模型」：只勾算法时必须显式传 none，
    // 否则 19 个模型会被一起拉进跑批（whirlpool 这种只跑算法对算法的图尤其要避免）。
    // 三人局不参评模型（round_robin 收到 --models 会直接拒绝），同样显式 none。
    args.push('--models', 'none');
  }
  args.push('--algorithms', algoNames.length ? algoNames.join(',') : 'none');
  return args;
}

interface EvalRunState {
  status: EvalRunStatus;
  params: EvalRunParams | null;
  pid: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  /** 启动时 matches.jsonl 已有局数，status 里用差值报"本次新增"。 */
  baselineGames: number;
  batchesDone: number;
  batchesTotal: number | null;
  plannedGames: number | null;
  outputTail: string[];
  notes: string[];
}

function freshState(): EvalRunState {
  return {
    status: 'idle', params: null, pid: null, startedAt: null, finishedAt: null,
    exitCode: null, baselineGames: 0, batchesDone: 0, batchesTotal: null,
    plannedGames: null, outputTail: [], notes: [],
  };
}

/** round_robin 计划行：`任务：12 个对战批次，待跑 48 局（已完成 0 局直接跳过）。` */
export function parsePlannedBatches(line: string): { total: number; games: number } | null {
  const match = line.match(/任务：(\d+) 个对战批次，待跑 (\d+) 局/);
  return match ? { total: Number(match[1]), games: Number(match[2]) } : null;
}

/** 每批完成行：`[3/12] OK a vs b @ map（2 局 / 1m30s，0.2 局/s 或 25s/局）| 剩余约 5m00s`
 * （OK 后实为两个空格，label 需 trim。round_robin 另透传 `  [label] 第 n/N 局完成（…）`
 * 形式的逐局进度行：只进 outputTail 供展示，不参与解析）。 */
export function parseProgressLine(line: string): { done: number; total: number; ok: boolean; label: string } | null {
  const match = line.match(/^\[(\d+)\/(\d+)\] (OK|FAIL) (.+)$/);
  if (!match) return null;
  return { done: Number(match[1]), total: Number(match[2]), ok: match[3] === 'OK', label: match[4].trim() };
}

/** 总结行：`完成批次 12/12，新增 24 局，失败 0 批，总用时 5m30s（0.1 局/s）。` */
export function parseSummaryLine(line: string): { done: number; total: number; games: number; failed: number } | null {
  const match = line.match(/完成批次 (\d+)\/(\d+)，新增 (\d+) 局，失败 (\d+) 批/);
  if (!match) return null;
  return { done: Number(match[1]), total: Number(match[2]), games: Number(match[3]), failed: Number(match[4]) };
}

/** 统计累积 JSONL 的非空行数；文件缺失或不可读按 0 处理。 */
export function countJsonlGames(file: string): number {
  try {
    let count = 0;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (line.trim()) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

function resolvePythonPath(): string {
  if (process.env.RL_PYTHON) return process.env.RL_PYTHON;
  const venvPython = join(PROJECT_ROOT, 'rl', '.venv', 'Scripts', 'python.exe');
  if (existsSync(venvPython)) return venvPython;
  return 'python';
}

type Spawner = (cmd: string, args: string[], cwd: string) => ChildProcess | null;

/**
 * arena 子进程环境白名单（审计 #12 残留）：跑批/重算子进程只拿运行必需变量，
 * 绝不继承 AUTO_CONTROL_TOKEN / METRICS_TOKEN / TACTICAL_GAME_TOKEN_PEPPER 等密钥——
 * 模型反序列化或算法依赖被攻陷时不能顺手带走控制令牌。
 */
const ARENA_CHILD_ENV_KEYS = [
  'PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR',
  'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'PYTHONPATH', 'VIRTUAL_ENV', 'RL_PYTHON',
  'CUDA_VISIBLE_DEVICES', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS',
] as const;

export function arenaChildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ARENA_CHILD_ENV_KEYS) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  return env;
}

/**
 * 终止子进程树（审计 #27）：POSIX 下子进程以新进程组启动（detached），
 * 对负 pid 发信号整组终止，round_robin 的 evaluate_cross/torch 后代一并带走；
 * 组信号失败（进程已退出/假进程）回退 child.kill。Windows 由调用方走 taskkill。
 */
export function killChildTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // 进程组不存在（已退出或非组长）：回退直属 kill。
    }
  }
  try { child.kill(signal); } catch { /* 进程可能已退出 */ }
}

export interface ArenaEvalDeps {
  /** 测试注入点：覆盖进程启动。 */
  spawner?: Spawner;
  statsFile?: string;
  stateFile?: string;
  roundRobinScript?: string;
  leaderboardScript?: string;
  statsScript?: string;
  pythonPath?: string;
  /** 评估链路是否随本进程携带；默认按 EVAL_TOOLCHAIN 是否齐备判定，测试可注入。 */
  evalToolchainAvailable?: boolean;
  now?: () => Date;
  /** SIGTERM 后升级 SIGKILL 的等待毫秒数；默认 10s，测试可调短。 */
  escalateMs?: number;
}

const defaultSpawner: Spawner = (cmd, args, cwd) => {
  if (process.env.VITEST) return null;
  return spawn(cmd, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // POSIX 新进程组：/stop 与关闭时整组终止，不留 evaluate_cross/torch 孤儿（审计 #27）。
    detached: process.platform !== 'win32',
    env: arenaChildEnv(),
  });
};

const OUTPUT_TAIL_LIMIT = 120;

/**
 * 并发任务数上限。每个任务是一个独立的 evaluate_cross.py（外加它自己 spawn 的 node 引擎
 * 与 torch 模型推理），不是线程；16 是产品层保护上限，实际可达并发受物理核数与内存约束
 * （round_robin.py 的 `--jobs` 本身不设上限，建议 ≤ 物理核数-2）。
 */
export const MAX_EVAL_JOBS = 16;

export class EvalRunner {
  private readonly spawner: Spawner;
  private readonly statsFile: string;
  private readonly stateFile: string;
  private readonly roundRobinScript: string;
  private readonly leaderboardScript: string;
  private readonly statsScript: string;
  private readonly pythonPath: string;
  private readonly now: () => Date;
  private readonly escalateMs: number;

  private state: EvalRunState = freshState();
  private child: ChildProcess | null = null;
  private stopping = false;
  private disposing = false;
  private gamesCache: { mtimeMs: number; size: number; count: number } | null = null;
  /** 维护任务（重算榜单 / 清空旧局）的最近一次状态；只留内存，重启后自然清空。 */
  private aux: AuxTaskState | null = null;
  /** 维护任务当前子进程（重算脚本），服务器关闭时一并终止。 */
  private auxChild: ChildProcess | null = null;
  /** 同一时刻只跑一个重算；重复点按钮的请求加入同一个 Promise，不重复 spawn。 */
  private regenPromise: Promise<{ ok: boolean; code: number | null; output: string[] }> | null = null;
  /** 重算进行中又收到重算请求（如下一批跑批结束）：置 dirty，当前轮结束后补跑一次（审计 #26）。 */
  private regenDirty = false;
  /** 操作者显式清空后，下一次重算放行 --allow-incomplete（生成空榜）；消费一次即清。 */
  private regenAllowIncompleteOnce = false;

  constructor(deps: ArenaEvalDeps = {}) {
    this.spawner = deps.spawner ?? defaultSpawner;
    this.statsFile = deps.statsFile ?? DEFAULT_STATS_FILE;
    this.stateFile = deps.stateFile ?? DEFAULT_STATE_FILE;
    this.roundRobinScript = deps.roundRobinScript ?? ROUND_ROBIN_SCRIPT;
    this.leaderboardScript = deps.leaderboardScript ?? LEADERBOARD_SCRIPT;
    this.statsScript = deps.statsScript ?? ARENA_STATS_SCRIPT;
    this.pythonPath = deps.pythonPath ?? resolvePythonPath();
    this.now = deps.now ?? (() => new Date());
    this.escalateMs = deps.escalateMs ?? 10_000;
  }

  /** 服务器重启后恢复磁盘状态：上次还在跑的标记为 interrupted，其余原样展示。 */
  restoreFromDisk(): void {
    try {
      const saved = JSON.parse(readFileSync(this.stateFile, 'utf8')) as EvalRunState;
      if (saved && typeof saved === 'object' && saved.status) {
        this.state = { ...freshState(), ...saved, outputTail: saved.outputTail ?? [], notes: saved.notes ?? [] };
        if (this.state.status === 'running') {
          this.state.status = 'interrupted';
          this.state.finishedAt = this.now().toISOString();
          this.pushNote('服务器重启，原跑批进程已脱离监控；同参数重跑可断点续跑（固定 --salt 才会跳过已有局数）。');
          this.persist();
        }
      }
    } catch {
      // 没有历史状态文件是常态，忽略。
    }
  }

  private pushNote(note: string): void {
    this.state.notes.push(note);
    if (this.state.notes.length > 10) this.state.notes.shift();
  }

  private pushOutput(line: string): void {
    this.state.outputTail.push(line);
    if (this.state.outputTail.length > OUTPUT_TAIL_LIMIT) this.state.outputTail.shift();
  }

  /** 维护任务是否有子进程在跑（路由用它拒绝并发写操作）。 */
  get isAuxRunning(): boolean {
    return this.aux?.status === 'running';
  }

  /**
   * 统一任务互斥（审计 #26）：eval / regen / clear 同一时刻只允许一个在跑，
   * 任一入口抢占失败直接抛错（路由层预检转 409）。此前 start 不查 aux、
   * regen 不查 eval，清空 yield 期间启动跑批会让新追加行被旧快照覆写丢失。
   */
  private assertTaskSlot(kind: 'eval' | AuxTaskKind): void {
    if (kind !== 'eval' && this.isRunning) throw new Error('eval run already in progress');
    if (this.isAuxRunning) throw new Error(`aux task already running: ${this.aux!.kind}`);
  }

  /** 维护任务快照：输出尾只回最近 40 行，避免状态响应随日志无限增长。 */
  auxTaskSnapshot(): AuxTaskState | null {
    return this.aux ? { ...this.aux, outputTail: this.aux.outputTail.slice(-40) } : null;
  }

  private beginAux(kind: AuxTaskKind, steps: number, stepLabel: string): AuxTaskState {
    this.aux = {
      kind,
      label: AUX_LABELS[kind],
      status: 'running',
      step: 0,
      steps,
      stepLabel,
      startedAt: this.now().toISOString(),
      finishedAt: null,
      outputTail: [],
      detail: null,
      error: null,
    };
    return this.aux;
  }

  private auxLog(line: string): void {
    if (!this.aux || !line) return;
    this.aux.outputTail.push(line);
    if (this.aux.outputTail.length > AUX_OUTPUT_LIMIT) this.aux.outputTail.shift();
  }

  private auxStep(step: number, stepLabel: string): void {
    if (!this.aux) return;
    this.aux.step = Math.max(0, Math.min(step, this.aux.steps));
    this.aux.stepLabel = stepLabel;
  }

  private finishAux(status: 'finished' | 'failed', detail: Record<string, unknown> | null, error: string | null = null): void {
    if (!this.aux) return;
    this.aux.status = status;
    this.aux.finishedAt = this.now().toISOString();
    this.aux.detail = detail;
    this.aux.error = error;
    if (status === 'finished') this.aux.step = this.aux.steps;
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true });
      writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
    } catch {
      // 状态持久化失败不阻断跑批本身。
    }
  }

  /** 局数统计按 mtime+size 缓存：status 是公开接口、页面每 3s 轮询，不能每次全量读 JSONL。 */
  private countGames(): number {
    try {
      const stat = statSync(this.statsFile);
      const cached = this.gamesCache;
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.count;
      const count = countJsonlGames(this.statsFile);
      this.gamesCache = { mtimeMs: stat.mtimeMs, size: stat.size, count };
      return count;
    } catch {
      this.gamesCache = null;
      return 0;
    }
  }

  /**
   * 清空累积对局：按（模式 ∧ 地图 ∧ 参与者）命中的行直接删除，其余行原样保留
   * （matches.jsonl 只留在跑批机器、不入 git，删掉的行需自行备份才能找回）。round_robin 的
   * 补跑计划按「(地图, 参与者对) 已累积局数」算差额且与盐无关——旧局把目标局数
   * 占满后新批次会提示「无需补跑」，清空（全部或定向）即可让带决策计时的新对局
   * 重新累积。dryRun 只统计不动文件。
   */
  clearMatches(filter: ClearFilter = {}, dryRun = false): { removed: number; total: number } {
    if (!dryRun) this.assertTaskSlot('clear');
    else if (this.isRunning) throw new Error('eval run already in progress');
    const { removed, staying, total } = this.partitionMatches(filter);
    if (dryRun || !removed.length) {
      return { removed: removed.length, total };
    }
    // 先写临时文件再原子改名，避免写一半时被读侧（status 局数统计/重算脚本）看到残缺。
    const tmpFile = `${this.statsFile}.tmp`;
    writeFileSync(tmpFile, staying.join('\n'), 'utf8');
    renameSync(tmpFile, this.statsFile);
    this.gamesCache = null;
    // 仅当清空后确实没有对局时才放行一次空榜重算；部分清空不应降级生成。
    this.regenAllowIncompleteOnce = this.countGames() === 0;
    this.pushNote(`已删除 ${removed.length}/${total} 局旧对局；新跑批将从零累积（带决策计时）。`);
    this.persist();
    return { removed: removed.length, total };
  }

  /** 按（模式 ∧ 地图 ∧ 参与者）把 JSONL 行分成 [待删除, 保留] 两组；解析失败的行一律保留。 */
  private partitionMatches(filter: ClearFilter): { removed: string[]; staying: string[]; total: number } {
    const removed: string[] = [];
    const staying: string[] = [];
    let total = 0;
    if (!existsSync(this.statsFile)) return { removed, staying, total };
    const mapModes = filter.mode ? readMapModes() : null;
    for (const line of readFileSync(this.statsFile, 'utf8').split('\n')) {
      if (!line.trim()) { staying.push(line); continue; }
      let record: any;
      try {
        record = JSON.parse(line);
      } catch {
        staying.push(line);
        continue;
      }
      total += 1;
      const players = record?.players;
      const mapId = typeof record?.map === 'string' ? record.map : 'unknown';
      const hitMode = !filter.mode || resolveRecordMode(record, mapModes!) === filter.mode;
      const hitMap = !filter.map || mapId === filter.map;
      const hitParticipant = !filter.participant || (
        players && typeof players === 'object'
        && Object.values(players).some(playerId => participantMatchesFilter(playerId, filter.participant!)));
      (hitMode && hitMap && hitParticipant ? removed : staying).push(line);
    }
    return { removed, staying, total };
  }

  get isRunning(): boolean {
    return this.state.status === 'running' && this.child !== null;
  }

  start(params: EvalRunParams): void {
    if (this.isRunning) throw new Error('eval run already in progress');
    this.assertTaskSlot('eval');
    const args = [
      this.roundRobinScript,
      '--mode', params.mode ?? 'standard',
      '--player-count', String(params.playerCount ?? 2),
      '--maps', params.maps.join(','),
      '--games', String(params.games),
      '--jobs', String(params.jobs),
    ];
    if (params.participants?.length) args.push(...buildParticipantArgs(params));
    if (params.salt) args.push('--salt', params.salt);
    if (params.dryRun) args.push('--dry-run');

    this.state = {
      ...freshState(),
      status: 'running',
      params,
      startedAt: this.now().toISOString(),
      baselineGames: this.countGames(),
      notes: this.state.notes,
    };
    this.stopping = false;
    // 新跑批会重新产生数据；之前清空留下的一次性空榜豁免必须作废，自动重算也不得继承。
    this.regenAllowIncompleteOnce = false;
    this.pushOutput(`$ ${this.pythonPath} ${args.join(' ')}`);

    const child = this.spawner(this.pythonPath, args, PROJECT_ROOT);
    if (!child) {
      // 启动失败也要落盘收尾，否则状态停在 running，页面会一直显示"运行中"。
      this.pushNote(`无法启动 Python 进程（${this.pythonPath}），请确认 rl/.venv 已安装。`);
      this.finishRun('failed', null);
      throw new Error(`无法启动 Python 进程（${this.pythonPath}）；请确认 rl/.venv 已安装。`);
    }
    this.child = child;
    this.state.pid = child.pid ?? null;
    this.persist();

    createInterface({ input: child.stdout! }).on('line', line => this.onOutput(line));
    createInterface({ input: child.stderr! }).on('line', line => this.onOutput(`[stderr] ${line}`));
    child.on('error', err => {
      this.pushOutput(`[错误] ${err.message}`);
      this.finishRun('failed', null);
    });
    child.on('exit', (code, signal) => {
      this.pushOutput(signal ? `[进程退出] signal=${signal}` : `[进程退出] code=${code}`);
      const finalStatus: EvalRunStatus = this.disposing ? 'interrupted'
        : this.stopping ? 'stopped'
        : code === 0 ? 'finished' : 'failed';
      if (!this.disposing && !this.stopping) {
        this.pushNote(finalStatus === 'finished' ? '跑批正常结束。' : '跑批异常退出，详见输出；把种子盐填成本次的值后重跑可断点续跑（只补差额）。');
      }
      this.finishRun(finalStatus, code);
      if (this.disposing || this.stopping) return;
      if (!params.dryRun && (finalStatus === 'finished' || finalStatus === 'failed')) {
        // 重算有结果后再记 note，成功/失败文案才准确。
        void this.regenLeaderboard().then(result => {
          this.pushNote(result.ok ? '已自动重算榜单数据。' : '榜单重算失败，可在页面点「重算榜单」重试。');
          this.persist();
        });
      }
    });
  }

  private onOutput(line: string): void {
    if (!line.trim()) return;
    this.pushOutput(line);
    const planned = parsePlannedBatches(line);
    if (planned) {
      this.state.batchesTotal = planned.total;
      this.state.plannedGames = planned.games;
      this.persist();
      return;
    }
    const progress = parseProgressLine(line);
    if (progress) {
      this.state.batchesDone = progress.done;
      this.state.batchesTotal = progress.total;
      this.persist();
      return;
    }
    if (parseSummaryLine(line)) this.persist();
  }

  private finishRun(status: EvalRunStatus, exitCode: number | null): void {
    this.child = null;
    this.state.status = status;
    this.state.exitCode = exitCode;
    this.state.finishedAt = this.now().toISOString();
    this.persist();
  }

  /**
   * 停止当前跑批并终止整棵进程树（审计 #27）：Windows 用 taskkill /T，
   * 失败（spawn 错误或非零退出）回退 child.kill；POSIX 对进程组发 SIGTERM，
   * 超时升级 SIGKILL，evaluate_cross/torch 后代不留孤儿继续写 matches.jsonl。
   */
  stop(): boolean {
    if (!this.isRunning || !this.child) return false;
    this.stopping = true;
    // 定时器和回调异步触发时 this.child 可能已指向新一轮跑批，必须先捕获本次要停的进程。
    const child = this.child;
    if (process.platform === 'win32' && child.pid) {
      // round_robin 下面挂着 evaluate_cross 子进程与 npx tsx 引擎进程，必须整树终止。
      const taskkill = this.spawner('taskkill', ['/PID', String(child.pid), '/T', '/F'], PROJECT_ROOT);
      if (taskkill) {
        taskkill.on('error', () => child.kill());
        taskkill.on('exit', code => { if (code !== 0) child.kill(); });
      } else {
        child.kill();
      }
    } else {
      killChildTree(child, 'SIGTERM');
      const escalate = setTimeout(() => killChildTree(child, 'SIGKILL'), this.escalateMs);
      escalate.unref();
    }
    return true;
  }

  /**
   * 依次重算榜单与玩法统计数据（先榜单后统计：统计脚本会合并榜单评分）。
   * 同时只跑一份：重复调用返回同一个 Promise，不重复 spawn；进度与日志写进维护任务状态。
   */
  regenLeaderboard(): Promise<{ ok: boolean; code: number | null; output: string[] }> {
    if (this.regenPromise) {
      // 已有重算在跑：不重复 spawn，但标记 dirty，当前轮结束后补跑一次，
      // 后一批跑批的结果不会被漏掉（审计 #26）。返回同一 Promise，resolve 时已含补跑。
      this.regenDirty = true;
      return this.regenPromise;
    }
    this.assertTaskSlot('regen');
    const promise = (async () => {
      let result = await this.runRegenTask();
      while (this.regenDirty) {
        this.regenDirty = false;
        result = await this.runRegenTask();
      }
      return result;
    })();
    this.regenPromise = promise;
    void promise.finally(() => { this.regenPromise = null; }).catch(() => { /* 只为清理引用，失败已落在任务状态里 */ });
    return promise;
  }

  private async runRegenTask(): Promise<{ ok: boolean; code: number | null; output: string[] }> {
    // 只有“显式清空后、文件仍为空”的第一次重算放行 --allow-incomplete；
    // 一旦有了新数据、或启动过新跑批，豁免立即失效，自动重算也绝不继承。
    const allowIncomplete = this.regenAllowIncompleteOnce && this.countGames() === 0;
    this.regenAllowIncompleteOnce = false;
    const output: string[] = [];
    this.beginAux('regen', 2, '生成榜单数据（generateArenaLeaderboard）');
    this.auxLog('$ npm run arena-leaderboard（script/generateArenaLeaderboard.mjs）');
    const scripts: Array<{ script: string; label: string }> = [
      { script: this.leaderboardScript, label: '榜单' },
      { script: this.statsScript, label: '玩法统计' },
    ];
    for (const [index, item] of scripts.entries()) {
      this.auxStep(index, `生成${item.label}数据（${basename(item.script)}）`);
      this.auxLog(`$ node ${item.script}${allowIncomplete ? ' --allow-incomplete' : ''}`);
      const result = await this.runRegenScript(item.script, output, line => this.auxLog(line), allowIncomplete);
      if (!result.ok) {
        this.auxLog(`${item.label}脚本失败（退出码 ${result.code ?? '未知'}）`);
        this.finishAux('failed', { script: item.script }, `${item.label}脚本失败（退出码 ${result.code ?? '未知'}）`);
        return { ok: false, code: result.code, output: output.slice(-10) };
      }
      this.auxStep(index + 1, `${item.label}数据已生成`);
      this.auxLog(`${item.label}数据已生成`);
    }
    this.finishAux('finished', { scripts: scripts.length });
    return { ok: true, code: 0, output: output.slice(-10) };
  }

  private runRegenScript(
    script: string,
    output: string[],
    onLine?: (line: string) => void,
    allowIncomplete = false,
  ): Promise<{ ok: boolean; code: number | null }> {
    return new Promise(resolve => {
      const child = this.spawner(
        process.execPath,
        allowIncomplete ? [script, '--allow-incomplete'] : [script],
        PROJECT_ROOT,
      );
      if (!child) {
        const message = '无法启动 node 进程重算数据';
        output.push(message);
        onLine?.(message);
        resolve({ ok: false, code: null });
        return;
      }
      this.auxChild = child;
      const done = (result: { ok: boolean; code: number | null }) => {
        if (this.auxChild === child) this.auxChild = null;
        resolve(result);
      };
      createInterface({ input: child.stdout! }).on('line', line => { output.push(line); onLine?.(line); });
      createInterface({ input: child.stderr! }).on('line', line => {
        const text = `[stderr] ${line}`;
        output.push(text);
        onLine?.(text);
      });
      const timeout = setTimeout(() => {
        killChildTree(child, 'SIGKILL');
        const text = '[超时] 数据重算超过 300s，已终止';
        output.push(text);
        onLine?.(text);
        done({ ok: false, code: null });
      }, REGEN_SCRIPT_TIMEOUT_MS);
      timeout.unref();
      child.on('error', err => {
        clearTimeout(timeout);
        const text = `[错误] ${err.message}`;
        output.push(text);
        onLine?.(text);
        done({ ok: false, code: null });
      });
      child.on('exit', code => {
        clearTimeout(timeout);
        done({ ok: code === 0, code });
      });
    });
  }

  /**
   * 清空旧局的后台任务版：分「扫描 → 重写 → 刷新」三步 yield，每次写进度与日志。
   * 文件操作本身是同步的（38k 行约几十毫秒），分步是为了让控制台能看到进度条与日志。
   * 失败只落到任务状态里，不向调用方抛错（请求早已返回）。
   */
  async clearMatchesTracked(filter: ClearFilter): Promise<{ removed: number; total: number }> {
    this.assertTaskSlot('clear');
    this.beginAux('clear', 3, '扫描 matches.jsonl');
    this.auxLog(`筛选范围：${describeClearFilter(filter)}`);
    try {
      await yieldTick();
      const { removed, staying, total } = this.partitionMatches(filter);
      this.auxStep(1, `扫描 ${total} 局，命中 ${removed.length} 局`);
      this.auxLog(`扫描 ${this.statsFile}：共 ${total} 局，命中 ${removed.length} 局`);
      await yieldTick();
      if (removed.length) {
        // 先写临时文件再原子改名，避免写一半时被读侧（状态局数统计/重算脚本）看到残缺。
        const tmpFile = `${this.statsFile}.tmp`;
        writeFileSync(tmpFile, staying.join('\n'), 'utf8');
        renameSync(tmpFile, this.statsFile);
        this.gamesCache = null;
        this.auxStep(2, `已重写 matches.jsonl，删除 ${removed.length} 局`);
        this.auxLog(`已删除 ${removed.length}/${total} 局，保留 ${total - removed.length} 局`);
        // 只有清空到 0 局才需要放行空榜重算；部分清空仍应走正常预检。
        this.regenAllowIncompleteOnce = this.countGames() === 0;
        this.pushNote(`已删除 ${removed.length}/${total} 局旧对局；新跑批将从零累积（带决策计时）。`);
        this.persist();
      } else {
        this.auxStep(2, '没有命中的对局，文件未改动');
        this.auxLog('没有命中的对局，文件未改动');
      }
      await yieldTick();
      this.auxStep(3, '完成');
      this.finishAux('finished', { removed: removed.length, total });
      return { removed: removed.length, total };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.auxLog(`[错误] ${message}`);
      this.finishAux('failed', null, `清空旧局失败：${message}`);
      throw err;
    }
  }

  statusSnapshot(): Record<string, unknown> {
    const gamesTotal = this.countGames();
    return {
      status: this.state.status,
      params: this.state.params,
      pid: this.state.pid,
      startedAt: this.state.startedAt,
      finishedAt: this.state.finishedAt,
      exitCode: this.state.exitCode,
      batchesDone: this.state.batchesDone,
      batchesTotal: this.state.batchesTotal,
      plannedGames: this.state.plannedGames,
      baselineGames: this.state.baselineGames,
      gamesTotal,
      gamesNew: this.state.params ? Math.max(0, gamesTotal - this.state.baselineGames) : 0,
      outputTail: this.state.outputTail.slice(-30),
      auxTask: this.auxTaskSnapshot(),
      notes: this.state.notes,
      knownMaps: KNOWN_MAPS,
      modeCatalog: buildEvalModeCatalog(),
      defaults: { games: 24, jobs: 1, maps: ['random'], playerCounts: [2, 3] },
      statsFile: this.statsFile,
      python: this.pythonPath,
    };
  }

  /** 服务器关闭时：登记中断并终止进程树，避免留下无人管理的跑批。 */
  dispose(): void {
    // 维护任务（榜单/统计脚本）是短命进程，但关闭时也不该留孤儿。
    if (this.auxChild) {
      killChildTree(this.auxChild, 'SIGKILL');
      this.auxChild = null;
    }
    if (!this.isRunning) return;
    this.disposing = true;
    // 必须先杀进程再改状态：stop() 以 status==='running' 为前提。
    this.stop();
    this.state.status = 'interrupted';
    this.pushNote('服务器关闭，跑批已终止；把种子盐填成本次的值后重跑可断点续跑。');
    this.persist();
  }
}

export async function arenaEvalRoutes(app: FastifyInstance, deps: ArenaEvalDeps = {}): Promise<void> {
  const runner = new EvalRunner(deps);
  const toolchainAvailable = deps.evalToolchainAvailable ?? EVAL_TOOLCHAIN.every(p => existsSync(p));
  const evalUnavailable = {
    error: '本部署未携带评估跑批链路（round_robin.py 与榜单/统计脚本），评估控制台仅在本地仓库可用',
    code: 'arena_eval_unavailable',
  } as const;
  runner.restoreFromDisk();
  app.addHook('onClose', async () => runner.dispose());

  // 参评者清单（模型 + 内置算法）：评估控制台按模式过滤的完整数据源，与
  // /api/rl/models、/api/algorithms 同源。这里不按顺序模式预过滤，让前端能按
  // 当前模式展示对应的算法；真正启动时仍由 start 接口做模式兼容校验。
  app.get('/api/arena/participants', async () => ({
    // 现有 RL 训练环境只覆盖顺序模式；模型支持模式写在响应里，前端按模式过滤。
    models: refreshRlModels().map(model => ({ ...model, modes: ['standard'], playerCounts: [2] })),
    algorithms: Object.entries(ALGORITHM_BOTS).map(([id, config]) => ({
      id,
      name: config.name,
      algorithm: config.algorithm,
      description: config.description,
      modes: config.modes,
      ruleKeys: config.ruleKeys,
      playerCounts: config.playerCounts,
    })),
  }));

  // 状态快照含完整命令行、本地文件路径与输出尾，与写接口同样受控，
  // 不给未鉴权访问留下只读窥探口。
  app.get('/api/arena/eval/status', async (req, reply) => {
    if (!authorizeControlRequest(req, reply)) return;
    return runner.statusSnapshot();
  });

  app.post<{ Body: Partial<EvalRunParams> }>('/api/arena/eval/start', async (req, reply) => {
    if (!authorizeControlRequest(req, reply)) return;
    if (!toolchainAvailable) return reply.code(501).send(evalUnavailable);
    if (runner.isRunning) {
      return reply.code(409).send({ error: '已有跑批在进行中', code: 'eval_already_running' });
    }
    if (runner.isAuxRunning) {
      return reply.code(409).send({
        error: '已有维护任务在进行中（重算榜单或清空旧局），请等它结束再启动跑批',
        code: 'aux_task_running',
        auxTask: runner.auxTaskSnapshot(),
      });
    }
    const body = req.body ?? {};
    const maps = Array.isArray(body.maps) ? body.maps.map(m => String(m).trim()).filter(Boolean) : [];
    if (!maps.length || maps.some(id => !KNOWN_MAPS.includes(id))) {
      return reply.code(400).send({
        error: `maps 必须是已知地图的非空子集（${KNOWN_MAPS.join(', ')}）`,
        code: 'invalid_maps',
      });
    }
    /**
     * 批次模式：显式传 mode 时整批都按该模式跑，多模式图取对应变体（trench-run 的
     * 歼灭+同时）；不传时按各图默认模式推断，默认模式必须一致。目录按 (id, mode) 取条目。
     */
    const requestedMode = typeof body.mode === 'string' && body.mode ? body.mode : null;
    let mapInfos: EvalMapInfo[];
    let mode: string;
    if (requestedMode) {
      const requested = EVAL_MODES.find(item => item.id === requestedMode);
      if (!requested?.supported) {
        // 当前五种模式均已接入；保留分支给未来新增但未接跑批的模式。
        return reply.code(400).send({
          error: (requested?.label ?? `mode: ${requestedMode}`) + '尚不支持评估跑批。',
          code: 'mode_not_supported',
        });
      }
      const entries = maps.map(id => ({
        id,
        info: EVAL_MAPS.find(map => map.id === id && map.mode === requestedMode) ?? null,
      }));
      const unsupported = entries.filter(entry => !entry.info);
      if (unsupported.length) {
        return reply.code(400).send({
          error: `批次模式为${requested.label}，以下地图不支持该模式：`
            + unsupported.map(({ id }) => `「${mapName(id)}」（可评估：${evaluableModes(id)}）`).join('、'),
          code: 'mode_not_supported',
        });
      }
      mapInfos = entries.map(entry => entry.info!);
      mode = requestedMode;
    } else {
      const defaults = maps.map(id => EVAL_MAPS.find(map => map.id === id && !map.variant) ?? null);
      const selectedModes = new Set(defaults.map(info => info!.mode));
      if (selectedModes.size > 1) {
        return reply.code(400).send({
          error: '同一批只能跑同一模式的地图，不能混合：'
            + defaults.map(info => `「${info!.label}」`).join('、'),
          code: 'mixed_modes',
        });
      }
      mapInfos = defaults.map(info => info!);
      mode = [...selectedModes][0]!;
    }
    const modeInfo = EVAL_MODES.find(item => item.id === mode)!;
    const playerCount = body.playerCount ?? 2;
    if (playerCount !== 2 && playerCount !== 3) {
      return reply.code(400).send({ error: 'playerCount 必须是 2 或 3', code: 'invalid_player_count' });
    }
    if (playerCount === 3 && !THREE_PLAYER_EVAL_MODES.has(mode)) {
      return reply.code(400).send({
        error: '三人竞技场当前仅支持顺序模式、歼灭模式、同时模式、歼灭+同时与迷雾+同时', code: 'mode_not_supported',
      });
    }
    const unsupportedMaps = mapInfos.filter(info => !info!.playerCounts.includes(playerCount));
    if (unsupportedMaps.length) {
      const countLabel = playerCount === 3 ? '三' : '两';
      return reply.code(400).send({
        error: `以下地图没有${countLabel}人布局：${unsupportedMaps.map(info => `「${info!.label}」`).join('、')}`,
        code: 'invalid_maps',
      });
    }
    const games = body.games ?? 24;
    if (!Number.isInteger(games) || games < 2 || games > 500) {
      return reply.code(400).send({ error: 'games 必须是 2-500 的整数', code: 'invalid_games' });
    }
    if (playerCount === 3 && games % 6 !== 0) {
      return reply.code(400).send({
        error: '三人跑批按六局双向 superblock 计分，games 必须是 6 的倍数',
        code: 'invalid_games',
      });
    }
    const jobs = body.jobs ?? 1;
    if (!Number.isInteger(jobs) || jobs < 1 || jobs > MAX_EVAL_JOBS) {
      return reply.code(400).send({ error: `jobs 必须是 1-${MAX_EVAL_JOBS} 的整数`, code: 'invalid_jobs' });
    }
    let participants: string[] | null = null;
    if (Array.isArray(body.participants) && body.participants.length) {
      participants = body.participants.map(m => String(m).trim()).filter(Boolean);
      if (participants.length > 32 || participants.some(m => m.length > 200)) {
        return reply.code(400).send({ error: 'participants 过滤项过多或过长', code: 'invalid_participants' });
      }
      const unknownAlgo = participants
        .filter(m => m.startsWith('algo:'))
        .filter(m => !(algorithmParticipantId(m.slice('algo:'.length)) in ALGORITHM_BOTS));
      if (unknownAlgo.length) {
        return reply.code(400).send({
          error: `未注册的算法参与者：${unknownAlgo.join(', ')}`,
          code: 'invalid_participants',
        });
      }
      const modelFilters = participants.filter(m => !m.startsWith('algo:'));
      if (mode !== 'standard' && modelFilters.length) {
        return reply.code(400).send({
          error: 'RL 模型目前仅支持顺序模式，不能参评「' + modeInfo.label + '」：'
            + modelFilters.join(', ') + '；请只选择该模式声明的内置算法。',
          code: 'mode_not_supported',
        });
      }
      const unsupportedAlgo = participants
        .filter(m => m.startsWith('algo:'))
        .filter(m => {
          const config = ALGORITHM_BOTS[algorithmParticipantId(m.slice('algo:'.length))];
          return config && !algorithmSupportsRules(config.algorithm, mode);
        });
      if (unsupportedAlgo.length) {
        return reply.code(400).send({
          error: unsupportedAlgo.join(', ') + ` 不支持${modeInfo.label}；请只选择注册表声明该模式的算法。`,
          code: 'mode_not_supported',
        });
      }
      if (playerCount === 3 && modelFilters.length) {
        return reply.code(400).send({
          error: '现有 RL 模型是单对手观测编码，不能参加三人竞技场；请只选择三人准入算法。',
          code: 'mode_not_supported',
        });
      }
      if (playerCount === 3) {
        const ineligible = participants
          .filter(m => m.startsWith('algo:'))
          .filter(m => !ALGORITHM_BOTS[algorithmParticipantId(m.slice('algo:'.length))]?.playerCounts.includes(3));
        if (ineligible.length) {
          return reply.code(400).send({
            error: `${ineligible.join(', ')} 尚未通过三人端到端验证；请只选择声明支持 3 人的算法。`,
            code: 'invalid_participants',
          });
        }
      }
    }
    if (playerCount === 3) {
      const eligibleCount = Object.values(ALGORITHM_BOTS)
        .filter(config => algorithmSupportsRules(config.algorithm, mode) && config.playerCounts.includes(3)).length;
      const selectedAlgos = participants?.filter(m => m.startsWith('algo:')) ?? [];
      const algos = selectedAlgos.length ? selectedAlgos : Object.entries(ALGORITHM_BOTS)
        .filter(([, config]) => algorithmSupportsRules(config.algorithm, mode) && config.playerCounts.includes(3))
        .map(([id]) => id.replace(/^algo_/, 'algo:'));
      if (new Set(algos).size < 3) {
        return reply.code(400).send({
          error: `三人跑批至少需要 3 个不同算法（当前可选 ${eligibleCount} 个），且同一算法不能重复占座。`,
          code: 'invalid_participants',
        });
      }
    }
    // 非顺序模式没有 RL 模型可参评，至少需要两个该模式算法才能组成对阵批次；
    // 歼灭（random-annihilation + shrinkroll + vortex + crucible + sovereign）5 个、
    // 同时回合（random-sim + dest-prob + kriegspiel + matrix-eq + prism + tempo + tempo-weave + horizon）8 个、
    // 歼灭+同时（random-royale + echelon + apex + ark）4 个、
    // 迷雾+同时（random-fog + fog-scout）2 个。
    if (mode !== 'standard') {
      const modeAlgoCount = Object.values(ALGORITHM_BOTS)
        .filter(config => algorithmSupportsRules(config.algorithm, mode)).length;
      const selectedAlgoCount = participants
        ? participants.filter(m => m.startsWith('algo:')).length
        : modeAlgoCount;
      if (selectedAlgoCount < 2) {
        return reply.code(400).send({
          error: `${modeInfo.label}至少需要选择 2 个参评算法（该模式暂无 RL 模型；当前该模式注册算法 ${modeAlgoCount} 个）。`,
          code: 'invalid_participants',
        });
      }
    }
    const salt = body.salt ? String(body.salt).slice(0, 64) : null;
    const params: EvalRunParams = {
      mode, playerCount, maps, participants, games, jobs, salt, dryRun: Boolean(body.dryRun),
    };
    try {
      runner.start(params);
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message, code: 'eval_start_failed' });
    }
    return { ok: true, status: runner.statusSnapshot() };
  });

  app.post('/api/arena/eval/stop', async (req, reply) => {
    if (!authorizeControlRequest(req, reply)) return;
    if (!runner.stop()) {
      return reply.code(409).send({ error: '当前没有进行中的跑批', code: 'eval_not_running' });
    }
    return { ok: true };
  });

  // 清空旧局（直接删除命中行，matches.jsonl 只在跑批机器上、删了不可从 git 找回；
  // dryRun 只预览数量）：跑批中拒绝，避免重写 matches.jsonl 与 evaluate_cross 的追加写竞争。
  // 真删改走后台维护任务：先返回任务快照，进度与日志由 /status 轮询驱动（dryRun 仍同步返数）。
  app.post('/api/arena/eval/clear-matches', async (req, reply) => {
    if (!authorizeControlRequest(req, reply)) return;
    if (!toolchainAvailable) return reply.code(501).send(evalUnavailable);
    if (runner.isRunning) {
      return reply.code(409).send({ error: '跑批进行中，请先停止再清空旧局', code: 'eval_already_running' });
    }
    const body = (req.body ?? {}) as Partial<ClearFilter> & { dryRun?: boolean };
    const filter: ClearFilter = {
      mode: body.mode ? String(body.mode) : null,
      map: body.map ? String(body.map) : null,
      participant: body.participant ? String(body.participant).slice(0, 200) : null,
    };
    const mapModes = readMapModes();
    if (filter.mode && ![...mapModes.values()].includes(filter.mode)) {
      return reply.code(400).send({ error: `未知模式：${filter.mode}`, code: 'invalid_filter' });
    }
    if (filter.map && !mapModes.has(filter.map)) {
      return reply.code(400).send({ error: `未知地图：${filter.map}`, code: 'invalid_filter' });
    }
    // mode+map 组合不按地图默认模式拒绝：记录自带 mode 可与地图默认不同（多模式图），
    // 命中与否由 resolveRecordMode 逐行判定（审计 #77）。
    if (runner.isAuxRunning) {
      return reply.code(409).send({
        error: '已有维护任务在进行中（重算榜单或清空旧局），请等它结束',
        code: 'aux_task_running',
        auxTask: runner.auxTaskSnapshot(),
      });
    }
    if (body.dryRun) {
      try {
        return { ok: true, ...runner.clearMatches(filter, true), dryRun: true };
      } catch (err) {
        return reply.code(500).send({ error: `清空旧局失败：${(err as Error).message}`, code: 'clear_failed' });
      }
    }
    void runner.clearMatchesTracked(filter).catch(() => {
      // 失败已写进维护任务状态（用于控制台日志），这里只吞掉 Promise 拒绝。
    });
    return { ok: true, auxTask: runner.auxTaskSnapshot() };
  });

  // 重算榜单同样是后台维护任务：立即返回任务快照，前端轮询 /status 看进度与日志；
  // 结束后由前端刷新排行榜数据。重复点击不会重复 spawn（EvalRunner 内部合并 Promise）。
  app.post('/api/arena/leaderboard/regenerate', async (req, reply) => {
    if (!authorizeControlRequest(req, reply)) return;
    if (!toolchainAvailable) return reply.code(501).send(evalUnavailable);
    if (runner.isRunning) {
      return reply.code(409).send({ error: '跑批进行中，请等跑批结束再重算榜单', code: 'eval_already_running' });
    }
    if (runner.isAuxRunning) {
      const auxTask = runner.auxTaskSnapshot();
      if (auxTask?.kind === 'regen' && auxTask.status === 'running') {
        // 重算进行中再次点击：合并到当前任务并置 dirty，当前轮结束后补跑一次。
        void runner.regenLeaderboard().catch(() => {
          // 失败已写进维护任务状态。
        });
        return { ok: true, auxTask: runner.auxTaskSnapshot() };
      }
      return reply.code(409).send({
        error: '已有维护任务在进行中（重算榜单或清空旧局），请等它结束',
        code: 'aux_task_running',
        auxTask: runner.auxTaskSnapshot(),
      });
    }
    void runner.regenLeaderboard().catch(() => {
      // runRegenTask 内部已把失败写进维护任务状态，这里只避免未处理的 Promise 拒绝。
    });
    return { ok: true, auxTask: runner.auxTaskSnapshot() };
  });
}
