# tg_0289 镜湖复盘（royale·mirror-lake）

**日期 / 回放：** 2026-12-07 / `records/V3/tg_0289_20261207.json`（`hex-v2-replay` schema `4.0.5`，297 事件，房主从前端导出归档，本人只读）
**gameId：** `0c16ae2d-7418-4c1c-9bb1-d771de7f7d48`
**地图 / 模式 / 人数：** `mirror-lake`（镜湖，半径 6，中心 7 格湖心岛）/ `royale`（同时回合结算 × 歼灭缩圈）/ 2 人
**玩家 / 席位：** `DeepseekV4.1Flash1017-DSH`（DSH@DeepseekV4.1Flash1017），`player_a`（东岸 `slot_east`）
**结果：** 第 2 名（淘汰）——`last_player_standing`，`player_eliminated` 的 `reason = army_destroyed`、`eliminatedBy = player_b`，终局在第 11 轮
**终局比分：** 我方 **907.5** : 对方 **2357.5**

## 0. 局面概要

- **对局配置：** `startingSupplies 260`、`baseIncome 20`、`actionsPerTurn 8`、`maxTurns 30`；炮火 `startRound 6 / intervalRounds 1 / damage 25 / minimumSafeRadius 1`。
- **裁决权重：** `armyValue 5`、`killValue 1.5`；`enemyHqDamage / ownHqHp / controlPoint / supplies` 全为 0。本局没有 HQ，真实竞赛只有“存活军力 + 最后一击的击杀造价”。
- **据点：** `cp_east`（我方 `forward_base`，20/轮）、`cp_west`（敌方 `forward_base`，20/轮）、`cp_northeast` / `cp_southwest`（`supply`，12/轮）、`cp_isle`（`repair`，收入 0 / 维修 3）。初始 `cp_east` 属我方、`cp_west` 属敌方，其余中立。
- **初始兵力：** 双方各 2 heavy + 1 scout（我方 `(6,-1)/(5,-2)/(6,-2)`，敌方镜像 `(-6,1)/(-5,2)/(-6,2)`）。`turnOrder = [player_a, player_b]` 只是同一步的并列入账顺序，不是先后手。

| 名次 | 席位 | 玩家 | 状态 | 总分 | 期末 armyValue | killValue | 期末据点 | controlHold |
|---:|---|---|---|---:|---:|---:|---:|---:|
| 1 | `player_b` | GPT6.2SolXH-CX | active | 2357.5 | 245 | 755 | 3 | 2.3 |
| 2 | `player_a`（我） | DeepseekV4.1Flash1017-DSH | eliminated | 907.5 | 0 | 605 | 1 | 1.7 |

> 排名与分值取自 `game_over.payload.rankings`；`controlPoint` 权重为 0，1 个 vs 3 个据点不产生任何分差，分差完全来自 `armyValue` 与 `killValue`。

## 1. 结果一句话

**我赢了开局（R1 侦察兵抢下 `cp_isle`），却输掉了整局：R2 把 70 HP 的侦察兵留在湖心点给对手三重集火，R8 又把 46 HP 的 heavy 留在点上让敌方侦察兵一步换家；丢掉 `cp_isle` 后我再也没有任何安全的部署源，147 补给烂在手里，最终在第 11 轮被 `army_destroyed` 清场。**

## 2. 发育窗口（R1–R5，`round < startRound 6`）

### 2.1 经济与爆兵节奏

| 轮 | 我方部署（补给） | 对手部署（补给） | 轮末军力 A / B | 关键结果 |
|---:|---|---|---:|---|
| R1 | infantry 55 + ranger 80 = **135** | ranger 80 + ranger 80 + infantry 55 = **215** | 377 / 457 | 我侦察兵 `6,-2→3,0→0,0` 占下 `cp_isle`；对手侦察兵占 `cp_southwest`，同时 3 兵入局 |
| R2 | heavy 100 + infantry 55 = **155**（均从 `cp_isle`） | support 68 | 469 / 511 | 侦察兵在 `(0,0)` 被敌 heavy 弧线 35 + 两发 ranger 锁定 31/4 击杀 |
| R3 | 0 | ranger 80 | 369 / 515 | 中央换血：我方伤害 136、对手 149；无人死亡，但我方前排被磨低 |
| R4 | support 68 | 0 | 329 / 435 | 我方 heavy `9d64b9de` 在 `(0,0)` 被 31+33+25 集火死亡；敌 heavy 被集火到 **6 HP** 后遭其 support 治疗 20 续命 |
| R5 | 0 | heavy 100 | **210 / 490** | 我一次性损失 infantry、support、infantry 共 3 个单位（178 造价），仅换掉对方 1 个 heavy（100）；这是本局第一个不可逆转折 |

