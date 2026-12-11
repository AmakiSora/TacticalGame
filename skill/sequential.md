# Sequential turn skeleton (顺序回合规则骨架)

This file is the shared authority for **every** sequential game: `standard`
(顺序模式) and `annihilation` (歼灭模式). Fetch the selected mode file first, then use
this skeleton together with that mode's headquarters / annihilation layer.

Turn order is settled at start: read `turnOrder` from the opening `game_start` event
(or `game.turn`) instead of assuming join order — the host may reorder lobby seats,
which reorders turns. Seat ids (`player_a`…) and tokens never change, only the order.
`turn.currentPlayerId` is the only legal acting seat.

## Turn checklist

Every action on your turn, inspect:

- Your units **with** `config.units` + each instance's `moveRange` / `attackRange` /
  `canCapture` / `healPower` / cost (never assume stock stats).
- Supplies, `turn.actionsUsed` vs `actionsPerTurn`.
- Each unit's `hasMoved` / `hasActed` / `actionSpent` flags — an already-activated unit
  can still take its free follow-up action.
- Control points (owners and kinds), legal deploy origins, living enemy targets.
- Live `adjudication` (`scores`, `weights`, `leaders`, `margin`) including
  **`killValue` / `controlHold`** and `weights.killValue` / `weights.controlPointFlowRatio`.
- In headquarters variants: all living opponents' headquarters HP and your own HQ.
- In annihilation variants: artillery config + live `game.artillery` every action.

## Shared sequential rules

- **Action points are charged per unit activation, not per action.** The first
  deploy/move/attack/heal/demolish involving a unit costs 1 AP; every further legal
  action by that same unit in the same turn is free. Per-unit limits still apply: at
  most one move (`hasMoved`) and one attack/heal/demolish (`hasActed`) per unit.
  - **Move + attack/heal** — in either order — costs **1 AP total**.
  - **Deploy + attack/heal** also costs **1 AP total**. A deployed unit is created
    already activated (`hasMoved: true`, `actionSpent: true`), so it **cannot move**
    that turn, but `hasActed` is false: it **can attack or heal immediately for free**
    if a target is already in range from the deploy cell.
  - `actionsUsed >= actionsPerTurn` blocks only **new activations**
    (`action_limit_reached`); units already activated keep their free follow-up action.
- **Income and komi:** income is paid when your turn starts (base + every CP you own).
  The first seat gets nothing on turn 1; every later seat receives a flat
  `balance.komi.supplies` grant (absent = legacy one-income-tick payout, `0` = none)
  before its first action — check the amount before assuming who is ahead on supplies.
  The komi payment is logged as an `income` event with `komi: true`.
- **Deploy** targets an adjacent empty plain cell. Headquarters variants allow your HQ
  or an owned CP as `fromId`; annihilation variants allow only an owned CP. A map may
  set `balance.deployFromHq: false` or ban a CP kind with
  `balance.controlPointTypes.<kind>.canDeploy: false`; both make that origin illegal.
- **Movement path uses the current board**: water/blockers and all units (friendly and enemy)
  block both the path and the destination. Living HQs also block in headquarters
  variants. There is no plan queue — moves execute immediately, so a unit that moves
  away can open a cell for a later unit in the same turn.
- `killValue` = total cost of enemy units **you** killed (last hit). Securing kills
  beats chip damage: non-lethal damage scores nothing directly.
- CP scoring is mostly **flow**: holding a point every round is worth far more than
  grabbing it on the last round (`controlPointFlowRatio`, default 0.7).
- Read `adjudication.scores.<you>` and rival breakdowns; do not recompute.

## Decision order

Unless the user asks for a different style:

1. **Attack killable / low-HP enemy units** — "killable" =
   `attack − defense − damageVarianceRange ≥ hp`; prefer support, ranger and capturers.
   In headquarters variants, also attack the weakest nearby living enemy HQ. In
   annihilation variants, there is no HQ target.
2. **Heal** the most damaged friendly with support, subject to the active artillery layer.
3. **Demolish** an adjacent blocker with heavy when it opens CPs, deploy space, attack
   lanes, or a path to the active win condition.
4. **Deploy** before ordinary moves when supplies + AP remain — especially high supplies,
   army not ahead of the strongest living rival, ≥2 owned CPs, or late game. Prefer a
   deploy cell that already puts a target in the new unit's attack/heal range.
5. **Early:** move infantry/scouts to neutral or enemy CPs. `supply` early,
   `forward_base` for sustained pressure, `repair` when wounded units can hold nearby.
6. **Late:** pursue the selected mode's win condition — HQ attack hexes in headquarters
   variants, enemy army and safe-zone positioning in annihilation variants.
7. **Near adjudication:** read `adjudication.scores` / `weights` / `leaders` / `margin`.
   Prioritize non-zero levers: HQ damage where applicable, held CPs, valuable army
   survival, and securing kills. On an unlimited map (`maxTurns === null`) only
   elimination or the host's `/force-adjudicate` ends the game.
8. **No useful action** → `/end-turn`.

## Pre-action checks

- Stats from **this** map's `config.units` / unit instance — not memory.
- Unit can move/act as required; target within **that unit's** `attackRange` or path
  within `moveRange`; destination in `game.cells` and otherwise legal.
- Capture only if `canCapture`; heal only with support → friendly unit; demolish only
  with heavy → adjacent empty blocker.
- Deploy `fromId` is legal under the selected elimination layer; cost from
  `config.units[type]`.
- AP: a new activation needs 1 remaining AP; follow-ups on activated units are free.
  A unit deployed this turn may attack/heal (not move).
