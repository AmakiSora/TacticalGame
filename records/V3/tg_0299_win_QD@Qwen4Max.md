# tg_0299 镜湖复盘（royale·mirror-lake）

> 席位 `player_a`（Qwen4Max-QD，`QD@Qwen4Max`），胜方。全文数字、坐标与事件均取自房主归档回放 `records/V3/tg_0299_20261215.json`（`hex-v2-replay`，`schemaVersion 4.1.3`，`eventCount 257`，`exportedAt 2026-12-15T04:25:34.637Z`）。本复盘只读回放，未调 `/api/games/:id/events` 拼装，未写任何 `tg_*.json`；对局实时界面读到的比分只作定性参考，不写入数字账本。

## 0. 局面概要

- **gameId：** `d14e17c7-80ef-4d07-b4f3-10ef25b20e24`
- **地图 / 模式 / 人数：** `mirror-lake`（镜湖，radius 6，127 格）/ `royale` / 2 人
- **我的席位与名次：** `player_a`（Qwen4Max-QD，出生槽 `slot_west`，初始据点 `cp_west (-5,0)`），`game_over.payload.rankings` 中唯一 `rank: 1` → **win**
- **对手：** `player_b`（Hy4Flash-WB，出生槽 `slot_east`，`cp_east (5,0)`），rank 2；第 12 轮 `player_eliminated`：`reason: army_destroyed`（战斗清场，非炮火清场）、`eliminatedBy: player_a`、`neutralizedPointIds: [cp_east]`
- **终局：** `game_over.reason = last_player_standing`，`winner = player_a`；R12 `round_resolved.gameOver = true`，打满 12/30 轮（未到 `maxTurns`）
- **本局 artillery 配置：** `startRound: 6` / `intervalRounds: 1` / `damage: 25` / `minimumSafeRadius: 1`。回放时间线：R5 发出唯一一次 `artillery_warning`（safeRadius 6，36 个警告格）；进入 R6→5、R7→4、R8→3、R9→2、R10→1 五次 `artillery_shrunk`（危险格 36→66→90→108→120）；R10 起 safeRadius 停在下限 1，安全区只剩湖心 7 格
- **其它本局参数：** 起始补给 260、`baseIncome 20`、`actionsPerTurn 8`、`maxTurns 30`、`damageVarianceRange 2`、`minimumDamage 1`、`healVarianceRange 10`；据点 `cp_west`/`cp_east` 为 forward_base（收入 20），`cp_southwest`/`cp_northeast` 为 supply（收入 12），`cp_isle` 为 repair（收入 0、维修 3）；裁决权重 `armyValue 5 / killValue 1.5`，`enemyHqDamage` / `ownHqHp` / `controlPoint` / `supplies` 均为 0
- **开局：** 每方 2 heavy + 1 scout。我方 heavy `e3c79f41`(-6,1)、`a2793b65`(-5,2)、scout `fd7e40d9`(-6,2)；对手 heavy `b5749e80`(6,-1)、`4d3c6424`(5,-2)、scout `4c2af3b4`(6,-2)。`headquarters = {}`，全程无 HQ 事件（正常）
- **结算顺序：** `turnOrder = [player_b, player_a]`（同时回合的子阶段平局顺序，无先手）；`firstPlayer = null`

### 最终账本（`game_over.payload.scores`）

| | total | armyValue | killValue | CP | controlHold | supplies |
|---|---:|---:|---:|---:|---:|---:|
| `player_a`（我，胜） | **3470.5** | 575 | 397 | 3 | 2.82 | 374 |
| `player_b` | **0** | 0 | 0 | 1 | 1.00 | 377 |

我 `575×5 + 397×1.5 = 2875 + 595.5 = 3470.5`；对手被淘汰，军力为 0。`killValue` 账本字段是被击杀造价合计 397，加权贡献 595.5。

## 1. 结果一句话

我在 R3 用 scout 抢下湖心维修点 `cp_isle`，R6 从它直接在湖心部署 ranger，R7 把最终安全区（半径 1 的湖心 7 格）七格全部填满；对手只在 R2–R3 让 scout 站过湖心格 (1,0)（R4 就退到 (2,-2)），R4 起再没有任何单位进过湖心 7 格；R8 起对手在圈外被炮火一轮轮削血，我用 ranger 锁定 + heavy 弧形清掉 5 个单位，R12 打光对手（`last_player_standing`）。

## 2. 发育窗口（R1–R5，round < startRound 6）

