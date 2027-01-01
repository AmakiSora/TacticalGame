# penumbra（半影算法）迷雾模式实测测试报告

> 本报告所有数字均由真实引擎 + `sanitizeGameForResponse` 玩家座位投影 + 真实同时分步结算跑出，并由脚本 `temp/render-penumbra-report.mjs` 直接从落盘 JSON/JSONL 计算生成（Wilson 95% 置信区间），不手工转写。算法最终评估使用**纯生产 `DEFAULT_PARAMS`（无任何参数覆盖）**。未运行的项目明确标注「未运行」。

## 1. 环境、版本与代码口径

| 项 | 值 |
|---|---|
| 测试日期 / 时区 | 2026-12-31（本机时区 UTC+8） |
| 操作系统 | Windows_NT 10.0.19045（win32 x64） |
| CPU | 12th Gen Intel(R) Core(TM) i5-12490F（逻辑线程 12；12th Gen i5-12490F 为 6 性能核 / 12 线程） |
| 内存 | 15.86 GiB |
| Node 版本 | v24.16.0（满足仓库 Node >=24 <25 约束） |
| 分支 / 基线 commit | `release/4.2.6`（基于 `release/4.2.5` 基线提交 `6bab8660`；原基于 4.2.1 的交付改动已合并并随 4.2.6 提交；因与 4.2.3 既有 `script/fog-arena.mts` 同名冲突，离线 harness 另存为 `script/fog-arena-penumbra.mts`） |
| 算法注册声明 | `penumbra`，`version: "v1"`，参与者 `algo_penumbra@v1`，`modes: ["fog"]`，`playerCounts: [2, 3, 6]` |
| 对局规则 | 迷雾+同时（`mode: "fog"`），有总部无炮火；2 人 `rulesVersion: fog-2p-v1`，3 人 `rulesVersion: fog-3p-v1`（仅官方竞技场通道标签；离线 `fog-arena` 全部使用同一真实引擎 `commitAndMaybeResolve` 同步结算） |
| 评估链路保密 | 每次 `decide` 输入严格为 `sanitizeGameForResponse(game, { kind: "player", player: seat })`，`ctx` 与线上一致（`ctxMode: "arena"` 时额外带 `decisionSeed/rng` 但 penumbra 不读 rng；`ctxMode: "runner"` 只传 `{ owner, diagnostics }`） |
| 跑批并发 | 强度矩阵 `jobs = 4`（匹配 6 物理核留余量）；性能专批 `jobs = 1`（单进程串行，排除多 worker 相互抢占放大墙钟）；每次 `decide` 墙钟用 `performance.now()` 与线程 CPU `process.threadCpuUsage()` 双口径同时记录 |

## 2. 地图与变体覆盖矩阵

共覆盖仓库全部 **6 张 fog 地图、8 种 fog 布局**（含 `dual-lanes` / `trench-run` 的 `modeOverrides.fog` 变体与 `standoff` 的 2 / 3 / 6 人 fog 变体）。地图有效性从 `createLobby(..., "fog")` 实时读取：

| 地图 ID | 人数 | AP | 视野半径（scout/ranger/infantry/support/heavy） | 揭雾轮次 | 起始补给 | 基础收入 | 最大轮数 |
|---|---:|---:|---|---|---:|---:|---:|
| `fog-harbor` | 2 | 6 | scout:4/ranger:3/infantry:2/support:2/heavy:1 | 全程迷雾（不揭雾） | 120 | 8 | 20 |
| `fog-paths` | 2 | 5 | scout:2/ranger:2/infantry:1/support:1/heavy:1 | 全程迷雾（不揭雾） | 50 | 4 | 20 |
| `fog-crossing` | 3 | 6 | scout:4/ranger:3/infantry:2/support:2/heavy:1 | 22 | 120 | 8 | 24 |
| `dual-lanes` | 2 | 5 | scout:4/ranger:3/infantry:2/support:2/heavy:1 | 全程迷雾（不揭雾） | 208 | 10 | 15 |
| `trench-run` | 2 | 5 | scout:4/ranger:3/infantry:2/support:2/heavy:1 | 18 | 90 | 6 | 20 |
| `standoff` | 2 | 5 | scout:3/ranger:2/infantry:2/support:1/heavy:1 | 16 | 120 | 6 | 18 |
| `standoff` | 3 | 5 | scout:3/ranger:2/infantry:2/support:1/heavy:1 | 16 | 120 | 6 | 18 |
| `standoff` | 6 | 5 | scout:3/ranger:2/infantry:2/support:1/heavy:1 | 16 | 120 | 6 | 18 |

## 3. 种子隔离与迭代纪律（防过拟合）

| 阶段 | 种子基准段 | 用途与是否参与选参 |
|---|---|---|
| 早期基线与结构探索 | `42000`、`43000`、`52000` | 研发早期摸底与候选结构筛选；发现问题阶段种子（如 52000）仅作训练对照，不作最终强度证据 |
| 参数训练段 | `52000`（2p 候选对比）、`86000`（3p 参数校准） | 训练/选参使用（3 个候选 × 3 种子段的完整对照在这里选定 P1 的 2p 参数） |
| 验证段（独立） | `76000`、`78000` | 用于确认候选在不同种子上的泛化表现，不再据此做细粒度权重拟合 |
| **最终测试段（本报告全部正式表格）** | **`100000` 起各批次独立子段（100000 / 102000 / 105000 / 108000 / 109000 / 110000 / 112000–119000）** | **从未参与任何训练或选参**；所有正式测试批使用纯 `DEFAULT_PARAMS`、同一固定版本代码 |

迭代过程中记录的重要方法学教训（已落实到代码/工具防回归）：
- 早期调试曾因诊断字段引用未定义变量抛异常被最外层 `catch` 兜底成 `fallbackLegalAction`，污染了部分摸底胜率；此后所有 sweep 驱动脚本强制检查并汇总 `diagnostics.errors` 与 `diagnostics.fallbacks`，一旦非 0 立即非零退出（fail-fast），本报告所有批次 `errors` / `fallbacks` 均见第 8 节。
- `fog-arena-penumbra.mts` 早期版本 `--suite` 与 `--lineup` 混传会被 `--lineup` 覆盖为 `melee` 模式；本报告多人混合阵容批统一使用 `--mode melee --players N --lineup ...`（或 `--map`），保证只跑目标人数布局。
- `fog-arena-penumbra.mts` 早期 `byMapSlotAndSpec` 桶把整局全部参与者重复计入每个槽位桶；已修复为按 `(map, slot, spec)` 只统计该槽位该参与者的精确记录，并在本报告中同时直接从逐局 JSONL 计算槽位胜率交叉核验。

## 4. 对手阵容与强度标尺

- **官方注册基线**：`fog-scout` v1（启发式基线）与 `random-fog` v1（随机计划基线），均通过注册表加载、只消费各自玩家投影。
- **多样化原型对手（`script/lib/fog-opponents.mjs`，测试专用不进注册表）**：全部只读投影 view 决策；覆盖任务书要求的激进进攻 `arch:aggro-hq`、HQ 突袭 `arch:hq-sniper`、据点控制 `arch:objective`、防守反击 `arch:turtle-counter`、侦察骚扰 `arch:recon-harass`、重装推进 `arch:heavy-roll`、多路混合 `arch:multi-lane`、针对性反制 `arch:adaptive-counter`（分散站位 / 反残影无规则走位）。

原型对手自身相对 `fog-scout` 的强度标尺（同一 `fog-arena-penumbra.mts` harness、相同规则下原型直接对 `fog-scout` 的实测）：

| 原型对手 | 对官方 `fog-scout` 2p 胜率（50 局，5 图各 10 局轮换） | 95% Wilson CI | fog-scout 胜局 / 平局 |
|---|---|---|---|
| `arch:aggro-hq` | 50/50（100.0%） | [92.9%, 100.0%] | 0 / 0 |
| `arch:hq-sniper` | 34/50（68.0%） | [54.2%, 79.2%] | 16 / 0 |
| `arch:objective` | 50/50（100.0%） | [92.9%, 100.0%] | 0 / 0 |
| `arch:turtle-counter` | 37/50（74.0%） | [60.4%, 84.1%] | 13 / 0 |
| `arch:recon-harass` | 42/50（84.0%） | [71.5%, 91.7%] | 8 / 0 |
| `arch:heavy-roll` | 40/50（80.0%） | [67.0%, 88.8%] | 10 / 0 |
| `arch:multi-lane` | 50/50（100.0%） | [92.9%, 100.0%] | 0 / 0 |
| `arch:adaptive-counter` | 46/50（92.0%） | [81.2%, 96.8%] | 4 / 0 |
- **自身与历史参数配置对战**：自身镜像自对弈（`2p-selfplay`）检验座位/槽位公平性；参数历史对照使用 `penumbra-dev-v0`——注意它是**在同一份定稿算法代码上覆盖研发早期窄候选/低预算超参**的对照包装器（`beamWidth2p: 4`、`candPerNode2p: 11`、`maxNodes: 260`、`maxNodes3p: 220`、`repeatMovePenalty: 0`、`warmMaxEvals: 40`、`fillMaxEvals: 32`、`softBudgetMs: 32`、`hardBudgetMs: 50`、`verifyCount: 6`、`verifyBudgetMs: 10`；其中 `algorithmMode: "beam-only"` 为早期遗留字段，定稿代码已不读取该键，即双方共享同一全深度搜索架构与全部信念/模拟/候选修复，差异纯粹是搜索宽度、节点预算、验证次数与重复移动惩罚等超参）。包装器通过同步 `try/finally` 在每次 `decide` 前后调用 `__setTestParams(HIST_V0_PARAMS)` / `__setTestParams(null)`，与生产 `penumbra` 同进程交错对战互不污染参数与缓存（计划缓存键含 `testParamsTag` 命名空间）。

## 5. 2 人局（2p）结果（与 3 人局完全分开统计）

### 5.1 对官方基线 `fog-scout` 与 `random-fog`（每对手每图 100 局，合计每对手 500 局）

**对手 `fog-scout`**：2p 总胜率 499/500（99.8%，95% CI [98.9%, 100.0%]）（对手胜 1，平 0），penumbra 均分 1386.9。

| 地图（2p fog 布局） | 局数 | 胜 / 局数 | 胜率 | 95% Wilson CI | 平局 | penumbra 均分 | 终局原因分布 |
|---|---:|---:|---:|---|---:|---:|---|
| `dual-lanes` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 2366.3 | turn_limit_score:100 |
| `fog-harbor` | 100 | 99/100 | 99.0% | [94.6%, 99.8%] | 0 | 741.5 | turn_limit_score:100 |
| `fog-paths` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 1160.1 | last_player_standing:41，turn_limit_score:59 |
| `standoff` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 1238.4 | turn_limit_score:90，last_player_standing:10 |
| `trench-run` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 1428.4 | last_player_standing:98，turn_limit_score:2 |

按出生槽位拆分（对 `fog-scout`）：

| 地图 | 出生槽 | 局数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `dual-lanes` | `slot_a` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `dual-lanes` | `slot_b` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `fog-harbor` | `slot_east` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `fog-harbor` | `slot_west` | 50 | 49 | 98.0%（CI [89.5%, 99.6%]） |
| `fog-paths` | `slot_east` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `fog-paths` | `slot_west` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `standoff` | `slot_1` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `standoff` | `slot_4` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `trench-run` | `slot_east` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `trench-run` | `slot_west` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |

**对手 `random-fog`**：2p 总胜率 500/500（100.0%，95% CI [99.2%, 100.0%]）（对手胜 0，平 0），penumbra 均分 1873.8。

| 地图（2p fog 布局） | 局数 | 胜 / 局数 | 胜率 | 95% Wilson CI | 平局 | penumbra 均分 | 终局原因分布 |
|---|---:|---:|---:|---|---:|---:|---|
| `dual-lanes` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 3006.3 | last_player_standing:88，turn_limit_score:12 |
| `fog-harbor` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 1554.5 | last_player_standing:88，turn_limit_score:12 |
| `fog-paths` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 1401.4 | last_player_standing:100 |
| `standoff` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 1747.9 | last_player_standing:80，turn_limit_score:20 |
| `trench-run` | 100 | 100/100 | 100.0% | [96.3%, 100.0%] | 0 | 1658.8 | last_player_standing:100 |

按出生槽位拆分（对 `random-fog`）：

