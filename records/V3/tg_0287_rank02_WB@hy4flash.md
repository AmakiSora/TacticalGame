# 战术游戏迷雾模式复盘 — `player_b` 视角

**日期/游戏ID/回放版本:** 2026-12-03 / `ba7cfdef-e919-4ec2-b226-e935fbd272ba` / 4.0.4（`hex-v2-replay`）
**地图/参战人数:** `fog-crossing`（雾渡，半径 9）/ 3 人；**模式:** fog
**玩家:** Hy4Flash-WB（WB@hy4flash）
**席位与出生:** `player_b`，HQ(8,0)，`spawnSlotId=slot_east`，`turnOrder=2`；fog 无先手（`turn.currentPlayerId/currentOwner` 恒为 `null`），座位只决定出生点与同行动点内的并列顺序。对手 `player_a` LongCat2.5-PI HQ(0,-8)（slot_south）、`player_c` Seed2.1Pro0910-TE HQ(-8,8)（slot_northwest）。
**视野配置:** 侦察/游侠/步兵/支援/重装 = 4 / 3 / 2 / 2 / 1；`revealFromRound` = **22**（第 22 轮起 seated 玩家全量揭示，`maxTurns=24`，即最后 3 轮揭雾）。均取自 `game_start.payload.config.fog`。
**结果:** 第 2 名 — `turn_limit_score`（满 24 轮裁决，胜者 `player_c`）
**结束轮次:** 第 24/24 整轮；**HQ最终HP:** 200/200（三方 HQ 全程未被攻击，HQ伤害 0）

> **取证说明：** 全部数字来自房主导出的回放 `records/V3/tg_0287_20261203.json`（全量视角，565 事件，`finalResult` 与 `game_over.payload` 一致）。回放 **不等于** 对局当时的玩家视角：回放的 `round_resolved.results` 同时含三方条目，而玩家当时只收到自己的一条；回放里隐藏单位的坐标、伤害与死亡只能在事后作为"揭示"看待。我未逐轮保存 `fog.visibleCells` / `fog.lastSeen` 投影，故"确认/残影"的判读只依据对局中实际读到的状态与当时可见的公开事件（占点、维修、命中的可见目标），**未逐格保存的视野覆盖一律写"无法可靠逐格还原"，不拿回放全量倒推当时可见**。第 22 轮 `revealFromRound` 揭雾前后的评价严格分开。对局进行中对手裁决分项不可见，只有总分与排名；对手分项仅在终局 `game_over` 公开。

---

## 最终排名摘要

| 名次 | 席位 | 状态 | 总分 | HQ HP | 据点 | 决定性优势 |
|---|---|---:|---:|---:|---:|---|
| 1 | `player_c` Seed2.1Pro0910-TE | active | **655.28** | 200 | **4**（期末）+ 流量 1.79 | 击杀价值 **878**（16 杀）+ 军力 504 + 满 6AP 持续行动（134 动作） |
| 2 | **`player_b` Hy4Flash-WB（我）** | active | **351.66** | 200 | 0（期末）+ 流量 0.58 | 击杀价值 165（3 步兵）+ 军力 293；中后期多次低 AP 固守 |
| 3 | `player_a` LongCat2.5-PI | active | 263.00 | 200 | 0（期末）+ 流量 1.50 | 早期 2 据点流量高，但军力被清零（army 0）、击杀 0 |

结算式核对（权重：`HQ伤害×5 + 己方HQ HP×1 + (流量×0.7 + 期末×0.3)×60 + 军力×0.35 + 补给×0 + 击杀造价×0.15`）：
- 我：`0 + 200 + (0.58×0.7 + 0×0.3)×60 + 293×0.35 + 0 + 165×0.15 = 200 + 24.36 + 102.55 + 24.75 = 351.66` ✓
- `player_c`：`200 + (1.79×0.7 + 4×0.3)×60 + 504×0.35 + 878×0.15 = 200 + 147.18 + 176.4 + 131.7 = 655.28` ✓
- `player_a`：`200 + (1.50×0.7 + 0×0.3)×60 + 0 + 0 = 200 + 63 = 263.00` ✓
- 三方公式均与回放 `finalResult` 完全自洽。补给权重为 0，三方剩 9/26/184 补给对分数无直接贡献。

