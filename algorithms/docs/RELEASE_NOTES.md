# 算法 AI 版本发布记录

> 本文档记录算法 AI 侧的版本变化：新增算法、算法版本升级、同时回合镜像适配、算法接口/工具链与相关地图/计分规则变化。
>
> **权威口径**：主项目完整发布说明以根 `RELEASE_NOTES.md` 为准；本文件只保留算法相关条目。2026-10-23 起补录 3.5.0–3.8.7 的算法里程碑，未列出的版本表示没有算法侧变化（3.6.1–3.6.5 只涉及前端构建、持久化、统计与大厅交互，没有算法实现或评估口径变化，故不单列）。算法强度数据必须带引擎版本、地图池、harness、局数与日期；不同 harness/规则版本的数字不可直接相减。
>
> **当前算法版本**：`random-sim` v2、`dest-prob` v2、`kriegspiel` v2、`matrix-eq` v2、`prism` v1、`tempo` v1、`tempo-weave` v1、`horizon` v1、`shrinkroll` v1、`vortex` v1、`echelon` v1、`apex` v1、`crucible` v1、`sovereign` v1、`ark` v1、`bastion` v1、`fog-scout` v1、`random-fog` v1（4.2.0 新增）、`sonar` v1（4.2.2 新增）、`veiled-objective` v1（4.2.3 新增）、`fog-weaver` v1（4.2.4 新增）、`mistgambit` v1（4.2.5 新增）、`penumbra` v1（4.2.6 新增）、`fog-lattice` v1（4.2.7 新增）；标准模式算法 greedy / random / mcts / threat / field / parallax 与 3.8.10 新增的 `random-annihilation` / `random-royale` 均为 v1，`verdict` 自 3.8.21 起为 v2。

## 4.2.8（2026-12-31）— 迷雾算法文档、测试与代码结构统一整理

### 变更

- **迷雾算法档案与文档口径统一**：统一 8 个 `modes: ['fog']` 算法的档案模板、信息边界、目录与报告规范；同步修正 `ALGORITHMS_NOTES.md`、`docs/AI_PLAYERS.md`、`docs/API.md`、`docs/STATS.md`、`rl/README.md`、`algorithms/builtin/README.md` 仍按 7 个雾算法口径的清单并补入 `fog-lattice`。
- **算法私有库归属统一**：`mistgambit` 的 `algorithms/lib/fog-{core,sim,belief,opponent,planner,sparring}.mjs` 迁入 `algorithms/lib/mistgambit/{core,sim,belief,opponent,planner,sparring}.mjs`；`fog-lattice` 私有模型迁入 `algorithms/lib/fog-lattice/index.mjs`，与 `lib/sonar/`、`lib/penumbra/` 口径一致。仅移动路径与更新引用，不改算法行为、不升版本。
- **测试报告位置统一**：`sonar-test-report.md`、`mistgambit-test-report.md`、`docs/VEILED_OBJECTIVE_REPORT.md` 与 `penumbra-report.md` 统一移到独立的 `algorithms/docs/reports/<name>-report.md`（当前 5 份：fog-lattice / mistgambit / penumbra / sonar / veiled-objective），不强制每个算法都有，单算法档案目录只保留 `<name>.md`；全部链接已回改。
- **单算法档案统一**：8 份 `algorithms/docs/algorithms/<name>.md` 统一标题、实现记录与标准章节；`fog-lattice.md` 按统一模板重写并补齐验证 / 限制 / 版本沿革。
- **迷雾脚本与测试清理**：修复 `script/fog-arena.mts`、`script/fog-probe.mjs`、`script/sonar-arena.mjs` 与 sonar 测试中既有未使用导入 / 变量，`npm run lint` 全仓 316 文件通过。
- **确定性修复与并发测试口径**：`penumbra` 暖启动墙钟安全闸改为 `max(12ms, softBudgetMs × 0.25)`（默认不变），测试放宽 `softBudgetMs` 时同比放宽，修复固定 12ms 截断下固定种子整局重放漂移；`sonar` 诊断补充 `cacheHit/cacheMiss`，攻击候选按真实视野过滤可见空格中的预测敌军目标以消除截断搜索下的偶发空刀，并发 / 覆盖率下 `sonar` / `penumbra` / `mistgambit` 的 100ms 上限改按线程 CPU 时间计量（覆盖率模式跳过时间断言），`vitest` worker 上限设为 3。

### 测试与验证

- `tests/algorithms/fog-lattice.test.ts` 由 2 例扩充为 **19 例**（接口守卫、源码只读投影、隐藏单位无关性、6 种布局两轮与整局零非法、standoff 3p 整局、性能）；`tests/rl/test_round_robin_modes.py` 19 例通过。
- `npm run build`、`npm run lint`、`npm run check-version`、`npm run check-readme` 与全量 `npm test`（默认并发，220 文件 / 2657 例）及 `npm run test:coverage`（3 workers）通过；全量测试结果见根 `RELEASE_NOTES.md` 4.2.8。
- 并发定时断言口径：`sonar` / `penumbra` / `mistgambit` 的 100ms 上限改按线程 CPU 时间断言，`sonar` 计划缓存改按 `cacheHit/cacheMiss` 诊断判断而非墙钟；`penumbra` 胜率统计回归使用放宽后的确定性预算。V8 覆盖率插桩会放大算法耗时，覆盖率运行跳过时间上限断言，墙钟 100ms 硬断言由非覆盖率 `npm test` 与独立串行压测负责。

## 4.2.7（2026-12-31）— 新增雾格算法 fog-lattice

### 变更

- **新增 `fog-lattice`（雾格算法，v1，`algo_fog-lattice@v1`）**：迷雾+同时算法，在玩家投影内维护残影概率格、束式整轮计划与多情景对手推演，并提供真实引擎跑批脚本；注册 `modes: ['fog']`、`playerCounts: [2, 3]`，与 4.2.2–4.2.6 的既有迷雾算法并存。详见 [档案](algorithms/fog-lattice.md)。

### 测试与验证

- 新增 `tests/algorithms/fog-lattice.test.ts` 与 `tests/algorithms/registry.test.ts` 注册表断言；全量 `npm run build && npm test` 结果见根 `RELEASE_NOTES.md` 4.2.7。

## 4.2.6（2026-12-31）— 新增半影算法 penumbra，迷雾支持 [2, 3, 6] 人

### 变更

- **新增 `penumbra`（半影算法，v1，`algo_penumbra@v1`）**：仅声明 `modes: ['fog']`，`playerCounts: [2, 3, 6]`（首个声明 6 人支持的迷雾算法）。独立新写于 `algorithms/builtin/penumbra.mjs` 与 `algorithms/lib/penumbra/`，不改动 `fog-scout` / `random-fog` / `sonar` / `veiled-objective` / `fog-weaver` / `mistgambit` 及任何旧算法。支持 3 人的 fog 算法现为 7 个（6 个 `[2, 3]` 加 penumbra `[2, 3, 6]`），既有三人迷雾批能力与此前版本一致。算法把残影扩散、公开出生槽先验、补给账本幽灵、视野外据点驻守先验、刚占点规则演绎、撞格记忆与 HQ 受袭隐形攻击者后验统一为概率信念，用公开行为估计 6 策略 softmax 对手模型，在与真实引擎逐值对拍的同步分步镜像上做多情景整轮联合规划与独立验证情景复核；只读本人玩家投影与 `ctx.owner`，不用 `Math.random` / `Date.now` / 环境变量 / token / 对手队列 / `seq` 差值。计划缓存按 `(game.id, owner, testParamsTag)` LRU 隔离并严格对齐 `myQueue` 前缀；完整设计、参数与局限见 [档案](algorithms/penumbra.md) 与 [实测报告](reports/penumbra-report.md)。
- **评测与压测工具**：`script/fog-arena-penumbra.mts`（离线真实引擎对抗 harness；因 4.2.3 已有同名 `script/fog-arena.mts` 而另名保留，代码原样）、`script/penumbra-perf-check.mts`（独立串行双口径 ≤100ms 硬断言压测）与 `script/lib/fog-opponents.mjs`（8 种不注册进大厅的原型对手）。

### 测试与验证

- 新增 6 个 penumbra 测试文件（接口/缓存/LRU/重启、信息公平、模拟器与入队镜像差分、旋转等变、真实引擎 8 布局完赛与基线对抗、多维性能压测）共 34 例；`registry.test.ts`、`arena-eval.test.ts`、`tests/rl/test_round_robin_modes.py` 同步覆盖 penumbra 注册、`[2, 3, 6]` 声明、默认三人迷雾批可启动与 2/3 人算法发现。
- 纯生产 `DEFAULT_PARAMS` 在全新测试种子段（`100000+`）离线实测合计 5,206 局：主矩阵 13 批 4,206 局 **0 非法入队、0 未完赛、0 异常/兜底**；2p 对 `random-fog` **100%**、对 `fog-scout` **99.8%**（499/500），对 8 个强原型胜率 **44.0%–81.5%**；3p 1 席对双基线 **88.1%**（双 `random-fog` 100%、双 `fog-scout` 76.25%）；6p 强原型混战 10.0% / 16.7% 为已知短板。单次 decide ≤100ms 硬指标：独立串行 5,980 次墙钟 max **69.18ms**、线程 CPU max 79ms，官方 `local-worker` 4,927 次 decide 墙钟 max **71.31ms**（0 次 ≥100ms）。完整矩阵、Wilson CI 与失败案例见 [penumbra-report.md](reports/penumbra-report.md)。
- 全量 `npm run build && npm test` 结果见根 `RELEASE_NOTES.md` 4.2.6。

## 4.2.5（2026-12-30）— 新增雾弈算法 mistgambit

### 变更

- **新增 `mistgambit`（雾弈算法，v1，`algo_mistgambit@v1`）**：迷雾+同时模式的信念条件整轮联合规划算法，注册 `modes: ['fog']`、`playerCounts: [2, 3]`（引擎与评测脚本同时支持 `standoff` 6 人 fog 布局实测）。独立实现于 `algorithms/builtin/mistgambit.mjs` 与 `algorithms/lib/mistgambit/{core,sim,belief,opponent,planner}.mjs`：只消费玩家视角投影；信念状态维护轨迹/残影衰减、公共据点历史、敌方补给支出→部署推断、6 类策略画像权重与隐藏位置分布；按画像采样多情景并由对手画像生成整轮计划；在逐条镜像 `simultaneousResolve` 的单轮同步模拟器中评估整轮候选计划（束搜索 + 多情景风险聚合 + HQ 击杀竞速），72ms 软预算、单次决策实测最大 56.0ms（6738 次决策）。仅新增算法与评估/性能脚本，未改动游戏规则、其他模式或旧算法；详见 [档案](algorithms/mistgambit.md) 与 [测试报告](reports/mistgambit-report.md)。
- **新增评测基础设施**：`script/fog-arena.mjs`（跨算法/陪练评测：目标座位轮换、按地图/人数拆分、Wilson 95% 置信区间、逐决策 p50/p90/p95/p99/max、非法动作分列）与 `script/mistgambit-bench.mjs`（真实玩家投影下的性能基准与搜索节点/模拟次数/缓存命中/超时回退统计）；`algorithms/lib/mistgambit/sparring.mjs` 提供 9 种不注册进大厅的陪练画像（assault / hq_raid / cp_control / defense / recon_raid / heavy_push / multi_lane / mixed / anti）。
- 既有 `fog-scout`、`random-fog`、`sonar`、`veiled-objective`、`fog-weaver` 实现与版本均未改动；注册表新增 `mistgambit` 后迷雾+同时内置算法达到 6 个。

### 测试与验证

- 新增 `tests/algorithms/mistgambit.test.ts`（16 例：守卫/动作合法与盲射/治疗/部署/缓存与拒绝重问/残影衰减/隐藏单位与隐藏队列公平性/记忆隔离/源码无旁路/确定性/旋转与镜像等变）、`mistgambit-simulator.test.ts`（7 例：与真实引擎逐值差分移动占点、同步冲突与失败连锁、attackLock、弧形治疗、部署折扣、回合上限裁决与 3 张真实地图多轮整轮）、`mistgambit-selfplay.test.ts`（3 例：8 种迷雾地图与 2/3/6 人布局整局自对弈、5 场跨算法整局、fog-crossing 3p 与 standoff 6p 性能压力）；注册表测试同步 6 个 fog 算法与三人支持。
- 跨算法评测（`script/fog-arena.mjs`，种子 20261201 起）：对 `fog-scout` 160 局 155 胜（2 人 100/100、3 人 36/40、6 人 19/20）、对 `random-fog` 96 局 96 胜，全部零非法零未完赛；9 种陪练画像 144 局 135 胜，其中 2 人对 `assault` 5/12 为已知快攻短板。`script/mistgambit-bench.mjs` 6738 次决策最大 56.0ms、p95 22.5ms、0 次 ≥100ms。全量测试结果见根 `RELEASE_NOTES.md` 4.2.5。

## 4.2.4（2026-12-30）— 新增雾织迷雾算法 fog-weaver

### 变更

- **新增 `fog-weaver` v1（`algo_fog-weaver@v1`）**：迷雾+同时模式的限时联合规划算法。只消费服务端玩家投影，由残影概率位置信念集、按 `(gameId, owner)` 隔离的短期对手行为偏好、HQ / 据点 / 压力风险情景聚合、可见攻击 / 残影盲射 / 治疗 / 移动 / 部署候选与剩余行动点束搜索组成；软预算默认 68ms，到达截止时间提前提交当前队列。注册表声明 `modes: ['fog']`、`playerCounts: [2, 3]`，迷雾算法增至 5 个，详见 [单算法档案](algorithms/fog-weaver.md)。
- 既有 `fog-scout`、`random-fog`、`sonar`、`veiled-objective` 实现与版本均未改动；`script/fog-selfplay.mjs` 默认图池加入 `dual-lanes` fog 变体。

### 测试与验证

- 新增 13 例独立回归与 8 组真实引擎地图矩阵 smoke（含 standoff 2 / 3 / 6 人）全过、0 非法动作；Node 24.16 六人 / 40 可见敌军合成压力 120 次采样 p50 52.4ms / p95 56.7ms / p99 60.7ms / max 68.1ms（100ms 目标内；合成 fixture，非真实对战强度）。
- 全量 `npm run build` 与测试结果见根 `RELEASE_NOTES.md` 4.2.4；长局自博弈、竞技场正式对抗与 1000 局胜率尚未运行，不填写未采集的胜率。

## 4.2.3（2026-12-30）— 新增迷雾算法 veiled-objective（帷筹算法）

### 变更

- **新增 `veiled-objective` v1（`algo_veiled-objective@v1`）**：迷雾+同时模式裁决导向算法。只消费服务端玩家视角（隐藏敌军、对手队列、事件游标与随机数状态一律不读），由残影信念扩散与跨轮衰减、整轮前缀投影合法性重放（镜像 `planning.ts`）、终局裁决口径评分（总部伤害×5、据点流量 0.7、军力/击杀）与低视野门控攻防组成；座位局部坐标系保证旋转等变。注册表声明 `modes: ['fog']`、`playerCounts: [2, 3]`，迷雾算法增至 4 个，与 `sonar` / `fog-scout` / `random-fog` 一同参与三人迷雾批，详见 [单算法档案](algorithms/veiled-objective.md)。
- 新增真实引擎玩家视角投影对战 harness `script/fog-arena.mts` 与诊断脚本 `script/fog-probe.mjs`；不改动既有算法、其他模式或规则。

### 测试与验证

- 新增 `tests/algorithms/veiled-objective.test.ts`、`veiled-objective-equivariance.test.ts`、`veiled-objective-simulator.test.ts` 共 45 例全过（接口、公平、合法性、6 图整局、旋转等变、差分、性能）；741 次决策 p50 0.28ms / p95 1.20ms / max 2.42ms、0 非法动作。
- 真实引擎对拍（种子基 70000 / 90000，逐局换座，6 张 fog 图，1020 局）：对 `fog-scout` 180/240（75.0%，95% CI 69.2–80.1%）、对 `random-fog` 240/240、对 6 种自定义策略画像 217/300（72.3%）；合计 751/1020（73.6%，95% CI 70.8–76.2%），0 非法动作，单次决策最大 12.00ms。`trench-run` fog（27.5%）与三人局第三方威胁仍是已知短板；完整逐图数据与未运行项见 [测试报告](reports/veiled-objective-report.md)。
- 全量 `npm test` 结果见根 `RELEASE_NOTES.md` 4.2.3。

## 4.2.2（2026-12-30）— 新增迷雾声呐算法 sonar

### 变更

- **新增 `sonar`（v1，`algo_sonar@v1`）**：迷雾+同时模式的信念搜索算法。只消费服务端玩家投影，把残影 / 视野边界 / 公开补给 / 公开开局布阵汇成粒子化敌军信念（含成本口径的隐藏单位 accounting），交叉按观测在线学习的对手风格档案得到情景，在每个情景里用引擎结算镜像推演整轮行动队列做束搜索，价值函数为终局裁决分差投影 + 兵种效用 + 攻城潜力 + 威胁价值 − 暴露风险（权重全部读地图 `adjudicationWeights`）。注册表 `modes: ['fog']`、`playerCounts: [2, 3]`——迷雾算法自此达到 3 个，竞技场三人迷雾批的「≥ 3 个 fog 算法」门槛满足。详见 [档案](algorithms/sonar.md) 与 [测试报告](reports/sonar-report.md)。
- **新增 `script/sonar-arena.mjs`**：headless 交叉对战竞技场（真实引擎 + 服务端同口径投影、座位轮换、多 worker、Wilson 置信区间、逐次 decide 耗时分位数），支持 `counter:rush` / `counter:turtle` / `counter:push` 三个针对性反制对手（`tests/algorithms/sonar-counter-opponents.mjs`）与 `--params` 参数标定（`nodeBudget` 可切换为确定性模式）。
- 迷雾算法的 decide 时间预算口径：`sonar` 内部软预算 48 ms / 硬截止 60 ms（硬性上限 100 ms，留 ~40% 给 GC / 调度停顿）；`ctx.diagnostics` 回报 `truncated` / `nodes` / `sims` / `scenarios` / `source` / `internalMs`。

### 测试与验证

- 对战（本机 2026-12-30，Node 24.16 / Ryzen 7 7840HS，`script/sonar-arena.mjs --jobs 4`，每图 100 局、座位轮换）：2 人图池对 `fog-scout` **88.6%** [85.5–91.1]（harbor / paths / trench 100%、standoff 85%、dual-lanes 58%）、对 `random-fog` **100%**、对 `counter-rush` / `counter-turtle` / `counter-push` 95.8% / 100% / 91.1%；3 人 `fog-crossing` / `standoff` 各 100 局，1 个 sonar 对 2 个 `fog-scout` 分别 **79.8%** / **78.0%**（随机基线 33%）。全部 0 非法动作、0 未完赛。自博弈 300 局 50.4%（对称），`dual-lanes` 存在算法 × 地图的座位偏斜（`fog-scout` 自博弈在同图偏斜方向相反）。
- 性能：单线程整局逐次 decide（7 个地图 / 人数组合 + 最大地图满编混战的合成局面）max 61.8 ms；4 并发跑批 p99 ≤ 69 ms、max 71–82 ms。全量 `npm test`（205 文件并行）偶见单次墙钟 ~108 ms（p99 < 70 ms），为 GC / 调度停顿放大墙钟，搜索内部耗时仍受 60 ms 硬截止约束。
- 新增单测 33 例：接口 / 合法性 / 迷雾公平性 / 记忆隔离（20）、自建结算镜像与真实引擎的 6 图差分 + 失败分支覆盖（7）、旋转 / 镜像等变与座位标签无关（4）、性能压力（9），以及注册表用例。全量 `npm run build && npm test` 结果见根 `RELEASE_NOTES.md` 4.2.2。
- **未运行**：线上竞技场跑批（本机无 `rl/.venv`）、`standoff` 6 人布局、3 人局对反制对手。

