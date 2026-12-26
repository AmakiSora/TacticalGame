/**
 * Scan records/V2 + records/V3 replay JSON (and companion review MD names),
 * write a frontend-consumable aggregate to public/data/stats.json.
 *
 * Usage:
 *   node script/generateStats.mjs
 *   node script/generateStats.mjs --out public/data/stats.json
 *   node script/generateStats.mjs --records records
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertCompleteInput, CliUsageError, parseStrictArgs, runGeneratorMain, writeJsonAtomic, writeTextAtomic,
} from './lib/generateCommon.mjs';

export const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const PROJECT_DIR = dirname(SCRIPT_DIR);
export const DEFAULT_STATS_CACHE = join(PROJECT_DIR, 'temp', 'stats-cache.json');

/**
 * Agent 简写 → 展示全名。复盘文件名（tg_xxx_rank01_QD@model.md）与对局玩家名
 * 只写简写，此处是唯一的简写对照表；新增 Agent 时同步补这里。
 */
export const AGENT_NAMES = new Map([
  ['PI', 'Pi'],
  ['OMP', 'Oh My Pi'],
  ['DSH', 'DeepSeek Harness'],
  ['QD', 'Qoder'],
  ['QW', 'QoderWork'],
  ['TW', 'TraeWork'],
  ['TC', 'TraeCode'],
  ['CP', 'CatPaw'],
  ['WB', 'WorkBuddy'],
  ['ZC', 'zcode'],
  ['CC', 'ClaudeCode'],
  ['CX', 'Codex'],
  ['WEB', 'WebAgent'],
  ['TE', 'Trae'],
  ['OC', 'OpenCode'],
]);

export const KNOWN_AGENTS = new Set([...AGENT_NAMES.keys(), 'SCRIPT']);

/** Canonical model keys (lowercase). */
export const MODEL_ALIASES = new Map([
  ['dsv4f', 'DeepseekV4FlashPreview'],
  ['dsv4', 'DeepseekV4FlashPreview'],
  ['deepseekv4f', 'DeepseekV4FlashPreview'],
  ['deepseekv4flash', 'DeepseekV4FlashPreview'],
  ['deepseekv4flashpreview', 'DeepseekV4FlashPreview'],
  ['Dsv4Flash0731', 'DeepseekV4Flash0731'],
  ['dsv4flash0731', 'DeepseekV4Flash0731'],
  ['deepseekv4flash0731', 'DeepseekV4Flash0731'],
  // Deepseek V4.1 三个快照与 V4Pro0813 的展示名；原 dsv4... 小写拼写保留为兼容别名。
  ['dsv4.1flash1214', 'DeepseekV4.1Flash1214'],
  ['dsv4.1flash0910', 'DeepseekV4.1Flash0910'],
  ['dsv4.1flash1017', 'DeepseekV4.1Flash1017'],
  ['dsv4pro0813', 'DeepseekV4Pro0813'],
  ['deepseekv4.1flash1214', 'DeepseekV4.1Flash1214'],
  ['deepseekv4.1flash0910', 'DeepseekV4.1Flash0910'],
  ['deepseekv4.1flash1017', 'DeepseekV4.1Flash1017'],
  ['deepseekv4pro0813', 'DeepseekV4Pro0813'],
  ['step3.7f', 'Step3.7Flash'],
  ['step3.7flash', 'Step3.7Flash'],
  // Step5Preview 为正式展示名，这里只统一大小写；step5 是后续独立模型名，显式保留自身，避免被前缀匹配并入。
  ['step5', 'Step5'],
  ['step5preview', 'Step5Preview'],
  ['mimo2.5proa', 'MiMoV2.5Pro'],
  ['mimo2.5prob', 'MiMoV2.5Pro'],
  ['mimo2.5pro', 'MiMoV2.5Pro'],
  ['mimo2.6pro', 'MiMoV2.6Pro'],
  ['mimo2.6flash', 'MiMoV2.6Flash'],
  ['mimov2.5pro', 'MiMoV2.5Pro'],
  ['mimov2.6pro', 'MiMoV2.6Pro'],
  ['mimov2.6flash', 'MiMoV2.6Flash'],
  ['minimaxm3', 'MiniMaxM3'],
  ['minimaxm3.1flash', 'MiniMaxM3.1Flash'],
  ['minimaxm4', 'MiniMaxM4'],
  // Space Bunny（sp）是 MiniMaxM3.1Flash 的旧代号，历史记录改名后仍兼容旧数据。
  ['spacebunny', 'MiniMaxM3.1Flash'],
  ['space-bunny', 'MiniMaxM3.1Flash'],
  ['sp', 'MiniMaxM3.1Flash'],
  // SenseNova 展示名；flp/fl 简写与 sensennova 笔误作为旧别名兼容历史数据。
  ['sensenova6.7fl', 'SenseNova6.7FlashLite'],
  ['sensenova6.7flashlite', 'SenseNova6.7FlashLite'],
  ['sensenova6.8flp', 'SenseNova6.8FlashLite'],
  ['sensenova6.8fl', 'SenseNova6.8FlashLite'],
  ['sensenova6.8flashlite', 'SenseNova6.8FlashLite'],
  ['sensenova6.8flash', 'SenseNova6.8Flash'],
  ['sensennova6.8flash', 'SenseNova6.8Flash'],
  ['sensenova6.9flash', 'SenseNova6.9Flash'],
  ['longcat2.0', 'LongCat2.0'],
  ['longcat2.5', 'LongCat2.5'],
  ['longcat2.6flashpreview', 'LongCat2.6FlashPreview'],
  ['agnes2.0flash', 'Agnes2.0Flash'],
  ['agnes2.5flash', 'Agnes2.5Flash'],
  ['agnes2.5pro', 'Agnes2.5Pro'],
  ['agnes3.0flash', 'Agnes3.0Flash'],
  ['qwen3.6v35b', 'Qwen3.6V35B'],
  ['qwen3.7max', 'Qwen3.7Max'],
  ['qwen4max', 'Qwen4Max'],
  ['qwen4maxpreview', 'Qwen4MaxPreview'],
  ['qwen3.8flash', 'Qwen3.8Flash'],
  ['qwen3.8v27b', 'Qwen3.8V27B'],
  ['qwen3.8max', 'Qwen3.8Max'],
  ['qwen3.8maxpreview', 'Qwen3.8MaxPreview'],
  ['qwen3.8max0902', 'Qwen3.8Max0902'],
  // GLM5.4Preview 与 GLM5.4 是同一个模型，旧拼写保留为兼容别名。
  ['glm5.4', 'GLM5.4'],
  ['glm5.4preview', 'GLM5.4'],
  ['glm5.3', 'GLM5.3'],
  ['glm5.3flash', 'GLM5.3Flash'],
  ['glm5.2', 'GLM5.2'],
  ['glm5.1', 'GLM5.1'],
  ['glm4.7', 'GLM4.7'],
  ['gpt5.5', 'GPT5.5'],
  ['gpt5.6sol', 'GPT5.6Sol'],
  ['gpt5.6luna', 'GPT5.6Luna'],
  ['gpt5.6terra', 'GPT5.6Terra'],
  ['gpt6luna', 'GPT6Luna'],
  ['6.2solxh', 'GPT6.2SolXH'],
  ['gpt6.2solxh', 'GPT6.2SolXH'],
  ['hy3', 'Hy3'],
  // Hy4 正式版与预览版并存：正式版用 hy4，预览版用 hy4preview，勿混用。
  ['hy4', 'Hy4'],
  ['hy4preview', 'Hy4preview'],
  ['hy4flash', 'Hy4Flash'],
  ['hy4.1flash', 'Hy4.1Flash'],
  ['kimik3', 'KimiK3'],
  ['kimik3.2flash', 'KimiK3.2Flash'],
  ['kimik3.1pro', 'KimiK3.1Pro'],
  ['grok4.5', 'Grok4.5'],
  ['ling3.0flash', 'Ling3.0Flash'],
  ['ling3.1flash', 'Ling3.1Flash'],
  ['dots3noteprev', 'Dots3NotePrev'],
  ['xing4.1preview', 'Xing4.1Preview'],
  ['fable5', 'ClaudeFable5'],
  ['claudefable5', 'ClaudeFable5'],
  // Seed 系列两个模型互不相同：doubaoseed2.1pro 是 Seed2.1Pro 的旧拼写，seed2.1pro0915 是 Seed2.1Pro0915；seed2.1pro0910 是 0915 的笔误，并入 0915。
  ['doubaoseed2.1pro', 'Seed2.1Pro'],
  ['seed2.1pro', 'Seed2.1Pro'],
  ['seed2.1pro0915', 'Seed2.1Pro0915'],
  ['seed2.1pro0910', 'Seed2.1Pro0915'],
  ['gemini3.5flash', 'Gemini3.5Flash'],
  ['gptoss120b', 'GPTOSS120B'],
  ['ring2.6', 'ring2.6'],
  ['deepseekv4pro', 'DeepseekV4ProPreview'],
  ['deepseekv4propreview', 'DeepseekV4ProPreview'],
  ['DeepseekV4FlashPreview', 'DeepseekV4FlashPreview'],
]);