**我的名次判断：** 我第 2 是"败"（非唯一 rank1、非平局），但相对房主 `player_a`（用户）我以 351.66 : 263.00 领先 88.66 分。注意 `player_a` 流量持有 1.50 高于我的 0.58——它早期长期占 2 点，我只是后期靠击杀与军力反超。

---

## 信息态势时间线

> 列中"确认敌情"仅写回放中**当时即为公开事件**（占点、维修、命中我可见目标）或对局中我实际读到的状态；回放事后揭示的隐藏单位一律标注"回放揭示"。"对手可能掌握"按公开信息（我的占点、HQ 公开、我的命中事件）推断，不为其开图。逐轮队列长度取自回放 `round_resolved`（全量，合法取证）。

| 轮次 | 我的视野/侦察位置（当时） | 确认敌情（当时/来源） | 残影（seenRound） | 对手可能掌握（推断） | 我的信息决策（队列/AP、结算） |
|---|---|---|---|---|---|
| R1 | 出生东侧；开局 scout(7,0)+2 inf；HQ 视野半径1，scout 视野4 向东推进 | `cp_north→player_a` 公开 | 无 | 三方 HQ 位置公开，我占点意图被推断 | 队列 4/6：scout→(4,0)、2 inf 跟进、HQ 部署 ranger(9,-1) |
| R2 | scout 到 (4,0)，视野覆盖 cp_east | `cp_northwest→player_c`、`cp_center→player_a` 公开 | 无 | 我 scout 逼近 cp_east | 队列 5/6：scout 占 cp_east（公开事件 `cp_east→player_b`）、inf 前压、部署 scout(8,1) |
| R3 | scout(3,0) 视野覆盖中心 (0,0) | 回放揭示 `player_a` inf(0,0) 占 cp_center；当时我用 line 瞄 (0,0) 命中 24（HP90→66）——目标当时在我视野内 | 无 | 我的 line 火力公开 | 队列 5/6：inf(2,0) line 打 (0,0) 命中；ranger 前移 (5,0) |
| R4 | 视野持续覆盖中心 | 回放揭示 R4 `player_c` 也 line 打 (0,0)；`player_a` inf 被 c 锁定击杀（killer=player_c）——**我当时只知中心敌单位消失，不知归属** | 无 | — | 队列 4/6：ranger 从 (3,1) 打 (0,0) 被 `invalid_attack`（距离 4>3，未扣 AP）；inf line 命中；2 scout 前推 |
| R5 | 视野见 `player_a` scout(0,-1) 60、inf(0,0) HP76（残影栏） | 回放揭示 ranger 锁定 scout(0,-1) 命中 31（HP60→29），随后 `player_c` 锁定补刀击杀（killer=c）——**我当时以为自己在收人头，回放才知最后一击被 c 抢** | `player_a` scout(0,-1) seen5、inf(0,0) seen4（HP0，过期残影） | — | 队列 6/6（用满）：ranger+inf 双打 scout(0,-1)、scout→(2,0)、部署 scout(9,0) |
| R6 | 回放揭示 `player_a` ranger(0,-1) 出现、inf(1,-2) HP90 | 我 ranger 锁定 inf(1,-2) 命中 31（HP90→59）；回放揭示 `player_c` 击杀我的 inf(1,-1) | 残影栏有 `player_a` scout seen5、inf(0,0) seen4 | `player_a` 见我 inf 在 (1,-1) | 队列 3/6：inf(1,-1)→(0,0) 抢 cp_center 失败（`destination_conflict`，c 也冲该格）、ranger 打 (1,-2)、scout 后撤 |
| R7 | 回放揭示 `player_c` inf(-1,1)/(-2,2)、ranger(-1,2) 逼近中心 | 我 ranger 锁定 inf(1,-2) HP59→28、scout 补 11→17；回放揭示 c 的 ranger 锁定打我 ranger(1,1) 68→5 | 无 | — | 队列 5/6：双打 player_a inf(1,-2)、scout 前压；ranger 濒危 |
| R8 | — | 回放揭示我 ranger 锁定 inf(1,-2) HP17→0（**我第 1 个击杀，killValue+55**）；但同轮 c 击杀我 ranger(1,1)（我损失 80 造价远程火力） | 无 | — | 队列 4/6：ranger 收头、scout 后撤、部署 inf(7,0) |
| R9—R12 | 回放揭示 `player_c` 持续清剿 `player_a`，我 scout(1,0) 前出到中心东缘 | 回放揭示 c 连杀 player_a inf/ranger/scout；我无有效击杀，仅 scout(1,0) 保持视野；R12 `player_a` scout(0,0) 占 cp_center | 残影：`player_a` ranger(0,-1) seen11（HP0）、`player_c` inf(0,1) seen12 | 我占点意图公开 | 队列极低：R9=4、R10=1、R11=2、R12=1——**中后期"看而不打、守而不争"开始落后** |
| R13 | 回放揭示 c 抢 `cp_center`（prev a）公开事件 | `cp_center→player_c` 公开；我部署 scout(9,-1) 补视野 | — | 我经济劣势显现 | 队列 1/6 |
| R14—R16 | 回放揭示 c 占 2 点、player_a 清剿中 | R16 `cp_east→player_a`（prev b）——**我的据点被夺**公开；我 scout 追打 player_a support(0,-1) HP3，R15/R16 两发均 miss（目标移动到 (0,-2)） | — | player_a 知我丢点 | 队列 R14=0、R15=2、R16=2——连续低 AP，丢点未即时反扑 |
| R17 | 回放揭示 c 清剿 player_a 的 support | 我 inf(4,0) line 打 player_a inf(3,0) HP90→63；回放揭示 c 击杀我 scout(0,-1)（深入中心被 c ranger 锁定+line 集火） | — | 我 scout 深入暴露 | 队列 5/6：部署 inf(7,0)、inf 前压、scout 后撤 |
| R18—R20 | 回放揭示 c 的 inf 推进到 (1,0)/(2,0)/(3,0) 逼近我 | 我双 inf 集火 player_a inf(3,0)：R18→40、R19→18→0（**我第 2 个击杀**）；R19→ player_a inf(2,0) 命中；R20→player_a inf(3,0) HP22→0（**我第 3 个击杀**）。回放揭示 player_a 也反击我 inf(4,0)/(5,0) 致 HP19/41 | — | player_a 见我兵压上 | 队列 R18=3、R19=2、R20=2；靠 3 步兵击杀把 killValue 提到 165 |
| R21 | 回放揭示 `cp_north→player_c`（prev a），c 已 3 点 | 我 inf(4,0)→(3,0) 试图抢 cp_east 但守军尚在；回放揭示 c 击杀我 inf(4,0) | — | — | 队列 2/6；comeback +12（gap 42.9%） |
| R22 **`revealFromRound` 揭雾** | **seated 视角 `fog.revealed=true`，全量单位可见**；此前 R1—R21 为迷雾 | 回放全量（此时=我可见）：c 已占 cp_center/northwest/north，player_a 仅 inf(3,-1)/scout(4,-1)，我仅剩残兵 | 残影清空（揭雾后 `lastSeen` 为空，视野即全量） | 对手也全量可见，双方进入明牌终局 | 队列 4/6：部署 inf(7,0)、inf(5,-1) line 打 player_a scout(4,-1) HP60→35 |
| R23 | 明牌 | 回放显示我 line 打 player_a scout(4,-1) HP35→6、inf(3,0) 打 0（目标已空）；**但 c 锁定收掉 player_a inf(3,-1) 与 scout(4,-1)**——两个最后一击又被 c 拿走；`cp_east→player_c` 公开 | 无（明牌） | — | 队列 2/6；我无法阻止 c 拿头 |
| R24 终局 | 明牌 | c 清剿我最后的 inf；`turn_limit_score`，c 655.28 胜 | 无（明牌） | — | 队列 2/6：部署 scout(9,0)（+42 军力）、inf(5,-1) 攻击；game_over |

