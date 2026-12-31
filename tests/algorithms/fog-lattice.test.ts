import { describe, expect, it } from "vitest";
import { loadMaps } from "../../src/config/loader.js";
import { createLobby, addLobbyPlayer } from "../../src/state/store.js";
import { startGame } from "../../src/engine/engine.js";
import { EventBus } from "../../src/events/bus.js";
import { sanitizeGameForResponse } from "../../src/api/auth.js";
import { queueAttackAction, queueDeployAction, queueHealAction, queueMoveAction, queueWaitAction } from "../../src/engine/planning.js";
import lattice from "../../algorithms/builtin/fog-lattice.mjs";
import * as utils from "../../algorithms/lib/game-utils.mjs";

loadMaps();

function setup() {
  const game = createLobby("fog-lattice-test", "fog-harbor", { maxPlayers: 2, participate: true, playerName: "A" }, "fog");
  addLobbyPlayer(game, "B");
  expect(startGame(game, new EventBus(), () => 0.25).ok).toBe(true);
  return game;
}

function enqueue(game: any, owner: string, action: any) {
  const p = action.payload ?? {};
  switch (action.type) {
    case "attack": return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r);
    case "heal": return queueHealAction(game, owner as never, p.supportId, p.q, p.r);
    case "move": return queueMoveAction(game, owner as never, p.unitId, p.q, p.r);
    case "deploy": return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r);
    case "wait": return queueWaitAction(game, owner as never);
    default: return { ok: false, code: "unknown_action" };
  }
}

describe("fog-lattice", () => {
  it("returns only legal projected actions within the runtime budget", async () => {
    const game = setup();
    const owner = "player_a";
    const view: any = sanitizeGameForResponse(game, owner, { events: false });
    const timings: number[] = [];
    for (let i = 0; i < game.config.balance.actionsPerTurn; i++) {
      const started = performance.now();
      const action = await lattice.decide(view, utils, { owner, diagnostics: {} });
      timings.push(performance.now() - started);
      if (!action) break;
      const result = enqueue(game, owner, action);
      expect(result.ok, JSON.stringify(action)).toBe(true);
      view.plan.myQueue.push(structuredClone(result.data));
    }
    expect(timings.length).toBeGreaterThan(0);
    expect(Math.max(...timings)).toBeLessThan(100);
    expect(view.plan.myQueue.length).toBeLessThanOrEqual(game.config.balance.actionsPerTurn);
  });

  it("does not use hidden units from the full game state", async () => {
    const game = setup();
    const owner = "player_a";
    const view: any = sanitizeGameForResponse(game, owner, { events: false });
    const hidden = game.units.filter(unit => unit.owner !== owner && !view.units.some((shown: any) => shown.id === unit.id));
    expect(hidden.length).toBeGreaterThan(0);
    view.fog.lastSeen = [];
    const action = await lattice.decide(view, utils, { owner, diagnostics: {} });
    if (action?.type === "attack") {
      expect(view.units.some((unit: any) => unit.id === action.payload.attackerId)).toBe(true);
    }
  });
});