export const REPLAY_JSON_RE = /^(tg_\d+)_(\d{8})\.json$/i;
export const REVIEW_MD_RE =
  /^(tg_\d+)(?:-\d+)?_(win|lose|draw|terminated|deadlock|rank(\d+))_([A-Za-z0-9]+)@(.+)\.md$/i;

export function parseArgs(argv, { out = join(PROJECT_DIR, 'public', 'data', 'stats.json'), usage = 'node script/generateStats.mjs [--records dir] [--out file] [--cache file|--no-cache] [--full] [--dump-matches file] [--matches-file file] [--allow-incomplete]' } = {}) {
  const opts = {
    records: join(PROJECT_DIR, 'records'),
    out,
    versions: ['V2', 'V3'],
    cacheFile: DEFAULT_STATS_CACHE,
    full: false,
    dumpMatches: null,
    matchesFile: null,
    allowIncomplete: false,
  };
  const values = parseStrictArgs(argv, {
    usage,
    options: {
      '--out': { key: 'out', kind: 'value' },
      '--records': { key: 'records', kind: 'value' },
      '--cache': { key: 'cacheFile', kind: 'value' },
      '--no-cache': { key: 'noCache', kind: 'flag' },
      '--full': { key: 'full', kind: 'flag' },
      '--dump-matches': { key: 'dumpMatches', kind: 'value' },
      '--matches-file': { key: 'matchesFile', kind: 'value' },
      '--allow-incomplete': { key: 'allowIncomplete', kind: 'flag' },
    },
  });
  for (const key of ['out', 'records', 'cacheFile', 'dumpMatches', 'matchesFile']) {
    if (values[key] !== undefined) opts[key] = resolve(values[key]);
  }
  if (values.cacheFile !== undefined && values.noCache) {
    throw new CliUsageError('--cache 与 --no-cache 不能同时指定', usage);
  }
  if (values.noCache) opts.cacheFile = false;
  if (values.full) opts.full = true;
  if (values.allowIncomplete) opts.allowIncomplete = true;
  return opts;
}

export function lower(s) {
  return String(s || '').trim().toLowerCase();
}

export function canonicalizeModel(raw) {
  let modelName = String(raw || '').trim();
  const agentSuffix = modelName.match(/^(.*?)[-_]([A-Za-z]{1,8})$/);
  if (agentSuffix && KNOWN_AGENTS.has(canonicalizeAgent(agentSuffix[2]))) {
    modelName = agentSuffix[1];
  }

  let key = lower(modelName).replace(/\s+/g, '');
  if (!key) return 'unknown';
  // Self-play seat tags only: ModelA / ModelB (not models that naturally end in b like v35b)
  if (/^(mimo2\.5pro|deepseekv4flash|deepseekv4flashpreview|step3\.7flash|longcat2\.0)[ab]$/i.test(key)) {
    key = key.slice(0, -1);
  }
  if (MODEL_ALIASES.has(key)) return MODEL_ALIASES.get(key);
  const stripped = key.replace(/[-_]/g, '');
  for (const [alias, canon] of MODEL_ALIASES) {
    if (stripped === alias.replace(/[-_]/g, '')) return canon;
  }
  // Truncated display names (e.g. UI caps names at 20 chars): resolve when exactly one alias starts with the key
  const prefixMatches = [...MODEL_ALIASES.entries()].filter(([alias]) => alias.startsWith(stripped));
  if (prefixMatches.length === 1) return prefixMatches[0][1];
  return key;
}

export function canonicalizeAgent(raw) {
  const a = String(raw || '').trim().toUpperCase();
  if (!a) return 'UNKNOWN';
  if (a === 'SCRIPT') return 'SCRIPT';
  return a;
}

/**
 * Parse free-form player display names into { model, agent, displayName }.
 * Patterns:
 *   "Hy3-WB", "DeepseekV4FlashPreview-PI", "Qwen3.8MaxPreview-QD", "glm5.2-WB"
 *   "MiMo2.5pro", "SenseNova6.7FlashLite", "dsv4f-Script"
 *   "MiMo2.5proA" / "MiMo2.5proB"
 */
