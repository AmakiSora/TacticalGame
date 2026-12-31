# 地图格式

本文档描述 `maps/*.json` 的结构与校验规则。地图文件名就是 `mapId`（例如 `default.json` 对应 `mapId: "default"`），服务启动时加载并校验；`GET /api/maps` 返回可选地图。

浏览器地图编辑器位于 `http://localhost:3100/map-editor.html`。它只做本地导入、可视化编辑和导出 JSON；导出的文件需要手动放入 `maps/`，再重启服务或重新加载配置后使用。

```json
{
  "grid": "hex",
  "orientation": "pointy",
  "radius": 8,
  "terrainCells": [{ "q": 0, "r": 1, "terrain": "water" }],
  "controlPoints": [{ "id": "cp_c", "name": "中央阵地", "q": 0, "r": 0, "kind": "supply" }],
  "headquarters": {
    "player_a": { "q": -8, "r": 0 },
    "player_b": { "q": 8, "r": 0 }
  },
  "startingUnits": [{ "owner": "player_a", "type": "infantry", "q": -7, "r": 0 }],
  "units": {},
  "headquartersSpec": { "hp": 180, "defense": 6 },
  "balance": {
    "startingSupplies": 80,
    "baseIncome": 10,
    "controlPointTypes": {
      "supply": { "income": 12, "deployDiscount": 0, "repairAmount": 0 },
      "forward_base": { "income": 8, "deployDiscount": 8, "repairAmount": 0 },
      "repair": { "income": 8, "deployDiscount": 0, "repairAmount": 10 }
    },
    "damageVarianceRange": 3,
    "minimumDamage": 1,
    "healVarianceRange": 6,
    "actionsPerTurn": 5,
    "maxTurns": 15,
    "komi": { "supplies": 10 },
    "adjudicationWeights": { "enemyHqDamage": 5, "ownHqHp": 2, "controlPoint": 90, "armyValue": 2, "supplies": 1 }
  }
}
```

## 多模式与逐模式平衡数值（4.1.1）

地图默认仍是单一模式：不写 `supportedModes` 时等价于 `"supportedModes": [mode]`，缺省 `mode` 仍是 `"standard"`。**只有地图作者显式声明后**，该图才能用其他模式建房；目前内置图中仅 `dual-lanes`（双线抉择，`["standard", "simultaneous", "fog"]`）、`trench-run`（战壕，`["annihilation", "royale", "fog"]`）与 `standoff`（对峙之地，`["simultaneous", "fog"]`）显式声明多模式，其余内置图仍保持单模式，可选模式与旧版一致。

`supportedModes` 自身的约束（加载时直接报错）：非空、不重复、每项都是五个合法模式之一，且必须包含默认 `mode`。声明顺序不影响语义，`GET /api/maps` 原样返回；玩家页的选择器始终把默认模式排在首位。

```jsonc
{
  "mode": "standard",                         // 默认模式；不传 mode 建房时用它
  "supportedModes": ["standard", "simultaneous", "royale"],
  // 其余地形、出生槽、layouts、兵种与经济字段是各模式共享的基线
  "modeOverrides": {
    "simultaneous": {
      "units": { "infantry": { "attack": 30, "attackShape": { "type": "line", "length": 2 } } },
      "balance": { "actionsPerTurn": 5, "komi": null }
    },
    "royale": {
      "units": { "infantry": { "attack": 20 } },
      "balance": {
        "actionsPerTurn": 8,
        "komi": null,
        "adjudicationWeights": { "controlPoint": 0, "armyValue": 5 }
      },
      "annihilation": {
        "artillery": { "startRound": 6, "intervalRounds": 1, "damage": 25, "minimumSafeRadius": 1 }
      }
    }
  }
}
```

这段示例只展示了覆盖表，套到具体地图前还要满足各变体的**前置条件**（上例套到 16 张单模式内置图没有一张能直接通过；即使 `mistpine` 也缺少可绑定出生槽的据点）：