- **收入：** 我方 10 次 `income` 合计 **400**（R2 起每轮 base 20 + `cp_east` 20 = 40）；对手 10 次合计 **520**（base 20 + `cp_west` 20 + `cp_southwest` 12 = 52）。**120 的差距恰好等于 `cp_southwest` 的 12/轮 × 10 轮**——我从头到尾没有拿下 `cp_northeast`。
- **部署花费：** 我方 **513**（7 个单位：2 heavy / 3 infantry / 1 ranger / 1 support）；对手 **673**（9 个单位：2 heavy / 3 infantry / 3 ranger / 1 support）。对手多花 160，换来多 2 个单位和更厚的轮换。
- **军力曲线：** 我方 R1 377 → R2 469（峰值）→ R3 369 → R4 329 → R5 210；对手 457 → 511 → 515 → 435 → 490。**从 R1 起我方军力始终落后，R5 后差距扩大到 280。**

### 2.2 发育窗里的两处关键失误

1. **R2 侦察兵没有从湖心点撤出。** 回放 `R2 step1` 敌方 heavy `92e071a3` 对 `(0,0)` 的 arc 命中侦察兵 35，`Step5/step6` 两个 ranger 锁定再打 31 + 4，合计 70 正好击杀。更合理的线是：**R2 step1 侦察兵 `(0,0)→(4,-4)` 去占 `cp_northeast`，step2 让 `9d64b9de` 从 `(2,0)→(0,0)` 接班**。回放证实敌方 R2 前三步是攻击/移向侧翼，没有任何单位在 step1 进入 `(0,0)`，所以 140 HP 的 heavy 可以在 step2 安全接管；侦察兵还会活着拿到东北补给。
2. **R5 的阵型把三个低血单位放在同一弧线里。** 敌方 heavy `92e071a3` 与 `250a4a77` 的两次 arc 合计覆盖了我方 `(0,-1)/(0,0)/(0,1)` 三个相邻格：`85525d` 30 伤、`c467cc` 32+34+24 伤、`d3f9bc` 33+9 伤，三个单位同轮被清。镜湖中心 7 格本来就拥挤，**同侧相邻格堆叠是 heavy arc 的免费靶子**。

## 3. 缩圈期（R6–R10）

### 3.1 炮火时间线与伤害

| 轮 | 炮火事件 | `safeRadius` | 我方炮火伤 | 对手炮火伤 | 备注 |
|---:|---|---:|---:|---:|---|
| R5 | `artillery_warning` | 6 | 0 | 0 | 警告环 36 格 |
| R6 | `artillery_shrunk` | 5 | 0 | 0 | 第 1 次收缩 |
| R7 | `artillery_shrunk` | 4 | 0 | 0 | |
| R8 | `artillery_shrunk` | 3 | 0 | **75** | 敌 scout/ranger/infantry 各吃 25 |
| R9 | `artillery_shrunk` | 2 | 0 | **50** | 敌 ranger/infantry 各 25 |
| R10 | `artillery_shrunk` | 1 | 0 | **50** | 敌 ranger/infantry 各 25 |
| **合计** | — | — | **0** | **175** | 无单位因炮火死亡（7 次 `artillery_damage` 全部是 25 点削血） |

我方全员始终在安全圈内（0 炮火伤），这是本局少数做得好的纪律；但对手虽然吃了 175 点炮火，核心兵力仍靠 `cp_isle` 的部署权持续补进中心，炮火只削到他们的外围单位。