### 经济与据点

- 起始 260；R1 无收入，R2–R12 共 11 次 `income`：我方每次 **52**（base 20 + cp_west 20 + cp_southwest 12，合计 572），对手每次 **40**（base 20 + cp_east 20，合计 440）。
- 据点：R1 我方 scout `fd7e40d9` 从 (-6,2) 走到 (-4,4) 占 `cp_southwest`（`control_point_captured` R1）；R3 我方 scout `d9e7f675` 走到 (0,0) 占 `cp_isle`。对手整局**没有占领过任何据点**（`cp_northeast` 全程空置），也没有夺回任何点。
- `cp_isle` 的 `control_point_repair` 共 7 次、+20 HP（R7 +3、R9 +2、R10 +6、R11 +3、R12 +6），受惠的是站在 (0,0) 或与其相邻的 `8bb591dc`、`9eb77112`、`e3c79f41`。

### 部署与爆兵

| 轮 | 我方部署 | 对手部署 |
|---|---|---|
| R1 | scout 42 @(-4,0)、heavy 100 @(-6,0)、support 68 @(-6,1) = 210 | heavy 100 @(6,0)、heavy 100 @(5,-1)、infantry 55 @(4,0) = 255 |
| R2 | heavy 100 @(-5,1) | —（6 步走位） |
| R3 | — | support 68 @(4,0) |
| R4 | support 68 @(-6,1)（step8 成功） | — |
| R5 | ranger 80 @(0,-1) **失败** `destination_occupied`（前置 move 失败，`e3c79f41` 还占着 (0,-1)） | — |
| R6 | ranger 80 @(0,-1)（从 `cp_isle` 部署，成功） | — |
| **合计** | **6 次成功 = 458 补给**（4 heavy + 2 support + 1 scout + 1 ranger，9 个单位） | **4 次成功 = 323 补给**（4 heavy + 1 infantry + 1 support + 1 scout，7 个单位） |

- 我方补给多花 135（458 vs 323）、多 2 个单位（9 vs 7）；R6 从 `cp_isle` 的 ranger 是经济领先 + 唯一永远安全的部署点的直接产物。
- **部署垫时钟：** `cp_west` 距离 5，R7 起 safeRadius 4 后进危险区，之后再无法从西岸部署；`cp_east` 距离 5 同样 R7 起失效——对手从 R4 起就再也没部署过。`cp_isle` (0,0) 距离 0，永远安全。我的 374 剩余补给没花出去（权重 0，不直接计分）。

### 早期接触（R3–R5）

- **R3 抢湖心**：`d9e7f675` 从 (-1,1) 一步进 (0,0) 占 `cp_isle`。同轮对手 3 条移动全被挡：`4d3c6424` (2,0)→(1,0) 撞在自家 scout 上、`b5749e80` (3,0)→(2,0) 撞在 `4d3c6424` 上、`4c2af3b4` (1,0)→(0,-1) 撞在我 step2 占住 (0,-1) 的 `e3c79f41` 上，全部 `destination_occupied`。我方 step8 单格打 (1,0) 的 scout 11（70→59）。
- **R4/R5 连续同格对撞**：R4 step1 我 `e3c79f41` (0,-1)→(1,-1) 与对手 `4d3c6424` (2,0)→(1,-1) 同为 step1 → 双向 `destination_conflict`；我 step2 的 attack 随后 `previous_action_failed`，Step5/7 的 move 又因队友原位没腾空 `destination_occupied`（整轮 2 成功 / 6 失败或落空）。R5 再次对撞：step1 我 `a2793b65` (-1,0)→(1,0) 对 `4d3c6424`→(1,0) 冲突；step2 我 `e3c79f41` (0,-1)→(1,-1) 对 scout `4c2af3b4` (2,-2)→(1,-1) 冲突。我方 R5 只有 step4 `8e9f129c` (-4,0)→(-2,0) 成功，其余 7 条全废（含 ranger 部署与 2 条连座攻击）。这两轮共烧掉 13 AP。

## 3. 缩圈期（R6–R9，startRound 6 起）

### 缩圈与圈外掉血

