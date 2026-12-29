import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { collectRegistry } from '../../script/generateArenaLeaderboard.mjs';
import {
  aggregateGameplay,
  buildModelProfiles,
  deriveDetailStats,
  loadMatchDetails,
  parseModelsNotes,
  stripMd,
} from '../../script/generateArenaStats.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const A = 'hex_ppo_v2.2.0_20260827_120K.zip';
const B = 'hex_ppo_v2.7.0_20260901_4M.zip';
const RETIRED = 'hex_ppo_v2.1.8_20260827_920K.zip';
const V1 = 'hex_ppo_v1.0.0_20260824_120K.zip';

let tempDir: string | null = null;

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

function makeModelsDir(files: string[]) {
  tempDir = mkdtempSync(join(tmpdir(), 'rl-stats-'));
  for (const f of files) writeFileSync(join(tempDir, f), 'zip');
  return tempDir;
}

/** 两行有效对局（A 胜一局、平局一局）+ 三类应丢弃行。 */
function makeStatsFile(dir: string) {
  const derivedFull = {
    deploysByType: { infantry: 2 }, deployCost: 100,
    lossesByType: { infantry: 1 }, killsByType: { scout: 1 },
    damageDealt: 50, damageTaken: 30,
    incomeTotal: 100, incomeControlTotal: 40,
    captures: 2, steals: 1, firstCaptureRound: 3, comebackSupplies: 5,
  };
  const derivedLight = {
    deploysByType: { scout: 1 }, deployCost: 60,
    lossesByType: { scout: 1 }, killsByType: { infantry: 1 },
    damageDealt: 30, damageTaken: 50,
    incomeTotal: 80, incomeControlTotal: 20,
    captures: 1, steals: 0, firstCaptureRound: 4, comebackSupplies: 0,
  };
  const derivedDrawA = {
    deploysByType: { infantry: 1, heavy: 1 }, deployCost: 150,
    lossesByType: {}, killsByType: {},
    damageDealt: 0, damageTaken: 10,
    incomeTotal: 50, incomeControlTotal: 50,
    captures: 1, steals: 0, firstCaptureRound: 5, comebackSupplies: 0,
  };
  const derivedDrawB = {
    deploysByType: {}, deployCost: 0,
    lossesByType: { infantry: 1 }, killsByType: {},
    damageDealt: 10, damageTaken: 0,
    incomeTotal: 40, incomeControlTotal: 0,
    captures: 0, steals: 0, firstCaptureRound: null, comebackSupplies: 0,
  };
  const line = (obj: unknown) => JSON.stringify(obj) + '\n';
  const file = join(dir, 'matches.jsonl');
  writeFileSync(file,
    line({
      ts: '2026-09-01 10:00:00', map: 'default',
      players: { player_a: A, player_b: B }, winner: A, rounds: 12,
      endReason: 'last_player_standing',
      scores: { player_a: 100, player_b: 50 }, actions: { player_a: 30, player_b: 20 },
      derived: { player_a: derivedFull, player_b: derivedLight }, durationSec: 2,
      decisionSec: { player_a: 0.6, player_b: 0.2 }, decisionCount: { player_a: 30, player_b: 20 },
    }) +
    line({
      ts: '2026-09-01 11:00:00', map: 'default',
      players: { player_a: B, player_b: A }, winner: 'draw', rounds: 30,
      endReason: 'turn_limit_draw',
      scores: { player_a: 60, player_b: 70 }, actions: { player_a: 10, player_b: 10 },
      derived: { player_a: derivedDrawA, player_b: derivedDrawB }, durationSec: 4,
    }) +
    line({ map: 'default', players: { player_a: A, player_b: RETIRED }, winner: A }) +
    line({ map: 'default', players: { player_a: A, player_b: A }, winner: A }) +
    line({ map: 'default', players: { player_a: A, player_b: V1 }, winner: A }));
  return file;
}

function loadFixture() {
  const dir = makeModelsDir([A, B, V1]);
  const statsFile = makeStatsFile(dir);
  const { registry } = collectRegistry(dir, []);
  const result = loadMatchDetails(statsFile, registry);
  return { dir, registry, ...result };
}

