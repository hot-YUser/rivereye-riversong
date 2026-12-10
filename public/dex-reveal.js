/* dex-reveal.js（window.RiverEyeReveal）：圖鑑的揭曉儀式（規則在 docs/agent/collect.md，時間預算在 docs/agent/frontend.md）。
 *   open(items, opts) → Promise(揭曉過的)：一張一張翻開。開場 0–220 ms、預期（搖晃次數＝稀有度，最多 3 次）、220 後翻面、名字浮上、
 *   2100 前後蓋章（咚）。「可能」的是鉛筆章，問「是牠／不是／還不確定」。點卡片跳到結尾；同一台裝置揭曉滿 10 次後預期段縮短。
 *   opts：river、lines（台詞）、replay（再看一次）、fast（預期段縮短，演示的開場用）、flat（不叫 3D 秧仔，演示「秧仔關掉時」用）。
 *   item.gift：見面禮（白腹秧雞，朱紅的見面章，不是物種）。
 *   cheer(news)：集滿小套、拿到紀念章（獎章落下、號角、秧仔一句話，約 1.5 秒，不佔瀏覽紀錄）；cheer(null) 收掉。
 *   演示（dex-tour.js）進行中不佔瀏覽紀錄：返回鍵由演示接手。
 *   sfx(name)：WebAudio 現場合成，沒有音檔；第一次點按之後才建立，主音量 ≤ 0.08，靜音鍵 rivereye-dex-sound。
 * 三種外觀共用同一套時間軸（data-skin：stamp 集章冊＋翻卡、card 發光卡牌、paper 紙本），只換關鍵影格。
 * 只動 transform、opacity、clip-path；狀態用 class 表示（跳過時取消動畫、class 就是最後的樣子），減少動態時改成淡入淡出。 */
