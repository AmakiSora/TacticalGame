# mistgambit（雾弈算法）测试报告 — 4.2.5

> 本报告只记录实际执行过的测试与实测数据；未运行的测试明确标注「未运行」。
> 测试对象是迷雾模式（`fog`，迷雾+同时）算法 **mistgambit v1**。
> 对应算法档案：[mistgambit.md](../algorithms/mistgambit.md)。

## 1. 测试环境与代码版本

| 项 | 值 |
|---|---|
| 日期 | 2026-12-30（Asia/Shanghai） |
| 分支 / 基线 | `release/4.2.5`，基于 `release/4.2.4` 提交 `eb99966b`（4.2.4）+ 本次新增/修改文件（见第 8 节修改清单，随 4.2.5 提交） |
| Node.js | v24.16.0 |
| 操作系统 | Windows 11 x64 |
| CPU / 内存 | 12th Gen Intel(R) Core(TM) i5-12490F / 16 GB |
| 算法版本 | `mistgambit` v1，参与者 id `algo_mistgambit@v1` |
| 对局驱动 | 真实引擎 `src/engine/*` + 真实服务端玩家视角 `sanitizeGameForResponse(game, owner, { events:false, config:true, adjudication:true })`；每个动作走与 HTTP 同源的 `engine/planning.ts` 入队校验，全员提交后由真实 `simultaneous.ts` 分步结算 |
| GPU / RL | 未使用；本次未改动 RL，`npm run test:rl` 未运行 |

## 2. 测试口径

### 2.1 地图与模式变体（均取自本分支 `maps/*.json` 与 `skill/fog.md`）

| 地图 | 模式/变体 | 人数 | 轮数上限 | 备注 |
|---|---|---:|---:|---|
| `fog-harbor` 雾港 | fog | 2 | 20 | 全程迷雾，6 AP |
| `fog-paths` 雾径寻庭 | fog | 2 | 20 | 全程迷雾，视野 1–2，低经济 |
| `fog-crossing` 雾渡 | fog | 3 | 24 | 最后 3 轮揭雾（第 22 轮起），6 AP |
| `dual-lanes` 双线抉择 | modeOverrides.fog | 2 | 15 | 无初始单位、208 起始补给，5 AP |
| `trench-run` 战壕 | modeOverrides.fog | 2 | 20 | 默认模式是歼灭，显式建 `fog` 变体，5 AP |
| `standoff` 对峙之地 | modeOverrides.fog | 2 / 3 / 6 | 18 | 第 16 轮揭雾，压缩视野，5 AP |

### 2.2 对手

- 现有内置迷雾算法：`fog-scout`（基线启发式）、`random-fog`（随机基线）。
- 新增独立陪练画像（`algorithms/lib/mistgambit/sparring.mjs`，不注册进大厅，逐动作效用策略，被测算法看不到其源码/内部状态）：`assault` 激进进攻、`hq_raid` 总部突袭、`cp_control` 据点控制、`defense` 防守反击、`recon_raid` 侦察骚扰、`heavy_push` 重装推进、`multi_lane` 多路并进、`mixed` 混合策略、`anti` 反制。
- 镜像自对弈：`mistgambit@v1` vs `mistgambit@v1`。

### 2.3 种子、座位与置信区间

- `script/fog-arena.mjs`：第 i 局种子 = `seed + i×7919`（默认种子基 20261201），每张图/变体独立按局号轮换目标座位——按出生槽位排序后取第 `i % 人数` 个，避免与开局随机洗牌叠加导致偏重复；其余座位由对手占据（多对手时按对手列表循环）。
- 胜率置信区间为 Wilson 95% 区间（`z=1.95996`）。小样本（如陪练每图 4 局）区间很宽，仅作方向性诊断，不作强度定论。
- 非法动作：`queueAttack/Heal/Move/Deploy/Demolish/Wait` 任一返回非 `ok` 即计入对应方非法并停止该座位本轮入队，统计目标/对手分列。
- 耗时：在评测脚本内对每次 `algo.decide()` 外层用 `performance.now()` 测量（含首次规划与缓存命中），分位数 p50/p90/p95/p99/max；另用 `script/mistgambit-bench.mjs` 采集算法内部搜索节点/模拟次数/超时回退/缓存命中率。

