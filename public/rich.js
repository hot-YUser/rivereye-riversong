/* rich.js：河川故事與公告共用的文件渲染（window.RiverEyeRich）。文件是後台編輯器（ProseMirror）的 JSON，
 * 伺服器存檔前已經白名單驗證過（rich.go）；這裡再跳脫一次、連結再檢查一次，只認得規格裡的區塊與文字格式。
 * blocks(區塊陣列, ctx) 回傳 HTML；註腳在 ctx.notes 依出現順序編號（同一個出處同一號），notes(ctx) 給文末的出處清單。
 * bind(root) 接上互動：今昔對比的卷簾、滑動相簿、點相片放大翻頁、影片點了才載入（youtube-nocookie，不點不連 Google）、註腳跳到出處。 */
(function () {
  'use strict';
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* 連結只收 https 或站內路徑（伺服器已擋，這裡再擋一次）。 */
  function href(u) {
    u = String(u || '');
    if (/^\/(?!\/)/.test(u) && !/[\\\s]/.test(u)) return u;
    return /^https:\/\/[^\s"'<>`\\]+$/i.test(u) ? u : '';
  }
  function mediaSrc(u) { return /^\/api\/media\/[0-9a-f]{64}$/.test(String(u || '')) ? u : ''; }

  function ctx(opts) {
    opts = opts || {};
    return { notes: [], keys: {}, preview: !!opts.preview, river: opts.river || '', basin: opts.basin || '', photos: 0 };
  }

  /* ---------- 文字 ---------- */
  var MARKS = {
    strong: ['<strong>', '</strong>'], em: ['<em>', '</em>'], underline: ['<u>', '</u>'], strike: ['<s>', '</s>'],
  };
  var ORDER = ['link', 'color', 'mark', 'strong', 'em', 'underline', 'strike']; // 外層到內層
  function text(n) {
    var h = esc(n.text), marks = (n.marks || []).slice().sort(function (a, b) { return ORDER.indexOf(b.type) - ORDER.indexOf(a.type); });
    marks.forEach(function (m) {
      var a = m.attrs || {};
      if (MARKS[m.type]) h = MARKS[m.type][0] + h + MARKS[m.type][1];
      else if (m.type === 'mark' && /^(yellow|green|blue|pink)$/.test(a.color)) h = '<mark class="mk-' + a.color + '">' + h + '</mark>';
      else if (m.type === 'color' && /^(red|orange|green|blue|gray)$/.test(a.color)) h = '<span class="tc-' + a.color + '">' + h + '</span>';
      else if (m.type === 'link') {
        var u = href(a.href);
        if (u) h = '<a href="' + esc(u) + '"' + (u.charAt(0) === '/' ? '' : ' target="_blank" rel="noopener"') + '>' + h + '</a>';
      }
    });
    return h;
  }
  function note(c, a) {
    var key = (a.u || '') + '\n' + (a.t || '');
    if (!c.keys[key]) { c.notes.push({ t: a.t || '', u: href(a.u) }); c.keys[key] = c.notes.length; }
    var n = c.keys[key];
    return '<sup class="r-fn"><button type="button" data-fn="' + n + '" aria-label="出處 ' + n + '：' + esc(a.t) + '">[' + n + ']</button></sup>';
  }
  function inline(list, c) {
    return (list || []).map(function (n) {
      if (n.type === 'text') return text(n);
      if (n.type === 'hard_break') return '<br>';
      if (n.type === 'footnote') return note(c, n.attrs || {});
      return '';
    }).join('');
  }
  function plain(n) {
    if (!n) return '';
    if (n.type === 'text') return n.text || '';
    return (n.content || []).map(plain).join('');
  }

  /* ---------- 相片 ---------- */
  // srcset：伺服器給 ?w=640、?w=1280 的縮小版（原圖比較小就回原圖）；寬高寫上去，載入前就預留比例。
  function img(im, sizes, attrs) {
    var s = mediaSrc(im && im.src);
    if (!s) return '';
    var w = +im.w || 0, h = +im.h || 0, set = [];
    [640, 1280].forEach(function (x) { if (!w || w > x) set.push(s + '?w=' + x + ' ' + x + 'w'); });
    set.push(s + ' ' + (w || 2560) + 'w');
    var fx = Math.round((im.fx == null ? 0.5 : +im.fx) * 100), fy = Math.round((im.fy == null ? 0.5 : +im.fy) * 100);
    return '<img src="' + esc(set.length > 1 ? s + '?w=1280' : s) + '" srcset="' + esc(set.join(', ')) + '" sizes="' + esc(sizes || '100vw') + '"'
      + (w && h ? ' width="' + w + '" height="' + h + '"' : '') + ' alt="' + esc(im.alt || '') + '" loading="lazy" decoding="async"'
      + (fx !== 50 || fy !== 50 ? ' style="object-position:' + fx + '% ' + fy + '%"' : '') + ' data-z' + (attrs || '') + '>';
  }
  function credit(im) {
    if (!im) return '';
    var parts = [];
    if (im.by) parts.push(esc(im.by));
    if (im.lic) parts.push(esc(im.lic));
    var u = href(im.link);
    if (u) parts.push('<a href="' + esc(u) + '" target="_blank" rel="noopener">原圖</a>');
    return parts.length ? '<small class="r-credit">' + parts.join('・') + '</small>' : '';
  }
  function credits(list) { // 多張相片：拍攝者不重複列出
    var seen = {}, out = [];
    list.forEach(function (im) {
      var k = (im.by || '') + '|' + (im.lic || '');
      if ((im.by || im.lic) && !seen[k]) { seen[k] = true; out.push(esc([im.by, im.lic].filter(Boolean).join('・'))); }
    });
    return out.length ? '<small class="r-credit">相片：' + out.join('；') + '</small>' : '';
  }
  function caption(cap, cred) {
    return cap || cred ? '<figcaption>' + esc(cap || '') + (cred || '') + '</figcaption>' : '';
  }
  var SIZES = { column: '(min-width: 960px) 680px, 100vw', wide: '(min-width: 960px) 1000px, 100vw', full: '100vw', left: '(min-width: 960px) 300px, 45vw', right: '(min-width: 960px) 300px, 45vw' };

  /* ---------- 區塊 ---------- */
  function hid(n, c) { return c.preview && n.attrs && n.attrs.hidden ? ' is-hidden' : ''; }
  function block(n, c) {
    var a = n.attrs || {}, h = hid(n, c), kids = function () { return blocks(n.content, c); };
    if (a.hidden && !c.preview) return '';
    switch (n.type) {
      case 'paragraph': {
        var body = inline(n.content, c);
        if (!body) return c.preview && h ? '<p class="r-p is-empty' + h + '"></p>' : '';
        return '<p class="r-p' + (a.align === 'center' ? ' is-center' : '') + h + '">' + body + '</p>';
      }
      case 'heading': {
        var tag = a.level === 3 ? 'h4' : 'h3', hb = inline(n.content, c);
        return hb ? '<' + tag + ' class="r-h' + (a.align === 'center' ? ' is-center' : '') + h + '">' + hb + '</' + tag + '>' : '';
      }
      case 'bullet_list': return '<ul class="r-list' + h + '">' + kids() + '</ul>';
      case 'ordered_list': return '<ol class="r-list' + h + '"' + (a.order > 1 ? ' start="' + (+a.order) + '"' : '') + '>' + kids() + '</ol>';
      case 'list_item': return '<li>' + kids() + '</li>';
      case 'quote': return '<blockquote class="story-quote' + h + '">' + kids() + (a.who ? '<cite>' + esc(a.who) + '</cite>' : '') + '</blockquote>';
      case 'photo': {
        var size = /^(column|wide|full|left|right)$/.test(a.size) ? a.size : 'column';
        var wrap = size === 'left' || size === 'right' ? ' is-wrap-' + (/^(s|m|l)$/.test(a.wrap) ? a.wrap : 'm') : '';
        return '<figure class="r-photo is-' + size + wrap + h + '">' + img(a.img, SIZES[size]) + caption(a.img && a.img.cap, credit(a.img)) + '</figure>';
      }
      case 'gallery': {
        var items = a.items || [], kind = /^(pair|trio|mosaic|slide)$/.test(a.kind) ? a.kind : 'pair', gs = /^(column|wide|full)$/.test(a.size) ? a.size : 'column';
        var per = kind === 'pair' ? '50vw' : kind === 'trio' ? '34vw' : '70vw';
        if (kind === 'slide') {
          return '<figure class="r-gallery is-slide is-' + gs + h + '" data-gallery><div class="r-track">' + items.map(function (im) {
            return '<div class="r-slide">' + img(im, SIZES[gs]) + (im.cap ? '<span class="r-slide-cap">' + esc(im.cap) + '</span>' : '') + '</div>';
          }).join('') + '</div><div class="r-slide-bar"><button type="button" class="r-slide-go" data-go="-1" aria-label="上一張"><span class="i i-back"></span></button>'
            + '<span class="r-count">1 / ' + items.length + '</span><button type="button" class="r-slide-go" data-go="1" aria-label="下一張"><span class="i i-chevron"></span></button></div>'
            + caption(a.cap, credits(items)) + '</figure>';
        }
        var tail = kind === 'mosaic' && items.length > 3 ? ' is-tail-' + ((items.length - 3) % 3) : ''; // 拼貼格：最後一列補滿
        return '<figure class="r-gallery is-' + kind + ' is-' + gs + h + '" data-gallery><div class="r-grid' + tail + '" data-n="' + items.length + '">'
          + items.map(function (im) { return img(im, per); }).join('') + '</div>' + caption(a.cap, credits(items)) + '</figure>';
      }
      case 'compare': {
        var la = (a.labels || [])[0] || '', lb = (a.labels || [])[1] || '', A = a.a || {}, B = a.b || {}, cs = /^(column|wide|full)$/.test(a.size) ? a.size : 'column';
        var ratio = A.w && A.h ? ' style="aspect-ratio:' + (+A.w) + ' / ' + (+A.h) + '"' : '';
        return '<figure class="r-compare is-' + cs + h + '" data-compare><div class="r-cmp"' + ratio + '>' + img(A, SIZES[cs], ' class="r-cmp-a"') + img(B, SIZES[cs], ' class="r-cmp-b"')
          + (la ? '<span class="r-cmp-label is-a">' + esc(la) + '</span>' : '') + (lb ? '<span class="r-cmp-label is-b">' + esc(lb) + '</span>' : '')
          + '<span class="r-cmp-line" aria-hidden="true"></span><button type="button" class="r-cmp-handle" role="slider" aria-label="拖曳比較' + esc(la && lb ? '：' + la + '與' + lb : '') + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"></button></div>'
          + caption(a.cap, credits([A, B])) + '</figure>';
      }
      case 'overlay':
        return '<figure class="r-overlay is-' + (/^(top|middle|bottom)$/.test(a.pos) ? a.pos : 'bottom') + h + '">' + img(a.img, '100vw')
          + '<div class="r-overlay-text">' + kids() + '</div>' + credit(a.img) + '</figure>';
      case 'side':
        return '<div class="r-side is-' + (a.side === 'right' ? 'right' : 'left') + h + '"><figure class="r-side-fig">' + img(a.img, '(min-width: 960px) 340px, 100vw')
          + caption(a.img && a.img.cap, credit(a.img)) + '</figure><div class="r-side-text">' + kids() + '</div></div>';
      case 'timeline': return '<ol class="r-timeline' + h + '">' + kids() + '</ol>';
      case 'moment': return '<li><b class="r-when">' + esc(a.when) + '</b><div>' + kids() + '</div></li>';
      case 'stats': {
        var src = a.src && (a.src.t || a.src.u) ? '<p class="r-stat-src">資料來源：' + link(a.src) + '</p>' : '';
        return '<div class="r-stats' + h + '"><div class="r-stat-row" data-n="' + (a.items || []).length + '">' + (a.items || []).map(function (x) {
          return '<div class="r-stat"><b>' + esc(x.v) + (x.unit ? '<small>' + esc(x.unit) + '</small>' : '') + '</b><span>' + esc(x.label) + '</span></div>';
        }).join('') + '</div>' + src + '</div>';
      }
      case 'divider':
        return a.kind === 'space' ? '<div class="r-space' + h + '" aria-hidden="true"></div>' : '<hr class="r-hr' + (a.kind === 'dots' ? ' is-dots' : '') + h + '">';
      case 'video':
        if (!/^[A-Za-z0-9_-]{11}$/.test(a.yt || '')) return '';
        return '<figure class="r-video' + h + '"><button type="button" class="r-video-play" data-yt="' + esc(a.yt) + '" data-start="' + (+a.start || 0) + '">'
          + '<span class="r-video-btn"><span class="i i-play"></span></span><span class="r-video-note">播放 YouTube 影片</span></button>' + caption(a.cap, '') + '</figure>';
      case 'chart': return chart(a, h);
      case 'rphoto': return rphoto(a, h);
      case 'live': return '<div class="story-live' + h + '" data-live="' + esc(a.part) + '"><span class="skel"></span><span class="skel skel--w60"></span></div>';
      case 'ask':
        return '<div class="story-ask' + h + '">' + (a.q || []).map(function (q) {
          return '<button type="button" class="chip-btn" data-ask="' + esc(q) + '"><span class="i i-spark"></span>' + esc(q) + '</button>';
        }).join('') + '</div>';
      case 'act': // 去記錄、分享；有河川標籤再加導覽、問這條河、河川名片
        return '<div class="story-acts' + h + '"><a class="btn btn--primary" href="/report"><span class="i i-record"></span>去記錄</a>'
          + (c.river ? '<button type="button" class="btn btn--secondary" data-st="tour"><span class="i i-route"></span>導覽' + esc(c.river) + '</button>'
            + '<button type="button" class="btn btn--secondary" data-st="ask"><span class="i i-spark"></span>問這條河</button>'
            + '<a class="btn btn--secondary" href="/river/' + encodeURIComponent(c.river) + (c.basin ? '?basin=' + encodeURIComponent(c.basin) : '') + '"><span class="i i-river"></span>河川名片</a>' : '')
          + '<button type="button" class="btn btn--secondary" data-st="share" aria-label="分享"><span class="i i-share"></span></button></div>';
    }
    return '';
  }
  function blocks(list, c) { return (list || []).map(function (n) { return block(n, c); }).join(''); }
  function link(x) {
    var u = href(x.u);
    return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(x.t || u) + '</a>' : esc(x.t);
  }
  /* 統計圖：長條，數值寫在條上。 */
  /* 折線圖（kind: line，隨時間的變化）：每個點標數字，底下標名稱 */
  function lineChart(c, h) {
    var rows = c.rows || [], w = 320, ht = 150, pad = 18, n = rows.length;
    var vals = rows.map(function (r) { return +r[1] || 0; }), max = Math.max.apply(null, vals.concat(1)), minv = Math.min.apply(null, vals.concat(0));
    var x = function (i) { return n < 2 ? w / 2 : pad + i * (w - pad * 2) / (n - 1); };
    var y = function (v) { return 26 + (ht - 56) * (1 - (v - minv) / ((max - minv) || 1)); };
    var pts = vals.map(function (v, i) { return x(i).toFixed(1) + ',' + y(v).toFixed(1); }).join(' ');
    var svg = '<svg class="r-line" viewBox="0 0 ' + w + ' ' + ht + '" role="img" aria-label="' + esc(c.title || '') + '"><polyline points="' + pts + '"></polyline>'
      + vals.map(function (v, i) {
        return '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(v).toFixed(1) + '" r="3.5"></circle><text class="r-line-v" x="' + x(i).toFixed(1) + '" y="' + (y(v) - 8).toFixed(1) + '">' + esc(Number(v).toLocaleString()) + '</text>'
          + '<text class="r-line-x" x="' + x(i).toFixed(1) + '" y="' + (ht - 4) + '">' + esc(rows[i][0]) + '</text>';
      }).join('') + '</svg>';
    return '<figure class="story-chart is-line' + (h || '') + '">' + (c.title ? '<figcaption>' + esc(c.title) + (c.unit ? '（' + esc(c.unit) + '）' : '') + '</figcaption>' : '') + svg
      + (c.src && (c.src.t || c.src.u) ? '<small class="r-credit">資料來源：' + link(c.src) + '</small>' : '') + '</figure>';
  }
  /* 公開回報的相片（每週河川）：縮圖，點了開那則回報 */
  function rphoto(a, h) {
    return '<div class="r-rphoto' + (h || '') + '">' + (a.items || []).map(function (it) {
      var id = encodeURIComponent(it.id);
      return '<a href="/r/' + id + '"><img src="/api/reports/' + id + '/thumb" alt="' + esc(it.t) + '" loading="lazy"><span>' + esc(it.t) + '</span></a>';
    }).join('') + '</div>';
  }
  function chart(c, h) {
    if (c.kind === 'line') return lineChart(c, h);
    var rows = c.rows || [], max = Math.max.apply(null, rows.map(function (r) { return +r[1] || 0; }).concat(1)), w = 320, bh = 22, gap = 10;
    var svg = '<svg viewBox="0 0 ' + w + ' ' + Math.max(1, rows.length * (bh + gap)) + '" role="img" aria-label="' + esc(c.title || '') + '">' + rows.map(function (r, i) {
      var y = i * (bh + gap), bw = Math.max(2, Math.round((w - 120) * (+r[1] || 0) / max));
      return '<text x="0" y="' + (y + 15) + '">' + esc(r[0]) + '</text><rect x="64" y="' + y + '" width="' + bw + '" height="' + bh + '" rx="5"></rect>'
        + '<text x="' + (70 + bw) + '" y="' + (y + 15) + '">' + esc(Number(r[1]).toLocaleString()) + (c.unit ? ' ' + esc(c.unit) : '') + '</text>';
    }).join('') + '</svg>';
    return '<figure class="story-chart' + (h || '') + '">' + (c.title ? '<figcaption>' + esc(c.title) + '</figcaption>' : '') + svg
      + (c.src && (c.src.t || c.src.u) ? '<small class="r-credit">資料來源：' + link(c.src) + '</small>' : '') + '</figure>';
  }
  function notes(c) {
    return c.notes.length ? '<ol class="r-notes">' + c.notes.map(function (x, i) { return '<li data-note="' + (i + 1) + '">' + link(x) + '</li>'; }).join('') + '</ol>' : '';
  }

  /* ---------- 互動 ---------- */
  function bind(root) {
    if (!root || root.__rich) return;
    root.__rich = true;
    root.addEventListener('click', function (event) {
      var t = event.target;
      var fn = t.closest('[data-fn]');
      if (fn) { footnote(root, fn.getAttribute('data-fn')); return; }
      var play = t.closest('.r-video-play');
      if (play) { video(play); return; }
      var go = t.closest('.r-slide-go');
      if (go) { var track = go.closest('[data-gallery]').querySelector('.r-track'); track.scrollBy({ left: +go.getAttribute('data-go') * track.clientWidth, behavior: 'smooth' }); return; }
      var cmp = t.closest('.r-cmp');
      if (cmp && !t.closest('.r-cmp-handle')) { if (!cmp.__dragged) slide(cmp, event.clientX); return; }
      var z = t.closest('img[data-z]');
      if (z && !t.closest('a')) open(z);
    });
    root.addEventListener('scroll', function (event) { // 滑動相簿：第幾張
      var track = event.target;
      if (!track.classList || !track.classList.contains('r-track')) return;
      var i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth)), n = track.children.length;
      var count = track.parentNode.querySelector('.r-count');
      if (count) count.textContent = Math.min(n, i + 1) + ' / ' + n;
    }, true);
    root.addEventListener('pointerdown', function (event) {
      var handle = event.target.closest('.r-cmp-handle');
      if (!handle) return;
      var cmp = handle.closest('.r-cmp');
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      var move = function (e) { cmp.__dragged = true; slide(cmp, e.clientX); };
      var up = function () {
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
        setTimeout(function () { cmp.__dragged = false; }, 0); // 拖曳結束後的那一下 click 不算點畫面
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    root.addEventListener('keydown', function (event) {
      var handle = event.target.closest && event.target.closest('.r-cmp-handle');
      if (!handle || !/^(ArrowLeft|ArrowRight|Home|End)$/.test(event.key)) return;
      event.preventDefault();
      var cmp = handle.closest('.r-cmp'), x = parseFloat(cmp.style.getPropertyValue('--x')) || 50;
      x = event.key === 'Home' ? 0 : event.key === 'End' ? 100 : x + (event.key === 'ArrowLeft' ? -5 : 5);
      set(cmp, x);
    });
  }
  function slide(cmp, clientX) {
    var r = cmp.getBoundingClientRect();
    set(cmp, (clientX - r.left) / Math.max(1, r.width) * 100);
  }
  function set(cmp, x) {
    x = Math.max(0, Math.min(100, x));
    cmp.style.setProperty('--x', x + '%');
    var handle = cmp.querySelector('.r-cmp-handle');
    if (handle) handle.setAttribute('aria-valuenow', String(Math.round(x)));
  }
  function video(btn) {
    var id = btn.getAttribute('data-yt'), start = +btn.getAttribute('data-start') || 0;
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return;
    var frame = document.createElement('iframe');
    frame.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0' + (start ? '&start=' + start : '');
    frame.title = 'YouTube 影片';
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.setAttribute('allowfullscreen', '');
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    frame.className = 'r-video-frame';
    btn.replaceWith(frame);
  }
  function footnote(root, n) {
    var li = root.querySelector('[data-note="' + n + '"]') || document.querySelector('[data-note="' + n + '"]');
    if (!li) return;
    li.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    li.classList.remove('is-flash');
    void li.offsetWidth;
    li.classList.add('is-flash');
  }

  /* 放大：同一組（相簿、對比）的相片可以左右翻；返回鍵先關。 */
  var LB = null;
  function open(z) {
    var group = z.closest('[data-gallery], [data-compare]'), list = group ? [].slice.call(group.querySelectorAll('img[data-z]')) : [z];
    var at = Math.max(0, list.indexOf(z));
    if (!LB) {
      LB = document.createElement('dialog');
      LB.className = 'r-lb';
      LB.setAttribute('aria-label', '相片');
      LB.innerHTML = '<figure><img alt=""><figcaption></figcaption></figure><span class="r-lb-count"></span>'
        + '<button type="button" class="r-lb-go" data-go="-1" aria-label="上一張"><span class="i i-back"></span></button>'
        + '<button type="button" class="r-lb-go" data-go="1" aria-label="下一張"><span class="i i-chevron"></span></button>'
        + '<button type="button" class="r-lb-close" aria-label="關閉"><span class="i i-x"></span></button>';
      document.body.appendChild(LB);
      LB.addEventListener('click', function (event) {
        var go = event.target.closest('.r-lb-go');
        if (go) { show(LB.at + +go.getAttribute('data-go')); return; }
        if (event.target.closest('.r-lb-close') || event.target === LB) close();
      });
      LB.addEventListener('keydown', function (event) {
        if (event.key === 'ArrowLeft') show(LB.at - 1);
        else if (event.key === 'ArrowRight') show(LB.at + 1);
      });
      LB.addEventListener('cancel', function (event) { event.preventDefault(); close(); });
      var x0 = null;
      LB.addEventListener('pointerdown', function (event) { x0 = event.clientX; });
      LB.addEventListener('pointerup', function (event) {
        if (x0 == null) return;
        var dx = event.clientX - x0;
        x0 = null;
        if (Math.abs(dx) > 50) show(LB.at + (dx < 0 ? 1 : -1));
      });
    }
    LB.list = list;
    show(at);
    if (!LB.open) {
      LB.showModal();
      history.pushState(Object.assign({}, history.state || {}, { rlb: 1 }), '');
    }
  }
  function show(i) {
    var list = LB.list, n = list.length;
    LB.at = (i + n) % n;
    var z = list[LB.at], im = LB.querySelector('img'), fig = z.closest('figure, .r-slide');
    im.src = z.currentSrc || z.src;
    im.alt = z.alt;
    var src = z.getAttribute('src').replace(/\?w=\d+$/, '');
    if (src !== im.src) { var full = new Image(); full.onload = function () { if (LB.list[LB.at] === z) im.src = src; }; full.src = src; }
    var cap = z.closest('.r-slide') && z.closest('.r-slide').querySelector('.r-slide-cap');
    LB.querySelector('figcaption').innerHTML = cap ? esc(cap.textContent) : (fig && fig.querySelector('figcaption') ? fig.querySelector('figcaption').innerHTML : esc(z.alt));
    LB.querySelector('.r-lb-count').textContent = n > 1 ? LB.at + 1 + ' / ' + n : '';
    LB.querySelectorAll('.r-lb-go').forEach(function (b) { b.hidden = n < 2; });
  }
  function close() {
    if (!LB || !LB.open) return;
    LB.close();
    if (history.state && history.state.rlb) history.back();
  }
  /* app.js 的返回鍵處理先問這裡：放大的相片開著就先關它。 */
  function back() {
    if (LB && LB.open && !(history.state && history.state.rlb)) { LB.close(); return true; }
    return false;
  }

  window.RiverEyeRich = { ctx: ctx, blocks: blocks, inline: inline, plain: plain, img: img, credit: credit, notes: notes, bind: bind, back: back, href: href, esc: esc };
})();
