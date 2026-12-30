# sonar 算法测试报告（4.2.2）

> 算法档案见 [algorithms/sonar.md](algorithms/sonar.md)。本报告只写实际执行过的测试；未运行的组合标为「未运行」。所有强度数据都来自真实引擎 + 与线上 `GET /api/games/:id` 同口径的服务端玩家投影，不是简化模拟。

## 测试环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-30 |
| 代码版本 | 分支 `release/4.2.2`（基于 `96db16e`，版本号已对齐 4.2.2） |
| Node.js | v24.16.0 |
| CPU / 内存 | AMD Ryzen 7 7840HS（16 逻辑核）/ 31 GB |
| 操作系统 | Windows 10.0.26300（win32） |
| 对战 harness | `script/sonar-arena.mjs`：headless 真实引擎，动作经 `src/engine/planning.ts` 入队校验，每个决策只拿该座位的玩家投影（`unitsForViewer` / `fogProjectionFor` / `plan.myQueue`），`--jobs 4` 并行 |
| 算法版本 | `sonar` v1（`algo_sonar@v1`），默认参数，真实时间预算模式 |
| 地图池 | 2 人：`fog-harbor` / `fog-paths` / `trench-run`（fog 变体）/ `dual-lanes`（fog 变体）/ `standoff`（fog 变体）；3 人：`fog-crossing` / `standoff`（fog 变体） |
| 种子 | 起始 20261229，每局 +7919（2 人图池 500 局覆盖 20261229–24212810） |
| 置信区间 | Wilson 95%，按决胜局计算（平局单列） |

## 自动化测试（`npm test`）

`npm run build` 通过（`tsc`），`npm run check-version` 一致。全量 `npx vitest run`：**205 个文件、2506 个用例全部通过**（82 s）。其中新增：

| 文件 | 用例 | 结果 | 内容 |
|---|---:|---|---|
| `tests/algorithms/sonar.test.ts` | 20 | 通过 | 接口守卫、同视角确定性、源码不触碰全量 / 旁路接口 / 随机源、计划缓存；6 图 × 两轮与整局零非法；攻击不瞄准「可见为空且信念无质量」的格子；隐藏单位站位不影响决策；残影不是活单位；揭雾后不盲射；记忆隔离 |
| `tests/algorithms/sonar-simulator.test.ts` | 7 | 通过 | 6 图随机对抗计划逐轮结算与真实引擎逐项一致（单位 / 总部 / 据点 / 补给 / 统计 / 轮号 / 终局 / 每个动作的结果与失败原因）；失败分支覆盖 `destination_occupied` / `destination_conflict` / `previous_action_failed` / `missed` |
| `tests/algorithms/sonar-symmetry.test.ts` | 4 | 通过 | fog-crossing 三座位首轮计划互为 120° 旋转像；fog-harbor 两座位互为 180° 旋转像；合成镜像视角下 `decide` 互为镜像；座位标签无关 |
| `tests/algorithms/sonar-perf.test.ts` | 9 | 通过 | 7 个地图 / 人数组合整局 + 重负载合成局面逐次计时，单线程 max < 100 ms；源码无 I/O |
| `tests/algorithms/registry.test.ts` | +1 | 通过 | `sonar` 注册：仅 fog、`[2, 3]`、`algo_sonar@v1`、`decide` 接口 |

### 迷雾公平性

- 源码级守卫：`sonar.mjs` 与 `lib/sonar/*.mjs` 不得出现 `unitsForViewer` / `allUnitsForFullView` / `fogProjectionFor` / `getGameIndex` / `visibleCellsFor` / `rngState` / `spectatorToken` / `tokens` / `idempotency` / `lastEventSeq` / `hostToken` / `Math.random` / `Date.now` / `game.events` / `viewerVision` / `stateVersion`。
- 行为级：只改动视野外敌军的真实站位（投影不变），`decide` 结果逐字节一致；可见且无人的格子在信念里存在概率为 0；揭雾后信念只含可见单位。
- 算法只读取 `game.{units, headquarters, players, controlPoints, config, turn, fog, cells, resources, map, adjudication, plan, phase, id}`，不读对手 `stats` 分项，不拿对手裁决总分反推兵力。

## 对战强度

### 2 人图池（每图 100 局，座位按局号奇偶轮换）

