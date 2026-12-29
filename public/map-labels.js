// public/map-labels.js
// 地图显示名：统一取自 GET /api/maps（来源是 maps/*.json 的 name 字段）。
// 早期各页面各有一份手写 id→中文名表，新增地图忘了加就会露出英文 mapId
// （歼灭图 trench-run 曾因此在竞技场显示为「trench-run」），故改为运行时按权威清单加载。
//
// 虚拟随机图不在 maps/*.json 里（`GET /api/maps` 只列静态地图），所以内置一份标签；
// 与 src/api/arenaEval.ts 的 RANDOM_MAP_LABELS、src/config/randomMap.ts 的
// RANDOM_MAP_MODES 同规则，改文案要三处一起改。
const BUILTIN_LABELS = new Map([
  ['random', '随机图'],
  ['random-annihilation', '随机图（歼灭）'],
  ['random-simultaneous', '随机图（同时）'],
  ['random-royale', '随机图（歼灭+同时）'],
]);
let labels = new Map();
// 多模式图的 { 默认模式, 声明模式集合 }：分榜据此判断某张图在该模式下是不是「变体」。
let variants = new Map();
let pending = null;

/** 地图 id → 中文名；清单未加载或地图不在清单里时回退到内置标签，再退回 id。 */
export function mapLabel(id) {
  return labels.get(id) || BUILTIN_LABELS.get(id) || id;
}

/**
 * 该地图以 mode 运行时是否为「非默认模式变体」（如 trench-run 的歼灭+同时、dual-lanes 的同时模式）。
 * 清单未加载、单模式图或 mode 不是其声明模式时恒为 false，调用方照常显示地图名。
 */
export function isMapVariant(id, mode) {
  const entry = variants.get(id);
  return Boolean(entry && mode && mode !== entry.defaultMode && entry.modes.has(mode));
}

/** 加载地图名清单（并发调用共用同一个请求）；失败时保留 id 回退，不影响页面其余部分。 */
export function loadMapLabels() {
  if (!pending) {
    pending = fetch('/api/maps', { cache: 'no-store' })
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        const list = Array.isArray(data) ? data : (Array.isArray(data?.maps) ? data.maps : []);
        labels = new Map(list
          .filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && item.name)
          .map(item => [item.id, item.name]));
        variants = new Map(list
          .filter(item => item && typeof item.id === 'string' && typeof item.preview?.mode === 'string'
            && Array.isArray(item.supportedModes) && item.supportedModes.length > 1)
          .map(item => [item.id, {
            defaultMode: item.preview.mode,
            modes: new Set(item.supportedModes.filter(mode => typeof mode === 'string')),
          }]));
      })
      .catch(() => { /* 拉不到就显示 id，页面其余功能照常 */ });
  }
  return pending;
}
