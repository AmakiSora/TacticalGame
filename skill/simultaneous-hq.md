# Simultaneous mode (同时模式，协议值 `simultaneous`)

Use only when `game.config.mode === "simultaneous"` / `rules` = simultaneous ×
headquarters × no fog. Current built-in maps: `standoff` 对峙之地 (2/3/6 players; the same map
also has a `fog` variant),
`molten-throne` 熔池王座 (2 players), `mistpine` 雾杉疏林 (2 players),
`longbow-gallery` 长弓回廊 (2 players) and `dual-lanes` 双线抉择 (2 players; also supports
standard and fog).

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

Only when `game.mapId === "standoff"`; supports 2/3/6 players. (The same board also runs as the
`fog` variant — see [`fog.md`](fog.md); that variant compresses vision, extends the game to 18 rounds
and lowers base / supply income to 6. The numbers below are the simultaneous mode only.)

- Radius-5 hexagon (~91 cells), six-fold symmetric. `layouts`: 2 players opposite corners,
  3 alternating, 6 all. Spawn: HQ + 2 infantry + 1 scout — **heavy, ranger and support are
  deploy-only** on this map.
- Control points: center `cp_center` (`repair`) + one `supply` point per corner axis
  (`cp_1`..`cp_6`).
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
  `maxTurns 15`, comeback supplies from round 4 (40% gap → +12/round). Adjudication weights:
  `controlPoint 60` (mostly time-averaged hold), `enemyHqDamage 5`, `armyValue 0.35`,
  `supplies 0`, `killValue 0.15` per killed-unit cost (last hit).
- Win conditions (standard HQ rules): destroy an enemy HQ to eliminate them; last player
  standing wins; at round 15 adjudicate by score. No artillery, no army-wipe elimination.
  On an unlimited map (`config.balance.maxTurns === null`) `round_resolved.gameOver` stays
  `false` every round — only elimination or the host's `/force-adjudicate` ends the game.

**Do not apply this roster or economy to any other simultaneous map.**

### `molten-throne` (熔池王座)

Only when `game.mapId === "molten-throne"`; 2-player layout only (no 3/6-player support).

- Radius-6 hexagon (127 cells), 180° rotational symmetry, so neither seat has a spawn advantage.
  The center is a `water` pool; the north-west and south-east corners are sealed by
  `blocker`/`water`.
- Control points: 24 total — 16 `supply` (income 1, `canDeploy: false`), 4 `repair`
  (income 1, repair 5, `canDeploy: false`) and 4 `forward_base` (income 4, deploy discount 9,
  deploy allowed).
- Deployment: `deployFromHq: false` and supply/repair points are banned as origins —
  **only owned forward bases can deploy**.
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
  HQ: HP 200, defense 3.
- Balance: `startingSupplies 30`, `baseIncome 5`, `actionsPerTurn 4`, `maxTurns 20`,
  `damageVarianceRange 5`, `healVarianceRange 10`, comeback supplies from round 4
  (15% gap → +12/round). Adjudication weights: `enemyHqDamage 1`, `ownHqHp 2`,
  `controlPoint 75`, `armyValue 2`, `supplies 0`, `killValue 0.5` per killed-unit cost.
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
  mirrors of each other; four forward units already reach `q >= 0`.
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
  There is no replacement stream: losses are permanent for the whole game.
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
  are legal origins. `forward_base` gives a 14-supply deploy discount; `repair` heals 8 HP at
  the round boundary.
- Spawn: HQ 200 HP / defense 6; each seat starts with 1 heavy, 2 rangers and 2 infantry.
  The heavy at (-6,0)/(6,0) starts boxed in by three adjacent blockers; its other adjacent
  cells are occupied by friendly units or the HQ.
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
- Win conditions (standard HQ rules): destroy the enemy HQ to eliminate them; last player
  standing wins; at round 16 adjudicate by score. No artillery, no army-wipe elimination.

### `dual-lanes` (双线抉择)

Only when `game.mapId === "dual-lanes"` and `game.config.mode === "simultaneous"`; 2-player layout only. The same map also supports the default `standard` mode (with `komi.supplies = 2`; not used in simultaneous).

- Radius-8 hexagon (217 cells). A central `blocker` / `water` belt separates a northern economic lane (`cp_nw` / `cp_ne` supply points plus `cp_nc` repair) from a southern front-line lane (`cp_sw` / `cp_se` forward bases with an 8-supply deploy discount plus `cp_sc` repair). Every control point yields income 8–12.
- Spawn: HQs at (-7,0) and (7,0), HP 180 / defense 6; **no starting units** and `startingSupplies 208`, so round 1 is a deployment and lane-choice round. Your HQ and owned CPs are legal deploy origins (`deployFromHq` defaults to true; no per-kind ban).
- Roster (snapshot — re-read `config.units`; this map configures **no** `attackShape`, `healShape` or `attackLock`, so every attack and heal uses the default `single` shape, and support `healRange` falls back to `attackRange` = 1):
  | unit | HP | atk | def | move | range | shape / ability |
  |---|---:|---:|---:|---:|---:|---|
  | infantry | 100 | 30 | 8 | 3 | 1 | `single` — 单格；费用45，可占点 |
  | scout | 65 | 16 | 4 | 5 | 1 | `single` — 单格，快速占点；费用38 |
  | heavy | 150 | 38 | 13 | 2 | 1 | `single` — 单格肉盾；费用92 |
  | ranger | 72 | 44 | 3 | 2 | 3 | `single` — 单格远程；费用78 |
  | support | 82 | 10 | 5 | 3 | 1 | `single` — 单格治疗，治疗力22；费用60 |
  HQ: HP 180, defense 6.
- Balance: `startingSupplies 208`, `baseIncome 10`, CP incomes 8–12, `actionsPerTurn 5`, `attacksPerUnit 1` (default), `maxTurns 15`, `damageVarianceRange 3`, `minimumDamage 1`, `healVarianceRange 6`. No `komi` in simultaneous (removed by the mode override), no comeback supplies. Adjudication weights: `enemyHqDamage 4`, `ownHqHp 2`, `controlPoint 90`, `armyValue 2`, `supplies 0`, `killValue 0.5` per killed-unit cost.
- Win conditions (standard HQ rules): destroy an enemy HQ to eliminate them; last player standing wins; at round 15 adjudicate by score. No artillery, no army-wipe elimination.

**Do not apply this roster or economy to any other simultaneous map.**


## Using the shared skeleton in this variant

The planning checklist and pre-commit sanity pass live in
[`simultaneous.md`](simultaneous.md) and apply here unchanged — do not re-derive them from this
file. Variant-specific rules:

- Legal attack targets include enemy units **and** living enemy HQs. HQs never move; a shot
  whose covered cells contain an enemy HQ at settlement hits it.
- Deploy origins are your HQ or an owned CP, subject to `deployFromHq` and per-kind
  `canDeploy` (see the map subsections above). The annihilation-variant restriction to
  "safe owned CPs only" does not apply here.
