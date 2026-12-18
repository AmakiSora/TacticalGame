import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mapPreviewForMode, mapSupportedModes } from '../../public/map-modes.js';

const multi = {
  id: 'multi',
  supportedModes: ['standard', 'simultaneous', 'royale'],
  preview: { mode: 'standard', units: { infantry: { attack: 40 } }, supportedPlayerCounts: [2] },
  previews: {
    standard: { mode: 'standard', units: { infantry: { attack: 40 } }, supportedPlayerCounts: [2] },
    simultaneous: { mode: 'simultaneous', units: { infantry: { attack: 30 } }, supportedPlayerCounts: [2] },
    royale: { mode: 'royale', units: { infantry: { attack: 20 } }, supportedPlayerCounts: [2] },
  },
};

describe('multi-mode map picker helpers', () => {
  it('uses declared modes and keeps the map default as the fallback', () => {
    expect(mapSupportedModes(multi)).toEqual(['standard', 'simultaneous', 'royale']);
    expect(mapSupportedModes({ preview: { mode: 'annihilation' } })).toEqual(['annihilation']);
    expect(mapSupportedModes({ supportedModes: ['royale'], preview: { mode: 'simultaneous' } }))
      .toEqual(['simultaneous', 'royale']);
    expect(mapSupportedModes(null)).toEqual(['standard']);
  });

  it('puts the map default first regardless of declaration order', () => {
    // 声明顺序自由；选择器以 modes[0] 兜底，必须是地图默认模式而不是第一个声明项。
    expect(mapSupportedModes({ supportedModes: ['royale', 'standard'], preview: { mode: 'standard' } }))
      .toEqual(['standard', 'royale']);
    expect(mapSupportedModes({ supportedModes: ['fog', 'royale', 'simultaneous'], preview: { mode: 'royale' } }))
      .toEqual(['royale', 'fog', 'simultaneous']);
  });

  it('selects each mode preview and falls back safely for legacy responses', () => {
    expect(mapPreviewForMode(multi, 'standard').units.infantry.attack).toBe(40);
    expect(mapPreviewForMode(multi, 'simultaneous').units.infantry.attack).toBe(30);
    expect(mapPreviewForMode(multi, 'royale').units.infantry.attack).toBe(20);
    expect(mapPreviewForMode({ preview: multi.preview }, 'standard')).toBe(multi.preview);
    expect(mapPreviewForMode(null, 'royale')).toBeNull();
  });

  it('wires the selector, preview switching and create payload into both player pages', () => {
    for (const file of ['public/play.js', 'public/play-m.js']) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).toContain("from './map-modes.js'");
      expect(source, file).toContain('function syncMapModeSelector(preferredMode)');
      expect(source, file).toContain('mapSupportedModes(map)');
      expect(source, file).toContain('mapPreviewForMode(map, selectedMapMode())');
      expect(source, file).toContain('? { mode: selectedMapMode() } : {}');
      expect(source, file).toContain('!mapSupportedModes(map).includes(mapFilterMode)');
      expect(source, file).toContain('function randomSupportedModes()');
      expect(source, file).not.toContain("els.mapModeField.classList.toggle('hidden'");
      // 弹层按模式筛选后选图：已支持该模式时带回大厅；否则换图回到新图默认模式。
      expect(source, file).toContain('function selectMap(mapId, preferredMode = undefined)');
      expect(source, file).toContain("mapId === 'random' ? randomSupportedModes() : mapSupportedModes(map)");
      expect(source, file).toContain('syncMapModeSelector(preferredMode && modes.includes(preferredMode) ? preferredMode : mapDefaultMode)');
      expect(source, file).toContain("const preferredMode = mapId === 'random' ? undefined : (mapFilterMode || undefined);");
      expect(source, file).toContain('selectMap(mapId, preferredMode);');
    }
    for (const file of ['public/play.html', 'public/play-m.html']) {
      const html = readFileSync(file, 'utf8');
      expect(html, file).toContain('id="map-mode-field"');
      expect(html, file).toContain('id="map-mode"');
      expect(html, file).toContain('<div class="field" id="map-mode-field">');
      expect(html, file).not.toContain('<div class="field hidden" id="map-mode-field">');
    }
    const randomUi = readFileSync('public/random-map-ui.js', 'utf8');
    expect(randomUi).toContain("document.getElementById('map-select')?.value === 'random'");
    expect(randomUi).toContain('topMode.value = mode');
  });

  it('always reserves a desktop column for the mode selector while narrow screens stack', () => {
    const css = readFileSync('public/play.css', 'utf8');
    expect(css).toMatch(/\.create-row\s*\{[^}]*grid-template-columns: minmax\(0, 2fr\) minmax\(100px, 1fr\) minmax\(120px, auto\) 80px;/);
    expect(css).not.toContain('.create-row:has(#map-mode-field');
    expect(css).toMatch(/@media \(max-width: 720px\)[\s\S]*?\.create-row\s*\{[^}]*grid-template-columns: 1fr;/);
  });
});
