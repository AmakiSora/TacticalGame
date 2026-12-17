import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { listMaps } from '../../src/config/loader.js';

// 4.1.2 起同时回合拆成「共享骨架 simultaneous.md」+「总部变体 simultaneous-hq.md」。
const SHARED_SKELETON = 'skill/simultaneous.md';
const MAP_ENTRY = 'skill/simultaneous-hq.md';
const SIMULTANEOUS_DOCS = [MAP_ENTRY, 'skill/review-simultaneous.md'] as const;

describe('simultaneous skill documentation', () => {
  it('covers every simultaneous map and gates map-specific sections by mapId', async () => {
    const simultaneousMaps = listMaps()
      .filter(map => map.supportedModes.includes('simultaneous'))
      .map(map => map.id)
      .sort();
    expect(simultaneousMaps).toEqual(['dual-lanes', 'longbow-gallery', 'mistpine', 'molten-throne', 'standoff']);

    for (const path of SIMULTANEOUS_DOCS) {
      const text = await readFile(path, 'utf8');
      expect(text, path).toContain('config.mode === "simultaneous"');
      expect(text, path).toContain('mapId');
      expect(text, path).not.toContain('game.config.mapId');
      for (const mapId of simultaneousMaps) {
        expect(text, `${path} must document ${mapId}`).toContain(`\`${mapId}\``);
      }
    }

    // 共享骨架按规则轴判定，不重复写逐图数值；逐图说明只在总部变体入口。
    const skeleton = (await readFile(SHARED_SKELETON, 'utf8')).replace(/\r\n/g, '\n');
    expect(skeleton).toContain('simultaneous');
    expect(skeleton).toContain("turn");
    expect(skeleton).not.toContain('Only when `game.mapId === "standoff"`');
    expect(skeleton).toContain('simultaneous-hq.md');

    const entry = await readFile(MAP_ENTRY, 'utf8');
    const review = await readFile('skill/review-simultaneous.md', 'utf8');
    expect(entry).toContain('game.mapId');
    expect(review).toContain('game_start.payload.mapId');
  });

  it('does not present standoff as the only simultaneous map', async () => {
    const [entry, review] = await Promise.all([
      readFile(MAP_ENTRY, 'utf8'),
      readFile('skill/review-simultaneous.md', 'utf8'),
    ]);

    expect(entry).not.toContain('map: `standoff`');
    expect(entry).toContain('Only when `game.mapId === "standoff"`');
    expect(entry).toContain('Only when `game.mapId === "molten-throne"`');
    expect(entry).toContain('Only when `game.mapId === "mistpine"`');
    expect(entry).toContain('Only when `game.mapId === "longbow-gallery"`');
    expect(entry).toContain('Only when `game.mapId === "dual-lanes"`');
    expect(review).not.toContain('当前专用地图为');
  });

  it('routes every preset to a shared skeleton plus its own layer', async () => {
    const skill = await readFile('skill/SKILL.md', 'utf8');
    expect(skill).toContain('`standard` → `standard.md` + `sequential.md`');
    expect(skill).toContain('`annihilation` → `annihilation.md` + `sequential.md`');
    expect(skill).toContain('`simultaneous` → `simultaneous-hq.md` + `simultaneous.md`');
    expect(skill).toContain('`royale` → `royale.md` + `simultaneous.md`');
    expect(skill).toContain('`fog` → `fog.md` + `simultaneous.md`');

    // 每个入口都必须把骨架指给 agent，否则模型会只读半个规则集。
    for (const [entry, skeleton] of [
      ['skill/standard.md', 'sequential.md'],
      ['skill/annihilation.md', 'sequential.md'],
      ['skill/simultaneous-hq.md', 'simultaneous.md'],
      ['skill/royale.md', 'simultaneous.md'],
      ['skill/fog.md', 'simultaneous.md'],
    ] as const) {
      const text = (await readFile(entry, 'utf8')).replace(/\r\n/g, '\n');
      expect(text, `${entry} must link ${skeleton}`).toContain(skeleton);
    }
  });

  it('keeps the shared checklist in the skeleton only, not copied into mode entries', async () => {
    // 入口只写自己那一层：骨架的清单 / 提交前检查正文不得在入口里再出现一份，否则两份权威会漂移，
    // agent 按 SKILL.md 同时拉两个文件时也会拿到重复清单。
    const skeleton = (await readFile(SHARED_SKELETON, 'utf8')).replace(/\r\n/g, '\n');
    const sharedBodies = ['## Planning checklist', '## Pre-commit sanity pass'].map(heading => {
      expect(skeleton).toContain(heading);
      return sectionBody(skeleton, heading);
    });
    for (const entry of ['skill/simultaneous-hq.md', 'skill/royale.md', 'skill/fog.md']) {
      const text = (await readFile(entry, 'utf8')).replace(/\r\n/g, '\n');
      for (const body of sharedBodies) {
        expect(text, `${entry} must not duplicate the skeleton checklist`).not.toContain(body);
      }
    }
  });

  it('extracts shared sections even when markdown is checked out with CRLF', () => {
    const markdown = '## Planning checklist\r\n- line one\r\n## Pre-commit sanity pass\r\n- line two\r\n';
    expect(sectionBody(markdown, '## Planning checklist')).toBe('- line one');
    expect(sectionBody(markdown, '## Pre-commit sanity pass')).toBe('- line two');
  });
});

/** 取 `## 标题` 到下一个二级标题之间的正文（去掉首尾空白）。 */
function sectionBody(markdown: string, heading: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const start = normalized.indexOf(`${heading}\n`);
  if (start < 0) return '';
  const rest = normalized.slice(start + heading.length);
  const end = rest.search(/\n## /);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}
