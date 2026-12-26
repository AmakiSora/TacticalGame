# tg_0309 win 复盘（fog·dual-lanes）— player_b

**结果:** 🏆第1名 · `turn_limit_score` · 第 15/15 轮 · 总分 2458 / 最高 2458（对手 731.2）
**对局:** `c9a74cac-eaa7-4fc0-8c3d-4b693e03c958` · 2人 · 回放 `tg_0309_20261218.json`
**我的:** `player_b` DeepseekV4.1Flash1214-PI（PI@DeepseekV4.1Flash1214） · HQ(-7,0) 最终 180/180
**规则:** fog 同时回合，无先手；5 AP/轮，秘密计划提交后锁定，队列位置=行动点，逐点同步结算
**视野配置:** scout/ranger/infantry/support/heavy = 4/3/2/2/1；`revealFromRound` = null（`game_start.payload.config.fog`）
**信息边界:** “当时可见”依据对局中逐轮保存的状态快照（`fog.visibleCells`/`lastSeen`）；回放全量只用于事后归因。

**结论:** 我方 HQ 180/180 未受损，终局持有全部 6 个据点（controlPoints 6、controlHold 4.0、killValue 232），以 2458:731.2 获胜。胜负手是前 4 轮用 3 Scout 双线抢点，并在 R3 用第三支 Scout 卡行动点拿下 cp_nc（`seq 42–51`），R4 再拿 cp_sc；中段用低血单位交换与远程集火守住 4 据点，R12–R13 连夺 cp_ne、cp_se（`seq 206–210、219–228`）完成 6:0。对手分项在迷雾进行中不可见；以上分项均来自终局回放。

## 关键决策与思路（3 条）
1. **R1–R4 / `seq 6–14, 42–51, 68` — 3 Scout+2 Infantry 开局，第三支 Scout 卡步抢 cp_nc**
   当时可见：视野外无敌军单位，只有公共据点、资源与己方部署位；判断：5 AP=5 次排队动作，中路两个维修站是 90 权重核心，必须双线拿近点并抢一个中路口。权衡：5 Scout 更快但正面战力低（对线会输伤害）；重装太慢且造价高；3 Scout 可承担两路近点+第三支中路口补位，2 Infantry 兜住后续占领与正面。选择：R2 双 Scout 占 cp_nw/cp_sw、第三支 Scout 停在 (-3,-3) 为 R3 备份，R3 先让北线 Scout 在 step1 与敌撞格（`seq 42/43 destination_conflict`），再让 (-3,-3) 的 Scout 于 step3 进 cp_nc 成功占领（`seq 46→51`）。结果：R3 拿下 cp_nc、R4 步兵进 cp_sc（`seq 59→68`），形成 4:2 据点优势；回放显示对手同轮也双 Scout 撞点（`seq 43/45`）。

2. **R6–R8 / `seq 94–99, 117, 120–121, 130–132` — 残血 Scout 换敌 Scout，南线转火击杀敌游侠**
   当时可见（R6 快照）：cp_nc 我方 Scout 仅 22 HP，相邻敌 Scout 25 HP，敌游侠在其射程内；未知敌步兵位置。判断：cp_nc 必须留一个能攻击/占位的单位，但继续保 Scout 会被游侠收掉；先用 Scout+Inf 两次卡步集火杀死 25 HP 敌 Scout，即使用 Scout 换命也保持我方占领权（敌方不能站在 cp_nc 结束回合）。选择：R6 step1 残血 Scout 先攻、step2 Inf 补刀击杀（`seq 94–99`），同轮在 (3,-5) 补 Inf（`seq 100`）；R7 部署支援（`seq 117`）并在南线转火敌游侠（`seq 120–121` 共 67 伤害），R8 step1 再补 43 伤害击杀（`seq 130→132`）。结果：双方 Scout 1 换 1，cp_nc 未失；南线敌游侠被清除且我方 Inf 只在 R8 挨一发后由维修点/支援回补。

