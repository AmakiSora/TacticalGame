// script/lib/fog-opponents.mjs
//
// 迷雾模式多样化对手库（离线测试/竞技场专用，不进注册表、不参与线上大厅）。
// 所有对手只读取服务端投影后的玩家视角 game 与 ctx.owner（与真实玩家一致），
// 不使用任何隐藏单位、对手队列、rngState 或全量接口。
//
// 用于 TacticalGame 迷雾 AI 测试矩阵中的非基线对手：
// - 激进进攻 aggro-hq、HQ 突袭 hq-sniper
// - 据点控制 objective、防守反击 turtle-counter
// - 侦察骚扰 recon-harass、重装推进 heavy-roll
// - 多路混合 multi-lane、针对性反制 adaptive-counter（反蹲点偷家 / 反残影盲射无规则走位 / 分散防 AoE）

const DIRS = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
  { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
];
const key = p => `${p.q},${p.r}`;
const dist = (a, b) => Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r));

export const ARCHETYPES = {
  'aggro-hq': {
    label: '激进进攻',
    build: { scout: 0.8, infantry: 1.6, ranger: 1.2, heavy: 0.6, support: 0.3 },
    cpWeight: 0.7, hqWeight: 2.2, attackBias: 1.35, blindFireBias: 0.8, riskAversion: 0.45,
    healBias: 0.7, demolishBias: 0.3, spreadBias: 0, flankBias: 0.15, kiteBias: 0.3, defenseBias: 0.4,
  },
  'hq-sniper': {
    label: 'HQ 突袭',
    build: { scout: 1.0, infantry: 0.6, ranger: 2.2, heavy: 0.4, support: 0.5 },
    cpWeight: 0.5, hqWeight: 3.2, attackBias: 1.15, blindFireBias: 0.7, riskAversion: 0.85,
    healBias: 0.9, demolishBias: 0.4, spreadBias: 0.2, flankBias: 0.8, kiteBias: 1.4, defenseBias: 0.3,
  },
  objective: {
    label: '据点控制',
    build: { scout: 1.0, infantry: 1.9, ranger: 1.1, heavy: 0.9, support: 0.8 },
    cpWeight: 2.8, hqWeight: 0.7, attackBias: 1.0, blindFireBias: 0.6, riskAversion: 0.8,
    healBias: 1.0, demolishBias: 0.2, spreadBias: 0.15, flankBias: 0.1, kiteBias: 0.8, defenseBias: 0.7,
  },
  'turtle-counter': {
    label: '防守反击',
    build: { scout: 0.6, infantry: 1.2, ranger: 1.6, heavy: 1.5, support: 1.2 },
    cpWeight: 1.2, hqWeight: 0.35, attackBias: 1.1, blindFireBias: 0.5, riskAversion: 1.25,
    healBias: 1.3, demolishBias: 0.0, spreadBias: 0.1, flankBias: 0, kiteBias: 1.2, defenseBias: 2.8,
  },
  'recon-harass': {
    label: '侦察游击',
    build: { scout: 2.8, infantry: 1.1, ranger: 1.0, heavy: 0.3, support: 0.4 },
    cpWeight: 1.5, hqWeight: 0.6, attackBias: 0.9, blindFireBias: 2.2, riskAversion: 1.05,
    healBias: 0.8, demolishBias: 0.0, spreadBias: 0.5, flankBias: 0.9, kiteBias: 2.0, defenseBias: 0.5,
  },
  'heavy-roll': {
    label: '重装推进',
    build: { scout: 0.4, infantry: 1.0, ranger: 0.6, heavy: 2.8, support: 1.4 },
    cpWeight: 1.6, hqWeight: 1.3, attackBias: 1.2, blindFireBias: 0.7, riskAversion: 0.55,
    healBias: 1.5, demolishBias: 2.5, spreadBias: -0.4, flankBias: 0, kiteBias: 0.2, defenseBias: 0.6,
  },
  'multi-lane': {
    label: '多路混合',
    build: { scout: 1.2, infantry: 1.5, ranger: 1.3, heavy: 0.9, support: 0.7 },
    cpWeight: 1.6, hqWeight: 1.2, attackBias: 1.1, blindFireBias: 0.9, riskAversion: 0.85,
    healBias: 1.0, demolishBias: 0.3, spreadBias: 0.3, flankBias: 0.7, kiteBias: 1.0, defenseBias: 0.8,
  },
  'adaptive-counter': {
    label: '针对性反制',
    build: { scout: 1.3, infantry: 1.5, ranger: 1.6, heavy: 0.8, support: 0.9 },
    cpWeight: 1.5, hqWeight: 1.7, attackBias: 1.2, blindFireBias: 0.5, riskAversion: 0.9,
    healBias: 1.1, demolishBias: 0.3, spreadBias: 1.8, flankBias: 1.5, kiteBias: 1.5, defenseBias: 0.9,
    erratic: true,
  },
};

