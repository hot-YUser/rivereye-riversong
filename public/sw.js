/* service worker：頁面快取優先、背景更新（速度第一），帶版號的資源永久快取。
 * 國土測繪中心的底圖圖磚網路優先、只存看過的（有上限、會過期），離線時地圖仍看得到去過的地方；
 * 疊加層與歷年影像不進離線快取，免得把底圖擠掉。
 * 新版安裝完成立即接管；已開啟的頁面不會被強制重新載入。發布後第一次打開先交出舊版、同時在背景裝新版（內容沒變的檔從舊版快取複製），
 * 開場結束前裝好就由開場換上（splash.js），否則下一次就是新版。
 * 背景同步（Android Chrome）時補送待傳回報。版本由 static.go 注入。 */
'use strict';
var VERSION = '__SHELL_VERSION__';
var VENDOR = 'rivereye-vendor-1'; // libheif、Leaflet 等第三方檔不隨版號重抓；更換檔案內容時改這個名稱
var SHARE = 'rivereye-share';     // 從其他 App 分享進來、還沒交給頁面的相片
var TILES = 'rivereye-tiles';     // 看過的國土測繪中心圖磚
var MODELS = 'rivereye-models';   // 手機上辨識的模型與執行環境（/models/，網址帶雜湊；舊版由 listen-worker.js 清掉）
var TILE_HOST = 'wmts.nlsc.gov.tw';
var TILE_BASES = /^\/wmts\/(EMAP|EMAP01|EMAP12|PHOTO2|MOI_SHADERMAP)\//; // map.js 的國土測繪中心地圖類型
var TILE_MAX = 600;               // 約 15 MB
var TILE_AGE = 7 * 86400000;      // 超過七天沒更新的刪掉，不長期留著舊圖
var PAGES = { '/': '/', '/report': '/', '/map': '/', '/data': '/', '/chat': '/', '/story': '/', '/stats': '/', '/week': '/', '/faq': '/', '/time': '/', '/mascot': '/', '/collect': '/', '/notice': '/notice', '/login': '/login', '/join': '/join', '/account': '/account' };
var ASSETS = ['/styles.css', '/motion.js', '/splash.js', '/mascot.js', '/auth.js', '/pwa.js', '/outbox.js', '/app.js', '/guide.js', '/notices.js', '/exif.js', '/photo.js', '/river-suggest.js', '/report.js', '/map.js', '/map-info.js', '/river.js', '/rich.js', '/story.js', '/time.js', '/chat.js', '/wav.js', '/listen.js', '/listen-worker.js', '/align.js', '/perm.js', '/voice.js', '/stats.js', '/account.js', '/feedback.js', '/dex-art.js', '/dex-reveal.js', '/dex.js', '/dex-tour.js', '/collect.js', '/dex.css', '/dex-skin.css'];
var FILES = ['/species-fun.json', '/dex-sets.json', '/dex-badges.json', '/manifest.webmanifest', '/logo.svg', '/icon-144.png', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];
var HASH = __SHELL_HASHES__;      // static.go 依上面列的檔算內容雜湊；安裝時雜湊沒變的檔從舊版快取複製
var HASH_KEY = '/__shell-hash';   // 各版本快取裡存一份自己的雜湊表，給下一版比對
var NETWORK_WAIT = 4000;
var RELOAD_WAIT = 20000;

importScripts('/outbox.js?v=' + VERSION);

function noop() {}

function shell() {
  var pages = Object.keys(PAGES).filter(function (p) { return PAGES[p] === p; });
  return pages.concat(ASSETS.map(function (a) { return a + '?v=' + VERSION; }), FILES);
}

/* 逐一補齊本版快取；任何一項失敗即安裝失敗（瀏覽器稍後重試），舊版照常服務。
 * 內容雜湊與舊版相同的檔直接從舊版快取複製（一般發布只改幾個檔，新版才裝得快、趕得上開場）；頁面每版都不同，一律重抓。
 * 一律以帶本版號的網址下載再存回原路徑：Cloudflare 等 CDN 會在邊緣快取不帶版號的圖示，
 * 交出上一版的副本（版本標頭不符），新版就永遠裝不上。 */