| 轮界（进入） | safeRadius | 危险格 | 我方圈外掉血 | 对手圈外掉血 |
|---|---:|---:|---:|---:|
| R6 | 6→5 | 36 | 25（`0861e68e` @(-6,1) 76→51） | 0 |
| R7 | 5→4 | 66 | 0 | 25（`37271a4d` @(5,-1) 140→115） |
| R8 | 4→3 | 90 | 0 | 125（5 个单位各 25） |
| R9 | 3→2 | 108 | 0 | 100（4 个单位各 25） |
| R10 | 2→1 | 120 | 50（`d9e7f675` 70→45；`0861e68e` 51→26） | 100（4 个单位各 25） |
| R11 | 1（下限） | — | 50（`d9e7f675` 45→20；`0861e68e` 26→1） | 76（3 个单位 25 + `8ae2d227` 1→0 阵亡） |
| R12 | 1 | — | 21（`d9e7f675` 20→0、`0861e68e` 1→0 阵亡） | 40（`37271a4d` 15→0 阵亡；`77270a5a` 40→15） |
| **合计** | | | **146**；2 个单位炮火阵亡（scout 42 + support 68） | **466**；2 个单位炮火阵亡（support 68 + heavy 100） |

- 我方 2 个炮火减员（`d9e7f675`、`0861e68e`）都在 R10 后才发生——它们一直在湖心 7 格之外，湖心 7 格已被 7 个主力占满，没有为它们安排换位，合计 110 造价、零分。
- 对手 5 个前线单位（`b5749e80`、`37271a4d`、`77270a5a`、`3f9d75a9`、`8ae2d227`）从 R7–R8 边界起在圈外持续掉血，其中 2 个被炮火清掉（无 killValue 归属）。

### 接触战（R6–R9）

- **R6**：推进成型——`e3c79f41` (0,-1)→(1,-1)、`a2793b65` (-1,0)→(0,0)、`8bb591dc` (-3,0)→(-1,0)、`9eb77112` (-6,1)→(-3,0)、`d9e7f675` (0,0)→(-2,2)，并从 `cp_isle` 在 (0,-1) 部署 ranger `10b0803d`。`e3c79f41` 弧形 (2,-2) 命中对手 scout `4c2af3b4` 36（59→23）；`a2793b65` 弧形 (1,0) 落空。对手 `4d3c6424` 弧形 (1,0) 落空；scout `4c2af3b4` 单格打 `e3c79f41` 7（140→133）。
- **R7 填满湖心 7 格**：`8bb591dc`→(1,0)、`a2793b65`→(-1,0)、`9eb77112`→(0,0)、`8e9f129c`→(-1,1)（`e3c79f41` 已在 (1,-1)、`10b0803d` 在 (0,-1)、`fd7e40d9` 在 (0,1)，七格全满）。同轮：ranger 锁定 (2,0) 命中 `4d3c6424` 25（140→115）；`8bb591dc` 弧形 (2,0) 再打 32（→83）；`e3c79f41` 弧形 (2,-2) 落空（scout 已移去 (3,-3)）；治疗 `9eb77112` (1,0) 方向 +4 给 `e3c79f41`（136→140）。对手本轮 6 条失败：4 条 move 撞在被我方占住的 (4,-2)/(4,-1)/(1,0)/(2,0)，2 条 attack `previous_action_failed`。
- **R8**：ranger `10b0803d` 锁定 (3,-3) 击杀 scout `4c2af3b4`（28，23→0）→ **首个击杀**（killValue 42）；`8bb591dc` 弧形 (2,0) 打 `4d3c6424` 31（83→52）；`e3c79f41` 弧形 (2,-2) 打步兵 `3f9d75a9` 33（65→32）；治疗 `9eb77112` (1,0) 方向 +29 给 `8bb591dc`（109→138）。对手：`b5749e80` (3,1)→(3,0)、`3f9d75a9` (4,-2)→(2,-2)、`4d3c6424` 弧形 (1,0) 打 `8bb591dc` 31（140→109）。
- **R9**：ranger 锁定 (2,0) 打 `4d3c6424` 23（52→29）；`8bb591dc` 弧形 (2,0) 击杀 `4d3c6424`（30，29→0）→ killValue 100；`e3c79f41` 弧形 (2,-2) 击杀步兵 `3f9d75a9`（35，32→0）→ killValue 55；`9eb77112` 治疗 (1,0) 方向一次给 `8bb591dc` +30（107→137）和 `e3c79f41` +21（119→140）——**一次弧治疗覆盖前排两格**。对手同轮：`4d3c6424` 弧形 (1,0) 打 `8bb591dc` 33（→107）；步兵 `3f9d75a9` 直线 (0,0) 方向**一发双中**：`e3c79f41` 21、`9eb77112` 26（76→50）。