- `simultaneous` 的 `attackShape: line / length 2` 要求基线步兵 `attackRange >= 2`（内置顺序图多为 1，会报 `length must not exceed attackRange`）；要么同时覆盖 `attackRange`，要么改用 `{ "type": "arc" }`。
- 声明 `royale`（或 `annihilation`）要求基线已有显式 `spawnSlots`，且每个槽绑定唯一、真实存在的 `controlPointId`，地图至少有一个据点。旧格式（只写 `headquarters` / `startingUnits`）与没有出生据点的图不能直接开歼灭规则，先用地图编辑器转成出生槽布局并绑定据点。
- 默认 `mode` 是歼灭规则或 fog 的图，基线会带 `annihilation` / `fog` 块；其他变体必须按需写 `annihilation: null` / `fog: null` 显式移除，或自带完整参数。

`modeOverrides.<mode>` 只允许覆盖 `units`、`balance`、`headquartersSpec`、`annihilation`、`fog` 五个键；**其余字段均为各模式共享、不能按模式改写**，包括 `radius`、`playableCells`、`terrainCells`、`controlPoints`、`spawnSlots` / `layouts`（或旧格式 `headquarters` / `startingUnits`）、`name` / `description`，以及图级开关 `modelEval` / `modelEvalNote`（多模式图只能整图退出或参与模型评估，不能按模式关闭）。合并规则：

- 兵种按 `units.<兵种>` **顶层字段**合并，未写字段沿用基线；但 `attackShape` / `healShape` 是整体替换，覆盖时必须写完整的 `{ "type": ..., "length": ... }`，只写 `{ "length": 3 }` 会报缺 `type`。`adjudicationWeights` 与 `controlPointTypes.<类型>` 也逐字段合并。因此可以做成「顺序攻击高、同时攻击中等、歼灭+同时攻击低」这类独立标定。
- `balance` 其余字段按值覆盖；`annihilation.artillery` 逐字段合并。
- `balance.komi: null`、`annihilation: null`、`fog: null` 表示该模式**移除**对应规则块。例如默认是 royale、另开 simultaneous 时，simultaneous 覆盖必须写 `"annihilation": null`；同时模式也必须移除顺序模式的 `komi`。
- `fog.vision` 按兵种合并：未写的兵种沿用**基线**的视野，基线也没写才落默认值；`revealFromRound` 可以显式写 `null` 覆盖基线的揭雾轮。
- 默认模式自己的 `modeOverrides.<默认模式>` 也合法，只作用于默认配置：其他变体始终从**未套用默认覆盖的基线**出发合并，不会继承默认模式调过的数值。

加载器会对**默认模式和每个声明的变体分别执行完整校验**：歼灭规则变体必须有 `annihilation.artillery`，地图至少有一个据点，且每个出生槽必须绑定唯一 `controlPointId`；fog 变体必须有 `fog`；同时变体不得残留 `komi`；形状、射程、数值范围等约束也逐变体检查。覆盖表的键必须在 `supportedModes` 内，未知字段或越界数值会在加载时直接报错。

`GET /api/maps` 的列表项新增 `supportedModes`；多模式图另有 `previews.<mode>`，每项是与默认 `preview` 同构的该模式完整预览。地图编辑器面板只编辑默认模式（显示的是基线值，不套用覆盖），导入 / 导出会原样保留 `supportedModes` 与 `modeOverrides`；导出前会按服务端同口径校验覆盖表并逐个校验声明的变体，不合法时标红而不是显示可导出。更换默认模式时，旧默认模式的炮火 / 迷雾 / 贴目会自动下沉到它（及其他仍需要这些块的变体）的覆盖里，新默认模式自带的 annihilation / fog 块也会向不需要它的变体补显式 null。逐模式数值请在 JSON 中维护，服务端加载时仍会完整校验全部变体。

## 异形地图

异形地图可另外声明 `"playableCells": [{ "q": 0, "r": 0 }, { "q": 1, "r": 0 }]`。该字段可选；省略时，加载器按 `max(abs(q), abs(r), abs(-q-r)) <= radius` 展开完整六边形。声明时可组成任意凹形、凸形、带孔洞边界，也允许断开成多座互不相连的岛（地图编辑器同样支持开裂），但每个坐标仍须位于 `radius` 包络内，岛间格子天然无法互相移动。加载后所有地图都会得到完整权威格子列表，移动、部署、爆破、寻路和绘图都以该列表为准。`GET /api/maps` 的 `preview.cells` 也始终返回已经解析并带地形的预览格子。

