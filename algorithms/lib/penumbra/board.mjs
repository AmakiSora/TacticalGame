// algorithms/lib/penumbra/board.mjs
//
// penumbra（半影算法）棋盘几何、形状覆盖与计划期合法性工具。
// 规则口径严格对齐 src/engine/planning.ts / validation.ts / gameIndex.ts / fog.ts：
// - isInBounds = game.cells 集合（keyToIdx >= 0）；getTerrain = cells.terrain 后由 map.terrainCells 覆盖，缺省 blocker。
// - coveredCellsFor 不过滤覆盖格的 isInBounds（引擎也不过滤：line/arc 的远端覆盖格可在图外，
//   只要求点击目标格 (q,r) isInBounds 且形状/射程合法）。
// - 可达寻路只按 plain 地形（含己方队列 demolish 投影），忽略单位与总部。
// - 座位局部坐标系全部使用精确整数内积 I / 范数 N / 外积 W：
//   对六角格点所有旋转严格等变；内积与范数对镜像亦不变（|W| 不变）。

export const DIRS = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
  { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
];

export const TERRAIN_CODE = { plain: 0, water: 1, blocker: 2 };
export const VISION_FALLBACK = { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 };

export function hexDist(a, b) {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

export function hexKey(q, r) {
  return q + ',' + r;
}

function floorDivRem(n, d) {
  const rem = ((n % d) + d) % d;
  return [(n - rem) / d, rem];
}

/** 与 src/engine/fog.ts 的 hexLineBetween 逐行同口径（整数精确、旋转/镜像等变、方向对称）。 */
export function hexLineCells(fromQ, fromR, toQ, toR) {
  const dq = fromQ - toQ;
  const dr = fromR - toR;
  const distance = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  if (distance <= 1) return [];
  const cells = [];
  const seen = new Set();
  const push = (q, r) => {
    if ((q === fromQ && r === fromR) || (q === toQ && r === toR)) return;
    const key = q + ',' + r;
    if (seen.has(key)) return;
    seen.add(key);
    cells.push({ q, r });
  };
  for (let i = 1; i < distance; i++) {
    const x = fromQ * (distance - i) + toQ * i;
    const z = fromR * (distance - i) + toR * i;
    const y = -x - z;
    const [qx, rx] = floorDivRem(x, distance);
    const [qz, rz] = floorDivRem(z, distance);
    const [, ry] = floorDivRem(y, distance);
    const remSum = rx + rz + ry;
    if (remSum === 0) {
      push(qx, qz);
    } else if (remSum === distance) {
      const max = Math.max(rx, rz, ry);
      if (rx === max) push(qx + 1, qz);
      if (rz === max) push(qx, qz + 1);
      if (ry === max) push(qx, qz);
    } else {
      const min = Math.min(rx, rz, ry);
      if (rx === min) push(qx, qz + 1);
      if (rz === min) push(qx + 1, qz);
      if (ry === min) push(qx + 1, qz + 1);
    }
  }
  return cells;
}

const boardCache = new Map();
const BOARD_CACHE_LIMIT = 48;

function geometryHashOf(game) {
  // 仅按格子坐标与 cells 顺序散列（不含地形）：爆破改地形不改变棋盘对象身份与瞄准表缓存
  let h = 2166136261 >>> 0;
  for (const c of game.cells ?? []) {
    h ^= (c.q * 73856093) ^ (c.r * 19349663);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function computeTerrainArr(game, keyToIdx, n, outArr) {
  const t = outArr ?? new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const c = game.cells[i];
    t[i] = TERRAIN_CODE[c.terrain] ?? 0;
  }
  // map.terrainCells 覆盖层优先（与 gameIndex.buildIndex 同序）
  for (const c of game.map?.terrainCells ?? []) {
    const idx = keyToIdx.get(c.q + ',' + c.r);
    if (idx !== undefined) t[idx] = TERRAIN_CODE[c.terrain] ?? 2;
  }
  return t;
}

/**
 * 获取（或缓存）棋盘几何对象：同一 mapId 同一组 cells 跨爆破返回同一 board 实例，
 * baseTerrain 原地更新为当前地形，staticTerrain 保留初始地形供威胁表长期缓存。
 */
export function getBoard(game) {
  const cells = game.cells ?? [];
  const cacheKey = `${game.mapId ?? game.config?.name ?? '?'}:${cells.length}:${geometryHashOf(game)}`;
  let board = boardCache.get(cacheKey);
  if (!board) {
    const n = cells.length;
    const keyToIdx = new Map();
    const qArr = new Int16Array(n);
    const rArr = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      keyToIdx.set(cells[i].q + ',' + cells[i].r, i);
      qArr[i] = cells[i].q; rArr[i] = cells[i].r;
    }
    const terrain = computeTerrainArr(game, keyToIdx, n, new Uint8Array(n));
    const neighborsIdx = new Int16Array(n * 6).fill(-1);
    for (let i = 0; i < n; i++) {
      for (let d = 0; d < 6; d++) {
        const j = keyToIdx.get((qArr[i] + DIRS[d].q) + ',' + (rArr[i] + DIRS[d].r));
        neighborsIdx[i * 6 + d] = j === undefined ? -1 : j;
      }
    }
    const distMatrix = new Uint8Array(n * n);
    for (let i = 0; i < n; i++) {
      const qi = qArr[i], ri = rArr[i];
      for (let j = 0; j < n; j++) {
        const dq = qi - qArr[j], dr = ri - rArr[j];
        distMatrix[i * n + j] = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
      }
    }
    let sumQ = 0, sumR = 0;
    for (let i = 0; i < n; i++) { sumQ += qArr[i]; sumR += rArr[i]; }
    board = {
      n, keyToIdx, qArr, rArr, baseTerrain: terrain, staticTerrain: new Uint8Array(terrain),
      neighborsIdx, distMatrix, terrainVersion: 0, sumQ, sumR,
      inBoundsIdx: idx => idx >= 0 && idx < n,
      idxAt(q, r) { const v = keyToIdx.get(q + ',' + r); return v === undefined ? -1 : v; },
      posOf(idx) { return { q: qArr[idx], r: rArr[idx] }; },
      distIdx(a, b) { return a >= 0 && b >= 0 ? distMatrix[a * n + b] : 999; },
    };
    if (boardCache.size >= BOARD_CACHE_LIMIT) boardCache.delete(boardCache.keys().next().value);
    boardCache.set(cacheKey, board);
    return board;
  }
  // 更新实时 baseTerrain（原地写入，WeakMap 缓存不失效；地形真变化时递增 terrainVersion）
  const nextT = computeTerrainArr(game, board.keyToIdx, board.n);
  let changed = false;
  for (let i = 0; i < board.n; i++) if (nextT[i] !== board.baseTerrain[i]) { changed = true; break; }
  if (changed) {
    board.baseTerrain.set(nextT);
    board.terrainVersion = (board.terrainVersion ?? 0) + 1;
  }
  return board;
}

const rangeCellsCache = new WeakMap();

/** 与 fromIdx 距离 <= radius 的图内格下标（Int16Array，按 cell index 升序或偏移序缓存，零重复分配）。 */
export function getRangeCellIndices(board, fromIdx, radius) {
  let m = rangeCellsCache.get(board);
  if (!m) { m = new Map(); rangeCellsCache.set(board, m); }
  const key = fromIdx * 16 + radius;
  const hit = m.get(key);
  if (hit) return hit;
  const out = [];
  const r = Math.max(0, Math.min(10, radius | 0));
  const fq = board.qArr[fromIdx], fr = board.rArr[fromIdx];
  for (let dq = -r; dq <= r; dq++) {
    const minDr = Math.max(-r, -dq - r), maxDr = Math.min(r, -dq + r);
    for (let dr = minDr; dr <= maxDr; dr++) {
      const ci = board.idxAt(fq + dq, fr + dr);
      if (ci >= 0) out.push(ci);
    }
  }
  const arr = new Int16Array(out);
  m.set(key, arr);
  return arr;
}

export function isPlainCell(board, terrainArr, idx) {
  return idx >= 0 && terrainArr[idx] === 0;
}

/** 与 planning.ts 的 shapeSpecFor 同口径。 */
export function shapeSpecFor(spec, kind) {
  const shape = spec?.[kind];
  if (!shape) return { type: 'single', length: 1 };
  if (shape.type === 'line') return { type: 'line', length: shape.length ?? 2 };
  if (shape.type === 'arc') return { type: 'arc', length: 3 };
  return { type: 'single', length: 1 };
}

/**
 * 与 planning.ts 的 computeCoveredCells / coveredCellsFor 同口径。
 * 返回 { type, direction, cells: 相对世界坐标数组, cellIdx: 图内格子下标（图外为 -1） } 或 null。
 */
export function coveredCells(board, fromQ, fromR, spec, kind, targetQ, targetR, range) {
  if (!Number.isFinite(targetQ) || !Number.isFinite(targetR)) return null;
  const dq = targetQ - fromQ;
  const dr = targetR - fromR;
  const distance = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  if (distance > range) return null;
  const shape = shapeSpecFor(spec, kind);

  if (shape.type === 'single') {
    if (kind === 'attackShape' && distance === 0) return null;
    return {
      type: 'single', direction: 0,
      cells: [{ q: targetQ, r: targetR }],
      cellIdx: [board.idxAt(targetQ, targetR)],
    };
  }
  if (shape.type === 'arc') {
    if (distance !== 1) return null;
    const direction = DIRS.findIndex(d => d.q === dq && d.r === dr);
    if (direction < 0) return null;
    const cells = [(direction + 5) % 6, direction, (direction + 1) % 6].map(i => ({
      q: fromQ + DIRS[i].q, r: fromR + DIRS[i].r,
    }));
    return {
      type: 'arc', direction, cells,
      cellIdx: cells.map(c => board.idxAt(c.q, c.r)),
    };
  }
  const length = Math.min(shape.length, range);
  for (let direction = 0; direction < 6; direction++) {
    const d = DIRS[direction];
    const k = d.q !== 0 ? dq / d.q : dr / d.r;
    if (!Number.isInteger(k) || k < 1 || k > length) continue;
    if (d.q * k !== dq || d.r * k !== dr) continue;
    const cells = [];
    for (let step = 1; step <= length; step++) {
      cells.push({ q: fromQ + d.q * step, r: fromR + d.r * step });
    }
    return {
      type: 'line', direction, cells,
      cellIdx: cells.map(c => board.idxAt(c.q, c.r)),
    };
  }
  return null;
}

/** 计划期攻击瞄准合法性（镜像 planning.ts checkAttack 的几何部分；调用方另查攻击次数/归属/预算）。 */
export function legalAttackAim(board, fromQ, fromR, spec, attackRange, q, r) {
  if (board.idxAt(q, r) < 0) return null;
  return coveredCells(board, fromQ, fromR, spec, 'attackShape', q, r, attackRange);
}

export function legalHealAim(board, fromQ, fromR, spec, healRange, q, r) {
  if (board.idxAt(q, r) < 0) return null;
  return coveredCells(board, fromQ, fromR, spec, 'healShape', q, r, healRange);
}

/**
 * 计划期 BFS 可达格（镜像 planning.ts planningReachableCells）：
 * 只看 plain 地形（含 projTerrain 覆盖）与 isInBounds，忽略单位与总部。
 * 返回 cell index 数组（不含起点自身；起点始终 plain）。
 */
const bfsScratch = {
  stamps: null,
  stampGen: 0,
  queue: null,
  dist: null,
  n: 0,
};

export function reachableCellIndices(board, terrainArr, fromIdx, moveRange) {
  if (fromIdx < 0 || moveRange <= 0) return [];
  if (bfsScratch.n !== board.n) {
    bfsScratch.stamps = new Int32Array(board.n);
    bfsScratch.queue = new Int32Array(board.n * 8 + 64);
    bfsScratch.dist = new Int16Array(board.n * 8 + 64);
    bfsScratch.n = board.n;
  }
  const gen = ++bfsScratch.stampGen;
  const { stamps, queue, dist, } = bfsScratch;
  const nb = board.neighborsIdx;
  let head = 0, tail = 0;
  queue[tail] = fromIdx;
  dist[tail++] = 0;
  stamps[fromIdx] = gen;
  const out = [];
  while (head < tail) {
    const cur = queue[head];
    const d = dist[head];
    head++;
    if (d >= moveRange) continue;
    const base = cur * 6;
    for (let k = 0; k < 6; k++) {
      const next = nb[base + k];
      if (next < 0 || stamps[next] === gen) continue;
      if (terrainArr[next] !== 0) continue;
      stamps[next] = gen;
      queue[tail] = next;
      dist[tail++] = d + 1;
      out.push(next);
    }
  }
  return out;
}

/** 提前退出 BFS：判断 destIdx 是否可通过 plain 地形在 moveRange 内从 fromIdx 到达（不含起点原地）。 */
export function isTerrainReachable(board, terrainArr, fromIdx, destIdx, moveRange) {
  if (fromIdx < 0 || destIdx < 0 || fromIdx === destIdx || moveRange <= 0) return false;
  if (terrainArr[destIdx] !== 0 || terrainArr[fromIdx] !== 0) return false;
  if (board.distIdx(fromIdx, destIdx) > moveRange) return false;
  if (bfsScratch.n !== board.n) {
    bfsScratch.stamps = new Int32Array(board.n);
    bfsScratch.queue = new Int32Array(board.n * 8 + 64);
    bfsScratch.dist = new Int16Array(board.n * 8 + 64);
    bfsScratch.n = board.n;
  }
  const gen = ++bfsScratch.stampGen;
  const { stamps, queue, dist } = bfsScratch;
  const nb = board.neighborsIdx;
  let head = 0, tail = 0;
  queue[tail] = fromIdx; dist[tail++] = 0; stamps[fromIdx] = gen;
  while (head < tail) {
    const cur = queue[head];
    const d = dist[head];
    head++;
    if (d >= moveRange) continue;
    const base = cur * 6;
    for (let k = 0; k < 6; k++) {
      const next = nb[base + k];
      if (next < 0 || stamps[next] === gen || terrainArr[next] !== 0) continue;
      if (next === destIdx) return true;
      stamps[next] = gen;
      queue[tail] = next; dist[tail++] = d + 1;
    }
  }
  return false;
}

/**
 * 全图 BFS 距离场（忽略单位，按 plain 地形；用于战略寻路距离而非直线距离）。
 * 返回 Int16Array(board.n)，不可达为 30000。
 */
export function bfsDistanceField(board, terrainArr, sourceIndices, maxRange = 200) {
  const n = board.n;
  const dist = new Int16Array(n).fill(30000);
  const queue = new Int32Array(n + 16);
  let head = 0, tail = 0;
  for (const s of sourceIndices) {
    if (s >= 0 && s < n && terrainArr[s] === 0 && dist[s] === 30000) {
      dist[s] = 0;
      queue[tail++] = s;
    }
  }
  const nb = board.neighborsIdx;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    if (d >= maxRange) continue;
    for (let k = 0; k < 6; k++) {
      const next = nb[cur * 6 + k];
      if (next < 0 || terrainArr[next] !== 0 || dist[next] !== 30000) continue;
      dist[next] = d + 1;
      queue[tail++] = next;
    }
  }
  return dist;
}

