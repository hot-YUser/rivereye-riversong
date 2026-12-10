/* listen.js（window.RiverEyeListen）：聆聽——錄下或上傳一段聲音，立刻聽出是什麼生物（記錄 v3 的主角）。
 * live({ near }) → Promise<聲音|null>：全螢幕聆聽。wav.js 錄音（停止時換成 32 kHz）＋AnalyserNode 的即時聲譜；聽到的物種一個個跳出來：
 *   手機上的模型好了就在手機上辨識（listen-worker.js：BirdNET、每 3 秒一窗、離線也行，只給「可能」）；
 *   還沒好、太慢（一窗超過 2.5 秒）就每 5 秒送一段到 /api/listen（mode=chunk，bio 服務常駐的 BirdNET＋Perch）。
 *   手機上的模型（約 50 MB）第一次聆聽時在背景下載（/api/listen/meta；省流量模式不下載），service worker 存在 rivereye-models。
 *   停止（或滿 60 秒）就收起來，回傳 { blob, secs, pcm, rate, result（逐段的合起來）, at（錄音當下的定位）, takenAt }；
 *   整段的確認（confirm）由呼叫端接著做，畫面不等。返回鍵＝停止（back() 給 app.js 的 popstate 先問）。
 * fromFile(File, { near, progress }) → Promise<聲音>：瀏覽器解碼（m4a、mp3、wav、ogg、flac…），換成 32 kHz 單聲道；
 *   超過 60 秒時一分鐘一段都辨識，留物種最多的那一分鐘（segments 讓使用者改選）；連不上伺服器時有手機上的模型就先用它。
 * confirm(blob, at) → Promise<結果|null>：整段送 /api/listen（mode=clip）；連不上回 null（送出後背景會辨識）。
 * card(box, 聲音, { onAgain, onDelete }) 結果卡：聲譜（瀏覽器自己做 STFT）、時間軸上的物種、播放、物種清單（附信心度）、
 *   模型認出的其他聲音（人聲、引擎、狗……照模型顯示）、聲景、「詳細」（兩個模型各自的原始分數）。
 * warm() 打開記錄畫面時先請伺服器把模型載入。物種只來自專門的辨識模型（大型語言模型不認物種）。 */
