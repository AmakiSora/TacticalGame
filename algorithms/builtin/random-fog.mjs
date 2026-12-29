// algorithms/builtin/random-fog.mjs
//
// 迷雾随机算法：fog 预设（迷雾+同时 = 同时回合 × 视野迷雾）的随机基线。
// 每轮从所有合法计划动作中随机选一个入队；返回 null 即提交计划（end-turn）。
//
// 迷雾+同时是同时回合语义：动作入队而非立即执行，攻/治瞄准格子，座位由
// ctx.owner 提供。枚举层与同时随机算法 random-sim / random-royale 共用
// algorithms/lib/random-plan.mjs（形状瞄准、队列前缀投影、地形寻路、
// attacksPerUnit、炮火危险区过滤），不另写一套镜像。
//
// 只消费服务端投影后的玩家视角（skill/fog.md）：game.units 只含自己全部单位 + 视野内
// 敌军，game.fog.lastSeen 是本阵营的残影；残影格与可见敌军一起作为随机瞄准点（盲射），
// 不据此反推隐藏单位。评估/竞技场的 decide 通道在 fog 局按座位投影，线上 REST runner
// 拿到的本就是玩家视角，两端口径一致。
//
// 注册为独立条目 random-fog（展示名「迷雾随机算法」、参与者 id `algo_random-fog@v1`），
// 与 simultaneous 的 random-sim、歼灭+同时的 random-royale 分开记战绩。

import { decidePlanAction } from '../lib/random-plan.mjs';

/**
 * 迷雾随机算法主模块
 */
export default {
  name: 'random-fog',
  description: '迷雾+同时：从所有合法计划动作中随机选择入队（含残影盲射），随后提交',

  /**
   * 决策函数：随机选择一个合法计划动作入队；null 表示提交计划。
   */
  async decide(game, utils, ctx) {
    return decidePlanAction(game, utils, ctx);
  },
};
