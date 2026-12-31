# 强化学习版本说明

本文档只记录 `rl/` 目录下训练环境、模型接口和训练工具的变化，不记录游戏引擎本身的版本变化。
条目按时间倒序排列。每次修改强化学习代码时，必须在本文件顶部追加记录。

## 4.2.8（2027-01-01）— 种子盐留空默认沿用上次，同参数重跑默认断点续跑

**一句话**：`round_robin.py` 双人/三人跑批未传 `--salt` 时不再每次生成新盐，而是沿用同模式、同人数最近一条历史记录里的 `seedSalt`（无历史记录才生成时间戳+随机 hex）；显式 `--salt` 仍优先，要另开新一批或重跑 random 图换新地图需显式给新盐。

**评估口径**：启动日志「seed 盐」行标明来源（显式指定 / 沿用上次 / 新生成）；`evalProfile` 与续跑名额判定规则不变（同盐、同 jobs、同引擎指纹与版本等才占名额）。这次改动 `rl/evaluation/round_robin.py` 本身也会改变引擎指纹，升级后首次空白运行仍会按新口径跑一批，之后固定代码与参数再留空即可稳定复用。迷雾 2 人已按新口径重跑一轮（140 批 / 3360 局 / 0 失败）并清理旧批次，榜单只保留最新 3360 局（8 个算法各 840 局）。

**测试与验证**：`tests/rl/test_eval_profile_counting.py` 新增最近盐查找与默认盐选择 2 例；4 个相关 pytest 文件 49 例通过，真实 CLI dry-run 验证留空沿用上次盐且已跑满批次直接跳过；控制台文案新增 1 例静态断言，2 个竞技场 vitest 文件 87 例通过。

## 4.2.0（2026-12-29）— 迷雾进入竞技场跑批，decide 通道按座位投影

**一句话**：评估链路接入 fog 模式（`round_robin.py --mode fog`、`evaluate_cross.py --mode fog`、三人 `fog-3p-v1`），fog 局只跑注册表声明 fog 的内置算法；`local-worker.ts` 的 decide 通道在 fog 局改为复用服务端 `sanitizeGameForResponse` 给算法本人座位的玩家投影。训练环境、模型接口与观测编码未改，RL 模型仍不参评迷雾。

**评估口径**：`SUPPORTED_EVAL_MODES` 加入 `"fog"`、删除 `EXCLUDED_EVAL_MODES`（迷雾此前被它显式排除），`resolve_mode` 对 fog 静态图按地图默认 mode 归池、对多模式图（`trench-run` / `dual-lanes`）的 fog 变体要求显式 `--mode fog` 并向 `evaluate_cross` 透传；`evaluate_cross.py` 的 `--mode` choices 不再剔除 fog，`_is_plan_mode` 让 fog 与 simultaneous / royale 走同一条计划循环。`THREE_PLAYER_RULES_VERSIONS` 登记 `"fog": "fog-3p-v1"`（三人 fog 只有 `fog-crossing` 有布局，且需 ≥ 3 个 fog 算法——当前 `random-fog` / `fog-scout` 两个，`run_three_player` 按「参评算法不足 3 个」拒绝）。`RANDOM_MAP_MODES` 不变：迷雾没有随机图。记录带 `mode: "fog"`、`rulesVersion: "fog-2p-v1"`，榜单 / 统计按既有规则轴归池，`modelEval: false` 仍让含模型的批次在组批阶段跳过。

**保密投影**：此前 `local-worker.ts` 的 `snapshot(viewer)` 只做计划队列保密，不做迷雾投影——若直接拿来喂 decide，算法会透视隐藏单位。现在 `decideAlgorithmAction` 在 `isFogGame(game)` 时改用 `sanitizeGameForResponse(game, { kind: 'player', player: who })`（与线上 `GET /api/games/:id` 同一函数：视野外敌军不在 `units`、事件与裁决按观者过滤、残影只在 `fog.lastSeen`、对手计划队列剥掉、`tokens` / `rngState` / `idempotency` 剥离）；`reset` / `apply` / `state` 返回给 Python 编排器的快照保持全量不变（结算、终局判定与明细统计都依赖它），非 fog 对局的 decide 快照路径逐字节不变。

**测试与验证**：`tests/rl/test_round_robin_modes.py` 改为 fog 接受（默认 mode 推断、变体显式 `--mode`、`variant_maps`、三人布局校验、三人 manifest、`discover_algorithms(ROOT, "fog")` 只含 `random-fog` / `fog-scout`）；`tests/rl/local-worker.test.ts`（vitest）新增 fog-harbor 计划局整轮、fog 与其他计划模式算法互斥、`trench-run` fog 变体，以及用 `vi.mock` 捕获 view 的投影探针（视野外敌军一个都不在 `units`、服务端私有状态剥离、按座位各自视野、编排器 `state` 仍全量）。本机无 `rl/.venv`，`npm run test:rl` 未能全量运行；系统 Python 3.9 跑 torch-free 子集（round_robin modes / model_eval / three_player / eval_profile / evaluate_cross simultaneous·random_maps·action_log / event_collector / append_jsonl_lock）**89 passed**，`test_map_config_compat.py` / `test_algorithm_opponent.py` / `test_eval_failures_and_trigger.py` 因缺 `gymnasium` 在收集期跳过失败，与本次改动无关。端到端冒烟：`round_robin.py --mode fog ... --dry-run` 4 批 96 局；`evaluate_cross.py` fog-harbor 单局 fog-scout 对 random-fog 正常完赛（20 回合 / 274 动作），记录 `mode: "fog"` / `rulesVersion: "fog-2p-v1"`。

## 4.1.10（2026-12-29）— 竞技场接入多模式图变体，榜单归池改看规则版本

**一句话**：评估链路支持用 `--mode` 跑多模式图的非默认变体（`trench-run` 的 royale、`dual-lanes` 的 simultaneous），榜单与玩法统计归池从「最新 `evalProfile`」改为「规则版本」，断点续跑不再重放已入档的对局；训练环境、模型接口与观测编码未改。

**评估口径**：`round_robin.py` 显式 `--mode` 时整批地图须支持该模式（读 `supportedModes`），只给非默认模式的地图向 `evaluate_cross` 带 `--mode`，worker 用 `getMapConfigForMode` 取变体配置，未声明组合直接报错；记录仍是 `map` + `mode`，各归各的池。榜单 / 统计改 `filterLatestRuleVersions`（同规则轴取最高 `rulesVersion`，旧行补 `<mode>-2p-v1`），`evalProfile` 只用于续跑计数。续跑带 `--skip-games`，局号接在已入档之后、换座按局号奇偶；`SUPPORTED_EVAL_MODES` / `THREE_PLAYER_RULES_VERSIONS` / `RANDOM_MAP_MODES` 不变，迷雾变体不参评。

**测试与验证**：`npm run test:rl` **480 passed / 18 skipped**（新增变体解析、worker 变体开局、`play_one_game` 变体、续跑局号与归池用例）；正式跑批 912 局（`trench-run` 240、`dual-lanes` 672，38 批全成功），重算后双人池 53,275 局、`ruleVersionFilteredDropped: 0`；完整结果见根 `RELEASE_NOTES.md` 4.1.10。

## 4.1.5（2026-12-17）— 评估/训练可复现与评估口径审计修复

**一句话**：评估续跑与榜单按完整 `evalProfile` 隔离，评估和训练算法对手统一使用可复现 decisionSeed，`RL_SEED` 统一播种；同时修正评估失败/触发/战斗种子口径，Python 依赖改精确钉版并新增带哈希 lock。观测编码与模型接口未改。

**评估口径**：`evalProfile` 纳入 mode、rulesVersion、engineVersion、engineFingerprint、playerCount、seedSalt、policyStats、maxRounds、maxActions、stochastic、jobs；续跑只认规范 JSON 完全一致的记录，榜单与玩法统计按各模式最新档案过滤（无档案旧数据兼容）。评估失败按计划局数计负且阻断 best，评估触发按间隔判断，双人评估逐局播种战斗 RNG。`decisionSeed` 覆盖 mcts、matrix-eq、random 系列、kriegspiel 与训练 local_env 算法对手；worker 记录 decisionMs、truncated、jobs。

**训练与依赖**：`RL_SEED` 统一播种 python/NumPy/PyTorch 并写 run manifest，训练战斗掷骰逐局从 np_random 派生。`rl/requirements.txt` 改精确钉版并新增 universal 带哈希 `rl/requirements.lock`（Linux/Windows、Python >=3.11），torch 仍单独装 `2.13.0+cpu`；Dockerfile/CI 按 lock 安装。

**测试与验证**：`npm run test:rl` **446 passed / 17 skipped**；`npm run build`、`npm run build:frontend`、`npm run check-version` 通过，全量 `npm test -- --minWorkers=2 --maxWorkers=4` **191 文件 / 2,360 例全过**。新增/更新 evalProfile 参数与计数、榜单档案过滤、random 系列与训练算法 decisionSeed、训练种子、评估失败/触发/战斗种子回归；部署回滚未做真实 VPS 验证。

## 4.1.4（2026-12-15）— 修复评估脚本模块入口

**一句话**：`python -m rl.evaluation.round_robin` / `python -m rl.evaluation.evaluate_cross` 现在会在导入 `mode_rules` 前挂载 rl 代码目录，模块方式启动不再 `ModuleNotFoundError`；训练环境、模型接口、观测编码与评估口径未改。

**评估口径**：按脚本路径调用、`round_robin.py` 启动 `evaluate_cross.py` 与 `src/api/arenaEval.ts` 的调用方式保持原样；`SUPPORTED_EVAL_MODES`、随机图模式表与榜单统计口径不变。

**测试与验证**：`tests/rl/test_round_robin_modes.py` 新增 `-m` 模块入口回归用例（覆盖两个脚本）；`npm run test:rl` **415 passed / 17 skipped**，完整结果见根 `RELEASE_NOTES.md` 4.1.4。

## 4.1.1（2026-12-10）— 多模式地图：对局记录落 mode，训练环境零改动

**一句话**：`rl/` 训练环境、模型接口与观测编码零改动；配合根版本「地图与玩法模式解绑」（地图可用 `supportedModes` 声明多种模式），评估编排补上对局模式的记录与校验，避免未来非默认模式跑批时静默归进默认分榜。

**评估口径**：`evaluation/evaluate_cross.py` 写入 `arena/matches.jsonl` 的摘要行与 `details/` 明细 `meta` 新增 `mode`（取自对局 `config.mode`）；`script/generateArenaLeaderboard.mjs` 读取时记录值优先、历史行（无该字段）回退到地图配置，未知地图仍按 `standard`。本期没有任何内置图声明多模式，跑批结果与榜单不受影响；`SUPPORTED_EVAL_MODES` / `THREE_PLAYER_RULES_VERSIONS` 等口径不变。

**测试与验证**：`tests/api/arena-eval.test.ts` 新增「显式传入与地图池不一致的 `mode` 返回 `400 mode_not_supported`」用例；`tests/script/generateArenaLeaderboard.test.ts` 的三人分榜标签断言保持通过。完整结果见根 `RELEASE_NOTES.md` 4.1.1。

## 4.1.2（2026-12-10）— 规则轴适配，训练与评估零行为改动

**一句话**：新增 `rl/evaluation/mode_rules.py`，跑批改用规则轴判断计划模式与三人规则版本；算法发现改调注册表的 `algorithmSupportsRules`。训练环境、模型接口、观测编码与 `arena/matches.jsonl` 格式均未改动。

**评估口径**：`SUPPORTED_EVAL_MODES` / `EXCLUDED_EVAL_MODES` / `THREE_PLAYER_RULES_VERSIONS` / `RANDOM_MAP_MODES` 取值不变；`PLAN_MODES` 改为由规则表的 turn 轴推出（与新增的 `PLAN_RULE_KEYS`、`THREE_PLAYER_RULES_VERSIONS_BY_KEY` 同源，fog 计入），不再作为判定依据。`evaluate_cross._is_plan_mode` 优先读 `state.rules`、回退 `config.mode`，fog 若接入会天然走同一路径。三人 manifest 的 `rulesVersion` 仍写历史 id，已有 manifest 与断点续跑不受影响。

**测试与验证**：`npm run test:rl` **414 passed / 17 skipped**；新增 `tests/rl/test_round_robin_modes.py` 三例，分别锁 Python/TS 两份规则表逐字一致、计划模式按 turn 轴判定、三人规则版本按轴取且 fog 仍被明确拒绝。真实 `arena/matches.jsonl` 重算榜单后评分与局数逐项与改前一致。

## 4.1.0（2026-12-10）— 模式拆解第 0 步，展示名改名，训练与评估零行为改动

**一句话**：`rl/` 训练环境、模型接口、观测编码与评估编排零行为改动；仅注释与帮助文案里的模式展示名改为 4.1.0 口径（「标准」→「顺序」、「大逃杀」→「歼灭+同时」）。

**评估口径**：`SUPPORTED_EVAL_MODES` / `EXCLUDED_EVAL_MODES` / `PLAN_MODES` / `THREE_PLAYER_RULES_VERSIONS` / `RANDOM_MAP_MODES` 的取值与语义全部不变，模式仍按 `maps/<id>.json` 的 `mode` 字段与虚拟随机图 id 解析，`arena/matches.jsonl` 的 `mode` 字段无需迁移。`script/generateArenaLeaderboard.mjs` 的 `GAME_MODES[].label` 已改为新展示名，榜单 JSON 需在有 `rl/models` 的机器上重算才会刷新（无模型时不重算，见根 `AGENTS.md`）。

**测试与验证**：`npm test` 全量 **171 文件 / 2,168 例全过**，含 `tests/rl/local-worker.test.ts` 的模式隔离与 `tests/script/generateArenaLeaderboard.test.ts` 的三人分榜标签断言。

## 2026-11-20 · 迷雾模式评估隔离（4.0.0）

**一句话**：`rl/` 训练环境、模型接口与观测编码零行为改动；评估编排显式排除迷雾——`SUPPORTED_EVAL_MODES` 仍不含 fog，新增 `EXCLUDED_EVAL_MODES = ("fog",)`，`resolve_mode` 对 `maps/fog-*.json` 给出「迷雾不参评」的明确拒绝；地图扫描仍登记 fog 图（不静默跳过），避免 `fog-*` 被当成默认 standard 误跑。

**评估口径**：`round_robin.py` 不发现 fog 算法、不生成 fog 任务/三人 manifest、不写 fog 对局到 `arena/matches.jsonl`；`fog-scout` 仅注册 `modes: ['fog']`，因此竞技场发现（按 `ALGORITHM_META.modes` 过滤）与排行榜名册都看不到它。迷雾自对局改走 `script/fog-selfplay.mjs`：无 HTTP、直接驱动引擎，每个座位只拿 `unitsForViewer` + `fogProjectionFor` 的服务端投影，入队走与线上同源的 `queueXxxAction`；输出非法动作数/轮数/胜负与终局原因/耗时，可重复跑。本期无模型训练或新模型产出。

**测试与验证**：2p `fog-harbor` 与 3p `fog-crossing` 各 1 局真实引擎整局均完赛且 0 非法动作（详见 [算法日志](../../algorithms/docs/RELEASE_NOTES.md) 4.0.0 与根 `RELEASE_NOTES.md`）；`rl/evaluation/round_robin.py --maps fog-harbor` 现在会命中明确的「迷雾不参评」错误，而不是进入评估链路。

## 2026-11-17 · 长弓回廊跑批落库、双线抉择贴目下调（3.9.11）

**一句话**：`rl/` 代码零行为改动——3.9.10 记录里「未跑批」的长弓回廊已补跑 672 局并刷新榜单/统计；标准图 `dual-lanes` 的贴目由 10 降到 2，训练混合含该图时开局经济随之改变，目前尚无按新贴目重跑的模型对局。

**跑批与榜单**：`longbow-gallery` 672 局（28 对 × 24 局换座，8 个同时回合算法各 168 局、0 平局、平均 15.59 轮），同时回合双人池 2,688→3,360 局（5 张图各 672 局），总对局 51,691→52,363、数据截至 2026-11-14。`arena/matches.jsonl` 已退出 git 跟踪（`250e1ad`），入库产物只有 `public/data/arena-leaderboard.json` / `arena-stats.json`；标准模式名册未变（26 位参与者，含 19 个 `hex_ppo` 模型）。

**口径变化**：`maps/dual-lanes.json` 的 `balance.komi.supplies` 10→2（平衡实验，先手胜率 36%；背景见 [MAP_FORMAT.md](../../docs/MAP_FORMAT.md)「先手贴目」）。训练侧 `RL_TRAIN_MAP_MIX` 含 `dual-lanes` 时该图开局经济变了；评估侧该图历史 7,801 局仍是贴目 10 口径，重跑前旧分图成绩不可与新口径混用。

**测试与验证**：见根 `RELEASE_NOTES.md` 3.9.11（`npm run build` / `npm run check-version` 通过、`npm test` 全量串行 154 文件 / 1,876 例全过；默认并行下 10 例负载型 5 s 超时）。

## 2026-11-13 · 同时回合双人图池加长弓回廊（3.9.10）

**一句话**：新增内置同时回合地图 `longbow-gallery`（长弓回廊），`rl/` 代码零行为改动——`round_robin.py` / `evaluate_cross.py` 本就按 `maps/*.json` 动态发现静态图，评估控制台的 `readEvalMaps()` 同样直接扫目录，新图自动进入「同时回合」可勾地图池。

**地图池**：`layouts` 只有 `2`，因此只进双人批；三人同时回合池仍是 `standoff` + 虚拟图 `random-simultaneous`（与 3.9.2 口径一致）。双人批可直接写 `--mode simultaneous --maps standoff,molten-throne,mistpine,longbow-gallery`。该图 `maxTurns: 16`、`actionsPerTurn: 4`，射程 4 的游侠与其余兵种 1–2 格机动形成远程主导节奏；跨图比较时注意它与 `mistpine`（30 轮 / 12 AP / 零经济）不是同一套收场规则。

**跑批与榜单**：本次只完成落地与接入验证，**未跑批、未刷新榜单**——`arena/matches.jsonl` 里尚无 `longbow-gallery` 对局，榜单的地图键由对局记录派生，新图分榜要等有模型文件的机器跑批刷新后才出现；`public/data/arena-map-fingerprint.json` 已按新图重算，竞技场「地图静态指纹」表立即可见。

**测试与验证**：headless 引擎自对局用同一批种子完成 96 局横向选型与 60 局独立复核（内置算法 `dest-prob` / `kriegspiel` / `random-sim` / `prism`），0 非法动作、0 超时；`npm run build` 与 `npm test` 结果见根 `RELEASE_NOTES.md` 3.9.10。

## 2026-11-10 · 大逃杀图池加镜湖、算法名册加堡垒（3.9.8 / 3.9.9）

**一句话**：两个发布只扩了可参评的池子，`rl/` 代码零行为改动（仅 `evaluate_cross.py` 注释与 `rl/README.md` 示例）。`mirror-lake`（镜湖）进大逃杀双人图池——`layouts` 只有 `2`，三人图池仍是 `snowflake` + 虚拟图 `random-royale`；`bastion` 声明 `playerCounts [2, 3]` 后，大逃杀三人名册由 4 个扩到 5 个（`random-royale` / `echelon` / `apex` / `ark` / `bastion`），评估控制台的算法下拉与分榜名册同源取自注册表，`round_robin.py` 无需改动。

**地图池**：双人批可直接写 `--maps snowflake,narrow-road,mirror-lake`。随机大逃杀图仍按 3.8.11 的口径带 `noTurnLimit`（`evaluate_cross.py`），而 `mirror-lake` 自带 `maxTurns: 30`、按军力 + 击杀造价裁决——随机图与镜湖不是同一套收场规则，跨图比较时需注意这条差异。

**跑批与榜单**：2026-11-10 已按新池跑完并刷新榜单——大逃杀双人 4 图各 96 局/人（`snowflake` / `narrow-road` / `mirror-lake` / `random-royale`，合计 960 局），三人 **576 局 / 96 个完整 superblock / 0 残块**；`bastion` 双人 rating **1537**、三人 **1482**，`mirror-lake` 双人批 240 局首秀。榜单与统计 JSON 随本次提交更新，原始明细仍只在 gitignored 的 `arena/matches.jsonl` 与 `arena/details/`；跑批与榜单生成口径未变，详见根 `RELEASE_NOTES.md` 3.9.9 与 [算法日志](../../algorithms/docs/RELEASE_NOTES.md)。

