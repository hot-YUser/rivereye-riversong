/* guide.js：新手教學——按首頁底部的「新手教學」才開始（不自動彈出），在真實畫面上一步一步帶著點過核心功能，約一分鐘。
 * 每一步畫面變暗、只亮出目標（聚光燈），旁邊的泡泡說明。「動手」的步驟要親手點亮起來的地方——畫面真的跳轉、面板真的打開，
 * 也可以按「幫我按」；「說明」的步驟按「下一步」。洞外有透明擋板，教學中只能點亮起來的地方（點到別處泡泡會晃一下提醒）。
 * 等目標時中央顯示處理中；等不到（例如資料還沒載好）就跳過那一步。只用 index.html 的畫面（首頁、地圖、記錄），不換頁也不開對話框；
 * Esc、略過都會結束。不接返回鍵：地圖的資訊卡自己用瀏覽紀錄開關。 */
(function () {
  'use strict';
  var SHOWCASE = [24.17, 120.625, 13]; // 與 app.js 的展示區（筏子溪）同一處
  var VIEWS = { home: 'homeView', map: 'mapView', chat: 'chatView', report: 'reportView', data: 'dataView', river: 'riverView', story: 'storyView', stats: 'statsView' };

  function app() { return window.RiverEyeApp; }
  function q(sel) { return typeof sel === 'function' ? sel() : document.querySelector(sel); }
  function visible(el) {
    if (!el || !el.isConnected || el.closest('[hidden]')) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }
  function current() {
    for (var k in VIEWS) { var v = document.getElementById(VIEWS[k]); if (v && !v.hidden) return k; }
    return '';
  }

  /* ---------- 準備與收尾的小動作 ---------- */
  function toShowcase() { // 地圖到展示區，時光機一定有年份可以看
    var v = null;
    try { v = JSON.parse(localStorage.getItem('rivereye-map-view') || 'null'); } catch (_) {}
    if (!v || v.z < 12 || Math.abs(v.lat - SHOWCASE[0]) > 0.05 || Math.abs(v.lon - SHOWCASE[1]) > 0.05) app().mapGo({ at: SHOWCASE });
  }
  function click(sel) { var el = q(sel); if (el && visible(el)) el.click(); }
  function closeYears() { // 開著就關；還在找年份（處理中）就取消，免得晚一步才打開
    var b = q('.leaflet-top .map-years-btn');
    if (b && (b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-busy') === 'true')) b.click();
  }

  /* view：在哪個畫面（不在就換過去）；el：目標；tap：要親手點；until：點了之後等到這個條件才算完成；
   * setup：找目標前先做的事；after：「下一步」之後收尾；wait：等目標的時限（毫秒）；hold：點了之後等 until 的時限（預設 8 秒）。 */
  var STEPS = [
    { welcome: true, t: '歡迎來到聽見河唱', s: '我是秧仔！花一分鐘，跟著亮起來的地方點一遍，就會用了。' },
    { view: 'home', el: '.hero [data-listen]', t: '聽', s: '按下「聽」，河邊的鳥、蛙、蟲一個個跳出來；也能選手機裡錄好的錄音檔。' },
    { view: 'home', el: '.hero [data-pick="camera"]', t: '拍', s: '看到河川的美好或狀況就拍下來；聲音與相片都是一則紀錄，位置和時間會自動帶入。' },
    { view: 'home', el: '#homeAsk', t: '問問河', s: '打字，或按住麥克風用說的：河況、生態，或遇到狀況該找誰。' },
    { view: 'home', el: '#timeRail', t: '時光', s: '回到同一個地方記錄，相片和聲音就接成一條時間軸，可以回放，也能追蹤。' },
    { view: 'home', el: '#siteNav a[href="/story"]', t: '河川故事', s: '一條河的百年故事：往下讀，地圖跟著換年代。點「故事」看看。', tap: true, until: function () { return current() === 'story'; } },
    { el: '#siteNav a[href="/map"]', t: '打開地圖', s: '大家的紀錄都在地圖上。點「地圖」。', tap: true, until: function () { return current() === 'map'; } },
    { view: 'map', el: '.leaflet-top .map-layers', setup: toShowcase, wait: 20000, t: '圖層', s: '水情、水質、生態等資料都在這裡，需要時再打開。' },
    { view: 'map', el: '.leaflet-top .map-years-btn', setup: closeYears, t: '時光機', s: '看看這裡百年前的樣子。點它！', tap: true, hold: 20000,
      until: function () { return visible(q('.map-years')); } },
    { view: 'map', el: '.map-years', t: '拖動年份', s: '左右拖動，比對 1904 年到今天的河道變化。', after: closeYears },
    { el: '#siteNav a[href="/collect"]', t: '圖鑑', s: '最後，點「圖鑑」。', tap: true, until: function () { return current() === 'collect'; } },
    { view: 'collect', el: '#collectView .dx-hero', wait: 8000, t: '河的集章冊', s: '聽到的鳥和蛙會變成一包包的章，拆開才知道是誰。沿著河去過的時光點會蓋上章，黑色剪影是這條河有、你還沒遇到的。' },
    { done: true, t: '完成！', s: '你已經會用聽見河唱了。想再逛一次，戳戳我，或按首頁最下面的「新手教學」。' }
  ];
  var COUNT = STEPS.length - 2; // 進度不算歡迎與完成

  var root = null, hole, tip, blocks, cur = -1, step = null, target = null, token = 0, raf = 0, waiting = false;

  function build() {
    root = document.createElement('div');
    root.className = 'guide is-busy';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', '新手教學');
    root.innerHTML = '<div class="guide-hole"></div>' + ['t', 'b', 'l', 'r', 'c'].map(function (k) { return '<div class="guide-block" data-b="' + k + '"></div>'; }).join('')
      + '<div class="guide-tip" aria-live="polite"></div><div class="guide-wait" aria-hidden="true"></div>';
    document.body.appendChild(root);
    hole = root.querySelector('.guide-hole');
    tip = root.querySelector('.guide-tip');
    blocks = {};
    root.querySelectorAll('.guide-block').forEach(function (b) { blocks[b.getAttribute('data-b')] = b; });
    root.addEventListener('click', function (event) {
      var b = event.target.closest('[data-g]');
      // 教學的按鈕不往外傳：「幫我按」打開的面板或選單，會被頁面上「點到外面就關」的監聽當成點到外面
      if (b) { event.stopPropagation(); act(b.getAttribute('data-g')); return; }
      if (event.target.classList.contains('guide-block') && step && !step.welcome && !step.done && !waiting) nudge(); // 點到亮處以外：提醒
    });
  }

  function start() {
    if (!document.getElementById('homeView')) return;
    try { localStorage.setItem('rivereye-tour', 'done'); } catch (_) {} // 秧仔就不再問要不要帶你逛
    if (root) end(false);
    build();
    go(0);
    raf = requestAnimationFrame(place);
  }
  function end(finished) {
    token++;
    cancelAnimationFrame(raf);
    step = null;
    target = null;
    if (root) { root.remove(); root = null; }
    if (finished && app()) { app().show('home', { push: true }); window.scrollTo(0, 0); if (window.RiverEyeMascot) setTimeout(RiverEyeMascot.cheer, 900); } // 秧仔到首頁後歡呼
  }
  function act(what) {
    if (what === 'skip') { end(false); return; }
    if (what === 'end') { end(true); return; }
    if (what === 'next') { if (step && step.after) step.after(); go(cur + 1); return; }
    if (what === 'do' && live()) target.click(); // 幫我按：和親手點一樣走 tapped
  }

  function go(i) {
    var my = ++token;
    waiting = false;
    if (i >= STEPS.length) { end(true); return; }
    cur = i;
    step = STEPS[i];
    target = null;
    root.classList.add('is-busy');
    root.classList.remove('is-ok');
    if (step.view && current() !== step.view) app().show(step.view, { push: true });
    if (step.setup) step.setup();
    locate(step, my).then(function (el) {
      if (my !== token) return;
      if (step.el && !el) { go(i + 1); return; } // 等不到：這一步跳過
      target = el;
      if (el) reveal(el);
      paint();
      root.classList.remove('is-busy');
      var main = tip.querySelector('.btn--primary');
      if (main) main.focus({ preventScroll: true });
    });
  }
  /* 目標要在畫面裡：頁面捲到它（高的靠上、留出泡泡的位置），問問河的對話區捲它自己；地圖上的元素不捲（會捲動 Leaflet 容器）。
   * 立即捲到位，泡泡才不會在捲動途中定位。 */
  function reveal(el) {
    if (el.closest('#mapView') || el.closest('#siteNav')) return;
    var r = el.getBoundingClientRect(), top = (document.querySelector('.appbar') || { offsetHeight: 56 }).offsetHeight + 12;
    var tall = r.height > innerHeight * 0.35;
    if (!tall && r.top >= top && r.bottom <= innerHeight - 90) return;
    var box = el.closest('.chat-scroll');
    if (box) { box.scrollTop += r.top - box.getBoundingClientRect().top - 12; return; }
    window.scrollTo(0, Math.max(0, scrollY + r.top - (tall ? top : (innerHeight - r.height) / 2)));
  }
  function locate(s, my) {
    var t0 = Date.now(), limit = s.wait || 8000;
    return new Promise(function (done) {
      (function look() {
        if (my !== token) { done(null); return; }
        if (!s.el) { done(null); return; }
        var el = q(s.el);
        if (el && visible(el)) { done(el); return; }
        if (Date.now() - t0 > limit) { done(null); return; }
        setTimeout(look, 120);
      })();
    });
  }

  /* 目標被重新產生（例如地圖移動後「這一帶」整排重畫）就換成新的那一個。 */
  function live() {
    if (target && !target.isConnected && step && step.el) { var el = q(step.el); if (el) target = el; }
    return target;
  }
  /* 親手點了目標（或按了「幫我按」）：打勾，等畫面真的變了（until）再到下一步；等的期間洞也擋住，再點一次不會又關掉。 */
  document.addEventListener('click', function (event) {
    if (!step || !step.tap || !live() || waiting || !target.contains(event.target)) return;
    waiting = true;
    root.classList.add('is-ok');
    var my = token, t0 = Date.now();
    (function check() {
      if (my !== token) return;
      if (!step.until || step.until() || Date.now() - t0 > (step.hold || 8000)) { setTimeout(function () { if (my === token) go(cur + 1); }, 420); return; }
      setTimeout(check, 120);
    })();
  }, true);
  document.addEventListener('keydown', function (event) { if (root && event.key === 'Escape') end(false); });

  function esc(v) { return String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function paint() {
    var s = step, n = cur, html = '';
    root.classList.toggle('is-tap', Boolean(s.tap));
    root.classList.toggle('is-center', !target);
    var yz = !document.documentElement.classList.contains('yz-off'); // 教學由秧仔（2D）帶著走；關掉秧仔就用標誌
    if (s.welcome || s.done) {
      html = (yz ? '<svg class="guide-yz2d' + (s.done ? ' is-done' : '') + '" viewBox="0 0 120 120" aria-hidden="true"><use href="#yz2d"/></svg>'
        : '<div class="guide-mark">' + (s.done ? '<span class="i i-check"></span>' : (document.querySelector('.appbar-brand img') || {}).outerHTML || '') + '</div>')
        + '<h2>' + esc(s.t) + '</h2><p>' + esc(s.s) + '</p><div class="guide-acts">'
        + (s.welcome ? '<button type="button" class="btn btn--secondary btn--small" data-g="skip">略過</button><button type="button" class="btn btn--primary btn--small" data-g="next">開始</button>'
          : '<button type="button" class="btn btn--primary btn--small" data-g="end">開始使用</button>') + '</div>'
        + (s.done ? '<div class="guide-burst" aria-hidden="true">' + new Array(18).join('<i></i>') + '<i></i></div>' : '');
    } else {
      html = (yz ? '<svg class="guide-yz" viewBox="30 6 72 64" aria-hidden="true"><use href="#yz2d"/></svg>' : '') + '<div class="guide-bar"><i style="width:' + Math.round(n / COUNT * 100) + '%"></i></div>'
        + '<div class="guide-head"><span class="guide-n">' + n + '／' + COUNT + '</span><button type="button" class="guide-skip" data-g="skip">略過教學</button></div>'
        + '<h2>' + esc(s.t) + '</h2><p>' + esc(s.s) + '</p><div class="guide-acts">'
        + (s.tap ? '<span class="guide-hint"><span class="guide-dot"></span>點亮起來的地方</span><button type="button" class="btn btn--secondary btn--small" data-g="do">幫我按</button>'
          : '<button type="button" class="btn btn--primary btn--small" data-g="next">下一步</button>') + '</div>';
    }
    tip.innerHTML = html + '<span class="guide-ok" aria-hidden="true"><span class="i i-check"></span></span>';
  }
  function nudge() {
    tip.classList.remove('is-nudge');
    void tip.offsetWidth;
    tip.classList.add('is-nudge');
  }

  /* 每一影格對齊目標（地圖載入、面板展開、捲動都跟得上）：洞、四周的擋板、泡泡與箭頭。 */
  function place() {
    raf = requestAnimationFrame(place);
    if (!root || !step) return;
    var vw = innerWidth, vh = innerHeight, x, y, w, h, rad = 14;
    var r = live() && visible(target) ? target.getBoundingClientRect() : null;
    if (r) {
      var pad = 6;
      x = Math.max(4, r.left - pad); y = Math.max(4, r.top - pad);
      w = Math.min(vw - 4, r.right + pad) - x; h = Math.min(vh - 4, r.bottom + pad) - y;
      rad = Math.max(12, (parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0) + pad);
      var th0 = tip.offsetHeight + 28; // 太高、上下都放不下泡泡：只亮上半部，泡泡放下面
      if (vh - (y + h) < th0 && y < th0) h = Math.max(60, vh - y - th0);
    } else { x = vw / 2; y = vh / 2; w = 0; h = 0; }
    hole.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    hole.style.width = w + 'px';
    hole.style.height = h + 'px';
    hole.style.borderRadius = Math.min(rad, w / 2, h / 2 || rad) + 'px';
    box(blocks.t, 0, 0, vw, y);
    box(blocks.b, 0, y + h, vw, vh - y - h);
    box(blocks.l, 0, y, x, h);
    box(blocks.r, x + w, y, vw - x - w, h);
    var open = step.tap && !waiting;
    box(blocks.c, x, y, open ? 0 : w, open ? 0 : h); // 說明的步驟、已經點過：洞裡也不能點
    var tw = tip.offsetWidth, th = tip.offsetHeight, tx, ty, side;
    if (!r) { tx = (vw - tw) / 2; ty = (vh - th) / 2; side = ''; }
    else {
      var below = vh - (y + h), above = y;
      side = below >= th + 18 || below >= above ? 'below' : 'above';
      ty = side === 'below' ? Math.min(y + h + 14, vh - th - 8) : Math.max(8, y - th - 14);
      tx = Math.max(12, Math.min(x + w / 2 - tw / 2, vw - tw - 12));
      tip.style.setProperty('--ax', Math.max(18, Math.min(x + w / 2 - tx, tw - 18)) + 'px');
    }
    tip.setAttribute('data-side', side);
    tip.style.transform = 'translate(' + Math.round(tx) + 'px,' + Math.round(ty) + 'px)';
    var ok = tip.querySelector('.guide-ok');
    if (ok && r) ok.style.transform = 'translate(' + (x + w / 2 - tx - 22) + 'px,' + (y + h / 2 - ty - 22) + 'px)';
  }
  function box(el, x, y, w, h) {
    el.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    el.style.width = Math.max(0, w) + 'px';
    el.style.height = Math.max(0, h) + 'px';
  }

  var again = document.getElementById('guideAgain');
  if (again) again.addEventListener('click', start);

  window.RiverEyeGuide = { start: start };
})();
