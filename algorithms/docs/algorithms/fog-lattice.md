# fog-lattice — 雾格算法

> 单算法档案，遵循 `ALGORITHMS_NOTES.md` 的「阅读须知：当前口径」：性能与胜率结论必须带引擎版本 / 地图池 / harness / 局数 / 日期，未验证的项目明确标「未验证」。

> 实现记录：模型 GPT6.3Astra-medium-Codex；耗时 36 分钟 32 秒。

## 身份与文件

| 项 | 内容 |
|---|---|
| 入口 | `algorithms/builtin/fog-lattice.mjs`（策略接口 `decide`，每次返回一个动作入队，`null` 表示提交计划） |
| 私有模型 | `algorithms/lib/fog-lattice/index.mjs`（`modelFor` / `beliefs` / `profiles` / `scenarioModel` / `forecast`） |
| 算法名 / 注册键 | `fog-lattice`（`ALGORITHMS['fog-lattice']`） |
| 参与者 id | `algo_fog-lattice@v1`（大厅 bot type `algo_fog-lattice`；4.2.8 起进入竞技场「迷雾+同时」分榜） |
| 显示名称 | 雾格算法（Fog Lattice） |
| 当前版本 | **v1**（4.2.7 新增；4.2.8 仅统一档案 / 测试 / 私有库路径，行为与版本未变） |
| 支持模式 | 仅 `fog`（`ALGORITHM_META.modes = ['fog']`）；非 fog 直接返回 `null` |
| 支持人数 | 注册表 `playerCounts: [2, 3]`；覆盖 `fog-harbor` / `fog-paths` / `fog-crossing` / `dual-lanes` fog / `trench-run` fog / `standoff` fog 的 2 / 3 人布局（6 人布局未声明） |
| 依赖 | 纯 ESM JavaScript，无第三方包、无训练 / GPU / 网络 / 文件 I/O；复用 `builtin/horizon.mjs` 的 `__internals` 规则内核与 `lib/game-utils.mjs` 的部署工具 |
| 计时 / 预算 | `performance.now()` 单调时钟；单次 `decide` 软截止 48ms（候选 / 束扩展 / 情景循环内检查） |
| 档案 / 报告 | 本文；[fog-lattice-report.md](../reports/fog-lattice-report.md) |

## 定位

「雾格」把六角地图上的可见格、残影可达域和战略目标统一成离散概率格网。它只消费服务端玩家投影，
以轻量束搜索在 48ms 内给出整轮计划的下一步；定位是中等强度、低延迟的迷雾规划算法，并作为
残影概率格 + 多情景同步推演的对照实现。

## 信息边界

只消费服务端投影后的玩家视角（`sanitizeGameForResponse` / REST runner / `local-worker.ts` decide 通道同源）：

- `game.units`：己方全部单位 + 视野内敌军（隐藏敌军不在数组里）；
- `game.fog.visibleCells` / `fog.revealed` / `fog.lastSeen`：当前可见格、揭雾标志、己方残影；
- 公开 `cells` / `map.terrainCells` / `headquarters` / `controlPoints` / `resources` / `config` / 轮号；
- 本人 `plan.myQueue` 与公开的 `plan.committed`；玩家投影中的 `adjudication.scores[].total` 只用于识别领先者；
- `ctx.owner`。

**不读取**：观战 / 全量接口、`unitsForViewer` / `allUnitsForFullView` / `fogProjectionFor` / `getGameIndex`、
隐藏单位、对手队列、`tokens` / `rngState` / `lastEventSeq` / `stateVersion` / `viewerVision`、事件序号差、
`Math.random` / `Date.now`、环境变量与文件 / 网络 I/O。源码级断言见 `tests/algorithms/fog-lattice.test.ts`。

## 决策架构

1. **投影建模**（`modelFor`）：按 `game.fog.visibleCells` 与 `game.units` 构造 `horizon` 规则模型所需的局面
   快照（只含玩家可知单位），并把 `adjudication.scores[].total` 记为各座位总分。模型不修改传入视图。
2. **残影概率格**（`beliefs`）：遍历 `fog.lastSeen`，仅保留敌方、`hp > 0`、`age = round − seenRound ∈ [0, 1]`
   且当前不在 `units` 中的条目；按兵种 `moveRange` 在地形可达格内扩散，排除当前可见格、总部格与已占格，
   权重 `1 + max(0, 朝我方总部推进距离)`，原地停留权重取 `max(3, 候选数 × 1.6)`；总质量
   `0.86 × 0.72^age`，按权重归一化成每格概率。揭雾（`fog.revealed`）时清空残影信念。
3. **对手画像**（`profiles`）：由公开的总分、据点归属、可见敌军到各总部距离计算每名对手的突袭 / 占点 /
   守备 / 其它权重；多人局不把多个对手当作合作阵营。
4. **整轮束搜索**（`search`）：从当前 `myQueue` 前缀开始，按行动点逐层展开，默认束宽 **7**；每节点由
   `actions` 生成攻击（可见敌军 / 敌方总部 / 残影概率格）、治疗（支援兵 `healShape`）、移动（地形 BFS，
   排除已占与总部格）、部署（己方允许部署的 HQ / 据点相邻平地）与 `wait`，候选按分数排序，单节点最多
   **9** 个、同组（`action kind + 单位 / 兵种`）最多 2 个，并用 `horizon` 的 `isLegalNext` 逐条校验入队合法性。
