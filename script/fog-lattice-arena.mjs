// 迷雾算法真实引擎压力跑批。输出每次决策耗时与非法动作计数。
import { appendFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadMaps } from "../src/config/loader.js";
import { createLobby, addLobbyPlayer } from "../src/state/store.js";
import { startGame } from "../src/engine/engine.js";
import { EventBus } from "../src/events/bus.js";
import { sanitizeGameForResponse } from "../src/api/auth.js";
import { commitAndMaybeResolve } from "../src/engine/simultaneous.js";
import * as planning from "../src/engine/planning.js";
import lattice from "../algorithms/builtin/fog-lattice.mjs";
import scout from "../algorithms/builtin/fog-scout.mjs";
import * as utils from "../algorithms/lib/game-utils.mjs";
function rng(seed) { let n = seed >>> 0; return () => { n = (Math.imul(1664525, n) + 1013904223) >>> 0; return n / 4294967296; }; }
function enqueue(game, owner, action) { const p = action.payload ?? {}; if (action.type === "attack") return planning.queueAttackAction(game, owner, p.attackerId, p.q, p.r); if (action.type === "heal") return planning.queueHealAction(game, owner, p.supportId, p.q, p.r); if (action.type === "move") return planning.queueMoveAction(game, owner, p.unitId, p.q, p.r); if (action.type === "deploy") return planning.queueDeployAction(game, owner, p.unitType, p.fromId, p.q, p.r); if (action.type === "wait") return planning.queueWaitAction(game, owner); return { ok: false, code: "unknown_action" }; }
export async function play(mapId = "fog-harbor", seed = 20261231) { loadMaps(); const game = createLobby("lattice-" + mapId + "-" + seed, mapId, { maxPlayers: 2, participate: true, playerName: "A" }, "fog"); addLobbyPlayer(game, "B"); const bus = new EventBus(); startGame(game, bus, rng(seed)); const times = [], illegal = []; while (game.phase === "active") { for (const owner of game.turn.turnOrder) { const view = sanitizeGameForResponse(game, owner, { events: false }); const algorithm = owner === game.turn.turnOrder[0] ? lattice : scout; for (;;) { const started = performance.now(); const action = await algorithm.decide(view, utils, { owner, diagnostics: {} }); times.push(performance.now() - started); if (!action) break; const result = enqueue(game, owner, action); if (!result.ok) { illegal.push(result.code); break; } view.plan.myQueue.push(structuredClone(result.data)); } } for (const owner of game.turn.turnOrder) commitAndMaybeResolve(game, bus, owner); } const sorted = [...times].sort((a, b) => a - b); return { mapId, seed, winner: game.winner, rounds: game.turn.roundNumber, illegal, p50: sorted[Math.floor(sorted.length * .5)] ?? 0, p95: sorted[Math.floor(sorted.length * .95)] ?? 0, max: Math.max(...times, 0) }; }
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) { const [map = "fog-harbor", seed = "20261231"] = process.argv.slice(2); const out = await play(map, Number(seed)); mkdirSync("temp/lattice", { recursive: true }); appendFileSync("temp/lattice/results.jsonl", JSON.stringify(out) + "\n"); console.log(out); }