const VISION_DEFAULTS = { scout: 4, ranger: 3, infantry: 2, support: 2, heavy: 1 };


function aimCover(from, spec, kind, target, range) {
  if (!Number.isFinite(target.q) || !Number.isFinite(target.r)) return null;
  const d = dist(from, target);
  if (d > range) return null;
  const shape = spec?.[kind];
  const type = shape?.type ?? 'single';
  if (type === 'single') {
    if (kind === 'attackShape' && d === 0) return null;
    return { type, dir: 0, cells: [{ q: target.q, r: target.r }] };
  }
  if (type === 'arc') {
    if (d !== 1) return null;
    const dir = DIRS.findIndex(dd => dd.q === target.q - from.q && dd.r === target.r - from.r);
    if (dir < 0) return null;
    return {
      type, dir,
      cells: [(dir + 5) % 6, dir, (dir + 1) % 6].map(i => ({ q: from.q + DIRS[i].q, r: from.r + DIRS[i].r })),
    };
  }
  const len = Math.min(shape.length ?? 2, range);
  const dq = target.q - from.q, dr = target.r - from.r;
  for (let dir = 0; dir < 6; dir++) {
    const dd = DIRS[dir];
    const k = dd.q !== 0 ? dq / dd.q : dr / dd.r;
    if (!Number.isInteger(k) || k < 1 || k > len) continue;
    if (dd.q * k !== dq || dd.r * k !== dr) continue;
    const cells = [];
    for (let s = 1; s <= len; s++) cells.push({ q: from.q + dd.q * s, r: from.r + dd.r * s });
    // 规范瞄准格：射线上第 1 格（合法且等价，减少同覆盖重复候选）
    return { type, dir, cells, canonicalAim: cells[0] };
  }
  return null;
}

function bfsReach(board, from, moveRange, extraPlain) {
  const startKey = key(from);
  const seen = new Set([startKey]);
  const distMap = new Map([[startKey, 0]]);
  const out = [];
  const q = [from];
  for (let i = 0; i < q.length; i++) {
    const cur = q[i];
    const d = distMap.get(key(cur));
    if (d >= moveRange) continue;
    for (const dd of DIRS) {
      const n = { q: cur.q + dd.q, r: cur.r + dd.r };
      const k = key(n);
      if (seen.has(k)) continue;
      seen.add(k);
      if (!board.inBounds(n)) continue;
      const t = extraPlain?.has(k) ? 'plain' : board.terrain.get(k);
      if (t !== 'plain') continue;
      distMap.set(k, d + 1);
      out.push(n);
      q.push(n);
    }
  }
  return out;
}

function buildBoard(game) {
  const cells = new Map();
  const terrain = new Map();
  for (const c of game.cells ?? []) {
    cells.set(key(c), c);
    terrain.set(key(c), c.terrain ?? 'plain');
  }
  for (const c of game.map?.terrainCells ?? []) {
    if (cells.has(key(c))) terrain.set(key(c), c.terrain);
  }
  const cellList = [...cells.values()].map(c => ({ q: c.q, r: c.r }));
  const mapCenter = cellList.reduce((acc, c) => ({ q: acc.q + c.q, r: acc.r + c.r }), { q: 0, r: 0 });
  mapCenter.q /= Math.max(1, cellList.length);
  mapCenter.r /= Math.max(1, cellList.length);
  const b = {
    cells, terrain, cellList,
    inBounds: p => cells.has(key(p)),
  };
  return { board: b, mapCenter };
}

