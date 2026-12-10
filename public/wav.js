/* wav.js（window.RiverEyeWav）：錄音與 WAV 編碼。
 * record({ onLevel(0–1), onTick(秒), onData(片段, 取樣率), analyser, rate }) → Promise<控制器>：
 *   { stop() → Promise<{ blob, secs, pcm, rate }>, cancel(), analyser, rate, finished, max }。
 *   getUserMedia 關掉降噪、回音消除與自動增益（要錄到真的環境聲，給物種辨識聽）；以裝置原生的取樣率收音
 *   （iOS 的 AudioContext 不一定照辦指定的取樣率），停止時才換成 rate（記錄用 32 kHz：Perch 的原生取樣率，
 *   BirdNET 只看到 15 kHz，32 kHz 不損失、比 48 kHz 小三分之一）。最長 60 秒，到了自動停。
 *   onData 收即時的原始片段（聆聽時每 5 秒送一段去辨識）；analyser＝true 時另接一個 AnalyserNode（即時聲譜）。
 *   用 AudioWorklet 收 PCM（模組以 Blob 網址載入，不另開檔）；不支援時退回 ScriptProcessor。
 * toRate(樣本, 原取樣率, 目標取樣率) → Promise<Float32Array>：OfflineAudioContext 重新取樣（有抗混疊）；沒有就退回平均。
 * wav(樣本, 取樣率) → WAV Blob（16 位元單聲道）；pcmOf(ArrayBuffer) → { pcm, rate }（只讀 16 位元 PCM）。
 * encode(片段, 原取樣率, 目標取樣率) → WAV Blob：語音辨識的 Azure 路徑要 16 kHz（平均降取樣，語音夠用）。 */
