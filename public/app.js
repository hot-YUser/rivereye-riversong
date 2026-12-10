/* app.js：App 外殼——分頁列、畫面切換、連線與待傳狀態、通知、最新回報與地圖、資料來源、安裝提示與待傳回報補送。
 * 首頁（/）、記錄（/report）、圖鑑（/collect，collect.js）、地圖（/map）、問問河（/chat，chat.js）、資料來源（/data）、河川名片（/river/河名，river.js）、
 * 河川故事（/story/網址代碼#章節，story.js）與常見問題（/faq）是同一份文件的畫面，切換只改顯示與網址，不重新載入；/r/編號 是首頁加上那則回報的詳情。 */
(function () {
  'use strict';
  var Box = window.RiverEyeOutbox;
  var homeView = document.getElementById('homeView');
  var reportView = document.getElementById('reportView');
  var mapView = document.getElementById('mapView');
  var dataView = document.getElementById('dataView');
  var riverView = document.getElementById('riverView');
  var storyView = document.getElementById('storyView');
  var chatView = document.getElementById('chatView');
  var statsView = document.getElementById('statsView');
  var faqView = document.getElementById('faqView');
  var mascotView = document.getElementById('mascotView');
  var timeView = document.getElementById('timeView');
  var collectView = document.getElementById('collectView');
  var PATHS = { home: '/', report: '/report', map: '/map', data: '/data', chat: '/chat', stats: '/stats', week: '/week', story: '/story', faq: '/faq', time: '/time', mascot: '/mascot', collect: '/collect' };
  var TITLES = { home: '聽見河唱～共創河川聲景地圖', report: '記錄｜聽見河唱', map: '地圖｜聽見河唱', data: '資料來源｜聽見河唱', chat: '問問河｜聽見河唱',
    stats: '統計｜聽見河唱', week: '每週河川｜聽見河唱', faq: '常見問題｜聽見河唱', time: '時光｜聽見河唱', mascot: '秧仔互動指南｜聽見河唱', collect: '圖鑑｜聽見河唱' };
  var current = '', riverNow = '', timeNow = '';

  /* 河川名片的網址：/river/河名?basin=流域；河川故事：/story/網址代碼（兩者前綴都是 7 個字元），/story 是故事總覽。 */
  function riverFrom(loc) {
    var name = '';
    try { name = decodeURIComponent(loc.pathname.slice(7)); } catch (_) {}
    return { name: name, basin: new URLSearchParams(loc.search).get('basin') || '' };
  }
  function riverURL(r) { return '/river/' + encodeURIComponent(r.name) + (r.basin ? '?basin=' + encodeURIComponent(r.basin) : ''); }
  function storyURL(r) { return r.name ? '/story/' + encodeURIComponent(r.name) : '/story'; }

  function $(id) { return document.getElementById(id); }
  function noop() {}
  // 帶上登入身分：示範帳號（users.demo）要看得到自己的回報（動態、詳情）
  function authHeaders() { return window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {}; }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 畫面切換 ---------- */
  function show(name, opts) {
    opts = opts || {};
    if (name === 'home' && /^#faq/.test(opts.hash || '')) name = 'faq'; // 舊連結 /#faq-perm：常見問題搬到 /faq 了
    var river = name === 'river' ? opts.river || riverFrom(location) : null;
    var story = name === 'story' ? opts.story || riverFrom(location) : null;
    var query = name === 'stats' ? (opts.query != null ? opts.query : location.search) : '';
    var weekPath = name === 'week' ? (opts.path || (location.pathname.indexOf('/week') === 0 ? location.pathname : '/week')) : '';
    var faqPath = name === 'faq' ? PATHS.faq + (opts.hash || '') : '';
    var timePath = name === 'time' ? (opts.path || (location.pathname.indexOf('/time') === 0 ? location.pathname : '/time')) : '';
    if (!homeView || !reportView || !mapView || !dataView || !riverView || !storyView || !chatView || !statsView || !faqView || !timeView || !mascotView || !collectView) {
      if (name !== 'home') location.href = river ? riverURL(river) : story ? storyURL(story) + (opts.hash || '') : faqPath || timePath || weekPath || PATHS[name] + query;
      return;
    }
    var url = name === 'home' ? '/' + (opts.hash || '') : river ? riverURL(river) : story ? storyURL(story) + (opts.hash || '') : name === 'week' ? weekPath : faqPath || timePath || PATHS[name] + query;
    if (opts.push && location.pathname + location.search + location.hash !== url) history.pushState(null, '', url);
    else if (name === 'faq' && location.pathname === '/') history.replaceState(null, '', url);
    var moved = current !== name;
    if (moved) {
      var first = !current, prev = current, card = first || opts.restore ? null : clickedCard(); // 被點的卡片要在換畫面前量（換完它就藏起來了）
      if (window.RiverEyeMascot) RiverEyeMascot.leave(); // 秧仔的位置也要在換之前記下
      if (current === 'chat' && window.RiverEyeChat) RiverEyeChat.hide();
      if (current === 'story' && window.RiverEyeStory) RiverEyeStory.hide();
      if (current === 'report' && window.RiverEyeReport) RiverEyeReport.hide();
      if (current === 'home') hearStop();
      if (current === 'time' && window.RiverEyeTime) { RiverEyeTime.hide(); timeNow = ''; }
      if (current === 'collect' && window.RiverEyeCollect) RiverEyeCollect.hide();
      current = name;
      homeView.hidden = name !== 'home';
      reportView.hidden = name !== 'report';
      mapView.hidden = name !== 'map';
      dataView.hidden = name !== 'data';
      riverView.hidden = name !== 'river';
      storyView.hidden = name !== 'story';
      chatView.hidden = name !== 'chat';
      statsView.hidden = name !== 'stats' && name !== 'week';
      faqView.hidden = name !== 'faq';
      mascotView.hidden = name !== 'mascot';
      timeView.hidden = name !== 'time';
      collectView.hidden = name !== 'collect';
      document.title = TITLES[name] || TITLES.home;
      document.querySelectorAll('#siteNav a.tab').forEach(function (a) {
        if (a.getAttribute('href') === PATHS[name]) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      });
      placePill(!first);
      if (!first && !opts.hash && !opts.restore) window.scrollTo(0, 0);
      if (window.RiverEyeMascot && name !== 'story') RiverEyeMascot.view(name); // 故事等內容換好再叫（讀文章時秧仔揮手離場）
      if (!first) enterView(({ home: homeView, report: reportView, map: mapView, data: dataView, river: riverView, story: storyView, chat: chatView, stats: statsView, week: statsView, faq: faqView, time: timeView, mascot: mascotView, collect: collectView })[name], name, prev, card, opts); // 開頁時的第一個畫面不播
      if (name === 'map') openMap();
      if (name === 'data') loadSources();
      if (name === 'chat' && window.RiverEyeChat) RiverEyeChat.show();
      if (name === 'collect' && window.RiverEyeCollect) RiverEyeCollect.show($('collectPage'));
    }
    if ((name === 'stats' || name === 'week') && window.RiverEyeStats) RiverEyeStats.show(statsView, name, name === 'week' ? weekPath : query);
    if (river && river.name + '|' + river.basin !== riverNow && window.RiverEyeRiver) {
      riverNow = river.name + '|' + river.basin;
      document.title = river.name + '｜聽見河唱';
      RiverEyeRiver.show($('riverPage'), river.name, river.basin);
      if (!opts.restore) window.scrollTo(0, 0);
    }
    if (name === 'time' && timePath !== timeNow && window.RiverEyeTime) {
      timeNow = timePath;
      RiverEyeTime.show($('timePage'), timePath);
      if (!opts.restore) window.scrollTo(0, 0);
    }
    if (story && window.RiverEyeStory) { // 故事內容非同步載入，#章節由 story.js 自己捲過去
      document.title = '河川故事｜聽見河唱';
      RiverEyeStory.show($('storyPage'), story.name, opts.hash);
      if (moved && window.RiverEyeMascot) RiverEyeMascot.view('story');
      return;
    }
    if (name === 'map' && live) usePending();
    // 被截斷的分享連結（#100%）解碼會丟錯：只略過捲動，不能讓啟動中斷。
    var id = opts.hash ? opts.hash.slice(1) : '';
    try { id = decodeURIComponent(id); } catch (_) {}
    var target = id && document.getElementById(id);
    if (target && target.tagName === 'DETAILS') target.open = true; // 常見問題的一題（/faq#faq-perm）直接打開
    if (target) target.scrollIntoView();
  }

  /* ---------- 換頁的動態（motion.js；styles.css「動態」） ----------
   * 被點的是一張卡片（往下一層：河川名片、時光的地方、故事、常見問題…）就從它的外框展開；分頁之間依左右順序滑入，
   * 返回時從左邊回來。地圖與問問河本身是固定定位的全螢幕畫面，只淡入（clip 一張大地圖太重）。分頁列與頂列的連結不算卡片。 */
  var TABS = ['collect', 'map', 'home', 'story', 'chat'];
  function clickedCard() {
    var M = window.RiverEyeMotion, o = M && M.origin(900);
    var c = o && o.el && o.el.closest && o.el.closest('a[href], [data-report], button');
    if (!c || c.closest('#siteNav, .appbar')) return null;
    var r = c.getBoundingClientRect();
    return r.width && r.height ? { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null;
  }
  function enterView(view, name, prev, card, opts) {
    var M = window.RiverEyeMotion;
    if (!M || !view) return;
    if (name === 'map' || name === 'chat') { M.go(view, [{ opacity: 0 }, { opacity: 1 }], { duration: M.T.base, key: 'enter' }); return; }
    if (card && M.expand(view, card, { key: 'enter' })) return; // 卡片已經捲出畫面就改用滑入
    var a = TABS.indexOf(prev), b = TABS.indexOf(name), dir = a >= 0 && b >= 0 ? (b > a ? 1 : -1) : opts.restore ? -1 : 1;
    if (name === 'report') { M.go(view, [{ opacity: 0 }, { opacity: 1 }], { duration: M.T.base, key: 'enter' }); return; } // 「說給河聽」的按鈕是固定定位：不能位移
    M.go(view, [{ opacity: 0, transform: 'translateX(' + 32 * dir + 'px)' }, { opacity: 1, transform: 'none' }], { duration: M.T.base, key: 'enter' });
  }

  /* 分頁列亮起的那塊底色（styles.css 的 .tab-pill）跟著目前的分頁滑過去；首頁是正中間實心的主按鈕，到那裡就淡掉。 */
  var pill = null, pillAt = null;
  function placePill(animate) {
    var nav = $('siteNav');
    if (!nav) return;
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'tab-pill';
      pill.setAttribute('aria-hidden', 'true');
      nav.insertBefore(pill, nav.firstChild);
      nav.classList.add('has-pill');
      window.addEventListener('resize', function () { placePill(false); });
    }
    var M = window.RiverEyeMotion, cur = nav.querySelector('a.tab[aria-current="page"]:not(.tab--primary) .tab-ic');
    var n = nav.getBoundingClientRect(), r = cur && cur.getBoundingClientRect();
    if (!r || !r.width || !n.width) {
      if (pillAt && animate && M) M.go(pill, [{ opacity: 1 }, { opacity: 0, transform: 'scale(.6)' }], { duration: M.T.fast, fill: 'both', key: 'pill' });
      else pill.style.opacity = '0';
      pillAt = null;
      return;
    }
    var at = { x: r.left - n.left, y: r.top - n.top };
    pill.style.cssText = 'left:' + at.x + 'px;top:' + at.y + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
    if (animate && M && pillAt) M.go(pill, [{ transform: 'translate(' + (pillAt.x - at.x) + 'px, ' + (pillAt.y - at.y) + 'px)' }, { transform: 'none' }], { duration: M.T.base, easing: M.E.out, key: 'pill' });
    else if (animate && M) M.go(pill, [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], { duration: M.T.base, easing: M.E.pop, key: 'pill' });
    pillAt = at;
  }

  function viewOf(path) {
    return path === '/report' ? 'report' : path === '/map' ? 'map' : path === '/data' ? 'data' : path === '/chat' ? 'chat' : path === '/stats' ? 'stats' : path === '/faq' ? 'faq' : path === '/mascot' ? 'mascot' : path === '/collect' ? 'collect' : path === '/time' || path.indexOf('/time/') === 0 ? 'time'
      : path === '/week' || path.indexOf('/week/') === 0 ? 'week'
      : path.indexOf('/river/') === 0 ? 'river' : path === '/story' || path.indexOf('/story/') === 0 ? 'story' : 'home';
  }

  /* 同一文件內的連結（/、/report、/map、/data、/#feed…）只切畫面，選好的相片與填到一半的表單都留著。
   * 同一路徑的 #錨點（例如「跳至主要內容」）交給瀏覽器原生處理，捲動與焦點才正確。 */
  document.addEventListener('click', function (event) {
    if (!homeView || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var a = event.target.closest && event.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download')) return;
    var url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    if (viewOf(url.pathname) === 'faq' || (url.pathname === '/' && /^#faq/.test(url.hash))) { event.preventDefault(); show('faq', { push: true, hash: url.hash }); return; }
    if (viewOf(url.pathname) === 'time') { event.preventDefault(); show('time', { push: true, path: url.pathname }); return; }
    if (viewOf(url.pathname) === 'river') { event.preventDefault(); show('river', { push: true, river: riverFrom(url) }); return; }
    if (viewOf(url.pathname) === 'story') { event.preventDefault(); show('story', { push: true, story: riverFrom(url), hash: url.hash }); return; }
    if (viewOf(url.pathname) === 'stats') { event.preventDefault(); show('stats', { push: true, query: url.search }); return; }
    if (viewOf(url.pathname) === 'week') { event.preventDefault(); show('week', { push: true, path: url.pathname }); return; }
    if (url.search || PATHS[viewOf(url.pathname)] !== url.pathname) return;
    if (url.pathname === location.pathname && url.hash) return;
    event.preventDefault();
    if (a.hasAttribute('data-go')) { try { pending = JSON.parse(a.getAttribute('data-go')); } catch (_) {} }
    if (viewOf(url.pathname) === current && !url.hash) { window.scrollTo(0, 0); return; }
    show(viewOf(url.pathname), { push: true, hash: url.pathname === '/' || url.pathname === '/report' ? url.hash : '' }); // /report#sentReports：圖鑑頁的「我的紀錄」
  });
  var afterBack = null; // 詳情面板那筆歷史紀錄退回之後才做的事
  /* 返回鍵依序關掉全螢幕的 Google 畫面（街景、路線、地點）、詳情面板，再換畫面；地圖的資訊卡由 map.js 自己關。
   * 以按鈕或 Esc 關掉時退回它那筆紀錄，回到前一層的狀態不必換畫面。 */
  window.addEventListener('popstate', function () {
    if (window.RiverEyeAlign && RiverEyeAlign.back()) return; // 對準舊相片拍開著：返回鍵先關它
    if (window.RiverEyeTime && RiverEyeTime.back()) return; // 時光點的彈窗開著：返回鍵先關它
    if (window.RiverEyeMap && RiverEyeMap.back()) return; // 在地圖上選位置開著：返回鍵＝取消
    if (window.RiverEyeListen && RiverEyeListen.back()) return; // 聆聽開著：返回鍵＝停止（留下錄到的）
    if (window.RiverEyeTour && RiverEyeTour.back()) return; // 圖鑑的演示中：返回鍵＝結束演示（演示裡的揭曉與章的小頁不佔瀏覽紀錄）
    if (window.RiverEyeReveal && RiverEyeReveal.back()) return; // 圖鑑的揭曉開著：返回鍵先關它
    if (window.RiverEyeDex && RiverEyeDex.back()) return; // 圖鑑章的小頁開著（上面沒有疊別的）：返回鍵先關它
    if (window.RiverEyeRich && RiverEyeRich.back()) return; // 放大的相片開著：返回鍵先關它
    if (window.RiverEyeReport && RiverEyeReport.back()) return; // 「說給河聽」的面板開著：返回鍵先關它
    if (window.RiverEyeFeedback && RiverEyeFeedback.back()) return; // 意見回饋開著：返回鍵先關它
    var state = history.state || {};
    if (sv && sv.open && !state.sv) { sv.close(); return; }
    if (sheet && sheet.open && !state.sheet && !state.sv) { dismiss(); return; }
    if (state.sheet || state.sv) return;
    var v = viewOf(location.pathname);
    show(v, { hash: location.hash, restore: true, river: v === 'river' ? riverFrom(location) : null, story: v === 'story' ? riverFrom(location) : null, query: location.search, path: location.pathname });
    var then = afterBack;
    afterBack = null;
    if (then) then();
  });

  /* ---------- 通知（短暫浮現，不打斷操作） ---------- */
  var toastTimer = 0, hush = false; // hush：套用主題時各圖層同步發出的「放大地圖後顯示」不顯示
  /* act（選填）：{ label, run } 一顆動作鈕，例如「沒有麥克風權限」的「設定」；有動作時多留一會兒。quiet：秧仔已經說了，只留給螢幕報讀器。 */
  function toast(text, act, quiet) {
    if (hush) return;
    var box = $('toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toast';
      box.className = 'toast';
      box.setAttribute('role', 'status');
      document.body.appendChild(box);
    }
    box.textContent = text;
    box.classList.toggle('sr-only', Boolean(quiet));
    if (act) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'toast-act';
      b.textContent = act.label;
      b.addEventListener('click', function () { box.hidden = true; act.run(); });
      box.appendChild(b);
    }
    box.hidden = false;
    box.style.animation = 'none';
    void box.offsetWidth; // 連續通知也重播浮現動畫
    box.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.hidden = true; }, act ? 8000 : 4500);
  }

  /* ---------- 點按回饋 ----------
   * 能按的＝互動元素或游標是手指的元素，由既有樣式推導：停用、處理中的游標不是手指，自然排除；地圖點位交給地圖。
   * 按下時被按的那一塊（surface：分頁的圖示底、快門圈、類別方塊、相片卡…）以固定的按壓深度縮小（每邊約 3px），
   * 光層在手指處以內容色聚光；放開回彈、光慢慢退。觸控延遲 60ms 才顯示（一開始捲動就不閃），快點也至少留 100ms。
   * 行內文字連結只變淡；寬的透明列（選單、清單、摺疊標題）不縮放只亮；鍵盤觸發只亮不縮，焦點框不被縮掉。
   * 滑鼠移上去時，同一個光層以極低透明度跟著游標。樣式見 styles.css「點按回饋」。 */
  var PRESSABLE = 'button, a[href], summary, label, [role="button"]';
  var SURFACE = '.tab-ic, .shutter-ring, .hero-side-ic, .cat-box, .mc-act-ic, .mp-thumb, .accent-dot, .pick-wall.is-empty .pick-ic, :scope > input + span';
  var light = null, held = null, hovEl = null, hovTarget = null, hovBox = null;
  function pointerOn(n) { return getComputedStyle(n).cursor === 'pointer'; }
  function pressable(t) {
    if (!t || t.nodeType !== 1 || t.closest('.leaflet-pane') || t.matches('input:not([type="radio"]):not([type="checkbox"]), textarea, select')) return null;
    var el = t.closest(PRESSABLE);
    if (el && pointerOn(el)) return el;
    el = null; // 可點的 div、span（地圖卡片的相片、草稿的類別）：取游標同為手指的最外層
    for (var n = t; n && n.nodeType === 1 && pointerOn(n); n = n.parentElement) el = n;
    return el;
  }
  function surfaceOf(el) { return el.classList.contains('feed-open') ? el.closest('.feed-item') || el : el.querySelector(SURFACE) || el; }
  function bright(color) { // 內容色是淺的（實心按鈕上的白字、深色主題）→ 光要亮一點才看得見
    var m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(color);
    return Boolean(m) && m[1] * .299 + m[2] * .587 + m[3] * .114 > 150;
  }
  /* 光層對齊 surface，聚光點在 (x, y)；在 <dialog> 裡就放進那個 dialog（top layer 之上看不到 body 的東西）。 */
  function aim(s, x, y) {
    if (!light) { light = document.createElement('div'); light.className = 'tap-light'; light.setAttribute('aria-hidden', 'true'); }
    var host = s.closest('dialog[open]') || document.body;
    if (light.parentNode !== host) host.appendChild(light);
    var r = s.getBoundingClientRect(), cs = getComputedStyle(s), st = light.style;
    st.left = r.left + 'px'; st.top = r.top + 'px'; st.width = r.width + 'px'; st.height = r.height + 'px';
    st.borderRadius = cs.borderRadius;
    st.color = cs.color;
    st.setProperty('--x', x - r.left + 'px'); st.setProperty('--y', y - r.top + 'px');
    st.setProperty('--r', Math.round(Math.max(r.width, r.height) * .9) + 'px');
    light.classList.toggle('is-bright', bright(cs.color));
    return r;
  }
  function depth(s, r) { // 縮放比例：每邊約 3px，介於 .92–.985；寬的透明列不縮
    if (r.width > 200 && /rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(s).backgroundColor)) return 1;
    return Math.min(.985, Math.max(.92, 1 - 6 / Math.max(r.width, r.height, 1)));
  }
  function pressShow(p) {
    if (p.shown) return;
    p.shown = Date.now();
    if (p.dim) { p.el.classList.add('is-dim'); return; }
    [p.s, light].forEach(function (n) {
      n.classList.remove('is-rel');
      if (p.k < 1) { n.style.setProperty('--press-s', p.k); n.classList.add('is-press'); }
    });
    light.classList.remove('is-hover');
    light.classList.add('is-on');
  }
  function pressEnd(p, hold) {
    clearTimeout(p.timer);
    if (held === p) held = null;
    hovTarget = null; // 下一次移動重新判斷 hover
    if (!p.shown) { if (!hold) return; pressShow(p); } // 快點：放開時才顯示
    setTimeout(function () {
      if (p.dim) { p.el.classList.remove('is-dim'); return; }
      if (held && held.s === p.s) return; // 又按下去了
      if (!held) light.classList.remove('is-on'); // 已經按著別的：光層歸新的那一下
      (held ? [p.s] : [p.s, light]).forEach(function (n) {
        if (!n.classList.contains('is-press')) return;
        n.classList.remove('is-press');
        n.classList.add('is-rel');
        setTimeout(function () { if (!n.classList.contains('is-press')) { n.classList.remove('is-rel'); n.style.removeProperty('--press-s'); } }, 240);
      });
    }, hold ? Math.max(0, 100 - (Date.now() - p.shown)) : 0);
  }
  document.addEventListener('pointerdown', function (e) {
    if (held) pressEnd(held, false);
    if (e.button || !e.isPrimary) return;
    var el = pressable(e.target);
    if (!el) return;
    var p = { el: el, s: surfaceOf(el), id: e.pointerId };
    if (getComputedStyle(el).display === 'inline') p.dim = true;
    else p.k = depth(p.s, aim(p.s, e.clientX, e.clientY));
    held = p;
    if (e.pointerType === 'mouse') pressShow(p);
    else p.timer = setTimeout(function () { pressShow(p); }, 60);
  }, true);
  document.addEventListener('pointerup', function (e) { if (held && held.id === e.pointerId) pressEnd(held, true); }, true);
  document.addEventListener('pointercancel', function (e) { if (held && held.id === e.pointerId) pressEnd(held, false); }, true);
  document.addEventListener('click', function (e) { // 鍵盤（Enter／空白鍵）觸發的 click：只亮不縮
    if (e.detail || held || !e.target.closest) return;
    var el = e.target.closest(PRESSABLE);
    if (!el || el !== document.activeElement || getComputedStyle(el).display === 'inline') return;
    var s = surfaceOf(el), r = s.getBoundingClientRect();
    if (!r.width) return;
    aim(s, r.left + r.width / 2, r.top + r.height / 2);
    var p = { el: el, s: s, k: 1 };
    pressShow(p);
    pressEnd(p, true);
  }, true);
  function unhover() { hovEl = hovTarget = null; if (light) light.classList.remove('is-hover'); }
  document.addEventListener('pointermove', function (e) {
    if (e.pointerType !== 'mouse' || held) return;
    if (e.target !== hovTarget) {
      hovTarget = e.target;
      var el = pressable(e.target), s = el && getComputedStyle(el).display !== 'inline' ? surfaceOf(el) : null;
      if (s !== hovEl) {
        if (!s) { unhover(); return; }
        hovEl = s;
        hovBox = aim(s, e.clientX, e.clientY);
        light.classList.add('is-hover');
        return;
      }
    }
    if (hovEl) { light.style.setProperty('--x', e.clientX - hovBox.left + 'px'); light.style.setProperty('--y', e.clientY - hovBox.top + 'px'); }
  }, true);
  document.addEventListener('mouseout', function (e) { if (!e.relatedTarget) unhover(); });
  window.addEventListener('scroll', function (e) { // 只管被捲走的：問問河串流時自動捲動訊息，不影響正按著的「停止」
    var box = e.target === document ? document.documentElement : e.target;
    if (held && box.contains(held.s)) pressEnd(held, false);
    if (hovEl && box.contains(hovEl)) unhover();
  }, { capture: true, passive: true });

  /* ---------- 觸覺 ----------
   * 只在關鍵時刻震：等了一陣子才出現的結果（定位、送出、問問河的回答）、看不見控制項的手勢被辨識（地圖長按）、
   * 有後果的成敗。例行點按、切換、換頁、複製，以及使用者沒有主動做的事都不震。只有 Android 的瀏覽器支援。 */
  var BUZZ = { tick: 10, ok: 20, err: [30, 80, 30] };
  function buzz(kind) {
    var ua = navigator.userActivation;
    if (!navigator.vibrate || document.hidden || (ua && !ua.hasBeenActive)) return;
    try { navigator.vibrate(BUZZ[kind] || 0); } catch (_) {}
  }

  /* ---------- 外觀：跟隨系統／淺色／深色＋主題色 ----------
   * 選擇存在 localStorage（rivereye-theme，沒有＝跟隨系統）；各頁 <head> 的行內腳本在第一次繪製前
   * 就決定 data-theme，換頁不會先閃一下。跟隨系統時，系統深淺色一改就跟著換。 */
  var THEME_KEY = 'rivereye-theme';
  var THEMES = { system: '跟隨系統', light: '淺色', dark: '深色' };
  var darkQuery = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;

  /* 主題色：選一個顏色，其他都由它推導（OKLCH）。色相與飽和度跟著選的顏色，明度由對比度決定——連結與按鈕的字都要
   * 4.5:1，所以選什麼都讀得清楚（太亮的黃會被壓暗）。背景與文字的灰只換色調、不換深淺；警戒、危險、地圖點位的顏色
   * 有意義，不跟著換。第一個（河藍）是 styles.css 調好的代幣，不覆寫。
   * 選擇存在 rivereye-accent；算好的 CSS 存在 rivereye-accent-css，給各頁 <head> 的行內腳本在第一次繪製前套上。 */
  var ACCENT_KEY = 'rivereye-accent', ACCENT_CSS = 'rivereye-accent-css';
  var ACCENTS = [['河藍', '#0b6fa4'], ['深潭', '#14406d'], ['青苔', '#5e7946'], ['稻穗', '#96690c'], ['夕照', '#c2521f'], ['杜鵑', '#bd3a78'], ['鳶尾', '#6a55c2'], ['溪石', '#5b6e7d']];
  var GRAYS = { // 與 styles.css 的代幣相同
    light: { '--bg': '#eef2f5', '--surface-2': '#f4f7f9', '--ink': '#10232f', '--ink-2': '#485c6a', '--ink-3': '#5b6e7d', '--line': '#dbe3e9' },
    dark: { '--bg': '#0c1820', '--surface': '#13232e', '--surface-2': '#1a2d3a', '--ink': '#e5edf2', '--ink-2': '#a6b7c3', '--ink-3': '#8798a5', '--line': '#23394a' }
  };
  function linear(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [n >> 16, n >> 8 & 255, n & 255].map(function (v) { v /= 255; return v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
  }
  function oklch(hex) {
    var c = linear(hex);
    var l = Math.cbrt(.4122214708 * c[0] + .5363325363 * c[1] + .0514459929 * c[2]);
    var m = Math.cbrt(.2119034982 * c[0] + .6806995451 * c[1] + .1073969566 * c[2]);
    var s = Math.cbrt(.0883024619 * c[0] + .2817188376 * c[1] + .6299787005 * c[2]);
    var a = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, b = .0259040371 * l + .7827717662 * m - .808675766 * s;
    return [.2104542553 * l + .793617785 * m - .0040720468 * s, Math.sqrt(a * a + b * b), Math.atan2(b, a)];
  }
  function oklchHex(L, C, h) { // 超出 sRGB 就降飽和度，色相與明度不變
    for (;; C *= .97) {
      var a = C * Math.cos(h), b = C * Math.sin(h);
      var l = Math.pow(L + .3963377774 * a + .2158037573 * b, 3), m = Math.pow(L - .1055613458 * a - .0638541728 * b, 3), s = Math.pow(L - .0894841775 * a - 1.291485548 * b, 3);
      var rgb = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
      if (C > .002 && rgb.some(function (v) { return v < -.0005 || v > 1.0005; })) continue;
      return '#' + rgb.map(function (v) {
        v = Math.max(0, Math.min(1, v));
        return ('0' + Math.round((v <= .0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - .055) * 255).toString(16)).slice(-2);
      }).join('');
    }
  }
  function contrast(x, y) {
    var lum = function (hex) { var c = linear(hex); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2] + .05; };
    var a = lum(x), b = lum(y);
    return a > b ? a / b : b / a;
  }
  function accentVars(hex) {
    var o = oklch(hex), C = o[1], h = o[2], out = {};
    Object.keys(GRAYS).forEach(function (mode) {
      var v = {}, g = GRAYS[mode], L;
      Object.keys(g).forEach(function (k) { var n = oklch(g[k]); v[k] = oklchHex(n[0], Math.min(n[1], C), h); });
      if (mode === 'dark') {
        var c = Math.min(C, .15);
        L = Math.max(.72, Math.min(o[0], .86));
        v['--brand'] = oklchHex(L, c, h);
        v['--brand-strong'] = oklchHex(Math.min(L + .08, .92), c * .75, h);
        v['--brand-soft'] = oklchHex(.33, Math.min(C, .05), h);
        v['--on-brand'] = oklchHex(.24, Math.min(C, .05), h);
        v['--deep-1'] = oklchHex(.39, Math.min(C, .09), h);
        v['--deep-2'] = oklchHex(.23, Math.min(C, .05), h);
      } else {
        for (L = Math.max(.3, Math.min(o[0], .7)); L > .3 && contrast(oklchHex(L, C, h), v['--bg']) < 4.6; L -= .01);
        v['--brand'] = oklchHex(L, C, h);
        v['--brand-strong'] = oklchHex(Math.max(L - .1, .2), C, h);
        v['--brand-soft'] = oklchHex(.94, Math.min(C, .03), h);
        v['--deep-1'] = oklchHex(.46, Math.min(C, .11), h);
        v['--deep-2'] = oklchHex(.31, Math.min(C, .07), h);
      }
      v['--glow'] = oklchHex(.84, Math.min(C, .1), h) + '73';
      out[mode] = v;
    });
    return out;
  }
  function accentCSS(hex) {
    if (hex === ACCENTS[0][1]) return '';
    var t = accentVars(hex);
    return Object.keys(t).map(function (mode) {
      return 'html:root[data-theme="' + mode + '"]{' + Object.keys(t[mode]).map(function (k) { return k + ':' + t[mode][k]; }).join(';') + '}';
    }).join('');
  }
  function accentPref() {
    try {
      var c = localStorage.getItem(ACCENT_KEY);
      if (/^#[0-9a-f]{6}$/.test(c)) return c;
    } catch (_) {}
    return ACCENTS[0][1];
  }
  function hueHex(deg) { return oklchHex(.5, .14, deg * Math.PI / 180); }
  function applyAccent(hex, save, fromHue) {
    var css = accentCSS(hex), el = $('accentCSS');
    if (!el && css) { el = document.createElement('style'); el.id = 'accentCSS'; document.head.appendChild(el); }
    if (el) el.textContent = css;
    if (save) {
      try {
        if (css) { localStorage.setItem(ACCENT_KEY, hex); localStorage.setItem(ACCENT_CSS, css); }
        else { localStorage.removeItem(ACCENT_KEY); localStorage.removeItem(ACCENT_CSS); }
      } catch (_) {}
    }
    var name = '自訂';
    document.querySelectorAll('[data-accent-pick]').forEach(function (b) {
      var on = b.getAttribute('data-accent-pick') === hex;
      if (on) name = b.getAttribute('aria-label');
      b.setAttribute('aria-checked', String(on));
    });
    radioTabs('[data-accent-pick]');
    if ($('accentName')) {
      $('accentName').textContent = '主題色・' + name;
      $('accentAny').value = hex;
      if (!fromHue) $('accentHue').value = String(Math.round((oklch(hex)[2] * 180 / Math.PI + 360) % 360));
    }
    themeColor();
  }
  function radioTabs(sel) { // 單選群組只有選中的那一個在 Tab 順序裡；都沒選（自訂顏色）時是第一個
    var list = [].slice.call(document.querySelectorAll(sel)), on = list.filter(function (b) { return b.getAttribute('aria-checked') === 'true'; })[0] || list[0];
    list.forEach(function (b) { b.tabIndex = b === on ? 0 : -1; });
  }
  function themeColor() { // 系統狀態列與頂列同色
    var bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    if (bg) document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) { m.setAttribute('content', bg); });
  }
  function accentDots(mode) { // 色票畫的是這個深淺模式下真正會用到的顏色
    document.querySelectorAll('[data-accent-pick]').forEach(function (b) {
      b.firstChild.style.background = accentVars(b.getAttribute('data-accent-pick'))[mode]['--brand'];
    });
  }

  function themePref() {
    try {
      var t = localStorage.getItem(THEME_KEY);
      return t === 'light' || t === 'dark' ? t : 'system';
    } catch (_) { return 'system'; }
  }
  function applyTheme() {
    var pref = themePref();
    var dark = pref === 'dark' || (pref === 'system' && Boolean(darkQuery && darkQuery.matches));
    var root = document.documentElement;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    themeColor();
    accentDots(dark ? 'dark' : 'light');
    var btn = $('themeBtn');
    if (btn) {
      btn.firstChild.className = 'i i-theme-' + pref;
      btn.setAttribute('aria-label', '外觀：' + THEMES[pref]);
    }
    document.querySelectorAll('[data-theme-pick]').forEach(function (b) {
      b.setAttribute('aria-checked', String(b.getAttribute('data-theme-pick') === pref));
    });
    radioTabs('[data-theme-pick]');
  }
  function mascotOn() { try { return localStorage.getItem('rivereye-mascot') !== 'off'; } catch (_) { return true; } }
  function themeMenu(open) {
    var menu = $('themeMenu');
    if (!menu || menu.hidden === !open) return;
    menu.hidden = !open;
    $('themeBtn').setAttribute('aria-expanded', String(open));
    if (open) (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus();
  }
  function themeControl() {
    var bar = document.querySelector('.appbar');
    if (!bar) return;
    var box = document.createElement('div');
    box.className = 'theme';
    box.innerHTML = '<button class="appbar-btn" id="themeBtn" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="themeMenu"><span class="i"></span></button>'
      + '<div class="menu" id="themeMenu" role="dialog" aria-label="外觀" hidden><div role="radiogroup" aria-label="深淺">' + Object.keys(THEMES).map(function (k) {
        return '<button type="button" role="radio" data-theme-pick="' + k + '"><span class="i i-theme-' + k + '"></span>' + THEMES[k] + '<span class="i i-check"></span></button>';
      }).join('') + '</div><button type="button" role="switch" data-mascot-pick aria-checked="' + mascotOn() + '"><span class="i i-bird"></span>秧仔<span class="i i-check"></span></button><div class="accent"><div class="accent-name" id="accentName"></div><div class="accent-grid" role="radiogroup" aria-labelledby="accentName">' + ACCENTS.map(function (a) {
        return '<button type="button" class="accent-sw" role="radio" data-accent-pick="' + a[1] + '" aria-label="' + a[0] + '" title="' + a[0] + '"><span class="accent-dot"><span class="i i-check"></span></span></button>';
      }).join('') + '</div><div class="accent-free"><label class="accent-any" title="自訂顏色"><span class="accent-dot"></span><input type="color" id="accentAny" aria-label="自訂顏色"></label>'
      + '<input type="range" class="accent-hue" id="accentHue" min="0" max="359" aria-label="色相" style="--track:linear-gradient(90deg,' + [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 359].map(function (d) { return oklchHex(.62, .15, d * Math.PI / 180); }).join(',') + ')"></div></div></div>';
    bar.insertBefore(box, $('authSlot')); // 帳號在最右邊；後台沒有帳號鈕，就接在最後
    applyTheme();
    applyAccent(accentPref(), true); // 順便更新 <head> 用的那份（算法換了不留舊的）
    $('themeBtn').addEventListener('click', function () { themeMenu($('themeMenu').hidden); });
    $('themeMenu').addEventListener('click', function (event) { // 選了不關：顏色當場看得到，可以一直換
      var accent = event.target.closest('[data-accent-pick]');
      if (accent) { applyAccent(accent.getAttribute('data-accent-pick'), true); return; }
      var mascot = event.target.closest('[data-mascot-pick]');
      if (mascot) {
        var on = mascot.getAttribute('aria-checked') !== 'true';
        mascot.setAttribute('aria-checked', String(on));
        if (window.RiverEyeMascot) RiverEyeMascot.enable(on);
        return;
      }
      var pick = event.target.closest('[data-theme-pick]');
      if (!pick) return;
      var pref = pick.getAttribute('data-theme-pick');
      try {
        if (pref === 'system') localStorage.removeItem(THEME_KEY);
        else localStorage.setItem(THEME_KEY, pref);
      } catch (_) {}
      applyTheme();
    });
    $('themeMenu').addEventListener('keydown', function (event) { // 單選群組：方向鍵換選項，和點按一樣當場生效
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key], b = event.target.closest('[role="radio"]');
      if (!step || !b) return;
      event.preventDefault();
      var list = [].slice.call(b.closest('[role="radiogroup"]').querySelectorAll('[role="radio"]')), next = list[(list.indexOf(b) + step + list.length) % list.length];
      next.click();
      next.focus();
    });
    $('accentHue').addEventListener('input', function () { applyAccent(hueHex(this.value), false, true); }); // 拖動時只換畫面，放開才存
    $('accentHue').addEventListener('change', function () { applyAccent(hueHex(this.value), true, true); });
    $('accentAny').addEventListener('input', function () { applyAccent(this.value, false); });
    $('accentAny').addEventListener('change', function () { applyAccent(this.value, true); });
    document.addEventListener('click', function (event) { if (!box.contains(event.target)) themeMenu(false); });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !$('themeMenu').hidden) { themeMenu(false); $('themeBtn').focus(); }
    });
    if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', applyTheme);
    window.addEventListener('storage', function (event) { // 其他分頁改了外觀
      if (event.key === THEME_KEY) applyTheme();
      if (event.key === ACCENT_KEY) applyAccent(accentPref());
    });
  }

  /* ---------- 連線狀態與待傳回報（頂列只在需要注意時出現） ---------- */
  function connection(announce) {
    var off = navigator.onLine === false;
    if ($('appOffline')) $('appOffline').hidden = !off;
    if (announce) note(off ? '已離線，紀錄會先存在手機' : '已恢復連線', off ? 'sad' : 'good');
  }
  function note(text, mood) { toast(text, null, Boolean(window.RiverEyeMascot && RiverEyeMascot.tell(text, mood))); } // 狀態訊息：秧仔在畫面上就由牠說，不在才浮現通知
  /* 還有可自動補送的回報時定時重試（30 秒起、每次加倍、最長 10 分鐘）：伺服器暫時故障時，
   * 沒有 online 事件也沒有背景同步（iOS、Firefox）仍會補送。 */
  var retryTimer = 0, retryDelay = 30000;
  function countPending() {
    if (!Box) return;
    Box.list().then(function (items) {
      var link = $('appPending');
      if (link) {
        link.hidden = !items.length;
        link.innerHTML = items.length ? '<span class="i i-upload"></span>待傳 ' + items.length : '';
        link.setAttribute('aria-label', items.length ? '待傳紀錄 ' + items.length + ' 則' : '');
      }
      var waiting = items.some(function (item) { return item.state !== 'blocked'; });
      if (!waiting) { clearTimeout(retryTimer); retryTimer = 0; retryDelay = 30000; return; }
      if (!retryTimer) {
        retryTimer = setTimeout(function () {
          retryTimer = 0;
          retryDelay = Math.min(retryDelay * 2, 600000);
          flush();
        }, retryDelay);
      }
    }).catch(noop);
  }
  function flush() {
    if (!Box || !navigator.onLine) return;
    Box.flush().then(function (sent) { if (sent) note('已送出 ' + sent + ' 則待傳紀錄', 'good'); }).catch(noop);
  }

  /* ---------- 最新紀錄（離線時顯示上次保存的內容） ----------
   * 卡片：手機橫向滑動，寬螢幕排成格狀。縮圖由伺服器推導（首張相片；只有聲音的是聲譜圖）；讀不到（離線、格式不支援）就留下底下的圖示。 */
  /* 標籤（tags.go）：伺服器在頁面裡放了一份快照（#tags）；讀不到時用內建的種子。一則可以有很多個；
   * kind：life 生命／sound 河的聲音／view 景象／issue 需要關注／other。地圖與卡片的顏色看主要標籤的種類（伺服器的 category），
   * 沒有標籤的看媒體（只有聲音＝聲音、只有相片＝景象）。 */
  var TAGS = (function () {
    try { var list = JSON.parse(($('tags') || {}).textContent || 'null'); if (Array.isArray(list) && list.length) return list; } catch (_) {}
    return [['鳥類', 'life', 'bird'], ['兩棲類', 'life', 'frog'], ['昆蟲', 'life', 'bug'], ['流水', 'sound', 'wave'], ['風景', 'view', 'cat-view'], ['活動', 'view', 'cat-act'],
      ['垃圾', 'issue', 'cat-trash'], ['油污', 'issue', 'cat-oil'], ['泡沫', 'issue', 'cat-foam'], ['異味', 'issue', 'cat-odor'], ['死魚', 'issue', 'cat-fish'],
      ['噪音', 'issue', 'noise'], ['其他', 'other', 'cat-more']].map(function (c) { return { name: c[0], kind: c[1], icon: c[2] }; });
  })();
  var TAG_BY = {};
  TAGS.forEach(function (t) { TAG_BY[t.name] = t; });
  function kindOf(name, media) { return (TAG_BY[name] || {}).kind || (name ? 'other' : media === 2 ? 'sound' : 'view'); }
  function tagIcon(name, media) { return 'i i-' + ((TAG_BY[name] || {}).icon || (name ? 'cat-more' : media === 2 ? 'listen' : 'camera')); }
  function tagChip(name) {
    return '<span class="cat-tag is-' + kindOf(name) + '"><span class="' + tagIcon(name) + '"></span>' + esc(name) + '</span>';
  }
  function tagChips(list) { return (list || []).map(function (t) { return tagChip(typeof t === 'string' ? t : t.tag); }).join(''); }
  /* 標題：河川可能空白（離河道太遠、伺服器沒推導），依序退到地標、聽到的物種、主要標籤。 */
  function heading(x) {
    var sp = (x.species || [])[0];
    return x.river ? [x.river, x.location || ''] : [x.location || (sp && (sp.zh || sp.sci)) || x.category || '紀錄', ''];
  }
  var rel = window.Intl && Intl.RelativeTimeFormat ? new Intl.RelativeTimeFormat('zh-TW', { numeric: 'auto' }) : null;
  function when(sec) {
    var diff = sec - Date.now() / 1000;
    var past = -diff;
    if (rel && past >= 0) {
      if (past < 60) return '剛剛';
      if (past < 3600) return rel.format(-Math.floor(past / 60), 'minute');
      if (past < 86400) return rel.format(-Math.floor(past / 3600), 'hour');
      if (past < 7 * 86400) return rel.format(-Math.floor(past / 86400), 'day');
    }
    var d = new Date(sec * 1000);
    return d.toLocaleDateString('zh-TW', d.getFullYear() === new Date().getFullYear() ? { month: 'numeric', day: 'numeric' } : undefined);
  }
  function feedItem(item) {
    var id = encodeURIComponent(item.id);
    var count = Number(item.photo_count) || 0;
    var at = Number(item.created_at) || 0;
    var head = heading(item), media = (count ? 1 : 0) + (item.audio ? 2 : 0), tags = item.tags || [];
    // 物種依來源寫：聲音模型認出的才是「聽到」，相片模型認出的是「可能是」
    var species = item.species || [], heard = species.filter(function (s) { return s.src === 'sound'; }), seen = species.filter(function (s) { return s.src !== 'sound'; });
    var names = function (list) { return list.map(function (s) { return s.zh || s.sci; }).slice(0, 2); };
    var note = heard.length && names(heard)[0] !== head[0] ? (heard[0].tier === 'maybe' ? '可能聽到' : '聽到') + names(heard).join('、')
      : seen.length && names(seen)[0] !== head[0] ? '可能是' + names(seen).join('、') : head[1];
    return '<article class="feed-item' + (count ? '' : item.audio ? ' is-sound' : '') + '"><div class="feed-thumb"><span class="' + tagIcon(item.category, media) + '"></span>'
      + (count || item.audio ? '<img src="/api/reports/' + id + '/thumb" alt="" loading="lazy" decoding="async">' : '')
      + (tags.length ? tagChip(tags[0]) : '')
      + (count > 1 ? '<span class="feed-count"><span class="i i-photos"></span>' + count + '</span>' : '')
      + '</div><div class="feed-body"><h3 class="feed-title"><button class="feed-open" type="button" data-report="' + esc(item.id) + '">' + esc(head[0]) + '</button></h3>'
      + '<p class="feed-place">' + esc(note) + '</p>'
      + '<time datetime="' + esc(new Date(at * 1000).toISOString()) + '">' + esc(when(at)) + '</time></div>'
      + (item.audio ? '<button class="feed-play" type="button" data-play="' + esc(item.id) + '" data-t0="' + (heard.length ? +heard[0].t0 || 0 : 0) + '" aria-label="播放錄音 ' + Math.round(item.audio.secs || 0) + ' 秒"><span class="play-ic"><span class="i i-play"></span></span>' + Math.round(item.audio.secs || 0) + '″</button>' : '')
      + '</article>';
  }
  var feedStats = null; // 最近一次動態的計數（問問河的資料摘要也用）
  function renderFeed(data, saved) {
    var list = $('feedList'), sub = $('feedSub');
    if (!list) return;
    var items = data.items;
    list.classList.toggle('is-empty', !items.length);
    list.innerHTML = items.length ? items.map(feedItem).join('')
      : '<div class="feed-empty"><span class="i i-listen"></span>還沒有公開的紀錄<button class="btn btn--primary btn--small" type="button" data-listen>聽聽看</button></div>';
    if (sub) sub.textContent = saved ? '離線中' : '';
    var M = window.RiverEyeMotion; // 第一次有紀錄時一張張滑進來（開場還蓋著就不用，開場自己會帶進場）
    if (M && items.length && !feedDrawn && !document.documentElement.classList.contains('has-splash')) M.stagger(list.children, { step: 45, frames: [{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }] });
    if (items.length) feedDrawn = true;
    feedStats = data.stats || {};
    points = Array.isArray(data.points) ? data.points : [];
    plot();
  }
  var feedDrawn = false;


  /* ---------- 地圖畫面（/map）----------
   * 第一次顯示才建圖（map.js 懶載入 Leaflet；水情、這裡是哪裡與本站搜尋由 map-info.js 提供）。點位＝feed 的 points：
   * [id, 緯度, 經度, 主要標籤, 建立時間, 媒體]，依主要標籤的種類上色、近 30 天實心、較舊淡化；篩選只換點位，不重建地圖。點擊開詳情面板。
   * 網址跟著視野（/map#緯度,經度,層級），可直接分享；/map#@緯度,經度 開啟時在該處放圖釘並開「這裡是哪裡」。
   * 頂部晶片列：災害示警（map-info.js 管，有生效中的示警才出現）、主題、紀錄（選單：全部／需要關注／生命／聲音）。 */
  var points = [], live = null, liveLoad = null, group = '', fitted = false, focusAt = null, viewAt = null, hereAt = null, repCount = { '': 0, issue: 0, life: 0, sound: 0 };
  var RECENT = 30 * 86400;
  /* 篩選：需要關注、生命看主要標籤的種類；聲音＝有錄音（點位的媒體有 2）。 */
  function inGroup(p, g) { return !g || (g === 'sound' ? (Number(p[5]) & 2) > 0 : kindOf(p[3], p[5]) === g); }
  function plot() {
    if (!live) return;
    var now = Date.now() / 1000, count = { '': 0, issue: 0, life: 0, sound: 0 };
    var list = points.filter(function (p) {
      Object.keys(count).forEach(function (g) { if (inGroup(p, g)) count[g]++; });
      return inGroup(p, group);
    }).map(function (p) {
      var at = Number(p[4]) || 0, k = kindOf(p[3], p[5]);
      var media = Number(p[5]) || 0, ic = tagIcon(p[3], media);
      return { id: p[0], lat: p[1], lon: p[2], group: k, cls: 'pt--' + k + (now - at < RECENT ? '' : ' pt--old'),
        icon: ic, badge: media & 2 && ic !== 'i i-listen' ? 'i i-listen' : '', // 有錄音的紀錄右上角掛聲音徽章
        title: (p[3] || (media & 2 ? '聲音' : '紀錄')) + (at ? '・' + when(at) : '') };
    });
    live.points(list, openReport);
    repCount = count;
    syncRep();
    if (!fitted && live.fresh && !focusAt && !hereAt && list.length) live.fit(list);
    if (list.length) fitted = true;
  }
  /* ---------- 主題晶片：一鍵開一組精選圖層，主題之間互斥；不屬於主題的圖層照使用者的設定留著 ----------
   * 按下狀態由圖層推導（這組可用的圖層都開著），在面板手動開關也跟著變，沒有自己的儲存。z：這組在此層級以上才看得到，
   * 太遠時拉近（看全臺時到筏子溪一帶）。第一次開地圖（沒記過圖層與視野）到那一帶，只開紀錄與聲音。 */
  var TOPICS = [
    { id: 'sound', name: '聲音', icon: 'i-sound', layers: ['sounds'], z: 11 },
    { id: 'life', name: '生態觀察', icon: 'i-bird', layers: ['ebird', 'inat', 'iriver'], z: 11 },
    { id: 'live', name: '即時水情', icon: 'i-gauge', layers: ['cams', 'radar', 'rain', 'stations', 'wet', 'reservoir'] },
    { id: 'quality', name: '水質污染', icon: 'i-quality', layers: ['rpi', 'outlet'] }
  ];
  var SHOWCASE = [24.17, 120.625, 13]; // 展示的那一帶（筏子溪）
  function usable(id) { // 來源沒啟用的資料圖層（hidden）不算
    var d = ((window.RiverEyeMapInfo || {}).layers || []).filter(function (x) { return x.id === id; })[0];
    return !d || !d.hidden;
  }
  function topicOn(t) {
    var list = t.layers.filter(usable);
    return list.length > 0 && list.every(function (id) { return live.layerOn(id); });
  }
  function syncTopics() {
    var box = $('mapThemes');
    if (!box || !live) return;
    if (!box.firstChild) box.innerHTML = TOPICS.map(function (t) {
      return '<button type="button" data-topic="' + t.id + '" aria-pressed="false"><span class="i ' + t.icon + '"></span>' + t.name + '</button>';
    }).join('');
    TOPICS.forEach(function (t) {
      var b = box.querySelector('[data-topic="' + t.id + '"]');
      b.hidden = !t.layers.some(usable);
      b.setAttribute('aria-pressed', String(topicOn(t)));
    });
    syncRep();
  }
  function useTopic(t) {
    var on = !topicOn(t);
    if (on && t.z && live.map.getZoom() < t.z) live.map.setView(live.map.getZoom() >= 9 ? live.map.getCenter() : SHOWCASE.slice(0, 2), t.z, { animate: false });
    hush = true;
    try {
      TOPICS.forEach(function (x) {
        if (!on && x !== t) return;
        x.layers.forEach(function (id) {
          var want = on && x === t;
          if ((!want || usable(id)) && live.layerOn(id) !== want) live.setLayer(id, want); // 關的時候連沒啟用的也關，不留在記住的狀態裡
        });
      });
    } finally { hush = false; }
  }
  /* 紀錄晶片：開著紀錄圖層時呈按下；數字是目前篩選的筆數。選單選了篩選就打開紀錄圖層。 */
  var REP_NAME = { '': '紀錄', issue: '需要關注', life: '生命', sound: '聲音' };
  function syncRep() {
    var b = $('mapRep');
    if (!b) return;
    b.className = 'map-rep' + (group ? ' is-' + group : '');
    b.setAttribute('aria-pressed', String(Boolean(live && live.layerOn('points'))));
    b.querySelector('b').textContent = REP_NAME[group];
    b.querySelector('small').textContent = String(repCount[group] || 0);
    document.querySelectorAll('#mapRepMenu [data-group]').forEach(function (x) {
      var g = x.getAttribute('data-group');
      x.setAttribute('aria-checked', String(g === group));
      x.lastChild.textContent = String(repCount[g] || 0);
    });
  }
  function repMenu(open) {
    var menu = $('mapRepMenu'), b = $('mapRep');
    if (!menu || open === !menu.hidden) return;
    menu.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
    if (!open) return;
    var r = b.getBoundingClientRect(), box = mapView.getBoundingClientRect(), row = $('mapFilter').getBoundingClientRect();
    menu.style.top = (r.bottom - box.top + 6) + 'px';
    menu.style.left = Math.max(10, Math.min(r.left, row.right - menu.offsetWidth) - box.left) + 'px'; // 不蓋到右側的工具列
    menu.querySelector('[aria-checked="true"]').focus();
  }
  function openMap() {
    if (live) { live.map.invalidateSize(); return; }
    if (liveLoad || !window.RiverEyeMap) return;
    $('mapMsg').hidden = true;
    var info = window.RiverEyeMapInfo || {};
    liveLoad = RiverEyeMap.create($('liveMap'), {
      view: viewAt, search: true, history: true, points: { name: '紀錄' }, layers: info.layers, find: info.find,
      credit: '<a href="/data">資料來源</a>',
      yearsLink: function (c) { show('time', { push: true, path: '/time/@' + c.lat.toFixed(5) + ',' + c.lng.toFixed(5) }); },
      onLayers: function () { syncTopics(); },
      here: function (at, card, ctrl) {
        if (info.here) info.here(at, card, ctrl);
        var n = points.filter(function (p) { return meters(at.lat, at.lon, p[1], p[2]) <= 1000; }).length;
        if (n) card.row('i-pin', '附近一公里內有 ' + n + ' 則紀錄');
      },
      actions: function (at, card) {
        card.action('問問河', 'i-spark', function () { ask({ ctx: { kind: 'place', lat: at[0], lon: at[1], label: card.label() } }); });
        card.action('從這裡記錄', 'i-listen', function () { reportAt(at[0], at[1]); });
        card.action('這裡的時光', 'i-history', function () { show('time', { push: true, path: '/time/@' + at[0].toFixed(5) + ',' + at[1].toFixed(5) }); });
      }
    }).then(function (ctrl) {
      live = ctrl;
      if (ctrl.freshLayers && !pending && !focusAt && !hereAt) { // 第一次開地圖：到展示的那一帶，先看紀錄與聲音
        if (ctrl.fresh) { ctrl.map.setView(SHOWCASE.slice(0, 2), SHOWCASE[2], { animate: false }); fitted = true; }
        useTopic(TOPICS[0]);
      }
      syncTopics();
      if (info.ready) info.ready.then(syncTopics);
      if (info.alerts) info.alerts(ctrl, $('mapAlert'));
      if (info.area) info.area(ctrl, $('mapArea'), { report: openReport, ask: function (at, label) { ask({ ctx: { kind: 'place', lat: at.lat, lon: at.lon, label: label } }); } });
      plot();
      viewAt = null;
      mapAt();
      usePending();
      live.map.on('moveend', function () {
        if (current !== 'map') return;
        var c = live.map.getCenter(), url = '/map#' + c.lat.toFixed(5) + ',' + c.lng.toFixed(5) + ',' + live.map.getZoom();
        if (location.pathname + location.hash !== url) history.replaceState(history.state, '', url);
      });
    }, function () {
      $('mapMsg').textContent = navigator.onLine === false ? '離線中，連線後載入地圖' : '地圖載入失敗，請稍後再試';
      $('mapMsg').hidden = false;
    }).then(function () { liveLoad = null; });
  }
  /* 換到地圖後要做的事（pending）：{ at:[緯度, 經度, 層級], layers:[圖層…], river:{ name, basin, box }, open:'sound'|'birds'|'years', card(api) }：
   * 頁面連結（data-go）、河川名片與導覽交給地圖的動作（RiverEyeApp.mapGo）。 */
  var pending = null;
  function mapGo(p) {
    pending = p;
    if (current === 'map' && live) usePending();
    else show('map', { push: true });
  }
  function usePending() {
    var id = pending, info = window.RiverEyeMapInfo || {};
    pending = null;
    if (!id || !live) return;
    fitted = true;
    if (id.at) live.map.setView([id.at[0], id.at[1]], id.at[2] || 14);
    (id.layers || []).forEach(function (l) { live.setLayer(l, true); });
    if (id.river && info.river) info.river(live, id.river.name, id.river.basin, id.river.box);
    var c = live.map.getCenter(), at = { lat: c.lat, lon: c.lng };
    if (id.open === 'sound' && info.sounds) info.sounds(live, at);
    if (id.open === 'birds' && info.birds) info.birds(live, at);
    if (id.open === 'years') setTimeout(function () { if (live.years) live.years(); }, 400);
    if (id.card) id.card(live);
  }
  var LEVEL_NAME = { 1: '一級警戒', 2: '二級警戒', 3: '三級警戒' }; // 紀錄詳情「當時的環境」的水位狀態
  /* ---------- 首頁的摘要（/api/home）：聽一段河、時光；上一次的存著，離線也看得到 ---------- */
  var HOME_KEY = 'rivereye-home';
  function dayText(s) { return new Date(s * 1000).toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' }); }
  function renderHome(d) {
    var snd = d.sound, heroPlay = $('heroPlay');
    if (heroPlay) {
      heroPlay.hidden = !snd;
      if (snd) {
        heroPlay.setAttribute('data-play', snd.id);
        heroPlay.setAttribute('data-t0', +snd.t0 || 0);
        $('heroPlayText').textContent = '聽一段' + (snd.river || '河');
      }
    }
    var t = d.time || {}, pair = (t.pairs || [])[0], places = t.places || [], box = $('timeHome');
    if (box) {
      var ph = function (rid, cls) { return '<img class="' + cls + '" src="/api/reports/' + encodeURIComponent(rid) + '/photo" alt="" loading="lazy">'; };
      box.innerHTML = (pair ? '<figure class="r-compare time-pair" data-compare><div class="r-cmp" style="aspect-ratio:4 / 3">' + ph(pair.then.id, 'r-cmp-a') + ph(pair.now.id, 'r-cmp-b')
        + '<span class="r-cmp-label is-a">' + esc(dayText(pair.then.at)) + '</span><span class="r-cmp-label is-b">' + esc(dayText(pair.now.at)) + '</span>'
        + '<span class="r-cmp-line" aria-hidden="true"></span><button type="button" class="r-cmp-handle" role="slider" aria-label="拖曳比較" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"></button></div>'
        + '<figcaption><a href="/r/' + esc(pair.now.id) + '">' + esc(pair.river || '同一個地點') + '・對準舊相片拍的</a></figcaption></figure>' : '')
        + (window.RiverEyeTime ? places.map(function (p) { return RiverEyeTime.card(p); }).join('') : '')
        + (pair || places.length ? '' : '<a class="time-tile" href="/time"><span class="i i-history"></span><b>同一個地方，不同時間</b><small>回到同一個地方記錄，就接成一條時間軸</small></a>');
      if (pair && window.RiverEyeRich) RiverEyeRich.bind(box);
    }
    heroPhotos(d.photos);
  }
  /* 首頁大標背後輪播相片紀錄（/api/home 的 photos：最新的先，其餘每次打開隨機）。藍底先畫出來，相片載好才淡入、
   * 同時預載下一張；首頁不在畫面上、分頁在背景、手指或焦點停在小標上時不換，開了省流量模式就不載。小標點了開那則。 */
  var hero = { list: [], ids: '', at: -1, timer: 0, busy: false, seen: true, hold: false };
  function heroURL(p) { return '/api/reports/' + encodeURIComponent(p[0]) + '/thumb?w=720'; }
  function heroPhotos(list) {
    if (!$('heroShow') || !Array.isArray(list) || (navigator.connection && navigator.connection.saveData)) return;
    var ids = list.map(function (p) { return p[0]; }).join(',');
    if (ids !== hero.ids) {
      var rest = list.slice(1);
      for (var i = rest.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = rest[i]; rest[i] = rest[j]; rest[j] = t; }
      hero.ids = ids;
      hero.list = list.slice(0, 1).concat(rest);
      hero.at = -1;
      clearTimeout(hero.timer);
      hero.timer = 0;
    }
    if (!hero.timer && !hero.busy) heroNext();
  }
  function heroNext() {
    clearTimeout(hero.timer);
    hero.timer = 0;
    var box = $('heroShow');
    if (!hero.list.length || hero.busy || hero.hold || !hero.seen || document.hidden || !homeView || homeView.hidden) return;
    if (hero.list.length === 1 && hero.at === 0) return;
    var list = hero.list, n = (hero.at + 1) % list.length, p = list[n], img = document.createElement('img');
    hero.busy = true;
    img.alt = '';
    img.onload = function () {
      if (Math.min(img.naturalWidth, img.naturalHeight) < 240) { img.onerror(); return; } // 太小的放不滿大標，當成讀不到
      hero.busy = false;
      if (list !== hero.list) { heroNext(); return; } // 載入期間清單換了（首頁摘要更新）：從新清單的第一張開始
      hero.at = n;
      box.appendChild(img);
      void img.offsetWidth; // 先排版再加 class，淡入才有過渡
      img.classList.add('is-on', 'is-drift');
      box.parentNode.classList.add('has-show');
      Array.prototype.slice.call(box.querySelectorAll('img'), 0, -1).forEach(function (old) {
        old.classList.remove('is-on'); // 只拿掉不透明，緩慢放大照常（is-drift），淡完才移除
        setTimeout(function () { old.remove(); }, 1400);
      });
      var cap = $('heroCap');
      cap.hidden = false;
      cap.href = '/r/' + p[0];
      cap.setAttribute('data-report', p[0]);
      $('heroCapText').textContent = [p[1], p[2] ? dayText(p[2]) : ''].filter(Boolean).join('・') || '看這則紀錄';
      if (hero.list.length > 1) {
        new Image().src = heroURL(hero.list[(n + 1) % hero.list.length]);
        hero.timer = setTimeout(heroNext, 6000);
      }
    };
    img.onerror = function () {
      hero.busy = false;
      if (list !== hero.list) { heroNext(); return; }
      if (navigator.onLine === false) return; // 離線：停在這裡，恢復連線時 loadHome 再叫起來
      list.splice(n, 1); // 讀不到的（WebP、AVIF 沒有縮圖）與太小的跳過
      if (n <= hero.at) hero.at--;
      heroNext();
    };
    img.src = heroURL(p);
  }
  // 回到畫面上：還沒有相片就馬上載，已經有一張就讓它再留一輪
  function heroResume(ms) {
    if (hero.timer || hero.busy) return;
    if (hero.at < 0) heroNext();
    else hero.timer = setTimeout(heroNext, ms);
  }
  if ($('heroShow')) {
    if ('IntersectionObserver' in window) new IntersectionObserver(function (e) {
      hero.seen = e[e.length - 1].isIntersecting;
      if (hero.seen) heroResume(6000);
    }).observe($('heroShow').parentNode);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) heroResume(6000); });
    var heroCap = $('heroCap');
    var heroHold = function (on) { hero.hold = on; if (!on) heroResume(3000); };
    heroCap.addEventListener('pointerenter', function () { heroHold(true); });
    heroCap.addEventListener('pointerleave', function () { heroHold(false); });
    heroCap.addEventListener('focus', function () { heroHold(true); });
    heroCap.addEventListener('blur', function () { heroHold(false); });
    heroCap.addEventListener('click', function (event) {
      var id = heroCap.getAttribute('data-report');
      if (!id || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      openReport(id);
    });
  }
  function loadHome() {
    if (!$('timeHome')) return;
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(HOME_KEY) || 'null'); } catch (_) {}
    if (saved) renderHome(saved);
    else renderHome({});
    fetch('/api/home', { cache: 'no-cache', headers: authHeaders() }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      var who = window.RiverEyeAuth && RiverEyeAuth.read();
      try { if (!(who && who.token)) localStorage.setItem(HOME_KEY, JSON.stringify(d)); } catch (_) {} // 登入的（可能是示範帳號）不留
      renderHome(d);
    }).catch(noop);
  }
  /* 聽一段：直接播那一段（從辨識到的時間點開始）；再按一次停，離開首頁也停 */
  var hearAudio = null, hearOn = null;
  function hearMark(b, yes) { b.classList.toggle('is-playing', yes); var ic = b.querySelector('.play-ic .i'); if (ic) ic.className = 'i ' + (yes ? 'i-pause' : 'i-play'); }
  function hearStop() {
    if (!hearOn) return;
    hearAudio.pause();
    hearMark(hearOn, false);
    hearOn = null;
  }
  function hearPlay(btn) {
    if (!hearAudio) hearAudio = new Audio();
    if (hearOn === btn) { hearStop(); return; }
    hearStop();
    hearOn = btn;
    hearMark(btn, true);
    hearAudio.src = '/api/reports/' + encodeURIComponent(btn.getAttribute('data-play')) + '/audio';
    hearAudio.currentTime = 0;
    hearAudio.onloadedmetadata = function () { hearAudio.currentTime = Number(btn.getAttribute('data-t0')) || 0; };
    hearAudio.onended = hearAudio.onerror = function () { hearMark(btn, false); if (hearOn === btn) hearOn = null; };
    hearAudio.play().catch(function () { hearMark(btn, false); hearOn = null; });
  }

  /* ---------- 資料來源（/data，/api/sources）：每份外部資料的意義、提供機關、本站更新頻率與最近的時間 ----------
   * 畫面開著時每分鐘更新；上次的結果存在 localStorage，離線照樣看得到。 */
  var SRC_KEY = 'rivereye-sources', srcTimer = 0, srcData = null;
  var SRC_STATE = { late: '延遲', fail: '暫時無法取得', wait: '載入中', off: '未啟用' };
  /* 篩選：全部、即時（pace＝live）、問問河可查（不是 map_only）。問問河的「看全部資料」帶 ai 進來（/data?ai 直接開也是）。 */
  var PACE = { live: '即時', hour: '每小時', day: '每天', slow: '定期', forecast: '預報', fixed: '固定' };
  var SRC_FILTER = [['', '全部'], ['live', '即時'], ['ai', '問問河可查']];
  var srcFilter = location.pathname === '/data' && new URLSearchParams(location.search).has('ai') ? 'ai' : '';
  function srcCounts(items) { // 啟用中的來源：總數、即時、問問河可查（與 /api/today 的 sources 同一算法）
    var c = { n: 0, live: 0, ai: 0 };
    items.forEach(function (s) {
      if (s.state === 'off') return;
      c.n++;
      if (s.pace === 'live') c.live++;
      if (!s.map_only) c.ai++;
    });
    return c;
  }
  function srcPass(s) { return !srcFilter || (srcFilter === 'live' ? s.pace === 'live' : !s.map_only); }
  function sources(filter) {
    srcFilter = filter || '';
    if (srcData) renderSources(srcData);
    show('data', { push: true });
  }
  function span(sec) {
    return sec >= 86400 ? Math.round(sec / 86400) + ' 天' : sec >= 3600 ? Math.round(sec / 3600) + ' 小時' : Math.round(sec / 60) + ' 分鐘';
  }
  function stampText(iso, now) {
    var t = Date.parse(iso);
    if (isNaN(t)) return '';
    var d = new Date(t), n = new Date(now), mins = Math.floor((now - t) / 60000);
    var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (mins >= 0 && mins < 60) return hm + '（' + (mins < 1 ? '剛剛' : mins + ' 分鐘前') + '）';
    if (d.toDateString() === n.toDateString()) return hm;
    var day = (d.getFullYear() !== n.getFullYear() ? d.getFullYear() + '/' : '') + (d.getMonth() + 1) + '/' + d.getDate();
    return d.getHours() || d.getMinutes() ? day + ' ' + hm : day;
  }
  function tdxUsage(t) {
    if (!t) return '';
    var paused = new Date(Date.parse(t.paused));
    return '<p class="src-usage">TDX 本月 ' + t.calls + ' 次・' + t.mb + ' MB，約額度的 ' + t.pct + '%'
      + (isNaN(paused) ? '' : '；暫停到 ' + (paused.getMonth() + 1) + '/' + paused.getDate() + ' ' + String(paused.getHours()).padStart(2, '0') + ':' + String(paused.getMinutes()).padStart(2, '0')) + '</p>';
  }
  function renderSources(d) {
    var box = $('srcList');
    if (!box || !d || !d.items) return;
    srcData = d;
    var now = Date.now(), html = '', group = '', c = srcCounts(d.items);
    $('srcHead').innerHTML = '<p class="src-sum"><b>' + c.n + '</b> 份資料・<b>' + c.live + '</b> 份即時・問問河可查 <b>' + c.ai + '</b> 份</p>'
      + '<div class="src-filter" role="radiogroup" aria-label="篩選">' + SRC_FILTER.map(function (f) {
        return '<button type="button" role="radio" aria-checked="' + (f[0] === srcFilter) + '" data-f="' + f[0] + '">' + f[1] + '</button>';
      }).join('') + '</div>';
    function close() { if (group) html += '</ul>' + (group === '交通' && !srcFilter ? tdxUsage(d.tdx) : ''); }
    d.items.filter(srcPass).forEach(function (s) {
      if (s.group !== group) {
        close();
        group = s.group;
        html += '<h2 class="src-group">' + esc(group) + '</h2><ul class="src-list">';
      }
      var meta = [];
      if (SRC_STATE[s.state]) meta.push('<b class="src-flag">' + SRC_STATE[s.state] + '</b>');
      if (s.state !== 'off') {
        if (s.mode === 'direct') meta.push('瀏覽器直接向來源載入');
        else if (s.mode === 'embed') meta.push('內嵌資料（' + esc(s.snapshot) + ' 版）');
        else if (s.mode === 'demand') meta.push('查詢時取得，保留 ' + span(s.every));
        else {
          if (s.observed) meta.push('資料時間 ' + stampText(s.observed, now));
          meta.push('本站每 ' + span(s.every) + '更新' + (s.fetched ? '，上次 ' + stampText(s.fetched, now) : ''));
        }
      }
      if (s.dgt) meta.push('data.gov.tw ' + s.dgt.map(function (n) {
        return '<a href="https://data.gov.tw/dataset/' + n + '" target="_blank" rel="noopener">' + n + '</a>';
      }).join('、'));
      if (s.license) meta.push(esc(s.license));
      var tags = (PACE[s.pace] ? '<span class="src-tag is-' + esc(s.pace) + '">' + PACE[s.pace] + '</span>' : '')
        + (s.map_only ? '<span class="src-tag">只在地圖上</span>' : '<span class="src-tag is-ai"><span class="i i-spark"></span>問問河可查</span>');
      html += '<li class="src is-' + esc(s.state) + '" id="src-' + esc(s.id) + '"><div class="src-head"><span class="src-dot"></span><b>' + esc(s.name) + '</b>'
        + '<a class="src-by" href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.by) + '</a></div>'
        + '<div class="src-tags">' + tags + '</div><p>' + esc(s.means) + '</p><p class="src-meta">' + meta.join('・') + '</p></li>';
    });
    close();
    box.innerHTML = html;
  }
  function loadSources() {
    clearTimeout(srcTimer);
    if (current !== 'data') return;
    var box = $('srcList');
    try { if (!box.firstChild) renderSources(JSON.parse(localStorage.getItem(SRC_KEY))); } catch (_) {}
    fetch('/api/sources', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      renderSources(d);
      try { localStorage.setItem(SRC_KEY, JSON.stringify(d)); } catch (_) {}
    }).catch(function () {
      if (!box.firstChild) box.innerHTML = '<p class="src-usage">' + (navigator.onLine === false ? '離線中，連線後載入' : '暫時無法取得，請稍後再試') + '</p>';
    }).then(function () {
      if (current === 'data') srcTimer = setTimeout(function again() {
        if (document.hidden) srcTimer = setTimeout(again, 60000);
        else loadSources();
      }, 60000);
    });
  }
  function meters(lat1, lon1, lat2, lon2) {
    var r = Math.PI / 180, a = Math.sin((lat2 - lat1) * r / 2), b = Math.sin((lon2 - lon1) * r / 2);
    return 12742000 * Math.asin(Math.sqrt(a * a + Math.cos(lat1 * r) * Math.cos(lat2 * r) * b * b));
  }
  /* /map 的網址錨點：#緯度,經度（從沒有地圖畫面的頁面按「在地圖上看」過來的，對準該點）、#@緯度,經度（分享的地點，
   * 放圖釘開卡片）、#緯度,經度,層級（分享的視野）。前兩種用完就把網址還原成 /map。地圖還沒建好時先記著。 */
  function mapHash() {
    var hash = location.pathname === '/map' ? location.hash : '', m;
    if ((m = /^#(@?)(-?[\d.]+),(-?[\d.]+)$/.exec(hash))) {
      if (m[1]) hereAt = [Number(m[2]), Number(m[3])]; else focusAt = [Number(m[2]), Number(m[3])];
      history.replaceState(history.state, '', '/map');
    } else if ((m = /^#(-?[\d.]+),(-?[\d.]+),(\d+)$/.exec(hash))) {
      if (!live) { viewAt = { lat: Number(m[1]), lon: Number(m[2]), z: Number(m[3]) }; return; }
      var c = live.map.getCenter();
      if (Math.abs(c.lat - m[1]) + Math.abs(c.lng - m[2]) > 1e-5 || live.map.getZoom() !== Number(m[3])) live.map.setView([Number(m[1]), Number(m[2])], Number(m[3]));
    }
    if (live) mapAt();
  }
  function mapAt() {
    if (focusAt) { live.focus(focusAt[0], focusAt[1]); focusAt = null; }
    if (hereAt) { live.map.setView(hereAt, 16, { animate: false }); live.here(hereAt[0], hereAt[1]); hereAt = null; }
  }
  /* 地圖卡片的「從這裡回報」、時光的「記錄這裡」：換到回報畫面，座標交給 report.js（label：時光的地方名字，寫在座標下面）。 */
  function reportAt(lat, lon, label) {
    show('report', { push: true });
    document.dispatchEvent(new CustomEvent('rivereye:report-at', { detail: { lat: lat, lon: lon, label: label || '' } }));
  }
  /* 其他頁（例如「我的」）沒有地圖畫面：帶著座標換到 /map，開頁時再對準。 */
  function showOnMap(lat, lon) {
    if (!mapView) { location.href = '/map#' + lat + ',' + lon; return; }
    show('map', { push: true });
    if (live) live.focus(lat, lon);
    else focusAt = [lat, lon];
  }
  if ($('mapFilter')) $('mapFilter').addEventListener('click', function (event) {
    var t = event.target.closest('[data-topic]');
    if (t && live) { useTopic(TOPICS.filter(function (x) { return x.id === t.getAttribute('data-topic'); })[0]); return; }
    if (event.target.closest('#mapRep')) repMenu($('mapRepMenu').hidden);
  });
  if ($('mapRepMenu')) $('mapRepMenu').addEventListener('click', function (event) {
    var b = event.target.closest('[data-group]');
    if (!b) return;
    group = b.getAttribute('data-group');
    if (live && !live.layerOn('points')) live.setLayer('points', true);
    repMenu(false);
    plot();
  });
  document.addEventListener('click', function (event) {
    if (!event.target.closest('#mapRepMenu, #mapRep')) repMenu(false);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && $('mapRepMenu') && !$('mapRepMenu').hidden) { repMenu(false); $('mapRep').focus(); }
  });

  /* ---------- Google 補位的開關 ----------
   * /api/geo/status：{ key, tiles, search, streetview }。沒有金鑰、額度用完、暫停或離線都是關。每頁取一次（失敗下次再取）；
   * 回傳的物件同一頁共用，功能在本頁出錯時呼叫端把對應欄位設成 false。 */
  var geo = null;
  function google() {
    if (!geo) {
      geo = fetch('/api/geo/status', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; });
      geo.catch(function () { geo = null; });
    }
    return geo.catch(function () { return {}; });
  }

  /* ---------- 全螢幕的 Google 畫面（Maps Embed API，免費、不限次數）----------
   * 街景、路線與地點詳細資訊共用一個全螢幕對話框：不與國土測繪中心地圖同畫面（Google 條款）。
   * 開啟時推一筆歷史紀錄，返回鍵先關它。extra 是疊在上面的按鈕（例如「開始導航」）。 */
  var sv = null;
  function embed(src, title, extra) {
    if (!sv) {
      sv = document.createElement('dialog');
      sv.className = 'sv';
      document.body.appendChild(sv);
      sv.addEventListener('close', function () {
        sv.replaceChildren();
        if (history.state && history.state.sv) history.back();
      });
      sv.addEventListener('click', function (event) { if (event.target.closest('.sheet-close')) sv.close(); });
    }
    sv.setAttribute('aria-label', title);
    sv.innerHTML = '<iframe title="' + esc(title) + '" src="' + esc(src) + '" referrerpolicy="strict-origin-when-cross-origin"></iframe>' + (extra || '')
      + '<button class="sheet-close" type="button" aria-label="關閉"><span class="i i-x"></span></button>';
    if (!sv.open) {
      sv.showModal();
      history.pushState({ sv: true }, '');
    }
  }
  /* 路線：起點是目前位置，以 Embed 預覽路線，「開始導航」交給 Google 地圖（App 或網頁，Maps URLs 免費）。
   * 拿不到定位時改顯示目的地；沒有 Google 金鑰就直接開 Google 地圖。 */
  function route(lat, lon) {
    var to = lat.toFixed(6) + ',' + lon.toFixed(6), nav = 'https://www.google.com/maps/dir/?api=1&destination=' + to;
    var go = function (from) {
      return '<a class="btn btn--primary sv-go" href="' + esc(nav + (from ? '&origin=' + from : '')) + '" target="_blank" rel="noopener"><span class="i i-route"></span>開始導航</a>';
    };
    google().then(function (st) {
      if (!st.key) { window.open(nav, '_blank', 'noopener'); return; }
      var base = 'https://www.google.com/maps/embed/v1/', key = '?key=' + encodeURIComponent(st.key) + '&language=zh-TW&region=TW';
      if (!navigator.geolocation || !window.RiverEyePerm) { embed(base + 'place' + key + '&q=' + to, '路線', go('')); return; }
      toast('定位中');
      RiverEyePerm.where({ high: false, timeout: 10000, maxAge: 120000 }).then(function (pos) {
        var from = pos.coords.latitude.toFixed(6) + ',' + pos.coords.longitude.toFixed(6);
        embed(base + 'directions' + key + '&origin=' + from + '&destination=' + to + '&mode=driving', '路線', go(from));
      }, function () {
        embed(base + 'place' + key + '&q=' + to, '路線', go(''));
      });
    });
  }

  /* ---------- 街景（Google）----------
   * 伺服器先查一百公尺內有沒有戶外街景（中繼資料免費），有才全螢幕開啟，鏡頭朝向該地點。button（可省略）在查詢期間顯示處理中。 */
  function bearing(from, to) {
    var r = Math.PI / 180, dl = (to[1] - from[1]) * r, a = from[0] * r, b = to[0] * r;
    var deg = Math.atan2(Math.sin(dl) * Math.cos(b), Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(dl)) / r;
    return Math.round((deg + 360) % 360);
  }
  function streetView(lat, lon, button) {
    button = button || document.createElement('button');
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    google().then(function (st) {
      if (!st.streetview) throw new Error('街景暫停使用');
      return fetch('/api/geo/streetview?lat=' + lat + '&lon=' + lon, { cache: 'no-store' }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.ok) return d;
          if (d.off) st.streetview = false;
          throw new Error(d.error || '街景暫時無法使用');
        });
      }).then(function (d) {
        if (!d.pano) { toast('這裡附近沒有街景'); return; }
        var far = Math.abs(d.lat - lat) + Math.abs(d.lon - lon) > 0.00005; // 約 5 公尺內就不轉鏡頭
        embed('https://www.google.com/maps/embed/v1/streetview?key=' + encodeURIComponent(st.key) + '&pano=' + encodeURIComponent(d.pano)
          + (far ? '&heading=' + bearing([d.lat, d.lon], [lat, lon]) : '') + '&fov=80&language=zh-TW&region=TW', '街景');
      });
    }).catch(function (e) {
      toast(navigator.onLine === false ? '離線中，連線後再試' : e.message || '街景暫時無法使用');
    }).then(function () { button.disabled = false; button.removeAttribute('aria-busy'); });
  }

  /* ---------- 回報詳情（底部面板）----------
   * 點最新回報開啟：全部相片可左右滑、完整描述與拍攝資訊。開啟時推一筆歷史紀錄，
   * Android 返回鍵與手勢會先關面板；以按鈕、背景或 Esc 關閉時把那筆紀錄退回。 */
  var sheet = null, sheetSeq = 0, sheetFrom = null; // sheetFrom：被點開的那張卡片，關閉時縮回它
  /* 關閉紀錄詳情：替身縮回被點的那張卡片（還在畫面上的話），不然往下滑走；真的面板馬上關，頁面立刻能點。 */
  function dismiss() {
    var M = window.RiverEyeMotion, r = sheetFrom && sheetFrom.isConnected ? sheetFrom.getBoundingClientRect() : null;
    if (M) M.out(sheet, r && r.width ? { rect: r, r0: 16 } : {});
    sheet.close();
  }

  function openReport(id) {
    if (!sheet) {
      sheet = document.createElement('dialog');
      sheet.className = 'sheet';
      sheet.setAttribute('aria-label', '紀錄詳情');
      document.body.appendChild(sheet);
      sheet.addEventListener('close', function () {
        var cb = sheet.querySelector('.sheet-clip');
        if (cb && cb.__url) { URL.revokeObjectURL(cb.__url); cb.__url = ''; }
        if (history.state && history.state.sheet) history.back();
      });
      sheet.addEventListener('click', function (event) {
        if (event.target === sheet || event.target.closest('.sheet-close')) { dismiss(); return; } // 點背景或關閉鈕
        var street = event.target.closest('[data-sv]');
        if (street) { streetView.apply(null, street.getAttribute('data-sv').split(',').map(Number).concat(street)); return; }
        var asking = event.target.closest('[data-ask]');
        if (asking) {
          var title = sheet.querySelector('.sheet-title'), rid = Number(asking.getAttribute('data-ask'));
          var go = function () { ask({ ctx: { kind: 'report', report: rid, label: (title ? title.textContent : '紀錄') + '（#' + rid + '）' } }); };
          if (history.state && history.state.sheet) afterBack = go;
          sheet.close();
          if (!afterBack) go();
          return;
        }
        var place = event.target.closest('.sheet-time');
        if (place) { // 這裡的時光：等面板那筆紀錄退回後才換畫面
          event.preventDefault();
          var goPlace = function () { show('time', { push: true, path: place.getAttribute('href') }); };
          if (history.state && history.state.sheet) afterBack = goPlace;
          sheet.close();
          if (!afterBack) goPlace();
          return;
        }
        var fbsp = event.target.closest('[data-fbsp]');
        if (fbsp) { RiverEyeFeedback.species(fbsp.closest('.sheet-ai'), sheet.__d); return; } // 辨識不對：在物種那一區展開小表單
        var clipB = event.target.closest('[data-clip]');
        if (clipB) { RiverEyeTime.clip(sheet.__d, clipB, sheet.querySelector('.sheet-clip'), (sheet.querySelector('.sheet-title') || {}).textContent); return; } // 做成影片（要在按下的這一刻）
        var spc = event.target.closest('[data-spcard]');
        if (spc && window.RiverEyeListen) { // 物種卡：介紹與參考錄音；「聽我的錄音」跳到這則聽到的那一段
          var li = spc.closest('[data-t0]'), when = li ? Number(li.getAttribute('data-t0')) || 0 : null, pl = sheet.querySelector('.sheet-audio');
          RiverEyeListen.species({ sci: spc.getAttribute('data-spcard'), zh: spc.getAttribute('data-zh'), tier: spc.getAttribute('data-tier'), t: when },
            li && pl && pl.src ? function () { pl.currentTime = when; pl.play().catch(noop); } : null);
          return;
        }
        var t0 = event.target.closest('[data-t0]');
        if (t0) { // 物種：跳到錄音裡聽到的那一段
          var player = sheet.querySelector('.sheet-audio');
          if (player && player.src) { player.currentTime = Number(t0.getAttribute('data-t0')) || 0; player.play().catch(noop); }
          return;
        }
        var at = event.target.closest('[data-at]');
        if (!at) return;
        var ll = at.getAttribute('data-at').split(',').map(Number);
        var go = function () { showOnMap(ll[0], ll[1]); };
        if (history.state && history.state.sheet) afterBack = go; // 等面板那筆歷史紀錄退回後再換到地圖
        sheet.close();
        if (!afterBack) go();
      });
      sheet.addEventListener('scroll', function (event) {
        var strip = event.target;
        if (!strip.classList || !strip.classList.contains('sheet-photos')) return;
        var n = sheet.querySelector('.sheet-count b');
        if (n) n.textContent = String(Math.round(strip.scrollLeft / strip.clientWidth) + 1);
      }, true);
    }
    var key = encodeURIComponent(id), mine = ++sheetSeq;
    sheet.setAttribute('data-id', String(id));
    var thumb = ' style="background-image:url(/api/reports/' + key + '/thumb)"';
    sheet.innerHTML = '<div class="sheet-photos"><div class="sheet-photo"' + thumb + '></div></div>'
      + '<button class="sheet-close" type="button" aria-label="關閉"><span class="i i-x"></span></button>'
      + '<div class="sheet-body"><span class="skel skel--w60"></span><span class="skel"></span><span class="skel"></span></div>';
    if (!sheet.open) {
      // 從被點的卡片外框展開（styles.css 的 .sheet.is-grow 不再滑上）；不是從卡片打開的（網址、地圖）照常從底下滑上
      var M = window.RiverEyeMotion, o = M && M.origin(900), card = o && o.el && o.el.closest && (o.el.closest('.feed-item') || o.el.closest('[data-report]')); // 首頁卡片點到的是標題按鈕（::after 蓋滿整張），從整張卡展開
      var r = card && card.getBoundingClientRect();
      sheetFrom = r && r.width ? card : null;
      sheet.classList.toggle('is-grow', Boolean(sheetFrom));
      sheet.showModal();
      if (sheetFrom) M.expand(sheet, r, { r0: 16, key: 'enter' });
      history.pushState({ sheet: true }, '');
    }
    Promise.all([fetch('/api/reports/' + key, { cache: 'no-cache', headers: authHeaders() }).then(function (r) {
      if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    }), google()]).then(function (got) {
      var d = got[0], st = got[1];
      if (!sheet.open || mine !== sheetSeq) return;
      sheet.__d = d;
      var photos = Array.isArray(d.photos) ? d.photos : [];
      var head = heading(d);
      var taken = Number(d.taken_at) > 0 ? new Date(d.taken_at * 1000).toLocaleString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      var lat = Number(d.photo_lat), lon = Number(d.photo_lon);
      var place = d.photo_lat !== '' && d.photo_lat != null && isFinite(lat) && isFinite(lon) && (lat || lon);
      sheet.querySelector('.sheet-photos').outerHTML = '<div class="sheet-photos' + (photos.length ? '' : ' is-sound') + '">' + (photos.length ? photos.map(function (p, i) {
        return '<div class="sheet-photo"' + (i ? '' : thumb) + '><img src="/api/photos/' + encodeURIComponent(p.id) + '/blob" alt="第 ' + (i + 1) + ' 張相片"'
          + (i ? ' loading="lazy"' : '') + ' decoding="async"></div>';
      }).join('') : '<div class="sheet-photo sheet-spec"><img src="/api/reports/' + key + '/thumb" alt="聲譜圖" decoding="async"></div>') + '</div>'
        + (photos.length > 1 ? '<span class="sheet-count"><b>1</b>／' + photos.length + '</span>' : '');
      var onTags = (d.tags || []).filter(function (t) { return !t.state || t.state === 'on'; });
      sheet.querySelector('.sheet-body').innerHTML = '<h2 class="sheet-title">' + esc(head[0]) + '</h2>' + (head[1] ? '<p class="sheet-place">' + esc(head[1]) + '</p>' : '')
        + '<div class="feed-meta">' + tagChips(onTags) + (taken ? '<span>' + esc(taken) + '</span>' : '') + '</div>'
        + (d.description ? '<p class="sheet-desc">' + esc(d.description) + '</p>' : '<div class="sheet-gap"></div>')
        + v2HTML(d)
        + envHTML(d.context)
        + '<div class="sheet-actions"><button class="btn btn--secondary" type="button" data-ask="' + esc(id) + '"><span class="i i-spark"></span>問問河</button>'
        + (place ? '<button class="btn btn--secondary" type="button" data-at="' + lat + ',' + lon + '"><span class="i i-map"></span>在地圖上看</button>'
          + (st.streetview ? '<button class="btn btn--secondary" type="button" data-sv="' + lat + ',' + lon + '"><span class="i i-streetview"></span>街景</button>' : '')
          + '<a class="btn btn--secondary" href="https://www.google.com/maps/search/?api=1&amp;query=' + lat + ',' + lon
          + '" target="_blank" rel="noopener"><span class="i i-pin"></span>Google 地圖</a>' : '') + '</div>'
        + (window.RiverEyeTime && RiverEyeTime.canClip && RiverEyeTime.canClip(d) ? '<button class="btn btn--secondary btn--block sheet-clip-btn" type="button" data-clip><span class="i i-photos"></span>做成 15 秒影片</button>' : '')
        + '<div class="tm-video sheet-clip" hidden></div>';
      // 這裡的時光：同一個地方有兩則以上才顯示
      fetch('/api/places/' + key, { headers: authHeaders() }).then(function (r) { return r.ok ? r.json() : null; }).then(function (t) {
        if (!t || t.n < 2 || !sheet.open || mine !== sheetSeq) return;
        var box = document.createElement('a');
        box.className = 'sheet-time';
        box.href = '/time/' + encodeURIComponent(t.id);
        box.innerHTML = '<span class="i i-history"></span><b>這裡的時光</b><small>' + t.n + ' 次</small><span class="i i-chevron"></span>';
        var env = sheet.querySelector('.sheet-env, .sheet-actions');
        env.parentNode.insertBefore(box, env);
      }).catch(noop);
      var priv = sheet.querySelector('.sheet-audio:not([src])');
      if (priv) fetch('/api/reports/' + key + '/audio', { headers: authHeaders() }).then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {
        if (b && sheet.contains(priv)) priv.src = URL.createObjectURL(b); // 沒有公開的錄音要帶身分取（本人與管理員）
      }).catch(noop);
    }).catch(function (e) {
      if (sheet.open && mine === sheetSeq) sheet.querySelector('.sheet-body').innerHTML = '<p class="sheet-desc">' + (e && e.status === 404 ? '這則紀錄還沒公開，或已經撤銷。' : '目前無法讀取這則紀錄，連線後再試一次。') + '</p>';
    });
  }

  /* 回報 v2 的欄位：村里、同一件事幾則、AI 的整理（審查確認過才公開）、物種（專門模型）、給未來的話。 */
  var TIER = { confirmed: '已確認', likely: '很可能', maybe: '可能' };
  function v2HTML(d) {
    var out = '', a = d.ai, tags = [];
    if (d.village || d.town) tags.push('<span><span class="i i-pin"></span>' + esc((d.town || '') + (d.village || '')) + '</span>');
    if (d.event_n > 1) tags.push('<span><span class="i i-team"></span>同一件事 ' + d.event_n + ' 則紀錄</span>');
    if (d.other_what) tags.push('<span>' + esc(d.other_what) + '</span>');
    if (tags.length) out += '<p class="sheet-tags">' + tags.join('') + '</p>';
    if (a && a.summary) {
      var facts = [];
      if (a.dead_fish) facts.push('死魚約 ' + a.dead_fish + ' 條');
      (a.objects || []).slice(0, 4).forEach(function (o) { facts.push(esc(o.what) + (o.n ? ' ' + o.n : '')); });
      if (a.water && a.water.color && a.water.color !== '看不出') facts.push('水色' + esc(a.water.color));
      out += '<section class="sheet-ai"><h3><span class="i i-spark"></span>AI 整理</h3><p>' + esc(a.summary) + '</p>'
        + (facts.length ? '<p class="sheet-facts">' + facts.join('・') + '</p>' : '') + '</section>';
    }
    var sp = (d.species || []).filter(function (s) { return s.tier !== 'rejected'; });
    var SOUND = { stream: '流水聲', rain: '雨聲', wind: '風聲', thunder: '雷聲', engine: '引擎聲', dog: '狗叫' };
    if (d.audio || sp.length) {
      var ss = d.audio && d.audio.sounds ? Object.keys(d.audio.sounds).map(function (k) { return SOUND[k]; }).filter(Boolean) : [];
      out += '<section class="sheet-ai"><h3><span class="i i-listen"></span>' + (d.audio ? '聽到的' : '辨識到的物種') + (d.audio && d.audio.private ? '<small>錄音沒有公開</small>' : '') + '</h3>'
        + (d.audio ? '<audio class="sheet-audio" controls preload="none" data-audio="' + esc(d.id) + '"' + (d.audio.private ? '' : ' src="/api/reports/' + esc(d.id) + '/audio"') + '></audio>' : '')
        + (ss.length ? '<p class="sheet-facts">' + ss.join('・') + '</p>' : '')
        + (sp.length ? '<ul class="sheet-species">' + sp.slice(0, 8).map(function (s) {
          return '<li' + (s.t0 != null && d.audio ? ' data-t0="' + s.t0 + '"' : '') + '><button type="button" class="sheet-sp" data-spcard="' + esc(s.sci) + '" data-zh="' + esc(s.zh || '') + '" data-tier="' + esc(s.tier) + '"><b>' + esc(s.zh || s.sci) + '</b><i>' + esc(s.sci) + '</i></button><span class="tier is-' + esc(s.tier) + '">' + (TIER[s.tier] || '') + '</span></li>';
        }).join('') + '</ul><p class="sheet-note">' + (sp.some(function (s) { return s.src === 'sound'; }) ? '聲音由 BirdNET 與 Perch 辨識' : '') + (sp.some(function (s) { return s.src === 'photo'; }) ? (sp.some(function (s) { return s.src === 'sound'; }) ? '・' : '') + '相片由 BioCLIP 辨識' : '') + '・<a href="/faq#faq-species">說明</a>'
          + (window.RiverEyeFeedback ? '・<button type="button" class="btn--link sheet-fb" data-fbsp>辨識不對？</button>' : '') + '</p>' : '')
        + '</section>';
    }
    if (d.capsule_at) {
      var day = new Date(d.capsule_at * 1000).toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' });
      out += '<section class="sheet-capsule"><h3><span class="i i-clock"></span>給未來的話' + (d.capsule_at * 1000 <= Date.now() ? '' : '<small>' + esc(day) + ' 開啟</small>') + '</h3>'
        + (d.capsule ? '<p>' + esc(d.capsule) + '</p>' : '<p class="sheet-sealed">還沒到開啟的時間</p>') + '</section>';
    }
    return out;
  }

  /* 送出時的環境快照（伺服器在送件後自動附上，見 context.go）：最近的水位、雨量、水質、生效中的示警、兩公里內的放流口。 */
  function envHTML(c) {
    if (!c || typeof c !== 'object') return '';
    var rows = [];
    function row(icon, html) { rows.push('<li><span class="i ' + icon + '"></span><span>' + html + '</span></li>'); }
    function km(m) { return m < 1000 ? Math.round(m) + ' 公尺' : (m / 1000).toFixed(1) + ' 公里'; }
    (c.alerts || []).forEach(function (a) { row('i-alert', '<b>' + esc(a.title) + '</b>'); });
    if (c.water) row('i-gauge', '水位站 ' + esc(c.water.station) + '（' + km(c.water.dist) + '）' + (typeof c.water.level === 'number' ? '：' + c.water.level.toFixed(2) + ' 公尺' : '')
      + (LEVEL_NAME[c.water.state] ? '・<b>' + LEVEL_NAME[c.water.state] + '</b>' : ''));
    if (c.rain && typeof c.rain.h24 === 'number') row('i-rain', '雨量站 ' + esc(c.rain.station) + '：24 小時 ' + c.rain.h24 + ' 毫米' + (typeof c.rain.h1 === 'number' ? '、1 小時 ' + c.rain.h1 : ''));
    if (c.rpi && typeof c.rpi.value === 'number') row('i-quality', '水質測站 ' + esc(c.rpi.station) + '：RPI ' + c.rpi.value.toFixed(1) + (c.rpi.date ? '（' + esc(c.rpi.date.slice(5).replace('-', '/')) + ' 採樣）' : ''));
    if (c.outlets && c.outlets.n) row('i-outlet', '兩公里內有 ' + c.outlets.n + ' 個放流口' + (c.outlets.penalized ? '，其中 ' + c.outlets.penalized + ' 家近三年曾因水污染被裁處' : ''));
    if (!rows.length) return '';
    var at = Date.parse(c.at);
    return '<section class="sheet-env"><h3>當時的環境' + (isNaN(at) ? '' : '<small>' + esc(new Date(at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) + '</small>') + '</h3><ul>' + rows.join('') + '</ul></section>';
  }

  function loadFeed() {
    if (!$('feedList')) return;
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem('rivereye-feed') || 'null'); } catch (_) {}
    if (saved && Array.isArray(saved.items)) renderFeed(saved, true);
    fetch('/api/feed', { cache: 'no-cache', headers: authHeaders() }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      if (!Array.isArray(data.items)) throw new Error('format');
      try { // 示範帳號的動態不留：登出後不該再看到
        if (data.demo) localStorage.removeItem('rivereye-feed');
        else localStorage.setItem('rivereye-feed', JSON.stringify({ items: data.items, points: data.points, stats: data.stats, ts: Date.now() }));
      } catch (_) {}
      renderFeed(data, false);
    }).catch(function () {
      if (!saved) {
        $('feedList').classList.add('is-empty');
        $('feedList').innerHTML = '<div class="feed-empty"><span class="i i-offline"></span>目前無法取得，連線後會再試一次</div>';
      }
      if ($('feedSub')) $('feedSub').textContent = saved ? '離線中' : '';
    });
  }

  /* 首頁的提問列與範例問題 */
  function homeAsk() {
    var form = $('homeAsk');
    if (!form) return;
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var q = form.elements.q.value.trim();
      if (!q) { form.elements.q.focus(); return; }
      form.elements.q.value = '';
      ask({ prompt: q, send: true });
    });
    $('homeTips').addEventListener('click', function (event) {
      var b = event.target.closest('[data-q]');
      if (b) ask({ prompt: b.getAttribute('data-q'), send: true });
    });
    // 按住講話：說的話即時寫進提問列，放開就問；用說的問，回答就念出來（這台不能語音輸入就不顯示）
    var mic = $('homeMic');
    if (mic && window.RiverEyeVoice) RiverEyeVoice.can().then(function (on) {
      if (!on) return;
      mic.hidden = false;
      RiverEyeVoice.bind(mic, {
        start: function () {},
        text: function (t) { form.elements.q.value = t; },
        end: function (t) { if (t.trim()) { form.elements.q.value = ''; ask({ prompt: t.trim(), send: true, voice: true }); } },
        fail: function (m, kind) { if (kind !== 'perm') toast(m); }
      });
    });
  }

  /* ---------- 安裝提示 ----------
   * Android／桌機 Chrome 有 beforeinstallprompt，按鈕直接叫出安裝；iOS 沒有（WebKit 不實作），只能說明步驟。
   * 秧仔在的時候由牠找時機問（RiverEyeMascot.installable），底部的提示條由 CSS 藏起來；關掉秧仔才顯示提示條。
   * navigator.standalone 只有 iOS／iPadOS 的 WebKit 有：false 即在瀏覽器裡，從主畫面開啟時為 true。 */
  var deferredPrompt = null;
  function installBar(text, go) {
    try { if (localStorage.getItem('rivereye-install-no') === '1') return; } catch (_) {}
    var bar = $('installBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'installBar';
      bar.className = 'install-bar';
      // 一律單行：標誌＋文字（過窄時以省略號收尾）＋安裝＋關閉，任何寬度與字級都不換行。
      bar.innerHTML = '<span class="install-text">' + text + '</span>' + (go ? '<button type="button" class="btn btn--primary" id="installGo">安裝</button>' : '')
        + '<button type="button" class="install-close" id="installNo" aria-label="' + (go ? '不用安裝' : '知道了') + '"><span class="i i-x"></span></button>';
      var mark = document.querySelector('.appbar-brand img');
      if (mark) bar.insertBefore(mark.cloneNode(true), bar.firstChild);
      document.body.appendChild(bar);
      if (go) $('installGo').addEventListener('click', function () { bar.hidden = true; go(); });
      $('installNo').addEventListener('click', function () {
        bar.hidden = true;
        try { localStorage.setItem('rivereye-install-no', '1'); } catch (_) {}
      });
    }
    bar.hidden = false;
  }
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
    var go = function () {
      var prompt = deferredPrompt;
      deferredPrompt = null;
      if ($('installBar')) $('installBar').hidden = true;
      if (window.RiverEyeMascot) RiverEyeMascot.installable(null);
      if (prompt) prompt.prompt().catch(noop);
    };
    installBar('加入主畫面，記錄更快', go);
    if (window.RiverEyeMascot) RiverEyeMascot.installable({ go: go });
  });
  if (navigator.standalone === false) {
    installBar('點<span class="i i-share" role="img" aria-label="分享"></span>再選「加入主畫面」');
    if (window.RiverEyeMascot) RiverEyeMascot.installable({ ios: true });
  }
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    if (window.RiverEyeMascot) RiverEyeMascot.installable(null);
    if ($('installBar')) $('installBar').hidden = true;
  });

  /* ---------- 已安裝聽見河唱 Android App 時改用 App 開啟 ----------
   * App（android/）讀得到相簿相片的位置，Chrome 讀不到。manifest 的 related_applications 與 App 的
   * asset_statements 互相聲明，網頁才偵測得到。Chrome 分頁直接換到 App；從主畫面圖示（WebAPK）開啟時
   * Chrome 會先問「要繼續使用聽見河唱嗎？」。瀏覽器裡還有草稿或待傳回報時不跳：兩邊的資料不互通。 */
  var APP_ID = (document.querySelector('meta[name="rivereye-app-id"]') || {}).content || '';
  var hasApp = false;
  function appLink(path) { return APP_ID ? 'intent://' + location.host + path + '#Intent;scheme=https;package=' + APP_ID + ';end' : ''; }
  function preferApp() {
    if (!APP_ID || !navigator.getInstalledRelatedApps || /RiverEyeApp\//.test(navigator.userAgent) || location.pathname.indexOf('/admin') === 0) return; // 後台不改開 App
    navigator.getInstalledRelatedApps().then(function (apps) {
      hasApp = apps.some(function (app) { return app.id === APP_ID; });
      if (!hasApp) return;
      return Promise.all([Box ? Box.list() : [], Box ? Box.draft.peek() : null]).then(function (local) {
        if (local[0].length || local[1]) return;
        location.href = appLink(location.pathname + location.search);
      });
    }).catch(noop);
  }

  // appLink：已偵測到 App 時給開啟該頁的 intent 網址，否則空字串。
  /* 換頁後才顯示的結果（登入、註冊、登出後回首頁）：前一頁寫進 sessionStorage，這一頁開頭顯示一次。 */
  var LATER = 'rivereye-toast';
  function toastLater(text) {
    try { sessionStorage.setItem(LATER, text); } catch (_) {}
  }
  function pendingToast() {
    var text = '';
    try { text = sessionStorage.getItem(LATER) || ''; sessionStorage.removeItem(LATER); } catch (_) {}
    if (text) toast(text);
  }

  /* 問問河：帶著情境（地點、河、回報、相片）換到聊天畫面（chat.js）。 */
  function ask(o) {
    if (!chatView || !window.RiverEyeChat) { location.href = '/chat'; return; }
    show('chat', { push: true });
    RiverEyeChat.ask(o);
  }

  if ($('srcHead')) $('srcHead').addEventListener('click', function (event) {
    var b = event.target.closest('[data-f]');
    if (!b || b.getAttribute('data-f') === srcFilter) return;
    srcFilter = b.getAttribute('data-f');
    renderSources(srcData);
    $('srcHead').querySelector('[data-f="' + srcFilter + '"]').focus();
  });
  window.RiverEyeApp = { show: show, mapGo: mapGo, sources: sources, feedStats: function () { return feedStats; }, toast: toast, toastLater: toastLater, buzz: buzz, openReport: openReport, when: when, tagIcon: tagIcon, heading: heading, google: google, ask: ask,
    tags: function () { return TAGS; }, kindOf: kindOf, tagChip: tagChip, tagChips: tagChips, esc: esc,
    streetView: streetView, route: route, embed: embed, reportAt: reportAt, view: function () { return current; },
    appLink: function (path) { return hasApp ? appLink(path) : ''; } };

  function boot() {
    themeControl();
    pendingToast();
    mapHash();
    window.addEventListener('hashchange', mapHash); // 在已開的地圖分頁貼上分享連結
    var shared = /^\/r\/(\d+)$/.exec(location.pathname); // 回報的分享連結：首頁＋那則回報的詳情
    if (shared) history.replaceState(null, '', '/');
    if (homeView) show(viewOf(location.pathname), { hash: location.hash, restore: true });
    if (shared && homeView) openReport(shared[1]);
    homeAsk();
    if (window.RiverEyeStory) RiverEyeStory.cardInto($('storyHome')); // 首頁的河川故事入口
    connection(navigator.onLine === false);
    window.addEventListener('online', function () {
      connection(true); flush(); loadFeed(); loadHome();
      if (current === 'map' && !live) openMap();
    });
    window.addEventListener('offline', function () { connection(true); });
    if (window.RiverEyeMotion && homeView && !homeView.hidden) RiverEyeMotion.seen(homeView.querySelectorAll(':scope > .block, :scope > .about')); // 首頁下面的區塊捲到才浮上
    if ($('feedList')) {
      $('feedList').addEventListener('error', function (event) {
        if (event.target.tagName === 'IMG') event.target.remove();
      }, true);
      $('feedList').addEventListener('click', function (event) {
        var open = event.target.closest('[data-report]');
        if (open) openReport(open.getAttribute('data-report'));
      });
    }
    document.addEventListener('visibilitychange', function () { if (!document.hidden) flush(); });
    if (Box) {
      Box.subscribe(countPending);
      Box.migrate().then(function () { countPending(); flush(); preferApp(); });
    } else preferApp();
    loadFeed();
    loadHome();
    if (homeView) homeView.addEventListener('click', function (event) {
      var play = event.target.closest('[data-play]');
      if (play) hearPlay(play);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
