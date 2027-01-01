# penumbra — 半影算法

> 实现记录：模型 KimiK3.2Flash-DeepseekHarness；耗时 4 小时 12 分钟 42 秒。

> 单算法档案，遵循 `ALGORITHMS_NOTES.md` 的「阅读须知：当前口径」：性能与胜率结论必须带引擎版本 / 地图池 / harness / 局数 / 种子 / 日期。本文专注设计与算法口径；完整实测数据见配套测试报告 [penumbra-report.md](../reports/penumbra-report.md)（训练 / 验证 / 测试种子分离，未运行的项目一律标「未运行」）。

## 1. 命名含义与身份

**为什么叫「半影（Penumbra）」？**

天文学里，光源被遮挡物完全挡住的本影区叫 *umbra*（全影），而被部分遮挡、明暗交界的过渡区叫 *penumbra*（半影）。迷雾+同时模式的决策处境正是典型的半影：玩家**既非全知**（视野外没有敌军真值、没有对手计划队列），**也非全盲**（有己方单位视野、公开总部/据点/补给、公开事件披露、一轮残影，以及公开规则可演绎出的确定信息）。全影思维会把 `lastSeen` 残影当成敌军还站在原地的「事实」，全盲思维则干脆忽略残影乱走乱放。半影算法的核心哲学是：**把已知的规则事实钉死为硬约束，把不确定的隐藏世界表示为可采样的概率半影分布，在多组可能的平行现实中同步推演整轮计划，并控制风险与最坏情景。** 半影，即介于「确定事实」与「完全未知」之间的概率灰度地带。

| 项 | 内容 |
|---|---|
| 注册键 / 算法名 | `penumbra`（`ALGORITHMS['penumbra']`） |
| 版本 / 参与者 id | **v1**（`algo_penumbra@v1`，大厅 bot type `algo_penumbra`） |
| 显示名称 | 半影算法（Penumbra） |
| 支持模式 | 仅 `fog`（`ALGORITHM_META.modes = ['fog']`）；`decide` 遇到非 fog 直接返回 `null` |
| 支持人数 | `[2, 3, 6]`（覆盖全部 6 张 fog 地图 8 种布局：`fog-harbor` 2p、`fog-paths` 2p、`fog-crossing` 3p、`dual-lanes` fog 2p、`trench-run` fog 2p、`standoff` fog 2/3/6p） |
| 接口 | 策略接口 `decide(game, utils, ctx)`；每次返回一个外部动作 `{ type, payload }` 入队，返回 `null` 表示提交计划；不调用网络 API、不 `endTurn` |
| 依赖 | 纯 ESM JavaScript，无第三方包、无神经网络、无 GPU、无训练模型；不使用 `Math.random` / `Date.now` / 环境变量 / 文件或网络 I/O |
| 主要文件 | `algorithms/builtin/penumbra.mjs`（入口/守卫/缓存/兜底）、`algorithms/lib/penumbra/{board,sim,belief,opponent,planner}.mjs` |

## 2. 信息公平声明（底线约束）

算法唯一输入是 `decide` 收到的玩家投影视图 `game`（线上 REST runner 由服务端下发、`local-worker.ts` 与评估链路用 `sanitizeGameForResponse(game, { kind: 'player', player: owner })` 生成）与 `ctx.owner`（以及可选的 `ctx.diagnostics` 输出统计对象）。

- **只读字段**：己方与视野内单位 `units`（其中 `alive !== false`）、`fog.visibleCells` / `fog.revealed` / `fog.lastSeen`、公开 `cells` / `map` / `config`（含公开 `spawnSlots` 初始兵种与坐标、兵种参数、视野半径、`adjudicationWeights`、据点类型收入与部署折扣）、`headquarters`、`controlPoints`、`resources`（各方补给公开）、`players[pid].status / spawnSlotId`、本人 `plan.myQueue`、公开的 `plan.committed`，以及服务端下发给本人的 `view.events` 中明确披露的 payload（如 `income`、`comeback_supply`、`control_point_captured`、`unit_death`、`attack` 总部披露、`action_failed` 本人失败详情、`round_resolved` 本人结果与 `roundNumber`）。
- **绝不读取**：`rngState`、token / `spectatorTokenHash` / `idempotency`、对手秘密队列（源码不触碰 `plan.queues`）、隐藏全量单位或 `unitsForViewer` / `fogProjectionFor` / `getGameIndex` / `sanitizeGameForResponse` 等服务端内部函数、观战视角、事件 `.seq` 差值或 `fogSeqs` / `stateVersion` / `lastEventSeq`、事件 `timestamp` 时间差、`Math.random`。
- **不依赖旁路同步**：事件轮次归属按显式 `roundNumber` / `round_start` 维护；残影只作为扩散先验中心，从不假设残影就是当前活单位坐标（当前可见且为空的格子概率质量严格为 0）。不依赖 `game_start` 事件一定存在（兼容 `local-worker.ts` 不发 `game_start` 的路径）。
- **运行时保障**：`decide` 深冻结输入也可正常运行（不修改输入视图）；任何未预期异常被最外层 `catch` 捕获并退化为经镜像校验的合法兜底动作，绝不抛给 runner 引发回合重试或残缺提交。

## 3. 总体架构

一次 `decide` 的数据流管线如下（模块名对应 `algorithms/lib/penumbra/` 下同名 `.mjs`）：

```
入口守卫（penumbra.mjs）
  ├─ owner / mode==='fog' / phase==='active' / status==='active' / 未 committed / myQueue.length < AP
  ├─ 计划缓存查询（键：game.id + owner + epoch；校验轮号、盘面指纹 stateSig 与 myQueue 前缀 fullKeys）
  │    └─ 命中且索引存在 → 直接返回 externalActions[myQueue.length - baseLen]（克隆），O(1) < 0.1ms
  └─ 未命中 → 整轮新求解
       1. getBoard(view)（board.mjs）：几何/邻接/hex 距离矩阵/瞄准表 aimTable/懒威胁表 threatTable/座位整数 frame
       2. buildBelief(view, owner, board)（belief.mjs）：
          公开事件账本扫描 → 残影/出生槽轨迹合并与扩散 → confirmed / ghost / guard / hqBleed 轨迹
          → hiddenPresence、threatFieldHidden、hqAlert 与对手策略权重 oppModels
       3. 生成 sCount 个训练情景（sampleHiddenScenario + createScenarioWorld）：
          分层分位抽样隐藏敌军实例化到 plain 非可见非占位格，分配各情景的对手策略 polMap（opponent.mjs）
          先按 myQueue 已入队前缀逐步真实模拟结算，得到规划根世界 rootWorlds 与根计划投影 proj
       4. 合成整轮计划 synthesizePlan(pctx, params)（planner.mjs）：
          - 暖启动：固定评估次数的快速贪心 rollout 整轮队列
          - 多情景束搜索：逐层预算分配的全深度扩展整轮动作序列，在全部训练情景上模拟同一步并评分
          - 终选复核 rerankPlans：对进入候选池的若干完整计划用独立的验证情景集重新完整模拟打分择优
       5. 发射前严格复核：候选外部动作转成内部动作后用 validateActionForQueue 对真实 myQueue 前缀校验，
          通过首动作校验才写入计划缓存并返回；失败则依序尝试后续候选或走安全兜底 fallbackLegalAction。
```