(function () {
  'use strict';
  var MAX_SECONDS = 60;

  function wav(samples, rate) {
    var buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (var i = 0, o = 44; i < samples.length; i++, o += 2) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  /* 16 位元 PCM WAV（單聲道或雙聲道，雙聲道取平均）→ 樣本；不是就回 null。 */
  function pcmOf(ab) {
    var v = new DataView(ab), u = new Uint8Array(ab);
    function id(o) { return String.fromCharCode(u[o], u[o + 1], u[o + 2], u[o + 3]); }
    if (ab.byteLength < 44 || id(0) !== 'RIFF' || id(8) !== 'WAVE') return null;
    var ch = 1, rate = 0, bits = 0;
    for (var off = 12; off + 8 <= ab.byteLength;) {
      var name = id(off), size = v.getUint32(off + 4, true), body = off + 8;
      if (body + size > ab.byteLength) size = ab.byteLength - body;
      if (name === 'fmt ') { ch = v.getUint16(body + 2, true); rate = v.getUint32(body + 4, true); bits = v.getUint16(body + 14, true); }
      if (name === 'data') {
        if (bits !== 16 || !rate) return null;
        var n = Math.floor(size / 2 / ch), out = new Float32Array(n);
        for (var i = 0; i < n; i++) {
          var s = 0;
          for (var c = 0; c < ch; c++) s += v.getInt16(body + (i * ch + c) * 2, true);
          out[i] = s / ch / 32768;
        }
        return { pcm: out, rate: rate };
      }
      off = body + size + (size % 2);
    }
    return null;
  }

  function join(chunks) {
    var n = chunks.reduce(function (t, c) { return t + c.length; }, 0), out = new Float32Array(n), o = 0;
    chunks.forEach(function (c) { out.set(c, o); o += c.length; });
    return out;
  }

  /* 降取樣：每個輸出樣本取對應區間的平均（語音夠用，也順便濾掉一點高頻）。 */
  function resample(x, from, to) {
    if (from === to) return x;
    var n = Math.floor(x.length * to / from), out = new Float32Array(n), r = from / to;
    for (var i = 0; i < n; i++) {
      var a = Math.floor(i * r), b = Math.max(a + 1, Math.floor((i + 1) * r)), s = 0;
      for (var j = a; j < b && j < x.length; j++) s += x[j];
      out[i] = s / (b - a);
    }
    return out;
  }

  /* 重新取樣（瀏覽器內建、有抗混疊）：辨識模型看得到 12 kHz 以上的鳥鳴，平均法會把高頻摺回來。 */
  function toRate(x, from, to) {
    if (from === to || !x.length) return Promise.resolve(x);
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return Promise.resolve(resample(x, from, to));
    try {
      var ctx = new OAC(1, Math.max(1, Math.round(x.length * to / from)), to);
      var buf = ctx.createBuffer(1, x.length, from);
      buf.getChannelData(0).set(x);
      var src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start();
      var done = ctx.startRendering();
      if (!done || !done.then) return Promise.resolve(resample(x, from, to)); // 舊版 Safari 的 callback 版本
      return done.then(function (out) { return out.getChannelData(0); }, function () { return resample(x, from, to); });
    } catch (_) { return Promise.resolve(resample(x, from, to)); }
  }

  function encode(chunks, from, to) { return wav(resample(join(chunks), from, to || from), to || from); }

  var WORKLET = 'registerProcessor("rivereye-rec",class extends AudioWorkletProcessor{process(i){var c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}})';

  async function record(opts) {
    opts = opts || {};
    var stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    var Ctx = window.AudioContext || window.webkitAudioContext;
    var ctx = new Ctx(), chunks = [], total = 0, done = false, node = null, stopNow = null, peak = 0, analyser = null;
    if (ctx.state === 'suspended') await ctx.resume().catch(function () {});
    var src = ctx.createMediaStreamSource(stream), rate = ctx.sampleRate, max = rate * MAX_SECONDS;
    function take(c) {
      if (done) return;
      var room = max - total;
      if (c.length > room) c = c.subarray(0, room);
      chunks.push(c);
      total += c.length;
      for (var i = 0; i < c.length; i += 64) peak = Math.max(peak, Math.abs(c[i]));
      if (opts.onData) opts.onData(c, rate);
      if (total >= max && stopNow) stopNow();
    }
    if (ctx.audioWorklet && window.AudioWorkletNode) {
      try {
        var url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
        await ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        node = new AudioWorkletNode(ctx, 'rivereye-rec');
        node.port.onmessage = function (e) { take(e.data); };
      } catch (_) { node = null; }
    }
    if (!node) {
      node = ctx.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = function (e) { take(new Float32Array(e.inputBuffer.getChannelData(0))); };
    }
    src.connect(node);
    if (opts.analyser) {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      analyser.minDecibels = -100; // 戶外的鳥鳴常在 -60 dB 上下：窗開大一點，再由畫面加對比
      analyser.maxDecibels = -25;
      src.connect(analyser);
    }
    var mute = ctx.createGain();
    mute.gain.value = 0; // 接到輸出才會跑，但不放出聲音
    node.connect(mute);
    mute.connect(ctx.destination);
    var timer = setInterval(function () {
      if (opts.onLevel) opts.onLevel(Math.min(1, peak * 1.6));
      peak = 0;
      if (opts.onTick) opts.onTick(total / rate);
    }, 100);
    function release() {
      done = true;
      clearInterval(timer);
      try { src.disconnect(); node.disconnect(); if (analyser) analyser.disconnect(); } catch (_) {}
      stream.getTracks().forEach(function (t) { t.stop(); });
      ctx.close().catch(function () {});
    }
    var finished = new Promise(function (resolve) {
      stopNow = function () {
        if (done) return;
        release();
        var all = join(chunks), want = opts.rate || rate;
        toRate(all, rate, want).then(function (pcm) {
          resolve({ blob: wav(pcm, want), secs: Math.round(pcm.length / want * 10) / 10, pcm: pcm, rate: want });
        });
      };
    });
    return {
      stop: function () { stopNow(); return finished; },
      cancel: function () { if (!done) release(); },
      finished: finished,
      analyser: analyser,
      rate: rate,
      max: MAX_SECONDS
    };
  }

  window.RiverEyeWav = { record: record, encode: encode, wav: wav, pcmOf: pcmOf, toRate: toRate, MAX: MAX_SECONDS };
})();