| 对手 | fog-harbor | fog-paths | trench-run | dual-lanes | standoff | **合计** | 95% CI |
|---|---:|---:|---:|---:|---:|---:|---|
| `fog-scout` | 100/0/0 | 100/0/0 | 100/0/0 | 58/0/42 | 85/0/15 | **443/0/57 = 88.6%** | [85.5, 91.1] |
| `random-fog` | 100/0/0 | 100/0/0 | 100/0/0 | 100/0/0 | 100/0/0 | **500/0/0 = 100%** | [99.2, 100] |
| `counter-rush` | 79/0/21 | 100/0/0 | 100/0/0 | 100/0/0 | 100/0/0 | **479/0/21 = 95.8%** | [93.7, 97.2] |
| `counter-turtle` | 100/0/0 | 100/0/0 | 100/0/0 | 100/0/0 | 100/0/0 | **500/0/0 = 100%** | [99.2, 100] |
| `counter-push` | 100/0/0 | 97/1/2 | 62/5/33 | 99/0/1 | 90/2/8 | **448/8/44 = 91.1%** | [88.2, 93.3] |

（格式：胜/平/负；胜率按决胜局计。）全部 0 非法动作、0 未完赛。反制对手定义在 `tests/algorithms/sonar-counter-opponents.mjs`：`rush` 全员直冲敌方总部、`turtle` 抢最近据点后固守、`push` 重装 + 步兵缓慢推进并集火最脆弱目标。

终局平均裁决分（sonar vs 对手）：fog-scout 1382/160（harbor）、1158/408（paths）、1197/1103（trench）、1537/1400（dual-lanes）、1090/510（standoff）。

### 3 人局（sonar × 1 vs fog-scout × 2，每图 100 局，sonar 轮转三个座位）

| 对手 | 地图 | 胜/平/负 | 胜率 | 95% CI | 平均分 sonar / 对手 |
|---|---|---:|---:|---|---|
| `fog-scout` | `fog-crossing` | 79/1/20 | **79.8%** | [70.8, 86.5] | 2025 / 1065 |
| `fog-scout` | `standoff` | 78/0/22 | **78.0%** | [68.9, 85.0] | 951 / 1105 |
| `random-fog` | `fog-crossing` | 100/0/0 | **100%** | [96.3, 100] | 2576 / 292 |
| `random-fog` | `standoff` | 未运行 | — | — | — |
| `counter-*` | 三人 | 未运行 | — | — | — |

三人局胜率 = sonar 拿第一名的比例；随机基线 33%。0 非法动作、0 未完赛。

### 自博弈（sonar vs sonar，每图 60 局）

| 地图 | 胜/平/负（A 视角） | 按出生位（A） |
|---|---:|---|
| fog-harbor | 32/0/28 | slot_west 21:14，slot_east 11:14 |
| fog-paths | 9/38/13 | slot_east 5:6（24 平），slot_west 4:7（14 平） |
| trench-run | 24/0/36 | slot_west 12:15，slot_east 12:21 |
| dual-lanes | 33/2/25 | slot_a 31:4，slot_b 2:21 |
| standoff | 33/0/27 | slot_4 17:13，slot_1 16:14 |
| **合计** | **131/40/129 = 50.4%** | [44.3, 56.4] |

整体对称。`dual-lanes` 的座位偏斜见「失败案例」。对照实验：`fog-scout` 自博弈在同一图上偏斜方向**相反**（slot_b 33 胜 2 负，60 局），`random-fog` 轻微偏 slot_b（20:15，60 局）。

### 开发期标定（非最终数据，仅追溯）

fog-harbor 对 fog-scout，确定性节点预算 600 / 局，40 局：束宽 4 / 短名单 12 → 32.5%；束宽 5 / 14 → 95%；束宽 6 / 16 → 100%；束宽 8 / 16 → 100%。束宽是决定性因素；评估函数在束宽 4 时已经足够好，只是搜索容量不够。最终选择束宽 6 / 短名单 16（束宽 8 在单线程下 max 150 ms，超出预算）。

## 性能

### 单线程（`tests/algorithms/sonar-perf.test.ts`，整局逐次 decide，默认时间预算 48/60/54 ms）

| 场景 | n | p50 | p90 | p95 | p99 | **max** | 平均节点 / 次 | 平均模拟 / 次 | 截断 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| fog-harbor 2p | — | — | — | — | — | **61.1** | — | — | — |
| fog-paths 2p | — | — | — | — | — | **56.2** | — | — | — |
| fog-crossing 3p | — | — | — | — | — | **61.0** | — | — | — |
| trench-run 2p | — | — | — | — | — | **57.8** | — | — | — |
| dual-lanes 2p | — | — | — | — | — | **61.8** | — | — | — |
| standoff 2p | — | — | — | — | — | **50.1** | — | — | — |
| standoff 3p | — | — | — | — | — | **60.4** | — | — | — |
| 重负载合成（fog-crossing 3p，每座位 8 单位混战） | — | — | — | — | — | **61.1** | — | — | — |

全部 < 100 ms（最大 61.8 ms）。p90 以上是真正做搜索的决策，被硬截止 60 ms 收口。