## 4.2.1（2026-12-29）— 对峙之地开放迷雾变体（算法实现与注册表零变更）

### 变更

- **`standoff` 的 fog 变体进入迷雾地图池**：地图声明 `supportedModes: ["simultaneous", "fog"]`，默认仍是同时回合；fog 变体不改兵种 / 总部 / 地形，只覆盖视野（按半径 5 的紧凑棋盘压缩为侦察 3、游侠 2、步兵 2、支援 1、重装 1）、回合（18 轮、第 16 轮揭雾）与经济（基础 / 补给站收入 6）。评估控制台的迷雾池自动多出「对峙之地（迷雾+同时）」条目并按 2 人组批，`random-fog` / `fog-scout` 照常参评，算法版本号未升；三人迷雾批仍受「至少 3 个 fog 算法」限制。数值依据见 [docs/MAP_FORMAT.md](../../docs/MAP_FORMAT.md)。
- `script/fog-selfplay.mjs` 默认图池加入 `standoff` 的 fog 变体（2 人），并新增 `--players N` 以按同一张图的其他布局跑批（验证 3 / 6 人）。

### 测试与验证

- standoff fog 变体参数标定（本机 2026-12-29，fog-scout 镜像自对局，每档 100–120 局，种子 20000 / 40000）：三种布局均 0 非法、全部完赛。视野对比——默认 4/3/2/2/1 下侦察开局即可见中心（开局可见 33% 棋盘、侦察站中心可看 72%），压缩后开局每座位只见 21 格且不见中心；经济对比——沿用同时模式经济（基础 8 / 补给站 8）时平均裁决分差 314、HQ 被破 0 局，降到 6 / 6 后分差约 112–130、HQ 被破约 5–9%、领先易手约 1.1 次/局；回合对比——15 轮（分差 148、0 破 HQ）与 20 轮（分差 376）之间取 18 轮。
- **fog-scout 在 standoff 上存在出生位偏斜**：slot_4 对 slot_1 的镜像胜率随参数在 23%–77% 与 48%–52% 之间摆动；服务端视野在两座位间严格镜像（`visibleCellsFor` 旋转对齐 0/40 不对称），`random-fog` 镜像为 54/46，故偏斜来自本算法的确定性候选排序与开局路线而非地图或引擎，同构 bot 的座位胜率不作为失衡依据（同 [ALGORITHMS_NOTES.md](ALGORITHMS_NOTES.md) 的既有口径）。
- 全量 `npm test` 结果见根 `RELEASE_NOTES.md` 4.2.1。

## 4.2.0（2026-12-29）— 新增迷雾随机算法 random-fog，迷雾进入竞技场

### 变更

- **新增 `random-fog`（v1，`algo_random-fog@v1`）**：迷雾+同时模式的随机基线。枚举层与 `random-sim` / `random-royale` 共用 `algorithms/lib/random-plan.mjs`，唯一新增是 `collectAttackActions` 把服务端投影的 `game.fog.lastSeen` 残影格（敌方、`hp > 0`、一轮内）与可见敌军一起纳入随机瞄准点——`skill/fog.md` 规定残影不是目标、只有格子是合法盲射瞄准点，计划期引擎也只校验形状与射程。非 fog 对局没有 `lastSeen`，盲射候选恒为空，random-sim / random-royale 行为不变、版本号未升。注册表 `modes: ['fog']`、`playerCounts: [2, 3]`，详见 [档案](algorithms/random-fog.md)。
- **迷雾进入竞技场（评估口径变化）**：`round_robin.py` 把 `fog` 从排除表移入 `SUPPORTED_EVAL_MODES`，`evaluate_cross.py --mode` 接受 fog，`THREE_PLAYER_RULES_VERSIONS` 登记 `fog-3p-v1`；控制台 `EVAL_MODES` / 榜单 `GAME_MODES` / 页面模式表加入「迷雾+同时」。fog 批次只收注册表声明 fog 的算法（现 2 个：`random-fog` / `fog-scout`），没有随机迷雾图，地图池为 `fog-harbor` / `fog-paths` / `fog-crossing` 与 `trench-run` / `dual-lanes` 的 fog 变体；RL 模型仍不参评，fog 图保持 `modelEval: false`（含模型的批次跳过、算法对算法照跑）。**保密在评估链路同样由服务端投影保证**：`rl/training/local-worker.ts` 的 decide 通道在 fog 局按座位复用 `sanitizeGameForResponse`，算法只拿本人视角（此前该通道不做迷雾投影，直接喂全量快照会让算法透视隐藏单位，这也是 fog 一直被挡在竞技场外的原因）。
- `fog-harbor` / `fog-crossing` / `fog-paths` 的 `modelEvalNote` 与 `public/map-editor.js` 的 `FOG_MODEL_EVAL_NOTE` 改为只说明「不参与 RL 模型评估（竞技场只跑算法对算法）」；`modelEval: false` 本身不变。

### 测试与验证

- 新增 `tests/algorithms/random-fog.test.ts`（9 例：无可见敌军时瞄准残影格、残影格受形状/射程约束、可见敌军与残影同次均匀抽取、过期 / 己方 / 揭雾残影不瞄准、隐藏单位不在投影里永不被瞄准、预算 / 提交 / 攻击次数门控、注册表声明、真实 fog-harbor 按座位投影整轮入队零拒绝）；`tests/rl/local-worker.test.ts` 新增 fog 计划局整轮、模式隔离、`trench-run` fog 变体与 decide 通道投影探针（`vi.mock` 捕获喂给算法的 view：视野外敌军一个都不在 `units`、服务端私有状态与对手计划队列被剥掉、按座位各自视野）；`tests/rl/test_round_robin_modes.py` 改为 fog 接受（静态图按默认 mode、变体显式 `--mode fog`、三人 manifest `fog-3p-v1`、算法发现只含 fog 算法，并锁 2 人批拒绝仅 3 人布局的 `fog-crossing`）；`tests/api/arena-eval.test.ts` / `tests/public/arena-mode.test.ts` / `tests/public/fog-client.test.ts` / `tests/script/generateArenaLeaderboard.test.ts` 改为 fog 进目录、可启动、单独分榜。
- 竞技场冒烟（本机 2026-12-29，系统 Python 3.9 + Node 24，无 torch）：`round_robin.py --mode fog --maps fog-harbor,fog-paths,trench-run,dual-lanes --games 24 --dry-run` 列出 4 批 96 局、参评 `random-fog@v1` / `fog-scout@v1`、`rulesVersion=fog-2p-v1`；`evaluate_cross.py --player-a algo:fog-scout@v1 --player-b algo:random-fog@v1 --map fog-harbor --games 1` 正常完赛（fog-scout 胜，20 回合 / 274 动作 / `turn_limit_score`，约 3 s），记录 `mode: "fog"`。这是接入冒烟，不构成强度结论；正式跑批待有 `rl/.venv` 的机器执行。
- 全量 `npm test` 结果见根 `RELEASE_NOTES.md` 4.2.0。

## 4.1.10（2026-12-29）— 战壕 / 双线抉择变体接入竞技场（算法实现与注册表零变更）

### 变更

- **多模式图变体进入竞技场**：`trench-run` 的 royale 变体进歼灭+同时池，`dual-lanes` 的 simultaneous 变体进同时池（控制台逐模式列出带后缀条目，CLI 用 `--mode`）；`random-royale` / `echelon` / `apex` / `ark` / `bastion` 与同时模式 8 个算法照常参评，变体与默认模式同图不同榜。
- **榜单按规则版本归池**：`generateArenaLeaderboard` / `generateArenaStats` 不再按最新 `evalProfile` 过滤，同规则轴只留最高 `rulesVersion`（旧行补 `<mode>-2p-v1`），续跑名额仍按 `evalProfile` 计数，算法版本号未变。`script/balance-royale.mjs` 新增 `--mode`，`script/fog-selfplay.mjs` 图池加入 `trench-run` fog 变体。
- **断点续跑不再重放**：`evaluate_cross --skip-games` 从已入档局之后编号，双人换座按局号奇偶。

### 测试与验证

- 竞技场跑批（2026-12-29，4.1.10，`round_robin.py --jobs 4`，每对 × 每图 24 局，38 批全成功）：`trench-run` royale 240 局——apex 88–6–2（2061 ± 88）、ark 78–16–2、echelon 42–53–1、bastion 29–66–1、random-royale 0–96；`dual-lanes` simultaneous 672 局——horizon 156–12–0（2125 ± 85）、tempo-weave 143–25–0、prism 131–37–0、kriegspiel 91–77–0、dest-prob 70–98–0、tempo 41–127–0、matrix-eq 40–128–0、random-sim 0–168。
- 战壕变体 headless 标定（apex 镜像 80 局、ark 40 局，echelon / bastion / random-royale 各 8 局；fog 变体 fog-scout 2 组种子 × 40 局）：0 被拒动作、全部完赛；同构 bot 出生槽偏斜不作为失衡依据，详见 [ALGORITHMS_NOTES.md](ALGORITHMS_NOTES.md)。全量 `npm test` 结果见根 `RELEASE_NOTES.md` 4.1.10。

## 4.1.9（2026-12-26）— fog-scout 自对局图池加入 fog-paths（算法侧零行为变更）

### 变更

- `script/fog-selfplay.mjs` 的默认图池由两张扩为三张：新增 2 人 `fog-paths`（雾径寻庭，全程迷雾，20 轮，视野压到 1–2 格、低经济、四处不可部署的补给站），`--map fog-paths` 可单跑。fog-scout 实现、注册表（`algo_fog-scout@v1`）与评估口径均未改动；fog 仍不进竞技场 / RL。

### 测试与验证

- `node script/fog-selfplay.mjs --map fog-paths --games 12 --seed 20261226`（本机 2026-12-26）：12 局全部完赛、0 非法动作，均以 `turn_limit_score` 结束且双方总部存活，按出生槽 east / west 各 6 胜。12 局的决策数（218）、入队动作数（178）、击杀数（8）完全一致，只有总部伤害（130–207）与胜者随种子变化——只说明基线在该图上合法可完赛，不构成平衡结论。
- `tests/algorithms/fog-scout-selfplay.test.ts` 仍只覆盖 `fog-harbor` 与 `fog-crossing` 各 1 局；全量 `npm test` 结果见根 `RELEASE_NOTES.md` 4.1.9。

## 4.1.5（2026-12-17）— 评估决策种子、runner 恢复与 API 客户端重试

### 修复

- **同时/迷雾模式异常不再提交残缺计划**（审计第 71 条）：`algorithms/runner.mjs` 回合异常处置按规则轴分流——顺序模式保留强制 `endTurn`；同时回合（simultaneous / royale / fog）异常绝不 `endTurn`，退避重连继续本轮计划（已入队动作保留在服务端队列），连续失败 5 次退出交监管进程重拉。此前一次 `getState()` 网络抖动就会把已排队列提前提交、作废剩余行动点。SIGINT/SIGTERM 转为取消信号，取消路径两种模式都不 `endTurn`。
- **royale 镜像模型锁定语义对齐引擎**（审计第 2 条）：`algorithms/lib/royale-model.mjs` 计划时锁定初始敌人后保持锁定语义，目标在更早步骤死亡时按落空处理，不再退化为格射击命中新占格者，与引擎修复后的结算一致。
- **算法 API 客户端超时与重试**：`algorithms/lib/api-client.mjs` 每请求设整体超时（默认 20s，长轮询 `waitForChange` 按等待时长自动放宽，含 body 读取）；429 / 502 / 503 / 504 与网络错误、超时按退避重试，尊重 `Retry-After`，同一逻辑动作复用同一 `Idempotency-Key`，总耗时上限默认 60s；外部取消抛 `code='aborted'` 且不重试，超时抛 `code='request_timeout'`。算法实现、注册表与评估口径未改动。
- **评估决策种子与墙钟截断自报**（审计第 74 条）：decide ctx 新增可选 `decisionSeed` / `rng` / `diagnostics`（评估链路注入，线上 runner 不传、旧行为不变，接口说明见 `algorithms/lib/interfaces.mjs`）。`mcts` 模拟随机源改用 `ctx.rng`；`matrix-eq` 有种子时以 decisionSeed 播种且计划缓存按种子+对局实例隔离；`random` / `random-annihilation` / `random-sim` / `random-royale` 改用 `ctx.rng`；`kriegspiel` 优先以 decisionSeed 派生，不再依赖已被 worker 快照剥离的 `rngState`。`bastion` / `kriegspiel` / `matrix-eq` / `tempo-weave` 墙钟截止截断搜索时置 `ctx.diagnostics.truncated=true`（只在真正求解的 decide 自报，缓存命中不重复计数），评估记录据此与 jobs 一并归因；确定性节点预算改造未做。算法版本号未升（评估口径变化由 evalProfile 的引擎版本/内容指纹隔离计数）。

### 测试与验证

- 新增 `tests/algorithms/runner-recovery.test.ts`（动作入队后 `getState` 抛错：同时/royale/fog 不出现 end-turn、顺序模式强制结束、取消不 endTurn）与 `tests/algorithms/api-client.test.ts` 重试/超时/取消用例（503 后成功且幂等键相同、挂死请求超时失败、`Retry-After` 优先、总预算超限放弃）。
- 新增 `tests/algorithms/mcts-decision-seed.test.ts`（同种子同动作、换种子可变、无种子回退确定性）与 `tests/rl/local-worker.test.ts` decisionSeed 用例（种子回显、decisionMs/truncated 字段、matrix-eq 同种子跨 reset 同首动作、random 家族同种子同动作）；bastion / tempo-weave / matrix-eq-simulator / interfaces / registry 子集全过。

## 4.1.4（2026-12-15）— 地图/规则缺陷修复，榜单 bootstrap 按规则轴分层

### 变更

- **榜单 bootstrap 分层加入规则轴**：`buildStrata` / `buildLeague` 的分层键从 `pair|map` 扩为 `rulesKey|pair|map`，同一 mapId 下不同模式的历史对局不再互相污染置信区间；算法实现、版本号与现行数据评分不变。
- **规则轴工具拒绝原型键**：`normalizeModeRules` 对 `constructor` / `toString` / `__proto__` 等字符串返回 `null`，非法模式继续 fail-closed。

### 测试与验证

- 新增跨规则轴 bootstrap 隔离与原型键回归用例；`npm run test:rl` **415 passed / 17 skipped**，完整结果见根 `RELEASE_NOTES.md` 4.1.4。

## 4.1.3（2026-12-15）— skill 口径去策略化，算法侧零行为变更

### 变更

- 对局 skill 移除决策顺序与战术建议，改由 agent 自行判断；算法实现、注册表、评估口径与 RL 均未改动。`script/auto-standard-game.mjs` 仅改注释，`skill/ai-player.mjs` 仍为演示用贪心基线。(Power By DS4.1F1214)

### 测试与验证

- 本轮无算法侧测试改动；`npm run build`、全量 `npm test`（180 文件 / 2,221 例）通过。

## 4.1.2（2026-12-10）— 规则轴匹配，算法侧零行为变更

### 变更

- **算法能力改为按规则轴匹配**：注册表新增 `algorithmRuleKeys(name)` / `algorithmSupportsRules(name, rules)`，把既有 `modes` 声明展开为 `turn/elim/fog` 归组键。大厅 bot 接口、`algorithms/runner.mjs`、`rl/training/local-worker.ts` 与跑批发现全部改按轴校验；`algorithmSupportsMode` 保留为薄封装。
- `listAlgorithmInfo()` / `getAlgorithmMeta()` 新增 `ruleKeys` 字段（`/api/algorithms` 与竞技场参与者清单一并带上）。`modes` / `version` / `playerCounts` 与算法实现均未改动，可选范围与历史参与 id 不变。

### 测试与验证

- `npm test` 全量 **178 文件 / 2,212 例全过**；新增 `tests/algorithms/mode-rules.test.ts` 锁三份规则表一致、五预设归组键唯一、每个算法在五种预设下的支持结果与改前逐项相同，并验证同轴组合可复用声明、不同组合绝不混用。
- 整局自博弈合法性用例（echelon / shrinkroll / prism 等）仍全过，证明 runner 与 decide 通道切到轴判定后无行为变化。

## 4.1.0（2026-12-10）— 模式拆解第 0 步，展示名改名，算法侧零行为变更

### 变更

- **展示名改为按轴组合命名**（根 `RELEASE_NOTES.md` 4.1.0）：「标准」→「顺序模式」、「大逃杀」→「歼灭+同时」、「迷雾」→「迷雾+同时」。改了 `algorithms/registry.mjs` 里 `ALGORITHM_META` 的 `displayName` / `description` 文案、`algorithms/builtin/README.md` 的说明文字，以及 10 个 builtin 模块（`random` / `random-sim` / `random-annihilation` / `random-royale` / `shrinkroll` / `bastion` / `echelon` / `horizon` / `dest-prob` / `fog-scout`）与 `lib/random-turn.mjs` / `lib/random-plan.mjs` 中仅用于提示文案的展示名常量；`modes` / `playerCounts` / `version` 与算法实现均未改动。
- 注册名与参与者 id 不变（`random-royale` 仍是 `algo_random-royale@v1`，展示名改为「同时随机算法（歼灭+同时）」），历史战绩归属不受影响；榜单重算时旧 `mode` 字段仍可解析。

### 测试与验证

- `npm test` 全量 **171 文件 / 2,168 例全过**，含 `tests/algorithms/registry.test.ts` 的展示名断言与 `tests/algorithms/*.test.ts` 的整局自博弈合法性（echelon / shrinkroll / prism 等均 0 非法动作）。

## 4.0.1（2026-11-21）— 迷雾事件固化与观者游标（算法侧无行为变更）

### 更正

- 4.0.0 的 fog-scout 条目把 `game.fog.visibleCells` 列为算法输入；实际实现只用 `fog.revealed` 判断是否已揭雾，逐格 `visibleCells` 已在 4.0.0 的平衡修复中退出评分（侦察收益改用 `coverageGain`）。4.0.0 正文按发布时原样保留，本次只在此更正。
- 本版无算法行为变更：`fog-scout` 不读 `seq` / `lastEventSeq`，服务端的观者序号与事件披露固化不影响它的输入或决策；fog 仍不进竞技场/统计/RL。

## 4.0.0（2026-11-20）— 迷雾模式基线算法 fog-scout

### 新增算法

