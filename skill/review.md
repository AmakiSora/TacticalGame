---
name: review-hex-api-game
description: Use when a TacticalGame hex match has ended and the user asks the agent to 总结经验 / 复盘 / 写总结 (post-game battle review). Routes by game mode to the mode-specific review spec and writes the review markdown into records/V3. Covers standard, annihilation, simultaneous, royale and fog games. The replay JSON is exported and archived by the host from the web UI — agents never generate, download, or overwrite it.
---

# TacticalGame 对局复盘（经验总结）规范

一局结束后，用户要求写总结经验 / 复盘时使用本文件。它只做两件事：**按模式路由到对应的复盘规范、规定复盘产物的位置与命名**；写什么内容完全由模式文件决定。

**回放由房主提供，agent 只读不写（mandatory）：** 本局回放 JSON 由房主从前端观战页导出并归档。同一局常有多个参与 agent 各自写复盘——回放只有一份，归房主管；任何 agent 自己组装、下载或覆盖回放都会互相冲突。因此：**绝不**调事件接口（`/api/games/:id/events`）拼装回放，**绝不**写 `tg_*.json`。找不到回放文件时停下向房主要，不要自行补。

**来源即权威：** 本规范与各模式文件都由游戏服务器经 `/api/skill/files/*` 提供。你是从 `${BASE_URL}/api/skill/files/review.md` 拉到本文的，它就是权威版本；若读的是本地安装副本，先按 play skill（`SKILL.md`）的 Canonical fetch 用 `GET ${BASE_URL}/api/skill/manifest` 校验新鲜度，不一致才重新拉全文。

## 输入清单

开工前确认下列输入，缺哪项就向用户要，不要猜：

| 输入 | 来源 |
|---|---|
| 回放 JSON 路径 | 房主在提示词中给出；或已按归档命名放在 `records/V3/` 里（见下文命名表） |
| 对局顺序号 | 用户提示里给出的整数（如 `199`），用于复盘 MD 命名 |
| 你的席位与玩家名 | 你加入对局时用的 `player_x` 席位和名字 |
| `BASE_URL` | 服务器地址（IP → `http://<IP>:3123`），用于拉取模式规范文件；本地已有 skill 拷贝时可省 |

## 模式路由（mandatory）

1. 读回放 JSON 里首个 `game_start` 事件的 `payload.mode`（或 `payload.config.mode`）。
2. **只**拉取并遵循对应的一份模式文件（始终从服务器拉）：
   - `standard` → `GET ${BASE_URL}/api/skill/files/review-standard.md`
   - `annihilation` → `GET ${BASE_URL}/api/skill/files/review-annihilation.md`
   - `simultaneous` → `GET ${BASE_URL}/api/skill/files/review-simultaneous.md`
   - `royale` → `GET ${BASE_URL}/api/skill/files/review-royale.md`（同时回合 × 歼灭缩圈组合）
   - `fog` → `GET ${BASE_URL}/api/skill/files/review-fog.md`（同时回合骨架 × 视野迷雾）
3. 模式缺失或未知 → 停下说明，不要套用别的模式的模板（例如给歼灭局写 HQ 分析）。

## 取证：只从回放读

回放是复盘的唯一数据源：顶层元数据（`gameId` / `mapId` / `playerNames` / `finalResult`）、`game_start` 配置和全部事件（含 `game_over.payload.rankings`）都在其中。不要调游戏 API 重新拉事件；对局中的记忆只能用于定性描述，所有数字必须出自回放文件，统计不了的如实写"无法可靠统计"。

**迷雾局（`mode: "fog"`）注意：** 回放是房主导出的全量视角，不是对局当时的玩家视角。复盘必须同时写清“当时我/对手能看到什么”和“回放事后揭示了什么”，不要把回放里看到的信息当成当时的已知条件。写法见 [`review-fog.md`](review-fog.md)。

## 篇幅与结构（mandatory）

复盘是给下一局的玩家和对手看的，不是事件流水账。默认交付简版：

1. **结论先行：** 标题下的前 15 行必须能独立读懂——赛果与原因、1–2 句胜负手、2–3 个关键数字、1–3 条下次改进。
2. **核心是讲清决策思路：** 正文用 1–3 条“关键决策与思路”，把最影响胜负的几步大致讲明白——**当时看到/知道什么 → 怎么判断、权衡了哪些选项 → 为什么选这个动作 → 实际结果如何**。不需要完整内心独白或逐步复述，但不能只写结果和教训。
3. **正文 ≤ 60 行**（不含可选的附录）：只写改变胜负或可复用的决策。逐轮时间线、完整账本、逐对手明细、与历史对局的对比都不再强制；需要时放到文末 `## 附录（可选）`，不写不算缺项。
4. **不凑数：** 关键决策 1–3 条、下次改进 1–3 条；没有就少写，不设最低数量。
5. **证据最短化：** 每个关键结论附轮次、坐标、`seq` 等最小证据；数字必须来自回放，统计不了写“无法可靠统计”。复盘评价的是**当时信息下的决策**，不拿事后才知道的信息反推“当时应该知道”；省略过程不等于可以编造。
6. **不重复：** 同一事实只写一次；空模板项直接删掉，不保留占位表格。
7. 用户明确要求详细版时，再展开附录或按用户要求写；其余情况给简版。

## 产物与命名（mandatory）

复盘 MD 是你**唯一的交付物**：写入用户提示指定的目录；未指定时写入当前工作目录的 `records/V3/`（先 `mkdir -p`）。它**不适用** play skill 的 Scratch files（`temp/`）规则。

顺序号不足 4 位左侧补 0（`199` → `0199`）。`AGENT` 用你自己的 agent 名**全大写**；`模型短名` 用你运行所在的模型名缩写，风格与 `records/V3` 已有文件保持一致（小写去空格，如 `hy3`、`gpt5.6sol`）。同一模型的正式版与预览版必须用不同短名区分（如正式版 `hy4`、预览版 `hy4preview`），不要混用。

| 产物 | 命名 | 谁写 |
|---|---|---|
| 回放 JSON | `tg_{顺序号4位}_{YYYYMMDD}.json`（观战页导出的默认名是 `tg_0_{日期}.json`，`0` 为占位，由房主归档时改成真实顺序号；房主另给路径时以提示词为准） | 房主 |
| 复盘 MD（双人局） | `tg_{顺序号4位}_{win\|lose\|draw}_{AGENT}@{模型短名}.md` | 你 |
| 复盘 MD（多人局） | `tg_{顺序号4位}_rank{两位名次}_{AGENT}@{模型短名}.md`，名次取 `rankings` 里你的 `rank`（01–08） | 你 |

`win` / `lose` / `draw` 按你自己的席位判：`game_over.payload.rankings` 中你是唯一 `rank: 1` → `win`；`reason` 为 `turn_limit_draw` 或多人并列第一 → `draw`；其余 → `lose`。被淘汰也要写复盘，名次照 `rankings`。

写完后在汇报里给出复盘 MD 的完整路径和一句话总结。

## 离线兜底

服务器不可达时：若本地有 skill 安装副本，可读对应 `review-<mode>.md` 继续写作；回放与历史对局都是本地文件，不受影响。