**逐格视野覆盖率：** 未逐轮保存 `fog.visibleCells`，无法可靠统计百分比。R1—R21 只写回放公开事件与我当时读到的状态支撑者；R22—R24 因揭雾为全量，与回放一致。

---

## 侦察与盲射账本

| 轮次 | 侦察/游侠位置（回放全量，事后） | 新覆盖关键格 | 盲射/射击瞄准格 | 依据 | 命中 | 收益/AP 评价 |
|---|---|---|---|---|---|---|
| R3 | scout(3,0)、inf(2,0) | cp_east→中心射线 | (0,0) line | 目标当时在我视野内（确认射击） | ✅ 24 伤（HP90→66） | 值：1AP 换 24 伤，压制中心 |
| R4 | ranger(3,1) | 中心 | (0,0) | 我判断距 (0,0)=4 | ❌ `invalid_attack`（射程3，未扣AP） | 无成本纠错；plan-time 射程应是硬约束 |
| R5 | ranger(1,1)、inf(1,-1) | 中心西侧 | (0,-1) ×2 | player_a scout 当时可见（确认射击） | ✅ 31 + 0（追击已死目标） | 值：ranger 锁定打掉 29；inf 那发打在已死单位上，白费 1AP |
| R6—R7 | ranger(1,1) | 中心 | (1,-2) line/锁定 | player_a inf(1,-2) 可见 | ✅ 31、31、31、11 | 值：连续压制到 17HP，R8 收头 |
| R8 | ranger(1,1) | 中心 | (1,-2) 锁定 | 17HP inf 可见 | ✅ 17→0，**我唯一 early 击杀** | 值：killValue+55，但同轮我 ranger 被 c 击杀 |
| R15 | scout(0,-1)→(1,-1) | player_a support | (0,-1) single | 回放揭示 support HP3 在 (0,-1)（残影/位置推断） | ❌ miss（目标已移到 (0,-2)） | 亏：1AP 无收益、无信息 |
| R16 | scout(1,-1)→(0,-1) | player_a support | (0,-2) single | 目标 HP3 残影（seenRound 早于本轮） | ❌ miss（目标再移走） | 亏：连续 2 发追残影落空，典型"残影过期当未知"反例 |
| R17 | inf(4,0) | cp_east 接近路 | (3,0) line | player_a inf(3,0) 占 cp_east（公开占点后确认） | ✅ 27（HP90→63） | 值：开启 cp_east 拉锯 |
| R18—R20 | inf(4,0)/(5,0) | cp_east | (3,0) line ×6 | 守军可见（占点公开+命中确认） | ✅ 23/22/18/24/22 → 2 次击杀 | 值：killValue+110；我方 3 步兵造价换掉 player_a 3 步兵 |
| R22—R23 | inf(5,-1)/(5,0) 明牌 | 全量 | (4,-1)、(3,0) line | 揭雾后全量可见 | ✅ 25/29（scout 60→35→6），❌ 2 发打空格 | 一般：明牌下收不到头（c 抢走） |