- 新增迷雾模式基线 `fog-scout`（迷雾侦察算法，v1，`algo_fog-scout@v1`，仅注册 `fog`、`playerCounts [2,3]`）：基于同时回合 plan 队列的启发式决策，只读服务端玩家投影——`game.units`（己方 + 视野内敌军）、`game.fog.visibleCells/lastSeen`、地形/总部/据点/资源/`plan.myQueue` 等公开信息，不从地图与 `config` 反推隐藏单位。优先级为「斩杀/高价值攻击 > 治疗 > 占点与总部防御走位 > 侦察前压 > 残影盲射 > 部署」，走位按兵种分工（侦察兵买视野、游侠保持射程、支援贴伤员/维修点、步兵与重装压总部），每轮入队不超过地图 `balance.actionsPerTurn`。实现见 [algorithms/builtin/fog-scout.mjs](../../builtin/fog-scout.mjs)。
- 合法性镜像与 `src/engine/planning.ts` 对齐：地形寻路（单位不挡路）、`single/line/arc` 形状与射程、部署起点/平原/补给、每单位攻击次数、行动点预算；残影只作为盲射瞄准格与威胁参考，不当作可攻击的活单位。
- `algorithms/runner.mjs` 与 `algorithms/lib/interfaces.mjs` 的 `isSimultaneousMode` 镜像补入 `fog`：REST runner 对迷雾局走 plan 入队 + `end-turn` 提交，不落进逐动作分支，也不会误用歼灭/炮火语义。
- 新增 `script/fog-selfplay.mjs`：不启 HTTP，直接驱动真实引擎跑 `fog-scout` 自对局（2 人 `fog-harbor`、3 人 `fog-crossing`）。每个座位只拿 `unitsForViewer` + `fogProjectionFor` 的投影视角，入队调用与 HTTP 同源的 `queueXxxAction`，被拒动作计入非法。脚本为 `.mjs`，入口自动以 `node --import tsx` 重入（引擎是 TS 源码），可直接 `node script/fog-selfplay.mjs --games 1`。

### 评估口径

- 迷雾不进竞技场/统计/RL：`rl/evaluation/round_robin.py` 的 `SUPPORTED_EVAL_MODES` 仍不含 fog，新增 `EXCLUDED_EVAL_MODES = ("fog",)` 并在 `resolve_mode` 明确拒绝；`load_map_modes` 仍登记 `maps/fog-*.json`，只为给出「迷雾不参评」的准确错误，避免被当成默认 standard 误跑。fog-scout 因此不会进入 `arena/matches.jsonl`、排行榜或 RL 模型对局。
- 本期只做基线合法性/完整对局验证，不产出强度评级或跨算法胜率结论；自对局原始输出仅供 T3 地图标定参考，不能与竞技场 EL0/BT 分混用。

### 平衡修复（fog-scout v1，不升版本）

- 修 `fog-crossing` 三座胜率被出生坐标绑死（east 45.0% / northwest 3.3% / south 51.7%，换布局后偏置仍跟着「西北坐标」走）。根因在启发式自身，不在图：候选 tie-break 用 `${q},${r}` 字典序，三个座位都偏向同一个绝对方向（q 越小越优先），东座因此总往中心走、西北座被推向外圈；侦察收益又直接用服务端逐格 `visibleCells` 计数，把 hex 线段光栅化在旋转下的 1~2 格差放大成固定方向的走位差。
- tie-break 改为**座位局部坐标系**：以自家总部为原点、总部→棋盘重心为极轴，用整数不变量 `dot`（沿极轴投影，越大越靠中心）与 `cross`（叉积，区分左右）排序。棋盘整体旋转时数值不变，三个座位的同构候选拿到同一组 `(dot, cross)`，排序结果互为旋转像。坐标退化（总部正好在重心）时退回距离 + 绝对坐标兜底。
- 侦察收益改用 `coverageGain`：目标格视野内、且不在其他己方单位视野内的格子数——只用公开地形与己方坐标，不依赖 `visibleCells` 的逐格光栅结果；`visibleCells` 只保留「是否已揭雾」语义。游侠的「保持射程距离」改用最近敌军距离标量（原来按数组顺序取最近单位，旋转下不等变）。
- 新增短期记忆：按 `(gameId, owner)` 记上一轮给某单位排的移动目标，下一轮没到位（`destination_conflict` / `path_blocked` / 被占）就把该格短扣 2 轮分，避免每轮把行动点重复投给同一场撞格。中央格 `(0,0)` 是旋转不动点、三座侦察兵都会把它排成最优目标；记忆把重复撞格的连带损失（`previous_action_failed` 连锁作废）压下去，但不压过占点价值（取消中央争夺反而把 2 人图拉成 28/72，已回归验证）。
- 结果（`node script/fog-selfplay.mjs --games 60 --detail`，本机 2026-11-20，LOS 修复后）：4 个种子（20261120 / 20261121 / 777001 / 20261122）每图各 60 局，**每图合计 240 局**（两图共 480 局，全部 0 非法、0 未完赛，单局 0.3–0.9s）。`fog-crossing` 三座 240 局合计 east 75 胜 / northwest 82 胜 / south 83 胜 → **31.3% / 34.2% / 34.6%**（240 局无平分）；`fog-harbor` 240 局 east 113 胜 / west 116 胜 / 11 平 → 决胜局 **49.3% / 50.7%**（各占全部 240 局的 47.1% / 48.3%，平分 4.6%）。**单种子 60 局仍会明显波动**（如种子 20261120 的 crossing 为 38.3 / 26.7 / 35.0），单轮抽样噪声约 ±6 个百分点，平衡结论只看多种子合计，不读单种子。
- 引擎侧 LOS 残差已修复（HexCore，2026-11-20）：`src/engine/fog.ts` 的 `hexLineBetween` 删掉固定 `(q+1e-6, r+1e-6, s-2e-6)` 插值偏置，改为整数有理数精确光栅化（`floorDivRem` 取整；插值点落在公共边/顶点时返回全部候选格，其中任一为 blocker 即挡视线）。候选集只由线段几何决定，随棋盘镜像与 120° 旋转等变，算法拿到的服务端投影不再带方向性偏差。验证：`fog-harbor` 单侦察兵镜像位 `(1,0)` / `(-1,0)` 各 51 格、镜像差 0 格（`对称 = true`）；`tests/engine/fog-vision.test.ts` 增两例镜像 / 120° 旋转等变回归（23 例全过）。算法本身仍只把逐格可见性当「已揭雾」语义、不写进评分，交战/威胁/防御继续走服务端投影。

### 测试与验证

- 新增 `tests/algorithms/fog-scout.test.ts`（10 例：非 fog/缺 owner/已提交/行动点用尽守卫、同视角决策确定性、源码不触碰全量旁路接口、2p/3p 整轮零非法且队列不超 AP、两张图整局完赛、攻击目标只允许可见敌军/公开总部/残影格、残影盲射与揭雾关闭）。
- 新增 `tests/algorithms/fog-scout-equivariance.test.ts`（4 例，约 30ms）：`fog-crossing` 三座位首轮计划互为 120° 旋转像、`fog-harbor` 两座位互为 180° 旋转像、同分候选的镜像夹具 tie-break 等变、合成镜像视角下 `decide` 等变且无随机源。旧版（字典序 tie-break）在该文件上 2 例失败。
- 新增 `tests/algorithms/fog-scout-selfplay.test.ts`（2 例：`fog-harbor` 2p 与 `fog-crossing` 3p 各 1 局真实引擎整局，零非法并正常终局）。`tests/algorithms/registry.test.ts` 补 `fog` 模式枚举、fog-scout 注册/版本/人数断言，并把非竞技场模式的三人数例外单独钉住；`tests/algorithms/interfaces.test.ts` 补 1 例：fog 沿用同时回合的「被拒不提交、重选后继续入队」语义。
- 2026-11-20 自对局（`node script/fog-selfplay.mjs --games 1`，种子 20261120）：`fog-harbor` 2p 完赛 20 轮（`turn_limit_score`，胜者 player_b@slot_west）、0 非法、261 次决策、221 个入队动作（move 133 / attack 74 / deploy 13 / heal 1）、0.18s、11 击杀、0 总部伤害、据点 west/west/east（按出生槽）；`fog-crossing` 3p 完赛 24 轮（`turn_limit_score`，胜者 player_a@slot_east）、0 非法、474 次决策、402 个入队动作（move 231 / attack 136 / deploy 31 / heal 4）、0.38s、23 击杀、334 总部伤害、据点 northwest/east/east/northwest（按出生槽）。另跑 `--games 6` 两张图各 6 局复核：12/12 完赛、0 非法；2p 按出生槽 east 4 / west 2，3p 按出生槽 south 4 / east 2 / northwest 0，两图都出现据点高度集中（一方 3–4 个）或 2-1 / 2-2 分裂的局面；6 局样本仍不足以做平衡结论（T3 标定另做，初步问题清单见交付报告）。

## 3.9.11（2026-11-17）— 双线抉择贴目下调、长弓回廊入榜

### 评估口径

- `maps/dual-lanes.json` 的 `balance.komi.supplies` 由 10 降到 2（该图 208 起始补给 + 0 初始单位 + 5 行动点下，贴目 10 让后手首回合多出一种 5 兵组合、先手胜率 36% 的平衡实验；口径见根 [RELEASE_NOTES.md](../../RELEASE_NOTES.md) 3.9.11 与 [MAP_FORMAT.md](../../docs/MAP_FORMAT.md)「先手贴目」）。贴目标定本身零代码改动——`parallax` / `shrinkroll` 的内置回合模拟从 `config.balance.komi` 读贴目，标定只落在地图数据；该图现有 7,801 局标准战绩（26 位参与者各约 600 局）全是贴目 10 口径，重跑前不要把旧 `dual-lanes` 分图胜率当成本版结论。
- 同时回合「长弓回廊」入榜：`longbow-gallery` 补 672 局（28 对 × 24 局换座，8 个同时回合算法各 168 局、0 平局、平均 15.59 轮），同时回合池 2,688→3,360 局。榜单由 `arena/matches.jsonl` 重算，该原始文件已退出 git 跟踪（`250e1ad`），入库产物只有 `public/data/arena-*.json`。

### 适配

- 同时回合结算镜像同步引擎的路径复核：`horizon` / `kriegspiel` / `matrix-eq` / `tempo-weave` 在执行移动前，按单位实际起点与当前真实地形重新做一次可达性检查；大逃杀的 `royale-model` 也补上同样的路径复核。计划期依赖但最终失败的 `demolish` 不再在镜像里打开通道。其余算法未改，`horizon` 的分步结算对拍与四个算法的自博弈回归均保持零偏差。
- 大逃杀结算镜像同步引擎的轮末清场：第 1 轮零单位开局的座位在步骤间不提前触发 `army_destroyed`，可先等待再部署；若本轮队列结束仍无单位才统一淘汰。`royale-model` 的对拍用例同步改为双方各 1 单位进入第 2 轮，并保留双方空队列在第 1 轮轮末 `mutual_annihilation` 的断言。

### 测试与验证

- `npm run build`、`npm run check-version` 通过；`npm test` 全量串行 154 文件 / 1,876 例全过（默认并行下 10 例负载型 5 s 超时），详见根 [RELEASE_NOTES.md](../../RELEASE_NOTES.md) 3.9.11。内置贴目回归只钉「等于旧口径一跳，除非显式标定」，`dual-lanes` 在 `TUNED_KOMI` 白名单登记为 2（[tests/public/map-editor.test.ts](../../tests/public/map-editor.test.ts)）。
- 同时回合新增 2 例回归：拆除投影失败时，穿墙移动以 `path_blocked` 失败并停留在真实起点；拆除实际成功时，同一路线仍可通行（[tests/engine/simultaneous-steps.test.ts](../../tests/engine/simultaneous-steps.test.ts)）。另新增 1 例 `royale-model` 对拍：投影拆除失败后，模型不会让后续移动穿过障碍（[tests/algorithms/royale-model.test.ts](../../tests/algorithms/royale-model.test.ts)）。
- 大逃杀新增 2 例引擎回归，并同步调整 `royale-model` 对拍：零单位开局者先等待再部署不会被第 1 步清场，双方都等待则第 1 轮轮末 `mutual_annihilation`（[tests/engine/royale.test.ts](../../tests/engine/royale.test.ts)、[tests/algorithms/royale-model.test.ts](../../tests/algorithms/royale-model.test.ts)）。

## 3.9.9（2026-11-10）— 新增大逃杀堡垒算法

### 新增算法

- 新增大逃杀模式算法 `bastion`（堡垒算法，v1，`algo_bastion@v1`，仅注册 `royale`、`playerCounts [2,3]`）：逐行动点束搜索规划整轮（束宽 10、软预算 85ms），位置价值兼顾「存活」与「进攻覆盖」——威胁场暴露惩罚之外，叠加「本格能威胁到的敌军战力」正向奖励、到最近敌人的接敌梯度（强度按地图半径自适应：开阔大图全力追击、紧凑小图收敛防过度深入）与抱团协同项，攻击对残血目标额外集火加权鼓励收人头，部署用「每点费用战力」性价比（`eff³`，偏向远程兵种避免全爆近战重装被风筝）× 军队容量边际递减。终局做一次按行动步的合法性重放（`sanitizeActions`），剔除落点占用、部署冲突与「攻击已被己方前序攻击打死目标」的空刀，保证行动点不被结算失败浪费。独立设计，不读取/导入仓库内其他算法；实现见 [algorithms/builtin/bastion.mjs](../../builtin/bastion.mjs)，设计文档见 [bastion.md](algorithms/bastion.md)。

### 测试与验证

- 新增 `tests/algorithms/bastion.test.ts`（11 例：模式/阶段/席位/淘汰/已提交/行动点守卫、两种队列接口、snowflake 与 narrow-road 真实引擎整轮所有动作均被接受、单次决策耗时上限）；注册表测试把 `bastion` 纳入三人名单。`npm run build` 通过；全量 `npm test` 除一个既有的 `tests/api/control-auth.test.ts` socket hook 超时外全绿（该失败在 stash 掉本次全部改动后照旧复现，与堡垒无关）。
- 真实引擎 harness（`script/horizon-arena.mts`，引擎 3.9.9、双人、8 局/对手、seed-base 800、2026-11-10）黑盒对战（堡垒视角 胜:负）：对 `random-royale` snowflake 8:0、narrow-road 8:0；对 `echelon` snowflake 8:0、narrow-road 4:4；对 `apex` snowflake 4:4、narrow-road 0:8；对 `ark` snowflake 0:8、narrow-road 4:4。两图对全部对手 `illegal = 0`。单次决策最大约 40 ms、均值约 17 ms，远低于 100 ms 上限（同场景 apex 峰值 600 ms+）。harness 的原始 JSONL 只落 gitignored `temp/`，该批不进榜。
- 竞技场跑批（2026-11-10，`arena/matches.jsonl` 累积、`npm run arena-leaderboard` 生成）：`bastion` 双人 **384 局 rating 1537**（胜率 46.6%，分图镜湖 1500 / 狭路 1527 / 雪花 1654 / 随机图 1374）、三人 **288 局 1482**；大逃杀双人池 432→960 局（镜湖首秀 240 局）、三人池 288→576 局（96 个完整 superblock、0 残块），`algo_bastion@v1` 自此进入双人与三人分榜。原始对局明细仍在 gitignored 的 `arena/matches.jsonl` 与 `arena/details/`。

## 3.9.5（2026-11-06）— 先手贴目金币化

### 适配

- `parallax` / `shrinkroll` 的内置回合模拟同步引擎的「先手贴目」新口径：顺序局第 1 回合里，非先手座位的第一笔补给改为地图 `balance.komi.supplies`（固定金币、代替该回合收入），缺省字段回退旧口径（按一次开局收入结算）。算法强度、决策权重与动作空间均未改，只是修正镜像账本——不同步时 `parallax` 的 `expectEquivalent` 对拍会因引擎侧多出/少掉一笔补给而漂移。

### 测试与验证

- `npm test` 全绿（149 文件 / 1763 例）：parallax 的镜像对拍与 shrinkroll 的收入对拍均覆盖贴目分支，`tests/engine/komi.test.ts` 钉住引擎侧固定金币 / `0` / 旧口径回退 / 3 人局每个非先手座各一份。

## 3.9.3（2026-11-04）— 大逃杀模式三人竞技场

### 评估口径

- 4 个大逃杀算法（`random-royale` / `echelon` / `apex` / `ark`）的 `playerCounts` 由 `[2]` 放宽到 `[2, 3]`，进入三人跑批。算法实现本身未改：雁阵、绝境、方舟都按缩圈时空与计划队列逐拍评估，不读对手人数；本版只放开准入并提供跑批能力。
- 大逃杀三人局冻结 `royale-3p-v1` 规则版本，与标准、歼灭、同时回合三份三人榜各自独立成并列感知 Plackett-Luce 分榜。三人地图池只有 `snowflake` 与虚拟随机图 `random-royale`——`narrow-road` 的 `layouts` 只有双人布局，不能进三人批；RL 模型仍是单对手观测编码，任何模式的三人局都不参评。

### 测试与验证

- 真实引擎跑完 8 个阵容×地图批次（`snowflake` 4 组、`random-royale` 4 组，共 **288 局**），48 个完整 superblock、0 残块、0 批次失败、用时 18m21s；分榜 4 个算法全部非 provisional（`apex` 1874 / `ark` 1818 / `echelon` 1407 / `random-royale` 901），每人 216 局、每座位 72 局。
- pytest 更新大逃杀 manifest 的规则版本、任务模式透传与未知模式拒绝；注册表、API、分榜与控制台回归覆盖 4 个算法的三人准入、`snowflake` 启动与「大逃杀 · 三人」分榜隔离。详见 [RL 日志](../../rl/docs/RELEASE_NOTES.md)。

## 3.9.2（2026-11-04）— 同时回合模式三人竞技场

### 评估口径

- 8 个同时回合算法（`random-sim` / `dest-prob` / `kriegspiel` / `matrix-eq` / `prism` / `tempo` / `tempo-weave` / `horizon`）的 `playerCounts` 由 `[2]` 放宽到 `[2, 3]`，进入三人跑批。算法实现本身未改：同时回合按计划队列统一结算，策略不依赖对手人数（`matrix-eq` 的 `solveTwoPlayer` 只是内部 CFR 子求解器，不是参赛人数门槛）；本版只放开准入并提供跑批能力。
- 同时回合三人局冻结 `simultaneous-3p-v1` 规则版本，与标准 `standard-3p-v1`、歼灭 `annihilation-3p-v1` 各自独立成并列感知 Plackett-Luce 分榜。三人地图池只有 `standoff` 与虚拟随机图 `random-simultaneous`——`mistpine`、`molten-throne` 的 `layouts` 只有双人布局，不能进三人批；RL 模型仍是单对手观测编码，任何模式的三人局都不参评。

### 测试与验证

- 真实引擎跑完 112 个阵容×地图批次（`standoff` 56 组、`random-simultaneous` 56 组，共 **2016 局**），336 个完整 superblock、0 残块、0 批次失败、用时 1h32m；分榜 8 个算法全部非 provisional（`tempo-weave` 1774 / `horizon` 1681 / `prism` 1680 领先，`random-sim` 1067 垫底），每人均 756 局、每座位局数均等。
- pytest 新增/更新同时回合 manifest 的规则版本、任务模式透传与不支持模式拒绝；注册表、API、分榜与控制台回归覆盖 8 个算法的三人准入、`standoff` 启动与「同时回合 · 三人」分榜隔离。详见 [RL 日志](../../rl/docs/RELEASE_NOTES.md)。

## 3.9.1（2026-11-04）— 歼灭模式三人竞技场

### 评估口径

- 5 个歼灭算法（`random-annihilation` / `shrinkroll` / `vortex` / `crucible` / `sovereign`）的 `playerCounts` 由 `[2]` 放宽到 `[2, 3]`，可与标准模式 7 个算法一样进入三人跑批。算法实现本身未改：歼灭算法本就不假设对手人数（`shrinkroll` 按 `turnOrder` 与逐对手档案规划，其余按席位枚举敌人），本版只放开准入并提供跑批能力。
- 三人准入改为按模式判定：分榜名册取「`modes` 含本模式且 `playerCounts` 含 3」的算法，歼灭三人局用 `annihilation-3p-v1`，与标准 `standard-3p-v1` 分成两份并列感知 Plackett-Luce 分榜；同时回合与大逃杀算法仍为 `[2]`。RL 模型是单对手观测编码，任何模式的三人局都不参评。

