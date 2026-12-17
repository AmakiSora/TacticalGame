# Simultaneous turn skeleton (同时回合规则骨架)

This file is the shared authority for **every** simultaneous game: `simultaneous`
(同时模式), `royale` (歼灭+同时), and `fog` (迷雾+同时). Fetch the selected mode file
first, then follow this skeleton together with that mode's elimination/fog layer.
The active elimination rule is decided by `rules.elim` (or the preset name), not by
whether this skeleton mentions another mode.

`simultaneous` without another layer is the headquarters variant — read its per-map
values from [`simultaneous-hq.md`](simultaneous-hq.md). `royale` overlays
army-wipe/artillery rules ([`royale.md`](royale.md)); `fog` overlays server-side vision
projection ([`fog.md`](fog.md)). Do not apply a layer that the selected mode does not declare.

## The round loop

1. `wait-turn.mjs` exits 0 → your planning window is open (`phase === "active"` and your
   seat is not in `plan.committed`). `GET /api/games/:id`, study the board.
2. Queue actions one by one (they do **not** execute): `/deploy`, `/move`, `/attack`, `/heal`, `/demolish`, `/plan/wait`.
   - **Queue position is the action point.** The 1st entry settles at step 1, the 2nd at step 2, and so on. A unit may appear in several steps (move at step 1, attack at step 2, …); only one action per player per step.
   - Every response returns `{ ok, queued, queue }` — `queue` is your current plan (only you can see it).
   - `POST /api/games/:id/plan/wait` (empty body) appends a **wait** entry: it costs 1 AP and does nothing, so you can delay a key action to a later step.
   - **Deploy origins follow the selected elimination layer**: headquarters variants allow
     your HQ **or** an owned CP; annihilation variants allow **only** an owned CP. A map may
     set `balance.deployFromHq: false` — the HQ is then **not** legal as `fromId`
     (plan-time rejection `invalid_deploy`), only owned CPs are. Per-kind deploy bans
     (`balance.controlPointTypes.<kind>.canDeploy: false`) apply the same way — owned CPs of such
     kinds are not legal `fromId`. Whether the target cell is currently occupied is only checked at
     settlement (it may be vacated earlier in the round).
   - Made a mistake? `POST /api/games/:id/plan/revoke` with `{ "actionId": ... }` removes one queued action;
     `POST /api/games/:id/plan/clear` empties the whole plan; `POST /api/games/:id/plan/reorder` with
     `{ "actionIds": [...] }` atomically reorders the current queue (must be a permutation; rejected orders
     leave the plan untouched). Revoking re-validates the remaining steps: if a later action depended on the
     removed one (e.g. attack only in range after its move), the revoke is rejected and the queue is unchanged —
     remove the dependent action first.
3. `POST /api/games/:id/end-turn` = **commit and lock**. Response `{ committed: true, resolved, roundNumber }`.
   A plan may be committed at any queue length, including empty; `wait` entries still cost AP
   and unused AP does not carry over.
   - After committing: further queueing returns `403 not_your_turn`; committing again returns `409 already_committed`.
   - When the **last** living player commits, `resolved: true` and the server resolves the round immediately.
4. Re-fetch state and read the new events (or `/events`). `round_resolved` summarizes every
   player's outcomes per action (`executed` / `failed` / `missed` / `fizzled`). Each result
   carries `actionId` and, for unit-bound actions, `unitId`; `failed`/`fizzled` also include a
   `detail` object (`unitType`, `fromQ/fromR`, target `q/r`, deploy `fromId`), while `missed`
   includes `detail.attackerId`. Then the next planning window opens (`round_start`); run
   `wait-turn.mjs` again per your polling decision.
5. Stuck because someone stopped submitting? Ask the host to `POST /api/games/:id/host/force-resolve`
   (resolves now; uncommitted players participate with whatever they had queued at that moment,
   possibly nothing).
   Immediately re-read the new state and `round_resolved`/`round_start` events. Once resolution
   begins, do not try to revoke or clear that round's plan. If resolution causes an elimination or
   `game_over`, stop acting and report the result.

## Hard rules (differ from sequential modes)

- **Queue position = action point**: entry 1 settles at step 1, entry 2 at step 2, and so on.
  Every living player's step-k action settles at the same time; nobody starts step k+1 until
  step k is fully resolved. Each queued action (including `wait`) costs 1 AP; queue length ≤
  `config.balance.actionsPerTurn` (`standoff`: **5**, `molten-throne`: **4**,
  `mistpine`: **12**, `longbow-gallery`: **4**, `dual-lanes`: **5**; always use the live value).
  In simultaneous mode `turn.currentPlayerId` and `turn.currentOwner` are always `null`; do not use
  `turn.actionsUsed` — use `plan.myQueue.length`.
