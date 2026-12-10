/* voice.js（window.RiverEyeVoice）：按住講話，邊講邊出字。bind(按鈕, { start(), text(目前的整段文字, 是否定案), end(定案文字, 按住幾毫秒), fail(原因, 種類) })；
 * can()：這台有沒有任何一條語音辨識的路（Promise）；say：朗讀（見最後一段）；settings()：App 的權限設定頁。
 * 依序試：
 *   1. 瀏覽器的 Web Speech（Chrome 送到 Google、Safari 送到 Apple）。只看物件在不在不準：iPhone 加入主畫面、LINE 等 App 內建瀏覽器、
 *      Android 的 WebView 都有物件卻不能用。所以實際啟動，收到 audiostart 才算支援；啟動就失敗（不是權限、麥克風或網路的問題）
 *      連續兩次才記住這台不支援（一次可能只是剛好，記錯了這台就再也不能用說的）。
 *      還沒問過麥克風權限時先用 getUserMedia 問（perm.js 的 mic()）：Edge 的 Web Speech 不會自己跳出詢問。
 *   2. 聽見河唱 Android App（2 版起）的系統語音辨識（App 以 WebMessage 交給頁面一個通道、訊息是 JSON 字串，見 android/MainActivity.java）。
 *   3. Azure 語音（伺服器 /api/speech/status 回 on 才用；錄 16 kHz 的 WAV 交給 /api/speech/azure，放開後一次辨識）。
 *   4. 都不行：提示改用手機鍵盤上的麥克風。
 * 按住（指標按下）開始、放開結束；鍵盤的 Enter／空白鍵是按一下開始、再按一下結束。 */