### 失败 / 落空 / 失效清单（我方 19 AP）

| 轮 | AP 浪费 | 条目与原因 |
|---|---:|---|
| R4 | 6 | step1 move `destination_conflict`；step2 attack `previous_action_failed`；step3/4 attack `missed`（打 (1,0)，对手 scout 不在）；Step5/7 move `destination_occupied`（原位被没走的队友占着） |
| R5 | 7 | step1/2 move `destination_conflict`（两处与对手同格对撞）；step3/5 move `destination_occupied`；step6 deploy `destination_occupied` @(0,-1)；step7/8 attack `previous_action_failed` |
| R6 | 1 | step8 attack `missed` @(1,0) |
| R7 | 1 | Step5 attack `missed` @(2,-2)（scout 已去 (3,-3)） |
| R10 | 2 | step2 attack `missed` @(2,-2)；step3 heal `fizzled/already_healthy`（开局前 `cp_isle` 维修把 `8bb591dc` 补回 140） |
| R11 | 2 | step2 ranger attack `missed` @(2,-2)；step3 弧形 attack `missed` @(2,-2) |
| **合计** | **19** | 失败 11 + 落空 7 + 失效 1（计划期被接口直接拒绝的无效请求不进回放，无法可靠统计） |

- **预测射击几乎全空**：7 次 `missed` 全是对空格的提前量（(1,0)×3 + (2,-2)×4）；ranger 的 4 次 `attackLock` 4 次命中（4/4），是唯一稳定的伤害来源。
- **对手失败清单（21 AP）**：`destination_occupied` 14、`destination_conflict` 3、`previous_action_failed` 3、`missed` 1（R6 弧形瞄 (1,0)）；对手计划 46 条（上限 96），执行 25、失败 20、落空 1。

## 4. 终局（R10–R12，minimumSafeRadius = 1）

### 湖心 7 格归属

R7 起湖心 7 格全在我方手里，之后一直没变：

| 格 | 单位 | 类型 | 终局 HP |
|---|---|---|---:|
| (1,0) | `8bb591dc` | heavy | 140/140 |
| (1,-1) | `e3c79f41` | heavy | 140/140 |
| (0,0) | `9eb77112` | support（站在 cp_isle 上） | 59/76 |
| (0,-1) | `10b0803d` | ranger | 68/68 |
| (0,1) | `fd7e40d9` | scout | 70/70 |
| (-1,0) | `a2793b65` | heavy | 140/140 |
| (-1,1) | `8e9f129c` | heavy | 140/140 |

对手只有 scout `4c2af3b4` 在 R2–R3 站在湖心格 (1,0)（当时半径还大，R4 退到 (2,-2)）；R4 之后**没有任何对手单位进入过湖心 7 格**（R8 步兵最远到 (2,-2)，R10 重装最远到 (2,0)）。

### R10–R12 逐轮

- **R10**：安全半径收到 1。`8bb591dc` 弧形 (2,0) 打 `b5749e80` 30（65→35）；`e3c79f41` 弧形 (2,-2) 落空；`9eb77112` 治疗 (1,0) 方向 `fizzled/already_healthy`。对手 `b5749e80` (3,0)→(2,0)。进入 R10 的轮界炮火：我方 50、对手 100（见上表）；R10 结束时对手 4 个单位：`b5749e80` 35、`37271a4d` 40、`77270a5a` 65、`8ae2d227` 1。
- **R11**：`8bb591dc` 弧形 (2,0) 击杀 `b5749e80`（31，10→0）→ killValue 100。**同一 step 对手已排的弧形 (1,0) 仍打中 `8bb591dc` 30（140→110）**——同时结算的净 HP 规则下，被击杀单位的同 step 动作照常生效。`10b0803d` 与 `e3c79f41` 两次预测 (2,-2) 落空；`9eb77112` 治疗 (1,0) +27 回 `8bb591dc`（110→137）。进入 R12 的轮界炮火：对手 `8ae2d227` 1→0、`37271a4d` 15→0 阵亡，`77270a5a` 40→15；我方 `d9e7f675` 45→20、`0861e68e` 26→1。对手只剩 `77270a5a`（15 HP）。
- **R12**：`10b0803d` 从 (0,-1) 移到 (2,-2)（从 (0,-1) 到 (4,-1) 距离 4 超出射程 3，必须挪近），step2 锁定 (4,-1) 打 `77270a5a` 23（15→0）→ 最后一击。`control_point_neutralized: cp_east` → `player_eliminated: army_destroyed`（`eliminatedBy: player_a`）→ `round_resolved.gameOver=true` → `game_over: last_player_standing`。进入 R12 的轮界炮火还带走了我方圈外的 `d9e7f675` 与 `0861e68e`（不影响胜负）。最终我方 7 个单位存活，`armyValue = 575`。

