# AGENTS.md

TacticalGame：六角战棋（Node.js + TypeScript + Fastify，前端原生 JS + Canvas）。五种模式：`standard` 逐人轮流、`annihilation` 歼灭（炮火收缩圈）、`simultaneous` 同时回合（地图 `standoff`、`molten-throne`、`mistpine`、`longbow-gallery`）、`royale` 大逃杀（同时回合 × 歼灭缩圈组合，地图 `snowflake`、`narrow-road`、`mirror-lake`）、`fog` 迷雾（同时回合骨架 × 视野迷雾，有总部、无炮火，地图 `fog-harbor`、`fog-paths`、`fog-crossing`）。详情见 [README.md](README.md)，迷雾规则以 [skill/fog.md](skill/fog.md) 为准。

## 命令

```bash
npm run dev          # 开发服务器，端口 3100（生产 3123）
npm run build && npm test   # 交付前必须通过
npm run version      # 改版本号必须用它（版本分散在 package.json/README/skill 等多处）
npm run stats-all    # 刷新统计看板数据
```

Node >= 24 <25，ESM。RL 测试：`npm run test:rl`（需 `rl/.venv`）。

迷雾模式改动的测试至少覆盖 `tests/engine/fog-*`、`tests/api/fog-*`、`tests/config/fog-map*` 与 `tests/public/fog-*`；保密用例要同时断言状态、非 SSE 事件与 SSE 在 player / spectator / public 三种观者下的结果，不能只测“前端不渲染隐藏单位”；终局公开用例要断言 public 在三种读取下均为全量且无需观战令牌，并断言携带无效/他局观战令牌仍返回全量、不返回 401。

## 结构

- `src/api/` 路由（games/actions/auth/events/skill/maps/bots/records/wait/arenaEval），`src/engine/` 纯规则引擎，`src/state/store.ts` 内存状态 + 逐局落盘 `runtime/store/<gameId>.json`（`runtime/games.json` 仅旧版导出格式）
- `maps/*.json` 地图（文件名即 mapId），4.1.1 起可显式声明 `supportedModes` 并用 `modeOverrides` 逐模式覆盖平衡数值；缺省仍只有原 `mode`，详见 `docs/MAP_FORMAT.md`。`public/` 前端，`skill/` 玩法技能规范源，`tests/` vitest 与 src 镜像
- `deploy/` 单 VPS 部署（[DEPLOYMENT.md](deploy/DEPLOYMENT.md)），`rl/` 强化学习训练，`records/` 回放存档
- `arena/` AI 竞技场数据（`matches.jsonl` 对战记录与 `details/` 每局明细均 gitignored、只留在跑批机器；入 git 的是生成产物 `public/data/*.json`）；页面 `/arena.html`（RL 模型 × 内置算法按玩法模式分榜 + 评估控制台，后端 `src/api/arenaEval.ts`）；算法注册表 `algorithms/registry.mjs`（含展示名，bot 清单/榜单/控制台同源）

## 约束

