/* admin-users.js：帳號（/admin/users）。搜尋、行內修改（用戶名、手機、郵箱、管理員、示範帳號）、代重設密碼、撤銷登入、匯出 CSV。
 * 只送改過的欄位：只改手機時不會連帶重送郵箱清單。限制在伺服器（最後一個管理員、示範帳號不能是管理員、有回報的示範帳號不能取消…）。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc;
  var S = null;

  function row(u) {
    var initial = esc(String(u.username || '?').slice(0, 1));
    return '<details class="us-item" data-id="' + u.id + '"><summary><span class="us-av">' + (u.avatar_size ? '<img src="/api/users/' + u.id + '/avatar" alt="" loading="lazy">' : initial) + '</span>'
      + '<span class="us-name"><b>' + esc(u.username) + '</b><small>' + esc([u.phone, (u.emails || '').split(',').join('、')].filter(Boolean).join('・') || '沒有聯絡資料') + '</small></span>'
      + (u.is_admin ? '<span class="adm-chip is-brand">管理員</span>' : '') + (u.demo ? '<span class="adm-chip is-warn">示範</span>' : '')
      + '<span class="adm-chip">' + A.num(u.reports) + ' 則</span></summary>'
      + '<form class="adm-form" data-form><div class="adm-row2"><div class="field"><label>用戶名</label><input name="username" value="' + esc(u.username) + '" required maxlength="24"></div>'
      + '<div class="field"><label>手機</label><input name="phone" value="' + esc(u.phone) + '" inputmode="tel" placeholder="09xxxxxxxx"></div></div>'
      + '<div class="field"><label>郵箱（逗號分隔）</label><input name="emails" value="' + esc(u.emails || '') + '" inputmode="email"></div>'
      + '<div class="adm-acts"><label class="adm-check"><input type="checkbox" name="is_admin"' + (u.is_admin ? ' checked' : '') + '>管理員</label>'
      + '<label class="adm-check" title="示範帳號：紀錄只有自己看得到，新紀錄直接通過"><input type="checkbox" name="demo"' + (u.demo ? ' checked' : '') + '>示範帳號</label></div>'
      + '<p class="adm-note">建立於 ' + A.when(u.created_at) + '・目前登入中 ' + A.num(u.logins) + ' 個裝置</p>'
      + '<div class="adm-acts"><button type="submit" class="btn btn--primary grow">儲存</button><button type="button" class="btn btn--secondary" data-reset>重設密碼</button>'
      + '<button type="button" class="btn btn--secondary btn--danger" data-revoke' + (u.logins ? '' : ' disabled') + '>登出所有裝置</button></div></form></details>';
  }
  function load() {
    var p = new URLSearchParams({ limit: '200', order: 'desc' });
    if (S.q) p.set('q', S.q);
    return A.api('GET', '/api/users?' + p.toString()).then(function (rows) {
      if (!S) return;
      S.rows = rows;
      S.el.querySelector('[data-list]').innerHTML = rows.map(row).join('') || '<p class="adm-empty">沒有符合的帳號</p>';
    });
  }
  function user(id) { return S.rows.filter(function (u) { return u.id === id; })[0]; }
  function submit(event) {
    var f = event.target.closest('[data-form]');
    if (!f) return;
    event.preventDefault();
    var u = user(+f.closest('[data-id]').getAttribute('data-id')), body = {};
    ['username', 'phone', 'emails'].forEach(function (k) { var v = f[k].value.trim(); if (v !== String(u[k] || '')) body[k] = v; });
    if (f.is_admin.checked !== !!u.is_admin) body.is_admin = f.is_admin.checked;
    if (f.demo.checked !== !!u.demo) body.demo = f.demo.checked;
    if (!Object.keys(body).length) { A.toast('沒有修改'); return; }
    A.run(f.querySelector('[type="submit"]'), function () {
      return A.api('PUT', '/api/users/' + u.id, body).then(function () { A.toast('已儲存'); return load(); });
    }).catch(function () {});
  }
  function click(event) {
    var b = event.target.closest('[data-reset], [data-revoke]');
    if (!b) return;
    var u = user(+b.closest('[data-id]').getAttribute('data-id'));
    if (b.hasAttribute('data-reset')) {
      A.dialog({
        title: '替「' + u.username + '」重設密碼', ok: '重設',
        body: '<p class="adm-dlg-text">先確認是本人（例如當面或電話）。重設後這個帳號在所有裝置都會登出，要用新密碼重新登入。</p>'
          + '<div class="adm-form"><div class="field"><label for="usPw">新密碼（4–64 字）</label><input id="usPw" name="pw" type="password" minlength="4" maxlength="64" required autocomplete="new-password"></div>'
          + '<div class="field"><label for="usPw2">再輸入一次</label><input id="usPw2" name="pw2" type="password" required autocomplete="new-password"></div></div>',
        check: function (d) { return d.get('pw') === d.get('pw2') ? '' : '兩次輸入的密碼不一樣'; },
      }).then(function (data) {
        if (data) return A.api('POST', '/api/auth/reset', { user_id: u.id, password: data.get('pw') }).then(function () { A.toast('已重設密碼'); return load(); });
      }).catch(function (e) { A.toast(e.message); });
    } else {
      A.confirm('登出「' + u.username + '」的所有裝置？', '手機遺失或密碼外流時用。對方要重新登入。', '全部登出', true).then(function (ok) {
        if (ok) A.run(b, function () { return A.api('POST', '/api/admin/users/' + u.id + '/revoke', {}).then(function (r) { A.toast('已登出 ' + r.revoked + ' 個裝置'); return load(); }); }).catch(function () {});
      });
    }
  }

  A.sections.users = {
    mount: function (el) {
      S = { el: el, q: '', rows: [] };
      el.innerHTML = A.head('帳號', A.csvButton('users')) + '<div class="adm-filters"><input type="search" data-q placeholder="搜尋用戶名或手機" aria-label="搜尋帳號"></div><div class="us-list" data-list><p class="adm-wait"><span class="skel"></span></p></div>';
      el.addEventListener('submit', submit);
      el.onclick = click;
      el.oninput = function (event) {
        if (!event.target.matches('[data-q]')) return;
        clearTimeout(S.t);
        S.t = setTimeout(function () { S.q = event.target.value.trim(); load().catch(function () {}); }, 350);
      };
      load().catch(function (e) { el.querySelector('[data-list]').innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
    },
    unmount: function () {
      if (!S) return;
      S.el.removeEventListener('submit', submit);
      S.el.onclick = S.el.oninput = null;
      S = null;
    },
  };
})();
