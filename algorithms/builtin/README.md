# 算法开发指南

本目录包含用于 TacticalGame 的算法 AI 实现。算法通过 REST API 与游戏服务器交互，可以手动运行或由服务器自动管理。

## 快速开始

### 运行现有算法

```bash
# 启动游戏服务器
npm run dev

# 在浏览器中创建顺序模式游戏，获取 gameId 和 playerToken

# 运行贪心算法
node algorithms/runner.mjs \
  --algorithm greedy \
  --url http://localhost:3100 \
  --game <gameId> \
  --token <playerToken> \
  --side player_a
```

### 可用算法

- **greedy** - 贪心算法：攻击 > 治疗 > 爆破 > 部署 > 移动（顺序模式）
- **random** - 随机算法：从所有合法动作中均匀随机选择（顺序模式）
- **random-annihilation** - 歼灭随机算法：同一轮流枚举 + 炮火危险区部署/治疗过滤（歼灭模式）
- **shrinkroll** - 缩圈推演算法：回合内束搜索 + 缩圈时间线推演 + 轮界裁决投影（歼灭模式）
- **vortex** - 旋涡算法：预判 round+1 炮火收缩圈疏散、威胁图稳杀集火、走位风筝与激进补员（歼灭模式）；档案 [vortex.md](../docs/algorithms/vortex.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#vortex旋涡算法)
- **crucible** - 熔炉算法：整回合束搜索 + 对抗集火回推 + 缩圈时间线逃逸推演（歼灭模式）；档案 [crucible.md](../docs/algorithms/crucible.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#crucible熔炉算法)
- **sovereign** - 统御算法：概率齐射竞价 + 多轮炮火逃逸 + 协同让行与移动爆破（歼灭模式）；档案 [sovereign.md](../docs/algorithms/sovereign.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#sovereign统御算法)
- **echelon** - 雁阵算法：落点扩散预报 + 精确击杀概率集火 + 炮火圈生存调度 + 爆破距离场开路（歼灭+同时）；档案 [echelon.md](../docs/algorithms/echelon.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#echelon雁阵算法)
- **random-royale** - 同时随机算法（歼灭+同时）：从合法计划动作中随机入队，随后提交（歼灭+同时）
- **apex** - 绝境算法：缩圈时空寻路、兵力配比、多情境同步束搜索与对抗校验（歼灭+同时）；档案 [apex.md](../docs/algorithms/apex.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#apex绝境算法)
- **ark** - 方舟算法：安全格容量匹配（Hungarian 最小费用）+ 单/两动作行动点竞价 + 缩圈增援负担评估（歼灭+同时）；档案 [ark.md](../docs/algorithms/ark.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#ark方舟算法)
- **bastion** - 堡垒算法：逐行动点束搜索 + 存活/进攻双向位置价值（威胁暴露、进攻覆盖、接敌梯度、抱团协同）+ 集火斩杀 + 缩圈炮火约束 + 逐步合法性重放（歼灭+同时）；档案 [bastion.md](../docs/algorithms/bastion.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#bastion堡垒算法)
- **mcts** - 蒙特卡洛树搜索：模拟推演选择最优动作（顺序模式）
- **threat** - 威胁感知算法：威胁图统一效用评估，集火斩杀、避险走位（顺序模式）
- **field** - 势场算法：斥力井（敌方火力）+ 引力井（据点/总部）+ 波前距离场，风筝走位、分头抢点（顺序模式）
- **verdict** - 裁决线算法：按引擎裁决权重选"用哪条线赢"（斩首/磨平/裁定），再从终局倒推攻城排程与期限；墙隔断图上用可爆破路径场找拆墙点（顺序模式）；档案 [verdict.md](../docs/algorithms/verdict.md)
- **parallax** - 视差算法：整回合束搜索 + 单位完整激活宏动作 + 对手反击情景检验与终局边界实裁模拟（顺序模式）；档案 [parallax.md](../docs/algorithms/parallax.md)，设计与评估命令见 [开发笔记](../docs/ALGORITHMS_NOTES.md#parallax视差算法)
- **random-sim** - 同时随机算法：从所有合法计划动作中随机选择入队，随后提交（同时回合模式）
- **random-fog** - 迷雾随机算法：从所有合法计划动作中随机选择入队，瞄准点在视野内敌军之外加入 `fog.lastSeen` 残影格（盲射），只消费本人座位的玩家视角（迷雾+同时）；档案 [random-fog.md](../docs/algorithms/random-fog.md)
- **fog-scout** - 迷雾侦察算法：视野内交战 + 残影盲射 + 侦察覆盖 + 座位局部 tie-break，只消费本人座位的玩家视角（迷雾+同时）；档案 [fog-scout.md](../docs/algorithms/fog-scout.md)
- **sonar** - 声呐算法：粒子化敌方信念 + 对手风格情景 + 整轮队列束搜索 + 裁决投影评估，只消费本人座位的玩家视角（迷雾+同时）；档案 [sonar.md](../docs/algorithms/sonar.md)，测试报告 [sonar-report.md](../docs/reports/sonar-report.md)
- **veiled-objective** - 帷筹算法：残影信念扩散与跨轮衰减 + 整轮前缀投影联合校验 + 裁决口径评分（HQ 伤害×5、据点流量）+ 低视野门控攻防，只消费本人座位的玩家视角（迷雾+同时）；档案 [veiled-objective.md](../docs/algorithms/veiled-objective.md)，测试报告 [veiled-objective-report.md](../docs/reports/veiled-objective-report.md)
- **fog-weaver** - 雾织算法：残影概率信念 + 逐对手行为偏好 + 风险情景聚合 + 限时联合队列束搜索，只消费本人座位的玩家视角（迷雾+同时）；档案 [fog-weaver.md](../docs/algorithms/fog-weaver.md)
- **mistgambit** - 雾弈算法：迷雾信念 + 对手策略画像多情景 + 整轮联合束搜索 + 同步结算镜像 + HQ 击杀竞速与风险聚合，只消费本人座位的玩家视角（迷雾+同时，2/3 人注册口径并支持 6 人布局实测）；档案 [mistgambit.md](../docs/algorithms/mistgambit.md)，测试报告 [mistgambit-report.md](../docs/reports/mistgambit-report.md)
- **penumbra** - 半影算法：概率信念与对手策略建模、多情景同步分步模拟的确定性节点预算全深度联合规划与风险约束（迷雾+同时，`playerCounts [2, 3, 6]`）；档案 [penumbra.md](../docs/algorithms/penumbra.md)，测试报告 [penumbra-report.md](../docs/reports/penumbra-report.md)
- **fog-lattice** - 雾格算法：残影概率格扩散 + 束式整轮计划 + 4 情景同步推演（迷雾+同时，软截止 48ms）；档案 [fog-lattice.md](../docs/algorithms/fog-lattice.md)，测试报告 [fog-lattice-report.md](../docs/reports/fog-lattice-report.md)
- **dest-prob** - 落点概率算法（v2）：队列前缀投影 + 同单位多动作 + 地形寻路 + 攻击次数上限，落点分布预测射击、规避目的格冲突（同时回合模式）
- **kriegspiel** - 兵棋推演算法（v2）：整份有序计划按行动点分步真实结算 rollout + 联合搜索 + 风险规避（同时回合模式）
- **matrix-eq** - 矩阵均衡算法：计划组合矩阵博弈 + CFR 均衡混合 + 事件史实证校正（同时回合模式）
- **prism** - 棱镜算法：整轮联合队列束搜索 + 四种对手情境的分步结算镜像 + 风险约束终局评分；无算法依赖、无地图特化（同时回合模式）
- **tempo** - 时序掌控算法：队列位置即结算拍，敌方剧本逐拍投影 + 威胁时间线避险 + 裁决地平线姿态调节（同时回合模式）
- **tempo-weave** - 经纬算法：任务竞价、变长行动排程与总部生存期限约束；零导入、无地图特化（同时回合模式）
- **horizon** - 视界算法：分步结算镜像 + 多轮视界投影（据点到达时间 / 两轮攻城压力 / 威胁场）换算胜率 + 同构对手场景 + 束搜索 + 对抗探针（同时回合模式）

**算法按对局模式注册，不同模式不能混用**：每个算法在注册表 `ALGORITHM_META.modes` 声明支持的模式（缺省视为 `['standard']`）；大厅 bot 接口、`runner.mjs`、评估链路（local-worker / round_robin）都按它拒绝或过滤不匹配的算法，前端"算法类型"下拉也只列出当前对局模式可用的算法。

## 编写自定义算法

### 两种接口

算法可以使用两种接口之一（或同时实现两者，但只有 `playTurn` 会被使用）：

#### 1. 策略接口（推荐）

适合新手和简单算法。每次调用返回一个动作，框架负责执行并刷新状态。

```javascript
// algorithms/builtin/my-algorithm.mjs
export default {
  name: 'my-algorithm',
  description: '我的自定义算法',

  /**
   * 决策函数：返回下一个动作或 null（结束回合 / 同时模式 = 提交计划）
   * @param {object} game - 完整的游戏状态
   * @param {object} utils - 游戏工具函数（见下文）
   * @param {object} [ctx] - 调用上下文；ctx.owner 为算法座位
   *   （同时回合模式没有 turn.currentPlayerId，座位只能从 ctx 拿）
   * @returns {object|null} 动作对象或 null
   */
  async decide(game, utils, ctx) {
    const owner = game.turn?.currentPlayerId ?? ctx?.owner;

    // 示例：攻击射程内的第一个敌人
    const myUnits = utils.livingUnits(game, owner);
    for (const unit of myUnits) {
      if (unit.hasActed) continue;
      const target = utils.bestAttackTarget(game, owner, unit);
      if (target) {
        return {
          type: 'attack',
          payload: {
            attackerId: unit.id,
            targetId: target.entity.id,
          },
        };
      }
    }

    // 没有可用动作，结束回合
    return null;
  }
};
```

**动作格式**：

```javascript
// 攻击（standard：按目标 id）
{ type: 'attack', payload: { attackerId: 'u_123', targetId: 'u_456' } }

// 攻击（simultaneous/royale：瞄准格子，形状合法性按 config.units.<type>.attackShape）
{ type: 'attack', payload: { attackerId: 'u_123', q: 5, r: -3 } }

// 移动
{ type: 'move', payload: { unitId: 'u_123', q: 5, r: -3 } }

// 部署
{ type: 'deploy', payload: { unitType: 'infantry', fromId: 'hq_a', q: 1, r: 0 } }

// 治疗（standard：按目标 id）
{ type: 'heal', payload: { supportId: 'u_123', targetId: 'u_456' } }

// 治疗（simultaneous/royale：瞄准格子，覆盖格上的受伤友方各自结算）
{ type: 'heal', payload: { supportId: 'u_123', q: 2, r: 1 } }

// 爆破
{ type: 'demolish', payload: { unitId: 'u_123', q: 2, r: 1 } }
```

**同时回合模式的额外约束**（详见 `skill/simultaneous.md` 共享骨架与 `skill/royale.md` / `skill/fog.md` 入口）：动作入队不立即执行；队列位置即行动点，第 N 条与所有玩家的第 N 条同时结算；单位可跨行动点多次行动（random-sim、dest-prob、kriegspiel、matrix-eq、prism、tempo、tempo-weave 与 horizon 已适配）；每单位每轮攻击次数受 `balance.attacksPerUnit` 限制（默认 1）；己方队列长度即行动点用量（读 `game.plan.myQueue`，上限 `config.balance.actionsPerTurn`）；`endTurn` 即提交并锁定计划。

#### 2. 完整控制接口

适合需要精细控制回合流程的复杂算法（如 MCTS、minimax）。

```javascript
export default {
  name: 'advanced',
  description: '高级算法：完整回合控制',

  /**
   * 回合控制函数：自己负责整个回合的执行
   * @param {object} game - 当前游戏状态
   * @param {GameApiClient} apiClient - API 客户端
   * @param {object} utils - 游戏工具函数
   */
  async playTurn(game, apiClient, utils) {
    const owner = game.turn.currentPlayerId;

    // 自定义逻辑...
    let state = game;

    // 示例：执行多个动作
    const myUnits = utils.livingUnits(state, owner);
    for (const unit of myUnits) {
      const target = utils.bestAttackTarget(state, owner, unit);
      if (target) {
        await apiClient.attack(unit.id, target.entity.id);
        state = await apiClient.getState(); // 手动刷新状态
      }
    }

    // 必须自己调用 endTurn
    await apiClient.endTurn();
  }
};
```

### 可用的工具函数

`utils` 对象包含以下函数（来自 `algorithms/lib/game-utils.mjs`）：

#### 几何和寻路
- `hexDistance(a, b)` - 六边形距离
- `neighbors(pos)` - 获取相邻格子
- `isPlayable(game, pos)` - 格子是否在可玩区域
- `terrainAt(game, pos)` - 获取地形类型
- `occupantAt(game, pos)` - 获取格子上的单位或总部
- `isEmptyPlain(game, pos)` - 是否为空平地
- `reachableCells(game, unit)` - BFS 寻路，返回单位可到达的格子

#### 单位和玩家
- `livingUnits(game, owner)` - 获取存活单位
- `activeSeats(game)` - 获取活跃玩家席位
- `enemySeats(game, owner)` - 获取敌方席位

#### 目标评估
- `scoreTarget(target)` - 评分目标优先级
- `enemyTargets(game, owner)` - 获取所有敌方目标（单位+总部）
- `bestAttackTarget(game, owner, unit)` - 找到最佳攻击目标
- `nearestEnemyHeadquarters(game, owner, from)` - 最近的敌方总部

#### 据点
- `controlPriority(game, cp)` - 据点优先级
- `cpKindEffect(game, point)` - 据点类型效果
- `movementGoal(game, owner, unit)` - 计算单位移动目标

#### 部署
- `deployOrigins(game, owner)` - 可部署位置（总部+据点）
- `effectiveDeployCost(game, type, origin)` - 实际部署费用（含折扣）

#### 其他
- `actionsRemaining(game)` - 剩余行动点
- `deployDecision(game, owner)` - 部署候选动作（触发条件+稀缺兵种+就近部署源），threat/mcts 共用

### API 客户端方法

当使用完整控制接口时，可用的 `apiClient` 方法：

```javascript
await apiClient.getState()
await apiClient.attack(attackerId, targetId)      // standard：按目标 id
await apiClient.attackCell(attackerId, q, r)      // simultaneous/royale：瞄准格子
await apiClient.move(unitId, q, r)
await apiClient.deploy(unitType, fromId, q, r)
await apiClient.heal(supportId, targetId)         // standard：按目标 id
await apiClient.healCell(supportId, q, r)         // simultaneous/royale：瞄准格子
await apiClient.demolish(unitId, q, r)
await apiClient.endTurn()                         // simultaneous/royale：提交计划
```

所有方法自动处理 429 限流重试。

### 游戏状态结构

`game` 对象包含完整的游戏状态，关键字段：

```javascript
{
  phase: 'active' | 'lobby' | 'game_over',
  winner: null | 'player_a' | ...,
  config: {
    mode: 'standard',
    units: { infantry: {...}, ... },
    balance: { actionsPerTurn: 5, ... }
  },
  turn: {
    currentPlayerId: 'player_a',
    turnNumber: 5,
    actionsUsed: 2
  },
  units: [
    {
      id: 'u_123',
      owner: 'player_a',
      type: 'infantry',
      q: 1, r: 0,
      hp: 80, maxHp: 100,
      alive: true,
      hasMoved: false,
      hasActed: false,
      actionSpent: false,
      moveRange: 3,
      attackRange: 1,
      canCapture: true
    }
  ],
  headquarters: {
    player_a: { id: 'hq_a', owner: 'player_a', q: -5, r: 0, hp: 180, alive: true }
  },
  controlPoints: [
    { id: 'cp_1', name: '中央', q: 0, r: 0, owner: null, kind: 'supply' }
  ],
  resources: {
    player_a: { supplies: 120 }
  },
  cells: [ { q: 0, r: 0, terrain: 'plain' }, ... ],
  map: { ... }
}
```

## 注册算法

编写完算法后，在 `algorithms/registry.mjs` 中注册，并在 `ALGORITHM_META` 里声明展示名与支持模式：

```javascript
export const ALGORITHMS = {
  greedy: './builtin/greedy.mjs',
  random: './builtin/random.mjs',
  'my-algorithm': './builtin/my-algorithm.mjs', // 添加这一行
};

export const ALGORITHM_META = {
  // ...
  'my-algorithm': {
    displayName: '我的算法',
    description: '……',
    version: 'v1',
    modes: ['standard'], // 支持的对局模式；缺省视为 ['standard']，不同模式不能混用
  },
};
```

然后就可以运行：

```bash
node algorithms/runner.mjs --algorithm my-algorithm ...
```

## 最佳实践

1. **使用策略接口**：除非需要精细控制，否则使用 `decide()` 接口更简单
2. **复用工具函数**：`utils` 提供了大量经过测试的工具函数
3. **错误处理**：框架会自动捕获错误并尝试 end-turn
4. **性能**：决策应在 1 秒内完成，避免阻塞游戏
5. **测试**：先用 `--once` 模式测试单回合，再运行完整对局

## 参考资料

- `script/auto-standard-game.mjs` - 完整的决策逻辑参考
- `skill/sequential.md` - 顺序回合共享骨架；`skill/standard.md` - 顺序模式（总部层）规则与决策优先级
- `README.md` - 游戏规则和 API 文档

## 示例：完整控制接口的 MCTS 算法框架

```javascript
export default {
  name: 'mcts',
  description: 'Monte Carlo Tree Search',

  async playTurn(game, apiClient, utils) {
    const owner = game.turn.currentPlayerId;

    // 1. 构建搜索树（模拟游戏状态）
    const root = buildTree(game, owner, utils);

    // 2. MCTS 主循环
    for (let i = 0; i < 1000; i++) {
      const node = select(root);
      const result = simulate(node);
      backpropagate(node, result);
    }

    // 3. 选择最佳动作序列
    const actions = bestPath(root);

    // 4. 执行动作序列
    for (const action of actions) {
      try {
        if (action.type === 'attack') {
          await apiClient.attack(action.payload.attackerId, action.payload.targetId);
        } else if (action.type === 'move') {
          await apiClient.move(action.payload.unitId, action.payload.q, action.payload.r);
        }
        // ... 其他动作类型
      } catch (error) {
        console.error(`Action failed: ${error.message}`);
        break;
      }
    }

    // 5. 结束回合
    await apiClient.endTurn();
  }
};

function buildTree(game, owner, utils) { /* ... */ }
function select(node) { /* ... */ }
function simulate(node) { /* ... */ }
function backpropagate(node, result) { /* ... */ }
function bestPath(root) { /* ... */ }
```