describe('loadMatchDetails 过滤与字段保留', () => {
  it('作废/同模型/旧格式对局分别计数丢弃，有效行保留 derived 与 scores', () => {
    const { matches, warnings, retiredDropped, formatDropped } = loadFixture();
    expect(matches).toHaveLength(2);
    expect(matches.every((m: { mode: string }) => m.mode === 'standard')).toBe(true);
    expect(retiredDropped).toBe(1);
    expect(formatDropped).toBe(1);
    // 同模型对局只记 warning。
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('same model');
    const g = matches[0];
    expect(g.endReason).toBe('last_player_standing');
    expect(g.durationSec).toBe(2);
    expect(g.seatA.score).toBe(100);
    expect(g.seatA.derived.deploysByType).toEqual({ infantry: 2 });
    expect(g.seatB.derived.killsByType).toEqual({ infantry: 1 });
    expect(g.seatA.decisionSec).toBe(0.6);
    expect(g.seatA.decisionCount).toBe(30);
    // 旧记录没有决策计时字段 → null，聚合时跳过。
    expect(matches[1].seatA.decisionSec).toBeNull();
    expect(matches[1].seatA.decisionCount).toBeNull();
  });

  it('对局对象带规则版本（记录自带优先、旧行按 mode 推导），evalProfile 不再进入对象', () => {
    const { matches } = loadFixture();
    expect(matches.map((m: { rulesVersion: string }) => m.rulesVersion))
      .toEqual(['standard-2p-v1', 'standard-2p-v1']);
    expect(matches[0]).not.toHaveProperty('evalProfileKey');
  });
});

