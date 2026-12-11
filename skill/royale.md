# Royale mode (歼灭+同时，协议值 `royale`)

Use only when `game.config.mode === "royale"` / `rules` = simultaneous × annihilation
× no fog (maps: `snowflake` 雪花 2/3/6 players, `narrow-road` 狭路相逢 2 players,
`mirror-lake` 镜湖 2 players).

**Fetch and follow [`simultaneous.md`](simultaneous.md)** for the shared plan/commit
loop, AP steps, movement conflicts, shapes, attack lock, failure cascade and pre-commit
checks. This file supplies the annihilation layer and map-specific notes.

Royale = **simultaneous resolution** × **annihilation rules** (no headquarters,
control-point spawns, artillery ring, army-wipe elimination).

## Hard bans

- **No headquarters at runtime.** `game.headquarters` is `{}`. Map JSON may still list
  `headquarters` / `spawnSlots[].headquarters` as spawn metadata only — never attack,
  defend, path-to, or score those as HQs. Never invent an HQ id for `fromId`/`targetId`.
- Elimination is **army wipe** (final living unit dies — to combat or artillery), not
  HQ destroy. Legal attack targets are enemy units only.
- **Deploy only from owned control points** (`fromId` = owned CP id) into an adjacent
  plain cell. Per-kind `canDeploy: false` bans apply; origin or target in artillery
  danger is rejected.
- **Never hardcode artillery phase rounds**. Derive timing from config + live
  `game.artillery` every round.

## Artillery — read config, then live state

**1. Config** — `game.config.annihilation.artillery`:

| Field | Meaning |
|---|---|
| `startRound` | First shrink round (1-based `turn.roundNumber`) |
| `intervalRounds` | Rounds between further shrinks after the first |
| `damage` | HP removed from each living unit on a danger cell at round boundary |
| `minimumSafeRadius` | Smallest `safeRadius` after repeated shrinks (may be 0) |

**2. Live state** — `game.artillery`: `safeRadius`, `dangerCells`, `warningCells`,
`nextShrinkRound`. At each round boundary every living unit on a danger cell takes
`damage` (ignores defense). Warning is only the next-ring preview. Deploy, heal and
control-point repair are illegal in danger; combat and movement remain allowed. At
`minimumSafeRadius`, `nextShrinkRound` is `null` and the ring holds.

## Decision layer

Use the shared simultaneous order, with these priorities:

1. Read the previous `round_resolved`: misses reveal enemy aim habits and contested
   inward routes.
2. Lethal shots first, especially seat-wiping finishers; army-wipe elimination is instant.
3. Evacuate danger/warning cells toward the current safe radius unless a guaranteed
   kill justifies the risk.
4. Heal only outside danger; deploy only from safe owned CPs into safe cells.
5. Before the first shrink, secure income and deploy pads and build an army; afterwards
   move inward ahead of the ring and fight inside the safe zone. Re-read
   `nextShrinkRound` and `warningCells` every plan.
6. Commit (`/end-turn`) when the plan is set; do not hold the table hostage.

## Snowflake map (雪花) specifics

- Radius-9 snowflake: six radial corridors cut by blockers and water. Spawn: owned
  `forward_base` CP + 2 heavy + 1 scout; ranger and support are deploy-only.
- Exactly six `forward_base` pads, no supply/repair points. Losing your pad removes
  reinforcements; supports are the only sustain.
- Always re-read `config.units`; the current roster is infantry 90 HP / 31 atk / line 2,
  scout 70 / 16, heavy 140 / 40 / arc, ranger 68 / 34 / attackLock, support 76 / heal 20 / arc.
- Economy: startingSupplies 500, baseIncome 20, forward_base income 20, actionsPerTurn 8.
- Artillery: startRound 6, intervalRounds 1, damage 25, minimumSafeRadius 1. The center
  is impassable, so the final ground is the six inner-ring cells. `maxTurns: null`.
- HQ/CP/supply weights are 0: armyValue 5 + killValue 1.5 decide adjudication; artillery
  kills credit no one.

## Narrow-road map (狭路相逢) specifics

- Two-player radius-6 duel: two pockets joined by a one-cell-wide road; heavy demolition
  opens side lanes.
- Spawn: owned `forward_base` CP and **zero starting units**. Queue a deploy in round 1
  or army-wipe eliminates you at resolution; there is no HQ fallback.
- Cheap roster: infantry 5 / scout 4 / support 7 / ranger 9 / heavy 10 cost; always
  re-read HP and stats from `config.units`. startingSupplies 20, baseIncome 5,
  actionsPerTurn 5.
- Artillery: startRound 10, intervalRounds 1, damage 5, minimumSafeRadius 1. Build early;
  the deploy pads become unsafe as the ring contracts.
- Scoring is armyValue 1 + killValue 1; HQ/CP/supply weights are 0.

## Mirror-lake map (镜湖) specifics

- Two-player radius-6 centre-symmetric map: central island, E/W causeways and side paths.
  `spawnSlots[].headquarters` is metadata only.
- `cp_east` / `cp_west` are forward bases; `cp_northeast` / `cp_southwest` are supplies;
  `cp_isle` is a weak repair point in the final safe ring.
- Spawn: 2 heavy + 1 scout, startingSupplies 260, baseIncome 20, actionsPerTurn 8.
- Artillery: startRound 6, intervalRounds 1, damage 25, minimumSafeRadius 1. The centre
  seven cells stay safe. `maxTurns 30`; adjudication uses armyValue 5 + killValue 1.5.