| 地图 | 出生槽 | 局数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `dual-lanes` | `slot_a` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `dual-lanes` | `slot_b` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `fog-harbor` | `slot_east` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `fog-harbor` | `slot_west` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `fog-paths` | `slot_east` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `fog-paths` | `slot_west` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `standoff` | `slot_1` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `standoff` | `slot_4` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `trench-run` | `slot_east` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |
| `trench-run` | `slot_west` | 50 | 50 | 100.0%（CI [92.9%, 100.0%]） |

### 5.2 对 8 种多样化原型对手（每对手合计 200 局，每图 40 局，合计 1600 局）

### 原型组 A（激进进攻 / HQ 突袭 / 据点控制 / 防守反击）（测试种子段 102000 起，每对手每图 40 局）

| 对手原型 | 2p 合计胜率（200 局，95% CI） | 分地图胜率（每格 40 局，格式 w/n=胜率%） |
|---|---|---|
| `arch:aggro-hq` | 119/200（59.5%，95% CI [52.6%, 66.1%]）（平 4） | `fog-harbor`: 31/40 (78%)<br>`fog-paths`: 9/40 (23%)<br>`dual-lanes`: 25/40 (63%)<br>`trench-run`: 29/40 (73%)<br>`standoff`: 25/40 (63%) |
| `arch:hq-sniper` | 144/200（72.0%，95% CI [65.4%, 77.8%]）（平 0） | `fog-harbor`: 30/40 (75%)<br>`fog-paths`: 36/40 (90%)<br>`dual-lanes`: 37/40 (93%)<br>`trench-run`: 19/40 (48%)<br>`standoff`: 22/40 (55%) |
| `arch:objective` | 130/200（65.0%，95% CI [58.2%, 71.3%]）（平 0） | `fog-harbor`: 33/40 (83%)<br>`fog-paths`: 40/40 (100%)<br>`dual-lanes`: 17/40 (43%)<br>`trench-run`: 31/40 (78%)<br>`standoff`: 9/40 (23%) |
| `arch:turtle-counter` | 163/200（81.5%，95% CI [75.5%, 86.3%]）（平 1） | `fog-harbor`: 36/40 (90%)<br>`fog-paths`: 26/40 (65%)<br>`dual-lanes`: 30/40 (75%)<br>`trench-run`: 38/40 (95%)<br>`standoff`: 33/40 (83%) |

各原型终局原因与均分汇总：

| 对手原型 | pen 均分 | penumbra 终局原因分布 |
|---|---:|---|
| `arch:aggro-hq` | 1122.7 | last_player_standing:71，turn_limit_score:125，mutual_annihilation:4 |
| `arch:hq-sniper` | 1258.9 | turn_limit_score:90，last_player_standing:110 |
| `arch:objective` | 1079.0 | turn_limit_score:152，last_player_standing:48 |
| `arch:turtle-counter` | 1220.0 | turn_limit_score:161，last_player_standing:38，mutual_annihilation:1 |

### 原型组 B（侦察骚扰 / 重装推进 / 多路混合 / 针对性反制）（测试种子段 105000 起，每对手每图 40 局）

| 对手原型 | 2p 合计胜率（200 局，95% CI） | 分地图胜率（每格 40 局，格式 w/n=胜率%） |
|---|---|---|
| `arch:recon-harass` | 108/200（54.0%，95% CI [47.1%, 60.8%]）（平 0） | `fog-harbor`: 32/40 (80%)<br>`fog-paths`: 21/40 (53%)<br>`dual-lanes`: 17/40 (43%)<br>`trench-run`: 21/40 (53%)<br>`standoff`: 17/40 (43%) |
| `arch:heavy-roll` | 123/200（61.5%，95% CI [54.6%, 68.0%]）（平 0） | `fog-harbor`: 32/40 (80%)<br>`fog-paths`: 20/40 (50%)<br>`dual-lanes`: 40/40 (100%)<br>`trench-run`: 4/40 (10%)<br>`standoff`: 27/40 (68%) |
| `arch:multi-lane` | 136/200（68.0%，95% CI [61.2%, 74.1%]）（平 1） | `fog-harbor`: 32/40 (80%)<br>`fog-paths`: 28/40 (70%)<br>`dual-lanes`: 17/40 (43%)<br>`trench-run`: 30/40 (75%)<br>`standoff`: 29/40 (73%) |
| `arch:adaptive-counter` | 88/200（44.0%，95% CI [37.3%, 50.9%]）（平 0） | `fog-harbor`: 36/40 (90%)<br>`fog-paths`: 2/40 (5%)<br>`dual-lanes`: 10/40 (25%)<br>`trench-run`: 13/40 (33%)<br>`standoff`: 27/40 (68%) |

各原型终局原因与均分汇总：

| 对手原型 | pen 均分 | penumbra 终局原因分布 |
|---|---:|---|
| `arch:recon-harass` | 971.2 | turn_limit_score:166，last_player_standing:34 |
| `arch:heavy-roll` | 1194.1 | last_player_standing:119，turn_limit_score:81 |
| `arch:multi-lane` | 1127.5 | turn_limit_score:143，last_player_standing:56，mutual_annihilation:1 |
| `arch:adaptive-counter` | 980.6 | turn_limit_score:134，last_player_standing:66 |

对原型对手的 2p 出生槽位胜率合并参考（全部原型组对手合并，看 penumbra 在各地图槽位是否有系统性弱点）：

| 地图 | 出生槽 | 局数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `dual-lanes` | `slot_a` | 160 | 114 | 71.3%（CI [63.8%, 77.7%]） |
| `dual-lanes` | `slot_b` | 160 | 79 | 49.4%（CI [41.7%, 57.0%]） |
| `fog-harbor` | `slot_east` | 160 | 130 | 81.3%（CI [74.5%, 86.5%]） |
| `fog-harbor` | `slot_west` | 160 | 132 | 82.5%（CI [75.9%, 87.6%]） |
| `fog-paths` | `slot_east` | 160 | 94 | 58.8%（CI [51.0%, 66.1%]） |
| `fog-paths` | `slot_west` | 160 | 88 | 55.0%（CI [47.3%, 62.5%]） |
| `standoff` | `slot_1` | 160 | 97 | 60.6%（CI [52.9%, 67.9%]） |
| `standoff` | `slot_4` | 160 | 92 | 57.5%（CI [49.8%, 64.9%]） |
| `trench-run` | `slot_east` | 160 | 95 | 59.4%（CI [51.6%, 66.7%]） |
| `trench-run` | `slot_west` | 160 | 90 | 56.3%（CI [48.5%, 63.7%]） |

### 5.3 对历史参数版本 `penumbra-dev-v0` 与自身镜像

- **当前定稿 vs `penumbra-dev-v0`**（每图 60 局共 300 局）：penumbra 胜率 112/300（37.3%，95% CI [32.1%, 42.9%]）（历史版胜 184，平 4）。

| 地图 | 局数 | 当前版胜 | 胜率（95% CI） |
|---|---:|---:|---|
| `dual-lanes` | 60 | 12 | 20.0%（[11.8%, 31.8%]） |
| `fog-harbor` | 60 | 40 | 66.7%（[54.1%, 77.3%]） |
| `fog-paths` | 60 | 8 | 13.3%（[6.9%, 24.2%]） |
| `standoff` | 60 | 8 | 13.3%（[6.9%, 24.2%]） |
| `trench-run` | 60 | 44 | 73.3%（[61.0%, 82.9%]） |

终局原因分布：`turn_limit_score:119，last_player_standing:177，mutual_annihilation:4`。分地图终局原因：
- `fog-harbor`：turn_limit_score:49，last_player_standing:11
- `fog-paths`：last_player_standing:56，turn_limit_score:4
- `dual-lanes`：turn_limit_score:58，last_player_standing:2
- `trench-run`：last_player_standing:57，mutual_annihilation:1，turn_limit_score:2
- `standoff`：last_player_standing:51，mutual_annihilation:3，turn_limit_score:6

**补充外部对手池同种子横向对照（`extra-cmp`，seed base `52000`，两者各打完全相同的 300 局：`fog-scout` / `arch:objective` / `arch:aggro-hq`，每对手每图 20 局）**：

| 外部对手 | 当前定稿胜率 | 早期超参（`penumbra-dev-v0`）胜率 |
|---|---|---|
| `arch:aggro-hq` | 57/100（57.0%，95% CI [47.2%, 66.3%]） | 67/100（67.0%，95% CI [57.3%, 75.4%]） |
| `arch:objective` | 69/100（69.0%，95% CI [59.4%, 77.2%]） | 63/100（63.0%，95% CI [53.2%, 71.8%]） |
| `fog-scout` | 100/100（100.0%，95% CI [96.3%, 100.0%]） | 100/100（100.0%，95% CI [96.3%, 100.0%]） |
| **外部池合计（300 局）** | **226/300（75.3%，95% CI [70.2%, 79.9%]）** | **230/300（76.7%，95% CI [71.6%, 81.1%]）** |

两组外部池胜率的 95% Wilson CI（当前 [70.2%, 79.9%] vs 早期超参 [71.6%, 81.1%]）高度重叠，且两组 `illegal` 均为 0；但两者直接交手时早期超参以 184:112 占优，呈典型的**非传递性（石头剪刀布式风格相克）**。分地图看机制非常清晰：在 `fog-paths`（56/60 局破 HQ）与 `standoff`（51/60 局破 HQ）上，窄候选早拍重攻的参数配置更倾向于持续直线冲击 HQ，恰好惩罚当前定稿偏经济展开与多目标概率权衡在薄视野下的布防空隙（当前版分别仅 8/60、8/60）；而在同为高破拆对抗的 `trench-run`（57/60 局破 HQ）上当前定稿反而以 **44:15** 反杀早期超参，在 `fog-harbor` 也以 **40:20** 大胜，在 `dual-lanes`（58/60 局走 `turn_limit_score` 裁决计分）则是早期超参均分更高（2014.6 vs 1796.5）。这说明**对单一历史超参的直接交手胜率不能等同于绝对强度提升/退步**，必须结合跨对手池胜率、分图终局结构与原型标尺综合判断——本报告因此把两者全部原样呈现，不作选择性报喜。

- **自身镜像自对弈**（2p-selfplay，共 150 局，每图 30 局、双方都是 penumbra；按槽位视角累加 300 席次）：总平局 4 局（2.7%），各图各槽位胜场如下（自对弈 2p 每图对称期望 50% 减去平局分摊）：

| 地图 | 出生槽 | 席次数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `dual-lanes` | `slot_a` | 30 | 25 | 83.3%（[66.4%, 92.7%]） |
| `dual-lanes` | `slot_b` | 30 | 5 | 16.7%（[7.3%, 33.6%]） |
| `fog-harbor` | `slot_east` | 30 | 15 | 50.0%（[33.2%, 66.8%]） |
| `fog-harbor` | `slot_west` | 30 | 15 | 50.0%（[33.2%, 66.8%]） |
| `fog-paths` | `slot_east` | 30 | 13 | 43.3%（[27.4%, 60.8%]） |
| `fog-paths` | `slot_west` | 30 | 14 | 46.7%（[30.2%, 63.9%]） |
| `standoff` | `slot_1` | 30 | 13 | 43.3%（[27.4%, 60.8%]） |
| `standoff` | `slot_4` | 30 | 17 | 56.7%（[39.2%, 72.6%]） |
| `trench-run` | `slot_east` | 30 | 11 | 36.7%（[21.9%, 54.5%]） |
| `trench-run` | `slot_west` | 30 | 18 | 60.0%（[42.3%, 75.4%]） |

## 6. 3 人局（3p）结果（独立统计）

3 人迷雾有两个布局：`fog-crossing`（原 3 人图，AP6，24 轮，第 22 轮揭雾）与 `standoff` 的 fog 变体 3 人布局（AP5，18 轮，第 16 轮揭雾）。胜率基准参考：三人自由混战若完全对称，单座位期望胜率约 **33.3%**；而 `1 vs 2` 对阵两个相同强对手时，孤家寡人的对称基准同样约 33.3%（两名对手各 ~33.3%，若二对一围剿则单人更低）。

### 6.1 `penumbra` 1 席 vs 两名同种基线对手（`--suite 3p`，每对手每图 80 局，每对手合计 160 局）

**两名对手均为 `fog-scout`**：penumbra 1v2 总胜率 122/160（76.3%，95% CI [69.1%, 82.2%]）（两名对手合计胜 38，平 0）。

