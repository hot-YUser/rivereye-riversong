/* admin-notices.js：公告（/admin/notices，單則 /admin/notices/編號 或 /admin/notices/new）。
 * 標題、標籤（重要／更新／活動）、置頂、內文；存成草稿或發布。內文用故事編輯器的簡化版（只有文字與相片，admin-editor.js）；
 * 編輯器還沒載入時退回純文字：空一行是新的一段。首頁「最新公告」與 /notice 只列已發布的。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc;
  var TAGS = ['', '重要', '更新', '活動'];
  var S = null;

  function chip(tag) { return tag ? '<span class="adm-chip ' + (tag === '重要' ? 'is-danger' : tag === '更新' ? 'is-brand' : 'is-ok') + '">' + esc(tag) + '</span>' : ''; }
  function summary(body) {
    var first = ((body || {}).content || []).filter(function (b) { return b.type === 'paragraph'; })[0];
    var t = first ? (first.content || []).map(function (n) { return n.text || ''; }).join('') : '';
    return t.length > 60 ? t.slice(0, 60) + '…' : t;
  }

  function list(el) {
    el.innerHTML = A.head('公告', '<a class="btn btn--small btn--primary" href="/admin/notices/new"><span class="i i-plus"></span>新增公告</a>' + A.csvButton('notices'), '首頁「最新公告」顯示最新兩則（置頂的在前）。')
      + '<div class="st-list" data-list><p class="adm-wait"><span class="skel"></span></p></div>';
    A.api('GET', '/api/admin/notices').then(function (rows) {
      if (!S || S.el !== el) return;
      el.querySelector('[data-list]').innerHTML = rows.length ? rows.map(function (n) {
        return '<article class="st-item" style="grid-template-columns:1fr"><div class="st-info"><h2><a href="/admin/notices/' + n.id + '">' + esc(n.title) + '</a></h2>'
          + '<div class="st-line">' + (n.status === 'published' ? '<span class="adm-chip is-ok">已發布</span>' : '<span class="adm-chip">草稿</span>') + (n.pinned ? '<span class="adm-chip is-warn">置頂</span>' : '') + chip(n.tag)
          + '<span>' + (n.published_at ? A.when(n.published_at).slice(0, 10) : '') + '</span><span>' + (n.updated_by ? esc(n.updated_by) + ' ' : '') + A.ago(n.updated_at) + '改過</span></div>'
          + (summary(n.body) ? '<p class="adm-note">' + esc(summary(n.body)) + '</p>' : '') + '</div></article>';
      }).join('') : '<p class="adm-empty"><span class="i i-megaphone"></span>還沒有公告</p>';
    }).catch(function (e) { el.querySelector('[data-list]').innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }

  /* 純文字退路：每一段只有文字與換行才能這樣改 */
  function plainOK(body) {
    return ((body || {}).content || []).every(function (b) {
      return b.type === 'paragraph' && !(b.attrs || {}).hidden && (b.attrs || {}).align !== 'center' && (b.content || []).every(function (n) { return n.type === 'hard_break' || (n.type === 'text' && !(n.marks || []).length); });
    });
  }
  function toText(body) {
    return ((body || {}).content || []).map(function (b) { return (b.content || []).map(function (n) { return n.type === 'text' ? n.text : '\n'; }).join(''); }).join('\n\n');
  }
  function toDoc(text) {
    return { type: 'note', content: text.replace(/\r\n/g, '\n').split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(Boolean).map(function (p) {
      var content = [];
      p.split('\n').forEach(function (line, i) { if (i) content.push({ type: 'hard_break' }); if (line) content.push({ type: 'text', text: line }); });
      return { type: 'paragraph', content: content };
    }) };
  }

  function one(el, id) {
    var load = id === 'new' ? Promise.resolve({ id: 0, tag: '', title: '', pinned: false, status: 'draft', body: { type: 'note', content: [] } })
      : A.api('GET', '/api/admin/notices').then(function (rows) { var n = rows.filter(function (x) { return String(x.id) === id; })[0]; if (!n) throw new Error('找不到這則公告'); return n; });
    var editor = A.script('/admin-editor.js').then(function () { return RiverEyeEditor.ready(); }).then(function () { return true; }, function () { return false; });
    Promise.all([load, A.script('/rich.js'), editor]).then(function (x) {
      if (!S || S.el !== el) return;
      var n = S.notice = x[0], rich = x[2];
      el.innerHTML = '<header class="adm-head"><div><p class="adm-sub"><a href="/admin/notices">← 全部公告</a></p><h1 class="screen-title">' + (n.id ? '編輯公告' : '新增公告') + '</h1></div>'
        + (n.id ? '<div class="adm-head-acts"><a class="btn btn--small btn--secondary" href="/notice#n' + n.id + '" target="_blank" rel="noopener">看前台</a><button type="button" class="btn btn--small btn--secondary btn--danger" data-del>刪除</button></div>' : '') + '</header>'
        + '<form class="adm-form adm-card" data-form><div class="field"><label for="ntTitle">標題</label><input id="ntTitle" name="title" required maxlength="80" value="' + esc(n.title) + '"></div>'
        + '<div class="field"><label>標籤</label><div class="adm-seg" role="radiogroup">' + TAGS.map(function (t) {
          return '<button type="button" data-tag="' + t + '" aria-pressed="' + (t === n.tag) + '">' + (t || '不加') + '</button>';
        }).join('') + '</div></div><label class="adm-check"><input type="checkbox" name="pinned"' + (n.pinned ? ' checked' : '') + '>置頂（排在最前面）</label>'
        + '<div class="field"><label>內文</label><div data-body></div></div>'
        + '<div class="adm-acts"><button type="button" class="btn btn--secondary grow" data-save="draft">' + (n.status === 'published' ? '改回草稿' : '存成草稿') + '</button>'
        + '<button type="button" class="btn btn--primary grow" data-save="published">' + (n.status === 'published' ? '更新' : '發布') + '</button></div></form>';
      var box = el.querySelector('[data-body]');
      if (rich) S.editor = RiverEyeEditor.note(box, n.body);
      else if (plainOK(n.body)) box.innerHTML = '<textarea name="body" rows="10" class="adm-plain" placeholder="空一行是新的一段">' + esc(toText(n.body)) + '</textarea>';
      else { box.innerHTML = '<div class="rich adm-card">' + RiverEyeRich.blocks(n.body.content, RiverEyeRich.ctx()) + '</div><p class="adm-note">內文有格式或相片，要用編輯器才能改；這次只會更新標題、標籤與置頂。</p>'; S.keep = true; }
    }).catch(function (e) { el.innerHTML = A.head('公告') + '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }
  function save(btn, status) {
    var f = S.el.querySelector('[data-form]'), n = S.notice;
    if (!f.reportValidity()) return;
    var tag = (S.el.querySelector('[data-tag][aria-pressed="true"]') || {}).getAttribute ? S.el.querySelector('[data-tag][aria-pressed="true"]').getAttribute('data-tag') : '';
    var body = S.editor ? S.editor.doc() : S.keep ? n.body : toDoc(f.querySelector('[name="body"]').value);
    var data = { title: f.title.value.trim(), tag: tag, pinned: f.pinned.checked, status: status, body: body };
    A.run(btn, function () {
      return (n.id ? A.api('PUT', '/api/admin/notices/' + n.id, data) : A.api('POST', '/api/admin/notices', data)).then(function () {
        if (S.editor) S.editor.clean();
        A.toast(status === 'published' ? '已發布' : '已存成草稿');
        A.go('/admin/notices', true);
      });
    }).catch(function () {});
  }
  function click(event) {
    var b = event.target.closest('[data-tag]');
    if (b) { S.el.querySelectorAll('[data-tag]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); return; }
    if ((b = event.target.closest('[data-save]'))) { save(b, b.getAttribute('data-save')); return; }
    if ((b = event.target.closest('[data-del]'))) {
      A.confirm('刪除「' + S.notice.title + '」？', '刪除後不能復原。', '刪除', true).then(function (ok) {
        if (ok) A.run(b, function () { return A.api('DELETE', '/api/admin/notices/' + S.notice.id).then(function () { A.toast('已刪除'); A.go('/admin/notices', true); }); }).catch(function () {});
      });
    }
  }

  A.sections.notices = {
    mount: function (el, rest) {
      S = { el: el };
      el.onclick = click;
      if (rest[0]) one(el, rest[0]); else list(el);
      A.leave = function () { return !S || !S.editor || !S.editor.dirty() || window.confirm('內文還沒存，確定要離開？'); };
    },
    unmount: function () {
      if (!S) return;
      if (S.editor) S.editor.destroy();
      S.el.onclick = null;
      A.leave = null;
      S = null;
    },
  };
})();
