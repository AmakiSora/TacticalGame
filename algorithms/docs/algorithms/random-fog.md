# random-fog — 迷雾随机算法

> 实现记录：模型未记录；耗时未记录。

> 单算法档案，遵循 `ALGORITHMS_NOTES.md` 固定模板。

## 身份与文件

| 项 | 内容 |
|---|---|
| 文件 | `algorithms/builtin/random-fog.mjs` |
| 算法名 | `random-fog` |
| 注册键 | `random-fog`（`ALGORITHMS['random-fog']`） |
| 竞技场参与者 id | `algo_random-fog@v1`（4.2.0 起进竞技场「迷雾+同时」分榜） |
| 显示名称 | 迷雾随机算法（Random Fog） |
| 定位 | 迷雾+同时模式的最弱基准算法，用于对照测试、模式隔离冒烟与 decide 通道投影回归 |
| 版本 | v1（4.2.0） |
| 实现日期 | 2026-12-29（4.2.0） |
| 语言 | JavaScript (ESM) |
| 接口类型 | 策略接口（`decide`） |
| 支持模式 | 仅迷雾+同时（fog） |

## 算法原理

迷雾+同时 = **同时回合 × 视野迷雾**：动作入队而非立即执行，全员提交后按行动点分步结算
（详见 `skill/fog.md`）；算法只能拿到**服务端投影后的本人视角**——`game.units` 只含自己全部
单位与视野内敌军，隐藏敌军不在数组里，`game.fog.lastSeen` 是本阵营的残影（快照，不是目标）。
本条目每轮从所有合法**计划动作**中均匀随机选一个入队，返回 `null` 即提交计划（end-turn），
没有启发式或评估函数。

枚举层与同时随机算法 [`random-sim`](random-sim.md)、[`random-royale`](random-royale.md)
共用 `algorithms/lib/random-plan.mjs`；迷雾只多一件事：**攻击瞄准点在可见敌军之外加入残影
所在格**（`skill/fog.md`：残影不是目标，只有格子是合法盲射瞄准点）。非 fog 对局没有
`lastSeen`，盲射候选恒为空，random-sim / random-royale 行为逐字节不变。

本文件不做任何反推：不根据公开信息猜隐藏单位的位置，不读取视野外的任何敌军数据，也不使用
炮火/贴目等非 fog 机制。

## 信息边界

只消费服务端投影后的玩家视角与 `ctx.owner`：

- `game.units` 只含己方全部单位与当前视野内敌军，隐藏敌军不在数组里；
- `game.fog.lastSeen` 是己方残影快照，只把残影**所在的格**作为盲射候选，不把残影当作目标或活单位；
- `game.fog.revealed` 为真、残影过期（`seenRound < round - 1`）、属于己方或 `hp <= 0` 时不瞄准；
- 公开地形、总部、据点、资源、配置与本人 `plan.myQueue`；不读全量 / 观战接口、`rngState` / `tokens` /
  `lastEventSeq` / 对手队列，也不按地图 id 分支。

随机选择优先使用 `ctx.rng`（评估链路由 `decisionSeed` 派生），未注入时以 `Math.random` 作为基线回退。

## 决策逻辑

每次 `decide` 调用：

### 0. 前置短路

- 无 `ctx.owner` 或无 `game.plan` → `null`；
- `plan.committed` 已含己方 → `null`（等结算）；
- `plan.myQueue.length >= balance.actionsPerTurn` → `null`（预算用尽）。

### 1. 攻击（可见敌军 + 残影盲射，按形状瞄准格子）

瞄准点 = `utils.enemyTargets`（视野内敌军单位 + 敌方总部）去重后追加 `fog.lastSeen`
里属于敌方、`hp > 0`、未过期（`seenRound >= round - 1`）的残影格；揭雾（`fog.revealed`）
后残影不再追加。按 `config.units.<type>.attackShape` 镜像引擎的瞄准合法性：`single`
射程内、`line` 落在六向射线上、`arc` 仅相邻格；起点使用该单位在队列中的**投影站位**，
因此支持"先移动后攻击"。同一单位已排攻击数达到 `balance.attacksPerUnit`（默认 1）后不再枚举。

### 2. 治疗（瞄准格子）

支援兵按 `healShape` 瞄准受伤友军所在格；迷雾无炮火，危险区过滤恒通过。

### 3. 移动

从投影站位做**只按地形**的 BFS（水/障碍挡路，单位/总部不挡路），排除己方队列已认领
的目的格与投影后仍被占据的格子。隐藏敌军占据的格子无从得知，走进去会在结算按同时冲突
规则失败（`destination_conflict` / `destination_occupied`）——这是迷雾随机基线的固有代价。

### 4. 部署

己方可部署据点 × `config.units` 全兵种 × 相邻空地；补给预算扣减队列中已计划部署的花费。

### 5. 随机选择

```javascript
if (allActions.length === 0) return null;  // 无合法计划动作，直接提交
return allActions[Math.floor(rng() * allActions.length)];  // ctx.rng 优先，缺省 Math.random
```

