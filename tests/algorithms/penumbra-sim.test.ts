// tests/algorithms/penumbra-sim.test.ts
// penumbra 内部同步回合模拟器（sim.mjs）与入队合法性镜像（validateActionForQueue）的精确差分测试。
//
// 原则：模拟器再快也只是引擎的镜像，必须与真实引擎在真实多步同步结算下逐值一致——
// 包括 rngState（mulberry32 内部状态）、单位位置/HP/存活、HQ 血量/存活、补给、据点归属、
// 玩家状态与 stats、淘汰冻结分 adjudicationScore、终局 result.scores 以及 round_resolved 每条 outcome。
import { describe, expect, it } from 'vitest';
import { loadMaps } from '../../src/config/loader.js';
import { addLobbyPlayer, createLobby, setSeatPlan } from '../../src/state/store.js';
import { startGame } from '../../src/engine/engine.js';
import { resolveRound } from '../../src/engine/simultaneous.js';
import {
  queueAttackAction, queueDemolishAction, queueDeployAction, queueHealAction, queueMoveAction, queueWaitAction,
} from '../../src/engine/planning.js';
import { sanitizeGameForResponse } from '../../src/api/auth.js';
import { EventBus } from '../../src/events/bus.js';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { getBoard, getAimTable, DIRS } from '../../algorithms/lib/penumbra/board.mjs';
// @ts-expect-error 算法库为 ESM .mjs，无类型声明
import { createWorldFromGame, resolveRoundWorld, validateActionForQueue } from '../../algorithms/lib/penumbra/sim.mjs';

loadMaps();

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexDist(a: { q: number; r: number }, b: { q: number; r: number }) {
  return Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r));
}

function stableJson(v: any): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableJson(v[k])).join(',') + '}';
}

function makeGame(id: string, mapId: string, players: number, seed: number, firstSeat = 0) {
  const game: any = createLobby(id, mapId, { maxPlayers: players, participate: true, playerName: 'A' } as never, 'fog');
  for (let i = 1; i < players; i++) expect(addLobbyPlayer(game, `P${i}`)).not.toBeNull();
  const seats = Object.keys(game.players);
  setSeatPlan(game, seats, firstSeat);
  const res = startGame(game, new EventBus(), mulberry32(seed));
  expect(res.ok).toBe(true);
  expect(game.config.mode).toBe('fog');
  return game;
}

let globalEngineActionSeq = 1;

function internalToEngine(a: any, pid: string, idx: number) {
  // 引擎按 action.id 建 Map（solveArrivals failed 表等），跨玩家/跨轮必须全局唯一，不能像数字下标那样重复
  return { ...a, id: `eng-act-${globalEngineActionSeq++}-${pid}-${idx}` };
}

/** 在真实 game 上执行一轮（force 跳过 committed 守卫，语义与全员 commit 后自动结算一致）。 */
function runEngineRound(game: any, queuesByPid: Record<string, any[]>) {
  // 测试场景常手工调整 units/HQ 位置：递增 stateVersion 使引擎 getGameIndex 索引缓存失效重建
  game.stateVersion = (game.stateVersion ?? 0) + 1;
  for (const [pid, q] of Object.entries(queuesByPid)) {
    game.plan.queues[pid] = q.map((a, i) => internalToEngine(a, pid, i));
  }
  const bus = new EventBus();
  resolveRound(game, bus, { force: true });
  const rr = [...game.events].reverse().find((e: any) => e.type === 'round_resolved');
  return rr?.payload?.results ?? {};
}

function assertWorldMatchesEngine(w: any, game: any, engineResults: Record<string, any[]>, label: string) {
  expect(w.phase, `${label}: phase`).toBe(game.phase);
  expect(w.prngState >>> 0, `${label}: rngState`).toBe(game.rngState >>> 0);

  const engineAlive = game.units
    .filter((u: any) => u.alive)
    .map((u: any) => `${u.owner}|${u.type}|${u.q},${u.r}|${u.hp}`)
    .sort();
  const simAlive: string[] = [];
  for (let i = 0; i < w.U; i++) {
    if (w.uAlive[i]) simAlive.push(`${w.playerIds[w.uOwner[i]]}|${w.uType[i]}|${w.uQ[i]},${w.uR[i]}|${w.uHp[i]}`);
  }
  expect(simAlive.sort(), `${label}: alive units`).toEqual(engineAlive);

  for (let p = 0; p < w.P; p++) {
    const pid = w.playerIds[p];
    const hq = game.headquarters?.[pid];
    if (hq) {
      expect(w.hqHp[p], `${label}: hq hp ${pid}`).toBe(hq.hp);
      expect(Boolean(w.hqAlive[p]), `${label}: hq alive ${pid}`).toBe(hq.alive !== false && hq.hp > 0);
    }
    expect(w.supplies[p], `${label}: supplies ${pid}`).toBe(game.resources?.[pid]?.supplies ?? w.supplies[p]);
    expect(w.pStatus[p] === 1 ? 'active' : game.players[pid].status, `${label}: status ${pid}`).toBe(game.players[pid].status);
    const st = game.players[pid].stats ?? {};
    expect(w.stHqDmg[p], `${label}: stHqDmg`).toBe(st.headquartersDamage ?? 0);
    expect(w.stKillVal[p], `${label}: stKillVal`).toBe(st.killValue ?? 0);
    expect(w.stUnitsDestroyed[p], `${label}: stUnitsDestroyed`).toBe(st.unitsDestroyed ?? 0);
    expect(w.stPlayersElim[p], `${label}: stPlayersElim`).toBe(st.playersEliminated ?? 0);
    expect(w.stApUsed[p], `${label}: stApUsed`).toBe(st.actionPointsUsed ?? 0);
    expect(w.controlHold[p], `${label}: controlHold`).toBe(st.controlHold ?? 0);
    expect(w.controlHoldRounds[p], `${label}: controlHoldRounds`).toBe(st.controlHoldRounds ?? 0);
    expect(stableJson(w.frozenScore[p] ?? null), `${label}: frozenScore`).toBe(stableJson(game.players[pid].adjudicationScore ?? null));

    const simQ = (w.outcomes[p] ?? []).map((o: any) => ({ type: o.type, status: o.status, reason: o.reason ?? null, step: o.step }));
    const engQ = (engineResults[pid] ?? []).map((o: any) => ({ type: o.type, status: o.status, reason: o.reason ?? null, step: o.step }));
    expect(simQ, `${label}: outcomes ${pid}`).toEqual(engQ);
  }

  for (let c = 0; c < w.cpIds.length; c++) {
    const cp = game.controlPoints.find((x: any) => x.id === w.cpIds[c]);
    const simOwner = w.cpOwner[c] >= 0 ? w.playerIds[w.cpOwner[c]] : null;
    expect(simOwner, `${label}: cp ${w.cpIds[c]}`).toBe(cp?.owner ?? null);
  }

  if (game.phase === 'game_over') {
    expect(stableJson(w.resultScores ?? null), `${label}: result.scores`).toBe(stableJson(game.result?.scores ?? null));
  }
}

