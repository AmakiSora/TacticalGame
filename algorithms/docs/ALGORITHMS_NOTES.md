# 算法 AI 开发笔记

> 本文档记录所有算法 AI 的设计、实现和性能变化。
>
> **维护口径（2026-10-24，对应 3.8.5）**：前半部分是当前规范；标为“历史标定”的表格只用于追溯，不代表当前强度。性能表必须带引擎版本、地图池、harness、局数与日期，否则不得作为选型依据。

算法 AI 是基于规则、搜索和启发式的 JavaScript 决策模块，无需训练模型即可运行。与强化学习模型相比，算法 AI 的优势在于开发迅速、可解释性强、无需 GPU，但性能上限受限于人工设计的策略质量。

## 阅读须知：当前口径

| 项目 | 当前值 |
|---|---|
| 代码版本 | 4.2.8 |
| 标准图池 | `default` / `breach` / `danger-close` / `dual-lanes` / `multiplayer-ring` / `whirlpool` |
| 同时回合图 | `standoff` / `molten-throne` / `mistpine` / `longbow-gallery`，另有多模式图 `dual-lanes` 的 simultaneous 变体（4.1.10 起进竞技场同时池） |
| 大逃杀图 | `snowflake` / `narrow-road` / `mirror-lake`，另有多模式图 `trench-run` 的 royale 变体（4.1.10 起进竞技场歼灭+同时池；内置基线：`random-royale`；强度算法：`echelon` / `apex` / `ark` / `bastion`） |
| 歼灭图 | `artillery-zone` / `trench-run`（内置基线：`random-annihilation`；强度算法：`shrinkroll` / `vortex` / `crucible` / `sovereign`） |
| 迷雾图 | `fog-harbor`（2 人）/ `fog-paths`（2 人）/ `fog-crossing`（3 人），另有多模式图 `dual-lanes` 与 `trench-run` 的 fog 变体（各 2 人；`trench-run` fog 自 4.1.10 起进入 `script/fog-selfplay.mjs` 默认图池），`standoff` fog 变体（2 / 3 / 6 人，4.2.1）；`standoff` fog 自 4.2.1 也进入默认图池。基线：`fog-scout` + `random-fog`；强度算法：`sonar`（4.2.2）、`veiled-objective`（4.2.3）、`fog-weaver`（4.2.4）、`mistgambit`（4.2.5）、`penumbra`（4.2.6，声明 `[2, 3, 6]`）、`fog-lattice`（4.2.7，声明 `[2, 3]`）。4.2.0 起进入竞技场「迷雾+同时」分榜，仅算法对算法，RL 模型不参评 |
| 同时回合规则 | 3.8.0 起按行动点**分步结算**，不是“一单位一轮一动作” |
| 裁决分 | 3.6.0 起为击杀价值 + 据点流量制 |
| 已退役地图 | `forge` → `molten-throne`（3.5.11，同时回合）、`desert`（3.5.8 下线）、`four-corners`（3.5.7 下线） |

写作规则：

- 只有标为“当前快照”的表可用于选型；标为“历史标定”的表只用于回归追踪。
- 不同模式、不同 harness（真实引擎 / 镜像裁判）、不同地图池的数字不可直接比较。
- 单图胜率不可外推；至少 3 张图 × 30 局、逐局交替先手，6 局不构成结论。
- 同时回合的镜像模拟器必须注明适配的引擎版本；3.8.0 前后的结果不能混在一张表里。
- 算法升版必须在单算法档案写 `vN → vN+1` 的改动清单与同口径提升幅度；没有数据就写“暂无同口径对照”，不能只写“优化”。

## 目录结构

```
algorithms/
├── builtin/              # 内置算法实现
│   ├── greedy.mjs        # 贪心算法（标准模式）
│   ├── random.mjs        # 随机算法（标准模式）
│   ├── random-annihilation.mjs  # 歼灭随机算法（歼灭模式）
│   ├── shrinkroll.mjs           # 缩圈推演算法（歼灭模式）
│   ├── random-royale.mjs # 大逃杀随机算法（大逃杀模式）
│   ├── apex.mjs          # 绝境算法（大逃杀模式）
│   ├── crucible.mjs      # 熔炉算法（歼灭模式）
│   ├── vortex.mjs        # 旋涡算法（歼灭模式）
│   ├── sovereign.mjs     # 统御算法（歼灭模式）
│   ├── echelon.mjs       # 雁阵算法（大逃杀模式）
│   ├── ark.mjs           # 方舟算法（大逃杀模式）
│   ├── bastion.mjs       # 堡垒算法（大逃杀模式）
│   ├── mcts.mjs          # 蒙特卡洛树搜索（标准模式）
│   ├── threat.mjs        # 威胁感知算法（标准模式）
│   ├── field.mjs         # 势场算法（标准模式）
│   ├── verdict.mjs       # 裁决线算法（标准模式）
│   ├── parallax.mjs      # 视差算法（标准模式）
│   ├── random-sim.mjs    # 同时随机算法（同时回合模式）
│   ├── random-fog.mjs    # 迷雾随机算法（迷雾+同时）
│   ├── fog-scout.mjs     # 迷雾侦察算法（迷雾模式）
│   ├── fog-lattice.mjs   # 雾格算法（迷雾模式；模型在 lib/fog-lattice/）
│   ├── fog-weaver.mjs    # 雾织算法（迷雾模式）
│   ├── veiled-objective.mjs # 帷筹算法（迷雾模式）
│   ├── mistgambit.mjs    # 雾弈算法（迷雾+同时）
│   ├── penumbra.mjs      # 半影算法（迷雾模式；概率信念+多情景束搜索）
│   ├── sonar.mjs         # 声呐算法（迷雾模式；模块在 lib/sonar/）
│   ├── dest-prob.mjs     # 落点概率算法（同时回合模式）
│   ├── kriegspiel.mjs    # 兵棋推演算法（同时回合模式）
│   ├── matrix-eq.mjs     # 矩阵均衡算法（同时回合模式）
│   ├── prism.mjs         # 棱镜算法（同时回合模式）
│   ├── tempo.mjs         # 时序掌控算法（同时回合模式）
│   ├── tempo-weave.mjs   # 经纬算法（同时回合模式）
│   ├── horizon.mjs       # 视界算法（同时回合模式）
│   └── README.md         # 算法开发指南
├── lib/                  # 共享工具库
│   ├── api-client.mjs    # REST API 客户端
│   ├── game-utils.mjs    # 游戏工具函数
│   ├── interfaces.mjs    # 算法接口适配器
│   ├── random-turn.mjs   # 轮流模式随机枚举（random / random-annihilation）
│   ├── royale-model.mjs # 大逃杀分步结算与轮界模型
│   ├── random-plan.mjs   # 计划模式随机枚举（random-sim / random-royale / random-fog）
│   ├── mistgambit/       # mistgambit 私有库（core / sim / belief / opponent / planner / sparring）
│   ├── sonar/            # sonar 私有库（board / config / sim / context / belief / policy / evaluate / search / learn）
│   ├── penumbra/         # penumbra 私有库（board / sim / belief / opponent / planner）
│   └── fog-lattice/      # fog-lattice 私有模型（index.mjs，复用 horizon 规则内核）
├── docs/                 # 算法文档
│   ├── ALGORITHMS_NOTES.md   # 本文件
│   ├── RELEASE_NOTES.md      # 版本发布记录
│   ├── algorithms/           # 单算法详细档案
│       ├── greedy.md
│       ├── random.md
│       ├── random-annihilation.md
│       ├── shrinkroll.md
│       ├── random-royale.md
│       ├── apex.md
│       ├── mcts.md
│       ├── threat.md
│       ├── field.md
│       ├── verdict.md
│       ├── random-sim.md
│       ├── dest-prob.md
│       ├── kriegspiel.md
│       ├── matrix-eq.md
│       ├── prism.md
│       ├── tempo.md
│       ├── tempo-weave.md
│       ├── horizon.md
│       ├── vortex.md
│       ├── crucible.md
│       ├── sovereign.md
│       ├── parallax.md
│       ├── echelon.md
│       ├── ark.md
│       ├── bastion.md
│       ├── random-fog.md
│       ├── fog-scout.md
│       ├── fog-lattice.md
│       ├── fog-weaver.md
│       ├── veiled-objective.md
│       ├── mistgambit.md
│       ├── penumbra.md
│       ├── sonar.md
│       └── veiled-objective.md
│   └── reports/              # 迷雾算法独立测试报告（5 份，不强制每算法都有）
│       ├── fog-lattice-report.md
│       ├── mistgambit-report.md
│       ├── penumbra-report.md
│       ├── sonar-report.md
│       └── veiled-objective-report.md
├── registry.mjs          # 算法注册表与 ALGORITHM_META
├── registry.d.mts        # 注册表 TypeScript 类型声明
└── runner.mjs            # 通用运行器
```

## sonar：声呐算法

`sonar` v1 仅参与 `fog`，大厅类型 `algo_sonar`，`playerCounts [2, 3]`，4.2.2 新增。入口 `builtin/sonar.mjs`，实现拆在 `lib/sonar/`（几何 / 结算镜像 / 信念 / 候选 / 评估 / 搜索 / 学习）。只消费服务端玩家投影：把残影、视野边界、公开补给与开局布阵汇成粒子化敌军信念（含成本口径的隐藏单位 accounting），交叉对手风格档案（attack / capture / defend，按观测在线学习）得到情景，在每个情景里用引擎结算镜像推演**整轮队列**做束搜索，以「终局裁决分差投影 + 兵种效用 + 攻城潜力 + 威胁价值 − 暴露风险」为价值做风险调整；所有权重从地图 `adjudicationWeights` 读取。每次 decide 内部预算 48/60 ms（硬上限 100 ms）。对战、性能与已知短板（`dual-lanes`）见 [单算法档案](algorithms/sonar.md) 与 [测试报告](reports/sonar-report.md)。

**验证（当前快照，2026-12-30）**：`script/sonar-arena.mjs` 真实引擎 + 服务端同口径投影，每图 100 局、座位轮换：2 人图池对 `fog-scout` 88.6% [85.5–91.1]、对 `random-fog` 100%、对三个针对性反制对手 91–100%；3 人 `fog-crossing` / `standoff` 对两个 `fog-scout` 分别 79.8% / 78.0%；全部 0 非法、0 未完赛。单线程逐次 decide max 61.8 ms，4 并发 p99 ≤ 69 ms。单测 33 例 + 注册表 1 例。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 1524、胜率 48.9%、平均决策 8.68 ms。

## fog-scout：迷雾侦察算法

`fog-scout` v1 仅参与 `fog`，大厅类型 `algo_fog-scout`，`playerCounts [2, 3]`。单文件零导入实现（`builtin/fog-scout.mjs`，策略接口 `decide`），**独立设计**：只消费服务端玩家投影（己方单位 + 视野内敌军、`fog.revealed` / `fog.lastSeen`、公开地形/总部/据点/补给）与自己的计划队列，不读 `visibleCells` 逐格计数、全量单位、观战接口、对手队列、随机数状态或地图身份。核心是五类候选统一评分、`coverageGain` 侦察收益、座位局部坐标系 tie-break 与短期撞格记忆；完整参数、验证与限制见 [单算法档案](algorithms/fog-scout.md)。

**验证（开发期数据，非竞技场强度）**：2026-11-20 真实引擎自对局 480 局（`script/fog-selfplay.mjs`，4 种子 × 两图各 60 局）零非法、零未完赛；`fog-crossing` 三座 240 局 31.3% / 34.2% / 34.6%，`fog-harbor` 240 局决胜局 49.3% / 50.7%（11 平）。单测 16 例（10 + 4 + 2）。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 1288、胜率 28.4%（239W/599L/2D）、平均决策 1.98 ms；以 `/arena.html` 为准。

## random-fog：迷雾随机算法

`random-fog` v1 仅参与 `fog`，大厅类型 `algo_random-fog`，`playerCounts [2, 3]`，4.2.0 新增。入口 `builtin/random-fog.mjs`，复用共享 `lib/random-plan.mjs`，只多做一件事：把 `fog.lastSeen` 残影格与可见敌军 / 敌方总部一起纳入随机瞄准点（残影不是目标，只有格是合法盲射点）。只消费服务端玩家投影；非 fog 局盲射候选恒空，random-sim / random-royale 行为不变。完整决策与使用见 [单算法档案](algorithms/random-fog.md)。

**验证**：`tests/algorithms/random-fog.test.ts` 覆盖残影盲射、过期 / 己方 / 揭雾过滤、隐藏单位不可瞄准、真实 `fog-harbor` 整轮入队零拒绝；`tests/rl/local-worker.test.ts` 覆盖 fog decide 通道按座位投影。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 512、胜率 0%（0W/840L）、平均决策 1.20 ms，作为随机基线。

## fog-lattice：雾格算法

`fog-lattice` v1 仅参与 `fog`，大厅类型 `algo_fog-lattice`，`playerCounts [2, 3]`，4.2.7 新增。入口 `builtin/fog-lattice.mjs`，私有模型在 `lib/fog-lattice/index.mjs`：把残影按一轮保留规则扩散成概率格，按行动点展开束宽 7 的整轮计划搜索，再用 4 个敌方情景（当前可见 / 残影众数 / 前压 / 无残影）调用 `horizon` 的同步结算内核重排整轮计划；软截止 48ms，只消费玩家投影，不按地图名分支。完整架构、参数与限制见 [单算法档案](algorithms/fog-lattice.md) 与 [测试报告](reports/fog-lattice-report.md)。

**验证**：`tests/algorithms/fog-lattice.test.ts` 覆盖接口守卫、只读投影源码断言、隐藏单位无关性、真实引擎 2 人 / 3 人整轮与整局零非法、性能 < 100ms。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 2206、胜率 95.8%（805W/33L/2D）、平均决策 1.61 ms；以 `/arena.html` 为准。

## veiled-objective：帷筹算法

`veiled-objective` v1 仅参与 `fog`，大厅类型 `algo_veiled-objective`，`playerCounts [2, 3]`。单文件零导入实现（`builtin/veiled-objective.mjs`，策略接口 `decide`），**独立设计**：只消费服务端玩家投影，核心是残影信念扩散、整轮前缀投影联合校验与裁决口径（HQ 伤害×5、据点流量 0.7）反推评分、低视野门控攻防与座位局部坐标系等变 tie-break；完整参数、验证与限制见 [单算法档案](algorithms/veiled-objective.md)。

**当前快照（2026-12-30，4.2.3 真实引擎，`script/fog-arena.mts`，种子基 70000 / 90000，逐局换座）**：对 `fog-scout` 180/240（75.0%，95% CI 69.2–80.1%）、对 `random-fog` 240/240、对 6 种自定义策略画像 217/300（72.3%）；合计 751/1020（73.6%，95% CI 70.8–76.2%），0 非法动作，单次决策最大 12.00ms。短板为 `trench-run` fog 27.5%、三人第三方威胁建模；完整逐图数据、失败案例与未运行项见 [测试报告](reports/veiled-objective-report.md)。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 1328、胜率 31.9%、平均决策 2.02 ms。

## fog-weaver：雾织算法

`fog-weaver` v1 仅参与 `fog`，大厅类型 `algo_fog-weaver`，`playerCounts [2, 3]`，4.2.4 新增。单文件零导入实现（`builtin/fog-weaver.mjs`，策略接口 `decide`），**独立设计**：只消费服务端玩家投影，核心是残影概率位置信念集、按 `(gameId, owner)` 隔离的短期对手行为偏好、HQ / 据点 / 压力风险情景、可见攻击 / 残影盲射 / 治疗 / 移动 / 部署候选与剩余行动点束搜索（软预算默认 68ms，到达截止时间提前提交）；完整参数、验证与限制见 [单算法档案](algorithms/fog-weaver.md)。

