import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const appJs = () => readFileSync('public/app.js', 'utf-8');
const versionJs = () => readFileSync('public/version.js', 'utf-8');
const expectedAppVersion = '4.1.10';

function sliceBetween(source: string, startText: string, endText: string): string {
  const start = source.indexOf(startText);
  if (start < 0) throw new Error(`missing ${startText}`);
  const end = source.indexOf(endText, start + startText.length);
  if (end < 0) throw new Error(`missing ${endText} after ${startText}`);
  return source.slice(start, end);
}

/** 切出真实的导出函数，用桩替换页面状态，验证导出内容本身。 */
function loadReplayExport(file: string, events: Array<Record<string, unknown>>): () => { events: Array<Record<string, unknown>> } {
  const source = readFileSync(file, 'utf-8').replace(/\r\n/g, '\n');
  const helper = sliceBetween(source, 'function replayEventForExport', '\nfunction buildReplayExport');
  const build = sliceBetween(source, 'function buildReplayExport', '\nfunction exportJson');
  const factory = new Function(
    'REPLAY_EXPORT_FORMAT', 'importedReplayMeta', 'gameSelect', 'replayMapId', 'playerNames',
    'allEvents', 'latestGameOverResult', 'replayExportStamp',
    `${helper}\n${build}\nreturn buildReplayExport;`,
  );
  return factory(
    'test-replay', null, { value: 'game-1' }, () => 'fog-harbor', {},
    events, () => null, () => '4.0.4',
  ) as () => { events: Array<Record<string, unknown>> };
}

describe('spectator import/export', () => {
  it('exports replay metadata with events and final result', () => {
    const source = appJs();

    expect(source).toContain('function buildReplayExport');
    expect(source).toContain('REPLAY_EXPORT_FORMAT');
    expect(source).toContain("APP_VERSION = window.APP_VERSION");
    expect(source).toContain('REPLAY_SCHEMA_VERSION = APP_VERSION');
    expect(source).toContain('format: REPLAY_EXPORT_FORMAT');
    expect(source).toContain('schemaVersion');
    expect(source).toContain('finalResult');
    expect(source).not.toMatch(/APP_VERSION = '\d+\.\d+\.\d+'/);
  });

  it('imports both replay objects and raw event arrays with validation', () => {
    const source = appJs();

    expect(source).toContain('function normalizeImportedReplay');
    expect(source).toContain('Array.isArray(data) ? data : data.events');
    expect(source).toContain('compareSemver(schemaVersion, REPLAY_SCHEMA_VERSION) > 0');
    expect(source).toContain('seq 重复或乱序');
    expect(source).toContain('回放包含不兼容的旧版 game_start 数据');
    expect(source).toContain('导入失败');
  });

  it('preserves imported replay metadata when exporting again', () => {
    const source = appJs();
    expect(source).toContain('importedReplayMeta');
    expect(source).toContain('gameId: importedReplayMeta?.gameId');
    expect(source).toContain('mapId: importedReplayMeta?.mapId');
    expect(source).toContain('finalResult: importedReplayMeta?.finalResult');
  });

  it('only exposes JSON replay export from the spectator page', () => {
    const html = readFileSync('public/spectator.html', 'utf-8');
    const source = appJs();

    expect(html).not.toContain('id="btn-export-html"');
    expect(source).not.toContain('function exportHtml');
    expect(source).not.toContain('btnExportHtml');
    expect(source).not.toContain('window.EMBEDDED_REPLAY=');
    expect(source).not.toContain('window.APP_VERSION=${JSON.stringify(APP_VERSION)}');
    expect(source).toContain('function exportJson');
    expect(source).not.toMatch(/version-badge">v\d+\.\d+\.\d+/);
  });

  it('strips spectator vision deltas from exported replays without mutating the live events', () => {
    const events = [
      { seq: 1, type: 'game_start', payload: { roundNumber: 1 }, vision: { player_a: ['0,0'], player_b: ['1,0'] } },
      { seq: 2, type: 'move', payload: { unitId: 'u1' } },
      { seq: 3, type: 'round_start', payload: { roundNumber: 2 }, vision: null },
    ];
    for (const file of ['public/app.js', 'public/spectator-m.js']) {
      const build = loadReplayExport(file, events);
      const exported = build();
      // docs/API.md：vision 只出现在观战响应里，导出的回放不携带。
      expect(exported.events, file).toHaveLength(3);
      expect(JSON.stringify(exported), file).not.toContain('vision');
      for (const event of exported.events) expect(event, file).not.toHaveProperty('vision');
      // 导出是浅拷贝剥离，不能改掉页面正在用的 allEvents（否则导出后回放视野会消失）。
      expect(events[0].vision, file).toEqual({ player_a: ['0,0'], player_b: ['1,0'] });
      expect(events[2].vision, file).toBeNull();
      expect(exported.events[0], file).not.toBe(events[0]);
      expect(exported.events[1], file).toBe(events[1]);
    }
  });

  it('defines the browser application version in one static file', () => {
    const source = versionJs();

    expect(source).toMatch(/window\.APP_VERSION = '\d+\.\d+\.\d+';/);
  });

  it('keeps every current application version source synchronized', () => {
    const packageJson = JSON.parse(readFileSync('package.json', 'utf-8'));
    const packageLock = JSON.parse(readFileSync('package-lock.json', 'utf-8'));
    const readme = readFileSync('README.md', 'utf-8');
    const skill = readFileSync('skill/SKILL.md', 'utf-8');

    expect(packageJson.version).toBe(expectedAppVersion);
    expect(packageLock.version).toBe(expectedAppVersion);
    expect(packageLock.packages[''].version).toBe(expectedAppVersion);
    expect(versionJs()).toContain(`window.APP_VERSION = '${expectedAppVersion}';`);
    expect(readme).toContain(`当前版本：\`${expectedAppVersion}\``);
    expect(skill).toContain(`app version \`${expectedAppVersion}\``);
  });
});