同一规划轮内，第一次 `decide` 完成整轮求解并缓存整份计划后缀；后续 AP−1 次调用在 `myQueue` 按返回动作顺序入队时命中缓存直接吐下一个动作，因此**一轮通常只花一次完整规划预算**，其余调用为亚毫秒级缓存命中。

## 4. 信念模型（belief.mjs）

半影信念由多种互补的概率轨迹组成，每条轨迹带有 `weight`（存活且在场置信/期望质量）、`dist`（在「在场」条件下和为 1 的位置概率分布 `Float32Array(board.n)`）及代表兵种/HP 等元数据。所有轨迹都经过统一的**合法隐藏空间掩码 `validHiddenMask`** 约束：`baseTerrain` 为 plain 且当前不在 `visibleMask`（本人可见格）且不被任何已知单位或存活总部占据。若残影锚点格当前可见但上面没有敌军，会强制对该轨迹再扩散一次并把锚点格质量清零后重新归一——即「亲眼看见老位置空了，就不再以为敌人还在那」。

### 4.1 具体轨迹 `activeTracks`（残影与历史目击扩散）

- 来源：当前不可见的 `fog.lastSeen` 条目（含敌军打我们总部时被 `recordFogContact` 自动写入的 1 轮快照）、历史可见目击建立的记忆轨迹、以及初始槽位先验与首次目击 `unitId` 的绑定合并。
- 扩散核 `diffuseDistribution`：按兵种 `moveRange` 沿 plain 邻接做多步随机游走近似扩散；加入两类偏置：
  - `stayProbs` 逐格停留概率：普通格 0.28、据点格 0.78（占点兵种倾向蹲点吃流量）、靠近我方 HQ（≤5 格）轨迹基础停留率提到 0.55–0.58（贴 HQ 出现的敌人多为驻留轰 HQ，不应一轮就均匀摊远）。
  - `pullWeights` 战略吸引权重：中立/敌方据点与可见目标方向加权。
- 置信衰减：连续多轮未见到的非出生轨迹 `weight` 按 `0.93^age` 缓慢衰减（下限 0.08 保持长尾警觉）；`weight < 0.12` 的轨迹仍计入 `hiddenPresence` 但不物化进少量抽样情景，控制情景噪声。
- **硬排除**：收到下发给本人的 `unit_death`（`mem.deadUnitIds`）→ 对应 `unitId` 轨迹 `weight = 0` 剔除；`view.players[pid].status !== 'active'`（被淘汰）→ 该玩家全部轨迹与先验清零；`fog.revealed` 为 true → 隐藏质量全部清零、`hiddenPresence` 全 0、`sampleHiddenScenario` 返回空列表。

### 4.2 出生槽先验（公开配置）

`config.spawnSlots` 与 `view.players[pid].spawnSlotId` 在服务端投影中**公开下发**（不是隐藏信息）。因此开局敌方拥有哪些初始兵种、站在哪些初始格是合法公开信息。第 1 轮（或重启后内存为空且轮号 ≤2）为未观测初始单位生成 `spawn:` 先验轨迹，后续一旦某格目击到匹配 `unitId` 即与对应出生先验绑定合并（`spawnBoundUnitIds` 防重复计数）。

### 4.3 刚发生敌方占点的精确规则演绎 `confirmedTracks`

**事实依据**：每轮末 `captureControlPoints` 翻点后，到下一轮规划期开始前，引擎不做任何单位移动、伤害或新生成。因此若某据点 `P`：
1. 在**上一轮**发生了 `control_point_captured` 且新主人是敌方 `pid`（公开事件，人人可见）；
2. 当前 `P.owner` 仍等于 `pid`（中途未再易主）；
3. `P` 格当前不在我方 `visibleCells` 内、且不与已知占位重叠；
那么该格上**必然精确站着一个敌方存活的 `canCapture` 单位**（是翻点时被计入的守卫之一），且该位置就在本轮 `planTimePositions` 内。半影将其记为 `dist` 100% 集中于该格的 `confirmedTracks`（若已有模糊 `activeTrack` 覆盖则用它替换，不重复计数），使搜索在模拟世界和游侠 `attackLock` 候选里直接利用这一规则级精确位置。

### 4.4 补给守恒幽灵 `ghostTracks`

公开数据给出了敌方真实累计部署支出：
- `startingSupplies`（公开配置）+ 该玩家历次公开 `income` 事件 `amount` 之和（所有人收入均公开广播）+ 公开 `comeback_supply` 金额 = 累计获得的补给；
- 减去公开的该玩家当前 `resources[pid].supplies`（fog 模式补给唯一消耗途径是成功部署，失败部署不扣补给）= **敌方历史真实部署总支出**；
- 再扣除已被观测并记入造价账本的非初始单位造价之和（`ledgerDeployedCost`）= **未被目击入账的部署支出 `unattributed`**。

把 `unattributed` 按典型平均造价折算为期望存活幽灵质量（上限与阈值过滤微末值），概率兵种混合由对手策略权重 `oppModels` 给出（rush 多步兵/游侠，objective 多步兵/侦察，heavy 多重装/支援等），位置分布围绕该玩家 HQ 与己方允许部署据点的相邻格向外扩散 2 轮。每条 `ghostTrack` 的 `weight` 是小数期望质量，抽样情景时按 `u < weight` 决定是否物化——**只当作概率先验，不当成事实单位**。

### 4.5 视野外据点驻守先验 `guardTracks`

对于敌方拥有、但当前不在我方视野内的据点 `P`，若尚无具体 `activeTrack` / `confirmedTrack` 覆盖，则按对手模型「据点控制 + 防守」倾向估计驻守概率 `pDef`（约 0.30–0.90 减去已覆盖质量），生成 70% 在 CP 格本身、30% 分布在相邻未可见 plain 格的 `guardTrack`（代表兵种取最可能的可占点兵种）。这让规划器在冲敌人后方的不可见补给站时，模拟世界里大概率真的有守点兵拦截/反打，而不是把敌据点当成无人空城白捡分。

