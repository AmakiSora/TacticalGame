// algorithms/lib/mistgambit/core.mjs
//
// mistgambit（雾弈算法）的规则几何底座：
// - 六角几何、精确 line-of-sight（逐字镜像 src/engine/fog.ts 的 hexLineBetween 与
//   lineOfSightClear，保证与服务器 visibleCells 同口径且旋转/镜像等变）；
// - 形状瞄准（逐字镜像 src/engine/planning.ts 的 coveredCellsFor / shapeSpecFor）；
// - 地形寻路（忽略单位/总部占位，只按 terrain !== 'plain' 挡路，与计划期一致）；
// - 地图级只读缓存：相邻格、全源 BFS 距离、视线、单源视野集合。缓存只依赖
//   地图几何 + 地形快照，不读取任何对局隐藏状态。
//
// 本文件零依赖、不读文件、不发起网络请求，可在 REST runner 的独立 Node 进程中运行。

export const HEX_DIRS = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
  { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
];

export const FOG_VISION_DEFAULTS = { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 };

export const cellKey = pos => `${pos.q},${pos.r}`;
export const parseKey = key => {
  const comma = key.indexOf(',');
  return { q: Number(key.slice(0, comma)), r: Number(key.slice(comma + 1)) };
};

export function hexDistance(a, b) {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(a.q + a.r - b.q - b.r));
}

export function neighbors(pos) {
  return HEX_DIRS.map(d => ({ q: pos.q + d.q, r: pos.r + d.r }));
}