describe('aggregateGameplay 聚合', () => {
  it('总览/结局/直方图/兵种/经济/每模型/分地图各段数值正确', () => {
    const { matches } = loadFixture();
    const gp = aggregateGameplay(matches);

    expect(gp.overview.games).toBe(2);
    expect(gp.overview.draws).toBe(1);
    expect(gp.overview.annihilationRate).toBe(0.5);
    expect(gp.overview.avgRounds).toBe(21);
    expect(gp.overview.avgDurationSec).toBe(3);
    expect(gp.overview.avgActions).toBe(35);

    expect(gp.endReasons).toEqual([
      { reason: 'last_player_standing', count: 1, pct: 0.5 },
      { reason: 'turn_limit_draw', count: 1, pct: 0.5 },
    ]);

    const bucketOf = (label: string) => gp.roundsDist.find((b: { bucket: string }) => b.bucket === label);
    expect(bucketOf('10–14').count).toBe(1);
    expect(bucketOf('30（打满）').count).toBe(1);
    // 桶为左闭右开：durationSec=2 落 '2–3s' 而非 '1–2s'，4 落 '3–5s'。
    expect(gp.durationDist.find((b: { bucket: string }) => b.bucket === '1–2s').count).toBe(0);
    expect(gp.durationDist.find((b: { bucket: string }) => b.bucket === '2–3s').count).toBe(1);
    expect(gp.durationDist.find((b: { bucket: string }) => b.bucket === '3–5s').count).toBe(1);

    // 全局兵种只留部署与阵亡（kills 全局恒等于 losses，由脚本注释说明）。
    const infantry = gp.units.find((u: { type: string }) => u.type === 'infantry');
    expect(infantry).toMatchObject({ deploys: 3, losses: 2, deployShare: 0.6 });
    expect(infantry).not.toHaveProperty('kills');
    expect(gp.units.map((u: { type: string }) => u.type)).toEqual(['infantry', 'heavy', 'scout']);

    // 经济：4 个座位均有 derived。
    expect(gp.economy.seatCount).toBe(4);
    expect(gp.economy.avgIncomeTotal).toBe(68); // (100+80+50+40)/4 = 67.5 → 68
    expect(gp.economy.controlShare).toBe(0.4074); // 110/270
    expect(gp.economy.avgFirstCaptureRound).toBe(4); // (3+4+5)/3，null 不计
    expect(gp.economy.comebackRate).toBe(0.25);

    const mA = gp.perModel.find((m: { id: string }) => m.id === A);
    expect(mA).toMatchObject({
      games: 2, wins: 1, draws: 1, winRate: 0.5,
      avgScore: 85, // (100+70)/2
      avgDamageDealt: 30, // (50+10)/2
      avgKills: 0.5, // (1+0)/2
      avgCaptures: 1, // (2+0)/2
      avgFirstCaptureRound: 3, // 第二局 firstCaptureRound 为 null 不计
      avgDecisionMs: 20, // 仅第 1 局带计时：0.6s / 30 次
    });
    expect(mA.topDeploys[0]).toEqual({ type: 'infantry', count: 2 });
    const mB = gp.perModel.find((m: { id: string }) => m.id === B);
    expect(mB).toMatchObject({ games: 2, wins: 0, losses: 1, draws: 1, avgScore: 55, avgDecisionMs: 10 });

    expect(gp.perMap).toHaveLength(1);
    expect(gp.perMap[0]).toMatchObject({
      map: 'default', games: 2, drawRate: 0.5, annihilationRate: 0.5,
      avgRounds: 21, avgDurationSec: 3, topEndReason: 'last_player_standing',
    });
  });

  it('空对局列表产出空态而不除零', () => {
    const gp = aggregateGameplay([]);
    expect(gp.overview.games).toBe(0);
    expect(gp.overview.drawRate).toBeNull();
    expect(gp.economy.seatCount).toBe(0);
    expect(gp.units).toEqual([]);
    expect(gp.perModel).toEqual([]);
  });

  it('avgDecisionMs 按 decisionCount 加权：count=0 / 缺 sec / 旧记录的座位都跳过', () => {
    const dir = makeModelsDir([A, B]);
    const file = join(dir, 'matches.jsonl');
    const line = (obj: unknown) => JSON.stringify(obj) + '\n';
    writeFileSync(file,
      // A 计时 0.6s/30 次 → 20ms；B 有 sec 但 count=0，整座跳过。
      line({ map: 'default', players: { player_a: A, player_b: B }, winner: A,
        decisionSec: { player_a: 0.6, player_b: 0.4 }, decisionCount: { player_a: 30, player_b: 0 } }) +
      // B 计时 0.5s/10 次 → 50ms；A 有 count 但缺 sec，整座跳过。
      line({ map: 'default', players: { player_a: B, player_b: A }, winner: 'draw',
        decisionSec: { player_a: 0.5 }, decisionCount: { player_a: 10, player_b: 5 } }) +
      // 旧记录：无任何决策字段。
      line({ map: 'default', players: { player_a: A, player_b: B }, winner: B }));
    const { registry } = collectRegistry(dir, []);
    const { matches } = loadMatchDetails(file, registry);
    const gp = aggregateGameplay(matches);
    const mA = gp.perModel.find((m: { id: string }) => m.id === A);
    const mB = gp.perModel.find((m: { id: string }) => m.id === B);
    expect(mA.avgDecisionMs).toBe(20);
    expect(mB.avgDecisionMs).toBe(50);
  });
});