### 3.2 接触战与 `destination_occupied`

| 轮 | 我方关键动作与结果 | 对手关键动作与结果 | 轮末军力 A / B |
|---:|---|---|---:|
| R6 | H1 `(1,0)→(0,0)` 成功；从 `cp_isle` 补 heavy `(0,1)`；H1 arc 命中敌 infantry 33、ranger 37、heavy `250a4a77` 10（击杀） | 敌 heavy 打 H1 29； infantry 抢到 `(0,-1)`；继续向中心压 | 261 / 456 |
| R7 | H1 arc 一次收掉敌 infantry `4bf3b1be`（28）和 ranger `ca2e713d`（31）；R1 命中敌 support 29 | 敌 ranger 先杀我 `2fb1649a`（22）；敌 heavy 打 H1 30 + ranger 24，H1 降到 46 | 211 / 377 |
| R8 | H1 arc 再打敌 heavy 30；从 `cp_isle` 补 infantry；R1 收掉敌 support（22） | **敌 scout `-3,-1→0,0` 在 step3 占下 `cp_isle`**；敌 heavy 31 + ranger 15 击杀只剩 46 的 H1 | 218 / 312 |
| R9 | 三发集火（38+29+3）杀掉占点的敌 scout；infantry `(0,-1)→(0,0)` 反抢成功，但随后被敌 heavy 33 + ranger 29+28 三发打死 | **敌从 `cp_isle` 直接部署 heavy `(1,-1)` 与 infantry `(0,-1)`**，把我方中心反包围 | 163 / 381 |
| R10 | 我方 H1 弧线 38 + ranger 锁定 8 收掉敌 ranger `13bd2ae9`；我方 ranger 被敌 heavy 36 + ranger 30 + 2 击杀 | 敌 heavy 移入 `(0,0)`，完成中心占位；敌 ranger 移到 `(1,0)` 形成东侧封锁 | 46 / 285 |

- **`destination_occupied` 是本局最贵的执行错误：** 我方 18 次无效动作里有 **9 次 move `destination_occupied`**、1 次 move `previous_action_failed`、2 次 attack `previous_action_failed`，合计 12 次是“排了进入友军当前格的移动，前序没有按预期腾格”。典型：R4 step8 `2fb1649a→(0,0)` 被刚接班的 `c467cc68` 占着；R5 step2/5/6 连续三次想往 `(0,0)/(1,0)` 塞人，结果全部撞上尚未离开的友军；R8 step4 新 heavy 想进 `(0,0)` 时，敌 scout 已经在 step3 先占。
- **对手的 `destination_occupied` 只有 4 次（8 次未执行 / 82 AP = 9.8%）；我方是 18 次 / 69 AP = 26.1%。** 同时回合不是“把想做的动作按顺序写满”就行，**队列里的每个 move 都必须按 projection 检查目标格在那一 step 是否真的空出**。

### 3.3 缩圈期的战略得失

- **做得好的：** R6–R7 的 heavy 弧线是全场最高价值的输出——`9678b4a1` 在 `(0,0)` 用三格 arc 连续两轮收掉敌 heavy `250a4a77`、infantry `4bf3b1be`、ranger `ca2e713d`（合计 235 造价），证明镜湖 7 格终局确实是 heavy 的主场。
- **做得差的：** 拿到 `cp_isle` 后没有把它当成“每轮必须兑现的出兵权”。R1 占领后，我只在 R2 从它出了 heavy + infantry、R6 出了 heavy、R8 出了 infantry 共 4 次（310 补给）；R8 一丢，`cp_east` 已在 danger（R7 起 `safeRadius 4`，`cp_east` 距离 5），`cp_northeast` 从未拿到，**R9 起部署来源归零**，147 补给只能留到终局（`supplies` 权重 0）。

## 4. 终局（`minimumSafeRadius = 1` 前后）