| 地图（3p） | 局数 | penumbra 胜局 | penumbra 胜率（95% CI） | 平局 | penumbra 均分 | 终局原因分布 |
|---|---:|---:|---|---:|---:|---|
| `fog-crossing` | 80 | 48 | 60.0%（[49.0%, 70.0%]） | 0 | 525.1 | turn_limit_score:80 |
| `standoff` | 80 | 74 | 92.5%（[84.6%, 96.5%]） | 0 | 980.3 | turn_limit_score:80 |

penumbra 出生槽位拆分（vs 两名 `fog-scout`）：

| 地图 | 出生槽 | 局数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `fog-crossing` | `slot_east` | 27 | 20 | 74.1%（CI [55.3%, 86.8%]） |
| `fog-crossing` | `slot_northwest` | 26 | 13 | 50.0%（CI [32.1%, 67.9%]） |
| `fog-crossing` | `slot_south` | 27 | 15 | 55.6%（CI [37.3%, 72.4%]） |
| `standoff` | `slot_1` | 27 | 23 | 85.2%（CI [67.5%, 94.1%]） |
| `standoff` | `slot_3` | 26 | 25 | 96.2%（CI [81.1%, 99.3%]） |
| `standoff` | `slot_5` | 27 | 26 | 96.3%（CI [81.7%, 99.3%]） |

**两名对手均为 `random-fog`**：penumbra 1v2 总胜率 160/160（100.0%，95% CI [97.7%, 100.0%]）（两名对手合计胜 0，平 0）。

| 地图（3p） | 局数 | penumbra 胜局 | penumbra 胜率（95% CI） | 平局 | penumbra 均分 | 终局原因分布 |
|---|---:|---:|---|---:|---:|---|
| `fog-crossing` | 80 | 80 | 100.0%（[95.4%, 100.0%]） | 0 | 1807.0 | turn_limit_score:63，last_player_standing:17 |
| `standoff` | 80 | 80 | 100.0%（[95.4%, 100.0%]） | 0 | 2484.6 | last_player_standing:37，turn_limit_score:43 |

penumbra 出生槽位拆分（vs 两名 `random-fog`）：

| 地图 | 出生槽 | 局数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `fog-crossing` | `slot_east` | 27 | 27 | 100.0%（CI [87.5%, 100.0%]） |
| `fog-crossing` | `slot_northwest` | 26 | 26 | 100.0%（CI [87.1%, 100.0%]） |
| `fog-crossing` | `slot_south` | 27 | 27 | 100.0%（CI [87.5%, 100.0%]） |
| `standoff` | `slot_1` | 27 | 27 | 100.0%（CI [87.5%, 100.0%]） |
| `standoff` | `slot_3` | 26 | 26 | 100.0%（CI [87.1%, 100.0%]） |
| `standoff` | `slot_5` | 27 | 27 | 100.0%（CI [87.5%, 100.0%]） |

### 6.2 3 人混合原型阵容（每个 lineup 三方各占 1 席，共 2 张 3p 图 × 90 局 = 180 局 / lineup）

**阵容 `penumbra,fog-scout,arch:objective`**（n = 180 局，三方互不重复席位，胜率相加约 100%，对称基准 33.3%）：

| 参与者 | 出场局数 | 胜局 | 胜率 | 95% Wilson CI | 平均每局名次 |
|---|---:|---:|---:|---|---:|
| `penumbra` | 180 | 87 | 48.3% | [41.1%, 55.6%] | 1.74 |
| `arch:objective` | 180 | 79 | 43.9% | [36.8%, 51.2%] | 1.71 |
| `fog-scout` | 180 | 14 | 7.8% | [4.7%, 12.6%] | 2.55 |

**阵容 `penumbra,arch:aggro-hq,arch:objective`**（n = 180 局，三方互不重复席位，胜率相加约 100%，对称基准 33.3%）：

| 参与者 | 出场局数 | 胜局 | 胜率 | 95% Wilson CI | 平均每局名次 |
|---|---:|---:|---:|---|---:|
| `arch:aggro-hq` | 180 | 82 | 45.6% | [38.4%, 52.8%] | 1.83 |
| `penumbra` | 180 | 65 | 36.1% | [29.5%, 43.4%] | 2.06 |
| `arch:objective` | 180 | 33 | 18.3% | [13.4%, 24.6%] | 2.11 |

**阵容 `penumbra,arch:turtle-counter,arch:recon-harass`**（n = 180 局，三方互不重复席位，胜率相加约 100%，对称基准 33.3%）：

| 参与者 | 出场局数 | 胜局 | 胜率 | 95% Wilson CI | 平均每局名次 |
|---|---:|---:|---:|---|---:|
| `penumbra` | 180 | 117 | 65.0% | [57.8%, 71.6%] | 1.52 |
| `arch:turtle-counter` | 180 | 35 | 19.4% | [14.3%, 25.8%] | 2.10 |
| `arch:recon-harass` | 180 | 28 | 15.6% | [11.0%, 21.6%] | 2.38 |

## 7. 6 人局（`standoff` fog 变体 6 人布局）

6 人局完全对称基准胜率 = **1/6 ≈ 16.7%**。`local-worker.ts` 的 `parsePlayerCount` 仅支持 2 / 3（因此官方 `round_robin.py` 三人上限也是 3），6 人测试全部在本地真实引擎 + 玩家投影 + `commitAndMaybeResolve` 真实同步结算下进行。

**6 人阵容 `penumbra,arch:aggro-hq,arch:objective,arch:turtle-counter,arch:recon-harass,arch:heavy-roll`**（n = 60 局，每 6 局轮换一次槽位 → 每席 10 局；完全对称期望胜率 16.7%）：

| 参与者 | 出场 | 胜局 | 胜率 | 95% Wilson CI | 平均名次（按各席排名均值） |
|---|---:|---:|---:|---|---:|
| `arch:heavy-roll` | 60 | 23 | 38.3% | [27.1%, 51.0%] | 2.52 |
| `arch:objective` | 60 | 16 | 26.7% | [17.1%, 39.0%] | 2.47 |
| `arch:aggro-hq` | 60 | 10 | 16.7% | [9.3%, 28.0%] | 3.53 |
| `penumbra` | 60 | 6 | 10.0% | [4.7%, 20.1%] | 4.17 |
| `arch:turtle-counter` | 60 | 4 | 6.7% | [2.6%, 15.9%] | 3.63 |
| `arch:recon-harass` | 60 | 1 | 1.7% | [0.3%, 8.9%] | 4.68 |

penumbra 在该 6 人阵容中的各槽位表现（每槽 10 局）：

| 地图 | 出生槽 | 局数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `standoff` | `slot_1` | 10 | 1 | 10.0%（CI [1.8%, 40.4%]） |
| `standoff` | `slot_2` | 10 | 0 | 0.0%（CI [0.0%, 27.8%]） |
| `standoff` | `slot_3` | 10 | 0 | 0.0%（CI [0.0%, 27.8%]） |
| `standoff` | `slot_4` | 10 | 2 | 20.0%（CI [5.7%, 51.0%]） |
| `standoff` | `slot_5` | 10 | 3 | 30.0%（CI [10.8%, 60.3%]） |
| `standoff` | `slot_6` | 10 | 0 | 0.0%（CI [0.0%, 27.8%]） |

**6 人阵容 `penumbra,fog-scout,arch:hq-sniper,arch:heavy-roll,arch:multi-lane,arch:adaptive-counter`**（n = 60 局，每 6 局轮换一次槽位 → 每席 10 局；完全对称期望胜率 16.7%）：

| 参与者 | 出场 | 胜局 | 胜率 | 95% Wilson CI | 平均名次（按各席排名均值） |
|---|---:|---:|---:|---|---:|
| `arch:hq-sniper` | 60 | 31 | 51.7% | [39.3%, 63.8%] | 1.77 |
| `arch:adaptive-counter` | 60 | 11 | 18.3% | [10.6%, 29.9%] | 3.57 |
| `penumbra` | 60 | 10 | 16.7% | [9.3%, 28.0%] | 3.27 |
| `fog-scout` | 60 | 3 | 5.0% | [1.7%, 13.7%] | 3.55 |
| `arch:heavy-roll` | 60 | 3 | 5.0% | [1.7%, 13.7%] | 4.12 |
| `arch:multi-lane` | 60 | 2 | 3.3% | [0.9%, 11.4%] | 4.73 |

penumbra 在该 6 人阵容中的各槽位表现（每槽 10 局）：

| 地图 | 出生槽 | 局数 | 胜局 | 胜率（95% CI） |
|---|---|---:|---:|---|
| `standoff` | `slot_1` | 10 | 0 | 0.0%（CI [0.0%, 27.8%]） |
| `standoff` | `slot_2` | 10 | 1 | 10.0%（CI [1.8%, 40.4%]） |
| `standoff` | `slot_3` | 10 | 4 | 40.0%（CI [16.8%, 68.7%]） |
| `standoff` | `slot_4` | 10 | 1 | 10.0%（CI [1.8%, 40.4%]） |
| `standoff` | `slot_5` | 10 | 1 | 10.0%（CI [1.8%, 40.4%]） |
| `standoff` | `slot_6` | 10 | 3 | 30.0%（CI [10.8%, 60.3%]） |

## 8. 合法性、异常与稳定性汇总

| 指标 | 实测值 |
|---|---:|
| 离线矩阵总局数（含 2p 自对弈与性能专批，全部 8 布局覆盖） | 4206 |
| 非法入队被拒次数（目标 0；任何座位） | 0 |
| 未正常完赛局数（超 maxTurns+ 轮守卫未完赛，目标 0） | 0 |
| penumbra 的 decide 总调用次数（按 seatStats 累计） | 462966 |
| penumbra 提前提交（返回 null 时队列未满）次数 | 0（其中空队列提交 0 次） |
| penumbra 未捕获异常被兜底次数 `diag.errors`（目标 0） | 0 |
| penumbra 兜底动作使用次数 `diag.fallbacks`（目标 0） | 0 |
| 全部离线批次墙钟最大值（penumbra 所有 decide，含 jobs=4） | 155.331 ms |
| 全部离线批次线程 CPU 最大值（penumbra 所有 decide） | 94.000 ms |
| 墙钟 >100ms 次数（penumbra） / 线程 CPU >100ms 次数 | 2 / 0 |

## 9. 性能压测完整统计（p50 / p90 / p95 / p99 / max、节点、模拟、缓存命中）

### 9.1 单进程串行专批（`jobs = 1`，无多 worker 并发抢占）

该批次覆盖全部 8 种 fog 布局（`fog-crossing` 半径 9 最大图、3 人 `fog-crossing`、6 人 `standoff` 等）与 3 类对手（`fog-scout`、`arch:objective`、`arch:aggro-hq`），每次 `decide` 记录墙钟和线程 CPU。

**计数口径说明**：`decide` 总调用次数（`timing.count`）= 有效计划请求次数（`cacheHit + cacheMiss`）+ **队列已排满 AP 后的早退调用次数**。原因是 harness 模拟 runner 循环直到 `decide` 返回 `null` 才结束本轮入队：每次完整计划把队列填满到 `apLimit` 后，下一次循环会再调一次 `decide`，算法在 `queue.length >= apLimit` 处立即返回 `null`（不查缓存、不置 `cacheHit/cacheMiss`、耗时微秒级）。**缓存命中率统一按有效计划请求计算，即 `cacheHit / (cacheHit + cacheMiss)`**（已用单局实测确认无缓存标志的调用全部发生在 `qlen == AP`）。

- **场景 arena ctx（`ctx` 含 `decisionSeed/rng/diagnostics`）**：共 144 局、16183 次 penumbra decide 调用——其中有效计划请求 13617 次（新求解 2566 次、缓存命中 11051 次，**有效请求缓存命中率 81.2%**），另有 2566 次为队列已满 AP 时的立即 `null` 早退（微秒级返回）。
  - **墙钟 `performance.now()`（ms）**：p50=0.016，p90=23.259，p95=32.114，p99=47.245，**max=70.75**（均值 4.48；>80ms 次数 0，**>100ms 次数 0**）。
  - **线程 CPU `process.threadCpuUsage()`（ms）**：p50=0，p90=16，p95=31，p99=47，**max=79**（均值 4.443；**>100ms 次数 0**）。
  - **搜索量与预算**：新求解平均节点数 = 257.1，平均情景单步模拟次数 = 873.5；束搜索未因墙钟安全闸提前中断、完整推进到末层 `maxSuffix` 的新求解比例 `completedFullDepth / cacheMiss` = 99.96%（工作量均摊层宽缩窄属于正常设计路径，不计中断；截断布尔标记 `truncated` 由算法写入 `diagnostics.truncated`，逐次截断计数见 9.3 独立压测脚本的 `truncatedFresh` 实测列——harness 的 `diag` 仅累加数值型诊断字段，不累加布尔标记）。
