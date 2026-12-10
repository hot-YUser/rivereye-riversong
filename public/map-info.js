/* map-info.js：地圖上的本站資料——水情與政府開放資料圖層（雷達回波、雨量站、水位站、監視影像、淹水感測、雨水下水道、水庫、地下水、
 * 水質與污染、景點與自行車道）、民間與公民科學（台灣河溪守護網、iNaturalist、eBird、xeno-canto、維基百科與共享資源、開放街圖）、
 * 災害示警、「這裡是哪裡」卡片的內容、本站搜尋與整條河高亮。
 * app.js 把它交給 RiverEyeMap.create（opts.layers／opts.here／opts.find），map.js 本身不認識這些 API。
 * 來源：本站 /api/hydro/map、/api/hydro、/api/hydro/history、/api/gov/{id}、/api/alerts、/api/cwa/*（氣象署）、/api/river-info、/api/find、/api/rivers、
 * /api/rivers/shape、/api/geo/here（Google 補位），以及國土測繪中心的行政區查詢（瀏覽器直連、免費、開放跨來源）。
 * 水位、淹水深度、下水道水深都是感測器的原始值、未經品管，不是回報地點的水深。 */
(function () {
  'use strict';
  var NLSC_API = 'https://api.nlsc.gov.tw/other/';
  var IAPI = 'https://iapi.wra.gov.tw/v3/api/Image/'; // /api/gov/cams 裡以「~」開頭的影像網址＝這個前綴加上其餘部分
  var LEVEL = ['一', '二', '三'];
  var STATE = { 1: '一級警戒', 2: '二級警戒', 3: '三級警戒' };
  var CAM_SRC = { wra: '河川監視影像', iot: '水利物聯網影像', swc: '土石流觀測影像', road: '省道監視器' };
  /* 地圖右下角的來源標示（政府資料開放授權條款要求標示提供機關）。 */
  function credit(name, href) { return '<a href="' + href + '" target="_blank" rel="noopener">© ' + name + '</a>'; }
  var WRA = credit('經濟部水利署', 'https://opendata.wra.gov.tw/'), CWA = credit('中央氣象署', 'https://opendata.cwa.gov.tw/');
  var CIOT = credit('民生公共物聯網', 'https://ci.taiwan.gov.tw/'), MOA = credit('農業部', 'https://data.moa.gov.tw/');
  var MOENV = credit('環境部', 'https://data.moenv.gov.tw/'), TDX = credit('交通部 TDX', 'https://tdx.transportdata.tw/');
  var IRIVER = credit('台灣河溪守護網', 'https://iriver.tw/'), INAT = credit('iNaturalist', 'https://www.inaturalist.org/');
  var EBIRD = credit('eBird', 'https://ebird.org/'), OSM = credit('OpenStreetMap 貢獻者', 'https://www.openstreetmap.org/copyright');
  function link(href, text) { return '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(text) + '</a>'; }

  function noop() {}
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function say(text) { if (window.RiverEyeApp) RiverEyeApp.toast(text); }
  function json(url) { // 帶登入身分：示範帳號的「這一帶」要算到自己的回報
    return fetch(url, { cache: 'no-store', headers: window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {} }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok) return d;
        var e = new Error(d.error || 'HTTP ' + r.status);
        e.status = r.status;
        e.off = Boolean(d.off);
        throw e;
      });
    });
  }
  function dist(m) { return m < 1000 ? Math.round(m) + ' 公尺' : (m / 1000).toFixed(1) + ' 公里'; }
  function obsTime(at) { return at ? at.slice(5, 10).replace('-', '/') + ' ' + at.slice(11, 16) : ''; }
  function meters(lat1, lon1, lat2, lon2) {
    var r = Math.PI / 180, a = Math.sin((lat2 - lat1) * r / 2), b = Math.sin((lon2 - lon1) * r / 2);
    return 12742000 * Math.asin(Math.sqrt(a * a + Math.cos(lat1 * r) * Math.cos(lat2 * r) * b * b));
  }
  function fixed(v, n) { return v == null ? '—' : Number(v).toFixed(n); }
  function offline() { return navigator.onLine === false ? '離線中，連線後再試' : ''; }

  /* ---------- 資料：同一份五分鐘內共用（示警兩分鐘） ---------- */
  var shared = {};
  function cached(url, ttl) {
    var c = shared[url];
    if (!c || Date.now() - c.at > ttl) {
      c = shared[url] = { at: Date.now(), load: json(url) };
      c.load.catch(function () { if (shared[url] === c) delete shared[url]; });
    }
    return c.load;
  }
  function hydro() { return cached('/api/hydro/map', 300000); }
  /* 伺服器剛啟動、上游還沒抓好時回 loading：這份不留，陣列帶 loading 讓呼叫端稍後再要。 */
  function fresh(url, ttl, key) {
    return cached(url, ttl).then(function (d) {
      var list = d[key] || [];
      if (d.loading) { delete shared[url]; list.loading = true; }
      return list;
    });
  }
  function gov(id, q) { return fresh('/api/gov/' + id + (q || ''), 300000, 'rows'); }
  function bboxQ(b) { return '?bbox=' + [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map(function (v) { return v.toFixed(3); }).join(','); }
  function alertsData() { return fresh('/api/alerts', 120000, 'items'); }

  /* ---------- 卡片 ---------- */
  /* 水位站卡片。s＝[代碼, 名稱, 河川, 緯度, 經度, 水位|null, 觀測時間, 狀態, 一級, 二級, 三級]。近 24 小時的曲線由本站每 10 分鐘記錄累積。 */
  function stationCard(api, s, pin) {
    var c = api.card({ title: s[1], sub: (s[2] ? s[2] + '・' : '') + '水位站', at: [s[3], s[4]], pin: pin, kind: 'station' });
    var level = s[5], limits = [s[8], s[9], s[10]];
    c.row('i-gauge', level == null ? '暫無即時資料'
      : '<b class="mc-big">' + Number(level).toFixed(2) + '</b> 公尺' + (STATE[s[7]] ? '<span class="mc-chip is-' + s[7] + '">' + STATE[s[7]] + '</span>' : ''));
    if (s[6]) c.row('i-clock', '觀測於 ' + esc(obsTime(s[6])));
    if (limits.some(function (v) { return v != null; })) {
      var next = '';
      if (level != null) {
        for (var i = 2; i >= 0; i--) { // 三級最低：找第一個還沒達到的警戒
          if (limits[i] != null && level < limits[i]) { next = '<br><small>距' + LEVEL[i] + '級警戒 ' + (limits[i] - level).toFixed(2) + ' 公尺</small>'; break; }
        }
      }
      c.row('i-alert', limits.map(function (v, i) { return v == null ? '' : LEVEL[i] + '級 ' + v; }).filter(Boolean).join('　') + next);
    }
    if (level == null) return;
    var trend = c.row('i-chart');
    json('/api/hydro/history?sid=' + encodeURIComponent(s[0])).then(function (d) {
      var pts = (d.points || []).filter(function (p) { return typeof p[1] === 'number'; });
      if (pts.length < 3 || !c.alive()) { trend.remove(); return; }
      c.fill(trend, spark(pts, limits, ' 公尺'));
    }).catch(function () { trend.remove(); });
  }
  /* 曲線（SVG）：範圍內的警戒線一起畫（limits 依序是第一、二、三級）。pts＝[[時間, 值], …]，unit 是值的單位。 */
  function spark(pts, limits, unit) {
    var vals = pts.map(function (p) { return p[1]; }), lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var marks = limits.map(function (v, i) { return v != null && v >= lo - (hi - lo || 1) * 0.5 && v <= hi + (hi - lo || 1) * 0.5 ? [i, v] : null; }).filter(Boolean);
    marks.forEach(function (m) { lo = Math.min(lo, m[1]); hi = Math.max(hi, m[1]); });
    var pad = (hi - lo) * 0.1 || 0.1, W = 300, H = 64;
    lo -= pad; hi += pad;
    function y(v) { return (H - (v - lo) / (hi - lo) * H).toFixed(1); }
    var line = pts.map(function (p, i) { return (i ? 'L' : 'M') + (i / (pts.length - 1) * W).toFixed(1) + ' ' + y(p[1]); }).join('');
    var hours = Math.max(1, Math.round((Date.parse(pts[pts.length - 1][0]) - Date.parse(pts[0][0])) / 3600000));
    var span = hours <= 72 ? hours + ' 小時' : hours < 24 * 60 ? Math.round(hours / 24) + ' 天' : Math.round(hours / 24 / 30.4) + ' 個月';
    return '<svg class="mc-spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">'
      + marks.map(function (m) { return '<line class="is-' + (m[0] + 1) + '" x1="0" x2="' + W + '" y1="' + y(m[1]) + '" y2="' + y(m[1]) + '"/>'; }).join('')
      + '<path d="' + line + '"/></svg><small>近 ' + span + '　' + Math.min.apply(null, vals).toFixed(2) + '–' + Math.max.apply(null, vals).toFixed(2) + unit + '</small>';
  }

  /* 監視影像卡片：一站可能有好幾支，點影像換下一支。開著時依來源實測的換圖頻率重抓（公路局約 15 秒一張、
   * 土石流觀測站 15 秒、水利署 30–90 秒、物聯網數分鐘），每次都帶時間參數避開瀏覽器快取；分頁在背景時暫停。
   * cam＝[代碼, 名稱, 緯度, 經度, [影像網址…], 來源, 河川]。 */
  var CAM_EVERY = { road: 10, swc: 15, wra: 30, iot: 60 };
  function imgURL(u) { return u.charAt(0) === '~' ? IAPI + u.slice(1) : u; }
  function freshURL(u) { return u + (u.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now(); }
  function clock(d) { return d.toLocaleTimeString('zh-TW', { hour12: false }); }
  function cameraCard(api, cam, pin) {
    var urls = cam[4].map(imgURL), at = 0, every = CAM_EVERY[cam[5]] || 60;
    var media = '<div class="mc-media"><img alt="' + esc(cam[1]) + '" src="' + esc(freshURL(urls[0])) + '"><p>影像暫時無法取得</p>'
      + (urls.length > 1 ? '<span class="mc-count">1/' + urls.length + '</span>' : '') + '<span class="mc-live">每 ' + every + ' 秒更新</span></div>';
    var c = api.card({ title: cam[1], sub: (cam[6] ? cam[6] + '・' : '') + (CAM_SRC[cam[5]] || '監視影像'), at: [cam[2], cam[3]], pin: pin, media: media, kind: 'camera' });
    var box = c.el.querySelector('.mc-media'), img = box.querySelector('img'), count = box.querySelector('.mc-count'), live = box.querySelector('.mc-live');
    img.addEventListener('error', function () { box.classList.add('is-error'); });
    img.addEventListener('load', function () { box.classList.remove('is-error'); live.textContent = '每 ' + every + ' 秒更新・' + clock(new Date()); });
    function show() {
      img.src = freshURL(urls[at]);
      if (count) count.textContent = (at + 1) + '/' + urls.length;
    }
    if (urls.length > 1) box.addEventListener('click', function () { at = (at + 1) % urls.length; show(); });
    var timer = setInterval(function () {
      if (!c.alive()) { clearInterval(timer); return; }
      if (!document.hidden) show();
    }, every * 1000);
    c.onclose = function () { clearInterval(timer); };
  }

  /* 淹水感測：f＝[代碼, 名稱, 緯度, 經度, 深度 cm, 觀測時間, 管理單位]。 */
  function wetLevel(cm) { return cm >= 30 ? 1 : cm >= 10 ? 2 : cm > 0 ? 3 : 'ok'; }
  function floodCard(api, f, pin) {
    var c = api.card({ title: f[1] || '淹水感測器', sub: '淹水感測', at: [f[2], f[3]], pin: pin, kind: 'flood' });
    c.row('i-flood', f[4] > 0 ? '<b class="mc-big">' + fixed(f[4], 0) + '</b> 公分' : '無積水');
    if (f[5]) c.row('i-clock', '觀測於 ' + esc(obsTime(f[5])));
    if (f[6]) c.row('i-shield', esc(f[6]));
  }
  /* 雨水下水道：s＝[代碼, 名稱, 緯度, 經度, 管內水深 m, 滿管比例|null, 觀測時間, 管理單位]。 */
  function sewerLevel(r) { return r == null ? 'ok' : r >= 1 ? 1 : r >= 0.8 ? 2 : r >= 0.5 ? 3 : 'ok'; }
  function sewerCard(api, s, pin) {
    var c = api.card({ title: s[1] || '雨水下水道', sub: '雨水下水道水位', at: [s[2], s[3]], pin: pin, kind: 'sewer' });
    c.row('i-gauge', '管內水深 <b class="mc-big">' + fixed(Math.max(0, s[4]), 2) + '</b> 公尺' + (s[5] != null ? '<br><small>約滿管的 ' + Math.round(s[5] * 100) + '%</small>' : ''));
    if (s[6]) c.row('i-clock', '觀測於 ' + esc(obsTime(s[6])));
    if (s[7]) c.row('i-shield', esc(s[7]));
  }
  /* 水庫：r＝[代碼, 名稱, 緯度, 經度, 蓄水率 %, 有效蓄水量, 有效容量（萬 m³）, 水位 m, 進流量, 出流量（cms）, 觀測時間, 河川]。 */
  function resLevel(p) { return p == null ? 'none' : p < 30 ? 1 : p < 50 ? 2 : p < 80 ? 3 : 'ok'; }
  function reservoirCard(api, r, pin) {
    var c = api.card({ title: r[1], sub: (r[11] ? r[11] + '・' : '') + '水庫', at: [r[2], r[3]], pin: pin, kind: 'reservoir' });
    c.row('i-drop', r[4] == null ? '暫無蓄水資料' : '蓄水率 <b class="mc-big">' + fixed(r[4], 1) + '</b> %'
      + (r[5] != null && r[6] != null ? '<br><small>有效蓄水量 ' + Math.round(r[5]).toLocaleString() + '／' + Math.round(r[6]).toLocaleString() + ' 萬立方公尺</small>' : ''));
    if (r[7] != null) c.row('i-gauge', '水位 ' + fixed(r[7], 2) + ' 公尺');
    if (r[8] != null || r[9] != null) c.row('i-river', '進流 ' + fixed(r[8], 1) + '　出流 ' + fixed(r[9], 1) + ' 立方公尺／秒');
    if (r[10]) c.row('i-clock', '觀測於 ' + esc(obsTime(r[10])));
  }
  /* 地下水位：w＝[井號, 井名, 緯度, 經度, 水位 m, 觀測時間, 管理單位]。 */
  function wellCard(api, w, pin) {
    var c = api.card({ title: w[1], sub: '地下水觀測井', at: [w[2], w[3]], pin: pin, kind: 'well' });
    c.row('i-gauge', '地下水位 <b class="mc-big">' + fixed(w[4], 2) + '</b> 公尺');
    if (w[5]) c.row('i-clock', '觀測於 ' + esc(obsTime(w[5])));
    if (w[6]) c.row('i-shield', esc(w[6]));
  }

  /* 雨量站（氣象署，含水利署與水保署的站）：r＝[站號, 站名, 緯度, 經度, 10 分鐘, 1 小時, 3 小時, 24 小時, 本日, 觀測時間, 縣市鄉鎮, 維護單位]。
   * 分級依氣象署雨量分級：大雨（24 小時 80 或 1 小時 40 毫米）、豪雨（200 或 3 小時 100）、大豪雨（350）、超大豪雨（500）。 */
  function rainLevel(r) {
    var h1 = r[5] || 0, h3 = r[6] || 0, h24 = r[7] || 0;
    return h24 >= 350 ? 1 : h24 >= 200 || h3 >= 100 ? 2 : h24 >= 80 || h1 >= 40 ? 3 : h24 > 0 || h1 > 0 ? 'rain' : 'ok';
  }
  function rainName(r) {
    var l = rainLevel(r);
    return l === 1 ? (r[7] >= 500 ? '超大豪雨' : '大豪雨') : l === 2 ? '豪雨' : l === 3 ? '大雨' : '';
  }
  function rainCard(api, r, pin) {
    var c = api.card({ title: r[1], sub: '雨量站' + (r[10] ? '・' + r[10] : ''), at: [r[2], r[3]], pin: pin, kind: 'rain' });
    var lv = rainLevel(r), name = rainName(r);
    c.row('i-drop', '<b class="mc-big">' + fixed(r[7], 1) + '</b> 毫米<small>（24 小時）</small>' + (name ? '<span class="mc-chip is-' + lv + '">' + name + '</span>' : ''));
    c.row('i-chart', '1 小時 ' + fixed(r[5], 1) + '　3 小時 ' + fixed(r[6], 1) + '　今日 ' + fixed(r[8], 1) + ' 毫米');
    if (r[9]) c.row('i-clock', '觀測於 ' + esc(obsTime(r[9])));
    if (r[11]) c.row('i-shield', esc(r[11]));
  }

  /* 雷達回波（氣象署，每 10 分鐘，本站留最近一小時）：底部一條時間列，可以播放。
   * 氣象署的圖是等距經緯度格，放到麥卡托地圖上會南北錯位（臺灣這段最多約 3 公里）：切成 12 條緯度帶各自定位，
   * 每帶只顯示圖裡對應的那一段（背景圖的大小與位置），帶內的誤差不到 0.1 公里。 */
  var RADAR_BANDS = 12;
  function radarLayer(api) {
    var map = api.map, root = L.DomUtil.create('div', 'map-radar leaflet-zoom-hide', map.getPane('ovl'));
    var source = L.layerGroup([], { attribution: CWA }).addTo(map);
    var bands = [], frames = [], box = null, at = -1, playing = 0, dead = false, el = map.getContainer();
    for (var i = 0; i < RADAR_BANDS; i++) bands.push(L.DomUtil.create('div', 'map-radar-band', root));
    function place() {
      if (!box) return;
      var s = box[0][0], w = box[0][1], n = box[1][0], e = box[1][1], z = map.getZoom(), o = map.getPixelOrigin();
      function lp(lat, lon) { return map.project([lat, lon], z).subtract(o); } // 不取整：各帶的縮放才一致
      bands.forEach(function (d, i) {
        var p1 = lp(n - (n - s) * i / RADAR_BANDS, w), p2 = lp(n - (n - s) * (i + 1) / RADAR_BANDS, e);
        var bw = p2.x - p1.x, bh = p2.y - p1.y;
        L.DomUtil.setPosition(d, p1);
        d.style.width = bw + 'px';
        d.style.height = bh + 'px';
        d.style.backgroundSize = bw + 'px ' + bh * RADAR_BANDS + 'px';
        d.style.backgroundPosition = '0 ' + -bh * i + 'px';
      });
    }
    var bar = api.shield(L.DomUtil.create('div', 'map-bar map-radar-bar', el));
    bar.innerHTML = '<button type="button" class="map-bar-btn" data-r="play" aria-label="播放"><span class="i i-play"></span></button>'
      + '<div class="map-years-mid"><b>雷達回波</b><input type="range" min="0" step="1" aria-label="時間"></div>'
      + '<button type="button" class="map-bar-btn" data-r="x" aria-label="關閉雷達回波"><span class="i i-x"></span></button>';
    el.classList.add('has-radar');
    var range = bar.querySelector('input'), label = bar.querySelector('b'), playBtn = bar.querySelector('[data-r="play"]');
    function show(i) {
      if (!frames[i]) return;
      at = i;
      var u = 'url(' + frames[i].url + ')';
      bands.forEach(function (d) { d.style.backgroundImage = u; });
      range.value = String(i);
      label.textContent = '雷達回波 ' + obsTime(frames[i].at).slice(-5);
    }
    function stop() { clearInterval(playing); playing = 0; playBtn.innerHTML = '<span class="i i-play"></span>'; playBtn.setAttribute('aria-label', '播放'); }
    function play() {
      if (frames.length < 2) return;
      playBtn.innerHTML = '<span class="i i-pause"></span>';
      playBtn.setAttribute('aria-label', '暫停');
      if (at >= frames.length - 1) show(0);
      playing = setInterval(function () { show(at >= frames.length - 1 ? 0 : at + 1); }, 700);
    }
    range.addEventListener('input', function () { stop(); show(Number(range.value)); });
    bar.addEventListener('click', function (event) {
      var b = event.target.closest('[data-r]');
      if (!b) return;
      if (b.getAttribute('data-r') === 'x') api.setLayer('radar', false);
      else if (playing) stop();
      else play();
    });
    function load() {
      json('/api/cwa/radar').then(function (d) {
        if (dead) return;
        var latest = at < 0 || at === frames.length - 1;
        frames = d.frames || [];
        box = d.bounds;
        frames.forEach(function (f) { new Image().src = f.url; }); // 先載入，播放時不閃
        range.max = String(Math.max(0, frames.length - 1));
        range.disabled = frames.length < 2;
        playBtn.disabled = frames.length < 2;
        place();
        if (!frames.length) { say('雷達回波暫時沒有資料'); return; }
        if (latest && !playing) show(frames.length - 1);
      }, function () { if (!dead) say(offline() || '雷達回波暫時無法取得'); });
    }
    map.on('zoomend viewreset', place);
    load();
    var timer = setInterval(load, 300000);
    return {
      remove: function () {
        dead = true;
        stop();
        clearInterval(timer);
        map.off('zoomend viewreset', place);
        root.remove();
        source.remove();
        bar.remove();
        el.classList.remove('has-radar');
      }
    };
  }

  /* 河川水質（環境部，每月採樣）：q＝[測站代碼, 名稱, 緯度, 經度, RPI|null, 採樣日期, 河川, 流域, 縣市鄉鎮, [[日期, RPI]…], {DO, BOD5, SS, NH3_N}]。
   * 河川污染分類指標 RPI：2.0 以下未（稍）受污染、2.0–3.0 輕度、3.1–6.0 中度、6.0 以上嚴重。 */
  function rpiLevel(v) { return v == null ? 'none' : v > 6 ? 1 : v > 3 ? 2 : v > 2 ? 3 : 'ok'; }
  var RPI_NAME = { ok: '未（稍）受污染', 3: '輕度污染', 2: '中度污染', 1: '嚴重污染' };
  var WQ_ITEMS = [['DO', '溶氧', 'mg/L'], ['BOD5', '生化需氧量', 'mg/L'], ['SS', '懸浮固體', 'mg/L'], ['NH3_N', '氨氮', 'mg/L']];
  function rpiCard(api, q, pin) {
    var c = api.card({ title: q[1], sub: (q[6] ? q[6] + '・' : '') + '河川水質測站', at: [q[2], q[3]], pin: pin, kind: 'rpi' });
    var lv = rpiLevel(q[4]);
    c.row('i-quality', q[4] == null ? '暫無資料' : 'RPI <b class="mc-big">' + fixed(q[4], 1) + '</b>'
      + (RPI_NAME[lv] ? '<span class="mc-chip is-' + lv + '">' + RPI_NAME[lv] + '</span>' : ''));
    var hist = (q[9] || []).filter(function (p) { return typeof p[1] === 'number'; });
    if (hist.length >= 3) c.row('i-chart', spark(hist, [6, 3, 2], ''));
    var items = WQ_ITEMS.filter(function (it) { return q[10] && q[10][it[0]] != null; });
    if (items.length) c.row('i-drop', items.map(function (it) { return it[1] + ' ' + q[10][it[0]] + ' ' + it[2]; }).join('<br>'));
    if (q[5]) c.row('i-clock', esc(q[5].replace(/-/g, '/')) + ' 採樣');
  }

  /* 放流口（環境部水污染源許可與申報）：o＝[事業/放流口, 事業名稱, 緯度, 經度, 承受水體, 事業編號, 近三年裁處次數, 最近裁處日期, 許可種類, 申報懸浮固體, 申報期間迄]。 */
  function outletCard(api, o, pin) {
    var c = api.card({ title: o[1], sub: '放流口' + (o[4] ? '・排入' + o[4] : ''), at: [o[2], o[3]], pin: pin, kind: 'outlet' });
    c.row('i-outlet', esc(o[8] || '許可') + (o[9] != null ? '<br><small>申報懸浮固體 ' + o[9] + ' mg/L' + (o[10] ? '（' + esc(o[10].replace(/-/g, '/')) + ' 止）' : '') + '</small>' : ''));
    if (!o[6]) { c.row('i-shield', '近三年沒有水污染裁處'); return; }
    var list = c.row('i-alert');
    json('/api/moenv/penalty?ems=' + encodeURIComponent(o[5])).then(function (d) {
      var items = d.items || [];
      if (!c.alive()) return;
      c.fill(list, '<b>近三年水污染裁處 ' + o[6] + ' 次</b>' + items.slice(0, 5).map(function (p) {
        return '<br><small>' + esc(p.date.replace(/-/g, '/')) + (p.money ? '・' + Number(p.money).toLocaleString() + ' 元' : '') + (p.by ? '・' + esc(p.by) : '')
          + (p.fact ? '<br>' + esc(p.fact.length > 90 ? p.fact.slice(0, 90) + '…' : p.fact) : '') + '</small>';
      }).join(''));
    }).catch(function () { c.fill(list, '近三年水污染裁處 ' + o[6] + ' 次（最近 ' + esc(o[7]) + '）'); });
  }

  /* 河川揚塵（環境部，每小時 PM10）：d＝[測站代碼, 名稱, 緯度, 經度, PM10, 觀測時間, 縣市鄉鎮, 風速]。分級取空氣品質指標 PM10 的級距。 */
  function dustLevel(v) { return v == null ? 'none' : v >= 255 ? 1 : v >= 126 ? 2 : v >= 55 ? 3 : 'ok'; }
  function dustCard(api, d, pin) {
    var c = api.card({ title: d[1], sub: '河川揚塵監測' + (d[6] ? '・' + d[6] : ''), at: [d[2], d[3]], pin: pin, kind: 'dust' });
    c.row('i-dust', d[4] == null ? '暫無資料' : 'PM10 <b class="mc-big">' + fixed(d[4], 0) + '</b> μg/m³' + (d[7] != null ? '<br><small>風速 ' + d[7] + ' 公尺／秒</small>' : ''));
    if (d[5]) c.row('i-clock', '觀測於 ' + esc(obsTime(d[5].replace(' ', 'T'))));
  }

  /* 土壤及地下水污染場址（環境部，列管中）：s＝[代碼, 名稱, 緯度, 經度, 類型, 污染物, 管制類別, 公告日期, 縣市鄉鎮, 面積 m²]。 */
  function soilCard(api, s, pin) {
    var c = api.card({ title: s[1], sub: [s[6], s[4]].filter(Boolean).join('・'), at: [s[2], s[3]], pin: pin, kind: 'soil' });
    if (s[5]) c.row('i-soil', esc(s[5]).replace(/；/g, '<br>'));
    c.row('i-clock', (s[7] ? esc(s[7].replace(/-/g, '/')) + ' 公告' : '') + (s[9] ? '<br><small>面積 ' + Math.round(s[9]).toLocaleString() + ' 平方公尺</small>' : ''));
  }

  /* 河岸景點（觀光署，離河道 300 公尺內）：s＝[代碼, 名稱, 緯度, 經度, 圖片, 簡介, 縣市鄉鎮, 河川, 離河道公尺]。 */
  function spotCard(api, s, pin) {
    var media = s[4] ? '<div class="mc-media"><img alt="' + esc(s[1]) + '" src="' + esc(s[4]) + '" referrerpolicy="no-referrer"><p>圖片暫時無法取得</p></div>' : '';
    var c = api.card({ title: s[1], sub: '河岸景點' + (s[7] ? '・' + s[7] + (s[8] > 0 ? ' ' + s[8] + ' 公尺' : '') : ''), at: [s[2], s[3]], pin: pin, media: media, kind: 'spot' });
    var box = c.el.querySelector('.mc-media');
    if (box) box.querySelector('img').addEventListener('error', function () { box.classList.add('is-error'); });
    if (s[5]) c.row('i-info', esc(s[5]));
    if (s[6]) c.row('i-pin', esc(s[6]));
  }
  /* 封溪護漁（農業部各縣市公告）：溪名或範圍提到這條河的。 */
  function fishBan(c, river, row) {
    return json('/api/eco/fishban?river=' + encodeURIComponent(river)).then(function (d) {
      var items = d.items || [];
      if (!items.length || !c.alive()) { if (row) row.remove(); return; }
      var html = '封溪護漁 ' + items.length + ' 處' + items.slice(0, 3).map(function (b) {
        return '<br><small>' + esc(b.county + (b.area || '') + ' ' + b.stream) + '・' + esc(b.period) + '</small>';
      }).join('');
      if (row) c.fill(row, html); else c.row('i-cat-fish', html);
    }).catch(function () { if (row) row.remove(); });
  }
  /* 附近物種（TBIA，一公里內；座標經模糊化）：最常記錄的、保育類、魚類。 */
  function names(list, n) { return list.slice(0, n).map(function (s) { return esc(s.name); }).join('、') + (list.length > n ? '…' : ''); }
  function ecoRow(c, at, row) {
    json('/api/eco/near?lat=' + at.lat.toFixed(4) + '&lon=' + at.lon.toFixed(4)).then(function (e) {
      if (!e.species || !c.alive()) { row.remove(); return; }
      c.fill(row, '附近物種 ' + e.species + ' 種<small>（一公里內 ' + e.records.toLocaleString() + ' 筆紀錄）</small><br><small>' + names(e.top, 6) + '</small>'
        + (e.protected.length ? '<br><small>保育類：' + names(e.protected, 5) + '</small>' : '')
        + (e.fish.length ? '<br><small>魚類：' + names(e.fish, 5) + '</small>' : '')
        + '<br><small>' + credit('臺灣生物多樣性資訊聯盟', 'https://tbiadata.tw/') + '</small>');
    }).catch(function () { row.remove(); });
  }

  /* 河川巡守路線（環境部，水環境巡守隊的巡檢路線；線上沒有隊名）：一次畫完，用 canvas。 */
  function routeLayer(api) {
    var map = api.map, color = getComputedStyle(document.documentElement).getPropertyValue('--patrol').trim() || '#1f9d84';
    var group = L.layerGroup([], { attribution: MOENV }).addTo(map), dead = false, retry = 0, renderer = L.canvas({ padding: 0.3 });
    function load() {
      json('/api/moenv/routes').then(function (d) {
        if (dead) return;
        if (d.loading) { retry = setTimeout(load, 5000); return; }
        group.clearLayers();
        (d.lines || []).forEach(function (line) {
          L.polyline(line, { renderer: renderer, color: color, weight: 3, opacity: 0.85, interactive: false }).addTo(group);
        });
      }, function () { if (!dead) say(offline() || '巡守路線暫時無法取得'); });
    }
    load();
    return { remove: function () { dead = true; clearTimeout(retry); group.remove(); } };
  }

  /* 河濱自行車道（交通部 TDX，各縣市沿河的路線）：z11 以上依畫面範圍向伺服器要，用 canvas 畫；點路線開卡片。 */
  var BIKE_Z = 11;
  function bikeLayer(api) {
    var map = api.map, color = getComputedStyle(document.documentElement).getPropertyValue('--bike').trim() || '#3f8a2e';
    var group = L.layerGroup([], { attribution: TDX }).addTo(map), dead = false, retry = 0, box = null, renderer = L.canvas({ padding: 0.3 });
    function load() {
      clearTimeout(retry);
      if (map.getZoom() < BIKE_Z) { box = null; group.clearLayers(); return; }
      box = map.getBounds().pad(0.5);
      json('/api/tdx/bike' + bboxQ(box)).then(function (d) {
        if (dead) return;
        if (d.loading) { retry = setTimeout(load, 5000); return; }
        group.clearLayers();
        (d.routes || []).forEach(function (r) {
          L.polyline(r.lines, { renderer: renderer, color: color, weight: 4, opacity: 0.9 })
            .on('click', function (e) { L.DomEvent.stopPropagation(e); bikeCard(api, r, e.latlng); }).addTo(group);
        });
      }, function () { if (!dead) say(offline() || '自行車道暫時無法取得'); });
    }
    function moved() {
      if (map.getZoom() < BIKE_Z ? box : !box || !box.contains(map.getBounds())) load();
    }
    if (map.getZoom() < BIKE_Z) say('放大地圖後顯示');
    map.on('moveend', moved);
    load();
    return { remove: function () { dead = true; clearTimeout(retry); map.off('moveend', moved); group.remove(); } };
  }
  /* r＝{ name, place, len（公尺）, river, box, lines }。 */
  function bikeCard(api, r, at) {
    var c = api.card({ title: r.name, sub: '自行車道' + (r.river ? '・' + r.river : ''), at: [at.lat, at.lng], kind: 'bike' });
    if (r.len) c.row('i-bike', '全長 ' + (r.len >= 1000 ? (r.len / 1000).toFixed(1) + ' 公里' : r.len + ' 公尺'));
    if (r.place) c.row('i-pin', esc(r.place));
  }

  /* ---------- 民間與公民科學 ---------- */
  function mediaImg(src, alt, fallback) {
    return src ? '<div class="mc-media"><img alt="' + esc(alt) + '" src="' + esc(src) + '" referrerpolicy="no-referrer"><p>' + fallback + '</p></div>' : '';
  }
  function mediaError(c) {
    var box = c.el.querySelector('.mc-media');
    if (box) box.querySelector('img').addEventListener('error', function () { box.classList.add('is-error'); });
  }
  function ymd(d) { return String(d || '').slice(0, 10).replace(/-/g, '/'); }

  /* 台灣河溪守護網（台灣河溪網協會）：民眾與河溪團體上傳的河川現況與進階調查，CC BY-NC 4.0，標示作者與來源。
   * r＝[代碼, 標題, 緯度, 經度, 類別, 拍攝日期, 作者, 相片, 原頁, 流域, 說明, [[項目, 內容]…]]。 */
  function iriverCard(api, r, pin) {
    var c = api.card({ title: r[1], sub: '民間紀錄・' + r[4], at: [r[2], r[3]], pin: pin, media: mediaImg(r[7], r[1], '相片暫時無法取得'), kind: 'civic' });
    mediaError(c);
    if (r[10]) c.row('i-info', esc(r[10]));
    if (r[11] && r[11].length) c.row('i-river', r[11].map(function (x) { return '<small>' + esc(x[0]) + '</small> ' + esc(x[1]); }).join('<br>'));
    c.row('i-clock', ymd(r[5]) + ' 拍攝' + (r[9] ? '・' + esc(r[9]) : ''));
    c.row('i-user', esc(r[6] || '匿名') + '<br><small>' + (r[8] ? link(r[8], '在台灣河溪守護網看') + '・' : '') + 'CC BY-NC 4.0</small>');
  }

  /* iNaturalist（瀏覽器直連，v2 只取需要的欄位）：研究級、有相片的觀察；只顯示 CC 授權的相片，其餘給連結。
   * o＝[代碼, 中文名, 緯度, 經度, 學名, 觀察日, 觀察者, 相片, 授權, 頁面]。 */
  var INAT_API = 'https://api.inaturalist.org/v2/observations?';
  var INAT_FIELDS = '(id:!t,uri:!t,observed_on:!t,location:!t,user:(login:!t,name:!t),taxon:(name:!t,preferred_common_name:!t),photos:(url:!t,license_code:!t))';
  function inatRow(o) {
    var ll = String(o.location || '').split(','), t = o.taxon || {}, p = (o.photos || [])[0] || {}, u = o.user || {};
    if (ll.length !== 2) return null;
    return ['in:' + o.id, t.preferred_common_name || '', +ll[0], +ll[1], t.name || '', o.observed_on || '', u.name || u.login || '',
      p.url ? p.url.replace('/square.', '/medium.') : '', p.license_code || '', o.uri || ''];
  }
  function inatRows(box) {
    var q = 'nelat=' + box.getNorth().toFixed(3) + '&nelng=' + box.getEast().toFixed(3) + '&swlat=' + box.getSouth().toFixed(3) + '&swlng=' + box.getWest().toFixed(3)
      + '&quality_grade=research&photos=true&per_page=200&locale=zh-TW&order_by=observed_on&fields=' + INAT_FIELDS;
    return cached(INAT_API + q, 600000).then(function (d) { return (d.results || []).map(inatRow).filter(Boolean); });
  }
  function ccLabel(code) { return code ? 'CC ' + String(code).replace(/^cc-?/i, '').toUpperCase() : ''; }
  function inatCard(api, o, pin) {
    var c = api.card({ title: o[1] || o[4], sub: '公民觀察・iNaturalist', at: [o[2], o[3]], pin: pin,
      media: o[8] ? mediaImg(o[7], o[1] || o[4], '相片暫時無法取得') : '', kind: 'inat' });
    mediaError(c);
    if (o[1] && o[4]) c.row('i-eco', '<i>' + esc(o[4]) + '</i>');
    c.row('i-clock', ymd(o[5]) + ' 觀察・' + esc(o[6]));
    c.row('i-link', link(o[9], '在 iNaturalist 看') + (o[8] ? '<br><small>相片 ' + ccLabel(o[8]) + '・' + esc(o[6]) + '</small>' : ''));
  }

  /* eBird 賞鳥熱點（離河川 500 公尺內）：h＝[地點代碼, 名稱, 緯度, 經度, 累計物種, 最近紀錄, 河川]；點開再要近 30 天的鳥種。 */
  function birdNames(items, n) { return items.slice(0, n).map(function (b) { return esc(b.name); }).join('、') + (items.length > n ? '…' : ''); }
  function hotspotCard(api, h, pin) {
    var c = api.card({ title: h[1], sub: '賞鳥熱點' + (h[6] ? '・' + h[6] : ''), at: [h[2], h[3]], pin: pin, kind: 'bird' });
    c.row('i-bird', '累計 ' + h[4] + ' 種' + (h[5] ? '<br><small>最近紀錄 ' + ymd(h[5]) + '</small>' : ''));
    var row = c.row('i-clock');
    json('/api/civic/hotspot?id=' + encodeURIComponent(h[0])).then(function (d) {
      if (!d.species || !c.alive()) { row.remove(); return; }
      c.fill(row, '近 30 天 ' + d.species + ' 種<br><small>' + birdNames(d.items, 12) + '</small>');
    }).catch(function () { row.remove(); });
    c.row('i-link', link('https://ebird.org/hotspot/' + encodeURIComponent(h[0]), '在 eBird 看'));
  }

  /* 開放街圖的親水設施（離河川 300 公尺內）：a＝[代碼, 名稱, 緯度, 經度, 種類]。 */
  var OSM_KIND = { toilets: '廁所', drinking_water: '飲水', shelter: '休憩亭', bicycle_rental: '自行車租借', viewpoint: '觀景點', picnic_site: '野餐區', slipway: '下水坡道' };
  function osmRows(box) { return fresh('/api/civic/osm' + bboxQ(box), 600000, 'rows'); }
  function osmCard(api, a, pin) {
    var kind = OSM_KIND[a[4]] || '設施';
    var c = api.card({ title: a[1] || kind, sub: (a[1] ? kind + '・' : '') + '親水設施', at: [a[2], a[3]], pin: pin, kind: 'osm' });
    c.row('i-link', link('https://www.openstreetmap.org/node/' + String(a[0]).replace('osm:', ''), '在開放街圖看') + '<br><small>© OpenStreetMap 貢獻者（ODbL）</small>');
  }

  /* 聽見這裡：iNaturalist 有錄音的觀察（三公里內）與 xeno-canto 錄音（十公里內，附聲譜圖）。保留所有權利的不播放，只給連結。 */
  function soundHTML(x) {
    var src = x.src === 'xc' ? 'xeno-canto' : 'iNaturalist';
    return '<div class="mc-sound"><b>' + esc(x.name || x.sci) + '</b> <small>' + (x.dist != null ? dist(x.dist) + '・' : '') + esc(ymd(x.date)) + '</small>'
      + (x.sono ? '<img class="mc-sono" alt="" src="' + esc(x.sono) + '" loading="lazy">' : '')
      + (x.audio ? '<audio controls preload="none" src="' + esc(x.audio) + '"></audio>' : '')
      + '<small>' + esc(x.by) + '・' + (x.lic ? esc(x.lic) : '保留所有權利') + '・' + link(x.page, x.audio ? src : '在 ' + src + ' 聽') + '</small></div>';
  }
  /* 能播的在前；兩個來源都有時各至少一筆（xeno-canto 附聲譜圖）。 */
  function pickSounds(list, n) {
    var all = (list || []).slice().sort(function (a, b) { return (b.audio ? 1 : 0) - (a.audio ? 1 : 0); });
    var xc = all.filter(function (x) { return x.src === 'xc'; }), inat = all.filter(function (x) { return x.src !== 'xc'; });
    return inat.slice(0, xc.length ? n - 1 : n).concat(xc).slice(0, n);
  }
  function nearSounds(at) { return cached('/api/civic/sounds?lat=' + at.lat.toFixed(4) + '&lon=' + at.lon.toFixed(4), 600000); }
  function soundRow(c, at, row) {
    nearSounds(at).then(function (d) {
      var items = pickSounds(d.items, 3);
      if (!items.length || !c.alive()) { row.remove(); return; }
      c.fill(row, '聽見這裡' + items.map(soundHTML).join(''));
    }).catch(function () { row.remove(); });
  }
  /* 聽見這裡（卡片）：list 省略時查 at 附近。 */
  function soundCard(api, at, list) {
    var c = api.card({ title: '聽見這裡', sub: '自然聲音', at: [at.lat, at.lon], kind: 'sound' }), row = c.row('i-sound');
    (list ? Promise.resolve({ items: list }) : nearSounds(at)).then(function (d) {
      if (!c.alive()) return;
      var items = pickSounds(d.items, 6);
      c.fill(row, items.length ? items.map(soundHTML).join('') : '附近還沒有錄音');
    }).catch(function () { c.fill(row, offline() || '聲音暫時無法取得'); });
    return c;
  }
  /* 近 30 天鳥況（eBird，三公里內）。 */
  function birdsCard(api, at) {
    var c = api.card({ title: '近 30 天鳥況', sub: '三公里內・eBird', at: [at.lat, at.lon], kind: 'bird' }), row = c.row('i-bird');
    json('/api/civic/birds?lat=' + at.lat.toFixed(4) + '&lon=' + at.lon.toFixed(4)).then(function (d) {
      if (!c.alive()) return;
      c.fill(row, d.species ? d.species + ' 種<br><small>' + d.items.map(function (b) { return esc(b.name) + ' ' + ymd(b.when).slice(5); }).join('、') + '</small><br><small>' + EBIRD + '</small>'
        : '近 30 天沒有紀錄');
    }).catch(function () { c.fill(row, offline() || '鳥況暫時無法取得'); });
    return c;
  }
  /* 聲音圖層的一段（xeno-canto）：r＝[頁面, 名稱, 緯度, 經度, 學名, 錄音者, 授權, 音檔, 聲譜圖, 日期, 類型]。 */
  var XC = credit('xeno-canto', 'https://xeno-canto.org/');
  /* 自然聲音的列：xeno-canto 的錄音，以及本站的公開錄音（r[11]＝rivereye：專門模型聽出的物種，從聽到的那一秒開始播）。 */
  var SOUND_TIER = { confirmed: '確認', likely: '很可能', maybe: '可能' };
  function xcCard(api, r, pin) {
    if (r[11] === 'rivereye') {
      var rc = api.card({ title: r[1] || r[4], sub: '聽見・本站的紀錄', at: [r[2], r[3]], pin: pin, kind: 'sound' });
      rc.row('i-listen', '<div class="mc-sound"><b>' + esc(r[1] || r[4]) + '</b> <small>' + esc(SOUND_TIER[r[13]] || '') + (r[14] ? '・還聽到 ' + r[14] + ' 種' : '') + '・' + esc(ymd(r[9])) + '</small>'
        + '<img class="mc-sono" alt="" src="' + esc(r[8]) + '" loading="lazy"><audio controls preload="none" src="' + esc(r[7]) + '#t=' + (Number(r[12]) || 0) + '"></audio>'
        + '<small>物種由專門的聲音辨識模型推測</small></div>');
      if (r[4]) rc.row('i-eco', '<i>' + esc(r[4]) + '</i>');
      var rid = String(r[0]).replace(/^\/r\//, '');
      if (window.RiverEyeApp) rc.action('看這則紀錄', 'i-record', function () { RiverEyeApp.openReport(rid); });
      return;
    }
    var c = api.card({ title: r[1] || r[4], sub: '自然聲音・xeno-canto', at: [r[2], r[3]], pin: pin, kind: 'sound' });
    c.row('i-sound', soundHTML({ src: 'xc', name: '', sci: '', by: r[5], lic: r[6], page: r[0], audio: r[7], sono: r[8], date: r[9] }).replace('<b></b> ', ''));
    if (r[4] && r[1] !== r[4]) c.row('i-eco', '<i>' + esc(r[4]) + '</i>');
  }
  /* 附近的開放授權相片（維基共享資源，一公里內；瀏覽器直連）。 */
  function commonsRow(c, at, row) {
    var u = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=geosearch&ggscoord=' + at.lat.toFixed(5) + '%7C' + at.lon.toFixed(5)
      + '&ggsradius=1000&ggsnamespace=6&ggslimit=12&prop=imageinfo&iiprop=url%7Cextmetadata&iiurlwidth=160&iiextmetadatafilter=Artist%7CLicenseShortName';
    cached(u, 3600000).then(function (d) {
      var pages = Object.keys((d.query || {}).pages || {}).map(function (k) { return d.query.pages[k]; })
        .filter(function (p) { return p.imageinfo && p.imageinfo[0].thumburl && /\.(jpe?g|png|webp)$/i.test(p.title); }).slice(0, 6);
      if (!pages.length || !c.alive()) { row.remove(); return; }
      c.fill(row, '附近的相片<div class="mc-thumbs">' + pages.map(function (p) {
        var i = p.imageinfo[0], m = i.extmetadata || {}, by = String((m.Artist || {}).value || '').replace(/<[^>]*>/g, '').trim();
        return '<a href="' + esc(i.descriptionurl) + '" target="_blank" rel="noopener" title="' + esc((by ? by + '・' : '') + ((m.LicenseShortName || {}).value || '')) + '">'
          + '<img alt="" src="' + esc(i.thumburl) + '" loading="lazy"></a>';
      }).join('') + '</div><small>維基共享資源・依各檔授權</small>');
    }).catch(function () { row.remove(); });
  }
  /* 公民觀察一公里內的物種（iNaturalist 研究級，多的在前）。 */
  function inatRow2(c, at, row) {
    cached('https://api.inaturalist.org/v1/observations/species_counts?lat=' + at.lat.toFixed(4) + '&lng=' + at.lon.toFixed(4)
      + '&radius=1&quality_grade=research&locale=zh-TW&per_page=8', 3600000).then(function (d) {
      if (!d.total_results || !c.alive()) { row.remove(); return; }
      c.fill(row, '公民觀察 ' + d.total_results + ' 種<small>（一公里內）</small><br><small>' + d.results.map(function (x) {
        return esc(x.taxon.preferred_common_name || x.taxon.name);
      }).join('、') + (d.total_results > d.results.length ? '…' : '') + '</small><br><small>' + INAT + '</small>');
    }).catch(function () { row.remove(); });
  }
  /* 河川卡片的維基百科介紹（名稱要是河川條目；支流的條目要提到所屬流域，避免同名的別條河）。 */
  function wikiRow(c, name, basin) {
    var row = c.row('i-info');
    fetch('https://zh.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(name), { headers: { 'Accept-Language': 'zh-TW' } }).then(function (r) {
      return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status));
    }).then(function (w) {
      var text = w.extract || '';
      if (!c.alive() || w.type !== 'standard' || !/[河溪川圳]/.test(name) || !text || (basin && basin !== name && text.indexOf(basin) < 0)) { row.remove(); return; }
      c.fill(row, esc(text.length > 150 ? text.slice(0, 150) + '…' : text) + '<br><small>' + link(((w.content_urls || {}).mobile || {}).page || 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(name), '維基百科') + '・CC BY-SA 4.0</small>');
    }).catch(function () { row.remove(); });
  }

  /* ---------- 圖層 ---------- */
  var icons = {};
  function icon(cls) {
    if (icons[cls]) return icons[cls];
    if (/\bis-rivereye\b/.test(cls)) { // 本站自己的錄音：與回報點位同一種大圖釘（map.js 的 .pt）
      return (icons[cls] = L.divIcon({ className: 'pt pt--sound', iconSize: [56, 66], iconAnchor: [28, 63], html: '<span class="pt-pin"><span class="i i-listen"></span></span>' }));
    }
    return (icons[cls] = L.divIcon({ className: cls, iconSize: [24, 24] }));
  }
  var MIN_Z = 10;
  /* 水位站：依警戒狀態上色；全臺尺度太擠，MIN_Z 以上才顯示全部，達到警戒的任何層級都顯示、蓋在上面。每五分鐘更新。 */
  function stationLayer(api) {
    var map = api.map, always = L.layerGroup([], { attribution: WRA }).addTo(map), rest = L.layerGroup(), dead = false;
    function zoomed() {
      if (map.getZoom() >= MIN_Z) rest.addTo(map);
      else rest.remove();
    }
    function draw() {
      hydro().then(function (d) {
        if (dead) return;
        always.clearLayers();
        rest.clearLayers();
        d.stations.forEach(function (s) {
          var alert = STATE[s[7]];
          L.marker([s[3], s[4]], { icon: icon('pt-st is-' + s[7]), title: s[1], keyboard: false, zIndexOffset: alert ? 4000 : 0 })
            .on('click', function () { stationCard(api, s, false); }).addTo(alert ? always : rest);
        });
      }, function () { if (!dead) say(offline() || '水情資料暫時無法取得'); });
    }
    if (map.getZoom() < MIN_Z) say('放大地圖後顯示');
    map.on('zoomend', zoomed);
    zoomed();
    draw();
    var timer = setInterval(draw, 300000);
    return { remove: function () { dead = true; clearInterval(timer); map.off('zoomend', zoomed); always.remove(); rest.remove(); } };
  }
  /* 大量點位（/api/gov/{src 或 id}，或 rows(範圍) 自己給；列的 [2]、[3] 是緯度、經度）：只畫畫面內（四周多留兩成）的點，移動後增減；
   * minZ 以下只畫 always(列) 為真的點（例如有積水的感測器），那些點蓋在上面，其餘聚合成數字泡泡；bubble: false 不聚合（沒積水的感測器沒有資訊）。
   * bbox：量大的圖層只要畫面附近的（四周多留 pad）。 */
  function govLayer(def) {
    return function (api) {
      var map = api.map, group = L.layerGroup([], { attribution: def.attr }).addTo(map), shown = {}, rows = [], dead = false, retry = 0, box = null;
      var bubbles = L.layerGroup().addTo(map);
      function cluster(z, b) {
        bubbles.clearLayers();
        if (def.bbox || def.bubble === false || z >= def.minZ || !rows.length) return;
        var cells = {}, size = 72;
        rows.forEach(function (r) {
          if ((def.always && def.always(r)) || !b.contains([r[2], r[3]])) return;
          var pt = map.project([r[2], r[3]], z), k = Math.floor(pt.x / size) + ':' + Math.floor(pt.y / size);
          var c = cells[k] || (cells[k] = { n: 0, lat: 0, lon: 0 });
          c.n++; c.lat += r[2]; c.lon += r[3];
        });
        Object.keys(cells).forEach(function (k) {
          var c = cells[k], at = [c.lat / c.n, c.lon / c.n], d = c.n < 10 ? 26 : c.n < 100 ? 32 : 40;
          L.marker(at, { icon: L.divIcon({ className: 'pt-cl ' + (def.cl || ''), html: '<span>' + c.n.toLocaleString() + '</span>', iconSize: [d, d] }), keyboard: false, title: def.name + ' ' + c.n })
            .on('click', function () { map.flyTo(at, Math.min(def.minZ, z + 3)); }).addTo(bubbles);
        });
      }
      function draw() {
        if (dead) return;
        var z = map.getZoom(), b = map.getBounds().pad(0.2), keep = {};
        cluster(z, b);
        rows.forEach(function (r) {
          if ((z >= def.minZ || (def.always && def.always(r))) && b.contains([r[2], r[3]])) keep[r[0]] = r;
        });
        Object.keys(shown).forEach(function (id) {
          if (keep[id] !== shown[id].row) { group.removeLayer(shown[id]); delete shown[id]; }
        });
        Object.keys(keep).forEach(function (id) {
          if (shown[id]) return;
          var r = keep[id], top = def.always && def.always(r), ic = def.pin(r);
          var m = L.marker([r[2], r[3]], { icon: typeof ic === 'string' ? icon(ic) : ic, title: r[1], keyboard: false, zIndexOffset: top ? 4000 : 0 })
            .on('click', function () { def.card(api, r, false); });
          m.row = r;
          shown[id] = m.addTo(group);
        });
      }
      function load() {
        var q = '';
        if (def.bbox) {
          if (map.getZoom() < def.minZ) { box = null; rows = []; draw(); return; }
          box = map.getBounds().pad(def.pad || 0.5);
          q = bboxQ(box);
        }
        (def.rows ? def.rows(box) : gov(def.src || def.id, q)).then(function (list) {
          if (dead) return;
          rows = list;
          draw();
          if (list.loading) { retry = setTimeout(load, 5000); return; }
          if (!list.length) say(def.name + '暫時沒有資料');
        }, function () { if (!dead) say(offline() || def.name + '暫時無法取得'); });
      }
      if (map.getZoom() < def.minZ && def.bbox) say('放大地圖後顯示');
      function moved() {
        if (def.bbox && (!box ? map.getZoom() >= def.minZ : map.getZoom() < def.minZ || !box.contains(map.getBounds()))) load();
        else draw();
      }
      map.on('moveend', moved);
      load();
      var timer = setInterval(load, def.every || 300000);
      return { remove: function () { dead = true; clearInterval(timer); clearTimeout(retry); map.off('moveend', moved); group.remove(); bubbles.remove(); } };
    };
  }
  var resIcons = {};
  /* 圖層 id 與 map.js 的疊加層（OVERLAYS）共用開關狀態，不可重複（例如淹水潛勢是 flood，淹水感測是 wet）。
   * group 是 map.js 面板的組（GROUPS：live 即時水情、quality 水質與污染、life 生態與公民觀察、leisure 親水休閒），與疊加層混排。 */
  var LAYERS = [
    { id: 'cams', group: 'live', name: '監視影像', icon: 'i-cctv', minZ: 12, card: cameraCard, attr: WRA + '、' + MOA + '、' + TDX, cl: 'is-cam',
      pin: function (c) { return 'pt-cam i-cctv is-' + c[5]; } },
    { id: 'radar', group: 'live', name: '雷達回波', icon: 'i-radar', need: 'cwa', add: radarLayer },
    { id: 'rain', group: 'live', name: '雨量站', icon: 'i-rain', need: 'cwa', minZ: 12, card: rainCard, attr: CWA,
      always: function (r) { return rainLevel(r) !== 'ok'; }, pin: function (r) { var l = rainLevel(r); return 'pt-st pt-sm is-' + (l === 'ok' ? 'none' : l); } },
    { id: 'stations', group: 'live', name: '水位站', icon: 'i-gauge', add: stationLayer },
    { id: 'wet', group: 'live', src: 'flood', name: '淹水感測', icon: 'i-flood', minZ: 14, bubble: false, card: floodCard, attr: WRA + '（' + CIOT + '）',
      always: function (f) { return f[4] > 0; }, pin: function (f) { return 'pt-st pt-sm is-' + wetLevel(f[4]); } },
    { id: 'sewer', off: true, group: 'live', name: '雨水下水道', icon: 'i-gauge', minZ: 15, bubble: false, card: sewerCard, attr: credit('內政部國土管理署', 'https://www.nlma.gov.tw/') + '（' + CIOT + '）',
      always: function (s) { return sewerLevel(s[5]) !== 'ok'; }, pin: function (s) { return 'pt-st pt-sm is-' + sewerLevel(s[5]); } },
    { id: 'reservoir', group: 'live', name: '水庫', icon: 'i-drop', minZ: 7, card: reservoirCard, attr: WRA, cl: 'is-res',
      pin: function (r) {
        if (r[4] == null) return 'pt-st pt-sm is-none'; // 攔河堰等沒有蓄水資料
        var k = resLevel(r[4]) + ':' + Math.round(r[4]);
        return resIcons[k] || (resIcons[k] = L.divIcon({ className: 'pt-res is-' + resLevel(r[4]), html: Math.round(r[4]) + '%', iconSize: [44, 22] }));
      } },
    { id: 'gwell', off: true, group: 'live', name: '地下水位', icon: 'i-wave', minZ: 12, card: wellCard, every: 1800000, attr: WRA, cl: 'is-well', pin: function () { return 'pt-ic i-wave is-well'; } },
    { id: 'rpi', group: 'quality', name: '河川水質', icon: 'i-quality', need: 'moenv', minZ: 7, card: rpiCard, attr: MOENV,
      pin: function (q) { return 'pt-st is-' + rpiLevel(q[4]); } },
    { id: 'outlet', group: 'quality', name: '放流口', icon: 'i-outlet', need: 'moenv', minZ: 13, bbox: true, card: outletCard, every: 3600000, attr: MOENV,
      pin: function (o) { return 'pt-st pt-sm is-' + (o[6] ? 2 : 'outlet'); } },
    { id: 'soil', off: true, group: 'quality', name: '污染場址', icon: 'i-soil', need: 'moenv', minZ: 11, card: soilCard, every: 3600000, attr: MOENV, cl: 'is-soil', pin: function () { return 'pt-ic i-soil is-soil'; } },
    { id: 'dust', off: true, group: 'quality', name: '河川揚塵', icon: 'i-dust', need: 'moenv', minZ: 7, card: dustCard, attr: MOENV, pin: function (d) { return 'pt-st is-' + dustLevel(d[4]); } },
    { id: 'routes', group: 'quality', name: '巡守路線', icon: 'i-team', need: 'moenv', add: routeLayer },
    { id: 'ebird', group: 'life', name: '賞鳥熱點', icon: 'i-bird', need: 'ebird', minZ: 11, card: hotspotCard, every: 3600000, attr: EBIRD, cl: 'is-bird',
      pin: function () { return 'pt-ic i-bird is-bird'; } },
    { id: 'sounds', group: 'life', name: '自然聲音', icon: 'i-sound', minZ: 11, card: xcCard, every: 3600000, attr: XC + '・聽見河唱', cl: 'is-sound',
      pin: function (r) { return r && r[11] === 'rivereye' ? 'pt-ic i-listen is-sound is-rivereye' : 'pt-ic i-sound is-sound'; } },
    { id: 'inat', group: 'life', name: '公民觀察', icon: 'i-eco', minZ: 13, bbox: true, pad: 0.2, rows: inatRows, card: inatCard, every: 3600000, attr: INAT,
      pin: function () { return 'pt-ic i-eco is-inat'; } },
    { id: 'iriver', group: 'life', name: '民間紀錄', icon: 'i-photos', minZ: 10, card: iriverCard, every: 3600000, attr: IRIVER + '（CC BY-NC 4.0）', cl: 'is-civic',
      pin: function () { return 'pt-ic i-photos is-civic'; } },
    { id: 'spots', off: true, group: 'leisure', name: '河岸景點', icon: 'i-spot', minZ: 12, bbox: true, card: spotCard, every: 3600000, attr: credit('交通部觀光署', 'https://media.taiwan.net.tw/'),
      pin: function () { return 'pt-ic i-spot is-spot'; } },
    { id: 'bike', off: true, group: 'leisure', name: '自行車道', icon: 'i-bike', need: 'tdx', add: bikeLayer },
    { id: 'osm', off: true, group: 'leisure', name: '親水設施', icon: 'i-bench', minZ: 15, bbox: true, pad: 0.1, rows: osmRows, card: osmCard, every: 3600000, attr: OSM,
      pin: function () { return 'pt-ic i-bench is-osm'; } }
  ].map(function (d) {
    return { id: d.id, off: d.off, group: d.group, name: d.name, icon: d.icon, need: d.need, on: false, add: d.add || govLayer(d) };
  });
  /* 要金鑰的來源（氣象署 cwa、環境部 moenv、交通部 tdx、eBird、xeno-canto）沒啟用時，相依的圖層不列在面板，也不載入。 */
  var status = cached('/api/gov/status', 600000).catch(function () { return {}; });
  status.then(function (s) { LAYERS.forEach(function (d) { if (d.need && !s[d.need]) d.hidden = true; }); });
  LAYERS.forEach(function (d) {
    if (!d.need) return;
    var add = d.add;
    d.add = function (api) {
      var live = null, off = false;
      status.then(function (s) { if (!off && s[d.need]) live = add(api); });
      return { remove: function () { off = true; if (live) live.remove(); } };
    };
  });

  /* ---------- 災害示警：篩選列最前面的晶片（有生效中的示警才出現），點開是清單 ---------- */
  function until(t) {
    var d = Date.parse(t);
    return isNaN(d) ? '' : obsTime(new Date(d + 8 * 3600000).toISOString()) + ' 止';
  }
  function alertCard(api, a) {
    var c = api.card({ title: a.title, sub: [a.sender, a.event, a.note].filter(Boolean).join('・'), kind: 'alert' });
    c.row('i-clock', esc(until(a.to)) || '生效中');
    if (a.desc && a.desc !== a.title) c.row('i-info', esc(a.desc));
    if (a.instr) c.row('i-shield', esc(a.instr));
    if (a.areas && a.areas.length) c.row('i-pin', esc(a.areas.join('、')));
    if (/^https:\/\//.test(a.web || '')) c.row('i-link', '<a class="mc-link" href="' + esc(a.web) + '" target="_blank" rel="noopener">發布機關的說明</a>');
  }
  function alertRow(c, api, a) {
    var r = c.row('i-alert', '<button type="button" class="mc-link">' + esc(a.title) + '</button><br><small>' + esc([a.sender, until(a.to)].filter(Boolean).join('・')) + '</small>');
    r.classList.add('mc-alert', 'is-' + a.level);
    r.querySelector('.mc-link').addEventListener('click', function () { alertCard(api, a); });
    return r;
  }
  function alertList(api, items) {
    var c = api.card({ title: '示警', sub: items.length + ' 則生效中', kind: 'alerts' });
    items.forEach(function (a) { alertRow(c, api, a); });
    c.row('i-info', '<small>來源：' + credit('國家災害防救科技中心示警平台', 'https://alerts.ncdr.nat.gov.tw/') + '</small>');
  }
  function alerts(api, chip) {
    if (!chip) return;
    var items = [];
    function update() {
      alertsData().then(function (list) {
        items = list;
        if (list.loading) setTimeout(update, 5000);
        chip.hidden = !list.length;
        if (!list.length) return;
        chip.className = 'map-alert is-' + list[0].level;
        chip.innerHTML = '<span class="i i-alert"></span>示警<span>' + list.length + '</span>';
      }).catch(noop);
    }
    chip.addEventListener('click', function () { if (items.length) alertList(api, items); });
    update();
    setInterval(update, 120000);
  }
  /* 這個鄉鎮的示警：CAP 的地區代碼是縣市 5 碼或鄉鎮 7 碼（國土測繪中心 townCode 的前 7 碼），更細的以鄉鎮碼開頭。 */
  function alertsFor(town, county) {
    return alertsData().then(function (list) {
      return list.filter(function (a) {
        return (a.codes || []).some(function (code) { return code === county || code === town || code.indexOf(town) === 0; });
      });
    });
  }

  /* ---------- 整條河：高亮河道線、縮放到範圍，卡片列出長度、注入、河口與管理機關 ---------- */
  function showRiver(api, name, basin, box) {
    var c = api.card({ title: name, sub: basin ? basin + '流域' : '', kind: 'river' });
    if (box) api.fitBox(box);
    function shape(b) {
      return json('/api/rivers/shape?name=' + encodeURIComponent(name) + '&basin=' + encodeURIComponent(b)).then(function (d) {
        if (!c.alive()) return;
        var bounds = api.highlight(d.lines);
        if (!box) api.map.fitBounds(bounds, { padding: [40, 40] });
        if (d.basin !== basin) c.sub(d.basin ? d.basin + '流域' : '');
      });
    }
    // 由座標推得的流域與河道線分組的流域偶爾不同：找不到時改用搜尋結果裡同名的第一條
    shape(basin).catch(function (e) {
      if (e.status !== 404) throw e;
      return json('/api/find?q=' + encodeURIComponent(name)).then(function (d) {
        var hit = (d.items || []).filter(function (x) { return x.kind === 'river' && x.main === name; })[0];
        if (!hit) throw e;
        box = hit.box;
        api.fitBox(box);
        basin = hit.basin;
        return shape(hit.basin);
      });
    }).catch(function () { if (c.alive()) say('暫時無法顯示這條河'); });
    json('/api/rivers?q=' + encodeURIComponent(name) + '&limit=20').then(function (d) {
      var same = (d.items || []).filter(function (x) { return x.name === name; });
      var r = same.filter(function (x) { return (x.basin_name || '').replace(/流域$/, '') === basin; })[0] || (same.length === 1 ? same[0] : null);
      if (!r || !c.alive()) return;
      if (r.main_length) c.row('i-ruler', '主流長度 ' + r.main_length + ' 公里');
      if (r.parent_name) c.row('i-river', '注入' + esc(r.parent_name));
      if (r.estuary) c.row('i-pin', '河口：' + esc(r.estuary));
      if (r.authority) c.row('i-shield', esc(r.authority));
    }).catch(noop);
    if (window.RiverEyeRiver && !document.querySelector('#mapView.is-touring')) c.action('導覽', 'i-route', function () { RiverEyeRiver.tour(name, basin); });
    c.action('河川名片', 'i-river', function () { if (window.RiverEyeApp) RiverEyeApp.show('river', { push: true, river: { name: name, basin: basin } }); });
    c.action('問這條河', 'i-spark', function () { if (window.RiverEyeApp) RiverEyeApp.ask({ ctx: { kind: 'river', river: name, basin: basin } }); });
    fishBan(c, name, null);
    wikiRow(c, name, basin);
    // 環境部：這條河的水質測站（污染重的在前）與流域的水環境巡守隊
    status.then(function (s) {
      if (!s.moenv) return;
      gov('rpi').then(function (list) {
        var on = list.filter(function (q) { return q[6] === name; }).sort(function (a, b) { return (b[4] || 0) - (a[4] || 0); });
        if (!on.length || !c.alive()) return;
        var row = c.row('i-quality', '河川水質 ' + on.length + ' 站' + on.slice(0, 3).map(function (q) {
          var lv = rpiLevel(q[4]);
          return '<br><button type="button" class="mc-link" data-q="' + esc(q[0]) + '">' + esc(q[1]) + '</button> <small>RPI ' + fixed(q[4], 1) + (RPI_NAME[lv] ? ' ' + RPI_NAME[lv] : '') + '</small>';
        }).join(''));
        row.querySelectorAll('[data-q]').forEach(function (b) {
          b.addEventListener('click', function () {
            var q = on.filter(function (x) { return x[0] === b.getAttribute('data-q'); })[0];
            api.map.setView([q[2], q[3]], Math.max(api.map.getZoom(), 14));
            rpiCard(api, q, true);
          });
        });
      }).catch(noop);
      if (basin) json('/api/moenv/patrol?basin=' + encodeURIComponent(basin)).then(function (d) {
        if (!d.teams || !c.alive()) return;
        c.row('i-team', '水環境巡守隊 ' + d.teams + ' 隊・' + Math.round(d.people).toLocaleString() + ' 人<br><small>'
          + d.items.slice(0, 5).map(function (t) { return esc(t.name); }).join('、') + (d.teams > 5 ? '…' : '') + '</small>');
      }).catch(noop);
    });
  }

  /* ---------- 這裡是哪裡 ----------
   * 先排好各列（骨架），各來源回來就填，沒有就移除。標題是縣市鄉鎮村里（國土測繪中心），沒有就留座標。 */
  function xml(url) {
    return fetch(url).then(function (r) { return r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status)); })
      .then(function (t) { return new DOMParser().parseFromString(t, 'application/xml'); });
  }
  function tag(doc, name) { var n = doc.getElementsByTagName(name)[0]; return n ? n.textContent.trim() : ''; }
  function nearest(rows, at, maxM) {
    var best = null, bd = maxM;
    rows.forEach(function (r) { var d = meters(at.lat, at.lon, r[2], r[3]); if (d <= bd) { bd = d; best = r; } });
    return best ? { row: best, d: bd } : null;
  }
  function here(at, c, api) {
    var st = api.google(), lat = at.lat.toFixed(6), lon = at.lon.toFixed(6), q = 'lat=' + lat + '&lon=' + lon;
    var rows = {
      alert: c.row('i-alert'),
      wx: c.row('i-weather'),
      addr: st.address ? c.row('i-pin') : null,
      elev: st.elevation ? c.row('i-mountain') : null,
      sect: c.row('i-border'),
      river: c.row('i-river'),
      water: c.row('i-gauge'),
      rain: c.row('i-rain'),
      tide: c.row('i-wave'),
      rpi: c.row('i-quality'),
      outlet: c.row('i-outlet'),
      flood: c.row('i-flood'),
      cam: c.row('i-cctv'),
      eco: c.row('i-eco'),
      ban: c.row('i-cat-fish'),
      civic: c.row('i-photos'),
      inat: c.row('i-eco'),
      bird: c.row('i-bird'),
      sound: c.row('i-sound'),
      photo: c.row('i-image')
    };
    ecoRow(c, at, rows.eco);
    inatRow2(c, at, rows.inat);
    soundRow(c, at, rows.sound);
    commonsRow(c, at, rows.photo);
    gov('iriver').then(function (list) {
      var near = list.filter(function (r) { return meters(at.lat, at.lon, r[2], r[3]) <= 1000; });
      if (!near.length || !c.alive()) { drop(rows.civic); return; }
      var n = nearest(near, at, 1000).row;
      c.fill(rows.civic, '民間紀錄 ' + near.length + ' 筆<small>（一公里內）</small><br><button type="button" class="mc-link">' + esc(n[1]) + '</button>'
        + '<br><small>' + IRIVER + '</small>');
      rows.civic.querySelector('.mc-link').addEventListener('click', function () { iriverCard(api, n, true); });
    }).catch(function () { drop(rows.civic); });
    status.then(function (s) {
      if (!s.ebird) throw new Error('off');
      return json('/api/civic/birds?' + q);
    }).then(function (d) {
      if (!d.species || !c.alive()) { drop(rows.bird); return; }
      c.fill(rows.bird, '近 30 天鳥況 ' + d.species + ' 種<small>（三公里內）</small><br><small>' + birdNames(d.items, 10) + '</small><br><small>' + EBIRD + '</small>');
    }).catch(function () { drop(rows.bird); });
    c.row('i-locate', lat + ', ' + lon, lat + ', ' + lon);
    var twdText = '', twd = c.row('i-locate', null, function () { return twdText; });
    function drop(row) { if (row) row.remove(); }

    xml(NLSC_API + 'TownVillagePointQuery1/' + lon + '/' + lat + '/4326').then(function (d) {
      var name = [tag(d, 'ctyName'), tag(d, 'townName'), tag(d, 'villageName')].join('');
      if (name && c.alive()) c.title(name);
      var code = tag(d, 'townCode'), town = code.slice(0, 7), county = tag(d, 'ctyCode');
      if (!town) throw new Error('town');
      forecast(code);
      return alertsFor(town, county).then(function (list) {
        if (!list.length || !c.alive()) { drop(rows.alert); return; }
        rows.alert.remove(); // 換成每則一列，排在最前面
        var first = c.body.firstChild;
        list.forEach(function (a) { c.body.insertBefore(alertRow(c, api, a), first); });
      }).catch(function () { drop(rows.alert); });
    }).catch(function () { drop(rows.alert); drop(rows.wx); });
    /* 鄉鎮預報：接下來的時段（氣象署綜合描述的前三句：天氣、降雨機率、溫度）。 */
    function forecast(code) {
      status.then(function (s) {
        if (!s.cwa) throw new Error('off');
        return json('/api/cwa/forecast?town=' + encodeURIComponent(code));
      }).then(function (f) {
        var slot = (f.slots || [])[0];
        if (!slot || !c.alive()) { drop(rows.wx); return; }
        var desc = (slot.desc || slot.weather || '').split('。').filter(Boolean).slice(0, 3).join('・');
        c.fill(rows.wx, esc(desc) + '<br><small>天氣預報 ' + esc(obsTime(slot.from).slice(-5)) + '–' + esc(obsTime(slot.to).slice(-5)) + '</small>');
      }).catch(function () { drop(rows.wx); });
    }
    status.then(function (s) {
      if (!s.cwa) throw new Error('off');
      return gov('rain');
    }).then(function (list) {
      var n = nearest(list, at, 10000);
      if (!n || !c.alive()) { drop(rows.rain); return; }
      var r = n.row, name = rainName(r);
      c.fill(rows.rain, '最近雨量站 <button type="button" class="mc-link">' + esc(r[1]) + '</button> ' + dist(n.d)
        + '<br><small>1 小時 ' + fixed(r[5], 1) + '・24 小時 ' + fixed(r[7], 1) + ' 毫米' + (name ? '・' + name : '') + '</small>');
      rows.rain.querySelector('.mc-link').addEventListener('click', function () { rainCard(api, r, true); });
    }).catch(function () { drop(rows.rain); });
    xml(NLSC_API + 'TownVillagePointQuery/' + lon + '/' + lat + '/4326').then(function (d) {
      var sect = tag(d, 'sectName'), office = tag(d, 'officeName');
      if (sect) c.fill(rows.sect, esc(sect) + (office ? '<br><small>' + esc(office) + '地政事務所</small>' : ''));
      else drop(rows.sect);
    }).catch(function () { drop(rows.sect); });

    if (st.address || st.elevation) json('/api/geo/here?' + q).then(function (d) {
      if (d.address_off) st.address = false;
      if (d.elevation_off) st.elevation = false;
      if (d.address) c.fill(rows.addr, esc(d.address)); else drop(rows.addr);
      if (d.elevation != null) c.fill(rows.elev, '海拔 ' + d.elevation + ' 公尺'); else drop(rows.elev);
      if (d.address || d.elevation != null) c.google();
    }, function (e) {
      if (e.off) st.address = st.elevation = false;
      drop(rows.addr);
      drop(rows.elev);
    });

    json('/api/river-info?' + q).then(function (d) {
      var r = d.river || {}, sp = d.spatial || {}, basin = ((d.basin || {}).names || [])[0] || '', dike = d.dike || {};
      if (d.twd97) { twdText = d.twd97[0] + ', ' + d.twd97[1]; c.fill(twd, 'TWD97 ' + twdText); } else drop(twd);
      if (!r.name || !(sp.distance_to_river_m >= 0) || sp.distance_to_river_m > 3000) { drop(rows.river); drop(rows.ban); return; }
      fishBan(c, r.name, rows.ban);
      var notes = [sp.inside_channel ? '在河道內' : '距河道 ' + dist(sp.distance_to_river_m)];
      if (dike.name && dike.distance_m >= 0 && dike.distance_m <= 300) notes.push(esc(dike.name));
      if (r.authority) notes.push(esc(r.authority));
      c.fill(rows.river, '<b>' + esc(r.name) + '</b>' + (basin ? '（' + esc(basin) + '流域）' : '') + '<br><small>' + notes.join('・') + '</small>'
        + '<br><button type="button" class="mc-link">顯示整條河</button>');
      rows.river.querySelector('.mc-link').addEventListener('click', function () { showRiver(api, r.name, basin, null); });
    }).catch(function () { drop(rows.river); drop(rows.ban); drop(twd); });

    json('/api/hydro?' + q).then(function (d) {
      var w = d.water_level || {};
      if (w.station && w.station_distance_m >= 0 && w.station_distance_m <= 20000) {
        var now = '暫無即時資料';
        if (typeof w.water_level_m === 'number') {
          now = '水位 ' + w.water_level_m.toFixed(2) + ' 公尺';
          var m3 = w.margin_to_level_3_m, m2 = w.margin_to_level_2_m;
          if (typeof m3 === 'number') now += m3 > 0 ? '・距三級警戒 ' + m3.toFixed(2) + ' 公尺' : '・已達三級警戒';
          else if (typeof m2 === 'number') now += m2 > 0 ? '・距二級警戒 ' + m2.toFixed(2) + ' 公尺' : '・已達二級警戒';
        }
        c.fill(rows.water, '最近水位站 <b>' + esc(w.station) + '</b> ' + dist(w.station_distance_m) + '<br><small>' + now + '</small>');
      } else drop(rows.water);
    }).catch(function () { drop(rows.water); });

    // 潮汐（離海岸 15 公里內）：接下來的三次滿潮、乾潮
    status.then(function (s) {
      if (!s.cwa) throw new Error('off');
      return json('/api/cwa/tide?lat=' + lat + '&lon=' + lon);
    }).then(function (t) {
      if (!t.name || !c.alive()) { drop(rows.tide); return; }
      var now = Date.now(), today = (t.days[0] || {}).date, next = [];
      t.days.forEach(function (day) {
        day.events.forEach(function (e) {
          if (Date.parse(e.at) > now && next.length < 3) next.push((day.date === today ? '' : '明天 ') + e.tide + ' ' + e.at.slice(11, 16));
        });
      });
      if (!next.length) { drop(rows.tide); return; }
      c.fill(rows.tide, '潮汐 ' + esc(t.name) + ' ' + dist(t.dist) + '<br><small>' + esc(next.join('・')) + (t.days[0].range ? '（' + esc(t.days[0].range) + '潮）' : '') + '</small>');
    }).catch(function () { drop(rows.tide); });
    status.then(function (s) {
      if (!s.moenv) throw new Error('off');
      return gov('rpi');
    }).then(function (list) {
      var n = nearest(list, at, 5000);
      if (!n || !c.alive()) { drop(rows.rpi); return; }
      var q = n.row, lv = rpiLevel(q[4]);
      c.fill(rows.rpi, '最近水質測站 <button type="button" class="mc-link">' + esc(q[1]) + '</button> ' + dist(n.d)
        + '<br><small>RPI ' + fixed(q[4], 1) + (RPI_NAME[lv] ? '・' + RPI_NAME[lv] : '') + (q[5] ? '・' + esc(q[5].slice(5).replace('-', '/')) + ' 採樣' : '') + '</small>');
      rows.rpi.querySelector('.mc-link').addEventListener('click', function () { rpiCard(api, q, true); });
    }).catch(function () { drop(rows.rpi); });
    status.then(function (s) {
      if (!s.moenv) throw new Error('off');
      return gov('outlet', bboxQ(L.latLngBounds([at.lat - 0.0095, at.lon - 0.0105], [at.lat + 0.0095, at.lon + 0.0105])));
    }).then(function (list) {
      var near = list.filter(function (o) { return meters(at.lat, at.lon, o[2], o[3]) <= 1000; });
      if (!near.length || !c.alive()) { drop(rows.outlet); return; }
      var bad = near.filter(function (o) { return o[6] > 0; }).length;
      c.fill(rows.outlet, '一公里內有 ' + near.length + ' 個放流口' + (bad ? '<br><small>其中 ' + bad + ' 家近三年曾因水污染被裁處</small>' : '')
        + '<br><button type="button" class="mc-link">在地圖上顯示</button>');
      rows.outlet.querySelector('.mc-link').addEventListener('click', function () {
        api.map.setView([at.lat, at.lon], Math.max(api.map.getZoom(), 14));
        api.setLayer('outlet', true);
      });
    }).catch(function () { drop(rows.outlet); });

    gov('flood').then(function (list) {
      var n = nearest(list, at, 1000);
      if (!n || !c.alive()) { drop(rows.flood); return; }
      var f = n.row;
      c.fill(rows.flood, '最近淹水感測器 <button type="button" class="mc-link">' + esc(f[1]) + '</button> ' + dist(n.d)
        + '<br><small>' + (f[4] > 0 ? '積水 ' + fixed(f[4], 0) + ' 公分' : '無積水') + (f[5] ? '・' + esc(obsTime(f[5])) : '') + '</small>');
      rows.flood.querySelector('.mc-link').addEventListener('click', function () { floodCard(api, f, true); });
    }).catch(function () { drop(rows.flood); });

    gov('cams').then(function (list) {
      var n = nearest(list, at, 5000);
      if (!n || !c.alive()) { drop(rows.cam); return; }
      c.fill(rows.cam, '最近監視影像 <button type="button" class="mc-link">' + esc(n.row[1]) + '</button> ' + dist(n.d));
      rows.cam.querySelector('.mc-link').addEventListener('click', function () { cameraCard(api, n.row, true); });
    }).catch(function () { drop(rows.cam); });
  }

  /* ---------- 這一帶有什麼：地圖底部的摘要列（z11 以上，隨視野更新） ----------
   * 伺服器數畫面裡各類資料的筆數（/api/area），聲音、鳥況、公民觀察另查畫面中心附近（各有快取）。點一下就開那個圖層、打開最近的一筆。 */
  var AREA = {
    river: { icon: 'i-route' }, // 附近的河：點了開始河川導覽（river.js）
    wet: { icon: 'i-flood', warn: true, text: function (x) { return '積水 ' + x.n + ' 處'; }, layer: 'wet', src: 'flood', card: floodCard },
    stations: { icon: 'i-gauge', layer: 'stations' },
    sound: { icon: 'i-sound', text: function (x) { return x.n + ' 段聲音'; } },
    birds: { icon: 'i-bird', text: function (x) { return x.n + ' 種鳥'; } },
    cams: { icon: 'i-cctv', text: function (x) { return x.n + ' 支即時影像'; }, layer: 'cams', src: 'cams', card: cameraCard },
    iriver: { icon: 'i-photos', text: function (x) { return x.n + ' 筆民間紀錄'; }, layer: 'iriver', src: 'iriver', card: iriverCard },
    inat: { icon: 'i-eco', text: function (x) { return x.n.toLocaleString() + ' 種生物'; }, layer: 'inat' },
    ebird: { icon: 'i-bird', text: function (x) { return x.n + ' 個賞鳥點'; }, layer: 'ebird', src: 'ebird', card: hotspotCard },
    reservoir: { icon: 'i-drop', text: function (x) { return x.n + ' 座水庫'; }, layer: 'reservoir', src: 'reservoir', card: reservoirCard },
    rpi: { icon: 'i-quality', layer: 'rpi', src: 'rpi', card: rpiCard },
    outlet: { icon: 'i-outlet', text: function (x) { return x.n + ' 個放流口'; }, layer: 'outlet' },
    reports: { icon: 'i-camera', text: function (x) { return x.n + ' 則紀錄'; } }
  };
  var AREA_ORDER = ['river', 'wet', 'stations', 'sound', 'birds', 'cams', 'iriver', 'inat', 'ebird', 'reservoir', 'rpi', 'outlet', 'reports'];
  function byId(list, id) { return list.filter(function (r) { return String(r[0]) === String(id); })[0]; }
  function area(api, el, opts) {
    var map = api.map, seq = 0, timer = 0, items = {};
    opts = opts || {};
    function chip(id) {
      var x = items[id], d = AREA[id], text = '', warn = d.warn;
      if (id === 'river') text = '導覽' + esc(x.name);
      else if (id === 'stations') { warn = Boolean(STATE[x.state]); text = warn ? '水位' + STATE[x.state] : x.n + ' 個水位站'; }
      else if (id === 'rpi') { var lv = rpiLevel(x.value); warn = lv === 1 || lv === 2; text = 'RPI ' + fixed(x.value, 1) + (RPI_NAME[lv] ? ' ' + RPI_NAME[lv] : ''); }
      else text = d.text(x);
      return '<button type="button" class="area-chip' + (warn ? ' is-warn' : '') + (id === 'river' ? ' is-tour' : '') + '" data-area="' + id + '"><span class="i ' + d.icon + '"></span>' + text + '</button>';
    }
    function render() {
      var html = AREA_ORDER.filter(function (id) { return items[id]; }).map(chip).join('');
      if (items.river && window.RiverEyeRiver) RiverEyeRiver.prefetch(items.river.name, items.river.basin); // 「導覽河名」按下去不必等
      if (opts.ask) html = '<button type="button" class="area-chip is-ask" data-area="ask"><span class="i i-spark"></span>問這一帶</button>' + html;
      el.innerHTML = html;
      el.hidden = !html;
    }
    el.addEventListener('click', function (event) {
      var b = event.target.closest('[data-area]');
      if (!b) return;
      var id = b.getAttribute('data-area'), x = items[id], d = AREA[id], c = map.getCenter(), at = { lat: c.lat, lon: c.lng };
      if (id === 'ask') { opts.ask(at, items.river ? '地圖上的這一帶（' + items.river.name + '附近）' : '地圖上的這一帶'); return; }
      if (!x) return;
      if (id === 'river') { if (window.RiverEyeRiver) RiverEyeRiver.tour(x.name, x.basin); else showRiver(api, x.name, x.basin, null); return; }
      if (id === 'sound') { soundCard(api, at, x.list); return; }
      if (id === 'birds') { birdsCard(api, at); return; }
      if (id === 'reports') { if (opts.report && x.ref) opts.report(x.ref); return; }
      if (id === 'inat' && map.getZoom() < 13) map.setZoom(13);
      if (d.layer) api.setLayer(d.layer, true);
      if (id === 'stations' && x.ref) {
        hydro().then(function (h) { var s = byId(h.stations, x.ref); if (s) stationCard(api, s, true); }).catch(noop);
      } else if (d.card && x.ref) {
        gov(d.src).then(function (list) { var r = byId(list, x.ref); if (r) d.card(api, r, true); }).catch(noop);
      }
    });
    function load() {
      var z = map.getZoom();
      if (z < 11) { seq++; el.hidden = true; return; }
      var mine = ++seq, b = map.getBounds(), c = map.getCenter(), q = 'lat=' + c.lat.toFixed(4) + '&lon=' + c.lng.toFixed(4);
      items = {};
      json('/api/area' + bboxQ(b)).then(function (d) {
        if (mine !== seq) return;
        (d.items || []).forEach(function (x) { if (AREA[x.id]) items[x.id] = x; });
        if (d.river) items.river = { id: 'river', name: d.river.name, basin: d.river.basin };
        render();
      }).catch(function () { if (mine === seq) el.hidden = true; });
      nearSounds({ lat: c.lat, lon: c.lng }).then(function (d) {
        if (mine !== seq || !(d.items || []).length) return;
        items.sound = { id: 'sound', n: d.items.length, list: d.items };
        render();
      }).catch(noop);
      status.then(function (s) {
        if (!s.ebird) throw new Error('off');
        return cached('/api/civic/birds?' + q, 600000);
      }).then(function (d) {
        if (mine !== seq || !d.species) return;
        items.birds = { id: 'birds', n: d.species };
        render();
      }).catch(noop);
      cached('https://api.inaturalist.org/v1/observations/species_counts?nelat=' + b.getNorth().toFixed(3) + '&nelng=' + b.getEast().toFixed(3)
        + '&swlat=' + b.getSouth().toFixed(3) + '&swlng=' + b.getWest().toFixed(3) + '&quality_grade=research&per_page=0', 600000).then(function (d) {
        if (mine !== seq || !d.total_results) return;
        items.inat = { id: 'inat', n: d.total_results };
        render();
      }).catch(noop);
    }
    map.on('moveend', function () { clearTimeout(timer); timer = setTimeout(load, 400); });
    load();
  }

  /* ---------- 本站搜尋 ---------- */
  var find = {
    query: function (text) { return json('/api/find?q=' + encodeURIComponent(text)).then(function (d) { return d.items || []; }); },
    pick: function (x, api) {
      if (x.kind === 'river') { showRiver(api, x.name, x.basin, x.box); return; }
      if (x.kind === 'camera' || x.kind === 'reservoir') {
        gov(x.kind === 'camera' ? 'cams' : 'reservoir').then(function (list) {
          var r = list.filter(function (y) { return y[0] === x.id; })[0];
          if (!r) return;
          api.map.setView([r[2], r[3]], Math.max(api.map.getZoom(), x.kind === 'camera' ? 15 : 13));
          (x.kind === 'camera' ? cameraCard : reservoirCard)(api, r, true);
        }).catch(function () { say(offline() || '資料暫時無法取得'); });
        return;
      }
      hydro().then(function (d) {
        var s = d.stations.filter(function (y) { return y[0] === x.id; })[0];
        if (!s) return;
        api.map.setView([s[3], s[4]], Math.max(api.map.getZoom(), 15));
        stationCard(api, s, true);
      }).catch(function () { say(offline() || '水情資料暫時無法取得'); });
    }
  };

  window.RiverEyeMapInfo = { layers: LAYERS, ready: status, here: here, find: find, alerts: alerts, area: area,
    river: showRiver, sounds: soundCard, birds: birdsCard, camera: cameraCard, civic: iriverCard, hotspot: hotspotCard };
})();
