/* account.js：登入、註冊與我的帳號三頁的表單。登入狀態來自 auth.js 的 rivereye:auth 廣播；頭像處理交給 photo.js。
 * 只有登入身分改變時才整頁重繪；同一身分的資料更新只改相關的部分，正在輸入的內容與訊息不會被洗掉。
 * 網路或伺服器失敗一律保留輸入與登入狀態；只有 401 才視為登入失效。
 * 登入、註冊、登出成功即換頁（回原頁或首頁），結果以下一頁的通知呈現。 */
(function () {
'use strict';
var Auth = window.RiverEyeAuth;
var esc = Auth.esc;
var drawn = null;    // 目前畫面對應的身分
var fields = {};     // 帳號頁各欄位最後一次由伺服器資料填入的值
var emails = [];     // 伺服器上目前的郵箱（移除時以它為準送出整組）
var leaving = false; // 已決定換頁：之後的登入狀態廣播不再重繪或轉址
var ADMIN_PAGE = /^\/(admin|users|meta|sql)(?:[/?#]|$)/;

function $(id) { return document.getElementById(id); }
function busy(button, on) { // 處理中：停用加 aria-busy（聲波，不像停用那樣變淡）
  button.disabled = on;
  if (on) button.setAttribute('aria-busy', 'true'); else button.removeAttribute('aria-busy');
}

function say(id, text, ok) {
  var el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = 'form-msg ' + (ok ? 'ok' : 'err');
}

function toast(text) {
  if (window.RiverEyeApp) RiverEyeApp.toast(text);
}

/* 換頁；message 在下一頁以通知顯示。replace：不留下這一頁的上一頁紀錄（已登入卻開到登入頁）。 */
function leave(path, message, replace) {
  leaving = true;
  if (message && window.RiverEyeApp) RiverEyeApp.toastLater(message);
  if (replace) location.replace(path);
  else location.href = path;
}

/* 後端錯誤頁可能不是 JSON（代理錯誤）：先讀文字再解析，失敗也帶回簡短訊息。 */
async function call(path, body) {
  var form = body instanceof FormData;
  var r = await fetch(path, {
    method: 'POST',
    headers: Auth.headers(form ? {} : { 'Content-Type': 'application/json' }),
    body: form ? body : JSON.stringify(body)
  });
  var text = await r.text();
  var data;
  try { data = JSON.parse(text); } catch (_) { data = null; }
  return { ok: r.ok, status: r.status, data: data || { error: text.slice(0, 120) || 'HTTP ' + r.status } };
}

function offline() { return '連線失敗，請稍後再試'; }

/* 密碼長度以 UTF-8 位元組計，與後端一致（4–64）。 */
function passProblem(pw) {
  var n = new TextEncoder().encode(String(pw || '')).length;
  return n < 4 ? '密碼至少 4 碼' : n > 64 ? '密碼太長' : '';
}

/* 用戶名不可像手機或郵箱（後端同規則，避免冒用他人的登入識別）。 */
function nameProblem(name) {
  var n = Array.from(name).length;
  if (n < 2 || n > 24) return '用戶名須為 2–24 字';
  if (name.indexOf(':') >= 0) return '用戶名不可含冒號';
  if (name.indexOf('@') >= 0 || /^09\d{8}$/.test(name)) return '用戶名不可使用手機或郵箱格式';
  return '';
}

/* 登入後要回去的頁面：只接受本站路徑（以 URL 解析比對來源，擋 //、反斜線等外站寫法）。 */
function nextPath() {
  var next = new URLSearchParams(location.search).get('next');
  if (!next) return '';
  try {
    var url = new URL(next, location.origin);
    return url.origin === location.origin ? url.pathname + url.search + url.hash : '';
  } catch (_) { return ''; }
}

/* 登入後的去處：原頁（後台頁只給管理員），沒有原頁就到 fallback。 */
function landing(isAdmin, fallback) {
  var next = nextPath();
  return next && (isAdmin || !ADMIN_PAGE.test(next)) ? next : fallback;
}

function unverifiedNote(u) {
  return '<div class="notice notice--warning">連線異常，無法確認「' + esc(u.username || '') + '」的登入狀態</div>';
}

/* ---------- /login ---------- */
function renderLogin(box, u) {
  if (u && !u.unverified) { leave(landing(u.is_admin, '/account'), '', true); return; }
  box.innerHTML = (u ? unverifiedNote(u) : '') + '<form id="loginForm" novalidate>'
    + '<div class="field"><label for="l-login">手機、郵箱或用戶名</label><input id="l-login" autocomplete="username"></div>'
    + '<div class="field"><label for="l-password">密碼</label><input id="l-password" type="password" autocomplete="current-password"></div>'
    + '<p class="form-msg" id="l-msg" role="status"></p>'
    + '<div class="actions"><button class="btn btn--primary btn--block" id="l-go" type="submit">登入</button></div></form>'
    + '<p class="hf-links"><button type="button" class="btn--link" id="forgotLink" aria-expanded="false" aria-controls="forgotNote">忘記密碼？</button></p>'
    + '<p class="hint forgot-note" id="forgotNote" hidden>請聯繫管理員核對身分後重設</p>';
  $('loginForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    var button = $('l-go');
    if (button.disabled) return;
    var login = $('l-login').value.trim();
    if (!login || !$('l-password').value) { say('l-msg', '請輸入帳號與密碼', false); return; }
    busy(button, true);
    try {
      var res = await call('/api/auth/login', { login: login, password: $('l-password').value });
      if (!res.ok) { say('l-msg', res.data.error || '登入失敗', false); return; }
      leaving = true;
      Auth.setSession(res.data);
      leave(landing(res.data.is_admin, '/'), '已登入');
    } catch (e) { say('l-msg', offline(), false); }
    finally { busy(button, false); }
  });
  $('forgotLink').addEventListener('click', function () {
    var note = $('forgotNote');
    note.hidden = !note.hidden;
    this.setAttribute('aria-expanded', String(!note.hidden));
  });
}

/* ---------- /join ---------- */
function renderJoin(box, u) {
  if (u && !u.unverified) { leave('/account', '', true); return; }
  box.innerHTML = '<form id="joinForm" novalidate>'
    + '<div class="field"><label for="j-username">用戶名</label><input id="j-username" autocomplete="nickname" placeholder="2–24 字"></div>'
    + '<div class="field"><label for="j-phone">手機</label><input id="j-phone" inputmode="numeric" autocomplete="tel" placeholder="09xxxxxxxx"></div>'
    + '<div class="field"><label for="j-email">郵箱</label><input id="j-email" type="email" autocomplete="email" placeholder="name@example.com"></div>'
    + '<p class="hint">手機、郵箱擇一填寫</p>'
    + '<div class="field"><label for="j-password">密碼</label><input id="j-password" type="password" autocomplete="new-password" placeholder="至少 4 碼"></div>'
    + '<p class="form-msg" id="j-msg" role="status"></p>'
    + '<div class="actions"><button class="btn btn--primary btn--block" id="j-go" type="submit">建立帳號</button></div></form>';
  $('joinForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    var button = $('j-go');
    if (button.disabled) return;
    var name = $('j-username').value.trim();
    var phone = $('j-phone').value.trim(), email = $('j-email').value.trim();
    var problem = nameProblem(name) || (!phone && !email ? '手機、郵箱請擇一填寫' : '') || passProblem($('j-password').value);
    if (problem) { say('j-msg', problem, false); return; }
    busy(button, true);
    try {
      var res = await call('/api/auth/register', { username: name, phone: phone, email: email, password: $('j-password').value });
      if (!res.ok) { say('j-msg', res.data.error || '註冊失敗', false); return; }
      leaving = true;
      Auth.setSession(res.data);
      leave(landing(false, '/'), '已建立帳號');
    } catch (e) { say('j-msg', offline(), false); }
    finally { busy(button, false); }
  });
}

/* ---------- /account ----------
 * 每項資料一列（點開才編輯），存好就收合並通知；錯誤留在該列。
 * 頭像卡下方是自己的紀錄計數，設定之後是我的紀錄（含審查中、未通過）；已公開的點開看詳情。 */
function roleText(u) { return u.is_admin ? '管理員' : u.demo ? '示範帳號' : '一般帳號'; }
function avatarHTML(u) {
  // 換頭像後網址不變：帶上版本參數，瀏覽器才不會沿用記憶體裡的舊圖。
  return u.has_avatar
    ? '<img class="avatar-big" src="/api/users/' + encodeURIComponent(u.id) + '/avatar?r=' + encodeURIComponent(u.avatar_rev || '') + '" alt="我的頭像">'
    : '<span class="avatar-big avatar-empty" aria-hidden="true"><span class="i i-user"></span></span>';
}
function input(id, label, value, attrs, hideLabel) {
  return '<div class="field"><label for="' + id + '"' + (hideLabel ? ' class="sr-only"' : '') + '>' + label + '</label>'
    + '<input id="' + id + '" value="' + esc(value || '') + '" ' + (attrs || 'autocomplete="off"') + '></div>';
}
function action(id, text) {
  return '<p class="form-msg" id="' + id + '-msg" role="status"></p><div class="actions"><button class="btn btn--primary btn--small" id="' + id + '" type="button">' + text + '</button></div>';
}
function row(key, label, value, body) {
  return '<details class="set"><summary><span class="set-label">' + label + '</span><span class="set-value" id="v-' + key + '">' + esc(value) + '</span></summary>'
    + '<div class="set-body">' + body + '</div></details>';
}
function summary(u) {
  var emails = u.emails || [];
  return { username: u.username || '', phone: u.phone || '未填', emails: emails.length ? emails[0] + (emails.length > 1 ? ' +' + (emails.length - 1) : '') : '未填' };
}

function fieldValues(u) {
  return { 'a-username': u.username || '', 'a-phone': u.phone || '' };
}

/* 郵箱一個一行，各有移除鈕；清單永遠照伺服器資料重畫。 */
function emailItems(emails) {
  return emails.map(function (e) {
    return '<li><span class="email-addr">' + esc(e) + '</span><button class="email-del" type="button" data-email="' + esc(e) + '" aria-label="移除 ' + esc(e) + '" title="移除">'
      + '<span class="i i-x"></span></button></li>';
  }).join('');
}

/* 伺服器資料變了（新增郵箱、合併帳號、存檔後的正規化）：使用者沒動過的欄位跟著更新，改到一半的欄位不動。 */
function syncFields(u) {
  var next = fieldValues(u);
  Object.keys(next).forEach(function (id) {
    if ($(id) && $(id).value === fields[id]) $(id).value = next[id];
  });
  fields = next;
  emails = (u.emails || []).slice();
  if ($('a-email-list')) $('a-email-list').innerHTML = emailItems(emails);
  var shown = summary(u);
  Object.keys(shown).forEach(function (k) { if ($('v-' + k)) $('v-' + k).textContent = shown[k]; });
}

/* 存好了：收合該列、清掉訊息、通知結果。 */
function saved(id, text) {
  say(id + '-msg', '', true);
  var set = $(id) && $(id).closest('details');
  if (set) set.open = false;
  toast(text);
}

/* 同一身分的更新：改名稱、頭像、連線警告與沒動過的欄位，正在輸入的內容與訊息不動。 */
function patchAccount(u) {
  var shaky = Boolean(u && u.unverified);
  if ($('a-warn')) $('a-warn').hidden = !shaky;
  if ($('a-retry')) busy($('a-retry'), false); // 重新驗證仍連不上：按鈕恢復可按
  if (!u || shaky) return;
  if ($('a-banner')) $('a-banner').textContent = u.username;
  if ($('a-role')) $('a-role').textContent = roleText(u);
  if ($('a-avatar-box')) $('a-avatar-box').innerHTML = avatarHTML(u);
  syncFields(u);
}

function renderAccount(box, u) {
  if (!u) { leave('/login?next=/account', '', true); return; }
  if (u.unverified) {
    box.innerHTML = unverifiedNote(u) + '<div class="actions"><button class="btn btn--primary" id="a-retry" type="button">重新驗證</button></div>';
    $('a-retry').addEventListener('click', function () { busy(this, true); Auth.paintNav(); });
    return;
  }
  var shown = summary(u);
  box.innerHTML = '<div class="notice notice--warning" id="a-warn" hidden>連線異常，暫時無法確認登入狀態</div>'
    + '<section class="profile"><div id="a-avatar-box">' + avatarHTML(u) + '</div>'
    + '<div class="profile-main"><div class="profile-name" id="a-banner">' + esc(u.username) + '</div><div class="profile-role" id="a-role">' + roleText(u) + '</div>'
    + '<label class="btn--link" for="a-avatar"><span class="i i-camera"></span>更換頭像</label><input id="a-avatar" class="sr-only" type="file" accept="image/*">'
    + '<p class="form-msg" id="a-avatar-msg" role="status"></p></div>'
    + '<dl class="stats"><div class="stat"><dt>紀錄</dt><dd id="myTotal">–</dd></div><div class="stat"><dt>已公開</dt><dd id="myPublic">–</dd></div>'
    + '<div class="stat"><dt>審查中</dt><dd id="myWait">–</dd></div></dl></section>'
    + '<div class="group i-chevron">'
    + row('username', '用戶名', shown.username, input('a-username', '用戶名', u.username, 'autocomplete="off" placeholder="2–24 字"', true) + action('a-save-username', '儲存'))
    + row('phone', '手機', shown.phone, input('a-phone', '手機', u.phone, 'inputmode="numeric" autocomplete="tel" placeholder="09xxxxxxxx"', true) + action('a-save-phone', '儲存'))
    + row('emails', '郵箱', shown.emails, '<ul class="email-list" id="a-email-list">' + emailItems(u.emails || []) + '</ul>'
      + '<div class="field"><label class="sr-only" for="a-new-email">新增郵箱</label><div class="field-row">'
      + '<input id="a-new-email" type="email" inputmode="email" autocomplete="off" placeholder="name@example.com">'
      + '<button class="btn btn--secondary" id="a-add-email" type="button"><span class="i i-plus"></span>新增</button></div></div>'
      + '<p class="form-msg" id="a-email-msg" role="status"></p>'
      + '<div class="merge" id="a-merge" hidden><p class="merge-text">「<span id="a-merge-email"></span>」屬於另一個帳號。輸入它的密碼即可合併到這裡，無法復原。</p>'
      + '<div class="field"><label class="sr-only" for="a-merge-pass">另一個帳號的密碼</label><input id="a-merge-pass" type="password" autocomplete="off" placeholder="另一個帳號的密碼"></div>'
      + action('a-merge-go', '合併帳號').replace('</div>', '<button class="btn--link" id="a-merge-cancel" type="button">取消</button></div>') + '</div>')
    + row('pass', '密碼', '', input('a-cur-pass', '目前密碼', '', 'type="password" autocomplete="current-password"')
      + input('a-new-pass', '新密碼', '', 'type="password" autocomplete="new-password" placeholder="至少 4 碼"') + action('a-save-pass', '更改密碼'))
    + '</div>'
    + '<section class="block" id="mineSec" aria-labelledby="mineTitle" hidden><div class="block-head"><h2 id="mineTitle">我的紀錄</h2><span class="mine-links"><a class="more" href="/collect">我的圖鑑</a><a class="more" href="/time">我追蹤的地方</a></span></div><div class="group" id="myList"></div></section>'
    + '<div class="account-foot">' + (u.is_admin ? '<a class="btn btn--secondary btn--block" href="/admin">管理後台</a>' : '')
    + '<button class="btn btn--secondary btn--block btn--danger" id="a-logout" type="button">登出</button></div>';
  fields = fieldValues(u);
  emails = (u.emails || []).slice();
  loadMine();
  $('myList').addEventListener('click', function (event) {
    var back = event.target.closest('[data-withdraw]');
    if (back) { mineWithdraw(back.getAttribute('data-withdraw'), back); return; }
    var hint = event.target.closest('[data-hint]');
    if (hint) { mineHint(hint.getAttribute('data-id'), hint.getAttribute('data-hint') === 'yes', hint); return; }
    var open = event.target.closest('[data-report]');
    if (open && window.RiverEyeApp) RiverEyeApp.openReport(open.getAttribute('data-report'));
    if (event.target.closest('#mineMore')) {
      this.querySelectorAll('.mine-item[hidden]').forEach(function (row) { row.hidden = false; });
      event.target.closest('.mine-more').remove();
    }
  });
  $('myList').addEventListener('error', function (event) {
    if (event.target.tagName === 'IMG') event.target.remove(); // 縮圖讀不到就留標籤圖示
  }, true);

  $('a-logout').addEventListener('click', function () {
    leaving = true;
    Auth.logout();
    leave('/', '已登出');
  });
  $('a-avatar').addEventListener('change', async function () {
    var picker = this;
    var file = picker.files && picker.files[0];
    picker.value = '';
    if (!file || picker.disabled) return;
    picker.disabled = true;
    var label = document.querySelector('label[for="a-avatar"]');
    if (label) label.setAttribute('aria-busy', 'true');
    say('a-avatar-msg', '上傳中…', true);
    try {
      var small = await window.PhotoKit.avatar(file);
      var data = new FormData();
      data.append('avatar', small, small.name);
      var res = await call('/api/auth/avatar', data);
      if (!res.ok) {
        if (res.status === 401) { Auth.paintNav(); return; }
        say('a-avatar-msg', res.data.error || '上傳失敗，請重試', false);
        return;
      }
      await Auth.paintNav();
      say('a-avatar-msg', '', true);
      toast('頭像已更新');
    } catch (e) { say('a-avatar-msg', (e && e.message) || '上傳失敗，請重試', false); }
    finally { picker.disabled = false; if (label) label.removeAttribute('aria-busy'); }
  });

  async function save(body, id, button, done) {
    if (button.disabled) return;
    busy(button, true);
    try {
      var res = await call('/api/auth/profile', body);
      if (res.ok) {
        // 存好的欄位改由伺服器的值（修剪、轉小寫、去重）接手顯示。
        Object.keys(body).forEach(function (k) { if ($('a-' + k)) fields['a-' + k] = $('a-' + k).value; });
        await Auth.paintNav();
        saved(id, done);
        return true;
      }
      // 401：附密碼時是目前密碼錯誤（留在本頁），否則是登入失效（重繪成未登入）。
      if (res.status === 401 && !body.password) { Auth.paintNav(); return; }
      say(id + '-msg', res.data.error || '儲存失敗', false);
    } catch (e) { say(id + '-msg', offline(), false); }
    finally { busy(button, false); }
  }
  $('a-save-username').addEventListener('click', function () {
    var name = $('a-username').value.trim();
    var problem = name === fields['a-username'] ? '' : nameProblem(name);
    if (problem) { say('a-save-username-msg', problem, false); return; }
    save({ username: name }, 'a-save-username', this, '已儲存');
  });
  $('a-save-phone').addEventListener('click', function () { save({ phone: $('a-phone').value.trim() }, 'a-save-phone', this, '已儲存'); });
  $('a-save-pass').addEventListener('click', function () {
    var problem = passProblem($('a-new-pass').value);
    if (problem) { say('a-save-pass-msg', problem, false); return; }
    save({ password: $('a-new-pass').value, current_password: $('a-cur-pass').value }, 'a-save-pass', this, '密碼已更改')
      .then(function (ok) { if (ok && $('a-cur-pass')) $('a-cur-pass').value = $('a-new-pass').value = ''; });
  });
  // 郵箱：移除＝送出其餘的整組（伺服器在同一交易內檢查至少保留一項聯絡方式）；列保持展開，結果以通知呈現。
  $('a-email-list').addEventListener('click', function (event) {
    var del = event.target.closest('[data-email]');
    if (!del) return;
    var email = del.getAttribute('data-email');
    save({ emails: emails.filter(function (e) { return e !== email; }) }, 'a-email', del, '已移除郵箱');
  });
  function mergeBox(email) {
    $('a-merge').hidden = !email;
    $('a-merge-email').textContent = email;
    $('a-merge-pass').value = '';
    say('a-merge-go-msg', '', true);
    if (email) $('a-merge-pass').focus();
  }
  async function addEmail() {
    var button = $('a-add-email');
    var email = $('a-new-email').value.trim();
    if (!email) { say('a-email-msg', '請輸入郵箱', false); return; }
    if (button.disabled) return;
    busy(button, true);
    try {
      var res = await call('/api/auth/emails', { email: email });
      if (res.ok) {
        await Auth.paintNav();
        $('a-new-email').value = '';
        say('a-email-msg', '', true);
        mergeBox('');
        toast('已新增郵箱');
        return;
      }
      if (res.status === 401) { Auth.paintNav(); return; }
      if (res.status === 409 && res.data.fields && res.data.fields.code === 'merge_required') {
        say('a-email-msg', '', true);
        mergeBox(res.data.fields.email || email); // 對方帳號的密碼在列內輸入，不用瀏覽器彈窗
        return;
      }
      say('a-email-msg', res.data.error || '新增失敗', false);
    } catch (e) { say('a-email-msg', offline(), false); }
    finally { busy(button, false); }
  }
  $('a-add-email').addEventListener('click', addEmail);
  $('a-new-email').addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); addEmail(); }
  });
  $('a-new-email').addEventListener('input', function () { if (!$('a-merge').hidden) mergeBox(''); });
  $('a-merge-cancel').addEventListener('click', function () { mergeBox(''); $('a-new-email').focus(); });
  $('a-merge-go').addEventListener('click', async function () {
    var button = this;
    var email = $('a-merge-email').textContent;
    var password = $('a-merge-pass').value;
    if (!password) { say('a-merge-go-msg', '請輸入密碼', false); return; }
    if (button.disabled) return;
    busy(button, true);
    try {
      var merged = await call('/api/auth/merge', { email: email, password: password });
      if (!merged.ok) {
        if (merged.status === 401 && !merged.data.fields) { Auth.paintNav(); return; } // 登入失效（密碼問題會附 fields）
        say('a-merge-go-msg', merged.data.error || '合併失敗', false);
        return;
      }
      if (merged.data.self_closed) { // 對方是管理員：本帳號已併入對方，原登入已失效
        Auth.write(null);
        leave('/login', '帳號已合併，請重新登入');
        return;
      }
      await Auth.paintNav();
      $('a-new-email').value = '';
      mergeBox('');
      var moved = merged.data.merged_reports || 0;
      toast('已合併帳號' + (moved ? '（併入 ' + moved + ' 則紀錄）' : ''));
    } catch (e) { say('a-merge-go-msg', offline(), false); }
    finally { busy(button, false); }
  });
}

