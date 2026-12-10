/* dex-tour.js（window.RiverEyeTour）：圖鑑的全自動演示（dex.js 用到才載入；規則在 docs/agent/collect.md「演示」）。
 * 像播影片：在真的頁面上，手指移過去、點下去，揭曉、章的小頁、組隊都是真的程式在跑。資料是 collect.js 沙盒裡的示範資料（fixture），
 * 伺服器與這台裝置真正的快照一筆都不動。字幕講故事（秧仔關掉也看得懂），秧仔在關鍵時刻開口，音效沿用揭曉的（第一次點按之前瀏覽器不准出聲）。
 *   start({kind, page, home})：first 第一次進圖鑑（基本段＋看見深度＋見面禮）；how 看看怎麼玩；demo 示範帳號（先從頭開始）。how、demo 演完基本段選版本。
 *   on()：演示中（揭曉與章的小頁不佔瀏覽紀錄）；back()：app.js 的 popstate 先問它；stop(quiet)：quiet＝圖鑑頁已經不在（不動瀏覽紀錄、不重畫）。
 * 暫停、倍速（1×／1.5×／2×／3×）、下一段、結束一直看得到（WCAG 2.2.2）；返回鍵與 Esc 結束，點空白處暫停。演完或中途結束都送一包見面禮（還沒拿過的話）。
 * 每一段（CH）只教一件事：run 是劇本，fx 是「這一段演完之後資料應該長怎樣」（按「下一段」跳過時補上，必須可以重複做）。 */
