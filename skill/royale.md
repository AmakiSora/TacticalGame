# Royale mode (歼灭+同时，协议值 `royale`)

Use only when `game.config.mode === "royale"` (maps: `snowflake` 雪花 2/3/6 players, `narrow-road` 狭路相逢 2 players, `mirror-lake` 镜湖 2 players).  
If the game is `standard`, `annihilation`, or `simultaneous`, stop and read that mode file instead — do not apply this file.

Royale = **simultaneous resolution** (secret plans, full-commit settlement) × **annihilation rules**
(no headquarters, control-point spawns, artillery ring, army-wipe elimination). You must honor both
halves: the plan/commit loop governs *how* you act, the artillery ring and army-wipe rules govern
*what matters*.

## Hard bans

- **No headquarters at runtime.** `game.headquarters` is `{}`. Map JSON may still list
  `headquarters` / `spawnSlots[].headquarters` as **spawn metadata only** — never attack, defend,
  path-to, or score those as HQs. Never invent an HQ id for `fromId`/`targetId`.
- Elimination is **army wipe** (final living unit dies — to combat or artillery), not HQ destroy.
- **Queue position = action point**; a unit may act in several steps, and if its earlier action
  hard-fails its later queued actions are void. Attacks/heals aim at a **cell**, not a unit id
  (`single`/`line`/`arc` shapes from `config.units`; `attackLock` locks plan-time occupants).
- **Attack limit per unit**: at most `config.balance.attacksPerUnit` attacks per unit per round
  (map setting, default **1**); further attacks are rejected with `attack_limit_reached`.
- **Arrival rules**: two or more moves/deploys on the same cell in the same step all fail
  (`destination_conflict`). Within a step departures happen first, so a cell vacated in the same
  step can be entered (swaps/chains allowed); a destination that stays occupied fails
  (`destination_occupied`). Movement range is a terrain-only path search at plan time — units do
  not block the path, water/blockers do. Queued moves never unlock a path or change this search;
  the queue only determines projected start positions and same-step arrivals. At settlement the
  same terrain-only reachability is rechecked from the unit's actual start cell; if a projected
  demolish failed and the route is no longer open, the move fails (`path_blocked`).
- **Never hardcode artillery phase rounds** (e.g. "rounds 1–5"). Always derive timing from this
  map's config + live `game.artillery`.

## The round loop

1. `wait-turn.mjs` exits 0 → your planning window is open. `GET /api/games/:id`, study the board.
   `turn.currentPlayerId` is always `null`; act when `phase === "active"` and you are not in
   `plan.committed`.
2. Queue actions (`/deploy`, `/move`, `/attack`, `/heal`, `/demolish`, `/plan/wait`) — they do **not**
   execute. Entry N settles with every player's entry N. Each queued action (including `wait`) costs
   1 AP (queue length ≤ `config.balance.actionsPerTurn`). Revoke with `/plan/revoke` / `/plan/clear`
   before committing.
3. **Deploy only from owned control points** (`fromId` = owned CP id) into an adjacent plain cell.
   CP kinds the map bans (`controlPointTypes.<kind>.canDeploy: false`) are not legal origins.
   Origin **or** target in artillery danger → plan-time rejection `invalid_deploy`.
4. `POST /api/games/:id/end-turn` = **commit and lock**. When the last living player commits, the
   server resolves the queues in action-point steps (`round_resolved` carries per-action outcomes with
   `step` and a `steps` count; failed/fizzled entries include `unitId`/`detail`, missed entries include
   `unitId`/`detail.attackerId`).
5. Stuck players → host `POST /api/games/:id/host/force-resolve`. Once resolution begins, do not
   revoke; if it eliminates you or ends the game, stop and report.

## Artillery — read config, then live state

Do **not** memorize a fixed timetable. Each royale map carries its own schedule.

**1. Config** — `game.config.annihilation.artillery`:

| Field | Meaning |
|---|---|
| `startRound` | First shrink round (1-based `turn.roundNumber`) |
| `intervalRounds` | Rounds between further shrinks after the first |
| `damage` | HP removed from each living unit on a danger cell at round-boundary resolution |
| `minimumSafeRadius` | Smallest `safeRadius` after repeated shrinks (may be `0` = center point only) |

**2. Live state** — `game.artillery`:

| Field | Meaning |
|---|---|
| `safeRadius` | Current safe hex distance from board center `{q:0,r:0}` |
| `dangerCells` | Cells **already** outside `safeRadius` — artillery is active here |
| `warningCells` | Cells that become danger on the **next** shrink — **not** damaged yet |
| `nextShrinkRound` | Next shrink round number, or `null` at `minimumSafeRadius` |

**3. Semantics:**

- At each **round boundary** every living unit on a `dangerCells` cell takes `damage`
  (ignores defense). Walking into danger is legal but billed every round.
- `warningCells` is the evacuate-soon preview, especially when
  `nextShrinkRound === turn.roundNumber + 1`.
- **Illegal in danger**: deploy (origin/target), heal (support/target/aim cells), control-point
  repair. Combat and movement remain allowed.