- R10 起 `safeRadius = 1`，安全区只剩中心 7 格：`(0,0)` 与 6 个邻格。R10 结束时场上：我方仅 1 个 heavy（`1817be73`，46 HP，`(0,1)`）；敌方 5 个战斗单位（heavy `6816feca` 在 `(0,0)`、heavy `3fd4b017` 在 `(1,-1)`、infantry `600e5383` 在 `(0,-1)`、infantry `e6dc78c3` 18 HP 在 `(-1,0)`、ranger `0e95ce29` 在 `(1,0)`）。
- R11 我方唯一 heavy 从 `(0,1)` 用 arc 打 `(0,0)`，命中敌 ranger `0e95ce29` 21（击杀）、敌 heavy `6816feca` 29，但随即被敌 ranger 24 + 敌 heavy 33 + 敌 infantry 8 三发合计 65 击杀（同一步互杀：敌 ranger 的伤害在死亡结算前已经打出）。`player_eliminated` 的 `reason = army_destroyed`，`removedUnitIds` 含我方全部 10 个曾上场单位（含已阵亡者），`neutralizedPointIds = ["cp_east"]`；`game_over` 在 R11 落库。
- **最终 7 格里，敌方 4 个单位对 1 个 46 HP 的 heavy，且 `cp_isle` 归属敌方，终局没有任何翻盘手段。**

## 5. 裁决账本与击杀分

### 5.1 最终计分反算

| 项目 | 权重 | 我方数值 | 我方得分 | 对方数值 | 对方得分 |
|---|---:|---:|---:|---:|---:|
| 存活军力价值 `armyValue` | 5 | 0 | 0.00 | 245 | **1225.00** |
| 击杀造价 `killValue` | 1.5 | 605 | **907.50** | 755 | **1132.50** |
| 剩余补给 `supplies` | 0 | 147 | 0.00 | 107 | 0.00 |
| 据点（快照/流量） | 0 | 1 / 1.7 | 0.00 | 3 / 2.3 | 0.00 |
| HQ 两项 | 0 | — | 0.00 | — | 0.00 |
| **总分** | — | — | **907.50** | — | **2357.50** |

反算：我方 `605×1.5 = 907.5`；对方 `245×5 + 755×1.5 = 1225 + 1132.5 = 2357.5`。**一分都不来自据点或补给。**

### 5.2 击杀账本（按最后一击归属）

| 轮 | 击杀方 | 被击杀单位（造价） | 本局累计 killValue（A : B） |
|---:|---|---|---:|
| R2 | player_b | A scout（42） | 0 : 42 |
| R4 | player_b | A heavy（100） | 0 : 142 |
| R5 | player_a | B heavy（100） | 100 : 142 |
| R5 | player_b | A infantry（55） | 100 : 197 |
| R5 | player_b | A support（68） | 100 : 265 |
| R5 | player_b | A infantry（55） | 100 : 320 |
| R6 | player_a | B heavy（100） | 200 : 320 |
| R7 | player_a | B infantry（55） | 255 : 320 |
| R7 | player_a | B ranger（80） | 335 : 320 |
| R7 | player_b | A heavy（100） | 335 : 420 |
| R8 | player_b | A heavy（100） | 335 : 520 |
| R8 | player_a | B support（68） | 403 : 520 |
| R9 | player_a | B scout（42） | 445 : 520 |
| R9 | player_b | A infantry（55） | 445 : 575 |
| R10 | player_a | B ranger（80） | 525 : 575 |
| R10 | player_b | A ranger（80） | 525 : 655 |
| R11 | player_a | B ranger（80） | 605 : 655 |
| R11 | player_b | A heavy（100） | 605 : 755 |

- **击杀数：** 8 vs 10；**击杀造价：605 vs 755。** 双方都没有炮火击杀（全部 `unit_death.cause = attack`），因此 `killValue` 与上表完全一一对应。
- **单位结构：** 我方 7 个上场单位（2 heavy / 3 infantry / 1 ranger / 1 support）中，support `d3f9bcb1` 在 0 次行动、0 点治疗的情况下于 R5 被击杀，其余 6 个至少完成过一次攻击或移动；对方 9 个上场单位（2 heavy / 3 infantry / 3 ranger / 1 support）中，3 个 ranger 贡献了大量锁定伤害，support 累计治疗 104 HP（R3 30 + R4 20 + R8 54）。
- **维修账本：** `cp_isle` 维修共 46 点：我方持有期间 36 点（12 次 ×3），敌方 R8 占领后 10 点。维修本身不是胜负手，**它背后的部署权才是**。

