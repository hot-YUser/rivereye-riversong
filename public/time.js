/* time.js（window.RiverEyeTime）：時光——同一個地方的長期追蹤與回放（/time、/time/紀錄編號、/time/@緯度,經度；伺服器是 places.go）。
 * 一條時間軸接起過去（百年地圖與歷年影像：map.js 的純地圖，只列那裡有的年份）、現在（大家的相片與聲音）與未來（封著的給未來的話）。
 * 回放：相片或聲譜交叉淡入，聲音跟著換（從聽到的那一秒起播幾秒），聽到的物種跟著浮現。全程在頁內，不開全螢幕，不佔瀏覽紀錄。
 * 追蹤：localStorage rivereye-follow 記著追蹤的紀錄編號與看過的筆數（只在這台裝置）；登入者自己記錄過的地方由帳號推導。
 * 比較只說「這次聽到」，不說變多或消失：一次錄音不是調查。
 * 送出紀錄後的卡片（after）：這裡的第幾次、跟上次比，記錄過的地方自動追蹤。提醒回來：行事曆（沒有推播與郵件）。
 * 空格子：12 個月與 4 個時段的覆蓋，引導補上抽樣的缺口，不用積分。影片：canvas＋WebAudio 給 MediaRecorder，15 秒直式。 */
