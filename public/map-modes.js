// 多模式地图的纯函数：桌面 / 手机建房页共用，避免两份口径漂移。
// 协议值（standard / royale / fog…）不变；展示名仍由页面的 mapModeLabel 统一处理。

/** 地图显式支持的模式；旧响应没有 supportedModes 时按默认模式处理。默认模式恒排首位，
 *  这样以 modes[0] 兜底的选择器初始值就是地图默认模式，而不受声明顺序影响。 */
export function mapSupportedModes(map) {
  const fallback = map?.preview?.mode || 'standard';
  const declared = Array.isArray(map?.supportedModes)
    ? map.supportedModes.filter(mode => typeof mode === 'string' && mode.length > 0)
    : [];
  const modes = [...new Set(declared)];
  if (!modes.length) return [fallback];
  const defaultIndex = modes.indexOf(fallback);
  if (defaultIndex > 0) modes.splice(defaultIndex, 1);
  if (defaultIndex !== 0) modes.unshift(fallback);
  return modes;
}

/** 指定模式的预览；单模式图或旧响应直接回退默认 preview。 */
export function mapPreviewForMode(map, mode) {
  if (!map) return null;
  return map.previews?.[mode] || map.preview || null;
}