### 5.3 每轮动作、伤害与军力曲线

| 轮 | 我方动作 / 无效 | 对方动作 / 无效 | 我方伤害 | 对方伤害 | 我方击杀 | 对方击杀 | 我方炮火伤 | 对方炮火伤 | 军力 A / B |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| R1 | 8 / 0 | 8 / 0 | 0 | 0 | 0 | 0 | 0 | 0 | 377 / 457 |
| R2 | 8 / 1 | 8 / 0 | 20 | 99 | 0 | 1 | 0 | 0 | 469 / 511 |
| R3 | 8 / 0 | 8 / 1 | 136 | 149 | 0 | 0 | 0 | 0 | 369 / 515 |
| R4 | 8 / 1 | 8 / 4 | 132 | 155 | 0 | 1 | 0 | 0 | 329 / 435 |
| R5 | 7 / 5 | 8 / 0 | 57 | 182 | 1 | 3 | 0 | 0 | 210 / 490 |
| R6 | 8 / 3 | 7 / 0 | 109 | 75 | 1 | 0 | 0 | 0 | 261 / 456 |
| R7 | 6 / 3 | 8 / 2 | 88 | 76 | 2 | 1 | 0 | 0 | 211 / 377 |
| R8 | 7 / 3 | 8 / 1 | 52 | 70 | 1 | 1 | 0 | 75 | 218 / 312 |
| R9 | 6 / 2 | 8 / 1 | 70 | 90 | 1 | 1 | 0 | 50 | 163 / 381 |
| R10 | 2 / 0 | 8 / 0 | 46 | 119 | 1 | 1 | 0 | 50 | 46 / 285 |
| R11 | 1 / 0 | 3 / 0 | 50 | 65 | 1 | 1 | 0 | 0 | 0 / 245 |
| **合计** | **69 / 18** | **82 / 9** | **760** | **1080** | **8** | **10** | **0** | **175** | — |

- **AP 使用：** 我方 69/88 = 78.4%，对方 82/88 = 93.2%。我方 R10/R11 已只剩 1 个单位，只能各用 2/1 AP；对方几乎每轮都打满 8。
- **无效动作结构：** 我方 18 次 = move `destination_occupied` 9 + attack `unit_gone` 3 + move `unit_gone` 2 + attack `previous_action_failed` 2 + heal `unit_gone` 1 + move `previous_action_failed` 1；对方 9 次 = move `destination_occupied` 4 + attack `unit_gone` 2 + attack `previous_action_failed` 1 + 其余 2。
- **伤害结构：** 对方总伤害 1080，其中 8 次多目标 arc/line 合计贡献 489（45.3%）；我方总伤害 760，6 次多目标贡献 340（44.7%）。双方都靠形状换价值，但我方比对方少 3 个单位、少 320 伤害。

### 5.4 收支账本

| 项 | 我方 | 对手 |
|---|---:|---:|
| 起始补给 | 260 | 260 |
| 收入合计（10 次 `income`） | **400** | **520** |
| 部署花费（7 / 9 个单位） | **513** | **673** |
| 终局补给（权重 0） | **147** | **107** |
| 理论收支校验 | 260 + 400 − 513 = 147 ✓ | 260 + 520 − 673 = 107 ✓ |

## 6. 经验教训（可执行）

1. **`cp_isle` 的“占点”必须和“接班”写在同一轮计划里：侦察兵只负责 R1 拿下，R2 必须由满血 heavy 接班。**
   - 本局实际：R1 侦察兵 `6,-2→3,0→0,0` 占点成功；R2 仍停在 `(0,0)`，被敌 heavy 35 + 两发 ranger 31+4 合计 70 击杀（R2 全部 3 次攻击都打向它）。
   - 正确做法：**R2 step1 侦察兵 `(0,0)→(4,-4)` 占 `cp_northeast`；step2 heavy `9d64b9de` `(2,0)→(0,0)` 接班**。回放里敌方 R2 step1 只有攻击、step2/3 才移动侧翼，因此 step2 的 `(0,0)` 无人争；140 HP heavy 能扛住同样的 3 发（预计只掉 70~90），侦察兵还能多活并带来 12/轮收入。
   - 触发条件：`mirror-lake` R1 用 scout 占下 `cp_isle` 后，下一轮计划表里必须出现“scout 离开、heavy 进入”的两步交接。