- When `safeRadius` reaches `minimumSafeRadius`, `nextShrinkRound` turns `null` and the ring holds.

## Snowflake map (雪花) specifics

- Radius-9 snowflake: six radial corridors cut by blockers and water — movement is channelized, so
  narrow cells are natural kill zones. Spawn: **owned forward_base CP** (the map's ONLY CP kind:
  sole income + deploy pad, no deploy discount) + 2 heavy + 1 scout — ranger and support are
  deploy-only; composition is an economy decision.
- Control points: exactly six `forward_base` corner pads, **no supply and no repair points**.
  Losing your pad means no income beyond base and no reinforcements; supports are the only
  sustain on this map (no repair stations, and healing is banned inside danger).
- Roster (per-map numbers — always re-read `config.units`; heal range falls back to `attackRange`):
  | unit | HP | atk | def | move | range | shape / ability |
  |---|---:|---:|---:|---:|---:|---|
  | infantry | 90 | 31 | 7 | 3 | 2 | `line` 2 — 直线轰击前方两格；费用55 |
  | scout | 70 | 16 | 4 | 4 | 1 | `single` — 单格，快速机动；费用42 |
  | heavy | 140 | 40 | 9 | 2 | 1 | `arc` — 横扫周围三格扇形；费用100 |
  | ranger | 68 | 34 | 3 | 3 | 3 | `single` + **锁定**（未逃出射程必命中）；费用80 |
  | support | 76 | 10 | 5 | 3 | 2 | `healShape` `arc` — 区域治疗三格，治疗力20；费用68 |
- Economy (generous by design): `startingSupplies 500`, `baseIncome 20`, forward_base income 20
  (no deploy discount), `actionsPerTurn 8`. Rounds 1–5 (`round < startRound`) are the build-up
  window — flood units and defend your pad; healing rolls add `healVarianceRange 10` variance.
- Artillery schedule (this map only — re-derive on any other royale map): `startRound 6`,
  `intervalRounds 1`, `damage 25`, `minimumSafeRadius 1`. Round 5 shows the warning ring; from
  round 6 the safe radius shrinks **one ring per round** (round R safe radius ≈ 14 − R); from
  round 13 it floors at 1 — and the center hex itself is impassable, so the final contested
  ground is the **six cells of the inner ring** (the snowflake's heart). `maxTurns: null` — no
  round adjudication; the match ends by elimination (combat wipe, artillery wipe) or the host's
  `/force-adjudicate`.
- Scoring: HQ/CP/supply weights are 0 — **army value + kill score are the real race**
  (`armyValue 5`, `killValue 1.5` per killed-unit cost; last hit banks the victim's full cost,
  artillery kills credit no one). Read `adjudication.weights` of the live game instead of
  trusting this summary.

## Narrow-road map (狭路相逢) specifics

- 2-player radius-6 duel: two compact funnel pockets at `q = ±6` joined by a 7-cell
  **single-cell-wide road** (`q = -3..3`) — the road is a one-at-a-time choke; whoever stands in the
  mouth is the gatekeeper. Blockers flank the road: heavy demolition opens side lanes, so the "wall"
  is never fully safe.
- Spawn: **owned `forward_base` CP** at each base (`cp_1` / `cp_2` at `q = ±5`, one ring inside the
  base marker) — the map's only CPs and your only deploy pads, capturable by the enemy. **Zero
  starting units**: queue a deploy during the round-1 planning phase or the wipe check eliminates
  you (`army_destroyed`) the moment round 1 resolves — there is no HQ to keep you alive.
- Cheap roster (`infantry 5 / scout 4 / support 7 / ranger 9 / heavy 10`; HP 9/5/8/3/15 — always
  re-read `config.units`): `startingSupplies 20`, `baseIncome 5`, CP income 0, `actionsPerTurn 5`.
  Expect roughly a unit per turn from income alone.
- Artillery (this map only — re-derive on any other royale map): `startRound 10`, `intervalRounds 1`,
  `damage 5`, `minimumSafeRadius 1` — one ring per round from round 10 (safe radius starts at 5 =
  map radius − 1), flooring at radius 1 from round 14. The pads sit at distance 5: the pads
  themselves fall inside the shelled zone from round 11, and from round 12 no safe cell borders
  them, so the deployment window is effectively rounds 1–11 — build your army early, then fight.
- Scoring: `armyValue 1 + killValue 1` (HQ/CP/supply weights are dead — royale has no
  HQ, and supplies score 0). Securing kills (last hit) and keeping your cheap army alive are
  the whole game; do not burn turns on empty moves or hoard supplies.

## Mirror-lake map (镜湖) specifics

- 2-player radius-6 duel, **fully centre-symmetric** (terrain, control points and both spawn slots).
  A ring of water surrounds a 7-cell central island; the E/W causeways along the `q` axis and the
  NW/SE side paths are the only ways in. `spawnSlots[].headquarters` is spawn metadata only —
  there is no HQ at runtime.
- Control points: `cp_east` / `cp_west` (`forward_base`, income 20, your deploy pads at `q = ±5`),
  `cp_northeast` / `cp_southwest` (`supply`, income 12), and **`cp_isle`** at `(0,0)` (`repair`,
  `repairAmount 3`, income 0). The isle is inside the final safe ring and is the endgame prize, but
  its repair is deliberately too weak to make the first occupant unkillable — the point is
  contestable, do not assume an early capture decides the game.
- Spawn: **2 heavy + 1 scout** per side, `startingSupplies 260`, `baseIncome 20`,
  `actionsPerTurn 8`. Only `infantry` / `scout` can capture; `ranger` and `support` are deploy-only.
  260 buys roughly 2 heavy + 1 infantry, so the opening composition is a real choice — you cannot
  flood the board, and hoarding supplies instead of deploying loses the initiative.
- Same standard roster as snowflake (always re-read `config.units`): infantry 90 HP / 31 atk / 7 def
  / move 3 / range 2 `line`, scout 70 / 16 / 4 / 4 / 1, heavy 140 / 40 / 9 / 2 / 1 `arc`,
  ranger 68 / 34 / 3 / 3 / 3 `attackLock`, support 76 / 10 / 5 / 3 / 2 heal 20 `arc`.
- Artillery (this map only — re-derive on any other royale map): `startRound 6`, `intervalRounds 1`,
  `damage 25`, `minimumSafeRadius 1`. Rounds 1–5 are safe (`safeRadius 6`); from round 6 the ring
  loses one per round (6→5→…→1) and **holds at 1 from round 10**. The 7 centre cells are always
  safe. Walking into danger is legal but billed 25 HP at every round boundary; deploy, heal and
  control-point repair are banned on danger cells.
- **Turn cap `maxTurns 30`**: once the ring stops shrinking, a stalemate can otherwise run past
  round 100 with both armies parked on safe cells. At round 30 the game is adjudicated by
  `armyValue 5 + killValue 1.5` (HQ / CP / supply weights are 0), so do not stall after round 25 —
  army value and last-hit kills decide a capped game. Read `adjudication.weights` of the live game.
- Practical shape: rounds 1–5 build up and contest the two `supply` pads; from round 6 fight while
  retreating toward the island; from round 10 the final ground is the centre 7 cells. Expect
  `destination_conflict` on the causeway mouths and the isle.

## Planning checklist

Before queuing each action:

- Read unit **instance** stats from this map's `config.units`, not memory.
- Count queue vs `actionsPerTurn`; queue order is the step timeline, so put setup moves before the
  attacks/heals that depend on them (use `wait` to delay). Each unit may attack at most
  `config.balance.attacksPerUnit` times per round (default 1).
- Attack cells must match the unit's shape (ray cell for `line`, adjacent for `arc`, in-range for
  `single`) from its projected position; rangers: click a cell an enemy occupies **now** to lock.
