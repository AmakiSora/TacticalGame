# fog-lattice（雾格算法）测试报告

> 算法档案见 [fog-lattice.md](../algorithms/fog-lattice.md)。
> 本报告只记录实际执行过的测试与来源明确的数据；未运行的项目标明「未运行」。4.2.8 统一整理时新增本报告，
> 测试覆盖接口边界、只读投影源码守卫、隐藏信息公平、真实引擎整轮 / 整局合法性与性能。

## 测试环境

| 项 | 值 |
|---|---|
| 日期 | 2027-01-01（Asia/Shanghai） |
| 代码版本 | 分支 `release/4.2.8`，统一整理工作区 |
| Node.js | v24.16.0 |
| 平台 | Windows x64，ESM + TypeScript 引擎源码通过 `node --import tsx` / vitest 直驱 |
| 引擎 | 真实 `src/engine/`（`startGame` / `commitAndMaybeResolve` / `planning.ts` / `simultaneous.js`）+ `sanitizeGameForResponse` 玩家视角投影 |
| 算法 | `fog-lattice` v1（`algo_fog-lattice@v1`），默认参数，48ms 软截止 |

## 自动化测试

新增 / 扩充的测试文件在 `npx vitest run tests/algorithms/fog-lattice.test.ts --maxWorkers=2` 下通过：

| 文件 | 用例 | 覆盖 |
|---|---:|---|
| `tests/algorithms/fog-lattice.test.ts` | 19 | 接口守卫（非 fog / 缺 owner / 已提交 / AP 耗尽 / 终局 / 缺 fog 字段 / 空输入）；同视角两次决策一致与动作契约；`builtin/fog-lattice.mjs` 与 `lib/fog-lattice/index.mjs` 源码不触碰全量 / 旁路接口与随机源；6 种布局两轮零非法、队列不超 AP；6 种布局真实引擎整局零非法并正常终局；`standoff` 3 人 fog 整局；隐藏敌军真实站位改变而投影不变时决策不变；揭雾后不瞄准残影格；单轮 decide 墙钟 < 100ms |
| `tests/algorithms/registry.test.ts` | 14 | 注册表模式声明、三人支持与 `fog-lattice` 注册断言（既有用例） |

测试图池覆盖：`fog-harbor` 2p、`fog-paths` 2p、`fog-crossing` 3p、`trench-run` fog 2p、`dual-lanes` fog 2p、`standoff` fog 2p，另加 `standoff` 3p 整局。

## 真实引擎 smoke

命令：`node --import tsx script/fog-lattice-arena.mjs`（默认 `fog-harbor`、种子 20261231、2 人对 `fog-scout`）：

```json
{
  "mapId": "fog-harbor",
  "seed": 20261231,
  "winner": "player_a",
  "rounds": 9,
  "illegal": [],
  "p50": 0.1819,
  "p95": 5.3711,
  "max": 14.3969
}
```

`player_a` 使用 `fog-lattice`，9 轮正常终局、0 非法动作；耗时单位 ms。

## 竞技场快照（非本次新跑）

4.2.8 迷雾竞技场（2026-12-31，8 个算法 × 5 图 × 每对 24 局，合计 3360 局；来源 `public/data/arena-leaderboard.json`）：

| 指标 | 数值 |
|---|---:|
| 局数 | 840 |
| 胜 / 负 / 平 | 805 / 33 / 2 |
| 胜率 | 95.8% |
| 评分（混合对手池） | 2206 |
| 平均决策耗时 | 1.61 ms |

该快照是混合对手池数据，不是单挑胜率；实时战绩以 `/arena.html` 为准。本次统一整理未改动 `fog-lattice` 算法行为（仅迁移私有库路径并补测试 / 文档）。

## 未运行 / 未覆盖

- 未针对 `fog-lattice` 单独重跑 100 局级跨算法矩阵（4.2.8 竞技场快照来自既有榜单数据）；
- 未单独验证旋转 / 镜像等变（当前未声明等变契约）；
- 未对 `standoff` 6 人布局做注册 / 压力测试（注册表只声明 `[2, 3]`）；
- 未覆盖 `trench-run` 等走廊图的爆破动作（算法当前不生成 `demolish`）。