/** 六角直线中间格（不含起点/终点），精确整数插值，与 fog.ts 完全一致。 */
export function hexLineBetween(from, to) {
  const distance = hexDistance(from, to);
  if (distance <= 1) return [];
  const cells = [];
  const seen = new Set();
  const push = (q, r) => {
    const key = `${q},${r}`;
    if (key === cellKey(from) || key === cellKey(to) || seen.has(key)) return;
    seen.add(key);
    cells.push({ q, r });
  };
  const floorDivRem = (n, d) => {
    const rem = ((n % d) + d) % d;
    return [(n - rem) / d, rem];
  };
  for (let i = 1; i < distance; i++) {
    const x = from.q * (distance - i) + to.q * i;
    const z = from.r * (distance - i) + to.r * i;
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

export function visionRadiusFor(config, type) {
  const override = config?.fog?.vision?.[type];
  const raw = override ?? FOG_VISION_DEFAULTS[type] ?? 0;
  return Math.max(0, Math.min(8, Math.trunc(raw)));
}

// ------------------------------------------------------------------ 地图几何缓存

const GEOMETRY_CACHE_LIMIT = 16;
const geometryCache = new Map();

function terrainOfView(view) {
  const map = new Map();
  for (const cell of view.cells ?? []) {
    if (Number.isFinite(cell.q) && Number.isFinite(cell.r)) {
      map.set(cellKey(cell), cell.terrain ?? 'plain');
    }
  }
  for (const cell of view.map?.terrainCells ?? []) {
    if (!Number.isFinite(cell.q) || !Number.isFinite(cell.r)) continue;
    const key = cellKey(cell);
    if (map.has(key)) map.set(key, cell.terrain ?? 'plain');
  }
  return map;
}

function terrainSignature(cells, terrainMap) {
  // 只把非 plain 的格写进签名：平原格占绝大多数，且 demolish 只会把非 plain 改成 plain。
  const parts = [];
  for (const cell of cells) {
    const terrain = terrainMap.get(cellKey(cell));
    if (terrain && terrain !== 'plain') parts.push(`${cell.q},${cell.r}:${terrain === 'blocker' ? 'b' : 'w'}`);
  }
  return parts.join(';');
}

/**
 * 获取（或构建）只读地图几何。缓存键 = mapId + 格子列表长度 + 非平原地形签名；
 * 地形因 demolish 改变时会自动落到新条目。LRU 上限 16。
 */
export function geometryFor(view) {
  const cells = view.cells ?? [];
  const terrainMap = terrainOfView(view);
  const mapId = view.mapId ?? view.map?.id ?? '';
  let cellsHash = 2166136261;
  for (const cell of cells) {
    cellsHash ^= cell.q | 0;
    cellsHash = Math.imul(cellsHash, 16777619);
    cellsHash ^= cell.r | 0;
    cellsHash = Math.imul(cellsHash, 16777619);
  }
  const signature = `${mapId}|${cells.length}|${cellsHash >>> 0}|${terrainSignature(cells, terrainMap)}`;
  const cached = geometryCache.get(signature);
  if (cached) {
    geometryCache.delete(signature);
    geometryCache.set(signature, cached);
    return cached;
  }

  const n = cells.length;
  const q = new Int16Array(n);
  const r = new Int16Array(n);
  const keyToIdx = new Map();
  const terrain = new Uint8Array(n); // 0 plain, 1 water, 2 blocker
  const list = [];
  for (let i = 0; i < n; i++) {
    const cell = cells[i];
    q[i] = cell.q;
    r[i] = cell.r;
    keyToIdx.set(cellKey(cell), i);
    const t = terrainMap.get(cellKey(cell)) ?? 'plain';
    terrain[i] = t === 'blocker' ? 2 : t === 'water' ? 1 : 0;
    list.push({ q: cell.q, r: cell.r });
  }
  const neighborIdx = new Array(n);
  const plainNeighborIdx = new Array(n);
  for (let i = 0; i < n; i++) {
    const all = [];
    const plain = [];
    for (const d of HEX_DIRS) {
      const j = keyToIdx.get(`${q[i] + d.q},${r[i] + d.r}`);
      if (j === undefined) continue;
      all.push(j);
      if (terrain[j] === 0) plain.push(j);
    }
    neighborIdx[i] = Int16Array.from(all);
    plainNeighborIdx[i] = Int16Array.from(plain);
  }

  const distCache = new Array(n).fill(null);
  const losCache = new Map();
  const visionCache = new Map();

  const geometry = {
    signature, n, q, r, keyToIdx, terrain, cells: list, list,
    neighborIdx, plainNeighborIdx, distCache, losCache, visionCache,

    idxOf(pos) {
      if (!pos || !Number.isFinite(pos.q) || !Number.isFinite(pos.r)) return -1;
      const idx = keyToIdx.get(`${pos.q},${pos.r}`);
      return idx === undefined ? -1 : idx;
    },
    key(idx) {
      return `${q[idx]},${r[idx]}`;
    },
    pos(idx) {
      return { q: q[idx], r: r[idx] };
    },
    isPlain(idx) {
      return idx >= 0 && terrain[idx] === 0;
    },
    /** 从 idx 出发的 BFS 地形距离（-1 不可达）；只按 plain 地形，单位不挡路。 */
    distFrom(idx) {
      if (idx < 0 || idx >= n) return null;
      let dist = distCache[idx];
      if (dist) return dist;
      dist = new Int16Array(n).fill(-1);
      dist[idx] = 0;
      const queue = new Int16Array(n);
      let head = 0;
      let tail = 0;
      queue[tail++] = idx;
      while (head < tail) {
        const cur = queue[head++];
        const base = dist[cur];
        const neighborsOf = plainNeighborIdx[cur];
        for (let k = 0; k < neighborsOf.length; k++) {
          const next = neighborsOf[k];
          if (dist[next] !== -1) continue;
          dist[next] = base + 1;
          queue[tail++] = next;
        }
      }
      distCache[idx] = dist;
      return dist;
    },
    distance(aIdx, bIdx) {
      if (aIdx < 0 || bIdx < 0) return -1;
      if (aIdx === bIdx) return 0;
      const dist = geometry.distFrom(aIdx);
      return dist ? dist[bIdx] : -1;
    },
    /** 视线是否被障碍阻断（不依赖地形覆盖；覆盖版本见 losClearWithOverride）。 */
    losClear(aIdx, bIdx) {
      if (aIdx < 0 || bIdx < 0) return false;
      if (aIdx === bIdx) return true;
      const cacheKey = aIdx < bIdx ? `${aIdx}|${bIdx}` : `${bIdx}|${aIdx}`;
      const cached = losCache.get(cacheKey);
      if (cached !== undefined) return cached;
      let clear = true;
      for (const mid of hexLineBetween({ q: q[aIdx], r: r[aIdx] }, { q: q[bIdx], r: r[bIdx] })) {
        const midIdx = keyToIdx.get(`${mid.q},${mid.r}`);
        if (midIdx === undefined || terrain[midIdx] === 2) { clear = false; break; }
      }
      if (losCache.size > 200000) losCache.clear();
      losCache.set(cacheKey, clear);
      return clear;
    },
    /** 单源视野（半径 0..8）：返回 Uint8Array，1=可见。结果缓存，调用方勿修改。 */
    visionFrom(sourceIdx, radius) {
      if (sourceIdx < 0 || sourceIdx >= n) return new Uint8Array(0);
      const clamped = Math.max(0, Math.min(8, Math.trunc(radius)));
      const cacheKey = `${sourceIdx}|${clamped}`;
      const cached = visionCache.get(cacheKey);
      if (cached) return cached;
      const out = new Uint8Array(n);
      if (clamped === 0) {
        out[sourceIdx] = 1;
      } else {
        const sq = q[sourceIdx];
        const sr = r[sourceIdx];
        for (let j = 0; j < n; j++) {
          const dq = q[j] - sq;
          const dr = r[j] - sr;
          const d = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
          if (d > clamped) continue;
          if (geometry.losClear(sourceIdx, j)) out[j] = 1;
        }
      }
      if (visionCache.size > 6000) visionCache.clear();
      visionCache.set(cacheKey, out);
      return out;
    },
  };

  geometryCache.set(signature, geometry);
  if (geometryCache.size > GEOMETRY_CACHE_LIMIT) {
    geometryCache.delete(geometryCache.keys().next().value);
  }
  return geometry;
}

// ------------------------------------------------------------------ 带地形覆盖的变体（模拟器 demolish 后用）

export function terrainAtState(geometry, state, idx) {
  if (state?.terrainOverride && state.terrainOverride.has(idx)) return 0;
  return geometry.terrain[idx];
}

/** 带临时地形覆盖（爆破）的 BFS 距离；无覆盖时直接复用缓存。 */
export function distFromState(geometry, state, fromIdx, moveRange = Infinity) {
  if (fromIdx < 0 || fromIdx >= geometry.n) return null;
  const overrides = state?.terrainOverride;
  if (!overrides || overrides.size === 0) {
    const cached = geometry.distFrom(fromIdx);
    if (moveRange === Infinity) return cached;
    return cached;
  }
  const n = geometry.n;
  const dist = new Int16Array(n).fill(-1);
  dist[fromIdx] = 0;
  const queue = [];
  let head = 0;
  let tail = 0;
  const buf = new Int16Array(n);
  buf[tail++] = fromIdx;
  while (head < tail) {
    const cur = buf[head++];
    const base = dist[cur];
    if (moveRange !== Infinity && base >= moveRange) continue;
    for (const dir of HEX_DIRS) {
      const next = geometry.keyToIdx.get(`${geometry.q[cur] + dir.q},${geometry.r[cur] + dir.r}`);
      if (next === undefined || dist[next] !== -1) continue;
      if (terrainAtState(geometry, state, next) !== 0) continue;
      dist[next] = base + 1;
      buf[tail++] = next;
    }
  }
  return dist;
}

export function reachableIdx(geometry, state, fromIdx, moveRange) {
  const dist = distFromState(geometry, state, fromIdx, moveRange);
  if (!dist) return [];
  const out = [];
  for (let i = 0; i < geometry.n; i++) {
    if (i === fromIdx) continue;
    const d = dist[i];
    if (d <= 0 || d > moveRange) continue;
    if (terrainAtState(geometry, state, i) !== 0) continue;
    out.push(i);
  }
  return out;
}

export function losClearWithOverride(geometry, state, aIdx, bIdx) {
  if (aIdx === bIdx) return true;
  const overrides = state?.terrainOverride;
  if (!overrides || overrides.size === 0) return geometry.losClear(aIdx, bIdx);
  for (const mid of hexLineBetween(geometry.pos(aIdx), geometry.pos(bIdx))) {
    const midIdx = geometry.keyToIdx.get(`${mid.q},${mid.r}`);
    if (midIdx === undefined) return false;
    if (terrainAtState(geometry, state, midIdx) === 2) return false;
  }
  return true;
}

/** 计算某阵营当前视野（Uint8Array）。sources = [{idx, radius}]。 */
export function visibleFromSources(geometry, state, sources) {
  const n = geometry.n;
  const out = new Uint8Array(n);
  const overrides = state?.terrainOverride;
  for (const source of sources) {
    if (source.idx < 0) continue;
    const radius = Math.max(0, Math.min(8, Math.trunc(source.radius ?? 0)));
    if (!overrides || overrides.size === 0) {
      const vis = geometry.visionFrom(source.idx, radius);
      for (let i = 0; i < n; i++) if (vis[i]) out[i] = 1;
      continue;
    }
    if (radius === 0) { out[source.idx] = 1; continue; }
    const sq = geometry.q[source.idx];
    const sr = geometry.r[source.idx];
    for (let j = 0; j < n; j++) {
      const dq = geometry.q[j] - sq;
      const dr = geometry.r[j] - sr;
      if (Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr)) > radius) continue;
      if (losClearWithOverride(geometry, state, source.idx, j)) out[j] = 1;
    }
  }
  return out;
}

