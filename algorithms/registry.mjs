// algorithms/registry.mjs
//
// 算法注册表：管理所有可用的算法

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { rulesKey } from './lib/mode-rules.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * 已注册的算法映射表
 * key: 算法名称
 * value: 算法模块路径（相对于 algorithms/ 目录）
 */
export const ALGORITHMS = {
  greedy: './builtin/greedy.mjs',
  random: './builtin/random.mjs',
  'random-annihilation': './builtin/random-annihilation.mjs',
  'random-royale': './builtin/random-royale.mjs',
  mcts: './builtin/mcts.mjs',
  threat: './builtin/threat.mjs',
  field: './builtin/field.mjs',
  verdict: './builtin/verdict.mjs',
  'random-sim': './builtin/random-sim.mjs',
  'random-fog': './builtin/random-fog.mjs',
  'fog-scout': './builtin/fog-scout.mjs',
  'fog-lattice': './builtin/fog-lattice.mjs',
  'fog-weaver': './builtin/fog-weaver.mjs',
  mistgambit: './builtin/mistgambit.mjs',
  penumbra: './builtin/penumbra.mjs',
  sonar: './builtin/sonar.mjs',
  'veiled-objective': './builtin/veiled-objective.mjs',
  'dest-prob': './builtin/dest-prob.mjs',
  kriegspiel: './builtin/kriegspiel.mjs',
  'matrix-eq': './builtin/matrix-eq.mjs',
  prism: './builtin/prism.mjs',
  tempo: './builtin/tempo.mjs',
  'tempo-weave': './builtin/tempo-weave.mjs',
  horizon: './builtin/horizon.mjs',
  shrinkroll: './builtin/shrinkroll.mjs',
  vortex: './builtin/vortex.mjs',
  echelon: './builtin/echelon.mjs',
  apex: './builtin/apex.mjs',
  crucible: './builtin/crucible.mjs',
  sovereign: './builtin/sovereign.mjs',
  parallax: './builtin/parallax.mjs',
  ark: './builtin/ark.mjs',
  bastion: './builtin/bastion.mjs',
};

/**
 * 算法展示元数据（displayName/description/version/modes）。
 * 这是算法中文名、描述、**当前版本**与**支持模式**的唯一来源：线上 bot 清单
 * （src/api/bots.ts）、竞技场排行榜与评估控制台（script/generateArenaLeaderboard.mjs、
 * /api/arena/*）都从这里取，勿再另立清单（历史上双份同步出过前后端选项不一致的问题）。
 *
 * modes 声明算法可参与的对局模式（standard / simultaneous / royale / annihilation / fog），
 * 4.1.2 起各条先展开成规则轴再匹配（algorithmSupportsRules），未来同一轴组合的新预设
 * 不需要回头改算法声明。现有 modes 取值与可选范围不变。
 * 全链路强制隔离、不同规则组合不能混用：大厅 bot 接口（src/api/bots.ts）、REST runner
 * （algorithms/runner.mjs）、进程内评估 decide 通道（rl/training/local-worker.ts）
 * 与竞技场跑批发现（rl/evaluation/round_robin.py）都按它校验/过滤。缺省视为
 * ['standard']。fog 自 4.2.0 起进入竞技场跑批与分榜（仅内置算法对算法；decide 通道在
 * fog 局按座位做服务端投影），RL 模型仍不参评，fog 图保持 modelEval: false。
 *
 * playerCounts 声明算法可参与的参赛人数（目前为 2 / 3），缺省视为 [2]；
 * 三人榜与三人跑批只纳入声明含 3 的算法。
 *
 * version 是算法的"当前版本"标注，进入竞技场参与者 id（algo_<name>@<version>）：
 * 算法实现被改进后升版时改这里（如 'v1' → 'v2'），此后新对局记在新版本 id 下，
 * 历史战绩仍归属旧版本 id。注意旧版本 id 必须继续在榜单注册表里可解析——若旧版
 * 实现不再保留，需像模型退役（RETIRED_VERSIONS）一样显式处理，否则其历史对局会
 * 因"未知参与者"被 loadMatches 过滤掉。
 */