/**
 * 视线是否通畅（与服务端 fog.ts 同口径，使用 board 当前地形；只查中间格）：
 * 中间格必须在图内（idx >= 0）且非 blocker。water 不挡视线。
 */
const lineIdxCaches = new WeakMap();

/** 整数下标形式的中间格列表（与 fog.ts hexLineBetween 逐格一致，缓存零分配）。 */
export function lineIndicesBetween(board, fromIdx, toIdx) {
  let cache = lineIdxCaches.get(board);
  if (!cache) { cache = new Map(); lineIdxCaches.set(board, cache); }
  const key = fromIdx * board.n + toIdx;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const raw = hexLineCells(board.qArr[fromIdx], board.rArr[fromIdx], board.qArr[toIdx], board.rArr[toIdx]);
  const out = new Int16Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = board.idxAt(raw[i].q, raw[i].r);
  if (cache.size >= 60000) cache.clear();
  cache.set(key, out);
  return out;
}

export function hasLineOfSight(board, terrainArr, fromIdx, toIdx) {
  if (fromIdx < 0 || toIdx < 0) return false;
  const line = lineIndicesBetween(board, fromIdx, toIdx);
  for (let i = 0; i < line.length; i++) {
    const idx = line[i];
    if (idx < 0 || terrainArr[idx] === 2) return false;
  }
  return true;
}

