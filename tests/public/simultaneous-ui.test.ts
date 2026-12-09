import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('simultaneous mode UI', () => {
  const replayClients = [
    'public/play.js',
    'public/play-m.js',
    'public/app.js',
    'public/spectator-m.js',
  ];
  const spectatorClients = ['public/app.js', 'public/spectator-m.js'];
  const playerClients = ['public/play.js', 'public/play-m.js'];

  it('replays plan/round events on every board and labels attack misses', () => {
    for (const file of replayClients) {
      const source = read(file);
      expect(source).toContain("case 'round_start'");
      expect(source).toContain("case 'plan_committed'");
      expect(source).toContain("case 'round_resolved'");
      expect(source).toContain("case 'action_failed'");
      expect(source).toContain('p.hit === false');
      expect(source).toContain('p.unitType');
      expect(source).toContain('p.detail.fromQ');
    }
  });

  it('keeps simultaneous replay state player-neutral and counts AP per queue', () => {
    for (const file of spectatorClients) {
      const source = read(file);
      expect(source).toContain('actionsUsedByPlayer');
      expect(source).toContain('simultaneousStart');
      expect(source).toContain('recordActionPoint(s, p.owner, p)');
      expect(source).toContain('同时计划阶段');
    }
  });

  it('resets unit action flags when a new simultaneous round starts', () => {
    // 同时模式没有 reset_actions 事件：第一回合的 move/attack 会把客户端单位的
    // hasMoved/hasActed 置位，必须在 round_start（新计划阶段开启）时重置，
    // 否则第二回合起弹窗不再提供移动/攻击选项。
    for (const file of replayClients) {
      const source = read(file);
      const start = source.indexOf("case 'round_start'");
      expect(start).toBeGreaterThan(-1);
      const end = source.indexOf('break;', start);
      const block = source.slice(start, end);
      expect(block).toContain('hasMoved = false');
      expect(block).toContain('hasActed = false');
      expect(block).toContain('actionSpent = false');
    }
  });

  it('gates player interactions on the planning window in simultaneous mode', () => {
    for (const file of playerClients) {
      const source = read(file);
      expect(source).toContain('function canActNow()');
      // 谓词入口自带字面量（迷雾也走同时回合骨架），canActNow 经 isSimultaneous() 取用。
      expect(source).toContain('function isSimultaneous() {');
      expect(source).toContain("return mode === 'simultaneous' || mode === 'royale' || mode === 'fog';");
      const canAct = source.slice(source.indexOf('function canActNow()'), source.indexOf('function plannedStepsForUnit'));
      expect(canAct).toContain('isSimultaneous()');
      // 单位可跨行动点多次行动：不再有“每单位一个动作”的入队拦截。
      expect(source).not.toContain('unitHasPlannedAction');
      expect(source).not.toContain('plannedAlready');
      expect(source).toContain('function plannedStepsForUnit(unitId)');
      expect(source).toContain('projectedUnitOrigin');
      expect(source).toContain("state.players?.[myPlayer]?.status === 'active' && !iCommitted()");
    }
  });

  it('lets players queue wait steps and multi-action plans', () => {
    for (const file of playerClients) {
      const source = read(file);
      expect(source).toContain('/plan/wait');
      expect(source).toContain('/plan/reorder');
      expect(source).not.toContain('planActionRequest');
      expect(source).toContain('plan-wait');
      expect(source).toContain('计划已满');
      expect(source).toContain('第 ${i + 1} 个行动点');
      expect(source).toContain('队列顺序 = 行动点顺序');
    }
  });

  it('queues instead of executing: attack targets cells and every action reports queued', () => {
    for (const file of playerClients) {
      const source = read(file);
      // 桌面端点击变量为 hoverCell，移动端为 cell。
      const attackCellBody = file.includes('play-m.')
        ? '{ attackerId: selectedUnitId, q: cell.q, r: cell.r }'
        : '{ attackerId: selectedUnitId, q: hoverCell.q, r: hoverCell.r }';
      expect(source).toContain(attackCellBody);
      expect(source).toContain("isSimultaneous() && hit?.type === 'attack-radius'");
      expect(source).toContain('指令已入队');
    }
  });

  it('renders the plan queue panel with revoke support and commit status', () => {
    for (const file of playerClients) {
      const source = read(file);
      expect(source).toContain('function renderPlanPanel()');
      expect(source).toContain('function describePlanAction(a)');
      expect(source).toContain('/plan/revoke');
      expect(source).toContain('plan-revoke');
      expect(source).toContain("'确认行动'");
      expect(source).toContain('myPlanQueue()');
      expect(source).toContain('committedList()');
    }
    expect(read('public/play.html')).toContain('id="plan-panel"');
    expect(read('public/play-m.html')).toContain('id="plan-panel"');
    expect(read('public/play.css')).toContain('.plan-revoke');
    expect(read('public/play-m.css')).toContain('.plan-revoke');
  });

  it('shows colored circular submission indicators on player and spectator turn cards', () => {
    for (const file of [...playerClients, ...spectatorClients]) {
      const source = read(file);
      expect(source).toContain('turn-commit-status');
      expect(source).toContain('turn-commit-tag');
      expect(source).toContain('is-committed');
      expect(source).toContain('已提交');
    }
    for (const file of ['public/style.css', 'public/play.css', 'public/play-m.css', 'public/spectator-m.css']) {
      expect(read(file)).toContain('.turn-commit-icon');
    }
  });

  it('merges the sanitized server plan state into the local event state', () => {
    for (const file of playerClients) {
      const source = read(file);
      expect(source).toContain('data.plan.myQueue');
      expect(source).toContain('data.plan.committed');
      // 玩家页用 isSimultaneous()，观战页用 game_start 内的 simultaneousStart；两者都置空当前玩家。
      expect(source).toMatch(/currentPlayerId = (?:isSimultaneous\(\)|simultaneousStart) \? null : \(p\.firstPlayer \|\| s\.turn\.turnOrder\[0\] \|\| null\)/);
    }
  });

  it('labels the simultaneous map in the map picker', () => {
    for (const file of playerClients) {
      const source = read(file);
      expect(source).toContain('const modeLabel = mapModeLabel(map.preview?.mode);');
      const label = source.slice(source.indexOf('function mapModeLabel('), source.indexOf('function syncMapSelection('));
      expect(label).toContain("mode === 'simultaneous' ? '同时'");
      expect(label).toContain("mode === 'annihilation' ? '歼灭'");
      expect(label).toContain("? '歼灭+同时' : '顺序';");
    }
  });

  it('documents the simultaneous flow in the player hints', () => {
    const html = read('public/play.html');
    expect(html).toContain('同时模式');
    expect(html).toContain('统一同时结算');
  });
});