## 无回合上限

`balance.maxTurns` 接受 `>= 1` 的有限数字，或写成 `null` 表示**无回合上限**：引擎不会在回合边界做轮数裁决，对局仅由一方全灭、总部/军力被毁或房主 `POST /api/games/:id/force-adjudicate` 结束。前端回合角标此时显示 `当前轮/∞`，地图卡片显示 `⏱∞`，地图编辑器可用「无回合上限」开关切换。

## 先手贴目

顺序模式（`standard` / `annihilation`）里，先手方第一回合**不结算收入**，其余每个座位在自己第一次行动前**直接获得 `komi.supplies` 点补给**——这笔一次性补偿叫「先手贴目」，**代替**该回合的收入结算（不再按据点算钱）。用金币口径是为了能直接标定：写 12 就是 12 补给，与地图收入结构无关。

- `"komi": { "supplies": 0 }`：不贴目，所有人第一次收入都在各自第 2 回合，开局完全对称。
- `"komi": { "supplies": 12 }`：2 人局里后手第一次行动前 +12；N 人局里除先手外每个座位各 +12。
- 取值必须是 `0..999` 的整数。

**缺省字段 = 历史口径**：老地图 / 老存档没写 `komi` 时，仍按 3.9.5 之前的「一次开局收入」结算（当回合的 `baseIncome` + 出生据点收入），行为不变；新图请显式写 `supplies`。内置顺序图已全部显式声明：`trench-run` 12、`artillery-zone` 12、`default` / `breach` 10、`dual-lanes` 2、`whirlpool` 7、`danger-close` / `multiplayer-ring` 6——除 `dual-lanes` 外都与各图旧口径的一跳开局收入相等，所以平衡不变。

`dual-lanes`（双线抉择）是首个不按旧口径、按实测平衡目标标定的贴目：该图 208 起始补给 + 0 初始单位 + 5 行动点，贴目 10 会让后手第 1 回合多出一种 5 兵组合（211 / 212 / 218 三个可负担门槛），实测先手胜率被压到 36%，3.9.11 起改为 2。回归用例 [tests/public/map-editor.test.ts](../tests/public/map-editor.test.ts) 只要求内置顺序图贴目等于旧口径一跳，例外图须在 `TUNED_KOMI` 白名单显式登记——新增标定图补一行，其余图不要顺手放宽这条断言。

`dual-lanes` 的默认模式仍是顺序模式（保留 `komi.supplies = 2`）；同时模式与迷雾模式变体都通过 `balance.komi: null` 移除贴目，地形、据点、出生位与兵种经济沿用共享基线，所有兵种未配置 `attackShape` / `healShape` / `attackLock`，按同时回合默认的 `single` 形状攻击或治疗。`modeOverrides.fog.fog` 为该图 fog 变体提供默认视野 4/3/2/2/1 与 `revealFromRound: null`（全程迷雾）。

`trench-run`（战壕）是首个**默认模式为顺序歼灭**的多模式图（4.1.10 起）：基线带顺序兵种、`komi.supplies = 12` 与 `annihilation.artillery`，`royale` / `fog` 两个变体各自从这份基线出发覆盖——

- `royale`（歼灭+同时）：`balance.komi: null` 去掉贴目（同时回合没有先手位置）；兵种换成同时回合口径（步兵 `attackRange 2` + `line 2`、重装 `arc`、游侠 `attackLock`、支援 `arc` 治疗，HP / 攻击 / 造价随之一并标定）；经济为起始 90、`baseIncome 8`、前沿基地收入 4、5 AP，炮火圈沿用基线的 `3 / 2 / 20 / 0`，`maxTurns 22` 与裁决权重（`armyValue 2 + killValue 0.5`）不变。
- `fog`（迷雾+同时）：必须显式写 `annihilation: null` 移除炮火，并把基线里只作出生元数据的 `headquartersSpec`（1 血 / 0 防）覆盖成真实总部（180 血 / 6 防）；兵种沿用迷雾图口径但保留本图的长廊机动（步兵 / 游侠 / 支援移动 3，侦察 4，重装 2）；经济为起始 90、`baseIncome 6`、补给站收入 6、前沿基地 8 点部署折扣，5 AP、`maxTurns 20`，第 18 轮（`maxTurns - 2`）揭雾，带第 6 轮起 40% 分差 +12 的追分补给与迷雾图统一的裁决权重。