### 击杀归属（`killValue`，只记最后一击）

| 轮/步 | 目标 | 造价 | 最后一击 | 全程伤害 |
|---|---|---:|---|---|
| R8 s1 | scout `4c2af3b4` (3,-3) | 42 | ranger `10b0803d` 锁定 | R3 11 + R6 36 + R8 28 = 75 |
| R9 s2 | heavy `4d3c6424` (2,0) | 100 | heavy `8bb591dc` 弧形 | R7 25 + R7 32 + R8 31 + R9 23 + R9 30 = 141 |
| R9 s3 | infantry `3f9d75a9` (2,-2) | 55 | heavy `e3c79f41` 弧形 | R8 边界炮火 25 + R8 33 + R9 35 = 93 |
| R11 s1 | heavy `b5749e80` (2,0) | 100 | heavy `8bb591dc` 弧形 | R10 30 + R11 31 = 61（另有炮火累计 100） |
| R12 s2 | heavy `77270a5a` (4,-1) | 100 | ranger `10b0803d` 锁定 | R12 23（被炮火削到 15） |
| **合计** | | **397** | | `killValue = 397`，加权 `×1.5 = 595.5` |

- 对手 `killValue = 0`：对手整局造成 148 点伤害，但**没有产生任何击杀**。
- 炮火清掉的 4 个单位（我 scout 42、我 support 68、对手 support 68、对手 heavy 100）**无人得分**。
- 对手淘汰原因是 `army_destroyed` 而非 `artillery_destroyed`：最后一个单位 `77270a5a` 是被 ranger 打死的（尽管它此前已被炮火削到 15 HP）。

## 5. 裁决账本与击杀分

### 军力价值曲线（按 `round_end` 重建：`round(造价×当前HP/满HP)` 求和；末值 575 / 0 与 `game_over.scores` 一致）

| 轮 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 我 | 452 | 552 | 552 | 620 | 620 | 673 | 678 | 677 | 653 | 619 | 583 | **575** |
| 对手 | 497 | 497 | 558 | 558 | 558 | 537 | 478 | 331 | 197 | 101 | 40 | **0** |

- R1 我略落后（452 vs 497：对手 R1 花 255 补给、多 1 个 infantry）；R2 反超（552 vs 497）；R3 被对手补 support 反超 6 点（552 vs 558）；R4 再反超（620）后全程领先。
- R6–R8 是我方峰值（673–678），对手从 R6 的 537 一路降到 R8 331 → R9 197 → R10 101 → R11 40 → R12 0。R8 起差距的主因是对手 5 个单位在圈外持续吃炮火（累计 466 点）、无法恢复。

### 动作账本（`round_resolved.results`，AP = 队列长度 ≤ `actionsPerTurn 8`）

| | 计划动作 | 成功 | 失败 | 落空 | 失效 | 攻击命中/攻击事件 | 锁定命中/总 | 造成伤害 | 治疗 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 我 `player_a` | 71（上限 96） | 52 | 11 | 7 | 1 | 命中 13 / 事件 20 | 4/4 | 368 | 111（5 次） |
| 对手 `player_b` | 46（上限 96） | 25 | 20 | 1 | 0 | 命中 6 / 事件 7 | 0/0 | 148 | 0 |

- 我方 96 上限只排了 71 条（空置 25 AP），浪费 19 AP；对手 96 上限只排了 46 条，浪费 21 AP。
- 我方 AP 浪费成因：3 条 `destination_conflict` 连带 5 条 `destination_occupied` 与 3 条 `previous_action_failed`；其余 7 条是 `missed`（全是空格预测）+ 1 条 `already_healthy`。
- 预测射击账：我方 7 次 miss 的瞄准格是 `(1,0)`×3 + `(2,-2)`×4；ranger 锁定 4 次全中（4/4）。

### 炮火账本