export function parseDisplayName(displayName) {
  const raw = String(displayName || '').trim() || 'unknown';
  // Pattern: model-AGENT (agent is short uppercase-ish token at end)
  const dash = raw.match(/^(.*?)[-_]([A-Za-z]{1,8})$/);
  if (dash) {
    const maybeAgent = canonicalizeAgent(dash[2]);
    const maybeModel = canonicalizeModel(dash[1]);
    if (KNOWN_AGENTS.has(maybeAgent) || maybeAgent === 'SCRIPT' || dash[2].length <= 4) {
      // avoid splitting model names that end with common words unless agent known
      if (KNOWN_AGENTS.has(maybeAgent) || maybeAgent === 'SCRIPT') {
        return { displayName: raw, model: maybeModel, agent: maybeAgent };
      }
    }
  }
  return { displayName: raw, model: canonicalizeModel(raw), agent: 'UNKNOWN' };
}

export function parseReviewFileName(fileName) {
  const m = fileName.match(REVIEW_MD_RE);
  if (!m) return null;
  const rankNum = m[3] ? Number(m[3]) : null;
  let result = m[2].toLowerCase();
  if (rankNum != null) result = 'rank';
  return {
    recordId: m[1].toLowerCase(),
    result,
    rank: rankNum,
    agent: canonicalizeAgent(m[4]),
    model: canonicalizeModel(m[5].replace(/\.md$/i, '')),
    fileName,
  };
}

export function scoreOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const headquartersDamage =
    num(raw.headquartersDamage) ?? num(raw.enemyHqDamage) ?? 0;
  return {
    headquartersDamage,
    ownHqHp: num(raw.ownHqHp) ?? 0,
    controlPoints: num(raw.controlPoints) ?? 0,
    armyValue: num(raw.armyValue) ?? 0,
    supplies: num(raw.supplies) ?? 0,
    total: num(raw.total) ?? 0,
  };
}

export function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function emptyEventStats() {
  return {
    moves: 0,
    attacks: 0,
    deploys: 0,
    heals: 0,
    demolishes: 0,
    captures: 0,
    unitDeaths: 0,
    rounds: 0,
    turns: 0,
    income: 0,
    deployCost: 0,
    comebackSupply: 0,
    deploysByType: {},
    deathsByType: {},
    artilleryDamage: 0,
    artilleryHits: 0,
    damageDealt: 0,
    damageTaken: 0,
    damageToHq: 0,
    kills: 0,
    attackMisses: 0,
    healsHp: 0,
    failedActions: 0,
  };
}

export function tallyEvent(stats, type, payload) {
  switch (type) {
    case 'move':
      stats.moves += 1;
      break;
    case 'attack': {
      stats.attacks += 1;
      // simultaneous 模式的落空攻击（hit:false）不带伤害字段
      if (payload?.hit === false) {
        stats.attackMisses += 1;
        break;
      }
      const dealt = num(payload?.actualDamage) ?? num(payload?.damage) ?? 0;
      stats.damageDealt += dealt;
      if (payload?.targetKind === 'headquarters') stats.damageToHq += dealt;
      // targetHp 为受击后剩余 HP，归零即本次攻击完成击杀
      if (payload?.targetKind === 'unit' && num(payload?.targetHp) === 0) stats.kills += 1;
      break;
    }
    case 'deploy':
      stats.deploys += 1;
      if (payload?.unitType) {
        stats.deploysByType[payload.unitType] = (stats.deploysByType[payload.unitType] || 0) + 1;
      }
      stats.deployCost += num(payload?.cost) ?? 0;
      break;
    case 'income':
      stats.income += num(payload?.amount) ?? 0;
      break;
    case 'comeback_supply':
      stats.comebackSupply += num(payload?.amount) ?? 0;
      break;
    case 'heal':
      stats.heals += 1;
      stats.healsHp += num(payload?.amount) ?? 0;
      break;
    case 'demolish':
    case 'terrain_demolished':
      stats.demolishes += 1;
      break;
    case 'control_point_captured':
      stats.captures += 1;
      break;
    case 'unit_death':
      stats.unitDeaths += 1;
      if (payload?.type) {
        stats.deathsByType[payload.type] = (stats.deathsByType[payload.type] || 0) + 1;
      }
      break;
    case 'round_end':
      stats.rounds += 1;
      break;
    case 'turn_end':
      stats.turns += 1;
      break;
    case 'artillery_damage':
      stats.artilleryHits += 1;
      stats.artilleryDamage += num(payload?.damage) ?? 0;
      break;
    case 'action_failed':
      stats.failedActions += 1;
      break;
    default:
      break;
  }
}

export function loadReplay(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const data = JSON.parse(text);
  // legacy: pure event array
  if (Array.isArray(data)) {
    return {
      format: 'legacy-event-array',
      schemaVersion: '1.0.0',
      gameId: null,
      mapId: null,
      playerNames: null,
      exportedAt: null,
      finalResult: null,
      events: data,
    };
  }
  return data;
}

