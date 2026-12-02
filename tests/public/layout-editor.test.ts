import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function read(path: string): string {
  return readFileSync(path, 'utf-8');
}

describe('layout editor', () => {
  it('offers layout editing entry in settings on player and spectator pages', () => {
    for (const [page, entry] of [['public/play.html', 'public/play.js'], ['public/spectator.html', 'public/app.js']]) {
      const html = read(page);
      expect(html).toContain('id="btn-edit-layout"');
      expect(html).toContain('改变布局');
      expect(html).toContain('/layout-editor.css');
      // layout-editor 由桌面页入口 ESM import 引入（不再直接以 script 标签加载）。
      expect(read(entry)).toContain("import './layout-editor.js';");
    }
  });

  it('does not enable layout editing on mobile pages', () => {
    for (const file of ['public/play-m.html', 'public/spectator-m.html']) {
      const html = read(file);
      expect(html).not.toContain('/layout-editor.js');
      expect(html).not.toContain('/layout-editor.css');
      expect(html).not.toContain('btn-edit-layout');
    }
  });

  it('persists custom layouts only in localStorage with drag-drop and board resize', () => {
    const source = read('public/layout-editor.js');
    expect(source).toContain('localStorage.setItem(cfg.storageKey');
    expect(source).toContain('localStorage.getItem(cfg.storageKey');
    expect(source).toContain('tgLayout.play.v1');
    expect(source).toContain('tgLayout.spectator.v1');
    expect(source).toContain('dragover');
    expect(source).toContain('tg-board-resizer');
    expect(source).toContain('tg-zone-bottom');
    expect(source).toContain('tg-zone-left');
  });

  it('keeps a single page scrollbar with the capped event log as the sole exception', () => {
    for (const css of ['public/play.css', 'public/style.css']) {
      const source = read(css);
      const sidebarBlock = source.split('#sidebar {')[1]?.split('}')[0] ?? '';
      expect(sidebarBlock).not.toContain('overflow-y');
      expect(sidebarBlock).not.toContain('max-height');
      const eventsRule = source.split('#events {')[1]?.split('}')[0] ?? '';
      expect(eventsRule).toContain('max-height');
      expect(eventsRule).toContain('overflow-y: auto');
      expect(eventsRule).toContain('overscroll-behavior: contain');
    }
  });

  it('exposes grid columns through --tg-grid for zone placement', () => {
    expect(read('public/play.css')).toContain('var(--tg-grid');
    expect(read('public/style.css')).toContain('var(--tg-grid');
  });

  it('gives both sidebars the same width on the player and spectator pages', () => {
    const source = read('public/layout-editor.js');
    // 顺序：玩家页 left/right、观战页 left/right——同一页左右必须同宽，两页也保持同宽。
    const cols = [...source.matchAll(/(?:left|right)Col: '([^']+)'/g)].map(m => m[1]);
    expect(cols).toEqual(['300px', '300px', '300px', '300px']);
    for (const css of ['public/play.css', 'public/style.css']) {
      expect(read(css)).toContain('300px minmax(420px, auto) 300px');
    }
  });

  it('ships the player default layout as 回合/单位状态 left, 事件流 under the board, 排行榜/快捷操作/操作 right', () => {
    const source = read('public/layout-editor.js');
    const block = source.slice(source.indexOf('play: {'), source.indexOf('spectator: {'));
    // defaultState() 按 cards 声明顺序填充各分区，声明顺序即分区内的上下顺序
    const zones = [...block.matchAll(/id: '([\w-]+)',\s*selector: '[^']+',\s*defaultZone: '(\w+)'/g)]
      .map(m => `${m[2]}:${m[1]}`);
    expect(zones).toEqual([
      'left:turn-resources',
      'left:selection-panel',
      'bottom:event-log',
      'right:score-panel',
      'right:plan-panel',
      'right:quick-actions',
      'right:action-hints',
    ]);
  });

  it('stretches the selection panel to the zone width so unit stats are not squeezed', () => {
    for (const css of ['public/layout-editor.css', 'public/play.css']) {
      expect(read(css)).toMatch(/(?:\.tg-zone (?:#selection-panel|\.selection-panel)|\.selection-panel)\s*\{[^}]*width:\s*100%/s);
    }
  });

  it('ships the spectator default layout as 资源/查看单位 left, 当前事件/事件流 under the board, 回合/排行榜/对局操作 right', () => {
    const source = read('public/layout-editor.js');
    const block = source.slice(source.indexOf('spectator: {'), source.indexOf('function detectConfig'));
    // defaultState() 按 cards 声明顺序填充各分区，声明顺序即分区内的上下顺序
    const zones = [...block.matchAll(/id: '([\w-]+)',\s*selector: '[^']+',\s*defaultZone: '(\w+)'/g)]
      .map(m => `${m[2]}:${m[1]}`);
    expect(zones).toEqual([
      'left:resources',
      'left:selection-panel',
      'bottom:event-detail',
      'bottom:event-log',
      'right:turn-info',
      // 迷雾局的视野卡片也必须是可拖拽卡片
      'right:vision-switch',
      'right:score-panel',
      // 对局操作卡片固定排在分数排行榜之下
      'right:game-meta',
    ]);
  });

  it('stacks the bottom zone directly under the board instead of a second grid row', () => {
    const source = read('public/layout-editor.js');
    // 地图与底部卡片同在一个纵向中列里，网格只剩一行，底部卡片才不会被更高的侧栏顶开
    expect(source).toContain("centerCol.appendChild(boardEl)");
    expect(source).toContain('centerCol.appendChild(bottomZone)');
    expect(source).not.toMatch(/bottomZone\.style\.gridRow/);
    expect(source).not.toMatch(/boardEl\.style\.gridColumn/);
    const css = read('public/layout-editor.css');
    expect(css).toMatch(/\.tg-col-center\s*\{[^}]*flex-direction: column/);
    // .tg-zone 默认 align-self: start，在纵向列里会收成内容宽，底部卡片必须撑满列宽
    expect(css).toMatch(/\.tg-zone-bottom\s*\{[^}]*align-self: stretch/);
  });

  it('keeps card frame styles when cards are moved out of the sidebar', () => {
    for (const css of ['public/play.css', 'public/style.css']) {
      expect(read(css)).toContain('.tg-zone section');
      expect(read(css)).toContain('.tg-zone h3');
    }
  });
});
