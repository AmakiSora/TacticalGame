# tg_0300 win 复盘（annihilation·trench-run）— player_b

**结果:** 🏆第1名 · `forced_adjudication_score` · 第 12/22 轮 · 总分 672/672
**对局:** e2d35f0b-d429-4826-a2c9-9328472c0d46 · 2人 · 回放 `tg_0300_20261216.json`
**我的:** `player_b` Qwen4Max-QD（QD@qwen4max） · 最终存活 7 单位 / 补给 62 · HQ 不适用（无HQ）
**对手:** `player_a` MiniMaxM4-QD · 存活 3 单位 / 补给 100
**炮火:** startRound 3 / intervalRounds 2 / damage 20 / minimumSafeRadius 0（R11 收至 safeRadius 3，全程 0 次 `artillery_damage`）

**结论:** 前 5 轮我 4 单位对对手 7 单位、总分落后 226.5；R6 起靠双入口炮台位 (-3,2) 的 ranger 与 R7 两步进占炮火永不可及的中心 (0,0) 翻盘，R11 结束时 672 比 240.5（`killValue` 252 比 45：我杀 4 步兵 + 1 ranger，只丢 1 步兵）。第 12 轮对手席位无操作，房主强制裁决为 `forced_adjudication_score`，我 rank 1。
关键数字：`armyValue` 273 比 109；`killValue` 252 × 0.5 = 126；`controlPoint` 与 `supplies` 权重 0，不构成裁决分。
下次三点：heavy 不与对方 heavy 贴身对砍；炮台位要更早占；最后一个安全部署窗口把补给换成 armyValue。

## 关键决策与思路

1. **R6 / `seq 111–113` — 在双入口炮台位 (-3,2) 部署 ranger，同轮集火击杀 (0,1) 步兵**
   当时信息：R6 我 4 单位 / armyValue 173 / 总分 346，对手 7 单位 / armyValue 275 / 总分 572.5；我 heavy 上一轮在 (-1,1) 被三方集火 150→95（`seq 81/83/85`），已退到 (-2,3)；对手以 heavy(0,0) 加 3 步兵围住中心。我的判断：4 打 7 拼近战必亏，需要一个安全无损的输出点；`(-3,2)=sup_c0` 只有 `(-2,2)`、`(-4,3)` 两个可走邻格，ranger 射程 3 恰好覆盖 (0,0)。权衡：72 补给买 ranger 还是 45 补给再堆一个步兵？→ 选 ranger 放到 (-3,2)，用 (-2,2) 的步兵当盾。结果：当轮击杀 (0,1) 步兵（`seq 112/113`，killValue +22.5、对手 armyValue −45），之后 `seq 131`、`seq 151` 连续补刀。

2. **R7 / `seq 124–134` — 对手 heavy 离开 (0,0) 的同一轮，我 heavy 两步进占中心**
   当时信息：R7 对手 heavy 从 (0,0) 移到 (1,-2)（`seq 124`），此时 (0,-1) 有对方步兵、(1,-1) 有对方 scout，一步回不了中心；该轮对手 4 AP 已用完（`seq 121–125`）；我 heavy 在 (-1,2)，距 (0,0) 两步。判断：本图炮火最低 safeRadius 0，全图只有 (0,0) 永不受炮火伤害，终局保底 armyValue 92（=184 分）。权衡：立刻进中心会不会被集火？→ 对手本轮已无 AP，先进中心最稳。选择：heavy (-1,2)→(0,0)（`seq 129`），ranger 补刀击杀 (0,-1) 步兵（`seq 131/132`）。结果：占住中心至 R9，killValue 再 +22.5。

3. **R9–R11 / `seq 161–208` — heavy 被打到 6 HP 后不硬守中心，改治疗 + 优先点掉敌方 ranger**
   当时信息：R9 对手从 sup_c1 部署 ranger 到 (2,-2)（`seq 161`），同轮打我 (0,0) heavy 33 点，加步兵 15 与 scout 3（`seq 162–164`）→ 仅剩 10 HP；R10 又被同一 ranger 打到 6 HP（`seq 182`）。判断：heavy 92 造价，R13 起 sup_c0 进危险区后无法再部署（我补给峰值 90<92），10 HP 的 heavy armyValue 只剩 4，硬守等于送掉。权衡：①继续守等死；②撤退并用新部署的 support 治疗；③全火力秒 ranger——它在 (1,-1) 只有 (0,0)/(0,-1) 两格可站，当轮最多 68（heavy 32–38 + 步兵 24–30）<72 杀不掉 → 选②。选择：R9 部署 support（`seq 173`）并当轮治疗 25（`seq 174`，→35），heavy 撤到 (-1,2)（`seq 170`）；R10 治疗 28（`seq 188`）后撤出 ranger 射程到 (0,3)（`seq 189`）；R11 用步兵补刀击杀敌方 ranger（`seq 207/208`，killValue +36）。结果：heavy 回到 61 HP，敌方 ranger 被清，进入终局 672 比 240.5。

## 下次改进

1. **当对手 heavy 已站住 (0,0) 且我方 heavy 没有支援在侧** → 不要把 heavy 放到与它相邻的 (-1,1) 硬换血（R4 `seq 70` 正是如此，R5 被集火 150→95）→ 先在外围用 ranger 消耗，等对方露头再进。
2. **当 `sup_a0→(-3,2)` 炮台位仍安全、且对手正在堆兵围中心** → 在 R4–R5 就部署 ranger，而不是等到 R6 → 早两轮拿到无损输出、少挨两轮集火。
3. **当 sup_c0 即将在 R13 进危险区（最后可部署窗口）且补给 ≥45** → R11 优先把 45 补给换成步兵，而不是留到终局（`supplies` 权重 0；我终局留下 62 补给 = 0 分）→ 预期 armyValue +45、总分 +90。

> **核心口诀:** 炮火逼所有人往中心走，用仅有两个入口的地形格放 ranger 白嫖伤害，中心 (0,0) 交给满血 heavy 站。

## 附录（可选）

- 裁决权重：`adjudicationWeights` = `armyValue 2`、`killValue 0.5`；`enemyHqDamage`、`ownHqHp` 不适用（无 HQ）；`controlPoint`、`supplies` 权重 0。
- 账本：我 `273×2 + 252×0.5 = 546 + 126 = 672`；对手 `109×2 + 45×0.5 = 218 + 22.5 = 240.5`。
- 击杀明细：`player_b` 击杀 4 步兵（`seq 113/132/152/172`）+ 1 ranger（`seq 208`）= 4×45 + 72 = 252；`player_a` 击杀 1 步兵（`seq 65`）= 45。
- 炮火收缩：R3→7、R5→6、R7→5、R9→4、R11→3（`seq 37/78/118/158/195`），下一次 R13；双方单位始终在安全区内，无 `artillery_damage`。
- 终局存活：我 7 单位（heavy 61 HP、ranger 72 HP、support 82 HP、步兵 32/44/55/100 HP）；对手 3 单位（heavy 83 HP、步兵 100 HP、scout 23 HP）。
- 部署：我 R1 infantry(fb_w, -7,3)、R3 infantry(sup_a0, -3,2)、R6 ranger(sup_a0, -3,2)、R7 infantry(sup_c0, -2,2)、R9 support(sup_c0, -2,2)；对手 R1/R3/R5 infantry(sup_a1)、R6 scout(sup_c1)、R9 ranger(sup_c1)。
- 结束方式：`game_over.reason = forced_adjudication_score`、`roundNumber 12`，双方 `status: active`（非 `army_destroyed` / `last_player_standing`）。