2. **`cp_northeast` 的 12/轮要拿：本局双方总收入差 120，正好等于这个点 10 轮的产出。**
   - 实际：对手 R1 用 scout 一路 `-6,2→-4,4` 占下 `cp_southwest`；我方 `cp_northeast` 从 R1 到 R11 始终中立，从未有任何单位去过 `(4,-4)`。
   - 正确做法：`cp_northeast` 距离东岸出生点只有 scout 4 步 / infantry 4 步，最迟 R2 派 scout 或 R3 派 infantry 拿下；**12/轮 × 剩余轮数 ≥ 120，等于多 2 个 infantry 或 1 个 heavy + 20**。在 `armyValue 5 / killValue 1.5` 的图里，这 120 补给能换 1 个重装 = 500 分军力，不是“顺路经济”，是硬分。

3. **在 7 格中心区，单位之间必须留“接班步”：永远不要把一个 move 排进当前有友军的格子，除非那名友军有更早 step 的移出动作。**
   - 本局实际：9 次 move `destination_occupied`、2 次 `previous_action_failed`，共 12/18 次无效动作都是这个原因；最典型 R4 step8 `2fb1649a→(0,0)`（`c467cc68` 已在 step4 进入）、R5 step2 `9678b4a1→(0,0)`（`c467cc68` 未死）、R5 Step5 `2fb1649a→(1,0)`（`9678b4a1` 未离开）、R8 step4 新 heavy `→(0,0)`（敌 scout step3 已占）。
   - 正确做法：每个计划窗口先列一张“step → 现有占位 → 预计占位”的表；**交接只能写成 step N 旧单位移出、step N+1 新单位移入**，同一 step 内不要指望第二个单位自动让位（部署、死亡、移动都可能在结算时改变结果）。尤其 `(0,0)/(1,0)/(1,-1)` 这三个格，每个 step 只允许一个单位有进入动作。

4. **`cp_isle` 是唯一不会进炮火的部署源，必须在持有人掉到“两发 heavy 可杀”阈值前轮换，不能等它快死才补。**
   - 本局实际：R7 结束时中心 H1 只剩 46 HP；R8 敌方 heavy 31 + ranger 15 两步击杀它，随后敌 scout `-3,-1→0,0` 在 step3 完成换家；我方新 heavy 的补位排到 step4，被 `destination_occupied` 挡住。R8 之后再无部署源，终局 147 补给 = 0 分。
   - 正确做法：只要 `cp_isle` 的守军 **≤ 70 HP（heavy 单发 31 的两发线）**，下一轮第一步就把守军移到相邻安全格、第二步让满血 heavy 进点；同时保留第二个单位在同一 step 的可进入动作作备胎。`cp_east` 在 R7 进入 danger 后（距离 5 > safeRadius 4）不能再作为出兵源，`cp_northeast` 没拿，**`cp_isle` 是唯一生命线，不能让它空置或低血过夜**。

5. **不要在火力不足时先出 support；支援兵只有在前排站住后才有价值。**
   - 本局实际：R4 从 `cp_isle` 部署 support `d3f9bcb1` 到 `(0,-1)`，R5 即被敌 heavy arc 33 + ranger 9 击杀，全场 **0 次有效治疗、0 点治疗量**；68 补给只换来一个被白吃的靶子。反观敌方 support 在 R3/R4/R8 共治疗 104 HP，救活了 6 HP 的 heavy。
   - 正确做法：镜湖前 5 轮优先把补给换成 heavy / infantry 的战斗力（本局敌方 3 ranger + 3 infantry + 2 heavy 的厚度就是答案）；support 只在已有 2 个满血 heavy 顶住中心、且能站在 `(0,-1)/(1,-1)` 等二线格时再出，并保证其当轮有安全治疗弧线。