评估/训练注入 `ctx.rng`（由 `decisionSeed` 派生）时按种子可复现；线上无种子保持随机。

## 实现细节

- 所有枚举都镜像 `src/engine/planning.ts`：形状瞄准、攻击次数上限、队列前缀投影、
  地形寻路、部署预算扣减——不依赖服务器拒绝来发现非法动作。计划期引擎只校验形状与
  射程，不要求瞄准格上有单位，所以盲射残影格天然合法。
- 残影过滤与 [`fog-scout`](fog-scout.md) 同口径（敌方、`hp > 0`、一轮内）；服务端投影本身
  已按一轮规则裁剪，这里只是镜像兜底。
- 单步决策远低于 0.1 秒；无 rollout、无搜索。

## 验证

- `tests/algorithms/random-fog.test.ts`：无可见敌军时瞄准残影格、残影格同样受形状/射程
  约束、可见敌军与残影格进入同一次均匀抽取、过期/己方/揭雾后的残影不再瞄准、隐藏单位
  不在投影里就永远不会被瞄准；真实 `fog-harbor` 对局按座位投影喂给算法，双方整轮入队
  零拒绝并推进轮次。
- `tests/rl/local-worker.test.ts`：decide 通道在 fog 局喂给算法的是本人座位的玩家投影
  （视野外敌军一个都不在 `units` 里、服务端私有状态与对手计划队列被剥掉），编排器读的
  `state` 快照仍是全量；`trench-run` 与 `standoff` 的 fog 变体同样可跑。
- `tests/rl/test_round_robin_modes.py`：`--mode fog` 只发现注册表声明 `fog` 的算法（当前 8 个），
  `fog-harbor` 按地图默认模式归为 fog，三人 manifest 登记为 `fog-3p-v1`。
- 竞技场冒烟：`evaluate_cross.py --player-a algo:fog-scout@v1 --player-b algo:random-fog@v1
  --map fog-harbor --games 1` 正常完赛（20 回合 / 274 动作，fog-scout 胜），记录带
  `mode: "fog"`、`rulesVersion: "fog-2p-v1"`。
- 大厅 bot 接口：迷雾图可添加 `algo_random-fog`；其他模式按注册模式被拒。

## 性能表现

4.2.8 迷雾竞技场（8 算法 × 840 局，真实引擎 + 服务端投影）：评分 512、胜率 0.0%（0W / 840L / 0D）、
平均决策耗时 1.20ms。作为迷雾+同时模式的随机下界基准，任何有意义的迷雾算法都应远胜于它；
该快照为混合对手池数据，实时以 `/arena.html` 为准。

## 兼容性

- **支持模式**：仅迷雾+同时（fog）
- **地图兼容性**：`fog-harbor`（2 人）/ `fog-paths`（2 人）/ `fog-crossing`（3 人），以及
  多模式图 `dual-lanes`、`trench-run` 的 fog 变体（2 人）与 `standoff` 的 fog 变体（2 / 3 / 6 人）；
  视野半径、兵种与部署规则全部从 `config` 读取，实现不按 `mapId` 分支
- **运行环境**：Node.js ≥ 24，纯 JavaScript，无外部依赖

## 使用方式

前端：迷雾图大厅「添加 AI → 算法脚本」选择「迷雾随机算法」。

```bash
node algorithms/runner.mjs --algorithm random-fog \
  --url http://localhost:3100 --game <gameId> --token <playerToken> --side player_a
```

竞技场（2 人）：`rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py --mode fog
--maps fog-harbor,fog-paths,trench-run,standoff --games 24`（只跑声明 fog 的算法，RL 模型不参评；
`fog-crossing` 只有三人布局，须 `--player-count 3` 单独组批；`standoff` 的三人迷雾批仍受
「至少 3 个 fog 算法」限制）。

## 一句话总结

迷雾随机算法 = 同时回合计划队列的均匀随机入队（与 random-sim 共用枚举库）+ 把 `fog.lastSeen`
残影格纳入随机瞄准点，只消费本人座位的玩家视角，独立注册为 `algo_random-fog@v1`，是迷雾+同时
模式的随机基线。

## 已知限制

- 无任何信念推断、搜索或威胁评估，盲射命中率完全取决于残影是否仍然有效；
- 随机入队不保证队列内动作协同，移动 / 部署仍可能因隐藏敌军占位或碰撞在结算期失败；
- 线上未注入 `ctx.rng` 时使用 `Math.random`，同一视角的决策不可复现（评估 / 测试应注入种子）；
- 仅作为基线，不用于强度宣称；新迷雾地图需通过真实引擎整局合法性与三观者投影回归验证。

## 版本沿革

| 版本 | 日期 | 变化 |
|---|---|---|
| v1 | 2026-12-29 | 随 4.2.0 新增：复用 `lib/random-plan.mjs` 枚举并加入 `fog.lastSeen` 残影格盲射；注册 `modes: ['fog']`、`playerCounts: [2, 3]`。4.2.8 仅统一档案 / 报告 / 测试口径，行为与版本号未变。 |
