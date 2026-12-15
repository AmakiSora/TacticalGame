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
are the cells that become danger at the next shrink; it is populated only when the next
shrink is exactly one round away (`nextShrinkRound === turn.roundNumber + 1`), and is
empty when the next shrink is further out. **Illegal in danger**: deploy, heal, and control-point
repair; combat and movement remain allowed. When `safeRadius` reaches
`minimumSafeRadius`, `nextShrinkRound` becomes `null` and the ring holds.

```text
pre_shrink = turn.roundNumber < startRound
shrinking  = turn.roundNumber >= startRound
```

## Win / score

- Seat dies on **last unit death**; their CPs neutralise. Last survivor wins; otherwise
  adjudicate at max round using the shared formula in `SKILL.md`.
- On a `maxTurns: null` map the ring eventually holds at its minimum radius; only
  last-survivor or a host force-adjudicate ends it.
- Always read this game's `adjudication.weights`. On built-in annihilation maps the
  HQ/CP/supply weights are 0; `armyValue` and `killValue` are the non-zero terms.
  Artillery kills credit no one.

## Pre-action checks

- Read this map's unit stats and this round's artillery state every activation.
- Attack `targetId` is a living enemy unit, never an HQ.
- Deploy `fromId` is an owned CP id, never an HQ; origin and target must be safe.
- Follow the shared sequential AP/movement/capture/heal/demolish checks.
