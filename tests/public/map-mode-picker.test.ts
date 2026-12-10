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
      // 不改图只点「应用」不得把已选模式重置回默认模式
      expect(source, file).toContain("syncMapModeSelector(mapChanged ? availableMaps.find(item => item.id === mapId)?.preview?.mode : undefined)");
    }
    for (const file of ['public/play.html', 'public/play-m.html']) {
      const html = readFileSync(file, 'utf8');
      expect(html, file).toContain('id="map-mode-field"');
      expect(html, file).toContain('id="map-mode"');
    }
  });
});
