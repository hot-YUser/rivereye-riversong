/* auth.js：登入狀態（localStorage token）與分頁列的帳號分頁，各頁共用。
 * 登入／註冊／帳號頁的表單在 account.js；狀態變更時對 document 發出 rivereye:auth（detail 為 me() 結果）。 */
(function () {
'use strict';
var KEY = 'rivereye-auth';
var paintSeq = 0; // 舊的 me() 回覆不得覆寫較新的畫面

function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); }
  catch (_) { return null; }
}
function write(session) {
  try {
    if (session) localStorage.setItem(KEY, JSON.stringify(session));
    else localStorage.removeItem(KEY);
  } catch (_) {}
}
function headers(extra) {
  var h = extra || {};
  var s = read();
  if (s && s.token) h.Authorization = 'Bearer ' + s.token;
  return h;
}

/* me()：已驗證回使用者物件；401 清除登入回 null；網路或伺服器異常回 { unverified: true, ... }，
 * 保留 token 但不授予任何權限。請求期間 token 已被新登入／登出取代時，舊回覆作廢（回 null）。 */
async function me() {
  var s = read();
  if (!s || !s.token) return null;
  var token = s.token;
  var cached = { unverified: true, id: s.id, username: s.username, is_admin: false, has_avatar: false };
  // 收不到回應的弱網路不能讓登入頁永遠停在「載入中」：8 秒就當作未驗證。
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, 8000);
  try {
    var r = await fetch('/api/auth/me', { headers: headers(), cache: 'no-store', signal: ctrl.signal });
    // 請求期間另一個分頁換了 token（重新登入、重設密碼）：用新 token 重查，不要短暫顯示成未登入。
    var current = read();
    if (!current) return null;
    if (current.token !== token) return me();
    if (r.status === 401) { write(null); return null; }
    if (!r.ok) return cached;
    var data = await r.json().catch(function () { return null; });
    current = read();
    if (!current) return null;
    if (current.token !== token) return me();
    if (!data || typeof data.id === 'undefined') return cached;
    write({ token: token, id: data.id, username: data.username, is_admin: data.is_admin });
    return data;
  } catch (_) { return cached; }
  finally { clearTimeout(timer); }
}

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* 頂列右上角的帳號鈕：未登入是「登入」，登入後是「我的」（有頭像就顯示頭像）；登入狀態待確認時加提醒點。
 * 登出與後台入口都在帳號頁。 */
function slotHTML(u) {
  var here = /^\/(login|join|account)$/.test(location.pathname) ? ' aria-current="page"' : '';
  if (!u) return '<a class="appbar-btn" href="/login" aria-label="登入" title="登入"' + here + '><span class="i i-user"></span></a>';
  var icon = u.has_avatar && !u.unverified
    ? '<img class="appbar-avatar" src="/api/users/' + encodeURIComponent(u.id) + '/avatar?r=' + encodeURIComponent(u.avatar_rev || '') + '" alt="">'
    : '<span class="i i-user"></span>';
  return '<a class="appbar-btn" href="/account" aria-label="我的" title="' + (u.unverified ? '連線異常，尚未驗證登入狀態' : '我的') + '"' + here + '>' + icon
    + (u.unverified ? '<span class="appbar-dot" aria-hidden="true"></span><span class="sr-only">（登入狀態未驗證）</span>' : '') + '</a>';
}

/* 重繪帳號鈕並廣播登入狀態；回傳 me() 結果。 */
async function paintNav() {
  var my = ++paintSeq;
  var u = await me();
  if (my !== paintSeq) return u;
  var slot = document.getElementById('authSlot');
  if (slot) slot.innerHTML = slotHTML(u);
  document.dispatchEvent(new CustomEvent('rivereye:auth', { detail: u }));
  return u;
}

/* 登入、註冊、重設密碼成功後寫入新 session；飛行中的舊 me() 回覆作廢。 */
function setSession(data) {
  paintSeq++;
  write({ token: data.token, id: data.id, username: data.username, is_admin: data.is_admin });
  return paintNav();
}

function logout() {
  var s = read();
  // keepalive：登出後立刻換頁，撤銷 session 的請求也要送達。
  if (s && s.token) fetch('/api/auth/logout', { method: 'POST', headers: headers(), keepalive: true }).catch(function () {});
  write(null);
  paintSeq++;
  return paintNav();
}

// 從上一頁快取還原、或另一個分頁登入／登出後，重新確認登入狀態。
window.addEventListener('pageshow', function (event) { if (event.persisted) paintNav(); });
window.addEventListener('storage', function (event) { if (event.key === KEY) paintNav(); });

window.RiverEyeAuth = { read: read, write: write, headers: headers, me: me, paintNav: paintNav, setSession: setSession, logout: logout, esc: esc };
// 等所有 defer 腳本都掛好 rivereye:auth 監聽再廣播第一次狀態。
if (document.readyState === 'complete') paintNav();
else document.addEventListener('DOMContentLoaded', function () { paintNav(); });
})();