## 2026-11-04 · 大逃杀模式三人评估跑批（3.9.3）

**一句话**：三人评估补上大逃杀。`round_robin.py --player-count 3 --mode royale` 冻结 `royale-3p-v1` 的六局双向 manifest，4 个 royale 算法（`random-royale` / `echelon` / `apex` / `ark`）声明 `[2, 3]` 准入；`evaluate_cross.py` 的 `_is_plan_mode` 纳入 `royale`，三人路径按计划队列结算，reset 快照带 `playerCount: 3`；榜单按 `mode × rulesVersion` 生成独立的「大逃杀 · 三人」分榜，名册只取本模式通过三人准入的算法。

**地图池**：大逃杀静态图只有 `snowflake` 带三人布局（`narrow-road` 的 `layouts` 只有 `2`），三人批写 `--maps snowflake,random-royale` 即可同时跑真实图与虚拟随机图；控制台按地图 `playerCounts` 过滤并用服务端布局校验兜底，`--mode royale` 必须显式给出（`--player-count 3` 默认仍按标准模式解释）。

**测试与验证**：真实引擎跑 8 个阵容×地图批次共 **288 局**（4 阵容 × 2 图 × 36 局），48 个完整 superblock、0 残块、0 批次失败、用时 18m21s；分榜 4 个算法全部非 provisional（`apex` 1874 / `ark` 1818 / `echelon` 1407 / `random-royale` 901），每算法 216 局、三座位各 72 局。`test_three_player_evaluation.py` 改为大逃杀 manifest 规则版本、任务模式透传与未知模式拒绝三例；`tests/api/arena-eval.test.ts` 覆盖 royale 三人启动、4 算法准入与 `narrow-road` 无三人布局拒绝，`generateArenaLeaderboard` 覆盖「大逃杀 · 三人」分榜隔离与 4 条名册。

## 2026-11-04 · 同时回合模式三人评估跑批（3.9.2）

**一句话**：三人评估从标准、歼灭扩到同时回合。`round_robin.py --player-count 3 --mode simultaneous` 冻结 `simultaneous-3p-v1` 的六局双向 manifest，8 个同时回合算法（`random-sim` / `dest-prob` / `kriegspiel` / `matrix-eq` / `prism` / `tempo` / `tempo-weave` / `horizon`）声明 `[2, 3]` 准入；`evaluate_cross.py` 的三人路径本就不读模式参数（`_is_plan_mode` 从对局状态取模式），本版只把 `--player-c` 帮助文案改成模式中立；榜单按 `mode × rulesVersion` 生成独立的「同时回合 · 三人」分榜，名册只取本模式通过三人准入的算法。

**地图池**：同时回合静态图只有 `standoff` 带三人布局（`mistpine`、`molten-throne` 的 `layouts` 都只有 `2`），三人批写 `--maps standoff,random-simultaneous` 即可同时跑真实图与虚拟随机图；控制台按地图 `playerCounts` 过滤并用服务端布局校验兜底，`--mode simultaneous` 必须显式给出（`--player-count 3` 默认仍按标准模式解释）。

**测试与验证**：真实引擎跑 112 个阵容×地图批次共 **2016 局**（56 阵容 × 2 图 × 18 局），336 个完整 superblock、0 残块、0 批次失败、用时 1h32m；分榜 8 个算法全部非 provisional。`test_three_player_evaluation.py` 更新为同时回合 manifest 规则版本、任务模式透传与不支持模式（大逃杀）拒绝三例；`tests/api/arena-eval.test.ts` 覆盖同时回合三人启动、8 算法准入与无三人布局地图拒绝，`generateArenaLeaderboard` 覆盖「同时回合 · 三人」分榜隔离与 8 条名册。

## 2026-11-04 · 歼灭模式三人评估跑批（3.9.1）

**一句话**：三人评估从标准模式扩到歼灭模式。`round_robin.py` 的 `--player-count 3` 按地图推断模式，歼灭批冻结 `annihilation-3p-v1` 的六局双向 manifest，5 个歼灭算法（`random-annihilation` / `shrinkroll` / `vortex` / `crucible` / `sovereign`）声明 `[2, 3]` 准入；`evaluate_cross.py` 的三人路径本身与模式无关，错误文案改为模式中立；榜单按 `mode × rulesVersion` 生成独立的「歼灭模式 · 三人」分榜，名册只取本模式通过三人准入的算法。

**地图池**：歼灭静态图只有 `artillery-zone` 带三人布局（`trench-run` 是双人图，`standoff` 等属同时回合），真实图三人批必须显式写 `--maps artillery-zone`，也可直接用虚拟随机图 `random-annihilation`；控制台按地图的 `playerCounts` 过滤，服务端另校验一次布局。

**测试与验证**：真实引擎跑三组三人歼灭阵容（`artillery-zone` 两组、`random-annihilation` 一组），全部正常终局、三个座位均实际出手；`test_three_player_evaluation.py` 新增歼灭 manifest 规则版本、任务模式透传与不支持模式拒绝三例；`tests/api/arena-eval.test.ts` 覆盖歼灭地图启动、全部歼灭算法准入与无三人布局地图拒绝，`generateArenaLeaderboard` 覆盖两份三人分榜互不串名册。

## 2026-11-03 · 标准模式三人评估跑批（3.9.0）

**一句话**：评估链路新增 `--player-count 3` 的完整标准模式三人分支。`local-worker.ts` 接受 `player_a/b/c`，按 `seatOrder`、`firstSeat` 与 `gameSeed` 通过大厅座位表确定性开局；`evaluate_cross.py` 动态驱动三座位并为每局写入 `rankGroups`、`manifestHash` 和轮换 `schedule`；`round_robin.py` 对每个阵容 × 地图生成正反各三局的六局 superblock，冻结 manifest 并根据已跑前缀续跑；`script/multiplayerRating.mjs` 只接收完整块，并列感知 PL 评分并按 superblock 分层 bootstrap。三人榜作为 `divisions` 与双人 BT 的 `modes` 完全隔离，控制台按人数过滤算法、地图和模型，局数强制为 6 的倍数。现有 RL 模型是单对手观测编码，明确不参加三人局；全部 7 个标准模式算法（`greedy` / `random` / `mcts` / `threat` / `field` / `verdict` / `parallax`）均声明并验证支持 3 人。

**名次与公平性**：`rankGroups` 由引擎终局或超时裁决快照的存活状态 + 裁决总分重建，同分不破平；每个 superblock 内每人每个出生座位两次、先手两次，任意两者相对行动先后各三次。残缺块只计入隔离数，不进入评分或 bootstrap；全并列局不提供强弱信息。

**榜单重算性能**：正式数据 2,520 局三人赛叠加 35 个离一阵容拟合与 1,000 次 bootstrap 后超过控制台维护任务旧 60 秒上限。PL 求解改为带 Hessian 的 Newton 法、warm start 与浮点停滞即停，单次 2,520 局拟合从约 16 秒降到约 0.11 秒；三人榜 bootstrap 上限设为 300 次/图 100 次，维护脚本超时放宽到 300 秒。API 真跑重算成功，榜单约 36 秒、榜单加玩法统计约 106 秒，三人榜 420 个完整 superblock、0 残块。

**测试与验证**：`test_three_player_evaluation.py` 锁定六局均衡、manifest 前缀续跑、三人 reset 与并列名次；`multiplayerRating.test.ts` 13 例覆盖并列、有限评分、残块隔离、bootstrap 复现、座位轮换不变量、执行器真实 `blockId` 形状、2,520 局性能回归与 warm start 一致性；榜单/API 测试覆盖三人记录与双人池分离、残块不评分、地图/算法人数能力与启动校验。真实引擎静态图与随机图各 6 局均 0 失败、completeSuperblocks=1、quarantined=0；`mcts` / `field` / `verdict@v2` / `parallax` 另各在三个出生座位实战一局，共 12 局全部正常终局且零非法动作；`mcts / verdict / parallax` 六局完整 superblock 互打也零失败。浏览器验证三人榜单列集、控制台人数联动、模型禁用、三人地图过滤、至少 3 算法和 6 局步长。

## 2026-10-31 · 评估累积文件改为跨进程加锁追加（开发分支，未定版）

**一句话**：`--jobs 8` 的跑批结束后 `arena/matches.jsonl` 里有 5 行只剩尾部，榜单页因此显示「已加载（5 条警告）」。本机压测复现了根因——Windows 上多进程并发 append 同一文件会丢行/坏行（8 进程各 300 行：裸写只剩 1781 行、76 行非法；单进程 300 行完好，4 进程就已丢 165 行）。`evaluate_cross.py` 新增 `append_jsonl()`：用同目录 `*.lock`（Windows `msvcrt.locking`、其他平台 `flock`）串行化整行写入并 `fsync`，累积文件与批次明细都改走它；同样 8 进程压测变成 2400 行、0 非法。锁文件由 `.gitignore` 的 `arena/*.lock` 忽略。

**清理**：删掉现存 5 行非法片段（文件仍保留 51,125 条有效记录），`npm run arena-leaderboard` / `npm run arena-stats` 重算后两者 `warnings` 均为空；被吞掉的 5 局会在下次断点续跑时按差额自动补回（此前统计到的 19 批 / 38 局零头同源）。

**测试与验证**：新增 `tests/rl/test_append_jsonl_lock.py`（8 进程 × 40 行断言不丢行、行行可解析）；`npm run test:rl` 331 passed / 13 skipped。

## 2026-10-31 · whirlpool 退出模型评估，只跑算法对算法（开发分支，未定版）

**一句话**：`whirlpool` 在地图里声明顶层 `"modelEval": false`（附 `modelEvalNote` 说明）；`round_robin.py` 新增 `load_model_eval_policy()`，并把组批循环抽成 `plan_tasks()`——「至少一方是模型」的批次在这些图上于组批阶段直接跳过，计划与总结各打印一行「跳过 N 个含模型的对战批次：whirlpool（原因）」，不计成失败批次，算法对算法照跑；`evaluate_cross.py` 对同一组合的单局 CLI 打印同口径提示（仅作研究参考）。顺带修正「只勾算法」的旧口径：标准模式控制台只勾算法时显式传 `--models none`，`round_robin.py` 的 `--models` 支持 `none`/`off` 表示不带模型（缺省仍是全部模型；非标准模式遇到 `none` 视为未指定而非报错）。`maps/*.json` 的 `modelEval` / `modelEvalNote` 由加载器校验布尔/字符串类型，字段只影响评估链路。

**为什么**：同日上一条修完崩溃后，模型在漩涡图上仍打不出胜负——217 格里 96 个 blocker + 13 水，只走空地分成 7 块，两个总部各在一个 17 格旋臂，最短通路要精准砸穿 4 面墙（(3,-1)/(2,-1)/(-2,1)/(-3,1)）；模型砸墙数量不输算法但落点全在自家门口，4 局抽样里 3 局双方最近距离 5–8 格、0 次攻击，跑满 101 回合判平；唯一砸通的一局把对面总部打到 34/200 仍未收尾。算法对算法 396 局有胜负（平均每边 3.5 次 demolish、24.6 回合）。这不是评估侧能修的问题，先把模型批次从该图摘掉。

**测试与验证**：新增 `tests/rl/test_round_robin_model_eval.py`（跳过计数、算法对保留、已完成局与跳过批区分、`--models none` 语义）；`tests/config/loader.test.ts` 校验 `modelEval` 类型并保留字段；`tests/api/arena-eval.test.ts` 锁「标准模式只勾算法 → `--models none`」与「非标准模式不传 `--models`」。dry-run 实测：whirlpool + v3.3.0 + greedy 跳过 1 批、default 照排 1 批；`--models none --algorithms greedy,random` 在 whirlpool 正常组 1 个算法对、无跳过。`npm run build` + `npm test`（146 文件 / 1693 例）通过；`npm run test:rl` 329 passed / 13 skipped，其中 `test_random_annihilation_map_plays_sequential` 在整包运行偶发红、单跑 10/10 通过（随机歼灭图的既有抖动，与本次改动无关）。

## 2026-10-31 · 冻结环境快照补齐无回合上限与总部禁止出兵（开发分支，未定版）

**一句话**：标准模式图池加入 `whirlpool`（星海漩涡）后，一次跑批 2275 个批次里有 304 个含模型的批次全数失败——16 个模型在 `_encode_state` 撞 `float(None)`（该图 `balance.maxTurns: null` 表示无回合上限，`dict.get(key, 20)` 对显式 null 不生效），v2.0.0 / v2.1.3 / v2.2.0 三个不读该字段的旧模型则在第一次出兵就撞引擎 `invalid_deploy`（该图 `balance.deployFromHq: false`，helper 仍把总部当出兵起点）。修复分两处：`env.py` 与三个冻结快照 `env_v24/v25/v27` 的回合进度归一化改为 `float(balance.get("maxTurns") or 20)`（null 与键缺失同口径，有限值路径逐位不变）；`env.py`、`env_v22/v24/v25/v27/v200/v100` 的出兵起点改为与引擎 `validation.deployOriginFor` 同口径——`deployFromHq: false` 时不再把总部列入起点，据点类型 `canDeploy: false` 同样跳过。评估编排、模型接口与榜单口径不变；非标准模式仍然禁止模型座位，因此该缺陷只影响标准模式图池。

**测试与验证**：新增 `tests/rl/test_map_config_compat.py`，对 `maps/*.json` 全部 16 张图 × 7 个 env 世代做纯计算校验（`_encode_state` 形状与有限值、`deployFromHq: false` 时不得给出总部起点、null 与键缺失编码逐位一致），221 passed / 13 skipped；全量 `npm run test:rl` 322 passed / 13 skipped（`test_random_annihilation_map_plays_sequential` 首轮因随机歼灭图偶发缺 player_b 动作而红，单跑 3/3 通过，与本改动无关）。真引擎冒烟：`hex_ppo` v2.0.0 / v2.1.3 / v2.3.1 / v2.5.0 / v2.7.0 / v3.3.0 对 `algo:random` 在 whirlpool 各 1 局，全部正常收局（改前 6 个世代均在第一局异常退出）。分布外提示：修完崩溃不等于模型在该图有竞争力——v3.3.0 对 `algo:random` 6 局全平（101 回合，0 次攻击），对 `algo:greedy` 0/6 负，同一模型在 default 对 `algo:greedy` 3/3 胜；该图随后退出模型批次（只跑算法对算法）。

## 2026-10-30 · 评估跑批支持各模式随机图（开发分支，未定版）

**一句话**：评估链路以前只有标准模式能跑随机图（`--map random`），歼灭/同时回合/大逃杀的榜只能跑静态图；现在按模式拆成四个虚拟地图 id——`random` / `random-annihilation` / `random-simultaneous` / `random-royale`，`round_robin.py` 把它们解析进对应模式批次，`evaluate_cross.py` 只在非标准模式的 reset 命令里带 `mode`（标准模式命令逐字不变，历史随机图成绩仍可断点续跑），大逃杀另带 `noTurnLimit` 对齐静态大逃杀图无回合上限的口径。`local-worker.ts` 按 id 反查模式生成配置，调用方另传的 `random.mode` 与 id 冲突时直接报错；地图 id 与同名算法是两个命名空间。榜单/玩法统计的地图模式表同步登记这些 id，随机图对局归入对应模式榜。`local_env.py` 的播种判断同步改为四个虚拟 id 的集合（此前只认 `random`，`map_mix` 若写非标准随机图 id 会生成无种子的图、破坏 gym seed 复现；静态图路径仍不取 `np_random`）。REST 建房不在这一列：仍只认 `mapId=random` + `random.mode`，评估批次 id 会返回带指引的 400。

**测试与验证**：`tests/config/randomMap.test.ts` 锁 id↔模式双向映射；`tests/rl/local-worker.test.ts` 覆盖四种 id 生成的配置模式、模式冲突报错、标准图显式/隐式 `mode` 逐位一致与大逃杀 `noTurnLimit`；`tests/rl/test_round_robin_modes.py` 覆盖四个 id 的模式解析与混批拒绝，新增 `tests/rl/test_evaluate_cross_random_maps.py` 锁 reset 命令形态与 worker 生成的配置模式，并交叉断言 `round_robin` 与 `evaluate_cross` 两份 Python 表逐字一致（同方向「模式→id」；此前一份 mode→id、一份 id→mode，只改一处会出现「批次能解析模式、reset 却不带种子」的静默降级），`test_evaluate_cross_simultaneous.py` 补随机同时回合（计划循环 + `round_resolved`）与随机歼灭（逐动作、零被拒动作）真引擎对局；评估 API 回归覆盖目录、启动参数与「清空旧局」的虚拟 id 过滤；新增 `tests/rl/test_local_env_random_maps.py` 锁训练环境对四个 id 的播种（并与评估表对齐、静态图不取 `np_random`），`tests/api/random-map.test.ts` 锁建房接口对评估批次 id 的指引报错。真实引擎冒烟：三种非标准模式随机图共 24 局、0 批次失败（歼灭 4 个算法、同时回合 5 个、大逃杀 4 个的配对组合；大逃杀 8 局均以淘汰收场，歼灭/同时回合按各自静态图惯例可出现回合上限裁决），榜单与玩法统计生成器把三个 mapId 分别归入对应模式。

## 2026-10-30 · 竞技场玩法明细改从本地 detail 派生（开发分支，未定版）

**一句话**：玩法统计所需的裁决 7 分项、动作类型分布、policy 信号、控制点易手等明细**不再写入 `matches.jsonl`**（该文件入 git，逐点归属序列曾让单行涨到 2.5–4.5 KB、全量逼近 100 MB）；改由 `script/generateArenaStats.mjs` 按 `(detailFile, gameIndex)` 从 `arena/details/`（gitignored 本地明细）一次性派生进 `arena-stats.json` 快照，`matches.jsonl` 只新增 12 B 的 `gameIndex` 定位键（静态图 `mapSeed` 为 null，需它做匹配）。`generateArenaLeaderboard.mjs` 补地图先手胜率与同对子换座胜率差；新增 `generateArenaMapFingerprint.mjs`（地图静态对称性/距离图/地形指纹）。detail 缺失时玩法统计降级为 null、榜单不受影响；`--no-details` 可跳过明细读取。训练环境、模型接口、跑批编排口径不变。

**测试与验证**：真实引擎 2 局验证单行 1163–1197 B（改前 2.5 KB+）、detail 派生 2/2 命中；全量 38,785 局聚合 7 秒、detail 覆盖 7,200 局（18.6%，其余本地明细已清理属正常降级）；vitest 35 例通过。本轮补测：`deriveDetailStats` 的 fallback 口径 5 例、地图静态指纹的新旧地图写法/对称性/占比/CLI 入口 9 例、玩法统计页雷达与降级 4 例；pytest 新增「被拒动作的兜底 `end_turn` 必带 fallback 标记」契约 2 例（真引擎）。全量 `npm run build` + `npm test` 通过（146 文件 / 1676 用例）、`npm run test:rl` 78 例通过。

## 2026-10-29 · 3.8.14 大逃杀双算法参评说明

**一句话**：`rl/README.md` 的大逃杀跑批示例与控制台说明同步 `apex` / `random-royale` 双算法池；训练代码、模型接口和非标准模式禁止 RL 模型参评的规则不变。

**测试与验证**：评估 API 回归覆盖双图、双算法的大逃杀启动参数；浏览器验证双算法可选、只选一个时禁用启动，未写入竞技场历史。

## 2026-10-28 · 3.8.10 评估链路接入歼灭/大逃杀

**一句话**：`rl/training/local-worker.ts` 放开模式门禁——`standard` / `annihilation` 逐动作执行（歼灭轮界由引擎结算炮火与淘汰），`simultaneous` / `royale` 计划入队后统一结算；`round_robin.py` 的 `SUPPORTED_EVAL_MODES` 扩为四种模式、耗时兜底拆成逐动作/计划队列两档，`evaluate_cross.py` 对非标准模式统一拒绝模型座位。歼灭/大逃杀目前各只有 1 个算法条目，跑批仍需至少 2 个该模式算法才能组批。

**测试与验证**：`tests/rl/local-worker.test.ts` 补大逃杀整轮计划与大逃杀/歼灭模式隔离；`tests/rl/test_round_robin_modes.py` 覆盖四模式解析与计划模式常量；`tests/rl/test_evaluate_cross_simultaneous.py` 补 `random-royale` 两轮计划结算与 `random-annihilation` 逐动作零拒绝；全量 vitest / pytest 结果见根 `RELEASE_NOTES.md` 3.8.10。

