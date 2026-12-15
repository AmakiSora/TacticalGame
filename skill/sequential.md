# Sequential turn skeleton (顺序回合规则骨架)

This file is the shared authority for **every** sequential game: `standard`
(顺序模式) and `annihilation` (歼灭模式). Fetch the selected mode file first, then use
this skeleton together with that mode's headquarters / annihilation layer.

Turn order is settled at start: read `turnOrder` from the opening `game_start` event
(or `game.turn`) instead of assuming join order — the host may reorder lobby seats,
which reorders turns. Seat ids (`player_a`…) and tokens never change, only the order.
`turn.currentPlayerId` is the only legal acting seat.
Eliminated seats are no longer active: they are skipped when turns advance and
have no living units or headquarters left to target.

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
  A CP you capture on your turn pays from your next turn onward.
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
- **Ending a turn:** `/end-turn` is legal at any point while it is your turn; unused AP does not
  carry over.
- `killValue` = total cost of enemy units **you** killed (last hit). Non-lethal damage scores
  nothing directly (it only lowers the victim's `armyValue`).
- CP score combines `controlHold` (time-averaged held count per completed round) with the
  end-of-game snapshot via `controlPointFlowRatio` (default 0.7); see the formula in `SKILL.md`.
- Read `adjudication.scores.<you>` and rival breakdowns; do not recompute.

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