## 3. 性能实测（硬约束：每次 decide < 100ms）

命令：`node script/mistgambit-bench.mjs --games 3 --seed 20261201 --out temp/mistgambit-bench.json`

- 场景：真实引擎 + 精确玩家视角，全部 8 种迷雾地图/人数布局，每个布局 3 局（共 24 局），所有座位均为 `mistgambit` 以制造最大兵力/搜索压力；共 **6738 次 decide**（其中通过守卫进入决策 5720 次）。
- 环境：Node v24.16.0，Windows x64，i5-12490F；单进程串行运行（评测时无其他重负载任务）。

| 指标 | 数值 |
|---|---:|
| 平均耗时 | 3.578 ms |
| p50 | 0.043 ms |
| p90 | 16.861 ms |
| p95 | 22.527 ms |
| p99 | 34.927 ms |
| **最大耗时** | **56.027 ms** |
| ≥100ms 次数 | **0** |
| 非法动作 / 未完赛 | 0 / 0 |
| 缓存命中率 | 76.66% |
| 平均搜索节点 / 决策 | 4.70 |
| 平均同步模拟 / 决策 | 12.02 |
| 软预算超时回退次数 | 25（均在 72ms 软预算前安全停止并返回已有最佳/启发式候选） |
| 算法内部计时最大 | 55.81 ms |

各布局（外层计时）：

| 布局 | 决策数 | p50(ms) | p90(ms) | p95(ms) | p99(ms) | max(ms) | >100ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| fog-harbor 2p | 734 | 0.057 | 17.857 | 23.052 | 39.169 | 56.027 | 0 |
| fog-paths 2p | 444 | 0.039 | 9.810 | 11.298 | 15.158 | 21.457 | 0 |
| fog-crossing 3p | 1476 | 0.059 | 17.093 | 23.281 | 30.492 | 38.961 | 0 |
| dual-lanes 2p | 532 | 0.052 | 24.225 | 41.146 | 48.463 | 54.799 | 0 |
| trench-run 2p | 414 | 0.032 | 17.038 | 20.503 | 27.674 | 54.960 | 0 |
| standoff 2p | 584 | 0.035 | 17.540 | 21.558 | 27.848 | 33.300 | 0 |
| standoff 3p | 962 | 0.028 | 13.059 | 15.822 | 19.619 | 22.778 | 0 |
| standoff 6p | 1592 | 0.029 | 20.717 | 25.065 | 32.937 | 44.521 | 0 |

各布局 p95 最大为 `dual-lanes` 41.15ms（无初始单位、需要整轮部署规划的感知成本最高），全体最大 56.03ms，低于 100ms 硬上限 44ms 余量。性能压力另由 `tests/algorithms/mistgambit-selfplay.test.ts` 的 3 人 `fog-crossing` 与 6 人 `standoff` 整局逐决策断言 `<100ms`（测试在无并发负载下通过；全量测试并行时性能断言可能受同机竞争影响，报告中以独立基准为准）。

## 4. 对现有算法与陪练的跨算法对战结果

全部对局命令示例见第 7 节；下表为 2026-12-30 实跑结果（种子基数 20261201）。所有批次的**目标/对手非法动作均为 0、未完赛均为 0**。

### 4.1 对 `fog-scout`（全部 8 种地图/人数布局，各 20 局，共 160 局）

命令：`node script/fog-arena.mjs --algo mistgambit --opponent fog-scout --all-layouts --games 20 --seed 20261201 --out temp/final-vs-fog-scout.json`

