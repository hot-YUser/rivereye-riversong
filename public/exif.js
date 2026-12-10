/* exif.js：零依賴 EXIF 讀取（JPEG APP1／PNG eXIf／WebP EXIF／HEIC 與 AVIF 內嵌 TIFF）。
 * 只讀拍攝時間與 GPS，輸出 { takenAt: unix 秒或 0, lat, lon: 小數 6 位或 null }；有 GPS 欄位但值被清零時另帶
 * gpsHidden: true；有拍攝方向（GPSImgDirection，度）時另帶 bearing。損毀資料一律回空值不丟錯。
 * 時間有 OffsetTimeOriginal 時換算真正的 UTC；沒有時區時以本機時區解讀（台灣拍攝、台灣填寫即正確）。 */
(function () {
'use strict';

function empty() { return { takenAt: 0, lat: null, lon: null }; }

function ascii(dv, off, count) {
  var s = '', end = Math.min(off + count, dv.byteLength);
  for (var i = off; i < end; i++) {
    var c = dv.getUint8(i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

/* "YYYY:MM:DD HH:MM:SS"＋選用時區 "+08:00" → unix 秒；不存在的日期（2/31）與 2000–2100 年以外拒收。 */
function parseDate(s, offset) {
  var m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(s || '');
  if (!m) return 0;
  var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], se = +m[6];
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || se > 59) return 0;
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return 0;
  var z = /^([+-])(\d{2}):(\d{2})$/.exec(offset || '');
  var t = z
    ? Date.UTC(y, mo - 1, d, h, mi, se) - (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]) * 60000
    : new Date(y, mo - 1, d, h, mi, se).getTime();
  return isNaN(t) ? 0 : Math.floor(t / 1000);
}

/* IFD 掃描：只記 tag→{type,count,off}，損毀表格回空表。 */
function ifd(dv, tiff, off, le) {
  var map = {};
  if (off < 0 || tiff + off + 2 > dv.byteLength) return map;
  var n = dv.getUint16(tiff + off, le);
  if (n > 200) return map;
  for (var i = 0; i < n; i++) {
    var e = tiff + off + 2 + i * 12;
    if (e + 12 > dv.byteLength) break;
    var type = dv.getUint16(e + 2, le), count = dv.getUint32(e + 4, le);
    var size = { 1: 1, 2: 1, 7: 1, 3: 2, 4: 4, 9: 4, 13: 4, 5: 8, 10: 8 }[type];
    if (!size || count > 10000) continue;
    var at = count * size <= 4 ? e + 8 : tiff + dv.getUint32(e + 8, le);
    if (at < 0 || at > dv.byteLength) continue;
    map[dv.getUint16(e, le)] = { type: type, count: count, off: at };
  }
  return map;
}

function degrees(dv, entry, le) {
  if (!entry || (entry.type !== 5 && entry.type !== 10) || entry.count < 3 || entry.off + 24 > dv.byteLength) return NaN;
  var v = 0;
  for (var i = 0; i < 3; i++) {
    var num = dv.getUint32(entry.off + i * 8, le), den = dv.getUint32(entry.off + i * 8 + 4, le);
    v += (den ? num / den : 0) / Math.pow(60, i);
  }
  return v;
}

function text(dv, entry, max) {
  return entry && entry.type === 2 ? ascii(dv, entry.off, Math.min(entry.count, max)) : '';
}

function parseTiff(dv, tiff) {
  var res = empty();
  if (tiff + 8 > dv.byteLength) return res;
  var mark = dv.getUint16(tiff, false);
  if (mark !== 0x4949 && mark !== 0x4D4D) return res;
  var le = mark === 0x4949;
  if (dv.getUint16(tiff + 2, le) !== 42) return res;
  var root = ifd(dv, tiff, dv.getUint32(tiff + 4, le), le);
  function sub(tag) { // 子 IFD 指標：LONG 或 IFD 型別（13），各家相機都有
    var p = root[tag];
    return p && (p.type === 4 || p.type === 13) && p.count === 1 ? ifd(dv, tiff, dv.getUint32(p.off, le), le) : null;
  }
  var ex = sub(0x8769);
  if (ex) {
    res.takenAt = parseDate(text(dv, ex[0x9003], 64), text(dv, ex[0x9011], 16))
      || parseDate(text(dv, ex[0x9004], 64), text(dv, ex[0x9012], 16));
  }
  var gps = sub(0x8825);
  if (gps) {
    var lat = degrees(dv, gps[2], le), lon = degrees(dv, gps[4], le);
    if (text(dv, gps[1], 2).toUpperCase() === 'S') lat = -lat;
    if (text(dv, gps[3], 2).toUpperCase() === 'W') lon = -lon;
    // 沒定位時部分相機寫 0,0：視為無座標。
    if (isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) {
      res.lat = Math.round(lat * 1e6) / 1e6;
      res.lon = Math.round(lon * 1e6) / 1e6;
    } else if (gps[2] && gps[4]) {
      res.gpsHidden = true; // 有經緯度欄位但值是 0：Android 讀取相簿時系統就地清零的痕跡
    }
    var dir = gps[0x11]; // GPSImgDirection：一個 RATIONAL
    if (dir && dir.type === 5 && dir.off + 8 <= dv.byteLength) {
      var dn = dv.getUint32(dir.off, le), dd = dv.getUint32(dir.off + 4, le);
      if (dd && dn / dd >= 0 && dn / dd < 360) res.bearing = Math.round(dn / dd * 10) / 10;
    }
  }
  return res;
}

/* JPEG：SOI 起掃 marker，APP1＋"Exif\0\0" 即 TIFF 起點；到 SOS 即停。 */
function inJpeg(dv) {
  if (dv.byteLength < 4 || dv.getUint16(0, false) !== 0xFFD8) return -1;
  var off = 2;
  while (off + 4 <= dv.byteLength) {
    if (dv.getUint8(off) !== 0xFF) return -1;
    var mk = dv.getUint8(off + 1);
    if (mk === 0xFF) { off += 1; continue; }
    if (mk === 0xD8 || mk === 0x01 || (mk >= 0xD0 && mk <= 0xD7)) { off += 2; continue; }
    if (mk === 0xDA || mk === 0xD9) break;
    var len = dv.getUint16(off + 2, false);
    if (len < 2 || off + 2 + len > dv.byteLength) break;
    if (mk === 0xE1 && len >= 8 && ascii(dv, off + 4, 4) === 'Exif' && dv.getUint16(off + 8, false) === 0) return off + 10;
    off += 2 + len;
  }
  return -1;
}

/* PNG：eXIf chunk 內容即 TIFF（規範在 IDAT 之前）。 */
function inPng(dv) {
  if (dv.byteLength < 8 || dv.getUint32(0, false) !== 0x89504E47) return -1;
  var off = 8;
  while (off + 12 <= dv.byteLength) {
    var len = dv.getUint32(off, false), type = ascii(dv, off + 4, 4);
    if (type === 'eXIf') return off + 8;
    if (type === 'IDAT' || off + 12 + len > dv.byteLength) break;
    off += 12 + len;
  }
  return -1;
}

/* WebP：EXIF chunk（部分編碼器帶 "Exif\0\0" 前綴，一律跳過）。 */
function inWebp(dv) {
  if (dv.byteLength < 12 || ascii(dv, 0, 4) !== 'RIFF' || ascii(dv, 8, 4) !== 'WEBP') return -1;
  var off = 12;
  while (off + 8 <= dv.byteLength) {
    var size = dv.getUint32(off + 4, true);
    if (off + 8 + size > dv.byteLength) break;
    if (ascii(dv, off, 4) === 'EXIF') return off + 8 + (size >= 6 && ascii(dv, off + 8, 4) === 'Exif' ? 6 : 0);
    off += 8 + size + (size & 1);
  }
  return -1;
}

/* HEIC／AVIF：Exif 項目經 iloc 指到 mdat，各家寫法不一；直接找第一個能吐出時間或 GPS 的 TIFF 標頭。 */
function inIsoBmff(dv) {
  if (dv.byteLength < 12 || ascii(dv, 4, 4) !== 'ftyp') return -1;
  for (var off = 12; off + 8 <= dv.byteLength; off++) {
    var b = dv.getUint32(off, false);
    if (b !== 0x49492A00 && b !== 0x4D4D002A) continue;
    var r = parseTiff(dv, off);
    if (r.takenAt || r.lat != null) return off;
  }
  return -1;
}

function parse(buf) {
  if (!buf || buf.byteLength < 12) return empty();
  try {
    var dv = buf instanceof DataView ? buf : new DataView(buf);
    var at = inJpeg(dv);
    if (at < 0) at = inPng(dv);
    if (at < 0) at = inWebp(dv);
    if (at < 0) at = inIsoBmff(dv);
    return at < 0 ? empty() : parseTiff(dv, at);
  } catch (_) { return empty(); }
}

var api = { parse: parse, date: parseDate };
if (typeof window !== 'undefined') window.RiverEyeExif = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