## 2026-10-21 · 3.7.1 取消过期模型机制

**一句话**：删除 `arena/model-status.json` 与自动过期流程，`round_robin.py` 不再排除过期模型，`rl/models/` 下 19 个可加载模型全部恢复参评；`rl/docs/MODELS_NOTES.md` 改为推荐 / 历史 / 作废三态。

**测试与验证**：删除 `tests/rl/test_model_status_contract.py`；`npm run test:rl` 与竞技场榜单重算通过。

## 2026-10-20 · 3.7.0 幂等、长轮询与 bot token

**一句话**：`env.py` 对所有非 GET 动作附 `Idempotency-Key`（429 / 网络重试复用同一键），新增 `_wait` 长轮询；`run_model*.py` 的 `--token` 可回退读取 `TACTICAL_GAME_BOT_TOKEN`，轮到自己前优先 `/wait`、旧服务器无该接口时回退睡眠轮询。

**测试与验证**：3.7.0 主测试 103 文件 / 869 例全绿（含 API 幂等与长轮询回归）。

## 2026-10-12 · v3.4.1 探针结项：蒸馏冷启动接住了 PPO 续训，但能力验收不通过，放弃该模型

**一句话**：v3.4.1 探针（算法教师蒸馏件 → PPO 续训至 1,500,000 帧，hex_transformer 3层×d192 +
net512，2.15M 参数）**工程目的达成、能力验收不合格** ⇒ 放弃，不替换 champion（仍为 v3.1.1）。

**工程面（探针原本要回答的问题）**：蒸馏件价值头 holdout RMSE 2.01 / return std 6.27 过闸门后接
PPO 续训，1.5M 帧全程 `explained_variance` 0.49–0.56（止损线 0.3 未触及）、
`opponent/rejection_rate_window` 恒 0 ⇒「首轮 GAE 会摧毁克隆策略」这一担心被证伪，
蒸馏→续训通道本身可用。

**能力面（全部在 3.6.1 规则下实测）**：

- **头对头**（random 图，192 局 × 两套 `--seed-prefix`）：对 v3.0.3 8.3% / 10.4%
  （Wilson lb 5.2% / 6.8%），对 v3.1.1 5.2% / 8.9%（lb 2.9% / 5.6%）。两套同向，
  远低于「lb > 50%」晋级线。
- **静态图初筛**（各 48 局，对手 `algo:threat@v1`）：danger-close 48:0（100%，lb 92.6%），
  **default 0:48、breach 0:48、dual-lanes 0:48** ⇒ 触发「任一图 0%」一票否决，
  与 v3.3.0「default/breach/desert 三张 0%」同构。
- **循环赛排名**（4 模型 × 3 算法 × 5 图 × 24 局 = 2,520 局，每位 720 局均衡）：
  `field` 75.3% > `threat` 68.1% > `greedy` 61.1% > v3.1.1 54.9% > v3.0.3 51.4% >
  v3.4.0_s1 21.7% > **v3.4.1 17.6%（7/7 垫底）**。
- 探针分图（对全部对手，每图 144 局）：danger-close 41.7%、breach 33.3%、random 13.2%、
  default 0/144、dual-lanes 0/144；分座位先手 23.1% / 后手 12.2%（差 10.9pt，门槛里唯一达标项）。

**比排名更值钱的两条**：

1. **v3.4.x 整代都在榜尾**：8M 步的正式件 v3.4.0_s1 也只有 21.7%，被 5M/8.8M 的 v3.0.3/v3.1.1
   压住 30 个百分点。这不像步数不够，更像「大容量 transformer 提取器 + 蒸馏冷启动」这条路线
   在这张卷子上系统性不及格 —— 下一代选题该先回答「v3.4.0 为什么退化」，而不是继续加步数。
2. **静态图 0% 不只是配比病**：训练混合里 danger-close / default / breach / dual-lanes 权重
   同为 0.05，成绩却分化成 100% / 0% / 0% / 0%（danger-close 甚至在随机图为主的分布下学得很好）。
   同权重下分化到这个程度，说明瓶颈不是「静态图权重太小所以没梯度」，而是各图独有机制
   （工事与炮火、双线分兵）能否被随机图学到的表征覆盖 —— v3.3.0 结论里那句
   「静态图权重只有 0.05」的解释需要重新检验。

**口径与保留意见**：评测用的引擎代码是同步到训练机的 3.6.1 树（原仓库快照是 3.5.5，直接拿它
验收量的是旧规则）；地图只覆盖 standard 模式 5 张 —— `narrow-road` 属 royale、`artillery-zone`
属 annihilation，`local-worker` 基线只支持 standard，这两张是**覆盖缺口**而非失败项。榜上算法
参与者跟着 3.5.x/3.6.x 一路改过规则，而 v3.x 模型是旧规则下冻结的产物，所以「算法压制
模型」里混着规则漂移红利，不能读成「算法强于 RL」。

**运维副产品**（本代训练跨 5 次平台 8h 强制关机，工具沉淀在训练机 NAS）：暂停脚本
`rl/test-output/launchers/pause_train_v341_probe.sh`（冻结 supervisor → 等断点落地 → SIGKILL
冻结态 supervisor → 杀进程组 → 断点 zip 完整性校验；进程识别需排除僵尸与 `bash -c` 外壳，
否则「杀了尸体、真训练照跑」）；断点密度 `RL_SAVE_FREQ` 12500→2500（每 2 万帧一个，硬停损失
从 ~3.7h 降到 ~45min）；`RL_BEST_WARMUP_STEPS` 按「本次 learn() 起算」计步，尾程不足 30 万帧的
续训会让 best 选择全程被抑制、`best/best_model.zip` 停留在上一轮 —— 交付须取端点断点。
交付件 `hex_ppo_v3.4.1_probe_1500000.zip`（lr 闭包已清洗为常数）与各份 stats JSONL 留在
`/mnt/workspace/game361/rl/test-output/stats/`，**未写入 `arena/matches.jsonl`**，线上排行榜不受影响。


## 2026-09-24 · 模型命名变更：四段式 → 三段式，步数段改记交付断点

**新规范**：`hex_ppo_<版本>_<日期>_<步数>.zip`（旧：`hex_ppo_<版本>_<日期>_<地图>_<对手>_<步数>`）。

- **步数段 = 交付断点**（取 zip 内 `num_timesteps`，按榜单 `shortName` 公式简写为 `70K`/`8.8M`），
  不再是训练目标步数。文件名、排行榜展示名、zip 内步数三者恒等 ⇒
  `MODEL_DELIVERED_STEPS` 镜像表**退休**（不再需要人工同步两份表）。
- **地图/对手段移除**：它们是按版本恒定的历史事实，改由
  `script/generateArenaLeaderboard.mjs` 的 `MODEL_META_BY_VERSION` 按版本查表；
  竞技场详情面板的两行照旧展示。**新增版本时必须补该表**，否则那两行为空。

**影响面（已全部处理）**：

- **模型文件**：`rl/models/` 20 个交付 zip + `deprecated/` 5 个作废 zip 全部重命名
  （`_archive_*` 只改了 2 个被竞技场历史引用的，其余保持原名——它们承载实验身份）。
- **历史数据**：`arena/matches.jsonl` **48,648 局**的玩家名（含 `winner` 字段）批量改写为
  新名，**Bradley-Terry 评分零变化**（逐模型比对：所有在役模型分数完全一致，仅 id 换了名字）。
- **代码**：`MODEL_FILE_RE` 改为三段式并新增 `parseStepTag`；`parseModelFile` 的地图/对手
  改查表；`shortName` 逻辑不变（`deliveredSteps` 直接取文件名步数）。8 个 runner 的 glob
  （`run_model_v100.py` 原先的 `*random_opponent*` 完全失效，已修）、`train.py` 的
  `latest_model_path`/`opponent_model_path`/`champion_model_path`（后两者改为按版本匹配）。
- **登记表**：`arena/model-status.json` 三个过期模型的 `file` 字段同步。
- **测试**：`tests/script/*.ts`、`tests/rl/test_model_status_contract.py` 的模型名常量；
  一处 `short` 断言从 `v2.2.0` 改为 `v2.2.0@120K`（旧 `_best` 后缀已停用，展示名恒带 @步数）。
- **文档**：`MODELS_NOTES`（总表/对照表/演进表）、各 `models/*.md`、`plans/*`、
  `.workbuddy/skills/rl-model-delivery/SKILL.md` 的命名规范段。

**注意**：`round_robin.py` 的 `MODEL_RE` 与 `modelStatus.mjs` 的 `MODEL_VERSION_RE` 是
宽松前缀正则（`^hex_ppo_(v<数字>.<数字>.<数字>)_`），三段式天然兼容，未改动。

## 2026-09-24 · v3.3.0 结项：从零训练 + 大容量 + 算法教师蒸馏，静态图三张 0% 未通过验收

**一句话**：三条结构性改动（从零 / 容量 0.87M→1.44M / 算法教师蒸馏）全部工程落地成功
（吞吐 240–260 fps、无探索死锁、算法对抗 41/48/53%），但对 v3.1.1 只到 **46.6%**
（lb 41.7%）、全图 **default/breach/desert 三张静态图 0%** ⇒ **未过线，champion 仍为 v3.1.1**。
详见 `rl/docs/plans/v3.3.0_conclusion.md` 与 `rl/docs/models/v3.3.0.md`。

**本代最重要的产出是证伪了立项前提**：计划依据「历代模型对算法只有 16.5%」把「算法对抗」
定为核心目标，但同尺子复测发现该数字是 **arena 7 图聚合的假象**——v3.1.1 在随机图上对
同批算法（threat/greedy/field）早已是 **41%/45%/64%**，是静态图（desert 17%、breach 33%、
forge 41%）把总数拉低到 40%（含 random 的 54%）。**「对算法弱」与「静态图弱」是同一个病**：
训练分布里静态图权重只有 0.05，模型在那里从未获得过梯度。

**训练侧改动（均已提交）**：

- `distill.py` 新增 `collect-algo` 子命令：规则算法（threat/greedy/field）经 worker `decide`
  通道当教师，**不加载任何历史模型**。教师动作经 `_algo_action_index` 三级匹配
  （精确 → 同单位/同兵种最近落点 → None 回退 end_turn）映射回 155 动作表；
  冒烟 4 局 fallback 率 2.32%，正式 400 局 3.40%（首版仅精确匹配时为 33%）。
  产物：400 局 / 27,573 样本 / val acc 46.0% / RMSE 2.26 vs std 6.38。
- `train.py` 新增 `RL_NO_AUTO_ANCHOR=1`：关掉 `champion_model_path()` 的自动锚点通道
  （否则 fresh 训练会把 v2.7/v2.8 历史冠军悄悄放进对手池，违背「从零」约束）。
- `train.py` 新增 `RL_EVAL_ALGO_IN_SELECTION=1` + `eval_worker.py` 的 `algo_in_selection`
  参数：算法场景进 best 选择键（默认 False 保持「只记录」历史行为）。**S3 首次启用即
  正确挡下一次错误交付**（best 停在起点，14 个评估点无一超越）。
- `env.py` 新增 `RL_RANDOM_CORNER_BOOST`（JSON，如 `{"p":0.18}`）：随机域内部对
  「短局 × 低 HQ × 多据点 × 满编开局」的 forge 生态位做**联合**重要性采样
  （各维边缘分布已拓宽，但联合命中率是乘积级 <<1%，是 forge 连续两代 0:48 的根因）。
- `randomMap.ts` 新增 `startingUnitCount` 随机参数（`DEFAULT_RANGES [0,4]`），
  供边角采样固定满编开局。

**容量**：`hex_transformer` 由 `1 层×d64` 扩为 `2 层×d128`，`net_arch pi/vf [512]`
（v3.x 为 256），参数 0.87M → **1.44M**。实测 8 环境 **240–260 fps**（优于预估 90–110）。
**仅从零训练生效**（`train.py:826`）。`RL_RANDOM_CORNER_BOOST` 与 `startingUnitCount`
不改变观测/动作语义，旧断点仍可续训。

**S3 消融（负面结论）**：算法占比 30%→40%、自对弈 70%→60%、lr 8e-05→2e-05，
**第四次复现「收敛后继续训练 = 退化」**。同步骤对照在 11.6M 处两条轨迹重合、之后分叉
并单调拉开（14.2M：rule 64% vs 72%、threat 33% vs 41%、field 39% vs 59%）；
`explained_variance` 0.64 → 0.46、`ep_rew_mean` 5.5–6.9 → 4.83。机理：**收敛后抬 LR
（8e-05 过高）+ 削减自对弈份额**，两者同时破坏已收敛策略。安全值仍是 5e-05（v3.2.0 champ
与 v3.3.0 S2 均用此值）。

**病灶记录：步兵海复发**。default 图 96 局统计：v3.3.0 步兵部署占比 **81%**、游侠 14%，
对手 v3.1.1 为 53%/47%；造成伤害 774 vs 1111、HQ 伤害 75 vs 133。根因是 A5
（`RL_REWARD_NEW_UNIT_TYPE`）只奖励**每兵种首次部署**，14M 帧长跑后完全失效。
**跨代复发，下一轮值得单独消融**（改为持续性多样性奖励）。

**评估判读坑（本代踩到）**：`evaluate_cross` 的 stats jsonl 里 `scores` / `winner` 用的是
**引擎原始座位键**（`player_a`/`player_b`），`--swap-sides` 下必须用 `players` 字段
（模型名）反查座位才能正确统计；直接读 `player_a` 会把换座对局算反（本代初次统计得出
过「+411 均分差却 0 胜」的矛盾读数）。

**下一步方向（已由本代数据修正）**：不再打算法，唯一目标是静态图——
① 静态图训练权重 0.05 → 0.12–0.15（注意区分 v3.0.4 的「削权重→整图遗忘」是**削**的教训）；
② 修步兵海（A5 改持续性奖励）；③ 从 S2 的 11.4M 断点续训，**不再从零**（容量已证不是瓶颈）；
④ 算法占比回落 20%。


## 2026-09-22 · v3.4.0 前置：CUDA 服务器训练设施——TF32/torch.compile 开关 + 资源监控回调（无观测/动作语义变更）

**同日补丁**：`eval_worker.py` 的 `evaluate()` 补 `torch.set_num_threads(1)`——评估 worker 是
CPU 逐帧串行推理，torch 默认按核数开线程，8 核服务器上实测单评估进程吃 5.3 核，
与 8 环境 rollout 争抢导致主训练 fps 165→46（A10 实例，96 局评估跑 25+ 分钟）。
训练 worker 子进程（`train.py` `make_train_env._init`）早已单线程化，评估侧漏了。
对本地 6 核 Windows 机同样有益（v3.3.0 S2 在跑，恢复时自带此修复，无行为语义变化）。

**同日补丁 2（A10 实测定论）**：`torch.set_num_threads(1)` 修复后 fps 依旧 ~48（非评估期）——
补查 `top` 发现 **CPU 整机利用率仅 ~35%**、内存充裕、无 D 态进程 ⇒ 不是资源争抢，是
**Xeon 8369B 单核性能弱于本地 12 代酷睿**（云服务 vCPU 睿频受限，node/tsx 引擎模拟为
单线程延迟敏感型负载）。结论：该实例「8 核 A10」的 rollout 吞吐约为本地 6 核的 1/3
（48fps vs 165fps），S1 8M 帧需 ~46h 而非 24h。预算修正：S1 8M + **S2 4M（累计 12M，
launcher TARGET_TOTAL=12000000）**，总计 ~75h + 蒸馏/验收 ~8h ≈ 83h，余量给重启损耗。
**v3.5.0 的中央推理服务器/引擎 Rust 化等结构性提速在此之前不划算；选型时应优先看单核频率而非核数/显存。**

为 100 小时 CUDA 服务器（8 核 / 32GB / 24GB 显存）的 v3.4.0 从零训练（3 层×d192 + net_width 512，约 3.4M 参数）
做的训练设施准备。**观测 6715 维 / `Discrete(155)` 不变，旧断点兼容，`bots.ts` 路由不变。**

- `train.py` 新增 `PYTORCH_ALLOW_TF32=1`：`resolve_device()` 内开启
  `torch.backends.cuda.matmul/cudnn.allow_tf32`（本地实测 PPO update 阶段 +18%）。缺省关闭，数值与历代一致。
- `train.py` 新增 `RL_TORCH_COMPILE=1`：对策略网络做 `torch.compile(mode="reduce-overhead")`
  （CUDA Graph 消除 rollout 每帧 batch=1 推理的 Python launch 开销）。**实验性**：
  需先经短程冒烟验证 fps 提升 >15% 且 loss/熵无异才可启用；启用前先在进程内做两次
  探测前向（TritonMissing 在第二次前向才抛），编译环境不可用时打印一条日志并回退
  eager，不终止训练。注：Windows 原生 torch 无 triton，本开关只对 Linux CUDA/ROCm 有意义。
- `train.py` 新增 `ResourceMonitorCallback`（`RL_RESOURCE_MONITOR=1` 启用，**缺省关闭**）：
  每 `RL_EXPLORE_LOG_EVERY` 帧记录 `resource/gpu_mem_gb`（torch 显存峰值）、
  `resource/gpu_util_pct`（pynvml，可用时）、`resource/sys_mem_pct`（psutil，可用时）到 TB + stdout。
  全部 best-effort，采集失败只降级该读数。缺省关闭是为保证 v3.3.0 等在途训练恢复后
  日志流与启动时逐字节一致。
  动机：32GB 内存服务器需要内存止损线（v3.3.0 S2 曾内存耗尽暴毙）；同时留下 GPU 利用率
  时间线，用数据回答「PPO 采样瓶颈下 GPU 闲置是结构性还是可优化」。
- 启动脚本（bash，gitignored 实验区）：`rl/test-output/launchers/run_train_v340_s1.sh`（从零 8M 帧）、
  `run_train_v340_s2.sh`（续训 +8M 至 16M，LR 降档 1.5e-4→2e-5，对齐 v3.3.0 S2 评估节奏）、
  `run_train_v340_b_mlp.sh`（对照轨：`RL_EXTRACTOR=mlp RL_NET_WIDTH=1024`，
  回答「Transformer 结构是否仍是必要项」——v3.1.0 已证伪容量假设，本对照补结构假设）。
  **S1/S2 均为 6 小时实例重启兜底版**：监督循环检测训练进程死亡后，自动从
  `rl/checkpoints/random/<run_id>/` 最新断点续跑、`RL_TIMESTEPS` 按剩余帧数重算，
  直到达到累计目标或连续 5 次无进展才放弃；`RL_SAVE_FREQ=62500`（8 环境下 = 每 50 万帧
  一个断点，关机最多丢 ~75 分钟）；全部产物落 `/mnt/workspace`（NAS 持久卷）。
  每次实例重启后只需重新执行 `bash run_train_v340_s1.sh`，无需人工算增量。
- 服务器要点（Alibaba PAI-DSW A10 实例，实测 2026-09-22）：ubuntu22.04 需 NodeSource 装
  Node 22（apt 默认 12 跑不动 tsx）；镜像预装 torch 2.13.0+cu130 与驱动 550.54.15
  （CUDA 12.4）不匹配 ⇒ `torch.cuda.is_available()=False`，需降级
  `pip install --index-url https://download.pytorch.org/whl/cu128 torch==2.11.0+cu128`
  （顺带装回 triton，torch.compile 可用）；pip 只装缺省包
  （gymnasium/sb3/sb3-contrib/tensorboard/psutil）；**只有 `/mnt/workspace` 是持久卷，
  代码与全部训练产物必须放这里**；scp 需 `-O`（旧协议，sftp 子系统不可用）；
  28GB 内存实测训练占用 ~10%，暂不加 swap，靠 `resource/sys_mem_pct` 监控。

## 2026-09-19 · v3.2.0 验收：算法对手通道 + 奖励补 HQ 项，与 v3.1.1 打平未超越，champion 不变

**训练**：从消融 #3（A4，奖励量纲 `hq_damage` 0.15→3.0，内部 9.0M 断点）续训 100 万帧，
2026-09-18 15:04 启动、约 1 小时 55 分跑完（fps 138–144、无中断）。交付**训练期 best 9.8M 断点**：
`rl/models/hex_ppo_v3.2.0_20260918_9.8M.zip`（`num_timesteps=9800000`、
`_total_timesteps=10000000`，已 `sanitize_delivery_zip`；档案 `rl/docs/models/v3.2.0.md`）。
文件名按 `script/generateArenaLeaderboard.mjs` 的 `MODEL_FILE_RE` 规范——
`hex_ppo_<版本>_<日期>_<步数|best>.zip`（该代用四段式，2026-09-24 起改为三段式，见顶部条目）。

