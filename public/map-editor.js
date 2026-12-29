import './version.js';
import './ui-dialog.js';
import { applyCanvasDprTransform, clientPointToLogical, resizeCanvasForDpr, watchCanvasPixelRatio } from './canvas-dpr.js';
import './error-text.js';

(function initMapEditor(global) {
  const SQRT3 = Math.sqrt(3);
  const HEX_SIZE = 34;
  const PAD = 48;
  // 与观战/玩家棋盘（app.js）一致的地形与阵营配色
  const TERRAIN_COLORS = { plain: '#111923', water: '#183a55', blocker: '#393f46' };
  const SLOT_COLORS = ['#66ccff', '#ff9966', '#9fdf6f', '#d98cff', '#ffd166', '#72e0d1', '#f27a9a', '#a7b7ff'];
  const OWNER_COLORS = { player_a: SLOT_COLORS[0], player_b: SLOT_COLORS[1] };
  const UNIT_TYPES = ['infantry', 'scout', 'heavy', 'ranger', 'support'];
  const UNIT_NAMES = { infantry: '步兵', scout: '侦察兵', heavy: '重装', ranger: '远程兵', support: '支援兵' };
  // 单位规格面板的字段中文名；键名只用于 data-bind 与配置读写，不直接作为界面文案。
  const UNIT_SPEC_NAMES = {
    hp: '生命值',
    attack: '攻击力',
    defense: '防御力',
    moveRange: '移动范围',
    attackRange: '攻击范围',
    healRange: '治疗范围',
    cost: '部署费用',
    healPower: '治疗量',
  };
  const CONTROL_POINT_KINDS = ['supply', 'forward_base', 'repair'];
  const CONTROL_POINT_NAMES = { supply: '补给站', forward_base: '前线基地', repair: '维修站' };
  // 模式谓词：royale = 同时回合结算 × 歼灭规则（无总部/炮火缩圈/打光淘汰），两条轴都要生效。
  // fog = 同时回合骨架 × 视野迷雾：只进同时轴，绝不进歼灭轴（没有炮火缩圈）。
  const isAnnihilationMode = mode => mode === 'annihilation' || mode === 'royale';
  const isSimultaneousMode = mode => mode === 'simultaneous' || mode === 'royale' || mode === 'fog';
  const isFogMode = mode => mode === 'fog';
  const MAP_MODES = ['standard', 'annihilation', 'simultaneous', 'royale', 'fog'];
  const FOG_UNIT_ORDER = ['scout', 'ranger', 'infantry', 'support', 'heavy'];
  const FOG_VISION_DEFAULTS = { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 };
  const FOG_VISION_MAX = 8;
  const FOG_MODEL_EVAL_NOTE = '迷雾+同时不参与 RL 模型评估（竞技场只跑算法对算法，含模型的批次跳过）';
  const BALANCE_KEYS = [
    ['startingSupplies', '初始金币', 0],
    ['baseIncome', '每回合基础收入', 0],
    ['damageVarianceRange', '伤害浮动', 0],
    ['minimumDamage', '最低伤害', 0],
    ['healVarianceRange', '治疗浮动', 0],
    ['actionsPerTurn', '每回合行动点', 1],
    ['attacksPerUnit', '单位每轮攻击上限', 1],
    ['maxTurns', '最大回合', 1],
  ];
  const WEIGHT_KEYS = [
    ['enemyHqDamage', '敌 HQ 伤害'],
    ['ownHqHp', '己方 HQ 血量'],
    ['controlPoint', '据点数量'],
    ['armyValue', '兵力价值'],
    ['supplies', '金币'],
    ['killValue', '击杀价值'],
  ];

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function isValidHex(pos, radius) {
    return Number.isInteger(pos.q) && Number.isInteger(pos.r)
      && Math.max(Math.abs(pos.q), Math.abs(pos.r), Math.abs(-pos.q - pos.r)) <= radius;
  }

  function hexKey(pos) {
    return `${pos.q},${pos.r}`;
  }

  // 轴向六角距离：与 src/engine/hex.ts 的 hexDistance 同式（max 形式，等价于 (|dq|+|dr|+|dq+dr|)/2）。
  function hexDistance(a, b) {
    const dq = a.q - b.q;
    const dr = a.r - b.r;
    const ds = -a.q - a.r - (-b.q - b.r);
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(ds));
  }

  function allCells(radius) {
    const cells = [];
    for (let q = -radius; q <= radius; q++) {
      for (let r = -radius; r <= radius; r++) {
        if (isValidHex({ q, r }, radius)) cells.push({ q, r });
      }
    }
    return cells;
  }

  function playableCells(config) {
    return Array.isArray(config.playableCells) ? config.playableCells : allCells(config.radius);
  }

  // playableCells 的 Set 索引：按配置对象缓存，配置换新对象时自动失效。
  // drawBoard 对每个格子都会查一次，线性扫描在大地图上是 O(格子数²)。
  const playableCellIndex = new WeakMap();

  function playableCellKeys(config) {
    if (!config || typeof config !== 'object') return new Set();
    let keys = playableCellIndex.get(config);
    const source = Array.isArray(config.playableCells) ? config.playableCells : null;
    if (keys && keys.source === source && keys.radius === config.radius) return keys.set;
    const set = new Set(playableCells(config).map(cell => `${cell.q},${cell.r}`));
    keys = { set, source, radius: config.radius };
    playableCellIndex.set(config, keys);
    return set;
  }

  function isPlayableCell(config, pos) {
    return playableCellKeys(config).has(`${pos.q},${pos.r}`);
  }

  function materializePlayableCells(config) {
    if (!Array.isArray(config.playableCells)) config.playableCells = allCells(config.radius);
    return config.playableCells;
  }

  function defaultUnits() {
    return {
      infantry: { hp: 100, attack: 30, defense: 8, moveRange: 3, attackRange: 1, cost: 45, canCapture: true },
      scout: { hp: 65, attack: 16, defense: 4, moveRange: 5, attackRange: 1, cost: 38, canCapture: true },
      heavy: { hp: 150, attack: 38, defense: 13, moveRange: 2, attackRange: 1, cost: 92, canCapture: false },
      ranger: { hp: 72, attack: 44, defense: 3, moveRange: 2, attackRange: 3, cost: 78, canCapture: false },
      support: { hp: 82, attack: 10, defense: 5, moveRange: 3, attackRange: 1, cost: 60, canCapture: false, healPower: 22 },
    };
  }

  function defaultControlPointTypes() {
    return {
      supply: { income: 12, deployDiscount: 0, repairAmount: 0, canDeploy: true },
      forward_base: { income: 8, deployDiscount: 8, repairAmount: 0, canDeploy: true },
      repair: { income: 8, deployDiscount: 0, repairAmount: 10, canDeploy: true },
    };
  }

  function defaultBalance() {
    return {
      startingSupplies: 80,
      baseIncome: 10,
      damageVarianceRange: 3,
      minimumDamage: 1,
      healVarianceRange: 6,
      actionsPerTurn: 5,
      attacksPerUnit: 1,
      maxTurns: 15,
      adjudicationWeights: {
        enemyHqDamage: 4,
        ownHqHp: 2,
        controlPoint: 120,
        armyValue: 2,
        supplies: 0,
        killValue: 0.5,
      },
      controlPointTypes: defaultControlPointTypes(),
    };
  }

  function defaultAnnihilation(radius = 8) {
    return {
      artillery: {
        startRound: 5,
        intervalRounds: 2,
        damage: 25,
        minimumSafeRadius: Math.min(2, Math.max(1, radius - 1)),
      },
    };
  }

  function defaultFog() {
    return {
      vision: { ...FOG_VISION_DEFAULTS },
      revealFromRound: null,
    };
  }

  // 导入时保留越界数值（交给校验器报可读错误），缺失字段按契约默认值补齐；
  // 未知兵种键丢弃，避免导入后留下面板无法清除的校验错误。
  function normalizeFog(input) {
    const src = input && typeof input === 'object' ? input : {};
    const sourceVision = src.vision && typeof src.vision === 'object' ? src.vision : {};
    const vision = {};
    for (const type of FOG_UNIT_ORDER) {
      vision[type] = typeof sourceVision[type] === 'number' && Number.isFinite(sourceVision[type])
        ? sourceVision[type]
        : FOG_VISION_DEFAULTS[type];
    }
    return {
      vision,
      revealFromRound: src.revealFromRound === undefined ? null : src.revealFromRound,
    };
  }

  function createDefaultMapConfig() {
    return {
      mode: 'standard',
      name: '新地图',
      description: '半径8的尖顶六边形战场',
      grid: 'hex',
      orientation: 'pointy',
      radius: 8,
      terrainCells: [],
      controlPoints: [],
      headquarters: {
        player_a: { q: -8, r: 0 },
        player_b: { q: 8, r: 0 },
      },
      startingUnits: [],
      units: defaultUnits(),
      headquartersSpec: { hp: 180, defense: 6 },
      balance: defaultBalance(),
    };
  }

  function numberOrDefault(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  function normalizeAnnihilation(input, radius) {
    const defaults = defaultAnnihilation(radius);
    const artillery = input && typeof input === 'object' && input.artillery && typeof input.artillery === 'object'
      ? input.artillery
      : {};
    return {
      artillery: {
        startRound: numberOrDefault(artillery.startRound, defaults.artillery.startRound),
        intervalRounds: numberOrDefault(artillery.intervalRounds, defaults.artillery.intervalRounds),
        damage: numberOrDefault(artillery.damage, defaults.artillery.damage),
        minimumSafeRadius: numberOrDefault(artillery.minimumSafeRadius, defaults.artillery.minimumSafeRadius),
      },
    };
  }

  function enableSpawnMode(target) {
    if (target.spawnMode && Array.isArray(target.spawnSlots)) return target;
    target.spawnMode = true;
    target.spawnSlots = ['player_a', 'player_b'].map(player => ({
      id: `slot_${player.slice(-1)}`,
      headquarters: { ...target.headquarters[player] },
      startingUnits: (target.startingUnits || [])
        .filter(unit => unit.owner === player)
        .map(({ owner: _owner, ...unit }) => ({ ...unit })),
    }));
    target.layouts = { 2: target.spawnSlots.map(slot => slot.id) };
    return target;
  }

  /**
   * 把基线里的模式专属块（炮火 / 迷雾 / 贴目）按各变体的需要下沉到 modeOverrides。
   * 编辑器只编辑默认模式：更换默认模式时基线会被清理，但其他声明模式可能仍需要这些块
   * （它们的覆盖只写了部分字段，或者根本没写）。不下沉的话旧默认模式的变体就会丢块。
   */
  function sinkModeBlocksIntoOverrides(configured) {
    const overrides = configured.modeOverrides && typeof configured.modeOverrides === 'object'
      ? configured.modeOverrides
      : {};
    configured.modeOverrides = overrides;
    const modes = Array.isArray(configured.supportedModes) ? configured.supportedModes : [configured.mode];
    for (const mode of modes) {
      if (mode === configured.mode || !MAP_MODES.includes(mode)) continue;
      const override = overrides[mode] && typeof overrides[mode] === 'object' ? overrides[mode] : {};
      overrides[mode] = override;
      // 炮火：歼灭规则变体需要；覆盖为 null 表示显式移除，保留作者意图。
      if (isAnnihilationMode(mode) && override.annihilation !== null) {
        if (!override.annihilation || typeof override.annihilation !== 'object') override.annihilation = {};
        override.annihilation.artillery = { ...configured.annihilation?.artillery, ...override.annihilation.artillery };
      }
      // 迷雾：fog 变体需要；与上同理，显式 null 保留。
      if (isFogMode(mode) && override.fog !== null) {
        if (!override.fog || typeof override.fog !== 'object') override.fog = {};
        const baseVision = configured.fog?.vision;
        override.fog.vision = { ...FOG_VISION_DEFAULTS, ...baseVision, ...override.fog.vision };
        if (!('revealFromRound' in override.fog)) {
          override.fog.revealFromRound = configured.fog ? configured.fog.revealFromRound : null;
        }
      }
      // 贴目：顺序变体继承基线贴目；同时类变体必须显式移除。
      if (isSimultaneousMode(mode)) {
        if (!override.balance || typeof override.balance !== 'object') override.balance = {};
        if (!('komi' in override.balance)) override.balance.komi = null;
      } else if ('komi' in (configured.balance || {}) && !('komi' in (override.balance || {}))) {
        if (!override.balance || typeof override.balance !== 'object') override.balance = {};
        override.balance.komi = deepClone(configured.balance.komi);
      }
    }
  }

  /**
   * 新默认模式自带 annihilation / fog 块时，其他变体必须显式写 null 才能通过服务端
   * 逐变体校验。这里只补缺失的键，保留作者已写的 null 或自定义覆盖。
   */
  function ensureVariantBlockOverrides(configured) {
    if (!Array.isArray(configured.supportedModes) || configured.supportedModes.length <= 1) return;
    const overrides = configured.modeOverrides
      && typeof configured.modeOverrides === 'object'
      && !Array.isArray(configured.modeOverrides)
      ? configured.modeOverrides : {};
    configured.modeOverrides = overrides;
    const hasAnnihilation = configured.annihilation !== undefined;
    const hasFog = configured.fog !== undefined;
    for (const mode of configured.supportedModes) {
      if (mode === configured.mode || !MAP_MODES.includes(mode)) continue;
      const override = overrides[mode] && typeof overrides[mode] === 'object' && !Array.isArray(overrides[mode])
        ? overrides[mode] : {};
      overrides[mode] = override;
      if (hasAnnihilation && !isAnnihilationMode(mode) && override.annihilation === undefined) {
        override.annihilation = null;
      }
      if (hasFog && !isFogMode(mode) && override.fog === undefined) {
        override.fog = null;
      }
    }
  }

  function configureMapMode(input, mode, annihilationDraft = null) {
    if (!MAP_MODES.includes(mode)) {
      throw new Error('玩法模式必须是 standard、annihilation、simultaneous、royale 或 fog');
    }
    const configured = deepClone(input);
    const previousMode = input.mode;
    const multiMode = Array.isArray(input.supportedModes) && input.supportedModes.length > 1;
    // 多模式图允许更换默认模式但不丢失其他已声明组合；单模式图仍保持单模式。
    if (multiMode) {
      configured.supportedModes = [mode, ...input.supportedModes.filter(value => value !== mode)];
    } else {
      delete configured.supportedModes;
      delete configured.modeOverrides;
    }
    configured.mode = mode;
    // 旧默认模式的专属块先下沉到它（及其他仍需要它的变体）的覆盖里，再清理基线，否则这些变体会丢块。
    if (multiMode && previousMode !== mode) sinkModeBlocksIntoOverrides(configured);
    if (isAnnihilationMode(mode)) {
      configured.radius = Math.max(2, configured.radius);
      configured.annihilation = normalizeAnnihilation(annihilationDraft || configured.annihilation, configured.radius);
      enableSpawnMode(configured);
    } else if (mode === 'simultaneous' || isFogMode(mode)) {
      // simultaneous / fog 地图也使用总部出生槽布局，但没有炮火配置或出生据点绑定。
      enableSpawnMode(configured);
    } else {
      delete configured.annihilation;
    }
    if (isFogMode(mode)) {
      configured.fog = normalizeFog(configured.fog);
    } else {
      // 其他模式不允许残留 fog 块，否则导出会被服务端 loader 拒绝。
      delete configured.fog;
      delete configured.modelEval;
      delete configured.modelEvalNote;
    }
    if (previousMode !== mode && isSimultaneousMode(mode)) {
      // 顺序贴目只对顺序模式有意义；切到同时类模式（含 royale）后基线不得残留
      // （各顺序变体已在下沉时各自拿到一份）。
      delete configured.balance?.komi;
    }
    if (multiMode) ensureVariantBlockOverrides(configured);
    return configured;
  }

  function updateSpawnControlPointReferences(target, previousId, nextId = null) {
    for (const slot of target.spawnSlots || []) {
      if (slot.controlPointId !== previousId) continue;
      if (nextId) slot.controlPointId = nextId;
      else delete slot.controlPointId;
    }
    return target;
  }

  function normalizeUnitSpec(type, input) {
    const fallback = defaultUnits()[type];
    const src = input && typeof input === 'object' ? input : {};
    const spec = {};
    for (const key of ['hp', 'attack', 'defense', 'moveRange', 'attackRange', 'cost']) {
      spec[key] = numberOrDefault(src[key], fallback[key]);
    }
    if ('healRange' in src) spec.healRange = numberOrDefault(src.healRange, fallback.healRange ?? fallback.attackRange);
    spec.canCapture = typeof src.canCapture === 'boolean' ? src.canCapture : fallback.canCapture;
    if (type === 'support' || 'healPower' in src) spec.healPower = numberOrDefault(src.healPower, fallback.healPower || 0);
    // 同时模式兵种改造字段：编辑器暂不提供编辑 UI，但导入/导出必须保留，避免往返丢失。
    for (const key of ['attackShape', 'healShape']) {
      const shape = src[key];
      if (shape && typeof shape === 'object' && ['single', 'line', 'arc'].includes(shape.type)) {
        spec[key] = { type: shape.type };
        if (Number.isInteger(shape.length)) spec[key].length = shape.length;
      }
    }
    if (typeof src.attackLock === 'boolean') spec.attackLock = src.attackLock;
    return spec;
  }

  function normalizeImportedMap(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('地图 JSON 必须是对象');
    const defaults = createDefaultMapConfig();
    const cfg = deepClone(data);
    const mode = ['annihilation', 'simultaneous', 'royale', 'fog'].includes(cfg.mode) ? cfg.mode : 'standard';
    const radius = Number.isInteger(cfg.radius) && cfg.radius > 0 ? cfg.radius : defaults.radius;
    const normalized = {
      mode,
      ...(Array.isArray(cfg.supportedModes) ? { supportedModes: deepClone(cfg.supportedModes) } : {}),
      ...(cfg.modeOverrides && typeof cfg.modeOverrides === 'object' && !Array.isArray(cfg.modeOverrides)
        ? { modeOverrides: deepClone(cfg.modeOverrides) } : {}),
      name: typeof cfg.name === 'string' && cfg.name ? cfg.name : defaults.name,
      description: typeof cfg.description === 'string' ? cfg.description : defaults.description,
      grid: 'hex',
      orientation: 'pointy',
      radius,
      ...(Array.isArray(cfg.playableCells)
        ? { playableCells: cfg.playableCells.map(cell => ({ q: cell.q, r: cell.r })) }
        : {}),
      terrainCells: Array.isArray(cfg.terrainCells) ? cfg.terrainCells.map(c => ({ q: c.q, r: c.r, terrain: c.terrain || 'plain' })) : [],
      controlPoints: Array.isArray(cfg.controlPoints)
        ? cfg.controlPoints.map((p, i) => ({ id: p.id || `cp_${i + 1}`, name: p.name || `据点 ${i + 1}`, kind: CONTROL_POINT_KINDS.includes(p.kind) ? p.kind : 'supply', q: p.q, r: p.r }))
        : [],
      headquarters: {
        player_a: { ...(cfg.headquarters?.player_a || defaults.headquarters.player_a) },
        player_b: { ...(cfg.headquarters?.player_b || defaults.headquarters.player_b) },
      },
      startingUnits: Array.isArray(cfg.startingUnits)
        ? cfg.startingUnits.map(u => ({ owner: u.owner, type: u.type, q: u.q, r: u.r }))
        : [],
      units: {},
      headquartersSpec: {
        hp: numberOrDefault(cfg.headquartersSpec?.hp, defaults.headquartersSpec.hp),
        defense: numberOrDefault(cfg.headquartersSpec?.defense, defaults.headquartersSpec.defense),
      },
      balance: deepClone(defaults.balance),
      spawnMode: Array.isArray(cfg.spawnSlots),
      spawnSlots: [],
      layouts: {},
      ...(isAnnihilationMode(mode) ? { annihilation: normalizeAnnihilation(cfg.annihilation, radius) } : {}),
      ...(isFogMode(mode) ? { fog: normalizeFog(cfg.fog) } : {}),
    };

    if (normalized.spawnMode) {
      normalized.spawnSlots = cfg.spawnSlots.map((slot, index) => ({
        id: typeof slot.id === 'string' && slot.id ? slot.id : `slot_${index + 1}`,
        headquarters: slot.headquarters && typeof slot.headquarters.q === 'number' && typeof slot.headquarters.r === 'number'
          ? { q: slot.headquarters.q, r: slot.headquarters.r }
          : null,
        ...(typeof slot.controlPointId === 'string' ? { controlPointId: slot.controlPointId } : {}),
        startingUnits: Array.isArray(slot.startingUnits)
          ? slot.startingUnits.map(unit => ({ type: unit.type, q: unit.q, r: unit.r }))
          : [],
      }));
      normalized.layouts = cfg.layouts && typeof cfg.layouts === 'object' ? deepClone(cfg.layouts) : {};
      const first = normalized.spawnSlots[0];
      const second = normalized.spawnSlots[1] || first;
      if (first) {
        const hqA = first.headquarters || { q: -radius, r: 0 };
        const hqB = second.headquarters || { q: radius, r: 0 };
        normalized.headquarters = {
          player_a: { ...hqA },
          player_b: { ...hqB },
        };
        normalized.startingUnits = [
          ...first.startingUnits.map(unit => ({ ...unit, owner: 'player_a' })),
          ...second.startingUnits.map(unit => ({ ...unit, owner: 'player_b' })),
        ];
      }
    } else {
      normalized.spawnSlots = ['player_a', 'player_b'].map(player => ({
        id: `slot_${player.slice(-1)}`,
        headquarters: { ...normalized.headquarters[player] },
        startingUnits: normalized.startingUnits
          .filter(unit => unit.owner === player)
          .map(({ owner: _owner, ...unit }) => ({ ...unit })),
      }));
      normalized.layouts = { 2: normalized.spawnSlots.map(slot => slot.id) };
    }

    for (const type of UNIT_TYPES) normalized.units[type] = normalizeUnitSpec(type, cfg.units?.[type]);
    const sourceBalance = cfg.balance && typeof cfg.balance === 'object' ? cfg.balance : {};
    for (const [key] of BALANCE_KEYS) {
      // maxTurns 的 null 是「无回合上限」哨兵，得原样保留，不能被默认值吃掉。
      normalized.balance[key] = key === 'maxTurns' && sourceBalance[key] === null
        ? null
        : numberOrDefault(sourceBalance[key], defaults.balance[key]);
    }
    // deployFromHq 只在显式 false（禁用总部部署）时保留；缺省/true 一律回到默认允许。
    if (sourceBalance.deployFromHq === false) normalized.balance.deployFromHq = false;
    normalized.balance.adjudicationWeights = {};
    for (const [key] of WEIGHT_KEYS) {
      normalized.balance.adjudicationWeights[key] = numberOrDefault(
        sourceBalance.adjudicationWeights?.[key],
        defaults.balance.adjudicationWeights[key],
      );
    }
    // 据点类型恒有配置；旧无类型地图（无 controlPointTypes）按默认迁移，
    // supply 收入继承原 controlPointIncome 以保持经济不变。
    const legacyControlPointIncome = numberOrDefault(sourceBalance.controlPointIncome, defaults.balance.controlPointTypes.supply.income);
    const sourceTypes = sourceBalance.controlPointTypes && typeof sourceBalance.controlPointTypes === 'object'
      ? sourceBalance.controlPointTypes
      : null;
    normalized.balance.controlPointTypes = {};
    for (const kind of CONTROL_POINT_KINDS) {
      normalized.balance.controlPointTypes[kind] = {
        income: numberOrDefault(sourceTypes?.[kind]?.income, kind === 'supply' ? legacyControlPointIncome : defaults.balance.controlPointTypes[kind].income),
        deployDiscount: numberOrDefault(sourceTypes?.[kind]?.deployDiscount, defaults.balance.controlPointTypes[kind].deployDiscount),
        repairAmount: numberOrDefault(sourceTypes?.[kind]?.repairAmount, defaults.balance.controlPointTypes[kind].repairAmount),
        canDeploy: sourceTypes?.[kind]?.canDeploy !== false,
      };
    }
    if (sourceBalance.comebackSupply && typeof sourceBalance.comebackSupply === 'object') {
      normalized.balance.comebackSupply = {
        startRound: numberOrDefault(sourceBalance.comebackSupply.startRound, 3),
        scoreGapPercent: numberOrDefault(sourceBalance.comebackSupply.scoreGapPercent, 40),
        amountPerRound: numberOrDefault(sourceBalance.comebackSupply.amountPerRound, 20),
      };
    }
    // 先手贴目：只在图里显式写了才保留（缺省 = 历史口径，导入再导出不改变行为）。
    if (sourceBalance.komi && typeof sourceBalance.komi === 'object') {
      normalized.balance.komi = { supplies: numberOrDefault(sourceBalance.komi.supplies, 0) };
    }
    return normalized;
  }

  function sortPositions(list) {
    return [...list].sort((a, b) => a.q - b.q || a.r - b.r);
  }

  function serializeMapConfig(config) {
    const balance = {};
    for (const [key] of BALANCE_KEYS) {
      const raw = config.balance?.[key];
      balance[key] = key === 'maxTurns' && raw === null ? null : Number(raw ?? 0);
    }
    balance.adjudicationWeights = {};
    for (const [key] of WEIGHT_KEYS) balance.adjudicationWeights[key] = Number(config.balance?.adjudicationWeights?.[key] ?? 0);
    if (config.balance?.deployFromHq === false) balance.deployFromHq = false;
    if (config.balance?.comebackSupply) {
      balance.comebackSupply = {
        startRound: Number(config.balance.comebackSupply.startRound),
        scoreGapPercent: Number(config.balance.comebackSupply.scoreGapPercent),
        amountPerRound: Number(config.balance.comebackSupply.amountPerRound),
      };
    }
    // 贴目只在顺序回合有意义：与 annihilation 块同口径，切到同时回合后不再写出残留值，
    // 否则面板既不渲染该字段、校验又会报错，用户没有清除入口。
    if ((config.mode === 'standard' || config.mode === 'annihilation') && config.balance?.komi) {
      balance.komi = { supplies: Number(config.balance.komi.supplies) };
    }
    // 据点类型恒有配置（普通据点已移除），三类型与每个据点的 kind 一律落盘。
    balance.controlPointTypes = {};
    const types = config.balance?.controlPointTypes || defaultControlPointTypes();
    for (const kind of CONTROL_POINT_KINDS) {
      balance.controlPointTypes[kind] = {
        income: Number(types[kind]?.income ?? 0),
        deployDiscount: Number(types[kind]?.deployDiscount ?? 0),
        repairAmount: Number(types[kind]?.repairAmount ?? 0),
      };
      // 与 deployFromHq 同口径：缺省（允许部署）不落盘，仅在勾掉时写出。
      if (types[kind]?.canDeploy === false) balance.controlPointTypes[kind].canDeploy = false;
    }
    const units = {};
    for (const type of UNIT_TYPES) {
      const src = config.units?.[type] || {};
      units[type] = normalizeUnitSpec(type, src);
    }

    const serialized = {
      ...(config.mode !== 'standard' ? { mode: config.mode } : {}),
      // 编辑器本期只编辑默认模式；多模式声明与各模式数值覆盖原样保留，不在导入导出时丢失。
      ...(Array.isArray(config.supportedModes) && config.supportedModes.length > 1
        ? { supportedModes: deepClone(config.supportedModes) } : {}),
      ...(config.modeOverrides && typeof config.modeOverrides === 'object' && Object.keys(config.modeOverrides).length
        ? { modeOverrides: deepClone(config.modeOverrides) } : {}),
      name: String(config.name || ''),
      description: String(config.description || ''),
      grid: 'hex',
      orientation: 'pointy',
      radius: Number(config.radius),
      ...(Array.isArray(config.playableCells)
        ? { playableCells: sortPositions(config.playableCells.map(cell => ({ q: Number(cell.q), r: Number(cell.r) }))) }
        : {}),
      terrainCells: sortPositions((config.terrainCells || [])
        .filter(cell => cell.terrain === 'water' || cell.terrain === 'blocker')
        .map(cell => ({ q: Number(cell.q), r: Number(cell.r), terrain: cell.terrain }))),
      controlPoints: (config.controlPoints || []).map((point, i) => ({
        id: String(point.id || `cp_${i + 1}`),
        name: String(point.name || `据点 ${i + 1}`),
        kind: point.kind || 'supply',
        q: Number(point.q),
        r: Number(point.r),
      })),
      units,
      headquartersSpec: {
        hp: Number(config.headquartersSpec?.hp ?? 0),
        defense: Number(config.headquartersSpec?.defense ?? 0),
      },
      balance,
      ...(isAnnihilationMode(config.mode) && config.annihilation ? { annihilation: deepClone(config.annihilation) } : {}),
      // 迷雾地图不进 RL 模型评估（竞技场自 4.2.0 起只跑算法对算法）：固定落 modelEval:false，与服务端 loader 的开关同口径。
      ...(isFogMode(config.mode)
        ? { fog: normalizeFog(config.fog), modelEval: false, modelEvalNote: FOG_MODEL_EVAL_NOTE }
        : {}),
    };
    if (config.spawnMode) {
      serialized.spawnSlots = (config.spawnSlots || []).map((slot, index) => ({
        id: String(slot.id || `slot_${index + 1}`),
        headquarters: { q: Number(slot.headquarters?.q), r: Number(slot.headquarters?.r) },
        ...(typeof slot.controlPointId === 'string' ? { controlPointId: slot.controlPointId } : {}),
        startingUnits: (slot.startingUnits || []).map(unit => ({
          type: unit.type,
          q: Number(unit.q),
          r: Number(unit.r),
        })),
      }));
      serialized.layouts = Object.fromEntries(Object.entries(config.layouts || {})
        .filter(([, slots]) => Array.isArray(slots))
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([count, slots]) => [count, [...slots]]));
    } else {
      serialized.headquarters = {
        player_a: { q: Number(config.headquarters?.player_a?.q), r: Number(config.headquarters?.player_a?.r) },
        player_b: { q: Number(config.headquarters?.player_b?.q), r: Number(config.headquarters?.player_b?.r) },
      };
      serialized.startingUnits = (config.startingUnits || []).map(unit => ({
        owner: unit.owner,
        type: unit.type,
        q: Number(unit.q),
        r: Number(unit.r),
      }));
    }
    return serialized;
  }

  function validateSingleMapConfig(config, id = 'map', errors = []) {
    const c = config && typeof config === 'object' ? deepClone(config) : {};
    if (Array.isArray(c.spawnSlots)) {
      const first = c.spawnSlots[0];
      const second = c.spawnSlots[1] || first;
      c.headquarters = c.headquarters || {
        player_a: first?.headquarters,
        player_b: second?.headquarters,
      };
      c.startingUnits = c.startingUnits || [
        ...(first?.startingUnits || []).map(unit => ({ ...unit, owner: 'player_a' })),
        ...(second?.startingUnits || []).map(unit => ({ ...unit, owner: 'player_b' })),
      ];
    }
    const mapName = `Map "${id}"`;
    let playableKeys = null;
    function record(value, ctx) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${ctx} must be an object`);
        return {};
      }
      return value;
    }
    function str(obj, key, ctx) {
      if (typeof obj[key] !== 'string' || obj[key].length === 0) errors.push(`${ctx}.${key} must be a non-empty string`);
    }
    function num(obj, key, ctx, min = 0) {
      const value = obj[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min) errors.push(`${ctx}.${key} must be a number >= ${min}`);
      return value;
    }
    function pos(obj, ctx, radius) {
      const q = num(obj, 'q', ctx, -Infinity);
      const r = num(obj, 'r', ctx, -Infinity);
      if (!Number.isInteger(q) || !Number.isInteger(r)) errors.push(`${ctx} q/r must be integers`);
      else if (!isValidHex({ q, r }, radius)) errors.push(`${ctx} (${q},${r}) is outside radius ${radius}`);
      else if (playableKeys && !playableKeys.has(`${q},${r}`)) errors.push(`${ctx} (${q},${r}) is outside playableCells`);
      return { q, r };
    }
    function claim(posValue, ctx) {
      const key = `${posValue.q},${posValue.r}`;
      if (occupied.has(key)) errors.push(`${ctx} overlaps another fixed map object at ${key}`);
      occupied.add(key);
    }

    const mode = c.mode === undefined ? 'standard' : c.mode;
    if (!MAP_MODES.includes(mode)) {
      errors.push(`${mapName}.mode must be standard, annihilation, simultaneous, royale, or fog`);
    }
    str(c, 'name', mapName);
    str(c, 'description', mapName);
    if (c.grid !== 'hex') errors.push(`${mapName} grid must be "hex"`);
    if (c.orientation !== 'pointy') errors.push(`${mapName} orientation must be "pointy"`);
    const radius = num(c, 'radius', mapName, 1);
    if (!Number.isInteger(radius)) errors.push(`${mapName} radius must be an integer`);

    if (isAnnihilationMode(mode)) {
      const annihilation = record(c.annihilation, `${mapName}.annihilation`);
      const artillery = record(annihilation.artillery, `${mapName}.annihilation.artillery`);
      for (const key of ['startRound', 'intervalRounds', 'damage']) {
        const value = num(artillery, key, `${mapName}.annihilation.artillery`, 1);
        if (!Number.isInteger(value)) errors.push(`${mapName}.annihilation.artillery.${key} must be an integer`);
      }
      // minimumSafeRadius 允许 0：最终安全区收缩到只剩中心点。
      const minimumSafeRadius = num(artillery, 'minimumSafeRadius', `${mapName}.annihilation.artillery`, 0);
      if (!Number.isInteger(minimumSafeRadius)) {
        errors.push(`${mapName}.annihilation.artillery.minimumSafeRadius must be an integer`);
      }
      if (minimumSafeRadius >= radius) {
        errors.push(`${mapName}.annihilation.artillery.minimumSafeRadius must be smaller than radius`);
      }
    } else if ('annihilation' in c) {
      errors.push(`${mapName}.annihilation is only valid in annihilation or royale mode`);
    }

    const sourcePlayableCells = 'playableCells' in c ? c.playableCells : allCells(radius);
    if (!Array.isArray(sourcePlayableCells) || sourcePlayableCells.length === 0) {
      errors.push(`${mapName}.playableCells must be a non-empty array`);
      playableKeys = new Set();
    } else {
      playableKeys = new Set();
      sourcePlayableCells.forEach((cellValue, index) => {
        const cell = record(cellValue, `playableCells[${index}]`);
        const q = num(cell, 'q', `playableCells[${index}]`, -Infinity);
        const r = num(cell, 'r', `playableCells[${index}]`, -Infinity);
        if (!Number.isInteger(q) || !Number.isInteger(r)) errors.push(`playableCells[${index}] q/r must be integers`);
        else if (!isValidHex({ q, r }, radius)) errors.push(`playableCells[${index}] (${q},${r}) is outside radius ${radius}`);
        const key = `${q},${r}`;
        if (playableKeys.has(key)) errors.push(`playableCells[${index}] duplicates ${key}`);
        playableKeys.add(key);
      });
    }

    const units = record(c.units, `${mapName}.units`);
    for (const type of UNIT_TYPES) {
      const spec = record(units[type], `units.${type}`);
      for (const key of ['hp', 'attack', 'defense', 'moveRange', 'attackRange', 'cost']) num(spec, key, `units.${type}`, 0);
      if ('healRange' in spec) num(spec, 'healRange', `units.${type}`, 0);
      if (typeof spec.canCapture !== 'boolean') errors.push(`units.${type}.canCapture must be boolean`);
      if ('healPower' in spec) num(spec, 'healPower', `units.${type}`, 0);
      if ('attackLock' in spec && typeof spec.attackLock !== 'boolean') {
        errors.push(`units.${type}.attackLock must be boolean`);
      }
      for (const shapeKey of ['attackShape', 'healShape']) {
        if (!(shapeKey in spec)) continue;
        const shape = record(spec[shapeKey], `units.${type}.${shapeKey}`);
        if (!['single', 'line', 'arc'].includes(shape.type)) {
          errors.push(`units.${type}.${shapeKey}.type must be single, line, or arc`);
        }
        if ('length' in shape) {
          const length = num(shape, 'length', `units.${type}.${shapeKey}`, 1);
          if (!Number.isInteger(length) || length > 6) {
            errors.push(`units.${type}.${shapeKey}.length must be an integer from 1 to 6`);
          }
          if (shape.type === 'line') {
            const range = shapeKey === 'healShape'
              ? ((spec.healRange ?? spec.attackRange))
              : spec.attackRange;
            const rangeName = shapeKey === 'healShape' && 'healRange' in spec ? 'healRange' : 'attackRange';
            if (typeof length === 'number' && typeof range === 'number' && length > range) {
              errors.push(`units.${type}.${shapeKey}.length must not exceed ${rangeName}`);
            }
          }
        }
      }
    }

    const hqSpec = record(c.headquartersSpec, `${mapName}.headquartersSpec`);
    num(hqSpec, 'hp', `${mapName}.headquartersSpec`, 1);
    num(hqSpec, 'defense', `${mapName}.headquartersSpec`, 0);

    const balance = record(c.balance, `${mapName}.balance`);
    for (const [key, , min] of BALANCE_KEYS) {
      if ((key === 'actionsPerTurn' || key === 'maxTurns') && !(key in balance)) errors.push(`${mapName}.balance.${key} is required`);
      if (key === 'maxTurns' && balance.maxTurns === null) continue;
      num(balance, key, `${mapName}.balance`, min);
    }
    if ('deployFromHq' in balance && typeof balance.deployFromHq !== 'boolean') {
      errors.push(`${mapName}.balance.deployFromHq must be boolean`);
    }
    if (!('adjudicationWeights' in balance)) errors.push(`${mapName}.balance.adjudicationWeights is required`);
    const weights = record(balance.adjudicationWeights, `${mapName}.balance.adjudicationWeights`);
    for (const [key] of WEIGHT_KEYS) num(weights, key, `${mapName}.balance.adjudicationWeights`, 0);
    const controlPointTypes = balance.controlPointTypes && typeof balance.controlPointTypes === 'object' ? balance.controlPointTypes : null;
    if (!controlPointTypes) errors.push(`${mapName}.balance.controlPointTypes is required`);
    else {
      for (const kind of CONTROL_POINT_KINDS) {
        const spec = record(controlPointTypes[kind], `${mapName}.balance.controlPointTypes.${kind}`);
        num(spec, 'income', `${mapName}.balance.controlPointTypes.${kind}`, 0);
        num(spec, 'deployDiscount', `${mapName}.balance.controlPointTypes.${kind}`, 0);
        num(spec, 'repairAmount', `${mapName}.balance.controlPointTypes.${kind}`, 0);
        if ('canDeploy' in spec && typeof spec.canDeploy !== 'boolean') {
          errors.push(`${mapName}.balance.controlPointTypes.${kind}.canDeploy must be boolean`);
        }
      }
    }
    if ('comebackSupply' in balance) {
      const comeback = record(balance.comebackSupply, `${mapName}.balance.comebackSupply`);
      for (const key of ['startRound', 'scoreGapPercent', 'amountPerRound']) {
        const value = num(comeback, key, `${mapName}.balance.comebackSupply`, 1);
        if (!Number.isInteger(value)) errors.push(`${mapName}.balance.comebackSupply.${key} must be an integer`);
      }
      if (comeback.scoreGapPercent > 100) {
        errors.push(`${mapName}.balance.comebackSupply.scoreGapPercent must be <= 100`);
      }
      const maxTurns = balance.maxTurns;
      if (
        Number.isInteger(comeback.startRound)
        && typeof maxTurns === 'number'
        && Number.isInteger(maxTurns)
        && comeback.startRound > maxTurns
      ) {
        errors.push(`${mapName}.balance.comebackSupply.startRound must be <= balance.maxTurns`);
      }
    }
    if ('komi' in balance) {
      const komi = record(balance.komi, `${mapName}.balance.komi`);
      const supplies = num(komi, 'supplies', `${mapName}.balance.komi`, 0);
      if (Number.isFinite(supplies) && !Number.isInteger(supplies)) {
        errors.push(`${mapName}.balance.komi.supplies must be an integer`);
      } else if (supplies > 999) {
        errors.push(`${mapName}.balance.komi.supplies must be <= 999`);
      }
      if (c.mode === 'simultaneous' || c.mode === 'royale' || c.mode === 'fog') {
        errors.push(`${mapName}.balance.komi is only valid in sequential modes (standard/annihilation)`);
      }
    }

    // 迷雾配置：与服务端 loader 同口径（vision 五种兵种 0–8；revealFromRound 为 null 或 ≥1 且不超 maxTurns）。
    if (isFogMode(mode)) {
      if (!('fog' in c)) {
        errors.push(`${mapName}.fog is required in fog mode`);
      } else {
        const fog = record(c.fog, `${mapName}.fog`);
        const vision = record(fog.vision, `${mapName}.fog.vision`);
        for (const key of Object.keys(vision)) {
          if (!FOG_UNIT_ORDER.includes(key)) errors.push(`${mapName}.fog.vision.${key} is not a known unit type`);
        }
        for (const type of FOG_UNIT_ORDER) {
          // 缺省兵种由服务端回落到默认视野，编辑器不为缺失键报错。
          if (!(type in vision)) continue;
          const value = vision[type];
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > FOG_VISION_MAX) {
            errors.push(`${mapName}.fog.vision.${type} must be an integer between 0 and ${FOG_VISION_MAX}`);
          }
        }
        if (!('revealFromRound' in fog)) {
          errors.push(`${mapName}.fog.revealFromRound must be null or an integer >= 1`);
        } else if (fog.revealFromRound !== null) {
          const reveal = fog.revealFromRound;
          if (typeof reveal !== 'number' || !Number.isInteger(reveal) || reveal < 1) {
            errors.push(`${mapName}.fog.revealFromRound must be null or an integer >= 1`);
          } else if (typeof balance.maxTurns === 'number' && Number.isInteger(balance.maxTurns) && reveal > balance.maxTurns) {
            errors.push(`${mapName}.fog.revealFromRound must be <= balance.maxTurns`);
          }
        }
      }
    } else if ('fog' in c) {
      errors.push(`${mapName}.fog is only valid in fog mode`);
    }

    const hq = record(c.headquarters, `${mapName}.headquarters`);
    const occupied = new Set();
    for (const player of ['player_a', 'player_b']) {
      const p = pos(record(hq[player], `headquarters.${player}`), `headquarters.${player}`, radius);
      claim(p, `headquarters.${player}`);
    }

    if (!Array.isArray(c.terrainCells)) errors.push(`${mapName}.terrainCells must be an array`);
    else c.terrainCells.forEach((cellValue, i) => {
      const cell = record(cellValue, `terrainCells[${i}]`);
      pos(cell, `terrainCells[${i}]`, radius);
      if (!['plain', 'water', 'blocker'].includes(cell.terrain)) errors.push(`terrainCells[${i}].terrain must be plain, water, or blocker`);
    });

    if (Array.isArray(c.controlPoints)) {
      c.controlPoints.forEach((pointValue, i) => {
        const point = record(pointValue, `controlPoints[${i}]`);
        str(point, 'id', `controlPoints[${i}]`);
        str(point, 'name', `controlPoints[${i}]`);
        // 普通据点已移除：每个据点都必须声明类型。
        if (!('kind' in point)) errors.push(`controlPoints[${i}].kind is required`);
        else if (!CONTROL_POINT_KINDS.includes(point.kind)) errors.push(`controlPoints[${i}].kind must be supply, forward_base, or repair`);
        claim(pos(point, `controlPoints[${i}]`, radius), `controlPoints[${i}]`);
      });
    }

    if (!Array.isArray(c.startingUnits)) errors.push(`${mapName}.startingUnits must be an array`);
    else c.startingUnits.forEach((unitValue, i) => {
      const unit = record(unitValue, `startingUnits[${i}]`);
      if (unit.owner !== 'player_a' && unit.owner !== 'player_b') errors.push(`startingUnits[${i}].owner invalid`);
      if (!UNIT_TYPES.includes(String(unit.type))) errors.push(`startingUnits[${i}].type invalid`);
      claim(pos(unit, `startingUnits[${i}]`, radius), `startingUnits[${i}]`);
    });

    // 迷雾地图同样有总部，必须走出生槽布局（多人迷雾）。
    if ((isAnnihilationMode(mode) || isFogMode(mode)) && !Array.isArray(c.spawnSlots)) {
      errors.push(`${mapName}.spawnSlots must contain 2-8 slots`);
    }
    if (Array.isArray(c.spawnSlots)) {
      if (c.spawnSlots.length < 2 || c.spawnSlots.length > 8) errors.push(`${mapName}.spawnSlots must contain 2-8 slots`);
      const ids = new Set();
      const spawnControlPointIds = new Set();
      c.spawnSlots.forEach((slotValue, slotIndex) => {
        const slot = record(slotValue, `spawnSlots[${slotIndex}]`);
        str(slot, 'id', `spawnSlots[${slotIndex}]`);
        if (ids.has(slot.id)) errors.push(`spawnSlots[${slotIndex}].id must be unique`);
        ids.add(slot.id);
        if (isAnnihilationMode(mode)) {
          if (!Array.isArray(c.controlPoints) || c.controlPoints.length === 0) {
            errors.push(`${mapName}.controlPoints must contain at least one spawn control point in ${mode} mode`);
          }
          str(slot, 'controlPointId', `spawnSlots[${slotIndex}]`);
          if (typeof slot.controlPointId === 'string' && slot.controlPointId.length > 0) {
            if (!Array.isArray(c.controlPoints) || !c.controlPoints.some(point => point?.id === slot.controlPointId)) {
              errors.push(`spawnSlots[${slotIndex}].controlPointId must reference a control point`);
            }
            if (spawnControlPointIds.has(slot.controlPointId)) {
              errors.push(`spawnSlots[${slotIndex}].controlPointId must be unique`);
            }
            spawnControlPointIds.add(slot.controlPointId);
          }
        }
        pos(record(slot.headquarters, `spawnSlots[${slotIndex}].headquarters`), `spawnSlots[${slotIndex}].headquarters`, radius);
        if (!Array.isArray(slot.startingUnits)) errors.push(`spawnSlots[${slotIndex}].startingUnits must be an array`);
        else slot.startingUnits.forEach((unitValue, unitIndex) => {
          const unit = record(unitValue, `spawnSlots[${slotIndex}].startingUnits[${unitIndex}]`);
          if (!UNIT_TYPES.includes(String(unit.type))) errors.push(`spawnSlots[${slotIndex}].startingUnits[${unitIndex}].type invalid`);
          pos(unit, `spawnSlots[${slotIndex}].startingUnits[${unitIndex}]`, radius);
        });
      });
      const layouts = record(c.layouts, `${mapName}.layouts`);
      const impassable = new Set((c.terrainCells || [])
        .filter(cell => cell.terrain === 'water' || cell.terrain === 'blocker')
        .map(hexKey));
      const controlPositions = new Set((c.controlPoints || []).map(hexKey));
      for (const [countText, slotIds] of Object.entries(layouts)) {
        const count = Number(countText);
        if (!Number.isInteger(count) || count < 2 || count > 8 || !Array.isArray(slotIds) || slotIds.length !== count) {
          errors.push(`${mapName}.layouts.${countText} must contain exactly ${countText} slots`);
          continue;
        }
        if (new Set(slotIds).size !== slotIds.length || slotIds.some(slotId => typeof slotId !== 'string' || !ids.has(slotId))) {
          errors.push(`${mapName}.layouts.${countText} contains invalid slots`);
          continue;
        }
        const occupiedInLayout = new Set(controlPositions);
        for (const slotId of slotIds) {
          const slotIndex = c.spawnSlots.findIndex(slot => slot.id === slotId);
          const slot = c.spawnSlots[slotIndex];
          const objects = [
            { ...slot.headquarters, ctx: `spawnSlots[${slotIndex}].headquarters` },
            ...(slot.startingUnits || []).map((unit, unitIndex) => ({ ...unit, ctx: `spawnSlots[${slotIndex}].startingUnits[${unitIndex}]` })),
          ];
          for (const object of objects) {
            const key = hexKey(object);
            if (impassable.has(key)) errors.push(`${object.ctx} is on impassable terrain at ${key}`);
            if (occupiedInLayout.has(key)) errors.push(`${object.ctx} overlaps another fixed map object at ${key}`);
            occupiedInLayout.add(key);
          }
        }
      }
    }

    return errors;
  }

  const OVERRIDE_KEYS = new Set(['units', 'headquartersSpec', 'balance', 'annihilation', 'fog']);
  const UNIT_OVERRIDE_KEYS = new Set([
    'hp', 'attack', 'defense', 'moveRange', 'attackRange', 'cost', 'canCapture',
    'healPower', 'healRange', 'attackShape', 'healShape', 'attackLock',
  ]);
  const BALANCE_OVERRIDE_KEYS = new Set([
    'startingSupplies', 'baseIncome', 'controlPointIncome', 'damageVarianceRange', 'minimumDamage',
    'healVarianceRange', 'actionsPerTurn', 'attacksPerUnit', 'maxTurns', 'deployFromHq',
    'adjudicationWeights', 'controlPointTypes', 'comebackSupply', 'komi',
  ]);
  const WEIGHT_OVERRIDE_KEYS = new Set([
    'enemyHqDamage', 'ownHqHp', 'controlPoint', 'armyValue', 'supplies', 'killValue',
    'controlPointFlowRatio', 'effectiveActions', 'actionPoints',
  ]);
  const CONTROL_POINT_OVERRIDE_KEYS = new Set(['income', 'deployDiscount', 'repairAmount', 'canDeploy']);
  const ANNIHILATION_OVERRIDE_KEYS = new Set(['artillery']);
  const ARTILLERY_OVERRIDE_KEYS = new Set(['startRound', 'intervalRounds', 'damage', 'minimumSafeRadius']);
  const FOG_OVERRIDE_KEYS = new Set(['vision', 'revealFromRound']);

  function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function checkAllowedKeys(record, allowed, ctx, errors) {
    if (!isRecord(record)) {
      errors.push(`${ctx} must be an object`);
      return;
    }
    for (const key of Object.keys(record)) {
      if (!allowed.has(key)) errors.push(`${ctx}.${key} is not an allowed override field`);
    }
  }

  // 与 src/config/loader.ts 的 validateModeMatrix 同口径：覆盖表本身的结构和键
  // 先校验，数值与逐变体不变量再由 resolve + validateSingleMapConfig 完整校验。
  function validateModeMatrixEditor(c, id, mode, errors) {
    const mapName = `Map "${id}"`;
    if (c.supportedModes !== undefined) {
      if (!Array.isArray(c.supportedModes) || c.supportedModes.length === 0) {
        errors.push(`${mapName}.supportedModes must be a non-empty array`);
      } else {
        const seen = new Set();
        for (const value of c.supportedModes) {
          if (!MAP_MODES.includes(value)) {
            errors.push(`${mapName}.supportedModes contains an invalid mode`);
            continue;
          }
          if (seen.has(value)) errors.push(`${mapName}.supportedModes contains duplicate ${value}`);
          seen.add(value);
        }
        if (MAP_MODES.includes(mode) && !seen.has(mode)) {
          errors.push(`${mapName}.supportedModes must contain the default mode ${mode}`);
        }
      }
    }
    if (c.modeOverrides === undefined) return;
    if (!isRecord(c.modeOverrides)) {
      errors.push(`${mapName}.modeOverrides must be an object`);
      return;
    }
    const allowedModes = new Set(Array.isArray(c.supportedModes) ? c.supportedModes : [mode]);
    for (const [overrideMode, raw] of Object.entries(c.modeOverrides)) {
      const ctx = `${mapName}.modeOverrides.${overrideMode}`;
      if (!MAP_MODES.includes(overrideMode) || !allowedModes.has(overrideMode)) {
        errors.push(`${ctx} must name a mode in supportedModes`);
        continue;
      }
      if (!isRecord(raw)) {
        errors.push(`${ctx} must be an object`);
        continue;
      }
      for (const key of Object.keys(raw)) {
        if (!OVERRIDE_KEYS.has(key)) errors.push(`${ctx}.${key} is not an allowed override field`);
      }
      if ('units' in raw) {
        if (!isRecord(raw.units)) errors.push(`${ctx}.units must be an object`);
        else for (const [type, spec] of Object.entries(raw.units)) {
          if (!UNIT_TYPES.includes(type)) errors.push(`${ctx}.units.${type} is not a unit type`);
          checkAllowedKeys(spec, UNIT_OVERRIDE_KEYS, `${ctx}.units.${type}`, errors);
        }
      }
      if ('headquartersSpec' in raw) {
        checkAllowedKeys(raw.headquartersSpec, new Set(['hp', 'defense']), `${ctx}.headquartersSpec`, errors);
      }
      if ('balance' in raw) {
        checkAllowedKeys(raw.balance, BALANCE_OVERRIDE_KEYS, `${ctx}.balance`, errors);
        if (isRecord(raw.balance)) {
          if ('adjudicationWeights' in raw.balance) {
            checkAllowedKeys(raw.balance.adjudicationWeights, WEIGHT_OVERRIDE_KEYS, `${ctx}.balance.adjudicationWeights`, errors);
          }
          if ('controlPointTypes' in raw.balance) {
            if (!isRecord(raw.balance.controlPointTypes)) {
              errors.push(`${ctx}.balance.controlPointTypes must be an object`);
            } else {
              for (const [kind, spec] of Object.entries(raw.balance.controlPointTypes)) {
                if (!CONTROL_POINT_KINDS.includes(kind)) {
                  errors.push(`${ctx}.balance.controlPointTypes.${kind} is not a control point kind`);
                }
                checkAllowedKeys(spec, CONTROL_POINT_OVERRIDE_KEYS, `${ctx}.balance.controlPointTypes.${kind}`, errors);
              }
            }
          }
        }
      }
      if ('annihilation' in raw && raw.annihilation !== null) {
        checkAllowedKeys(raw.annihilation, ANNIHILATION_OVERRIDE_KEYS, `${ctx}.annihilation`, errors);
        if (isRecord(raw.annihilation) && 'artillery' in raw.annihilation) {
          checkAllowedKeys(raw.annihilation.artillery, ARTILLERY_OVERRIDE_KEYS, `${ctx}.annihilation.artillery`, errors);
        }
      }
      if ('fog' in raw && raw.fog !== null) {
        checkAllowedKeys(raw.fog, FOG_OVERRIDE_KEYS, `${ctx}.fog`, errors);
        if (isRecord(raw.fog) && 'vision' in raw.fog) {
          if (!isRecord(raw.fog.vision)) {
            errors.push(`${ctx}.fog.vision must be an object`);
          } else {
            for (const type of Object.keys(raw.fog.vision)) {
              if (!UNIT_TYPES.includes(type)) errors.push(`${ctx}.fog.vision.${type} is not a unit type`);
            }
          }
        }
      }
    }
  }

  // 与 src/config/loader.ts 的 resolveMapConfig 同口径：从覆盖前基线合并目标模式。
  function resolveEditorModeConfig(base, mode) {
    const resolved = deepClone(base);
    const override = isRecord(base.modeOverrides) ? base.modeOverrides[mode] : undefined;
    delete resolved.modeOverrides;
    resolved.mode = mode;
    if (!isRecord(override)) return resolved;
    if (isRecord(override.units) && isRecord(resolved.units)) {
      for (const [type, spec] of Object.entries(override.units)) {
        if (!isRecord(spec)) continue;
        const current = isRecord(resolved.units[type]) ? resolved.units[type] : {};
        resolved.units[type] = { ...current, ...spec };
      }
    }
    if (isRecord(override.headquartersSpec) && isRecord(resolved.headquartersSpec)) {
      resolved.headquartersSpec = { ...resolved.headquartersSpec, ...override.headquartersSpec };
    }
    if (isRecord(override.balance)) {
      if (!isRecord(resolved.balance)) resolved.balance = {};
      const { adjudicationWeights, controlPointTypes, komi, ...scalar } = override.balance;
      Object.assign(resolved.balance, scalar);
      if (isRecord(adjudicationWeights)) {
        resolved.balance.adjudicationWeights = {
          ...(isRecord(resolved.balance.adjudicationWeights) ? resolved.balance.adjudicationWeights : {}),
          ...adjudicationWeights,
        };
      }
      if (isRecord(controlPointTypes) && isRecord(resolved.balance.controlPointTypes)) {
        for (const [kind, spec] of Object.entries(controlPointTypes)) {
          if (!isRecord(spec)) continue;
          const current = isRecord(resolved.balance.controlPointTypes[kind]) ? resolved.balance.controlPointTypes[kind] : {};
          resolved.balance.controlPointTypes[kind] = { ...current, ...spec };
        }
      }
      if (komi === null) delete resolved.balance.komi;
      else if (isRecord(komi)) resolved.balance.komi = { ...komi };
    }
    if (override.annihilation === null) delete resolved.annihilation;
    else if (isRecord(override.annihilation)) {
      resolved.annihilation = {
        artillery: {
          ...(isRecord(resolved.annihilation?.artillery) ? resolved.annihilation.artillery : {}),
          ...(isRecord(override.annihilation.artillery) ? override.annihilation.artillery : {}),
        },
      };
    }
    if (override.fog === null) delete resolved.fog;
    else if (isRecord(override.fog)) {
      resolved.fog = {
        vision: {
          ...FOG_VISION_DEFAULTS,
          ...(isRecord(resolved.fog?.vision) ? resolved.fog.vision : {}),
          ...(isRecord(override.fog.vision) ? override.fog.vision : {}),
        },
        revealFromRound: 'revealFromRound' in override.fog
          ? (override.fog.revealFromRound ?? null)
          : (resolved.fog?.revealFromRound ?? null),
      };
    }
    return resolved;
  }

  // 保留原有逐条规则块的提示（多模式图必需块缺失 / 显式 null），与完整变体校验互补。
  function validateDeclaredVariantRequirements(c, mode, id, errors) {
    if (!Array.isArray(c.supportedModes) || c.supportedModes.length <= 1) return;
    const mapName = `Map "${id}"`;
    const overrides = isRecord(c.modeOverrides) ? c.modeOverrides : {};
    const balance = isRecord(c.balance) ? c.balance : {};
    for (const declared of c.supportedModes) {
      if (declared === mode || !MAP_MODES.includes(declared)) continue;
      const override = isRecord(overrides[declared]) ? overrides[declared] : {};
      const ctx = `${mapName}.modeOverrides.${declared}`;
      if (isAnnihilationMode(declared)) {
        const hasArtillery = isRecord(override.annihilation) && isRecord(override.annihilation.artillery)
          ? Boolean(override.annihilation.artillery) : Boolean(c.annihilation);
        if (override.annihilation === null || !hasArtillery) {
          errors.push(`${ctx}.annihilation.artillery is required in ${declared} mode`);
        }
      } else if (override.annihilation !== null && c.annihilation && !('annihilation' in override)) {
        errors.push(`${ctx}.annihilation must be null to remove artillery in ${declared} mode`);
      }
      if (isFogMode(declared)) {
        const hasFog = isRecord(override.fog)
          ? Boolean(override.fog.vision) : 'fog' in c;
        if (override.fog === null || !hasFog) errors.push(`${ctx}.fog is required in ${declared} mode`);
      } else if (override.fog !== null && 'fog' in c && !('fog' in override)) {
        errors.push(`${ctx}.fog must be null to remove fog in ${declared} mode`);
      }
      const overrideBalance = isRecord(override.balance) ? override.balance : {};
      if (isSimultaneousMode(declared)) {
        if (overrideBalance.komi != null) {
          errors.push(`${ctx}.balance.komi is only valid in sequential modes`);
        } else if ('komi' in balance && !('komi' in overrideBalance)) {
          errors.push(`${ctx}.balance.komi must be null to remove komi in ${declared} mode`);
        }
      }
    }
  }

  function validateMapConfig(config, id = 'map') {
    const errors = [];
    const c = config && typeof config === 'object' ? deepClone(config) : {};
    const mapName = `Map "${id}"`;
    const mode = c.mode === undefined ? 'standard' : c.mode;
    if (!MAP_MODES.includes(mode)) {
      errors.push(`${mapName}.mode must be standard, annihilation, simultaneous, royale, or fog`);
    }
    validateModeMatrixEditor(c, id, mode, errors);
    const hasVariantConfig = c.supportedModes !== undefined || c.modeOverrides !== undefined;
    const declaredModes = Array.isArray(c.supportedModes) && c.supportedModes.length > 0
      ? [...new Set(c.supportedModes)].filter(value => MAP_MODES.includes(value))
      : [mode].filter(value => MAP_MODES.includes(value));
    if (!hasVariantConfig || declaredModes.length === 0) {
      validateSingleMapConfig(c, id, errors);
    } else {
      for (const variantMode of declaredModes) {
        const variant = resolveEditorModeConfig(c, variantMode);
        const variantErrors = validateSingleMapConfig(variant, id);
        for (const error of variantErrors) {
          errors.push(declaredModes.length > 1 ? `[${variantMode}] ${error}` : error);
        }
      }
    }
    validateDeclaredVariantRequirements(c, mode, id, errors);
    return [...new Set(errors)];
  }

  function itemNumber(text) {
    const match = text.match(/\[(\d+)\]/);
    return match ? Number(match[1]) + 1 : '';
  }

  function humanUnit(type) {
    return UNIT_NAMES[type] || type;
  }

  function humanKind(kind) {
    return CONTROL_POINT_NAMES[kind] || kind;
  }

  function humanField(key) {
    const names = {
      name: '名称',
      description: '描述',
      radius: '半径',
      q: 'q 坐标',
      r: 'r 坐标',
      terrain: '地形',
      id: 'ID',
      kind: '类型',
      owner: '归属玩家',
      type: '单位类型',
      hp: '生命值',
      attack: '攻击',
      defense: '防御',
      moveRange: '移动范围',
      attackRange: '攻击范围',
      cost: '费用',
      canCapture: '可占点',
      healPower: '治疗量',
      startingSupplies: '初始金币',
      baseIncome: '每回合基础收入',
      damageVarianceRange: '伤害浮动',
      minimumDamage: '最低伤害',
      healVarianceRange: '治疗浮动',
      actionsPerTurn: '每回合行动点',
      maxTurns: '最大回合',
      enemyHqDamage: '敌方总部伤害权重',
      ownHqHp: '己方总部血量权重',
      controlPoint: '据点数量权重',
      armyValue: '兵力价值权重',
      supplies: '金币权重',
      income: '收入',
      deployDiscount: '部署折扣',
      repairAmount: '维修量',
      canDeploy: '可部署',
      startRound: '开始轮次',
      scoreGapPercent: '分差百分比',
      amountPerRound: '每轮补给量',
      intervalRounds: '收缩间隔',
      damage: '炮火伤害',
      minimumSafeRadius: '最小安全半径',
      controlPointId: '绑定据点',
      revealFromRound: '揭雾轮次',
      vision: '视野配置',
    };
    return names[key] || key;
  }

  function humanContext(ctx) {
    let text = String(ctx).replace(/^Map "[^"]+"\.?/, '');
    if (!text) return '地图';
    let match = text.match(/^units\.(\w+)$/);
    if (match) return `${humanUnit(match[1])}规格`;
    match = text.match(/^headquarters\.(player_[ab])$/);
    if (match) return `${match[1] === 'player_a' ? '玩家 A' : '玩家 B'} 总部`;
    match = text.match(/^terrainCells\[(\d+)\]$/);
    if (match) return `地形格 ${Number(match[1]) + 1}`;
    match = text.match(/^controlPoints\[(\d+)\]$/);
    if (match) return `据点 ${Number(match[1]) + 1}`;
    match = text.match(/^startingUnits\[(\d+)\]$/);
    if (match) return `初始单位 ${Number(match[1]) + 1}`;
    match = text.match(/^balance\.controlPointTypes\.(\w+)$/);
    if (match) return `${humanKind(match[1])}据点类型`;
    if (text === 'units') return '单位规格';
    if (text === 'headquarters') return '总部配置';
    if (text === 'headquartersSpec') return '总部规格';
    if (text === 'balance') return '平衡设置';
    if (text === 'balance.adjudicationWeights') return '裁决权重';
    if (text === 'balance.controlPointTypes') return '据点类型配置';
    if (text === 'balance.comebackSupply') return '追赶补给配置';
    if (text === 'annihilation') return '歼灭模式配置';
    if (text === 'annihilation.artillery') return '炮火配置';
    if (text === 'fog') return '迷雾配置';
    if (text === 'fog.vision') return '视野配置';
    match = text.match(/^spawnSlots\[(\d+)\]$/);
    if (match) return `出生槽 ${Number(match[1]) + 1}`;
    match = text.match(/^spawnSlots\[(\d+)\]\.headquarters$/);
    if (match) return `出生槽 ${Number(match[1]) + 1} ${isAnnihilationMode(config.mode) ? '出生点' : '总部'}`;
    return text;
  }

  function formatValidationError(error) {
    let match = error.match(/^(.+) must be an object$/);
    if (match) return `${humanContext(match[1])}必须是对象。`;
    match = error.match(/^(.+)\.(\w+) must be a non-empty string$/);
    if (match) return `${humanContext(match[1])}的${humanField(match[2])}不能为空。`;
    match = error.match(/^(.+)\.(\w+) must be a number >= (-?Infinity|\d+)$/);
    if (match) return `${humanContext(match[1])}的${humanField(match[2])}必须是大于等于 ${match[3]} 的数字。`;
    match = error.match(/^(.+) q\/r must be integers$/);
    if (match) return `${humanContext(match[1])} 的 q/r 坐标必须是整数。`;
    match = error.match(/^(.+)\.(\w+) must be an integer$/);
    if (match) return `${humanContext(match[1])}的${humanField(match[2])}必须是整数。`;
    match = error.match(/^(.+)\.scoreGapPercent must be <= 100$/);
    if (match) return `${humanContext(match[1])}的分差百分比不能超过 100。`;
    match = error.match(/^(.+)\.startRound must be <= balance\.maxTurns$/);
    if (match) return `${humanContext(match[1])}的开始轮次不能大于最大回合。`;
    match = error.match(/^(.+) \((-?\d+),(-?\d+)\) is outside radius (\d+)$/);
    if (match) return `${humanContext(match[1])} 的坐标 (${match[2]},${match[3]}) 超出地图半径 ${match[4]}。`;
    match = error.match(/^(.+) overlaps another fixed map object at (-?\d+),(-?\d+)$/);
    if (match) return `${humanContext(match[1])} 与另一个固定对象重叠，位置为 ${match[2]},${match[3]}。`;
    match = error.match(/^(.+)\.(actionsPerTurn|maxTurns|adjudicationWeights) is required$/);
    if (match) return `${humanContext(match[1])}缺少${humanField(match[2])}。`;
    match = error.match(/^(.+)\.terrainCells must be an array$/);
    if (match) return '地形格列表必须是数组。';
    match = error.match(/^terrainCells\[(\d+)\]\.terrain must be plain, water, or blocker$/);
    if (match) return `地形格 ${Number(match[1]) + 1} 的地形必须是平地、水域或阻挡。`;
    match = error.match(/^controlPoints\[(\d+)\]\.kind must be supply, forward_base, or repair$/);
    if (match) return `据点 ${Number(match[1]) + 1} 的类型必须是补给站、前线基地或维修站。`;
    match = error.match(/^controlPoints\[(\d+)\]\.kind is required$/);
    if (match) return `据点 ${Number(match[1]) + 1} 缺少类型。`;
    match = error.match(/^(.+)\.balance\.controlPointTypes is required$/);
    if (match) return '必须配置补给站、前线基地、维修站三种据点类型的效果。';
    match = error.match(/^(.+)\.startingUnits must be an array$/);
    if (match) return '初始单位列表必须是数组。';
    match = error.match(/^startingUnits\[(\d+)\]\.owner invalid$/);
    if (match) return `初始单位 ${Number(match[1]) + 1} 的归属玩家无效。`;
    match = error.match(/^startingUnits\[(\d+)\]\.type invalid$/);
    if (match) return `初始单位 ${Number(match[1]) + 1} 的单位类型无效。`;
    if (error.includes('grid must be "hex"')) return '地图网格必须是 hex。';
    if (error.includes('orientation must be "pointy"')) return '地图方向必须是 pointy。';
    if (error.includes('radius must be an integer')) return '地图半径必须是整数。';
    if (error.includes('.mode must be standard, annihilation, simultaneous, royale, or fog')) return '玩法模式必须是顺序模式、歼灭模式、同时模式、歼灭+同时或迷雾+同时。';
    if (error.includes('.annihilation is only valid in annihilation or royale mode')) return '只有歼灭规则（歼灭模式或歼灭+同时）可以配置炮火收缩。';
    if (error.includes('.fog is only valid in fog mode')) return '只有迷雾+同时可以配置视野迷雾。';
    if (error.includes('.fog is required in fog mode')) return '迷雾+同时必须配置视野迷雾。';
    match = error.match(/^(.+)\.fog\.vision\.(\w+) must be an integer between 0 and (\d+)$/);
    if (match) return `${humanUnit(match[2])}的视野半径必须是 0–${match[3]} 的整数。`;
    match = error.match(/^(.+)\.fog\.vision\.(\w+) is not a known unit type$/);
    if (match) return `视野配置包含未知兵种 ${match[2]}。`;
    if (error.includes('.fog.revealFromRound must be null or an integer >= 1')) return '揭雾轮次留空表示全程迷雾，否则必须是不小于 1 的整数。';
    if (error.includes('.fog.revealFromRound must be <= balance.maxTurns')) return '揭雾轮次不能大于最大回合。';
    if (error.includes('.minimumSafeRadius must be smaller than radius')) return '炮火最小安全半径必须小于地图半径。';
    if (error.includes('.controlPointId must reference a control point')) return `出生槽 ${itemNumber(error)} 绑定了不存在的据点。`;
    if (error.includes('.controlPointId must be unique')) return `出生槽 ${itemNumber(error)} 绑定的据点已被其他出生槽使用。`;
    if (error.includes('playableCells must be a non-empty array')) return '地图必须至少包含 1 个可用格子。';
    if (error.includes('outside playableCells')) return error.replace('is outside playableCells', '不在可用地图边界内');
    if (error.includes('.spawnSlots must contain 2-8 slots')) return '多人地图必须配置 2–8 个出生槽。';
    if (error.includes('.layouts.') && error.includes('must contain exactly')) return '人数布局选择的出生槽数量不正确。';
    if (error.includes('.layouts.') && error.includes('contains invalid slots')) return '人数布局包含重复或不存在的出生槽。';
    if (error.includes('.canCapture must be boolean')) {
      const unit = error.match(/^units\.(\w+)/)?.[1];
      return `${humanUnit(unit)}规格的可占点必须是布尔值。`;
    }
    if (error.includes('.canDeploy must be boolean')) {
      const kind = error.match(/controlPointTypes\.(\w+)\.canDeploy/)?.[1];
      return `${humanKind(kind)}据点类型的可部署必须是布尔值。`;
    }
    return error;
  }

  function resizeMapRadius(config, radius, confirmRemoval) {
    const minimumRadius = isAnnihilationMode(config.mode) ? 2 : 1;
    const nextRadius = Math.max(minimumRadius, Math.floor(Number(radius) || minimumRadius));
    const copy = deepClone(config);
    const outside = [];
    const collect = (item, group) => {
      if (!isValidHex(item, nextRadius)) outside.push({ group, item });
    };
    (copy.terrainCells || []).forEach(item => collect(item, 'terrainCells'));
    (copy.controlPoints || []).forEach(item => collect(item, 'controlPoints'));
    (copy.startingUnits || []).forEach(item => collect(item, 'startingUnits'));
    for (const player of ['player_a', 'player_b']) collect(copy.headquarters[player], `headquarters.${player}`);
    if (Array.isArray(copy.playableCells)) copy.playableCells.forEach(item => collect(item, 'playableCells'));
    if (copy.spawnMode) {
      (copy.spawnSlots || []).forEach((slot, slotIndex) => {
        collect(slot.headquarters, `spawnSlots.${slotIndex}.headquarters`);
        (slot.startingUnits || []).forEach(item => collect(item, `spawnSlots.${slotIndex}.startingUnits`));
      });
    }
    if (outside.length && !confirmRemoval) return { config: copy, removed: outside.length, requiresConfirmation: true };
    copy.radius = nextRadius;
    copy.terrainCells = (copy.terrainCells || []).filter(item => isValidHex(item, nextRadius));
    copy.controlPoints = (copy.controlPoints || []).filter(item => isValidHex(item, nextRadius));
    copy.startingUnits = (copy.startingUnits || []).filter(item => isValidHex(item, nextRadius));
    if (Array.isArray(copy.playableCells)) copy.playableCells = copy.playableCells.filter(item => isValidHex(item, nextRadius));
    for (const player of ['player_a', 'player_b']) {
      if (!isValidHex(copy.headquarters[player], nextRadius)) copy.headquarters[player] = { q: player === 'player_a' ? -nextRadius : nextRadius, r: 0 };
    }
    if (copy.spawnMode) {
      const candidates = playableCells(copy);
      const occupied = new Set((copy.controlPoints || []).map(hexKey));
      (copy.spawnSlots || []).forEach(slot => {
        slot.startingUnits = (slot.startingUnits || []).filter(item => isValidHex(item, nextRadius) && isPlayableCell(copy, item));
        if (!isValidHex(slot.headquarters, nextRadius) || !isPlayableCell(copy, slot.headquarters)) {
          const replacement = candidates.find(cell => !occupied.has(hexKey(cell)));
          if (replacement) slot.headquarters = { ...replacement };
        }
        occupied.add(hexKey(slot.headquarters));
        slot.startingUnits.forEach(unit => occupied.add(hexKey(unit)));
      });
    }
    if (isAnnihilationMode(copy.mode) && copy.annihilation?.artillery) {
      copy.annihilation.artillery.minimumSafeRadius = Math.min(copy.annihilation.artillery.minimumSafeRadius, nextRadius - 1);
    }
    return { config: copy, removed: outside.length, requiresConfirmation: false };
  }

  function createCellsFromConfig(config) {
    const terrain = new Map((config.terrainCells || []).map(cell => [hexKey(cell), cell.terrain]));
    return playableCells(config).map(cell => ({ ...cell, terrain: terrain.get(hexKey(cell)) || 'plain' }));
  }

  /**
   * 炮火缩圈时间线：逐字复刻 src/engine/artillery.ts:6-32 的口径（不 import 服务端模块，避免浏览器端
   * 依赖 Node 侧代码；一致性由单测对拍锁住）。非歼灭规则（歼灭 / 歼灭+同时）或没有炮火配置时返回 null，不抛错。
   * kMax = 从初始半径收到最小安全半径需要的收缩次数（至少 1，`radius <= minRadius` 时兜底为 1）。
   */
  function artilleryTimeline(config) {
    if (!config || !isAnnihilationMode(config.mode)) return null;
    const artillery = config.annihilation?.artillery;
    if (!artillery) return null;
    const radius = Number(config.radius);
    const startRound = Number(artillery.startRound);
    const intervalRaw = Number(artillery.intervalRounds);
    const minRadius = Number(artillery.minimumSafeRadius);
    if (![radius, startRound, intervalRaw, minRadius].every(value => Number.isFinite(value))) return null;
    // 编辑器里收缩间隔的最小值是 1；这里再兜底一次，避免异常档导入后除零得到 Infinity。
    const intervalRounds = Math.max(1, Math.trunc(intervalRaw));
    const kMax = Math.max(1, radius - minRadius);
    const shrinkRounds = Array.from({ length: kMax }, (_, index) => startRound + index * intervalRounds);
    const lastShrinkRound = shrinkRounds[shrinkRounds.length - 1];
    return {
      radius,
      startRound,
      intervalRounds,
      minRadius,
      shrinkRounds,
      lastShrinkRound,
      maxRound: lastShrinkRound + intervalRounds,
    };
  }

  /**
   * 预览轮次夹取（纯函数）：非有限数（NaN / undefined / Infinity）回落到 timeline.startRound；
   * 其余先四舍五入再夹到 [1, timeline.maxRound]——maxRound 是唯一上限来源。
   */
  function clampPreviewRound(round, timeline) {
    if (!Number.isFinite(round)) return timeline.startRound;
    return Math.min(timeline.maxRound, Math.max(1, Math.round(round)));
  }

  /**
   * 某一轮的炮火覆盖预览：公式与引擎 artilleryStateForRound 一致——
   * shrinkCount = round < startRound ? 0 : floor((round - startRound) / intervalRounds) + 1；
   * safeRadius = max(minimumSafeRadius, radius - shrinkCount)；
   * nextShrinkRound 到底为 null；warning 只在「下一轮就要收缩」时给出即将进入危险区的那一圈。
   * danger 只遍历 playableCells（引擎里的 game.cells 就是可用格子集合）。
   */
  function artilleryPreviewAt(config, round) {
    const timeline = artilleryTimeline(config);
    if (!timeline) return null;
    const { startRound, intervalRounds, minRadius, radius } = timeline;
    const current = Math.max(1, Math.min(timeline.maxRound, Math.trunc(Number(round) || 1)));
    const shrinkCount = current < startRound
      ? 0
      : Math.floor((current - startRound) / intervalRounds) + 1;
    const safeRadius = Math.max(minRadius, radius - shrinkCount);
    const nextShrinkRound = safeRadius <= minRadius
      ? null
      : shrinkCount === 0
        ? startRound
        : startRound + shrinkCount * intervalRounds;
    const center = { q: 0, r: 0 };
    const cells = playableCells(config);
    const danger = cells
      .filter(cell => hexDistance(cell, center) > safeRadius)
      .map(({ q, r }) => ({ q, r }));
    const warning = nextShrinkRound !== null && nextShrinkRound - current === 1
      ? cells
        .filter(cell => {
          const distance = hexDistance(cell, center);
          return distance > Math.max(minRadius, safeRadius - 1) && distance <= safeRadius;
        })
        .map(({ q, r }) => ({ q, r }))
      : [];
    return {
      round: current,
      safeRadius,
      nextShrinkRound,
      settled: nextShrinkRound === null,
      danger,
      warning,
    };
  }

  // 旧图没写 komi 时按 3.9.5 之前的口径折算成金币（基础收入 + 出生据点收入），只用于输入框回显：
  // 不写回配置就仍是历史口径，避免「打开再导出」悄悄改掉开局经济。
  // 贴目是全体非先手座位共用的一个数值，而各座位的出生据点类型可能不同：此时没有任何单一值
  // 能等价于历史口径，调用方按最低额度预填并说明，避免「看到数字就照抄」抬高弱座开局。
  function legacyKomiSupplies(mapConfig) {
    const base = numberOrDefault(mapConfig.balance?.baseIncome, 0);
    const slots = Array.isArray(mapConfig.spawnSlots) && mapConfig.spawnSlots.length
      ? mapConfig.spawnSlots
      : [{}];
    const amounts = slots.map(slot => {
      const point = slot?.controlPointId
        ? (mapConfig.controlPoints || []).find(candidate => candidate.id === slot.controlPointId)
        : null;
      const income = point?.kind
        ? numberOrDefault(mapConfig.balance?.controlPointTypes?.[point.kind]?.income, 0)
        : 0;
      return base + income;
    });
    const minimum = Math.min(...amounts);
    const maximum = Math.max(...amounts);
    return { minimum, maximum, uniform: minimum === maximum };
  }

  // 地形索引：与 playableCells 同理，按 terrainCells 数组引用缓存，避免每格一次 find。
  // 声明在 core 导出之前：core 在模块顶层求值并引用 terrainIn，此时缓存必须已初始化。
  const terrainIndexCache = new WeakMap();

  const core = {
    createDefaultMapConfig,
    configureMapMode,
    defaultAnnihilation,
    defaultFog,
    normalizeFog,
    isFogMode,
    isSimultaneousMode,
    updateSpawnControlPointReferences,
    normalizeImportedMap,
    serializeMapConfig,
    legacyKomiSupplies,
    validateMapConfig,
    resizeMapRadius,
    formatValidationError,
    isValidHex,
    isPlayableCell,
    createCellsFromConfig,
    hexDistance,
    objectIn,
    objectMoveError,
    terrainMoveError,
    moveMapObject,
    moveMapTerrain,
    setTerrainIn,
    validationTarget,
    validationPositionIn,
    artilleryTimeline,
    clampPreviewRound,
    artilleryPreviewAt,
  };

  global.MapEditorCore = core;

  // 校验文案需要按玩法模式区分出生槽锚点称呼（歼灭=出生点）；在 DOM 初始化前声明，供无 DOM 环境安全读取
  let config = createDefaultMapConfig();

  if (typeof document === 'undefined') return;

  const $ = id => document.getElementById(id);
  const els = {
    canvas: $('map-canvas'),
    badge: $('validation-badge'),
    validationCount: $('validation-count'),
    validationList: $('validation-list'),
    cellReadout: $('cell-readout'),
    importFile: $('import-file'),
    mapName: $('map-name'),
    mapDescription: $('map-description'),
    mapRadius: $('map-radius'),
    mapMode: $('map-mode'),
    annihilationPanel: $('annihilation-panel'),
    artilleryFields: $('artillery-fields'),
    fogPanel: $('fog-panel'),
    fogFields: $('fog-vision-fields'),
    fogHint: $('fog-hint'),
    artilleryPreview: $('artillery-preview'),
    artilleryRound: $('artillery-round'),
    artilleryPreviewLabel: $('artillery-preview-label'),
    toolOwner: $('tool-owner'),
    toolUnitType: $('tool-unit-type'),
    toolControlKind: $('tool-control-kind'),
    toolHint: $('tool-hint'),
    selectionTitle: $('selection-title'),
    selectionIcon: $('selection-icon'),
    selectionTitleText: $('selection-title-text'),
    selectionFields: $('selection-fields'),
    balanceFields: $('balance-fields'),
    unitSpecFields: $('unit-spec-fields'),
    controlTypeFields: $('control-type-fields'),
    spawnLayoutFields: $('spawn-layout-fields'),
  };

  function activateInspectorTab(tabId) {
    document.querySelectorAll('[data-inspector-tab]').forEach(tab => {
      const active = tab.dataset.inspectorTab === tabId;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-inspector-pane]').forEach(pane => {
      const active = pane.dataset.inspectorPane === tabId;
      pane.classList.toggle('active', active);
      pane.hidden = !active;
    });
  }

  const ctx = els.canvas.getContext('2d');
  let tool = 'select';
  let hoverCell = null;
  let selected = null;
  // 撤销 / 重做：syncAll() 是所有 config 修改的唯一收口点，改前快照、改后入栈即可覆盖全部路径。
  // 只在 config 真正变化时入栈，避免「点了某格但没改东西」也占一步撤销。
  const UNDO_LIMIT = 60;
  const undoStack = [];
  const redoStack = [];
  let configSnapshot = null;
  // 撤销 / 重做恢复期间置位：syncAll 不再把「恢复后的状态」当成新修改压回撤销栈。
  let restoringHistory = false;
  // 拖拽只在 select 工具下生效：pointerdown 记下起点对象 / 地形，pointermove 画目标格高亮，pointerup 落子。
  // 拖拽过程中绝不改 config——中途松手在非法格直接取消，不留半截状态。
  let drag = null;
  // pointerdown 命中对象 / 地形时记下该格：随后的 click 事件由拖拽流程接管，不再触发 placeAt。
  let dragOriginCell = null;
  let zoom = 1;
  // 炮火缩圈预览状态只活在 DOM 侧：previewRound 绝不写进 config，
  // 导出 / 校验 / 序列化必须与改动前逐字节一致（有单测锁）。
  let previewRound = null;
  // 依赖约定：任何修改 config 的路径都必须走 syncAll()，否则这里会拿着上一个 config 的覆盖层继续画。
  let artilleryPreviewView = null;
  // 100% 表示“整张地图刚好铺满可视区域”，实际 CSS 缩放 = fitScale * zoom。
  // 地图半径变化或窗口尺寸变化时重新计算 fitScale。
  let fitScale = 1;
  let fitInitialized = false;
  let layout = { minX: 0, minY: 0, width: 840, height: 840 };
  let canvasRatio = 1;
  let annihilationDraft = null;

  function activateSpawnMode() {
    enableSpawnMode(config);
  }

  function slotColor(index) {
    return SLOT_COLORS[index % SLOT_COLORS.length];
  }

  // 歼灭模式下出生槽的 headquarters 只是出生锚点，不是总部；文案与图标按模式区分
  function hqTerm() {
    return isAnnihilationMode(config.mode) ? '出生点' : '总部';
  }

  function selectedSlotIndex() {
    if (!config.spawnMode) return -1;
    return config.spawnSlots.findIndex(slot => slot.id === els.toolOwner.value);
  }

  function syncToolOwnerOptions() {
    const previous = els.toolOwner.value;
    const options = config.spawnMode
      ? config.spawnSlots.map(slot => ({ value: slot.id, label: slot.id }))
      : ['player_a', 'player_b'].map(player => ({ value: player, label: player }));
    els.toolOwner.innerHTML = options.map(option => `<option value="${esc(option.value)}">${esc(option.label)}</option>`).join('');
    if (options.some(option => option.value === previous)) els.toolOwner.value = previous;
  }

  function toast(msg, type = 'info') {
    const t = document.getElementById('toast');
    if (!t) return;
    t.setAttribute('role', type === 'err' ? 'alert' : 'status');
    t.setAttribute('aria-live', type === 'err' ? 'assertive' : 'polite');
    t.textContent = msg;
    t.className = `show ${type}`;
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.className = '', 2400);
  }

  function setStatus(message, type = 'info') {
    toast(message, type);
  }

  function computeFitScale() {
    const wrap = els.canvas.parentElement;
    if (!wrap) return 1;
    const style = getComputedStyle(wrap);
    const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    // 留 2px 余量，避免像素取整后出现滚动条。
    const availableWidth = wrap.clientWidth - padX - 2;
    const availableHeight = wrap.clientHeight - padY - 2;
    if (availableWidth <= 0 || availableHeight <= 0 || !layout.width || !layout.height) return 1;
    return Math.min(1, availableWidth / layout.width, availableHeight / layout.height);
  }

  function applyZoom() {
    const scale = fitScale * zoom;
    els.canvas.style.width = `${Math.max(1, Math.round(layout.width * scale))}px`;
    els.canvas.style.height = `${Math.max(1, Math.round(layout.height * scale))}px`;
    const label = document.getElementById('zoom-label');
    if (label) label.textContent = `${Math.round(zoom * 100)}%`;
  }

  function refreshFitScale() {
    const next = computeFitScale();
    if (Math.abs(next - fitScale) < 0.001) return;
    fitScale = next;
    applyZoom();
  }

  function setZoom(nextZoom) {
    zoom = Math.min(2.5, Math.max(0.4, Math.round(nextZoom * 100) / 100));
    applyZoom();
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function hexToRaw(q, r) {
    return { x: HEX_SIZE * SQRT3 * (q + r / 2), y: HEX_SIZE * 1.5 * r };
  }

  function hexCornersRaw(q, r) {
    const c = hexToRaw(q, r);
    return Array.from({ length: 6 }, (_, i) => {
      const angle = Math.PI / 180 * (60 * i - 30);
      return { x: c.x + HEX_SIZE * Math.cos(angle), y: c.y + HEX_SIZE * Math.sin(angle) };
    });
  }

  function computeLayout() {
    const previousWidth = layout.width;
    const previousHeight = layout.height;
    const pts = allCells(config.radius).flatMap(cell => hexCornersRaw(cell.q, cell.r));
    const xs = pts.map(p => p.x);
    const ys = pts.map(p => p.y);
    layout = {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      width: Math.ceil(Math.max(...xs) - Math.min(...xs) + PAD * 2),
      height: Math.ceil(Math.max(...ys) - Math.min(...ys) + PAD * 2),
    };
    canvasRatio = resizeCanvasForDpr(els.canvas, layout.width, layout.height);
    const sizeChanged = previousWidth !== layout.width || previousHeight !== layout.height;
    if (sizeChanged || !fitInitialized) {
      fitScale = computeFitScale();
      fitInitialized = true;
    }
    applyZoom();
  }

  function hexToPixel(q, r) {
    const raw = hexToRaw(q, r);
    return { x: raw.x - layout.minX + PAD, y: raw.y - layout.minY + PAD };
  }

  function cubeRound(q, r) {
    let x = q, z = r, y = -x - z;
    let rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
    const xd = Math.abs(rx - x), yd = Math.abs(ry - y), zd = Math.abs(rz - z);
    if (xd > yd && xd > zd) rx = -ry - rz;
    else if (yd > zd) ry = -rx - rz;
    else rz = -rx - ry;
    return { q: rx, r: rz };
  }

  function pixelToHex(px, py) {
    const x = px + layout.minX - PAD;
    const y = py + layout.minY - PAD;
    return cubeRound((SQRT3 / 3 * x - y / 3) / HEX_SIZE, (2 * y / 3) / HEX_SIZE);
  }

  function eventPoint(e) {
    return clientPointToLogical(e, els.canvas.getBoundingClientRect(), layout.width, layout.height);
  }

  function pathHex(q, r, inset = 0) {
    const c = hexToPixel(q, r);
    const size = HEX_SIZE - inset;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const angle = Math.PI / 180 * (60 * i - 30);
      const x = c.x + size * Math.cos(angle);
      const y = c.y + size * Math.sin(angle);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function terrainAt(pos) {
    return terrainIn(config, pos);
  }

  function terrainIn(mapConfig, pos) {
    if (!isPlayableCell(mapConfig, pos)) return '地图外';
    return terrainIndexFor(mapConfig).get(`${pos.q},${pos.r}`) || 'plain';
  }

  function terrainIndexFor(mapConfig) {
    const source = mapConfig.terrainCells;
    const cached = terrainIndexCache.get(mapConfig);
    if (cached && cached.source === source) return cached.map;
    const map = new Map((source || []).map(cell => [`${cell.q},${cell.r}`, cell.terrain]));
    terrainIndexCache.set(mapConfig, { source, map });
    return map;
  }

  function setTerrain(pos, terrain) {
    return setTerrainIn(config, pos, terrain);
  }

  function setTerrainIn(mapConfig, pos, terrain) {
    if (!isPlayableCell(mapConfig, pos)) return false;
    // 该格已是目标地形时直接返回：重建数组会把这格挪到末尾，序列化结果随之变化，
    // syncAll 就会把一次「什么都没改」的重刷当成修改压进撤销栈。
    if (terrainIn(mapConfig, pos) === terrain) return true;
    // 同样用替换代替原地修改，保证 terrainCells 的索引缓存能察觉变化。
    const rest = (mapConfig.terrainCells || []).filter(cell => !(cell.q === pos.q && cell.r === pos.r));
    mapConfig.terrainCells = terrain !== 'plain'
      ? [...rest, { q: pos.q, r: pos.r, terrain }]
      : rest;
    return true;
  }

  function objectAt(pos) {
    return objectIn(config, pos);
  }

  function objectIn(mapConfig, pos) {
    if (mapConfig.spawnMode) {
      for (let slotIndex = 0; slotIndex < mapConfig.spawnSlots.length; slotIndex++) {
        const slot = mapConfig.spawnSlots[slotIndex];
        if (slot.headquarters.q === pos.q && slot.headquarters.r === pos.r) {
          return { type: 'spawnHeadquarters', slotIndex, object: slot.headquarters };
        }
        const unitIndex = slot.startingUnits.findIndex(unit => unit.q === pos.q && unit.r === pos.r);
        if (unitIndex >= 0) return { type: 'spawnUnit', slotIndex, unitIndex, object: slot.startingUnits[unitIndex] };
      }
    }
    for (const player of ['player_a', 'player_b']) {
      if (mapConfig.spawnMode) break;
      const hq = mapConfig.headquarters[player];
      if (hq.q === pos.q && hq.r === pos.r) return { type: 'headquarters', player, object: hq };
    }
    const cpIndex = mapConfig.controlPoints.findIndex(point => point.q === pos.q && point.r === pos.r);
    if (cpIndex >= 0) return { type: 'controlPoint', index: cpIndex, object: mapConfig.controlPoints[cpIndex] };
    // 出生槽模式下 startingUnits 只是加载时从槽派生的镜像，从未随编辑同步，不能参与命中判定。
    if (!mapConfig.spawnMode) {
      const unitIndex = mapConfig.startingUnits.findIndex(unit => unit.q === pos.q && unit.r === pos.r);
      if (unitIndex >= 0) return { type: 'startingUnit', index: unitIndex, object: mapConfig.startingUnits[unitIndex] };
    }
    return null;
  }

  function hasFixedObjectAt(pos, ignore) {
    return hasFixedObjectIn(config, pos, ignore);
  }

  function hasFixedObjectIn(mapConfig, pos, ignore) {
    const hit = objectIn(mapConfig, pos);
    if (!hit) return false;
    if (!ignore) return true;
    return !(
      hit.type === ignore.type
      && hit.index === ignore.index
      && hit.player === ignore.player
      && hit.slotIndex === ignore.slotIndex
      && hit.unitIndex === ignore.unitIndex
    );
  }

  function canPlace(pos, ignore) {
    return canPlaceIn(config, pos, ignore);
  }

  function canPlaceIn(mapConfig, pos, ignore) {
    return isPlayableCell(mapConfig, pos) && !hasFixedObjectIn(mapConfig, pos, ignore);
  }

  // 选中态 / 拖拽态都只存「指向哪个对象」的引用（类型 + 下标），取实体时统一走这里，避免三处各写一遍。
  function resolveObjectRef(mapConfig, ref) {
    if (!ref) return null;
    if (ref.type === 'headquarters') return mapConfig.headquarters[ref.player];
    if (ref.type === 'spawnHeadquarters') return mapConfig.spawnSlots[ref.slotIndex]?.headquarters;
    if (ref.type === 'controlPoint') return mapConfig.controlPoints[ref.index];
    if (ref.type === 'spawnUnit') return mapConfig.spawnSlots[ref.slotIndex]?.startingUnits[ref.unitIndex];
    if (ref.type === 'startingUnit') return mapConfig.startingUnits[ref.index];
    return null;
  }

  /** 移动对象的失败原因；返回 null 表示可以放下去。同格视为无操作，不算失败。 */
  function objectMoveError(mapConfig, ref, target) {
    const obj = resolveObjectRef(mapConfig, ref);
    if (!obj) return '对象已不存在';
    if (obj.q === target.q && obj.r === target.r) return null;
    if (!isPlayableCell(mapConfig, target)) return '目标格不属于地图，请先添加地块';
    if (!canPlaceIn(mapConfig, target, ref)) return '目标格已有固定对象';
    return null;
  }

  /** 移动地形的失败原因；返回 null 表示可以放下去。目标格必须是空白的平地。 */
  function terrainMoveError(mapConfig, from, to) {
    if (!isPlayableCell(mapConfig, from)) return '起始格不属于地图';
    if (terrainIn(mapConfig, from) === 'plain') return '起始格没有可移动的地形';
    if (from.q === to.q && from.r === to.r) return null;
    if (!isPlayableCell(mapConfig, to)) return '目标格不属于地图，请先添加地块';
    if (objectIn(mapConfig, to)) return '目标格存在对象，不能移动地形';
    if (terrainIn(mapConfig, to) !== 'plain') return '目标格已有地形，请先恢复为平地';
    return null;
  }

  function moveMapObject(mapConfig, ref, target) {
    const error = objectMoveError(mapConfig, ref, target);
    if (error) return { ok: false, error };
    const obj = resolveObjectRef(mapConfig, ref);
    const moved = obj.q !== target.q || obj.r !== target.r;
    obj.q = target.q;
    obj.r = target.r;
    return { ok: true, moved };
  }

  function moveMapTerrain(mapConfig, from, to) {
    const error = terrainMoveError(mapConfig, from, to);
    if (error) return { ok: false, error };
    const terrain = terrainIn(mapConfig, from);
    const moved = from.q !== to.q || from.r !== to.r;
    if (moved) {
      setTerrainIn(mapConfig, to, terrain);
      setTerrainIn(mapConfig, from, 'plain');
    }
    return { ok: true, moved };
  }

  function nextControlPointId() {
    let i = config.controlPoints.length + 1;
    const ids = new Set(config.controlPoints.map(point => point.id));
    while (ids.has(`cp_${i}`)) i += 1;
    return `cp_${i}`;
  }

  function selectObject(hit, pos) {
    selected = hit ? { ...hit } : { type: 'cell', object: { q: pos.q, r: pos.r } };
    activateInspectorTab('selection');
    renderSelection();
    drawBoard();
  }

  function placeAt(pos) {
    if (!isValidHex(pos, config.radius)) return;
    if (tool === 'add-cell') {
      const existed = isPlayableCell(config, pos);
      // 用新数组替换而非原地 push：playableCells 的 Set 索引按数组引用缓存，原地改会让它读到旧值。
      if (!existed) config.playableCells = [...materializePlayableCells(config), { q: pos.q, r: pos.r }];
      selected = { type: 'cell', object: { q: pos.q, r: pos.r } };
    } else if (tool === 'remove-cell') {
      removePlayableCell(pos);
    } else if (tool === 'plain' || tool === 'water' || tool === 'blocker') {
      if (!isPlayableCell(config, pos)) return setStatus('该位置不属于地图，请先添加地块', 'err');
      setTerrain(pos, tool);
      selected = { type: 'cell', object: { q: pos.q, r: pos.r } };
    } else if (tool === 'hq') {
      if (config.spawnMode) {
        const slotIndex = selectedSlotIndex();
        if (slotIndex < 0) return setStatus('请先选择出生槽', 'err');
        const ignore = { type: 'spawnHeadquarters', slotIndex };
        if (!canPlace(pos, ignore)) return setStatus(`该格已有固定对象，不能放置${hqTerm()}`, 'err');
        config.spawnSlots[slotIndex].headquarters = { q: pos.q, r: pos.r };
        selected = { type: 'spawnHeadquarters', slotIndex, object: config.spawnSlots[slotIndex].headquarters };
      } else {
        const player = els.toolOwner.value;
        const ignore = { type: 'headquarters', player };
        if (!canPlace(pos, ignore)) return setStatus(`该格已有固定对象，不能放置${hqTerm()}`, 'err');
        config.headquarters[player] = { q: pos.q, r: pos.r };
        selected = { type: 'headquarters', player, object: config.headquarters[player] };
      }
    } else if (tool === 'control') {
      if (!canPlace(pos)) return setStatus('该格已有固定对象，不能放置据点', 'err');
      const point = { id: nextControlPointId(), name: `据点 ${config.controlPoints.length + 1}`, kind: els.toolControlKind.value || 'supply', q: pos.q, r: pos.r };
      config.controlPoints.push(point);
      selected = { type: 'controlPoint', index: config.controlPoints.length - 1, object: point };
    } else if (tool === 'unit') {
      if (!canPlace(pos)) return setStatus('该格已有固定对象，不能放置初始单位', 'err');
      if (config.spawnMode) {
        const slotIndex = selectedSlotIndex();
        if (slotIndex < 0) return setStatus('请先选择出生槽', 'err');
        const unit = { type: els.toolUnitType.value, q: pos.q, r: pos.r };
        config.spawnSlots[slotIndex].startingUnits.push(unit);
        selected = { type: 'spawnUnit', slotIndex, unitIndex: config.spawnSlots[slotIndex].startingUnits.length - 1, object: unit };
      } else {
        const unit = { owner: els.toolOwner.value, type: els.toolUnitType.value, q: pos.q, r: pos.r };
        config.startingUnits.push(unit);
        selected = { type: 'startingUnit', index: config.startingUnits.length - 1, object: unit };
      }
    } else if (tool === 'delete') {
      deleteAt(pos);
    } else {
      selectObject(objectAt(pos), pos);
    }
    if (['hq', 'control', 'unit'].includes(tool) && selected) activateInspectorTab('selection');
    syncAll();
  }

  function removePlayableCell(pos) {
    if (!isPlayableCell(config, pos)) return setStatus('该位置已经在地图外', 'err');
    if (objectAt(pos)) return setStatus('该格存在总部、据点或单位，不能移除地块', 'err');
    if (terrainAt(pos) !== 'plain') return setStatus('请先将该格地形恢复为平地，再移除地块', 'err');
    config.playableCells = playableCells(config).filter(cell => cell.q !== pos.q || cell.r !== pos.r);
    selected = null;
  }

  function deleteAt(pos) {
    const hit = objectAt(pos);
    if (!hit) {
      setTerrain(pos, 'plain');
      selected = { type: 'cell', object: { q: pos.q, r: pos.r } };
      return;
    }
    if (hit.type === 'headquarters' || hit.type === 'spawnHeadquarters') return setStatus(`${hqTerm()}必须存在，可用${hqTerm()}工具移动位置`, 'err');
    if (hit.type === 'controlPoint') {
      const removedId = config.controlPoints[hit.index].id;
      config.controlPoints.splice(hit.index, 1);
      updateSpawnControlPointReferences(config, removedId);
    }
    if (hit.type === 'startingUnit') config.startingUnits.splice(hit.index, 1);
    if (hit.type === 'spawnUnit') config.spawnSlots[hit.slotIndex].startingUnits.splice(hit.unitIndex, 1);
    selected = null;
  }

  /**
   * 同步炮火预览控件：按模式显隐 → 重算 timeline → 夹取轮次 → 回写滑块 min/max/value 与读数。
   * 预览轮次只活在 DOM 侧，写不进 config；读数只在这一处，不额外加解释文案。
   */
  function syncArtilleryPreview() {
    const timeline = artilleryTimeline(config);
    if (!timeline) {
      previewRound = null;
      artilleryPreviewView = null;
      if (els.artilleryPreview) els.artilleryPreview.hidden = true;
      if (els.artilleryRound) els.artilleryRound.value = '1';
      if (els.artilleryPreviewLabel) els.artilleryPreviewLabel.textContent = '';
      return;
    }
    if (els.artilleryPreview) els.artilleryPreview.hidden = false;
    // 默认从 startRound 开始（打开就有画面）；改半径 / 改参数 / 导入后自动夹回 [1, maxRound]。
    const nextRound = clampPreviewRound(previewRound, timeline);
    previewRound = nextRound;
    if (els.artilleryRound) {
      els.artilleryRound.min = '1';
      els.artilleryRound.max = String(timeline.maxRound);
      els.artilleryRound.value = String(nextRound);
    }
    artilleryPreviewView = artilleryPreviewAt(config, nextRound);
    renderArtilleryPreviewLabel();
  }

  function renderArtilleryPreviewLabel() {
    if (!els.artilleryPreviewLabel) return;
    const view = artilleryPreviewView;
    if (!view) {
      els.artilleryPreviewLabel.textContent = '';
      return;
    }
    els.artilleryPreviewLabel.textContent = view.settled
      ? `第 ${view.round} 轮 · 已收到底`
      : `第 ${view.round} 轮 · 半径 ${view.safeRadius} · 下次收缩 ${view.nextShrinkRound}`;
  }

  /** 拖动滑块只改预览轮次，不走 syncAll（否则每次 pointermove 都重渲染 inspector / 校验列表）。 */
  function onArtilleryRoundInput() {
    const raw = Number(els.artilleryRound?.value);
    if (!Number.isFinite(raw)) return;
    previewRound = Math.round(raw);
    artilleryPreviewView = artilleryPreviewAt(config, previewRound);
    renderArtilleryPreviewLabel();
    drawBoard();
  }

  function drawBoard() {
    computeLayout();
    applyCanvasDprTransform(ctx, canvasRatio);
    ctx.clearRect(0, 0, layout.width, layout.height);
    ctx.fillStyle = '#0a0e14';
    ctx.fillRect(0, 0, layout.width, layout.height);
    for (const cell of allCells(config.radius)) {
      pathHex(cell.q, cell.r, 1);
      const playable = isPlayableCell(config, cell);
      if (playable) {
        ctx.fillStyle = TERRAIN_COLORS[terrainAt(cell)] || TERRAIN_COLORS.plain;
        ctx.fill();
      }
      ctx.strokeStyle = playable ? '#20313d' : 'rgba(62,84,99,.3)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // 炮火预览覆盖层：插在地形之后、hover / 据点 / 单位之前，颜色与线宽与实战 drawBoard 逐字一致。
    if (artilleryPreviewView) {
      for (const cell of artilleryPreviewView.warning) {
        pathHex(cell.q, cell.r, 2);
        ctx.fillStyle = 'rgba(244, 177, 66, .22)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 205, 105, .72)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      for (const cell of artilleryPreviewView.danger) {
        pathHex(cell.q, cell.r, 2);
        ctx.fillStyle = 'rgba(205, 55, 45, .34)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 95, 75, .68)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
    if (hoverCell) {
      pathHex(hoverCell.q, hoverCell.r, 2);
      ctx.fillStyle = 'rgba(102,204,255,.13)';
      ctx.fill();
    }
    // 拖拽预览：起点描边、目标格按合法 / 非法着色；不写 config，松手才落子。
    if (drag) {
      pathHex(drag.from.q, drag.from.r, 2);
      ctx.strokeStyle = '#66ccff';
      ctx.lineWidth = 2;
      ctx.stroke();
      if (drag.target) {
        const invalid = dragError(drag.target);
        pathHex(drag.target.q, drag.target.r, 2);
        ctx.fillStyle = invalid ? 'rgba(205,55,45,.28)' : 'rgba(102,204,255,.26)';
        ctx.fill();
        ctx.strokeStyle = invalid ? 'rgba(255,95,75,.85)' : 'rgba(102,204,255,.9)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    for (const point of config.controlPoints) drawControlPoint(point);
    if (config.spawnMode) {
      config.spawnSlots.forEach((slot, slotIndex) => {
        if (isAnnihilationMode(config.mode)) drawSpawnAnchor(slot.id, slot.headquarters, slotIndex);
        else drawHeadquarters(slot.id, slot.headquarters, slotIndex);
        slot.startingUnits.forEach(unit => drawUnit({ ...unit, owner: slot.id, slotIndex }));
      });
    } else {
      for (const player of ['player_a', 'player_b']) drawHeadquarters(player, config.headquarters[player]);
      for (const unit of config.startingUnits) drawUnit(unit);
    }
  }

  function drawUnitGlyph(type, x, y) {
    ctx.save();
    ctx.fillStyle = '#071016';
    ctx.strokeStyle = '#071016';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    switch (type) {
      case 'infantry': {
        ctx.moveTo(x, y - 5); ctx.lineTo(x, y + 5);
        ctx.moveTo(x - 5, y); ctx.lineTo(x + 5, y);
        ctx.stroke();
        break;
      }
      case 'scout': {
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x - 5, y + 4);
        ctx.lineTo(x + 5, y + 4);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'heavy': {
        ctx.fillRect(x - 5, y - 5, 10, 10);
        break;
      }
      case 'ranger': {
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x + 4, y);
        ctx.lineTo(x, y + 6);
        ctx.lineTo(x - 4, y);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'support': {
        ctx.moveTo(x - 2, y - 5); ctx.lineTo(x + 2, y - 5);
        ctx.lineTo(x + 2, y - 2); ctx.lineTo(x + 5, y - 2);
        ctx.lineTo(x + 5, y + 2); ctx.lineTo(x + 2, y + 2);
        ctx.lineTo(x + 2, y + 5); ctx.lineTo(x - 2, y + 5);
        ctx.lineTo(x - 2, y + 2); ctx.lineTo(x - 5, y + 2);
        ctx.lineTo(x - 5, y - 2); ctx.lineTo(x - 2, y - 2);
        ctx.closePath();
        ctx.fill();
        break;
      }
      default:
        break;
    }
    ctx.restore();
  }

  function drawControlPointGlyph(kind, x, y) {
    ctx.save();
    ctx.fillStyle = '#071016';
    ctx.strokeStyle = '#071016';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    switch (kind) {
      case 'supply': {
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'forward_base': {
        ctx.moveTo(x - 3, y + 6);
        ctx.lineTo(x - 3, y - 6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x - 3, y - 6);
        ctx.lineTo(x + 6, y - 2);
        ctx.lineTo(x - 3, y + 2);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'repair': {
        ctx.arc(x, y - 1, 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + 3, y + 3);
        ctx.lineTo(x + 6, y + 6);
        ctx.stroke();
        break;
      }
      default:
        break;
    }
    ctx.restore();
  }

  // 出生锚点底色：槽位色半透明六边形，总部与出生点共用
  function drawAnchorBase(hq, color) {
    const p = hexToPixel(hq.q, hq.r);
    pathHex(hq.q, hq.r, 5);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.78;
    ctx.fill();
    ctx.globalAlpha = 1;
    return p;
  }

  function drawHeadquarters(player, hq, slotIndex = null) {
    const p = drawAnchorBase(hq, OWNER_COLORS[player] || slotColor(slotIndex || 0));
    ctx.save();
    ctx.fillStyle = '#071016';
    ctx.beginPath();
    ctx.fillRect(p.x - 6, p.y - 2, 12, 8);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - 8);
    ctx.lineTo(p.x - 7, p.y - 2);
    ctx.lineTo(p.x + 7, p.y - 2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 歼灭模式出生锚点：旗标造型（整体居中于格心），与总部房屋图标区分
  function drawSpawnAnchor(player, hq, slotIndex = null) {
    const p = drawAnchorBase(hq, OWNER_COLORS[player] || slotColor(slotIndex || 0));
    ctx.save();
    ctx.fillStyle = '#071016';
    // 旗杆：p.x-4..p.x-2，与旗面共同占据 p.x-4..p.x+4，格心居中
    ctx.fillRect(p.x - 4, p.y - 9, 2, 11);
    // 旗面
    ctx.beginPath();
    ctx.moveTo(p.x - 2, p.y - 9);
    ctx.lineTo(p.x + 4, p.y - 5);
    ctx.lineTo(p.x - 2, p.y - 1);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawControlPoint(point) {
    const p = hexToPixel(point.q, point.r);
    pathHex(point.q, point.r, 6);
    ctx.strokeStyle = '#d6b34a';
    ctx.lineWidth = 2;
    ctx.stroke();
    drawControlPointGlyph(point.kind || 'supply', p.x, p.y);
  }

  function drawUnit(unit) {
    const p = hexToPixel(unit.q, unit.r);
    ctx.fillStyle = OWNER_COLORS[unit.owner] || (Number.isInteger(unit.slotIndex) ? slotColor(unit.slotIndex) : '#d8e0e8');
    ctx.beginPath();
    ctx.arc(p.x, p.y, HEX_SIZE * 0.42, 0, Math.PI * 2);
    ctx.fill();
    drawUnitGlyph(unit.type, p.x, p.y);
  }

  function bindNumberInput(input, getValue, setValue, min = 0) {
    input.value = getValue();
    input.addEventListener('change', () => {
      const value = Number(input.value);
      setValue(Number.isFinite(value) ? Math.max(min, value) : min);
      syncAll();
    });
  }

  function renderGlobalFields() {
    els.mapName.value = config.name;
    els.mapDescription.value = config.description;
    els.mapRadius.value = config.radius;
    els.mapRadius.min = isAnnihilationMode(config.mode) ? '2' : '1';
    els.mapMode.querySelectorAll('[data-mode]').forEach(button => {
      const active = button.dataset.mode === config.mode;
      button.setAttribute('aria-pressed', String(active));
    });
  }

  // 总部/出生点工具按钮随玩法模式切换文案与图标
  function renderHQToolLabel() {
    const labelEl = $('hq-tool-label');
    if (!labelEl) return;
    const button = labelEl.closest('.tool-button');
    const iconEl = $('hq-tool-icon');
    const label = hqTerm();
    labelEl.textContent = label;
    button.title = `放置${label}`;
    if (iconEl) iconEl.className = `token-icon ${isAnnihilationMode(config.mode) ? 'spawn-point' : 'headquarters'}`;
    // 当前激活工具是总部/出生点时同步提示条
    if (tool === 'hq') els.toolHint.textContent = label;
  }

  function renderAnnihilationFields() {
    const active = isAnnihilationMode(config.mode);
    els.annihilationPanel.hidden = !active;
    if (!active) {
      els.artilleryFields.innerHTML = '';
      return;
    }
    if (!config.annihilation) config.annihilation = defaultAnnihilation(config.radius);
    const artillery = config.annihilation.artillery;
    els.artilleryFields.innerHTML = [
      fieldHtml('artillery:startRound', '开始轮次', artillery.startRound, 1),
      fieldHtml('artillery:intervalRounds', '收缩间隔', artillery.intervalRounds, 1),
      fieldHtml('artillery:damage', '炮火伤害', artillery.damage, 1),
      fieldHtml('artillery:minimumSafeRadius', '最小安全半径', artillery.minimumSafeRadius, 0, Math.max(1, config.radius - 1)),
    ].join('');
    els.artilleryFields.querySelectorAll('input[data-bind]').forEach(input => {
      input.addEventListener('change', () => {
        const [, key] = input.dataset.bind.split(':');
        config.annihilation.artillery[key] = clampBoundNumber(input.value, input.min, input.max);
        syncAll();
      });
    });
  }

  function renderFogFields() {
    const active = isFogMode(config.mode);
    els.fogPanel.hidden = !active;
    if (!active) {
      els.fogFields.innerHTML = '';
      return;
    }
    if (!config.fog) config.fog = defaultFog();
    const maxTurns = Number.isInteger(config.balance?.maxTurns) && config.balance.maxTurns >= 1
      ? config.balance.maxTurns
      : null;
    const reveal = config.fog.revealFromRound === null || config.fog.revealFromRound === undefined
      ? ''
      : config.fog.revealFromRound;
    els.fogFields.innerHTML = [
      ...FOG_UNIT_ORDER.map(type => fieldHtml(
        `fogvision:${type}`,
        `${UNIT_NAMES[type]}视野`,
        config.fog.vision?.[type] ?? FOG_VISION_DEFAULTS[type],
        0,
        FOG_VISION_MAX,
      )),
      // 空值即 null（全程迷雾）；max 跟随最大回合，超出时在 change 里收口，校验再兜底。
      fieldHtml('fog:revealFromRound', '揭雾轮次（空 = 终局）', reveal, 1, maxTurns),
    ].join('');
    els.fogHint.textContent = maxTurns === null
      ? '视野半径 0–8；揭雾轮次留空表示全程迷雾，终局公开；本图无回合上限。'
      : `视野半径 0–8；揭雾轮次留空表示全程迷雾，终局公开；不得超过最大回合 ${maxTurns}。`;
    els.fogFields.querySelectorAll('input[data-bind]').forEach(input => {
      input.addEventListener('change', () => {
        const [group, key] = input.dataset.bind.split(':');
        if (group === 'fogvision') {
          config.fog.vision[key] = clampBoundNumber(input.value, input.min, input.max);
        } else if (group === 'fog') {
          const raw = String(input.value).trim();
          config.fog.revealFromRound = raw === '' ? null : clampBoundNumber(raw, input.min, input.max);
        }
        syncAll();
      });
    });
  }

  // 关闭追赶补给时暂存参数，重新启用时恢复，避免用户只是临时关掉开关就丢配置。
  let comebackSupplyDraft = null;
  // 无回合上限开关同理：切回有限时还原此前填写的回合数。
  let maxTurnsDraft = null;

  function defaultComebackSupply() {
    return { startRound: 3, scoreGapPercent: 40, amountPerRound: 20 };
  }

  function clampBoundNumber(raw, min, max) {
    let value = Math.max(Number(min || 0), Number(raw) || 0);
    if (max !== '' && max != null && Number.isFinite(Number(max))) {
      value = Math.min(Number(max), value);
    }
    return value;
  }

  // 回显与标签：显式写过 komi 就直接显示配置值；只有回退到历史折算、且各座位折算结果不等时
  // 才补一句警告，避免长标签常态占据字段格。
  function komiSuppliesField(mapConfig) {
    const komi = mapConfig.balance?.komi;
    if (komi) return fieldHtml('komi:supplies', '先手贴目（补给）', komi.supplies, 0, 999);
    const legacy = legacyKomiSupplies(mapConfig);
    if (legacy.uniform) return fieldHtml('komi:supplies', '先手贴目（补给）', legacy.minimum, 0, 999);
    return fieldHtml('komi:supplies',
      `先手贴目（补给）· 各座出生收入 ${legacy.minimum}~${legacy.maximum} 不等，按最低`,
      legacy.minimum, 0, 999);
  }

  function renderBalanceFields() {
    const comeback = config.balance.comebackSupply;
    const draft = comeback || comebackSupplyDraft || defaultComebackSupply();
    els.balanceFields.innerHTML = [
      ...BALANCE_KEYS.map(([key, label, min]) => key === 'maxTurns' && config.balance[key] === null
        ? fieldHtml(`balance:${key}`, label, '', min, null, true)
        : fieldHtml(`balance:${key}`, label, config.balance[key], min)),
      `<label class="toggle-field">无回合上限 <input id="unlimited-turns-enabled" type="checkbox"${config.balance.maxTurns === null ? ' checked' : ''} /></label>`,
      ...WEIGHT_KEYS.map(([key, label]) => fieldHtml(`weight:${key}`, `裁决 ${label}`, config.balance.adjudicationWeights[key], 0)),
      // 歼灭模式没有总部，总部规格仅作占位，隐藏避免误导
      ...(isAnnihilationMode(config.mode)
        ? []
        : [
          fieldHtml('hq:hp', '总部 HP', config.headquartersSpec.hp, 1),
          fieldHtml('hq:defense', '总部防御', config.headquartersSpec.defense, 0),
          `<label class="toggle-field">总部可部署 <input id="hq-deploy-enabled" type="checkbox"${config.balance.deployFromHq !== false ? ' checked' : ''} /></label>`,
        ]),
      `<label class="toggle-field">启用追赶补给 <input id="comeback-enabled" type="checkbox"${comeback ? ' checked' : ''} /></label>`,
      fieldHtml('comeback:startRound', '追赶开始轮次', draft.startRound ?? 3, 1, null, !comeback),
      fieldHtml('comeback:scoreGapPercent', '追赶分差百分比', draft.scoreGapPercent ?? 40, 1, 100, !comeback),
      fieldHtml('comeback:amountPerRound', '追赶每轮补给', draft.amountPerRound ?? 20, 1, null, !comeback),
      // 先手贴目只存在于顺序回合：同时回合没有先手位置，不渲染该字段。
      ...(config.mode === 'standard' || config.mode === 'annihilation'
        ? [komiSuppliesField(config)]
        : []),
    ].join('');
    els.balanceFields.querySelectorAll('input[data-bind]').forEach(input => {
      input.addEventListener('change', () => {
        const [group, key] = input.dataset.bind.split(':');
        const value = clampBoundNumber(input.value, input.min, input.max);
        if (group === 'balance') config.balance[key] = value;
        if (group === 'weight') config.balance.adjudicationWeights[key] = value;
        if (group === 'hq') config.headquartersSpec[key] = value;
        if (group === 'comeback' && config.balance.comebackSupply) config.balance.comebackSupply[key] = value;
        if (group === 'komi') config.balance.komi = { supplies: value };
        syncAll();
      });
    });
    document.getElementById('comeback-enabled').addEventListener('change', event => {
      if (event.target.checked) {
        config.balance.comebackSupply = {
          ...(comebackSupplyDraft || defaultComebackSupply()),
        };
        comebackSupplyDraft = null;
      } else if (config.balance.comebackSupply) {
        comebackSupplyDraft = { ...config.balance.comebackSupply };
        delete config.balance.comebackSupply;
      }
      syncAll();
    });
    document.getElementById('unlimited-turns-enabled').addEventListener('change', event => {
      if (event.target.checked) {
        maxTurnsDraft = typeof config.balance.maxTurns === 'number' ? config.balance.maxTurns : null;
        config.balance.maxTurns = null;
      } else {
        config.balance.maxTurns = maxTurnsDraft ?? defaultBalance().maxTurns;
        maxTurnsDraft = null;
      }
      syncAll();
    });
    // 缺省即允许总部部署：勾选时删键保持地图 JSON 干净，只有禁用才落 `false`。
    document.getElementById('hq-deploy-enabled')?.addEventListener('change', event => {
      if (event.target.checked) delete config.balance.deployFromHq;
      else config.balance.deployFromHq = false;
      syncAll();
    });
  }

  function fieldHtml(bind, label, value, min, max = null, disabled = false) {
    return `<label>${esc(label)} <input data-bind="${esc(bind)}" type="number" min="${min}"${max === null ? '' : ` max="${max}"`}${disabled ? ' disabled' : ''} value="${esc(value)}" /></label>`;
  }

  function renderUnitSpecs() {
    els.unitSpecFields.innerHTML = UNIT_TYPES.map(type => {
      const spec = config.units[type];
      const fields = ['hp', 'attack', 'defense', 'moveRange', 'attackRange', 'healRange', 'cost', 'healPower']
        .filter(key => (key !== 'healPower' || type === 'support' || key in spec)
          && (key !== 'healRange' || key in spec))
        .map(key => fieldHtml(`unit:${type}:${key}`, UNIT_SPEC_NAMES[key] || key, spec[key] ?? 0, 0)).join('');
      return `<div class="spec-card"><h3>${esc(UNIT_NAMES[type])}</h3><div class="field-grid compact">${fields}
        <label>可占点 <select data-bind="unit:${esc(type)}:canCapture"><option value="true"${spec.canCapture ? ' selected' : ''}>是</option><option value="false"${!spec.canCapture ? ' selected' : ''}>否</option></select></label>
      </div></div>`;
    }).join('');
    els.unitSpecFields.querySelectorAll('[data-bind]').forEach(input => {
      input.addEventListener('change', () => {
        const [, type, key] = input.dataset.bind.split(':');
        config.units[type][key] = key === 'canCapture' ? input.value === 'true' : Math.max(0, Number(input.value) || 0);
        syncAll();
      });
    });
  }

  function renderControlTypes() {
    if (!config.balance.controlPointTypes) config.balance.controlPointTypes = defaultControlPointTypes();
    els.controlTypeFields.innerHTML = CONTROL_POINT_KINDS.map(kind => {
      const spec = config.balance.controlPointTypes[kind];
      return `<div class="spec-card"><h3>${esc(CONTROL_POINT_NAMES[kind])}</h3><div class="field-grid compact">
        ${fieldHtml(`cpType:${kind}:income`, '收入', spec.income, 0)}
        ${fieldHtml(`cpType:${kind}:deployDiscount`, '部署折扣', spec.deployDiscount, 0)}
        ${fieldHtml(`cpType:${kind}:repairAmount`, '维修量', spec.repairAmount, 0)}
        <label>可部署 <input type="checkbox" data-bind="cpType:${esc(kind)}:canDeploy"${spec.canDeploy !== false ? ' checked' : ''}></label>
      </div></div>`;
    }).join('');
    els.controlTypeFields.querySelectorAll('input[data-bind]').forEach(input => {
      input.addEventListener('change', () => {
        const [, kind, key] = input.dataset.bind.split(':');
        config.balance.controlPointTypes[kind][key] = key === 'canDeploy' ? input.checked : Math.max(0, Number(input.value) || 0);
        syncAll();
      });
    });
  }

  function renderSpawnLayouts() {
    if (!config.spawnMode) {
      els.spawnLayoutFields.innerHTML = `<p class="outside-cell-hint">当前使用旧式双人出生配置。转换后可编辑 2–8 人出生槽和布局。</p>
        <button id="enable-spawn-mode" type="button">转换为多人出生布局</button>`;
      $('enable-spawn-mode').addEventListener('click', () => {
        activateSpawnMode();
        syncAll();
      });
      return;
    }

    const slotOptions = selectedId => config.spawnSlots.map(slot =>
      `<option value="${esc(slot.id)}"${slot.id === selectedId ? ' selected' : ''}>${esc(slot.id)}</option>`).join('');
    const controlPointOptions = (slotIndex, selectedId) => {
      const options = config.controlPoints.map(point => {
        const usedByAnother = config.spawnSlots.some((slot, index) => index !== slotIndex && slot.controlPointId === point.id);
        return `<option value="${esc(point.id)}"${point.id === selectedId ? ' selected' : ''}${usedByAnother ? ' disabled' : ''}>${esc(point.name)} (${esc(point.id)})</option>`;
      }).join('');
      return `<option value="">请选择据点</option>${options}`;
    };
    const slotRows = config.spawnSlots.map((slot, index) => `<div class="spawn-slot-row" data-slot-index="${index}">
      <span class="spawn-color" style="background:${slotColor(index)}"></span>
      <input class="spawn-slot-id" value="${esc(slot.id)}" aria-label="出生槽 ID" />
      <button class="spawn-select" type="button">选择</button>
      <button class="spawn-delete danger" type="button">删除</button>
      ${isAnnihilationMode(config.mode) ? `<label class="spawn-control-point-field">绑定出生据点
        <select class="spawn-control-point">${controlPointOptions(index, slot.controlPointId)}</select>
      </label>` : ''}
    </div>`).join('');
    const layoutRows = Array.from({ length: 7 }, (_, offset) => offset + 2).map(count => {
      const selectedSlots = Array.isArray(config.layouts?.[count]) ? config.layouts[count] : null;
      const selects = selectedSlots
        ? Array.from({ length: count }, (_, index) => `<select class="layout-slot" data-position="${index}">${slotOptions(selectedSlots[index])}</select>`).join('')
        : '';
      return `<div class="layout-row" data-count="${count}">
        <label><input class="layout-enabled" type="checkbox"${selectedSlots ? ' checked' : ''} /> ${count} 人</label>
        ${selects}
      </div>`;
    }).join('');
    els.spawnLayoutFields.innerHTML = `<div class="spawn-toolbar"><button id="spawn-add" type="button">新增出生槽</button><span class="outside-cell-hint">${hqTerm()}工具和单位工具作用于当前选择槽</span></div>${slotRows}${layoutRows}`;

    $('spawn-add').addEventListener('click', () => {
      if (config.spawnSlots.length >= 8) return setStatus('出生槽最多 8 个', 'err');
      const preferred = selected?.type === 'cell' ? selected.object : null;
      const position = preferred && canPlace(preferred) ? preferred : playableCells(config).find(cell => canPlace(cell));
      if (!position) return setStatus(`没有可用于新${hqTerm()}的空格`, 'err');
      let number = config.spawnSlots.length + 1;
      const ids = new Set(config.spawnSlots.map(slot => slot.id));
      while (ids.has(`slot_${number}`)) number += 1;
      const usedControlPoints = new Set(config.spawnSlots.map(slot => slot.controlPointId).filter(Boolean));
      const availableControlPoint = config.controlPoints.find(point => !usedControlPoints.has(point.id));
      const slot = {
        id: `slot_${number}`,
        headquarters: { ...position },
        ...(isAnnihilationMode(config.mode) && availableControlPoint ? { controlPointId: availableControlPoint.id } : {}),
        startingUnits: [],
      };
      config.spawnSlots.push(slot);
      selected = { type: 'spawnHeadquarters', slotIndex: config.spawnSlots.length - 1, object: slot.headquarters };
      syncAll();
      els.toolOwner.value = slot.id;
    });

    els.spawnLayoutFields.querySelectorAll('.spawn-slot-row').forEach(row => {
      const index = Number(row.dataset.slotIndex);
      row.querySelector('.spawn-slot-id').addEventListener('change', event => {
        const nextId = event.target.value.trim();
        const previousId = config.spawnSlots[index].id;
        if (!nextId || config.spawnSlots.some((slot, slotIndex) => slotIndex !== index && slot.id === nextId)) {
          setStatus('出生槽 ID 必须非空且唯一', 'err');
          return syncAll();
        }
        config.spawnSlots[index].id = nextId;
        for (const slots of Object.values(config.layouts || {})) {
          if (!Array.isArray(slots)) continue;
          for (let position = 0; position < slots.length; position++) if (slots[position] === previousId) slots[position] = nextId;
        }
        syncAll();
      });
      row.querySelector('.spawn-control-point')?.addEventListener('change', event => {
        const controlPointId = event.target.value;
        if (controlPointId) config.spawnSlots[index].controlPointId = controlPointId;
        else delete config.spawnSlots[index].controlPointId;
        syncAll();
      });
      row.querySelector('.spawn-select').addEventListener('click', () => {
        els.toolOwner.value = config.spawnSlots[index].id;
        selected = { type: 'spawnHeadquarters', slotIndex: index, object: config.spawnSlots[index].headquarters };
        activateInspectorTab('selection');
        renderSelection();
        drawBoard();
      });
      row.querySelector('.spawn-delete').addEventListener('click', async () => {
        if (config.spawnSlots.length <= 2) return setStatus('至少保留 2 个出生槽', 'err');
        const removed = config.spawnSlots[index].id;
        const ok = await window.UIDialog.confirm({
          title: `删除出生槽 ${removed}？`,
          message: '该出生槽的初始单位会一并删除，引用它的人数布局会被关闭。',
          confirmText: '删除',
          tone: 'danger',
        });
        if (!ok) return;
        config.spawnSlots.splice(index, 1);
        for (const [count, slots] of Object.entries(config.layouts || {})) {
          if (Array.isArray(slots) && slots.includes(removed)) delete config.layouts[count];
        }
        selected = null;
        syncAll();
      });
    });

    els.spawnLayoutFields.querySelectorAll('.layout-row').forEach(row => {
      const count = Number(row.dataset.count);
      row.querySelector('.layout-enabled').addEventListener('change', event => {
        if (!event.target.checked) delete config.layouts[count];
        else if (config.spawnSlots.length < count) {
          setStatus(`${count} 人布局至少需要 ${count} 个出生槽`, 'err');
          delete config.layouts[count];
        } else config.layouts[count] = config.spawnSlots.slice(0, count).map(slot => slot.id);
        syncAll();
      });
      row.querySelectorAll('.layout-slot').forEach(select => {
        select.addEventListener('change', event => {
          config.layouts[count][Number(event.target.dataset.position)] = event.target.value;
          syncAll();
        });
      });
    });
  }

  function setSelectionIcon(cls, color) {
    els.selectionIcon.className = `token-icon ${cls}`;
    els.selectionIcon.style.color = color || '';
  }

  function hideSelectionIcon() {
    els.selectionIcon.className = 'token-icon hidden';
    els.selectionIcon.style.color = '';
  }

  function renderSelection() {
    if (!selected) {
      els.selectionTitleText.textContent = '未选择';
      hideSelectionIcon();
      els.selectionFields.className = 'selection-fields empty';
      els.selectionFields.textContent = '点击棋盘上的格子或对象进行编辑';
      return;
    }
    els.selectionFields.className = 'selection-fields';
    if (selected.type === 'cell') {
      const pos = selected.object;
      els.selectionTitleText.textContent = `格子 ${pos.q},${pos.r}`;
      hideSelectionIcon();
      if (!isPlayableCell(config, pos)) {
        els.selectionFields.innerHTML = '<p class="outside-cell-hint">该位置在地图边界外，可使用“添加地块”工具恢复。</p>';
        return;
      }
      els.selectionFields.innerHTML = `<div class="field-grid compact">
        <label>地形 <select id="sel-terrain"><option value="plain">平地</option><option value="water">水域</option><option value="blocker">阻挡</option></select></label>
      </div>`;
      $('sel-terrain').value = terrainAt(pos);
      $('sel-terrain').addEventListener('change', e => { setTerrain(pos, e.target.value); syncAll(); });
      return;
    }
    const obj = selected.type === 'headquarters'
      ? config.headquarters[selected.player]
      : selected.type === 'spawnHeadquarters'
        ? config.spawnSlots[selected.slotIndex].headquarters
        : selected.type === 'controlPoint'
          ? config.controlPoints[selected.index]
          : selected.type === 'spawnUnit'
            ? config.spawnSlots[selected.slotIndex].startingUnits[selected.unitIndex]
            : config.startingUnits[selected.index];
    selected.object = obj;
    if (selected.type === 'headquarters') {
      els.selectionTitleText.textContent = `总部 ${selected.player}`;
      setSelectionIcon('headquarters', OWNER_COLORS[selected.player]);
    } else if (selected.type === 'spawnHeadquarters') {
      const slot = config.spawnSlots[selected.slotIndex];
      els.selectionTitleText.textContent = `${hqTerm()} ${slot.id}`;
      setSelectionIcon(isAnnihilationMode(config.mode) ? 'spawn-point' : 'headquarters', slotColor(selected.slotIndex));
    } else if (selected.type === 'controlPoint') {
      els.selectionTitleText.textContent = `据点 ${obj.id}`;
      setSelectionIcon(obj.kind || 'supply', '#d6b34a');
    } else if (selected.type === 'spawnUnit') {
      const slot = config.spawnSlots[selected.slotIndex];
      els.selectionTitleText.textContent = `${slot.id} ${UNIT_NAMES[obj.type]}`;
      setSelectionIcon(obj.type, slotColor(selected.slotIndex));
    } else {
      els.selectionTitleText.textContent = `${obj.owner} ${UNIT_NAMES[obj.type]}`;
      setSelectionIcon(obj.type, OWNER_COLORS[obj.owner]);
    }
    const base = `<div class="field-grid compact">
      <label>q <input id="sel-q" type="number" value="${esc(obj.q)}" /></label>
      <label>r <input id="sel-r" type="number" value="${esc(obj.r)}" /></label>
    </div>`;
    const detail = selected.type === 'controlPoint'
      ? `<label>ID <input id="sel-id" value="${esc(obj.id)}" /></label><label>名称 <input id="sel-name" value="${esc(obj.name)}" /></label>
        <label>类型 <select id="sel-kind">${CONTROL_POINT_KINDS.map(k => `<option value="${k}">${esc(CONTROL_POINT_NAMES[k])}</option>`).join('')}</select></label>`
      : selected.type === 'startingUnit'
        ? `<div class="field-grid compact"><label>玩家 <select id="sel-owner"><option value="player_a">player_a</option><option value="player_b">player_b</option></select></label>
          <label>单位 <select id="sel-type">${UNIT_TYPES.map(type => `<option value="${type}">${esc(UNIT_NAMES[type])}</option>`).join('')}</select></label></div>`
        : selected.type === 'spawnUnit'
          ? `<div class="field-grid compact"><label>出生槽 <input value="${esc(config.spawnSlots[selected.slotIndex].id)}" disabled /></label>
            <label>单位 <select id="sel-type">${UNIT_TYPES.map(type => `<option value="${type}">${esc(UNIT_NAMES[type])}</option>`).join('')}</select></label></div>`
        : '';
    const canDelete = selected.type !== 'headquarters' && selected.type !== 'spawnHeadquarters';
    els.selectionFields.innerHTML = `${detail}${base}<div class="selection-actions"><button id="sel-apply" type="button">应用</button>${canDelete ? '<button id="sel-delete" class="danger" type="button">删除</button>' : ''}</div>`;
    if ($('sel-kind')) $('sel-kind').value = obj.kind || 'supply';
    if ($('sel-owner')) $('sel-owner').value = obj.owner;
    if ($('sel-type')) $('sel-type').value = obj.type;
    $('sel-apply').addEventListener('click', () => applySelectionEdit());
    if ($('sel-delete')) $('sel-delete').addEventListener('click', () => { deleteAt(obj); syncAll(); });
  }

  function applySelectionEdit() {
    if (!selected) return;
    const obj = selected.type === 'headquarters'
      ? config.headquarters[selected.player]
      : selected.type === 'spawnHeadquarters'
        ? config.spawnSlots[selected.slotIndex].headquarters
        : selected.type === 'controlPoint'
          ? config.controlPoints[selected.index]
          : selected.type === 'spawnUnit'
            ? config.spawnSlots[selected.slotIndex].startingUnits[selected.unitIndex]
            : config.startingUnits[selected.index];
    const next = { q: Number($('sel-q').value), r: Number($('sel-r').value) };
    if (!canPlace(next, selected)) return setStatus('目标格越界或已有固定对象', 'err');
    obj.q = next.q;
    obj.r = next.r;
    if (selected.type === 'controlPoint') {
      const previousId = obj.id;
      obj.id = $('sel-id').value.trim() || obj.id;
      obj.name = $('sel-name').value.trim() || obj.name;
      const kind = $('sel-kind').value;
      obj.kind = kind || 'supply';
      if (obj.id !== previousId) {
        updateSpawnControlPointReferences(config, previousId, obj.id);
      }
    }
    if (selected.type === 'startingUnit') {
      obj.owner = $('sel-owner').value;
      obj.type = $('sel-type').value;
    }
    if (selected.type === 'spawnUnit') obj.type = $('sel-type').value;
    syncAll();
  }

  function renderValidation() {
    const serialized = serializeMapConfig(config);
    const errors = validateMapConfig(serialized, 'editor');
    els.badge.textContent = errors.length ? `${errors.length} 个问题` : '可导出';
    els.badge.className = `status-badge ${errors.length ? 'invalid' : 'valid'}`;
    els.validationCount.textContent = `${errors.length} 个问题`;
    // 带坐标 / 下标的错误渲染成可点击项：点一下定位并选中对应对象，省去按文字找格子。
    els.validationList.innerHTML = errors.length
      ? errors.map((error, index) => {
        const target = validationTarget(error);
        const text = esc(formatValidationError(error));
        return target
          ? `<li><button type="button" class="validation-jump" data-error-index="${index}">${text}</button></li>`
          : `<li>${text}</li>`;
      }).join('')
      : '<li>地图配置有效</li>';
    els.validationList.querySelectorAll('.validation-jump').forEach(button => {
      button.addEventListener('click', () => jumpToValidationError(errors[Number(button.dataset.errorIndex)]));
    });
    return errors;
  }

  /**
   * 把校验错误反查成可定位目标：坐标类错误直接给格子，下标类错误给数组位置。
   * 返回 null 表示这条错误没有对应的棋盘位置（如纯参数错误），不渲染成可点击。
   */
  function validationTarget(error) {
    let match = error.match(/\((-?\d+),(-?\d+)\)/);
    if (match) return { cell: { q: Number(match[1]), r: Number(match[2]) } };
    // 出生槽单位要先于普通 startingUnits 匹配：标签 spawnSlots[1].startingUnits[0] 里的下标是槽内下标，
    // 落到全局 startingUnits[0] 上会定位到别的槽的单位。
    match = error.match(/\bspawnSlots\[(\d+)\]\.startingUnits\[(\d+)\]/);
    if (match) return { collection: 'spawnUnits', slotIndex: Number(match[1]), index: Number(match[2]) };
    // 只认已知集合，避免把「balance.xxx must be ...」这类纯参数错误误判成可定位项。
    match = error.match(/\b(terrainCells|controlPoints|startingUnits)\[(\d+)\]/);
    if (match) return { collection: match[1], index: Number(match[2]) };
    return null;
  }

  /** 定位到校验错误对应的位置：优先选中该格上的对象，否则选中格子本身。 */
  function jumpToValidationError(error) {
    if (!error) return;
    const target = validationTarget(error);
    if (!target) return;
    const cell = target.cell || validationPositionIn(config, target);
    if (!cell) return setStatus('该问题没有对应的棋盘位置', 'info');
    if (!isValidHex(cell, config.radius)) return setStatus('该位置已不在当前地图范围内', 'err');
    const hit = objectAt(cell);
    selected = hit ? { ...hit } : { type: 'cell', object: { q: cell.q, r: cell.r } };
    activateInspectorTab('selection');
    syncAll();
  }

  /**
   * 把校验错误的下标反查成坐标。下标来自对「序列化结果」的校验，所以这里也从序列化结果取，
   * 而不是读内存里的数组：serializeMapConfig 会给 terrainCells 排序并过滤，
   * 出生槽模式下也不写出全局 startingUnits，两边下标并不一致。
   */
  function validationPositionIn(mapConfig, target) {
    if (target.collection === 'spawnUnits') {
      const unit = mapConfig.spawnSlots?.[target.slotIndex]?.startingUnits?.[target.index];
      return unit ? { q: Number(unit.q), r: Number(unit.r) } : null;
    }
    const entry = serializeMapConfig(mapConfig)?.[target.collection]?.[target.index];
    return entry ? { q: Number(entry.q), r: Number(entry.r) } : null;
  }

  function syncAll() {
    // 改前快照：只有 config 与上次快照不同才入撤销栈，纯视图刷新不占用撤销步数。
    if (configSnapshot && !restoringHistory) {
      const before = JSON.stringify(configSnapshot);
      const after = JSON.stringify(config);
      if (before !== after) {
        undoStack.push(configSnapshot);
        if (undoStack.length > UNDO_LIMIT) undoStack.shift();
        redoStack.length = 0;
      }
    }
    configSnapshot = deepClone(config);
    syncToolOwnerOptions();
    renderHQToolLabel();
    renderGlobalFields();
    renderAnnihilationFields();
    renderBalanceFields();
    // 放在平衡参数之后：揭雾轮次的上限要读当前 maxTurns。
    renderFogFields();
    renderUnitSpecs();
    renderControlTypes();
    renderSpawnLayouts();
    renderSelection();
    renderValidation();
    // 先算好预览（含滑块读数），再画棋盘，避免画到上一轮的覆盖层。
    syncArtilleryPreview();
    drawBoard();
    renderHistoryButtons();
  }

  /** 恢复到某个历史快照：把当前状态推到另一侧栈，保证撤销后还能重做。 */
  function restoreSnapshot(snapshot) {
    if (!snapshot) return;
    restoringHistory = true;
    try {
      config = deepClone(snapshot);
      // config 换了新对象，两个按对象缓存的索引会自动失效。
      selected = null;
      activateInspectorTab('map');
      syncAll();
    } finally {
      restoringHistory = false;
    }
  }

  function undo() {
    if (!undoStack.length) return setStatus('没有可撤销的操作', 'info');
    redoStack.push(deepClone(config));
    restoreSnapshot(undoStack.pop());
  }

  function redo() {
    if (!redoStack.length) return setStatus('没有可重做的操作', 'info');
    undoStack.push(deepClone(config));
    restoreSnapshot(redoStack.pop());
  }

  function exportJson() {
    const serialized = serializeMapConfig(config);
    const errors = validateMapConfig(serialized, 'export');
    if (errors.length) {
      setStatus('导出失败：请先修复校验问题', 'err');
      renderValidation();
      return;
    }
    downloadFile(`${serialized.name || 'map'}.json`, `${JSON.stringify(serialized, null, 2)}\n`, 'application/json');
    setStatus('地图 JSON 已导出', 'ok');
  }

  function copyJson() {
    const serialized = serializeMapConfig(config);
    const errors = validateMapConfig(serialized, 'copy');
    if (errors.length) return setStatus('复制失败：请先修复校验问题', 'err');
    const text = `${JSON.stringify(serialized, null, 2)}\n`;
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => setStatus('地图 JSON 已复制', 'ok'));
    else setStatus('当前浏览器不支持剪贴板复制', 'err');
  }

  function importJsonFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        config = normalizeImportedMap(JSON.parse(reader.result));
        comebackSupplyDraft = null;
        annihilationDraft = null;
        selected = null;
        activateInspectorTab('map');
        syncAll();
        setStatus(`已导入 ${file.name}`, 'ok');
      } catch (err) {
        setStatus(`导入失败：${window.ErrorText.describe(err)}`, 'err');
      } finally {
        els.importFile.value = '';
      }
    };
    reader.onerror = () => setStatus('读取文件失败', 'err');
    reader.readAsText(file);
  }

  document.querySelectorAll('.tool-button').forEach(button => {
    button.addEventListener('click', () => {
      tool = button.dataset.tool;
      document.querySelectorAll('.tool-button').forEach(btn => btn.classList.toggle('active', btn === button));
      els.toolHint.textContent = button.querySelector('span:last-child')?.textContent?.trim() || button.textContent.trim();
    });
  });
  document.querySelectorAll('[data-inspector-tab]').forEach(tab => {
    tab.addEventListener('click', () => activateInspectorTab(tab.dataset.inspectorTab));
  });
  document.getElementById('btn-zoom-in').addEventListener('click', () => setZoom(zoom + 0.1));
  // 撤销 / 重做：按钮状态随两个栈的长度变化，栈空时禁用。
  function renderHistoryButtons() {
    const undoButton = $('btn-undo');
    const redoButton = $('btn-redo');
    if (undoButton) undoButton.disabled = undoStack.length === 0;
    if (redoButton) redoButton.disabled = redoStack.length === 0;
  }
  $('btn-undo')?.addEventListener('click', undo);
  $('btn-redo')?.addEventListener('click', redo);
  document.addEventListener('keydown', e => {
    // 输入框 / 下拉框里按 Ctrl+Z 交给浏览器处理，不抢文本编辑的撤销。
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    if (!e.ctrlKey && !e.metaKey) return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if ((key === 'z' && e.shiftKey) || key === 'y') {
      e.preventDefault();
      redo();
    }
  });
  document.getElementById('btn-zoom-out').addEventListener('click', () => setZoom(zoom - 0.1));
  document.getElementById('btn-zoom-reset').addEventListener('click', () => setZoom(1));
  // 炮火预览滑块：只重画覆盖层与读数，不重跑 syncAll。
  els.artilleryRound?.addEventListener('input', onArtilleryRoundInput);

  // 窗口或棋盘容器尺寸变化时重新适配，保证 100% 始终等于“整图可见”。
  let fitRefreshFrame = 0;
  function scheduleFitRefresh() {
    if (fitRefreshFrame) return;
    fitRefreshFrame = requestAnimationFrame(() => {
      fitRefreshFrame = 0;
      refreshFitScale();
    });
  }
  window.addEventListener('resize', scheduleFitRefresh);
  watchCanvasPixelRatio(() => drawBoard());
  if (typeof ResizeObserver === 'function') {
    const boardPanel = els.canvas.closest('.board-panel');
    if (boardPanel) new ResizeObserver(scheduleFitRefresh).observe(boardPanel);
  }

  els.mapName.addEventListener('input', () => { config.name = els.mapName.value; renderValidation(); });
  els.mapDescription.addEventListener('input', () => { config.description = els.mapDescription.value; renderValidation(); });
  // 失焦时补一次 syncAll：输入过程中只做实时校验（避免反复重渲染打断光标），
  // 撤销栈的快照在 change 时记录，这样改名是一个独立的撤销步，不会并进下一个操作。
  els.mapName.addEventListener('change', () => syncAll());
  els.mapDescription.addEventListener('change', () => syncAll());
  els.mapMode.querySelectorAll('[data-mode]').forEach(button => {
    button.addEventListener('click', () => {
      const nextMode = button.dataset.mode;
      if (nextMode === config.mode) return;
      if (isAnnihilationMode(config.mode)) annihilationDraft = deepClone(config.annihilation);
      config = configureMapMode(config, nextMode, annihilationDraft);
      selected = null;
      syncAll();
      if (isAnnihilationMode(nextMode) || isFogMode(nextMode)) activateInspectorTab('rules');
      const modeName = { standard: '顺序', annihilation: '歼灭', simultaneous: '同时', royale: '歼灭+同时', fog: '迷雾+同时' }[nextMode];
      setStatus(
        isAnnihilationMode(nextMode)
          ? `已切换为${modeName}模式，请配置出生据点与炮火参数`
          : isFogMode(nextMode)
            ? '已切换为迷雾+同时，请配置出生布局与视野参数'
            : `已切换为${modeName}模式`,
        'ok',
      );
    });
  });
  els.mapRadius.addEventListener('change', async () => {
    const next = Number(els.mapRadius.value);
    const preview = resizeMapRadius(config, next, false);
    if (preview.requiresConfirmation) {
      const ok = await window.UIDialog.confirm({
        title: '缩小地图半径？',
        message: `会移除 ${preview.removed} 个半径外的格子、对象或地形。`,
        confirmText: '继续缩小',
        tone: 'danger',
      });
      if (!ok) {
        els.mapRadius.value = config.radius;
        return;
      }
    }
    config = resizeMapRadius(config, next, true).config;
    selected = null;
    syncAll();
  });
  $('btn-new').addEventListener('click', async () => {
    const ok = await window.UIDialog.confirm({
      title: '新建地图？',
      message: '当前编辑内容会被清空，未导出的改动无法恢复。',
      confirmText: '新建',
      tone: 'danger',
    });
    if (!ok) return;
    config = createDefaultMapConfig();
    comebackSupplyDraft = null;
    annihilationDraft = null;
    selected = null;
    activateInspectorTab('map');
    syncAll();
    setStatus('已新建地图');
  });
  $('btn-import').addEventListener('click', () => els.importFile.click());
  $('btn-export').addEventListener('click', exportJson);
  $('btn-copy-json').addEventListener('click', copyJson);
  els.importFile.addEventListener('change', e => {
    const file = e.target.files[0];
    if (file) importJsonFile(file);
  });
  function updateHoverCell(e) {
    const point = eventPoint(e);
    const cell = pixelToHex(point.x, point.y);
    hoverCell = isValidHex(cell, config.radius) ? cell : null;
    const terrainNames = { plain: '平地', water: '水域', blocker: '阻挡', '地图外': '地图外' };
    const terrain = hoverCell ? terrainAt(hoverCell) : null;
    els.cellReadout.textContent = hoverCell
      ? `坐标 ${hoverCell.q}, ${hoverCell.r} · ${terrainNames[terrain] || terrain}`
      : '坐标 -';
  }

  function pointerCell(e) {
    const point = eventPoint(e);
    const cell = pixelToHex(point.x, point.y);
    return isValidHex(cell, config.radius) ? cell : null;
  }

  // 拖拽起点：select 工具下有对象就拖对象，否则拖该格地形（平地没有可拖的内容，按普通点击处理）。
  function beginDrag(cell) {
    const hit = objectAt(cell);
    if (hit) {
      drag = { kind: 'object', ref: { ...hit, object: undefined }, from: { q: hit.object.q, r: hit.object.r } };
      dragOriginCell = cell;
      return;
    }
    if (terrainAt(cell) !== 'plain') {
      drag = { kind: 'terrain', from: { q: cell.q, r: cell.r } };
      dragOriginCell = cell;
    }
  }

  function dragTargetCell(cell) {
    return drag && cell && cell.q === drag.from.q && cell.r === drag.from.r ? null : cell;
  }

  function dragError(cell) {
    if (!drag || !cell) return null;
    return drag.kind === 'object'
      ? objectMoveError(config, drag.ref, cell)
      : terrainMoveError(config, drag.from, cell);
  }

  function finishDrag(cell) {
    const current = drag;
    drag = null;
    const origin = dragOriginCell;
    // dragOriginCell 不在这里清：随后的 click 靠它识别「这次按下已被指针流程接管」并由 click 处理器消费；
    // 若 click 没来（触摸拖动等），下一次 pointerdown 会兜底清空。
    if (!current || !cell || (cell.q === current.from.q && cell.r === current.from.r)) {
      // 原地按下再松手不算拖拽：按普通点击处理（选中对象 / 打开地形面板）。
      if (current && origin && cell && cell.q === origin.q && cell.r === origin.r) {
        selectObject(current.kind === 'object' ? objectAt(cell) : null, cell);
        syncAll();
        return;
      }
      drawBoard();
      return;
    }
    const result = current.kind === 'object'
      ? moveMapObject(config, current.ref, cell)
      : moveMapTerrain(config, current.from, cell);
    if (!result.ok) {
      setStatus(result.error, 'err');
      drawBoard();
      return;
    }
    selected = current.kind === 'object'
      ? { type: current.ref.type, player: current.ref.player, slotIndex: current.ref.slotIndex, unitIndex: current.ref.unitIndex, index: current.ref.index }
      : { type: 'cell', object: { q: cell.q, r: cell.r } };
    activateInspectorTab('selection');
    syncAll();
  }

  function cancelDrag() {
    if (!drag) return;
    drag = null;
    dragOriginCell = null;
    drawBoard();
  }

  els.canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    // 上一次按下若没等到 click（如触摸拖动），在这里兜底清掉，避免吞掉后续的一次普通点击。
    dragOriginCell = null;
    const cell = pointerCell(e);
    if (!cell || tool !== 'select') return;
    const hit = objectAt(cell);
    const hasTerrain = terrainAt(cell) !== 'plain';
    if (!hit && !hasTerrain) return;
    beginDrag(cell);
    els.canvas.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  els.canvas.addEventListener('pointermove', e => {
    updateHoverCell(e);
    const cell = pointerCell(e);
    if (drag) {
      drag.target = dragTargetCell(cell);
      els.canvas.style.cursor = drag.target && !dragError(drag.target) ? 'grabbing' : 'not-allowed';
    } else {
      els.canvas.classList.toggle('drag-hover', tool === 'select' && !!cell && (!!objectAt(cell) || terrainAt(cell) !== 'plain'));
    }
    drawBoard();
  });
  els.canvas.addEventListener('pointerup', e => {
    if (!drag) return;
    e.preventDefault();
    els.canvas.style.cursor = '';
    finishDrag(pointerCell(e));
  });
  els.canvas.addEventListener('pointercancel', () => {
    els.canvas.style.cursor = '';
    cancelDrag();
  });
  // 拖出画布再松手：pointer capture 让 pointerup 仍派发到画布；离开窗口时取消，避免悬着高亮。
  els.canvas.addEventListener('pointerleave', () => {
    if (!drag) {
      hoverCell = null;
      els.canvas.classList.remove('drag-hover');
      els.cellReadout.textContent = '坐标 -';
      drawBoard();
    }
  });
  els.canvas.addEventListener('click', e => {
    const point = eventPoint(e);
    const cell = pixelToHex(point.x, point.y);
    // 从对象 / 地形起手的按下由 pointer 流程（选中或拖拽落子）接管，不再走 placeAt。
    if (dragOriginCell) {
      dragOriginCell = null;
      return;
    }
    placeAt(cell);
  });

  syncAll();
})(typeof globalThis !== 'undefined' ? globalThis : window);
