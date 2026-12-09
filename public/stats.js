import './version.js';
import './error-text.js';

/* Static stats dashboard — reads /data/stats.json only. */
(() => {
  const DATA_URL = '/data/stats.json';

  const el = {
    generatedAt: document.getElementById('generated-at'),
    sourceCount: document.getElementById('source-count'),
    dateRange: document.getElementById('date-range'),
    loadStatus: document.getElementById('load-status'),
    btnReload: document.getElementById('btn-reload'),
    kpiGrid: document.getElementById('kpi-grid'),
    filterVersion: document.getElementById('filter-version'),
    filterMap: document.getElementById('filter-map'),
    filterPlayers: document.getElementById('filter-players'),
    filterMode: document.getElementById('filter-mode'),
    filterModel: document.getElementById('filter-model'),
    filterSearch: document.getElementById('filter-search'),
    btnReset: document.getElementById('btn-reset-filters'),
    modelTable: document.getElementById('model-table'),
    agentTable: document.getElementById('agent-table'),
    matchupTitle: document.getElementById('matchup-title'),
    matchupBody: document.getElementById('matchup-body'),
    mapBars: document.getElementById('map-bars'),
    reasonBars: document.getElementById('reason-bars'),
    matchTable: document.getElementById('match-table'),
    matchCountLabel: document.getElementById('match-count-label'),
    modelSortMobile: document.getElementById('model-sort-mobile'),
    modelSortDirection: document.getElementById('model-sort-direction'),
    matchSortMobile: document.getElementById('match-sort-mobile'),
    matchSortDirection: document.getElementById('match-sort-direction'),
  };

  /** @type {any} */
  let raw = null;
  /** @type {any[]} */
  let filteredMatches = [];
  let selectedModel = null;
  let modelSort = { key: 'duelBtRating', dir: 'desc' };
  let matchSort = { key: 'date', dir: 'desc' };

  const REASON_LABELS = {
    last_player_standing: '最后生还',
    turn_limit_score: '轮数裁决',
    turn_limit_draw: '轮数平局',
    forced_adjudication_score: '强制裁决',
    forced_adjudication_draw: '强制裁决平局',
    headquarters_destroyed: '摧毁总部',
    mutual_annihilation: '同归于尽',
    army_destroyed: '全军覆没',
    artillery_destroyed: '炮火歼灭',
    host_eliminated: '主机淘汰',
    incomplete: '未完赛',
    unknown: '未知',
  };

  const MODE_LABELS = {
    standard: '顺序',
    annihilation: '歼灭',
    simultaneous: '同时',
    royale: '歼灭+同时',
    fog: '迷雾+同时',
  };

  const MODE_CLASSES = {
    standard: 'mode-std',
    annihilation: 'mode-anni',
    simultaneous: 'mode-simul',
    royale: 'mode-royale',
    fog: 'mode-fog',
  };

  function modeLabel(mode) {
    return MODE_LABELS[mode] || mode || '—';
  }

  function modeClass(mode) {
    return MODE_CLASSES[mode] || 'mode-unknown';
  }

  function modeSummary(modeDist) {
    const preferred = ['standard', 'annihilation', 'simultaneous', 'royale', 'fog'];
    const extra = Object.keys(modeDist || {}).filter(mode => !preferred.includes(mode)).sort();
    return [...preferred, ...extra]
      .filter(mode => Object.prototype.hasOwnProperty.call(modeDist || {}, mode))
      .map(mode => `${modeLabel(mode)} ${modeDist[mode]}`)
      .join(' · ') || '无';
  }

  function pct(n) {
    if (n == null || Number.isNaN(n)) return '—';
    return `${(n * 100).toFixed(1)}%`;
  }

  function fmtNum(n, digits = 1) {
    if (n == null || Number.isNaN(n)) return '—';
    return Number(n).toFixed(digits).replace(/\.0$/, '');
  }

  function fmtDate(yyyymmdd) {
    if (!yyyymmdd || String(yyyymmdd).length !== 8) return yyyymmdd || '—';
    const s = String(yyyymmdd);
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }

  function setStatus(text, kind) {
    el.loadStatus.textContent = text;
    el.loadStatus.classList.remove('ok', 'err');
    if (kind) el.loadStatus.classList.add(kind);
  }

  function wilsonLower(successes, trials) {
    if (trials <= 0) return 0;
    const z = 1.96;
    const p = successes / trials;
    const z2 = z * z;
    const denom = 1 + z2 / trials;
    const centre = p + z2 / (2 * trials);
    const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
    return (centre - margin) / denom;
  }

  // BT_PRIOR_GAMES / btElo / bradleyTerryRatings 与后端 script/generateStats.mjs 保持同一实现，
  // 便于筛选子集在前端实时重算 BT 评分；改动任一侧需同步另一侧。
  const BT_PRIOR_GAMES = 4;

  function btElo(rating) {
    return 1000 + 400 * Math.log10(rating);
  }

  function bradleyTerryRatings(pairs, { priorGames = BT_PRIOR_GAMES } = {}) {
    const names = [];
    const index = new Map();
    for (const pair of pairs) {
      for (const name of [pair.a, pair.b]) {
        if (!index.has(name)) {
          index.set(name, names.length);
          names.push(name);
        }
      }
    }
    const n = names.length;
    const oppGames = Array.from({ length: n }, () => new Map());
    const wins = new Array(n).fill(0);
    for (const pair of pairs) {
      const i = index.get(pair.a);
      const j = index.get(pair.b);
      if (i === j) continue;
      const games = pair.games || 0;
      oppGames[i].set(j, (oppGames[i].get(j) ?? 0) + games);
      oppGames[j].set(i, (oppGames[j].get(i) ?? 0) + games);
      wins[i] += pair.winsA || 0;
      wins[j] += pair.winsB || 0;
    }
    const priorWins = priorGames / 2;
    const ratings = new Array(n).fill(1);
    for (let iter = 0; iter < 20000; iter += 1) {
      let maxDelta = 0;
      const next = new Array(n);
      for (let i = 0; i < n; i += 1) {
        let denom = priorGames / (ratings[i] + 1); // 虚拟对手强度固定为 1
        for (const [j, games] of oppGames[i]) denom += games / (ratings[i] + ratings[j]);
        next[i] = (wins[i] + priorWins) / denom;
        maxDelta = Math.max(maxDelta, Math.abs(next[i] - ratings[i]));
      }
      for (let i = 0; i < n; i += 1) ratings[i] = next[i];
      if (maxDelta < 1e-12) break;
    }
    const result = new Map();
    for (let i = 0; i < n; i += 1) result.set(names[i], ratings[i]);
    return result;
  }

  function isDrawMatch(match) {
    return match.reason === 'turn_limit_draw' || match.reason === 'forced_adjudication_draw' || Boolean(match.reviewFlags?.deadlock);
  }

  function isRankedMatch(match) {
    return Boolean(match.completed);
  }

  function getFilters() {
    return {
      version: el.filterVersion.value,
      map: el.filterMap.value,
      players: el.filterPlayers.value,
      mode: el.filterMode.value,
      model: el.filterModel.value,
      search: el.filterSearch.value.trim().toLowerCase(),
    };
  }

  function matchPasses(m, f) {
    if (f.version && m.version !== f.version) return false;
    if (f.map && m.mapId !== f.map) return false;
    if (f.players && String(m.playerCount) !== f.players) return false;
    if (f.mode && m.mode !== f.mode) return false;
    if (f.model) {
      const hit = (m.participants || []).some(p => p.model === f.model);
      if (!hit) return false;
    }
    if (f.search) {
      const hay = [
        m.recordId,
        m.gameId,
        m.mapId,
        m.reason,
        m.fileName,
        ...(m.participants || []).flatMap(p => [p.model, p.agent, p.displayName, p.playerId]),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(f.search)) return false;
    }
    return true;
  }

  function recomputeFromMatches(matches) {
    const models = new Map();
    const agents = new Map();
    const duelPairs = new Map(); // "a\0b"(a<b) -> { a, b, games, winsA, winsB }，BT 拟合输入
    const mapDist = {};
    const reasonDist = {};
    const modeDist = {};
    let completed = 0;
    let roundsSum = 0;

    function emptyModel(model) {
      return {
        model,
        games: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        top3: 0,
        rankSum: 0,
        rankCount: 0,
        duelGames: 0,
        duelWins: 0,
        duelLosses: 0,
        duelDraws: 0,
        multiGames: 0,
        multiPlacementSum: 0,
        scoreSum: 0,
        scoreCount: 0,
        hqDamageSum: 0,
        hqDamageCount: 0,
        artilleryDamageSum: 0,
        artilleryDamageCount: 0,
        agents: {},
        vs: {},
        recent: [],
      };
    }

    for (const m of matches) {
      mapDist[m.mapId] = (mapDist[m.mapId] || 0) + 1;
      reasonDist[m.reason] = (reasonDist[m.reason] || 0) + 1;
      modeDist[m.mode] = (modeDist[m.mode] || 0) + 1;
      if (m.completed) completed += 1;
      roundsSum += m.rounds || 0;

      if (!isRankedMatch(m)) continue;

      const parts = m.participants || [];
      const isDraw = isDrawMatch(m);

      // BT 拟合输入：双人局的模型对战绩（镜像局/无胜者局不计入，与后端一致）。
      if (parts.length === 2 && parts[0].model !== parts[1].model) {
        const [x, y] = parts;
        const xWin = !isDraw && (x.isWinner || x.rank === 1) ? 1 : 0;
        const yWin = !isDraw && (y.isWinner || y.rank === 1) ? 1 : 0;
        if (isDraw || xWin + yWin === 1) {
          const [a, b, wA, wB] = x.model < y.model
            ? [x.model, y.model, xWin, yWin]
            : [y.model, x.model, yWin, xWin];
          const key = `${a}\u0000${b}`;
          const pair = duelPairs.get(key) ?? { a, b, games: 0, winsA: 0, winsB: 0 };
          pair.games += 1;
          pair.winsA += wA + (isDraw ? 0.5 : 0);
          pair.winsB += wB + (isDraw ? 0.5 : 0);
          duelPairs.set(key, pair);
        }
      }

      for (const p of parts) {
        if (!models.has(p.model)) models.set(p.model, emptyModel(p.model));
        const b = models.get(p.model);
        b.games += 1;
        b.agents[p.agent] = (b.agents[p.agent] || 0) + 1;
        b.recent.push(m.recordId);
        if (b.recent.length > 8) b.recent.shift();

        if (isDraw) b.draws += 1;
        else if (p.isWinner || p.rank === 1) b.wins += 1;
        else if (p.rank != null || m.completed) b.losses += 1;

        if (parts.length === 2) {
          b.duelGames += 1;
          if (isDraw) b.duelDraws += 1;
          else if (p.isWinner || p.rank === 1) b.duelWins += 1;
          else b.duelLosses += 1;
        } else if (parts.length >= 3) {
          const score = isDraw
            ? 0.5
            : Number.isInteger(p.rank) && p.rank >= 1 && p.rank <= parts.length
              ? (parts.length - p.rank) / (parts.length - 1)
              : null;
          if (score != null) {
            b.multiGames += 1;
            b.multiPlacementSum += score;
          }
        }

        if (p.rank != null && p.rank <= 3) b.top3 += 1;
        if (p.rank != null) {
          b.rankSum += p.rank;
          b.rankCount += 1;
        }
        if (p.scoreTotal != null) {
          b.scoreSum += p.scoreTotal;
          b.scoreCount += 1;
        }
        if (p.headquartersDamage != null) {
          b.hqDamageSum += p.headquartersDamage;
          b.hqDamageCount += 1;
        }
        if (p.artilleryDamage != null) {
          b.artilleryDamageSum += p.artilleryDamage;
          b.artilleryDamageCount += 1;
        }

        if (!agents.has(p.agent)) {
          agents.set(p.agent, { agent: p.agent, games: 0, wins: 0, models: {} });
        }
        const ag = agents.get(p.agent);
        ag.games += 1;
        if (!isDraw && (p.isWinner || p.rank === 1)) ag.wins += 1;
        ag.models[p.model] = (ag.models[p.model] || 0) + 1;

        for (const opp of parts) {
          if (opp.playerId === p.playerId) continue;
          if (!b.vs[opp.model]) b.vs[opp.model] = { games: 0, wins: 0 };
          b.vs[opp.model].games += 1;
          if ((p.isWinner || p.rank === 1) && !(opp.isWinner || opp.rank === 1)) {
            b.vs[opp.model].wins += 1;
          } else if (p.rank != null && opp.rank != null && p.rank < opp.rank) {
            b.vs[opp.model].wins += 1;
          }
        }
      }
    }

    const btRatings = bradleyTerryRatings([...duelPairs.values()]);

    const modelLeaderboard = [...models.values()]
      .map(b => {
        const winRate = b.games > 0 ? b.wins / b.games : 0;
        const top3Rate = b.games > 0 ? b.top3 / b.games : 0;
        const avgRank = b.rankCount > 0 ? b.rankSum / b.rankCount : null;
        const avgScore = b.scoreCount > 0 ? b.scoreSum / b.scoreCount : null;
        const avgHqDamage = b.hqDamageCount > 0 ? b.hqDamageSum / b.hqDamageCount : null;
        const avgArtilleryDamage = b.artilleryDamageCount > 0 ? b.artilleryDamageSum / b.artilleryDamageCount : null;
        return {
          model: b.model,
          games: b.games,
          wins: b.wins,
          losses: b.losses,
          draws: b.draws,
          top3: b.top3,
          winRate,
          top3Rate,
          avgRank,
          avgScore,
          avgHqDamage,
          avgArtilleryDamage,
          duelGames: b.duelGames,
          duelWins: b.duelWins,
          duelLosses: b.duelLosses,
          duelDraws: b.duelDraws,
          duelWinRate: b.duelGames > 0 ? b.duelWins / b.duelGames : null,
          duelRating: b.duelGames > 0
            ? wilsonLower(b.duelWins + b.duelDraws * 0.5, b.duelGames)
            : null,
          duelBtRating: btRatings.has(b.model)
            ? Math.round(btElo(btRatings.get(b.model)) * 10) / 10
            : null,
          multiGames: b.multiGames,
          multiPlacement: b.multiGames > 0 ? b.multiPlacementSum / b.multiGames : null,
          multiRating: b.multiGames > 0 ? wilsonLower(b.multiPlacementSum, b.multiGames) : null,
          agents: b.agents,
          vs: b.vs,
          recent: b.recent,
        };
      })
      .sort((a, b) => {
        if (a.duelBtRating == null && b.duelBtRating != null) return 1;
        if (b.duelBtRating == null && a.duelBtRating != null) return -1;
        return (b.duelBtRating ?? 0) - (a.duelBtRating ?? 0)
          || (b.duelRating ?? 0) - (a.duelRating ?? 0)
          || b.duelWins - a.duelWins
          || b.duelGames - a.duelGames;
      })
      .map((row, i) => ({ rank: i + 1, ...row }));

    const agentLeaderboard = [...agents.values()]
      .map(a => ({
        agent: a.agent,
        games: a.games,
        wins: a.wins,
        winRate: a.games > 0 ? a.wins / a.games : 0,
        models: a.models,
      }))
      .sort((a, b) => b.wins - a.wins || b.games - a.games);

    return {
      overview: {
        matchCount: matches.length,
        completedCount: completed,
        incompleteCount: matches.length - completed,
        mapDist,
        reasonDist,
        modeDist,
        avgRounds: matches.length ? roundsSum / matches.length : 0,
        modelCount: modelLeaderboard.length,
      },
      modelLeaderboard,
      agentLeaderboard,
    };
  }

  function topAgents(agentMap, limit = 3) {
    return Object.entries(agentMap || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([k, v]) => `${k}×${v}`)
      .join(' ');
  }

  function sortRows(rows, sort) {
    const { key, dir } = sort;
    const mul = dir === 'asc' ? 1 : -1;
    return rows.slice().sort((a, b) => {
      let av = a[key];
      let bv = b[key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'string' && typeof bv === 'string') {
        return av.localeCompare(bv) * mul;
      }
      return (av - bv) * mul;
    });
  }

  function fmtDurationCn(sec) {
    if (sec == null || !Number.isFinite(sec)) return '—';
    if (sec >= 5400) return `${(sec / 3600).toFixed(1)} 小时`;
    const m = Math.floor(sec / 60);
    if (m > 0) return `${m} 分 ${Math.round(sec % 60)} 秒`;
    return `${Math.round(sec)} 秒`;
  }

  function renderKpis(overview, sourceOverview, matches) {
    const durations = (matches || []).map(m => m.durationSec).filter(v => v != null && v > 0);
    const avgDuration = durations.length
      ? durations.reduce((s, v) => s + v, 0) / durations.length
      : null;
    const cards = [
      { label: '筛选局数', value: overview.matchCount, sub: modeSummary(overview.modeDist) },
      { label: '完赛', value: overview.completedCount, sub: `未完赛 ${overview.incompleteCount}` },
      { label: '模型数', value: overview.modelCount, sub: '当前筛选' },
      { label: '平均整轮', value: fmtNum(overview.avgRounds, 2), sub: 'round_end 计数' },
      {
        label: '平均耗时',
        value: avgDuration != null ? fmtDurationCn(avgDuration) : '—',
        sub: avgDuration != null ? `${durations.length} 局有墙钟记录` : '无墙钟记录',
      },
      {
        label: '日期跨度',
        value: sourceOverview?.dateMin ? `${fmtDate(sourceOverview.dateMin).slice(5)}` : '—',
        sub: sourceOverview?.dateMax ? `→ ${fmtDate(sourceOverview.dateMax)}` : '',
      },
    ];
    el.kpiGrid.innerHTML = cards
      .map(
        c => `<article class="kpi-card">
        <div class="label">${c.label}</div>
        <div class="value">${c.value}</div>
        <div class="sub">${c.sub || ''}</div>
      </article>`,
      )
      .join('');
  }

  function renderBars(container, dist) {
    const entries = Object.entries(dist || {}).sort((a, b) => b[1] - a[1]);
    if (!entries.length) {
      container.innerHTML = `<div class="empty-block">无数据</div>`;
      return;
    }
    const max = Math.max(...entries.map(e => e[1]), 1);
    container.innerHTML = entries
      .map(([name, count]) => {
        const label = REASON_LABELS[name] || name;
        const w = Math.round((count / max) * 100);
        return `<div class="bar-row">
          <div class="name" title="${escapeAttr(name)}">${escapeHtml(label)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${w}%"></div></div>
          <div class="count">${count}</div>
        </div>`;
      })
      .join('');
  }

  // http 部署（非 https 且非 localhost）没有 navigator.clipboard，走 execCommand 降级。
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch { /* 落到 execCommand 降级 */ }
    }
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    helper.remove();
    return ok;
  }

  let copyToastTimer = null;
  function showCopyToast(message, ok) {
    let toast = document.querySelector('.copy-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'copy-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.toggle('err', !ok);
    toast.classList.add('show');
    clearTimeout(copyToastTimer);
    copyToastTimer = setTimeout(() => toast.classList.remove('show'), 1600);
  }

  function renderModelTable(rows) {
    const sorted = sortRows(rows, modelSort).map((row, i) =>
      modelSort.key === 'duelBtRating' && modelSort.dir === 'desc' ? row : { ...row, rank: i + 1 },
    );
    // 默认保留 BT 评分排名，切换排序时显示当前顺序。
    const body = el.modelTable.querySelector('tbody');
    body.innerHTML = sorted
      .map(r => {
        const selected = selectedModel === r.model ? 'selected' : '';
        const duelRecord = r.duelGames
          ? `${r.duelWins}-${r.duelLosses}-${r.duelDraws}`
          : '—';
        return `<tr data-model="${escapeAttr(r.model)}" class="${selected}">
          <td class="num" data-label="排名">${r.rank}</td>
          <td class="model-name" data-label="模型" title="点击复制模型名">${escapeHtml(r.model)}</td>
          <td class="num" data-label="总场次">${r.games}</td>
          <td class="num" data-label="双人场次">${r.duelGames}</td>
          <td class="num" data-label="双人胜-负-平">${duelRecord}</td>
          <td class="num" data-label="双人胜率">${r.duelWinRate == null ? '—' : `<span class="pill-rate">${pct(r.duelWinRate)}</span>`}</td>
          <td class="num" data-label="双人评分">${r.duelRating == null ? '—' : fmtNum(r.duelRating, 3)}</td>
          <td class="num" data-label="BT评分">${r.duelBtRating == null ? '—' : fmtNum(r.duelBtRating, 1)}</td>
          <td class="num" data-label="多人场次">${r.multiGames}</td>
          <td class="num" data-label="多人名次分">${r.multiPlacement == null ? '—' : pct(r.multiPlacement)}</td>
          <td class="num" data-label="多人评分">${r.multiRating == null ? '—' : fmtNum(r.multiRating, 3)}</td>
          <td class="num" data-label="平均分">${r.avgScore == null ? '—' : fmtNum(r.avgScore, 0)}</td>
          <td class="muted" data-label="常用 Agent">${escapeHtml(topAgents(r.agents))}</td>
        </tr>`;
      })
      .join('');

    el.modelTable.querySelectorAll('th[data-sort]').forEach(th => {
      th.classList.toggle('sorted', th.dataset.sort === modelSort.key);
    });
  }

  function renderAgentTable(rows) {
    const names = (raw && raw.agentNames) || {};
    const body = el.agentTable.querySelector('tbody');
    body.innerHTML = rows
      .map(a => {
        const models = Object.entries(a.models || {})
          .sort((x, y) => y[1] - x[1])
          .slice(0, 4)
          .map(([m, c]) => `<span class="tag">${escapeHtml(m)}×${c}</span>`)
          .join('');
        const fullName = names[a.agent] && names[a.agent] !== a.agent ? names[a.agent] : '';
        return `<tr>
          <td data-label="Agent"><strong>${escapeHtml(a.agent)}</strong>${fullName ? ` <span class="muted">${escapeHtml(fullName)}</span>` : ''}</td>
          <td class="num" data-label="场次">${a.games}</td>
          <td class="num win" data-label="胜">${a.wins}</td>
          <td class="num" data-label="胜率">${pct(a.winRate)}</td>
          <td data-label="模型分布">${models}</td>
        </tr>`;
      })
      .join('');
  }

  function renderMatchup(model, leaderboard) {
    if (!model) {
      el.matchupTitle.textContent = '选择模型查看';
      el.matchupBody.className = 'empty-block';
      el.matchupBody.textContent = '点击上方模型行';
      return;
    }
    const row = leaderboard.find(r => r.model === model);
    if (!row) {
      el.matchupTitle.textContent = model;
      el.matchupBody.className = 'empty-block';
      el.matchupBody.textContent = '当前筛选下无该模型';
      return;
    }
    el.matchupTitle.textContent = `${model} · 近期 ${row.recent?.join(', ') || '—'}`;
    const vs = Object.entries(row.vs || {})
      .map(([opp, s]) => ({
        opp,
        games: s.games,
        wins: s.wins,
        wr: s.games > 0 ? s.wins / s.games : 0,
      }))
      .sort((a, b) => b.games - a.games || b.wr - a.wr);

    if (!vs.length) {
      el.matchupBody.className = 'empty-block';
      el.matchupBody.textContent = '无对位数据';
      return;
    }

    el.matchupBody.className = 'table-wrap';
    el.matchupBody.innerHTML = `<table class="matchup-table">
      <thead><tr><th>对手模型</th><th class="num">交手</th><th class="num">占优</th><th class="num">占优率</th></tr></thead>
      <tbody>
        ${vs
          .map(
            v => `<tr>
            <td data-label="对手模型">${escapeHtml(v.opp)}</td>
            <td class="num" data-label="交手">${v.games}</td>
            <td class="num" data-label="占优">${v.wins}</td>
            <td class="num" data-label="占优率">${pct(v.wr)}</td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>
    <p class="hint" style="padding:8px 4px 0">「占优」= 自己获胜，或多人局中名次高于该对手。</p>`;
  }

  function renderMatches(matches) {
    const sorted = sortRows(matches, matchSort);
    el.matchCountLabel.textContent = `${sorted.length} 局`;
    const body = el.matchTable.querySelector('tbody');
    body.innerHTML = sorted
      .map(m => {
        const isDraw = isDrawMatch(m);
        const chips = (m.participants || [])
          .slice()
          .sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99))
          .map(p => {
            const cls = !isDraw && (p.isWinner || p.rank === 1) ? 'chip winner' : 'chip';
            const rk = p.rank != null ? `#${p.rank}` : '';
            return `<span class="${cls}" title="${escapeAttr(p.displayName)}"><span class="rk">${rk}</span>${escapeHtml(p.model)}<span class="rk">${escapeHtml(p.agent)}</span></span>`;
          })
          .join('');
        const winnerPart = isDraw
          ? null
          : (m.participants || []).find(p => p.isWinner || p.rank === 1);
        const winnerLabel = isDraw
          ? (m.reviewFlags?.deadlock ? '僵局' : '平局')
          : winnerPart
            ? `${winnerPart.model} (${winnerPart.agent})`
            : m.winner || '—';
        return `<tr>
          <td data-label="对局"><strong>${escapeHtml(m.recordId)}</strong></td>
          <td data-label="日期">${fmtDate(m.date)}</td>
          <td data-label="版本">${escapeHtml(m.version)}</td>
          <td data-label="地图">${escapeHtml(m.mapId)}</td>
          <td data-label="模式"><span class="tag ${modeClass(m.mode)}">${escapeHtml(modeLabel(m.mode))}</span></td>
          <td class="num" data-label="人数">${m.playerCount}</td>
          <td data-label="参赛模型"><div class="participant-chips">${chips}</div></td>
          <td class="win" data-label="胜者">${escapeHtml(winnerLabel)}</td>
          <td data-label="结束">${escapeHtml(REASON_LABELS[m.reason] || m.reason || '—')}</td>
          <td class="num" data-label="整轮">${m.rounds ?? '—'}</td>
          <td class="muted" data-label="Schema">${escapeHtml(m.schemaVersion || '—')}</td>
        </tr>`;
      })
      .join('');

    el.matchTable.querySelectorAll('th[data-msort]').forEach(th => {
      th.classList.toggle('sorted', th.dataset.msort === matchSort.key);
    });
  }

  function fillFilterOptions(allMatches) {
    const maps = [...new Set(allMatches.map(m => m.mapId).filter(Boolean))].sort();
    const players = [...new Set(allMatches.map(m => m.playerCount).filter(Boolean))].sort(
      (a, b) => a - b,
    );
    const models = [
      ...new Set(allMatches.flatMap(m => (m.participants || []).map(p => p.model))),
    ].sort();

    const keep = (select, items, allLabel = '全部') => {
      const cur = select.value;
      select.innerHTML =
        `<option value="">${allLabel}</option>` +
        items.map(v => `<option value="${escapeAttr(String(v))}">${escapeHtml(String(v))}</option>`).join('');
      if ([...select.options].some(o => o.value === cur)) select.value = cur;
    };

    keep(el.filterMap, maps);
    keep(el.filterPlayers, players);
    const modes = [...new Set(allMatches.map(m => m.mode).filter(Boolean))].sort();
    keep(el.filterMode, modes);
    keep(el.filterModel, models);
  }

  function applyAndRender() {
    if (!raw) return;
    const f = getFilters();
    filteredMatches = (raw.matches || []).filter(m => matchPasses(m, f));
    const agg = recomputeFromMatches(filteredMatches);
    renderKpis(agg.overview, raw.overview, filteredMatches);
    renderModelTable(agg.modelLeaderboard);
    renderAgentTable(agg.agentLeaderboard);
    renderBars(el.mapBars, agg.overview.mapDist);
    renderBars(el.reasonBars, agg.overview.reasonDist);
    renderMatchup(selectedModel, agg.modelLeaderboard);
    renderMatches(filteredMatches);
    syncMobileSortControls();
  }

  function syncSortControl(select, button, sort) {
    if (!select || !button) return;
    select.value = sort.key;
    const descending = sort.dir === 'desc';
    const icon = button.querySelector('.ui-icon');
    icon?.classList.toggle('icon-arrow-down', descending);
    icon?.classList.toggle('icon-arrow-up', !descending);
    button.setAttribute('aria-label', `当前${descending ? '降序' : '升序'}，切换排序方向`);
  }

  function syncMobileSortControls() {
    syncSortControl(el.modelSortMobile, el.modelSortDirection, modelSort);
    syncSortControl(el.matchSortMobile, el.matchSortDirection, matchSort);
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

  async function loadData() {
    setStatus('加载中…');
    try {
      const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      raw = await res.json();
      el.generatedAt.textContent = raw.generatedAt
        ? new Date(raw.generatedAt).toLocaleString()
        : '—';
      el.sourceCount.textContent = String(raw.source?.replayCount ?? raw.matches?.length ?? 0);
      el.dateRange.textContent =
        raw.overview?.dateMin && raw.overview?.dateMax
          ? `${fmtDate(raw.overview.dateMin)} → ${fmtDate(raw.overview.dateMax)}`
          : '—';
      fillFilterOptions(raw.matches || []);
      setStatus('已加载', 'ok');
      applyAndRender();
    } catch (err) {
      console.error(err);
      setStatus(`失败: ${window.ErrorText.describe(err)}`, 'err');
      el.kpiGrid.innerHTML = '';
      el.matchupBody.className = 'empty-block';
      el.matchupBody.textContent =
        '无法读取 /data/stats.json。请先运行 npm run stats 生成数据。';
    }
  }

  // events
  el.btnReload.addEventListener('click', () => loadData());
  el.btnReset.addEventListener('click', () => {
    el.filterVersion.value = '';
    el.filterMap.value = '';
    el.filterPlayers.value = '';
    el.filterMode.value = '';
    el.filterModel.value = '';
    el.filterSearch.value = '';
    selectedModel = null;
    applyAndRender();
  });
  // select 一次选择会同时触发 input 与 change，两者都绑会整套重算两遍，故只绑 change；
  // 搜索框没有 change 语义（失焦才触发），必须绑 input。
  for (const node of [
    el.filterVersion,
    el.filterMap,
    el.filterPlayers,
    el.filterMode,
    el.filterModel,
  ]) {
    node.addEventListener('change', () => applyAndRender());
  }
  el.filterSearch.addEventListener('input', () => applyAndRender());

  el.modelTable.querySelector('thead').addEventListener('click', e => {
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    const key = th.dataset.sort;
    if (modelSort.key === key) modelSort.dir = modelSort.dir === 'asc' ? 'desc' : 'asc';
    else {
      modelSort.key = key;
      modelSort.dir = key === 'model' ? 'asc' : 'desc';
    }
    applyAndRender();
  });

  el.modelTable.querySelector('tbody').addEventListener('click', async e => {
    const tr = e.target.closest('tr[data-model]');
    if (!tr) return;
    const model = tr.dataset.model;
    // 只有点模型名字才复制，不触发行选中；其余区域保持原有选中/取消逻辑。
    if (e.target.closest('td.model-name')) {
      const ok = await copyText(model);
      showCopyToast(ok ? `已复制：${model}` : '复制失败', ok);
      return;
    }
    selectedModel = selectedModel === model ? null : model;
    applyAndRender();
  });

  el.modelSortMobile?.addEventListener('change', () => {
    const key = el.modelSortMobile.value;
    modelSort = { key, dir: key === 'model' ? 'asc' : 'desc' };
    applyAndRender();
  });
  el.modelSortDirection?.addEventListener('click', () => {
    modelSort.dir = modelSort.dir === 'asc' ? 'desc' : 'asc';
    applyAndRender();
  });

  el.matchTable.querySelector('thead').addEventListener('click', e => {
    const th = e.target.closest('th[data-msort]');
    if (!th) return;
    const key = th.dataset.msort;
    if (matchSort.key === key) matchSort.dir = matchSort.dir === 'asc' ? 'desc' : 'asc';
    else {
      matchSort.key = key;
      matchSort.dir = key === 'recordId' || key === 'mapId' || key === 'mode' || key === 'reason' ? 'asc' : 'desc';
    }
    applyAndRender();
  });

  el.matchSortMobile?.addEventListener('change', () => {
    const key = el.matchSortMobile.value;
    matchSort = {
      key,
      dir: key === 'recordId' || key === 'mapId' || key === 'mode' || key === 'reason' ? 'asc' : 'desc',
    };
    applyAndRender();
  });
  el.matchSortDirection?.addEventListener('click', () => {
    matchSort.dir = matchSort.dir === 'asc' ? 'desc' : 'asc';
    applyAndRender();
  });

  loadData();
})();