| 地图 | 人数 | 局数 | 胜 | 胜率 [95% CI] | 终局原因 | 非法(目标/对手) | 耗时 p50/p95/max (ms) |
|---|---:|---:|---:|---|---|---|---|
| fog-harbor | 2 | 20 | 20 | 100.0% [83.9%, 100.0%] | last_player_standing×8, turn_limit_score×12 | 0 / 0 | 0.053 / 20.663 / 58.223 |
| fog-paths | 2 | 20 | 20 | 100.0% [83.9%, 100.0%] | last_player_standing×20 | 0 / 0 | 0.038 / 9.664 / 36.101 |
| fog-crossing | 3 | 20 | 17 | 85.0% [64.0%, 94.8%] | turn_limit_score×20 | 0 / 0 | 0.060 / 23.202 / 51.048 |
| trench-run（fog 变体） | 2 | 20 | 20 | 100.0% [83.9%, 100.0%] | last_player_standing×17, turn_limit_score×3 | 0 / 0 | 0.030 / 21.308 / 35.547 |
| dual-lanes（fog 变体） | 2 | 20 | 20 | 100.0% [83.9%, 100.0%] | last_player_standing×10, turn_limit_score×10 | 0 / 0 | 0.052 / 40.127 / 51.514 |
| standoff（fog 变体） | 2 | 20 | 20 | 100.0% [83.9%, 100.0%] | last_player_standing×15, turn_limit_score×5 | 0 / 0 | 0.032 / 19.698 / 30.923 |
| standoff（fog 变体） | 3 | 20 | 19 | 95.0% [76.4%, 99.1%] | turn_limit_score×20 | 0 / 0 | 0.027 / 14.975 / 25.804 |
| standoff（fog 变体） | 6 | 20 | 19 | 95.0% [76.4%, 99.1%] | turn_limit_score×20 | 0 / 0 | 0.028 / 20.772 / 41.476 |
| **按人数聚合** | **2** | **100** | **100** | **100.0% [96.3%, 100.0%]** | — | 0 / 0 | p95 22.08 / max 58.223 |
| **按人数聚合** | **3** | **40** | **36** | **90.0% [77.0%, 96.0%]** | — | 0 / 0 | p95 19.534 / max 51.048 |
| **按人数聚合** | **6** | **20** | **19** | **95.0% [76.4%, 99.1%]** | — | 0 / 0 | p95 20.772 / max 41.476 |

- 合计 **155/160（96.9%）**；平均目标终局总分 1514.6、平均最强对手总分 1528.8（5 场败局平均落后约 451 分，胜局目标分即最高分）。各出生槽轮换：fog-harbor east 10/10、west 10/10；fog-paths east 10/10、west 10/10；fog-crossing east 5/7、northwest 7/7、south 5/6；trench-run east 10/10、west 10/10；dual-lanes slot_a 10/10、slot_b 10/10；standoff 2p slot_1 10/10、slot_4 10/10；standoff 3p slot_1 7/7、slot_3 7/7、slot_5 5/6；standoff 6p slot_1 4/4、slot_2 4/4、slot_3 3/3、slot_4 2/3、slot_5 3/3、slot_6 3/3。
- 5 场败局集中在 fog-crossing（3 场）与 standoff 3/6 人各 1 场；均 0 非法。过程迭代中曾出现并修复的失败类型（保留作回归背景）：HQ 伤害恒 0 导致 3 人局裁决分落后；过度守备导致 HQ 进攻不足；`dual-lanes` 开局部署经济崩盘；`fog-paths` 隐藏绕后拆家。

### 4.2 对 `random-fog`（全部 8 种地图/人数布局，各 12 局，共 96 局）

命令：`node script/fog-arena.mjs --algo mistgambit --opponent random-fog --all-layouts --games 12 --seed 20261201 --out temp/final-vs-random-fog.json`