- **A unit may act in several steps**: e.g. move at step 1 and attack at step 2, or move → attack →
  move across three steps. Each step still holds at most one action per player, and a unit can
  only have one action in a given step. Deployed units have no unit id to reference during planning,
  so they cannot be given further actions in the round they appear.
- **Attack limit per unit**: a unit may queue at most `config.balance.attacksPerUnit` attacks per
  round (map setting, default **1**); a further attack is rejected with `attack_limit_reached`, so a
  single unit cannot dump every AP into repeat-firing one target. Moves/heals/waits are still limited
  only by the shared AP budget.
- **Failure cascade**: if a unit's earlier action hard-fails (move blocked/occupied, invalid target,
  unit gone, …), every later queued action of that unit in this round is **void** and still costs its
  AP (`action_failed`, reason `previous_action_failed`). Missed attacks and heals with nobody to heal
  are not hard failures and do not void later steps.
- **Attacks aim at a cell/direction, not a unit**: `POST /attack { "attackerId": "...", "q": 3, "r": 0 }`.
  Plan-time range/shape is checked from the attacker's **projected** position (after its earlier queued
  moves), so move-then-attack works. What you may click depends on the unit's configured `attackShape`
  in `config.units` (see the subsection for your `game.mapId`; units with no `attackShape` default to
  `single` = any cell within `attackRange`):
  - `single` — one cell within `attackRange`. At settlement the shot hits whatever **enemy**
    unit or enemy HQ occupies that cell after this step's moves/deploys settle: an enemy that was there
    at plan time and moves away → **miss**; an empty cell an enemy moves into → **hit**
    (prediction fire); friendly/own entity or still-empty cell → no effect. No friendly fire.
  - `line` (infantry) — the clicked cell must lie on one of the 6 straight rays from the
    attacker; the shot covers the first `length` cells (`standoff` infantry: 2; use this map's
    configured `length`) along that ray.
    **Every enemy in the covered cells takes a full independent damage roll** — dodging a line
    means clearing the whole ray, not sidestepping one hex.
  - `arc` (heavy) — click an adjacent cell to pick a direction; the shot covers that cell and
    its two adjacent neighbours (3 cells around the attacker).
  - `attackLock` (ranger) — if an **enemy unit** stands on the clicked cell at plan time, the
    shot **locks onto it**: at settlement it hits that unit wherever it ended up, as long as it
    did not escape the attacker's `attackRange` bubble; escaping the bubble is the only dodge
    (`missed`, reason `target_escaped`). If the locked target died or was eliminated in an earlier
    step, the shot simply misses (`missed`, reason `target_gone`, event still `locked: true`) — it
    never degrades into a cell attack on whoever moved into the cell afterwards.
    If no enemy unit is on the clicked cell at plan time, the shot is a normal cell attack: at
    settlement it hits any enemy unit or headquarters in the covered cells; locking is only the
    extra tracking effect.
  - Attack events carry `shape` (`single/line/arc`), `locked: true` for lock shots, and the step number.
- **Arrival rules within one step**: all moves/deploys of that step are declared together.
  Two or more arrivals on the same cell all fail (`destination_conflict`). An arrival fails if the
  destination is still a blocker (`destination_blocked`) or is occupied by a headquarters / a unit
  that is not moving out this step (`destination_occupied`). Because the step resolves **departures
  first**, a unit may enter a cell vacated in the same step; swaps and chains are allowed. If a
  vacating move fails (including `path_blocked` when its projected demolish did not clear the
  route), arrivals that depended on that cell fail too (`destination_occupied`) — two units never
  end a step stacked on one cell. Failed attempts are NOT
  refunded (AP spent, no supplies deducted for failed deploys). Every failed, missed, or fizzled
  queued action still consumes its step/AP.
- **Movement range uses terrain-only path search at plan time**: water/blocker cells block the
  path; units and headquarters do **not** block it. The destination may be occupied when you queue
  it — settlement decides whether it was vacated in time. You cannot queue a destination beyond
  `moveRange` or one that needs to cross water/blockers (unless your own earlier demolish cleared it
  and that demolish actually succeeds).
  At settlement the same terrain-only reachability is rechecked from the unit's actual start cell;
  if a projected demolish failed and the route is no longer open, the move fails (`path_blocked`)
  instead of crossing the intact blocker.
  Queued moves never unlock a path or change this search — it ignores units entirely. The queue
  only determines each unit's projected start position for later steps and same-step arrivals (a
  cell vacated in that step can be entered).