// ------------------------------------------------------------------ 形状瞄准

function shapeSpecFor(spec, kind) {
  const shape = spec?.[kind];
  if (!shape) return { type: 'single', length: 1 };
  if (shape.type === 'line') return { type: 'line', length: shape.length ?? 2 };
  if (shape.type === 'arc') return { type: 'arc', length: 3 };
  return { type: 'single', length: 1 };
}

const aimCache = new Map();
const AIM_CACHE_LIMIT = 20000;

/**
 * 与 planning.ts coveredCellsFor 同口径。返回 { type, direction, cells:[{q,r}] } 或 null。
 * 纯函数（只依赖入参），跨局面缓存安全。
 */
export function coveredCells(geometry, from, spec, kind, target, range) {
  const cacheKey = `${from.q},${from.r}|${from.q},${from.r}|${kind}|${target.q},${target.r}|${range}|${spec?.[kind]?.type ?? 'single'}:${spec?.[kind]?.length ?? 1}`;
  const cached = aimCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const result = computeCoveredCells(from, spec, kind, target, range);
  if (aimCache.size > AIM_CACHE_LIMIT) aimCache.delete(aimCache.keys().next().value);
  aimCache.set(cacheKey, result);
  return result;
}

function computeCoveredCells(from, spec, kind, target, range) {
  if (!target || !Number.isFinite(target.q) || !Number.isFinite(target.r)) return null;
  const shape = shapeSpecFor(spec, kind);
  const dq = target.q - from.q;
  const dr = target.r - from.r;
  const distance = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  if (distance > range) return null;
  if (shape.type === 'single') {
    if (kind === 'attackShape' && distance === 0) return null;
    return { type: 'single', direction: 0, cells: [{ q: target.q, r: target.r }] };
  }
  if (shape.type === 'arc') {
    if (distance !== 1) return null;
    const direction = HEX_DIRS.findIndex(d => d.q === dq && d.r === dr);
    if (direction < 0) return null;
    return {
      type: 'arc',
      direction,
      cells: [(direction + 5) % 6, direction, (direction + 1) % 6].map(index => ({
        q: from.q + HEX_DIRS[index].q,
        r: from.r + HEX_DIRS[index].r,
      })),
    };
  }
  const length = Math.min(shape.length, range);
  for (let direction = 0; direction < 6; direction++) {
    const d = HEX_DIRS[direction];
    const k = d.q !== 0 ? dq / d.q : dr / d.r;
    if (!Number.isInteger(k) || k < 1 || k > length) continue;
    if (d.q * k !== dq || d.r * k !== dr) continue;
    const cells = [];
    for (let step = 1; step <= length; step++) {
      cells.push({ q: from.q + d.q * step, r: from.r + d.r * step });
    }
    return { type: 'line', direction, cells };
  }
  return null;
}