(function () {
  'use strict';
  function C() { return window.RiverEyeCollect; }
  function A() { return window.RiverEyeDexArt; }
  function M() { return window.RiverEyeMotion; }
  function esc(v) { return window.RiverEyeApp ? RiverEyeApp.esc(v) : String(v == null ? '' : v); }
  function get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function calm() { var m = M(); return m ? m.calm() : false; }
  function skin() { var s = get('rivereye-dex-skin'); return s === 'card' || s === 'paper' ? s : 'stamp'; }
  function touring() { return Boolean(window.RiverEyeTour && RiverEyeTour.on()); }
  function spd() { return touring() && window.RiverEyeTour.speed ? RiverEyeTour.speed() : 1; }
  function anim(el, frames, opt) {
    var mo = M(), a = mo && el ? mo.go(el, frames, opt) : null;
    if (a && spd() !== 1) a.playbackRate = spd();
    return a;
  }
  function pick(list, o) {
    var t = list && list.length ? list[Math.floor(Math.random() * list.length)] : '';
    return t.replace(/\{(\w+)\}/g, function (_, k) { return o[k] == null ? '' : o[k]; });
  }

  /* ---------- 音效（WebAudio 合成） ---------- */
  var AC = null, master = null, noise = null, armed = false, voices = [];
  ['pointerdown', 'keydown'].forEach(function (t) { addEventListener(t, function () { armed = true; }, { capture: true, passive: true }); });
  function ctx() {
    if (!armed || get('rivereye-dex-sound') === 'off') return null;
    if (!AC) {
      var K = window.AudioContext || window.webkitAudioContext;
      if (!K) return null;
      try { AC = new K(); } catch (_) { return null; }
      master = AC.createGain();
      master.gain.value = 0.08;
      master.connect(AC.destination);
      noise = AC.createBuffer(1, AC.sampleRate, AC.sampleRate);
      var ch = noise.getChannelData(0);
      for (var i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    }
    if (AC.state === 'suspended') AC.resume().catch(function () {});
    return AC;
  }
  function env(g, t, a, peak, d) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); }
  function tone(t, f0, f1, dur, o) {
    o = o || {};
    var osc = AC.createOscillator(), g = AC.createGain();
    osc.type = o.w || 'sine';
    osc.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    env(g, t, o.a || 0.005, o.v || 0.6, dur);
    osc.connect(g); g.connect(master);
    osc.start(t); osc.stop(t + dur + (o.a || 0.005) + 0.05);
    voices.push(osc);
  }
  function hiss(t, dur, o) {
    o = o || {};
    var src = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain();
    src.buffer = noise;
    f.type = o.type || 'bandpass';
    f.frequency.setValueAtTime(o.f0 || 2000, t);
    if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + dur);
    f.Q.value = o.q || 1;
    env(g, t, o.a || 0.01, o.v || 0.4, dur);
    if (o.am) { // 摩擦的顆粒感
      var lfo = AC.createOscillator(), lg = AC.createGain();
      lfo.frequency.value = o.am; lg.gain.value = (o.v || 0.4) * 0.6;
      lfo.connect(lg); lg.connect(g.gain); lfo.start(t); lfo.stop(t + dur + 0.05);
    }
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
    voices.push(src);
  }
  var SFX = {
    pop: function (t) { tone(t, 520, 880, 0.09, { v: 0.5 }); },
    shimmer: function (t, n) { for (var i = 0; i < 6 + (n || 0) * 3; i++) tone(t + i * 0.06, 2400 + Math.random() * 2600, 2400 + Math.random() * 2600, 0.14, { v: 0.16 }); hiss(t, 0.5 + (n || 0) * 0.15, { f0: 6000, f1: 9000, q: 0.7, v: 0.08 }); },
    whoosh: function (t) { hiss(t, 0.24, { f0: 700, f1: 2600, q: 0.8, v: 0.35 }); },
    chime: function (t, big) { tone(t, 1318, 1318, 1.1, { v: 0.45 }); tone(t, 1975, 1975, 0.8, { v: 0.18 }); if (big) { tone(t + 0.16, 1760, 1760, 1.2, { v: 0.4 }); tone(t + 0.16, 2637, 2637, 0.9, { v: 0.16 }); } },
    thump: function (t) { tone(t, 150, 48, 0.22, { v: 0.95 }); hiss(t, 0.05, { type: 'lowpass', f0: 1400, v: 0.5, a: 0.002 }); },
    pencil: function (t) { for (var i = 0; i < 4; i++) hiss(t + i * 0.12, 0.09, { f0: 3200, q: 2, v: 0.3, am: 40 }); },
    erase: function (t) { hiss(t, 0.42, { f0: 1600, f1: 600, q: 1.2, v: 0.4, am: 18 }); },
    pip: function (t) { tone(t, 1200, 1200, 0.06, { v: 0.35 }); tone(t + 0.07, 1600, 1600, 0.07, { v: 0.35 }); },
    lock: function (t) { tone(t, 440, 320, 0.06, { w: 'triangle', v: 0.32 }); tone(t + 0.07, 360, 260, 0.08, { w: 'triangle', v: 0.28 }); },
    fanfare: function (t) { [523, 659, 784, 1047].forEach(function (f, i) { tone(t + i * 0.11, f, f, i === 3 ? 0.55 : 0.12, { w: 'triangle', v: 0.5 }); }); }
  };
  function sfx(name, arg) { var a = ctx(); if (!a || !SFX[name]) return; try { SFX[name](a.currentTime + 0.02, arg); } catch (_) {} }
  function hush() { voices.forEach(function (v) { try { v.stop(); } catch (_) {} }); voices = []; }

  /* ---------- 對話框 ---------- */
  var dlg = null, swallow = false, run = null;
  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'dx-rv';
    dlg.setAttribute('aria-label', '揭曉');
    dlg.innerHTML = '<div class="dx-rv-top"><span class="dx-rv-n" aria-live="polite"></span><button type="button" class="dx-rv-mute" data-rv="mute" aria-label="音效"><span class="i i-speaker" aria-hidden="true"></span></button>'
      + '<button type="button" class="dx-rv-x" data-rv="x" aria-label="關閉"><span class="i i-x" aria-hidden="true"></span></button></div>'
      + '<div class="dx-rv-stage" data-rv="skip"><div class="dx-rv-glow"></div><div class="dx-rv-hold"><div class="dx-rv-card"><div class="dx-rv-flip"><div class="dx-rv-back"></div><div class="dx-rv-front"></div></div>'
      + '<div class="dx-rv-seal" aria-hidden="true"></div><div class="dx-rv-sheen" aria-hidden="true"></div><div class="dx-rv-stampbox"></div></div><i class="dx-rv-perch"></i>'
      + '<div class="dx-rv-yz" hidden><svg viewBox="0 0 120 120" aria-hidden="true"><use href="#yz2d"/></svg><p class="dx-rv-say"></p></div></div></div>'
      + '<div class="dx-rv-ask" hidden><p></p><div><button type="button" class="btn btn--primary" data-rv="yes">是牠</button><button type="button" class="btn btn--secondary" data-rv="no">不是</button><button type="button" class="btn--link" data-rv="later">還不確定</button></div><p class="dx-rv-err" role="status"></p></div>'
      + '<div class="dx-rv-acts"><button type="button" class="btn btn--primary" data-rv="next">下一個</button></div>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) {
      var b = e.target.closest('[data-rv]');
      if (!b || !run) return;
      var k = b.getAttribute('data-rv');
      if (k === 'x') dlg.close();
      else if (k === 'skip') skip();
      else if (k === 'next') next();
      else if (k === 'mute') mute(b);
      else verdict(k, b);
    });
    dlg.addEventListener('close', function () {
      if (history.state && history.state.dxr) { swallow = true; history.back(); }
      end();
    });
  }
  function mute(b) {
    var off = get('rivereye-dex-sound') !== 'off';
    try { localStorage.setItem('rivereye-dex-sound', off ? 'off' : 'on'); } catch (_) {}
    b.classList.toggle('is-off', off);
    if (off) hush(); else sfx('pip');
  }

  function open(items, opts) {
    items = (items || []).filter(Boolean);
    if (!items.length) return Promise.resolve([]);
    if (!dlg) build();
    if (A()) A().defs();
    return new Promise(function (resolve) {
      if (run) { resolve([]); return; }
      run = { items: items, i: 0, o: opts || {}, done: [], resolve: resolve, timers: [], fast: (C().snap().rv || 0) >= 10 || Boolean(opts && opts.fast) };
      dlg.setAttribute('data-skin', skin());
      dlg.classList.toggle('is-tour', touring());
      dlg.style.setProperty('--dx-spd', String(spd()));
      dlg.querySelector('.dx-rv-mute').classList.toggle('is-off', get('rivereye-dex-sound') === 'off');
      items.forEach(photo);
      var mine = run;
      C().content().then(function (kit) { // 小知識、稀有度名稱、台詞（送出後的「拆開」沒有先準備）
        items.forEach(function (it) {
          var f = kit.fun[it.sci];
          if (it.fun === undefined) { it.fun = f ? f[0] : ''; it.funUrl = f ? f[1] : ''; }
          if (!it.rarName) it.rarName = ['', '常見', '少見', '稀有', '珍稀'][it.rar || 0];
        });
        if (run !== mine) return;
        if (!mine.o.lines) mine.o.lines = kit.lines;
        if (mine.phase === 'open' || mine.phase === 'charge') face(mine.items[mine.i]);
      });
      dlg.showModal();
      if (!touring()) history.pushState(Object.assign({}, history.state || {}, { dxr: 1 }), '', location.href);
      sfx('pop');
      play();
    });
  }
  function end() {
    if (!run) return;
    var r = run;
    run = null;
    clear(r);
    hush();
    if (dlg) dlg.style.removeProperty('--dx-spd');
    if (window.RiverEyeMascot && RiverEyeMascot.reveal) RiverEyeMascot.reveal(null);
    r.resolve(r.done);
  }
  function back() {
    if (swallow) { swallow = false; return true; }
    if (dlg && dlg.open && !(history.state && history.state.dxr)) { dlg.close(); return true; }
    return false;
  }
  function clear(r) {
    var x = r || run;
    if (!x) return;
    x.timers.forEach(function (t) { clearTimeout(t.id); });
    x.timers = [];
  }
  function arm(r, t, s) {
    t.at = performance.now();
    t.rate = s;
    t.id = setTimeout(function () {
      var i = r.timers.indexOf(t);
      if (i >= 0) r.timers.splice(i, 1);
      if (run === r) t.f();
    }, Math.max(0, Math.round(t.left / s)));
  }
  function later(ms, f) {
    var r = run, t = { left: ms, at: 0, rate: 1, id: 0, f: f };
    r.timers.push(t);
    arm(r, t, spd());
  }
  function rate(s) {
    s = s > 0 ? s : 1;
    var now = performance.now();
    if (dlg) dlg.style.setProperty('--dx-spd', String(s));
    if (run) {
      run.timers.slice().forEach(function (t) {
        clearTimeout(t.id);
        t.left = Math.max(0, t.left - (now - t.at) * t.rate);
        arm(run, t, s);
      });
      if (dlg && dlg.getAnimations) dlg.getAnimations({ subtree: true }).forEach(function (a) {
        if ('animationName' in a || 'transitionProperty' in a) return;
        if (a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.yz')) return;
        a.playbackRate = s;
      });
    }
    if (cheerJob) {
      clearTimeout(cheerJob.id);
      cheerJob.left = Math.max(0, cheerJob.left - (now - cheerJob.at) * cheerJob.rate);
      cheerJob.at = now;
      cheerJob.rate = s;
      cheerJob.id = setTimeout(cheerJob.fn, Math.max(0, Math.round(cheerJob.left / s)));
      if (cheering && cheering.getAnimations) cheering.getAnimations({ subtree: true }).forEach(function (a) {
        if (!('animationName' in a) && !('transitionProperty' in a)) a.playbackRate = s;
      });
    }
  }

  /* 物種卡的相片（同一張卡片快取一天）：翻面前來得及就用相片，不然用剪影 */
  function photo(it) {
    if (it.img !== undefined) return;
    it.img = null;
    var h = window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {};
    fetch('/api/species/card?sci=' + encodeURIComponent(it.sci), { headers: h }).then(function (r) { return r.ok ? r.json() : null; }).then(function (c) {
      if (!c || !c.photo) return;
      var img = new Image();
      img.onload = function () { it.img = c.photo; if (run && run.items[run.i] === it && !dlg.querySelector('.dx-rv-card').classList.contains('is-front')) face(it); };
      img.src = c.photo.url;
    }).catch(function () {});
  }

  /* ---------- 一張卡 ---------- */
  function face(it) {
    var art = A(), rar = it.solid ? it.rar || 0 : 0, river = it.river || '';
    var pic = it.img ? '<img src="' + esc(it.img.url) + '" alt="' + esc(it.zh || it.sci) + '"><small>' + esc(it.img.by + (it.img.lic && it.img.by.indexOf(it.img.lic) < 0 ? '・' + it.img.lic : '')) + '</small>' : art.sil(it.sil || art.silOf(it.zh, it.group));
    var front = '<div class="dx-rv-pic rar-' + rar + (it.img ? ' has-img' : '') + '">' + pic + '</div><div class="dx-rv-txt"><h2 class="dx-rv-name">' + esc(it.zh || it.sci) + '</h2><p class="dx-rv-sci"><i>' + esc(it.sci) + '</i></p>'
      + '<p class="dx-rv-tags">' + (it.gift ? '<span class="dx-rar is-gift">見面禮</span>' : '') + (rar ? '<span class="dx-rar rar-' + rar + '">' + esc(it.rarName || '') + '</span>' : '') + (it.solid ? '' : '<span class="dx-rar is-pencil">可能</span>') + '<span>' + esc((river ? river + '・' : '') + (it.date || '') + ' ' + (it.period || '')) + '</span></p>'
      + (it.fun ? '<p class="dx-rv-fun">' + esc(it.fun) + (it.funUrl ? ' <a href="' + esc(it.funUrl) + '" target="_blank" rel="noopener">出處</a>' : '') + '</p>' : '') + '</div>';
    dlg.querySelector('.dx-rv-front').innerHTML = front;
  }
  function stampOf(it, pencil) {
    var art = A(), t = C().tp(it.first || Date.now() / 1000);
    if (it.gift) return art.stamp({ sil: 'rail', ink: 'gift', seed: 'gift', top: '秧仔・見面禮', bot: it.date || '', cls: 'is-rv' });
    return art.stamp({ sil: it.sil || art.silOf(it.zh, it.group), ink: 'r' + (it.rar || 0), pencil: pencil, seed: it.sci, top: (it.river ? it.river + '・' : '') + (it.date || ''), bot: (it.period || '') + '・' + ['春', '夏', '秋', '冬'][C().seasonOf(t.m)], cls: 'is-rv' });
  }
  function play() {
    var r = run, it = r.items[r.i], card = dlg.querySelector('.dx-rv-card'), stage = dlg.querySelector('.dx-rv-stage'), art = A(), sk = skin(), mo = M();
    clear();
    hush();
    r.phase = 'open';
    var rar = it.solid ? Math.min(4, it.rar || 1) : 1, big = it.solid && (it.rar || 0) >= 3;
    stage.className = 'dx-rv-stage rar-' + (it.solid ? it.rar || 0 : 0);
    card.className = 'dx-rv-card';
    dlg.querySelector('.dx-rv-n').textContent = r.items.length > 1 ? (r.i + 1) + ' / ' + r.items.length : '';
    dlg.querySelector('.dx-rv-back').innerHTML = '<div class="dx-rv-bk">' + art.sil(it.sil || art.silOf(it.zh, it.group)) + '<b>？</b><small>' + esc(it.river || '') + '</small></div>';
    face(it);
    dlg.querySelector('.dx-rv-stampbox').innerHTML = stampOf(it, !it.solid);
    dlg.querySelector('.dx-rv-ask').hidden = true;
    dlg.querySelector('.dx-rv-err').textContent = '';
    dlg.querySelector('.dx-rv-acts').hidden = true;
    yz(null);
    var ch = r.fast ? 400 : 780 + (big ? 450 : 0), t = { charge: 220, flip: 220 + ch };
    t.mean = t.flip + 450; t.stamp = t.mean + 650; t.end = t.stamp + 350;
    r.t = t;
    // 開場
    card.classList.add('is-open');
    if (mo) {
      if (sk === 'card') anim(card, [{ transform: 'translateY(-70vh) rotate(-10deg)' }, { transform: 'translateY(10px) rotate(2deg)', offset: 0.8 }, { transform: 'none' }], { duration: 420, easing: mo.E.out, key: 'in' });
      else if (sk === 'paper') anim(card, [{ transform: 'scaleY(.12)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: mo.E.out, key: 'in' });
      else anim(card, [{ transform: 'scale(.9)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: mo.E.pop, key: 'in' });
    }
    // 預期：搖晃（次數＝稀有度）、光暈、閃光音
    later(t.charge, function () {
      r.phase = 'charge';
      stage.classList.add('is-charge');
      sfx('shimmer', big ? 2 : rar > 1 ? 1 : 0);
      if (!mo) return;
      var n = Math.min(3, rar), f = [{ transform: 'none' }];
      for (var i = 0; i < n; i++) { var a = 3 + i * 2.5; f.push({ transform: sk === 'card' ? 'translateX(' + a + 'px)' : 'rotate(' + a + 'deg)' }, { transform: sk === 'card' ? 'translateX(-' + a + 'px)' : 'rotate(-' + a + 'deg)' }); }
      f.push({ transform: 'none' });
      if (sk === 'paper') anim(dlg.querySelector('.dx-rv-bk .dx-sil'), [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: ch, easing: 'linear', key: 'draw' });
      else anim(card, f, { duration: ch, easing: 'ease-in-out', key: 'wob' });
    });
    // 揭曉
    later(t.flip, function () { flip(it, sk); });
    // 意義：名字、稀有度、鈴聲、秧仔
    later(t.mean, function () { mean(it, big); });
    // 蓋章（鉛筆章：畫出虛線圈，問是不是牠）
    later(t.stamp, function () { stampIt(it, sk); });
    later(t.end, function () { finish(it); });
  }
  function flip(it, sk) {
    var r = run, card = dlg.querySelector('.dx-rv-card'), mo = M();
    r.phase = 'flip';
    if (r.done.indexOf(it) < 0) r.done.push(it);
    card.classList.add('is-front');
    sfx('whoosh');
    if (!mo) return;
    if (sk === 'paper') {
      anim(dlg.querySelector('.dx-rv-front'), [{ opacity: 0 }, { opacity: 1 }], { duration: 200, key: 'x' });
      anim(dlg.querySelector('.dx-rv-name'), [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 450, easing: 'ease-out', key: 'write' });
      return;
    }
    if (sk === 'card') {
      anim(dlg.querySelector('.dx-rv-seal'), [{ clipPath: 'inset(0 0 0 0)', opacity: 1 }, { clipPath: 'inset(0 0 0 100%)', opacity: 1 }], { duration: 180, easing: 'ease-in', key: 'tear' });
      anim(dlg.querySelector('.dx-rv-sheen'), [{ transform: 'translateX(-120%)', opacity: 1 }, { transform: 'translateX(120%)', opacity: 1 }], { duration: 640, delay: 260, easing: 'ease-in-out', key: 'sheen' });
    }
    anim(dlg.querySelector('.dx-rv-flip'), [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }], { duration: 450, delay: sk === 'card' ? 160 : 0, easing: mo.E.move, key: 'flip' });
  }
  function mean(it, big) {
    var r = run, card = dlg.querySelector('.dx-rv-card'), mo = M(), lines = r.o.lines || {};
    r.phase = 'mean';
    card.classList.add('is-meant');
    sfx('chime', big);
    if (mo) {
      var k = spd();
      mo.stagger(dlg.querySelectorAll('.dx-rv-txt > *'), { step: 70 / k, max: 5, duration: 360 / k });
      var chip = dlg.querySelector('.dx-rv-tags .dx-rar');
      if (chip) anim(chip, [{ transform: 'scale(0)' }, { transform: 'scale(1.25)', offset: 0.6 }, { transform: 'none' }], { duration: 380, delay: 200, easing: mo.E.pop, key: 'chip' });
    }
    var o = { name: it.zh || it.sci, river: it.river || '', rar: it.rarName || '' };
    var text = it.gift ? (r.o.replay ? '再看一次：見面章' : pick(lines.gift, o)) : r.o.replay ? '再看一次：' + o.name : !it.solid ? pick(lines.pencil, o) : it.rfirst ? pick(lines.rfirst, o) : big ? pick(lines.rare, o) : pick(lines.new, o);
    yz(text || o.name, big);
  }
  function stampIt(it, sk) {
    var r = run, card = dlg.querySelector('.dx-rv-card'), box = dlg.querySelector('.dx-rv-stampbox'), st = box.firstElementChild, mo = M();
    r.phase = 'stamp';
    card.classList.add('is-stamped');
    if (!it.solid) {
      sfx('pencil');
      if (mo) anim(st, [{ clipPath: 'circle(0% at 50% 50%)', opacity: 1 }, { clipPath: 'circle(75% at 50% 50%)', opacity: 1 }], { duration: 420, easing: 'ease-out', key: 'pen' });
      if (it.ask) {
        var ask = dlg.querySelector('.dx-rv-ask');
        ask.querySelector('p').textContent = '你聽到的是' + (it.zh || it.sci) + '嗎？';
        ask.hidden = false;
        if (mo) anim(ask, M().RISE, { duration: 260, key: 'ask' });
      }
      return;
    }
    if (mo) {
      var rot = getComputedStyle(st).getPropertyValue('--tilt') || '0deg';
      anim(st, sk === 'paper'
        ? [{ transform: 'translateY(-40px) scale(1.2) rotate(' + rot + ')', opacity: 0 }, { transform: 'scale(.96) rotate(' + rot + ')', opacity: 1, offset: 0.7 }, { transform: 'rotate(' + rot + ')', opacity: 1 }]
        : [{ transform: 'scale(1.35) rotate(calc(' + rot + ' - 10deg))', opacity: 0 }, { transform: 'scale(.96) rotate(' + rot + ')', opacity: 1, offset: 0.72 }, { transform: 'rotate(' + rot + ')', opacity: 1 }], { duration: 330, easing: mo.E.out, key: 'stamp' });
      var svg = st.querySelector('svg');
      if (svg) anim(svg, [{ clipPath: 'circle(18% at 50% 50%)' }, { clipPath: 'circle(72% at 50% 50%)' }], { duration: 300, delay: 200, easing: 'ease-out', key: 'ink' });
      later(240, function () { anim(card, [{ transform: 'none' }, { transform: 'translateY(3px) scale(.995)' }, { transform: 'none' }], { duration: 160, key: 'hit' }); });
      if (sk === 'card') later(260, function () { anim(card, [{ transform: 'none' }, { transform: 'scale(.94) translateY(6px)' }], { duration: 300, fill: 'both', easing: mo.E.move, key: 'slot' }); });
    }
    later(calm() ? 0 : 230, function () { sfx('thump'); if (window.RiverEyeApp && RiverEyeApp.buzz) RiverEyeApp.buzz(12); });
  }
  function finish(it) {
    var r = run;
    r.phase = 'end';
    dlg.querySelector('.dx-rv-card').classList.add('is-done');
    var acts = dlg.querySelector('.dx-rv-acts'), b = acts.querySelector('[data-rv="next"]');
    b.textContent = r.i < r.items.length - 1 ? '下一個' : '完成';
    acts.hidden = false;
    if (!(it.ask && !it.solid && !it.marked)) setTimeout(function () { if (run === r && !acts.hidden) b.focus({ preventScroll: true }); }, 50);
  }
  function skip() {
    var r = run, it = r.items[r.i];
    if (r.phase === 'end') return;
    clear();
    var card = dlg.querySelector('.dx-rv-card');
    [card, dlg.querySelector('.dx-rv-ask'), dlg.querySelector('.dx-rv-yz')].forEach(function (n) { if (n.getAnimations) n.getAnimations({ subtree: true }).forEach(function (a) { if (!a.effect || !a.effect.target || !a.effect.target.closest('.yz')) a.cancel(); }); });
    if (r.done.indexOf(it) < 0) r.done.push(it);
    card.classList.add('is-open', 'is-front', 'is-meant', 'is-stamped');
    dlg.querySelector('.dx-rv-stage').classList.add('is-charge');
    if (r.phase === 'open' || r.phase === 'charge' || r.phase === 'flip') { // 沒聽到的直接給最後一聲
      if (!it.solid) sfx('pencil'); else sfx('thump');
      mean(it, it.solid && (it.rar || 0) >= 3);
      r.phase = 'stamp';
    }
    if (!it.solid && it.ask && !it.marked) {
      var ask = dlg.querySelector('.dx-rv-ask');
      ask.querySelector('p').textContent = '你聽到的是' + (it.zh || it.sci) + '嗎？';
      ask.hidden = false;
    }
    finish(it);
  }
  function next() {
    var r = run;
    if (r.phase !== 'end') { skip(); return; }
    if (r.i >= r.items.length - 1) { dlg.close(); return; }
    r.i++;
    play();
  }

  /* ---------- 鉛筆章：是牠／不是／還不確定 ---------- */
  function verdict(k, b) {
    var r = run, it = r.items[r.i], ask = dlg.querySelector('.dx-rv-ask'), err = dlg.querySelector('.dx-rv-err'), lines = r.o.lines || {}, o = { name: it.zh || it.sci };
    if (k === 'later') { ask.hidden = true; return; }
    if (!it.ask) return;
    b.setAttribute('aria-busy', 'true');
    err.textContent = '';
    C().mark(it.ask, it.sci, k === 'yes').then(function () {
      if (run !== r) return;
      b.removeAttribute('aria-busy');
      ask.hidden = true;
      it.marked = true;
      var box = dlg.querySelector('.dx-rv-stampbox'), mo = M();
      if (k === 'yes') {
        it.solid = true;
        var chip = dlg.querySelector('.dx-rv-tags .is-pencil');
        if (chip) chip.textContent = '你確認的';
        box.innerHTML = stampOf(it, false);
        if (mo) anim(box.firstElementChild, [{ transform: 'scale(1.3)', opacity: 0 }, { transform: 'scale(.96)', opacity: 1, offset: 0.7 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: mo.E.out, key: 'stamp' });
        later(calm() ? 0 : 220, function () { sfx('thump'); });
        yz(pick(lines.yes, o) || '蓋上了！');
      } else {
        it.gone = true;
        sfx('erase');
        if (mo) anim(dlg.querySelector('.dx-rv-card'), [{ opacity: 1, transform: 'none' }, { opacity: 0.25, transform: 'scale(.94)' }], { duration: 420, fill: 'both', key: 'erase' });
        yz(pick(lines.no, o) || '好，我請管理員再聽聽看');
      }
    }, function (e) { b.removeAttribute('aria-busy'); err.textContent = e.message; });
  }

  /* ---------- 秧仔：站在卡片上說一句；牠不在或在忙時，用 2D 的秧仔加文字泡泡 ---------- */
  function yz(text, big) {
    var box = dlg.querySelector('.dx-rv-yz');
    if (!text) { box.hidden = true; return; }
    var Y = window.RiverEyeMascot;
    if (!(run && run.o.flat) && Y && Y.reveal && Y.reveal(dlg, text, big)) { box.hidden = true; return; }
    box.querySelector('.dx-rv-say').textContent = text;
    box.hidden = false;
    var mo = M();
    if (mo) anim(box, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: mo.E.pop, key: 'yz' });
  }

  /* ---------- 慶祝：集滿小套、拿到紀念章 ---------- */
  var cheering = null, cheerJob = null;
  function cheer(news, opts) {
    if (!news) { if (cheerJob) clearTimeout(cheerJob.id); cheerJob = null; if (cheering) cheering.remove(); cheering = null; return; }
    if (!news.length || cheering) return;
    var list = news.slice(0, 3), lines = (opts && opts.lines) || {}, i = 0;
    var box = cheering = document.createElement('div');
    box.className = 'dx-cheer';
    box.setAttribute('role', 'status');
    document.body.appendChild(box);
    function one() {
      if (cheering !== box) return;
      if (i >= list.length) { cheerJob = null; box.remove(); cheering = null; return; }
      var x = list[i++], art = A(), text = x.kind === 'set' ? pick(lines.set, { set: x.title }) || '「' + x.title + '」集滿了！' : pick(lines.badge, { badge: x.title }) || '拿到紀念章「' + x.title + '」';
      box.setAttribute('data-skin', skin());
      box.innerHTML = '<div class="dx-cheer-in">' + (x.kind === 'set' ? '<span class="dx-done is-big">集滿</span>' : art.medal(x.ch, { got: true, seed: x.title })) + '<p>' + esc(text) + '</p></div>';
      var mo = M(), inner = box.firstChild, s = spd();
      sfx('fanfare');
      if (mo) anim(inner, [{ transform: 'translateY(-50vh) rotate(-20deg)', opacity: 0 }, { transform: 'translateY(12px) rotate(4deg)', opacity: 1, offset: 0.7 }, { transform: 'none', opacity: 1 }], { duration: 560, easing: mo.E.out, key: 'drop' });
      var Y = window.RiverEyeMascot;
      if (Y && Y.dex) Y.dex(x.kind, x.title);
      if (cheerJob) clearTimeout(cheerJob.id);
      cheerJob = { left: 1700, at: performance.now(), rate: s, fn: one, id: setTimeout(one, Math.max(0, Math.round(1700 / s))) };
    }
    box.addEventListener('click', function () { if (cheerJob) clearTimeout(cheerJob.id); cheerJob = null; one(); });
    one();
  }

  window.RiverEyeReveal = { open: open, back: back, sfx: sfx, hush: hush, cheer: cheer, rate: rate, busy: function () { return Boolean(run || cheering); } };
})();
