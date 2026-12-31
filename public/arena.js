import './version.js';
import './ui-dialog.js';
import './error-text.js';
import { loadMapLabels, mapLabel, isMapVariant } from './map-labels.js';

/* AI 竞技场排行榜 — reads /data/arena-leaderboard.json only. */
(() => {
  const DATA_URL = '/data/arena-leaderboard.json';
  const STATUS_META = {
    recommended: { label: '当前推荐', cls: 'st-good' },
    legacy: { label: '历史', cls: 'st-muted' },
    retired: { label: '作废', cls: 'st-bad' },
    builtin: { label: '内置算法', cls: 'st-algo' },
  };
  const KIND_BADGE = {
    model: { label: '模型', cls: 'st-model' },
    algorithm: { label: '算法', cls: 'st-algo' },
  };

  const el = {
    generatedAt: document.getElementById('generated-at'),
    sourceCount: document.getElementById('source-count'),
    dateRange: document.getElementById('date-range'),
    loadStatus: document.getElementById('load-status'),
    btnReload: document.getElementById('btn-reload'),
    kpiGrid: document.getElementById('kpi-grid'),
    modeBar: document.getElementById('mode-bar'),
    playerBar: document.getElementById('board-player-bar'),
    boardModeHint: document.getElementById('board-mode-hint'),
    filterLeague: document.getElementById('filter-league'),
    filterKind: document.getElementById('filter-kind'),
    modelTable: document.getElementById('model-table'),
    modelHead: document.getElementById('model-head-row'),
    matrixPanel: document.getElementById('matrix-panel'),
    h2hHead: document.getElementById('h2h-head'),
    h2hBody: document.getElementById('h2h-body'),
    detailTitle: document.getElementById('detail-title'),
    detailBody: document.getElementById('detail-body'),
    methodBody: document.getElementById('method-body'),
    excludedBody: document.getElementById('excluded-body'),
  };

  /** @type {any} */
  let raw = null;
  let mode = null;
  let playerCount = 2;
  let league = 'all';
  let kindFilter = 'all';
  let selectedModel = null;
  let sort = { key: 'rating', dir: 'desc' };

  function modes() {
    return Array.isArray(raw?.modes) ? raw.modes : [];
  }

  /**
   * 模式展示名以本地口径为准（4.1.0 起「标准」→「顺序」、「大逃杀」→「歼灭+同时」），
   * JSON 里的 label 只在本地表没有该 id 时兜底：榜单 JSON 由有模型的机器重算，
   * 不能因为没重算就让页面继续显示旧名。与 src/api/arenaEval.ts 的 EVAL_MODES 同表。
   */
  const MODE_LABELS = { standard: '顺序模式', annihilation: '歼灭模式', simultaneous: '同时模式', royale: '歼灭+同时', fog: '迷雾+同时' };
  function modeLabelOf(item) {
    return MODE_LABELS[item?.id] || item?.label || item?.id || '';
  }

  function divisionForMode(modeId) {
    return (Array.isArray(raw?.divisions) ? raw.divisions : [])
      .find(item => item.mode === modeId) ?? null;
  }

  /** 一级页签只切换玩法模式；顺序模式内部再按双人/三人选择评分池。 */
  function playerScopes(modeId = mode) {
    const base = modes().find(item => item.id === modeId);
    if (!base) return [];
    const scopes = [{ ...base, playerCount: 2, scopeLabel: '双人' }];
    const division = divisionForMode(modeId);
    if (division) {
      scopes.push({
        ...division,
        id: `three:${division.id}`,
        label: `${modeLabelOf({ id: modeId })} · 三人`,
        playerCount: 3,
        scopeLabel: '三人',
      });
    }
    return scopes;
  }

  function currentMode() {
    const scopes = playerScopes();
    return scopes.find(scope => scope.playerCount === playerCount) || scopes[0] || null;
  }

  /** 当前评分池的规则模式 id（三人池的 id 形如 three:royale-3p-…，规则模式记在 mode 字段）。 */
  function currentModeId(scope = currentMode()) {
    if (!scope) return null;
    return scope.playerCount === 3 ? scope.mode : scope.id;
  }

  /**
   * 分榜里的地图名：多模式图在非默认模式的分榜里补上模式后缀（「战壕（歼灭+同时）」），
   * 与评估控制台的地图条目同一写法——同一张图的两种玩法不在页面上看着像同一种规则。
   */
  function boardMapLabel(mapId, modeId = currentModeId()) {
    const base = mapLabel(mapId);
    return modeId && isMapVariant(mapId, modeId) ? `${base}（${modeLabelOf({ id: modeId })}）` : base;
  }

  function setStatus(text, kind) {
    el.loadStatus.textContent = text;
    el.loadStatus.classList.remove('ok', 'err');
    if (kind) el.loadStatus.classList.add(kind);
  }

  function pct(n) {
    if (n == null || Number.isNaN(n)) return '—';
    return `${(n * 100).toFixed(1)}%`;
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, '&#39;');
  }

  function currentLeague() {
    return currentMode()?.maps?.[league] || null;
  }

  /** 每个参与者行的展示视图：合并 registry 元数据 + 排名 + 扁平化排序字段。 */
  function buildRows(ld) {
    const ordered = ld.models.slice().sort((a, b) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity));
    const rankById = new Map(ordered.map((m, i) => [m.id, m.games > 0 ? i + 1 : null]));
    return ld.models.map(m => {
      const meta = raw.registry[m.id] || {};
      return {
        ...m,
        rank: rankById.get(m.id),
        kind: meta.kind || 'model',
        short: meta.short || m.id,
        algorithm: meta.algorithm || '',
        description: meta.description || '',
        version: meta.version || '',
        trainDate: meta.trainDate || '',
        trainMap: meta.trainMap || '',
        opponentType: meta.opponentType || '',
        steps: meta.steps,
        deliveredSteps: meta.deliveredSteps ?? null,
        status: meta.status || 'legacy',
        statusNote: meta.statusNote || null,
        playerCount: currentMode()?.playerCount ?? 2,
        provisional: m.provisional === true,
        firstSeatRate: m.firstSeat?.winRate ?? null,
        secondSeatRate: m.secondSeat?.winRate ?? null,
      };
    });
  }

  /** 当前类型筛选下的行（评分表与对位矩阵共用；排名仍是全池排名）。 */
  function viewRows(ld) {
    const rows = buildRows(ld);
    return kindFilter === 'all' ? rows : rows.filter(r => r.kind === kindFilter);
  }

  function kindBadge(kind) {
    const b = KIND_BADGE[kind];
    return b ? `<span class="tag ${b.cls}">${b.label}</span> ` : '';
  }

  function sortRows(rows, s) {
    const mul = s.dir === 'asc' ? 1 : -1;
    return rows.slice().sort((a, b) => {
      const av = a[s.key];
      const bv = b[s.key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv) * mul;
      return (av - bv) * mul;
    });
  }

  function ratingCell(row) {
    if (row.rating == null) return '—';
    if (row.ratingLo == null || row.ratingHi == null) return String(row.rating);
    const lo = row.rating - row.ratingLo;
    const hi = row.ratingHi - row.rating;
    const ci = Math.round(Math.max(lo, hi));
    return `${row.rating}<span class="rating-ci">±${ci}</span>`;
  }

  function wldCell(row) {
    if (row.games === 0) return '—';
    return `<span class="win">${row.wins}</span>-<span class="loss">${row.losses}</span>-${row.draws}`;
  }

  function renderKpis(ld) {
    const rows = buildRows(ld);
    const rated = rows.filter(m => m.games > 0);
    const current = currentMode();
    const three = current?.playerCount === 3;
    const mapCount = Object.keys(current?.maps || {}).filter(key => key !== 'all').length;
    const modelCount = rated.filter(m => m.kind === 'model').length;
    const algoCount = rated.filter(m => m.kind === 'algorithm').length;
    const pairs = rated.length * (rated.length - 1) / 2;
    const target = pairs * mapCount * (raw.source.targetGamesPerPair || 24);
    const coverage = target > 0 ? Math.min(100, Math.round(ld.overview.games / target * 100)) : 0;
    const baseLabel = modeLabelOf(modes().find(item => item.id === mode)) || '—';
    // 双人（Bradley-Terry）与三人（Plackett-Luce）共用同名同序的 6 张卡，模式专属指标一律排在末尾。
    const cards = [
      {
        label: '当前模式',
        value: baseLabel,
        sub: three ? '三人局 · 独立评分池' : '双人局 · 独立评分池',
      },
      {
        label: '总局数',
        value: ld.overview.games,
        sub: three ? '计分：完整块' : '计分：全部对局',
      },
      {
        label: '参评者',
        value: rated.length,
        sub: three
          ? `内置算法 ${algoCount}`
          : [modelCount ? `RL 模型 ${modelCount}` : null, algoCount ? `算法 ${algoCount}` : null]
            .filter(Boolean).join(' · '),
      },
      { label: '平局率', value: pct(ld.overview.drawRate), sub: three ? '三座全并列' : '达到回合/动作上限' },
      {
        label: '平均回合',
        value: ld.overview.avgRounds ?? '—',
        sub: '单局 rounds 均值',
      },
      {
        label: '当前地图池',
        value: league === 'all' ? '全部' : boardMapLabel(league),
        sub: league === 'all' ? `${mapCount} 张图池化` : `${ld.overview.games} 局`,
      },
    ];
    if (three) {
      cards.push(
        {
          label: '完整 superblock',
          value: ld.overview.superblockCount ?? '—',
          sub: `残块 ${ld.overview.quarantinedSuperblocks ?? 0} · 20 块/人`,
        },
        { label: '唯一胜率', value: pct(ld.overview.uniqueWinRate), sub: '非并列头名的局占比' },
      );
    } else {
      cards.push({
        label: '局数覆盖度',
        value: target > 0 ? `${coverage}%` : '—',
        sub: target > 0 ? `${ld.overview.games} / 目标 ${target}` : '该模式暂无地图池',
      });
    }
    el.kpiGrid.innerHTML = cards
      .map(c => `<article class="kpi-card"><div class="label">${c.label}</div><div class="value">${c.value}</div><div class="sub">${c.sub || ''}</div></article>`)
      .join('');
  }

  function renderTable(rows) {
    const sorted = sortRows(rows, sort);
    const body = el.modelTable.querySelector('tbody');
    const current = currentMode();
    const three = current?.playerCount === 3;
    el.modelHead.innerHTML = three
      ? `<th data-sort="rank">#</th>
        <th data-sort="short">参与者</th>
        <th data-sort="version">版本</th>
        <th data-sort="rating" class="num">PL 评分</th>
        <th data-sort="games" class="num">计分局数</th>
        <th data-sort="uniqueWinRate" class="num">独胜率</th>
        <th data-sort="topGroupRate" class="num">头名率</th>
        <th data-sort="averageRank" class="num">平均名次</th>
        <th data-sort="placementScore" class="num">Placement</th>
        <th data-sort="wilson" class="num">Wilson 下界</th>
        <th data-sort="avgRounds" class="num">平均回合</th>
        <th data-sort="avgDecisionMs" class="num">平均决策耗时</th>`
      : `<th data-sort="rank">#</th>
        <th data-sort="short">参与者</th>
        <th data-sort="version">版本</th>
        <th data-sort="rating" class="num">评分</th>
        <th class="num">胜-负-平</th>
        <th data-sort="games" class="num">局数</th>
        <th data-sort="winRate" class="num">胜率</th>
        <th data-sort="wilson" class="num">Wilson 下界</th>
        <th data-sort="firstSeatRate" class="num">先手胜率</th>
        <th data-sort="secondSeatRate" class="num">后手胜率</th>
        <th data-sort="avgRounds" class="num">平均回合</th>
        <th data-sort="avgDecisionMs" class="num">平均决策耗时</th>`;
    if (!currentLeague()?.overview?.games) {
      body.innerHTML = `<tr><td colspan="12" class="muted" style="text-align:center;padding:24px">${three
        ? '该三人赛制暂无完整六局 superblock（残块不计分，可在评估控制台选择三人继续跑批）'
        : '该模式暂无对局数据（可在评估控制台选择该模式启动跑批）'}</td></tr>`;
      bindSortHeaders();
      return;
    }
    body.innerHTML = sorted
      .map(r => {
        const selected = selectedModel === r.id ? 'selected' : '';
        if (three) {
          return `<tr data-model="${escapeAttr(r.id)}" class="${selected}">
          <td class="num" data-label="排名">${r.rank ?? '—'}</td>
          <td class="model-name" data-label="参与者" title="${escapeAttr(r.id)}">${kindBadge(r.kind)}${escapeHtml(r.short)}${r.provisional ? ' <span class="tag st-muted">暂定</span>' : ''}</td>
          <td data-label="版本">${escapeHtml(r.version) || '—'}</td>
          <td class="num" data-label="PL 评分">${ratingCell(r)}</td>
          <td class="num" data-label="计分局数">${r.games || '—'}</td>
          <td class="num" data-label="独胜率">${pct(r.uniqueWinRate)}</td>
          <td class="num" data-label="头名率">${pct(r.topGroupRate)}</td>
          <td class="num" data-label="平均名次">${r.averageRank ?? '—'}</td>
          <td class="num" data-label="Placement">${r.placementScore == null ? '—' : r.placementScore.toFixed(3)}</td>
          <td class="num" data-label="Wilson 下界">${r.wilson == null ? '—' : pct(r.wilson)}</td>
          <td class="num" data-label="平均回合">${r.avgRounds ?? '—'}</td>
          <td class="num" data-label="平均决策耗时">${r.avgDecisionMs != null ? `${r.avgDecisionMs}ms` : '—'}</td>
        </tr>`;
        }
        return `<tr data-model="${escapeAttr(r.id)}" class="${selected}"${r.statusNote ? ` title="${escapeAttr(r.statusNote)}"` : ''}>
          <td class="num" data-label="排名">${r.rank ?? '—'}</td>
          <td class="model-name" data-label="参与者" title="${escapeAttr(r.id)}">${kindBadge(r.kind)}${escapeHtml(r.short)}</td>
          <td data-label="版本">${escapeHtml(r.version) || '—'}</td>
          <td class="num" data-label="评分">${ratingCell(r)}</td>
          <td class="num" data-label="胜-负-平">${wldCell(r)}</td>
          <td class="num" data-label="局数">${r.games || '—'}</td>
          <td class="num" data-label="胜率">${r.winRate == null ? '—' : `<span class="pill-rate">${pct(r.winRate)}</span>`}</td>
          <td class="num" data-label="Wilson 下界">${r.wilson == null ? '—' : pct(r.wilson)}</td>
          <td class="num" data-label="先手胜率">${pct(r.firstSeatRate)}<span class="rating-ci">(${r.firstSeat?.games ?? 0})</span></td>
          <td class="num" data-label="后手胜率">${pct(r.secondSeatRate)}<span class="rating-ci">(${r.secondSeat?.games ?? 0})</span></td>
          <td class="num" data-label="平均回合">${r.avgRounds ?? '—'}</td>
          <td class="num" data-label="平均决策耗时">${r.avgDecisionMs != null ? `${r.avgDecisionMs}ms` : '—'}</td>
        </tr>`;
      })
      .join('');
    bindSortHeaders();
  }

  function bindSortHeaders() {
    el.modelTable.querySelectorAll('th[data-sort]').forEach(th => {
      th.classList.toggle('sorted', th.dataset.sort === sort.key);
      th.onclick = () => {
        const key = th.dataset.sort;
        if (sort.key === key) {
          sort.dir = sort.dir === 'asc' ? 'desc' : 'asc';
        } else {
          sort = { key, dir: key === 'short' || key === 'version' ? 'asc' : 'desc' };
        }
        renderTable(viewRows(currentLeague()));
      };
    });
  }

  /** 胜率 → 红灰绿背景（0.5 为灰，偏离越远颜色越深）。 */
  function heatColor(wr) {
    if (wr == null) return '';
    const t = Math.min(1, Math.abs(wr - 0.5) * 2);
    if (wr >= 0.5) {
      const g = Math.round(120 + 60 * t);
      return `background: rgba(${Math.round(60 - 40 * t)},${g},${Math.round(70 - 20 * t)},${0.25 + 0.45 * t})`;
    }
    return `background: rgba(${Math.round(120 + 80 * t)},${Math.round(70 - 30 * t)},${Math.round(70 - 30 * t)},${0.25 + 0.45 * t})`;
  }

  function renderMatrix(ld) {
    const three = currentMode()?.playerCount === 3;
    if (el.matrixPanel) el.matrixPanel.hidden = three;
    if (three) return;
    if (!ld.overview?.games) {
      el.h2hHead.innerHTML = '<th class="model-col">参与者 \\ 对手</th>';
      el.h2hBody.innerHTML = '<tr><td class="muted" style="text-align:center;padding:24px">该模式暂无对局数据（可在评估控制台选择该模式启动跑批）</td></tr>';
      return;
    }
    const rows = viewRows(ld).filter(m => m.games > 0);
    const cols = rows.slice();
    // 列头用短名（v3.0.4 而非 v3.0.4@8.4M；算法取中文名）：宽矩阵的全名表头会把表格
    // 撑出横向滚动条；完整文件 id 保留在悬停提示里。短名撞车时回退全名。
    const nameCount = new Map();
    for (const c of cols) {
      const v = c.kind === 'model' ? c.short.split('@')[0] : c.short;
      nameCount.set(v, (nameCount.get(v) || 0) + 1);
    }
    const headerLabel = c => {
      const v = c.kind === 'model' ? c.short.split('@')[0] : c.short;
      return nameCount.get(v) > 1 ? c.short : v;
    };
    el.h2hHead.innerHTML = '<th class="model-col">参与者 \\ 对手</th>' +
      cols.map(c => `<th title="${escapeAttr(c.id)}">${escapeHtml(headerLabel(c))}</th>`).join('');
    el.h2hBody.innerHTML = rows
      .map(r => {
        const cells = cols.map(c => {
          if (c.id === r.id) return '<td class="self">·</td>';
          const v = r.vs[c.id];
          if (!v || v.games === 0) return '<td class="self">—</td>';
          const wr = v.winRate;
          const tip = `${r.short} ${v.wins}W/${v.games - v.wins - v.draws}L/${v.draws}D vs ${c.short}（${v.games} 局）`;
          return `<td style="${heatColor(wr)}" title="${escapeAttr(tip)}">${(wr * 100).toFixed(0)}</td>`;
        }).join('');
        return `<tr><td class="model-col" title="${escapeAttr(r.id)}"><strong>${escapeHtml(r.short)}</strong></td>${cells}</tr>`;
      })
      .join('');
  }

  function renderDetail(ld) {
    const rows = viewRows(ld);
    const row = rows.find(m => m.id === selectedModel);
    if (!row) {
      el.detailTitle.textContent = '点击评分榜行查看';
      el.detailBody.className = 'empty-block';
      el.detailBody.textContent = '未选择参与者';
      return;
    }
    el.detailTitle.textContent = `${row.short}（${row.id}）`;
    el.detailBody.className = '';
    if (row.playerCount === 3) {
      const seatRows = Object.entries(row.perSeat || {}).map(([seat, value]) => `<tr>
        <td data-label="座位">${escapeHtml(seat.replace('player_', '').toUpperCase())}</td>
        <td class="num" data-label="局数">${value.games}</td>
        <td class="num" data-label="独胜">${value.uniqueWins}</td>
        <td class="num" data-label="头名">${value.topGroupCount}</td>
        <td class="num" data-label="平均名次">${value.averageRank ?? '—'}</td>
        <td class="num" data-label="Placement">${value.placementScore == null ? '—' : value.placementScore.toFixed(3)}</td>
      </tr>`).join('');
      const mapRows = Object.entries(row.perMap || {}).sort((a, b) => b[1].games - a[1].games)
        .map(([map, value]) => `<tr>
          <td data-label="地图">${escapeHtml(boardMapLabel(map))}</td>
          <td class="num" data-label="局数">${value.games}</td>
          <td class="num" data-label="独胜">${value.uniqueWins}</td>
          <td class="num" data-label="头名">${value.topGroupCount}</td>
          <td class="num" data-label="平均名次">${value.averageRank ?? '—'}</td>
          <td class="num" data-label="Placement">${value.placementScore == null ? '—' : value.placementScore.toFixed(3)}</td>
        </tr>`).join('');
      el.detailBody.innerHTML = `
        <div class="detail-meta">
          <span>类型 <strong>内置规则算法</strong></span>
          <span>注册名 <strong>${escapeHtml(row.algorithm || row.id.replace(/^algo_/, '').replace(/@.*$/, ''))}</strong></span>
          <span>版本 <strong>${escapeHtml(row.version || '—')}</strong></span>
          <span>PL 评分 <strong>${ratingCell(row)}</strong></span>
          <span>完整 superblock <strong>${row.games ? Math.floor(row.games / 6) : 0}</strong></span>
          <span>状态 <strong>${row.provisional ? '暂定' : '已稳定'}</strong></span>
          <span style="flex-basis:100%">策略 <strong>${escapeHtml(row.description || '—')}</strong></span>
        </div>
        <div class="detail-cols">
          <div>
            <h3 style="margin: 6px 0;">分座位表现</h3>
            <div class="table-wrap"><table class="data-table compact">
              <thead><tr><th>座位</th><th class="num">局数</th><th class="num">独胜</th><th class="num">头名</th><th class="num">平均名次</th><th class="num">Placement</th></tr></thead>
              <tbody>${seatRows || '<tr><td colspan="6" class="muted">无计分局</td></tr>'}</tbody>
            </table></div>
          </div>
          <div>
            <h3 style="margin: 6px 0;">分地图表现</h3>
            <div class="table-wrap"><table class="data-table compact">
              <thead><tr><th>地图</th><th class="num">局数</th><th class="num">独胜</th><th class="num">头名</th><th class="num">平均名次</th><th class="num">Placement</th></tr></thead>
              <tbody>${mapRows || '<tr><td colspan="6" class="muted">无计分局</td></tr>'}</tbody>
            </table></div>
          </div>
        </div>`;
      return;
    }
    const stepText = row.steps == null
      ? 'best'
      : row.deliveredSteps != null && row.deliveredSteps !== row.steps
        ? `${row.deliveredSteps.toLocaleString()}（交付 best；文件名 ${row.steps.toLocaleString()} 为训练目标）`
        : row.steps.toLocaleString();
    const vsEntries = Object.entries(row.vs).sort((a, b) => b[1].games - a[1].games);
    const vsRows = vsEntries.map(([opp, v]) => {
      const oppShort = raw.registry[opp]?.short || opp;
      return `<tr>
        <td data-label="对手" title="${escapeAttr(opp)}">${escapeHtml(oppShort)}</td>
        <td class="num" data-label="局数">${v.games}</td>
        <td class="num win" data-label="胜">${v.wins}</td>
        <td class="num" data-label="平">${v.draws}</td>
        <td class="num" data-label="负">${v.games - v.wins - v.draws}</td>
        <td class="num" data-label="胜率">${v.winRate == null ? '—' : pct(v.winRate)}</td>
      </tr>`;
    }).join('');
    const mapEntries = Object.entries(row.perMap).sort((a, b) => b[1].games - a[1].games);
    const mapRows = mapEntries.map(([map, v]) => `<tr>
        <td data-label="地图">${escapeHtml(boardMapLabel(map))}</td>
        <td class="num" data-label="局数">${v.games}</td>
        <td class="num win" data-label="胜">${v.wins}</td>
        <td class="num" data-label="平">${v.draws}</td>
        <td class="num" data-label="胜率">${v.winRate == null ? '—' : pct(v.winRate)}</td>
      </tr>`).join('');
    const statusMeta = STATUS_META[row.status] || STATUS_META.legacy;
    const metaHtml = row.kind === 'algorithm'
      ? `
        <span>类型 <strong>内置规则算法</strong></span>
        <span>注册名 <strong>${escapeHtml(row.algorithm || row.id.replace(/^algo_/, '').replace(/@.*$/, ''))}</strong></span>
        <span>版本 <strong>${escapeHtml(row.version || '—')}</strong></span>
        <span>状态 <strong class="tag ${statusMeta.cls}">${statusMeta.label}</strong></span>
        <span style="flex-basis:100%">策略 <strong>${escapeHtml(row.description || '—')}</strong></span>`
      : `
        <span>版本 <strong>${escapeHtml(row.version)}</strong></span>
        <span>训练日期 <strong>${escapeHtml(row.trainDate)}</strong></span>
        <span>训练地图 <strong>${escapeHtml(mapLabel(row.trainMap))}</strong></span>
        <span>训练对手 <strong>${escapeHtml(row.opponentType)}</strong></span>
        <span>步数 <strong>${escapeHtml(stepText)}</strong></span>
        <span>状态 <strong class="tag ${statusMeta.cls}">${statusMeta.label}</strong>${row.statusNote ? ` · ${escapeHtml(row.statusNote)}` : ''}</span>`;
    el.detailBody.innerHTML = `
      <div class="detail-meta">${metaHtml}
      </div>
      <div class="detail-cols">
        <div>
          <h3 style="margin: 6px 0;">对各对手战绩</h3>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>对手</th><th class="num">局数</th><th class="num">胜</th><th class="num">平</th><th class="num">负</th><th class="num">胜率</th></tr></thead>
              <tbody>${vsRows || '<tr><td colspan="6" class="muted">无对局</td></tr>'}</tbody>
            </table>
          </div>
        </div>
        <div>
          <h3 style="margin: 6px 0;">分地图战绩</h3>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead><tr><th>地图</th><th class="num">局数</th><th class="num">胜</th><th class="num">平</th><th class="num">胜率</th></tr></thead>
              <tbody>${mapRows || '<tr><td colspan="5" class="muted">无对局</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  function renderMethod() {
    const m = raw.ratingMethod || {};
    const s = raw.source || {};
    const current = currentMode();
    const three = current?.playerCount === 3;
    const rulesNote = current?.rulesVersion ? ` · 赛制 ${escapeHtml(current.rulesVersion)}` : '';
    const lines = three
      ? [
        `<div><strong>评分模型</strong>：${escapeHtml(m.multiplayer || '并列感知 Plackett-Luce + L2 先验')}${rulesNote}</div>`,
        `<div><strong>计分单元</strong>：仅完整六局 superblock 进入评分；正反方向各三局座位轮换，每人每出生座位两次、先手两次，任意两者相对行动先后各三次。</div>`,
        `<div><strong>名次口径</strong>：同存活状态且同裁决分记为并列，枚举全部合法严格排列求似然；不使用伤害、座位或种子破平。</div>`,
        `<div><strong>置信区间</strong>：按地图 × 阵容分层的完整 superblock cluster bootstrap；残块只隔离展示，不进入评分。</div>`,
        `<div><strong>参评边界</strong>：三人榜与双人 Bradley-Terry 分池；现有单对手观测 RL 模型不参加三人局。</div>`,
        `<div><strong>数据范围</strong>：三人原始记录 ${s.multiplayerMatchCount ?? 0} 局 · ${s.dateMin ?? '—'} → ${s.dateMax ?? '—'}。</div>`,
      ]
      : [
        `<div><strong>评分模型</strong>：${escapeHtml(m.model || '—')}</div>`,
        `<div><strong>模式隔离</strong>：不同玩法模式使用独立评分池，榜单只在当前模式内比较；模式之间不共享评分。</div>`,
        `<div><strong>先验</strong>：${escapeHtml(m.prior || '—')}</div>`,
        `<div><strong>Elo 映射</strong>：${escapeHtml(m.scale || '—')}</div>`,
        `<div><strong>置信区间</strong>：${escapeHtml(m.ci || '—')}</div>`,
        `<div><strong>对战协议</strong>：确定性策略，每两局共享同一随机图种子并交换座位（配对换座），消除先手与地图偏差。</div>`,
        `<div><strong>数据范围</strong>：${s.matchCount ?? 0} 局 · ${s.dateMin ?? '—'} → ${s.dateMax ?? '—'} · 每对目标 ${s.targetGamesPerPair ?? '—'} 局/图。</div>`,
      ];
    el.methodBody.className = '';
    el.methodBody.innerHTML = lines.map(l => `<p style="margin:6px 0">${l}</p>`).join('');
  }

  function renderExcluded() {
    const list = raw.excluded || [];
    if (!list.length) {
      el.excludedBody.className = 'empty-block';
      el.excludedBody.textContent = '无';
      return;
    }
    el.excludedBody.className = '';
    el.excludedBody.innerHTML = `<div class="table-wrap"><table class="data-table compact">
      <thead><tr><th>模型</th><th>版本</th><th>原因</th></tr></thead>
      <tbody>${list.map(x => `<tr>
        <td class="model-name" title="${escapeAttr(x.id)}">${escapeHtml(raw.registry[x.id]?.short || x.id)}</td>
        <td>${escapeHtml(x.version)}</td>
        <td class="muted">${escapeHtml(x.reason)}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  function populateModeBar() {
    el.modeBar.innerHTML = modes().map(item => {
      const active = item.id === mode;
      const division = divisionForMode(item.id);
      const games = (item.maps?.all?.overview?.games ?? 0)
        + (division?.maps?.all?.overview?.games ?? 0);
      return `<button type="button" class="mode-tab${active ? ' active' : ''}" data-mode="${escapeAttr(item.id)}" role="tab" aria-selected="${active}">
        <span>${escapeHtml(modeLabelOf(item))}</span><span class="mode-count">${games}</span>
      </button>`;
    }).join('');
    populatePlayerBar();
    const current = currentMode();
    el.boardModeHint.textContent = current?.playerCount === 3
      ? `${current.label} · 并列感知 Plackett-Luce · 仅完整六局双向 superblock 计分`
      : current
        ? `${current.label} · Bradley-Terry MLE · 平局记 0.5 · 排名列固定为模式内排名`
        : 'Bradley-Terry MLE · 平局记 0.5 · 各模式独立评分';
  }

  function populatePlayerBar() {
    const scopes = playerScopes();
    el.playerBar.hidden = scopes.length < 2;
    if (scopes.length < 2) {
      el.playerBar.innerHTML = '';
      return;
    }
    el.playerBar.innerHTML = scopes.map(scope => {
      const active = scope.playerCount === playerCount;
      const games = scope.maps?.all?.overview?.games ?? 0;
      return `<button type="button" class="mode-tab${active ? ' active' : ''}" data-player-count="${scope.playerCount}" role="tab" aria-selected="${active}">
        <span>${escapeHtml(scope.scopeLabel)}</span><span class="mode-count">${games}</span>
      </button>`;
    }).join('');
  }

  function populateLeagueSelect() {
    const current = currentMode();
    const maps = Object.keys(current?.maps || {}).filter(key => key !== 'all');
    if (league !== 'all' && !maps.includes(league)) league = 'all';
    el.filterLeague.innerHTML = ['all', ...maps]
      .map(map => `<option value="${escapeAttr(map)}"${map === league ? ' selected' : ''}>${map === 'all' ? '全部地图' : escapeHtml(boardMapLabel(map))}</option>`)
      .join('');
  }

  function renderAll() {
    // 方法论随模式/人数切换重绘：它按当前评分池取文案，放在最前面保证空榜单也不留旧文案。
    renderMethod();
    const ld = currentLeague();
    if (!ld) return;
    if (currentMode()?.playerCount === 3) {
      kindFilter = 'algorithm';
      el.filterKind.value = 'algorithm';
      el.filterKind.disabled = true;
    } else {
      el.filterKind.disabled = false;
    }
    renderKpis(ld);
    renderTable(viewRows(ld));
    renderMatrix(ld);
    renderDetail(ld);
  }

  async function loadData() {
    setStatus('加载中…');
    // 地图中文名先就位，再渲染榜单/地图筛选（否则会先出现英文 mapId）。
    await loadMapLabels();
    try {
      const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      raw = await res.json();
      el.generatedAt.textContent = raw.generatedAt ? new Date(raw.generatedAt).toLocaleString() : '—';
      el.sourceCount.textContent = (raw.source?.matchCount ?? 0) + (raw.source?.multiplayerMatchCount ?? 0);
      el.dateRange.textContent = raw.source?.dateMin
        ? `${raw.source.dateMin} → ${raw.source.dateMax ?? ''}`
        : '—';
      if (!mode || !modes().some(item => item.id === mode)) {
        mode = modes().find(item => item.maps?.all?.overview?.games > 0)?.id || modes()[0]?.id || null;
      }
      if (!playerScopes().some(scope => scope.playerCount === playerCount)) playerCount = 2;
      league = 'all';
      selectedModel = null;
      populateModeBar();
      populateLeagueSelect();
      renderAll();
      renderExcluded();
      const warnings = raw.warnings || [];
      if (!raw.source?.matchCount && !raw.source?.multiplayerMatchCount) {
        setStatus('暂无对局数据', 'err');
      } else if (warnings.length) {
        setStatus(`已加载（${warnings.length} 条警告）`, 'err');
      } else {
        setStatus('已加载', 'ok');
      }
    } catch (err) {
      setStatus(`加载失败：${window.ErrorText.describe(err)}`, 'err');
    }
  }

  el.btnReload.addEventListener('click', loadData);
  el.modeBar.addEventListener('click', event => {
    const button = event.target.closest('.mode-tab[data-mode]');
    if (!button) return;
    if (button.dataset.mode === mode && playerCount === 2) return;
    mode = button.dataset.mode;
    playerCount = 2;
    league = 'all';
    kindFilter = 'all';
    el.filterKind.value = 'all';
    selectedModel = null;
    populateModeBar();
    populateLeagueSelect();
    renderAll();
  });
  el.playerBar.addEventListener('click', event => {
    const button = event.target.closest('.mode-tab[data-player-count]');
    if (!button) return;
    const next = Number(button.dataset.playerCount) === 3 ? 3 : 2;
    if (next === playerCount) return;
    playerCount = next;
    league = 'all';
    kindFilter = next === 3 ? 'algorithm' : 'all';
    el.filterKind.value = kindFilter;
    selectedModel = null;
    populateModeBar();
    populateLeagueSelect();
    renderAll();
  });
  el.filterLeague.addEventListener('change', () => {
    league = el.filterLeague.value;
    if (!currentMode()?.maps?.[league]) league = 'all';
    selectedModel = null;
    renderAll();
  });
  el.filterKind.addEventListener('change', () => {
    kindFilter = el.filterKind.value;
    selectedModel = null;
    renderAll();
  });
  el.modelTable.addEventListener('click', event => {
    const tr = event.target.closest('tr[data-model]');
    if (!tr) return;
    selectedModel = tr.dataset.model;
    renderTable(viewRows(currentLeague()));
    renderDetail(currentLeague());
  });
  el.modelTable.querySelectorAll('th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (sort.key === key) {
        sort.dir = sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        sort = { key, dir: key === 'short' || key === 'version' ? 'asc' : 'desc' };
      }
      renderTable(viewRows(currentLeague()));
    });
  });

  loadData();

  /* ===== 页内页签：模型榜单（默认）/ 玩法统计 / 模型档案 / 评估控制台（#stats、#models、#console 直达） ===== */
  const tabButtons = document.querySelectorAll('.tab-bar .tab');
  const tabPanes = {
    board: document.getElementById('tab-board'),
    stats: document.getElementById('tab-stats'),
    models: document.getElementById('tab-models'),
    console: document.getElementById('tab-console'),
  };

  function switchTab(name, updateHash = true) {
    if (!tabPanes[name]) name = 'board';
    for (const btn of tabButtons) {
      const active = btn.dataset.tab === name;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const [paneName, pane] of Object.entries(tabPanes)) pane.hidden = paneName !== name;
    if (updateHash) {
      history.replaceState(null, '', name === 'board' ? window.location.pathname + window.location.search : `#${name}`);
    }
  }

  for (const btn of tabButtons) btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  {
    const initialTab = window.location.hash.slice(1);
    if (initialTab && tabPanes[initialTab]) switchTab(initialTab, false);
  }

  /* ===== 评估控制台：网页启动 round_robin.py 跑批（模型 × 算法混合循环赛） ===== */
  const evalEl = {};
  for (const id of ['eval-status-pill', 'eval-modes', 'eval-mode-hint', 'eval-maps', 'eval-algos', 'eval-models', 'eval-model-all', 'eval-model-none',
    'eval-model-count', 'eval-players', 'eval-player-hint', 'eval-games', 'eval-jobs', 'eval-salt', 'eval-dry', 'eval-start', 'eval-stop',
    'eval-control-token', 'eval-save-token', 'eval-token-state',
    'eval-regen', 'eval-clear', 'eval-msg', 'eval-progress-wrap', 'eval-progress-fill', 'eval-progress-text', 'eval-output',
    'eval-task-panel', 'eval-task-title', 'eval-task-state', 'eval-task-elapsed', 'eval-task-fill', 'eval-task-text', 'eval-task-output',
    'eval-tab-btn', 'eval-mini-strip', 'eval-mini-text', 'eval-mini-go']) {
    evalEl[id] = document.getElementById(id);
  }

  let evalStatus = null;
  let evalPrevRunning = false;
  // 维护任务（重算榜单 / 清空旧局）的上一次状态：用于在 running → 结束的瞬间刷新数据/提示。
  let auxPrevStatus = null;
  // 本次清空旧局的范围描述：任务完成提示里带上它（与确认弹窗同口径）。
  let pendingClearScope = '';
  // 保存控制令牌后的“已保存”提示：等第一次成功取到状态就自动让位，避免长期占着消息位。
  let evalTokenNoticePending = false;
  let evalModels = [];
  let evalAlgos = [];
  let evalModeCatalog = [];
  let evalMode = 'standard';
  let evalPlayerCount = 2;
  let renderedParticipantsMode = null;
  // status 接口会返回 modeCatalog；这里的列表只是首屏兜底，收到 status 后以服务端为准。
  const EVAL_FALLBACK_MAPS = ['random', 'default', 'breach', 'danger-close', 'dual-lanes'];
  let renderedMapSig = '';

  const EVAL_PILL = {
    idle: { text: '空闲', cls: '' },
    running: { text: '运行中', cls: 'ok' },
    finished: { text: '已完成', cls: 'ok' },
    failed: { text: '失败', cls: 'err' },
    stopped: { text: '已停止', cls: '' },
    interrupted: { text: '已中断', cls: 'err' },
  };

  function readStoredControlToken() {
    try {
      return localStorage.getItem('autoControlToken') || '';
    } catch {
      return '';
    }
  }

  function controlHeaders() {
    const token = readStoredControlToken();
    return token ? { 'x-control-token': token } : {};
  }

  /** 令牌只存在本机浏览器（与 play/spectator 页同一个 key），输入框仅做编辑入口。 */
  function updateControlTokenState() {
    const token = readStoredControlToken();
    if (evalEl['eval-token-state']) {
      evalEl['eval-token-state'].textContent = token ? `已保存 · ${token.length} 字符` : '未设置（仅本机免令牌）';
    }
  }

  function syncControlTokenField() {
    if (evalEl['eval-control-token']) evalEl['eval-control-token'].value = readStoredControlToken();
    updateControlTokenState();
  }

  function evalMsg(text, kind) {
    evalEl['eval-msg'].textContent = text || '';
    evalEl['eval-msg'].classList.toggle('eval-msg-err', kind === 'err');
  }

  /* ===== 清空旧局：弹窗里按模式/地图/参与者筛选，试跑预览命中数后归档清空 ===== */
  const EVAL_FALLBACK_MODES = [
    ['standard', '顺序模式'], ['annihilation', '歼灭模式'],
    ['simultaneous', '同时模式'], ['royale', '歼灭+同时'], ['fog', '迷雾+同时'],
  ];

  function describeClearScope(filter) {
    const parts = [];
    if (filter.mode) parts.push(`模式=${evalModeCatalog.find(item => item.id === filter.mode)?.label || filter.mode}`);
    if (filter.map) parts.push(`地图=${boardMapLabel(filter.map, filter.mode || null)}`);
    if (filter.participant) parts.push(`参与者=${filter.participant}`);
    return parts.length ? parts.join(' 且 ') : '全部对局';
  }

  function currentEvalMode() {
    return evalModeCatalog.find(item => item.id === evalMode) || evalModeCatalog[0] || null;
  }

  function currentEvalMaps() {
    // 服务端目录项自带 label（maps/*.json 的 name）；首屏兜底只有 id，交给 mapLabel 补名。
    const maps = currentEvalMode()?.maps || EVAL_FALLBACK_MAPS.map(id => ({ id }));
    return maps.filter(item => {
      const counts = typeof item === 'string' ? [2] : item.playerCounts;
      return !Array.isArray(counts) || counts.includes(evalPlayerCount);
    });
  }

  function evalAlgosForMode() {
    return evalAlgos.filter(a => (Array.isArray(a.modes) ? a.modes : ['standard']).includes(evalMode)
      && (Array.isArray(a.playerCounts) ? a.playerCounts : [2]).includes(evalPlayerCount));
  }

  function evalModelsForMode() {
    if (evalPlayerCount !== 2) return [];
    return evalModels.filter(m => (Array.isArray(m.modes) ? m.modes : ['standard']).includes(evalMode));
  }

  function updateEvalStartState() {
    const current = currentEvalMode();
    const unsupported = Boolean(current && !current.supported);
    const { algos, models } = checkedParticipants();
    const selectedAlgoCount = algos.length || models.length ? algos.length : evalAlgosForMode().length;
    const needsMoreAlgorithms = Boolean(
      current && !unsupported && (
        evalPlayerCount === 3 ? selectedAlgoCount < 3
          : current.id !== 'standard' && selectedAlgoCount < 2),
    );
    evalEl['eval-start'].disabled = evalStatus?.status === 'running' || unsupported || needsMoreAlgorithms;
    evalEl['eval-start'].title = unsupported
      ? (current.reason || '该模式暂不支持跑批')
      : needsMoreAlgorithms
        ? (evalPlayerCount === 3
          ? '三人跑批至少需要选择 3 个不同算法，且同一算法不能重复占座'
          : '该模式至少需要选择 2 个参评算法（暂无 RL 模型）')
        : '';
  }

  /** 已接入三人跑批的模式；与后端 `THREE_PLAYER_EVAL_MODES`、
   *  `rl/evaluation/round_robin.py` 的 `THREE_PLAYER_MODES` 同口径。 */
  const EVAL_THREE_PLAYER_MODES = ['standard', 'annihilation', 'simultaneous', 'royale', 'fog'];

  const EVAL_PLAYER_OPTIONS = [
    { value: 2, label: '双人（Bradley-Terry）', hint: '双人局 · Bradley-Terry 两两比较排名 · 模型与内置算法按当前模式参评' },
    { value: 3, label: '三人（独立 PL 分榜）', hint: '三人局 · 独立 Plackett-Luce 榜与六局双向轮换 · 顺序/歼灭/同时/歼灭+同时/迷雾+同时模式的内置算法参评，至少 3 个' },
  ];

  function renderEvalPlayerBar() {
    evalEl['eval-players'].innerHTML = EVAL_PLAYER_OPTIONS.map(option => {
      const active = option.value === evalPlayerCount;
      return `<button type="button" class="mode-tab${active ? ' active' : ''}" data-eval-players="${option.value}" role="tab" aria-selected="${active}">${escapeHtml(option.label)}</button>`;
    }).join('');
    evalEl['eval-player-hint'].textContent = EVAL_PLAYER_OPTIONS.find(option => option.value === evalPlayerCount)?.hint || '';
  }

  function renderEvalModeBar() {
    const visible = evalPlayerCount === 3
      ? evalModeCatalog.filter(item => EVAL_THREE_PLAYER_MODES.includes(item.id))
      : evalModeCatalog;
    evalEl['eval-modes'].innerHTML = visible.map(item => {
      const active = item.id === currentEvalMode()?.id;
      const label = item.supported ? item.label : `${item.label}（暂不支持）`;
      return `<button type="button" class="mode-tab${active ? ' active' : ''}${item.supported ? '' : ' unsupported'}" data-eval-mode="${escapeAttr(item.id)}" role="tab" aria-selected="${active}">${escapeHtml(label)}</button>`;
    }).join('');
    const current = currentEvalMode();
    evalEl['eval-mode-hint'].textContent = evalPlayerCount === 3
      ? `${current?.label || '三人'} · 独立 PL 榜 · 仅 ${evalAlgosForMode().length} 个算法已通过三人准入`
        + (evalAlgosForMode().length < 3 ? ' · 不足 3 个，无法组批' : '')
      : current
        ? current.supported
          ? `${current.maps?.length ?? 0} 张地图 · 该模式独立榜单与评分`
            + (current.id !== 'standard' ? ' · 仅内置算法（RL 模型暂只支持顺序模式）' : '')
            + (current.id !== 'standard' && evalAlgos.length > 0 && evalAlgosForMode().length < 2
              ? ' · 该模式目前只有 1 个算法，等第二个算法落地后才能组批'
              : '')
          : (current.reason || '该模式暂不支持跑批')
        : '';
    updateEvalStartState();
  }

  // maps 可以是服务端目录项（{ id, label }）或首屏兜底的 id 字符串。
  function renderMapChips(maps, checked) {
    evalEl['eval-maps'].innerHTML = maps
      .map(item => {
        const id = typeof item === 'string' ? item : item.id;
        const label = typeof item === 'string' ? mapLabel(id) : (item.label || mapLabel(id));
        return `<label><input type="checkbox" value="${escapeAttr(id)}"${checked.includes(id) ? ' checked' : ''}/> ${escapeHtml(label)}</label>`;
      })
      .join('');
  }

  // 服务端地图池或当前模式变化时才重建 chips，保留用户已勾选项，避免 3s 轮询反复重绘。
  // 切换模式页签时整池重新全选：多模式图（如 dual-lanes）会同时出现在两个页签里，
  // 沿用上一页签的勾选会让新页签里只剩它一张被勾上。
  function syncMapChips(maps, checkAll = false) {
    if (!Array.isArray(maps) || !maps.length) return;
    const ids = maps.map(item => (typeof item === 'string' ? item : item.id));
    const sig = `${evalMode}\u0001${evalPlayerCount}\u0001${ids.join('\u0001')}`;
    if (sig === renderedMapSig) return;
    renderedMapSig = sig;
    const checked = checkAll ? [] : checkedMaps().filter(map => ids.includes(map));
    renderMapChips(maps, checked.length ? checked : ids);
  }

  function checkedMaps() {
    return [...evalEl['eval-maps'].querySelectorAll('input:checked')].map(input => input.value);
  }

  function checkedParticipants() {
    const algos = [...evalEl['eval-algos'].querySelectorAll('input:checked')].map(input => input.value);
    const models = [...evalEl['eval-models'].querySelectorAll('input:checked')].map(input => input.value);
    return { algos, models };
  }

  function renderEvalParticipants() {
    // 算法默认全选：取消勾选即显式排除（不勾选任何参与者 = 全部模型 + 全部算法）。
    evalEl['eval-algos'].innerHTML = evalAlgosForMode()
      .map(a => `<label title="${escapeAttr(a.description)}"><input type="checkbox" value="algo:${escapeAttr(a.algorithm)}" checked/><span class="tag st-algo">算法</span> ${escapeHtml(a.name)}（${escapeHtml(a.algorithm)}）</label>`)
      .join('');
    const modeModels = evalModelsForMode();
    evalEl['eval-models'].innerHTML = evalPlayerCount === 3
      ? '<span class="eval-hint">三人局不使用模型：现有 RL 模型是单对手观测编码，不能参加三人竞技场</span>'
      : modeModels.length
        ? modeModels
          .map(m => `<label title="${escapeAttr(m.file)}"><input type="checkbox" value="${escapeAttr(m.file)}"/><span class="ver">${escapeHtml(m.label || '?')}</span> ${escapeHtml(m.file)}</label>`)
          .join('')
        : '<span class="eval-hint">当前模式暂无 RL 模型（现有模型仅覆盖顺序模式）</span>';
    evalEl['eval-model-all'].disabled = evalPlayerCount === 3;
    evalEl['eval-model-none'].disabled = evalPlayerCount === 3;
    renderedParticipantsMode = `${evalMode}:${evalPlayerCount}`;
    updateModelCount();
  }

  async function loadEvalParticipants() {
    try {
      const res = await fetch('/api/arena/participants', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      // round_robin 自身排除 v1.0.0（512 动作旧格式无法进程内互打），这里同步过滤。
      evalModels = (data.models || []).filter(m => m.supported && !m.file.startsWith('hex_ppo_v1.'));
      evalAlgos = data.algorithms || [];
      renderEvalParticipants();
    } catch (err) {
      evalEl['eval-model-count'].textContent = `参与者列表加载失败：${window.ErrorText.describe(err)}`;
    }
  }

  function updateModelCount() {
    const { algos, models } = checkedParticipants();
    const modeAlgos = evalAlgosForMode();
    const modeModels = evalModelsForMode();
    const total = modeModels.length + modeAlgos.length;
    const selected = algos.length + models.length;
    const modeLabel = currentEvalMode()?.label || evalMode;
    evalEl['eval-model-count'].textContent = evalPlayerCount === 3
      ? `三人准入算法 ${modeAlgos.length} 个${selected ? `，已选 ${algos.length} 个` : '（默认全选；至少 3 个）'}`
      : selected
        ? `已选 ${selected} / ${total} 个（模型 ${models.length} / ${modeModels.length}，算法 ${algos.length} / ${modeAlgos.length}，${modeLabel}）`
        : `共 ${modeModels.length} 个可对战模型 + ${modeAlgos.length} 个算法（${modeLabel}；不选 = 全部参评）`;
    // 参评算法数直接影响「非顺序模式至少 2 个算法」的启动资格。
    updateEvalStartState();
  }

  function formatDuration(iso, endIso) {
    const start = new Date(iso).getTime();
    if (Number.isNaN(start)) return '';
    // 已结束的任务用结束时间，避免「用时」随着页面停留一直涨。
    const end = endIso ? new Date(endIso).getTime() : Date.now();
    let secs = Math.max(0, Math.floor(((Number.isNaN(end) ? Date.now() : end) - start) / 1000));
    const h = Math.floor(secs / 3600);
    secs %= 3600;
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return h ? `${h}h${String(m).padStart(2, '0')}m` : m ? `${m}m${String(s).padStart(2, '0')}s` : `${s}s`;
  }

  function renderEvalStatus(st) {
    evalStatus = st;
    if (Array.isArray(st.modeCatalog) && st.modeCatalog.length) {
      evalModeCatalog = st.modeCatalog;
      if (!evalModeCatalog.some(item => item.id === evalMode)) evalMode = evalModeCatalog[0].id;
      renderEvalModeBar();
    }
    syncMapChips(currentEvalMaps());
    if (renderedParticipantsMode !== `${evalMode}:${evalPlayerCount}`) renderEvalParticipants();
    const pill = EVAL_PILL[st.status] || { text: st.status, cls: '' };
    evalEl['eval-status-pill'].textContent = pill.text;
    evalEl['eval-status-pill'].classList.toggle('ok', pill.cls === 'ok');
    evalEl['eval-status-pill'].classList.toggle('err', pill.cls === 'err');
    updateEvalStartState();
    evalEl['eval-stop'].disabled = st.status !== 'running';
    const auxRunning = st.auxTask?.status === 'running';
    evalEl['eval-clear'].disabled = st.status === 'running' || auxRunning;

    const running = st.status === 'running';
    const hasHistory = Boolean(st.params);
    evalEl['eval-progress-wrap'].hidden = !running;
    evalEl['eval-output'].hidden = !running && !hasHistory;

    if (running) {
      // 进度以「局」为主、批为辅：一个模型批次可能几分钟，按批走会长时间停在 0%。
      const gamesKnown = Number(st.plannedGames) > 0;
      const batchesKnown = Number(st.batchesTotal) > 0;
      const gamePct = gamesKnown ? Math.min(100, (st.gamesNew / st.plannedGames) * 100) : null;
      const batchPct = batchesKnown ? Math.min(100, (st.batchesDone / st.batchesTotal) * 100) : null;
      const pct = gamePct !== null ? gamePct : batchPct;
      // 还没有任何进度（启动/加载模型阶段）时用流动条纹，避免进度条看着像没动。
      const indeterminate = pct === null || pct <= 0;
      const fill = evalEl['eval-progress-fill'];
      fill.classList.toggle('is-indeterminate', indeterminate);
      // 至少给 1%，否则 500 局目标的头几局会四舍五入成 0%、进度条又看不见。
      const pctLabel = indeterminate ? 0 : Math.max(1, Math.round(pct));
      fill.style.width = indeterminate ? '' : `${pctLabel}%`;
      const bits = [];
      if (batchesKnown) bits.push(`${st.batchesDone}/${st.batchesTotal} 批`);
      if (gamesKnown) bits.push(`新增 ${st.gamesNew}/${st.plannedGames} 局`);
      else bits.push(`新增 ${st.gamesNew} 局`);
      if (!indeterminate) bits.push(`${pctLabel}%`);
      if (st.startedAt) bits.push(`已运行 ${formatDuration(st.startedAt)}`);
      evalEl['eval-progress-text'].textContent = bits.join(' · ');
    }

    // 页签指示灯 + 榜单页签顶部的迷你状态条（运行中才出现，点击跳控制台）。
    evalEl['eval-tab-btn'].classList.toggle('has-run', running);
    evalEl['eval-mini-strip'].hidden = !running;
    if (running) {
      const bits = [];
      if (st.batchesTotal) bits.push(`${st.batchesDone}/${st.batchesTotal} 批`);
      bits.push(`新增 ${st.gamesNew} 局`);
      if (st.startedAt) bits.push(formatDuration(st.startedAt));
      evalEl['eval-mini-text'].textContent = `评估跑批运行中 · ${bits.join(' · ')}`;
    }

    const tail = (st.outputTail || []).slice(-14).join('\n');
    evalEl['eval-output'].textContent = tail || '（暂无输出）';

    renderEvalAuxTask(st.auxTask);

    if (evalPrevRunning && !running) {
      // 跑批结束：服务端已自动重算榜单，稍等一下再刷新页面数据。
      evalMsg(`跑批${EVAL_PILL[st.status]?.text || st.status}，正在刷新榜单…`);
      setTimeout(loadData, 2500);
    }
    evalPrevRunning = running;
  }

  /**
   * 维护任务面板：重算榜单 / 清空旧局的进度条与日志，数据来自 /status 的 auxTask。
   * 任务结束后保留日志，直到下一次任务覆盖；完成瞬间按任务类型刷新榜单或提示结果。
   */
  function renderEvalAuxTask(task) {
    const panel = evalEl['eval-task-panel'];
    if (!panel) return;
    if (!task) {
      panel.hidden = true;
      auxPrevStatus = null;
      return;
    }
    panel.hidden = false;
    const running = task.status === 'running';
    const finished = task.status === 'finished';
    evalEl['eval-task-title'].textContent = task.label || '维护任务';
    const stateEl = evalEl['eval-task-state'];
    stateEl.textContent = running ? `运行中 · ${task.step}/${task.steps}` : finished ? '已完成' : '失败';
    stateEl.classList.toggle('ok', finished);
    stateEl.classList.toggle('err', task.status === 'failed');
    evalEl['eval-task-elapsed'].textContent = task.startedAt
      ? `${running ? '已运行' : '用时'} ${formatDuration(task.startedAt, running ? null : task.finishedAt)}`
      : '';
    const pct = task.steps ? Math.min(100, Math.round((task.step / task.steps) * 100)) : 0;
    evalEl['eval-task-fill'].style.width = `${pct}%`;

    const bits = [];
    if (task.stepLabel) bits.push(task.stepLabel);
    if (task.kind === 'clear' && task.detail && typeof task.detail.removed === 'number') {
      bits.push(`命中 ${task.detail.removed}/${task.detail.total} 局`);
    }
    if (task.error) bits.push(task.error);
    evalEl['eval-task-text'].textContent = bits.join(' · ');
    evalEl['eval-task-output'].textContent = (task.outputTail || []).join('\n') || '（暂无输出）';

    // 维护任务运行中不许再点重算/清空（后端同样 409），避免并发写同一批数据。
    if (running) {
      evalEl['eval-regen'].disabled = true;
      evalEl['eval-clear'].disabled = true;
    } else {
      evalEl['eval-regen'].disabled = false;
      evalEl['eval-clear'].disabled = evalStatus?.status === 'running';
    }

    if (auxPrevStatus === 'running' && !running) {
      if (finished) {
        if (task.kind === 'regen') {
          evalMsg('榜单数据已重算');
          loadData();
        } else if (task.detail && typeof task.detail.removed === 'number') {
          const scope = pendingClearScope ? `（${pendingClearScope}）` : '';
          evalMsg(task.detail.removed > 0
            ? `已删除 ${task.detail.removed} / 共 ${task.detail.total} 局${scope}，现在可重新跑批累积计时数据`
            : '没有命中范围可清空的旧对局');
        }
      } else {
        evalMsg(`${task.label || '维护任务'}失败：${task.error || '见任务日志'}`, 'err');
      }
      pollEvalStatus();
    }
    auxPrevStatus = task.status;
  }

  async function pollEvalStatus() {
    try {
      // 状态接口与写接口同样受控：带控制令牌（本机无令牌配置时不需要）。
      const res = await fetch('/api/arena/eval/status', { cache: 'no-store', headers: controlHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      renderEvalStatus(await res.json());
      if (evalTokenNoticePending) {
        evalTokenNoticePending = false;
        evalMsg('');
      }
    } catch (err) {
      evalTokenNoticePending = false;
      const unauthorized = err.message === 'HTTP 401';
      evalEl['eval-status-pill'].textContent = unauthorized ? '无权限' : '离线';
      evalEl['eval-status-pill'].classList.remove('ok');
      evalEl['eval-status-pill'].classList.add('err');
      // 断连时不能保留上一次成功轮询的"运行中"画面；恢复轮询后若仍在跑会自动重新出现。
      evalEl['eval-tab-btn'].classList.remove('has-run');
      evalEl['eval-mini-strip'].hidden = true;
      evalMsg(unauthorized
        ? '状态获取被拒绝：已配置 AUTO_CONTROL_TOKEN 或非本机访问，请在上方「控制令牌」里保存后重试'
        : `状态获取失败：${window.ErrorText.describe(err)}`, 'err');
    }
  }

  evalEl['eval-save-token'].addEventListener('click', () => {
    const value = (evalEl['eval-control-token'].value || '').trim();
    try {
      if (value) localStorage.setItem('autoControlToken', value);
      else localStorage.removeItem('autoControlToken');
    } catch {
      evalMsg('无法写入本地存储，控制令牌未保存', 'err');
      return;
    }
    updateControlTokenState();
    evalMsg(value ? '控制令牌已保存到本机浏览器，正在重新获取状态…' : '已清除控制令牌');
    evalTokenNoticePending = true;
    // 立刻重查一次，省得等下一个 3s 轮询周期；失败时由 401/离线提示覆盖这里。
    pollEvalStatus();
  });
  evalEl['eval-control-token'].addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      evalEl['eval-save-token'].click();
    }
  });
  syncControlTokenField();
  renderEvalPlayerBar();

  function setEvalPlayerCount(next) {
    const value = Number(next) === 3 ? 3 : 2;
    if (value === evalPlayerCount) return;
    evalPlayerCount = value;
    if (evalPlayerCount === 3 && !EVAL_THREE_PLAYER_MODES.includes(evalMode)) evalMode = 'standard';
    const games = evalEl['eval-games'];
    if (evalPlayerCount === 3) {
      games.min = '6';
      games.step = '6';
      if (!Number(games.value) || Number(games.value) % 6) games.value = '24';
    } else {
      games.min = '2';
      games.step = '2';
    }
    renderedMapSig = '';
    renderEvalPlayerBar();
    renderEvalModeBar();
    syncMapChips(currentEvalMaps());
    renderEvalParticipants();
    evalMsg(evalPlayerCount === 3
      ? '三人模式：顺序/歼灭/同时/歼灭+同时模式、仅通过三人准入的内置算法、局数按六局 superblock 计。'
      : '', undefined);
  }

  evalEl['eval-players'].addEventListener('click', event => {
    const button = event.target.closest('.mode-tab[data-eval-players]');
    if (button) setEvalPlayerCount(button.dataset.evalPlayers);
  });

  evalEl['eval-modes'].addEventListener('click', event => {
    const button = event.target.closest('.mode-tab[data-eval-mode]');
    if (!button || button.dataset.evalMode === evalMode) return;
    evalMode = button.dataset.evalMode;
    renderedMapSig = '';
    renderEvalModeBar();
    syncMapChips(currentEvalMaps(), true);
    renderEvalParticipants();
    const current = currentEvalMode();
    evalMsg(current && !current.supported ? (current.reason || '该模式暂不支持跑批') : '', current && !current.supported ? 'err' : undefined);
  });
  evalEl['eval-algos'].addEventListener('change', updateModelCount);
  evalEl['eval-models'].addEventListener('change', updateModelCount);

  evalEl['eval-start'].addEventListener('click', async () => {
    const current = currentEvalMode();
    if (current && !current.supported) {
      evalMsg(current.reason || '该模式暂不支持跑批', 'err');
      return;
    }
    const maps = checkedMaps();
    if (!maps.length) {
      evalMsg('请至少选择一张地图', 'err');
      return;
    }
    const { algos, models } = checkedParticipants();
    if (evalPlayerCount === 3) {
      if ((algos.length || 0) < 3) {
        evalMsg('三人跑批至少需要勾选 3 个不同算法（同一算法不能重复占座）', 'err');
        return;
      }
      const games = Number(evalEl['eval-games'].value) || 24;
      if (games % 6 !== 0) {
        evalMsg('三人跑批局数必须是 6 的倍数（六局双向 superblock）', 'err');
        return;
      }
    }
    const payload = {
      maps,
      // 批次模式跟随当前模式页签：多模式图（如 trench-run）在「歼灭+同时」页签下要跑的是变体，
      // 只传地图 id 会被当成默认模式。首屏兜底目录没有页签信息时不传，由服务端按默认模式推断。
      ...(current ? { mode: current.id } : {}),
      playerCount: evalPlayerCount,
      participants: algos.length || models.length ? [...models, ...algos] : null,
      games: Number(evalEl['eval-games'].value) || 24,
      jobs: Number(evalEl['eval-jobs'].value) || 1,
      salt: evalEl['eval-salt'].value.trim() || null,
      dryRun: evalEl['eval-dry'].checked,
    };
    evalEl['eval-start'].disabled = true;
    try {
      const res = await fetch('/api/arena/eval/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...controlHeaders() },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        evalMsg(`启动失败：${data.error || res.status}`, 'err');
      } else {
        evalMsg(payload.dryRun ? '试跑已启动（只打印任务计划）' : '跑批已启动');
        renderEvalStatus(data.status);
      }
    } catch (err) {
      evalMsg(`启动失败：${window.ErrorText.describe(err)}`, 'err');
    } finally {
      evalEl['eval-start'].disabled = evalStatus?.status === 'running';
    }
  });

  evalEl['eval-stop'].addEventListener('click', async () => {
    const ok = await window.UIDialog.confirm({
      title: '停止当前跑批？',
      message: '已完成的局数已写入 JSONL；直接重跑会沿用本次种子盐，只补未完成的批次与局数（显式填了新盐则另开一批）。',
      confirmText: '停止跑批',
      tone: 'warning',
    });
    if (!ok) return;
    try {
      const res = await fetch('/api/arena/eval/stop', { method: 'POST', headers: controlHeaders() });
      const data = await res.json().catch(() => ({}));
      evalMsg(res.ok ? '停止指令已发送，等待进程退出…' : `停止失败：${data.error || res.status}`, res.ok ? undefined : 'err');
    } catch (err) {
      evalMsg(`停止失败：${window.ErrorText.describe(err)}`, 'err');
    }
  });

  evalEl['eval-clear'].addEventListener('click', async () => {
    if (evalStatus?.status === 'running') {
      evalMsg('跑批进行中，请先停止再清空旧局', 'err');
      return;
    }
    // 弹窗表单：每次打开重建，模式 → 地图联动，改动即试跑预览命中局数。
    const form = document.createElement('div');
    form.className = 'eval-clear-form';
    form.innerHTML = `
      <label>模式
        <select data-clear="mode"></select>
      </label>
      <label>地图
        <select data-clear="map"></select>
      </label>
      <label title="模型按 zip 文件名精确匹配；算法按名称匹配全部版本（含升版前的历史对局）">参与者（算法匹配全部版本）
        <select data-clear="participant"></select>
      </label>
      <p class="eval-clear-preview" data-clear="preview">正在统计命中局数…</p>`;
    const modeSel = form.querySelector('[data-clear="mode"]');
    const mapSel = form.querySelector('[data-clear="map"]');
    const partSel = form.querySelector('[data-clear="participant"]');
    const previewEl = form.querySelector('[data-clear="preview"]');

    const modes = evalModeCatalog.length
      ? evalModeCatalog.map(item => [item.id, item.label + (item.supported ? '' : '（暂不支持）')])
      : EVAL_FALLBACK_MODES;
    modeSel.innerHTML = '<option value="">全部</option>' +
      modes.map(([id, label]) => `<option value="${escapeAttr(id)}">${escapeHtml(label)}</option>`).join('');
    const participantOptions = [
      ...evalModels.map(m => [m.file, `${m.label || ''} ${m.file}`.trim()]),
      ...evalAlgos.map(a => [a.id, `${a.name}（${a.id}）`]),
    ];
    partSel.innerHTML = '<option value="">全部</option>' +
      participantOptions.map(([id, label]) => `<option value="${escapeAttr(id)}" title="${escapeAttr(id)}">${escapeHtml(label)}</option>`).join('');

    function renderMapOptions() {
      const previous = mapSel.value;
      const maps = modeSel.value
        ? (evalModeCatalog.find(item => item.id === modeSel.value)?.maps || [])
        : (evalModeCatalog.length
          ? evalModeCatalog.flatMap(item => item.maps)
          : EVAL_FALLBACK_MAPS.map(id => ({ id })));
      const seen = new Set();
      const options = maps.filter(item => (seen.has(item.id) ? false : Boolean(seen.add(item.id))));
      mapSel.innerHTML = '<option value="">全部</option>' +
        options.map(item => `<option value="${escapeAttr(item.id)}">${escapeHtml(item.label || mapLabel(item.id))}</option>`).join('');
      mapSel.value = options.some(item => item.id === previous) ? previous : '';
    }
    renderMapOptions();

    function readFilter() {
      return {
        mode: modeSel.value || null,
        map: mapSel.value || null,
        participant: partSel.value || null,
      };
    }

    let previewSeq = 0;
    async function refreshPreview() {
      const seq = ++previewSeq;
      previewEl.classList.remove('err');
      previewEl.textContent = '正在统计命中局数…';
      try {
        const res = await fetch('/api/arena/eval/clear-matches', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...controlHeaders() },
          body: JSON.stringify({ ...readFilter(), dryRun: true }),
        });
        const data = await res.json().catch(() => ({}));
        if (seq !== previewSeq) return;
        if (!res.ok) {
          previewEl.textContent = `统计失败：${data.error || res.status}`;
          previewEl.classList.add('err');
          return;
        }
        previewEl.textContent = `将删除 ${data.removed} / 共 ${data.total} 局（matches.jsonl 已提交的历史可在 git 找回）。`;
      } catch (err) {
        if (seq !== previewSeq) return;
        previewEl.textContent = `统计失败：${window.ErrorText.describe(err)}`;
        previewEl.classList.add('err');
      }
    }
    modeSel.addEventListener('change', () => { renderMapOptions(); refreshPreview(); });
    mapSel.addEventListener('change', refreshPreview);
    partSel.addEventListener('change', refreshPreview);
    refreshPreview();

    const ok = await window.UIDialog.open({
      title: '清空旧局并重新累积？',
      tone: 'danger',
      confirmText: '确认删除',
      content: form,
    });
    if (!ok) return;
    const filter = readFilter();
    pendingClearScope = describeClearScope(filter);
    evalEl['eval-clear'].disabled = true;
    try {
      const res = await fetch('/api/arena/eval/clear-matches', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...controlHeaders() },
        body: JSON.stringify(filter),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        evalMsg(`清空失败：${data.error || res.status}`, 'err');
        evalEl['eval-clear'].disabled = evalStatus?.status === 'running';
      } else {
        if (data.auxTask) renderEvalAuxTask(data.auxTask);
        evalMsg('清空旧局已启动，进度与日志见下方任务区');
        pollEvalStatus();
      }
    } catch (err) {
      evalMsg(`清空失败：${window.ErrorText.describe(err)}`, 'err');
      evalEl['eval-clear'].disabled = evalStatus?.status === 'running';
    }
  });

  evalEl['eval-regen'].addEventListener('click', async () => {
    evalEl['eval-regen'].disabled = true;
    evalMsg('正在启动榜单重算…');
    try {
      const res = await fetch('/api/arena/leaderboard/regenerate', { method: 'POST', headers: controlHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        evalMsg(`重算失败：${data.error || res.status}`, 'err');
        evalEl['eval-regen'].disabled = false;
        return;
      }
      if (data.auxTask) renderEvalAuxTask(data.auxTask);
      evalMsg('榜单重算已启动，进度与日志见下方任务区');
      pollEvalStatus();
    } catch (err) {
      evalMsg(`重算失败：${window.ErrorText.describe(err)}`, 'err');
      evalEl['eval-regen'].disabled = false;
    }
  });

  evalEl['eval-model-all'].addEventListener('click', () => {
    evalEl['eval-models'].querySelectorAll('input').forEach(input => { input.checked = true; });
    updateModelCount();
  });
  evalEl['eval-model-none'].addEventListener('click', () => {
    evalEl['eval-models'].querySelectorAll('input').forEach(input => { input.checked = false; });
    updateModelCount();
  });

  // 首屏兜底 chips 等地图中文名就位再画；若服务端状态先到，则用服务端目录渲染（含 label）。
  loadMapLabels().then(() => {
    if (evalStatus) return;
    renderMapChips(EVAL_FALLBACK_MAPS, ['random']);
    renderedMapSig = `${evalMode}\u0001${EVAL_FALLBACK_MAPS.join('\u0001')}`;
  });
  loadEvalParticipants();
  evalEl['eval-mini-strip'].addEventListener('click', () => switchTab('console'));

  // 自适应轮询：跑批或维护任务运行时 1s（进度条与日志更跟手），空闲时 3s。
  async function pollLoop() {
    await pollEvalStatus();
    const busy = evalStatus?.status === 'running' || evalStatus?.auxTask?.status === 'running';
    setTimeout(pollLoop, busy ? 1000 : 3000);
  }
  pollLoop();
})();