describe('2026-10-30 新增维度：裁决分项/动作画像/先手/控制点易手/决策耗时分布', () => {
  it('scoreBreakdown 均值、actionMix 占比、rejectedRate、firstSeatWinRate、控制点易手均正确', () => {
    const dir = makeModelsDir([A, B]);
    const file = join(dir, 'matches.jsonl');
    const sb = (hqDmg: number, cps: number, total: number) => ({
      headquartersDamage: hqDmg, ownHqHp: 100, controlPoints: cps, controlHold: 2,
      armyValue: 300, supplies: 80, killValue: 50, total,
    });
    const ap = (attack: number, move: number, total: number, rejected: number) => ({
      byType: { attack, move, end_turn: total - attack - move }, total, rejected, forcedEndTurn: 0, intents: { attack },
    });
    const line = (obj: unknown) => JSON.stringify(obj) + '\n';
    writeFileSync(file,
      // 局1：A 先手赢；局2：B 先手赢（两局均为先手胜）。
      line({ map: 'default', players: { player_a: A, player_b: B }, winner: A,
        scoreBreakdown: { player_a: sb(40, 3, 100), player_b: sb(10, 1, 50) },
        actionProfile: { player_a: ap(10, 15, 30, 1), player_b: ap(0, 20, 30, 0) },
        controlPoints: { totalFlips: 2, totalCaptures: 4 } }) +
      line({ map: 'default', players: { player_a: B, player_b: A }, winner: B,
        scoreBreakdown: { player_a: sb(20, 2, 80), player_b: sb(20, 2, 60) },
        actionProfile: { player_a: ap(5, 10, 30, 0), player_b: ap(0, 20, 30, 2) },
        controlPoints: { totalFlips: 0, totalCaptures: 2 } }));
    const { registry } = collectRegistry(dir, []);
    const { matches } = loadMatchDetails(file, registry);
    const gp = aggregateGameplay(matches);

    // A 两局得分分项均值：(40+20)/2、控制点 (3+2)/2。
    const mA = gp.perModel.find((m: { id: string }) => m.id === A);
    expect(mA.scoreBreakdown).toMatchObject({ headquartersDamage: 30, controlPoints: 2.5 });
    // A 动作画像：attack 10/60、rejected (1+2)/60。
    expect(mA.actionMix.byType.attack).toBe(0.1667);
    expect(mA.actionMix.rejectedRate).toBe(0.05);
    // 每图先手（player_a 座）胜率：两局均为先手胜 → 1.0。
    expect(gp.perMap[0].firstSeatWinRate).toBe(1);
    // 控制点易手均值：(2+0)/2。
    expect(gp.perMap[0].avgControlPointFlips).toBe(1);
    // 全局 7 分项均值与全局被拒率。
    expect(gp.overview.scoreBreakdown.headquartersDamage).toBe(22.5); // (40+10+20+20)/4
    expect(gp.overview.actionMix.rejectedRate).toBe(0.025); // (1+0+0+2)/120
  });

  it('decisionMsDist 把单局两座合并成每局一个毫秒值分桶', () => {
    const dir = makeModelsDir([A, B]);
    const file = join(dir, 'matches.jsonl');
    const line = (obj: unknown) => JSON.stringify(obj) + '\n';
    writeFileSync(file,
      line({ map: 'default', players: { player_a: A, player_b: B }, winner: A,
        decisionSec: { player_a: 0.9, player_b: 0.1 }, decisionCount: { player_a: 30, player_b: 10 } }));
    const { registry } = collectRegistry(dir, []);
    const { matches } = loadMatchDetails(file, registry);
    const gp = aggregateGameplay(matches);
    // 单局两座合并：1.0s / 40 次 = 25ms → '20–100ms'。
    expect(gp.decisionMsDist.find((b: { bucket: string }) => b.bucket === '20–100ms').count).toBe(1);
    expect(gp.decisionMsDist.find((b: { bucket: string }) => b.bucket === '5–20ms').count).toBe(0);
  });
});

const NOTES_MD = `# RL 模型说明（导航页）

## 模型状态总表

| 模型文件 | 档案 | 状态 | 说明 |
|---|---|---|---|
| \`rl/models/${A}\` | [v2.2.0](models/v2.2.0.md) | 历史 | 座位随机化；对 v2.0.0 **16:0** |
| \`${B}\` | [v2.7.0](models/v2.7.0.md) | **当前推荐** | 6205 维可观测性修复 |
| \`hex_ppo_v3.0.4_20260909_8.4M.zip\` | RELEASE_NOTES 2026-09-09 v3.0.4 验收条目 | 验收未过线 | 无链接档案列，走 stripMd 回退 |
| \`hex_ppo_v3.0.1_20260904_distilled.zip\` | [v3.0.1](models/v3.0.1.md) | 中间产物 | 不符合交付文件名格式，应静默跳过 |

### 已作废模型（归档留底，勿部署、勿纳入评估）

| 模型文件（已归档） | 档案 | 作废原因 |
|---|---|---|
| \`rl/models/deprecated/${RETIRED}\` | [v2.1.8](models/deprecated/v2.1.8.md) | 环境损坏，自评 100% 为**虚假数据** |
`;