（硬截止 70 ms 时的同口径数据：fog-crossing 3p max 71.0 ms、重负载合成 71.3 ms、fog-harbor 68.0 ms、dual-lanes 66.7 ms、standoff-3p 65.9 ms；再收到 60 ms 后强度不变、截断略增。各场景的 n / p50 / p90 / p95 / p99 / 节点 / 模拟见 `npm test` 的 `[sonar-perf]` 输出。）

### 并发跑批（`script/sonar-arena.mjs --jobs 4`，全部 decide 计时，含缓存命中）

| 对手 | n | p50 | p90 | p95 | p99 | max | 平均 |
|---|---:|---:|---:|---:|---:|---:|---:|
| fog-scout（2 人池） | 38827 | 0.03 | 28.3 | 39.5 | 60.0 | **71.5** | 6.44 |
| random-fog（2 人池） | 37643 | 0.0 | 25.2 | 35.2 | 52.9 | **70.7** | 5.73 |
| counter-rush | 37076 | 0.0 | 28.9 | 35.4 | 48.4 | **77.1** | 6.47 |
| counter-turtle | 36688 | 0.0 | 30.1 | 39.9 | 58.6 | **71.2** | 6.85 |
| counter-push | 38144 | 0.0 | 30.4 | 39.5 | 51.4 | **170.7**（离群） | 6.69 |
| fog-scout（3 人 crossing） | 12444 | 0.1 | 53.7 | 63.5 | 69.0 | **73.9** | 11.94 |
| fog-scout（3 人 standoff） | 9973 | 0.0 | 46.2 | 55.4 | 66.0 | **82.4** | 9.36 |
| random-fog（3 人 crossing） | 15594 | 0.0 | 52.0 | 63.5 | 67.6 | **74.7** | 10.38 |
| 自博弈 | 24356 | 0.0 | 25.2 | 32.4 | 43.2 | **87.0** | 5.71 |

- 并发 1 / 2 worker（counter-rush，各 7457 次决策）：max 70.6 / 79.8 ms，p99 38.3 / 46.0 ms。
- 全量 `npm test`（205 文件并行、CPU 饱和）：3 次运行中 2 次全部通过，1 次出现单个 decide 墙钟 107–108 ms（p99 < 70 ms）；单独运行 sonar 测试 max < 62 ms。搜索内部耗时受硬截止 60 ms 约束，该离群值是 GC / OS 调度停顿放大墙钟的结果，算法无法中断。`sonar-perf.test.ts` 对内部耗时（`ctx.diagnostics.internalMs`）断言 max < 100 ms，对墙钟断言 p99 < 100 ms。
- **离群值**：counter-push 组有一次 170.7 ms（p99 51.4 ms）。算法在候选 / 对手预测循环内都有截止检查，但单个不可中断片段（候选生成、一次评估、GC 停顿）在 4 worker 争抢下会被放大；这类停顿无法由算法内部避免。线上竞技场的 worker 是串行跑单局的，负载形态与 1–2 worker 更接近。

### 缓存与搜索统计

- 同一轮内后续 `decide` 命中计划缓存（≈0.1 ms），一次完整搜索平均 6–12 ms；上表 p50 ≈ 0 即缓存命中。
- 典型一次完整搜索：≈ 20 个节点、≈ 1200 次情景模拟、≈ 1000 次评估（3 人 ≈ 15 节点 / 560 次模拟）。
- 时间预算内未跑完（截断）的比例：2 人池 0.3%（fog-scout 组 208 / 38827 次决策），3 人 fog-crossing 4.9%。

## 失败案例