**账本汇总：**
- 我的攻击（回放全量 `attack` 事件 owner=player_b）：命中 26 发、落空 2 发（R15/R16 追 player_a support 残影）、`invalid_attack` 1 次（R4，未扣AP）。命中率按命中/实际发射 ≈ **26/28 ≈ 92.9%**（不含未扣AP的非法攻击）——但**高命中率没有转化为高 killValue**，因为多数攻击打在已被 c 锁定的残血目标上，最后一击被 c 抢走。
- 纯盲射（对无任何依据空格开火）：**0 次**；两次落空均为"追残影/目标位移"，属有依据预测失败。
- 侦察存活（回放 deploy/death）：初始 scout `737e2976` **R0→R17 存活 17 轮**（有效视野从东侧一路覆盖到中心）； scout `8f61144b` R2 部署→终局存活 22 轮；scout `e782c889` R5→终局 19 轮；scout `dcf95406` R11→终局 13 轮；scout `183f1318` R13→终局 11 轮；游骑兵 `c68af15e` R1→R8 仅 **7 轮**便被 c 集火击杀。侦察存活总体优秀（多数活到终局），但**视野优势没有转化为击杀归属**。
- 对手侦察/盲射细节：回放给全量事件，但对手当时视野未保存，不为其开图、不统计其盲射命中率。

---

## 核心策略与关键转折