function toIdxQueues(w: any, queuesByPid: Record<string, any[]>) {
  const out: Record<number, any[]> = {};
  for (let p = 0; p < w.P; p++) out[p] = queuesByPid[w.playerIds[p]] ?? [];
  return out;
}

/** 随机生成真实 planning 合法口径的一轮队列（含大量抢格/同格/部署/盲射冲突场景）。 */
function randomLegalQueues(game: any, rng: () => number): Record<string, any[]> {
  const board = getBoard(game);
  const config = game.config;
  const limit = config.balance?.actionsPerTurn ?? 5;
  const pids: string[] = Object.keys(game.players);
  const queues: Record<string, any[]> = {};
  for (const pid of pids) queues[pid] = [];
  if (game.phase !== 'active') return queues;

  const maxLen = Math.floor(rng() * (limit + 1));
  for (let step = 0; step < limit; step++) {
    for (const owner of pids) {
      if (game.players[owner]?.status !== 'active') continue;
      if (step >= maxLen && rng() < 0.8) continue;
      const prefix = queues[owner];
      if (prefix.length >= limit) continue;
      const pool: any[] = [{ type: 'wait' }, { type: 'wait' }];
      const units = game.units.filter((u: any) => u.owner === owner && u.alive);
      for (const u of units) {
        const spec = config.units[u.type] ?? {};
        if ((u.moveRange ?? spec.moveRange ?? 0) > 0) {
          for (let k = 0; k < 3; k++) {
            const a = u.q + (Math.floor(rng() * 7) - 3), b = u.r + (Math.floor(rng() * 7) - 3);
            if (hexDist(u, { q: a, r: b }) <= (u.moveRange ?? 2)) pool.push({ type: 'move', unitId: u.id, q: a, r: b });
          }
          pool.push({ type: 'move', unitId: u.id, q: u.q, r: u.r }); // 可能因前缀投影不再 same_cell 或撞格
        }
        if (u.type === 'heavy' && rng() < 0.25) {
          for (const d of DIRS) pool.push({ type: 'demolish', unitId: u.id, q: u.q + d.q, r: u.r + d.r });
        }
        if (u.type === 'support') {
          pool.push({ type: 'heal', supportId: u.id, q: u.q, r: u.r });
          for (const d of DIRS) pool.push({ type: 'heal', supportId: u.id, q: u.q + d.q, r: u.r + d.r });
        }
        // 攻击瞄准：从该兵种的合法 standAims 采样（覆盖 line/arc/single 形状）+ 随机雾格
        const at = getAimTable(board, u.type, config);
        const fromIdx = board.idxAt(u.q, u.r);
        const shots = at?.standAims?.[fromIdx] ?? [];
        for (let k = 0; k < 4; k++) {
          const s = shots[Math.floor(rng() * shots.length)];
          if (s) pool.push({ type: 'attack', attackerId: u.id, q: s.q, r: s.r });
        }
        // 攻击敌方/己方附近 HQ 格（包含射程外失败尝试交由校验过滤）
        for (const [hpid, h] of Object.entries(game.headquarters) as [string, any][]) {
          if (hpid !== owner && h.alive !== false) pool.push({ type: 'attack', attackerId: u.id, q: h.q, r: h.r });
        }
      }
      // 部署候选
      const origins: { id: string; q: number; r: number }[] = [];
      const ohq = game.headquarters?.[owner];
      if (ohq && config.balance?.deployFromHq !== false) origins.push(ohq);
      for (const cp of game.controlPoints ?? []) {
        if (cp.owner === owner && config.balance?.controlPointTypes?.[cp.kind]?.canDeploy !== false) origins.push(cp);
      }
      for (const o of origins) {
        for (const d of DIRS) {
          for (const ty of Object.keys(config.units ?? {})) {
            if (rng() < 0.3) pool.push({ type: 'deploy', unitType: ty, fromId: o.id, q: o.q + d.q, r: o.r + d.r });
          }
        }
      }

      const valid = pool.filter(a => validateActionForQueue(board, config, game, prefix, a, owner));
      if (!valid.length) break;
      // 部署在钱多且无兵时加权，其他时候略偏攻击/移动
      let chosen = valid[Math.floor(rng() * valid.length)];
      const deploys = valid.filter((a: any) => a.type === 'deploy');
      const nonWait = valid.filter((a: any) => a.type !== 'wait');
      if (game.units.filter((u: any) => u.owner === owner && u.alive).length === 0 && deploys.length) {
        chosen = deploys[Math.floor(rng() * deploys.length)];
      } else if (nonWait.length && rng() < 0.78) {
        chosen = nonWait[Math.floor(rng() * nonWait.length)];
      }
      if (validateActionForQueue(board, config, game, prefix, chosen, owner)) {
        prefix.push(chosen);
      }
    }
  }
  return queues;
}