**验证（2026-12-30，Node 24.16 真实引擎）**：13 例独立回归与 8 组真实引擎地图矩阵 smoke（`fog-harbor` / `fog-paths` / `fog-crossing` / `trench-run` / `dual-lanes` 与 `standoff` 2 / 3 / 6 人）全过、0 非法动作；六人 / 40 可见敌军合成压力 120 次采样 p50 52.4ms、p95 56.7ms、p99 60.7ms、max 68.1ms（合成 fixture）。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 1461、胜率 43.2%、平均决策 7.15 ms。

## mistgambit：雾弈算法

`mistgambit` v1 仅参与 `fog`，大厅类型 `algo_mistgambit`，`playerCounts [2, 3]`，4.2.5 新增。入口 `builtin/mistgambit.mjs`，私有模块拆在 `lib/mistgambit/{core,sim,belief,opponent,planner}.mjs`，另有不注册进大厅的陪练画像 `lib/mistgambit/sparring.mjs`。只消费服务端玩家投影：残影/轨迹概率信念、经济推断的未观测敌军、6 类对手画像与画像感知多情景、逐条镜像同步结算的整轮联合束搜索、HQ 击杀竞速与风险调整；默认 72ms 软预算。完整参数、验证与限制见 [单算法档案](algorithms/mistgambit.md) 与 [测试报告](reports/mistgambit-report.md)。

**验证（2026-12-30，Node 24.16）**：新增 `tests/algorithms/mistgambit.test.ts`、`mistgambit-simulator.test.ts`、`mistgambit-selfplay.test.ts` 共 26 例；`script/fog-arena.mjs` 跨算法对拍对 `fog-scout` 160 局 155 胜、对 `random-fog` 96 局全胜、对 9 种陪练画像 144 局 135 胜，全部 0 非法、0 未完赛；`script/mistgambit-bench.mjs` 6738 次决策最大 56.0ms、0 次 ≥100ms。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 1979、胜率 84.4%、平均决策 5.40 ms。

## penumbra：半影算法

`penumbra` v1 仅参与 `fog`，大厅类型 `algo_penumbra`，注册参与者 id `algo_penumbra@v1`，`playerCounts [2, 3, 6]`，4.2.6 新增。模块位于 `algorithms/builtin/penumbra.mjs` 与 `algorithms/lib/penumbra/`，**独立新写**，只消费服务端投影给本人的视图与 `ctx.owner`（不读隐藏单位、对手队列、随机数状态、token 或事件序号差值，也不用 `Math.random` / `Date.now`）。核心为：残影扩散、公开出生槽绑定、补给账本守恒幽灵、视野外据点驻守先验、刚占点规则演绎、撞格记忆与 HQ 受袭隐形攻击者后验统一建成概率信念；公开行为估计 6 策略 softmax 对手模型；在逐值对拍真实引擎的分步同步镜像上做多情景整轮联合规划与独立验证情景复核，并通过入队合法性镜像校验确保 0 非法。完整设计与参数见 [单算法档案](algorithms/penumbra.md)。

**验证（2026-12-31，Node 24.16 / Windows x64）**：新增 6 个测试文件 34 例全过；纯默认参数离线实测合计 5,206 局，主矩阵 13 批 4,206 局 0 非法 / 0 未完赛 / 0 异常；2p 对 `random-fog` 100%、对 `fog-scout` 99.8%（499/500），对 8 个强原型 44.0%–81.5%；3p 对双基线 88.1%；6p 强原型混战 10.0% / 16.7% 为已知短板。独立串行 5,980 次 decide 墙钟 max 69.18ms、官方 worker 4,927 次 decide max 71.31ms（均 ≤100ms）。完整报告与复现命令见 [penumbra-report.md](reports/penumbra-report.md)。4.2.8 竞技场迷雾榜（每算法 840 局）：评分 1701、胜率 65.1%、平均决策 6.68 ms。

## echelon：雁阵算法

`echelon` v1 仅参与 `royale`，大厅类型为 `algo_echelon`，竞技场参与者为 `algo_echelon@v1`。单文件实现（`builtin/echelon.mjs`，策略接口 `decide`），不调用其他算法，也不读取地图名称、对手隐藏队列或随机数状态；规则参数（形状/射程/锁定/attacksPerUnit/炮火时刻表/据点收入/裁决权重）全部从对局 config 与公开事件流读取，对未来新增 royale 地图无需改动。

核心机制五件套（完整推导、参数表与校准过程见 [单算法档案](algorithms/echelon.md)）：

- **逐拍贪心剧本**：同时回合队列下标即行动点，前缀即已定剧本；每次 decide 从 `plan.myQueue` 镜像重放投影（站位/地形/攻击次数/已花补给/各步目的格/已打出的期望伤害/已排治疗量），在下一拍上取边际效用最高的动作。被拒动作不改变状态——模块内「轮次 + 队列长度 + 上次发射指纹」记忆识别重问并轮换次优候选。
- **敌军落点扩散预报**：停留 + 一跳 BFS 扩散 + 双跳扩散的三分量落点分布，按「危险中向外疏散 / 接火原地开火 / 上轮移过的躲避者逃离威胁」三个可观察事实分档修正。
- **精确战斗算术**：均匀方差解析击杀概率；锁定按逃逸面建模；前缀期望伤害累计进目标有效血量（集火涌现）；单次命中按击杀进度计价（残血更值钱）；斩杀最后一单位一票支配。
- **炮火圈生存调度**：本轮边界挨炮格 = 当前危险格 ∪（下轮缩圈的）预警格，疏散效用压倒多数动作；部署/治疗全镜像引擎危险区口径；驻屯半径按全军机动能力前瞻未来安全圈，缩圈前就启动行军。
- **爆破距离场开路**：以圈心为源的 Dijkstra（共享 blocker 邻居的 plain 格对之间连"爆破传送"边）牵引全军穿墙，重装拆"拆掉后显著缩短场值"的墙——snowflake 的凹地/花心全靠它进入。

评估（headless 对拍，计划模式专用 harness `script/horizon-arena.mts`，已泛化支持 royale 地图）：

```bash
npx tsx script/horizon-arena.mts --a echelon --b random-royale --map snowflake --games 30 --quiet
npx tsx script/horizon-arena.mts --a echelon --b random-royale --map narrow-road --games 20 --quiet
npx tsx script/horizon-arena.mts --a echelon --b random-royale --map snowflake --players 3 --games 6 --quiet
```

**当前快照（2026-10-29，3.8.16 真实引擎，vs `random-royale`、逐局交换座位）**：snowflake 2P **30:0**、narrow-road 2P **19:1**、snowflake 3P 1v2 **6:0**；镜像自博弈 snowflake 3:5/4 平（平局为规则允许的规避对峙，round_guard 兜底）、narrow-road 6:6 全部正常终局；全部对局 echelon 席位 **0 非法动作**；决策耗时单轮 p50 2.4–15.8ms、max 39.9ms。

**已知限制**：镜像规避对峙可能拖到轮次守卫（等速追逃固有性质）；单拍贪心无跨回合联合推演；预报权重手工标定、未在线拟合；多人局只有 3P 1v2 强度数据。详见 [档案](algorithms/echelon.md)。

## apex：绝境算法

`apex` v1 仅参与 `royale`，大厅类型为 `algo_apex`，竞技场参与者为 `algo_apex@v1`。实现分为 `builtin/apex.mjs`（策略）与 `lib/royale-model.mjs`（规则模型），不调用其他算法，也不读取地图名称、对手隐藏计划或随机数状态。核心参数表、终局估值设计与逐类动作生成见 [单算法档案](algorithms/apex.md)。

- **逃生与建军**：从地图地形和炮火配置计算未来六轮安全区的距离场；有重装时对障碍计入开路代价，连续障碍也能逐步爆破，但实际移动仍严格走平地。火力、射程、机动与治疗共同计价，后备兵力按行动点和未来安全区容量指数递减、站位风险较慢递减，避免过量建军挤占撤离机会；单兵净值平滑映射为非负值，避免把敌方残兵直接算成负资产。
- **同时博弈**：均衡推进、进攻与原地开火三类对手情境；按行动点展开束搜索，兼顾平均收益与最差情境；双人局对候选计划增加针对性回应校验。公开事件显示相同单位连续两轮同拍互撞时，轮换暂缓冲突移动，减少连续同拍互撞；不假定对手一定配合。规则模型处理冲突、失败连锁、锁定/范围攻击、治疗、全灭和下一轮炮伤。
- **公开接口**：整轮计划缓存按局面与己方队列对账；撤回、重排、外部插入动作或被拒时重算。配置、地形、资源、单位变化会使缓存失效。
- **计算预算**：`APEX_TIME_MS` 默认 750 毫秒（搜索软预算，建模及计划补全可超出），`APEX_BEAM` 默认 4，`APEX_NODES` 默认 1600；限制分别为 5000 毫秒、12、20000。无外部包依赖，不需训练或 GPU。

真实引擎本地评估不写竞技场历史，未自然结束的对局单列 `unresolved`，不折算成胜利：

```bash
npx tsx script/apex-arena.mts --maps snowflake,narrow-road --games 30 --opponent random-royale --seed 20261030
npx tsx script/apex-arena.mts --maps snowflake,narrow-road --games 30 --opponent sentinel --seed 20261030
npx tsx script/apex-arena.mts --maps random --games 30 --opponent sentinel --seed 20261101
npx tsx script/apex-arena.mts --maps random --games 30 --opponent random-royale --seed 20261101
npx tsx script/apex-arena.mts --maps snowflake --games 3 --players 3 --opponent self --seed 20261031
npx tsx script/apex-arena.mts --maps snowflake --games 2 --players 6 --opponent self --seed 20261031
```

`--maps` 接受已注册的大逃杀地图 ID 或 `random`；后者调用项目随机地图生成器，全部参数采用默认随机范围、模式为大逃杀且无回合上限。每 `players` 局共用地图/开局种子并轮换席位，种子递增 7919；双人 30 局即 15 张种子图各换座两局。JSON 包含引擎版本、执行日期、Node 版本、预算环境变量、逐局结果与延迟；软时间预算会使不同机器的搜索截断点存在差异。

**当前快照（2026-10-28，3.8.14 真实引擎，`script/apex-arena.mts`，Node 24.16.0，默认预算）**：固定图种子基 `20261030`；未参与调参的随机图种子基 `20261101`，15 张图各换座两局；全部上限 80 轮。决策耗时包含缓存续吐及提交调用，单位毫秒：

| 图池 | 对手 | 局数 | 胜 | 负 | 平 | 未结束 | p95 / 最大耗时 |
|---|---|---:|---:|---:|---:|---:|---:|
| snowflake | random-royale | 30 | 30 | 0 | 0 | 0 | 279 / 399 |
| narrow-road | random-royale | 30 | 30 | 0 | 0 | 0 | 39 / 71 |
| snowflake | sentinel | 30 | 30 | 0 | 0 | 0 | 299 / 451 |
| narrow-road | sentinel | 30 | 30 | 0 | 0 | 0 | 28 / 57 |
| 随机图 15 张 | random-royale | 30 | 30 | 0 | 0 | 0 | 104 / 284 |
| 随机图 15 张 | sentinel | 30 | 29 | 0 | 1 | 0 | 121 / 229 |

双人合计 **179 胜、0 负、1 平、0 未结束、0 非法入队**；唯一平局为随机种子 `20276939` 的 A 席，第 16 轮同归于尽。结算期仍存在碰撞、目标逃离及失败连锁，不能把“零非法入队”理解成“所有动作都成功”。原始本地 JSON 位于 `temp/apex-calibration/release-{random,sentinel,unseen-random,unseen-sentinel}.json`，该目录不入库，可用上述命令重跑。

**多人及强度边界**：`snowflake`、种子 `20261031` 的六人自博弈 2 局均在第 17 轮完赛，三人自博弈 3 局均到 80 轮仍未结束；所有席位零非法入队，最大决策耗时 634 毫秒。同种子自博弈轮换的是统计席位，不代表独立开局或对外胜率；三人残局僵持尚未解决。开发回归种子 `20316464` 的 A 席对 `sentinel` 仍有败局，因此最终样本零负不等于不存在可击败它的局面。

`sentinel` 是评估脚本内独立启发式压力对手，不是注册算法。随机新图样本每图只有两局，不满足逐图 30 局的稳定选型口径；它与多人、规则对拍、扰动配置回归用于发现过拟合，不能证明对所有未来地图或算法必胜。期望伤害模型不能完全覆盖随机伤害的尾部风险；模型不模拟事件、计分历史或逆风补给（`comebackSupply`），此类自定义配置的强度需额外验证。完整已知限制与优化方向见 [档案](algorithms/apex.md)。

## vortex：旋涡算法

`vortex` v1 仅参与 `annihilation`，大厅类型为 `algo_vortex`，竞技场参与者为 `algo_vortex@v1`。单文件实现（`builtin/vortex.mjs`，策略接口 `decide`），不调用其他算法，也不读取地图名称、对手隐藏信息或随机数状态。

- **炮火收缩圈预判**：按引擎公式复算 round+1 的安全半径（`shrinkCount = ⌊(r−startRound)/intervalRounds⌋+1`，`safeRadius = max(minimumSafeRadius, radius − shrinkCount)`），把「本轮结束时站位是否在下轮危险圈内」作为位置效用主项——引擎在轮界先 `roundNumber++` 再结算满额炮伤，按 round+1 校验才与真实结算对齐。疏散出圈计正收益、走进下轮危险圈重罚；`hp ≤ 炮伤` 且无法撤离的「注定单位」豁免疏散惩罚并转为免费输出（白给动作加奖励，不再浪费动作治疗或保护）。
- **威胁图与稳杀集火**：对每个存活敌军预计算 immediate（原地射程环）与 future（BFS 可达格再展开的射程环，×0.7 折扣）两组格子集合，同格预期承伤取各敌军最大值。攻击效用 = 期望伤害 + 稳杀奖励（平均伤害够杀全额计、方差可能不够按 0.6 折扣）− 反击风险（攻击后还有一次免费移动可撤离时打折）。
- **裁定口径反推**：armyValue ×2、killValue ×0.5、补给/占领/HQ 伤害权重为 0 ⇒ 保存血量比拿击杀值钱（2 : 0.5）、囤补给是纯浪费（激进补员尽快折算成兵力）、对方总部击杀直接终局（压倒一切的效用项）。
- **统一效用尺度**：1 点期望伤害/血量 ≈ 6 效用，治疗/威胁/疏散/抢点/推进按此校准；每步从攻击/治疗/移动/部署/爆破候选中选全局效用最高者，返回 `null` 结束回合。核心参数表与逐类动作的合法性镜像见 [单算法档案](algorithms/vortex.md)。

评估（headless strict 对拍，直接驱动真实引擎、逐动作审计合法性）：

```bash
npx tsx script/algorithm-arena.mjs --a vortex --b random-annihilation --games 20 --map artillery-zone --strict
npx tsx script/algorithm-arena.mjs --a vortex --b random-annihilation --games 20 --map trench-run --strict
```

**当前快照（2026-10-29，3.8.13 真实引擎，`script/algorithm-arena.mjs --strict` headless 自博弈，vs `random-annihilation` 各 20 局、先手后手各半）**：

| 图 | 战绩 | 均分 | 动作/局 deploy / move / attack / heal | 非法动作 | p50 / p95 / max 耗时 |
|---|---|---|---|---:|---|
| artillery-zone | 20:0 | 1161 vs 7 | 8.1 / 32.7 / 15.0 / 1.2 | 0 | 0.12 / 2.03 / 8.4 ms |
| trench-run | 20:0 | 953 vs 6 | 8.4 / 37.1 / 11.6 / 0.5（另有爆破 0.7） | 0 | 0.08 / 1.32 / 4.0 ms |