export function extractMatch(filePath, version, fileName, reviewsByRecord) {
  const m = fileName.match(REPLAY_JSON_RE);
  if (!m) return null;
  const recordId = m[1].toLowerCase();
  const date = m[2];

  let data;
  try {
    data = loadReplay(filePath);
  } catch (err) {
    return {
      recordId,
      version,
      date,
      fileName,
      error: `parse_failed: ${err.message}`,
    };
  }

  const events = Array.isArray(data.events) ? data.events : [];
  const gameStart = events.find(e => e?.type === 'game_start');
  const gameOver = events.find(e => e?.type === 'game_over') ||
    [...events].reverse().find(e => e?.type === 'game_over');
  const gs = gameStart?.payload || {};
  const go = gameOver?.payload || {};

  const mapId =
    data.mapId ||
    gs.mapId ||
    gs.map?.id ||
    null;

  const mode = gs.mode || gs.map?.mode || 'standard';

  const playerNames = {
    ...(gs.playerNames || {}),
    ...(data.playerNames || {}),
  };

  // Discover seats from names, start payload, scores, rankings, turnOrder
  const seatSet = new Set([
    ...Object.keys(playerNames),
    ...Object.keys(gs.players || {}),
    ...Object.keys(gs.headquarters || {}),
    ...Object.keys(gs.resources || {}),
    ...(Array.isArray(gs.turnOrder) ? gs.turnOrder : []),
    ...Object.keys(data.finalResult?.scores || {}),
    ...Object.keys(go.scores || {}),
  ]);
  if (Array.isArray(go.rankings)) {
    for (const r of go.rankings) if (r?.playerId) seatSet.add(r.playerId);
  }
  // fallback classic duo
  if (seatSet.size === 0) {
    seatSet.add('player_a');
    seatSet.add('player_b');
  }

  const seats = [...seatSet].filter(s => /^player_[a-h]$/.test(s)).sort();

  // Resolve names if missing
  for (const seat of seats) {
    if (!playerNames[seat]) {
      const fromPlayers = gs.players?.[seat]?.name;
      if (fromPlayers) playerNames[seat] = fromPlayers;
    }
  }

  const finalResult = data.finalResult || null;
  const winner =
    finalResult?.winner ??
    go.winner ??
    null;
  let reason =
    finalResult?.reason ??
    go.reason ??
    null;
  // Infer legacy endings when payload only has winner.
  if (!reason && winner) {
    if (events.some(e => e?.type === 'headquarters_destroyed')) {
      reason = 'headquarters_destroyed';
    } else if (events.some(e => e?.type === 'player_eliminated')) {
      reason = 'last_player_standing';
    } else {
      reason = 'unknown';
    }
  }

  const scoresRaw = finalResult?.scores || go.scores || null;
  const rankingsRaw = Array.isArray(go.rankings) ? go.rankings : null;

  // Build per-seat rank/score/status
  const seatMeta = {};
  for (const seat of seats) {
    seatMeta[seat] = {
      playerId: seat,
      displayName: playerNames[seat] || seat,
      rank: null,
      status: null,
      score: scoresRaw ? scoreOf(scoresRaw[seat]) : null,
      isWinner: winner != null && seat === winner,
    };
  }

  if (rankingsRaw) {
    for (const r of rankingsRaw) {
      if (!r?.playerId || !seatMeta[r.playerId]) continue;
      seatMeta[r.playerId].rank = num(r.rank);
      seatMeta[r.playerId].status = r.status || null;
      if (r.score) seatMeta[r.playerId].score = scoreOf(r.score);
      if (num(r.rank) === 1) seatMeta[r.playerId].isWinner = true;
    }
  } else if (scoresRaw && seats.length > 0) {
    // rank by total desc; eliminated (ownHqHp 0 + not winner) still ranked
    const ordered = seats
      .map(id => ({ id, total: seatMeta[id].score?.total ?? -1 }))
      .sort((a, b) => b.total - a.total);
    ordered.forEach((row, i) => {
      seatMeta[row.id].rank = i + 1;
    });
    if (winner && seatMeta[winner]) {
      seatMeta[winner].rank = 1;
      // re-pack others after winner
      let next = 2;
      for (const row of ordered) {
        if (row.id === winner) continue;
        seatMeta[row.id].rank = next++;
      }
    }
  } else if (winner) {
    // only winner known (early V2)
    for (const seat of seats) {
      if (seat === winner) {
        seatMeta[seat].rank = 1;
        seatMeta[seat].status = 'active';
        seatMeta[seat].isWinner = true;
      } else {
        seatMeta[seat].rank = seats.length === 2 ? 2 : null;
        seatMeta[seat].status = 'unknown';
        seatMeta[seat].isWinner = false;
      }
    }
  }

  // Companion review MD → better agent/model, and terminated/deadlock flags
  const reviews = reviewsByRecord.get(recordId) || [];
  const reviewFlags = {
    terminated: reviews.some(r => r.result === 'terminated'),
    deadlock: reviews.some(r => r.result === 'deadlock'),
  };

  // identity: start from displayName, refine with MD when model matches
  const participants = seats.map(seat => {
    const meta = seatMeta[seat];
    let identity = parseDisplayName(meta.displayName);

    // try match review by rank first (multiplayer rank files)
    const byRank = reviews.find(
      r => r.rank != null && meta.rank != null && r.rank === meta.rank,
    );
    if (byRank) {
      identity = {
        displayName: meta.displayName,
        model: byRank.model || identity.model,
        agent: byRank.agent || identity.agent,
      };
    } else {
      // match by model key against displayName-derived model
      const byModel = reviews.filter(r => r.model === identity.model);
      if (byModel.length === 1) {
        identity = {
          displayName: meta.displayName,
          model: byModel[0].model,
          agent: byModel[0].agent || identity.agent,
        };
      } else if (identity.agent === 'UNKNOWN') {
        // match win/lose for 2p
        if (meta.isWinner) {
          const win = reviews.find(r => r.result === 'win');
          if (win) identity = { displayName: meta.displayName, model: win.model, agent: win.agent };
        } else if (meta.rank === 2 || (winner && seat !== winner)) {
          const lose = reviews.find(r => r.result === 'lose');
          if (lose) identity = { displayName: meta.displayName, model: lose.model, agent: lose.agent };
        }
      }
    }

    return {
      playerId: seat,
      displayName: meta.displayName,
      model: identity.model,
      agent: identity.agent,
      rank: meta.rank,
      status: meta.status,
      score: meta.score,
      isWinner: Boolean(meta.isWinner),
    };
  });

  // Event tallies (global + per seat when owner present)
  const eventStats = emptyEventStats();
  const perSeatEvents = Object.fromEntries(seats.map(s => [s, emptyEventStats()]));
  // unit owner index for attacks without owner field
  const unitOwner = new Map();
  // seed from game_start units
  const startUnits = gs.units;
  if (Array.isArray(startUnits)) {
    for (const u of startUnits) if (u?.id && u?.owner) unitOwner.set(u.id, u.owner);
  } else if (startUnits && typeof startUnits === 'object') {
    for (const u of Object.values(startUnits)) if (u?.id && u?.owner) unitOwner.set(u.id, u.owner);
  }

  let hqKills = 0;
  const eliminations = [];

  for (const ev of events) {
    const type = ev?.type;
    const payload = ev?.payload || {};
    tallyEvent(eventStats, type, payload);

    if (type === 'deploy' && payload.unitId && payload.owner) {
      unitOwner.set(payload.unitId, payload.owner);
      const seat = payload.owner;
      if (perSeatEvents[seat]) tallyEvent(perSeatEvents[seat], type, payload);
    } else if (type === 'move' || type === 'attack' || type === 'heal' || type === 'demolish' || type === 'terrain_demolished') {
      const owner =
        payload.owner ||
        unitOwner.get(payload.unitId) ||
        unitOwner.get(payload.attackerId) ||
        unitOwner.get(payload.supportId) ||
        null;
      if (owner && perSeatEvents[owner]) tallyEvent(perSeatEvents[owner], type, payload);
      else if (type !== 'attack') {
        /* global only already counted */
      }
      // 承伤归属到目标方（仅单位目标；HQ 承伤见比分 headquartersDamage）
      if (type === 'attack' && payload.hit !== false) {
        const targetOwner = unitOwner.get(payload.targetId);
        const dealt = num(payload.actualDamage) ?? num(payload.damage) ?? 0;
        if (targetOwner && perSeatEvents[targetOwner]) {
          perSeatEvents[targetOwner].damageTaken += dealt;
        }
      }
    } else if (type === 'income' || type === 'comeback_supply') {
      if (payload.owner && perSeatEvents[payload.owner]) {
        tallyEvent(perSeatEvents[payload.owner], type, payload);
      }
    } else if (type === 'control_point_captured' && payload.owner && perSeatEvents[payload.owner]) {
      tallyEvent(perSeatEvents[payload.owner], type, payload);
    } else if (type === 'unit_death' && payload.owner && perSeatEvents[payload.owner]) {
      tallyEvent(perSeatEvents[payload.owner], type, payload);
    } else if (type === 'artillery_damage' && payload.owner && perSeatEvents[payload.owner]) {
      tallyEvent(perSeatEvents[payload.owner], type, payload);
    } else if (type === 'action_failed' && payload.owner && perSeatEvents[payload.owner]) {
      tallyEvent(perSeatEvents[payload.owner], type, payload);
    }

    if (type === 'headquarters_destroyed') hqKills += 1;
    if (type === 'player_eliminated') {
      eliminations.push({
        playerId: payload.playerId ?? null,
        eliminatedBy: payload.eliminatedBy ?? null,
        reason: payload.reason ?? null,
      });
    }
  }

  // attach per-seat event stats onto participants
  for (const p of participants) {
    p.events = perSeatEvents[p.playerId] || emptyEventStats();
  }

  const completed = Boolean(gameOver) || Boolean(winner);
  const playerCount = participants.length;
  const schemaVersion = data.schemaVersion || 'unknown';
  const exportedAt = data.exportedAt || null;
  const gameId = data.gameId || gs.gameId || null;

  // duration from first/last event timestamps if present
  const ts0 = events[0]?.timestamp ?? null;
  const ts1 = events[events.length - 1]?.timestamp ?? null;

  return {
    recordId,
    version,
    date,
    fileName,
    filePath: filePath.replace(/\\/g, '/'),
    gameId,
    mapId: mapId || 'unknown',
    mode,
    schemaVersion,
    exportedAt,
    playerCount,
    playerNames,
    participants,
    winner,
    reason: reason || (completed ? 'unknown' : 'incomplete'),
    completed,
    eventCount: events.length,
    eventStats,
    eliminations,
    hqKills,
    reviewFlags,
    reviews: reviews.map(r => ({
      result: r.result,
      rank: r.rank,
      agent: r.agent,
      model: r.model,
      fileName: r.fileName,
    })),
    timestamps: { start: ts0, end: ts1 },
    // 原始事件流与单位归属索引：仅供娱乐统计等脚本做序列级挖掘（回合归属、
    // 一血归属等），aggregate() 输出的 stats.json 不含这两个字段。
    events,
    unitOwner,
  };
}

