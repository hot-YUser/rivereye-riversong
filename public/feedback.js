/* feedback.js：意見回饋（後端 feedback.go）。
 *   open()：對整個網站的建議。對話框佔一筆瀏覽紀錄，app.js 的 popstate 先問 back()。入口在首頁頁尾、常見問題最後一題，秧仔在送出幾則紀錄後問一次。
 *   species(sec, d)：紀錄詳情的「辨識不對？」，在物種那一區展開一張小表單（紀錄詳情本身就是對話框，不再疊一個）。
 * 送出後秧仔道謝（牠不在就用通知）。 */
(function () {
  'use strict';
  function app() { return window.RiverEyeApp; }
  function esc(v) { return app().esc(v); }
  function ver() { var m = document.querySelector('meta[name="rivereye-shell"]'); return m ? m.content : ''; }
  function send(body) {
    var h = { 'Content-Type': 'application/json' };
    if (window.RiverEyeAuth) h = RiverEyeAuth.headers(h);
    body.ver = ver();
    body.page = location.pathname;
    return fetch('/api/feedback', { method: 'POST', headers: h, body: JSON.stringify(body) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error(d.error || (navigator.onLine === false ? '離線中，連線後再送' : '暫時送不出去，等一下再試'));
        return d;
      });
    }, function () { throw new Error(navigator.onLine === false ? '離線中，連線後再送' : '暫時送不出去，等一下再試'); });
  }
  function thanks() {
    var said = window.RiverEyeMascot && RiverEyeMascot.thanks && RiverEyeMascot.thanks();
    app().toast('收到了，謝謝你的建議', null, Boolean(said)); // 秧仔說了就只留給螢幕報讀器
  }
  function busy(btn, on) {
    btn.disabled = on;
    if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
  }

  /* ---------- 全站的建議 ---------- */
  var dlg = null, swallow = false;
  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'sp-dlg fb-dlg';
    dlg.setAttribute('aria-labelledby', 'fbTitle');
    dlg.innerHTML = '<button type="button" class="sp-x i-x" aria-label="關閉"></button>'
      + '<form class="fb-body" novalidate><h2 id="fbTitle">意見回饋</h2>'
      + '<div class="field"><label for="fbText">想跟我們說什麼？</label><textarea id="fbText" name="text" maxlength="1000" placeholder="哪裡卡住、哪裡看不懂、想要什麼功能，都可以寫"></textarea></div>'
      + '<div class="field"><label for="fbContact">聯絡方式 <span class="opt">選填</span></label><input id="fbContact" name="contact" maxlength="100" autocomplete="email" placeholder="想要我們回覆的話"></div>'
      + '<p class="fb-msg" role="status" aria-live="polite"></p>'
      + '<div class="fb-acts"><button type="submit" class="btn btn--primary">送出</button></div></form>';
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) { if (e.target === dlg || e.target.closest('.sp-x')) dlg.close(); });
    dlg.addEventListener('close', function () { if (history.state && history.state.fb) { swallow = true; history.back(); } });
    dlg.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target, btn = f.querySelector('[type="submit"]'), msg = f.querySelector('.fb-msg'), text = f.text.value.trim();
      if (text.length < 2) { msg.textContent = '寫一點想說的話'; f.text.focus(); return; }
      busy(btn, true);
      msg.textContent = '';
      send({ kind: 'site', text: text, contact: f.contact.value.trim() }).then(function () {
        f.reset();
        dlg.close();
        thanks();
      }, function (err) { msg.textContent = err.message; }).then(function () { busy(btn, false); });
    });
  }
  function open() {
    if (!dlg) build();
    if (dlg.open) return;
    dlg.querySelector('.fb-msg').textContent = '';
    dlg.showModal();
    history.pushState(Object.assign({}, history.state || {}, { fb: 1 }), '', location.href);
    var M = window.RiverEyeMotion;
    if (M) M.go(dlg, [{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], { duration: M.T.base, easing: M.E.out, key: 'enter' });
    setTimeout(function () { dlg.querySelector('textarea').focus({ preventScroll: true }); }, 60);
  }
  function back() { // app.js 的 popstate 先問：自己關掉時退回的那一筆、或開著時按了返回鍵
    if (swallow) { swallow = false; return true; }
    if (dlg && dlg.open) { dlg.close(); return true; } // 那一筆已經退掉了，close 不會再退一次
    return false;
  }

  /* ---------- 紀錄詳情的「辨識不對？」：選哪一個不對、寫應該是什麼（不知道可以空白） ---------- */
  function species(sec, d) {
    var list = (d.species || []).filter(function (s) { return s.tier !== 'rejected'; });
    if (!sec || !list.length || sec.querySelector('.fb-sp')) return;
    var form = document.createElement('form');
    form.className = 'fb-sp';
    form.noValidate = true;
    form.innerHTML = '<p class="fb-sp-q">哪一個不對？</p><div class="fb-sp-pick" role="radiogroup">' + list.slice(0, 8).map(function (s, i) {
      return '<label><input type="radio" name="sci" value="' + esc(s.sci) + '"' + (i ? '' : ' checked') + '><span>' + esc(s.zh || s.sci) + '</span></label>';
    }).join('') + '</div><div class="field"><label for="fbSpText">應該是什麼？ <span class="opt">不知道可以空白</span></label><input id="fbSpText" name="text" maxlength="200" placeholder="例如：乾掉的魚"></div>'
      + '<p class="fb-msg" role="status" aria-live="polite"></p><div class="fb-acts"><button type="button" class="btn btn--secondary btn--small" data-fb="x">取消</button><button type="submit" class="btn btn--primary btn--small">送出</button></div>';
    sec.appendChild(form);
    form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    form.addEventListener('click', function (e) { if (e.target.closest('[data-fb="x"]')) form.remove(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('[type="submit"]'), msg = form.querySelector('.fb-msg'), sci = (form.querySelector('[name="sci"]:checked') || {}).value;
      if (!sci) return;
      busy(btn, true);
      send({ kind: 'species', report: Number(d.id), sci: sci, text: form.text.value.trim() }).then(function () {
        form.innerHTML = '<p class="fb-done"><span class="i i-check"></span>收到了，管理員確認後會修正</p>'; // 紀錄詳情蓋在秧仔上面，這裡就是道謝
      }, function (err) { msg.textContent = err.message; busy(btn, false); });
    });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-feedback]');
    if (b) { e.preventDefault(); open(); }
  });

  window.RiverEyeFeedback = { open: open, back: back, species: species };
})();
