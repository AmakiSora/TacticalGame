// algorithms/lib/sonar/memory.mjs
//
// 声呐算法的进程内短期记忆：按 (gameId, owner) 隔离，有界（LRU 淘汰），只保存能从**玩家视角**
// 逐步累积的公开/可见信息——上一轮的残影、公开补给与据点归属的逐轮快照、己方单位上一轮的血量、
// 对手风格权重与上一轮缓存的本轮计划。进程重启或无记忆时，算法退化为只用当前观察照常决策
//（信念少了历史项、计划重新搜索），不会失效。
//
// 不保存也不推断任何隐藏状态：所有条目都来自服务端投影过的 game.units / fog.lastSeen /
// resources / controlPoints / headquarters / players[owner].stats。

const LIMIT = 256;
const store = new Map();

export function memoryFor(gameId, owner) {
  const key = `${gameId}|${owner}`;
  let memory = store.get(key);
  if (memory) {
    // 刷新 LRU 顺序。
    store.delete(key);
    store.set(key, memory);
    return memory;
  }
  if (store.size >= LIMIT) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  memory = {
    round: null,
    tracks: new Map(),
    ghosts: [],
    supplies: {},
    cpOwners: {},
    hold: {},
    holdRounds: {},
    myUnits: new Map(),
    myHqHp: null,
    enemyHqHp: {},
    plan: null,
    opponent: {},
    history: [],
  };
  store.set(key, memory);
  return memory;
}

/** 测试用：清空全部记忆。 */
export function clearMemory() {
  store.clear();
}

/** 测试/诊断用：当前记忆条目数。 */
export function memorySize() {
  return store.size;
}

/** 对手风格权重（attack / capture / defend），缺省均匀并保留地板。 */
export function opponentModel(memory, playerId) {
  let model = memory.opponent[playerId];
  if (!model) {
    model = {
      weights: { attack: 1 / 3, capture: 1 / 3, defend: 1 / 3 },
      prediction: null,
      rounds: 0,
    };
    memory.opponent[playerId] = model;
  }
  return model;
}

export const POLICY_NAMES = Object.freeze(['attack', 'capture', 'defend']);
export const WEIGHT_FLOOR = 0.08;
