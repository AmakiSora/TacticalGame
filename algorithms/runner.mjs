// algorithms/runner.mjs
//
// 通用算法运行器：加载算法并在游戏中执行
// 用法：node algorithms/runner.mjs --algorithm greedy --url http://localhost:3100 \
//       --game <gameId> --token <token> --side player_a

import { pathToFileURL } from 'node:url';
import { loadAlgorithm, listAlgorithms, getAlgorithmMeta, algorithmSupportsRules } from './registry.mjs';
import { normalizeModeRules } from './lib/mode-rules.mjs';
import { GameApiClient } from './lib/api-client.mjs';
import { runAlgorithm, validateAlgorithm } from './lib/interfaces.mjs';
import * as utils from './lib/game-utils.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 与 src/types.ts 的同轴判定共享同一映射：simultaneous / royale / fog 都是同时回合。
export function isSimultaneousMode(mode) {
  return normalizeModeRules(mode)?.turn === 'simultaneous';
}

/**
 * 执行一个己方回合并按规则轴处理异常（审计第 71 条）。
 *
 * - 顺序模式（standard / annihilation）：异常后强制 endTurn，避免对局卡在
 *   本回合；强制结束也失败则抛原错误退出。
 * - 同时回合（simultaneous / royale / fog）：endTurn 等于提交并锁定已排
 *   队列，一次网络抖动或算法异常就会把残缺计划提交、作废剩余行动点。
 *   因此绝不 endTurn，返回 'retry' 让主循环退避后重连继续本轮计划
 *   （已入队动作保留在服务端队列里，decide 从最新状态接着排）；
 *   连续失败超限由主循环抛错退出，交给监管进程重拉（bots.ts 的
 *   scheduleRestart），仍不提交残缺计划。
 * - 外部取消（code='aborted'，如 SIGINT/SIGTERM）：两种模式都不 endTurn，
 *   直接抛错退出。
 *
 * @returns {Promise<{outcome: 'completed'|'forced-end-turn'|'retry', error?: Error}>}
 */
export async function runTurnWithRecovery(algorithm, gameState, apiClient, utils, ctx = {}, log = () => {}) {
  try {
    await runAlgorithm(algorithm, gameState, apiClient, utils, ctx);
    return { outcome: 'completed' };
  } catch (error) {
    if (error?.code === 'aborted') throw error;
    if (isSimultaneousMode(gameState?.config?.mode)) {
      log(`Turn failed in simultaneous mode; keeping queued plan unsubmitted and retrying: ${error.message}`);
      return { outcome: 'retry', error };
    }
    try {
      await apiClient.endTurn();
      log(`Forced end-turn after error`);
      return { outcome: 'forced-end-turn', error };
    } catch (endTurnError) {
      if (endTurnError?.code === 'aborted') throw endTurnError;
      console.error(`Failed to end turn: ${endTurnError.message}`);
      throw error; // 无法恢复，退出
    }
  }
}

/**
 * 解析命令行参数
 */
function parseArgs(argv) {
  const args = {
    algorithm: '',
    url: '',
    game: '',
    token: process.env.TACTICAL_GAME_BOT_TOKEN || '',
    side: 'player_a',
    pollSeconds: 0.5,
    maxTurns: 120,
    once: false,
    quiet: false,
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    const val = () => argv[++i];

    if (arg === '--algorithm') args.algorithm = val();
    else if (arg === '--url') args.url = val();
    else if (arg === '--game') args.game = val();
    else if (arg === '--token') args.token = val();
    else if (arg === '--side') args.side = val();
    else if (arg === '--poll-seconds') args.pollSeconds = parseFloat(val());
    else if (arg === '--max-turns') args.maxTurns = parseInt(val(), 10);
    else if (arg === '--once') args.once = true;
    else if (arg === '--quiet') args.quiet = true;
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
    i++;
  }

  // 验证必需参数
  if (!args.algorithm) throw new Error('--algorithm is required');
  if (!args.url) throw new Error('--url is required');
  if (!args.game) throw new Error('--game is required');
  if (!args.token) throw new Error('--token or TACTICAL_GAME_BOT_TOKEN is required');

  args.url = args.url.replace(/\/+$/, '');

  return args;
}

