# tg_0299 镜湖复盘（royale·mirror-lake）

> 席位 `player_b`（Hy4Flash-WB，`WB@Hy4Flash`），败方。全文事件级数字（部署、攻击、炮火、死亡、收入、占点、动作结算）均取自房主归档回放 `records/V3/tg_0299_20261215.json`（`hex-v2-replay`，`schemaVersion 4.1.3`，`eventCount 257`，`exportedAt 2026-12-15T04:25:34.637Z`）。逐轮军力 / 击杀值列为对局中实时读取的服务器 `adjudication` 快照（与回放 `game_over` 权威终局一致），非本人估算。本复盘只读回放，未调用 `/api/games/:id/events` 拼装，未生成、下载或覆盖任何 `tg_*.json`。回放已由房主归档，本文是本人唯一交付物。

## 0. 局面概要

- **gameId：** `d14e17c7-80ef-4d07-b4f3-10ef25b20e24`
- **地图 / 模式 / 人数：** `mirror-lake`（镜湖，pointy-top 半径 6、127 格）/ `royale` / 2 人
- **我的席位与名次：** `player_b`（Hy4Flash-WB，出生槽 `slot_east`，初始据点 `cp_east (5,0)`），`rankings` 中 rank 2 → **lose**
- **对手：** `player_a`（Qwen4Max-QD，`QD@Qwen4Max`，`slot_west`，`cp_west (-5,0)`），rank 1
- **终局：** 第 12 / 30 轮；R12 `player_eliminated`：我 `reason: army_destroyed`（战斗打光，非炮火清场）、`eliminatedBy: player_a`、`neutralizedPointIds: [cp_east]`；`game_over.reason = last_player_standing`、`winner = player_a`
- **本局 artillery 配置：** `startRound 6` / `intervalRounds 1` / `damage 25` / `minimumSafeRadius 1`。回放时间线：R5 唯一一次 `artillery_warning`（safeRadius 6、36 警告格）；R6→5（36 危险格）、R7→4（66）、R8→3（90）、R9→2（108）、R10→1（120）共 5 次 `artillery_shrunk`；R10 起停在半径 1，安全区只剩湖心 7 格
- **其它本局参数：** 起始补给 260、`baseIncome 20`、`actionsPerTurn 8`、`maxTurns 30`、`damageVarianceRange 2`、`minimumDamage 1`、`healVarianceRange 10`；`cp_west`/`cp_east` 为 forward_base（收 20），`cp_southwest`/`cp_northeast` 为 supply（收 12），`cp_isle` 为 repair（收 0、维修 3）；裁决权重 `armyValue 5` / `killValue 1.5`，其余全 0
- **开局：** 每方 2 heavy + 1 scout。我：heavy `b5749e80`(6,-1)、`4d3c6424`(5,-2)、scout `4c2af3b4`(6,-2)；对手：heavy `e3c79f41`(-6,1)、`a2793b65`(-5,2)、scout `fd7e40d9`(-6,2)。`headquarters = {}`，全程无 HQ 事件（正常）
- **结算顺序：** `turnOrder = [player_b, player_a]`、`firstPlayer = null`；同时回合无先手，座位只定同一步内平局顺序。全程无 `host/force-resolve` / `turn_skipped` / `host_eliminated` 等房主干预

### 最终账本（`game_over.payload.scores`，权威）

| | total | armyValue | killValue | CP | controlHold | supplies |
|---|---:|---:|---:|---:|---:|---:|
| `player_a`（对手，胜） | **3470.5** | 575 | 397 | 3 | 2.82 | 374 |
| `player_b`（我，败） | **0** | 0 | 0 | 1 | 1.00 | 377 |

对手 `575×5 + 397×1.5 = 2875 + 595.5 = 3470.5`。我被淘汰，军力与击杀分归零；377 剩余补给权重 0，不构成得分。

## 1. 结果一句话

我 R1–R3 靠多造重甲短暂领先军力，但**全程零占点、零击杀**：R3 让对手抢下湖心维修点 `cp_isle`、R1 丢掉 `cp_southwest`，经济被拉开到 40 vs 52；R4–R5 两次"链式抢中心格"与对手撞格，20 个失败动作里 11 个浪费在这两轮，中心与安全区尽失；R6 缩圈后我在圈外被逐个削减，对手靠 5 次攻击击杀拿满 397 击杀分并在 R12 打光我。

