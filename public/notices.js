/* notices.js：最新公告（後台「公告」寫、存資料庫，/api/notices）。首頁摘要（#noticePreview，最新兩則）與公告頁（#noticeFull）共用；
 * 內文是 rich.js 的文件（文字與相片），置頂的排最前面。離線時用上次的。 */
(function () {
'use strict';
var KEY = 'rivereye-notices';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function tagClass(tag) {
  return 'notice-tag ' + (tag === '重要' ? 'notice-tag--hot' : tag === '更新' ? 'notice-tag--info' : 'notice-tag--event');
}
function day(at) {
  var d = new Date(at * 1000);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function summary(n) { // 第一段文字
  var first = ((n.body || {}).content || []).filter(function (b) { return b.type === 'paragraph' && b.content; })[0];
  var text = first && window.RiverEyeRich ? RiverEyeRich.plain(first) : '';
  return text.length > 80 ? text.slice(0, 80) + '…' : text;
}
function item(n, full) {
  var title = full ? esc(n.title) : '<a href="/notice#n' + n.id + '">' + esc(n.title) + '</a>', text = '';
  if (full && window.RiverEyeRich) {
    var c = RiverEyeRich.ctx();
    text = '<div class="notice-text rich">' + RiverEyeRich.blocks((n.body || {}).content, c) + RiverEyeRich.notes(c) + '</div>';
  } else if (summary(n)) text = '<p>' + esc(summary(n)) + '</p>';
  return '<li class="notice-item"' + (full ? ' id="n' + n.id + '"' : '') + '><div class="notice-date">' + day(n.published_at) + '</div>'
    + '<div class="notice-body">' + (n.tag ? '<span class="' + tagClass(n.tag) + '">' + esc(n.tag) + '</span>' : '') + '<h3>' + title + '</h3>' + text + '</div></li>';
}
var EMPTY = '<li class="notice-empty"><span class="i i-megaphone"></span>目前沒有公告</li>';

function render(list) {
  var preview = document.getElementById('noticePreview');
  if (preview) {
    preview.innerHTML = list.slice(0, 2).map(function (n) { return item(n, false); }).join('');
    var section = document.getElementById('notice-summary'); // 首頁沒有公告就整段不出現
    if (section) section.hidden = !list.length;
  }
  var full = document.getElementById('noticeFull');
  if (!full) return;
  full.innerHTML = list.map(function (n) { return item(n, true); }).join('') || EMPTY;
  if (window.RiverEyeRich) RiverEyeRich.bind(full);
  var target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (target) target.scrollIntoView({ block: 'start' });
}

function start() {
  var last = null;
  try { last = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) {}
  if (last) render(last);
  else {
    var section = document.getElementById('notice-summary');
    if (section) section.hidden = true;
  }
  fetch('/api/notices').then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); }).then(function (d) {
    var list = d.notices || [];
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (_) {}
    if (JSON.stringify(list) !== JSON.stringify(last)) render(list);
  }, function () {
    if (!last && document.getElementById('noticeFull')) document.getElementById('noticeFull').innerHTML = EMPTY;
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
})();