### 4.6 撞格短期记忆 `arrivalFailRound`

下发给本人的 `action_failed` 事件里，若 `reason` 为 `destination_occupied` 或 `destination_conflict`，提取坐标记入 `mem.arrivalFails`。近 3 轮内，这些不可见格在候选移动预评分中扣分，并在该格 `hiddenPresence` 叠加小幅占位概率质量（我刚在这撞过墙，说明这里很可能蹲着看不见的兵）。

### 4.7 HQ 隐形攻击者后验 `hqBleedTracks` 与综合警戒 `hqAlert`

当 HQ 上一轮发生掉血（取公开 HQ 受击事件的 `actualDamage` 累计与相邻两轮 `headquarters.hp` 差值的较大者）且当前 HQ 开火环上可见敌军与已有轨迹不足以解释这份掉血时，在「能合法瞄准 HQ 的 `canHit` 非可见 plain 格 + HQ 2 格邻域」上构建一个后验分布（超出已解释部分的质量作为 1–2 条 `hqBleed` 轨迹，按可打 HQ 的兵种混合抽样）。反之若 HQ 周围已有可见敌军站在开火环上，会足额扣减这部分解释量，避免在可见敌人之外重复脑补幽灵攻击者。同时 `hqBleed` 轨迹参与 `hiddenPresence`（供盲射候选评分）与情景抽样（供模拟器真实推演它们打 HQ 和我方盲射/回防击杀它们）。

### 4.8 座位局部整数坐标系与确定性抽样（旋转等变基础）

所有影响排序/抽样的位置键都建立在 `makeSeatFrame(board, ownHq)` 上：
- 原点 `(oq, or)` = 己方总部坐标；极轴 `(ax, ar) = (sumQ - n*oq, sumR - n*or)`（己方 HQ 指向全图格心重力的向量，纯整数和计算）。
- 对任意点 `(dx, dy) = (q - oq, r - or)`：
  - `inner = 2·dx·ax + 2·dy·ar + dx·ar + dy·ax`（hex 内积 ×2，纯整数）；
  - `norm = dx² + dx·dy + dy²`（hex 平方范数，纯整数）；
  - `wedge = dx·ar − dy·ax`（有符号二维叉积，纯整数）。
- 经代数验证，60° 整数格点旋转 `(q, r) → (−r, q + r)` 下 `inner`、`norm`、`wedge` 三个量**精确不变**（非浮点近似）。`makePreCmp` 的 tie-break 顺序为 `inner` 降序 → `norm` 升序 → `|wedge|` 升序 → 有符号 `wedge` 升序，不使用绝对坐标字典序或随机 UUID。

抽样不使用 `Math.random` 或 `ctx.rng`（兼容线上 runner 无种子 `ctx` 的情况），而是分层分位抽样：每个轨迹把正质量格按 `frame` 等变键排序取前 96 个并建立累积分布 `_sampleCum`，`quantile(salt, ...)` 由 `scenarioIdx`、相位偏移和轨道常数哈希混合生成 `[0,1)` 分位做二分查找，若目标格被占则向两侧线性探测未占用格。这样既保证多情景覆盖概率空间（分层低方差），又保证在确定性工作量预算下同一输入严格可复现。

## 5. 对手策略预测模型（opponent.mjs）

### 5.1 策略权重估计 `oppModels`

每个存活对手 `pid` 在 6 个原型策略空间上维护 softmax 概率权重 `weights`：`rush`（激进冲 HQ）、`objective`（据点控制）、`turtle`（防守反击）、`guerrilla`（侦察游击）、`heavy`（重装推进）、`sniper`（远程突袭/狙击）。softmax 证据（logit 输入）全部来自合法公开/本人观测：
- HQ 受击证据：该对手造成的公开 HQ 伤害 `hqDamageFrom` 与打 HQ 次数 → 提升 `rush` / `sniper`；
- 占点证据：当前拥有 CP 数与公开 `control_point_captured` 次数 `capturesByPid` → 提升 `objective`；
- 兵种构成：可见敌军与具体轨迹的兵种占比（侦察占比→`guerrilla`，游侠→`sniper`，重装/支援→`heavy` / `turtle`，步兵→`objective`）；
- 空间态势：敌轨迹/可见敌在己方 HQ 6 格内、彼方 HQ 5 格内或中场分散的分布 → 分别增强 `rush` / `turtle` / `guerrilla`。第 1–2 轮给 `objective` 小幅先验。

### 5.2 情景中的对手步策略 `chooseOpponentStepAction`

在每个训练/复核情景的每一步模拟中，敌方各座位通过 `chooseOpponentStepAction(world, pidIdx, policyKind, stepNum)` 选择**该敌方座位自己在这一步的一个动作**（与我方动作一起放进该步队列同步结算），使假想敌人具备移动、守点、开火、治疗和部署行为，而非站着挨打。

- **感知公平（假想敌也不全知）**：先计算该对手在模拟世界中的自身感知掩码 `computePerceivedMask(world, pidIdx)`——来源为其自身存活单位（按 `config.fog.vision` 兵种视野半径）、HQ 与己方 CP（半径 1），逐格经 `hasLineOfSight` 判断遮挡。只有落在该掩码内的我方单位才会被该对手模型「看见」并作为移动/威胁计算依据（敌方 HQ 位置公开仍参与其战略推进）。视野掩码的可见格列表按 `(board, terrainStamp, ci, lim)` 缓存成 `Int16Array`（`terrainStamp` 在爆破改地形时递增），掩码计算从每步上千次 LOS 射线降为几十次数组写入。
- **动作决策**：
  - **攻击**：遍历己方单位 `standAims` 预计算瞄准表（零 `coveredCells` 分配），对覆盖格内敌军按兵种价值/期望伤害/斩杀加成、对可命中的我方 HQ 按 `hqW`（策略总部权重）与斩杀大奖打分；`attackLock` 兵种提高命中留存概率估计。
  - **治疗**：`support` 对覆盖格内受伤友军按恢复量与 `healW` 打分。
  - **移动**：从当前位置按 plain BFS 可达格中粗筛出最接近分配战略目标的 8 个候选格（含 CP 抢占与回防距离偏置），精评位置分（敌方 HQ 距离与可开火预置、非己 CP 距离/落点加成与守己点加成、自身威胁暴露/风筝/抱团分散、己方 HQ 受威胁时向 HQ 收拢）减去当前位置分取最大增益（增益需超过阈值才动，避免无谓震荡）。
  - **部署**：在己方 HQ（若 `deployFromHq`）与前几个可部署己方 CP 的相邻 plain 空格中，按策略 `build` 权重（前 3 优先兵种）与落点到敌方 HQ / 中立 CP 距离、点折扣成本可负担性打分。