describe('parseModelsNotes 表格解析', () => {
  it('主表按 basename 建档并剥掉 markdown；作废表在标题后切换', () => {
    const { profiles, deprecated, warnings } = parseModelsNotes(NOTES_MD);
    expect(warnings).toEqual([]);

    const pa = profiles.get(A);
    expect(pa).toBeDefined();
    expect(pa.docRef).toBe('models/v2.2.0.md');
    expect(pa.docStatus).toBe('历史');
    expect(pa.notes).toBe('座位随机化；对 v2.0.0 16:0');

    expect(profiles.get(B)?.docStatus).toBe('当前推荐');
    // 无链接档案列回退到 stripMd 纯文本。
    const p304 = profiles.get('hex_ppo_v3.0.4_20260909_8.4M.zip');
    expect(p304?.docRef).toBe('RELEASE_NOTES 2026-09-09 v3.0.4 验收条目');
    expect(p304?.docStatus).toBe('验收未过线');
    // distilled 中间产物不符合交付文件名格式：不建档、不告警。
    expect(profiles.size).toBe(3);

    expect(deprecated).toHaveLength(1);
    expect(deprecated[0]).toMatchObject({
      file: RETIRED,
      version: 'v2.1.8',
      docRef: 'models/deprecated/v2.1.8.md',
      reason: '环境损坏，自评 100% 为虚假数据',
    });
  });

  it('列数不足的行记 warning 但不中断', () => {
    const md = `## 模型状态总表\n\n| 模型文件 | 档案 | 状态 | 说明 |\n|---|---|---|---|\n| \`${A}\` | 只有两列 |\n`;
    const { profiles, warnings } = parseModelsNotes(md);
    expect(profiles.size).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(A);
  });

  it('主表重复文件名行记 warning 并采用最后一次', () => {
    const md = `## 模型状态总表\n\n| 模型文件 | 档案 | 状态 | 说明 |\n|---|---|---|---|\n` +
      `| \`${A}\` | [a](models/a.md) | s1 | n1 |\n| \`${A}\` | [a](models/a.md) | s2 | n2 |\n`;
    const { profiles, warnings } = parseModelsNotes(md);
    expect(profiles.get(A)?.docStatus).toBe('s2');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('出现多次');
  });

  it('主表与作废表之外的小节表格（如交付断点对照表）不参与档案匹配', () => {
    const md = `## 模型状态总表\n\n| 模型文件 | 档案 | 状态 | 说明 |\n|---|---|---|---|\n| \`${A}\` | [a](models/a.md) | s1 | n1 |\n` +
      `\n### 文件名步数与交付断点\n\n| 模型文件 | 文件名步数（训练目标/终点） | 交付断点（zip 实测） |\n|---|---|---|\n| \`${B}\` | 4,000,000 | 3,950,000 |\n`;
    const { profiles, warnings } = parseModelsNotes(md);
    expect(profiles.size).toBe(1);
    expect(profiles.has(B)).toBe(false);
    expect(warnings).toEqual([]);
  });
});

describe('stripMd', () => {
  it('链接留文字、粗体与反引号去标记', () => {
    expect(stripMd('见 [v2.7.0](models/v2.7.0.md) **重点** `code`')).toBe('见 v2.7.0 重点 code');
  });
});

