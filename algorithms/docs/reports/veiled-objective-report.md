# 帷筹算法（veiled-objective v1）测试报告

## 测试环境

| 项 | 值 |
|---|---|
| 代码版本 | `4.2.3`（分支 `release/4.2.3`，提交基线 `33282048`） |
| Node.js | `v24.16.0` |
| 平台 | Windows（PowerShell），ESM + TypeScript 引擎源码通过 `node --import tsx` 直驱 |
| 引擎 | 真实 `src/engine/`（`startGame` / `commitAndMaybeResolve` / `planning.ts` / `simultaneousResolve.ts` / `fog.ts`） |
| 视角投影 | `unitsForViewer` + `fogProjectionFor` + 仅本方 `plan.myQueue`（与 `sanitizeGameForResponse` 同口径，见 `script/fog-arena.mts`） |
| 测试日期 | 2026-12-30 |
| CPU | 宿主机 Windows 容器/虚拟机，未固定核心数；性能数字为本机实测 |

## 地图与模式变体（从 4.2.3 仓库核实）

| mapId | 人数 | 模式入口 | 视野（scout/ranger/infantry/support/heavy） | AP / maxTurns |
|---|---:|---|---|---|
| `fog-harbor` | 2 | `fog` | 4/3/2/2/1 | 6 / 20 |
| `fog-paths` | 2 | `fog` | 2/2/1/1/1 | 5 / 20 |
| `fog-crossing` | 3 | `fog`（22 轮揭雾） | 4/3/2/2/1 | 6 / 24 |
| `trench-run` | 2 | `--mode fog` 变体（18 轮揭雾） | 4/3/2/2/1 | 5 / 20 |
| `standoff` | 2/3/6 | `--mode fog` 变体（16 轮揭雾） | 3/2/2/1/1 | 5 / 18 |
| `dual-lanes` | 2 | `--mode fog` 变体 | 4/3/2/2/1 | 5 / 15 |

## 自动化测试

`npm run build && npm test` 全量通过；新增 3 个测试文件共 **45 例全过**：

| 文件 | 覆盖 |
|---|---|
| `tests/algorithms/veiled-objective.test.ts` | 接口守卫（非 fog/缺 owner/已提交/AP 耗尽）、确定性、只读投影源码断言、隐藏敌军与盲射合法目标、残影不当活单位与揭雾停止盲射、全部 6 张 fog 图整轮与整局零非法、741 次决策性能测试 |
| `tests/algorithms/veiled-objective-equivariance.test.ts` | `fog-crossing` 三座 120° 旋转像、`fog-harbor` 两座 180° 旋转像、玩家视角不含隐藏单位/对手队列 |
| `tests/algorithms/veiled-objective-simulator.test.ts` | 逐决策与 `planning.ts` 入队校验差分（6 图）、攻击形状覆盖、部署预算与 `attacksPerUnit` 上限 |
| `tests/algorithms/registry.test.ts` / `mode-rules.test.ts` / `api/arena-eval.test.ts` / `rl/test_round_robin_modes.py` | 注册元数据、fog 规则轴独占、三人竞技场可组批 |

## 主要强度评测（真实引擎、逐局换座、独立种子基 70000）

每图每对手 40 局，A 席为 `veiled-objective`，偶数/奇数局互换座位；种子 = `70000 + floor(i/2)×7919`。所有 720 局 **0 非法动作、0 未完赛**。