self.addEventListener('install', function (event) {
  event.waitUntil(Promise.all([caches.open(VERSION), previous()]).then(function (got) {
    var cache = got[0], old = got[1];
    return Promise.all(shell().map(function (url) {
      return cache.match(url).then(function (hit) {
        if (hit) return;
        var path = url.split('?')[0];
        var kept = old && HASH[path] && old.hash[path] === HASH[path] ? old.cache.match(url.indexOf('?') < 0 ? url : path + '?v=' + old.name) : Promise.resolve(null);
        return kept.then(function (res) {
          if (res) return cache.put(url, res);
          var fresh = url.indexOf('?') < 0 ? url + '?v=' + VERSION : url;
          return fetch(fresh, { cache: 'no-store' }).then(function (res) {
            if (!res.ok || res.headers.get('X-RiverEye-Shell') !== VERSION) throw new Error('precache ' + url);
            return cache.put(url, res);
          });
        });
      });
    })).then(function () { return cache.put(HASH_KEY, new Response(JSON.stringify(HASH), { headers: { 'Content-Type': 'application/json' } })); });
  }).then(function () { return self.skipWaiting(); }));
});

/* 上一個版本的快取與它的雜湊表（沒有雜湊表的舊版就整包重抓）。 */
function previous() {
  return caches.keys().then(function (names) {
    return names.filter(function (n) { return /^rivereye-v\d/.test(n) && n !== VERSION; }).reduce(function (found, name) {
      return found.then(function (got) {
        return got || caches.open(name).then(function (c) {
          return c.match(HASH_KEY).then(function (r) { return r && r.json().then(function (hash) { return { name: name, cache: c, hash: hash }; }); });
        });
      });
    }, Promise.resolve(null));
  }).catch(function () { return null; });
}

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (names) {
    return Promise.all(names.filter(function (n) { return n !== VERSION && n !== VENDOR && n !== SHARE && n !== TILES && n !== MODELS; }).map(function (n) { return caches.delete(n); }));
  }).then(trimTiles).then(function () { return self.clients.claim(); }));
});

/* 頁面：有本版快取就立刻交出，同時向網路取這一頁、只把同版號的回應存回本版快取（頁面裡的標籤快照下次打開就跟上；
 * 新版號的頁面交給新的 worker）。沒有快取時先等網路（最多 4 秒），離線、逾時或 5xx 才用快取。
 * 使用者主動重新整理（含點「更新」）時改走網路、最多等 20 秒，慢速網路也不會又拿回舊版。 */
function page(event, key) {
  var request = event.request, saved = null;
  var reload = request.cache === 'reload' || request.cache === 'no-cache';
  var network = fetch(request).then(function (res) {
    if (res.ok && res.headers.get('X-RiverEye-Shell') === VERSION && new URL(request.url).pathname === key) {
      var copy = res.clone();
      saved = caches.open(VERSION).then(function (cache) { return cache.put(key, copy); });
    }
    return res;
  }).catch(function () { return null; });
  event.waitUntil(network.then(function () { return saved; }).catch(noop));
  return caches.open(VERSION).then(function (cache) { return cache.match(key); }).then(function (hit) {
    if (hit && !reload) return hit;
    var timer;
    var late = new Promise(function (resolve) { timer = setTimeout(resolve, reload ? RELOAD_WAIT : NETWORK_WAIT); });
    return Promise.race([network, late]).then(function (res) {
      clearTimeout(timer);
      if (res && res.status < 500) return res;
      return hit || network.then(function (r) { return r || Response.error(); });
    });
  });
}

/* 圖磚：網路優先（四秒沒回應、離線或 5xx 才用快取），成功就覆寫並記下時間；逾時後網路回來仍會更新快取。
 * 頁面以 crossorigin 載入（伺服器給 CORS），存的是一般回應而不是不透明回應。每寫入 50 張整理一次。 */
var tilePuts = 0;
function tile(request) {
  var network = fetch(request).then(function (res) {
    if (res.ok) {
      var copy = res.clone();
      copy.blob().then(function (body) {
        return caches.open(TILES).then(function (cache) {
          return cache.put(request, new Response(body, { headers: {
            'Content-Type': copy.headers.get('Content-Type') || 'image/jpeg',
            'X-Saved': String(Date.now())
          } }));
        });
      }).then(function () { if (++tilePuts % 50 === 0) return trimTiles(); }).catch(noop);
    }
    return res;
  }).catch(function () { return null; });
  var timer;
  var late = new Promise(function (resolve) { timer = setTimeout(resolve, NETWORK_WAIT); });
  return Promise.race([network, late]).then(function (res) {
    clearTimeout(timer);
    if (res && res.status < 500) return res;
    return caches.open(TILES).then(function (cache) { return cache.match(request, { ignoreVary: true }); }).then(function (hit) {
      return hit || network.then(function (r) { return r || Response.error(); });
    });
  });
}