`standoff`（对峙之地）自 4.2.1 起开放迷雾+同时（`supportedModes: ["simultaneous", "fog"]`，默认仍是同时回合）。它的基线兵种与总部本来就是迷雾图口径（与 `fog-harbor` 同一张数值表），也没有贴目与炮火，所以 `fog` 变体**不改兵种、总部、地形、据点与出生槽**，只覆盖三类按图重标定的数值：

- **视野按紧凑棋盘压缩**：半径 5 只有 91 格，默认视野下侦察开局就能望到中心（开局可见 33% 棋盘、含 4 个据点，侦察站中心可看 72%），迷雾形同虚设。变体改为侦察 3、游侠 2、步兵 2、支援 1、重装 1：每个座位开局只见 21 格、仅自己的近点，中心与敌军一概不可见；游侠射程 3 > 视野 2，需要侦察 / 步兵替它点亮最远一格，否则就是盲射。中心六条轴线通透，边缘 `blocker` 对挡住相邻角落之间的视线。
- **回合**：`maxTurns 18`、第 16 轮（`maxTurns - 2`）揭雾留 3 轮明牌决战；AP 仍为 5（与紧凑迷雾图 fog-paths / dual-lanes / trench-run 的 fog 变体同口径）。
- **经济降温**：六座补给站 × 8 收入在小图上雪球过强（fog-scout 自对弈沿用基线时平均裁决分差 314，雾港仅 24），`baseIncome` 与 `supply.income` 降到 6（与战壕迷雾变体同口径）后分差降到约 112、HQ 被破局从 0 升到约 5%；起始 120、第 4 轮起 40% 分差 +12 的追分补给与裁决权重沿用基线。

变体沿用地图的三种布局（2 / 3 / 6 人），三种人数的开局视野都在旋转下对称；竞技场自 4.2.2 起已可组三人迷雾批（见 [STATS.md](STATS.md)），4.2.6 起新增的 `penumbra` 声明 `[2, 3, 6]`，standoff 的 6 人 fog 布局可用于大厅与离线工具（竞技场 API 仍只支持 2 / 3 人）。

没写 `komi` 的图在地图编辑器里仍会预填「先手贴目（补给）」输入框，值就是这套历史折算（`baseIncome` + 出生据点收入）：各座出生据点同类型时该值等价于旧口径，**类型不一致时按最低额度预填并在标签里标出区间**，因为单个 `supplies` 无法同时等于多个座位的第一跳。预填只用于回显，不改动输入框就不会写入 `komi`，导出后依旧走历史结算。

贴目只对顺序模式生效（同时回合没有先手位置，地图写了 `komi` 会被加载器拒绝，地图编辑器切到这些模式时也不再写出该字段）；**同一张图的所有人数共用同一个 `supplies`**，2 人与 6 人局不会分别标定。贴目记为一条带 `komi: true` 的 `income` 事件（`base = amount`、`control = 0`、`breakdown = []`），事件流显示「收入 +N（先手贴目）」，规则速查里以「先手贴目」chip 展示档位。见 [skill/annihilation.md](../skill/annihilation.md)。

## 模型评估开关

竞技场跑批（`rl/evaluation/round_robin.py`）默认让全部模型参与每张标准图。地图可以用顶层 `"modelEval": false` 退出模型评估：含模型的批次在组批阶段被跳过并在日志里注明原因，不计成失败批次，算法对算法照跑；`"modelEvalNote": "..."` 是可选的说明文本，原样写进跑批日志。字段只影响竞技场评估链路，引擎、建房与对局规则不受影响；缺省视为参与。

