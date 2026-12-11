# Simultaneous mode (同时模式，协议值 `simultaneous`)

Use only when `game.config.mode === "simultaneous"` / `rules` = simultaneous ×
headquarters × no fog. Current built-in maps: `standoff` 对峙之地 (2/3/6 players),
`molten-throne` 熔池王座 (2 players), `mistpine` 雾杉疏林 (2 players) and
`longbow-gallery` 长弓回廊 (2 players).

**Also fetch and follow [`simultaneous.md`](simultaneous.md)** for the shared plan/commit
loop, AP steps, movement conflicts, shapes, failure cascade and pre-commit checks.

This mode has headquarters and **no artillery / no army-wipe elimination / no komi**.
Deploy from your HQ or an owned CP (subject to `deployFromHq` and per-kind `canDeploy`).
Destroying an HQ eliminates its owner; last living player wins; at `maxTurns` adjudicate
by the shared score formula.

**Map-specific values are not interchangeable.** Read only the subsection for your
`mapId`; never apply one map's unit table or economy to another. All numbers are
snapshots — re-read `config.units` and `config.balance` before acting.

## Map specifics

Read `game.mapId` first. Only the matching subsection applies. Numbers below are
snapshots — always re-read `config.units`, `config.balance`, and `config.controlPoints`.

### `standoff` (对峙之地)

Only when `game.mapId === "standoff"`; supports 2/3/6 players.

- Radius-5 hexagon (~91 cells), six-fold symmetric. `layouts`: 2 players opposite corners,
  3 alternating, 6 all. Spawn: HQ + 2 infantry + 1 scout — **heavy, ranger and support are
  deploy-only** on this map; your composition is an economy decision.
- Control points: center `cp_center` (`repair`) + one `supply` point per corner axis
  (`cp_1`..`cp_6`). The center is the flashpoint for prediction-fire brawls.
- Roster (per-map numbers — always re-read `config.units`; healing uses `healRange` when configured and otherwise falls back to `attackRange`):
  | unit | HP | atk | def | move | range | shape / ability |
  |---|---:|---:|---:|---:|---:|---|
  | infantry | 90 | 31 | 7 | 2 | 2 | `line` 2 — 直线轰击前方两格；费用55 |
  | scout | 60 | 16 | 4 | 3 | 1 | `single` — 单格，快速占点；费用42 |
  | heavy | 140 | 40 | 9 | 2 | 1 | `arc` — 横扫周围三格扇形；费用100 |
  | ranger | 68 | 38 | 3 | 2 | 3 | `single` + **锁定**（未逃出射程必命中）；费用80 |
  | support | 76 | 10 | 5 | 2 | 2 | `healShape` `arc` — 区域治疗三格，治疗力20；费用68 |
  HQ: HP 200, defense 6.
- Balance: `startingSupplies 120`, `baseIncome 8`, supply control-point income 8 (repair center income 6), `actionsPerTurn 5`,
  `maxTurns 15`, comeback supplies from round 4 (40% gap → +12/round). Adjudication weights
  favor CPs (60, mostly time-averaged hold) and HQ damage (5), with army at 0.35, supplies 0,
  and kills at 0.15 per killed-unit cost (last hit).
  Move ranges are short by design (most units 2, scouts 3): escaping a `line`/`arc` footprint or a
  ranger's lock bubble costs the mover's whole action, so pure kiting cannot win.
- Win conditions (standard HQ rules): destroy an enemy HQ to eliminate them; last player
  standing wins; at round 15 adjudicate by score. No artillery, no army-wipe elimination.
  On an unlimited map (`config.balance.maxTurns === null`) `round_resolved.gameOver` stays
  `false` every round — only elimination or the host's `/force-adjudicate` ends the game.

**Do not apply this roster or economy to any other simultaneous map.**

### `molten-throne` (熔池王座)

Only when `game.mapId === "molten-throne"`; 2-player layout only (no 3/6-player support).

- Radius-6 hexagon (127 cells), 180° rotational symmetry, so neither seat has a spawn advantage.
  The center is a `water` pool; the north-west and south-east corners are sealed by
  `blocker`/`water`. All fighting is pushed through the middle.
- Control points: 24 total — 16 `supply` (income 1, `canDeploy: false`), 4 `repair`
  (income 1, repair 5, `canDeploy: false`) and 4 `forward_base` (income 4, deploy discount 9,
  deploy allowed).
- Deployment: `deployFromHq: false` and supply/repair points are banned as origins —
  **only owned forward bases can deploy**, so their ownership is your reinforcement route.
- Spawn: HQ 200 HP / defense 3; 5 scouts + 1 support. Heavy and ranger are deployment options,
  not starting units.
