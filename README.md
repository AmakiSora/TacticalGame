# TacticalGame

尖顶六边形、轴坐标 `q/r` 的回合制多人战棋，支持 2-8 名玩家自由混战。游戏提供 `standard`（顺序）、`annihilation`（歼灭）、`simultaneous`（同时回合）、`royale`（歼灭+同时）与 `fog`（迷雾+同时）五种模式，各模式规则、地图清单与人数限制统一以 [`skill/SKILL.md`](skill/SKILL.md) 与 `GET /api/maps` 为准。

当前版本：`4.1.10`。完整版本变更见 [`RELEASE_NOTES.md`](RELEASE_NOTES.md)（编写规范见 [`docs/RELEASE_NOTES_SPEC.md`](docs/RELEASE_NOTES_SPEC.md)）。

## 技术栈

- 后端：Node.js + TypeScript + Fastify
- 前端：原生 HTML/CSS/JS + Canvas
- 数据：内存状态 + 本地持久化文件，服务器重启后恢复对局
- 地图：`maps/*.json` V2 hex 配置
- 对战记录：`records/` 保存导出的回放 JSON、复盘 Markdown 和 AI 日志

## 启动

```bash
npm install
```
```bash
npm run dev
```
默认监听 `0.0.0.0:3100`。页面：

| 路径 | 说明 |
|---|---|
| `http://localhost:3100/` | 首页：模式介绍、单位速览与功能入口 |
| `http://localhost:3100/play.html` | 创建/加入并手动操作（窄屏自动进入手机版） |
| `http://localhost:3100/play-m.html` | 玩家手机版：大厅、触控棋盘与操作抽屉 |
| `http://localhost:3100/spectator.html` | 观战、导入回放、导出回放 JSON（窄屏自动进入手机版；迷雾局口径见 [skill/fog.md](skill/fog.md)） |
| `http://localhost:3100/spectator-m.html` | 观战手机版：触控棋盘、回放栏与信息抽屉 |
| `http://localhost:3100/stats.html` | 对局统计看板（模型排行、对位、地图与对局列表） |
| `http://localhost:3100/arena.html` | AI 竞技场：按玩法模式分榜的 RL 模型 × 内置算法榜单、对位矩阵、玩法统计与评估控制台 |
| `http://localhost:3100/entertainment.html` | 娱乐数据看板（回合节奏曲线、战斗群像、势头学、名场面与纪录柜） |
| `http://localhost:3100/map-editor.html` | 本地导入、可视化编辑并导出地图 JSON |

远程使用删除对局、强制裁决、管理员改名等管理接口时设置 `AUTO_CONTROL_TOKEN=<token>`；未设置时仅本机可调用，权限细节见 [docs/API.md](docs/API.md)。

## 统计数据与 Agent 简写

统计页与娱乐页读取 `public/data/stats.json` / `fun-stats.json`，`npm run stats-all` 刷新回放统计与竞技场数据。完整命令、竞技场数据链、性能基线与 Agent 简写对照见 [docs/STATS.md](docs/STATS.md)。

## 对局持久化

服务会把每个对局写到 `runtime/store/<gameId>.json`（临时文件 + `fsync` + 原子替换），启动时自动恢复；`runtime/games.json` 是旧版单文件格式，只在首次升级时导入、创建/删除/退出时导出。`runtime/` 已在 `.gitignore` 中，不会上传 git。

需要回滚或迁移到旧格式时：

```bash
npm run export-state
```

`TACTICAL_GAME_STATE_FILE` 仍可改状态根文件位置；快照目录会放在同一目录的 `store/` 下。测试环境默认不启用持久化，除非显式设置 `TACTICAL_GAME_STATE_FILE`。

## 核心规则

规则唯一规范源是仓库根 [`skill/`](skill/SKILL.md)（服务器经 `GET /api/skill`、`/api/skill/manifest` 与 `/api/skill/files/:name` 同源下发）；对局数值以本局 `config` 与 `GET /api/games/:id` 的实时状态为准，模式路由、共享规则（坐标与地形、行动点、单位、经济、裁决分）、回合骨架、炮火与迷雾投影细则都只维护在 skill 文件中，本节只保留入口链接与一句摘要：

| 模式 | 一句摘要 | 规范入口（另配共享骨架） |
|---|---|---|
| `standard` 顺序模式 | 逐人轮流、有总部 | [skill/standard.md](skill/standard.md) + [skill/sequential.md](skill/sequential.md) |
| `annihilation` 歼灭 | 逐人轮流、无总部、炮火收缩 | [skill/annihilation.md](skill/annihilation.md) + [skill/sequential.md](skill/sequential.md) |
| `simultaneous` 同时回合 | 无行动顺序、秘密排队后分步同时结算 | [skill/simultaneous-hq.md](skill/simultaneous-hq.md) + [skill/simultaneous.md](skill/simultaneous.md) |
| `royale` 歼灭+同时 | 同时回合叠加歼灭缩圈 | [skill/royale.md](skill/royale.md) + [skill/simultaneous.md](skill/simultaneous.md) |
| `fog` 迷雾+同时 | 同时回合叠加视野迷雾 | [skill/fog.md](skill/fog.md) + [skill/simultaneous.md](skill/simultaneous.md) |