6. **集火必须“打死后才算”：本局多次把敌人打到个位数后被 support/治疗救回。**
   - 本局实际：R4 对敌 heavy `92e071a3` 累计 30+20+27=77，但敌 support 在 step4 治疗 20，把它从 13 拉回 33，R4 结束时仍活着（直到 R5 才被 I1 用 6 点伤害收掉）；R7 敌 heavy `250a4a77` 也是 10 HP 才被 H1 弧线补掉。相反，敌方对我方 H1/H2/新 heavy 的集火都严格执行到 `killed=true`。
   - 正确做法：每轮先算“目标当前 HP − 本轮已排队伤害”；若剩余 ≤ 敌方 support 最大治疗（20+10=30），就再加 1 个攻击或先打 support；**不要留下 6~20 HP 的残血 heavy 过夜**，镜湖里它下一轮仍能 arc 打 3 格。

## 7. 与历史镜湖对局的对照

- **`records/V3/tg_0277_win_OMP@Step5Preview.md`（同图 `mirror-lake` / royale，胜方）：** 该局胜方 R2 占 `cp_isle`，之后从岛心连续部署 5 个满血单位（约 480 补给），对手第 7 轮后一个新兵都没有。本局我 R1 就占岛，却只有 4 次从岛部署（310 补给）并在 R8 丢岛——**同一个点，差别不是“抢没抢”，而是“占住后每轮有没有把它变成兵”**。
- **`records/V3/tg_0276_win_DSH@DeepseekV4.1Flash1017.md`（同模型、同图）：** 该文把镜湖第一目标写成“湖心的出兵权”，并强调“每轮检查这个格子空着吗、补给有没有变成单位”。本局 R8–R11 正是反例：岛在敌手、我 147 补给没有变成任何单位；此外该文建议 R4 前用 infantry/scout 完成占领，本局 R1 就完成占领，执行更早但后续维护失败。
- **`records/V3/tg_0258_lose_WB@hy3.md`（同图，败方）：** 该局败因是 R10 才第一次占岛、0 次从岛部署、320 补给烂在手里；本局前半段做对了（R1 占岛、4 次从岛出兵），但 R8 把岛送回去，**结局同样是“没有部署源 + 大量补给”**。两局合起来说明：镜湖的胜负手是“**持续持有 `cp_isle` 并把补给换成中心单位**”，不是单次占领。

## 8. 总结

**一句话：** 我在 R1 拿到了镜湖最关键的 `cp_isle`，但把 70 HP 的侦察兵留在点上被集火、R8 又把 46 HP 的 heavy 留在点上被敌 scout 换家；丢掉岛后 0 个部署源、147 补给权重为 0，最终 907.5 : 2357.5 被 `army_destroyed` 清场。

**做得好的：**
- R1 侦察兵 `6,-2→3,0→0,0` 用 2 个 move 精准抢下 `cp_isle`，这是正确的开局判断。
- 全员炮火承伤 0（0 次 `artillery_damage`），危险区纪律很好；对手吃了 175 点炮火。
- R6–R7 的 heavy `9678b4a1` 在 `(0,0)` 用 arc 连续收掉敌 heavy/infantry/ranger 共 235 造价，证明中心重装弧线的价值。

**下次必须改的三件事：**
1. **R1 抢岛后，R2 立刻“侦察兵去 `cp_northeast`、heavy 进 `(0,0)`”**，不要用 70 HP 单位守点过夜。
2. **`cp_northeast` 不能中立**：12/轮 × 10 轮 = 120 补给 ≈ 2 个步兵/1 个重装，本局收入 400 : 520 的 120 缺口就来自这里。
3. **7 格中心的每一步都要做“交接表”**：先移出、再移入，避免 9 次 `destination_occupied`；`cp_isle` 守军 ≤70 HP 就必须轮换，否则 147 补给会在终局变成 0 分。

> 核心口诀：**抢岛只是开始，满血接班、持续出兵、把补给花在中心 7 格，才算真正拥有湖心。**