function printHelp() {
  console.log(`算法 AI 运行器

用法：
  node algorithms/runner.mjs --algorithm <name> --url <serverUrl> \\
    --game <gameId> --token <playerToken> --side <playerId>

必需参数：
  --algorithm <name>     算法名称（${listAlgorithms().join(', ')}）
  --url <url>            服务器地址（如 http://localhost:3100）
  --game <id>            游戏 ID
  --token <token>        玩家 token（或环境变量 TACTICAL_GAME_BOT_TOKEN）
  --side <id>            玩家席位 ID（player_a, player_b, ...）

可选参数：
  --poll-seconds <n>     轮询间隔秒数（默认 0.5）
  --max-turns <n>        最多处理多少个己方回合（默认 120）
  --once                 只处理一个回合后退出
  --quiet                减少日志输出
  --help, -h             显示此帮助信息

示例：
  node algorithms/runner.mjs --algorithm greedy \\
    --url http://localhost:3100 \\
    --game g_abc123 \\
    --token pt_xyz789 \\
    --side player_a
`);
}

/**
 * 等待轮到己方回合
 *
 * 轮询途中的瞬时错误（网络抖动、5xx 等）不应结束进程：
 * 连续多次失败才放弃，失败期间按退避间隔重试。
 */
const MAX_POLL_FAILURES = 10;

async function waitForTurn(apiClient, side, pollSeconds, quiet) {
  let failures = 0;
  while (true) {
    let state;
    try {
      state = await apiClient.getState();
      failures = 0;
    } catch (err) {
      if (err?.code === 'aborted') throw err;
      failures += 1;
      if (failures >= MAX_POLL_FAILURES) {
        throw err;
      }
      if (!quiet) {
        console.warn(`Polling failed (${failures}/${MAX_POLL_FAILURES}): ${err.message}`);
      }
      await sleep(pollSeconds * 1000 * failures);
      continue;
    }

    // 游戏结束
    if (state.phase === 'game_over' || state.winner) {
      return { done: true, state, reason: 'game_over' };
    }

    // 玩家被淘汰
    const player = state.players?.[side];
    if (player && player.status !== 'active') {
      return { done: true, state, reason: 'eliminated' };
    }

    // 同时回合（simultaneous/royale/fog）：没有轮次概念——对局进行中且己方尚未提交计划时行动；
    // 已提交则等全员提交结算、下一轮 plan.committed 清空后再行动。
    if (isSimultaneousMode(state.config?.mode)) {
      const committed = state.plan?.committed ?? [];
      if (state.phase === 'active' && !committed.includes(side)) {
        return { done: false, state };
      }
      const lastSeq = state.lastEventSeq ?? state.events?.at?.(-1)?.seq ?? 0;
      try {
        const waited = await apiClient.waitForChange(lastSeq, 25);
        if (waited.changed) continue;
      } catch (err) {
        if (err?.code === 'aborted') throw err;
        // 旧服务器/断线：保持原轮询节奏。
      }
      await sleep(pollSeconds * 1000);
      continue;
    }

    // 轮到己方
    const current = state.turn?.currentPlayerId || state.turn?.currentOwner;
    if (current === side) {
      return { done: false, state };
    }

    // 继续等待：优先长轮询，端点不可用时回退到轮询。
    const lastSeq = state.lastEventSeq ?? state.events?.at?.(-1)?.seq ?? 0;
    try {
      const waited = await apiClient.waitForChange(lastSeq, 25);
      if (waited.changed) continue;
    } catch (err) {
      if (err?.code === 'aborted') throw err;
      // fall through to poll
    }
    await sleep(pollSeconds * 1000);
  }
}

