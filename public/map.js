/* map.js：互動地圖引擎（Leaflet 1.9.4，vendored 在 public/leaflet/，BSD-2-Clause，授權在 leaflet.LICENSE）。
 * 只管地圖本身——底圖與疊加層、圖層面板、時光機與對比、搜尋列、資訊卡、測量、街景模式、目前位置、點位群聚與熱度——
 * 不認識回報業務；本站資料（水情圖層、這裡是哪裡、本站搜尋）由呼叫端以 opts.layers／opts.here／opts.find 接進來（map-info.js）。
 * Leaflet 第一次需要地圖時才載入。國土測繪中心 WMTS 免申請、須標示來源、不得大量下載；底圖圖磚由 sw.js 網路優先快取。其他機關的 WMS 與中研院歷史地圖同樣免申請、各自標示來源。
 * Google 圖層與搜尋見「Google」一節。 */
(function () {
  'use strict';
  var NLSC = 'https://wmts.nlsc.gov.tw/wmts/{layer}/default/GoogleMapsCompatible/{z}/{y}/{x}';
  var NLSC_CAPS = 'https://wmts.nlsc.gov.tw/wmts?SERVICE=WMTS&REQUEST=GetCapabilities';
  var ATTR = '<a href="https://maps.nlsc.gov.tw/" target="_blank" rel="noopener">© 內政部國土測繪中心</a>';
  var SINICA = 'https://gis.sinica.edu.tw/tileserver/file-exists.php?img={layer}-{z}-{x}-{y}';
  /* 其他機關的圖資服務（免申請、開放跨來源）。
   * 水利署：ArcGIS REST 匯出（不用它的 WMS：WMS 的樣式把分級文字印滿圖面；REST 可用動態圖層關掉標籤）。圖層代碼由服務目錄
   * 依名稱推導（存七天），圖例用它的 /legend（每個分級的色票與文字）。
   * 地質調查：WMS，只給 EPSG:4326（Leaflet 換算 bbox；圖磚範圍內的變形看不出來）。 */
  var ARC = { url: 'https://maps.wra.gov.tw/arcgis/rest/services/WMS/GIC_WMS/MapServer', key: 'rivereye-map-arc',
    attr: '<a href="https://gic.wra.gov.tw/" target="_blank" rel="noopener">© 經濟部水利署</a>' };
  var WMS = {
    geo: { url: 'https://geomap.gsmma.gov.tw/mapguide/mapagent/mapagent.fcgi', epsg4326: true,
      attr: '<a href="https://www.gsmma.gov.tw/" target="_blank" rel="noopener">© 經濟部地質調查及礦業管理中心</a>' }
  };
  var BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  var SINICA_ATTR = '<a href="https://gis.sinica.edu.tw/tileserver/" target="_blank" rel="noopener">© 中研院人社中心臺灣百年歷史地圖（CC BY-NC）</a>';
  var COVER = [[18, 114], [28, 126]]; // 只在臺灣與周邊海域發圖磚請求；範圍外由 CSS 鋪海面色
  var TAIWAN = [[21.9, 120], [25.3, 122]];
  var BASE_KEY = 'rivereye-map-base';
  var VIEW_KEY = 'rivereye-map-view';
  var LAYERS_KEY = 'rivereye-map-layers';
  var VARIANT_KEY = 'rivereye-map-variant';
  var GROUPS_KEY = 'rivereye-map-groups';
  var TIMELINE_KEY = 'rivereye-map-timeline';
  var RECENT_KEY = 'rivereye-map-recent';
  var CLUSTER_MAX = 14; // 這個層級以下，擠在一起的點位併成數字泡泡

  /* 地圖類型。國土測繪中心圖層附最大原生層級（實測；超過就放大最後一層）；歷年影像與歷史地圖見「時光機」。
   * sea：圖磚範圍外與載入前的底色；invert：深色模式加反相濾鏡（Google 不加濾鏡，深色由地圖樣式處理）。 */
  var TYPES = [
    { id: 'emap', name: '電子地圖', nlsc: [['EMAP', 19]], sea: '#a5dcf1', invert: true },
    { id: 'photo', name: '正射影像', nlsc: [['PHOTO2', 19]] },
    { id: 'terrain', name: '地形', nlsc: [['MOI_SHADERMAP', 15], ['EMAP12', 19]], sea: '#a5dcf1' },
    { id: 'gray', name: '灰階', nlsc: [['EMAP01', 19]], sea: '#e4e6e7', invert: true },
    { id: 'g-road', name: 'Google 地圖', google: { mapType: 'roadmap' }, sea: '#f2f4f5' },
    { id: 'g-sat', name: 'Google 衛星', google: { mapType: 'satellite', layerTypes: ['layerRoadmap'] } },
    { id: 'g-terrain', name: 'Google 地形', google: { mapType: 'terrain', layerTypes: ['layerRoadmap'] }, sea: '#f2f4f5' }
  ];
  /* 疊加層，依面板分組排列。nlsc／wms 擇一；z 是 nlsc 圖層的最大原生層級（實測），minZ 是開始顯示的層級；
   * pane：shade 以相乘疊在底圖上（陰影圖是不透明灰階）。variants：同一圖層的情境（WMS layers 名稱）；legend：顯示來源的圖例。
   * Google 疊加層計入圖磚用量、不記住。id 與呼叫端的資料圖層（opts.layers）共用開關狀態，不可重複。
   * off：不列在面板與「全部開啟」，只留給站內的連結打開（河川名片的「在地圖上看」）。 */
  var GROUPS = [['points', ''], ['live', '即時水情'], ['quality', '水質與污染'], ['life', '生態與公民觀察'], ['leisure', '親水休閒'], ['hazard', '災害潛勢'],
    ['water', '水利設施'], ['geo', '地形地質'], ['land', '標示與土地'], ['google', 'Google']]; // 依「想看什麼」分；呼叫端的資料圖層以 group 放進同一組，points 組名＝opts.points.name
  var OVERLAYS = [
    { id: 'flood', group: 'hazard', name: '淹水潛勢', icon: 'i-flood', arc: true, opacity: 0.75, legend: true,
      variants: [['150mm_6hr', '6 小時 150 毫米'], ['250mm_6hr', '6 小時 250 毫米'], ['350mm_6hr', '6 小時 350 毫米'],
        ['200mm_12hr', '12 小時 200 毫米'], ['300mm_12hr', '12 小時 300 毫米'], ['400mm_12hr', '12 小時 400 毫米'],
        ['200mm_24hr', '24 小時 200 毫米'], ['350mm_24hr', '24 小時 350 毫米'], ['500mm_24hr', '24 小時 500 毫米'], ['650mm_24hr', '24 小時 650 毫米']],
      variant: '500mm_24hr', layers: function (v) { return 'flood_' + v; } },
    { id: 'liquefy', off: true, group: 'hazard', name: '土壤液化', icon: 'i-wave', nlsc: [['SoilLiquefaction', 16]], opacity: 0.6 },
    { id: 'slide', off: true, group: 'hazard', name: '山崩地滑', icon: 'i-slide', nlsc: [['GeoSensitive2', 16]], opacity: 0.7 },
    { id: 'geosens', off: true, group: 'hazard', name: '地質敏感區', icon: 'i-alert', nlsc: [['GeoSensitive', 16]], opacity: 0.6 },
    { id: 'fault', off: true, group: 'hazard', name: '活動斷層', icon: 'i-fault', wms: { src: 'geo', layers: 'WMS/25K_Geomap_fault_2021' } },
    { id: 'shelter', off: true, group: 'hazard', name: '避難收容所', icon: 'i-shelter', nlsc: [['SHELTERS', 18]] },
    { id: 'water', off: true, group: 'water', name: '水利用地', icon: 'i-drop', nlsc: [['LUIMAP04', 17]], opacity: 0.75 },
    { id: 'rivzone', group: 'water', name: '河川區域', icon: 'i-river', arc: 'RIVREGLN' },
    { id: 'dike', group: 'water', name: '堤防', icon: 'i-dike', arc: 'rivdike' },
    { id: 'gate', off: true, group: 'water', name: '水門抽水站', icon: 'i-gate', arc: 'DIKEGATE,PUMP_DRAIN', legend: { DIKEGATE: '水門', PUMP_DRAIN: '抽水站' } },
    { id: 'section', off: true, group: 'water', name: '河川斷面', icon: 'i-ruler', arc: 'rcrossec,RCROSPIL', minZ: 13 },
    { id: 'protect', off: true, group: 'water', name: '水源保護區', icon: 'i-shield', arc: 'TWQPROT', opacity: 0.8 },
    { id: 'bare', off: true, group: 'water', name: '河川裸露地', icon: 'i-sand', arc: '114nfp_bareland', opacity: 0.75 },
    { id: 'contour', off: true, group: 'geo', name: '等高線', icon: 'i-contour', nlsc: [['MOI_CONTOUR_2', 16]] },
    { id: 'shade', off: true, group: 'geo', name: '地形陰影', icon: 'i-mountain', nlsc: [['MOI_HILLSHADE', 15]], pane: 'shade' },
    { id: 'lidar', off: true, group: 'geo', name: '地形變異', icon: 'i-terrain', nlsc: [['DDEM052', 18]], opacity: 0.8 },
    { id: 'geology', off: true, group: 'geo', name: '地質圖', icon: 'i-strata', wms: { src: 'geo', layers: 'WMS/50K_Geomap_strata' }, opacity: 0.55 },
    { id: 'spring', off: true, group: 'geo', name: '溫泉', icon: 'i-spring', wms: { src: 'geo', layers: 'WMS/Spring_2014' } },
    { id: 'labels', group: 'land', name: '中文標籤', icon: 'i-label', nlsc: [['EMAP12', 19]] },
    { id: 'bounds', group: 'land', name: '行政界', icon: 'i-border', nlsc: [['TOWN', 16], ['Village', 16, 13]] },
    { id: 'landsect', off: true, group: 'land', name: '段籍圖', icon: 'i-grid', nlsc: [['LANDSECT', 18, 13]] },
    { id: 'zoning', off: true, group: 'land', name: '使用分區', icon: 'i-zone', nlsc: [['nURBAN1', 17]], opacity: 0.55 },
    { id: 'traffic', off: true, group: 'google', name: '即時路況', icon: 'i-traffic', google: { mapType: 'roadmap', layerTypes: ['layerTraffic'], overlay: true } },
    { id: 'svlines', off: true, group: 'google', name: '街景路線', icon: 'i-streetview', google: { mapType: 'roadmap', layerTypes: ['layerStreetview'], overlay: true } },
    { id: 'glabels', off: true, group: 'google', name: 'Google 標籤', icon: 'i-label', google: { mapType: 'satellite', layerTypes: ['layerRoadmap'], overlay: true } }
  ];
  var WMS_MIN_Z = 9; // WMS 與 ArcGIS 匯出由伺服器即時繪製，全臺尺度又慢又看不出東西
  function arcNames(o, v) { return o.layers ? o.layers(v || o.variant) : o.arc; }
  var GOOGLE_MIN_Z = 12; // Google 疊加層只在這個層級以上載入（全臺尺度看不出東西，又最耗圖磚）
  var loading = null;

  function noop() {}
  function store(key, value) {
    try {
      if (value === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
    return null;
  }
  function say(text) { if (window.RiverEyeApp) RiverEyeApp.toast(text); }
  function buzz(kind) { if (window.RiverEyeApp) RiverEyeApp.buzz(kind); }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function app(name) { return window.RiverEyeApp && RiverEyeApp[name]; }

  /* leaflet.css 插在 styles.css 之前：同樣權重時站內樣式勝出。各有期限，網路卡住時明確失敗，下次再試。 */
  function fetchTag(tag, attrs) {
    return new Promise(function (resolve, reject) {
      var el = document.createElement(tag);
      var timer = setTimeout(function () { el.remove(); reject(new Error('timeout')); }, 20000);
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
      el.onload = function () { clearTimeout(timer); resolve(); };
      el.onerror = function () { clearTimeout(timer); el.remove(); reject(new Error('load')); };
      if (tag === 'link') document.head.insertBefore(el, document.querySelector('link[rel="stylesheet"]'));
      else document.head.appendChild(el);
    });
  }
  function load() {
    if (window.L) return Promise.resolve(window.L);
    if (!loading) {
      loading = Promise.all([
        fetchTag('link', { rel: 'stylesheet', href: '/leaflet/leaflet.css' }),
        fetchTag('script', { src: '/leaflet/leaflet.js' })
      ]).then(function () {
        if (!window.L) throw new Error('leaflet');
        return window.L;
      });
      loading.catch(function () { loading = null; });
    }
    return loading;
  }

  function button(cls, label, icon, text) { // text：寬螢幕在圖示旁顯示名稱（工具列第一層）
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'map-btn ' + cls;
    b.setAttribute('aria-label', label);
    b.title = label;
    b.innerHTML = '<span class="i ' + icon + '"></span>' + (text ? '<span class="map-btn-t" aria-hidden="true">' + label + '</span>' : '');
    return b;
  }
  function validView(v) { return v && isFinite(v.lat) && isFinite(v.lon) && isFinite(v.z) ? v : null; }
  function tileXY(lat, lon, z) {
    var n = Math.pow(2, z), r = lat * Math.PI / 180;
    return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)];
  }
  function nlscTile(layer, lat, lon, z) {
    var t = tileXY(lat, lon, z);
    return NLSC.replace('{layer}', layer).replace('{z}', z).replace('{y}', t[1]).replace('{x}', t[0]);
  }
  function fmtLen(m) { return m < 1000 ? Math.round(m) + ' 公尺' : (m / 1000).toFixed(m < 10000 ? 2 : 1) + ' 公里'; }
  function fmtArea(a) {
    return a < 10000 ? Math.round(a) + ' 平方公尺' : a < 1e6 ? (a / 10000).toFixed(2) + ' 公頃' : (a / 1e6).toFixed(2) + ' 平方公里';
  }
  /* 球面多邊形面積（平方公尺）。 */
  function areaOf(pts) {
    var R = 6378137, r = Math.PI / 180, s = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      s += (b.lng - a.lng) * r * (2 + Math.sin(a.lat * r) + Math.sin(b.lat * r));
    }
    return Math.abs(s * R * R / 2);
  }
  function copy(text) {
    var done = function () { say('已複製'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { say(text); });
    else say(text);
  }

  /* ---------- 時光機 ----------
   * 一條年份軸：中研院臺灣百年歷史地圖（HIST，策展）＋國土測繪中心的像片基本圖（民國 65 年起）、歷年正射影像與事件航照
   * （由 GetCapabilities 推導，約 180 KB，存七天）。各年只涵蓋部分地區：打開時以 HEAD 探測畫面中心的 z14 圖磚，只列出這裡有的
   * 年份——國土測繪中心的空白圖磚是帶 Content-Length 的小檔，有內容的分塊傳送、沒有 Content-Length。中研院的圖以範圍篩選。 */
  var HIST = [ // [圖層-格式, 排序年, 名稱, 最大原生層級, 範圍（只涵蓋局部時）[南, 西, 北, 東]]
    ['JM20K_1904-jpg', 1904, '1904 臺灣堡圖', 17],
    ['JM20K_1921-jpg', 1921, '1921 臺灣堡圖（大正版）', 17],
    ['JM25K_1921-png', 1921.1, '1921 日治地形圖', 17],
    ['JM50K_1924-jpg', 1924, '1924 日治五萬分一地形圖', 16],
    ['JM1M_1931-png', 1931, '1931 埤圳灌溉排水區域圖', 13],
    ['AM25K_1944A-png', 1944, '1944 美軍地形圖', 15],
    ['AM25K_1944B-png', 1944.1, '1944 美軍航照', 15, [21.83, 119.38, 25.33, 122.01]],
    ['TM25K_1950-png', 1950, '1950 臺灣地形圖', 17],
    ['TM50K_1956-jpg', 1956, '1956 臺灣地形圖', 16],
    ['TM25K_1966-png', 1960, '1957–69 地形圖', 15],
    ['Taiwan_Corona_1966-png', 1966, '1966 Corona 衛星影像', 15, [23.23, 119.25, 25.47, 122.32]],
    ['TM50K_1966-png', 1966.1, '1966 水利工程與水文站圖', 15],
    ['TM25K_1989-jpg', 1989, '1989 經建一版地形圖', 17],
    ['TM25K_1993-jpg', 1993, '1993 經建二版地形圖', 17],
    ['TM25K_2001-jpg', 2001, '2001 經建三版地形圖', 17],
    ['TM25K_2003-jpg', 2003, '2003 經建四版地形圖', 17]
  ].map(function (h) {
    return { id: 's:' + h[0], name: h[2], key: h[1], xyz: [[SINICA.replace('{layer}', h[0]), h[3]]], box: h[4] };
  });
  /* 國土測繪中心的時間圖層：歷年正射影像（z17 以上會混入別年的影像，限 16）、1/5000 像片基本圖、事件航照（同日多張併成一筆，
   * 以同一事件的災前航照作為探測閘門：不在事件範圍就不逐張探測）。 */
  function nlscTimeline(xml) {
    var list = [], dates = {}, gates = {}, re = /<ows:Title>([^<]*)<\/ows:Title>\s*<ows:Identifier>([^<]*)<\/ows:Identifier>/g, m, y;
    while ((m = re.exec(xml))) {
      var title = m[1], id = m[2], event = title.split('_')[0];
      if ((y = /^PHOTO(\d{4})$/.exec(id))) list.push({ id: id, name: y[1] + ' 正射影像', key: +y[1] + 0.5, nlsc: [[id, 16]] });
      else if (id === 'PHOTO1') list.push({ id: id, name: '2003–05 正射影像', key: 2003.5, nlsc: [[id, 16]] });
      else if ((y = /^TOPO05KPHOTO_(\d{3})$/.exec(id))) list.push({ id: id, name: (+y[1] + 1911) + ' 像片基本圖', key: +y[1] + 1911.3, nlsc: [[id, 18]] });
      else if ((y = /^Asrs_(\d{4})(\d\d)(\d\d)_\d+$/.exec(id))) {
        var day = y[1] + y[2] + y[3];
        if (!dates[day]) list.push(dates[day] = { id: 'Asrs_' + day, name: y[1] + '/' + y[2] + '/' + y[3] + ' ' + event + '航照', key: +y[1] + (+y[2] * 100 + +y[3]) / 10000, nlsc: [], event: event });
        dates[day].nlsc.push([id, 18]);
      } else if (/^Asrs_/.test(id) && (y = /(\d{4})_(\d{4})/.exec(title))) {
        gates[event] = id;
        list.push({ id: id, name: y[1] + '–' + y[2].slice(2) + ' ' + event + '災前航照', key: +y[2], nlsc: [[id, 18]] });
      }
    }
    list.forEach(function (e) { if (e.event) { e.gate = gates[e.event]; delete e.event; } });
    return list;
  }
  var timelineLoad = null;
  function timeline() {
    function all(list) { return list.concat(HIST).sort(function (a, b) { return a.key - b.key; }); }
    var saved = store(TIMELINE_KEY);
    if (saved && Array.isArray(saved.list) && saved.list.length && Date.now() - saved.at < 7 * 86400000) return Promise.resolve(all(saved.list));
    if (!timelineLoad) {
      timelineLoad = fetch(NLSC_CAPS, wait(10000)).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      }).then(function (xml) {
        var list = nlscTimeline(xml);
        if (!list.length) throw new Error('timeline');
        store(TIMELINE_KEY, { at: Date.now(), list: list });
        return list;
      });
      timelineLoad.catch(function () { timelineLoad = null; });
    }
    return (saved && saved.list ? timelineLoad.catch(function () { return saved.list; }) : timelineLoad.catch(function () { return []; })).then(all);
  }
  function entryById(id) {
    var saved = store(TIMELINE_KEY), list = (saved && Array.isArray(saved.list) ? saved.list : []).concat(HIST), m;
    var hit = list.filter(function (e) { return e.id === id; })[0];
    if (hit) return hit;
    if ((m = /^PHOTO(\d{4})$/.exec(id))) return { id: id, name: m[1] + ' 正射影像', nlsc: [[id, 16]] };
    if ((m = /^TOPO05KPHOTO_(\d{3})$/.exec(id))) return { id: id, name: (+m[1] + 1911) + ' 像片基本圖', nlsc: [[id, 18]] };
    return null;
  }
  function yearType(e) { return { id: 'y:' + e.id, name: e.name, nlsc: e.nlsc, xyz: e.xyz, year: true }; }
  function typeById(id) {
    if (typeof id === 'string' && id.indexOf('y:') === 0) { var e = entryById(id.slice(2)); return e ? yearType(e) : null; }
    return TYPES.filter(function (t) { return t.id === id; })[0] || null;
  }
  /* 上游沒回應時不無限等（行動網路偶爾卡住）：逾時就當作探測失敗。 */
  function wait(ms, o) {
    o = o || {};
    if (window.AbortSignal && AbortSignal.timeout) o.signal = AbortSignal.timeout(ms);
    return o;
  }
  var probeMemo = {};
  function blankTile(layer, xy) { // true＝空白；false＝有內容；null＝探測失敗（照樣列出）
    var key = layer + '/' + xy[0] + '/' + xy[1];
    if (!(key in probeMemo)) {
      probeMemo[key] = fetch(NLSC.replace('{layer}', layer).replace('{z}', 14).replace('{y}', xy[1]).replace('{x}', xy[0]), wait(5000, { method: 'HEAD' })).then(function (r) {
        var n = r.headers.get('content-length');
        return r.ok ? n != null && +n < 2000 : null;
      }, function () { delete probeMemo[key]; return null; });
    }
    return probeMemo[key];
  }
  /* 畫面中心有影像的時間圖層。 */
  function timelineAt(c) {
    var xy = tileXY(c.lat, c.lng, 14);
    return timeline().then(function (list) {
      return Promise.all(list.map(function (e) {
        if (e.box) return c.lat >= e.box[0] && c.lng >= e.box[1] && c.lat <= e.box[2] && c.lng <= e.box[3] ? e : null;
        if (!e.nlsc) return e;
        return (e.gate ? blankTile(e.gate, xy) : Promise.resolve(false)).then(function (outside) {
          if (outside === true) return null;
          return Promise.all(e.nlsc.map(function (d) { return blankTile(d[0], xy); })).then(function (b) {
            return b.some(function (x) { return x !== true; }) ? e : null;
          });
        });
      }));
    }).then(function (r) { return r.filter(Boolean); });
  }

  /* 水利署 ArcGIS：圖層名稱 → 代碼（服務目錄，存七天）與各圖層的圖例（本頁一份，第一次開圖例才抓）。 */
  var arcIndexLoad = null, arcLegendLoad = null;
  function arcIndex() {
    var saved = store(ARC.key);
    if (saved && saved.ids && Date.now() - saved.at < 7 * 86400000) return Promise.resolve(saved.ids);
    if (!arcIndexLoad) {
      arcIndexLoad = fetch(ARC.url + '?f=json').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        var ids = {};
        (d.layers || []).forEach(function (l) { ids[l.name] = l.id; });
        if (!Object.keys(ids).length) throw new Error('arc');
        store(ARC.key, { at: Date.now(), ids: ids });
        return ids;
      });
      arcIndexLoad.catch(function () { arcIndexLoad = null; });
    }
    return saved && saved.ids ? arcIndexLoad.catch(function () { return saved.ids; }) : arcIndexLoad;
  }
  function arcLegend() {
    if (!arcLegendLoad) {
      arcLegendLoad = fetch(ARC.url + '/legend?f=json').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        var byName = {};
        (d.layers || []).forEach(function (l) { byName[l.layerName] = l.legend || []; });
        return byName;
      });
      arcLegendLoad.catch(function () { arcLegendLoad = null; });
    }
    return arcLegendLoad;
  }

  /* ---------- Google ----------
   * 開關來自 RiverEyeApp.google()（/api/geo/status；沒有金鑰、額度用完都是關）。Google 底圖與疊加層只在使用者切換時
   * 載入，不記成預設。條款：畫面上有 Google 圖層就顯示 Google Maps 標誌與 viewport 版權字串；不可離線、不可自行快取
   * （sw.js 不碰）；搜尋結果只放在 Google 底圖上，離開 Google 底圖即清除。深色模式用 Google 的地圖樣式，不對圖磚加濾鏡。
   * 用量：每張開始載入的圖磚都算（瀏覽器快取命中也算），攢著回報給伺服器記帳；本頁超過 GTILE_MAX 張或連續失敗就收掉
   * 所有 Google 圖層。全站 Referrer-Policy 是 same-origin，Google 請求另外指定，金鑰的網址限制才看得到本站網域。 */
  var GTILE = 'https://tile.googleapis.com';
  var GTILE_MAX = 600;
  var GSESSION_KEY = 'rivereye-gsession';
  var REFERRER = 'strict-origin-when-cross-origin';
  var DARK_STYLE = [
    { elementType: 'geometry', stylers: [{ color: '#13232e' }] },
    { elementType: 'labels.text.fill', stylers: [{ color: '#a6b7c3' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#0c1820' }] },
    { featureType: 'poi', elementType: 'geometry', stylers: [{ color: '#162a36' }] },
    { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#14302a' }] },
    { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#23394a' }] },
    { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#3a5163' }] },
    { featureType: 'transit', elementType: 'geometry', stylers: [{ color: '#1d3242' }] },
    { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0b3550' }] },
    { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#56b2e6' }] }
  ];
  function google() { return app('google') ? RiverEyeApp.google() : Promise.resolve({}); }
  function glogo() { return isDark() ? '/gmaps-logo-dark.svg' : '/gmaps-logo.svg'; }

  var gUsed = 0, gPending = 0;
  function reportTiles() {
    if (!gPending) return;
    var body = JSON.stringify({ tiles: gPending });
    gPending = 0;
    // text/plain：sendBeacon 只接受 CORS 安全的類型；伺服器照樣當 JSON 讀。
    if (!(navigator.sendBeacon && navigator.sendBeacon('/api/geo/usage', new Blob([body], { type: 'text/plain' })))) {
      fetch('/api/geo/usage', { method: 'POST', body: body, keepalive: true }).catch(noop);
    }
  }
  function countTile() {
    gUsed++;
    if (++gPending >= 100) reportTiles();
    return gUsed < GTILE_MAX;
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) reportTiles(); });
  window.addEventListener('pagehide', reportTiles);

  /* session 兩週有效、可多人共用：每台裝置每種圖層規格約兩週建一次，存在 localStorage，換金鑰即作廢。
   * 深色只影響一般地圖（樣式只對 roadmap 有效）。疊加層要透明，指定 PNG。 */
  function gsession(key, spec, dark) {
    var id = JSON.stringify(spec) + (dark ? ':dark' : '');
    var saved = store(GSESSION_KEY) || {};
    var s = saved.key === key && saved.sessions && saved.sessions[id];
    if (s && s.expiry * 1000 - Date.now() > 86400000) return Promise.resolve(s.session);
    var body = { language: 'zh-TW', region: 'TW' };
    Object.keys(spec).forEach(function (k) { body[k] = spec[k]; });
    if (spec.overlay) body.imageFormat = 'png';
    if (dark) body.styles = DARK_STYLE;
    return fetch(GTILE + '/v1/createSession?key=' + encodeURIComponent(key), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), referrerPolicy: REFERRER
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      if (!d.session) throw new Error('session');
      var now = store(GSESSION_KEY) || {}; // 重讀：同時建好幾種 session 時不互相蓋掉
      if (now.key !== key || !now.sessions) now = { key: key, sessions: {} };
      now.sessions[id] = { session: d.session, expiry: Number(d.expiry) || 0 };
      store(GSESSION_KEY, now);
      return d.session;
    });
  }
  function gtileURL(session, key) {
    return GTILE + '/v1/2dtiles/{z}/{x}/{y}?session=' + encodeURIComponent(session) + '&key=' + encodeURIComponent(key);
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), function (x) { return (x + 256).toString(16).slice(1); }).join('');
  }
  function getJSON(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok) return d;
        var e = new Error(d.error || 'HTTP ' + r.status);
        e.status = r.status;
        e.off = Boolean(d.off);
        throw e;
      });
    });
  }

  /* create(el, opts)：在 el 建一張地圖，回傳控制器（見檔尾 api）。
   * opts.view＝{ lat, lon, z } 起始視野；opts.remember＝false 不記住視野與圖層；opts.search 加搜尋列；
   * opts.pick 是選點地圖（只留地圖類型、搜尋只移動地圖、不開資訊卡）；opts.history 讓資訊卡佔一筆瀏覽紀錄（返回鍵先關卡片）；
   * opts.points＝{ name } 啟用點位圖層與熱度（資料由 api.points 給）；opts.layers 是呼叫端的資料圖層
   * [{ id, name, icon, on, hidden, add(api) → { remove() } }]（hidden：不列在面板，例如來源沒啟用）；opts.find＝{ query(text) → Promise<items>, pick(item, api) } 本站搜尋；
   * opts.here(at, card, api) 填「這裡是哪裡」卡片；opts.actions(at, card) 在每張有位置的卡片加上呼叫端的動作；
   * opts.credit 是版權列最前面的 HTML（例如連到資料來源頁）；opts.base 是起始底圖（不讀記住的）。
   * opts.bare 是純地圖（河川故事）：不能拖動縮放、沒有工具列與長按，畫面由呼叫端以 api 控制，換底圖時舊圖等新圖載好才拿掉。 */
  function create(el, opts) {
    opts = opts || {};
    return load().then(function (L) {
      var off = [], dead = false, remember = opts.remember !== false;
      function listen(target, type, fn) {
        target.addEventListener(type, fn);
        off.push(function () { target.removeEventListener(type, fn); });
      }
      var view = validView(opts.view) || validView(store(VIEW_KEY));
      var still = opts.bare ? { dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false } : {};
      var map = L.map(el, L.extend({ zoomControl: false, attributionControl: false, minZoom: 6, maxZoom: 20 }, still));
      el.classList.add('rmap');
      if (opts.bare) el.classList.add('is-bare');
      if (view) map.setView([view.lat, view.lon], view.z);
      else if (el.clientWidth) map.fitBounds(TAIWAN);
      else map.setView([23.6, 121], 7); // 容器還沒顯示（量不到大小）
      if (remember) map.on('moveend', function () {
        var c = map.getCenter();
        store(VIEW_KEY, { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), z: map.getZoom() });
      });
      var attribution = L.control.attribution({ prefix: opts.credit || false }).addTo(map);
      // 疊放順序：底圖 200 → 對比的另一側 210 → 陰影（相乘）220 → 疊加層 300 → 熱度 350 → 向量 400 → 點位 600
      [['cmp', 210], ['shade', 220], ['ovl', 300], ['heat', 350]].forEach(function (p) { map.createPane(p[0]).style.zIndex = p[1]; });
      map.getPane('heat').style.pointerEvents = 'none';
      var st = {}; // Google 開關（同一頁共用，見 RiverEyeApp.google）
      var api = { map: map };

      function nlscLayer(def, o) {
        return L.tileLayer(NLSC.replace('{layer}', def[0]), L.extend({
          crossOrigin: true, maxNativeZoom: def[1], minZoom: def[2] || 0, maxZoom: 20, bounds: COVER, attribution: ATTR
        }, o));
      }
      /* 水利署 ArcGIS 匯出當圖磚：bbox 由圖磚座標換算；代碼還沒推導出來前給空白，推導好再重畫。動態圖層只為了關掉標籤。 */
      var ArcTiles = L.TileLayer.extend({
        setNames: function (names) {
          var self = this;
          this._names = names;
          this._q = '';
          arcIndex().then(function (ids) {
            if (names !== self._names) return;
            var list = names.split(',').map(function (n) { return ids[n]; }).filter(function (id) { return id != null; });
            self._q = '&dynamicLayers=' + encodeURIComponent(JSON.stringify(list.map(function (id) {
              return { id: id, source: { type: 'mapLayer', mapLayerId: id }, drawingInfo: { showLabels: false } };
            })));
            if (self._map) self.redraw();
          }).catch(noop);
          return this;
        },
        getTileUrl: function (c) {
          if (!this._q) return BLANK;
          var nwse = this._tileCoordsToNwSe(c), crs = this._map.options.crs, a = crs.project(nwse[0]), b = crs.project(nwse[1]), size = this.getTileSize();
          return ARC.url + '/export?f=image&format=png32&transparent=true&bboxSR=3857&imageSR=3857&size=' + size.x + ',' + size.y
            + '&bbox=' + [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)].join(',') + this._q;
        }
      });
      function arcLayer(t, o) {
        return new ArcTiles('', L.extend({ tileSize: 512, minZoom: t.minZ || WMS_MIN_Z, maxZoom: 20, bounds: COVER, attribution: ARC.attr }, o))
          .setNames(arcNames(t, variantOf(t)));
      }
      function wmsLayer(t, o) {
        var src = WMS[t.wms.src];
        return L.tileLayer.wms(src.url, L.extend({
          layers: t.wms.layers, styles: '', format: 'image/png', transparent: true, version: '1.3.0',
          crs: src.epsg4326 ? L.CRS.EPSG4326 : null, tileSize: 512, crossOrigin: true, minZoom: t.minZ || WMS_MIN_Z, maxZoom: 20,
          bounds: COVER, attribution: src.attr
        }, o));
      }
      /* 一個地圖類型或疊加層的圖磚（可能好幾層）：國土測繪中心 WMTS、中研院 XYZ、地質調查 WMS、水利署 ArcGIS。 */
      function tileGroup(t, o) {
        var list = (t.nlsc || []).map(function (d, i) { return nlscLayer(d, L.extend({ className: t.invert && !i ? 'map-inv' : '' }, o)); })
          .concat((t.xyz || []).map(function (d) {
            return L.tileLayer(d[0], L.extend({ crossOrigin: true, maxNativeZoom: d[1], maxZoom: 20, bounds: COVER, attribution: SINICA_ATTR }, o));
          }));
        if (t.wms) list.push(wmsLayer(t, o));
        if (t.arc) list.push(arcLayer(t, o));
        return list.length === 1 ? list[0] : L.layerGroup(list);
      }

      /* 浮在地圖上的介面：點擊與捲動不傳給地圖。Leaflet 的 disableClickPropagation 只標記元素、不擋 click，
       * 被點的節點在處理中被移除（清單重畫、卡片換頁）時地圖會誤以為點到地圖，所以 click 另外擋下。 */
      function shield(node) {
        L.DomEvent.disableClickPropagation(node);
        L.DomEvent.disableScrollPropagation(node);
        L.DomEvent.on(node, 'click', L.DomEvent.stopPropagation);
        return node;
      }

      /* ---------- Google 圖層 ---------- */
      var glayers = [], gFails = 0, logoCtl = null, credited = '', creditTimer = 0, creditSeq = 0;
      var Logo = L.Control.extend({
        onAdd: function () {
          var img = L.DomUtil.create('img', 'map-glogo');
          img.alt = 'Google Maps';
          return img;
        }
      });
      function gLayer(spec, o) {
        var dark = isDark() && spec.mapType === 'roadmap' && !spec.overlay;
        return gsession(st.key, spec, dark).then(function (session) {
          var layer = L.tileLayer(gtileURL(session, st.key), L.extend({
            maxNativeZoom: 20, maxZoom: 20, referrerPolicy: REFERRER, keepBuffer: 1, updateWhenZooming: false, updateWhenIdle: true, attribution: ''
          }, o));
          layer.session = session;
          layer.dark = dark;
          layer.on('tileloadstart', function () {
            if (!countTile()) setTimeout(function () { googleDown('Google 地圖已達本次瀏覽上限，切回國土測繪中心'); });
          });
          layer.on('tileload', function () { gFails = 0; });
          layer.on('tileerror', function () {
            if (navigator.onLine === false || ++gFails !== 6) return;
            store(GSESSION_KEY, {}); // session 可能失效：下次重建
            setTimeout(function () { googleDown('Google 地圖暫時無法使用，切回國土測繪中心'); });
          });
          return layer;
        });
      }
      function gShow(layer) { glayers.push(layer); map.addLayer(layer); gChanged(); }
      function gHide(layer) {
        if (!layer) return;
        glayers = glayers.filter(function (x) { return x !== layer; });
        map.removeLayer(layer);
        gChanged();
      }
      /* 有 Google 圖層在畫面上：顯示標誌、依可視範圍取版權字串。全部移除時回報用量。 */
      function gChanged() {
        if (glayers.length && !logoCtl) logoCtl = new Logo({ position: 'bottomleft' }).addTo(map);
        if (logoCtl) logoCtl.getContainer().src = glogo();
        if (!glayers.length) {
          if (logoCtl) { logoCtl.remove(); logoCtl = null; }
          setCredit('');
          reportTiles();
          return;
        }
        credit();
      }
      function setCredit(text) {
        if (credited) attribution.removeAttribution(credited);
        credited = text ? esc(text) : '';
        if (credited) attribution.addAttribution(credited);
      }
      function credit() {
        clearTimeout(creditTimer);
        creditTimer = setTimeout(function () {
          var layer = glayers[0], seq = ++creditSeq;
          if (!layer) return;
          var b = map.getBounds();
          function lat(v) { return Math.max(-89.9, Math.min(89.9, v)).toFixed(5); }
          function lon(v) { return Math.max(-179.9, Math.min(179.9, v)).toFixed(5); }
          fetch(GTILE + '/tile/v1/viewport?session=' + encodeURIComponent(layer.session) + '&key=' + encodeURIComponent(st.key)
            + '&zoom=' + map.getZoom() + '&north=' + lat(b.getNorth()) + '&south=' + lat(b.getSouth()) + '&east=' + lon(b.getEast()) + '&west=' + lon(b.getWest()),
            { referrerPolicy: REFERRER }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
            if (d && seq === creditSeq && glayers[0] === layer) setCredit(d.copyright || '');
          }).catch(noop);
        }, 400);
      }
      map.on('moveend', function () { if (glayers.length) credit(); });

      /* ---------- 底圖 ---------- */
      var base = '', baseType = null, baseLayer = null, nlsc = 'emap', baseSeq = 0;
      function swapBase(t, layer) {
        if (baseLayer && opts.bare && !baseType.google && layer.once) { // 純地圖：舊圖留到新圖載好（最多 2.5 秒），換年份不閃空白
          var old = baseLayer, drop = function () { if (map.hasLayer(old) && old !== baseLayer) map.removeLayer(old); };
          layer.once('load', drop);
          setTimeout(drop, 2500);
        } else if (baseLayer) { if (baseType.google) gHide(baseLayer); else map.removeLayer(baseLayer); }
        baseLayer = layer;
        baseType = t;
        base = t.id;
        if (t.google) gShow(layer); else layer.addTo(map);
        el.style.setProperty('--sea', t.sea || '#183c4a');
        el.classList.toggle('is-inv', Boolean(t.invert));
        el.classList.toggle('is-google', Boolean(t.google));
        if (!t.google) {
          nlsc = t.id;
          if (remember) store(BASE_KEY, t.id);
          clearGooglePlace();
        }
        yearsBar();
        if (cmp) compareLabels();
        syncPanel();
      }
      /* 切換底圖。Google 的要先建 session（非同步）；連點時以最後一次為準。 */
      function setBase(id) {
        var t = typeById(id) || TYPES[0];
        if (t.google && !st.tiles) t = typeById(nlsc) || TYPES[0];
        if (t.id === base) return Promise.resolve();
        var mine = ++baseSeq;
        if (!t.google) {
          var layer = tileGroup(t);
          swapBase(t, layer);
          if (!opts.bare || !layer.once) return Promise.resolve();
          return new Promise(function (done) { layer.once('load', done); setTimeout(done, 2500); }); // 純地圖：新圖載好才算換好（標示跟著畫面換）
        }
        return gLayer(t.google).then(function (layer) {
          if (dead || mine !== baseSeq) return;
          swapBase(t, layer);
        }, function (e) {
          googleDown('Google 地圖暫時無法使用');
          throw e;
        });
      }
      /* 需要 Google 底圖時（選了 Google 搜尋結果）：影像類底圖換 Google 衛星，其他換 Google 地圖。 */
      function useGoogle() {
        if (baseType && baseType.google) return Promise.resolve();
        if (!st.tiles) return Promise.reject(new Error('off'));
        return setBase(baseType && (baseType.year || baseType.id === 'photo') ? 'g-sat' : 'g-road');
      }
      var themeWatch = new MutationObserver(function () {
        if (baseType && baseType.google && baseLayer.dark !== (isDark() && baseType.google.mapType === 'roadmap')) {
          var t = baseType;
          base = ''; // 同一類型換樣式
          setBase(t.id).catch(noop);
        }
        if (glayers.length && logoCtl) logoCtl.getContainer().src = glogo();
      });
      themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      listen(window, 'online', function () { map.eachLayer(function (l) { if (l.redraw && !l.session) l.redraw(); }); }); // 離線時沒抓到的圖磚立刻補

      /* ---------- 疊加層與資料圖層 ---------- */
      var ovOn = remember ? store(LAYERS_KEY) || {} : {}, ovLive = {}, ovBusy = {}, ovVar = store(VARIANT_KEY) || {};
      var freshLayers = remember && !store(LAYERS_KEY); // 第一次開（沒記過圖層）：呼叫端可以換成自己的預設
      var dataLayers = (opts.layers || []).slice();
      dataLayers.concat(OVERLAYS).forEach(function (o) { if (o.off) delete ovOn[o.id]; }); // 記住的狀態不留：面板上關不掉
      function variantOf(t) {
        var v = ovVar[t.id];
        return t.variants && t.variants.some(function (x) { return x[0] === v; }) ? v : t.variant;
      }
      function setVariant(id, v) {
        var o = overlayDef(id), live = ovLive[id];
        ovVar[id] = v;
        if (remember) store(VARIANT_KEY, ovVar);
        if (live && live.setNames) live.setNames(arcNames(o, v));
        renderLegend();
      }
      function saveLayers() {
        if (!remember) return;
        var keep = {};
        Object.keys(ovOn).forEach(function (k) { if (!isGoogleOverlay(k)) keep[k] = ovOn[k]; });
        store(LAYERS_KEY, keep);
      }
      function overlayDef(id) { return OVERLAYS.filter(function (o) { return o.id === id; })[0]; }
      function isGoogleOverlay(id) { var o = overlayDef(id); return Boolean(o && o.google); }
      function dataDef(id) { return dataLayers.filter(function (d) { return d.id === id; })[0]; }
      function layerOn(id) {
        var d = dataDef(id);
        return id in ovOn ? Boolean(ovOn[id]) : Boolean(d && d.on);
      }
      function setLayer(id, on) {
        ovOn[id] = on;
        saveLayers();
        applyLayer(id);
        syncPanel();
        var o = overlayDef(id);
        if (on && o && (o.legend || o.variants)) legendFresh = true;
        renderLegend();
        syncCount();
      }
      function onCount() { // 開著的圖層數（回報點位預設開著，不算）
        return dataLayers.filter(function (d) { return !d.hidden && d.id !== 'points' && layerOn(d.id); }).length
          + OVERLAYS.filter(function (o) { return layerOn(o.id); }).length;
      }
      /* 「全部開啟」的範圍：面板上看得到的資料圖層與疊加層；Google 疊加層要計圖磚（額度），不算。 */
      function allIds() {
        return dataLayers.filter(function (d) { return !d.hidden && !d.off; }).concat(OVERLAYS.filter(function (o) { return !o.google && !o.off; }))
          .map(function (o) { return o.id; });
      }
      function allOn() { return allIds().every(layerOn); }
      /* 圖層鈕上的數字＝開了幾層；狀態改變通知呼叫端（opts.onLayers，例如主題晶片）。 */
      function syncCount() {
        var n = onCount(), b = layersBtn.querySelector('.map-btn-n');
        b.hidden = !n;
        b.textContent = String(n);
        var clear = panel.querySelector('.mp-clear'), all = panel.querySelector('.mp-all');
        if (clear) clear.hidden = !n;
        if (all) all.hidden = allOn();
        if (opts.onLayers) opts.onLayers();
      }
      function applyLayer(id) {
        var on = layerOn(id), live = ovLive[id], o = overlayDef(id), d = dataDef(id);
        if (on === Boolean(live) || ovBusy[id]) return;
        if (!on) {
          delete ovLive[id];
          if (o && o.google) gHide(live);
          else if (live.remove) live.remove();
          return;
        }
        if (d) { ovLive[id] = d.add(api) || { remove: noop }; return; }
        if (!o) return;
        if (!o.google) {
          if (o.wms && map.getZoom() < (o.minZ || WMS_MIN_Z)) say('放大地圖後顯示');
          var layer = tileGroup(o, { pane: o.pane || 'ovl', opacity: o.opacity || 1 });
          ovLive[id] = layer.addTo(map);
          return;
        }
        if (!st.tiles) { ovOn[id] = false; return; }
        if (map.getZoom() < GOOGLE_MIN_Z) say('放大地圖後顯示');
        ovBusy[id] = true;
        gLayer(o.google, { pane: 'ovl', minZoom: GOOGLE_MIN_Z }).then(function (layer) {
          delete ovBusy[id];
          if (dead || !layerOn(id) || !st.tiles) return;
          ovLive[id] = layer;
          gShow(layer);
        }, function () {
          delete ovBusy[id];
          ovOn[id] = false;
          googleDown('Google 圖層暫時無法使用');
        });
      }
      function applyAll() {
        OVERLAYS.forEach(function (o) { if (!o.google) applyLayer(o.id); });
        dataLayers.forEach(function (d) { applyLayer(d.id); });
        renderLegend();
        syncCount();
      }

      /* Google 在本頁停用：收掉所有 Google 圖層與選項，回到國土測繪中心。 */
      function googleDown(message) {
        if (dead) return;
        var was = st.tiles;
        st.tiles = st.search = false;
        OVERLAYS.forEach(function (o) { if (o.google && ovOn[o.id]) { ovOn[o.id] = false; applyLayer(o.id); } });
        if (cmp && cmp.type.google) compareOff();
        if (baseType && baseType.google) setBase(nlsc);
        if (search) search.googleOff();
        if (svMode && !st.streetview) streetMode(false);
        renderPanel();
        syncCount();
        if (message && was !== false) say(message);
      }

      /* ---------- 工具列：第一層是圖層、時光機與「工具」；工具選單（附文字）收街景、測量、對比、全螢幕與分享。
       * 圖例在有色階或情境的圖層開著時才出現（見「圖例」）。測量、對比、街景各有自己的底部列可以結束。 ---------- */
      var Tools = L.Control.extend({
        onAdd: function () {
          return shield(L.DomUtil.create('div', 'map-tools'));
        }
      });
      var top = new Tools({ position: 'topright' }).addTo(map).getContainer();
      var layersBtn = button('map-layers', '圖層', 'i-layers', true);
      layersBtn.setAttribute('aria-haspopup', 'dialog');
      layersBtn.setAttribute('aria-expanded', 'false');
      layersBtn.insertAdjacentHTML('beforeend', '<span class="map-btn-n" hidden></span>');
      top.appendChild(layersBtn);
      var yearsBtn = null, moreBtn = null, menu = null, fsTarget = el.parentElement || el;
      var fsOK = document.fullscreenEnabled && window.matchMedia && matchMedia('(pointer: fine)').matches;
      if (!opts.pick) {
        yearsBtn = button('map-years-btn', '時光機', 'i-history', true);
        moreBtn = button('map-more', '工具', 'i-more', true);
        moreBtn.setAttribute('aria-haspopup', 'menu');
        moreBtn.setAttribute('aria-expanded', 'false');
        top.appendChild(yearsBtn);
        top.appendChild(moreBtn);
        yearsBtn.addEventListener('click', function () { // 還在找年份時再按一次＝取消
          if (yearsWait) yearsDone(); else if (baseType && baseType.year) yearsClose(); else yearsOpen();
        });
        menu = shield(L.DomUtil.create('div', 'map-menu', el));
        menu.hidden = true;
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', '工具');
        moreBtn.addEventListener('click', function () { openMenu(menu.hidden); });
        menu.addEventListener('click', function (event) {
          var b = event.target.closest('[data-tool]');
          if (!b) return;
          openMenu(false);
          var t = b.getAttribute('data-tool');
          if (t === 'sv') streetMode(!svMode);
          else if (t === 'measure') measure(!measuring);
          else if (t === 'cmp') { if (cmp) compareOff(); else compareOn(); }
          else if (t === 'fs') { if (document.fullscreenElement) document.exitFullscreen().catch(noop); else fsTarget.requestFullscreen().catch(noop); }
          else if (t === 'share') shareView();
        });
        listen(document, 'keydown', function (event) {
          if (event.key === 'Escape' && !menu.hidden) { openMenu(false); moreBtn.focus(); }
        });
        if (fsOK) listen(document, 'fullscreenchange', function () { syncTools(); map.invalidateSize(); });
      }
      function toolList() { // [代號, 名稱, 圖示, 使用中（null＝不是開關）]
        return [
          st.streetview ? ['sv', '街景', 'i-streetview', svMode] : null,
          ['cmp', '對比', 'i-compare', Boolean(cmp)],
          fsOK ? ['fs', '全螢幕', 'i-expand', document.fullscreenElement === fsTarget] : null,
          ['share', '分享這個畫面', 'i-share', null]
        ].filter(Boolean);
      }
      function renderMenu() {
        menu.innerHTML = toolList().map(function (t) {
          var role = t[3] === null ? 'role="menuitem"' : 'role="menuitemcheckbox" aria-checked="' + t[3] + '"';
          return '<button type="button" ' + role + ' data-tool="' + t[0] + '"><span class="i ' + t[2] + '"></span>' + t[1] + '</button>';
        }).join('');
      }
      function openMenu(open) {
        if (!menu || open === !menu.hidden) return;
        if (open) { openPanel(false); openLegend(false); renderMenu(); }
        menu.hidden = !open;
        moreBtn.setAttribute('aria-expanded', String(open));
        if (open) menu.querySelector('button').focus();
      }
      /* 有工具正在使用時「工具」呈按下狀態；選單開著就重畫打勾。 */
      function syncTools() {
        if (!moreBtn) return;
        moreBtn.setAttribute('aria-pressed', String(Boolean(svMode || measuring || cmp)));
        if (!menu.hidden) renderMenu();
      }
      /* 分享目前的視野（網址錨點＃緯度,經度,層級）；加入主畫面後沒有網址列。不支援分享就複製。 */
      function shareView() {
        var c = map.getCenter(), url = location.href.split('#')[0] + '#' + c.lat.toFixed(5) + ',' + c.lng.toFixed(5) + ',' + map.getZoom();
        if (navigator.share) navigator.share({ title: document.title, url: url }).catch(noop);
        else copy(url);
      }

      /* ---------- 圖層面板（手機是地圖下方的面板，寬螢幕浮在右上）：地圖類型＋依主題分組、可收合的疊加層 ---------- */
      var panel = L.DomUtil.create('div', 'map-panel', el);
      panel.hidden = true;
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', '圖層');
      shield(panel);
      var groupOpen = store(GROUPS_KEY) || {};
      function thumbOf(t, c, z) {
        if (t.google) return '';
        var xy = tileXY(c.lat, c.lng, z);
        var urls = (t.nlsc || []).map(function (d) { return 'url(' + nlscTile(d[0], c.lat, c.lng, Math.min(z, d[1])) + ')'; }).reverse()
          .concat((t.xyz || []).map(function (d) { return 'url(' + d[0].replace('{z}', z).replace('{x}', xy[0]).replace('{y}', xy[1]) + ')'; }));
        return ' style="background-image:' + urls.join(',') + '"';
      }
      function groupCount(list) { return list.filter(function (o) { return layerOn(o.id); }).length; }
      function renderPanel() {
        if (panel.hidden) return;
        var c = map.getCenter(), z = Math.min(Math.max(Math.round(map.getZoom()) - 1, 7), 15);
        var types = TYPES.filter(function (t) { return !t.google || st.tiles; });
        var html = '<div class="mp-head"><h2>圖層</h2><button type="button" class="mp-all"' + (opts.pick || allOn() ? ' hidden' : '') + '>全部開啟</button>'
          + '<button type="button" class="mp-clear"' + (onCount() ? '' : ' hidden') + '>全部關閉</button>'
          + '<button type="button" class="mp-x" aria-label="關閉"><span class="i i-x"></span></button></div>'
          + '<h3>地圖類型</h3><div class="mp-types">' + types.map(function (t) {
            return '<button type="button" class="mp-type" data-type="' + t.id + '" aria-pressed="' + (base === t.id) + '"><span class="mp-thumb' + (t.google ? ' is-g' : '') + '" data-g="' + t.id + '"'
              + thumbOf(t, c, z) + '></span>' + esc(t.name) + '</button>';
          }).join('')
          + (opts.pick ? '' : '<button type="button" class="mp-type" data-type="years" aria-pressed="' + Boolean(baseType && baseType.year) + '"><span class="mp-thumb mp-thumb--years"'
            + thumbOf(HIST[0], c, Math.min(z, 13)) + '><span class="i i-history"></span></span>時光機</button>')
          + '</div>';
        function section(key, title, list) {
          if (!list.length) return '';
          var n = groupCount(list), open = key in groupOpen ? groupOpen[key] : key === 'points' || key === 'live' || n > 0;
          return '<details class="mp-group" data-group="' + key + '"' + (open ? ' open' : '') + '><summary><h3>' + title + '</h3><span class="mp-n">' + (n || '') + '</span><span class="i i-back mp-chev"></span></summary>'
            + '<div class="mp-ovls">' + list.map(function (o) {
              return '<button type="button" class="mp-ovl" data-ovl="' + o.id + '" aria-pressed="' + layerOn(o.id) + '"><span class="mp-ic"><span class="i ' + o.icon + '"></span></span>' + esc(o.name) + '</button>';
            }).join('') + '</div></details>';
        }
        var data = opts.pick ? [] : dataLayers.filter(function (d) { return !d.hidden && !d.off; });
        GROUPS.forEach(function (g) {
          if (g[0] === 'google' && (!st.tiles || opts.pick)) return;
          html += section(g[0], g[1] || (opts.points && opts.points.name) || '', data.filter(function (d) { return (d.group || 'points') === g[0]; })
            .concat(OVERLAYS.filter(function (o) { return o.group === g[0] && !o.off; })));
        });
        panel.innerHTML = html;
        if (st.tiles) gthumbs(c, z);
      }
      /* 狀態改變時只更新選取狀態與各組的開啟數，不重建（Google 縮圖不重抓）。 */
      function syncPanel() {
        if (panel.hidden) return;
        panel.querySelectorAll('[data-type]').forEach(function (b) {
          var id = b.getAttribute('data-type');
          b.setAttribute('aria-pressed', String(id === 'years' ? Boolean(baseType && baseType.year) : id === base));
        });
        panel.querySelectorAll('[data-ovl]').forEach(function (b) { b.setAttribute('aria-pressed', String(layerOn(b.getAttribute('data-ovl')))); });
        panel.querySelectorAll('.mp-group').forEach(function (g) {
          g.querySelector('.mp-n').textContent = String(g.querySelectorAll('[data-ovl][aria-pressed="true"]').length || '');
        });
      }
      panel.addEventListener('toggle', function (event) {
        var g = event.target;
        if (!g.classList || !g.classList.contains('mp-group')) return;
        groupOpen[g.getAttribute('data-group')] = g.open;
        store(GROUPS_KEY, groupOpen);
      }, true);
      /* Google 縮圖：只在面板打開時載入；同一張圖磚本頁只算一次。 */
      var gthumbSeen = {};
      function gthumbs(c, z) {
        panel.querySelectorAll('.mp-thumb.is-g').forEach(function (span) {
          var t = typeById(span.getAttribute('data-g'));
          gsession(st.key, t.google, isDark() && t.google.mapType === 'roadmap').then(function (session) {
            var xy = tileXY(c.lat, c.lng, z);
            var url = gtileURL(session, st.key).replace('{z}', z).replace('{x}', xy[0]).replace('{y}', xy[1]);
            if (!span.isConnected || !st.tiles || (!gthumbSeen[url] && !countTile())) return;
            gthumbSeen[url] = true;
            span.style.backgroundImage = 'url(' + url + ')';
          }).catch(noop);
        });
      }
      function openPanel(open) {
        panel.hidden = !open;
        layersBtn.setAttribute('aria-expanded', String(open));
        el.classList.toggle('has-panel', open);
        if (open) {
          openLegend(false);
          openMenu(false);
          renderPanel();
          (panel.querySelector('[aria-pressed="true"]') || panel.querySelector('button')).focus();
        } else if (legendFresh) {
          legendFresh = false;
          openLegend(true); // 剛開了有圖例或情境的圖層：關面板時順手打開圖例
        }
      }
      layersBtn.addEventListener('click', function () { openPanel(panel.hidden); });
      panel.addEventListener('click', function (event) {
        if (event.target.closest('.mp-x')) { openPanel(false); layersBtn.focus(); return; }
        if (event.target.closest('.mp-all')) { // 全部開啟：整張地圖最豐富的樣子
          allIds().forEach(function (id) { if (!layerOn(id)) setLayer(id, true); });
          legendFresh = false; // 不在關面板時自動蓋上圖例：要看的是整張地圖
          panel.querySelector('.mp-x').focus();
          return;
        }
        if (event.target.closest('.mp-clear')) { // 全部關閉（回報點位留著）
          dataLayers.concat(OVERLAYS).forEach(function (o) { if (o.id !== 'points' && layerOn(o.id)) setLayer(o.id, false); });
          panel.querySelector('.mp-x').focus();
          return;
        }
        var t = event.target.closest('[data-type]');
        if (t) {
          var id = t.getAttribute('data-type');
          if (id === 'years') { openPanel(false); yearsOpen(); } // 手機上面板會蓋住底部的年份滑桿
          else setBase(id).catch(noop);
          return;
        }
        var o = event.target.closest('[data-ovl]');
        if (o) setLayer(o.getAttribute('data-ovl'), !layerOn(o.getAttribute('data-ovl')));
      });
      listen(document, 'click', function (event) {
        if (!panel.hidden && !panel.contains(event.target) && !top.contains(event.target)) openPanel(false);
        if (!legendEl.hidden && !legendEl.contains(event.target) && !top.contains(event.target)) openLegend(false);
        if (menu && !menu.hidden && !menu.contains(event.target) && !top.contains(event.target)) openMenu(false);
      });

      /* ---------- 圖例：開著有色階或情境的圖層時才出現；分級與色票來自來源（水利署 /legend），沒有文字的符號用 legend 物件命名 ---------- */
      var legendBtn = button('map-legend-btn', '圖例', 'i-info'), legendFresh = false;
      legendBtn.hidden = true;
      legendBtn.setAttribute('aria-expanded', 'false');
      top.insertBefore(legendBtn, layersBtn.nextSibling);
      var legendEl = shield(L.DomUtil.create('div', 'map-legend', el));
      legendEl.hidden = true;
      legendEl.setAttribute('role', 'dialog');
      legendEl.setAttribute('aria-label', '圖例');
      function fillLegend() {
        var boxes = legendEl.querySelectorAll('[data-arc]');
        if (boxes.length) arcLegend().then(function (byName) {
          boxes.forEach(function (box) {
            var o = overlayDef(box.getAttribute('data-id'));
            if (!box.isConnected || !o) return;
            box.innerHTML = box.getAttribute('data-arc').split(',').map(function (name) {
              return (byName[name] || []).map(function (x) {
                var label = x.label || (typeof o.legend === 'object' && o.legend[name]) || '';
                return '<p><img alt="" src="data:' + esc(x.contentType) + ';base64,' + esc(x.imageData) + '">' + esc(label) + '</p>';
              }).join('');
            }).join('');
          });
        }).catch(noop);
      }
      function renderLegend() {
        var list = opts.pick ? [] : OVERLAYS.filter(function (o) { return (o.legend || o.variants) && layerOn(o.id); });
        legendBtn.hidden = !list.length;
        if (!list.length) { openLegend(false); return; }
        if (legendEl.hidden) return;
        legendEl.innerHTML = list.map(function (o) {
          var pick = o.variants ? '<select data-var="' + o.id + '" aria-label="' + esc(o.name) + '情境">' + o.variants.map(function (v) {
            return '<option value="' + v[0] + '"' + (v[0] === variantOf(o) ? ' selected' : '') + '>' + esc(v[1]) + '</option>';
          }).join('') + '</select>' : '';
          var rows = o.legend && o.arc ? '<div class="ml-rows" data-id="' + o.id + '" data-arc="' + esc(arcNames(o, variantOf(o))) + '"></div>' : '';
          return '<section><h4>' + esc(o.name) + '</h4>' + pick + rows + '</section>';
        }).join('');
        fillLegend();
      }
      function openLegend(open) {
        if (open && legendBtn.hidden) return;
        legendEl.hidden = !open;
        legendBtn.setAttribute('aria-expanded', String(open));
        legendBtn.setAttribute('aria-pressed', String(open));
        if (open) renderLegend();
      }
      legendBtn.addEventListener('click', function () { openPanel(false); openMenu(false); openLegend(legendEl.hidden); });
      legendEl.addEventListener('change', function (event) {
        var s = event.target.closest('[data-var]');
        if (s) setVariant(s.getAttribute('data-var'), s.value);
      });

      /* ---------- 時光機（底部滑桿）：只列畫面中心有影像的年份，移到別處（換了 z14 圖磚）再探測 ---------- */
      var yearsEl = null, yearList = [], yearsAt = '', yearsLoad = null, preYear = '', yearsWait = 0, yearsSeq = 0;
      function yearsRefresh() {
        var c = map.getCenter(), key = tileXY(c.lat, c.lng, 14).join('/');
        if (key === yearsAt && yearsLoad) return yearsLoad;
        yearsAt = key;
        var mine = yearsLoad = timelineAt(c).then(function (list) {
          if (mine === yearsLoad && !dead) {
            yearList = list;
            yearsBar();
            if (cmp) compareLabels();
          }
          return list;
        });
        mine.catch(function () { if (mine === yearsLoad) { yearsLoad = null; yearsAt = ''; } });
        return mine;
      }
      /* 打開時光機要先探測這裡有哪些年份（通常一兩秒）：期間按鈕顯示處理中，再按一次取消。 */
      function yearsDone() {
        yearsWait = 0;
        if (yearsBtn) yearsBtn.removeAttribute('aria-busy');
      }
      function yearsOpen() {
        if (!(baseType && baseType.year)) preYear = base;
        var mine = yearsWait = ++yearsSeq;
        if (yearsBtn) yearsBtn.setAttribute('aria-busy', 'true');
        yearsRefresh().then(function (list) {
          if (dead || mine !== yearsWait) return;
          yearsDone();
          if (!list.length) { say('這裡沒有歷史影像'); return; }
          setBase(baseType && baseType.year ? baseType.id : 'y:' + list[list.length - 1].id);
        }, function () {
          if (mine !== yearsWait) return;
          yearsDone();
          say(navigator.onLine === false ? '離線中，連線後再試' : '時光機暫時無法使用');
        });
      }
      map.on('moveend', function () { if ((baseType && baseType.year) || cmp) yearsRefresh().catch(noop); });
      /* 關掉時光機：回到打開前的底圖（打開前就在看歷年影像時回正射影像）。 */
      function yearsClose() { setBase(preYear && preYear.indexOf('y:') ? preYear : 'photo').catch(noop); }
      function yearsBar() {
        var on = Boolean(baseType && baseType.year);
        el.classList.toggle('has-years', on);
        if (yearsBtn) yearsBtn.setAttribute('aria-pressed', String(on));
        if (!on) { if (yearsEl) { yearsEl.remove(); yearsEl = null; } return; }
        if (!yearsLoad) yearsRefresh().catch(noop);
        if (!yearsEl) {
          yearsEl = shield(L.DomUtil.create('div', 'map-bar map-years', el));
          yearsEl.innerHTML = '<button type="button" class="map-bar-btn" data-y="-1" aria-label="更早"><span class="i i-back"></span></button>'
            + '<div class="map-years-mid"><b></b><input type="range" min="0" step="1" aria-label="年份"></div>'
            + '<button type="button" class="map-bar-btn map-bar-next" data-y="1" aria-label="更晚"><span class="i i-back"></span></button>'
            + '<button type="button" class="map-bar-btn" data-y="x" aria-label="關閉時光機"><span class="i i-x"></span></button>'
            + (opts.yearsLink ? '<button type="button" class="map-years-here" data-y="here">這裡的時光<span class="i i-chevron"></span></button>' : '');
          var range = yearsEl.querySelector('input');
          range.addEventListener('input', function () { if (yearList[range.value]) setBase('y:' + yearList[range.value].id); });
          yearsEl.addEventListener('click', function (event) {
            var b = event.target.closest('[data-y]');
            if (!b) return;
            var step = b.getAttribute('data-y');
            if (step === 'x') { yearsClose(); return; }
            if (step === 'here') { opts.yearsLink(map.getCenter()); return; }
            var j = Math.max(0, Math.min(yearList.length - 1, Number(range.value) + Number(step)));
            if (yearList[j]) setBase('y:' + yearList[j].id);
          });
        }
        // 目前的年份在這裡沒有影像（移動過）時，滑桿停在時間上最接近的位置
        var id = baseType.id.slice(2), e = entryById(id), i = yearList.map(function (y) { return y.id; }).indexOf(id);
        if (i < 0 && e && e.key) i = yearList.filter(function (y) { return y.key < e.key; }).length;
        var r = yearsEl.querySelector('input');
        r.max = String(Math.max(0, yearList.length - 1));
        r.value = String(Math.max(0, Math.min(i, yearList.length - 1)));
        r.disabled = yearList.length < 2;
        yearsEl.querySelector('b').textContent = baseType.name;
      }

      /* ---------- 對比（左右分割，拖曳中線） ---------- */
      var cmp = null;
      function compareDefault() {
        if (base === 'photo') return yearList.length ? 'y:' + yearList[0].id : st.tiles ? 'g-sat' : 'emap';
        return 'photo';
      }
      function compareOn() {
        if (measuring) measure(false);
        if (svMode) streetMode(false);
        var bar = shield(L.DomUtil.create('div', 'map-bar map-cmp', el));
        var line = shield(L.DomUtil.create('div', 'map-cmp-line', el));
        line.innerHTML = '<span class="map-cmp-handle" role="slider" tabindex="0" aria-label="對比分隔線" aria-valuemin="0" aria-valuemax="100"><span class="i i-compare"></span></span>';
        bar.innerHTML = '<span class="map-cmp-left"></span><span class="i i-compare"></span><select aria-label="右側地圖"></select>'
          + '<button type="button" class="map-bar-btn" aria-label="結束對比"><span class="i i-x"></span></button>';
        cmp = { bar: bar, line: line, ratio: 0.5, type: null, layer: null, seq: 0, pane: map.getPane('cmp') };
        syncTools();
        el.classList.add('is-comparing');
        bar.querySelector('button').addEventListener('click', compareOff);
        bar.querySelector('select').addEventListener('change', function () { compareSet(this.value); });
        var handle = line.firstChild;
        handle.addEventListener('pointerdown', function (event) {
          event.preventDefault();
          handle.setPointerCapture(event.pointerId);
          map.dragging.disable();
          function move(e) {
            var rect = el.getBoundingClientRect();
            cmp.ratio = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
            clip();
          }
          function up() {
            handle.removeEventListener('pointermove', move);
            handle.removeEventListener('pointerup', up);
            handle.removeEventListener('pointercancel', up);
            map.dragging.enable();
          }
          handle.addEventListener('pointermove', move);
          handle.addEventListener('pointerup', up);
          handle.addEventListener('pointercancel', up);
        });
        handle.addEventListener('keydown', function (event) {
          var d = event.key === 'ArrowLeft' ? -0.05 : event.key === 'ArrowRight' ? 0.05 : 0;
          if (!d) return;
          event.preventDefault();
          cmp.ratio = Math.max(0.02, Math.min(0.98, cmp.ratio + d));
          clip();
        });
        yearsRefresh().catch(noop);
        compareSet(compareDefault());
      }
      function compareSet(id) {
        if (!cmp) return;
        var t = typeById(id), mine = ++cmp.seq;
        if (!t || (t.google && !st.tiles)) return;
        var made = t.google ? gLayer(t.google, { pane: 'cmp' }) : Promise.resolve(tileGroup(t, { pane: 'cmp' }));
        made.then(function (layer) {
          if (!cmp || mine !== cmp.seq || dead) return;
          compareDrop();
          cmp.type = t;
          cmp.layer = layer;
          if (t.google) gShow(layer); else layer.addTo(map);
          compareLabels();
          clip();
        }, function () { googleDown('Google 地圖暫時無法使用'); });
      }
      function compareDrop() {
        if (!cmp || !cmp.layer) return;
        if (cmp.type.google) gHide(cmp.layer); else map.removeLayer(cmp.layer);
        cmp.layer = null;
      }
      function compareLabels() {
        if (!cmp) return;
        cmp.bar.querySelector('.map-cmp-left').textContent = baseType ? baseType.name : '';
        var opts2 = TYPES.filter(function (t) { return !t.google || st.tiles; }).concat(yearList.map(yearType));
        var cur = cmp.type ? cmp.type.id : '';
        cmp.bar.querySelector('select').innerHTML = opts2.filter(function (t) { return t.id !== base || t.id === cur; }).map(function (t) {
          return '<option value="' + t.id + '"' + (t.id === cur ? ' selected' : '') + '>' + esc(t.name) + '</option>';
        }).join('');
      }
      function clip() {
        if (!cmp) return;
        var size = map.getSize(), x = Math.round(size.x * cmp.ratio);
        var nw = map.containerPointToLayerPoint([0, 0]), se = map.containerPointToLayerPoint(size), cx = map.containerPointToLayerPoint([x, 0]).x;
        cmp.pane.style.clip = 'rect(' + nw.y + 'px,' + se.x + 'px,' + se.y + 'px,' + cx + 'px)';
        cmp.line.style.left = x + 'px';
        cmp.line.firstChild.setAttribute('aria-valuenow', String(Math.round(cmp.ratio * 100)));
      }
      map.on('move zoomend resize viewreset', clip);
      function compareOff() {
        if (!cmp) return;
        compareDrop();
        cmp.bar.remove();
        cmp.line.remove();
        cmp.pane.style.clip = '';
        cmp = null;
        syncTools();
        el.classList.remove('is-comparing');
      }

      /* ---------- 測量（點選畫線，三點以上可閉合算面積） ---------- */
      var measuring = false, mPts = [], mClosed = false, mLayer = L.layerGroup(), mBar = null;
      function measure(on, from) {
        if (on === measuring && !from) return;
        measuring = on;
        syncTools();
        el.classList.toggle('is-measuring', on);
        mPts = from ? [L.latLng(from[0], from[1])] : [];
        mClosed = false;
        mLayer.clearLayers();
        if (!on) { mLayer.remove(); if (mBar) { mBar.remove(); mBar = null; } return; }
        if (cmp) compareOff();
        if (svMode) streetMode(false);
        closeCard();
        mLayer.addTo(map);
        if (!mBar) {
          mBar = shield(L.DomUtil.create('div', 'map-bar map-measure', el));
          mBar.innerHTML = '<div class="map-measure-out" role="status"><b></b><small></small></div>'
            + '<button type="button" class="map-bar-btn" data-m="undo" aria-label="復原"><span class="i i-undo"></span></button>'
            + '<button type="button" class="map-bar-btn" data-m="close" aria-label="閉合"><span class="i i-border"></span></button>'
            + '<button type="button" class="map-bar-btn" data-m="x" aria-label="結束測量"><span class="i i-x"></span></button>';
          mBar.addEventListener('click', function (event) {
            var b = event.target.closest('[data-m]');
            if (!b) return;
            var act = b.getAttribute('data-m');
            if (act === 'x') measure(false);
            else if (act === 'undo') { if (mClosed) mClosed = false; else mPts.pop(); measureDraw(); }
            else if (mPts.length >= 3) { mClosed = !mClosed; measureDraw(); }
          });
        }
        measureDraw();
      }
      function measureDraw() {
        mLayer.clearLayers();
        var total = 0;
        for (var i = 1; i < mPts.length; i++) total += map.distance(mPts[i - 1], mPts[i]);
        if (mClosed) total += map.distance(mPts[mPts.length - 1], mPts[0]);
        if (mPts.length > 1) (mClosed ? L.polygon(mPts, { className: 'map-ml map-ml--area', interactive: false }) : L.polyline(mPts, { className: 'map-ml', interactive: false })).addTo(mLayer);
        mPts.forEach(function (p) { L.circleMarker(p, { radius: 5, className: 'map-mv', interactive: false }).addTo(mLayer); });
        if (!mBar) return;
        mBar.querySelector('b').textContent = mPts.length > 1 ? fmtLen(total) : '點選地圖';
        mBar.querySelector('small').textContent = mClosed ? fmtArea(areaOf(mPts)) : '';
        mBar.querySelector('[data-m="undo"]').disabled = !mPts.length;
        var closeBtn = mBar.querySelector('[data-m="close"]');
        closeBtn.disabled = mPts.length < 3;
        closeBtn.setAttribute('aria-pressed', String(mClosed));
      }
      map.on('click', function (e) {
        if (measuring) { if (!mClosed) { mPts.push(e.latlng); measureDraw(); } return; }
        if (svMode) { streetMode(false); var sv = app('streetView'); if (sv) sv(e.latlng.lat, e.latlng.lng); return; }
        if (search) search.blur();
        if (card && !opts.pick) closeCard();
      });

      /* ---------- 街景模式：顯示街景路線（Google 開啟時），點地圖任一處開街景 ---------- */
      var svMode = false, svAuto = false, svBar = null;
      function streetMode(on) {
        if (on === svMode) return;
        svMode = on;
        el.classList.toggle('is-street', on);
        syncTools();
        if (on) {
          if (measuring) measure(false);
          if (cmp) compareOff();
          closeCard();
          if (st.tiles && !layerOn('svlines')) { svAuto = true; setLayer('svlines', true); }
          svBar = shield(L.DomUtil.create('div', 'map-bar map-sv-bar', el));
          svBar.innerHTML = '<span class="i i-streetview"></span><b>點地圖看街景</b>'
            + '<button type="button" class="map-bar-btn" aria-label="結束街景模式"><span class="i i-x"></span></button>';
          svBar.querySelector('button').addEventListener('click', function () { streetMode(false); });
          return;
        }
        if (svBar) { svBar.remove(); svBar = null; }
        if (svAuto) {
          svAuto = false;
          setLayer('svlines', false);
        }
      }

      /* ---------- 資訊卡（手機在下方，寬螢幕在左側） ---------- */
      var card = null, cardPin = null, cardHist = false, hl = null;
      function closeCard(fromHistory) {
        if (!card) return;
        var c = card;
        card = null;
        c.el.remove();
        if (c.onclose) c.onclose();
        if (cardPin) { cardPin.remove(); cardPin = null; }
        if (hl) { hl.remove(); hl = null; }
        el.classList.remove('has-card');
        el.style.removeProperty('--card-h');
        if (cardHist && !fromHistory && history.state && history.state.mapcard) history.back();
        cardHist = false;
      }
      if (opts.history) listen(window, 'popstate', function () {
        if (card && !(history.state && history.state.mapcard)) { cardHist = false; closeCard(true); }
      });
      listen(document, 'keydown', function (event) {
        if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
        if (!panel.hidden) { openPanel(false); layersBtn.focus(); }
        else if (card) closeCard();
        else if (measuring) measure(false);
        else if (svMode) streetMode(false);
      });
      var cardSize = window.ResizeObserver ? new ResizeObserver(function (entries) {
        entries.forEach(function (e) { if (card && e.target === card.el) el.style.setProperty('--card-h', Math.round(e.target.offsetHeight) + 'px'); });
      }) : null;
      function mapsURL(o) {
        return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(o.at[0] + ',' + o.at[1]) + (o.place ? '&query_place_id=' + encodeURIComponent(o.place) : '');
      }
      /* openCard({ title, sub, at: [緯度, 經度], pin, place, media, kind })：開一張卡（同時只有一張），回傳操作物件。 */
      function openCard(o) {
        var replacing = Boolean(card);
        if (card) { var old = card; card = null; old.el.remove(); if (old.onclose) old.onclose(); if (cardPin) { cardPin.remove(); cardPin = null; } if (hl && !o.keepHighlight) { hl.remove(); hl = null; } }
        var box = shield(L.DomUtil.create('section', 'map-card', el));
        box.setAttribute('aria-label', o.title || '資訊');
        box.innerHTML = (o.media || '') + '<div class="mc-head"><div class="mc-titles"><h2 class="mc-title"></h2><p class="mc-sub"></p></div>'
          + '<button type="button" class="mc-x" aria-label="關閉"><span class="i i-x"></span></button></div>'
          + '<div class="mc-actions"></div><div class="mc-body"></div><img class="mc-glogo" alt="Google Maps" hidden>';
        var c = {
          el: box, kind: o.kind || '', at: o.at, body: box.querySelector('.mc-body'),
          title: function (t) { box.querySelector('.mc-title').textContent = t || ''; box.setAttribute('aria-label', t || '資訊'); },
          sub: function (t) { var p = box.querySelector('.mc-sub'); p.textContent = t || ''; p.hidden = !t; },
          label: function () { var t = box.querySelector('.mc-title').textContent, s = box.querySelector('.mc-sub').textContent; return s ? t + '（' + s + '）' : t; },
          /* row(icon, html, copyText)：一列資訊（html 省略＝載入中骨架）；給 copyText（字串或回傳字串的函式）時點擊即複製。
           * 回傳列元素，之後可以 c.fill(row, html) 或 row.remove()。 */
          row: function (icon, html, copyText) {
            var r = document.createElement(copyText ? 'button' : 'div');
            if (copyText) {
              r.type = 'button';
              r.addEventListener('click', function () { var t = typeof copyText === 'function' ? copyText() : copyText; if (t) copy(t); });
            }
            r.className = 'mc-row';
            r.innerHTML = '<span class="i ' + icon + '"></span><div class="mc-text">' + (html == null ? '<span class="skel"></span>' : html) + '</div>';
            c.body.appendChild(r);
            return r;
          },
          fill: function (r, html) { if (r && r.isConnected) r.querySelector('.mc-text').innerHTML = html; },
          action: function (label, icon, fn, href) {
            var a = document.createElement(href ? 'a' : 'button');
            a.className = 'mc-act';
            if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener'; } else a.type = 'button';
            a.innerHTML = '<span class="mc-act-ic"><span class="i ' + icon + '"></span></span>' + esc(label);
            if (fn) a.addEventListener('click', function () { fn(a); });
            box.querySelector('.mc-actions').appendChild(a);
            return a;
          },
          google: function () { var img = box.querySelector('.mc-glogo'); img.src = glogo(); img.hidden = false; },
          alive: function () { return card === c; },
          close: function () { if (card === c) closeCard(); },
          onclose: null
        };
        c.title(o.title);
        c.sub(o.sub);
        box.querySelector('.mc-x').addEventListener('click', function () { c.close(); });
        if (o.at) {
          var lat = o.at[0], lon = o.at[1];
          if (opts.actions) opts.actions(o.at, c);
          c.action('路線', 'i-route', function () { var route = app('route'); if (route) route(lat, lon); });
          if (st.streetview) c.action('街景', 'i-streetview', function (b) { var sv = app('streetView'); if (sv) sv(lat, lon, b); });
          c.action('Google 地圖', 'i-pin', null, mapsURL(o));
          c.action('分享', 'i-share', function () { share(lat, lon, o.title); });
          if (o.pin) cardPin = L.marker(o.at, { icon: L.divIcon({ className: 'pt-place', iconSize: [32, 32], iconAnchor: [16, 30] }), interactive: false, keyboard: false, zIndexOffset: 2000 }).addTo(map);
        }
        card = c;
        el.classList.add('has-card');
        if (cardSize) cardSize.observe(box);
        if (opts.history && !replacing && !cardHist) {
          history.pushState({ mapcard: true }, '', location.href);
          cardHist = true;
        }
        return c;
      }
      function share(lat, lon, title) {
        var url = location.origin + '/map#@' + lat.toFixed(5) + ',' + lon.toFixed(5);
        if (navigator.share) navigator.share({ title: title || '聽見河唱地圖', url: url }).catch(noop);
        else copy(url);
      }
      /* 這裡是哪裡：放圖釘、開卡片，內容由 opts.here 填。 */
      function here(lat, lon) {
        var c = openCard({ title: lat.toFixed(5) + ', ' + lon.toFixed(5), at: [lat, lon], pin: true, kind: 'here' });
        if (opts.here) opts.here({ lat: lat, lon: lon }, c, api);
        return c;
      }
      if (!opts.pick && !opts.bare) map.on('contextmenu', function (e) {
        if (measuring || svMode) return;
        buzz('tick'); // 長按被辨識：手指蓋住了那一點
        here(e.latlng.lat, e.latlng.lng);
      });
      /* highlight(lines)：高亮一組折線（整條河），卡片關閉時移除；回傳範圍。lines 空的＝拿掉。 */
      function highlight(lines) {
        if (hl) { hl.remove(); hl = null; }
        if (!lines) return null;
        hl = L.layerGroup([
          L.polyline(lines, { className: 'map-hl-glow', interactive: false }),
          L.polyline(lines, { className: 'map-hl', interactive: false })
        ]).addTo(map);
        return hl.getLayers()[0].getBounds();
      }
      function fitBox(box) { map.fitBounds([[box[0], box[1]], [box[2], box[3]]], { padding: [40, 40], maxZoom: 16 }); }

      /* ---------- 搜尋列：座標、本站資料（河川、水位站、監視影像）、Google 地點 ----------
       * Google 地點用 Places（伺服器代打）：每次搜尋一個 session token（Autocomplete 到 Place Details 一起計費），
       * 400 ms 去抖、至少 2 字；選了才切到 Google 底圖（條款：結果只能放在 Google 地圖上），清單附 Google 標誌。
       * 最近搜尋存八筆；Google 地點只存 place ID 與名稱（條款允許）。 */
      var search = null;
      var KIND = { coord: ['座標', 'i-pin'], river: ['河川', 'i-river'], station: ['水位站', 'i-gauge'], camera: ['監視影像', 'i-cctv'], reservoir: ['水庫', 'i-drop'], google: ['Google 地點', 'i-pin'] };
      function addSearch() {
        var box = L.DomUtil.create('div', 'map-search', el);
        box.setAttribute('role', 'search');
        box.innerHTML = '<div class="map-search-bar"><span class="i i-search"></span>'
          + '<input type="search" placeholder="搜尋地點、河川、座標" aria-label="搜尋地點、河川、座標" autocomplete="off" enterkeyhint="search" maxlength="80">'
          + '<button type="button" class="map-search-x" aria-label="清除" hidden><span class="i i-x"></span></button></div>'
          + '<div class="map-search-list" role="listbox" aria-label="搜尋結果"></div>';
        shield(box);
        var input = box.querySelector('input'), list = box.querySelector('.map-search-list'), xBtn = box.querySelector('.map-search-x');
        // 按住講話（voice.js；這台不能語音輸入就不加）：邊講邊查，放開後結果清單留著讓人選
        if (window.RiverEyeVoice) RiverEyeVoice.can().then(function (on) {
          if (!on || dead) return;
          var mic = L.DomUtil.create('button', 'map-search-mic', box.querySelector('.map-search-bar'));
          mic.type = 'button';
          mic.setAttribute('aria-label', '按住講話');
          mic.setAttribute('aria-pressed', 'false');
          mic.innerHTML = '<span class="i i-mic"></span>';
          RiverEyeVoice.bind(mic, {
            start: function () {},
            text: function (t) { input.value = t; text = t.trim(); show(true); query(); },
            end: function (t) { if (t.trim()) { input.value = t.trim(); text = input.value; show(true); query(); } },
            fail: function (m, kind) { if (kind !== 'perm') say(m); }
          });
        });
        var token = '', seq = 0, ownTimer = 0, gTimer = 0, own = [], goo = [], shown = [], text = '', marker = null, open = false;
        function show(on) {
          open = on;
          box.classList.toggle('is-open', on);
          if (!on) list.replaceChildren();
        }
        function failed(e) {
          if (e.off) { googleDown(e.message || 'Google 搜尋暫停使用'); return; }
          if (e.status === 429) say('查詢太頻繁，請稍候');
        }
        function render() {
          shown = [];
          var html = '';
          if (!text) {
            var recent = store(RECENT_KEY) || [];
            if (recent.length) {
              html = '<h3 class="ms-h">最近搜尋</h3>' + recent.map(function (x) { return item(x, 'i-clock'); }).join('');
            }
          } else {
            ['coord', 'river', 'station', 'reservoir', 'camera'].forEach(function (k) {
              var part = own.filter(function (x) { return x.kind === k; });
              if (part.length) html += '<h3 class="ms-h">' + KIND[k][0] + '</h3>' + part.map(function (x) { return item(x); }).join('');
            });
            if (goo.length) html += '<h3 class="ms-h">' + KIND.google[0] + '<img class="ms-glogo" src="' + glogo() + '" alt="Google Maps"></h3>' + goo.map(function (x) { return item(x); }).join('');
            if (!html && !ownTimer && !gTimer) html = '<p class="map-search-none">找不到</p>';
          }
          list.innerHTML = html;
        }
        function item(x, icon) {
          shown.push(x);
          var sub = x.kind === 'river' && x.sub ? x.sub + '流域' : x.sub;
          return '<button type="button" role="option" data-i="' + (shown.length - 1) + '"><span class="ms-ic"><span class="i ' + (icon || KIND[x.kind][1]) + '"></span></span>'
            + '<span class="ms-t"><b>' + esc(x.main) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span></button>';
        }
        function query() {
          clearTimeout(ownTimer);
          clearTimeout(gTimer);
          var mine = ++seq;
          own = [];
          goo = [];
          ownTimer = gTimer = 0;
          xBtn.hidden = !text;
          if (!text) { render(); return; }
          if (opts.find) ownTimer = setTimeout(function () {
            opts.find.query(text).then(function (items) {
              if (mine !== seq) return;
              ownTimer = 0;
              own = items || [];
              render();
            }, function () { if (mine === seq) { ownTimer = 0; render(); } });
          }, 250);
          if (st.search && Array.from(text).length >= 2 && !/^[\s\d.,，;°'"NSEWnsew-]+$/.test(text)) gTimer = setTimeout(function () {
            token = token || uuid();
            var c = map.getCenter();
            getJSON('/api/geo/search?q=' + encodeURIComponent(text) + '&session=' + token + '&lat=' + c.lat.toFixed(4) + '&lon=' + c.lng.toFixed(4)).then(function (d) {
              if (mine !== seq) return;
              gTimer = 0;
              goo = (Array.isArray(d.items) ? d.items : []).map(function (x) { return { kind: 'google', id: x.id, main: x.main, sub: x.sub }; });
              render();
            }, function (e) { if (mine === seq) { gTimer = 0; render(); failed(e); } });
          }, 400);
          render();
        }
        function remember(x) {
          var keep = x.kind === 'google' ? { kind: 'google', id: x.id, main: x.main, sub: x.sub } : x;
          var recent = (store(RECENT_KEY) || []).filter(function (y) { return !(y.kind === keep.kind && y.main === keep.main && y.sub === keep.sub); });
          recent.unshift(keep);
          store(RECENT_KEY, recent.slice(0, 8));
        }
        function choose(x) {
          remember(x);
          input.value = x.main;
          xBtn.hidden = false;
          input.blur();
          show(false);
          if (x.kind === 'google') { chooseGoogle(x); return; }
          if (opts.pick) {
            if (x.box) fitBox(x.box);
            else map.setView([x.lat, x.lon], Math.max(map.getZoom(), 17));
            return;
          }
          if (x.kind === 'coord') { map.setView([x.lat, x.lon], Math.max(map.getZoom(), 16)); here(x.lat, x.lon); return; }
          if (opts.find && opts.find.pick) opts.find.pick(x, api);
        }
        function chooseGoogle(x) {
          var mine = ++seq;
          token = token || uuid();
          Promise.all([getJSON('/api/geo/place?id=' + encodeURIComponent(x.id) + '&session=' + token), useGoogle()]).then(function (got) {
            var d = got[0];
            token = ''; // Place Details 結束這次搜尋的 session
            if (mine !== seq || !baseType.google || dead) return; // 期間切回國土測繪中心：不顯示（條款）
            if (d.box) map.fitBounds([[d.box[0], d.box[1]], [d.box[2], d.box[3]]], { maxZoom: 17 });
            else map.setView([d.lat, d.lon], 17);
            if (opts.pick) return;
            var c = openCard({ title: x.main, sub: x.sub, at: [d.lat, d.lon], place: x.id, pin: true, kind: 'gplace' });
            if (st.key) c.action('詳細資訊', 'i-info', function () {
              var embed = app('embed');
              if (embed) embed('https://www.google.com/maps/embed/v1/place?key=' + encodeURIComponent(st.key) + '&q=place_id:' + encodeURIComponent(x.id) + '&language=zh-TW&region=TW', x.main);
            });
            c.google();
          }, function (e) { token = ''; failed(e); if (!e.off && !e.status) say(navigator.onLine === false ? '離線中，連線後再搜尋' : '搜尋失敗，請稍後再試'); });
        }
        input.addEventListener('focus', function () { show(true); render(); });
        input.addEventListener('input', function () { text = input.value.trim(); show(true); query(); });
        input.addEventListener('keydown', function (event) {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); input.blur(); show(false); }
          else if (event.key === 'Enter') {
            event.preventDefault();
            if (shown.length) choose(shown[0]);
          } else if (event.key === 'ArrowDown') {
            var first = list.querySelector('[data-i]');
            if (first) { event.preventDefault(); first.focus(); }
          }
        });
        list.addEventListener('keydown', function (event) {
          var b = event.target.closest('[data-i]');
          if (!b) return;
          var all = Array.from(list.querySelectorAll('[data-i]')), i = all.indexOf(b);
          if (event.key === 'ArrowDown' && all[i + 1]) { event.preventDefault(); all[i + 1].focus(); }
          else if (event.key === 'ArrowUp') { event.preventDefault(); (all[i - 1] || input).focus(); }
          else if (event.key === 'Escape') { event.preventDefault(); input.focus(); }
        });
        list.addEventListener('click', function (event) {
          var b = event.target.closest('[data-i]');
          if (b) choose(shown[Number(b.getAttribute('data-i'))]);
        });
        xBtn.addEventListener('click', function () { input.value = ''; text = ''; query(); input.focus(); });
        listen(document, 'pointerdown', function (event) { if (open && !box.contains(event.target)) show(false); });
        search = {
          blur: function () { if (open) { input.blur(); show(false); } },
          googleOff: function () { goo = []; if (open) render(); },
          clearPlace: function () { if (card && card.kind === 'gplace') closeCard(); }
        };
      }
      function clearGooglePlace() { if (search) search.clearPlace(); }
      if (opts.search) addSearch();

      /* ---------- 目前位置：藍點與誤差圈；再按一次跟隨移動，有方向感測時畫方向錐 ---------- */
      var me = null, meIcon = null, fix = null, watch = 0, following = false, compass = false, wanted = false;
      var bottom = new Tools({ position: 'bottomright' }).addTo(map).getContainer();
      var locateBtn = button('map-locate', '目前位置', 'i-locate');
      bottom.appendChild(locateBtn);
      function setFollow(on) {
        following = on;
        locateBtn.setAttribute('aria-pressed', String(on));
      }
      function drawMe(c) {
        var at = [c.latitude, c.longitude];
        fix = at;
        if (!me) {
          meIcon = L.divIcon({ className: 'pt-me', iconSize: [22, 22], html: '<span class="pt-hd"></span>' });
          me = { acc: L.circle(at, { radius: c.accuracy, className: 'pt-acc', interactive: false }), dot: L.marker(at, { icon: meIcon, interactive: false, keyboard: false, zIndexOffset: 3000 }) };
          me.acc.addTo(map);
          me.dot.addTo(map);
        } else {
          me.acc.setLatLng(at).setRadius(c.accuracy);
          me.dot.setLatLng(at);
        }
        var ring = me.acc.getElement();
        if (ring) ring.classList.toggle('is-off', c.accuracy > 1000); // 誤差超過一公里不畫圈
      }
      /* watch＝停止的函式。權限詢問中不算逾時（perm.js）。 */
      function startWatch(fly) {
        if (watch || !navigator.geolocation) return;
        var first = fly, O = { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 };
        var on = function (pos) {
          locateBtn.disabled = false;
          locateBtn.removeAttribute('aria-busy');
          drawMe(pos.coords);
          if (first) { first = false; buzz('ok'); map.flyTo(fix, Math.max(map.getZoom(), 16)); }
          else if (following) map.panTo(fix);
        };
        var off = function (err) {
          locateBtn.disabled = false;
          locateBtn.removeAttribute('aria-busy');
          stopWatch();
          wanted = false;
          setFollow(false);
          if (fly) buzz('err');
          if (!fly && fix) return;
          if (err.code === 1 && window.RiverEyePerm) RiverEyePerm.denied('geo');
          else say(err.code === 1 ? '沒有定位權限' : err.code === 3 ? '定位逾時，請到空曠處再試' : '暫時無法定位');
        };
        if (window.RiverEyePerm) watch = RiverEyePerm.watch(on, off, { timeout: O.timeout, maxAge: O.maximumAge });
        else {
          var id = navigator.geolocation.watchPosition(on, off, O);
          watch = function () { navigator.geolocation.clearWatch(id); };
        }
      }
      function stopWatch() { if (watch) { watch(); watch = 0; } }
      function onOrient(e) {
        var h = e.webkitCompassHeading != null ? e.webkitCompassHeading : e.absolute && e.alpha != null ? 360 - e.alpha : null;
        if (h == null || !me) return;
        var turn = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : 0;
        var dot = me.dot.getElement();
        if (dot) { dot.style.setProperty('--hd', Math.round((h + turn) % 360) + 'deg'); dot.classList.add('has-hd'); }
      }
      /* iOS 要在使用者點擊當下請求方向權限。 */
      function askCompass() {
        if (compass || !window.DeviceOrientationEvent) return;
        compass = true;
        var type = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
        var go = function () { listen(window, type, onOrient); };
        if (typeof DeviceOrientationEvent.requestPermission === 'function') DeviceOrientationEvent.requestPermission().then(function (s) { if (s === 'granted') go(); }).catch(noop);
        else go();
      }
      locateBtn.addEventListener('click', function () {
        if (!navigator.geolocation) { say('這個瀏覽器無法定位'); return; }
        askCompass();
        if (watch && fix) {
          setFollow(!following);
          if (following) map.flyTo(fix, Math.max(map.getZoom(), 16));
          return;
        }
        wanted = true;
        locateBtn.disabled = true;
        locateBtn.setAttribute('aria-busy', 'true');
        startWatch(true);
      });
      map.on('dragstart', function () { if (following) setFollow(false); });
      /* 到背景就停（省電），回來再開。還沒拿到第一個位置時不停：App 的系統權限詢問會讓頁面暫時隱藏，
       * 停掉的話使用者按了「不允許」也收不到結果、回來又重新要，被「不再詢問」擋住時就變成停不下來的迴圈（實機）。 */
      listen(document, 'visibilitychange', function () {
        if (document.hidden) { if (fix) stopWatch(); }
        else if (wanted) startWatch(false);
      });
      if (!opts.bare) {
        L.control.zoom({ position: 'bottomright', zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(map);
        L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 96 }).addTo(map);
      }

      /* ---------- 點位：群聚與熱度 ----------
       * 大圖釘（演示要一眼看到）：56×66 的水滴形，尖端對準座標，中間是呼叫端給的圖示（p.icon），p.badge 是右上角的小徽章。
       * 同外觀共用一個圖示；較新的蓋在上面。CLUSTER_MAX 以下把螢幕上 84px 內的點併成數字泡泡（顏色取多數的組別），
       * 點泡泡放大到看得見個別點位；CLUSTER_MAX 以上螢幕 40px 內的點（同一個地方的幾則）以中心排成一圈散開，每一則都看得到、點得到。 */
      var dots = L.layerGroup(), plist = [], pOpen = noop, icons = {}, heat = null;
      var PIN = [56, 66], TIP = [28, 63];
      function pinIcon(p) {
        var key = p.cls + '|' + (p.icon || '') + '|' + (p.badge || '');
        return icons[key] || (icons[key] = L.divIcon({ className: 'pt ' + p.cls, iconSize: PIN, iconAnchor: TIP,
          html: '<span class="pt-pin">' + (p.icon ? '<span class="' + p.icon + '"></span>' : '') + '</span>' + (p.badge ? '<span class="pt-badge"><span class="' + p.badge + '"></span></span>' : '') }));
      }
      var hubIcon = null;
      function drawPoints() {
        dots.clearLayers();
        var z = map.getZoom(), cells = {}, order = [], rank = {};
        plist.forEach(function (p, i) { rank[p.id] = (plist.length - i) * 1000; }); // 較新的（清單前面）蓋在上面
        function place(p, at) {
          L.marker(at, { icon: pinIcon(p), title: p.title || '', keyboard: false, zIndexOffset: rank[p.id] || 0 })
            .on('click', function () { pOpen(p.id); }).addTo(dots);
        }
        if (z >= CLUSTER_MAX) { // 同一個地方的幾則：排成一圈
          var groups = [];
          plist.forEach(function (p) {
            var pt = map.project([p.lat, p.lon], z);
            var g = groups.filter(function (x) { return x.c.distanceTo(pt) < 40; })[0];
            if (!g) { g = { c: pt, list: [] }; groups.push(g); }
            g.list.push(p);
          });
          groups.forEach(function (g) {
            var n = g.list.length;
            if (n === 1) { place(g.list[0], [g.list[0].lat, g.list[0].lon]); return; }
            var r = Math.max(30, 31 / Math.sin(Math.PI / n));
            hubIcon = hubIcon || L.divIcon({ className: 'pt-hub', iconSize: [14, 14] });
            L.marker(map.unproject(g.c, z), { icon: hubIcon, interactive: false, keyboard: false }).addTo(dots);
            g.list.forEach(function (p, i) {
              var a = -Math.PI / 2 + 2 * Math.PI * i / n;
              place(p, map.unproject(g.c.add(L.point(Math.cos(a) * r, Math.sin(a) * r)), z));
            });
          });
          return;
        }
        plist.forEach(function (p) {
          var pt = map.project([p.lat, p.lon], z), key = Math.floor(pt.x / 84) + ':' + Math.floor(pt.y / 84);
          if (!cells[key]) { cells[key] = []; order.push(key); }
          cells[key].push(p);
        });
        order.slice().reverse().forEach(function (key) {
          var list = cells[key];
          if (list.length === 1) { place(list[0], [list[0].lat, list[0].lon]); return; }
          var tally = {}, lat = 0, lon = 0;
          list.forEach(function (p) { tally[p.group] = (tally[p.group] || 0) + 1; lat += p.lat; lon += p.lon; });
          var top = Object.keys(tally).sort(function (a, b) { return tally[b] - tally[a]; })[0];
          var size = list.length < 10 ? 56 : list.length < 100 ? 66 : 76;
          L.marker([lat / list.length, lon / list.length], {
            icon: L.divIcon({ className: 'pt-cluster is-' + top, iconSize: [size, size], html: '<span>' + list.length + '</span>' }),
            title: list.length + ' 則', keyboard: false, zIndexOffset: 1e6
          }).on('click', function () {
            var b = L.latLngBounds(list.map(function (p) { return [p.lat, p.lon]; }));
            if (b.getNorthEast().equals(b.getSouthWest())) map.setView(b.getCenter(), CLUSTER_MAX);
            else map.fitBounds(b, { padding: [60, 60], maxZoom: Math.max(z + 2, CLUSTER_MAX) });
          }).addTo(dots);
        });
      }
      map.on('zoomend', function () { if (plist.length && map.hasLayer(dots)) drawPoints(); });
      var PAL = null;
      function palette() {
        if (PAL) return PAL;
        var c = document.createElement('canvas'), g = c.getContext('2d'), grad = g.createLinearGradient(0, 0, 256, 0);
        c.width = 256;
        c.height = 1;
        [[0, 'rgba(54,162,217,0)'], [0.25, '#36a2d9'], [0.5, '#3cc47c'], [0.75, '#f2c94c'], [1, '#e2601a']].forEach(function (s) { grad.addColorStop(s[0], s[1]); });
        g.fillStyle = grad;
        g.fillRect(0, 0, 256, 1);
        return (PAL = g.getImageData(0, 0, 256, 1).data);
      }
      var Heat = L.Layer.extend({
        onAdd: function (m) {
          this._c = L.DomUtil.create('canvas', 'map-heat leaflet-zoom-hide', m.getPane('heat'));
          this._g = this._c.getContext('2d', { willReadFrequently: true });
          m.on('moveend zoomend resize', this._draw, this);
          this._draw();
        },
        onRemove: function (m) {
          this._c.remove();
          m.off('moveend zoomend resize', this._draw, this);
        },
        _draw: function () {
          var m = this._map, size = m.getSize(), cv = this._c, g = this._g;
          L.DomUtil.setPosition(cv, m.containerPointToLayerPoint([0, 0]));
          cv.width = size.x;
          cv.height = size.y;
          if (!size.x || !size.y) return; // 容器隱藏中
          var r = Math.max(14, Math.min(42, 5 * (m.getZoom() - 4)));
          plist.forEach(function (p) {
            var pt = m.latLngToContainerPoint([p.lat, p.lon]);
            if (pt.x < -r || pt.y < -r || pt.x > size.x + r || pt.y > size.y + r) return;
            var grad = g.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, r);
            grad.addColorStop(0, 'rgba(0,0,0,.4)');
            grad.addColorStop(1, 'rgba(0,0,0,0)');
            g.fillStyle = grad;
            g.fillRect(pt.x - r, pt.y - r, r * 2, r * 2);
          });
          var img = g.getImageData(0, 0, size.x, size.y), d = img.data, pal = palette();
          for (var i = 3; i < d.length; i += 4) {
            var a = d[i];
            if (!a) continue;
            d[i - 3] = pal[a * 4];
            d[i - 2] = pal[a * 4 + 1];
            d[i - 1] = pal[a * 4 + 2];
            d[i] = Math.min(230, a * 2);
          }
          g.putImageData(img, 0, 0);
        }
      });
      if (opts.points) {
        dataLayers.unshift(
          { id: 'points', name: opts.points.name, icon: 'i-pin', on: true, add: function () { dots.addTo(map); drawPoints(); return { remove: function () { dots.remove(); } }; } },
          { id: 'heat', name: opts.points.name + '熱度', icon: 'i-heat', on: false, add: function () { heat = new Heat().addTo(map); return { remove: function () { heat.remove(); heat = null; } }; } }
        );
      }
      /* points(list, onOpen)：list 的每一點 { id, lat, lon, cls, group, title, icon, badge }；cls 決定外觀（顏色走 CSS 代幣），
       * icon／badge 是圖釘中間與右上角的圖示類別（例如 'i i-bird'），點擊呼叫 onOpen(id)。 */
      function points(list, onOpen) {
        plist = list;
        pOpen = onOpen || noop;
        if (map.hasLayer(dots)) drawPoints();
        if (heat) heat._draw();
      }
      function fit(list) {
        if (!list.length) return;
        map.fitBounds(L.latLngBounds(list.map(function (p) { return [p.lat, p.lon]; })), { padding: [48, 48], maxZoom: 15, animate: false });
      }
      var ring = null;
      function focus(lat, lon) {
        if (ring) ring.remove();
        ring = L.marker([lat, lon], { icon: L.divIcon({ className: 'pt-ring', iconSize: [84, 84], iconAnchor: [42, 79] }), interactive: false, keyboard: false, zIndexOffset: -1000 }).addTo(map); // 圈住圖釘的頭
        map.flyTo([lat, lon], Math.max(map.getZoom(), 17));
      }

      /* ---------- 啟動 ---------- */
      api.points = points;
      api.fit = fit;
      api.focus = focus;
      api.fresh = !view;
      api.destroy = destroy;
      api.card = openCard;
      api.closeCard = function () { closeCard(); };
      api.here = here;
      api.highlight = highlight;
      api.fitBox = fitBox;
      api.layerOn = layerOn;
      api.setLayer = setLayer;
      api.freshLayers = freshLayers;
      api.years = yearsOpen; // 打開時光機（畫面中心這裡有的年份）
      /* yearsAt([緯度, 經度])：那裡有的歷史圖與歷年影像（後台設故事的地圖用）；bases()：國土測繪中心的底圖（不含 Google）。 */
      api.yearsAt = function (at) {
        return timelineAt(at ? L.latLng(at[0], at[1]) : map.getCenter()).then(function (list) {
          return list.map(function (e) { return { id: 'y:' + e.id, name: e.name, year: Math.floor(e.key) }; });
        });
      };
      api.bases = function () { return TYPES.filter(function (t) { return !t.google; }).map(function (t) { return { id: t.id, name: t.name }; }); };
      /* base(id)：換底圖，回傳它的名稱；year(年, [緯度, 經度])：換成那裡那一年的歷史圖（同一年有幾張取第一張，沒有就失敗）。 */
      api.base = function (id) { return setBase(id).then(function () { return baseType ? baseType.name : ''; }); };
      api.year = function (y, at) {
        return timelineAt(at ? L.latLng(at[0], at[1]) : map.getCenter()).then(function (list) {
          var hit = list.filter(function (e) { return Math.floor(e.key) === y; })[0];
          if (!hit) throw new Error('no ' + y);
          return api.base('y:' + hit.id);
        });
      };
      api.shield = shield;
      api.google = function () { return st; };
      setBase(opts.base || store(BASE_KEY)).catch(noop);
      applyAll();
      google().then(function (s) {
        if (dead) return;
        st = s; // 同一頁共用：任一張地圖停用 Google，其他地圖下次使用時也看得到
        renderPanel();
      });
      function destroy() {
        dead = true;
        closeCard(true);
        reportTiles();
        clearTimeout(creditTimer);
        themeWatch.disconnect();
        if (cardSize) cardSize.disconnect();
        stopWatch();
        off.forEach(function (f) { f(); });
        map.remove();
      }
      return api;
    });
  }

  /* pick(at)：全螢幕選點。拖動地圖讓中央的圖釘對準位置，按「確定」回傳 { lat, lon }，取消回傳 null。
   * 起點：at（已有座標）放大到街道；沒有就沿用地圖畫面上次的視野。Esc 與返回鍵關閉對話框＝取消：
   * 開著時佔一筆瀏覽紀錄（app.js 的 popstate 問 back）——Chrome 的返回鍵會關掉 modal dialog，App 的 WebView 不會，會直接離開這一頁。 */
  var picking = null, pickDlg = null, pickSwallow = false;
  function pick(at, find) {
    if (picking) return picking;
    var dlg = document.createElement('dialog');
    dlg.className = 'map-pick';
    dlg.setAttribute('aria-label', '在地圖上選位置');
    dlg.innerHTML = '<div class="map-pick-map"></div>'
      + '<svg class="map-pick-pin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22.5s-7.5-6.6-7.5-12.5a7.5 7.5 0 0 1 15 0c0 5.9-7.5 12.5-7.5 12.5z"/><circle cx="12" cy="10" r="2.8"/></svg>'
      + '<div class="map-pick-bar"><button type="button" class="btn btn--secondary" data-act="cancel">取消</button>'
      + '<button type="button" class="btn btn--primary" data-act="ok" disabled>確定</button></div>';
    document.body.appendChild(dlg);
    dlg.showModal();
    pickDlg = dlg;
    history.pushState(Object.assign({}, history.state || {}, { mpick: 1 }), '', location.href);
    var ctrl = null, result = null;
    picking = new Promise(function (resolve) {
      dlg.addEventListener('close', function () {
        if (ctrl) ctrl.destroy();
        dlg.remove();
        picking = pickDlg = null;
        if (history.state && history.state.mpick) { pickSwallow = true; history.back(); }
        resolve(result);
      });
    });
    dlg.addEventListener('click', function (event) {
      var b = event.target.closest('[data-act]');
      if (!b) return;
      if (b.getAttribute('data-act') === 'ok' && ctrl) {
        var c = ctrl.map.getCenter();
        result = { lat: +c.lat.toFixed(6), lon: +c.lng.toFixed(6) };
      }
      dlg.close();
    });
    var view = at && isFinite(at.lat) && isFinite(at.lon) ? { lat: at.lat, lon: at.lon, z: 17 } : null;
    create(dlg.querySelector('.map-pick-map'), { view: view, remember: false, search: true, pick: true, find: find || (window.RiverEyeMapInfo && RiverEyeMapInfo.find) }).then(function (c) {
      if (!dlg.open) { c.destroy(); return; }
      ctrl = c;
      c.map.on('movestart', function () { dlg.classList.add('is-moving'); });
      c.map.on('moveend', function () { dlg.classList.remove('is-moving'); });
      dlg.querySelector('[data-act="ok"]').disabled = false;
    }, function () {
      say(navigator.onLine === false ? '離線中，連線後才能在地圖上選' : '地圖載入失敗，請稍後再試');
      dlg.close();
    });
    return picking;
  }

  function back() {
    if (pickSwallow) { pickSwallow = false; return true; }
    if (pickDlg && pickDlg.open) { pickDlg.close(); return true; } // 那一筆已經被返回鍵拿掉了，close 不再 history.back()
    return false;
  }

  window.RiverEyeMap = { load: load, create: create, pick: pick, back: back };
})();
