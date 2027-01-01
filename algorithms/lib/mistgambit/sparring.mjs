// algorithms/lib/mistgambit/sparring.mjs
//
// 迷雾模式陪练算法族（评测 / 回归测试用，不注册进线上算法注册表）：
// 采用独立于 mistgambit 的轻量逐动作策略，只消费玩家视角投影，覆盖多种可观察风格，
// 用于验证候选算法对不同策略的鲁棒性：
//   assault 激进进攻 / hq_raid 总部突袭 / cp_control 据点控制 / defense 防守反击 /
//   recon_raid 侦察骚扰 / heavy_push 重装推进 / multi_lane 多路并进 /
//   mixed 混合策略 / anti 反制（针对冒进/脆皮/攻城位）。
//
// 每个 decide 返回一个合法入队动作（null=提交计划）；所有候选按 planning.ts 的
// 结构校验生成（地形 BFS、形状瞄准、攻击次数、部署起点/平原/补给），不读取任何
// 隐藏单位/对手队列/观战信息。确定性排序使用座位局部坐标系，无 Math.random。

import {
  HEX_DIRS, hexDistance, coveredCells, reachableIdx, visionRadiusFor, seatFrame, hashString,
  geometryFor,
} from './core.mjs';

export const SPARRING_PROFILES = [
  'assault', 'hq_raid', 'cp_control', 'defense', 'recon_raid',
  'heavy_push', 'multi_lane', 'mixed', 'anti',
];

const PROFILE_WEIGHTS = {
  assault: { hqPush: 3.2, cpTake: 0.6, cpDefend: 0.3, hqDefend: 0.5, unitHunt: 1.0, info: 0.2, blind: 0.5, heal: 0.8, deploy: ['infantry', 'ranger', 'scout', 'heavy', 'support'] },
  hq_raid: { hqPush: 4.8, cpTake: 0.1, cpDefend: 0.1, hqDefend: 0.2, unitHunt: 0.4, info: 0.5, blind: 0.7, heal: 0.3, deploy: ['scout', 'infantry', 'ranger', 'heavy', 'support'] },
  cp_control: { hqPush: 0.6, cpTake: 4.0, cpDefend: 1.0, hqDefend: 0.8, unitHunt: 0.8, info: 0.7, blind: 0.4, heal: 0.7, deploy: ['scout', 'infantry', 'ranger', 'support', 'heavy'] },
  defense: { hqPush: 0.1, cpTake: 0.5, cpDefend: 1.6, hqDefend: 3.6, unitHunt: 1.3, info: 0.4, blind: 0.5, heal: 1.2, deploy: ['infantry', 'support', 'ranger', 'scout', 'heavy'] },
  recon_raid: { hqPush: 0.7, cpTake: 1.0, cpDefend: 0.4, hqDefend: 0.7, unitHunt: 1.6, info: 1.2, blind: 1.3, heal: 0.5, deploy: ['scout', 'ranger', 'infantry', 'support', 'heavy'] },
  heavy_push: { hqPush: 2.0, cpTake: 1.1, cpDefend: 0.8, hqDefend: 0.9, unitHunt: 1.2, info: 0.3, blind: 0.4, heal: 1.0, deploy: ['heavy', 'infantry', 'support', 'ranger', 'scout'] },
  multi_lane: { hqPush: 1.5, cpTake: 2.1, cpDefend: 1.0, hqDefend: 1.2, unitHunt: 0.9, info: 0.7, blind: 0.5, heal: 0.8, deploy: ['scout', 'infantry', 'ranger', 'support', 'heavy'] },
  mixed: { hqPush: 1.6, cpTake: 1.8, cpDefend: 0.9, hqDefend: 1.2, unitHunt: 1.1, info: 0.7, blind: 0.6, heal: 0.9, deploy: ['scout', 'infantry', 'ranger', 'heavy', 'support'] },
  anti: { hqPush: 0.9, cpTake: 2.0, cpDefend: 1.4, hqDefend: 2.5, unitHunt: 1.9, info: 0.9, blind: 0.8, heal: 1.1, deploy: ['ranger', 'infantry', 'support', 'scout', 'heavy'] },
};

