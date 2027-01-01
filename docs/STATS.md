# 统计与数据看板

统计页与娱乐数据页都是纯静态页面，分别读取 `public/data/stats.json` 与 `public/data/fun-stats.json`，不访问对局 API。数据由脚本扫描 `records/V2` 与 `records/V3` 回放生成：

```bash
npm run stats
# 等价于 node script/generateStats.mjs

npm run fun-stats
# 等价于 node script/generateFunStats.mjs

npm run stats-all
# 依次刷新回放统计两份 + 竞技场榜单与玩法统计
```

新增或更新回放后运行 `npm run stats-all` 即可同时刷新两个看板。

统计源数据（`records/` 之外的 `arena/matches.jsonl`、`arena/details/`、`rl/models/`）均在本机且被 git 忽略。评估控制台的「重算榜单」与跑批结束后的自动重算走同一预检口径：源数据不完整时重算被拒绝、旧榜单保留；只有操作者在控制台显式「清空旧局」后的下一次重算会带 `--allow-incomplete`，允许生成空榜（放行只消费一次，普通重算不带）。跑批、清空、重算三类任务在控制台后端互斥，冲突返回 409；重算进行中再收到重算请求会标记 dirty 并在当前轮结束后补跑一次，不漏批次。生成器会先做输入预检：回放/统计源缺失、有效局数为 0、arena 未知参与者超过 10% 或明细覆盖率低于 80% 时默认非零退出，不改动已跟踪的 `public/data/*.json`；确需降级输出时显式加 `--allow-incomplete`（`stats-all` 会原样透传）。`stats-all` 五个阶段先写入 `temp/` 暂存目录，全部成功并校验 JSON 后才发布到 `public/data/`；任一生成阶段失败时正式产物保持上一版。生成器同时采用严格参数解析与原子写，未知选项/缺值/拼写错误会直接报错而不是按默认路径覆盖产物。

## 迷雾+同时（fog）

迷雾局自 4.0.3 起**纳入回放统计**：房主把 fog 回放按既有命名归档到 `records/V3`（导出与归档流程同其他模式，终局后无需观战令牌即可导出全量），`npm run stats-all` 即把 fog 局计入 `public/data/stats.json` / `fun-stats.json`。统计脚本按 `game_start.mode` 通用解析，前端已支持 fog 标签、筛选与模式分布；盲射落空（`hit:false`）计入攻击落空率，fog 无炮火事件。

迷雾自 4.2.0 起**进入竞技场（仅内置算法）**：`rl/evaluation/round_robin.py --mode fog` 只跑注册表声明 `fog` 的算法（`random-fog` / `fog-scout` / `sonar` / `veiled-objective` / `fog-weaver` / `mistgambit` / `penumbra` / `fog-lattice`），对局以 `mode: "fog"`、`rulesVersion: "fog-2p-v1"` 写入 `arena/matches.jsonl`，`/arena.html` 按模式另开「迷雾+同时」分榜（有对局后才出现，空榜不渲染），`npm run arena-stats` 同口径计入玩法统计。评估链路的保密由 `rl/training/local-worker.ts` 的 decide 通道按座位做服务端投影，算法只拿本人视角。fog 图（含多模式图的 fog 变体）仍设 `modelEval: false`：RL 模型不参评迷雾，含模型的批次在组批阶段跳过，算法对算法照跑。

## 竞技场数据