describe('buildModelProfiles 档案组装', () => {
  it('合并榜单评分与 notes，评分降序、未参评排后', () => {
    const dir = makeModelsDir([A, B, V1]);
    const { registry } = collectRegistry(dir, []);
    const { profiles: notesProfiles } = parseModelsNotes(NOTES_MD);
    const leaderboardJson = {
      maps: {
        all: {
          models: [
            { id: B, rating: 1600, ratingLo: 1580, ratingHi: 1620, winRate: 0.6, games: 10 },
            { id: A, rating: 1500, ratingLo: 1480, ratingHi: 1520, winRate: 0.5, games: 8 },
          ],
        },
      },
    };
    const models = buildModelProfiles({ registry, modelsDir: dir, leaderboardJson, notesProfiles });

    expect(models.map(m => m.id)).toEqual([B, A, V1]); // 评分降序，无评分（v1.0.0）排最后
    const pb = models[0];
    expect(pb).toMatchObject({
      short: 'v2.7.0@4M', version: 'v2.7.0', rating: 1600, winRate: 0.6, games: 10,
      status: 'legacy', rated: true, docStatus: '当前推荐',
    });
    const pa = models[1];
    expect(pa.status).toBe('legacy'); // 不在 MODEL_STATUS_BY_VERSION 的默认历史
    expect(pa.notes).toContain('座位随机化');
    const pv1 = models[2];
    expect(pv1.rated).toBe(false);
    expect(pv1.rating).toBeNull();
    expect(pv1.notes).toBeNull(); // 文档未收录时留空
  });

  it('v3.0.3 映射为 recommended（与 MODELS_NOTES.md 同步）', () => {
    const champ = 'hex_ppo_v3.0.3_20260908_5M.zip';
    const dir = makeModelsDir([champ]);
    const { registry } = collectRegistry(dir, []);
    const models = buildModelProfiles({ registry, modelsDir: dir, leaderboardJson: null, notesProfiles: new Map() });
    expect(models[0].status).toBe('recommended');
  });

  it('按榜单 modes 选择参与者评分最高的模式，并标记评分模式', () => {
    const dir = makeModelsDir([A, B]);
    const { registry } = collectRegistry(dir, []);
    const leaderboardJson = {
      modes: [
        {
          id: 'standard', label: '顺序模式',
          maps: { all: { models: [{ id: A, rating: 1510, ratingLo: 1490, ratingHi: 1530, winRate: 0.5, games: 8 }] } },
        },
        {
          id: 'simultaneous', label: '同时回合',
          maps: { all: { models: [{ id: A, rating: 1720, ratingLo: 1690, ratingHi: 1750, winRate: 0.7, games: 12 }] } },
        },
      ],
    };
    const models = buildModelProfiles({ registry, modelsDir: dir, leaderboardJson, notesProfiles: new Map() });
    const pa = models.find(m => m.id === A);
    expect(pa).toMatchObject({
      rating: 1720, games: 12, ratingMode: 'simultaneous', ratingModeLabel: '同时回合',
    });
    expect(pa.ratings.map((r: { mode: string }) => r.mode)).toEqual(['simultaneous', 'standard']);
  });

  it('榜单文件缺失时评分留空、档案仍完整', () => {
    const dir = makeModelsDir([A]);
    const { registry } = collectRegistry(dir, []);
    const models = buildModelProfiles({ registry, modelsDir: dir, leaderboardJson: null, notesProfiles: new Map() });
    expect(models).toHaveLength(1);
    expect(models[0].rating).toBeNull();
    expect(models[0].games).toBe(0);
    // 三段式命名把步数写进文件名（旧的 `_best` 后缀已停用），展示名恒带 @步数。
    expect(models[0].short).toBe('v2.2.0@120K');
  });

  it('算法参与者档案带 kind/注册名/版本/文档路径与策略说明', () => {
    const dir = makeModelsDir([A]);
    const { registry } = collectRegistry(dir);
    const models = buildModelProfiles({ registry, modelsDir: dir, leaderboardJson: null, notesProfiles: new Map() });
    const threat = models.find(m => m.id === 'algo_threat@v1');
    expect(threat).toMatchObject({
      kind: 'algorithm',
      short: '威胁感知算法',
      algorithm: 'threat',
      version: 'v1',
      status: 'builtin',
      rated: true,
      sizeMB: null,
      docRef: 'algorithms/docs/algorithms/threat.md',
    });
    expect(threat.games).toBe(0);
    // 模型条目同样带 kind，供前端筛选。
    const model = models.find(m => m.id === A);
    expect(model.kind).toBe('model');
  });
});

