/* pwa.js：註冊 service worker 並顯示版本。頁面快取優先（sw.js），伺服器有新版時在背景裝好：開場還在播就由開場換上（splash.js），
 * 否則下次打開或按「更新」即為新版。開場以外不自動重新載入，填寫中的回報由 report.js 的離開提醒與草稿保護。 */
(function () {
  'use strict';
  var meta = document.querySelector('meta[name="rivereye-shell"]');
  var page = meta && /^rivereye-v\d+$/.test(meta.content) ? meta.content : '';
  var live = '';
  var registration = null;
  var fresh = ''; // 這一頁開著時裝好並接管的新版

  function noop() {}

  /* 頂列的更新鈕只在有新版時出現；平時版本只寫在首頁底部（#appVerText）。 */
  function paint() {
    if (!page) return;
    var stale = Boolean(live && live !== page);
    var text = document.getElementById('appVerText');
    if (text) text.textContent = (navigator.onLine ? '' : '離線中 ') + page.replace('rivereye-', '') + (/^rc[.-]/.test(location.hostname) ? ' RC' : '') + (stale ? '（有新版 ' + live.replace('rivereye-', '') + '）' : '');
    var badge = document.getElementById('appVer');
    if (!badge) return;
    badge.hidden = !stale;
    badge.disabled = !stale;
    badge.removeAttribute('aria-busy');
    badge.classList.toggle('is-stale', stale);
    badge.innerHTML = '<span class="i i-refresh"></span>更新';
    badge.title = stale ? '有新版本，點此重新載入 ' + live : '目前版本 ' + page;
    badge.setAttribute('aria-label', stale ? '有新版本，點此更新' : '');
  }

  function check() {
    if (!page) return;
    fetch('/api/health', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      if (!data || !/^rivereye-v\d+$/.test(data.shell)) return;
      live = data.shell;
      if (live !== page && registration) registration.update().catch(noop);
      paint();
    }).catch(noop);
  }

  // v56 以前的跨分頁草稿旗標已不再使用。
  try {
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var key = localStorage.key(i);
      if (key && key.indexOf('rivereye-pwa-dirty:') === 0) localStorage.removeItem(key);
    }
  } catch (_) {}

  if ('serviceWorker' in navigator && page) {
    // 網址帶版號：CDN 即使快取了 worker 網址，新版也一定是不同的更新鍵。
    navigator.serviceWorker.register('/sw.js?v=' + page, { updateViaCache: 'none' }).then(function (reg) {
      registration = reg;
      if (document.documentElement.classList.contains('has-splash')) reg.update().catch(noop); // 開場一開始就找新版，不等瀏覽器自己排的檢查
    }).catch(noop);
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      var worker = navigator.serviceWorker.controller;
      if (worker) worker.postMessage('get-version');
    });
    navigator.serviceWorker.addEventListener('message', function (event) {
      var data = event.data;
      if (data && data.type === 'sw-version' && data.version !== page && /^rivereye-v\d+$/.test(data.version)) fresh = data.version;
    });
  }
  /* 新 worker 正在安裝時先等它完成（最多 15 秒）再重新載入，新版快取就緒後離線也能開新版。 */
  function installed() {
    var worker = registration && (registration.installing || registration.waiting);
    if (!worker) return Promise.resolve();
    return new Promise(function (resolve) {
      var timer = setTimeout(resolve, 15000);
      worker.addEventListener('statechange', function () {
        if (worker.state === 'activated' || worker.state === 'redundant') { clearTimeout(timer); resolve(); }
      });
    });
  }
  document.addEventListener('click', function (event) {
    var badge = event.target.closest && event.target.closest('#appVer');
    if (!badge || !live || live === page) return;
    badge.disabled = true;
    badge.setAttribute('aria-busy', 'true');
    badge.innerHTML = '<span class="i i-refresh"></span>更新中…';
    badge.removeAttribute('aria-label');
    installed().then(function () {
      location.reload();
      setTimeout(paint, 3000); // 使用者在離開提示選擇留下時，徽章恢復可點
    });
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  window.addEventListener('online', check);
  window.addEventListener('offline', paint);
  paint();
  check();
  window.RiverEyePWA = { fresh: function () { return fresh; } };
})();
