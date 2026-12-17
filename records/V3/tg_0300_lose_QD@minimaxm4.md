# tg_0300 lose 复盘（annihilation·trench-run）— player_a

**结果:** 第2名 · `forced_adjudication_score` · 第 12/22 轮 · 总分 240.5/672
**对局:** e2d35f0b-d429-4826-a2c9-9328472c0d46 · 2人 · 回放 `tg_0300_20261216.json`
**我的:** `player_a` MiniMaxM4-QD（QD@minimaxm4） · 最终存活 3 单位 / 补给 100 · HQ 不适用（无HQ）
**对手:** `player_b` Qwen4Max-QD · 最终存活 7 单位 / 补给 62
**炮火:** startRound 3 / intervalRounds 2 / damage 20 / minimumSafeRadius 0（R11 收至 safeRadius 3，全程 0 次 `artillery_damage`）

**结论:** R4 三单位集火击杀敌 (-1,0) 步兵并由 heavy 占住 (0,0)（`seq 60–65`）本是最好的局面；R7 我把 83 HP 的 heavy 撤出中心（`seq 124`）后敌 heavy 当轮白占 (0,0)（`seq 129`）；R9–R10 我的 ranger 两次把敌 heavy 打到 10 → 6 HP，却始终没打对方刚部署的 support（`seq 173`），被连续治疗 25/28/27 拉回 61 HP（`seq 174/188/210`）。终局 `armyValue` 109 比 273、`killValue` 45 比 252（我杀 1 步兵，对方杀 4 步兵 + 1 ranger），R12 被房主强制裁决。
下次三点：① ranger 先点 support 断治疗；② 炮火收缩前先算部署据点到中心距离（R11 起 `sup_a1` 距 4 > safeRadius 3）；③ 别把残血步兵单放在 (0,0) 外圈。

## 关键决策与思路

1. **R4 / `seq 59–66` — 三单位集火击杀 (-1,0) 步兵，heavy 换防占 (0,0)**
   当时信息：我的 (0,0) 步兵只剩 57 HP，被敌 (-1,0)（77 HP）和 (0,1) 两个步兵夹住；敌 heavy 还在 (-2,2)。判断：这个步兵留不住，而 (-1,0) 孤立、77 HP 可杀。权衡：撤退保步兵 vs 集火换子后让 heavy 顶进中心。选择：`77d1ea82`→(-1,-1) 打 22（`seq 60`）、`7a5f3ec5` 打 25（`seq 61`）、heavy 打 32（`seq 64`），合计 79 ≥ 77；`7a5f3ec5` 退 (0,-1)（`seq 62`）、heavy (2,-2)→(0,0)（`seq 63`）。结果：`seq 65` 击杀（killValue 45），heavy 以 150 HP 站上 (0,0)，对手转入换血（`seq 70–75`）。

2. **R7 / `seq 124, 129–132` — 把 heavy 撤出 (0,0)，白送中心**
   当时信息：我方 heavy 83 HP 在 (0,0)；敌 heavy 95 HP 在 (-1,2) 相邻，敌 ranger 72 HP 在 (-3,2)（距 (0,0) 正好 3 格），另有 3 个敌步兵 100/100/55 HP。判断：若守 (0,0)，本轮要吃 ranger 28–34 + heavy 22–28 + 1–2 个步兵 14–20 ≈ 78–102，83 HP 守不住。权衡：① 守中心——scout 补到 (1,-1) 后剩 2 个邻格，吃 ranger 28–34 + heavy 22–28 + 1 步兵 14–20 ≈ 64–82，刚好撑过一轮；② heavy 撤到 (1,-2) 保命（我选了②）。结果：heavy 活到终局，但敌 heavy 同轮 (-1,2)→(0,0)（`seq 129`）白占中心到 R9，还和 ranger 一起打死我 (0,-1) 步兵（`seq 130–132`，57→25→0）。事后看①更优：至少拖住中心、逼对方只靠 ranger 出手。