describe('端到端冒烟：spawn 真脚本覆盖 main() 独有路径', () => {
  it('main() 全链路产出参与者档案（profiles 组装仅 main 里有，status 查表曾因常量迁移漏 import）', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-stats-smoke-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'stats.json');
    const line = (a: string, b: string, winner: string, map = 'default') =>
      JSON.stringify({ map, players: { player_a: a, player_b: b }, winner }) + '\n';
    // A（v2.2.0，走 MODEL_STATUS_BY_VERSION 查表 legacy 分支）× v2.3.2 × 注册算法。
    const EXTRA_ZIP = 'hex_ppo_v2.3.2_20260829_340K.zip';
    writeFileSync(statsFile,
      line(A, EXTRA_ZIP, EXTRA_ZIP) +
      line(A, 'algo_threat@v1', A) +
      line('algo_dest-prob@v2', 'algo_kriegspiel@v2', 'algo_dest-prob@v2', 'standoff'));

    // --models-dir 指向自建临时目录：真 rl/models 是 gitignored 的本机产物，CI 检出上没有。
    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, A), 'zip');
    writeFileSync(join(modelsDir, EXTRA_ZIP), 'zip');

    const result = spawnSync(
      process.execPath,
      // --leaderboard 指向不存在的文件：评分/对局数字段留空（榜单未生成也能出档案），
      // 不合并真实榜单数据——冒烟保持隔离，也不受其它测试重算真实榜单的影响。
      // 缺榜单属降级生成，预检默认拒绝，夹具显式 --allow-incomplete 放行。
      ['script/generateArenaStats.mjs', '--stats-file', statsFile, '--out', outFile,
        '--leaderboard', join(tempDir, 'no-leaderboard.json'), '--models-dir', modelsDir,
        '--allow-incomplete'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    // status 查表（MODEL_STATUS_BY_VERSION，main 路径）正是本次回归点；对局数字段
    // 来自榜单合并而非 fixture，不在此断言。
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    const a = payload.models.find((m: { id: string }) => m.id === A);
    expect(a.status).toBe('legacy');
    expect(payload.modes.map((m: { id: string }) => m.id)).toEqual(['standard', 'simultaneous']);
    expect(payload.source.modeDist.standard).toBe(2);
    expect(payload.source.modeDist.simultaneous).toBe(1);
    const krieg = payload.models.find((m: { id: string }) => m.id === 'algo_kriegspiel@v2');
    expect(krieg.modes).toEqual(['simultaneous']);
  });

  // 玩法统计与榜单同一归池口径：种子盐 / 并发 / 引擎指纹不同的对局留在同一池，
  // 无档案的旧局也继续计入（4.1.10 前只认最新档案，旧局会被整段排除）。
  it('main()：不同种子盐 / 并发 / 引擎指纹的对局与无档案旧局留在同一玩法统计池', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'rl-stats-pool-'));
    const statsFile = join(tempDir, 'matches.jsonl');
    const outFile = join(tempDir, 'stats.json');
    const legacy = JSON.stringify({
      map: 'default', players: { player_a: A, player_b: 'algo_threat@v1' }, winner: A,
    }) + '\n';
    const profiled = (seedSalt: string, jobs: number, engineFingerprint: string) => JSON.stringify({
      map: 'default', mode: 'standard', rulesVersion: 'standard-2p-v1',
      players: { player_a: A, player_b: 'algo_threat@v1' }, winner: A,
      evalProfile: {
        mode: 'standard', rulesVersion: 'standard-2p-v1', engineVersion: '4.1.10', engineFingerprint,
        playerCount: 2, seedSalt, policyStats: false, maxRounds: 100, maxActions: 5000, stochastic: false, jobs,
      },
    }) + '\n';
    writeFileSync(statsFile, legacy + profiled('salt-a', 1, 'fp-1') + profiled('salt-b', 4, 'fp-2'));

    const modelsDir = join(tempDir, 'models');
    mkdirSync(modelsDir, { recursive: true });
    writeFileSync(join(modelsDir, A), 'zip');
    const result = spawnSync(
      process.execPath,
      ['script/generateArenaStats.mjs', '--stats-file', statsFile, '--out', outFile,
        '--leaderboard', join(tempDir, 'no-leaderboard.json'), '--models-dir', modelsDir,
        '--allow-incomplete'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(result.status, result.stderr).toBe(0);
    const payload = JSON.parse(readFileSync(outFile, 'utf8'));
    expect(payload.source.matchCount).toBe(3);
    expect(payload.modes.find((m: { id: string }) => m.id === 'standard').games).toBe(3);
    expect(payload.warnings.some((w: unknown) => String(w).includes('规则版本过滤'))).toBe(false);
  });
});