function emptyModelBucket(model) {
  return {
    model,
    games: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    top3: 0,
    rankSum: 0,
    rankCount: 0,
    duelGames: 0,
    duelWins: 0,
    duelLosses: 0,
    duelDraws: 0,
    multiGames: 0,
    multiPlacementSum: 0,
    scoreSum: 0,
    scoreCount: 0,
    hqDamageSum: 0,
    hqDamageCount: 0,
    agents: {},
    maps: {},
    versions: {},
    vs: {}, // opponentModel -> { games, wins }
    recent: [], // last few recordIds
  };
}

export function isDrawMatch(match) {
  return match.reason === 'turn_limit_draw' || match.reason === 'forced_adjudication_draw' || Boolean(match.reviewFlags?.deadlock);
}

/** 多人局名次归一化：第一名为 1，末名为 0，中间名次线性分布。 */
export function placementScore(rank, playerCount) {
  if (!Number.isInteger(rank) || playerCount < 3 || rank < 1 || rank > playerCount) return null;
  return (playerCount - rank) / (playerCount - 1);
}

export function isRankedMatch(match) {
  return Boolean(match.completed);
}

export function aggregate(matches) {
  const overview = {
    matchCount: 0,
    completedCount: 0,
    incompleteCount: 0,
    parseErrorCount: 0,
    playerCountDist: {},
    reasonDist: {},
    mapDist: {},
    modeDist: {},
    versionDist: {},
    schemaDist: {},
    totalEvents: 0,
    avgRounds: 0,
    dateMin: null,
    dateMax: null,
  };

  const models = new Map();
  const agents = new Map();
  const maps = new Map();
  const duelPairs = new Map(); // "a\0b"(a<b) -> { a, b, games, winsA, winsB }，BT 拟合输入

  const validMatches = [];

  for (const match of matches) {
    if (match.error) {
      overview.parseErrorCount += 1;
      continue;
    }
    validMatches.push(match);
    overview.matchCount += 1;
    if (match.completed) overview.completedCount += 1;
    else overview.incompleteCount += 1;

    overview.playerCountDist[match.playerCount] =
      (overview.playerCountDist[match.playerCount] || 0) + 1;
    overview.reasonDist[match.reason] = (overview.reasonDist[match.reason] || 0) + 1;
    overview.mapDist[match.mapId] = (overview.mapDist[match.mapId] || 0) + 1;
    overview.modeDist[match.mode] = (overview.modeDist[match.mode] || 0) + 1;
    overview.versionDist[match.version] = (overview.versionDist[match.version] || 0) + 1;
    overview.schemaDist[match.schemaVersion] =
      (overview.schemaDist[match.schemaVersion] || 0) + 1;
    overview.totalEvents += match.eventCount || 0;

    if (match.date) {
      if (!overview.dateMin || match.date < overview.dateMin) overview.dateMin = match.date;
      if (!overview.dateMax || match.date > overview.dateMax) overview.dateMax = match.date;
    }

    if (!maps.has(match.mapId)) {
      maps.set(match.mapId, {
        mapId: match.mapId,
        games: 0,
        reasons: {},
        playerCounts: {},
        avgRoundsSum: 0,
      });
    }
    const mapBucket = maps.get(match.mapId);
    mapBucket.games += 1;
    mapBucket.reasons[match.reason] = (mapBucket.reasons[match.reason] || 0) + 1;
    mapBucket.playerCounts[match.playerCount] =
      (mapBucket.playerCounts[match.playerCount] || 0) + 1;
    mapBucket.avgRoundsSum += match.eventStats?.rounds || 0;

    // Incomplete replays remain visible in the overview and match list, but do
    // not count as attempts or losses in competitive rankings.
    if (!isRankedMatch(match)) continue;

    // pairwise model matchups within this game
    const parts = match.participants || [];
    const isDraw = isDrawMatch(match);

    // BT 拟合输入：双人局的模型对战绩。镜像局（同模型左右互搏）无信息量、
    // 无胜者的异常局不进拟合，两者照常计入下方双人口径统计。
    if (parts.length === 2 && parts[0].model !== parts[1].model) {
      const [x, y] = parts;
      const xWin = !isDraw && (x.isWinner || x.rank === 1) ? 1 : 0;
      const yWin = !isDraw && (y.isWinner || y.rank === 1) ? 1 : 0;
      if (isDraw || xWin + yWin === 1) {
        const [a, b, wA, wB] = x.model < y.model
          ? [x.model, y.model, xWin, yWin]
          : [y.model, x.model, yWin, xWin];
        const key = `${a}\u0000${b}`;
        const pair = duelPairs.get(key) ?? { a, b, games: 0, winsA: 0, winsB: 0 };
        pair.games += 1;
        pair.winsA += wA + (isDraw ? 0.5 : 0);
        pair.winsB += wB + (isDraw ? 0.5 : 0);
        duelPairs.set(key, pair);
      }
    }

    for (const p of parts) {
      if (!models.has(p.model)) models.set(p.model, emptyModelBucket(p.model));
      const b = models.get(p.model);
      b.games += 1;
      b.agents[p.agent] = (b.agents[p.agent] || 0) + 1;
      b.maps[match.mapId] = (b.maps[match.mapId] || 0) + 1;
      b.versions[match.version] = (b.versions[match.version] || 0) + 1;
      b.recent.push(match.recordId);
      if (b.recent.length > 8) b.recent.shift();

      if (isDraw) b.draws += 1;
      else if (p.isWinner || p.rank === 1) b.wins += 1;
      else if (p.rank != null || match.completed) b.losses += 1;

      if (parts.length === 2) {
        b.duelGames += 1;
        if (isDraw) b.duelDraws += 1;
        else if (p.isWinner || p.rank === 1) b.duelWins += 1;
        else b.duelLosses += 1;
      } else if (parts.length >= 3) {
        const score = isDraw ? 0.5 : placementScore(p.rank, parts.length);
        if (score != null) {
          b.multiGames += 1;
          b.multiPlacementSum += score;
        }
      }

      if (p.rank != null && p.rank <= 3) b.top3 += 1;
      if (p.rank != null) {
        b.rankSum += p.rank;
        b.rankCount += 1;
      }
      if (p.score?.total != null) {
        b.scoreSum += p.score.total;
        b.scoreCount += 1;
      }
      if (p.score?.headquartersDamage != null) {
        b.hqDamageSum += p.score.headquartersDamage;
        b.hqDamageCount += 1;
      }

      // agent aggregate
      if (!agents.has(p.agent)) {
        agents.set(p.agent, { agent: p.agent, games: 0, wins: 0, models: {} });
      }
      const ag = agents.get(p.agent);
      ag.games += 1;
      if (!isDraw && (p.isWinner || p.rank === 1)) ag.wins += 1;
      ag.models[p.model] = (ag.models[p.model] || 0) + 1;

      // head-to-head: count vs every other participant
      for (const opp of parts) {
        if (opp.playerId === p.playerId) continue;
        if (!b.vs[opp.model]) b.vs[opp.model] = { games: 0, wins: 0 };
        b.vs[opp.model].games += 1;
        if ((p.isWinner || p.rank === 1) && !(opp.isWinner || opp.rank === 1)) {
          b.vs[opp.model].wins += 1;
        } else if (
          p.rank != null &&
          opp.rank != null &&
          p.rank < opp.rank
        ) {
          // ranked higher than this opponent
          b.vs[opp.model].wins += 1;
        }
      }
    }
  }

  const roundsTotal = validMatches.reduce((s, m) => s + (m.eventStats?.rounds || 0), 0);
  overview.avgRounds =
    validMatches.length > 0 ? round2(roundsTotal / validMatches.length) : 0;

  const btRatings = bradleyTerryRatings([...duelPairs.values()]);

  const modelLeaderboard = [...models.values()]
    .map(b => {
      const winRate = b.games > 0 ? b.wins / b.games : 0;
      const top3Rate = b.games > 0 ? b.top3 / b.games : 0;
      const avgRank = b.rankCount > 0 ? b.rankSum / b.rankCount : null;
      const avgScore = b.scoreCount > 0 ? b.scoreSum / b.scoreCount : null;
      const avgHqDamage = b.hqDamageCount > 0 ? b.hqDamageSum / b.hqDamageCount : null;
      const duelWinRate = b.duelGames > 0 ? b.duelWins / b.duelGames : null;
      const multiPlacement = b.multiGames > 0 ? b.multiPlacementSum / b.multiGames : null;
      return {
        model: b.model,
        games: b.games,
        wins: b.wins,
        losses: b.losses,
        draws: b.draws,
        top3: b.top3,
        winRate: round4(winRate),
        top3Rate: round4(top3Rate),
        avgRank: avgRank == null ? null : round2(avgRank),
        avgScore: avgScore == null ? null : round1(avgScore),
        avgHqDamage: avgHqDamage == null ? null : round1(avgHqDamage),
        duelGames: b.duelGames,
        duelWins: b.duelWins,
        duelLosses: b.duelLosses,
        duelDraws: b.duelDraws,
        duelWinRate: duelWinRate == null ? null : round4(duelWinRate),
        duelRating: b.duelGames > 0
          ? round4(wilsonLower(b.duelWins + b.duelDraws * 0.5, b.duelGames))
          : null,
        duelBtRating: btRatings.has(b.model) ? round1(btElo(btRatings.get(b.model))) : null,
        multiGames: b.multiGames,
        multiPlacement: multiPlacement == null ? null : round4(multiPlacement),
        multiRating: b.multiGames > 0
          ? round4(wilsonLower(b.multiPlacementSum, b.multiGames))
          : null,
        agents: b.agents,
        maps: b.maps,
        versions: b.versions,
        vs: b.vs,
        recent: b.recent,
      };
    })
    .sort((a, b) => {
      // 默认按 BT 评分排序；无跨模型对局的模型（BT 为 null）沉底，再按 Wilson 双人评分兜底。
      if (a.duelBtRating == null && b.duelBtRating != null) return 1;
      if (b.duelBtRating == null && a.duelBtRating != null) return -1;
      if (b.duelBtRating !== a.duelBtRating) return (b.duelBtRating ?? 0) - (a.duelBtRating ?? 0);
      if (b.duelRating !== a.duelRating) return (b.duelRating ?? 0) - (a.duelRating ?? 0);
      if (b.duelWins !== a.duelWins) return b.duelWins - a.duelWins;
      return b.duelGames - a.duelGames;
    })
    .map((row, i) => ({ rank: i + 1, ...row }));

  const agentLeaderboard = [...agents.values()]
    .map(a => ({
      agent: a.agent,
      agentName: AGENT_NAMES.get(a.agent) || a.agent,
      games: a.games,
      wins: a.wins,
      winRate: a.games > 0 ? round4(a.wins / a.games) : 0,
      models: a.models,
    }))
    .sort((a, b) => b.wins - a.wins || b.games - a.games);

  const mapStats = [...maps.values()]
    .map(m => ({
      mapId: m.mapId,
      games: m.games,
      reasons: m.reasons,
      playerCounts: m.playerCounts,
      avgRounds: m.games > 0 ? round2(m.avgRoundsSum / m.games) : 0,
    }))
    .sort((a, b) => b.games - a.games);

  // compact match list for UI table
  const matchSummaries = validMatches
    .slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.recordId < b.recordId ? 1 : -1))
    .map(m => ({
      recordId: m.recordId,
      version: m.version,
      date: m.date,
      fileName: m.fileName,
      gameId: m.gameId,
      mapId: m.mapId,
      mode: m.mode,
      schemaVersion: m.schemaVersion,
      playerCount: m.playerCount,
      winner: m.winner,
      reason: m.reason,
      completed: m.completed,
      eventCount: m.eventCount,
      rounds: m.eventStats?.rounds ?? 0,
      durationSec: durationSec(m),
      participants: m.participants.map(p => ({
        playerId: p.playerId,
        displayName: p.displayName,
        model: p.model,
        agent: p.agent,
        rank: p.rank,
        isWinner: p.isWinner,
        status: p.status,
        scoreTotal: p.score?.total ?? null,
        headquartersDamage: p.score?.headquartersDamage ?? null,
        artilleryDamage: p.events?.artilleryDamage ?? null,
      })),
      reviewFlags: m.reviewFlags,
    }));

  return {
    overview,
    modelLeaderboard,
    agentLeaderboard,
    mapStats,
    matches: matchSummaries,
  };
}

