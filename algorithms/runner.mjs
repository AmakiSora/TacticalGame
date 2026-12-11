#!/usr/bin/env node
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
function isSimultaneousMode(mode) {
  return normalizeModeRules(mode)?.turn === 'simultaneous';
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
      } catch {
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
    } catch {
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

  // 创建 API 客户端
  const apiClient = new GameApiClient(args.url, args.game, args.token);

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

    try {
      log(`\n[Turn ${turnNo}] Running algorithm...`);

      // 执行算法（ctx.owner 给同时模式算法提供座位——该模式没有 currentPlayerId）
      await runAlgorithm(algorithm, gameState, apiClient, utils, { owner: args.side });

      turnsPlayed++;
      log(`[Turn ${turnNo}] Completed (${turnsPlayed}/${args.maxTurns})`);

      // --once 模式：执行一回合后退出
      if (args.once) {
        log('--once mode: exiting after one turn');
        break;
      }

    } catch (error) {
      console.error(`[Turn ${turnNo}] Algorithm error: ${error.message}`);

      // 尝试强制结束回合
      try {
        await apiClient.endTurn();
        log(`[Turn ${turnNo}] Forced end-turn after error`);
      } catch (endTurnError) {
        console.error(`Failed to end turn: ${endTurnError.message}`);
        throw error; // 无法恢复，退出
      }

      turnsPlayed++;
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
