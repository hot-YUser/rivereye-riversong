/* motion.js（window.RiverEyeMotion）：全站共用的動態工具，開場、換頁、彈出視窗、列表與數字都用它（樣式在 styles.css「動態」）。
 * 語言：從哪裡點就從哪裡展開；同一個東西飛過去（縮圖變成大圖）；進場快進急停、小東西回彈、跨畫面 in-out；數字像里程表捲。
 * 只動 transform、opacity、clip-path，不擋操作；要求減少動態時直接是最後的樣子。 */
(function () {
  'use strict';
  var E = { out: 'cubic-bezier(.16, 1, .3, 1)', pop: 'cubic-bezier(.34, 1.56, .64, 1)', move: 'cubic-bezier(.65, 0, .35, 1)', in: 'cubic-bezier(.55, 0, 1, .45)' };
  var T = { fast: 160, base: 280, slow: 480 };
  var RISE = [{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }];
  var mq = matchMedia('(prefers-reduced-motion: reduce)'), keys = new WeakMap(), last = null;

  function calm() { return mq.matches; }

  /* 最後一次點下去的位置與元素：打開的東西從這裡長出來。鍵盤觸發的 click 沒有位置，用元素的中心。 */
  document.addEventListener('pointerdown', function (e) { if (e.isPrimary) last = { x: e.clientX, y: e.clientY, el: e.target, t: Date.now() }; }, { capture: true, passive: true });
  document.addEventListener('click', function (e) {
    if (e.detail || !e.target.getBoundingClientRect) return;
    var r = e.target.getBoundingClientRect();
    last = { x: r.left + r.width / 2, y: r.top + r.height / 2, el: e.target, t: Date.now() };
  }, true);
  function origin(within) { return last && Date.now() - last.t < (within || 1500) ? last : null; }

  /* WAAPI 的薄包裝。opt.key：同一個元素同一個 key 再動一次，先取消上一次（連點、快速切換不疊加）。
   * 減少動態：會停留的（fill forwards／both）直接到最後一格，進場的（backwards）就不畫。 */
  function go(node, frames, opt) {
    if (!node || !node.animate) return null;
    var o = { duration: T.base, easing: E.out, fill: 'backwards' }, key = opt && opt.key, map, k;
    for (k in opt) if (k !== 'key') o[k] = opt[k];
    if (key) {
      map = keys.get(node);
      if (!map) keys.set(node, map = {});
      if (map[key]) map[key].cancel();
    }
    var keep = /both|forwards/.test(o.fill);
    if (calm() && !keep) return null;
    var a = node.animate(frames, o);
    if (key) map[key] = a;
    if (calm()) a.finish();
    return a;
  }

  function box(r) { return r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; }

  /* 從 r（螢幕上的一塊，例如被點的縮圖）長成 node 現在的樣子：中心對中心、等比縮放，多出來的用 clip-path 裁掉，
   * 開頭看起來就是那一塊（像 object-fit: cover）。r0／r1 是開頭與結尾的圓角。 */
  function from(node, r, opt) {
    var b = node && node.getBoundingClientRect();
    if (!b || !box(r) || !b.width) return null;
    var o = opt || {}, s = Math.max(r.width / b.width, r.height / b.height);
    var x = r.left + r.width / 2 - b.left - b.width / 2, y = r.top + r.height / 2 - b.top - b.height / 2;
    var ix = Math.max(0, (b.width - r.width / s) / 2), iy = Math.max(0, (b.height - r.height / s) / 2);
    return go(node, [
      { transform: 'translate(' + x + 'px, ' + y + 'px) scale(' + s + ')', clipPath: 'inset(' + iy + 'px ' + ix + 'px round ' + (o.r0 || 0) / s + 'px)' },
      { transform: 'none', clipPath: 'inset(0px 0px round ' + (o.r1 || 0) + 'px)' }
    ], { duration: o.duration || T.slow, delay: o.delay || 0, easing: o.easing || E.move, key: o.key || 'fly' });
  }

  /* 反過來：node 從現在的樣子縮回 r（關閉時回到被點的那一塊）。停在最後一格，之後由呼叫的人收掉。 */
  function to(node, r, opt) {
    var b = node && node.getBoundingClientRect();
    if (!b || !box(r) || !b.width) return null;
    var o = opt || {}, s = Math.max(r.width / b.width, r.height / b.height);
    var x = r.left + r.width / 2 - b.left - b.width / 2, y = r.top + r.height / 2 - b.top - b.height / 2;
    var ix = Math.max(0, (b.width - r.width / s) / 2), iy = Math.max(0, (b.height - r.height / s) / 2);
    return go(node, [
      { transform: 'none', clipPath: 'inset(0px 0px round ' + (o.r1 || 0) + 'px)' },
      { transform: 'translate(' + x + 'px, ' + y + 'px) scale(' + s + ')', clipPath: 'inset(' + iy + 'px ' + ix + 'px round ' + (o.r0 || 0) / s + 'px)' }
    ], { duration: o.duration || T.base, easing: o.easing || E.move, fill: 'both', key: o.key || 'fly' });
  }

  /* 從螢幕上的一點（at：clientX/Y）以圓形展開到蓋滿 node；unreveal 反過來收回那一點（停在最後一格）。 */
  function circle(node, at) {
    var b = node.getBoundingClientRect(), x = at.x - b.left, y = at.y - b.top;
    return { x: x, y: y, r: Math.hypot(Math.max(x, b.width - x), Math.max(y, b.height - y)) + 2 };
  }
  function reveal(node, at, opt) {
    if (!node || !at) return null;
    var o = opt || {}, c = circle(node, at), p = 'px at ' + c.x + 'px ' + c.y + 'px)';
    return go(node, [{ clipPath: 'circle(' + (o.r0 || 0) + p }, { clipPath: 'circle(' + c.r + p }],
      { duration: o.duration || T.slow, delay: o.delay || 0, easing: o.easing || E.out, key: o.key || 'clip' });
  }
  function unreveal(node, at, opt) {
    if (!node || !at) return null;
    var o = opt || {}, c = circle(node, at), p = 'px at ' + c.x + 'px ' + c.y + 'px)';
    return go(node, [{ clipPath: 'circle(' + c.r + p }, { clipPath: 'circle(' + (o.r0 || 0) + p }],
      { duration: o.duration || T.base, easing: o.easing || E.in, fill: 'both', key: o.key || 'clip' });
  }

  /* 從 r（被點的卡片）的外框展開成整個 node（換到下一層的畫面）：clip-path inset 從那一塊開到全開。 */
  function expand(node, r, opt) {
    var b = node && node.getBoundingClientRect();
    if (!b || !box(r)) return null;
    var o = opt || {}, i = [r.top - b.top, b.right - r.right, b.bottom - r.bottom, r.left - b.left].map(function (v) { return Math.max(0, v) + 'px'; }).join(' ');
    return go(node, [{ clipPath: 'inset(' + i + ' round ' + (o.r0 || 16) + 'px)', opacity: .6 }, { clipPath: 'inset(0px round 0px)', opacity: 1 }],
      { duration: o.duration || T.slow, easing: o.easing || E.out, key: o.key || 'clip' });
  }

  function collapse(node, r, opt) {
    var b = node && node.getBoundingClientRect();
    if (!b || !box(r)) return null;
    var o = opt || {}, i = [r.top - b.top, b.right - r.right, b.bottom - r.bottom, r.left - b.left].map(function (v) { return Math.max(0, v) + 'px'; }).join(' ');
    return go(node, [{ clipPath: 'inset(0px round ' + (o.r1 || 0) + 'px)', opacity: 1 }, { clipPath: 'inset(' + i + ' round ' + (o.r0 || 16) + 'px)', opacity: .4 }],
      { duration: o.duration || T.base, easing: o.easing || E.move, fill: 'both', key: o.key || 'clip' });
  }

  /* 關閉的替身：把 node 現在的樣子複製成一張不能點的固定圖層（連同彈出視窗的暗底），真的 node 由呼叫的人馬上關掉，
   * 頁面立刻能操作；替身再收回 r（被點的那一塊）、收回 at（被點的那一點），都沒有就往下滑走，演完自己移除。 */
  function out(node, how) {
    if (!node || calm()) return;
    var b = node.getBoundingClientRect(), cs = getComputedStyle(node), h = how || {}, g = document.createElement('div'), scrim = null;
    if (!b.width || !b.height) return;
    g.className = node.className;
    g.setAttribute('aria-hidden', 'true');
    g.innerHTML = node.innerHTML;
    g.querySelectorAll('audio, video, iframe, input, textarea, select').forEach(function (x) { x.remove(); });
    ['display', 'gridTemplateRows', 'gridTemplateColumns', 'gap', 'padding', 'background', 'borderRadius', 'color', 'boxShadow'].forEach(function (k) { g.style[k] = cs[k]; });
    g.style.cssText += ';position:fixed;left:' + b.left + 'px;top:' + b.top + 'px;width:' + b.width + 'px;height:' + b.height + 'px;margin:0;max-width:none;max-height:none;z-index:2100;pointer-events:none;overflow:hidden;border:0';
    var modal = false;
    try { modal = node.matches('dialog:modal'); } catch (e) { modal = node.tagName === 'DIALOG' && node.open; }
    if (modal) {
      var bd = getComputedStyle(node, '::backdrop').backgroundColor;
      if (bd && bd !== 'rgba(0, 0, 0, 0)') {
        scrim = document.createElement('div');
        scrim.setAttribute('aria-hidden', 'true');
        scrim.style.cssText = 'position:fixed;inset:0;z-index:2099;pointer-events:none;background:' + bd;
        document.body.appendChild(scrim);
      }
    }
    document.body.appendChild(g);
    g.scrollTop = node.scrollTop;
    var a = h.rect ? collapse(g, h.rect, h) : h.at ? unreveal(g, h.at, h) : go(g, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(56px)', opacity: 0 }], { duration: T.base, easing: E.in, fill: 'both' });
    if (scrim) go(scrim, [{ opacity: 1 }, { opacity: 0 }], { duration: T.base, easing: 'ease-out', fill: 'both' });
    var end = function () { g.remove(); if (scrim) scrim.remove(); };
    if (a) a.finished.then(end, end); else end();
  }

  /* 依序浮上：只動畫面裡看得到的（最多 max 個），畫面外的保持原樣，不為了動畫藏內容。 */
  function stagger(nodes, opt) {
    var o = opt || {}, i = 0, max = o.max || 8, h = innerHeight;
    Array.prototype.forEach.call(nodes || [], function (n) {
      if (i >= max || !n || n.hidden) return;
      var r = n.getBoundingClientRect();
      if (!r.height || r.top > h + 40 || r.bottom < -40) return;
      go(n, o.frames || RISE, { duration: o.duration || T.slow, delay: (o.delay || 0) + (o.step || 40) * i++, easing: o.easing || E.out, key: o.key || 'rise' });
    });
  }

  /* 捲到才浮上（只播一次）：畫面下方的先加 .m-hide（styles.css），進到畫面時拿掉、依進來的順序錯開。
   * 已經在畫面裡的不藏；不支援 IntersectionObserver 或減少動態時什麼都不做。 */
  var io = 'IntersectionObserver' in window && new IntersectionObserver(function (es) {
    var n = 0;
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      e.target.style.transitionDelay = 60 * n++ + 'ms';
      e.target.classList.remove('m-hide');
    });
  }, { rootMargin: '0px 0px -6% 0px' });
  function seen(nodes) {
    if (!io || calm()) return;
    var h = innerHeight;
    Array.prototype.forEach.call(nodes || [], function (n) {
      if (!n || n.classList.contains('m-seen') || n.getBoundingClientRect().top < h) return;
      n.classList.add('m-seen', 'm-hide');
      io.observe(n);
    });
  }

  /* 里程表：node 裡的數字一位一位從 0 捲到該有的數字（右邊的位數先到），結束後換回原本的文字。 */
  function roll(node, opt) {
    var text = node && node.textContent;
    if (!text || calm() || !/\d/.test(text) || node.querySelector('.m-col')) return;
    var o = opt || {}, cols = [];
    node.setAttribute('aria-label', text);
    node.innerHTML = '<span class="m-roll" aria-hidden="true">' + Array.from(text).map(function (c) {
      if (!/\d/.test(c)) return '<span>' + (c === '<' ? '&lt;' : c === '&' ? '&amp;' : c) + '</span>';
      var s = '';
      for (var d = 0; d <= +c; d++) s += '<span>' + d + '</span>';
      return '<span class="m-col">' + s + '</span>';
    }).join('') + '</span>';
    node.querySelectorAll('.m-col').forEach(function (col) { cols.push(col); });
    var n = cols.length, run = [];
    cols.forEach(function (col, i) {
      var steps = col.children.length - 1;
      if (!steps) return;
      var a = go(col, [{ transform: 'none' }, { transform: 'translateY(-' + steps * 1.2 + 'em)' }], // 每格 1.2em（styles.css 的 .m-roll）
        { duration: o.duration || 700, delay: (o.delay || 0) + 50 * (n - 1 - i), easing: 'cubic-bezier(.33, 1, .68, 1)', fill: 'both' });
      if (a) run.push(a.finished);
    });
    Promise.all(run).then(function () { if (node.getAttribute('aria-label') === text) { node.textContent = text; node.removeAttribute('aria-label'); } }, function () {});
  }

  window.RiverEyeMotion = { E: E, T: T, RISE: RISE, calm: calm, origin: origin, go: go, from: from, to: to, reveal: reveal, unreveal: unreveal, expand: expand, collapse: collapse, out: out, stagger: stagger, seen: seen, roll: roll };
})();
