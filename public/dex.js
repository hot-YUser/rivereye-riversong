/* dex.js（window.RiverEyeDex）：圖鑑頁 /collect「筏子溪 聲音集章冊」（資料在 collect.js，揭曉在 dex-reveal.js，美術在 dex-art.js；規則在 docs/agent/collect.md）。
 * 由上到下：還沒拆的包、河的路線圖（時光點是站）、這個月可能聽到的（剪影謎題，不寫名字）、我的章、小套、紀念章、
 * 這個月大家在這條河（合作板）、隊伍接力、其他季節。三種外觀（集章冊｜卡牌｜紙本）共用同一份 DOM，切 data-skin。
 *   show(el)／hide()：collect.js 轉來；back()：章的小頁開著時 app.js 的 popstate 先問它。
 *   演示（dex-tour.js，用到才載入）：頁首「看看怎麼玩」（示範帳號是「全自動演示」）；這台裝置第一次進圖鑑自動開演一次，演完送一包見面禮。
 *   packs()／team()：給演示用（拆包、重畫隊伍）。 */
(function () {
  'use strict';
  var MONTHS = ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
  var SEASONS = ['春', '夏', '秋', '冬'], SEASON_LONG = ['春天', '夏天', '秋天', '冬天'];
  var RAR = ['', '常見', '少見', '稀有', '珍稀'];
  var SKINS = [['stamp', '集章冊'], ['card', '卡牌'], ['paper', '紙本']];
  var TIERK = ['', '可能', '很可能', '確認', '你確認的'];
  var SKIN_KEY = 'rivereye-dex-skin', SOUND_KEY = 'rivereye-dex-sound';
  var LOCKED_RIVERS = [
    { name: '綠川', group: 'taichung', tag: '臺中舊城・水岸走讀', at: [24.1375, 120.6845, 15], keys: ['綠川', '綠川排水'] },
    { name: '東大溪', group: 'taichung', tag: '筏子溪支流・大肚山麓', at: [24.1816, 120.6066, 16], keys: ['東大溪'] },
    { name: '柳川', group: 'taichung', tag: '臺中市區・烏溪流域', at: [24.1422, 120.6746, 15], keys: ['柳川', '柳川排水'] },
    { name: '旱溪', group: 'taichung', tag: '臺中東區・大里溪水系', at: [24.1436, 120.7031, 14], profile: true, keys: ['旱溪', '旱溪排水'] },
    { name: '大甲溪', group: 'taiwan', tag: '臺中・大甲溪流域', at: [24.2747, 120.7205, 13], profile: true, keys: ['大甲溪'] },
    { name: '淡水河', group: 'taiwan', tag: '北臺灣・淡水河流域', at: [25.0510, 121.5060, 13], profile: true, keys: ['淡水河'] }
  ];
  var MORE_RIVER = { name: '更多臺灣河川', more: true, tag: '全臺流域・持續擴充' };

  function C() { return window.RiverEyeCollect; }
  function A() { return window.RiverEyeDexArt; }
  function M() { return window.RiverEyeMotion; }
  function Y() { return window.RiverEyeMascot; }
  function esc(v) { return window.RiverEyeApp ? RiverEyeApp.esc(v) : String(v == null ? '' : v); }
  function icon(n) { return '<span class="i i-' + n + '" aria-hidden="true"></span>'; }
  function get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function put(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  function skin() { var s = get(SKIN_KEY); return s === 'card' || s === 'paper' ? s : 'stamp'; }
  function sName(k) { return ((window.RiverEyeListen || {}).SOUND_NAME || {})[k] || k; }
  function sIcon(k) { return ((window.RiverEyeListen || {}).SOUND_ICON || {})[k] || 'sound'; }
  function md(sec) { var t = C().tp(sec); return (t.m + 1) + '.' + (t.d < 10 ? '0' : '') + t.d; }
  function bits(n, names) { var out = []; names.forEach(function (x, i) { if (n & (1 << i)) out.push(x); }); return out; }
  function line(list, o) { // 台詞模板：{name}{river}{rar}{set}{badge}
    var t = list && list.length ? list[Math.floor(Math.random() * list.length)] : '';
    return t.replace(/\{(\w+)\}/g, function (_, k) { return o[k] == null ? '' : o[k]; });
  }
  /* 月份遮罩 → 「11–3 月」（循環的連續段） */
  function months(mm) {
    mm &= 4095;
    if (!mm) return '';
    if (mm === 4095) return '整年';
    var on = function (i) { return Boolean(mm & (1 << (((i % 12) + 12) % 12))); }, out = [], s = 0, i = 0;
    while (!(on(s) && !on(s - 1))) s++; // 從某一段的開頭算起（不是整年，一定找得到）
    while (i < 12) {
      var a = s + i, b = a;
      if (!on(a)) { i++; continue; }
      while (b + 1 < s + 12 && on(b + 1)) b++;
      out.push(a === b ? String(a % 12 + 1) : (a % 12 + 1) + '–' + (b % 12 + 1));
      i = b - s + 1;
    }
    return out.join('、') + ' 月';
  }

  /* ---------- 頁面 ---------- */
  var page = null, seq = 0, S = null, audio = null, playing = null, joinCode = '', demoDone = false, arrived = false;
  function touring() { return Boolean(window.RiverEyeTour && RiverEyeTour.on()); }
  function lockedList(home) {
    return LOCKED_RIVERS.filter(function (r) { return r.name !== home && (!r.keys || r.keys.indexOf(home) < 0); });
  }
  function findLocked(name) {
    if (!name) return null;
    if (name === MORE_RIVER.name) return MORE_RIVER;
    for (var i = 0; i < LOCKED_RIVERS.length; i++) if (LOCKED_RIVERS[i].name === name) return LOCKED_RIVERS[i];
    return null;
  }
  function riverStat(r) {
    var st = S && S.rstats || {}, n = 0, rec = 0;
    (r.keys || [r.name]).forEach(function (k) { if (st[k]) { n += st[k].n || 0; rec += st[k].rec || 0; } });
    return { n: n, rec: rec };
  }
  function riverStatText(r) {
    if (r.more) return '全臺任一河川現在都能記錄並收章';
    var q = riverStat(r);
    if (!q.n) return '尚待第一聲觀察';
    return '站上已有 ' + q.n + ' 則公開觀察' + (q.rec ? '・' + q.rec + ' 段錄音' : '');
  }
  function show(el) {
    page = el;
    var my = ++seq, c = C(), home = c.snap().home || c.HOME, n = c.now();
    readHash();
    arrived = Boolean(joinCode || pendingSp); // 從邀請或物種連結來的：有事要辦，不自動開演
    el.innerHTML = '<div class="dx" data-skin="' + skin() + '">' + head(home, n) + '<section class="dx-hero is-wait"><div class="dx-route" data-route></div><p class="dx-reason"><span class="skel"></span></p></section>'
      + '<section class="dx-sec"><div class="dx-myst-row">' + [1, 2, 3].map(function () { return '<span class="dx-myst is-wait"><span class="skel"></span></span>'; }).join('') + '</div></section></div>';
    A().route(el.querySelector('[data-route]'), { secs: [] });
    var early = c.river(home);
    return Promise.all([c.load(), c.content()]).then(function (a) {
      if (!a[0].demo || demoDone) return a;
      demoDone = true; // 示範帳號：這次開網站第一次進圖鑑，先從頭開始（同一次開網站裡來回切換不再重置）
      return c.demoReset().then(function () { return Promise.all([c.load(true), a[1]]); });
    }).then(function (a) {
      var d = a[0];
      return (d.home.name === home ? early : c.river(d.home.name)).then(function (rv) {
        if (my !== seq || page !== el) return;
        S = { d: d, rv: rv, kit: a[1], tm: undefined, board: null, rstats: null, el: el };
        render();
        first(d);
        if (c.riverStats) c.riverStats().then(function (st) {
          if (my !== seq || page !== el || !S) return;
          S.rstats = st || {};
          if (shelf && shelf.open) paintShelf();
        });
      });
    }).catch(function (e) {
      if (my !== seq || page !== el) return;
      el.querySelector('.dx').innerHTML = head(home, n) + '<p class="feed-empty">' + esc(e.message) + '</p><p class="dx-retry"><button type="button" class="btn btn--secondary btn--small" data-dx-retry>再試一次</button></p>';
    });
  }
  function hide() { seq++; page = null; stopCall(); if (touring()) RiverEyeTour.stop(true); if (sheet && sheet.open) { swallowSheet = false; sheet.close(); } closeShelfQuiet(); }
  function readHash() {
    var h = location.hash, m = /^#join=([A-Za-z0-9]{6})$/.exec(h), d = /^#dex=(.+)$/.exec(h);
    if (m) joinCode = m[1].toUpperCase();
    if (d) try { pendingSp = decodeURIComponent(d[1]); } catch (_) {}
    if (m || d) history.replaceState(history.state, '', location.pathname + location.search); // 讀完就清掉（EasyPrivacy 會擋 /collect?，所以用 #）
  }
  var pendingSp = '';

  function head(home, n, how) { // how：演示鈕的字（資料還沒到時不放）
    var muted = get(SOUND_KEY) === 'off';
    var rvLabel = '<button type="button" class="dx-home-btn" data-dx-shelf aria-haspopup="dialog" aria-label="切換河川集章冊，目前：' + esc(home) + '"><span>' + esc(home) + '</span>' + icon('chevron') + '</button>';
    return '<header class="dx-head"><h1 class="dx-title">' + rvLabel + '聲音集章冊</h1>'
      + '<p class="dx-now"><span>' + MONTHS[n.m] + '</span><span>' + SEASONS[n.s] + '</span><span>' + C().PERIODS[n.p] + '</span></p>'
      + '<div class="dx-tools">' + (how ? '<button type="button" class="dx-how" data-dx-tour aria-label="' + how + '">' + icon('play') + '<span>' + how + '</span></button>' : '')
      + '<button type="button" class="dx-mute' + (muted ? ' is-off' : '') + '" data-dx-mute aria-pressed="' + !muted + '" aria-label="音效">' + icon('speaker') + '</button></div></header>';
  }
  function lockActionsHtml(r) {
    var cls = 'btn btn--secondary btn--small', acts = [];
    if (r.at) acts.push('<button type="button" class="' + cls + '" data-rv-map="' + esc(r.name) + '">' + icon('map') + '在地圖看看</button>');
    if (r.story) acts.push('<a class="' + cls + '" data-rv-nav href="/story/' + encodeURIComponent(r.story.slug) + '">' + icon('book') + esc(r.story.title) + '</a>');
    if (r.profile) acts.push('<a class="' + cls + '" data-rv-nav href="/river/' + encodeURIComponent(r.name) + '">' + icon('river') + '河川名片</a>');
    acts.push('<button type="button" class="btn btn--primary btn--small" data-rv-listen data-rv-nav>' + icon('listen') + '去河邊聽一段</button>');
    return '<div class="dx-lk-acts">' + acts.join('') + '</div>';
  }
  function riverStripHtml(home) {
    var list = lockedList(home), shown = list.filter(function (r) { return r.group === 'taichung'; });
    var tabs = '<button type="button" class="dx-rv-tab is-on" data-dx-shelf aria-current="true" aria-haspopup="dialog">' + esc(home) + '</button>';
    shown.forEach(function (r) {
      tabs += '<button type="button" class="dx-rv-tab is-lock" data-rv-lock="' + esc(r.name) + '" aria-haspopup="dialog" aria-label="' + esc(r.name) + '（尚未開放）">'
        + A().lock('is-xs') + '<span>' + esc(r.name) + '</span></button>';
    });
    tabs += '<button type="button" class="dx-rv-tab is-all" data-dx-shelf aria-haspopup="dialog"><span>全部 ' + (list.length + 1) + ' 河</span>' + icon('chevron') + '</button>';
    return '<nav class="dx-rv-nav" aria-label="河川集章冊"><div class="dx-rv-tabs">' + tabs + '</div></nav>';
  }

  /* 第一次用 v2：最新的 3 種留成未拆的包，其他當作拆過了。示範帳號（每次打開都從頭）：留 5 包，
   * 先放鉛筆章（最多 2 包，演示「是牠嗎？」），再放最稀有的，稀有的排在最後拆。 */
  function opened(d) {
    var s = C().snap();
    if (!s.opened) {
      var list = d.species.slice().sort(function (a, b) { return b.first - a.first; }), keep = list.slice(0, 3);
      if (d.demo) {
        var pencil = list.filter(function (x) { return !x.solid && x.ask; }).slice(0, 2);
        var rare = list.filter(function (x) { return pencil.indexOf(x) < 0; }).sort(function (a, b) { return b.rar - a.rar || b.first - a.first; });
        keep = pencil.concat(rare).slice(0, 5);
      }
      s.opened = list.filter(function (x) { return keep.indexOf(x) < 0; }).map(function (x) { return x.sci; });
      C().save(s);
    }
    var o = {};
    s.opened.forEach(function (k) { o[k] = 1; });
    return o;
  }

  function render() {
    var el = S.el, d = S.d, rv = S.rv, kit = S.kit, c = C(), n = c.now();
    var home = d.home.name, secs = rv && rv.secs && rv.secs.length ? rv.secs : d.home.secs;
    var op = opened(d), mine = {}, packs = [];
    d.species.forEach(function (x) { if (op[x.sci]) mine[x.sci] = x; else packs.push(x); });
    packs.sort(function (a, b) { return a.rar - b.rar || a.first - b.first; }); // 稀有的留到最後
    S.home = home; S.secs = secs; S.mine = mine; S.packs = packs;
    var myst = mysteries(rv, d, n), other = others(rv, d, n);
    S.myst = myst;
    var html = head(home, n, d.demo ? '全自動演示' : '看看怎麼玩') + riverStripHtml(home), gift = c.snap().gift;
    if (gift === 'wait' && !touring()) html += '<button type="button" class="dx-packs is-gift" data-dx-gift>' + c.packStack(1) + '<span><b>秧仔送你的見面禮</b><small>點一下拆開</small></span></button>';
    if (packs.length) html += '<button type="button" class="dx-packs" data-dx-packs>' + c.packStack(packs.length) + '<span><b>還沒拆的 ' + packs.length + ' 包</b><small>點一下拆開</small></span></button>';
    html += '<section class="dx-hero" aria-label="' + esc(home) + '的路線圖"><div class="dx-route" data-route></div><p class="dx-reason">' + esc(reason(d, n, home, secs, myst)) + '</p>'
      + '<div class="dx-go"><button class="pick-add" type="button" data-listen><span class="pick-ic">' + icon('listen') + '</span><span>聽</span></button>'
      + '<button class="pick-add" type="button" data-pick="camera"><span class="pick-ic">' + icon('camera') + '</span><span>拍</span></button></div></section>';
    if (myst.length) html += sec('dxMonth', '這個月可能聽到的', '<div class="dx-myst-row">' + myst.map(card).join('') + '</div>');
    html += sec('dxMine', '我的章', mineHtml(d, mine, typeof gift === 'number' ? gift : 0));
    html += sec('dxSets', '小套', setsHtml(kit.sets, mine));
    html += sec('dxBadges', '紀念章', badgesHtml(kit.badges) + '<p class="dx-md-note" role="status" aria-live="polite"></p>');
    if (rv && rv.month) html += sec('dxCoop', '這個月，大家在' + esc(home), coopHtml(rv.month, secs, mine));
    html += sec('dxTeam', '隊伍接力', '<p class="dx-sub">' + MONTHS[n.m] + '接力卡：一隊一起蓋滿 20 格</p><div data-team-body><p class="dx-wait"><span class="skel"></span></p></div><div data-teams></div>');
    if (other.length) html += '<details class="dx-sec dx-other"><summary>其他季節的聲音' + icon('chevron') + '</summary><div class="dx-myst-row is-wrap">' + other.map(card).join('') + '</div></details>';
    html += '<footer class="dx-foot"><p class="about about-links"><a href="' + (c.authed() ? '/account' : '/report#sentReports') + '">我的紀錄</a>・<a href="/faq#faq-collect">怎麼玩</a></p>'
      + '<div class="dx-skin" role="group" aria-label="外觀"><span>外觀</span>' + SKINS.map(function (s) { return '<button type="button" data-dx-skin="' + s[0] + '" aria-pressed="' + (skin() === s[0]) + '">' + s[1] + '</button>'; }).join('') + '</div></footer>';
    var root = el.querySelector('.dx');
    root.setAttribute('data-skin', skin());
    root.innerHTML = html;
    var at = A().route(root.querySelector('[data-route]'), { secs: secs, stations: stations(rv, d), perch: true });
    S.at = at;
    after(root, d);
    team();
  }
  function sec(id, title, body) { return '<section class="dx-sec" id="' + id + '" aria-labelledby="' + id + 'T"><h2 class="dx-h" id="' + id + 'T">' + title + '</h2>' + body + '</section>'; }

  /* 河上的站：這條河公開的時光點（有 pos 才畫得上去）；去過的蓋章寫日期。太擠的沒去過的先不畫 */
  function stations(rv, d) {
    if (!rv || !rv.places) return [];
    var been = {};
    d.places.forEach(function (x) { if (x.place && (!been[x.place] || x.first < been[x.place])) been[x.place] = x.first; });
    var list = rv.places.filter(function (x) { return typeof x.pos === 'number'; }).sort(function (a, b) { return a.pos - b.pos; }), out = [], last = -1;
    list.forEach(function (x) {
      var got = Boolean(been[x.id]);
      if (!got && x.pos - last < 0.04) return;
      out.push({ id: x.id, pos: x.pos, name: x.name, got: got, date: got ? md(been[x.id]) : '' });
      last = x.pos;
    });
    return out.slice(0, 16);
  }
  function reason(d, n, home, secs, myst) {
    if (!d.cells.some(function (x) { return x.m === n.m && x.p === n.p; })) return MONTHS[n.m] + '的' + C().PERIODS[n.p] + '，你還沒來河邊聽過';
    if (secs.length === 3) {
      var got = {};
      d.places.forEach(function (x) { if (x.river === home && x.sec != null) got[x.sec] = 1; });
      for (var i = 0; i < 3; i++) if (!got[i]) return home + secs[i] + '，你還沒去過';
    }
    if (myst.length) return '這個月，' + home + '還有 ' + myst.length + ' 種聲音等你揭曉';
    return '同一個地方，換個時段再來聽聽';
  }

  /* ---------- 謎題（不寫名字）：這條河有人聽過、你還沒收到的 ---------- */
  function mysteries(rv, d, n) {
    if (!rv) return [];
    var have = {}, zh = {};
    d.species.forEach(function (x) { have[x.sci] = 1; if (x.zh) zh[x.zh] = 1; });
    var fresh = function (x) { return !have[x.sci] && !zh[x.zh] && !x.quiet; };
    var list = (rv.heard || []).filter(fresh), mon = list.filter(function (x) { return x.mm == null || x.mm & (1 << n.m); });
    mon.sort(function (a, b) { return (b.pp & (1 << n.p) ? 1 : 0) - (a.pp & (1 << n.p) ? 1 : 0) || b.n - a.n; });
    var out = mon.slice(0, 5).map(function (x) { return { x: x, kind: 'heard' }; });
    if (out.length < 3) (rv.near || []).filter(fresh).slice(0, 3 - out.length).forEach(function (x) { out.push({ x: x, kind: 'near' }); });
    return out;
  }
  function others(rv, d, n) {
    if (!rv) return [];
    var have = {};
    d.species.forEach(function (x) { have[x.sci] = 1; });
    return (rv.heard || []).filter(function (x) { return !have[x.sci] && !x.quiet && x.mm && !(x.mm & (1 << n.m)); }).slice(0, 8).map(function (x) { return { x: x, kind: 'other' }; });
  }
  function card(o) {
    var x = o.x, art = A(), clues = [];
    if (o.kind === 'near') clues.push('最近附近有人看到');
    if (o.kind === 'other') {
      var ss = [];
      [[2, 3, 4], [5, 6, 7], [8, 9, 10], [11, 0, 1]].forEach(function (mm, i) { if (mm.some(function (m) { return x.mm & (1 << m); })) ss.push(SEASON_LONG[i]); });
      clues.push(ss.length === 4 ? months(x.mm) : ss.join('、'));
    }
    if (x.pp) { var ps = bits(x.pp, C().PERIODS); clues.push(ps.length === 4 ? '整天' : ps.join('・')); }
    if (x.ss && S.secs.length === 3) { var ss2 = bits(x.ss, S.secs); clues.push(ss2.length === 3 ? '全段' : ss2.join('・')); }
    var lab = '還沒遇到的物種' + (clues.length ? '：' + clues.join('，') : '');
    return '<article class="dx-myst" aria-label="' + esc(lab) + '"><div class="dx-myst-pic">' + art.sil(art.silOf(x.zh, x.group)) + '<b class="dx-q" aria-hidden="true">？</b></div>'
      + '<div class="dx-clues">' + clues.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>'
      + (x.call && x.call.report ? '<button type="button" class="dx-play" data-call="' + esc(x.call.report) + '" data-t0="' + (+x.call.t0 || 0) + '" aria-pressed="false">' + icon('play') + '<span>聽聽看</span></button>' : '') + '</article>';
  }

  /* ---------- 我的章 ---------- */
  function where(x) { // 這一種第一次是在主場河的哪一站（印章圈上寫河名）
    var m = x.m && x.m[x.m.length - 1], rv = S.rv;
    return m && m[5] && rv && rv.places && rv.places.some(function (p) { return p.id === m[5]; }) ? S.home : '';
  }
  function spStamp(x, cls) {
    var art = A(), t = C().tp(x.first), w = where(x);
    return art.stamp({ sil: art.silOf(x.zh, x.group), ink: x.solid ? 'r' + (x.rar || 0) : 'pencil', pencil: !x.solid, seed: x.sci,
      top: (w ? w + '・' : t.y + '.') + md(x.first), bot: C().PERIODS[C().periodOf(t.h)] + '・' + SEASONS[C().seasonOf(t.m)], cls: cls });
  }
  function mineHtml(d, mine, gift) { // gift：見面章拆開的時間（排第一格，不是物種，不算進小套與紀念章）
    var list = Object.keys(mine).map(function (k) { return mine[k]; }).sort(function (a, b) { return (b.solid ? 1 : 0) - (a.solid ? 1 : 0) || b.first - a.first; });
    var html = '', gs = gift ? '<button type="button" class="dx-stp is-gift" data-dx-gift-again>' + A().stamp({ sil: 'rail', ink: 'gift', seed: 'gift', top: '秧仔・見面禮', bot: md(gift) }) + '<b>見面章</b><small class="dx-rar">秧仔送的</small></button>' : '';
    if (!list.length && !gs) html += '<div class="dx-empty">' + A().stamp({ sil: 'other', pencil: true, seed: 'empty' }) + '<p>第一個章等你來蓋</p></div>';
    else html += '<div class="dx-stamps">' + gs + list.map(function (x) {
      return '<button type="button" class="dx-stp' + (x.solid ? '' : ' is-pencil') + '" data-sp="' + esc(x.sci) + '">' + spStamp(x)
        + '<b>' + esc(x.zh || x.sci) + '</b>' + (x.solid ? (x.rar ? '<small class="dx-rar rar-' + x.rar + '">' + RAR[x.rar] + '</small>' : '') : '<small class="dx-ask">是牠嗎？</small>') + '</button>';
    }).join('') + (list.length ? '' : '<div class="dx-stp is-none">' + A().stamp({ sil: 'other', pencil: true, seed: 'next' }) + '<b>下一個在河邊</b></div>') + '</div>';
    var so = {};
    d.sounds.forEach(function (x) { so[x.k] = x; });
    html += '<h3 class="dx-h3">河的聲音</h3><div class="dx-stamps is-sounds">' + C().SOUNDS.map(function (k) {
      var x = so[k];
      return '<div class="dx-stp' + (x ? '' : ' is-none') + '" data-so="' + k + '">' + A().stamp({ icon: sIcon(k), ink: x ? 'sound' : 'none', seed: 'so' + k, top: x ? md(x.first) : '', bot: x ? sName(k) : '' })
        + '<b>' + sName(k) + '</b></div>';
    }).join('') + '</div>';
    if (d.places.length) html += '<h3 class="dx-h3">地方</h3><div class="dx-seals">' + d.places.slice(0, 24).map(function (x) {
      var inner = A().seal(x.name || x.river || '河邊', md(x.first), { seed: 'pl' + x.id });
      return x.place ? '<a class="dx-seal-a" href="/time/' + encodeURIComponent(x.place) + '" aria-label="' + esc((x.name || x.river || '河邊') + '的時光') + '">' + inner + '</a>' : '<span class="dx-seal-a">' + inner + '</span>';
    }).join('') + '</div>';
    return html;
  }

  /* ---------- 小套 ---------- */
  function setState(set, mine) {
    var got = 0, html = set.species.map(function (sci, i) {
      var x = mine[sci], art = A();
      if (x && x.solid) { got++; return '<span class="dx-slot is-got">' + spStamp(x, 'is-mini') + '<b>' + esc(x.zh || '') + '</b></span>'; }
      if (x) return '<span class="dx-slot is-pencil">' + spStamp(x, 'is-mini') + '<b>' + esc(x.zh || '') + '？</b></span>';
      return '<span class="dx-slot">' + art.sil(art.silOf((set.zh || [])[i], 'Aves')) + '</span>';
    }).join('');
    return { got: got, done: got === set.species.length, html: html };
  }
  function setsHtml(sets, mine) {
    if (!sets.length) return '';
    return '<div class="dx-sets">' + sets.map(function (s) {
      var st = setState(s, mine);
      return '<article class="dx-set' + (st.done ? ' is-done' : '') + '" data-set="' + esc(s.id) + '"><h3>' + esc(s.title) + '</h3><p>' + esc(st.done ? s.done : s.line) + '</p>'
        + '<div class="dx-slots">' + st.html + '</div>' + (st.done ? '<span class="dx-done" aria-label="集滿">集滿</span>' : '') + '</article>';
    }).join('') + '</div>';
  }

  /* ---------- 紀念章：由自己的紀錄推導（只算實章） ---------- */
  var RULE = {
    first: function (d) { return d.n.solid > 0; },
    dawn: function (d) { return d.cells.some(function (x) { return x.p === 0; }); },
    night: function (d) { return d.cells.some(function (x) { return x.p === 3; }); },
    allday: function (d) { return [0, 1, 2, 3].every(function (p) { return d.cells.some(function (x) { return x.p === p; }); }); },
    again: function (d) { return d.places.some(function (x) { return x.n >= 2; }); },
    seasons: function (d) { return d.places.some(function (x) { var s = {}; x.v.forEach(function (v) { s[v >> 2] = 1; }); return Object.keys(s).length === 4; }); },
    chorus: function (d) {
      var per = {};
      d.species.forEach(function (x) { if (x.solid) x.m.forEach(function (m) { if (m[2] >= 2) per[m[0]] = (per[m[0]] || 0) + 1; }); });
      return Object.keys(per).some(function (k) { return per[k] >= 3; });
    },
    rain: function (d) { return d.sounds.some(function (x) { return x.k === 'rain'; }); },
    frog: function (d) { return d.species.some(function (x) { return x.solid && x.group === 'Amphibia'; }); },
    whole: function (d) { var s = {}; d.places.forEach(function (x) { if (x.river === d.home.name && x.sec != null) s[x.sec] = 1; }); return Object.keys(s).length === 3; },
    ears: function (d) { return d.marks.yes + d.marks.no >= 3; },
    team: function () { return S.tm === undefined ? null : Boolean(S.tm && S.tm.team); } // 隊伍還沒查到：維持上次的
  };
  function earned(b) {
    var f = RULE[b.id], v = null;
    try { v = f ? f(S.d) : false; } catch (_) { v = false; }
    return v === null ? (C().snap().badges || []).indexOf(b.id) >= 0 : Boolean(v);
  }
  function badgesHtml(list) {
    return '<div class="dx-medals">' + list.map(function (b) {
      var got = earned(b);
      return '<button type="button" class="dx-md' + (got ? ' is-got' : '') + '" data-badge="' + esc(b.id) + '" aria-label="' + esc(b.title + (got ? '：' + b.got : '：還沒拿到')) + '">' + A().medal(b.ch, { got: got, seed: b.id }) + '<b>' + esc(b.title) + '</b></button>';
    }).join('') + '</div>';
  }

  /* ---------- 合作：這個月大家在這條河（不列人名） ---------- */
  function coopHtml(mo, secs, mine) {
    var on = {}, P = C().PERIODS;
    (mo.cells || []).forEach(function (c) { on[c[0] + '-' + c[1]] = 1; });
    var html = '';
    if (secs.length === 3) {
      html += '<div class="dx-board" role="table" aria-label="河段與時段"><span role="presentation"></span>' + P.map(function (p) { return '<span class="dx-bd-h" role="columnheader">' + p + '</span>'; }).join('');
      secs.forEach(function (s, i) {
        html += '<span class="dx-bd-r" role="rowheader">' + esc(s) + '</span>';
        P.forEach(function (p, j) { var k = on[i + '-' + j]; html += '<span role="cell" class="dx-bd-c' + (k ? ' is-on' : '') + '" aria-label="' + esc(s + p) + (k ? '：有人錄過' : '：還沒有人錄過') + '">' + (k ? icon('check') : '') + '</span>'; });
      });
      html += '</div>';
      var gaps = [];
      secs.forEach(function (s, i) { P.forEach(function (p, j) { if (!on[i + '-' + j]) gaps.push(p + '・' + s); }); });
      gaps.sort(function (a, b) { return (b.indexOf('夜晚') === 0) - (a.indexOf('夜晚') === 0) || (b.indexOf('清晨') === 0) - (a.indexOf('清晨') === 0); });
      if (gaps.length) html += '<p class="dx-gap">還沒有人錄過：<b>' + esc(gaps.slice(0, 2).join('、')) + '</b>' + (gaps.length > 2 ? ' 等 ' + gaps.length + ' 格' : '') + '</p>';
      else html += '<p class="dx-gap is-full">這個月每一段、每個時段都有人錄過了</p>';
    }
    var sp = mo.species || [], both = sp.filter(function (s) { return mine[s] && mine[s].solid; });
    html += '<div class="dx-coop-n"><span><b>' + sp.length + '</b> 種</span><span><b>' + (mo.records || 0) + '</b> 則紀錄</span>' + (mo.sounds || []).map(function (k) { return '<span class="dx-coop-so">' + icon(sIcon(k)) + sName(k) + '</span>'; }).join('') + '</div>';
    if (both.length) html += '<p class="dx-coop-you">你也收到的：' + both.slice(0, 8).map(function (s) { return '<span class="chip">' + esc(mine[s].zh || s) + '</span>'; }).join('') + '</p>';
    if (sp.length > both.length) html += '<p class="dx-sub">還有 ' + (sp.length - both.length) + ' 種，等你自己去聽到才看得到名字</p>';
    return html;
  }

  /* ---------- 隊伍接力 ---------- */
  function team() {
    var el = S.el, my = seq, c = C(), body = el.querySelector('[data-team-body]');
    if (!body) return;
    var go = c.authed() ? c.team() : Promise.resolve(null);
    go.then(function (tm) {
      if (my !== seq || page !== el) return;
      S.tm = tm;
      paintTeam();
      badgeRefresh();
    });
    c.teams(S.home).then(function (b) { if (my !== seq || page !== el) return; S.board = b; paintTeams(); });
  }
  function paintTeam(msg) {
    var box = S.el.querySelector('[data-team-body]'), c = C(), tm = S.tm;
    if (!box) return;
    var html = '';
    if (!c.authed()) html = '<p class="dx-sub">登入後就能組隊，和朋友一起蓋接力卡。</p><a class="btn btn--secondary btn--small" href="/login?next=%2Fcollect' + (joinCode ? '%23join%3D' + joinCode : '') + '">登入</a>';
    else if (!tm) html = '<p class="dx-sub">隊伍暫時打不開，等一下再試</p>';
    else if (tm.admin) html = '<p class="dx-sub">管理員帳號不能參加隊伍</p>';
    else if (!tm.team) {
      html = '<div class="dx-team-new"><p class="dx-lab">挑一個隊名</p><div class="dx-names" role="radiogroup" aria-label="隊名">' + (tm.names || []).map(function (nm, i) {
        return '<label><input type="radio" name="dxTeamName" value="' + esc(nm) + '"' + (i ? '' : ' checked') + '><span>' + esc(nm) + '</span></label>';
      }).join('') + '</div><button type="button" class="btn btn--primary btn--small" data-team-create>建立隊伍</button></div>'
        + '<form class="dx-team-join" data-team-join novalidate><label class="dx-lab" for="dxJoin">有邀請碼？</label><div class="dx-join-row"><input id="dxJoin" name="code" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="6 碼" value="' + esc(joinCode) + '">'
        + '<button type="submit" class="btn btn--secondary btn--small">加入</button></div></form>';
    } else {
      var t = tm.team, b = tm.board || { cells: [], species: [], stamps: 0, total: 20 }, secs = tm.secs && tm.secs.length ? tm.secs : S.secs, on = {}, P = C().PERIODS;
      b.cells.forEach(function (x) { on[x[0] + '-' + x[1]] = 1; });
      var cells = '';
      (secs.length === 3 ? secs : ['北段', '中段', '南段']).forEach(function (s, i) {
        cells += '<span class="dx-bd-r">' + esc(s) + '</span>';
        P.forEach(function (p, j) { var k = on[i + '-' + j]; cells += '<span class="dx-rl-c' + (k ? ' is-on' : '') + '" aria-label="' + esc(s + p) + (k ? '：蓋了' : '：還沒') + '">' + (k ? '<i class="dx-rl-ink"></i>' : '') + '</span>'; });
      });
      var slots = '';
      for (var i = 0; i < (b.cap || 8); i++) {
        var sci = b.species[i], x = sci && S.d.species.filter(function (s) { return s.sci === sci; })[0];
        slots += '<span class="dx-rl-sp' + (sci ? ' is-on' : '') + '">' + (sci ? (x ? A().sil(A().silOf(x.zh, x.group)) + '<b>' + esc(x.zh) + '</b>' : '<i class="dx-rl-ink"></i>') : '') + '</span>';
      }
      html = '<div class="dx-team-card"><div class="dx-team-top"><h3>' + esc(t.name) + '</h3><span class="dx-sub">' + esc(t.river) + '・' + t.members.length + '/' + (t.max || 8) + ' 人</span></div>'
        + '<div class="dx-relay" role="table" aria-label="接力卡"><span></span>' + P.map(function (p) { return '<span class="dx-bd-h">' + p + '</span>'; }).join('') + cells + '</div>'
        + '<p class="dx-lab">聽到的物種（最多 ' + (b.cap || 8) + ' 種）</p><div class="dx-rl-sps">' + slots + '</div>'
        + '<p class="dx-relay-n"><b>' + b.stamps + '</b> / ' + (b.total || 20) + (b.done ? '・蓋滿了！' : '') + '</p>'
        + '<ul class="dx-members">' + t.members.map(function (m) { return '<li' + (m.me ? ' class="is-me"' : '') + '>' + esc(m.name) + (m.me ? '（你）' : '') + '</li>'; }).join('') + '</ul>'
        + '<div class="dx-team-acts"><button type="button" class="btn btn--secondary btn--small" data-team-share>' + icon('share') + '邀請朋友・' + esc(t.code) + '</button>'
        + '<button type="button" class="btn--link" data-team-leave>離開隊伍</button></div></div>';
    }
    box.innerHTML = html + '<p class="dx-team-msg" role="status" aria-live="polite">' + esc(msg || '') + '</p>';
  }
  function paintTeams() {
    var box = S.el.querySelector('[data-teams]'), b = S.board;
    if (!box) return;
    if (!b || !b.teams || !b.teams.length) { box.innerHTML = ''; return; }
    var my = S.tm && S.tm.team ? S.tm.team.id : 0;
    box.innerHTML = '<h3 class="dx-h3">' + esc(b.river) + '的隊伍</h3><ol class="dx-rank">' + b.teams.slice(0, 20).map(function (t) {
      return '<li' + (t.id === my ? ' class="is-me"' : '') + '><b class="dx-rk">' + t.rank + '</b><span class="dx-rk-name">' + esc(t.name) + '<small>' + t.members + ' 人</small></span>'
        + '<span class="dx-rk-bar" style="--dxv:' + Math.min(1, t.stamps / (b.total || 20)).toFixed(3) + '"></span><em>' + t.stamps + '</em></li>';
    }).join('') + '</ol>';
  }
  function teamAct(body, btn) {
    var my = seq; // 回來時頁面已經重畫（演示結束、換頁）：結果不要了
    if (btn) btn.setAttribute('aria-busy', 'true');
    return C().teamDo(body).then(function (tm) {
      if (my !== seq) return tm;
      S.tm = tm;
      joinCode = '';
      paintTeam();
      C().teams(S.home).then(function (b) { S.board = b; paintTeams(); });
      badgeRefresh();
      return tm;
    }, function (e) { if (my === seq) { paintTeam(e.message); if (btn) btn.removeAttribute('aria-busy'); } throw e; });
  }
  function share() {
    var t = S.tm && S.tm.team;
    if (!t) return;
    var url = location.origin + '/collect#join=' + t.code, text = '一起來蓋' + t.river + '的接力卡！加入「' + t.name + '」，邀請碼 ' + t.code;
    if (navigator.share) { navigator.share({ title: '聽見河唱・隊伍接力', text: text, url: url }).catch(function () {}); return; }
    (navigator.clipboard ? navigator.clipboard.writeText(text + ' ' + url) : Promise.reject()).then(function () { RiverEyeApp.toast('邀請連結複製好了'); }, function () { RiverEyeApp.toast('邀請碼：' + t.code); });
  }

  /* ---------- 畫好之後：新的章彈一下、紀念章與小套的慶祝、秧仔說一句 ---------- */
  function keysOf(d) {
    var out = [];
    d.species.forEach(function (x) { x.v.forEach(function (v) { out.push('v:' + x.sci + ':' + v); }); });
    d.sounds.forEach(function (x) { out.push('so:' + x.k); });
    d.places.forEach(function (x) { out.push('pl:' + x.id); x.v.forEach(function (v) { out.push('pv:' + x.id + ':' + v); }); });
    return out;
  }
  function after(root, d) {
    var s = C().snap(), seen = {}, first = !s.seen2, mo = M(), fresh = [];
    (s.seen2 || []).forEach(function (k) { seen[k] = 1; });
    if (!first) keysOf(d).forEach(function (k) { if (!seen[k]) fresh.push(k); });
    s.seen2 = keysOf(d);
    delete s.seen; // v1 的格子快照
    C().save(s);
    var bumped = {};
    fresh.forEach(function (k) {
      var p = k.split(':'), b = null, v = +p[2];
      if (p[0] === 'v' && S.mine[p[1]]) b = root.querySelector('.dx-stp[data-sp="' + cssq(p[1]) + '"]');
      else if (p[0] === 'so') b = root.querySelector('.dx-stp[data-so="' + p[1] + '"]');
      if (!b || bumped[k.split(':').slice(0, 2).join(':')]) return;
      bumped[k.split(':').slice(0, 2).join(':')] = 1;
      if (p[0] === 'v') b.insertAdjacentHTML('beforeend', '<em class="dx-new">' + SEASONS[v >> 2] + '・' + C().PERIODS[v & 3] + ' 新章</em>');
      else b.insertAdjacentHTML('beforeend', '<em class="dx-new">新章</em>');
      b.classList.add('is-bump');
      if (window.RiverEyeReveal) setTimeout(function () { RiverEyeReveal.sfx('pip'); }, 500);
    });
    if (mo) {
      mo.stagger(root.querySelectorAll('.dx-myst'), { delay: 120, step: 70, max: 5 });
      mo.stagger(root.querySelectorAll('.dx-stp'), { delay: 200, step: 30, max: 12, frames: [{ opacity: 0, transform: 'scale(.82) rotate(-6deg)' }, { opacity: 1, transform: 'none' }] });
      mo.seen(root.querySelectorAll('.dx-sec'));
    }
    badgeRefresh(true);
    if (pendingSp && S.mine[pendingSp]) { var sp = pendingSp; pendingSp = ''; setTimeout(function () { openSheet(sp); }, 300); }
    var y = Y(), el = S.el, home = S.home;
    if (y && y.dex) setTimeout(function () {
      if (page !== el || el.hidden || touring()) return; // 演示中由演示決定秧仔說什麼
      if (S.hold) { S.hold = false; return; } // 這次打開已經說了「我演給你看」或提醒有演示
      if (C().snap().gift === 'wait') y.dex('gift', '');
      else if (S.packs.length) y.dex('pack', String(S.packs.length));
      else if (fresh.length) y.dex('new', String(fresh.length));
      else if (S.myst.length) y.dex('miss', '這個月' + home + '還有 ' + S.myst.length + ' 種');
      else if (!d.reports) y.dex('empty', '');
      else y.dex('some', String(d.n.solid));
    }, 1400);
  }
  function cssq(s) { return String(s).replace(/["\\]/g, '\\$&'); }
  /* 紀念章與小套：新拿到的才慶祝（第一次打開 v2 時只記下來，不連放） */
  function badgeRefresh(quiet) {
    if (!S || !S.kit) return;
    var s = C().snap(), first = !s.badges, had = {}, hadSet = {}, news = [];
    if (first && S.tm === undefined) return; // 第一次：等隊伍也查到了，再把已經有的一次記下來（不慶祝）
    (s.badges || []).forEach(function (k) { had[k] = 1; });
    (s.sets || []).forEach(function (k) { hadSet[k] = 1; });
    var got = S.kit.badges.filter(earned).map(function (b) { return b.id; });
    var done = S.kit.sets.filter(function (x) { return setState(x, S.mine).done; }).map(function (x) { return x.id; });
    if (!first) {
      S.kit.badges.forEach(function (b) { if (got.indexOf(b.id) >= 0 && !had[b.id]) news.push({ kind: 'badge', title: b.title, ch: b.ch }); });
      S.kit.sets.forEach(function (x) { if (done.indexOf(x.id) >= 0 && !hadSet[x.id]) news.push({ kind: 'set', title: x.title }); });
    }
    s.badges = got; s.sets = done;
    C().save(s);
    var box = S.el.querySelector('#dxBadges .dx-medals');
    if (box && !quiet) box.outerHTML = badgesHtml(S.kit.badges);
    if (news.length && window.RiverEyeReveal) setTimeout(function () { RiverEyeReveal.cheer(news, { lines: S.kit.lines }); }, quiet ? 1800 : 300);
  }

  /* ---------- 演示（dex-tour.js）：看看怎麼玩、示範帳號的全自動演示、第一次進圖鑑自動開演 ---------- */
  var tourJob = null;
  function loadTour() {
    if (window.RiverEyeTour) return Promise.resolve();
    if (!tourJob) tourJob = new Promise(function (ok, no) {
      var sc = document.createElement('script'), v = (document.querySelector('meta[name="rivereye-shell"]') || {}).content || '';
      sc.src = '/dex-tour.js' + (v ? '?v=' + encodeURIComponent(v) : '');
      sc.onload = ok;
      sc.onerror = function () { tourJob = null; sc.remove(); no(); };
      document.head.appendChild(sc);
    });
    return tourJob;
  }
  function tour(kind) { // first：第一次進圖鑑；how：看看怎麼玩；demo：示範帳號（先從頭開始）
    if (!S || touring()) return;
    var el = S.el, s = C().snap();
    stopCall();
    closeShelfQuiet();
    s.toured = 1;
    C().save(s);
    loadTour().then(function () { if (page === el && !touring()) RiverEyeTour.start({ kind: kind, page: el, home: S.home }); },
      function () { RiverEyeApp.toast('暫時打不開，等一下再試'); });
  }
  /* 第一次進圖鑑：自動開演一次（秧仔先說「我演給你看」）。從連結來的、系統減少動態、新手教學還在帶、示範帳號不自動開；
   * 已經有紀錄的人不打斷，頁首的鈕跳一下、秧仔提一句。 */
  function first(d) {
    var s = C().snap(), y = Y(), el = S.el;
    if (s.toured || touring() || d.demo || arrived || document.querySelector('.guide') || (M() && M().calm())) return;
    S.hold = true;
    if (d.reports) {
      s.toured = 1;
      C().save(s);
      var b = el.querySelector('[data-dx-tour]');
      if (b) b.classList.add('is-nudge');
      setTimeout(function () { if (page === el && y && y.dex) y.dex('how', ''); }, 1400);
      return;
    }
    var root = document.documentElement, tries = 0, go = function () { // 秧仔還在跑過來就等牠站定再說（最多 2 秒），說完開演
      if (page !== el || !S || S.el !== el) return;
      if (!(y && y.dex && y.dex('tour', '')) && ++tries < 6) { setTimeout(go, 400); return; }
      setTimeout(function () { if (page === el && S && S.el === el) tour('first'); }, 1600);
    };
    if (!root.classList.contains('has-splash')) { go(); return; }
    var mo = new MutationObserver(function () { if (!root.classList.contains('has-splash')) { mo.disconnect(); setTimeout(go, 600); } }); // 開場動畫跑完、秧仔就位再開演
    mo.observe(root, { attributes: true, attributeFilter: ['class'] });
  }
  /* 見面禮：演示演完送的一包（白腹秧雞＝秧仔自己），拆開後是「我的章」第一格的見面章。只存在快照，不是物種。 */
  function giftItem(at) {
    var t = C().tp(at);
    return { sci: 'Amaurornis phoenicurus', zh: '白腹秧雞', group: 'Aves', sil: 'rail', rar: 0, solid: true, gift: true, river: S.home, date: md(at), period: C().PERIODS[C().periodOf(t.h)], first: at };
  }
  function openGift(again) {
    if (!window.RiverEyeReveal) return;
    var s = C().snap(), at = typeof s.gift === 'number' ? s.gift : Math.round(Date.now() / 1000), el = S.el;
    RiverEyeReveal.open([giftItem(at)], { river: S.home, lines: S.kit.lines, replay: again }).then(function (done) {
      if (again || !done.length || page !== el) return;
      var s2 = C().snap();
      s2.gift = at;
      C().save(s2);
      render();
      var b = el.querySelector('.dx-stp.is-gift'), mo = M();
      if (b && mo) mo.go(b, [{ transform: 'scale(1.4) rotate(-8deg)', opacity: 0 }, { transform: 'scale(.96)', opacity: 1, offset: 0.7 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: 160, easing: mo.E.out });
    });
  }

  /* ---------- 叫聲：4 秒，從偵測到的那一秒前一點開始 ---------- */
  function playCall(b) {
    if (playing === b) { stopCall(); return; }
    stopCall();
    if (!audio) audio = new Audio();
    var t0 = Math.max(0, +b.getAttribute('data-t0') - 0.3), timer = 0;
    playing = b;
    b.setAttribute('aria-pressed', 'true');
    b.querySelector('.i').className = 'i i-pause';
    audio.src = '/api/reports/' + encodeURIComponent(b.getAttribute('data-call')) + '/audio';
    audio.onloadedmetadata = function () { try { audio.currentTime = Math.min(t0, Math.max(0, audio.duration - 4)); } catch (_) {} };
    audio.onplaying = function () { clearTimeout(timer); timer = setTimeout(stopCall, 4000); };
    audio.onerror = function () { stopCall(); RiverEyeApp.toast('這段聲音暫時聽不到'); };
    audio.play().catch(function () { stopCall(); });
    if (window.RiverEyeReveal) RiverEyeReveal.hush();
  }
  function stopCall() {
    if (audio) { audio.pause(); audio.onplaying = audio.onerror = audio.onloadedmetadata = null; }
    if (playing) { playing.setAttribute('aria-pressed', 'false'); var i = playing.querySelector('.i'); if (i) i.className = 'i i-play'; }
    playing = null;
  }

  /* ---------- 拆包 ---------- */
  function openPacks() {
    if (!window.RiverEyeReveal || !S.packs.length) return;
    stopCall();
    var items = S.packs.map(function (x) { return deco(C().item(x, S.home), x); }), my = seq;
    RiverEyeReveal.open(items, { river: S.home, lines: S.kit.lines }).then(function (done) { if (my === seq) landed(done); }); // 演示結束時關掉的揭曉：不寫進真的快照
  }
  function deco(it, x) { // 揭曉卡的小知識、稀有度名稱
    var f = S.kit.fun[x.sci];
    it.fun = f ? f[0] : '';
    it.funUrl = f ? f[1] : '';
    it.rarName = RAR[it.rar] || '';
    it.sil = A().silOf(x.zh, x.group);
    return it;
  }
  function landed(done) {
    if (!done || !done.length || !S) return;
    var s = C().snap(), changed = done.some(function (x) { return x.marked; });
    s.opened = (s.opened || []).concat(done.map(function (x) { return x.sci; }));
    s.rv = (s.rv || 0) + done.length;
    C().save(s);
    var el = S.el, keep = done.map(function (x) { return x.sci; });
    (changed ? C().load(true) : Promise.resolve(S.d)).then(function (d) {
      if (page !== el) return;
      S.d = d;
      render();
      keep.forEach(function (sci, i) { // 剛蓋好的章：從上面壓下來
        var b = el.querySelector('.dx-stp[data-sp="' + cssq(sci) + '"]'), mo = M();
        if (!b) return;
        b.classList.add('is-landed');
        if (mo) mo.go(b, [{ transform: 'scale(1.4) rotate(-8deg)', opacity: 0 }, { transform: 'scale(.96)', opacity: 1, offset: 0.7 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: 160 + i * 120, easing: mo.E.out });
      });
    }).catch(function () {});
  }

  /* ---------- 章的小頁 ---------- */
  var sheet = null, swallowSheet = false;
  function build() {
    sheet = document.createElement('dialog');
    sheet.className = 'sp-dlg dx-sheet';
    sheet.setAttribute('aria-labelledby', 'dxShName');
    document.body.appendChild(sheet);
    sheet.addEventListener('click', function (e) {
      if (e.target === sheet || e.target.closest('.sp-x')) { sheet.close(); return; }
      var b = e.target.closest('[data-sh]');
      if (b) sheetAct(b.getAttribute('data-sh'), b);
    });
    sheet.addEventListener('close', function () { if (history.state && history.state.dxs) { swallowSheet = true; history.back(); } });
  }
  function openSheet(sci) {
    var x = S && S.mine[sci];
    if (!x) return;
    if (!sheet) build();
    var t = C().tp(x.first), on = {};
    x.v.forEach(function (v) { on[v] = 1; });
    var n = C().now(), grid = '<div class="dx-var" role="table" aria-label="四季與時段"><span></span>' + C().PERIODS.map(function (p) { return '<span class="dx-bd-h" role="columnheader">' + p + '</span>'; }).join('');
    SEASONS.forEach(function (s, i) {
      grid += '<span class="dx-bd-r" role="rowheader">' + s + '</span>';
      C().PERIODS.forEach(function (p, j) { var k = i * 4 + j; grid += '<span role="cell" class="dx-var-c' + (on[k] ? ' is-on' : '') + (n.s === i && n.p === j ? ' is-now' : '') + '" aria-label="' + s + p + (on[k] ? '：收過' : '：還沒') + '">' + (on[k] ? '<i class="dx-rl-ink"></i>' : '') + '</span>'; });
    });
    grid += '</div>';
    var moments = x.m.map(function (m) {
      var tt = C().tp(m[1]), mine = m[6] || C().authed();
      return '<li><span class="dx-mo-d">' + (tt.m + 1) + '/' + tt.d + '</span><span class="dx-mo-p">' + C().PERIODS[C().periodOf(tt.h)] + '</span>' + icon(m[3] < 0 ? 'camera' : 'sound')
        + '<span class="dx-mo-k">' + (TIERK[m[2]] || '') + '</span>' + (mine ? '<button type="button" class="btn--link" data-sh="report" data-id="' + m[0] + '">看這一次</button>' : '') + '</li>';
    }).join('');
    sheet.setAttribute('data-skin', skin());
    sheet.__x = x;
    sheet.innerHTML = '<button type="button" class="sp-x i-x" aria-label="關閉"></button><div class="dx-sh">'
      + '<div class="dx-sh-top">' + spStamp(x, 'is-big') + '</div><h2 class="dx-sh-name" id="dxShName">' + esc(x.zh || x.sci) + '</h2>'
      + '<p class="dx-sh-sci"><i>' + esc(x.sci) + '</i>' + (x.solid && x.rar ? '<span class="dx-rar rar-' + x.rar + '">' + RAR[x.rar] + '</span>' : '') + (x.you ? '<span class="dx-rar">你確認的</span>' : '') + '</p>'
      + '<p class="dx-sh-first">第一次：' + (t.m + 1) + '/' + t.d + ' ' + C().PERIODS[C().periodOf(t.h)] + (x.rfirst ? '・公開紀錄裡你是第一個在' + esc(S.home) + '錄到的' : '') + '</p>'
      + (!x.solid && x.ask ? '<div class="dx-sh-ask"><p>模型覺得可能是牠。你聽到的是牠嗎？</p><div><button type="button" class="btn btn--primary btn--small" data-sh="yes">是牠</button><button type="button" class="btn btn--secondary btn--small" data-sh="no">不是</button></div></div>' : '')
      + '<h3 class="dx-h3">四季與時段</h3>' + grid + (moments ? '<h3 class="dx-h3">每一次</h3><ol class="dx-moments">' + moments + '</ol>' : '')
      + '<div class="dx-sh-acts"><button type="button" class="btn btn--secondary btn--small" data-sh="card">' + icon('book') + '物種介紹</button><button type="button" class="btn btn--secondary btn--small" data-sh="replay">' + icon('spark') + '再看一次揭曉</button></div>'
      + '<p class="dx-sh-msg" role="status" aria-live="polite"></p></div>';
    if (!sheet.open) {
      sheet.showModal();
      if (!touring()) history.pushState(Object.assign({}, history.state || {}, { dxs: 1 }), '', location.href); // 演示中由演示接手返回鍵
      var mo = M();
      if (mo) mo.go(sheet, [{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'none' }], { duration: mo.T.base, easing: mo.E.out, key: 'enter' });
    }
  }
  function sheetAct(what, b) {
    var x = sheet.__x;
    if (!x) return;
    if (what === 'card' && window.RiverEyeListen) RiverEyeListen.species({ sci: x.sci, zh: x.zh, tier: x.tier, note: '第一次 ' + md(x.first) + '・共 ' + x.n + ' 次' });
    else if (what === 'report') RiverEyeApp.openReport(b.getAttribute('data-id'));
    else if (what === 'replay' && window.RiverEyeReveal) RiverEyeReveal.open([deco(C().item(x, S.home), x)], { river: S.home, lines: S.kit.lines, replay: true });
    else if (what === 'yes' || what === 'no') {
      var msg = sheet.querySelector('.dx-sh-msg'), my = seq;
      b.setAttribute('aria-busy', 'true');
      C().mark(x.ask, x.sci, what === 'yes').then(function () {
        if (my !== seq) return;
        if (window.RiverEyeReveal) RiverEyeReveal.sfx(what === 'yes' ? 'thump' : 'erase');
        var y = Y();
        if (what === 'no' && !(y && y.dex && y.dex('no', ''))) RiverEyeApp.toast('好，我請管理員再聽聽看');
        sheet.close();
        return C().load(true).then(function (d) { if (S) { S.d = d; render(); } });
      }).catch(function (e) { msg.textContent = e.message; b.removeAttribute('aria-busy'); });
    }
  }
  /* ---------- 河川集章冊書架（底部抽屜） ---------- */
  var shelf = null, swallowShelf = false, shelfNav = false, shelfPick = '';
  function buildShelf() {
    shelf = document.createElement('dialog');
    shelf.className = 'sp-dlg dx-shelf-dlg';
    shelf.setAttribute('aria-labelledby', 'dxShfT');
    document.body.appendChild(shelf);
    shelf.addEventListener('click', function (e) {
      if (e.target === shelf || e.target.closest('.sp-x')) { shelf.close(); return; }
      var b;
      if ((b = e.target.closest('[data-shf-home]'))) { shelf.close(); return; }
      if ((b = e.target.closest('[data-shf-lock]'))) {
        var name = b.getAttribute('data-shf-lock');
        shelfPick = name;
        lockFeedback(name, b);
        paintShelf(name);
        return;
      }
      if ((b = e.target.closest('[data-rv-map]'))) { goRiverMap(b.getAttribute('data-rv-map')); return; }
      if ((b = e.target.closest('[data-rv-listen]'))) { goRiverListen(); return; }
      if ((b = e.target.closest('[data-rv-nav]'))) { closeShelfForNav(); }
    });
    shelf.addEventListener('close', function () {
      if (shelfNav) { shelfNav = false; return; }
      if (history.state && history.state.dxv) { swallowShelf = true; history.back(); }
    });
  }
  function closeShelfQuiet() {
    if (!shelf || !shelf.open) return;
    shelfNav = true;
    swallowShelf = false;
    shelf.close();
  }
  function closeShelfForNav() {
    if (!shelf || !shelf.open) return;
    shelfNav = true;
    if (history.state && history.state.dxv) {
      var st = Object.assign({}, history.state);
      delete st.dxv;
      history.replaceState(st, '', location.href);
    }
    shelf.close();
  }
  function lockFeedback(name, btn) {
    if (window.RiverEyeReveal) RiverEyeReveal.sfx('lock');
    if (btn) {
      btn.classList.remove('is-shake');
      void btn.offsetWidth;
      btn.classList.add('is-shake');
    }
    var y = Y();
    if (y && y.dex && name && name !== MORE_RIVER.name) y.dex('lock', name);
  }
  function bookCardHtml(r) {
    var picked = shelfPick === r.name;
    return '<button type="button" class="dx-book is-lock' + (picked ? ' is-pick' : '') + '" data-shf-lock="' + esc(r.name) + '" aria-pressed="' + String(picked) + '">'
      + '<div class="dx-bk-art">' + A().bookArt(r.name) + '<span class="dx-bk-lk">' + A().lock() + '</span><span class="dx-bk-stamp">籌備中</span></div>'
      + '<div class="dx-bk-body"><b>' + esc(r.name) + '</b><small>' + esc(r.tag) + '</small><span class="dx-bk-st">' + esc(riverStatText(r)) + '</span></div></button>';
  }
  function paintShelf(shakeName, scrollInto) {
    if (!shelf || !S) return;
    var prevScroll = shelf.querySelector('.dx-shf-scroll');
    var keepY = prevScroll ? prevScroll.scrollTop : 0;
    var home = S.home, list = lockedList(home);
    var tc = list.filter(function (r) { return r.group === 'taichung'; });
    var tw = list.filter(function (r) { return r.group === 'taiwan'; });
    var cur = findLocked(shelfPick);
    var homeTag = home === '筏子溪' ? '烏溪流域・示範場域' : '你的主場河・已開放';
    var homeStat = S.d.n.solid ? '已收 ' + S.d.n.solid + ' 種・目前閱讀中' : '開放中・目前閱讀中';
    var bar = cur
      ? '<div class="dx-shf-bar is-pick"><div class="dx-shf-bar-h"><b>' + esc(cur.name) + '</b><span class="dx-lk-badge">尚未開放</span><small>' + esc(riverStatText(cur)) + '</small></div>' + lockActionsHtml(cur) + '</div>'
      : '<div class="dx-shf-bar"><p class="dx-shf-hint">點任一本上鎖書冊看預告。全臺任何河現在都能聽與拍，紀錄都會收進「我的章」。</p></div>';
    shelf.setAttribute('data-skin', skin());
    shelf.innerHTML = '<button type="button" class="sp-x i-x" aria-label="關閉"></button><div class="dx-shf">'
      + '<div class="dx-shf-head"><h2 id="dxShfT">河川集章冊</h2><p>從' + esc(home) + '出發，一步步串起臺灣每一條河的聲音</p></div>'
      + '<div class="dx-shf-scroll">'
      + '<h3 class="dx-h3">已開放</h3>'
      + '<button type="button" class="dx-book is-open" data-shf-home>'
      + '<div class="dx-bk-art">' + A().bookArt(home) + '<span class="dx-bk-stamp is-open">開放中</span></div>'
      + '<div class="dx-bk-body"><b>' + esc(home) + '</b><small>' + esc(homeTag) + '</small><span class="dx-bk-st">' + esc(homeStat) + '</span></div></button>'
      + (tc.length ? '<h3 class="dx-h3">臺中水系・籌備中</h3><div class="dx-books">' + tc.map(bookCardHtml).join('') + '</div>' : '')
      + '<h3 class="dx-h3">全臺擴展・籌備中</h3><div class="dx-books">' + tw.map(bookCardHtml).join('')
      + '<button type="button" class="dx-book is-lock is-more' + (shelfPick === MORE_RIVER.name ? ' is-pick' : '') + '" data-shf-lock="' + esc(MORE_RIVER.name) + '" aria-pressed="' + String(shelfPick === MORE_RIVER.name) + '">'
      + '<span class="dx-bk-lk">' + A().lock() + '</span><div><b>更多臺灣河川</b><small>全臺任一河川現在都能記錄並收章，累積在地觀察解鎖專屬分冊</small></div></button></div>'
      + '</div>' + bar + '</div>';
    var nextScroll = shelf.querySelector('.dx-shf-scroll');
    if (nextScroll && !scrollInto) nextScroll.scrollTop = keepY;
    if (shakeName) {
      var hit = shelf.querySelector('[data-shf-lock="' + cssq(shakeName) + '"]');
      if (hit) {
        hit.classList.add('is-shake');
        if (scrollInto) hit.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    }
  }
  function openShelf(pickName) {
    if (!S) return;
    if (!shelf) buildShelf();
    shelfPick = pickName || '';
    paintShelf(pickName || '', Boolean(pickName));
    if (!shelf.open) {
      shelf.showModal();
      if (!touring()) history.pushState(Object.assign({}, history.state || {}, { dxv: 1 }), '', location.href);
      var mo = M();
      if (mo) mo.go(shelf, [{ opacity: 0, transform: 'translateY(28px)' }, { opacity: 1, transform: 'none' }], { duration: mo.T.base, easing: mo.E.out, key: 'enter' });
    }
  }
  function goRiverMap(name) {
    var r = findLocked(name);
    if (!r || !r.at) return;
    closeShelfForNav();
    if (window.RiverEyeApp && RiverEyeApp.mapGo) RiverEyeApp.mapGo({ at: r.at });
  }
  function goRiverListen() {
    closeShelfForNav();
    var btn = page && page.querySelector('.dx-go [data-listen]');
    if (btn) btn.click();
    else if (window.RiverEyeApp) RiverEyeApp.show('report', { push: true });
  }

  function back() { // app.js 的 popstate：自己關掉時退回的那一筆、或開著時按了返回鍵（上面還疊著紀錄詳情時不是我的事）
    if (swallowShelf) { swallowShelf = false; return true; }
    if (shelf && shelf.open && !(history.state && history.state.dxv)) { shelf.close(); return true; }
    if (swallowSheet) { swallowSheet = false; return true; }
    if (sheet && sheet.open && !(history.state && history.state.dxs)) { sheet.close(); return true; }
    return false;
  }

  /* ---------- 點按 ---------- */
  document.addEventListener('click', function (e) {
    if (!page || !e.target.closest) return;
    var t = e.target, b;
    if (!page.contains(t)) return;
    if ((b = t.closest('[data-dx-shelf]'))) { openShelf(''); return; }
    if ((b = t.closest('[data-rv-lock]'))) {
      var rname = b.getAttribute('data-rv-lock');
      lockFeedback(rname, b);
      openShelf(rname);
      return;
    }
    if ((b = t.closest('[data-dx-packs]'))) { openPacks(); return; }
    if ((b = t.closest('.dx-stp[data-sp]'))) { openSheet(b.getAttribute('data-sp')); return; }
    if ((b = t.closest('[data-call]'))) { playCall(b); return; }
    if ((b = t.closest('[data-badge]'))) {
      var x = S && S.kit.badges.filter(function (k) { return k.id === b.getAttribute('data-badge'); })[0], note = page.querySelector('.dx-md-note');
      if (x && note) note.innerHTML = '<b>' + esc(x.title) + '</b>' + esc(earned(x) ? '：' + x.got : '：' + x.hint);
      return;
    }
    if ((b = t.closest('[data-dx-skin]'))) {
      put(SKIN_KEY, b.getAttribute('data-dx-skin'));
      page.querySelector('.dx').setAttribute('data-skin', skin());
      if (shelf) shelf.setAttribute('data-skin', skin());
      page.querySelectorAll('[data-dx-skin]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      return;
    }
    if ((b = t.closest('[data-dx-tour]'))) { b.classList.remove('is-nudge'); tour(S.d.demo ? 'demo' : 'how'); return; }
    if ((b = t.closest('[data-dx-gift]'))) { openGift(false); return; }
    if ((b = t.closest('[data-dx-gift-again]'))) { openGift(true); return; }
    if ((b = t.closest('[data-dx-mute]'))) {
      var off = get(SOUND_KEY) !== 'off';
      put(SOUND_KEY, off ? 'off' : 'on');
      b.classList.toggle('is-off', off);
      b.setAttribute('aria-pressed', String(!off));
      if (!off && window.RiverEyeReveal) RiverEyeReveal.sfx('pip');
      return;
    }
    if ((b = t.closest('[data-dx-retry]'))) { show(page); return; }
    if ((b = t.closest('[data-team-create]'))) {
      var pick = page.querySelector('input[name="dxTeamName"]:checked');
      if (pick) teamAct({ do: 'create', name: pick.value, river: S.home }, b).catch(function () {});
      return;
    }
    if ((b = t.closest('[data-team-leave]'))) {
      if (confirm('離開「' + (S.tm.team ? S.tm.team.name : '') + '」？你蓋的格子會留在隊上。')) teamAct({ do: 'leave' }, b).catch(function () {});
      return;
    }
    if ((b = t.closest('[data-team-share]'))) { share(); return; }
  });
  document.addEventListener('submit', function (e) {
    var f = e.target.closest && e.target.closest('[data-team-join]');
    if (!f || !page || !page.contains(f)) return;
    e.preventDefault();
    var code = f.code.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) { paintTeam('邀請碼是 6 碼英文與數字'); return; }
    teamAct({ do: 'join', code: code }, f.querySelector('[type="submit"]')).catch(function () {});
  });
  document.addEventListener('rivereye:auth', function () { if (page && S) team(); });
  addEventListener('hashchange', function () { if (page && /^#(join|dex)=/.test(location.hash)) { readHash(); if (S) { if (joinCode) paintTeam(); if (pendingSp && S.mine[pendingSp]) { openSheet(pendingSp); pendingSp = ''; } } } });

  window.RiverEyeDex = { show: show, hide: hide, back: back, open: openSheet, packs: openPacks, team: function () { if (S && page) team(); } };
})();
