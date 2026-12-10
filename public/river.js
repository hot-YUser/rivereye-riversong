/* river.js：河川名片（/river/河名?basin=流域）與河川導覽。
 * 一條河的資料依「現在、水質、生態、聽見、人與河、百年」整理在一頁：伺服器彙整（/api/river/profile），
 * 維基百科介紹、巡守隊與封溪護漁由瀏覽器另外取。每段可以「在地圖上看」（RiverEyeApp.mapGo 交給地圖開對應的圖層）。
 * 河川故事（story.js）的「今天」重用同一份資料與各段（profile、part、bind）。
 * 導覽：由同一份資料推導站點（整條河、即時影像、聲音、鳥況、民間紀錄、時光機、回報），在地圖上一站一站帶。 */
(function () {
  'use strict';
  var STATE = { 1: '一級警戒', 2: '二級警戒', 3: '三級警戒' };
  var RPI_NAME = { ok: '未（稍）受污染', 3: '輕度污染', 2: '中度污染', 1: '嚴重污染' };
  function rpiLevel(v) { return v == null ? 'none' : v > 6 ? 1 : v > 3 ? 2 : v > 2 ? 3 : 'ok'; }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ymd(d) { return String(d || '').slice(0, 10).replace(/-/g, '/'); }
  function fixed(v, n) { return v == null ? '—' : Number(v).toFixed(n); }
  function link(href, text) { return '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(text) + '</a>'; }
  function app() { return window.RiverEyeApp; }
  function info() { return window.RiverEyeMapInfo || {}; }
  function getJSON(url) {
    return fetch(url, { cache: 'no-cache', headers: window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {} }).then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); });
  }
  /* 名片資料：導覽、名片與預先載入共用十分鐘（同一條河只抓一次；失敗不留）。冷的名片伺服器要算好幾秒，
   * 地圖底部出現「導覽河名」時就先在背景載入（prefetch），按下去多半已經好了。 */
  var profiles = {};
  function profile(name, basin) {
    var k = name + '|' + (basin || ''), c = profiles[k];
    if (c && Date.now() - c.at < 600000) return c.p;
    var p = getJSON('/api/river/profile?name=' + encodeURIComponent(name) + '&basin=' + encodeURIComponent(basin || ''));
    profiles[k] = { p: p, at: Date.now() };
    p.catch(function () { if (profiles[k] && profiles[k].p === p) delete profiles[k]; });
    return p;
  }
  function prefetch(name, basin) { if (name) profile(name, basin).catch(function () {}); }
  function imgURL(u) { return u.charAt(0) === '~' ? 'https://iapi.wra.gov.tw/v3/api/Image/' + u.slice(1) : u; }
  function freshURL(u) { return u + (u.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now(); }
  function soundHTML(x) {
    var src = x.src === 'xc' ? 'xeno-canto' : 'iNaturalist';
    return '<div class="mc-sound"><b>' + esc(x.name || x.sci) + '</b> <small>' + esc(ymd(x.date)) + '</small>'
      + (x.sono ? '<img class="mc-sono" alt="" src="' + esc(x.sono) + '" loading="lazy">' : '')
      + (x.audio ? '<audio controls preload="none" src="' + esc(x.audio) + '"></audio>' : '')
      + '<small>' + esc(x.by) + '・' + (x.lic ? esc(x.lic) : '保留所有權利') + '・' + link(x.page, x.audio ? src : '在 ' + src + ' 聽') + '</small></div>';
  }

  /* ---------- 名片 ---------- */
  function chip(icon, text, sec, warn) {
    return '<a class="area-chip' + (warn ? ' is-warn' : '') + '" href="#rv-' + sec + '"><span class="i ' + icon + '"></span>' + text + '</a>';
  }
  function section(id, icon, title, body, map) {
    if (!body) return '';
    return '<section class="block rv-sec" id="rv-' + id + '"><div class="block-head"><h2><span class="i ' + icon + '"></span>' + title + '</h2>'
      + (map ? '<button type="button" class="more" data-rv-map="' + id + '">在地圖上看</button>' : '') + '</div><div class="rv-body">' + body + '</div></section>';
  }
  function line(icon, html) { return '<p class="rv-line"><span class="i ' + icon + '"></span><span>' + html + '</span></p>'; }

  /* 名片各段的 HTML（河川故事的「今天」也用，見 part）；沒有資料的段是空字串。 */
  function parts(p) {
    var inf = p.info || {}, now = p.now || {}, q = p.quality || {}, eco = p.eco || {}, people = p.people || {};
    var sub = [p.basin && p.basin !== p.name ? p.basin + '流域' : '', inf.parent && inf.parent !== p.name ? '注入' + inf.parent : '',
      inf.length ? inf.length + ' 公里' : '', inf.authority].filter(Boolean).map(esc).join('・');
    var stations = now.stations || [], top = stations[0], today = [];
    if (top && STATE[top[7]]) today.push(chip('i-gauge', '水位' + STATE[top[7]], 'now', true));
    else if (stations.some(function (s) { return s[5] != null; })) today.push(chip('i-gauge', '水位正常', 'now'));
    if (now.wet) today.push(chip('i-flood', '積水 ' + now.wet + ' 處', 'now', true));
    var rpi = (q.rpi || [])[0];
    if (rpi && rpi[4] != null) { var lv = rpiLevel(rpi[4]); today.push(chip('i-quality', 'RPI ' + fixed(rpi[4], 1) + ' ' + (RPI_NAME[lv] || ''), 'quality', lv === 1 || lv === 2)); }
    if (eco.birds && eco.birds.species) today.push(chip('i-bird', '近 30 天 ' + eco.birds.species + ' 種鳥', 'eco'));
    var sounds = (eco.sounds || []).filter(function (x) { return x.audio; });
    if (sounds.length) today.push(chip('i-sound', sounds.length + ' 段聲音', 'sound'));
    if (people.civic) today.push(chip('i-photos', people.civic + ' 筆民間紀錄', 'people'));
    if (people.reports && people.reports.n) today.push(chip('i-camera', people.reports.n + ' 則紀錄', 'people'));

    // 現在
    var nowHTML = '';
    if (stations.length) nowHTML += '<ul class="rv-list">' + stations.slice(0, 6).map(function (s) {
      return '<li><b>' + esc(s[1]) + '</b><span>' + (s[5] == null ? '暫無即時資料' : '水位 ' + fixed(s[5], 2) + ' 公尺') + '</span>'
        + (STATE[s[7]] ? '<span class="rv-tag is-' + s[7] + '">' + STATE[s[7]] + '</span>' : '') + '</li>';
    }).join('') + '</ul>';
    var cams = now.camList || [];
    if (cams.length) nowHTML += '<div class="rv-cams">' + cams.slice(0, 4).map(function (c, i) {
      return '<button type="button" class="rv-cam" data-cam="' + i + '"><img alt="" data-src="' + esc(imgURL(c[4][0])) + '" src="' + esc(freshURL(imgURL(c[4][0]))) + '"><span>' + esc(c[1]) + '</span></button>';
    }).join('') + '</div>';
    if (now.rain) nowHTML += line('i-rain', '雨量站 ' + esc(now.rain[1]) + '：24 小時 ' + fixed(now.rain[5], 1) + ' 毫米');
    if (now.wet) nowHTML += line('i-flood', '河邊有 ' + now.wet + ' 處積水');

    // 水質
    var qHTML = '';
    if ((q.rpi || []).length) qHTML += '<ul class="rv-list">' + q.rpi.slice(0, 6).map(function (r) {
      var lv = rpiLevel(r[4]);
      return '<li><b>' + esc(r[1]) + '</b><span>RPI ' + fixed(r[4], 1) + (r[5] ? '・' + esc(ymd(r[5]).slice(5)) + ' 採樣' : '') + '</span>'
        + (RPI_NAME[lv] ? '<span class="rv-tag is-' + (lv === 'ok' ? 'ok' : lv) + '">' + RPI_NAME[lv] + '</span>' : '') + '</li>';
    }).join('') + '</ul>';
    if (q.outlets) qHTML += line('i-outlet', '排進' + esc(p.name) + '的放流口 ' + q.outlets + ' 個' + (q.penalized ? '，其中 ' + q.penalized + ' 家近三年曾因水污染被裁處' : ''));
    if (q.soil) qHTML += line('i-soil', '一公里內有 ' + q.soil + ' 處列管污染場址');

    // 生態
    var eHTML = '';
    if (eco.birds && eco.birds.species) eHTML += line('i-bird', '近 30 天 ' + eco.birds.species + ' 種鳥<br><small>' + eco.birds.items.slice(0, 12).map(function (b) { return esc(b.name); }).join('、') + '</small>');
    if ((eco.topHotspots || []).length) eHTML += line('i-bird', '賞鳥熱點 ' + eco.hotspots + ' 處<br><small>' + eco.topHotspots.map(function (h) {
      return link('https://ebird.org/hotspot/' + h[0], h[1]) + ' ' + h[4] + ' 種';
    }).join('<br>') + '</small>');
    var obs = (eco.inat || {}).items || [];
    if (obs.length) eHTML += '<p class="rv-line"><span class="i i-eco"></span><span>公民觀察 ' + eco.inat.n + ' 筆<small>（河道 500 公尺內）</small></span></p><div class="rv-grid">'
      + obs.slice(0, 8).map(function (o) {
        return '<a href="' + esc(o[9]) + '" target="_blank" rel="noopener" title="' + esc((o[1] || o[4]) + '・' + o[6] + '・CC ' + String(o[8]).replace(/^cc-?/i, '').toUpperCase()) + '">'
          + '<img alt="' + esc(o[1] || o[4]) + '" src="' + esc(o[7]) + '" loading="lazy"><span>' + esc(o[1] || o[4]) + '</span></a>';
      }).join('') + '</div>';

    // 聽見
    var sHTML = sounds.slice(0, 6).map(soundHTML).join('');

    // 人與河
    var pHTML = '', reps = (people.reports || {}).items || [];
    if (reps.length) pHTML += '<p class="rv-line"><span class="i i-camera"></span><span>大家的紀錄 ' + people.reports.n + ' 則</span></p><div class="rv-grid">' + reps.slice(0, 8).map(function (r) {
      return '<button type="button" data-report="' + r.id + '"><img alt="" src="/api/reports/' + r.id + '/thumb" loading="lazy"><span>' + esc(r.category || '紀錄') + '</span></button>';
    }).join('') + '</div><p class="rv-line"><span class="i i-chart"></span><a href="/stats?river=' + encodeURIComponent(p.name) + '">' + esc(p.name) + '的紀錄統計</a></p>';
    var civic = people.civicList || [];
    if (civic.length) pHTML += '<p class="rv-line"><span class="i i-photos"></span><span>民間紀錄 ' + people.civic + ' 筆<small>（台灣河溪守護網）</small></span></p><div class="rv-grid">'
      + civic.slice(0, 8).map(function (r, i) {
        return '<button type="button" data-civic="' + i + '">' + (r[7] ? '<img alt="" src="' + esc(r[7]) + '" loading="lazy" referrerpolicy="no-referrer">' : '<i></i>') + '<span>' + esc(r[1]) + '</span></button>';
      }).join('') + '</div>';
    if (people.spots) pHTML += line('i-spot', '河岸景點 ' + people.spots + ' 處<br><small>' + (people.spotList || []).map(function (s) { return esc(s[1]); }).join('、') + '</small>');
    if (people.bike && people.bike.n) pHTML += line('i-bike', '沿河自行車道 ' + people.bike.n + ' 條・' + people.bike.km + ' 公里');

    var hHTML = line('i-terrain', '從 1904 年的臺灣堡圖到今天的正射影像') + '<button type="button" class="btn btn--secondary btn--small" data-rv-map="history"><span class="i i-clock"></span>打開時光機</button>';
    return { sub: sub, today: today, now: nowHTML, quality: qHTML, eco: eHTML, sound: sHTML, people: pHTML, history: hHTML };
  }
  function part(p, id) { return parts(p)[id] || ''; }

  /* 名片內容的點擊：即時影像、民間紀錄交給地圖，回報開詳情。 */
  function clicks(p, event) {
    var t = event.target, cams = (p.now || {}).camList || [], civic = (p.people || {}).civicList || [];
    var cam = t.closest('[data-cam]');
    if (cam) { var c = cams[+cam.getAttribute('data-cam')]; app().mapGo({ card: function (api) { api.map.setView([c[2], c[3]], 16); info().camera(api, c, true); } }); return; }
    var cv = t.closest('[data-civic]');
    if (cv) { var r = civic[+cv.getAttribute('data-civic')]; app().mapGo({ card: function (api) { api.map.setView([r[2], r[3]], 16); info().civic(api, r, true); } }); return; }
    var rep = t.closest('[data-report]');
    if (rep) app().openReport(rep.getAttribute('data-report'));
  }
  // 即時影像縮圖：畫面開著時每 30 秒換一次（每個容器一個計時器）
  function camRefresh(el, p) {
    clearInterval(el.camTimer);
    if (((p.now || {}).camList || []).length) el.camTimer = setInterval(function () {
      if (!el.isConnected) { clearInterval(el.camTimer); return; }
      if (document.hidden || el.closest('[hidden]')) return;
      el.querySelectorAll('.rv-cam img').forEach(function (img) { img.src = freshURL(img.getAttribute('data-src')); });
    }, 30000);
  }
  /* bind(el, p)：河川故事放進名片的段落時，接上同樣的點擊與縮圖更新（el 是新建的容器，只綁一次）。 */
  function bind(el, p) {
    el.addEventListener('click', function (event) { clicks(p, event); });
    camRefresh(el, p);
  }

  function render(el, p) {
    var x = parts(p);
    el.innerHTML = '<h1 class="screen-title rv-title">' + esc(p.name) + '</h1>'
      + (x.sub ? '<p class="rv-sub">' + x.sub + '</p>' : '')
      + (x.today.length ? '<div class="rv-today">' + x.today.join('') + '</div>' : '')
      + '<div class="rv-actions"><button type="button" class="btn btn--primary btn--small" data-rv="tour"><span class="i i-route"></span>導覽這條河</button>'
      + '<button type="button" class="btn btn--secondary btn--small" data-rv="ask"><span class="i i-spark"></span>問這條河</button>'
      + '<button type="button" class="btn btn--secondary btn--small" data-rv-map="all"><span class="i i-map"></span>在地圖上看</button>'
      + '<button type="button" class="btn btn--secondary btn--small" data-rv="share" aria-label="分享"><span class="i i-share"></span></button></div>'
      + '<div id="rvStory"></div>'
      + '<p class="rv-wiki" id="rvWiki" hidden></p>'
      + section('now', 'i-clock', '現在', x.now, true)
      + section('quality', 'i-quality', '水質', x.quality, true)
      + section('eco', 'i-eco', '生態', x.eco + '<div id="rvFish"></div>', true)
      + section('sound', 'i-sound', '聽見', x.sound, true)
      + section('people', 'i-team', '人與河', x.people + '<div id="rvPatrol"></div>', true)
      + section('history', 'i-terrain', '百年', x.history, false)
      + '<p class="about"><a href="/data">資料來源</a></p>';

    el.onclick = function (event) {
      var t = event.target;
      var m = t.closest('[data-rv-map]');
      if (m) { go(p, m.getAttribute('data-rv-map')); return; }
      var b = t.closest('[data-rv]');
      if (b && b.getAttribute('data-rv') === 'tour') { tour(p.name, p.basin, p); return; }
      if (b && b.getAttribute('data-rv') === 'share') { share(p); return; }
      if (b && b.getAttribute('data-rv') === 'ask' && window.RiverEyeApp) { RiverEyeApp.ask({ ctx: { kind: 'river', river: p.name, basin: p.basin } }); return; }
    };
    if (!el.rvBound) { el.rvBound = true; el.addEventListener('click', function (event) { if (el.rvProfile) clicks(el.rvProfile, event); }); }
    el.rvProfile = p;
    camRefresh(el, p);
    if (window.RiverEyeStory) RiverEyeStory.cardInto(el.querySelector('#rvStory'), p.name); // 這條河有故事時的入口
  }

  /* 維基百科介紹、水環境巡守隊、封溪護漁：瀏覽器另外取，沒有就不顯示。 */
  function extras(el, p) {
    fetch('https://zh.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(p.name), { headers: { 'Accept-Language': 'zh-TW' } }).then(function (r) {
      return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status));
    }).then(function (w) {
      var text = w.extract || '', box = el.querySelector('#rvWiki');
      if (!box || w.type !== 'standard' || !text || (p.basin && p.basin !== p.name && text.indexOf(p.basin) < 0)) return;
      box.innerHTML = esc(text.length > 220 ? text.slice(0, 220) + '…' : text) + ' <small>' + link(((w.content_urls || {}).mobile || {}).page || 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(p.name), '維基百科') + '・CC BY-SA 4.0</small>';
      box.hidden = false;
    }).catch(function () {});
    if (p.basin) getJSON('/api/gov/status').then(function (s) {
      if (!s.moenv) throw new Error('off');
      return getJSON('/api/moenv/patrol?basin=' + encodeURIComponent(p.basin));
    }).then(function (d) {
      var box = el.querySelector('#rvPatrol');
      if (!box || !d.teams) return;
      box.innerHTML = line('i-team', p.basin + '流域的水環境巡守隊 ' + d.teams + ' 隊・' + Math.round(d.people).toLocaleString() + ' 人<br><small>'
        + d.items.slice(0, 6).map(function (t) { return esc(t.name); }).join('、') + (d.teams > 6 ? '…' : '') + '</small>');
    }).catch(function () {});
    getJSON('/api/eco/fishban?river=' + encodeURIComponent(p.name)).then(function (d) {
      var box = el.querySelector('#rvFish'), items = d.items || [];
      if (!box || !items.length) return;
      box.innerHTML = line('i-cat-fish', '封溪護漁 ' + items.length + ' 處<br><small>' + items.slice(0, 3).map(function (b) {
        return esc(b.county + (b.area || '') + ' ' + b.stream) + '・' + esc(b.period);
      }).join('<br>') + '</small>');
    }).catch(function () {});
  }

  function go(p, sec) {
    if (sec === 'history') { app().mapGo({ at: [p.center[0], p.center[1], 15], open: 'years' }); return; }
    var layers = { now: ['stations', 'cams'], quality: ['rpi', 'outlet'], eco: ['ebird', 'inat'], sound: ['sounds'], people: ['iriver', 'spots', 'bike'] }[sec] || [];
    app().mapGo({ river: { name: p.name, basin: p.basin, box: p.box }, layers: layers });
  }
  function share(p) {
    var url = location.origin + '/river/' + encodeURIComponent(p.name) + (p.basin ? '?basin=' + encodeURIComponent(p.basin) : '');
    if (navigator.share) { navigator.share({ title: p.name + '｜聽見河唱', url: url }).catch(function () {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { app().toast('已複製連結'); }, function () {});
  }
  function show(el, name, basin) {
    var mine = name + '|' + (basin || '');
    try { localStorage.setItem('rivereye-last-river', JSON.stringify({ name: name, basin: basin || '' })); } catch (_) {} // 問問河的「最近看的河」前提
    el.setAttribute('data-river', mine);
    el.innerHTML = '<h1 class="screen-title rv-title">' + esc(name) + '</h1><p class="rv-sub"><span class="skel"></span></p>';
    profile(name, basin).then(function (p) {
      if (el.getAttribute('data-river') !== mine) return;
      render(el, p);
      extras(el, p);
    }).catch(function () {
      if (el.getAttribute('data-river') !== mine) return;
      el.querySelector('.rv-sub').textContent = navigator.onLine === false ? '離線中，連線後再試' : '暫時無法取得這條河的資料';
    });
  }

  /* ---------- 導覽：一站一站在地圖上帶 ----------
   * 按下就開始：第一站「整條河」不需要名片資料，導覽列與整條河立刻出現；其他站等名片資料（背景載入，期間「›」顯示處理中）。 */
  var tourSteps = [], tourAt = 0, tourSeq = 0, tourWait = false;
  function bar() { return document.getElementById('mapTour'); }
  function riverStep(name, basin, box, sub) {
    return { t: name, s: sub || (basin ? basin + '流域' : ''), run: function (api) { info().river(api, name, basin, box); } };
  }
  function lastStep(name) { return { t: '你也來記錄', s: '拍下你看到的' + name, run: function (api) { api.closeCard(); }, last: true }; }
  function stepsFor(p) {
    var mi = info(), c = { lat: p.center[0], lon: p.center[1] }, now = p.now || {}, eco = p.eco || {}, people = p.people || {}, inf = p.info || {};
    var steps = [riverStep(p.name, p.basin, p.box, [inf.parent && inf.parent !== p.name ? '注入' + inf.parent : '', inf.length ? inf.length + ' 公里' : '', p.basin ? p.basin + '流域' : ''].filter(Boolean).join('・'))];
    var cam = (now.camList || [])[0];
    if (cam) steps.push({ t: '即時影像', s: cam[1], run: function (api) { api.map.setView([cam[2], cam[3]], 16); mi.camera(api, cam, true); } });
    var sounds = (eco.sounds || []).filter(function (x) { return x.audio; });
    if (sounds.length) steps.push({ t: '聽見' + p.name, s: sounds.slice(0, 3).map(function (x) { return x.name || x.sci; }).join('、'),
      run: function (api) { api.map.setView([c.lat, c.lon], 14); mi.sounds(api, c, sounds); } });
    var spots = eco.topHotspots || [];
    var hs = spots.filter(function (h) { return String(h[1]).indexOf(p.name) >= 0; })[0] || spots[0]; // 名稱有河名的熱點優先
    if (hs) steps.push({ t: eco.birds && eco.birds.species ? '近 30 天 ' + eco.birds.species + ' 種鳥' : '賞鳥熱點', s: hs[1],
      run: function (api) { api.map.setView([hs[2], hs[3]], 15); mi.hotspot(api, hs, true); } });
    var cv = (people.civicList || [])[0];
    if (cv) steps.push({ t: '民間紀錄', s: cv[1], run: function (api) { api.map.setView([cv[2], cv[3]], 16); mi.civic(api, cv, true); } });
    steps.push({ t: '百年變遷', s: '拖動年份比對', run: function (api) { api.closeCard(); api.map.setView([c.lat, c.lon], 15); setTimeout(api.years, 400); } });
    steps.push(lastStep(p.name));
    return steps;
  }
  function paint() {
    var el = bar(), s = tourSteps[tourAt];
    el.innerHTML = '<span class="tour-n">' + (tourAt + 1) + '/' + (tourWait ? '…' : tourSteps.length) + '</span><div class="tour-text"><b>' + esc(s.t) + '</b>' + (s.s ? '<small>' + esc(s.s) + '</small>' : '') + '</div>'
      + '<button type="button" class="map-bar-btn" data-tour="-1" aria-label="上一站"' + (tourAt ? '' : ' disabled') + '><span class="i i-back"></span></button>'
      + (s.last ? '<button type="button" class="btn btn--primary btn--small" data-tour="report">記錄</button>'
        : '<button type="button" class="map-bar-btn map-bar-next" data-tour="1" aria-label="下一站"' + (tourWait ? ' disabled aria-busy="true"' : '') + '><span class="i i-back"></span></button>')
      + '<button type="button" class="map-bar-btn" data-tour="x" aria-label="結束導覽"><span class="i i-x"></span></button>';
    el.hidden = false;
    document.getElementById('mapView').classList.add('is-touring');
  }
  function stop() {
    tourSeq++; // 還在載的名片資料不再接回來
    tourWait = false;
    var el = bar();
    if (el) el.hidden = true;
    document.getElementById('mapView').classList.remove('is-touring');
  }
  function goStep(i) {
    tourAt = Math.max(0, Math.min(tourSteps.length - 1, i));
    paint();
    app().mapGo({ card: tourSteps[tourAt].run });
  }
  function tour(name, basin, p) {
    var seq = ++tourSeq;
    tourWait = !p;
    tourSteps = p ? stepsFor(p) : [riverStep(name, basin, null)];
    goStep(0);
    if (p) return;
    profile(name, basin).then(function (prof) {
      if (seq !== tourSeq) return;
      var steps = stepsFor(prof);
      steps[0].run = tourSteps[0].run; // 第一站已經在地圖上了，不重跑
      tourSteps = steps;
      tourWait = false;
      paint();
    }, function () {
      if (seq !== tourSeq) return;
      tourWait = false;
      tourSteps = [tourSteps[0], lastStep(name)];
      paint();
      app().toast(navigator.onLine === false ? '離線中，連線後再看其他站' : '這條河的其他站暫時載不到');
    });
  }
  document.addEventListener('click', function (event) {
    var b = event.target.closest && event.target.closest('#mapTour [data-tour]');
    if (!b) return;
    var v = b.getAttribute('data-tour');
    if (v === 'x') stop();
    else if (v === 'report') { stop(); app().show('report', { push: true }); }
    else goStep(tourAt + Number(v));
  });

  window.RiverEyeRiver = { show: show, tour: tour, stop: stop, prefetch: prefetch, profile: profile, part: part, bind: bind, soundHTML: soundHTML };
})();