- **场景 线上 runner ctx（`ctx` 只含 `{ owner, diagnostics }`）**：共 32 局、3524 次 penumbra decide 调用——其中有效计划请求 2966 次（新求解 558 次、缓存命中 2408 次，**有效请求缓存命中率 81.2%**），另有 558 次为队列已满 AP 时的立即 `null` 早退（微秒级返回）。
  - **墙钟 `performance.now()`（ms）**：p50=0.017，p90=24.491，p95=33.556，p99=53.887，**max=71.291**（均值 4.842；>80ms 次数 0，**>100ms 次数 0**）。
  - **线程 CPU `process.threadCpuUsage()`（ms）**：p50=0，p90=31，p95=31，p99=62，**max=78**（均值 4.772；**>100ms 次数 0**）。
  - **搜索量与预算**：新求解平均节点数 = 257.5，平均情景单步模拟次数 = 875.2；束搜索未因墙钟安全闸提前中断、完整推进到末层 `maxSuffix` 的新求解比例 `completedFullDepth / cacheMiss` = 99.82%（工作量均摊层宽缩窄属于正常设计路径，不计中断；截断布尔标记 `truncated` 由算法写入 `diagnostics.truncated`，逐次截断计数见 9.3 独立压测脚本的 `truncatedFresh` 实测列——harness 的 `diag` 仅累加数值型诊断字段，不累加布尔标记）。

### 9.2 各强度批次中的 penumbra 耗时与缓存指标（`jobs = 4`）

| 批次 | 局数 | decide 次数 | 缓存命中率 | 墙钟 p50 / p95 / p99 / max (ms) | CPU p95 / max (ms) | 墙钟 >100ms 次数 | CPU >100ms 次数 |
|---|---:|---:|---:|---|---|---:|---:|
| `2p-baselines` | 1000 | 86841 | 80.9% | 0.021 / 30.028 / 44.389 / 87.242 | 31 / 79 | 0 | 0 |
| `2p-arch-group1` | 800 | 83568 | 80.9% | 0.021 / 33.047 / 47.188 / 155.331 | 31 / 94 | 2 | 0 |
| `2p-arch-group2` | 800 | 85255 | 80.9% | 0.021 / 34.951 / 51.039 / 75.353 | 32 / 79 | 0 | 0 |
| `2p-vs-history` | 300 | 28569 | 81.0% | 0.022 / 36.388 / 59.729 / 83.839 | 32 / 79 | 0 | 0 |
| `3p-baselines` | 320 | 42866 | 82.1% | 0.024 / 44.68 / 59.544 / 85.115 | 47 / 94 | 0 | 0 |
| `3p-mix1` | 180 | 24800 | 82.1% | 0.025 / 46.423 / 59.7 / 74.686 | 47 / 79 | 0 | 0 |
| `3p-mix2` | 180 | 24562 | 82.1% | 0.024 / 48.99 / 61.793 / 88.807 | 47 / 79 | 0 | 0 |
| `3p-mix3` | 180 | 24780 | 82.1% | 0.025 / 52.909 / 64.928 / 91.749 | 47 / 93 | 0 | 0 |
| `6p-mix1` | 60 | 4962 | 80.0% | 0.027 / 63.481 / 70.577 / 74.9 | 63 / 79 | 0 | 0 |
| `6p-mix2` | 60 | 5370 | 80.0% | 0.027 / 60.547 / 70.181 / 74.154 | 62 / 79 | 0 | 0 |

补充解读 `2p-arch-group1` 的 2 次墙钟 >100ms：该批墙钟 max = 155.331ms，但**同一次调用的线程 CPU 以及全批 CPU max 仅为 94ms**（整批 CPU >100ms 次数 = 0），且其余 12 个离线批次墙钟 max 全部 ≤91.75ms。这 2 次是 `jobs=4` worker 并行负载叠加系统进程调度造成的 OS 抢占等待（墙钟虚高而 CPU 时间未超预算），不是算法计算量失控——无抢占时下面的 9.3 独立压测与 9.1 串行专批都给出干净证明。

### 9.3 独立串行双口径硬指标压测脚本（`script/penumbra-perf-check.mts`，正式交付脚本）

运行方式：`node --import tsx script/penumbra-perf-check.mts`（运行环境 12th Gen Intel(R) Core(TM) i5-12490F，Node v24.16.0，耗时 52.7s，退出码 0）。与单元测试不同，该脚本在**完全无并行测试进程抢占**的前台串行环境下运行，对每一次 `decide` 同时测量 `performance.now()` 墙钟与 `process.threadCpuUsage()` 线程 CPU，并在结束时**硬断言 `wallOver100 === 0 && cpuOver100 === 0 && errors === 0 && illegal === 0`（任一不满足即以退出码 1 失败）**。

| 场景 | decide 次数 | 全新求解次数 | 缓存命中率 | 墙钟 p50 / p90 / p95 / p99 / max (ms) | CPU p95 / max (ms) | 墙钟 >100ms | CPU >100ms | 截断新求解 | 异常/兜底/非法 | 新求解均节点 / 均模拟 |
|---|---:|---:|---:|---|---|---:|---:|---:|---|---|
| **总体合并** | 5980 | 1244 | 79.2% | 0.015 / 29.688 / 39.786 / 54.178 / **69.183** | 47 / 79 | **0** | **0** | 4 | 0/0/0 | 248.7 / 845.3 |
| A：全 8 布局真实对局滚动压测 | 5836 | 1100 | 81.2% | 0.014 / 27.694 / 37.246 / 52.635 / **69.183** | 32 / 63 | **0** | **0** | 1 | 0/0/0 | 261.9 / 888.8 |
| B：30+ 单位多重信念+残影+幽灵+HQ 受袭+随机队列前缀极端合成（100% 新求解，缓存强制隔离） | 144 | 144 | 0.0% | 32.137 / 55.76 / 64.587 / 65.732 / **65.98** | 63 / 79 | **0** | **0** | 3 | 0/0/0 | 148.1 / 513 |

可见即便在 **100% 新求解、零缓存命中** 的 144 次极端合成局面下，墙钟 max 仍只有 **65.98ms**，CPU max **79ms**。

### 9.4 全量并行 `npm test` 中的性能压测用例表现（多测试文件并发高负载下）

| 压测子项 | decide 次数 / 新求解 | 缓存命中率 | 墙钟 p50 / p95 / p99 / max (ms) | CPU p95 / max (ms) | 失败/非法 |
|---|---|---|---|---|---|
| heavy-3p 多重信念极端压测 | 24 / 24 | 0%（全冷启动） | 48.479 / 76.264 / 96.306 / 96.306 | 62 / 63 | 0 / 0 |
| 6p 拥挤中盘高频压测 | 36 / 6 | 66.7% | 0.064 / 59.943 / 63.776 / 63.776 | 47 / 62 | 0 / 0 |
| 2p 长局稳态（80% 预期缓存命中） | 240 / 40 | 83.3% | 0.058 / 63.6 / 68.116 / 78.959 | 62 / 78 | 0 / 0 |

该轮 `penumbra-perf.test.ts` 3 个用例与 `penumbra-selfplay.test.ts` 4 个用例在 219 文件全量并发 `npx vitest run --maxWorkers=2` 中**全部通过**。`penumbra-perf.test.ts` 对每次调用硬断言线程 CPU ≤100ms（同时打印墙钟 max），`penumbra-selfplay.test.ts` 对整局 penumbra 调用硬断言 `maxCpuMs ≤100ms` 与 0 非法/0 异常/0 兜底，文件注释中写明了并行 vitest 下 OS 抢占影响墙钟 max 的原因；无并发抢占下的逐次墙钟 ≤100ms 硬断言由上方 9.3 独立脚本负责。4.2.8 起并发运行的墙钟不再设断言、覆盖率插桩模式跳过时间上限断言，见 4.2.8 发布说明。

## 10. 自动化测试、构建与官方通道验证结果

### 10.1 构建、静态检查、全量 vitest、迷雾保密专项与 RL Python 测试（最终代码上的真实运行）

| 命令 / 套件 | 退出码 | 实测结果 |
|---|---:|---|
| `npm run build`（`tsc`） | **0** | TypeScript 编译零错误（日志 `temp/final-build.log`） |
| `npx vitest run --maxWorkers=2`（全量 vitest，无任何排除） | **0** | **219 个测试文件全部通过（219 passed），2,637 个用例全部通过（2,637 passed）**，耗时 302.98s（4.2.6 合并整合后本机复跑）。相对基线 4.2.5 的 213 文件 / 2,601 例，净增 **6 个测试文件 / 36 个用例**（下表 6 个新文件共 34 例 + `registry.test.ts` 新增 1 例 + `arena-eval.test.ts` 新增 1 例），未删除或 skip 任何既有用例 |
| `npm run lint`（`biome lint .`） | **0** | **294 个文件检查通过，0 错误**（`temp/biome-lint.log`） |
| `npm run check-version` | **0** | 版本引用全部一致为 `4.2.6`（已运行 `npm run version 4.2.6` 统一 bump） |
| `npm run check-readme` | **0** | README 与 `skill/` 漂移检查通过 |
| AGENTS.md 指定迷雾专项 + `local-worker`（`tests/engine/fog-*`、`tests/api/fog-*`、`tests/config/fog-map*`、`tests/public/fog-*`、`tests/rl/local-worker.test.ts`） | **0** | **20 个测试文件 / 331 个用例全部通过**（`temp/fog-suites.log`）。覆盖 player / spectator / public 三观者下状态、非 SSE 事件列表与 SSE 实时帧保密，以及终局后 public 无需令牌全量公开（含携带无效/他局观战令牌仍返回全量、不返回 401）。本次 **`src/` 目录零改动**（服务端迷雾投影完全未改），上述用例原样全绿 |
| `npm run test:rl`（`rl/.venv` Python 3.14.5，含 `torch` 与 `gymnasium`） | **0** | **483 passed, 18 skipped in 27.79s**（`temp/test-rl-full.log`），含更新后的 `tests/rl/test_round_robin_modes.py`（验证 `discover_algorithms(ROOT, "fog", 2/3)` 均发现 `penumbra` 且不混入非 fog 算法）。其中 torch-free 子集（10 个文件）另单独复跑 **97 passed**（`temp/pytest-torchfree.log`） |
| `node --import tsx script/penumbra-perf-check.mts`（独立串行双口径硬指标压测） | **0** | **5,980 次 decide 全部同时满足墙钟 ≤100ms 且线程 CPU ≤100ms**（墙钟 max **69.183ms**，CPU max **79ms**，`temp/perf-check-standalone.json`，明细见 9.3 节） |

新增的 6 个 `tests/algorithms/penumbra*.test.ts` 文件构成（用例数取自最终 `npm test` 输出）：

| 测试文件 | 用例数 | 覆盖内容 |
|---|---:|---|
| `tests/algorithms/penumbra.test.ts` | 8 | 单元与集成：注册元数据、决策确定性、只读输入深冻结不变性、缓存一致性与前缀对齐、缓存命中首动作一致性、attack/demolish/heal/deploy 等候选产出与真实 planning 入队复核 |
| `tests/algorithms/penumbra-equivariance.test.ts` | 3 | 60° 旋转与三方座位置换等变性（含出生槽坐标与内部整数等变键排序），排除座位/朝向偏置 |
| `tests/algorithms/penumbra-perf.test.ts` | 3 | 性能压测：heavy-3p 30+ 单位多重信念合成高压、6p standoff 拥挤中盘、2p 长局持续稳态（含缓存命中率、CPU 硬上限与完整墙钟分位数统计） |
| `tests/algorithms/penumbra-sim.test.ts` | 9 | 模拟器差分测试：全部 8 种 fog 布局多轮整轮逐值对拍真实引擎（prngState、位置/HP/存活、HQ、补给、CP、stats、冻结分、outcomes 类型/状态/原因/顺序零偏差）；planning 3,600 随机候选合法性 100% 一致；attackLock 追踪/逃逸、冲突级联、折扣部署、爆破步序、先奶后攻/互杀/HQ 淘汰/裁决终局语义 |
| `tests/algorithms/penumbra-fairness.test.ts` | 7 | 公平性与信息隔离：源码正则禁 env/globalThis/Math.random/Date.now/rngState/他人队列字段/地图与座位硬编码；运行期扰动敌方秘密队列、隐藏单位、rngState/tokens 等后玩家投影与 penumbra 输出逐字节不变 |
| `tests/algorithms/penumbra-selfplay.test.ts` | 4 | 真实引擎同步结算整局自对弈与基线对抗：全 8 种 fog 布局整局完赛 0 非法/0 异常兜底、对 fog-scout/random-fog 胜率（2p/3p 分开并附 Wilson CI）、固定种子 + 相同实体 UUID 序列 + 工作量预算下整局逐动作精确重放（消除引擎 randomUUID 平局 tie-break 与基线跨局记忆噪声） |
| `tests/algorithms/registry.test.ts`（修改） | 10（+1） | 三人算法名单与人数声明断言加入 `penumbra`（`[2, 3, 6]`），新增 `registers penumbra for fog only with two/three/six-player support` |
| `tests/api/arena-eval.test.ts`（修改） | 69（+1） | 保留「手动只指定 2 个 fog 算法仍返回 `invalid_participants`」负向断言；新增「默认 3 人 fog 批（`standoff`，自动纳入全部 ≥3 个支持三人的 fog 算法）正常 200 启动」正向用例 |
| `tests/rl/test_round_robin_modes.py`（修改） | pytest 内断言 | 2 人与 3 人 fog 发现集合断言加入 `penumbra` |