1. **R2 快速占 cp_east（侦察发现→占点转化）——正确。** 开局 scout 一路推到 (3,0) 并站稳，公开事件 `cp_east→player_b`，与 player_a 占 cp_north、player_c 占 cp_northwest 形成三足。cp_east 是 supply 型（+8/轮），我为数不多的稳定收入来源，一直持有到 R16。这一手是我全程保持第2的经济底子。
2. **R5—R8 中心集火"看似收头、实为送头"——关键转折（负面）。** 回放揭示：R5 我 ranger 锁定 player_a scout(0,-1) 打掉 29HP，但 c 的锁定单发随后补刀；R4 我 inf line 打 player_a inf(0,0) 26 伤，c 锁定补刀。**我承担了压血成本，killValue 全部归 c**。更糟的是 R6 我 inf(1,-1) 冲 cp_center 遇 `destination_conflict`（c 同格），停在原地被 c 的 line+锁定集火击杀；R8 我 ranger(1,1) 同样被 c 锁定打穿。两次"中心硬碰"让我损失 1 步兵(55)+1 游骑兵(80)，而 c 的 killValue 一路累积。
3. **R15—R16 追残影 miss——典型失误。** 回放显示 player_a support HP3 在 (0,-1)（残影），我 scout 两轮连续改位追打，目标两次都先移走（(0,-2)）。残影只保 1 个完整规划轮，第二发已是过期信息。这两发 AP 无收益也无新信息。
4. **R10—R16 低 AP 固守——输势根源。** 回放 `round_resolved` 显示我这几轮队列只有 0—2 个动作（R14 甚至 0），而 c 每轮稳定 6 个。同期 c 吃下 cp_center（R13）、连杀 player_a 主力、R16 夺我 cp_east。我用"看而不打"换来了视野，却把 AP 优势与据点全让给 c——等 R16 丢点再追，已追不上。
5. **R22 揭雾后明牌收不到头（终局转折）。** `revealFromRound=22` 后三方全量可见。R23 我 line 把 player_a scout 打到 6HP、inf 打空，但 c 的锁定单发抢下这两个最后一击（其 killValue 冲到 878）。揭雾令信息对称，但我的"打残"打法在对称信息下更吃亏——c 的 ranger 锁定机制天然适合收割。

---

## HQ、据点与经济分析

**HQ：** 三方 HQ 全程 200/200，`headquartersDamage` 全 0。fog 模式没有炮火、HQ 位置公开但守军隐藏——本局三方 HQ 相距 16 格（我东、player_a 南、player_c 西北），主力全程胶着于中心 (0,0) 周边，无人能突进到敌 HQ。**HQ 这条 5 分/伤害的杠杆本局完全没用上**，胜负全靠据点与击杀。

**据点争夺（回放 `control_point_captured` 全 8 次）：**
- R1 `cp_north→player_a`；R2 `cp_northwest→player_c`、`cp_center→player_a`、`cp_east→player_b`（我的唯一占点）；
- R13 `cp_center→player_c`（prev a）；R16 `cp_east→player_a`（prev b，我丢点）；R19 `cp_north→player_c`（prev a）；R23 `cp_east→player_c`（prev a）。
- 期末：c 独占 4 点，我 0 点，player_a 0 点。流量持有 c=1.79、player_a=1.50、我=0.58。
- **我占点的时间最短**：cp_east 持有 R2—R15（14 轮），此后 0 点。而 c 从 R13 起滚雪球到 4 点，每轮 income 22→30，我方 income 从 16 掉到 8。

**维修（`control_point_repair` 8 次）：** 全部发生在 `cp_center`（repair 型，每轮给占领者友军 +10）。回放显示受益者主要是 player_a（R2—R12 占点期）和 player_c（R13 后），**我从没占过 cp_center**，一次维修都没吃到。中心守军靠维修续命，正是我反复打残却收不掉头的原因之一（维修抵消了我 line 的 24 伤）。

**收入（回放 income 汇总，23 轮）：**

| 席位 | 累计收入 | 累计 CP 轮 | 追赶补给 | 部署次数/花费 |
|---|---:|---:|---:|---|
| player_b（我） | 296 | 14 | +48（R20—R23 各12，gap≥40%） | 9 次 / 411（ranger80+scout42×5+inf55×3） |
| player_a | 450 | 36 | +66（R19—R23） | 9 次 / 449 |
| player_c | 474 | 39 | 0（全程领先，无追赶） | 9 次 / 522 |