**验收**：192 局配对换座、对手固定为 v3.1.1（`random_champion` 场景，双方确定性策略）。
两套种子题 **50.0% / 48.4%（均值 49.2%，单题 s.e.≈3.6pt）**，而**零假设（v3.1.1 打自己）
结构性恒为 50.0%** ⇒ **打平、未超越**。`random_rule` 87.0% / 81.2% 仍健康。

**为什么没超越（四条机制，详见 `plans/v3.2.0_conclusion.md`）**：

1. **奖励裁剪封顶**（本轮新增的源码认识）：`env.py:551` 先 `clip(reward, -1, 1)`，
   `env.py:431` 才乘 `shaping_scale`；HQ 项单步 ≥34 点伤害即顶满 1.0，同一函数里的
   `control_points` / `new_unit` 被一起裁掉 ⇒ **抬权重只加深饱和，不增加信号**。
2. **学习率被时间表锁死**：`train.py:88 make_lr_schedule` 用**累计** `progress_remaining`，
   续训实测 `1.40e-05 … 1.00e-05`，不是名义的 `5e-05 → 1e-05`。
3. **仪器分辨率不足以给 checkpoint 排序**：轨迹测试（同一把尺子）证明交付点的 50.0% 是
   孤立尖峰（邻居 8.84M=44.8%、9.24M=40.1%、9.60M=45.8%、10.00M=44.8%；剔除它后邻域均值
   43.9%），且**换一套种子题后「最大值在哪个断点」直接翻转**（`27000` 认为 9.80M，`90000`
   认为 10.00M）。
4. **配方已饱和**：「一代进步」标尺 = **5.7pt**（v3.0.4 对 v3.1.1 = 44.3%，v3.1.1 对 v3.0.4 =
   50.0%，正是「v3.0.4 + 2.5M 帧 + 3.x 原配方」训出来的）；而 v3.2.0 的典型断点水平（≈44%）
   恰好等于上一代 v3.0.4。第七轮 r3x 把 v3.2.0 相对 3.x 的 4 处差异**逐字还原**
   （含头号嫌疑 `RL_ALGO_OPPONENT_PROB` 0.20→0、锚点 v3.1.1@0.50→v3.0.3@0.20、奖励回默认、
   地图混合回 `random:0.7`+六图各 0.05），结果 **45.0%**（末态 10.4M 两套题一致掉到 39.0%），
   与同一配方当初的 +5.7pt 形成**直接反证** ⇒ 头号假设被证伪、配方路线关闭。

**七轮实验**（同一把尺子、两套题均值）：A4 48.2%、champ **49.2%**、champ2 47.9%、
champ3 46.6%、champ4 46.6%、champ5 43.0%、r3x 45.0% ⇒ **全部落在 40–50%，无一条产生可复现的
正向位移**；唯一稳定规律是 `schedule` 优于 `constant`（等长对照 49.2/47.9 vs 46.6/46.6，
且 `constant` 越长越差）。

**代码改动（A1–A6，保留）**：算法对手经既有 `decide` 通道接入对手池（`RL_ALGO_OPPONENT_PROB`
与 `RL_ALGO_MIX`，占 20% 对局且不被自对弈比例稀释）；奖励新增 `RL_REWARD_HQ_DAMAGE` /
`RL_REWARD_HQ_PUSH` / `RL_REWARD_NEW_UNIT_TYPE`；评估场景与 best 选择键分离（分布内 +
`in_selection` 参与选择，算法与 OOD 场景只记录）；`SnapshotCallback` 支持 `RL_SNAPSHOT_KEEP`。
**观测/动作语义未变**（6715 维 / `Discrete(155)`），旧断点可直接续训、无需新环境快照；
155 动作 → `run_model.py` 路由不变。**作废的是配方，不是通道**。

**交付与归档**：`rl/models/` 下只留一个产物（上面那个 zip）；其余 7 个实验产物
（`ablation_a4` / `ablation_ent03` / `ablation_lrconst` / `phaseA` / `champ2` / `champ3` /
`champ4`）移入 `rl/models/_archive_v3.2.0/`，**未删除**（被 `arena/matches.jsonl` 历史对战记录
引用，保留便于追溯）。r3x 人工终止、**无交付模型**（断点在
`rl/checkpoints/random/20260919-085731/`）。**champion 不变（v3.0.3）**；选型建议继续以
v3.1.1 为线上模型，本模型为统计学等价备选。

**下一步只剩结构性改动**：从零训练更大容量（`RL_NET_WIDTH` **仅从零训练时生效**，
`train.py:826`；10M 帧 @ ~110–125fps ≈ 25 小时；**必须先加 `RL_SNAPSHOT_KEEP=200`**，否则
>2.3M 帧的长跑会被宿主的批量删除门禁杀掉），或改观测/动作空间。不建议再做任何
「从 v3.1.1 续训 + 调配方」的轮次。

## 2026-09-12 · v2.1.1 作废归档：训练环境双重缺陷（移动回溯 + 占点奖励丢失）权重不具复现价值

round_robin 复盘发现 v2.1.1 全榜仅 **12.4%**（rating 1168，random 图 2.7%、对 v2.1.3
1:167），诊断出三层叠加：其训练环境带 v2.1.0 引入、v2.1.6 才修复的「移动只走一格」bug
（策略按爬行节奏学习，评估快照虽用修复后移动语义但行为模式错配），且 v2.1.0 的奖励
结算时序 bug（v2.1.7 修复）使占点——裁决分最大项——从未进入其奖励信号（诊断局占点
1:4、只出侦察兵），再叠加家族内最弱配方（500k × mixed 规则对手）。

与 2026-09-07 归档的 v2.1.4–v2.1.8（训练作弊/对手失真，训练本身无效）不同，v2.1.1 的
训练过程是诚实的，但两个环境缺陷使其权重同样不具复现与对照价值，按同流程作废：

- 模型 zip → `rl/models/deprecated/`，断点 `20260825-053124` → `rl/checkpoints/deprecated/`，
  档案 → `rl/docs/models/deprecated/v2.1.1.md`（补作废备注）；
- `generateRlLeaderboard.mjs` 的 `MODEL_STATUS_BY_VERSION` 增加 `'v2.1.1': 'retired'`，
  榜单重算后不再评分展示；`tests/script/generateRlLeaderboard.test.ts`
  锁定列表同步更新，全量 430 项通过；
- `MODELS_NOTES.md` 主表撤行、作废表加行、checkpoint 索引同步。
- 注：v2.1.3 共享同样的环境缺陷但全榜 50.8%（家族内中游），暂保留为历史对照；
  若按「环境缺陷即作废」的一致口径处理可同样归档。

## 2026-09-11 · v3.1.1 验收：dual-lanes 自愈 + default 座位锁破解，但 forge 0:48 再塌，champion 不变

训练 250 万帧完整跑完（5.1 小时 @136 fps 均值，无中断，止损线未触发）。训练期 best 为
**8.8M 断点**（仅训入 36 万帧：对锚点 champion 62%/下界 53%、双座 62%/62%；其后对锚点
胜率缓回 ~50%——野化分布下对定点对手不再过拟合，符合预期）。初筛互打（96 局×2）：
best 对末段断点 47:49 / 52:44 噪声内平手，交付 best 无需更换（v3.0.4 的初筛翻盘未复现）。

**全图验收**（v3.1.1-8.8M vs champion v3.0.3，`--seed-prefix 31337`，480 局配对换座；
`rl/test-output/stats_v311_accept.jsonl`、日志 `accept_v311.log`）：

| 地图 | 比分 | 判定 |
|---|---|---|
| random（96） | 48:48 | 平（双座 32/16 对称） |
| danger-close（96） | 48:48 | 座位锁（player_a 全杀，双向） |
| default（96） | **96:0** | **双座横扫——default 的座位锁被破解**（v3.0.3/v3.0.4 均为座位锁平） |
| breach（48） | **48:0** | 保持（v3.0.4 修复成果未回撤） |
| desert（48） | 24:24 | 座位锁平（v3.0.4 曾 48:0，退步一项） |
| dual-lanes（48） | **48:0** | **自愈**（v3.0.4 的 0:48 洞穴彻底反转；0 初始单位开局进随机域直接兑现） |
| forge（48） | **0:48** | **又塌**（全部 last_player_standing 被歼灭，实测为真） |
| **总分** | **312:168（65.0%，Wilson 下界约 60.5%）** | 历代最高总分，但 forge 未过 45% 门禁 |

**决策：champion 维持 v3.0.3。** 总分大幅过线但 forge 双座全崩一票否决（连续第二代塌 forge：
v3.1.0 也是 0:48）。

**forge 塌图机制诊断**：forge 的生态位恰好卡在随机域的**联合边角**——10 回合短局（随机域
10-30 的边界值，单值概率仅 ~5%）× 100 血 HQ × 6 据点 × 4 单位混编开局（含 heavy+ranger，
随机 4 单位开局占 21% 但含双重甲/远程的构成更稀）。dual-lanes 能自愈是因为其生态位
（0 单位 + 高补给）在随机域里有 17% 的厚实覆盖；forge 的联合条件在随机域里太稀。
v3.1.1 又把 forge 权重从 0.083 压到 0.05， exposure 雪上加霜。

**下一步选项**：v3.1.2 = 从 v3.1.1-8.8M 续训、forge 权重回补 0.10+（whack-a-mole 式补丁，
短期有效但模式延续）；或对随机域做边角重要性采样（maxTurns 边界值与 4 单位混编开局提频）。
另注：desert 从 48:0 退回座位锁平，是下一个需要盯的图。

## 2026-09-11 · v3.1.1 启动：随机域拓宽后的第一代训练（分布假设的兑现验证）

不改观测/动作/奖励语义、不改架构（1 层 ×64，直接续训）。启动器
`rl/test-output/launchers/run_train_v311.bat`。这是昨日随机域拓宽（根 `RELEASE_NOTES.md`
3.4.7 节）后的第一代训练，验证「静态图 = 分布内的点」假设：

- **起点**：v3.0.4-8.44M 断点（`rl/models/hex_ppo_v3.0.4_20260909_8.4M.zip`）
  ——对 champion 273:207 的全景最强 artifact，其唯一洞穴 dual-lanes 0:48 正是新分布
  （0 初始单位 + 高补给开局已进入随机域）应该自然治好的部分。
- **地图混合压低静态图**：`random:0.7 + 6 静态各 0.05`（v3.0.3 为 0.5 + 各 0.083）。
  若随机域覆盖假设成立，5% 的地板权重足以防布局特化崩塌；若仍有图崩塌，
  说明布局记忆比规则覆盖更重要，回头再调。
- **锚点升级为 champion v3.0.3 @ 0.20**（v3.0.3/v3.0.4 的锚点 v3.0.0 已被打穿）——
  训练期评估的 random_champion 场景从此直接度量「对现役 champion」，与验收同标。
- **预算**：新增 250 万帧 ≈ 5 小时 @136 fps（累计 8.44M + 2.5M = 10.94M）；
  lr 名义 5e-5→1e-5（续训 progress 按累计帧计，有效起点 ≈1.9e-5）；ent_coef 0.03。
- **前置安全检查**：新随机域下观测归一化无除零风险（收入除常数 30，其余
  `max(1, ·)` 兜底）；裁决权重在观测 51 维规则段内（env.py:1112），模型可见。
- **止损判据**（沿用）：`explore/new_candidate_rate` 归零或 `explained_variance`
  趋势性跌破 0.3 立即停跑。
- **过线标准**：对 champion v3.0.3 全 7 图验收，无一张图低于 45%（重点：
  dual-lanes 是否自愈、breach/desert 是否保住、random 是否守稳），总分下界过 50%。

## 2026-09-10 · 随机地图默认域拓宽到覆盖全部静态图规则空间（whack-a-mole 根因修复）

**训练分布级修复，不改观测/动作/奖励语义**（无需新 env 快照），但随机图训练分布本身改变，
续训旧模型时对手/自对弈环境随之漂移，属预期内。

- **根因**（逐参数比对 `src/config/randomMap.ts` 默认域 vs 6 张静态图实测值）：
  随机图默认域是「以 default 为模板的小抖动」，danger-close（AP=1、据点收入 0、2 据点、
  裁决权重 20/1/30/1/0、补给 20）、dual-lanes（0 初始单位 + 208 补给）、forge（HQ 100、
  6 据点）全部在域外；裁决权重、据点类型收入、初始单位构成三个维度更是硬编码从未随机。
  每张静态图因此是一个独立的 OOD 利基，训练混合里的 8.3% 权重只是吊着不塌——
  这解释了三代 whack-a-mole 的全部行为（含 v3.1.0 容量翻倍照样塌 forge）。
- **修复**：默认域拓宽（AP 1-8、补给 20-220、HQ 80-240、据点收入 0-16、据点 2-6、
  回合 10-30、半径 5-10）+ 裁决权重/据点类型收入/初始单位（0-4 个、构成随机、
  全员共享保证公平）三维改为随机。静态图从「6 个 OOD 利基」变为「分布内的点」。
  观测无需改动：v2.7 已把 51 维规则参数编码进观测，只是这些维此前在训练中从未变化。
- **顺带修复两个生成器缺陷**：对称据点放置改原子 `claimPair`（旧写法 mirror 失败留
  不对称单点）；环形落点退避改双向扩距 + 角度扫半圆 + 全局扫描兜底（旧逻辑在小半径
  会产出 0 据点图，seed coverage-87 实测触发）。
- **测试**：`tests/config/randomMap.test.ts` 新增「默认域覆盖静态图极值」300 种子覆盖度
  断言；初始单位断言从「必有单位」放宽为「全员数量一致」（0 单位开局合法）。
  `npm run build` + `npm test`（411 项）全过。
- **下一步**：从 champion v3.0.3-5M 在新分布下续训（启动器沿用 v3.0.4 配方即可，
  `RL_TRAIN_MAP_MIX` 的静态图权重理论上可以压低甚至归零，由验收裁决）。

## 2026-09-10 · v3.1.0 验收：容量假设证伪——3 层 ×128 照样塌图（forge 0:48），champion 不变

**对照实验结论**：观测/动作/奖励/地图混合与 v3.0.3 完全一致、唯一变量是编码器容量
（1 层 ×64 → 3 层 ×128）的条件下，whack-a-mole **没有停止**——容量不是主因。

- 训练：从 v3.1.0 蒸馏断点续训 150 万帧（7.3 小时 @57 fps——大网络把吞吐从 136 腰斩到 57）。
  PPO 再现 v3.0.0/v3.0.1「先毁后爬」：蒸馏克隆体 10 万步时对锚点场均值 52% 即全程 best，
  30 万步被打散到 7%，之后 120 万帧爬回 24% 仍未及起点。交付 best = 10 万步断点。
- 逐图验收（v3.1.0-100k vs champion v3.0.3，`--seed-prefix 31337`，480 局；
  `rl/test-output/stats_v310_accept.jsonl`、日志 `accept_v310.log`）：
  random 36:60、danger-close 48:48（座位锁）、default 48:48（座位锁）、**breach 48:0**、
  desert 24:24、dual-lanes 24:24、**forge 0:48（全部 last_player_standing 被歼灭，实测为真）**。
  总分 228:252（47.5%）。
- **关键读数**：v3.0.3 在相同混合下 forge 48:0 横扫 v3.0.2，v3.1.0 更大网络 + 相同分布
  反而 forge 0:48 全崩——塌哪张图与容量无关、与配方/优化噪声相关。多任务梯度冲突
  （danger-close 的 1 行动点攻城 vs forge 的经济运营要求相反策略）是更可疑的方向。
- 决策：v3.0.3 继续担任 champion。蒸馏中间产物 `hex_ppo_v3.1.0_20260910_distilled.zip`
  已按惯例删除（重跑 3×128 路线时重新蒸馏即可，约 15 分钟）；150 万步交付文件保留可玩。
- 附带修复：`distill.py` 留出集评估改分块（一次性前向 3k+ 样本的注意力矩阵约 5GiB，
  8GB 显卡 OOM）；蒸馏收集支持 155 动作老师与 `--map-mix`（见上条 v3.1.0 启动）。
- 下一步方向（按阶段 0 预设分支）：容量路线终止。候选：(a) 每图专家微调 + 多老师蒸馏
  合并（把多任务 RL 转成多任务监督，干扰可控且逐图克隆准确率可测）；
  (b) 搜索改进目标（Gumbel-MCTS 生成训练目标）。前者约 2 天、后者约 1 周。

## 2026-09-10 · v3.1.0 启动（容量验证）：3 层 ×128 编码器 + 同空间老师蒸馏

**对照实验设计：只改网络容量，数据分布与 v3.0.3 完全一致**——若同样的地图混合下
whack-a-mole（v3.0.2 塌 danger-close → v3.0.3 塌 breach/desert → v3.0.4 塌 dual-lanes）
停止，则坐实「1 层 64 宽 Transformer 装不下 7 张图」的容量假设；若依旧塌图，
则容量假设被证伪，方向转向搜索改进目标（ExIt/Gumbel-MCTS）与联盟自对弈。

- **架构**：`RL_TF_LAYERS=3`、`RL_TF_DIM=128`（v3.0.x 为 1 层 64 宽；extractors.py
  原本就支持这两个旋钮，无需改代码）。观测/动作/奖励语义不变（6715 维 / 155 动作），
  **无需新 env 快照**；模型 zip 自带 `policy_kwargs`，`bots.ts` 路由与 `run_model.py`
  加载不受影响（已核实走 `MaskablePPO.load` 存储值）。
- **蒸馏改 155 动作老师**（`distill.py collect`）：老师动作空间与当前环境一致时直接
  predict 当前观测、动作直接入 env（新分支），不再强制 54 动作 + `map_v27_action`；
  新增 `--map-mix` 参数（格式同 `RL_TRAIN_MAP_MIX`），缺省保持旧 4 图混合。
  本版老师 = champion v3.0.3-5M，数据覆盖全 7 图（random:0.4 + 6 静态各 0.1），600 局。
- **PPO 配方**：从蒸馏断点续训 150 万帧；地图混合沿用 v3.0.3 的
  `random:0.5 + 6×0.083`（对照组不变）；锚点升级为 champion v3.0.3 @ 0.20；
  lr 5e-5→1e-5（蒸馏冷启动保护，v3.0.1 教训）、ent_coef 0.03，其余沿用已验证值。
- **过线标准**：对 champion v3.0.3 全 7 图验收，无一张图低于 45%（同时总分不显著落后）。
- 冒烟已验证：155 动作老师 collect 2 局 183 样本、teacher 全胜；`pytest tests/rl` 28 项通过。

## 2026-09-09 · v3.0.4 验收：总分过线但 dual-lanes 0:48 崩塌，一票否决不替换 champion

训练 360 万帧完整跑完（7.3 小时 @136 fps，无中断，两止损线未触发），末次评估（8.6M）
即全程 best（分布内最弱下界 54%、后手座下界 60%、对锚点 random 64%/default 100%）。

**初筛（训练期 best 与末段断点互打，随机图 96 局×3 批配对换座）**：训练期 best（8.6M）
对 8.52M 平手（49:47），对 8.44M 累计 **131:157 落后**（09-09 两批 40:56、47:49，
2026-09-12 加赛确认批 44:52，三批点估计同向；累计 288 局 8.44M 胜率 54.5%）
——v3.0.2「交付 best ≠ 最强断点」再现。交付候选切换为 8.44M 断点，
清洗后 `rl/models/hex_ppo_v3.0.4_20260909_8.4M.zip`；
8.6M 训练期 best 文件已于 2026-09-12 复测确认后删除（stats_v304_screen.jsonl 累计 288 局）。

**全图验收**（v3.0.4-8.44M vs champion v3.0.3，`--seed-prefix 31337` 同批地图，
480 局配对换座；`rl/test-output/stats_v304_accept.jsonl`、日志 `accept_v304.log`）：