#### 诚实声明：未运行或不适用的项目

- `npm run version`：已运行 `npm run version 4.2.6`，当前分支 `release/4.2.6` 的 6 处版本引用已统一为 `4.2.6`，`npm run check-version` 通过。
- `npm run stats-all` / `arena-leaderboard` / `arena-stats`：**未运行**。遵守 AGENTS.md 约束，绝不覆盖已跟踪的 `public/data/*.json`（已核实 `git status` 中 `public/` 零改动）。官方通道冒烟的所有批次均显式传入 `--stats-file temp/eval-official/*.jsonl`，**未向 `arena/matches.jsonl` 追加任何记录**（该文件 mtime 停留在本次测试前的 `11:43:40`；每局明细正常写入 gitignored 的 `arena/details/`）。因此本报告不使用也不重算正式竞技场 Elo 榜单 JSON——全部强度结论来自下文本地真实引擎大规模离线跑批（`fog-arena-penumbra.mts`）与独立官方 `local-worker` 通道小批实测。
- `npm run build:frontend`：**未运行**。本次未改动任何 `public/` 前端代码或静态资源，前端构建产物与基线完全相同；TypeScript 编译由 `npm run build` 完整验证。
- 线上生产服务器 / Docker 部署实测：**未运行**（本地交付任务，未触达部署）。线上 runner 语义等价性通过两条路径验证：① `perf-serial-runner-ctx` 批次只传线上 runner 同款 `ctx = { owner, diagnostics }`；② 官方 `rl/training/local-worker.ts` worker 进程实测（见 10.2 节）。
- 关于「每次 decide ≤100ms」的双口径说明：算法内部有 `softBudgetMs = 48ms`（束循环安全闸）与 `hardBudgetMs = 72ms`（绝对截止）+ 固定节点/评估次数确定性预算。当同机并行跑十几个重 CPU 测试进程超卖 6 物理核时，单次 `decide` 的**墙钟**可能因 OS 调度等待出现 >100ms 尖峰，而**线程 CPU 时间**（真实计算量）始终 ≤94ms。无并发干扰时，独立串行压测 5,980 次（含极端 30+ 单位多重信念合成局面）与官方 worker 4,927 次决策的**墙钟 max 分别为 69.183ms 和 71.314ms，全部 ≤100ms**（串行离线整局性能专批最大也仅 71.291ms）。

### 10.2 官方竞技场链路（`local-worker.ts` + `round_robin.py` + `evaluate_cross.py`）实测

以下结果全部通过官方 Python 编排器（使用仓库 `rl/.venv` Python）调用官方 `rl/training/local-worker.ts` worker 进程执行；worker 内部对每个 fog 决策调用服务端 `sanitizeGameForResponse` 投影，并用 `performance.now()` 实测 `decisionMs`、采集算法自报的 `diagnostics.truncated`。

#### (a) dry-run 计划发现与组批校验

- `round_robin.py --mode fog --maps fog-harbor,fog-paths,trench-run,standoff --algorithms penumbra,fog-scout,random-fog --games 12 --dry-run`：
  - 退出码 **0**；确认 2 人迷雾批正常列出 3 个参评算法（`algo_penumbra@v1`、`algo_fog-scout@v1`、`algo_random-fog@v1`）与 `rulesVersion` 分组计划。
- `round_robin.py --mode fog --player-count 3 --maps fog-crossing,standoff --algorithms penumbra,fog-scout,random-fog --games 6 --dry-run`：
  - 退出码 **0**；确认三人迷雾批（`fog-3p-v1`，含 `standoff` 的三人 fog 布局）正常通过「≥3 个 fog 算法」准入并生成六局双向轮换 manifest 计划（penumbra 加入前该步会因不足 3 个算法被拒）。

#### (b) 官方通道真实完赛结果（共 56 局，全部记录 `mode` = `"fog"`）

| 子批 | 总局数 | 地图与阵容说明 | penumbra 出场 / 胜局 |
|---|---:|---|---|
| 官方 `round_robin` 2p 实跑（`rr-real-2p`） | 36 | `fog-harbor` / `fog-paths` 上 `penumbra`、`fog-scout`、`random-fog` 两两配对换座循环（其中 `fog-scout` vs `random-fog` 的 12 局无 penumbra 出场） | 出场 24 局，胜 **24/24**（95% CI [86.2%, 100.0%]） |
| 官方 `round_robin` 3p 实跑（`rr-real-3p`） | 12 | `fog-crossing` 与 `standoff`（fog 变体三人布局）各 6 局双向轮换，固定阵容 `fog-scout / penumbra / random-fog`（三人混战对称基准 33.3%） | 出场 12 局，胜 **12/12**（95% CI [75.8%, 100.0%]） |
| 官方 `evaluate_cross.py`（`standoff` fog 变体，`--mode fog`） | 4 | `standoff --mode fog`：penumbra 对 `random-fog` 4 局（正反换座） | 出场 4 局，胜 **4/4**（95% CI [51.0%, 100.0%]） |
| 官方 `evaluate_cross.py`（`fog-harbor`） | 4 | `fog-harbor`：penumbra 对 `random-fog` 4 局（正反换座） | 出场 4 局，胜 **4/4**（95% CI [51.0%, 100.0%]） |
| **合计** | **56** | penumbra 出场 44 局（2p 32 局 + 3p 12 局），其余 12 局为无 penumbra 的基线互打 | **penumbra 参与局总胜率 44/44（100%）** |

- 所有 56 条比赛记录：`mode` 分布 `{"fog":56}`，`rulesVersion` 分布 `{"fog-2p-v1":44,"fog-3p-v1":12}`，终局原因分布 `{"turn_limit_score":26,"last_player_standing":18}`。
- 统计来源：`round_robin` 的 stats-file 与 `evaluate_cross` 直接输出全部显式落在 `temp/eval-official/*.jsonl`（**未向 `arena/matches.jsonl` 写入任何测试记录**；`round_robin` 默认明细目录 `arena/details/` 属 .gitignore 忽略目录）。

#### (c) 官方 `local-worker` 实测的 penumbra 单次 decide 耗时（从逐动作明细 `actions[].decisionMs` 原样提取）

| 场景 | 有效 decide 样本数 | 均值 | p50 | p90 | p95 | p99 | max | >80ms | >100ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 全部官方 penumbra 决策 | 4927 | 4.234 | 0.02 | 21.696 | 30.213 | 45.601 | **71.314** | 0 | **0** |
| 其中 2p（fog-2p-v1） | 3289 | 3.636 | 0.019 | 18.968 | 24.611 | 37.134 | 67.971 | 0 | 0 |
| 其中 3p（fog-3p-v1） | 1638 | 5.436 | 0.022 | 30.447 | 37.314 | 54.085 | 71.314 | 0 | 0 |

- **自报墙钟截断 `truncated=true` 次数**：17 / 4927（均为单步内软/硬预算安全保护截断，非超时失败；引擎侧零异常）；
- **官方通道中被引擎拒绝动作的次数**（`action_log` 中 penumbra 座位 `failed: true` 的补偿条目）：**0** 次（即 0 被拒非法动作）；
- 所有上述官方批次编排器返回码均为 0，无失败批次（`rr-real-2p` 6/6 批 OK、`rr-real-3p` 2/2 批 OK、`cross-standoff-fog` 与 `cross-harbor-fog` 各 4 局正常完赛）。
- 说明：本组官方冒烟样本量用于「通道接入正确性、三人组批准入与逐次 decide 耗时上限验证」，规模较小，不作为胜率主结论（胜率主结论见第 5–7 节大规模离线矩阵）。

## 11. 失败案例与短板分析

各测试批次保存的失败/未胜案例详情文件总数：**1241 个 JSON**（位于 `temp/final-eval/failures/<批次>/loss-*.json`，每个文件含 `seed`、`mapId`、`players`、`slotSpecs`、出生槽与座位映射、终局胜者/原因/各座位终局分、逐轮可见单位数/残影数/HQ HP/CP 归属/补给快照、入队动作与引擎 outcome、非法动作记录与单次 decide 耗时等完整复盘信息；`temp/` 在 .gitignore 内，不入库但本机完整保留）。

### 11.1 失败案例库覆盖核验

跑批配置了 `--failure-dir` 与 `--max-failures 500`（`fog-arena` 条件为「未完赛 / 有非法 / 超 100ms / tracked 座位未胜」时保存完整复盘详情）。核验结果：

| 批次 | 总局数 | penumbra 胜局 | 未胜局（败+平） | 落盘详情 JSON 数（其中未胜详情数） | 覆盖核验 |
|---|---:|---:|---:|---:|---|
| `2p-baselines` | 1000 | 999 | 1 | 1（未胜 1） | **未胜局 100% 全量落盘、零漏存零截断** |
| `2p-arch-group1` | 800 | 556 | 244 | 246（未胜 244） | **未胜局 100% 全量落盘、零漏存零截断**（另额外保存 2 局 penumbra 获胜但触发 `over100` 墙钟尖峰的复盘详情，见 9.2 节） |
| `2p-arch-group2` | 800 | 455 | 345 | 345（未胜 345） | **未胜局 100% 全量落盘、零漏存零截断** |
| `3p-baselines` | 320 | 282 | 38 | 38（未胜 38） | **未胜局 100% 全量落盘、零漏存零截断** |
| `3p-mix1` | 180 | 87 | 93 | 93（未胜 93） | **未胜局 100% 全量落盘、零漏存零截断** |
| `3p-mix2` | 180 | 65 | 115 | 115（未胜 115） | **未胜局 100% 全量落盘、零漏存零截断** |
| `3p-mix3` | 180 | 117 | 63 | 63（未胜 63） | **未胜局 100% 全量落盘、零漏存零截断** |
| `6p-mix1` | 60 | 6 | 54 | 54（未胜 54） | **未胜局 100% 全量落盘、零漏存零截断** |
| `6p-mix2` | 60 | 10 | 50 | 50（未胜 50） | **未胜局 100% 全量落盘、零漏存零截断** |

> 注：penumbra 在多人局不是唯一的「非胜」定义（多人局胜率 33%/17% 基准下大多数局本就不是第一名）；因此下文 2p 的「失败」指 penumbra 输掉或平局的对局，多人部分主要报告胜率 CI，失败详情文件作为复盘素材库保留。

### 11.2 2p 主要失分板块的失败归因统计（基于落盘未胜详情，已与逐局 JSONL 逐块对账一致）

选取未胜局数最多的 `(批次, 对手, 地图)` 组合列出全部未胜局的复盘统计（每个数字均由该块 100% 未胜局计算，非抽样；平局列括号内为其中 `mutual_annihilation` 同归于尽平局局数）：

