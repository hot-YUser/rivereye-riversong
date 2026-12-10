/* dex-art.js（window.RiverEyeDexArt）：圖鑑的美術，全部是內嵌 SVG，沒有圖檔。
 *   silOf(zh, group)：依中文名關鍵字挑剪影（類群當後備）；sil(key, cls)：剪影的 <svg>。
 *   stamp(o)：圓形印章（雙圈，圈上寫「筏子溪・12.03」與「傍晚・北段」，中間是剪影或圖示）；o.pencil 是虛線的鉛筆章。
 *   seal(text, o)：方形的站章（地方）；medal(ch, o)：紀念章（花邊圓章，中間一個字）。
 *   route(box, o)：河的路線圖（手繪風的緞帶，北在上、南在下），時光點是站，回傳 {at(pos)} 讓呼叫的人放東西。
 * 印章的顏色用 dex-skin.css 的 ink-* 類別；剪影一律 currentColor。 */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';

  /* ---------- 剪影（64×64，朝右） ---------- */
  var L = ' fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"';
  var SIL = {
    bird: '<circle cx="46" cy="22" r="7"/><ellipse cx="32" cy="33" rx="14.5" ry="9.5" transform="rotate(-24 32 33)"/><path d="M21 38 6 49l3.5 2.5L24 42z"/><path d="M52 19.5l7.5 3-7 2z"/><path' + L + ' stroke-width="1.8" d="M33 42l-1 7m6-8 .5 7"/><path' + L + ' stroke-width="2.4" d="M4 50.5 60 47"/>',
    heron: '<path d="M10 34c4-8 16-12 26-9 6 2 5 9-1 12-8 4-19 3-25-3z"/><path' + L + ' stroke-width="4.2" d="M35 28c7-2 5-12 10-16"/><ellipse cx="46.5" cy="11" rx="4.2" ry="3.4"/><path d="M49 9.6 62 12l-13 1z"/><path' + L + ' stroke-width="2" d="M25 37l-1 21m5-21 2 21M19 58h9m2 0h7"/>',
    rail: '<ellipse cx="30" cy="36" rx="15" ry="10.5" transform="rotate(-8 30 36)"/><path d="M17 33 9 24l4-2 9 9z"/><path d="M36 30c3-4 6-6 10-6l1 7c-3 2-7 3-10 4z"/><circle cx="44.5" cy="25" r="6.5"/><path d="M50 23.5l7 3-7 1.5z"/><path' + L + ' stroke-width="1.8" d="M28 45l-2 11m7-11 3 11m-15 1h10m0 0h9m-4-1 5-2"/>',
    dove: '<ellipse cx="31" cy="36" rx="16" ry="10" transform="rotate(-12 31 36)"/><path d="M40 29c2-3 4-4 6-4l2 7-6 2z"/><circle cx="46" cy="26" r="5.8"/><path d="M51 25.5l4.5 1.5-4.5 1z"/><path d="M17 40 4 47l2 4 14-6z"/><path' + L + ' stroke-width="1.8" d="M30 46v5m5-6 1 5M6 52h52"/>',
    kingfisher: '<path' + L + ' stroke-width="2.6" d="M6 48l52-2"/><ellipse cx="30" cy="34" rx="9" ry="12.5" transform="rotate(18 30 34)"/><circle cx="35" cy="20" r="8"/><path d="M41 17.5 60 21l-19 3z"/><path d="M24 43l-5 11 4 1 5-10z"/>',
    raptor: '<path d="M32 22c-2 0-3 2-3 4l-11-2c-6-1-11 1-15 5l5 1-3 3h6l-2 3 8-2c5-1 9-1 12 0l-1 8-4 6 8-2 8 2-4-6-1-8c3-1 7-1 12 0l8 2-2-3h6l-3-3 5-1c-4-4-9-6-15-5l-11 2c0-2-1-4-3-4z"/>',
    shorebird: '<ellipse cx="28" cy="32" rx="12" ry="7.5" transform="rotate(-10 28 32)"/><path d="M35 28c2-2 3-3 5-3l1 5-5 2z"/><circle cx="40" cy="26" r="4.6"/><path d="M44 25.5l12 3-12-1z"/><path d="M17 31l-8 3 8 1z"/><path' + L + ' stroke-width="1.5" d="M27 39l-2 15m6-15 2 15"/><path' + L + ' stroke-width="1.4" d="M6 57q6-2 12 0t12 0 12 0 12 0"/>',
    swallow: '<path d="M32 20c-2 0-3 2-3 5-7-3-17-4-26 0 9 2 18 5 25 9l-2 10-6 12 9-10 3-8 3 8 9 10-6-12-2-10c7-4 16-7 25-9-9-4-19-3-26 0 0-3-1-5-3-5z"/>',
    duck: '<path d="M8 42c0-7 6-10 14-10l16 1c-1-7 3-13 9-13 5 0 8 3 8 7l6 2-6 2c-1 3-4 5-7 7 3 3 2 9-4 11H18c-6 0-10-3-10-7z"/><path' + L + ' stroke-width="1.6" d="M6 54q6-2 12 0t12 0 12 0 12 0"/>',
    owl: '<path fill-rule="evenodd" d="M20 16l5 6c4-2 10-2 14 0l5-6 1 12c3 6 3 14-1 20-4 5-20 5-24 0-4-6-4-14-1-20zm3.5 14a4 4 0 1 0 8 0 4 4 0 1 0-8 0zm9 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0z"/><path' + L + ' stroke-width="2.4" d="M8 54h48"/>',
    crow: '<ellipse cx="29" cy="35" rx="15" ry="10" transform="rotate(-14 29 35)"/><path d="M37 28c2-3 4-4 7-4l2 8-7 2z"/><circle cx="44" cy="25" r="7"/><path d="M49 22l12 4.5-12 3z"/><path d="M16 39 4 45l3 4 12-6z"/><path' + L + ' stroke-width="1.8" d="M29 44l-1 8m6-9 1 8M6 52h52"/>',
    frog: '<path d="M32 18c-5 0-8 3-9 6-4 0-6 3-5 6-5 4-6 10-4 15l-6 5 4 2 6-4c4 3 9 4 14 4s10-1 14-4l6 4 4-2-6-5c2-5 1-11-4-15 1-3-1-6-5-6-1-3-4-6-9-6z"/><circle cx="24" cy="24" r="5"/><circle cx="40" cy="24" r="5"/><path' + L + ' stroke-width="3" d="M24 46l-2 8m18-8 2 8M18 55h8m12 0h8"/>',
    cicada: '<ellipse cx="32" cy="21" rx="7" ry="5"/><circle cx="25" cy="20" r="2.6"/><circle cx="39" cy="20" r="2.6"/><path d="M26 24c0 10 2 20 6 24 4-4 6-14 6-24z"/><path d="M27 24c-9 6-13 20-9 30 6-4 10-14 12-26z"/><path d="M37 24c9 6 13 20 9 30-6-4-10-14-12-26z"/>',
    dragonfly: '<circle cx="32" cy="13" r="3.8"/><ellipse cx="32" cy="22" rx="3.6" ry="5.4"/><path d="M30.6 26h2.8l.6 32h-4z"/><ellipse cx="18" cy="19" rx="14" ry="3.4" transform="rotate(-8 18 19)"/><ellipse cx="46" cy="19" rx="14" ry="3.4" transform="rotate(8 46 19)"/><ellipse cx="19" cy="26" rx="13" ry="3.2" transform="rotate(10 19 26)"/><ellipse cx="45" cy="26" rx="13" ry="3.2" transform="rotate(-10 45 26)"/>',
    bug: '<path d="M14 38c2-6 12-8 24-7 6 0 10 3 10 7-2 4-8 5-18 5-8 0-14-1-16-5z"/><circle cx="49" cy="35" r="5"/><path' + L + ' stroke-width="1.2" d="M52 32c4-8 6-16 8-24m-9 23c1-9-1-17-5-25"/><path' + L + ' stroke-width="2.4" d="M28 41 18 27 8 50"/><path' + L + ' stroke-width="1.6" d="M38 42l-2 8m8-9 2 8"/>',
    fish: '<path d="M8 32c6-10 22-14 34-8l14-8-4 16 4 16-14-8c-12 6-28 2-34-8z"/>',
    turtle: '<path d="M12 42c0-14 10-22 20-22s18 8 18 22z"/><ellipse cx="55" cy="38" rx="6" ry="4.4"/><path d="M16 42l-2 8h8v-8zm22 0v8h8l-2-8zM12 42l-6 2 6 1z"/>',
    mammal: '<path d="M40 52c-10 0-14-6-14-12s4-10 8-12c-2-4-1-8 3-10l1-5 3 4c4 0 7 3 7 7l4 2-4 2c-1 4-2 8-2 12l2 10-4 2z"/><path d="M28 44c-10 2-18-6-16-18 2-10 12-14 18-10-6 2-10 8-8 16 2 6 6 8 6 12z"/>',
    leaf: '<path d="M12 52c0-22 16-38 42-42-2 24-16 40-42 42z"/>',
    other: '<circle cx="12" cy="32" r="4"/><path' + L + ' stroke-width="4" d="M20 22c6 6 6 14 0 20m10-26c9 9 9 23 0 32m10-38c12 12 12 32 0 44"/>'
  };
  var KEYS = [
    [/鷸|鴴|磯/, 'shorebird'], [/鷺|鸛|琵/, 'heron'], [/秧雞|水雞|紅冠|田雞|董雞|骨頂/, 'rail'], [/鳩|鴿/, 'dove'], [/翠鳥|魚狗/, 'kingfisher'],
    [/鴞|鵂鶹|貓頭鷹/, 'owl'], [/鷹|鵰|鷲|鵟|鳶|隼|鶚/, 'raptor'], [/燕/, 'swallow'], [/鴨|雁|鷉|鸕/, 'duck'], [/鴉|鵲/, 'crow'],
    [/蛙|蟾/, 'frog'], [/蟬/, 'cicada'], [/蜻蜓|豆娘|蜓/, 'dragonfly'], [/蟋蟀|螽|蝗|蚱|蟲|甲|螢/, 'bug'], [/魚|鯉|鯽|鰕|溪哥|鯝/, 'fish'], [/龜|鱉/, 'turtle']
  ];
  var GROUP = { Aves: 'bird', Amphibia: 'frog', Insecta: 'bug', Arachnida: 'bug', Reptilia: 'turtle', Mammalia: 'mammal', Actinopterygii: 'fish', Plantae: 'leaf' };
  function silOf(zh, group) {
    for (var i = 0; i < KEYS.length; i++) if (zh && KEYS[i][0].test(zh)) return KEYS[i][1];
    return GROUP[group] || 'other';
  }

  /* 圖庫只放一次：剪影、印章圈上的兩條字線、墨色的斑駁遮罩 */
  function defs() {
    if (document.getElementById('dxDefs')) return;
    var s = '<svg id="dxDefs" class="dx-defs" aria-hidden="true" focusable="false"><defs>';
    Object.keys(SIL).forEach(function (k) { s += '<symbol id="dx-s-' + k + '" viewBox="0 0 64 64">' + SIL[k] + '</symbol>'; });
    s += '<path id="dx-arc-t" d="M13 50a37 37 0 0 1 74 0"/><path id="dx-arc-b" d="M6.5 50a43.5 43.5 0 0 0 87 0"/>';
    s += '</defs></svg>';
    document.body.insertAdjacentHTML('beforeend', s);
  }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sil(key, cls) {
    defs();
    return '<svg class="dx-sil' + (cls ? ' ' + cls : '') + '" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><use href="#dx-s-' + (SIL[key] ? key : 'other') + '"/></svg>';
  }

  /* 同一個鍵每次轉一樣的角度（重畫時印章不會亂跳） */
  function tilt(seed, max) {
    var h = 0, s = String(seed || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return ((Math.abs(h) % 1000) / 1000 * 2 - 1) * (max || 6);
  }

  /* 圓形印章。o：{sil|icon, ink（r0–r4、place、sound、pencil）, top, bot, seed, cls} */
  function stamp(o) {
    defs();
    var ink = o.pencil ? 'pencil' : o.ink || 'r0';
    return '<span class="dx-stamp ink-' + ink + (o.cls ? ' ' + o.cls : '') + '" style="--tilt:' + tilt(o.seed, 6).toFixed(1) + 'deg" aria-hidden="true">'
      + '<svg viewBox="0 0 100 100" focusable="false"><circle class="dx-st-o" cx="50" cy="50" r="46.5"/><circle class="dx-st-i" cx="50" cy="50" r="33.5"/>'
      + (o.top ? '<text class="dx-st-t"><textPath href="#dx-arc-t" startOffset="50%" text-anchor="middle">' + esc(o.top) + '</textPath></text>' : '')
      + (o.bot ? '<text class="dx-st-t"><textPath href="#dx-arc-b" startOffset="50%" text-anchor="middle">' + esc(o.bot) + '</textPath></text>' : '')
      + '<circle class="dx-st-d" cx="10" cy="50" r="1.8"/><circle class="dx-st-d" cx="90" cy="50" r="1.8"/>'
      + (o.icon ? '' : '<use href="#dx-s-' + (SIL[o.sil] ? o.sil : 'other') + '" x="27" y="27" width="46" height="46"/>') + '</svg>'
      + (o.icon ? '<span class="i i-' + esc(o.icon) + '"></span>' : '') + '</span>';
  }
  /* 方形站章（地方）：雙框，上面一行名字、下面日期 */
  function seal(name, date, o) {
    o = o || {};
    return '<span class="dx-seal ink-' + (o.ink || 'place') + '" style="--tilt:' + tilt(o.seed || name, 4).toFixed(1) + 'deg" aria-hidden="true"><b>' + esc(name) + '</b><small>' + esc(date || '') + '</small></span>';
  }
  /* 紀念章：花邊圓章，中間一個字；沒拿到的是淡色虛線 */
  function medal(ch, o) {
    o = o || {};
    var teeth = '', n = 24, i, a, r;
    for (i = 0; i < n * 2; i++) { a = Math.PI * i / n; r = i % 2 ? 44 : 48; teeth += (i ? 'L' : 'M') + (50 + r * Math.cos(a)).toFixed(1) + ' ' + (50 + r * Math.sin(a)).toFixed(1); }
    return '<svg class="dx-medal' + (o.got ? ' is-got' : '') + '" viewBox="0 0 100 100" style="--tilt:' + tilt(o.seed || ch, 5).toFixed(1) + 'deg" aria-hidden="true" focusable="false">'
      + '<path class="dx-md-o" d="' + teeth + 'Z"/><circle class="dx-md-i" cx="50" cy="50" r="35"/>'
      + '<text class="dx-md-t" x="50" y="50" text-anchor="middle" dominant-baseline="central">' + esc(o.got ? ch : '？') + '</text></svg>';
  }

  /* ---------- 路線圖 ----------
   * 一條從右上（北）彎到左下（南）的緞帶。pos 0＝北端、1＝南端（後端的 pos 同一個方向；東西向的河 0＝西端，畫法一樣）。 */
  var W = 340, H = 200, PERCH = [268, 186], RIVER = 'M316 14C270 26 304 62 250 80 200 96 150 66 118 100 90 130 152 146 112 168 88 182 54 178 24 190';
  function route(box, o) {
    o = o || {};
    defs();
    var ends = o.ends || ['北', '南'];
    box.innerHTML = '<svg class="dx-route-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">'
      + '<path class="dx-rv-bank" d="' + RIVER + '"/><path class="dx-rv-water" d="' + RIVER + '"/><path class="dx-rv-flow" d="' + RIVER + '"/>'
      + '<text class="dx-rv-end" x="326" y="12">' + esc(ends[0]) + '</text><text class="dx-rv-end" x="8" y="196">' + esc(ends[1]) + '</text></svg>';
    var p = box.querySelector('.dx-rv-water'), len = p.getTotalLength ? p.getTotalLength() : 0;
    function at(pos, off) { // 沿河 pos 的位置（百分比），off：往河道右岸（順流的右手邊）偏幾個單位
      if (!len) return { x: 50, y: 50 };
      var l = Math.max(0, Math.min(1, pos)) * len, a = p.getPointAtLength(l), b = p.getPointAtLength(Math.min(len, l + 1)), c = l + 1 > len ? p.getPointAtLength(l - 1) : null;
      var dx = c ? a.x - c.x : b.x - a.x, dy = c ? a.y - c.y : b.y - a.y, n = Math.hypot(dx, dy) || 1, k = off || 0;
      return { x: (a.x - dy / n * k) / W * 100, y: (a.y + dx / n * k) / H * 100 };
    }
    var html = '';
    (o.secs || []).forEach(function (name, i) {
      var q = at((i + 0.5) / 3, i === 1 ? 26 : -26);
      html += '<span class="dx-seg" style="left:' + q.x.toFixed(2) + '%;top:' + q.y.toFixed(2) + '%">' + esc(name) + '</span>';
    });
    (o.stations || []).forEach(function (s) {
      var q = at(s.pos, 0), lab = (s.got ? '去過：' : '還沒去過：') + (s.name || '時光點');
      html += '<a class="dx-st' + (s.got ? ' is-got' : '') + '" href="/time/' + encodeURIComponent(s.id) + '" style="left:' + q.x.toFixed(2) + '%;top:' + q.y.toFixed(2) + '%" aria-label="' + esc(lab) + '">'
        + (s.got ? '<span class="dx-st-ink" style="--tilt:' + tilt(s.id, 8).toFixed(1) + 'deg">' + esc(s.date || '') + '</span>' : '<span class="dx-st-ring"></span>') + '</a>';
    });
    if (o.perch) html += '<i class="dx-perch" style="left:' + (PERCH[0] / W * 100).toFixed(2) + '%;top:' + (PERCH[1] / H * 100).toFixed(2) + '%"><svg class="dx-yz2d" viewBox="0 0 120 120" aria-hidden="true"><use href="#yz2d"/></svg></i>'; // 秧仔站在右下的河岸上，看著河（不踩到站）
    box.insertAdjacentHTML('beforeend', html);
    return { at: at };
  }

  /* 小鎖頭與河川書冊微縮河道（多河分冊預告用，全內嵌 SVG） */
  function lock(cls) {
    return '<svg class="dx-lock' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
      + '<path fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>'
      + '<rect x="5" y="10.5" width="14" height="10" rx="2.6" fill="none" stroke="currentColor" stroke-width="2.1"/>'
      + '<circle cx="12" cy="15.2" r="1.4" fill="currentColor"/></svg>';
  }
  var PATHS = [
    'M128 8C104 20 116 42 86 52 56 62 42 48 22 68 12 78 10 86 6 92',
    'M14 10C44 16 40 44 74 48 106 52 96 76 130 88',
    'M124 12C88 18 96 50 62 56 32 62 44 82 14 90',
    'M118 8C108 32 76 28 66 50 56 72 28 68 12 90',
    'M20 12C56 26 42 54 78 60 102 64 114 78 126 90'
  ];
  function bookArt(seed) {
    var h = 0, s = String(seed || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    var d = PATHS[Math.abs(h) % PATHS.length];
    return '<svg class="dx-bk-svg" viewBox="0 0 140 96" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">'
      + '<path class="dx-bk-bank" d="' + d + '"/><path class="dx-bk-water" d="' + d + '"/><path class="dx-bk-flow" d="' + d + '"/></svg>';
  }

  window.RiverEyeDexArt = { silOf: silOf, sil: sil, stamp: stamp, seal: seal, medal: medal, route: route, lock: lock, bookArt: bookArt, tilt: tilt, defs: defs, KEYS: Object.keys(SIL) };
})();