export const ALGORITHM_META = {
  parallax: { displayName: '视差算法', description: '顺序：独立整回合行动组合搜索、反击情景检验与配置驱动的地图路径规划', version: 'v1', modes: ['standard'], playerCounts: [2, 3] },
  greedy: { displayName: '贪心算法', description: '攻击 > 治疗 > 爆破 > 部署 > 移动', version: 'v1', modes: ['standard'], playerCounts: [2, 3] },
  random: { displayName: '随机算法', description: '从所有合法动作中随机选择', version: 'v1', modes: ['standard'], playerCounts: [2, 3] },
  'random-annihilation': { displayName: '歼灭随机算法', description: '歼灭：从所有合法动作中随机选择，跳过炮火危险区内的部署与治疗', version: 'v1', modes: ['annihilation'], playerCounts: [2, 3] },
  'random-royale': { displayName: '同时随机算法（歼灭+同时）', description: '歼灭+同时：从所有合法计划动作中随机入队，随后提交', version: 'v1', modes: ['royale'], playerCounts: [2, 3] },
  mcts: { displayName: '蒙特卡洛树搜索', description: '蒙特卡洛树搜索：模拟推演选择最优动作', version: 'v1', modes: ['standard'], playerCounts: [2, 3] },
  threat: { displayName: '威胁感知算法', description: '威胁图统一效用评估：集火斩杀、避险走位', version: 'v1', modes: ['standard'], playerCounts: [2, 3] },
  field: { displayName: '势场算法', description: '连续势场塑形：斥力井+引力井，风筝走位、分头抢点', version: 'v1', modes: ['standard'], playerCounts: [2, 3] },
  verdict: { displayName: '裁决线算法', description: '从终局倒推攻城排程与期限，全动作按裁决分计价', version: 'v2', modes: ['standard'], playerCounts: [2, 3] },
  'random-sim': { displayName: '同时随机算法', description: '同时回合：从所有合法计划动作中随机选择入队，随后提交', version: 'v2', modes: ['simultaneous'], playerCounts: [2, 3] },
  'random-fog': { displayName: '迷雾随机算法', description: '迷雾+同时：从所有合法计划动作中随机选择入队（含残影盲射），随后提交', version: 'v1', modes: ['fog'], playerCounts: [2, 3] },
  'fog-scout': { displayName: '迷雾侦察算法', description: '迷雾+同时：视野内交战与残影盲射，侦察前压、据点争夺与总部攻防', version: 'v1', modes: ['fog'], playerCounts: [2, 3] },
  'fog-lattice': { displayName: '雾格算法', description: '迷雾+同时：残影概率扩散、整轮束搜索与多情景攻防推演', version: 'v1', modes: ['fog'], playerCounts: [2, 3] },
  'fog-weaver': { displayName: '雾织算法', description: '迷雾+同时：残影概率信念、对手策略情景与限时联合队列束搜索', version: 'v1', modes: ['fog'], playerCounts: [2, 3] },
  mistgambit: { displayName: '雾弈算法', description: '迷雾+同时：信念条件整轮联合规划、多情景同步推演、对手画像与风险调整', version: 'v1', modes: ['fog'], playerCounts: [2, 3] },
  penumbra: { displayName: '半影算法', description: '迷雾+同时：概率信念与对手策略建模、多情景同步分步模拟的整轮联合规划与风险约束', version: 'v1', modes: ['fog'], playerCounts: [2, 3, 6] },
  sonar: { displayName: '声呐算法', description: '迷雾+同时：残影回波信念定位、多情景对手推演、整轮联合计划束搜索与裁决投影风险控制', version: 'v1', modes: ['fog'], playerCounts: [2, 3] },
  'veiled-objective': { displayName: '帷筹算法', description: '迷雾+同时：残影信念扩散、整轮前缀联合规划与裁决导向攻防评分', version: 'v1', modes: ['fog'], playerCounts: [2, 3] },
  'dest-prob': { displayName: '落点概率算法', description: '同时回合分步：建模敌军落点概率，预测射击并规避目的格冲突', version: 'v2', modes: ['simultaneous'], playerCounts: [2, 3] },
  kriegspiel: { displayName: '兵棋推演算法', description: '同时回合：分步结算 rollout + 整份计划联合搜索 + 风险规避', version: 'v2', modes: ['simultaneous'], playerCounts: [2, 3] },
  'matrix-eq': { displayName: '矩阵均衡算法', description: '同时回合：计划组合矩阵博弈 + CFR 均衡混合 + 事件史实证校正', version: 'v2', modes: ['simultaneous'], playerCounts: [2, 3] },
  prism: { displayName: '棱镜算法', description: '同时回合：多情境联合队列束搜索 + 同步结算镜像 + 风险约束终局评分', version: 'v1', modes: ['simultaneous'], playerCounts: [2, 3] },
  tempo: { displayName: '时序掌控算法', description: '同时回合：敌方剧本逐拍投影 + 威胁时间线避险 + 裁决地平线姿态调节', version: 'v1', modes: ['simultaneous'], playerCounts: [2, 3] },
  'tempo-weave': { displayName: '经纬算法', description: '同时回合：任务竞价、变长行动排程与总部生存期限约束', version: 'v1', modes: ['simultaneous'], playerCounts: [2, 3] },
  horizon: { displayName: '视界算法', description: '同时回合：分步结算镜像 + 多轮视界投影胜率评估 + 同构对手场景 + 束搜索 + 对抗探针', version: 'v1', modes: ['simultaneous'], playerCounts: [2, 3] },
  shrinkroll: { displayName: '缩圈推演算法', description: '歼灭：回合内束搜索 + 缩圈时间线推演 + 轮界裁决投影', version: 'v1', modes: ['annihilation'], playerCounts: [2, 3] },
  vortex: { displayName: '旋涡算法', description: '歼灭：炮火收缩圈预判疏散、稳杀集火、走位风筝与激进补员', version: 'v1', modes: ['annihilation'], playerCounts: [2, 3] },
  echelon: { displayName: '雁阵算法', description: '歼灭+同时：落点扩散预报 + 精确击杀概率 + 炮火圈生存调度的逐拍效用决策', version: 'v1', modes: ['royale'], playerCounts: [2, 3] },
  apex: { displayName: '绝境算法', description: '歼灭+同时：缩圈时空寻路、兵力配比、多情境同步束搜索与对抗校验', version: 'v1', modes: ['royale'], playerCounts: [2, 3] },
  crucible: { displayName: '熔炉算法', description: '歼灭：整回合束搜索、对抗集火回推与缩圈时间线逃逸推演', version: 'v1', modes: ['annihilation'], playerCounts: [2, 3] },
  sovereign: { displayName: '统御算法', description: '歼灭：概率齐射竞价、多轮炮火逃逸与协同让行开路，动态权衡兵力和部署窗口', version: 'v1', modes: ['annihilation'], playerCounts: [2, 3] },
  ark: { displayName: '方舟算法', description: '歼灭+同时：独立安全格容量分配、行动组合调度与缩圈增援负担评估', version: 'v1', modes: ['royale'], playerCounts: [2, 3] },
  bastion: { displayName: '堡垒算法', description: '歼灭+同时：击杀价值与位置安全的效用权衡，威胁暴露与缩圈炮火约束下的逐拍规划', version: 'v1', modes: ['royale'], playerCounts: [2, 3] },
};