5. **多情景同步推演**：对束内计划构造 4 个敌方情景——`kind 0` 仅当前可见兵力、`kind 1/2` 用残影众数
   位置补全隐藏敌军（`kind 2` 额外按朝我方总部前压加权）、`kind 3` 不补残影；每个情景用
   `forecast` 让各对手按画像贪心生成整轮队列，再调用 `horizon` 的同步结算内核模拟整轮。
6. **评分与发射**：启发式分（总部伤害 / 生存、击杀、兵力价值、据点流量、位置势能、信息收益、暴露风险）
   与情景期望 / 最坏值加权（`0.42 / 0.74 / 0.26`）选最佳完整计划；返回当前前缀的下一条动作。
7. **缓存与失败记忆**：计划缓存键为 `(game.id, owner, overrides)`，指纹覆盖轮号、单位、总部、据点、资源、
   可见格 / 残影 / 揭雾、地形、平衡配置、行动顺序与裁决总分；前缀一致命中缓存，否则重算。上一轮计划
   移动未到达且仍合法可站的目标格进入 `failed`，在移动评分中扣分；缓存 LRU 上限 32。
8. **守卫**：无 owner、非 fog、非 active、自己已淘汰 / 已提交、队列长度已达 `actionsPerTurn`、缺完整
   `fog.visibleCells` / `fog.lastSeen` 或地图格为空时返回 `null`。返回的每个动作都经 `isLegalNext`
   再次校验（不合法则返回 `null` 提交）；不生成 `demolish`。

## 性能与复杂度

- 单次决策软截止 **48ms**（`performance.now()`），候选循环、束扩展和每个情景评估前检查；超时返回当前
  已找到的最佳计划，诊断对象记录 `nodes` / `simulations` / `hit` / `truncated`。
- 主要开销：残影扩散 `O(残影数 × 地图格)`；束搜索上界 `O(束宽 7 × 行动点 × 每节点候选 9 × 评估)`；
  情景模拟 4 组 × 每对手整轮 forecast + `horizon` 同步结算。地图最大 200+ 格，实际受预算截断。
- 4.2.8 竞技场迷雾榜（8 算法 × 840 局，真实引擎 + 服务端投影，来源 `public/data/arena-leaderboard.json`）：
  `fog-lattice` 评分 **2206**、胜率 **95.8%**（805W / 33L / 2D）、平均决策耗时 **1.61ms**；混合对手池快照，
  不是单挑胜率，实时以 `/arena.html` 为准。

## 验证

### 自动化测试

| 文件 | 覆盖 |
|---|---|
| `tests/algorithms/fog-lattice.test.ts` | 接口守卫（非 fog / 缺 owner / 已提交 / AP 耗尽 / 终局 / 缺 fog 字段）；同视角确定性；源码不触碰全量 / 旁路接口与随机源；隐藏单位位置变化不影响决策；2 人 / 3 人真实引擎整轮零非法、队列不超 AP；多地图整局零非法并正常终局；单次 decide 耗时断言 |
| `tests/algorithms/registry.test.ts` | 注册表 `modes: ['fog']`、`playerCounts: [2, 3]`、`algo_fog-lattice@v1` 断言 |

### 复现

```bash
npm run build
npx vitest run tests/algorithms/fog-lattice.test.ts
node --import tsx script/fog-lattice-arena.mjs
```

`script/fog-lattice-arena.mjs` 用真实引擎 + 服务端投影跑 `fog-lattice` 对 `fog-scout` 单局，记录逐次 decide
耗时、非法动作与结果；跨算法批量评测可复用 `script/fog-arena.mts`（`--a fog-lattice --b <algo>`）或
竞技场 `round_robin.py --mode fog`。详细实测记录见 [fog-lattice-report.md](../reports/fog-lattice-report.md)。

## 已知限制

- **规则内核依赖**：私有模型复用 `builtin/horizon.mjs` 的 `__internals`（模型构造、形状瞄准、合法性、
  同步结算），不是独立结算镜像；`horizon` 的规则实现变动会影响本算法，后续应拆出公共规则库。
- **残影信念近似**：只保留 1 轮内残影、按兵种 `moveRange` 做地形可达近似，不做跨轮轨迹衰减联合推断；
  战斗模拟用确定性期望伤害，真实引擎仍按每次掷骰结算。
- **无旋转等变契约**：同分候选按输入数组 / 方向扫描顺序打破平局，未单独保证棋盘旋转下决策互为旋转像；
  与 `fog-scout` / `sonar` / `veiled-objective` / `mistgambit` / `penumbra` 的等变回归不同口径。
- **动作空间**：只生成攻击 / 治疗 / 移动 / 部署 / `wait`，不主动生成 `demolish`；`trench-run` 等走廊图的
  破墙开路收益未建模。
- **墙钟预算**：48ms 软截止依赖机器性能，重载下可能提前截断；测试在指定地图 / 种子下断言单次 <100ms，
  最坏规模未做全量压测。
- **6 人布局**：引擎与离线工具可运行 `standoff` 6 人 fog，但注册表 `playerCounts` 为 `[2, 3]`，未声明 6 人。

## 版本沿革

| 版本 | 日期 | 变化 |
|---|---|---|
| v1 | 2026-12-31 | 随 4.2.7 新增：残影概率格信念、束宽 7 整轮计划、4 情景同步推演与 48ms 软预算；注册 `modes: ['fog']`、`playerCounts: [2, 3]`。4.2.8 仅统一档案 / 测试 / 私有库路径，算法行为与版本号未变。 |