| 对手 / 地图（批次） | 非胜例数 | 败因：HQ 被破负 / 裁决分负 / 平局(其中同归于尽) / 其他 | 每局平均撞格冲突失败 | 每局平均级联失败 | 每局平均攻击落空 | 平均每局分差（pen − 对手） |
|---|---:|---|---:|---:|---:|---:|
| `arch:adaptive-counter` @ `fog-paths`（`2p-arch-group2`） | 38 | 35 / 3 / 0（0） / 0 | 14.24 | 0.76 | 1.55 | -565.9 |
| `arch:heavy-roll` @ `trench-run`（`2p-arch-group2`） | 36 | 6 / 30 / 0（0） / 0 | 15.97 | 4.86 | 8.44 | -589.5 |
| `arch:aggro-hq` @ `fog-paths`（`2p-arch-group1`） | 31 | 28 / 0 / 3（3） / 0 | 6.32 | 2.13 | 1.74 | -364.7 |
| `arch:objective` @ `standoff`（`2p-arch-group1`） | 31 | 0 / 31 / 0（0） / 0 | 12.55 | 2.48 | 4.45 | -266.7 |
| `arch:adaptive-counter` @ `dual-lanes`（`2p-arch-group2`） | 30 | 1 / 29 / 0（0） / 0 | 12.87 | 0.77 | 4.00 | -439.6 |
| `arch:adaptive-counter` @ `trench-run`（`2p-arch-group2`） | 27 | 18 / 9 / 0（0） / 0 | 11.11 | 2.19 | 6.15 | -572.4 |
| `arch:objective` @ `dual-lanes`（`2p-arch-group1`） | 23 | 0 / 23 / 0（0） / 0 | 13.22 | 2.04 | 5.83 | -298.3 |
| `arch:recon-harass` @ `dual-lanes`（`2p-arch-group2`） | 23 | 0 / 23 / 0（0） / 0 | 15.22 | 1.48 | 7.83 | -419.4 |
| `arch:multi-lane` @ `dual-lanes`（`2p-arch-group2`） | 23 | 0 / 23 / 0（0） / 0 | 16.13 | 0.78 | 5.61 | -259.8 |
| `arch:recon-harass` @ `standoff`（`2p-arch-group2`） | 23 | 0 / 23 / 0（0） / 0 | 10.52 | 1.57 | 12.74 | -143.9 |
| `arch:hq-sniper` @ `trench-run`（`2p-arch-group1`） | 21 | 21 / 0 / 0（0） / 0 | 10.67 | 1.48 | 2.86 | -327.2 |
| `arch:heavy-roll` @ `fog-paths`（`2p-arch-group2`） | 20 | 16 / 4 / 0（0） / 0 | 12.70 | 1.25 | 4.75 | -438.6 |
| `arch:recon-harass` @ `fog-paths`（`2p-arch-group2`） | 19 | 8 / 11 / 0（0） / 0 | 16.11 | 4.95 | 2.16 | -608.5 |
| `arch:recon-harass` @ `trench-run`（`2p-arch-group2`） | 19 | 0 / 19 / 0（0） / 0 | 20.26 | 5.11 | 14.47 | -319.6 |

### 11.3 代表性具体失败案例复盘摘要（从落盘 JSON 原样读取的真实数据）

#### 案例 1：`arch:adaptive-counter` @ `fog-paths`（2p，终局原因 `last_player_standing`，正常完赛）

- 详情文件：`temp/final-eval/failures/2p-arch-group2/loss-fog-paths-2p-seed82877632-idx310.json`；`seed = 82877632`，`gameIndex = 310`，penumbra 座位 = `player_b`（出生槽 `slot_west`），对手 = `arch:adaptive-counter`。
- 终局总分：penumbra **748.9** vs 对手 **1170.3**（分差 -421.4）；共结算 16 轮观测记录（终局轮号 16）。
- 轮末状态轨迹（来自玩家投影观测）：R1(轮末: HQ=180, 兵力=4, 据点数=2, 残影=1) → R5(轮末: HQ=180, 兵力=5, 据点数=2, 残影=4) → R10(轮末: HQ=138, 兵力=6, 据点数=2, 残影=3) → R13(轮末: HQ=61, 兵力=6, 据点数=3, 残影=3) → R16(轮末: HQ=0, 兵力=0, 据点数=0, 残影=0)
- penumbra 全局动作结算分布：`executed:52, failed:destination_occupied:14, failed:unit_gone:6, failed:previous_action_failed:2, missed::2`；提前提交次数 `0`，本局最大单次 decide 墙钟 `30.366ms`，超 100ms 次数 `0`。
- 最后三轮 penumbra 计划动作类型序列：`R14[move,deploy,attack,move,attack] R15[move,attack,move,attack,move] R16[attack,move,move,attack,move]`。
- 同种子批次重放命令（保持 `--seed-base` 与 `--games-per-pair` 不变使第 310 局的种子序列与初跑一致；`--trace-seed` 额外向 `--trace-dir` 落盘该 seed 的逐动作观测 trace。跨进程重跑的实跑核对与确定性边界见下方 11.4 节）：

  ```powershell
  node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "arch:recon-harass,arch:heavy-roll,arch:multi-lane,arch:adaptive-counter" --games-per-pair 40 --seed-base 105000 --jobs 4 --trace-seed 82877632 --trace-dir "temp/repro-trace/case-82877632" --failure-dir "temp/repro-trace/fail-82877632" --max-failures 500 --out "temp/repro-trace/case-82877632.json"
  ```

#### 案例 2：`arch:heavy-roll` @ `trench-run`（2p，终局原因 `turn_limit_score`，正常完赛）

- 详情文件：`temp/final-eval/failures/2p-arch-group2/loss-trench-run-2p-seed875950520-idx540.json`；`seed = 875950520`，`gameIndex = 540`，penumbra 座位 = `player_b`（出生槽 `slot_east`），对手 = `arch:heavy-roll`。
- 终局总分：penumbra **439.4** vs 对手 **782.3**（分差 -342.8）；共结算 20 轮观测记录（终局轮号 20）。
- 轮末状态轨迹（来自玩家投影观测）：R1(轮末: HQ=180, 兵力=5, 据点数=3, 残影=0) → R5(轮末: HQ=180, 兵力=6, 据点数=2, 残影=3) → R10(轮末: HQ=170, 兵力=8, 据点数=4, 残影=4) → R17(轮末: HQ=170, 兵力=12, 据点数=3, 残影=0) → R20(轮末: HQ=170, 兵力=13, 据点数=3, 残影=0)
- penumbra 全局动作结算分布：`executed:59, failed:destination_occupied:19, missed::11, failed:previous_action_failed:6, failed:unit_gone:4, failed:destination_conflict:1`；提前提交次数 `0`，本局最大单次 decide 墙钟 `45.616ms`，超 100ms 次数 `0`。
- 最后三轮 penumbra 计划动作类型序列：`R18[move,attack,move,wait,attack] R19[deploy,move,move,move,attack] R20[move,attack,move,attack,attack]`。
- 同种子批次重放命令（保持 `--seed-base` 与 `--games-per-pair` 不变使第 540 局的种子序列与初跑一致；`--trace-seed` 额外向 `--trace-dir` 落盘该 seed 的逐动作观测 trace。跨进程重跑的实跑核对与确定性边界见下方 11.4 节）：

  ```powershell
  node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "arch:recon-harass,arch:heavy-roll,arch:multi-lane,arch:adaptive-counter" --games-per-pair 40 --seed-base 105000 --jobs 4 --trace-seed 875950520 --trace-dir "temp/repro-trace/case-875950520" --failure-dir "temp/repro-trace/fail-875950520" --max-failures 500 --out "temp/repro-trace/case-875950520.json"
  ```

#### 案例 3：`arch:aggro-hq` @ `fog-paths`（2p，终局原因 `last_player_standing`，正常完赛）

- 详情文件：`temp/final-eval/failures/2p-arch-group1/loss-fog-paths-2p-seed48443624-idx189.json`；`seed = 48443624`，`gameIndex = 189`，penumbra 座位 = `player_a`（出生槽 `slot_east`），对手 = `arch:aggro-hq`。
- 终局总分：penumbra **613.2** vs 对手 **1198.3**（分差 -585.0）；共结算 16 轮观测记录（终局轮号 16）。
- 轮末状态轨迹（来自玩家投影观测）：R1(轮末: HQ=180, 兵力=4, 据点数=2, 残影=1) → R5(轮末: HQ=180, 兵力=5, 据点数=2, 残影=4) → R10(轮末: HQ=128, 兵力=6, 据点数=1, 残影=4) → R13(轮末: HQ=78, 兵力=6, 据点数=2, 残影=4) → R16(轮末: HQ=0, 兵力=0, 据点数=0, 残影=0)
- penumbra 全局动作结算分布：`executed:64, failed:destination_occupied:6, failed:unit_gone:3, failed:previous_action_failed:2, missed::1`；提前提交次数 `0`，本局最大单次 decide 墙钟 `29.217ms`，超 100ms 次数 `0`。
- 最后三轮 penumbra 计划动作类型序列：`R14[move,deploy,attack,attack,move] R15[move,move,move,attack,attack] R16[move,attack,attack,move,move]`。
- 同种子批次重放命令（保持 `--seed-base` 与 `--games-per-pair` 不变使第 189 局的种子序列与初跑一致；`--trace-seed` 额外向 `--trace-dir` 落盘该 seed 的逐动作观测 trace。跨进程重跑的实跑核对与确定性边界见下方 11.4 节）：

  ```powershell
  node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "arch:aggro-hq,arch:hq-sniper,arch:objective,arch:turtle-counter" --games-per-pair 40 --seed-base 102000 --jobs 4 --trace-seed 48443624 --trace-dir "temp/repro-trace/case-48443624" --failure-dir "temp/repro-trace/fail-48443624" --max-failures 500 --out "temp/repro-trace/case-48443624.json"
  ```

#### 案例 4：`arch:objective` @ `standoff`（2p，终局原因 `turn_limit_score`，正常完赛）

- 详情文件：`temp/final-eval/failures/2p-arch-group1/loss-standoff-2p-seed393701449-idx745.json`；`seed = 393701449`，`gameIndex = 745`，penumbra 座位 = `player_a`（出生槽 `slot_1`），对手 = `arch:objective`。
- 终局总分：penumbra **496.7** vs 对手 **651.4**（分差 -154.8）；共结算 18 轮观测记录（终局轮号 18）。
- 轮末状态轨迹（来自玩家投影观测）：R1(轮末: HQ=200, 兵力=4, 据点数=2, 残影=1) → R5(轮末: HQ=200, 兵力=7, 据点数=3, 残影=2) → R10(轮末: HQ=200, 兵力=9, 据点数=4, 残影=6) → R15(轮末: HQ=200, 兵力=12, 据点数=1, 残影=0) → R18(轮末: HQ=200, 兵力=13, 据点数=2, 残影=0)
- penumbra 全局动作结算分布：`executed:64, failed:destination_occupied:13, failed:unit_gone:5, missed::4, failed:destination_conflict:2, failed:previous_action_failed:2`；提前提交次数 `0`，本局最大单次 decide 墙钟 `45.263ms`，超 100ms 次数 `0`。
- 最后三轮 penumbra 计划动作类型序列：`R16[move,attack,attack,attack,move] R17[move,attack,attack,move,attack] R18[move,deploy,move,attack,move]`。
- 同种子批次重放命令（保持 `--seed-base` 与 `--games-per-pair` 不变使第 745 局的种子序列与初跑一致；`--trace-seed` 额外向 `--trace-dir` 落盘该 seed 的逐动作观测 trace。跨进程重跑的实跑核对与确定性边界见下方 11.4 节）：

  ```powershell
  node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "arch:aggro-hq,arch:hq-sniper,arch:objective,arch:turtle-counter" --games-per-pair 40 --seed-base 102000 --jobs 4 --trace-seed 393701449 --trace-dir "temp/repro-trace/case-393701449" --failure-dir "temp/repro-trace/fail-393701449" --max-failures 500 --out "temp/repro-trace/case-393701449.json"
  ```


### 11.4 失败案例复现命令实跑验证与重放确定性边界（全部真跑核对，如实记录）

我们按 11.3 案例 1 给出的命令在**全新独立进程**里完整重跑了 `2p-arch-group2` 全部 800 局（同 `--seed-base 105000`、`--games-per-pair 40`、`--jobs 4`、纯生产 `DEFAULT_PARAMS`），逐局对照初跑 JSONL 与案例 1 失败详情文件，得到以下**完全真实（不修饰）**的结果：

#### (a) 案例 1 本局（`fog-paths` vs `arch:adaptive-counter`，`gameIndex=310`，`seed=82877632`）复现核对