- 情景策略分配 `assignScenarioPolicies` 按 `oppModels.weights` 分层抽样给每个对手分配本情景策略，并在训练情景中额外注入一个偏 `rush` 的压力情景（当对手 `rush+sniper` 权重 ≥0.28 时），保证规划对快攻偷家有基本压力演练。

## 6. 分步同步结算镜像与差分校准（sim.mjs）

`sim.mjs` 是引擎 `simultaneousResolve.ts` + `planning.ts` 入队校验的纯数据 TypedArray 镜像，针对搜索热路径做了原位复用（`copyWorldInto` 零堆分配拷入暂存 world、`resolveStepInPlace` 原地结算），同时保留完整模式供测试精确对拍：

- **入队合法性镜像 `validateActionForQueue`**：严格对齐 `projectPlanQueue`（投影单位位置与投影地形，队列内 `demolish` 视为后续可通行地形参与寻路预检但本步不可通行细节由结算决定）、AP 上限、每单位 `attacksPerUnit`（按队列内 attack 条目计数）、射程与形状覆盖且点击格在地图格集合内、治疗形状、部署起点归属与 `canDeploy`、距离相邻 1、折扣后补给预算、`demolish` 兵种限制。
- **步结算顺序与失败语义**：
  1. **级联预检**：单位已死（`unit_gone`）或此前失败进入 `failed` 集合（含外部附加失败集合）→ 该单位后续动作 `previous_action_failed`，`actionPointsUsed` 照计；非单位动作（部署/全局 wait）不进入 unit 级联。
  2. **步首快照与到达求解**：以步首占位快照建立 `occStepStart`；多单位同格到达 → `destination_conflict`；目的格为总部 → `destination_occupied`；目的格有未在本步声明移动的占位者 → `destination_occupied`；按步首 plain 地形 BFS 预检路径 → `path_blocked`；腾格依赖关系迭代求解至稳定（移动失败不标记攻击单位，但 `move` 失败会标记 `failed[slot]` 使该单位后续动作级联失败）。
  3. **动作类别处理顺序**：部署 → 移动 → 爆破 → wait → 治疗 → 攻击。
     - **部署**：成功才扣折扣后补给、立即生成新单位进入本步占位；失败不扣补给且无 unit 级联。
     - **移动**：复核当前 `cellTerrain`（本步前序爆破不改本步可通行性）与可达性。
     - **爆破**：仅 `heavy`、相邻 `blocker`、无占位；成功后步内更新地形但**下一步起**才可通行（与引擎实测口径一致）；失败将 heavy 标记失败触发后续级联。
     - **治疗先于伤害**：先结算所有治疗（覆盖格所有受伤友军恢复 HP），再结算所有攻击（与引擎一致）。
     - **攻击与 `attackLock`**：入步即累加攻击次数（即使后续失败/落空也消耗次数）；`wasLocked` 依据轮首快照 `planTimePositions`（`rsValid / rsQ / rsR`）中点击格是否存在敌方单位判定；锁定成立时追踪该锁定单位 `lockedSlot`，仅当目标仍存活且结算时距射手 ≤ 射程才命中，否则 `missed`（`target_escaped` / `target_gone`），**绝不退化为格射击**（因此新部署单位不在 `rs` 中不会被锁定）；非锁定按瞄准形状覆盖格命中非己单位与非己 HQ。
     - **同步伤害与击杀入账**：所有打击先对 `hp` 扣减（夹到 ≥0），`alive` 标志在本步伤害全部施加后才统一更新——因此同步互杀成立；对已 0 HP 单位的后序命中 `actualDamage = 0`，不重复累加 `unitsDestroyed` / `killValue` / `headquartersDamage`；击杀入账要求击杀者当时仍为 `active`。
  4. **死亡与 HQ 淘汰 `markPlayerEliminated`**：HQ 死亡时在死亡循环里立即冻结该玩家 `adjudicationScore`（按调用当时状态计分），`status` 置 eliminated，记录 `eliminatedBy` 并给击杀玩家 `playersEliminated + 1`（不要求击杀者仍 active），移除该玩家全部单位（`alive = 0`），并将其所有 CP 归中立；3/6 人局只要仍剩 ≥2 个 active 玩家就继续。每步末检查终局条件（active=0 `mutual_annihilation` 平局、active=1 `last_player_standing`），一旦触发立即终局并中止后续步骤。
- **轮界处理 `resolveRoundWorld`**：`captureControlPoints`（按 `activePlayerIds` 顺序）→ `accumulateControlHold`（`controlHold` 与 `controlHoldRounds` 累加）→ `maxTurns` 到限裁决（权重 `enemyHqDamage / ownHqHp / controlPoint`（含 `controlPointFlowRatio` 流量与末态 CP）/ `armyValue`（`Σ round(cost*hp/maxHp)`）/ `supplies` / `killValue`）→ 否则翻盘补给 `grantComebackSupplies` → `roundNumber += 1` → 收入与据点维修。
- **方差模式**：搜索内部用 `'mean'` / `'quantile'` 模式（伤害期望与分位近似，消除 Monte Carlo 掷骰方差，让搜索差异来自计划优劣而非骰子运气）；对拍测试用 `'engine'` 模式配合测试传入的 `seedState`（mulberry32 步进），验证 `prngState` 与真实引擎 `rngState` 逐轮完全同步。

## 7. 评估函数与风险约束（planner.mjs `scoreScenarioUtility`）

对每个模拟到目标位置（通常为整轮最后一个动作之后）的情景世界 `w`，计算非随机战略效用（最终映射到胜率+分差尺度）：

1. **胜负硬边界**：自己被淘汰 `pStatus !== 1` → `-20000`；`game_over` 时我方赢 `2000`、平局 `100`、我方输 `-6000`；只剩自己一家存活直接返回胜 `2000`。
2. **引擎裁决分骨架投影 `proj[p]`**：严格使用地图公开的 `adjudicationWeights`：
   - 控制点流量：`controlScore = wCp * (flowRatio * avgHold + (1 - flowRatio) * cps)`，其中 `effCpOwner` 计入当前正站在 CP 上、存活且 `canCapture` 的单位（轮末必然翻点），`avgHold` 用 `controlHold + cps*(1 + futureHoldRounds)` 对剩余 `maxTurns - round` 轮按 `cpRetention`（默认 0.72）折减外推；
   - 兵力与补给平价：`unitValW = wArmy * armyUnitScale + 0.15` 计兵力（按当前血量比例折算 `army`），未花补给按 `unitValW * supplyParity` 近似平价计价——**避免「补给 50 变兵力 50 凭空多出一大截效用」导致的无脑刷兵/乱造侦察兵失真**；
   - 总部伤害 `wHqDmg`、己方 HQ 血量 `wOwnHq`、击杀价值 `wKill`、少量补给残值。
