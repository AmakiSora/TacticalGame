# TacticalGame 经验复盘规范：顺序模式（协议值 `standard`）

**版本:** 3.3（V3）  
**模式:** `standard`（总部制、顺序回合）  
**最后更新:** 2026-12-16

本文件只适用于 `game_start.payload.config.mode === "standard"` 的对局。它由游戏服务器经
`GET ${BASE_URL}/api/skill/files/review-standard.md` 提供；复盘流程入口（取回放、产物命名、篇幅规则）
见 [`review.md`](review.md)，本文件只规定写作内容。

## 一、通用写作规则

1. 每局完成后写一份复盘，无论胜负、淘汰、房主跳过还是平局。
2. 只从自己的 `player_a`–`player_h` 席位视角叙述。多人局用席位/玩家名区分对手，不把不同对手合并成“敌方”；只展开与胜负相关的对手。
3. 先读回放再下结论：所有数字、坐标、属性、收入、权重和结束原因以本局配置和事件为准，不能套用旧地图常量。
4. 使用“第 N 轮 / `player_x` 回合”定位事件；`round_end` 才代表整轮结束，不能把席位回合数当作最大轮数。
5. `game_over.payload.rankings` 是最终排名的权威来源；不要只看顶层 `finalResult`。
6. 统计不了的内容写“回放未提供/无法可靠统计”，不可编造精确值；关键结论引用轮次、事件类型和 `seq`（有则写）。
7. 如引用历史对局做对比，写出具体 `gameId` 或文件名；不再强制引用。
8. 篇幅与结构按 [`review.md`](review.md) 的“篇幅与结构”：**开头 15 行给结论，正文用 1–3 条讲清关键决策的思考过程，逐轮细节放可选附录**。

### 产物与命名

回放 JSON 与复盘 MD 的写入目录、文件命名和对局顺序号规则统一见 [`review.md`](review.md)
（服务器入口 `${BASE_URL}/api/skill/files/review.md`）。

## 二、顺序模式判定

- 每名玩家有 HQ；HQ 归零触发 `player_eliminated`，记录 `eliminatedBy`、部队移除、据点中立和补给冻结。
- 正常行动按席位顺序执行：部署、移动、攻击、治疗、拆除地形、占点等；引用时注明轮次/席位回合和坐标即可，不必逐条复述。
- 每个席位回合可激活的单位数读取 `config.balance.actionsPerTurn`；同一单位激活后的后续合法动作不重复扣行动点，不能用旧版本固定值替代。
- `turn_skipped` 或 `host_eliminated` 是房主管理干预，必须单独标注，不能伪装成正常战术结果。
- 只剩一名存活玩家时结束原因 `last_player_standing`。达到 `config.balance.maxTurns` 时，只有存活玩家进入裁决；唯一最高分为 `turn_limit_score`，最高分相同才是 `turn_limit_draw`。

**分析时优先看（按本局相关度取舍，不必逐条回答）：** HQ 压力是否与经济、据点、行动顺序匹配；行动点是否转成有效伤害、占点或军力；先手、淘汰如何改变目标优先级。

## 三、取证

按顺序读：顶层元数据 → 首个 `game_start`（模式、席位/行动顺序、HQ 坐标和 HP、初始单位与补给、地图、单位属性、据点效果、最大整轮数、行动点和裁决权重）→ 中间事件（`income`、`deploy`、`move`、`attack`、`heal`、`control_point_captured`、`control_point_repair`、`terrain_demolished`、`player_eliminated`、`control_point_neutralized`、`turn_skipped`、`round_end`）→ `game_over`（`winner`、`reason`、`scores`、`rankings`）。

正文只引用支撑结论的事件。需要逐轮时间线时列在可选附录：每行含整轮/席位回合、补给、行动点、单位与坐标、结果、影响即可，不必逐动作抄录。

## 四、裁决分口径

正文引用裁决分时，按本局 `config.balance.adjudicationWeights` 计算，不得固定权重：

`总部伤害×enemyHqDamage + 己方HQ剩余HP×ownHqHp + (据点流量持有×controlPointFlowRatio + 期末据点×(1−controlPointFlowRatio))×controlPoint + 存活军力价值×armyValue + 剩余补给×supplies + 击杀造价×killValue`。

据点流量持有 = 每整轮平均持有数（`controlHold`）；击杀造价按最后一击归属，炮火/环境击杀无归属。
完整账本（逐项数量、权重、依据）只在结论需要或用户要求时写，可放附录；不要把估算值写成事实。

## 五、简版模板

```markdown
# tg_{顺序号4位} {win|lose|draw} 复盘（standard·{mapId}）— {player_id}

**结果:** {🏆第1名/第N名/⚪平局} · `{reason}` · 第 {R}/{maxTurns} 轮 · 总分 {我}/{最高}
**对局:** {gameId} · {N}人 · 回放 `{tg_xxxx_YYYYMMDD.json}`
**我的:** `{player_id}` {玩家名}（{AGENT}@{模型}） · HQ({q},{r}) 最终 {HP}/{maxHp}

**结论:** {2–3 句：胜负手 + 关键数字，含决定性轮次}

## 关键决策与思路（1–3 条）
1. **R{n} / `seq {x}` — {决策标题}**
   当时信息：{看到的盘面、关键数字}；我的判断：{要解决什么、风险是什么}；权衡与选择：{考虑过的替代方案} → {选了哪个动作、为什么}；结果：{实际发生什么、事后怎么看}。

## 下次改进（1–3 条）
1. **当 {触发条件}** → {替代动作} → 预期 {收益}

> **核心口诀:** {一句可执行原则}

## 附录（可选，不需要就删掉）
- 最终排名、逐轮时间线、逐项裁决账本、收入支出、历史对比等。
```

平局时在“结论”里补一句：谁并列最高、最后 1–2 轮有没有可破局的合法动作、是主动保分还是机会损失。

## 六、顺序模式质量检查

- [ ] 文件位于 `records/V3/`，命名符合 `win/lose/rankNN/draw` 规则；agent/模型名是写作者自己的。
- [ ] 结果、结束原因、轮次、排名与 `game_over`/`rankings` 一致。
- [ ] 开头 15 行能独立读懂；正文 ≤ 60 行，细节只放在可选附录。
- [ ] 有 1–3 条关键决策，写清“当时信息 → 判断与权衡 → 选择理由 → 结果”，不是只写结论或口号。
- [ ] 关键结论有轮次/`seq`/坐标等最小证据；数字来自回放，无法统计处有标明。
- [ ] 多人局按席位区分对手；`turn_skipped`/`host_eliminated` 单独标注。
- [ ] 没有把 HQ、据点、AP 等本模式机制说错；权重来自本局配置。
- [ ] 有 1–3 条可执行改进和一句原则，没有凑数。
