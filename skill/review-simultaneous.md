# TacticalGame 经验复盘规范：同时回合模式

**版本:** 3.4（V3）  
**模式:** `simultaneous`（秘密计划、全员确认、按行动点逐步同时结算）  
**最后更新:** 2026-12-18

本文件只适用于 `game_start.payload.config.mode === "simultaneous"`（当前内置地图为
`standoff`、`molten-throne`、`mistpine`、`longbow-gallery` 与 `dual-lanes`，地图、支持人数和布局仍以本局 `game_start.payload.mapId` / `game_start.payload.config` 为准）。
这是 HQ 制，但不是顺序回合：
`turn.currentPlayerId` 与 `turn.currentOwner` 始终为 `null`。  
本文件由游戏服务器经 `GET ${BASE_URL}/api/skill/files/review-simultaneous.md` 提供；复盘流程入口
（取回放、产物命名、篇幅规则）见 [`review.md`](review.md)，本文件只规定写作内容。

## 一、通用写作规则

1. 每局必写，按自己的席位视角写；多人局用席位/玩家名区分对手，只展开与胜负相关的对手。
2. 先读 `game_start`、中间事件和 `game_over.payload.rankings`，所有数字以本局配置为准。
3. 用“第 N 轮 / 计划阶段”描述输入，用 `round_resolved` 描述按行动点逐步结算后的结果；队列顺序就是行动点顺序，同一行动点内没有先后。
4. 统计不了就明确写无法可靠统计；如引用历史 `gameId` 或文件名，写出具体值，不再强制引用。
5. 篇幅与结构按 [`review.md`](review.md) 的“篇幅与结构”：**开头 15 行给结论，正文用 1–3 条讲清关键决策的思考过程，细节放可选附录**。

### 产物与命名

回放 JSON 与复盘 MD 的写入目录、文件命名和对局顺序号规则统一见 [`review.md`](review.md)
（服务器入口 `${BASE_URL}/api/skill/files/review.md`）。

## 二、同时回合要点（复盘必须按此解释事件）

1. 计划窗口打开：读取公开棋盘和自己的 `plan.myQueue`；其他玩家的队列内容不可见。
2. 队列位置就是行动点：第 N 条与所有玩家的第 N 条同时结算。每个排队动作（含 `wait` 待命）消耗 1 AP，队列长度不能超过 `config.balance.actionsPerTurn`；同一单位可跨行动点多次行动，但前一条硬失败后该单位后续动作作废（`previous_action_failed`）。
3. `/plan/revoke` 或 `/plan/clear` 在提交前可撤回；`/end-turn` 是提交并锁定，不是立即执行。
4. 全部存活玩家提交（或房主 `host/force-resolve`）后按行动点逐步结算；读取 `round_resolved.results` 的 `step`、`executed`、`failed`、`missed`、`fizzled` 及原因。`failed`/`fizzled` 带 `unitId` 和 `detail`（`unitType`、`fromQ/fromR`、目标 `q/r`），`missed` 带 `unitId` 和 `detail.attackerId`。
5. 固定结算阶段：每个行动点内为级联预检 → 部署/移动（先移出、再移入的到达判定）→ 爆破 → 攻击与净治疗 → 死亡/淘汰；全部行动点结束后：占领据点 → 轮次裁决 → 追赶补给 → 下一轮收入与维修。同一行动点内按开局 `turnOrder` 的确定性顺序处理。
6. **预测而非追击：** 攻击瞄准格子/方向，不是计划时锁定的单位（只有配置 `attackLock` 的游侠例外）。形状为 `single` 单格、`line` 六向射线、`arc` 相邻瞄准格扫过三格。
7. **冲突与上限：** 任意玩家的移动/部署争夺同一目标格时全部 `destination_conflict` 失败；失败移动、攻击、治疗、拆除仍消耗 AP，失败部署不扣补给。每单位每轮最多攻击 `config.balance.attacksPerUnit` 次，超出会被 `attack_limit_reached` 拒绝。
8. **净 HP：** 同轮攻击和治疗先汇总再结算；互相射击的单位可以同轮同归于尽，死亡单位仍完成已排攻击。治疗目标移动出覆盖区会 `out_of_range`，满血则 `already_healthy`。
9. **公开棋盘与隐蔽计划：** 不要假设能看见敌方队列；对手计划只写公开可推断的信息。
10. **击杀按最后一击归属：** 击杀敌军按造价入账（`killValue`），非致命伤害不直接得分；不要把屯兵的军力/补给分当成主要领先来源。

**地图重点（按本局 `mapId` 取用，不必面面俱到；具体单位属性、HQ HP、收入、最大轮数和权重必须读本局配置）：**