3. **战略小修正与走位梯度**（只在我方单位上叠加，量级不喧宾夺主）：
   - 每 CP 小额加成 `wCp * cpHoldBonusScale`（叠加在流量公式之上的小幅权重，避免双重计价逼单位硬撞已被占的点）；
   - `posBonus`：可占点单位朝最近未占领据点的小幅距离梯度（BFS `cpDist`）与全体向敌 HQ 的小幅接近梯度；
   - **非线性 HQ 生存风险**（不只靠线性 `wOwnHq`）：汇总假想敌火力表中能打到己方 HQ 的期望伤害 `hqInc` 与爆发 `hqBurst`；惩罚 = `hqInc` 速率惩罚 + `((hqMaxHp - projHqHp)/hqMaxHp)^2` 生存曲线惩罚，并叠加 `projHqHp <= 0` 的斩首重罚与 `hqBurst` 超血线重罚。这直接针对「单轮只掉十几血看起来罚得轻、结果 10 轮慢性把 HQ 磨死」的短视陷阱。
   - **下一轮火力交换估计**：利用预计算威胁表 `threatTables` 双向累加对己方各单位的预期受击与敌方单位的预期受损，乘以火力折减系数与单位造价权重计入 `V[myIdx]`。
   - **计划执行质量惩罚**：情景内我方失败动作数 `stFailCount`（含 `previous_action_failed` 级联失败与部署撞格失败）与 `stMissCount` 分别扣除可配惩罚——因为同一份计划在各情景中真实模拟结算，撞格失败会自动级联丢掉后续多个动作并体现为更低的终局评分。
4. **胜率映射与多情景聚合**：
   - 2 人（或 1v1）用 `pWin = logistic((V[myIdx] - maxOppV)/scoreScale)`，多人（2+ 对手存活）用多类 softmax 归一化概率；再叠加 `linearMargin = (V[myIdx] - maxOppV) * linearScoreWeight`，防止大幅领先时 sigmoid 饱和导致停止扩大优势。
   - 情景聚合采用 `mean * (1 - riskWeight) + CVaR下尾均值 * riskWeight`：兼顾平均表现与下尾坏情景（小 `sCount=3` 时 `tailN=1` 为最差情景，`riskWeight` 取较小值如 0.15 防单点离群主导）。
   - 最终计划层面扣减 `waitPenalty × wait次数`（微小同分偏好非 wait）与可配 `repeatMovePenalty × 额外移动次数`（统计整份 `myQueue + suffix` 中同一单位第 2 次及以后移动的次数，抑制无意义往返踱步）。

## 8. 整轮联合规划与候选生成（planner.mjs）

### 8.1 队列前缀与搜索空间

搜索深度为后缀长度 `maxSuffix = AP - myQueue.length`（0..6）。求解开始时，先把 `myQueue` 里玩家已排好的前 `myQueue.length` 步动作在训练情景世界上逐步同步模拟（敌方每步也走对手模型），得到规划起点世界 `rootWorlds` 与位置/攻击次数/已花费补给投影 `proj`。因此候选生成始终在**已排前缀之后**继续规划，不会和已入队动作脱节；发射时也只把后缀转外部动作，取当前 `myQueue` 对应的那一步下发。

### 8.2 多样化候选生成 `generateCandidates`

候选来自多路预评分集合，目标是「让好的不同战术意图都有代表进入模拟评估，而不是靠一个粗糙启发式预分把所有希望押死」：

- **攻击候选**：
  - 常规高分瞄准：基于 `getAimTable` 的 `standAims[fromCi]`（预枚举该兵种站位下全部合法瞄准格及覆盖格），按可见敌伤害/斩杀（含兵种造价价值权重）与敌方 HQ 伤害/HQ 斩杀大奖计 `expScore`；
  - 信念盲射期望：对每个非当前可见覆盖格按 `pHere = min(0.92, hiddenPresence[ci])` 累加期望伤害，HQ 周边（≤4 格）盲射额外乘以防空反警戒 `hqAlert` 加权——让盲射 HQ 隐形攻击者与抢点/换血竞争，而不是被压到预分 1 分以下直接丢弃；
  - **每单位保底特殊候选 `specialAtkPre`**：每个可攻击单位额外选送「最佳纯盲射」与（对 `attackLock` 兵种）「最佳锁定射击」（优先 `confirmedTracks` 精确轮首站位、其次高密轨迹锚点格）各一名额进入候选池，由 `sim.mjs` 在情景世界里真实模拟锁定追踪或盲射命中率后再裁决其价值。
- **移动候选**：每单位从 plain BFS 可达格中挑多目标最优落点，返回一组去重落点：
  - `ciA` 综合标量最佳（CP 落点价值与距离推进 + 向敌 HQ 推进 + 射击预置/交战梯度 + 侦察新视野收益 − 威胁场暴露 − 盲走撞格风险 `min(0.9, hiddenPresence[ci]) * hiddenMovePenalty` − `arrivalFailRound` 撞格记忆 − 队友队列投影占位惩罚 `teammateProj` − 目标格已有占位/HQ 占位惩罚）；
  - `ciSetup` 最佳开火预置站位（`setupByType` 对当前可见敌与敌 HQ 的 `canHit` 覆盖）或交战预置（按配置切换）；
  - `ciCp` 最佳抢点/靠近未占点落点（排除队友已投影占位格）；
  - `ciBSetup` 最佳盲射预置站位（能覆盖高 `hiddenPresence` 概率格且对 HQ 周边权重加成的落点）；
  - 候选合并对每单位多路交错取样并穿插特殊攻击，配额兼顾攻击、移动、治疗、部署（含折扣与兵种优先级）和 `wait`。
