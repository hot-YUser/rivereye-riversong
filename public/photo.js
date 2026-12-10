/* photo.js：相片前處理（零依賴；瀏覽器不能解 HEIC 時才懶載入 public/libheif，LGPL-3.0）。
 * prepare(file) → { file, thumb, hash, meta }：認圖、讀 EXIF、真解碼驗證、必要時轉 JPEG、產生縮圖。
 * 4 MiB 以內的一般圖原檔上傳（保留原始內容）；HEIC 或過大者以瀏覽器原生編碼轉成長邊 2560 的 JPEG，
 * 不需額外下載編碼器，離線也能處理。 */
(function () {
'use strict';
var MAX_SOURCE = 30 * 1024 * 1024; // 原檔上限
var MAX_UPLOAD = 4 * 1024 * 1024;  // 伺服器單張上限
var MAX_EDGE = 16384;
var MAX_PIXELS = 60000000;         // 涵蓋 5,000 萬畫素手機原圖
var OUT_EDGE = 2560;
var THUMB_EDGE = 320;
var DECODE_MS = 60000;
var SPREAD_M = 300;
var SPREAD_S = 3600;
var TOO_BIG = '解析度過高（上限 6,000 萬畫素）';
var UNREADABLE = '無法讀取這張相片';

function fail(message) { return new Error(message); }
function noop() {}

/* 只看內容標頭認圖，不信副檔名與 MIME。 */
function kindOf(b) {
  function at(i, s) { for (var k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false; return true; }
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpg';
  if (b[0] === 0x89 && at(1, 'PNG\r\n\x1a\n')) return 'png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  if (at(0, 'GIF8') && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'gif';
  if (b.length >= 20 && at(4, 'ftyp')) {
    // 與伺服器 util.go:ftypKind 同一規則：major brand 優先，再看相容品牌（HEIC 家族優先）。
    var heic = /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/, avif = /^(avif|avis)$/;
    var brand = function (i) { return String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]).toLowerCase(); };
    if (heic.test(brand(8))) return 'heic';
    if (avif.test(brand(8))) return 'avif';
    var compatible = [];
    for (var off = 16; off + 4 <= b.length && off < 80; off += 4) compatible.push(brand(off));
    if (compatible.some(function (x) { return heic.test(x); })) return 'heic';
    if (compatible.some(function (x) { return avif.test(x); })) return 'avif';
  }
  return '';
}

/* 從檔頭讀尺寸（JPEG SOF、PNG IHDR、GIF、WebP），解碼前就擋下超大圖，免得低記憶體手機在解碼時當掉。
 * 讀不到（HEIC、AVIF、格式少見）回 null，改由解碼後檢查。 */
function headerSize(b, kind) {
  var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    if (kind === 'png') return { w: dv.getUint32(16), h: dv.getUint32(20) };
    if (kind === 'gif') return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
    if (kind === 'webp') {
      var chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
      if (chunk === 'VP8X') return { w: 1 + (b[24] | b[25] << 8 | b[26] << 16), h: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
      if (chunk === 'VP8L') { var bits = dv.getUint32(21, true); return { w: 1 + (bits & 0x3FFF), h: 1 + (bits >>> 14 & 0x3FFF) }; }
      if (chunk === 'VP8 ') return { w: dv.getUint16(26, true) & 0x3FFF, h: dv.getUint16(28, true) & 0x3FFF };
    }
    if (kind === 'jpg') {
      for (var off = 2; off + 9 < b.length;) {
        if (b[off] !== 0xFF) return null;
        var mk = b[off + 1];
        if (mk === 0xFF) { off++; continue; }
        if (mk === 0x01 || (mk >= 0xD0 && mk <= 0xD8)) { off += 2; continue; }
        if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) return { w: dv.getUint16(off + 7), h: dv.getUint16(off + 5) };
        if (mk === 0xDA) return null;
        off += 2 + dv.getUint16(off + 2);
      }
    }
  } catch (_) {}
  return null;
}

function tooBig(w, h) { return w > MAX_EDGE || h > MAX_EDGE || w * h > MAX_PIXELS; }