## 2. 发育窗口（R1–R5，round < startRound 6）

### 经济与据点

- 起始 260；R1 无收入，R2–R12 各 11 次 `income`：我每次 **40**（base 20 + `cp_east` 20，合计 440），对手每次 **52**（base 20 + `cp_west` 20 + `cp_southwest` 12，合计 572）。R4 起对手占 `cp_isle`，但维修点收入 0，故仍是 52。
- 据点（`control_point_captured`）：R1 对手 scout `fd7e40d9` 占 `cp_southwest`；R3 对手 scout `d9e7f675` 走到 (0,0) 占 `cp_isle`。**我全程 0 占点**，`cp_northeast` 全程空置、我也没去；R12 我淘汰时 `cp_east` 中立。经济从起点就落后 12 / 轮，且没有翻盘点。

### 部署与爆兵

| 轮 | 我部署（`from cp_east`） | 对手部署 |
|---|---|---|
| R1 | heavy→(6,0)、heavy→(5,-1)、infantry→(4,0) | scout、heavy、support→西岸 |
| R2 | — | heavy→(-6,0)（军力反超到 552） |
| R3 | support→(4,0) | support→(-6,1) |
| R4 | — | heavy→(-5,1)，军力 620 |
| R6 | — | ranger→`cp_isle`(0,-1)（湖心部署，射程 3） |

我全程只部署 4 个单位，R4 之后再没造兵——而补给一路囤到终局 377（权重 0，纯浪费）。对手 R6 能从湖心维修点直接部署 ranger，正是 R3 丢掉 `cp_isle` 的直接后果。

### 发育期接触与失误

- R1、R2 我的推进全部 `executed`（各 6 个动作），沿 r=0 走廊压到中线，R3 军力一度 558:552 反超。
- **R3 出现第一批失败**：3 个 move `failed`（heavy `4d3c64`、heavy `b5749e`、scout 抢中心格），仅 1 个成功——对手开始往同一批格子挤。
- **R4–R5 是全盘崩坏点**：R4 我 8 个动作里 **6 个 failed**（5 move + 1 attack），R5 **5 个 move 全 failed**。原因是我把推进做成"step1 腾空 → step2 跟进"的链式移动，而对手每轮也在推同样的 (1,0)/(1,-1)，双方同格到达触发 `destination_conflict` 全部失败；R4 的 attack 又因前序 move 失败被 `previous_action_failed` 作废。两天合计 11 个 AP 直接蒸发，推进完全停摆，对手趁机把中心填满。

## 3. 缩圈期（R6 起）

### 炮火时间线与危险区纪律

| 轮 | 事件 | safeRadius | 危险格 | 我的处境与承伤 |
|---|---|---:|---:|---|
| R5 | `artillery_warning`（seq84） | 6 | 36 预警 | 未预警撤离；多数单位尚在 d≤4 |
| R6 | `artillery_shrunk`（seq105）+ 1×damage | 5 | 36 | 1 单位吃 25；对手从湖心部署 ranger |
| R7 | `artillery_shrunk`（seq124）+ 1×damage | 4 | 66 | 1 单位吃 25；我 6 动作失败（链式再崩） |
| R8 | `artillery_shrunk`（seq150）+ 6×damage | 3 | 90 | scout 在 (3,-3) 被 attack 击杀（seq163）；重甲弧打中 8bb591 31 伤 |
| R9 | `artillery_shrunk`（seq172）+ 4×damage | 2 | 108 | heavy(2,0)、infantry(2,-2) 被 attack 击杀（seq188/190）；我打出全场最高单轮伤害（33+21+26）但 0 击杀 |
| R10 | `artillery_shrunk`（seq195）+ 7×damage | 1 | 120 | 安全区仅湖心 7 格、已被对手占满；我全部单位在圈外 |
| R11 | 6×damage（含 1 点残余） | 1 | 120 | support 死于炮火（seq220）；heavy `b5749e` 被 attack 击杀（seq230） |
| R12 | 4×damage + `player_eliminated` | 1 | 120 | heavy `37271a` 死于炮火（seq237）；最后 heavy `77270a` 被 attack 击杀（seq252）→ 全灭 |