export function visionRadiusFor(config, type) {
  const raw = config?.fog?.vision?.[type] ?? VISION_FALLBACK[type] ?? 0;
  return Math.max(0, Math.min(8, Math.trunc(raw)));
}

/** 计算某位置集合（己方单位 + 总部 + 己方据点）在地图上的可见格集合（Uint8Array 1/0）。 */
export function computeVisionMask(board, terrainArr, sources, config) {
  const mask = new Uint8Array(board.n);
  for (const src of sources) {
    const radius = src.radius;
    const from = src.idx;
    if (from < 0) continue;
    if (radius <= 0) { mask[from] = 1; continue; }
    const lim = Math.min(8, radius);
    for (let i = 0; i < board.n; i++) {
      if (mask[i]) continue;
      if (board.distMatrix[from * board.n + i] > lim) continue;
      if (hasLineOfSight(board, terrainArr, from, i)) mask[i] = 1;
    }
  }
  return mask;
}

/**
 * 座位局部整数坐标系：原点 = 己方总部（或回退重心），极轴 = 原点 → 全图重心。
 * 提供 inner（沿极轴投影，越大越靠前）、norm（到原点平方距离）、wedge（有符号叉积）。
 */
export function makeSeatFrame(board, ownHqPos) {
  const ox = ownHqPos ? board.idxAt(ownHqPos.q, ownHqPos.r) : -1;
  const oq = ownHqPos ? ownHqPos.q : (board.n ? Math.round(board.sumQ / board.n) : 0);
  const or = ownHqPos ? ownHqPos.r : (board.n ? Math.round(board.sumR / board.n) : 0);
  const ax = board.sumQ - board.n * oq;
  const ar = board.sumR - board.n * or;
  void ox;
  const compute = (q, r) => {
    const dx = q - oq, dy = r - or;
    const inner = 2 * dx * ax + 2 * dy * ar + dx * ar + dy * ax;
    const norm = dx * dx + dx * dy + dy * dy;
    const wedge = dx * ar - dy * ax;
    return { inner, norm, wedge };
  };
  compute.originQ = oq;
  compute.originR = or;
  compute.innerOf = (q, r) => {
    const dx = q - oq, dy = r - or;
    return 2 * dx * ax + 2 * dy * ar + dx * ar + dy * ax;
  };
  compute.normOf = (q, r) => {
    const dx = q - oq, dy = r - or;
    return dx * dx + dx * dy + dy * dy;
  };
  compute.wedgeOf = (q, r) => {
    const dx = q - oq, dy = r - or;
    return dx * ar - dy * ax;
  };
  return compute;
}