| 地图 | 比分（v304:v303) | 说明 |
|---|---|---|
| random（96） | **57:39**（59.4%） | 双座均衡（29/28） |
| danger-close（96） | 48:48 | **纯座位锁**：player_a 全杀，v303 坐 player_b 同样 0 胜 |
| default（96） | 48:48 | 纯座位锁（反向）：player_b 全杀 |
| breach（48） | **48:0** | 双座全胜——v3.0.3 的 35% 退化修复 |
| desert（48） | **48:0** | 双座全胜——v3.0.3 的 46% 退化修复 |
| **dual-lanes（48）** | **0:48** | **双座全崩**（全部 last_player_standing 被歼灭，比分约 1:2.2） |
| forge（48） | 24:24 | 纯座位锁：player_b 全杀 |
| **总分** | **273:207（56.9%，Wilson 下界 52.4%）** | |

**静态图确定性警示**：同种子静态图 + 双确定性策略 ⇒ 48 局实为 2 个不同对局各重复 24 次
（dual-lanes 全场仅 1029:2300 / 2435:1262 两个比分交替）。座位锁图（danger-close/
default/forge）同理。此类图的「48 局」有效样本是 2，判读时按方向性证据而非计数证据；
该现象同样适用于 v3.0.3 当年 danger-close 96:0 的验收读数。

**门禁判读**：danger-close/default 分座位字面均未过 50%（各有一个座位 0%），但两张图对
双方都是纯座位锁（v3.0.3 对应座位同样 0%），判平不判负；breach/desert 修复目标超额兑现；
**dual-lanes 0:48 双座全崩属一票否决**——与 v3.0.2 的 danger-close 0:24 同型，
门禁存在的意义就是拦这种图。**决策：v3.0.3 继续担任生产 champion**；v3.0.4 两文件保留
可玩（Bots 下拉可见），不进 champion 位。根因怀疑：v3.0.4 把 dual-lanes 权重
0.083→0.07 后整图遗忘（v2.6 default 灾难性遗忘同型）。后续修复版（v3.0.5，dual-lanes
权重回补 0.10 续训）曾短暂启动即按用户决策中止并清理，未产出模型；若重启修复训练，
先确认「削权重 → 整图遗忘」是否会在其他图复现——whack-a-mole 再现则说明 155 动作 × 7 图
超出当前 1 层 64 宽 Transformer 容量，方向应转向加深/加宽编码器重新蒸馏。

## 2026-09-09 · v3.0.4 启动：从 champion 5M 断点继续 PPO + 弱图加权

不改观测/动作/奖励语义（无需新 env 快照，`bots.ts` 路由不变），只改训练配方。
启动器 `rl/test-output/launchers/run_train_v304.bat`，配方与 v3.0.3 最小差异：

- **起点**：现役 champion `rl/models/hex_ppo_v3.0.3_20260908_5M.zip`
  直接续训（已 sanitize 的交付 zip，load 时重新注入 lr 调度）。不蒸馏——v3.0.3 已验证
  死锁修复后的持续 PPO 路线，且其训练期评估**末次（500 万步）即全程 best**，未见平台期。
- **针对记录在案的退化加权**：v3.0.3 对 v3.0.2 的 breach 仅 35%、desert 46%——
  `RL_TRAIN_MAP_MIX=random:0.5,breach:0.1,desert:0.1,danger-close:0.08,default:0.08,
  dual-lanes:0.07,forge:0.07`（v3.0.3 为 6 张静态图各 0.083）。random 保持 0.5 守基本盘。
- **锚点不变**：v3.0.0 @ `RL_ANCHOR_PROB=0.20`，训练期评估曲线与 v3.0.3 直接可比。
- **学习率**：3e-5 → 5e-6 线性衰减（v3.0.3 为 5e-5→1e-5；从更收敛的 5M 断点续训降温）。
  熵系数 0.03、target_kl 0.02、8 环境、评估 10 万步 × 96 局、断点每 1 万次调用一存，均沿用。
- **预算**：新增 360 万帧 ≈ 7-8 小时 @120-140 fps；累计 500 万 + 360 万 = 860 万帧，
  交付命名 `hex_ppo_v3.0.4_20260909_random_selfplay_8600000.zip`。
- **快照阶梯**：新目录 `rl/selfplay/random/v3.0.4`（按版本隔离）。
- **止损判据**（沿用）：`explore/new_candidate_rate` 回落 0.000% 或 `explained_variance`
  趋势性跌破 0.3 立即停跑。
- **交付判据**（沿用 v3.0.3 升级版）：训练期 best 只做初筛；交付断点取 best 与最后两个
  断点互打，再对 champion v3.0.3 全 7 图验收——danger-close 与 default 分座位过 50%、
  且总分 Wilson 下界过 50% 才接替 champion；重点观察 breach/desert 是否回到 ≥50%。

## 2026-09-08 · 每局明细移出 git：摘要行自带 derived 统计（总结数据入库、原始明细仅本地）

撤销上一笔把 `rl/leaderboard/details/`（735 文件 / 约 2.2GB）提交入库的数据提交（未推送，
安全重写），明细目录改为 **gitignored 仅本地留存**，占用自行管理；分析所需统计改为随
`matches.jsonl` 摘要行入库：

- **摘要行向后兼容扩展 `derived` 字段**（`evaluate_cross.py` records 构建处一行）：双方每局的
  部署构成/部署费用、击杀/损失（按兵种）、输出/承受伤害、HQ 伤害、经济收入、占点/偷点、
  首占回合、CCS 补给等 13 项统计，与明细文件 `derived` 同 schema，约 +500 字节/局。
  常规弱点分析（如 v3.0.3 的 danger-close 部署饥饿诊断）直接读 `matches.jsonl` 即可复现，
  不必打开原始明细；`generateRlLeaderboard.mjs` 等旧读取方对未知字段容忍，无回归。
- **历史数据回填**（一次性脚本 `rl/test-output/scripts/backfill_derived.py`）：按
  detailFile 分组**位置匹配**（同批次第 k 行摘要 ↔ 第 k 行明细——静态图整批 seed=None、
  配对换座同 seed 两局，按键匹配会错位）把 637 个批次明细的 derived 合并进 17640 行摘要，
  全部命中，抽验 derived/座位/seed 逐字段一致。
- `.gitignore` 新增 `rl/leaderboard/details/`；README「每局明细数据」同步存储策略与字段说明；
  `deploy/deploy.py` 排除项同步新增 `^rl/leaderboard/details`，明细不上服务器。
- 以后每轮跑批结束，总结统计自动随 matches.jsonl 落库；明细文件只在本机，需要历史轮次
  深挖事件流时自行解压/保留，不再进入版本库。

## 2026-09-08 · v3.0.3 验收与 champion 替换：480 局 352:127 战胜 v3.0.2，danger-close 96:0

训练 356 万帧完整跑完（02:58-11:17，约 8.3 小时 @97-119 fps，无中断），全程健康：
`explore/new_candidate_rate` 稳定 1.2%-1.5%、`explained_variance` 0.76-0.82、target_kl 未触发。
训练期评估单调走强，**末次（500 万步）即全程 best**（分布内最弱下界 50%、后手座下界 61%），
已按 best 交付并 sanitize（`rl/models/hex_ppo_v3.0.3_20260908_5M.zip`）。
配方改动的核心目标在训练曲线直接兑现：`default_champion` 场景（对 v3.0.0）从早期 8-21% 修复到
**75%（下界 65%）**——三张静态图进分布后 OOD 崩塌消失。

**验收协议（本版起升级为全图）**：`evaluate_cross.py --swap-sides --seed-prefix 31337`
（三路共用同一批随机图），random/danger-close/default 各 96 局、其余 4 图各 48 局，480 局/对手；
先做交付断点初筛互打，再对 champion v3.0.2 与上代 v2.7.0 全图验收。逐局 stats 与日志在
`rl/test-output/stats_v303_*.jsonl`、`rl/test-output/logs/accept_v303_*.log`，汇总脚本
`rl/test-output/scripts/summarize_accept.py`。

| 对局 | 结果 | 关键图 |
|---|---|---|
| 初筛：vs 4.96M 断点 | 109:83（56.8%） | 末期三断点同水平，best 选择无异常 |
| 初筛：vs 4.88M 断点 | 88:104（45.8%，噪声内平手） | |
| **vs v3.0.2-1.4M（480 局）** | **352:127:1（73.3%，Wilson 下界 69.2%）** | danger-close **96:0**（双座 100%）、forge 48:0、dual-lanes 46:2、default 73:23（先手 54%/后手 98%）、random 50:46、desert 22:26（46%）、breach 17:30（35%） |
| **vs v2.7.0（480 局）** | **277:202:1（57.7%，下界 53.2%）** | forge 44:4、danger-close 68:28（先手 92%/后手 50%）、random 52:43、dual-lanes 28:20、breach 25:23、default 42:54（先手 42%/后手 46%）、desert 18:30（38%） |

**决策**：总分下界 69.2% 为历代最强晋级证据（v2.7.0 晋级 58.9%、v3.0.2 晋级 57.1%）；
门禁图 danger-close 双座 100%、default 双座（对 v3.0.2）点估计 54%/98% 全部过线。
**v3.0.3-5M 替换 v3.0.2-1.4M 成为生产 champion**，档案见 `rl/docs/models/v3.0.3.md`；
v3.0.2 降级为上一代 champion。

**记录在案的退化（下一版观察项）**：breach（对 v3.0.2 仅 35%）与 desert（46%）弱于 v3.0.2——
两图 8.3% 的混合权重可能不足；random 图优势让掉（77%→对 v3.0.2 52%），是保静态图的预期代价；
对 v2.7.0 的 default 先手座 42% 仍未过线（v2.7.0 是 default 历史最强模型，已非 champion，仅作对照）。
全图 round_robin 榜单重算（含 v3.0.3）待下一次批量评估后更新。

## 2026-09-08 · v3.0.3 启动：best 选择键拆分 + 全 7 图训练混合 + 锚点换血

不改观测/动作/奖励语义（无需新 env 快照，`bots.ts` 路由不变），只改训练配方与 best 断点选择。

### 起因：round_robin 全图评分与 champion 头衔脱节

2026-09-07 全量 round_robin（15288 局，Bradley-Terry）显示 **v3.0.2-1.4M 总榜仅第 6（1563）**：
random 图第 1（评分 1717、胜率 77%，与 96 局验收 123:69 一致），但 **danger-close 全场垫底**
（评分 1343、胜率 28%、先手座 8%，对 v2.1.3/v2.3.3/v2.5.0/v2.6.0 全部 0:24），default 先手座 33%。
全图最强反而是蒸馏+5 万步 PPO 的 v3.0.0（1661）与 38 动作规则模型 v2.0.0（1638）；
v3.0.2 验收击败的 v2.7.0（1608）在 round_robin 中以 55% 反压 v3.0.2——克制关系呈循环，
本质是 v3.0.2 的 PPO 在 random:0.7 的训练分布上漂移出静态图。

用新增的每局明细（`rl/leaderboard/details/`，637 批次）定位 danger-close 败因
（脚本 `rl/test-output/scripts/analyze_details_v302.py`）：

- **部署饥饿**：v3.0.2 负局平均部署费 81（约 1 个步兵），胜局 284（6 个步兵），
  而该图强手 v2.0.0 部署费 355。该图 1 行动/回合、HQ 仅 120 血、裁决重 HQ 伤害（权重 20）
  与军队价值，不爆兵既守不住 rush 也输裁决分；
- 两种败局：11-15 回合被歼灭（HQ 归零）；或撑到 30 回合上限，先摸到 HQ 伤害仍被
  更厚的部队按裁决分反超（实测一局 r27 领先 815:440，r30 被反超 763:960）；
- 根因：`RL_TRAIN_MAP_MIX` 默认 `random:0.7,default:0.15,dual-lanes:0.075,forge:0.075`
  —— **breach / danger-close / desert 三张图从未进过训练分布**。

### best 选择键拆分（`eval_worker.selection_score`）

兑现 2026-09-05 条目承诺的改进方向：评估结果每场景新增 `map` 字段，选择键改为
**(分布内最弱场景下界, 分布内后手座合并下界, 分布内平均下界, 占点, 回报)**——
分布外静态图场景（`default_champion`）照常写 TB 与控制台（新增 `eval/ood_min_wilson_lb` 与
`ood_lb=` 日志字段），但**不参与 best 选择**。v3.0.2 的 `min_wilson_lb` 被 default OOD 崩塌主导，
训练期 best 挑中 10 万步断点（96 局 53:43）而非 1.4M 断点（累计 123:69）。
兼容性：旧结果 JSON 场景无 `map` 字段时全部按分布内处理；`train_map` 参数可切换分布视角
（静态图为主训时传 map_id）。全部场景都是分布外时退回旧行为。
新增 `tests/rl/test_v303_selection.py` 5 例锁定（含「default 下界 0% 不拖累选择键」的
v3.0.2 教训形式化）；`npm run test:rl` 28 项通过。

### 训练配方（启动器 `rl/test-output/launchers/run_train_v303.bat`）

- **起点**：v3.0.2 的 1.4M 断点（`rl/checkpoints/random/20260905-011908/..._1440000_steps.zip`）
  直接续训，**不再蒸馏**——「蒸馏冷启动 + 少量 PPO」的上限结论是探索死锁未修复时得出的，
  v3.0.2 打破死锁后的持续 PPO 尚未试过，且 1.4M 断点后对锚点胜率仍在 60-70% 走强。
  注意 sb3 resume 语义：`RL_TIMESTEPS` 是**新增**帧数（`learn` 时
  `total_timesteps += 断点 num_timesteps`，v2.8.0 即 400 万断点 + 200 万 → 600 万）。
- **地图混合补全**：`RL_TRAIN_MAP_MIX=random:0.5,breach:0.083,danger-close:0.083,
  default:0.083,desert:0.083,dual-lanes:0.083,forge:0.083`——随机图保持过半以守住
  random 第 1 的基本盘，6 张静态图全部入分布（`local_env` 按权重归一化，逐局抽取）。
  v2.7 的经验（混合训练 + 随机图为主）与 v2.6 的反例（纯随机图分布 → default 0:24
  灾难性遗忘）都支持这个方向。
- **锚点换血**：v2.7.0（固定 40% 出场）→ **v3.0.0**（全图 BT 第一、与 v3.0.2 同 155 动作
  空间，无需 54 动作映射），`RL_ANCHOR_PROB=0.20`——v3.0.1 已诊断「锚点固定出场且不参与
  PFSP 会把对锚点胜率钉死在 52%」，而 v2.7.0 早已被打穿（v3.0.2 验收 64%）。
- **超参沿用 v3.0.2 已验证值**：`RL_ENT_COEF=0.03`、lr 5e-5→1e-5 线性衰减（resume 时按
  本次进度起点约 3.9e-5）、target_kl 0.02、8 环境、评估 10 万步 × 96 局配对换座。
- **断点加密**：`RL_SAVE_FREQ` 20000→10000 次调用（8 环境 = 每 8 万帧一存，约 9 分钟），
  防 nvlddmkm 级驱动错误再吞掉几小时进度（v3.0.1 在 75 万步处被打断过）。
- **快照阶梯**：新目录 `rl/selfplay/random/v3.0.3`（按版本隔离；空阶梯初期自对弈局自动
  回退规则对手，首个快照在 4 万帧时落地）。锚点不参与 PFSP 优先级的机制不变。
- 预算：新增 356 万帧 ≈ 6.2 小时 @159 fps。
- **止损判据**：`explore/new_candidate_rate` 回落至 0.000%（死锁复发）或
  `explained_variance` 趋势性跌破 0.3 立即停跑。
- **交付判据（升级）**：训练期 best 只做初筛；交付断点取 best 与最后两个断点互打
  （`evaluate_cross` 随机图 96 局配对换座 + danger-close/default 各 48 局），再对
  champion v3.0.2 与 v2.7.0 做全 7 图 round_robin 验收——**danger-close 与 default
  分座位过 50% 才接替 champion**，避免再出现「random 图验收上位、全图榜单垫底」。

## 2026-09-07 · 作废模型归档：zip/断点/档案移入 deprecated/ 子目录

纯文件归档 + 引用同步，不改任何观测/动作/奖励语义与评分链路；归档文件全部保留未删：

- v2.1.4–v2.1.8 四个作废模型（v2.1.7 无交付文件，其续训产物即 v2.1.8）从主目录隐藏：
  模型 zip 移入 `rl/models/deprecated/`；训练断点目录 `20260826-151230`（v2.1.4）、
  `20260827-010723`（v2.1.5）、`20260827-044352`（v2.1.6）、`20260827-124430`（v2.1.7→v2.1.8）
  移入 `rl/checkpoints/deprecated/`（约 960MB）；单模型档案移入 `rl/docs/models/deprecated/`，
  档案内「文件」路径同步改。
- `MODELS_NOTES.md`：状态总表撤下作废行，新增「已作废模型（归档留底，勿部署、勿纳入评估）」
  小节（归档路径 + 档案链接 + 作废原因）；checkpoint 索引同步新路径；「新增模型时的固定模板」
  补充以后模型作废时的固定归档操作。
- 行为变化（预期内）：
  - `bots.ts`「添加 AI」模型列表只扫 `rl/models` 顶层，4 个作废模型不再出现在下拉框；
  - `round_robin.py` 自动发现同样只扫顶层，可发现模型 18→14，作废模型不再进入批量对战；
  - `deploy/deploy.py` 新增 `^rl/models/deprecated` 排除项，归档目录不上传服务器；
  - `generateRlLeaderboard.mjs` 显式排除作废版本（`RETIRED_VERSIONS` 由状态表 retired 条目
    派生）：模型注册表跳过（也不进「未参评」区），`matches.jsonl` 中作废模型对局整局
    不计分、跳过局数记入 `source.retiredMatchesDropped`；重算后评分榜/热力矩阵/单模型
    详情不再出现 v2.1.4–v2.1.8（模型行 18→14）。
- 历史对局数据不删改：作废模型的历史对局行保留在 `matches.jsonl`，仅在评分与展示端排除；
  新增 `tests/script/generateRlLeaderboard.test.ts` 3 例锁定「注册表跳过 + 对局过滤计数」。

## 2026-09-07 · evaluate_cross 每局明细落盘：事件流回放/战略曲线/动作日志/策略内部量

为后续离线评估模型弱点（部署构成、HQ 攻击节奏、占领行为、翻盘曲线等）提供数据基础，
不改任何观测/动作/奖励语义与既有评分链路：

- `matches.jsonl` 摘要行向后兼容扩展 6 字段：`endReason`（引擎 `result.reason`；
  Python 侧回合/动作上限记 `max_rounds_exceeded`/`max_actions_exceeded`）、`scores`（终局双方
  裁决分总分）、`actions`（双方动作数）、`durationSec`、`seed`（随机图种子）、`detailFile`。
  旧读取方（round_robin 断点计数、`generateRlLeaderboard.mjs`、评估控制台行数统计）对新增字段
  均容忍，历史记录不受影响。
- 每批次在 `rl/leaderboard/details/<seed_prefix-时间戳-pid>.jsonl` 落盘一局一行完整明细
  （`meta`/`summary`/`final`/`derived`/`timeline`/`actions`/`events`，schema 1）：
  - `events`：完整事件流回放。利用 worker 快照事件带单调 seq、默认 80 条尾巴的特性，
    Python 侧按 seq 增量合并（`EventCollector`），零协议改动拿到全量日志。
    引擎 seq 严格连续（`src/engine/events.ts`：`seq = events.length + 1`），合并时按
    seq 断档检测窗口滑落：单步新增超过尾巴容量导致事件永久丢失时，该局
    `meta.eventsIncomplete=true`、`meta.eventGaps` 列出缺失区间并在 stdout 告警，
    `derived` 同步按残缺数据对待（`timeline`/`final` 来自状态快照，不受影响）；
    不变量单测 `tests/rl/test_event_collector.py` 锁定合并去重与空洞检测；
  - `timeline`：每回合一帧战略快照（双方裁决分 7 分项/补给/HQ 血量/控制点/存活单位构成）；
  - `actions`：每步决策日志（动作/合法动作数/原始下标；v3.0 模型另记 `classify_action`
    意图与候选序号，验证候选维度选用率）；
  - `derived`：从事件流聚合的部署构成、击杀/损失（按兵种，取自阵亡方归属）、
    输出/承受伤害（unitId/HQ id 归属自 `game_start` 回放 payload）、经济收入、占领/偷取、
    首占回合、CCS 补给；
  - `final`：终局 `result`、引擎记分板（`headquartersDamage`/`unitsDestroyed`/
    `playersEliminated`/`actionPointsUsed`/`actionMerit`）、阵亡元信息、存活构成。
  每局结束立即追加落盘，跑批被中断时已完成对局的明细不丢（对应摘要行未写则成为
  孤立明细，可分析、不进评分）。
