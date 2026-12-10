/* perm.js（window.RiverEyePerm）：定位、麥克風與相機的權限，各處共用同一套規則（都是實機踩到的坑）：
 * - Chromium（Chrome、Edge）把使用者看權限詢問的時間也算進定位的 timeout：第一次按「聽」時，還沒按「允許」定位就逾時了，
 *   允許了這次也拿不到位置。所以詢問中（permissions.query 是 prompt）不給 timeout，回答「允許」之後才開始算。
 *   App（WebView）的 permissions.query 一律回 prompt、timeout 照規格從允許之後才算，照傳；兩邊都另有上限，沒人回答也不會一直等。
 * - Edge 的 Web Speech 沒有權限時不會自己跳出詢問、直接 not-allowed：mic() 先用 getUserMedia 問。
 * - 被拒絕時一律「沒有○○權限」：App（5 版起）附「設定」直接開本 App 的權限頁，瀏覽器附「怎麼開」連到常見問題。
 * where(opts) → Promise<GeolocationPosition>，失敗 reject {code}（1 拒絕、2 拿不到、3 逾時）；
 * watch(ok, fail, opts) → 停止的函式；mic() → Promise<'granted'|'asked'|'denied'>；denied(kind) → 顯示並回傳那句話。
 * geoOK() → Promise<boolean>：定位早就允許了（現在看位置不會跳出詢問）；App 要 6 版起才問得到，舊版當沒有。 */
(function () {
  'use strict';
  var WV = /; wv\)|RiverEyeApp\//.test(navigator.userAgent);
  var NAME = { geo: '定位', mic: '麥克風', cam: '相機' };

  function state(name) {
    if (WV || !navigator.permissions || !navigator.permissions.query) return Promise.resolve(null);
    return navigator.permissions.query({ name: name }).catch(function () { return null; });
  }

  /* o：timeout（允許之後最多等幾毫秒拿到位置，預設 20 秒）、high（高精度，預設是）、maxAge（預設一分鐘）、cap（沒人回答詢問時最多等多久，預設兩分鐘） */
  function opts(o, asking) {
    return { enableHighAccuracy: o.high !== false, timeout: asking ? Infinity : o.timeout || 20000, maximumAge: o.maxAge == null ? 60000 : o.maxAge };
  }
  function where(o) {
    o = o || {};
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) { reject({ code: 2 }); return; }
      var done = false, timer = 0;
      function finish(f, v) { if (!done) { done = true; clearTimeout(timer); f(v); } }
      function arm(ms) { clearTimeout(timer); timer = setTimeout(function () { finish(reject, { code: 3 }); }, ms); }
      state('geolocation').then(function (st) {
        var asking = Boolean(st && st.state === 'prompt');
        arm(o.cap || 120000);
        if (asking) st.addEventListener('change', function () { if (st.state === 'granted') arm(o.timeout || 20000); });
        navigator.geolocation.getCurrentPosition(function (p) { finish(resolve, p); }, function (e) { finish(reject, e); }, opts(o, asking));
      });
    });
  }
  function watch(ok, fail, o) {
    o = o || {};
    var id = 0, stopped = false;
    state('geolocation').then(function (st) {
      if (stopped || !navigator.geolocation) return;
      id = navigator.geolocation.watchPosition(ok, fail, opts(o, Boolean(st && st.state === 'prompt')));
    });
    return function () { stopped = true; if (id) navigator.geolocation.clearWatch(id); id = 0; };
  }

  function geoOK() {
    if (!navigator.geolocation) return Promise.resolve(false);
    if (WV) return window.RiverEyeVoice && RiverEyeVoice.ask ? RiverEyeVoice.ask('geo-state', 6).then(function (d) { return Boolean(d && d.code === 'granted'); }) : Promise.resolve(false);
    return state('geolocation').then(function (st) { return Boolean(st && st.state === 'granted'); });
  }

  function mic() {
    return state('microphone').then(function (st) {
      if (!st || st.state === 'granted') return 'granted';
      if (st.state === 'denied' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return st.state === 'denied' ? 'denied' : 'granted';
      return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
        s.getTracks().forEach(function (t) { t.stop(); });
        return 'asked';
      }, function () { return 'denied'; });
    });
  }

  function denied(kind) {
    var text = '沒有' + NAME[kind] + '權限';
    var V = window.RiverEyeVoice, A = window.RiverEyeApp;
    if (A) A.toast(text, V && V.settings && V.settings(true)
      ? { label: '設定', run: function () { V.settings(); } }
      : { label: '怎麼開', run: function () { A.show('faq', { push: true, hash: '#faq-perm' }); } });
    return text;
  }

  window.RiverEyePerm = { where: where, watch: watch, mic: mic, denied: denied, geoOK: geoOK };
})();