/**
 * 统一的等变位置全序比较（基于座位局部整数 frame）：返回 <0 表示 a 位置优先于 b。
 * inner 与有符号 wedge 组合对二维格点构成单射，故不同格点永不落到最后平局；纯 60° 整数旋转下严格不变。
 */
export function compareFramePos(frame, q1, r1, q2, r2) {
  const i1 = frame.innerOf(q1, r1), i2 = frame.innerOf(q2, r2);
  if (i1 !== i2) return i2 - i1;
  const n1 = frame.normOf(q1, r1), n2 = frame.normOf(q2, r2);
  if (n1 !== n2) return n1 - n2;
  const aw1 = Math.abs(frame.wedgeOf(q1, r1)), aw2 = Math.abs(frame.wedgeOf(q2, r2));
  if (aw1 !== aw2) return aw1 - aw2;
  return frame.wedgeOf(q1, r1) - frame.wedgeOf(q2, r2);
}

/** 统一等变 tie-break 比较：a、b 需有整数 score 与 frame 输出 tie 及整数 order。 */
export function compareScored(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  const ta = a.tie, tb = b.tie;
  if (tb.inner !== ta.inner) return tb.inner - ta.inner;
  if (ta.norm !== tb.norm) return ta.norm - tb.norm;
  const aw = Math.abs(ta.wedge), bw = Math.abs(tb.wedge);
  if (aw !== bw) return aw - bw;
  if (ta.wedge !== tb.wedge) return ta.wedge - tb.wedge;
  return (a.order ?? 0) - (b.order ?? 0);
}