function readBuffer(blob) { return blob.arrayBuffer ? blob.arrayBuffer() : new Response(blob).arrayBuffer(); }

/* 非安全連線（http 區網測試）沒有 crypto.subtle：略過本機去重，伺服器仍會擋重複。 */
function sha256(buf) {
  if (!window.crypto || !crypto.subtle) return Promise.resolve('');
  return crypto.subtle.digest('SHA-256', buf).then(function (d) {
    return Array.prototype.map.call(new Uint8Array(d), function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  }, function () { return ''; });
}

/* 限時等待解碼；逾時後才完成的解碼結果照樣釋放，不留大塊點陣記憶體。 */
function timeout(work) {
  var timer;
  var expired = new Promise(function (_, reject) {
    timer = setTimeout(function () {
      work.then(function (img) { if (img) img.close(); }, noop);
      reject(fail('相片處理逾時，請重試'));
    }, DECODE_MS);
  });
  return Promise.race([work, expired]).finally(function () { clearTimeout(timer); });
}

/* 解碼結果統一成 { source, w, h, close }；EXIF 方向由瀏覽器擺正。 */
function viaImage(blob) {
  return new Promise(function (resolve, reject) {
    var url = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function () {
      resolve({ source: img, w: img.naturalWidth, h: img.naturalHeight, close: function () { URL.revokeObjectURL(url); img.removeAttribute('src'); } });
    };
    img.onerror = function () { URL.revokeObjectURL(url); reject(fail(UNREADABLE)); };
    img.src = url;
  });
}

function bitmap(bm) { return { source: bm, w: bm.width, h: bm.height, close: function () { if (bm.close) bm.close(); } }; }

/* 先用 createImageBitmap（指定依 EXIF 擺正）；舊引擎不認選項或解不開時改用 <img>。 */
function decodeNative(blob) {
  if (!window.createImageBitmap) return viaImage(blob);
  return createImageBitmap(blob, { imageOrientation: 'from-image' }).then(bitmap, function () { return viaImage(blob); });
}

/* libheif：腳本與 wasm 只下載、編譯一次；解碼器（wasm 實例）在解碼失敗後重建，壞掉的實例不會一直留著。
 * 下載各有期限，網路卡住時明確報錯，後面排隊的相片照常處理。 */
var HEIF_DOWNLOAD = '轉檔元件下載失敗，請重試';
var heifFiles = null;
var heifJob = null;

function loadScript(src, ms) {
  return new Promise(function (resolve, reject) {
    var script = document.createElement('script');
    var timer = setTimeout(function () { script.remove(); reject(fail(HEIF_DOWNLOAD)); }, ms);
    script.src = src;
    script.onload = function () { clearTimeout(timer); resolve(); };
    script.onerror = function () { clearTimeout(timer); script.remove(); reject(fail(HEIF_DOWNLOAD)); };
    document.head.appendChild(script);
  });
}

function heifLoad() {
  if (!heifFiles) {
    heifFiles = loadScript('/libheif/libheif.js', 30000).then(function () {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 120000);
      return fetch('/libheif/libheif.wasm', { signal: ctrl.signal }).then(function (r) {
        if (!r.ok) throw fail(HEIF_DOWNLOAD);
        return r.arrayBuffer();
      }).catch(function (e) { throw e && e.name === 'AbortError' ? fail(HEIF_DOWNLOAD) : e; })
        .finally(function () { clearTimeout(timer); });
    }).then(function (wasm) {
      return WebAssembly.compile(wasm); // 非同步編譯：同步編譯 5 MB 會讓手機畫面凍結
    }).then(function (compiled) {
      if (typeof window.libheif !== 'function') throw fail('HEIC 轉檔元件載入失敗');
      return { factory: window.libheif, compiled: compiled };
    });
    heifFiles.catch(function () { heifFiles = null; });
  }
  return heifFiles;
}

