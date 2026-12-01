import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const FILES = ['public/play.js', 'public/play-m.js'];
const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function takeFn(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start, `缺少 ${name}`).toBeGreaterThan(-1);
  const end = source.indexOf('\n}', start);
  expect(end, `${name} 缺少收尾括号`).toBeGreaterThan(start);
  return source.slice(start, end + 2);
}

/** 玩家页没有回放导入，但接口 / SSE 的排名与分数仍可能被构造；切出真实渲染函数验证。 */
function loadScoreSecurity(file: string) {
  const source = read(file);
  const context: Record<string, any> = {
    PLAYER_IDS: ['player_a', 'player_b', 'player_c', 'player_d', 'player_e', 'player_f', 'player_g', 'player_h'],
    myPlayer: 'player_a',
    state: {
      players: { player_a: { status: 'active' }, player_b: { status: 'active' } },
      adjudication: { rankings: [null, { playerId: 'player_b', rank: 1 }] },
    },
    playerName: (id: string) => String(id),
    scoreTint: () => '#fff',
    isScoreRowOpen: () => false,
    scoreBreakdown: () => '',
    scoreRowOpen: new Map(),
  };
  context.globalThis = context;
  vm.createContext(context);
  const names = ['finiteNumber', 'esc', 'playerClass', 'formatScore', 'scoreRank', 'renderScoreRow', 'liveAdjudicationRankings', 'leadersFromGameOverPayload'];
  vm.runInContext(names.map(name => takeFn(source, name)).join('\n'), context);
  return context;
}

describe('player page score rendering security', () => {
  it('coerces the rank and sanitizes owner classes instead of injecting markup', () => {
    for (const file of FILES) {
      const h = loadScoreSecurity(file);
      const html = h.renderScoreRow('player_a', { total: 10 }, '<img src=x onerror=window.__xss=1>');
      expect(html, file).not.toContain('<img');
      expect(html, file).toContain('#—');
      expect(html, file).toContain('data-score-owner="player_a"');
      // owner 进 class 属性前只留字母 / 数字 / 短横线，不能闭合属性。
      const cls = h.playerClass('player_a" onmouseover="window.__xss=2');
      expect(cls, file).toMatch(/^[A-Za-z0-9-]+$/);
      expect(cls, file).not.toContain('"');
      expect(h.renderScoreRow('player_a', null, 1), file).toBe('');
      // 对象型数值不能通过 valueOf / toString 击穿 Number()。
      const evil = { valueOf: null, toString: null };
      expect(h.formatScore(evil), file).toBe('0');
      expect(() => h.renderScoreRow('player_a', { total: evil }, 1), file).not.toThrow();
      expect(() => h.renderScoreRow('player_a', { total: 10 }, evil), file).not.toThrow();
      expect(h.renderScoreRow('player_a', { total: 10 }, evil), file).toContain('#—');
    }
  });

  it('filters null ranking rows and survives a malformed game_over payload', () => {
    for (const file of FILES) {
      const h = loadScoreSecurity(file);
      expect(h.liveAdjudicationRankings(), file).toEqual([{ playerId: 'player_b', rank: 1 }]);
      expect(() => h.leadersFromGameOverPayload({ rankings: [null], scores: {} }), file).not.toThrow();
      expect(h.leadersFromGameOverPayload({ rankings: [null], scores: {} }), file).toEqual([]);
    }
  });
});
