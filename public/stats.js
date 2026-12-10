/* stats.js：統計（/stats）與每週河川（/week、/week/週代碼）。
 * 統計向 /api/report-stats 要（篩選寫在網址：river、basin、town、kind、tag、months），上次的結果存 localStorage，離線也看得到。
 * 圖都是自己畫的 SVG／表格：聽見（錄音、物種、類群、聲景、河邊有多吵）、每月的長條（需要關注疊在上面）、
 * 村里×月份的熱度表（點一列到地圖）、標籤、垃圾種類、河川。
 * 每週河川是 AI 每週一寫的週報（weekly.go），內文用 rich.js 畫。 */
(function () {
  'use strict';
  var KEY = 'rivereye-stats';
  var GROUPS = [['', '全部'], ['life', '生命'], ['sound', '河的聲音'], ['issue', '需要關注']];
  var SPANS = [[3, '3 個月'], [12, '1 年'], [36, '3 年']];
  var seq = 0;

  function esc(v) { return window.RiverEyeApp ? RiverEyeApp.esc(v) : String(v == null ? '' : v); }
  function n(v) { return Number(v || 0).toLocaleString('zh-TW'); }
  function params(q) { return new URLSearchParams(q || ''); }
  function qs(p) { var s = p.toString(); return s ? '?' + s : ''; }
  function monthName(m) { return Number(m.slice(5)) + ' 月'; }

  function save(q, d) { try { localStorage.setItem(KEY, JSON.stringify({ q: q, d: d })); } catch (_) {} }
  function saved(q) {
    try { var s = JSON.parse(localStorage.getItem(KEY) || 'null'); return s && s.q === q ? s.d : null; } catch (_) { return null; }
  }

  /* ---------- 圖 ---------- */
  // 每月的堆疊長條（其他紀錄在下、需要關注在上），上方標總數。
  function monthChart(months) {
    var W = 640, H = 200, pad = 22, bw = (W - 8) / months.length;
    var top = Math.max(1, Math.max.apply(null, months.map(function (m) { return m.n || 0; })));
    var bars = months.map(function (m, i) {
      var x = 4 + i * bw, w = Math.max(2, bw * 0.62), y = H - pad, out = '';
      [['n', (m.n || 0) - (m.issue || 0)], ['issue', m.issue || 0]].forEach(function (g) {
        if (!g[1]) return;
        var h = g[1] / top * (H - pad * 2);
        y -= h;
        out += '<rect class="sx-' + g[0] + '" x="' + (x + (bw - w) / 2).toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3"/>';
      });
      var total = m.n || 0;
      if (total) out += '<text class="sx-t" x="' + (x + bw / 2).toFixed(1) + '" y="' + (y - 5).toFixed(1) + '">' + total + '</text>';
      if (months.length <= 12 || i % 3 === 0) out += '<text class="sx-m" x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 5) + '">' + (m.m.slice(5) === '01' || i === 0 ? m.m.slice(2, 4) + '/' : '') + Number(m.m.slice(5)) + '</text>';
      return out;
    }).join('');
    return '<svg class="sx-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="每月紀錄數">' + bars + '</svg>';
  }

  function barList(rows, cls) {
    var top = Math.max(1, Math.max.apply(null, rows.map(function (r) { return r.n; })));
    return '<ul class="sx-bars">' + rows.map(function (r) {
      return '<li' + (r.grp ? ' class="is-' + esc(r.grp) + '"' : '') + '><span class="sx-bar-name">' + (r.icon || '') + esc(r.name) + '</span>'
        + '<span class="sx-bar"><i style="width:' + Math.max(3, r.n / top * 100).toFixed(1) + '%"></i></span><b>' + n(r.n) + '</b></li>';
    }).join('') + '</ul>';
  }

  // 村里×月份的熱度表：最近的六個月（篩選一年以上時），格子愈深回報愈多。
  function heat(places, months) {
    var cols = months.slice(-6);
    var top = 1;
    places.forEach(function (p) { cols.forEach(function (m) { top = Math.max(top, (p.months || {})[m.m] || 0); }); });
    return '<div class="sx-heat-wrap"><table class="sx-heat"><thead><tr><th>村里</th>' + cols.map(function (m) { return '<th>' + monthName(m.m) + '</th>'; }).join('')
      + '<th>合計</th></tr></thead><tbody>' + places.map(function (p) {
        return '<tr data-at="' + p.lat + ',' + p.lon + '"><th><b>' + esc(p.village || p.town) + '</b><small>' + esc((p.village ? p.town : '') + (p.river ? '・' + p.river : '')) + '</small></th>'
          + cols.map(function (m) {
            var v = (p.months || {})[m.m] || 0;
            return '<td style="--h:' + (v / top).toFixed(2) + '">' + (v || '') + '</td>';
          }).join('') + '<td class="sx-sum">' + p.n + (p.issue ? '<small>關注 ' + p.issue + '</small>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  /* ---------- 統計 ---------- */
  function filters(p, d) {
    var rivers = (d && d.rivers || []).map(function (r) { return r.river; });
    var river = p.get('river') || '';
    if (river && rivers.indexOf(river) < 0) rivers.unshift(river);
    var months = Number(p.get('months') || 12), group = p.get('kind') || (p.get('group') === 'bad' ? 'issue' : '');
    function chip(k, v, label, on) { return '<button type="button" data-k="' + k + '" data-v="' + esc(v) + '" aria-pressed="' + on + '">' + esc(label) + '</button>'; }
    return '<div class="sx-filter">'
      + '<label class="sx-river"><span class="sr-only">河川</span><select data-k="river"><option value="">全部河川</option>'
      + rivers.map(function (r) { return '<option' + (r === river ? ' selected' : '') + '>' + esc(r) + '</option>'; }).join('') + '</select></label>'
      + '<div class="src-filter" role="group" aria-label="期間">' + SPANS.map(function (s) { return chip('months', s[0] === 12 ? '' : s[0], s[1], months === s[0]); }).join('') + '</div>'
      + '<div class="src-filter" role="group" aria-label="種類">' + GROUPS.map(function (g) { return chip('kind', g[0], g[1], group === g[0]); }).join('') + '</div>'
      + '</div>';
  }

  function render(el, q, d, offline) {
    var p = params(q), t = d.total || {};
    var head = '<h1 class="screen-title screen-head">統計' + (p.get('river') ? '<small>' + esc(p.get('river')) + '</small>' : '') + '</h1>';
    var body, h = d.hear || {}, app = window.RiverEyeApp;
    function icon(name) { return app ? '<span class="' + app.tagIcon(name) + '"></span>' : ''; }
    if (!t.reports) {
      body = '<div class="sx-empty"><span class="i i-chart"></span><p>這段期間還沒有公開的紀錄</p><button class="btn btn--primary" type="button" data-listen><span class="i i-listen"></span>聽聽看</button></div>';
    } else {
      var cards = [['紀錄', t.reports], ['錄音', t.recordings || 0], ['聽到的物種', h.species || 0], ['需要關注', Math.round((t.issue_share || 0) * 100) + '%'], ['事件', t.events], ['村里', t.places]];
      if (t.dead_fish) cards.push(['死魚', t.dead_fish]);
      if (t.trash) cards.push(['垃圾', t.trash]);
      var tags = (d.tags || []).map(function (c) { return { name: c.name, n: c.n, grp: c.kind, icon: icon(c.name) }; });
      var heardList = (d.species || []).filter(function (s) { return s.heard; });
      var noisy = (d.rivers || []).filter(function (r) { return r.recordings; });
      body = '<dl class="sx-nums">' + cards.map(function (c) { return '<div><dt>' + c[0] + '</dt><dd>' + (typeof c[1] === 'number' ? n(c[1]) : c[1]) + '</dd></div>'; }).join('') + '</dl>'
        + (h.recordings ? '<section class="block"><div class="block-head"><h2><span class="i i-listen"></span>聽見</h2>'
          + (typeof h.ndsi === 'number' ? '<span class="block-sub">聲景指數 ' + h.ndsi.toFixed(2) + '<a href="/faq#faq-stats" aria-label="聲景指數是什麼">?</a></span>' : '') + '</div>'
          + '<div class="sx-cols">' + (heardList.length ? '<div>' + barList(heardList.map(function (s) { return { name: s.zh || s.sci, n: s.n, grp: 'life' }; })) + '</div>' : '')
          + '<div>' + ((h.groups || []).length ? barList(h.groups.map(function (g) { return { name: g.name, n: g.n, grp: 'life', icon: icon(g.name) }; })) : '')
          + ((h.sounds || []).length ? barList(h.sounds.map(function (g) { return { name: g.name, n: g.n, grp: 'sound', icon: icon(g.name) }; })) : '') + '</div></div>'
          + (noisy.length > 1 ? '<ul class="sx-rivers sx-noise">' + noisy.map(function (r) {
            return '<li><a href="/stats' + esc(qs(withParam(p, 'river', r.river))) + '"><b>' + esc(r.river) + '</b><small>' + n(r.recordings) + ' 段錄音'
              + (typeof r.engine_share === 'number' ? '・引擎聲 ' + Math.round(r.engine_share * 100) + '%' : '') + '</small><span>' + (typeof r.ndsi === 'number' ? r.ndsi.toFixed(2) : '–') + '</span></a></li>';
          }).join('') + '</ul>' : '') + '</section>' : '')
        + '<section class="block"><div class="block-head"><h2>每月</h2><span class="sx-legend"><i class="sx-n"></i>紀錄<i class="sx-issue"></i>需要關注</span></div>' + monthChart(d.months || []) + '</section>'
        + ((d.places || []).length ? '<section class="block"><div class="block-head"><h2>地點</h2></div>' + heat(d.places.slice(0, 12), d.months || []) + '</section>' : '')
        + '<section class="block sx-cols"><div><div class="block-head"><h2>標籤</h2></div>' + barList(tags) + '</div>'
        + ((d.objects || []).length ? '<div><div class="block-head"><h2>垃圾種類</h2></div>' + barList(d.objects) + '</div>' : '') + '</section>'
        + (!p.get('river') && (d.rivers || []).length > 1 ? '<section class="block"><div class="block-head"><h2>河川</h2></div><ul class="sx-rivers">' + d.rivers.map(function (r) {
          return '<li><a href="/stats' + esc(qs(withParam(p, 'river', r.river))) + '"><b>' + esc(r.river) + '</b><small>' + esc(r.basin || '') + '</small><span>' + n(r.n) + '</span></a></li>';
        }).join('') + '</ul></section>' : '');
    }
    el.innerHTML = '<div class="sx-page">' + head + filters(p, d) + body
      + '<p class="sx-foot">' + (offline ? '離線中・' : '') + '只算通過審查的公開紀錄'
      + (t.reports ? '・<a href="/api/report-stats.csv' + esc(q) + '" download>下載 CSV</a>' : '') + '・<a href="/week">每週河川</a>・<a href="/faq#faq-stats">統計怎麼算</a></p></div>';
    var M = window.RiverEyeMotion; // 數字像里程表捲出來、卡片依序浮上，下面的區塊捲到才浮上（長條在 styles.css 長出來）
    if (M) {
      M.stagger(el.querySelectorAll('.sx-nums > div'), { step: 40 });
      el.querySelectorAll('.sx-nums dd').forEach(function (dd, k) { M.roll(dd, { delay: 80 + 40 * k }); });
      M.seen(el.querySelectorAll('.sx-page > .block, .sx-page > section'));
    }
  }

  function withParam(p, k, v) {
    var c = new URLSearchParams(p.toString());
    if (v) c.set(k, v); else c.delete(k);
    return c;
  }

  function loadStats(el, q) {
    var mine = ++seq;
    var cached = saved(q);
    if (cached) render(el, q, cached, false);
    else el.innerHTML = '<div class="sx-page"><h1 class="screen-title screen-head">統計</h1><span class="skel skel--w60"></span><span class="skel"></span></div>';
    fetch('/api/report-stats' + q, { cache: 'no-cache', headers: window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {} }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      if (mine !== seq) return;
      save(q, d);
      render(el, q, d, false);
    }).catch(function () {
      if (mine !== seq) return;
      if (cached) render(el, q, cached, true);
      else el.querySelector('.sx-page').insertAdjacentHTML('beforeend', '<p class="sx-foot">目前無法取得，連線後再試一次</p>');
    });
  }

  /* ---------- 每週河川 ---------- */
  function loadWeek(el, path) {
    var mine = ++seq;
    var code = path.replace(/^\/week\/?/, '');
    el.innerHTML = '<div class="sx-page"><h1 class="screen-title screen-head">每週河川</h1><span class="skel skel--w60"></span><span class="skel"></span></div>';
    fetch(code ? '/api/weekly/' + encodeURIComponent(code) : '/api/weekly', { cache: 'no-cache' }).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      if (mine !== seq) return;
      if (!d || (!code && !d.latest)) {
        el.innerHTML = '<div class="sx-page"><h1 class="screen-title screen-head">每週河川</h1><div class="sx-empty"><span class="i i-spark"></span><p>每週一早上發布</p><a class="btn btn--secondary" href="/stats"><span class="i i-chart"></span>看統計</a></div></div>';
        return;
      }
      if (!code) d = Object.assign({ others: d.items }, d.latest);
      try { localStorage.setItem(KEY + '-week', JSON.stringify(d)); } catch (_) {}
      weekRender(el, d);
    }).catch(function () {
      if (mine !== seq) return;
      var last = null;
      try { last = JSON.parse(localStorage.getItem(KEY + '-week') || 'null'); } catch (_) {}
      if (last && (!code || last.week === code)) { weekRender(el, last); return; } // 離線：上次看的那一份
      el.querySelector('.sx-page').insertAdjacentHTML('beforeend', '<p class="sx-foot">目前無法取得，連線後再試一次</p>');
    });
  }

  function weekRender(el, d) {
    var page = document.createElement('div');
    page.className = 'sx-page week-page';
    page.innerHTML = '<p class="week-kicker">每週河川・' + esc(d.range || d.week || '') + '</p><h1 class="screen-title week-title">' + esc(d.title || '') + '</h1>';
    if (window.RiverEyeRich && d.doc) {
      var c = RiverEyeRich.ctx();
      page.insertAdjacentHTML('beforeend', '<div class="rich week-doc">' + RiverEyeRich.blocks(d.doc.content, c) + RiverEyeRich.notes(c) + '</div>');
    }
    var others = (d.others || []).filter(function (w) { return w.week !== d.week; });
    page.insertAdjacentHTML('beforeend', (others.length ? '<section class="block"><div class="block-head"><h2>往期</h2></div><ul class="sx-rivers">' + others.map(function (w) {
      return '<li><a href="/week/' + esc(w.week) + '"><b>' + esc(w.title) + '</b><small>' + esc(w.range || w.week) + '</small></a></li>';
    }).join('') + '</ul></section>' : '') + '<p class="sx-foot">AI 依本站的資料自動撰寫，數字都來自資料・<a href="/stats">統計</a>・<a href="/faq#faq-week">怎麼寫的</a></p>');
    el.replaceChildren(page);
    if (window.RiverEyeRich) RiverEyeRich.bind(page);
  }

  /* ---------- 畫面 ---------- */
  var bound = null;
  function bind(el) {
    if (bound === el) return;
    bound = el;
    el.addEventListener('click', function (event) {
      var b = event.target.closest('button[data-k]');
      if (b) {
        var p = withParam(params(location.search), b.getAttribute('data-k'), b.getAttribute('data-v'));
        RiverEyeApp.show('stats', { push: true, query: qs(p) });
        return;
      }
      var q = event.target.closest('[data-ask]');
      if (q && window.RiverEyeApp) { RiverEyeApp.ask({ prompt: q.getAttribute('data-ask'), send: true }); return; }
      var row = event.target.closest('tr[data-at]');
      if (row && window.RiverEyeApp) {
        var at = row.getAttribute('data-at').split(',').map(Number);
        if (at.every(isFinite) && (at[0] || at[1])) RiverEyeApp.mapGo({ at: [at[0], at[1], 15], layers: ['points'] });
      }
    });
    el.addEventListener('change', function (event) {
      var s = event.target.closest('select[data-k]');
      if (!s) return;
      RiverEyeApp.show('stats', { push: true, query: qs(withParam(params(location.search), 'river', s.value)) });
    });
  }

  function show(el, name, arg) {
    bind(el);
    if (name === 'week') loadWeek(el, arg || '/week');
    else loadStats(el, arg || '');
  }

  window.RiverEyeStats = { show: show };
})();