function heifDecoder() {
  if (!heifJob) {
    heifJob = heifLoad().then(function (lib) {
      // 這個 emscripten 版本在 createWasm() 回傳後立刻綁定匯出、工廠也直接回傳 Module（不是 Promise），
      // hook 必須同步交出實例；編譯已在 heifLoad 非同步完成，這裡建立實例很快。
      var mod = lib.factory({
        instantiateWasm: function (imports, done) { return done(new WebAssembly.Instance(lib.compiled, imports), lib.compiled); }
      });
      return new mod.HeifDecoder();
    });
    heifJob.catch(function () { heifJob = null; });
  }
  return heifJob;
}

/* libheif 解出主圖（容器旋轉已由 libheif 套用），再轉成可繪製的點陣。 */
function heifDecode(decoder, buf) {
  return new Promise(function (resolve, reject) {
    var images = decoder.decode(new Uint8Array(buf)) || [];
    var primary = images.filter(function (img) { try { return img.is_primary(); } catch (_) { return false; } })[0] || images[0];
    images.forEach(function (img) { if (img !== primary) try { img.free(); } catch (_) {} });
    if (!primary) throw fail('HEIC 相片無法解碼');
    var w = primary.get_width(), h = primary.get_height();
    if (!w || !h || tooBig(w, h)) { primary.free(); throw fail(w && h ? TOO_BIG : 'HEIC 相片無法解碼'); }
    var data = new ImageData(w, h);
    primary.display(data, function (out) {
      try { primary.free(); } catch (_) {}
      if (out) resolve(data); else reject(fail('HEIC 相片無法解碼'));
    });
  }).then(function (data) {
    if (window.createImageBitmap) {
      return createImageBitmap(data).then(bitmap, function () { return canvasOf(data); });
    }
    return canvasOf(data);
  });
}

function canvasOf(data) {
  var canvas = document.createElement('canvas');
  canvas.width = data.width;
  canvas.height = data.height;
  canvas.getContext('2d').putImageData(data, 0, 0);
  return { source: canvas, w: data.width, h: data.height, close: function () { canvas.width = canvas.height = 0; } };
}

/* Safari 能直接解 HEIC；Chrome／Firefox 改用 libheif（元件下載不計入解碼時限）。 */
function decode(file, kind, buf) {
  var work = timeout(decodeNative(file));
  if (kind === 'heic') {
    work = work.catch(function () {
      return heifDecoder().then(function (decoder) { return timeout(heifDecode(decoder, buf)); })
        .catch(function (e) { heifJob = null; throw e; });
    });
  }
  return work.then(function (img) {
    if (!img.w || !img.h) { img.close(); throw fail(UNREADABLE); }
    if (tooBig(img.w, img.h)) { img.close(); throw fail(TOO_BIG); }
    return img;
  });
}

/* 畫到縮放後的畫布；用完立即歸零，iOS 對畫布總記憶體有硬上限。 */
function snapshot(img, edge, quality) {
  var scale = Math.min(1, edge / Math.max(img.w, img.h));
  var canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.w * scale));
  canvas.height = Math.max(1, Math.round(img.h * scale));
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // 透明圖轉 JPEG 用白底
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img.source, 0, 0, canvas.width, canvas.height);
  return new Promise(function (resolve, reject) {
    canvas.toBlob(function (blob) {
      canvas.width = canvas.height = 0;
      if (blob) resolve(blob); else reject(fail('相片轉檔失敗，請重試'));
    }, 'image/jpeg', quality);
  });
}

async function encode(img) {
  for (var quality of [0.85, 0.72, 0.6]) {
    var blob = await snapshot(img, OUT_EDGE, quality);
    if (blob.size <= MAX_UPLOAD) return blob;
  }
  throw fail('相片轉檔後仍超過 4 MB');
}

function stem(name) { return String(name || 'photo').replace(/\.[^./\\]*$/, '') || 'photo'; }

