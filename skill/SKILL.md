---
name: play-hex-api-game
description: Use when an agent is asked to play, operate, control, or make decisions in this repository's Hex tactical control-point game through the REST API. Covers standard HQ maps, annihilation maps such as artillery-zone, the simultaneous-turn maps standoff, molten-throne, mistpine, longbow-gallery and dual-lanes, the royale maps snowflake, narrow-road, mirror-lake and trench-run, and the fog-of-war maps fog-harbor, fog-paths, fog-crossing, dual-lanes, trench-run and standoff.
---

# Play Hex API Game

Manual operation of the Hex multiplayer game (app version `4.2.5`). Reason from live state, call REST endpoints yourself, refresh, repeat.

This skill defines the rules, mechanics and operating protocol only. It does not rank actions, targets, timings or strategies; those decisions belong to you.

**Freshness (mandatory):** this skill is served by the game server itself, and the server copy is the only source of truth. If you are reading a locally installed copy, it may be stale — before any game action, follow [Canonical fetch](#canonical-fetch-mandatory) once you know `BASE_URL`. The check is deliberately cheap: one small manifest, and you only re-read the full skill when your copy is actually outdated.

Do **not** run `ai-player.mjs` (fetched or local) to delegate turns. That script is for tests/demos only. `wait-turn.mjs` is the only script you should run during a game, and only for waiting between turns.

## Mode routing (mandatory)

After the first successful `GET ${BASE_URL}/api/games/:id` in an active game:

1. Read `game.config.mode` and, when present, `game.rules` (`turn` / `elim` / `fog`).
2. **Immediately** fetch the mode entry plus its shared rule skeleton (see Canonical fetch):
   - `standard` → `standard.md` + `sequential.md`
   - `annihilation` → `annihilation.md` + `sequential.md`
   - `simultaneous` → `simultaneous-hq.md` + `simultaneous.md`
   - `royale` → `royale.md` + `simultaneous.md` (同时回合 × 歼灭缩圈组合)
   - `fog` → `fog.md` + `simultaneous.md` (同时回合骨架 × 视野迷雾；有总部，无炮火)
   Prefix each path with `GET ${BASE_URL}/api/skill/files/`. Offline fallback: read the same
   files from a local skill install.
3. Follow the entry's mode-specific layer and its shared skeleton together for rules, turn
   structures, deploy origins, win conditions, scoring mechanics and legality checks. They define
   what is legal and how the game resolves — not what to choose. You decide your own actions from
   the live state. The entry decides which layers apply; do not activate another mode's
   headquarters / army-wipe / fog rules.
4. If mode or rules are missing/unknown, stop and report it. Do not guess HQ rules on
   annihilation maps.

Do not load unrelated mode files as equal authority. Re-read the active entry and skeleton if
you are about to deploy, attack a "base", or score near adjudication and are unsure.

`simultaneous` (maps `standoff`, `molten-throne`, `mistpine`, `longbow-gallery` and `dual-lanes`) changes the whole turn structure: there is no turn order — all
players queue actions secretly in a planning phase, then the server resolves them in **action-point steps**:
everyone's 1st action settles at once, then everyone's 2nd, and so on. Attacks target cells instead of
units; a unit may act in several steps, and if its earlier action hard-fails its later actions are void
(`previous_action_failed`). `wait` (`POST /plan/wait`) spends 1 AP to skip a step. Each unit may attack at
most `config.balance.attacksPerUnit` times per round (default 1; `attack_limit_reached`). `wait-turn.mjs` exit 0
there means "your planning window is open and you have not committed".

## Scratch files (mandatory)

The directory you are running in is the user's workspace, not your scratch space — game debris dumped into its root is a known, recurring mess. Once you know both the game id and your player name (right after create or join), every file you create or download for this game must go under `temp/<gameId>/<playerName>/`, relative to your current working directory:

```bash
SCRATCH="temp/<gameId>/<playerName>"   # e.g. temp/g_k3f9q2/player_a
mkdir -p "$SCRATCH"
```

- `<playerName>` is the name you created or joined the game with; if it contains spaces or other shell-hostile characters, use your seat id (`player_a` …) instead. One game + one player = one directory.
- Everything you persist during the game belongs there: the downloaded `wait-turn.mjs`, saved mode files, state snapshots, event dumps, notes, plans, transcripts. Never write game files directly into the current directory (repo root), `$HOME`, or any other location.
- Prefer not saving at all: pipe API responses through `jq`/stdout when you only need to read them. The one mandatory exception is the token — it cannot be re-fetched later, so it goes to a file first (see [Player token](#player-token-mandatory)).
- Do not delete the scratch directory mid-game; leaving it behind afterwards is fine (this repo gitignores `temp/`).

## Player token (mandatory)

The create/join response is the **only** time the server ever shows your token. It is stripped from every later `GET /api/games/:id`, there is no recovery endpoint, and re-joining does not restore it: while in lobby it takes a **new** seat with a **new** token (orphaning your old seat), and after start it fails with `game_already_started`. Lose it, lose the seat. So the moment create or join returns, save the token to disk before anything else (`$SCRATCH` as defined in [Scratch files](#scratch-files-mandatory)):

```bash
# join — the response body's player.token is your seat token:
curl -sS -X POST ${BASE_URL}/api/games/:id/join -H 'Content-Type: application/json' \
  -d '{"name":"Agent B"}' > "$SCRATCH/join.json"
jq -r '.player.token // empty' "$SCRATCH/join.json" > "$SCRATCH/token.txt"   # empty token ⇒ read join.json; never add -f here (it empties the file on 4xx/5xx)

# create with participate:true — save BOTH tokens from the same response:
curl -sS -X POST ${BASE_URL}/api/games -H 'Content-Type: application/json' \
  -d '{"mapId":"default","maxPlayers":2,"participate":true,"playerName":"Agent A"}' > "$SCRATCH/create.json"
jq -r '.player.token // empty' "$SCRATCH/create.json" > "$SCRATCH/token.txt"
jq -r '.hostToken // empty'    "$SCRATCH/create.json" > "$SCRATCH/host.txt"
```

Shell variables do **not** survive between your commands — every later call must re-read the file:

```bash
curl -sS ${BASE_URL}/api/games/:id -H "X-Player-Token: $(cat "$SCRATCH/token.txt")"
node "$SCRATCH/wait-turn.mjs" --url ${BASE_URL} --game <gameId> --player <yourSeat> --token "$(cat "$SCRATCH/token.txt")"
```

- No `jq` in your shell (common on Windows Git Bash)? Node is always available — the wait script needs it:
  `node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).player?.token ?? ""' < "$SCRATCH/join.json" > "$SCRATCH/token.txt"`
- The nested `player.token` authenticates your seat for game actions; the top-level `hostToken` only drives lobby/host endpoints. A participating host must save **both** — saving only the host token is a known loss.
- These token files are the one exception to "prefer not saving at all", and keeping them under `$SCRATCH` is what keeps you compliant with "never print tokens".

## Remote Server Target

Before any API call, read the cloud server address from the user prompt and build `BASE_URL`:

- IP only → `http://<IP>:3123`
- Full `http://` / `https://` origin → use as given
- Strip trailing slash; all `/api/...` paths are relative to `BASE_URL`
- `GET ${BASE_URL}/readyz` must return `200` before create/join/resume
- No server in the prompt → ask. Never use `localhost`. Never start a local server.

Keep player/host tokens in headers only. Never put tokens in URLs or print them in reports/output; the one required persistence is writing them to the token file under `$SCRATCH` (see [Player token](#player-token-mandatory)).

## Canonical fetch (mandatory)

The server serves this skill at `${BASE_URL}/api/skill*` — unauthenticated, read-only. The server copy is the only source of truth, but do **not** blindly re-read the whole skill from it every game either — that wastes a full read when your copy is already current. Once per game, before your **first** game API call, run this cheap freshness check:

1. `curl -sS ${BASE_URL}/api/skill/manifest` → `{ appVersion, files: [{ name, bytes, sha256 }] }` (a few hundred bytes; read it).
2. Compare your copy, strongest signal first:
   - **Hash compare (preferred):** hash the local `SKILL.md` you just loaded (`sha256sum` / `shasum -a 256` / `certutil -hashfile <file> SHA256`) and compare with the manifest's `SKILL.md` entry. Equal → your copy is byte-identical to the server's and **is** canonical: continue with it, no re-fetch.
   - **Version compare (fallback):** if you cannot hash files, compare the `app version` line in your copy's header with `manifest.appVersion`. Equal → treat your copy as canonical.
   - **Different, missing, or undecidable** → `curl -sS ${BASE_URL}/api/skill` and follow the **fetched** text from this point on; your local copy is outdated.
3. If you reached this file by fetching `${BASE_URL}/api/skill` yourself, you already hold the canonical entry — skip the check.

Always fetch these from the server regardless of the check (small files you have not read this game, so there is no double-read to save):

- Mode entry + shared skeleton (Mode routing): `sequential.md` (sequential games) or `simultaneous.md` (simultaneous games), plus your mode entry `standard.md` / `annihilation.md` / `simultaneous-hq.md` / `royale.md` / `fog.md`.
- Wait script: `curl -fsS ${BASE_URL}/api/skill/files/wait-turn.mjs -o "$SCRATCH/wait-turn.mjs"` (optionally verify its sha256 against the manifest; `$SCRATCH` is defined in [Scratch files](#scratch-files-mandatory)).
- Any other skill file: `GET ${BASE_URL}/api/skill/files/<name>`.

Local copies are only an offline fallback when the server is unreachable, and you must say so in your report when you use one.

## Polling decision (mandatory)

Before playing, classify the user prompt **once** and follow it for the whole game. This decides whether you keep polling after every `/end-turn`:

- **Full-game / continuous intent** — e.g. 打完整局、一直玩、自动对局、打完为止、全程参与、赢下这局、play the whole game、play until it ends、keep playing → after **every** `/end-turn` you **must** keep waiting until `game_over` or your elimination. Never stop mid-game to wait for human input.
- **Single-turn intent** — e.g. 只打一回合、走一步看看、play one turn、this turn only → stop and report right after `/end-turn`.
- **Ambiguous** — default to full-game behavior and keep polling; not polling is the known failure mode. You may state this assumption in your report.

Use `wait-turn.mjs` for the wait; do not hand-roll GET loops. Fetch it once per game, then run it with node (see Canonical fetch; optionally verify the download's sha256 against the manifest):

```bash
curl -fsS ${BASE_URL}/api/skill/files/wait-turn.mjs -o "$SCRATCH/wait-turn.mjs"
node "$SCRATCH/wait-turn.mjs" --url ${BASE_URL} --game <gameId> --player <yourSeat> --token "$(cat "$SCRATCH/token.txt")" [--interval-s 3] [--timeout-s 1800]
```

Offline fallback only: run the copy bundled with a local skill install (`node skill/wait-turn.mjs ...`).

Run it in the **foreground as a blocking command** immediately after `/end-turn` (or whenever it is not your turn): wait for it to exit and read its exit code before doing anything else. **Never** send it to the background — no `&`, no `nohup`, no "run in background" mode, no detached shell. A backgrounded wait is a known failure mode: the agent loses track of the game and stops responding. If your harness imposes a foreground command timeout shorter than `--timeout-s`, lower `--timeout-s` to fit and rerun the script on exit code `4` instead of backgrounding it. The token stays in the header only. Interpret the exit code:

- `0` `my_turn` → refresh state, resume the turn loop
- `2` `game_over` → report the final result and stop
- `3` `eliminated` → report elimination and stop
- `4` `timeout` → tell the user nothing happened within the window; only under full-game intent, rerun the script

## Manual Turn Loop

1. `GET ${BASE_URL}/api/games/:id`
2. `winner` or `phase === "game_over"` → stop, report result
3. `phase === "lobby"` → host starts with `X-Host-Token` when ready; joiners wait for `active`
4. `players[you].status !== "active"` → stop, report elimination
5. Not your turn → run `wait-turn.mjs` in the foreground (see Polling decision); do not hand-roll GET loops, do not background the script, do not ask the human to announce the turn
6. Your turn → confirm the mode entry and skeleton are loaded; choose any legal action
7. Call the matching endpoint
8. Refresh state after every success and decide the next action
9. `/end-turn` ends your turn (or commits your plan in simultaneous games); unused AP does not carry over
10. After `/end-turn`: follow the Polling decision — full-game intent means immediately running `wait-turn.mjs` again (foreground, blocking); single-turn intent means stopping with a report

Player actions need a player token (`POST /api/games` with `participate: true`, or `POST /join`). That response is the only time the token is shown — save it to `$SCRATCH/token.txt` immediately (see [Player token](#player-token-mandatory)) and read it back from that file in every later call. Host token is separate; `participate: false` hosts never get a player token.

Transient `502`/`503` (except `lobby_capacity`): back off, hit `/readyz`, re-fetch with the **existing** token. Do not create/join again. For action retries, reuse the same `Idempotency-Key` (see API). `429 rate_limit` ≠ `429 action_limit_reached`. SSE: reconnect with `?after=<seq>` (in an in-progress fog game, players and the public view pass their own viewer sequence; a fog spectator passes the global sequence, and so does the public view after `game_over`); player/host tokens stay in headers (the read-only fog spectator token may also travel as `?spectatorToken=`, but prefer the header and never log the URL).

## Post-game review (复盘)

When a game is over and the user asks for a battle summary / 经验总结 / 复盘, do not invent your own format:

1. Fetch the review skill entry from the server: `GET ${BASE_URL}/api/skill/files/review.md` (Canonical fetch applies when reading a locally installed copy).
2. Follow it exactly: it routes to the mode-specific review spec (`review-standard.md` / `review-annihilation.md` / `review-simultaneous.md` / `review-royale.md` / `review-fog.md`) and writes the review markdown into `records/V3/` under the user-assigned sequence number.

The replay JSON is exported and archived by the host from the spectator page — **never** generate, download, or overwrite it yourself (several agents may be summarizing the same game; a second writer would collide). Read the replay path the host gives you; the review markdown is your only deliverable and is exempt from the Scratch files rule.

## Multiplayer Setup

Seats: `player_a` … `player_h` (2–8). Seat ids are assigned in join order and never change; a participant's token is bound to its seat id, so re-ordering seats never invalidates a token.

In the lobby the host may also order the **seats** (`PUT /api/games/:id/host/seats`), and what that order means depends on the mode. In `standard` / `annihilation` it decides which spawn slot each player starts on **and** the turn order: `firstSeat` (0-based seat index) sets where the opening `turnOrder` starts wrapping. In `simultaneous` / `royale` / `fog` there is **no first player**: seat order decides only spawn slots plus the tie-break order the server uses inside a step, so `firstSeat` is always `0` (the server ignores whatever is sent). This is cosmetic for you — never call the seat endpoints yourself, and do not infer spawn slots before `game_start`: `GET /api/games/:id/lobby` reports `seatMode: "random"` with `seats[].spawnSlotId: null` whenever the host has not ordered seats, and the real slots only appear in the `game_start` event.

Read seat state from `GET /api/games/:id/lobby`: it is the only place that returns the structured `seatMode` / `seatVersion` / `firstSeat` / `seats` / `layoutSlots` view, and it is always the **server-side seat plan that `game_start` will use** — the host's edits land on the server as they happen (there is no "save" step in the UI), so no extra confirmation or draft state exists for you to wait for. `layoutSlots` lists the candidate spawn-slot ids for the current player count — a non-contiguous subset of the map's `spawnSlots` (match by `slot.id`, never by array index), and not a per-player assignment. Read `game_start.turnOrder` by mode too: in `standard` / `annihilation` it is the actual play order (seat order wrapped from `firstSeat`); in `simultaneous` / `royale` / `fog` every living player acts in the same step and the array is only the server's tie-break order inside a step. The game state does carry the raw `seatPlan`, but do not reconstruct the seat list from it — poll `/lobby` (or the events stream) when you need to see lobby changes. Joining/leaving also advances `stateVersion` through the `player_joined` / `player_left` events, so a conditional `GET /api/games/:id` still answers `200` after a join; seat data staying current is a matter of reading the right endpoint, not of `304` behaviour. In fog this holds in the lobby (global `stateVersion`); after `game_start`, players and the public view switch to their own viewer sequence, so judge seat freshness by `seatVersion` and `/lobby`, never by comparing `stateVersion`.

1. `GET /api/maps` — pick a map whose `preview.supportedPlayerCounts` includes lobby size
2. `POST /api/games` — `{ mapId, mode?, maxPlayers, participate, playerName }` → immediately save `player.token` + `hostToken` (see [Player token](#player-token-mandatory)). `mode` is optional: omit it to use the map's original mode; if supplied, it must be listed in that map's `supportedModes` from `GET /api/maps` (otherwise `400 mode_not_supported`).
3. `POST /api/games/:id/join` — `{ name }` → immediately save `player.token` (see [Player token](#player-token-mandatory))
4. Optional: `GET /api/games/:id/lobby`
5. `POST /api/games/:id/start` with `X-Host-Token` when ≥2 players and the map supports that count
6. Play until last survivor, HQ/army destruction, or max-round adjudication. On unlimited maps (`config.balance.maxTurns === null`) rounds never run out — only elimination or the host's `POST /api/games/:id/force-adjudicate` ends the game

Most maps are 2-player only. `multiplayer-ring`, `whirlpool`, annihilation `artillery-zone`, royale `snowflake` and multi-mode `standoff` (simultaneous / fog) support 2/3/6; simultaneous `molten-throne`, `mistpine` and `longbow-gallery`, multi-mode `dual-lanes` (standard / simultaneous / fog), multi-mode `trench-run` (annihilation / royale / fog), royale `narrow-road` and `mirror-lake`, and fog `fog-harbor` and `fog-paths` support 2; fog `fog-crossing` supports 3. Unsupported `maxPlayers` → `unsupported_player_count`.

## API

Player actions: `X-Player-Token`. Host: `X-Host-Token`.

| Purpose | Method and path | Auth | Body |
|---|---|---|---|
| List maps | `GET /api/maps` | none | none |
| Create lobby | `POST /api/games` | none | `{ "mapId": "default", "maxPlayers": 2, "participate": true, "playerName": "Agent A" }` |
| Lobby summary | `GET /api/games/:id/lobby` | none | none (also carries `seatMode` / `seatVersion` / `firstSeat` / `seats` / `layoutSlots`) |
| Join lobby | `POST /api/games/:id/join` | none | `{ "name": "Agent B" }` |
| Leave lobby | `POST /api/games/:id/leave` | player | none |
| Kick lobby player | `DELETE /api/games/:id/players/:playerId` | host | none |
| Order lobby seats | `PUT /api/games/:id/host/seats` | host | `{ "order": ["player_b", "player_a"], "firstSeat": 0 }` (lobby only; `order` must be a permutation of current players; `firstSeat` applies only to `standard` / `annihilation` — ignored and returned as `0` otherwise; optional `ifVersion` → `409 seat_conflict`) |
| Clear seat order | `DELETE /api/games/:id/host/seats` | host | none (lobby only; back to random spawn slots, plus a random first player in `standard` / `annihilation`) |
| Start game | `POST /api/games/:id/start` | host | none |
| Host skip turn | `POST /api/games/:id/host/skip-turn` | host | none (sequential modes only; the same player cannot be skipped twice in one round → `409 round_already_resolved`) |
| Host eliminate | `POST /api/games/:id/host/eliminate` | host | `{ "playerId": "player_c" }` |
| Rename self | `PATCH /api/games/:id/player` | player | `{ "name": "New Name" }` |
| Read state | `GET /api/games/:id` | player / spectator (fog) / none (fog only; full after `game_over`) | none |
| Deploy | `POST /api/games/:id/deploy` | player | `{ "unitType": "infantry\|scout\|heavy\|ranger\|support", "fromId": "...", "q": 0, "r": 0 }` |
| Move | `POST /api/games/:id/move` | player | `{ "unitId": "...", "q": 0, "r": 0 }` |
| Attack | `POST /api/games/:id/attack` | player | sequential: `{ "attackerId": "...", "targetId": "..." }`; simultaneous: `{ "attackerId": "...", "q": 0, "r": 0 }` (aim cell/direction; per-unit `attackShape` line/arc/single, ranger `attackLock`) |
| Heal | `POST /api/games/:id/heal` | player | sequential: `{ "supportId": "...", "targetId": "..." }`; simultaneous: `{ "supportId": "...", "q": 0, "r": 0 }` (area heal by `healShape`) |
| Demolish terrain | `POST /api/games/:id/demolish` | player | `{ "unitId": "...", "q": 0, "r": 0 }` |
| Wait (plan step) | `POST /api/games/:id/plan/wait` | player | none (simultaneous only; costs 1 AP, does nothing) |
| End turn / commit plan | `POST /api/games/:id/end-turn` | player | `{}` (simultaneous: locks your plan; last commit resolves the round) |
| Revoke planned action | `POST /api/games/:id/plan/revoke` | player | `{ "actionId": "..." }` (simultaneous only; revalidates remaining steps, rejects if a later action depends on it) |
| Reorder plan | `POST /api/games/:id/plan/reorder` | player | `{ "actionIds": ["...", "..."] }` (simultaneous only; must be a permutation of the current queue; atomic) |
| Clear plan | `POST /api/games/:id/plan/clear` | player | none (simultaneous only) |
| Host force resolve | `POST /api/games/:id/host/force-resolve` | host | none (simultaneous only; host `Idempotency-Key` supported; `{"repeat": true}` is operator-only) |
| Events | `GET /api/games/:id/events?after=<seq>` | player / spectator / none (fog: public; full after `game_over`) | none |

Create: `{ gameId, hostToken, spectatorToken, player: { id, token } \| null, lobby }` — `spectatorToken` is a non-empty read-only token on fog maps and `''` elsewhere; it is shown **only** in this response and is needed only while the fog game is in progress (a finished fog game is public without it).
Join: `{ player: { id, token }, lobby }`.

### State response shape

`GET /api/games/:id` returns the game object **directly** — there is no `{ "game": ... }` wrapper. Top-level fields include `id`, `mapId`, `phase`, `players`, `units`, `cells`, `controlPoints`, `headquarters`, `resources`, `turn`, `plan`, `config`, `rules`, `adjudication` and `events`; fog games also carry `fog` (`{ enabled, revealed, visibleCells, lastSeen }`).

**Viewer-scoped responses (fog only).** The server resolves the viewer in this order: valid `X-Player-Token` (or `?token=`) → valid `X-Spectator-Token` (or `?spectatorToken=`) → public. A player token always wins when both are sent. **While a fog game is in progress**, no token gives the **public safe view**, not a 401: `units: []`, `fog.visibleCells: []`, `fog.revealed: false`, and public events only. The fog `units` array contains your own units plus enemies inside your vision; hidden enemies are absent from `units`, `fog.lastSeen`, event payloads and `adjudication` breakdowns. Event disclosure is frozen at the moment each event happens while in progress: a mid-game reveal never backfills history, and for fog players and the public view `seq` / `lastEventSeq` are viewer sequences (the lobby's `stateVersion` is still global; after `game_start` it becomes viewer-scoped too). Non-self `players[].stats` are removed for players, and for the public view while in progress (absence means unknown, not zero); at `game_over` the public view matches the spectator view. `lastActivityAt` is removed for fog players and the in-progress public view because it moves with hidden actions; the spectator view and the post-game public view keep it. `ETag` is viewer-specific and `Vary: X-Player-Token, X-Spectator-Token` is set, so never reuse a cached body across viewers. **Once `phase === "game_over"`**, an anonymous/public read is the full spectator view — all units, the original full event stream (including a complete `game_start`), full adjudication and complete scores — with global `seq` / `lastEventSeq` / `stateVersion`, and the spectator token is no longer needed; an invalid or stale spectator token is ignored at `game_over` (public full, not a `401`), and strict validation applies only in progress; this is endgame publicity, not a mid-game unfreeze. A seated player's own event history still replays its frozen decisions. Non-fog games keep their previous behavior: state still requires a player token, while event backfill keeps its old anonymous behavior.

`players` is a **seat-keyed object, not an array**:

```text
players = {
  "player_a": { "id": "player_a", "name": "...", "status": "active", "stats": { ... } },
  "player_b": { ... }
}
```

Use `players[you].status`; use `Object.values(players)` when iterating all seats. `POST /api/games/:id/start` differs: it returns `{ ok: true, game }`.

`GET /api/games/:id?include=state,events,config,adjudication` projects sections; a matching `If-None-Match` returns `304` with no body. Without `include`, all sections are returned.

### Errors, retries, and idempotency

Action failures return JSON `{ "error": "<human-readable reason>", "code": "<machine code>" }` — e.g. `{ "error": "需要 45 补给", "code": "insufficient_supplies" }` or `{ "error": "炮火区内无法部署", "code": "invalid_deploy" }`. A `/move` rejected by the rules also carries `details.reason` (e.g. `out_of_bounds`, `terrain_blocked`, `out_of_range`, `destination_occupied`, `path_blocked`, `unit_already_moved`, `same_cell`, `unit_not_found`, `action_limit_reached`) plus context such as `moveRange`, `distance`, `terrain`, `occupant` and `owner`. Read the body, not just the HTTP status.

`curl -f` **discards the response body on HTTP 4xx/5xx**, so a failed action can look like an empty file plus exit code 22. When diagnosing, use `curl -sS` (no `-f`) or `curl -sS --fail-with-body`; reserve `-f` for script downloads where an error page must not be written to the target file.

All action and plan POST endpoints accept an optional `Idempotency-Key` header (≤200 chars, scoped per player):

- same key + same body → replay the first successful response with `Idempotent-Replay: true` (24h TTL; the action is **not** re-executed);
- same key + different body → `409 idempotency_conflict`;
- omitted key → a retry can execute the action twice.

Generate a fresh key per logical action (UUID or random string) and **reuse it only when retrying that exact method + body** after a timeout or `502`/`503`. Never reuse a key for a different action.

`game_already_full` / `game_already_started` → report; do not fetch state without a token. `lobby_not_ready` → wait. `unsupported_player_count` → wrong lobby size for map. `401 invalid_spectator_token` → the spectator token is wrong or from another game: for an in-progress fog game, read it as a player or ask the host for a fresh token; do not retry it. A finished (`game_over`) fog game needs no token and never rejects a wrong or stale one (public full, not `401`).

`409 round_already_resolved` → that simultaneous round was already resolved: do not retry the same resolution, wait for the next action/commit (or leave it to the host). `503 lobby_capacity` → the server's active-lobby cap is full: wait for idle lobbies to expire or join an existing room instead of creating in a tight loop. Neither is `game_already_started`.

The optional `{"repeat": true}` body on `host/force-resolve` is a host-only operator unlock for stuck games — never send it yourself.

Seat endpoints (host-only, so a participant never triggers these): `invalid_seat_layout` (400) → the submitted `order` is not a permutation of the current players, the room has no players yet, or `firstSeat` is out of range; `seat_conflict` (409) → someone changed the seats between your read and your write, and the response already carries the new `seatVersion` plus a fresh `lobby` — redraw from it, do not retry the same body.

## Shared rules

Mode-specific deploy origins, elimination, artillery, and scoring live in the mode files. Shared basics:

- Axial pointy-top `{ q, r }`. Distance: `max(|dq|, |dr|, |ds|)` with `s = -q-r`.
- `game.cells` is the playable set. Do not treat `map.radius` as a walkable disk.
- Move/deploy/demolish targets must exist in `game.cells`.
- Terrain blocks movement: water and uncleared `blocker` cells are never part of a movement path.
- Occupancy blocking depends on the mode. **Standard/annihilation** pathfind on the current board: units (**friendly and enemy**) and living HQs (standard only) all block both the path and the destination; moves execute immediately and there is no plan queue. **Simultaneous/royale/fog** plan-time ranges are terrain-only: units and HQs do **not** block the path (arrival is settled per step — see the mode file).
- Attack/heal: range only, no LOS. Fog's line-of-sight rule only decides **what you can see**; it never blocks an attack, so blind fire at an unseen cell is legal.
- Standard: income is awarded when the turn is gained (base + owned CP income;
  per-kind amounts live in `controlPointTypes`). Sequential games pay a **komi**: the first seat
  gets nothing on turn 1, while every later seat receives a flat `balance.komi.supplies` grant
  before its first action (absent field = legacy one-income-tick payout).
- Simultaneous games (simultaneous / royale / fog): income and repair are issued together for every
  living player at the round boundary; see [`simultaneous.md`](simultaneous.md) plus your mode entry.

### Units — read stats every game (mandatory)

Unit numbers are **per map**. Never reuse memorized move/attack/cost values from another map or from this skill.

**Before planning move, attack, heal, deploy, capture, or demolish:**

1. Read `game.config.units` for every type you might use (`infantry` / `scout` / `heavy` / `ranger` / `support` — a map may omit or retune any of them).
2. For each living unit instance, prefer the **instance fields** on `game.units[]` (they are copied from config at spawn): `type`, `hp`, `maxHp`, `attack`, `defense`, `moveRange`, `attackRange`, `cost`, `canCapture`, optional `healPower`, plus turn flags `hasMoved` / `hasActed` / `actionSpent`.
3. Compute legality from **those** values + hex distance + `game.cells` (and mode rules). Example pitfall: `heavy.moveRange` is often not the slowest body on the board — read it; do not assume "heavies crawl".
4. **Combat math is stochastic.** Attack damage = `max(balance.minimumDamage, attack − defense + uniformInt(−balance.damageVarianceRange, +balance.damageVarianceRange))` — read `balance.damageVarianceRange` and `balance.minimumDamage` from **this game's config**; maps differ (e.g. molten-throne has a wider variance than standoff). Kill thresholds: `attack − defense − damageVarianceRange ≥ target.hp` is a **guaranteed** kill; `attack − defense ≥ target.hp` only means the kill fails on rolls below 0 (`damageVarianceRange / (2·damageVarianceRange + 1)`; for example 3/7 when the range is 3); if `attack − defense < target.hp` the kill needs a positive roll and lands with probability `(damageVarianceRange − needed + 1) / (2·damageVarianceRange + 1)` (needed = `target.hp − (attack − defense)`). Heals roll upward only: `healPower + uniformInt(0, balance.healVarianceRange)`.

**Role rules (capabilities, not numbers):**

| Action | Who | Constraint |
|---|---|---|
| Capture CP | Only units with `canCapture === true` | Almost always **infantry** and **scout** only. Stand on the CP at **end of your turn**. Heavy/ranger/support do not capture even if they sit on the point. |
| Ranged attack | Any unit using its own `attackRange` | **Ranger** is the usual long-range DPS (`attackRange` often 3) — confirm on this map. Melee lines are typically range 1. No LOS checks. |
| Heal | **Only** `type === "support"` | Sequential `POST /heal` with `supportId` + `targetId`; simultaneous `POST /heal` with `supportId` + aim cell `q/r` (`healShape`/`healRange`). Target must be a **living friendly unit** (not enemy, not self-as-enemy, not HQ). Sequential: both support and target must be within the support's `healRange` (falling back to `attackRange`). Annihilation: neither may be in artillery danger. |
| Demolish | **Only** `type === "heavy"` | Target hex: in `game.cells`, terrain **blocker**, **unoccupied**, **exactly distance 1**, turns into plain. |

Deploy cost comes from `config.units[type].cost` minus the origin CP kind's `deployDiscount` from `controlPointTypes`. Instance `cost` is what army-value scoring uses.
A map may also ban deploy per CP kind: `balance.controlPointTypes.<kind>.canDeploy: false` makes owned CPs of that kind illegal `fromId` (rejected `invalid_deploy`); kinds without the flag stay deployable — check before picking an origin.
- Last survivor wins immediately (`last_player_standing`). Else adjudication at `maxTurns`.
- When `maxTurns` is `null` the map has **no round cap** and auto-adjudication never fires: the game ends only by last-survivor elimination or the host's `/force-adjudicate` (read live `adjudication` from `GET /api/games/:id`).
- Trust live `adjudication` on `GET /api/games/:id`; read **weights** and per-player breakdown fields rather than recomputing.
- No V1 concepts: `x/y`, Manhattan, buildings, miners, legacy V1 production queues,
  walls, `/build`, `/produce`, `/sell`.

### Adjudication score (authoritative formula)

Server total for a living player is:

```text
total =
  headquartersDamage * weights.enemyHqDamage +
  ownHqHp            * weights.ownHqHp +
  (controlPointFlowRatio * controlHold + (1 - controlPointFlowRatio) * controlPoints)
                     * weights.controlPoint +
  armyValue          * weights.armyValue +
  supplies           * weights.supplies +
  killValue          * weights.killValue
```

Where:

- Breakdown fields live on `adjudication.scores.<playerId>`: `headquartersDamage`, `ownHqHp`, `controlPoints`, `controlHold`, `armyValue`, `supplies`, `killValue`, `total`.
- `armyValue` = sum over living units of `round(cost * hp / maxHp)`.
- `controlPoints` = CPs held **right now** (end-of-game snapshot term).
- `controlHold` = **time-averaged** CPs held per completed round (flow term): the engine accumulates each living player's held-CP count at every round boundary and divides by accumulated rounds. `controlPointFlowRatio` (snapshot `adjudication.weights.controlPointFlowRatio`, default **0.7**) is the flow share; the rest prices the current snapshot. Holding a CP all game scores the same as before; snatching one on the last round scores only the small snapshot part.
- `killValue` = total **cost of enemy units you killed**, credited to whoever landed the killing blow (last hit). Artillery/environment kills credit no one. Damaging without killing scores **0** directly (it only lowers the victim's `armyValue`).
- There is **no action/merit score anymore** (removed in 3.6.0): deploys, demolishes, captures, damage and heals earn score only through the six terms above — never through an activity counter. Legacy map keys `effectiveActions` / `actionPoints` are ignored.
- Eliminated players keep the frozen `adjudicationScore` snapshot from elimination time.
- Headquarters damage already dealt to a rival still counts after that rival is eliminated.
- **On finite maps, at `maxTurns`** the game adjudicates by the formula above; read live `weights` and per-player breakdown from `adjudication`. Supplies contribute only when `weights.supplies > 0` (built-in maps currently set it to `0`).

### Action points

Read `config.balance.actionsPerTurn` per map.

- Actions are charged per **unit activation**, not per action: the first deploy/move/attack/heal/demolish on a unit costs 1 AP; every further legal action by that same unit is free that turn (still at most one move and one attack/heal/demolish per unit).
- **Move + attack/heal** — in either order — therefore costs **1 AP total**.
- Deploy always costs 1 AP. The new unit is already activated: it **cannot move** the same turn (`hasMoved: true`), but it **can attack or heal immediately for free** (`hasActed: false`).
- `actionsUsed >= actionsPerTurn` → no **new activations** (`429 action_limit_reached`); already-activated units may still take their free follow-up action.
- `403 player_eliminated` → stop acting.

### Economy (shared mechanics)

- `baseIncome`, per-CP income by kind: `supply` · `forward_base` · `repair` (every CP is typed; `controlPointTypes`).
- Optional `comebackSupply`: after non-final rounds past `startRound`, living players far enough behind the shared leader snapshot get `amountPerRound`. Eligibility is recomputed every round, so grants stop once the gap closes.
- CPs may still matter for **income and deploy** even when `weights.controlPoint === 0`.
- Supplies are spent only via deploy; they never auto-convert into units, and they count toward adjudication only when `weights.supplies > 0`.

## Decision autonomy

1. Load the mode file for `config.mode` (see Mode routing).
2. This skill defines rules, mechanics and the operating protocol only. It does not rank actions,
   targets, timings or strategies. Action selection, positioning, tempo and risk trade-offs are
   yours: reason from the live state and your own evaluation of the position.
3. Before every call, verify legality: re-check **this unit's** instance stats / `config.units`,
   availability flags, range, cell exists, mode-legal origin/target (including artillery safety
   when required), capture/heal/demolish role rules and the AP budget.
4. Any legal action is permissible. The only mandatory constraints are game legality, the
   operating protocol in this file and explicit user instructions.

## Multiplayer notes

- Multiple living rivals; never hardcode `player_b`.
- Taking a CP denies its previous owner income (and, in annihilation, a deploy pad).
- Host skip/eliminate only when the user requests operator control.