function normalizeAction(action) {
  if (!action || typeof action !== 'object') return null;
  if (action.payload && typeof action.payload === 'object') return { type: action.type, payload: { ...action.payload } };
  switch (action.type) {
    case 'move': return { type: 'move', payload: { unitId: action.unitId, q: action.q, r: action.r } };
    case 'attack': return { type: 'attack', payload: { attackerId: action.attackerId, q: action.q, r: action.r } };
    case 'heal': return { type: 'heal', payload: { supportId: action.supportId, q: action.q, r: action.r } };
    case 'deploy': return { type: 'deploy', payload: { unitType: action.unitType, fromId: action.fromId, q: action.q, r: action.r } };
    case 'demolish': return { type: 'demolish', payload: { unitId: action.unitId, q: action.q, r: action.r } };
    case 'wait': return { type: 'wait', payload: {} };
    default: return null;
  }
}

function actionKey(action) {
  const p = action.payload ?? {};
  return `${action.type}|${p.unitId ?? p.attackerId ?? p.supportId ?? p.unitType ?? ''}|${p.q ?? ''},${p.r ?? ''}`;
}

function unitSpec(view, type) {
  return view.config?.units?.[type] ?? {};
}

function validSightings(view, owner) {
  const fog = view.fog;
  if (!fog || fog.revealed === true) return [];
  const round = view.turn?.roundNumber ?? 1;
  const raw = Array.isArray(fog.lastSeen) ? fog.lastSeen : Object.values(fog.lastSeen?.[owner] ?? {});
  return raw.filter(s => s && s.owner !== owner && Number.isFinite(s.q) && Number.isFinite(s.r)
    && (s.hp ?? 1) > 0 && (s.seenRound ?? round) >= round - 1);
}