- **单副本**：状态与 SSE 均为进程内，勿引入多副本/负载均衡。
- **`skill/` 是规范源**：服务器经 `/api/skill/files/:name` 提供，agent 应始终从服务器拉取；仓库内不维护 IDE 本地拷贝目录。
- **迷雾保密在服务端投影**：`units` / `events` / `adjudication` 按观者（player / spectator / public）过滤，观战令牌只读；禁止用前端遮罩或“前端过滤”代替服务端投影。**对局结束（`phase === "game_over"`）后 public 与观战同权、公开全量，不再需要观战令牌**；进行中仍按三观者投影。fog 局自 4.0.3 起进入回放统计（归档到 `records/V3` 后由 `stats-all` 计入），自 4.2.0 起进入竞技场跑批与分榜（仅内置算法对算法：`rl/training/local-worker.ts` 的 decide 通道在 fog 局按座位复用 `sanitizeGameForResponse` 投影，算法只拿本人视角，禁止把全量快照喂给算法），仍不进 RL，fog 图设 `modelEval: false`。进行中非本人 `stats` 删除、事件游标为观者序号；`stateVersion` 大厅期全局、开局后按观者（终局后 public 全局）。
- gitignored 勿提交：`runtime/`、`deploy/logs/`、`.env*`、`rl/models/`、`temp/`、`arena/matches.jsonl`、`arena/details/`、根目录临时 `*.json`。
- **统计重算需本地源数据，缺失时脚本拒绝覆盖**：`npm run stats-all` / `arena-leaderboard` / `arena-stats` 依赖 gitignored 的 `arena/matches.jsonl`、`rl/models/`（`arena-stats` 还依赖 `arena/details/` 明细）。生成器带输入预检：源文件缺失、有效局数为 0、未知参与者占比 >10%、明细覆盖率 <80% 时非零退出且不碰已跟踪的 `public/data/*.json`；`stats-all` 五阶段先暂存校验再统一发布，任一阶段失败正式产物保持上一版。没有源数据的机器不要重算、保持旧版 JSON，等有数据的机器再跑；确需降级生成时显式加 `--allow-incomplete`（`stats-all` 同名参数透传）。
- **竞技场归池看规则版本，不看 `evalProfile`**：榜单与玩法统计在同一模式内只保留版本号最高的 `rulesVersion`（无该字段的旧记录按 `<mode>-2p-v1` 并入），`evalProfile`（种子盐 / 并发 / 引擎内容指纹）只用于断点续跑计数。不要改回「按最新档案归池」——那会让换盐或提交代码之后的历史对局整榜消失。多模式图按 (mapId, mode) 入池：控制台目录逐模式展开（非默认变体带模式后缀），CLI 用 `--mode` 选变体（含 `trench-run` / `dual-lanes` 的 fog 变体）。
- **版本号由当前分支决定**：`release/x.y.z` 分支上版本必须等于 `x.y.z`，新建 release 分支后先 `npm run version x.y.z` 对齐（脚本会同步 package.json/README/skill 等全部引用处）；feature 等开发分支不主动 bump 版本。交付前可 `npm run check-version` 校验一致性。
- **发版日志**：`RELEASE_NOTES.md` 按 [docs/RELEASE_NOTES_SPEC.md](docs/RELEASE_NOTES_SPEC.md) 编写；只写相对上一个已发布版本的对外变化，每条 1-2 句、细节链接专题文档，测试结果每版汇总一次。`## x.y.z` 标题格式不可改，bump 脚本依赖它插入占位小节。
- **算法日志与 RL 日志不要漏**：算法改动（新增 / 升版 / 标定 / 评估口径）必须同步 [algorithms/docs/RELEASE_NOTES.md](algorithms/docs/RELEASE_NOTES.md)；`rl/` 改动（训练环境、模型接口、模型参评口径）必须同步 [rl/docs/RELEASE_NOTES.md](rl/docs/RELEASE_NOTES.md)。两份各按文件内既有格式追加，根 `RELEASE_NOTES.md` 不能替代它们。
- 分支：发布用 `release/x.y.z`，中文 conventional commits。
- **提交与推送必须先经用户明确同意**：只有用户明确说出「提交」「推送」「commit」「push」或等价指令时，才可执行 `git commit` / `git push`（含 amend、force push、新建分支后顺手推送）。改完代码 / 文档先把改动与验证结果汇报给用户，待确认后再提交；用户未发话时改动一律留在工作区。
- **Windows `/tmp` 陷阱**：Git Bash 的 `/tmp` 是 `AppData\Local\Temp`，node 却把 `/tmp/x` 解析成 `C:\tmp\x`（旧会话残留处），`curl > /tmp/a.json` 后 node 读它会拿到陈旧数据，看似服务端状态交替。快照用 `curl | node` 管道直读；落盘用 `temp/` 相对路径或 `C:/` 绝对路径，读回前校验 gameId。
- **Windows 控制台编码**：`deploy/` 的部署脚本往 GBK 控制台打印 docker 构建输出的「✓」会 `UnicodeEncodeError` 并中断 SSH（构建中途挂掉，不是服务问题）；带 `PYTHONIOENCODING=utf-8` 重跑即可，构建缓存已热。

## 玩游戏（agent 对战）

按仓库根 `skill/SKILL.md` 的流程：从用户提示取服务器地址（IP → `http://<IP>:3123`）→ 校验 skill 新鲜度：`GET /api/skill/manifest` 与本地副本比对（sha256 优先，版本号兜底），一致直接用本地副本、不一致才重新 `GET /api/skill` 拉全文 → 按对局 `game.config.mode` 拉「模式入口 + 共享骨架」两个文件（始终从服务器拉）：顺序类 `standard.md` / `annihilation.md` 配 `sequential.md`，同时类 `simultaneous-hq.md` / `royale.md` / `fog.md` 配 `simultaneous.md`；只遵循这两个文件，不要把其他模式的入口当同等权威 → 自己调 REST 接口（读状态 → 推理 → 操作）。skill 只提供规则、结算与操作协议，不含决策顺序或战术优先级；策略由 agent 自行判断。认证头 `X-Player-Token` / `X-Host-Token`。对局中只可运行 `wait-turn.mjs`（等待用，从服务器下载）；勿用 `ai-player.mjs` 代打。**对局产生的临时文件（下载的 `wait-turn.mjs`、状态快照、事件/调试输出等）一律写到 `temp/<gameId>/<玩家名>/`，不要落在仓库根目录**——详细约定见 SKILL.md 的 Scratch files 节。

局后总结经验（复盘）走 `skill/review.md`（服务器 `GET /api/skill/files/review.md`）：它按模式路由到 `review-standard/annihilation/simultaneous/royale/fog.md`，并规定复盘 MD 的 `records/V3/` 命名（顺序号由用户提示给出）。**回放 JSON 由房主从前端观战页导出归档，agent 只读不写**（同局多个 agent 都写复盘时避免争写冲突）；复盘 MD 是唯一交付物，不落 `temp/`。