(function () {
  'use strict';
  var RATE = 32000, CHUNK = 5, WINDOW = 3, MAX = 60;
  var LIFE = { Aves: '鳥類', Amphibia: '兩棲類', Insecta: '昆蟲', Mammalia: '哺乳類', Reptilia: '爬蟲類', Actinopterygii: '魚類' };
  var VERSION = (function () { var s = document.currentScript; var m = s && /[?&]v=([^&]+)/.exec(s.src); return m ? m[1] : ''; })();
  var TIER = { likely: '很可能', maybe: '可能', confirmed: '確認' };
  var GROUP_ICON = { Aves: 'bird', Amphibia: 'frog', Insecta: 'bug', Mammalia: 'mammal', Reptilia: 'reptile', Actinopterygii: 'fish', Plantae: 'plant' };
  var SOUND_NAME = { stream: '流水', rain: '雨聲', wind: '風聲', thunder: '雷聲', engine: '引擎聲', dog: '狗吠' };
  var SOUND_ICON = { stream: 'wave', rain: 'rain', wind: 'wind', thunder: 'thunder', engine: 'engine', dog: 'dog' };

  function el(tag, props, children) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'text') node.textContent = props[k];
      else if (k === 'className') node.className = props[k];
      else node.setAttribute(k, props[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }
  function icon(name) { return el('span', { className: 'i i-' + name, 'aria-hidden': 'true' }); }
  function mmss(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }
  function anonID() {
    try {
      var k = localStorage.getItem('rivereye-chat-anon');
      if (!k) { k = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/-/g, ''); localStorage.setItem('rivereye-chat-anon', k); }
      return k;
    } catch (_) { return ''; }
  }
  function headers(extra) {
    var h = window.RiverEyeAuth ? RiverEyeAuth.headers(extra || {}) : (extra || {});
    var a = anonID();
    if (a) h['X-Chat-Anon'] = a;
    return h;
  }
  function groupIcon(g) { return GROUP_ICON[g] || 'eco'; }

  /* ---------- 伺服器 ---------- */
  function warm() {
    if (navigator.onLine === false) return;
    fetch('/api/listen/warm', { method: 'POST', headers: headers(), cache: 'no-store' }).catch(function () {});
  }
  function ask(blob, mode, at) {
    var q = '?mode=' + mode + (at ? '&lat=' + at.lat + '&lon=' + at.lon : '');
    return fetch('/api/listen' + q, { method: 'POST', body: blob, headers: headers({ 'Content-Type': 'audio/wav' }), cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.ok && !d.off) return d;
          var e = new Error(d.error || (d.off ? '辨識沒有開放' : '辨識失敗'));
          e.status = r.status;
          e.off = Boolean(d.off);
          throw e;
        });
      });
  }
  function confirm(blob, at) {
    if (navigator.onLine === false) return Promise.resolve(null);
    return ask(blob, 'clip', at).catch(function () { return null; });
  }

  /* ---------- 手機上的辨識（listen-worker.js） ----------
   * state：off（不支援、省流量、伺服器沒提供）／loading（下載中，got/total）／ready／slow（太慢，改走伺服器）／error。
   * meta 存一份在 localStorage：離線時也知道模型的網址（模型本身在 service worker 的快取裡）。 */
  var Local = { state: 'idle', got: 0, total: 0, worker: null, meta: null, names: null, job: null, seq: 0, wait: {}, on: null };
  var META_KEY = 'rivereye-listen-meta';
  function localStart() {
    if (Local.job) return Local.job;
    var save = navigator.connection && navigator.connection.saveData;
    if (save || typeof Worker !== 'function' || typeof WebAssembly !== 'object') { Local.state = 'off'; return Local.job = Promise.resolve(false); }
    Local.state = 'loading';
    Local.job = fetch('/api/listen/meta', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (m) {
      if (m && !m.off) { try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch (_) {} return m; }
      return m && m.off ? null : stored();
    }, stored).then(function (meta) {
      if (!meta) { Local.state = 'off'; return false; }
      Local.meta = meta;
      Local.names = new Map();
      meta.labels.forEach(function (l) { Local.names.set(l[0], { zh: l[1], sci: l[2], group: l[3], icon: l[4] }); });
      return new Promise(function (resolve) {
        var w = Local.worker = new Worker('/listen-worker.js' + (VERSION ? '?v=' + VERSION : ''));
        w.onmessage = function (e) {
          var d = e.data || {};
          if (d.type === 'progress') { Local.got = d.got; Local.total = d.total; if (Local.on) Local.on(); }
          else if (d.type === 'ready') { Local.state = 'ready'; if (Local.on) Local.on(); resolve(true); }
          else if (d.type === 'result' || (d.type === 'error' && d.id)) { var cb = Local.wait[d.id]; delete Local.wait[d.id]; if (cb) cb(d); }
          else if (d.type === 'error') { Local.state = 'error'; Local.job = null; if (Local.on) Local.on(); resolve(false); }
        };
        w.onerror = function () { Local.state = 'error'; Local.job = null; resolve(false); };
        w.postMessage({ type: 'init', meta: meta });
      });
    });
    return Local.job;
    function stored() { try { return JSON.parse(localStorage.getItem(META_KEY) || 'null'); } catch (_) { return null; } }
  }
  /* 一窗（48 kHz、3 秒）在手機上辨識 → { species:[…], tags:[…] }；太慢就標 slow、之後改走伺服器。 */
  function localRun(pcm48) {
    if (Local.state !== 'ready') return Promise.resolve(null);
    var id = ++Local.seq, x = new Float32Array(WINDOW * 48000);
    x.set(pcm48.subarray(0, x.length));
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { delete Local.wait[id]; Local.state = 'slow'; resolve(null); }, 6000);
      Local.wait[id] = function (d) {
        clearTimeout(timer);
        if (d.type !== 'result') { resolve(null); return; }
        if (d.ms > 2500) Local.state = 'slow';
        var species = [], events = [], tags = [];
        (d.hits || []).forEach(function (h) {
          var n = Local.names.get(h[0]);
          if (!n) return;
          if (n.group === 'Event') { events.push({ label: n.sci, zh: n.zh, icon: n.icon || 'sound', bn: h[1], pe: 0, local: h[1], times: [0], t0: 0 }); return; } // 非生物類別照模型顯示
          species.push({ sci: n.sci, zh: n.zh, group: n.group, tier: 'maybe', bn: h[1], pe: 0, local: h[1], times: [0], t0: 0 });
          if (LIFE[n.group] && tags.indexOf(LIFE[n.group]) < 0) tags.push(LIFE[n.group]);
        });
        resolve({ species: species, events: events, tags: tags, local: true });
      };
      Local.worker.postMessage({ type: 'run', id: id, pcm: x }, [x.buffer]);
    });
  }
  /* 一整段（32 kHz）在手機上辨識：每 3 秒一窗合起來（離線時的錄音檔）。 */
  function localClip(pcm, rate) {
    if (Local.state !== 'ready') return Promise.resolve(null);
    var out = { species: [], events: [], sounds: {}, tags: [], human: false, local: true }, step = WINDOW * rate, starts = [];
    for (var s = 0; s + rate <= pcm.length; s += step) starts.push(s);
    return starts.reduce(function (job, s) {
      return job.then(function () {
        return RiverEyeWav.toRate(pcm.subarray(s, Math.min(pcm.length, s + step)), rate, 48000).then(localRun).then(function (part) { if (part) merge(out, part, s / rate); });
      });
    }, Promise.resolve()).then(function () { return out.species.length || starts.length ? out : null; });
  }

  /* 信心度：取各來源（手機上、伺服器的兩個模型）最高的那個；畫面上只寫百分比，不寫模型名稱。 */
  function conf(x) { return Math.max(x.local || 0, x.bn || 0, x.pe || 0); }
  function pct(v) { return v < 0.01 ? '<1%' : Math.min(99, Math.round(v * 100)) + '%'; }
  function rowsMax(a, b) {
    var out = a.slice();
    b.forEach(function (r) {
      var x = out.filter(function (y) { return y[1] === r[1]; })[0];
      if (!x) out.push(r.slice());
      else x[2] = Math.max(x[2], r[2]);
    });
    return out.sort(function (p, q) { return q[2] - p[2]; });
  }

  /* 逐段的結果合成一份：同一個物種取最好的等級、時間加上這一段的起點。 */
  var RANK = { confirmed: 3, likely: 2, maybe: 1 };
  function merge(into, part, offset) {
    into.species = into.species || [];
    (part.species || []).forEach(function (s) {
      var x = into.species.filter(function (y) { return y.sci === s.sci; })[0];
      var times = (s.times || [s.t0 || 0]).map(function (t) { return Math.round((t + offset) * 10) / 10; });
      if (!x) {
        x = Object.assign({}, s, { times: [] });
        into.species.push(x);
      } else if ((RANK[s.tier] || 0) > (RANK[x.tier] || 0)) {
        x.tier = s.tier;
      }
      x.bn = Math.max(x.bn || 0, s.bn || 0);
      x.pe = Math.max(x.pe || 0, s.pe || 0);
      x.near = x.near || s.near;
      times.forEach(function (t) { if (x.times.indexOf(t) < 0) x.times.push(t); });
      x.times.sort(function (a, b) { return a - b; });
      x.t0 = x.times[0];
    });
    into.species.sort(function (a, b) { return (RANK[b.tier] || 0) - (RANK[a.tier] || 0) || Math.max(b.bn || 0, b.pe || 0) - Math.max(a.bn || 0, a.pe || 0); });
    into.events = into.events || [];
    (part.events || []).forEach(function (e) { // 非生物類別：同一個中文名合併、取最高分
      var x = into.events.filter(function (y) { return y.zh === e.zh; })[0];
      if (!x) { x = Object.assign({}, e, { times: [] }); into.events.push(x); }
      x.bn = Math.max(x.bn || 0, e.bn || 0);
      x.pe = Math.max(x.pe || 0, e.pe || 0);
      x.local = Math.max(x.local || 0, e.local || 0);
      (e.times || [e.t0 || 0]).forEach(function (t) { t = Math.round((t + offset) * 10) / 10; if (x.times.indexOf(t) < 0) x.times.push(t); });
      x.times.sort(function (a, b) { return a - b; });
      x.t0 = x.times[0];
    });
    into.events.sort(function (a, b) { return conf(b) - conf(a); });
    // 「詳細」：每個模型各自的原始分數（逐段的取最高）；手機上的另列
    if (part.models) {
      into.models = into.models || {};
      Object.keys(part.models).forEach(function (k) { into.models[k] = rowsMax(into.models[k] || [], part.models[k] || []); });
    }
    if (part.local) {
      into.localRows = rowsMax(into.localRows || [], (part.species || []).map(function (s) { return [s.zh || s.sci, s.sci, s.local || s.bn || 0, 'sp', s.group]; })
        .concat((part.events || []).map(function (e) { return [e.zh, e.label, e.local || e.bn || 0, 'ev', e.icon]; })));
    }
    into.human = into.human || part.human;
    into.sounds = into.sounds || {};
    Object.keys(part.sounds || {}).forEach(function (k) { into.sounds[k] = Math.max(into.sounds[k] || 0, part.sounds[k]); });
    into.tags = (into.tags || []).concat((part.tags || []).filter(function (t) { return (into.tags || []).indexOf(t) < 0; }));
    return into;
  }

  /* 錄音當下的位置（給「附近有沒有紀錄」與表單的位置）：允許之後十秒拿不到就算了；權限詢問最多等到錄音結束（perm.js）。 */
  function where() {
    if (!window.RiverEyePerm) return Promise.resolve(null);
    return RiverEyePerm.where({ timeout: 10000, cap: 65000 }).then(function (p) {
      var c = p.coords;
      return c.accuracy <= 300 ? { lat: Math.round(c.latitude * 1e6) / 1e6, lon: Math.round(c.longitude * 1e6) / 1e6, acc: Math.max(1, Math.round(c.accuracy)) } : null;
    }, function () { return null; });
  }

  /* ---------- 聲譜（瀏覽器自己算：512 點、漢寧窗，畫到 12 kHz） ---------- */
  var N = 512, WIN = new Float32Array(N);
  for (var w = 0; w < N; w++) WIN[w] = 0.5 - 0.5 * Math.cos(2 * Math.PI * w / (N - 1));
  function fft(re, im) {
    var n = re.length;
    for (var i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { var t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (var size = 2; size <= n; size <<= 1) {
      var ang = -2 * Math.PI / size, wr = Math.cos(ang), wi = Math.sin(ang);
      for (var s = 0; s < n; s += size) {
        var cr = 1, ci = 0;
        for (var k = 0; k < size / 2; k++) {
          var a = s + k, b = a + size / 2;
          var tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          var nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }
  var STOPS = [[10, 14, 26], [44, 36, 92], [30, 120, 140], [80, 190, 110], [250, 230, 90]];
  function color(v) {
    v = Math.max(0, Math.min(1, v));
    var f = v * (STOPS.length - 1), i = Math.min(STOPS.length - 2, Math.floor(f)), t = f - i, a = STOPS[i], b = STOPS[i + 1];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  function drawSpec(canvas, pcm, rate) {
    var dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.max(60, Math.round(canvas.clientWidth * dpr)), H = Math.max(40, Math.round(canvas.clientHeight * dpr));
    canvas.width = W;
    canvas.height = H;
    var g = canvas.getContext('2d'), img = g.createImageData(W, H), top = Math.min(N / 2, Math.floor(12000 * N / rate));
    var re = new Float32Array(N), im = new Float32Array(N), cols = [], hi = -1e9;
    for (var c = 0; c < W; c++) {
      var at = Math.floor(c * Math.max(0, pcm.length - N) / Math.max(1, W - 1));
      for (var i = 0; i < N; i++) { re[i] = (pcm[at + i] || 0) * WIN[i]; im[i] = 0; }
      fft(re, im);
      var col = new Float32Array(top);
      for (var k = 0; k < top; k++) { col[k] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-12); if (col[k] > hi) hi = col[k]; }
      cols.push(col);
    }
    for (var x = 0; x < W; x++) {
      for (var y = 0; y < H; y++) {
        var rgb = color((cols[x][Math.floor((H - 1 - y) * top / H)] - (hi - 70)) / 70), o = (y * W + x) * 4;
        img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }

  /* ---------- 全螢幕聆聽 ---------- */
  var sheet = null, swallow = false;
  /* 「聽」的全螢幕從被點的那一點（「聽」按鈕）圓形展開，結束時收回那一點；真的畫面馬上關，收回由替身演（motion.js）。 */
  var M = window.RiverEyeMotion;
  function shut(d, from) {
    if (!d.open) return;
    if (window.RiverEyeMascot) RiverEyeMascot.listen(null); // 先帶回原位，再讓替身演收合
    if (M) M.out(d, from ? { at: from } : {});
    d.close();
  }

  /* 物種卡與辨識詳細：從被點的那一項長出來（沒有就從底下滑上），關閉時縮回它。 */
  function grow(dlg) {
    var o = M && M.origin(900), src = o && o.el && o.el.closest && o.el.closest('li, button, [data-spcard]');
    var r = src && src.getBoundingClientRect();
    dlg.__from = r && r.width ? src : null;
    if (!M) return;
    if (dlg.__from) M.expand(dlg, r, { r0: 14, key: 'enter' });
    else M.go(dlg, [{ transform: 'translateY(48px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: M.T.base, key: 'enter' });
  }
  function shrink(dlg) {
    if (!M) return;
    var r = dlg.__from && dlg.__from.isConnected ? dlg.__from.getBoundingClientRect() : null;
    M.out(dlg, r && r.width ? { rect: r, r0: 14 } : {});
  }

  function build() {
    if (sheet) return sheet;
    var d = el('dialog', { className: 'listen', 'aria-label': '聆聽' }, [
      el('div', { className: 'ls-top' }, [
        el('button', { type: 'button', className: 'ls-x i-x', 'data-ls': 'cancel', 'aria-label': '取消' }),
        el('span', { className: 'ls-time', text: '0:00' }),
        el('span', { className: 'ls-net', hidden: '' }),
        el('span', { className: 'ls-model', hidden: '' })
      ]),
      el('canvas', { className: 'ls-live', 'aria-hidden': 'true' }),
      el('ul', { className: 'ls-found', 'aria-live': 'polite' }),
      el('div', { className: 'ls-bottom' }, [
        el('button', { type: 'button', className: 'ls-stop', 'data-ls': 'stop', 'aria-label': '停止' }, [el('span', { className: 'ls-stop-ic' })]),
        el('span', { className: 'ls-max', text: '最長 1 分鐘' })
      ])
    ]);
    d.addEventListener('cancel', function (e) { e.preventDefault(); if (sheet.ctl) sheet.ctl.end(false); });
    d.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ls]');
      if (b && sheet.ctl) sheet.ctl.end(b.getAttribute('data-ls') === 'stop');
    });
    document.body.appendChild(d);
    sheet = d;
    return d;
  }
  /* 聽到的一個個彈出來：每次更新會重畫清單，已經出現過的不再彈（.is-seen），只有新聽到的彈。 */
  function found(list, result) {
    var seen = list.__seen || (list.__seen = {}), fresh = null, freshSci = '';
    var mark = function (li, k, name) { if (seen[k]) li.classList.add('is-seen'); else if (fresh === null) { fresh = name; freshSci = k.slice(3); } seen[k] = true; return li; };
    list.replaceChildren.apply(list, (result.species || []).map(function (s) {
      return mark(el('li', { className: 'ls-sp is-' + s.tier }, [icon(groupIcon(s.group)), el('b', { text: s.zh || s.sci }), el('small', { text: TIER[s.tier] || '' }),
        el('em', { className: 'ls-pct', text: pct(conf(s)) }), isNew(s) ? el('em', { className: 'ls-new', text: '新' }) : null]), 'sp:' + s.sci, s.zh || s.sci);
    }).concat((result.events || []).map(function (e) {
      return mark(el('li', { className: 'ls-sp is-ev' }, [icon(e.icon || 'sound'), el('b', { text: e.zh }), el('em', { className: 'ls-pct', text: pct(conf(e)) })]), 'ev:' + e.zh, e.zh);
    })));
    if (fresh !== null && window.RiverEyeMascot) RiverEyeMascot.found(fresh, FUN && FUN[freshSci] ? FUN[freshSci][0] : '', (result.species || []).some(function (s) { return s.sci === freshSci && isNew(s); }));
  }
  /* 圖鑑裡還沒有這一種（collect.js 的快照；還不知道就不標） */
  function isNew(s) { return Boolean(window.RiverEyeCollect && RiverEyeCollect.has(s.sci, s.zh) === false); }

  /* 常見物種的小知識（species-fun.json：[一句話, 出處]）：物種卡與秧仔聽到時說。第一次聆聽或打開物種卡才載。 */
  var FUN = null, funJob = null;
  function funs() {
    if (!funJob) funJob = fetch('/species-fun.json').then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }).then(function (m) { FUN = m || {}; return FUN; });
    return funJob;
  }

  function live(opts) {
    opts = opts || {};
    if (!window.RiverEyeWav || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('這個瀏覽器不能錄音'));
    var from = M && M.origin(1500), d = build(), canvas = d.querySelector('.ls-live'), list = d.querySelector('.ls-found'), clock = d.querySelector('.ls-time'), net = d.querySelector('.ls-net'), model = d.querySelector('.ls-model');
    var result = { species: [], events: [], sounds: {}, tags: [], human: false }, raw = [], rawRate = 0, rawLen = 0, sent = 0, busy = false, queued = null, ended = false;
    var at = opts.near || null, takenAt = Math.floor(Date.now() / 1000), raf = 0, ctl = null;
    list.replaceChildren();
    clock.textContent = '0:00';
    net.hidden = true;
    // 先要麥克風、錄音開始了才要定位：同時要的話瀏覽器先問定位（按「聽」卻先問位置），App 裡的第二個詢問更會被系統直接拒絕
    var located = Promise.resolve();
    warm();
    // 手機上的模型：第一次聆聽時開始下載；角落顯示進度，好了就改在手機上辨識
    function modelState() {
      model.hidden = Local.state !== 'loading' && Local.state !== 'ready';
      model.textContent = Local.state === 'loading' ? '下載辨識模型 ' + (Local.total ? Math.min(99, Math.round(Local.got / Local.total * 100)) : 0) + '%' : '手機上辨識';
    }
    Local.on = modelState;
    localStart();
    modelState();
    function useLocal() { return Local.state === 'ready'; }
    function chunk(c, rate) { // 手機上的模型好了：每 3 秒一窗在手機上辨識；否則每 5 秒送一段到伺服器。同時只做一件，其餘排最新的一段
      rawRate = rate;
      raw.push(c);
      rawLen += c.length;
      var size = (useLocal() ? WINDOW : CHUNK) * rate;
      if (rawLen - sent < size) return;
      var all = new Float32Array(size), o = 0, skip = sent;
      for (var i = 0; i < raw.length && o < size; i++) {
        var part = raw[i];
        if (skip >= part.length) { skip -= part.length; continue; }
        var take = part.subarray(skip, Math.min(part.length, skip + size - o));
        all.set(take, o);
        o += take.length;
        skip = 0;
      }
      var start = sent / rate;
      sent += size;
      queued = { pcm: all, start: start, rate: rate, local: useLocal() };
      pump();
    }
    function pump() {
      if (busy || !queued || ended) return;
      var job = queued;
      queued = null;
      if (!job.local && navigator.onLine === false) { net.hidden = false; net.textContent = Local.state === 'loading' ? '離線：模型還沒下載好' : '離線：停下來後再辨識'; return; }
      busy = true;
      (job.local ? RiverEyeWav.toRate(job.pcm, job.rate, 48000).then(localRun) : RiverEyeWav.toRate(job.pcm, job.rate, RATE).then(function (pcm) {
        return ask(RiverEyeWav.wav(pcm, RATE), 'chunk', at); // 不等定位：權限詢問還沒回答時照樣邊聽邊認
      })).then(function (part) {
        if (!part) return;
        if (ended) return;
        net.hidden = true;
        merge(result, part, job.start);
        found(list, result);
      }, function (e) {
        if (ended) return;
        net.hidden = false;
        net.textContent = e && e.status === 429 ? '辨識太頻繁，停下來後再辨識' : e && e.off ? '辨識沒有開放' : '連不上辨識，停下來後再試';
      }).then(function () { busy = false; pump(); });
    }
    var last = 0;
    function paint(now) { // 即時聲譜：最新的一欄畫在最右邊，整張往左捲（六秒捲過一個畫面寬，不看螢幕更新率）
      var an = ctl && ctl.analyser;
      if (an && canvas.width && now) {
        var g = canvas.getContext('2d'), W = canvas.width, H = canvas.height, bins = new Uint8Array(an.frequencyBinCount);
        var step = last ? Math.round((now - last) * W / 6000) : 1;
        if (step < 1) { raf = requestAnimationFrame(paint); return; }
        last = now;
        an.getByteFrequencyData(bins);
        var top = Math.min(bins.length, Math.floor(12000 * an.fftSize / an.context.sampleRate));
        g.drawImage(canvas, -step, 0);
        for (var y = 0; y < H; y++) {
          var rgb = color(Math.pow(bins[Math.floor((H - 1 - y) * top / H)] / 255, 2.2)); // 加大對比：底噪壓暗，叫聲才跳出來
          g.fillStyle = 'rgb(' + (rgb[0] | 0) + ',' + (rgb[1] | 0) + ',' + (rgb[2] | 0) + ')';
          g.fillRect(W - step, y, step, 1);
        }
      }
      raf = requestAnimationFrame(paint);
    }
    return new Promise(function (resolve, reject) {
      var rec = null;
      ctl = d.ctl = {
        analyser: null,
        end: function (keep) {
          if (ended) return;
          ended = true;
          cancelAnimationFrame(raf);
          var close = function () {
            shut(d, from);
            d.ctl = null;
            if (history.state && history.state.listen) { swallow = true; history.back(); }
          };
          if (!rec) { Local.on = null; close(); resolve(null); return; }
          if (!keep) { Local.on = null; rec.cancel(); close(); resolve(null); return; }
          Local.on = null;
          rec.stop().then(function (got) {
            close();
            if (got.secs < 1) { resolve(null); return; }
            Promise.race([located, new Promise(function (r) { setTimeout(r, 3000); })]).then(function () { // 定位還沒好：最多再等三秒
              resolve(Object.assign(got, { result: result, at: at, takenAt: takenAt, live: true }));
            });
          });
        }
      };
      d.showModal();
      if (from && M) M.reveal(d, from, { duration: M.T.slow }); // 從「聽」按鈕圓形展開
      if (window.RiverEyeMascot) RiverEyeMascot.listen(d, function () { return ctl && ctl.analyser; });
      funs();
      if (window.RiverEyeCollect) RiverEyeCollect.warm();
      history.pushState(Object.assign({}, history.state || {}, { listen: 1 }), '', location.href);
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      var g0 = canvas.getContext('2d');
      g0.fillStyle = 'rgb(10,14,26)';
      g0.fillRect(0, 0, canvas.width, canvas.height);
      RiverEyeWav.record({
        analyser: true, rate: RATE, onData: chunk,
        onTick: function (t) { clock.textContent = mmss(t) + '／1:00'; }
      }).then(function (r) {
        rec = r;
        ctl.analyser = r.analyser;
        if (ended) { r.cancel(); return; }
        located = where().then(function (p) { if (p) at = p; });
        paint();
        r.finished.then(function () { if (!ended) ctl.end(true); }); // 滿 60 秒自動停
      }, function (e) {
        ended = true;
        shut(d, from);
        d.ctl = null;
        if (history.state && history.state.listen) { swallow = true; history.back(); }
        var err = new Error('這個裝置不能錄音');
        if (e && e.name === 'NotAllowedError' && window.RiverEyePerm) { err.message = RiverEyePerm.denied('mic'); err.shown = true; } // 已經以附「設定」的通知顯示
        reject(err);
      });
    });
  }


  /* ---------- 物種卡（/api/species/card）：介紹、保育等級、參考錄音；「你的錄音」從聽到的那一秒播 ---------- */
  var spDlg = null;
  function species(x, mine) {
    if (!spDlg) {
      spDlg = el('dialog', { className: 'sp-dlg', 'aria-label': '物種' });
      spDlg.addEventListener('click', function (e) {
        if (e.target === spDlg || e.target.closest('.sp-x')) { closeSpecies(); return; }
        var b = e.target.closest('[data-sp-mine]');
        if (b && spDlg.__mine) { var play = spDlg.__mine; closeSpecies(); play(); } // 先關卡片再播
      });
      spDlg.addEventListener('cancel', function (e) { e.preventDefault(); closeSpecies(); });
      document.body.appendChild(spDlg);
    }
    spDlg.__mine = mine || null;
    var head = [el('button', { type: 'button', className: 'sp-x i-x', 'aria-label': '關閉' }),
      el('div', { className: 'sp-photo', hidden: '' }),
      el('div', { className: 'sp-body' }, [el('h2', { text: x.zh || x.sci }), el('p', { className: 'sp-sci' }, [el('i', { text: x.sci })]),
        x.tier ? el('p', { className: 'sp-tier' }, [el('span', { className: 'tier is-' + x.tier, text: TIER[x.tier] || '' }), document.createTextNode(x.near ? ' 附近近期有人記錄過' : '')]) : null,
        x.note ? el('p', { className: 'sp-first', text: x.note }) : null, // 圖鑑：第一次、幾次，或這條河有人聽過
        mine ? el('button', { type: 'button', className: 'btn btn--secondary btn--small sp-mine', 'data-sp-mine': '' }, [icon('play'), el('span', { text: '聽我的錄音' + (x.t != null ? '（' + mmss(x.t) + '）' : '') })]) : null,
        el('div', { className: 'sp-more' }, [el('span', { className: 'skel skel--w60' }), el('span', { className: 'skel' })]),
        el('p', { className: 'sp-note' }, [document.createTextNode('物種由專門的辨識模型推測，不是鑑定結果・'), el('a', { href: '/faq#faq-listen', text: '說明' })])])];
    spDlg.replaceChildren.apply(spDlg, head.filter(Boolean));
    funs().then(function (m) {
      var f = m[x.sci], more = spDlg.querySelector('.sp-more');
      if (!f || !more || !spDlg.contains(head[0]) || spDlg.querySelector('.sp-fun')) return; // 已經換成別的物種的卡片就不放
      more.parentNode.insertBefore(el('p', { className: 'sp-fun' }, [el('b', { text: '小知識' }), document.createTextNode(f[0]), el('a', { href: f[1], target: '_blank', rel: 'noopener', text: '出處' })]), more);
    });
    if (!spDlg.open) {
      spDlg.showModal();
      grow(spDlg);
      history.pushState(Object.assign({}, history.state || {}, { sp: 1 }), '', location.href);
    }
    var seq = spDlg.__seq = (spDlg.__seq || 0) + 1;
    fetch('/api/species/card?sci=' + encodeURIComponent(x.sci), { headers: headers() }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!spDlg.open || seq !== spDlg.__seq) return;
      var more = spDlg.querySelector('.sp-more'), out = [];
      if (!d) { more.replaceChildren(el('p', { className: 'sp-off', text: navigator.onLine === false ? '連線後可以看介紹與參考錄音' : '暫時查不到這個物種的介紹' })); return; }
      if (d.photo) {
        var ph = spDlg.querySelector('.sp-photo');
        ph.hidden = false;
        var img = el('img', { src: d.photo.url, alt: x.zh || x.sci, loading: 'lazy' });
        img.onerror = function () { ph.hidden = true; }; // 載不到（離線）就不留空白
        ph.replaceChildren(img, el('small', { text: d.photo.by + (d.photo.lic && d.photo.by.indexOf(d.photo.lic) < 0 ? '・' + d.photo.lic : '') }));
      }
      if (d.status) out.push(el('p', { className: 'sp-status' }, [el('span', { className: 'sp-st is-' + d.status.code.toLowerCase(), text: d.status.name }), document.createTextNode(' ' + (d.status.by === 'Red List of Taiwan' ? '臺灣紅皮書' : d.status.by))]));
      if (d.wiki && d.wiki.extract) out.push(el('p', { className: 'sp-wiki' }, [document.createTextNode(d.wiki.extract.length > 160 ? d.wiki.extract.slice(0, 160) + '…' : d.wiki.extract),
        el('a', { href: d.wiki.url, target: '_blank', rel: 'noopener', text: '維基百科' })]));
      if ((d.refs || []).length) out.push(el('section', { className: 'sp-refs' }, [el('h3', { text: '參考錄音' })].concat(d.refs.map(function (s) {
        return el('div', { className: 'sp-ref' }, [s.sono ? el('img', { className: 'sp-sono', src: s.sono, alt: '', loading: 'lazy' }) : null,
          el('audio', { controls: '', preload: 'none', src: s.audio }),
          el('small', {}, [document.createTextNode([s.by, s.lic, s.type].filter(Boolean).join('・') + '・'), el('a', { href: s.page, target: '_blank', rel: 'noopener', text: s.src === 'xc' ? 'xeno-canto' : 'iNaturalist' })])]);
      }))));
      if (d.page) out.push(el('p', { className: 'sp-links' }, [el('a', { href: d.page, target: '_blank', rel: 'noopener', text: '在 iNaturalist 看更多' })]));
      more.replaceChildren.apply(more, out.length ? out : [el('p', { className: 'sp-off', text: '暫時查不到這個物種的介紹' })]);
    }, function () {
      if (spDlg.open && seq === spDlg.__seq) spDlg.querySelector('.sp-more').replaceChildren(el('p', { className: 'sp-off', text: '連線後可以看介紹與參考錄音' }));
    });
  }
  /* ---------- 詳細：兩個模型各自認出什麼、信心度多少（含分級篩掉的低分與非生物類別） ---------- */
  var dtDlg = null;
  function detail(r, sound) {
    if (!dtDlg) {
      dtDlg = el('dialog', { className: 'sp-dlg ls-dt', 'aria-label': '辨識詳細' });
      dtDlg.addEventListener('click', function (e) { if (e.target === dtDlg || e.target.closest('.sp-x')) closeDetail(); });
      dtDlg.addEventListener('cancel', function (e) { e.preventDefault(); closeDetail(); });
      document.body.appendChild(dtDlg);
    }
    var m = r.models || {}, parts = [];
    if (m.birdnet) parts.push(['BirdNET', '康乃爾大學鳥類學研究室・3 秒一窗', m.birdnet]);
    if (m.perch) parts.push(['Perch', 'Google DeepMind・5 秒一窗', m.perch]);
    if (r.localRows && (!parts.length || !sound.checked)) parts.push(['BirdNET（手機上）', '下載到手機上的模型', r.localRows]);
    var body = [el('button', { type: 'button', className: 'sp-x i-x', 'aria-label': '關閉' }),
      el('div', { className: 'sp-body' }, [el('h2', { text: '辨識詳細' }),
        sound.segments ? el('p', { className: 'sp-sci', text: '第 ' + mmss(sound.start || 0) + ' 起的一分鐘' }) : null].concat(parts.map(function (p) {
        var rows = p[2].slice(0, 20);
        return el('section', { className: 'dt-model' }, [el('h3', {}, [document.createTextNode(p[0]), el('small', { text: p[1] })]),
          rows.length ? el('ul', { className: 'dt-list' }, rows.map(function (x) {
            return el('li', { className: 'dt-row is-' + x[3] }, [icon(x[3] === 'sp' ? groupIcon(x[4]) : (x[4] || 'sound')),
              el('span', { className: 'dt-n' }, [el('b', { text: x[0] || x[1] }), el('small', { text: x[3] === 'sp' ? x[1] : x[1].replace(/_/g, ' ') })]),
              el('i', { className: 'dt-bar', style: '--v:' + Math.max(0.02, Math.min(1, x[2])).toFixed(3) }), el('em', { text: pct(x[2]) })]);
          })) : el('p', { className: 'sp-off', text: '沒有認出任何東西' })]);
      })).concat([el('p', { className: 'sp-note', text: '分數是模型的信心度，供參考' })]))];
    dtDlg.replaceChildren.apply(dtDlg, body);
    if (!dtDlg.open) {
      dtDlg.showModal();
      grow(dtDlg);
      history.pushState(Object.assign({}, history.state || {}, { lsd: 1 }), '', location.href);
    }
  }
  function closeDetail() {
    if (!dtDlg || !dtDlg.open) return;
    shrink(dtDlg);
    dtDlg.close();
    if (history.state && history.state.lsd) { swallow = true; history.back(); }
  }
  function closeSpecies() {
    if (!spDlg || !spDlg.open) return;
    spDlg.querySelectorAll('audio').forEach(function (a) { a.pause(); });
    shrink(spDlg);
    spDlg.close();
    if (history.state && history.state.sp) { swallow = true; history.back(); }
  }

  /* 返回鍵：聆聽開著就停止（留下錄到的）、物種卡開著就關；自己關畫面時退回的那一次吞掉。 */
  function back() {
    if (swallow) { swallow = false; return true; }
    if (dtDlg && dtDlg.open) { shrink(dtDlg); dtDlg.close(); return true; }
    if (spDlg && spDlg.open) { spDlg.querySelectorAll('audio').forEach(function (a) { a.pause(); }); shrink(spDlg); spDlg.close(); return true; }
    if (sheet && sheet.open && sheet.ctl) { sheet.ctl.end(true); return true; }
    return false;
  }

  /* ---------- 上傳錄音檔 ---------- */
  var MAX_FILE = 40 * 1024 * 1024, MAX_SECONDS = 300;
  function fromFile(file, opts) {
    opts = opts || {};
    if (file.size > MAX_FILE) return Promise.reject(new Error('錄音檔超過 40 MB'));
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return Promise.reject(new Error('這個瀏覽器不能讀錄音檔'));
    return file.arrayBuffer().then(function (ab) {
      var ctx = new OAC(1, 1, RATE); // 解碼時直接換成 32 kHz
      return new Promise(function (resolve, reject) {
        var p = ctx.decodeAudioData(ab, resolve, function () { reject(new Error('讀不懂這個錄音檔')); });
        if (p && p.catch) p.catch(function () { reject(new Error('讀不懂這個錄音檔')); });
      });
    }).then(function (buf) {
      if (buf.duration > MAX_SECONDS + 1) throw new Error('錄音檔最長 5 分鐘');
      var n = buf.length, pcm = new Float32Array(n);
      for (var c = 0; c < buf.numberOfChannels; c++) {
        var ch = buf.getChannelData(c);
        for (var i = 0; i < n; i++) pcm[i] += ch[i] / buf.numberOfChannels;
      }
      var rate = buf.sampleRate;
      var takenAt = Math.floor((file.lastModified || Date.now()) / 1000);
      var segs = [];
      for (var s = 0; s < pcm.length; s += MAX * rate) {
        var part = pcm.subarray(s, Math.min(pcm.length, s + MAX * rate));
        if (part.length < rate && segs.length) break; // 最後不到一秒的不要
        segs.push({ start: s / rate, pcm: part, secs: Math.round(part.length / rate * 10) / 10 });
      }
      return segs.reduce(function (job, seg, i) {
        return job.then(function () {
          if (opts.progress) opts.progress(i, segs.length);
          seg.blob = RiverEyeWav.wav(seg.pcm, rate);
          return confirm(seg.blob, opts.near).then(function (r) {
            if (r) { seg.result = r; seg.checked = true; return; }
            return localStart().then(function () { return localClip(seg.pcm, rate); }).then(function (l) { seg.result = l; }); // 連不上：手機上先認
          });
        });
      }, Promise.resolve()).then(function () {
        var best = segs[0];
        segs.forEach(function (x) { if (x.result && (!best.result || score(x.result) > score(best.result))) best = x; });
        return { blob: best.blob, secs: best.secs, pcm: best.pcm, rate: rate, result: best.result, checked: Boolean(best.checked), at: opts.near || null,
          takenAt: takenAt + Math.round(best.start), file: file.name, start: best.start, segments: segs.length > 1 ? segs : null };
      });
    });
  }
  function score(r) { return (r.species || []).reduce(function (t, s) { return t + (RANK[s.tier] || 0); }, 0); }

  /* ---------- 結果卡 ---------- */
  function card(box, sound, opts) {
    opts = opts || {};
    var r = sound.result || {}, secs = sound.secs || 0;
    var audio = el('audio', { preload: 'metadata' });
    if (!sound.url) sound.url = URL.createObjectURL(sound.blob);
    audio.src = sound.url;
    var canvas = el('canvas', { className: 'ls-spec', 'aria-hidden': 'true' });
    var head = el('span', { className: 'ls-head', 'aria-hidden': 'true' });
    var marks = el('div', { className: 'ls-marks' });
    (r.species || []).forEach(function (s) {
      (s.times || [s.t0 || 0]).forEach(function (t) {
        marks.appendChild(el('button', { type: 'button', className: 'ls-mark is-' + s.tier, 'data-t': String(t), style: 'left:' + Math.min(98, t / Math.max(1, secs) * 100) + '%', 'aria-label': (s.zh || s.sci) + ' ' + mmss(t) }));
      });
    });
    var play = el('button', { type: 'button', className: 'ls-play', 'aria-label': '播放' }, [icon('play')]);
    var time = el('span', { className: 'ls-t', text: '0:00／' + mmss(secs) });
    var state = el('span', { className: 'ls-state' });
    if (sound.checking) { state.textContent = '確認中'; state.className += ' is-busy'; }
    else if (sound.off) state.textContent = '辨識沒有開放';
    else if (!sound.checked && (r.species || []).length) state.textContent = '手機上初步辨識';
    else if (!sound.checked) state.textContent = navigator.onLine === false ? '連上網路後辨識' : '送出後辨識';
    var rows = (r.species || []).map(function (s) {
      var why = [];
      if ((s.bn || 0) >= 0.3 && (s.pe || 0) >= 0.3) why.push('兩個模型都聽到');
      if (s.near) why.push('附近有紀錄');
      var first = (s.times || [s.t0 || 0])[0] || 0;
      return el('li', { className: 'ls-row' }, [
        el('button', { type: 'button', className: 'ls-name', 'data-sp': s.sci }, [icon(groupIcon(s.group)), el('b', { text: s.zh || s.sci }),
          el('span', { className: 'tier is-' + s.tier, text: TIER[s.tier] || '' }), isNew(s) ? el('em', { className: 'ls-new', text: '新' }) : null, el('em', { className: 'ls-pct', text: pct(conf(s)) }), why.length ? el('small', { text: why.join('・') }) : null]),
        el('button', { type: 'button', className: 'ls-at', 'data-t': String(first), 'aria-label': '從 ' + mmss(first) + ' 播' }, [icon('play'), document.createTextNode(mmss(first))])
      ]);
    }).concat((r.events || []).map(function (e) { // 模型認出的其他聲音（不是物種）：照模型顯示，附信心度
      var first = (e.times || [e.t0 || 0])[0] || 0;
      return el('li', { className: 'ls-row is-ev' }, [
        el('span', { className: 'ls-name' }, [icon(e.icon || 'sound'), el('b', { text: e.zh }), el('em', { className: 'ls-pct', text: pct(conf(e)) })]),
        el('button', { type: 'button', className: 'ls-at', 'data-t': String(first), 'aria-label': '從 ' + mmss(first) + ' 播' }, [icon('play'), document.createTextNode(mmss(first))])
      ]);
    }));
    var share = r.share || {}, scape = Object.keys(SOUND_NAME).filter(function (k) { return (share[k] || 0) > 0 || (r.sounds || {})[k] >= 0.5; });
    /* 車聲或急流水聲佔四成以上：優先由秧仔開口提醒（一段錄音說一次），牠不在就寫在卡片上 */
    var hasLikely = (r.species || []).some(function (s) { return s.tier === 'likely' || s.tier === 'confirmed'; });
    var noisyKind = sound.checked && (share.engine || 0) >= 0.4 ? 'engine'
      : sound.checked && (share.stream || 0) >= 0.4 && !hasLikely ? 'stream' : '';
    var hint = noisyKind === 'engine'
      ? el('p', { className: 'ls-hint' }, [icon('engine'), document.createTextNode('車聲也會記下來，算進這條河有多吵；想聽鳥叫，清晨六、七點來最熱鬧')])
      : noisyKind === 'stream'
      ? el('p', { className: 'ls-hint' }, [icon('wave'), document.createTextNode('急流水聲容易蓋過鳥蛙叫聲，往岸邊退幾步再聽會更清楚')])
      : null;
    if (hint) {
      if (!sound.noisy) sound.noisy = window.RiverEyeMascot && RiverEyeMascot.noisy && RiverEyeMascot.noisy(noisyKind) ? 'yz' : 'text';
      hint.hidden = sound.noisy === 'yz';
    }
    var body = [
      el('div', { className: 'ls-wave' }, [canvas, marks, head]),
      el('div', { className: 'ls-ctrl' }, [play, time, state]),
      rows.length ? el('ul', { className: 'ls-list' }, rows)
        : sound.checked ? el('p', { className: 'ls-none', text: '沒有聽出明顯的聲音' }) : null,
      scape.length ? el('div', { className: 'ls-scape' }, scape.map(function (k) {
        var v = share[k] != null ? share[k] : 0.5;
        return el('span', { className: 'ls-sc' }, [icon(SOUND_ICON[k]), document.createTextNode(SOUND_NAME[k]), el('i', { style: '--v:' + Math.max(0.08, Math.min(1, v)).toFixed(2) })]);
      })) : null,
      hint,
      sound.segments ? el('div', { className: 'ls-segs', role: 'radiogroup', 'aria-label': '留哪一分鐘' }, sound.segments.map(function (seg, i) {
        var n = seg.result ? (seg.result.species || []).length : 0;
        return el('button', { type: 'button', role: 'radio', 'aria-checked': String(seg.start === sound.start), 'data-seg': String(i), text: mmss(seg.start) + (seg.result ? '・' + n + ' 種' : '') });
      })) : null,
      el('div', { className: 'ls-acts' }, [
        el('button', { type: 'button', className: 'btn--link', 'data-ls': 'again', text: '重聽' }),
        el('button', { type: 'button', className: 'btn--link btn--danger', 'data-ls': 'del', text: '刪除' }),
        r.models || r.localRows ? el('button', { type: 'button', className: 'btn btn--secondary btn--small ls-detail-btn', 'data-ls': 'detail' }, [icon('list'), document.createTextNode('詳細')]) : null,
        el('a', { className: 'ls-credit', href: '/faq#faq-listen', text: '辨識出處' })
      ]),
      audio
    ];
    box.replaceChildren.apply(box, body.filter(Boolean));
    if (M) { // 結果卡：每一列依序滑進來，聲譜上的標記一個個彈出（標記靠 left 定位，只動 scale）
      M.stagger(box.querySelectorAll('.ls-row'), { step: 45, frames: [{ opacity: 0, transform: 'translateX(-14px)' }, { opacity: 1, transform: 'none' }] });
      M.stagger(marks.children, { delay: 160, step: 30, max: 24, easing: M.E.pop, frames: [{ scale: 0 }, { scale: 1 }] });
    }
    function seek(t) {
      audio.currentTime = Math.max(0, Math.min(secs, t));
      audio.play().catch(function () {});
    }
    function sync() {
      var t = audio.currentTime || 0;
      head.style.left = Math.min(100, t / Math.max(0.1, secs) * 100) + '%';
      time.textContent = mmss(t) + '／' + mmss(secs);
      play.replaceChildren(icon(audio.paused ? 'play' : 'pause'));
      play.setAttribute('aria-label', audio.paused ? '播放' : '暫停');
    }
    audio.addEventListener('timeupdate', sync);
    audio.addEventListener('play', sync);
    audio.addEventListener('pause', sync);
    audio.addEventListener('ended', sync);
    box.onclick = function (e) {
      var b = e.target.closest('[data-t],[data-ls],[data-seg],[data-sp],.ls-play');
      if (!b) {
        var wave = e.target.closest('.ls-wave');
        if (wave) { var rc = wave.getBoundingClientRect(); seek((e.clientX - rc.left) / rc.width * secs); }
        return;
      }
      if (b === play) { if (audio.paused) audio.play().catch(function () {}); else audio.pause(); return; }
      if (b.hasAttribute('data-t')) { seek(Number(b.getAttribute('data-t'))); return; }
      if (b.hasAttribute('data-sp')) {
        var sp = (r.species || []).filter(function (x) { return x.sci === b.getAttribute('data-sp'); })[0];
        if (sp) { audio.pause(); var t = (sp.times || [sp.t0 || 0])[0] || 0; species({ sci: sp.sci, zh: sp.zh, tier: sp.tier, near: sp.near, t: t }, function () { seek(t); }); }
        return;
      }
      if (b.hasAttribute('data-seg')) { if (opts.onSegment) opts.onSegment(sound.segments[Number(b.getAttribute('data-seg'))]); return; }
      var k = b.getAttribute('data-ls');
      if (k === 'detail') { audio.pause(); detail(r, sound); return; }
      if (k === 'again' && opts.onAgain) { audio.pause(); opts.onAgain(); }
      if (k === 'del' && opts.onDelete) { audio.pause(); opts.onDelete(); }
    };
    requestAnimationFrame(function () {
      var pcm = sound.pcm, rate = sound.rate;
      if (pcm) { drawSpec(canvas, pcm, rate); return; }
      sound.blob.arrayBuffer().then(function (ab) { // 還原的草稿：從 WAV 讀回樣本
        var p = RiverEyeWav.pcmOf(ab);
        if (!p) return;
        sound.pcm = p.pcm;
        sound.rate = p.rate;
        drawSpec(canvas, p.pcm, p.rate);
      });
    });
    return { stop: function () { audio.pause(); } };
  }

  window.RiverEyeListen = { live: live, fromFile: fromFile, confirm: confirm, card: card, warm: warm, back: back, merge: merge, groupIcon: groupIcon, TIER: TIER, SOUND_NAME: SOUND_NAME, SOUND_ICON: SOUND_ICON,
    local: function () { return { state: Local.state, got: Local.got, total: Local.total }; }, species: species };
})();