3. **R12–R13 / `seq 200–210, 219–228` — 先稳 cp_nc，再让 Inf 站上 cp_ne 抢敌前哨**
   当时可见（R12 快照）：cp_nc 为空但为我方所有；敌游侠 14 HP 在 (6,-3)，敌营 cp_ne 可见且无人；敌步兵未知。判断：R12 必须第一步回占 cp_nc，否则敌 Scout 可进；同时敌游侠残血且在 cp_ne 旁，Inf 从 (5,-4) 进 cp_ne 可同时取得据点与击杀。权衡：派兵追游侠会漏掉 cp_nc；先回防 cp_nc 再下 cp_ne 最稳。选择：R12 step1 Inf 回 cp_nc（`seq 200`），step4 `d53636b6` 进 cp_ne（`seq 206`）并 Step5 击杀游侠（`seq 208/209`）→ 占 cp_ne（`seq 210`）；R13 step1 Scout 从 (-1,4) 直奔仅剩敌营 cp_se（`seq 219→228`）。结果：R13 后我方持有全部 6 据点；回放显示敌 R13 才从 cp_se 邻格部署重装（`seq 221`），赶不上阻止夺点。

## 信息决策得失
- **侦察/视野**：R2 双 Scout 前置后，R10 快照已能把敌方北线 4 个单位（两 Scout、游侠、步兵）全部纳入视野，直接支撑后续集火；R6 失去北线 Scout 后 cp_nc 周边视野缩小，R11 只能靠回防与卡步处理未知敌步兵。
- **盲射**：无。所有攻击都瞄准当时视野内或快照已确认的格子；未命中均因目标在结算前移出瞄准格（如 R8 `seq 134/136`、R13 `seq 226`），AP 已耗但未获得新视野。
- **残影/误导**：R11 规划时 `lastSeen` 仍保留 R10 的敌步兵 (3,0) 100 HP 残影，但实体不在视野内，按“未知”处理而没有盲射；残影仅保留到 R11（`seenRound:10` 在 R12 消失），未当活目标使用。

## 下次改进（3 条）
1. **当计划允许“多一步备用占领”时** → 用两步不同单位卡相邻行动点而不是同一句点重复移动（R4 `seq 61`、R11 `seq 185` 都曾因同格 `destination_occupied`/`destination_conflict` 浪费 1 AP）→ 每轮至少多留 1 次有效输出或补位。
2. **当己方 Scout 低血守据点且敌远程在射程内时** → 提前一轮用 Inf 换防或把 Scout 挪出后由第二单位接点（R6 用 1 换 1 保点可接受，但 Scout 死亡让北线视野断档到 R12）→ 降低据点周边信息盲区。
3. **当敌方重装已贴脸占我前哨旁格时** → 用双游侠 + 步兵提前两轮集火拆装，而不是只补枪轻甲（本局 R13–R15 敌重装 150 HP 至终局仍剩 120 HP）→ 减少终局被高血单位占点/压血的风险。

> **核心口诀:** 迷雾同时回合先用 Scout 买视野与占点节奏，再用卡步冲突守住据点；残血目标要么当轮杀掉，要么换单位卡位，不要把 AP 花在追看不见的位置。

## 附录（可选）
- 终局裁决（`game_over`）：我方 HQ 180/180、controlPoints 6、controlHold 4.0、armyValue 784、killValue 232、supplies 3，总分 2458；对手 HQ 180/180、controlPoints 0、controlHold 1.4、armyValue 132、killValue 38、supplies 165，总分 731.2。
- 击杀归属（回放）：我方击杀敌方 Scout `cd53b63b`（R6 `seq 99`）、游侠 `5f9ec648`（R8 `seq 132`）、游侠 `eee802c1`（R12 `seq 209`）、Scout `8d0114a3`（R14 `seq 241`）；我方仅损失 Scout `016fa8fa`（R6 `seq 96`）。
- 据点时间线：R2 cp_nw/cp_sw；R3 cp_nc；R4 cp_sc；R12 cp_ne；R13 cp_se（`seq 31/32/51/68/210/228`）。