| 地图 | 人数 | 局数 | 胜 | 胜率 [95% CI] | 非法(目标/对手) | 耗时 p50/p95/max (ms) |
|---|---:|---:|---:|---|---|---|
| fog-harbor | 2 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.055 / 20.698 / 55.907 |
| fog-paths | 2 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.040 / 9.547 / 23.473 |
| fog-crossing | 3 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.060 / 30.268 / 48.456 |
| trench-run（fog 变体） | 2 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.031 / 17.648 / 26.857 |
| dual-lanes（fog 变体） | 2 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.052 / 30.632 / 49.351 |
| standoff（fog 变体） | 2 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.035 / 23.483 / 38.595 |
| standoff（fog 变体） | 3 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.030 / 25.417 / 39.697 |
| standoff（fog 变体） | 6 | 12 | 12 | 100.0% [75.8%, 100.0%] | 0 / 0 | 0.032 / 35.873 / 49.371 |

合计 **96/96（100%）**；按人数 2 人 60/60、3 人 24/24、6 人 12/12；平均目标终局总分 2174.6（均为最高分）。

### 4.3 对 9 种陪练画像（fog-harbor/fog-paths/dual-lanes 各 4 局 + fog-crossing 4 局 = 16 局/画像，共 144 局）

命令：`node script/fog-arena.mjs --algo mistgambit --opponent sparring:<画像> --maps fog-harbor,fog-paths,dual-lanes,fog-crossing --games 4 --seed 20261201`

| 陪练画像 | 总胜/局 | 2 人胜率 [95% CI] | 3 人胜率 [95% CI] | 各图胜/局（harbor / paths / dual-lanes / crossing） | 非法 |
|---|---:|---|---|---|---:|
| `assault` 激进进攻 | 9/16 | 5/12 41.7% [19.3%, 68.0%] | 4/4 100.0% [51.0%, 100.0%] | 1/4 / 3/4 / 1/4 / 4/4 | 0 |
| `hq_raid` 总部突袭 | 15/16 | 11/12 91.7% [64.6%, 98.5%] | 4/4 100.0% [51.0%, 100.0%] | 4/4 / 4/4 / 3/4 / 4/4 | 0 |
| `cp_control` 据点控制 | 16/16 | 12/12 100.0% [75.8%, 100.0%] | 4/4 100.0% | 4/4 / 4/4 / 4/4 / 4/4 | 0 |
| `defense` 防守反击 | 16/16 | 12/12 100.0% [75.8%, 100.0%] | 4/4 100.0% | 4/4 / 4/4 / 4/4 / 4/4 | 0 |
| `recon_raid` 侦察骚扰 | 16/16 | 12/12 100.0% [75.8%, 100.0%] | 4/4 100.0% | 4/4 / 4/4 / 4/4 / 4/4 | 0 |
| `heavy_push` 重装推进 | 15/16 | 11/12 91.7% [64.6%, 98.5%] | 4/4 100.0% | 4/4 / 4/4 / 3/4 / 4/4 | 0 |
| `multi_lane` 多路并进 | 16/16 | 12/12 100.0% [75.8%, 100.0%] | 4/4 100.0% | 4/4 / 4/4 / 4/4 / 4/4 | 0 |
| `mixed` 混合策略 | 16/16 | 12/12 100.0% [75.8%, 100.0%] | 4/4 100.0% | 4/4 / 4/4 / 4/4 / 4/4 | 0 |
| `anti` 反制 | 16/16 | 12/12 100.0% [75.8%, 100.0%] | 4/4 100.0% | 4/4 / 4/4 / 4/4 / 4/4 | 0 |

合计 **135/144（93.8%）**，其中 2 人 99/108（91.7%）、3 人 36/36（100%）；平均目标终局总分 1724.5、平均最强对手 1727.5。**已知短板**：2 人 `assault` 5/12（fog-harbor 1/4、dual-lanes 1/4 较弱，fog-paths 3/4；每图仅 4 局，置信区间很宽），其余 2 人画像 11–12/12；3 人全部 4/4。根因是纯快攻下双方互拆 HQ 的竞速波动（部分败局落后 1 轮或数点 HP），已通过 HQ 竞速/守备缺口/门口威胁加权从最初 0–1/4 提升到当前水平，仍列为后续改进重点。