/** Wilson score lower bound (z≈1.96) for ranking with small samples. */
export function wilsonLower(successes, trials) {
  if (trials <= 0) return 0;
  const z = 1.96;
  const p = successes / trials;
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const centre = p + z2 / (2 * trials);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return (centre - margin) / denom;
}

/** Bradley-Terry 先验伪对局数：每个模型视作与「全场平均强度」虚拟对手打 K 场（K/2 胜）。 */
export const BT_PRIOR_GAMES = 4;

/** BT 强度 R 映射到 Elo 尺度：1000 = 全场平均水平，400 分差距 = 10 倍强度。 */
export function btElo(rating) {
  return 1000 + 400 * Math.log10(rating);
}

/**
 * Bradley-Terry 双人评分：对模型对加权战绩（平局按 0.5/0.5 拆分）做 MM 迭代最大后验拟合。
 * pairs 元素为 { a, b, games, winsA, winsB }（wins 已含 0.5×平），与 Wilson 评分的区别在于
 * 胜场按对手强度加权——赢强敌加分多于赢弱敌。Beta(K/2, K/2) 先验经强度恒为 1 的虚拟对手
 * 锚定尺度，返回 model -> R（全场几何均值 ≈ 1）；无任何跨模型对局的模型不在结果里。
 */