### 测试与验证

- 真实引擎三组三人歼灭阵容（`artillery-zone` 两组、`random-annihilation` 一组）全部正常终局、三个座位均实际出手；歼灭图池只有 `artillery-zone` 带三人布局（`trench-run` 是双人图），随机图 `random-annihilation` 可直接用。
- 新增 3 个 pytest 用例锁定歼灭 manifest 的规则版本、任务模式透传与不支持模式拒绝；榜单/API 回归覆盖歼灭三人分榜隔离与 `artillery-zone` 启动。详见 [RL 日志](../../rl/docs/RELEASE_NOTES.md)。

## 3.9.0（2026-11-03）— 标准模式三人竞技场

### 评估口径

- 算法注册表新增 `playerCounts` 能力声明。全部 7 个标准模式算法（`greedy` / `random` / `mcts` / `threat` / `field` / `verdict` / `parallax`）均声明 `[2, 3]`；非标准模式算法不参与三人标准局。进程内 decide 通道仍按声明校验，不能只靠界面过滤把未声明人数的算法送进三人局。
- 三人评分与双人 Bradley-Terry 完全分池：每个完整 superblock 为同一阵容、地图与种子下的正反方向各三局座位轮换，每人每个出生座位两次、先手两次，任意两者相对行动先后各三次。只有完整六局块进入并列感知 Plackett-Luce（含 L2 先验），残块隔离；同存活状态且同裁决分保持并列，不以伤害、座位或种子破平。
- 三人榜使用完整 superblock cluster bootstrap；7 个标准算法的实现本身未改，本版只新增可参评人数与实际三人跑批能力。

### 测试与验证

- 三人静态图 `multiplayer-ring` 与随机图各跑完整六局：均 6/6 完赛、1 个完整 superblock、0 残块、0 批次失败；随机图六局共享同一地图种子。排名与完整块指标由 `script/multiplayerRating.mjs` 从真实记录生成，详见 [RL 日志](../../rl/docs/RELEASE_NOTES.md)。
- 新增 `mcts` / `field` / `verdict@v2` / `parallax` 各在 A/B/C 三个出生座位实战一局（共 12 局）：全部正常终局、0 暴露动作拒绝、0 回合提交兜底；另跑 `mcts / verdict / parallax` 六局完整 superblock 互打，同样 0 失败。连同原三人六局，7 个标准算法均有真实三人整局记录。
- `npm run build`、`npm run check-version` 通过；全量 Vitest **147 文件 / 1732 例**、RL pytest **336 passed / 13 skipped**。新增回归会逐个运行 7 个标准算法的第三座位整回合，并用 2,520 局合成样本锁定 PL 求解不会因浮点噪声空转到 `maxIter`。

## 3.8.21（2026-10-31）— verdict v2 破墙路径场

### 算法实现

- **verdict v2（裁决线算法）**：`whirlpool` 的六条旋臂被墙隔断，上一版用六边形直线距离判断走位与拆墙；重装出生点相邻墙的直线距离与脚下相等（9 vs 9/10），拆墙候选恒为 0。排程在目标不可达时又退回"直线 + 0.3 抵达率"，误判 13 回合可斩首，竞技场 144 局因此是 **0 胜 96 负 48 平**（48 平是 101 回合上限，真实规则下无限僵持）。
- v2 只替换"赶路距离"：`travelField` 改为 Dijkstra，需破墙时 blocker 记 `WALL_TRAVEL_STEPS=3`；`siegeTimeline` 先走平地场、不可达才切可爆破场，不可达且不在射程内的单位退出排程、不再直线兜底；`demolishOptions` 用同一路径场比较"墙 vs 脚下"；重装专用占位场；仅在原始地图双方总部不在同一平地连通块时启用（`plainPathExists`）。裁决账本、三条线、任务分派、动作计价与部署逻辑均未改。
- 当前 7 图 ×30 局（真实引擎，种子基 1000）：vs greedy 161→191、vs threat 139→148、vs field 153→178（均 /210）；`whirlpool` 对 greedy / mcts / random 30:0、field 25:5、threat 9:21、parallax 8:22；第二套种子基 3000 的 whirlpool 为 greedy 30:0、threat 8:22、field 27:3；其余 6 图两版每图统计逐项一致。
- 竞技场标准模式（2026-10-31，7 图）：verdict v2 跑批 3,745 局后重算榜单，`algo_verdict@v2` 评分 **1929**、胜率 **87.4%**（standard 第二，榜上每参与者约 3,745 局）；`whirlpool` **144 局 108:36（75%）**，上一版同图为 0:96:48；其余 6 图逐图持平（default 92.0%、breach 98.0%、danger-close 82.0%、dual-lanes 87.7%、multiplayer-ring 90.0%，random 78.7%→77.5% 属随机图波动）。
- 榜单注册表新增历史版本登记位（`ALGORITHM_HISTORY`）与 `listHistoricalAlgorithmInfo()`：历史版本只用于解析升级前遗留的对局，不加载模块、不进大厅；登记了但没有对局的历史版本不会出现在榜单/统计里，`collectRegistry(dir, [])` 的纯模型/空清单调用也不混入历史。当前未登记任何历史版本（verdict v1 已下线并移除）。详细档案见 [verdict.md](algorithms/verdict.md)。
- 榜单/统计生成器：历史版本只在确有对局时进榜/出档案；当前版本即使无对局也保留一行未参评占位。

### 测试与验证

- `npm run build` 通过；全量 vitest **146 文件 / 1699 例**通过；`npm run check-version` 通过；headless 标定批次零非法动作。版本 `algo_verdict@v2`，榜单/统计只有 v2 一行。

## 3.8.20（2026-10-30）— 评估跑批随机图按模式拆分

### 评估口径

- 评估控制台为四种模式各加一个虚拟随机图 id：`random`（标准，沿用历史口径）、`random-annihilation`、`random-simultaneous`、`random-royale`。选中后每局现生成一张该模式的对称随机图（种子由批次盐与局对派生，同参数可复现），随机图对局按地图 id 归入对应模式的榜单与玩法统计；此前只有标准模式能跑随机图，歼灭/同时回合/大逃杀的榜只反映静态地图。
- `random` 的 reset 命令与历史逐字一致（不传 `mode`），既有标准模式随机图成绩仍可原样断点续跑；非标准模式随机图显式带 `mode`，大逃杀另带 `noTurnLimit`，与两张静态大逃杀图「只靠淘汰/缩圈收场」的口径对齐。地图 id 与同名算法属不同命名空间（`--maps` vs `--algorithms`），算法实现零改动。

### 测试与验证

- 真实引擎冒烟：三种模式共 24 局、0 批次失败（歼灭 4 个算法、同时回合 5 个、大逃杀 4 个的配对组合；大逃杀 8 局均以淘汰收场，歼灭/同时回合按各自静态图惯例可出现回合上限裁决）；`tests/rl/test_evaluate_cross_random_maps.py` 锁 reset 命令与生成配置的模式，`test_round_robin_modes.py` 覆盖四个 id 的模式解析与混批拒绝。全量 vitest 1691 例、pytest 102 例通过，详见根 `RELEASE_NOTES.md` 3.8.20。

## 3.8.19（2026-10-29）— ark 方舟算法 v1

### 新增功能

- 新增仅支持 `royale` 的 `ark` v1（方舟算法），从引擎规则独立编写，单文件零导入，不复用既有算法或策略工具；现有算法仅作为黑盒对战对手。注册为 `algo_ark` / `algo_ark@v1`，大厅、HTTP runner 与评估控制台由注册表接入。原理、参数、约束与逐项限制见 [单算法档案](algorithms/ark.md)。
- 将友军与可用落脚格建成二分图，以最小费用匹配分配不同避难位置；代价包括地形行军距离、最终安全半径、未来炮火和接敌风险，满图时允许保留原位。随后比较移动、攻击、治疗、爆破及两动作组合的行动点收益，每入队一步重新计算，不缓存跨局状态。
- 投影自己的计划前缀，计入部署补给、已占目的格、连续移动、爆破地形、攻击次数和预期伤疗；不把预计击杀当成已经腾空。部署按射程、机动、兵力容量和缩圈疏散负担计价，零兵力时优先部署；地形、兵种和炮火节奏均取本局配置及公开状态，不按地图名或对手身份分支。
- 边界：安全格匹配与两动作估值不是完整同时结算搜索，敌方命中率和威胁是启发式估计，不能保证避开隐藏计划的到达冲突；没有保证战胜全部现有或未来对手，也未实现有限回合裁决的专门末轮搜索。

### 测试与验证

- 新增 **44 项**独立规则回归和 **1 项**注册测试：包含冻结公开快照、秘密字段拒读、己方队列两种接口、零兵力首步部署、据点禁用/折扣/补给预留、投影移动/治疗/爆破、攻次限制、预计击杀避免重复开火、零攻击配置、超大与非整数伤害方差，以及两图 2 人和雪花 3/6 人真实引擎短局。另以枚举分布对闭式伤害计算做 **336 组**差分检查；超出浮点精确整数范围的方差采用连续均匀分布极限近似。
- `npm run build`、`npm test`、`npm run check-version` 及新增测试严格 TypeScript 检查通过，全量 **145 文件 / 1652 用例通过**。
- 浏览器确认评估控制台大逃杀可选方舟、标准模式不出现、单算法禁启动而选择对手可启动；真实 HTTP bot runner 完成狭路对随机算法接入局，方舟第 12 轮获胜、无 `bot_failed`。存在规则允许的到达占位/冲突及失败连锁，不将它们误记为非法入队；观战页显示和 Canvas 渲染正常，未启动写入正式榜单的跑批。

### 固定实现黑盒评估

引擎 **3.8.19**，日期 **2026-10-29**，使用未修改的公共真实引擎 harness `script/horizon-arena.mts`；方舟及三个对手均为 **v1**。仅统计最终固定实现的 **71 局**，开发调参批次和 HTTP 接入局不计入。下表均从方舟视角列 **胜 / 负 / 平**，多人局为一席方舟对其余同种对手的自由混战，不是组队赛。

| 黑盒对手 | 狭路 2 人（8 局） | 雪花 2 人（8 局） | 雪花 3 人（3 局） | 雪花 6 人 | 合计 |
| --- | --- | --- | --- | --- | --- |
| `random-royale` | 8 / 0 / 0 | 8 / 0 / 0 | 3 / 0 / 0 | 6 / 0 / 0（6 局） | 25 / 0 / 0 |
| `echelon` | 8 / 0 / 0 | 8 / 0 / 0 | 3 / 0 / 0 | 6 / 0 / 0（6 局） | 25 / 0 / 0 |
| `apex` | 4 / 0 / 4 | 2 / 6 / 0 | 0 / 3 / 0 | 1 / 0 / 1（2 局） | 7 / 9 / 5 |

- 总计 **57 胜 / 9 负 / 5 平**，66 局 `last_player_standing`、5 局 `mutual_annihilation`；双方非法入队均为 **0**，`round_guard` 截断 **0**。方舟结算期仍出现占位失败 130 次、前序失败连锁 117 次、单位已消失 78 次和到达冲突 37 次；这些是隐藏计划统一结算后的动态失败，不代表策略已经能规避碰撞。
- 双人引擎种子基数 `291903`，多人 `391903`；实际种子为基数加 `floor(index / 2) * 7919`。双人成对换座，多人按席位轮转；对 `apex` 的六人局仅覆盖前两席，不能当作完整座位覆盖。狭路对 `apex` 四组均为 A 席胜、B 席同归于尽，重复轨迹不是四份独立证据；雪花双人和三人对 `apex` 的败局表明对强对手仍有明显短板。
- harness 在同一进程调用各席位，限制 60 轮并只给公开投影；固定的是引擎种子，不保证黑盒对手内部随机源也被播种。未测试未见地图、混合对手阵容或独立留出集，不由本批次推断泛化胜率。计时与其他评估、全量测试并发，方舟所记录最大单次决策 110.6 ms、最大单轮决策累计 425.7 ms，仅为本批次观测，不作严格性能基准。
- 原始报告位于本地 gitignored `temp/ark-arena/final-*.jsonl`（12 个文件），未写入正式 `arena/matches.jsonl`。固定源码 SHA-256：`algorithms/builtin/ark.mjs` 为 `3dd2caf62dd81feb287b939072aa7ad12eb54b2240a9f1867ad0109044ff1246`；harness 为 `1478c236ae5f33d08e1e7a69423cbc1717181e0e914602e87869164fba1c23b7`。

复跑相同评估矩阵（使用新目录，避免 harness 追加写导致重复计数；不保证黑盒随机轨迹逐局一致）：

```bash
out="temp/ark-recheck-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$out"
for opponent in random-royale echelon apex; do
  for map in narrow-road snowflake; do
    node --import tsx script/horizon-arena.mts --a ark --b "$opponent" \
      --map "$map" --players 2 --games 8 --seed-base 291903 \
      --out "$out/${map}-2-${opponent}.jsonl"
  done
  node --import tsx script/horizon-arena.mts --a ark --b "$opponent" \
    --map snowflake --players 3 --games 3 --seed-base 391903 \
    --out "$out/snowflake-3-${opponent}.jsonl"
  games=6
  if [ "$opponent" = apex ]; then games=2; fi
  node --import tsx script/horizon-arena.mts --a ark --b "$opponent" \
    --map snowflake --players 6 --games "$games" --seed-base 391903 \
    --out "$out/snowflake-6-${opponent}.jsonl"
done
```

## 3.8.18（2026-10-29）— parallax 视差算法 v1

### 新增功能

- 新增仅支持 `standard` 的 `parallax` v1（视差算法），从规则与可见状态独立实现，不导入既有算法或其策略工具；现有标准算法仅作为黑盒测试对手。原理、参数、约束与逐项限制见 [单算法档案](algorithms/parallax.md)。
- 以单位完整行动组合搜索整回合，覆盖移动后攻击、攻击后撤、治疗、部署后攻击、击杀后进入腾空格及重装爆破开路；多首步候选分别接受反击情景检验，每个真实动作后重新规划，不预测或读取引擎随机状态。
- 按本局配置计算地形路径、兵种价值、据点收入/折扣/维修与裁决期限；总部防守同时考虑即时伤害与后续接敌，反击场景包含偏重攻城的假想对手。无限回合的远目标不按有限期限截断；末轮最后席位在候选排序与剪枝前先模拟占点、持有统计与裁决，不扣除不存在的下一轮反击，不硬编码地图或对手身份。
- 新增 `script/parallax-arena.mts`：完整公开投影、每席位独立 worker、固定随机种子与成对换座，支持多人自由混战及改变尺寸、轮廓、障碍、兵种和经济参数的随机挑战图；无限图达到评估上限时单列截断，不把强制裁决混入正常胜率，输出限制在 `temp/`。

### 测试与验证

- 新增 **67 项**规则差分与决策回归：公开状态不可变、秘密字段/随机状态不可读、行动点复用、部署折扣和免费攻击、治疗范围、地形覆盖与空洞、爆破开路、结束回合占点、维修/收入/持有统计、总部淘汰及裁决；包含无限回合 30 格远目标推进、末轮冒险占点立即获胜、浮点军力舍入顺序、多人末轮停手保平局和真实引擎短局。
- 浏览器确认评估控制台标准目录可选、歼灭目录不出现；本地 HTTP 创建视差对贪心对局并由真实 runner 完成，视差第 8 轮获胜，无 `bot_failed` / `action_failed`，观战显示正常、控制台无错误。该局仅作接入验证，不计入强度样本。
- `npm run build`、`npm test`、`npm run check-version` 通过，全量 **144 文件 / 1607 用例通过**；新增测试及评估脚本的严格 TypeScript 检查通过。

### 固定实现评估

引擎 **3.8.18**，日期 **2026-10-29**，harness 为 `script/parallax-arena.mts`，参评标准算法均为 **v1**。仅统计最后一次规则修正后的固定实现；开发与中断批次不计入，重复种子作回归验证、不视为独立留出集。同种子成对换座，正常胜负、截断和错误分别计数；计时含并行任务竞争，不作为严格单线程性能基准。

冻结源码 SHA-256：`parallax.mjs` 为 `d9e3576b219afc90175a9d37d705aef7bede45f7ee79dceb463ca41e6f18ffbc`；评估脚本为 `6e4db874d73982ae0b6018785d4d7b16f3fe61d56bb8965d44e1420bb6bada56`。

六个标准对手指 `greedy / random / mcts / threat / field / verdict`。下表按视差所在席位统计正常胜:负:平，截断另列，不折算成胜率。

| 地图 / 人数 | 对手 | 正常胜:负:平 | 截断 |
|---|---|---:|---:|
| default / 2 人 | 六个标准对手 | 12:0:0 | 0 |
| breach / 2 人 | 六个标准对手 | 10:2:0 | 0 |
| dual-lanes / 2 人 | 六个标准对手 | 11:1:0 | 0 |
| danger-close / 2 人 | 六个标准对手 | 12:0:0 | 0 |
| multiplayer-ring / 2 人 | verdict、threat | 2:2:0 | 0 |
| whirlpool / 2 人 | verdict、threat | 2:0:0 | 2 |
| random challenge / 2 人 | verdict、threat | 8:0:0 | 0 |
| multiplayer-ring / 3 人 | 2 个独立 verdict | 0:2:0 | 0 |
| multiplayer-ring / 6 人 | 5 个独立 verdict | 0:2:0 | 0 |
| random / 8 人 | 7 个独立 verdict | 1:1:0 | 0 |
| **合计** | | **58:10:0** | **2** |

- 共 **70 局**，零非法动作、异常或未完成局；两个截断局均为 whirlpool 对 threat，完成 60 轮后强制裁决均落后，单列而不混入正常胜负。
- 四张常规双人图合计 **45:3（93.75%）**：对 verdict 为 6:2，对 threat 为 7:1，其余四个对手各 8:0。随机挑战为两张不同参数/轮廓的配置（clipped-hex、notched-hex），每图分别对两个对手换座，不能把 8 局当作 8 张独立地图。
- 决策成本高于轻量启发式算法：默认图 p50/p95 为 **299/560 ms**，破障图 **475/970 ms**，随机挑战 **237/548 ms**；6 人环形图 **1008/2573 ms**，全样本最大 **3744 ms**。包含并行任务竞争，固定种子也不能消除按墙钟时间限额的黑盒对手在不同负载下的变化。
- 原始报告仅在本地 `temp/parallax-arena/release-*.json`，包含配置、种子、座位、逐局结果与耗时；没有写入正式竞技场战绩。

复现命令（项目根目录；`--games` 为每图每对手局数，偶数代表成对换座）：

