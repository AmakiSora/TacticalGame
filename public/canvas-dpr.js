// Canvas 逻辑坐标与 backing store 分离：绘制/命中始终使用 layout 的逻辑像素，
// backing store 按 min(devicePixelRatio, 2) 放大，CSS 尺寸保持逻辑宽。
export function canvasPixelRatio(win = window) {
  const ratio = Number(win?.devicePixelRatio);
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(ratio, 2) : 1;
}

export function resizeCanvasForDpr(canvas, logicalWidth, logicalHeight, win = window) {
  const ratio = canvasPixelRatio(win);
  canvas.width = Math.max(1, Math.round(logicalWidth * ratio));
  canvas.height = Math.max(1, Math.round(logicalHeight * ratio));
  if (canvas.style) {
    canvas.style.width = `${logicalWidth}px`;
    // 高度交给 intrinsic ratio + CSS height:auto，桌面端 max-width 收缩时不拉伸。
    canvas.style.height = 'auto';
  }
  return ratio;
}

export function applyCanvasDprTransform(ctx, ratio) {
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

export function clientPointToLogical(point, rect, logicalWidth, logicalHeight, border = {}) {
  const borderLeft = border.left || 0;
  const borderTop = border.top || 0;
  const borderRight = border.right || 0;
  const borderBottom = border.bottom || 0;
  const cssWidth = Math.max(1, rect.width - borderLeft - borderRight);
  const cssHeight = Math.max(1, rect.height - borderTop - borderBottom);
  return {
    x: (point.clientX - rect.left - borderLeft) * (logicalWidth / cssWidth),
    y: (point.clientY - rect.top - borderTop) * (logicalHeight / cssHeight),
  };
}

export function logicalPointToClient(point, rect, logicalWidth, logicalHeight, border = {}) {
  const borderLeft = border.left || 0;
  const borderTop = border.top || 0;
  const borderRight = border.right || 0;
  const borderBottom = border.bottom || 0;
  const cssWidth = Math.max(1, rect.width - borderLeft - borderRight);
  const cssHeight = Math.max(1, rect.height - borderTop - borderBottom);
  return {
    clientX: rect.left + borderLeft + point.x * (cssWidth / logicalWidth),
    clientY: rect.top + borderTop + point.y * (cssHeight / logicalHeight),
  };
}

// 跨显示器/浏览器缩放改变 DPR 时重设 backing store；resolution 媒体查询需按新值重新武装。
export function watchCanvasPixelRatio(onChange, win = window) {
  let query = null;
  const arm = () => {
    query = win.matchMedia?.(`(resolution: ${win.devicePixelRatio || 1}dppx)`);
    query?.addEventListener?.('change', handle, { once: true });
  };
  const handle = () => { onChange(); arm(); };
  arm();
  return () => query?.removeEventListener?.('change', handle);
}