/**
 * 历史算法版本：只用于榜单/统计解析旧对局，不参与大厅、不加载模块。
 * 升版时把旧版本登记在这里；否则 `collectRegistry` 只注册当前版本，
 * 旧 id 的对局会被 `loadMatches` 当作「未知参与者」丢掉。
 * 条目字段与 `ALGORITHM_META` 对齐（displayName/description 可省略）。
 * 当前为空：verdict v1 已下线，登记与对局一并移除。
 */
export const ALGORITHM_HISTORY = {};

/**
 * 加载指定的算法模块
 * @param {string} name - 算法名称
 * @returns {Promise<object>} 算法模块的 default export
 * @throws {Error} 如果算法不存在
 */
export async function loadAlgorithm(name) {
  const relativePath = ALGORITHMS[name];
  if (!relativePath) {
    const available = Object.keys(ALGORITHMS).join(', ');
    throw new Error(
      `Unknown algorithm: "${name}". Available algorithms: ${available}`
    );
  }

  const fullPath = join(__dirname, relativePath);
  // Windows 需要 file:// URL
  const fileUrl = new URL(`file:///${fullPath.replace(/\\/g, '/')}`);
  const module = await import(fileUrl.href);

  if (!module.default) {
    throw new Error(
      `Algorithm module "${relativePath}" must export a default object`
    );
  }

  return module.default;
}

/**
 * 列出所有可用的算法
 * @returns {Array<string>} 算法名称数组
 */
export function listAlgorithms() {
  return Object.keys(ALGORITHMS);
}

/**
 * 列出算法及其展示元数据（未配置 meta 的算法回退为注册名）。
 * @returns {Array<{name: string, displayName: string, description: string, version: string, modes: string[]}>}
 */
export function listAlgorithmInfo() {
  return listAlgorithms().map(name => ({
    name,
    displayName: ALGORITHM_META[name]?.displayName ?? name,
    description: ALGORITHM_META[name]?.description ?? '',
    version: algorithmVersion(name),
    modes: algorithmModes(name),
    ruleKeys: algorithmRuleKeys(name),
    playerCounts: algorithmPlayerCounts(name),
  }));
}

/**
 * 列出历史算法版本（只用于榜单/统计解析旧对局；不加载模块、不进大厅）。
 * @returns {Array<{name: string, displayName: string, description: string, version: string, modes: string[]}>}
 */
