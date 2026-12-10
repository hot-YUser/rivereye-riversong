/* align.js（window.RiverEyeAlign）：對準舊相片拍——同一個地點的今昔。
 * open({ id, at, bearing }) → Promise<{ file, bearing } | null>：全螢幕相機（getUserMedia，後鏡頭），疊上那則舊回報的第一張相片
 * （半透明、可以調、可以收起來），有羅盤時顯示現在朝哪個方向（舊相片有方向就一起顯示）；按快門把這一格存成 JPEG。
 * 拍下的相片交給 report.js 當成「剛拍的」（時間取現在、位置取裝置定位），回報帶 align_to 與 bearing，詳情的時光序列就連得起來。
 * 不支援相機（或沒給權限）就回 null，表單照常用一般的拍照。
 * 開著時佔一筆瀏覽紀錄，返回鍵先關它（app.js 的 popstate 問 back）：Chrome 的返回鍵會關掉 modal dialog，App 的 WebView 不會，會直接離開這一頁。 */
(function () {
  'use strict';
  var dlg = null, quit = null, swallow = false;

  function el(tag, cls, html) { var n = document.createElement(tag); if (cls) n.className = cls; if (html) n.innerHTML = html; return n; }
  function toast(t) { if (window.RiverEyeApp) RiverEyeApp.toast(t); }

  function compass(onHeading) {
    function read(e) {
      var h = e.webkitCompassHeading != null ? e.webkitCompassHeading : e.absolute && e.alpha != null ? 360 - e.alpha : null;
      if (h != null && isFinite(h)) onHeading((h % 360 + 360) % 360);
    }
    var type = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
    function go() { window.addEventListener(type, read); }
    // iOS 要在使用者按下的當下問權限（這裡是從「對準」按鈕一路同步呼叫進來的）
    if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') DeviceOrientationEvent.requestPermission().then(function (s) { if (s === 'granted') go(); }).catch(function () {});
    else go();
    return function () { window.removeEventListener(type, read); };
  }

  function open(old) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.resolve(null);
    var heading = null, stopCompass = compass(function (h) {
      heading = h;
      var b = dlg && dlg.querySelector('.align-dir');
      if (b) b.textContent = '朝 ' + Math.round(h) + '°' + (old.bearing != null ? '・舊照 ' + Math.round(old.bearing) + '°' : '');
    });
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false }).then(function (stream) {
      return new Promise(function (resolve) {
        if (dlg) dlg.remove();
        dlg = el('dialog', 'align');
        dlg.setAttribute('aria-label', '對準舊相片拍');
        var when = old.at ? new Date(old.at * 1000).toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '';
        dlg.innerHTML = '<video class="align-video" playsinline muted autoplay></video>'
          + '<img class="align-ghost" alt="" src="/api/reports/' + encodeURIComponent(old.id) + '/photo">'
          + '<div class="align-top"><button type="button" class="align-x i-x" aria-label="關閉"></button><span class="align-when">' + when + '</span><span class="align-dir"></span></div>'
          + '<div class="align-bar"><label class="align-fade"><span class="sr-only">舊相片的透明度</span><input type="range" min="0" max="90" value="45"></label>'
          + '<button type="button" class="align-shot" aria-label="拍照"><span></span></button>'
          + '<button type="button" class="align-eye" aria-pressed="true" aria-label="顯示舊相片"><span class="i i-compare"></span></button></div>';
        document.body.appendChild(dlg);
        var video = dlg.querySelector('video'), ghost = dlg.querySelector('.align-ghost'), done = false;
        video.srcObject = stream;
        video.play().catch(function () {});
        ghost.style.opacity = '.45';
        function finish(v) {
          if (done) return;
          done = true;
          stream.getTracks().forEach(function (t) { t.stop(); });
          stopCompass();
          if (dlg.open) dlg.close();
          dlg.remove();
          dlg = null;
          quit = null;
          if (history.state && history.state.align) { swallow = true; history.back(); }
          resolve(v);
        }
        dlg.addEventListener('cancel', function (e) { e.preventDefault(); finish(null); });
        dlg.querySelector('.align-x').addEventListener('click', function () { finish(null); });
        dlg.querySelector('input[type=range]').addEventListener('input', function () { ghost.style.opacity = String(this.value / 100); });
        dlg.querySelector('.align-eye').addEventListener('click', function () {
          var on = this.getAttribute('aria-pressed') !== 'true';
          this.setAttribute('aria-pressed', String(on));
          ghost.hidden = !on;
        });
        dlg.querySelector('.align-shot').addEventListener('click', function () {
          var w = video.videoWidth, h = video.videoHeight;
          if (!w || !h) return;
          var c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          c.getContext('2d').drawImage(video, 0, 0, w, h);
          if (window.RiverEyeApp) RiverEyeApp.buzz('tick');
          c.toBlob(function (blob) {
            if (!blob) { finish(null); return; }
            finish({ file: new File([blob], 'align-' + Date.now() + '.jpg', { type: 'image/jpeg', lastModified: Date.now() }), bearing: heading == null ? null : Math.round(heading * 10) / 10 });
          }, 'image/jpeg', 0.9);
        });
        quit = function () { finish(null); };
        dlg.showModal();
        history.pushState(Object.assign({}, history.state || {}, { align: 1 }), '', location.href);
      });
    }, function (e) {
      stopCompass();
      if (e && e.name === 'NotAllowedError' && window.RiverEyePerm) RiverEyePerm.denied('cam');
      else toast('這裡不能開相機，請用一般拍照');
      return null;
    });
  }

  function back() {
    if (swallow) { swallow = false; return true; }
    if (quit) { quit(); return true; } // 那一筆已經被返回鍵拿掉了，finish 不再 history.back()
    return false;
  }

  window.RiverEyeAlign = { open: open, back: back };
})();