(function () {
  'use strict';
  var SKIN_KEY = 'rivereye-dex-skin', SOUND_KEY = 'rivereye-dex-sound', SPEED_KEY = 'rivereye-dex-speed', SPEEDS = [1, 1.5, 2, 3], SKIP = { skip: 1 }, CUT = { cut: 1 };
  var HOME = '筏子溪', SECS = ['北段', '中段', '南段'], UP = 9001, MID = 9002, DOWN = 9003;
  var KF = 'Alcedo atthis', EGRET = 'Egretta garzetta', HEN = 'Gallinula chloropus', FROG = 'Hylarana guentheri', PRINIA = 'Prinia flaviventris', RARE = 'Rostratula benghalensis';
  var NOW_R = 990060, FROG_R = 990070, RARE_R = 990080, CODE = 'RV7K2Q';
  function C() { return window.RiverEyeCollect; }
  function D() { return window.RiverEyeDex; }
  function R() { return window.RiverEyeReveal; }
  function M() { return window.RiverEyeMotion; }
  function esc(v) { return RiverEyeApp.esc(v); }
  function icon(n) { return '<span class="i i-' + n + '" aria-hidden="true"></span>'; }
  function calm() { return Boolean(M() && M().calm()); }
  function q(sel) { return typeof sel === 'string' ? document.querySelector(sel) : sel; }
  function get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function put(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) {} }
  function sfx(n, a) { if (R()) R().sfx(n, a); }
  function say(kind, t) { var y = window.RiverEyeMascot; return Boolean(y && y.dex && y.dex(kind, t || '')); }
  function add(list, v) { if (list && list.indexOf(v) < 0) list.push(v); }
  function skin() { var s = get(SKIN_KEY); return s === 'card' || s === 'paper' ? s : 'stamp'; }
  function savedSpeed() { var v = Number(get(SPEED_KEY)); return SPEEDS.indexOf(v) >= 0 ? v : 1; }
  function anim(el, frames, opt) {
    var mo = M(), a = mo && el ? mo.go(el, frames, opt) : null;
    if (a && T && T.speed !== 1) a.playbackRate = T.speed;
    return a;
  }

  /* ---------- 示範資料：時間從現在往回推（臺北時間） ---------- */
  function sec() { return Math.floor(Date.now() / 1000); }
  function day(n, h, mi) { var t = C().tp(sec() - n * 86400); return Math.floor(Date.UTC(t.y, t.m, t.d, h - 8, mi || 0) / 1000); }
  function vOf(s) { var t = C().tp(s); return C().seasonOf(t.m) * 4 + C().periodOf(t.h); }
  function fixture(kind, call) {
    var n = C().now(), P = n.p, rid = 990100, night = day(9, 20, 10);
    function sp(sci, zh, group, rar, times, pencil) { // times：[[秒, 地方, 紀錄編號]]，m 同 collect.go：[紀錄, 時間, 等級, t0, 有錄音, 地方, 自己的]
      var m = times.map(function (x) { return [x[2] || ++rid, x[0], pencil ? 1 : 2, 1.2, 1, x[1], 1]; }), v = {};
      times.forEach(function (x) { v[vOf(x[0])] = 1; });
      return { sci: sci, zh: zh, group: group, tier: pencil ? 'maybe' : 'likely', n: times.length, first: Math.min.apply(null, times.map(function (x) { return x[0]; })), report: m[0][0],
        solid: !pencil, you: false, ask: pencil ? m[0][0] : 0, rar: rar, rfirst: false, v: Object.keys(v).map(Number).sort(function (a, b) { return a - b; }), m: m };
    }
    var d = { reports: 12, home: { name: HOME, secs: SECS }, marks: { yes: 2, no: 0 }, n: {}, cells: [], places: [], demo: kind === 'demo', // demo：頁首照舊是「全自動演示」
      species: [
        sp(KF, '翠鳥', 'Aves', 3, [[day(300, 7), UP], [day(210, 13), UP], [day(120, 6, 40), UP], [day(45, 17), UP], [day(20, 7, 20), UP], [day(6, 10), UP]]),
        sp('Pycnonotus sinensis', '白頭翁', 'Aves', 1, [[day(45, 7), UP], [day(6, 9), UP]]),
        sp('Passer montanus', '麻雀', 'Aves', 1, [[day(45, 7, 10), UP]]),
        sp('Spilopelia chinensis', '珠頸斑鳩', 'Aves', 1, [[day(30, 8), UP]]),
        sp('Acridotheres javanicus', '白尾八哥', 'Aves', 1, [[day(20, 12), UP]]),
        sp('Ardea alba', '大白鷺', 'Aves', 1, [[day(12, 16, 30), UP]]),
        sp('Nycticorax nycticorax', '夜鷺', 'Aves', 1, [[night, UP, 990001]]),
        sp('Duttaphrynus melanostictus', '黑眶蟾蜍', 'Amphibia', 1, [[night, UP, 990001]]),
        sp('Fejervarya limnocharis', '澤蛙', 'Amphibia', 1, [[night, UP, 990001]]),
        sp('Microhyla fissipes', '小雨蛙', 'Amphibia', 2, [[night, UP, 990001]]),
        sp(PRINIA, '灰頭鷦鶯', 'Aves', 1, [[day(3, 9), UP]], true)
      ],
      sounds: [{ k: 'stream', n: 6, first: day(45, 7), report: 990002 }, { k: 'rain', n: 1, first: day(25, 15), report: 990003 }] };
    [0, 1, 2, 3].forEach(function (p) { // 上個月四個時段都聽過；這個月就差現在這個時段
      d.cells.push({ m: (n.m + 11) % 12, p: p, n: 2, first: day(35, [6, 12, 17, 21][p]), report: 990004 });
      if (p !== P) d.cells.push({ m: n.m, p: p, n: 1, first: day(2, [6, 12, 17, 21][p]), report: 990005 });
    });
    var up = {};
    d.species.forEach(function (x) { x.m.forEach(function (m) { up[vOf(m[1])] = 1; }); });
    d.places.push({ id: 1, name: '上游河岸', river: HOME, n: 9, first: day(300, 7), report: 990006, place: UP, v: Object.keys(up).map(Number), pos: 0.16, sec: 0 });

    var away = function (k) { var mm = 0; for (var i = 3; i < 3 + k; i++) mm |= 1 << ((n.m + i) % 12); return mm; }; // 其他季節：不含這個月
    var heard = [
      { sci: FROG, zh: '貢德氏赤蛙', group: 'Amphibia', n: 7, mm: 4095, pp: 8, ss: 4 },
      { sci: 'Gorsachius melanolophus', zh: '黑冠麻鷺', group: 'Aves', n: 4, mm: 4095, pp: 12, ss: 6 },
      { sci: 'Lanius cristatus', zh: '紅尾伯勞', group: 'Aves', n: 3, mm: 4095, pp: 3, ss: 3 },
      { sci: 'Zosterops simplex', zh: '斯氏繡眼', group: 'Aves', n: 5, mm: 4095, pp: 3, ss: 7 },
      { sci: 'Hirundo rustica', zh: '家燕', group: 'Aves', n: 6, mm: away(6), pp: 6, ss: 7 },
      { sci: 'Ardea coromanda', zh: '黃頭鷺', group: 'Aves', n: 3, mm: away(5), pp: 2, ss: 3 },
      { sci: 'Apus nipalensis', zh: '小雨燕', group: 'Aves', n: 2, mm: away(4), pp: 4, ss: 2 }
    ];
    if (call) {
      var h = heard.filter(function (x) { return x.sci === call.sci; })[0];
      if (!h) heard.unshift(h = { sci: call.sci, zh: call.zh, group: /蛙|蟾/.test(call.zh) ? 'Amphibia' : 'Aves', n: 2, mm: 4095, pp: 1 << P, ss: 2 });
      h.call = { report: call.report, t0: call.t0 };
    }
    var NAMES = ['翠鳥隊', '白腹秧雞隊', '紅冠水雞隊', '澤蛙隊', '螢火蟲隊'], others = [{ id: 11, name: '夜鷺隊', members: 5, stamps: 14 }, { id: 12, name: '溪哥隊', members: 3, stamps: 9 }, { id: 13, name: '蜻蜓隊', members: 4, stamps: 6 }];
    var box = {
      d: d, done: {},
      river: { river: HOME, secs: SECS, near: [], heard: heard,
        places: [{ id: UP, name: '上游河岸', pos: 0.16, sec: 0 }, { id: MID, name: '中游步道', pos: 0.5, sec: 1 }, { id: DOWN, name: '下游堤岸', pos: 0.84, sec: 2 }],
        month: { key: n.key, cells: [[0, 0], [0, 1], [1, 1], [1, 2], [2, 1]], species: [KF, 'Ardea alba', EGRET, 'Pycnonotus sinensis', 'Lanius cristatus', 'Gorsachius melanolophus'], sounds: ['stream', 'wind'], records: 23 } },
      snap: { home: HOME, opened: d.species.map(function (x) { return x.sci; }), rv: 4, toured: 1, known: { sp: d.species.map(function (x) { return x.sci; }), zh: d.species.map(function (x) { return x.zh; }), at: Date.now() } },
      mine: null, board: null, view: true
    };
    function sync() { var s = d.species.filter(function (x) { return x.solid; }).length; d.n = { species: d.species.length, solid: s, sounds: d.sounds.length, cells: d.cells.length, places: d.places.length }; }
    function once(k, f) { if (!box.done[k]) { box.done[k] = 1; f(); sync(); } }
    function rank() {
      var list = others.map(function (t) { return Object.assign({}, t); });
      if (box.mine) list.push({ id: box.mine.id, name: box.mine.name, members: box.mine.members.length, stamps: box.board.stamps });
      list.sort(function (a, b) { return b.stamps - a.stamps; });
      list.forEach(function (t, i) { t.rank = i && t.stamps === list[i - 1].stamps ? list[i - 1].rank : i + 1; t.done = t.stamps >= 20; });
      box.teams = { river: HOME, total: 20, teams: list };
    }
    function view() { box.team = box.mine && box.view ? { team: box.mine, names: NAMES, secs: SECS, board: box.board } : { team: null, names: NAMES, secs: SECS, board: null }; rank(); }
    box.has = function (sci) { return d.species.some(function (x) { return x.sci === sci; }); };
    box.mark = function (report, sci, yes) {
      var x = d.species.filter(function (s) { return s.sci === sci; })[0];
      if (!x) return { ok: true };
      if (yes) { x.solid = true; x.you = true; x.ask = 0; x.m.forEach(function (m) { if (m[0] === +report) m[2] = 4; }); d.marks.yes++; }
      else { d.species.splice(d.species.indexOf(x), 1); d.marks.no++; }
      sync();
      return { ok: true, sci: sci, yes: Boolean(yes) };
    };
    box.teamDo = function (b) {
      if (b.do === 'create') {
        box.mine = { id: 77, name: b.name, code: CODE, river: HOME, max: 8, members: [{ name: '小河', me: true }] };
        box.board = { cells: [], species: [], cap: 8, stamps: 0, total: 20, done: false };
      } else if (b.do === 'join' && box.mine) { box.mine.members.forEach(function (m) { m.me = false; }); box.mine.members.push({ name: '阿芳', me: true }); }
      box.view = true;
      view();
      return box.team;
    };
    box.stamp = function (cells, sps, who) { // 隊友錄到的：蓋上接力卡（河段×時段＋物種，最多 20 格）
      var b = box.board;
      cells.forEach(function (c) { if (!b.cells.some(function (x) { return x[0] === c[0] && x[1] === c[1]; })) b.cells.push(c); });
      sps.forEach(function (s) { if (b.species.indexOf(s) < 0 && b.species.length < 8) b.species.push(s); });
      if (who && !box.mine.members.some(function (m) { return m.name === who; })) box.mine.members.push({ name: who, me: false });
      b.stamps = b.cells.length + b.species.length;
      b.done = b.stamps >= 20;
      view();
    };
    box.friend = function () { box.view = false; view(); }; // 朋友的手機：還沒有隊伍
    box.submit = function () { // 演示的這一次：小白鷺、紅冠水雞（鉛筆章）、風聲，在中游，現在這個時段
      once('submit', function () {
        var t = sec() - 40;
        d.species.push(sp(EGRET, '小白鷺', 'Aves', 1, [[t, MID, NOW_R]]), sp(HEN, '紅冠水雞', 'Aves', 1, [[t, MID, NOW_R]], true));
        d.sounds.push({ k: 'wind', n: 1, first: t, report: NOW_R });
        d.cells.push({ m: n.m, p: P, n: 1, first: t, report: NOW_R });
        d.places.unshift({ id: 2, name: '中游步道', river: HOME, n: 1, first: t, report: NOW_R, place: MID, v: [vOf(t)], pos: 0.5, sec: 1 });
        d.reports++;
      });
    };
    box.frog = function () { // 換個時段：昨晚在下游錄到貢德氏赤蛙（集滿「夜裡的合唱」、走完全程）
      once('frog', function () {
        var t = day(1, 20, 30);
        d.species.push(sp(FROG, '貢德氏赤蛙', 'Amphibia', 1, [[t, DOWN, FROG_R]]));
        d.places.unshift({ id: 3, name: '下游堤岸', river: HOME, n: 1, first: t, report: FROG_R, place: DOWN, v: [vOf(t)], pos: 0.84, sec: 2 });
        d.reports++;
      });
    };
    box.rare = function () { once('rare', function () { d.species.push(sp(RARE, '彩鷸', 'Aves', 4, [[sec() - 600, MID, RARE_R]])); d.reports++; }); };
    box.variant = function () { // 翠鳥在新的季節或時段又聽到一次
      once('variant', function () {
        var x = d.species.filter(function (s) { return s.sci === KF; })[0], t = day(0, 21);
        if (!x) return;
        if (x.v.indexOf(vOf(t)) >= 0) for (var h = 4; h < 24 && x.v.indexOf(vOf(t)) >= 0; h += 4) t = day(1, h);
        x.m.push([++rid, t, 2, 1.2, 1, UP, 1]);
        add(x.v, vOf(t));
        x.n++;
      });
    };
    box.open = function (list) { var s = box.snap; s.opened = s.opened || []; list.forEach(function (k) { add(s.opened, k); }); };
    box.badge = function (id) { add(box.snap.badges, id); };
    box.set = function (id) { add(box.snap.sets, id); };
    if (kind === 'first') { // 第一次來的人看到的是一支已經在接力的隊伍（看見深度）；看看怎麼玩、示範帳號則從建立隊伍演起
      box.teamDo({ do: 'create', name: '白腹秧雞隊' });
      box.mine.members.push({ name: '阿哲', me: false }, { name: 'Yuki', me: false });
      box.stamp([[0, 0], [0, 1], [1, 1], [1, 3], [2, 1]], [KF, 'Ardea alba', 'Pycnonotus sinensis', 'Fejervarya limnocharis'], null);
    } else view();
    sync();
    return box;
  }
  var FIXED = [KF, 'Pycnonotus sinensis', 'Passer montanus', 'Spilopelia chinensis', 'Acridotheres javanicus', 'Ardea alba', 'Nycticorax nycticorax', 'Duttaphrynus melanostictus',
    'Fejervarya limnocharis', 'Microhyla fissipes', PRINIA, EGRET, HEN, FROG, RARE];

  /* 「聽聽看」：本站公開、有錄音的紀錄挑一段（示範資料裡沒有的物種，優先這條河）；沒有就不演 */
  function feedCall() {
    var h = window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {};
    return fetch('/api/feed', { headers: h }).then(function (r) { return r.ok ? r.json() : null; }).then(function (b) {
      var best = null;
      ((b && b.items) || []).forEach(function (it) {
        if (!it.audio || (best && best.home)) return;
        var s = (it.species || []).filter(function (x) { return x.tier !== 'maybe' && x.zh && FIXED.indexOf(x.sci) < 0; })[0];
        if (s && (!best || it.river === HOME)) best = { sci: s.sci, zh: s.zh, report: it.id, t0: s.t0 || 0, home: it.river === HOME };
      });
      return best;
    }).catch(function () { return null; });
  }

  /* ---------- 時鐘：可以暫停與調速；「下一段」與結束讓等待中的 Promise 失敗（SKIP／CUT） ---------- */
  var T = null, layer = null, finger = null, obs = null, swallow = false;
  function wait(ms, raw) {
    return new Promise(function (ok, no) {
      var t = T;
      if (!t) { no(CUT); return; }
      if (t.skip) { no(SKIP); return; }
      t.waits.push({ left: ms, raw: Boolean(raw), ok: ok, no: no });
    });
  }
  function tick() {
    var t = T;
    if (!t) return;
    var now = performance.now(), dt = now - t.at;
    t.at = now;
    if (t.paused) return;
    t.waits = t.waits.filter(function (w) { w.left -= w.raw ? dt : dt * t.speed; if (w.left > 0) return true; w.ok(); return false; });
  }
  async function until(fn, max) { for (var left = max || 3000; !fn() && left > 0; left -= 50) await wait(50, true); }
  function fail(sig) { var t = T, w = t.waits; t.waits = []; w.forEach(function (x) { x.no(sig); }); }

  /* ---------- 手指、字幕、鏡頭 ---------- */
  async function move(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    if (!el.closest('dialog') && (r.top < 130 || r.bottom > innerHeight - 16)) {
      var fast = calm() || (T && T.speed > 1);
      el.scrollIntoView({ block: 'center', behavior: fast ? 'auto' : 'smooth' });
      await wait(calm() ? 80 : fast ? 260 : 650);
      r = el.getBoundingClientRect();
    }
    finger.classList.remove('is-point');
    finger.style.opacity = '1';
    finger.style.transform = 'translate(' + Math.round(r.left + r.width / 2) + 'px,' + Math.round(r.top + r.height / 2) + 'px)';
    await wait(calm() ? 60 : 560);
    return el;
  }
  async function tap(sel, dry) { // 手指移過去、按下、漣漪，再對真的元素 click()（dry：只演不點）
    var el = q(sel);
    if (!el || !(await move(el))) return;
    finger.classList.remove('is-tap');
    void finger.offsetWidth;
    finger.classList.add('is-tap');
    await wait(140);
    if (!dry) el.click();
    await wait(280);
  }
  async function point(sel) { var el = q(sel); if (el && (await move(el))) finger.classList.add('is-point'); }
  function lift() { if (finger) { finger.style.opacity = '0'; finger.classList.remove('is-point'); } }
  async function see(sel, block) {
    var el = q(sel);
    if (!el) return;
    lift();
    var fast = calm() || (T && T.speed > 1);
    el.scrollIntoView({ block: block || 'center', behavior: fast ? 'auto' : 'smooth' });
    await wait(calm() ? 100 : fast ? 360 : 720);
  }
  function behind(sel, block) { var el = q(sel); if (el) el.scrollIntoView({ block: block || 'center', behavior: 'auto' }); } // 揭曉還開著時，先把後面的頁面捲到章要落下的地方
  function cap(a, b) {
    if (!layer) return;
    var p = layer.querySelector('.dx-tr-cap');
    p.querySelector('b').textContent = a;
    p.querySelector('span').textContent = b || '';
    anim(p, [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 240, key: 'cap' });
  }
  function stampIn(el) {
    var mo = M();
    if (el && mo) anim(el, [{ transform: 'scale(1.7) rotate(-10deg)', opacity: 0 }, { transform: 'scale(.94)', opacity: 1, offset: 0.7 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: mo.E.out, key: 'tour' });
  }
  async function refresh() { // 用沙盒的資料重畫圖鑑頁（捲動位置留著）
    var y = scrollY;
    await D().show(T.page).catch(function () {});
    scrollTo(0, y);
    await wait(200);
  }

  /* ---------- 揭曉與慶祝 ---------- */
  function rv() { return document.querySelector('dialog.dx-rv[open]'); }
  function rvEnd() { var d = rv(); return Boolean(d && !d.querySelector('.dx-rv-acts').hidden); }
  function rvAsk() { var d = rv(); return Boolean(d && !d.querySelector('.dx-rv-ask').hidden); }
  async function rvNext() { await until(rvEnd, 9000); var d = rv(); if (d) await tap(d.querySelector('[data-rv="next"]')); lift(); }
  async function relay(t, r) { // 隊友錄到的蓋上接力卡：重畫隊伍，新蓋的格子壓下去（咚）
    var all = function () { return [].slice.call(document.querySelectorAll('#dxTeam .dx-rl-c, #dxTeam .dx-rl-sp')); }, before = {}, hit = false;
    all().forEach(function (c, i) { if (c.classList.contains('is-on')) before[i] = 1; });
    t.fx.stamp(r[0], r[1], r[2]);
    D().team();
    await wait(150);
    all().forEach(function (c, i) { if (c.classList.contains('is-on') && !before[i]) { stampIn(c); hit = true; } });
    if (hit) sfx('thump');
  }
  function cheering() { return Boolean(document.querySelector('.dx-cheer')); }
  async function cheered(max) { await until(cheering, max || 3500); await until(function () { return !cheering(); }, 6000); }

  /* ---------- 舞台：模擬聆聽、送出、收進圖鑑、選版本、結尾（畫在演示層裡，不是真的頁面） ---------- */
  function stage(html) {
    var st = layer.querySelector('.dx-tr-stage'), mo = M();
    st.innerHTML = html;
    st.hidden = false;
    if (mo) anim(st.firstElementChild, [{ opacity: 0, transform: 'translateY(18px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: mo.E.out });
    return st;
  }
  function unstage() { var st = layer && layer.querySelector('.dx-tr-stage'); if (st) { st.hidden = true; st.innerHTML = ''; } }
  function gIcon(f) { return f.icon || (window.RiverEyeListen ? RiverEyeListen.groupIcon(f.group) : 'bird'); }
  var PHONES = '<svg class="dx-tr-hp" viewBox="0 0 120 120" aria-hidden="true"><path d="M48 40c2-20 34-26 44-6" fill="none" stroke="#2c2321" stroke-width="5" stroke-linecap="round"/>'
    + '<rect x="40" y="36" width="13" height="19" rx="6" fill="#e8553f" stroke="#2c2321" stroke-width="2.6"/><rect x="87" y="30" width="12" height="17" rx="6" fill="#e8553f" stroke="#2c2321" stroke-width="2.6"/></svg>';
  async function listen(o) { // 取景框、跳動的聲波、戴耳機的秧仔，物種一個個跳出來
    var bars = '', i;
    for (i = 0; i < 26; i++) bars += '<i style="--d:' + ((i * 37) % 11 * 0.05).toFixed(2) + 's;--h:' + (0.3 + (i * 53) % 13 / 18).toFixed(2) + '"></i>';
    var st = stage('<div class="dx-tr-vf' + (o.night ? ' is-night' : '') + '"><p class="dx-tr-rec"><i></i>' + (o.night ? '夜晚・' : '') + '聆聽中 <b>0:00</b></p>'
      + '<div class="dx-tr-yz"><svg viewBox="0 0 120 120" aria-hidden="true"><use href="#yz2d"/></svg>' + PHONES + '</div><div class="dx-tr-bars" aria-hidden="true">' + bars + '</div><div class="dx-tr-found"></div></div>');
    var clock = st.querySelector('.dx-tr-rec b'), box = st.querySelector('.dx-tr-found'), s = 0, mo = M();
    for (i = 0; i < o.found.length; i++) {
      await wait(o.quick ? 800 : 1150);
      s += o.quick ? 2 : 3;
      clock.textContent = '0:' + (s < 10 ? '0' : '') + s;
      var f = o.found[i];
      box.insertAdjacentHTML('beforeend', '<span class="dx-tr-chip' + (f.tier === 'maybe' ? ' is-maybe' : '') + '">' + icon(gIcon(f)) + esc(f.zh) + (f.tier ? '<small>' + (f.tier === 'maybe' ? '可能' : '很可能') + '</small>' : '') + '</span>');
      if (mo) anim(box.lastElementChild, [{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.12)', opacity: 1, offset: 0.6 }, { transform: 'none', opacity: 1 }], { duration: 380, easing: mo.E.pop });
      sfx('pip');
    }
    await wait(o.quick ? 700 : 1000);
  }
  function fakeSound(found) { // 結果卡要的聲音：流水的沙沙聲＋每種一段頻率滑動的叫聲（只畫聲譜，不播）
    var rate = 16000, secs = 6, n = rate * secs, p = new Float32Array(n), b = 0, i;
    for (i = 0; i < n; i++) { b = b * 0.97 + (Math.random() * 2 - 1) * 0.05; p[i] = b; }
    found.forEach(function (f) {
      (f.times || []).forEach(function (t0) {
        var v = f.voice, len = Math.floor(v[2] * rate);
        for (var r = 0; r < v[3]; r++) {
          var a = Math.floor(t0 * rate) + r * Math.floor(len * 1.5), ph = 0;
          for (i = 0; i < len && a + i < n; i++) {
            var fq = v[0] + (v[1] - v[0]) * i / len;
            ph += 2 * Math.PI * fq / rate;
            p[a + i] += 0.28 * Math.sin(Math.PI * i / len) * (Math.sin(ph) + 0.45 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph));
          }
        }
      });
    });
    var sp = found.filter(function (f) { return f.sci; }).map(function (f) { return { sci: f.sci, zh: f.zh, group: f.group, tier: f.tier, times: f.times, t0: f.times[0], bn: f.bn, pe: f.pe }; });
    return { blob: RiverEyeWav.wav(p, rate), secs: secs, pcm: p, rate: rate, checked: false, result: { species: sp, events: [], sounds: { stream: 0.8, wind: 0.6 }, share: { stream: 0.55, wind: 0.25 } } };
  }
  async function result(found) { // 真的結果卡（listen.js 的 card），再按「送出」
    var st = stage('<div class="dx-tr-res"><div class="dx-tr-card"></div><button type="button" class="btn btn--primary dx-tr-send">' + icon('send') + '送出</button></div>');
    var box = st.querySelector('.dx-tr-card');
    try { RiverEyeListen.card(box, fakeSound(found)); } catch (_) {
      box.innerHTML = '<ul class="ls-list">' + found.filter(function (f) { return f.sci; }).map(function (f) { return '<li class="ls-row"><span class="ls-name">' + icon(gIcon(f)) + '<b>' + esc(f.zh) + '</b></span></li>'; }).join('') + '</ul>';
    }
    await wait(2800);
    await tap(st.querySelector('.dx-tr-send'), true);
    sfx('pop');
  }
  async function gain(packs, chips) { // 送出後的「收進圖鑑」（同 collect.js 的 gain），手指按「拆開」→ 真的揭曉
    var st = stage('<section class="after-sent collect-gain dx-tr-gain"><h2>' + icon('collect') + '收進圖鑑</h2><button type="button" class="cg-pack" data-tr-pack>' + C().packStack(packs)
      + '<span><b>' + packs + ' 包新的章</b><small>拆開看看是誰</small></span></button>'
      + (chips.length ? '<div class="cg-list">' + chips.map(function (c) { return '<span class="cg-item">' + icon(c[0]) + esc(c[1]) + '</span>'; }).join('') + '</div>' : '') + '</section>');
    await wait(1700);
    await tap(st.querySelector('[data-tr-pack]'), true);
    unstage();
    lift();
    D().packs();
    await until(rv, 2000);
  }
  var LISTEN = [
    { zh: '小白鷺', sci: EGRET, group: 'Aves', tier: 'likely', times: [0.7, 3.6], voice: [1500, 900, 0.3, 2], bn: 0.71, pe: 0.64 },
    { zh: '紅冠水雞', sci: HEN, group: 'Aves', tier: 'maybe', times: [2.2], voice: [2100, 1500, 0.14, 5], bn: 0.38, pe: 0.21 },
    { zh: '流水', icon: 'wave' }, { zh: '風聲', icon: 'wind' }
  ];

  /* ---------- 劇本：每一段只教一件事 ---------- */
  var BASIC = ['hook', 'listen', 'open', 'book'];
  var PLAN = { short: ['night', 'team', 'end'], full: ['myst', 'sheet', 'night', 'coop', 'team', 'skins', 'end'],
    all: ['myst', 'sheet', 'rare', 'no', 'variant', 'night', 'coop', 'other', 'team', 'join', 'mute', 'flat', 'skins', 'end'] };
  var PICKS = [['short', '精華版', '再 30 秒'], ['full', '完整版', '再 1 分鐘'], ['all', '鉅細靡遺版', '再 2 分鐘']]; // 實測的長度
  function nowName() { var n = C().now(); return (n.m + 1) + ' 月' + C().PERIODS[n.p]; }
  function extend(t, k) { t.plan = t.plan.slice(0, t.i + 1).concat(PLAN[k]); t.picked = k; }
  var CH = {
    hook: { t: '開場', run: async function () { // 先放最驚豔的一刻：稀有的卡翻面、蓋章
      cap('在河邊聽到的每一種聲音', '都是一張要拆開的卡');
      var kit = await C().content(), x = T.fx.d.species.filter(function (s) { return s.sci === KF; })[0];
      R().open([C().item(x, HOME)], { river: HOME, lines: kit.lines, fast: true });
      await until(rvEnd, 5000);
      await wait(1200);
      await rvNext();
    } },
    listen: { t: '聽', run: async function (t) {
      cap('第一步：在河邊按「聽」', '秧仔陪你聽，聽到的一個個跳出來');
      await listen({ found: LISTEN });
      t.fx.submit();
      await refresh();
      cap('聽到了', '模型沒把握的，會標「可能」');
      await result(LISTEN);
    }, fx: function (t) { t.fx.submit(); } },
    open: { t: '拆開', run: async function () {
      cap('送出之後', '新的物種變成一包一包的章');
      await gain(2, [['clock', nowName()], ['wind', '風聲']]);
      cap('拆開', '翻面、看名字，再蓋章');
      await rvNext();
      await until(rvAsk, 8000);
      cap('鉛筆章：「是牠嗎？」', '模型沒把握的先畫鉛筆，等你親耳確認');
      await wait(1700);
      var d = rv();
      if (d) await tap(d.querySelector('[data-rv="yes"]'));
      cap('是牠！', '你確認了，鉛筆章就蓋實');
      await wait(1700);
      behind('#dxMine', 'start');
      await rvNext();
      cap('紀念章', '確認三次鉛筆章：「認真的耳朵」');
      await cheered();
    }, fx: function (t) {
      t.fx.submit();
      if (t.fx.d.species.some(function (x) { return x.sci === HEN && !x.solid; })) t.fx.mark(NOW_R, HEN, true);
      t.fx.open([EGRET, HEN]);
      t.fx.badge('ears');
    } },
    book: { t: '集章冊', run: async function () {
      cap('蓋進「我的章」', '每一種一個章，寫著日期與時段');
      await point('#dxMine .dx-stp[data-sp="' + EGRET + '"]');
      await wait(1800);
      await see('.dx-route');
      cap('河的路線圖', '去過的站，蓋上那天的日期');
      var st = q('a.dx-st[href="/time/' + MID + '"]');
      await point(st);
      if (st) { stampIn(st.firstElementChild); sfx('thump'); }
      await wait(1900);
      lift();
      say('goal', '夜裡的合唱還差 1 隻');
      cap('下一個目標', '「夜裡的合唱」還差 1 隻');
      await wait(1500);
      await see('#dxSets [data-set="frogs"]');
      await point('#dxSets [data-set="frogs"] .dx-slot:not(.is-got)');
      await wait(2200);
    } },
    deep: { t: '還有更多', run: async function () { // 第一次來：看見深度（謎題、合作、接力），不細演
      await see('#dxMonth');
      cap('這個月可能聽到的', '還沒遇到的，只給剪影和線索');
      await point('#dxMonth .dx-myst');
      await wait(2400);
      await see('#dxCoop');
      cap('大家一起聽', '還沒有人錄過的格子，等你補上');
      await point('#dxCoop .dx-bd-c:not(.is-on)');
      await wait(2400);
      await see('#dxTeam');
      cap('隊伍接力', '和朋友組隊，一起蓋滿 20 格');
      await point('#dxTeam .dx-relay');
      await wait(2400);
    } },
    choose: { t: '選版本', run: async function (t) {
      var st = stage('<div class="dx-tr-pick"><h2>基本的玩法看完了</h2><p>接下來想看多少？</p>' + PICKS.map(function (p) {
        return '<button type="button" class="dx-tr-opt' + (p[0] === 'full' ? ' is-def' : '') + '" data-tr-pick="' + p[0] + '"><b>' + p[1] + '</b><small>' + p[2] + '</small></button>';
      }).join('') + '<p class="dx-tr-auto"><i style="--dxv:1"></i><span>10 秒後播完整版</span></p></div>');
      cap('選一個版本', '不選的話，10 秒後播完整版');
      var bar = st.querySelector('.dx-tr-auto i'), lab = st.querySelector('.dx-tr-auto span');
      t.pick = '';
      for (var left = 100; left > 0 && !t.pick; left--) {
        bar.style.setProperty('--dxv', (left / 100).toFixed(2));
        if (left % 10 === 0) lab.textContent = left / 10 + ' 秒後播完整版';
        await wait(100, true);
      }
      extend(t, t.pick || 'full');
    }, fx: function (t) { if (!t.picked) extend(t, 'full'); } },
    myst: { t: '謎題', run: async function () {
      await see('#dxMonth');
      cap('這個月可能聽到的', '還沒遇到的，只給剪影和線索，不寫名字');
      await wait(1600);
      var b = q('#dxMonth .dx-play');
      if (b) {
        await tap(b);
        cap('聽聽看', '大家在這條河錄到的叫聲，先聽 4 秒');
        await wait(4300);
      } else {
        await point('#dxMonth .dx-clues');
        await wait(2200);
      }
    } },
    sheet: { t: '章的小頁', run: async function () {
      var sel = '#dxMine .dx-stp[data-sp="' + KF + '"]';
      await see(sel);
      cap('章的小頁', '點一個章，看牠的四季與時段');
      await tap(sel);
      await wait(900);
      var g = q('dialog.dx-sheet .dx-var');
      if (g) { var fast = calm() || (T && T.speed > 1); g.scrollIntoView({ block: 'center', behavior: fast ? 'auto' : 'smooth' }); await wait(fast ? 300 : 600); }
      cap('16 個變體章', '春夏秋冬 × 清晨到夜晚，各是一個章');
      await point(g);
      await wait(3000);
      await tap('dialog.dx-sheet .sp-x');
    } },
    night: { t: '集滿小套', run: async function (t) {
      cap('換個時段再來', '天黑以後，水邊換另一批歌手');
      await listen({ night: true, quick: true, found: [{ zh: '貢德氏赤蛙', group: 'Amphibia', tier: 'likely' }] });
      t.fx.frog();
      await refresh();
      await gain(1, [['clock', '夜晚'], ['pin', '下游堤岸']]);
      await until(rvEnd, 8000);
      await wait(900);
      behind('#dxSets [data-set="frogs"]');
      await rvNext();
      cap('集滿小套', '「夜裡的合唱」到齊，還走完了全程');
      await cheered();
      await point('#dxSets [data-set="frogs"] .dx-done');
      await wait(1800);
    }, fx: function (t) { t.fx.frog(); t.fx.open([FROG]); t.fx.badge('whole'); t.fx.set('frogs'); } },
    coop: { t: '大家一起', run: async function () {
      await see('#dxCoop');
      cap('這個月，大家在筏子溪', '每個人的紀錄一起填這張表，不列名字');
      await wait(1800);
      await point('#dxCoop .dx-bd-c:not(.is-on)');
      cap('還沒有人錄過', '空著的格子，等你去補上');
      await wait(2400);
    } },
    team: { t: '隊伍接力', run: async function (t) {
      var fast = t.picked === 'short';
      await see('#dxTeam');
      cap('隊伍接力', '挑一個隊名，建立隊伍');
      var lab = [].slice.call(document.querySelectorAll('#dxTeam .dx-names label')).filter(function (l) { return l.textContent.trim() === '白腹秧雞隊'; })[0];
      if (lab) await tap(lab);
      await tap('#dxTeam [data-team-create]');
      await until(function () { return q('#dxTeam .dx-team-card'); }, 3000);
      cap('一起接力', '加入隊伍：紀念章「一起接力」');
      await cheered(2500);
      if (!fast) {
        await point('#dxTeam [data-team-share]');
        cap('邀請碼', '把 6 碼邀請碼傳給朋友，就能加入同一隊');
        await wait(2400);
      }
      await see('#dxTeam .dx-relay');
      cap('接力卡', '隊友在不同河段、時段錄到的，蓋在同一張卡');
      var rounds = [[[[1, C().now().p]], [EGRET], null], [[[0, 0], [0, 1]], [KF], '阿哲'], [[[2, 3], [1, 3]], ['Fejervarya limnocharis', 'Ardea alba'], 'Yuki']];
      for (var i = 0; i < (fast ? 2 : 3); i++) { await relay(t, rounds[i]); await wait(fast ? 600 : 900); }
      await see('#dxTeam [data-teams]');
      cap('排行', '只比隊伍，同分同名次');
      await wait(1200);
      await relay(t, [[[0, 2], [2, 1], [2, 2], [0, 3]], ['Pycnonotus sinensis'], '小芸']);
      var me = q('#dxTeam .dx-rank li.is-me'), r = me ? me.querySelector('.dx-rk').textContent : '';
      if (me) { stampIn(me); sfx('fanfare'); }
      cap('往上爬了', r ? '升到第 ' + r + ' 名！' : '一起把卡蓋滿');
      await point(me);
      await wait(2400);
    }, fx: function (t) {
      if (!t.fx.mine) t.fx.teamDo({ do: 'create', name: '白腹秧雞隊' });
      t.fx.badge('team');
    } },
    skins: { t: '外觀', run: async function () {
      await see('.dx-foot');
      cap('三種外觀', '集章冊、卡牌、紙本，喜歡哪一種都能隨時切換');
      var keys = ['card', 'paper', 'stamp'];
      for (var i = 0; i < keys.length; i++) { await tap('[data-dx-skin="' + keys[i] + '"]'); await wait(1800); }
    }, fx: function (t) { put(SKIN_KEY, t.saved.skin); var root = t.page.querySelector('.dx'); if (root) root.setAttribute('data-skin', t.saved.skin === 'card' || t.saved.skin === 'paper' ? t.saved.skin : 'stamp'); } },
    rare: { t: '珍稀', run: async function (t) {
      t.fx.rare();
      await refresh();
      await see('[data-dx-packs]');
      cap('珍稀的卡', '越稀有，拆開前搖得越久、光越亮');
      await tap('[data-dx-packs]');
      lift();
      await until(rvEnd, 9000);
      await wait(1500);
      behind('#dxMine', 'start');
      await rvNext();
      await wait(800);
    }, fx: function (t) { t.fx.rare(); t.fx.open([RARE]); } },
    no: { t: '不是牠', run: async function () {
      var sel = '#dxMine .dx-stp.is-pencil';
      await see(sel);
      cap('鉛筆章也可以說「不是」', '點開它，用你的耳朵判斷');
      await tap(sel);
      await wait(1300);
      await tap('dialog.dx-sheet [data-sh="no"]');
      cap('不是', '章擦掉，請管理員再聽一次');
      await wait(2800);
    }, fx: function (t) { var x = t.fx.d.species.filter(function (s) { return s.sci === PRINIA; })[0]; if (x) t.fx.mark(x.ask, PRINIA, false); } },
    variant: { t: '新的變體', run: async function (t) {
      var sel = '#dxMine .dx-stp[data-sp="' + KF + '"]';
      await see(sel);
      cap('新的變體章', '同一種在新的季節或時段聽到，章會彈一下');
      t.fx.variant();
      await refresh();
      await point(sel);
      await wait(2600);
    }, fx: function (t) { t.fx.variant(); } },
    other: { t: '其他季節', run: async function () {
      await see('.dx-other');
      await tap('.dx-other summary');
      cap('其他季節的聲音', '這個季節聽不到的，換季再來');
      await wait(700);
      await see('.dx-other .dx-myst-row');
      await wait(2200);
    } },
    join: { t: '邀請碼', run: async function (t) {
      cap('朋友的手機', '收到邀請碼，打開圖鑑就能加入');
      t.fx.friend();
      D().team();
      await wait(300);
      await see('#dxTeam');
      var inp = q('#dxJoin');
      if (inp) {
        await tap(inp, true);
        inp.value = '';
        for (var i = 0; i < CODE.length; i++) { inp.value += CODE[i]; await wait(130); }
        await tap('#dxTeam [data-team-join] [type="submit"]');
        await until(function () { return q('#dxTeam .dx-team-card'); }, 3000);
      }
      cap('加入了', '同一隊，一起蓋同一張接力卡');
      await point('#dxTeam .dx-members');
      await wait(2400);
    }, fx: function (t) { if (!t.fx.view) t.fx.teamDo({ do: 'join', code: CODE }); } },
    mute: { t: '靜音', run: async function () {
      await see('.dx-head');
      cap('音效', '揭曉的音效可以關掉，再按一次打開');
      await tap('[data-dx-mute]');
      await wait(1500);
      await tap('[data-dx-mute]');
      await wait(900);
    }, fx: function (t) { put(SOUND_KEY, t.saved.sound); } },
    flat: { t: '秧仔不在時', run: async function (t) {
      cap('秧仔關掉的時候', '平面的秧仔照樣陪你揭曉');
      var kit = await C().content(), x = t.fx.d.species.filter(function (s) { return s.sci === 'Microhyla fissipes'; })[0];
      R().open([C().item(x, HOME)], { river: HOME, lines: kit.lines, fast: true, flat: true, replay: true });
      await until(rvEnd, 5000);
      await wait(1800);
      await rvNext();
    } },
    end: { t: '結尾', run: async function (t) {
      var gift = !t.hadGift;
      stage('<div class="dx-tr-end"><h2>換你了！</h2><p>' + (gift ? '秧仔送你一包見面禮' : '去河邊按「聽」，收下一個章') + '</p>'
        + (gift ? '<div class="dx-tr-gift">' + C().packStack(1) + '</div>' : '') + '<button type="button" class="btn btn--primary" data-tr-go>' + (gift ? '收下' : '開始') + '</button></div>');
      cap('看完了', gift ? '見面禮放在圖鑑最上面，拆開看看' : '圖鑑裡的都是你自己的紀錄');
      sfx('fanfare');
      for (var i = 0; i < 50 && !t.go; i++) await wait(100);
    } }
  };

  /* ---------- 播放 ---------- */
  async function prep(t) { // 每一段開始前：收掉舞台、揭曉、章的小頁、慶祝、叫聲；上一段跳過的話用沙盒資料重畫
    unstage();
    lift();
    var playing = document.querySelector('#dxMonth .dx-play[aria-pressed="true"]');
    if (playing) playing.click();
    var sh = document.querySelector('dialog.dx-sheet[open]'), d = rv();
    if (sh) sh.close();
    if (d) d.close();
    if (R()) R().cheer(null);
    await until(function () { return !(R() && R().busy()); }, 1500);
    if (t.dirty) { t.dirty = false; await refresh(); }
  }
  function dots() {
    var t = T, ol = layer.querySelector('.dx-tr-dots');
    ol.innerHTML = t.plan.map(function (id, i) { return '<li class="' + (i < t.i ? 'is-done' : i === t.i ? 'is-on' : '') + '"></li>'; }).join('');
    ol.setAttribute('aria-label', '第 ' + (t.i + 1) + ' 段，共 ' + t.plan.length + ' 段：' + CH[t.plan[t.i]].t);
  }
  async function play(t) {
    try {
      for (t.i = 0; t.i < t.plan.length; t.i++) {
        var ch = CH[t.plan[t.i]];
        dots();
        try { await prep(t); t.skip = false; await ch.run(t); } catch (e) { if (e !== SKIP) throw e; t.dirty = true; }
        t.skip = false;
        if (ch.fx) ch.fx(t);
      }
      if (T === t) stop();
    } catch (e) {
      if (e === CUT || T !== t) return;
      if (window.console) console.error(e);
      stop();
    }
  }
  function pause(on) {
    var t = T, b = layer.querySelector('[data-tr="pause"]');
    t.paused = on;
    layer.classList.toggle('is-paused', on);
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? '繼續' : '暫停');
    b.innerHTML = icon(on ? 'play' : 'pause');
  }
  function setSpeed(v, save) {
    var t = T;
    if (!t) return;
    t.speed = v;
    if (save) put(SPEED_KEY, v === 1 ? null : String(v));
    if (layer) {
      layer.style.setProperty('--dx-spd', String(v));
      var b = layer.querySelector('[data-tr="speed"]');
      if (b) {
        b.firstElementChild.textContent = v + '×';
        b.classList.toggle('is-fast', v > 1);
        b.setAttribute('aria-label', '播放速度 ' + v + ' 倍');
      }
      if (layer.getAnimations) layer.getAnimations({ subtree: true }).forEach(function (a) {
        if (!('animationName' in a) && !('transitionProperty' in a)) a.playbackRate = v;
      });
    }
    if (R() && R().rate) R().rate(v);
  }
  function cycleSpeed() {
    var t = T;
    if (!t) return;
    setSpeed(SPEEDS[(SPEEDS.indexOf(t.speed) + 1) % SPEEDS.length], true);
    sfx('pip');
  }
  function next() { var t = T; if (!t) return; if (t.paused) pause(false); t.skip = true; fail(SKIP); }

  /* 演示層：擋板（誤觸不會改到東西，點空白處暫停）、手指、字幕與控制鈕。揭曉或章的小頁打開時搬進那個對話框（不然會被蓋在頂層下面、也點不到） */
  function build() {
    layer = document.createElement('div');
    layer.className = 'dx-tour';
    layer.setAttribute('data-skin', skin());
    layer.setAttribute('role', 'region');
    layer.setAttribute('aria-label', '圖鑑演示');
    layer.innerHTML = '<div class="dx-tr-stage" hidden></div><div class="dx-tr-hud"><div class="dx-tr-bar"><ol class="dx-tr-dots"></ol>'
      + '<button type="button" class="dx-tr-b dx-tr-spd" data-tr="speed" aria-label="播放速度 1 倍"><span>1×</span></button>'
      + '<button type="button" class="dx-tr-b" data-tr="pause" aria-label="暫停" aria-pressed="false">' + icon('pause') + '</button>'
      + '<button type="button" class="dx-tr-b" data-tr="next" aria-label="下一段">' + icon('chevron') + '</button>'
      + '<button type="button" class="dx-tr-b" data-tr="x" aria-label="結束演示">' + icon('x') + '</button></div>'
      + '<p class="dx-tr-cap" aria-live="polite"><b></b><span></span></p></div><i class="dx-tr-finger" aria-hidden="true"></i><p class="dx-tr-paused" aria-hidden="true">暫停中・點一下繼續</p>';
    layer.addEventListener('click', onClick);
    layer.addEventListener('wheel', hold, { passive: false });
    layer.addEventListener('touchmove', hold, { passive: false });
    document.body.appendChild(layer);
    finger = layer.querySelector('.dx-tr-finger');
    obs = new MutationObserver(dock);
    obs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    addEventListener('keydown', onKey, true);
  }
  function hold(e) { e.preventDefault(); }
  function dock() {
    if (!layer) return;
    var open = [].slice.call(document.querySelectorAll('dialog[open]')).filter(function (d) { try { return d.matches(':modal'); } catch (_) { return true; } });
    var host = open[open.length - 1] || document.body;
    if (layer.parentNode === host) return;
    var go = function () { if (layer && (host === document.body || host.open)) host.appendChild(layer); };
    var an = host !== document.body && host.getAnimations ? host.getAnimations() : [];
    if (an.length) Promise.all(an.map(function (a) { return a.finished.catch(function () {}); })).then(go); else go(); // 進場動畫跑完再搬（動畫中的 transform 會讓固定定位跟著跑）
  }
  function onClick(e) {
    e.stopPropagation();
    var t = T;
    if (!t || !e.isTrusted) return; // 演示自己點的（click()）不算
    var b = e.target.closest('[data-tr],[data-tr-pick],[data-tr-go]');
    if (!b) { pause(!t.paused); return; }
    if (b.hasAttribute('data-tr-pick')) t.pick = b.getAttribute('data-tr-pick');
    else if (b.hasAttribute('data-tr-go')) t.go = true;
    else {
      var act = b.getAttribute('data-tr');
      if (act === 'speed') cycleSpeed();
      else if (act === 'pause') pause(!t.paused);
      else if (act === 'next') next();
      else stop();
    }
  }
  function onKey(e) {
    if (!T) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(); }
    else if (e.key === ' ' && !(e.target.closest && e.target.closest('button, input, a, summary'))) { e.preventDefault(); pause(!T.paused); }
  }

  function start(o) {
    if (T || !C() || !C().sandbox || !D()) return;
    var t = T = { kind: o.kind || 'how', page: o.page, waits: [], paused: false, speed: savedSpeed(), plan: [], i: 0, at: performance.now(), dirty: true,
      saved: { skin: get(SKIN_KEY), sound: get(SOUND_KEY) }, hadGift: Boolean(C().snap().gift) };
    build();
    setSpeed(t.speed, false);
    t.tick = setInterval(tick, 33);
    history.pushState(Object.assign({}, history.state || {}, { dxt: 1 }), '', location.href);
    cap(t.kind === 'first' ? '第一次來嗎？' : '演示', t.kind === 'first' ? '秧仔演給你看' : '準備中…');
    (t.kind === 'demo' ? C().demoReset() : Promise.resolve()).then(function () {
      if (t.kind === 'demo') t.hadGift = false; // 示範帳號的重置也清掉見面禮：演完再送一次
      return feedCall();
    }).then(function (call) {
      if (T !== t) return;
      t.fx = fixture(t.kind, call);
      C().sandbox(t.fx);
      scrollTo(0, 0);
      t.plan = BASIC.concat(t.kind === 'first' ? ['deep', 'end'] : ['choose']);
      play(t);
    });
  }
  /* 結束（演完、✕、返回鍵、Esc、離開圖鑑頁）：收掉對話框、還原外觀與音效、離開沙盒、記下看過並送見面禮，用真的資料重畫 */
  function stop(quiet) {
    var t = T;
    if (!t) return;
    fail(CUT);
    T = null;
    clearInterval(t.tick);
    var playing = document.querySelector('#dxMonth .dx-play[aria-pressed="true"]');
    if (playing) playing.click();
    var sh = document.querySelector('dialog.dx-sheet[open]'), d = rv();
    if (sh) sh.close();
    if (d) d.close();
    if (R()) { R().cheer(null); R().hush(); }
    C().sandbox(null);
    put(SKIN_KEY, t.saved.skin);
    put(SOUND_KEY, t.saved.sound);
    if (obs) obs.disconnect();
    removeEventListener('keydown', onKey, true);
    if (layer) layer.remove();
    layer = finger = obs = null;
    var s = C().snap();
    s.toured = 1;
    if (!s.gift) s.gift = 'wait';
    C().save(s);
    if (quiet) return;
    if (history.state && history.state.dxt) { swallow = true; history.back(); }
    D().show(t.page).then(function () { scrollTo(0, 0); }).catch(function () {});
  }
  function back() { // app.js 的 popstate：自己結束時退回的那一筆、或演示中按了返回鍵
    if (swallow) { swallow = false; return true; }
    if (T && !(history.state && history.state.dxt)) { stop(); return true; }
    return false;
  }

  window.RiverEyeTour = { start: start, stop: stop, back: back, on: function () { return Boolean(T); }, speed: function () { return T ? T.speed : 1; } };
})();