- Roster (snapshot — re-read `config.units`; this map configures **no** `attackShape`,
  `healShape` or `attackLock`, so every attack and heal uses the default `single` shape;
  support healing falls back to `attackRange` = 1):
  | unit | HP | atk | def | move | range | shape / ability |
  |---|---:|---:|---:|---:|---:|---|
  | infantry | 90 | 24 | 7 | 3 | 1 | `single` — 单格；费用42 |
  | scout | 34 | 21 | 4 | 4 | 1 | `single` — 单格，快速占点；费用35，两刀互杀 |
  | heavy | 140 | 31 | 12 | 2 | 1 | `single` — 单格；费用88 |
  | ranger | 68 | 34 | 3 | 2 | 3 | `single` — 单格远程；费用72（本图无锁定） |
  | support | 78 | 8 | 5 | 3 | 1 | `single` — 单格治疗，治疗力20；费用56 |
  HQ: HP 200, defense 3 — doubling the HP is the anti-snipe lever: a lone ranger needs 7 attacks
  (7 rounds at one attack per round, 4 rounds for a pair) instead of 3, so a rush has to commit
  real forces while you contest points.
- Balance: `startingSupplies 30`, `baseIncome 5`, `actionsPerTurn 4`, `maxTurns 20`,
  `damageVarianceRange 5`, `healVarianceRange 10`, comeback supplies from round 4
  (15% gap → +12/round). Adjudication weights: `enemyHqDamage 1`, `ownHqHp 2`,
  `controlPoint 75`, `armyValue 2`, `supplies 0`, `killValue 0.5` per killed-unit cost.
  CPs dominate the score and HQ damage is almost cosmetic, so map control — not HQ sniping —
  is the route to an adjudication win. The whole roster also sits ≈15% below its previous
  attack values (the lowest of the standard-scale maps; the scout stays at 21, still above the
  other maps' 16), so unit-vs-unit kills each take one more hit while the doubled HQ needs 7-12
  hits per attacker: kills are slow by design and standing on points pays better.
- Win conditions (standard HQ rules): destroy an enemy HQ to eliminate them; last player
  standing wins; at round 20 adjudicate by score. No artillery, no army-wipe elimination.

### `mistpine` (雾杉疏林)

Only when `game.mapId === "mistpine"`; 2-player layout only.

- Radius-9 hexagon (271 cells), 180° rotational symmetry. The map has **no control points at
  all**. Its 45 impassable cells are 5 water cells (the centre cell plus two mirrored
  2-cell ponds) and 40 `blocker` trees forming 34 clusters (six 2-cell pairs, 28 singles);
  no cluster grows beyond two cells, so the forest gives point obstacles (they block movement,
  not fire) without creating a wall or a fixed choke. The centre water cell keeps the exact middle impassable, and the two HQs
  sit on the opposite map corners, 18 hexes apart.
- Deployment: `startingSupplies 0`, `baseIncome 0`, `deployFromHq: false`, no control points and
  every control-point type has `canDeploy: false` / zero income. There is **no reinforcement
  and no economy for the whole game** — the 34 starting units are the entire army. Do not queue
  `/deploy`; it cannot find a legal origin.
- Spawn: HQ 180 HP / defense 5, with a 34-unit army spread from the home edge into the centre
  columns: **13 infantry, 5 scouts, 5 heavy, 7 rangers, 4 supports**. Both seats are exact 180°
  mirrors of each other; four forward units already reach `q >= 0`, so first contact can come
  early despite the 18-hex HQ gap.
- Roster (snapshot — re-read `config.units`; all simultaneous combat shapes are enabled):
  | unit | HP | atk | def | move | range | shape / ability |
  |---|---:|---:|---:|---:|---:|---|
  | infantry | 68 | 31 | 7 | 2 | 2 | `line` 2 — 直线轰击前方两格；费用55 |
  | scout | 45 | 16 | 4 | 3 | 1 | `single` — 单格；费用42 |
  | heavy | 105 | 40 | 9 | 2 | 1 | `arc` — 横扫周围三格扇形；费用100 |
  | ranger | 51 | 38 | 3 | 2 | 3 | `single` + **锁定**（未逃出射程必命中）；费用80 |
  | support | 57 | 10 | 5 | 2 | 2 | `healShape` `arc` — 区域治疗三格，治疗力20；费用68 |
- Balance: `actionsPerTurn 12`, `attacksPerUnit 1`, `maxTurns 30`, `damageVarianceRange 5`,
  `healVarianceRange 3`. Adjudication weights: `enemyHqDamage 10`, `ownHqHp 3`,
  `controlPoint 0`, `armyValue 3`, `supplies 0`, `killValue 2` per killed-unit cost.
  Because there is no replacement stream, every loss permanently changes the score and the
  board; preserve high-value units and plan several action points ahead.
- Win conditions (standard HQ rules): destroy the enemy HQ to eliminate them; last player
  standing wins; at round 30 adjudicate by HQ damage, surviving army value and kills.

### `longbow-gallery` (长弓回廊)

Only when `game.mapId === "longbow-gallery"`; 2-player layout only.

- Radius-7 hexagon (169 cells), 180° rotationally symmetric: 54 `blocker` cells form broken
  rock corridors that block movement **but not fire**; the two HQs sit on opposite map corners
  at (-7,0) and (7,0), 14 hexes apart. Terrain, control points and both spawn armies are exact
  180° mirrors, so neither seat has a positional advantage.
- Control points: 4 total — two `forward_base` (East/West Eagle Nest at (3,0) and (-3,0)) and
  two `repair` (south/north workshops at (-1,3) and (1,-3)). No `supply` point exists on the
  board even though the type is configured.
- Deployment: `deployFromHq` is not set, so the HQ **and** any owned CP (including `repair`)
  are legal origins. `forward_base` gives a 14-supply deploy discount (the forward ranger
  reinforcement route); `repair` heals 8 HP at the round boundary.
- Spawn: HQ 200 HP / defense 6; each seat starts with 1 heavy, 2 rangers and 2 infantry.
  The heavy at (-6,0)/(6,0) is boxed in by three blockers, so its first action must be
  `demolish`; clearing (-5,0)/(5,0) opens the direct route to the forward base (6→4 steps)
  and, if both sides do it, an extra middle lane.
- Roster (per-map numbers — always re-read `config.units`; healing uses `healRange` when
  configured and otherwise falls back to `attackRange`):
  | unit | HP | atk | def | move | range | shape / ability |
  |---|---:|---:|---:|---:|---:|---|
  | infantry | 96 | 24 | 8 | 1 | 1 | `single` — 单格；费用50，可占点 |
  | scout | 60 | 16 | 4 | 2 | 1 | `single` — 单格，快速占点；费用42 |
  | heavy | 150 | 30 | 14 | 2 | 1 | `single` — 单格肉盾；费用98 |
  | ranger | 76 | 46 | 4 | 2 | 4 | `single` — 单格远程，射程固定 4；费用58 |
  | support | 78 | 10 | 5 | 1 | 1 | `single` — 单格治疗，治疗力24，`healRange` 3；费用64 |
  HQ: HP 200, defense 6.
  This map configures **no** `attackShape`, `healShape` or `attackLock`, so every attack and
  heal uses the default `single` shape; support sets `healRange: 3` (otherwise it would fall
  back to `attackRange` = 1).
- Balance: `startingSupplies 90`, `baseIncome 10`, CP income 6, `actionsPerTurn 4`,
  `attacksPerUnit 1`, `maxTurns 16`, `damageVarianceRange 2`, `healVarianceRange 4`,
  comeback supplies from round 4 (35% gap → +10/round). Adjudication weights:
  `enemyHqDamage 4`, `ownHqHp 2`, `controlPoint 30`, `armyValue 3`, `supplies 0`,
  `killValue 2.5` per killed-unit cost.
  The map is built around the ranger's fixed range 4: every other unit moves only 1–2 hexes,
  so closing from the edge of the ranger's range to melee range costs the attacker 2–3 whole
  rounds while the ranger fires every round. Rangers are deliberately fragile (76 HP / 4 def):
  two ranger shots (42×2) kill one, and a heavy (move 2) with support (`healRange` 3) can push
  a corridor. Cheap rangers (58) plus the forward-base discount make ranged fire the
  reinforcement plan; the low `controlPoint` weight plus high `killValue` and HQ damage mean
  fighting the enemy army — not standing on points — decides the adjudication. Do not walk
  melee units into the open: use `wait` to time prediction fire and keep rangers out of cells
  the enemy can predictably shell.
- Win conditions (standard HQ rules): destroy the enemy HQ to eliminate them; last player
  standing wins; at round 16 adjudicate by score. No artillery, no army-wipe elimination.

**Do not apply this roster or economy to any other simultaneous map.**


## Using the shared skeleton in this variant

The planning checklist, decision order and pre-commit sanity pass live in
[`simultaneous.md`](simultaneous.md) and apply here unchanged — do not re-derive them from this
file. Two steps of the skeleton's decision order read as follows for a headquarters variant:

- Step 3 (**HQ pressure**) applies: line/arc/single fire onto enemy HQ hexes; HQs never move, so
  any shot with an enemy HQ in range/coverage is a guaranteed hit.
- Step 6 (**deploy**) uses this mode's origins — your HQ or an owned CP, subject to `deployFromHq`
  and per-kind `canDeploy` (see the map subsections above). The annihilation-variant restriction
  to "safe owned CPs only" does not apply here.
