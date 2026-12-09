// 迷雾+同时（fog 预设）共享纯函数：模式判定、观者投影归一化、残影与盲射推导。
// 服务端是视野/残影的唯一权威：本模块只消费 fog.visibleCells / fog.lastSeen，
// 绝不在客户端重算视野范围，也不自行保留或过期残影。
(() => {
  const UNIT_TYPES = ['scout', 'ranger', 'infantry', 'support', 'heavy'];
  // 与服务端 FOG_VISION_DEFAULTS 同口径；地图配置缺省兵种时由服务端落默认值。
  const DEFAULT_VISION = { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 };
  const VISION_MAX = 8;
  // 座位 id 与 src/types.ts PLAYER_IDS 同一白名单：观战视野 / 事件里的 owner 键只认这 8 个，其余一律丢弃，
  // 不得成为座位（它们最终会进 class="..." 与按钮标记，白名单是 XSS 的第一道门）。
  const PLAYER_IDS = ['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f', 'player_g', 'player_h'];
  const CELL_KEY_RE = /^-?\d+,-?\d+$/;

  function isPlayerId(value) { return typeof value === 'string' && PLAYER_IDS.includes(value); }

  function isFogMode(mode) { return mode === 'fog'; }
  function isSimultaneousMode(mode) { return mode === 'simultaneous' || mode === 'royale' || mode === 'fog'; }
  // 迷雾不含炮火缩圈：歼灭轴必须保持 annihilation | royale。
  function isAnnihilationMode(mode) { return mode === 'annihilation' || mode === 'royale'; }

  function cellKey(q, r) { return `${q},${r}`; }

  function normalizeVision(vision) {
    const result = { ...DEFAULT_VISION };
    if (!vision || typeof vision !== 'object') return result;
    for (const type of UNIT_TYPES) {
      const value = Number(vision[type]);
      if (Number.isInteger(value) && value >= 0 && value <= VISION_MAX) result[type] = value;
    }
    return result;
  }

  function normalizeFogConfig(fog) {
    const source = fog && typeof fog === 'object' ? fog : {};
    const round = Number(source.revealFromRound);
    return {
      vision: normalizeVision(source.vision),
      revealFromRound: Number.isInteger(round) && round >= 1 ? round : null,
    };
  }

  // 观者投影归一化：null 表示这局没有迷雾（或投影不可用）。
  // visibleSet 只作查询加速，内容完全来自服务端 visibleCells。
  function normalizeProjection(fog) {
    if (!fog || fog.enabled !== true) return null;
    const visibleCells = Array.isArray(fog.visibleCells)
      ? fog.visibleCells.filter(key => typeof key === 'string')
      : [];
    const lastSeen = Array.isArray(fog.lastSeen)
      ? fog.lastSeen.filter(item => item && typeof item === 'object' && item.unitId)
      : [];
    return {
      enabled: true,
      revealed: fog.revealed === true,
      visibleCells,
      visibleSet: new Set(visibleCells),
      lastSeen,
    };
  }

  // 没有投影（非迷雾）或已揭雾时，棋盘全部可见。
  function isCellVisible(projection, q, r) {
    if (!projection) return true;
    if (projection.revealed) return true;
    return projection.visibleSet.has(cellKey(q, r));
  }

  function cellHidden(projection, q, r) {
    return !isCellVisible(projection, q, r);
  }

  // 残影列表：服务端已做 seenRound 过期裁剪，前端不再自行保留/过期；
  // 只排除当前已能看见的存活单位（棋盘上画的是实体，避免重复）。
  function ghostsFor(projection, units) {
    if (!projection || projection.revealed) return [];
    const visibleIds = new Set();
    if (units) {
      const list = units instanceof Map ? [...units.values()] : Array.from(units);
      for (const unit of list) if (unit && unit.alive !== false) visibleIds.add(unit.id);
    }
    return projection.lastSeen.filter(ghost => ghost && ghost.unitId && !visibleIds.has(ghost.unitId));
  }

  function ghostAt(projection, units, q, r) {
    return ghostsFor(projection, units).find(ghost => ghost.q === q && ghost.r === r) || null;
  }

  // 盲射：迷雾下目标格没有可见单位时，攻击仍是合法的预测性射击。
  // hasVisibleUnit 由调用方按 state.units 判断；已揭雾或非迷雾不提示。
  function blindFireHint(projection, hasVisibleUnit) {
    if (!projection || projection.revealed) return null;
    if (hasVisibleUnit) return null;
    return '盲射';
  }

  // ---- 观战页多玩家视野（消费服务端给定的格列表，同样不在客户端重算视野） ----
  // 数据来源：GET /api/games/:id 的 fog.viewerVision（观战者 / 终局 public），
  // 以及观战者事件流 / SSE 每个事件可选附带的 ev.vision（仅在相对上一条有变化时出现）。
  // 归一化为 Map<playerId, Set<"q,r">>；任何玩家条目缺失或 malformed 时按「无视野数据」处理。
  function normalizeVisionMap(vision) {
    if (!vision || typeof vision !== 'object' || Array.isArray(vision)) return null;
    const map = new Map();
    for (const [owner, cells] of Object.entries(vision)) {
      if (!isPlayerId(owner) || !Array.isArray(cells)) continue;
      const keys = new Set();
      for (const key of cells) if (typeof key === 'string' && CELL_KEY_RE.test(key)) keys.add(key);
      // 空数组 = 该座位此刻没有任何可见格（已出局 / 无视野源），仍保留为可代入的视角：棋盘全暗。
      map.set(owner, keys);
    }
    return map.size ? map : null;
  }

  function playerIds() { return [...PLAYER_IDS]; }

  function visionPlayers(map) {
    return map ? [...map.keys()] : [];
  }

  function visionCovers(map, owner, q, r) {
    const set = map?.get(owner);
    return Boolean(set && set.has(cellKey(q, r)));
  }

  // 单玩家代入视角：视野外变暗；与玩家页 cellHidden 同口径，但集合来自该玩家而非本人。
  function visionHidden(map, owner, q, r) {
    return !visionCovers(map, owner, q, r);
  }

  // 全图叠加：每个格子被哪些玩家看见（保持玩家顺序，便于叠色稳定）。
  function visionOwnersAt(map, q, r) {
    const key = cellKey(q, r);
    const owners = [];
    for (const [owner, set] of map || []) if (set.has(key)) owners.push(owner);
    return owners;
  }

  // 某玩家视野已覆盖整张地图（揭雾 / 终局）：无需再画边界与遮罩。
  function visionCoversAll(map, owner, cells) {
    const set = map?.get(owner);
    if (!set || !Array.isArray(cells) || !cells.length) return false;
    return cells.every(cell => set.has(cellKey(cell.q, cell.r)));
  }

  // 视野边界：可见且至少一个六邻格不在视野内（含地图外）的格子，用来描淡色轮廓。
  // 只查邻接关系，不涉及视野半径或距离计算。
  const HEX_NEIGHBOR_DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  function visionBoundary(map, owner) {
    const set = map?.get(owner);
    if (!set) return [];
    const boundary = [];
    for (const key of set) {
      const [q, r] = key.split(',').map(Number);
      const edge = HEX_NEIGHBOR_DIRS.some(([dq, dr]) => !set.has(cellKey(q + dq, r + dr)));
      if (edge) boundary.push({ q, r });
    }
    return boundary;
  }

  // 把一条增量 vision 叠加到之前的完整视野上。服务端契约（docs/API.md「各玩家视野叠加」）：
  // 键缺省 = 相对上一条带 vision 的事件无变化（调用方沿用 previous，不进这里）；
  // 对象 = 只列出视野有变化的座位，值是该座位此刻的完整可见格（直接覆盖该键，不是差集）；
  // null = 从这一步起全体全可见（揭雾 / 终局），清空叠加。
  // 座位给出空数组 = 该座位此刻没有任何可见格（出局等）：保留为空 Set（仍可代入，棋盘全暗），
  // 不能删除——删掉会让「代入该座位」回落成全图，反而看到更多。
  function mergeVision(previous, vision) {
    if (vision === null) return null;
    if (!vision || typeof vision !== 'object' || Array.isArray(vision)) return previous ?? null;
    const merged = new Map(previous || []);
    for (const [owner, cells] of Object.entries(vision)) {
      if (!isPlayerId(owner) || !Array.isArray(cells)) continue;
      const keys = new Set();
      for (const key of cells) if (typeof key === 'string' && CELL_KEY_RE.test(key)) keys.add(key);
      merged.set(owner, keys);
    }
    return merged.size ? merged : null;
  }

  // 回放步 → 该时刻的视野：事件只在变化时带 vision（增量），按事件顺序累加：
  // 对象逐键覆盖、null 清空、键缺省沿用。因此任意步都取「≤ step 的累加结果」，
  // 而不是简单取最近一条 vision（那只还原了变化的座位，会丢掉未变的座位）。
  // 状态响应的 fog.viewerVision（fallback）只在两处兜底：开始前（step < 0，棋盘还没重放）与
  // 实时局最新一步（事件流从未带 vision，例如旧存档 / 旧版服务端）；中间步骤绝不拿当前视野去冒充历史。
  // 扫描结果按事件数组缓存（增量），rebuildToStep / stepForward 都走这里。
  // 缓存值：Map | null（已明确全图可见）| undefined（该步之前还没有任何 vision 数据）。
  // `at()` 的 null 因此有两种含义（揭雾 vs 缺数据）；调用方要区分时用 `revealedAt()`：
  // 只有事件显式带 `vision: null` 才把该步之后视为「全体全可见」，缺数据不算。
  function createVisionResolver() {
    let source = null;
    let prefix = [];
    let revealed = [];
    const fallbackMap = fallback => (fallback ? normalizeVisionMap(fallback) : null);
    function ensure(events) {
      if (source !== events) {
        source = events;
        prefix = [];
        revealed = [];
      }
      for (let i = prefix.length; i < events.length; i++) {
        const event = events[i] || {};
        const previous = i ? prefix[i - 1] : undefined;
        const hasVision = Object.prototype.hasOwnProperty.call(event, 'vision');
        prefix.push(hasVision ? mergeVision(previous, event.vision) : previous);
        const priorRevealed = i ? revealed[i - 1] : undefined;
        revealed.push(hasVision ? event.vision === null : priorRevealed);
      }
    }
    function revealedAtStep(step) {
      if (!revealed.length || step < 0) return false;
      return (step >= revealed.length ? revealed.at(-1) : revealed[step]) === true;
    }
    return {
      reset() { source = null; prefix = []; revealed = []; },
      at(events, step, fallback = null) {
        ensure(events);
        if (step < 0) return fallbackMap(fallback);
        const settled = step >= events.length ? prefix.at(-1) : prefix[step];
        // null 是「已揭雾 / 终局，全体全可见」的确定结果，不能被状态兜底覆盖。
        if (settled !== undefined) return settled;
        return step >= events.length - 1 ? fallbackMap(fallback) : null;
      },
      revealedAt(events, step) {
        ensure(events);
        return revealedAtStep(step);
      },
    };
  }

  // 玩家代入视角下要隐藏的敌方单位：与玩家页投影一致（本人全部单位 + 视野内敌军），总部位置本身公开。
  function unitHiddenFor(map, viewer, unit) {
    if (!map || !viewer || !unit) return false;
    if (unit.owner === viewer) return false;
    return visionHidden(map, viewer, unit.q, unit.r);
  }

  // ---- 代入视角下的事件日志过滤（镜像服务端对「该玩家自己」的事件披露口径，见 engine/fog.ts projectEventFromState）
  // 只读事件 payload 与服务端给定的视野 Map，不算视野：
  // - 公开事件一律显示：回合/轮次边界、收入、炮火、计划提交、待命、据点易手/维修、总部被毁、淘汰、改名、加入/离开、对局结束。
  // - 本人（payload.owner / playerId）的事件一律显示：自己的动作自己知道。
  // - 敌军事件按「事件涉及格」在该时刻视野内才显示：move 看目标格 toQ,toR；deploy / demolish / attack 看 q,r；
  //   heal 看治疗目标格 q,r（缺坐标则反查 targetId）；control_point_repair 反查 unitId 所在格（事件不带坐标）。
  // - 事件带坐标时以坐标为准；只有不带坐标的（旧事件 / unit_death 旧格式）才用 positionOf 反查最后已知格。
  // - 开火落空（hit === false）按规范只给开火者，第三方即使看得见那格也收不到 → 代入视角同样不显示。
  // - 命中总部的攻击是公开结果（与 headquarters_destroyed 同口径）：HQ 位置公开，不按格可见性隐藏。
  // - action_failed 的失败原因可能泄露隐藏单位 → 只给行动者本人。
  // - unit_death：本人单位、或自己是凶手、或该单位当时所在格可见（payload 自带 q,r；旧事件缺坐标时用 positionOf 反查最后已知格）。
  // - 事件只带 unitId 不带坐标且反查不到时（残缺/旧事件）回落为可见，避免把公开信息误藏；口径在测试里固定。
  const PUBLIC_EVENT_TYPES = new Set([
    'player_joined', 'player_left', 'name_rename', 'game_start', 'game_over',
    'round_start', 'round_end', 'round_resolved', 'turn_end', 'turn_skipped', 'reset_actions',
    'plan_committed', 'wait', 'income', 'comeback_supply',
    'artillery_warning', 'artillery_shrunk', 'artillery_damage',
    'control_point_captured', 'control_point_neutralized', 'headquarters_destroyed', 'player_eliminated',
    'bot_failed',
  ]);
  function payloadNumber(payload, key) {
    const value = payload?.[key];
    return Number.isFinite(value) ? value : null;
  }
  function payloadOwner(payload) {
    return typeof payload?.owner === 'string' ? payload.owner : null;
  }
  function eventVisibleToViewer(map, viewer, ev, positionOf = null) {
    if (!map || !viewer || !ev) return true;
    const type = ev.type;
    if (PUBLIC_EVENT_TYPES.has(type)) return true;
    const payload = ev.payload || {};
    if (payloadOwner(payload) === viewer || payload.playerId === viewer) return true;
    const q = payloadNumber(payload, 'q');
    const r = payloadNumber(payload, 'r');
    const hasCell = q !== null && r !== null;
    const cellVisible = (cq, cr) => Number.isFinite(cq) && Number.isFinite(cr) && visionCovers(map, viewer, cq, cr);
    // 反查：未知（没有 positionOf / 查不到）返回 null，调用方据此决定是否回落为可见。
    const unitVisible = unitId => {
      const at = typeof positionOf === 'function' && typeof unitId === 'string' ? positionOf(unitId) : null;
      if (!at) return null;
      return at.owner === viewer || cellVisible(at.q, at.r);
    };
    switch (type) {
      case 'move':
        return cellVisible(payloadNumber(payload, 'toQ'), payloadNumber(payload, 'toR'));
      case 'deploy':
      case 'demolish':
      case 'attack':
        if (type === 'attack') {
          if (payload.hit === false) return false;
          // 总部命中是公开结果（与 headquarters_destroyed 同口径，见 engine/fog.ts）：
          // 总部位置 / HP 公开，第三方与匿名即使视野未覆盖也应收到，不按格可见性隐藏。
          if (payload.targetKind === 'headquarters') return true;
        }
        return hasCell ? cellVisible(q, r) : true;
      case 'heal':
        if (hasCell) return cellVisible(q, r);
        return unitVisible(payload.targetId) ?? true;
      case 'control_point_repair':
        return unitVisible(payload.unitId) ?? true;
      case 'action_failed':
        return false;
      case 'unit_death': {
        if (payload.killer === viewer) return true;
        if (hasCell) return cellVisible(q, r);
        return unitVisible(payload.unitId) ?? true;
      }
      default:
        // 未知事件类型：没有可靠判据就不藏（宁可多显示一条公开信息，也不误删）。
        return true;
    }
  }

  // 事件前缀里的单位最后已知格（game_start / deploy / move / unit_death 带坐标；淘汰时移除），
  // 按事件数组缓存，供只带 unitId 的事件反查；不算视野，只是读事件流。
  // 只有真有变动的事件才复制一份位置表，其余步与上一步共享同一个 Map 引用。
  function createUnitPositionTracker() {
    let source = null;
    const positions = [];
    function index(events, i) {
      const ev = events[i] || {};
      const payload = ev.payload || {};
      const previous = i ? positions[i - 1] : null;
      const writes = [];
      const removes = [];
      const put = (id, q, r, owner) => {
        if (typeof id === 'string' && Number.isFinite(q) && Number.isFinite(r)) writes.push([id, q, r, typeof owner === 'string' ? owner : null]);
      };
      switch (ev.type) {
        case 'game_start':
          for (const u of payload.units || []) put(u.id, u.q, u.r, u.owner);
          break;
        case 'deploy':
          put(payload.unitId, payloadNumber(payload, 'q'), payloadNumber(payload, 'r'), payload.owner);
          break;
        case 'move':
          put(payload.unitId, payloadNumber(payload, 'toQ'), payloadNumber(payload, 'toR'), payload.owner);
          break;
        case 'unit_death':
          if (payloadNumber(payload, 'q') !== null) put(payload.unitId, payloadNumber(payload, 'q'), payloadNumber(payload, 'r'), payload.owner);
          break;
        case 'player_eliminated':
          for (const id of payload.removedUnitIds || []) if (typeof id === 'string') removes.push(id);
          break;
        default:
          break;
      }
      if (!writes.length && !removes.length) {
        positions[i] = previous;
        return;
      }
      const table = new Map(previous || []);
      for (const id of removes) table.delete(id);
      for (const [id, q, r, owner] of writes) {
        table.set(id, { q, r, owner: owner || table.get(id)?.owner || null });
      }
      positions[i] = table;
    }
    return {
      reset() { source = null; positions.length = 0; },
      positionAt(events, i, unitId) {
        if (!events || !events.length || typeof unitId !== 'string') return null;
        if (source !== events) {
          source = events;
          positions.length = 0;
        }
        for (let k = positions.length; k < events.length; k++) index(events, k);
        return positions[Math.max(0, Math.min(i, events.length - 1))].get(unitId) || null;
      },
    };
  }

  // 玩家色 → 叠加层用的 rgba（轮廓 / 填充）。
  function visionRgba(hex, alpha) {
    const value = String(hex || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(value)) return `rgba(154,167,179,${alpha})`;
    const [r, g, b] = [0, 2, 4].map(i => parseInt(value.slice(i, i + 2), 16));
    return `rgba(${r},${g},${b},${alpha})`;
  }

  window.FogView = {
    UNIT_TYPES,
    DEFAULT_VISION,
    VISION_MAX,
    isFogMode,
    isSimultaneousMode,
    isAnnihilationMode,
    cellKey,
    isPlayerId,
    playerIds,
    normalizeVision,
    normalizeFogConfig,
    normalizeProjection,
    isCellVisible,
    cellHidden,
    ghostsFor,
    ghostAt,
    blindFireHint,
    normalizeVisionMap,
    visionPlayers,
    visionCovers,
    visionHidden,
    visionOwnersAt,
    visionCoversAll,
    visionBoundary,
    createVisionResolver,
    unitHiddenFor,
    visionRgba,
    eventVisibleToViewer,
    createUnitPositionTracker,
  };
})();