/** 座位局部整数坐标系：内积/叉积用精确整数，旋转等变。 */
function makeFrame(ownHq, mapCenter) {
  const origin = ownHq ?? mapCenter;
  const oq = origin.q, or = origin.r;
  const aq = Math.round(mapCenter.q - oq), ar = Math.round(mapCenter.r - or);
  return p => {
    const dx = p.q - oq, dy = p.r - or;
    if (aq === 0 && ar === 0) return { i: -(dx * dx + dx * dy + dy * dy), w: 0 };
    const inner = 2 * dx * aq + 2 * dy * ar + dx * ar + dy * aq;
    const wedge = dx * ar - dy * aq;
    const norm = dx * dx + dx * dy + dy * dy;
    return { i: inner, w: wedge, n: norm };
  };
}

function sightingList(game, owner) {
  const fog = game.fog;
  if (!fog || fog.revealed) return [];
  const raw = Array.isArray(fog.lastSeen) ? fog.lastSeen : Object.values(fog.lastSeen?.[owner] ?? {});
  const round = game.turn?.roundNumber ?? 1;
  return raw.filter(s => s && s.owner !== owner && (s.hp ?? 1) > 0 && (s.seenRound ?? 0) >= round - 1);
}

function makeDecider(archetypeName, overrides = {}) {
  const W = { ...ARCHETYPES[archetypeName], ...overrides };
  const name = overrides.name ?? `arch:${archetypeName}`;

  async function decide(game, _utils, ctx) {
    const owner = ctx?.owner;
    if (!owner || game?.config?.mode !== 'fog' || game.phase !== 'active') return null;
    if (game.players?.[owner]?.status !== 'active') return null;
    if (!game.plan || (game.plan.committed ?? []).includes(owner)) return null;
    const queue = game.plan.myQueue ?? game.plan.queues?.[owner] ?? [];
    const apLimit = game.config.balance?.actionsPerTurn ?? 5;
    if (queue.length >= apLimit) return null;

    const { board, mapCenter } = buildBoard(game);
    if (board.cellList.length === 0) return null;
    const round = game.turn?.roundNumber ?? 1;
    const units = (game.units ?? []).filter(u => u.alive !== false);
    const own = units.filter(u => u.owner === owner);
    const visEnemies = units.filter(u => u.owner !== owner);
    const hqs = Object.entries(game.headquarters ?? {}).filter(([, h]) => h && h.alive !== false && (h.hp ?? 0) > 0);
    const ownHq = hqs.find(([id]) => id === owner)?.[1] ?? null;
    const enemyHqs = hqs.filter(([id]) => id !== owner).map(([, h]) => h);
    const cps = (game.controlPoints ?? []).filter(p => p && Number.isFinite(p.q));
    const sightings = sightingList(game, owner);
    const frame = makeFrame(ownHq, mapCenter);
    const specFor = t => game.config.units?.[t] ?? {};
    const attackLimit = game.config.balance?.attacksPerUnit ?? 1;
    const minDmg = game.config.balance?.minimumDamage ?? 1;

    // 队列投影
    const pos = new Map(own.map(u => [u.id, { q: u.q, r: u.r }]));
    const movesMade = new Map();
    const attacksUsed = new Map();
    const claimed = new Set();
    const extraPlain = new Set();
    let deploySpent = 0;
    const originMap = new Map();
    if (ownHq) originMap.set(ownHq.id, ownHq);
    for (const cp of cps) if (cp.owner === owner) originMap.set(cp.id, cp);
    for (const a of queue) {
      if (!a) continue;
      if (a.type === 'move' && a.unitId && Number.isFinite(a.q)) {
        pos.set(a.unitId, { q: a.q, r: a.r });
        movesMade.set(a.unitId, (movesMade.get(a.unitId) ?? 0) + 1);
        claimed.add(`${a.q},${a.r}`);
      } else if (a.type === 'deploy' && Number.isFinite(a.q)) {
        claimed.add(`${a.q},${a.r}`);
        const o = originMap.get(a.fromId);
        const discount = o && o.id !== ownHq?.id
          ? (game.config.balance?.controlPointTypes?.[o.kind]?.deployDiscount ?? 0) : 0;
        deploySpent += Math.max(0, (specFor(a.unitType).cost ?? 0) - Math.min(specFor(a.unitType).cost ?? 0, discount));
      } else if (a.type === 'attack' && a.attackerId) {
        attacksUsed.set(a.attackerId, (attacksUsed.get(a.attackerId) ?? 0) + 1);
      } else if (a.type === 'demolish' && Number.isFinite(a.q)) {
        extraPlain.add(`${a.q},${a.r}`);
      }
    }
    const remainingSupplies = (game.resources?.[owner]?.supplies ?? 0) - deploySpent;

    // 部署起点
    const deployOrigins = [];
    if (ownHq && game.config.balance?.deployFromHq !== false) deployOrigins.push(ownHq);
    for (const cp of cps) {
      if (cp.owner !== owner) continue;
      if (game.config.balance?.controlPointTypes?.[cp.kind]?.canDeploy === false) continue;
      deployOrigins.push(cp);
    }

    const visibleSet = new Set((game.fog?.visibleCells ?? []).map(s => String(s)));
    const knownDead = new Set();
    for (const e of game.events ?? []) {
      if (e.type === 'unit_death' && e.payload?.unitId) knownDead.add(e.payload.unitId);
    }
    const aliveSightings = sightings.filter(s => !knownDead.has(s.unitId));

    const projOwnAt = new Map();
    for (const u of own) {
      const p = pos.get(u.id);
      projOwnAt.set(key(p), u.id);
    }
    const hqAt = new Map(hqs.map(([, h]) => [key(h), h]));
    const visEnemyAt = new Map(visEnemies.map(u => [key(u), u]));

    // 可见敌军的形状感知威胁（从可达格开火）
    const threatCache = new Map();
    function threatAt(p) {
      const k = key(p);
      if (threatCache.has(k)) return threatCache.get(k);
      let t = 0;
      for (const e of visEnemies) {
        const esp = specFor(e.type);
        const er = e.attackRange ?? esp.attackRange ?? 1;
        const em = e.moveRange ?? esp.moveRange ?? 1;
        const d = dist(e, p);
        if (d > em + er) continue;
        // 检查是否存在可达站位能合法瞄准 p（形状感知）
        let canHit = false;
        const stands = d <= er ? [e] : bfsReach(board, e, em);
        for (const st of stands) {
          if (aimCover(st, esp, 'attackShape', p, er)) { canHit = true; break; }
        }
        if (canHit) t += Math.max(minDmg, (e.attack ?? esp.attack ?? 10) - (3)) / 10;
      }
      // 残影附近威胁折扣
      for (const s of aliveSightings) {
        if (dist(s, p) <= 4) t += 0.25 * W.riskAversion;
      }
      threatCache.set(k, t);
      return t;
    }

    // 估计从 from 打出的最佳射击期望分（供移动预置评分）
    function bestShotValue(unit, from) {
      const spec = specFor(unit.type);
      const range = unit.attackRange ?? spec.attackRange ?? 0;
      if (!(range > 0) || (attacksUsed.get(unit.id) ?? 0) >= attackLimit) return 0;
      const atk = unit.attack ?? spec.attack ?? 10;
      let best = 0;
      for (const h of enemyHqs) {
        const aim = aimCover(from, spec, 'attackShape', h, range);
        if (!aim) continue;
        const ed = Math.max(minDmg, atk - (h.defense ?? 6));
        const val = Math.min(h.hp ?? 200, ed) * 3.2 * W.hqWeight;
        if (val > best) best = val;
      }
      for (const e of visEnemies) {
        const aims = [e, ...DIRS.map(d => ({ q: e.q + d.q, r: e.r + d.r }))];
        for (const a of aims) {
          const aim = aimCover(from, spec, 'attackShape', a, range);
          if (!aim) continue;
          let val = 0;
          for (const c of aim.cells) {
            const occ = visEnemyAt.get(key(c));
            if (!occ) continue;
            const ed = Math.max(minDmg, atk - (occ.defense ?? 5));
            val += Math.min(occ.hp ?? 60, ed) * 2.4 + (ed >= (occ.hp ?? 0) ? 35 : 0);
          }
          if (val > best) best = val;
        }
      }
      return best;
    }

    // 预计算瞄准点：可见敌军、敌方 HQ、残影格、以及敌方 HQ 周边盲射格
    const sightingKeys = new Set(aliveSightings.map(s => key(s)));
    const candidates = [];

    // 1) 攻击候选
    for (const unit of own) {
      if (attacksUsed.get(unit.id) >= attackLimit) continue;
      const from = pos.get(unit.id) ?? unit;
      const spec = specFor(unit.type);
      const range = unit.attackRange ?? spec.attackRange ?? 0;
      if (!(range > 0)) continue;
      const seenAims = new Set();
      const tryAttack = (aimTarget, baseVal, tag) => {
        const aim = aimCover(from, spec, 'attackShape', aimTarget, range);
        if (!aim) return;
        const aimCell = aim.canonicalAim ?? aimTarget;
        if (!board.inBounds(aimCell)) return;
        const ck = `${aimCell.q},${aimCell.r}`;
        if (seenAims.has(ck)) return;
        seenAims.add(ck);
        let score = 0;
        if (tag === 'blind') {
          // 覆盖格上的信念命中概率近似：残影格高、邻近扩散格较低
          for (const c of aim.cells) {
            const cKey = key(c);
            if (visibleSet.has(cKey)) continue; // 当前可见格无人则不会盲射命中
            let pHere = 0;
            for (const s of aliveSightings) {
              const age = Math.max(0, round - 1 - (s.seenRound ?? round - 1));
              const d = dist(c, s);
              const moveR = specFor(s.type).moveRange ?? 2;
              if (d <= moveR * (1 + age)) {
                const centerP = 0.26 * Math.pow(0.62, age) / (1 + 0.35 * d);
                pHere += centerP * Math.max(0.3, (s.hp ?? 50) / (s.maxHp ?? 60));
              }
            }
            if (pHere > 0) {
              const expDmg = Math.max(minDmg, (unit.attack ?? spec.attack ?? 10) - 5);
              score += Math.min(1, pHere) * expDmg * 2.4 * W.blindFireBias;
            }
          }
          if (score <= 1) return;
        } else {
          const defBase = 6;
          const expDmg = Math.max(minDmg, (unit.attack ?? spec.attack ?? 10) - defBase);
          if (tag === 'hq') {
            const hq = aimTarget.ent;
            const pStay = 1;
            const dmg = Math.min(hq.hp ?? 200, expDmg);
            score = pStay * dmg * 3.2 * W.hqWeight * W.attackBias;
            if (expDmg >= (hq.hp ?? 0)) score += 8000; // 斩杀 HQ 直接淘汰
            if (hq.hp < 70) score += dmg * 1.5 * W.hqWeight;
          } else {
            // 统计覆盖格上所有可见敌军
            let hits = 0;
            for (const c of aim.cells) {
              const e = visEnemyAt.get(key(c));
              if (e) {
                hits++;
                const ed = Math.max(minDmg, (unit.attack ?? spec.attack ?? 10) - (e.defense ?? 5));
                const pHit = spec.attackLock ? 0.85 : 0.58;
                const valueScale = 0.8 + (e.cost ?? 50) / 110 + (e.type === 'ranger' || e.type === 'support' ? 0.25 : 0);
                let v = pHit * (Math.min(e.hp ?? 60, ed) * 2.4 * valueScale);
                if (ed >= (e.hp ?? 0)) v += pHit * (60 + (e.cost ?? 50) * 0.45) * valueScale;
                score += v;
              }
            }
            if (hits === 0) return;
            score *= W.attackBias;
            // 协同集火：同一单位残血时其他友军更容易收掉
            if (baseVal) score += baseVal;
          }
        }
        const tFrame = frame(aimTarget);
        candidates.push({
          action: { type: 'attack', payload: { attackerId: unit.id, q: aimCell.q, r: aimCell.r } },
          score: score + (tag === 'blind' ? 0 : 18),
          tie: tFrame, pos: aimCell, order: own.indexOf(unit),
        });
      };
      for (const h of enemyHqs) tryAttack({ ent: h, q: h.q, r: h.r, hq: true }, 0, 'hq');
      for (const e of visEnemies) {
        tryAttack(e, 0, 'unit');
        // line/arc 也可瞄准邻近覆盖格（arc 每个方向等价只需 6 方向邻格）
        if (aimCover(from, spec, 'attackShape', e, range)) continue;
        for (const dd of DIRS) {
          const n = { q: e.q + dd.q, r: e.r + dd.r };
          if (dist(from, n) <= range) tryAttack(n, 0, 'unit');
        }
      }
      if (!game.fog?.revealed) {
        for (const s of aliveSightings) {
          if (visEnemyAt.has(key(s)) || projOwnAt.has(key(s))) continue;
          tryAttack(s, 0, 'blind');
        }
      }
    }

    // 2) 治疗候选（arc 覆盖多伤员）
    for (const support of own) {
      if (support.type !== 'support') continue;
      const spec = specFor(support.type);
      const healRange = spec.healRange ?? support.attackRange ?? 1;
      const healPower = spec.healPower ?? support.healPower ?? 0;
      if (!(healPower > 0)) continue;
      const from = pos.get(support.id) ?? support;
      const aims = [{ q: from.q, r: from.r }, ...DIRS.map(d => ({ q: from.q + d.q, r: from.r + d.r }))];
      const seenAims = new Set();
      for (const a of aims) {
        const aim = aimCover(from, spec, 'healShape', a, healRange);
        if (!aim) continue;
        const aimCell = aim.canonicalAim ?? a;
        if (!board.inBounds(aimCell)) continue;
        const ck = key(aimCell);
        if (seenAims.has(ck)) continue;
        seenAims.add(ck);
        let heal = 0;
        for (const c of aim.cells) {
          for (const ally of own) {
            const p = pos.get(ally.id);
            if (p.q === c.q && p.r === c.r && ally.hp < ally.maxHp) {
              heal += Math.min(ally.maxHp - ally.hp, healPower + (game.config.balance?.healVarianceRange ?? 0) / 2);
            }
          }
        }
        if (heal <= 0) continue;
        candidates.push({
          action: { type: 'heal', payload: { supportId: support.id, q: aimCell.q, r: aimCell.r } },
          score: 22 + heal * 3.6 * W.healBias,
          tie: frame(aimCell), pos: aimCell, order: own.indexOf(support),
        });
      }
    }

    // 目标点（战略重心）：按 archetype 挑选
    function goalPointsFor(unit, unitIdx) {
      const goals = [];
      for (const cp of cps) {
        if (cp.owner !== owner && unit.canCapture) {
          const typeSpec = game.config.balance?.controlPointTypes?.[cp.kind] ?? {};
          const inc = typeSpec.income ?? 5;
          const priority = (cp.owner === null ? 1.15 : 1) * (10 + inc);
          goals.push({ p: cp, w: W.cpWeight * priority, kind: 'cp' });
        }
      }
      // 敌方 HQ：多路/侧翼按 unitIdx 分配不同 HQ（多人局）
      if (enemyHqs.length) {
        const sortedHq = [...enemyHqs].sort((a, b) => {
          const fa = frame(a), fb = frame(b);
          return (fb.i - fa.i) || (fa.w - fb.w);
        });
        const hq = sortedHq[(unitIdx + (W.flankBias > 0.5 ? 1 : 0)) % sortedHq.length];
        goals.push({ p: hq, w: W.hqWeight * (hq.hp < 120 ? 1.5 : 1) * 14, kind: 'hq' });
      }
      if (ownHq && W.defenseBias > 0.5) {
        // 威胁己方总部/己方据点的敌军吸引回防
        for (const e of visEnemies) {
          const dHq = ownHq ? dist(e, ownHq) : 99;
          if (dHq <= 7) goals.push({ p: e, w: W.defenseBias * 18 * (1 - dHq / 9), kind: 'defend' });
        }
      }
      return goals;
    }

    // 3) 移动候选（允许同单位多次移动；下一步可接攻击）
    for (let ui = 0; ui < own.length; ui++) {
      const unit = own[ui];
      const moveR = unit.moveRange ?? specFor(unit.type).moveRange ?? 0;
      if (!(moveR > 0)) continue;
      const from = pos.get(unit.id) ?? unit;
      const reach = bfsReach(board, from, moveR, extraPlain);
      const goals = goalPointsFor(unit, ui);
      const totalW = goals.reduce((s, g) => s + g.w, 0);
      const canStillAttack = (attacksUsed.get(unit.id) ?? 0) < attackLimit && (unit.attackRange ?? 0) > 0;
      // 站位价值：用于比较 to 与 from，避免贪心“每步都朝某目标挪一格”在点外来回踱步。
      const positionValue = p => {
        let v = 0;
        if (totalW > 0) {
          let weightedNegD = 0;
          for (const g of goals) weightedNegD += g.w * (-dist(p, g.p)) / totalW;
          v += weightedNegD * (unit.type === 'heavy' ? 3.4 : 2.8);
        }
        const cpHere = cps.find(cp => cp.q === p.q && cp.r === p.r);
        if (cpHere && unit.canCapture) {
          if (cpHere.owner !== owner) v += 26 * W.cpWeight;
          else v += 12 * W.cpWeight; // 守住己方点（轮末占领口径）
        }
        if (canStillAttack) v += Math.min(180, bestShotValue(unit, p)) * 0.42;
        const vRad = game.config.fog?.vision?.[unit.type] ?? VISION_DEFAULTS[unit.type] ?? 1;
        if (vRad > 0) {
          let unseen = 0;
          for (const cell of board.cellList) {
            if (dist(p, cell) <= vRad && !visibleSet.has(key(cell))) unseen++;
          }
          v += unseen * (unit.type === 'scout' ? 0.85 : 0.2);
        }
        if (W.kiteBias > 0 && visEnemies.length) {
          const nearest = Math.min(...visEnemies.map(e => dist(p, e)));
          const comfort = Math.min(3, (unit.attackRange ?? 1));
          if (nearest < comfort && unit.type !== 'heavy') v -= (comfort - nearest) * 12 * W.kiteBias;
        }
        if (W.spreadBias !== 0 && own.length > 1) {
          const mates = own.filter(m => m.id !== unit.id).map(m => pos.get(m.id));
          const nearestMate = Math.min(...mates.map(mp => dist(p, mp)));
          v += W.spreadBias > 0
            ? Math.min(nearestMate, 3) * 3 * W.spreadBias
            : -Math.abs(nearestMate - 2) * 3 * (-W.spreadBias);
        }
        const threat = threatAt(p);
        v -= threat * 4.2 * W.riskAversion * (unit.hp < unit.maxHp * 0.45 ? 1.6 : 1) * (unit.type === 'heavy' ? 0.5 : 1);
        if (unit.hp < unit.maxHp * 0.55) {
          const myRepair = cps.filter(cp => cp.owner === owner && (game.config.balance?.controlPointTypes?.[cp.kind]?.repairAmount ?? 0) > 0);
          if (myRepair.length) v -= Math.min(...myRepair.map(pt => dist(p, pt))) * 8;
        }
        return v;
      };

      const baseVal = positionValue(from);
      const movesAlready = movesMade.get(unit.id) ?? 0;
      for (const to of reach) {
        const tk = key(to);
        if (tk === key(from)) continue;
        if (projOwnAt.has(tk) || hqAt.has(tk) || visEnemyAt.has(tk) || claimed.has(tk)) continue;
        const onSighting = sightingKeys.has(tk);
        let score = positionValue(to) - baseVal;
        score -= 6 + movesAlready * 14; // 移动动作的机会成本 + 多动递减（防震荡）
        if (onSighting) score -= unit.type === 'scout' ? 4 : 16;
        if (W.erratic && ((round + ui) % 2 === 1)) score += 3.5;

        candidates.push({
          action: { type: 'move', payload: { unitId: unit.id, q: to.q, r: to.r } },
          score,
          tie: frame(to), pos: to, order: ui,
        });
      }

      // 爆破候选（重装专属）
      if (unit.type === 'heavy' && W.demolishBias > 0) {
        for (const dd of DIRS) {
          const bpos = { q: from.q + dd.q, r: from.r + dd.r };
          const bk = key(bpos);
          if (!board.inBounds(bpos) || board.terrain.get(bk) !== 'blocker' || extraPlain.has(bk)) continue;
          if (projOwnAt.has(bk) || hqAt.has(bk) || visEnemyAt.has(bk)) continue;
          // 只拆朝向目标方向的障碍
          let toward = false;
          for (const g of goals) if (dist(bpos, g.p) < dist(from, g.p)) toward = true;
          if (!toward) continue;
          candidates.push({
            action: { type: 'demolish', payload: { unitId: unit.id, q: bpos.q, r: bpos.r } },
            score: 12 * W.demolishBias,
            tie: frame(bpos), pos: bpos, order: ui,
          });
        }
      }
    }

    // 4) 部署候选（兵种组合按 build 权重与现有编成缺口）
    const typeCounts = {};
    for (const u of own) typeCounts[u.type] = (typeCounts[u.type] ?? 0) + 1;
    const woundedCount = own.filter(u => u.hp < u.maxHp * 0.85).length;
    for (const origin of deployOrigins) {
      const discount = origin.id === ownHq?.id ? 0 : (game.config.balance?.controlPointTypes?.[origin.kind]?.deployDiscount ?? 0);
      for (const [type, weight] of Object.entries(W.build)) {
        if (weight <= 0) continue;
        const spec = specFor(type);
        if (!spec || !Number.isFinite(spec.cost)) continue;
        const effWeight = type === 'support' && woundedCount === 0 ? weight * 0.25 : weight;
        const cost = Math.max(0, spec.cost - Math.min(spec.cost, discount));
        if (cost > remainingSupplies) continue;
        const shortage = 1 / (1 + (typeCounts[type] ?? 0) * (type === 'scout' && typeCounts[type] >= 2 ? 0.8 : 0.25));
        for (const dd of DIRS) {
          const p = { q: origin.q + dd.q, r: origin.r + dd.r };
          const pk = key(p);
          if (!board.inBounds(p)) continue;
          if ((extraPlain.has(pk) ? 'plain' : board.terrain.get(pk)) !== 'plain') continue;
          if (projOwnAt.has(pk) || hqAt.has(pk) || visEnemyAt.has(pk) || claimed.has(pk)) continue;
          if (sightingKeys.has(pk)) continue;
          let score = effWeight * 26 * shortage;
          // 前线部署点加分
          let nearestGoalD = 30;
          for (const h of enemyHqs) nearestGoalD = Math.min(nearestGoalD, dist(p, h));
          for (const cp of cps) if (cp.owner !== owner) nearestGoalD = Math.min(nearestGoalD, dist(p, cp));
          score += Math.max(0, 16 - nearestGoalD) * 1.4;
          if (origin.id !== ownHq?.id) score += 4; // 前线基地部署更快接敌
          score -= threatAt(p) * 5 * W.riskAversion;
          candidates.push({
            action: { type: 'deploy', payload: { unitType: type, fromId: origin.id, q: p.q, r: p.r } },
            score,
            tie: frame(p), pos: p, order: 100 + Object.keys(W.build).indexOf(type),
          });
        }
      }
    }

    candidates.push({
      action: { type: 'wait', payload: {} },
      score: -5,
      tie: { i: 0, w: 0 }, pos: { q: 0, r: 0 }, order: 9999,
    });

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.tie.i !== a.tie.i) return b.tie.i - a.tie.i;
      const an = a.tie.n ?? 0, bn = b.tie.n ?? 0;
      if (an !== bn) return an - bn;
      const aw = Math.abs(a.tie.w ?? 0), bw = Math.abs(b.tie.w ?? 0);
      if (aw !== bw) return aw - bw;
      if (a.tie.w !== b.tie.w) return a.tie.w - b.tie.w;
      return a.order - b.order;
    });
    return candidates[0]?.action ?? null;
  }

  return { name, description: W.label ?? name, decide };
}

const cache = new Map();
export function getArchetypeOpponent(name) {
  if (cache.has(name)) return cache.get(name);
  const bot = makeDecider(name);
  cache.set(name, bot);
  return bot;
}

export const ARCHETYPE_NAMES = Object.keys(ARCHETYPES);