- 新 CLI：`--details-dir`（默认 `rl/leaderboard/details`）、`--no-details`、
  `--policy-stats`（每步额外一次策略前向，记录价值估计 `value` 与掩码后策略熵 `entropy`，
  跑批耗时约翻倍，默认关）。`round_robin.py` 增加同名开关透传（不动任何打印格式，
  评估控制台的输出解析不受影响）。
- 明细目录已纳入 git 管理（不在 .gitignore）；体积约 100-300KB/局。引擎战斗伤害带随机
  浮动，同种子每局也不完全可复现，明细数据按"单局唯一快照"使用而非可重放模拟。
- 详见 `rl/README.md`「每局明细数据（评估改进用）」。

## 2026-09-06 · 排行榜页新增评估控制台：网页启动/监控/停止 round_robin 跑批

不改观测/动作/奖励语义，也不改 `round_robin.py` 本身，只是给它加了一层 Web 管控：

- 新增 `src/api/rlEval.ts`（`server.ts` 注册为 `rlEvalRoutes`）：
  `GET /api/rl/eval/status`（批次进度、本次新增局数、输出尾、knownMaps；快照含命令行与
  本地路径，与写接口同样走 `authorizeControlRequest`）；
  `POST /api/rl/eval/start`（maps/models 子串过滤/games/jobs/salt/dryRun，参数校验后 spawn
  `rl/.venv` 的 python 跑 `round_robin.py`）；`POST /api/rl/eval/stop`（Windows 下
  `taskkill /T /F` 杀整棵进程树，否则 evaluate_cross 与 tsx worker 会残留）；
  `POST /api/rl/leaderboard/regenerate`（重跑 `script/generateRlLeaderboard.mjs`）。
  全部接口统一经 `authorizeControlRequest`（AUTO_CONTROL_TOKEN 或仅限本机请求），
  前端状态轮询同样携带令牌头。
- 跑批状态持久化到 `runtime/rl-eval-state.json`；服务器重启后 running 标记为 interrupted
  并提示同参数重跑断点续跑（固定 --salt 才会跳过已有局数）。跑批正常结束/失败后自动重算榜单。
- `/leaderboard.html` 改为页内页签：「模型榜单」（默认，原榜单内容）与「评估控制台」
  （`#console` 哈希直达）。控制台含地图/模型勾选、局数/并发/盐配置、dry-run 试跑、
  实时进度条与输出尾；跑批结束自动刷新页面榜单数据。跑批运行中榜单页签顶部显示
  迷你状态条、控制台页签带呼吸指示灯。依赖本机 `rl/.venv`，Docker 容器内不可用。
- 单元测试 `tests/api/rl-eval.test.ts`（13 例：状态快照、参数校验、进度解析、并发拒绝、停止、
  重启中断、控制令牌（含状态接口鉴权）、榜单重算、局数重计、幽灵 running 防护、关闭杀进程树；
  通过注入伪进程避免真实跑批）。

## 2026-09-06 · rl/ 目录重组：按职责拆分为 envs/、runners/、training/、evaluation/、docs/ 子目录

纯代码搬移与引用同步，**不改任何观测/动作/奖励语义**（`bots.ts` 路由规则不变，仅指向路径改为
`rl/runners/`），既有模型 zip、checkpoint 与 `rl/models/` 命名兼容性全部不受影响。

| 子目录 | 内容 |
|---|---|
| `rl/envs/` | `env.py`（当前 v3.0）与 `env_v100`–`env_v27` 历史快照 |
| `rl/runners/` | `run_model.py` 及各版本冻结运行器，`src/api/bots.ts` 按动作空间路由至此 |
| `rl/training/` | `train.py`、`distill.py`、`local_env.py` + `local-worker.ts`、`extractors.py`、`eval_worker.py` |
| `rl/evaluation/` | `evaluate_cross.py`、`round_robin.py` |
| `rl/docs/` | 本文件与 `MODELS_NOTES.md`（自 `rl/` 根迁入） |

**导入约定**（详见 `rl/README.md`「目录结构」「导入约定」两节）：子目录内模块仍用扁平名互导
（如 `from env_v22 import HexGameEnv`），每个可执行入口在文件头部把四个代码目录统一挂上 `sys.path`
（bootstrap 块，带 `if _p not in sys.path` 防重）；`python -m rl.training.train` 等包模式由
`try/except ImportError` 回退分支覆盖，回退路径必须写全（如 `rl.envs.env_v22`）。
子目录内脚本推导项目根需上溯**三级**（`Path(__file__).resolve().parent.parent.parent`）。
**新增入口脚本必须带上 bootstrap 块，否则扁平导入会失败。**

同步更新的外部引用：`src/api/bots.ts`（7 个 runner 路径）、`tests/rl/` 三个测试的导入路径、
`Dockerfile` 注释、`.dockerignore`（顺带补上此前遗漏的 `rl/distill`，与 `deploy/deploy.py` 排除列表对齐）、
`.gitignore`（移除已不存在的 `rl/test-v2/`）、`deploy/deploy.py`（排除项由 `rl/bridge`/`rl/shared`
改为 `rl/distill`）、根 `RELEASE_NOTES.md` 历史条目中的路径。

验证：`rl/` 全部 Python 文件编译通过；`pytest tests/rl` 15 项通过；`vitest` local-worker 7 项通过。

## 2026-09-05 · v3.0.2 验收与 champion 替换：1.4M 断点 192 局累计 123:69 超越 v2.7.0

150 万帧训练完整跑完，探索死锁修复被验证（`explore/new_candidate_rate` 0%→0.6%-1.5%、策略熵稳定 1.5-1.8 nats），
但 15 次训练期评估的 best 一直是 10 万步断点：综合键（最弱场景 Wilson 下界）被 default_champion 场景主导——
该场景 73%@10 万步 → 18%-35%（后期），先手座多次 0%（default 开局呈 0%↔94% 双稳态摆动），
后期对锚点 random_champion 60%-70% 的走强被掩盖。**交付 best ≠ 最强断点**，两断点互打验收：

| 受测断点 | 96 局总分 | 先手座 | 后手座 |
|---|---|---|---|
| 交付 best（10 万步） | 53:43（55.2%，下界 45.3%） | 64.6% | 45.8% |
| 1.4M 断点，批次一（`cross`，同 v3.0.0/v3.0.1 验收地图批） | **61:35**（63.5%，下界 53.6%） | 72.9% | 54.2% |
| 1.4M 断点，批次二（`cross2`，全新地图） | **62:34**（64.6%，下界 54.6%） | 79.2% | 50.0% |
| **1.4M 累计（192 局，`stats_v302_1400k_v270_random.jsonl`）** | **123:69**（64.1%，下界 **57.1%**） | 76.0%（下界 66.6%） | 52.1%（下界 42.2%） |

五代以来首次总分 Wilson 下界越过 50%（与 v2.7.0 当年晋级证据 66:30/58.9% 同级）；后手座点估计 52.1% 为历代首次
不输（v2.8.0 29.2%、v3.0.1 39.6%）；其后手座 96 局下界 42.2% 未过 50%，字面标准下待更大样本确认。

**决策**：交付 1.4M 断点 `rl/models/hex_ppo_v3.0.2_20260905_1.4M.zip`（已 `sanitize_delivery_zip`，
常数 lr 1e-5），**v3.0.2-1.4M 替换 v2.7.0 成为生产 champion**；v2.7.0 保留为上一代 champion 与 v3.0 自对弈锚点；
训练期 best 交付文件（10 万步）降级为中间产物勿部署。同批地图历史对照：v2.8.0 43:53 → v3.0.0 51:45 →
v3.0.1 49:47 → **v3.0.2-1.4M 61:35**。

**管线教训（v3.0.3 起改）**：评估场景含训练分布外（default）时，`min_wilson_lb` 选择键会被 OOD 崩塌主导，
系统性偏向训练早期断点。改进方向：候选断点交付前互打验收（本次 10 万步 53:43 vs 1.4M 累计 123:69），
或把选择键拆分为「random 场景下界」选 best、default 下界仅记录不参与选择。

## 2026-09-05 · v3.0.2 打破蒸馏探索死锁：155 动作空间实际退化为 54 动作

本版不改观测/动作/奖励语义（**无需新快照，`bots.ts` 路由不变**），只修训练配方与评估精度。

### 诊断（本版起因）

v3.0.1 中断后用离线探针 `rl/test-output/scripts/probe_action_dist.py` 检查动作分布，发现 v3.0 新增的候选**几乎从未被使用**：

| 断点 | move 候选 1-6 合法时选用率 | attack 候选 1-2 | deploy 候选 1 | 实测策略熵 |
|---|---|---|---|---|
| v3.0.1 蒸馏断点（PPO 前） | **0.00%** | 0.00% | 0.00% | 0.943 nats |
| v3.0.1 35 万步 best | 0.15%（候选 5/6 各 2 次） | 0.00% | 0.00% | 1.149 nats |
| v3.0.1 64 万步 | **0.00%** | 0.00% | 1.05%（1 次） | 0.854 nats |

平均合法动作 25-28 个（均匀分布熵应为 3.2-3.3 nats），实测熵只有其 1/3；且 64 万步比 35 万步**更低**，
训练在持续压缩策略。move 候选 1-6 每局合法约 1400 次、被选中 0-2 次。
**结论：155 动作空间在行为上退化回 54 动作**，v3.0 “去哪、打谁”的决策权没有兑现，
模型本质是 v2.7.0 的克隆——这解释了 v2.8/v3.0.0/v3.0.1 三代为何都只能与老师打平（43:53 / 51:45 / 49:47）。

**死锁机制**：蒸馏标签全部来自老师（54 动作经 `map_v27_action` 全落在候选 0），纯交叉熵把其余 101 个新动作
的 logit 反复下压；而 PPO 的策略梯度只对**采样到的**动作有信号，概率≈0 → 采样不到 → 无梯度 → 永远为 0。
`ent_coef=0.01` 的熵正则量级拉不动 12 轮克隆形成的 logit 差距。

### 同期补测：原 best 选择键挑错了断点

96 局随机图同种子配对换座（`--seed-prefix cross`，与 v3.0.0 验收同一批地图）对 v2.7.0：

| 断点 | 总分 | 先手座 | 后手座 |
|---|---|---|---|
| 35 万步（原 best） | 49:47（51.0%，Wilson 下界 41.2%） | 30/48 = 62.5% | 19/48 = **39.6%** |
| 48 万步 | 50:46（52.1%） | 26/48 = 54.2% | 24/48 = **50.0%** |

总分在噪声内相同，但后手座差 10pt（48 万步是三代最好的后手表现：v2.8.0 仅 29.2%、v3.0.0 为 47.9%）。
原选择键挑中 350k 是因为那次 `default_champion` 恰好抽到 73%，而不是它更强。

### 四处修复

- **掩码标签平滑**（`rl/training/distill.py`，`--label-smoothing` 默认 **0.15**）：目标分布 = 0.85·老师动作 + 0.15·合法动作上的均匀分布，
  新候选在 PPO 起点就保留可采样概率质量；蒸馏轮数 12→8 弱化克隆强度。
  ⚠️ **不能**用 `F.cross_entropy(..., label_smoothing=eps)`：它把 eps 均分给全部 155 类（包含被
  `masked_fill(-1e9)` 的非法类），`log(≈0)` 量级的项会让 loss 直接爆炸。必须在合法集内手工构造目标分布，
  并用 `torch.where` 把非法位归零，避免 0×(-1e9) 参与求和。
- **探索监控**（`rl/training/train.py` 新增 `ActionDiversityCallback`）：每 `RL_EXPLORE_LOG_EVERY`（默认 20000）帧把
  `explore/new_candidate_rate`、`explore/{move,attack,deploy}_new_rate`、`explore/legal_actions_mean` 写入 TB 并打印。
  数据取自 `collect_rollouts` 局部变量（sb3 在 `env.step` 之后、`on_step` 之前调 `update_locals`，
  因此 `actions` 与 `action_masks` 严格配对）。持续为 0 即可立即止损，不必等训练结束。
- **评估降噪**：`RL_EVAL_FREQ` 5 万→**10 万步**、`RL_EVAL_EPISODES` 48→**96 局**。总开销不变（同样每步 0.96 局），
  单次决策噪声减半（48 局胜率标准差约 ±23pt）。
- **best 选择键加入后手座下界**（`rl/training/eval_worker.py`）：`play_scenario` 新增分座位记账，选择键由四元组改为
  **(最弱场景下界, 后手座合并下界, 平均下界, 占点, 回报)**。针对上表 350k/480k 的反例。
- **熵系数**：v3.0.2 配方用 `RL_ENT_COEF=0.03`（原 0.01）。**默认值未改**，由启动脚本显式设定，避免污染其他训练线。

`env.py` 新增公共函数 `classify_action(index) -> (意图, 候选序号)`，供训练回调与离线探针共用（消除重复实现）。

### 冒烟测试暴露的隐蔽 bug：`RL_ENT_COEF` 对续训一直是死变量

改完标签平滑后跑冒烟（4096 帧、2 环境）发现启动日志里没有 ent_coef，追查确认：

- `distill.py` 建 `MaskablePPO` 时没传 `ent_coef`，断点里存的是 sb3 默认值 **0.0**（实测 v3.0.0/v3.0.1 两个蒸馏断点均为 0.0）；
- `train.py` 续训走 `MaskablePPO.load(..., custom_objects={...})`，而当时 `custom_objects` 只含 `n_steps`/`batch_size`/`target_kl`；
- sb3 的 `load` 以断点保存值为准，只有 `custom_objects` 里的项会被覆盖 → **`RL_ENT_COEF` 从未生效**。

后果：v3.0.0/v3.0.1 整个 PPO 阶段**零熵正则**。这正是策略熵从 0.94 单调压到 0.78、
新候选概率质量从 5.5%（35 万步）掉到 1.4%（64 万步）的直接原因——没有任何力量抵抗策略收缩，
蒸馏的克隆尖峰只会被越压越尖。同一 bug 也让 `RL_GAMMA`/`RL_CLIP_RANGE`/`RL_N_EPOCHS` 对续训无效。

修复：新增 `train.resume_custom_objects(...)` 纯函数，把 7 个环境变量驱动的超参统一在 load 时覆盖；
`distill.py` 新增 `--ent-coef`（默认 0.01）让断点自洽。验证：修复前后各跑一次冒烟，
产出断点的 `ent_coef` 分别为 **0.0 → 0.03**。

### 验证结果

- **标签平滑生效**（离线探针，3 局/模型，读数为新候选概率质量）：
  v3.0.1 蒸馏（eps=0，12 轮）**0.34%** → v3.0.2 蒸馏（eps=0.15，8 轮）**11.52%**（34 倍），落在预期 10%-15%；
  策略熵 0.867 → 1.612 nats。蒸馏验证集动作准确率 67.4%（v3.0.1 为 68.3%，克隆强度按预期略降），
  价值头保留集 RMSE 1.63 vs 回报 std 6.10（闸门通过）。
- **死锁已打破**（训练冒烟，4096 帧 × 2 环境）：`explore/new_candidate_rate` 由 v3.0.1 的 0.00%
  变为 move 0.68% / attack 0.63% / deploy 0.72%，新候选终于被采样到，PPO 才拿得到它们的梯度。
- **验证标签平滑要看概率质量而不是动作分布**：确定性 argmax 下即使新候选已有 11.5% 概率也照样选候选 0
  （11.52% 分摊在 101 个新动作上，单个约 0.6%），只看动作分布会误判为“没改善”；
  探针因此新增「新候选概率质量均值」读数。
- 测试：`npm run test:rl` **15 项全通过**（新增 8 项）；`npm run build` 通过；`npm test` 379 项通过
  （`tests/skill/ai-player.test.ts` 一次 5s 超时为并行跑 build 时的 CPU 竞争，单独复测 19 项全通过）。

训练命令：`rl/test-output/launchers/run_train_v302.bat`（复用 v2.7 老师数据 npz → 蒸馏 8 轮 eps=0.15 → PPO 150 万帧，
锚点 v2.7.0，约 2.6 小时）。**止损判据**：开跑 10 分钟内 `explore/new_candidate_rate` 仍为 0.000% 则停掉调大参数。

## 2026-09-04 · v3.0.1 训练中断（GPU 驱动错误）+ 35 万步 best 验收：49:47 与 v2.7.0 打平，不替换 champion

**中断**：`run_train_v301.bat`（从蒸馏断点续训 300 万帧）停在 **749,568 步（25%）**，日志末次写入 15:48:31，
无 Traceback、无 worker 退出、无 OOM、无 eval skipped；系统日志 **15:48:34** 出现 `nvlddmkm` Event 153
（Level=Error，`\Device\Video3`，`Error occurred on GPUID: 100`），是当天唯一一条显卡事件，
且全天无 Kernel-Power 事件（排除睡眠/断电/重启）。训练跑在 `device=cuda`（torch 2.11.0+cu128），
判定为 GPU 驱动瞬时错误使 CUDA context 失效、进程被硬杀。事后 `nvidia-smi` 正常（RTX 3060 Ti，驱动 610.88，44°C，无 ECC 错误）。

**v3.0.1 的核心目标已验证达成：克隆策略不再崩溃。** 75 万步内 `explained_variance` 0.50-0.89（前 5 万步 0.5-0.7 爬升）无趋势性下跌、
`ep_rew_mean` 起步 14.0、中段最低 5.98、收于 10.9、`approx_kl` 0.005-0.027（峰值仍低于 sb3 的 1.5×target=0.03 触发线，**target_kl=0.02 一次都没触发**）、`clip_fraction` 0.03-0.13；
对锚点 v2.7.0 的 `random_champion` 胜率在 40%-60% 震荡（均值约 52%）且无趋势性下跌。
对比 v3.0.0：最弱场景 Wilson 下界 50%@5 万步 → 0%@105 万步（平均胜率 74%→11%）。
「价值头在未缩放回报上训练 + Huber + 初始 lr 降到 5e-5」这一组合有效。

**但没有趋势性上升**：best 为 **35 万步**断点（min_wilson_lb=46%、mean_win_rate=67%：random_rule 69% /
random_champion 60% / default_champion 73%），其后 8 次评估（40 万→70 万步）无一超越。

- **验收（96 局随机图配对换座，`--seed-prefix` 与 v3.0.0 相同故为同图配对，对 v2.7.0）**：**49:47**（51.0%，Wilson 下界 41.2%）。
  先手座 30/48（62.5%），**后手座 19/48（39.6%）**——v3.0.0 为 58.3% / 47.9%，座位不对称回升。
  受测断点先用 `sanitize_delivery_zip` 清掉 lr 调度闭包（所有 checkpoint 都带该闭包，直接跨机加载有段错误风险）。
- **训练期异步评估的精度校准**：350k 那次 `random_champion` 报 60%（48 局），96 局实测 51%，差距落在 48 局 ±23pt 抽样噪声内。
  说明 best 选择键（最弱场景 Wilson 下界）目前由 `default_champion` 的噪声主导——本轮 14 次评估中它的 48 局胜率出现过 27%~79%。
  要提高 best 选择质量应把单场景局数提到 96（或频率放宽到 10 万步、局数翻倍，总开销不变）。**本轮未改动任何配置。**
- **决策**：v2.7.0 继续作为 champion；**不续训到 300 万步**——v3.0.0 跑满 300 万步 best 停在 5 万步、
  v3.0.1 跑到 75 万步 best 停在 35 万步且其后无超越，两代独立证据表明「蒸馏冷启动 + 少量 PPO」就是当前配方的产出上限。
  v3.0 基础设施全部保留为净收益：不再崩溃、159 fps、约 40 分钟训练 + 蒸馏即打平 v2.7.0 的 400 万步（约 7 小时）。
- **产物**：`rl/checkpoints/random/20260904-143009/`（16/32/48/64 万步断点 + `best/best_model.zip`=35 万步）、
  `rl/selfplay/random/v3.0.1/`（快照至 72 万步）、TB `rl/tb/ppo_random_20260904-143009_resume_0`、
  验收日志 `rl/test-output/logs/eval_v301_v270_96.log` 与 `stats_v301_v270_random.jsonl`、
  已清洗受测断点 `rl/test-output/models/hex_ppo_v3.0.1_20260904_random_selfplay_350000_best.zip`。
  **交付模型未生成**（`train.py` 在训练正常结束时才复制 best 并清洗）。