/* 讀檔、認圖，並在解碼前依檔頭尺寸擋下超大圖。 */
async function open(file) {
  if (!file || !file.size) throw fail('相片內容為空');
  if (file.size > MAX_SOURCE) throw fail('相片超過 30 MB');
  var buf = await readBuffer(file);
  var bytes = new Uint8Array(buf);
  var kind = kindOf(bytes.subarray(0, 96));
  if (!kind) throw fail('不支援這種檔案');
  var size = headerSize(bytes, kind);
  if (size && tooBig(size.w, size.h)) throw fail(TOO_BIG);
  return { buf: buf, kind: kind };
}

async function prepare(file) {
  var src = await open(file);
  var kind = src.kind;
  var meta = window.RiverEyeExif ? RiverEyeExif.parse(src.buf) : { takenAt: 0, lat: null, lon: null };
  var hash = await sha256(src.buf);
  var img = await decode(file, kind, kind === 'heic' ? src.buf : null);
  src = null;
  try {
    var out = file;
    if (kind === 'heic' || file.size > MAX_UPLOAD) {
      out = new File([await encode(img)], stem(file.name) + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified || Date.now() });
    }
    var thumb = await snapshot(img, THUMB_EDGE, 0.7).catch(function () { return null; });
    return { file: out, thumb: thumb, hash: hash, meta: meta };
  } finally { img.close(); }
}

/* 頭像：置中裁成 256px 正方形 JPEG。 */
async function avatar(file) {
  var src = await open(file);
  var img = await decode(file, src.kind, src.kind === 'heic' ? src.buf : null);
  src = null;
  try {
    var side = Math.min(img.w, img.h);
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 256, 256);
    ctx.drawImage(img.source, (img.w - side) / 2, (img.h - side) / 2, side, side, 0, 0, 256, 256);
    var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.85); });
    canvas.width = canvas.height = 0;
    if (!blob) throw fail('頭像處理失敗，請重試');
    return new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
  } finally { img.close(); }
}

/* 多張相片的拍攝資訊：時間取第一張有時間者，座標取平均。 */
function summary(metas) {
  var taken = 0, lat = 0, lon = 0, n = 0;
  metas.forEach(function (m) {
    if (!m) return;
    if (!taken && m.takenAt) taken = m.takenAt;
    if (m.lat != null && m.lon != null) { lat += m.lat; lon += m.lon; n++; }
  });
  return { taken: taken, lat: n ? lat / n : null, lon: n ? lon / n : null };
}

function meters(a, b) {
  var rad = Math.PI / 180;
  var s1 = Math.sin((b.lat - a.lat) * rad / 2), s2 = Math.sin((b.lon - a.lon) * rad / 2);
  var h = s1 * s1 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * s2 * s2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* 同一則回報的相片須在 300 m、一小時內；沒有 EXIF 的相片不參與也不擋。 */
function spread(metas) {
  var pts = metas.filter(function (m) { return m && m.lat != null && m.lon != null; });
  for (var i = 0; i < pts.length; i++) {
    for (var j = i + 1; j < pts.length; j++) {
      if (meters(pts[i], pts[j]) > SPREAD_M) return '相片拍攝地點相距超過 300 公尺，請分開記錄';
    }
  }
  var times = metas.map(function (m) { return m && m.takenAt; }).filter(Boolean);
  if (times.length && Math.max.apply(null, times) - Math.min.apply(null, times) > SPREAD_S) return '相片拍攝時間相差超過一小時，請分開記錄';
  return '';
}

/* 故事與公告的相片：一律重新編碼成長邊 2560 的 JPEG（HEIC 也行；方向轉正、拿掉 EXIF），回傳檔案與寬高。 */
async function media(file) {
  var src = await open(file);
  var img = await decode(file, src.kind, src.kind === 'heic' ? src.buf : null);
  src = null;
  try {
    var scale = Math.min(1, OUT_EDGE / Math.max(img.w, img.h));
    var blob = await encode(img);
    return { file: new File([blob], stem(file.name) + '.jpg', { type: 'image/jpeg' }), w: Math.max(1, Math.round(img.w * scale)), h: Math.max(1, Math.round(img.h * scale)) };
  } finally { img.close(); }
}

window.PhotoKit = { prepare: prepare, avatar: avatar, media: media, summary: summary, spread: spread };
})();