两图 40 局全部 `last_player_standing` 终局，vortex 席位合计 4816 次决策全部被引擎接受；先手后手 10:10 全胜。竞技场榜单（2026-10-29）vortex rating **1155**、192 局 48 胜 144 负（25.0%）；3.8.13 发布时口径为 rating 1882 ±59（40W/0L，当时榜上只有随机基线），随后加入 crucible / sovereign 后重算，两套数字不可混用。排查 strict 初报 119 次非法动作时确认 headless `snapshot()` 缺 `game.artillery` 字段（线上透传、headless 未透），已修复 harness——算法侧镜像无误。

**已知限制**：单步贪心无前瞻；权重按歼灭裁定口径标定、标准模式未评估；收缩圈公式镜像依赖 `config.annihilation.artillery` 配置、royale 未适配；对拍样本均为 2 席位。完整清单与优化方向见 [档案](algorithms/vortex.md)。

## crucible：熔炉算法

`crucible` v1 仅参与 `annihilation`，大厅类型为 `algo_crucible`，竞技场参与者为 `algo_crucible@v1`。单文件自包含实现（`builtin/crucible.mjs`，策略接口 `decide`），**独立设计**：策略全部由歼灭规则推导（单向战斗、击杀计价、炮火无归属、AP 按激活计费），不参考、不调用、不借鉴仓库内其他算法，不读地图名称、对手隐藏信息或随机数状态。核心参数、合法性镜像与逐类评估见 [单算法档案](algorithms/crucible.md)。

- **整回合束搜索**：轻量镜像棋盘上模拟整回合激活序列（束宽 7、深度 ≤8、每单位 4 目的地、部署 6 候选、节点候选 ≤18），移动即时改占据、击杀腾格、部署免费补刀，与引擎即时执行语义一致；空激活剔除不耗 AP。
- **对抗性评估**：敌方"移动 BFS + 射程环"可达投影 + 贪心斩杀分配估计下回合己方损失（全扣），我方威慑 ×0.45；军力/击杀按本局 `adjudicationWeights` 实时计价；每个单位沿缩圈时间线做向心逃逸推演（h≤5），不可避免圈伤折分（己方全扣、敌方 ×0.85）。
- **泛化设计**：一切参数取自本局 config 与单位实例；`controlPoint` 权重非零的随机图自动计入持有分；零初始单位图首回合强制部署（`evaluate` 先判己方全灭的回归点）；消耗战图的治疗价值由圈伤推演自然体现（专门的支援兵启发式试验后否决，见下）。
- **计划缓存**：回合级队列按 `(gameId, seat)` 隔离，逐动作对真实状态校验续吐，不合法即丢弃/重规划；部署补刀按落点解析服务器分配的真实单位 id。

评估（真实引擎进程内 harness `script/crucible-arena.mts`，成对换座、不写竞技场历史；固定图种子基 `20261029`，随机图种子基 `90210`，每图换座两局）：

```bash
npx tsx script/crucible-arena.mts --opp shrinkroll --games 40 --maps artillery-zone,trench-run
npx tsx script/crucible-arena.mts --opp vortex --games 40 --maps artillery-zone,trench-run
npx tsx script/crucible-arena.mts --opp shrinkroll --games 0 --random 10 --seed 90210
```

**当前快照（2026-10-29，3.8.15 真实引擎，`script/crucible-arena.mts`，Node 24.18.0）**：

| 图池 | 对手 | 局数 | 胜 | 负 | 平 | 非法动作 |
|---|---|---:|---:|---:|---:|---:|
| artillery-zone + trench-run（各 40） | vortex | 80 | 80 | 0 | 0 | 0 |
| artillery-zone + trench-run（各 40） | shrinkroll | 80 | 75 | 5 | 0 | 0 |
| 随机新图 10 张（种子基 90210） | vortex | 22 | 21 | 1 | 0 | 0 |
| 随机新图 10 张（种子基 90210） | shrinkroll | 22 | 20 | 2 | 0 | 0 |
| artillery-zone + trench-run（各 60） | random-annihilation | 120 | 120 | 0 | 0 | 0 |
| 随机新图 10 张（种子基 20261029） | random-annihilation | 22 | 22 | 0 | 0 | 0 |

合计 **346 局 338 胜 8 负、零非法动作**；对 shrinkroll 的 5 负全在 trench-run 第 16–18 轮消耗战残局（artillery-zone 40:0）。未写入竞技场历史。

**调参教训（已回退）**：针对 trench-run 全图消耗战试验过"提前部署支援兵"（先放宽到未来半径 ≤1，后收紧到仅 `minimumSafeRadius === 0`）并加治疗 ×1.5、终局补员 +20，同口径标定**全部变差**（vs shrinkroll 固定图 75:5 → 65:15 / 67:13、随机图 20:2 → 17:5），最终回退为通用支援条件。规则级建模（圈伤推演 + 治疗估值）已覆盖消耗战，额外启发式反而过拟合。

**已知限制**：期望伤害按均值（方差尾部未卷积）；对抗回推假设贪心集火；圈伤逃逸为贪心向心近似；固定束宽在 6-8 人混战覆盖受限；随机新图每图仅两局，不满足逐图 30 局稳定选型口径，不能证明对所有未来地图/算法必胜。完整清单与优化方向见 [档案](algorithms/crucible.md)。

## sovereign：统御算法

`sovereign` v1 仅参与 `annihilation`，大厅类型为 `algo_sovereign`，竞技场参与者为 `algo_sovereign@v1`。单文件零导入实现（`builtin/sovereign.mjs`，策略接口 `decide`），**独立设计**：只依据歼灭规则、引擎行为与公开接口推导，不读取、不导入、不调用仓库内其他算法或策略辅助实现，现有算法仅作为黑盒对手运行；不按地图名、对手名或实体 id 分支。完整原理、参数与逐项限制见 [单算法档案](algorithms/sovereign.md)。

- **概率齐射竞价**：`damageDistribution` 按引擎公式枚举全部方差结果，`convolve` 在剩余血量处截断；对同一目标组合 2–4 个单位（联合击杀概率 ≥0.65）竞价期望伤害、击杀分与反击减免，只执行首动作并按真实状态重算。
- **多轮炮火逃逸**：安全半径按配置实时推导；最多前瞻 6 轮，沿相邻平地做至多 `moveRange` 步的 min-plus 松弛，逐轮乘 0.92 折扣并叠加圈外满额炮伤，再折成军力价值与死亡惩罚。
- **协同让行与开路**：以最终安全区的 Dijkstra 距离场衡量"让开占位后友军可达距离是否缩短"；重装按允许 blocker 代价 3 通过的爆破距离场选墙，支持移动后同激活爆破，也支持行动点耗尽后的免费爆破。
- **本局经济**：据点收入、可部署窗口、部署折扣、补给权重与终局折现全部取自 config 与裁决快照；低质量兵种的"攒钱"只是软扣分，空场补员另有保底，不会硬性禁止增援。
- **确定性**：不使用随机数；同一公开快照给出同一动作，重命名实体/地图/座位不改变动作语义。

评估（真实引擎进程内 harness `script/sovereign-arena.mts`，成对共享战斗种子并换座，不写竞技场历史）：

```bash
npx tsx script/sovereign-arena.mts --games 20 --seed 215501
npx tsx script/sovereign-arena.mts --games 2 --random-maps 10 --seed 832041
npx tsx script/sovereign-arena.mts --players 3 --games 6 --seed 312901
npx tsx script/sovereign-arena.mts --players 6 --games 6 --seed 610101
```

**当前快照（2026-10-29，3.8.17 真实引擎，随机图生成器 v1，各算法 v1，Node 24.18.0）**：

| 图池 | 对手 | 局数 | 胜 | 负 | 平 | 非法动作 |
|---|---|---:|---:|---:|---:|---:|
| artillery-zone + trench-run（每对手每图 20） | random-annihilation | 40 | 40 | 0 | 0 | 0 |
| artillery-zone + trench-run（每对手每图 20） | shrinkroll | 40 | 37 | 3 | 0 | 0 |
| artillery-zone + trench-run（每对手每图 20） | vortex | 40 | 40 | 0 | 0 | 0 |
| artillery-zone + trench-run（每对手每图 20） | crucible | 40 | 30 | 10 | 0 | 0 |
| 随机新图 10 张（每图每对手 2） | random-annihilation | 20 | 20 | 0 | 0 | 0 |
| 随机新图 10 张（每图每对手 2） | shrinkroll | 20 | 18 | 2 | 0 | 0 |
| 随机新图 10 张（每图每对手 2） | vortex | 20 | 18 | 2 | 0 | 0 |
| 随机新图 10 张（每图每对手 2） | crucible | 20 | 8 | 12 | 0 | 0 |

双人合计 **256 局（含随机图批次附带的 16 局静态图，14 胜 2 负）225 胜 31 负、零非法动作**；另跑 3 人与 6 人 `artillery-zone` 各 24 局，分别为 18:6 与 11:13，全部完赛。四批合计 **304 局 254 胜 50 负、0 平局、0 未完成、0 非法动作、0 运行异常**。多人局其他席位各自运行同一对手算法，不是联盟；混战胜率不能与双人胜率直接比较。调参阶段的旧种子战绩不计入本表。

**强度边界**：随机新图上对 crucible 仅 8:12，六人局对 shrinkroll / crucible 各 0:6，并未全面压制现有算法；随机图每图每对手仅 2 局，不满足逐图 30 局稳定选型口径。完整已知限制（齐射只执行首动作、反击概率启发式、火力与炮伤未联合卷积、逃逸路径忽略占位等）与优化方向见 [档案](algorithms/sovereign.md)。

## parallax：视差算法

`parallax` v1 仅参与 `standard`，大厅类型为 `algo_parallax`，竞技场参与者为 `algo_parallax@v1`。单文件零导入实现（`builtin/parallax.mjs`，策略接口 `decide`），**独立设计**：只依据标准模式规则、引擎行为与公开状态推导，不读取、不导入、不调用仓库内其他算法或策略辅助实现，现有算法仅作为黑盒对手；不按地图名、对手名或实体 id 分支。完整原理、参数、约束与逐项限制见 [单算法档案](algorithms/parallax.md)。

- **单位完整激活宏动作**：移动、移动+攻击、攻击+移动、移动+治疗、治疗+移动、移动/先手爆破、斩杀后进入腾空格、部署+攻击/治疗，按整次激活组合竞价，避免逐动作贪心。
- **整回合束搜索**：平衡根宽 6、攻城根宽 1，深度随剩余行动点与未完成激活数增长；扩展要求严格正增益，首动作去重并设配额。
- **风险与回应**：逐单位/总部估计即时与下一步承伤，总部风险四次方放大并计算 2.5 回合围城压力；计划分别接受“平衡”和“压总部”两种假想回应（高伤害分支）检验，取最差情形。
- **终局边界**：有限局最后一回合、最后一个席位时，先模拟结束回合的占点、持有统计与裁决，再比较真实分差；无限局远目标用有理折扣保留梯度，不做 10 轮硬截断。
- **本局参数**：地形覆盖与空洞、破障距离场、兵种数值、据点收入/折扣/维修、行动点、伤害/治疗方差、`maxTurns: null`、回流补给与裁决权重全部实时读取；军力舍入严格复刻引擎。
- **确定性**：不使用随机数，不读取 `rngState`/token，不修改传入快照。

评估（真实引擎进程内 harness `script/parallax-arena.mts`，同图同种子成对换座，不写竞技场历史）：

```bash
npx tsx script/parallax-arena.mts --opponents verdict,greedy,random,mcts,threat,field \
  --maps default,breach,dual-lanes,danger-close --games 2 --seed-base 920731
npx tsx script/parallax-arena.mts --opponents verdict,threat --maps random \
  --games 4 --seed-base 510947 --random-preset challenge
npx tsx script/parallax-arena.mts --opponents verdict --maps multiplayer-ring \
  --players 3 --games 2 --seed-base 731017
```

**当前快照（2026-10-29，3.8.18 真实引擎，各算法 v1）**：共 **70 局 58 胜 10 负 0 平、另 2 局强制截断**，零非法动作、异常或未完成局。四张常规双人图 **45:3**；随机挑战 **8:0**；环形/漩涡双人 **4:2（另 2 截断）**；3/6/8 人自由混战 **1:5**。决策 p50 19–1008 ms、p95 98–2573 ms、最大 3744 ms（6 人局，含并行负载）。完整表格、种子与复现命令见 [档案](algorithms/parallax.md)。

**强度边界**：多人混战仅 1:5，环形图 3 人与 6 人各 2 局全负，尚未达到标准模式全部地图与人数下的全面压制；随机挑战只覆盖两张配置，不是独立留出大样本。已知限制包括多人风险建模薄弱、对手回应只模拟一层、伤害分支用均值/高值抽样而非完整分布、无限大地图无全局最优保证、6 人局延迟接近秒级。开发与中断批次不计入上表。

## ark：方舟算法

`ark` v1 仅参与 `royale`，大厅类型为 `algo_ark`，竞技场参与者为 `algo_ark@v1`。单文件零导入实现（`builtin/ark.mjs`，策略接口 `decide`），**独立设计**：只依据大逃杀规则、引擎行为与公开投影推导，不读取、不导入、不调用仓库内其他算法或策略辅助实现，现有算法仅作为黑盒对手；不按地图名、对手名或实体 id 分支。完整原理、参数、约束与逐项限制见 [单算法档案](algorithms/ark.md)。

- **安全格容量分配**：把可移动友军与可落脚平地建成二分图，用 Hungarian 最小费用匹配分配互不相同的避难位置；费用含地形行军距离、最小安全半径外暴露、接敌风险、可射击位奖励与未来炮火，满图时用私有 dummy 泊位保持可行。允许当前友军互换目标格，但不协同结算顺序。
- **队列前缀投影**：复制公开棋盘，叠加 `terrainCells` 覆盖，按己方队列投影移动、爆破、部署、攻击期望伤害与治疗；攻击预留期望伤害但不提前释放敌军占位；治疗在支援者或覆盖区任一格处于炮火区时整次失效。
- **逐行动点竞价**：枚举攻击、治疗、爆破、移动、部署及“攻击→移动 / 移动→攻击 / 移动→治疗 / 移动→爆破”两动作组合，按 `收益 / 行动点^0.85` 选首动作；每次入队后重新计算，不跨局缓存。
- **伤害与威胁**：离散均匀伤害用常数时间闭式求期望与击杀概率（支持非整数与超大方差）；来敌威胁按席位取最高 `actionsPerTurn` 个求和，可靠性按目标逃生格与队列拍位衰减。
- **缩圈增援**：只从己方、`canDeploy !== false` 的据点向相邻安全平地部署；零兵力首步优先部署，常规增援按射程/机动准备、兵力容量、支援重复度、风险、炮火与全军疏散负担竞价；折扣封顶到 0。
- **确定性**：不使用随机数，不读 `rngState`/token/对手队列，不修改传入快照。

评估（真实引擎进程内 harness `script/horizon-arena.mts`，同图同种子成对换座，不写竞技场历史）：

```bash
# 双人两图，每图每对手 8 局
for opponent in random-royale echelon apex; do
  for map in narrow-road snowflake; do
    node --import tsx script/horizon-arena.mts --a ark --b "$opponent" \
      --map "$map" --players 2 --games 8 --seed-base 291903 \
      --out "temp/ark-arena/recheck-${map}-${opponent}.jsonl"
  done
done
# 雪花 3 人 3 局；6 人 random/echelon 各 6 局、apex 2 局
node --import tsx script/horizon-arena.mts --a ark --b random-royale \
  --map snowflake --players 3 --games 3 --seed-base 391903 \
  --out temp/ark-arena/recheck-ffa3-random.jsonl
```

