// algorithms/lib/sonar/board.mjs
//
// 声呐算法的静态棋盘层：六角几何、地形索引、形状瞄准、地形寻路与距离场。
// 全部是纯几何 / 规则镜像（与 src/engine/hex.ts、planning.ts 同口径），不含对局状态，
// 也不触碰任何隐藏信息——只从玩家视角里的 `game.cells` / `game.map.terrainCells` /
// `game.config.units` 建表。
//
// 格子用 32×32 的整数索引（偏移 16）代替 "q,r" 字符串：地图半径最大 9，
// 索引直接当数组下标，避免每步结算里的字符串拼接与 Map 查找。

export const DIRS = Object.freeze([
  [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1],
]);
export const OFF = 16;
export const STRIDE = 32;
export const CELLS = STRIDE * STRIDE;
export const T_PLAIN = 0;
export const T_WATER = 1;
export const T_BLOCKER = 2;
export const T_OUT = -1;

export const cellIndex = (q, r) => (q + OFF) * STRIDE + (r + OFF);

const Q_OF = new Int8Array(CELLS);
const R_OF = new Int8Array(CELLS);
for (let q = -(OFF - 1); q < OFF; q += 1) {
  for (let r = -(OFF - 1); r < OFF; r += 1) {
    const i = cellIndex(q, r);
    Q_OF[i] = q;
    R_OF[i] = r;
  }
}
export const qOf = i => Q_OF[i];
export const rOf = i => R_OF[i];

export function hexDist(aq, ar, bq, br) {
  const dq = aq - bq;
  const dr = ar - br;
  const ds = -dq - dr;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(ds));
}

/** 两格中心距离（索引版）。 */
export function cellDist(a, b) {
  return hexDist(Q_OF[a], R_OF[a], Q_OF[b], R_OF[b]);
}

function terrainCode(terrain) {
  if (terrain === 'water') return T_WATER;
  if (terrain === 'blocker') return T_BLOCKER;
  if (terrain === 'plain') return T_PLAIN;
  return T_OUT;
}

export class Board {
  constructor(game) {
    this.terrain = new Int8Array(CELLS).fill(T_OUT);
    const cells = [];
    for (const cell of game?.cells ?? []) {
      if (!Number.isFinite(cell?.q) || !Number.isFinite(cell?.r)) continue;
      if (Math.abs(cell.q) > OFF - 1 || Math.abs(cell.r) > OFF - 1) continue;
      const i = cellIndex(cell.q, cell.r);
      if (this.terrain[i] === T_OUT) cells.push(i);
      this.terrain[i] = terrainCode(cell.terrain);
    }
    // map.terrainCells 是覆盖层，优先于 cells（与引擎 getTerrain / gameIndex 同序）。
    for (const cell of game?.map?.terrainCells ?? []) {
      if (!Number.isFinite(cell?.q) || !Number.isFinite(cell?.r)) continue;
      if (Math.abs(cell.q) > OFF - 1 || Math.abs(cell.r) > OFF - 1) continue;
      const i = cellIndex(cell.q, cell.r);
      if (this.terrain[i] === T_OUT) continue;
      this.terrain[i] = terrainCode(cell.terrain);
    }
    // 只用于遍历全部可用格；顺序按 q,r 升序，不用于任何 tie-break。
    this.cells = cells;
    this.radius = game?.map?.radius ?? 0;
    // 棋盘重心（平面坐标 X = 2q + r、Y = 3r 的整数和），座位坐标系的极轴要用。
    let sumX = 0;
    let sumY = 0;
    for (const i of cells) {
      const q = Q_OF[i];
      const r = R_OF[i];
      sumX += 2 * q + r;
      sumY += 3 * r;
    }
    this.centroidX = cells.length ? sumX : 0;
    this.centroidY = cells.length ? sumY : 0;
    this.cellCount = cells.length;
  }

  inBounds(i) {
    return this.terrain[i] !== T_OUT;
  }

  terrainAt(i, override) {
    if (override) {
      const t = override.get(i);
      if (t !== undefined) return t;
    }
    return this.terrain[i];
  }

  isPlain(i, override) {
    return this.terrainAt(i, override) === T_PLAIN;
  }
}

// ---------------------------------------------------------------- 寻路（带访问戳的复用暂存区）

const VISIT = new Uint32Array(CELLS);
const DIST = new Int16Array(CELLS);
const QUEUE = new Int16Array(CELLS);
let generation = 0;

/**
 * 计划期可达格：只按地形寻路（水/障碍挡路），单位与总部不挡路——镜像
 * planning.ts planningReachableCells。override 是自己先前排队爆破造成的
 * 虚拟地形（Map<index, terrain>），demolish 把障碍视作平原。
 * 返回格子索引数组（不含起点）。
 */