(function () {
  'use strict';
  var FOLLOW = 'rivereye-follow', PAST_MAX = 4, PLAY_MAX = 24, CLIP = 6;
  var S = null, seq = 0;
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function app() { return window.RiverEyeApp; }
  function esc(v) { return app().esc(v); }
  function noop() {}
  function headers() { return window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {}; }
  function json(url) {
    return fetch(url, { cache: 'no-store', headers: headers() }).then(function (r) {
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  function day(s) { return new Date(s * 1000).toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' }); }
  function short(s) { return new Date(s * 1000).toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric' }); }
  function clock(s) { return new Date(s * 1000).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }); }
  function thumb(id, big) { return '/api/reports/' + encodeURIComponent(id) + '/thumb' + (big ? '?w=720' : ''); }
  function nameOf(p) { return p.name || p.river || '這裡'; }

  /* ---------- 追蹤（只在這台裝置） ---------- */
  function follows() {
    try { var l = JSON.parse(localStorage.getItem(FOLLOW) || '[]'); return Array.isArray(l) ? l : []; } catch (_) { return []; }
  }
  function saveFollows(l) { try { localStorage.setItem(FOLLOW, JSON.stringify(l.slice(0, 60))); } catch (_) {} }
  function followOf(p) {
    var frames = p.frames || [];
    return follows().filter(function (e) { return e.id === p.id || frames.some(function (f) { return f.id === e.id; }); })[0] || null;
  }
  function follow(p, on) {
    var keep = follows().filter(function (e) { return e !== null && e.id !== p.id; });
    var old = followOf(p);
    if (old) keep = keep.filter(function (e) { return e.id !== old.id; });
    if (on) keep.unshift({ id: p.id, n: p.n || 0 });
    saveFollows(keep);
  }
  function seen(p) { // 看過了：「N 筆新的」歸零
    var e = followOf(p);
    if (!e || e.n === p.n) return;
    saveFollows(follows().map(function (x) { return x.id === e.id ? { id: x.id, n: p.n } : x; }));
  }

  /* ---------- 地方的卡片（首頁與 /time） ---------- */
  function card(p, note) {
    return '<a class="tm-card" href="/time/' + encodeURIComponent(p.id) + '"><span class="tm-card-img"><span class="i i-history"></span>'
      + (p.cover ? '<img src="' + thumb(p.cover, true) + '" alt="" loading="lazy" decoding="async">' : '') + '<span class="tm-card-go"><span class="i i-play"></span></span></span>'
      + '<span class="tm-card-body"><b>' + esc(nameOf(p)) + '</b><small>' + p.n + ' 次・' + esc(day(p.first)) + ' 起</small>'
      + (typeof note === 'string' && note ? '<em>' + esc(note) + '</em>' : '') + '</span></a>';
  }
  document.addEventListener('error', function (event) {
    var t = event.target;
    if (t && t.tagName === 'IMG' && t.closest && t.closest('.tm-card')) t.remove(); // 標準庫解不開的格式沒有縮圖：留圖示
  }, true);

  /* ---------- /time：我追蹤的地方、最常被回來的地方 ---------- */
  function showList(el, mine) {
    document.title = '時光｜聽見河唱';
    el.innerHTML = '<div class="tm-page"><div class="block-head tm-title"><h1 class="screen-title">時光</h1><a class="more" href="/faq#faq-time">說明</a></div><div id="tmLists"><div class="tm-wait" aria-busy="true"></div></div>'
      + '<a class="tm-past-link" href="/map" data-go=\'{"at":[24.156,120.625,15],"open":"years"}\'><span class="i i-terrain"></span>看百年前的河</a></div>';
    var list = follows(), who = window.RiverEyeAuth && RiverEyeAuth.read();
    Promise.all([
      list.length ? json('/api/places?ids=' + list.map(function (e) { return e.id; }).join(',')).catch(function () { return { items: [] }; }) : { items: [] },
      who && who.token ? json('/api/places?mine=1').catch(function () { return { items: [] }; }) : { items: [] },
      json('/api/places')
    ]).then(function (r) {
      if (mine !== seq) return;
      var shown = {}, out = '';
      var track = r[0].items.concat(r[1].items).filter(function (p) { if (shown[p.id]) return false; shown[p.id] = true; return true; }).map(function (p) {
        var e = list.filter(function (x) { return (p.asked || []).indexOf(x.id) >= 0; })[0], more = e ? p.n - e.n : 0;
        return card(p, more > 0 ? more + ' 筆新的' : '');
      });
      var top = r[2].items.filter(function (p) { return !shown[p.id]; }).map(function (p) { return card(p); });
      if (track.length) out += '<section class="tm-sec"><h2>我追蹤的地方</h2><div class="tm-cards">' + track.join('') + '</div></section>';
      if (top.length) out += '<section class="tm-sec"><h2>大家常回來的地方</h2><div class="tm-cards">' + top.join('') + '</div></section>';
      if (!out) out = '<div class="feed-empty"><span class="i i-history"></span>還沒有人回到同一個地方記錄<a class="btn btn--primary btn--small" href="/report">去記錄</a></div>';
      var box = document.getElementById('tmLists'), M = window.RiverEyeMotion;
      box.innerHTML = out;
      if (M) M.stagger(box.querySelectorAll('.tm-sec > h2, .tm-card'), { step: 45 }); // 地方的卡片依序浮上
    }).catch(function () {
      if (mine === seq) document.getElementById('tmLists').innerHTML = '<div class="feed-empty"><span class="i i-offline"></span>目前無法取得，連線後再試一次</div>';
    });
  }

  /* ---------- /time/編號：一個地方 ---------- */
  function showPlace(el, path, mine) {
    el.innerHTML = '<div class="tm-page"><div class="tm-wait" aria-busy="true"></div></div>';
    var at = /^\/time\/@(-?[\d.]+),(-?[\d.]+)$/.exec(path);
    json(at ? '/api/places/at?lat=' + at[1] + '&lon=' + at[2] : '/api/places/' + encodeURIComponent(path.slice(6))).then(function (p) {
      if (mine !== seq) return;
      if (at) {
        if (p.id && p.n) history.replaceState(history.state, '', '/time/' + p.id); // 這裡已經是一個地方了
        else { p.lat = Number(at[1]); p.lon = Number(at[2]); }
      }
      render(el, p);
    }).catch(function (e) {
      if (mine !== seq) return;
      el.innerHTML = '<div class="tm-page"><div class="feed-empty"><span class="i i-offline"></span>' + (e.status === 404 ? '找不到這個地方' : '目前無法取得，連線後再試一次') + '<a class="btn btn--secondary btn--small" href="/time">回到時光</a></div></div>';
    });
  }

  function render(el, p) {
    var now = Date.now() / 1000;
    var frames = (p.frames || []).filter(function (f) { return f.photo || f.audio; });
    var sealed = (p.frames || []).filter(function (f) { return f.capsule_at > now; });
    var last = frames.filter(function (f) { return f.photo; }).pop() || null;
    S = { el: el, p: p, frames: frames, sealed: sealed, last: last, at: -1, past: [], ctrl: null, on: 0, playing: false, run: 0, timer: 0, cmp: false };
    document.title = nameOf(p) + '｜時光｜聽見河唱';
    var followed = Boolean(followOf(p));
    seen(p);
    el.innerHTML = '<div class="tm-page">'
      + '<header class="tm-head"><div class="tm-head-text"><h1 class="screen-title">' + esc(nameOf(p)) + '</h1><p class="tm-sub">' + (p.n ? '<span class="tm-n">' + p.n + '</span> 次・' + esc(day(p.first)) + ' 起' : '還沒有紀錄') + '</p></div>'
      + '<button type="button" class="btn btn--secondary btn--small tm-follow" data-tm="follow" aria-pressed="' + followed + '"' + (p.n ? '' : ' hidden') + '><span class="i i-' + (followed ? 'check' : 'plus') + '"></span>' + (followed ? '追蹤中' : '追蹤這裡') + '</button></header>'
      + '<div class="tm-stage' + (frames.length ? '' : ' is-map') + '"><div class="tm-map"></div><img class="tm-img" alt=""><img class="tm-img" alt=""><div class="tm-cmp"></div>'
      + '<div class="tm-cap"><b class="tm-date"></b><span class="tm-sp"></span></div>'
      + '<button type="button" class="tm-cmp-btn" data-tm="cmp" hidden><span class="i i-compare"></span>跟上次比</button>'
      + '<button type="button" class="tm-play" data-tm="play"><span class="i i-play"></span><span>回放</span></button></div>'
      + '<div class="tm-axis"><div class="tm-seg is-past" hidden><span class="tm-seg-name">過去</span><span class="tm-items"></span></div>'
      + '<div class="tm-seg is-now"><span class="tm-seg-name">現在</span><span class="tm-items">' + frames.map(function (f, i) {
        return '<button type="button" class="tm-item" data-i="' + i + '" aria-label="' + esc(day(f.at)) + '"><img src="' + thumb(f.id) + '" alt="" loading="lazy" decoding="async">'
          + (f.audio ? '<i class="i i-listen"></i>' : '') + '<span>' + esc(short(f.at)) + '</span></button>';
      }).join('') + '<button type="button" class="tm-item is-add" data-tm="record" aria-label="記錄這裡"><span class="i i-plus"></span><span>下一格</span></button></span></div>'
      + (sealed.length ? '<div class="tm-seg is-future"><span class="tm-seg-name">未來</span><span class="tm-items">' + sealed.map(function (f) {
        return '<span class="tm-item is-sealed"><span class="i i-clock"></span><span>' + esc(day(f.capsule_at)) + '</span></span>';
      }).join('') + '</span></div>' : '') + '</div>'
      + '<div class="tm-note" aria-live="polite"></div>' + coverHTML(frames) + '<div class="tm-video" hidden></div>'
      + '<div class="tm-actions"><button type="button" class="btn btn--primary" data-tm="record"><span class="i i-listen"></span>記錄這裡</button>'
      + (last && window.RiverEyeAlign ? '<button type="button" class="btn btn--secondary" data-tm="align"><span class="i i-compare"></span>對準上一張拍</button>' : '')
      + '<button type="button" class="btn btn--secondary" data-tm="ask"><span class="i i-spark"></span>問問河</button>'
      + '<button type="button" class="btn btn--secondary" data-tm="map"><span class="i i-map"></span>在地圖上看</button>'
      + remindHTML(p)
      + (canVideo(frames) ? '<button type="button" class="btn btn--secondary" data-tm="video"><span class="i i-photos"></span>做成影片</button>' : '')
      + '<button type="button" class="btn btn--secondary" data-tm="share"><span class="i i-share"></span>分享</button></div></div>';
    S.stage = el.querySelector('.tm-stage');
    S.imgs = [].slice.call(el.querySelectorAll('.tm-img'));
    if (window.RiverEyeRich) RiverEyeRich.bind(S.stage);
    if (frames.length) pick(frames.length - 1);
    else if (S.stage) el.querySelector('.tm-date').textContent = '';
    buildPast(S);
    var M = window.RiverEyeMotion; // 時間軸的格子從右邊依序滑進來，下面的動作依序浮上，次數像里程表捲出來
    if (M) {
      M.stagger(el.querySelectorAll('.tm-item'), { delay: 120, step: 35, max: 12, frames: [{ opacity: 0, transform: 'translateX(24px) scale(.9)' }, { opacity: 1, transform: 'none' }] });
      M.stagger(el.querySelectorAll('.tm-actions > *'), { delay: 220, step: 35 });
      M.roll(el.querySelector('.tm-n'), { delay: 100 });
    }
  }

  /* ---------- 空格子：這裡還缺哪些月份與時段（臺北時間；時段只算有錄音的） ---------- */
  var PERIODS = [['清晨', 4, 8], ['白天', 8, 16], ['傍晚', 16, 19], ['夜晚', 19, 28]];
  var SEASONS = [['春天', [2, 3, 4]], ['夏天', [5, 6, 7]], ['秋天', [8, 9, 10]], ['冬天', [11, 0, 1]]];
  function coverHTML(frames) {
    if (!frames.length) return '';
    var months = {}, periods = {}, anySound = false;
    frames.forEach(function (f) {
      var d = new Date((f.at + 8 * 3600) * 1000), h = d.getUTCHours();
      months[d.getUTCMonth()] = true;
      if (!f.audio) return;
      anySound = true;
      PERIODS.forEach(function (x, i) { if ((h >= x[1] && h < x[2]) || (h + 24 >= x[1] && h + 24 < x[2])) periods[i] = true; });
    });
    var gap = PERIODS.filter(function (x, i) { return !periods[i]; })[0];
    var season = SEASONS.filter(function (x) { return !x[1].some(function (m) { return months[m]; }); })[0];
    var hint = !anySound ? '這裡還沒有人聽過' : gap ? '這裡還沒有人在' + gap[0] + '聽過' : season ? '這裡還缺' + season[0] : '';
    var cell = '';
    for (var m = 0; m < 12; m++) cell += '<span class="tm-mon' + (months[m] ? ' is-on' : '') + '">' + (m + 1) + '</span>';
    return '<div class="tm-cover"><div class="tm-mons" role="img" aria-label="有紀錄的月份">' + cell + '</div><div class="tm-pers">' + PERIODS.map(function (x, i) {
      return '<span class="tm-per' + (periods[i] ? ' is-on' : '') + '">' + x[0] + '</span>';
    }).join('') + '</div>' + (hint ? '<p class="tm-hint">' + esc(hint) + '</p>' : '') + '</div>';
  }

  /* ---------- 提醒回來：三個月後；iPhone 開 .ics，其他開 Google 日曆（App 會交給系統） ---------- */
  function remindHTML(p) {
    if (p.lat == null) return '';
    var href, d = new Date(Date.now() + 91 * 86400000), e = new Date(d.getTime() + 86400000);
    var ymd = function (x) { return x.toISOString().slice(0, 10).replace(/-/g, ''); };
    if (/iPhone|iPad|iPod/.test(navigator.userAgent)) href = '/api/places/remind.ics?lat=' + p.lat + '&lon=' + p.lon;
    else href = 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent('回到' + nameOf(p) + '記錄') + '&dates=' + ymd(d) + '/' + ymd(e)
      + '&details=' + encodeURIComponent(location.origin + '/time/@' + p.lat + ',' + p.lon);
    return '<a class="btn btn--secondary" href="' + esc(href) + '" target="_blank" rel="noopener"><span class="i i-clock"></span>提醒我回來</a>';
  }

  /* 過去：純地圖（懶載入 Leaflet），只列那裡有的年份；同一個十年只留一張，最多 PAST_MAX 張。 */
  function buildPast(mine) {
    var p = mine.p;
    if (!window.RiverEyeMap || p.lat == null) return;
    RiverEyeMap.create(mine.el.querySelector('.tm-map'), { view: { lat: p.lat, lon: p.lon, z: 15 }, remember: false, bare: true, base: 'photo' }).then(function (ctrl) {
      if (S !== mine) { ctrl.destroy(); return; }
      mine.ctrl = ctrl;
      if (window.L) L.circleMarker([p.lat, p.lon], { radius: 7, color: '#fff', weight: 3, fillColor: '#e4572e', fillOpacity: 1 }).addTo(ctrl.map);
      return ctrl.yearsAt([p.lat, p.lon]).then(function (list) {
        if (S !== mine || !list.length) return;
        var sorted = list.slice().sort(function (a, b) { return a.year - b.year; }), used = {};
        var want = sorted.length <= PAST_MAX ? sorted : [0, 1 / 3, 2 / 3, 1].map(function (r) { return sorted[Math.round(r * (sorted.length - 1))]; });
        mine.past = want.filter(function (e) { var d = Math.floor(e.year / 10); if (used[d]) return false; used[d] = true; return true; });
        var seg = mine.el.querySelector('.tm-seg.is-past');
        seg.querySelector('.tm-items').innerHTML = mine.past.map(function (e, j) {
          return '<button type="button" class="tm-item is-year" data-p="' + j + '" aria-label="' + esc(e.name) + '"><span class="i i-terrain"></span><span>' + e.year + '</span></button>';
        }).join('');
        seg.hidden = false;
        if (mine.at >= 0) mark('[data-i="' + mine.at + '"]'); // 過去長出來之後，目前這一格還要在畫面裡
      });
    }, noop).catch(noop);
  }

  /* ---------- 舞台：選一格 ---------- */
  function swap(src) {
    var next = S.imgs[1 - S.on], cur = S.imgs[S.on], mine = S;
    next.onload = function () {
      if (S !== mine) return;
      next.classList.add('is-on');
      cur.classList.remove('is-on');
      S.on = S.imgs.indexOf(next);
    };
    next.src = src;
  }
  function mark(sel) {
    var axis = S.el.querySelector('.tm-axis');
    axis.querySelectorAll('.is-cur').forEach(function (b) { b.classList.remove('is-cur'); });
    var b = sel && axis.querySelector(sel);
    if (!b) return;
    b.classList.add('is-cur');
    var r = b.getBoundingClientRect();
    axis.scrollTo({ left: axis.scrollLeft + r.left - axis.getBoundingClientRect().left - (axis.clientWidth - r.width) / 2, behavior: calm ? 'auto' : 'smooth' }); // 不用 scrollIntoView：會連頁面一起捲
  }
  function soundNames(f, src) {
    return (f.species || []).filter(function (s) { return s.src === src; }).map(function (s) { return (s.zh || s.sci) + (s.tier === 'maybe' ? '（可能）' : ''); });
  }
  function noteHTML(f, prev) {
    var html = '', heard = soundNames(f, 'sound'), before = prev ? soundNames(prev, 'sound') : [], seenNames = soundNames(f, 'photo');
    if (heard.length || f.audio) html += '<p><b>這次聽到</b>' + (heard.length ? esc(heard.join('、')) : '沒有認出物種') + '</p>';
    if (before.length) html += '<p><b>上次（' + esc(day(prev.at)) + '）聽到</b>' + esc(before.join('、')) + '</p>';
    if (seenNames.length) html += '<p><b>相片裡可能是</b>' + esc(seenNames.join('、').replace(/（可能）/g, '')) + '</p>';
    if (f.capsule) html += '<blockquote class="tm-letter"><b>給未來的話</b>' + esc(f.capsule) + '</blockquote>';
    return html + '<button type="button" class="btn--link" data-tm="open">看這則紀錄</button>';
  }
  function compareOff() {
    S.cmp = false;
    S.el.querySelector('.tm-cmp').innerHTML = '';
    S.stage.classList.remove('is-cmp');
  }
  function pick(i) {
    var f = S.frames[i];
    if (!f) return;
    compareOff();
    S.at = i;
    S.stage.classList.remove('is-map');
    swap(thumb(f.id, true));
    S.el.querySelector('.tm-date').textContent = day(f.at) + ' ' + clock(f.at);
    S.el.querySelector('.tm-sp').textContent = soundNames(f, 'sound').slice(0, 3).join('、');
    var prev = S.frames[i - 1];
    S.el.querySelector('.tm-note').innerHTML = noteHTML(f, prev);
    S.el.querySelector('.tm-cmp-btn').hidden = !(f.photo && S.frames.slice(0, i).some(function (x) { return x.photo; }));
    mark('[data-i="' + i + '"]');
    var after = S.frames[i + 1]; // 下一張先載好，淡入才順
    if (after) new Image().src = thumb(after.id, true);
  }
  function pickPast(j) {
    var e = S.past[j], mine = S;
    if (!e || !S.ctrl) return Promise.resolve();
    compareOff();
    S.stage.classList.add('is-map');
    S.el.querySelector('.tm-date').textContent = e.name;
    S.el.querySelector('.tm-sp').textContent = '';
    S.el.querySelector('.tm-cmp-btn').hidden = true;
    S.el.querySelector('.tm-note').innerHTML = '<button type="button" class="btn--link" data-tm="years">到地圖上看時光機</button>';
    mark('[data-p="' + j + '"]');
    return S.ctrl.base(e.id).catch(noop).then(function () { return mine; });
  }
  function compare() {
    if (S.cmp) { compareOff(); return; }
    var f = S.frames[S.at], then = S.frames.slice(0, S.at).filter(function (x) { return x.photo; }).pop();
    if (!f || !then) return;
    var ph = function (id, cls) { return '<img class="' + cls + '" src="/api/reports/' + encodeURIComponent(id) + '/photo" alt="">'; };
    S.cmp = true;
    S.stage.classList.add('is-cmp');
    S.el.querySelector('.tm-cmp').innerHTML = '<figure class="r-compare" data-compare><div class="r-cmp">' + ph(then.id, 'r-cmp-a') + ph(f.id, 'r-cmp-b')
      + '<span class="r-cmp-label is-a">' + esc(day(then.at)) + '</span><span class="r-cmp-label is-b">' + esc(day(f.at)) + '</span>'
      + '<span class="r-cmp-line" aria-hidden="true"></span><button type="button" class="r-cmp-handle" role="slider" aria-label="拖曳比較" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"></button></div></figure>';
  }

  /* ---------- 聲音：兩個 Audio 接 WebAudio 增益，換格時交叉淡入（iOS 不能改 Audio.volume） ---------- */
  var snd = { ctx: null, els: [], gains: [], cur: 0 };
  function soundInit() { // 要在使用者按下的那一刻叫
    if (!snd.els.length) {
      snd.els = [new Audio(), new Audio()];
      snd.els.forEach(function (a) { a.preload = 'auto'; });
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) try {
        snd.ctx = new AC();
        snd.els.forEach(function (a) {
          var g = snd.ctx.createGain();
          g.gain.value = 0;
          snd.ctx.createMediaElementSource(a).connect(g);
          g.connect(snd.ctx.destination);
          snd.gains.push(g);
        });
      } catch (_) { snd.ctx = null; snd.gains = []; }
    }
    if (snd.ctx && snd.ctx.state === 'suspended') snd.ctx.resume().catch(noop);
  }
  function fade(i, to) {
    var g = snd.gains[i];
    if (!g) { snd.els[i].volume = to; return; }
    var t = snd.ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(to, t + (calm ? 0.01 : 0.5));
  }
  function soundPlay(f) {
    var next = 1 - snd.cur, a = snd.els[next], old = snd.cur, t0 = 0;
    var first = (f.species || []).filter(function (s) { return s.src === 'sound'; })[0];
    if (first) t0 = Math.max(0, Math.min(+first.t0 || 0, f.audio - CLIP));
    fade(old, 0);
    setTimeout(function () { if (snd.cur !== old) snd.els[old].pause(); }, 600);
    a.src = '/api/reports/' + encodeURIComponent(f.id) + '/audio';
    a.onloadedmetadata = function () { a.currentTime = t0; };
    a.play().catch(noop);
    fade(next, 1);
    snd.cur = next;
  }
  function soundStop() {
    snd.els.forEach(function (a, i) { fade(i, 0); a.pause(); });
  }

  /* ---------- 回放 ---------- */
  function sample(list, max) { // 均勻抽樣，首尾一定留
    if (list.length <= max) return list;
    var out = [];
    for (var i = 0; i < max; i++) out.push(list[Math.round(i * (list.length - 1) / (max - 1))]);
    return out;
  }
  function playState(on) {
    S.playing = on;
    var b = S.el.querySelector('.tm-play');
    b.querySelector('.i').className = 'i i-' + (on ? 'pause' : 'play');
    b.lastChild.textContent = on ? '停止' : '回放';
    S.stage.classList.toggle('is-playing', on);
  }
  function stop() {
    if (!S || !S.playing) return;
    S.run++;
    clearTimeout(S.timer);
    soundStop();
    playState(false);
  }
  function play() {
    if (S.playing) { stop(); return; }
    soundInit();
    playState(true);
    var mine = ++S.run, me = S;
    var plan = S.past.map(function (e, j) { return { past: j }; }).concat(sample(S.frames.map(function (f, i) { return { frame: i }; }), PLAY_MAX));
    var k = 0;
    (function step() {
      if (S !== me || mine !== S.run) return;
      if (k >= plan.length) { soundStop(); playState(false); return; }
      var it = plan[k++];
      if (it.past != null) {
        var hold = new Promise(function (r) { setTimeout(r, 2500); }); // 圖磚太慢就不等
        Promise.race([pickPast(it.past), hold]).then(function () {
          if (S !== me || mine !== S.run) return;
          S.timer = setTimeout(step, 1700);
        });
        return;
      }
      var f = S.frames[it.frame];
      pick(it.frame);
      if (f.audio) soundPlay(f);
      else if (snd.els.length) fade(snd.cur, 0);
      S.timer = setTimeout(step, f.audio ? Math.max(2500, Math.min(CLIP, f.audio) * 1000) : 2800);
    })();
  }

  /* ---------- 15 秒直式影片：給社群分享。App（WebView）分享不了檔案，不顯示 ---------- */
  function canVideo(frames) {
    return frames.length >= 2 && Boolean(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream) && !/RiverEyeApp\//.test(navigator.userAgent);
  }
  function loadImg(src) {
    return new Promise(function (done) { var i = new Image(); i.onload = function () { done(i); }; i.onerror = function () { done(null); }; i.src = src; });
  }
  function cover(g, img, W, H, zoom, alpha) { // 填滿畫面、置中裁切
    if (!img) return;
    var r = Math.max(W / img.naturalWidth, H / img.naturalHeight) * zoom, w = img.naturalWidth * r, h = img.naturalHeight * r;
    g.globalAlpha = alpha;
    g.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
    g.globalAlpha = 1;
  }
  function paintVideo(g, W, H, list, imgs, i, k, name) {
    g.fillStyle = '#0a0e1a';
    g.fillRect(0, 0, W, H);
    if (i > 0) cover(g, imgs[i - 1], W, H, calm ? 1 : 1.06, 1);
    cover(g, imgs[i], W, H, calm ? 1 : 1 + k * 0.06, Math.min(1, k * 4));
    var top = g.createLinearGradient(0, 0, 0, 360), bot = g.createLinearGradient(0, H - 520, 0, H);
    top.addColorStop(0, 'rgba(3,22,33,.72)'); top.addColorStop(1, 'rgba(3,22,33,0)');
    bot.addColorStop(0, 'rgba(3,22,33,0)'); bot.addColorStop(1, 'rgba(3,22,33,.82)');
    g.fillStyle = top; g.fillRect(0, 0, W, 360);
    g.fillStyle = bot; g.fillRect(0, H - 520, W, 520);
    g.fillStyle = '#fff';
    g.textBaseline = 'alphabetic';
    g.font = '700 38px sans-serif';
    g.fillText('聽見河唱', 48, 92);
    var f = list[i], sp = soundNames(f, 'sound').slice(0, 2).join('、');
    g.font = '800 68px sans-serif';
    g.fillText(name, 48, H - 210, W - 96);
    g.font = '700 44px sans-serif';
    g.fillText(day(f.at), 48, H - 140, W - 96);
    if (sp) { g.font = '700 40px sans-serif'; g.fillText('聽到 ' + sp, 48, H - 80, W - 96); }
  }
  function makeVideo() {
    var me = S, name = nameOf(S.p), btn = S.el.querySelector('[data-tm="video"]'), box = S.el.querySelector('.tm-video');
    stop();
    soundInit();
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    box.hidden = true;
    var list = sample(S.frames, 6), W = 720, H = 1280, LEN = 15000;
    Promise.all(list.map(function (f) { return loadImg(thumb(f.id, true)); })).then(function (imgs) {
      if (S !== me) return;
      var c = document.createElement('canvas');
      c.width = W; c.height = H;
      var g = c.getContext('2d'), stream = c.captureStream(30);
      var dest = snd.ctx ? snd.ctx.createMediaStreamDestination() : null;
      if (dest) { snd.gains.forEach(function (x) { x.connect(dest); }); dest.stream.getAudioTracks().forEach(function (t) { stream.addTrack(t); }); }
      var type = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].filter(function (t) { return MediaRecorder.isTypeSupported(t); })[0];
      var rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 2500000 } : {}), chunks = [];
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = function () {
        if (dest) snd.gains.forEach(function (x) { x.disconnect(dest); });
        stream.getTracks().forEach(function (t) { t.stop(); });
        if (S !== me) return;
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        videoDone(new Blob(chunks, { type: rec.mimeType || type || 'video/webm' }), name);
      };
      rec.start(500);
      var t0 = performance.now(), slot = LEN / list.length, cur = -1;
      (function draw() {
        var t = performance.now() - t0, i = Math.min(list.length - 1, Math.floor(t / slot));
        if (S !== me || t >= LEN) { soundStop(); if (rec.state !== 'inactive') rec.stop(); return; }
        if (i !== cur) {
          cur = i;
          if (list[i].audio) soundPlay(list[i]);
          else if (snd.els.length) fade(snd.cur, 0);
        }
        paintVideo(g, W, H, list, imgs, i, t % slot / slot, name);
        requestAnimationFrame(draw);
      })();
    });
  }
  /* 分享要在使用者按下的當下呼叫：做好後再按一次（錄影要 15 秒，那一下的權限早就過了）。 */
  function videoDone(blob, name) {
    var box = S.el.querySelector('.tm-video'), ext = /mp4/.test(blob.type) ? 'mp4' : 'webm', url = URL.createObjectURL(blob);
    var file = new File([blob], name + '-聽見河唱.' + ext, { type: blob.type });
    if (S.videoURL) URL.revokeObjectURL(S.videoURL);
    S.videoURL = url;
    S.videoFile = file;
    var share = navigator.canShare && navigator.canShare({ files: [file] });
    box.innerHTML = '<video src="' + url + '" controls playsinline></video><div class="tm-video-acts">'
      + (share ? '<button type="button" class="btn btn--primary btn--small" data-tm="vshare"><span class="i i-share"></span>分享影片</button>' : '')
      + '<a class="btn btn--secondary btn--small" href="' + url + '" download="' + esc(file.name) + '">存到手機</a></div>';
    box.hidden = false;
  }

  /* ---------- 單則紀錄的 15 秒直式影片（紀錄詳情的「做成影片」）：相片一張張換（沒有相片就是聲譜，播放線跟著走），
   * 錄音從聽到第一種的前一秒開始，物種在聽到的那一秒浮現。App（WebView）分享不了檔案，不顯示。 */
  function canClip(d) {
    return Boolean(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream) && !/RiverEyeApp\//.test(navigator.userAgent)
      && Boolean((d.photos || []).length || (d.audio && !d.audio.private));
  }
  function clip(d, btn, box, title) { // 要在按下的那一刻叫（AudioContext 要手勢）
    var photos = (d.photos || []).slice(0, 4), secs = d.audio && !d.audio.private ? +d.audio.secs || 0 : 0;
    var AC = window.AudioContext || window.webkitAudioContext, ctx = null, au = null, dest = null;
    if (secs > 0 && AC) try {
      ctx = new AC();
      au = new Audio();
      au.preload = 'auto';
      au.src = '/api/reports/' + encodeURIComponent(d.id) + '/audio';
      var node = ctx.createMediaElementSource(au);
      dest = ctx.createMediaStreamDestination();
      node.connect(dest);
      node.connect(ctx.destination);
    } catch (_) { ctx = au = dest = null; secs = 0; }
    var sp = (d.species || []).filter(function (s) { return s.tier !== 'rejected'; });
    var heardSp = sp.filter(function (s) { return s.src === 'sound' && s.t0 != null; }).sort(function (a, b) { return a.t0 - b.t0; });
    var start = heardSp.length ? Math.max(0, heardSp[0].t0 - 1) : 0;
    if (secs) start = Math.max(0, Math.min(start, secs - 15));
    var LEN = secs ? Math.max(6, Math.min(15, secs - start)) * 1000 : Math.max(6, Math.min(12, photos.length * 3)) * 1000, W = 720, H = 1280;
    var seen = sp.filter(function (s) { return s.src !== 'sound'; }).map(function (s) { return s.zh || s.sci; }).slice(0, 2);
    var when = d.taken_at > 0 ? day(d.taken_at) : '';
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    box.hidden = true;
    var alive = function () { var dl = box.closest('dialog'); return box.isConnected && (!dl || dl.open); }; // 紀錄詳情關了就停（聲音也停）
    var srcs = photos.length ? photos.map(function (p) { return '/api/photos/' + encodeURIComponent(p.id) + '/blob'; }) : ['/api/reports/' + encodeURIComponent(d.id) + '/thumb'];
    var ready = au ? new Promise(function (ok) { // 錄音載好、跳到開始的地方才開始錄（4 秒還沒好就不等聲音）
      var t = setTimeout(function () { au = null; ok(); }, 4000);
      au.onloadedmetadata = function () { if (start > 0) au.currentTime = start; else { clearTimeout(t); ok(); } };
      au.onseeked = function () { clearTimeout(t); ok(); };
      au.onerror = function () { clearTimeout(t); au = null; ok(); };
      au.load();
    }) : Promise.resolve();
    function done(blob) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      if (ctx) ctx.close().catch(noop);
      if (!blob) return;
      var ext = /mp4/.test(blob.type) ? 'mp4' : 'webm', url = URL.createObjectURL(blob), file = new File([blob], (title || '聽見河唱') + '-聽見河唱.' + ext, { type: blob.type });
      if (box.__url) URL.revokeObjectURL(box.__url);
      box.__url = url;
      box.__file = file;
      var share = navigator.canShare && navigator.canShare({ files: [file] });
      box.innerHTML = '<video src="' + url + '" controls playsinline></video><div class="tm-video-acts">'
        + (share ? '<button type="button" class="btn btn--primary btn--small" data-clip-share><span class="i i-share"></span>分享影片</button>' : '')
        + '<a class="btn btn--secondary btn--small" href="' + url + '" download="' + esc(file.name) + '">存到手機</a></div>';
      box.hidden = false;
      box.onclick = function (e) { if (e.target.closest('[data-clip-share]')) navigator.share({ files: [box.__file], title: (title || '') + '｜聽見河唱' }).catch(noop); };
    }
    Promise.all([Promise.all(srcs.map(loadImg)), ready]).then(function (got) {
      var imgs = got[0], c = document.createElement('canvas');
      if (!alive()) { done(null); return; }
      c.width = W; c.height = H;
      var g = c.getContext('2d'), stream = c.captureStream(30);
      if (au && dest) dest.stream.getAudioTracks().forEach(function (t) { stream.addTrack(t); });
      var type = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].filter(function (t) { return MediaRecorder.isTypeSupported(t); })[0];
      var rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 2500000 } : {}), chunks = [];
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        done(alive() ? new Blob(chunks, { type: rec.mimeType || type || 'video/webm' }) : null);
      };
      if (au) au.play().catch(noop);
      rec.start(500);
      var t0 = performance.now();
      (function draw() {
        var t = performance.now() - t0;
        if (t >= LEN || !alive()) { if (au) au.pause(); if (rec.state !== 'inactive') rec.stop(); return; }
        paintClip(g, W, H, imgs, t, LEN, start, secs, heardSp, seen, title, when, Boolean(photos.length));
        requestAnimationFrame(draw);
      })();
    }).catch(function () { done(null); });
  }
  function paintClip(g, W, H, imgs, t, LEN, start, secs, heardSp, seen, title, when, isPhoto) {
    g.fillStyle = '#0a0e1a';
    g.fillRect(0, 0, W, H);
    if (isPhoto) {
      var slot = LEN / imgs.length, i = Math.min(imgs.length - 1, Math.floor(t / slot)), k = t % slot / slot;
      if (i > 0) cover(g, imgs[i - 1], W, H, calm ? 1 : 1.06, 1);
      cover(g, imgs[i], W, H, calm ? 1 : 1 + k * 0.06, i ? Math.min(1, k * 4) : 1);
    } else if (imgs[0]) { // 聲譜：放在中間，播放線跟著錄音走
      var im = imgs[0], w = W - 64, h = Math.min(H * 0.42, w * im.naturalHeight / im.naturalWidth), y = (H - h) / 2 - 40;
      g.drawImage(im, 32, y, w, h);
      if (secs) {
        var x = 32 + w * Math.min(1, (start + t / 1000) / secs);
        g.fillStyle = 'rgba(255,255,255,.9)';
        g.fillRect(x - 2, y - 12, 4, h + 24);
      }
    }
    var top = g.createLinearGradient(0, 0, 0, 360), bot = g.createLinearGradient(0, H - 560, 0, H);
    top.addColorStop(0, 'rgba(3,22,33,.72)'); top.addColorStop(1, 'rgba(3,22,33,0)');
    bot.addColorStop(0, 'rgba(3,22,33,0)'); bot.addColorStop(1, 'rgba(3,22,33,.85)');
    g.fillStyle = top; g.fillRect(0, 0, W, 360);
    g.fillStyle = bot; g.fillRect(0, H - 560, W, 560);
    g.fillStyle = '#fff';
    g.textBaseline = 'alphabetic';
    g.font = '700 38px sans-serif';
    g.fillText('聽見河唱', 48, 92);
    g.font = '800 64px sans-serif';
    g.fillText(title || '', 48, H - 230, W - 96);
    g.font = '700 42px sans-serif';
    if (when) g.fillText(when, 48, H - 160, W - 96);
    var now = start + t / 1000, names = heardSp.filter(function (s) { return s.t0 <= now; }).map(function (s) { return s.zh || s.sci; }).slice(0, 3);
    g.font = '700 40px sans-serif';
    if (names.length) g.fillText('聽到 ' + names.join('、'), 48, H - 92, W - 96);
    else if (seen.length) g.fillText('可能是 ' + seen.join('、'), 48, H - 92, W - 96);
  }

  /* ---------- 送出紀錄之後：這裡的第幾次、跟上次比；記錄過的地方自動追蹤 ---------- */
  function after(box, id, key, file, heard, noise) { // noise：這次錄音引擎聲佔的比例（手機上剛辨識完的；伺服器還沒算好）
    if (!box) return;
    if (box.__url) { URL.revokeObjectURL(box.__url); box.__url = ''; }
    box.hidden = true;
    var h = headers();
    if (key) h['X-Report-Key'] = key;
    fetch('/api/places/' + encodeURIComponent(id), { cache: 'no-store', headers: h }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d) return;
      var frames = (d.frames || []).filter(function (f) { return f.photo || f.audio; });
      var me = d.self || frames.filter(function (f) { return f.id === id; })[0];
      if (!me) return;
      var earlier = frames.filter(function (f) { return f.id !== id && f.at <= me.at; }), prev = earlier[earlier.length - 1], then = earlier.filter(function (f) { return f.photo; }).pop();
      var n = d.self ? d.n + 1 : d.n;
      follow({ id: d.id, n: n, frames: frames }, true);
      var nowNames = (heard && heard.length ? heard.map(function (s) { return s.zh || s.sci; }).filter(Boolean) : soundNames(me, 'sound')).slice(0, 4), beforeNames = prev ? soundNames(prev, 'sound').slice(0, 4) : [];
      var html = '<button type="button" class="after-x" data-after="x" aria-label="關閉"><span class="i i-x"></span></button><h2>' + (n > 1 ? '這裡的第 <span class="after-n">' + n + '</span> 次' : '這裡的第一筆紀錄') + '</h2>';
      if (me.photo && then) {
        var src = file ? (box.__url = URL.createObjectURL(file)) : '/api/reports/' + encodeURIComponent(id) + '/photo';
        html += '<figure class="r-compare" data-compare><div class="r-cmp" style="aspect-ratio:4 / 3"><img class="r-cmp-a" src="/api/reports/' + encodeURIComponent(then.id) + '/photo" alt=""><img class="r-cmp-b" src="' + esc(src) + '" alt="">'
          + '<span class="r-cmp-label is-a">' + esc(day(then.at)) + '</span><span class="r-cmp-label is-b">這次</span>'
          + '<span class="r-cmp-line" aria-hidden="true"></span><button type="button" class="r-cmp-handle" role="slider" aria-label="拖曳比較" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"></button></div></figure>';
      }
      if (nowNames.length) html += '<p><b>這次聽到</b>' + esc(nowNames.join('、')) + '</p>';
      if (beforeNames.length) html += '<p><b>上次（' + esc(day(prev.at)) + '）聽到</b>' + esc(beforeNames.join('、')) + '</p>';
      var eNow = noise != null ? noise : me.engine, ePrev = prev && prev.engine != null ? prev.engine : null, pc = function (x) { return Math.round(x * 100) + '%'; };
      if (me.audio && eNow != null && (eNow >= 0.05 || ePrev != null)) html += '<p><b>車聲</b>這次佔 ' + pc(eNow) + (ePrev != null ? '・上次 ' + pc(ePrev) : '') + '</p>'; // 只列數字，不說變多變少：一次錄音不是調查
      var at = d.lat != null ? '/time/@' + d.lat + ',' + d.lon : '/time';
      html += '<div class="after-acts"><a class="btn btn--primary btn--small" href="' + esc(at) + '"><span class="i i-history"></span>看這裡的時光</a>' + remindHTML(d).replace('btn btn--secondary', 'btn btn--secondary btn--small') + '</div>';
      box.innerHTML = html;
      box.hidden = false;
      if (window.RiverEyeRich) RiverEyeRich.bind(box);
      var M = window.RiverEyeMotion; // 送出後的卡片浮上來，「第幾次」像里程表捲出來
      if (M) {
        M.go(box, [{ opacity: 0, transform: 'translateY(24px) scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: M.T.slow, easing: M.E.out, key: 'rise' });
        M.stagger(box.children, { delay: 120, step: 50 });
        M.roll(box.querySelector('.after-n'), { delay: 200 });
      }
    }).catch(noop);
  }
  document.addEventListener('click', function (event) {
    var x = event.target.closest && event.target.closest('[data-after="x"]');
    if (!x) return;
    var box = x.closest('.after-sent');
    box.hidden = true;
    if (box.__url) { URL.revokeObjectURL(box.__url); box.__url = ''; }
  });

  /* ---------- 操作 ---------- */
  function act(what) {
    var p = S.p;
    if (what === 'play') { play(); return; }
    if (what === 'video') { makeVideo(); return; }
    if (what === 'vshare') { navigator.share({ files: [S.videoFile], title: nameOf(p) + '｜聽見河唱' }).catch(noop); return; }
    if (what === 'cmp') { stop(); compare(); return; }
    if (what === 'follow') {
      var on = !followOf(p), b = S.el.querySelector('.tm-follow');
      follow(p, on);
      b.setAttribute('aria-pressed', String(on));
      b.innerHTML = '<span class="i i-' + (on ? 'check' : 'plus') + '"></span>' + (on ? '追蹤中' : '追蹤這裡');
      return;
    }
    stop();
    if (what === 'record') { app().reportAt(p.lat, p.lon, p.n ? nameOf(p) : ''); return; }
    if (what === 'align') {
      var last = S.last; // 換畫面時 hide() 會清掉 S
      app().show('report', { push: true });
      if (window.RiverEyeReport) RiverEyeReport.align({ id: last.id, at: last.at, bearing: last.bearing });
      return;
    }
    if (what === 'ask') { app().ask({ ctx: { kind: 'place', lat: p.lat, lon: p.lon, label: nameOf(p) } }); return; }
    if (what === 'map') { app().mapGo({ at: [p.lat, p.lon, 17] }); return; }
    if (what === 'years') { app().mapGo({ at: [p.lat, p.lon, 15], open: 'years' }); return; }
    if (what === 'open' && S.frames[S.at]) { app().openReport(S.frames[S.at].id); return; }
    if (what === 'share') {
      var link = location.origin + '/time/' + p.id;
      if (navigator.share) { navigator.share({ title: nameOf(p) + '｜時光｜聽見河唱', url: link }).catch(noop); return; }
      if (navigator.clipboard) navigator.clipboard.writeText(link).then(function () { app().toast('已複製連結'); }, noop);
    }
  }
  document.addEventListener('click', function (event) {
    if (!S || !S.el.contains(event.target)) return;
    var b = event.target.closest('[data-tm]');
    if (b) { act(b.getAttribute('data-tm')); return; }
    var f = event.target.closest('[data-i]');
    if (f) { stop(); pick(Number(f.getAttribute('data-i'))); return; }
    var y = event.target.closest('[data-p]');
    if (y) { stop(); pickPast(Number(y.getAttribute('data-p'))); }
  });
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); });

  function hide() {
    stop();
    seq++;
    if (S && S.ctrl) S.ctrl.destroy();
    if (S && S.videoURL) URL.revokeObjectURL(S.videoURL);
    S = null;
  }
  function show(el, path) {
    hide();
    var mine = ++seq;
    if (path === '/time' || path === '/time/') showList(el, mine);
    else showPlace(el, path, mine);
  }

  /* ---------- 走到時光點附近（在原本的地方 100 公尺內主動提醒）：跳出那個地方的彈窗 ----------
   * 網址加 ?near（&at=地方編號）不用在現場就跳出來看。
   * 不為這個跳出權限詢問：定位早就允許了才看（RiverEyePerm.geoOK）。位置只在手機上比對：下載全部地方的座標（/api/places?pins=1，留 6 小時），不送到伺服器。
   * 打開與回到前景時看一次；最近的地方在 1 公里內就每分鐘再看（走過去的路上），最多 20 次。
   * 不問：誤差超過 60 公尺、在車上（每秒 6 公尺以上）、正在看那個地方、不在首頁／地圖／時光／河川名片（記錄、問問河、讀故事時不打擾）、開場或教學中；
   * 同一個地方 12 小時內只問一次，說「不用」「不是這裡」之後隔 7 天、30 天，第三次就不再問；整站 20 分鐘最多問一次；12 小時內在那附近記錄過也不問。
   * 幾個都在 100 公尺內：追蹤的優先，再來是記錄過最多次的，再來是近的。
   * 記錄一律用那個地方的座標（「是」就是說我在這裡：接在同一條時間軸，不被定位的誤差分成兩個地方）。 */
  var NEAR = 'rivereye-near', PINS = 'rivereye-pins', NEAR_M = 100, NEAR_ACC = 60, NEAR_FAR = 1000, HOUR = 3600e3;
  var NO_WAIT = [12 * HOUR, 7 * 24 * HOUR, 30 * 24 * HOUR]; // 說過幾次「不用」→ 隔多久再問
  var nearT = 0, nearN = 0, nearAt = 0, nearRun = false;
  function store(key, v) {
    if (arguments.length < 2) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; } }
    try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) {}
  }
  function meters(a, b, c, d) { var k = Math.PI / 180, x = (d - b) * k * Math.cos((a + c) / 2 * k), y = (c - a) * k; return Math.sqrt(x * x + y * y) * 6371000; }
  function ago(s) {
    var d = Math.floor((Date.now() / 1000 - s) / 86400);
    return d < 1 ? '今天' : d < 2 ? '昨天' : ' ' + (d < 14 ? d + ' 天前' : d < 60 ? Math.round(d / 7) + ' 週前' : d < 730 ? Math.round(d / 30) + ' 個月前' : Math.round(d / 365) + ' 年前');
  }
  function who() { var a = window.RiverEyeAuth && RiverEyeAuth.read(); return a && a.token ? String(a.id) : ''; } // 示範帳號看到的地方不一樣
  function pins() {
    var c = store(PINS), mine = c && c.who === who() ? c.items || [] : [];
    if (c && c.who === who() && (Date.now() - c.at < 6 * HOUR || navigator.onLine === false)) return Promise.resolve(mine);
    return json('/api/places?pins=1').then(function (d) {
      store(PINS, { at: Date.now(), who: who(), items: d.items || [] });
      return d.items || [];
    }, function () { return mine; });
  }
  function nearOK() {
    var v = app() && app().view ? app().view() : '', root = document.documentElement;
    return !document.hidden && !root.classList.contains('has-splash') && !document.querySelector('.guide') && !(pop && pop.open) && /^(home|map|time|river)$/.test(v);
  }
  function nearSoon(ms) { clearTimeout(nearT); nearT = setTimeout(nearCheck, ms); }
  function nearCheck() {
    if (nearRun || document.hidden || !window.RiverEyePerm || !RiverEyePerm.geoOK) return;
    if (!nearOK()) { if (nearN++ < 20) nearSoon(60000); return; }
    nearRun = true;
    nearAt = Date.now();
    RiverEyePerm.geoOK().then(function (ok) {
      return ok ? Promise.all([RiverEyePerm.where({ timeout: 15000, maxAge: 30000 }), pins()]) : null;
    }).then(function (r) {
      if (!r) return;
      var c = r[0].coords, log = store(NEAR) || {}, seen = log.p || {}, now = Date.now(), far = Infinity, best = null, key = null;
      var been = (log.rec || []).filter(function (x) { return now - x[2] < 12 * HOUR; }), followed = follows().map(function (e) { return e.id; });
      r[1].forEach(function (p) {
        var d = meters(c.latitude, c.longitude, p.lat, p.lon), e = seen[p.id];
        far = Math.min(far, d);
        if (d > NEAR_M || (e && now - e[0] < (NO_WAIT[e[1]] || Infinity)) || (S && S.p.id === p.id)) return;
        if (been.some(function (x) { return meters(x[0], x[1], p.lat, p.lon) < NEAR_M + 40; })) return;
        var k = [followed.indexOf(p.id) >= 0 ? 1 : 0, p.n, -d];
        for (var i = 0; key && i < 3 && k[i] === key[i]; i++);
        if (!key || (i < 3 && k[i] > key[i])) { best = p; key = k; best.dist = d; }
      });
      if (best && c.accuracy <= NEAR_ACC && !(c.speed > 6) && now - (log.at || 0) >= 20 * 60000) nearAsk(best);
      else if (far < NEAR_FAR && nearN++ < 20) nearSoon(60000);
    }).catch(noop).then(function () { nearRun = false; });
  }
  function nearMark(p, no) { // 問過了（no：說了「不用」）
    var log = store(NEAR) || {}, now = Date.now(), e;
    log.p = log.p || {};
    e = log.p[p.id] || [0, 0];
    log.p[p.id] = [now, no == null ? e[1] : no ? e[1] + 1 : 0];
    if (no == null) log.at = now;
    var ids = Object.keys(log.p);
    if (ids.length > 200) ids.sort(function (a, b) { return log.p[a][0] - log.p[b][0]; }).slice(0, ids.length - 200).forEach(function (k) { delete log.p[k]; });
    store(NEAR, log);
  }
  function nearAsk(p, preview) { // preview：預覽（不用在現場），不記問過
    if (!nearOK()) return;
    if (!preview) nearMark(p);
    nearPop(p, preview);
  }

  /* ---------- 時光點的彈窗（pop） ----------
   * 上半是照片：從最早到最新一張張淡入（不出聲的回放），秧仔站在照片的下緣說話；下半是名字、次數、時間軸（最後一格是「今天」）、
   * 現在這個時段或季節這裡還沒有人記錄過（不是積分：就是缺的那一格）、上次聽到什麼，然後是聽、拍（有舊相片可以對準上一張）與看時光、追蹤、不是這裡。
   * 佔一筆瀏覽紀錄（返回鍵關掉）。聽、拍、看時光：把那筆紀錄直接換成目的地再換畫面，全部在按下的那一刻同步做（麥克風與相機要手勢）；
   * 聽與拍交給 report.js 在 document 上的 data-listen、data-pick（同一次點擊接著跑）。 */
  var pop = null, popP = null, popF = [], popSeq = 0, popT = 0, popWait = false;
  function popBuild() {
    pop = document.createElement('dialog');
    pop.className = 'np';
    pop.setAttribute('aria-labelledby', 'npTitle');
    pop.tabIndex = -1; // 自己跳出來的：焦點放在彈窗本身（showModal 之後），不在關閉鈕上亮一圈
    document.body.appendChild(pop);
    pop.addEventListener('close', function () {
      clearTimeout(popT);
      popSeq++;
      if (window.RiverEyeMascot) RiverEyeMascot.pop(null);
      if (history.state && history.state.nearPop) { popWait = true; history.back(); } // 關閉鈕、Esc、點背景、不是這裡：退回它那筆紀錄
    });
    pop.addEventListener('click', popAct);
  }
  function popGo(url) { history.replaceState(null, '', url); pop.close(); } // 換到別的畫面：彈窗那筆紀錄直接換成目的地
  function popAct(event) {
    if (event.target === pop) { pop.close(); return; } // 點背景
    var b = event.target.closest('[data-np]'), p = popP, what = b && b.getAttribute('data-np');
    if (!b) return;
    if (what === 'x') { pop.close(); return; }
    if (what === 'no') { if (!pop.__preview) nearMark(p, true); pop.close(); return; }
    if (what === 'follow') {
      var on = !followOf({ id: p.id, frames: popF });
      follow({ id: p.id, n: p.n, frames: popF }, on);
      b.setAttribute('aria-pressed', String(on));
      b.innerHTML = '<span class="i i-' + (on ? 'check' : 'plus') + '"></span>' + (on ? '追蹤中' : '追蹤這裡');
      return;
    }
    if (!pop.__preview) nearMark(p, false);
    if (what === 'time') { popGo('/time/' + p.id); app().show('time', { push: true, path: '/time/' + p.id }); return; }
    var last = popF.filter(function (f) { return f.photo; }).pop();
    popGo('/report');
    app().reportAt(p.lat, p.lon, p.name || '');
    if (what === 'align' && last && window.RiverEyeReport) RiverEyeReport.align({ id: last.id, at: last.at, bearing: last.bearing });
  }
  function nearPop(p, preview) {
    if (!pop) popBuild();
    var mine = ++popSeq, followed = Boolean(followOf({ id: p.id, frames: [] }));
    popP = p;
    popF = [];
    pop.__preview = Boolean(preview);
    pop.innerHTML = '<div class="np-hero"><div class="np-stage"><img class="np-img is-on" alt=""' + (p.cover ? ' src="' + thumb(p.cover, true) + '"' : '') + '><img class="np-img" alt=""></div>'
      + '<span class="np-date"></span><button type="button" class="np-x" data-np="x" aria-label="關閉"><span class="i i-x"></span></button><span class="np-perch"></span></div>'
      + '<div class="np-body"><p class="np-kick"><span class="i i-history"></span>你在時光點附近' + (p.dist != null ? '<span>約 ' + Math.max(10, Math.round(p.dist / 10) * 10) + ' 公尺</span>' : '') + '</p>'
      + '<h2 class="np-title" id="npTitle">' + esc(p.name || '這裡') + '</h2>'
      + '<p class="np-sub">記錄過 <b class="np-n">' + p.n + '</b> 次・上次' + esc(ago(p.last)) + '</p>'
      + '<div class="np-axis"><button type="button" class="np-today" data-np="record" aria-label="記錄今天"><span><span class="i i-plus"></span></span>今天</button></div>'
      + '<p class="np-hook" hidden></p><p class="np-heard" hidden></p>'
      + '<div class="np-acts"><div class="np-act"><button type="button" class="np-shot" data-np="listen" data-listen><span class="np-ring"><span class="i i-listen"></span></span><span>聽</span></button></div>'
      + '<div class="np-act"><button type="button" class="np-shot" data-np="shoot" data-pick="camera"><span class="np-ring"><span class="i i-camera"></span></span><span>拍</span></button>'
      + '<button type="button" class="np-link" data-np="align" hidden><span class="i i-compare"></span>對準上一張</button></div></div>'
      + '<div class="np-more"><button type="button" data-np="time"><span class="i i-play"></span>看時光</button>'
      + '<button type="button" data-np="follow" aria-pressed="' + followed + '"><span class="i i-' + (followed ? 'check' : 'plus') + '"></span>' + (followed ? '追蹤中' : '追蹤這裡') + '</button>'
      + '<button type="button" data-np="no"><span class="i i-x"></span>不是這裡</button></div></div>';
    pop.showModal();
    pop.focus({ preventScroll: true });
    history.pushState({ nearPop: true }, '');
    var M = window.RiverEyeMotion;
    if (M) M.stagger(pop.querySelectorAll('.np-body > *'), { delay: 140, step: 40 });
    (function perch(n) { // 秧仔跳上照片的下緣（還沒載入、正在被抓著就等一下）
      if (mine !== popSeq || !pop.open || document.documentElement.classList.contains('yz-off')) return;
      if (!(window.RiverEyeMascot && RiverEyeMascot.pop && RiverEyeMascot.pop(pop)) && n < 8) setTimeout(function () { perch(n + 1); }, 600);
    })(0);
    json('/api/places/' + encodeURIComponent(p.id)).then(function (d) { if (mine === popSeq && pop.open) popFill(d, mine); }).catch(noop);
  }
  function popFill(d, mine) {
    var frames = (d.frames || []).filter(function (f) { return f.photo || f.audio; }), q = function (s) { return pop.querySelector(s); };
    if (!frames.length) return;
    popF = frames;
    popP.n = d.n;
    q('.np-sub').innerHTML = '記錄過 <b class="np-n">' + d.n + '</b> 次・' + esc(day(d.first)) + ' 起・上次' + esc(ago(d.last));
    q('.np-axis').insertAdjacentHTML('afterbegin', frames.slice(-6).map(function (f) {
      return '<span class="np-f"><img src="' + thumb(f.id) + '" alt="" loading="lazy" decoding="async">' + (f.audio ? '<i class="i i-listen"></i>' : '') + esc(short(f.at)) + '</span>';
    }).join(''));
    var ax = q('.np-axis');
    ax.scrollLeft = ax.scrollWidth;
    var hook = popHook(frames, d.n), heard = frames.filter(function (f) { return soundNames(f, 'sound').length; }).pop();
    if (hook) { q('.np-hook').innerHTML = '<span class="i i-spark"></span><span>' + esc(hook) + '</span>'; q('.np-hook').hidden = false; }
    if (heard) { q('.np-heard').innerHTML = '<b>上次聽到</b>' + esc(soundNames(heard, 'sound').slice(0, 4).join('、')); q('.np-heard').hidden = false; }
    q('[data-np="align"]').hidden = !(window.RiverEyeAlign && frames.some(function (f) { return f.photo; }));
    var M = window.RiverEyeMotion;
    if (M) {
      M.stagger(pop.querySelectorAll('.np-f'), { step: 45, frames: [{ opacity: 0, transform: 'translateX(18px) scale(.9)' }, { opacity: 1, transform: 'none' }] });
      M.roll(q('.np-n'), { delay: 80 });
    }
    popPlay(frames.filter(function (f) { return f.photo; }).length > 1 ? frames.filter(function (f) { return f.photo; }) : frames, mine);
  }
  /* 現在（臺北時間）這個時段還沒有人在這裡聽過、這個季節還沒有人記錄過：就是缺的那一格；都有了就是第幾次 */
  function popHook(frames, n) {
    var t = new Date(Date.now() + 8 * HOUR), h = t.getUTCHours(), m = t.getUTCMonth();
    var per = PERIODS.filter(function (x) { return (h >= x[1] && h < x[2]) || (h + 24 >= x[1] && h + 24 < x[2]); })[0];
    var sea = SEASONS.filter(function (x) { return x[1].indexOf(m) >= 0; })[0];
    var at = function (f) { var d = new Date((f.at + 8 * 3600) * 1000); return [d.getUTCHours(), d.getUTCMonth()]; };
    if (per && !frames.some(function (f) { var x = at(f)[0]; return f.audio && ((x >= per[1] && x < per[2]) || (x + 24 >= per[1] && x + 24 < per[2])); })) return '這裡還沒有人在' + per[0] + '聽過，就差你這一段';
    if (sea && !frames.some(function (f) { return sea[1].indexOf(at(f)[1]) >= 0; })) return sea[0] + '的這裡還沒有人記錄過';
    return '第 ' + (n + 1) + ' 次就是你';
  }
  function popPlay(list, mine) { // 不出聲的回放：從最早到最新一張張淡入，最新的停久一點再從頭（減少動態時只留最新的）
    var imgs = pop.querySelectorAll('.np-img'), date = pop.querySelector('.np-date'), k = 0, bad = 0;
    date.textContent = day(list[list.length - 1].at);
    if (!imgs[0].getAttribute('src')) imgs[0].src = thumb(list[list.length - 1].id, true);
    if (calm || list.length < 2) return;
    function step(i) {
      if (mine !== popSeq) return;
      var f = list[i], b = imgs[k ^ 1], src = thumb(f.id, true), nx = i + 1 < list.length ? i + 1 : 0;
      b.onload = function () {
        if (mine !== popSeq) return;
        bad = 0;
        b.classList.add('is-on');
        imgs[k].classList.remove('is-on');
        k ^= 1;
        date.textContent = day(f.at);
        popT = setTimeout(function () { step(nx); }, nx ? 1500 : 3200);
      };
      b.onerror = function () { if (++bad < list.length) popT = setTimeout(function () { step(nx); }, 30); };
      if (b.getAttribute('src') === src && b.complete) b.onload();
      else b.src = src;
    }
    popT = setTimeout(function () { step(0); }, 2200);
  }
  function back() { // app.js 的 popstate 先問：關閉時退回的那一筆、或彈窗開著時按了返回鍵
    if (popWait) { popWait = false; return true; }
    if (pop && pop.open) { pop.close(); return true; }
    return false;
  }

  /* 剛在這裡記錄（送出或存在手機）：12 小時內這附近不再問 */
  function been(lat, lon) {
    if (!isFinite(lat) || !isFinite(lon)) return;
    var log = store(NEAR) || {}, now = Date.now();
    log.rec = (log.rec || []).filter(function (x) { return now - x[2] < 12 * HOUR; }).concat([[lat, lon, now]]).slice(-20);
    store(NEAR, log);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { clearTimeout(nearT); return; }
    nearN = 0;
    if (Date.now() - nearAt > 120000) nearSoon(2500);
  });
  (function preview() { // ?near（&at=地方編號）：不用在現場就跳出來看（沒指定地方就用記錄最多次的）；舊的 ?near=pop|bubble 一樣
    var at = /[?&]at=(\d+)/.exec(location.search);
    if (!/[?&]near(=|&|$)/.test(location.search)) return;
    try { localStorage.removeItem('rivereye-near-style'); } catch (_) {} // 二選一時期記下的樣子
    history.replaceState(history.state, '', location.pathname + location.search.replace(/[?&](near|at)=[^&]*/g, '').replace(/^&/, '?') + location.hash);
    (function wait(n) { // 等開場結束、秧仔出場
      if (!nearOK()) { if (n < 30) setTimeout(function () { wait(n + 1); }, 500); return; }
      pins().then(function (list) {
        var p = list.filter(function (x) { return at && x.id === Number(at[1]); })[0] || list.slice().sort(function (a, b) { return b.n - a.n; })[0];
        if (p) setTimeout(function () { p.dist = null; nearAsk(p, true); }, 1500);
      });
    })(0);
  })();
  nearSoon(8000); // 開場、秧仔出場打招呼之後

  window.RiverEyeTime = { show: show, hide: hide, card: card, after: after, been: been, back: back, canClip: canClip, clip: clip };
})();
