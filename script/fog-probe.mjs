// script/fog-probe.mjs
// 诊断工具：重放一局 fog 对战并逐轮打印真实盘面（仅用于开发分析，不参与决策）。
// 用法：node script/fog-probe.mjs <map> <players> <seed> <algoA> <algoB>
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadMaps } from '../src/config/loader.js';
import { addLobbyPlayer, createLobby } from '../src/state/store.js';
import { buildAdjudicationScores, startGame } from '../src/engine/engine.js';
import { commitAndMaybeResolve } from '../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDemolishAction, queueDeployAction,
  queueHealAction, queueMoveAction, queueWaitAction,
} from '../src/engine/planning.js';
import { fogProjectionFor, unitsForViewer } from '../src/engine/fog.js';
import { globalEventBus } from '../src/events/bus.js';
import { ALGORITHM_META, loadAlgorithm } from '../algorithms/registry.mjs';
import * as utils from '../algorithms/lib/game-utils.mjs';

loadMaps();

const [mapId, playersStr, seedStr, aSpec, bSpec] = process.argv.slice(2);
const players = Number(playersStr ?? 2);
const seed = Number(seedStr ?? 20000);

async function load(spec) {
  if (spec.startsWith('file:')) {
    const mod = await import(pathToFileURL(resolve(spec.slice(5))).href);
    return mod.default;
  }
  return loadAlgorithm(spec);
}

function mulberry32(s) {
  let a = s >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function view(game, owner) {
  const turn = { ...game.turn };
  delete turn.resolvedRound;
  delete turn.skipGuard;
  const myQueue = (game.plan?.queues?.[owner] ?? []).map(a => ({ ...a }));
  return {
    id: game.id, mapId: game.mapId, phase: game.phase, winner: game.winner,
    rules: game.rules,
    map: { grid: game.map.grid, orientation: game.map.orientation, radius: game.map.radius,
      terrainCells: game.map.terrainCells.map(c => ({ ...c })), cells: game.cells.map(c => ({ ...c })), id: game.mapId },
    cells: game.cells.map(c => ({ ...c })),
    units: unitsForViewer(game, owner).map(u => ({ ...u })),
    headquarters: Object.fromEntries(Object.entries(game.headquarters).map(([id, hq]) => [id, { ...hq }])),
    controlPoints: (game.controlPoints ?? []).map(p => ({ ...p })),
    players: Object.fromEntries(Object.entries(game.players).map(([id, p]) => [id, {
      status: p.status, name: p.name, turnOrder: p.turnOrder,
      ...(id === owner ? { stats: { ...p.stats } } : {}),
    }])),
    playerNames: { ...game.playerNames },
    resources: structuredClone(game.resources),
    turn, config: game.config,
    adjudication: { scores: game.players && Object.fromEntries(Object.entries(game.players).map(([id]) => [id, { total: buildAdjudicationScores(game)[id]?.total ?? 0, hidden: id !== owner }])) },
    plan: { queues: myQueue.length ? { [owner]: myQueue } : {}, myQueue, committed: [...(game.plan?.committed ?? [])] },
    fog: fogProjectionFor(game, owner),
    artillery: game.artillery ? structuredClone(game.artillery) : null,
  };
}

function enqueue(game, owner, action) {
  const p = action.payload ?? {};
  switch (action.type) {
    case 'attack': return queueAttackAction(game, owner, p.attackerId, p.q, p.r);
    case 'heal': return queueHealAction(game, owner, p.supportId, p.q, p.r);
    case 'move': return queueMoveAction(game, owner, p.unitId, p.q, p.r);
    case 'deploy': return queueDeployAction(game, owner, p.unitType, p.fromId, p.q, p.r);
    case 'demolish': return queueDemolishAction(game, owner, p.unitId, p.q, p.r);
    case 'wait': return queueWaitAction(game, owner);
    default: return { ok: false, code: 'unknown_action' };
  }
}

const A = await load(aSpec ?? 'fog-scout');
const B = await load(bSpec ?? 'fog-scout');
const modeArg = ['trench-run','dual-lanes','standoff'].includes(mapId) ? ['fog'] : [];
const game = createLobby(`probe-${mapId}-${seed}`, mapId, { maxPlayers: players, participate: true, playerName: 'P0' }, ...modeArg);
for (let i = 1; i < players; i++) addLobbyPlayer(game, `P${i}`);
const started = startGame(game, globalEventBus, mulberry32(seed));
if (!started.ok) throw new Error(started.code);
const seats = Object.keys(game.players);
console.log('map', mapId, 'players', players, 'seed', seed, 'mode', game.config.mode, 'turnOrder', game.turn.turnOrder);
console.log('HQs', game.headquarters, 'CPs', game.controlPoints.map(c => `${c.id}:${c.kind}@${c.q},${c.r}=${c.owner}`));
console.log('units', game.units.map(u => `${u.owner[7]} ${u.type}@${u.q},${u.r} hp${u.hp}`));

let passes = 0;
while (game.phase === 'active' && passes++ < 80) {
  const r = game.turn.roundNumber;
  const queues = {};
  for (const seat of game.turn.turnOrder) {
    if (game.players[seat]?.status !== 'active' || (game.plan?.committed ?? []).includes(seat)) continue;
    const algo = seat === seats[0] ? A : B;
    const rejected = new Set();
    let count = 0;
    while (count < game.config.balance.actionsPerTurn + 2 && rejected.size < 20) {
      const action = await algo.decide(view(game, seat), utils, { owner: seat });
      if (!action) break;
      const key = JSON.stringify(action);
      if (rejected.has(key)) break;
      const res = enqueue(game, seat, action);
      if (!res.ok) { rejected.add(key); console.log('  ILLEGAL', seat, action, res.code); break; }
      count++;
    }
    queues[seat] = (game.plan?.queues?.[seat] ?? []).map(a =>
      a.type === 'deploy' ? `D:${a.unitType}@${a.q},${a.r}`
        : a.type === 'wait' ? 'W' : `${a.type[0]}@${a.q},${a.r}`);
  }
  for (const seat of game.turn.turnOrder) {
    if (game.players[seat]?.status !== 'active' || (game.plan?.committed ?? []).includes(seat)) continue;
    const roundBefore = game.turn.roundNumber;
    commitAndMaybeResolve(game, globalEventBus, seat);
    if (game.turn.roundNumber !== roundBefore) break;
  }
  const scores = buildAdjudicationScores(game);
  console.log(`r${r} scores=${seats.map(s => `${s[7]}:${Math.round(scores[s]?.total ?? 0)}`).join(' ')}`
    + ` hq=${seats.map(s => game.headquarters[s]?.hp).join('/')}`
    + ` cps=${game.controlPoints.map(c => `${c.q},${c.r}:${c.owner?.[7] ?? '-'}`).join(' ')}`
    + ` units=${game.units.filter(u => u.alive).map(u => `${u.owner[7]}${u.type[0]}@${u.q},${u.r}:${u.hp}`).join(' ')}`);
  for (const [seat, plan] of Object.entries(queues)) console.log(`   ${seat}: ${plan.join(' ')}`);
}
console.log('RESULT', game.phase, game.winner, game.result?.reason, 'rounds', game.turn.roundNumber);