/** 精确期望伤害：max(minDmg, atk - def + U{-V..V}) 的均值（V = damageVarianceRange）。 */
export function expectedDamageAmount(config, attack, defense) {
  const b = config?.balance ?? {};
  const minD = b.minimumDamage ?? 1;
  const V = Math.max(0, Math.trunc(b.damageVarianceRange ?? 0));
  const raw = attack - defense;
  if (V === 0) return Math.max(minD, raw);
  // X ~ Uniform{-V..V}，共 2V+1 个整数值
  const width = 2 * V + 1;
  let sum = 0;
  for (let v = -V; v <= V; v++) {
    const d = raw + v;
    sum += d < minD ? minD : d;
  }
  return sum / width;
}

/** 解析击杀概率：P(max(minDmg, atk - def + U{-V..V}) >= hp)。 */
export function killProbability(config, attack, defense, hp) {
  if (hp <= 0) return 1;
  const b = config?.balance ?? {};
  const minD = b.minimumDamage ?? 1;
  const V = Math.max(0, Math.trunc(b.damageVarianceRange ?? 0));
  if (Math.max(minD, attack - defense - V) >= hp) return 1;
  if (Math.max(minD, attack - defense + V) < hp) return 0;
  const width = 2 * V + 1;
  let hits = 0;
  for (let v = -V; v <= V; v++) {
    if (Math.max(minD, attack - defense + v) >= hp) hits++;
  }
  return hits / width;
}