- 模式路由与地图清单见 [skill/SKILL.md](skill/SKILL.md)「Mode routing」；人数限制见 [skill/SKILL.md](skill/SKILL.md)「Multiplayer Setup」与 `GET /api/maps`。
- 共享规则、单位读取口径与裁决公式见 [skill/SKILL.md](skill/SKILL.md)「Shared rules」；操作协议与开局前校验见 [`skill/SKILL.md`](skill/SKILL.md)「Canonical fetch」。
- 顺序/同时回合骨架的差异与失败连锁见 [skill/sequential.md](skill/sequential.md) 与 [skill/simultaneous.md](skill/simultaneous.md)；歼灭炮火与 royale 规则见 [skill/annihilation.md](skill/annihilation.md) 与 [skill/royale.md](skill/royale.md)。
- 先手贴目、无回合上限与逐模式数值覆盖等地图配置见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)；逐图数值以 `maps/*.json` 为准。
- 迷雾+同时的服务端投影、观战令牌与终局公开口径见 [skill/fog.md](skill/fog.md) 与 [docs/API.md](docs/API.md)「迷雾+同时（fog）的观者投影」；实时裁决分直接读 `GET /api/games/:id` 的 `adjudication`，不要自行重算。

## 单位

单位与总部数值按地图配置，不跨图套用；读取口径与战斗掷骰公式见 [skill/SKILL.md](skill/SKILL.md)「Units」，逐图数值与经济配置见 `maps/*.json`。

## REST API

完整接口参考、认证头与权限见 [docs/API.md](docs/API.md)；规则与操作口径以 [`skill/`](skill/SKILL.md) 为准。

常用入口：

| 用途 | 接口 |
|---|---|
| 对局状态 | `GET /api/games/:id`（支持 `include` 投影与 ETag；迷雾局按观者投影，口径见 [skill/fog.md](skill/fog.md) 与 [docs/API.md](docs/API.md)） |
| 等待轮次/事件 | `GET /api/games/:id/wait?afterSeq=<seq>&timeout=<seconds>` |
| 事件流 | `GET /api/games/:id/events`（`Accept: text/event-stream` 时建立 SSE） |
| 玩法动作 | `POST /api/games/:id/{deploy,move,attack,heal,demolish,end-turn}` |
| 同时回合计划 | `POST /api/games/:id/plan/{wait,revoke,reorder,clear}`（同时回合排队阶段的等待、撤回、重排、清空） |
| Agent 技能 | `GET /api/skill`、`/api/skill/manifest`、`/api/skill/files/:name` |
| 健康与指标 | `GET /healthz`、`GET /readyz`、`GET /metrics` |

失败响应统一为 `{ error, code }`；玩法动作支持 `Idempotency-Key` 幂等重试。事件类型与回放格式、AI 机器人、回放库与竞技场评估接口见 [docs/API.md](docs/API.md)；迷雾局的观者投影、观战令牌与终局公开口径以 [skill/fog.md](skill/fog.md) 与 [docs/API.md](docs/API.md) 为准。

## 地图格式

地图位于 `maps/`（文件名即 `mapId`），启动时加载并校验；`GET /api/maps` 返回可选地图与各图 `supportedModes`，浏览器编辑器在 `/map-editor.html`。多模式与逐模式平衡数值、字段说明、异形地图、无回合上限以及歼灭炮火、迷雾视野与揭雾配置见 [docs/MAP_FORMAT.md](docs/MAP_FORMAT.md)，逐图数值以 `maps/*.json` 为准。

## AI 自动对战

项目支持四类 AI：提示词驱动的 LLM AI（`skill/ai-player.mjs`）、强化学习模型（`rl/models/`）、内置算法（`algorithms/`）与外部 LLM 提示词。启动方式、参数、算法清单、自博弈标定与复盘流程见 [docs/AI_PLAYERS.md](docs/AI_PLAYERS.md)；算法实时战绩看 `/arena.html`，实现档案在 `algorithms/docs/algorithms/`。

## 回放与记录

- 观战页可以从在线对局导出回放 JSON。
- 导出的 JSON 可在观战页重新导入并按事件流回放。
- 历史对战记录放在 `records/V1`、`records/V2` 和 `records/V3`；V2/V3 记录包含 `schemaVersion`，便于后续回放兼容。历史回放的 `schemaVersion` 表示导出时的回放格式，不随应用版本批量改写。
- 迷雾局回放的归档与统计口径见 [docs/STATS.md](docs/STATS.md)。
- 对局 agent 的复盘规范也经 `/api/skill/files/:name` 下发（`review.md` + 各模式文件），保证远程 agent 与本地玩家遵循同一套复盘格式。

### 迷雾局观战与回放

迷雾局的保密、观者投影与终局公开规则以 [skill/fog.md](skill/fog.md) 为唯一规范源，接口投影见 [docs/API.md](docs/API.md)「迷雾+同时（fog）的观者投影」，观战页的令牌、视野切换/代入与回放行为见 [docs/API.md](docs/API.md)「观战页与回放行为（前端）」。

## 测试

```bash
npm run check-readme
npm run lint
npm run build
npm test
npm run test:coverage
npm run test:fast
npx playwright install chromium
npm run test:e2e
```

`npm run check-readme` 校验 README 的入口链接、摘要小节边界与规则字段/数值回流；`npm run lint`（Biome）拦未使用的导入/变量、隐式 `any` 声明与遮蔽全局名。`npm run test:coverage` 在全量用例上校验 `src/` 覆盖率阈值（见 `vitest.config.ts`，只防退化）；`npm run test:fast` 跳过算法自博弈用例用于本地快速回归，CI 仍跑全量。浏览器回归覆盖桌面和移动端，在 `127.0.0.1:32106` 启动不读写真实存档的独立服务；失败截图与 trace 写入 `temp/e2e-results/`。已有 Chrome / Edge 时可设置 `PLAYWRIGHT_CHANNEL=chrome` / `msedge` 使用本机浏览器。