export function listHistoricalAlgorithmInfo() {
  return Object.entries(ALGORITHM_HISTORY).flatMap(([name, versions]) =>
    (versions ?? []).map(entry => ({
      name,
      displayName: entry.displayName ?? ALGORITHM_META[name]?.displayName ?? name,
      description: entry.description ?? ALGORITHM_META[name]?.description ?? '',
      version: entry.version,
      modes: Array.isArray(entry.modes) && entry.modes.length ? entry.modes : algorithmModes(name),
      playerCounts: Array.isArray(entry.playerCounts) && entry.playerCounts.length
        ? entry.playerCounts : algorithmPlayerCounts(name),
      historical: true,
    })));
}

/**
 * 算法当前版本（未显式标注 meta 的算法视为 v1）。
 * @param {string} name - 算法名称
 * @returns {string}
 */
export function algorithmVersion(name) {
  return ALGORITHM_META[name]?.version ?? 'v1';
}

/**
 * 算法声明支持的对局模式（未显式标注视为仅顺序模式）。
 * @param {string} name - 算法名称
 * @returns {string[]}
 */
export function algorithmModes(name) {
  const modes = ALGORITHM_META[name]?.modes;
  return Array.isArray(modes) && modes.length ? modes : ['standard'];
}

/**
 * 算法是否支持指定对局模式（不同模式不能混用算法的判定口径）。
 * @param {string} name - 算法名称
 * @param {string} mode - 对局模式（standard / simultaneous / royale / annihilation）
 * @returns {boolean}
 */
export function algorithmSupportsMode(name, mode) {
  return algorithmSupportsRules(name, mode);
}

/** 算法声明展开后的规则键；顺序固定为 modes 声明顺序，未知模式不进入。 */
export function algorithmRuleKeys(name) {
  return [...new Set(algorithmModes(name).map(rulesKey).filter(Boolean))];
}

/**
 * 按规则轴判断算法能否入座。rules 接受预设名或 { turn, elim, fog }；
 * 缺省 modes 仍只展开 standard（顺序 × 总部），不改变存量算法的可选范围。
 */
export function algorithmSupportsRules(name, rules) {
  const key = rulesKey(rules);
  return key !== null && algorithmRuleKeys(name).includes(key);
}

/** 已验证可参赛的人数；未声明的存量算法仍仅限双人。 */
export function algorithmPlayerCounts(name) {
  const counts = ALGORITHM_META[name]?.playerCounts;
  return Array.isArray(counts) && counts.length ? counts : [2];
}

/**
 * 线上算法 bot 的 bot type（algo_greedy 等），永远指向当前实现，不带版本。
 * 与评估控制台的 `algo:<注册名>` 规格同属"当前版本"空间。
 * @param {string} name - 算法名称
 * @returns {string}
 */
export function algorithmParticipantId(name) {
  return `algo_${name}`;
}

/**
 * 算法在竞技场评估记录（arena/matches.jsonl）、榜单与统计中的参与者 id，
 * 带版本（algo_greedy@v1）：算法升版后历史对局仍归属旧版本 id，
 * 与模型"每个 zip 一个版本一个参与者"的口径对齐。
 * 由 rl/evaluation/round_robin.py 经 discover_algorithms 读取并写入对局记录。
 * @param {string} name - 算法名称
 * @param {string} [version] - 指定版本（历史版本注册用）；缺省取当前版本
 * @returns {string}
 */
export function algorithmVersionedId(name, version = algorithmVersion(name)) {
  return `algo_${name}@${version}`;
}

/**
 * 获取算法的元数据（不加载模块本身）
 * @param {string} name - 算法名称
 * @returns {{name: string, path: string, displayName: string, description: string, version: string, modes: string[]} | null}
 */
export function getAlgorithmMeta(name) {
  const path = ALGORITHMS[name];
  if (!path) return null;
  return {
    name,
    path,
    displayName: ALGORITHM_META[name]?.displayName ?? name,
    description: ALGORITHM_META[name]?.description ?? '',
    version: algorithmVersion(name),
    modes: algorithmModes(name),
    ruleKeys: algorithmRuleKeys(name),
    playerCounts: algorithmPlayerCounts(name),
  };
}

/**
 * 注册新算法（用于外部扩展）
 * @param {string} name - 算法名称
 * @param {string} path - 模块路径（相对于 algorithms/ 目录）
 */
export function registerAlgorithm(name, path) {
  if (ALGORITHMS[name]) {
    console.warn(`Algorithm "${name}" is already registered, overwriting...`);
  }
  ALGORITHMS[name] = path;
}