| 核对项 | 原始失败详情 JSON | 独立重跑同 seed 记录 | 是否一致 |
|---|---|---|---|
| 胜方 | `arch:adaptive-counter`（seat `player_a`） | `arch:adaptive-counter` | **完全一致** |
| 终局原因 `reason` | `last_player_standing` | `last_player_standing` | **完全一致** |
| 结算观测轮数 | 16 轮 | 16 轮 | **完全一致** |
| 双方终局总分（player_a / player_b） | 1170.3 / 748.9 | 1170.3 / 748.9 | **完全一致** |
| penumbra 动作 outcome 分布 | `{"executed":52,"failed:destination_occupied":14,"failed:unit_gone":6,"failed:previous_action_failed":2,"missed:":2}` | `{"executed":52,"failed:destination_occupied":14,"failed:unit_gone":6,"failed:previous_action_failed":2,"missed:":2}` | **完全一致** |
| `--trace-dir` 落盘的逐动作 trace | 初次跑批未开 `--trace-dir` | 2 个文件（`trace-fog-paths-2p-seed82877632-player_a.jsonl`、`trace-fog-paths-2p-seed82877632-player_b.jsonl`） | 正常生成 |

本批初跑的 `over100` 为 **0**（墙钟 max 75.353ms，本批 0 次墙钟超 100ms；9.2 节提到的 2 次尖峰属于 `2p-arch-group1`，不是本批），本次重跑墙钟 max 为 80.367ms、CPU max 79ms。

#### (b) 整批 800 局跨进程重跑对照（如实披露部分对局路线存在分岔）

- 种子序列与出生槽分配：800 局**逐局 100% 相同**（`sameSeed = 800/800`，槽位分配 800/800 相同，已核对）。
- 胜方归属相同：**746/800 局（93.25%）**，其余 **54 局（6.75%）**胜方发生翻转；终局原因相同 776/800 局。
- 聚合成绩对比：初跑 penumbra 胜 **455/800**（平 1），重跑 penumbra 胜 **455/800**（平 1）——**总胜局数与平局数完全相等**。但逐分块看并非每块都相同（共 14 个分块的胜场有小幅增减，相互抵消）：`fog-harbor vs arch:recon-harass`: 32→31；`fog-harbor vs arch:heavy-roll`: 32→31；`fog-harbor vs arch:multi-lane`: 32→34；`fog-harbor vs arch:adaptive-counter`: 36→34；`fog-paths vs arch:recon-harass`: 21→19；`fog-paths vs arch:adaptive-counter`: 2→1；`dual-lanes vs arch:multi-lane`: 17→23；`trench-run vs arch:recon-harass`: 21→22；`trench-run vs arch:multi-lane`: 30→29；`trench-run vs arch:adaptive-counter`: 13→11；`standoff vs arch:recon-harass`: 17→18；`standoff vs arch:heavy-roll`: 27→28；`standoff vs arch:multi-lane`: 29→30；`standoff vs arch:adaptive-counter`: 27→25。

**为什么同 seed 跨进程重跑会有部分分岔，而案例 1 本局却 100% 一致？** 经过受控实验定位，原因有两层（均不涉及任何隐藏信息或随机 API）：

1. **引擎每次新建大厅用 `randomUUID()` 生成实体 ID**：`src/state/store.ts` 给每个单位、每个 HQ 分配随机 UUID，`src/engine/planning.ts` 给每条入队动作分配随机 `action.id`。而 `penumbra` 的平局全序比较 `canonicalSuffixCompare`（`planner.mjs`）与基线/原型对手的同分 tie-break 会把 `unitId` / `attackerId` / `fromId` 字符串作为**最后一级平局裁决键**（位置、动作类型、`unitType` 都相同时，例如两个同类单位打同一目标格、或从 HQ 部署的两个等价方向）。跨进程新大厅里同一逻辑单位拿到了不同的随机 UUID 字符串，字典序一变，同分平局的走向就会改变；案例 1 恰好全程未受此类平局裁决或墙钟安全闸差异影响，所以逐动作结果完全复现。
2. **生产墙钟安全阀在大负载下的触发时机**：默认 `softBudgetMs = 48ms`、`verifyBudgetMs = 14ms`、`hardBudgetMs = 72ms` 是保护 100ms 单次硬上限的安全闸。若在墙钟安全阀触发边界运行，`timeCapped` / 复核截止时间会让截断点随当时 CPU 抢占略有不同（`fog-arena` 只累加数值诊断字段，布尔 `diagnostics.truncated` 不进入 `diag` 求和）。

**受控验证实验（只改测试进程的 UUID 生成序列，不改任何算法代码）**：在独立测试脚本里将 `crypto.randomUUID` 替换为「每局开局从 1 递增的确定性序列」，其他全部使用**纯生产 `DEFAULT_PARAMS`**、真实引擎与玩家投影，在同一热机进程中连跑两次相同设置并逐动作比对完整轨迹：

| 地图 | 阵容 | seed | 完整动作序列（含全部入队动作 payload）是否逐字节一致 | 终局分数是否完全相等 | 墙钟截断次数（两次运行） |
|---|---|---:|---|---|---|
| `fog-harbor` | `penumbra vs fog-scout` | 95231 | **是（完全一致）** | **是** | 0 / 0 |
| `fog-paths` | `arch:adaptive-counter vs penumbra` | 82877632 | **是（完全一致）** | **是** | 0 / 0 |
| `dual-lanes` | `penumbra vs arch:multi-lane` | 42042 | **是（完全一致）** | **是** | 0 / 0 |

这证明：**给定相同的实体 ID 分配与未触发墙钟截断的执行环境，`penumbra` 的决策与整局轨迹是 100% 确定的**（算法内部零随机 API 调用）。跨进程重跑若采用真实引擎每次新生成的随机 UUID，则平局选择允许按当时 UUID 字符串顺序变化。交付单测 `penumbra-selfplay.test.ts` 的「固定种子 + 相同 ID 序列 + 确定性工作量预算下整局逐动作精确重放」用例正是通过固定测试内 `randomUUID` 序列并放宽墙钟安全阀，硬断言**完整动作序列 `actionTrace` 与 `finalScores` 逐项相等**（已在全量 `npm test` 中通过）。本报告所有胜率与 CI 均为固定代码、纯生产默认参数下的大规模统计结果，800 局重跑聚合胜场不变也印证了其统计稳健性。


## 12. 复现命令与离线参数

以下命令均在仓库根目录 `C:/cosmos/github/game` 执行，使用纯生产 `DEFAULT_PARAMS`（执行前确保环境变量 `PENUMBRA_PARAMS_JSON` 未设置）：

```powershell
Remove-Item Env:PENUMBRA_PARAMS_JSON -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force temp/repro | Out-Null
# 2p-baselines（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "fog-scout,random-fog" --games-per-pair 100 --seed-base 100000 --jobs 4 --out temp/repro/2p-baselines.json --games-out temp/repro/2p-baselines.jsonl --failure-dir temp/repro/failures/2p-baselines --max-failures 500
# 2p-arch-group1（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "arch:aggro-hq,arch:hq-sniper,arch:objective,arch:turtle-counter" --games-per-pair 40 --seed-base 102000 --jobs 4 --out temp/repro/2p-arch-group1.json --games-out temp/repro/2p-arch-group1.jsonl --failure-dir temp/repro/failures/2p-arch-group1 --max-failures 500
# 2p-arch-group2（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "arch:recon-harass,arch:heavy-roll,arch:multi-lane,arch:adaptive-counter" --games-per-pair 40 --seed-base 105000 --jobs 4 --out temp/repro/2p-arch-group2.json --games-out temp/repro/2p-arch-group2.jsonl --failure-dir temp/repro/failures/2p-arch-group2 --max-failures 500
# 2p-vs-history（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents "file:temp/historical/penumbra-dev-v0.mjs" --games-per-pair 60 --seed-base 108000 --jobs 4 --out temp/repro/2p-vs-history.json --games-out temp/repro/2p-vs-history.jsonl --failure-dir temp/repro/failures/2p-vs-history --max-failures 500
# 2p-selfplay（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --suite 2p --a penumbra --opponents penumbra --games-per-pair 30 --seed-base 109000 --jobs 4 --out temp/repro/2p-selfplay.json --games-out temp/repro/2p-selfplay.jsonl --failure-dir temp/repro/failures/2p-selfplay --max-failures 500
# 3p-baselines（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --suite 3p --a penumbra --opponents "fog-scout,random-fog" --games-per-pair 80 --seed-base 110000 --jobs 4 --out temp/repro/3p-baselines.json --games-out temp/repro/3p-baselines.jsonl --failure-dir temp/repro/failures/3p-baselines --max-failures 500
# 3p-mix1（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --mode melee --players 3 --a penumbra --lineup "penumbra,fog-scout,arch:objective" --games 90 --seed-base 112000 --jobs 4 --out temp/repro/3p-mix1.json --games-out temp/repro/3p-mix1.jsonl --failure-dir temp/repro/failures/3p-mix1 --max-failures 500
# 3p-mix2（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --mode melee --players 3 --a penumbra --lineup "penumbra,arch:aggro-hq,arch:objective" --games 90 --seed-base 113000 --jobs 4 --out temp/repro/3p-mix2.json --games-out temp/repro/3p-mix2.jsonl --failure-dir temp/repro/failures/3p-mix2 --max-failures 500
# 3p-mix3（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --mode melee --players 3 --a penumbra --lineup "penumbra,arch:turtle-counter,arch:recon-harass" --games 90 --seed-base 114000 --jobs 4 --out temp/repro/3p-mix3.json --games-out temp/repro/3p-mix3.jsonl --failure-dir temp/repro/failures/3p-mix3 --max-failures 500
# 6p-mix1（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --mode melee --map standoff --players 6 --a penumbra --lineup "penumbra,arch:aggro-hq,arch:objective,arch:turtle-counter,arch:recon-harass,arch:heavy-roll" --games 60 --seed-base 115000 --jobs 4 --out temp/repro/6p-mix1.json --games-out temp/repro/6p-mix1.jsonl --failure-dir temp/repro/failures/6p-mix1 --max-failures 500
# 6p-mix2（jobs=4）
node --import tsx script/fog-arena-penumbra.mts --mode melee --map standoff --players 6 --a penumbra --lineup "penumbra,fog-scout,arch:hq-sniper,arch:heavy-roll,arch:multi-lane,arch:adaptive-counter" --games 60 --seed-base 116000 --jobs 4 --out temp/repro/6p-mix2.json --games-out temp/repro/6p-mix2.jsonl --failure-dir temp/repro/failures/6p-mix2 --max-failures 500
# perf-serial-arena-ctx（jobs=1）
node --import tsx script/fog-arena-penumbra.mts --suite all --a penumbra --opponents "fog-scout,arch:objective,arch:aggro-hq" --games-per-pair 6 --seed-base 118000 --ctx arena --jobs 1 --out temp/repro/perf-serial-arena-ctx.json --games-out temp/repro/perf-serial-arena-ctx.jsonl --failure-dir temp/repro/failures/perf-serial-arena-ctx --max-failures 500
# perf-serial-runner-ctx（jobs=1）
node --import tsx script/fog-arena-penumbra.mts --suite all --a penumbra --opponents fog-scout --games-per-pair 4 --seed-base 119000 --ctx runner --jobs 1 --out temp/repro/perf-serial-runner-ctx.json --games-out temp/repro/perf-serial-runner-ctx.jsonl --failure-dir temp/repro/failures/perf-serial-runner-ctx --max-failures 500

# 原型对手 vs fog-scout 强度标尺（8 原型 × 5 张 2p 图 × 10 局 = 400 局）
# 或直接运行：node --import tsx temp/run-arch-benchmark.mts（本仓库未把临时批控脚本入库时，可用下面单条等价命令逐个原型替换）
node --import tsx script/fog-arena-penumbra.mts --suite 2p --a "arch:aggro-hq" --opponents "fog-scout" --games-per-pair 10 --jobs 4 --seed-base 125000 --out temp/repro/arch-aggro-hq-vs-scout.json

# 独立串行性能硬指标压测（硬断言每次墙钟与 CPU 均 ≤100ms）
node --import tsx script/penumbra-perf-check.mts temp/repro/perf-check.json

# 全量构建 / 测试 / lint / 版本与 README 检查 / RL 测试
npm run build; npm test; npm run lint; npm run check-version; npm run check-readme; npm run test:rl
# 新增算法测试定向运行：
npx vitest run tests/algorithms/penumbra.test.ts tests/algorithms/penumbra-fairness.test.ts tests/algorithms/penumbra-sim.test.ts tests/algorithms/penumbra-equivariance.test.ts tests/algorithms/penumbra-perf.test.ts tests/algorithms/penumbra-selfplay.test.ts --testTimeout=300000
# AGENTS.md 要求的迷雾与 local-worker 专项：
npx vitest run tests/engine/fog-*.test.ts tests/api/fog-*.test.ts tests/config/fog-map*.test.ts tests/public/fog-*.test.ts tests/rl/local-worker.test.ts
```