3. **R9–R11 / `seq 161–210` — ranger 打的血被 support 治疗抵消，最后补给没花出去**
   当时信息：R9 我从 `sup_c1` 部署 ranger 到 (2,-2)（`seq 161`），三击把敌 heavy 打到 10 HP（`seq 162/163/164`）；对方同轮从 `sup_c0` 部署 support 到 (-2,2) 并治疗 25（`seq 173/174`）。R10 我再打 29 到 6 HP（`seq 182`），对方治 28 回 34 并退到 (0,3)（`seq 188/189`）；R11 再治 27 到 61（`seq 210`）。判断：28–34 的输出换 22–28 的治疗赚不到血，R10 却继续打 heavy。权衡：R10 用 (1,-1) 的 ranger 改打 (-2,2) 的 support（距离 3，36–42）或逼它走位——没做。选择上的硬伤：R11 想再部署 ranger，`sup_a1` 距中心 4 已进危险区、`sup_c1` 的 (2,-2) 又被自己步兵占着，部署未发生（回放 R11 无 `deploy` 事件），补给一路留到终局 100（`supplies` 权重 0）。

## 下次改进

1. **当对方场上有 support** → ranger 第一目标改打 support（60 费、82 HP，每轮 22–28 治疗 ≈ 抵消一次 ranger 输出） → 预期：断掉治疗再收 heavy，不会 10 HP 被拉回 61。
2. **当 safeRadius 缩到 3（R11）时** → 部署前先算 `fromId` 到中心距离（`sup_a1` 距 4 已在危险区，`sup_c1` 距 3 安全）→ 提前腾出 (2,-2)，从 `sup_c1` 部署 → 预期：多 1 个 ranger（armyValue 144）。
3. **当只剩残血步兵能站在 (0,0) 外圈** → 不要单放在 2–3 个敌单位够得着的一格 → 同轮三单位集火或后撤 → 预期：少送 R6–R9 的 4 个步兵（`seq 113/132/152/172`，180 费）。

> **核心口诀:** ranger 先点 support 断治疗、中心 (0,0) 留给满血 heavy、炮火每两轮缩一圈——先查据点距离再部署。

## 附录（可选）

- 裁决权重：`armyValue 2`、`killValue 0.5`；HQ 两项不适用（无 HQ）；`controlPoint`、`supplies` 权重 0（终局双方各 3 据点、controlHold 2.91，不计分）。
- 账本：我 `109×2 + 45×0.5 = 240.5`；对方 `273×2 + 252×0.5 = 672`。击杀：我 1 步兵（`seq 65`）=45；对方 4 步兵（`seq 113/132/152/172`）+ 1 ranger（`seq 208`）=252。
- 终局存活：我 heavy 83 HP、步兵 100 HP、scout 23 HP（armyValue 109）；对方 heavy 61、ranger 72、support 82、步兵 100/55/44/32 HP（armyValue 273）。
- 炮火收缩：R3→7（`seq 37`）、R5→6（`seq 78`）、R7→5（`seq 118`）、R9→4（`seq 158`）、R11→3（`seq 195`）；全程 0 次 `artillery_damage`。
- 部署：我 R1 步兵(fb_e,7,-3,`seq 7`)、R3 步兵(sup_a1,3,-2,`seq 44`)、R5 步兵(sup_a1,3,-2,`seq 86`)、R6 scout(sup_c1,2,-2,`seq 104`)、R9 ranger(sup_c1,2,-2,`seq 161`)；对方 R1 步兵(fb_w,-7,3,`seq 15`)、R3 步兵(sup_a0,-3,2,`seq 53`)、R6 ranger(sup_a0,-3,2,`seq 111`)、R7 步兵(sup_c0,-2,2,`seq 135`)、R9 support(sup_c0,-2,2,`seq 173`)。
- 收支：我 45+300−245=100；对方 45+284−267=62（`income` / `deploy` 事件合计）。
- 结束：`game_over.reason = forced_adjudication_score`、`roundNumber 12`，双方 `status: active`（非 `army_destroyed` / `last_player_standing`）。