/**
 * 主函数
 */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const log = args.quiet ? () => {} : (...a) => console.log(...a);

  // 加载算法
  log(`Loading algorithm: ${args.algorithm}`);
  const algorithm = await loadAlgorithm(args.algorithm);
  validateAlgorithm(algorithm);
  log(`Algorithm loaded: ${algorithm.name}`);
  if (algorithm.description) {
    log(`  ${algorithm.description}`);
  }

  // 创建 API 客户端；SIGINT/SIGTERM 转成取消信号，在途请求立即中断，
  // 且取消路径不 endTurn（同时模式不提交残缺计划，见 runTurnWithRecovery）。
  const abortController = new AbortController();
  for (const signalName of ['SIGINT', 'SIGTERM']) {
    process.once(signalName, () => abortController.abort());
  }
  const apiClient = new GameApiClient(args.url, args.game, args.token, {
    signal: abortController.signal,
  });

  // 验证规则组合：注册表的 modes 先展开成规则轴；同一组合的未来预设无需改算法声明。
  log(`Connecting to game ${args.game}...`);
  const initialState = await apiClient.getState();

  const gameMode = initialState.config?.mode ?? 'standard';
  const supportedModes = getAlgorithmMeta(args.algorithm)?.modes ?? ['standard'];
  if (!algorithmSupportsRules(args.algorithm, initialState.rules ?? gameMode)) {
    throw new Error(
      `Algorithm "${args.algorithm}" supports mode(s) [${supportedModes.join(', ')}], ` +
      `but this game is "${gameMode}". Pick an algorithm registered for that mode.`
    );
  }

  if (initialState.phase !== 'active' && initialState.phase !== 'lobby') {
    throw new Error(`Game is not active (phase: ${initialState.phase})`);
  }

  log(`Connected. Playing as ${args.side}.`);

  let turnsPlayed = 0;
  // 同时模式回合连续失败上限：退避重连仍救不回来（算法确定性异常/服务
  // 长时间不可用）就退出交监管重拉，而不是提交残缺计划或无限打转。
  const MAX_TURN_FAILURES = 5;
  let consecutiveTurnFailures = 0;

  // 主循环
  while (turnsPlayed < args.maxTurns) {
    // 等待己方回合
    const waitResult = await waitForTurn(apiClient, args.side, args.pollSeconds, args.quiet);

    if (waitResult.done) {
      if (waitResult.reason === 'game_over') {
        log(`Game over. Winner: ${waitResult.state.winner || '(draw)'}`);
      } else if (waitResult.reason === 'eliminated') {
        log(`Player ${args.side} has been eliminated.`);
      }
      break;
    }

    const gameState = waitResult.state;
    const turnNo = gameState.turn?.turnNumber || gameState.turn?.roundNumber || '?';

    log(`\n[Turn ${turnNo}] Running algorithm...`);

    // 执行算法（ctx.owner 给同时模式算法提供座位——该模式没有 currentPlayerId）。
    // 异常处置按规则轴分流，见 runTurnWithRecovery。
    const { outcome, error } = await runTurnWithRecovery(
      algorithm, gameState, apiClient, utils, { owner: args.side }, log,
    );

    if (outcome === 'retry') {
      consecutiveTurnFailures++;
      console.error(
        `[Turn ${turnNo}] Algorithm error (${consecutiveTurnFailures}/${MAX_TURN_FAILURES}): ${error.message}`,
      );
      if (consecutiveTurnFailures >= MAX_TURN_FAILURES) {
        // 不提交残缺计划：退出后由监管进程重拉，队列仍保留在服务端。
        throw error;
      }
      await sleep(Math.min(args.pollSeconds * 1000 * consecutiveTurnFailures, 5000));
      continue;
    }

    if (outcome === 'forced-end-turn') {
      console.error(`[Turn ${turnNo}] Algorithm error: ${error.message}`);
    }
    consecutiveTurnFailures = 0;
    turnsPlayed++;
    log(`[Turn ${turnNo}] Completed (${turnsPlayed}/${args.maxTurns})`);

    // --once 模式：执行一回合后退出
    if (args.once) {
      log('--once mode: exiting after one turn');
      break;
    }
  }

  if (turnsPlayed >= args.maxTurns) {
    log(`\nReached max turns limit (${args.maxTurns}). Exiting.`);
  }

  log('Runner finished.');
}

// 入口
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(`Fatal error: ${err.message}`);
    if (!err.message.includes('Unknown algorithm')) {
      console.error(err.stack);
    }
    process.exit(1);
  });
}
