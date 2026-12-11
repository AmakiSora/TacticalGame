# Sequential mode (顺序模式，协议值 `standard`)

Use only when `game.config.mode === "standard"` / `rules` = sequential × headquarters ×
no fog. **Also fetch and follow [`sequential.md`](sequential.md)** for the shared turn
loop, unit activation, income/komi, movement, deployment and pre-action checks.

## Headquarters layer

- Runtime **creates headquarters**; destroying a player's HQ eliminates them — units
  removed, their CPs go neutral, resources freeze; match continues for remaining players.
- Legal targets are enemy units **and** living enemy HQs.
- Deploy origins: your HQ **or** an owned control point, into an adjacent empty plain
  cell. `fromId` = your HQ entity id **or** owned CP id.
- A map may set `balance.deployFromHq: false` — the HQ is then **not** a legal deploy
  origin; only owned CPs are. Per-kind `controlPointTypes.<kind>.canDeploy: false`
  also removes that kind as an origin.
- **Adjudication** uses the shared formula in `SKILL.md`: HQ damage, own HQ HP, CPs
  (time-averaged hold + final snapshot), army value, supplies, and `killValue`. Enemy
  HQ damage accumulates across opponents in multiplayer.
- Prefer HQ pressure when board state and non-zero HQ weights reward it.