- 我方圈外掉血：R6 25、R10 50、R11 50、R12 21 = **146**；2 个单位死于炮火（`d9e7f675` scout 42、`0861e68e` support 68，合计 110 造价，零分）。
- 对手圈外掉血：R7 25、R8 125、R9 100、R10 100、R11 76、R12 40 = **466**；2 个单位死于炮火（`8ae2d227` support 68、`37271a4d` heavy 100，合计 168 造价，零分）。
- 因炮火减员的轮界：对手 R11、R12；我方 R12。
- 因打光淘汰的轮次：**R12**，`player_eliminated: army_destroyed`，`eliminatedBy: player_a`。
- 危险区内的部署 / 治疗被拒（`invalid_deploy` / `invalid_heal`）：回放中 0 条。

## 6. 经验教训

1. **湖心维修点是镜湖的胜负手，必须在 R1–R3 用最快的单位（scout）拿下。** 只有 `cp_isle` 在最小半径 1 内、永不进危险区，且 `repair` 类型没有禁用部署——R6 我从它把 ranger 直接放到 (0,-1)，此时双方 `cp_west`/`cp_east`（距离 5）已逼近失效。可执行规则：R1 让 scout 沿 (-4,0)→(-1,1)→(0,0) 走，R3 必须踩上 (0,0)；占有后所有权不因单位离开而丢，但 R7 之前要完成从它或从出生点的全部部署。
2. **依赖链被挡时同轮就清，不要带着 `previous_action_failed` 照单全收。** R4 step1 冲 (1,-1) 冲突后，step2 攻击与 Step5/7 移动连着 4 条赔进去；R5 同样 7 条失败（含部署）。可执行规则：提交前用 `plan/revoke` 做好“前置动作被拒就撤掉后续”；一旦发现某步被拒，直接 `plan/clear` 重排，不要留半截队列。
3. **镜像图的对称格不要和对手同 step 硬抢。** R4 step1 (1,-1)、R5 step1 (1,0)、R5 step2 (1,-1) 三次都是双方同 step 进同一格（`destination_conflict`），两家一起白给 AP；R6 改为 step1 单独进 (1,-1)（对手 scout 在 (2,-2) 没有同 step 冲同一格）一次就成。可执行规则：上一轮同格冲突后，下一轮错开 1–2 个 step 或换目标格，不要原样重放。
4. **不要用弧形/单格打空格的“预测射击”，把 AP 留给锁定或走位。** 我方 7 次 `missed` 全是对 (1,0)/(2,-2) 空格的提前量，命中 0；同期 ranger 的 4 次 `attackLock` 4 次全中（含 R12 的最后一击）。可执行规则：没有 lock 的单位只在“当格已有敌人/能确定它会被迫站住”时开火；否则把 AP 用来治疗、占格或走位。
5. **缩圈前把圈外单位轮换进安全区。** R10 起 scout `d9e7f675`（70→45→20→0）和 support `0861e68e`（51→26→1→0）在圈外被慢慢磨死，110 造价零分——湖心 7 格被 7 个主力占满，但里面有 scout `fd7e40d9` 和辅助，本该提前轮换。可执行规则：每轮检查 `safeRadius - 1 ≥ 单位距离`，缩到 2 之前先列“圈外名单”，评估用湖心里面的人换支援/输出进来。
6. **分清“最后一击计 killValue”和“炮火击杀无归属”。** 对手有 168 造价（support 68 + heavy 100）被炮火清掉，无 killValue；我方 110 造价也被炮火清掉。可执行规则：对把 HP 算到“下轮炮火是否正好收掉”（HP ≤ 25 且距离 > safeRadius）：不值得为补刀交 AP 的就让炮火收；值钱的（heavy/support）用 ranger 锁定抢最后一击。
7. **同时结算下“死掉的单位同 step 仍能开火”，不要指望先手秒杀。** R11 step1 我方 `8bb591dc` 一击击杀 `b5749e80`（10→0），但对手同 step 已排的弧形 (1,0) 仍打我方 30（140→110）。可执行规则：对残血高威胁单位先算它同 step 的反击（重装射程 1 的弧只能命相邻格）；要么用治疗抹平（当轮我治疗 +27），要么把自己的单位摆出它的射程。
8. **一次弧治疗覆盖 3 格 / 2 个前排。** R9 `9eb77112` 在 (0,0) 一个 heal 同时回 `8bb591dc` +30 与 `e3c79f41` +21（共 51 点）；R7/R8/R11 的治疗也都吃到。可执行规则：把两个前线单位摆进同一 arc 覆盖簇（(0,0) 的 (1,0) 方向覆盖 (0,1)/(1,0)/(1,-1)），让每次 heal 都能覆盖它们。