完整 13 个批次的精确参数数组与退出码保存在 `temp/final-eval/manifest.json`（本机目录），逐局记录在各批 `.jsonl`，汇总报告在各批 `.json`。`2p-baselines` 含 1,000 局，完整跑完 13 批总计约 28 分钟；快速冒烟可将 `--games-per-pair` 或 `--games` 调小（注意胜率置信区间会相应变宽）。

**复现 `2p-vs-history` 与 `extra-cmp` 历史超参对照**：先把下方 `penumbra-dev-v0.mjs` 代码块原样保存为 `temp/historical/penumbra-dev-v0.mjs`（其内部 `import pen from "../../algorithms/builtin/penumbra.mjs"` 正好指向仓库算法入口），再运行上方对应的 `file:temp/historical/penumbra-dev-v0.mjs` 批次命令即可。官方 `round_robin.py` / `evaluate_cross.py` 复现命令见 10.2 节各子批命令行。

### 生产 `DEFAULT_PARAMS` 快照（本报告测试时生效值）

```json
{
  "softBudgetMs": 48,
  "hardBudgetMs": 72,
  "verifyCount": 8,
  "verifyBudgetMs": 14,
  "beamWidth2p": 5,
  "beamWidth3p": 4,
  "beamWidthMulti": 3,
  "candPerNode2p": 14,
  "candPerNodeMulti": 14,
  "sCount": 3,
  "maxNodes": 320,
  "maxNodes3p": 260,
  "maxNodesMulti": 120,
  "repeatMovePenalty": 0.15,
  "warmMaxEvals": 56,
  "fillMaxEvals": 40,
  "riskWeight": 0.15,
  "linearScoreWeight": 0.06,
  "exchangeIncomingFactor": 0.4,
  "exchangeOutgoingFactor": 0.32,
  "waitPenalty": 0.03,
  "planCacheLimit": 128
}
```

### 历史对照 `penumbra-dev-v0` 参数

以下为包装模块完整源码（保存为 `temp/historical/penumbra-dev-v0.mjs` 即可复现）：

```javascript
// 离线对战专用：研发早期搜索配置版本快照（penumbra-dev-v0），用于与当前定稿版本做新旧对拍。
// 只包装参数配置，不修改引擎；同步 try/finally 确保同一 worker 内不会与其他参与者串参数。
import pen from '../../algorithms/builtin/penumbra.mjs';

export const HIST_V0_PARAMS = Object.freeze({
  algorithmMode: 'beam-only',
  sCount: 3,
  beamWidth2p: 4,
  beamWidth3p: 4,
  beamWidthMulti: 3,
  candPerNode2p: 11,
  candPerNodeMulti: 11,
  maxNodes: 260,
  maxNodes3p: 220,
  maxNodesMulti: 120,
  repeatMovePenalty: 0,
  riskWeight: 0.15,
  warmMaxEvals: 40,
  fillMaxEvals: 32,
  softBudgetMs: 32,
  hardBudgetMs: 50,
  verifyCount: 6,
  verifyBudgetMs: 10,
});

export default {
  name: 'penumbra-dev-v0',
  description: 'penumbra 研发早期参数版本快照（b0/cfgE 系窄候选参数）',
  decide(game, utils, ctx) {
    pen.__setTestParams(HIST_V0_PARAMS);
    try {
      return pen.decide(game, utils, ctx);
    } finally {
      pen.__setTestParams(null);
    }
  },
};

```

## 13. 交付文件与修改清单（任务书 E）

**版本控制状态**：当前分支 `release/4.2.6`，基于 `release/4.2.5` 基线提交 `6bab8660`（原 4.2.1 交付已合并进该分支并随 4.2.6 提交）。离线 harness 因与 4.2.3 既有 `script/fog-arena.mts` 冲突而另存为 `script/fog-arena-penumbra.mts`，源码内容保持原样。`public/data/*.json` 与 `src/` 引擎/服务端投影源码 **0 改动**。

### 13.1 交付物 A–E 对照表

| 交付物 | 对应文件（相对仓库根） | 状态与说明 |
|---|---|---|
| **A. 算法源码与注册** | 新增 `algorithms/builtin/penumbra.mjs`（入口、`DEFAULT_PARAMS`、`decide`、缓存与 `__setTestParams` 测试钩子）<br>新增 `algorithms/lib/penumbra/board.mjs`（地形/几何/出生槽与目标 `goalCis`/等变坐标键 `compareFramePos`）<br>新增 `algorithms/lib/penumbra/sim.mjs`（同步分步结算镜像、`attackLock` 追踪、移动冲突级联、先奶后攻、淘汰与裁决计分，字段 `prngState`）<br>新增 `algorithms/lib/penumbra/belief.mjs`（残影扩散、占位/视野硬排除、补给守恒幽灵、驻守先验、刚占点演绎、HQ 受袭后验、确定性分层分位情景抽样、轨迹规范排序）<br>新增 `algorithms/lib/penumbra/opponent.mjs`（6 策略对手建模、假想敌受限视野感知缓存与策略 rollout）<br>新增 `algorithms/lib/penumbra/planner.mjs`（确定性逐层节点预算全深度束搜索、固定次数暖启动 rollout、`verifyCount` 独立验证情景复核 `rerankPlans`、合法补全）<br>修改 `algorithms/registry.mjs`（注册 `penumbra` → `./builtin/penumbra.mjs`，`ALGORITHM_META` 声明 `displayName: 半影算法`、`version: v1`、`modes: ["fog"]`、`playerCounts: [2, 3, 6]`） | 已完成并实测；源码零 `process.env` / `globalThis` / `Math.random` / `Date.now` / 非本人队列读取 / 地图 ID 硬编码 |
| **B. 算法档案与说明文档** | 新增 `algorithms/docs/algorithms/penumbra.md`（规则假设、信念模型、模拟器、搜索与复核、参数表与定版值、局限性）<br>新增 `algorithms/docs/reports/penumbra-report.md`（本报告）<br>修改 `algorithms/docs/ALGORITHMS_NOTES.md`、`algorithms/docs/RELEASE_NOTES.md`、`algorithms/builtin/README.md`、`RELEASE_NOTES.md`、`docs/AI_PLAYERS.md`、`docs/API.md`、`docs/STATS.md`、`docs/MAP_FORMAT.md`、`rl/README.md`（同步新算法条目、参数与三人迷雾组批事实） | 已完成，过 `check-version` / `check-readme` |
| **C. 测试代码与测试陪练** | 新增 6 个 `tests/algorithms/penumbra*.test.ts`（构成与例数见 10.1 节表格，共 34 个新用例）<br>修改 `tests/algorithms/registry.test.ts`（+1 用例及三人声明断言）<br>修改 `tests/api/arena-eval.test.ts`（+1 三人迷雾默认可启动正向用例，保留仅 2 个指定算法的拒绝断言）<br>修改 `tests/rl/test_round_robin_modes.py`（fog 2p/3p 发现断言含 `penumbra`）<br>新增 `script/lib/fog-opponents.mjs`（8 种多样化原型对手，仅离线测试用，不进注册表） | 4.2.6 基线整合后全量 `npx vitest run --maxWorkers=2` 219 文件 / 2,637 例全过；`test:rl` 483 passed 为 4.2.1 交付时记录 |
| **D. 离线测试矩阵、性能压测与实测报告** | 新增 `script/fog-arena-penumbra.mts`（离线真实引擎同步结算跑批 harness：支持 `--suite 2p/3p/all`、`--mode melee --players N --lineup`、`file:` 外部模块对手、槽位轮换、`jobs` 并发、墙钟/线程 CPU 双口径计时、逐局 `.jsonl`、失败案例详情 JSON、非法/兜底/截断统计）<br>新增 `script/penumbra-perf-check.mts`（独立串行双口径 ≤100ms 硬断言压测脚本）<br>离线报告 JSON/JSONL/失败详情位于 gitignored `temp/final-eval/`（全部索引与汇总已写入本报告） | 主矩阵 13 批 + 标尺 + 外部池对照 + 独立压测 + 官方 `local-worker` 56 局全部实测完成 |
| **E. 修改清单与复现步骤** | 本报告第 12 节（完整复现命令、生产 `DEFAULT_PARAMS`、历史超参模块源码）与本节（git 原始状态与逐文件改动说明） | 已给出 |

### 13.2 为什么修改了 `docs/`、`rl/README.md` 和现有三个测试文件

- **合并到 4.2.6 基线后的行为说明**：`penumbra` 加入后迷雾算法共 7 个（`fog-scout` / `random-fog` / `sonar` / `veiled-objective` / `fog-weaver` / `mistgambit` 均声明 `[2, 3]`，`penumbra` 声明 `[2, 3, 6]`）；三人迷雾批自 4.2.2 起已可正常组批（默认地图池自动选有三人布局的 `fog-crossing` / `standoff` fog 变体；手动只传 2 个算法仍被正确拒绝），`penumbra` 额外通过 `[2, 3, 6]` 覆盖 `standoff` 的 6 人 fog 布局实测。
- `rl/evaluation/round_robin.py`：**只更新了模块顶部说明 docstring 中的迷雾算法数量与三人可组批说明**（算法发现代码本来就是动态读注册表，逻辑一行未改）。
- 现有三个测试文件（`registry.test.ts`、`arena-eval.test.ts`、`test_round_robin_modes.py`）在 4.2.5 基线上已覆盖 6 个 fog 算法与三人迷雾批；本次合并 `penumbra` 后更新为 7 个 fog 算法与 `[2, 3, 6]` 声明断言，并**保留「手动只指定 2 个 fog 算法仍返回 `invalid_participants`」的负向测试**与三人迷雾默认批可启动的正向测试。
- `docs/AI_PLAYERS.md`、`docs/API.md`、`docs/STATS.md`、`docs/MAP_FORMAT.md`、`rl/README.md`：同步更新「fog 算法只有 2 个、迷雾三人批目前组不起来」的过时文字，避免文档与代码实际行为冲突。

### 13.3 原始 `git status --short` 与 `git diff --stat`

以下为生成器运行时实时采集的 `git status --short` 与 `git diff --stat`（本报告 `algorithms/docs/reports/penumbra-report.md` 已在未跟踪列表中；`git diff --stat` 只统计已跟踪文件的改动，不含未跟踪新文件）：

```text
 M RELEASE_NOTES.md
 M algorithms/builtin/README.md
 M algorithms/docs/ALGORITHMS_NOTES.md
 M algorithms/docs/RELEASE_NOTES.md
 M algorithms/registry.mjs
 M docs/AI_PLAYERS.md
 M docs/API.md
 M docs/MAP_FORMAT.md
 M docs/STATS.md
 M rl/README.md
 M rl/evaluation/round_robin.py
 M tests/algorithms/registry.test.ts
 M tests/api/arena-eval.test.ts
 M tests/rl/test_round_robin_modes.py
?? algorithms/builtin/penumbra.mjs
?? algorithms/docs/reports/penumbra-report.md
?? algorithms/docs/algorithms/penumbra.md
?? algorithms/lib/penumbra/
?? script/fog-arena-penumbra.mts
?? script/lib/fog-opponents.mjs
?? script/penumbra-perf-check.mts
?? tests/algorithms/penumbra-equivariance.test.ts
?? tests/algorithms/penumbra-fairness.test.ts
?? tests/algorithms/penumbra-perf.test.ts
?? tests/algorithms/penumbra-selfplay.test.ts
?? tests/algorithms/penumbra-sim.test.ts
?? tests/algorithms/penumbra.test.ts
```

```text
 RELEASE_NOTES.md                    |  8 +++++---
 algorithms/builtin/README.md        |  1 +
 algorithms/docs/ALGORITHMS_NOTES.md | 23 ++++++++++++++++++-----
 algorithms/docs/RELEASE_NOTES.md    | 14 +++++++++++---
 algorithms/registry.mjs             |  2 ++
 docs/AI_PLAYERS.md                  |  5 +++--
 docs/API.md                         |  4 ++--
 docs/MAP_FORMAT.md                  |  2 +-
 docs/STATS.md                       |  4 ++--
 rl/README.md                        | 12 ++++++------
 rl/evaluation/round_robin.py        |  4 ++--
 tests/algorithms/registry.test.ts   | 30 +++++++++++++++++++++++++++---
 tests/api/arena-eval.test.ts        | 14 +++++++++++++-
 tests/rl/test_round_robin_modes.py  |  6 +++---
 14 files changed, 96 insertions(+), 33 deletions(-)
```
