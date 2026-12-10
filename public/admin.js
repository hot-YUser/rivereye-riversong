/* admin.js：後台單頁（/admin、/admin/分區/…，window.RiverEyeAdmin）。分區：總覽 home、審查 review、故事 stories、公告 notices、帳號 users、工具 tools，
 * 各自一支 admin-分區.js，第一次打開才載入，載入後以 RiverEyeAdmin.sections[分區] = { mount(el, 路徑其餘段), unmount() } 登記。
 * 外觀沿用前台（styles.css 的代幣與元件、app.js 的外觀選單、點按回饋與通知）；後台專屬的版面在 admin.css。
 * 資料權限一律由伺服器的 requireAdmin 把關；這裡的守門只決定要不要顯示畫面。 */
(function () {
  'use strict';
  var VER = (document.querySelector('meta[name="rivereye-shell"]') || {}).content || '';
  var A = window.RiverEyeAdmin = { sections: {}, me: null };
  var view = document.getElementById('admView');
  var skipPop = false, pendingGo = null; // 關對話框時退回它那筆紀錄：不重畫畫面；退回還沒完成前要換頁就先排隊
  function $(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function headers(extra) { return window.RiverEyeAuth ? RiverEyeAuth.headers(extra) : extra || {}; }
  function login() { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search); }

  /* api(方法, 路徑, JSON 主體 或 FormData)：失敗丟出 Error（message 是伺服器給的原因，status、data 附上）；401 回登入頁。 */
  function api(method, path, body) {
    var opt = { method: method, headers: headers() };
    if (body instanceof FormData) opt.body = body;
    else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(path, opt).then(function (r) {
      return r.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) {}
        if (r.status === 401) { login(); throw Object.assign(new Error('需要重新登入管理員帳號'), { status: 401 }); }
        if (!r.ok) throw Object.assign(new Error((data && data.error) || '伺服器回應 ' + r.status), { status: r.status, data: data });
        return data;
      });
    }, function () { throw new Error(navigator.onLine === false ? '離線中，連線後再試' : '連不上伺服器'); });
  }
  /* 帶身分取圖（未公開回報的相片 <img> 帶不了 Authorization）：回傳 blob 網址，用完 URL.revokeObjectURL。 */
  function blobURL(path) {
    return fetch(path, { headers: headers() }).then(function (r) { return r.ok ? r.blob() : Promise.reject(new Error('HTTP ' + r.status)); }).then(URL.createObjectURL);
  }
  /* 匯出：伺服器產生完整的 CSV（不受畫面只載入一頁的限制）。 */
  function download(path, fallback) {
    return fetch(path, { headers: headers() }).then(function (r) {
      if (r.status === 401) { login(); throw new Error('需要重新登入'); }
      if (!r.ok) throw new Error('匯出失敗（' + r.status + '）');
      var cd = r.headers.get('Content-Disposition') || '', m = /filename\*=UTF-8''([^;]+)/.exec(cd);
      var name = m ? decodeURIComponent(m[1]) : fallback || 'rivereye.csv';
      return r.blob().then(function (b) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(b);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      });
    });
  }
  function toast(text) { if (window.RiverEyeApp) RiverEyeApp.toast(text); }
  function busy(btn, on) {
    if (!btn) return;
    btn.disabled = on;
    if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
  }
  /* 按鈕處理中＋失敗通知：run(按鈕, () => Promise) */
  function run(btn, fn) {
    if (btn && btn.disabled) return Promise.resolve();
    busy(btn, true);
    return Promise.resolve().then(fn).catch(function (e) { if (e && e.status !== 401) toast(e.message || '失敗了'); throw e; })
      .finally(function () { busy(btn, false); });
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function when(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function ago(ts) {
    if (!ts) return '';
    var s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return '剛剛';
    if (s < 3600) return Math.floor(s / 60) + ' 分鐘前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小時前';
    if (s < 86400 * 30) return Math.floor(s / 86400) + ' 天前';
    return when(ts).slice(0, 10);
  }
  function span(sec) { // 經過多久（秒 → 文字）
    if (sec < 0) return '—';
    if (sec < 3600) return Math.max(1, Math.round(sec / 60)) + ' 分鐘';
    if (sec < 86400 * 2) return (sec / 3600).toFixed(sec < 36000 ? 1 : 0) + ' 小時';
    return (sec / 86400).toFixed(1) + ' 天';
  }
  function bytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }
  function num(n) { return Number(n || 0).toLocaleString('zh-TW'); }

  /* ---------- 對話框（手機從底部升起、桌機置中） ----------
   * dialog({ title, body: HTML, ok: '確定', danger, wide }) → Promise：按確定給表單資料（FormData），取消給 null。
   * 表單裡的 required 欄位沒填不會送出。 */
  function dialog(opts) {
    return new Promise(function (resolve) {
      var d = document.createElement('dialog');
      d.className = 'sheet adm-dlg' + (opts.wide ? ' is-wide' : '');
      d.innerHTML = '<form method="dialog" class="adm-dlg-body"><h2>' + esc(opts.title || '') + '</h2>' + (opts.body || '')
        + '<p class="form-msg err" data-msg></p><div class="adm-dlg-acts"><button type="button" class="btn btn--secondary" data-cancel>取消</button>'
        + (opts.ok === false ? '' : '<button type="submit" class="btn ' + (opts.danger ? 'btn--secondary btn--danger' : 'btn--primary') + '" data-ok>' + esc(opts.ok || '確定') + '</button>') + '</div></form>';
      document.body.appendChild(d);
      var done = false;
      function finish(value) {
        if (done) return;
        done = true;
        if (d.open) d.close();
        d.remove();
        if (history.state && history.state.admDlg) { skipPop = true; history.back(); }
        resolve(value);
      }
      d.addEventListener('submit', function (event) {
        event.preventDefault();
        var form = d.querySelector('form'), data = new FormData(form);
        if (opts.check) {
          var problem = opts.check(data, form);
          if (problem) { d.querySelector('[data-msg]').textContent = problem; return; }
        }
        finish(data);
      });
      d.querySelector('[data-cancel]').addEventListener('click', function () { finish(null); });
      d.addEventListener('cancel', function (event) { event.preventDefault(); finish(null); });
      d.addEventListener('click', function (event) { if (event.target === d) finish(null); });
      d.addEventListener('admback', function () { done = true; d.close(); d.remove(); resolve(null); });
      d.showModal();
      history.pushState({ admDlg: 1 }, '');
      var first = d.querySelector('input:not([type="hidden"]), select, textarea');
      if (first && !matchMedia('(pointer: coarse)').matches) first.focus();
      if (opts.open) opts.open(d);
    });
  }
  function confirm(title, text, ok, danger) {
    return dialog({ title: title, body: text ? '<p class="adm-dlg-text">' + esc(text) + '</p>' : '', ok: ok || '確定', danger: danger }).then(function (r) { return r !== null; });
  }

  /* 河川標籤：搜尋河名、從清單選（同名的溪各地都有，所以一定帶流域），也可以不綁河。
   * riverField(目前的 {river, basin} 或 null) → { html, bind(對話框) → 取值函式 } */
  function riverField(cur) {
    var html = '<div class="field adm-form"><label for="rvTag">河川標籤（選填）</label><input id="rvTag" type="search" placeholder="輸入河名，例如 筏子溪" autocomplete="off"></div>'
      + '<p class="adm-note" data-tagnow></p><ul class="rv-river-list" data-rivers></ul>';
    return { html: html, bind: function (d) {
      var pick = cur && cur.river ? { river: cur.river, basin: cur.basin || '' } : null;
      var box = d.querySelector('[data-rivers]'), input = d.querySelector('#rvTag'), now = d.querySelector('[data-tagnow]'), t = 0;
      function paint() {
        now.innerHTML = pick ? '目前：<b>' + esc(pick.river) + '</b>' + (pick.basin ? '（' + esc(pick.basin) + '流域）' : '') + '　<button type="button" class="btn--link btn--danger" data-untag>不綁河</button>' : '目前沒有綁河';
      }
      paint();
      input.addEventListener('input', function () {
        clearTimeout(t);
        t = setTimeout(function () {
          var v = input.value.trim();
          if (!v) { box.innerHTML = ''; return; }
          fetch('/api/rivers?limit=12&q=' + encodeURIComponent(v)).then(function (r) { return r.json(); }).then(function (res) {
            box.innerHTML = (res.items || []).map(function (x) {
              var basin = (x.basin_name || '').replace(/流域$/, '') || x.parent_name || '';
              return '<li><button type="button" data-name="' + esc(x.name) + '" data-basin="' + esc(basin) + '" aria-pressed="' + !!(pick && pick.river === x.name && pick.basin === basin) + '">' + esc(x.name) + '<small>' + esc(basin ? basin + '流域' : '') + '</small></button></li>';
            }).join('') || '<li class="adm-note">找不到這條河</li>';
          }).catch(function () {});
        }, 250);
      });
      d.addEventListener('click', function (event) {
        var b = event.target.closest('[data-name]');
        if (b) {
          box.querySelectorAll('[aria-pressed]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
          pick = { river: b.getAttribute('data-name'), basin: b.getAttribute('data-basin') };
          paint();
        } else if (event.target.closest('[data-untag]')) {
          pick = null;
          box.querySelectorAll('[aria-pressed]').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
          paint();
        }
      });
      return function () { return pick; };
    } };
  }

  /* ---------- 共用片段 ---------- */
  function head(title, actions, sub) {
    return '<header class="adm-head"><div><h1 class="screen-title">' + esc(title) + '</h1>' + (sub ? '<p class="adm-sub">' + sub + '</p>' : '') + '</div>'
      + (actions ? '<div class="adm-head-acts">' + actions + '</div>' : '') + '</header>';
  }
  function csvButton(name, label) {
    return '<button type="button" class="btn btn--small btn--secondary" data-csv="' + esc(name) + '"><span class="i i-upload"></span>' + esc(label || '匯出 CSV') + '</button>';
  }
  document.addEventListener('click', function (event) {
    var b = event.target.closest && event.target.closest('[data-csv]');
    if (!b) return;
    run(b, function () { return download('/api/admin/export/' + b.getAttribute('data-csv') + '.csv'); }).catch(function () {});
  });

  /* ---------- 載入分區 ---------- */
  var loaded = {};
  function script(src) {
    if (!loaded[src]) {
      loaded[src] = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = src + (VER ? '?v=' + encodeURIComponent(VER) : '');
        s.onload = resolve;
        s.onerror = function () { delete loaded[src]; reject(new Error('載入失敗，請檢查連線')); };
        document.head.appendChild(s);
      });
    }
    return loaded[src];
  }
  function style(href) {
    if (document.querySelector('link[href^="' + href + '"]')) return;
    var l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href + (VER ? '?v=' + encodeURIComponent(VER) : '');
    document.head.appendChild(l);
  }
  var SECS = { home: '總覽', review: '審查', feedback: '回饋', stories: '故事', notices: '公告', users: '帳號', tools: '工具' };
  var current = null, seq = 0;
  function parse(path) {
    var parts = path.replace(/^\/admin\/?/, '').split('/').filter(Boolean).map(function (x) { try { return decodeURIComponent(x); } catch (_) { return x; } });
    var sec = SECS[parts[0]] ? parts.shift() : 'home';
    return { sec: sec, rest: parts };
  }
  var shown = location.pathname + location.search; // 目前畫面的網址（離開被擋下時退回這裡）
  function render() {
    if (!A.me) return;
    var p = parse(location.pathname), my = ++seq;
    shown = location.pathname + location.search;
    if (current && A.sections[current] && A.sections[current].unmount) A.sections[current].unmount();
    current = null;
    document.querySelectorAll('#admNav [data-sec]').forEach(function (a) {
      if (a.getAttribute('data-sec') === p.sec) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    document.title = SECS[p.sec] + '｜聽見河唱後台';
    view.innerHTML = '<p class="adm-wait"><span class="skel skel--w60"></span><span class="skel"></span><span class="skel"></span></p>';
    script('/admin-' + p.sec + '.js').then(function () {
      if (my !== seq) return;
      current = p.sec;
      view.classList.remove('is-enter');
      void view.offsetWidth;
      view.classList.add('is-enter');
      A.sections[p.sec].mount(view, p.rest, location.search);
    }, function (e) { if (my === seq) view.innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }
  function go(path, replace) {
    if (skipPop) { pendingGo = [path, replace]; return; } // history.back() 是非同步的：先換頁會被它退回去
    if (path === location.pathname + location.search) return;
    if (A.leave && !A.leave()) return; // 編輯中有沒存的內容
    history[replace ? 'replaceState' : 'pushState'](null, '', path);
    render();
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var a = event.target.closest && event.target.closest('a[href^="/admin"]');
    if (!a || a.target) return;
    event.preventDefault();
    go(a.getAttribute('href'));
  });
  window.addEventListener('popstate', function () {
    if (skipPop) {
      skipPop = false;
      if (pendingGo) { var g = pendingGo; pendingGo = null; go(g[0], g[1]); }
      return;
    }
    var open = document.querySelector('dialog.adm-dlg[open]');
    if (open) { open.dispatchEvent(new Event('admback')); return; } // 返回鍵先關對話框
    if (window.RiverEyeRich && RiverEyeRich.back()) return;
    if (A.leave && !A.leave()) { history.pushState(null, '', shown); return; } // 編輯中有沒存的內容
    render();
  });

  /* 待審數（分頁列上的小數字）：每分鐘更新，分頁在背景時不問。 */
  function pending() {
    if (document.hidden || !A.me) return;
    api('GET', '/api/admin/overview').then(function (o) { A.badge(o.reports.pending); A.fbBadge((o.feedback || {}).open); A.overview = o; }, function () {});
  }
  function count(id, n) {
    var b = $(id);
    if (!b) return;
    b.hidden = !n;
    b.textContent = n > 99 ? '99+' : String(n || '');
  }
  A.badge = function (n) { count('admPending', n); };
  A.fbBadge = function (n) { count('admFeedback', n); }; // 待處理的回饋
  setInterval(pending, 60000);
  document.addEventListener('visibilitychange', pending);

  /* 守門：向伺服器確認是管理員才顯示；網路不通保留登入、顯示可重試。 */
  function gate() {
    if (!window.RiverEyeAuth) return;
    RiverEyeAuth.me().then(function (u) {
      if (!u) { login(); return; }
      if (u.unverified) {
        view.innerHTML = '<p class="adm-empty">連不上伺服器，還沒確認管理員身分。<button type="button" class="btn btn--small btn--secondary" id="admRetry">再試一次</button></p>';
        $('admRetry').addEventListener('click', gate);
        return;
      }
      if (!u.is_admin) { location.replace('/'); return; }
      A.me = u;
      render();
      pending();
    });
  }

  Object.assign(A, { api: api, blobURL: blobURL, download: download, toast: toast, busy: busy, run: run, esc: esc, when: when, ago: ago, span: span, bytes: bytes, num: num,
    dialog: dialog, confirm: confirm, riverField: riverField, head: head, csvButton: csvButton, script: script, style: style, go: go, render: render, ver: VER });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', gate);
  else gate();
})();
