# fog-lattice - 雾格算法
Powered by: GPT6.3Astra-medium-Codex

Duration: 36 minutes 32 seconds

## 身份与命名

“雾格”指算法把六角地图上的可见格、残影可达域和战略目标统一成离散概率格网。实现位于 algorithms/builtin/fog-lattice.mjs，注册键是 fog-lattice，参与者 ID 为 algo_fog-lattice@v1，只支持 fog，当前声明支持 2 / 3 人。

## 决策架构

每次调用只消费服务端玩家投影。已知单位来自 game.units，敌方残影来自 game.fog.lastSeen，隐藏单位不会被补进真实候选。残影按一轮保留规则衰减，按兵种移动范围扩散到不可见可达格，并把朝我方总部的推进倾向、静止概率和未知策略留在分布中。

算法生成包含攻击、治疗、移动和部署的整轮计划。队列前缀按 horizon 的计划投影规则校验，束搜索保留 7 个分支。每轮使用四个敌方情景，最终用期望收益、最坏情景和行动分数的加权值选择计划，当前调用返回下一步。

评估函数同时考虑总部伤害、总部生存、击杀、兵力价值、控制点流量和信息获取。三人局保留逐敌座位风险与领先者惩罚。代码只读取投影视角字段，没有观战令牌、全量快照、隐藏队列、随机内部状态或网络/文件操作。

## 性能与限制

调用设置 48ms 软截止，并在束扩展、敌方情景和候选循环检查单调时钟。空间复杂度为 O(C² + B*A*K + S*A*K)。残影扩散是基于兵种移动范围和公开距离场的近似，战斗模拟使用期望伤害，真实引擎仍按每次掷骰结算。

## 测试与复现

构建与单测使用 npm run build && npm test -- --run tests/algorithms/registry.test.ts。真实引擎跑批使用 node --import tsx script/fog-lattice-arena.mjs 100 20261231 fog-scout,random-fog fog-harbor:2 temp/lattice。跑批脚本记录每次 decide 耗时、节点、模拟、命中、截断、非法和失败动作，压缩失败样本写入 temp/lattice。跨算法百局跑批在本次交付前未运行。