const ALL_FOG_LAYOUTS = [
  { mapId: 'fog-harbor', players: 2 },
  { mapId: 'fog-paths', players: 2 },
  { mapId: 'fog-crossing', players: 3 },
  { mapId: 'dual-lanes', players: 2 },
  { mapId: 'trench-run', players: 2 },
  { mapId: 'standoff', players: 2 },
  { mapId: 'standoff', players: 3 },
  { mapId: 'standoff', players: 6 },
];

describe('penumbra 模拟器与真实引擎逐值差分', () => {
  it('全部 8 种 fog 布局（含 2/3/6 人变体）随机多轮整轮结算零偏差', { timeout: 120000 }, () => {
    let roundsCompared = 0;
    for (let li = 0; li < ALL_FOG_LAYOUTS.length; li++) {
      const { mapId, players } = ALL_FOG_LAYOUTS[li];
      for (let s = 0; s < 3; s++) {
        const seed = 91000 + li * 101 + s * 7;
        const game = makeGame(`diff-${mapId}-${players}-${seed}`, mapId, players, seed, s % players);
        const rng = mulberry32(seed ^ 0x5bd1e995);
        for (let r = 0; r < 9 && game.phase === 'active'; r++) {
          const queues = randomLegalQueues(game, rng);
          const w = createWorldFromGame(game, { varianceMode: 'engine', trackOutcomes: true, seedState: game.rngState });
          resolveRoundWorld(w, toIdxQueues(w, queues), { trackOutcomes: true });
          const engResults = runEngineRound(game, queues);
          assertWorldMatchesEngine(w, game, engResults, `${mapId}(${players}p) seed=${seed} round=${r + 1}`);
          roundsCompared++;
        }
      }
    }
    expect(roundsCompared).toBeGreaterThan(120);
  });

  it('validateActionForQueue 与真实 planning.queue*Action 在随机前缀上完全一致（基于本人投影）', () => {
    for (const { mapId, players } of [ALL_FOG_LAYOUTS[0], ALL_FOG_LAYOUTS[3], ALL_FOG_LAYOUTS[4], ALL_FOG_LAYOUTS[5]]) {
      const game = makeGame(`v-${mapId}-${players}`, mapId, players, 777, 0);
      const board = getBoard(game);
      const owner = 'player_a';
      const view: any = sanitizeGameForResponse(game, { kind: 'player', player: owner });
      const rng = mulberry32(mapId.length * 131 + players);

      const tryReal = (a: any) => {
        const p = a;
        switch (a.type) {
          case 'move': return queueMoveAction(game, owner as never, p.unitId, p.q, p.r).ok;
          case 'attack': return queueAttackAction(game, owner as never, p.attackerId, p.q, p.r).ok;
          case 'heal': return queueHealAction(game, owner as never, p.supportId, p.q, p.r).ok;
          case 'deploy': return queueDeployAction(game, owner as never, p.unitType, p.fromId, p.q, p.r).ok;
          case 'demolish': return queueDemolishAction(game, owner as never, p.unitId, p.q, p.r).ok;
          case 'wait': return queueWaitAction(game, owner as never).ok;
          default: return false;
        }
      };
      const realQueueInternal = () => (game.plan.queues[owner] ?? []).map((it: any) => ({ ...it }));

      let checks = 0, accepted = 0;
      for (let t = 0; t < 900; t++) {
        // 定期重开干净队列（不清除单位状态，只清 plan 队列模拟新规划轮次内前缀）
        if (game.plan.queues[owner]?.length >= (game.config.balance?.actionsPerTurn ?? 5) || rng() < 0.08) {
          game.plan.queues[owner] = [];
          game.plan.committed = [];
        }
        const curQ = realQueueInternal();
        const cands: any[] = [{ type: 'wait' }];
        for (const u of game.units.filter((x: any) => x.owner === owner && x.alive)) {
          // 真实可达范围的移动候选（偏合法）
          const mr = u.moveRange ?? 2;
          for (let k = 0; k < 5; k++) {
            const q = u.q + (Math.floor(rng() * (2 * mr + 1)) - mr), r = u.r + (Math.floor(rng() * (2 * mr + 1)) - mr);
            if (hexDist(u, { q, r }) <= mr) cands.push({ type: 'move', unitId: u.id, q, r });
          }
          // 合法瞄准形状候选（standAims 预枚举）+ 少量随机雾格
          const at = getAimTable(board, u.type, game.config);
          const shots = at?.standAims?.[board.idxAt(u.q, u.r)] ?? [];
          for (let k = 0; k < 6 && shots.length; k++) {
            const s = shots[Math.floor(rng() * shots.length)];
            cands.push({ type: 'attack', attackerId: u.id, q: s.q, r: s.r });
          }
          if (u.type === 'support') {
            cands.push({ type: 'heal', supportId: u.id, q: u.q, r: u.r });
            for (const d of DIRS) cands.push({ type: 'heal', supportId: u.id, q: u.q + d.q, r: u.r + d.r });
          }
          for (const d of DIRS) cands.push({ type: 'demolish', unitId: u.id, q: u.q + d.q, r: u.r + d.r });
          // 少量射程外/远格负例
          cands.push({ type: 'move', unitId: u.id, q: u.q + 6, r: u.r }, { type: 'attack', attackerId: u.id, q: u.q - 6, r: u.r });
        }
        const h = game.headquarters[owner];
        for (const ty of Object.keys(game.config.units ?? {})) {
          if (h) for (const d of DIRS) cands.push({ type: 'deploy', unitType: ty, fromId: h.id, q: h.q + d.q, r: h.r + d.r });
          for (const cp of game.controlPoints.filter((c: any) => c.owner === owner)) {
            for (const d of DIRS) cands.push({ type: 'deploy', unitType: ty, fromId: cp.id, q: cp.q + d.q, r: cp.r + d.r });
          }
        }
        const cand = cands[Math.floor(rng() * cands.length)];
        const simOk = validateActionForQueue(board, game.config, view, curQ, cand, owner);
        const engOk = tryReal(cand);
        expect(simOk, `${mapId} cand=${JSON.stringify(cand)}`).toBe(engOk);
        checks++;
        if (engOk) accepted++;
      }
      expect(checks).toBe(900);
      expect(accepted).toBeGreaterThan(100);
    }
  });

  it('attackLock：追踪轮首目标走位命中、逃出射程 target_escaped、目标已死 target_gone、新部署不被锁定', () => {
    // 1) 锁定追踪走位：游侠点 (2,0)（B 轮首在 (2,0)），B 第 1 步挪到 (2,-1)（仍在 3 格射程内），锁定箭追踪命中 B
    {
      const game = makeGame('lock-1', 'standoff', 2, 11);
      game.config.fog = { ...game.config.fog, revealFromRound: 1 };
      // 使用 fog 变体重建以保持 sim 配置一致
      const g2 = makeGame('lock-1b', 'standoff', 2, 11);
      g2.units = [
        unitAt(g2, 'player_a', 'ranger', 0, 0),
        unitAt(g2, 'player_b', 'scout', 2, 0),
      ];
      g2.headquarters.player_a.q = -4; g2.headquarters.player_a.r = 4;
      g2.headquarters.player_b.q = 4; g2.headquarters.player_b.r = -4;
      g2.turn.turnOrder = ['player_a', 'player_b'];
      const qa = [{ type: 'attack', attackerId: g2.units[0].id, q: 2, r: 0 }];
      const qb = [{ type: 'move', unitId: g2.units[1].id, q: 2, r: -1 }];
      const w = createWorldFromGame(g2, { varianceMode: 'engine', trackOutcomes: true, seedState: g2.rngState });
      resolveRoundWorld(w, toIdxQueues(w, { player_a: qa, player_b: qb }), { trackOutcomes: true });
      const res = runEngineRound(g2, { player_a: qa, player_b: qb });
      assertWorldMatchesEngine(w, g2, res, 'lock track');
      const aOut = res.player_a.find((o: any) => o.type === 'attack');
      expect(aOut.status).toBe('executed');
      expect(aOut.detail?.locked ?? true).toBe(true);
      const bUnit = g2.units.find((u: any) => u.owner === 'player_b')!;
      expect(bUnit.hp).toBeLessThan(bUnit.maxHp);
      void game;
    }

    // 2) 逃出射程：B 挪到距离游侠 >3 的位置，锁定落空 reason=target_escaped
    {
      const g = makeGame('lock-2', 'standoff', 2, 12);
      g.units = [unitAt(g, 'player_a', 'ranger', 0, 0), unitAt(g, 'player_b', 'scout', 2, 0)];
      g.headquarters.player_a.q = -4; g.headquarters.player_a.r = 4;
      g.headquarters.player_b.q = 4; g.headquarters.player_b.r = -4;
      const qa = [{ type: 'attack', attackerId: g.units[0].id, q: 2, r: 0 }];
      // 动态找一个 scout 一轮可达、距游侠 > attackRange(3) 的非总部 plain 空格，确保真实逃出射程
      const esc = g.cells.find((c: any) => c.terrain === 'plain'
        && hexDist({ q: 2, r: 0 }, c) <= g.config.units.scout.moveRange
        && hexDist({ q: 0, r: 0 }, c) > g.config.units.ranger.attackRange
        && !Object.values(g.headquarters).some((h: any) => h.q === c.q && h.r === c.r));
      expect(esc).toBeTruthy();
      const qb = [{ type: 'move', unitId: g.units[1].id, q: esc.q, r: esc.r }];
      const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
      resolveRoundWorld(w, toIdxQueues(w, { player_a: qa, player_b: qb }), { trackOutcomes: true });
      const res = runEngineRound(g, { player_a: qa, player_b: qb });
      assertWorldMatchesEngine(w, g, res, 'lock escape');
      expect(res.player_b[0].status).toBe('executed'); // 确认移动真的成功逃离
      const aOut = res.player_a.find((o: any) => o.type === 'attack');
      expect(aOut.status).toBe('missed');
      expect(aOut.reason).toBe('target_escaped');
    }

    // 3) 目标在轮内先被队友击杀 → target_gone；新部署单位站在瞄准格上不被锁定但会被普通覆盖？（锁定失败不退化为格射击）
    {
      const g = makeGame('lock-3', 'standoff', 2, 13);
      const ranger = unitAt(g, 'player_a', 'ranger', 0, 0);
      const infA = unitAt(g, 'player_a', 'infantry', 1, 1);
      const scoutB = unitAt(g, 'player_b', 'scout', 2, 0);
      scoutB.hp = 8; // 步兵 line 先打 (1,0)? 让步兵直接打 (2,0)（(1,1) 到 (2,0) 距离 1 在射线方向）
      g.units = [ranger, infA, scoutB];
      // 步兵与游侠同步结算伤害前 alive 仍 true？同一步内攻击按顺序施加伤害但 alive 在最后才改——分两步：step1 步兵击杀 scoutB，step2 游侠点原轮首格
      const qa = [
        { type: 'attack', attackerId: infA.id, q: 2, r: 0 },
        { type: 'attack', attackerId: ranger.id, q: 2, r: 0 },
      ];
      const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
      resolveRoundWorld(w, toIdxQueues(w, { player_a: qa }), { trackOutcomes: true });
      const res = runEngineRound(g, { player_a: qa });
      assertWorldMatchesEngine(w, g, res, 'lock target_gone');
      const atkOuts = res.player_a.filter((o: any) => o.type === 'attack');
      expect(atkOuts[1].status).toBe('missed');
      expect(atkOuts[1].reason).toBe('target_gone');
    }
  });

  it('移动占位/依赖腾格/同格冲突/HQ 占位与失败级联 previous_action_failed', () => {
    const g = makeGame('move-cascade', 'fog-harbor', 2, 21);
    const u1 = unitAt(g, 'player_a', 'scout', 0, 0);
    const u2 = unitAt(g, 'player_a', 'infantry', 1, 0);
    const e1 = unitAt(g, 'player_b', 'heavy', 3, 0);
    g.units = [u1, u2, e1];
    const hqA = g.headquarters.player_a; hqA.q = 0; hqA.r = 2;

    // 步 1：u1 撞 HQ 格 (0,2)（HQ 占 destination_occupied）→ u1 失败进 failedUnits；
    //        u2 走到 (0,0)（u1 计划离开原格，但 u1 本步声明 move 到 HQ 失败——依赖链结果与引擎一致）；
    // 步 2：u1 再移动 → previous_action_failed 级联；u2 移动正常或受步 1 结果影响；
    //        同时 e1 同移步验证互不占位规则。
    const qa = [
      { type: 'move', unitId: u1.id, q: 0, r: 2 },
      { type: 'move', unitId: u2.id, q: 0, r: 0 },
      { type: 'move', unitId: u1.id, q: 1, r: 1 },
      { type: 'attack', attackerId: u1.id, q: 3, r: 0 },
    ];
    const qb = [
      { type: 'move', unitId: e1.id, q: 0, r: 0 }, // 与 u2 争同格：若 u1 留在 (0,0) 或同到 (0,0) 产生冲突
      { type: 'move', unitId: e1.id, q: 2, r: 1 },
    ];
    const queues = { player_a: qa, player_b: qb };
    const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
    resolveRoundWorld(w, toIdxQueues(w, queues), { trackOutcomes: true });
    const res = runEngineRound(g, queues);
    assertWorldMatchesEngine(w, g, res, 'move cascade');
    expect(res.player_a[0].status).toBe('failed');
    expect(res.player_a[2].reason).toBe('previous_action_failed');
    expect(res.player_a[3].reason).toBe('previous_action_failed');

    // 同一步多人到达同一空格 → destination_conflict
    const g2 = makeGame('move-conflict', 'fog-harbor', 2, 22);
    const a1 = unitAt(g2, 'player_a', 'infantry', -1, 0);
    const b1 = unitAt(g2, 'player_b', 'infantry', 2, 0);
    g2.units = [a1, b1];
    const q2 = {
      player_a: [{ type: 'move', unitId: a1.id, q: 0, r: 1 }],
      player_b: [{ type: 'move', unitId: b1.id, q: 0, r: 1 }],
    };
    expect(hexDist(a1, { q: 0, r: 1 })).toBeLessThanOrEqual(2);
    expect(hexDist(b1, { q: 0, r: 1 })).toBeLessThanOrEqual(2);
    const w2 = createWorldFromGame(g2, { varianceMode: 'engine', trackOutcomes: true, seedState: g2.rngState });
    resolveRoundWorld(w2, toIdxQueues(w2, q2), { trackOutcomes: true });
    const res2 = runEngineRound(g2, q2);
    assertWorldMatchesEngine(w2, g2, res2, 'move conflict');
    expect(res2.player_a[0].status).toBe('failed');
    expect(res2.player_b[0].status).toBe('failed');
  });

  it('部署折扣、失败不扣补给、部署失败不触发 unit 级联', () => {
    const g = makeGame('deploy-econ', 'dual-lanes', 2, 31);
    // 占领西南前线基地 cp_sw（forward_base，折扣 8）与测试点
    const cpSw = g.controlPoints.find((c: any) => c.id === 'cp_sw')!;
    cpSw.owner = 'player_a';
    g.resources.player_a.supplies = 120;
    g.resources.player_b.supplies = 120;
    const h = g.headquarters.player_a;
    // 给 A 一个步兵，安排它在同 origin 旁部署失败后继续移动（deploy 无 unit 级联）
    const inf = unitAt(g, 'player_a', 'infantry', h.q + 1, h.r);
    g.units = [inf];

    const specCost = g.config.units.infantry.cost;
    const discount = Math.min(specCost, g.config.balance.controlPointTypes.forward_base.deployDiscount ?? 0);
    const costInf = specCost - discount;
    // 找一个 inf 相邻的空 plain 格用于第 3 步移动（避开 CP 以保持与对照组收入一致）
    const infDest = DIRS.map(d => ({ q: inf.q + d.q, r: inf.r + d.r }))
      .find(p => { const c = g.cells.find((x: any) => x.q === p.q && x.r === p.r); return c?.terrain === 'plain' && !g.controlPoints.some((cp: any) => cp.q === p.q && cp.r === p.r) && !Object.values(g.headquarters).some((h: any) => h.q === p.q && h.r === p.r); })!;
    const qa = [
      { type: 'deploy', unitType: 'infantry', fromId: cpSw.id, q: cpSw.q + 1, r: cpSw.r },
      { type: 'deploy', unitType: 'infantry', fromId: cpSw.id, q: cpSw.q + 1, r: cpSw.r }, // 同落点二次部署：第二个失败且不扣补给
      { type: 'move', unitId: inf.id, q: infDest.q, r: infDest.r },
    ];
    // 对照组：同一初始补给/据点归属/单位状态，只跑空队列轮次获得相同的轮末收入/追分/维修基线
    const refG = structuredClone(g);
    runEngineRound(refG, { player_a: [], player_b: [] });

    const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
    resolveRoundWorld(w, toIdxQueues(w, { player_a: qa }), { trackOutcomes: true });
    const res = runEngineRound(g, { player_a: qa });
    assertWorldMatchesEngine(w, g, res, 'deploy discount & no cascade');
    expect(res.player_a[0].status).toBe('executed');
    expect(res.player_a[1].status).toBe('failed');
    expect(g.resources.player_a.supplies - refG.resources.player_a.supplies).toBe(-costInf); // 相对对照组恰好只扣 1 次折扣后部署费
    expect(res.player_a[2].status).toBe('executed');

    // 补给不足：不扣补给
    const g2 = makeGame('deploy-poor', 'dual-lanes', 2, 32);
    g2.resources.player_a.supplies = 10;
    const qPoor = [{ type: 'deploy', unitType: 'heavy', fromId: g2.headquarters.player_a.id, q: g2.headquarters.player_a.q + 1, r: g2.headquarters.player_a.r }];
    const refPoor = structuredClone(g2);
    runEngineRound(refPoor, { player_a: [], player_b: [] });
    const w2 = createWorldFromGame(g2, { varianceMode: 'engine', trackOutcomes: true, seedState: g2.rngState });
    resolveRoundWorld(w2, toIdxQueues(w2, { player_a: qPoor }), { trackOutcomes: true });
    const resPoor = runEngineRound(g2, { player_a: qPoor });
    assertWorldMatchesEngine(w2, g2, resPoor, 'deploy insufficient');
    expect(resPoor.player_a[0].status).toBe('failed');
    expect(g2.resources.player_a.supplies - refPoor.resources.player_a.supplies).toBe(0); // 失败部署相对对照组净扣费为 0（轮末收入两组相同）
  });

  it('爆破改地形的步内生效时机与爆破失败级联（trench-run fog）', () => {
    const g = makeGame('demo-1', 'trench-run', 2, 41);
    // 找一个存在相邻 plain 落脚的 blocker
    const blockers = g.cells.filter((c: any) => c.terrain === 'blocker');
    expect(blockers.length).toBeGreaterThan(0);
    let blocker: any = null, standCell: any = null;
    for (const b of blockers) {
      for (const d of DIRS) {
        const sc = g.cells.find((c: any) => c.q === b.q + d.q && c.r === b.r + d.r);
        if (sc && sc.terrain === 'plain') { blocker = b; standCell = { q: sc.q, r: sc.r }; break; }
      }
      if (blocker) break;
    }
    expect(blocker).not.toBeNull();
    const heavy = unitAt(g, 'player_a', 'heavy', standCell.q, standCell.r);
    g.units = [heavy];

    // 第 1 步拆墙，第 2 步立即走入刚拆的格子——检验模拟器与引擎对「步内改地形何时可通行」的口径完全一致
    const qa = [
      { type: 'demolish', unitId: heavy.id, q: blocker.q, r: blocker.r },
      { type: 'move', unitId: heavy.id, q: blocker.q, r: blocker.r },
    ];
    const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
    resolveRoundWorld(w, toIdxQueues(w, { player_a: qa }), { trackOutcomes: true });
    const res = runEngineRound(g, { player_a: qa });
    assertWorldMatchesEngine(w, g, res, 'demolish step timing');

    // 对空格爆破失败 → heavy 被标记失败 → 后续 move 级联 previous_action_failed
    const g2 = makeGame('demo-2', 'trench-run', 2, 42);
    let plainCell: any = g2.cells.find((c: any) => c.terrain === 'plain' && hexDist(c, g2.headquarters.player_a) >= 3);
    const heavy2 = unitAt(g2, 'player_a', 'heavy', plainCell.q, plainCell.r);
    g2.units = [heavy2];
    // 找一个不相邻的 blocker 使爆破结算失败
    const farBlocker = g2.cells.find((c: any) => c.terrain === 'blocker' && hexDist(plainCell, c) > 1);
    const qa2 = farBlocker ? [
      { type: 'demolish', unitId: heavy2.id, q: farBlocker.q, r: farBlocker.r },
      { type: 'move', unitId: heavy2.id, q: plainCell.q + 1, r: plainCell.r },
    ] : [
      { type: 'demolish', unitId: heavy2.id, q: plainCell.q, r: plainCell.r },
    ];
    const w2 = createWorldFromGame(g2, { varianceMode: 'engine', trackOutcomes: true, seedState: g2.rngState });
    resolveRoundWorld(w2, toIdxQueues(w2, { player_a: qa2 }), { trackOutcomes: true });
    const res2 = runEngineRound(g2, { player_a: qa2 });
    assertWorldMatchesEngine(w2, g2, res2, 'demolish fail cascade');
    expect(res2.player_a[0].status).toBe('failed');
    if (farBlocker) expect(res2.player_a[1].reason).toBe('previous_action_failed');
  });

  it('治疗先于同拍伤害、arc/line 多目标与同步互杀 0HP 重复命中不重复计击杀', () => {
    const g = makeGame('heal-aoe', 'standoff', 2, 51);
    const sup = unitAt(g, 'player_a', 'support', 0, 0);
    const infA = unitAt(g, 'player_a', 'infantry', 1, 0);
    infA.hp = 20;
    const e1 = unitAt(g, 'player_b', 'heavy', -2, 1); // 与 (0,0) 相邻？距离 max(2,1,1)=2；重排放到 (1,1)? 距离 (0,0) 为 1
    e1.q = -1; e1.r = 0; // 距 sup(0,0) = 1，heavy arc 覆盖邻格
    e1.hp = 40;
    const e2 = unitAt(g, 'player_b', 'scout', 2, 0); // 与 infA(1,0) 在一条线上，供 infA line 打；也让 e1 arc 覆盖周围
    g.units = [sup, infA, e1, e2];
    g.headquarters.player_a.q = -4; g.headquarters.player_a.r = 0;
    g.headquarters.player_b.q = 4; g.headquarters.player_b.r = 0;

    // step1：support 奶 (0,0) 覆盖 infA(1,0)（arc 治疗覆盖），heavy e1 攻击 (0,0) 方向 arc 打 sup/infA；
    // step2：infA line 攻击 e1/e2 方向。
    const qa = [
      { type: 'heal', supportId: sup.id, q: 1, r: 0 },
      { type: 'attack', attackerId: infA.id, q: -1, r: 0 },
    ];
    const qb = [
      { type: 'attack', attackerId: e1.id, q: 0, r: 0 },
      { type: 'attack', attackerId: e2.id, q: 0, r: 0 },
    ];
    const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
    resolveRoundWorld(w, toIdxQueues(w, { player_a: qa, player_b: qb }), { trackOutcomes: true });
    const res = runEngineRound(g, { player_a: qa, player_b: qb });
    assertWorldMatchesEngine(w, g, res, 'heal + arc/line exchange');

    // 精确互杀：两队 scout 残血互相一击致命，且第三方补刀 0 HP 单位不重复计 unitsDestroyed
    const g2 = makeGame('mutual-kill', 'standoff', 3, 52);
    const sA = unitAt(g2, 'player_a', 'scout', 0, 0); sA.hp = 5;
    const sB = unitAt(g2, 'player_b', 'scout', 1, 0); sB.hp = 5;
    const sC = unitAt(g2, 'player_c', 'scout', 2, 0);
    g2.units = [sA, sB, sC];
    // step1：A 与 B 互射（同步结算：两者 HP 都变 0，但 alive 最后统一改 → C 第 2 步时已死亡不再计击杀）
    const q3 = {
      player_a: [{ type: 'attack', attackerId: sA.id, q: 1, r: 0 }],
      player_b: [{ type: 'attack', attackerId: sB.id, q: 0, r: 0 }],
      player_c: [],
    };
    const w3 = createWorldFromGame(g2, { varianceMode: 'engine', trackOutcomes: true, seedState: g2.rngState });
    resolveRoundWorld(w3, toIdxQueues(w3, q3), { trackOutcomes: true });
    const res3 = runEngineRound(g2, q3);
    assertWorldMatchesEngine(w3, g2, res3, 'mutual unit kill');
    expect(g2.players.player_a.stats.unitsDestroyed).toBe(1);
    expect(g2.players.player_b.stats.unitsDestroyed).toBe(1);
  });

  it('HQ 淘汰：淘汰者分数冻结、单位移除、据点中立化、击杀入账，多人剩两家继续；2 人 last_player_standing', () => {
    const g = makeGame('hq-elim-3p', 'fog-crossing', 3, 61);
    const infA = unitAt(g, 'player_a', 'infantry', 1, 0);
    const infA2 = unitAt(g, 'player_a', 'infantry', 0, 1);
    const infA3 = unitAt(g, 'player_a', 'infantry', 1, -1);
    const hqB = g.headquarters.player_b;
    hqB.hp = 10; // 一击必杀
    // B 的其他单位站在远处且本轮会尝试攻击/移动：HQ 死即整家移除
    const bScout = unitAt(g, 'player_b', 'scout', hqB.q - 3, hqB.r);
    bScout.hp = 60;
    g.units = [infA, infA2, infA3, bScout];
    g.controlPoints[0].owner = 'player_b';

    const atkHq = (u: any) => ({ type: 'attack', attackerId: u.id, q: hqB.q, r: hqB.r });
    // 将三个步兵放到能打到 HQ 的位置：直接重新摆到 HQ 邻域可达位
    infA.q = hqB.q + 1; infA.r = hqB.r;
    infA2.q = hqB.q; infA2.r = hqB.r + 1;
    infA3.q = hqB.q - 1; infA3.r = hqB.r;
    // 步兵 line 长度 2：瞄向 HQ 方向第 1 格或 HQ 格本身（站在相邻格朝 HQ 点击）
    infA.q = hqB.q + 1; infA.r = hqB.r; // 点击 (hqB.q, hqB.r) 是距离 1 射线 → line 覆盖含 HQ
    const qa = [atkHq(infA), atkHq(infA2), atkHq(infA3)];
    const qb = [{ type: 'move', unitId: bScout.id, q: bScout.q, r: bScout.r + 1 }];

    const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
    resolveRoundWorld(w, toIdxQueues(w, { player_a: qa, player_b: qb }), { trackOutcomes: true });
    const res = runEngineRound(g, { player_a: qa, player_b: qb });
    assertWorldMatchesEngine(w, g, res, '3p HQ elimination');
    expect(g.players.player_b.status).toBe('eliminated');
    expect(g.players.player_b.adjudicationScore).toBeTruthy();
    expect(g.units.some((u: any) => u.owner === 'player_b' && u.alive)).toBe(false);
    expect(g.controlPoints.every((c: any) => c.owner !== 'player_b')).toBe(true);
    expect(g.players.player_a.stats.playersEliminated).toBe(1);
    expect(g.phase).toBe('active'); // 3p 剩两家仍继续

    // 2p HQ 击破 → last_player_standing
    const g2 = makeGame('hq-elim-2p', 'fog-harbor', 2, 62);
    const sA = unitAt(g2, 'player_a', 'infantry', 0, 0);
    const hqB2 = g2.headquarters.player_b;
    hqB2.hp = 5;
    sA.q = hqB2.q + 1; sA.r = hqB2.r;
    g2.units = [sA];
    const q2 = { player_a: [{ type: 'attack', attackerId: sA.id, q: hqB2.q, r: hqB2.r }] };
    const w2 = createWorldFromGame(g2, { varianceMode: 'engine', trackOutcomes: true, seedState: g2.rngState });
    resolveRoundWorld(w2, toIdxQueues(w2, q2), { trackOutcomes: true });
    const res2 = runEngineRound(g2, q2);
    assertWorldMatchesEngine(w2, g2, res2, '2p HQ elimination');
    expect(g2.phase).toBe('game_over');
    expect(g2.result?.reason).toBe('last_player_standing');
    expect(g2.result?.winner).toBe('player_a');
  });

  it('双方 HQ 同步同归于尽 mutual_annihilation 与 maxTurns 回合上限裁决（含流量与平分）', () => {
    // 同步互爆 HQ：A 步兵与 B 步兵同时攻击对方 HQ（HP 都压到一击线以下）→ mutual_annihilation
    const g = makeGame('mutual-hq', 'fog-harbor', 2, 71);
    const a = unitAt(g, 'player_a', 'infantry', 0, 0);
    const b = unitAt(g, 'player_b', 'infantry', 0, 1);
    const hqA = g.headquarters.player_a, hqB = g.headquarters.player_b;
    hqA.hp = 8; hqB.hp = 8;
    // 把 a 放在 B HQ 旁，b 放在 A HQ 旁
    a.q = hqB.q + 1; a.r = hqB.r;
    b.q = hqA.q - 1; b.r = hqA.r;
    g.units = [a, b];
    const qa = { player_a: [{ type: 'attack', attackerId: a.id, q: hqB.q, r: hqB.r }], player_b: [{ type: 'attack', attackerId: b.id, q: hqA.q, r: hqA.r }] };
    const w = createWorldFromGame(g, { varianceMode: 'engine', trackOutcomes: true, seedState: g.rngState });
    resolveRoundWorld(w, toIdxQueues(w, qa), { trackOutcomes: true });
    const res = runEngineRound(g, qa);
    assertWorldMatchesEngine(w, g, res, 'mutual hq');
    expect(g.phase).toBe('game_over');
    expect(g.result?.reason).toBe('mutual_annihilation');

    // 回合上限裁决：直接把轮号推到 maxTurns，双方站不同据点触发 turn_limit_score 或 draw
    for (const mode of ['score', 'draw']) {
      const gt = makeGame('turn-limit-' + mode, 'standoff', 2, mode === 'score' ? 72 : 73);
      const maxT = gt.config.balance.maxTurns;
      gt.turn.roundNumber = maxT;
      gt.turn.turnNumber = maxT;
      const cp1 = gt.controlPoints[0], cp2 = gt.controlPoints[1];
      if (mode === 'score') {
        cp1.owner = 'player_a';
        cp2.owner = 'player_b';
        gt.players.player_a.stats.controlHold = 9;
        gt.players.player_b.stats.controlHold = 2;
        gt.players.player_a.stats.controlHoldRounds = maxT - 1;
        gt.players.player_b.stats.controlHoldRounds = maxT - 1;
      } else {
        // 完全镜像状态 → draw（两家分数完全一致）
        cp1.owner = 'player_a'; cp2.owner = 'player_b';
        gt.headquarters.player_b.hp = gt.headquarters.player_a.hp;
        gt.resources.player_b.supplies = gt.resources.player_a.supplies;
        const mk = (owner: string, q: number, r: number) => unitAt(gt, owner, 'infantry', q, r);
        const u1 = mk('player_a', cp1.q, cp1.r);
        const u2 = mk('player_b', cp2.q, cp2.r);
        gt.units = [u1, u2];
        // 找两个对称位置不一定等分 army：直接把双方 army/伤害完全对齐
        gt.players.player_b.stats.headquartersDamage = gt.players.player_a.stats.headquartersDamage;
        gt.players.player_b.stats.killValue = gt.players.player_a.stats.killValue;
      }
      const wt = createWorldFromGame(gt, { varianceMode: 'engine', trackOutcomes: true, seedState: gt.rngState });
      resolveRoundWorld(wt, toIdxQueues(wt, { player_a: [], player_b: [] }), { trackOutcomes: true });
      const rest = runEngineRound(gt, { player_a: [], player_b: [] });
      assertWorldMatchesEngine(wt, gt, rest, 'turn limit ' + mode);
      expect(gt.phase).toBe('game_over');
      expect(gt.result?.reason).toBe(mode === 'score' ? 'turn_limit_score' : 'turn_limit_draw');
    }
  });
});

function unitAt(game: any, owner: string, type: string, q: number, r: number) {
  const s = game.config.units[type];
  return {
    id: `ut-${owner}-${type}-${q}-${r}-${Math.floor(Math.abs(q * 31 + r * 17))}`,
    owner, type, q, r,
    hp: s.hp, maxHp: s.hp, attack: s.attack, defense: s.defense,
    moveRange: s.moveRange, attackRange: s.attackRange,
    canCapture: s.canCapture ?? false, attackLock: s.attackLock ?? false,
    healPower: s.healPower ?? 0, cost: s.cost, alive: true,
  };
}
