/* collect.js（window.RiverEyeCollect）：圖鑑的資料與入口（後端 collect.go／dex.go／team.go 的 /api/dex*；規則在 docs/agent/collect.md）。
 * 全部從自己的紀錄推導：登入的本人＋這台裝置送出的（outbox.js 的 sent，送件編號放 body 不放網址）。頁面在 dex.js，揭曉在 dex-reveal.js。
 *   show／hide：app.js 換到 /collect 時呼叫（交給 RiverEyeDex）。has／warm：聆聽時判斷「新」。gain：送出後的「收進圖鑑」與「拆開」。
 *   load／river／team／teamDo／teams／mark／content／snap／save：dex.js 與 dex-reveal.js 用。sandbox：演示（dex-tour.js）期間改用記憶體裡的示範資料。
 * 快照（localStorage rivereye-collect）：known（最近一次的物種，給 has）、seen2（看過的變體、聲音、地方）、opened（揭曉過的物種）、rv（揭曉過幾次）、
 * badges、sets（慶祝過的）、home（上次的主場河）、toured（看過或跳過自動演示）、gift（見面禮：'wait' 還沒拆、數字是拆開的時間）。 */
(function () {
  'use strict';
  var SNAP = 'rivereye-collect', HOME = '筏子溪';
  var SOUNDS = ['stream', 'rain', 'wind', 'thunder', 'engine', 'dog'];
  var PERIODS = ['清晨', '白天', '傍晚', '夜晚']; // 同 collect.go 的 collectPeriod、time.js 的 PERIODS

  function app() { return window.RiverEyeApp; }
  function esc(v) { return app().esc(v); }
  function L() { return window.RiverEyeListen || {}; }
  function sName(k) { return (L().SOUND_NAME || {})[k] || k; }

  /* ---------- 演示的沙盒 ----------
   * 演示（dex-tour.js）期間，資料（load／river／team／teams）、判斷與組隊（mark／teamDo）、快照（snap／save）都改用記憶體裡的示範資料，
   * 伺服器與這台裝置真正的快照一筆都不動；小套、紀念章、小知識（content）照舊用真的。box：{d, river, team, teams, snap, mark(), teamDo()}。 */
  var box = null;
  function copy(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function later(f, ms) { return new Promise(function (ok, no) { setTimeout(function () { try { ok(copy(f())); } catch (e) { no(e); } }, ms); }); }
  function sandbox(fx) { box = fx || null; cache = null; job = null; }

  /* ---------- 快照 ---------- */
  function snap() { if (box) return copy(box.snap) || {}; try { return JSON.parse(localStorage.getItem(SNAP) || '{}') || {}; } catch (_) { return {}; } }
  function save(o) { if (box) { box.snap = copy(o); return; } try { localStorage.setItem(SNAP, JSON.stringify(o)); } catch (_) {} }
  function sent() { var B = window.RiverEyeOutbox; return B && B.sent ? B.sent.list() : []; }
  function keys() { return sent().filter(function (x) { return x && x.key; }).slice(0, 200).map(function (x) { return { id: x.id, key: x.key }; }); }
  function keyOf(id) { var x = sent().filter(function (s) { return s && String(s.id) === String(id); })[0]; return x ? x.key : ''; }
  function authed() { if (box) return true; var a = window.RiverEyeAuth && RiverEyeAuth.read(); return Boolean(a && a.token); }
  function headers(h) { return window.RiverEyeAuth ? RiverEyeAuth.headers(h || {}) : h || {}; }
  function offline() { return new Error(navigator.onLine === false ? '離線中，連線後再看' : '暫時打不開，等一下再試'); } // 連不上、被擋（Failed to fetch）、伺服器錯都一樣
  function json(r) {
    return r.json().catch(function () { return {}; }).then(function (b) {
      if (r.ok) return b;
      var e = new Error(b && b.error || (r.status >= 500 ? '暫時打不開，等一下再試' : '沒有成功'));
      e.status = r.status;
      throw e;
    });
  }

  /* ---------- 臺北時間 ---------- */
  function tp(sec) { var d = new Date(sec * 1000 + 8 * 3600 * 1000); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours() }; }
  function periodOf(h) { return h >= 4 && h < 8 ? 0 : h >= 8 && h < 16 ? 1 : h >= 16 && h < 19 ? 2 : 3; }
  function seasonOf(m) { return m >= 2 && m <= 4 ? 0 : m >= 5 && m <= 7 ? 1 : m >= 8 && m <= 10 ? 2 : 3; } // 0 起算的月份：春 3–5、夏 6–8、秋 9–11、冬 12–2
  function now() { var t = tp(Date.now() / 1000); return { m: t.m, p: periodOf(t.h), s: seasonOf(t.m), key: t.y + '-' + (t.m < 9 ? '0' : '') + (t.m + 1) }; }

  /* ---------- 伺服器 ----------
   * 新欄位都是選用的：後端還是舊版時照舊推出實章、鉛筆章與主場河，頁面藏起線索、合作與隊伍。 */
  function fix(d) {
    d.home = d.home || { name: d.river || HOME, secs: [] };
    if (!d.home.name) d.home.name = d.river || HOME;
    d.home.secs = d.home.secs || [];
    d.marks = d.marks || { yes: 0, no: 0 };
    d.species.forEach(function (x) {
      if (x.solid == null) x.solid = x.tier !== 'maybe';
      x.v = x.v || [];
      x.m = x.m || [];
      x.rar = x.rar || 0;
      x.ask = x.ask || 0;
    });
    d.places.forEach(function (x) { x.v = x.v || []; });
    d.n.solid = d.n.solid != null ? d.n.solid : d.species.filter(function (x) { return x.solid; }).length;
    return d;
  }
  var cache = null, cacheAt = 0, job = null;
  function load(force) {
    if (box) return Promise.resolve(fix(copy(box.d)));
    if (!force && cache && Date.now() - cacheAt < 60000) return Promise.resolve(cache);
    if (job && !force) return job;
    var my = job = fetch('/api/dex', { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ reports: keys() }) })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        d = fix(d);
        if (job === my) job = null;
        cache = d; cacheAt = Date.now();
        var s = snap();
        s.known = { sp: d.species.map(function (x) { return x.sci; }), zh: d.species.map(function (x) { return x.zh; }), at: Date.now() };
        s.home = d.home.name;
        save(s);
        return d;
      }, function () { if (job === my) job = null; throw offline(); });
    return job;
  }
  function drop() { cache = null; }
  var rivers = {};
  function river(name) {
    if (box) return Promise.resolve(copy(box.river));
    if (!name) return Promise.resolve(null);
    var c = rivers[name];
    if (c && Date.now() - c.at < 120000) return c.p;
    var p = fetch('/api/dex/river?name=' + encodeURIComponent(name), { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    rivers[name] = { at: Date.now(), p: p };
    return p;
  }
  function team() {
    if (box) return Promise.resolve(copy(box.team));
    if (!authed()) return Promise.resolve(null);
    return fetch('/api/dex/team', { headers: headers(), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }
  function teamDo(body) {
    if (box) return later(function () { return box.teamDo(body); }, 350);
    return fetch('/api/dex/team', { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) })
      .catch(function () { throw offline(); }).then(json);
  }
  function teams(name) {
    if (box) return Promise.resolve(copy(box.teams));
    return fetch('/api/dex/teams?river=' + encodeURIComponent(name || HOME), { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }
  /* 示範帳號：每次打開網站，圖鑑從頭開始（供示範演示）。伺服器清掉判斷與隊伍，這裡清掉拆過、慶祝過、看過的快照與見面禮（看過演示、外觀與音效設定留著）。 */
  function demoReset() {
    if (box) return Promise.resolve();
    return fetch('/api/dex/reset', { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: '{}' })
      .catch(function () {}).then(function () {
        var s = snap();
        save({ home: s.home, demo: 1, toured: s.toured });
        drop();
      });
  }
  /* 鉛筆章的判斷：是牠（yes）／不是（no，順便送進辨識回報）。匿名的帶這台裝置的送件編號。 */
  function mark(report, sci, yes, text) {
    if (box) return later(function () { return box.mark(report, sci, yes); }, 300);
    var body = { report: Number(report), sci: sci, yes: Boolean(yes), ver: (document.querySelector('meta[name="rivereye-shell"]') || {}).content || '' };
    var k = keyOf(report);
    if (k) body.key = k;
    if (text) body.text = text;
    return fetch('/api/dex/mark', { method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) })
      .catch(function () { throw offline(); }).then(json).then(function (r) { drop(); return r; });
  }
  var kit = null; // 小套、紀念章、小知識（快取到下次開頁）
  function content() {
    if (kit) return kit;
    var get = function (u) { return fetch(u).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }); };
    kit = Promise.all([get('/dex-sets.json'), get('/dex-badges.json'), get('/species-fun.json')]).then(function (a) {
      return { sets: a[0].sets || [], badges: a[1].badges || [], lines: a[1].lines || {}, fun: a[2] || {} };
    });
    return kit;
  }
  var rstat = null; // 各河川公開觀察統計（從 /api/report-stats 推導，120 秒快取；演示沙盒不發請求）
  function riverStats() {
    if (box) return Promise.resolve({});
    if (rstat && Date.now() - rstat.at < 120000) return rstat.p;
    var p = fetch('/api/report-stats', { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      var m = {};
      (d && d.rivers || []).forEach(function (x) {
        if (x && x.river) m[x.river] = { n: Number(x.n) || 0, rec: Number(x.recordings) || 0 };
      });
      return m;
    }).catch(function () { return {}; });
    rstat = { at: Date.now(), p: p };
    return p;
  }

  /* 聆聽用：這一種圖鑑裡有沒有（true／false；還不知道回 null）。沒登入、這台也沒送過就是全新的。 */
  function has(sci, zh) {
    var k = snap().known;
    if (!k) return !authed() && !keys().length ? false : null;
    return k.sp.indexOf(sci) >= 0 || Boolean(zh && k.zh.indexOf(zh) >= 0);
  }
  function warm() { // 開始聆聽時：快照舊了就重查一次
    var k = snap().known;
    if ((authed() || keys().length) && (!k || Date.now() - k.at > 10 * 60 * 1000)) load(true).catch(function () {});
  }

  /* ---------- 送出之後：哪些是第一次收到，「拆開」就上演揭曉 ----------
   * 剛送出時伺服器還沒辨識完，物種與聲音用手機上的結果；時段與地方伺服器已經算得到。 */
  function gain(info) {
    var box = document.getElementById('collectGain');
    if (!box || !info || !info.id) return;
    box.hidden = true;
    load(true).then(function (d) {
      var sp = {}, zh = {}, so = {}, packs = [], small = [], A = window.RiverEyeDexArt;
      d.species.forEach(function (x) { sp[x.sci] = x; if (x.zh) zh[x.zh] = x; });
      d.sounds.forEach(function (x) { so[x.k] = x; });
      var fresh = function (x) { return !x || x.report === info.id; }, c = now(), t = info.at ? tp(info.at / 1000) : tp(Date.now() / 1000);
      (info.heard || []).forEach(function (s) {
        var got = sp[s.sci] || zh[s.zh];
        if (s.tier === 'rejected' || !fresh(got) || packs.some(function (p) { return p.sci === (got ? got.sci : s.sci); })) return;
        var x = got || { sci: s.sci, zh: s.zh, group: s.group || '', tier: s.tier, solid: s.tier !== 'maybe', rar: 0, first: Math.round((info.at || Date.now()) / 1000), report: info.id, v: [], m: [] };
        if (!x.solid && !x.ask) x.ask = info.id;
        packs.push(x);
      });
      var share = info.share || {}, peak = info.sounds || {};
      SOUNDS.forEach(function (k) { if (((share[k] || 0) > 0 || (peak[k] || 0) >= 0.5) && fresh(so[k])) small.push({ kind: 'sound', k: k, name: sName(k) }); });
      var p = periodOf(t.h), cell = d.cells.filter(function (x) { return x.m === t.m && x.p === p; })[0];
      if (fresh(cell)) small.push({ kind: 'cell', name: (t.m + 1) + ' 月' + PERIODS[p] });
      d.places.forEach(function (x) { if (x.report === info.id) small.push({ kind: 'place', name: x.name || '新的地方' }); });
      if (!packs.length && !small.length) return;
      var names = packs.map(function (x) { return x.zh || x.sci; }).concat(small.map(function (x) { return x.name; }));
      box.innerHTML = '<button type="button" class="after-x" data-cg-x aria-label="關閉"><span class="i i-x"></span></button><h2><span class="i i-collect" aria-hidden="true"></span>收進圖鑑</h2>'
        + (packs.length ? '<button type="button" class="cg-pack" data-cg-open>' + packStack(packs.length) + '<span><b>' + packs.length + ' 包新的章</b><small>拆開看看是誰</small></span></button>' : '')
        + (small.length ? '<div class="cg-list">' + small.map(function (x) {
          return '<span class="cg-item">' + (x.kind === 'sound' ? '<span class="i i-' + ((L().SOUND_ICON || {})[x.k] || 'sound') + '" aria-hidden="true"></span>' : '<span class="i i-' + (x.kind === 'cell' ? 'clock' : 'pin') + '" aria-hidden="true"></span>') + esc(x.name) + '</span>';
        }).join('') + '</div>' : '')
        + '<div class="after-acts"><a class="btn btn--secondary btn--small" href="/collect">看圖鑑</a></div>';
      box.__packs = packs;
      box.__river = d.home.name;
      box.hidden = false;
      var M = window.RiverEyeMotion;
      if (M) M.stagger(box.querySelectorAll('.cg-pack, .cg-item'), { delay: 120, step: 60, max: 8, frames: [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }] });
      if (window.RiverEyeMascot && RiverEyeMascot.collect) RiverEyeMascot.collect(packs.length ? [packs.length + ' 包新的章'] : names);
      if (A) A.defs();
    }).catch(function () {});
  }
  function packStack(n) {
    var s = '<span class="dx-pack-stack" aria-hidden="true">';
    for (var i = Math.min(3, n) - 1; i >= 0; i--) s += '<i class="dx-pack" style="--i:' + i + '"><b>？</b></i>';
    return s + '</span>';
  }
  document.addEventListener('click', function (e) {
    var x = e.target.closest && e.target.closest('[data-cg-x]');
    if (x) { x.closest('.collect-gain').hidden = true; return; }
    var o = e.target.closest && e.target.closest('[data-cg-open]');
    if (!o || !window.RiverEyeReveal) return;
    var box = o.closest('.collect-gain'), list = box.__packs || [];
    if (!list.length) return;
    RiverEyeReveal.open(list.map(function (x) { return item(x, box.__river); }), { river: box.__river }).then(function (done) {
      var s = snap();
      s.opened = (s.opened || []).concat(done.map(function (x) { return x.sci; }));
      s.rv = (s.rv || 0) + done.length;
      save(s);
      if (done.length >= list.length) o.remove();
    });
  });
  /* 揭曉用的一張卡：物種與這一次的時間、地方 */
  function item(x, rv) {
    var t = tp(x.first || Date.now() / 1000);
    return { sci: x.sci, zh: x.zh, group: x.group, rar: x.rar || 0, solid: x.solid !== false, ask: x.ask || 0, report: x.report, rfirst: Boolean(x.rfirst), river: rv || HOME,
      date: (t.m + 1) + '.' + (t.d < 10 ? '0' : '') + t.d, period: PERIODS[periodOf(t.h)], first: x.first };
  }

  /* ---------- 頁面（dex.js） ---------- */
  function show(el) { if (window.RiverEyeDex) RiverEyeDex.show(el); }
  function hide() { if (window.RiverEyeDex) RiverEyeDex.hide(); }

  window.RiverEyeCollect = { show: show, hide: hide, has: has, warm: warm, gain: gain, load: load, drop: drop, river: river, riverStats: riverStats, team: team, teamDo: teamDo, teams: teams, mark: mark, content: content,
    snap: snap, save: save, authed: authed, demoReset: demoReset, sandbox: sandbox, item: item, now: now, tp: tp, periodOf: periodOf, seasonOf: seasonOf, PERIODS: PERIODS, SOUNDS: SOUNDS, HOME: HOME, packStack: packStack };
})();