export function expectedHealAmount(config, healPower) {
  const vr = Math.max(0, Math.trunc(config?.balance?.healVarianceRange ?? 0));
  return (healPower ?? 0) + vr / 2;
}

// ---------------------------------------------------------------- 形状感知威胁表（预计算缓存）
// standThreat[type][fromIdx]：站在 fromIdx 原地（不移动）开一枪，对各目标格能造成的最大期望伤害列表。
// sourceThreat[type][srcIdx]：从 srcIdx 出发，可先移动（<=moveRange 地形 BFS）再射击，对各目标格的最大期望伤害。
// 对 fog 这类无视图限制盲射的玩法，威胁格就是「敌方某单位从 srcIdx 移动+射击后能覆盖到的格子」。

const threatWeakCache = new WeakMap();

export function getThreatTable(board, config, type) {
  const spec = config.units?.[type];
  const moveR = spec?.moveRange ?? 1;
  const key = `${type}|${moveR}|${spec?.attack}|${spec?.attackRange}|${spec?.attackShape?.type}|${spec?.attackShape?.length}|${config.balance?.damageVarianceRange}|${config.balance?.minimumDamage}`;
  let byType = threatWeakCache.get(board);
  if (!byType) { byType = new Map(); threatWeakCache.set(board, byType); }
  const hit = byType.get(key);
  if (hit) return hit;

  const aimTable = getAimTable(board, type, config);
  // 威胁表移动可达用 staticTerrain 快照：拆墙后旧缓存依然有效，避免懒威胁行大面积重建尖峰
  const passTerrain = board.staticTerrain ?? board.baseTerrain;
  const n = board.n;
  const stdDmg = expectedDamageAmount(config, spec?.attack ?? 10, 6);
  const standLists = new Array(n);
  for (let s = 0; s < n; s++) {
    const best = new Set();
    for (const a of aimTable.standAims[s]) {
      for (const ci of a.cells) if (ci >= 0) best.add(ci);
    }
    const arr = [];
    for (const ci of [...best].sort((a, b) => a - b)) arr.push(ci, stdDmg);
    standLists[s] = new Float32Array(arr);
  }

  const rowsDense = new Array(n).fill(null);
  const listsSparse = new Array(n).fill(null);
  const reachCache = new Map();

  const ensure = src => {
    if (rowsDense[src]) return;
    const row = new Float32Array(n);
    const fillStand = st => {
      const sl = standLists[st];
      for (let k = 0; k < sl.length; k += 2) {
        if (sl[k + 1] > row[sl[k]]) row[sl[k]] = sl[k + 1];
      }
    };
    if (passTerrain[src] === 0) {
      fillStand(src);
      if (moveR > 0) {
        let reach = reachCache.get(src);
        if (!reach) {
          reach = reachableCellIndices(board, passTerrain, src, moveR);
          reachCache.set(src, reach);
        }
        for (const st of reach) fillStand(st);
      }
    }
    const sp = [];
    for (let i = 0; i < n; i++) if (row[i] > 0) sp.push(i, row[i]);
    rowsDense[src] = row;
    listsSparse[src] = new Float32Array(sp);
  };

  const table = {
    standLists,
    row(src) { ensure(src); return rowsDense[src]; },
    list(src) { ensure(src); return listsSparse[src]; },
  };
  byType.set(key, table);
  return table;
}