| 地图 | 人数 | 对手 | 胜/负/平 | 胜率 | Wilson 95% CI | 平均裁决分（我方/最强对手） | 最大决策耗时 |
|---|---:|---|---:|---:|---|---|---:|
| fog-harbor | 2 | fog-scout | 39/1/0 | 97.5% | 87.1–99.6% | 851 / 247 | 3.20 ms |
| fog-harbor | 2 | random-fog | 40/0/0 | 100% | 91.2–100% | 1525 / 68 | 3.12 ms |
| fog-harbor | 2 | veiled-objective（自博弈） | 20/20/0 | 50.0% | 35.2–64.8% | 442 / 442 | 3.29 ms |
| fog-paths | 2 | fog-scout | 40/0/0 | 100% | 91.2–100% | 1114 / 332 | 3.15 ms |
| fog-paths | 2 | random-fog | 40/0/0 | 100% | 91.2–100% | 1372 / 82 | 2.64 ms |
| fog-paths | 2 | veiled-objective | 20/20/0 | 50.0% | 35.2–64.8% | 466 / 466 | 2.69 ms |
| fog-crossing | 3 | fog-scout | 26/14/0 | 65.0% | 49.5–77.9% | 796 / 814 | 4.20 ms |
| fog-crossing | 3 | random-fog | 40/0/0 | 100% | 91.2–100% | 2319 / 191 | 4.44 ms |
| fog-crossing | 3 | veiled-objective | 14/26/0 | 35.0% | 22.1–50.5% | 647 / 811 | 5.11 ms |
| trench-run fog | 2 | fog-scout | 11/29/0 | 27.5% | 16.1–42.8% | 654 / 1019 | 2.04 ms |
| trench-run fog | 2 | random-fog | 40/0/0 | 100% | 91.2–100% | 1664 / 144 | 2.23 ms |
| trench-run fog | 2 | veiled-objective | 20/20/0 | 50.0% | 35.2–64.8% | 1099 / 1099 | 2.05 ms |
| standoff fog | 2 | fog-scout | 37/3/0 | 92.5% | 80.1–97.4% | 761 / 529 | 2.72 ms |
| standoff fog | 2 | random-fog | 40/0/0 | 100% | 91.2–100% | 1579 / 136 | 2.73 ms |
| standoff fog | 2 | veiled-objective | 20/20/0 | 50.0% | 35.2–64.8% | 549 / 549 | 2.93 ms |
| dual-lanes fog | 2 | fog-scout | 27/13/0 | 67.5% | 52.0–79.9% | 1348 / 1173 | 4.70 ms |
| dual-lanes fog | 2 | random-fog | 40/0/0 | 100% | 91.2–100% | 3014 / 534 | 8.90 ms |
| dual-lanes fog | 2 | veiled-objective | 20/20/0 | 50.0% | 35.2–64.8% | 1093 / 1093 | 6.22 ms |

汇总：对 `fog-scout` **180/240（75.0%，95% CI 69.2–80.1%）**；对 `random-fog` **240/240（100%，95% CI 98.4–100%）**；自博弈 114/240（47.5%，三人局 A 席轮转所致，非同构对称偏差）；全部 720 局 0 非法。

二人局（fog-harbor / fog-paths / trench-run / standoff / dual-lanes 对 `fog-scout` 合计）：154/200（77.0%）；三人局（fog-crossing 对 `fog-scout`）：26/40（65.0%）。

## 自定义对抗策略（独立种子基 90000，5 图 × 10 局 = 50 局/对手）

以 `fog-scout` 策略骨架派生 6 种针对性参数画像（`temp/custom-*.mjs`，仅测试用，不入库），覆盖 HQ 突袭、据点封锁、激进进攻、防守反击、侦察骚扰、重装推进：

| 对手画像 | 胜/局 | 胜率 | 非法动作 | 最大决策耗时 |
|---|---:|---:|---:|---:|
| custom-hq-rush | 26/50 | 52.0% | 0 | 4.00 ms |
| custom-cp-lock | 38/50 | 76.0% | 0 | 4.00 ms |
| custom-aggressive | 38/50 | 76.0% | 0 | 4.00 ms |
| custom-defensive | 47/50 | 94.0% | 0 | 4.00 ms |
| custom-scout-harass | 32/50 | 64.0% | 0 | 4.00 ms |
| custom-heavy-push | 36/50 | 72.0% | 0 | 12.00 ms |

自定义对手合计 **217/300（72.3%，95% CI 67.0–77.1%）**；全部统计合计 **751/1020（73.6%，95% CI 70.8–76.2%）**，非法动作 0。

## 失败案例分析与已知弱点

- **trench-run fog（27.5%）**：三格宽蛇形走廊 + 4 处 blocker 拐角使视线被反复切断，残影扩散的一跳近似容易把假设落在墙后；对手据点封锁与走廊伏击会造成我方中盘裁决分落后（典型种子 20000：第 10 轮后评分 642 vs 698，HQ 144 vs 143，据点 3 vs 5）。下一步方向：沿走廊爆破开路（heavy demolish）与拐角视野门控。
- **fog-crossing 三人局（65%，自博弈 A 席 35%）**：三方混战下「最近敌方总部」标量不能区分领先者与第三方威胁；A 席按局号轮转，`fog-crossing` 三座轮转导致 A 席样本中每局有两个 `veiled-objective` 对手，故自博弈 14/40 属多人席位轮换效应而非单挑弱势。下一步方向：显式领先者惩罚与两线受敌评估。
- **custom-hq-rush（52%）**：极端 HQ 优先对手在开阔图上能给总部造成高压，需要更精细的总部防御兵力调度。
- 参数标定与验证种子分离（标定 20000 / 50000，验证 70000 / 90000），但仍为单机离线搜索，非全局最优。

## 性能统计

| 口径 | 样本数 | p50 | p90 | p95 | p99 | max | 非法 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 单测压力（6 图 + 3/6 人 standoff，741 次决策） | 741 | 0.28 ms | 0.92 ms | 1.20 ms | 2.14 ms | **2.42 ms** | 0 |
| 强度矩阵（720 局全部 `veiled-objective` 决策） | 全量 | — | — | — | — | **8.90 ms**（dual-lanes vs random-fog） | 0 |
| 自定义对抗（300 局） | 全量 | — | — | — | — | **12.00 ms**（heavy-push） | 0 |