### 4.4 镜像自对弈（探索性小样本，目标座位轮换）

命令：`node script/fog-arena.mjs --algo mistgambit --opponent mistgambit --all-layouts --games 8 --seed 20261201 --out temp/final-mirror.json`

| 地图 | 人数 | 局数 | 目标座位胜 | 胜率 [95% CI] | 非法 | p95/max (ms) |
|---|---:|---:|---:|---|---:|---|
| fog-harbor | 2 | 8 | 4 | 50.0% [21.5%, 78.5%] | 0 | 22.572 / 55.115 |
| fog-paths | 2 | 8 | 6 | 75.0% [40.9%, 92.8%] | 0 | 11.415 / 25.131 |
| fog-crossing | 3 | 8 | 3 | 37.5% [13.7%, 69.4%] | 0 | 22.885 / 47.240 |
| trench-run（fog 变体） | 2 | 8 | 3 | 37.5% [13.7%, 69.4%] | 0 | 21.666 / 40.878 |
| dual-lanes（fog 变体） | 2 | 8 | 4 | 50.0% [21.5%, 78.5%] | 0 | 38.747 / 51.888 |
| standoff（fog 变体） | 2 | 8 | 1 | 12.5% [2.2%, 47.1%] | 0 | 22.520 / 35.470 |
| standoff（fog 变体） | 3 | 8 | 0 | 0.0% [0.0%, 32.4%] | 0 | 16.440 / 22.282 |
| standoff（fog 变体） | 6 | 8 | 2 | 25.0% [7.1%, 59.1%] | 0 | 24.317 / 41.987 |

合计 23/64（35.9%），0 非法完赛。这是同算法镜像的小样本（每图 8 局）且两座位分别使用各自的 `owner` 派生确定性 PRNG 流，**不能作为强度或座位公平性的结论**；确定性/180° 旋转等变/镜像唯一目标等单测通过，16 个出生槽与 2/3/6 人局目标按槽位轮换；但该镜像样本提示需要更大样本排查座位/随机流差异，列为已知待验证项。

## 5. 整局自对弈与合法性

- `tests/algorithms/mistgambit-selfplay.test.ts`：全部 8 种迷雾地图/人数布局（`fog-harbor` 2p、`fog-paths` 2p、`fog-crossing` 3p、`dual-lanes` 2p、`trench-run` 2p、`standoff` 2/3/6p）各 1 局整局自对弈，全部完赛、**0 非法动作**，动作覆盖移动/攻击/部署（部分图含治疗/等待），每座位队列长度不超过 `actionsPerTurn`。
- 同一文件另含 5 场跨算法整局回归（vs `random-fog`、`fog-scout`、`sparring:cp_control`、`sparring:anti`，含 `fog-crossing` 3p 与 `standoff` 3p），全部完赛、0 非法。
- 大型脚本批量（见第 4 节）：所有对局目标/对手非法动作均为 0，全部完赛（无超时/循环守卫触发）。
- 失败与异常案例样本（用于回归/已知弱点）：
  - `dual-lanes` 早期版本首轮只部署 2 个重装/游侠导致经济崩盘；已通过部署经济评分与开场加宽束修复，最终对 `fog-scout` 20 局全胜、对 `random-fog` 12 局全胜。
  - `fog-crossing` 早期版本 HQ 伤害恒 0、3 人局 35%；已通过 HQ 攻城推进/潜力权重、画像感知情景采样与 HQ 击杀竞速修复；过程中曾因把多敌威胁合并/过度守备回退到 40%，最终按人数分流（2 人竞速/守备、3–6 人非合作单敌威胁 + 积极攻城）恢复。
  - 2 人局对陪练 `assault` / `hq_raid` 是当前已知弱项（见第 4 节逐画像表）；典型败局为双方互拆 HQ、我方慢 1 轮或 1–几 HP；已通过守备名额、门口威胁目标加权、连续移动抵达估算与 HQ 击杀竞速收窄，但尚未稳定超过纯快攻。相关种子与对局明细可由第 7 节命令重放复现。