**当前快照（2026-10-29，3.8.19 真实引擎，各算法 v1，共 71 局）**：对 `random-royale` **25:0:0**、对 `echelon` **25:0:0**，对 `apex` **7:9:5**，合计 **57 胜 9 负 5 平**；66 局最后存活、5 局同归于尽，双方 **0 非法入队、0 轮次守卫截断**。狭路对 apex 的四组为确定性重复轨迹，不是四份独立证据；雪花双人 2:6、三人 0:3 是对强对手的明显短板。决策最大单次 110.6ms、最大单轮累计 425.7ms（与其他评估并发，不作性能基准）。原始 JSONL 只在本地 gitignored `temp/ark-arena/`，未写入正式榜单。

**强度边界**：只投影己方队列，不是同时结算搜索，结算期仍有占位 130 次与到达冲突 37 次；威胁与命中可靠性是启发式，组合深度只有 2 个行动点；只测两张图、三个对手与 2/3/6 人，没有未见地图、混合阵容或 8 人局。完整限制与优化方向见 [档案](algorithms/ark.md)。

## bastion：堡垒算法

`bastion` v1 仅参与 `royale`，大厅类型为 `algo_bastion`，竞技场参与者为 `algo_bastion@v1`。单文件零导入实现（`builtin/bastion.mjs`，策略接口 `decide`，逐行动点重规划），**独立设计**：只依据大逃杀规则、公开投影与共享规则推导，不读取、不导入、不调用仓库内其他算法或策略辅助实现，现有算法仅作黑盒对手；不按地图名、对手名或实体 id 分支（接敌驱动力只读地图半径这一公开几何量）。完整原理、参数与逐项限制见 [单算法档案](algorithms/bastion.md)。

- **逐行动点束搜索**：每步按公开快照与己方已排队列重规划「剩余行动点内能打出什么序列」（`BEAM_WIDTH = 10`、`TIME_BUDGET_MS = 85` 软预算），能发现「移动 → 攻击」「多单位接力集火」这类两步组合；终局用累计收益 + 收官位置价值择优。
- **双向位置价值**：威胁暴露按实际防御折算期望伤害并按阶段加权（致死暴露平方级重罚），同时把「本格能威胁到的敌军战力」计为正向覆盖奖励并叠加攻击位硬奖励，再叠到最近敌人的接敌梯度（强度按地图半径自适应：开阔大图全力追击、紧凑小图收敛防深入）与抱团协同项——只罚不奖会让单位永远停在敌方射程外沿、全程零攻击。
- **集火斩杀与部署经济**：攻击对残血目标额外加权鼓励收人头；部署净值按「每点费用战力」（`eff³`，偏向远程兵种，避免全爆近战重装被风筝）× 军队容量边际递减（`1/(1+0.12×army)`）计价，零兵力时生存优先，兵力领先 3 个即停止扩张。
- **逐步合法性重放**：`sanitizeActions` 按行动步重放队列（跟踪己方/敌军占位与敌军 HP），剔除落点被占的移动、占位冲突的部署与「攻击已被己方前序攻击打死目标」的空刀，避免行动点在结算期以 `destination_occupied` / `unit_gone` 浪费；参数全部取自本局配置，不读 `rngState`、token 或对手隐藏队列。

评估（真实引擎进程内 harness `script/horizon-arena.mts`，同图同种子成对换座，不写竞技场历史）：

```bash
for opponent in random-royale echelon apex ark; do
  for map in snowflake narrow-road; do
    node --import tsx script/horizon-arena.mts --a bastion --b "$opponent" \
      --map "$map" --players 2 --games 8 --seed-base 800 \
      --out "temp/bastion-arena/${map}-${opponent}.jsonl"
  done
done
```

**当前快照（2026-11-10，3.9.9 真实引擎，各算法 v1，双人 8 局/对手，seed-base 800）**：对 `random-royale` snowflake **8:0** / narrow-road **8:0**，对 `echelon` **8:0** / **4:4**，对 `apex` **4:4** / **0:8**，对 `ark` **0:8** / **4:4**；两图对全部对手 **0 非法**。单次决策最大约 40 ms、均值约 17 ms，远低于 100 ms 上限（同场景 `apex` 峰值 600 ms+）。原始 JSONL 只在本地 gitignored `temp/`，未写入 `arena/matches.jsonl` 或正式排行榜。

**强度边界**：威胁场只按「移动 + 射程」近似敌方下一拍可达范围，不模拟敌方目标选择与集火顺序；束宽 10、无对手响应建模，不是完整对抗搜索；部署/接敌权重为手工标定。雪花对 `ark`、狭路对 `apex` 仍处下风。完整限制见 [档案](algorithms/bastion.md)。

**竞技场（2026-11-10 跑批，四张双人图各 96 局/人）**：双人 **1537**（384 局、胜率 46.6%），分图镜湖 **1500** / 狭路 **1527** / 雪花 **1654** / 随机图 **1374**；三人 **1482**（288 局）。

## 算法接口

所有算法必须实现 `decide` 或 `playTurn` 之一。算法按对局模式注册（`ALGORITHM_META.modes`，缺省视为 `['standard']`），不同模式不能混用——大厅 bot 接口、runner、评估链路都会按注册表校验，模式不匹配一律拒绝。

### 策略接口（推荐）

适合简单算法，每次返回一个动作：

```javascript
export default {
  name: 'algorithm_name',
  description: '算法描述',

  async decide(gameState, utils, ctx) {
    // gameState: 完整游戏状态
    // utils: 工具函数集合（见下文）
    // ctx.owner: 算法座位（同时回合/大逃杀没有 turn.currentPlayerId，座位只能从这里拿）
    // 返回 { type: 'attack', payload: {...} } 或 null（结束回合；同时模式 = 提交计划）
  }
}
```

### 完整控制接口

适合需要全局规划的复杂算法：

```javascript
export default {
  name: 'algorithm_name',
  description: '算法描述',

  async playTurn(gameState, apiClient, utils) {
    // apiClient: REST API 调用封装
    // 自己负责整个回合的所有动作
  }
}
```

> **限制**：`runAlgorithm` 只向 `playTurn` 传三个参数，没有 `ctx`；同时回合/大逃杀没有 `turn.currentPlayerId`，因此 `playTurn` 目前只适合标准模式。需要在计划模式运行的算法必须实现 `decide`。

### 动作类型

| `type` | `payload` | 适用模式 | 说明 |
|---|---|---|---|
| `attack` | `{ attackerId, targetId }` | 标准 | 按目标 id |
| `attack` | `{ attackerId, q, r }` | 同时回合 / 大逃杀 | 瞄准格子，形状由 `attackShape` 决定 |
| `heal` | `{ supportId, targetId }` | 标准 | 按目标 id |
| `heal` | `{ supportId, q, r }` | 同时回合 / 大逃杀 | 瞄准格子，覆盖格上的受伤友军各自结算 |
| `move` | `{ unitId, q, r }` | 全部 | 移动 |
| `deploy` | `{ unitType, fromId, q, r }` | 全部 | 从总部/据点部署 |
| `demolish` | `{ unitId, q, r }` | 全部 | 拆除障碍 |
| `wait` | `{}` | 同时回合 / 大逃杀 | 3.8.0 新增，消耗 1 行动点，用于对齐行动点 |

> `decide` 返回 `null` 的语义是**结束整个回合**；同时回合/大逃杀模式下等于提交计划并锁定。
>
> 当前实现（3.8.x 适配）已在 `algorithms/lib/api-client.mjs` 增加 `wait()`，并在 `interfaces.mjs` 的 `decide` 分发中补上 `case 'wait'`；`decide` 返回 `{ type: 'wait', payload: {} }` 会调用 `POST /api/games/:id/plan/wait`。

### 同时回合计划语义（3.8.0 起）

- 队列顺序就是行动点顺序：所有玩家的第 1 条动作同时结算完成后，再结算第 2 条，依此类推。
- 同一单位可以在多个行动点连续行动（移动→攻击→再移动）；每个行动点每人仍只能执行一条动作。
- 队列长度即行动点用量，上限为 `config.balance.actionsPerTurn`；`plan.myQueue` 是己方队列。
- 每单位每轮攻击次数受 `config.balance.attacksPerUnit` 限制（默认 1）；超出返回 `attack_limit_reached`。
- `wait` 消耗 1 行动点，用于把关键动作对齐到更晚的行动点。
- 移动/部署目的格是否被占用延迟到结算时判定；同一步允许“先移出、再移入”，移动失败会触发后续动作的级联作废。
- `end-turn` 表示提交并锁定；`POST /plan/revoke`、`POST /plan/clear`、`POST /plan/reorder` 分别撤回、清空、原子重排。
- 结算结果 `round_resolved.steps` 与动作事件都带 `step` 字段（与 `actionsUsed` 一致）。

### 注册、版本与模式

注册表 `algorithms/registry.mjs` 是展示名、描述、版本与支持模式的唯一来源：

```javascript
export const ALGORITHM_META = {
  'algorithm_name': {
    displayName: '算法中文名',
    description: '一句话描述',
    version: 'v1',
    modes: ['standard'], // standard / simultaneous / royale / annihilation
    playerCounts: [2],   // 已验证可参赛的人数：双人 [2]；通过三人端到端验证后写 [2, 3]
  },
};
```

- `modes` 缺省为 `['standard']`；大厅 bot 接口、runner、`rl/training/local-worker.ts` 与 `rl/evaluation/round_robin.py` 都按它校验/过滤。`/api/arena/participants` 返回包含 `modes` 的完整清单，由客户端按模式过滤，启动接口再次校验兼容性。
- `playerCounts` 缺省为 `[2]`（`algorithmPlayerCounts()` 统一兜底）：三人竞技场只收同时满足 `modes` 含当前模式且 `playerCounts` 含 `3` 的算法，RL 模型是单对手观测编码、不参评三人局；`/api/arena/participants` 与评估控制台按它过滤，启动接口再校验一次（算法不足 3 个或同一算法重复占座返回 `invalid_participants`）。3.9.0 起 7 个标准模式算法（`parallax` / `greedy` / `random` / `mcts` / `threat` / `field` / `verdict`）声明 `[2, 3]`；3.9.1 起 5 个歼灭算法（`random-annihilation` / `shrinkroll` / `vortex` / `crucible` / `sovereign`）也声明 `[2, 3]`；3.9.2 起 8 个同时回合算法（`random-sim` / `dest-prob` / `kriegspiel` / `matrix-eq` / `prism` / `tempo` / `tempo-weave` / `horizon`）同样声明 `[2, 3]`；3.9.3 起 4 个大逃杀算法（`random-royale` / `echelon` / `apex` / `ark`）同样声明 `[2, 3]`；4.2.0 起 2 个迷雾算法（`fog-scout` / `random-fog`）同样声明 `[2, 3]`，4.2.2 起 `sonar` 也声明 `[2, 3]`（迷雾算法达到 3 个，三人迷雾批的「≥ 3 个 fog 算法」门槛自此满足），4.2.3 起 `veiled-objective`、4.2.4 起 `fog-weaver`、4.2.5 起 `mistgambit`、4.2.7 起 `fog-lattice` 也声明 `[2, 3]`，4.2.6 起 `penumbra` 声明 `[2, 3, 6]`（迷雾算法达到 8 个，其中 7 个声明 `[2, 3]`、`penumbra` 首个额外支持 6 人）；五种**参评**模式（standard / annihilation / simultaneous / royale / fog）全部可跑三人批。
- `version` 是算法的“当前版本”标注。算法行为被改进后应升版（如 `v1` → `v2`）；竞技场参与者 id 是 `algo_<name>@<version>`，历史对局仍归属旧版本 id。
- 升版时必须按下面的“版本升级的文档要求”更新单算法档案，不能只改代码和 `version`。
- 线上 bot type 是 `algo_<name>`，永远指向当前实现；`src/api/bots.ts` 的 `ALGORITHM_BOTS` 由注册表自动生成，前端下拉从 `/api/algorithms` 动态拉取。**不要再手工维护第二份算法清单。**
- 旧版本实现不再保留时，把该版本登记到 `algorithms/registry.mjs` 的 `ALGORITHM_HISTORY`，榜单/统计才能继续解析旧对局（未登记的旧 id 会被当作“未知参与者”过滤）；登记了但没有对局的历史版本不会出现在榜单/统计里。

### 版本升级的文档要求（强制）

算法从 `vN` 升到 `vN+1` 时，必须在对应档案 `algorithms/docs/algorithms/<name>.md`（即该算法的“算法.md”）中增加 `## vN → vN+1：<主题>` 一节，至少包含：

1. **改动清单**：按模块写清规则镜像、搜索/评估、动作生成、参数、接口适配的变化；不能只写“优化了性能”。
2. **同口径对照**：同引擎版本、同地图池、同种子与局数的 `vN` vs `vN+1` 表；至少列胜率，建议同时给平均裁定分、击杀、回合数、决策耗时。
3. **提升幅度**：用绝对值和百分点/比值表示，例如 `对 dest-prob：63.3% → 86.7%（+23.4pp）`。跨 harness 或跨规则版本不可直接相减时，必须写明“不可相减”，并给出同一 harness 下的替代指标。
4. **代价与边界**：决策耗时、内存、非法动作、已知短板的变化；没有提升或负提升也要如实写。
5. **样本边界**：引擎版本、地图池、局数、是否镜像裁判；6 局或退役地图不构成版本提升结论。

没有同口径前代数据时，写“暂无同口径对照”并说明原因与补测计划；**不得省略本节，也不得用不同 harness 的数字冒充提升幅度**。

当前示例：`algorithms/docs/algorithms/kriegspiel.md`、`matrix-eq.md` 与 `random-sim.md` 的“v1 → v2：3.8.0 分步引擎适配”三节均已按（改动清单 / 同口径对照 / 提升幅度 / 代价与边界 / 样本边界）五个子节组织。其中 `kriegspiel.md` 的同口径对照含 v1 基线在 3.8.1 引擎上的重跑（4 对手 ×2 图 ×30 局，同种子）与 v1↔v2 直接对打，并如实记录了**负提升**（molten-throne 对 matrix-eq 6:24 → 2:28）与**未达显著**（对打 35:25，p=0.245）。

### 3.8 同时回合适配状态