- **下一步方向（未执行）**：架构已不是瓶颈，瓶颈在对手生态与评估精度——锚点 v2.7.0 固定占自对弈局 40%
  且不参与 PFSP 优先级，智能体对其胜率被钉在约 52%。

## 2026-09-04 · v3.0.0 验收 + v3.0.1 价值头尺度修复

**验收（96 局随机图配对换座，对 v2.7.0）**：**51:45**（53.1%，95% CI [43.2%, 62.8%]）。
先手座 28:20（58.3%），**后手座 23:25（47.9%）**——v2.8 后手座只有 29.2%，这一代把双座位不对称基本抹平。
总体属统计上的平手（下界未过 50%），但配方本身有效：交付的 best 是 **5 万步断点**，
也就是「蒸馏冷启动 + 极少量 PPO」，说明蒸馏出来的策略已经和上一代冠军持平。

**训练过程暴露一个自身缺陷**：对锚点的最弱场景 Wilson 下界从 5 万步的 50% 一路跌到 105 万步的 0%
（平均胜率 74% → 11%），到 285 万步才爬回 69%，全程没有超过起点。根因是 `distill.py` 把价值目标
除以了回报标准差：交付断点的价值头实测 std(V)/std(return) = **0.16**（≈ 1/6.1）、平均偏差 −2.56、
RMSE 5.53（回报 std 仅 5.78，等于价值头几乎无信息）。PPO 首轮 GAE 因此拿到系统性错误的优势估计，
把克隆策略直接打散，之后两百万帧都在重新学。

- **v3.0.1 修复**：价值头改在【未缩放】回报上训练（与 PPO 的 GAE 同尺度），损失从 MSE 改 Huber
  保证大幅值下的数值稳定；`distill.py train` 结束时打印保留集价值 RMSE 与回报 std 作为闸门。
  修复后同数据 std(V)/std(return) 由 0.16 升到 0.85、平均偏差 −2.56 → −0.91。
- **v3.0.1 配方**：PPO 阶段初始学习率 2e-4 → **5e-5**（v3.0.0 用 2e-4 仍在前期退化），
  启动器 `rl/test-output/launchers/run_train_v301.bat`。
- v2.7.0 暂时仍是推荐模型；v3.0.0 与 v2.7.0 在同一水平，等 v3.0.1 训练完再决定是否替换 champion。
- 新增 `tests/rl/test_env_v300.py`（pytest，`npm run test:rl`）：动作空间尺寸、54→155 映射的单射性与
  槽位对应、掩码与观测里候选有效位逐项一致、300 步随机合法回放零非法动作、移动候选互不重复且均可达。

## 2026-09-03 · v3.0.0 分层动作空间 + 结构化编码器 + 蒸馏冷启动（观测/动作/奖励全部变更）

v2.8 验收证明同一观测/动作空间下再堆步数已无收益；v3.0 改掉三个天花板。所有 v2.x 模型经冻结快照继续可玩。

- **分层动作空间 `Discrete(155)`**：每个单位槽 12 个动作 = 7 个移动候选（0 = 旧的趋近目标格，1-6 = 沿六个方向可达的最远格）
  + 3 个攻击候选（0 = 旧启发式，1 = 血量最低，2 = 攻击最高）+ 治疗 + 特殊；部署每兵种 2 个落点（0 = 旧的贴近敌方总部，1 = 贴近最近无主据点）。
  重复候选留空，掩码保证每个下标都是真正不同的选择。策略首次拿到“去哪、打谁”的决策权。
- **候选可观测**：观测 6205 → **6715 维**，尾部追加 510 维候选描述（移动：有效位/坐标/到无主据点距离；攻击：有效位/血量比/攻击力/是否总部；部署：有效位/坐标），
  动作下标在观测里有落点。前 6205 维与 v2.7 逐位相同。
- **结构化编码器** `rl/training/extractors.py`：`RL_EXTRACTOR=hex_transformer`（默认）把 331 格切成 token（18 特征 + 位置嵌入），
  小 Transformer（`RL_TF_LAYERS` 默认 1、`RL_TF_DIM` 默认 64）带 padding 掩码编码后 mean+max 池化，与标量特征 MLP 拼接成 512 维给策略头；
  actor/critic 共享。`RL_EXTRACTOR=mlp` 保留 v2.4 纯 MLP 供同条件对比。8 环境实测 1 层 145 fps、2 层 104 fps（v2.8 MLP 为 300）。
- **奖励重配**：胜负 ±1 → **±5**（`RL_REWARD_WIN`），塑形整体 ×0.5（`RL_REWARD_SHAPING_SCALE`），删除 deploy +0.12 / attack +0.05 固定加分
  （`RL_REWARD_*_BONUS` 默认 0）。v2.x 单局塑形累计 15-18 而胜负只有 ±1，终局信号被淹没。
- **蒸馏冷启动** `rl/training/distill.py`：`collect` 让 v2.7.0 老师在 v3.0 环境里对打（70% 自对弈 / 30% 规则，15% 动作采样），
  老师的 54 动作经 `env.map_v27_action` 一一映射到 v3.0 同槽位候选 0；`train` 用掩码交叉熵 + 回报 MSE 训练出 sb3 断点，
  `train.py` 用 `RL_LOAD_MODEL` 直接续训。冒烟 2304 样本 3 轮验证集准确率 61%。
- **老师/锚点兼容**：v3.0 环境的自对弈对手支持 54 动作模型（观测走 `env_v27` 冻结编码，动作经映射），
  `champion_model_path` 默认锚点改为最新 v2.7 模型；续训默认不再锚定自身（`RL_ANCHOR_FROM_LOAD=1` 恢复）。
- **版本快照分流**：v2.7/v2.8 冻结为 `env_v27.py` / `run_model_v27.py`；`bots.ts` 155 动作 → `run_model.py`（v3.0），
  54 动作按版本五代分流（≥v2.7 → `run_model_v27.py`）；`evaluate_cross.py` 同步（155 → 当前环境，54/6205 → env_v27）。
  `tests/api/bots.test.ts` 已更新。
- 修复：续训时 sb3 `load` 不恢复 `verbose`，导致所有 resume 日志缺少 rollout/train 表；现显式置 1。
- 训练命令：`rl/test-output/launchers/run_train_v300.bat`（collect 400 局 → 蒸馏 8 轮 → PPO 300 万帧，锚点 v2.7.0）。
  验收沿用 96 局配对换座 + Wilson 下界，分座位下界为硬门槛（v2.8 后手座仅 29%）。

## 2026-09-03 · v2.8.0 验收：管线目标达成，棋力未超 v2.7.0（不推荐替换 champion）

- **训练**：从 v2.7.0 400 万步断点续训 200 万步（`run_train_v280_resume.bat`），稳态 300 fps（v2.7.1 为 42），
  后台评估 40 次零跳过，approx_kl 被 target_kl 压在 0.02 附近。交付 best 为 465 万步断点。
- **验收**：随机图 96 局配对换座对 v2.7.0 **43:53**（44.8%，Wilson 下界 35.2%）；先手座 29:19、后手座 14:34。
  训练期对 v2.7.0 锚点的胜率整段在 50%-60% 区间震荡，没有趋势性上升。
- **结论**：v2.8 的 5 倍吞吐、稳定性和评估协议改进全部保留为后续版本的基础设施，
  但同一观测/动作空间下再堆步数已无收益，印证“动作空间被规则写死、MLP 浪费棋盘结构”才是天花板。
  后手座 29% 的胜率也说明双座位能力仍不对称。下一步进入 v3.0：分层动作空间 + 结构化编码器 + 蒸馏冷启动。
- v2.7.0 继续作为推荐模型；v2.8.0 模型文件保留用于排行榜对照。

## 2026-09-03 · v2.8.0 训练管线加速与稳定性（观测/动作/奖励语义不变）

v2.7.1 续训（400 万→494 万步）对锚点 v2.7.0 胜率始终 43% 左右，同配方已到平台期；
本版不改模型语义（v2.7 断点可直接续训、`run_model.py`/`bots.ts` 路由不变），只修训练管线。

- **评估搬出主进程**：新增 `rl/training/eval_worker.py`，`train.py` 默认 `RL_EVAL_MODE=async` 每 5 万步把当前策略存临时 zip，
  由后台子进程跑 3 个场景 × 48 局配对换座（约 2 分 15 秒），训练不再停下等评估；上一次未完时跳过并记日志。
  v2.7.1 主进程每 1 万步串行 120 局，fps 从 98 掉到稳态 42。`RL_EVAL_MODE=inline` 保留旧行为。
- **best 断点改按 Wilson 下界选**：选择键为 (最弱场景 95% Wilson 下界, 平均下界, 占点, 回报)，
  替代原始最小胜率。v2.7.1 的 `default_champion` 40 局胜率标准差 23.5 个百分点，按原始胜率选 best 基本是在选噪声峰。
- **引擎往返减半**：`local_env.py` 缓存 `reset`/`apply` 回传的快照，`_get_state` 命中缓存不再发 `state` 命令
  （此前每步 3.3 次 apply + 4.3 次 state，全部 state 为冗余；1500 步 5933 次缓存读取与 worker 真值零不一致）。
  `local-worker.ts` 的 `reset` 新增 `eventTail` 参数，训练环境传 0 省掉事件序列化；快照改为单次 `structuredClone`。
  评估工具与 v2.5 快照环境仍走默认 80 条事件尾部，行为不变。
- **编码器索引化**：`_encode_state` 对 331 格的据点/单位/总部匹配从线性扫描改为字典（保留“取第一个匹配”语义），
  3000 个真实 (状态, 座位) 对逐位比对与旧实现相同、合法动作表相同；单次编码 0.57ms → 0.22ms。
- **并行与线程**：`RL_NUM_ENVS` 默认 4→8；子进程 `torch.set_num_threads(1)`。
  本机（6 物理核）含锚点推理的实测：4 环境 170 fps、8 环境 238 fps；对比 v2.7.1 稳态 42 fps 约 5 倍。
- **PPO 稳定性**：默认 `RL_N_STEPS` 256→512、`RL_BATCH_SIZE` 64→256，新增 `RL_TARGET_KL`（默认 0.02，`off` 关闭）。
  v2.7.1 日志 approx_kl 常驻 0.02-0.03、clip_fraction 0.16-0.20，与历代“后期震荡、终点退化”一致。
  续训时三者经 `custom_objects` 覆盖断点内的旧值（sb3 在 load 时按新 n_steps 重建 rollout buffer）。
- **自对弈采样改 PFSP**：快照阶梯按“智能体对该快照的胜率”加权 (1−胜率)²（拉普拉斯平滑，未交手按 0.5），
  输得多的对手抽得更频繁；替代 v2.6 的近期加权（共同适应）与 v2.7 的均匀采样（已打穿的旧快照白占样本）。
  每个环境子进程各自记账，锚点固定出场不参与优先级。
- **对手随机采样**：新增 `RL_OPPONENT_STOCHASTIC_PROB`（默认 30%），该比例的模型对手局按策略分布采样动作而非贪心，
  避免智能体只学会针对一条确定性走法。评估对手仍全部确定性，与历史可比。
- 单元测试：`tests/rl/local-worker.test.ts` 新增 `eventTail` 用例；`evaluate_cross.py` 对 v2.7/v2.5 模型互打复测正常。
- 训练命令见 `rl/test-output/launchers/run_train_v280_resume.bat`（从 v2.7.0 400 万步断点续训 200 万步，锚点 v2.7.0）。

## 2026-09-02 · 批量对战与排行榜系统

- **新增 `rl/evaluation/round_robin.py`**：自动发现全部 15 个可对战模型（排除 v1.0.0 的 512 动作格式），
  两两 × 全地图（random + 6 张标准双人图）批量对战；以 `evaluate_cross.py --swap-sides` 子进程运行，
  配对换座协议不变。支持断点续跑（按 对×图 统计已有局数，补差取偶）、`--jobs` 并行、
  随机图 `--salt` 保证重跑出新图；结果累积写入 `rl/leaderboard/matches.jsonl`。
- **新增 `script/generateRlLeaderboard.mjs`**（`npm run rl-leaderboard`，已并入 `stats-all`）：
  从 JSONL 生成 `public/data/rl-leaderboard.json`。评分为 Bradley-Terry MLE（MM 迭代、平局记 0.5、
  已交手对附加虚拟平局先验），Elo 映射 `1500 + 400/ln10 × ln p`；95% CI 用按（对,图）分层 bootstrap
  （固定种子可复现）；小样本附 Wilson 下界。全局与分图榜单独立计算；先手/后手仅展示统计，不进评分。
- **新增 `/leaderboard.html` 排行榜页面**：KPI 总览、可排序主表（评分±CI、胜-负-平、Wilson、
  分座位、状态标签）、地图筛选、16×16 对位热力矩阵、单模型详情与方法论说明；
  含未参评模型（2 个 v1.0.0）与 v2.0.0 player_b 失真标注。全站 page-nav 加入入口链接。
- 不改变训练环境与模型语义；既有 `evaluate_cross.py` 未修改，仅被编排调用。

## 2026-09-01 · v2.7.0

- **可观测性修复**：观测新增 12 个稳定单位槽（槽位、类型、位置、状态与能力）以及完整兵种、经济、裁决规则参数，5974 → 6205 维；解决动作索引与棋子身份脱钩、随机规则不可见的问题。
- **训练地图混合**：随机图训练默认混入 `default`、`dual-lanes`、`forge`，通过 `RL_TRAIN_MAP_MIX` 可配置，降低静态地图灾难性遗忘。
- **自对弈采样**：默认自对弈 70%，锚点出场率 40%；历史快照扩大到 16 个并均匀采样，避免近期快照共同适应导致策略漂移。
- **配对评估**：训练评估固定种子、强制双座位配对，并按最弱场景优先选择 best checkpoint；同时评估随机规则、随机 champion、default champion。
- **兼容性**：v2.6 的 5974 维模型改由 `env_v26.py` / `run_model_v26.py` 冻结快照运行；v2.7 使用当前 `env.py` / `run_model.py`。
- **训练与验收结果**：400 万帧训练完成，交付 395 万帧 best；对 v2.4.0 的随机图 96 局配对换座为 66:30（95% Wilson 下界 58.9%），default 24:0、forge 19:5、dual-lanes 14:10，正式取代 v2.4.0 成为推荐模型。

## 2026-08-31 · v2.6.0

- **观测回退 5974 维**：v2.5 的对手动作历史扩展经真换边 24 局复测确认无提升（9:15 败于 v2.4.0），
  `env.py` 观测回退到 v2.3/v2.4 的 5974 维编码；6024 维的 v2.5 环境固化为不可变快照 `env_v25.py`。
- **对手生态加压**（针对“棋力上限受限于对手生态”的判断）：
  - 自对弈比例默认 60%→**85%**（`RL_SELF_PLAY_PROB`），留 15% 规则对手仅防评估退化；
  - 快照采样从均匀改为**近期加权**（按保存时间几何递增权重），对手强度紧跟当前策略；
  - 锚点不再混入候选池均匀抽，改为自对弈局中按 `RL_ANCHOR_PROB`（默认 15%）固定出场，
    训练早期无快照时锚点直接当老师。
- 配套建议：步数 200 万→400 万（v2.4.0 的评估峰值在 196 万步后期，大网络未收敛到头）；
  锚点选上一代最强模型（v2.4.0）。
- **静态地图维持纯验证集**：明确不混入训练分布（用户决策，v2.5.0 轮再次确认）。
- 版本快照分流：新增 `run_model_v25.py`；`bots.ts` 54 动作四代路由（≥v2.6 → run_model.py，
  v2.5 → run_model_v25.py，v2.3/v2.4 → run_model_v24.py，其余 → run_model_v22.py）；
  `evaluate_cross.py` 按观测维度路由（5974→当前环境，6024→env_v25，3922→env_v22）。
- 动作/奖励语义不变；5974 维断点（v2.3/v2.4）理论上可加载进本环境，但对手生态不同，续训建议从零开始。

## 2026-08-31 · 评估工具修复（不升模型版本）

- **修复 `evaluate_cross.py` 的 `--swap-sides` 座位 bug**：第 2 局换边后重建控制器时固定取初始名字，
  第 3 局起座位不再往返（model-a 永远坐 player_b）。**历史上所有换边多局互打成绩全部作废**
  （包括历代记录的 7:1/6:2/5:3），需重测才能引用。
- 评估工具升级：逐局分座位统计输出；`--stats-file` 把每局结果追加到 JSONL，
  同模型对同地图的记录跨运行累计合并（大样本验收用）。
- 不改变训练环境语义：训练侧座位由 `local_env.reset` 每局独立 50/50 随机（先手/后手经验均等），
  与此 bug 无关，无需重训既有模型。
- 修复后真换边复测（各 24 局）：随机图 v2.4.0 15:9 胜 v2.5.0（先手座 10:2、后手座 5:7）；
  default v2.5.0 对 v2.2.0 先手 0:12、后手 9 胜 2 负 1 平——先手崩是随机图世代模型的系统性弱点。

## 2026-08-30 · v2.5.0

- **对手动作历史**：观测尾部追加 50 维（5974→6024）——对手上一回合的动作：
  6 个槽位 × 8 维（类型 one-hot + 目标位置/10 + 强度归一化）+ 2 维汇总（动作数、总伤害）。
  此前模型只能从棋盘状态反推对手刚做了什么，反应式决策缺少直接信号。
- 数据源：从对局事件日志（`state.events`）解析，回合边界取最近一条 previousOwner == 己方的
  turn_end；REST 响应与本地训练 worker 同源。`local-worker.ts` 快照从丢弃事件改为携带最近 80 条。
- 编码只依赖 `self.owner/self.opponent`，相对视角编码在换座/自对弈对手场景自动生效；
  动作/奖励语义不变。观测维度变化，与旧断点不兼容，必须从零训练。
- **版本快照分流**：旧 `env.py`（5974 维）固化为不可变快照 `rl/envs/env_v24.py`，
  新 `rl/runners/run_model_v24.py` 承载全部 v2.3.x/v2.4.x 模型；`bots.ts` 的 54 动作三代路由：
  ≥ v2.5 → `run_model.py`（6024 维），v2.3/v2.4 → `run_model_v24.py`，其余 → `run_model_v22.py`。
  `evaluate_cross.py` 按观测维度路由编码器：6024→env、5974→env_v24、3922→env_v22。
- 自对弈候选对手按观测维度自适应编码（5974 维锚点如 v2.4.0 走 env_v24 快照）；
  快照目录改按模型版本隔离（`rl/selfplay/<地图>/<版本>`），旧世代快照不再混入新阶梯。

## 2026-08-30 · 编码容错（不升模型版本）

- **修复中文 Windows 代码页导致的训练崩溃**：v2.4.0 首训在约 3 分钟处因 `UnicodeDecodeError` 整链死亡——
  从代码页 936 的 cmd 窗口启动时，GBK 编码传染子进程链，`local_env.py` 按 UTF-8 读引擎 worker 输出直接崩溃。
- `local_env.py` / `evaluate_cross.py` 的 worker 管道解码加 `errors="replace"` 容错；
  启动器脚本固化 `chcp 65001` + `PYTHONUTF8=1` 从源头消除。
- 不改变训练环境语义；历史训练未触发是因为启动终端恰为 UTF-8 代码页。

## 2026-08-30 · v2.4.0

- **网络容量升级**：`RL_NET_WIDTH`（默认 256）参数化策略/价值网络宽度（此前固定默认 64）；
  5974 维观测压进 64 宽是最大信息瓶颈，256×256 参数量约 320 万（原 77.7 万）。
- 仅对从零训练生效；续训以模型内保存的 `policy_kwargs` 为准（sb3 加载校验，架构不一致直接报错）。
  因此 256 网络与 64 网络断点互不兼容，必须从零训练。
- 推荐配套：大网络配更大缓冲（`RL_N_STEPS=512`、`RL_BATCH_SIZE=256`，并行下每轮回调 2048 帧），
  快照频率相应调密（`RL_SNAPSHOT_FREQ=10` 次回调 ≈ 每 2 万帧）。
- 观测/动作/奖励语义不变；服务端路由无变化（文件名版本 ≥ v2.3 → run_model.py）。

## 2026-08-30 · 交付清洗（不升模型版本）

- **交付 zip 清洗**：启用学习率衰减后，`model.save` 会把 lr 调度闭包经 cloudpickle 序列化进 zip，
  该闭包在异构机器上反序列化直接段错误（v2.3.3 部署时服务器 load 即 SIGSEGV，本地正常；
  用 `custom_objects` 跳过 lr 反序列化可加载，证明根因即此）。