`whirlpool`（星海漩涡）是首例：无回合上限 + 只能从港口出兵 + 六条旋臂被 blocker 隔断（纯陆地连通分量 7 块，两个总部之间至少砸穿 4 面墙），当前模型的策略不会先破墙再进攻，模型对局跑满回合全是平局。背景见 [rl/docs/RELEASE_NOTES.md](../rl/docs/RELEASE_NOTES.md) 2026-10-31 两条记录。

## 歼灭规则字段（歼灭模式 / 歼灭+同时）

歼灭模式地图另外声明 `mode: "annihilation"`、`annihilation.artillery`，并让每个 `spawnSlots[]` 通过 `controlPointId` 关联一个唯一出生据点（地图至少要有一个据点，否则加载报错）；歼灭+同时地图声明 `mode: "royale"` 时同样**必须**携带 `annihilation.artillery` 与据点绑定的出生槽（`minimumSafeRadius` 允许为 0，即最终只剩中心一格安全）。

炮火参数包含首次生效轮次 `startRound`、收缩间隔 `intervalRounds`、每轮伤害 `damage` 和最终安全半径 `minimumSafeRadius`。内置地图 `artillery-zone`（炮火禁区）支持 2、3、6 人，采用六向旋转对称出生布局，共 20 轮：第 1–4 轮争夺内圈补给点，第 5–12 轮利用额外收入扩军、外圈与内圈据点依次被炮火覆盖，第 13 轮起安全区收缩至最终半径 1、在内圈核心决胜，第 20 轮仍未分胜负则按裁决分收尾。炮火在第 4 轮预告、第 5 轮首次收缩，此后每两轮收缩一层，至第 13 轮到达最终安全半径 1。地图编辑器为这两类地图提供缩圈预览滑块，拖动可按轮次查看危险区与下一轮将被覆盖的那一圈；预览只是编辑器里的本地视图，不写入导出 JSON。

## 迷雾字段

迷雾+同时地图声明 `mode: "fog"` 与顶层 `fog`（fog 图必须带 `fog` 块，`vision` / `revealFromRound` 可省略）。视野只影响“玩家能看到哪些敌方单位”，地形、总部位置/HP、据点归属始终公开；保密由服务端按观者投影实现，不是地图字段、也不是前端遮罩。事件披露同样按发生时刻的视野固化：写入时即为每个观者决定可见内容，后续揭雾不回填历史事件；对局结束（`phase === "game_over"`）后 public 公开全量，不再受该投影限制。

```json
{
  "mode": "fog",
  "fog": {
    "vision": { "scout": 4, "ranger": 3, "infantry": 2, "support": 2, "heavy": 1 },
    "revealFromRound": null
  },
  "modelEval": false
}
```

- `fog.vision` 的键只能是五种兵种（`scout` / `ranger` / `infantry` / `support` / `heavy`），值为 `0..8` 的整数；缺省兵种落默认值：侦察 4、游侠 3、步兵 2、支援 2、重装 1。`0` 表示该兵种不提供视野（自身所在格仍可见）。
- 总部与己方据点各提供 1 格视野；视线被 `blocker` 遮挡（不含起点/终点），`water` 不挡，地图外/不可用格视为挡。
- `fog.revealFromRound` 为 `null`（全程迷雾）或 `>= 1` 的整数；地图有 `maxTurns` 时不得大于它。到达该轮时玩家自己的视野全开（public 状态仍按安全投影）；`phase === "game_over"` 后 public 也全量公开，与观战同权。
- `fog` 字段只允许出现在 `mode === "fog"` 的图上；非 fog 图出现 `fog` → 加载错误（错误信息带 `Map "<id>".fog...` 前缀）。
- fog 图**禁止** `annihilation` 与 `balance.komi`；必须有总部与出生槽（总部可随 `spawnSlots[].headquarters` 声明）；`controlPoints` 允许。动作点仍由 `balance.actionsPerTurn` 决定。
- 支持人数（`supportedPlayerCounts`）按图生效：`fog-harbor` 与 `fog-paths` 为 `[2]`，`fog-crossing` 为 `[3]`，`dual-lanes` 的 fog 变体与 `trench-run` 的 fog / royale 变体为 `[2]`，`standoff` 的 fog 变体沿用地图的 `[2, 3, 6]`；未显式声明时由 `layouts` 推导。
- 随机地图明确拒绝 `random.mode: "fog"`（本期不生成随机迷雾图，报错信息会提示改用内置 fog 图）。
- fog 专用图设 `modelEval: false`：RL 模型不参评迷雾（含模型的批次跳过、算法对算法照跑，见 [STATS.md](STATS.md)）；多模式图沿用图级开关。迷雾自 4.2.0 起进入竞技场的算法对算法跑批与分榜，其余变体自 4.1.10 起进入：评估控制台把多模式图在每个可评估模式下各列一条（非默认变体带模式后缀），`dual-lanes` 同时出现在顺序池、同时池与迷雾池，`trench-run` 同时出现在顺序歼灭池、歼灭+同时池与迷雾池，`standoff` 自 4.2.1 起同时出现在同时池与迷雾池，命令行用 `--mode` 选变体；不指定模式时仍按地图默认 `mode` 归池。变体的大厅建房不受影响，字段本身仍按上节规则生效。