export function bradleyTerryRatings(pairs, { priorGames = BT_PRIOR_GAMES } = {}) {
  const names = [];
  const index = new Map();
  for (const pair of pairs) {
    for (const name of [pair.a, pair.b]) {
      if (!index.has(name)) {
        index.set(name, names.length);
        names.push(name);
      }
    }
  }
  const n = names.length;
  const oppGames = Array.from({ length: n }, () => new Map());
  const wins = new Array(n).fill(0);
  for (const pair of pairs) {
    const i = index.get(pair.a);
    const j = index.get(pair.b);
    if (i === j) continue;
    const games = pair.games || 0;
    oppGames[i].set(j, (oppGames[i].get(j) ?? 0) + games);
    oppGames[j].set(i, (oppGames[j].get(i) ?? 0) + games);
    wins[i] += pair.winsA || 0;
    wins[j] += pair.winsB || 0;
  }
  const priorWins = priorGames / 2;
  const ratings = new Array(n).fill(1);
  for (let iter = 0; iter < 20000; iter += 1) {
    let maxDelta = 0;
    const next = new Array(n);
    for (let i = 0; i < n; i += 1) {
      let denom = priorGames / (ratings[i] + 1); // 虚拟对手强度固定为 1
      for (const [j, games] of oppGames[i]) denom += games / (ratings[i] + ratings[j]);
      next[i] = (wins[i] + priorWins) / denom;
      maxDelta = Math.max(maxDelta, Math.abs(next[i] - ratings[i]));
    }
    for (let i = 0; i < n; i += 1) ratings[i] = next[i];
    if (maxDelta < 1e-12) break;
  }
  const result = new Map();
  for (let i = 0; i < n; i += 1) result.set(names[i], ratings[i]);
  return result;
}

/** 娱乐统计的时长有效性上限（3 天），两个脚本共用同一判定。 */
export const MAX_DURATION_SEC = 86400 * 3;

export function round1(n) {
  return Math.round(n * 10) / 10;
}
export function round2(n) {
  return Math.round(n * 100) / 100;
}
export function round4(n) {
  return Math.round(n * 10000) / 10000;
}

/** YYYYMMDD → YYYY-MM-DD */
export function fmtDate(yyyymmdd) {
  const s = String(yyyymmdd || '');
  if (s.length !== 8) return s;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** 秒数 → 中文时长（X分Y秒 / Y秒），非法值显示 — */
export function fmtDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m > 0) return `${m}分${s}秒`;
  return `${s}秒`;
}

/** 对局真实时长（秒），缺失或超出 MAX_DURATION_SEC 视为无效。 */
export function durationSec(m) {
  const ts = m.timestamps;
  if (!ts || typeof ts.start !== 'number' || typeof ts.end !== 'number') return null;
  if (!Number.isFinite(ts.start) || !Number.isFinite(ts.end)) return null;
  const ms = ts.end - ts.start;
  if (!Number.isFinite(ms)) return null;
  const sec = ms / 1000;
  return sec >= 0 && sec < MAX_DURATION_SEC ? sec : null;
}

export function collectReviews(versionDir) {
  const byRecord = new Map();
  let files;
  try {
    files = readdirSync(versionDir);
  } catch {
    return byRecord;
  }
  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const parsed = parseReviewFileName(f);
    if (!parsed) continue;
    if (!byRecord.has(parsed.recordId)) byRecord.set(parsed.recordId, []);
    byRecord.get(parsed.recordId).push(parsed);
  }
  return byRecord;
}