竞技场数据独立成链：对战记录在 `arena/matches.jsonl`（由 `rl/evaluation/round_robin.py` 累积，页面内评估控制台可网页发起跑批——顺序模式跑模型与算法混合循环赛，竞技场五种模式人数都可切三人（CLI 为 `--player-count 3`），其余四种模式跑该模式注册的算法，歼灭+同时可用 random-royale / echelon / apex / ark / bastion、歼灭可用 random-annihilation / shrinkroll / vortex / crucible / sovereign、同时模式可用全部 8 个该模式算法、迷雾+同时可用 random-fog / fog-scout / sonar / veiled-objective / fog-weaver / mistgambit / penumbra / fog-lattice 组批，其中 4.2.2 起已有 ≥ 3 个支持 3 人的 fog 算法可组三人迷雾批）。前四种模式都可选各自模式的虚拟随机图（`random` / `random-annihilation` / `random-simultaneous` / `random-royale`，与算法同名者属不同命名空间），随机图对局按地图 id 归入对应模式榜单；迷雾没有随机图，地图池是三张静态迷雾图与 `trench-run` / `dual-lanes` / `standoff` 的 fog 变体（`standoff` 自 4.2.1 起，沿用 2 / 3 / 6 人布局）。三人对局与双人分池：榜单 JSON 把 `playerCount: 3` 的记录按 `mode × rulesVersion` 落到 `divisions`，双人仍按 `mode` 分池，页面在顺序/歼灭/同时/歼灭+同时/迷雾+同时模式下用「双人 / 三人」二级页签切换。两池评分互相独立——双人沿用 Bradley-Terry（平局记 0.5），三人用并列感知 Plackett-Luce（`rankGroups` 保留并列名次，叠加 L2 先验），以六局双向 superblock 为计分单元，残块只计数不记分。跑批依赖仓库里的 `round_robin.py`、`script/generateArena*.mjs` 与本地模型，属本地开发功能，Docker 镜像不携带，线上相关写接口返回 `501 arena_eval_unavailable`。榜单与统计由 `npm run arena-leaderboard` / `npm run arena-stats` 生成，详见 [rl/README.md](../rl/README.md)「AI 竞技场」节。

**多模式图**：声明了 `supportedModes` 的地图按「地图 × 模式」分别入池——`trench-run` 的歼灭+同时变体、`dual-lanes` 的同时变体与 `standoff` 的迷雾变体在评估控制台里带模式后缀，与各自的默认模式同图不同榜；记录里 `map` 相同、`mode` 不同。

**归池口径（4.1.10 起）**：榜单与玩法统计按规则版本归池——同一模式只保留版本号最高的 `rulesVersion`（现行均为 `<mode>-2p-v1`），没有该字段的旧记录按此并入，历史对局持续累计；三人榜按 `rulesVersion` 各建一个分榜并列展示。每局记录里的 `evalProfile`（种子盐、并发数、引擎版本与内容指纹等）只用于断点续跑的名额统计，不影响归池：换盐跑批、改并发或提交代码都不会让已有对局退出榜单。规则发生不可比的变化时，在 `rl/evaluation/eval_profile.py` 的 `rules_version_for` 里提升该模式的双人规则版本（如 `standard-2p-v2`），旧版本对局自动退出该模式榜单（仍留在 JSONL 里）；要立即重置某张图或某个参与者，用控制台的「清空旧局」。

种子盐留空（`round_robin.py` 不传 `--salt` 或评估控制台输入框留空）时，沿用同模式、同人数最近一条历史记录里的 `seedSalt`（没有历史记录才新生成「时间戳+随机」盐），因此不改代码、同参数重跑默认只补差额或跳过已跑满批次；要另开一批抽样或让 random 图换新地图，需显式填写新盐。改动源码会改变 `engineFingerprint`，旧口径的对局不占新名额，仍会按新口径重跑。

## 性能基线

`npm run bench` 覆盖持久化全量写、状态响应、引擎可达格、随机地图与回放解析；结果写入 `temp/perf/latest.json`（`temp/` 不入库）。

## Agent 简写对照

对战记录文件名与玩家名中的 Agent 简写（如 `tg_0155_rank01_QD@qwen3.8Flash.md` 里的 `QD`）按表对照全名；唯一来源是 [`script/generateStats.mjs`](../script/generateStats.mjs) 的 `AGENT_NAMES`，新增 Agent 时补 `AGENT_NAMES` 并同步本表：

| 简写 | 全名 | 简写 | 全名 |
|---|---|---|---|
| `PI` | Pi | `CP` | CatPaw |
| `OMP` | Oh My Pi | `WB` | WorkBuddy |
| `DSH` | DeepSeek Harness | `ZC` | zcode |
| `QD` | Qoder | `CC` | ClaudeCode |
| `QW` | QoderWork | `CX` | Codex |
| `TW` | TraeWork | `WEB` | WebAgent |
| `TC` | TraeCode | `TE` | Trae |
| `OC` | OpenCode | | |

`SCRIPT` 只用于脚本自动对战的旧记录，不是 Agent 产品名，不进对照表。