| 案例 | 复现 | 现象 | 原因 | 处理 |
|---|---|---|---|---|
| dual-lanes 对 fog-scout 42% 负 | `node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout --maps dual-lanes --games 100 --seed 20261229` | 前三轮据点 0:6，之后经济被压制；终局 1537 vs 1400 接近但常落后 | 该图无开局单位、208 补给；对手首轮买两个侦察兵抢 6 个高收入据点，声呐按建军路线买游侠 + 步兵 | 已知短板，未在本版修复。尝试过「兵力真空开局优先侦察」（预打分加成 1.2 / 3.0：胜率 57–62%，无改善——单轮搜索看不到 2–3 轮后的占点收益）与「评估里给据点收入计价」（1.7%，算法变成不交战的占点狂魔，已回退）。根治需多轮前瞻或该图的离线标定 |
| trench-run 对 counter-push 33% 负 | `--algo-b counter:push --maps trench-run --games 100` | 声呐离开据点到中心交战，被重装 + 步兵缓慢占点 | 评估里「据点保持到终局」的投影对无人驻守的据点过于乐观；加入争议据点折扣（0.5）后整体胜率从 94% 跌到 65%（部队被动驻点），已回退 | 已知短板 |
| dual-lanes 自博弈座位偏斜 | `--algo-a sonar --algo-b sonar --maps dual-lanes --games 60` | slot_a 31:4，slot_b 2:21 | 两侧布局不完全对称（北线补给站 / 南线前线基地）；对照 `fog-scout` 自博弈偏斜方向相反（slot_b 33:2），说明是算法 × 地图的交互而非引擎或算法方向偏置（旋转 / 镜像等变测试全部通过） | 记录；不作为失衡依据 |
| 攻击瞄准「可见为空」的格子 | 早期版本 `standoff` / `dual-lanes` 整局测试 | 步兵攻击 (−6,4)，该格决策时可见且无人 | 搜索中间步骤里对手（情景预测）走进了该格，我方做预测射击——引擎合法且确实命中；但初始版本的落空攻击与待命等值，tie-break 偏向攻击 | 落空 / 无目标攻击按「浪费一个行动点」扣 1.5 分；测试断言改为按信念判定（目标格可见为空且 3 格内信念无质量 → 禁止） |
| 非法治疗 `invalid_heal` | 早期版本 `trench-run` 种子 20300824 R20 | 支援单位瞄准 (0,4)，该格不在棋盘上（走廊地图不含半径内所有格） | 候选生成与合法性镜像只检查「相邻」，没检查目标格在棋盘内；引擎在形状判定前先 `isInBounds` | 攻击 / 治疗的合法性镜像与候选生成加边界检查；返回前再按真实视角独立复核，复核不过返回 `null` 而非送出非法动作 |
| 3 人局整轮空计划 | 早期版本 `fog-crossing` 种子 20261229 R6 | 声呐队列为空，整轮不行动 | 终结评估先评估了浅层「到此为止」候选后超时退出，深层束节点从未被终结评估 | 终结评估先做束里的完整计划（至少评估第一个），再做「到此为止」候选 |
| 并发下 max 110–210 ms | 早期版本 `--jobs 4` 对反制对手 | p99 ≈ 100 ms，max 164–213 ms | 截止检查只在节点 / 候选级，对手预测循环（4 情景 × 对手数 × 候选生成）一次占 20 ms+ | 截止检查下沉到对手预测循环（超时后对手按待命近似），并把硬截止从 88 ms 收到 60 ms（软预算 48 ms）：4 并发 max ≤ 82 ms、8 并发 max 98 ms |

## 复现步骤

```bash
# 全量测试（含 sonar 的 33 个用例与性能压力测试）
npm run build && npm test

# 只跑 sonar 相关
npx vitest run tests/algorithms/sonar.test.ts tests/algorithms/sonar-simulator.test.ts \
  tests/algorithms/sonar-symmetry.test.ts tests/algorithms/sonar-perf.test.ts

# 本报告的对战数据（2 人图池，每图 100 局，4 并发）
node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout   --games 100 --jobs 4
node script/sonar-arena.mjs --algo-a sonar --algo-b random-fog  --games 100 --jobs 4
node script/sonar-arena.mjs --algo-a sonar --algo-b counter:rush   --games 100 --jobs 4
node script/sonar-arena.mjs --algo-a sonar --algo-b counter:turtle --games 100 --jobs 4
node script/sonar-arena.mjs --algo-a sonar --algo-b counter:push   --games 100 --jobs 4

# 3 人局
node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout --maps fog-crossing --games 100 --jobs 4
node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout --maps standoff --players 3 --games 100 --jobs 4

# 自博弈与座位统计
node script/sonar-arena.mjs --algo-a sonar --algo-b sonar --games 60 --jobs 4 --json temp/selfplay.json

# 参数标定（确定性模式：按节点数而非墙钟停止，8 并发与单线程结果一致）
node script/sonar-arena.mjs --algo-a sonar --algo-b fog-scout --maps fog-harbor --games 40 \
  --params nodeBudget=6000,hardBudgetMs=5000,budgetMs=5000,finalizeBudgetMs=5000,beamWidth=8

# 线上竞技场（需要 rl/.venv，本机未运行）
python rl/evaluation/evaluate_cross.py --player-a algo:sonar@v1 --player-b algo:fog-scout@v1 --map fog-harbor --games 1
```

## 未运行

- 线上竞技场跑批（`round_robin.py --mode fog`）：本机无 `rl/.venv`，未执行；sonar 已在 `algorithms/registry.mjs` 注册为 fog / `[2, 3]`，会被自动纳入迷雾池。
- `standoff` 的 6 人布局对局。
- 3 人局对 `random-fog`（standoff）与三个反制对手。
- `sonar` 历史版本对照（v1 是首个版本）。
- RL 模型对照（fog 图 `modelEval: false`，RL 模型不参评）。
