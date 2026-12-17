// 观战令牌只允许短暂出现在分享链接里：页面读取后立即从地址栏移除，
// 避免留在浏览器历史、截图或后续复制的 URL 中。保留其它参数与 hash。
export function stripSpectatorTokenFromUrl(win = window) {
  try {
    const params = new URLSearchParams(win.location.search);
    const token = params.get('spectatorToken');
    if (token === null) return null;
    params.delete('spectatorToken');
    const query = params.toString();
    const next = `${win.location.pathname}${query ? `?${query}` : ''}${win.location.hash || ''}`;
    win.history.replaceState(null, '', next);
    return token;
  } catch {
    return null;
  }
}