export function reachable(board, from, moveRange, override, out = []) {
  out.length = 0;
  if (!(moveRange > 0)) return out;
  generation += 1;
  const gen = generation;
  VISIT[from] = gen;
  let head = 0;
  let tail = 0;
  QUEUE[tail++] = from;
  DIST[from] = 0;
  const terrain = board.terrain;
  while (head < tail) {
    const cur = QUEUE[head];
    const d = DIST[head];
    head += 1;
    if (d >= moveRange) continue;
    const cq = Q_OF[cur];
    const cr = R_OF[cur];
    for (let k = 0; k < 6; k += 1) {
      const dir = DIRS[k];
      const nq = cq + dir[0];
      const nr = cr + dir[1];
      if (Math.abs(nq) > OFF - 1 || Math.abs(nr) > OFF - 1) continue;
      const n = cellIndex(nq, nr);
      if (VISIT[n] === gen) continue;
      VISIT[n] = gen;
      const t = override ? override.get(n) : undefined;
      if ((t === undefined ? terrain[n] : t) !== T_PLAIN) continue;
      out.push(n);
      DIST[tail] = d + 1;
      QUEUE[tail++] = n;
    }
  }
  return out;
}

/** 单格可达判定（不分配数组）：to 是否在 from 的 moveRange 步地形路径内。 */
export function canReach(board, from, to, moveRange, override) {
  if (from === to) return true;
  if (!(moveRange > 0)) return false;
  generation += 1;
  const gen = generation;
  VISIT[from] = gen;
  let head = 0;
  let tail = 0;
  QUEUE[tail++] = from;
  DIST[from] = 0;
  const terrain = board.terrain;
  while (head < tail) {
    const cur = QUEUE[head];
    const d = DIST[head];
    head += 1;
    if (d >= moveRange) continue;
    const cq = Q_OF[cur];
    const cr = R_OF[cur];
    for (let k = 0; k < 6; k += 1) {
      const dir = DIRS[k];
      const nq = cq + dir[0];
      const nr = cr + dir[1];
      if (Math.abs(nq) > OFF - 1 || Math.abs(nr) > OFF - 1) continue;
      const n = cellIndex(nq, nr);
      if (VISIT[n] === gen) continue;
      VISIT[n] = gen;
      const t = override ? override.get(n) : undefined;
      if ((t === undefined ? terrain[n] : t) !== T_PLAIN) continue;
      if (n === to) return true;
      DIST[tail] = d + 1;
      QUEUE[tail++] = n;
    }
  }
  return false;
}

/**
 * 距离场：从若干源格出发、只穿过平原格的 BFS 步数（源格本身可以是总部格）。
 * 不可达为 -1。用于战略评估与走位启发（「离敌方总部还有几步」）。
 */
export function distanceField(board, sources, override) {
  const field = new Int16Array(CELLS).fill(-1);
  const queue = new Int16Array(CELLS);
  let head = 0;
  let tail = 0;
  for (const s of sources) {
    if (field[s] !== -1) continue;
    field[s] = 0;
    queue[tail++] = s;
  }
  const terrain = board.terrain;
  while (head < tail) {
    const cur = queue[head];
    const d = field[cur];
    head += 1;
    const cq = Q_OF[cur];
    const cr = R_OF[cur];
    for (let k = 0; k < 6; k += 1) {
      const dir = DIRS[k];
      const nq = cq + dir[0];
      const nr = cr + dir[1];
      if (Math.abs(nq) > OFF - 1 || Math.abs(nr) > OFF - 1) continue;
      const n = cellIndex(nq, nr);
      if (field[n] !== -1) continue;
      const t = override ? override.get(n) : undefined;
      if ((t === undefined ? terrain[n] : t) !== T_PLAIN) continue;
      field[n] = d + 1;
      queue[tail++] = n;
    }
  }
  return field;
}

// ---------------------------------------------------------------- 形状瞄准（镜像 planning.ts computeCoveredCells）

export const SHAPE_SINGLE = Object.freeze({ type: 'single', length: 1 });
export const SHAPE_ARC = Object.freeze({ type: 'arc', length: 3 });

/**
 * 与 shapeSpecFor 同口径。兼容两种传参：完整兵种规格（含 attackShape / healShape 字段）
 * 或直接的形状对象（带 type 字段）——调用处两种写法都存在，统一在这里收口。
 */
export function shapeSpec(spec, kind) {
  const shape = spec && typeof spec === 'object' && 'type' in spec ? spec : spec?.[kind];
  if (!shape) return SHAPE_SINGLE;
  if (shape.type === 'line') return { type: 'line', length: shape.length ?? 2 };
  if (shape.type === 'arc') return SHAPE_ARC;
  return SHAPE_SINGLE;
}