/* 我的紀錄：最新在前，先列五則。只有已公開的有縮圖、能點開（未公開的相片要帶登入憑證才讀得到）。
 * 送出後模型還發現的標籤（tag_suggest）列在下面，由本人決定「加上」或「不用」（PUT /api/reports/{id}/tags）——使用者的意志為準。 */
var STATE = { '通過': ['已公開', 'ok'], '待審查': ['審查中', 'wait'], '不通過': ['未通過', 'no'] };
var MINE_SHOWN = 5;
var mineList = [];
function mineRow(x, i) {
  var st = STATE[x.status] || [x.status, 'wait'];
  var open = x.status === '通過';
  var tag = open ? 'button' : 'div';
  var app = window.RiverEyeApp, media = (Number(x.photo_count) > 0 ? 1 : 0) + (x.audio ? 2 : 0);
  var icon = app ? app.tagIcon((x.tags || [])[0] || '', media) : 'i i-cat-more';
  var at = Number(x.created_at) || 0;
  var head = app ? app.heading(x) : [x.river || x.category, x.location];
  var hint = x.tag_suggest || [];
  return '<div class="mine-item"' + (i >= MINE_SHOWN ? ' hidden' : '') + '><' + tag + ' class="mine-row"' + (open ? ' type="button" data-report="' + esc(x.id) + '"' : '') + '>'
    + '<span class="mine-thumb' + (Number(x.photo_count) > 0 ? '' : x.audio ? ' is-sound' : '') + '"><span class="' + icon + '"></span>'
    + (open && media ? '<img src="/api/reports/' + encodeURIComponent(x.id) + '/thumb" alt="" loading="lazy" decoding="async">' : '') + '</span>'
    + '<span class="mine-main"><b>' + esc(head[0]) + '</b><small>' + esc([head[1], at && app ? app.when(at) : ''].filter(Boolean).join('・')) + '</small>'
    + ((x.tags || []).length && app ? '<span class="mine-tags">' + app.tagChips(x.tags) + '</span>' : '')
    + (x.status === '不通過' && x.note ? '<small class="mine-note">' + esc(x.note) + '</small>' : '')
    + '</span><span class="state state--' + st[1] + '">' + esc(st[0]) + '</span></' + tag + '>'
    + (hint.length ? '<p class="mine-hint"><span class="i i-spark"></span>還發現：' + esc(hint.join('、'))
      + '<button class="btn--link" type="button" data-hint="yes" data-id="' + esc(x.id) + '">加上</button><button class="btn--link" type="button" data-hint="no" data-id="' + esc(x.id) + '">不用</button></p>' : '')
    + '<p class="mine-acts"><button class="btn--link btn--danger" type="button" data-withdraw="' + esc(x.id) + '">撤銷</button></p>'
    + '</div>';
}
/* 撤銷自己的紀錄（審查中的＝取消送審）：DELETE /api/reports/{id}，相片與錄音一起刪掉；這台的「已送出」清單一起更新。 */
async function mineWithdraw(id, button) {
  var Box = window.RiverEyeOutbox, token = (Auth.read() || {}).token;
  if (!Box || button.disabled || !window.confirm('撤銷第 ' + id + ' 則？相片與錄音會一起刪掉，不能復原。')) return;
  busy(button, true);
  try {
    var r = await Box.sent.withdraw(Number(id), token);
    if (!r.ok && !r.gone) throw new Error(r.error);
    mineList = mineList.filter(function (x) { return String(x.id) !== String(id); });
    button.closest('.mine-item').remove();
    toast(r.ok ? '已撤銷第 ' + id + ' 則' : '第 ' + id + ' 則已經不在了');
    loadMine();
  } catch (e) { busy(button, false); toast(e instanceof TypeError ? '連不上網路，請稍後再撤銷' : (e && e.message) || '沒有撤銷，請再試一次'); }
}
async function mineHint(id, yes, button) {
  var x = mineList.filter(function (r) { return String(r.id) === String(id); })[0];
  if (!x || button.disabled) return;
  busy(button, true);
  var hint = x.tag_suggest || [], on = (x.tags || []).slice();
  try {
    var r = await fetch('/api/reports/' + encodeURIComponent(id) + '/tags', { method: 'PUT', headers: Auth.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ on: yes ? on.concat(hint) : on, no: yes ? [] : hint }) });
    if (!r.ok) throw new Error();
    x.tags = yes ? on.concat(hint) : on;
    x.tag_suggest = [];
    var item = button.closest('.mine-item'), at = Array.prototype.indexOf.call(item.parentNode.children, item);
    item.outerHTML = mineRow(x, at);
    toast(yes ? '已加上' : '好，不加');
  } catch (_) { busy(button, false); toast('沒有改到，請再試一次'); }
}
async function loadMine() {
  var r, list, who = (Auth.read() || {}).token;
  try {
    r = await fetch('/api/reports?mine=1', { headers: Auth.headers(), cache: 'no-store' });
    list = r.ok ? await r.json() : null;
  } catch (_) { return; } // 離線：計數維持「–」，清單不出現
  if (r.status === 401) { Auth.paintNav(); return; }
  var box = $('myList');
  if (!Array.isArray(list) || !box || (Auth.read() || {}).token !== who) return; // 期間換了帳號：作廢
  function count(status) { return list.filter(function (x) { return x.status === status; }).length; }
  [['myTotal', list.length], ['myPublic', count('通過')], ['myWait', count('待審查')]].forEach(function (n) {
    if ($(n[0])) $(n[0]).textContent = n[1].toLocaleString('zh-TW');
  });
  mineList = list;
  box.innerHTML = list.length
    ? list.map(mineRow).join('') + (list.length > MINE_SHOWN ? '<div class="mine-more"><button class="btn--link" type="button" id="mineMore">顯示全部 ' + list.length + ' 則</button></div>' : '')
    : '<div class="mine-empty"><span class="i i-listen"></span>還沒有紀錄<a class="btn btn--primary btn--small" href="/report">去記錄</a></div>';
  $('mineSec').hidden = false;
}

/* 登入身分改變（開頁、登入、登出、登入失效）才整頁重繪；同一身分只用 patchAccount 局部更新，
 * 正在輸入的內容與訊息都保留（包括從上一頁快取還原時）。已驗證的畫面遇到同一帳號暫時連不上，
 * 仍算同一身分（只加警告）。已決定換頁就不再處理。 */
document.addEventListener('rivereye:auth', function (event) {
  if (leaving) return;
  var u = event.detail;
  var who = u ? (u.unverified ? 'unverified:' : 'user:') + u.id : 'guest';
  if (u && u.unverified && drawn === 'user:' + u.id) who = drawn;
  if (who === drawn) { patchAccount(u); return; }
  drawn = who;
  if ($('loginBox')) renderLogin($('loginBox'), u);
  if ($('joinBox')) renderJoin($('joinBox'), u);
  if ($('accountBox')) renderAccount($('accountBox'), u);
});
})();
