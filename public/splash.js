/* splash.js：開場動畫的時間軸（版面在 styles.css 的「開場動畫」，播不播由 index.html <head> 的行內腳本決定）。
 * 四幕：聽（聲波跳動、「記錄這一刻」，聲波一收像按下快門）→ 時間（今年的年份捲到十年後、「留給十年後的自己」）
 * → 聽見河唱（文字衝過鏡頭，標誌從深處出來、一筆一筆組好）→ 落地（方塊飛進頂列成為標誌，名稱變成首頁主視覺的標題，
 * 主視覺從河的位置展開，分頁列與內容依序進場）。
 * 速度優先：內容在底下照常載入；點一下、按鍵、滾動都略過（標誌還沒出來就直接淡出），點的那一點是散開的圓心；落地一開始就能操作。
 * 安裝成 App 時先接住瀏覽器的啟動畫面（Chrome、Edge；同樣的底色與圖示），圖示收進聲波的中心再開始。
 * 這支沒開始，CSS 1.5 秒收掉；開始時已經過了 1.4 秒就不播。
 * 新版在開場期間裝好時，落地前換成新版頁面（splash-resume），從同一個畫面接著落地。 */
(function () {
  'use strict';
  var root = document.documentElement, el = document.getElementById('splash');
  if (!el) return;
  var bail = el.getAnimations && el.getAnimations()[0];
  if (!root.classList.contains('has-splash') || (bail && bail.currentTime > 1400)) { done(); return; }
  el.classList.add('is-armed');
  var M = window.RiverEyeMotion, EXPO = M.E.out, POP = M.E.pop, EASE = M.E.move, OUT = 'cubic-bezier(.2, .7, .3, 1)';
  var B = 1780, LAND = 2540; // 標誌出場與落地的時間（毫秒，從開始算）
  var RISE = M.RISE, calm = M.calm();
  if (calm) root.classList.remove('splash-hand');
  var hand = root.classList.contains('splash-hand') ? el.querySelector('.sp-hand') : null, lead = hand ? 240 : 0; // lead：WebAPK 收圖示的時間，前三幕與標誌都往後挪
  var say = el.querySelector('.splash-say'), tile = el.querySelector('.splash-tile'), name = el.querySelector('.splash-name'), hint = el.querySelector('.splash-skip');
  var built = [], logo = [], own = [], landed = false, timer = 0, entrance; // built：前三幕的文字與聲波；logo：標誌與名稱
  var swapping = false; // 正在換成新版（arrive）：這一下不接受略過
  if (root.classList.contains('splash-resume')) { requestAnimationFrame(function () { land(); }); return; } // 換版接續：第一格就是標誌組好的畫面，接著落地

  // 第一格畫面出來後才開始（只有底色的那一格），慢的裝置也看得到聲波從頭跳起；背景分頁看得到才開始。
  if (document.hidden) document.addEventListener('visibilitychange', function wake() { if (document.hidden) return; document.removeEventListener('visibilitychange', wake); next(); });
  else next();

  function next() { requestAnimationFrame(function () { requestAnimationFrame(start); }); }

  function start() {
    el.classList.add('is-run');
    scene();
    if (calm) built.concat(logo).forEach(function (a) { a.finish(); });
    timer = setTimeout(arrive, calm ? 900 : LAND + lead);
    el.addEventListener('pointerdown', skip);
    addEventListener('keydown', skip);
    addEventListener('wheel', skip, { passive: true });
  }

  // 點擊、滾輪有位置：從那一點散開；按鍵沒有位置，照常從河的位置展開
  /* 落地前一刻（畫面靜止）：新版已在開場期間裝好並接管（pwa.js）就換過去，新頁面從同一個畫面接著落地；來不及就照常落地，不為新版多等。 */
  function arrive() {
    var fresh = window.RiverEyePWA && RiverEyePWA.fresh(), report = window.RiverEyeReport;
    if (!fresh || location.hash || document.hidden || (report && report.dirty()) || /RiverEyeApp/.test(navigator.userAgent)) { land(); return; } // App 的 WebView 換頁不閃還沒在實機驗過
    try { sessionStorage.setItem('rivereye-splash-resume', String(Date.now())); } catch (e) { land(); return; }
    swapping = true;
    location.replace(location.href);
    timer = setTimeout(function () { swapping = false; land(); }, 1500); // 沒換成就照常落地
  }

  function skip(event) {
    if (swapping) return;
    if (event && event.type === 'pointerdown' && !landed) hold();
    land(true, event && typeof event.clientX === 'number' ? { x: event.clientX, y: event.clientY } : null);
  }

  /* 觸控的 click 在手指放開後才重新判斷目標：開場在這次點擊結束前都接住它，吃掉那一下，不讓它落到底下的按鈕或輸入框。 */
  function hold() {
    el.classList.add('is-held');
    var t = setTimeout(release, 800);
    function release() { clearTimeout(t); el.classList.remove('is-held'); removeEventListener('click', eat, true); }
    function eat(e) { if (e.target === el || el.contains(e.target)) { e.preventDefault(); e.stopPropagation(); release(); } }
    addEventListener('click', eat, true);
    el.addEventListener('pointercancel', release, { once: true });
  }

  function go(node, frames, opt, list) { // motion.js 的 go，加上開場自己的預設、清單與 WebAPK 的延後
    var o = { duration: 500, easing: OUT, fill: 'backwards' };
    for (var k in opt) o[k] = opt[k];
    if (lead && (list === built || list === logo)) o.delay = (o.delay || 0) + lead;
    var a = M.go(node, frames, o);
    if (a && list) list.push(a);
    return a;
  }

  function letters(node) {
    node.innerHTML = Array.from(node.textContent).map(function (c) { return '<span>' + c + '</span>'; }).join('');
    return Array.from(node.children);
  }

  function pop(spans, delay, step, from, list) {
    spans.forEach(function (s, i) { go(s, [{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], { delay: delay + step * i, duration: 440, easing: POP, fill: 'both' }, list); });
  }

  function mask(node, from, to, delay, duration, easing) {
    go(node, [{ webkitMaskPosition: from, maskPosition: from }, { webkitMaskPosition: to, maskPosition: to }], { delay: delay, duration: duration, easing: easing, fill: 'both' }, logo);
  }

  function scene() {
    var lines = el.querySelectorAll('.splash-line'), now = el.querySelector('.splash-wave'), year = el.querySelector('.splash-year');
    go(hint, [{ opacity: 0 }, { opacity: 1 }], { delay: 400, duration: 300, fill: 'both' }, built);

    // 一、聽：聲波從中間往兩邊跳起來，0.9 秒時一起收成一條線（快門），再淡掉
    var n = 23, c = (n - 1) / 2, bars = '';
    for (var i = 0; i < n; i++) bars += '<i></i>';
    now.innerHTML = bars;
    Array.from(now.children).forEach(function (bar, i) {
      var k = Math.abs(i - c) / c, env = .3 + .7 * Math.cos(k * Math.PI / 2), d = Math.round(Math.abs(i - c) * 16);
      var h = function (s) { return { transform: 'scaleY(' + (env * (.25 + .75 * Math.abs(Math.sin(i * 1.7 + s)))).toFixed(3) + ')', easing: 'ease-in-out' }; };
      var f = [h(0), h(1.9), h(3.7), h(5.3), h(7.1)];
      f[4].easing = 'cubic-bezier(.5, 0, 1, 1)';
      go(bar, [{ transform: 'scaleY(.04)', easing: 'cubic-bezier(.2, 1.4, .5, 1)' }].concat(f.map(function (x, j) { x.offset = [.2, .38, .56, .74, .9][j]; return x; }), { transform: 'scaleY(.04)' }),
        { delay: d, duration: 900 - d, easing: 'linear', fill: 'both' }, built);
    });
    go(now, [{ transform: 'none' }, { transform: 'scaleX(1.06)', offset: .4 }, { transform: 'none' }], { delay: 880, duration: 220 }, built);
    go(el.querySelector('.splash-ring'), [{ opacity: .6, transform: 'scale(.15)' }, { opacity: 0, transform: 'scale(2.4)' }], { delay: 880, duration: 560, easing: EXPO, fill: 'none' }, built);
    go(now, [{ opacity: 1 }, { opacity: 0 }], { delay: 980, duration: 200, fill: 'both' }, built);
    pop(letters(lines[0]), 180, 60, 'translateY(60%)', built);

    // WebAPK：系統啟動畫面的那顆圖示收進聲波的中心（聲波從那裡跳起），底色從 manifest 的顏色換成主題的底色
    if (hand) {
      var w = now.getBoundingClientRect(), r = hand.getBoundingClientRect(), css = getComputedStyle(root);
      go(hand, [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: .75 }, { transform: 'translate(' + (w.left + w.width / 2 - r.left - r.width / 2) + 'px, ' + (w.top + w.height / 2 - r.top - r.height / 2) + 'px) scale(.02)', opacity: 0 }],
        { duration: 420, easing: 'cubic-bezier(.6, 0, .8, .3)', fill: 'both' });
      go(el.querySelector('.splash-bg'), [{ backgroundColor: css.getPropertyValue('--launch').trim() }, { backgroundColor: css.getPropertyValue('--bg').trim() }], { duration: 420, easing: 'ease-in-out', fill: 'both' });
      go(now, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 }, built); // 系統畫面沒有那條線：圖示收起來才出現（backwards，之後交給淡出）
    }

    // 二、時間：今年的年份從底下捲上來、數到十年後；換位的數字在個位數經過時才跟著捲
    var y = new Date().getFullYear(), cols = [];
    for (var p = 0; p < String(y + 10).length; p++) {
      var seq = [];
      for (var v = y; v <= y + 10; v++) { var dg = String(v)[p]; if (seq[seq.length - 1] !== dg) seq.push(dg); }
      cols.push(seq);
    }
    year.innerHTML = cols.map(function (s) { return '<span class="sp-col">' + s.map(function (dg) { return '<span>' + dg + '</span>'; }).join('') + '</span>'; }).join('');
    go(year, [{ opacity: 0, transform: 'translateY(30%)' }, { opacity: 1, transform: 'none' }], { delay: 920, duration: 420, easing: EXPO, fill: 'both' }, built);
    var R = 980, RD = 800, roll = 'cubic-bezier(.33, 1, .68, 1)'; // 個位數用 easeOutCubic 連續捲；其他位數在個位數經過進位的那一刻捲一格
    Array.from(year.children).forEach(function (col, p) {
      var steps = cols[p].length - 1, last = p === cols.length - 1;
      if (!steps) return;
      if (last) { go(col, [{ transform: 'none' }, { transform: 'translateY(-' + steps + 'em)' }], { delay: R, duration: RD, easing: roll, fill: 'both' }, built); return; }
      var frames = [{ transform: 'none', offset: 0 }], at = 0;
      for (var v = y + 1; v <= y + 10; v++) {
        if (String(v)[p] === String(v - 1)[p]) continue;
        var t = 1 - Math.cbrt(1 - (v - y - .5) / 10); // easeOutCubic 的反函數：個位數捲到這一格的時刻
        frames.push({ transform: 'translateY(-' + at + 'em)', offset: Math.max(frames[frames.length - 1].offset, t - .04) });
        frames.push({ transform: 'translateY(-' + (++at) + 'em)', offset: Math.min(1, t + .04) });
      }
      frames.push({ transform: 'translateY(-' + at + 'em)', offset: 1 });
      go(col, frames, { delay: R, duration: RD, easing: 'linear', fill: 'both' }, built);
    });
    pop(letters(lines[1]), 1020, 45, 'translateY(60%)', built);

    // 三、聽見河唱：文字衝過鏡頭，標誌從深處出來，部件依序到位
    go(say, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(2.2)' }], { delay: B - 180, duration: 320, easing: 'cubic-bezier(.5, 0, .9, .3)', fill: 'both' }, built);
    entrance = go(tile, [{ opacity: 0, transform: 'scale(.3)' }, { opacity: 1, transform: 'none' }], { delay: B, duration: 520, easing: EXPO, fill: 'both' }, logo);
    var part = function (s) { return el.querySelector(s); };
    mask(part('.sp-river'), '0 100%', '0 0', B + 60, 420, 'cubic-bezier(.45, 0, .3, 1)');
    go(part('.sp-hill'), [{ opacity: 0, transform: 'translateX(-40%)' }, { opacity: 1, transform: 'none' }], { delay: B + 90, duration: 460, easing: EXPO, fill: 'both' }, logo);
    go(part('.sp-hill-r'), [{ opacity: 0, transform: 'translateX(40%)' }, { opacity: 1, transform: 'none' }], { delay: B + 120, duration: 460, easing: EXPO, fill: 'both' }, logo);
    go(part('.sp-mic'), [{ opacity: 0, transform: 'translateY(14%) scale(.35)' }, { opacity: 1, offset: .35 }, { opacity: 1, transform: 'none' }], { delay: B + 200, duration: 440, easing: 'cubic-bezier(.3, 1.5, .6, 1)', fill: 'both' }, logo);
    mask(part('.sp-wave'), '0 0', '100% 0', B + 380, 300, 'ease-out');
    mask(part('.sp-wave-r'), '100% 0', '0 0', B + 380, 300, 'ease-out');
    go(part('.sp-note'), [{ opacity: 0, transform: 'translateY(35%) scale(.3) rotate(-18deg)' }, { opacity: 1, transform: 'none' }], { delay: B + 440, duration: 340, easing: 'cubic-bezier(.3, 1.6, .6, 1)', fill: 'both' }, logo);
    go(part('.sp-note-r'), [{ opacity: 0, transform: 'translateY(35%) scale(.3) rotate(-18deg)' }, { opacity: 1, transform: 'none' }], { delay: B + 490, duration: 340, easing: 'cubic-bezier(.3, 1.6, .6, 1)', fill: 'both' }, logo);
    go(part('.sp-heron'), [{ opacity: 1 }, { opacity: 0 }], { delay: B + 520, duration: 240, easing: 'ease-out', fill: 'both' }, logo);
    pop(letters(name), B + 240, 50, 'translateY(50%)', logo);
    // 秧仔（2D）從標誌後面跳上來，站在右上角；落地時跳進網站，在那裡變成 3D 的秧仔（mascot.js）
    var yz = part('.sp-yz');
    if (yz) go(yz, [{ opacity: 0, transform: 'translateY(60%) scale(.4)' }, { opacity: 1, transform: 'translateY(-14%) scale(1.04)', offset: .6 }, { opacity: 1, transform: 'none' }], { delay: B + 330, duration: 480, easing: OUT, fill: 'both' }, logo);
  }

  function land(skipped, at) {
    if (landed) return;
    landed = true;
    clearTimeout(timer);
    removeEventListener('keydown', skip);
    removeEventListener('wheel', skip);
    var early = skipped === true && entrance && entrance.currentTime < B + lead + 200; // 標誌還沒出來：直接淡出，不讓它跳出來
    var now = { opacity: getComputedStyle(say).opacity, transform: getComputedStyle(say).transform };
    built.forEach(function (a) { if (skipped === true) a.pause(); else a.finish(); }); // 略過：文字與聲波停在當下再淡出，不補完
    logo.forEach(function (a) { a.finish(); });
    el.classList.add('is-land');
    if (hand) hand.style.visibility = 'hidden';
    if (early) el.querySelector('.splash-mark').style.visibility = name.style.visibility = 'hidden';
    go(hint, [{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: 'both' });
    if (skipped === true) go(say, [now, { opacity: 0, transform: now.transform }], { duration: 180, fill: 'both' });
    var brand = document.querySelector('.appbar-brand'), icon = brand && brand.querySelector('img'), label = brand && brand.querySelector('span'), home = document.getElementById('homeView');
    var river = el.querySelector('.sp-river'), from = river.getBoundingClientRect();
    if (calm || (early && !at)) {
      go(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: 'ease-out', fill: 'both' }, own);
      if (!calm) enter(from, home);
    } else if (early) {
      ripple(at);
      enter(from, home, at);
    } else {
      var F = skipped === true ? 440 : 560, title = home && !home.hidden && home.querySelector('.hero-title');
      standIn(el.querySelector('.sp-yz'), home, F); // 要在標誌飛走之前搬出來
      fly(el.querySelector('.splash-mark'), icon && icon.getBoundingClientRect(), 0, icon, F);
      if (title && fly(name, textRect(title.firstChild), 50, title, F, { color: [getComputedStyle(name).color, getComputedStyle(title).color], textShadow: ['none', getComputedStyle(title).textShadow] })) {
        go(title.querySelector('.hero-sub'), RISE, { delay: F + 50 });
        go(label, [{ opacity: 0, transform: 'translateX(-8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: F - 140 });
      } else {
        fly(name, label && label.getBoundingClientRect(), 50, label, F);
      }
      go(tile, [{ boxShadow: getComputedStyle(tile).boxShadow }, { boxShadow: '0 0 0 0 rgba(7, 58, 87, 0)' }], { duration: F, easing: EASE, fill: 'both' });
      go(river, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'linear', fill: 'both' });
      if (at) ripple(at);
      else go(el.querySelector('.splash-bg'), [{ opacity: 1 }, { opacity: 0 }], { duration: 400, easing: 'ease-out', fill: 'both' }, own);
      enter(from, home, at);
    }
    Promise.all(own.map(function (a) { return a.finished; })).then(done, done);
  }

  /* 底色從手指的位置開一個圓洞向外散開（CSS 的 .is-hole 遮罩，半徑是註冊過的 --hole 才能補間）；不能補間的瀏覽器改成淡出。 */
  function ripple(at) {
    var bg = el.querySelector('.splash-bg'), r = Math.hypot(Math.max(at.x, innerWidth - at.x), Math.max(at.y, innerHeight - at.y)) + 24;
    try { CSS.registerProperty({ name: '--hole', syntax: '<length>', inherits: false, initialValue: '0px' }); } catch (e) { if (!e || e.name !== 'InvalidModificationError') r = 0; }
    if (!r) { go(bg, [{ opacity: 1 }, { opacity: 0 }], { duration: 400, easing: 'ease-out', fill: 'both' }, own); return; }
    var box = bg.getBoundingClientRect(); // 底色上下多鋪了一段：圓心換算成它自己的座標
    bg.style.setProperty('--hx', at.x - box.left + 'px');
    bg.style.setProperty('--hy', at.y - box.top + 'px');
    bg.classList.add('is-hole');
    go(bg, [{ '--hole': '0px' }, { '--hole': r + 'px' }], { duration: 620, easing: 'cubic-bezier(.25, .8, .25, 1)', fill: 'both' }, own);
  }

  /* 秧仔跳進網站：搬到 body 的固定層，跳到首頁問問河輸入列的右邊站著，等 mascot.js 的 3D 秧仔在同一個位置接手（.yz-stand）。
   * 不在首頁、關掉了秧仔：跟著開場淡出。3D 一直沒來（沒有 WebGL、出錯）就自己淡掉。 */
  function standIn(yz, home, F) {
    if (!yz) return;
    var ask = home && !home.hidden && !root.classList.contains('yz-off') && document.getElementById('homeAsk'), b = ask && ask.getBoundingClientRect(), a = yz.getBoundingClientRect();
    if (!b || !b.width || b.top > innerHeight - 40 || !a.width || !window.RiverEyeMascot) { go(yz, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'both' }); return; }
    var w = 102, x = b.left + b.width * .84 - w / 2, y = b.top - w * 113 / 120; // 腳踩在輸入列的上緣（2D 的腳在 viewBox 的 113/120）
    document.body.appendChild(yz);
    yz.className = 'sp-yz yz-stand';
    yz.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + w + 'px';
    var dx = a.left - x, dy = a.top - y, k = a.width / w, kf = [];
    for (var i = 0; i <= 12; i++) { var t = i / 12, e = 1 - Math.pow(1 - t, 2); kf.push({ transform: 'translate(' + (dx * (1 - e)).toFixed(1) + 'px,' + (dy * (1 - e) - 70 * Math.sin(Math.PI * t)).toFixed(1) + 'px) scale(' + (k + (1 - k) * e).toFixed(3) + ')' }); }
    yz.animate(kf, { duration: F + 160, easing: 'linear' });
    setTimeout(function () { if (yz.isConnected) yz.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, fill: 'forwards' }).onfinish = function () { yz.remove(); }; }, 6000);
  }

  function done() {
    el.remove();
    root.classList.remove('has-splash', 'splash-hand');
  }

  function textRect(node) {
    var r = document.createRange();
    r.selectNodeContents(node);
    return r.getBoundingClientRect();
  }

  /* 飛到頁面上的本尊（b 是它的位置）：中心對中心、寬度對寬度。extra 是一起變的屬性 {名稱: [起, 迄]}，在前 40% 就變好
   * （名稱經過展開中的主視覺時已經是白字）。本尊在到達前藏著，到的那一刻接手；本尊不在畫面上就淡出。 */
  function fly(node, b, delay, to, F, extra) {
    if (!b || !b.width || b.bottom <= 0 || b.top >= innerHeight) { go(node, [{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: 'both' }, own); return false; }
    var a = node.getBoundingClientRect(), x = b.left + b.width / 2 - a.left - a.width / 2, y = b.top + b.height / 2 - a.top - a.height / 2;
    var k0 = { transform: 'none' }, k1 = { transform: 'translate(' + x + 'px, ' + y + 'px) scale(' + b.width / a.width + ')' }, mid = { offset: .4 };
    for (var k in extra) { k0[k] = extra[k][0]; mid[k] = k1[k] = extra[k][1]; }
    go(node, extra ? [k0, mid, k1] : [k0, k1], { duration: F, delay: delay, easing: EASE, fill: 'both' }, own);
    go(to, [{ opacity: 0 }, { opacity: 0 }], { duration: F + delay });
    return true;
  }

  /* 頁面進場：分頁列從邊上滑進來，安裝提示跟在後面；首頁主視覺從河的位置以圓形展開，裡面的按鈕、下面看得到的區塊依序浮上來；
   * 其他畫面淡入。main 裡有固定定位的地圖與問問河，對 main 只動 opacity。 */
  function enter(river, home, at) {
    var nav = document.getElementById('siteNav');
    if (nav) go(nav, [{ transform: matchMedia('(min-width: 960px)').matches ? 'translateX(-100%)' : 'translateY(100%)' }, { transform: 'none' }], { duration: 480, delay: 140 });
    go(document.querySelector('.install-bar:not([hidden])'), RISE, { delay: 520 });
    if (!home || home.hidden) { go(document.getElementById('main'), [{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: 120 }); return; }
    var hero = home.querySelector('.hero');
    if (at) M.reveal(hero, at, { duration: 640, delay: 40, easing: 'cubic-bezier(.25, .8, .25, 1)' }); // 跟著底色的洞，從手指的位置再漾開一圈
    else M.reveal(hero, { x: river.left + river.width / 2, y: river.top + river.height * .4 }, { r0: river.width * .3, duration: 600, easing: EASE });
    M.stagger(hero.querySelectorAll('.hero-cap, .hero-play, .hero-act'), { delay: 240, step: 60, duration: 500, easing: OUT });
    M.stagger(Array.prototype.filter.call(home.children, function (n) { return n !== hero; }), { delay: 300, step: 60, duration: 500, easing: OUT });
    go(hero.querySelector('[data-listen] .shutter-ring'), [{ boxShadow: '0 0 0 0 rgba(255, 255, 255, .55)' }, { boxShadow: '0 0 0 24px rgba(255, 255, 255, 0)' }], { duration: 520, delay: 420, easing: 'ease-out', fill: 'none' });
  }
})();