/**
 * 由施放者位置与点击格推导覆盖格；瞄准不合法返回 -1，否则把覆盖格索引写进 out
 * （out.length ≥ 3）并返回数量。与 coveredCellsFor 同口径：
 * - 任何形状都受射程约束；
 * - single：射程内任一格（攻击不能点自己所在格，治疗可以）；
 * - arc：必须相邻，覆盖该格及其左右相邻共 3 格；
 * - line：点击格必须落在六个正六方向之一的射线上，距离 1..min(length, range)，
 *   覆盖射线上前 length 格。
 */
export function aimCells(fromQ, fromR, spec, kind, targetQ, targetR, range, out) {
  const dist = hexDist(fromQ, fromR, targetQ, targetR);
  if (dist > range) return -1;
  const shape = shapeSpec(spec, kind);
  if (shape.type === 'single') {
    if (kind === 'attackShape' && dist === 0) return -1;
    out[0] = cellIndex(targetQ, targetR);
    return 1;
  }
  if (shape.type === 'arc') {
    if (dist !== 1) return -1;
    let direction = -1;
    for (let k = 0; k < 6; k += 1) {
      const dir = DIRS[k];
      if (fromQ + dir[0] === targetQ && fromR + dir[1] === targetR) { direction = k; break; }
    }
    if (direction < 0) return -1;
    let count = 0;
    for (const k of [(direction + 5) % 6, direction, (direction + 1) % 6]) {
      const dir = DIRS[k];
      const q = fromQ + dir[0];
      const r = fromR + dir[1];
      if (Math.abs(q) > OFF - 1 || Math.abs(r) > OFF - 1) continue;
      out[count++] = cellIndex(q, r);
    }
    return count;
  }
  const length = Math.min(shape.length, range);
  const dq = targetQ - fromQ;
  const dr = targetR - fromR;
  for (let direction = 0; direction < 6; direction += 1) {
    const dir = DIRS[direction];
    const k = dir[0] !== 0 ? dq / dir[0] : dr / dir[1];
    if (!Number.isInteger(k) || k < 1 || k > length) continue;
    if (dir[0] * k !== dq || dir[1] * k !== dr) continue;
    let count = 0;
    for (let step = 1; step <= length; step += 1) {
      const q = fromQ + dir[0] * step;
      const r = fromR + dir[1] * step;
      if (Math.abs(q) > OFF - 1 || Math.abs(r) > OFF - 1) continue;
      out[count++] = cellIndex(q, r);
    }
    return count;
  }
  return -1;
}

/**
 * 六角格之间的直线（不含起点/终点），镜像 src/engine/fog.ts hexLineBetween：
 * 整数有理数插值 + 取整，候选集只由线段几何决定，旋转/镜像等变。
 * 用来估算「站到某格后能看见哪些格」。
 */
export function hexLineBetween(fromQ, fromR, toQ, toR, out) {
  out.length = 0;
  const distance = hexDist(fromQ, fromR, toQ, toR);
  if (distance <= 1) return out;
  const seen = new Set();
  const push = (q, r) => {
    const key = `${q},${r}`;
    if (key === `${fromQ},${fromR}` || key === `${toQ},${toR}` || seen.has(key)) return;
    seen.add(key);
    out.push([q, r]);
  };
  const floorDivRem = (n, d) => {
    const rem = ((n % d) + d) % d;
    return [(n - rem) / d, rem];
  };
  for (let i = 1; i < distance; i += 1) {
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
  return out;
}

/** 从 from 能否看见 to：blocker / 地图外挡视线，water 不挡。 */
export function lineOfSightClear(board, fromQ, fromR, toQ, toR, line) {
  hexLineBetween(fromQ, fromR, toQ, toR, line);
  for (const [q, r] of line) {
    if (Math.abs(q) > OFF - 1 || Math.abs(r) > OFF - 1) return false;
    const t = board.terrain[cellIndex(q, r)];
    if (t === T_OUT || t === T_BLOCKER) return false;
  }
  return true;
}

/** 半径 range 内的所有格（含中心；可能含地图外，调用方自判边界）。 */
export function hexRange(centerQ, centerR, range, out) {
  out.length = 0;
  for (let dq = -range; dq <= range; dq += 1) {
    const minDr = Math.max(-range, -dq - range);
    const maxDr = Math.min(range, -dq + range);
    for (let dr = minDr; dr <= maxDr; dr += 1) {
      out.push([centerQ + dq, centerR + dr]);
    }
  }
  return out;
}