/* 快取的 keys 依寫入先後排列（覆寫會移到最後）：從最舊的刪起，直到數量在上限內、且遇到七天內寫入的。 */
function trimTiles() {
  return caches.open(TILES).then(function (cache) {
    return cache.keys().then(function (keys) {
      var extra = keys.length - TILE_MAX, cutoff = Date.now() - TILE_AGE, i = 0;
      function next() {
        if (i >= keys.length) return;
        var key = keys[i++];
        if (i <= extra) return cache.delete(key).then(next);
        return cache.match(key).then(function (hit) {
          if (hit && Number(hit.headers.get('X-Saved')) >= cutoff) return;
          return cache.delete(key).then(next);
        });
      }
      return next();
    });
  }).catch(noop);
}

function cacheFirst(request, name, versioned) {
  return caches.open(name).then(function (cache) {
    return cache.match(request).then(function (hit) {
      return hit || fetch(request).then(function (res) {
        if (res.ok && (!versioned || res.headers.get('X-RiverEye-Shell') === VERSION)) cache.put(request, res.clone()).catch(noop);
        return res;
      });
    });
  });
}

/* 從其他 App「分享」進來的相片（manifest 的 share_target）：暫存後導向回報畫面，由 report.js 接手。
 * Android 只在分享時由相簿 App 讀原檔交過來（它有媒體位置權限），相片的 GPS 才不會被系統遮蔽。 */
function receiveShare(request) {
  return request.formData().then(function (form) {
    var files = form.getAll('photos').filter(function (f) { return f && typeof f !== 'string'; });
    return caches.delete(SHARE).then(function () { return caches.open(SHARE); }).then(function (cache) {
      return Promise.all(files.map(function (file, i) {
        return cache.put('/share/' + i, new Response(file, { headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Name': encodeURIComponent(file.name || 'shared-' + (i + 1))
        } }));
      }));
    }).then(function () { return files.length; });
  }).catch(function () { return 0; }).then(function (count) {
    return Response.redirect('/report?shared=' + (count ? 1 : 0), 303);
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  var url = new URL(request.url);
  if (request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share') {
    event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== 'GET') return;
  if (url.hostname === TILE_HOST) { if (TILE_BASES.test(url.pathname)) event.respondWith(tile(request)); return; }
  if (url.origin !== self.location.origin || url.pathname.indexOf('/api/') === 0) return;
  if (request.mode === 'navigate') {
    var shell = PAGES[url.pathname] || (/^\/(river|story|r|week|time)\//.test(url.pathname) ? '/' : ''); // 河川名片 /river/河名、河川故事 /story/網址代碼、回報 /r/編號、每週河川 /week/週、時光 /time/編號 用首頁
    if (shell) event.respondWith(page(event, shell));
    return; // 其他頁面（後台、未知網址）照常走網路
  }
  if (url.pathname.indexOf('/models/') === 0) event.respondWith(cacheFirst(request, MODELS, false)); // 約 50 MB：下載一次，離線也能在手機上辨識
  else if (url.pathname.indexOf('/libheif/') === 0 || url.pathname.indexOf('/leaflet/') === 0 || url.pathname.indexOf('/vendor/ort/') === 0) event.respondWith(cacheFirst(request, VENDOR, false));
  else if (url.searchParams.get('v') === VERSION || FILES.indexOf(url.pathname) >= 0) event.respondWith(cacheFirst(request, VERSION, true));
});

/* 背景同步：還有可送的回報時讓瀏覽器稍後再試。 */
self.addEventListener('sync', function (event) {
  if (event.tag !== 'rivereye-outbox') return;
  var outbox = self.RiverEyeOutbox;
  event.waitUntil(outbox.flush().then(outbox.list).then(function (items) {
    if (items.some(function (item) { return item.state !== 'blocked'; })) throw new Error('outbox pending');
  }));
});

/* 舊版（v56 以前）頁面的更新協定：回覆版本並同意重新載入，讓仍開著的舊分頁能切到新版。 */
self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data === 'get-version' && event.source) event.source.postMessage({ type: 'sw-version', version: VERSION });
  else if (event.ports && event.ports[0] && (data.type === 'prepare-reload' || data.type === 'activate-update')) {
    event.ports[0].postMessage({ ready: true, accepted: true });
  }
});