| 算法 | 计划语义 | 当前状态 |
|---|---|---|
| `random-sim` | 同单位多动作、队列投影、`attacksPerUnit` | **v2 已适配（3.8.1）**，作为同时回合基线 |
| `random-royale` | 复用 `lib/random-plan.mjs`：队列投影 + 地形寻路 + `attacksPerUnit` + 炮火区部署/治疗过滤 | **v1（3.8.10 新条目）**：`snowflake` 真实对局多轮零入队拒绝；不做强度声明（随机基线即下界） |
| `apex` | 独立大逃杀模型、多情境逐行动点搜索、轮界占点与炮火 | **v1（3.8.14）**：真实引擎分步与轮界对拍；对战数据及局限见 [绝境算法](#apex绝境算法) |
| `dest-prob` | v2 按队列前缀投影 + 地形寻路 + `attacksPerUnit` 生成计划 | **v2 已适配（3.8.1）**：同 harness 对 v1 50/60（83.3%）、对 random-sim 60/60；对 kriegspiel v2 21/60、对 matrix-eq v2 23/60（各 30 局/图抽样）；v1 的旧规则 100:0 只代表旧规则 |
| `kriegspiel` | v2 镜像 `src/engine/simultaneousResolve.ts` 的分步结算 | **v2 已适配并完成 3.8 真实引擎标定**（分步语义、`wait`、`demolish`、`attacksPerUnit`）：与引擎逐点对拍 40 局面零偏差；两图各 30 局 ×3 对手共 180 局零非法；旧 3.7 数据只代表旧规则 |
| `matrix-eq` | v2 镜像 `src/engine/simultaneousResolve.ts` 的分步结算 | **v2 已适配**并按 3.8 镜像裁判标定；真实服务器口径待验证 |
| `prism` | 整轮联合队列束搜索；四情境分别镜像分步结算；缓存整轮计划 | **v1（3.8.3）**：真实引擎双人两图整局零非法、standoff 三人四轮零非法；竞技场 3.8.3 首战 4 对手 ×2 图 ×24 局共 192 局 **181:11**（standoff 96:0、molten-throne 85:11，评分 1977），3.8.5 扩至 288 局 **229:59**、评分 1839；换座冒烟 14:0（7 组 ×2 局，小样本不作强度结论） |
| `tempo` | v1 按分步语义排程（队列位置 = 结算拍），前缀投影 + `attacksPerUnit`；含首发前的反折返修复 | **v1 已适配并完成真实引擎进程内标定**（`script/tempo_benchmark.mjs`，每对 60 局 = standoff 40 + molten-throne 20，零非法）：对 `random-sim` 100%、`dest-prob` 55.0%、`kriegspiel` 50.0%、`matrix-eq` 43.3%（molten-throne 上 85–90%，standoff 32–40%，详见档案）；3.8.5 竞技场 288 局 **134W/154L**、评分 1444 |
| `tempo-weave` | 任务竞价 + 变长行动排程；静止参照分步镜像；多席位回防紧迫度 | **v1（3.8.5）**：3.8.2 真实引擎双人两图 ×4 对手 ×30 局 **240/240**（对 random-sim / dest-prob / kriegspiel / matrix-eq 各 30:0）；多席位 standoff 3 人 15/15、6 人 24/6；3.8.5 集成复跑 79 项回归 + 抽样 8:0；竞技场 288 局 **288:0**、评分 **2355** 第一 |
| `horizon` | v1 原生按 3.8 分步结算设计：镜像 `simultaneousResolve.ts`（期望伤害）+ `planning.ts` 前缀投影 | **v1（3.8.2，2026-10-26 入库）**：与引擎逐点对拍零偏差；真实引擎 2 图 × 4 对手 × 30 局 236:4、零非法；HTTP + runner 23 局零被拒 |

> `dest-prob` v2 已完成 3.8.1 分步引擎适配：同 harness、同种子对 v1 为 **50/60（83.3%）**（standoff 30/30、molten-throne 20/30），对 random-sim 两图各 30 局全胜；对 kriegspiel v2 抽样 21/60（35.0%）、对 matrix-eq v2 23/60（38.3%）——后两者是 30 局/图抽样，且 kriegspiel 用真实引擎 harness、matrix-eq 的数字口径需按档案标注。**不要把 v1 的旧 100:0 写入当前强度结论**：旧规则与 3.8 分步引擎不可比较。`kriegspiel` v2 的 `destination_occupied` 短板（17.1–23.1 次/局）仍是它自己的已知问题，不应归因给 dest-prob；dest-prob v2 的结算失败约 1.3–3.4/局。

## 工具函数（utils）

`algorithms/lib/game-utils.mjs` 提供以下函数：

| 函数 | 功能 |
|---|---|
| `hexDistance(a, b)` | 六边形距离计算 |
| `neighbors(pos)` | 相邻六格 |
| `isPlayable(game, pos)` | 格子是否在地图可玩区域内 |
| `terrainAt(game, pos)` | 地形类型（plain / water / blocker） |
| `occupantAt(game, pos)` | 格子上的单位或总部 |
| `isEmptyPlain(game, pos)` | 是否为空的平地 |
| `reachableCells(game, unit)` | 单位可移动范围（BFS，单位/总部挡路；标准模式口径） |
| `livingUnits(game, owner)` | 存活单位列表 |
| `activeSeats(game)` | 活跃玩家席位 |
| `enemySeats(game, owner)` | 敌方席位 |
| `scoreTarget(target)` | 目标优先级评分（标准模式攻击排序） |
| `enemyTargets(game, owner)` | 敌方目标（单位 + 总部） |
| `bestAttackTarget(game, owner, unit)` | 射程内最佳攻击目标 |
| `nearestEnemyHeadquarters(game, owner, from)` | 最近存活敌方总部 |
| `controlPriority(game, cp)` | 据点优先级 |
| `cpKindEffect(game, point)` | 据点类型效果（收入/折扣/维修/部署开关） |
| `movementGoal(game, owner, unit)` | 移动目标位置（标准模式） |
| `deployOrigins(game, owner)` | 部署源（遵守 `deployFromHq` 与 `canDeploy`） |
| `effectiveDeployCost(game, type, origin)` | 考虑据点折扣后的部署费用 |
| `actionsRemaining(game)` | 剩余行动点（标准模式；同时回合用队列长度/`actionsPerTurn`） |
| `inArtilleryDanger(game, pos)` | 是否在炮火危险区（歼灭/大逃杀；无炮火模式恒 false） |
| `deployDecision(game, owner)` | 共用部署决策（threat/mcts/field/verdict 已接入） |

> 同时回合的计划期寻路只按地形，不把单位/总部当障碍；不要直接用 `reachableCells` 的“单位挡路”口径推导计划队列。计划模式请按 `src/engine/planning.ts` 的前缀投影语义实现。

## 算法清单

| 算法 | 模式 | 版本 | 类型 | 复杂度 | 强度 / 状态 | 用途 |
|---|---|---|---|---|---|---|
| **random** | standard | v1 | 随机 | O(n) | arena 713 / 0.9%（2026-10-31） | 基准对照、测试 |
| **random-annihilation** | annihilation | v1 | 随机 | O(n) | 暂无对局与标定（3.8.10 新条目） | 歼灭模式基线、炮火合法性冒烟 |
| **shrinkroll** | annihilation | v1 | 束搜索 + 缩圈时间线投影 | O(束宽×候选×深度×结算投影) | 3.8.12 开发期真实引擎标定（`temp/arena/bench.ts`，两图各 240 局）：对 random-annihilation **480/480**；对评测贪婪基线 100%（artillery-zone，160/160）/ 98.75%（trench-run，158/160）；自我镜像 50.0% / 49.7%；3 人局第一名 90.0%（108/120）；随机歼灭图 97.9%（47/48）、6 人混战 32/32；单次 decide 4.91–10.85ms、零非法 | 歼灭模式强基线、多席位领先者压制 |
| **random-royale** | royale | v1 | 随机 | O(n) | 独立随机基线，对战见 [ark 评估](#ark方舟算法)、[apex 评估](#apex绝境算法) 与 [echelon 评估](#echelon雁阵算法) | 大逃杀模式基线、计划队列冒烟 |
| **echelon** | royale | v1 | 效用 AI / 落点扩散预报 + 击杀概率 + 炮火圈调度 + 爆破距离场 | O(单位×格子 + 敌军×预报扩散) | 3.8.16 真实引擎 headless 对拍 `random-royale`（2026-10-29，逐局换座）：snowflake **30:0**、narrow-road **19:1**、3P 1v2 **6:0**；镜像自博弈稳定、全部对局 0 非法；单轮 p50 2.4–15.8ms、max 39.9ms，详见 [设计与评估](#echelon雁阵算法) | 大逃杀模式强度条目、计划模式逐拍剧本与炮火生存调度参考 |
| **apex** | royale | v1 | 多情境束搜索 + 缩圈时空寻路 | O(行动点×束宽×候选×情境×单步结算) | 真实引擎本地换座，详见 [设计与评估](#apex绝境算法)；本地标定不入榜；竞技场 2026-11-10 双人 384 局 **rating 2009**（胜率 88.3%）、三人 **1879** | 大逃杀整轮规划、跨图参数适配 |
| **ark** | royale | v1 | 二分图安全格匹配 + 逐行动点竞价 + 缩圈增援评估 | O(单位³ + 单位×格×敌 + 候选×瞄准) | 3.8.19 真实引擎 headless 黑盒评估（`script/horizon-arena.mts`，2026-10-29，71 局）：对 random-royale **25:0:0**、echelon **25:0:0**、apex **7:9:5**，合计 **57 胜 9 负 5 平**、零非法入队、零截断；最大单次决策 110.6ms，详见 [设计与评估](#ark方舟算法)；竞技场 2026-11-10 双人 384 局 **rating 1850**（胜率 75.0%）、三人 **1830** | 大逃杀安全格容量分配、增援负担与疏散建模参考 |
| **bastion** | royale | v1 | 逐行动点束搜索 + 存活/进攻双向位置价值 | O(束宽×行动点×候选×单步结算) | 3.9.9 真实引擎黑盒换座（`script/horizon-arena.mts`，2026-11-10，双人 8 局/对手，seed-base 800）：对 random-royale **16:0**、echelon **12:4**、apex **4:12**、ark **4:12**（snowflake / narrow-road 各 8 局），两图对全部对手 0 非法；单次决策 max ≈40ms、均值 ≈17ms，详见 [设计与评估](#bastion堡垒算法)；竞技场 2026-11-10 双人 384 局 **rating 1537**（胜率 46.6%）、三人 **1482** | 大逃杀逐行动点规划、存活与进攻双向价值建模参考 |
| **vortex** | annihilation | v1 | 效用 AI / 威胁图 + 炮火收缩圈预判 | O(单位×格子) | 真实引擎 headless strict 对拍 `random-annihilation` 40:0（两图各 20 局，2026-10-29，零非法），详见 [设计与评估](#vortex旋涡算法)；当前榜单 rating **1155**（192 局 48W/144L），3.8.13 发布时为 1882（40W/0L） | 歼灭模式强度条目、炮火圈疏散与稳杀集火参考 |
| **crucible** | annihilation | v1 | 整回合束搜索 + 对抗集火回推 + 缩圈逃逸推演 | O(束宽×候选×深度×(单位×格子)) | 3.8.15 真实引擎本地换座标定，详见 [设计与评估](#crucible熔炉算法)；本地标定不入榜，另由竞技场跑批入榜（crucible 193 局，2026-10-29） | 歼灭模式整回合规划、跨图/跨权重泛化 |
| **sovereign** | annihilation | v1 | 概率齐射竞价 + 多轮炮火逃逸 + 协同让行/爆破距离场 | O(单位×格子 + 齐射组合×目标 + 部署候选×(单位×格子)) | 3.8.17 真实引擎黑盒跑批（`script/sovereign-arena.mts`，2026-10-29）：双人 256 局 225:31、三人 18:6、六人 11:13，合计 **304 局 254:50**、零非法；静态双人对 crucible 30:10，随机新图 8:12、六人对 shrinkroll/crucible 各 0:6，详见 [设计与评估](#sovereign统御算法) | 歼灭模式概率集火与多人风险建模参考 |
| **parallax** | standard | v1 | 整回合束搜索 + 完整激活宏动作 + 对抗回应检验 | O(束宽×候选×深度×单次激活镜像) | 3.8.18 真实引擎本地换座（`script/parallax-arena.mts`，2026-10-29）：双人四图 **45:3**、随机挑战 **8:0**、环形/漩涡 4:2（另 2 截断），3/6/8 人 **1:5**；合计 **70 局 58:10**、零非法；决策 p50 19–1008ms，详见 [设计与评估](#parallax视差算法)；本地标定不入榜，竞技场当前 2224 / 97.5%（3,745 局，2026-10-31） | 标准模式整回合规划、终局裁决与换家压力建模参考 |
| **greedy** | standard | v1 | 启发式 | O(n²) | arena 1748 / 74.6%；历史 vs random 100% | 快速决策、基准线 |
| **mcts** | standard | v1 | 搜索 | O(b^d · k) | arena 1630 / 63.1%；历史 vs greedy 25% | 战术推演、对比实验 |
| **threat** | standard | v1 | 效用/影响图 | O(单位×格子) | arena 1780 / 77.2%；历史 vs greedy 70.6%（3.5.x 7 图） | 走位稳健的对战、教学 |
| **field** | standard | v1 | 势场/梯度下降 | O(单位×格子) | arena 1706 / 70.5%；历史 vs greedy 64.3%；danger-close 强项、multiplayer-ring 短板 | 涌现式走位、慢节奏消耗战 |
| **verdict** | standard | v2 | 反向规划/期限排程 + 破墙路径场 | O(单位×格子 + 排程回合 + 路径场) | 2026-10-31 竞技场 3,745 局 **1929 / 87.4%**（standard 第二），`whirlpool` **144 局 108:36（75%）**；headless 7 图 ×30 局：vs greedy **191/210（91.0%）**、vs threat 148/210（70.5%）、vs field 178/210（84.8%） | 裁决分统一计价、预算内斩首、守成回防、破墙地图开路 |
| **random-sim** | simultaneous | v2 | 随机 | O(n) | v2 已适配分步引擎；同时回合基线（3.8.5 竞技场 288 局 0W/288L、评分 678） | 基线对照、模式隔离冒烟 |
| **dest-prob** | simultaneous | v2 | 对手建模/预测评估 | O(敌军×可达格×覆盖格 + 己方单位×瞄准格) | 3.8.1 真实引擎同 harness（30 局/图，2026-10-23）：对 v1 **50/60（83.3%）**、对 random-sim **60/60**；对 kriegspiel v2 21/60、对 matrix-eq v2 23/60（抽样）；3.8.5 竞技场 288 局 114W/174L、评分 1379 | 预测射击、冲突规避、分步队列投影样例 |
| **kriegspiel** | simultaneous | v2 | 分步结算 rollout + 有序计划联合搜索 | O(行动点×候选×种子计划×rollouts×分步结算) | 3.8.1 真实引擎标定（standoff / molten-throne 各 30 局 ×3 对手，2026-10-23）：60:0 vs random-sim、52:8（86.7%，p<0.0001）vs dest-prob v1、29:31 vs matrix-eq v2（standoff 27:3 / molten-throne **2:28**，斩首短板；合计 p=0.90 不可用，必须按图拆）；与引擎逐点对拍 40 局面零偏差；180 局零非法；`decide` 45–169ms（v1 的 15–40 倍）。**同 harness 同种子的 v1 基线**：vs dest-prob 43.3%、vs matrix-eq 31.7%，即适配带来 +43.4pp / +16.6pp；但 v1↔v2 直接对打 35:25（p=0.245）**未达显著**，且 v2 结算期失败 17.1–23.1/局远高于 v1 的 1.3/局（`destination_occupied` 未修）；3.8.5 竞技场 288 局 114W/173L/1D、评分 1380 | 同时回合搜索型内置、分步结算语义参考镜像 |
| **matrix-eq** | simultaneous | v2 | 矩阵博弈/CFR 均衡 | O(我方计划×敌方场景×单轮结算 + 迭代) | 3.8 镜像裁判：23:7 vs v1、12:18 vs kriegspiel **v1**、13:17 vs dest-prob、30:0 vs random-sim；3.8.1 真实引擎口径下被 kriegspiel v2 在 standoff 打到 3:27、在 molten-throne 反打 28:2；3.8.5 竞技场 288 局 128W/159L/1D、评分 1426 | 博弈论混合策略样例 |
| **prism** | simultaneous | v1 | 多情境束搜索 + 同步结算镜像 | O(束宽×候选×情境×行动点×单步结算) | 3.8.3 首战 4 对手 ×2 图 ×24 局共 **192 局 181:11**（standoff 96:0、molten-throne 85:11；当时评分 1977）；3.8.5 扩到 6 对手 ×2 图 ×24 局共 **288 局 229:59**、评分 1839（同时榜第二）；真实引擎换座冒烟 14:0（horizon 8:0、matrix-eq 4:0、kriegspiel 2:0；**7 组 ×2 局，仅接口/强度冒烟**）；双人两图整局、三人四轮零非法 | 通用整轮联合规划、风险约束选型 |
| **tempo** | simultaneous | v1 | 逐拍排程/威胁时间线 | O(单位×候选×拍×威胁投影) | 3.8.4 真实引擎进程内标定（每对 60 局 = standoff 40 + molten-throne 20，2026-10-24，零非法）：对 random-sim **100%**、dest-prob **55.0%**、kriegspiel **50.0%**、matrix-eq **43.3%**（molten-throne 85–90%、standoff 32–40%）；3.8.5 竞技场 288 局 134W/154L、评分 1444 | 结算拍序决策、同时回合通用基线 |
| **tempo-weave** | simultaneous | v1 | 任务排程/期限约束 | O(单位×任务×束宽×行动点×镜像步) | 3.8.2 真实引擎（两图 ×4 对手 ×30 局，2026-10-24）：对 random-sim / dest-prob / kriegspiel / matrix-eq **全部 30:0（240/240）**；多席位 standoff 3 人 15/15、6 人 24/6；3.8.5 集成抽样复验 8:0；竞技场 288 局 **288:0**、评分 **2355** 第一 | 任务级行动点预算、多席位回防 |
| **horizon** | simultaneous | v1 | 分步结算镜像 + 终局投影胜率评估 + 同构对手场景 + 束搜索 + 对抗探针 | O(行动点×束宽×候选×场景×单轮结算) | 3.8.2 真实引擎（`script/horizon-arena.mts`，standoff / molten-throne 各 30 局 ×4 对手，种子基 20261026，2026-10-26）：random-sim 30:0 / 30:0、dest-prob 30:0 / 30:0、kriegspiel 30:0 / 30:0、matrix-eq 29:1 / 27:3，合计 **236:4（98.3%）**、零非法；molten-throne 据点流量低于 dest-prob / kriegspiel（7 vs 12），胜利来自斩首；多席位只做抽样（6 人局对 matrix-eq 两次复测 1:5 / 9:3 互相矛盾）；单轮规划（单进程）standoff p50 154ms、molten-throne p50 233ms、6 人 p50 529ms | 同时回合多轮视界规划、强基线 |
| **fog-lattice** | fog | v1 | 残影概率格扩散 + 束式整轮计划 + 多情景同步推演 | O(地图格² + 束宽×候选×AP×情景)（48ms 预算截断） | 4.2.7 新增；`tests/algorithms/fog-lattice.test.ts` 接口 / 公平 / 2·3 人整局 / 性能；4.2.8 竞技场迷雾榜（每算法 840 局）评分 2206、胜率 95.8%、平均决策 1.61ms；详见 [档案](algorithms/fog-lattice.md) 与 [测试报告](reports/fog-lattice-report.md) | 迷雾模式概率格规划、轻量限时束搜索 |
| **fog-scout** | fog | v1 | 启发式（视野内交战 + 残影盲射 + 侦察覆盖 + 座位局部 tie-break） | O(单位×可达格×候选) | 2026-11-20 真实引擎自对局（`script/fog-selfplay.mjs`，4 种子 × 两图各 60 局）**480 局零非法、零未完赛**；`fog-crossing` 三座 240 局 31.3% / 34.2% / 34.6%，`fog-harbor` 240 局决胜局 49.3% / 50.7%（11 平）；4.2.8 竞技场迷雾榜（每算法 840 局）评分 1288、胜率 28.4%、平均决策 1.98ms，详见 [档案](algorithms/fog-scout.md) | 迷雾模式基线、投影视角合法性与旋转等变回归 |
| **fog-weaver** | fog | v1 | 残影概率信念 + 逐对手行为偏好 + 风险情景聚合 + 限时联合队列束搜索 | O(地图格×单位 + 单位×候选×束宽×节点上限) | 2026-12-30 Node 24 真实引擎矩阵 smoke（6 图与 standoff 2/3/6 人）全过、0 非法；六人 / 40 可见敌军合成压力 120 次采样 p50 52.4ms、p95 56.7ms、p99 60.7ms、max 68.1ms（合成 fixture）；4.2.8 竞技场迷雾榜（每算法 840 局）评分 1461、胜率 43.2%、平均决策 7.15ms，详见 [档案](algorithms/fog-weaver.md) | 迷雾模式限时联合规划、投影视角合法性与旋转等变回归 |
| **mistgambit** | fog | v1 | 迷雾信念/对手画像多情景 + 整轮束搜索 + 同步结算模拟 + HQ 击杀竞速/风险聚合 | O(信念格×轨迹 + 束宽×候选×AP + 计划×情景×AP×单位×格)（72ms 预算截断） | 4.2.5 新增；`script/fog-arena.mjs`（种子 20261201，全部 8 种迷雾地图/人数布局）对 fog-scout 160 局 155 胜（2 人 100/100、3 人 36/40、6 人 19/20）、对 random-fog 96 局 96 胜、零非法零未完赛；`script/mistgambit-bench.mjs` 6738 次决策最大 56.0ms；4.2.8 竞技场迷雾榜（每算法 840 局）评分 1979、胜率 84.4%、平均决策 5.40ms；详见 [档案](algorithms/mistgambit.md) 与 [测试报告](reports/mistgambit-report.md) | 迷雾模式强算法、信念/多情景推演与 100ms 性能约束基线 |
| **penumbra** | fog | v1 | 概率信念 + 对手策略建模 + 多情景同步分步模拟全深度束搜索 | O(maxNodes × sCount × 单步模拟 + 复核池×verifyCount×整轮重放) | 4.2.6 新增；支持 `[2, 3, 6]` 人；模拟器全 8 布局 120+ 整轮与真实引擎逐值对拍零偏差、3,600 随机前缀入队合法性 100% 一致；纯默认参数测试段 2p 对 `random-fog` 100% / `fog-scout` 99.8%，对 8 强原型 44.0%–81.5%，3p 对双基线 88.1%；独立串行与官方 worker 单次 decide 墙钟 max 69.18 / 71.31ms（均 ≤100ms）。完整离线矩阵见 [测试报告](reports/penumbra-report.md)；4.2.8 竞技场迷雾榜（每算法 840 局）评分 1701、胜率 65.1%、平均决策 6.68ms | 迷雾高强度通用算法、6 人布局支持、半影信念建模参考 |
| **sonar** | fog | v1 | 信念 + 搜索（粒子信念 + 成本口径幽灵 accounting × 对手风格情景，整轮束搜索，裁决投影评估） | O(束宽 × 情景 × 短名单 × 行动点 × 单位²) | 2026-12-30 真实引擎交叉对战（`script/sonar-arena.mjs --jobs 4`，每图 100 局）2 人图池对 fog-scout **88.6%**、对 random-fog **100%**、对 rush / turtle / push 反制对手 95.8% / 100% / 91.1%；3 人 fog-crossing / standoff 对两个 fog-scout 79.8% / 78.0%；全部 0 非法、0 未完赛；单线程 decide max 61.8 ms。已知短板 dual-lanes（58%），4.2.8 竞技场迷雾榜（每算法 840 局）评分 1524、胜率 48.9%、平均决策 8.68ms，详见 [档案](algorithms/sonar.md) / [报告](reports/sonar-report.md) | 迷雾模式强度算法、模拟器差分与旋转等变回归 |
| **random-fog** | fog | v1 | 随机基线（random-plan 枚举 + 残影格盲射） | O(单位×可达格×候选) | 4.2.0 新增；与 random-sim / random-royale 同源枚举，只多把 `fog.lastSeen` 残影格纳入随机瞄准点；4.2.8 竞技场迷雾榜（每算法 840 局）评分 512、胜率 0% / 840 局、平均决策 1.20ms，详见 [档案](algorithms/random-fog.md) | 迷雾模式对照基线、decide 通道投影视角合法性与模式隔离冒烟 |

> 表中 standard 行的 arena 数字来自 `public/data/arena-leaderboard.json`（2026-11-10 重新生成，standard 池与 2026-10-31 一致：7 图，算法每人约 3,745 局、模型 3,600 局）；simultaneous 行来自 2026-10-24 生成的 1,008 局分区（7 名参与者，tempo / tempo-weave 已入榜）；其中 prism 的 192 局 / 1977 是 3.8.3 首战快照，当前为 288 局 / 1,839。fog 行的「4.2.8 竞技场迷雾榜」统一来自 2026-12-31 刷新的 `public/data/arena-leaderboard.json`（8 个算法各 840 局，5 图混合池）。评分是 Bradley-Terry 混合池，胜率包含不同对手，不能与单图对拍数字直接比较；模式之间也不可混比。
>
> 历史数字采集于 3.5.x 地图池与 3.6.0 之前的裁决分口径；`forge`、`desert` 已不在当前池，详见“历史标定”。

### 模式覆盖

| 模式 | 内置算法数 | 算法 |
|---|---:|---|
| standard | 7 | random / greedy / mcts / threat / field / verdict / parallax |
| simultaneous | 8 | random-sim / dest-prob / kriegspiel / matrix-eq / prism / tempo / tempo-weave / horizon |
| annihilation | 5 | random-annihilation（逐人轮流 + 炮火区部署/治疗镜像）/ shrinkroll（束搜索 + 缩圈时间线投影 + 轮界裁决投影）/ vortex（效用 AI + 收缩圈疏散）/ crucible（整回合束搜索 + 对抗集火回推 + 缩圈逃逸推演）/ sovereign（概率齐射竞价 + 多轮炮火逃逸 + 协同让行与移动爆破） |
| royale | 5 | random-royale（同时回合计划队列，与 random-sim 同源枚举）/ echelon（效用 AI + 落点扩散预报 + 炮火圈调度 + 爆破距离场）/ apex（多情境束搜索 + 缩圈时空寻路）/ ark（二分图安全格匹配 + 逐行动点竞价 + 缩圈增援评估）/ bastion（逐行动点束搜索 + 存活/进攻双向位置价值 + 逐步合法性重放） |
| fog | 8 | fog-lattice（残影概率格扩散 + 束式整轮计划 + 4 情景同步推演，4.2.7，`[2, 3]`）/ penumbra（概率信念 + 对手策略建模 + 多情景同步分步模拟全深度束搜索，4.2.6，`[2, 3, 6]`）/ mistgambit（信念 + 多情景 + 整轮联合规划，4.2.5）/ fog-weaver（残影概率信念 + 逐对手行为偏好 + 风险情景 + 限时束搜索，4.2.4）/ veiled-objective（残影信念扩散 + 整轮前缀重放 + 裁决导向评分，4.2.3）/ sonar（粒子信念 + 多情景整轮束搜索，4.2.2）/ fog-scout（视野内交战 + 残影盲射 + `coverageGain` 侦察 + 座位局部 tie-break）/ random-fog（随机计划枚举 + 残影格盲射，与 random-sim 同源）；4.2.0 起进竞技场迷雾+同时分榜 |

> 四个随机基线是**独立条目**：注册名、展示名、版本与竞技场参与者 id 全部分开
> （`algo_random@v1` / `algo_random-annihilation@v1` / `algo_random-royale@v1` / `algo_random-fog@v1`），
> 战绩不会混名；标准模式的实现与历史不受影响。
> 歼灭模式强度算法 `shrinkroll`（3.8.12）、`vortex`（3.8.13）、`crucible`（3.8.15）与 `sovereign`（3.8.17）；大逃杀强度算法 `echelon`（3.8.16）、`apex`（3.8.14）、`ark`（3.8.19）与 `bastion`（3.9.9）；标准模式强度算法 `parallax`（3.8.18）。跨模式战绩不可用于证明算法强度。

## 当前强度快照（standard，2026-10-31 UTC）

| 参与者 | 类型 | 评分 | 胜率 | 局数 |
|---|---|---:|---:|---:|
| `algo_parallax@v1` | 算法 | **2224** | **97.5%** | 3,745 |
| `algo_verdict@v2` | 算法 | **1929** | **87.4%** | 3,745 |
| `algo_threat@v1` | 算法 | 1780 | 77.2% | 3,748 |
| `algo_greedy@v1` | 算法 | 1748 | 74.6% | 3,744 |
| `algo_field@v1` | 算法 | 1706 | 70.5% | 3,747 |
| `hex_ppo_v3.1.1_20260911_8.8M.zip` | 模型 | 1653 | 66.8% | 3,600 |
| `algo_mcts@v1` | 算法 | 1630 | 63.1% | 3,745 |
| `algo_random@v1` | 算法 | 713 | 0.9% | 3,746 |

> 口径：Arena 标准模式 7 图池（`default` / `breach` / `danger-close` / `dual-lanes` / `multiplayer-ring` / `random` / `whirlpool`）；`whirlpool` 声明 `modelEval: false`，只有算法对算法 144 局，模型每图 600 局、合计 3,600 局。评分是 Bradley-Terry 混合池，胜率是对混合对手的总体胜率，不是对固定基线的单挑，也不能外推到同时回合、大逃杀或歼灭。该快照由 `public/data/arena-leaderboard.json`（`generatedAt` 2026-10-31T18:01Z）导出；`algo_verdict@v2` 为当前版本，v1 已下线并移除登记，榜单只有 v2 一行。

## 历史标定（3.5.x 标准模式）

> **以下表格是历史数据，不是当前强度。** 采集时 `forge` / `desert` 仍在标准图池，裁决分仍是 3.6.0 之前的公式；3.8.0 之后同时回合规则也已改变。保留这些数字只为回归追踪和解释算法演化，不要与当前快照相加或比较。

### threat vs greedy（3.5.1，各图 40 局）

| 地图 | threat | 初版 threat | 备注 |
|---|---:|---:|---|
| default | **38:2** | 16:24 | 主图 |
| dual-lanes | **38:2** | 30:10 | |
| breach | **35:5** | **0:40** | 初版因拆墙判据一局未赢 |
| forge | **31:8** | 16:24 | 1 平；forge 已于 3.5.11 改造为 molten-throne |
| desert | **28:12** | 24:16 | desert 已于 3.5.8 下线 |
| multiplayer-ring | 20:20 | 22:18 | 每回合 7 行动点 |
| danger-close | 7:33 | 7:33 | 每回合 1 行动点，已知短板 |
| **合计** | **197:82（70.6%）** | 115:165（41.1%） | 279 局分胜负 + 1 平 |
| random 地图 | 17:15（53%），32 局 | — | 旧随机域；回合数与裁定权重随机生成 |

### field vs greedy（3.5.3，各图 30 局）

field 的口径与 threat 一致（`script/algorithm-arena.mjs`，headless 自博弈），局数取 30。

| 地图 | field | threat 同图对照 | 备注 |
|---|---:|---:|---|
| default | 18:12（60%） | 95% | 主图 |
| dual-lanes | 25:5（83%） | 95% | |
| breach | 17:13（57%） | 88% | 隔墙图，靠波前距离场绕行 |
| desert | 26:4（87%） | 70% | 地图已下线 |
| forge | 18:12（60%） | 80% | 半径 6 短图；另一套种子 14:16（47%），短图波动大；forge 已改造 |
| multiplayer-ring | 2:28（7%） | 50% | 每回合 7 行动点，field 已知短板 |
| danger-close | 29:1（97%） | 18% | 每回合 1 行动点，field 最强项 |
| **合计** | **135:75（64.3%）** | 197:82（70.6%） | 7 图 |
| random 地图 | 12:18（40%），30 局 | 53%（32 局） | 旧随机域，权重随机化摊薄优势 |

> field 与 threat 的强度不可直接比大小：threat 的短板正是 field 的强项（danger-close 18% vs 97%），反之亦然（multiplayer-ring 50% vs 7%）。同图 default 直接对拍 30 局 threat 18:12 领先；danger-close 上存在三方相克（field 打 greedy 97%、threat 打 field 60%、threat 打 greedy 仅 18%）。**单图胜率不可外推。**

### verdict vs greedy（3.5.4，各图 30 局，两套种子基）

| 地图 | 种子基 1000 | 种子基 3000 | threat | field |
|---|---:|---:|---:|---:|
| default | 29:1（97%） | 30:0（100%） | 95% | 60% |
| breach | 30:0（100%） | 30:0（100%） | 88% | 57% |
| desert | 30:0（100%） | 30:0（100%） | 70% | 87% |
| dual-lanes | 28:2（93%） | 30:0（100%） | 95% | 83% |
| forge | 30:0（100%） | 30:0（100%） | 80% | 60% |
| danger-close | 24:6（80%） | 21:9（70%） | 18% | 97% |
| multiplayer-ring | 30:0（100%） | 30:0（100%） | 50% | 7% |
| **合计** | **201:9（95.7%）** | **201:9（95.7%）** | 197:82（70.6%） | 135:75（64.3%） |
| random 地图 | 18:12（60%），30 局 | — | 53%（32 局） | 40%（30 局） |

> verdict 是唯一在两套种子基上给出完全相同合计的内置算法（逐图仅 ±1~3 局波动）。该表采集于 3.5.4，地图池与裁决分口径均已变化，不能当作 3.8.1 的当前胜率。

### verdict vs 其他算法（3.5.4，各 7 图 ×30 局）

| 对手 | 战绩 | 逐图（verdict 胜，顺序 default / breach / desert / dual-lanes / forge / danger-close / multiplayer-ring） |
|---|---:|---|
| threat | **161:49（76.7%）** | 24 / 30 / 27 / 18 / **10** / 30 / 22 |
| field | **186:24（88.6%）** | 28 / 30 / 28 / 16 / 30 / 30 / 24 |
| random | 24:0（100%），24 局 | default |

> verdict 在 threat/field 各自的最大短板上都是碾压：`danger-close` 30:0 打 threat、30:0 打 field；`multiplayer-ring` 22:8 打 threat、24:6 打 field。反过来，verdict 的旧短板是 `forge`（对 threat 仅 10:20）——该图已在 3.5.11 改造为同时回合的 `molten-throne`，这条相克结论不能直接套到当前图池。

### 其他历史对局

| 对局 | 胜率 | 备注 |
|---|---|---|
| verdict vs random | 100% (24:0)，24 局 | default |
| verdict vs greedy（4 人局） | four-corners 2/20 席位局（10%），greedy 每席位 30% | four-corners 已下线；未标定 |
| threat vs 初版 threat | **78% (31:9)**，40 局 | default；修复的直接效果 |
| threat vs mcts | 70% (14:6)，20 局 | default；mcts 模拟未播种，批次间会飘（另一批 18:2）；要定序需 40 局以上 |
| threat vs random | 100% (24:0)，24 局 | default |
| field vs random | 100% (24:0)，24 局 | default |
| field vs threat | 40% (12:18)，30 局 | default |
| mcts vs greedy | 25% (5:15)，20 局 | 两个算法都已修正行动点门控；旧记录 26.7%（30 局 8:22）是双方都带 bug 时测的；mcts 未播种随机 |
| greedy vs random | 100% (24:0)，24 局 | 修正后重测；旧记录 96.9%（31:1），32 局 |

> 行动点预算门控原本是四个内置算法共有的陷阱：动作失败会让 runner 直接 break 掉整个回合、作废剩余行动点。greedy / mcts / random 已同步修正（攻击/治疗/爆破/移动），headless 自博弈下零非法动作。MCTS 含随机模拟，胜负方差较大。

## 算法 vs RL 模型

当前可比较的数据是上面的 Arena 标准模式快照：`algo_verdict@v2` 评分 1929、胜率 87.4%（`algo_parallax@v1` 2224 / 97.5%），高于最强模型 `hex_ppo_v3.1.1` 的 1653 / 66.8%。因此不能再概括为“算法 AI 与训练良好的 RL 模型仍有显著差距”；更准确的说法是：**在当前 Arena 标准图池与模型池里，规则算法第一梯队不弱于最强模型**，但这不能外推到同时回合、大逃杀、歼灭或训练分布外的地图。verdict 自 3.8.21 起为 v2（破墙路径场），见 [verdict.md](algorithms/verdict.md)。

历史上只有一组 48 局配对换座的旧数据：

| 对局 | 胜率 | 先手/后手 | 备注 |
|---|---|---|---|
| greedy vs v2.7.0 | 18.8% (9:39) | 6:18 / 3:21 | 历史；random 地图，48 局；数据源 `rl/test-output/stats/algo_vs_rl_random.jsonl` 已不在仓库 |

> 旧数据只用于解释 3.5.x 时代的差距；模型池、随机地图域与竞技场口径都已变化，不能作为当前结论。MCTS 的 RL 同口径数据现在可从 Arena 的 3,745 局记录中读取，不再标注“尚未进行”。

## 规则与地图变更对算法的影响

| 版本 | 日期 | 变更 | 对算法的影响 |
|---|---|---|---|
| 3.5.7 | 2026-09-27 | `four-corners` 下线 | 4 人局旧标定（verdict 2/20）不再可复现 |
| 3.5.8 | 2026-09-28 | `desert` 下线 | 所有含 desert 的 7 图合计变成历史口径 |
| 3.5.11 | 2026-10-06 | `forge` → `molten-throne`，并转为 simultaneous | 旧 forge 标准图对拍（含 verdict vs threat 10:20）失效 |
| 3.6.0 | 2026-10-10 | 裁决分重构为击杀价值 + 据点流量制 | 3.5.x 标准算法胜率全部变成旧计分口径 |
| 3.7.4 | 2026-10-22 | Arena 按玩法模式分榜 | 同时回合暂无跑批；评估控制台仍只支持 standard |
| 3.8.0 | 2026-10-22 | 同时回合改为按行动点分步结算 | 所有同时算法的镜像/模拟器需要重写 |
| 3.8.1 | 2026-10-23 | random-sim v2、dest-prob v2、kriegspiel v2、matrix-eq v2 适配分步结算 | `kriegspiel` v2 已完成真实引擎对拍与两图 ×3 对手标定；`dest-prob` v2 已完成同 harness v1→v2 50/60 与 random 60/60 标定；matrix-eq 真实引擎口径待补 |

## 历史里程碑

| 时间 | 版本 | 事件 |
|---|---|---|
| 2026-09-13 | 3.5.0 | 算法 AI 系统上线：greedy、random |
| 2026-09-13 | 3.5.1 | 新增 MCTS（目标导向采样、据点占领、入口部署决策）；实测 vs greedy 30 局 8:22 |
| 2026-09-14 | 3.5.1 | 新增 threat 威胁感知效用算法：初版实测 vs greedy 仅 41.1%（7 图 ×40 局），breach 图 0 胜 |
| 2026-09-14 | 3.5.1 | threat 标定与修复：行动点预算门控、结束回合门槛、威胁惩罚按 `actionsPerTurn` 截断、据点收入按 kind 取实际值、部署参与同尺度比较、拆墙判据放宽 → vs greedy 70.6%；greedy 同步修正行动点门控；新增自博弈合法性回归测试 |
| 2026-09-16 | 3.5.3 | 新增 field 势场算法（人工势场：斥力井 + 引力井 + 波前距离场）。初版 vs greedy 0/30：三处结构性 bug；修复后 64.3%（7 图 ×30 局），并在 threat 的短板 danger-close 上拿到 97% |
| 2026-09-16 | 3.5.3 | field 标定：尺度自适应档案（小图 1 环/据点井 4 格，大图 2 环/5 格）、同一敌军在斥力井中去重计费、纯波前导航 |
| 2026-09-18 | 3.5.4 | 新增 verdict 裁决线算法（反向规划：三条裁决线 + 攻城排程 + 全动作按引擎裁决分统一计价）。初版 vs greedy 64.3%（7 图 ×30 局），最大短板是对 threat 的 forge 相克 |
| 2026-09-18 | 3.5.4 | verdict 标定与修复：十处结构性约束；`STEP_SURVIVAL` 扫描 0.72/0.62/0.55/0.45/0.35 → 89.0/92.4/95.7/回落/回落；最终 vs greedy 95.7%（201:9），两套种子基一致 |
| 2026-10-10 | 3.6.0 | 裁决分重构为击杀价值 + 据点流量制；verdict 同步新口径；3.5.x 标准强度数据转入历史口径 |
| 2026-10-22 | 3.7.2 | 新增 dest-prob 落点概率算法（同时回合）：敌军落点概率分布 + 预测射击 + 目的格冲突规避 + 据点流量计价。旧规则 headless 对 random-sim 两图各 100 局 100:0、零非法；场均击杀 3.10（standoff）/ 0.96（molten-throne） |
| 2026-10-22 | 3.7.3 | 新增 kriegspiel 兵棋推演算法 v1（同时回合）：旧 `resolveRound` 单轮结算 rollout + 联合计划搜索；旧规则对 random-sim 60/60、对 dest-prob 34/60（56.7%），240 局零非法 |
| 2026-10-22 | 3.7.5 | 新增 matrix-eq 矩阵均衡算法 v1（同时回合）：计划组合矩阵博弈 + CFR 均衡混合 + 事件史实证校正；旧规则对 random-sim 30:0、对 dest-prob 14:16、对 kriegspiel 8:22 |
| 2026-10-22 | 3.8.0 | 同时回合改为按行动点分步结算；新增 wait、`attacksPerUnit`、失败连锁、计划重排；同时算法镜像进入适配期 |
| 2026-10-23 | 3.8.1 | kriegspiel v2（3.8 分步引擎适配）：镜像 `src/engine/simultaneousResolve.ts` 的分步结算（级联失败/到达依赖链/逐步死亡/`attacksPerUnit`/终局轮跳过占点），计划合法性改为队列前缀投影 + 地形寻路，候选生成与爬山改为逐行动点并支持 `wait` / `demolish`，敌方计划改为有序采样。真实引擎对拍 40 局面零偏差；两图各 30 局 ×3 对手共 180 局零非法：对 random-sim 60:0、对 dest-prob 52:8（86.7%）、对 matrix-eq v2 29:31（standoff 27:3、molten-throne 2:28 斩首短板） |
| 2026-10-23 | 3.8.1 | kriegspiel v1 同口径基线补测：把 `git show 89f3b69^` 的 v1 实现放进同一真实引擎 harness、同一批种子（`1000 + i×7919`）跑 4 对手 ×2 图 ×30 局。结果——v1 对 dest-prob v1 43.3%（standoff 仅 20.0%）、对 matrix-eq 31.7%，v2 分别是 86.7% 与 48.3%，**适配价值 +43.4pp / +16.6pp**；但 molten-throne 对 matrix-eq 是 v1 6:24 → v2 2:28 的**负提升**，且 v1↔v2 直接对打 35:25（p=0.245）未达显著。同时按 `action_failed` 事件计数发现 v2 结算期失败 17.1–23.1/局（v1 1.3/局、dest-prob 0.6–3.0/局），主因 `destination_occupied`：候选生成不排除敌军当前占位，已记入 `kriegspiel.md`「已知限制 #2」，未修 |
| 2026-10-23 | 3.8.1 | random-sim v2 适配分步结算：同单位多动作、队列投影、`attacksPerUnit`；同时回合基线恢复可用；无同口径 v1/v2 强度数据 |
| 2026-10-23 | 3.8.1 | matrix-eq v2（3.8 分步引擎适配）：重写分步结算镜像、计划校验、组合动作生成与事件史按步序重建；镜像裁判对 v1 23:7、对 kriegspiel 12:18、对 dest-prob v1 13:17、对 random-sim 30:0；真实服务器口径待验证 |
| 2026-10-23 | 3.8.1 | dest-prob v2（3.8 分步引擎适配）：队列前缀投影、同单位跨行动点多动作、地形寻路、`attacksPerUnit`、投影部署/治疗/爆破；真实引擎同 harness 30 局/图对 v1 50/60（83.3%）、对 random-sim 60/60；对 kriegspiel v2 21/60、matrix-eq v2 23/60（抽样） |
| 2026-10-24 | 3.8.3 | 新增 prism 棱镜算法 v1（同时回合）：逐行动点联合搜索完整队列，四种对手行为假设分别镜像分步结算，按本局裁决权重 + 最差情境惩罚选择计划；无算法依赖、无地图 ID 分支、不使用对手隐藏队列。真实引擎双人两图整局、三人四轮零非法；竞技场 4 对手 ×2 图 ×24 局共 192 局 **181:11**（standoff 96:0、molten-throne 85:11，评分 1977）；换座冒烟 14:0（7 组 ×2 局，小样本不作强度结论） |
| 2026-10-24 | 3.8.4 | 新增 tempo 时序掌控算法 v1（同时回合）：把队列位置当结算拍，先给每个敌军推行为剧本并逐拍投影位置，再叠敌方预测射击与可及火力区成「第 k 拍 × 格子」威胁时间线，按裁决分差与剩余轮数调节攻守，最后按价值把动作排进具体拍；首发前修复同一单位反复折返。真实引擎进程内标定（每对 60 局 = standoff 40 + molten-throne 20）：对 random-sim 100%、dest-prob 55.0%、kriegspiel 50.0%、matrix-eq 43.3%，零非法 |
| 2026-10-24 | 3.8.5 | 新增 tempo-weave 经纬算法 v1（同时回合）：任务竞价与变长行动排程 + 静止参照分步镜像 + 多席位回防紧迫度；零导入、无地图特化、不使用对手隐藏队列。3.8.2 真实引擎双人两图 ×4 对手 ×30 局全胜 **240/240**（random-sim / dest-prob / kriegspiel / matrix-eq 各 30:0），多席位 standoff 3 人 15/15、6 人 24/6；3.8.5 集成复跑回归与抽样对局全胜 |
| 2026-10-26 | 3.8.7 | 新增 horizon 视界算法 v1（同时回合）：分步结算镜像（与引擎逐点对拍零偏差）+ 终局投影胜率评估（据点到达时间模型、两轮攻城压力、下一轮威胁场、歼灭风险）+ 同构对手四场景（贪心 / 静态开火 / 扰动 / 斩首变体）+ 逐行动点束搜索 + 对抗探针。开发基线 3.8.2、迭代 10 轮，关键修复：攻城投影从"全部剩余回合累加"改为两轮行动点预算（初稿在 molten-throne 不敢出门）、据点争夺期权重修正（占点反而降低持有概率的 bug）、歼灭风险改用未封顶压力（贴脸攻击者不被处理）。3.8.2 真实引擎口径 2 图 ×4 对手 ×30 局 236:4、零非法；HTTP + runner 23 局零被拒；`evaluate_cross.py` 冒烟 16:0 |
| 2026-10-29 | 3.8.12 | 新增 shrinkroll 缩圈推演算法 v1（歼灭模式）：回合内束搜索（束宽 2→6→8，确定性节点预算）+ 裁决分叶值（我方 − 最强对手，多人局次席按 `ACE_FFA_RIVAL=0.5` 折算）+ 轮界炮火/裁决投影 + 两人局对手贪心 rollout。镜像与真引擎逐条对拍 17 例零偏差。开发期真实引擎（`temp/arena/bench.ts`，`--swap`）：对 random-annihilation 两图各 240 局 **480/480**；对评测贪婪基线 **100%（160/160）/ 98.75%（158/160）**；自我镜像 50.0% / 49.7%；3 人局第一名 **90.0%（108/120）**、6 人混战 32/32；单次 decide 4.91–10.85ms，全程零非法 |
| 2026-10-29 | 3.8.13 | 新增 vortex 旋涡算法 v1（歼灭）：按引擎公式复算 round+1 炮火安全圈做疏散主项，威胁图稳杀集火，按歼灭裁定口径反推权重；真实引擎 headless strict 对拍 `random-annihilation` 40:0（artillery-zone / trench-run 各 20 局，零非法、先手后手 10:10），p95 ≤ 2.03 ms。详见 [设计与评估](#vortex旋涡算法) |
| 2026-10-29 | 3.8.14 | 新增 apex 绝境算法 v1（大逃杀）：缩圈时空寻路、兵力配比、多情境同步束搜索与对抗校验；大厅与评估控制台接入双算法池。真实引擎换座与随机新图数据见 [设计与评估](#apex绝境算法)，本地验证不写竞技场历史。 |
| 2026-10-29 | 3.8.15 | 新增 crucible 熔炉算法 v1（歼灭）：整回合束搜索（束宽 7、深度 ≤8）在即时执行镜像上排激活序列，叶值按本局裁决权计价军力差与击杀分，扣对手下回合集火回推与逐单位缩圈逃逸推演的圈伤；独立设计、零依赖、不按地图名分支。真实引擎本地换座（`script/crucible-arena.mts`）：固定两图对 vortex 80:0、对 shrinkroll 75:5、对 random-annihilation 120:0，随机新图 10 张对 vortex 21:1 / shrinkroll 20:2 / random-annihilation 22:0，合计 **346 局 338 胜 8 负、零非法**；不写竞技场历史。详见 [设计与评估](#crucible熔炉算法) |
| 2026-10-29 | 3.8.16 | 新增 echelon 雁阵算法 v1（大逃杀）：逐拍效用决策——敌军落点扩散预报、均匀方差解析击杀概率与集火、炮火圈生存调度、爆破距离场开路、编成缺口与兵力上限；不读地图名或对手隐藏信息。真实引擎 headless 对拍（`script/horizon-arena.mts`，逐局换座）：对 random-royale snowflake **30:0**、narrow-road **19:1**、snowflake 3P 1v2 **6:0**，全部 0 非法；单轮 p50 2.4–15.8ms、max 39.9ms。详见 [设计与评估](#echelon雁阵算法) |
| 2026-10-29 | 3.8.17 | 新增 sovereign 统御算法 v1（歼灭）：概率齐射竞价（精确离散伤害分布卷积、2–4 单位联合击杀概率）、多轮炮火逃逸动态规划、最终安全区让行与移动后爆破、按本局配置的部署/据点经济；单文件零导入、独立设计，不参考其他算法。真实引擎黑盒跑批（`script/sovereign-arena.mts`，换座）：双人 256 局 225:31、三人 18:6、六人 11:13，合计 **304 局 254:50**、零非法/零未完成；随机新图对 crucible 8:12、六人对 shrinkroll/crucible 各 0:6。详见 [设计与评估](#sovereign统御算法) |
| 2026-10-29 | 3.8.18 | 新增 parallax 视差算法 v1（standard）：单位完整激活宏动作 + 整回合束搜索 + 对抗回应检验 + 终局边界实裁模拟；零导入独立设计，不读地图/对手身份。真实引擎换座（`script/parallax-arena.mts`）：常规四图 45:3、随机挑战 8:0、环形/漩涡 4:2（另 2 截断）、3/6/8 人混战 1:5，合计 **70 局 58 胜 10 负、零非法**。详见 [设计与评估](#parallax视差算法) |
| 2026-10-29 | 3.8.19 | 新增 ark 方舟算法 v1（royale）：Hungarian 安全格容量匹配、逐行动点单/两动作竞价、队列前缀投影、闭式伤害分布、缩圈增援与疏散负担评估；零导入独立设计，不读地图/对手身份/对手队列。真实引擎黑盒换座（`script/horizon-arena.mts`）：对 random-royale 25:0:0、echelon 25:0:0、apex 7:9:5，合计 **71 局 57 胜 9 负 5 平**，零非法/零截断；雪花双人 2:6、三人 0:3 对 apex 仍是短板。详见 [设计与评估](#ark方舟算法) |
| 2026-10-31 | 3.8.21 | verdict v2（standard）：`travelField` 改 Dijkstra，需破墙时 blocker 记 3 步；`siegeTimeline` 先走平地场、不可达才切可爆破场，并移除"直线 + 0.3"兜底；`demolishOptions` 用同一路径场比较"墙 vs 脚下"，重装另用占位场。仅在原始地图双方总部不在同一平地连通块时启用（`plainPathExists`），普通 6 图逐图统计与上一版一致。`whirlpool` 竞技场 144 局从 0-96-48 变为 **108:36（75%）**；headless 对 greedy / mcts / random 30:0、field 25:5、threat 9:21、parallax 8:22，7 图 ×30 局 vs greedy 161→191、vs threat 139→148、vs field 153→178（/210）。详见 [verdict.md](algorithms/verdict.md) |
| 2026-11-10 | 3.9.9 | 新增 bastion 堡垒算法 v1（royale）：逐行动点束搜索（束宽 10、软预算 85ms）+ 存活/进攻双向位置价值（威胁场暴露、进攻覆盖奖励、按地图半径自适应的接敌梯度、抱团协同）+ 残血集火加权 + `eff³` 性价比部署 + `sanitizeActions` 逐步合法性重放；零导入独立设计，不读地图名/对手身份/对手队列。真实引擎黑盒换座（`script/horizon-arena.mts`，双人 8 局/对手，seed-base 800）：对 random-royale **16:0**、echelon **12:4**、apex **4:12**、ark **4:12**，0 非法；单次决策 max ≈40ms。详见 [设计与评估](#bastion堡垒算法) |

## 未来方向

1. **同时回合 3.8 适配与重标定**：dest-prob v2 已完成分步语义适配（v1→v2 直接对拍 50/60）；下一步为 matrix-eq v2 补真实引擎标定，确认镜像裁判结论（kriegspiel v2 已完成：真实引擎对拍零偏差 + 两图 ×3 对手各 30 局）。
2. **炮火模式算法池**：歼灭已有 `shrinkroll`（3.8.12）、`vortex`（3.8.13）、`crucible`（3.8.15）与 `sovereign`（3.8.17）四个强度算法及 `random-annihilation` 基线，大逃杀已有 `echelon`（3.8.16）、`apex`（3.8.14）、`ark`（3.8.19）、`bastion`（3.9.9）与 `random-royale` 基线；下一步是扩大独立对手、多人和新地图的验证（`mirror-lake` 尚无算法标定）。
3. **多席位标定**：现有标准权重主要在 2 人对局上调出；用 `multiplayer-ring`（多席位）、`snowflake` / `standoff`（3/6 人）补 3–6 人标定。`four-corners` 已下线，不能再用。
4. **Minimax + Alpha-Beta 剪枝**：经典对抗搜索，可作为 mcts 之外的确定性搜索基线。
5. **混合架构**：MCTS + 学习评估函数，或规则算法 + RL 局面评估。
6. **多线程并行**：利用 Worker 加速搜索；先做可复现的基准，再决定是否值得。
7. **Arena 多模式跑批**：`round_robin.py` / leaderboard 已支持多算法轮转与自动排行；3.8.2 起同时回合接入评估跑批（3.8.5 起 7 个 × standoff / molten-throne，RL 模型不参评），3.8.10 起歼灭 / 大逃杀也已接入（`local-worker` 支持四种模式，控制台可启动）。歼灭已有 `random-annihilation` / `shrinkroll` / `vortex` / `crucible` / `sovereign` 五个，大逃杀已有 `random-royale` / `echelon` / `apex` / `ark` / `bastion` 五个，均可组批。
8. **部署决策继续收敛**：`deployDecision()` 已统一 threat / mcts / field / verdict；还剩 `greedy` 与 `script/auto-standard-game.mjs` 两份变体未合并。
9. **tempo / 兑现率量纲**：verdict 已用行动点预算与“打击分 − 原地承伤 × 姿态系数”补上 danger-close / multiplayer-ring 两个老短板；下一步是把“每一步兑现率”做成可计算量纲，而不是再配一个系数。旧 `forge` 例子已不适用，改用当前短图与多行动点图验证。
10. **基准数据自动化**：让 `script/algorithm-arena.mjs` / `script/matrix_eq_benchmark.mjs` 输出带 `engineVersion / mapPool / harness / games / seed / date` 的 JSON，再由脚本生成本文表格，避免手工抄写再次漂移。
11. **同时回合的多轮视野**：kriegspiel v2 在 molten-throne 被 matrix-eq v2 打到 2:28，且**场均裁定分反而领先**（2496.6 vs 1764.3）——单轮 rollout 无法给「N 轮后总部被斩首」定价，每轮的局部最优都是「再挨一下换一格据点」。给总部血量加凸性惩罚（`KRIEG_HQ_URGENCY` 扫 1800 / 4000）实测**胜负序列完全不变**，在 24 格据点 ×75 分的尺度面前压不过抢点收益。需要的是多轮 rollout 或「剩余存活轮数」的期限量纲（参 verdict 的攻城排程），与第 9 条同源。
12. **kriegspiel 的目的格占用定价（实测缺陷，修法明确）**：v2 的 `stepCandidates` 只排除己方投影占位，敌军当前站着的格子照样生成 move/deploy 候选，`moveStaticScore` 又只按 `combinedClaimRisk`（敌军**到达**概率）打折，不表达「敌军**已经在这里**」。3.8.0 把占用判定推迟到结算，于是 standoff 上每局有 17.1–23.1 个动作以 `destination_occupied` 等理由失败（v1 只有 1.3/局），折算成该图 5 行动点/回合即 **23–31% 的行动点以失败告终**，少数还级联作废同单位后续动作。修法是把「occupant 在本步之前离开的概率」计进成功率（可与落点模型复用），预计同时改善耗时（失败候选白占 rollout 预算）。**修完必须重跑 180 局标定并升 v3**，因为全部现有数字都会变。
13. **同时回合标定 harness 入库**：`temp/kriegspiel-arena.mts`（真实引擎 headless、`--a-path` 可加载历史版本、按 `action_failed` 计结算期失败）与 `temp/krieg-fidelity.mts`（引擎对拍）目前都在 gitignored 的 `temp/` 下，导致本文与 `kriegspiel.md` 的数字**别人无法复现**，v1 基线还要从 git 历史重建。应提升到 `script/` 并接进第 10 条的自动化输出。
14. **prism 大样本与多轮视野**：当前 v1 已有双人两图整局合法性、14 局换座冒烟与 4 对手 ×2 图 ×24 局竞技场跑批（192 局 181:11），但仍是双人、两图、固定算法池；下一步按 3 图 ×30 局补强度标定，并加入跨轮价值（总部剩余轮数、据点流量延续、单位存活折现）来解决“单轮最优但多轮被斩首”的期限问题；同时评估束宽/情境数与耗时的边际收益。

## 贡献指南

新算法提交清单：

- [ ] 实现文件 `algorithms/builtin/<name>.mjs`
- [ ] 在 `registry.mjs` 的 `ALGORITHMS` 注册，并在 `ALGORITHM_META` 填写 `displayName` / `description` / `version` / `modes`
- [ ] 模式隔离：确认 `modes` 与实际玩法一致；不要再手工改 `src/api/bots.ts` 或前端下拉，二者由注册表/`/api/algorithms` 自动生成
- [ ] 编写算法文档 `algorithms/docs/algorithms/<name>.md`（性能表不得留“待填”进入仓库；必须带引擎版本/地图池/harness/局数/日期）
- [ ] 更新本文档的算法清单与模式覆盖表
- [ ] 合法性回归：headless 跑完整对局，断言返回的动作零被引擎拒绝（参 `tests/algorithms/threat-selfplay.test.ts`）；同时回合算法还要覆盖 3.8 分步语义（同单位多动作、`wait`、失败连锁、`attacksPerUnit`）
- [ ] 强度口径：至少 3 张图 × 30 局、逐局交替先手；**6 局的胜负不构成结论**；不得用已退役地图或旧计分口径冒充当前数据
- [ ] 算法行为变更时升 `version`（竞技场历史对局归旧版本 id，新对局归新 id）
- [ ] 升版时在 `algorithms/docs/algorithms/<name>.md` 写 `vN → vN+1` 的改动清单、同口径对照表、提升幅度（绝对值 + 百分点/比值）与代价；无同口径数据时写“暂无同口径对照”及补测计划
- [ ] 同步更新本文档算法清单的版本/强度列与“历史里程碑”
- [ ] 提交前通过 `npm run build`、`npm test` 与冒烟脚本验证（服务器运行时执行 `node script/test-algorithm-bots.mjs algo_<name> algo_random`）

详细开发指南见 `algorithms/builtin/README.md`。

## 数据源与复现

| 用途 | 入口 | 说明 |
|---|---|---|
| 标准模式自博弈 | `script/algorithm-arena.mjs` | 直接驱动 `src/engine/`，逐局交替先手、非法动作审计、`--strict` 可进 CI；用 `npx tsx` 运行 |
| 同时回合镜像标定 | `script/matrix_eq_benchmark.mjs` | 镜像 3.8 分步结算的裁判；矩阵均衡等算法的专用基准 |
| 同时回合真实引擎对战 | `rl/evaluation/evaluate_cross.py`（`algo:<name>@<version>` + `--swap-sides`） | 经 `rl/training/local-worker.ts` 的 decide 通道驱动真实引擎；prism 冒烟与算法互打均用此入口 |
| 经纬标定与复跑 | `script/tempo-weave-arena.mts`（双人矩阵）、`script/tempo-weave-multiseat.mts`（多席位轮换）、`script/tempo-weave-http.mjs`（HTTP runner） | 真实引擎、公开快照口径；3.8.2 标定 240+45 局的原始记录随交付包归档，仓库内可直接复跑 |
| 视界标定与复现 | `script/horizon-arena.mts`（headless 逐局换种子 + 成对换座）、`script/horizon-http-match.mjs`（REST 建房 + 每座位一个 runner） | 真实引擎、算法拿 REST 同口径快照；horizon 档案数字由前者产出，`--a-file` 可加载开发版本；本机多 bot 需 `TACTICAL_GAME_RATE_LIMIT` 调高限流 |
| 缩圈推演算法标定与复现 | `temp/arena/bench.ts`（进程内真实引擎、`--swap` 换座） | shrinkroll 档案数字由它产出；该 harness 与评测贪婪基线 `temp/arena/opponents/greedy-annihilation.mjs` 目前在 gitignored 的 `temp/` 下，入库前只能按档案参数复跑 |
| 大逃杀换座评估 | `script/apex-arena.mts` | 真实引擎、公开快照，支持随机基线 / 独立启发式 / 多人自博弈，输出未结束局与动作失败统计，不写竞技场历史 |
| 熔炉标定与复现 | `script/crucible-arena.mts` | 真实引擎进程内、成对换座、随机新图，审计零拒绝；不写竞技场历史 |
| 统御黑盒评估 | `script/sovereign-arena.mts` | 真实引擎黑盒对战、成对共享战斗种子并换座，支持 2–8 人与额外随机图；报告只写 `temp/`，不写竞技场历史 |
| Arena 榜单 | `arena/matches.jsonl`、`public/data/arena-leaderboard.json` | 标准 47,323 局、歼灭 720 局、同时回合 2,688 局、大逃杀 960 局（另有三人分榜：大逃杀 576 局；`generatedAt` 2026-11-10T09:33Z）；按模式分榜，不同模式不混榜 |
| 合法性回归 | `tests/algorithms/*-selfplay.test.ts` | 整局零非法动作、正常完赛 |
| 单算法档案 | `algorithms/docs/algorithms/*.md` | 设计细节与逐图数据；本文只保留总览与当前快照 |
| 版本历史 | 根 `RELEASE_NOTES.md`（权威） / `algorithms/docs/RELEASE_NOTES.md`（算法专题记录，已补录 3.5.0–3.8.5） | 算法侧细节看专题记录；与根文档冲突时以根文档为准 |

> `temp/threat-bench.mts` 是本机临时标定脚本（gitignored），不能作为长期复现入口；`rl/test-output/stats/algo_vs_rl_random.jsonl` 已不在仓库，旧 48 局数据仅作历史引用。