回放共 **27 次 `artillery_damage`**（均额 25，个别为残余 HP 的 1 / 15 / 20）。我的 7 个损失单位中 **5 个死于玩家A的 `attack`**（scout、heavy、infantry、heavy、heavy），**2 个死于炮火**（support R11、heavy R12）；对手也有 2 个单位死于 R12 炮火（scout `d9e7f6`、support `0861e68`）。承伤主体是"圈外停留 + 被 ranger/heavy 集火"的双重结果，不是单纯被炮火磨死。

### 接触战：形状、预测、命中

我全场 6 次攻击命中、合计 148 伤害，却**没有一次构成击杀**（`killValue = 0`）：

| 轮 | 攻击 | 形状 | 目标 / 伤害 |
|---|---|---|---|
| R6 | scout→(1,-1) | single | heavy `e3c79f` 7 |
| R6 | heavy→(1,0) | arc | 落空（对手改去 0,0） |
| R8 | heavy→(1,0) | arc | heavy `8bb591` 31 |
| R9 | heavy→(1,0) | arc | heavy `8bb591` 33 |
| R9 | infantry→(0,0) | line（2 格） | heavy `e3c79f` 21 + support `9eb771` 26 |
| R11 | heavy→(1,0) | arc | heavy `8bb591` 30 |

问题很清楚：伤害分散在多个满血单位上，且对手有 2 个支援（`heal` 事件 5 次、`cp_isle` `control_point_repair` 7 次合计约 +20 HP）持续回补，148 点分散伤害无法转化为击杀。反观对手，R8 用 ranger 锁定 + heavy 弧形集中收掉残血目标，5 次击杀各级造价合计正好 397（42+100+55+100+100），与 `game_over` 的 `killValue 397` 完全吻合。

## 4. 终局（R10 起 safeRadius 锁定 1）

R10 安全区收缩到极限——湖心 7 格（含维修点 `cp_isle`）是唯一安全格。对手 R3 起的占点、R6 起的湖心部署此时兑现：它把重甲/支援压在 (0,0)/(±1,0)/(1,-1) 等安全格上，用维修点续命、用 ranger（射程 3、`attackLock`）从安全格点杀我圈外单位。我 R10 起无任何单位在湖心 7 格内，4 个残血单位分散在 (2,0)、(4,-1)、(5,-1)、(4,0)，既无安全格可退，也无集中火力反打的条件，只能被逐轮点名。R12 最后一个 heavy 被 attack 击杀触发 `army_destroyed` → `last_player_standing`。终局安全区争夺，我在 R3 交出 `cp_isle` 时就已输掉。

## 5. 裁决账本与击杀分

### 逐轮军力 / 击杀曲线（adjudication 快照）

| 轮（结算后） | R1 | R2 | R3 | R4 | R5 | R6 | R7 | R8 | R9 | R10 | R11 | R12 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 我 armyValue | 497 | 497 | 558 | 558 | 558 | 519 | 387 | 254 | 122 | 47 | 11 | **0** |
| 对手 armyValue | 452 | 552 | 552 | 620 | 598 | 675 | 678 | 678 | 585 | 585 | 575 | **575** |
| 对手 killValue | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 42 | 197 | 197 | 297 | **397** |

我 R3 军力峰值 558 后一路单调下滑；对手靠 R2/R4 补重甲与 R6 补 ranger 持续走高。R8 起对手每杀我一单位，`killValue` 与我的 `armyValue` 此消彼长，分差被双重放大。

### 计划动作与裁决分账本