- **治疗候选**：`support` 枚举自身及邻格方向合法 `healShape` 覆盖，按覆盖范围内受伤友军预期治疗量（考虑 `healVarianceRange` 期望与多人覆盖加成）选 top 候选。
- **部署候选**：在己方 HQ（`deployFromHq !== false`）与己方允许部署 CP 的 6 个相邻 plain 格上，结合 `computeBuildPriorities` 编成优先级（可占点兵种在未占领点充足时加权、侦察兵数量越多边际侦察分越低、有伤员时支援加分、按造价过滤补给可负担项）与落点接近目标/远离威胁程度生成；避开队友已计划占用的格子。
- **爆破与 `wait`**：启发式预筛 `dmPre` 找出 `heavy` 相邻 `blocker` 中「位于 heavy 与目标格（目标格集 `goalCis` = 非己方占领的控制点 ∪ 敌方 HQ）之间、炸掉后能使 heavy 到最近目标格的六角距离严格缩短」的墙格，每个 `heavy` 只保留收益最大的 1 个爆破位，合并时最多把前 2 个推进全局候选池（爆破本身仍须通过模拟器内的邻接/弹药合法性复核）；始终保底包含 `wait`（用于驻守已占 CP、节省攻击次数到关键拍、或暂避锋芒）。

### 8.3 搜索流程 `synthesizePlan`

1. **暖启动**：`greedyRollout` 在 2 个训练情景上做贪心 1 步前瞻 rollout（固定候选上限 `warmCands`，并由固定候选评估次数上限 `warmMaxEvals` 控制工作量），从根节点起逐步选出局部评分最高的后缀动作直到填满整轮，再用全部训练情景完整重放打分得到初始 `bestPlan`。暖启动墙钟安全闸为 `max(12ms, softBudgetMs × 0.25)`（默认 12ms，仅作过载保护）；测试通过 `__setTestParams` 放宽 `softBudgetMs` 时该安全闸同比放宽，避免固定 12ms 截断导致确定性工作量预算下的整局重放轨迹漂移。
2. **逐层多情景束搜索**：
   - 维护宽度 `beamWidth` 的节点束（每个节点记录后缀 `suffix`、计划投影 `proj` 和各训练情景推进到该层末的世界列表 `worlds`）；
   - 每层从当前束各节点生成候选，用 `scoreCandidateAction` 把「父节点 world 原位拷入暂存 world → 模拟本动作步（含各对手在该步的对手策略动作）→ 计算 `scoreScenarioUtility`」零分配快速打分；若节点是叶层（`layer === maxSuffix`），动作真实终局时给胜负大奖分；
   - 按模拟分排序并用**座位局部整数 frame tie-break**（`preTieBetter`）消解同分，按后缀签名 `suffixSignature` 去重取前 `beamWidth` 个胜者物化为下一层束节点（`advanceNode` 在胜者上推进情景世界）；
   - 预算推进采用 `per-layer` 逐层均摊工作量预算：每层按 `(maxNodes - 已扩展节点数) / 剩余层数` 分配本层候选扩展份额 `layerCap`（保底 `2×beamWidth`），到份额只缩当层宽度、继续推进到最后一层，确保整轮 `maxSuffix` 全深度完成；层内只在扩展份额或束循环专属墙钟安全闸 `beamDeadlineMs`（自束循环起点 + `softBudgetMs`，与暖启动耗时解耦）触及时停止，并置 `diagnostics.truncated = true`。正常机器上由确定性 `maxNodes` 而非墙钟主导，消除跨次运行 CPU 抖动带来的完成层数差异。
3. **终选复核 `rerankPlans`**：把 `bestPlan`、末层束中 top 3 完整计划（以及未走满全深度时的补全 rollout 计划）去重成候选计划池（典型 2–4 份完整整轮计划），在**另外独立抽取的 `verifyCount` 个验证情景**（带不同的策略分配偏移与位置分位偏移）上从头完整重放 `myQueue` 前缀与每份后缀计划，用 `mean` 与下尾均值组合打分（只模拟了部分情景的计划不得覆盖已完整评估的胜者），挑出对未见情景最稳健的那份计划。
4. **发射与缓存**：后缀经 `toExternalAction` 转外部动作后，逐一用 `validateActionForQueue(board, config, view, myQueue, internal, owner)` 复核前几个候选；首个通过校验的候选被写入计划缓存（键含 `round`、盘面指纹 `stateSig` 与计划完整键 `fullKeys`）并作为本次 `decide` 返回值。保证「写进缓存的第 0 个外部动作」与「实际返回给调用方的动作」是同一个对象内容。

### 8.4 计划缓存与 LRU

- 存储结构：`Map<string, CacheEntry>`，键为 `` `${game.id}|${owner}|${testParamsTag}` ``（`testParamsTag` 默认为 `'default'`，测试调用 `__setTestParams` 覆盖参数时为其参数内容生成的稳定哈希），容量上限 `planCacheLimit`（默认 128）。插入/命中时执行标准 LRU 移到末尾，超出上限逐出最久未用项；按 `(game.id, owner, testParamsTag)` 维度隔离，绝不跨对局、跨座位或跨参数实验串用记忆或计划。
- 命中条件（全部满足才命中）：
  1. 条目存在且 `entry.round === 当前轮`；
  2. `entry.stateSig === stateFingerprint(view, owner, round)`（指纹覆盖全部可见存活单位坐标与 HP、所有 HQ 坐标血量存活、全部 CP 归属、己方补给、全部 `lastSeen` 条目——不含 `myQueue`）；
  3. `myQueue.length < entry.fullKeys.length` 且 `myQueue` 全部 `queueLen` 个已排动作的规范化键 `actionKeyOf` 与 `entry.fullKeys[0..queueLen-1]` 逐一相等（即已有队列恰为缓存计划前缀），且后缀对应槽位存在有效外部动作。
- 命中效果：返回 `cached.externalActions[queue.length - cached.baseLen]` 的深拷贝；若槽位为空则回落正常新求解。因此正常 runner 循环「`decide` → 入队 → 刷新视图再 `decide`」每次严格消费后缀中的下一步；若外部改变了棋盘状态或插入了计划外的动作，指纹/前缀任一不符即自动失效重算，不会吐出过时动作。

## 9. 风控与多人策略（2 / 3 / 6 人）

- **生存优先于换分**：半影效用把「HQ 被淘汰」放在最高优先级（`-20000` 直接淘汰惩罚 + 非线性 HQ 生存曲线 + 下轮预期 HQ 掉血惩罚 + 斩首爆发线重罚），远重于多贪一个据点的流量分；在 3/6 人局里尤其避免被第三方趁乱偷家（活到最后比单场换血重要）。
- **CVaR 与压力情景**：除平均情景收益外混入下尾情景表现（`riskWeight`），并在对手模型显示快攻倾向时把最后一个训练情景策略偏向 `rush`、伤害分位上引入偏差情景，使计划对敌方突然前压/集火具备韧性。
- **不确定占位规避**：移动预评分显式扣除不可见格 `hiddenPresence` 质量对应的撞格风险（`hiddenMovePenalty`）与近期撞格记忆格惩罚，模拟结算里的 `stFailCount` 又惩罚真实模拟中发生的移动/部署失败与 `previous_action_failed` 连锁——双重机制抑制「让一队人往雾里冲、撞死一个拖累一串」。
- **多人对手建模**：多人下 `oppModels` 对每个敌方 `pid` 独立维护策略权重，`policiesPerScenario` 按对手分别指派剧本；效用用 softmax 胜率与对最强对手分差 `maxOppV` 边际，既考虑自己与最强者的差距，也避免做出「我亏 10、邻座对手亏 0、第三家赚 30」的帮他人做嫁衣行为。
- **按人数分档预算**：2 人对手少、单步模拟便宜，给较高节点/束宽预算；3 人对手翻倍，`beamWidth3p` 与 `maxNodes3p` 独立可配；6 人 5 个对手使单步 `chooseOpponentStepAction` 调用成倍增加，使用 `beamWidthMulti` 与 `maxNodesMulti` 降档预算，保证在 ≤100ms 硬限制内仍能覆盖整轮队列规划并留出复核与安全余量。