(function () {
  'use strict';
  var KEY = 'rivereye-voice';
  var UA = navigator.userAgent;
  var IOS = /iP(hone|ad|od)/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
  var ANDROID = /Android/.test(UA);
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var native = null; // App 給的通道
  var nativeSpeech = null; // 目前的語音辨識收 App 訊息的函式
  var replies = {}; // ask()：等 App 回同一個 type 的那則
  var azure = null;  // /api/speech/status 的結果（Promise）

  function no(kind) { try { return localStorage.getItem(KEY + '-' + kind) === 'no'; } catch (_) { return false; } }
  function mark(kind) { try { localStorage.setItem(KEY + '-' + kind, 'no'); } catch (_) {} }
  function strike(kind) { // 連續第二次啟動就失敗才記成不支援
    try {
      var n = +(localStorage.getItem(KEY + '-' + kind + '-n') || 0) + 1;
      localStorage.setItem(KEY + '-' + kind + '-n', String(n));
      if (n >= 2) mark(kind);
    } catch (_) {}
  }
  function clean(kind) { try { localStorage.removeItem(KEY + '-' + kind + '-n'); } catch (_) {} }

  /* Web Speech 已知不能用的環境：iOS 主畫面版（WebKit bug 225298）、iOS 上 Safari 以外的瀏覽器與 App 內建瀏覽器、Android WebView。 */
  function speechOK() {
    if (!SR || no('web')) return false;
    if (IOS && (navigator.standalone === true || /CriOS|FxiOS|EdgiOS|Line\/|FBAN|FBAV|Instagram|MicroMessenger/.test(UA))) return false;
    if (/; wv\)/.test(UA) || /RiverEyeApp\//.test(UA)) return false;
    return true;
  }

  /* App 的通道：MainActivity 頁面載入後以 postWebMessage 送一個 port（主框架、origin 是空字串，iframe 假冒不了）。
   * 訊息依 type 分給語音辨識（partial／final／end／error）與朗讀（tts-done）。 */
  window.addEventListener('message', function (event) {
    if (event.origin !== '' || event.data !== 'rivereye-native' || !event.ports || !event.ports[0]) return;
    native = event.ports[0];
    native.onmessage = function (e) {
      var d = {};
      try { d = JSON.parse(e.data) || {}; } catch (_) {}
      if (d.type === 'tts-done') { ttsDone(d.id); return; }
      if (replies[d.type]) { var f = replies[d.type]; delete replies[d.type]; f(d); return; }
      if (nativeSpeech) nativeSpeech(d);
    };
    native.start();
  });

  function azureOK() {
    if (no('azure')) return Promise.resolve(false);
    if (!azure) azure = fetch('/api/speech/status', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (d) { return Boolean(d && d.on); }, function () { return false; });
    return azure;
  }

  /* ---------- 1. Web Speech ---------- */
  function webSession(h) {
    var rec = new SR(), started = false, holding = true, done = '', live = '', ended = false;
    rec.lang = 'zh-TW';
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    rec.onaudiostart = function () { started = true; clean('web'); };
    /* 每次都從頭重組這一輪的文字。桌機與 iOS：一段一段接起來。Android 的 Chrome（實機 Chrome 155）不一樣：每一段都是到目前為止的整句，
     * 還會回頭改前面的字（「幫我去顧今天早上」→「幫我記錄今天早上在永安橋」），中間夾著很多空白的段落——取最後一段不是空白的。
     * done＝之前幾輪（會自己停、還按著就重開）的文字。 */
    rec.onresult = function (e) {
      var text = '';
      for (var i = 0; i < e.results.length; i++) {
        var t = e.results[i][0].transcript;
        if (!ANDROID) text += t;
        else if (t.trim()) text = t;
      }
      live = text;
      h.text(done + live, false);
    };
    rec.onerror = function (e) {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'not-allowed' && started) return;
      ended = true;
      // 權限被拒是使用者的決定、麥克風被占用與網路是一時的：都不記成不支援。service-not-allowed 是這個環境根本不給用
      if (e.error === 'service-not-allowed' && !started) { mark('web'); h.fallback(); return; }
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { h.denied(); return; }
      if (e.error === 'audio-capture') { h.fail('麥克風暫時不能用'); return; }
      if (e.error === 'network') { h.fail('語音辨識連不上網路'); return; }
      if (!started) { strike('web'); h.fallback(); return; }
      h.fail('語音辨識中斷了');
    };
    rec.onend = function () {
      if (ended) return;
      if (holding && started) { try { done += live; live = ''; rec.start(); return; } catch (_) {} } // iOS 的連續模式會自己停：還按著就接著聽
      ended = true;
      if (!started && holding) { strike('web'); h.fallback(); return; } // 還按著卻沒開始收音：這裡可能不能用
      h.end((done + live).trim()); // 一按就放開（還沒開始收音）就是空的
    };
    try { rec.start(); } catch (_) { strike('web'); h.fallback(); return null; }
    return { stop: function () { holding = false; try { rec.stop(); } catch (_) {} } };
  }

  /* ---------- 2. App 的系統語音辨識 ---------- */
  function nativeSession(h) {
    var text = '', over = false;
    nativeSpeech = function (d) {
      if (over) return;
      if (d.type === 'partial' || d.type === 'final') { text = d.text || ''; h.text(text, d.type === 'final'); }
      else if (d.type === 'end') { over = true; nativeSpeech = null; h.end((d.text || text).trim()); }
      else if (d.type === 'error') {
        over = true;
        nativeSpeech = null;
        if (d.code === 'unavailable') { mark('native'); h.fallback(); return; }
        if (d.code === 'permission') { h.denied(); return; }
        if (d.code === 'granted') { h.ready(); return; } // 系統剛問完權限（詢問打斷了這次按住）：再按一次
        h.fail('語音辨識中斷了');
      }
    };
    native.postMessage(JSON.stringify({ type: 'speech-start' }));
    return { stop: function () { native.postMessage(JSON.stringify({ type: 'speech-stop' })); } };
  }

  /* ---------- 3. Azure：錄 16 kHz 單聲道，放開後送伺服器 ---------- */
  function azureSession(h) {
    var stream = null, ctx = null, node = null, chunks = [], stopped = false, rate = 16000;
    var t0 = Date.now();
    navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(function (s) {
      if (stopped) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      stream = s;
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      var src = ctx.createMediaStreamSource(s);
      node = ctx.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = function (e) {
        chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        if (Date.now() - t0 > 59000) session.stop();
      };
      src.connect(node);
      node.connect(ctx.destination);
      h.text('（錄音中…放開後辨識）', false);
    }, function (e) {
      stopped = true;
      if (e && e.name === 'NotAllowedError') h.denied();
      else h.fail('麥克風暫時不能用');
    });
    var session = {
      stop: function () {
        if (stopped) return;
        stopped = true;
        var inRate = ctx ? ctx.sampleRate : rate;
        if (node) node.disconnect();
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        if (ctx) ctx.close().catch(function () {});
        if (!chunks.length) { h.end(''); return; }
        h.text('（辨識中…）', false);
        var wav = window.RiverEyeWav ? RiverEyeWav.encode(chunks, inRate, rate) : null;
        if (!wav) { h.fail('這個瀏覽器不能錄音'); return; }
        var hd = window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {};
        hd['Content-Type'] = 'audio/wav';
        try { hd['X-Chat-Anon'] = localStorage.getItem('rivereye-chat-anon') || ''; } catch (_) {}
        fetch('/api/speech/azure', { method: 'POST', body: wav, headers: hd }).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) {
            if (!r.ok) throw new Error(d.error || '語音辨識失敗');
            h.end(String(d.text || '').trim());
          });
        }).catch(function (e) { h.fail(e.message || '語音辨識失敗'); });
      }
    };
    return session;
  }

  /* 這台有沒有任何一條路：Web Speech、App（2 版起；通道在頁面載入後才送來，看 UA 就知道會有）、Azure。
   * 都沒有時，呼叫端把麥克風鈕藏起來，不留一顆按了只會失敗的按鈕。 */
  var APP = /RiverEyeApp\/(\d+)/.exec(UA);
  function can() {
    if (speechOK() || ((native || (APP && +APP[1] >= 2)) && !no('native'))) return Promise.resolve(true);
    return azureOK().then(function (on) { return on && Boolean(navigator.mediaDevices && window.RiverEyeWav); });
  }

  /* 依序挑一條能用的路；fallback 時換下一條。 */
  function begin(h) {
    if (speechOK()) return webSession(h);
    if (native && !no('native')) return nativeSession(h);
    return null;
  }

  /* cb.fail(那句話, 種類)：perm＝「沒有麥克風權限」已經以附「設定／怎麼開」的通知顯示過，呼叫端不必再通知；again＝剛允許麥克風（詢問打斷了這次按住），請再按一次。 */
  function bind(button, cb) {
    var session = null, holding = false, asking = false, t0 = 0;
    function busy(on) {
      button.classList.toggle('is-listening', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var h = {
      text: function (t, fin) { cb.text(t, fin); },
      end: function (t) { session = null; busy(false); cb.end(t, Date.now() - t0); },
      fail: function (msg) { session = null; busy(false); cb.fail(msg, ''); },
      denied: function () { session = null; busy(false); cb.fail(window.RiverEyePerm ? RiverEyePerm.denied('mic') : '沒有麥克風權限', window.RiverEyePerm ? 'perm' : ''); },
      ready: function () { session = null; busy(false); cb.fail('按住麥克風說話', 'again'); },
      fallback: function () {
        session = null;
        if (holding && native && !no('native')) { session = nativeSession(h); return; }
        azureOK().then(function (on) {
          if (on && holding && navigator.mediaDevices && window.RiverEyeWav) { session = azureSession(h); return; }
          busy(false);
          cb.fail(IOS ? '這裡不能語音輸入，請用鍵盤上的麥克風（或改用 Safari）' : '這個瀏覽器不能語音輸入，請用鍵盤上的麥克風');
        });
      }
    };
    function go() {
      session = begin(h);
      if (!session) h.fallback();
    }
    function start() {
      if (session || asking) return;
      say.stop(); // 正在念的先停：麥克風才不會收進去
      holding = true;
      t0 = Date.now();
      cb.start();
      busy(true);
      if (!speechOK() || !window.RiverEyePerm) { go(); return; }
      asking = true;
      RiverEyePerm.mic().then(function (st) {
        asking = false;
        if (st === 'denied') h.denied();
        else if (st === 'asked') h.ready();
        else if (!holding) h.end(''); // 一按就放開：當成點一下
        else go();
      });
    }
    function stop() {
      holding = false;
      say.unlock(); // 放開是手勢：iOS 之後才念得出來
      if (session) session.stop();
    }
    button.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || button.disabled) return;
      e.preventDefault();
      try { button.setPointerCapture(e.pointerId); } catch (_) {}
      start();
    });
    button.addEventListener('pointerup', stop);
    button.addEventListener('pointercancel', stop);
    // 按住時擋掉長按選字與選單（整頁）：按麥克風打開的面板蓋到手指下面時，長按落在面板的字上，
    // Chromium 開始選字、送出 pointercancel，按住半秒錄音就斷了（實機）
    function guard(e) { if (holding) e.preventDefault(); }
    document.addEventListener('selectstart', guard, true);
    document.addEventListener('contextmenu', guard, true);
    button.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    button.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (session) stop(); else start();
    });
    button.addEventListener('click', function (e) { e.preventDefault(); });
    return { stop: stop };
  }

  /* ---------- 朗讀 ----------
   * 瀏覽器的 speechSynthesis（挑 zh-TW 的聲音，沒有就用其他中文的）；App（4 版起）的 WebView 沒有，交給系統的 TextToSpeech（tts-speak／tts-stop）。
   * 一句一個 utterance（Chrome 念長句會被截斷）：feed 串流的文字、湊滿一句就念，end 把剩下的念完；start(完畢) 的完畢在念完或被停掉時叫一次。
   * iOS 要在使用者的手勢裡先念過一次才放行：放開麥克風、按送出時呼叫 unlock()。 */
  var synth = window.speechSynthesis, zh = null, gen = 0, pending = 0, buf = '', closed = true, done = null, ttsSeq = 0, ttsWait = {};
  var APP_TTS = Boolean(APP && +APP[1] >= 4);
  function pickVoice() {
    var list = synth ? synth.getVoices() || [] : [];
    // 語系的寫法各家不同：zh-TW、cmn-Hant-TW、Android 的 zh_TW_#Hant
    function find(re) { return list.filter(function (v) { return re.test(String(v.lang).replace(/_/g, '-')); })[0]; }
    zh = find(/^(zh|cmn)(-Hant)?-TW\b/i) || find(/^(zh|cmn)-.*Hant/i) || find(/^(zh|cmn)\b/i) || null;
    return list.length;
  }
  if (synth && !APP_TTS) {
    pickVoice();
    if (synth.addEventListener) synth.addEventListener('voiceschanged', pickVoice);
  }
  // 聲音清單還沒載好（數量 0）時先當成可以，念的時候指定 zh-TW 讓瀏覽器挑
  function sayOK() { return APP_TTS || Boolean(synth && (zh || !pickVoice())); }
  function finish() {
    if (!closed || pending > 0 || !done) return;
    var cb = done;
    done = null;
    cb();
  }
  function ttsDone(id) {
    if (!ttsWait[id]) return;
    delete ttsWait[id];
    pending--;
    finish();
  }
  function speakOne(t) {
    t = t.replace(/\s+/g, ' ').trim();
    if (!/[\p{L}\p{N}]/u.test(t)) return;
    if (APP_TTS) {
      if (!native) return;
      var id = ++ttsSeq;
      ttsWait[id] = true;
      pending++;
      native.postMessage(JSON.stringify({ type: 'tts-speak', text: t, id: id }));
      return;
    }
    if (!synth) return;
    var u = new SpeechSynthesisUtterance(t), mine = gen;
    if (zh) u.voice = zh;
    u.lang = zh ? zh.lang : 'zh-TW';
    u.onend = u.onerror = function () { if (mine !== gen) return; pending--; finish(); };
    pending++;
    synth.speak(u);
  }
  function flush(all) {
    var re = /[^。！？!?；;\n]*[。！？!?；;\n]+/g, m, used = 0;
    while ((m = re.exec(buf))) { speakOne(m[0]); used = re.lastIndex; }
    buf = buf.slice(used);
    if (buf.length > 120) { // 很長還沒有句號：在最後一個逗號斷開
      var cut = Math.max(buf.lastIndexOf('，'), buf.lastIndexOf(','));
      if (cut > 20) { speakOne(buf.slice(0, cut + 1)); buf = buf.slice(cut + 1); }
    }
    if (all) { speakOne(buf); buf = ''; }
  }
  function stopSay() {
    gen++;
    pending = 0;
    buf = '';
    closed = true;
    ttsWait = {};
    if (APP_TTS) { if (native) native.postMessage(JSON.stringify({ type: 'tts-stop' })); }
    else if (synth && (synth.speaking || synth.pending)) synth.cancel();
    finish();
  }
  var say = {
    ok: sayOK,
    unlock: function () {
      if (APP_TTS || !synth || say.unlocked) return;
      try { var u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); say.unlocked = true; } catch (_) {}
    },
    start: function (onDone) { stopSay(); closed = false; done = onDone || function () {}; },
    feed: function (text) { if (closed || !text) return; buf += text; flush(false); },
    end: function () { if (closed) return; flush(true); closed = true; finish(); },
    stop: stopSay,
    busy: function () { return Boolean(done); }
  };

  /* App（5 版起）：打開本 App 在系統設定裡的權限頁（perm.js 的「設定」）。check＝只問有沒有這條路。 */
  function settings(check) {
    if (!native || !APP || +APP[1] < 5) return false;
    if (!check) native.postMessage(JSON.stringify({ type: 'settings' }));
    return true;
  }

  /* 問 App 一件事（geo-state：定位給了沒，6 版起）：回 App 的那則訊息；舊版、不是 App 或沒回應回 null。 */
  function ask(type, since) {
    if (!native || !APP || +APP[1] < since) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var old = replies[type];
      replies[type] = function (d) { if (old) old(d); resolve(d); };
      native.postMessage(JSON.stringify({ type: type }));
      setTimeout(function () { if (replies[type]) { delete replies[type]; resolve(null); } }, 1500);
    });
  }

  window.RiverEyeVoice = { bind: bind, can: can, say: say, settings: settings, ask: ask };
})();