```bash
for map in default breach dual-lanes danger-close; do
  npx tsx script/parallax-arena.mts --opponents verdict,greedy,random,mcts,threat,field --maps "$map" --games 2 --seed-base 920731 --out "temp/parallax-arena/release-$map.json"
done
npx tsx script/parallax-arena.mts --opponents verdict,threat --maps multiplayer-ring,whirlpool --games 2 --seed-base 720149 --max-rounds 60 --out temp/parallax-arena/release-extended.json
npx tsx script/parallax-arena.mts --opponents verdict,threat --maps random --games 4 --seed-base 510947 --random-preset challenge --out temp/parallax-arena/release-challenge.json
npx tsx script/parallax-arena.mts --opponents verdict --maps multiplayer-ring --players 3 --games 2 --seed-base 731017 --out temp/parallax-arena/release-ffa3.json
npx tsx script/parallax-arena.mts --opponents verdict --maps multiplayer-ring --players 6 --games 2 --seed-base 731019 --out temp/parallax-arena/release-ffa6.json
npx tsx script/parallax-arena.mts --opponents verdict --maps random --players 8 --games 2 --seed-base 731023 --out temp/parallax-arena/release-ffa8.json
```

### 强度边界

- 有限宽度的搜索和假想反击不能保证全局最优，也不能保证战胜未来算法或任意新增地图；地图适配以现有标准模式规则及公开配置契约不变为前提。
- 多人自由混战验证仅 **1 胜 5 负**，其中环形图 3/6 人均未获胜；不能将双人优势外推到多人，也未达到标准模式全部地图与人数下的全面压制。
- 开发阶段对默认图、破障、双线和单行动点地图的黑盒对抗均出现过败局；调参局与后续固定实现的验证局分别记录，不以开发小样本声称全面压制。

## 3.8.17（2026-10-29）— sovereign 统御算法 v1

### 新增功能

- **`sovereign`（统御算法）**：仅参与歼灭，依据权威规则独立设计，单文件零导入，不使用其他算法实现或策略工具；现有算法只作为不透明对手运行。注册为 `algo_sovereign` / `algo_sovereign@v1`，大厅、runner 与评估控制台由注册表接入，歼灭算法池扩至 5 个。档案见 [algorithms/sovereign.md](algorithms/sovereign.md)。
- **概率激活竞价**：枚举移动与攻击、治疗、爆破的组合，按精确离散伤害分布卷积评估至多 4 单位的齐射，计入行动点、目标格冲突和击杀后的反击减免；已激活单位及新部署单位可利用零剩余行动点下的免费后续动作。
- **多轮生存与协作**：最多前瞻 6 轮炮火，以地形路径上的最小累计炮伤估计逃逸成本；向最终安全区让出通道，重装可先移动再爆破。兵种数值、据点收益、部署折扣、行动点、裁决权重与缩圈节奏读取本局配置，不按地图名、对手名或单位 ID 分支。
- **本地评估工具**：[`script/sovereign-arena.mts`](../../script/sovereign-arena.mts) 用真实引擎黑盒对战，成对共享战斗种子并换座，支持 2–8 人与额外随机图；只向算法提供公开状态，非法动作、异常或未完成对局均以非零状态退出。报告与可选行动轨迹仅可新建于 `temp/`，不写竞技场历史或正式排行榜。

### 测试与验证

- 新增 **58 项**规则与战术回归，覆盖离散伤害全取值、不可变公共快照、名称无关性、行动点与免费后续动作、治疗范围、地形覆盖及路径阻塞、据点部署折扣、移动后爆破、隔墙让行、连续炮火撤退、增援生存估值，以及三套改变兵种/计分/炮火参数的配置和静态歼灭图全部支持人数的真实引擎短局自博弈。
- `npm run build`、`npm run check-version`、新增脚本与测试的严格类型检查通过；全量 `npm test` **143 文件 / 1540 用例通过**，评估 API **34 项**回归通过；评估 CLI 参数、输出路径边界与 2–8 人换座不变量检查通过。
- **冻结策略后的独立评估**：引擎 **3.8.17**、随机图生成器 **v1**、所有参评算法 **v1**，harness 为上述 `sovereign-arena.mts`，日期 **2026-10-29**。下表均为 sovereign 胜:负；双人静态图每图每对手 20 局，10 张随机新图每图每对手 2 局，多人组只用 `artillery-zone`、每对手 6 局，其余席位各自运行同一对手算法。

| 对手 | artillery-zone 双人 | trench-run 双人 | 10 张随机新图双人 | 三人局 | 六人局 |
|---|---:|---:|---:|---:|---:|
| random-annihilation | 20:0 | 20:0 | 20:0 | 6:0 | 6:0 |
| shrinkroll | 20:0 | 17:3 | 18:2 | 3:3 | 0:6 |
| vortex | 20:0 | 20:0 | 18:2 | 6:0 | 5:1 |
| crucible | 16:4 | 14:6 | 8:12 | 3:3 | 0:6 |
| 合计 | 76:4 | 71:9 | 64:16 | 18:6 | 11:13 |

- 种子与复现命令如下；随机图批次还包含默认两张静态图的 16 局（14 胜 2 负），这些局未重复计入表中静态组。全部最终独立批次共 **304 局，254 胜 50 负、0 平局、0 未完成、所有算法 0 非法动作及运行异常**；调参集及最后一次战术回归修正前的战绩均不混入这组评估。

```bash
node --import tsx script/sovereign-arena.mts --games 20 --seed 215501
node --import tsx script/sovereign-arena.mts --games 2 --random-maps 10 --seed 832041
node --import tsx script/sovereign-arena.mts --players 3 --games 6 --seed 312901
node --import tsx script/sovereign-arena.mts --players 6 --games 6 --seed 610101
```

- sovereign 单次决策 p95：静态双人 **9.94 ms**、随机图批次 **8.80 ms**、三人 **18.59 ms**、六人 **18.98 ms**，四组最大值 **100.16 ms**；为本机并行跑批观测值，不是实时延迟保证。浏览器确认歼灭目录显示统御、单算法不能启动、选择第二算法可启动，标准模式不显示统御，控制台无警告或错误；未启动写入竞技场历史的 UI 跑批。
- **强度边界**：静态双人对 crucible 为 **30:10**，随机新图为 **8:12**；六人局对 shrinkroll、crucible 各 **0:6**，并未全面压制现有算法，多人混战胜率也不能与双人胜率直接比较。齐射只执行首动作后重算，反击概率、协同收益和忽略未来单位占位的逃逸路径均为估计，不是完整对抗搜索，不承诺战胜未知未来算法或地图。

## 3.8.16（2026-10-29）— echelon 雁阵算法 v1

### 新增功能