**硬限制 100ms 全部满足**，最大实测 12.00 ms，约为上限的 12%。算法内部无显式时间循环（评分与合法性校验为有界有限计算），不存在超时回退；`ctx.diagnostics.truncated` 未置位。空间复杂度：短期记忆 ≤96 局 ×10 假设、覆盖缓存 ≤1500 项、候选数组每步 ≤数千条。

## 修改清单与复现步骤

### 新增文件

| 文件 | 用途 |
|---|---|
| `algorithms/builtin/veiled-objective.mjs` | 帷筹算法 v1 源码（零 import） |
| `algorithms/docs/algorithms/veiled-objective.md` | 算法说明文档 |
| `algorithms/docs/reports/veiled-objective-report.md` | 本报告 |
| `script/fog-arena.mts` | 真实引擎玩家视角投影对战 harness |
| `script/fog-probe.mjs` | 开发诊断脚本（逐轮盘面与计划） |
| `tests/algorithms/veiled-objective.test.ts` | 接口/公平/合法性/整局/性能测试（13 例） |
| `tests/algorithms/veiled-objective-equivariance.test.ts` | 旋转等变与视角公平测试（3 例） |
| `tests/algorithms/veiled-objective-simulator.test.ts` | 规则镜像差分测试（3 例） |

### 修改文件

`algorithms/registry.mjs`（注册与元数据）、`algorithms/builtin/README.md`、`algorithms/docs/ALGORITHMS_NOTES.md`、`algorithms/docs/RELEASE_NOTES.md`、`RELEASE_NOTES.md`、`package.json` 及版本同步文件（`package-lock.json`、`public/version.js`、`README.md`、`skill/SKILL.md`、`tests/public/import-export.test.ts`，由 `npm run version 4.2.3` 生成）、`tests/algorithms/registry.test.ts`、`tests/algorithms/mode-rules.test.ts`、`tests/api/arena-eval.test.ts`、`tests/rl/test_round_robin_modes.py`。

### 复现命令

```bash
# 1. 版本与构建、全量测试
npm run check-version
npm run build && npm test

# 2. 算法注册与线上 runner（启动开发服务器后）
npm run dev
node algorithms/runner.mjs --algorithm veiled-objective \
  --url http://localhost:3100 --game <gameId> --token <playerToken> --side player_a

# 3. 帷筹算法专项测试（45 例，含性能）
npx vitest run tests/algorithms/veiled-objective.test.ts \
  tests/algorithms/veiled-objective-equivariance.test.ts \
  tests/algorithms/veiled-objective-simulator.test.ts

# 4. 自博弈合法性（原脚本默认 fog-scout；帷筹算法可用 --algo）
node script/fog-selfplay.mjs --algo algorithms/builtin/veiled-objective.mjs --games 4 --seed 20000

# 5. 复现强度矩阵（每组合 40 局，约 2 分钟/图）
node --import tsx script/fog-arena.mts --a veiled-objective --b fog-scout --map fog-harbor --games 40 --seed-base 70000 --quiet
node --import tsx script/fog-arena.mts --a veiled-objective --b fog-scout --map fog-paths --games 40 --seed-base 70000 --quiet
node --import tsx script/fog-arena.mts --a veiled-objective --b fog-scout --map fog-crossing --players 3 --games 40 --seed-base 70000 --quiet
node --import tsx script/fog-arena.mts --a veiled-objective --b fog-scout --map trench-run --mode fog --games 40 --seed-base 70000 --quiet
node --import tsx script/fog-arena.mts --a veiled-objective --b fog-scout --map standoff --mode fog --games 40 --seed-base 70000 --quiet
node --import tsx script/fog-arena.mts --a veiled-objective --b fog-scout --map dual-lanes --mode fog --games 40 --seed-base 70000 --quiet
# 将 --b 换为 random-fog 或 veiled-objective 即复现其余行；自定义对手画像位于 gitignored temp/custom-*.mjs
```

## 未运行 / 未覆盖项

- **竞技场正式跑批（`rl/evaluation/round_robin.py`）未运行**：本交付的 1020 局均使用 `script/fog-arena.mts` 真实引擎 headless 对拍；竞技场端到端 CLI 与榜单重算需 `rl/.venv` 与批量机器数据，未在本机执行，故不报告 Elo。
- **真实 HTTP 对局端到端（runner.mjs + REST）未逐局运行**：合法性差分已与 `planning.ts` 同源校验，但 REST 429/幂等链路未做大规模实测。
- **1000 局/单图单对手的超大样本未运行**：主要结论基于每组合 40 局（部分自定义组合 50 局），置信区间已列明；`trench-run` 与三人局的结论需要更大样本确认。