/**
 * 快速由「若干来源格概率质量 + 类型 + 防御折算」累加威胁场到 target 数组。
 * sources: 可迭代 [cellIdx, mass] 或稀疏数组对。
 */
export function accumulateThreatFromSources(board, threatTable, sourceMasses, outField, scale = 1) {
  for (let i = 0; i < board.n; i++) {
    const mass = sourceMasses[i];
    if (mass <= 1e-4) continue;
    const lst = threatTable.list(i);
    for (let k = 0; k < lst.length; k += 2) outField[lst[k]] += lst[k + 1] * mass * scale;
  }
}

// ---------------------------------------------------------------- 瞄准表（直接几何枚举，冷启动 <1ms/兵种）
// 不逐对 (270×270) 调 coveredCells 分配对象，而按形状直接枚举规范瞄准：
// - single：射程六边形内所有非起点图内格；
// - arc：6 个邻格方向（点击格 from+d 必须在图内），覆盖 (dir+5)%6, dir, (dir+1)%6 三格；
// - line：6 条射线，点击格取射线上第一个图内格（距离 s ∈ 1..min(length, range)，必合法），覆盖前 L 格。
// 等价性由测试对全图暴力 coveredCells 校验。
const aimTableCache = new WeakMap();

export function getAimTable(board, type, config) {
  const spec = config.units?.[type];
  const range = spec?.attackRange ?? 1;
  const shapeType = spec?.attackShape?.type ?? 'single';
  const shapeLen = spec?.attackShape?.length ?? 2;
  const key = `${type}|${range}|${shapeType}|${shapeLen}`;
  let byType = aimTableCache.get(board);
  if (!byType) { byType = new Map(); aimTableCache.set(board, byType); }
  const hit = byType.get(key);
  if (hit) return hit;

  const n = board.n;
  const canHit = new Uint8Array(n * n);
  const standAims = new Array(n);

  for (let f = 0; f < n; f++) {
    const fq = board.qArr[f], fr = board.rArr[f];
    const aims = [];
    if (shapeType === 'arc') {
      for (let dir = 0; dir < 6; dir++) {
        const dq = fq + DIRS[dir].q, dr = fr + DIRS[dir].r;
        if (board.idxAt(dq, dr) < 0) continue;
        const cells = [];
        for (const idxD of [(dir + 5) % 6, dir, (dir + 1) % 6]) {
          cells.push(board.idxAt(fq + DIRS[idxD].q, fr + DIRS[idxD].r));
        }
        aims.push({ q: dq, r: dr, cells });
      }
    } else if (shapeType === 'line') {
      const L = Math.min(shapeLen, range);
      for (let dir = 0; dir < 6; dir++) {
        const d = DIRS[dir];
        const cells = [];
        let click = null;
        for (let s = 1; s <= L; s++) {
          const q = fq + d.q * s, r = fr + d.r * s;
          const ci = board.idxAt(q, r);
          cells.push(ci);
          if (!click && ci >= 0) click = { q, r };
        }
        if (click) aims.push({ q: click.q, r: click.r, cells });
      }
    } else {
      for (let dq = -range; dq <= range; dq++) {
        const minDr = Math.max(-range, -dq - range);
        const maxDr = Math.min(range, -dq + range);
        for (let dr = minDr; dr <= maxDr; dr++) {
          if (dq === 0 && dr === 0) continue;
          const ci = board.idxAt(fq + dq, fr + dr);
          if (ci < 0) continue;
          aims.push({ q: fq + dq, r: fr + dr, cells: [ci] });
        }
      }
    }
    standAims[f] = aims;
    const base = f * n;
    for (const a of aims) {
      for (const ci of a.cells) if (ci >= 0) canHit[base + ci] = 1;
    }
  }

  const table = { canHit, standAims };
  byType.set(key, table);
  return table;
}