- **Demolish changes terrain from the next step on**: a blocker cleared at step k is walkable at step k+1.
- **Heals are area effects aimed at a cell/direction**: `POST /heal { "supportId": "...", "q": 1, "r": 0 }`
  (NOT `targetId` — that is the sequential-mode body). The coverage shape comes from
  `healShape` in `config.units` (`standoff` support: `arc`; `molten-throne` support has no
  `healShape`, so `single`; default is `single`). Plan-time only checks shape/range from the support's
  projected position. At settlement every **wounded** friendly on the final covered cells receives its
  own heal roll; if targets moved off the coverage the heal fizzles (`out_of_range`), if everyone left
  is at full HP the reason is `already_healthy`, and healing in an artillery danger zone fizzles with
  reason `artillery_zone`.
- **Damage and heals settle as simultaneous net HP within each step**: target HP = HP + heals − all
  incoming damage; survives if > 0. Two units attacking each other's cells can kill each other in the
  same step; an attacker that dies in the step still fires its own shot.
- **Deterministic step phases**: queue-list order is execution priority by step, and within a step the
  server resolves fixed sub-phases in the opening `turnOrder` when a tie needs an order, so replays are
  deterministic. That `turnOrder` follows the lobby seat order, so a host who arranges seats also sets the
  tie-break order. There is **no first player** in this mode: seat order means spawn slot + in-step tie-break
  only, and `firstSeat` is always 0. Each step: cascade check → deployments and movements (arrival solver) → demolish →
  attacks and net healing → deaths/elimination. After the last step: control-point capture → round
  adjudication → comeback supplies → next-round income and repair. `round_resolved` carries a `steps`
  count and each outcome carries its `step`.
- **Income is symmetric**: round 1 has NO income; from round 2 on, every living player receives
  income + repair-CP healing at the round boundary, all at once.
- **Capture**: at the end of resolution, any of your `canCapture` units standing on a CP you do
  not own flips it (same as sequential end-of-turn capture, but for everyone at once).
- **Visibility**: in `simultaneous` and `royale` the full board is public; in `fog`,
  [`fog.md`](fog.md) overrides this with the server-side vision projection. Other players' queues are hidden in every mode. `GET /api/games/:id`
  shows `plan.myQueue` (yours), `plan.committed` (who locked in — public), never their contents.
  Do NOT try to infer enemy plans from the API; reason from the board.

## Planning checklist

Mechanical constraints to verify before queuing each action (which actions to queue is your decision):

- Read unit **instance** stats from this map's config (`config.units`), not memory — and do not
  reuse another map's roster.
- Queue length ≤ `config.balance.actionsPerTurn`; every entry (including `wait`) costs 1 AP,
  failed or not. Use `plan.myQueue.length`, not `turn.actionsUsed`.
- Queue position is the step: entry N settles with everyone else's entry N. An action that
  depends on an earlier move/demolish of the same unit must be queued after it; plan-time
  range/shape checks use the attacker's **projected** position after its earlier queued moves.
- If a unit's earlier action hard-fails, its later entries this round are void
  (`previous_action_failed`) and still cost their AP.
- A unit may queue at most `config.balance.attacksPerUnit` attacks per round (default 1;
  `attack_limit_reached`).
- Check the unit's `attackShape` / `healShape` / `attackLock` in `config.units` before picking
  an aim cell; on maps without these fields every attack/heal is `single`.
- Heal coverage: `arc` covers the 3 cells around the aim direction, `single` the aimed cell.
  At settlement each wounded friendly on a covered cell is healed; targets that moved off the
  coverage fizzle (`out_of_range`).
- The round resolves only when every living player has committed (or the host force-resolves);
  an uncommitted plan holds the round for everyone.

## Pre-commit sanity pass

These checks describe what is legal to queue and what can still fail at settlement; they are not
action recommendations.

- Queue length ≤ AP budget; one action per player per step.
- Dependent actions (move→attack, demolish→move) appear after the actions they depend on.
- Every attack cell matches that attacker's shape (ray cell for `line`, adjacent for `arc`,
  in-range for `single`) from its **projected** position; heal aim covers the intended cells
  under the support's `healShape`.
- Occupied destinations are legal to queue but fail at settlement unless vacated earlier in
  the round (departures resolve first; same-step swaps and chains are allowed).
- Failed, missed and fizzled entries still consume their step and AP.