- `train.py` 新增 `sanitize_delivery_zip`：交付前把 `learning_rate` 改为常数、移除 `lr_schedule` 字段；
  推理只需策略权重，续训时 `load(learning_rate=schedule)` 会重新注入调度，不影响任何训练能力。
- 已对 `hex_ppo_v2.3.3_20260830_770K.zip` 补做清洗并重新部署，服务器加载通过。

## 2026-08-29 · v2.3.3

- **学习率线性衰减**：从 `RL_LEARNING_RATE`（默认 3e-4）线性降到 `RL_LR_END`（默认 3e-5），治后期胜率震荡；
  续训时经 `MaskablePPO.load(learning_rate=schedule)` 覆盖，进度按本次 learn 的总步数计。
- **锚点对手**：`RL_ANCHOR_MODEL` 指定的强基准模型常驻自对弈候选池（与最近 8 个快照一起均匀抽样），
  防策略漂移退化；未显式指定时续训默认用被续训的模型自身。
- 快照阶梯与裁剪改为**按保存时间排序**：续训时新快照的步数计数器可能低于旧快照，按步数排序会导致阶梯错位、裁剪倒挂。
- 不改变观测/动作/奖励语义，v2.3.x 断点可续训。

## 2026-08-29 · v2.3.2

- **自对弈快照阶梯对手**：随机地图训练默认 60% 局（`RL_SELF_PLAY_PROB`）的对手从自己历史策略快照中随机抽一个（最近 8 个），
  对手强度随训练提升，解决只会打弱规则对手、遇上强模型对手就崩的瓶颈（v2.3.1 对规则 8:2 但对 v2.2.0 0:8）。
- `train.py` 新增 `SnapshotCallback`：每 `RL_SNAPSHOT_FREQ` 次回调（默认 5000，并行下 1 次 = N 帧）原子写入一个快照，
  只保留最近 `RL_SNAPSHOT_KEEP`（默认 20）个；目录 `RL_SNAPSHOT_DIR`（默认 `rl/selfplay/<地图>`，已入 gitignore）。
- 训练初期无快照时自动用规则对手；快照加载/行动失败时当局降级为 mixed 规则，不会中断训练。
- 评估环境仍只用规则对手（衡量绝对强度的标尺不变）；不改变观测/动作/奖励语义，v2.3.x 断点可续训。

## 2026-08-29 · 评估工具（不升模型版本）

- `evaluate_cross.py` 按模型观测维度路由编码 helper：54 动作不再一律用当前 `env.py`，
  5974 维 → `env.py`（v2.3，支持随机地图），3922 维 → `env_v22.py`（v2.1/v2.2 快照），38 动作维持 `env_v200.py`。
  此前 v2.2.x 模型对上 v2.3.x 模型会因观测形状不匹配直接报错。
- 仅工具变更，不改变训练环境语义，模型版本不升；v2.2 helper 在随机地图上属分布外（编码只覆盖半径 8 的格、归一化常数为静态图数值），观察到的正是旧模型的退化量。

## 2026-08-29 · v2.3.1

- **并行训练**：`RL_NUM_ENVS`（默认 4）用 `SubprocVecEnv` 并行多个训练环境，每个环境一个独立的
tsx 引擎 worker 进程，样本吞吐（此前唯一瓶颈）成倍提升；GPU 负责 PPO 更新。单环境自动退回 `DummyVecEnv`，行为同构。
- 子进程适配：对手模型不再在主进程加载后传对象（对象不可跨进程序列化），改为传路径、由子进程内懒加载；
  `env.py`/`local_env.py` 新增 `opponent_model_path` 参数，`opponent_model` 对象入参仍兼容。
- 动作掩码经 `env_method("action_masks")` 从各子环境收集（sb3 原生支持），向量化训练环境不再包 `ActionMasker`；
  评估环境仍为单环境，行为不变。
- 不改变观测/动作/奖励语义；v2.3.0 的 checkpoint 可直接续训。

## 2026-08-29 · v2.3.0

- **训练环境接入对称随机地图**（依赖游戏侧 3.4.1 的随机地图生成器）：`RL_MAP_ID=random` 即可训练，
  每局由引擎现生成一张标准模式对称随机图（地形/复活点/据点/回合数/行动点/兵种数值/经济与总部全部随机，
  可玩性由服务端连通性校验保证）。种子从 `np_random` 派生，gym seed 可复现整条训练序列；
  `RL_RANDOM_OPTIONS`（JSON）可覆盖默认随机域，如固定半径/回合数。
- **观测空间 3922 → 5974 维，旧模型全部不兼容**：`MAX_CELLS` 217 → 331（半径 10 标准六边形），
  格子改为按绝对 (q, r) 映射到半径 10 标准定序表，半径 6-9 地图余槽补零，位置语义跨半径一致。
  动作空间仍 `Discrete(54)` 不变，但按仓库兼容策略（同动作数不同编码语义也需独立快照/运行器）：
  新增不可变快照 `env_v22.py` 与运行器 `run_model_v22.py` 承载全部现存 54 动作模型（v2.1.x/v2.2.x），
  `src/api/bots.ts` 对 54 动作按文件名版本分流（≥ v2.3 → `run_model.py`，否则 → `run_model_v22.py`）。
- **归一化随局配置动态化**：回合数/行动点/补给/总部血量的观测归一除数改读本局 `config.balance` 与
  `headquartersSpec`（随机参数下固定除数会失真）；新增半径与地形障碍占比两个全局特征；
  单位格补齐归一化攻击力、总部格补防御（槽 17），随机兵种数值因此可被感知。
- **模型对手降级编码**：modelmix 对手（v2.0.0，3922 维）的观测改由 `env_v22` 快照编码器产出
  相对视角编码，与其训练时逐格一致；v2.3 的 5974 维观测不会喂给旧模型。
  随机地图上 v2.0.0 对手属分布外，`RL_MAP_ID=random` 时 `RL_MODEL_OPPONENT_PROB` 默认 0（只用规则对手）。
- **本地引擎 worker**：`rl/training/local-worker.ts` 的 `reset` 支持 `mapId: "random"` + `random` 参数（与 REST 同一套生成/校验）；
  `handleCommand` 导出供测试直接调用，仅主进程运行时监听 stdin。`src/state/store.ts` 新增
  `createInitialGameWithConfig` 支持任意配置开局。`evaluate_cross.py` 支持 `--map random`（每局种子 `cross-<局序>`）。
- 训练命令：`$env:RL_MAP_ID = "random"; python rl/training/train.py`；模型命名
  `hex_ppo_v2.3.0_<日期>_random_modelmix_<步数>.zip`，checkpoint 落 `rl/checkpoints/random/`。
  从零训练，不能加载任何旧模型。

## 2026-08-28 · v2.2.1

- 交付模型改为评估选出的 best 断点：训练结束后把 `checkpoints/<run>/best/best_model.zip`
  复制到 `rl/models/` 的最终路径，不再交付训练终点模型。实测终点模型常在后期震荡中退化（v2.2.0 终点对 v2.0.0 0:8，同期 best 16:0）。
- 未启用评估（`RL_EVAL_FREQ=0`）或评估未及运行时退回交付终点模型。
- 不改变训练环境、观测/动作/奖励语义；仅影响训练结束时的交付文件选择。

## 2026-08-27 · v2.1.9

- 修复回合交替损坏：v2.1.7 改动删掉了智能体动作后、对手阶段前的状态刷新，对手回合循环读到陈旧
  状态（仍显示智能体回合）而在智能体 end_turn 后被跳过；引擎只在 end_turn 时校验回合归属，
  导致智能体下一步单位动作照常在对手回合执行——每回合白嫖 1 个先手动作并偷走对手 1 点 AP。
  v2.1.7/v2.1.8 的训练与自评（100% 胜率）全部建立在这个作弊节奏上，换到正确交替的互打环境即 0:8 溃败。
- 恢复动作后的状态刷新；另附一个次生观察：智能体连续 end_turn 时曾出现死循环（每步 -0.05 直到截断）。
- 本修复与 v2.2.0 的座位随机化随同一次训练发布，模型文件名版本号为 v2.2.0；
  v2.1.7/v2.1.8 模型均已在损坏节奏下训练，不建议继续使用。

## 2026-08-27 · v2.2.0

- 训练环境每局随机智能体座位（player_a / player_b 各 50%）。
  实测发现观测按绝对坐标布局编码，旧模型对手换座后严重退化（真身 vs 训练形态 8:0），
  v2.1.5～v2.1.8 训练自评 100% 胜率实际打赢的是残疾对手；互打验收要求 v2.1.x 坐
  player_b 迎战真身，因此必须让智能体学会双座位作战。
- 智能体坐 player_b 时，模型对手坐在它的主场 player_a，相对视角编码与其原生编码完全一致，
  对手即满血真身；坐 player_a 时对手仍为退化形态（无法避免，旧模型只能在主场满血）。
- 镜像对局验证无座位优势（3:3），不影响裁决公平性。不改变观测/动作空间形状，
  v2.1.x 模型可直接加载，但双座位能力需重新训练。
- `local_env.py` 的 `_apply` 改为按当前 owner/opponent 映射，不再硬编码 player_a。

## 2026-08-27 · v2.1.8

- 修复对手回合崩溃：对手（尤其旧模型）发出过期动作被拒后，兜底的结束回合可能遇上游戏已结束（如智能体上一步刚摧毁总部），
  `game_over` 异常不再向上传播打断训练，改为刷新状态后由循环守卫退出。v2.1.7 训练在约 13 万步处因此崩溃。
- 不改观测/动作/奖励语义；v2.1.7 的 checkpoint 可直接续训。
- v2.1.7 初步效果验证：奖励修复后 13 万步评估胜率达到 100%、平均占点 4.25（v2.1.6 同期为 0%/0.4）。

## 2026-08-27 · v2.1.7

- 奖励结算回退到 v2.0.0 语义：在对手响应之后再结算分数差。
  v2.1.0 改为“自己动作后立即结算”后，占点/收入等回合边界结算的收益全部被下一次基线更新吸收，
  占点（裁决分权重最大项，90/点）从奖励信号中消失，导致 v2.1.x 策略不抢点（诊断局：占点 1:4，
  且只部署侦察兵）。v2.1.6 修好移动与部署后依然 0:8 输给 v2.0.0，本条修复针对该根因。
- 不改变观测/动作空间；模型结构兼容但策略是在无占点信号下学出来的，建议从零重训。
- 顺带说明：v2.1.3 实际是用单一 defensive 规则对手训练（文件名 `rule_defensive`），
  与 modelmix 训练的版本评估条件不同，横向对比时需注意。

## 2026-08-27 · v2.1.6

- 修复移动动作只走一格的严重效率问题：v2.1.0 的 BFS 移动重构会把目标回溯到起点旁第一格，
  而引擎允许一次移动动作直达任意可达格，导致 v2.1.x 单位机动效率只有 v2.0.0 的 1/3~1/5，
  这是 v2.1 系列在裁决分对局中全线输给 v2.0.0 的主要原因。
- 现在直接移动到离战略目标最近的可达格；`_reachable` 本身已 BFS 绕开障碍/水域，绕路语义保留。
- 旧动作语义（`legacy` 分支）与观测编码不变；v2.1.x 旧模型可直接用新移动语义重新评估，
  但建议从零重训以获得与新移动节奏匹配的奖励学习。

## 2026-08-27 · v2.1.5

- 修复模型对手动作语义错位：v2.1.4 把 v2.0.0 的 38 动作直接按下标映射到当前 54 动作表，
  但当前版本使用 12 个局内稳定槽位和绕路移动，与 v2.0.0 的“每步排序取前 8 槽、严格接近目标”
  语义不同，导致旧模型对手实际行为接近噪声。
- `_legal_actions` / `_fixed_move` 新增 legacy 参数复现 v2.0.0 的 38 动作生成逻辑（已用 378 个
  真实对局状态与 `env_v200` 原版逐格比对验证），模型对手直接按旧动作表行动，不再经过槽位映射。
- v2.1.4 模型因训练对手失真而退化（离线互打 0:4 输给 v2.0.0 与 v2.1.3），不建议继续使用；
  请用本版本从零重训（`RL_LOAD_MODEL` 留空）。
- 三个 REST 运行器（`run_model.py` / `run_model_v100.py` / `run_model_v200.py`）新增限流等待重试，
  动作被拒（如动作过期、AP 耗尽）时回退为结束回合，避免异常中断整局。
- 修复 `env_v100.py` 快照中部署动作未检查剩余 AP 的合法性错误；不影响训练环境与模型兼容性。

## 2026-08-26 · v2.1.4

- 新增模型对手混合训练：默认自动加载 v2.0.0 模型，50% 对局使用模型对手，另外 50% 在 aggressive/mixed 规则对手间切换。
- 兼容旧模型的 `Discrete(38)` 动作，通过固定槽位映射到当前 `Discrete(54)` 环境；对手观察使用 player_b 相对视角。
- `RL_OPPONENT_MODEL` 可指定旧模型路径，`RL_MODEL_OPPONENT_PROB` 可调整模型对手比例；找不到旧模型时自动退回规则对手。
- 评估最佳模型改为按胜率优先、平均占点数次之、平均奖励最后选择。
- 新训练版本为 v2.1.4；不能续训 v2.0 模型作为智能体，但会将其作为对手进行新训练。

## 2026-08-26 · v2.1.3

- 统一模型文件命名为 `hex_ppo_<版本号>_<训练日期>_<地图名>_<对手类型>_<步数>.zip`，
  版本号和日期前置，便于按版本排序和跨版本比较。
- 更新训练脚本、运行器自动选模、跨版本评估示例及相关文档，兼容旧命名模型。

## 2026-08-26 · v2.1.2

- 新增 `env_v100.py` / `run_model_v100.py`：v1 随机对手模型（512 动作）的原样环境快照与 REST 运行器。
- 新增 `env_v200.py` / `run_model_v200.py`：v2.0.0（38 动作）时期的环境快照与 REST 运行器；`run_model.py` 继续服务 v2.1 模型。
- `src/api/bots.ts` 按 zip 内动作空间把模型路由到对应运行器（RUNNERS_BY_ACTION_SPACE 注册表），
  前端大厅 AI 下拉列表展示所有已识别且可运行的历史版本并附版本标签；无法识别的模型会被拒绝。
- 新增 `evaluate_cross.py`：两代模型离线互打评估（进程内引擎，无需服务器）。

## 2026-08-25 · v2.1.1

- 修复 12 个稳定单位槽位中存在空槽时，治疗动作生成逻辑访问 `None` 导致训练崩溃的问题。
- 不改变观察空间、动作空间或模型兼容性；已生成的 v2.1.0 模型可以继续使用。

## 2026-08-25 · v2.1.0

- 奖励改为在智能体动作完成后立即结算，再执行对手回合，避免把对手的攻击或占点错误归因给智能体。
- 移动规划改为基于 BFS 的可达路径，遇到障碍时允许绕路；单位动作槽位从 8 个扩展到 12 个，并在一局内保持单位槽位稳定。
- 修正编码器的相对视角：无论训练哪一方，自己的单位、总部和据点都使用同一组特征。
- 规则对手支持 aggressive/defensive/economy 三种风格，默认 mixed 每局随机选择，减少过拟合单一脚本。
- 评估输出胜率、平均占点数以及部署/攻击/移动次数，便于判断模型是否真的在执行战术目标。
- 动作空间由 `Discrete(38)` 变为 `Discrete(54)`，v2.0 及更旧模型不能续训；请清除 `RL_LOAD_MODEL` 后从零训练 v2.1 模型。

## 2026-08-24 · v2.0.4

- 默认模型命名改为 `hex_ppo_<版本号>_<训练日期>_<地图名>_<对手类型>_<步数>.zip`，
  例如 `hex_ppo_v2.0.4_20260824_default_rule_500000.zip`；版本号具体到三级，默认与
  本文件顶部条目一致，训练时可用 `RL_MODEL_VERSION` 覆盖。同一天相同步数重跑会同名报错，
  需换 `RL_MODEL_PATH` 或设置 `RL_ALLOW_OVERWRITE=1`。
- `RL_LOAD_MODEL=latest` 同时匹配新命名与旧 `hex_ppo_v2_<地图>_rule_opponent_<时间戳>`
  命名，旧模型仍可被自动找到并续训。
- 修复：版本号含点号（如 v2.0.4）时 sb3 的 `save()` 会把 `.4` 误判为扩展名而不补
  `.zip`，最终保存前统一调用 `ensure_zip_suffix` 保证文件带 `.zip` 后缀。
- 不改变观察空间、动作空间、奖励定义和模型兼容性；已生成的旧文件无需迁移，仅影响
  新模型的默认保存路径。

## 2026-08-24 · v2.0.3

- 续训加载旧 v1 模型时改为输出明确的版本兼容提示，指出旧动作空间 `Discrete(512)` 与 v2 的 `Discrete(38)` 差异，并给出清除 `RL_LOAD_MODEL` 的迁移方式。

## 2026-08-24 · v2.0.2

- 训练默认输出路径加入时间戳，模型和 checkpoint 不再因重复运行而覆盖；显式指定已存在的 `RL_MODEL_PATH` 时默认报错，需用 `RL_ALLOW_OVERWRITE=1` 才允许覆盖。
- 新增 `RL_LOAD_MODEL=latest`，自动加载该地图最近的 v2 模型并将续训结果保存为新的时间戳文件。

## 2026-08-24 · v2.0.1

- `train.py` 新增 `RL_DEVICE=auto/cuda/cpu`，自动检测 CUDA，并把设备传给新训和续训模型。
- 当用户强制指定 `cuda` 但安装的是 CPU 版 PyTorch 时，训练会给出明确安装提示而不是静默退回 CPU。
- README 补充 CUDA 检查、安装和验证方法；说明单环境训练的主要瓶颈仍是游戏模拟进程。

## 2026-08-24 · v2.0.0

- 将对手从随机合法动作策略改为简单规则策略：优先攻击、治疗、部署，并让可占点单位向未占领据点推进。
- 将动态“第 N 个合法动作”改为固定意图动作槽位：结束回合、8 个单位槽位（移动/攻击/治疗/特殊动作）和 5 个兵种部署槽位。
- 新动作空间为 38 个固定槽位。该变更不兼容 v1 模型，必须从零训练，不能用 `RL_LOAD_MODEL` 续训旧模型。
- 新增奖励塑形：占点、造成伤害、恢复己方生命、部署单位、靠近未占领据点分别提供辅助奖励；无进展结束回合略微扣分。
- 默认训练步数提升到 500000，探索系数默认 `0.01`，裁剪范围默认 `0.2`，评估默认每次 20 局。
- `run_model.py` 增加动作空间版本检查，错误模型会在执行前明确提示。
- 训练默认模型名改为 `hex_ppo_v2_<map>_rule_opponent`。

## 2026-08-24 · v1.2.0

- `train.py` 合并断点续训、checkpoint、TensorBoard 和带动作掩码的周期评估功能。
- 支持 `RL_LOAD_MODEL=auto`、`RL_SAVE_FREQ`、`RL_CHECKPOINT_DIR`、`RL_EVAL_FREQ` 与主要 PPO 超参数环境变量。
- 自动创建模型、日志和评估目录；训练产生的模型、日志和临时测试目录加入 Git 忽略。

## 2026-08-24 · v1.1.0

- 本地训练 worker 支持 `RL_MAP_ID`，可训练普通双人顺序模式地图，例如 `default`、`dual-lanes`、`desert` 和 `forge`。
- 增加 `run_model.py`，可以把训练好的模型接入已有 REST 对局。
- 增加模型路径和地图路径配置，训练不再依赖 HTTP 服务器。

## 2026-08-24 · v1.0.0

- 新增 Gymnasium + `MaskablePPO` 训练环境。
- 本地 TypeScript 引擎通过 JSON Lines worker 供 Python 训练调用。
- 支持默认地图上的移动、攻击、治疗、部署、拆除和结束回合动作。
- 初始模型采用固定长度观察向量和动作屏蔽。

## 后续记录格式

每次改动按下面格式追加到文件顶部：

```markdown
## YYYY-MM-DD · vX.Y.Z

- 改了什么，以及影响了训练或部署的哪个部分。
- 是否改变观察空间、动作空间、奖励定义或模型兼容性。
- 迁移方式：从零训练、可以续训，或需要指定新的模型路径。
```