## 10. 复杂度与时间预算

设棋盘格数 `N`（fog 图最大半径 9，约 250–270 格）、存活单位数 `U`、训练情景数 `S = sCount`、束宽 `B`、每节点候选数 `C`、后缀层数 `L ≤ AP`（fog AP 为 5–6）：

- **信念构建 `buildBelief`**：单轮内首次全量扩散为 `O(轨迹数 × 兵种扩散步数 × 局部可达格 + N × 兵种数)`，空间扩散仅在新轮做一次并缓存到 `mem.tracks`，同轮后续 `decide` 重算只跑轻量掩码过滤与场聚合；感知掩码可见格列表缓存使模拟内 `computePerceivedMask` 为 `O(Σ 源点数 × 平均可见格列表长)`（几十次整数写入级）。
- **单次候选评估 `scoreCandidateAction`**：暂存 world 原位拷贝（`O(U + N)` 固定 TypedArray memcpy）+ 1 步同步结算（移动/到达/攻击形状查表）+ 对手各座位策略（移动粗筛精评与 `standAims` 查表），复杂度 `O(S × (U × (K候选 + N覆盖步)))` 常数很小（TypedArray 热循环，零分配拷贝/查找表）。
- **整轮新求解 `synthesizePlan`**：候选评估总量上界约 `O(maxNodes)` 次（`per-layer` 预算模式）或 `O(B × C × L)` 次（受 `softBudgetMs` 墙钟软上限约束），每次评估 `O(S)` 次单步模拟；终选复核为固定池大小 × `verifyCount` 次完整后缀重放（有 `verifyBudgetMs` 与 `hardDeadlineMs` 双重上界）。
- **缓存命中 `decide`**：只重算视图指纹与队列前缀比对（`O(U + queueLen)`），不跑搜索，实测亚毫秒（典型 `<0.05ms`）。
- **时间预算与安全网**：
  - 默认参数下完整新求解（信念 + 暖启动 + 束搜索 + 复核 + 校验）正常在 **~15–35ms** 量级完成（随 `maxNodes` / `softBudgetMs` 参数标定，以测试报告实测为准）；
  - 内部软预算 `softBudgetMs` 控制搜索截止，硬截止 `hardDeadlineMs = tStart + hardBudgetMs` 约束搜索+复核总时间（留出复核预算与安全余量），距任务书 100ms 上限留有充足缓冲；
  - 任何异常或候选全部不通过发射复核时走 `fallbackLegalAction`（先打可命中的敌 HQ/可见敌，再到邻近空 plain 格朝最近未占领据点/敌 HQ 走合法一步，均经 `validateActionForQueue` 校验），保证线上 0 异常外抛、0 非法动作。

## 11. 关键参数（`DEFAULT_PARAMS`）

> 参数默认值以最终定版源码 `algorithms/builtin/penumbra.mjs` 的 `DEFAULT_PARAMS` 为准；离线调参由测试或离线评估脚本在测试进程内调用导出钩子 `__setTestParams` 完成（`script/fog-arena-penumbra.mts` 的 worker 读取 `PENUMBRA_PARAMS_JSON` 环境变量后转调该测试钩子，未设置时传 `null` 恢复纯生产 `DEFAULT_PARAMS`），**`penumbra` 自身（入口与 `algorithms/lib/penumbra/`）不读取 `process.env`、不读取 `globalThis` 可变参数**（与 `mistgambit` 的 `MISTGAMBIT_*` 环境变量调参例外不同）。

| 参数 | 当前默认值 | 作用与标定说明 |
|---|---|---|
| `softBudgetMs` | 48 | 束搜索阶段专属墙钟软上限（自束循环起点计，仅作过载安全闸；正常由 `maxNodes` 主控） |
| `hardBudgetMs` | 72 | 自 `decide` 入口的绝对硬截止（覆盖搜索+终选复核），距 100ms 留 ≥28ms 余量 |
| `verifyCount` / `verifyBudgetMs` | 8 / 14ms | 终选复核独立验证情景数与复核时间预算上限 |
| `beamWidth2p` / `beamWidth3p` / `beamWidthMulti` | 5 / 4 / 3 | 2 / 3 / 4+ 人局束宽（经离线种子池标定） |
| `candPerNode2p` / `candPerNodeMulti` | 14 / 14 | 每束节点生成的候选上限（v1 紧凑配额合并） |
| `sCount` | 3 | 训练情景数（实测 3 比 4 在相同工作量预算下更强、更稳） |
| `maxNodes` / `maxNodes3p` / `maxNodesMulti` | 320 / 260 / 120 | 2 / 3 / 4+ 人局整轮候选节点工作量预算（逐层均摊、全深度推进，确定性主控量） |
| `warmMaxEvals` / `fillMaxEvals` | 56 / 40 | 暖启动与补全贪心 rollout 的固定候选评估次数上限（确定性工作量控制）；暖启动墙钟安全闸固定为 `max(12ms, softBudgetMs × 0.25)` |
| `riskWeight` | 0.15 | 下尾情景（CVaR）混合权重（小样本情景下防止纯 min 主导，宜 0.1–0.2） |
| `linearScoreWeight` | 0.06 | 线性分差项权重（防止胜率饱和后躺平） |
| `exchangeIncomingFactor` / `exchangeOutgoingFactor` | 0.40 / 0.32 | 下一轮火力交换估值中的受击/输出折减系数 |
| `repeatMovePenalty` | 0.15 | 同单位一轮内第 2 次起移动的惩罚（防往返踱步） |
| `waitPenalty` | 0.03 | 每个 `wait` 的微小扣分（同分偏好主动动作） |
| `planCacheLimit` | 128 | 计划缓存 LRU 最大条数，缓存键为 `(game.id, owner, testParamsTag)` |