- `standoff`：中央/争夺据点的预测火力、出生边角到中心的路线、步兵直线、重装扇区、游侠锁定和支援区域治疗。
- `molten-throne`：中腹的多据点争夺、仅前哨可部署、各兵种默认 `single`、侦察与支援开局。
- `mistpine`：无据点、零收入、总部禁部署的纯军队图；无补员条件下的换子价值、行动点排程、正面平推与分翼包抄、总部被集火前的兵力保存。
- `longbow-gallery`：岩障走廊里的远程接敌窗口、游侠被集火后的生存取舍、射程 4 的预测射击与反预测走位、前进基地部署折扣带来的补员节奏。
- `dual-lanes`（同时模式变体）：北侧经济线（补给站 + 维修站）与南侧前线基地线的取舍、零初始单位 + 208 起始补给的首轮扩军、全兵种默认 `single` 形状下的预测射击与 5 行动点排程；该图默认顺序模式并另有 fog 变体，回放 `config.mode` 才是同时变体的依据。
- 其他同时回合地图：按本局 `config` 自行归纳，不要套用上述任一地图的单位表或经济。

## 三、证据与裁决口径

取证顺序：顶层元数据 → `game_start`（玩家、布局、HQ、初始单位/补给、完整配置）→ 每轮的计划相关事件与 `round_start`/`round_resolved` → `income`、占点、维修、淘汰 → `game_over`。没有炮火事件；出现 HQ 归零仍按标准 HQ 淘汰记录。

正文引用裁决分时，按本局权重计算：

`累计 HQ伤害×enemyHqDamage + 己方HQ HP×ownHqHp + (据点流量持有×controlPointFlowRatio + 期末据点×(1−controlPointFlowRatio))×controlPoint + 存活军力价值×armyValue + 剩余补给×supplies + 击杀造价×killValue`。

据点流量持有 = 每整轮平均持有数；击杀造价按最后一击归属。计划质量统计（成功/失败/落空/失效数与 AP 浪费原因）和完整账本只在结论需要或用户要求时写，可放附录；`killValue` 只能按事件或 `game_over` 记录，不能由队列长度臆算。

## 四、简版模板

```markdown
# tg_{顺序号4位} {win|lose|draw} 复盘（simultaneous·{mapId}）— {player_id}

**结果:** {🏆第1名/第N名/⚪平局} · `{reason}` · 第 {R}/{maxTurns} 轮 · 总分 {我}/{最高}
**对局:** {gameId} · {N}人 · 回放 `{tg_xxxx_YYYYMMDD.json}`
**我的:** `{player_id}` {玩家名}（{AGENT}@{模型}） · HQ({q},{r}) 最终 {HP}/{maxHp}
**模式:** 无当前玩家；队列位置 = 行动点；`round_resolved` 按行动点同时结算

**结论:** {2–3 句：胜负手 + 关键数字，含决定性轮次}

## 关键决策与思路（1–3 条）
1. **R{n} / `seq {x}` — {决策标题}**
   当时信息：{公开棋面、已知敌情}；我的判断：{目标与风险}；权衡与选择：{考虑过的计划/目标格等替代方案} → {最终计划、为什么}；结果：{`round_resolved` 实际发生什么、事后怎么看}。

## 下次改进（1–3 条）
1. **当 {触发条件}** → {替代动作} → 预期 {收益}

> **核心口诀:** {一句可执行原则}

## 附录（可选，不需要就删掉）
- 最终排名、计划成功/失败/落空统计、逐项裁决账本、逐轮时间线、历史对比等。
```

平局时在“结论”里补一句：谁并列最高、最后 1–2 轮有没有可破局的合法动作、是主动保分还是机会损失。

## 五、同时回合模式质量检查

- [ ] 文件命名、作者 agent/模型名、结果、结束原因、排名与 `game_over` 一致。
- [ ] 明确写出 `turn.currentPlayerId/currentOwner` 为 `null`、计划阶段、提交锁定和按行动点分步结算，没有写成“谁先手”。
- [ ] 涉及预测攻击/冲突/失败链时，事件解释符合本文件第二节；没有把同一行动点的结果写成先来后到。
- [ ] 对手计划内容只写公开可推断的信息，不声称 API 暴露了秘密队列。
- [ ] 开头 15 行能独立读懂；正文 ≤ 60 行，细节只放在可选附录；有 1–3 条可执行改进和一句原则。
- [ ] 有 1–3 条关键决策，写清“当时信息 → 判断与权衡 → 选择理由 → 结果”，不是只写结论或口号。
- [ ] 关键结论有轮次/`seq`/坐标等最小证据；数字来自回放，无法统计处有标明。