// ------------------------------------------------------------------ 座位局部坐标系 (tie-break 旋转等变)

export function seatFrame(geometry, ownHq, ownUnits) {
  let origin;
  if (ownHq && Number.isFinite(ownHq.q) && Number.isFinite(ownHq.r)) {
    origin = { q: ownHq.q, r: ownHq.r };
  } else if (ownUnits && ownUnits.length > 0) {
    const total = ownUnits.reduce((acc, unit) => ({ q: acc.q + unit.q, r: acc.r + unit.r }), { q: 0, r: 0 });
    origin = { q: Math.round(total.q / ownUnits.length), r: Math.round(total.r / ownUnits.length) };
  } else {
    origin = { q: 0, r: 0 };
  }
  const planeX = pos => 2 * pos.q + pos.r;
  const planeY = pos => 3 * pos.r;
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let i = 0; i < geometry.n; i++) {
    sumX += planeX({ q: geometry.q[i], r: geometry.r[i] });
    sumY += planeY({ q: geometry.q[i], r: geometry.r[i] });
    count++;
  }
  const originX = planeX(origin);
  const originY = planeY(origin);
  const axisX = sumX - count * originX;
  const axisY = sumY - count * originY;
  const degenerate = axisX === 0 && axisY === 0;
  const dot = new Float64Array(geometry.n);
  const cross = new Float64Array(geometry.n);
  for (let i = 0; i < geometry.n; i++) {
    const dx = planeX({ q: geometry.q[i], r: geometry.r[i] }) - originX;
    const dy = planeY({ q: geometry.q[i], r: geometry.r[i] }) - originY;
    if (degenerate) {
      const dq = geometry.q[i] - origin.q;
      const dr = geometry.r[i] - origin.r;
      dot[i] = -Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
      cross[i] = 0;
    } else {
      dot[i] = 3 * dx * axisX + dy * axisY;
      cross[i] = dx * axisY - dy * axisX;
    }
  }
  return {
    origin, originIdx: geometry.idxOf(origin), axisX, axisY, degenerate, dot, cross,
  };
}

/** Deterministic PRNG（xorshift/mulberry32）；不使用非确定性随机源。 */
export function makeRng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