内部战略效用系数还包含 `uParams` 可覆盖项：`cpRetention`、`cpHoldBonusScale`、`armyUnitScale`、`supplyParity`、`hqSurvivalWeight`、`hqDmgPenalty`、`hqCurvePenalty`、`hqNextDmgFactor`、`failPenalty`、`missPenalty`、`hiddenMovePenalty` 等，含义见第 7–8 节。

## 12. 与现有迷雾算法的差异

| 维度 | `random-fog`（v1） | `fog-scout`（v1） | `penumbra`（v1 半影算法） |
|---|---|---|---|
| 决策范式 | 随机计划枚举 + 残影盲射 | 单步五类候选启发式打分 | **整轮联合多情景束搜索 + 终选独立情景复核** |
| 不确定性处理 | 无信念，随机抽格 | 把 `lastSeen` 残影格当盲射点（残影不作为扩散分布） | **概率信念分布**（扩散、占位/可见硬排除、死亡/淘汰剔除、补给守恒幽灵、驻守先验、刚占点规则演绎、HQ 受袭后验） |
| 对手建模 | 无 | 只按可见敌几何威胁估算暴露 | **6 策略 softmax 对手模型 + 假想敌自视野限制下的分步策略模拟** |
| 同步分步结算 | 依赖引擎实际结算，本地不推演 | 不做整轮分步结算模拟 | **内置精确分步同步镜像**：级联失败、腾格冲突、先奶后攻、`attackLock` 锁定追踪、同步互杀、HQ 淘汰冻结与 CP 中立化 |
| 整轮 AP 协同 | 随机拼队列 | 逐步贪心队列投影（无前瞻打分） | 模拟 `myQueue` 前缀后联合优化整份后缀序列（处理先后顺序、落点冲突、多步接近再开火） |
| 风险与目标 | 随机 | 固定启发式权重 | 引擎裁决流量骨架 + HQ 非线性生存曲线 + CVaR 下尾混合 + 撞格/失败惩罚 |
| 时间特征 | 极快（<1ms） | 快（~0.5–2ms） | 缓存命中 <0.1ms，首轮整轮新求解几十毫秒级（有 100ms 硬预算控制） |

与同时回合搜索类算法（如 `prism`）相比：两者都有同步结算镜像与多情景束搜索，但 `prism` 面向无雾公开全量战场；`penumbra` 把核心难题放在**部分可观测下的信念构建与隐藏占位概率风险**上（残影扩散、幽灵补给账本、敌方视野外据点驻守先验、HQ 盲区受袭后验），且所有计算只基于本人投影；模块为独立新写的 `penumbra` 专用库（`lib/penumbra/`），不修改 `prism`、`fog-scout`、`random-fog` 等任何旧算法实现。

## 13. 局限性与已知边界

1. **概率信念终究不是透视**：`ghostTracks` 与 `guardTracks` 是基于公开经济和对手模型的先验猜测，真实对手若采取极端非常规路线（如长期全员龟缩 HQ 一格不出、或完全反常的兵种配比），先验可能与真实位置偏差较大；碰撞与盲射仍会受概率不确定性的根本限制。
2. **小样本情景覆盖有限**：为在 100ms 内完成整轮分步模拟，`sCount` 通常只有 3 个训练情景，终选复核情景数 `verifyCount` 也只有个位数到十余个。对长尾位置的偶然目击依赖分层分位抽样的覆盖性，小概率关键伏兵可能没被抽进训练/复核情景。
3. **对手剧本库的封闭性**：rollout 内对手策略是 6 类参数化启发式策略（非对手真实神经网络或真人思维），策略权重由公开行为统计估计，早期轮次数据少时估计噪声大；对从未见过的刻意欺骗性策略存在模型偏差。
4. **`attackLock` 情景近似**：在真实引擎中锁定以真实 `planTimePositions` 判定；在情景世界中假想敌单位的初始位置按抽样位置放置并在 `prepareRoundStartWorld` 捕获为该情景的 `rs` 坐标，因此锁定追踪模拟是「在假设该位置即轮首位置条件下的精确模拟」，对非 `confirmedTracks` 的模糊轨迹其锁定成功率通过多情景均值体现而非闭式精确积分。
5. **6 人局视界与宽度受限**：6 人局 5 个对手使单步模拟成本数倍于 2 人局，受 100ms 单次硬预算约束，`maxNodesMulti` 与束宽必须收窄；6 人复杂混战下规划深度/宽度不如 2 人局充分。
6. **软/硬时间预算与负载**：内部主控采用确定性节点预算 `maxNodes` 与固定暖启动评估次数，正常机器上不受 CPU 抖动影响；但在极端机器过载或冷启动 JIT 编译超慢导致墙钟触及 `softBudgetMs` / `hardDeadlineMs` 安全闸时，会退化为部分层搜索 + 补全计划（并置 `diagnostics.truncated`），动作依然经严格镜像校验保持 100% 合法。若外层宿主把多个 worker 超卖调度在更少物理核上，进程墙钟可能包含 OS 抢占等待（详见测试报告同时列出的墙钟与线程 CPU 双口径数据）。
7. **跨对局重放与 `randomUUID` 平局 tie-break**：`penumbra` 自身不调用任何随机数 API（给定同一 `view` 与同一 `ctx` 输入，单点决策完全确定）；但 `canonicalSuffixCompare` 在「目标坐标、动作类型、`unitType` 均相同且计划效用同分」的最后平局裁决中会用到 `unitId`/`fromId` 字符串字典序，而引擎每次新建大厅用 `randomUUID()` 分配实体 ID，对手基线也可能按单位 ID 打破平局。因此在「同一 `seed`、不同次新建大厅（不同随机 UUID）」的跨进程重跑中，少数同分路线会不同（800 局实测重跑约 93.25% 局胜方相同、总胜场与平局数完全不变）；若固定实体 ID 序列并放宽墙钟安全阀，则整局逐动作轨迹 100% 可精确重放（交付单测 `penumbra-selfplay.test.ts` 已按此口径断言）。

## 14. 版本沿革

| 版本 | 日期 | 变化 |
|---|---|---|
| v1 | 2026-12-31 | 随 4.2.6 新增：概率信念（残影扩散、出生槽先验、补给守恒幽灵、占点规则演绎、HQ 受袭后验）、6 策略对手模型、逐值对拍引擎的同步分步镜像、多情景整轮联合规划与独立验证情景复核；注册 `modes: ['fog']`、`playerCounts: [2, 3, 6]`。4.2.8 仅统一档案 / 报告 / 测试口径，算法行为与版本号未变。 |
