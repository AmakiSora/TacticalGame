# Royale mode (歼灭+同时，协议值 `royale`)

Use only when `game.config.mode === "royale"` / `rules` = simultaneous × annihilation
× no fog (maps: `snowflake` 雪花 2/3/6 players, `narrow-road` 狭路相逢 2 players,
`mirror-lake` 镜湖 2 players, `trench-run` 战壕 2 players in its royale variant — the same
map's default mode is sequential `annihilation`).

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
`damage` (ignores defense). `warningCells` is populated only when the next shrink is
exactly one round away (`nextShrinkRound === turn.roundNumber + 1`). Deploy, heal and
control-point repair are illegal in danger; combat and movement remain allowed. At
`minimumSafeRadius`, `nextShrinkRound` is `null` and the ring holds.

## Snowflake map (雪花) specifics

- Radius-9 snowflake: six radial corridors cut by blockers and water. Spawn: owned
  `forward_base` CP + 2 heavy + 1 scout; ranger and support are deploy-only.
- Exactly six `forward_base` pads, no supply/repair points. Losing your pad removes
  deploy rights; supports are the only healing source on this map.
- Always re-read `config.units`; the current roster is infantry 90 HP / 31 atk / line 2,
  scout 70 / 16, heavy 140 / 40 / arc, ranger 68 / 34 / attackLock, support 76 / heal 20 / arc.
- Economy: startingSupplies 500, baseIncome 20, forward_base income 20, actionsPerTurn 8.
- Artillery: startRound 6, intervalRounds 1, damage 25, minimumSafeRadius 1. At round
  R ≥ 6 the safe radius is `14 − R`, flooring at 1 from round 13. The center
  is impassable, so the final ground is the six inner-ring cells. `maxTurns: null`.
- HQ/CP/supply weights are 0: armyValue 5 + killValue 1.5 decide adjudication; artillery
  kills credit no one.

## Narrow-road map (狭路相逢) specifics

- Two-player radius-6 duel: two pockets joined by a one-cell-wide road; heavy demolition
  opens side lanes.
- Spawn: owned `forward_base` CP and **zero starting units**. A seat with no living unit at
  resolution is army-wipe eliminated; a round-1 deploy is the only way to have a unit at the
  first resolution, and there is no HQ fallback.
- Cheap roster: infantry 5 / scout 4 / support 7 / ranger 9 / heavy 10 cost; always
  re-read HP and stats from `config.units`. startingSupplies 20, baseIncome 5,
  actionsPerTurn 5.
- Artillery: startRound 10, intervalRounds 1, damage 5, minimumSafeRadius 1. Pads sit at
  distance 5: they are safe through round 10 (the last round they can be a deploy
  origin); from round 11 the pads are danger cells, and from round 12 no safe cell borders them.
- Scoring is armyValue 1 + killValue 1; HQ/CP/supply weights are 0.

## Mirror-lake map (镜湖) specifics

- Two-player radius-6 centre-symmetric map: central island, E/W causeways and side paths.
  `spawnSlots[].headquarters` is metadata only.
- `cp_east` / `cp_west` are forward bases; `cp_northeast` / `cp_southwest` are supplies;
  `cp_isle` is a weak repair point in the final safe ring.
- Spawn: 2 heavy + 1 scout, startingSupplies 260, baseIncome 20, actionsPerTurn 8.
- Artillery: startRound 6, intervalRounds 1, damage 25, minimumSafeRadius 1. Rounds 1–5
  are safe (`safeRadius 6`); from round 6 the ring loses one per round (6→5→…→1) and
  holds at 1 from round 10. The centre seven cells stay safe. `maxTurns 30`; adjudication
  uses armyValue 5 + killValue 1.5.

## Trench-run map (战壕) specifics

Only when `game.mapId === "trench-run"` and `game.config.mode === "royale"`. The map's default
mode is sequential `annihilation`; its `royale` variant swaps in the simultaneous roster and
economy below while keeping the corridor, the control points, the spawn slots and the artillery
ring. `spawnSlots[].headquarters` (west `(-7,3)`, east `(7,-3)`) are spawn metadata only.

- Radius 8: a three-cell-wide serpentine corridor (83 playable cells) with two diagonal side
  lanes; four `blocker` and four `water` cells; the corridor crosses the centre, so every ring
  from 0 to 8 has standable cells.
- Spawn: owned `forward_base` CP (`fb_w` / `fb_e`, ring 7) + 2 infantry + 1 heavy. Each half also
  holds a repair point (ring 6, +10) and two supply points (rings 3–4); all CPs are deploy
  origins while owned and safe.
- Always re-read `config.units`; the royale roster is infantry 90 HP / 31 atk / range 2 / line 2,
  scout 70 / 16 / move 4, heavy 140 / 40 / arc, ranger 68 / 34 / attackLock, support 76 / heal 20 /
  arc; movement 3 (scout 4, heavy 2).
- Economy: startingSupplies 90, baseIncome 8, forward_base income 4, supply income 8, repair
  income 0, actionsPerTurn 5, no komi, no comeback supplies.
- Artillery: startRound 3, intervalRounds 2, damage 20, minimumSafeRadius 0. Rounds 1–2 are safe
  (`safeRadius 8`); the ring loses one every two rounds from round 3 (8→7→…→0) and reaches the
  centre cell at round 17. The spawn bases (ring 7) become danger at round 5, the repair points at
  round 7, the outer supply points (ring 4) at round 11 and the inner ones (ring 3) at round 13 —
  from round 13 on no control point is a legal deploy origin. `maxTurns 22`.
- HQ/CP/supply weights are 0: armyValue 2 + killValue 0.5 decide adjudication; artillery kills
  credit no one.