首批内置地图（数值以 `maps/*.json` 为准）：

| mapId | 中文名 | 人数 | 地图半径 | `maxTurns` | 揭雾 | AP |
|---|---|---|---:|---:|---|---:|
| `fog-harbor` | 雾港 | 2 | 8 | 20 | 全程（`revealFromRound: null`） | 6 |
| `fog-paths` | 雾径寻庭 | 2 | 6 | 20 | 全程（`revealFromRound: null`） | 5 |
| `fog-crossing` | 雾渡 | 3 | 9 | 24 | 最后 3 轮（`revealFromRound: 22`，即 `maxTurns - 2`） | 6 |
| `dual-lanes`（fog 变体） | 双线抉择 | 2 | 8 | 15 | 全程（`revealFromRound: null`） | 5 |
| `trench-run`（fog 变体） | 战壕 | 2 | 8 | 20 | 最后 3 轮（`revealFromRound: 18`，即 `maxTurns - 2`） | 5 |
| `standoff`（fog 变体） | 对峙之地 | 2 / 3 / 6 | 5 | 18 | 最后 3 轮（`revealFromRound: 16`，即 `maxTurns - 2`）；视野按图压缩为 3/2/2/1/1 | 5 |

地图编辑器提供迷雾+同时与 `fog` 配置区（五兵种视野、揭雾轮次），导出 JSON 必须先通过与服务端加载器相同的校验：非 fog 图不得带 `fog`，fog 图不得带 `komi` / `annihilation`，`revealFromRound` 不得超出 `maxTurns`。

## 地形与据点

未列在 `terrainCells` 的可用格默认为 `plain`。地图编辑器支持添加和移除地块，并可维护 2–8 个出生槽及对应人数布局；移除包含对象的格子会被阻止，避免隐式丢失配置。

用「选择」工具按住并拖动，可直接移动总部 / 出生点、据点、初始单位，或把水域 / 阻挡地形挪到另一格，不必先删除再重新放置。拖动时目标格会按合法 / 非法着色：地形只能挪到既无对象也无地形的空白平地；对象不能落到地图外或已有固定对象的格子。被拒绝时会提示原因，原位置保持不变。对象可以落在水域 / 阻挡上：出生槽地图（歼灭 / 迷雾等）的校验列表与服务端加载会把「对象压在不可通行地形上」标为错误，导出前需修正；非出生槽写法（`headquarters` + `startingUnits`）的地图两边都不检查，需自行确认对象都在平地上。

编辑器支持撤销 / 重做（`Ctrl+Z` / `Ctrl+Shift+Z`，输入框内不抢占文本编辑），最多保留 60 步。底部校验列表里带坐标或下标的错误可以点击，编辑器会自动选中对应的格子或对象。

每个据点必须写 `kind`：`supply`（补给站）、`forward_base`（前线基地）、`repair`（维修站）——不存在无类型的「普通据点」。据点 `id` 必须在整张地图内唯一；`balance.controlPointTypes` 必须完整配置三种类型的 `income`、`deployDiscount`、`repairAmount`（含地图未用到的类型）。裁决分始终按据点数量计算，不按据点类型加权。