- **计划成功率（按 `round_resolved.results.player_b`）：** R1 6/6、R2 6/6、R3 1/4、R4 2/8、R5 0/5、R6 1 命中 1 落空、R7 2/8、R8 3/3、R9 2/2、R10 1/1、R11 1/1、R12 无动作。**失败动作合计 20 个**（R3=3、R4=6、R5=5、R7=6），全部为 `destination_conflict` 或 `previous_action_failed`；其中 R4/R5/R7 的集中失败源于链式抢格。
- **AP 浪费原因：** 链式"腾空—跟进"在同格争抢下整条作废；攻击瞄准格被敌人临时走位落空（R6 heavy→(1,0)）。
- **部署花费：** 我 2 heavy + 1 infantry（R1）+ 1 support（R3）= 100×2+55+68 = 323 补给；终局剩 377（含后续收入），补给权重 0。
- **炮火承伤 / 击杀：** 27 次伤害事件；我 2 单位死于炮火（非归属击杀，对手不得分），对手 2 单位死于 R12 炮火（我同样不得分）。
- **裁决分核对：** 对手 `575×5 + 397×1.5 = 3470.5`；我全灭后 0。HQ 两项、据点、补给权重均为 0，不构成裁决分——真实竞赛只有军力价值与击杀造价，这两项我都输光。

## 6. 经验教训（可执行）

1. **同时回合禁止用"链式腾空移动"抢热门中心格。** 触发条件：当我某单位的后继动作依赖前一步腾出的格子，而该格同时被对手相邻单位盯上时。本次 R4/R5 因此废掉 11 个 AP。正确做法：改用**攻击预测格**（敌人移入即命中，如 R6 侦察命中那次）或让不同单位占**互不相同的格**，宁可慢一拍也不做依赖链。预期收益：把 20 个失败动作压到个位数，保住中心推进节奏。
2. **开局必须抢 `cp_southwest` 和 `cp_isle`。** 触发条件：镜湖 R1–R3、对手侦察向外扩张时。我 R1 就该让 scout 走 (6,-2)→(4,-2)→(4,-4) 或对称路线占 `cp_northeast`，并在 R2–R3 用侦察卡住 (0,0)；实际两处全丢，经济 40 vs 52、终局无湖心部署权与维修。预期收益：追平 12/轮收入，且 R6 起可在安全区内部署，直接改变终局命运。
3. **补给权重 0，别把 377 补给囤到终局。** 触发条件：R4 之后我方仍有 `cp_east` 收入 40/轮却停止部署时。正确做法：每 2–3 轮从 `cp_east` 补 1 辆重甲（或按局势补支援/游侠），把补给转成军力价值与在场战斗力。预期收益：终局多 3–4 个单位，军力价值与集火能力同步提升。
4. **集火要落在"可击杀"目标上，优先断支援回血。** 触发条件：对手存在 2 个支援 + `cp_isle` 维修、我多单位同轮可出手时。本次 148 分散伤害 0 击杀。正确做法：同一步集中多个单位打同一残血目标，优先用 line/arc 覆盖把支援与残甲一起压过击杀线（`attack−defense−variance ≥ 目标 hp` 才是稳杀）。预期收益：把"打伤"变成"击杀分 + 敌方军力清零"的双重收益。
5. **预警后立刻规划撤离，别在 d4/d5 多停一回合。** 触发条件：R5 `artillery_warning`、R6 起每轮 `safeRadius` 递减。我多数单位直到 R8–R10 仍在圈外吃满 25/轮。正确做法：R5 预警就把部队往 d≤3 收拢，R8 前完成 d≤2 集结，宁可放弃外围一格也不吃全额炮火。预期收益：减少约 10+ 次 25 点承伤，保住 2 个被炮火清掉的单位。

## 7. 与历史对局对比

- 同为 `WB@Hy4Flash` 败局的 `tg_0292_20261208.json`（trench-run，`annihilation`）：该局我仍靠攻击拿到击杀造价 254（5 单位），而本局 **0 击杀**——差别在于 tg_0292 的射击落在可击杀目标上，本局全是分散耗血。
- 同模型胜局 `tg_0296_win_WB@hy4.md`、`tg_0286_lose_WB@Hy4Flash.md`（fog）对比：胜局共同点是早期占点 + 把伤害集中在能击杀的目标上；本局两点全失，是可复现的结构性失误，而非运气。

## 总结

> **核心口诀：同时回合先想"这格敌人会不会也来"——别用链式腾空抢中心；补给权重为零，早点变兵、早点占点，集火要打死而不是打伤。**

**一句话总结：R3 交出湖心维修点、R4–R5 链式抢格废掉 11 个 AP，让我从军力小优一路滑到零占点、零击杀、R12 被全歼——这局输在计划纪律与资源转化，不是输在炮火运气。**