export function createSparringAlgorithm(profile) {
  if (!SPARRING_PROFILES.includes(profile)) {
    throw new Error(`未知陪练画像: ${profile}（可选 ${SPARRING_PROFILES.join(', ')}）`);
  }
  const baseWeights = PROFILE_WEIGHTS[profile];
  return {
    name: `sparring-${profile}`,
    description: `迷雔陪练画像：${profile}`,
    async decide(game, _utils, ctx) {
      const owner = ctx?.owner;
      if (!owner || game?.config?.mode !== 'fog') return null;
      if (game.phase !== 'active') return null;
      if (game.players?.[owner]?.status !== 'active') return null;
      if (!game.plan || (game.plan.committed ?? []).includes(owner)) return null;
      const limit = game.config?.balance?.actionsPerTurn ?? 5;
      const rawQueue = game.plan.queues?.[owner] ?? game.plan.myQueue ?? [];
      if (rawQueue.length >= limit) return null;
      const queue = rawQueue.map(normalizeAction).filter(Boolean);
      const cells = game.cells ?? [];
      if (cells.length === 0) return null;

      // 与引擎同口径的地图几何（缓存复用）
      const geometry = geometryFor(game);
      const terrain = Array.from(geometry.terrain, code => code === 2 ? 'blocker' : code === 1 ? 'water' : 'plain');
      const qArr = geometry.q;
      const rArr = geometry.r;
      const idxOf = pos => geometry.idxOf(pos);
      const posOf = idx => ({ q: qArr[idx], r: rArr[idx] });
      const specOf = type => unitSpec(game, type);
      const ownUnits = (game.units ?? []).filter(u => u && u.alive !== false && u.owner === owner && (u.hp ?? 1) > 0);
      const visibleEnemies = (game.units ?? []).filter(u => u && u.alive !== false && u.owner !== owner && (u.hp ?? 1) > 0);
      const hqs = Object.entries(game.headquarters ?? {})
        .filter(([, hq]) => hq && hq.alive !== false && (hq.hp ?? 0) > 0)
        .map(([key, hq]) => ({ ...hq, owner: hq.owner ?? key, idx: idxOf(hq) }));
      const ownHq = hqs.find(hq => hq.owner === owner) ?? null;
      const enemyHqs = hqs.filter(hq => hq.owner !== owner);
      const cps = (game.controlPoints ?? []).map(cp => ({ ...cp, idx: idxOf(cp) })).filter(cp => cp.idx >= 0);
      const ownUnitsById = new Map(ownUnits.map(u => [u.id, u]));
      const frame = seatFrame(geometry, ownHq, ownUnits);

      // 投影：队列前缀（移动/部署/攻击次数/爆破/花费）
      const pos = new Map();
      for (const unit of ownUnits) pos.set(unit.id, idxOf(unit));
      const attackCounts = new Map();
      const deployed = [];
      const claimed = new Set();
      let deploySpend = 0;
      const terrainOverride = new Map();
      const terrainAt = idx => terrainOverride.has(idx) ? 'plain' : terrain[idx];
      const discountFor = fromId => {
        const cp = cps.find(point => point.id === fromId && point.owner === owner);
        return cp ? (game.config?.balance?.controlPointTypes?.[cp.kind]?.deployDiscount ?? 0) : 0;
      };
      for (const action of queue) {
        const p = action.payload ?? {};
        if (action.type === 'move' && p.unitId) {
          const idx = idxOf({ q: p.q, r: p.r });
          if (idx >= 0) pos.set(p.unitId, idx);
        } else if (action.type === 'attack' && p.attackerId) {
          attackCounts.set(p.attackerId, (attackCounts.get(p.attackerId) ?? 0) + 1);
        } else if (action.type === 'deploy' && p.unitType) {
          const spec = specOf(p.unitType);
          const cost = Math.max(0, (spec.cost ?? 0) - Math.min(spec.cost ?? 0, discountFor(p.fromId)));
          deploySpend += cost;
          const idx = idxOf({ q: p.q, r: p.r });
          if (idx >= 0) deployed.push({ type: p.unitType, idx, canCapture: spec.canCapture ?? false });
          if (idx >= 0) claimed.add(idx);
        } else if (action.type === 'demolish') {
          const idx = idxOf({ q: p.q, r: p.r });
          if (idx >= 0) terrainOverride.set(idx, true);
        }
      }
      const ownOccupied = new Set();
      for (const idx of pos.values()) if (idx >= 0) ownOccupied.add(idx);
      for (const d of deployed) ownOccupied.add(d.idx);
      const hqCells = new Set(hqs.map(hq => hq.idx));

      // 画像权重（mixed 按轮次/座位/地图哈希微扰）
      const weights = { ...baseWeights };
      if (profile === 'mixed') {
        const h = hashString(`${game.mapId ?? ''}|${owner}|${game.turn?.roundNumber ?? 1}`);
        const tweak = (value, salt) => value * (0.7 + ((h >> salt) % 100) / 160);
        weights.hqPush = tweak(weights.hqPush, 0);
        weights.cpTake = tweak(weights.cpTake, 3);
        weights.unitHunt = tweak(weights.unitHunt, 6);
        weights.hqDefend = tweak(weights.hqDefend, 9);
      }
      const deployOrder = weights.deploy;
      const visitedDist = new Map();
      const distFrom = idx => {
        if (idx < 0) return null;
        let dist = visitedDist.get(idx);
        if (dist) return dist;
        dist = new Int16Array(cells.length).fill(-1);
        dist[idx] = 0;
        const queueIdx = [idx];
        for (let head = 0; head < queueIdx.length; head++) {
          const cur = queueIdx[head];
          const base = dist[cur];
          for (const d of HEX_DIRS) {
            const next = idxOf({ q: qArr[cur] + d.q, r: rArr[cur] + d.r });
            if (next < 0 || dist[next] !== -1) continue;
            if (terrainAt(next) !== 'plain') continue;
            dist[next] = base + 1;
            queueIdx.push(next);
          }
        }
        visitedDist.set(idx, dist);
        return dist;
      };
      const distance = (a, b) => {
        if (a < 0 || b < 0) return -1;
        return distFrom(a)[b];
      };
      const cpSpec = cp => game.config?.balance?.controlPointTypes?.[cp.kind] ?? null;
      const cpValue = cp => {
        const spec = cpSpec(cp);
        return 1 + Math.min(1, (spec?.income ?? 0) / 8) * 0.5
          + ((spec?.deployDiscount ?? 0) / 8) * 0.35 + ((spec?.repairAmount ?? 0) / 10) * 0.25;
      };
      const sightings = validSightings(game, owner);
      const round = game.turn?.roundNumber ?? 1;
      const apLeft = limit - queue.length;
      const attackLimit = game.config?.balance?.attacksPerUnit ?? 1;
      const suppliesLeft = (game.resources?.[owner]?.supplies ?? 0) - deploySpend;
      const ownScoreValue = unit => (specOf(unit.type).cost ?? 55) * 0.5 + 20;

      // 简单暴露/威胁估计（只看可见敌军与残影）
      const threatAt = idx => {
        let risk = 0;
        for (const enemy of visibleEnemies) {
          const spec = specOf(enemy.type);
          const reach = (enemy.moveRange ?? spec.moveRange ?? 2) + (enemy.attackRange ?? spec.attackRange ?? 1);
          const d = distance(idx, idxOf(enemy));
          if (d >= 0 && d <= reach) risk += 1.2;
        }
        for (const sighting of sightings) {
          const d = distance(idx, idxOf(sighting));
          if (d >= 0 && d <= 3) risk += 0.35;
        }
        return risk;
      };
      const objectiveMoveScore = (unit, fromIdx, toIdx, unitCanCapture) => {
        const spec = specOf(unit.type);
        const attackRange = unit.attackRange ?? spec.attackRange ?? 0;
        const moveRange = Math.max(1, unit.moveRange ?? spec.moveRange ?? 1);
        let score = 0;
        // 推进敌方总部
        for (const hq of enemyHqs) {
          const dist = distFrom(hq.idx);
          const before = dist[fromIdx];
          const after = dist[toIdx];
          if (before >= 0 && after >= 0) {
            score += (before - after) * 15 * weights.hqPush;
          }
          if (attackRange > 0) {
            const dBefore = hexDistance(posOf(fromIdx), posOf(hq.idx));
            const dAfter = hexDistance(posOf(toIdx), posOf(hq.idx));
            if (dAfter <= attackRange && dBefore > attackRange) score += 42 * weights.hqPush;
            else if (dAfter < dBefore) score += 4 * weights.hqPush;
          }
        }
        // 据点
        for (const cp of cps) {
          const dist = distFrom(cp.idx);
          const before = dist[fromIdx];
          const after = dist[toIdx];
          if (cp.owner !== owner) {
            if (unitCanCapture) {
              if (toIdx === cp.idx) score += 95 * cpValue(cp) * weights.cpTake;
              if (before >= 0 && after >= 0) score += (before - after) * 11 * cpValue(cp) * weights.cpTake;
            } else if (attackRange > 0) {
              const dNow = hexDistance(posOf(fromIdx), posOf(cp.idx));
              const dNext = hexDistance(posOf(toIdx), posOf(cp.idx));
              if (dNext <= attackRange && dNow > attackRange) score += 18 * weights.cpTake;
              else score += (dNow - dNext) * 2 * weights.cpTake;
            }
          } else {
            if (before >= 0 && after >= 0) score += (before - after) * 8 * cpValue(cp) * weights.cpDefend;
            if (toIdx === cp.idx) score += 22 * cpValue(cp) * weights.cpDefend;
          }
        }
        // 自家总部防守
        if (ownHq && ownHq.idx >= 0) {
          const dist = distFrom(ownHq.idx);
          const before = dist[fromIdx];
          const after = dist[toIdx];
          if (before >= 0 && after >= 0) {
            score += (before - after) * 10 * weights.hqDefend;
          }
          if (after >= 0 && after <= 2) score += 16 * weights.hqDefend;
          // 威胁在附近时回防更重要
          let threatNear = 0;
          for (const enemy of visibleEnemies) {
            const d = distance(idxOf(enemy), ownHq.idx);
            if (d >= 0 && d <= 7) threatNear++;
          }
          if (threatNear > 0 && after >= 0) {
            score += (before - after) * 12 * weights.hqDefend * Math.min(3, threatNear);
            if (after <= 2) score += 22 * weights.hqDefend * Math.min(3, threatNear);
          }
        }
        // 追猎可见敌军
        if (attackRange > 0) {
          for (const enemy of visibleEnemies) {
            const dist = distFrom(idxOf(enemy));
            const before = dist[fromIdx];
            const after = dist[toIdx];
            const dNow = hexDistance(posOf(fromIdx), posOf(enemy));
            const dNext = hexDistance(posOf(toIdx), posOf(enemy));
            if (dNext <= attackRange && dNow > attackRange) score += 35 * weights.unitHunt;
            else if (before >= 0 && after >= 0) score += (before - after) * 4 * weights.unitHunt;
          }
        }
        // 侦察信息
        const visRadius = visionRadiusFor(game.config, unit.type);
        if (visRadius > 0) {
          let unseen = 0;
          const visibleSet = new Set(game.fog?.visibleCells ?? []);
          const toPos = posOf(toIdx);
          for (let i = 0; i < cells.length; i++) {
            const d = Math.max(Math.abs(qArr[i] - toPos.q), Math.abs(rArr[i] - toPos.r),
              Math.abs(qArr[i] + rArr[i] - toPos.q - toPos.r));
            if (d <= visRadius && !visibleSet.has(`${qArr[i]},${rArr[i]}`)) unseen++;
          }
          score += unseen * 0.35 * weights.info * (unit.type === 'scout' ? 2 : 1);
        }
        // 维修点/补给偏好（低血回维修）
        if ((unit.hp ?? 1) <= (unit.maxHp ?? 1) * 0.55) {
          for (const cp of cps) {
            if (cp.owner !== owner || !(cpSpec(cp)?.repairAmount > 0)) continue;
            const dist = distFrom(cp.idx);
            if (dist[fromIdx] >= 0 && dist[toIdx] >= 0) score += (dist[fromIdx] - dist[toIdx]) * 7;
            if (dist[toIdx] >= 0 && dist[toIdx] <= 1) score += 16;
          }
        }
        // 支援跟随伤员
        if (unit.type === 'support') {
          for (const ally of ownUnits) {
            if (ally.id === unit.id) continue;
            const allyHp = ally.hp ?? 0;
            if (allyHp >= (ally.maxHp ?? 1)) continue;
            const allyIdx = pos.get(ally.id) ?? idxOf(ally);
            const dBefore = distance(fromIdx, allyIdx);
            const dAfter = distance(toIdx, allyIdx);
            if (dBefore >= 0 && dAfter >= 0) score += (dBefore - dAfter) * 8;
            if (dAfter >= 0 && dAfter <= 2) score += 12;
          }
        }
        // 暴露惩罚
        score -= threatAt(toIdx) * (unit.type === 'scout' ? 9 : unit.type === 'support' ? 11 : unit.type === 'ranger' ? 10 : unit.type === 'heavy' ? 5 : 7);
        return score;
      };

      const candidates = [];
      const add = (action, score, tieIdx, unitOrder = 0) => {
        if (!Number.isFinite(score)) return;
        candidates.push({
          action, score,
          tie: [frame.dot[tieIdx] ?? 0, -(frame.cross[tieIdx] ?? 0), -unitOrder, actionKey(action)],
        });
      };

      // 1) 移动
      let unitIndex = 0;
      for (const unit of ownUnits) {
        unitIndex++;
        const fromIdx = pos.get(unit.id) ?? idxOf(unit);
        if (fromIdx < 0) continue;
        const spec = specOf(unit.type);
        const moveRange = unit.moveRange ?? spec.moveRange ?? 0;
        if (!(moveRange > 0)) continue;
        const reach = reachableIdx(geometry, { terrainOverride: terrainOverride.size ? terrainOverride : null }, fromIdx, moveRange);
        const canCapture = unit.canCapture ?? spec.canCapture ?? false;
        for (const toIdx of reach) {
          if (ownOccupied.has(toIdx) || hqCells.has(toIdx)) continue;
          if (visibleEnemies.some(enemy => idxOf(enemy) === toIdx)) continue;
          const score = objectiveMoveScore(unit, fromIdx, toIdx, canCapture);
          if (score <= 0.5) continue;
          add({
            type: 'move',
            payload: { unitId: unit.id, q: qArr[toIdx], r: rArr[toIdx] },
          }, score, toIdx, unitIndex);
        }
      }

      // 2) 攻击（可见敌军 / 敌方总部 / 有效残影盲射）
      unitIndex = 0;
      const targetCells = new Map();
      for (const enemy of visibleEnemies) {
        const idx = idxOf(enemy);
        if (idx >= 0) targetCells.set(idx, { kind: 'unit', entity: enemy });
      }
      for (const hq of enemyHqs) {
        if (hq.idx >= 0) targetCells.set(hq.idx, { kind: 'headquarters', entity: hq });
      }
      for (const sighting of sightings) {
        const idx = idxOf(sighting);
        if (idx >= 0 && !targetCells.has(idx) && !ownOccupied.has(idx) && !hqCells.has(idx)) {
          targetCells.set(idx, { kind: 'sighting', entity: sighting });
        }
      }
      for (const unit of ownUnits) {
        unitIndex++;
        const used = attackCounts.get(unit.id) ?? 0;
        if (used >= attackLimit) continue;
        const spec = specOf(unit.type);
        const range = unit.attackRange ?? spec.attackRange ?? 0;
        if (!(range > 0)) continue;
        const fromIdx = pos.get(unit.id) ?? idxOf(unit);
        if (fromIdx < 0) continue;
        const fromPos = posOf(fromIdx);
        for (const [targetIdx, target] of targetCells) {
          const targetPos = posOf(targetIdx);
          const aim = coveredCells({ idxOf, q: qArr, r: rArr }, fromPos, spec, 'attackShape', targetPos, range);
          if (!aim) continue;
          let score = 0;
          for (const cell of aim.cells) {
            const idx = idxOf(cell);
            if (idx < 0) continue;
            const enemy = visibleEnemies.find(u => idxOf(u) === idx);
            if (enemy) {
              const eSpec = specOf(enemy.type);
              const dmg = Math.min(enemy.hp, Math.max(game.config?.balance?.minimumDamage ?? 1,
                (unit.attack ?? spec.attack ?? 0) - (enemy.defense ?? eSpec.defense ?? 0)));
              const value = dmg * ((eSpec.cost ?? 50) / 45) + (dmg >= enemy.hp ? 40 + (eSpec.cost ?? 50) * 0.4 : 0);
              score += value * weights.unitHunt;
              if (spec.attackLock && idx === targetIdx) score += 6;
            }
            const hq = enemyHqs.find(h => h.idx === idx);
            if (hq) {
              const dmg = Math.min(hq.hp, Math.max(game.config?.balance?.minimumDamage ?? 1,
                (unit.attack ?? spec.attack ?? 0) - (hq.defense ?? 0)));
              score += dmg * 2.0 * weights.hqPush + (dmg >= hq.hp ? 180 * weights.hqPush : 0);
            }
            if (!enemy && !hq) {
              const sighting = sightings.find(s => idxOf(s) === idx);
              if (sighting) {
                const eSpec = specOf(sighting.type);
                const dmg = Math.max(game.config?.balance?.minimumDamage ?? 1,
                  (unit.attack ?? spec.attack ?? 0) - (eSpec.defense ?? 5));
                score += dmg * 0.5 * weights.blind * (sighting.seenRound >= round - 1 ? 1 : 0.4);
              }
            }
          }
          if (score <= 1) continue;
          add({
            type: 'attack',
            payload: { attackerId: unit.id, q: targetPos.q, r: targetPos.r },
          }, score, targetIdx, unitIndex);
        }
      }

      // 3) 治疗
      for (const support of ownUnits) {
        if (support.type !== 'support') continue;
        const spec = specOf(support.type);
        if (!((support.healPower ?? spec.healPower ?? 0) > 0)) continue;
        const range = spec.healRange ?? support.attackRange ?? 0;
        if (!(range > 0)) continue;
        const fromIdx = pos.get(support.id) ?? idxOf(support);
        if (fromIdx < 0) continue;
        const fromPos = posOf(fromIdx);
        const wounded = ownUnits.filter(u => u.id !== support.id && (u.hp ?? 0) < (u.maxHp ?? 1));
        for (const ally of wounded) {
          const allyIdx = pos.get(ally.id) ?? idxOf(ally);
          if (allyIdx < 0) continue;
          const aimCells = spec.healShape?.type === 'arc'
            ? HEX_DIRS.map(d => ({ q: fromPos.q + d.q, r: fromPos.r + d.r }))
            : [posOf(allyIdx)];
          for (const cell of aimCells) {
            const aim = coveredCells({ idxOf, q: qArr, r: rArr }, fromPos, spec, 'healShape', cell, range);
            if (!aim) continue;
            let healed = 0;
            for (const c of aim.cells) {
              const idx = idxOf(c);
              const target = ownUnits.find(u => (pos.get(u.id) ?? idxOf(u)) === idx && (u.hp ?? 0) < (u.maxHp ?? 1));
              if (!target) continue;
              const amount = Math.min(target.maxHp - target.hp, (support.healPower ?? spec.healPower ?? 0) + 3);
              healed += amount * ((specOf(target.type).cost ?? 50) / 50);
            }
            if (healed <= 0) continue;
            const cellIdx = idxOf(cell);
            add({
              type: 'heal',
              payload: { supportId: support.id, q: cell.q, r: cell.r },
            }, healed * 1.1 * weights.heal, cellIdx, 20);
          }
        }
      }

      // 4) 部署
      if (deployed.length < limit) {
        const origins = [];
        if (ownHq && ownHq.alive !== false && game.config?.balance?.deployFromHq !== false) origins.push({ id: ownHq.id, idx: ownHq.idx, discount: 0 });
        for (const cp of cps) {
          if (cp.owner !== owner) continue;
          if (cpSpec(cp)?.canDeploy === false) continue;
          origins.push({ id: cp.id, idx: cp.idx, discount: cpSpec(cp)?.deployDiscount ?? 0 });
        }
        const totalOwn = ownUnits.length + deployed.length;
        for (const origin of origins) {
          if (origin.idx < 0) continue;
          for (const d of HEX_DIRS) {
            const toIdx = idxOf({ q: qArr[origin.idx] + d.q, r: rArr[origin.idx] + d.r });
            if (toIdx < 0) continue;
            if (terrainAt(toIdx) !== 'plain') continue;
            if (ownOccupied.has(toIdx) || hqCells.has(toIdx)) continue;
            if (visibleEnemies.some(enemy => idxOf(enemy) === toIdx)) continue;
            for (let ti = 0; ti < deployOrder.length; ti++) {
              const type = deployOrder[ti];
              const spec = specOf(type);
              if (!spec || spec.cost === undefined) continue;
              const cost = Math.max(0, spec.cost - Math.min(spec.cost, origin.discount ?? 0));
              if (cost > suppliesLeft) continue;
              const roleBonus = (deployOrder.length - ti) * 8;
              const needBonus = totalOwn < 4 ? 25 : totalOwn < 6 ? 8 : 0;
              const toPos = posOf(toIdx);
              let positionScore = 0;
              for (const hq of enemyHqs) {
                const d = hexDistance(toPos, posOf(hq.idx));
                positionScore += Math.max(0, 12 - d) * 2.5 * weights.hqPush;
              }
              for (const cp of cps) {
                if (cp.owner === owner) continue;
                const d = hexDistance(toPos, posOf(cp.idx));
                positionScore += Math.max(0, 8 - d) * 2.5 * weights.cpTake;
              }
              if (ownHq && ownHq.idx >= 0) {
                const d = hexDistance(toPos, posOf(ownHq.idx));
                positionScore += Math.max(0, 4 - d) * 4 * weights.hqDefend;
              }
              const score = roleBonus + needBonus + positionScore - cost * 0.12 - threatAt(toIdx) * 3;
              if (score <= 4) continue;
              add({
                type: 'deploy',
                payload: { unitType: type, fromId: origin.id, q: toPos.q, r: toPos.r },
              }, score, toIdx, 30 + ti);
            }
          }
        }
      }

      if (candidates.length === 0) return null;
      let best = null;
      for (const cand of candidates) {
        if (!best) { best = cand; continue; }
        if (cand.score !== best.score) { if (cand.score > best.score) best = cand; continue; }
        let better = false;
        for (let i = 0; i < cand.tie.length; i++) {
          if (cand.tie[i] === best.tie[i]) continue;
          better = cand.tie[i] > best.tie[i];
          break;
        }
        if (better) best = cand;
      }
      if (!best) return null;
      return best.action;
    },
  };
}

export default { createSparringAlgorithm, SPARRING_PROFILES };