## 6. 自动化测试清单

| 文件 | 用例数 | 覆盖 |
|---|---:|---|
| `tests/algorithms/mistgambit.test.ts` | 16 | 入口守卫（缺 owner/非 fog/非 active/已提交/队列满/无格子/空候选）；首轮动作在引擎入队校验通过；全部 8 种地图/布局首动作合法；残影盲射候选与正期望、治疗、dual-lanes 部署；结构与合法性校验拒绝非法动作；同状态拒绝重问轮换；计划缓存命中；残影一轮有效/过期/死亡/己方过滤与置信度<1；隐藏单位与隐藏敌方队列不改变玩家视角/决策；不同 game/owner 记忆隔离；源码不含隐藏字段/观战旁路/`Math.random`/文件网络 I/O；同观察同种子确定性；180° 全图旋转等变；镜像唯一目标部署等变 |
| `tests/algorithms/mistgambit-simulator.test.ts` | 7 | 与真实引擎逐值对比（伤害/治疗方差置 0）：移动/两次移动占点/收入/维修；同格 `destination_conflict` 与 `previous_action_failed` 级联；`attackLock` 随动命中与逃出射程落空；弧形治疗先治疗后承伤；据点折扣部署与空投单位；第 1 轮回合上限裁决 winner/reason/总分逐项一致；fog-harbor / dual-lanes / standoff 3p 算法真实计划多轮整轮差分 |
| `tests/algorithms/mistgambit-selfplay.test.ts` | 3 | 8 种地图/布局（2/3/6 人）整局自对弈零非法完赛；5 场跨算法整局；fog-crossing 3p 与 standoff 6p 逐决策 <100ms + 搜索节点/模拟/缓存统计有效 |
| `tests/algorithms/registry.test.ts`（更新） | 1 新增 | `mistgambit` 注册路径/展示名/版本 v1/仅 fog/`playerCounts [2,3]`/`algo_mistgambit@v1`/可加载；算法档案与测试报告文件存在；三人支持清单与 fog 算法清单同步 |

运行结果：

- `npx vitest run tests/algorithms/mistgambit.test.ts tests/algorithms/mistgambit-simulator.test.ts tests/algorithms/mistgambit-selfplay.test.ts`：**3 文件 / 26 例全过**（2026-12-30，约 21.8s）。
- 注册表测试见全量测试结果（第 7 节）。
- 全量 `npm test`：**204 文件 / 2492 例全过**（2026-12-30，耗时 97.43s，其中包含本次新增 26 例与注册表新增断言）。
- `npm run test:rl`：**未运行**（本次无 `rl/` 变更；且非评测必需）。
- `npm run build` / `npm run lint` / `npm run check-readme` / `npm run check-version`：**均通过**（2026-12-30）。

## 7. 复现步骤

```bash
# 1) 依赖（Node >= 24 < 25；已有 node_modules 可跳过）
npm ci

# 2) 新增算法三组测试（约 22s）
npx vitest run tests/algorithms/mistgambit.test.ts \
  tests/algorithms/mistgambit-simulator.test.ts \
  tests/algorithms/mistgambit-selfplay.test.ts

# 3) 构建与静态校验
npm run build
npm run lint
npm run check-version
npm run check-readme

# 4) 全量测试（耗时较长）
npm test

# 5) 跨算法评测（种子基 20261201，局号 i 的种子 = seed + i*7919；座位按出生槽轮换）
node script/fog-arena.mjs --algo mistgambit --opponent fog-scout --all-layouts --games 20 --seed 20261201 --out temp/final-vs-fog-scout.json
node script/fog-arena.mjs --algo mistgambit --opponent random-fog --all-layouts --games 12 --seed 20261201 --out temp/final-vs-random-fog.json
node script/fog-arena.mjs --algo mistgambit --opponent sparring:assault --maps fog-harbor,fog-paths,dual-lanes,fog-crossing --games 4 --seed 20261201
node script/fog-arena.mjs --algo mistgambit --opponent mistgambit --all-layouts --games 8 --seed 20261201 --out temp/final-mirror.json
# 其他陪练画像把 --opponent 换成 sparring:<assault|hq_raid|cp_control|defense|recon_raid|heavy_push|multi_lane|mixed|anti>

# 6) 性能基准（内部节点/模拟/超时/缓存命中 + 逐决策分位数）
node script/mistgambit-bench.mjs --games 3 --seed 20261201 --out temp/mistgambit-bench.json

# 7) 原迷雾自对弈脚本（同算法自对弈/逐轮诊断，默认 fog-scout；也可指定新算法）
node script/fog-selfplay.mjs --algo algorithms/builtin/mistgambit.mjs --games 1
```