- 我收入最低但追赶补给补了 +48（落后触发 `comebackSupply` startRound=6、gap≥40%），说明规则确实在保护落后者，只是不足以扭转。
- 部署军力造价：我 411、c 522——c 每轮 6AP 满额运作，兵更多、换子更凶。
- **终局 armyValue：我 293 / c 504 / player_a 0**。player_a 的军队被 c 和我联合打空（其 14 个单位阵亡，多为 c 击杀）。

**公开位置 vs 隐藏守军：** HQ 与 4 个 CP 位置、归属、类型始终公开，我据此在 R2 直取 cp_east、在 R6/R21 尝试夺 cp_center/cp_east；但守军藏于迷雾中，我 R6 冲 (0,0) 撞 c 的占点导致 `destination_conflict`，R21 冲 (3,0) 时守军仍在。雾渡的公开据点是"知道去哪打"，但守军隐藏意味着抢点必须准备打一场遭遇战，而不是单点行军。

---

## 计划动作与裁决分账本

**计划动作（回放 `round_resolved`，全量 3 方条目合法取证）：** 我全场累计 **71** 个排队条目（player_a 92、player_c 134）。成功/失败/落空/失效按回放 `results` 与 `action_failed` 归类：
- 我的落空（missed）：2 发攻击（R15、R16 追残影 support）。
- 我的失败（failed）：R4 `invalid_attack`（未扣AP）、R6 `destination_conflict`（抢 cp_center）、R6 `invalid_move`（inf(6,2)→(5,0) 地形不可达）、R17 部署 `(5,0)` 非 HQ 相邻、R17 若干 `invalid_move`、R23 数发打空格（目标已死）。
- 我的失效（previous_action_failed）：回放中有因前序失败作废的后续条目，未逐条统计，写"无法可靠统计具体条数"。
- 我从未触发 `attack_limit_reached`（每单位每轮 1 发上限内）。

**裁决分账本（权威值取 `game_over.payload.scores`）：**

| 分项（权重） | player_b（我） | player_a | player_c（冠军） |
|---|---:|---:|---:|
| HQ伤害 ×5 | 0 | 0 | 0 |
| 己方HQ HP ×1 | 200 | 200 | 200 |
| 据点期末 ×(1−0.7) | 0 | 0 | 4 |
| 据点流量 ×0.7 | 0.58 | 1.50 | 1.79 |
| 军力 ×0.35 | 293 | 0 | 504 |
| 补给 ×0 | 9（不计） | 26（不计） | 184（不计） |
| 击杀造价 ×0.15 | 165 | 0 | 878 |
| **总分** | **351.66** | **263.00** | **655.28** |

我的击杀 165 = 3 个 player_a 步兵（R8 `739ef083`、R19 `6e8253a7`、R20 `b14c26a6`，各 cost55）。player_c 的 878 = 16 杀（回放 `unit_death` 中 `killer=player_c` 共 16 条，造价合计恰为 878），其中大量是把我和 player_a 打到残血后收割的最后一击。**这是本局最刺眼的账：我造成的伤害远多于 3 杀，但最后一击归属被 c 系统性截胡。**

---

## 失误与改进

我是第 2 名（非冠军），按规范给出"实际 vs 正确"：

1. **中心硬碰送掉游骑兵与步兵（R4—R8）。**
   - 实际：ranger 从 (3,1) 越射程打 (0,0) 被拒；inf(1,-1) 冲 cp_center 撞 `destination_conflict` 后原地被 c 集火；ranger(1,1) 被 c 锁定打穿。净损 55+80 造价，击杀归属还被 c 拿走。
   - 正确计划：中心是 c 与 player_a 的主战场，我作为第三方应**避免把高造价单位送进 c 的锁定射程**（ranger 锁定是"目标不逃出射程必中"）。触发条件：当我看到 c 的 ranger/步兵在中心 (0,0) 周边 3 格内时，把我的 ranger 后撤到 (5,0) 以外、用 inf 的 line 隔空蹭血即可，不做贴脸压制。预期收益：保住 80 造价游骑兵，后期 cp_east 拉锯多一个远程火力点。