- **`echelon`（雁阵算法）**：仅参与大逃杀（royale），效用 AI 单步决策。五个信息结构：①敌军落点扩散预报（停留 + 一跳/双跳 BFS 扩散，按"危险中疏散 / 接火原地开火 / 上轮移过的躲避者逃离威胁"三个可观察事实分档修正）；②精确战斗算术（均匀方差解析击杀概率、attackLock 逃逸面建模、前缀期望伤害累计进有效血量的集火、按击杀进度计价的单次命中价值、斩杀最后一单位一票支配）；③炮火圈生存调度（本轮边界挨炮格 = 危险格 ∪ 预警格，疏散效用压倒性；部署/治疗/落点全镜像引擎危险区口径；驻屯半径按全军机动能力前瞻未来安全圈）；④爆破距离场开路（以圈心为源的 Dijkstra 把"共享 blocker 邻居的 plain 格对"连成爆破传送边，牵引全军穿墙、重装拆"显著缩短场值"的墙，对任何地图形状成立）；⑤编成缺口与兵力上限（角色全部从 config.units 推导、在途部署计入缺口、兵力上限 = 行动点 +1、凹地拥挤门防堵塞）。被拒动作靠模块内「轮次 + 队列长度 + 上次发射指纹」记忆轮换次优候选。不参考仓库内其他强度算法实现、不读地图名或对手隐藏信息；设计与校准过程见 [开发笔记](ALGORITHMS_NOTES.md#echelon雁阵算法)，档案见 [algorithms/echelon.md](algorithms/echelon.md)。
- **注册与评估**：`algo_echelon` / `algo_echelon@v1`，`modes: ['royale']`；大厅、runner 与评估控制台由注册表自动接入。大逃杀模式自此有两个算法条目（`random-royale` + `echelon`）可组批跑榜。

### 变更

- **`script/horizon-arena.mts` 模式校验泛化**：从写死 `simultaneous` 改为按 `maps/<id>.json` 的 `mode` 字段校验算法注册模式，royale 地图（snowflake / narrow-road）可直接用于 headless 对拍标定；对既有 simultaneous 用法无行为变化。
- **评估控制台地图池按 `maps/` 自动生成**：控制台目录不再是手写清单，改为读取 `maps/*.json` 的 `name` 与 `mode`，四种模式共 13 张静态地图 + 「随机图」全部可选（此前漏了歼灭 `trench-run`、标准 `multiplayer-ring` / `whirlpool`，新图在界面上还露出英文 mapId）。榜单与玩法统计的地图中文名同步改为取自 `GET /api/maps`，不再各维护一份对照表。

### 测试与验证

- 新增 `tests/algorithms/echelon.test.ts`（20 例：决策门卫、零兵力部署、前缀感知的幽灵重复入队回归、锁定射击、击杀进度集火、治疗危险区镜像、预警格疏散、链式撤离、爆破开路、确定性、真实 snowflake 整轮入队校验）与 `tests/algorithms/echelon-selfplay.test.ts`（两图整局自博弈 0 非法动作、狭路断言终局）；`tests/algorithms/registry.test.ts` 补 echelon 元数据断言。
- 强度标定（真实引擎 headless 对拍 `script/horizon-arena.mts`，2026-10-29，逐局交换座位）：vs `random-royale` snowflake **30:0**、narrow-road **19:1**、snowflake 3P 1v2 **6:0**；镜像自博弈 snowflake 3:5/4 平（平局为规则允许的规避对峙、round_guard 兜底）、narrow-road 6:6 全部正常终局；全部对局 echelon 席位 **0 非法动作**；决策耗时单轮 p50 2.4–15.8ms、max 39.9ms。
- **新图开箱即用验证**：临时合成一张全新 royale 地图（开阔盘 + 花心十字墙、attacksPerUnit 2、不同炮火节奏与兵种数值，验证后删除）跑整局自博弈与对拍，echelon 零改动 0 非法；该图暴露并修复了算法地形解析优先级 bug（地形覆盖层"后者优先"语义未对齐引擎 gameIndex）。
- `npm run build` 通过；`npm test` 全量 **142 文件 / 1482 例全绿**（已含合入的 3.8.14 / 3.8.15 用例）。

## 3.8.15（2026-10-29）— crucible 熔炉算法 v1

### 新增功能

- **`crucible`（熔炉算法）**：仅参与歼灭，整回合束搜索（束宽 7、深度 ≤8）在即时执行镜像上排激活序列（让路/集火/部署免费补刀），叶值用本局 `adjudicationWeights` 计价军力差与击杀分，扣对手下回合贪心集火回推损失与逐单位缩圈时间线逃逸推演的不可避免圈伤，再加我方威慑折算与据点安全收入。独立设计、单文件零依赖，不参考/不调用其他算法，不读地图名或对手隐藏信息；一切参数取自本局 config，随机新图（含零初始单位、非零占领权重、`minimumSafeRadius: 0` 消耗战）自动适配。档案 `algorithms/docs/algorithms/crucible.md`，设计与评估见 [开发笔记](ALGORITHMS_NOTES.md#crucible熔炉算法)。
- **注册与评估**：`algo_crucible` / `algo_crucible@v1`，`modes: ['annihilation']`，大厅、runner 与评估控制台由注册表自动接入；歼灭算法池扩至 4 个（random-annihilation / shrinkroll / vortex / crucible）。本地换座标定 harness `script/crucible-arena.mts`（真实引擎进程内，成对换座、随机新图、零拒绝审计），不写竞技场历史。

### 测试与验证

- 新增 `tests/algorithms/crucible.test.ts`（9 例：模式隔离、双图双座位整局零拒绝、零初始单位随机图首回合部署回归、集火斩杀记账、危险区疏散、部署补刀真实 id 解析、独立实例确定性）；`tests/api/arena-eval.test.ts` 歼灭注册算法数同步为 4。
- 3.8.15 真实引擎本地标定（`script/crucible-arena.mts`，成对换座，2026-10-29）：固定两图对 vortex **80:0**、对 shrinkroll **75:5**（5 负全在 trench-run 消耗战残局）、对 random-annihilation **120:0**；随机新图 10 张对 vortex **21:1**、对 shrinkroll **20:2**、对 random-annihilation **22:0**；合计 **346 局 338 胜 8 负、零非法动作**，不写竞技场历史。种子、调参回退记录与已知限制见 [开发笔记](ALGORITHMS_NOTES.md#crucible熔炉算法)，不作未来必胜承诺。
- `npm run build`、`npm run check-version` 通过，全量 **140 文件 / 1459 用例通过**；竞技场评估 API 套件（33 例，含合并参与者目录）通过。

## 3.8.14（2026-10-29）— apex 绝境算法 v1

### 新增功能

- **`apex`（绝境算法）**：仅参与大逃杀，按地图数值与地形推导缩圈撤离、连续爆破开路、射程/机动/支援价值与可用行动点下的兵力规模；多情境逐步束搜索后用双人针对性回应检验计划。不调用其他策略、不读地图名称或对手隐藏队列；档案 `algorithms/docs/algorithms/apex.md`，设计与评估见 [开发笔记](ALGORITHMS_NOTES.md#apex绝境算法)。
- **注册与评估**：`algo_apex` / `algo_apex@v1`，`modes: ['royale']`，大厅与评估控制台由注册表自动接入；大逃杀可与 `random-royale` 组批。新增真实引擎本地评估脚本，支持成对换座、随机新图、独立启发式压力对手和多人自博弈，未结束局单列、不写竞技场历史。

### 测试与验证

- 35 项规则模型对拍与 19 项策略回归覆盖分步结算、炮火轮界、小数波动、信息隔离、队列缓存、残兵估值、连续障碍及重复碰撞；大厅与评估 API、桌面/移动端算法清单同步回归。
- 3.8.14 真实引擎本地标定：固定两图对随机/独立启发式各 60 胜，新随机 15 图对随机 30 胜、对启发式 29 胜 1 平，均零非法入队；六人自博弈 2 局完赛，三人 3 局到 80 轮仍未结束。种子、预算、耗时与已知败局见 [开发笔记](ALGORITHMS_NOTES.md#apex绝境算法)，不作未来必胜承诺。
- `npm run build`、`npm run check-version` 与新增脚本/测试的严格类型检查通过，全量 139 文件 / 1450 用例通过；浏览器大厅及评估选择验证通过，真实 HTTP + runner 对局绝境获胜、双方零拒绝/运行错误，未写竞技场历史。

## 3.8.13（2026-10-29）— vortex 旋涡算法 v1

### 新增功能

- **`vortex`（旋涡算法）**：仅参与歼灭，效用 AI 单步决策。按引擎公式预判 round+1 炮火安全圈，疏散出圈计正收益、进圈重罚，`hp ≤ 炮伤` 且无法撤离的"注定单位"转为免费输出；敌方 immediate/future 威胁图支撑稳杀集火与走位风筝，补给不计分口径下激进补员。不调用其他算法、不读地图名称或对手隐藏信息；设计与评估见 [开发笔记](ALGORITHMS_NOTES.md#vortex旋涡算法)，档案见 [algorithms/vortex.md](algorithms/vortex.md)。
- **注册与评估**：`algo_vortex` / `algo_vortex@v1`，`modes: ['annihilation']`，大厅、runner 与评估控制台由注册表自动接入；歼灭模式可与 `random-annihilation` 组批。

### 修复

- **评估 harness 快照缺 `game.artillery`**：headless `script/algorithm-arena.mjs` 的 `snapshot()` 未透出炮火区字段（线上 `sanitizeGameForResponse` 是透传的），`utils.inArtilleryDanger` 在竞技场对拍中恒为 false。已按线上口径补齐 `artillery` 与 `map.radius`；修复前 strict 审计报 119 次非法动作均源于此，算法侧镜像无误，修复后两算法均 0 非法。

### 测试与验证

- strict headless 对拍 `script/algorithm-arena.mjs --strict`：artillery-zone 与 trench-run 各 20 局 vs `random-annihilation` 全胜（均分 1161 / 953），vortex 席位 0 非法动作（两图合计 4816 次决策全部被引擎接受）。决策耗时 p50 0.08–0.12ms、p95 ≤ 2.03ms、max 8.4ms；战绩、耗时与已知限制详见 [开发笔记](ALGORITHMS_NOTES.md#vortex旋涡算法)。
- 竞技场 API 套件 `npx vitest run tests/api/arena-eval.test.ts`（33 场景）通过；`npm run build` 与全量 `npm test` 通过。竞技场榜单歼灭模式 vortex rating 1882 ±59（可见窗口 40W/0L）；全史口径 440W/0L（含清理前的镜像标定对局）。

## 3.8.12（2026-10-29）— 缩圈推演算法 shrinkroll v1

### 新增功能

- **`shrinkroll`（缩圈推演算法）**：歼灭模式的搜索型内置算法（shrink + rollout：按炮火缩圈时间线做回合内推演）。回合内束搜索（束宽阶梯 2 → 6 → 8、深度 4/6/8，确定性节点预算：两人局 260–700、多人局 320–620），叶值用本局 `adjudicationWeights` 的裁决分差（我方 − 最强对手，多人局次席按 `ACE_FFA_RIVAL=0.5` 折算），再扣炮火期望损失、对手一个回合内的击杀风险（`multiHitKillProbability`，多对手按 `1−Π(1−p)` 合成，两人/多人分档 `ACE_BETA` / `ACE_BETA_FFA`）与空过罚项；两人局对决赛圈做对手贪心 rollout。另含两处终局建模：炮火前瞻投影未来 K 轮安全半径（仅 `minimumSafeRadius <= 0`、即最终收满全图的图启用，权重 0.4），以及轮界裁决建模（据点流量累加 + `maxTurns` 判定，离上限不足 `ACE_ADJ_H` 轮时按趋势投影）。镜像与 `src/engine/{validation,units,combat,deployment,demolition,engine,artillery}.ts` 逐条对拍。
- **注册与档案**：注册名 `shrinkroll`（大厅 bot type `algo_shrinkroll`，竞技场参与者 id `algo_shrinkroll@v1`），`version: 'v1'`、`modes: ['annihilation']`；档案 `algorithms/docs/algorithms/shrinkroll.md`。这里的 `v1` 是对外注册版本，档案正文的 v1/v2/v3 为实现迭代编号，不改变参与者 id。
- **标定（开发期，真实引擎进程内 harness `temp/arena/bench.ts`，`--swap` 交换座位，2026-10-29）**：对 `random-annihilation` 两图各 240 局 **240/240 全胜**；对评测贪婪基线（`temp/arena/opponents/greedy-annihilation.mjs`，非仓库内算法）**100%（160/160）/ 98.75%（158/160）**；自我镜像 **50.0% / 49.7%**（各 160 局 ×2 座位）；3 人局（+2 贪婪）第一名 **90.0%（108/120）**、（+2 随机）**100%（120/120）**；未见过的随机歼灭图 **97.9%（47/48）**、改参数变体 **48/48**、6 人混战 **32/32**；全部对局零非法动作。
- **接口与耗时**：只实现 `decide`（不实现 `playTurn`），非 `annihilation` 或非 `active` 一律返回 `null`；单次决策 **4.91–10.85ms**（bench 串行）；真实 REST 服务端 + runner 子进程在 trench-run 与 artillery-zone 各跑一局均正常收场（shrinkroll 胜）。

### 测试与验证

- 新增 `tests/algorithms/shrinkroll-mirror.test.ts`（17 例：可达集、移动、攻击与击杀、单刀与多刀击杀概率、AP、部署/治疗/爆破、回合结束、轮界炮火、淘汰、`controlHold` 逐值、集火宏开关、炮火前瞻门控与 `maxTurns` 夹取）、`shrinkroll-determinism.test.ts`（6 例）、`shrinkroll-selfplay.test.ts`（5 例）；`tests/algorithms/registry.test.ts`、`tests/api/arena-eval.test.ts` 同步。
- `npm run build` 通过；`npm test` 全量 137 文件 / 1393 例全绿（数字见根 `RELEASE_NOTES.md` 3.8.12）。

## 3.8.10（2026-10-28）— 歼灭与大逃杀随机基线

### 新增功能

- **`random-annihilation`（歼灭随机算法）**：歼灭模式的随机基线，逐人轮流语义。与标准 `random` 共用轮流枚举（`algorithms/lib/random-turn.mjs`），并按引擎口径过滤炮火危险区——危险区内的部署（起点/落点）与治疗（支援兵/目标）不进候选，走进危险区仍合法。`modes: ['annihilation']`、`version: 'v1'`、参与者 id `algo_random-annihilation@v1`；档案 `algorithms/docs/algorithms/random-annihilation.md`。
- **`random-royale`（大逃杀随机算法）**：大逃杀模式的随机基线，同时回合计划队列。枚举层与 `random-sim` 共用 `algorithms/lib/random-plan.mjs`（形状瞄准、队列前缀投影、地形寻路、`attacksPerUnit`、炮火过滤）。`modes: ['royale']`、`version: 'v1'`、参与者 id `algo_random-royale@v1`；档案 `algorithms/docs/algorithms/random-royale.md`。

### 变更

- **三个随机基线改用独立条目**：标准 `random` 回归 `modes: ['standard']`，与两个新模式条目的注册名、展示名、版本、参与者 id 全部分开；历史 `algo_random@v1` 的战绩归属不变。
- **共享枚举**：轮流枚举抽到 `algorithms/lib/random-turn.mjs`，计划枚举抽到 `algorithms/lib/random-plan.mjs`；`random-sim` 改为薄入口，行为不变。
- **竞技场榜单**：`generateArenaLeaderboard` 只输出有对局的模式，声明了模式但零局的新条目不生成 0 局空榜。
- **评估链路接入歼灭/大逃杀**：`round_robin.py` 的 `SUPPORTED_EVAL_MODES` 扩为四种模式，`local-worker` 支持四种模式的进程内跑批（歼灭逐动作 + 轮界炮火、大逃杀计划队列），评估控制台两个模式改为可启动；非标准模式仍需至少 2 个该模式算法，当前各只有 1 个随机基线，启动会被拦下并说明还缺第二个算法。

### 测试与验证

- 新增 `tests/algorithms/random.test.ts`（12 例）：三个条目的载荷形态与短路、炮火区部署/治疗过滤（含「走进危险区仍合法」对照）；`artillery-zone`（歼灭）整局零非法并正常完赛、`snowflake`（大逃杀）跑满 6 轮零入队拒绝且炮火圈收缩。
- `tests/api/bots.test.ts` 补三个条目的准入/拒绝与目录回归；`tests/algorithms/registry.test.ts`、`tests/algorithms/game-utils.test.ts`、`tests/public/algorithm-picker.test.ts` 同步。
- `npm run build` 通过；`npm test` 全量通过（数字见根 `RELEASE_NOTES.md` 3.8.10）。

## 3.8.7（2026-10-27）— horizon 视界算法 v1

### 新增功能

- **horizon v1**：同时回合模式的第八个内置算法。把单轮分步结算后的棋盘投影到终局估胜率：据点到达时间模型、两轮攻城压力、下一轮威胁场与歼灭风险共同给出胜率；对手用同构贪心 / 静态开火 / 扰动贪心 / 斩首变体四套场景建模，逐行动点束搜索后再用对抗探针校验首选计划。分步结算镜像与 `src/engine/simultaneousResolve.ts` 逐点对拍零偏差；零依赖、不读地图 ID、不使用对手隐藏队列与事件史。
- **注册与档案**：注册名 `horizon`（大厅 bot type `algo_horizon`，竞技场参与者 id `algo_horizon@v1`），`modes: ['simultaneous']`，`version: 'v1'`；档案 `algorithms/docs/algorithms/horizon.md`。
- **标定与竞技场**：3.8.2 真实引擎（`script/horizon-arena.mts`，standoff / molten-throne ×4 对手 ×30 局，种子基 20261026）合计 **236:4（98.3%）**、零非法；HTTP + runner 23 局零被拒；竞技场首批归档 504 局 **297W/206L/1D（58.9%）**、评分 **1614**（2026-10-27 榜单快照）。molten-throne 对 matrix-eq 的 27:3 为斩首取胜、据点流量低于对手，属已知取舍。

### 测试与验证

- 新增 `tests/algorithms/horizon.test.ts`（24 例）与 `tests/algorithms/horizon-selfplay.test.ts`（4 例）：接口短路、缓存对账、计划期合法性镜像、分步结算逐点对拍、3.8 分步语义（跨步移动后攻击、`attacksPerUnit`、失败连锁、`wait`）、治疗镜像、多席位与通用性自查；双人两图与 3/6 人抽样整局零非法。
- `npm run build` 通过；`npm test` 118 文件 / 1087 例全绿。

## 3.8.6（2026-10-25）— mistpine 与竞技场工具链

### 新增功能

- **mistpine 进入同时回合算法池**：新增 34v34、零经济、总部禁部署、每轮 12 行动点的同时回合地图；同时回合评估与竞技场地图池扩至 standoff / molten-throne / mistpine。
- **竞技场平均决策耗时**：模式评分榜与参与者画像新增该列，跑批逐动作记录决策墙钟耗时（含被拒重选与计划提交）。
- **评估控制台清空旧局**：可按模式 / 地图 / 参与者筛选并 dry-run 预览后删除 `arena/matches.jsonl` 中的命中对局，跑批进行中拒绝。

### 测试与验证

- 新增 mistpine 地图加载与开局回归、决策耗时聚合回归与清空旧局接口回归；`npm run build` 通过，`npm test` 116 文件 / 1056 例通过，`tests/rl` pytest 73 通过。

## 3.8.5（2026-10-24）— tempo-weave 经纬算法 v1

### 新增功能

- **tempo-weave v1**：同时回合模式的第七个内置算法。以「哪个单位完成什么任务、需要几个行动点、结束后能否存活」为决策单位——先生成变长任务（直接射击、区域治疗、占点、跨步接敌后射击、脱离火力圈、攻城接近、开路），再在共享行动点预算内按收益/成本竞价排程（按已用行动点分桶的有限宽度搜索，650ms 软预算），并用独立实现的分步结算镜像做己方队列的静止参照投影；三席及以上按逐敌方席位的火力包络与己方 HQ 剩余 HP 提高回防紧迫度。实现零导入、不读取地图 ID、不使用对手隐藏队列。
- **注册与档案**：注册名 `tempo-weave`（大厅 bot type `algo_tempo-weave`，竞技场参与者 id `algo_tempo-weave@v1`），`modes: ['simultaneous']`，`version: 'v1'`；档案 `algorithms/docs/algorithms/tempo-weave.md`。
- **竞技场跑批**：新增 528 局（11 个对阵 ×2 图 ×24 局），`arena/matches.jsonl` 36,480 → **37,008** 局；同时回合分区 480 → **1,008 局**、参与者 5 → **7**。tempo-weave 首战 **288:0**、Bradley-Terry 评分 **2355** 第一；tempo 288 局 **134W/154L**、评分 **1444**；prism 扩至 288 局 **229W/59L**、评分 **1839**（3.8.3 首战 192 局 181:11 / 1977，转为历史快照）。标准榜 36,000 局不变。

### 测试与验证

- 新增 `tests/algorithms/tempo-weave.test.ts`（74 例）：接口与席位短路、信息隔离、前缀缓存与撤回/重排/外部插入 wait 的失效、随机合法计划与镜像对拍、规则边界回归。
- 新增 `tests/algorithms/tempo-weave-selfplay.test.ts`（5 例）：standoff / molten-throne 双人整局、standoff 三人与六人整局零 API 拒绝并正常完赛；坐标平移、异形缺格、数值与行动点扰动后仍能完赛。
- 3.8.5 集成复验：新增回归 79 项全部通过；真实引擎抽样两图 × kriegspiel / dest-prob × 各 2 局换座 **8:0**、API 拒绝 0；真实 HTTP 链路 3 局全部正常完赛、动作拒绝 0。
- `npm run build` 通过；`npm test` 116 文件 / 1040 例全绿。

## 3.8.4（2026-10-24）— tempo 时序掌控算法 v1

### 新增功能

- **tempo v1**：同时回合模式的第六个内置算法。把队列位置（结算拍）当成决策变量：先为每个敌军推一条最可能的行为剧本（抢点 / 原地开火 / 残血撤退 / 推进）并逐拍投影位置；再把敌方预测射击与可及火力区叠成「第 k 拍 × 格子」的威胁时间线，移动候选按落地拍起的累计暴露计价；最后读 `adjudication` 分差与剩余轮数调节攻守（领先收敛避险、落后加压求变、末轮把补给换单位），按价值把动作排进具体拍——斩杀与锁定射击抢早拍，占点到达与治疗压末拍，部署抢先当墙。全部数值读 `config` / `adjudication`，无 `mapId` 分支，同一实现覆盖 `standoff` / `molten-throne`。
- **注册与档案**：注册名 `tempo`（大厅 bot type `algo_tempo`，竞技场参与者 id `algo_tempo@v1`），`modes: ['simultaneous']`，`version: 'v1'`；档案 `algorithms/docs/algorithms/tempo.md`。首发前修复同一单位反复折返的排程问题。

### 测试与验证

- 新增 `tests/algorithms/tempo.test.ts`（11 例）：无座位 / 已提交 / 行动点用尽短路、锁定射击瞄敌人当前格、移动后按投影站位取瞄准格、支援兵治疗受伤友军、侦察兵抢可达据点、被拒动作重排、反折返，以及真实 `standoff` 双方整轮计划逐条通过引擎入队校验并连续 5 轮零非法。
- 新增 `script/tempo_benchmark.mjs`：真实引擎进程内跑批，投影口径与 `rl/training/local-worker.ts` 的 decide 通道一致，支持算法名或 `.mjs` 路径对打。
- 2026-10-24 标定（每对 60 局 = standoff 40 + molten-throne 20，双方零非法动作）：对 random-sim **100%**、dest-prob **55.0%**、kriegspiel **50.0%**、matrix-eq **43.3%**；按图 molten-throne 85–90%、standoff 32–40%（40/20 局样本的置信区间约 ±15 个点）。
- `npm run build` 通过；`npm test` 114 文件 / 961 例全绿。

## 3.8.3（2026-10-24）— prism 棱镜算法 v1

### 新增功能

- **prism v1**：同时回合模式的第五个内置算法，路线为**整轮联合队列束搜索**——每层扩展一个行动点的移动/攻击/治疗/部署/爆破/待命候选，对 `press` / `mobile` / `objective` / `hold` 四种对手行为假设分别运行同步结算镜像，再按本局裁决权重和“加权均值 + 最差情境惩罚”保留完整计划。镜像覆盖队列前缀投影、地形 BFS、同一步到达冲突与腾格依赖、部署/移动、形状攻击、`attackLock`、治疗、`attacksPerUnit`、级联失败、同步死亡与总部淘汰；本回合新部署单位可被攻击但不会在同轮获得后续动作。
- **通用性约束**：不依赖或路由任何现有算法；不读取 `mapId`、不按地图名分支；仅使用公开快照与己方 `myQueue`。地图差异全部来自 `config` 的兵种、形状、部署、据点、裁决权重与炮火危险区。
- **注册与档案**：注册名 `prism`（大厅 bot type `algo_prism`，竞技场参与者 id `algo_prism@v1`），`modes: ['simultaneous']`，`version: 'v1'`；档案 `algorithms/docs/algorithms/prism.md`，README / 开发指南 / 算法总览同步。
- **竞技场跑批**：prism 对 4 个同时算法 ×2 图 × 每对阵 24 局，8 批共 192 局全部入库；**181:11**（standoff 96:0、molten-throne 85:11；对 random-sim 48:0、dest-prob 46:2、kriegspiel 46:2、matrix-eq 41:7），同时榜 Bradley-Terry 评分 **1977** 暂居第一；样本为双人、两图、固定算法池。

### 测试与验证

- `tests/algorithms/prism.test.ts` 2 例：接口短路与整轮计划缓存续吐。
- `tests/algorithms/prism-selfplay.test.ts` 3 例：standoff / molten-throne 双人整局、standoff 三人前四轮，零非法动作。
- 真实引擎换座冒烟（3.8.3、`evaluate_cross.py`、每对阵每图 2 局）：horizon 8:0、matrix-eq 4:0、kriegspiel 2:0，合计 14:0；仅 7 组 ×2 局，不作稳定优势结论。
- `npm run build` 通过；`npm test` 113 文件 / 950 例全绿。

## 3.8.2（2026-10-23）— 同时回合评估链路

### 新增功能

- **评估控制台支持同时回合**：`/api/arena/eval/start` 按地图 `mode` 接受 `simultaneous` 批次（standoff / molten-throne）并拒绝混模式，地图、算法与模型清单随模式联动；`round_robin.py` 新增 `--mode`。
- **进程内评估链路适配同时回合**：`rl/training/local-worker.ts` 支持队列动作与按座位脱敏，`evaluate_cross.py` 支持逐轮入队、提交与统一结算。
- **同时回合首轮榜单**：288 局跑批全部入库，新增 4 名参与者各 144 局；榜首矩阵均衡 1730、兵棋推演 1692、落点概率 1676、同时随机 903（2026-10-23 快照）。

### 测试与验证

- `npm run build` 通过；`npm test` 111 文件 / 944 例、`npm run test:rl` 73 例通过；288 局跑批 0 失败。

## 3.8.1（2026-10-23）— 同时回合算法 v2：3.8.0 分步引擎适配

### 变更

- **random-sim 升级到 v2**：移除“一单位一轮一动作”保守枚举，同一单位可跨行动点连续行动；攻击/治疗/移动按队列前缀的投影站位计算，移动改为只按地形 BFS（单位/总部不挡路），部署/移动按投影后空位判断，并遵守 `balance.attacksPerUnit`（默认 1）。仍保持均匀随机策略，不引入启发式。
- **kriegspiel 升级到 v2**：镜像对象从旧 `resolveRound` 换成 `simultaneousResolve.ts:resolveRoundSteps`——级联失败、到达判定与依赖传播、同一步腾格/交换、`attackLock` 按计划时刻锁定、逐步死亡、终局轮跳过占点；计划校验改为队列前缀投影，候选生成逐行动点重算，新增 `wait` 与 `demolish`，搜索邻域扩展为换步/删步/插 `wait`/交换相邻步/追加，敌方计划改为有序采样。
- **matrix-eq 升级到 v2**：重写分步结算镜像、投影站位/地形寻路校验与组合动作生成（move→attack、attack→move、两连移、移动+治疗）；新增自适应利用混合（γ = min(0.45, 0.12×实证轮数)）与池内精修（≤8 个有界变异）；`round_resolved` 按步序重建敌方计划。
- **dest-prob 升级到 v2**：按 3.8 分步引擎重写候选生成——队列前缀投影站位、同一单位跨行动点连续行动、地形寻路（单位/总部不挡路）、`attacksPerUnit` 攻击上限、投影空位部署与重装爆破；治疗按投影站位并去重。保留解析式对手落点模型，不做整轮模拟。同 harness 对 v1 50/60（83.3%）、对 random-sim 60/60。
- **算法 runner 支持 `wait`**：`algorithms/lib/api-client.mjs` 新增 `wait()`，`algorithms/lib/interfaces.mjs` 的 `decide` 分发新增 `case 'wait'`，算法可主动把关键动作对齐到更晚行动点。

### 修复

- random-sim 修复 3.8.0 规则下行动点用不满、枚举口径与引擎不一致的问题。
- kriegspiel v2 修复旧镜像的整轮单发语义；但 `destination_occupied` 候选未排除敌军当前占位，实测 17.1–23.1 次结算失败/局，已记录为已知短板，待 v3 修复（详见 `algorithms/kriegspiel.md`「已知限制 #2」）。

### 测试与验证

- `random-sim`：18 个单测（形状瞄准、治疗瞄格、AP、同单位多动作、`attacksPerUnit`、投影站位、目的格去重、部署预算、炮火过滤、真实 standoff 整轮合法性）。
- `kriegspiel`：真实引擎逐点对拍 40 个局面零偏差；standoff / molten-throne 各 30 局 ×3 对手共 180 局零非法；对 random-sim 60:0、对 dest-prob 52:8（86.7%）、对 matrix-eq v2 29:31（standoff 27:3、molten-throne 2:28 为已知斩首短板）；v1 同 harness 基线对 dest-prob 43.3%、对 matrix-eq 31.7%，适配价值 +43.4pp / +16.6pp，v1↔v2 直接对打 35:25（p=0.245）未达显著。
- `matrix-eq`：镜像裁判（2026-10-23 修复后复跑，standoff 30 局、交替座位）v2 vs v1 **24:6（80.0%）**、vs kriegspiel v1 11:19、vs dest-prob v1 14:16、vs random-sim 30:0；对当前 v2 kriegspiel / dest-prob 各 7:23。v1 对照 120 局零非法；单次 decide 2.3–3.2ms；冒烟 107 动作零非法、单轮最大 47ms。
- `dest-prob`：14 个单测覆盖落点分布/冲突规避/预测射击/arc 治疗/部署/原地占点/同单位多动作/队列投影攻击/地形寻路/`attacksPerUnit`/真实两图整轮入队；整局自博弈两图零非法。真实引擎同 harness 30 局/图：对 random-sim 60/60，对 v1 50/60（83.3%），对 kriegspiel v2 21/60、对 matrix-eq v2 23/60（抽样）。
- `npm run build` 通过；`npm test` 111 文件 / 939 例全绿（dest-prob v2 加入后单测数见主项目测试记录）；四份算法档案新增/补齐 `v1 → v2` 五段式版本说明。

## 3.8.0（2026-10-22）— 同时回合改为按行动点分步结算

### 变更

- **队列位置就是行动点**：所有玩家的第 k 条动作同时结算完再结算第 k+1 条；同一单位可跨行动点连续行动，每个行动点每人仍只能执行一条动作；`round_resolved.results` 与动作事件新增 `step`，`round_resolved` 新增 `steps`。
- **新增 `wait`**：消耗 1 行动点、不做任何事，用于对齐关键动作；`POST /api/games/:id/plan/wait`。
- **每单位每轮攻击上限**：地图 `balance.attacksPerUnit`（默认 1），入队/重排/撤回/结算四层校验，超出 `attack_limit_reached`。
- **到达与失败语义**：同一步先移出再移入，允许交换/链式腾格；硬失败级联作废该单位本轮后续动作（`previous_action_failed`），攻击落空/治疗无人不触发级联；占用/地形判定延迟到结算，计划期只做结构性校验。
- **计划操作**：新增 `POST /plan/reorder` 原子重排；`plan/revoke` 撤回后按新顺序重放校验，依赖被撤动作的撤回会被拒绝。

### 算法影响

- 所有同时回合算法的旧镜像进入适配期：random-sim、kriegspiel、matrix-eq 在 3.8.1 升 v2；`dest-prob` 在 3.8.0 时仍按旧“一单位一动作”口径运行，3.8.1 已升 v2（见上），3.7 的 100:0 等数据只代表旧规则。
- 算法档案新增规则镜像章节，明确计划期投影、地形寻路、`attacksPerUnit` 与失败连锁语义。

### 测试与验证

- 新增 `tests/engine/simultaneous-steps.test.ts`，覆盖逐点推进、移动到总部失败、跨步腾格、敌方腾格后进入、移动失败连锁、同步交换/链式腾格、`wait` 对齐、部署填格、爆破后移动、阵亡单位后续动作与提前终局。
- `npm run build` 通过；`npm test` 110 文件 / 927 例全绿。

## 3.7.5（2026-10-22）— matrix-eq 矩阵均衡算法 v1

### 新增功能

- **matrix-eq v1**：把每轮升维成「计划组合 × 计划组合」矩阵博弈——我方 10 个候选整轮计划（6 种策略人格 + 4 个随机权重）与敌方镜像计划（含 `round_resolved` 事件史重建的真实计划）逐组合跑镜像结算器算支付，用 CFR 自我对弈求均衡混合，再按 ε=0.15 与“对实证分布的纯最优响应”混合后抽样；`decide` 每轮首次调用求解并缓存整轮计划，之后逐动作吐出。
- 注册键 `algo_matrix-eq`，`modes: ['simultaneous']`；大厅算法下拉与 `/api/algorithms` 由注册表自动带出；档案 `algorithms/docs/algorithms/matrix-eq.md`。

### 测试与验证

- `tests/algorithms/matrix-eq-selfplay.test.ts`：standoff / molten-throne 两人局与 standoff 三人局，整局零非法并正常完赛。
- 无服务器脚本：`script/matrix_eq_smoke.mjs`（116 动作零非法、无 NaN、同局同轮可复现、单轮最大 61ms）与 `script/matrix_eq_benchmark.mjs`（镜像裁判、真随机掷骰 + 引擎回合生命周期）。
- standoff 2 人局各 30 局（交替座位）：matrix-eq 对 random-sim 30:0、对 dest-prob 14:16（顺序对照合计 25:35，p≈0.20）、对 kriegspiel 8:22；150 局零非法，单轮求解最大 173ms。
- 真实服务器端到端：standoff 双 matrix-eq bot 完成 15 回合裁定（149 个动作、30 次提交，零 `action_failed` / `bot_failed`）；`npm test` 109 文件 / 902 例全绿。

## 3.7.4（2026-10-22）— 竞技场按玩法模式分榜

### 变更

- Arena 榜单数据改为 `modes[]`，按地图 `mode` 拆成独立评分池；页面新增模式切换条，地图池、参评者、对位矩阵、KPI 与玩法统计跟随模式。
- 算法按 `ALGORITHM_META.modes` 只进入支持的模式；`/api/arena/participants` 返回算法 modes；评估控制台按模式分组，但进程内跑批仍只支持 standard。

### 测试与验证

- 新增 `tests/public/arena-mode.test.ts`，扩展 `generateArenaLeaderboard` / `generateArenaStats` 的模式分组、算法隔离与档案评分测试；`npm test` 108 文件 / 898 例全绿。

## 3.7.3（2026-10-22）— kriegspiel 兵棋推演算法 v1

### 新增功能

- **kriegspiel v1**：把整份计划放入镜像 `resolveRound` 的 JS 单轮结算器真实结算，按 `objective` / `aggressive` / `random` 三种对手性格做蒙特卡洛 rollout，以「均值 − λ·标准差」风险调整分选择计划并爬山精修；复用 dest-prob 的 `computeAim` / `enumerateAims` 与落点模型。
- 注册键 `algo_kriegspiel`，`modes: ['simultaneous']`；档案 `algorithms/docs/algorithms/kriegspiel.md`。

### 测试与验证

- `tests/algorithms/kriegspiel-selfplay.test.ts`：真实 standoff / molten-throne 对局中每个 `decide` 输出均可入队，零非法动作。
- headless 标定（交替先手，各 30 局 ×2 地图 ×2 对手）：对 random-sim 60/60、对 dest-prob 34/60（56.7%），240 局零非法；单轮搜索约 20ms、缓存命中时 `decide` 约 2–3ms。
- `npm test` 107 文件 / 888 例全绿。

## 3.7.2（2026-10-22）— Destination Probability 落点概率算法

### 新增功能

1. **落点概率算法（dest-prob）**：同时回合模式的第二个内置算法 `algorithms/builtin/dest-prob.mjs`（注册键 `algo_dest-prob`，`modes: ['simultaneous']`）。它把同时回合的隐藏计划当成分布问题：先为每个敌军建立"原地 + 可达格"的落点概率（占点引力、火力机会、我方威胁、支援锚点、原地惯性，softmax 归一化），再据此计算预测射击（覆盖格上的出现概率 × 伤害）、目的格冲突风险（同一格被多人声明会一起失败）与每个候选落点的期望承伤。据点按裁定流量权重 × 预计持有回合 + 收入计价，因此开局会优先铺开占点。与 threat/field 的静态威胁表不同，dest-prob 的核心输入是"敌人下一步会站哪"；与 mcts 不同，它不做整局模拟，单步毫秒级。
2. **注册与入口**：注册表 `ALGORITHM_META` 新增 dest-prob 展示元数据；大厅算法下拉、`/api/algorithms` 与 bot 接口由注册表自动带出，无需另立清单。

### 测试与验证

- 新增 `tests/algorithms/dest-prob.test.ts` 9 例：敌军落点分布把可占据点排在原地之前、冲突规避、预测射击空格、arc 治疗、部署、原地占点、提交/无座位/AP 短路，以及真实 standoff / molten-throne 的整轮入队校验。
- 新增 `tests/algorithms/dest-prob-selfplay.test.ts` 2 例：standoff 与 molten-throne 整局互相对弈，零非法动作并正常完赛。
- `tests/algorithms/registry.test.ts` 与 `tests/api/bots.test.ts` 补 dest-prob 的 modes、展示名、版本与大厅添加断言；dest-prob 测试补同单位多动作、队列投影攻击、地形寻路、`attacksPerUnit` 与整局自博弈。
- headless 自博弈（`temp/dest-prob-100.mts`，逐局交替先手、种子基 1000）：vs random-sim 在 standoff / molten-throne 各 100 局 **100:0**、零非法动作；两图场均击杀 3.10 / 0.96（random-sim 0.23 / 0.01），场均裁定分 1105.10 : 280.13 / 3503.22 : 671.14；种子基 5000 复测各 100 局同样 100:0；3 人 standoff 10:0、6 人 standoff 5:0（零非法冒烟）。

## 3.7.1（2026-10-21）— 取消过期模型机制

### 变更

- **模型参评口径**：`v2.3.2@340K`、`v2.5.0@2M`、`v2.6.0@3.6M` 不再有独立过期状态，`rl/models/` 下 19 个可加载模型全部恢复参评；`GET /api/rl/models` 不再过滤，`round_robin.py` 自动发现不再排除过期模型（单图 300 批 / 7,200 局）。
- **竞技场与统计**：页面移除「显示已过期」开关与归档表，榜单/统计 JSON 移除 `expired` 系列字段与 `payload.expired` 段；`arena/model-status.json`、`script/expireArenaModels.mjs`、`npm run arena-expire` 及对应测试删除，模型状态只保留推荐 / 历史 / 作废。

### 测试与验证

- 删除 expired 相关测试与脚本；`rl/docs/MODELS_NOTES.md` 与 Docker 打包同步。

## 3.7.0（2026-10-20）— 算法客户端幂等与长轮询

### 变更

- 所有玩法写接口支持可选 `Idempotency-Key`，同键同 body 回放首次响应，同键不同 body 返回 409；算法客户端与 RL 环境为每个逻辑动作生成并复用键。
- 新增 AI 长轮询等待端点 `GET /api/games/:id/wait`；`wait-turn.mjs`、算法 runner 与 RL runner 改为优先长轮询、旧服务器回退轮询。
- bot 子进程监管与凭证传递：token 改环境变量，异常退出退避重启，最多 3 次后写 `bot_failed` 事件。

### 测试与验证

- 新增幂等回放/冲突/降级、wait 超时/唤醒/鉴权、状态投影/304、生命周期归档等 12 例；`npm test` 103 文件 / 869 例全绿。

## 3.6.0（2026-10-10）— 裁决分重构与 verdict 同步

### 变更

- 裁决分改为「对总部伤害 + 己方总部生命 + 据点流量 + 军力价值 + 补给 + 击杀价值」，移除行动功绩分；补给权重归零，新增击杀价值权重；同时回合按 turnOrder 归属致命一击，环境击杀无归属。
- **verdict** 同步新口径：局势评估加入击杀项与据点流量混合，lethal 打击按目标造价 × 击杀权重加分；竞技场与自动对局统计列由 `merit` 改为 `kills`。
- 3.5.x 的标准算法胜率全部变成旧计分口径；引用历史数据时必须标注，不可与 3.6.0 之后数据直接比较。

### 测试与验证

- `npm test` 729 例全绿；新增 11 例覆盖击杀归属、过量击杀、炮火击杀无归属、据点流量混合、旧回放口径边界等。

## 3.5.12（2026-10-06）— 算法按模式注册隔离 + 同时随机算法

### 新增功能

1. **同时随机算法（random-sim）**：首个同时回合（simultaneous）模式算法 `algorithms/builtin/random-sim.mjs`。与标准 random 同宗的随机基线：每轮从所有合法**计划动作**中随机入队，返回 null 即提交。适配同时模式的核心语义——攻/治按 `attackShape`/`healShape` 瞄准格子（single/line/arc）、一单位一轮一动作、队列长度即行动点、部署预算扣减已排队花费、己方目的格认领去重；座位经 `ctx.owner` 传入（同时模式没有 `turn.currentPlayerId`）。所有枚举镜像 `planning.ts` 入队校验（形状瞄准、一单位一动作、目的格认领、部署预算扣减、炮火危险区）——被拒动作会让 runner 空耗重问配额与请求往返，故按镜像直接过滤，不依赖服务器拒绝来发现非法动作。

2. **算法按对局模式注册，不同模式不能混用**：注册表 `ALGORITHM_META` 新增 `modes` 字段（缺省 `['standard']`，存量 6 个算法显式标注），是全链路的唯一口径：
   - 大厅 bot 接口 `POST /api/games/:id/bots/algorithm` 按算法 modes 校验对局模式，不匹配返回 400 `bot_not_supported`（文案列出算法支持的模式与当前模式）；
   - `algorithms/runner.mjs` 启动时按注册表 modes 校验（替代原硬编码 standard-only），并支持同时模式的行动等待（`phase === 'active' && !plan.committed.includes(side)`）；
   - `rl/training/local-worker.ts` 的 decide 通道拒绝模式不匹配的算法（`reset` 的 standard-only 保留——apply 通道只实现标准语义）；
   - `rl/evaluation/round_robin.py` 的算法发现只取支持 standard 的算法（评估地图池全是标准图）；`/api/arena/participants` 同步过滤；
   - 前端「算法类型」下拉（play.html / play-m.html）由写死的静态清单改为打开对话框时拉取 `/api/algorithms` 并按当前对局模式过滤——消除了注册表之外的第三份算法清单。

3. **接口适配**：`runAlgorithm` 新增第五参 `ctx`（透传为 decide 第三参，存量算法签名不变）；`GameApiClient` 新增 `attackCell` / `healCell`（攻/治瞄格变体，与按目标 id 的原方法并存，interfaces 按 payload 形态自动分发）；`game-utils.deployOrigins` 排除 `canDeploy: false` 类型的据点（与引擎 `deployOriginFor` 同口径，molten-throne 仅前线基地可部署）。同时回合模式下动作被服务器拒绝（非 429）不再跳出循环提前提交计划——记住被拒动作、刷新状态让 decide 重选（同一被拒动作不重复请求服务器），重问与被拒合计 20 次即带已排计划提交兜底；逐人轮流模式保持「失败即结束回合」行为不变。

### 测试

- 新增 `tests/algorithms/random-sim.test.ts`（16 用例：line/arc/single 瞄准合法性、arc 治疗瞄格、AP 门控、已提交短路、无 ctx.owner 短路、一单位一动作、目的格认领、部署预算扣减、炮火危险区过滤四用例（部署出生点 / 落点、治疗施放者 / arc 覆盖扇形，均先用引擎入队校验交叉证实拒绝场景真实存在），以及真实 standoff 对局上「枚举动作全被引擎入队校验接受 + 双座提交后正常结算进下一轮」的整轮回归）；新增 `tests/algorithms/registry.test.ts`（注册算法 modes 完整性）与 `tests/algorithms/interfaces.test.ts`（5 用例：同时模式动作被拒后继续决策入队且最终只提交一次、同一被拒动作按上限重问且不重复请求服务器、连续多个动作被拒有上限兜底、轮流模式失败即断行为不变、429 原样抛出不提交）；`tests/api/bots.test.ts` 补模式隔离三用例与 `/api/algorithms` modes 断言；`tests/api/arena-eval.test.ts` 断言参评清单不含 `algo_random-sim`；`tests/rl/local-worker.test.ts` 补 decide 通道模式混用拒绝用例。

## 3.5.11（2026-10-06）— forge→molten-throne：同时回合地图池变化

### 变更

- 标准图 `forge` 下线并替换为同时回合图 `molten-throne`；旧 `forge` 上的标准算法对拍（含 verdict vs threat 10:20）失效，不能作为当前强度依据。
- 同时回合地图池定型为 `standoff` / `molten-throne`；后续同时算法（random-sim、dest-prob、kriegspiel、matrix-eq）均按这两张图标定。

## 3.5.4（2026-09-18）— Verdict 裁决线算法

### 新增功能

1. **Verdict 裁决线算法**：新增反向规划（backward induction）AI `algorithms/builtin/verdict.mjs`，算法 AI 从 5 个扩展到 6 个。与既有四个算法的根本区别是**前向打分 → 反向规划**：不评估"这一步好不好"，而是先选"这局我用哪条线赢"，再从那个终局倒推出本回合每个单位的任务与期限。
   - **裁决账本（所有动作的共同货币）**：引擎终局裁决分是可解析的（`src/engine/engine.ts` `scorePlayer`），算法把每个动作折算成"能改变多少裁决分"。权重随地图走（`default` 5/2/90/2/1，`danger-close` 20/1/30/1/0），于是"打总部远比打单位值""拿一个据点 = 击杀一个满血步兵""部署一个步兵净赚 45 分"这些结论是**读出来的，不是配出来的**，换图自动改变。
   - **三条裁决线**：斩首 `decap`（总部归零 = 立即获胜，价值拉满）/ 磨平 `wear`（打不光就换总分，总部伤害是裁决里权重最高的可累积项）/ 裁定 `hold`（守住分差到期末）。
   - **反向排程（核心）**：`siegeTimeline()` 从"敌方总部归零"逐回合倒推一个微缩攻城战——每回合行动点先供赶路单位移动、剩下的给已到位单位开火（单发伤害高的先吃行动点）——直到累计伤害 ≥ 总部剩余血，得到 `killRound`。`slack = 剩余回合 − killRound` 就是 tempo 预算，直接决定风险姿态：≥3 储备 / 0–2 压上 / 打不光 磨平换分 / 敌方排程 ≤3 回合先拿下我方总部 → **全线回防**。同一条排程反过来跑敌方 = 敌人的斩首线（四个既有算法都只看"我这步赚不赚"，没有这一步）。
   - **排程按抵达概率折损**：每单位按"路上要穿过几格敌方打击区"折算 `STEP_SURVIVAL^危险步数`（下限 0.1）。不折损的排程会对着永远打不到的终点无限乐观。
   - **tempo 量纲（`ALGORITHMS_NOTES` 点名的共同短板）**：行动点预算第一次被显式建进排程（赶路与开火争抢同一份行动点），交换阈值也不再是手工配的常数——"打击分 − 原地承伤 × 姿态系数"，进攻姿态把风险折到 0.65（够本就不怕死）、储备姿态折到 1.35（宁可绕路也不换命）。
   - 决策 p50 0.13–0.61ms / p99 2.1–6.6ms（与 threat / field 同量级，无搜索无模拟）。实测（`script/algorithm-arena.mjs`，逐局交替先手）：**vs greedy 7 图 ×30 局 201:9（95.7%）**，两套种子基给出完全相同的合计；vs threat 161:49（76.7%）、vs field 186:24（88.6%）、vs random 24:0。**补上了两个老短板的另一半**：`danger-close`（1 行动点/回合）24:6 / 21:9（80%/70%，threat 同口径 18%）、`multiplayer-ring`（7 行动点）30:0（100%，field 同口径 7%）；已知短板是 `forge` 对上 threat 只有 10:20、以及 4 人局未标定（four-corners 20 局 2/20 席位局）。
   - 注册链路：`registry.mjs`（`verdict` + v1 展示元数据）、前端 `play.html` / `play-m.html` 下拉（`algo_verdict`；后端 `ALGORITHM_BOTS` 由注册表自动生成）；档案 `algorithms/docs/algorithms/verdict.md`。
   - 测试：`tests/algorithms/verdict.test.ts`（12 场景：裁决账本优先级、稳杀集火、斩首收束、排程单位一步只推进一格也不提前交回合、磨平线交换裁决、紧急回防、治疗、部署、被全歼仍补员、行动点门控、已移动单位不得再移动、拆墙正反例）与 `tests/algorithms/verdict-selfplay.test.ts`（default/breach/desert/dual-lanes/danger-close/multiplayer-ring/随机图整局零非法动作）。

### 开发过程记录（十处结构性约束，其中四条各值 20 个以上百分点）

1. **结束回合门槛必须极小**：`decide` 返回 `null` 的语义是"结束整个回合"，门槛一旦接近 `PACE_POINTS`，只能再走一格时会被直接掐掉回合（与 threat/field 同源）。
2. **所有耗行动点的动作必须过 `canAct` 门控**：runner 遇错会 `break` 掉整个回合、作废剩余行动点。
3. **部署判定必须排在"无事可做就结束回合"之前**：否则部队被全歼或全员已行动完时 `options` 为空会直接 `endTurn`，退化成"兵力只减不增"。
4. **"已经到位"（剩余步数 0）那一档的推进梯度必须归零**：用 `到位收益 ÷ 剩余步数` 会在剩余步数 0 时报出"再进一格 = 整个到位收益"，远程兵于是继续贴脸，甚至放下已经够到的打击去走一格挣这份假梯度（实测：游侠放着 **111 分**的总部打击不打，去走一格挣 **133 分**）。
5. **不能顺手把推进梯度改成调和衰减**：看着更"正确"（边际递减），但远处梯度会衰减到几乎与 `PACE_POINTS` 同量级，长图上部队走不动——breach 100%→57%、dual-lanes 93%→57%。**已被数据否决的方向。**
6. **打击选项必须扣"原地承伤"**：开火意味着这个回合就停在原地、承担敌方下一轮全部火力。不扣这一项，算法会在隘口把整支军队换光——打一炮的成本被当成 0，而撤退的收益仍在，于是"反正躲不掉，不如打"退化成"主动走进躲不掉的位置"：dual-lanes **60%→93%**。
7. **打击选项必须另加"暴露下降"差分**：打死的人下回合不再开枪，这一炮确实让自己更安全。没有它，"集火斩杀"就只是多打掉几十点血，永远打不过"撤到安全格"（46.8 分 < 56.4 分）。注意是差分 `before − after`，不是再扣一次完整风险（第 6 条已经扣过）。
8. **攻城排程必须按抵达概率折损**：不折损的排程对着永远打不到的终点无限乐观——dual-lanes（双路夹墙、走廊被对面火力全覆盖）上排程恒报"3 回合可破"，整局往绞肉机里填人，胜率 **53%→83%**（再配合第 6 条到 93%）。
9. **回防目标必须有自己的到位收益**：只给 `PACE_POINTS` 的话，"回家"就是一个 5 分/步的平坡，任何一点路过的风险都能把单位推离自家总部——守成线变成"绕着老家兜圈子"（实测：紧急回防时单位反而退了 3 格）。
10. **守成/回防姿态下必须压低接战倾向**（`POSTURE_OFFENSE`）：否则单位为了挪到"好火力位"会放弃任务（实测紧急回防的步兵为了挪到敌方总部隔壁、赚 90 分的机会火力，而不回家）。

另有一条标定：`STEP_SURVIVAL` 一维扫描 0.72 / 0.62 / 0.55 / 0.45 / 0.35 → 89.0% / 92.4% / **95.7%** / 回落（multiplayer-ring 100%→60%）/ 进一步回落（default 73%）。再往下排程过度悲观、斩首线永不触发，全军落到磨平线上硬换。

### 性能测试

vs greedy（各图 30 局，逐局交替先手；两套种子基）：

| 地图 | 种子基 1000 | 种子基 3000 | threat 同口径 | field 同口径 |
|---|---:|---:|---:|---:|
| default | 29:1（97%） | 30:0（100%） | 95% | 60% |
| breach | 30:0（100%） | 30:0（100%） | 88% | 57% |
| desert | 30:0（100%） | 30:0（100%） | 70% | 87% |
| dual-lanes | 28:2（93%） | 30:0（100%） | 95% | 83% |
| forge | 30:0（100%） | 30:0（100%） | 80% | 60% |
| danger-close | 24:6（80%） | 21:9（70%） | 18% | 97% |
| multiplayer-ring | 30:0（100%） | 30:0（100%） | 50% | 7% |
| **合计** | **201:9（95.7%）** | **201:9（95.7%）** | 197:82（70.6%） | 135:75（64.3%） |
| random 地图 | 18:12（60%） | — | 53% | 40% |

vs 其他算法（各 7 图 ×30 局）：

| 对手 | 战绩 | 逐图（default/breach/desert/dual-lanes/forge/danger-close/ring） |
|---|---:|---|
| threat | 161:49（76.7%） | 24 / 30 / 27 / 18 / **10** / 30 / 22 |
| field | 186:24（88.6%） | 28 / 30 / 28 / 16 / 30 / 30 / 24 |
| random | 24:0（100%），24 局 | default |

## 3.5.3（2026-09-16）— Field 势场算法

### 新增功能

1. **Field 势场算法**：新增人工势场（Artificial Potential Field）AI `algorithms/builtin/field.mjs`，算法 AI 从 4 个扩展到 5 个。
   - **斥力井（敌方火力）**：每敌军以"BFS 可达格 ∪ 原地"为核心、按射程环展开，核心外再外扩 N 环按 `0.5^环距` 衰减，半径外势为 0；每格承伤按 `actionsPerTurn` 截断，**且按敌军去重**（每格每敌只记最强一档，对应"每个单位每回合只能开火一次"）。
   - **引力井（阵地）**：据点井深 `70 + 收入 × min(剩余回合, 8)`（敌方据点 ×1.5），井形 `深度/(1+距离)`；**周围 2 格内每多一个己方 canCapture 友军，井深 ×0.6**（认领衰减 → 多单位自动分头抢点）；己方据点另有驻军轻锚（敌人回收前必须先吃掉守军）。
   - **推进缓坡**：从目标点 BFS 出**波前距离场**（真实绕行步距）作为推进势，直接消掉 APF 的经典局部极小值（纯直线梯度会把单位顶在墙根，breach 图实测 37% vs 57%）。
   - **风筝走位（涌现）**：落点收益 = 势能 − 0.75×该落点本回合可打出的最优火力，贴脸格势高、外围格无火力，平衡点自发落在射程外沿（实测游侠对重装：距 5 格→落到距 3 格；打完则撤出敌方打击范围）。
   - **尺度自适应**：小图（六边形半径 ≤ 6）斥力外圈 1 环、据点井 4 格；大图 2 环 / 5 格。
   - 决策 p50 0.1–0.2ms / p99 3–4ms（与 threat 同量级）。实测（`script/algorithm-arena.mjs`，逐局交替先手）：**vs greedy 7 图 ×30 局 135:75（64.3%）**、vs random 24:0、vs threat 12:18（default 30 局）。**性能曲线由行动点预算决定**：danger-close（每回合 1 行动点）29:1（97%，threat 同口径仅 18%）、multiplayer-ring（7 行动点）2:28（7%，已知短板，304 回合里 280 次带着剩余行动点交回合）。
   - 注册链路：`registry.mjs`（`field` + 展示元数据）、前端 `play.html` / `play-m.html` 下拉（`algo_field`；后端 `ALGORITHM_BOTS` 由注册表自动生成，无需改 `bots.ts`）；档案 `algorithms/docs/algorithms/field.md`。
   - 测试：`tests/algorithms/field.test.ts`（19 场景，含风筝走位/风筝回撤/分头抢点/火力上限截断与四条行动点-回合收尾回归）与 `tests/algorithms/field-selfplay.test.ts`（default/breach/desert/dual-lanes/随机图整局零非法动作）。

### 开发过程记录（三处结构性 bug，均被单元测试或对拍定位）

1. **反击风险量纲错乱**：攻击的致命判定把"势能值"（潜在承伤 ×0.8 × 疲劳，且封顶 0.85×单位价值）与血量直接比较，斥力势普遍压过血量阈值 → 单位被贴脸也从不还手，初版 **30 局 0 胜**。改为用原始伤害量纲与血量比较。
2. **机会火力选完落点才补减**：先按裸势选最优格再扣除火力折扣，安全的外围格永远赢过"贴脸可开火"格 → 单位长期停在射程外（攻击 6.4 次/局 vs greedy 35.7）。改为火力参与逐格比较。
3. **孤军 cohesion 为 Infinity**：无友军时"最近友军距离"为 `Infinity`，代入后所有落点势都是 `Infinity`、增量为 `NaN` → 场上只剩一个单位时一个移动动作都不生成。加 `Number.isFinite` 门控。
   另有一处计费去重：射程 3 的游侠其射程环会从多个核心格重复覆盖同一格，逐条累积等于把同一敌人算成 5 次齐射（41 点承伤放大到 205），改为按敌军去重。

### 性能测试

vs greedy（各图 30 局，逐局交替先手）：

| 地图 | field | threat 同图对照 |
|---|---:|---:|
| default | 18:12（60%） | 95% |
| dual-lanes | 25:5（83%） | 95% |
| breach | 17:13（57%） | 88% |
| desert | 26:4（87%） | 70% |
| forge | 18:12（60%，另一套种子 14:16） | 80% |
| multiplayer-ring | 2:28（7%） | 50% |
| danger-close | 29:1（97%） | 18% |
| **合计** | **135:75（64.3%）** | 197:82（70.6%） |
| random 地图 | 12:18（40%） | 53% |

其他对局：vs random 24:0（24 局 default）、vs threat 12:18（30 局 default）。
**非传递结果**：danger-close 上 field 打 greedy 97%、threat 打 field 60%、threat 打 greedy 仅 18%——三方相克，单图胜率不可外推。

## 3.5.1（2026-09-13/14）— MCTS、Threat 算法与文档体系

### 新增功能

1. **MCTS 算法**：新增蒙特卡洛树搜索 `algorithms/builtin/mcts.mjs`，UCB1 选择（探索常数 1.414）、每决策 100 次模拟、最大深度 8、目标导向动作采样（移动取最贴近 `movementGoal` 的可达格；`canCapture` 单位对可达范围内的中立/敌方据点生成显式占领动作，优先级 1.2；采样未覆盖到可动单位时回退贪心移动）。部署（deploy）不在 MCTS 动作空间内，由 decide 入口按补给/兵力状况先行决策（触发条件与 greedy 一致）。
   - **评估函数**：我方单位价值总和；敌方存活单位价值作负资产扣分（击杀即收益，规模随人数自适应）；我方总部存活按血量 ×2 计分、阵亡 -10000；敌方总部按已受伤害 ×3 计分、阵亡 +10000。
   - **动作优先级**：攻击总部 > 击杀低血单位 > 治疗 > 移动。
2. **Threat 威胁感知算法**：新增效用 AI `algorithms/builtin/threat.mjs`。
   - **威胁图**：每敌军两级格子集合（原地射程环 `immediate` 权重 0.85、机动后覆盖 `future` 权重 0.45），落点潜在承伤按 `actionsPerTurn` 截断求和——只算敌方本回合真能开火的次数，避免火力密度随军队规模线性高估。
   - **攻击**：期望伤害 + 斩杀奖励（稳杀全额 / 大概率 ×0.6）− 反击风险（稳杀目标从威胁图扣除）。
   - **移动**：与原地比较取增量，含抢点（收入按据点 kind 取实际值 + 终局裁定分）、走位火力投射、连续化威胁惩罚 `min(0.8×单位价值, 威胁×0.8×(2−hp/maxHp)))、推进项、扎堆扣分、残血贴治疗。
   - **部署**：与战斗动作同一尺度比较（`DEPLOY_UTILITY` 250），且必须排在"无事可做"判定之前，否则部队被全歼后再也不补员。
   - 单步决策 p50 0.25ms / p95 2.0ms / p99 3.6ms。实测（`script/algorithm-arena.mjs`，逐局交替席位）：vs greedy 7 图 ×40 局 **197:82（70.6%）**、vs 初版 threat 31:9、vs mcts 14:6、vs random 24:0、随机地图 17:15；短板：danger-close（每回合 1 行动点）7:33、3-4 人席位未标定。
   - 同期修正 greedy / mcts / random 的行动点预算门控（同一个 bug 家族，动作失败会让 runner 作废整回合），修正后三方零非法动作；mcts vs greedy 的历史基线由 8:22 重测为 5:15。
   - 测试：`tests/algorithms/threat.test.ts`（15 场景，含"行动点耗尽不得返回需耗点动作""只能推进一格不得提前交回合""被全歼后仍要补员"三条回归）与 `tests/algorithms/threat-selfplay.test.ts`（跑完整对局断言零非法动作）。
   - **初版标定教训**：初版（`THREAT_SCALE=2.2` + 结束回合门槛 4 + 无预算门控）在同口径下只有 41.1%，breach 图 0 胜 40 局；6 局样本的"3:3"结论被 280 局推翻。

3. **算法注册与前端集成**：`registry.mjs` 注册 `mcts`、`threat`；`src/api/bots.ts` 新增 `algo_mcts`、`algo_threat` 配置；`play.html` / `play-m.html` 下拉菜单新增对应选项。算法 AI 从 2 个扩展到 4 个（greedy / random / mcts / threat）。添加弹窗支持自定义玩家名（默认预填所选算法的中文名，类型切换时刷新；服务端接受可选 `name`，缺省用算法中文名），移动端 `play-m.html` 同步完整支持算法页签。
4. **算法文档体系**：新建 `algorithms/docs/`（`ALGORITHMS_NOTES.md` 开发笔记、`RELEASE_NOTES.md` 发布记录、`algorithms/*.md` 单算法档案），模板与 `rl/docs/models/*.md` 对齐。
5. **冒烟测试脚本**：新增 `script/test-algorithm-bots.mjs`，本地起服后一键验证算法 bot 对局推进（默认 mcts vs random，可传参指定任意两个 `algo_*` 组合）。

### 性能测试

#### vs 其他算法（default 地图）

| 对局 | 胜率 | 备注 |
|---|---|---|
| mcts vs random | 100% (12:0) | 终局评分约 3200 vs 500，评分碾压为主 |
| mcts vs greedy | 26.7% (8:22) → 修正后 25% (5:15) | 旧值是双方都带行动点预算 bug 时测的；两者修正后重测仍同一量级（mcts 未播种，批次间波动大） |
| threat vs random | 100% (6:0) | 8-13 回合速胜 |
| threat vs greedy | 50% (3:3) | 12-15 回合；威胁感知走位 + 稳杀集火，高于 mcts 但样本仅 6 局待扩 |

> 上表 mcts/threat 的 6 局小样本已被推翻：3.5.1 发布前用新工具 `script/algorithm-arena.mjs` 重测（每图 40 局、逐局交替席位、并审计非法动作），完整口径见 `ALGORITHMS_NOTES.md` 与 `algorithms/threat.md`：threat vs greedy **197:82（70.6%）**、vs 初版 31:9、vs mcts 14:6。对 RL 模型的同口径实测仍未做；mcts 的模拟用未播种随机数，批次间会飘。

### 已知限制

1. MCTS 模拟为单边推演，不建模对手回应；不爆破障碍单位。
2. MCTS 战斗效率低于 greedy（不主动集火），单位交换比吃亏。
3. MCTS 决策含随机模拟，胜负方差大；算法强度对比需 30+ 局的正式锦标赛（见未来方向）。
4. Threat 为单步效用贪心，不推演对手回应链；落点承伤已按敌方 `actionsPerTurn` 截断（不再线性高估火力密度），但仍假设每个敌军都选择打我；权重全部在 2 人对局上标定，**3-4 人席位实测不优于 greedy**；`danger-close`（每回合 1 行动点）7:33 是已知短板。

### 提交记录

- `<hash>` — feat(algorithms): 实现 MCTS 算法并注册到算法 AI
- `<hash>` — feat(ui): 算法 AI 自定义玩家名与移动端算法页签
- `<hash>` — docs(algorithms): 算法文档体系

---

## 3.5.0（2026-09-13）— 算法 AI 系统首次发布

### 新增功能

1. **算法 AI 基础设施**
   - 通用算法运行器 `algorithms/runner.mjs`
   - 算法注册表 `algorithms/registry.mjs`
   - REST API 客户端封装 `algorithms/lib/api-client.mjs`
   - 游戏工具函数库 `algorithms/lib/game-utils.mjs`
   - 接口适配器 `algorithms/lib/interfaces.mjs`

2. **服务器集成**
   - `src/api/bots.ts` 新增 `/api/games/:id/bots/algorithm` 端点
   - 房主可通过 API 添加算法 AI 到大厅
   - 服务器自动 spawn Node.js 子进程运行算法
   - 进程生命周期管理（启动、监控、清理）

3. **前端集成**
   - `play.html` 和 `play-m.html` 的"添加 AI"对话框新增"算法脚本"标签
   - 下拉菜单选择算法类型
   - 与强化学习模型统一的 UI 交互

4. **两个内置算法**
   - **random**（随机算法）：从所有合法动作中随机选择
   - **greedy**（贪心算法）：攻击 > 治疗 > 爆破 > 部署 > 移动

### 算法实现细节

#### random（随机算法）

- **决策逻辑**：收集所有合法动作，随机选择一个执行
- **复杂度**：O(n)，n 为合法动作数
- **用途**：基准对照、测试工具
- **性能**：极弱，仅作为最低基准

#### greedy（贪心算法）

- **决策优先级**：
  1. 攻击可击杀目标（优先总部 > 低血单位）
  2. 治疗受伤友军（优先低血、高价值单位）
  3. 重装爆破障碍物（开辟通路）
  4. 从总部/据点部署单位（资源允许时）
  5. 移动单位向目标推进（抢占据点/接近敌方总部）
- **复杂度**：O(n²)，n 为单位数
- **特点**：无全局规划，局部最优，快速决策
- **性能**：中等，适合快速对战和演示

### 性能测试

#### 算法间对战（default 地图，各 32 局）

| 对局 | 胜率 | 先手胜/后手胜 | 平均回合数 |
|---|---|---|---|
| greedy vs random | 96.9% (31:1) | 16:0 / 15:1 | 42 |

**结论**：greedy >> random

#### 算法 vs RL 模型（random 地图，48 局配对换座）

| 对局 | 胜率 | 先手胜/后手胜 | 备注 |
|---|---|---|---|
| greedy vs v2.7.0 | 18.8% (9:39) | 6:18 / 3:21 | RL 碾压 |

**结论**：算法 AI 与训练良好的 RL 模型有显著差距。

### 技术要点

1. **双接口设计**：策略接口（`decide`）适合简单算法，完整控制接口（`playTurn`）适合复杂算法
2. **工具函数复用**：从 `script/auto-standard-game.mjs` 提取并重构通用游戏逻辑
3. **进程隔离**：每个算法 AI 运行在独立 Node.js 子进程，崩溃不影响服务器
4. **统一管理**：算法 AI 与 RL 模型使用相同的进程管理机制
5. **仅支持标准模式**：当前版本算法 AI 不支持歼灭模式和同时回合模式

### 文档

- `algorithms/builtin/README.md` — 算法开发指南
- `algorithms/docs/ALGORITHMS_NOTES.md` — 算法开发笔记
- `algorithms/docs/RELEASE_NOTES.md` — 本文件
- `algorithms/docs/algorithms/*.md` — 单算法详细档案

### 已知限制

1. **仅支持标准模式**：歼灭模式和同时回合模式需要额外适配
2. **性能上限**：算法 AI 无法与训练良好的 RL 模型竞争
3. **计算开销**：MCTS 每个决策需要 100 次模拟，耗时约 0.5-1 秒
4. **状态模拟简化**：MCTS 的状态模拟是简化版，不完全等价于真实游戏规则

### 未来方向

1. 支持歼灭模式和同时回合模式
2. 实现 Minimax + Alpha-Beta 剪枝算法
3. MCTS 参数可配置化（迭代次数、探索常数等）
4. 多线程并行搜索（Worker Threads）
5. 算法性能自动化测试和排行榜
6. Python 算法支持（跨语言互通）

### 提交记录

- `658231c` — chore(data): 重算统计数据
- `<hash>` — feat(algorithms): 算法 AI 系统首次发布
- `<hash>` — feat(algorithms): 实现 MCTS 算法
- `<hash>` — docs(algorithms): 算法文档和开发指南

---

## 附：3.5.5–3.5.8 规则/地图变更对算法口径的影响

| 版本 | 变更 | 对算法的影响 |
|---|---|---|
| 3.5.5 | 新增 `balance.deployFromHq` 总部部署开关 | `algorithms/lib/game-utils.mjs` 的 `deployOrigins()` 同步过滤总部；六个标准算法不再在禁总部图浪费部署试探 |
| 3.5.7 | `four-corners` 下线 | 4 人局旧标定（verdict 2/20）不再可复现 |
| 3.5.8 | `desert` 下线 | 含 desert 的 7 图合计转为历史口径，不能作为当前强度依据 |

## 版本号说明

算法 AI 系统随主项目版本发布；算法实现自 3.8.1 起在 `algorithms/registry.mjs` 的 `ALGORITHM_META.version` 标注 `vN`，竞技场参与者 id 使用 `algo_<name>@vN`，历史对局仍归属旧版本 id。3.5–3.7 的算法实现未严格版本化，本文中的 v1 为回溯标注，具体变更以文件修改时间和 git 提交记录追溯。当前同时回合算法：`random-sim` v2、`dest-prob` v2、`kriegspiel` v2、`matrix-eq` v2、`prism` v1、`tempo` v1、`tempo-weave` v1、`horizon` v1。
