# Annihilation mode (歼灭模式，协议值 `annihilation`)

Use only when `game.config.mode === "annihilation"` / `rules` = sequential ×
annihilation × no fog. **Also fetch and follow [`sequential.md`](sequential.md)** for
the shared turn loop, unit activation, movement, income/komi and pre-action checks.

## Hard bans

- **No headquarters at runtime.** `game.headquarters` is `{}`. There are no HQs at runtime —
  never invent an HQ object or id. Map JSON may still list
  `headquarters` / `spawnSlots[].headquarters` as **spawn metadata only** — never
  attack, defend, path-to, or score those as HQs.
- **Never** invent an HQ id for `fromId` or `targetId`.
- **Never** follow headquarters "attack HQ / push HQ / HQ damage score" logic.
- Elimination is **army wipe** (final living unit dies), not HQ destroy.
- **Never hardcode artillery phase rounds**. Always derive timing from this map's
  config + live `game.artillery`.

## Deploy

- **Only from owned control points** into adjacent empty plain cells; `fromId` = owned
  CP id always. Own zero CPs → you cannot deploy.
- Origin or target in artillery **danger** → deploy illegal.
- The new unit is already activated: it cannot move this turn, but it can attack or
  heal immediately for free if a target is in range.

## Artillery — read config, then live state

**1. Config** — `game.config.annihilation.artillery` (absent only if misconfigured):

| Field | Meaning |
|---|---|
| `startRound` | First shrink round (1-based `turn.roundNumber`) |
| `intervalRounds` | Rounds between further shrinks after the first |
| `damage` | HP removed from each living unit on a danger cell at round boundary |
| `minimumSafeRadius` | Smallest `safeRadius` after repeated shrinks |

**2. Live state** — `game.artillery`:

| Field | Meaning |
|---|---|
| `safeRadius` | Current safe hex distance from board center `{q:0,r:0}` |
| `dangerCells` | Cells already outside `safeRadius` — artillery is active here |
| `warningCells` | Cells that become danger on the next shrink — not damaged yet |
| `nextShrinkRound` | Next shrink round number, or `null` at `minimumSafeRadius` |

At each **round boundary**, every living unit on a `dangerCells` cell takes `damage`
(ignores defense). Walking into danger is legal but billed every round. `warningCells`
is the evacuate-soon preview. **Illegal in danger**: deploy, heal, and control-point
repair; combat and movement remain allowed. When `safeRadius` reaches
`minimumSafeRadius`, `nextShrinkRound` becomes `null` and the ring holds.

## Win / score

- Seat dies on **last unit death**; their CPs neutralise. Last survivor wins; otherwise
  adjudicate at max round using the shared formula in `SKILL.md`.
- On a `maxTurns: null` map the ring eventually holds at its minimum radius; only
  last-survivor or a host force-adjudicate ends it.
- Always read this game's `adjudication.weights`. When HQ/CP/supply weights are 0,
  army value + kill score are the real race; do not farm phantom point score or hoard
  supplies. Artillery kills credit no one.

## Decision layer

Use the shared sequential order, with these overrides:

1. Attack killable enemy units, especially seat-wiping finishers; never target an HQ.
2. Evacuate friendlies on danger/warning cells before the next damaging boundary unless
   a guaranteed kill is worth the risk.
3. Heal only if support, target and aim cells are outside danger.
4. Deploy from a safe owned CP into a safe adjacent cell; pre-shrink prioritize
   capturers/economy, then heavy/ranger/support as the fight requires.
5. Before the first shrink, secure safe income and deploy pads; afterwards advance on
   the nearest enemy army inside the safe zone. Never stall for adjudication while a
   useful kill, capture, trade or inward escape exists.

## Pre-action checks

- Read this map's unit stats and this round's artillery state every activation.
- Attack `targetId` is a living enemy unit, never an HQ.
- Deploy `fromId` is an owned CP id, never an HQ; origin and target must be safe.
- Follow the shared sequential AP/movement/capture/heal/demolish checks.
