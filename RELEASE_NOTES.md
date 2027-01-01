# TacticalGame 版本说明

本文档按版本倒序整理 4.x 与 3.x 的主要改动。仓库当前没有 git tag，因此版本边界以 `release/*` 分支或明确的版本基线提交为准。3.0.0 之前的 1.x / 2.x 说明归档在 [docs/release-notes-archive.md](docs/release-notes-archive.md)，内容保持原样。

自 3.0.0 起按 [docs/RELEASE\_NOTES\_SPEC.md](docs/RELEASE_NOTES_SPEC.md) 编写：每个版本小节内按 **新增 / 变更 / 修复 / 移除 / 测试与验证** 分类，分类与语义化版本号（SemVer 2.0.0）递增的对应关系见规范文件。3.8.1 起已按「简洁优先」整理（每条 1-2 句、细节外链）；更早小节保留原有详细写法；3.x 各版本号沿用发布时的实际编号，为保持既有引用不回改。

## 4.2.8

### 变更

- **评估种子盐留空默认沿用上次**：`round_robin.py`（双人/三人）与评估控制台在未填写 `--salt` 时，沿用同模式、同人数最近一条对局记录里的 `seedSalt`（无历史记录才生成时间戳+随机 hex），同代码同参数重跑默认断点续跑；要另开一批抽样或让随机图换新地图需显式填新盐，升级或改代码后首次空白运行仍按新口径重跑一批。
- **迷雾竞技场数据刷新为最新口径**：按新口径重跑一轮完整迷雾 2 人评估（8 个算法 × 5 图 × 每对 24 局，140 批 / 3360 局 / 0 失败），清理旧迷雾 8520 局后只保留最新一轮，榜单与统计已重算、8 个算法各 840 局。
- **迷雾算法档案补记作者信息**：6 份迷雾算法档案补充实现模型与耗时标注。
- **迷雾算法文档、测试与代码结构统一整理**：统一 8 个 fog 算法的档案模板、信息边界、目录与报告规范；测试报告统一移到独立的 `algorithms/docs/reports/<name>-report.md`（不强制每个算法都有），单算法档案目录只保留 `<name>.md`；`mistgambit` 与 `fog-lattice` 私有库收拢到 `algorithms/lib/<algorithm>/`，并补齐 `fog-lattice` 的接口 / 公平 / 整局 / 性能测试；同步修正各文档仍按 7 个迷雾算法口径的清单，清理迷雾脚本 / 测试中 11 处既有 lint 问题。
- **迷雾算法确定性与并发测试口径修复**：`penumbra` 暖启动墙钟上限改为随 `softBudgetMs` 等比缩放（默认仍 12ms），修复放宽预算后固定 12ms 截断导致的固定种子整局重放不一致；`sonar` 增加计划缓存 `cacheHit/cacheMiss` 诊断并按真实视野过滤可见空格中的预测敌军攻击目标，消除截断搜索下的偶发空刀；并发 / 覆盖率下 `sonar`、`penumbra`、`mistgambit` 的 100ms 耗时断言改按线程 CPU 时间计量并在覆盖率采集时跳过时间上限，全量套件 worker 上限收紧为 3。

### 测试与验证

- 种子盐复用新增 2 例 pytest 与 1 例前端静态断言；4 个相关 pytest 文件 49 例、2 个竞技场 vitest 文件 87 例通过，CLI dry-run 验证留空沿用上次盐且已跑满批次直接跳过。
- 将 `fog-lattice` 测试扩充为 19 例；全量 `npm test`（默认并发，220 文件 / 2657 例）与 `npm run test:coverage`（3 workers）全部通过；`npm run build`、`npm run lint`、`npm run check-version`、`npm run check-readme` 通过；`tests/rl/test_round_robin_modes.py` 19 例通过。

## 4.2.7

### 新增

- **新增迷雾+同时算法「雾格算法」`fog-lattice`（v1，`algo_fog-lattice@v1`）**：在服务端玩家视角投影内做残影概率格建模、束式整轮计划与多情景对手推演；注册 `modes: ['fog']`、`playerCounts: [2, 3]`，与 4.2.2–4.2.6 既有迷雾算法并存。见 [算法档案](algorithms/docs/algorithms/fog-lattice.md)。
- **雾格算法真实引擎跑批脚本** `script/fog-lattice-arena.mjs`：记录逐次 decide 耗时、非法动作与结果。

### 测试与验证

- 新增 `tests/algorithms/fog-lattice.test.ts`（2 例）与注册表三人支持断言；`npm run build`、`npm run check-version`、`npm run check-readme` 通过。全量 `npx vitest run --maxWorkers=2` 220 文件 / 2639 例中 2638 例通过，唯一失败为既有 `tests/algorithms/sonar.test.ts` 的墙钟缓存计时断言（与本次改动无关）。

## 4.2.6

### 新增

- **新增迷雾强度算法「半影算法」`penumbra`（v1，`algo_penumbra@v1`）**：概率信念与对手策略建模驱动整轮联合规划，只消费本人玩家视角投影；注册 `modes: ['fog']`、`playerCounts: [2, 3, 6]`（首个声明 6 人支持的迷雾算法，覆盖 fog-harbor / fog-paths / fog-crossing / dual-lanes / trench-run / standoff 共 8 种 fog 布局）。算法主体位于 `algorithms/builtin/penumbra.mjs` 与 `algorithms/lib/penumbra/`，与 4.2.2–4.2.5 既有的 `sonar` / `veiled-objective` / `fog-weaver` / `mistgambit` 等实现并存且互不覆盖；见 [算法档案](algorithms/docs/algorithms/penumbra.md) 与 [测试报告](algorithms/docs/reports/penumbra-report.md)。
- **评测与压测工具**：新增 `script/fog-arena-penumbra.mts`（真实引擎离线对抗 harness；交付原名为 `script/fog-arena.mts`，因与 4.2.3 既有同名脚本冲突而另存保留）、`script/penumbra-perf-check.mts`（独立串行双口径性能硬断言）与 `script/lib/fog-opponents.mjs`（8 种不注册进大厅的原型对手）。

### 变更

- 注册表新增 `penumbra` 展示元数据；同步更新 `algorithms/docs/ALGORITHMS_NOTES.md`、`algorithms/builtin/README.md`、`docs/AI_PLAYERS.md`、`docs/API.md`、`docs/STATS.md`、`docs/MAP_FORMAT.md`、`rl/README.md`、`rl/evaluation/round_robin.py` 注释及注册表 / 竞技场 API / RL 算法发现断言。版本号由 `npm run version 4.2.6` 统一同步。

### 测试与验证

- 新增 6 个 penumbra 测试文件（接口/缓存/LRU/重启、信息公平、模拟器与入队镜像差分、旋转等变、真实引擎 8 布局自博弈与基线对抗、性能压测）共 34 例；算法纯默认参数离线实测合计 **5,206 局**，主矩阵 **0 非法入队、0 未完赛、0 异常/兜底**，2p 对 `random-fog` **100%**、对 `fog-scout` **99.8%**，对 8 个强原型 **44.0%–81.5%**，3p 对双基线 **88.1%**；独立串行 5,980 次 decide 墙钟 max **69.18ms**、官方 worker 4,927 次 decide max **71.31ms**（均 ≤100ms），详见 [测试报告](algorithms/docs/reports/penumbra-report.md)。
- `npm run build`、`npm run check-version`、`npm run check-readme` 与全量 `npx vitest run --maxWorkers=2`（219 文件 / 2637 例）均通过；详见 [测试报告](algorithms/docs/reports/penumbra-report.md)。

## 4.2.5

### 新增

- **新增迷雾+同时算法「雾弈算法」`mistgambit`（v1，`algo_mistgambit@v1`）**：只消费玩家视角投影的信念条件整轮联合规划，融合残影/轨迹概率信念、经济推断的未观测敌军、6 类对手画像与画像感知多情景、整轮联合束搜索、逐条镜像真实同步结算的模拟器、HQ 击杀竞速与风险调整；默认 72ms 软预算，实测 6738 次决策最大 56.0ms、零非法。新增 `script/fog-arena.mjs` 跨算法评测、`script/mistgambit-bench.mjs` 性能基准与 9 种不注册的陪练画像；见 [algorithms/docs/algorithms/mistgambit.md](algorithms/docs/algorithms/mistgambit.md)、[测试报告](algorithms/docs/reports/mistgambit-report.md)。

### 变更

- 注册表新增 `mistgambit` 展示元数据；保留 4.2.2–4.2.4 既有 `sonar` / `veiled-objective` / `fog-weaver` 等算法与版本，同步更新算法索引、项目文档与注册表断言。版本号由 `npm run version 4.2.5` 统一同步。

### 测试与验证

- `tests/algorithms/mistgambit.test.ts`（16 例）、`mistgambit-simulator.test.ts`（7 例）、`mistgambit-selfplay.test.ts`（3 例）全部通过；`script/fog-arena.mjs` 实测：对 `fog-scout` 160 局 155 胜（2 人 100/100、3 人 36/40、6 人 19/20）、对 `random-fog` 96 局全胜、对 9 种陪练画像 144 局 135 胜（仅 2 人 `assault` 5/12 为已知快攻短板），全部零非法零未完赛；`script/mistgambit-bench.mjs` 6738 次决策最大 56.0ms、p95 22.5ms、0 次 ≥100ms。
- `npm run build`、`npm run check-version`、`npm run check-readme` 与全量 `npx vitest run --maxWorkers=2`（213 文件 / 2601 例）均通过；详见 [测试报告](algorithms/docs/reports/mistgambit-report.md)。

## 4.2.4

### 新增

- **迷雾+同时新增雾织算法 `fog-weaver`（v1）**：只消费服务端玩家视角投影，以残影概率位置信念、按对手席位隔离的短期行为偏好、HQ / 据点 / 压力风险情景与限时联合队列束搜索（软预算默认 68ms）实现迷雾决策；注册 `modes: ['fog']`、`playerCounts: [2, 3]`，大厅 bot 类型 `algo_fog-weaver`，保留 `fog-scout` / `random-fog` / `sonar` / `veiled-objective` 等既有实现，详见 [算法档案](algorithms/docs/algorithms/fog-weaver.md)。
- **自博弈脚本迷雾地图池补齐 `dual-lanes` fog 变体**：`script/fog-selfplay.mjs` 默认图池加入该变体，`--algo` 可直接用真实引擎跑批。

### 变更

- 注册表新增 `fog-weaver` 展示元数据；同步更新 `algorithms/docs/ALGORITHMS_NOTES.md`、`algorithms/builtin/README.md` 及注册表 / 模式规则 / 迷雾算法发现断言。版本号由 `npm run version 4.2.4` 统一同步。

### 测试与验证

- 新增 13 例独立回归与 8 组真实引擎地图矩阵 smoke（`fog-harbor` / `fog-paths` / `fog-crossing` / `trench-run` / `dual-lanes` 与 `standoff` 2 / 3 / 6 人）全部通过、0 非法动作；Node 24.16 六人 / 40 可见敌军合成压力 120 次采样 p50 52.4ms / p95 56.7ms / p99 60.7ms / **max 68.1ms**（合成 fixture，100ms 目标内，非竞技场强度数据）。
- `npm run build`、`npm run check-version`、`npm run check-readme` 与全量 `npx vitest run --maxWorkers=2`（210 文件 / 2574 例）均通过；长局自博弈、竞技场正式对抗与 1000 局级别胜率尚未运行，不填写未采集的胜率。

## 4.2.3

### 新增

- **迷雾模式 AI 算法「帷筹算法」`veiled-objective` v1**：只消费服务端玩家视角投影，以残影信念扩散、整轮前缀合法性重放、裁决口径（HQ 伤害×5、据点流量、军力与击杀）导向评分与视野门控攻防实现迷雾+同时决策；注册 `modes: ['fog']`、`playerCounts: [2, 3]`，与 `sonar` / `fog-scout` / `random-fog` 一同支持三人迷雾批，详见 [算法档案](algorithms/docs/algorithms/veiled-objective.md)。
- **真实引擎迷雾对战 harness `script/fog-arena.mts` 与诊断脚本 `script/fog-probe.mjs`**：逐决策强制玩家视角投影与对手队列隔离，入队走 `planning.ts` 真实校验，记录非法动作与逐次决策耗时。

### 变更

- 注册表新增 `veiled-objective` 展示元数据；同步更新 `tests/algorithms/registry.test.ts`、`mode-rules.test.ts`、`tests/api/arena-eval.test.ts` 与 `tests/rl/test_round_robin_modes.py` 的迷雾算法清单与三人批断言。版本号由 `npm run version 4.2.3` 统一同步。

### 测试与验证

- 新增 3 个测试文件共 45 例（接口、信息公平、全图整局、旋转等变、规则差分、性能压力），741 次决策 p50 0.28ms / p95 1.20ms / **max 2.42ms**、0 非法动作。真实引擎 1020 局对拍（6 张 fog 图、三人/二人、内置与 6 种自定义对手）合计 **751 胜 / 1020 局（73.6%，95% CI 70.8–76.2%）**、0 非法、单次最大 12.00ms；对 `fog-scout` 180/240（75.0%）、对 `random-fog` 240/240。详见 [测试报告](algorithms/docs/reports/veiled-objective-report.md)。
- `npm run build`、`npm test`、`npm run check-version` 通过；竞技场正式跑批与 REST 端到端未在本机运行（详见报告未运行项）。

## 4.2.2

### 新增

- **迷雾+同时新增声呐算法 `sonar`**：把残影、视野边界与公开补给 / 开局布阵汇成概率化敌军信念，交叉按观测在线学习的对手风格得到情景，在每个情景里用引擎结算镜像推演整轮行动队列做束搜索，按终局裁决分投影做风险调整。支持全部 6 张迷雾图的 2 / 3 人布局，大厅 bot 类型 `algo_sonar`；迷雾算法自此达到 3 个，竞技场三人迷雾批可启动。见 [算法档案](algorithms/docs/algorithms/sonar.md)、[测试报告](algorithms/docs/reports/sonar-report.md)。
- **迷雾算法交叉对战竞技场 `script/sonar-arena.mjs`**：headless 真实引擎 + 服务端同口径玩家投影，座位轮换、多 worker、Wilson 置信区间与逐次 decide 耗时分位数；内置 HQ 突袭 / 据点固守 / 重装推进三个针对性反制对手。

### 测试与验证

- `sonar` 对战（本机 2026-12-30，每图 100 局、座位轮换）：2 人图池对 `fog-scout` 88.6%、对 `random-fog` 100%、对三个反制对手 91–100%；3 人 `fog-crossing` / `standoff` 对两个 `fog-scout` 79.8% / 78.0%。全部 0 非法动作、0 未完赛；已知短板 `dual-lanes`（58%）。
- `sonar` 每次 decide：单线程最大 61.8 ms（硬上限 100 ms），含自建结算镜像与真实引擎的 6 图差分测试、旋转 / 镜像等变测试与迷雾公平性测试。
- `npm run build` 通过；`npm test` 205 个文件 / 2506 个用例全部通过。线上竞技场跑批未在本机运行（无 `rl/.venv`）。

## 4.2.1

### 新增

- **「对峙之地」开放迷雾+同时玩法**：`standoff` 声明 `supportedModes: ["simultaneous", "fog"]`，默认仍是同时回合，大厅可另选 `fog`（沿用 2 / 3 / 6 人布局）。变体视野按半径 5 的紧凑棋盘压缩为侦察 3 / 游侠 2 / 步兵 2 / 支援 1 / 重装 1（默认视野下侦察开局即可望到中心），18 轮、第 16 轮揭雾；见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)、[skill/fog.md](skill/fog.md)。
- **AI 竞技场迷雾池加入 `standoff` 变体**：评估控制台自动列出「对峙之地（迷雾+同时）」，`random-fog` / `fog-scout` 按 2 人组批（三人迷雾批仍受算法数量限制）；`script/fog-selfplay.mjs` 图池加入该变体并新增 `--players N` 跑其他布局。见 [algorithms/docs/RELEASE_NOTES.md](algorithms/docs/RELEASE_NOTES.md)。

### 变更

- **standoff 迷雾变体经济降温**：六座补给站 × 8 收入在小图上雪球过强，`baseIncome` 与补给站收入降到 6（起始 120、AP 5、第 4 轮起追分与裁决权重沿用基线）；fog-scout 镜像自对局的平均裁决分差由 314 降到约 112–130、HQ 被破局从 0 升到约 5–9%。

### 测试与验证

- 新增 standoff 迷雾变体用例：加载契约、六重旋转对称与 2 / 3 人布局的开局盲区（config、engine），player / spectator / public 三观者的状态 / 事件 / SSE 投影与终局公开（api），竞技场目录 / 组批 / 三人拦截、地图编辑器往返、规则速查渲染与 local-worker 变体；`npm run build`、`npm run build:frontend`、`npm run lint`、`npm run check-readme`、`npm run check-version` 通过，全量 `npm test` **201 文件 / 2,465 例全过**。本机无 `rl/.venv`，系统 Python 3.9 跑 torch-free 子集 **92 passed**（其余用例依赖 gymnasium，与本次改动无关）。
- 端到端冒烟：`round_robin.py --mode fog --maps standoff --games 24 --dry-run` 列出 `random-fog@v1` × `fog-scout@v1` 24 局；`evaluate_cross.py` 在 standoff 的 fog 变体跑单局正常完赛（17 回合，HQ 被破），记录带 `mode: "fog"` / `rulesVersion: "fog-2p-v1"`。正式跑批与榜单数据待有源数据的机器执行。

## 4.2.0

### 新增

- **AI 竞技场支持迷雾+同时**：评估控制台新增「迷雾+同时」页签，`fog-harbor` / `fog-paths` 与 `trench-run` / `dual-lanes` 的 fog 变体（2 人）可组批，`fog-crossing` 仅 3 人布局；对局以 `mode: "fog"` 写入 `arena/matches.jsonl` 并单独分榜；RL 模型仍不参评，fog 图保持 `modelEval: false`。见 [docs/STATS.md](docs/STATS.md)、[docs/API.md](docs/API.md)。
- **迷雾随机算法 `random-fog`**：与 random-sim / random-royale 同源的计划随机入队，攻击瞄准点在可见敌军之外加入 `fog.lastSeen` 残影格（盲射），作为迷雾模式的随机基线与 fog-scout 配对组批。见 [algorithms/docs/algorithms/random-fog.md](algorithms/docs/algorithms/random-fog.md)。

### 变更

- **评估链路的迷雾保密由服务端投影保证**：`rl/training/local-worker.ts` 的 decide 通道在 fog 局按座位复用 `sanitizeGameForResponse`，算法只拿本人视角（视野外敌军不在 `units`、残影只在 `fog.lastSeen`），编排器读的快照仍是全量。见 [rl/docs/RELEASE_NOTES.md](rl/docs/RELEASE_NOTES.md)。
- 三人跑批登记 `fog-3p-v1`（仅 `fog-crossing` 有三人布局，且需 ≥ 3 个 fog 算法，当前 2 个，启动会被拦下）；fog 图的 `modelEvalNote` 只说明「不参与 RL 模型评估」。

### 测试与验证

- 新增 random-fog 单测（盲射瞄准、残影过期 / 己方 / 揭雾过滤、隐藏单位永不被瞄准、真实 fog-harbor 投影整轮）、local-worker 投影探针（视野外敌军不泄露、服务端私有状态剥离、按座位投影）、round_robin 的 fog 解析 / 变体 / 三人 manifest / 算法发现、控制台 fog 目录与启动、榜单 fog 分榜用例，以及 2 人 fog 批次拒绝 `fog-crossing`（仅 3 人布局）的布局校验用例；`npm run build`、`npm run build:frontend`、`npm run lint`、`npm run check-version` 通过，全量 `npm test` **200 文件 / 2,456 例全过**。本机无 `rl/.venv`，`npm run test:rl` 未能全量运行，系统 Python 3.9 跑 torch-free 子集 **89 passed**。
- 端到端冒烟：`round_robin.py --mode fog --dry-run` 发现 2 个 fog 算法 × 4 张 2 人图（含 trench-run / dual-lanes 的 fog 变体）；`evaluate_cross.py` 在 fog-harbor 跑 fog-scout 对 random-fog 单局正常完赛（20 回合 / 274 动作），记录带 `mode: "fog"` / `rulesVersion: "fog-2p-v1"`。正式跑批与榜单数据待有源数据的机器执行。

## 4.1.10

### 新增

- **「战壕」开放歼灭+同时与迷雾+同时两种玩法**：`trench-run` 声明 `supportedModes: ["annihilation", "royale", "fog"]`，默认仍是顺序歼灭，大厅可另选 `royale` / `fog`；`royale` 无总部、全灭淘汰，`fog` 总部 180 血 / 6 防、第 18 轮揭雾，两个变体各带独立标定的兵种与经济数值。见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **AI 竞技场支持多模式图的变体**：评估控制台按模式列出多模式图（变体带模式后缀），`trench-run` 的歼灭+同时变体、`dual-lanes` 的同时变体可组批并各成分榜，迷雾变体仍不参评。见 [docs/STATS.md](docs/STATS.md)、[docs/API.md](docs/API.md)。

### 变更

- `script/balance-royale.mjs` 新增 `--mode` 可对多模式图的指定变体跑平衡评测，`script/fog-selfplay.mjs` 默认图池加入 `trench-run` 的 fog 变体。见 [algorithms/docs/RELEASE_NOTES.md](algorithms/docs/RELEASE_NOTES.md)。
- **回放统计更新**：归档 `tg_0317`～`tg_0322` 回放与复盘并刷新统计看板，回放口径增至 **322 局 / 70 模型**。

### 修复

- **竞技场榜单改按规则版本归池**：同一模式只保留版本号最高的 `rulesVersion`（无该字段旧行按 `<mode>-2p-v1` 并入），种子盐、并发数与引擎内容指纹不再影响归池，`evalProfile` 仅用于断点续跑计数。见 [docs/STATS.md](docs/STATS.md)。
- **断点续跑不再重放已入档的对局**：未跑完的批次从已入档的局之后接着编号，换座按局号奇偶决定。见 [rl/docs/RELEASE_NOTES.md](rl/docs/RELEASE_NOTES.md)。

### 测试与验证

- 新增战壕变体（视野 / 对称 / 三观者投影 / 建局）与竞技场变体、规则版本归池、续跑局号与换座用例；`npm run build`、`npm run build:frontend`、`npm run lint`、`npm run check-version` 通过，全量 `npm test` **199 文件 / 2,438 例全过**，`npm run test:rl` **480 passed / 18 skipped**。
- 两张变体图跑批 912 局（`trench-run` 240 / `dual-lanes` 672，38 批全成功）并刷新榜单；headless 标定与强度数字见 [algorithms/docs/RELEASE_NOTES.md](algorithms/docs/RELEASE_NOTES.md)。

## 4.1.9

### 新增

- **新增迷雾地图「雾径寻庭」**：`fog-paths`（2 人）考验沿不同路径摸到对面总部——视野压到 1–2 格（仅侦察与游侠为 2），攻击范围 1–3、移动 1–3，低经济（起始 50、基础收入 4）与高兵价共同限制部队规模；外圈对称分布四处补给站（每处 +3 收入），重装 110；半径 6、全程迷雾、5 AP、20 回合。见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **地图编辑器支持拖动移动**：「选择」工具下按住总部 / 出生点、据点、初始单位或水域 / 阻挡地形即可拖到另一格，不必先删除再重新放置；拖动时目标格按合法 / 非法着色，落到地图外或已被占用的格子会被拒绝并保持原位。对象可以压在水域 / 阻挡上（出生槽地图会由校验列表标错）；见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **地图编辑器支持撤销 / 重做**：工具栏新增「撤销」「重做」，也可用 `Ctrl+Z` / `Ctrl+Shift+Z`（Mac 为 `Cmd`），最多保留 60 步；输入框内不抢占文本编辑自带的撤销。见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **校验错误可点击定位**：地图编辑器底部校验列表里带坐标或下标的错误渲染为可点击项，点击后自动选中对应的格子或对象。见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。

### 变更

- **模型展示名统一**：统计看板及历史回放、复盘中的模型展示名统一为正式写法（Deepseek、GPT、Claude、Kimi、Qwen、GLM、Seed、MiniMax、MiMo 等）；旧拼写保留为解析别名，`glm5.4preview` 并入 `GLM5.4`，`seed2.1pro0910` 并入 `Seed2.1Pro0915`。见 [script/generateStats.mjs](script/generateStats.mjs)。
- **回放统计更新**：归档 `tg_0311`～`tg_0316` 回放与复盘并刷新统计看板（含此前已归档的 `tg_0287`），回放口径增至 **316 局 / 70 模型**。

### 修复

- **地图编辑器单位规格面板字段标签改为中文**：此前面板直接显示 `hp`、`attackRange` 等字段键名。

### 测试与验证

- 新增该图的对称性 / 连通性 / 初始视野测试、编辑器往返与拖动移动测试，以及编辑器重刷 / 校验定位和统计脚本模型别名的行为用例；`npm run build`、`npm run lint` 通过，全量 `npm test` 197 文件 / 2,405 例全过。

## 4.1.8

### 变更

- **新增静态检查门禁**：`npm run lint`（Biome）拦未使用的导入/变量、隐式 `any` 声明与遮蔽全局名，已接入 CI；首轮清掉 38 处存量问题（主要是死代码与无类型声明），`public/` 因测试靠源码切片取符号暂不纳入。见 [README.md](README.md)。
- **新增配置文件入库门禁**：`.gitignore` 的 `/*.json` 会静默忽略新增的根目录 `.json`，新加的 `biome.json` 曾在本地全绿而 CI 因缺配置直接失败（Biome 无配置时退回默认规则，报出 4 万+ 错误）；现显式放行并用单测锁定。见 [README.md](README.md)。
- **新增覆盖率门禁**：`npm run test:coverage` 校验 `src/` 覆盖率阈值（statements 84 / branches 77 / functions 89 / lines 87，只防退化），已接入 CI；当前基线 86 / 79 / 91 / 90。
- **CI 提速**：同一分支连续推送时取消上一轮任务；镜像构建改用 buildx + GHA 层缓存，并通过 `docker/setup-buildx-action` 使用 docker-container driver，避免依赖 runner 的 Docker 驱动/containerd image store；覆盖率采集使 test job 时限从 10 分钟放到 30 分钟。
- **新增 `npm run test:fast`**：跳过 12 个算法自博弈用例（占全量耗时约 47%）供本地快速回归，182 文件 / 2,331 例约 68s；`npm test` 与 CI 仍跑全量，语义不变。
- **热点可观测性**：迷雾投影与同时回合分步结算此前在 `/metrics` 里完全不可见，新增 4 个指标（标签只取低基数维度）。见 [docs/API.md](docs/API.md)。

### 修复

- **随机图模式表漂移**：`script/generateArenaLeaderboard.mjs` 的 `RANDOM_MAP_MODES` 此前无任何测试锁定，漏改会让歼灭/歼灭+同时随机图局掉进「未知地图按 standard」兜底而算进顺序榜；现与权威表对齐断言。
- **horizon 自博弈用例依赖墙钟**：`multiStepUnits` 断言取决于搜索是否吃满 900ms 预算，CPU 争用（全量并行、覆盖率采集）下预算提前到点会使断言偶发失败（基线代码在 16 核打满时即可复现）；用例现固定 `HORIZON_TIME_MS`，单文件耗时几乎不变。

### 移除

- 删除零引用的 `src/engine/specs.ts`（自始未被任何模块 import）。

### 测试与验证

- 新增跨语言随机图表契约测试、热点埋点回归（断言指标标签基数有界）与工具链配置入库门禁；`npm run lint`、`npm run check-version`、`npm run check-readme`、`npm run build` 通过，全量 `npm test` **196 文件 / 2,384 例全过**，覆盖率 86.15% / 79.47% / 91.14% / 89.67%。

## 4.1.7

### 变更

- **前端构建与测试链升级**：Vite 5 → 8（Rolldown + Oxc 打包，CSS 改由 Lightning CSS 压缩，JS 仍由 terser 压缩），Vitest 2 → 5；`build.target` 沿用原浏览器下限，页面入口与 chunk 结构不变，前端产物约 1142 kB → 1154 kB（不含 sourcemap）。
- **脚本目录合并**：原 `scripts/` 下的竞技场跑批、自博弈与自动对局脚本迁入 `script/`，同步 README、skill、算法/RL 文档、测试 import 与内部 usage 路径，入口统一改为 `script/<name>`。见 [docs/AI_PLAYERS.md](docs/AI_PLAYERS.md)。
- **README 规则文档收口与漂移门禁**：README 删除规则细则复写，只保留模式入口与一句摘要，迷雾观战与回放的前端说明迁至 [docs/API.md](docs/API.md)；新增 `npm run check-readme`（接入 CI）与单测，拦截失效链接、规则字段/数值及逐字重合回流。见 [README.md](README.md)。

### 测试与验证

- 新增 CSS 静态回归与 README/skill 漂移门禁单测（4 例）；`npm run build`、`npm run build:frontend`、`npm run check-version`、`npm run check-readme` 通过，全量 `npm test`（Vitest 5）**194 文件 / 2,377 例全过**，生产模式下 9 个页面的桌面/手机冒烟无 JS 错误。

## 4.1.6

### 新增

- **「双线抉择」支持同时模式**：`dual-lanes` 建房时新增可选 `simultaneous` 模式，与默认 `standard` 并存；同时变体移除先手贴目，地形、据点、出生位与兵种经济沿用共享基线，所有兵种按同时回合默认的 `single` 形状攻击或治疗。见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **「双线抉择」支持迷雾模式**：`dual-lanes` 新增可选 `fog` 模式（2 人、全程迷雾、默认视野 4/3/2/2/1、无先手贴目），与顺序/同时变体共用地形、据点、出生位与兵种经济基线。见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。

### 变更

- **回放统计更新**：归档 `tg_0306`～`tg_0310` 回放与复盘并刷新统计看板，回放口径增至 **309 局 / 67 模型**。

### 测试与验证

- 新增内置多模式地图回归，覆盖 `dual-lanes` 同时/迷雾变体的配置、建局、服务端三观者投影（状态、事件列表、SSE）与终局公开，以及编辑器、规则速查和 skill/复盘文档覆盖；`npm run build`、`npm run check-version` 通过，全量 `npm test` **192 文件 / 2,370 例全过**。

## 4.1.5

### 变更

- **对局与 Bot**：`/api/games/:id/move` 失败响应新增 `details.reason`，给出单位不存在、地形阻挡、路径阻挡等具体原因；Bot 席位绑定随对局持久化，重启在 HTTP 监听后按全局内存预算恢复并轮换令牌，新增 bot 内存预算与容器 `pids_limit`。见 [docs/API.md](docs/API.md)。
- **控制面与持久化安全**：本机免令牌控制面加 Host/Origin 校验，控制接口只接受 `X-Control-Token`；bot/arena 子进程环境白名单隔离密钥，观战 token 摄取后清理 URL，全站 `Referrer-Policy: no-referrer`。写路由落盘失败统一 `503 persistence_degraded + applied + requestId`，建房失败仍返回一次性凭证，房主幂等记录重启后不重复执行。
- **Arena 与部署**：跑批/清空/重算统一互斥并支持 dirty 补跑，清空到 0 局才放行一次空榜重算；部署前状态卷先写临时备份、校验后原子替换，`docker compose up` 非零退出即按失败回滚旧镜像。见 [docs/STATS.md](docs/STATS.md)、[deploy/DEPLOYMENT.md](deploy/DEPLOYMENT.md)。
- **评估与训练可复现**：`RL_SEED` 统一播种并写 run manifest；`evalProfile` 纳入口径、种子盐、评估参数与引擎/地图内容指纹，续跑与榜单按最新档案隔离；decisionSeed 覆盖 random 系列、kriegspiel、MCTS 等评估与训练算法。见 [rl/docs/RELEASE_NOTES.md](rl/docs/RELEASE_NOTES.md)、[algorithms/docs/RELEASE_NOTES.md](algorithms/docs/RELEASE_NOTES.md)。
- **统计与工程门禁**：生成脚本对源缺失、异常占比、明细覆盖不足拒绝覆盖并原子写产物，winner 非法行计入预检；CI 新增 Python RL 与 Playwright E2E，Python 依赖按带哈希 lock 安装，Node 基础镜像 digest 固定。
- **回放统计更新**：归档 `tg_0300` / `tg_0305` 回放与复盘并刷新统计看板，回放口径增至 **304 局 / 67 模型**。

### 修复

- **规则与算法**：修复同时回合求解遗漏 `path_blocked` 导致的叠格、锁定目标提前死亡后退化为格射击，以及迷雾三观者投影旁路；算法 runner 同时/迷雾异常改为退避重连，API 客户端对超时与 429/502/503/504 用同幂等键重试。见 [skill/simultaneous.md](skill/simultaneous.md)、[skill/fog.md](skill/fog.md)。
- **评估口径**：胜率分母改用计划局数、失败局计负且阻断 best 选择，评估触发改间隔判断，双人评估逐局派生战斗种子；换 salt、评估参数或引擎指纹后续跑不再复用旧名额。见 [rl/docs/RELEASE_NOTES.md](rl/docs/RELEASE_NOTES.md)。
- **接口与前端**：限流补 PUT 与高成本匿名 GET，回放详情跨 ID 共用计数桶，`/metrics` 常量时间比较；修复玩家页断网/非 JSON 错误、切局竞态、焦点陷阱、数值转义、手机 DPR/重定向与观战 Esc 处理。见 [docs/API.md](docs/API.md)。
- **部署、榜单与地图**：部署密钥不再进日志，备份先写临时文件、校验后替换，清理只计有效备份；地图指纹镜像公式修正为 `[-q-r, r]` 并重生成产物，新增几何/地形对称子标志。

### 测试与验证

- 新增/更新 Bot 恢复与预算、持久化降级与幂等、Arena 清空/重算、限流、evalProfile/榜单过滤/决策种子、部署脚本与地图指纹回归；`npm run build`、`npm run build:frontend`、`npm run check-version` 通过。
- 全量 `npm test -- --minWorkers=2 --maxWorkers=4` **191 文件 / 2,360 例全过**，`npm run test:rl` **446 passed / 17 skipped**；部署回滚/备份未做真实 VPS 验证。

## 4.1.4

### 变更

- **复盘规范默认简版**：五种模式的复盘默认结论先行，开头 15 行可独立阅读、正文不超过 60 行；逐轮时间线、完整裁决账本与历史对比改为可选附录。见 [skill/review.md](skill/review.md)。
- **关键决策思路成为主体**：复盘模板用 1–3 条写清“当时信息 → 判断与权衡 → 选择理由 → 结果”；迷雾局继续强制区分当时可见与回放事后揭示。见 [skill/review-fog.md](skill/review-fog.md)。
- **SenseNova 模型名统一**：统计看板使用 `SenseNova6.8Flash` / `SenseNova6.8FlashLite` / `SenseNova6.7FlashLite` / `SenseNova6.9Flash` 展示名并合并旧拼写统计；历史回放与复盘同步更名，解析层保留旧别名兼容。见 [script/generateStats.mjs](script/generateStats.mjs)。
- **回放统计更新**：归档 `tg_0301`~`tg_0304` 回放与复盘并刷新统计看板，回放口径增至 **302 局 / 67 模型**。

### 修复

- **地图编辑器多模式导出**：切换默认模式到 `royale` / `annihilation` / `fog` 时为新默认规则块补显式 `null`，并让编辑器校验覆盖表与每个声明变体，不再把服务端会拒绝的配置标为可导出。见 [MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **多模式地图与旧快照**：修复 `validateGeneratedMap` 撞 id 清空变体缓存、默认模式覆盖泄漏到其他变体、旧快照缺 `config.mode` 被误归档，以及缺失 `controlPointTypes` 时抛 `TypeError`。
- **skill 与规则文档**：补回炮火预警时机、占点收入、淘汰座位、总部伤害与 royale 推导等规则事实，消除 fog 与共享骨架的可见性矛盾；修正地图示例与 API 字段说明。见 [skill/SKILL.md](skill/SKILL.md)。
- **评估链路**：`python -m rl.evaluation.*` 恢复可启动；榜单 bootstrap 分层加入 `rulesKey`，不同规则轴不再混池；规则轴匹配拒绝原型键。

### 测试与验证

- 新增/更新地图编辑器、加载器、旧快照、skill 拉取、Python 模块入口与跨规则轴 bootstrap 回归用例；`npm run test:rl` **415 passed / 17 skipped**。
- 统计脚本新增 SenseNova 展示名与旧别名兼容用例；`npm run build`、`npm run build:frontend`、`npm run check-version` 通过，全量 `npm test`（4 并发）**180 文件 / 2,233 例全过**。
- 复盘规范文档改动无运行时代码影响；技能相关测试通过。

## 4.1.3

### 变更

- **对局 skill 收敛为纯规则层**：8 个对局 skill 移除决策顺序、决策层与决策入口，地图注释、检查清单和迷雾 `Common mistakes` 中的战术建议改为规则事实；行动选择与风险由 agent 自主判断。见 [skill/SKILL.md](skill/SKILL.md)。
- **前端提示词统一口径**：内置与已安装 skill 两种入口都写明规则只定义玩法、结算与操作协议，不规定战术；保留整局轮询与禁止代打约束。
- **文档同步**：`docs/AI_PLAYERS.md`、`AGENTS.md` 与自动演示脚本注释不再称脚本遵循 skill 决策顺序；算法实现与 `ai-player.mjs` 行为未变。

### 移除

- 移除全部 `Decision order` / `Decision layer` / `Decision entry` 及“锁定优先”“先侦察”“先发育”等战术优先级句，并取消“没有有用合法动作才可结束回合”“每步必须说明理由”的硬性流程要求。

### 测试与验证

- 新增 `tests/skill/rules-only.test.ts` 守卫规则层与自主决策声明；更新 `tests/skill/ai-player.test.ts` 与 `tests/public/agent-prompt.test.ts` 对齐新口径。
- `npm run build`、`npm test`（180 文件 / 2,221 例）与 `npm run check-version` 通过。

## 4.1.2

### 新增

- **规则轴匹配代替模式名硬编码**：新增 `algorithms/lib/mode-rules.mjs` 与 `rl/evaluation/mode_rules.py`，与 `src/types.ts` 同表；算法能力（大厅 bot / REST runner / 评估 decide 通道 / 跑批发现）改为按 `turn` / `elim` / `fog` 三轴匹配，未来同一轴组合的新预设不必再回头改算法声明。
- **`skill/` 按规则轴拆成两段**：新增 [`skill/sequential.md`](../skill/sequential.md) 与 [`skill/simultaneous.md`](../skill/simultaneous.md) 共享骨架，模式入口（`standard.md` / `annihilation.md` / `simultaneous-hq.md` / `royale.md` / `fog.md`）只写自己那一层，`SKILL.md` 路由改为“骨架 + 入口”。

### 变更

- **竞技场与统计按规则轴归组**：`arena/matches.jsonl` 读取时同步计算 `rulesKey`，双人榜与三人分榜内部按轴聚合，输出继续保留原 `mode` 与历史 `rulesVersion`（`standard-3p-v1` 等），并新增 `rulesKey` 字段供新客户端使用。
- **修复统计脚本忽略记录模式**：`generateArenaStats` 的 `loadMatchDetails` 之前一律用地图配置推模式，现在与榜单一致，优先读记录自带的 `mode`；对局记录写过 `mode` 但地图已改名或下线的历史行不再被归错。
- **遍历计划模式改按 turn 轴**：`round_robin.py` / `evaluate_cross.py` 的 `is_plan_mode` 由固定枚举改为读规则轴；`PLAN_MODES` 保留兼容既有调用方。

### 测试与验证

- `npm run build`、`npm run build:frontend` 通过；全量 `npm test` **178 文件 / 2,212 例全过**，`npm run test:rl` **414 passed / 17 skipped**，`npm run check-version` 6 处版本引用均为 4.1.2。
- 新增跨语言一致性测试（`tests/algorithms/mode-rules.test.ts` / `tests/rl/test_round_robin_modes.py`）：三份规则表逐字对拍、五预设归组键唯一、算法不变更可选范围、fog 仍被三人分榜拒绝。
- 用真实 `arena/matches.jsonl`（52,363 双人 + 6,264 三人）验证按轴归组结果与旧模式分类完全一致、无空键无告警；在本机有 `rl/models` 的环境重算榜单与统计，**评分、局数、分榜结构逐项与改动前一致**，仅展示名 label 为 4.1.0 新名。

## 4.1.1

### 新增

- **地图与玩法模式解绑**：地图可用 `supportedModes` 显式声明可开的模式，建房接口新增可选 `mode`；省略时仍使用地图原模式，未声明的组合返回 `400 mode_not_supported`（含随机图携带顶层 `mode` 的情况）。所有内置地图保持原有单模式，不因本次改动自动开放新玩法。
- **逐模式独立平衡数值**：`modeOverrides` 支持按模式覆盖兵种、经济、裁决权重、总部、炮火与迷雾参数，可分别标定顺序 / 同时 / 歼灭+同时等组合。每个变体都从同一份共享基线出发合并并单独完整校验（默认模式自己的覆盖不会泄漏到其他变体；歼灭规则变体必须有炮火与出生据点绑定，零据点地图直接报错）。格式与合并规则见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **多模式建房界面**：桌面与手机玩家页在多模式地图上显示玩法选择器并切换对应预览，默认模式恒为首选；地图库可按任一支持模式筛选。地图编辑器导入 / 导出保留多模式字段，本期仍只编辑默认模式，更换默认模式时会把炮火 / 迷雾 / 贴目下沉到仍需要它们的变体，并在本地校验每个声明模式的必需规则块。

### 变更

- **竞技场对局记录新增 `mode`**：`matches.jsonl` 与评估明细记录实际对局模式，榜单读取时记录值优先、历史行回退到地图配置；`POST /api/arena/eval/start` 的批次模式由地图池决定，显式传入不一致的 `mode` 返回 `400 mode_not_supported`。本期无多模式内置图，现有榜单不受影响。

### 测试与验证

- `npm run build`、`npm run build:frontend` 通过；全量 `npm test` **177 文件 / 2,205 例全过**（默认并发下本机偶发 2–4 个真实 socket 用例的首例 5 秒超时，每次文件不同、隔离重跑均通过，`--minWorkers=2 --maxWorkers=4` 下全绿），`npm run test:rl` **411 passed / 17 skipped**，`PLAYWRIGHT_CHANNEL=msedge npm run test:e2e` **20/20 通过**，`npm run check-version` 6 处版本引用均为 4.1.1。
- 新增 37 例专项测试：覆盖五种预设的独立兵种 / 经济数值、默认模式覆盖不泄漏、嵌套覆盖与规则块移除、非法组合与结构覆盖拒绝、逐变体校验、零据点歼灭拒绝、建房 API、开局规则轴、规则集冻结、`game_start` 快照、重启恢复、评估批次 `mode` 校验、编辑器切换默认模式及双端选择器接线。

## 4.1.0

### 新增

- **规则轴基础设施（模式拆解第 0 步）**：新增 `RuleSet`（`turn` 回合机制 / `elim` 淘汰规则 / `fog` 迷雾三条正交轴）与 `MODE_RULESETS` 预设表，`GameState.rules` 承载本局实际生效的规则集；引擎全部模式判定改读 `rules`（`isSimultaneousTurn` / `isAnnihilationElim` / `isFogEnabled`），为后续地图与玩法解绑做好准备。协议字段 `mode` 与五个取值永久不变，行为零变化。

### 变更

- **模式展示名改为按轴组合命名**：「标准」→「顺序模式」、「大逃杀」→「歼灭+同时」、「迷雾」→「迷雾+同时」；协议标识符（`standard` / `royale` / `fog` 等）、地图 `mode` 字段、随机图 id 与竞技场 `matches.jsonl` 的 `mode` 字段均不变，历史回放与榜单数据无需迁移。
- 展示名涉及玩家页、观战页、大厅、地图编辑器、随机图面板、规则速查、竞技场与统计看板，以及 `skill/`、`docs/`、`README`、算法注册表的算法描述。竞技场榜单 JSON 里的 `label` 由生成器产出，需在有 `rl/models` 的机器上重算才会刷新；页面已改为以本地口径为准、JSON 仅兜底未知 id，未重算也能立即显示新名。

### 测试与验证

- `npm run build` 通过；全量 `npm test` **171 文件 / 2,168 例全过**（与 4.0.5 基线完全一致），`npm run check-version` 6 处版本引用均为 4.1.0。
- 对照验证：仅 `src/` 改动（不带头端 / 文档改名）单独跑全量；另将全部改动 stash 后重跑基线，确认改动前后用例数与通过数一致。
- 全量并发下 `tests/api/control-auth.test.ts` 等文件的**首用例**偶发 5-6 秒超时（单跑 13/13 通过，在只有 `src/` 改动的对照实验中同样出现），属环境负载抖动，与本次改动无关。

## 4.0.5

### 变更

- **揭雾 / 终局保留视野卡片**：不再静默隐藏「视野」卡片，改为显示「迷雾已解除」；回到揭雾前的历史步仍可切换各座位视野，避免被误判为功能故障。
- **观战页对局卡片显示开局时间**：「对局」折叠卡片与展开列表在「模式 · 地图 · N/N 人」（列表另含「回合 N」）后追加 `YY/MM/DD HH:mm`，按浏览器本地时区显示。时间取 `GET /api/games` 的 `createdAt`（旧局回落首事件 / 最早加入时间），缺失或非法值整段省略，见 [docs/API.md](docs/API.md)。

### 修复

- **迷雾观战「视野」卡片支持布局编辑**：观战页「改变布局」将 `#vision-switch` 注册为可拖拽卡片，可移动到左 / 右 / 底部并随布局持久化；此前它未注册，进入编辑模式后仍固定在侧栏、无法拖动。

### 测试与验证

- `npm run build` 通过；全量 `npm test` 171 文件 / 2,168 例全过（`tests/public` 55 文件 / 641 例），`npm run check-version` 6 处版本引用均为 4.0.5。
- 新增覆盖：开局时间按本地时区补零格式化，`null` / 空串 / `NaN` / 0 / 负数等缺失或非法值整段省略且不留结尾或双分隔符，折叠卡片与展开列表（含「回合 N」）位置一致，导入回放卡片不串用在线时间。
- `PLAYWRIGHT_CHANNEL=msedge npm run test:e2e`：**20/20** 通过；真实浏览器验证视野卡片可从右侧拖到左侧并写入 `localStorage`。

## 4.0.4

### 新增

- **观战页各玩家视野叠加**：迷雾局观战页（桌面与手机）新增「视野」切换，默认「全图」叠加各座位视野边界，也可「代入」某座位——视野外压暗、未见敌军隐藏，地形、总部与据点仍公开；回放随步还原，揭雾或终局后自动收起。见 [README.md](README.md)「迷雾局观战与回放」。
- **观战视野接口**：观战状态新增 `fog.viewerVision`（各座位当前可见格，揭雾 / 终局为 `null`），观战事件与 SSE 新增增量 `vision`（缺省沿用、对象只列变化座位、`null` 表示全图）；玩家与进行中 public 视角不下发，导出的回放不携带。口径见 [docs/API.md](docs/API.md)「各玩家视野叠加」。

### 修复

- **导入回放安全加固**：导入边界校验座位、资源/收入数值与 `game_start` 唯一性，拒绝未知 owner、`__proto__`、重复开局和空记录；玩家名、class 与资源卡片统一白名单/转义，避免恶意回放执行脚本、读取本地观战/控制令牌或写原型。
- **玩家 / 观战页字段清洗**：`rank` 收为有限整数，`playerClass` 只保留安全字符，`rankings:[null]`、空分数项与不可安全数值化的对象被过滤或转义，避免注入节点、空行与排行榜崩溃。

### 测试与验证

- `npm run build` 通过；全量 `npm test` 171 文件 / 2,162 例全过，`npm run check-version` 6 处版本引用均为 4.0.4。
- 新增覆盖：观战视野投影（状态 / 非 SSE / SSE、增量与 `vision: null`、旧档补种子、导入导出不携带 `vision`）；导入回放安全（恶意回放、未知座位 / `__proto__`、资源与收入数值、重复 `game_start`、空记录）及玩家 / 观战页排名字段清洗；视野叠加的时间轴、拖步与代入裁决交互回归。
- `PLAYWRIGHT_CHANNEL=<chrome|msedge> npm run test:e2e`：**20/20** 通过（desktop 10 + mobile 10），含真实雾港对局的单座位增量、全图/代入切换、回放跟随与终局收起，以及手机端点按隐藏敌军的回归用例。

## 4.0.3

### 变更

- **迷雾模式纳入回放统计**：fog 回放归档到 `records/V3` 后由 `npm run stats-all` 计入统计与娱乐看板（`stats.json` / `fun-stats.json`）；统计脚本按 `game_start.mode` 通用解析，前端已支持 fog 标签、筛选与模式分布，盲射落空（`hit:false`）计入攻击落空率。竞技场与 RL 仍不参与（fog 图 `modelEval: false`），口径见 [docs/STATS.md](docs/STATS.md)「迷雾模式」。
- **房主观战令牌自动携带**：房主建房返回的观战令牌由前端按对局保存，未参战房主开局后自动带令牌进入观战页，房间卡可复制含令牌观战链接；换房或切换对局不会串用。说明见 [README.md](README.md)「迷雾局观战与回放」。

### 修复

- **迷雾事件披露对齐规则**：追赶补给对匿名公开视角删除裁决总分；总部伤害对第三方与匿名公开、隐藏攻击者脱敏；占点与维修按执行者/目标可见性披露。见 [skill/fog.md](skill/fog.md)、[docs/API.md](docs/API.md)。

### 测试与验证

- `npm run build` 通过；全量 `npm test` 169 文件 / 2,075 例全过，`npm run check-version` 6 处版本引用均为 4.0.3。
- 新增 fog 回放统计用例：双人雾港（摧毁总部、盲射落空、淘汰归属）与三人雾渡（轮数裁决）经 `extractMatch → aggregate` 计入模式分布与模型榜，娱乐统计的地图阶段与淘汰榜同样计入 fog。
- 新增覆盖：追赶补给在状态 / 非 SSE / SSE × 玩家 / 观战 / 匿名九组合，总部/占点/维修投影，以及前端揭雾角标与锁定页公开字段。

## 4.0.2

### 变更

- **迷雾终局公开**：对局进入 `game_over` 后，匿名/public 与观战同权，无需观战令牌即可读取全量单位、原始全量事件、完整裁决与比分，事件序号回到全局值；进行中的对局仍保留令牌与安全投影，揭雾期不解冻历史。规则见 [skill/fog.md](skill/fog.md)，接口口径见 [docs/API.md](docs/API.md)。
- **终局不再校验观战令牌**：已结束的迷雾局即使携带无效或他局令牌，状态、非 SSE 事件与 SSE 仍按 public 全量返回，不再 401；客户端也不再把本地残留令牌发出去。严格校验只在进行中生效。

### 修复

- **已打开的迷雾观战页在终局后自动解锁**：锁定页每 25 秒匿名复查一次，对局结束后自动切到全量回放并停表；直接进入已结束的对局也无需令牌，进行中的锁定与令牌提示不变。
- **`wait-turn.mjs` 迷雾模式误判**：等待脚本把 `fog` 并入同时回合判定，按 `plan.committed` 判断规划窗口；此前落入顺序模式读取恒为 `null` 的 `turn.currentPlayerId`，双方会一直空等到超时。
- **匿名 `game_start` 补公开地图**：迷雾局进行中的公开事件现带 `mapId` / `mode` 与开局公共地形，匿名观战可重建棋盘；单位、总部、玩家、资源与据点仍不下发，旧固化事件不回填。
- **未占座房主进入游戏改跳观战页**：前端先判断是否参战、再检查棋盘是否就绪；房主开局旁观不再停在玩家页提示「获取对局状态失败」。

### 测试与验证

- `npm run build` 通过；全量 `npm test` 168 文件 / 2,054 例全过，`npm run check-version` 6 处版本引用均为 4.0.2。
- 迷雾专项 `tests/engine/fog-* tests/api/fog-* tests/config/fog-* tests/public/fog-*` 11 文件 / 156 例全过；新增终局匿名全量、SSE 全量、无效/陈旧令牌在终局被忽略而进行中仍 401、锁定页自动解锁与等待脚本迷雾判定用例。

## 4.0.1

### 修复

- **迷雾事件改为发生时刻固化**：事件写入时即为每个座位与公开视角算好披露并持久化，玩家与公开视角的读取、补拉、SSE 只回放固化结果；观战与回放仍是全量事件（仅剥离内部固化表），揭雾只对之后的新事件生效。旧存档（4.0.0 及更早）缺少固化数据时回落到按读取时状态投影，仅作兼容。
- **迷雾区域攻击/治疗逐目标披露**：第三方只收到当时可见命中格/目标的伤害与血量，落空只发给攻击者，隐藏攻击者的身份与瞄准几何被删除；区域治疗不再把隐藏目标的 `targetId` / `amount` / `targetHp` 带给第三方。
- **迷雾淘汰事件不再泄露击杀者**：`player_eliminated.eliminatedBy` 只发给被淘汰者本人与击杀者，其他玩家与公开视角删除该键；状态响应里的 `players[非本人].eliminatedBy` 同样只保留给本人与击杀者。
- **迷雾游标改为观者序号**：对局开始后 `seq`、`lastEventSeq`、`wait` 的 `afterSeq` / `seq`、SSE `id` / `Last-Event-ID`、`stateVersion` 与 ETag 都只对观者可见事件递增，堵住用序号差推算隐藏行动的旁路；大厅期仍用全局 `stateVersion`（`host/max-players` / `host/seats` 不发事件也改状态，否则条件 GET 会错误 304），观战与非迷雾局保持全局序号。
- **迷雾删除非本人 `players[].stats`**：伤害、击杀、占点等聚合计数会旁路隐藏行动，玩家视角只保留自己的统计，公开视角全部删除，缺失表示不可见而不是 0。
- **迷雾非观战视角删除 `lastActivityAt`**：该字段会随隐藏动作变化，玩家与公开视角不再返回，观战视角保留。

### 测试与验证

- `npm run build` 通过；全量 `npx vitest run --minWorkers=1 --maxWorkers=2` 168 文件 / 2,021 例全过（261.77s），`npm run check-version` 6 处版本引用均为 4.0.1。
- 迷雾专项 `tests/engine/fog-* tests/api/fog-* tests/config/fog-* tests/public/fog-*` 11 文件 / 125 例全过；规则与接口口径见 [skill/fog.md](skill/fog.md)、[docs/API.md](docs/API.md)。

## 4.0.0

### 新增

- **第五种玩法「迷雾模式」（`fog`）**：同时回合的秘密计划叠加视野迷雾，只隐藏敌方单位，地形、总部与据点公开；有总部、无炮火与贴目，侦察、残影、盲射与交火揭示构成信息战。规则见 [skill/fog.md](skill/fog.md)。
- **两张迷雾地图**：「雾港」（`fog-harbor`，2 人，全程迷雾）与「雾渡」（`fog-crossing`，3 人，最后 3 轮揭雾）；视野半径、揭雾轮次与校验规则见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)。
- **观战令牌与服务端投影**：fog 局建房返回只读 `spectatorToken`，无令牌只得到公开安全视角；`units` / `events` / `adjudication` 按观者投影，ETag 与 `Vary` 随观者区分。接口口径见 [docs/API.md](docs/API.md)。

### 变更

- **模式路由与复盘规范补 fog**：`skill/SKILL.md` 增加 `fog.md` 路由，复盘入口增加 `review-fog.md`（信息战决策、盲射收益、侦察存活、残影利用）。迷雾局本期不纳入统计看板、竞技场与 RL 评估，见 [docs/STATS.md](docs/STATS.md)。

### 测试与验证

- `npm run build` 通过；全量 `npx vitest run --minWorkers=1 --maxWorkers=2` 166 文件 / 2,005 例全过，`npm run check-version` 6 处版本引用均为 4.0.0。
- 迷雾专项 12 文件 / 125 例全过（引擎 34、API 23、配置 18、前端 34、算法 16）；终局 `result`、他人 `adjudicationScore`、淘汰事件 `score`/`removedUnitIds`、真实 pino 日志的 `spectatorToken` 四处旁路均有断言。
- `node script/fog-selfplay.mjs --games 60` 两图共 120 局：0 非法动作、0 未完赛（雾港均 20 轮、雾渡均 24 轮）。

## 3.9.11

### 变更

- **「双线抉择」先手贴目下调（平衡性调整）**：`dual-lanes` 的 `komi.supplies` 从 10 降到 2——该图 208 起始补给 + 0 初始单位 + 5 行动点，旧贴目让后手第 1 回合多出一种 5 兵组合，实测先手胜率被压到 36%。其余顺序图仍按旧口径一跳，标定惯例见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)「先手贴目」。
- **竞技场榜单与玩法统计重算**：同时回合池补入长弓回廊 672 局（8 个算法各 168 局，2,688→3,360 局），总对局 51,691→52,363、数据截至 2026-11-14；玩法统计看板补入 tg_0269~tg_0276 共 8 局回放（268→276 局，数据截至 2026-11-17）。标准模式名册未变（26 位参与者，含 19 个模型），`dual-lanes` 历史战绩仍是旧贴目口径。

### 修复

- **同时回合移动结算按真实路径复核**：计划期仍允许依赖己方爆破投影穿过障碍，但结算时按单位实际起点和真实地形重新检查移动路径；若投影中的拆除未实际成功，移动以新失败原因 `path_blocked` 失败并停在原地，不再穿过完好的障碍（`src/engine/simultaneousResolve.ts`）。算法内置结算镜像同步见[算法日志](algorithms/docs/RELEASE_NOTES.md)。
- **随机地图初始单位数按出生位对齐**：多人局出生位共享邻格时，后处理出生位原本可能少 1 个初始单位（8 人局、显式 6 单位或 5 人歼灭局可复现），预览又只回显 `slot_a`；现在相邻格不足时用 2 环空格补位、仍不足则全员统一降级，回显实际数量（`src/config/randomMap.ts`）。
- **拒绝重复的据点 ID**：地图加载器现在于加载期要求 `controlPoints[].id` 全图唯一；此前同 ID 据点可通过校验，实时收入和据点持有按据点对象重复计数，而重启恢复按 `pointId` 合并，导致同一局前后计分口径不一致（`src/config/loader.ts`）。
- **零单位开局者不再被步级清场提前淘汰**：大逃杀第 1 轮双方零单位时，原实现会在任一非空步骤结束后立即按 `army_destroyed` 清场，使排队「等待→部署」的玩家在部署前出局；现在本轮开始零单位的玩家豁免步级清场，等本轮全部队列走完后统一检查，成功部署后恢复正常规则（`src/engine/simultaneousResolve.ts`）。算法内置结算镜像同步见[算法日志](algorithms/docs/RELEASE_NOTES.md)。
- **导入回放后不再保留在线对局选择**：文件导入现在清空当前对局选择并退出实时模式，改名、删除、强制裁决等操作不会误作用于此前的在线对局；改名入口同时增加回放态守卫（`public/app.js`、`public/spectator-m.js`）。
- **畸形裁定排名不再使分数面板崩溃**：回放中的 `rankings` 若含 `null` 或缺少有效 `playerId`/`rank` 的行，现按无效排名忽略并回退到分数排序；此前任意一行缺字段都会在构建排名 Map 时抛错，导致观战页无法渲染（`public/app.js`、`public/spectator-m.js`）。

### 测试与验证

- `npm run build`、`npm run check-version` 通过；`npm test` 全量串行 154 文件 / 1,876 例全过（默认并行下曾有 10 例负载型 5 s 超时，受影响文件串行复跑亦通过）。
- 回归覆盖同时回合路径复核（2 例引擎 + 1 例 `royale-model` 对拍）、随机地图出生位（1 例）、重复据点 ID（1 例）、大逃杀零单位开局（2 例，含 `royale-model` 对拍）、观战导入选择（6 例）与畸形排名（2 例）；相关测试见 [simultaneous-steps.test.ts](tests/engine/simultaneous-steps.test.ts)、[royale.test.ts](tests/engine/royale.test.ts)、[spectator-import-selection.test.ts](tests/public/spectator-import-selection.test.ts)。
- 归档 tg_0257~tg_0276 共 20 局回放与 41 份复盘（tg_0267 三人局三份名次）。

## 3.9.10

### 新增

- **新增同时回合地图「长弓回廊」（`longbow-gallery`）**：2 人局 180° 对称岩障战场，游侠射程固定 4 格、其余兵种机动压到 1–2 格，前进基地 14 点部署折扣与低占点/高击杀权重让远程火力成为胜负主线；配置见 [`maps/longbow-gallery.json`](maps/longbow-gallery.json)。
- **竞技场与前端接入**：新图自动进入建房地图库与评估控制台「同时回合」地图池，静态地图指纹已重算补入，首页模式卡文案与控制台展示顺序同步。

### 变更

- **同时回合规范补图**：`skill/simultaneous.md` 增 `longbow-gallery` 专属小节，`review-simultaneous.md` 升到 3.2 补远程接敌窗口复盘要点；README、AGENTS、`skill/SKILL.md` 与算法笔记的内置地图清单一并同步，图池口径见 [RL 日志](rl/docs/RELEASE_NOTES.md)。

### 测试与验证

- `npm run build`、`npm run check-version` 通过；`npm test` 152 文件 / 1,861 例全过（首次全量运行时 `tests/api/control-auth.test.ts` 真实 socket 用例 5–10 s 超时，单文件与二次全量复跑均通过，属既有偶发，与本版无关）。
- 落地链路验证：`loadMaps()` 加载 15 张图、`local-worker` 的 `reset` / `decide` 可正常开局、`round_robin.py --mode simultaneous --maps longbow-gallery` dry-run 正确识别，相关回归 188 例全过。
- 平衡性验证：初版 headless 自对局 96 局横向选型 + 60 局独立种子复核（`dest-prob` / `kriegspiel` / `random-sim` / `prism`）显示游侠为绝对主力（伤害占比 99.7%、部署占比 34.6%），0 非法动作、0 超时；据此将游侠 HP/防御下调至 76/4、重装移速提到 2、支援 `healRange` 提到 3，并把 `enemyHqDamage` 降到 4，最终数值以地图配置为准。

## 3.9.9

### 新增

- **新增大逃杀算法「堡垒」（`bastion` v1）**：逐行动点束搜索规划整轮，位置价值同时计价「存活」与「进攻覆盖」，叠加敌方威胁场、按地图半径自适应的接敌梯度与残血集火，终局逐步重放剔除非法动作。设计、参数与已知限制见 [算法档案](algorithms/docs/algorithms/bastion.md)。

### 变更

- **镜湖进复盘规范与地图清单**：`review-royale.md` 升到 1.2，补镜湖的据点/炮火/裁决口径与复盘要点；README、AGENTS、`skill/SKILL.md` 的内置地图清单补上 `mirror-lake`。
- **大逃杀三人评估名册扩到 5 个算法**：`bastion` 与 `random-royale` / `echelon` / `apex` / `ark` 一样声明 2/3 人准入，评估控制台与「大逃杀 · 三人」分榜名册同源取自注册表；2026-11-10 跑批后榜单已刷新，`bastion` 双人 1537 / 三人 1482。

### 测试与验证

- `npm run build`、`npm run check-version` 通过；`npm test` 152 文件 / 1,861 例中 1,860 例通过，唯一失败固定在 `tests/api/control-auth.test.ts` 的真实 socket 用例（整轮并发下 5–10 s 超时，两次跑命中的用例不同；单独复跑 13 例全过），属既有偶发，与本版无关。
- 真实引擎黑盒换座（`script/horizon-arena.mts`，双人 8 局/对手，seed-base 800，2026-11-10）：`bastion` 对 `random-royale` 16:0、`echelon` 12:4、`apex` 4:12、`ark` 4:12，两图均 0 非法动作；单次决策 max ≈40 ms、均值 ≈17 ms。详见 [算法日志](algorithms/docs/RELEASE_NOTES.md)。
- 竞技场跑批落库并刷新榜单：大逃杀双人 432→960 局（镜湖首秀 240 局）、三人 288→576 局（96 个完整 superblock、0 残块）；统计看板同步纳入 tg_0255、tg_0256 两局回放（254→256 局）。原始 `arena/matches.jsonl` 与 `arena/details/` 仍不入 git。

## 3.9.8

### 新增

- **新增大逃杀地图「镜湖」**：半径 6 的双人对称湖岛图，湖水环抱湖心维修点、四条栈道连通两岸；前 5 轮发育，第 6 轮起炮火逐轮收缩，第 30 轮按兵力与击杀裁决收口。
- **竞技场评估控制台与分榜纳入镜湖**：与雪花、狭路相逢同列大逃杀模式，显示名取自地图清单。

### 测试与验证

- `npm run build` 通过，`npm test` 全部用例通过；镜湖经 headless 自博弈两批各 40 局及内置算法交叉验证完成数值标定，评测工具见 [`script/balance-royale.mjs`](script/balance-royale.mjs)。

## 3.9.7

### 变更

- **观战续接 SSE 不再重放整段历史**：观战页带事件游标（`?after=<最后 seq>`）建连，历史只下载一次，不再对重复事件逐条线性比对。
- **事件日志与时间轴标记增量渲染**：日志行与回合标记按步复用而非每步整表重建，长局的回放、拖动与实时跟进开销不再随局长线性放大。
- **棋盘静态地形改为离屏缓存**：玩家页与观战页（桌面 + 移动）把地形画进离屏层复用，动画帧与悬停重绘只叠加单位与特效；爆破等改地形时按修订号失效重画。
- **落盘不再阻塞事件循环**：单局快照与全量导出改为串行异步队列，仍保留 `fsync` 与原子轮转，成功响应即已持久化，同局写操作按请求顺序串行；磁盘队列存在已提交未完成的写入时 `/readyz` 返回 503 `{"status":"persisting"}`，就绪时仍精确返回 `{"status":"ready"}`。

### 修复

- **大厅不再提前公布一个并不存在的先手**：未编排座位（`seatMode: "random"`）时，座位表原本把 1 号座位标成「先手」，可开局时服务端会重洗座位并随机抽起点，实际先手常常是别人。现在只有房主指定过先手（已保存编排或草稿）才显示该标记，其余行统一给「设为先手」；非房主自述改为「出生点与先手开局随机」。
- **改完座位立刻开局也会按刚改的顺序**：房主点「设为先手 / 上移下移」后 180ms 合并窗口内点「开始游戏」，开始请求会抢在座位 PUT 前面，服务端拿旧座位表（含旧先手）开局。现在开始前先等座位意图落库，超时未同步则提示而不开局。

### 测试与验证

- `npm run build`、`npm run check-version`、`npm test`（151 文件 / 1850 例）与 `npm run test:e2e`（桌面 + 移动视口 16 项）全通过。
- 座位回归：座位 PUT 人为延迟 600ms 时点「设为先手」再「开始游戏」，`seats` 先于 `start` 发出且开局先手就是刚选的那位；大厅座位列表未编排时不标任何先手、草稿指定后立刻标出该行（桌面与移动端共用断言）。
- 观战与持久化回归：按 `after` 续接 SSE、钉住回放时复用日志行与标记、切换房间清空旧行、爆破后回退重画地形；成功响应前已 fsync、写入期间 `/readyz` 降级、close 前排空队列并导出最新状态。

## 3.9.6

### 变更

- **降低对局运行开销**：单局快照改为紧凑 JSON，仍保留同步 `fsync` 与原子轮转，成功响应前已完成落盘；新增单局快照成功/失败、耗时及 UTF-8 字节指标。
- **页面空闲时休眠**：桌面与移动端的大厅、观战列表轮询在请求结束后再调度，后台暂停、恢复可见时补拉；棋盘静止后停止动画帧，状态变化、特效及治疗聚合会重新唤醒绘制。

### 修复

- **删除或归档最后一局后不再被旧备份恢复**：有效主存档（包括空列表）不再合并旧备份中的对局，主文件缺失、损坏或格式不支持时仍可回退恢复。
- **SSE 历史补发遵循背压**：缓冲满时暂停并在排空后从下一帧继续，历史与实时事件保持顺序；积压超过 1 MiB 或 15 秒仍未排空时断开连接并清理资源，客户端可按事件游标重连。
- **前端状态同步保持一致**：移动观战自动跟随同步选局标签、裁决按钮及抽屉，过期请求不再覆盖新房间；无响应体的 304 保留现有计分与计划，并继续处理已排队的刷新。

### 测试与验证

- `npm run build:all`、`npm test`（151 文件 / 1835 例）及版本一致性检查通过；新增 `npm run test:e2e`，在 Edge 的桌面与移动视口通过 8 项真实浏览器回归，覆盖开局与 SSE、慢网单飞、后台恢复、自动跟随及动画休眠。
- 性能基准分别测量单局快照、显式全量落盘、完整/投影响应最终序列化和纯回放解析，采用 8 次预热与 64 次采样；临时存档隔离并自动清理，报告仍写入 `temp/perf/latest.json`。

## 3.9.5

### 新增

- **先手贴目成为可调规则（顺序模式）**：非先手座位第一次行动前直接拿到 `balance.komi.supplies` 点补给并代替该回合收入，2 人局即后手贴目，写 `0` 时开局完全对称。字段缺省仍是旧口径的一次开局收入，8 张顺序内置图已按旧口径声明，平衡不变；细则见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)「先手贴目」。
- **贴目在客户端可见**：记为带 `komi: true` 的 `income` 事件，事件流显示「收入 +N（先手贴目）」，资源卡「下回合补给」预估把尚未到手的贴目算进去，规则速查新增「先手贴目」chip。

### 变更

- **熔池王座转向占点**：总部血量 100 → 200，裁决分里总部伤害权重 `enemyHqDamage` 7 → 1，贴脸速拆的收益与难度同时被压回据点争夺（`maps/molten-throne.json`）。
- **熔池王座全兵种火力下调**：步兵 24 / 斥候 21 / 重装 31 / 游侠 34 / 支援 8（原 28/25/36/40/10），拆满血总部由 3–5 刀变成 7–12 刀；斥候血量 58 → 34（同斥候两刀见骨）、移动 5 → 4，偷袭与消耗战成本同步抬高（`skill/simultaneous.md`）。
- **地图编辑器贴目字段只在顺序回合出现，旧图回显按全部出生槽折算**：切到同时回合 / 大逃杀后序列化不再写出 `balance.komi`；没写贴目的旧图预填折算值，各座据点类型不一致时取最低额度并在标签里标出区间，不动输入框就不写入配置、导出后仍走历史结算。

### 修复

- **Windows 上部署会被远端构建输出打断**：`deploy/deploy.py` 把 docker 构建逐行 print 到控制台，非 UTF-8 代码页（cp936）遇到 `✓` 抛 `UnicodeEncodeError`，脚本停在「构建启动」阶段而旧容器继续服务。现在控制台保留原代码页、只把编不出的字符换成占位符，UTF-8 日志仍全量写入（`deploy/deploy.py` / `deploy/DEPLOYMENT.md`）。

### 测试与验证

- `npm run build` 与 `npm test`（149 文件 / 1763 例）通过；熔池王座回归断言钉住总部 200 血、`enemyHqDamage 1`、斥候 34 血 / 移速 4 与全兵种攻击向量；贴目新增引擎、加载器校验、API 端到端、前端收入预估与地图编辑器用例，内置顺序图的 `komi.supplies` 被钉成等于旧口径一跳。
- 同种子 12 局自博弈（dest-prob vs prism）：平均回合 12.5 → 16.8，总部伤害分占比由 15.5% 降到 4.3%，拆家局 11/12 但都要拖到第 15 回合之后。
- 地图编辑器回显经浏览器实测三张图：出生槽类型不一致时显示区间标签、改动后写入 `komi`、各座一致的旧图仍是普通标签，校验均无问题。部署后线上冒烟：`/api/skill/manifest` 报 3.9.5，战壕两人局先手结束第 1 回合后后手 45 → 57，收入事件为 `komi: true` / `base 12` / `breakdown []`。

## 3.9.4

### 变更

- **HY4 正式版与预览版分开统计**：统计看板中正式版记为 `Hy4`、预览版记为 `Hy4preview`；预览版 17 局历史回放与复盘已迁移到 `Hy4preview`，正式版从新对局起单独累计。复盘命名的模型短名同步区分为 `hy4` / `hy4preview`。

### 修复

- **wait-turn.mjs 超时退出码不再丢失**：`finish()` 的退出定时器此前被 `.unref()`，timeout 路径在事件循环排空后进程直接以 0 退出，而 skill 契约里 0 = 轮到玩家，对局 agent 会把超时误当自己的回合去刷状态、重复操作。现在定时器保持 ref'd、判定到 my_turn / game_over / eliminated 后立即结束主循环，四条退出路径实测均返回契约退出码（`skill/wait-turn.mjs` / `tests/skill/wait-turn.exit-code.test.ts`）。
- **大厅地图卡在窄窗 / 矮屏不再裁切**：桌面大厅的地图预览卡此前只有「宽 ≥1101px 且高 >860px」能完整显示——矮屏档（≤860px 高，如 1280×800）把卡片压到 144px，而「名称 + 6 行数值表 + 更换地图」要 170px，数值表末行与按钮被 `overflow:hidden` 裁掉，962×522 等窗口连地图名都看不到。现在这两档保持数值表与宽屏一致的两列 6 行不变，把卡片加高到 184px 并收紧信息栏间距，实测 962×522 ～ 1440×900 全部视口（含加入游戏页与房态卡）信息完整落卡内且不新增滚动条（`public/play.css` / `tests/public/lobby-compact.test.ts`）。

### 测试与验证

- `npm run build` 与 `npm test`（148 文件 / 1744 例）通过；新增 wait-turn.mjs 进程级退出码回归测试（stub 服务器 + 真实脚本断言 shell 退出码，旧代码下 timeout / game_over 两例按预期失败）。`npm run stats-all` 重算 244 局，`Hy4preview` 保留 17 局、正式版暂无对局。

## 3.9.3

### 新增

- **大逃杀三人竞技场**：三人跑批从标准、歼灭、同时回合扩到大逃杀，该模式 4 个算法（`random-royale` / `echelon` / `apex` / `ark`）通过三人准入，对局冻结在 `royale-3p-v1` 并单列「大逃杀 · 三人」并列感知 Plackett-Luce 分榜。地图池只有 `snowflake` 与虚拟随机图 `random-royale`——`narrow-road` 的布局只有双人。

### 变更

- **四个模式全部可跑三人批**：标准、歼灭、同时回合、大逃杀的三人允许列表与控制台人数切换同源，控制台不再把大逃杀算作「没有三人分榜」的模式。
- **大逃杀三人批需显式声明模式**：`round_robin.py --player-count 3` 默认仍按标准模式解释，跑大逃杀要带 `--mode royale`；评估控制台会自动带上该参数。

### 测试与验证

- 真实引擎跑完 8 个阵容×地图批次（**288 局**、48 个完整 superblock、0 残块、6 局并列、0 批次失败，用时 18m21s），分榜 4 个算法全部非 provisional（`apex` 1874 / `ark` 1818 / `echelon` 1407 / `random-royale` 901），每算法 216 局、三个座位均 72 局。
- 规则版本、任务模式透传、无三人布局地图拒绝与分榜名册隔离均有回归；`npm run build` / `npm test`（**147 文件 / 1740 例**）与 RL pytest（**343 passed / 13 skipped**）通过。

## 3.9.2

### 新增

- **同时回合三人竞技场**：三人跑批从标准、歼灭扩到同时回合，该模式的 8 个算法（`random-sim` / `dest-prob` / `kriegspiel` / `matrix-eq` / `prism` / `tempo` / `tempo-weave` / `horizon`）通过三人准入，对局冻结在 `simultaneous-3p-v1` 并单列「同时回合 · 三人」并列感知 Plackett-Luce 分榜。控制台在同时回合计可切三人，地图用 `standoff` 与虚拟随机图 `random-simultaneous`（`mistpine` / `molten-throne` 只有双人布局，不参与三人批）。

### 变更

- **三人同时回合需显式声明模式**：`round_robin.py --player-count 3` 默认仍按标准模式解释，跑同时回合要带 `--mode simultaneous`；评估控制台会自动带上该参数，人数切换提示中列出三种可用模式。

### 测试与验证

- 真实引擎跑完 112 个阵容×地图批次（**2016 局**、336 个完整 superblock、0 残块、0 批次失败，用时 1h32m），分榜 8 个算法全部非 provisional，三个座位均按六局双向轮换实际出手。
- 规则版本、任务模式透传、地图三人布局校验与分榜名册隔离均有回归；`npm run build` / `npm test`（**147 文件 / 1738 例**）与 RL pytest（**341 passed / 13 skipped**）通过。

## 3.9.1

### 新增

- **歼灭模式三人竞技场**：三人跑批从标准模式扩展到歼灭模式，5 个歼灭算法（`random-annihilation` / `shrinkroll` / `vortex` / `crucible` / `sovereign`）通过三人准入，对局写入 `annihilation-3p-v1` 并单列一份并列感知 Plackett-Luce 分榜。控制台与 CLI 沿用同一套六局双向 superblock 规则，地图须显式选择——目前只有 `artillery-zone` 与虚拟随机图 `random-annihilation` 带三人布局。

### 变更

- **三人榜按模式取名册**：分榜只列本模式通过三人准入的算法，标准三人榜不再出现歼灭算法、歼灭三人榜也不再出现标准算法，避免两侧各背一串 0 局条目。

### 测试与验证

- 真实引擎三组三人歼灭阵容（`artillery-zone` 两组、`random-annihilation` 一组）全部正常终局、三个座位均实际出手；歼灭三人的规则版本、manifest 续跑、地图布局校验与分榜隔离均有回归。`npm run build` / `npm test`（147 文件 / 1736 例）与 RL pytest（339 passed / 13 skipped）通过。

## 3.9.0

### 新增

- **标准模式三人竞技场**：评估控制台新增三人跑批，按阵容 × 地图生成六局双向 superblock，用独立的并列感知 Plackett-Luce 评分，双人 Bradley-Terry 榜不变。RL 模型不参加三人局，用法见 [RL 文档](rl/README.md)。
- **三人公平性与残块审计**：每人每个出生座位两次、先手两次，任意两者相对行动先后各三次；只有完整六局块进入评分并用 superblock bootstrap 给区间，残块单独计数。
- **排行榜双人 / 三人二级分类**：四种玩法模式仍是一级页签，标准模式下新增「双人 / 三人」切换，三人榜独立分池，榜单数据增加 `divisions`。

### 变更

- **KPI 卡统一口径**：双人/三人共用同名同序的 6 张指标卡，模式专属指标排到末尾——双人为局数覆盖度，三人为完整 superblock 与唯一胜率，总局数卡不再重复标注平局数与占比。

### 修复

- **方法论区不随切换更新**：原先只在首次加载时渲染，切换玩法模式后评分模型、赛制版本仍是旧文案；现在随榜单一起重绘，并补上三人赛制版本。

### 测试与验证

- 静态图与随机图各真实跑完 1 个六局 superblock，0 批次失败、0 残块；浏览器验证三人榜展示、控制台人数联动与算法/地图过滤。
- `npm run build` 与 `npm test`（**147 文件 / 1732 例**）、RL pytest（**336 passed / 13 skipped**）通过；三人榜 **2,520 局**、420 个完整 superblock、0 残块。

## 3.8.21

### 变更

- **裁决线算法（verdict）v2**：赶路与拆墙距离从六边形直线换成"墙可爆破"的路径场，只在双方总部原本不连通的地图上启用；`whirlpool` 竞技场 144 局从 0 胜 96 负 48 平变为 **108 胜 36 负（75%）**，其余 6 图逐图胜率与上一版一致（随机图 1pp 量级波动）。细节见 [算法日志](algorithms/docs/RELEASE_NOTES.md)。

### 修复

- **评估控制台按算法清空旧局命中 0 局**：下拉给的是不带版本的 `algo_<name>`，对局记录里是 `algo_<name>@<version>`，精确比较永远不相等；现按算法名匹配该算法全部版本，带版本 id 与模型文件名仍精确匹配。

### 测试与验证

- `npm run build`、`npm run check-version` 通过，vitest 146 文件 / 1699 例通过；verdict v2 竞技场跑批 3,745 局后重算榜单：v2 评分 **1929**、胜率 **87.4%**，`whirlpool` 144 局 108:36，headless 标定批次零非法动作。

## 3.8.20

### 新增

- **竞技场玩法统计图表化**：新增零依赖 SVG 图表模块（雷达图 / 柱状图 / 堆叠条 / 对比条 / 热力图 / 散点），玩法统计页补齐打法风格雷达、地图先手胜率、决策耗时分布、动作类型分布、模型 × 地图交叉胜率、座位依赖检测与地图静态指纹七块看板。
- **地图静态平衡指纹**：新增 `npm run arena-map-fingerprint`，从 `maps/*.json` 计算对称性、HQ 间距、控制点偏置与地形阻塞，输出 `public/data/arena-map-fingerprint.json`，供与对局统计做相关性分析。
- **评估控制台内嵌控制令牌输入**：控制令牌可在竞技场控制台直接填写并存入本机浏览器，无需再到对局页设置。
- **各模式随机图进评估目录**：四种模式各有一个虚拟随机图地图 id——`random`（标准，沿用历史 `--map random` 口径）、`random-annihilation`、`random-simultaneous`、`random-royale`；选中后每局现生成一张该模式的对称随机图，随机图对局按 id 归入对应模式榜单。大逃杀随机图沿用两张静态大逃杀图「无回合上限」的口径，地图 id 与同名算法属不同命名空间。
- **评估控制台维护任务进度与日志**：重算榜单（榜单 → 玩法统计两步）与清空旧局（扫描 → 重写 → 完成）改为后台维护任务，控制台用独立进度条与实时日志区展示（与跑批面板并列），任务运行时轮询提速到 1s；`/api/arena/eval/status` 新增 `auxTask`，两个写接口立即返回任务快照、并发时返回 409，重算失败也落在任务日志里。

### 变更

- **对局明细移出 `matches.jsonl`**：裁决 7 分项、动作类型分布、控制点易手、policy 信号改为聚合时从本地 `arena/details/` 按 `(detailFile, gameIndex)` 派生，写入 `arena-stats.json` 快照；单行体积从 2.5–4.5 KB 回到约 1.2 KB，`detail` 缺失时玩法统计降级、榜单不受影响，`generateArenaStats` 支持 `--no-details` 跳过明细读取。
- **评估跑批并发上限 8 → 16**：控制台 jobs 输入同步放宽，实际可达并发仍受物理核数与内存约束。
- **whirlpool 退出模型评估**：该图声明 `"modelEval": false` 后，竞技场跑批在组批阶段跳过所有含模型的批次（计划与总结各注一行原因，不计失败批次），只跑算法对算法；同时修掉模型在「无回合上限」与「禁用总部出兵」地图上整批崩溃的问题。字段只影响评估链路，引擎与建房不变，详见 [地图格式](docs/MAP_FORMAT.md)。

### 修复

- **竞技场地图标签露英文 id**：榜单与玩法统计的地图筛选/表格对不在 `maps/*.json` 里的地图（随机图）回退到地图 id，标准模式的历史 `random` 对局一直显示「random」；现内置四种模式随机图的中文名并与控制台目录对齐。
- **评估跑批进度条一直是空轨道**：`#eval-progress-fill` 只有 id、没有 `eval-progress-fill` 样式类（3.5.2 起的潜伏 bug），填充块没有高度与颜色，跑批时只看得到底槽；补上样式类，并把进度从「按批次」改为「按局」（一个模型批次可能几分钟，按批走会长时间停在 0%），启动/加载模型阶段显示流动条纹。
- **训练环境只对 `random` 播种随机图**：worker 接受 `random-annihilation` 等虚拟 id 后，`map_mix` 若写到这类 id 会生成一张无种子的图、破坏 gym seed 复现；本地训练环境改为对四个虚拟随机图 id 统一带种子（静态图路径不取 `np_random`，既有训练随机流不变）。同时建房接口对评估批次 id 返回带指引的 400（改用 `mapId=random` + `random.mode`），随机图 id 的「仅评估链路」边界写进表注释与 [API 文档](docs/API.md)。
- **并发跑批写坏对局记录**：`--jobs 8` 时多个评估进程并发 append `arena/matches.jsonl` 会丢行/坏行（本次 5 行只剩尾部，榜单页显示「已加载（5 条警告）」）；评估写盘改为跨进程加锁的整行追加（累积文件与批次明细同入口），现存坏行已清理、榜单与玩法统计已重算。
- **标准模式只勾算法被当成全部模型**：控制台只勾算法时不再隐式带上 19 个模型（标准模式显式传 `--models none`），`round_robin.py` 的 `--models` 支持 `none`/`off` 表示不带模型；缺省仍是全部模型，非标准模式遇到 `none` 视为未指定而非报错。

### 测试与验证

- 真实引擎 2 局验证单行 1163–1197 B、明细派生命中 2/2；全量 38,785 局聚合 7 秒、明细覆盖 7,200 局（其余本地明细已清理属预期降级）；浏览器验证图表渲染与旧数据降级。
- 各模式随机图真实引擎冒烟：三种模式共 24 局（歼灭 4 个算法、同时回合 5 个、大逃杀 4 个的配对组合）全部完赛、0 批次失败；大逃杀 8 局均以淘汰收场（无回合上限裁决），歼灭/同时回合沿用各自静态图的回合上限惯例。榜单与玩法统计生成器把三个虚拟 mapId 分别归入对应模式；控制台目录与前端内置标签以目录对齐断言校验（未做浏览器人工复核）。
- `npm run build` 通过；vitest 146 文件 / 1693 例通过；pytest 331 例通过（另有 13 例跳过；`test_random_annihilation_map_plays_sequential` 在整包运行偶发红、单跑 10/10 通过，属随机歼灭图的既有抖动）。

## 3.8.19

### 新增

- 新增大逃杀专用「方舟算法」（`ark` v1）：独立实现安全格容量分配、行动组合调度与缩圈增援评估，已接入大厅和竞技场评估目录。设计边界与已知限制见 [算法档案](algorithms/docs/algorithms/ark.md)，黑盒评估口径见 [算法日志](algorithms/docs/RELEASE_NOTES.md)。

### 测试与验证

- 新增 45 项算法与注册回归；构建、版本一致性、严格类型检查和全量 1652 项测试通过，浏览器目录及真实 HTTP 对局验证通过。

## 3.8.18

### 新增

- **标准模式视差算法（`parallax` v1）**：依据规则独立实现整回合行动组合搜索、对手反击检验与总部防守预判，按本局配置适配地形和兵种；大厅与评估控制台可选。机制与逐项限制见 [算法档案](algorithms/docs/algorithms/parallax.md)，评估口径见 [算法日志](algorithms/docs/RELEASE_NOTES.md)。
- **视差独立黑盒评估工具**：支持固定种子成对换座、多人自由混战及变轮廓/变兵种的随机挑战图，分开报告正常胜负、截断局与非法动作；报告仅写 `temp/`，不污染正式竞技场战绩。

### 测试与验证

- 固定实现真实引擎 **70 局：58 胜 10 负，另 2 局截断**，零非法动作或未完成局；四张双人图 45:3、随机挑战 8:0，但多人仅 1:5，尚未全面压制。地图、种子、截断口径与性能见 [算法评估记录](algorithms/docs/RELEASE_NOTES.md)。
- 新增视差 **67 项**规则差分与战术回归，全量 **144 文件 / 1607 用例通过**；构建、版本一致性及新增文件严格类型检查通过。浏览器验证模式筛选、实际机器人对局和观战，无控制台错误。

## 3.8.17

### 新增

- **歼灭统御算法（`sovereign` v1）**：依据规则独立实现概率齐射竞价、多轮炮火逃逸、协同让行与移动爆破，读取本局配置适配地图；大厅、runner 与评估控制台可选。机制与强度边界见 [算法档案](algorithms/docs/algorithms/sovereign.md)。
- **统御本地黑盒评估工具**：支持换座、随机新图、2–8 人与严格非法动作审计，报告仅写临时目录，不污染竞技场历史。

### 测试与验证

- 独立真实引擎 **304 局，254 胜 50 负、零非法动作或未完成局**；静态双人对 crucible 为 30:10，随机新图为 8:12，未达到全面压制。图池、种子与多人结果见 [评估记录](algorithms/docs/RELEASE_NOTES.md)。
- 浏览器验证统御仅出现在歼灭目录、单算法启动限制与双算法可启动状态，控制台无错误；本地黑盒工具只写临时目录，正式榜单由竞技场跑批另行入榜（当前 192 局）。
- 新增统御 58 项规则与战术回归；构建、版本一致性和新增脚本/测试严格类型检查通过，全量 **143 文件 / 1540 用例通过**。

## 3.8.16

### 新增

- **大逃杀雁阵算法（`echelon` v1）**：royale 模式首个强度算法。逐拍效用决策：敌军落点扩散预报（含"躲避者"事件史校正）+ 均匀方差解析击杀概率与集火 + 炮火圈生存调度（疏散/部署/治疗全镜像引擎口径）+ 爆破距离场开路（snowflake 的凹地与花心全靠重装拆墙进入）+ 编成缺口与兵力上限；全部规则参数从对局 config 读取，对未来新增 royale 地图无需改动。设计及评估见 [算法开发笔记](algorithms/docs/ALGORITHMS_NOTES.md#echelon雁阵算法)。

### 变更

- **对拍 harness 支持 royale**：`script/horizon-arena.mts` 的算法模式校验从写死 `simultaneous` 改为按地图 `mode` 字段，大逃杀两张图可直接 headless 标定；评估控制台大逃杀模式自此有 `random-royale` + `echelon` 两个条目可组批。

### 修复

- **评估控制台地图池漏列**：控制台地图目录此前是手写清单，新增的歼灭图 `trench-run`（战壕）与标准图 `multiplayer-ring`（六方环线）/ `whirlpool`（星海漩涡）都没进目录，前端另有一份手写 id→中文名表，新图直接露出英文 mapId。现改为启动时读取 `maps/*.json`（显示名取 `name`、分池取 `mode`），四种模式 13 张静态地图 + 「随机图」全部可选；榜单与玩法统计的中文名统一取自 `GET /api/maps`，不再各维护一份对照表。

### 测试与验证

- 大逃杀 headless 对拍（真实引擎，逐局交换座位）：`echelon` 对 `random-royale` snowflake 2P **30:0**、narrow-road 2P **19:1**、snowflake 3P 1v2 **6:0**，全部对局 0 非法动作，决策耗时单轮 max 39.9 ms。
- 新增 `tests/algorithms/echelon.test.ts`（20 例）与 `echelon-selfplay.test.ts`（两图自博弈 0 非法）、评估控制台地图目录回归 1 例（每张 `maps/*.json` 必须进目录）；`npm run build` 通过、全量 `npm test` **142 文件 / 1482 例全绿**（已含合入的 3.8.14 / 3.8.15 用例）。

## 3.8.15

### 新增

- **歼灭熔炉算法（`crucible` v1）**：整回合束搜索在即时执行镜像上排激活序列，按本局裁决权重计价军力与击杀，扣对手集火回推与缩圈逃逸推演的圈伤；独立设计、零依赖、不按地图名分支，随机新图（零初始单位、非零占领权重、全图消耗战）自动适配，与 `shrinkroll`、`vortex`、随机基线构成歼灭四算法池，设计及强度边界见 [算法开发笔记](algorithms/docs/ALGORITHMS_NOTES.md#crucible熔炉算法)。

### 测试与验证

- 新增熔炉算法 9 项回归（模式隔离、整局零拒绝、空场随机图部署、集火斩杀、危险区疏散、部署补刀 id 解析、确定性），竞技场评估接口歼灭算法数同步为 4。
- 真实引擎双人 **346 局 338 胜 8 负、零非法动作**：固定两图对 vortex 80:0、对 shrinkroll 75:5、对随机基线 120:0；随机新图 10 张对 vortex 21:1、对 shrinkroll 20:2、对随机基线 22:0。图池、种子与已知败局见 [评估记录](algorithms/docs/ALGORITHMS_NOTES.md#crucible熔炉算法)，不代表未来必胜。
- `npm run build` 与版本一致性通过，全量 **140 文件 / 1459 用例通过**。

## 3.8.14

### 新增

- **大逃杀绝境算法（`apex` v1）**：地形与缩圈时空寻路、连续爆破开路、兵力配比、多情境整轮束搜索与对抗校验，独立实现且不按地图名称分支。大厅与评估控制台可选择，与随机基线组成大逃杀双算法池，设计及强度边界见 [算法开发笔记](algorithms/docs/ALGORITHMS_NOTES.md#apex绝境算法)。
- **大逃杀本地对战工具**：真实引擎换座对战随机基线、独立启发式对手或自博弈，统计胜负、未结束、耗时与失败动作，不写入竞技场历史。

### 测试与验证

- 新增 35 项规则对拍、19 项策略回归，并覆盖大厅与评估接口、桌面/移动端算法清单；浏览器验证大逃杀双算法可选及单算法启动限制。
- 真实引擎双人 180 局 **179 胜 1 平、零非法入队**；六人自博弈 2 局完赛，三人 3 局到 80 轮仍未结束。图池、种子及已知败局见 [评估记录](algorithms/docs/ALGORITHMS_NOTES.md#apex绝境算法)，不代表未来必胜。
- `npm run build`、版本一致性及附加类型检查通过，全量 **139 文件 / 1450 用例通过**；真实 HTTP + runner 对局正常结束，双方零动作拒绝、零运行错误。

## 3.8.13

### 新增

- **歼灭旋涡算法（`vortex` v1）**：按引擎公式预判下一轮炮火安全圈做疏散主项，威胁图稳杀集火与走位风筝，按歼灭裁定口径（血量价值 ×2、击杀 ×0.5）反推权重并激进补员；独立实现、零依赖，与 `shrinkroll`、随机基线共同构成歼灭三算法池，设计及评估见 [算法开发笔记](algorithms/docs/ALGORITHMS_NOTES.md#vortex旋涡算法)。

### 修复

- **竞技场评估 harness 快照缺炮火区**：headless 对拍脚本补 `artillery` 与地图半径，与线上响应口径一致；此前 strict 审计报的非法动作均源于此，修复后审计零非法。

### 测试与验证

- 歼灭 strict headless 对拍：`vortex` 对 `random-annihilation` 两图各 20 局 **40:0**、零非法，4816 次决策全部被引擎接受，决策耗时 p95 ≤ 2.03 ms；6 个相关测试文件 78 用例通过。

## 3.8.12

### 新增

- **缩圈推演算法（`shrinkroll`）**：歼灭模式的搜索型算法（注册版本 `v1`），回合内束搜索 + 按缩圈时间线多轮投影 + 轮界裁决投影 + 多人领先者压制；机制、参数与实测见 [`shrinkroll.md`](algorithms/docs/algorithms/shrinkroll.md)。

### 测试与验证

- 强度：对内置 `random-annihilation` 两图 240/240 全胜，自我镜像 50.0% / 49.7%，3 人局第一名 90.0%（+2 随机时 100%），随机歼灭图 97.9%，6 人 32/32，零非法。
- 新增 28 例（镜像对拍 17 / 确定性 6 / 自博弈 5）；`npm run build` 通过，全量 **137 文件 / 1393 用例全绿**（退出码 0）。

## 3.8.11

### 新增

- **编辑器炮火缩圈预览**：歼灭 / 大逃杀地图的编辑器工具条新增轮次滑块，仅这两类模式显示；拖动即画出危险区与下一轮预警圈（配色与实战一致），读数显示轮次、安全半径与下次收缩。预览只在编辑器本地生效，不写入导出 JSON；改炮火参数 / 半径 / 切模式 / 导入后滑块上限重算并夹取当前轮次。
- **歼灭地图「战壕」（`trench-run`）**：双人 1v1，83 格三格宽蛇形长廊横穿圆心，两端各一条对角侧路；炮火第 3 轮起每 2 轮收缩，第 17 轮只剩圆心一格。圆心不设据点：两端各一座前沿基地与一座维修站，两侧各两座补给站（共 8 座）。

### 测试与验证

- `tests/public/map-editor.test.ts` 补充 24 例（时间线、逐轮覆盖、收到底、轮次夹取、导出不受影响），`tests/api/trench-run.test.ts` 新增 6 例（格数与地形/据点计数、出生槽镜像、缩圈时间线、仅支持双人、双人开局与收缩削血）；`npm run build` 通过，全量 **134 文件 / 1364 用例全绿**（退出码 0）。

## 3.8.10

### 新增

- **歼灭随机算法（`random-annihilation`）**：歼灭模式的随机基线，逐人轮流语义；与标准 `random` 共用轮流枚举，并按引擎口径跳过炮火危险区内的部署（起点/落点）与治疗（支援兵/目标），走进危险区仍合法。独立注册名、展示名与参与者 id `algo_random-annihilation@v1`，详见 [`random-annihilation.md`](algorithms/docs/algorithms/random-annihilation.md)。
- **大逃杀随机算法（`random-royale`）**：大逃杀模式的随机基线，同时回合计划队列；攻/治瞄向格子、同一单位可跨行动点连续行动，枚举层与「同时随机算法」共用 `algorithms/lib/random-plan.mjs`。参与者 id `algo_random-royale@v1`，详见 [`random-royale.md`](algorithms/docs/algorithms/random-royale.md)。
- **竞技场接入歼灭/大逃杀跑批**：`round_robin.py` 支持四种模式，`evaluate_cross.py` / `local-worker` 打通歼灭（逐动作 + 轮界炮火）与大逃杀（计划队列）的进程内对局；评估控制台这两个模式改为可启动，非标准模式统一拒绝模型座位（RL 模型仍只覆盖标准模式）。

### 变更

- **三个随机基线拆成独立条目**：标准 `random` 回归仅标准模式，与 `random-annihilation`、`random-royale` 的注册名、展示名、版本与竞技场参与者 id 全部分开；历史 `algo_random@v1` 的战绩归属不变。
- **竞技场榜单只显示有对局的模式**：注册表声明了某模式、但一局都没打过的基线，不再在页面上生成 0 局空榜。
- **非标准模式需要两个算法才能跑批**：控制台按「该模式注册/勾选的算法数 < 2」禁用启动并提示；歼灭/大逃杀目前各只有 1 个随机基线，第二个算法落地后即可直接开跑。

### 测试与验证

- 新增 [`random.test.ts`](tests/algorithms/random.test.ts)（12 例）：三个条目的载荷形态与短路、炮火区部署与治疗过滤（含「走进危险区仍合法」对照），以及 `artillery-zone` 整局零非法并正常完赛、`snowflake` 跑满 6 轮零入队拒绝且炮火圈收缩。
- 生命周期与跑批链路：`local-worker` 补大逃杀整轮计划与歼灭逐动作回合、模式隔离；`test_round_robin_modes.py` 覆盖四模式解析；`test_evaluate_cross_simultaneous.py` 补 `random-royale` 两轮结算与 `random-annihilation` 零拒绝；评估控制台接口与前端提示同步。
- 大厅 bot 接口补三个条目的准入/拒绝与目录回归；注册表、工具函数与算法下拉测试同步。
- `npm run build` 通过，`npm test` 全量 133 文件 / 1334 例全绿；`python -m pytest tests/rl -q` 76 例通过。

## 3.8.9

### 新增

- **大厅容量上限**：活跃大厅数达到 `TACTICAL_GAME_MAX_LOBBIES`（默认 200）时建房返回 503 `lobby_capacity`。上限与部署见 [docs/API.md](docs/API.md)。
- **房主结算幂等**：`host/force-resolve`、`host/skip-turn` 支持 `Idempotency-Key`；`force-resolve` 带 `{"repeat": true}` 可跳过守卫并推进一轮。

### 变更

- **保留期**：代码默认值改为大厅 2 小时、终局 3 天（原 24 小时 / 7 天，均可用环境变量覆盖）；`compose.yml` 的大厅仍传 24，部署需显式设 `2`。
- **重启后的存量同时回合局**：存档缺省视为「本轮已结算」，不自动推进；需玩家新一次入队 / 提交，或房主显式带 `{"repeat": true}` 解锁。

### 修复

- **控制接口鉴权**：转发头（`X-Forwarded-For` 等）可把远程请求伪装成本机，绕过 `AUTO_CONTROL_TOKEN`（含竞技场 5 个端点）。现只认回环 socket 且不带任何转发头，地址缺失按非本机。
- **同时回合结算**：同一轮可被重复结算（补给多发、缩圈多推一轮），锁定射击还会命中已淘汰单位的残留目标、虚增击杀分。现重复结算返回 409 `round_already_resolved`，淘汰时同步把单位置为死亡。
- **建房落盘**：建房时同步重写全量 `games.json`，对局多时拖慢创建；现改为去抖合并写（250ms，最长 2s），单局快照仍在响应返回前落盘。
- **大厅座位同步**：迟到的旧大厅响应会把已提交的座位顺序回退、「恢复随机」被在途请求撤销、座位控件与「添加 AI」在开局后永久消失。现按 `gameId` 与 `seatVersion` 丢弃过期响应，恢复随机先作废排队中的请求。

### 测试与验证

- 新增控制鉴权、大厅容量、轮次守卫、落盘与座位同步的回归；`npm run build` 通过，全量 **132 文件 / 1315 测试全绿**（退出码 0）。


## 3.8.8

### 新增

- **座位编排**：大厅成员列表直接承载座位编排，房主可调顺序、恢复随机、指定先手（`simultaneous` / `royale` 为「置顶」），桌面与移动端同步。非房主只读并显示自己的座位号与顺位。
- **即时生效**：每次调整都会自动提交，连点合并成一次提交；`ifVersion` 冲突自动 rebase 重发，失败回退到服务器座位并提示。提交中的行变淡、地图标记呈虚线，恢复随机可 5 秒内撤销。
- **地图联动**：出生点标记显示座位号与玩家色，顺序模式先手带 ▲ 角标，悬停行与标记互相高亮。映射按 `layoutSlots` 的 `slot.id` 匹配、不能按数组下标，见 [docs/API.md](docs/API.md)。
- **兼容性**：未编排座位时开局的出生点、行动顺序与 `rngState` 与 3.8.7 一致，座位视图 `spawnSlotId` 恒为 `null`；编排后有人进出导致座位表与在场玩家不一致时降级为随机配对并记 warning。
- **座位接口**：新增 `PUT` / `DELETE /api/games/:id/host/seats`，`ifVersion` 冲突返回 409 `seat_conflict`。
- **大厅字段**：`/lobby` 新增 `seatMode` / `seatVersion` / `firstSeat` / `seats` / `layoutSlots`，`firstSeat` 仅顺序模式有意义。

### 变更

- **大厅页面压缩**：地图台与信息面板限高、矮屏再收紧一档，底部按钮行完整可见，房间卡默认只显示 Game ID、凭证收进「更多」。上一版地图台更高、凭证三行常显、「连接进入游戏」大厅期就可见，现在仅 active 显示「进入游戏」。

### 测试与验证

- 新增座位编排与地图联动的前后端测试（列表交互、合并提交与冲突 rebase、按 `slot.id` 匹配、按模式先手归一化）；`npm run build` 通过，全量 **126 文件 / 1234 测试全绿**（退出码 0）。

## 3.8.7

### 新增

- **视界算法（`horizon`）**：同时回合模式的多轮视界规划器，把单轮分步结算后的棋盘投影到终局估胜率，用同构对手场景与对抗探针校验计划，再做逐行动点束搜索；只读公开状态，不使用地图 ID 与对手隐藏队列，详见 [`horizon.md`](algorithms/docs/algorithms/horizon.md)。
- **评估跑批逐局入库**：`evaluate_cross` 每完成一局就追加到累积 JSONL，中断只丢进行中的一局，断点续跑只补差额；控制台逐局透传进度，并按同图同对历史均速预估剩余耗时。

### 变更

- **README 瘦身为入口文档**：核心规则改为模式速览表并指向 `skill/`，算法列表只留一句定位 + 档案链接（战绩交给 `/arena.html` 与算法档案），单位表与逐图数值不再复写；REST API 章节拆到 [`docs/API.md`](docs/API.md)（补齐 `plan/wait`、`plan/reorder`、skill/健康/指标、长轮询、回放库、AI 机器人与竞技场评估等接口），AI 用法、地图格式与统计说明分别拆到 [`docs/AI_PLAYERS.md`](docs/AI_PLAYERS.md)、[`docs/MAP_FORMAT.md`](docs/MAP_FORMAT.md) 与 [`docs/STATS.md`](docs/STATS.md)。
- **参考文档改为中性陈述**：`deploy/DEPLOYMENT.md` 全文中文化，并去掉「now performs」「is now the legacy format」等随时间失效的变更语气；`docs/API.md` 同步去掉「新增」「目前」等表述，变更说明统一留在本文件。
- **文档同步校正**：RL 迭代日志补齐 3.7.0 / 3.7.1 的训练环境与模型接口变更；API 事件表补 `wait` / `bot_failed`；`AGENTS.md`、`skill/SKILL.md` 与 `skill/review-royale.md` 补齐 `narrow-road` 地图信息；删除根目录旧 `standard.md` 拷贝；算法日志注明 3.6.1–3.6.5 无算法侧变化。
- **发版日志归档**：1.x / 2.x 的 15 个小节拆到 [`docs/release-notes-archive.md`](docs/release-notes-archive.md)，主文件只保留 3.x；规范文件同步注明归档边界与「归档内容不回改」。
- **移除过期文档**：删除 `VITE_MIGRATION.md`（Vite 早已进入生产构建）、`docs/IMPROVEMENTS.md`（2026-09-13 审计快照）、`docs/forge-balance-review.html`、`docs/rl-next-generation-training.md`（基于 3.0.3 的旧规划）以及未跟踪的 `docs/map-drafts/` 地图草稿；同时修正 `AGENTS.md` 中指向不存在的 `.zcode`/`.pi`/`.qoder` 拷贝目录的说明。

### 修复

- **Agent 简写表补漏**：`AGENT_NAMES` 缺少 `TE`（Trae）、`OC`（OpenCode）与 `WEB`（WebAgent），导致统计看板把回放里的 `TE` / `OC` 原样显示；已补齐映射、同步 README 对照表并加回归断言。
- **评估控制台缺少「雾杉疏林」**：地图目录原先只写死对峙之地与熔池王座，新图上线后无法在控制台选 `mistpine` 跑批；已补入同时回合地图池并加回归断言。
- **各模式 skill 的移动寻路规则口径不一致**：`SKILL.md` 原先把「单位挡路」写成四模式通用规则，与同时回合/大逃杀的计划期地形寻路冲突。现按模式拆分：标准/歼灭明确敌我单位（含友军）与总部挡路，同时/大逃杀明确单位与总部不挡路、队列不解锁路径。
- **skill 补齐 HTTP 交互细节**：`curl -f` 会丢弃 4xx/5xx 响应体，`GET /api/games/:id` 顶层即 game 对象且 `players` 是按席位键控的对象，动作/计划接口支持 24 小时 `Idempotency-Key` 幂等重试。均已写入 skill 并加回归断言。

### 测试与验证

- 新增控制台同时回合地图目录与 `mistpine` 起步回归，以及 skill 寻路、响应结构与幂等重试回归；`npm run build` 通过，`npm test` 全量 118 个测试文件 / 1087 个用例通过。

## 3.8.6

### 新增

- **新地图「雾杉疏林」（`mistpine`）**：同时回合 2 人对垒，半径 9 的疏林原野上双方各 34 单位，零经济、总部禁部署、每轮 12 行动点、30 回合上限，180° 旋转对称；配置见 [`maps/mistpine.json`](maps/mistpine.json)。
- **地图编辑器支持开裂地图**：取消可用格子必须六向连通的限制，增删地块可把地图断开成多座互不相连的岛屿；服务端地图加载同步放开，开裂地图可正常建局。
- **竞技场「平均决策耗时」统计**：模式评分榜与每模型玩法画像新增该列，评估跑批逐动作记录每次决策（含被拒重选与计划提交）的墙钟耗时并按参与者加权平均；历史对局无计时数据显示 —。
- **评估控制台「清空旧局」**：旧局占满目标局数后新批次只会提示「无需补跑」，新增弹窗按模式/地图/参与者筛选并试跑预览命中数，确认后直接删除 `arena/matches.jsonl` 中命中的对局（已提交的 git 历史仍可找回），重新跑批即可累积带决策计时的新对局。

### 修复

- **地图编辑器进入时地图被裁切**：100% 缩放改为按可视区域适配整图，进入页面、重置缩放以及调整半径或窗口尺寸后都能看到完整地图。
- **观战回放控制条图标大小不一**：按钮原用字体符号，不同字体回退下大小与粗细不一致；统一改为与移动端同源的 Lucide 图标，播放/暂停同步切换图标与无障碍标签。

### 测试与验证

- 新增地图编辑器整图适配回归断言；Chrome 无头浏览器验证 100% 初始视图、放大/重置与半径变更均正常。
- 新增雾杉疏林地图加载与开局回归（34 单位、40 树 / 5 水、180° 对称、零经济不可部署），并覆盖支援兵作为初始单位的地图预览渲染。
- 新增竞技场决策耗时聚合回归（字段缺失、计数为 0 等口径）与算法对局全链路实测（random ≈0.75ms/次、greedy ≈0.68ms/次），新增清空旧局接口回归（归档落盘、跑批中拒绝、文件缺失空操作）；`npm run build` 通过；`npm test` 全量 116 个测试文件 / 1056 个用例通过，`tests/rl` pytest 73 通过。

## 3.8.5

### 新增

- **「经纬算法」（tempo-weave）**：同时回合模式的任务排程算法，按行动点预算竞价排程变长任务，并用独立分步结算镜像做己方队列投影；实现零导入、不读取地图 ID、不使用对手隐藏队列，注册名 `tempo-weave`，详见 [`tempo-weave.md`](algorithms/docs/algorithms/tempo-weave.md)。
- **真实引擎标定**：两图 ×4 对手 ×30 局全部 30:0（合计 240/240），standoff 三人 15/15、六人 24/6，API 拒绝 0。

### 变更

- **同时回合竞技场扩至 7 名参与者**：新增 528 局后 `arena/matches.jsonl` 共 37,008 局，同时榜扩至 1,008 局；tempo-weave 首战 288:0 / 评分 2355，tempo 134W/154L / 1444，prism 229W/59L / 1839（同时榜第二）。

### 修复

- **观战页未选对局时残留空白面板**：资源、回合、分数面板清空后不再留下空壳，棋盘右下角的空坐标提示也不再绘制；选中对局后各面板正常出现。

### 测试与验证

- 新增 `tests/algorithms/tempo-weave.test.ts`（74 例）与 `tests/algorithms/tempo-weave-selfplay.test.ts`（5 例），覆盖信息隔离、缓存失效、镜像对拍及双人/三人/六人整局。
- 3.8.5 集成复验 79 项通过；真实引擎抽样 8:0，HTTP 链路 3 局正常完赛、零拒绝。
- `npm run build` 通过；`npm test` 全量 116 个测试文件 / 1040 个用例通过。

## 3.8.4

### 新增

- **「时序掌控算法」（tempo）**：同时回合模式的内置算法，把队列位置当结算拍，按「第 k 拍 × 格子」的威胁时间线评估移动暴露，并结合比分与剩余轮数调节攻守；实现不读地图 ID，注册名 `algo_tempo`，详见 [`tempo.md`](algorithms/docs/algorithms/tempo.md)。

### 测试与验证

- 新增 `tests/algorithms/tempo.test.ts`（11 例），覆盖决策短路、锁定射击、治疗、占点与真实 standoff 整轮入队校验。
- 新增 `script/tempo_benchmark.mjs` 真实引擎跑批工具；2026-10-24 标定（每对 60 局）对 random-sim 100%、dest-prob 55.0%、kriegspiel 50.0%、matrix-eq 43.3%。
- `npm run build` 通过；`npm test` 全量 114 个测试文件 / 961 个用例通过。

## 3.8.3

### 新增

- **「棱镜算法」（prism）**：同时回合模式的整轮搜索算法，逐行动点联合搜索完整计划队列，并对四种对手行为假设镜像分步结算；注册名 `prism`，详见 [`prism.md`](algorithms/docs/algorithms/prism.md)。
- **同时回合榜单纳入 prism**：192 局跑批后 `arena/matches.jsonl` 增至 36,480 局，同时榜 480 局；prism 首战 181:11、评分 1977（样本为双人两图，不构成稳定优势结论）。

### 修复

- **大厅已结束对局显示成等待开局**：恢复 `game_over` 房间时正确显示「已结束」、胜者与结束回合，隐藏开始/加入/进入按钮并提供「查看回放」，建房表单的地图摘要同步房间实际地图。

### 测试与验证

- 新增 `tests/algorithms/prism.test.ts`（2 例）与 `tests/algorithms/prism-selfplay.test.ts`（3 例），覆盖计划复用、双人整局与三人前四轮零非法。
- 真实引擎换座冒烟 14:0（7 组 ×2 局，仅接口与强度冒烟）；扩展大厅与 `game_over` 回归测试。
- `npm run build` 通过；`npm test` 全量 113 个测试文件 / 950 个用例通过。

## 3.8.2

### 新增

- **AI 竞技场评估控制台支持同时回合模式**：`/api/arena/eval/start` 按地图 `mode` 接受 `simultaneous` 批次（`standoff` / `molten-throne`）并拒绝混模式，地图、算法与模型清单随模式联动；`round_robin.py` 新增 `--mode`。
- **进程内评估链路接入同时回合**：`rl/training/local-worker.ts` 支持队列动作、按座位脱敏，`evaluate_cross.py` 支持逐轮入队、提交与统一结算。
- **同时回合首轮榜单**：288 局跑批全部入库，`arena/matches.jsonl` 累积至 36,288 局，新增 4 名参与者各 144 局的同时榜。

### 修复

- **`npm run test:rl` 在 Windows cmd 下无法启动**：改为经 `script/rl-test.mjs` 解析 `rl/.venv` 解释器路径并透传 pytest 参数，cmd / PowerShell / Git Bash 均可用。

### 测试与验证

- `npm run build` 通过；`npm test` 111 个测试文件 / 944 个用例、`npm run test:rl` 73 个用例通过。
- 新增同时模式评估控制台与 `local-worker` 回归测试；288 局跑批 0 失败，榜单前四：矩阵均衡 1730、兵棋推演 1692、落点概率 1676、同时随机 903。

## 3.8.1

### 变更

- **matrix-eq / kriegspiel / dest-prob 升级 v2**：三个同时回合算法适配 3.8.0 分步结算——重写镜像结算与队列前缀投影、支持同单位跨行动点连续动作、按 `attacksPerUnit` 限制攻击，并补充 `wait` / `demolish`；详见 [`matrix-eq.md`](algorithms/docs/algorithms/matrix-eq.md)、[`kriegspiel.md`](algorithms/docs/algorithms/kriegspiel.md)、[`dest-prob.md`](algorithms/docs/algorithms/dest-prob.md)。
- **同时回合算法 runner 支持 `wait`**：`algorithms/lib/api-client.mjs` 与 `interfaces.mjs` 新增 `wait`，算法可主动对齐行动点。

### 修复

- **同时回合结算健壮性**：部署引用未知单位时记录 `unknown_unit` 而不中断本轮；部署/治疗事件补齐坐标，回放可按步还原完整计划。
- **random-sim 升级 v2**：适配分步结算，同单位可跨行动点行动，修复行动点用不满与枚举口径不一致。

### 测试与验证

- 新增/扩展三个算法的单测与自博弈，覆盖队列投影、`attacksPerUnit`、`wait` / `demolish` 及两图整局零非法。
- kriegspiel 与真实引擎逐点对拍 40 个局面零偏差；标定中 matrix-eq 对 v1 24:6、对当前 v2 kriegspiel/dest-prob 各 7:23，kriegspiel 对 random-sim 60:0、对 dest-prob v1 52:8（180 局零非法），dest-prob 对 v1 50/60（短板与负结果见各算法档案）。
- `npm run build` 通过；`npm test` 全量 111 文件 / 939 例通过。

## 3.8.0

### 新增

- **同时回合模式改为按行动点分步结算**：计划队列的顺序就是行动点顺序——所有玩家的第 1 条动作同时结算完成后再结算第 2 条，依此类推。同一单位可在多个行动点连续行动（移动→攻击→再移动等），每个行动点每人仍只能执行一条动作；`round_resolved.results` 的每条结果与动作事件新增 `step`，`round_resolved` 新增 `steps`。
- **新增「待命」动作**：`POST /api/games/:id/plan/wait` 消耗 1 行动点、不做任何事，用于把关键动作对齐到更晚的行动点；计划面板同步增加「待命」按钮。
- **每单位每轮攻击上限**：新增地图配置 `balance.attacksPerUnit`（默认 1）限制同一单位本轮的攻击次数；入队、重排、撤回后的计划校验与结算兜底都会执行，超出返回 `attack_limit_reached`。前端单位操作弹窗会显示已排攻击数/上限，达到上限后不再提供攻击选项。
- **同一步先移出、再移入**：同一步内 A 离开 X、B 进入 X 可同时成功，交换位置与链式腾格也允许；若依赖的移出失败，依赖的移入随之失败。
- **失败连锁**：单位在较早行动点硬失败（移动失败、目标非法、单位已不存在等）后，该单位本轮后续排队的动作全部作废（`action_failed`，reason `previous_action_failed`），行动点照扣；攻击落空/治疗无人可治不触发连锁。
- **计划期延迟判定**：移动目的地/部署目标被占用、治疗覆盖内无友军、爆破目标被占用等不再在入队时拒绝，改为结算时按该行动点开始时的局面判定；移动范围仍按地形寻路在入队时校验（水/障碍挡路，单位与总部不挡路，因此可排队进入当前被占、稍后腾出的格子）。

### 变更

- **同时回合/大逃杀规则调整**：删除「每单位每回合仅一个动作」「己方队列内重复目标格入队即拒」限制；移动路径不再把单位/总部视为障碍；同一行动点的目的格冲突仍全部失败；爆破产生的平地从下一步起生效。
- **结算事件与统计口径**：`deploy / move / attack / heal / demolish / wait / action_failed` 事件携带 `step`（与 `actionsUsed` 一致）；行动点统计按每名玩家的步序单调累计，重启/回放重建兼容。
- **前端计划面板**：队列条目标注「第 N 个行动点」，重排按钮改为调用服务端原子接口调整结算步骤；单位可反复选择追加动作，移动范围/攻击/治疗预览按队列投影站位计算，当前被占的目的格以橙色提示；玩家与观战端补充 `wait` 事件及新失败原因文案。
- **文档**：`skill/simultaneous.md`、`skill/royale.md`、`skill/review-simultaneous.md`、`skill/SKILL.md`、`README.md` 与规则速查同步改写；同时回合 AI 算法档案标注其镜像校验/模拟器仍为旧口径，待后续适配。

### 修复

- **计划重排改为原子操作**：新增 `POST /api/games/:id/plan/reorder`，只接受当前队列的一个排列并按新顺序做一次计划期校验；非法顺序返回 `invalid_plan_order` 且原计划保持不变。前端不再使用 `plan/clear` + 逐条重放入队，避免中途被拒导致半份计划丢失。
- **撤回后重放校验**：`plan/revoke` 先对剩余队列按新顺序重放计划期校验；若后续动作依赖被撤回的动作（例如攻击只在移动后进入射程），撤回被拒绝并保留原计划，需先撤回依赖动作，避免结算时白烧行动点。

### 测试与验证

- 新增 `tests/engine/simultaneous-steps.test.ts`，覆盖示例 1–5（逐点推进、移动到总部失败、跨步腾格、敌方腾格后进入、移动失败连锁作废）、同步交换/链式腾格、`wait` 对齐、范围/地形拒绝、同一步部署填格、爆破后移动、阵亡单位后续动作与提前终局。
- 更新 `tests/engine/simultaneous.test.ts`、`tests/api/simultaneous-api.test.ts`（多动作入队、`/plan/wait`、`/plan/reorder` 原子重排与非法顺序保留原计划）、`tests/public/simultaneous-ui.test.ts`、`tests/public/plan-tools.test.ts`、`tests/public/playback.test.ts` 与文档断言。
- `npm run build` 通过；`npm test` 全量通过（110 文件 / 927 例）。

## 3.7.5

### 新增

- **新增「矩阵均衡算法」（matrix-eq）：同时回合模式的博弈论路线**：把每轮升维成「计划组合 × 计划组合」的矩阵博弈——我方 10 个候选整轮计划（6 种策略人格 + 4 个随机权重）与敌方镜像计划（含从 `round_resolved` 事件史重建的真实计划）逐组合跑镜像结算器算支付，用 CFR 自我对弈求均衡混合，再按 ε=0.15 与「对实证分布的纯最优响应」混合后抽样；`decide` 在每轮首次调用时求解并缓存整轮计划，之后逐动作吐出入队。注册键 `algo_matrix-eq`，`modes: ['simultaneous']`，大厅算法下拉与 `/api/algorithms` 由注册表自动带出；详细档案见 `algorithms/docs/algorithms/matrix-eq.md`。

### 变更

- **补全同时回合算法清单**：README 与 `algorithms/builtin/README.md` 的算法列表补上 kriegspiel 与 matrix-eq，命令行 `--algorithm` 名称同步。

### 测试与验证

- 新增 `tests/algorithms/matrix-eq-selfplay.test.ts`，在真实 standoff / molten-throne 两人对局与 standoff 三人局（联合场景路径）中校验每个 `decide` 输出均可入队，全部接受、零非法动作并正常完赛。
- 新增无服务器验证脚本 `script/matrix_eq_smoke.mjs`（合成棋盘自博弈：116 个动作零非法、无 NaN、同局同轮可复现、单轮最大 61ms）与 `script/matrix_eq_benchmark.mjs`（镜像裁判，真随机掷骰 + 引擎回合生命周期镜像）。
- standoff 2 人局各 30 局（逐局交替座位）：matrix-eq 对 random-sim **30:0**、对 dest-prob **14:16**（顺序对照合计 **25:35**，n=60 二项检验 p≈0.20）、对 kriegspiel **8:22**；全部 150 局零非法动作，单轮求解最大 173ms。当前排名 kriegspiel > dest-prob ≈ matrix-eq > random-sim；组合池一次性贪心构造是已知短板，改进方向见算法档案。
- 真实服务器端到端：standoff 双 matrix-eq bot 完成 15 回合裁定（149 个动作、30 次提交，零 `action_failed` / `bot_failed`），验证 runner 的 `decide` 循环、整轮计划缓存与事件史读取链路。
- `npm run build` 通过；`npm test -- --testTimeout=30000` 109 文件 / 902 例全绿。

## 3.7.4

### 新增

- **AI 竞技场按玩法模式分榜**：榜单数据改为 `modes[]`，按地图 `mode` 将标准、歼灭、同时回合、大逃杀拆成独立评分池，每个模式内再池化该模式地图并给出分图榜单；页面新增模式切换条，地图池、参评者、对位矩阵、KPI 与玩法统计全部跟随当前模式，不再提供跨模式总榜。算法按 `ALGORITHM_META.modes` 只进入支持的模式，模型默认标准模式；历史 `arena/matches.jsonl` 无需迁移，生成时从 `maps/*.json` 读取模式归档。
- **参与者档案分模式评分**：`arena-stats.json` 保留每个参与者的 `ratings` 分模式记录，档案卡标注主要评分模式；玩法统计同样按模式聚合。
- **评估控制台按模式分组**：控制台新增玩法模式切换，地图与参评算法只显示当前模式支持的项；`/api/arena/eval/status` 返回模式目录，`/api/arena/participants` 返回算法的 `modes`。当前进程内评估链路仍只支持标准模式，其他模式明确标注「暂不支持跑批」并禁用启动，避免跨模式混跑。

### 测试与验证

- 新增 `tests/public/arena-mode.test.ts`，并扩展 `generateArenaLeaderboard` / `generateArenaStats` 的模式分组、算法隔离与档案评分测试。
- `npm run build` 通过；`npm test -- --testTimeout=30000` 108 文件 / 898 例全绿。

## 3.7.3

### 新增

- **新增「兵棋推演算法」（kriegspiel）：同时回合模式的联合计划搜索算法**：把整份计划放入镜像 `resolveRound` 的 JS 单轮结算器真实结算，按 `objective`/`aggressive`/`random` 三种对手性格做蒙特卡洛 rollout，以「均值 − λ·标准差」风险调整分选择计划并爬山精修；复用 dest-prob 的 `computeAim`/`enumerateAims` 与落点模型。注册键 `algo_kriegspiel`，`modes: ['simultaneous']`，大厅算法下拉与 `/api/algorithms` 由注册表自动带出；详细档案见 `algorithms/docs/algorithms/kriegspiel.md`。

### 变更

- **竞技场展示更名**：`Space Bunny(sp)` 统一更名为 `MiniMaxM3.1Flash`，同步更新统计看板数据及回放、复盘文件中的引用。

### 测试与验证

- 新增 `tests/algorithms/kriegspiel-selfplay.test.ts`，在真实 standoff / molten-throne 对局中校验每个 `decide` 输出均可入队，全部接受、零非法动作。
- headless 标定（逐局交替先手，各 30 局 ×2 地图 ×2 对手）：kriegspiel 对 random-sim **60/60**、对 dest-prob **34/60（56.7%）**，全部 240 局零非法；单轮搜索约 20ms、缓存命中时 `decide` 约 2–3ms。
- `npm run build` 通过；`npm test -- --testTimeout=30000` 107 文件 / 888 例全绿。

## 3.7.2

### 新增

- **新增「落点概率算法」（dest-prob）：同时回合模式的第二个内置算法**：为每个敌军建立"原地 + 可达格"的落点概率分布（占点引力、火力机会、我方威胁、支援锚点、原地惯性），在分布上计算预测射击（覆盖格出现概率 × 伤害）、目的格冲突风险（同一格被多人声明会一起失败）与候选落点期望承伤；据点按裁定流量权重 × 预计持有回合 + 收入计价。注册键 `algo_dest-prob`，`modes: ['simultaneous']`，大厅算法下拉与 `/api/algorithms` 由注册表自动带出；详细档案见 `algorithms/docs/algorithms/dest-prob.md`。

### 测试与验证

- 新增 `tests/algorithms/dest-prob.test.ts`（9 例：落点分布、冲突规避、预测射击、arc 治疗、部署、原地占点、提交/无座位/AP 短路、真实 standoff / molten-throne 整轮入队校验）与 `tests/algorithms/dest-prob-selfplay.test.ts`（standoff / molten-throne 整局互相对弈零非法动作）；`tests/algorithms/registry.test.ts`、`tests/api/bots.test.ts` 补 dest-prob 的 modes、展示名与大厅添加断言。
- headless 自博弈（逐局交替先手，种子基 1000）：dest-prob vs random-sim 在 standoff / molten-throne 各 100 局 **100:0**、零非法动作；两图场均击杀 3.10 / 0.96（random-sim 0.23 / 0.01），场均裁定分 1105.10 : 280.13 / 3503.22 : 671.14；另一套种子基 5000 复测各 100 局同样 100:0。3 人 standoff 10:0、6 人 standoff 5:0 零非法冒烟。random-sim 是均匀随机基线，100:0 不代表对真人/RL 模型的强度。
- `npm run build` 通过；`npm test -- --testTimeout=30000` 106 文件 / 885 例全绿。

## 3.7.1

### 变更

- **取消「过期模型」机制**：`v2.3.2@340K`、`v2.5.0@2M`、`v2.6.0@3.6M` 不再有独立过期状态，`rl/models/` 下 19 个可加载模型全部恢复参评与排行；`GET /api/rl/models` 不再过滤，竞技场页面移除「显示已过期」开关与归档表，榜单/统计 JSON 移除 `expired` 系列字段与 `payload.expired` 段，`arena/model-status.json`、`script/expireArenaModels.mjs`、`npm run arena-expire` 及相关测试一并删除，模型状态只保留推荐/历史/作废；`round_robin.py` 自动发现不再排除过期模型（单图 300 批 / 7,200 局），`rl/docs/MODELS_NOTES.md` 与 Docker 打包同步。

### 修复

- **同时回合事件流**：`game_over` 恒为最后一条，回合上限裁决与同回合淘汰都先写完整轮摘要（`round_end`/`round_resolved` 的 `gameOver` 置 `true`）再发终局；`action_failed` 与 `round_resolved.results` 的 `failed`/`fizzled`/`missed` 条目补 `unitId` 与 `detail`（单位类型、起点/目标格、`fromId`），各动作事件补 `actionId`，前端日志可直接定位单位与起止格；既有回放保留原顺序，仅供读取。
- **同时回合 skill 文档按地图拆分**：`simultaneous.md`、`review-simultaneous.md` 改为模式级规则 + 按 `mapId` 的地图重点，补充 `molten-throne` 的全兵种 `single`、AP 4、仅前哨可部署等差异；`SKILL.md`、README、AGENTS 地图清单同步，并由 `tests/skill/simultaneous-docs.test.ts` 守住覆盖。
- **计划队列刷新**：`GET /api/games/:id` 的 ETag 增补请求者本人计划队列摘要，入队/撤回/清空后不再命中 304 旧响应（仅本方队列变化时失效，不泄露对手计划）；桌面与移动端直接用响应回传的 `queue` 更新计划、行动点与棋盘预览。
- **终局写入保护与幂等回放**：终局后 `host/eliminate`、`host/skip-turn`、改名均返回 409 且不追加事件，`endGame` 重复调用幂等，AI runner 不再重启，消除终局后的 `turn_skipped`、`name_rename`、`bot_failed` 与第二条 `game_over`；动作触发终局后同键重试仍返回首次响应，`plan/revoke`、`plan/clear` 支持幂等键，回放响应返回当前计划队列。
- **快照恢复与删除回滚**：主快照缺失/损坏时回退 `.prev`；删除对局或保留期 GC 时快照删除失败不再静默成功，`flush` 失败回滚内存条目并补写快照，避免「接口报错但对局已丢」或重启后已删对局复活。
- **终局统计一致性**：`round_end` 新增 `controlHoldCounted`，回合上限终局在重启与回放重建时补算最后一轮据点流量；同时模式击杀在伤害阶段即归属，击杀者总部同轮先毁也记 `killValue`，淘汰分不随 `turnOrder` 漂移。
- **状态响应与客户端终局态**：`PATCH host/max-players` 推进 `stateVersion`，个性化状态补 `Vary: X-Player-Token`；平局终局同样禁用操作与结束回合，桌面/移动端按终局状态隐藏控件、同时模式确认后禁用；`GET` 合并 `winner/result/phase`，持久化降级 503 触发状态重同步，304 不再被误判为解析失败。
- **SSE、日志与限流**：匿名观战不再共用整局 3 条配额（仍受每局 20 / 每 IP 10 约束）；日志脱敏 `token`、metrics token 与 `Authorization`；`DELETE .../players/:playerId` 的限流桶按参数模板归一化；删除对局时关闭该局 SSE。
- **规则与输入**：同时模式 `line/arc` 受 `attackRange/healRange` 约束；炮火危险区内的维修点不再维修；顺序模式拒绝满血治疗且不扣行动点；非字符串玩家名返回 400 `invalid_move`。`SKILL.md` 伤害浮动改为读取本局 `damageVarianceRange`，README 修正同时模式 heal 请求体并补充 3.7.0 幂等/长轮询/ETag 契约。

### 测试与验证

- `npm run build` 通过；`npm test -- --testTimeout=30000` 104 文件 / 873 例全绿；`pytest tests/rl -q` 66 例通过。
- 新增回归覆盖：终局后 host 淘汰/跳过回合/改名不追加事件，终局后与计划队列的幂等回放，maxPlayers 改变后 ETag 失效，计划响应即时更新本地队列，快照缺失/损坏从 `.prev` 恢复，删除失败保留对局，回合上限终局最后一轮 `controlHold` 重启一致，击杀者总部同轮先毁仍记 `killValue` 与 `line` 射程，满血治疗拒绝，终局隐藏与确认后禁用结束回合控件（`tests/api/game-over-invariants.test.ts`、`tests/state/simultaneous-stats-recovery.test.ts`、`tests/public/plan-tools.test.ts` 等）。
- `npm run arena-leaderboard` 重出 36,000 局榜单：26 个参评参与者，三个原过期模型以 `legacy` 正常显示（评分 1215 / 1290 / 1292），`arena-stats` 生成 27 个档案且无 `expired` 字段；`round_robin.py --dry-run` 为 19 模型 + 6 算法，单图 300 批 / 7,200 局。

## 3.7.0

### 新增

- **动作幂等键**：所有玩法写接口支持可选 `Idempotency-Key`；同键同 body 回放首次响应并带 `Idempotent-Replay: true`，同键不同 body 返回 409 `idempotency_conflict`。键按玩家隔离（不同玩家可用同一原始键），每局保留最近 100 条 / 24 小时，随对局持久化，重启后仍可去重；写快照失败后同键重试会补写落盘。算法客户端与 RL 环境已为每个逻辑动作生成并复用键（`src/api/actions.ts`、`src/types.ts`、`algorithms/lib/api-client.mjs`、`rl/envs/env.py`）。
- **AI 长轮询等待端点**：新增 `GET /api/games/:id/wait?afterSeq=&timeout=`，有事件立即返回、超时返回 `{changed:false}`；每玩家最多 2 个并发等待。`wait-turn.mjs`、算法 runner 与 RL runner 已改为优先长轮询、旧服务器/断线时回退轮询（`src/api/wait.ts`、`src/server.ts`、`skill/wait-turn.mjs`、`algorithms/runner.mjs`、`rl/runners/run_model.py`）。
- **状态响应投影与 ETag**：`GET /api/games/:id` 支持 `include=events,config,adjudication`；`include=state` 只返回运行态（不含历史/配置/裁决），并返回 ETag，`If-None-Match` 命中时 304。默认请求仍返回旧全量响应（`src/api/auth.ts`、`src/api/games.ts`）。

### 变更

- **持久化改为每局快照**：`runtime/store/<gameId>.json` 每局独立写入（临时文件 + `fsync` + 原子替换 + `.prev` 轮转），动作不再序列化全部对局；旧 `runtime/games.json` 仅在首次升级时导入、创建/删除/退出时导出，另提供 `npm run export-state`。启动优先读快照，旧格式仍可迁移；令牌明文在加载时自动转为哈希（`src/state/store.ts`、`script/export-state.mjs`）。
- **凭证哈希存储**：磁盘只保存 `v1:<HMAC-SHA256(pepper, token)>`，原始 token 只在创建/加入响应出现一次；旧明文 token 首次启动自动迁移，旧 token 继续有效。pepper 来自 `TACTICAL_GAME_TOKEN_PEPPER`，否则落到 `runtime/token-pepper`（`src/state/tokens.ts`、`src/api/auth.ts`、`src/api/events.ts`）。
- **限流补齐与有界化**：覆盖所有对局写接口、随机地图预览与事件连接；固定窗口计数表超过 1 万条时清理过期/最旧桶，429 返回 `Retry-After`（`src/server.ts`）。
- **SSE 可恢复与背压**：事件写 `id: <seq>`、连接写 `retry: 3000`，支持 `Last-Event-ID`（与 `after` 取较大值）；配额扩展为每局 + 每 IP + 每玩家，慢消费者连续写入失败 5 次后断开，客户端重连用 `Last-Event-ID` 补尾部（`src/api/events.ts`）。
- **持久化降级响应**：动作已改内存但快照写失败时返回 503 `persistence_degraded` + `{applied:true, requestId}`，不再用 500 诱发盲目重试（`src/api/actions.ts`）。
- **bot 子进程监管与凭证传递**：token 改环境变量 `TACTICAL_GAME_BOT_TOKEN`，不再出现在 argv；bot 异常退出按 0.5s→8s 退避重启，最多 3 次后标记失败并写 `bot_failed` 事件；增加最近 50 行输出缓冲（`src/api/bots.ts`、`rl/runners/run_model*.py`、`algorithms/runner.mjs`）。
- **对局生命周期 GC**：`lastActivityAt` 只在写操作更新；lobby 默认 24h、终局默认 7 天未活动时归档到 `runtime/archive/` 并移除，active 对局不自动删除；启动后每 10 分钟检查一次，可用 `TACTICAL_GAME_LOBBY_TTL_HOURS` / `TACTICAL_GAME_OVER_TTL_HOURS` 调整或置 0 关闭（`src/state/store.ts`、`src/server.ts`）。

### 修复

- **动作/连接的可恢复性**：SSE 断线不再从头重放；持久化失败有明确 `applied` 语义；ID 令牌迁移不要求玩家重新加入；旧格式 `games.json` 在没有新快照时仍可恢复（`src/api/events.ts`、`src/api/actions.ts`、`src/state/store.ts`）。

### 测试与验证

- `npm run build` 通过；`npm test -- --testTimeout=30000` 103 文件 / 869 例全绿。3.7.0 新增 12 例：幂等回放/冲突/降级 3、wait 超时/唤醒/鉴权 3、状态投影/304 2、生命周期归档 2、`Last-Event-ID` 1、明文 token 迁移 1。
- 重点覆盖：同键重试只生效一次；磁盘写失败返回 503 且内存状态已生效；`include=state` 不含事件/配置；旧明文 token 迁移后仍可认证；SSE 从 `Last-Event-ID` 续传；lobby 归档后 active 对局保留。


## 3.6.5

### 变更

- **持久化写入改为可恢复轮转**：状态文件先写临时文件并 `fsync`，再把上一份完整文件轮转为 `games.json.bak` 后原子替换；启动时主文件损坏或不兼容会归档为 `.corrupt-*` / `.schema-*` 并尝试 `.bak`，不再静默清空内存对局（`src/state/store.ts`）。`/readyz` 现在会检查地图表与状态目录可写性，异常时返回 503，正常时仍保持 `{"status":"ready"}`（`src/server.ts`、`src/config/loader.ts`）。
- **引擎查询改用派生索引**：新增 `GameIndex`（棋盘/地形/占位/炮火区/单位与总部 ID），按 `GameState.stateVersion` 惰性重建；可达格与攻击/治疗形状增加按版本缓存，索引不进入持久化，旧存档加载后自动重建（`src/engine/gameIndex.ts`、`validation.ts`、`units.ts`、`combat.ts`、`planning.ts`、`simultaneous.ts`、`events.ts`、`types.ts`）。
- **回放库启动只读索引、详情懒加载**：元数据落到 `runtime/records-index.json`，按 `mtime/size` 只重建变化条目；列表不再把整份回放原文常驻内存，详情仍按需读取并保持 ETag/304（`src/api/records.ts`）。
- **RL 模型列表按文件指纹缓存并支持 ETag/304**：只在模型文件 `mtime/size` 变化时重新解压/探测动作空间，大厅与评估控制台轮询未变化时返回 304（`src/api/bots.ts`）。
- **随机地图预览与创建共享缓存**：以“参数 + 人数 + 种子 + 生成器版本”为键复用生成结果，返回深拷贝，`demolish` 不会污染后续同种子对局（`src/config/randomMapCache.ts`、`src/config/randomMap.ts`、`src/api/maps.ts`、`src/api/games.ts`）。
- **统计流水线共享解析缓存、单次采集**：`stats-all` 改为编排进程，`generateStats` 把 matches 落到 `temp/stats-matches.json`，`generateFunStats` 直接复用；回放解析结果按 `(路径, mtime, size, 复盘签名)` 缓存，`--full` 可绕过（`script/statsAll.mjs`、`script/generateStats.mjs`、`script/generateFunStats.mjs`、`package.json`）。
- **新增内部指标端点**：`/metrics` 输出 Prometheus 文本，设置 `METRICS_TOKEN` 时要求 `x-metrics-token` 或 Bearer；记录 HTTP、动作、持久化、SSE 连接、随机地图等低基数指标（`src/utils/metrics.ts`、`src/server.ts`、`src/api/actions.ts`、`src/api/events.ts`、`src/api/maps.ts`）。

### 修复

- **损坏状态文件导致对局静默丢失**：此前 `loadFromDisk` 遇到 JSON 解析错误会直接 `games.clear()`；现在先归档现场并尝试 `.bak`，备份也不可用时才以空存储启动，且不覆盖坏文件证据（`src/state/store.ts`、`tests/state/persistence-recovery.test.ts`）。

### 测试与验证

- `npm run build` 通过；`npm test -- --testTimeout=30000` 99 文件 / 857 例全绿。新增 12 例：持久化恢复 3、引擎索引等价 2、随机地图缓存深拷贝 2、统计缓存复用/失效 2、回放索引 1、`/metrics` 与 `METRICS_TOKEN` 1、模型列表 ETag 1。
- `npm run bench` 新增本地基准：8 局 × 500 事件的全量 flush p95 约 20–80ms（首次含目录创建/备份轮转，样本波动大；后续 01 会改增量落盘），状态响应（含事件）约 82KB，随机地图 8 人同种子 p95 ≈ 6ms，最大回放 `JSON.parse` p95 ≈ 5ms；基线落 `temp/perf/latest.json`（`script/bench.mjs`）。


## 3.6.4

### 变更

- **大厅建房默认房主不参战，房间卡内可随时加入 / 退出战斗**：创建表单的「房主参战」默认关闭；房间卡的 Player 行显示 token 或「未参战」，动作区在「加入战斗 / 退出战斗」之间切换（`join` / `leave`），席位变化同步本地会话、成员列表与按钮；未参战房主开局后转观战页。房主席位在别处被移除时保留房主视图与轮询，提示「已退出战斗，房主身份保留」，不会误判为被移出大厅（`play.html` / `play-m.html` / `play.js` / `play-m.js` / `play.css` / `play-m.css`）。
- **房间内可自助改名、调整人数，建房表单转只读**：成员列表自己名字旁新增「改名」，弹窗预填当前名字，经 `PATCH /api/games/:id/player` 修改并返回最新 `lobby`，事件流记 `name_rename`；**房主不能替其他成员改名**。房主建房后「你的名称」「最大玩家数」变只读值，「房主参战」开关禁用并随实际席位同步，「重新创建」恢复可编辑；等待开局右上角人数可点，可在该图支持且不少于已加入人数的范围内修改（新增 `PATCH /api/games/:id/host/max-players`）（`play.html` / `play-m.html` / `play.js` / `play-m.js` / `src/api/games.ts`）。
- **加入表单与「等待加入的对局」改版**：加入表单「游戏 ID」改叫「房间号」，与「你的名称」并排一行（名称在左、房间号在右）。对局列表改为地图预览卡片（与地图库同一套渲染），文字区固定三行：中文地图名 + `mapId` 辅名、模式 / 人数 + 房主名、房间号 + 创建时间；只显示房主名、不列全部玩家（房主未参战也显示），每行按文字基线对齐、创建时间固定行尾；每页 4 局，地图筛选显示「中文名 · mapId」。`GET /api/games` 补充 `mapName` / `hostName`；建房记录 `createdAt`（旧存档按首个事件 / 玩家时间兜底），空房间也有创建时间，列表按创建时间倒序，房主参战 / 改名时同步（`play.html` / `play-m.html` / `play.js` / `play-m.js` / `play.css` / `play-m.css` / `src/api/games.ts` / `src/state/store.ts` / `src/types.ts`）。
- **首页品牌与顶栏导航统一**：首页左上角标题由 `TacticalGame` 改为「六角战棋」，副标题改为「多人回合制策略战棋」。七个桌面页顶栏统一为「品牌 / 导航 / 页面工具」三列网格——导航固定在页面正中，各页条目与顺序完全一致，玩家页与观战页补齐「地图编辑」入口；连接状态、规则 / 设置、地图编辑器的文件操作与校验状态收进右列并右对齐，按钮增减不再推动导航。顶栏内边距统一为 `12px 24px`，窄于 900px 回到「导航换行」布局（`index.html` / `play.html` / `spectator.html` / `map-editor.html` / `index.css` / `play.css` / `stats.css` / `style.css` / `map-editor.css`）。
- **玩家页与观战页布局统一**：观战页顶栏只留品牌、导航、规则与设置，选择对局 / 回放 / 刷新 / 强制裁决 / 删除 / 导入导出收进右栏「对局」卡片，固定在分数排行榜下方；卡片默认折叠只显示当前对局，展开为搜索框 + 「进行中 / 回放」页签 + 列表（合并原两个下拉），选中即载入并收起，回放页签下「删除」置灰。玩家页与观战页左右侧栏统一为 300px（玩家页原先左 200–240、右 330–380），中间棋盘吃掉剩余宽度并保持居中；玩家页默认布局改为左栏「回合 / 行动点 / 资源 + 对象状态」、事件流在棋盘下方、右栏从分数排行榜开始（排行榜 → 本回合计划 → 快捷操作 → 操作说明）（`spectator.html` / `app.js` / `style.css` / `layout-editor.js` / `play.css`）。

### 修复

- **点「返回大厅」未退出房间，再次加入同一房间出现两个自己**：现在先确认，再调用 `POST /api/games/:id/leave` 释放席位、关闭大厅轮询 / SSE、清理本地会话并回到加入表单；对局已开始时直接进入对局（`play.js` / `play-m.js`）。
- **玩家页左栏「对象状态」只按内容宽显示**：卡片进入分区后是 `width: auto` + `align-self: flex-start`，宽度退到内容宽（约 130px），单位属性被挤成小方块、右半栏空着；现在卡片撑满侧栏，属性为奇数个时最后一张铺满整行（`layout-editor.css` / `play.css`）。

### 测试与验证

- `npm run build`、`npm run build:frontend` 通过；`npm test -- --testTimeout=30000` 94 文件 / 845 例全绿（高负载机器上默认 5s 超时会误伤 API 用例，放宽到 30s）。新增 44 例，覆盖席位加入 / 退出、房间内改名与权限、人数上限、只读表单、返回大厅释放席位、列表 `mapName` / `hostName` / 排序与卡片结构、顶栏条目一致与三列居中、观战页对局卡片、页签与删除置灰、玩家页分区顺序、侧栏等宽与对象状态卡片宽度。
- Edge headless + CDP：大厅主流程 76 项、列表与加入表单 28 项全过（席位切换、改名、人数调整、返回大厅后席位释放、列表缩略图与房主名、每页 4 局、基线对齐、手机端无溢出），两端无未捕获脚本错误。


## 3.6.3

### 新增

- **统一确认框**：新增 `public/ui-dialog.js` + `public/ui-dialog.css`（`window.UIDialog.confirm / alert / prompt`，返回 Promise），全站 23 处原生 `confirm` / `alert` / `prompt` 换成项目暗色弹窗——顶部光带按风险分常规 / 琥珀 / 红三档，确认键直接写动作（「退出对局」「删除对局」「继续加入」…）；支持回车确认、Esc / 点遮罩取消、Tab 焦点循环、关闭后焦点归位、背景锁滚动，手机端按钮加高到 44px。桌面与手机玩家页、观战页、竞技场、地图编辑器均接入，改名改用带输入框的弹窗。
- **地图预览悬停详单**：大厅、地图库卡片与加入房间的地图预览里，悬停或轻点初始单位、据点、总部（歼灭系为出生点）弹出对象详单——单位看生命 / 攻击 / 防御 / 移动 / 射程 / 费用 / 治疗与锁定目标，据点看收入 / 部署折扣 / 维修 / 能否部署，总部看血量 / 防御，出生点看绑定的起始据点与初始单位数。数值直接取本图配置，随机图与自定义图各自准确；触屏轻点 2.6 秒后自动收起，弹层打开时自动收起（`public/preview-tooltip.js` / `preview-tooltip.css` / `play.js` / `play-m.js` / `config/loader.ts`）。
- **随机地图参数行内回显「现值 X」**：随机参数面板每行在参数名下直接显示这张图掷出的实际取值（整数取整、小数四位，与服务端同精度；无回合上限显示 `∞`，未注入的追赶补给与当前模式没有的炮火显示「未启用」），「换一张」后变化过的值高亮；某行从「随机」切到「固定」时自动把现值填进固定输入框。取值由生成器返回预览时一并回传（`generateRandomMapConfig` 新增可选回填参数，纯输出、不消耗随机数，同种子地图逐位不变），预览失败时收起全部回显（`src/config/randomMap.ts` / `src/api/maps.ts` / `public/random-map-ui.js`）。
- **随机地图种子锁**：种子行新增「锁定」按钮——锁定后种子回填并转为只读，面板与地图库两处「换一张」同时禁用，避免冲掉想复现的图；解锁后恢复原行为。`random-map-ui.js` 统一提供 `reroll()` 入口，两端「换一张」都改走它（`public/random-map-ui.js` / `play.js` / `play-m.js` / `play.css` / `play-m.css`）。
- **随机地图参数一键重置**：面板右上角新增「重置」——清空全部参数输入，取值方式、布尔开关与「对称公平」回到默认挡，游戏模式回到标准，现值回显收起；种子保留，点完立即按默认参数重跑预览（`public/random-map-ui.js` / `play.css` / `play-m.css`）。

### 变更

- **大厅选图改为「已选地图预览 + 地图库弹层」**：创建页首屏只留名称 / 最大人数 / 房主参战和一张地图预览卡——地图等比居中，左下角竖排图例（只列该图实际地形与初始兵种），右上角信息（名称、英文名、数值表），「更换地图」在右下角；点开才是地图库弹层（列表搜索与模式筛选、随机参数 7 组折叠 + 独立预览、底部「使用这张地图」），桌面为居中面板、手机为全屏抽屉。加入别人的房间同样显示该房间地图，随机图按玩家 token 拉一次对局状态补出预览（`play.html` / `play-m.html` / `play.css` / `play-m.css` / `play.js` / `play-m.js` / `random-map-ui.js`）。
- **创建 / 加入后原地展开房间卡**：不再整页切换——地图预览收小一档、「创建新游戏」与提示隐去，房间卡在预览下方以高度 + 淡入动画展开；「重新创建」反向收起、恢复预览与按钮。
- **错误提示改为中文**：引擎与接口 130 余处 `message` / `error` 由英文诊断改为中文短句（「至少需要 2 名玩家」「房间已满」「还没轮到你」「随机地图：…」等），错误码 `code` 保持英文；新增 `public/error-text.js`（`window.ErrorText.describe`），把界面 8 个前端模块共 16 处直接显示 `err.message` 的代码统一兜底为中文（`Failed to fetch` → 网络连接失败、`HTTP 404` → 找不到请求的数据等）。
- **随机地图改为「每个参数一条独立随机流」**：此前所有参数共用一条随机流、按固定顺序依次取值，把某个参数改成固定值或区间会让它**后面所有参数整体重排**——固定「步兵血量」会连带换掉据点数量与地形，看起来像锁不住。现在每个参数从「种子 + 参数名」派生自己的流，结构性随机（地形抽样、出生位、据点摆放、初始单位构成）另用一条流：改一个参数只动它自己，其余取值与地图布局逐位不变，`种子 + 参数` 也能单独复现；各参数的边缘分布与默认域不变。代价是 3.6.2 及更早的种子无法再复现当时的同一张图（一次性重排）（`src/config/randomMap.ts`）。

### 修复

- **创建房间后再加入别人房间会串房**：加入成功清空创建页签的旧凭证 / 房间卡 / 摘要，创建成功同样清空加入页签；轮询只刷新当前身份对应的摘要；切到另一局前确认「你正在离开哪个大厅」，取消则保持当前会话（`play.js` / `play-m.js`）。
- **随机参数只填一端时被当成固定值**：区间只填上限或只填下限、另一端留空时，此前按单值提交，等于把这个参数钉死。现在另一端自动按该参数的默认范围补齐（只填下限用默认上界、只填上限用默认下界），补齐的数字直接写进输入框，提交时仍是随机区间（`public/random-map-ui.js`）。

### 测试与验证

- `npm run build`、`npm run build:frontend` 通过；`npm test -- --testTimeout=30000` 85 文件 / 801 例全绿。新增 33 例：`lobby-redesign` 6（摘要 / 弹层 / 房间态结构、图例与简介契约、双端接线与会话互斥）、`ui-dialog` 5、`error-text` 3、`error-messages` 2（`src` 的 `message` / `error` 必须含中文、`code` 保持英文）、`preview-tooltip` 8（四类对象详单内容、视口夹取、双端接线与样式）、`loader` 2（预览携带本图兵种与据点 / 总部数值）、`randomMap` 2 与 `random-map` 1（回传取值逐项对上最终配置、逐参数独立流——改一项只有那一项变且地图布局逐位不变）、`random-map-ui` 4（行内回显与显示口径、种子锁与「换一张」拦截、切到固定回填现值、一键重置）；`randomMap` 的抛出文案断言同步改为中文。
- 浏览器实测（Edge headless + CDP）：大厅桌面与手机主流程 36 项、确认框 39 项、中文提示与接口文案 13 项、地图预览悬停详单 41 项（四类对象的名称与数值同本图配置一致、桌面与手机、弹层打开时收起）、随机数值回显与种子锁 36 项（桌面 / 手机各 18 项：行内取值与服务端回传逐项一致、切到固定回填现值、锁一项不牵动其他参数、只填一端按默认范围补齐、一键重置、锁定后「换一张」不变图、解锁恢复）全过——换图与随机预览、弹层 Esc、原地房间态、刷新恢复、串房路径、弹窗焦点与键盘语义等，8 个页面加载无脚本错误。

## 3.6.2

### 新增

- **随机地图支持全部四种游戏模式与炮火配置**：`random` 选项新增 `mode`（标准 / 歼灭 / 同时回合 / 大逃杀，留空默认标准）与四项炮火参数——炮击开始回合（1–10）、间隔（1–3 轮）、伤害（5–30）、安全区最小半径（0–3，须小于地图半径），均可固定值或随机区间，留空取服务端默认（3–8 / 1–2 / 10–25 / 0–1）。歼灭 / 大逃杀生成的地图自动注入 `annihilation.artillery` 并通过与静态地图相同的校验（标准 / 同时回合不携带该块）；出生位按空间就近唯一绑定 `cp_N` 据点，对称局按旋转轨道成组绑定，据点数不足出生位数时自动补放（对称局整轨道补放）。同一种子在相同选项下生成完全一致的地图；地图卡片标签改为「四种可选」。
- **随机地图参数维度扩充到 66 个数值 + 5 个开关**：
  - **地形与规模**：`waterDensity` / `wallDensity` 拆为水域与阻挡两个独立密度（各 0–0.4，某一类为 0 则该类整局不出现），旧 `terrainDensity` 保留为 60/40 兼容别名；据点数量上限 9→24、初始单位数上限 4→6（默认随机域仍是 2–6 / 0–4）。
  - **军队**：`startingUnitCount`（0–6，留空 0–4 随机）+ 四项兵种权重（0–10，留空 2/2/1/1，全 0 回退旧均匀池）+ 按兵种覆盖 32 项单位属性（五兵种各 6 项：血量 / 攻击 / 防御 / 移动力 / 射程 / 造价，辅助另有治疗量与治疗射程；标量即精确值、区间则区间内均匀抽取）。
  - **战斗与计分**：伤害 / 治疗波动（0–8 / 0–10，默认固定 3 / 6）、最低伤害（0–3，默认固定 1）、裁决军队价值与击杀权重（击杀分留空仍按军队价值 25%~50% 推导）、据点流量占比。
  - **经济与追赶**：三类据点收入、前哨部署折扣（0–20，默认 8）、维修站修复量（0–50，默认 10），以及可选的追赶补给（起始轮 / 分差比例 / 每轮补给量；三项都不给则不启用，部分给出时其余按 4 / 30 / 14 补齐）。
  - **部署规则**：`deployFromHq`（默认允许总部部署）、补给站 / 前哨 / 维修站能否作为部署起点（默认可部署），以及 `noTurnLimit`（`maxTurns` 置空，只靠淘汰或裁决收尾）。
  所有新参数留空或固定标量时都不消耗随机数流（只有显式区间才各抽一次），**现有种子生成的地图完全不变**；两方共用同一套单位数值。

### 变更

- **随机地图「对称公平」选项真正生效**：此前对称只按固定 180° 镜像、且出生位镜像仅在偶数人数下触发，3/5/7 人的对称开关形同虚设。现取 `360/n` 与六边形网格自映射角（60° 整数倍）的最小公倍角——2/4/8 人 180°、3 人 120°、6 人 60°——地形、据点、出生位与初始单位统一按旋转整轨道放置与复刻，出生位落点额外归一化，`findFreeCell` 的避让不再破坏对称；5/7 人无对称解时如实降级为非对称（地图描述标注），据点按轨道取整到不小于请求量的可达总数（`m=2` 时与旧行为一致）。
- **随机地图面板按类型分块折叠，参数行改为单行并显式标注默认固定**：71 项参数分 7 个可折叠分组——地图与据点（4）、对局与经济（17）、初始军队（5）、兵种属性（33，默认收起）、战斗与裁决（6）、总部（2，仅标准 / 同时回合）、炮火（4，仅歼灭 / 大逃杀）；面板顶部新增「游戏模式」下拉（默认标准）并实时给出该模式的一句话说明，组标题显示项数、点击展开 / 收起，面板头部提供「全部展开 / 收起」，兵种属性组内按兵种分小标题，整组随模式显隐（不留空标题）、与模式无关的参数既不显示也不写进提交的 `random` 字段，折叠只是视图状态、收起组的参数照常提交。参数行固定单行（名称 / 随机-固定开关 / 等宽输入框），可选上下限收进输入框灰字（随机挡 `≥下限` / `≤上限`，固定挡 `范围 min–max`），窄屏自动压缩列宽保证四位数完整可见；提交前按服务端边界钳位，越界输入不再「看着生效、实际被悄悄改掉」。最低伤害 / 伤害波动 / 治疗波动 / 四项兵种权重 / 前哨折扣 / 维修站修复量共 9 项首屏落在「固定」挡（留空＝服务端默认、不提交），其中三个战斗参数切到「随机」时亮出护栏提示（随机区间会抹平兵种攻击差）；五个布尔开关（允许总部部署、三类据点可部署、无回合上限）只在偏离默认值时提交。

### 修复

- **地形不再挤在地图外圈**：此前出生位保护 2 环、据点保护 1 环，数量多时保护带把中圈整片挤出地形采样域（6 人图半径 9 实测只剩 6–9 环共 22 格）。现收窄为「出生位保护 1 环（初始单位只落总部 6 邻格，仍保证不被地形占据）+ 据点与中心只保单格（相邻连通性由 `allReachable` 兜底）」，中圈完全无地形的比例从 2 人 48% / 3 人 67% / 4 人 62% / 6 人 95% 降到 7% / 17% / 13% / 53%（`terrainDensity: 0.12`）；6 人仍偏高是 60° 旋转的固有约束（障碍必按 6 格一组成环，独立采样点只有「目标数量 ÷ 6」个）。
- **修掉 `cubeRound` 返回 `-0` 的隐患**：像素角取整可能得到 `-0`，使 `hexKey` 出现 `"-0,3"` 与 `"0,3"` 两套键、格位查表失配，进而让 `findFreeCell` 误判合法格被占用；现统一归一为 `0`。
- **地图预览补全出生点与初始单位**：歼灭 / 大逃杀预览此前按模式把出生位列表整段清空（这两种模式不建总部），静态「炮火禁区 / 狭路相逢 / 雪花」与随机歼灭 / 大逃杀预览一个出生点都看不到；现在所有模式都画出生位——标准 / 同时回合是总部方块 `hq-slot-N`，歼灭 / 大逃杀是圆形出生点 `spawn spawn-slot-N` 并在悬浮标题标出绑定的起始据点。预览数据里一直带着的初始单位（`spawnSlots[].startingUnits`）也从未渲染，现在按兵种配色（步兵蓝 / 侦察兵绿 / 重装橙 / 远程紫）在实际落格画小圆点，并过滤 support 等非初始兵种（`play.js` / `play-m.js` / `play.css` / `play-m.css`）。

### 测试与验证

- `npm run build` 通过、`npm test` 768 例全部通过。新增覆盖：四模式生成与校验（炮火块、出生位—据点唯一绑定与补放）、旋转对称按人数泛化（2/4/8→180°、3→120°、6→60°，5/7 人如实降级）、地形分布与水域 / 阻挡独立生效、旧 `terrainDensity` 兼容、初始军队权重与全 0 回退、参数默认路径与种子逐位一致（省略 / 标量零消耗、区间可复现）、边界钳位与布尔校验、逐兵种属性覆盖、追赶补给 / 部署开关 / 无回合上限、面板 7 组折叠与整组模式显隐、参数行量程与上下限灰字逐项对齐、随机 / 固定开关与护栏提示、预览出生点与初始单位、两端样式表一致。

## 3.6.1

### 变更

- **前端构建管线真正接入生产：页面脚本经 Vite 压缩、hash 化与跨页面分块缓存，主包体积约降四成**：此前 `npm run build:frontend` 的产物（dist-public/）从未被部署使用——`src/server.ts` 与 Docker 运行时阶段都直接托管 public/ 源目录，且各页面 HTML 里的 `<script>` 缺 `type="module"`，Vite 不把它们视为构建入口，全部 JS（如 play-m.js 138.7KB）未经压缩原样上线，构建形同虚设。现在九个页面入口统一改为 ESM module 入口，共享模块（board-animation / playback / board-inspect / rules-sheet / random-map-ui / agent-prompt / layout-editor / version）不再以 `<script>` 标签加载，改由各页面入口文件顶部静态 `import` 引入——原 classic script 依赖文档顺序保证的加载时序改由 ESM 静态顺序承担，共享文件本身零改动（它们经 `window.*` 挂载，与 module 作用域兼容）；生产托管切换到 dist-public 构建产物，dev（tsx 直跑 src/）仍托管 public/ 源码，vite dev 三种模式 URL 一致。实测主包体积：play-m.js 138.7→83.6KB、play.js 125.7→75.1KB、spectator-m.js 103.0→57.9KB、app.js 95.0→53.7KB（约 -40%），gzip 传输 38.2→27.3KB 等；共享模块自动拆为跨页面复用的独立 chunk，多页跳转共享缓存。arena.html 约 80 行与 stats.html 5 行内联 `<style>` 抽出为 public/arena.css 与 stats.css 末尾追加（Vite 的 module 入口构建管线不支持页面内联样式），顺带修复 play-m.css 与 stats.css 各一处孤儿 `}`（此前每次构建持续报 css-syntax-error 警告，浏览器容错下无可见渲染缺陷）。
- **静态资源缓存策略分级：hash 产物永久缓存，数据文件保持协商缓存**：此前静态资源无任何 Cache-Control，浏览器每次访问都发协商请求。现在 `/assets/*`（Vite 内容 hash 文件名，改文件即改名）缓存一年并标记 immutable，`/icons/*` 按天缓存，HTML 与 `/data/*.json`（stats 脚本可重新生成）为 no-cache 走协商缓存保证新鲜（`src/server.ts` 的 fastifyStatic `setHeaders`，需 `cacheControl: false` 关闭插件默认头，否则它会在 setHeaders 之后再次写入覆盖自定义值）。`?v=x.y.z` 手动缓存参数机制整体退役（内容 hash 接管失效职责），`script/bump-version.mjs` 移除 HTML 缓存参数扫描与同步逻辑；Dockerfile 构建期执行 `build:frontend`、运行时阶段改拷 dist-public；新增 `script/copy-static.mjs` 在构建后补拷 public/icons 与 public/data（Vite 不会把 root 本身的文件拷进产物，三种运行模式 URL 保持一致）。
- **狭路相逢（narrow-road）地图整体收缩重做，对垒节奏更快**：战场半径 8→6，可落脚格 107→59；两端漏斗营区收窄，单格宽狭路由 11 格缩短为 7 格（`q = -3..3`），总部由 `q=±8` 前移至 `q=±6`，前哨部署点随之内移至 `q=±5`（据点更名「左据点/右据点」，id `cp_west`/`cp_east` → `cp_1`/`cp_2`），门神对峙更快分出胜负。歼灭炮火起始轮次相应从第 5 轮推迟到第 10 轮（安全半径自 5 起逐轮收缩 1，第 14 轮起收缩至下限 1），给更小的战场留出部署建军窗口；地图简介与 `skill/royale.md` 狭路相逢章节同步改写。


### 测试与验证

- `npm run build` 通过、`npm test` 727 例全部通过、`npm run check-version` 校验 3.6.1 全部引用一致。存量用例适配：9 例断言 `?v=` 缓存参数与共享脚本标签的用例改为断言 module 入口与入口文件内的 import（board-animation / playback / layout-editor / agent-prompt / random-map-ui / score-panel 版本徽章 / plan-tools 接线顺序 / map-editor / layout-editor 页面接线），5 个 VM 执行前端源码的测试（map-editor / entertainment / stats-runtime / replay-merit-mirror / stats-dashboard）在加载前剥离入口文件头部的 ESM import（VM Script 模式下非法）。本轮未改任何对局与接口逻辑；页面 script 执行模型从 classic 变为 module（自动严格模式）。
- `npm run build:frontend` 产物确认全部 JS 经 terser 压缩且文件名 hash 化（构建输出此前只有空 sourcemap、无任何 JS chunk）；生产模式冒烟（`node dist/server.js` 托管 dist-public）：HTML / module JS / CSS / icons / data 全部 200，四类 Cache-Control 头逐类实测生效（assets `public, max-age=31536000, immutable`、icons `max-age=86400`、HTML 与 data `no-cache`），gzip 传输实测 play-m 入口 27.3KB。

## 3.6.0

### 变更

- **裁决分公式重构：消除重复计分与套利，新增「击杀价值」分项，据点分改为流量制**：旧公式存在四类重复计分（对总部伤害同时计入 HQ 分项与攻击功绩、占点同时计入据点数与占领功绩、部署同时提升军力价值与记部署功绩、治疗按治疗量记功绩反而奖励挨打），且「有效行动」功绩分鼓励无意义刷动作；补给权重普遍低于军力价值权重（1 < 2）又使「囤补给→终局爆兵」成为净赚约 +45 分/次的套利。新公式为 `总分 = 对总部伤害×enemyHqDamage + 己方总部生命×ownHqHp + 据点分 + 军力价值×armyValue + 补给×supplies + 击杀价值×killValue`，其中**据点分 = controlPoint × (flowRatio × 场均持有 + (1−flowRatio) × 期末持有)**（`controlPointFlowRatio` 默认 0.7，可按图配置）：每个回合边界为未淘汰玩家累计当期持有点数（`controlHold` / `controlHoldRounds`），终局取时间均值与期末快照按 7:3 混合——全程稳定持有的得分与旧口径完全一致，但「前期不抢点、终局一把偷点」的收益被压到约三成，反之「长期经营、末期被翻」也不再血本无归。行动功绩（actionScore / 功绩 × 有效行动）整体移除：攻击、治疗、部署、爆破、占领不再直接得分，其价值全部经由 HQ 伤害、击杀、据点持有等结果项体现（`src/engine/engine.ts` / `combat.ts` / `simultaneous.ts` / `deployment.ts` / `demolition.ts` / `src/types.ts`）。
- **新增「击杀价值」分项：致命一击归属制，环境击杀无人得分**：击毁敌方单位时，打出致命一击的玩家获得该单位造价等值的 `killValue`（多人对局中解决「压血是公共品、无人愿补刀」的搭便车问题）；同时回合模式按 turnOrder 顺序施加伤害，归属确定且同回合互杀依然成立。同时结算下单位要到死亡阶段才标记阵亡，因此同一轮内后续打在尸体上的过量击杀（`targetHp` 仍为 0）不重复入账，击杀恒归第一个把血量清零的玩家——雪花 / 窄路这类多方集火的图必然遇到。炮火 / 环境击杀（`unit_death` 事件 `cause: 'artillery'`）不归属任何玩家。服务器重启与旧存档重放时从既有事件流重建 `killValue` 与 `controlHold`（攻击事件 `targetKind==='unit' && targetHp===0` 的首次命中定位致命一击；`round_end` 且 `gameOver !== true` 重建轮界持有累计），无需新增事件类型（`src/engine/engine.ts` `creditKill` / `accumulateControlHold`、`src/state/store.ts` `restoreActionStats`）。
- **全部 11 张内置地图裁决权重再平衡：补给权重一律归零，新增击杀权重**：`supplies: 0` 从构造上根除囤补给 / 部署套利（补给仍是对局内经济资源，只是不再直接计分）；`killValue` 权重按图设定为军力价值权重的 0.25–0.5 倍（标准 / 突破口 / 双线 0.5、多人环 0.3、对峙 0.15、漩涡 0.15、危险距离 0.25、炮火区 0.5、雪花 1.5、窄路 1）；`effectiveActions` 权重键自全部地图移除。随机地图权重采样同步：`supplies` 恒 0，`killValue` 取 `armyValue × (0.25~0.5)`。歼灭 / 大逃杀类地图（雪花、窄路、炮火区）记分由此收敛为「军力 + 击杀」两项，与「无总部、无占领」的玩法自洽（`maps/*.json` / `src/config/randomMap.ts` / `src/config/loader.ts` 新增 `killValue ≥ 0` 与 `controlPointFlowRatio ∈ [0,1]` 校验）。
- **四端前端与内置算法同步新口径**：计分板 / 分数明细改为「据点持有（均值）」「期末据点」「击杀价值」三项；**历史回放按文件自带的 `schemaVersion` 回到当年口径显示**（两个观战端 `app.js` / `spectator-m.js`）——裁决分公式在 3.2.4 加入行动功绩、3.6.0 换成击杀价值与据点流量，若一律按新公式复算，旧回放的实时面板会与文件内存档的结算分冲突（功绩项凭空消失、据点被按流量打折），旧局翻起来像被改了比分。现在 `[3.2.4, 3.6.0)` 的存档继续镜像行动功绩（攻击桶宽照当时服务器：同时回合 / 大逃杀自 3.3.4 起每 10HP 一档，其余每 20HP 一档）并按「据点全额 + `actionScore`」复算，更早的存档连功绩项都不列，3.6.0 及以后与**实时对局**一律走新口径（玩家页只服务实时对局，不带旧口径镜像）；最早期没有版本戳的导出按存档结算分的分项形态兜底判定，重导出旧回放时沿用其原版本戳、不再改戳成当前版本。事件镜像在攻击事件把存活单位打到 `targetHp === 0` 时累计击杀价值（同一轮内的过量击杀不重复记账，与服务器同口径）、`round_end`（非终局）累计据点持有，两处均只在当前口径下生效。地图编辑器权重键由「有效行动」改为「击杀价值」（默认 0.5，补给默认 0）；规则速查弹层同步。内置算法 `verdict.mjs` 的局势评估加入击杀项与据点流量混合，lethal 打击按目标造价 × 击杀权重加分；竞技场与自动对局脚本的统计列由 `merit` 改为 `kills`（`public/app.js` / `play.js` / `play-m.js` / `spectator-m.js` / `map-editor.js` / `rules-sheet.js` / `algorithms/builtin/verdict.mjs` / `script/algorithm-arena.mjs` / `script/auto-standard-game.mjs`）。
- **skill 文档与复盘模板同步**：`skill/SKILL.md` 权威公式段落重写为新公式与分项语义，明确「3.6.0 起无行动功绩分」、旧权重键被忽略，临上限回合建议更新为「补给不计分、稳拿击杀、守住据点」；四份模式文档与四份复盘模板的账本公式、权重表同步更新（炮火击杀注明无归属）。

### 移除

- **行动功绩计分（actionScore / actionMerit）**：部署 / 爆破 +1、占领 +2、攻击治疗每 20HP +1 的功绩体系及其「功绩 × 有效行动」分项整体移除；`stats.actionMerit`、`effectiveActions` / `actionPoints` 权重键保留为 deprecated 字段以兼容旧存档与旧回放，但不再参与任何计分。

### 测试与验证

- `npm run build` 通过、`npm test` 729 例全部通过，`npm run check-version` 校验 3.6.0 全部引用一致。存量用例适配新口径 15 例（改用 HQ 伤害拉开分差替代补给分差、占点断言改为持有累计、功绩断言改为 0）；新增 11 例：同时回合多人命中同一单位时致命一击归属击杀价值、同一单位被过量击杀时击杀只归先清零者（引擎结算与存档重建各一例，防止重启后凶手漂移）、炮火击杀无归属且无人记击杀数、跨两轮据点持有均值与期末快照的流量混合计分、淘汰冻结分包含击杀价值与持有均值且之后不再变化、旧回放口径边界三例（`tests/public/replay-scoring-era.test.ts`：边界常量直接从 `app.js` / `spectator-m.js` 源码读取，再用 `records/` 真实归档校验版本戳边界、3.2.4 引入点紧贴实测最早存档、无版本戳导出的兜底判定；改错边界即失配，功绩分算术不在这里验）。另加 `tests/public/replay-merit-mirror.test.ts` 4 例，把「旧回放中途复算」的校验从测试内重写升级为**执行真函数**：在 VM 中跑 `app.js` / `spectator-m.js` 真实的 `recordActionMerit`（经 `applyEvent` 驱动）遍历 V2/V3 全量归档，逐席位断言复算的行动分等于存档 `actionScore`（功绩口径 321 席位，含锚点 tg_0162），并钉死「10HP 细桶只作用于攻击、治疗恒 20HP」——修复前该镜像把细桶误套给治疗，13 个同时回合 / 大逃杀旧回放的中途功绩被高估，而旧用例因在测试内自行重写了一套功绩逻辑未能察觉。

## 3.5.14

### 新增

- **观战页新增「回放库」：直接浏览并回放归档对局，不再需要手动导入 JSON 文件**：此前观看历史对局只能在观战页点「导入」再从磁盘挑一个文件，归档散落在 `records/` 下无从查找。现在观战页头部新增「回放库」选择器，与实时「选择对局」并列但以独立橙色指示点区分归档 / 实时；点开即列出全部归档回放（V2 与 V3），每条顶部为彩色标签行——`#序号`（橙）/ 日期（蓝）/ 地图（绿）三枚胶囊标签与右侧模式徽标（大逃杀 / 歼灭 / 同时 / 标准，不再显示 V2/V3 存档版本），玩家行按「玩家名左栏自适应省略、胜者金色右对齐」双栏排布，长短玩家名下胜者列始终对齐；列表按对局顺序号倒序（跨 V2/V3 连续，即完整时间线），顶部支持按编号 / 地图 / 玩家即时筛选，选中后选择器胶囊显示「#序号 · 日期」，选中一条即一步载入并在棋盘上回放——复用与手动导入完全相同的渲染管线（`normalizeImportedReplay` → `loadImportedReplay`），单条 V2 旧版回放同样可读。另支持 `?record=V3/tg_XXXX_YYYYMMDD.json` 深链直达（`public/spectator.html` / `public/app.js` / `public/style.css`；桌面端，移动端暂不提供）。
- **新增只读回放库接口 `/api/records` 与 `/api/records/*`**：服务器启动时扫描仓库根 `records/V2`、`records/V3` 下的回放 JSON 读入内存，`GET /api/records` 返回归档元数据列表（按文件名里的对局顺序号倒序、无序号兑底按日期，含解析好的胜者显示名 `winnerName`——V3 取 `finalResult`，V2 老回放无此字段则从末尾 `game_over` 事件回取，正文不进列表响应），`GET /api/records/:id` 按启动时扫到的文件名白名单返回回放原文（天然拒绝路径穿越），带 ETag（sha256）与 304 缓存语义，实现方式与既有的 `/api/skill*` 一致；目录缺失时整组接口返回 503 而不影响服务启动，单条损坏的回放只跳过并告警。配套调整打包：`.dockerignore` 放行 `records/`、`Dockerfile` 运行时阶段 `COPY records`、`deploy/deploy.py` 的上传清单同步放行 `records/`（该目录此前被部署脚本整体排除，只改前两处会让远端构建因缺 `records/` 目录直接失败），使线上「回放库」可用而非空列表（`src/api/records.ts` / `src/server.ts` / `.dockerignore` / `Dockerfile`）。

### 变更

- **实时对局条目改用与回放库同款的标签行布局**：此前「选择对局」弹层里每局只有短码、阶段徽标与一行「回合 N · 地图」的纯文本，局内玩家名单与最终胜者都看不到，与刚上线的回放库条目风格也不一致。现在条目顶部为彩色胶囊标签行——模式（绿）/ 地图（绿）/ 回合 N（蓝）与右侧阶段徽标（等待中 / 进行中 / 已结束），下行按「玩家名左栏自适应省略、胜者金色右对齐」双栏排布，已结束的对局直接标出胜者；未开局（等待中）的条目不显示回合标签，人数胶囊以「已加入 / 上限」展示（如 `2/4人`）。高度基本持平而信息量更大，玩家名长短不一时胜者列也始终对齐。桌面观战页与移动观战端菜单 / 抽屉三处同步（`public/app.js` / `public/spectator-m.js` / `public/spectator-m.html` / `public/style.css` / `public/spectator-m.css`）。样式上把回放库选择器一族子元素规则（标签行 / 胶囊 / 玩家行）合并到两个选择器共用的 `.game-picker-option` 上，回放条目因同时带 `game-picker-option record-picker-option` 两个类而不受影响。
- **对局选择器新增即时筛选，筛选框 Esc 行为与回放库对齐**：实时对局多了以后只能靠肉眼在长列表里翻。现在桌面观战页「选择对局」弹层顶部新增筛选框（筛选框钉顶、列表独立滚动，`#game-option-list`），移动观战端抽屉的对局列表上方同样新增一个，输入即过滤：短码 / 完整 id / 地图 / 玩家名 / 模式与阶段都能命中，模式与阶段的**英文值与中文标签**等价可搜（如 `royale` 与 `大逃杀`、`game_over` 与 `已结束`），空态文案区分「暂无在线对局」与「无匹配对局」。两处筛选框的 Esc 统一为先清空筛选、再按一次才关闭弹层或抽屉，与回放库筛选框同口径（此前对局侧是直接关闭）。样式上 `.record-filter` 的共用规则从只覆盖回放库扩到对局侧（`public/spectator.html` / `public/app.js` / `public/style.css` / `public/spectator-m.js` / `public/spectator-m.css`）。

### 测试与验证

- `npm run build` 通过、`npm test` 713 例（78 个文件）全部通过，`npm run check-version` 校验 3.5.14 全部引用一致——本版本前端渲染与交互层改动未触及引擎与接口行为。新增 `tests/api/records.test.ts` 4 例：列表返回归档元数据（`version` / `mode` / `gameId` / `sha256` / `bytes` 与盘上原文一致、不含正文、按日期倒序）、`GET /api/records/:id` 返回原文且带 ETag、`If-None-Match` 命中返回 304、未知 id 与路径穿越（`..%2F..%2Fpackage.json` 等）一律 404。

## 3.5.13

### 新增

- **同时回合 / 大逃杀模式玩家页新增「计划预览」：已排队指令直接画在棋盘上**：此前计划阶段下达指令后只能在「本回合计划」清单里看到一行文字，无法直观核对每条指令落在哪。现在棋盘上实时叠加我方全部已排队指令的预览图层（`plan.myQueue` 驱动，入队 / 撤销 / 确认后即时重绘）：移动与部署在目的格画半透明幽灵单位（含兵种图标）并从出发点 / 部署源拉虚线箭头；攻击与治疗按前端镜像的形状瞄准推导把**整个覆盖形状**（单格 / 直线 / 扇形）逐格虚线高亮；爆破高亮目标障碍格。五种动作沿用局内配色（移动绿 / 攻击红 / 治疗青 / 部署黄 / 爆破橙）。每条指令在下达单位（或总部 / 据点部署源）与目标点各画一个编号角标，与清单条目的彩色编号徽标一一对应；清单联动棋盘——桌面端悬停、移动端点按清单条目时对应预览加亮、其余压暗；悬停格信息（cellInfo）追加「计划#N 类型」提示。结算回放期间预览自动隐藏（避免与真实结算动画重影），回合结算 / 新回合开启时随队列清空自动消失；撤销被悬停的条目后自动清理残留高亮态。桌面（`play.js` / `play.css`）与移动（`play-m.js` / `play-m.css`）两端同步，观战页与逐人轮流模式不变。
- **本局规则速查：四端头部新增「?」按钮，弹层按当前对局内嵌配置实时生成本局规则与数值**（新增共享模块 `public/rules-sheet.js`）：此前规则与数值只散落在 README 与对局外的文档里，局内无从核对，而地图可自定义平衡参数，文档里的数字未必是本局生效的。现在玩家页（`play.html` / `play-m.html`）与观战页（`spectator.html` / `spectator-m.html`）头部各新增一个「?」按钮（桌面为文字按钮，移动端复用新增的 `icon-info` Lucide 图标与 `.ui-icon` 机制），弹出「本局规则速查」弹层，内容全部由对局内嵌配置（`game_start` 事件的 `config`）现场生成，因此进行中对局与历史回放各自显示**当时生效**的数值、永不过时：模式徽标与四套模式规则说明（逐人轮流 / 同时回合 / 歼灭炮火 / 大逃杀）；兵种数值表（生命 / 攻击 / 防御 / 移动 / 攻击覆盖 / 治疗 / 费用 / 特性，同时回合与大逃杀模式下攻击覆盖按 `attackShape` 显示为「单格（射程 N）」「直线 N 格」「扇形 3 格」）；平衡参数胶囊（行动点每回合、回合上限（`null` 显示 ∞）、起始补给、基础收入、伤害浮动、最低伤害、治疗浮动、总部血量与防御，以及 `deployFromHq: false` 时的总部不可部署提示）；据点类型表（收入 / 部署折扣 / 维修 / 部署入口，`canDeploy: false` 显示「不可部署」）；炮火计划（第 N 轮起每 N 轮收缩一圈、危险区每轮伤害、最终安全半径，并注明区内禁止部署 / 治疗 / 据点维修）；以及**非零**裁决权重（权重为 0 的分项不列出，歼灭与大逃杀图因此自然收敛为实际生效的两项）。无对局时显示占位文案，配置文本一律经 HTML 转义；再点按钮、点遮罩、✕ 或 Esc 均可关闭。弹层样式以 `rs-*` 前缀写入四端样式表共享；两个新模块（`board-inspect.js` / `rules-sheet.js`）在四个页面均按 `?v=<版本>` 缓存在各自客户端脚本之前引入。
- **悬停看射程：悬停（移动端按住 / 点按）任意单位即淡显其攻击 / 治疗覆盖格**（新增共享模块 `public/board-inspect.js`）：此前只能凭记忆判断某个单位能打到哪几格。现在玩家页与观战页四端悬停任意存活单位，即按与服务端同时回合计划期**同一口径**推导并虚显其覆盖范围——单格为射程内全部可瞄准格、直线为六个正方向的射线格（含整条连线）、扇形为相邻三格，旧地图无形状配置时回退为射程内全部格；支援兵按 `healShape` / `healRange`（缺省回落 `attackRange`）显示治疗覆盖，无射程实体（总部）不提示。原点画黄圈、覆盖格淡染虚线描边（治疗青色 / 攻击红色）。玩家端在瞄准模式（`attack_mode` / `heal_mode`）或已有射程高亮时、以及结算回放期间自动隐藏，不与既有高亮叠涌；观战端无交互模式，悬停即可查看。移动端没有悬停，改为手指按下即视作「悬停该格」（滑动超过阈值仍转平移、松手才执行），等于免费得到「按住预览、松手确认」。
- **攻击 / 治疗瞄准预演：高亮整个覆盖形状，并在目标处显示预计伤害 / 治疗区间**：此前选目标只能看到高亮格，打多少伤害、能不能一击带走全靠心算。现在瞄准时（同时回合按 `shapeAimFor` 推导整个覆盖形状逐格高亮，逐人轮流模式即悬停那一格）在覆盖内的敌方目标头顶显示预计伤害区间——镜像引擎口径 `max(最低伤害, 攻击 − 防御 ± 浮动)`，按目标当前生命截断（如 `-12~18`），区间上限足以致命时标红并直接写 `-N 致死`；覆盖内的己方伤员显示预计治疗量 `+lo~hi`（`基础~基础+治疗浮动`，并按缺失生命截断，满血目标不提示）。悬停格信息（cellInfo）同步追加 ` | 预计 …` 摘要。全部为客户端推导，不发任何服务器请求。
- **同时回合计划面板支持重排与一键清空**：每条已排队指令新增上移 / 下移按钮（首条 / 末条自动禁用，带中文 `aria-label` 与标题），面板底部新增「全部撤销（N 条）」。重排实现为对 `plan/clear` 清空后按新顺序依次重放入队——五类计划动作（`move` / `attack` / `heal` / `deploy` / `demolish`）各自还原为原接口请求体，全程带防重入锁，中途任一步失败即弹出「重排中途失败，请核对当前计划」并停在当前进度，成功则刷新裁决与棋盘。顺序不影响服务器结算，只影响清单编号与棋盘角标的核对顺序；已确认（提交计划）后不再显示重排 / 撤销控件，与既有撤销行为一致。桌面（`play.js`）与移动（`play-m.js`）两端同步。

### 修复

- **补齐炮火伤害与据点维修的飘字反馈，并修复被消灭实体的飘字 / 爆裂丢失**（`public/board-animation.js`）：炮火结算此前只有危险区没有伤害数字，据点维修只有光环没有回血数字；单位被消灭时已从插值视图中移除，取不到实体位置，爆裂与飘字会一并丢失。现在 `artillery_damage` 事件新增命中闪白与 `-N` 飘字、`control_point_repair` 在原有光环外新增 `+N` 飘字（`amount > 0` 才显示），并新增位置回退链：先取插值中的实体视图，取不到时退回事件 payload 自带的 `q` / `r` 坐标，被消灭单位与不在当前视角的实体（如收缩圈外的部队）的飘字不再丢失。
- **操作提示里的行动点上限不再写死为 5，改为按本局配置实时渲染**（`play.html` / `play-m.html` / `play.js` / `play-m.js` / `play.css` / `play-m.css`）：两端侧栏「操作」区的行动点说明此前硬编码「每回合最多 5 点」，而行动点上限由地图平衡参数（`balance.actionsPerTurn`）决定——内置地图即取 1/4/5/7/8 五种值，随机地图还可浮动，本版本新增的规则速查弹层又按对局内嵌配置渲染实时数值，于是除 5 点图外两侧永远自相矛盾。现在该数字抽为占位元素（`data-hint-ap`），由新增的 `renderActionHint()` 在每次 `renderSidebar()`（状态刷新的统一渲染入口）时写入当前 `actionsPerTurn()`，与实际可花行动点、规则速查同口径；未开局配置未就绪时显示「—」。移动端「操作提示」抽屉复用同一份 DOM 抄写，随之同步。


### 测试与验证

- `npm run build` 通过、`npm test` 708 个用例（77 个文件）全部通过，`npm run check-version` 校验 3.5.13 全部引用一致——本版本全部为前端渲染与交互层改动，未触及引擎与接口行为；另在真实「对峙之地」对局上冒烟验证了计划队列数据链路（入队移动 / 攻击 / 撤销后 `GET /api/games/:id` 的 `plan.myQueue` 形状与前端预览推导一致，且仅对持票玩家本人可见）。
- 本版本新增 29 个用例：`tests/public/rules-sheet.test.ts` 5 例（以最小 document 桩加载真实模块，断言按内嵌配置渲染模式说明 / 兵种表 / 据点类型、炮火计划渲染且 royale 模式省略总部行、配置文本 HTML 转义、无对局配置时的占位文案、弹层可开合）；`tests/public/board-inspect.test.ts` 5 例（旧图无形状配置回退射程内全部格、支援兵按 `healShape` 走治疗口径、直线形状沿六个正方向推导整条射线格、总部等无射程实体返回 null、`healRange` 缺省回落 `attackRange`）；`tests/public/attack-preview.test.ts` 6 例（伤害区间镜像引擎公式、致死标红并按当前生命截断、友军伤员治疗预览、同时模式展开整个覆盖形状且跳过友方格、未瞄准或悬停在高亮格之外返回 null、悬停射程提示只在空闲浏览态生效而不与瞄准 / 回放叠加）；`tests/public/plan-tools.test.ts` 6 例（五类计划动作还原为重新入队请求、两端计划面板接线全部撤销与上移 / 下移控件、重排按新顺序先清空后重放、四个页面共享模块先于各自客户端引入、四端规则弹层都挂载实时对局配置、全部脚本缓存参数与发布版本号一致）；`tests/public/action-hint.test.ts` 5 例（两端页面不再出现写死的「每回合最多 5 点」且保留 `data-hint-ap` 占位、两端客户端接线 `renderActionHint` 并在 `renderSidebar` 首行调用、两份样式表都有 `.hint-ap`、以受控 `actionsPerTurn()` 切出真实函数执行断言占位被写入当前值、配置未就绪时回落「—」）；`tests/public/board-animation.test.ts` 补 2 例（炮火伤害飘字、据点维修回血飘字）。

## 3.5.12

### 新增

- **算法 AI 按对局模式注册，不同模式不能混用**：算法注册表（`algorithms/registry.mjs`）为每个算法新增支持模式声明（`ALGORITHM_META.modes`，缺省视为仅标准模式，存量六个算法均已显式标注为标准模式），作为唯一口径贯穿全链路——大厅「添加算法 AI」接口按算法声明校验对局模式，不匹配返回 400 且文案列出算法支持的模式与当前模式；命令行运行器（`algorithms/runner.mjs`）启动时按注册表校验（替代原先一律仅标准的硬编码）；竞技场评估的进程内 decide 通道拒绝模式不匹配的算法，跑批发现与评估控制台参评清单只保留标准模式算法（评估地图池全是标准图）。
- **新增「同时随机算法」（random-sim）：首个同时回合模式的内置算法 AI**：从当前轮所有合法计划动作中随机选择入队，行动点用尽或无动作可排即提交计划——攻击/治疗按地图配置的覆盖形状瞄准格子（单格/直线/扇形）、一单位一轮一动作、队列长度即行动点、部署预算自动扣减已排队的花费、己方队列已认领的目的格不再重复声明。适用于对峙之地、熔池王座等同时回合地图，是该模式的性能下界基准与对照工具。大厅「添加 AI → 算法脚本」在同时回合对局中可直接选用，也可经 `algorithms/runner.mjs --algorithm random-sim` 手动运行。
- **「添加 AI」对话框的算法下拉改为按对局模式动态过滤**：原为写死在前端页面里的静态算法清单（与注册表重复维护），现在打开对话框时从服务器拉取算法清单，只列出当前对局模式可用的算法；当前模式无可用算法时显示提示文案。
- **资源卡片新增「下回合 +N」补给收入预告**：观战页（桌面与移动）的资源卡片与对局页（桌面与移动）的资源胶囊右上角，以绿色徽标显示该玩家下一回合开始时将获得的补给数（徽标为「+N」，悬停提示补全「下回合补给收入」语义），与引擎发放口径一致——基础收入 + 名下据点收入之和（据点类型收入不同则逐点计，旧配置回退统一据点收入），占领/丢失据点、玩家被淘汰后随界面刷新即时更新；已淘汰玩家不显示。回合末按分数快照发放的追赶补给依赖未来战局，无法预判，不计入预告。卡片/胶囊同步改为两行紧凑排版（首行玩家名 + 收入徽标、次行补给量）：玩家名超宽自动省略号截断、补给量按位数自动缩小字号（7 位起），任意长度名字与数字均不破版。

### 修复

- **同时回合模式下算法 AI 的动作被服务器拒绝不再作废整轮计划**：运行器适配器（`algorithms/lib/interfaces.mjs`，命令行 `algorithms/runner.mjs` 与大厅「算法脚本 AI」共用）此前在动作失败（非 429）时立即跳出决策循环并结束回合——逐人轮流模式只损失剩余行动点，同时回合模式则等于把当前计划提前提交锁定，剩余行动点与后续要排入的动作一次作废，算法枚举偏差（如合法性镜像漏了一种非法形态）即白丢一整轮。现在同时回合（simultaneous / royale）模式下动作被拒改为：记住被拒动作、刷新状态后继续让算法重新决策，直到行动点用尽或算法交出 null 才提交；算法重复给出同一被拒动作时不再重复请求服务器，重问与被拒合计 20 次即带已排计划提交兜底，不会无限重试。逐人轮流模式行为不变。

### 测试与验证

- 新增 25 个用例：`tests/algorithms/random-sim.test.ts`（形状瞄准合法性、治疗瞄格、行动点门控、已提交/无座位短路、一单位一动作、目的格认领、部署预算扣减、炮火危险区过滤（部署出生点/落点、治疗施放者/arc 覆盖扇形，均先用引擎入队校验交叉证实拒绝场景真实存在），及真实对峙之地对局上「枚举动作全被引擎入队校验接受、双座提交后正常结算进下一轮」的整轮回归）、`tests/algorithms/registry.test.ts`（注册算法模式声明完整性与查询口径）；`tests/api/bots.test.ts` 补模式隔离三用例（同时算法进标准图 400、标准算法进非标准图 400、同时算法进对峙之地 200）与算法清单 modes 断言；`tests/api/arena-eval.test.ts` 断言参评清单不含同时模式算法；`tests/rl/local-worker.test.ts` 补评估通道模式混用拒绝用例；`tests/algorithms/game-utils.test.ts` 补 `canDeploy: false` 据点排除用例（部署源工具函数与引擎判定对齐，同时修正熔池王座仅前线基地可部署的枚举口径）。
- 新增 `tests/algorithms/interfaces.test.ts` 5 个用例：同时模式动作被拒后继续决策入队且最终只提交一次、同一被拒动作按上限重问且不重复请求服务器、多个动作连续被拒有上限兜底、轮流模式失败即断行为不变、429（rate_limit）原样抛出不提交。
- 新增 `tests/public/algorithm-picker.test.ts` 4 个用例：切出 play.js / play-m.js 真实的 `ensureAlgorithmTypes` 函数源码在 VM 中受控执行，断言大厅阶段（`gameConfig` 尚未赋值）按大厅快照模式过滤——同时回合大厅只列 random-sim、royale / annihilation 大厅显示「当前模式无可用算法」占位、无大厅快照时回退标准清单、开局后以对局模式优先，并断言 `renderLobbySummary` 将 `lobby.mode` 与地图、人数一并快照。
- 新增 `tests/public/resource-card.test.ts` 3 个用例：切出 app.js / spectator-m.js / play.js / play-m.js 真实的 `nextTurnIncomeFor` 函数源码在 VM 中受控执行，断言下回合收入预测与引擎 `collectIncome` 同口径（基础收入 + 名下据点逐点收入、类型无 income 字段与旧配置缺 `controlPointTypes` / `controlPointIncome` 的逐级回退、敌方与中立据点不计入、非活跃玩家返回空），并断言四个客户端的渲染接线与四份样式表的头行徽标排版（首行左右分布、徽标固定宽不挤压、长名字省略号、大数字按位数缩字号）。

## 3.5.11

### 新增

- **据点类型支持按类型开关部署入口（`balance.controlPointTypes.<类型>.canDeploy`）**：此前类型化据点地图上，任意己方据点（补给站 / 前线基地 / 维修站）都可作为部署起点。现在地图可按类型关闭部署：类型配置设 `"canDeploy": false` 后，该类型的己方据点不再是合法部署起点，部署（含同时回合与大逃杀模式的计划期入队）按 `invalid_deploy` 拒绝；字段缺省或为 `true` 时行为不变，全部存量地图无需改动。收入、维修与部署折扣不受该开关影响。地图编辑器「据点类型」面板为每类新增「可部署」勾选框（默认勾选，仅在取消勾选时写盘，与 `deployFromHq` 的序列化口径一致），导入归一化、导出序列化与本地校验同步——非布尔值报错并翻译为中文提示；玩家页（桌面 / 移动）点击被禁类型的己方据点不再进入部署模式（据点仍可点击查看信息），玩家页与观战页四套前端（`play.js` / `play-m.js` / `app.js` / `spectator-m.js`）的据点卡片「部署」栏在该类型被禁时显示「不可部署」。README 与 skill（`SKILL.md` 及四个模式文件）的部署起点规则同步补充。历史对局不受影响：地图配置随局内嵌，按开局时配置判定。

### 变更

- **全部地图据点类型化，取消「普通据点」概念**：`maps/default.json`（六角前线）是最后一张无类型据点地图——5 个据点（西侧/东侧补给站、北部/南部中继站、中央阵地）全部设为 `supply` 补给站，并新增 `balance.controlPointTypes`：`supply` 收入 `12` 与原统一收入 `controlPointIncome: 12` 完全一致、无部署折扣无维修（经济与玩法数值不变），另按加载器要求补齐 `forward_base` / `repair` 两类配置（该图无此两类据点，数值不生效）。至此全部 11 张内置地图的据点都带类型，「无类型据点」从系统中移除：地图加载器强制每个据点必须写 `kind`（缺失报 `controlPoints[i].kind is required`）、`balance.controlPointTypes` 对每张地图必填，「有任一类型化据点才要求」的旧规则与混用校验随之删除；`balance.controlPointIncome` 退出地图 schema——从全部地图文件、编辑器「平衡参数」面板（原「普通据点收入」输入框）与随机地图参数（「据点收入」滑杆）中移除。兼容性：引擎与前端的旧配置回退全部保留，存量对局（内嵌旧配置的 runtime 存档）与历史回放照常恢复、回放与显示，进行中对局不受影响。地图编辑器同步：据点属性「类型」下拉与放置工具下拉移除「普通据点」选项（新增据点缺省补给站），序列化恒写每点 `kind` 与 `controlPointTypes`（`canDeploy` 仍仅在取消勾选时落盘），导入旧版无类型导出图自动迁移——全部补为 `supply` 且 supply 收入继承原 `controlPointIncome` 以保持经济，随后丢弃该字段；随机地图生成器本就产出全类型据点，仅移除死参数。RL 环境的 `controlPointIncome` 观测特征冻结不动（新图该特征读 0，特征向量维度不变）。配套同步：`tests/config/loader.test.ts`（validMap 夹具补类型、default 图断言改为全 supply 且 supply 收入 12、混合校验两条用例改写为「缺 kind / 缺 controlPointTypes 必报错」）、`tests/public/map-editor.test.ts`（default 图导出断言反转为全类型、新增旧图自动迁移用例、校验消息断言更新）、`tests/config/randomMap.test.ts` 与 `tests/public/random-map-ui.test.ts`（移除该参数的断言）、`tests/api/v2-api.test.ts`（game_start 断言改为 `controlPointTypes.supply.income`）、`tests/engine/simultaneous.test.ts`（balance 断言去掉 `controlPointIncome`）、`tests/rl/local-worker.test.ts`（随机数流随参数移除偏移，种子 `worker-a` 更换为仍产出开局单位的 `worker-a-2`）；README 与 skill（`SKILL.md` / `standard.md` / `annihilation.md`）去掉「typed / if typed」限定语，kind 规则改为必填表述。
- **标准地图「熔炉重铸」重做为「占点为王」的同时回合中腹据点混战图，并更名为「熔池王座」（模式 standard → simultaneous，mapId 同步 `forge` → `molten-throne`）**：旧设计（半径 6 对称、6 据点分居四隅、中央十字墙阻断直通需爆破开路、10 回合上限）经 7320 局对局数据与 1.6 万局 A/B 复测诊断——逐回合明细中 45.7% 的对局被回合上限截断（打满率 57.6% 为全部静态图最高）、中央墙仅多绕 2 步以致爆破沦为 0.6 次/局的死机制、真正中立可争的据点仅 2 个、出兵坍缩为步兵海（算法池步兵占 58%、RL 模型 88%）——据此整体重做，胜负核心改为中腹据点争夺。地形：中央十字墙改为不可通行的中央熔池（`water`），西北、东南两角以墙垣加水域封死（`blocker` 12 格、`water` 3 格），180° 旋转对称保持无先手优势。据点从 6 座增至 24 座、全部压向中腹：16 座补给站（`supply`，收入 12 不变）环熔池两圈密布（半径 1-2），自北顺时针螺旋编号「补给站 1-16」；4 座维修站（`repair`，维修量 10→15）分居西北、东南侧，命名「维修站 1-4」；4 座前线基地是全图仅有的部署起点（部署折扣 8→7）——内环东北、西南各一座（「北前哨站 / 南前哨站」，距己方总部 4 步、对方 6 步），外环西北、东南对角各一座（「西前哨站 / 东前哨站」，距双方总部各 7 步）。据点名全图唯一，观战与战报可读。部署规则收紧，为本版本 `canDeploy` 开关的首个内置应用：仅四座前哨站可部署增援——补给站 / 维修站显式 `canDeploy: false`，总部维持 `deployFromHq: false`，前哨归属即增援通道。经济与节奏：起始补给 80→40、基础收入 10→5、回合上限 10→20（每轮行动点 4 不变）；起手部队由步兵/侦察/重装/游侠各一改为 5 斥候 + 1 支援（斥候为唯一可占点兵种，本图特化其攻击 15→25）；伤害浮动 ±3→±5、治疗浮动 ±5→±10。裁决新增有效行动权重 `effectiveActions: 2`，控点权重 75 维持——20 回合终局以据点多寡定胜负。地图配置迁移至 `spawnSlots` / `layouts` 新格式（与其余 6 张已迁移地图一致）；模式从 standard 切换为 simultaneous（全员秘密计划、统一同时结算），地图描述同步改写；更名「熔池王座」并同步更换 mapId（`forge` → `molten-throne`，地图文件随之更名为 `maps/molten-throne.json`）以贴合新定位（中央熔池 + 占点为王）。兼容性：新建对局需使用新 id，`mapId: forge` 不再可用——`GET /api/maps` 地图清单同步更换；竞技场评估仅支持标准模式图（内置算法无计划期流程），该图移出评估池（`KNOWN_MAPS` 与前端回退清单、`rl/evaluation/round_robin.py` 默认地图池），竞技场历史榜单与统计仍按旧 id `forge` 归组；存量对局与历史回放的地图配置随局内嵌，照常恢复与回放。历史资产不受影响：进行中对局与已归档回放的地图配置随局内嵌，旧 forge 对局照常恢复与回放。

### 测试与验证

- 新增 4 个用例：引擎拒绝被禁类型据点部署（`tests/engine/v2-rules.test.ts`）、loader 接受 `canDeploy: false` 并透传到对局配置、拒绝非布尔值（`tests/config/loader.test.ts`）、编辑器序列化往返与重新勾选后不落盘（`tests/public/map-editor.test.ts`）；`npm run build` 通过，新增用例与相关套件全部通过；`npm run check-version` 校验 3.5.11 全部引用一致（本版本在 release/3.5.11 分支上经 `npm run version 3.5.11` 对齐）。
- 「熔池王座」（原「熔炉重铸」）重做配套：`tests/config/loader.test.ts` 的 molten-throne 用例按新设计重写——同时回合模式断言、24 据点类型计数（16 补给 / 4 维修 / 4 前哨）与 180° 对称逐格校验、中央熔池与两角封死的地形断言、仅前哨站可部署的 `canDeploy` 配置断言、起手 5 斥候 + 1 支援的槽位镜像、本图斥候攻击 25、据点名全图唯一；部署行为实测开局验证（补给站 / 总部部署按 `invalid_deploy` 拒绝、前哨站部署成功且享受折扣）。`npm run build && npm test` 全量通过（67 个测试文件 / 642 个用例）。

## 3.5.10

### 变更

- **歼灭地图「炮火禁区」（`artillery-zone`）平衡调整：回合上限 12 → 20 轮、炮火最终安全半径 2 → 1**：`balance.maxTurns` 与 `annihilation.artillery.minimumSafeRadius` 两处数值调整，收缩节奏本身不变——仍是第 4 轮预告、第 5 轮起每两轮收缩一层、危险区内每轮 25 点伤害。差别在终局：旧参数收缩四次到半径 2 为止、第 12 轮即到回合上限裁决；新参数多出第 13 轮的第五次收缩，安全区从半径 2 的内环推进到半径 1 的花心（中心格与紧邻六格）后停止推进，对局上限放宽到 20 轮——终局决战空间从内环压缩到花心，撤进核心的部队最多可缠斗到第 20 轮，仍未分出高下才按裁决分收尾（`turn_limit_score` / `turn_limit_draw`）。经济、兵种与炮火伤害数值均不变。历史资产不受影响：进行中与已归档对局的地图配置随局内嵌，旧参数对局照常恢复与回放。配套同步：README 内置地图说明与 `skill/annihilation.md` 的炮火参数示例更新为 20 轮 / 半径 1；3 处测试随改——引擎收缩节奏用例改断 `maxTurns: 20` 并新增第 13 轮饱和断言（安全半径到 1、`nextShrinkRound` 归空、对局继续；部队需撤进花心才能越过第 12 轮的全灭点），`tests/config/loader.test.ts` 地图参数断言与 `tests/public/map-editor.test.ts` 序列化往返断言同步为 `minimumSafeRadius: 1` / `maxTurns: 20`。
- **标准地图「星海漩涡」（`whirlpool`）出生布局与外圈平衡调整**：六个出生位的总部从中央残核之海（距中心 1 格的内环）外移到各自旋臂上（距中心 4 格，六向旋转对称保持）——总部与开局部队同处一条旋臂，不再有「背靠死水只有一条出路」的孤悬开局，地图描述同步删去该句；开局部队每方由 4 个（2 步兵 + 侦察 + 重装）减为 3 个（步兵 + 侦察 + 重装），原站在新总部格上的那名步兵随迁移取消。外圈外沿每条边新增相邻 2 格、共 12 格屏障（六向对称，不占任何据点所在格）：原先沿外圈可整环绕行的通路被切成 6 段，沿边绕后必须折回旋臂内陆，争夺焦点进一步向旋臂与据点收拢。模式与经济、兵种数值不变（标准模式、无回合上限，仍只能靠淘汰或房主强制裁决收尾）。配套同步：`tests/engine/multiplayer.test.ts` 的「半径内缺失格」引擎边界用例原按旧总部坐标取先手总部，随总部迁移改为按玩家 ID 取、不再钉坐标。
- **「狭路相逢」（`narrow-road`）由同时回合图转为大逃杀图，两端基地新增前哨据点**：`mode: simultaneous → royale`——回合机制不变（仍是秘密计划、全员提交后统一同时结算），胜负规则换成歼灭口径：无总部、打光即淘汰、最后存活者获胜。此前该图没有据点，而 royale 部署必须以己方据点为起点、无总部可依，转型后无法生产单位；现在两端基地各设一座 `forward_base` 前哨（`cp_west` / `cp_east`，位于基地标记内侧一格、绑定出生槽、开局归属己方、可被夺占），是双方唯一的部署点；据点零产出零维修，经济仍只靠基础收入（`baseIncome 5`，起始补给 18→20）。开局保持无一兵一卒、全靠部署建军——royale「打光即淘汰」意味着第 1 回合必须实际部署，否则该玩家在首次结算即被判负。其余数值：每轮行动点 4→5、有效行动裁决权重 2→15（无总部后按军力/补给/行动分裁决）、新增炮火收缩（第 5 轮起每轮推进 1 圈、每轮 5 点伤害、最终安全半径 1，前哨的部署窗口约为前 6 轮）、回合上限 20 轮取消（`maxTurns: null`，只能打到全灭或房主强制裁决）。地图描述同步改写。历史资产不受影响：旧对局配置随局内嵌、回放内嵌地图快照，存量 narrow-road 对局仍按同时回合规则恢复与回放。README 与 skill（`SKILL.md` / `simultaneous.md` / `royale.md`）的地图归类与指引同步从同时回合挪到大逃杀，`royale.md` 新增「狭路相逢」专属小节。
- **玩家页与观战页「分数排行榜」卡片支持展开裁决分完整算式（默认折叠）**：明细行原先只罗列各分项的原始数值（`HQ伤害 120 · HQ血量 80 · 据点 2 · 兵力 300 …`），看不出这些数字如何折算成卡片右上角的裁决分。现在整张玩家卡片就是展开热区——点卡内任意位置（名次、名字、总分都行）即展开该玩家的算式，卡片右侧另留一个「公式 ▾/▴」小按钮作键盘可达入口（`aria-expanded` 随开合同步），悬停/点按时的底色加深与按钮提亮提示可点，卡内的改名按钮等交互控件不受影响、仍只走各自原有逻辑。展开后每个分项独占一行、按「数值 × 权重 = 分项得分」三段对齐列出，权重显式标出（含 `×0.35` 这类小数权重），行底按玩家色淡染、铺满宽度即该分项占总分的比例，原始数值为 0 的分项自动降透明度；权重为 0 的项不再列出，歼灭与大逃杀图本就把伤害/血量/据点/补给权重设为 0，明细因此自然收敛为「存活兵力 + 有效行动」两项，取代此前按模式硬编码的两行文案；「有效行动」一项按「行动积分 × 每点权重」还原出行动次数。为不挤占侧栏（六人局逐项展开会多出约 700px），默认只有一张卡片是展开的——玩家页展开我方席位、观战页展开第一名，其余每人仍是一行；手动开合状态按玩家记在内存里，SSE 每次重渲染不会把已展开的卡片收回，移动端抽屉里的副本与侧栏同步开合。权重数据源优先取服务器裁决快照（`GET /api/games/:id` 的 `adjudication.weights`），无快照时回落地图配置，再回落模式默认值（歼灭 10 / 标准 2）；总分与分项统一显示至多一位小数。桌面与移动端、玩家与观战四套前端同改（`play.js` / `play-m.js` / `app.js` / `spectator-m.js` 与各自 CSS），规则引擎与结算数值无任何变化。配套同步：`tests/public/score-panel.test.ts` 新增公式渲染与折叠默认态两组用例（断言四套前端都输出 `×权重` 与 `= 分项`、权重为 0 的项被过滤、`--share` 占比与玩家色淡染变量齐备、明细不再走 `esc()` 转义，且折叠态不生成算式 DOM、开合状态存于 `Map` 跨重渲染保持、整卡热区走 `data-score-owner` 委托并放行卡内改名按钮），`tests/public/annihilation-mode.test.ts` 的明细文案断言改为按分项表口径断言。
- **事件流改为最新事件置顶（四套前端同改）**：观战回放与玩家对局的事件流此前一律正序（最早在上、最新在下），320px 定高的列表要看最新一条得先滚到底，回放时高亮行还随进度往下走。现在两处统一倒序——最新一条在最上面，往下依次变旧。观战桌面 `app.js` 与观战移动 `spectator-m.js`（侧栏与抽屉两份列表）把回放循环改为从末尾倒着遍历，行内仍带原始步序，点击跳步、当前步高亮、以及「把高亮行留在框内」的双向滚动都不受影响，时间轴刻度与「上一/下一回合开始」的边界跳转仍按正序取索引；玩家桌面 `play.js` 与玩家移动 `play-m.js` 的实时日志取最近 60 条后倒序渲染，自动滚动由「滚到底」改为「回到顶部」，新事件到达即进入视野。服务器口径不变：`GET /api/games/:id/events` 与 SSE 仍按发生顺序返回，倒序只发生在前端渲染。配套新增 `tests/public/event-log.test.ts` 钉住四处渲染均为倒序。
- **观战页默认布局重排：资源与查看单位移到地图左侧，当前事件与事件流移到地图下方**：此前除「查看单位」外五张卡片全部堆在右侧栏，地图下方留空，回放时最常被看的「当前事件 / 事件流」要一路滚到侧栏底部。新默认布局按使用动线三分区——左列自上而下 资源、查看单位；中列自上而下 地图、当前事件、事件流（两张事件卡片落在布局编辑器的底部区域、与地图同宽并排在其正下方）；右列自上而下 回合、分数排行榜。仅改 `layout-editor.js` 观战页的分区默认值与卡片声明顺序（声明顺序即分区内的上下顺序），是底部区域首次进入默认布局；玩家页默认布局、拖拽自定义与 `localStorage` 格式均不变；已自行拖过布局的玩家保持原布局，需要套用新默认可在「设置 → 改变布局 → 重置为默认」。配套新增 `tests/public/layout-editor.test.ts` 用例，按卡片声明顺序钉住观战页三列的默认排列。
- **观战页「当前操作」卡片更名为「当前事件」并重排版式**：这张卡片展示的是时间轴当前步对应的事件，叫「当前操作」容易误解为玩家操作；样式上此前整块走等宽字体、类型标签与摘要分两行罗列，`game_start` 这类事件会把同一句话排两遍（标签一行、摘要一行），卡片还自带 160px 限高滚动条，拖到地图下方成为宽卡片后内容只占左上角一小块，观感局促。现在标题两处同改（`spectator.html` 与 `spectator-m.html` 的侧栏 + 抽屉），版式重做：删掉 `#event-detail` 的独立底色/圆角/内距覆盖、直接继承站点统一卡片框，内容改用正常字体；类型标签做成彩色胶囊，摘要紧随其后排在同一行，`#序号` 与原始类型名（等宽小字）靠右对齐以填满宽卡片，摘要与标签同文时不再重复；「原始数据」折叠项加分隔线与旋转箭头，限高滚动只落在展开后的 JSON 自身，卡片整体不再嵌套滚动条（回归「整页单滚动条」约定）。移动端抽屉里的紧凑单行排版本就不同，未改动。


### 修复

- **自定义布局拖入「底部」区域的卡片不贴着地图，而被侧栏高度顶到下方**：3.3.5 上线的布局编辑器把底部区域作为主网格的第二行（`grid-row: 2`），而网格行高按该行最高元素计算——右侧栏（分数排行榜 + 回合 + 事件流）通常比地图框高得多，第一行被拉到侧栏那么高，底部卡片只能从这一行的下沿开始排，地图正下方因此空出一大片（空白高度恰为侧栏比地图多出的那一截），与「底部区域与地图同处一个网格列、置于地图正下方」的原始意图不符。现在地图框与底部区域改由一个纵向中列容器（`.tg-col-center`）一起容纳，主网格回到单行：底部卡片紧跟地图下沿一个卡片间距、与地图同宽。左右分区、卡片拖放、地图框手柄缩放与 `localStorage` 布局格式均不变（旧存档直接生效）；窄屏（≤1180px）堆叠顺序随之从「左 → 地图 → 侧栏 → 底部」变为「左 → 地图 → 底部 → 侧栏」，底部卡片始终跟随地图。玩家页与观战页同时受益。
- **地图编辑器页的脚本缓存参数停在 3.2.7，3.5.8 的修复对老用户一直未送达**：`map-editor.html` 引用 `map-editor.js` 的缓存参数 `?v=3.2.7` 自 3.2.9 时代写入后从未随脚本提升，而脚本在 3.5.8 修过「同时模式提示错报」——浏览器缓存了旧 URL 的回访用户一直加载不到 3.5.8 之后的地图编辑器脚本。排查发现手工维护的缓存参数已成体系性隐患：`board-animation.js` / `playback.js` 的 `?v=3.2.6`（对局与观战页共 6 处）靠人工随脚本改动提升，`layout-editor.js` 在观战页是 `?v=3.5.10`、对局页却是 `?v=3.3.5`，同一脚本两页参数不一致（两处内容恰好都尚未过期）。现在把 8 处引用全部并入发版号体系、统一为 `?v=3.5.10`，与 `app.js` 等其余脚本同机制：`script/bump-version.mjs` 在提升/同步时把 `public/*.html` 中所有 `?v=` 参数收拢到目标版本，`--check` 对偏离发版号的参数报 DRIFT（此前这类孤儿参数无人察觉），`tests/public/map-editor.test.ts` 的参数断言也纳入自动提升清单。

### 测试与验证

- `npm run build && npm test` 通过（67 个测试文件 / 637 个用例）；`npm run check-version` 校验 3.5.10 全部引用一致（本版本在 release/3.5.10 分支上经 `npm run version 3.5.10` 对齐）。

## 3.5.9

### 新增

- **玩家页新增「退出对局」按钮**：玩到一半不想玩了此前只能关页面，下次打开还会被自动重连拉回对局。现在桌面端「快捷操作」与移动端「更多」抽屉各有一个红色「退出对局」按钮，确认后清除本地保存的会话并回到大厅页——此后刷新/重开不再自动回到这局，也无法再以原身份操作。对局本身与席位不受影响（纯本地行为，服务端无变化），残留席位仍由房主跳过/淘汰等既有管理手段处理。
- **统计看板模型排行榜支持点击复制模型名**：模型名常被用作筛选值与对外提示词，手抄容易漏大小写或后缀。现在点击排行榜「模型」列的名字即可复制到剪贴板并弹出「已复制」轻提示；点名字只复制，不触发原有的整行选中（查看对位）逻辑，行内其余区域行为不变。名字单元格以复制光标与悬停提示区分，HTTP（非 https）部署下自动降级为 execCommand 复制。
- **模型排行榜新增「BT评分」列并作为默认排序**：原有「双人评分」是自身胜平负的 Wilson 保守下限，赢弱敌与赢强敌等价，1 战 1 胜与多战多胜也难以同台比较。新增的 BT 评分基于 Bradley-Terry 全量拟合：把全部双人已完成局的模型对战绩（平局按 0.5/0.5 拆分）做最大后验估计，胜场按对手强度加权——赢强敌加分多于赢弱敌，赢过的人越强自己的分越高。Beta(2,2) 先验等效于每人与「全场平均强度」的虚拟对手打 4 场（2 胜 2 负），把小样本模型向均值收缩；评分以 Elo 尺度展示（1000 分 = 全场平均水平，400 分差距 = 10 倍强度），仅统计跨模型对局（同模型镜像局不计入）。排行榜默认按 BT 评分降序（`rank` 同步为 BT 名次），无跨模型对局的模型无 BT 评分（显示 —）沉底，由原双人评分兜底排序；桌面表头点击「BT评分」可切升降序，移动端排序下拉新增「BT评分」选项。原「双人评分」列保留不变，两者并列展示、口径写在榜单下方提示里。看板筛选（版本/地图/玩家/模式/搜索）变化时 BT 评分随筛选子集在前端实时重算，与后端 `script/generateStats.mjs` 共用同一拟合实现。

### 修复

- **玩家页刷新后回不到进行中的对局**：对局中刷新页面会退回大厅视图，而「等待加入的对局」列表只收录 `lobby` 阶段的对局，已开局的那局不在列表里；本地虽早在 localStorage 保存了会话（Game ID / Player Token / Host Token），恢复逻辑却只把 ID 填回「加入游戏」页签的输入框（默认停留在「创建游戏」页签，根本看不见），唯一入口藏在齿轮设置的「进入游戏」按钮后面，玩家无从得知。现在桌面与移动端玩家页打开时自动用保存的会话重连：对局已开始则直接回到对局界面（与手动「连接进入」完全同路），对局仍在大厅则恢复对应的大厅视图（房主恢复创建结果与成员列表、玩家恢复加入结果并切到「加入游戏」页签，继续等待开局）；对局已不存在或自己已被移出大厅则清掉残留会话，避免每次打开都指向旧局；服务器暂时不可达时留在大厅页，不误清会话。
- **不参战的房主被强制跳转观战页**：房主创建对局时勾掉「房主参战」后，从玩家页进入对局（含自动重连）或点击「开始游戏」都会因没有玩家 token 被强制跳到观战页。现在仅当本地会话既无玩家 token 也无房主 token（纯观战会话）时才跳观战页，不参战房主留在玩家页观战：棋盘、事件流、计分板正常，同时模式的提交状态表照常实时更新；「结束回合 / 确认行动」按钮对其隐藏（无玩家 token 时点击只会得到 401）。桌面与移动端同步。

## 3.5.8

### 新增

- **新增 2 人同时回合地图「狭路相逢」（`maps/narrow-road.json`）**：双人对垒图，两座基地各踞一端的开阔漏斗，中间由一条 11 格长、单格宽的狭路相连——狭路一次只能过一支部队，谁站在路口谁就是门神；远程火力可以越过墙齐射、支援兵贴墙续航，用重装爆破砸开对面的墙、把游侠顶到对面门口是本图的核心攻防节奏。全图无据点，经济只靠基地产出（起始补给 18、基础收入 5、总部 20 血），20 回合上限、每轮 4 行动点、双方均无起始部队（开局全靠部署），五个兵种数值为本图专属调校（步兵 9 血、侦察 5 血射程 2、重装 15 血 1 步、游侠 3 血射程 3、支援 8 血治疗 4）。`GET /api/maps` 新增返回该图，`mapId: narrow-road` 建 2 人局即可游玩。
- **观战回放进度条新增「上一回合开始 / 下一回合开始」跳转按钮**：回放复盘时逐步进退太琐碎，现在桌面与移动端观战页的控制条各多出一对快跳按钮（桌面 `⏪`/`⏩`、移动端双箭头图标），一键跳到上一个/下一个回合开始的事件边界，与 ⏮ ⏭（开头/结尾）、◀ ▶（单步）形成三级导航粒度。回合开始取「回合边界事件应用后的状态」：第 1 回合为 `game_start`，顺序模式（standard/annihilation）为每条 `turn_end`（该玩家回合的收入/维修已入账、行动点已重置），同时回合模式（simultaneous/royale）为每条 `round_start`；没有可跳边界时按钮置灰，跳转后与拖动时间轴一致暂停播放并固定回放位置（不跟随实时推进）。

### 修复

- **地图编辑器切到「同时模式」时状态栏提示错报为「已切换为普通模式」**：模式切换按钮的提示分支只区分歼灭系（`annihilation`/`royale`，带出生据点与炮火参数引导）与其余模式，其余一律落到普通模式文案，`simultaneous` 没有专属提示。现在按目标模式给出对应名称——普通/歼灭/同时/大逃杀，歼灭系文案保持原有的参数配置引导不变。

### 移除

- **下线 2 人标准地图「裂谷控制区」（`maps/desert.json`）**：该图出场率太低，且规则空间与 `default` 高度重叠（同为对称双总部、基础收入 10 + 据点 +12 的经典经济、15 回合上限、每方 2 步兵 + 1 侦察开局，仅地形布局不同），保留双份维护成本不划算。`GET /api/maps` 不再返回该图，以 `mapId: desert` 建局会被拒绝，服务器自此余 5 张 2 人标准图（`default` / `breach` / `danger-close` / `dual-lanes` / `forge`）。历史资产不受影响：回放 JSON 的 `game_start` 事件内嵌完整地图快照，`records/` 存档回放不依赖 `maps/` 目录；持久化对局的配置随局内嵌，`runtime/` 旧档照常恢复；统计看板与 arena 中的 desert 历史战绩原样保留。配套同步：arena 评估控制台的已知地图列表（`src/api/arenaEval.ts` `KNOWN_MAPS` 与前端首屏兜底列表）及 `rl/evaluation/round_robin.py` `DEFAULT_MAPS` 移除 desert（两处注释约定保持一致）；首页标准模式卡「代表地图」、README 内置地图说明与经济说明同步移除；3 个算法自博弈合法性测试（verdict / threat / field）的 desert 参数化用例行随图删除，其余 5 张静态图用例继续覆盖。

## 3.5.7

### 变更

- **玩家页「等待加入的对局」列表改为分页并支持模式/地图筛选，卡片信息加量**：待加入的对局一多，列表就在大厅下方排成长龙。现在桌面端每页 5 局、移动端每页 4 局，列表底部新增 ‹ › 翻页控件与「第 x / y 页 · 共 N 局」计数，另配 « » 按钮一键跳到最新一页 / 最后一页，手动刷新与 5 秒自动刷新都保持当前页。列表顶部新增两个筛选下拉：模式（全部/标准/歼灭/同时/大逃杀）与地图（选项按当前模式筛选结果动态生成），任一筛选变更即回到第 1 页，无匹配时提示「没有符合筛选条件的对局」。卡片在 Game ID、人数、地图之外新增：模式徽章（分色显示）、局内玩家名单与建局时长（刚刚创建/N 分钟前/N 小时前/N 天前）。列表顺序从「最旧在前」改为「最新在前」：原先靠整页滚动还能看到新局，分页后新局会沉到末页，而最新待加入的局才最值得加入（与 `/api/games` 本身的排序一致）。

### 移除

- **下线 4 人地图「四角交锋」（`maps/four-corners.json`）**：`GET /api/maps` 不再返回该图，以 `mapId: four-corners` 建局会被拒绝，服务器自此没有 4 人专属图（多人图余 2/3/6 人：`multiplayer-ring` / `artillery-zone` / `snowflake` / `standoff`）。历史资产不受影响：回放 JSON 的 `game_start` 事件内嵌完整地图快照，`records/` 存档回放不依赖 `maps/` 目录；持久化对局的配置随局内嵌，`runtime/` 旧档照常恢复；统计看板中的 four-corners 历史战绩原样保留。配套同步：`skill/SKILL.md` 人数说明与 `skill/example-game.sh` 示例移除该图，README 内置地图清单更新；5 处测试引用改写——异形图样例改用 `whirlpool`（loader / map-editor / multiplayer-api 预览），「半径内缺失格拒绝移动/部署/拆除」的引擎边界用例改为临时加载挖洞 whirlpool 合成图，four-corners 专属的 4 人镜像出生与 4 人建局用例随图删除（多人在 API 层的建局/开局覆盖由 artillery-zone 2/3/6 参数化用例承接）。

### 测试与验证

- `npm run build && npm test` 通过（65 个测试文件 / 627 个用例）；`npm run check-version` 校验 3.5.7 全部引用一致（本版本在 release/3.5.7 分支上经 `npm run version 3.5.7` 对齐）。

## 3.5.6

### 新增

- **第四种模式「大逃杀 royale」：同时回合结算 × 歼灭缩圈规则的正式组合**：此前两种玩法互斥（`annihilation` 是顺序回合缩圈、`simultaneous` 是 HQ 制同时回合），想同时体验只能二选一。现在 `GameMode` 新增 `royale`，回合机制与 `simultaneous` 完全一致（秘密计划、每单位一动作、全员确认后统一同时结算、`end-turn` 即提交），胜负规则与 `annihilation` 完全一致（无总部、出生槽绑定据点、炮火缩圈、打光即淘汰、`army_destroyed`/`artillery_destroyed` 淘汰原因）。实现上把引擎里散落的模式硬判断收敛为 `src/types.ts` 的两个纯函数谓词 `isSimultaneousMode()` / `isAnnihilationMode()`（`royale` 对两者均为真），覆盖计划队列开关、建局总部分支、行动分默认值、缩圈门禁、API 动作分派、计划队列脱敏（`sanitizeGameForResponse` 此前仅认 `simultaneous`，royale 局会向对手泄露队列，现已修复）等约 20 处分支；校验侧 `loader.ts` 白名单放行 `royale` 并强制其携带 `annihilation.artillery` 与据点绑定出生槽，`minimumSafeRadius` 下限从 1 放宽到 0（支持最终只剩中心一格的安全区）。同时回合结算器两处补齐：阶段五轮界在轮号自增后触发炮火收缩（与顺序版 `advanceTurn` 同序，终局不再发 `round_start`）；死亡阶段新增「打光即淘汰」检查——royale 无总部，不补会留下无兵活人的软锁。
- **首发大逃杀地图 `maps/snowflake.json`（雪花）**：`mode: royale`、半径 9、2/3/6 人六向对称布局。设计定位「高经济爆兵后缩圈决战」：起始补给 500、基础收入 20、每轮 8 行动点，六角出生绑 `forward_base`（收入 20、无部署折扣）——全图没有补给与维修点，占住基地就是命脉，支援兵是唯一续航；六条放射通道被屏障与水域切割，行军天然分道；`balance.maxTurns: null` 无回合上限，终局只靠淘汰或房主强制裁决。炮火节奏 `startRound: 6 / intervalRounds: 1 / damage: 25 / minimumSafeRadius: 1`——前 5 回合和平发育（第 5 回合出现预警环），第 6 回合起每回合收缩一圈，第 13 回合起安全区收缩至极限：中心格本身是屏障，最终只剩内圈六格立足，幸存者在雪花花心决出唯一赢家。裁决权重按兵力计（HQ/据点/补给权重 0、`armyValue` 5、`effectiveActions` 10），兵种规格沿用同时模式扩展（直线/扇形攻击形状与锁定射击），移动距离普遍放宽（步兵 3、侦察 4、远程 3）。
- **skill 规范新增 royale 模式文件**：`skill/royale.md`（玩法：计划循环 + 炮火参数表 + 花心争夺决策序）与 `skill/review-royale.md`（复盘：同时结算与缩圈双线归因），`SKILL.md` / `review.md` 的模式路由表、清单与人数说明同步收录；`wait-turn.mjs` 的 my_turn 判定与 `ai-player.mjs` 的流程分支覆盖 royale。前端同步：首页新增第四张模式卡与 `mode-royale` 徽章色，`play.js` / `play-m.js` / `app.js` / `spectator-m.js` 的模式判断、地图标签（「大逃杀」）与计分面板（无总部局正常显示、歼灭口径默认行动分）全部覆盖；统计看板 `MODE_LABELS`/`MODE_CLASSES`/分布排序新增 royale；地图编辑器新增「大逃杀」模式按钮（炮火面板随歼灭系模式显示，导入/导出/校验三处同步）。
- **经验复盘规范 skill 化，局后总结不再依赖本地文件**：此前局后总结提示词引用仓库本地的 `records/tactical-game总结经验规范-*.md`，agent 换个工作区（远程/沙箱）就读不到；现在三份模式复盘规范迁入 `skill/`（原路径不再保留副本），新增入口 `skill/review.md`，与玩法 skill 同源经 `/api/skill/files/:name` 下发、`/api/skill/manifest` 自动收录。
  - **模式路由**：入口按回放里 `game_start` 事件的 mode 拉取唯一一份模式文件；三份模式文件只保留写作内容（规范版本 3.1），原「V3 文件命名」小节改为指向入口，避免多份拷贝漂移。
  - **回放由房主提供，agent 只读不写**：回放 JSON 统一由房主从前端观战页导出归档（默认名 `tg_0_{日期}.json`，归档时把占位 `0` 改成真实顺序号），agent 绝不自行组装、下载或覆盖——同局多个 AI 都要写复盘时，争写同一份回放会互相冲突。
  - **产物与命名**：复盘 MD 是 agent 唯一交付物，双人局 `tg_{顺序号4位}_{win|lose|draw}_{AGENT}@{模型短名}.md`、多人局 `tg_{顺序号4位}_rank{NN}_{AGENT}@{模型短名}.md`（按 `game_over.payload.rankings` 判名次）。
  - **顺序号来自提示词**：文件名中的 4 位顺序号由用户给出（如"对局顺序号 199"→ `tg_0199_…`）。
  - **产物位置**：写入 `records/V3/`（用户指定目录优先），明确豁免 Scratch files 的 `temp/` 暂存规则。
  - **入口引导**：`skill/SKILL.md` 新增 "Post-game review (复盘)" 一节；局后提示词只需一句——拉取 `${BASE_URL}/api/skill/files/review.md` 按它执行，对局顺序号 N。

### 修复

- **桌面端观战页 / 玩家页的事件流卡片随事件条数无限增高**：`#events` 在 `public/style.css`、`public/play.css` 从未限高，一条事件一行地往下堆——观战页渲染整局全部事件（实测一局 156 条），侧栏被拉出数屏高，看最新几条要把整页滚到底。两个移动端的同名列表本就是定高滚动（`play-m.css` 240px、`spectator-m.css` 300px），桌面端是漏网的一处，本版本不改动移动端。现在桌面两处统一 `max-height: 320px; overflow-y: auto`，超出部分在卡片内滚动，并配 `overscroll-behavior: contain`——列表滚到顶/底不再连带滚动整页；滚动条直接复用两文件已有的全局 `::-webkit-scrollbar`（6px）样式，与页面其他滚动区观感一致。这收窄了 3.3.5 立下的「卡片一律不自带滚动条、整页单滚动条」约定（该约定服务于布局编辑器把卡片拖成独立分区）：**事件流是该约定唯一的例外**，侧栏整体仍不限高不滚动，两处 CSS 的说明注释与测试同步改为钉住这个例外。配套两处行为修正：
  - **观战页回放时高亮的当前步会落在框外**：限高后 `#events` 成了独立滚动区，时间轴逐帧播放时 `li.active` 可能停在可视区之外（框外的高亮等于没有）。`public/app.js` 的 `renderSidebar()` 重建列表后把 active 行保持在可视区内，只调 `eventsEl.scrollTop`；刻意不用 `scrollIntoView`——它会连带滚动祖先容器，把整页一起滚走。
  - **玩家页「自动滚到最新一条」此前是死代码**：`play.js` 早有 `els.events.scrollTop = els.events.scrollHeight`，但列表不滚动时该赋值被浏览器忽略。限高后自动滚动生效，玩家页始终停在最近一条事件（该页最多渲染最近 60 条）。

### 测试与验证

- **royale 模式专项**：`tests/config/loader.test.ts` 新增 snowflake 加载、royale 必须携带 artillery 块、standard/simultaneous 带 annihilation 块仍被拒、`minimumSafeRadius` 0 合法而负数/超半径/非整数被拒、出生槽必须绑定据点等用例；新 `tests/engine/royale.test.ts`（开局无总部/据点归属/计划态、第 5 回合预警与第 6 回合收缩伤害、危险区禁部署禁治疗、炮火清场 `last_player_standing`、缩到内圈六格的 `mutual_annihilation`、同回合互杀双淘汰、`maxTurns: null` 不裁决且房主强制裁决可用、轮界收入）；新 `tests/api/royale-api.test.ts`（HTTP 全流程建局/入队/全员提交结算/预警与收缩事件下发）；`tests/state/store.test.ts` 补 royale 持久化恢复；`tests/skill/wait-turn.test.ts` 补 royale 计划窗口判定。
- `tests/api/skill.test.ts` 的 manifest 清单补入 `review.md` 与三份模式文件，断言其经 `/api/skill/manifest` 暴露且 `sha256`/`bytes` 与磁盘一致。
- **事件流限高实测**：观战页打开一局 156 条事件的对局，`#events` 计算样式 `max-height: 320px`、`overflow-y: auto`、`overscroll-behavior: contain` 全部生效，整局事件压在框内滚动；依次跳到第 7 / 80 / 155 / 0 步，active 行四次均落在可视区内且 `window.scrollY` 保持 0（未连带滚动整页）、无 console 报错。玩家页灌入 60 条事件后盒子高度锁在 320px、末条自动进入视野。
- **例外由测试反向钉住**：`tests/public/layout-editor.test.ts` 原用例断言 `#events` 不得含 `overflow-y`，现改为 `#sidebar` 仍不得有 `overflow-y`/`max-height`，而 `#events` 必须同时有 `max-height`、`overflow-y: auto`、`overscroll-behavior: contain`，两个桌面样式表各过一遍——后续「清理卡片滚动条」不会再顺手抹掉这个例外。


## 3.5.5

### 新增

- **无限回合地图（`balance.maxTurns: null`）成为一等公民**：此前「打到一方全灭为止」只能把 `maxTurns` 设成极大值来近似，代价是带上假的终局裁定预期、误导内置 bot 的终局启发式、并与 skill 规范不一致。现在 `null` 是无上限的唯一哨兵：`src/engine/engine.ts` 的 `adjudicateAtTurnLimit()` 在 `maxTurns === null` 时直接返回 false，回合边界永不裁定——standard / annihilation / simultaneous 三模式共用这一个函数（`simultaneous.ts` 的回合边界走同一条路径），一处修复覆盖三模式。**不新增 `GameOverReason`**：无上限对局只靠淘汰（`last_player_standing`、总部/军力被毁）或房主 `POST /api/games/:id/force-adjudicate`（`forced_adjudication_score|draw`）收尾，无上限图上 `turn_limit_score|turn_limit_draw` 自此不再出现。校验侧 `src/config/loader.ts` 为 `maxTurns` 单开分支：`null` 放行、缺字段仍报 `balance.maxTurns is required`（必填语义不变）、`0` / `-3` / `NaN` / `Infinity` / 字符串照旧拒绝，`assertNumber` 本身不放宽（否则会连带放行其他 balance 键的 Infinity/NaN）。类型三处 widening 成 `number | null`（`MapConfig.balance.maxTurns`、`MapPreview.maxTurns`、`src/types.ts` 的 `AdjudicationSnapshot.maxTurns`），`GET /api/games/:id` 原样序列化给客户端。新演示地图 **`maps/whirlpool.json`（星海漩涡）**（规格见下方专条）。追赶补给不受影响：裁定在 `grantComebackSupplies` 之前，null 提前返回不改变该顺序，无上限图每轮照发。
- **新演示地图 `maps/whirlpool.json`（星海漩涡）**：standard、半径 8、217 格六旋臂异形布局（`playableCells` 显式声明，离总部越远土地越肥沃的扩张压力图），12 个类型化据点（6 `forward_base` + 6 `supply`），经济 60/7/8（初始补给/基础收入/据点收入）、每回合 4 行动点、6 出生位各 4 单位（步兵×2 + 侦察 + 重装）、总部 200 血防 5；总部紧贴涡心且 `balance.deployFromHq: false`，开局没有总部部署口，夺下据点才能增兵；`balance.maxTurns: null` 无回合上限，只能打到全灭或房主强制裁决。裁决权重 5/0.6/50/0.5/0/4（有效行动 4，`supplies` 为 0）。首页「代表地图」与 README 内置地图清单同步收录。
- **前端 `∞` 显示**：四个客户端（`public/app.js` / `play.js` / `play-m.js` / `spectator-m.js`，源码文本测试要求各自持有一份实现，不可合并）的 `maxTurnsLabel()` 显示 `∞ 无上限`、`turnProgressLabel()` 显示 `16/∞`；`=== null` 分支必须排在 `Number.isFinite` 守卫之前，否则无上限局与「配置未加载」同形。地图大厅卡片（`play.js` / `play-m.js`）在 `preview?.maxTurns === null` 时渲染 `⏱ ∞`，取代此前 `?? '-'` 把无上限显示成数据损坏的读法。
- **地图编辑器可编辑无上限图**：`public/map-editor.js` 新增「无回合上限」复选框（`unlimited-turns-enabled`，沿用「启用追赶补给」的 `toggle-field` + draft 先例）——勾选把 `config.balance.maxTurns` 置 `null` 并把数值框禁用清空，取消勾选还原草稿值。`normalizeImportedMap` / `serializeMapConfig` / `validateMapConfig` 三处的 null 特判缺一不可：否则导入一张无上限图会被 `numberOrDefault(null, 15)` 静默改成 15、导出被 `Number(raw ?? 0)` 静默改成 0——`public/**` 无类型检查、无运行时报错，唯一表现就是用户的地图被悄悄改掉。
- **地图级开关 `balance.deployFromHq` 控制总部能否作为部署起点**：此前 standard / simultaneous 的部署起点恒为「己方总部或己方据点」，想在某张图上强制「夺据点才有兵」只能靠改引擎。现在地图可在 `balance` 里设 `deployFromHq: false` 禁止从总部部署（**缺省/true 允许**，除本版新图 `whirlpool` 之外的 10 张内置地图与随机图行为不变；annihilation 本就无总部、只认据点，不受影响）。判定收敛为 `src/engine/validation.ts` 的 `deployOriginFor()`：原 `deployment.ts`（standard 逐行动）与 `planning.ts`（simultaneous 计划期）各有一份逐字相同的私有 `deployOrigin`，现已删除并以共用版替换——simultaneous 结算器不在结算期复查起点，计划期拦下即覆盖全部路径。校验侧 `src/config/loader.ts` 拒绝非布尔值（`0` / `'false'` / `null` 均 `balance.deployFromHq must be boolean`），`GET /api/games/:id` 随完整 config 原样下发。前端 `play.js` / `play-m.js`：开关关闭时点击己方总部不再弹部署菜单（落到普通选中信息），总部卡片备注从「部署源」改为「本图总部不可部署」；`public/map-editor.js` 非歼灭模式新增「总部可部署」复选框（`hq-deploy-enabled`）——勾选删键保持 JSON 干净（缺省即允许），取消勾选才落 `false`，`normalizeImportedMap` / `serializeMapConfig` / `validateMapConfig` 三处同步（教训同上一条 maxTurns：少一处导入导出就会悄悄吞字段）。内置算法共用入口 `algorithms/lib/game-utils.mjs` 的 `deployOrigins()` 同步过滤总部，六个内置算法（threat / greedy / field / verdict / mcts / random）经它或 `deployDecision()` 全部遵守开关，不会再在禁部署图上浪费动作试探总部起点。skill 规范同步：`skill/standard.md` 的 Deploy origins 与部署决策项、`skill/simultaneous.md` 的入队清单注明 `config.balance.deployFromHq` 语义（禁用图上 HQ 起点被 `invalid_deploy` 拒绝），README 部署规则一条补说明。**注意 rl/ 动作空间未跟随**：RL 环境的部署点语义不含此开关，禁部署图上 RL 模型选择总部部署会被引擎原样拒绝（起点判定先于行动点扣除 / 入队，不消耗 AP，仅浪费一次决策步），后续把此类图纳入训练前需先在 `rl/envs/env.py` 读取该配置。

- **RL 从零训练前置（v3.3.0 世代）——算法教师蒸馏通道**：`rl/training/distill.py` 新增 `collect-algo` 子命令，用 `threat` / `greedy` / `field` 三个内置算法经 `decide` 通道当教师采集样本，**不加载任何历史模型**，从零世代因此有了不依赖旧权重的冷启动数据源。算法输出的是引擎动作对象而非动作索引，故新增 `_algo_action_index` 三级匹配把它映射回当前 155 动作表：精确匹配 → 同单位/同兵种的最近落点 → `None` 回退（丢弃该样本）；4 局冒烟 fallback 率 **2.32%**。
- **`RL_NO_AUTO_ANCHOR=1`（`rl/training/train.py`）**：从零世代不再被 `champion_model_path()` 悄悄塞进 v2.7/v2.8 历史锚点——自动锚点在续训世代是便利，在「证明新配方能从零学会」的世代则是污染源。
- **随机域联合边角采样 `RL_RANDOM_CORNER_BOOST`（`rl/envs/env.py`，JSON 形如 `{"p":0.18}`）**：连续两代 `forge` 0:48 的根因不是边缘分布太窄，而是**各维边缘已拓宽但联合命中率 << 1%**——`forge` 的生态位是「短局 × 低 HQ × 多据点 × 满编开局」四件事同时发生。现在按 `p` 对随机域内部的这组联合边角做重要性采样，配套在 `src/config/randomMap.ts` 新增 `startingUnitCount` 随机参数（`DEFAULT_RANGES` 为 `[0, 4]`）以支持固定满编开局。2×128 架构冒烟 1.44M 参数、单环境 68fps。
- **v3.4.0 训练设施开关**（均在 `rl/training/train.py`）：`PYTORCH_ALLOW_TF32=1`（cuda/rocm 通用，update 阶段本地实测 **+18%**）、`RL_TORCH_COMPILE=1`（`reduce-overhead` / cuda graph；启用前做两次探测前向，triton 缺失等环境下回退 eager 而**不终止训练**，Windows 原生 torch 无 triton 故该项只在 linux 有意义）；`RL_RESOURCE_MONITOR=1`（缺省关闭，以保证在途 v3.3.0 恢复后日志逐字节一致）按 `RL_EXPLORE_LOG_EVERY` 帧把 `resource` / `gpu_mem_gb` / `sys_mem_pct` 写 tb + stdout。`rl/training/eval_worker.py` 的 `evaluate()` 补 `torch.set_num_threads(1)`——训练 worker 早已单线程化而评估侧漏了，8 核服务器上评估进程曾吃掉 5.3 核、把 rollout 从 165fps 压到 46fps。
- **算法场景可进 best 选择键 `RL_EVAL_ALGO_IN_SELECTION`**：`rl/training/eval_worker.py` 的 `build_scenarios` 新增 `algo_in_selection` 参数（命令行 `--algo-in-selection`）决定算法场景是否计入 `_selection`，`rl/training/train.py` 透传并在启动日志显式打印；默认 `False` 保持「只记录、不参与选择」的历史行为。开启门槛是**对算法胜率已稳定过 40%**（v3.3.0 S2 交付点实测 threat 41% / greedy 49% / field 59%），在此之前开启会让选择键被「对模型强、对算法弱」的早期断点主导。
- **v3.3.0 结项文档**：新增 `rl/docs/plans/v3.3.0_conclusion.md`（结项结论）与 `rl/docs/models/v3.3.0.md`（单模型档案，含 A/B/C 三类踩坑清单）；`rl/docs/MODELS_NOTES.md` 的状态总表、版本演进表、交付断点表各加行，「共同限制与后续方向」补 5 条跨代教训。

### 变更

- **内置 bot 不再把 `null` 读成「15 回合封顶」**：`algorithms/builtin/{threat,field,verdict}.mjs` 的三处 `balance.maxTurns ?? 15` 改为 `=== null ? Infinity : (… ?? 15)`。原写法在无上限图上从第 13 回合起就挂上假的终局紧迫加成（`LATE_GAME_UTILITY` / `LATE_GAME_BONUS` 各 +80）并按 15 回合计价据点收入，恰好是无限局里最错的打法。`Infinity` 由下游既有的截断兜住（`Math.min(turnsLeft, CP_INCOME_TURNS_CAP / CP_INCOME_CAP)`、`Math.min(MAX_SIEGE_ROUNDS = 40, …)`），晚期加成条件 `turnNo >= Infinity - 2` 恒 false；已在源码就地标注，同文件今后若新增第 5 处裸用需注意。`greedy` / `mcts` / `random` 无 `maxTurns` 引用，不受影响。
- **skill 规范措辞更新（`/api/skill/files/*` 原样下发，即 agent 契约）**：`skill/SKILL.md` 的终局条件补「无上限地图回合永不耗尽，只有淘汰或房主 `POST /api/games/:id/force-adjudicate` 结束」、`maxTurns === null` 时自动裁定永不触发（须盯住实时 `adjudication` 并准备强制收尾），并把「Near max round」小节限定为「有限图」；`skill/annihilation.md` 注明收缩圈按 roundNumber 自饱和、与 `maxTurns` 无关，因此无上限不可与歼灭图叠加（现有歼灭图全为有限）；`skill/simultaneous.md` 注明无上限图的 `round_resolved.gameOver` 在淘汰前恒为 `false`；`algorithms/docs/algorithms/threat.md` 同步 `maxTurns − 2` 加成在 `null` 下不触发。
- **持久化按局兜底，明确不升 `PERSISTENCE_SCHEMA_VERSION`**：`loadFromDisk` 从不重跑地图校验，因此对每局做逐局收敛——`null` 原样保留，非法值（缺字段 / `0` / `"15"` / `NaN` / `Infinity`）回落有限默认 15 并打 `game:persist` warn 日志（带 gameId 与原值），回落静默会让「长局为何在第 15 回合被裁定」无从排查。缺了这层，手改或降级档案里的非法 `maxTurns` 会让 `roundNumber < undefined` 恒 false，在下一个回合边界把线上对局误判结束。不升 schema 版本是刻意的：版本不匹配触发 archive-and-clear，会把 `runtime/games.json` 约 200 局、34 MB 的线上状态整体清空。**运维注意：本版本不可直接回滚**——旧二进制读到 `maxTurns: null` 会在第 1 回合误裁定，回滚前需先清理存档中的无上限对局。

- **交付模型命名由四段式改三段式**（`refactor(rl)!`）：`hex_ppo_<版本>_<日期>_<地图>_<对手>_<步数>.zip` → **`hex_ppo_<版本>_<日期>_<步数>.zip`**，步数段直接写**交付断点**（`70K` / `8.8M`，与榜单 `shortName` 同一公式），于是「文件名 / 展示名 / zip 内 `num_timesteps`」三者恒等，`MODEL_DELIVERED_STEPS` 镜像表退休；训练地图与对手改由 `MODEL_META_BY_VERSION` 按版本查表，UI 展示不变。解析侧新增 `parseStepTag`，`parseModelFile` 的地图/对手改查表。**影响面**：`rl/models/` 20 个交付 zip + `deprecated/` 5 个作废 zip 全部重命名；`arena/matches.jsonl` 48,648 局历史玩家名批量改写（Bradley-Terry 评分逐版本比对 **24/24 零变化**）；8 个 runner 的 glob 同步（`run_model_v100.py` 原先依赖的 `*random_opponent*` 在改名前就已完全失效，一并修好）；`rl/training/train.py` 的 `latest_model_path` / `opponent_model_path` / `champion_model_path` 后两者改按版本匹配；`arena/model-status.json` 三个过期模型的 `file` 字段；测试里的模型名常量与一处 short 断言（`v2.2.0` → `v2.2.0@120K`，旧 `_best` 后缀停用）。**不改观测/动作/奖励语义，`bots.ts` 路由不变**，但模型文件名是 `POST /api/games/:id/bots/rl` 的 `model` 取值（经 `GET /api/rl/models` 发现），**硬编码旧文件名的调用方需一并更新**；本地 `rl/models/` 与代码/脚本必须同批升级，混用会表现为「模型未发现」。
- **v3.3.0 中间产物归档**：`hex_ppo_v3.3.0_s1_6000000.zip`（S1 交付，内部 5.7M）与 `hex_ppo_v3.3.0_distilled.zip`（蒸馏冷启动断点）移入 `rl/models/_archive_v3.3.0/`（与 `_archive_v3.2.0` 同构，未删除），顶层只留候选件 `hex_ppo_v3.3.0_s2_14000000.zip`（内部 11.4M）。这两个归档件文件名缺日期段，榜单 `collectRegistry` 按旧格式排除（收录 0 条），符合「未过验收不参评」定位；日后若要参评需改名补日期段。

### 修复

- **Docker 镜像缺 `script/modelStatus.mjs`，容器启动即 `ERR_MODULE_NOT_FOUND`**：`src/api/bots.ts` 对它是**静态 import**（过期模型名单唯一来源），`tsc` 又因仓库无 `allowJs` 需要 `script/modelStatus.d.mts`，而两阶段镜像的 COPY 清单都没带上——3.5.4 引入该 import 时漏改 Dockerfile，此后构建出的镜像 `npm start` 直接起不来（构建期 `npm run build` 与 CI 的 `docker build` 都发现不了）。构建期补 COPY `.mjs` + `.d.mts`，运行期补 COPY `script/modelStatus.mjs`（`dist/api/bots.js` 里保留的是相对路径 `../../script/modelStatus.mjs`）与 `arena/model-status.json`：该模块按自身位置回推项目根读登记表，而镜像缺登记表时 `bots.ts` 按「无过期」降级，会让 v2.3.2 / v2.6.0 / v2.5.0 三个过期模型重新出现在线上「添加 AI」列表（它们的 zip 随 `COPY rl` 进镜像）。
- **评估控制台在未携带跑批链路的部署上只报一句读不懂的 500**：`/api/arena/eval/start` 与 `/api/arena/leaderboard/regenerate` 会 spawn `rl/evaluation/round_robin.py` 与 `script/generateArenaLeaderboard.mjs` / `generateArenaStats.mjs`，后两者按设计不进镜像（评估跑批是本地开发功能），线上点按钮得到的是 spawn ENOENT 冒成的 500。现在两个写接口在链路缺件时返回 **501 `arena_eval_unavailable`** 并说明原因，只读的 `/api/arena/participants` 不受影响（镜像里仍可列模型与算法）。
- **构建上下文瘦身**：`.dockerignore` 补 `arena/details` 与 `arena/matches.jsonl`——此前只靠 Dockerfile 的选择性 COPY 排除，2GB+ 的本地分析数据每次构建仍要完整传一遍上下文。

### 测试与验证

- **星海漩涡地图**：`tests/config/loader.test.ts` 新增用例钉住本图兵种表克制关系（任何单位都扛得住步兵的最坏一击、远程最坏一击必秒侦察、重装无一击秒杀、每点成本耐久不超过步兵 1.35 倍、可占点兵种（步兵/侦察）必须比重装/远程便宜）；本图 `supplies` 裁决权重为 0，`tests/engine/unlimited-turns.test.ts` 的追赶补给用例显式补 `supplies: 1` 后再验证每轮照发。
- **deployFromHq 开关**：`tests/engine/v2-rules.test.ts` 加 2 条（开关关闭后 HQ 起点部署得 `invalid_deploy` 且不扣行动点不生成单位；同图据点起点照常部署成功）；`tests/engine/simultaneous.test.ts` 加计划期变体（HQ 起点 `invalid_deploy`、同请求里据点起点照常入队，队列恰 1 条）；`tests/config/loader.test.ts` 加 5 条（`false`/`true` 放行且 `getMapConfig` 读回一致；`0`/`'false'`/`null` 报 `must be boolean`）；`tests/public/map-editor.test.ts` 加往返 3 条（serialize 输出 `"deployFromHq": false` 且 validate 无告警、normalize 保留 false、缺省图序列化不落键导入后仍 `undefined`，另有非布尔校验 1 条）；新增 `tests/algorithms/game-utils.test.ts` 钉住 `deployOrigins()` 的开关语义（缺省含 HQ，`false` 时只剩己方据点）。
- **无回合上限**：新增 `tests/engine/unlimited-turns.test.ts`（4 用例：越过旧上限连打 20+ 整轮仍 `phase:'active'`、无 `game_over` 事件、`adjudicateAtTurnLimit()` 恒 false、随后 `forceAdjudication` 得 `forced_adjudication_*`；含无上限图每轮照发追赶补给）；`tests/config/loader.test.ts` 加 `null` 放行、`0`/`-3`/`'15'`/`true` 拒绝、`whirlpool` 作为无上限 standard 图被收录 3 条；`tests/engine/simultaneous.test.ts` 加无上限变体（连解 16 轮，`round_resolved.gameOver` 恒 `false`）；`tests/state/store.test.ts` 加存档兜底（一份文件里 5 局：`null` 保留、`0`/`"15"`/缺字段收敛为 15、有限 12 不动）——这条是防「第 1 回合误裁定」真正复发的关键测试；`tests/public/map-editor.test.ts` 加 null 往返三条（normalize 保留、serialize 输出 `"maxTurns": null`、validate 接受 null 且仍拒绝缺失与 `0`）；`tests/public/score-panel.test.ts` 把四个客户端都纳入 `maxTurnsLabel` 循环并钉住 `∞` 文案；`tests/algorithms/{threat,field,verdict}.test.ts` 各加一条决策等价测试（同一场景下 `maxTurns: null` 与极大有限上限**同解**、与 `15` **不同解**），三个测试 helper 里的 `options.maxTurns ?? 15` 同步改成 `=== undefined` 判断——否则测试自己就把 `null` 吃成了 15。四道关键防线做过变异验证（分别撤掉引擎 null 守卫、store 兜底、map-editor normalize 特判、把 bot 改回 `?? 15`），每次都只有对应用例失败、不误伤其他用例。
- **端到端实测（whirlpool）**：`GET /api/maps` 收录 `whirlpool` 且 `preview.maxTurns: null`；开局 `adjudication.maxTurns` 为 `null`，跳到第 17 回合仍 `phase:"active"`、16 条 `round_end`、0 条 `game_over`；`POST /api/games/:id/force-adjudicate` 返回 `forced_adjudication_draw`；浏览器实测观战页回合角标 `16/∞`、大厅地图卡片 `⏱ ∞ 最大回合数`、地图编辑器勾选后导出 JSON 含 `"maxTurns": null` 且再导入复选框保持勾选。有限图回归：`default` 等 10 张图打满各自上限照常 `turn_limit_score|draw`。
- **v3.3.0 结项读数**：对 v3.1.1 46.6%（榜单口径 41.7%）、对 v3.0.3 53.6%（48.6%）、算法三场景 41%/48%/53%，全图 `default` / `breach` / `desert` 三张静态图 **0%**（验收一票否决）、`danger-close` 96/96，能力序 **v3.1.1 > v3.3.0 > v3.0.3**，判定未通过验收并结项。两条硬结论：① arena 榜单上「对算法 16.5%」是 7 图聚合假象——同一把尺子放到随机图，v3.1.1 对同批算法是 41%/45%/64%，静态图（desert 17% / breach 33%）拉低了总数，即「静态图崩塌」与「对算法弱」是同一个病（训练分布覆盖不足）；② S3 消融（算法 40% + lr 8e-05）第四次复现「收敛后继续训练 = 退化」，同步骤对照自 11.6M 起两条轨迹分叉并单调拉开。
- **服务器实测（pai-dsw a10，8c/28g/24g）**：瓶颈是 Xeon 8369B 的 vcpu 单核性能（整机 CPU 仅 35%），8 环境稳态 48fps；据此修正预算为 s1 8M + s2 4M 累计 12M 帧。
- **本次收口验证**：`npm run build` 通过；`npm run check-version` 3.5.5 全部引用一致；`npm test` 62 文件 / 588 用例全绿（含新增的评估链路缺件 501 用例，与无回合上限一并收口）；CI 在 `docker build` 之后新增**容器启动冒烟**（`docker run` + 轮询 `/readyz` 必须返回 `{"status":"ready"}`）——上面那条镜像漏件正是「构建全绿但容器起不来」的形态，只有真把容器起来才能钉住。
- **竞技场脚本冒烟测试不再依赖本机 `rl/models/`，CI 恢复绿**：3.5.4 引入的 3 个 spawn 真脚本用例（`generateArenaStats` / `generateArenaLeaderboard` / `expireArenaModels`）以仓库根为 cwd 走默认模型目录，而 `rl/models/` 是 gitignored 的本机产物，CI 全新检出上不存在——表现为「无法读取模型目录」或注册表缺模型条目（`reading 'status'` TypeError），CI 自 3.5.4 起连续红。两个生成脚本的 main() 补 `--models-dir` 参数（`expireArenaModels.mjs` 原本就有），三个用例改为自建临时模型目录传参；本地把 `rl/models` 暂时改名模拟干净检出，3 文件 31 用例全过、恢复后 63 文件 / 601 用例全绿。


## 3.5.4

### 新增

- **Verdict 裁决线算法（内置算法 AI 第 6 个）**：新增 `algorithms/builtin/verdict.mjs`，把前向打分换成**反向规划**——先回答"这局我用哪条线赢"，再从那个终局倒推回本回合每个单位该干什么。三步：①**裁决账本**，引擎终局裁决分（`src/engine/engine.ts` `scorePlayer`）是可解析的，每个动作都折算成"能改变多少裁决分"，攻击/占点/治疗/移动/部署第一次在同一个货币里可比（`default` 图直接读出：游侠一炮打总部 190 分 vs 打步兵 21.6 分，差 9 倍；一个中立据点 90 分 = 击杀一个满血步兵；部署一个步兵净赚 45 分；权重随地图走，`danger-close` 的 20/1/30/1/0 会自动读出另一套结论）；②**三条裁决线**——斩首（总部归零即胜）/ 磨平（打不光就换总分）/ 裁定（守住分差到期末）；③**反向排程**：从"敌方总部归零"逐回合倒推一个微缩攻城战（行动点先供赶路、再给到位单位开火，单发高的先吃行动点），得到攻城回合数 `killRound`，`slack = 剩余回合 − killRound` 就是 tempo 预算，直接决定全军风险姿态（≥3 储备 / 0–2 压上 / 打不光 磨平换分 / 敌方排程 ≤3 回合 全线回防）。同一条排程反过来跑敌方 = **敌人的斩首线**，压力在丢失胜势**之前**就被看见。排程按"路上要穿过几格敌方打击区"折算抵达概率（`STEP_SURVIVAL^危险步数`），不是无条件上界。
- **tempo 量纲的第一版可用答案**：`ALGORITHMS_NOTES` 的「未来方向」第 8 条点名的共同短板（threat 输 danger-close 18%、field 输 multiplayer-ring 7%）在 verdict 里被拆成两个可算的量——**行动点预算建进攻程排程**（赶路与开火争抢同一份行动点，1 AP/回合的图上排程自己算出"赶路都不够"），**交换阈值不再手工配常数**（"打击分 − 原地承伤 × 姿态系数"，进攻姿态折 0.65、储备姿态折 1.35）。实测两个老短板同时补上：`danger-close` 80%（threat 18%）、`multiplayer-ring` 100%（field 7%）。
- **定位**：实现日期 2026-09-18；注册链路 `registry.mjs`（`verdict` + `v1` 展示元数据）、前端 `play.html` / `play-m.html` 下拉（`algo_verdict`；后端 `ALGORITHM_BOTS` 由注册表自动生成，未改 `bots.ts`）；档案 `algorithms/docs/algorithms/verdict.md`（含**十个必须守住的约束**与两套种子基的完整性能表）。
- **Agent 简写对照表**：`records/` 复盘文件名与对局玩家名里的 Agent 简写（`tg_0155_rank01_QD@qwen3.8Flash.md` 的 `QD`、玩家名 `seed2.1pro0915-TC` 的 `TC`）此前只能靠记忆分辨。新增唯一对照源 `AGENT_NAMES`（`script/generateStats.mjs`）：`PI`=pi、`OMP`=oh my pi、`DSH`=DeepSeek Harness、`QD`=qoder、`QW`=QoderWork、`TW`=TraeWork、`TC`=TraeCode、`CP`=CatPaw、`WB`=workbuddy、`ZC`=zcode、`CC`=ClaudeCode、`CX`=codex；`KNOWN_AGENTS` 改为由它派生，并因此补齐 `TC`/`TW`/`DSH` 三个此前不认识的简写（`seed2.1pro0915-TC`、`Dsv4Flash0731-DSH` 等玩家名从 UNKNOWN/独立模型名正确归并）。统计看板 Agent 榜单列展示「简写 + 全名」（`stats.json` 新增顶层 `agentNames`）；README「Agent 简写对照」节给出人读对照表。
- **AI 竞技场「模型过期」（expired）机制与过期流程**：竞技场参与者已达 24 个，每训出一代新模型都要跟全部旧模型互打一轮，评估时长被已经沉底的「陪跑」模型主导。为此在「在役」与「作废」之间引入第三态 **过期**：过期模型的 zip **仍留在 `rl/models/`**（不像作废那样物理归档）、**历史对局继续进 Bradley-Terry 评分池照常计分**（所以它的分数是跟着池子一起漂移的，不是冻结在过期那一刻），但**不再参与新一轮评估**、前端默认隐藏、玩家大厅「添加 AI」也不可选。榜单数据因此保持连续——过期 3 个模型不会让其余参与者的评分发生跳变。单一事实来源是新增的 `arena/model-status.json`（按版本登记 `expiredAt` / `reason` / `evidence`），读取模块 `script/modelStatus.mjs`（类型声明 `script/modelStatus.d.mts`）同时供 JS 脚本、服务端 TS 与 Python 编排器使用，任何一处都不再另写版本名单；结构非法一律抛错，不静默降级（否则过期模型会悄悄回到评估池）。**过期流程**落在新增的 `script/expireArenaModels.mjs`（npm 脚本 `arena-expire`）：`--analyze` 按「每张地图都排在该图池子后半段、且没有任何一张图挤进该图前 25%」判定「全图倒数」（某一两张图特别优秀的偏科模型不算过期，且会列出淘汰原因），打印逐图名次表与候选；`--expire v2.3.2,v2.6.0,v2.5.0 --reason "…"` 写登记表并打印回填 checklist；另有 `--restore` 回滚与 `--list` 查看。首批过期 **v2.3.2@340K / v2.6.0@3.6M / v2.5.0@2M** —— 三者同时是全局评分最低的三个模型（1237 / 1318 / 1328），逐图名次分别为 21/15/21/21/21/19/21、20/20/19/18/19/21/18、18/18/20/12/20/20/20，均无突出图；综合评分榜从 23 行收敛到 **20 行**（与「过期模型不评估后其余模型的评分会不会被拖低」的疑问一并做了模拟验证：过期模型与它历史上输过的在役模型之间每对 168 局直接对战把相对强弱钉死，池子扩容只会让两边同时下移，连续加入 3 代新模型后两者差距稳定在 22~32 分、不会倒挂）。

### 变更

- **过期模型在评估链路里被剔除**：`rl/evaluation/round_robin.py` 的 `discover_models` 新增过期分组并在启动日志里单独打印（`--models` 显式点名仍可把过期模型拉回对手池，供审计/复现，点名优先于过期排除）；`src/api/bots.ts` 的 `refreshRlModels()` 过滤掉过期版本——大厅「添加 AI」与竞技场评估控制台都由它供数，一处过滤即可覆盖两处前端（实测 `/api/rl/models` 从 19 个降到 16 个，`README` 无变化）。
- **榜单与统计脚本支持 expired 状态**：`generateArenaLeaderboard.mjs` / `generateArenaStats.mjs` 给过期模型打 `status='expired'` 并带 `expiredAt`/`expiredReason`；两者都**不**跳过注册、**不**丢弃对局（这正是与作废的差别），只在产物里新增 `expired` 归档段（含当前评分、池内名次、留存对局）与 `source.expiredMatchesKept` 计数（当前 10296 局）。
- **竞技场前端默认隐藏过期模型**：`public/arena.js` 新增 `expired` 状态样式与「显示已过期」开关（综合评分榜筛选区），过期行默认不进评分榜、对位矩阵与详情；`public/arena-stats.js` 的「每模型玩法画像」与「参与者档案」各带一个共享同一状态的开关；`public/arena.html` 在档案页新增「已过期模型」归档表（文件 / 版本 / 过期日期 / 当前评分 / 留存对局 / 过期原因），并用琥珀色 `st-expired` 与作废的红色 `st-bad` 区分。
- `package.json`：新增 `arena-expire` 脚本（`node script/expireArenaModels.mjs`）。
- **`algorithms/docs/ALGORITHMS_NOTES.md`**：算法清单新增 verdict 行（反向规划/期限排程，对 greedy 95.7%）；性能对比新增「vs greedy（verdict：各图 30 局，两套种子基）」与「vs 其他算法（各 7 图 ×30 局）」两节；三方相克小节从"threat vs field"扩到三家（新增 forge 上 threat 反打 verdict 10:20）；「未来方向」第 8 条 tempo 量纲标注为第一版已落地，并留下未算完的部分（forge 短图需要的是**兑现率**量纲，不是再配一个系数）。
- **`algorithms/builtin/README.md`**：可用算法列表新增 verdict 一行。
- **`algorithms/docs/RELEASE_NOTES.md`**：新增 3.5.4 小节，含十处结构性约束的开发记录与完整性能表。

### 修复

- **过期登记表审查收口（三处）**：① 错误处理口径统一并写实——`rl/evaluation/round_robin.py` 的 `load_expired_versions` 从「损坏只警告、降级为无过期」改为**结构非法报错退出**（损坏名单会把过期模型悄悄拉回对手池陪跑，正是本机制要省掉的开销；文件缺失仍按「无过期」），并把「JS 脚本与评估 fail-fast、仅 `src/api/bots.ts` 允许降级+告警」的两种立场写进 `script/modelStatus.mjs` 头注、`arena/model-status.json` note 与 `MODELS_NOTES`（原先「一律抛错不静默降级」的表述与 bots.ts 实际行为矛盾）；② 过期与作废**互斥显式化**——`--expire` 拒绝登记 `MODEL_STATUS_BY_VERSION` 里的已作废版本（原先仅靠「作废 zip 不在 rl/models/ 下」巧合兜底），`generateArenaLeaderboard.mjs` 新增导出断言 `assertExpiredRetiredDisjoint` 启动时兜底手工编辑的登记表（此前同一版本双登记会显示「已过期」但对局被按作废整局丢弃，语义互相抵消）；③ Python 侧校验逐条对齐 JS `parseModelStatus`（版本格式、file 版本段一致、重复登记、`expiredAt`、`reason` 非空），新增跨语言契约测试 `tests/rl/test_model_status_contract.py`（14 用例：同一份 fixture 钉死两侧接受/拒绝一致、缺失=无过期、版本正则口径一致、仓库真实登记表双侧一致）。验证：`npm run build` 通过、`npm test` 全量 61 文件 / 566 用例全绿（JS 侧新增 4 用例：`--expire` 拒登作废版本、缺 zip 仍按原路径报错、互斥断言、缺失登记表返回空名单）、`pytest tests/rl/test_model_status_contract.py` 14 passed、`round_robin.py --dry-run` 冒烟正常（过期 3 个照常剔除）。
- **过期登记表契约补漏（Python 侧正则 `$` → `\Z`）**：审查发现 `round_robin.py` 的版本/日期校验用 `$` 结尾，会放过尾部带换行的 `version`/`expiredAt`（JS `parseModelStatus` 拒绝，两侧行为分叉）——且带换行的版本号入字典后匹配不上 `discover_models` 提取的版本段，过期模型会**静默回池陪跑**，正是收口要堵的事故。两处正则改用 `\Z` 并补 2 个尾部换行 fixture（契约测试 14 → 16 用例）。验证：`pytest tests/rl/test_model_status_contract.py` 16 passed、`round_robin.py --dry-run` 冒烟正常。
- **作废名单归位 `modelStatus.mjs` + 登记表字符串字段严格类型**：① `MODEL_STATUS_BY_VERSION` / `RETIRED_VERSIONS` / `assertExpiredRetiredDisjoint` 从 `generateArenaLeaderboard.mjs` 迁入 `script/modelStatus.mjs`（过期与作废两份名单自此同住唯一事实来源），`expireArenaModels.mjs` / `generateArenaStats.mjs` 改从它导入——`expireArenaModels` 不再为取一个常量拉入榜单重模块，消除其 import 期读默认登记表、跑互斥断言的副作用（`--status-file` 指定备用登记表时不再被默认登记表的状态劫持，双登记时 `--restore` 也不再被锁死）；② 两侧解析对 `version` / `file` / `expiredAt` / `reason` 一律要求 JSON 字符串、不做 `String()`/`str()` 归一（原先 JS 会把 `version: ["v2.3.2"]`、`reason: 0` 归一成看似合法的内容放行而 Python 拒绝，两侧行为分叉；登记表是手工维护名单，类型错误应 fail-fast），契约测试补 3 个非字符串 fixture（16 → 19 用例），`modelStatus.test.ts` 同步补 2 条类型断言。验证：`npm run build` 通过、`npm test` 全量 61 文件 / 566 用例全绿、`pytest tests/rl/test_model_status_contract.py` 19 passed、`round_robin.py --dry-run` 冒烟正常。
- **补 `generateArenaLeaderboard.mjs` 漏 import 的 `MODEL_STATUS_BY_VERSION`**：迁移常量时漏改了榜单脚本 payload 组装处的裸引用（import 未携带该名字），`npm run arena-leaderboard` 一跑 main() 即 ReferenceError——现有单测只直接调用导出函数、不执行 main()，全绿属误报；已补 import。榜单/统计两脚本各新增**端到端冒烟测试**（spawn 真脚本跑 2 局 fixture：v2.2.0 走 `MODEL_STATUS_BY_VERSION` 查表 legacy 分支、v2.3.2 走 expired 分支、注册算法 builtin 分支），统计侧 `--leaderboard` 指向空路径保持隔离，堵住「只测导出函数、不跑 main」的盲区。验证：两脚本小 fixture 端到端跑通、`npm test` 全量 61 文件 / 568 用例全绿（新增 2 用例）。
- **tg_0121 模型名更正为 `GLM5.3Flash`**：该局（2026-08-22，PI 对 WB）模型的对外命名有误，实为 **GLM5.3Flash**。直接更正档案本身——回放 JSON 玩家名、复盘 MD 文件名与正文统一为 `GLM5.3Flash` / `glm5.3flash`，统计看板与娱乐数据已重新生成并归并到 `glm5.3flash` 名下。
- **`DeepseekV4Pro` 并入 `DeepseekV4ProPreview`**：两者确认为同一模型，档案统一为 Preview 命名——tg_0082 复盘 MD 更名 `OMP@DeepseekV4Pro` → `OMP@DeepseekV4ProPreview`（玩家名、对手视角引用、`tg_0083` 的跨局对照引用同步更正），`MODEL_ALIASES` 中 `deepseekv4pro` 指向改为 `DeepseekV4ProPreview`，统计看板与娱乐数据已重新生成归并。

### 测试与验证

- 新增测试两份：`tests/algorithms/verdict.test.ts`（12 场景：裁决账本优先级、稳杀集火、斩首收束、**排程单位一步只推进一格也不提前交回合**、磨平线交换裁决、紧急回防、治疗、部署、被全歼仍补员、行动点门控、已移动单位不得再移动、拆墙正反例）与 `tests/algorithms/verdict-selfplay.test.ts`（default/breach/desert/dual-lanes/danger-close/multiplayer-ring/随机地图整局**零非法动作**、对局正常结束、开局无兵时也会补员）；`npx vitest run tests/algorithms/` 6 文件 / 71 用例全绿。
- 强度标定（`script/algorithm-arena.mjs`，headless 自博弈、逐局交替先手、每图 30 局）：**vs greedy 7 图合计 201:9（95.7%）**，两套种子基（1000 / 3000）给出**完全相同**的合计；vs threat 161:49（76.7%）、vs field 186:24（88.6%）、vs random 24:0；8 张图（含随机地图与 4 人 four-corners）**零非法动作**。`STEP_SURVIVAL` 一维扫描 0.72/0.62/0.55/0.45/0.35 → 89.0/92.4/**95.7**/回落/回落。4 人局 four-corners 20 局仅 2/20 席位局（未标定，见档案已知限制）。
- 链路验证：`npm run build` 通过；`npm run check-version` 校验 3.5.4 全部引用一致；`GET /api/algorithms` 返回 6 个算法（含 `algo_verdict` 裁决线算法）；冒烟 `node script/test-algorithm-bots.mjs algo_verdict algo_random` 实跑 HTTP 对局，10 回合完赛、verdict 席位获胜。
- **过期机制链路验证**：`npx tsc --noEmit` 退出码 0（`script/modelStatus.d.mts` 供 `src/api/bots.ts` 消费，项目 `allowJs` 关闭，TS 侧只认类型声明）。新增 `tests/script/modelStatus.test.ts`（7 用例：登记表合法解析与索引；缺 `version`／`file` 与版本不匹配／非 ISO `expiredAt`／空 `reason` **一律抛错**，验证「不静默降级」）与 `tests/script/expireArenaModels.test.ts`（5 用例：逐图名次与候选判定——每图都沉底才算候选、偏科模型被排除并给出原因、已过期模型不重复入候选、`--expire`/`--restore` 往返）；`tests/script/generateArenaLeaderboard.test.ts` 新增「过期模型与作废的区别」一组（过期模型仍进 registry、对局仍进评分池、只打 `status='expired'`；作废则对局整体丢弃）。`tests/script` + `tests/public` + `tests/api` 三目录 38 文件 / 301 用例全绿（含 `tests/api/bots.test.ts` 16 用例，覆盖 `/api/rl/models` 的过期过滤），全量结果见下条。
- 产物重算与前端复核：重跑 `arena-leaderboard` + `arena-stats` 无新增告警——registry 25 条（15 legacy + 1 recommended + 6 builtin + 3 expired），评分池 23 个参与者、**可见榜 20 行**，`source.expiredMatchesKept` = 10296 局、`expiredModelCount` = 3，过期归档段带 `rating` / 池内 `rank` / `keptMatches`（1237/22、1318/21、1328/20）。`GET /api/rl/models` 返回 16 个模型（19 − v1.0.0 − 3 过期）⇒ 大厅「添加 AI」与评估控制台下拉都不再出现过期模型；`round_robin.py --dry-run` 启动日志打印「已过期 3 个」并只纳入 15 个。浏览器实测：默认榜单 20 行，勾选「显示已过期」后 23 行且过期行带琥珀色「已过期」标签，档案页「已过期模型」归档表 3 行。
- **`npm test` 全量通过**：61 个文件 / 562 个用例全绿（exit 0）。3.5.4 开发期曾出现 13 个失败用例，全部来自工作区中未提交的在建文件（`tests/script/deepStats.test.ts`、`tests/public/stats-entertainment-render.test.ts` 依赖的 `script/lib/deepMetrics.mjs` 尚未导出 `buildWeekday`/`buildNemesis` 等），与本次改动无关（改动前后失败数一致，均为 13）；这些依赖随后补齐，发布前复跑已无失败。


## 3.5.3

### 新增

- **AI 竞技场（Arena）模块**：排行榜与评估控制台从「RL 模型」单一域升级为 **RL 模型 × 内置算法 AI 的混合评估模块**，同一 Bradley-Terry 池内直接跨类型比较（"threat 相当于哪个模型版本"从此有量化答案）。落地形态：页面 `/leaderboard.html` → `/arena.html`（标题「AI 竞技场」，页签 排行榜/玩法统计/参与者档案/评估控制台），榜单表格与对位矩阵带「模型/算法」徽标与类型筛选器，未参评的算法按 0 局进入档案。命名空间统一：后端 `src/api/arenaEval.ts`（路由 `/api/arena/eval/*`、`/api/arena/leaderboard/regenerate`，新增 `GET /api/arena/participants` 混合清单）、评分脚本 `script/generateArenaLeaderboard.mjs` 与 `script/generateArenaStats.mjs`（npm 脚本 `arena-leaderboard` / `arena-stats`，`stats-all` 链同步）、产物 `public/data/arena-leaderboard.json` / `arena-stats.json`、对战数据目录 `rl/leaderboard/` → `arena/`（`matches.jsonl` 迁移入 git，`details/` 仍 gitignored，deploy 排除表与 `.gitignore` 同步）。
- **算法 AI 进程内对战通道**：`rl/training/local-worker.ts` 新增 `{"cmd":"decide","owner","algorithm"}` 命令——经 `algorithms/registry.mjs` 动态加载内置算法，用与线上 REST 状态同形的快照（剥离 tokens/hostToken/rngState）调 `decide(state, utils)`，每次返回一个动作或 `endTurn`（null 语义与 `algorithms/lib/interfaces.mjs` 适配器一致；playTurn 型接口显式拒绝）。worker 快照顺带对齐线上序列化：`rngState` 不再外泄。
- **混合循环赛**：`rl/evaluation/evaluate_cross.py` 新增 `--player-a/--player-b`（规格 = 模型 zip 路径或 `algo:<注册名>[@<版本>]`；`--model-a/--model-b` 保留为模型别名），新增 `AlgorithmController` 与模型控制器同接口；算法动作若被引擎拒绝，按线上 runner 语义"结束该回合并记录 `failed`"，不中断整批。`rl/evaluation/round_robin.py` 覆盖模型×模型、模型×算法、算法×算法三类对：算法清单经 node 动态读 `algorithms/registry.mjs`（不再维护第二份名单），新增 `--algorithms <names|none>`；断点续跑/换座配对/种子盐协议不变（算法参与者 id 为 `algo_<注册名>@<版本>`，与既有模型 id 天然不碰撞）；纯算法批次不加载 torch/sb3（`evaluate_cross` 推理栈改为惰性导入），启动与单局耗时显著更低。matches.jsonl 明细 `meta.models[seat]` 新增 `kind`/`algorithm`/`version` 字段，摘要行 `players` 字段格式不变。
- **算法展示元数据单一来源**：`algorithms/registry.mjs` 新增 `ALGORITHM_META`（中文名/描述/当前版本）、`listAlgorithmInfo()`、`algorithmParticipantId()`（线上 bot type）、`algorithmVersionedId()`（竞技场参与者 id），并配 `registry.d.mts` 类型声明供 TS 侧消费；`src/api/bots.ts` 的 `ALGORITHM_BOTS` 改为从注册表生成（消除历史上出过不一致的双份清单）。
- **算法版本系统**：算法与模型一样会迭代改进，为此引入版本标注并贯穿竞技场全链路。`algorithms/registry.mjs` 的 `ALGORITHM_META` 每项新增 `version` 字段（当前算法均标 `v1`；未显式标注的算法视为 `v1`），新增 `algorithmVersion()` / `algorithmVersionedId()`；竞技场参与者 id 从 `algo_<注册名>` 升级为 `algo_<注册名>@<版本>`（如 `algo_threat@v1`），算法升版后历史对局仍归属旧版本 id、新对局记入新版本 id，与模型"每个 zip 一个版本一个参与者"的口径对齐；round_robin/evaluate_cross 的算法规格相应支持 `algo:<注册名>@<版本>`（round_robin 总是从注册表带当前版本，对局明细 `meta.models[seat].version` 记 `算法 <名>@<版本>`）；两份 JSON 的算法条目新增 `version` 字段，`/arena.html` 详情面板与参与者档案算法卡片展示版本。历史 matches.jsonl 尚无算法对局，id 口径切换零迁移；线上算法 bot（`algo_greedy`）与评估控制台规格（`algo:<注册名>`）保持不带版本——它们永远指向当前实现。
- **Field 势场算法（内置算法 AI 第 5 个）**：新增 `algorithms/builtin/field.mjs`，把棋盘建成"敌军斥力井 + 据点引力井 + 波前距离场"的叠加势场，单位沿势能梯度流动。机制：斥力井以敌军"BFS 可达格 ∪ 原地"为核心、按射程环展开并向外 `0.5^环距` 衰减（半径外势为 0，每格承伤按 `actionsPerTurn` 截断且**按敌军去重**）；据点井深按剩余回合期望收入计价、**周围 2 格内每多一个己方 canCapture 友军井深 ×0.6**（认领衰减 → 多单位自动分头抢点），己方据点另有驻军轻锚；推进势用**波前距离场**（真实绕行步距）取代直线距离，直接消掉人工势场的经典局部极小值（纯直线在 breach 图 37% vs 波前 57%）；斥力环数与据点井半径按战场尺度自适应（半径 ≤6 的小图 1 环/4 格，大图 2 环/5 格）。涌现行为：远程单位自发停在射程外沿（距 5 格 → 落到距 3 格）、打完自动撤出敌方打击范围、兵力分头抢点而非挤向同一点。实测（`script/algorithm-arena.mjs`，逐局交替先手）：**vs greedy 7 图 ×30 局 135:75（64.3%）**、vs random 24:0、vs threat 12:18（default）。强度由行动点预算决定——danger-close（每回合 1 行动点）29:1（97%，threat 同口径仅 18%）为最强项，multiplayer-ring（7 行动点）2:28（7%）为已知短板（304 个回合里 280 次带着剩余行动点交回合）。注册链路：`registry.mjs` + 前端两处下拉（`algo_field`；`bots.ts` 由注册表自动生成）；档案 `algorithms/docs/algorithms/field.md`。
  - 开发期三处结构性 bug 与一条计费去重（均由单元测试/对拍定位，详见 `algorithms/docs/RELEASE_NOTES.md`）：反击风险误用"势能值 vs 血量"比较导致贴脸从不还手（初版 30 局 0 胜）、机会火力选完落点才补减导致单位停在射程外、孤军 cohesion 为 `Infinity` 导致只剩一个单位时不移动、同一敌军在斥力井中被重复计费（41 点承伤放大到 205）。
- **排行榜展示名采用交付断点口径**：全量核验 17 个交付 zip 的 `num_timesteps`，发现 8 个模型展示名虚标——文件名末段是训练目标/终点，zip 内实为评估 best 断点（v2.3.1@800K 实为 7 万步、v3.0.0@3M 实为 5 万步等）。`generateArenaLeaderboard.mjs` 新增 `MODEL_DELIVERED_STEPS` 覆盖表（与 `rl/docs/MODELS_NOTES.md`「文件名步数与交付断点」对照表互为镜像，两处人工同步），`shortName` 优先按交付断点生成展示名：v2.3.1@800K→@70K、v2.3.2@800K→@340K、v2.3.3@2M→@770K、v2.6.0@4M→@3.6M、v2.8.0@6M→@4.7M、v3.0.0@3M→@50K、v3.1.0@1.5M→@100K、v3.1.1@10.9M→@8.8M；两份 JSON 参与者条目新增 `deliveredSteps` 字段，`/arena.html` 详情面板区分「交付 best 与文件名训练目标」，`arena-stats.js` 的「交付步数」改按交付断点展示。`STATUS_NOTES` 新增 v2.3.2 条目（交付 34 万步 best、交付期评估早于 `--swap-sides` 座位 bug 修复，历史 7:1 属小样本噪声），档案页可见。

### 变更

- **文档修正（rl/docs，竞技场大样本复核后续）**：`MODELS_NOTES.md` 状态总表修正三行小样本过时结论——v2.3.1 行「被 v2.3.2 1:7 压制」与复核方向相反（竞技场 168 局大样本 v2.3.1 对 v2.3.2 **149:19**），v2.3.2/v2.3.3 行的 8 局互打小样本补注竞技场大样本（对 v2.3.3 79:89 持平、对 v2.4.0 73:95）；新增「文件名步数与交付断点」对照小节；补 v3.1.0 缺失的状态总表行（此前仅 RELEASE_NOTES 有记录，统计页报 without notes）；作废小节中已删除的 `generateRlLeaderboard.mjs` 引用改为现行 `generateArenaLeaderboard.mjs`。v2.3.2 档案新增「竞技场复测（2026-09-16）」节（全榜垫底 17/17、计分胜率 19.7%、静态图 11%~24% vs 随机图 38%、default 对 v2.0.0 0:8 对照实验与模板化开局行为缺陷、三条根因），一句话总结同步修正；v2.3.3 档案一句话总结同步大样本数据。

### 修复

- 修复镜像构建失败：`src/api/{bots,arenaEval}.ts` 对 `algorithms/registry.mjs` 的构建期 import 依赖 Dockerfile build 阶段携带 `algorithms/`（含类型声明 `registry.d.mts`），此前该目录只在 runtime 阶段 COPY，容器内 `tsc` 报 TS2307 模块解析失败、CI 的 docker build 步骤红灯；已补入 build 阶段，本地隐藏/恢复该目录精确复现并验证。
- 修复 `generateArenaStats.mjs` 的 `parseModelsNotes` 主表定位：原先按「非作废小节即主表」解析，MODELS_NOTES 新增「文件名步数与交付断点」对照表后，其 3 列行被误判并刷「主表行列数不足」警告；改为按「## 模型状态总表」小节定位主表，其余小节含模型文件名的表格（如交付断点对照表）静默跳过。

### 移除

- 旧命名整体退役：`/api/rl/eval/*` 与 `/api/rl/leaderboard/regenerate` 路由（前端是唯一消费方，统一切到 `/api/arena/*`；`/api/rl/models` 仍被线上"添加 AI"使用，保留）、`public/leaderboard.html/js` 与 `public/rl-stats.js`、`script/generateRl*.mjs`、npm 脚本 `rl-leaderboard`/`rl-stats`、产物 `public/data/rl-leaderboard.json`/`rl-stats.json`、数据目录 `rl/leaderboard/`。旧 `matches.jsonl` 历史数据无需迁移（模型 id 不带 `algo_` 前缀即按 kind=model 处理）。

### 测试与验证

- `npm run build && npm test` 通过（55 个测试文件 / 496 个用例）；`npm run check-version` 校验 3.5.3 全部引用一致。
- 竞技场链路实测：worker decide 通道单测（threat/greedy/random 整回合动作全部被引擎接受、null→endTurn、未知算法报错）；`round_robin.py --dry-run` 三类配对（模型×模型/模型×算法/算法×算法）齐全；实跑纯算法批 2 局（0.9 局/s，未加载 torch）与模型×算法 2 局（含换座配对，双方各胜一局）；`/api/arena/eval/start` 混合 participants 经 dry-run 正确翻译为 `--models v3.1.1 --algorithms threat,greedy`；`/arena.html` 浏览器验证：算法行徽标与未参评展示、类型筛选、详情面板、控制台算法分组默认勾选、参与者档案算法卡片均正常。
- 算法 AI 进榜跑批已完成：`round_robin.py --jobs 4` 全量 455 批（算法×模型 17×4 对、算法×算法 6 对 × 7 图 × 24 局）新增 10920 局、0 失败批（1h18m，2.3 局/s），断点续跑在两次中断后正确跳过已跑局数；历史模型数据无需迁移。**结果：三个规则算法包揽前三**——威胁感知算法 1860±38（86.1% 胜率）、贪心算法 1833±34、蒙特卡洛树搜索 1704±25，最强的 RL 模型 v3.0.4@8.4M 仅列第 4（1663±22），随机算法如预期垫底（759）；每参与者 3360 局大样本，"规则算法在当前 RL 模型池中仍占优"首次有了量化答案。
- 展示名修正与文档复核链路：zip `num_timesteps` 与文件名步数全量比对（17 个模型，8 个差 ≥10 万步入覆盖表，其余在 rollout 边界/舍入噪声内）；竞技场 head-to-head 大样本核对（`arena/matches.jsonl` 每对 168 局）；`npm run arena-leaderboard` / `arena-stats` 重新生成两份 JSON 警告清零，抽查 v2.3.2 `short`/`deliveredSteps`/`statusNote` 与 v3.1.0 档案挂接正确；`npm run build && npm test` 通过（55 个测试文件 / 497 个用例，新增「主表外小节表格不参与档案匹配」用例，两个内联夹具补「模型状态总表」标题适配主表定位契约）。
- 算法版本系统链路：`round_robin.py --dry-run --algorithms threat,greedy` 参评算法显示 `greedy@v1, threat@v1`、35 个批次的配对 id 均带版本；实跑 `evaluate_cross.py --player-a algo:greedy@v1 --player-b algo:threat@v1` 1 局，摘要行 `players` 记 `algo_greedy@v1`/`algo_threat@v1`；`npm run arena-leaderboard` / `arena-stats` 重新生成两份 JSON（算法条目 id 带版本并新增 `version` 字段，模型条目不受影响）；`npm run build && npm test` 通过（55 个测试文件 / 498 个用例，新增「不带版本的旧式算法 id 不在注册表中」用例，算法混池/档案用例改按 `algo_<name>@v1` 断言）。
- 版本化算法跑批与页面复核：全量跑批 10920 局的对局记录全部以 `algo_<名>@v1` 落盘；两份 JSON 重新生成警告清零（35280 计分局 / 22 档案）；`/arena.html` 浏览器验证排行榜「版本」列、详情面板（标题带 `algo_threat@v1`、注册名无版本后缀）、参与者档案算法卡片（评分 1860 / 胜率 86.1% / 版本 v1）均正确。

## 3.5.2

### 变更

- **修复 agent 对局开局丢失玩家秘钥导致席位作废的问题**（`skill/SKILL.md`）：create/join 响应是服务端唯一一次下发 token 的时机——此后所有读状态接口都剥离 `tokens`/`hostToken`（`src/api/auth.ts` 的 `sanitizeGameForResponse`），开局后重 join 返回 `game_already_started`，lobby 阶段重 join 会新发席位新 token 而非恢复原席位，且无任何找回接口。原 skill 既无强制保存步骤，"Prefer not saving at all" 还在反向劝阻，叠加 shell 变量跨命令不存活，agent 开局经常不保存秘钥、后续操作 401 卡死。现新增 `Player token (mandatory)` 章节：create/join 成功后第一件事将 token 落盘到 `$SCRATCH/token.txt`（参赛 host 同时保存 `host.txt`），给出 jq 提取命令与 node 兜底写法（Windows Git Bash 通常无 jq），并用空文件判定错误响应；`wait-turn.mjs` 与后续所有调用的示例统一改为 `--token "$(cat "$SCRATCH/token.txt")"` 从文件回读；"Prefer not saving at all" 与 "never print tokens" 两条规则均注明 token 落盘豁免。`.pi`/`.qoder` 下的 skill 拷贝已同步（`.pi` 此前停留在 3.4.9，一并以 `skill/` 全量覆盖）。
- `AGENTS.md` 补充 Windows `/tmp` 路径陷阱约束：Git Bash 的 `/tmp` 实际指向 `AppData\Local\Temp`，而 node 把 `/tmp/x` 解析为 `C:\tmp\x`（旧会话残留处），`curl > /tmp/a.json` 后用 node 读取会拿到陈旧数据、表象是服务端状态交替。要求状态快照用 `curl | node` 管道直读；确需落盘时写 `temp/` 相对路径或 `C:/` 绝对路径，并在读回前校验 gameId。

### 测试与验证

- `npm run build && npm test` 通过（55 个测试文件 / 481 个用例）；`npm run check-version` 校验 3.5.2 全部引用一致。
- token 提取命令实测：jq 语义复核无误（`.player.token // empty` 对错误响应得空文件）；node 兜底单行在正确响应下提取 token、错误响应下得空文件，`$(cat …)` 剥离尾部换行。

## 3.5.1

### 新增

- **Threat 威胁感知算法**：新增效用 AI `algorithms/builtin/threat.mjs`。核心机制：为每个存活敌军构建两级威胁图（原地射程环权重 0.85 / 机动后覆盖权重 0.45），把攻击、治疗、移动、部署、爆破全部候选动作换算到统一效用尺度（1 点期望伤害 ≈ 6 效用）逐步选全局最优——攻击含斩杀奖励（稳杀全额、大概率 ×0.6）与反击风险（稳杀目标从威胁图中扣除），对敌方总部伤害项加压制系数；移动与原地比较增量，含抢点（收入按据点 kind 取实际值，接近回合上限附加裁定分 +80）、走位火力投射、连续化威胁惩罚 `min(0.8×单位价值, Σ前N次打击×0.8×残血疲劳)`——**落点承伤按 `actionsPerTurn` 截断**（再多也只算敌方本回合真能开火的次数），移出敌人当前打击范围即显著降罚，残血单位自动脱离贴脸位置；support 的走位目标改为最受伤友军/己方总部保持后排；爆破只拆"确实更接近目标"的墙；部署与战斗动作同尺度比较（`DEPLOY_UTILITY`）。单步决策 p50 0.25ms / p99 3.6ms（比 MCTS 快三个数量级：无搜索无模拟，威胁图一次构建后查表）。实测口径为 headless 引擎自博弈、逐局交替先手：**vs greedy 7 张标准地图 × 40 局 197:82（70.6%）**、vs 初版 31:9、vs mcts 14:6（mcts 未播种有批次波动）、vs random 24:0、随机地图 17:15；已知短板 `danger-close`（每回合 1 行动点）7:33，以及 3-4 人席位未标定（实测不优于 greedy）。与 MCTS 互为镜像互补——threat 有对手威胁建模但无回应链推演，MCTS 有推演但走位不看威胁。注册链路：`registry.mjs` / `src/api/bots.ts`（`algo_threat`）/ 前端两处下拉；档案 `algorithms/docs/algorithms/threat.md`。算法 AI 从 3 个扩展到 4 个（greedy / random / mcts / threat）。
  - **标定与踩坑（初版从未发布，故不单列修复条目）**：初版实测只有 41.1%、`breach` 图 0 胜 40 局，三处原因用竞技场逐条对照实验定位并修正——① 攻击/治疗/爆破未按行动点预算门控（20 局里 15 局返回 `action_limit_reached`，runner 遇错即作废整回合）；② 结束回合门槛 4 恰与"推进一格"的效用 4 碰磁，把还能推进的回合整局掐掉；③ 威胁惩罚 `THREAT_SCALE=2.2` 过高且对所有敌军线性求和，导致过度保守。另有两处判据随实测收紧：拆墙只要求"墙比脚下更接近目标"（旧判据还要求墙后是空地 → 隘口图永不拆墙），据点收入按 kind 取实际值（部分图的 `controlPointIncome` 配为 0）。修正后 70.6%。
- **MCTS 算法实现**：新增蒙特卡洛树搜索算法 `algorithms/builtin/mcts.mjs`。核心特性：UCB1 选择策略平衡探索与利用、每个决策 100 次模拟推演、最大深度 8 层、目标导向动作采样（移动取最贴近 `movementGoal` 的可达格，`canCapture` 单位对可达中立/敌方据点生成显式占领动作，采样未覆盖到可动单位时回退贪心移动避免提前结束回合）、部署决策由入口按补给/兵力状况先行判断、手工评估函数综合我方单位价值/据点/总部血量/敌方存活单位价值/敌方总部伤害与阵亡判定。决策耗时 0.5-1 秒，符合实时对战要求。实测对 random 全胜（12 局）、对 greedy 胜率 26.7%（30 局 8:22）：攻击/抢点/部署等宏观指标与 greedy 持平，差距在集火补刀效率，详见 `algorithms/docs/`。
- **算法竞技场**：新增 `script/algorithm-arena.mjs`，headless 自博弈评测工具——直接驱动引擎（不经 HTTP），逐局交替席位、审计每个动作是否被引擎接受（`--strict` 可作 CI 门禁）、输出裁定分项与决策耗时分位（p50/p95/p99），支持 `--players 2-8` 多席位与 `--map random` 随机图。本文档中 threat 的全部战绩（7 图 ×40 局等）均以该工具口径测得。
- **算法冒烟脚本**：新增 `script/test-algorithm-bots.mjs`，本地服务器运行时一键验证算法 bot 对局推进（默认 mcts vs random，可传参指定任意两个 `algo_*` 组合）。
- **算法注册与前端集成**：`algorithms/registry.mjs` 新增 `mcts` 注册；`src/api/bots.ts` 的 `ALGORITHM_BOTS` 新增 `algo_mcts` 配置；`public/play.html` 和 `public/play-m.html` 的"算法脚本"下拉菜单新增"蒙特卡洛树搜索（MCTS）"选项。算法 AI 从 2 个扩展到 3 个（greedy / random / mcts），用户可在前端直接选择。算法 AI 支持自定义玩家名：弹窗新增名称输入框，默认预填所选算法的中文名（类型切换时同步刷新），服务端 `/bots/algorithm` 接受可选 `name`（截断至 50 字符），缺省用算法中文名（`algo_mcts` 默认名为"蒙特卡洛树搜索"）；移动端 `play-m.html` 同步完整支持算法页签（页签切换、名称输入、确认添加）。
- **算法文档体系**：仿照 RL 文档结构创建完整算法文档 `algorithms/docs/`——`ALGORITHMS_NOTES.md` 算法开发笔记（系统概览、接口设计、工具函数、算法清单、性能对比、历史里程碑）；`RELEASE_NOTES.md` 版本发布记录（3.5.0/3.5.1 完整变更、性能测试、技术要点、已知限制）；`algorithms/greedy.md` / `mcts.md` / `random.md` 单算法详细档案（身份信息、原理详解、实现细节、性能表现、决策时间、使用方式、改进方向、一句话总结）。文档模板与 `rl/docs/models/*.md` 完全对齐，包含详细的性能数据、技术分析和使用指南。

### 变更

- 清理重复文档（根目录 IMPROVEMENTS.md），RL 训练规划迁至 `docs/`；勘误 3.5.0 验证记录（引擎复核确认双人局淘汰必判胜，"Winner: Draw" 为记录失真）。

### 修复

- 修复生产 Docker 镜像缺少 `algorithms/` 目录导致算法 AI 无法启动的问题。
- 修复 deploy 脚本误传 `dist-public/` 构建产物与 `temp/` 本地暂存目录的问题。
- 修复算法 runner 等待轮询无容错、瞬时网络错误导致进程退出的问题。
- 修复算法 API 客户端对非 JSON 响应抛裸 SyntaxError、掩盖真实状态码的问题。
- 修复 `ALLOWED_ORIGINS` 含空格时源匹配失败的问题。
- 修复非法 `LOG_LEVEL` 静默吞掉全部日志的问题。
- 修复大厅可加入多个同名 AI 座位、无法区分的问题（重名自动追加序号）。

- 修复 greedy / mcts / random 攻击、治疗、爆破、移动未做行动点预算门控的同类问题：引擎里每个单位每回合最多消耗 1 点行动（已激活的单位再动免费），此前这三个算法都可能在行动点耗尽后仍返回需耗点的动作，实测 greedy 约每局 1 次 `action_limit_reached`、mcts 与 random 亦然；runner 收到动作失败会 break 掉整个回合，等于白丢剩余行动点。修正后 headless 自博弈三方零非法动作，历史基线按新口径重测（mcts vs greedy 由 8:22 变为 5:15）。

## 3.5.0

### 新增

- **Vite 构建系统集成**：引入 Vite 5.4.21 作为前端构建工具（Phase 1：零破坏性接入，保持现有 IIFE 代码结构）。开发服务器启动时间从 15-30s 降至 274ms，生产构建体积减少 85%（2.3MB → 349KB），自动 gzip 压缩、Terser 压缩、sourcemap 生成。新增 `vite.config.ts` 配置多页应用架构（9 个 HTML 入口），开发模式下 Vite 代理 `/api`、`/data`、`/events` 到后端 3100 端口。npm 脚本新增 `dev:frontend`、`dev:all`、`build:frontend`、`build:all`、`preview`。所有 449 测试通过，生产就绪。Phase 2（IIFE → ES modules）留待后续迭代。
- **算法 AI 系统上线**：新增第三类 AI 玩家——纯规则/搜索算法编写的 JavaScript AI，与强化学习模型、LLM AI 并列，支持服务器自动管理。房主在"添加 AI"对话框的"算法脚本"标签中选择算法类型，服务器在开局时自动启动 Node.js 子进程运行算法，直至对局结束。
- **算法基础设施**：`algorithms/runner.mjs` 通用运行器（加载算法、轮询游戏状态、执行决策）；`algorithms/registry.mjs` 算法注册表（管理可用算法模块，支持外部扩展注册）；`algorithms/lib/api-client.mjs` REST API 客户端（封装游戏 API 调用，支持 429 限流自动重试）；`algorithms/lib/game-utils.mjs` 游戏工具函数库（六边形距离计算、A* 寻路、可达格子、目标评分、击杀判定等）；`algorithms/lib/interfaces.mjs` 算法接口适配器（支持策略接口与完整控制接口两种算法模式）。Windows 路径修复：`registry.mjs` 的动态 import 改用 `file://` URL 格式，解决 Windows 下 `C:\` 路径被误识别为协议的 ESM 加载错误。
- **内置算法**：`algorithms/builtin/greedy.mjs` 贪心算法（决策优先级：攻击可击杀目标 > 治疗受伤友军 > 爆破障碍 > 战略部署 > 向目标移动，早期优先侦察/步兵，多单位受伤时优先部署支援，第 6 回合后才考虑爆破）；`algorithms/builtin/random.mjs` 随机算法（从所有合法动作中随机选择，用于基准对比）；`algorithms/builtin/README.md` 算法开发指南（接口文档、工具函数说明、开发示例）。
- **服务器集成**：`src/api/bots.ts` 扩展 `POST /api/games/:id/bots/algorithm` 端点（房主通过 `X-Host-Token` 鉴权，请求体 `{ botType: 'algo_greedy' | 'algo_random' }` 指定算法类型）；服务器自动 spawn `node algorithms/runner.mjs` 子进程并传入游戏 ID、玩家 token、算法名称等参数；进程生命周期管理（stdout/stderr 日志转发、错误监控、退出清理、对局删除时终止进程）；算法 bot 注册表与强化学习 bot 并行管理，支持同时运行多种类型 AI。
- **前端界面**：`public/play.html` 与 `public/play.js` 修改——"添加 AI"对话框从 2 标签页（强化模型 / 对战提示词）扩展为 3 标签页（强化模型 / **算法脚本** / 对战提示词）；算法脚本标签提供下拉框选择算法类型（贪心算法 / 随机算法），确认后 POST 到算法 bot 端点；标签切换逻辑、元素引用、事件监听全部适配；移动端 `play-m.html` 同步。
- **手动运行支持**：算法 AI 可独立于服务器自动管理手动运行，用于开发调试或自定义场景。命令行参数：`--algorithm <name>`（算法名称）、`--url <url>`（服务器地址）、`--game <id>`（游戏 ID）、`--token <token>`（玩家 token）、`--side <id>`（玩家席位）、`--poll-seconds <n>`（轮询间隔，默认 0.5）、`--max-turns <n>`（最多处理回合数，默认 120）、`--once`（只处理一个回合后退出）、`--quiet`（减少日志输出）。
- **文档更新**：README.md 新增"算法 AI"章节，与强化学习 AI、LLM AI 并列说明；包含功能介绍、内置算法列表、手动运行示例、完整参数说明、算法开发指南链接；AI 自动对战章节重组为四类 AI 玩家（LLM AI / 强化学习 AI / **算法 AI** / 外部 LLM）。
- **自动游玩脚本**：新增 `script/auto-standard-game.mjs`——标准模式自动游玩演示脚本，可在单进程内同时驱动多个 AI 席位，支持全自动对战（AI vs AI）或与真人玩家混合对战；决策逻辑来自 `skill/standard.md`，内建 rate_limit 退避处理；用于快速演示、回归测试或无头环境批量对局。

### 测试与验证

- 端到端验证：创建标准模式 2 人游戏，添加贪心算法和随机算法 AI，游戏自动运行并在 30 秒内结束，贪心算法成功淘汰随机算法（Phase: game_over, Winner: Draw, Players: 贪心算法 (active), 随机算法 (eliminated)）；算法加载、REST API 通信、决策执行、进程管理、前端集成全流程通过。

## 3.4.9

### 新增

- **skill 新增 Scratch files 强制约定，AI 玩家临时文件一律写 `temp/<gameId>/<玩家名>/`**：此前 agent 对局把下载的 `wait-turn.mjs`、模式文件、状态快照、事件 dump 等直接落在工作目录根，根目录垃圾只能靠 .gitignore 逐条打补丁。现 SKILL.md 新增强制节：create/join 拿到 gameId 与玩家名后先 `mkdir -p "temp/<gameId>/<playerName>"`（玩家名含空格等 shell 敏感字符时改用座位号 `player_a`…），对局全程所有持久化文件只能写进该目录，明确禁止写入当前目录根、`$HOME` 等其他位置；能 pipe/`jq` 直读的响应不落盘。Canonical fetch 与 Polling decision 两处 `wait-turn.mjs` 下载/运行命令同步改为 `$SCRATCH/wait-turn.mjs`。配套：AGENTS.md「玩游戏」节补一句指引、「约束」节 gitignored 列表加 `temp/`，`.gitignore` 新增 `/temp/` 整目录忽略；`.pi`/`.qoder`/`.zcode`（junction→`~/.claude/skills/skill`）三处本地拷贝同步。
- **skill 补上战斗数学：伤害掷骰公式与击杀阈值**。此前 skill 全套文档从未写明攻击伤害含随机成分（唯一暗示是 simultaneous.md 的 "damage roll" 字眼），照 skill 玩的 agent 只能按 `attack − defense` 期望规划，把"需正骰才够杀"的低概率刀当稳杀——回放取证佐证：150 局中 0 次 HQ 最后一刀依赖骰子，但 2 局裁定险胜局分差小于一次靠正骰完成的击杀价值（tg_0022 分差 12 / tg_0108 分差 63，单杀摇摆均 ~90），且 `tg_0042` 有需满骰杀 15 血 HQ 掷出 −2 的 miss。SKILL.md「Units — read stats every game」新增第 4 条：伤害公式 `max(minimumDamage, attack − defense + uniformInt(−damageVarianceRange, +damageVarianceRange))`（现行全图 ±3、保底 1，同时回合结算同式）、三档击杀判定（`attack − defense − damageVarianceRange ≥ hp` 稳杀；`attack − defense ≥ hp` 在 ±3 下仍有 3/7 概率差口气；需正骰时成功概率 `(range − needed + 1)/(2·range + 1)`，翻盘级交换不许裸押、需留补刀）、治疗只向上浮动 `healPower + uniformInt(0, healVarianceRange)`；standard.md 优先级第 2 条 "Attack killable" 补 killable 定义与回链。`.pi`/`.qoder`/`.zcode` 三处本地拷贝同步。

### 变更

- **娱乐数据页大改版：视觉并入站点设计体系，数据全部重挖**。视觉上放弃独立的「杂志风」`entertainment.css`，改为复用 `stats.css`（面板/KPI 卡/表格/条形/导航同 stats、leaderboard 页），页面私有样式（战报导语、动作构成条、节奏曲线、势头卡、名场面卡、纪录柜、兵种双条、战术档案、趋势区）收进重写的精简版 `entertainment.css`，`body` 改为 `stats-shell entertainment-shell` 双类。数据上重写 `script/generateFunStats.mjs`，新增三条挖掘线：**combat**（攻击事件逐条累计伤害/击杀/承伤/治疗量/落空/失误，`tallyEvent` 扩出 damageDealt/damageTaken/damageToHq/kills/attackMisses/healsHp/failedActions/deathsByType 八个字段，`extractMatch` 把原始事件流与单位归属索引透传给娱乐脚本做序列分析）；**pace 回合节奏曲线**（3.4.8 铺路的 `roundAttribution.mjs` 正式消费——逐回合聚合操作/伤害/击杀/占领，分母为「到达该回合的对局数」，早期无 `round_end` 锚点的 V2 schema 2.0.0 回放整局剔除防 R1 堆叠，归属来源分布 directShare 随数据产出供页面标注可信度）；**momentum 势头学**（一血转化率 64%（76/119，平均第 5.1 回合、最快 21.4 秒）、首点转化率 54%、翻盘补给 22 次触发仅 5% 胜率与最大分差 1297 未翻盘纪录）。前端 `entertainment.js` 全量重写：战报导语（数据驱动标题——伤害峰值回合）、8 卡 KPI、动作构成条、回合节奏 SVG（柱=场均操作、线=场均伤害、柱透明度=样本量）、势头三卡、可排序战斗群像表（场均伤害/承伤/击杀/阵亡/KD/治疗/落空/失误，<3 场灰显）、兵种部署 vs 阵亡双条、战地速报（funFacts 落页面）、经济+最狠烧钱+相爱相杀、六张名场面、三页签纪录柜（对局/战斗/单项，新增最快胜利/现实最快/最重一击/单人击杀/单场总伤害/节奏最密）、战术档案（基准维度扩至 8 项含伤害与击杀）、趋势区与地图舞台（补常胜模型行）。
- **统计页（stats.html）整修**：`generateStats.mjs` 的对局摘要新增 `durationSec` 字段，KPI 区「全量事件」卡替换为「平均耗时」（筛选内墙钟均值 + 有效样本数，跟随筛选实时重算）。`stats.css` 共享层打磨：main 间距 14→16、KPI 卡 10→12 并加 hover 浮起、表格滚动条细暗化、新增 `.chart-box` 共享样式与 focus-visible 焦点环。

### 移除

- **文档清理**：删除 `docs/superpowers/` 下 14 份历史 plan/spec（2026-06～07 战术棋迭代过程文档，结论已沉淀进代码与 README）。

### 测试与验证

- 测试：`tests/script/generateFunStats.test.ts` 扩至 15 例（战斗字段过层、兵种部署/阵亡合并且 garrison-only 兵种保留、一血/首点转化率与最快一血、翻盘补给按局×座位计次与最大分差、pace 逐回合场均与无锚点剔除、最重一击/最快分胜负/单场总伤害——平局局不进最快胜利）；新增 `tests/public/entertainment.test.ts` 与 `tests/public/stats-runtime.test.ts`（node:vm 桩 DOM + 真实数据 JSON 执行页面脚本，断言全部区块渲染与榜单表渲染）——前端页面首次获得运行时回归保护。全量 52 文件 / 449 测试通过。

## 3.4.8

### 新增

- **RL 排行榜页新增「玩法统计」「模型档案」页签**：把 `matches.jsonl` 的 derived 派生统计与 `MODELS_NOTES.md` 的模型档案搬上前端。新增生成器 `script/generateRlStats.mjs`（`npm run rl-stats`，并入 `stats-all` 链尾，产出 `public/data/rl-stats.json` 约 32KB、0.4s）：复用排行榜的注册表与作废/旧格式过滤口径（参评 22,728 局、作废对局丢弃 2,352 与榜单计数一致），聚合玩法统计（结局原因分布、回合数/耗时直方图、全局兵种部署与阵亡占比、经济体征——场均收入 407 / 控制点收入占 66.8% / 场均占领 8.51 / 翻盘补给触发率 6.7%、每模型 13 列玩法画像、分地图概览）与模型档案（registry 全量含未参评 + 文件大小 + 合并榜单评分/CI/胜率 + 解析 MODELS_NOTES.md 状态总表「说明」列与作废表「作废原因」，未收录文件显示占位提示，表格行解析容错只留 warning 不炸脚本）。前端新增 `public/rl-stats.js` 渲染两个页签：页签栏扩为 模型榜单/玩法统计/模型档案/评估控制台，`#stats`/`#models`/`#console` hash 直达；页签容器的 flex gap 与 `[hidden]` 显式隐藏规则同步扩展到新页签（同 09-06 的潜伏坑）。两个数据语义修正沉淀进口径：`killsByType` 实为对手的 `lossesByType`（unit_death 事件不带击杀方，见 `evaluate_cross.py`），全局聚合后恒等于 losses——全局兵种表只保留部署/阵亡占比，K/D 仅保留在每模型画像（该粒度下语义正确）；heavy 阵亡 6,229 ≫ 部署 55 源于 breach 等图的预置守军而非统计错误，表头加注。直方图桶定档为左闭右开（末桶闭区间兜底），消除 1.0s 同时落在 '<1s' 与 '1–2s' 标签范围的边界歧义。服务端联动：「重算榜单」接口与跑批结束自动重算改为依次执行 榜单+统计 两个脚本（`rlEval.ts` 的 regenLeaderboard 拆出 runRegenScript 串行执行，任一失败即失败）。
- **新增存量回放回合重建工具 `script/lib/roundAttribution.mjs`**：引擎侧修复只对新对局生效，V2 + V3 已归档的 144 份历史回放仍需重建才能被按回合图表消费。提供三级归属策略：(1) `payload.roundNumber` 显式存在时优先采用；(2) `round_end` / `round_start` 作为锚点校准内部计数器；(3) 其余无 `roundNumber` 的事件顺推当前回合。关键边界：`round_resolved`（simultaneous 模式，携带刚结束的回合号）与 `comeback_supply`（standard 模式，携带触发回合号）都是「旧回合号」，工具对 `currentRound` 施加单调递增约束（`if (rn >= currentRound) currentRound = rn`），防止这类事件把计数器拉回导致后续 income / attack 被错误归属。导出 `attributeRounds`（逐条重建，含 `source: 'payload' | 'anchor' | 'carry' | 'none'` 溯源标记）、`tallyByRound`（按回合聚合计数）、`attributionCoverage`（无法归属事件占比，供页面标注数据可信度）三个纯函数，`docs/superpowers/specs/2026-09-11-stats-entertainment-redesign.md` 中的按回合图表重构可直接消费。

### 变更

- **v2.1.1 作废归档**：round_robin 复盘其全榜胜率仅 12.4%（random 图 2.7%），诊断为训练环境双重缺陷——v2.1.0 引入、v2.1.6 才修复的「移动只走一格」bug（策略按爬行节奏学习）+ v2.1.0 的奖励结算时序 bug（v2.1.7 修复）使占点（裁决分最大项）从未进入奖励信号，叠加家族内最弱配方（500k × mixed 规则对手）。模型 zip/断点/档案移入 `deprecated/`，`generateRlLeaderboard.mjs` 标记 retired，榜单重算后不再展示。同步收敛模型库：v3.0.4 复测收敛为 8.44M 单交付（288 局 157:131 胜训练期 best，落选文件已删）、v3.1.0 蒸馏中间产物按惯例删除。
- **RL 榜单全量数据刷新**：全 field round_robin 跑批（17 模型 × 7 图 × 24 局，新增 7440 局，5 批失败待补跑），v3.0.4/v3.1.0/v3.1.1 首次获得全 field BT 评分——v3.0.4（1670）与 v3.1.1（1658）分列总榜前二，现役 champion v3.0.3 退居第三（1621），「单图门禁 champion」与「总分最强」出现正面分歧（详见 `rl/docs/RELEASE_NOTES.md` 2026-09-12 条目）。

### 修复

- **RL 排行榜页布局与交互整修**：`.two-col` 用 `1.2fr 1fr` 布局，而 `fr` 轨道的自动最小尺寸是内容 min-content——对位矩阵 14+ 列不换行表格（`#h2h-table` min-width 720px，实际 1300px+）把左轨道撑爆，右侧「模型详情」面板被挤成约 40px 宽、标题竖排一字一行，视觉上全部粘连。修复：`stats.css` 的 `.two-col` 改为 `minmax(0, 1.2fr) minmax(0, 1fr)`（0 下限让 `.table-wrap` 的横向滚动接管，统计页同布局一并受益）。**模型详情与对位矩阵改为上下堆叠**（详情在上、矩阵全宽在下，`board-stack` 单列网格），配合矩阵列头从「v3.0.4@8.4M」精简为纯版本号「v3.0.4」（版本号撞车回退全名，完整文件 id 保留在悬停提示），17 列矩阵在 1440 宽下完全放下、无横向滚动条（实测 tableW=wrapW=1324px）。矩阵模型列 `position: sticky; left: 0`（窄屏滚动时行头常驻）；≤720px 窄屏排除 stats.css 对全部 `.data-table` 的卡片化改造（表头隐藏 + 行拆卡片对矩阵是破坏性的）。**面板竖向 0 间距粘连的真凶**是页签容器——内容包进 `#tab-board`/`#tab-console` div 后，`main` 的 flex gap 只作用于 div 本身、不再作用于内部 section（09-06 加页签时引入的潜伏问题），页签容器补 `display:flex; flex-direction:column; gap:18px` 接管间距；同时该 `display:flex` 会压过 UA 的 `[hidden]` 默认隐藏规则（与 `.eval-mini-strip` 同款坑），补 `#tab-board[hidden]/#tab-console[hidden] { display:none }` 修复页签无法切换。页面卡片间距整体放宽（main gap 14→18px、KPI 卡 10→12px）。
- **MODEL_STATUS_BY_VERSION 同步 v3.0.3 当前推荐**：榜单脚本的状态表仍标 v2.7.0 为 recommended，而 MODELS_NOTES.md 已明确生产 champion 为 v3.0.3（代码注释本就要求两处人工同步维护），新上线的模型档案页签把矛盾直接摆上页面。修正为 v3.0.3 recommended 后重算榜单，模型榜单详情面板与档案页签的状态徽标统一（v2.7.0 降为历史）。
- **修复事件 `roundNumber` schema 不一致导致按回合聚合全部堆到 R0 的 bug**：标准/歼灭模式（`src/engine/combat.ts`）的行动事件（attack / move / deploy / heal / demolish / income / unit_death 等）payload 不写 `roundNumber`，而同时回合模式（`src/engine/simultaneous.ts`）显式写入——同一类型的事件在两种模式下 schema 不一致。下游任何按回合聚合都会把无法归属的事件全部堆到 R0：实测 V2 全量回放共 1827 次 attack 落 R0、R1 仅 1 次、R2 仅 37 次，「伤害曲线 / 节奏拐点 / 每回合行动密度」等按回合趋势图彻底失真。引擎侧根治：`src/engine/events.ts` 的 `appendEvent` 内部对局开始后（`phase !== 'lobby'`）自动为 payload 补齐 `roundNumber = game.turn.roundNumber`（已有则不覆盖，避免破坏 `simultaneous.ts` 原有的显式写入），一处修改覆盖全部事件类型，未来新增事件也自动带上；lobby 阶段（如 `player_joined`）保持不注入，`game_start` 因触发时已进入 active 阶段自然拿到 R1。

### 移除

- **评分榜移除「状态」列**：历史/当前推荐徽标与版本列信息重复，表格瘦身一列；状态信息保留在点击模型行后的「模型详情」面板中。

### 测试与验证

- 测试：`tests/script/generateRlStats.test.ts` 新增 11 例（作废/同模型/旧格式三类过滤计数、derived 字段保留、总览/结局/直方图/兵种/经济/每模型/分地图聚合数学含左闭右开边界、空数据除零防护、MODELS_NOTES 两表解析含 basename 匹配与无链接档案列 stripMd 回退、列数不足容错、主表重复行 warning、档案组装评分降序与 v3.0.3 recommended 映射、榜单缺失时档案仍完整）；`tests/api/rl-eval.test.ts` 适配双脚本串行重算（新增统计脚本 spawn 断言与退出事件序列）。全量 50 文件 / 440 测试通过。
- 测试：`tests/engine/events.test.ts` 新增 5 例覆盖自动注入行为（对局中未携带时注入 `game.turn.roundNumber`、显式值不被覆盖、lobby 阶段跳过、`game_start` 注入 R1、跨 `round_end` 递增追踪），并修正原有 1 例严格断言（`toEqual` → `toMatchObject`）以适配 payload 自动补齐；新增 `tests/script/roundAttribution.test.ts` 13 例覆盖三级归属策略（含 simultaneous `round_resolved` 与 standard `comeback_supply` 不回退、pre-anchor 事件归 R1 且 `source='none'`、原始 `seq` 保留与自增补位、C3 场景复现——老 standard 回放攻击事件被正确归入 R1/R2/R3 而非堆积 R0）。全量 49 文件 / 430 测试通过。

## 3.4.7

### 新增

- **新增站点首页 `/`**：此前根路径没有落地页，访客只能从某个功能页直接进入。新增纯静态 `public/index.html`（`@fastify/static` 缺省 index.html 自动服务 `/`），复用统计看板设计体系（背景 `#11161a`、面板 `#161e26`、导航药丸、版本徽标）：英雄区（Slogan + `/version.js` 版本徽标 + 纯 JS 按半径 2 尖顶六角格坐标实时生成的 SVG 装饰棋盘——地形/据点/双方单位配色与游戏内 token 一致）、三种游戏模式卡片（标准/歼灭/同时，色标与统计页 `mode-std`/`mode-anni`/`mode-simul` 同源）、五兵种速览（CSS 复刻游戏内 `token-icon` 图元：十字准星/三角/实心方块/菱形/医疗十字，数值与 README 兵种表同源）、七个功能入口卡片；`/api/maps` 实时回填内置地图计数。自带响应式（≤720px 导航横滑），不做移动版镜像页。全部 8 个既有页面导航（含 `play-m`/`spectator-m` 移动抽屉切换器）前置「首页」链接；`tests/public/page-navigation.test.ts` 扩展两个用例：每个桌面页面导航含 `/` 回链、首页自身 active。README 页面表补入首页行。

### 变更

- **随机地图默认域大幅拓宽并覆盖全部静态图规则空间**：此前默认域实为「以 default 为模板的小范围抖动」（半径 6-10、行动点 3-8、补给 60-120、总部 120-240、据点 3-5 个且收入 8-16），极端静态图全部在域外——danger-close（1 行动点/20 补给/零据点收入/30 回合）、dual-lanes（0 初始单位/208 补给）、forge（100 血总部/6 据点）等一张都生成不到，RL 侧三代模型的静态图 whack-a-mole（v3.0.2 塌 danger-close → v3.0.3 塌 breach/desert → v3.0.4 塌 dual-lanes → v3.1.0 塌 forge）根因即此。现默认域拓宽为：半径 5-10、行动点 **1-8**、回合 10-30、初始补给 **20-220**、基础收入 6-14、据点收入 **0-16**、据点 **2-6** 个、总部 **80-240**；同时新增三个此前硬编码的随机维度：**裁决权重**（敌 HQ 伤害 3-20 / 己方 HQ 血 1-2 / 据点 30-90 / 军队价值 1-2 / 补给 0-1，覆盖 danger-close 的 20/1/30/1/0 到 default 的 5/2/90/2/1）、**据点类型收入**（supply 8-20 / forward_base 0-8 / repair 0-8，覆盖 danger-close 的 8/0/0 与 breach 的 20/8/8）、**初始单位数量与构成**（每方 0-4 个、按池抽取，全员共享同一构成保证公平，覆盖 dual-lanes 的 0 单位开局与 forge 的 4 单位全兵种开局）。玩家随机图从此可能刷出 1 行动点攻城局、零初始单位爆兵局等极端规则，`RL_RANDOM_OPTIONS` 与前端面板的固定值/区间覆盖不受影响。修复同时顺带改掉两个潜伏缺陷：对称据点放置改为原子 `claimPair`（旧写法 mirror 失败会留下不对称单点）；环形落点退避从「只往近处缩」改为「距离近→远→更近 × 角度扫满半圆」+ 全局扫描兜底（小半径下可放格子集中在远离出生轴的边缘，旧逻辑会产出 0 据点图，实测 seed coverage-87 即触发）。300 种子实测默认域：据点 2-6、行动点 1-8、补给 23-220、总部 81-240、0 单位开局 17%、4 单位开局 21%。前端 `random-map-ui.js` 默认域显示同步更新。

### 移除

- **下线全息观战台（`spectator2.html`）**：该页为独立「星云全息」主题的单文件界面，画风与站点其余页面（统计看板设计体系）不一致。删除页面本体及全部入口——5 处桌面导航链接（首页/统计/RL 排行榜/娱乐数据/地图编辑）、首页功能入口卡、README 页面表行；同步清理 5 个测试文件引用（回放客户端清单 `annihilation-mode`/`simultaneous-ui`、强制裁决覆盖页 `settings-token`、布局编辑器反向断言、导航测试放行断言）。实时观战与回放复盘由观战台 `spectator.html` 与移动版 `spectator-m.html` 继续提供；历史 RELEASE_NOTES 中该页面的发布记录按版本史惯例保留。

## 3.4.6

### 新增

- **「添加 AI」弹框新增「对战提示词」页签**：此前该弹框只能添加强化学习模型，现在分「强化模型」「对战提示词」两个页签。提示词页签按当前对局自动填充服务器地址（`location.origin`）、对局 ID、地图名（经 `/api/maps` 中文名解析）与人数，房主输入 AI 玩家名后实时替换模板中的名字；文本可手动编辑（再次改名或改勾选会重新生成），一键复制（`navigator.clipboard` 之外附带 `execCommand` 降级——生产为 http 部署、非安全上下文没有异步剪贴板 API）。「对方 AI 本地已安装 skill」勾选项把【规则获取】拆成两种变体、省掉接收方 agent 的分路判断：默认不勾按未安装生成（直接 `GET /api/skill` 拉全文——对方其实装了 skill 也照样能玩，是安全默认），勾选后走本地 `/api/skill/manifest` 校验、省一次全文重读。模板含禁用 `ai-player.mjs` 代打与 `wait-turn.mjs` 前台轮询守则。桌面（`play`）与移动（`play-m`）两端同构实现，共享逻辑抽在 `public/agent-prompt.js`（`window.AgentPromptUI`，node:vm 可单测）。
- **Agent 工作指引**：新增仓库根 `AGENTS.md`——面向 AI agent 的精简工作说明：常用命令、目录结构速览、硬红线（单副本架构、`skill/` 为规范源由 `/api/skill/*` 分发、gitignored 清单）、版本号随分支规则（`release/x.y.z` 分支版本必须等于 `x.y.z`，经 `npm run version` 对齐全部引用处）、agent 经 REST API 对战的规范流程（按对局模式从服务器拉取对应模式文件，勿用 `ai-player.mjs` 代打）。

### 变更

- **Skill 新鲜度检查改为比对优先**：Canonical fetch 从「无条件重新拉取 SKILL.md 全文」改为「先 `GET /api/skill/manifest`（几百字节）比对本地副本——sha256 优先，哈希一致即字节级相同、直接用本地副本，省掉一次全文重复读取；无法哈希时退化为 `appVersion` 比对；不一致才 `GET /api/skill` 拉全文」。以 sha256 为主信号的原因：版本号比对在同版本号改内容时会漏判（本条改动本身就是实例）。模式文件与 `wait-turn.mjs` 本来就是每局现拉、无重复读取问题，维持始终从服务器获取。同步 `.zcode`/`.pi`/`.qoder` 三处 IDE 拷贝（此前 `.zcode` 落后在 3.4.4、`.pi` 落后在 3.3.3，正是版本漂移问题的现役实例）。

## 3.4.5

### 新增

- **部署日志**：每次部署落盘 `deploy/logs/deploy-<时间戳>.log`（控制台双写，保留最近 30 份，gitignored 且不上传）：按阶段（连接/文件传输/写入 .env/构建启动/健康检查）计时；远端构建输出逐行带时间戳，卡住时日志尾部即现场；结尾汇总各阶段耗时与成功/失败结论，失败定位到阶段，Ctrl+C 与未预期异常同样走失败汇总并记录 traceback。SSH keepalive 30s 防 NAT 静默断连导致的假死。

### 变更

- **部署脚本增量化传输**：`deploy/deploy.py` 此前每次全量 SFTP 重传约 240MB（其中 `rl/models` 约 227MB 且日常不变），现传前 `stat` 对比远端 size+mtime 只传变更文件，put 后 `utime` 回写时间戳（SFTP put 不保留 mtime，回写是增量判定的前提），日常部署传输量降至 MB 级；改造后首次部署会全量重传一次建立时间戳基线。
- **部署脚本安全加固**：`CONTROL_TOKEN` 必填，不再随部署轮换或明文打印进部署日志，依赖 token 的调用方（脚本/agent）不受重新部署影响；SSH 弃用 `AutoAddPolicy` 改为 known_hosts 校验 + 首连 TOFU 交互确认（非交互环境未知指纹直接中止）；新增 `DEPLOY_KEY_PATH` 密钥认证（密码认证保留为 fallback）；部署末尾 `/healthz`、`/readyz` 校验改为断言 200，失败退出码非 0；可选 `DEPLOY_PRUNE=1` 清理远端已不在本地的残留文件（保护 `.env` 与 `backups/`）。
- **镜像与运行时配套**：Dockerfile 逐条 `COPY --chown` 取代 COPY 后 `chown -R`（消除 node_modules+rl 整层复制，镜像瘦身数百 MB）；compose 增加 `mem_limit: 1536m` 防 RL 子进程拖垮 2GB VPS 宿主、json-file 日志轮转上限；`.dockerignore` 补 `rl/leaderboard/details`（2GB/轮）、`rl/models/deprecated` 等缺口对齐部署排除清单。
- **文档**：`DEPLOYMENT.md` 按 SFTP 实际流程重写（增量语义、部署日志、prune 用法），原 VPS 上 git clone/checkout 流程与实际不符已删除；回滚改为本地切 commit 重部署。

### 修复

- **上传排除清单补齐**：补 `.pi`/`.zcode`/`.qoder`/`.pytest_cache` 等本地工具目录（与 .gitignore 对齐）及 `events.json`/`body.json`/`nul`/`sshpass.exe` 调试残留，不再推上服务器；`sshpass.exe` 同时移出 git。

## 3.4.4

### 新增

- **Skill 改由游戏服务器 API 分发**：解决 agent 各自持有 skill 本地拷贝、忘记同步导致加载旧版本的问题（`.zcode` 拷贝曾落后一个版本）。新增只读路由 `src/api/skill.ts`：`GET /api/skill`（SKILL.md 全文，裸 agent 的最短引导路径）、`GET /api/skill/manifest`（`appVersion` + 每文件 `bytes`/`sha256`）、`GET /api/skill/files/:name`（单文件下载，启动时扫描出的文件名白名单、天然免疫路径穿越，带 `ETag`/`If-None-Match` 304 与 `Cache-Control: no-cache`）。启动时一次性读入内存（deploy 重建重启即生效，无需文件监听）；无鉴权（agent 入局前就需要它）、不计入 POST 速率限制；skill 目录缺失时仅该组接口降级 503，不影响游戏。
- **SKILL.md 自愈式刷新**：顶部新增 Freshness 声明与「Canonical fetch (mandatory)」一节——无论从哪个来源读到本文件（包括旧的本地安装拷贝），都被引导先与服务器版本对齐；模式文件（standard/annihilation/simultaneous）改经 `GET /api/skill/files/<name>` 拉取，`wait-turn.mjs` 改为 `curl` 下载后用 `node` 执行（可按 manifest 校验 sha256），本地副本降级为离线 fallback。裸 agent 无需安装 skill，prompt 给一个 `http://<IP>:3123/api/skill` 即可开局。
- **部署配套**：Dockerfile 增加 `COPY skill ./skill`（此前镜像内无 skill 目录）；`deploy/deploy.py` 本就不排除 `skill/`，无需改动。本地 `.zcode`/`.qoder` 拷贝已做最后一次手动同步（带入 Canonical fetch 指令后即转为非权威 fallback）。
- **战斗掷骰接入可注入 RNG，同种子整局逐值可重放**：`startGame(game, bus, random)` 注入的随机源此前只用于开局洗牌/起始玩家，伤害浮动（`combat.ts` `rollVariance`）与治疗量（`combat.ts` 与 `simultaneous.ts` 两处 `rollHeal`）仍直接调 `Math.random()`，注入设计只做了一半。现改为对局状态携带可 JSON 序列化的 mulberry32 状态整数 `GameState.rngState`（新增 `src/engine/random.ts`，`nextGameRandom` 每次掷骰步进状态、`seedGameRandom` 从注入的 random 播种），三处掷骰全部改走它；同种子 + 同动作序列可逐值重放整局，为动作级回放验证器与可复现评估铺路。`rngState` 随 `runtime/games.json` 落盘，服务器重启后掷骰序列无缝延续；旧档案没有该字段时按固定种子惰性初始化（未走 `startGame` 的 `createInitialGame`/`joinGame` 测试构造路径同此，测试从此默认确定性），持久化 schema 版本不变。`sanitizeGameForResponse` 随 tokens 一并剔除 `rngState`，避免玩家预测后续掷骰；开局洗牌与起始玩家抽取仍按原样消费注入的 `random`（播种放在最后），传 `() => 0` 的旧测试观察到的开局行为完全不变；伤害/治疗分布不变，RL 训练与 round-robin 榜单统计等价。

### 变更

- **玩家名称上限加长 30 → 50，常量归位领域层**：`MAX_PLAYER_NAME_LEN` 原先定义在 `src/state/store.ts`（持久化层），属于业务规则而非持久化配置，现移至 `src/types.ts`（与 `PLAYER_IDS` 等领域常量同处，全仓无循环依赖）。长度同步加长到 50：后端截断点（建房/加入 `src/api/games.ts`、添加 AI `src/api/bots.ts`、默认名生成 `store.ts` `createPlayer`）与前端输入框（`public/play.html`/`play-m.html` 各 3 处 `maxlength`）全部对齐；前端为静态 HTML 无法 import TS 常量，该同步点已在常量注释中标注。改名/加名行为不变：仍是 trim 后超长静默截断。

### 测试与验证

- 测试：新增 `tests/api/skill.test.ts` 5 例（manifest 哈希与磁盘一致、ETag 304、单文件 content-type、未知文件与 `..%2F` 路径穿越 404）；`tests/skill/ai-player.test.ts` 一处断言适配 SKILL.md 新措辞；新增 `tests/engine/rng.test.ts` 5 例（RNG 序列确定性与值域、种子分叉、同种子两局 5 次攻击逐值一致、JSON 持久化往返后续掷、客户端响应不含 rngState）。全量 405 例通过。

## 3.4.3

### 新增

- **排行榜页新增 RL 评估控制台**：把 3.4.2 的 round_robin 跑批从命令行搬进网页——在 `/leaderboard.html` 即可启动/监控/停止批量对战，结束后自动重算榜单，形成「网页编排 → 跑批 → 榜单更新」闭环。不改观测/动作/奖励语义，`rl/evaluation/round_robin.py` 本身零改动，只是加了一层 Web 管控；依赖本机 `rl/.venv`，Docker 容器内不可用（面板明示）。
- **新增评估 API `src/api/rlEval.ts`**（`server.ts` 注册为 `rlEvalRoutes`）：`GET /api/rl/eval/status`（状态徽标、批次计划、待跑/已完成局数、本次新增局数、输出尾、knownMaps；快照含命令行与本地路径，读接口同样鉴权）；`POST /api/rl/eval/start`（maps/models 子串过滤、每对×每图目标局数、并发数、种子盐、dry-run，参数校验通过后 spawn `rl/.venv` 的 python 运行 `round_robin.py`，已有跑批进行中拒绝重复启动）；`POST /api/rl/eval/stop`（Windows 下 `taskkill /T /F` 终止整棵进程树——round_robin 下挂着 evaluate_cross 子进程与 tsx 引擎进程，必须整树杀灭否则残留）；`POST /api/rl/leaderboard/regenerate`（按需重跑 `script/generateRlLeaderboard.mjs`）。全部接口统一经 `authorizeControlRequest` 鉴权（AUTO_CONTROL_TOKEN 或仅限本机请求），前端状态轮询同样携带令牌头，401 时徽标显示「无权限」。
- **状态持久化与断点续跑衔接**：跑批状态落盘 `runtime/rl-eval-state.json`，服务器重启后恢复展示，上次仍在运行的批次标记为 interrupted 并提示用同参数重跑断点续跑（固定 `--salt` 才会跳过已有局数）；跑批正常结束或失败后自动重算榜单，无需手动执行 `npm run rl-leaderboard`。
- **前端「评估控制台」面板**（`public/leaderboard.html` + `leaderboard.js`）：地图池 chip 勾选、参评模型复选列表（全选/清空/已选计数，不勾选 = 全部可对战模型）、目标局数/并发/种子盐输入、dry-run 试跑；3 秒轮询驱动状态徽标、进度条与实时输出尾；「开始跑批 / 停止 / 重算榜单」操作按钮；跑批结束自动刷新页面榜单数据。地图 chip 以服务端 knownMaps 为准且仅在变化时重绘，保留用户已勾选项。

### 变更

- **作废模型归档**：v2.1.4–v2.1.8 四个作废模型的 zip、训练断点与单模型档案移入各自目录的 `deprecated/` 子目录（文件全部保留）。用户可见变化：「+ 添加 AI」下拉不再提供作废模型；round_robin 自动发现 18→14；RL 排行榜重算后不再出现作废模型（评分榜/热力矩阵/单模型详情全量排除，其历史对局不计分，数据仍保留在 `matches.jsonl`）；部署上传排除归档目录，详见 `rl/docs/RELEASE_NOTES.md` 顶部条目。

### 测试与验证

- 测试：新增 `tests/api/rl-eval.test.ts` 13 例（状态快照与默认地图、参数校验、启动后进度跟踪与结束自动重算榜单、并发启动拒绝、停止置 stopped、重启后 running 标记 interrupted、控制令牌鉴权含状态接口、按需重算榜单、真实格式输出行解析、统计文件变化后的局数重计、进程无法启动时回落 failed 而非幽灵 running、服务器关闭时杀进程树并标记 interrupted；全部注入伪进程，不触发真实跑批）；Python 侧新增 `tests/rl/test_event_collector.py` 锁定事件流合并去重与 seq 空洞检测不变量。

## 3.4.2

### 新增

- **RL 模型批量对战与排行榜系统**：解决多代强化学习模型无法系统性对比实力的问题，新增「编排 → 评分 → 展示」完整闭环。
- **Round-robin 编排器 `rl/evaluation/round_robin.py`**：自动发现 `rl/models/` 下全部 15 个可对战模型（排除 2 个 v1.0.0 的 512 动作旧格式），两两配对 × 全地图池（`random` + 6 张标准双人图 default/breach/danger-close/desert/dual-lanes/forge）批量对战；底层以既有 `evaluate_cross.py --swap-sides` 子进程运行（配对换座协议不变，跨版本观测/动作路由零侵入复用）。支持断点续跑（启动时按 模型对×地图 统计 `rl/leaderboard/matches.jsonl` 已有局数，`need = 目标 − 已有` 且取偶保证换座对称，同命令重跑全部 skip）、`--jobs N` 并发子进程、`--models` 过滤、`--dry-run` 预演；随机图重跑经新 `--salt`（时间戳+随机 hex）生成全新地图。全量 105 对 × 7 图 × 24 局 ≈ 1.76 万局（单局实测 ~3.5s）。
- **评分生成器 `script/generateRlLeaderboard.mjs`**（`npm run rl-leaderboard`，已并入 `stats-all` 链尾）：从累积 JSONL 生成 `public/data/rl-leaderboard.json`，纯 Node 无依赖。评分为 **Bradley-Terry MLE（MM 迭代）**：平局记 0.5、每已交手模型对附加 1 局虚拟平局先验（防全败模型发散到 −∞），Elo 映射 `1500 + 400/ln10 × ln p`、几何均值归一化保证顺序无关；95% 置信区间用按（对,图）分层有放回 bootstrap（mulberry32 固定种子，同输入两次输出逐字节一致），小样本另附 Wilson 下界参考列（复用 `generateStats.mjs` 导出）；全局与分图榜单独立计算，先手/后手仅做展示统计不进评分。正确性经三层验证：2 模型解析解精确吻合（9:1 → 评分差 320.65 = 400·log10(9.5/1.5)）、A>B>C>A 循环局势三者精确 1500、不均局数合成数据方向与幅度合理。开发期间发现并修复 MM 迭代公式多乘一项 `p` 导致的评分发散 bug。
- **排行榜页面 `/leaderboard.html`**（复用 stats.css，无图表库）：KPI 总览（总局数/参评模型/平局率/平均回合/局数覆盖度）、可排序主表（排名/模型/评分±CI/胜-负-平/局数/胜率/Wilson/先手·后手胜率/平均回合/状态标签，未出分显示「—」）、地图筛选下拉（切换整份预计算视图）、对位胜率热力矩阵（红→灰→绿插值，悬停显示 W-L-D）、单模型详情（vs 各对手战绩 + 分地图明细）、方法论说明与未参评模型区；v2.0.0 行标注「player_b 座位观测失真，成绩仅供参考」。玩家/观战/全息观战/地图编辑/统计/娱乐数据六页 page-nav 加入「RL 排行榜」入口。
- **文档**：`rl/README.md` 新增「批量对战与排行榜」章节（用法、断点续跑、评分协议），`rl/docs/RELEASE_NOTES.md` 顶部追加条目。

### 测试与验证

- 验证：round_robin 冒烟（3 模型 × default × 2 局跑通，JSONL 记录格式与座位逐局交替正确；同命令重跑全部 skip；`--games 4` 只补差值且座位 2/2 均衡）；页面经浏览器实测无控制台报错，排序/筛选/矩阵/详情交互正常。首轮冒烟 12 局真实对局已计入正式数据（v2.7.0 1691±122 > v2.2.0 1569 > v2.4.0 1240，与实测胜负一致），全量跑批按 `--maps random` 先行、静态图逐张补齐。

## 3.4.1

### 新增

- **随机地图系统**（面向 AI 训练）：服务端新增可播种子的随机地图生成器 `src/config/randomMap.ts`，`POST /api/games` 支持 `mapId: "random"` + `random` 参数字段，按请求现场生成完整地图配置（不写入静态地图表、不进 `/api/maps` 列表，配置随对局状态持久化，重启可恢复）；生成结果必须通过与静态地图完全相同的 `validateMap` 校验（新导出 `validateGeneratedMap`），可玩性硬保证。
- **参数可随机可固定**：地图半径（默认 6–10）、地形障碍密度（水域/障碍占比，出生区/中心/据点周边设保护区）、据点数量与类型（补给/前哨/维修轮转）、最大回合数（10–25）、每回合行动点（3–8）、兵种数值浮动比例（围绕默认基准）、初始补给/基础收入/据点收入、总部血量/防御，每项支持省略（默认范围随机）/固定数值/`[min, max]` 区间；**公平模式可选**：`symmetric`（默认）时地形/出生位/据点类型/初始单位布局严格中心镜像，关闭则完全随机；支持 2–8 人，多人局自动抬升最小半径。
- **种子复现**：同种子产出逐字节一致的地图，非法/越界参数由 `sanitizeRandomOptions` 收敛或 400 拒收；模式固定 `standard`（与 RL 本地基线一致），`rl/envs/env.py` 后续只需在创建请求里加 `"mapId": "random", "random": {...}` 即可接入。
- **地形连通性**：地形抽样后从出生位 BFS 校验**全部可通行格连通**（出生位/据点必为 plain），失败自动重抽并逐步降密度，兜底清空障碍，任何种子都不会生成被地形卡死的地图。
- **前端双端接入**：桌面/移动玩家页地图选择器首位新增「随机地图」卡片，选中展开参数面板（对称开关、种子框、11 组参数的随机/固定切换与区间/单值输入，留空走服务端默认）；人数下拉对随机图放开 2–8。共享模块 `public/random-map-ui.js`，`store.ts` 新增 `createLobbyWithConfig` 支持运行时配置建局，静态地图创建链路零改动。
- **地图预览（所见即所得）**：新增 `POST /api/maps/random/preview`（`loader.ts` 提取 `previewForConfig` 与静态地图列表共用），按当前参数现场生成并返回同构预览数据；面板底部预览区复用静态卡片同一套 SVG 渲染，选中随机地图即自动预览、参数/人数变化防抖刷新、「换一张」一键重抽；未填种子时服务端代抽并回填种子框，保证预览图与随后创建的对局完全一致；预览同步刷新选择器卡片缩略图。

### 测试与验证

- 测试：新增 `tests/config/randomMap.test.ts`（种子确定性、镜像对称、固定/区间参数、2–8 人×6 种子校验冒烟、高密度连通性、参数清洗）、`tests/api/random-map.test.ts`（随机图创建/同种子复现/开局可玩/预览即所得/非法参数 400）、`tests/public/random-map-ui.test.ts`（双端接线与模块形状），共 20 个新用例；浏览器端到端实测桌面/移动双端创建与预览流程。

## 3.4.0

### 新增

- **强化学习 AI 正式上线**：引入 `rl/` 本地 RL 训练全套——PPO 训练脚本与 `standoff` 同时回合环境（`rl/training/train.py`、`rl/envs/env.py` 等）、按版本命名的模型库 `rl/models/`（档案见 `rl/docs/MODELS_NOTES.md`）、按模型版本路由的代打脚本（`run_model.py` 系列，兼容 v1 512 动作空间与 v2.0 旧模型）；训练交付改用评估选出的 best 断点。v2.1.0–v2.2.1 迭代陆续修复回合交替损坏、奖励结算时机、对手动作语义错位等问题，并引入对手模型训练与座位随机化，详见 `rl/docs/RELEASE_NOTES.md`。
- **一键添加强化学习 AI 玩家**（房主专用）：桌面/移动端玩家页「等待开局」大厅新增「+ 添加 AI」入口，可自定义名称并从下拉框选择 `rl/models/` 中的训练模型；开局后服务器自动拉起 `rl/runners/run_model.py` 子进程代打该座位直至终局（`X-Host-Token` 鉴权，token 仅服务器持有、任何响应不回传）。服务端新增 `src/api/bots.ts`：`GET /api/rl/models` 返回模型列表（含动作空间大小），`POST /api/games/:id/bots` 添加 AI 时校验大厅阶段、双人顺序对局限制与模型动作空间兼容性（非 54 拒选）；踢出 AI 同步清理登记、删除对局终止运行中的 AI 进程。
- 部署：Docker 镜像内置 Python RL 运行时（独立 venv + CPU 版 torch/SB3）与 `rl/models/` 模型库，容器内可直接拉起强化 AI；`deploy/deploy.py` 上传时排除 `.venv`/`checkpoints`/`tb` 等训练产物。

### 测试与验证

- 测试：新增 `tests/api/bots.test.ts` 覆盖模型列表、token 鉴权、兼容性拒选、开局后 409 与注册表清理；桌面/移动双端新增「添加 AI」功能标记一致性断言。

## 3.3.5

### 新增

- 桌面玩家页与观战页新增**布局自定义**：右上角设置新增「改变布局」入口，进入布局编辑模式后，左右两侧的卡片框（单位状态、资源、分数排行榜、回合、当前操作、事件流；玩家页另有操作说明、本回合计划、快捷操作）可在 左侧 / 右侧 / 底部 三个区域间自由拖放（卡片虚线描边、空区域显示拖放提示框、插入位置随指针实时指示）；拖动地图框右下角新增的手柄可变更地图框整体大小（是框体尺寸变更而非地图缩放，双击手柄重置）。顶部工具栏提供完成 / 重置为默认 / 取消（Esc 也可取消）。布局仅保存在浏览器本地 `localStorage`（`tgLayout.play.v1` / `tgLayout.spectator.v1`），不上传服务器；无保存数据的浏览器页面保持默认布局。实现上新增共享模块 `public/layout-editor.js` + `layout-editor.css`（玩家/观战两端复用，按 `body` 壳类名识别页面），主栅格列由 CSS 变量 `--tg-grid` 驱动、JS 按各分区是否有卡片动态重组列数与卡片落列；底部区域与地图同处一个网格列，卡片与地图同宽并置于地图正下方。`spectator2.html`、移动 `-m` 页面及其他页面不受影响。

### 变更

- 去除玩家页与观战页右侧卡片的独立滚动条：侧栏 `#sidebar` 自身的 `max-height`/`overflow-y` 滚动条（含观战页侧栏的粘性定位）与事件流 `#events` 列表的高度上限全部移除，两页改为仅使用整页统一滚动条，避免自定义布局后出现滚动条嵌套。

### 修复

- 布局编辑器健壮性修复：卡片拖出 `#sidebar` 进入左侧/底部区域后不再丢失卡片框样式（背景/边框/圆角/内边距的选择器由 `#sidebar section` 扩展为同时覆盖 `.tg-zone section`）；单位状态卡片原本固定 200px 宽，现在与同分区其他卡片同宽；拖动地图手柄时同步实时更新网格列宽，修复地图框缩小后因 `max-width:100%` 按旧列宽钳制而再也无法拉大的问题。

### 测试与验证

- 新增 `tests/public/layout-editor.test.ts`：覆盖设置入口与脚本/样式引入、移动端页面不启用、localStorage 持久化与拖拽/缩放要素、卡片独立滚动条移除、`--tg-grid` 栅格变量与卡片框样式不丢失等静态断言。

## 3.3.4

### 新增

- 同时模式回合卡片新增全端计划提交状态：玩家页与观战页（桌面、移动及全息观战台）展示按玩家阵营着色的圆形状态图标，已提交显示同色勾号、未提交显示空心圆，并显示已提交人数，计划事件回放与新回合状态同步重置；补充前端回归断言。

### 变更

- 经验复盘规范按 `standard`、`annihilation`、`simultaneous` 三种模式拆分为独立文件：标准模式聚焦 HQ 攻防、行动顺序与裁决分；歼灭模式聚焦据点部署、炮火安全区、军力存活和 `army_destroyed`；同时回合模式聚焦秘密计划、预测攻击、目的格冲突、净 HP 与统一结算阶段。每份规范均补齐模式判定、取证顺序、账本模板、文件命名和质量检查，删除旧的混合规范以避免误用。
- 基于 `tg_0122` 调整 standoff 平衡：初始补给 150→120、基础收入 15→8、外围 supply 收入 12→8、中心 repair 收入 8→6、追赶补给 20→12；军力/补给裁决权重降为 0.35/0.25，有效行动权重升为 6。同时模式攻击命中改为每 10 HP 贡献 1 点行动功勋，部署/治疗等其他效果仍沿用 20 HP 桶，降低屯兵收益并提高主动交战收益。
- standoff 兵种重新定价并压低耐久：步兵 90 HP/31 攻/7 防/55 费，侦察 60 HP/42 费，重装 140 HP/40 攻/9 防/100 费，游侠 68 HP/38 攻/80 费，支援 76 HP/20 治疗/68 费；同步保留对峙之地已移除的部分障碍物布局。

## 3.3.3

### 变更

- standoff「对峙之地」地形重构（六重对称障碍群）：移除中央区域原有的 6 格环形障碍，中心高地完全开阔、无掩体可依托；在每个出生扇区外侧新增一组 3 格障碍（六重对称共 18 格），遮蔽相邻出生位之间的沿边走廊与直通路线，开局抢点路径随出生方向产生差异；六个出生位的起始单位站位随之微调避开新障碍格（构成不变：每出生位 2 步兵 + 1 侦察）。
- standoff 控制点类型化：全部 7 个据点标注 `kind` 并新增 `balance.controlPointTypes` 配置——六个外围哨点显式为 `supply`（每点收入 12，与原统一控制点收入一致，兜底字段 `controlPointIncome: 12` 保留）；中央点由「中央高地的争夺焦点」更名为「中心维修站」并设为 `repair` 类型：收入 12→8，回合边界改为修复其相邻一格内**所有受伤友军**各 10 HP（炮火危险区内单位跳过、每单位每回合至多结算一次，同时模式回合边界同样生效），全场占满总收入 84→80，中央据点从纯经济点转为续航点；配置同时预置 `forward_base` 类型（收入 8 + 自该点部署折扣 8）供后续调整使用。
- standoff 数值微调：侦察兵移动力 4→3——此前侦察是全场唯一 4 移动单位，降速后削弱其开局抢中立点、占点后被锁定仍能轻松拉开距离的能力，与主力梯队（移动力 2）的差距收窄；地图 `balance.adjudicationWeights` 显式写入 `effectiveActions: 2`（与标准模式引擎默认一致），不再依赖隐式默认值。

### 测试与验证

- 测试适配新地图：引擎用例中原硬编码旧 standoff 坐标的断言同步更新——部署上限用例的第三个移动目标改为 `(2,1)`、队列撞格用例的第二单位改取新出生位 `(4,1)`、爆破阻挡格改用新障碍群 `(3,1)→(3,2)`；游侠锁定逃逸用例的逃离点改为移动力 3 内可达且能脱离射程圈的 `(4,-3)`；API 层「排队/撤回」用例改为两轮结构——新版出生布局占满总部全部可部署邻格（首回合无处部署），首回合先挪开步兵腾位并确认结算，次回合再验证 `/deploy` 回显与 `plan/revoke`。

## 3.3.2

### 新增

- 同时模式兵种改造（反风筝平衡）：攻击/治疗引入**可配置覆盖形状**（地图 `units.<type>.attackShape / healShape`，`single` 单格 / `line` 定向直线 / `arc` 定向相邻三格扇形，`length` 可调，未配置默认单格、旧地图零影响）。对峙之地新配置：步兵沿方向轰击前两格（线上所有敌人各自独立结算伤害）、重装横扫周围三格扇形、支援兵区域治疗三格（`/heal` 请求体改为 `{ supportId, q, r }`，覆盖格内所有受伤友军各自掷量）；远程兵新增**锁定**能力（`attackLock`）：计划时点击格上有敌人则锁定该单位，结算时未逃出射程圈必命中、逃出才落空（`missed` reason `target_escaped`）。同步下调移动力（步/重/游/支 3→2、侦察 5→4）、步兵射程 1→2，多格覆盖 + 锁定让"侧移一格"与射程圈内机动不再能白嫖躲避，纯风筝无法取胜。攻击事件新增 `shape/locked` 字段，`round_resolved` 结果含每次命中的目标明细；前端桌面/移动端攻击与治疗高亮改为形状感知（射线/扇形格），观战端事件兼容；skill 规则书、AI 演示 bot 与 README 同步更新；新增线形双杀、扇形三杀、锁定命中/逃逸、区域群疗、形状校验等引擎用例；地图编辑器导入/导出保留新形状字段，standoff 往返校验不丢失。
- 兵种主题战斗特效（结算演出）：共享动画层 `public/board-animation.js` 新增六种特效——步兵**定向突刺**（pierce，弹体沿线飞行逐格炸环）、侦察兵**精确打击**（strike，十字标定）、重装**扇形挥砍**（slash，旋转刀身 + 刀光残影 + 逐格错峰劈痕）、**范围治疗波**（healWave，波纹 + 目标格上升光点）、**受击闪白**（hitFlash）与**伤害/治疗数字**（damageText，带描边上浮）；同时模式攻击事件 payload 补 `aimQ/aimR`（计划时瞄准格，miss 分支同样携带），前端以与服务端 `coveredCellsFor` 逐行等价的镜像推导（`HEX_DIRECTIONS` 顺序一致、不做射程校验——事件已结算直接信任）重建 line/arc 覆盖格，空格落空也播范围演出，旧事件无 `aimQ` 回退用 `q/r`。演出去重与聚合：同攻击者同回合的多目标事件只播第一次形状特效（key `attackerId|roundNumber`，8s TTL），受击特效不去重；同支援兵同回合的多条 heal 聚合为一次治疗波（60ms 收集窗）。旧模式（无 `shape`）按兵种类型缩为单格主题特效；`spectator2.html` 内联同款副本，四个 `BoardAnimation` 调用方（`app.js`/`play.js`/`play-m.js`/`spectator-m.js`）传 `unitSpec` 回调读取形状配置；特效并发上限 24→64，`prefers-reduced-motion` 下特效时长压为 1ms；新增多目标去重、空格扇形、旧模式单格等前端用例与 `aimQ/aimR` 引擎断言。
- 玩家页**结算按序回放**：新增共享模块 `public/playback.js`（`window.PlaybackQueue`，桌面/移动玩家页共用），SSE 结算爆发不再同一 tick 全量应用（此前单位瞬移、特效齐炸）。**阶段分组**节奏（紧凑）：部署/移动/爆破及其伴随失败同拍齐动（600ms，符合同时模式"移动本就同时"的语义），攻击（480ms）/治疗（340ms）/阵亡（420ms）/HQ 摧毁（520ms）/淘汰（340ms）逐事件播放，占领 260ms，回合边界与经济事件同拍快进（140ms），典型回合 3~5 秒；首批延迟一个宏任务应用，保证爆发完整入队后移动组整拍齐动，顺序模式单事件回合体感不变。回放期间棋盘点击与「确认行动」门控（`canActNow()`）、回合徽标显示"结算回放中…"；桌面侧栏与移动底栏提供**「跳过结算」按钮**——剩余事件静默应用（不补播特效）、视图吸附终态并同步权威计划。顺带修复 SSE 重连重放导致的特效重播（按 seq 入队去重），页面切后台时节拍自动归零防浏览器限流拖慢；新增 10 个 vm 注入式定时器的行为用例（分组节奏/跳过静默/seq 去重/reset）与双客户端接线、脚本加载顺序断言。

### 变更

- standoff 短局化与数值平衡（15 回合轻开局）：回合上限 18→15；初始兵精简为每出生位 2 步兵 + 1 侦察，重装/游侠/支援全部转为部署兵种（阵容构成成为经济决策）；伤害侧修复游侠锁定零反制处决（攻 44→36，双游侠集火 65 血单位平均恰好差 1 血存活）、重装对步兵近乎无敌（防 13→10，步兵 3 单位 2-3 轮可解决）、步兵主力微升（攻 30→32）；HQ 血量 180→200 抑制速拆；经济侧控制点收入 10→12 补偿短局总收入并强化占点核心玩法（开局补给 150 与基础收入 15 保持，第 1 回合即可部署重装或双游侠）。

### 修复

- 修复三个观战端的同时模式回放：不再虚构当前玩家，按玩家队列位置恢复 AP（含失败动作），并校验导入事件序列与旧版格式；导入后再次导出时保留原回放元数据。

## 3.3.1

### 新增

- 地图编辑器支持 `simultaneous` 模式：新增「同时模式」切换项，导入/导出保留模式字段与多人出生布局，standoff 地图可正常往返校验。
- 统计看板补齐同时模式展示：新增中文模式标签、独立颜色与未知模式兜底，筛选局数 KPI 的模式摘要纳入同时对局。
- Skill 规则说明补充同时模式的收入时点、AP 统计口径、固定结算阶段、失败动作扣费及强制结算后的状态处理，降低 AI 执行歧义。

### 修复

- 修复同时模式兼容构造器 `createInitialGame()`：现在正确创建总部、初始化空计划队列，并将当前玩家字段设为空，避免通过该入口创建出混合的顺序/歼灭状态；新增初始化回归测试。

## 3.3.0

### 新增

- 新增**同时回合模式**（`config.mode === "simultaneous"`）与专用地图 `standoff`（对峙之地，2/3/6 人六重对称布局）：解决逐人轮流带来的先手优势与多人等待问题。所有玩家在计划阶段通过既有动作接口（`deploy/move/attack/heal/demolish`）把指令**入队而不执行**，响应回显自己的计划队列；`plan/revoke` 撤回单条、`plan/clear` 清空、`end-turn` 确认锁定；全员确认（或房主 `host/force-resolve` 强制）后由服务器**严格同时结算**。旧行为零改动：顺序模式与歼灭模式的代码路径不变，全部既有测试原样通过。
- 同时模式核心规则：**每单位每回合仅一个动作**（移动/攻击/治疗/爆破四选一，部署独立计点、每动作 1 行动点）；**攻击改为指定格子**（`{ attackerId, q, r }`，射程内任意格预测性开火，命中移动/部署后格内的敌方单位或总部，友军免伤、落空即浪费）；**目的格冲突全部失败**（跨玩家移动/部署撞格全败不返还，自己队列内重复目标入队即拒）；**净血量同时结算**（先治疗后按序扣伤等价同时，同回合互杀成立、阵亡者炮弹仍落地）；移动按计划时刻棋盘寻路；爆破地形移动后生效；治疗按目标终点复核射程；第 1 回合无收入、第 2 回合起回合边界全员同发收入与维修；结算顺序恒按开局随机 `turnOrder`，确定性可回放。
- 计划保密：`GET /api/games/:id` 脱敏后仅返回 `plan.myQueue`（请求者自己的队列）与 `plan.committed`（公开的已确认名单），其他玩家的队列内容绝不外泄；计划期房主淘汰玩家会清出其计划状态，若剩余玩家已全员确认则立即自动结算。
- 新事件类型 `plan_committed` / `round_start` / `round_resolved`（含每个玩家每条指令的 `executed/failed/missed/fizzled` 结果汇总）/ `action_failed`（冲突落空及原因），既有事件（`move/attack/heal/deploy/demolish/unit_death/...`）复用并增量扩展 payload（`attack` 新增 `q/r/hit`），观战端、回放导入导出与重启统计重建（`restoreActionStats` 按玩家累计 `actionsUsed`）全部兼容。
- 前端五端齐适配：桌面 `play.html/play.js` 与移动 `play-m.html/play-m.js` 新增计划队列面板（指令列表 + 撤销按钮 + AP 余量）、「确认行动」按钮与全员确认进度、计划阶段行动门槛（已排队单位禁止二次下令）、同时模式攻击改为射程内任意格可点；三个观战端（`app.js`、`spectator-m.js`、`spectator2.html`）补齐新事件中文标签、`round_start` 回合计数与攻击落空展示；地图选择器新增「同时」模式徽标。
- Skill 适配：`SKILL.md` 模式路由新增 `simultaneous → simultaneous.md`（完整规则书：回合循环、硬规则、对峙之地数值、计划清单与决策序）；`wait-turn.mjs` 在同时模式下退出码 `0` 语义为「计划窗口开启且自己未确认」（顺序模式契约不变）；演示 bot `ai-player.mjs` 支持同时模式（预测射击/治疗/移动排队后确认）。
- 引擎新增 `src/engine/planning.ts`（计划阶段校验：每单位一动作、队列长度=行动点、补给跨队列累计、自家目标格查重）与 `src/engine/simultaneous.ts`（五阶段结算器：部署/移动共享目的格声明池 → 同时落位 → 拆除/格子攻击/治疗净血量 → 占点 → 回合边界），全部复用既有引擎函数（仅新增导出），不修改任何顺序模式逻辑；`maps/standoff.json`：半径 5（91 格）、中心 + 六轴共 7 据点、每出生位 HQ + 2 步兵 + 1 侦察 + 1 重装、AP 5 / 18 回合 / 开局 150 补给、自第 4 回合起翻盘补给。新增 38 个引擎/API 用例与 11 个前端/skill 用例覆盖冲突、预测射击、净血量、强制结算、计划期淘汰、持久化重启与脱敏。

## 3.2.13

### 新增

- 统一版本号变更脚本：应用版本号分散硬编码在 `package.json`、`package-lock.json`（顶层与 `packages['']` 两处）、`public/version.js`、`README.md`、`skill/SKILL.md`、`.qoder/skills/play-hex-api-game/SKILL.md`（skill 的 IDE 拷贝）与 `tests/public/import-export.test.ts` 的版本断言共 7 个位置，发版时手工逐个改极易漏改——`3.2.13` 提升时就漏改了 `README.md`、`package-lock.json` 与测试断言，导致 CI 在 `tests/skill/ai-player.test.ts` 与 `tests/public/import-export.test.ts` 两处版本一致性断言上失败。新增 `script/bump-version.mjs` 统一管理：传版本号一键提升全部位置（同时把 `public/*.html` 中与旧版本一致的脚本缓存参数 `?v=` 提升，并在 `RELEASE_NOTES.md` 插入新版本占位小节）、无参以 `package.json` 为基准同步其余位置（修复漏改）、`--check` 只校验一致性并输出 `OK`/`DRIFT` 清单（不一致退出码 1）；`board-animation.js?v=3.2.6` 这类独立维护的缓存参数不受影响。
- `package.json` 新增 `sync-version`、`check-version` 脚本，并挂 `version` 生命周期钩子使 `npm version <x>` 自动触发同步；CI（`.github/workflows/ci.yml`）在 `npm test` 之前新增 `npm run check-version` 步骤，版本漂移会在 1 秒内以清晰清单报出，而不是埋在测试失败日志里。以后所有版本变更一律经 `node script/bump-version.mjs <version>` 完成。

### 变更

- Hex API Game Skill 回合等待强制前台执行：多个 AI 使用该 skill 时习惯把 `skill/wait-turn.mjs` 放到后台运行，导致 agent 丢失对局跟踪、结束回合后不再响应。为此 `SKILL.md` 的「Polling decision」小节与脚本 `--help` 文案由原先的 "blocking/background wait" 改为强制**前台阻塞执行**——必须等待脚本退出并读取退出码后再继续；明确禁止 `&`、`nohup`、"后台运行" 模式、分离 shell 等一切后台方式，并将后台化标注为已知故障模式；若 harness 的前台命令超时短于 `--timeout-s`，要求调小 `--timeout-s` 适配并在退出码 `4`（timeout）时重跑脚本，而不是转后台。手动回合循环（Manual Turn Loop）第 5、10 步同步加上「前台执行、禁止后台」字样，覆盖 AI 最常读到的两处操作清单。

## 3.2.12

### 新增

- Hex API Game Skill 轮询优化：新增专用回合等待脚本 `skill/wait-turn.mjs`，AI 在 `/end-turn` 后以后台阻塞方式轮询对局状态，按退出码契约返回结果（`0` 轮到自己 / `2` 对局结束 / `3` 被淘汰 / `4` 超时），瞬时错误（网络、502/503、429 rate_limit）指数退避后继续轮询，token 仅放请求头不落盘不打印；
- `SKILL.md` 新增强制的「Polling decision」小节，要求开局前按用户提示词将意图分类为整局/单回合，整局意图下每次结束回合后必须继续等待直至终局或被淘汰，意图模糊时默认按整局继续轮询，Manual Turn Loop 同步改为禁止手写 GET 循环，解决多个 AI 使用该 skill 时结束回合后不自动轮询的问题。

### 变更

- 观战对局选择体验优化：对局列表改为按创建时间倒序排列，最新对局始终显示在顶部，避免对局数量增加后需要滚动到底部；`/api/games` 返回服务端权威的 `createdAt` 并统一排序，桌面端、移动端与全息观战页面同步适配。
- 观战对局状态标签差异化配色：等待中使用橙色、进行中使用绿色、已结束使用灰色，并同步覆盖桌面端、移动端和全息观战页面，提升状态辨识度。
- 观战页事件中文化：桌面端（`app.js`）与移动端（`spectator-m.js`）新增全量事件类型中文标签映射（`EVENT_LABELS`），「当前操作」区不再裸显 `reset_actions`、`round_end` 等英文事件名，改为「结束回合」「轮次结束」等中文彩色徽章；`reset_actions`/`player_joined`/`player_left`/`name_rename` 等此前回落为英文原文的事件流摘要补齐中文描述，部署事件的单位类型与对局列表的 `phase`（进行中/等待中/已结束）同步中文化。
- 「当前操作」详情区重排版：中文徽章 + 序号 + 灰色小字原始类型名 + 一行中文摘要，原始 payload JSON 收入可折叠的「原始数据」区，不再占满屏幕；为新事件类型补齐事件流色条与徽章配色（炮火系列橙红警示色、结束回合青蓝色），观战页脚本缓存版本号同步提升。

## 3.2.11

### 变更

- 统计模型评分按赛制拆分：双人局仍用胜 1 / 平 0.5 / 负 0 的 Wilson 下限；3 人及以上按名次百分位单独计分（第一名 1、末名 0，中间线性折算），再单独做 Wilson 下限。
- 统计看板拆成双人/多人两套列：双人场次、胜-负-平、胜率、评分与多人场次、名次分、评分分开展示，默认按双人评分排序，无对应赛制样本显示为 —，不再给出混合总评分。

## 3.2.10

### 变更

- 放宽玩家名称长度上限：后端创建/加入大厅的名称截断由 20 提升到 30，并抽出 `MAX_PLAYER_NAME_LEN` 常量供 `src/state/store.ts`、`src/api/games.ts` 与桌面/移动端创建/加入表单统一引用，避免前后端阈值脱节。
- 统计采集层共享化与模型规范化扩充：`script/generateStats.mjs` 
- 将回放目录扫描、`collectMatches`、`durationSec`/`MAX_DURATION_SEC`、`round1`/`round2` 等抽取为导出 API，`script/generateFunStats.mjs` 改为复用同一采集层，删除两份重复的目录遍历与时长判定逻辑；

## 3.2.9

### 新增

- 统计看板支持游戏模式维度：解析层从 `game_start.payload.mode` 提取模式（旧回放默认 `standard`），每局摘要与总览新增 `mode` / `modeDist`；看板新增「模式」筛选、对局列表模式列与红/蓝模式徽章，移动端排序同步支持模式。按模式筛选后，模型榜均分、均 HQ 伤等指标只反映该模式数据，不再混算标准与歼灭的分值量级。
- 歼灭模式炮火统计：解析层追踪 `artillery_damage` 事件（命中数 + 累计伤害）并逐席位输出 `artilleryDamage`，模型榜新增场均受炮火伤害聚合，歼灭特色生存压力进入看板。

### 变更

- 地图编辑器区分歼灭模式出生锚点：歼灭地图中出生槽的 `headquarters` 字段仅为出生元数据（运行时 `game.headquarters` 恒为空），编辑器此前沿用总部图标与「总部」称呼，易误解为歼灭模式也有总部。现在歼灭模式下画布改绘旗标出生点图标，工具按钮、选中面板、状态提示与校验错误文案统一改为「出生点」，规则页隐藏无运行时作用的总部 HP/防御字段；普通模式保持总部原样，切换模式时文案与图标随动。
- 「炮火禁区」地图数据迁移至出生槽（`spawnSlots`）格式并移除原有水域/障碍地形，战场变为全开放平原；同步完成平衡性微调：**重装兵**移动力 3→2、攻击 40→38（修正 2 击秒杀游侠的关键阈值），**游侠**移动力 2→3、成本 78→72（恢复其在开放地形上的风筝能力与性价比，与 four-corners / multiplayer-ring 家族基准对齐）；布局对称性、炮火缩圈覆盖与三阶段经济节奏经引擎源码核验保持公平，未作改动。
- 同步提升版本号为 3.2.9，并补齐地图编辑器与版本同步回归测试。
- 战术复盘规范升级至 2.1：以 `game_start.payload.config.mode` 区分标准总部战与歼灭战；歼灭复盘明确无 HQ、最后单位死亡以 `army_destroyed` 淘汰、仅可从己方据点部署，并要求记录炮火预警/收缩/伤害事件和安全区决策。裁决账本由五项补全为含 `actionScore` 的六项，模板、质量检查与反例同步覆盖歼灭模式。

### 修复

- 结束原因文案补全：`mutual_annihilation`（同归于尽）、`army_destroyed`（全军覆没）、`artillery_destroyed`（炮火歼灭）、`host_eliminated`（主机淘汰）不再以英文 key 裸显。
- 统计模型归一化修复：`qwen3.8max` 不再归并到 `Qwen3.8MaxPreview`，正式版 `Qwen3.8Max` 与预览版作为两个独立模型条目分别统计（3.1.6 曾将回放中的 `qwen3.8max` 统一更名为 `Qwen3.8MaxPreview`，正式版发布后两个名字代表不同模型），模型榜不再把最新一局的 `Qwen3.8Max-PI` / `Qwen3.8Max-QD` 混入 `Qwen3.8MaxPreview` 的战绩。

## 3.2.8

### 新增

- 娱乐数据看板新增三大数据维度：**战场经济**（补给总收入 / 部署总花费 / 转化率与模型花钱榜）、**终结者榜**（`player_eliminated` 击杀、被淘汰与相互淘汰的「宿敌」配对）、**地图舞台**（每张地图登场次数、场均轮数与场均占点强度）。
- 新增**趋势观察**区块：对局增长曲线（每日对局柱状 + 累计折线，含峰值日摘要）、模型登场时间线（甘特式活跃区间与「新面孔」标记）、月度节奏（按月对局数 / 操作量 / 轮次 / 活跃模型数）与回放版本演进时间线。
- 统计解析层新增补给账本：回放中的 `income`、`deploy` 实际花费与 `comeback_supply` 逐席位累计，`stats.json` 与 `fun-stats.json` 同步受益；每日时间线补充 `cumulativeMatches` / `cumulativeActions` 累计字段。
- 娱乐数据页交互增强：战场脉搏新增「每轮操作」卡片（仅统计含整轮记录的对局，避免旧回放轮次缺失稀释均值），名场面新增「最烧钱」卡片；区块编号重排为 01–09，响应式布局同步适配。

### 测试与验证

- 新增统计模块回归测试（经济账本、终结者 / 宿敌、地图舞台、累计时间线、月度分组、模型登场窗口）；脚本测试 13 项全部通过。

## 3.2.7

### 变更

- 重构 Hex API Game Skill 为「短主文档 + 按模式分册」：`SKILL.md` 只保留远程服务器、API、公共规则与强制 mode 路由；标准总部战写入 `standard.md`，歼灭战写入 `annihilation.md`。
- 对局进入 `active` 后必须先读 `game.config.mode`，再用 `read` 加载对应模式文件，且仅以当前模式文件为检查清单与决策序权威，避免两套规则在同一上下文里互相覆盖。
- `annihilation.md` 明确硬禁与运行时事实：不创建 HQ、`fromId` 只能是已占领据点、炮火危险区禁止部署/治疗/据点维修；`artillery-zone` 裁决权重下实质分为 `armyValue + actionScore`，终局优先保军力与有效行动而非虚构 HQ/据点分。
- `standard.md` 保留总部战完整路径：从 HQ 或据点部署、优先打击敌方总部、临近裁决按 HQ 伤害与据点等权重抢分。
- 补全 Skill 裁决分说明：总分六项为 HQ 伤、己方 HQ、据点、军队、补给与 **`actionScore`**；写明 `actionScore = actionMerit × effectiveActions`（歼灭默认 10、标准默认 2）、merit 来源（部署/拆墙/占点/伤害与治疗折算）以及纯移动不计分，避免终局囤补给或空移动。
- 歼灭 Skill / 示例 AI 的炮火节奏改为读配置与运行时状态：`config.annihilation.artillery`（`startRound` / `intervalRounds` / `damage` / `minimumSafeRadius`）与 `game.artillery`（`safeRadius` / `dangerCells` / `warningCells` / `nextShrinkRound`）；阶段用 `round < startRound` 推导，不再写死「前 4 回合 / 第 5 回合」。明确 danger 在回合边界结算伤害、warning 仅预告下一圈、危险区禁止部署/治疗/据点维修。
- Skill 强制每次先读 `game.config.units` 与单位实例字段再算射程/移速/造价/`canCapture`，并写明常见能力坑：仅 infantry/scout 占点、ranger 远距输出、仅 support 可治疗友军、仅 heavy 可拆除邻格 blocker；禁止沿用跨地图记忆数值。

### 修复

- 修正歼灭模式 skill 串台：此前开头已写明无总部 / 全灭出局，后半仍沿用「打 HQ、从总部部署、按 HQ 伤害抢分」的标准决策，导致 `artillery-zone` 上出现空转找 HQ、错误 `fromId`、终局乱抢据点分等问题。
- 修复统计脚本在 Vitest 下的加载问题：去掉 `generateStats.mjs` / `generateFunStats.mjs` 文件头 shebang，避免作为模块导入时被误解析。

## 3.2.6

### 变更

- 保留管理鉴权：删除对局、强制裁决、管理员改名仍由 `AUTO_CONTROL_TOKEN` / 本机访问保护；导航与文档同步去掉自动控制入口。
- 此前所有 deepseekv4flash 以及 deepseekv4pro 统一加上后缀 Preview。

### 修复

- 修复 `src/config/loader.ts` 的 TypeScript `TS18046` 类型错误。

### 移除

- 移除自动控制体系：删除服务端 `AutoControlController`、`/api/control/*` 路由、自动对战控制台 `control.html`，以及 `script/autoRunPi` 调度脚本与相关测试。

## 3.2.5

### 新增

- 地图编辑器完整支持歼灭地图：可新建或切换玩法模式、编辑炮火开始轮次/收缩间隔/伤害/最小安全半径，并为每个出生槽绑定唯一出生据点；模式切换、地图缩放、据点改名或删除时会同步维护相关配置，前端校验规则与服务端保持一致。

### 变更

- 地图编辑器重构为桌面三栏工作台：左侧集中编辑工具与放置参数，中央画布独立缩放和滚动，右侧通过对象、地图、出生、规则、单位标签切换属性；校验结果固定显示，选中对象和玩法切换会自动进入对应属性页。
- 地图编辑器视觉风格对齐观战玩家页：头部改为同款品牌标题 + 版本徽章 + 副标题状态行，补齐完整站点导航（玩家 / 观战 / 全息观战 / 控制台 / 地图编辑 / 统计 / 娱乐数据）；卡片、按钮、标签切换统一为观战页设计令牌（深蓝灰底、圆角卡片、绿色激活态、红色危险态），画布配色（地形、棋盘底、网格线、hover 高亮、出生槽阵营色）与实战棋盘完全一致，编辑器中预览即游戏呈现效果。

### 移除

- 移除地图必须至少有 1 个据点的限制：前后端校验均不再强制要求 `controlPoints` 非空，0 据点的地图可以正常导入和加载；歼灭模式出生槽的据点绑定仅在存在据点时才要求填写，允许无据点的纯歼灭地图。

## 3.2.4

### 新增

- 裁决分新增有效行动分：纯移动不计分，部署/爆破记 1 点贡献值，实际伤害/治疗每 20 HP 向上折算 1 点，占领据点记 2 点；普通模式每点贡献值默认 2 分、歼灭模式默认 10 分，地图可通过 `balance.adjudicationWeights.effectiveActions` 单独调整，地图编辑器同步支持该权重。
- 两种模式都会在玩家淘汰、单位与据点清理前冻结完整裁决分，并通过 `player_eliminated.payload.score` 写入事件流，避免未造成总部伤害的玩家淘汰后归零，确保终局和回放能排出稳定的后续名次。
- 加载旧持久化对局时会从部署、移动、攻击、治疗和爆破事件恢复累计行动点；旧回放缺少新统计字段时仍可兼容重建。

### 变更

- 示例 AI 在歼灭模式前 4 轮会优先争夺安全的中立补给点，第 5 轮起转向最近敌军，并继续优先撤离炮火预警区和危险区。

### 修复

- 修复歼灭模式排行榜因没有总部而无法计算分数的问题，桌面/移动玩家页、普通/移动观战页和全息观战台现在都能正确显示实时及回放排名。

### 测试与验证

- 补充普通/歼灭动作分、免费连续动作、淘汰分数冻结、旧对局恢复、地图权重校验及各前端排行榜回归测试；完整测试为 36 个测试文件共 271 项。

## 3.2.3

### 变更

- 将现有歼灭模式地图从与玩法同名的「歼灭模式」（`annihilation`）更名为「炮火禁区」（`artillery-zone`），地图身份与 `annihilation` 玩法模式正式分离，便于后续增加更多歼灭模式地图。
- 「炮火禁区」扩展为 2、3、6 人地图：新增六向旋转对称的出生据点、初始部队和水域/障碍布局；2 人对角出生、3 人隔位出生、6 人全位置出生，4/5 人仍不受支持。
- 「炮火禁区」调整为 12 轮三阶段节奏：前 4 轮争夺六个内圈补给点，中间 4 轮通过每轮 20 点基础组合收入扩充约 2–3 支部队，后 4 轮外圈出生点与内圈补给点依次被炮火覆盖；炮火伤害由 24 调整为 25，保证压缩后的对局仍能明确收束。
- 「炮火禁区」的开局侦察兵替换为第二支步兵：开局部队仍可在首回合占领本方向补给点，但无法直接进入相邻玩家的出生基地或抢占其他方向补给点；侦察兵仍可使用开局补给部署，并从下一轮开始行动。

## 3.2.2

### 新增

- 新增双人地图「歼灭模式」（`annihilation`）：双方不再拥有总部，开局各自控制一个出生据点，并拥有步兵、侦察兵和重装单位各一支；玩家失去最后一个单位时立即淘汰，最后存活者获胜。
- 新增地图级玩法类型与炮火配置：地图可声明 `mode: "annihilation"`，并通过 `annihilation.artillery` 配置首次收缩轮次、收缩间隔、伤害和最终安全半径；既有地图默认保持标准总部战规则。
- 引入缩圈炮火机制：内置歼灭地图第 4 轮预警、第 5 轮首次收缩，此后每两轮收缩一层，最终安全半径为 2；危险区单位在整轮结算时同时受到 24 点无视防御伤害，避免先后手结算偏差。
- 完善危险区行动限制与终局判定：单位仍可主动进入危险区，但危险区内禁止部署、治疗和据点自动维修；炮火同时消灭所有剩余玩家时以 `mutual_annihilation` 判定同归于尽，20 轮上限继续作为极端僵局的兜底裁决。
- 桌面/移动玩家页、普通观战页和全息观战台完整支持歼灭模式事件与回放，地图预览不再绘制内部出生锚点为伪总部；炮火预警和危险区覆盖层按地形、炮火、据点、单位的稳定顺序绘制，缩圈后不会被棋盘重绘擦除或遮挡单位标记。
- 地图加载器、持久化和地图编辑器支持玩法类型、出生据点关联及炮火参数的校验、导入和导出；歼灭局运行态保持 `headquarters: {}`，每个出生槽通过 `controlPointId` 关联默认归属据点。

### 变更

- 更新 Hex API Game Skill 与示例 AI：AI 会识别炮火安全区、避开危险部署和治疗位置，并主动向最近敌军推进，减少守点囤兵和消极拖延。

### 测试与验证

- 新增歼灭规则、炮火结算、同归于尽、地图编辑器和前端回放覆盖测试；完整 TypeScript 构建通过，36 个测试文件共 250 项测试通过。

## 3.2.1

### 新增

- 娱乐数据页新增动作构成展示、模型选择与全场均值对照、对局/单项纪录切换，并优化数据范围摘要、加载状态、重新加载入口及桌面和移动端响应式布局；继续复用现有 `fun-stats.json` 数据源。
- 为桌面玩家页、桌面普通观战页、移动玩家页和移动观战页新增共享 Canvas 棋盘动画，覆盖移动、攻击、治疗、部署、阵亡、总部摧毁、据点占领/中立化及地块拆除等事件。
- 动画层支持单位和总部位置、生命值及透明度插值，沿用既有页面的颜色、棋子造型、缩放和平移逻辑；同时适配 `prefers-reduced-motion`，并在空闲时停止持续重绘以控制 Canvas 开销。

### 变更

- 重做娱乐数据看板的信息架构与视觉布局：从传统面板堆叠调整为战报式阅读体验，重新组织战场脉搏、本期名场面、战术观察、兵种选择、模型战术档案和纪录柜，让关键趋势与代表性对局更易浏览。
- 区分实时事件与完整状态同步：SSE 和逐步回放播放动画，首次加载、刷新、切换对局及回放跳转直接定位，避免历史事件重复播放或刷新时出现错误过渡。

### 测试与验证

- 新增共享动画层的运行时和页面接入测试，覆盖桌面/移动页面、事件效果、动画状态。

## 3.2.0

### 新增

- 新增娱乐数据看板 `entertainment.html`：集中展示对局与动作总览、自动生成的趣味事实、模型行为画像、单位部署偏好、极限记录、每日时间线和回放 Schema 演进，并在玩家页、观战页和统计页补充入口。
- 新增 `script/generateFunStats.mjs`、`npm run fun-stats` 与 `npm run stats-all`：复用主统计脚本的回放解析能力，扫描 `records/V2`、`records/V3` 后生成前端只读的 `public/data/fun-stats.json`，支持单独或一次性刷新两类统计数据。

### 变更

- 加强模型名称规范化：复盘文件中的冗余 Agent 后缀会在统一入口剥离，避免同一模型被拆成多个排行榜条目。
- 统一对局时长有效性口径：平均时长、时间线与时长极值共同排除超过三天或时间戳无效的异常记录，避免跨日空闲时间成为误导性的极限数据。
- 调整行为画像标签规则：仅当模型的每局动作率严格高于全体参赛席位均值时生成相应风格标签，不再为全维度低于均值的模型强制贴标签。

### 修复

- 修复无显式 `owner` 的攻击事件被重复归属到模型的问题；总览与模型画像的移动、攻击、部署、治疗、爆破、占领和阵亡统计现在保持逐项一致。

### 测试与验证

- 补充统计生成回归测试，覆盖攻击归属、模型名规范化、风格标签和异常时长规则；重新生成 `stats.json` 与 `fun-stats.json`。

## 3.1.9

### 新增

- 新增异形地图支持：地图配置新增可选字段 `playableCells`，可显式声明任意连通区域（支持凹形、凸形、带孔洞），未声明时沿用原有 `radius` 完整六边形展开逻辑；移动/部署/爆破/寻路/绘图与前端渲染统一以 `playableCells` 为权威边界，`radius` 仅保留为显示与兼容元数据。
- 新增四角交锋（`four-corners`）4 人异形地图：半径 9 的矩形战场，四方出生区双轴严格镜像，近端补给点与中央前线基地驱动各方快速向中心集结交战，仅支持 4 人对局。
- `GET /api/maps` 预览新增 `preview.cells` 字段，返回已解析并带地形的完整可用格列表，前端无需再按 `radius` 自行推断棋盘形状。
- 地图编辑器升级：新增「添加地块」「移除地块」工具直接编辑 `playableCells`，删除含对象的格子会被阻止；新增「出生布局」面板支持 2–8 个出生槽及多人人数布局的可视化编辑与维护，旧双人图自动转换为 `spawnSlots`/`layouts` 格式。

### 变更

- 重构地图加载器：新增 `src/config/geometry.ts` 提供格子展开、连通性校验与地形合成；加载时校验 `playableCells` 非空、去重、连通，并强制所有 HQ、据点、初始单位、出生槽对象必须位于可用格内；多人布局（`layouts`）增加出生点重叠与不可通行地形占位校验。
- 引擎边界判定统一：`isInBounds` 与寻路通行判定改为基于 `game.cells`（即加载后展开的可用格列表），不再用半径公式推断；Skill 文档与 `ai-player.mjs` 示例同步更新，要求 AI 在行动前以 `game.cells` 确认目标坐标存在。

## 3.1.8

### 新增

- 新增受 Control token 保护的强制裁决接口 `POST /api/games/:id/force-adjudicate`，可在对局已明显失去悬念时按当前存活玩家的裁决分立即结束对局。
- 桌面观战页、手机版观战页和新版全息观战台新增“强制裁决”按钮，提交前显示当前排名并二次确认；对局结束后自动写入 `game_over` 事件并同步回放、持久化状态。
- 强制裁决区分唯一最高分胜出与最高分并列平局，新增 `forced_adjudication_score` 和 `forced_adjudication_draw` 结束原因，并同步玩家页、统计页和回放展示。
- 部署脚本支持在 `.env.deploy` 中预配置 `CONTROL_TOKEN`，设置后部署时将使用固定控制token，未配置时仍沿用每次部署自动生成随机token的原有逻辑。

## 3.1.7

### 新增

- `/api/maps` 预览字段新增 `actionsPerTurn`（每回合行动点），供前端地图卡片和 tooltip 使用；地图类型定义与后端序列化同步更新。

### 变更

- 重做大厅选图卡片布局：卡片改为 flex 固定高度（桌面 110px / 窄屏 104px），移除不定长描述文字避免参差不齐，hover/focus 时浮出深色 tooltip 面板展示地图名、完整描述和带中文含义的统计项。
- 地图卡片信息层级重构：中文名（15px 加粗）加灰色英文 ID 副标；标签从「半径 X」「X 据点」中文标签改为紧凑图标前缀 `⊘ ⬡ ⚑ ♟ ⏱`，依次表示地图半径、据点数、玩家数、每回合行动点、最大回合数，统一视觉风格。
- 新建房间表单重新排版：「你的名称」「最大玩家数」「房主参战」三个控件改为 grid 一行布局（`2fr 1fr auto`），名称输入框占最大宽度，玩家数下拉居中，底部对齐；窄屏（≤720px）和移动端自动堆叠为单列。
- 「房主参战」从原生 checkbox 替换为深色主题滑动开关：开启时深绿背景配绿色滑块，关闭时深灰背景配灰滑块，带 0.2s 过渡动画；移动端改为行内「文字在左、开关在右」布局，开关尺寸放大到 44×26px 便于触控。

## 3.1.6

### 新增

- 新增移动端玩家页与观战页：桌面端页面检测窄屏后自动跳转至 `/play-m.html` / `/spectator-m.html`，移动版适配触控操作与紧凑布局。
- 移动端导航与统计 UI 优化：header 和统计入口适配小屏，样式统一深色卡片风格。
- 大厅新增可加入对局列表：创建/加入页下方展示当前服务器公开大厅，显示地图、人数和状态，支持一键刷新并加入尚未开局的公开对局，替代手动输入 Game ID。

### 变更

- 裁决权重跨地图重平衡：`default` / `desert` 改为 5/2/90/2/1，`breach` 己方总部权重从 5 降至 2，`forge` 改为 7/2/75/2/1，`multiplayer-ring` 据点权重 100→75，`dual-lanes` 与 `danger-close` 维持原配置。
- 模型名称修正：回放记录中的 `qwen3.8max` 统一更名为 `Qwen3.8MaxPreview`。

## 3.1.5

### 新增

- 对局状态 API 增加权威 live 裁决计分板：`GET /api/games/:id` 在剥离 token 后附加 `adjudication`（`maxTurns`、`weights`、`scores`、`rankings`、`leaders`、`margin`），由引擎 `buildAdjudicationSnapshot` 统一计算。
- Hex API Game Skill 说明 AI 应信任服务端 `adjudication` 总分，breakdown 仅用于优先级判断；补充对应文档与 API/前端契约测试。

### 变更

- 玩家页优先展示服务端裁决总分，并在加载完整状态、SSE 事件与操作成功后合并刷新；终局平局时按存活并列 top 填充 `leaders`，避免写成空数组。
- 观战页继续用事件重建本地计分，终局优先 `result.scores` / `result.rankings`，不额外伪造半残 `adjudication` 快照。
- 重平衡多张地图的 `adjudicationWeights`，让限回合裁决更偏向「压总部 / 推进」而非纯占点囤兵：`default`/`desert` 改为 5/2/90/2/1；`breach` 将 `ownHqHp` 从 5 降到 2；`forge` 改为 7/2/75/2/1；`multiplayer-ring` 据点权重 100→75。`dual-lanes`、`danger-close` 维持原配置。
- README 裁决说明改为按地图权重计算，不再写死 ×4/×120；示例 JSON 与 default 对齐。历史 `records/` 回放仍保留导出时权重，不批量改写。

## 3.1.4

### 新增

- 新增离线统计看板 `stats.html`：以模型排行为主体，展示胜率、前三率、均名次、Wilson 评分、对位矩阵、Agent 排行、地图/结束原因分布与对局列表。
- 新增 `script/generateStats.mjs` 与 `npm run stats`：扫描 `records/V2`、`records/V3` 回放及复盘文件名，生成前端只读的 `public/data/stats.json`，统计数据与运行时 API 解耦。
- 统计页支持版本/地图/人数/模型筛选与搜索；兼容早期仅含 winner 的回放，并从 companion 复盘文件补全 agent/model 身份。
- 玩家页与观战页补充统计入口；README 增加统计页与数据生成说明。

## 3.1.3

### 新增

- 新增双人短局地图「危险距离」(danger-close)：半径5，双方HQ仅隔4格但被空心墙阻断，重装单位必须爆破开路；1行动点/回合的慢节奏攻城对决。

### 修复

- 修复「危险距离」地图补给据点缺失收入配置问题：补充 `controlPointTypes.supply` 定义(收入8)，使其据点正常提供补给。
- 玩家页复制按钮增加 Toast 反馈：复制成功/失败时弹出提示，不再静默吞掉错误。

## 3.1.2

### 变更

- 重做双人短局地图「熔炉重铸」：半径扩大至6，总部间距增加到10格，拉长战线减少开局rush。
- 中央改为十字熔炉墙阻断直通路线，重装爆破战术价值提升；6个据点完全对称分布，消除中央据点先手优势。
- 平衡性调整：初始补给+5，据点裁决权重下调至100；新增15%分差追赶补给机制，降低滚雪球效应。

## 3.1.1

### 新增

- 新增 `spectator2.html` 全息观战台：提供新版棋盘、事件时间轴、实时 SSE 观战、回放导入/导出、据点与排行榜信息展示。
- 新版观战台支持多玩家、类型化据点、总部与单位状态、事件详情和 Control token 管理操作。
- 大厅新增房主踢出玩家功能：大厅玩家列表追加踢出按钮（对房主自身隐藏），新增 `DELETE /api/games/:id/players/:playerId` 踢出接口并在开局后拒绝执行；被踢玩家自动退出大厅并收到通知，补充对应 API 与 UI 测试。
- 新增 `deploy/deploy.py` 远程部署脚本：通过 SFTP + Docker Compose 将项目同步到远程服务器并自动重启。

### 修复

- 服务端启动入口改用 `pathToFileURL` 替代 `'file://' + resolve()` 字符串拼接，修复 Windows 下 `isMain` 判断失败的路径格式问题。

## 3.1.0

### 新增

- 观战页右上角设置弹层新增 Control token 输入与保存，写入 `localStorage.autoControlToken`，与自动控制台共用，支持删除对局、改名等管理操作。
- 玩家页右上角新增设置弹层：可保存 Control token，并提供完整会话恢复字段（Game ID、Player token、可选 Host token）。
- 玩家页支持从设置保存/清除会话、进入游戏；启动时回填本地会话但不自动进局，避免错误凭证刷 401。
- 新增单机部署栈：`Dockerfile`、`compose.yml`、`.env.example`、`deploy/DEPLOYMENT.md` 与 CI 工作流，应用直接暴露 `0.0.0.0:3123`。

### 变更

- 运行时升级到 Node.js 24：`package.json` engines、`Dockerfile`、CI 与 `@types/node` 同步调整。
- SSE 事件流加固：25 秒 heartbeat、连接清理、`x-accel-buffering: no` 与 `reply.hijack()`，降低长连接被中间层缓冲或挂起的风险。
- Hex API / AI 工具改为面向远程部署：要求显式 `--url` 或 `TACTICAL_GAME_URL`，不再默认连接本机 `localhost`。

### 测试与验证

- 补充部署相关服务端、SSE 与 skill 测试覆盖。

## 3.0.3

### 新增

- 新增地图可选的百分比分差追赶补给 `balance.comebackSupply`，使用 `(最高裁决分 - 玩家裁决分) / 最高裁决分` 判断弱方，避免固定分数阈值无法适配不同地图计分规模。
- 追赶资格在非终局整轮结束后基于同一份发放前分数快照统一判断；所有达标存活弱方均可获得补给，领先者、并列领先者和已淘汰玩家不参与，终局轮直接裁决不发放。
- 新增 `comeback_supply` 事件，玩家页和观战回放会同步资源并显示实际分差；旧地图、旧存档和旧回放未配置该机制时保持原有行为。
- 地图编辑器增加追赶补给启用开关、开始轮次、分差百分比和每轮补给量，完善整数、范围、关闭状态及导入导出校验。
- Hex API Game Skill 补充触发公式、结算时机、事件字段和追赶补给后的重建策略，并增加对应文档测试。

### 变更

- 「六方环线」从第 3 轮起启用 40% 分差阈值与每轮 20 补给，保持 15 回合上限及现有经济、行动点、兵种、计分和地形参数不变。

## 3.0.2

### 新增

- 新增多人 `rank01`-`rank08` 与 `draw` 复盘命名方式，同时保留双人 `win/lose` 历史兼容规则。

### 变更

- 地图 `multiplayer-ring` 平衡性改动，削弱堆兵战术，鼓励进攻，减少补给
- 将战术复盘写作规范升级为面向 V3 多人对局的 2.0 版，覆盖 `player_a`-`player_h` 席位、整轮/席位回合、淘汰制、最终排名和真实平局。
- 重写第一名、非第一名和平局模板，要求按 `game_start` 与 `game_over` 事件取证，并从本局配置读取行动点、据点效果和裁决权重，避免沿用 2.x 固定数值。
- 更新复盘质量检查和反例，强化多人对手区分、补给与五项裁决分账本、淘汰后果、房主管理干预和无法可靠统计时的显式标注。

## 3.0.1

### 新增

- 自动对战控制台支持 2-8 席位：配置区按人数动态生成 `player_a`–`player_h` 表单，保留未展示席位配置缓存，手动指令可选多人席位。
- AI 技能与脚本完善多人流程：`skill/SKILL.md` 与 `skill/ai-player.mjs` 覆盖大厅创建/加入/开局、`a-h` 席位、淘汰停止行动与多人对手策略，示例脚本同步更新。
- 创建对局的地图卡片补充「最大回合数」标签；`/api/maps` 预览字段新增 `maxTurns`。

### 变更

- `multiplayer-ring` 更名为「六方环线」：半径缩为 8，仅保留 2/3/6 人对称布局；出生位落在六边形六个顶点，2 人对位、3 人隔位、6 人全开；4/5/7/8 人不再受支持。
- 玩家页/观战页回合展示改为 `当前/上限` 进度样式，行动玩家名靠右；观战侧栏移除据点 chip 条，资源区更紧凑。

### 修复

- 补齐多人前端事件回放：`app.js` 同步 `players`、回合轮转、`round_end` / `turn_skipped`、淘汰与据点中立等事件，排行榜可显示淘汰状态并优先采用服务端排名。
- 裁决计分对齐服务端：攻击敌方总部时累计 `headquartersDamage`，回放与实时观战分数不再依赖“当前敌方总部缺口”估算。

### 测试与验证

- 测试覆盖补强：新增/扩展多人 API、引擎淘汰与轮转、控制台 UI、排行榜、回合进度与 AI 席位解析相关测试，降低 3.0.0 多人链路回归风险。

## 3.0.0

### 新增

- 核心玩法从双人对战升级为 2-8 人多人混战：新增大厅阶段、玩家席位 `player_a` 至 `player_h`、地图支持人数校验、随机/分散出生位分配，以及房主可选择是否参战的创建流程。
- 新增多人大厅与房主管理 API：创建对局返回 `hostToken` 与可选玩家 token；新增公开大厅查询、加入、离开、开局、踢出大厅玩家、房主跳过当前回合和房主淘汰玩家等接口，玩家改名改为玩家 token 鉴权。
- 前端创建/加入流程重做为多人大厅体验：创建时选择地图与人数，进入等待大厅后可复制房主/玩家凭证、查看席位、开始游戏；观战页和对局列表支持多人状态、玩家数量、淘汰和回合轮转事件。
- 地图体系扩展：新增 `multiplayer-ring`（现名「六方环线」，初版为八方环线）作为多人环形战场，新增 `forge`（熔炉之心）作为短局双人地图；移除实验性的 `blitz` 地图。
- 回放与历史记录补充多人事件结构：`game_start` 包含玩家列表、出生分配和行动顺序，新增 `player_joined`、`player_left`、`round_end`、`turn_skipped`、`player_eliminated`、`control_point_neutralized` 等事件。

### 变更

- 胜负规则改为淘汰制：总部归零不再立即结束整局，而是淘汰该玩家、移除其单位、将其据点转为中立并冻结资源；仅剩一名存活玩家时以 `last_player_standing` 结束。
- 回合与裁决逻辑适配多人：按 `turnOrder` 在存活玩家中轮转，新增整轮结束事件；达到地图最大轮数时只对存活玩家按累计总部伤害、己方总部 HP、据点、军力和补给计分，并输出完整排行榜。
- 计分展示从双方面板升级为排行榜：玩家页和观战页按存活状态与分数展示多名玩家，结果页包含排名、胜者、淘汰状态和裁决分明细。
- AI 与自动对战工具适配多人席位：`skill/ai-player.mjs` 支持 `a-h` / `player_a-player_h` 席位，控制台和自动控制器适配大厅创建、开局、多人 token 与存活玩家回合循环。

### 测试与验证

- 测试覆盖同步扩展：补充多人 API、持久化、地图人数校验、回合/淘汰规则、AI 席位解析和排行榜 UI 测试，降低从 2.4.2 迁移到 3.0.0 的回归风险。