报告中的评测输出 JSON 均由上述命令生成到 `temp/`（gitignored，不随仓库提交）；复现时读取同一标准输出/JSON 即可核对第 3–4 节数字。随机性全部来自各对局种子（开局洗牌）与算法本地确定性 PRNG（种子 = `decisionSeed` 或 `gameId/mapId/owner/round` 哈希），同种子同代码可复现对局与决策序列。

## 8. 修改清单

新增：

- `algorithms/builtin/mistgambit.mjs` — 新算法入口/注册元数据之外的主流程（守卫、记忆、计划缓存与拒绝重问、时间预算、性能计数）。
- `algorithms/lib/mistgambit/core.mjs` — 几何/精确 LOS/形状瞄准/地形 BFS/座位坐标系/几何缓存。
- `algorithms/lib/mistgambit/sim.mjs` — 单轮同步结算模拟器（含部署/移动/爆破/攻击/锁定/治疗/死亡/占点/收入维修/回合上限/胜负）。
- `algorithms/lib/mistgambit/belief.mjs` — 信念状态、残影/轨迹、经济推断、对手画像、情景模板、画像感知隐藏采样。
- `algorithms/lib/mistgambit/opponent.mjs` — 策略画像对手整轮计划生成。
- `algorithms/lib/mistgambit/planner.mjs` — 投影/候选/整轮束搜索/启发式评估/情景模拟评估/风险聚合/HQ 击杀竞速/单动作合法性校验。
- `algorithms/lib/mistgambit/sparring.mjs` — 9 种陪练画像（不注册进大厅）。
- `script/fog-arena.mjs` — 跨算法迷雾评测脚本（座位轮换、置信区间、耗时、非法动作）。
- `script/mistgambit-bench.mjs` — 迷雾算法性能基准与内部搜索统计。
- `algorithms/docs/algorithms/mistgambit.md` — 算法说明档案。
- `algorithms/docs/reports/mistgambit-report.md` — 本测试报告。
- `tests/algorithms/mistgambit-fixtures.ts`、`mistgambit.test.ts`、`mistgambit-simulator.test.ts`、`mistgambit-selfplay.test.ts` — 夹具与三组测试。

修改：

- `algorithms/registry.mjs` — 注册 `mistgambit`（`ALGORITHMS` 与 `ALGORITHM_META`：展示名「雾弈算法」、v1、`modes:['fog']`、`playerCounts:[2,3]`）。
- `tests/algorithms/registry.test.ts` — 三人支持清单、fog 算法清单与新增的 `mistgambit` 注册/文档断言。
- `algorithms/builtin/README.md`、`docs/AI_PLAYERS.md`、`docs/API.md`、`algorithms/docs/ALGORITHMS_NOTES.md` — 文档索引/清单更新。
- `algorithms/docs/RELEASE_NOTES.md`、`RELEASE_NOTES.md` — 4.2.5 算法发布记录补充。
- 未修改：`src/` 游戏引擎/API/规则、`maps/` 地图、`rl/`、其他算法模块、`script/fog-selfplay.mjs`。