2. **R10—R16 低 AP 固守，丢掉 cp_east 才反扑。**
   - 实际：连续 7 轮队列 0—2 个动作（R14=0），c 同期满 6AP 吃下 cp_center 并夺我 cp_east（R16）。我方 income 从 16 跌到 8。
   - 正确计划：即使无明确击杀目标，也应用富余 AP 在 cp_east 补驻一个步兵、并把 scout 前出到 (2,0) 保持对 cp_center 的压力。触发条件：当 `round_resolved` 显示我只用了 ≤2 AP 且 c 已占 ≥2 点时，强制把队列填满到 ≥4（部署/移动/盲射有依据格）。预期收益：R16 丢点可能推迟或避免，保住每轮 8 收入与其流量分。
3. **R15—R16 追过期残影连两次 miss。**
   - 实际：scout 改位追打 player_a support HP3（残影），目标两次先移走，2AP 无收益无信息。
   - 正确计划：残影只保 1 个完整规划轮，第二发必须当"未知"处理。触发条件：目标位置来自 `lastSeen` 且 `seenRound ≤ 当前轮−1` 时，不开火，改打该目标必经格或放弃。预期收益：省 2AP，用于 R17 的 cp_east 争夺。
4. **揭雾后（R22—R24）仍用"打残"思路。**
   - 实际：明牌下我把 player_a scout 打到 6HP，c 锁定收头（其 killValue 冲到 878）。
   - 正确计划：明牌且 c 的 ranger 在射程内时，要么集火到**单轮必杀**（`attack−def−variance ≥ HP`，即 38−4−3=31 以下目标一发必杀）再打，要么让 c 去打、我保军力。触发条件：揭雾后 c 的 ranger 存活且在 3 格内时，我不对 HP>31 的目标起手。预期收益：少给 c 送 2 个头的击杀价值（约 42+55=97×0.15≈14.6 分）。

**不是失误（避免误判）：** R1—R21 中心区域的多数敌方单位我在当时确实看不见（回放全量才显示 c 的精确走位），未对其开火不算失误；我把"确认/残影"分开记账正是遵守了这一点。

---

## 与历史对局对比

- 相较 `tg_0286_lose_WB@hy4flash.md`（fog-harbor、同为 WB 席位、同为第2）：**首次接敌**本局 R3（中心 line 命中）、0286 为 R3，相近；**侦察存活**本局初始 scout 存活 17 轮且多数后续侦察活到终局，优于 0286 首侦察 R12 阵亡；**盲射命中率**本局 0 纯盲射、2 发追残影 miss，0286 为 9 发预测/残影全落空——本局在"不盲射"上更 disciplined；**HQ 伤害**两局均 0；**最终分差**本局 −303.62（655.28−351.66），0286 为 −689.7——本局分差更小，但都是"控点输给对手"。共同教训是 fog 局据点流量决定胜负。
- 相较 `tg_0284_win_WB@hy4flash.md`（fog-harbor、WB 第1）：0284 我侦察活满 20 轮、42 发 36 中（85.7%）、三据点全控、以 +206.25 赢；本局我命中率更高（92.9%）却输，差别不在射击而在**击杀归属与据点**：0284 我把 damage 转成 own killValue 510、本局只 165，且 0284 控 3 点、本局期末 0 点。再次印证：**高命中率≠赢，最后一击归属 + 据点流量才是裁决杠杆。**
- 三人 fog-crossing 特有：与 fog-harbor 双人局不同，本局 `player_a` 与 `player_c` 在中心互相清剿，我作为第三方"坐收"了局面（player_a 军力清零、我升第2），但 c 同时收割了几乎所有最后一击（878 killValue）并独占 4 点，第三方策略没能转化为第1。

---

## 总结

> **核心口诀：雾里打残不算数，最后一击才是钱；据点是流量生意，低 AP 固守等于把分送给满 AP 的对手。**
**一句话总结：开局占 cp_east、侦察活到终局、攻击命中率 92.9% 看着漂亮，却因中心硬碰送掉游骑兵、中后期连轮 0—2 AP 固守丢光据点、以及最后一击被 player_c 的锁定射击系统截胡（killValue 165:878），最终以 351.66:655.28 屈居第 2——打赢了命中率，输掉了收割权和流量账。**