describe('deriveDetailStats：从 detail 派生玩法明细（fallback 口径）', () => {
  const detail = {
    final: {
      scores: {
        player_a: { headquartersDamage: 12, ownHqHp: 80, total: 999 },
        player_b: { headquartersDamage: 3, total: 100 },
      },
    },
    actions: [
      // 逐人模式被拒：尝试先记一条，runner 补偿的 end_turn 带 fallback 标记
      { seat: 'player_a', round: 1, action: { type: 'move' } },
      { seat: 'player_a', round: 1, action: { type: 'attack' } },
      { seat: 'player_a', round: 1, action: { type: 'end_turn' }, fallback: true, failed: true, error: 'boom' },
      // 同时回合：被拒尝试本身带 failed（没有 fallback 条目）
      { seat: 'player_b', round: 1, action: { type: 'deploy' }, failed: true },
      { seat: 'player_b', round: 1, action: { type: 'deploy' }, value: 0.5, entropy: 1 },
      { seat: 'player_b', round: 1, action: { type: 'end_turn' }, forced: true, value: 1.5, entropy: 3 },
      // 未知座位忽略
      { seat: 'player_c', round: 1, action: { type: 'move' } },
    ],
    events: [
      { type: 'control_point_captured', payload: { pointId: 'cp_1', owner: 'player_a', previousOwner: null } },
      { type: 'control_point_captured', payload: { pointId: 'cp_1', owner: 'player_b', previousOwner: 'player_a' } },
      { type: 'unit_moved', payload: { unitId: 'u1' } },
    ],
  };

  it('scoreBreakdown 去掉 total（scores 已存总分）', () => {
    const derived = deriveDetailStats(detail);
    expect(derived.scoreBreakdown.player_a).toEqual({ headquartersDamage: 12, ownHqHp: 80 });
    expect(derived.scoreBreakdown.player_b).toEqual({ headquartersDamage: 3 });
  });

  it('兜底 end_turn 不计入动作次数，只让 rejected 加一（被拒率分母不被稀释）', () => {
    const a = deriveDetailStats(detail).actionProfile.player_a;
    expect(a.total).toBe(2); // move + attack；fallback 的 end_turn 不算
    expect(a.byType).toEqual({ move: 1, attack: 1 });
    expect(a.rejected).toBe(1);
    expect(a.forcedEndTurn).toBeUndefined();
  });

  it('同时回合的被拒尝试计入次数，强制结束与 policy 样本各自汇总', () => {
    const derived = deriveDetailStats(detail);
    const b = derived.actionProfile.player_b;
    expect(b.total).toBe(3); // 被拒的 deploy + 成功的 deploy + 强制 end_turn
    expect(b.byType).toEqual({ deploy: 2, end_turn: 1 });
    expect(b.rejected).toBe(1);
    expect(b.forcedEndTurn).toBe(1);
    // player_a 全程没有 value/entropy → 该座为 null；player_b 两样本的均值/标准差。
    expect(derived.policyStats.player_a).toBeNull();
    expect(derived.policyStats.player_b).toEqual({
      samples: 2, valueMean: 1, valueStd: 0.5, entropyMean: 2, entropyStd: 1,
    });
  });

  it('控制点只统计占领总数与换手次数，逐点序列不进摘要', () => {
    expect(deriveDetailStats(detail).controlPoints).toEqual({ totalFlips: 1, totalCaptures: 2 });
  });

  it('detail 缺字段时返回空结构而不是抛错', () => {
    const derived = deriveDetailStats({});
    expect(derived.scoreBreakdown).toEqual({ player_a: {}, player_b: {} });
    expect(derived.actionProfile).toEqual({
      player_a: { byType: {}, total: 0 },
      player_b: { byType: {}, total: 0 },
    });
    expect(derived.controlPoints).toEqual({ totalFlips: 0, totalCaptures: 0 });
    expect(derived.policyStats).toBeNull();
  });
});

describe('算法档案版本', () => {
  it('只出当前版本档案，已下线的 verdict v1 不再出现', () => {
    const dir = makeModelsDir([A]);
    const { registry } = collectRegistry(dir);
    const profiles = buildModelProfiles({
      registry,
      modelsDir: dir,
      leaderboardJson: null,
      notesProfiles: new Map(),
      playedIds: new Set(),
    });
    expect(profiles.some(p => p.id === 'algo_verdict@v1')).toBe(false);
    expect(profiles.some(p => p.id === 'algo_verdict@v2')).toBe(true);
  });
});