// 模型别名变化会改变缓存里已归一化的身份，升版本强制重建。
const STATS_CACHE_VERSION = 4;

/** 磁盘缓存只存 JSON：把 match.unitOwner（Map）编码成普通对象，读回时还原。 */
export function encodeMatchForCache(match) {
  if (!match || !(match.unitOwner instanceof Map)) return match;
  return { ...match, unitOwner: Object.fromEntries(match.unitOwner) };
}

export function decodeMatchFromCache(match) {
  if (!match || match.unitOwner instanceof Map) return match;
  return { ...match, unitOwner: new Map(Object.entries(match.unitOwner ?? {})) };
}

function loadStatsCache(file) {
  if (!file) return { version: STATS_CACHE_VERSION, records: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed?.version !== STATS_CACHE_VERSION || !parsed.records || typeof parsed.records !== 'object') {
      return { version: STATS_CACHE_VERSION, records: {} };
    }
    return parsed;
  } catch {
    return { version: STATS_CACHE_VERSION, records: {} };
  }
}

function saveStatsCache(file, cache) {
  if (!file) return;
  try {
    writeTextAtomic(file, `${JSON.stringify(cache)}\n`);
  } catch {
    // 缓存写失败只影响下一次运行速度，不阻断统计产物。
  }
}

/** 复盘 MD 的变化也影响 match.review 字段；用文件名+mtime+size 做版本签名。 */
function reviewSignature(dir, files) {
  const parts = [];
  for (const file of files) {
    if (!file.endsWith('.md')) continue;
    try {
      const st = statSync(join(dir, file));
      parts.push(`${file}:${st.mtimeMs}:${st.size}`);
    } catch {
      // 文件在扫描过程中消失：不加入签名，下一次运行会重建。
    }
  }
  return parts.sort().join('|');
}

/**
 * 扫描 opts.versions 下的回放 JSON（含对应复盘 MD），返回按日期/recordId
 * 升序排列的 match 数组与目录级警告。两个统计脚本共用同一采集层。
 *
 * 解析结果按 (绝对路径, mtime, size, 复盘签名) 缓存到 temp/stats-cache.json；
 * 第二次运行只 stat 文件，不重复 JSON.parse/extractMatch。`--full` 绕过缓存。
 */
export function collectMatches(opts) {
  const matches = [];
  const warnings = [];
  const cacheFile = opts.cacheFile === undefined ? DEFAULT_STATS_CACHE : opts.cacheFile;
  const useCache = !opts.full && cacheFile !== false;
  const cache = useCache ? loadStatsCache(cacheFile) : { version: STATS_CACHE_VERSION, records: {} };
  const seen = new Set();
  let dirty = !useCache;

  for (const version of opts.versions) {
    const dir = join(opts.records, version);
    let files;
    try {
      files = readdirSync(dir);
    } catch (err) {
      warnings.push(`skip ${version}: ${err.message}`);
      continue;
    }
    const reviews = collectReviews(dir);
    const reviewKey = reviewSignature(dir, files);
    for (const f of files) {
      if (!REPLAY_JSON_RE.test(f)) continue;
      const full = join(dir, f);
      let st;
      try {
        st = statSync(full);
        if (!st.isFile()) continue;
      } catch {
        continue;
      }
      seen.add(full);
      const cached = useCache ? cache.records[full] : null;
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size
        && cached.reviewSignature === reviewKey) {
        matches.push(decodeMatchFromCache(structuredClone(cached.match)));
        continue;
      }
      const match = extractMatch(full, version, f, reviews);
      if (!match) continue;
      matches.push(match);
      cache.records[full] = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        reviewSignature: reviewKey,
        match: structuredClone(encodeMatchForCache(match)),
      };
      dirty = true;
    }
  }

  // 删除已不存在的回放缓存，防止 records 清理后缓存常驻。
  for (const key of Object.keys(cache.records)) {
    if (!seen.has(key)) {
      delete cache.records[key];
      dirty = true;
    }
  }
  if (useCache && dirty) saveStatsCache(cacheFile, cache);

  matches.sort((a, b) => {
    const da = a.date || '';
    const db = b.date || '';
    if (da !== db) return da.localeCompare(db);
    return (a.recordId || '').localeCompare(b.recordId || '');
  });
  return { matches, warnings };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { matches, warnings } = collectMatches(opts);

  // 预检：records 缺失/路径写错时有效回放为 0，拒绝用空统计覆盖已跟踪产物。
  const validCount = matches.filter(m => !m.error).length;
  warnings.push(...assertCompleteInput(
    validCount === 0 ? [`${opts.records} 下无有效回放（versions=${opts.versions.join('/')}）`] : [],
    { allowIncomplete: opts.allowIncomplete },
  ));

  if (opts.dumpMatches) {
    writeTextAtomic(opts.dumpMatches, `${JSON.stringify({
      matches: matches.map(encodeMatchForCache),
      warnings,
    })}\n`);
  }

  const agg = aggregate(matches);

  const payload = {
    generatedAt: new Date().toISOString(),
    source: {
      versions: opts.versions,
      replayCount: matches.filter(m => !m.error).length,
      parseErrors: matches.filter(m => m.error).length,
    },
    warnings,
    overview: agg.overview,
    modelLeaderboard: agg.modelLeaderboard,
    agentNames: Object.fromEntries(AGENT_NAMES),
    agentLeaderboard: agg.agentLeaderboard,
    mapStats: agg.mapStats,
    matches: agg.matches,
  };

  writeJsonAtomic(opts.out, payload);

  console.log(
    `Wrote ${opts.out} — ${payload.source.replayCount} matches, ${payload.modelLeaderboard.length} models`,
  );
  if (warnings.length) console.warn('Warnings:\n' + warnings.map(w => `  - ${w}`).join('\n'));
  if (payload.source.parseErrors) {
    console.warn(`Parse errors: ${payload.source.parseErrors}`);
    for (const m of matches.filter(x => x.error)) {
      console.warn(`  ${m.fileName}: ${m.error}`);
    }
  }

  // print top 10 duel models for quick sanity check
  console.log('Top duel models:');
  for (const row of payload.modelLeaderboard.slice(0, 10)) {
    console.log(
      `  #${row.rank} ${row.model}  duel=${row.duelWins}W/${row.duelLosses}L/${row.duelDraws}D  games=${row.duelGames}  bt=${row.duelBtRating?.toFixed(1) ?? '-'}  wilson=${row.duelRating?.toFixed(3) ?? '-'}  multi=${row.multiRating?.toFixed(3) ?? '-'}`,
    );
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) runGeneratorMain(main);