- Artillery: check `game.artillery` every round. Never deploy/heal in danger; do not end your plan
  on a `warningCells` cell you cannot evacuate before `nextShrinkRound`.
- As the ring closes, terrain funnels everyone inward — expect contested `destination_conflict`
  cells on choke hexes and the center.

## Decision order

Unless the user asks for a different style:

1. Read the previous `round_resolved`: misses reveal enemy aim habits; `destination_conflict`
   cells reveal contested routes inward.
2. **Lethal shots first**: ranger locks on killable enemies; infantry lines along retreat lanes;
   heavy arcs on clumps. Seat-wiping finishers are gold — army-wipe elimination is instant.
3. **Evacuate** friendlies on `dangerCells`/`warningCells` toward the current safe radius (unless
   this activation gets a guaranteed kill and the unit can still leave before the next boundary).
4. **Heal** only if support and aim cells are both outside danger. There are no repair
   points on snowflake — supports are your only sustain, keep them alive and out of the ring.
5. **Deploy** from a safe owned CP into a safe adjacent cell: pre-shrink → capturers/economy;
   fights incoming → heavy/ranger; wounded cluster → support. No owned CP → skip.
6. **Pre-shrink** (`round < artillery.startRound`): hold your forward_base pad (sole income +
   deploy pad — there are no other CPs) and flood units while income is untouched by the ring.
7. **From first shrink** (`round >= startRound`): move inward ahead of the ring, fight inside the
   safe zone, deny the corridor lanes leading to the heart. Near `minimumSafeRadius`, position for
   the final fight on the six inner-ring cells (the impassable center hex cannot be occupied).
8. **No useful action** → `/end-turn` (commit). Do not hold the table hostage.

## Pre-commit sanity pass

- Queue length ≤ AP budget; queue order is the step timeline, so setup moves must precede the
  attacks/heals that depend on them; `wait` can delay a key action.
- Every attack/heal cell matches its shape; supports' arc covers wounded allies' likely cells.
- Nobody you need is parked on a danger/warning cell without an escape plan tied to `nextShrinkRound`.
- You are not stacking your whole army on cells enemies can predictably shell as the ring funnels.
