import { existsSync, readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
function fn(source: string, name: string) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(source);
  if (!match) throw new Error(`Missing ${name}`);
  return source.slice(match.index, source.indexOf('\n}', match.index) + 2);
}
function block(source: string, start: string, end: string) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`Missing block ${start}`);
  return source.slice(a, b);
}
function luminance(hex: string) {
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('second-batch frontend fixes', () => {
  it('13/62: strips spectatorToken, sends no referrer, and redirects before stylesheets', async () => {
    expect(existsSync(new URL('../../public/url-token.js', import.meta.url))).toBe(true);
    // @ts-expect-error Browser ESM helper has no declarations.
    const { stripSpectatorTokenFromUrl } = await import('../../public/url-token.js');
    const calls: unknown[][] = [];
    const win = {
      location: { pathname: '/spectator.html', search: '?gameId=g1&spectatorToken=secret&x=1', hash: '#step' },
      history: { replaceState: (...args: unknown[]) => calls.push(args) },
    };
    expect(stripSpectatorTokenFromUrl(win)).toBe('secret');
    expect(calls).toEqual([[null, '', '/spectator.html?gameId=g1&x=1#step']]);

    for (const file of ['public/app.js', 'public/spectator-m.js', 'public/play.js', 'public/play-m.js']) {
      const source = read(file);
      expect(source, file).toContain("from './url-token.js'");
      expect(source, file).toContain('stripSpectatorTokenFromUrl');
    }
    for (const file of ['public/play.html', 'public/play-m.html', 'public/spectator.html', 'public/spectator-m.html', 'public/map-editor.html']) {
      expect(read(file), file).toContain('<meta name="referrer" content="no-referrer" />');
    }
    for (const [file, target] of [['public/play.html', '/play-m.html'], ['public/spectator.html', '/spectator-m.html']] as const) {
      const html = read(file);
      expect(html.indexOf(`location.replace('${target}'`), file).toBeLessThan(html.indexOf('<link rel="stylesheet"'));
      expect(html).toContain('location.search + location.hash');
    }
  });

  it.each(['play.js', 'play-m.js'])('51: %s discards a late adjudication response after switching games', async file => {
    const source = read(`public/${file}`);
    const requests: Array<{ url: string; resolve: (v: unknown) => void }> = [];
    const fetch = vi.fn((url: string) => new Promise(resolve => requests.push({ url, resolve })));
    const context = createContext({ fetch, window: { FogView: { normalizeProjection: (v: unknown) => v } } });
    const run = (code: string) => new Script(code).runInContext(context);
    run(`
      let gameId = 'room-a'; let myToken = 'token-a';
      let state = { turn: { phase: 'active' }, plan: { committed: [], myQueue: [] }, adjudication: { score: 1 }, units: new Map() };
      ${block(source, '// 统一请求封装', 'async function loadMapList(')}
      ${block(source, 'const adjudicationRefreshes', 'function cellAt(')}
    `);
    const stale = run('refreshAdjudication()') as Promise<boolean>;
    // 切到 B 局并换上 B 的 state；B 的刷新不应被 A 的 singleflight 挡住。
    run(`gameId = 'room-b'; myToken = 'token-b';
      state = { turn: { phase: 'active' }, plan: { committed: ['b'], myQueue: [] }, adjudication: { score: 2 }, units: new Map() };`);
    const fresh = run('refreshAdjudication()') as Promise<boolean>;
    expect(requests.map(r => r.url)).toEqual(['/api/games/room-a', '/api/games/room-b']);
    const respond = async (index: number, data: unknown) => {
      requests[index]!.resolve({ ok: true, status: 200, text: async () => JSON.stringify(data), json: async () => data });
      for (let i = 0; i < 12; i++) await Promise.resolve();
    };
    await respond(0, { winner: 'player_a', result: { stale: true }, phase: 'game_over', adjudication: { score: 99 }, plan: { committed: ['a'], myQueue: [{ id: 'a' }] } });
    expect(await stale).toBe(false);
    expect(run('state')).toMatchObject({ adjudication: { score: 2 }, plan: { committed: ['b'] } });
    expect(run('state.winner')).toBeUndefined();
    await respond(1, { adjudication: { score: 3 }, plan: { committed: ['b', 'c'], myQueue: [] }, phase: 'active' });
    expect(await fresh).toBe(true);
    expect(run('state')).toMatchObject({ adjudication: { score: 3 }, plan: { committed: ['b', 'c'] } });
  });

  it('54: shared focus trap cycles, inerts background, restores focus, and handles Escape', () => {
    const listeners = new Map<string, Array<(e: any) => void>>();
    class El {
      children: El[] = []; parent: El | null = null; inert = false; tabIndex = 0; isConnected = true;
      classList = { add() {}, remove() {} };
      constructor(public id = '') {}
      append(...kids: El[]) { kids.forEach(k => { k.parent = this; this.children.push(k); }); }
      querySelectorAll() { return this.children.flatMap(c => [c, ...c.querySelectorAll()]); }
      getClientRects() { return [{}]; }
      focus() { document.activeElement = this; }
      contains(node: El) { return this === node || this.children.some(c => c.contains(node)); }
    }
    const trigger = new El('trigger');
    const background = new El('background');
    const root = new El('root');
    const first = new El('first'); const last = new El('last');
    root.append(first, last);
    const body = new El('body'); body.append(trigger, background, root);
    const document: any = {
      body, activeElement: trigger,
      addEventListener(type: string, cb: any) { listeners.set(type, [...(listeners.get(type) || []), cb]); },
      removeEventListener(type: string, cb: any) { listeners.set(type, (listeners.get(type) || []).filter(x => x !== cb)); },
      createElement: () => new El(),
    };
    const window: any = {};
    const context = createContext({ window, document, Node: El, requestAnimationFrame: (cb: any) => cb() });
    new Script(read('public/ui-dialog.js')).runInContext(context);
    expect(window.FocusTrap?.activate).toBeTypeOf('function');
    let escapes = 0;
    const deactivate = window.FocusTrap.activate(root, { initialFocus: first, onEscape: () => { escapes++; } });
    expect(document.activeElement).toBe(first);
    expect(background.inert).toBe(true);
    expect(trigger.inert).toBe(true);
    const key = (keyName: string, shiftKey = false) => {
      const event = { key: keyName, shiftKey, preventDefault: vi.fn(), stopPropagation: vi.fn(), target: document.activeElement };
      listeners.get('keydown')!.forEach(cb => cb(event));
      return event;
    };
    document.activeElement = last;
    key('Tab');
    expect(document.activeElement).toBe(first);
    key('Tab', true);
    expect(document.activeElement).toBe(last);
    key('Escape');
    expect(escapes).toBe(1);
    deactivate();
    expect(background.inert).toBe(false);
    expect(document.activeElement).toBe(trigger);

    for (const file of ['public/play.js', 'public/play-m.js']) {
      const source = read(file);
      expect(source, file).toContain('window.FocusTrap.activate(els.mapDialog');
      expect(source, file).toContain('window.FocusTrap.activate(els.botDialog');
    }
    for (const file of ['public/play-m.js', 'public/spectator-m.js']) {
      expect(read(file), file).toContain('window.FocusTrap.activate(drawer');
    }
    for (const file of ['public/play-m.html', 'public/spectator-m.html']) {
      expect(read(file), file).toMatch(/<aside id="drawer"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="drawer-title"/);
    }
  });

  it('58: status, toast and turn feedback are live regions without logging every event', () => {
    for (const file of ['public/play.html', 'public/play-m.html']) {
      const html = read(file);
      expect(html, file).toMatch(/id="conn-status"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
      expect(html, file).toMatch(/id="turn-badge"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
      expect(html, file).toMatch(/<toast id="toast" role="status" aria-live="polite" aria-atomic="true"><\/toast>/);
      expect(html, file).not.toMatch(/id="events"[^>]*aria-live/);
    }
    for (const file of ['public/spectator.html', 'public/spectator-m.html']) {
      const html = read(file);
      expect(html, file).toMatch(/id="turn-info"[^>]*role="status"[^>]*aria-live="polite"/);
      expect(html, file).not.toMatch(/id="events"[^>]*aria-live/);
    }
    expect(read('public/spectator.html')).toMatch(/id="status"[^>]*role="status"[^>]*aria-live="polite"/);
    expect(read('public/spectator-m.html')).toMatch(/id="status"[^>]*role="status"[^>]*aria-live="polite"/);
    for (const file of ['public/play.js', 'public/play-m.js', 'public/map-editor.js']) {
      const source = read(file);
      expect(source, file).toContain("t.setAttribute('role', type === 'err' ? 'alert' : 'status')");
      expect(source, file).toContain("t.setAttribute('aria-live', type === 'err' ? 'assertive' : 'polite')");
    }
  });

  it('59: muted small text reaches WCAG AA in all board stylesheets', () => {
    for (const file of ['public/play.css', 'public/play-m.css', 'public/style.css', 'public/spectator-m.css']) {
      const css = read(file);
      const muted = css.match(/--text-muted:\s*(#[0-9a-f]{6})/i)?.[1];
      expect(muted, file).toBeTruthy();
      expect(contrast(muted!, '#141c26'), file).toBeGreaterThanOrEqual(4.5);
      expect(css, file).not.toContain('#668495');
      expect(css, file).not.toContain('#456073');
      expect(css, file).not.toMatch(/\.score-term\.is-zero\s*\{\s*opacity:/);
      expect(css, file).toContain('.sel-coord, .sel-note { color: var(--text-muted);');
    }
  });

  it.each(['play.js', 'play-m.js'])('60: %s escapes entity/control-point numeric fields', file => {
    const source = read(`public/${file}`);
    const names = ['esc', 'finiteNumber', 'entityShortName', 'entityTokenClass', 'entityTokenMarkup', 'hpClass', 'statItem',
      'controlPointEffect', 'cpDeployEnabled', 'controlPointLabel', 'controlPointStats', 'renderEntityCard', 'renderControlPointCard',
      ...(file === 'play-m.js' ? ['renderSelectionSummary'] : [])];
    const constants = block(source, 'const UNIT_NAMES =', 'function entityTokenMarkup(');
    const context = createContext({ console });
    const run = (code: string) => new Script(code).runInContext(context);
    run(`
      const OWNER_COLOR = {};
      ${constants}
      let gameConfig = { balance: { controlPointIncome: 12, controlPointTypes: {} } };
      let playerNames = { player_a: 'A' };
      function playerClass(owner) { return owner || 'neutral'; }
      function playerName(owner) { return playerNames[owner] || owner || '中立'; }
      function deployFromHqEnabled() { return true; }
      ${names.map(name => fn(source, name)).join('\n')}
      globalThis.__api = { renderEntityCard, renderControlPointCard ${file === 'play-m.js' ? ', renderSelectionSummary' : ''} };
    `);
    const api = (context as any).__api;
    const evil = { type: 'scout', owner: 'player_a', q: '"><img src=x>', r: '<svg>', hp: '<b>hp</b>', maxHp: '"><img src=y>', attack: '<i>', defense: 2, moveRange: 3, attackRange: 1, healPower: 0, cost: 5 };
    const html = api.renderEntityCard(evil);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<svg>');
    expect(html).not.toContain('<b>hp</b>');
    const cpHtml = api.renderControlPointCard({ name: '据点', kind: 'supply', owner: null, q: '<x>', r: '"><img src=z>' });
    expect(cpHtml).not.toContain('<img');
    expect(cpHtml).not.toContain('<x>');
    if (api.renderSelectionSummary) {
      expect(api.renderSelectionSummary(evil)).not.toContain('<img');
      expect(api.renderSelectionSummary({ name: '据点', owner: null, q: '<x>', r: 0 })).not.toContain('<x>');
    }
  });

  it('52: canvas DPR helper caps ratio, sizes backing/CSS, transforms and round-trips points', async () => {
    expect(existsSync(new URL('../../public/canvas-dpr.js', import.meta.url))).toBe(true);
    // @ts-expect-error Browser ESM helper has no declarations.
    const dpr = await import('../../public/canvas-dpr.js');
    expect(dpr.canvasPixelRatio({ devicePixelRatio: 1 })).toBe(1);
    expect(dpr.canvasPixelRatio({ devicePixelRatio: 2 })).toBe(2);
    expect(dpr.canvasPixelRatio({ devicePixelRatio: 3 })).toBe(2);
    for (const ratio of [1, 2, 3]) {
      const canvas: any = { width: 0, height: 0, style: {} };
      const applied = dpr.resizeCanvasForDpr(canvas, 840, 630, { devicePixelRatio: ratio });
      expect(applied).toBe(Math.min(ratio, 2));
      expect(canvas.width).toBe(840 * applied);
      expect(canvas.height).toBe(630 * applied);
      expect(canvas.style.width).toBe('840px');
      const ctx = { setTransform: vi.fn() };
      dpr.applyCanvasDprTransform(ctx, applied);
      expect(ctx.setTransform).toHaveBeenCalledWith(applied, 0, 0, applied, 0, 0);
      const logical = { x: 123.5, y: 456.25 };
      const client = dpr.logicalPointToClient(logical, { left: 10, top: 20, width: 420, height: 315 }, 840, 630);
      expect(dpr.clientPointToLogical(client, { left: 10, top: 20, width: 420, height: 315 }, 840, 630)).toEqual(logical);
    }
    for (const file of ['public/play.js', 'public/play-m.js', 'public/app.js', 'public/spectator-m.js', 'public/map-editor.js']) {
      const source = read(file);
      expect(source, file).toContain("from './canvas-dpr.js'");
      expect(source, file).toContain('resizeCanvasForDpr');
      expect(source, file).toContain('applyCanvasDprTransform(ctx, canvasRatio)');
      expect(source, file).not.toMatch(/canvas\.width = layout\.width/);
      expect(source, file).not.toMatch(/els\.canvas\.width = layout\.width/);
    }
    const animation = read('public/board-animation.js');
    expect(animation).toContain('context.setTransform(ratio, 0, 0, ratio, 0, 0)');
    expect(animation).toContain('target.drawImage(canvas, 0, 0, logicalWidth, logicalHeight)');
  });
});
