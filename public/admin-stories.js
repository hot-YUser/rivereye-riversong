/* admin-stories.js：河川故事（/admin/stories）。清單：封面、狀態（已發布／有還沒發布的修改／草稿）、誰在什麼時候改的、排序；
 * 新增故事先寫標題（任何主題都可以），河川是選填的標籤。單篇（/admin/stories/編號）：編輯器（admin-editor.js）、預覽、發布前檢查、發布／下架、歷史版本與還原、網址代碼。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc;
  var EDITOR = true; // 故事編輯器（admin-editor.js）
  var S = null;

  function status(s) {
    if (!s.published_at) return '<span class="adm-chip">草稿</span>';
    return s.dirty ? '<span class="adm-chip is-warn">有還沒發布的修改</span>' : '<span class="adm-chip is-ok">已發布</span>';
  }
  function tag(s) {
    var list = [];
    if (s.river) list.push(s.river);
    (Array.isArray(s.rivers) ? s.rivers : []).forEach(function (r) { if (r && list.indexOf(r) < 0) list.push(r); });
    if (!list.length) return '<span class="adm-chip">沒有綁河</span>';
    return '<span class="adm-chip is-brand"><span class="i i-river"></span>' + esc(list.join('・')) + (s.basin ? '（' + esc(s.basin) + '流域）' : '') + '</span>';
  }
  function thumb(img) {
    return img && /^\/api\/media\/[0-9a-f]{64}$/.test(img.src) ? '<img src="' + esc(img.src) + '?w=640" alt="" loading="lazy">' : '';
  }

  /* ---------- 清單 ---------- */
  function list(el) {
    el.innerHTML = A.head('河川故事', '<button type="button" class="btn btn--small btn--primary" data-new><span class="i i-plus"></span>新增故事</button>' + A.csvButton('stories'))
      + '<div class="st-list" data-list><p class="adm-wait"><span class="skel"></span><span class="skel skel--w60"></span></p></div>';
    var load = function () {
      return A.api('GET', '/api/admin/stories').then(function (rows) {
        if (!S || S.el !== el) return;
        S.rows = rows;
        el.querySelector('[data-list]').innerHTML = rows.length ? rows.map(function (s, i) {
          return '<article class="st-item" data-id="' + s.id + '"><a class="st-thumb" href="/admin/stories/' + s.id + '" tabindex="-1" aria-hidden="true">' + thumb(s.img) + '</a>'
            + '<div class="st-info"><h2><a href="/admin/stories/' + s.id + '">' + esc(s.title || '（沒有標題）') + '</a></h2>'
            + '<div class="st-line">' + status(s) + (s.hidden ? '<span class="adm-chip">' + s.hidden + ' 處先不公開</span>' : '') + tag(s) + '</div>'
            + '<div class="st-line">' + (s.updated_by ? esc(s.updated_by) + ' ' : '') + A.ago(s.updated_at) + '改過・網址 /story/' + esc(s.slug) + '</div></div>'
            + '<div class="adm-acts"><a class="btn btn--primary" href="/admin/stories/' + s.id + '"><span class="i i-pencil"></span>編輯</a>'
            + (s.published_at ? '<a class="btn btn--secondary" href="/story/' + encodeURIComponent(s.slug) + '" target="_blank" rel="noopener">看前台</a>' : '')
            + '<button type="button" class="btn btn--secondary" data-move="-1" aria-label="往前排"' + (i ? '' : ' disabled') + '>↑</button>'
            + '<button type="button" class="btn btn--secondary" data-move="1" aria-label="往後排"' + (i < rows.length - 1 ? '' : ' disabled') + '>↓</button></div></article>';
        }).join('') : '<p class="adm-empty"><span class="i i-river"></span>還沒有故事</p>';
      });
    };
    el.onclick = function (event) {
      var b = event.target.closest('[data-new]');
      if (b) { create(); return; }
      b = event.target.closest('[data-move]');
      if (b) {
        var id = +b.closest('[data-id]').getAttribute('data-id'), rows = S.rows, i = rows.findIndex(function (s) { return s.id === id; }), j = i + +b.getAttribute('data-move');
        if (j < 0 || j >= rows.length) return;
        var order = rows.slice();
        order.splice(j, 0, order.splice(i, 1)[0]);
        A.run(b, function () { // 依新的順序重新編號（1、2、3…）
          return order.reduce(function (p, s, k) { return s.sort === k + 1 ? p : p.then(function () { return A.api('PUT', '/api/admin/stories/' + s.id, { sort: k + 1 }); }); }, Promise.resolve()).then(load);
        }).catch(function () {});
      }
    };
    load().catch(function (e) { el.querySelector('[data-list]').innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }
  /* 新增：標題必填（任何主題都可以）；河川標籤選填，綁了地圖才會對準那條河、有河川名片的即時資料 */
  function create() {
    var field = A.riverField(null), get = null;
    A.dialog({
      title: '新增故事', ok: '開始寫',
      body: '<div class="field adm-form"><label for="stTitle">標題</label><input id="stTitle" name="title" required maxlength="120" placeholder="例如 筏子溪的守護者"></div>' + field.html,
      open: function (d) { get = field.bind(d); },
    }).then(function (data) {
      if (!data) return;
      var pick = get() || { river: '', basin: '' };
      return A.api('POST', '/api/admin/stories', { title: String(data.get('title')).trim(), river: pick.river, basin: pick.basin }).then(function (r) { A.go('/admin/stories/' + r.id); });
    }).catch(function (e) { A.toast(e.message); });
  }

  /* ---------- 單篇 ---------- */
  function deps() { // 預覽要的前台模組：渲染、地圖、河川名片的即時資料
    A.style('/leaflet/leaflet.css');
    return A.script('/rich.js').then(function () { return Promise.all([A.script('/map.js'), A.script('/river.js').catch(function () {})]); }).then(function () { return A.script('/story.js'); });
  }
  function detail(el, id) {
    S.id = id;
    el.innerHTML = '<p class="adm-wait"><span class="skel skel--w60"></span><span class="skel"></span></p>';
    Promise.all([A.api('GET', '/api/admin/stories/' + id), deps()]).then(function (x) {
      if (!S || S.el !== el) return;
      S.story = x[0];
      page(el);
    }).catch(function (e) { el.innerHTML = A.head('河川故事') + '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }
  function page(el) {
    var s = S.story;
    el.innerHTML = '<header class="adm-head"><div><p class="adm-sub"><a href="/admin/stories">← 全部故事</a></p><h1 class="screen-title" data-title>' + esc(s.title || '（沒有標題）') + '</h1>'
      + '<div class="st-line" data-line></div></div><div class="adm-head-acts" data-acts></div></header>'
      + '<div class="adm-seg" role="tablist">' + (EDITOR ? '<button type="button" data-tab="edit" aria-pressed="true">編輯</button>' : '') + '<button type="button" data-tab="preview" aria-pressed="false">預覽</button><button type="button" data-tab="revs" aria-pressed="false">歷史版本</button></div>'
      + '<div data-pane></div>';
    head();
    el.onclick = click;
    el.onchange = onChange;
    tab(EDITOR ? S.tab || 'edit' : S.tab === 'revs' ? 'revs' : 'preview');
  }
  function head() {
    var s = S.story, el = S.el;
    el.querySelector('[data-title]').textContent = s.title || '（沒有標題）';
    el.querySelector('[data-line]').innerHTML = status(s) + tag(s) + '<span>第 ' + s.rev + ' 版・' + (s.updated_by ? esc(s.updated_by) + ' ' : '') + A.ago(s.updated_at) + '存檔</span>';
    el.querySelector('[data-acts]').innerHTML = '<button type="button" class="btn btn--small btn--primary" data-do="publish"' + (s.published_at && !s.dirty ? ' disabled' : '') + '><span class="i i-upload"></span>發布</button>'
      + (s.published_at ? '<a class="btn btn--small btn--secondary" href="/story/' + encodeURIComponent(s.slug) + '" target="_blank" rel="noopener">看前台</a><button type="button" class="btn btn--small btn--secondary" data-do="unpublish">下架</button>' : '')
      + '<button type="button" class="btn btn--small btn--secondary" data-do="slug">網址代碼</button><button type="button" class="btn btn--small btn--secondary btn--danger" data-do="delete">刪除</button>';
  }
  function tab(name) {
    if (S.editor && name !== 'edit') { S.editor.flush(); }
    S.tab = name;
    S.el.querySelectorAll('[data-tab]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-tab') === name)); });
    var pane = S.el.querySelector('[data-pane]');
    if (S.preview) { S.preview.destroy(); S.preview = null; }
    if (name !== 'edit' && S.editor) { S.editor.destroy(); S.editor = null; }
    if (name === 'preview') preview(pane, S.story.doc);
    else if (name === 'revs') revs(pane);
    else edit(pane);
  }
  function preview(pane, doc, note) {
    pane.innerHTML = (note ? '<p class="adm-note">' + note + '</p>' : '') + '<div class="st-preview"><article class="st-page" data-page></article></div>';
    S.preview = RiverEyeStory.mount(pane.querySelector('[data-page]'), { slug: S.story.slug, doc: doc, published_at: S.story.published_at }, { preview: true });
  }
  function edit(pane) {
    pane.innerHTML = '<p class="adm-wait"><span class="skel"></span><span class="skel skel--w60"></span></p>';
    A.script('/admin-editor.js').then(function () {
      if (!S || S.tab !== 'edit') return;
      S.editor = RiverEyeEditor.story(pane, S.story, {
        saved: function (rev, at, doc) {
          var a = doc.attrs || {};
          Object.assign(S.story, { rev: rev, updated_at: at, updated_by: A.me.username, doc: doc, dirty: true, title: title(doc), river: a.river || '', basin: a.basin || '', rivers: Array.isArray(a.rivers) ? a.rivers : [] });
          head();
        },
      });
    }, function () {
      pane.innerHTML = '<p class="adm-empty">編輯器載入失敗，請重新整理。<br>可以先用「預覽」看草稿。</p>';
    });
  }
  function title(doc) { var c = (doc.content || [])[0]; return c && c.content && c.content[0] ? RiverEyeRich.plain(c.content[0]) : ''; }

  /* ---------- 歷史版本：自動存檔摺疊、版本說明（commit message）、任意兩版差異比對 ---------- */
  var REV_KIND = { save: '自動存檔', mark: '紀錄', publish: '發布', restore: '還原' };
  function isAutoRev(r) { return r.kind === 'save' && !r.note; }
  function revChip(r) {
    var cls = r.kind === 'publish' ? ' is-ok' : r.kind === 'mark' ? ' is-brand' : r.kind === 'restore' ? ' is-warn' : '';
    return '<span class="adm-chip' + cls + '">' + esc(REV_KIND[r.kind] || r.kind) + '</span>';
  }
  function revOptLabel(r) {
    var s = '第 ' + r.rev + ' 版・' + (REV_KIND[r.kind] || r.kind) + '・' + (r.username || '系統') + '（' + A.when(r.at).slice(5) + '）';
    if (r.note) s += ' ' + (r.note.length > 22 ? r.note.slice(0, 22) + '…' : r.note);
    return s;
  }
  function timeSpan(newestAt, oldestAt) {
    var a = A.when(oldestAt), b = A.when(newestAt);
    if (!a || a === b) return b;
    return a.slice(0, 10) === b.slice(0, 10) ? a + '–' + b.slice(11) : a.slice(5) + ' ～ ' + b.slice(5);
  }
  function loadRev(rid) {
    S.revCache = S.revCache || {};
    if (!S.revCache[rid]) {
      S.revCache[rid] = A.api('GET', '/api/admin/stories/' + S.id + '/revs/' + rid).catch(function (e) {
        delete S.revCache[rid];
        throw e;
      });
    }
    return S.revCache[rid];
  }

  /* 把 ProseMirror 文件轉成給人讀的區塊陣列，讓差異比對不露出原始 JSON */
  function inlineText(nodes) {
    return (nodes || []).map(function (n) {
      if (!n) return '';
      if (n.type === 'text') {
        var t = n.text || '', link = (n.marks || []).find(function (m) { return m && m.type === 'link' && m.attrs && m.attrs.href; });
        return link ? t + '（' + link.attrs.href + '）' : t;
      }
      if (n.type === 'hard_break') return '\n';
      if (n.type === 'footnote') {
        var a = n.attrs || {};
        return '〔註：' + (a.t || '') + (a.u ? ' ' + a.u : '') + '〕';
      }
      return '';
    }).join('');
  }
  function imgSummary(im) {
    if (!im || !im.src) return '（無相片）';
    var m = /\/api\/media\/([0-9a-f]{8})/.exec(im.src), tag = m ? '#' + m[1] : '';
    var parts = [];
    if (im.cap) parts.push(im.cap);
    else if (im.alt) parts.push(im.alt);
    if (im.by) parts.push(im.by);
    if (im.lic) parts.push(im.lic);
    return (tag ? '[' + tag + '] ' : '') + (parts.join('・') || '相片');
  }
  function mapSummary(m) {
    if (!m) return '沿用上一步地圖';
    var base = m.year ? m.year + ' 年地圖' : /^y:/.test(m.base || '') ? '歷史地圖' : ({ emap: '電子地圖', photo: '正射影像', terrain: '地形', gray: '灰階' }[m.base] || '正射影像');
    var at = Array.isArray(m.at) && m.at.length >= 3 ? m.at[0].toFixed(4) + ',' + m.at[1].toFixed(4) + ' z' + Math.round(m.at[2]) : '';
    var pins = Array.isArray(m.pins) && m.pins.length ? '・標記：' + m.pins.map(function (p) { return p.t || ''; }).filter(Boolean).join('、') : '';
    return base + (at ? '・' + at : '') + (m.river ? '・整條河' : '') + pins;
  }
  function docToBlocks(doc) {
    var out = [];
    if (!doc) return out;
    var da = doc.attrs || {};
    var rivers = (da.river ? [da.river] : []).concat((Array.isArray(da.rivers) ? da.rivers : []).filter(function (r) { return r && r !== da.river; }));
    if (rivers.length || da.basin) out.push({ kind: '河川標籤', text: rivers.join('、') + (da.basin ? '（' + da.basin + '流域）' : '') });
    if (da.sound && da.sound.audio) out.push({ kind: '聽著讀錄音', text: [da.sound.name, da.sound.by, da.sound.lic].filter(Boolean).join('・') });
    function add(kind, text, hidden, prefix) {
      var k = (prefix ? prefix + '・' : '') + kind + (hidden ? '（先不公開）' : '');
      out.push({ kind: k, text: String(text || '').trim() });
    }
    function paraJoin(nodes) {
      return (nodes || []).map(function (c) { return inlineText(c.content); }).filter(Boolean).join('\n');
    }
    function walk(nodes, prefix, parentHid) {
      (nodes || []).forEach(function (n) {
        if (!n) return;
        var a = n.attrs || {}, hid = !!(parentHid || a.hidden);
        switch (n.type) {
          case 'cover': {
            var ch = n.content || [];
            if (a.img && a.img.src) add('封面相片', imgSummary(a.img), false, '');
            add('封面標題', inlineText(ch[0] && ch[0].content), false, '');
            var sub = inlineText(ch[1] && ch[1].content);
            if (sub) add('封面副標', sub, false, '');
            break;
          }
          case 'chapter':
            add('章名', (a.era ? '[' + a.era + '] ' : '') + inlineText(n.content) + (a.img && a.img.src ? '（含章節封面 ' + imgSummary(a.img) + '）' : ''), hid, prefix);
            break;
          case 'heading':
            add(a.level === 3 ? '次小標' : '小標', inlineText(n.content), hid, prefix);
            break;
          case 'paragraph': {
            var pt = inlineText(n.content);
            if (pt) add('段落', pt, hid, prefix);
            break;
          }
          case 'quote':
            add('引言', paraJoin(n.content) + (a.who ? '\n—— ' + a.who : ''), hid, prefix);
            break;
          case 'bullet_list':
          case 'ordered_list': {
            var ord = n.type === 'ordered_list', start = +a.order || 1;
            (n.content || []).forEach(function (li, idx) {
              var body = (li.content || []).map(function (c) { return c.type === 'paragraph' ? inlineText(c.content) : RiverEyeRich.plain(c); }).filter(Boolean).join('\n');
              if (body) add(ord ? '編號清單' : '項目清單', (ord ? (start + idx) + '. ' : '• ') + body, hid, prefix);
            });
            break;
          }
          case 'scrolly':
            (n.content || []).forEach(function (st, idx) {
              var sh = !!(hid || (st.attrs && st.attrs.hidden));
              add('地圖步驟 ' + (idx + 1), mapSummary(st.attrs && st.attrs.map), sh, prefix);
              walk(st.content, '地圖', sh);
            });
            break;
          case 'photo':
            add('相片', imgSummary(a.img) + (a.size && a.size !== 'column' ? '（版型：' + a.size + '）' : ''), hid, prefix);
            break;
          case 'gallery':
            add('相簿', (a.cap ? a.cap + '：' : '') + (a.items || []).map(imgSummary).join(' ｜ '), hid, prefix);
            break;
          case 'compare':
            add('今昔對比', ((a.labels || []).join(' vs ') || '對比') + (a.cap ? '・' + a.cap : '') + '：' + imgSummary(a.a) + ' / ' + imgSummary(a.b), hid, prefix);
            break;
          case 'overlay':
            add('滿版圖文', imgSummary(a.img) + '\n' + paraJoin(n.content), hid, prefix);
            break;
          case 'side':
            add('圖文並排', imgSummary(a.img) + '\n' + paraJoin(n.content), hid, prefix);
            break;
          case 'timeline':
            (n.content || []).forEach(function (mo) {
              add('時間軸', ((mo.attrs && mo.attrs.when) ? mo.attrs.when + '：' : '') + paraJoin(mo.content), hid, prefix);
            });
            break;
          case 'stats':
            add('數字重點', (a.items || []).map(function (x) { return [x.v, x.u, x.l].filter(Boolean).join(' '); }).join(' ｜ '), hid, prefix);
            break;
          case 'chart':
            add('圖表', (a.title || '圖表') + (a.unit ? '（' + a.unit + '）' : '') + '：' + (a.rows || []).map(function (x) { return x.l + '=' + x.v; }).join('、'), hid, prefix);
            break;
          case 'video':
            add('影片', 'YouTube ' + (a.yt || '') + (a.cap ? '・' + a.cap : ''), hid, prefix);
            break;
          case 'live':
            add('即時資料', a.part || 'now', hid, prefix);
            break;
          case 'ask':
            add('問問河引導', (a.q || []).join(' ｜ '), hid, prefix);
            break;
          case 'act':
            add('行動區塊', '去記錄這條河', hid, prefix);
            break;
          case 'divider':
            add('分隔線', a.kind || 'line', hid, prefix);
            break;
        }
      });
    }
    walk(doc.content, '', false);
    return out;
  }

  /* 通用 LCS 序列比對（先裁切頭尾相同段，超大序列退回前後綴比對防卡頓） */
  function lcsDiff(a, b, keyFn, maxCells) {
    var i = 0, j = 0, endA = a.length, endB = b.length;
    var ka = a.map(keyFn), kb = b.map(keyFn);
    var head = [], tail = [];
    while (i < endA && j < endB && ka[i] === kb[j]) { head.push({ op: 'eq', a: a[i], b: b[j] }); i++; j++; }
    while (endA > i && endB > j && ka[endA - 1] === kb[endB - 1]) { tail.push({ op: 'eq', a: a[endA - 1], b: b[endB - 1] }); endA--; endB--; }
    tail.reverse();
    var m = endA - i, n = endB - j, mid = [];
    if (m === 0) {
      for (var y = j; y < endB; y++) mid.push({ op: 'add', b: b[y] });
    } else if (n === 0) {
      for (var x = i; x < endA; x++) mid.push({ op: 'del', a: a[x] });
    } else if (m * n > (maxCells || 200000)) {
      for (var x2 = i; x2 < endA; x2++) mid.push({ op: 'del', a: a[x2] });
      for (var y2 = j; y2 < endB; y2++) mid.push({ op: 'add', b: b[y2] });
    } else {
      var w = n + 1, dp = new Int32Array((m + 1) * w);
      for (var r = m - 1; r >= 0; r--) {
        for (var c = n - 1; c >= 0; c--) {
          dp[r * w + c] = ka[i + r] === kb[j + c] ? dp[(r + 1) * w + (c + 1)] + 1 : Math.max(dp[(r + 1) * w + c], dp[r * w + (c + 1)]);
        }
      }
      var r2 = 0, c2 = 0;
      while (r2 < m && c2 < n) {
        if (ka[i + r2] === kb[j + c2]) { mid.push({ op: 'eq', a: a[i + r2], b: b[j + c2] }); r2++; c2++; }
        else if (dp[(r2 + 1) * w + c2] >= dp[r2 * w + (c2 + 1)]) { mid.push({ op: 'del', a: a[i + r2] }); r2++; }
        else { mid.push({ op: 'add', b: b[j + c2] }); c2++; }
      }
      while (r2 < m) { mid.push({ op: 'del', a: a[i + r2] }); r2++; }
      while (c2 < n) { mid.push({ op: 'add', b: b[j + c2] }); c2++; }
    }
    return head.concat(mid, tail);
  }
  /* 把相鄰的同類刪除＋新增配對成「修改」，方便做行內字詞標色 */
  function diffDocs(docA, docB) {
    var raw = lcsDiff(docToBlocks(docA), docToBlocks(docB), function (x) { return x.kind + '\n' + x.text; }, 200000);
    var out = [], k = 0;
    while (k < raw.length) {
      if (raw[k].op === 'eq') { out.push(raw[k++]); continue; }
      var dels = [], adds = [];
      while (k < raw.length && raw[k].op !== 'eq') {
        if (raw[k].op === 'del') dels.push(raw[k].a); else adds.push(raw[k].b);
        k++;
      }
      var d = 0, a = 0;
      while (d < dels.length && a < adds.length) {
        if (dels[d].kind === adds[a].kind) { out.push({ op: 'chg', a: dels[d++], b: adds[a++] }); }
        else {
          var matchA = -1;
          for (var p = a + 1; p < adds.length; p++) { if (adds[p].kind === dels[d].kind) { matchA = p; break; } }
          if (matchA > 0) {
            while (a < matchA) out.push({ op: 'add', b: adds[a++] });
          } else {
            out.push({ op: 'del', a: dels[d++] });
          }
        }
      }
      while (d < dels.length) out.push({ op: 'del', a: dels[d++] });
      while (a < adds.length) out.push({ op: 'add', b: adds[a++] });
    }
    return out;
  }
  function inlineDiffHTML(strA, strB) {
    var ta = String(strA || '').match(/[A-Za-z0-9_.-]+|\s+|[\s\S]/g) || [];
    var tb = String(strB || '').match(/[A-Za-z0-9_.-]+|\s+|[\s\S]/g) || [];
    var ops = lcsDiff(ta, tb, function (x) { return x; }, 120000);
    var html = '', buf = '', cur = '';
    function flush() {
      if (!buf) return;
      if (cur === 'del') html += '<del class="st-diff-del">' + esc(buf) + '</del>';
      else if (cur === 'add') html += '<ins class="st-diff-ins">' + esc(buf) + '</ins>';
      else html += esc(buf);
      buf = '';
    }
    ops.forEach(function (x) {
      if (x.op !== cur) { flush(); cur = x.op; }
      buf += x.op === 'add' ? x.b : x.a;
    });
    flush();
    return html;
  }

  function renderDiff(box, revA, revB, showAll) {
    S.diffState = { revA: revA, revB: revB, showAll: !!showAll };
    var ops = diffDocs(revA.doc, revB.doc);
    var nAdd = 0, nDel = 0, nChg = 0;
    ops.forEach(function (x) { if (x.op === 'add') nAdd++; else if (x.op === 'del') nDel++; else if (x.op === 'chg') nChg++; });
    var totalDiff = nAdd + nDel + nChg;
    var keep = ops.map(function (x) { return showAll || x.op !== 'eq'; });
    if (!showAll) {
      ops.forEach(function (x, i) {
        if (x.op !== 'eq') { if (i > 0) keep[i - 1] = true; if (i + 1 < ops.length) keep[i + 1] = true; }
      });
    }
    var rowsHTML = '';
    if (!totalDiff) {
      rowsHTML = '<p class="st-diff-same">這兩個版本的內容完全相同。</p>';
    } else {
      var skipped = 0;
      function flushSkip() {
        if (!skipped) return;
        rowsHTML += '<button type="button" class="st-diff-skip" data-diff-all="1">⋯ 省略 ' + skipped + ' 個未變動區塊（顯示全文）</button>';
        skipped = 0;
      }
      ops.forEach(function (x, i) {
        if (!keep[i]) { skipped++; return; }
        flushSkip();
        var kind = x.op === 'add' ? x.b.kind : x.a.kind;
        var mark = x.op === 'add' ? '+' : x.op === 'del' ? '−' : x.op === 'chg' ? '~' : ' ';
        var body = x.op === 'chg' ? inlineDiffHTML(x.a.text, x.b.text) : esc(x.op === 'add' ? x.b.text : x.a.text);
        rowsHTML += '<div class="st-diff-row is-' + x.op + '"><span class="st-diff-mark" aria-hidden="true">' + mark + '</span>'
          + '<div class="st-diff-body"><span class="st-diff-kind">' + esc(kind) + '</span><div class="st-diff-text">' + body + '</div></div></div>';
      });
      flushSkip();
    }
    var metaLine = function (tagLabel, r) {
      return '<div class="st-diff-side"><span class="adm-chip">' + tagLabel + '</span><b>第 ' + r.rev + ' 版</b><span class="st-rev-who">' + esc(r.username || r.by || '系統') + '</span><span class="st-rev-at">' + A.when(r.at) + '</span>'
        + (r.note ? '<span class="st-diff-note">' + esc(r.note) + '</span>' : '') + '</div>';
    };
    box.innerHTML = '<section class="st-diff" aria-label="版本差異比較">'
      + '<div class="st-diff-head"><div class="st-diff-title"><h3>差異比較</h3>'
      + (totalDiff
        ? (nAdd ? '<span class="adm-chip is-ok">+' + nAdd + ' 新增</span>' : '')
          + (nChg ? '<span class="adm-chip is-brand">~' + nChg + ' 修改</span>' : '')
          + (nDel ? '<span class="adm-chip is-danger">−' + nDel + ' 刪除</span>' : '')
        : '<span class="adm-chip">無差異</span>')
      + '</div><div class="adm-acts">'
      + '<button type="button" class="btn btn--small btn--secondary" data-diff-swap>交換方向</button>'
      + (totalDiff ? '<button type="button" class="btn btn--small btn--secondary" data-diff-all="' + (showAll ? '0' : '1') + '">' + (showAll ? '只看差異' : '顯示全文') + '</button>' : '')
      + '<button type="button" class="btn btn--small btn--secondary" data-rev-close>關閉</button></div></div>'
      + '<div class="st-diff-meta">' + metaLine('舊版', revA) + metaLine('新版', revB) + '</div>'
      + '<div class="st-diff-list">' + rowsHTML + '</div></section>';
  }
  function runDiff(idA, idB, btn) {
    if (!idA || !idB) return;
    if (String(idA) === String(idB)) { A.toast('請選擇兩個不同的版本'); return; }
    if (S.preview) { S.preview.destroy(); S.preview = null; }
    var box = S.el.querySelector('[data-revview]');
    if (!box) return;
    box.innerHTML = '<p class="adm-wait"><span class="skel"></span><span class="skel skel--w60"></span></p>';
    S.pick = [+idA, +idB];
    syncPickUI();
    A.run(btn, function () {
      return Promise.all([loadRev(+idA), loadRev(+idB)]).then(function (pair) {
        if (!S || S.tab !== 'revs') return;
        renderDiff(box, pair[0], pair[1], false);
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }).catch(function () { box.innerHTML = ''; });
  }
  function syncPickUI() {
    if (!S || !S.el) return;
    var pick = S.pick || [];
    S.el.querySelectorAll('[data-pick]').forEach(function (cb) {
      var on = pick.indexOf(+cb.getAttribute('data-pick')) >= 0;
      cb.checked = on;
      var li = cb.closest('li');
      if (li) li.classList.toggle('is-picked', on);
    });
    S.el.querySelectorAll('.st-rev-fold').forEach(function (det) {
      var has = !!det.querySelector('input[data-pick]:checked');
      var badge = det.querySelector('[data-fold-picked]');
      if (badge) badge.hidden = !has;
    });
    var selA = S.el.querySelector('[data-diff-a]'), selB = S.el.querySelector('[data-diff-b]');
    if (selA && selB && pick.length === 2 && S.revRows) {
      var idxA = S.revRows.findIndex(function (r) { return r.id === pick[0]; });
      var idxB = S.revRows.findIndex(function (r) { return r.id === pick[1]; });
      var older = idxA > idxB ? pick[0] : pick[1], newer = idxA > idxB ? pick[1] : pick[0];
      selA.value = String(older);
      selB.value = String(newer);
    }
  }
  function revRowHTML(r, picked) {
    var on = picked.indexOf(r.id) >= 0;
    return '<li data-rev-id="' + r.id + '"' + (on ? ' class="is-picked"' : '') + '>'
      + '<label class="st-rev-pick" title="勾選任意兩版比對"><input type="checkbox" data-pick="' + r.id + '"' + (on ? ' checked' : '') + ' aria-label="勾選比對第 ' + r.rev + ' 版"></label>'
      + '<div class="st-rev-main"><div class="st-rev-top">' + revChip(r) + '<b>第 ' + r.rev + ' 版</b><span class="st-rev-who">' + esc(r.username || '系統') + '</span><span class="st-rev-at">' + A.when(r.at) + '</span></div>'
      + (r.note ? '<p class="st-rev-note">' + esc(r.note) + '</p>' : '') + '</div>'
      + '<div class="st-rev-acts">'
      + '<button type="button" class="btn btn--secondary" data-note="' + r.id + '">' + (r.note ? '改說明' : '留言') + '</button>'
      + '<button type="button" class="btn btn--secondary" data-rev="' + r.id + '">預覽</button>'
      + '<button type="button" class="btn btn--secondary" data-restore="' + r.id + '" data-n="' + r.rev + '">還原</button></div></li>';
  }
  function paintRevs(pane) {
    var rows = S.revRows || [], picked = S.pick || [];
    var groups = [], autoCount = 0;
    rows.forEach(function (r) {
      if (isAutoRev(r)) {
        autoCount++;
        var last = groups[groups.length - 1];
        if (last && last.fold) last.items.push(r);
        else groups.push({ fold: true, items: [r] });
      } else {
        groups.push({ fold: false, item: r });
      }
    });
    var bar = '';
    if (rows.length >= 2) {
      var defB = S.diffB && rows.some(function (r) { return r.id === S.diffB; }) ? S.diffB : rows[0].id;
      var prevMajor = rows.find(function (r, idx) { return idx > 0 && !isAutoRev(r); });
      var defA = S.diffA && rows.some(function (r) { return r.id === S.diffA; }) ? S.diffA : (prevMajor ? prevMajor.id : rows[1].id);
      var optsA = rows.map(function (r) { return '<option value="' + r.id + '"' + (r.id === defA ? ' selected' : '') + '>' + esc(revOptLabel(r)) + '</option>'; }).join('');
      var optsB = rows.map(function (r) { return '<option value="' + r.id + '"' + (r.id === defB ? ' selected' : '') + '>' + esc(revOptLabel(r)) + '</option>'; }).join('');
      bar = '<div class="st-diff-bar"><div class="st-diff-sels">'
        + '<select data-diff-a aria-label="基準版本（舊）">' + optsA + '</select>'
        + '<span class="st-diff-arrow" aria-hidden="true">→</span>'
        + '<select data-diff-b aria-label="對照版本（新）">' + optsB + '</select></div>'
        + '<div class="st-diff-bar-acts"><button type="button" class="btn btn--small btn--primary" data-diff-go>比對差異</button>'
        + (autoCount ? '<button type="button" class="btn btn--small btn--secondary" data-fold-all>' + (S.unfoldAll ? '摺疊自動存檔' : '展開自動存檔（' + autoCount + '）') + '</button>' : '')
        + '</div></div>';
    } else if (autoCount) {
      bar = '<div class="st-diff-bar"><div class="st-diff-bar-acts"><button type="button" class="btn btn--small btn--secondary" data-fold-all>' + (S.unfoldAll ? '摺疊自動存檔' : '展開自動存檔（' + autoCount + '）') + '</button></div></div>';
    }
    var listHTML = groups.map(function (g) {
      if (!g.fold) return revRowHTML(g.item, picked);
      var items = g.items, newest = items[0], oldest = items[items.length - 1];
      var range = oldest.rev === newest.rev ? '第 ' + newest.rev + ' 版' : '第 ' + oldest.rev + '–' + newest.rev + ' 版';
      var who = [];
      items.forEach(function (x) { var n = x.username || '系統'; if (who.indexOf(n) < 0) who.push(n); });
      var hasPicked = items.some(function (x) { return picked.indexOf(x.id) >= 0; });
      return '<li class="st-rev-fold-wrap"><details class="st-rev-fold"' + (S.unfoldAll ? ' open' : '') + '>'
        + '<summary class="st-rev-fold-sum"><span class="st-rev-caret" aria-hidden="true"></span><span class="adm-chip">自動存檔</span>'
        + '<span class="grow"><b>' + items.length + ' 筆</b>（' + range + '）・' + esc(who.join('、')) + '・' + esc(timeSpan(newest.at, oldest.at)) + '</span>'
        + '<span class="adm-chip is-brand" data-fold-picked' + (hasPicked ? '' : ' hidden') + '>已選比對</span></summary>'
        + '<ul class="st-revs is-sub">' + items.map(function (x) { return revRowHTML(x, picked); }).join('') + '</ul></details></li>';
    }).join('');
    pane.innerHTML = '<p class="adm-note">發布、還原與寫過說明的版本都會永久保留；未寫說明的自動存檔預設摺疊（保留最近 50 份）。勾選任意兩筆或從上方選單即可比對差異。</p>'
      + bar + '<div data-revview></div><ul class="st-revs">' + listHTML + '</ul>';
    if (S.diffState) {
      var curA = rows.find(function (r) { return r.id === S.diffState.revA.id; });
      var curB = rows.find(function (r) { return r.id === S.diffState.revB.id; });
      if (curA && curB) {
        S.diffState.revA.note = curA.note;
        S.diffState.revB.note = curB.note;
        renderDiff(pane.querySelector('[data-revview]'), S.diffState.revA, S.diffState.revB, S.diffState.showAll);
      }
    }
  }
  function revs(pane) {
    pane.innerHTML = '<p class="adm-wait"><span class="skel"></span></p>';
    S.pick = [];
    S.diffState = null;
    S.unfoldAll = false;
    S.revCache = {};
    A.api('GET', '/api/admin/stories/' + S.id + '/revs').then(function (rows) {
      if (!S || S.tab !== 'revs') return;
      S.revRows = rows || [];
      paintRevs(pane);
    }).catch(function (e) { pane.innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }

  /* 發布前檢查：讀者看得到的問題先列出來（相片缺替代文字、署名或授權，空白的章名，先不公開的區塊） */
  function problems(doc) {
    var out = [], photos = 0, hidden = 0;
    (function walk(n, inHidden) {
      var a = n.attrs || {};
      if (a.hidden) { hidden++; inHidden = true; }
      if (!inHidden) ['img', 'a', 'b'].concat((a.items || []).map(function (_, i) { return i; })).forEach(function (k) {
        var im = typeof k === 'number' ? a.items[k] : a[k];
        if (!im || !im.src) return;
        photos++;
        if (!im.alt) out.push('第 ' + photos + ' 張相片沒有替代文字（看不到圖的讀者聽不到它是什麼）');
        if (!im.by || !im.lic) out.push('第 ' + photos + ' 張相片缺拍攝者或授權');
      });
      if (n.type === 'chapter' && !inHidden && !RiverEyeRich.plain(n) && out.indexOf('有一個章名是空白的') < 0) out.push('有一個章名是空白的');
      (n.content || []).forEach(function (c) { walk(c, inHidden); });
    })(doc, false);
    if (hidden) out.push(hidden + ' 處設成先不公開，讀者看不到');
    if (!title(doc)) out.push('故事沒有標題');
    return out;
  }
  function publish(btn) {
    var go = function (note) {
      return A.run(btn, function () {
        return A.api('POST', '/api/admin/stories/' + S.id + '/publish', { rev: S.story.rev, note: note || '' }).then(function (r) {
          S.story.published_at = r.at;
          S.story.dirty = false;
          head();
          if (S.tab === 'revs') revs(S.el.querySelector('[data-pane]'));
          A.toast('已發布');
        });
      });
    };
    if (S.editor) S.editor.flush();
    var wait = S.editor ? S.editor.saving() : Promise.resolve();
    wait.then(function () {
      var list = problems(S.story.doc);
      var warn = list.length ? '<ul class="adm-dlg-text">' + list.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '';
      return A.dialog({
        title: list.length ? '發布前檢查' : '發布這篇故事',
        ok: list.length ? '仍要發布' : '發布',
        body: warn + '<div class="field adm-form"><label for="pubNote">這次改了什麼（選填）</label><input id="pubNote" name="note" maxlength="200" placeholder="例如：補齊專訪註腳、調整封面副標"></div>',
      }).then(function (data) { if (data) return go(String(data.get('note') || '').trim()); });
    }).catch(function (e) { if (e && e.status === 409) A.toast('這篇故事在別處改過了，請重新整理'); });
  }
  function onChange(event) {
    var cb = event.target.closest && event.target.closest('[data-pick]');
    if (!cb || !S || S.tab !== 'revs') return;
    var rid = +cb.getAttribute('data-pick');
    S.pick = S.pick || [];
    if (cb.checked) {
      if (S.pick.indexOf(rid) < 0) {
        if (S.pick.length >= 2) S.pick.shift();
        S.pick.push(rid);
      }
    } else {
      S.pick = S.pick.filter(function (x) { return x !== rid; });
    }
    syncPickUI();
    if (S.pick.length === 2) {
      var rows = S.revRows || [];
      var idx0 = rows.findIndex(function (r) { return r.id === S.pick[0]; });
      var idx1 = rows.findIndex(function (r) { return r.id === S.pick[1]; });
      var older = idx0 > idx1 ? S.pick[0] : S.pick[1], newer = idx0 > idx1 ? S.pick[1] : S.pick[0];
      S.diffA = older;
      S.diffB = newer;
      runDiff(older, newer);
    }
  }
  function click(event) {
    var b = event.target.closest('[data-tab]');
    if (b) { tab(b.getAttribute('data-tab')); return; }
    if ((b = event.target.closest('[data-diff-go]'))) {
      var selA = S.el.querySelector('[data-diff-a]'), selB = S.el.querySelector('[data-diff-b]');
      if (selA && selB) {
        S.diffA = +selA.value;
        S.diffB = +selB.value;
        runDiff(S.diffA, S.diffB, b);
      }
      return;
    }
    if ((b = event.target.closest('[data-diff-swap]'))) {
      if (S.diffState) {
        var nextA = S.diffState.revB, nextB = S.diffState.revA;
        S.diffA = nextA.id;
        S.diffB = nextB.id;
        var selA2 = S.el.querySelector('[data-diff-a]'), selB2 = S.el.querySelector('[data-diff-b]');
        if (selA2) selA2.value = String(nextA.id);
        if (selB2) selB2.value = String(nextB.id);
        renderDiff(S.el.querySelector('[data-revview]'), nextA, nextB, S.diffState.showAll);
      }
      return;
    }
    if ((b = event.target.closest('[data-diff-all]'))) {
      if (S.diffState) renderDiff(S.el.querySelector('[data-revview]'), S.diffState.revA, S.diffState.revB, b.getAttribute('data-diff-all') === '1');
      return;
    }
    if ((b = event.target.closest('[data-rev-close]'))) {
      if (S.preview) { S.preview.destroy(); S.preview = null; }
      S.diffState = null;
      var rv = S.el.querySelector('[data-revview]');
      if (rv) rv.innerHTML = '';
      return;
    }
    if ((b = event.target.closest('[data-fold-all]'))) {
      S.unfoldAll = !S.unfoldAll;
      S.el.querySelectorAll('.st-rev-fold').forEach(function (d) { d.open = S.unfoldAll; });
      var autoN = (S.revRows || []).filter(isAutoRev).length;
      b.textContent = S.unfoldAll ? '摺疊自動存檔' : '展開自動存檔（' + autoN + '）';
      return;
    }
    if ((b = event.target.closest('[data-note]'))) {
      var rid = +b.getAttribute('data-note'), row = (S.revRows || []).find(function (x) { return x.id === rid; });
      if (!row) return;
      A.dialog({
        title: '第 ' + row.rev + ' 版說明', ok: '儲存',
        body: '<div class="field adm-form"><label for="revNote">改了什麼</label><input id="revNote" name="note" maxlength="200" value="' + esc(row.note || '') + '" placeholder="例如：補完訪談段落、修正錯字"></div>'
          + '<p class="adm-note">加上說明後會移出自動存檔摺疊，並永久保留；留空儲存可清除說明。</p>',
      }).then(function (data) {
        if (!data) return;
        var note = String(data.get('note') || '').trim();
        return A.run(b, function () {
          return A.api('PUT', '/api/admin/stories/' + S.id + '/revs/' + rid, { note: note }).then(function (res) {
            row.note = res.note;
            if (S.revCache && S.revCache[rid]) S.revCache[rid].then(function (x) { x.note = res.note; }).catch(function () {});
            paintRevs(S.el.querySelector('[data-pane]'));
            A.toast(res.note ? '已儲存版本說明' : '已清除說明');
          });
        });
      }).catch(function () {});
      return;
    }
    if ((b = event.target.closest('[data-rev]'))) {
      A.run(b, function () {
        return loadRev(+b.getAttribute('data-rev')).then(function (r) {
          if (S.preview) S.preview.destroy();
          S.diffState = null;
          var box = S.el.querySelector('[data-revview]');
          box.innerHTML = '';
          var label = '第 ' + r.rev + ' 版（' + esc(r.username || r.by || '系統') + '・' + A.when(r.at) + '）' + (r.note ? '：' + esc(r.note) : '');
          preview(box, r.doc, '<span class="st-rev-pvbar"><span>' + label + '</span><button type="button" class="btn btn--small btn--secondary" data-rev-close>關閉預覽</button></span>');
          box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }).catch(function () {});
      return;
    }
    if ((b = event.target.closest('[data-restore]'))) {
      var n = b.getAttribute('data-n'), ridRestore = b.getAttribute('data-restore');
      A.dialog({
        title: '還原第 ' + n + ' 版？', ok: '還原',
        body: '<p class="adm-dlg-text">這一版會變成新的草稿；現在的草稿留在歷史版本裡，隨時可以再換回來。</p>'
          + '<div class="field adm-form"><label for="resNote">還原說明（選填）</label><input id="resNote" name="note" maxlength="200" placeholder="例如：誤刪第二章，先退回這一版"></div>',
      }).then(function (data) {
        if (!data) return;
        var note = String(data.get('note') || '').trim();
        A.run(b, function () {
          return A.api('POST', '/api/admin/stories/' + S.id + '/restore/' + ridRestore, { rev: S.story.rev, note: note }).then(function () {
            return A.api('GET', '/api/admin/stories/' + S.id);
          }).then(function (s) { S.story = s; head(); tab(EDITOR ? 'edit' : 'preview'); A.toast('已還原成草稿'); });
        }).catch(function () {});
      });
      return;
    }
    if (!(b = event.target.closest('[data-do]'))) return;
    var what = b.getAttribute('data-do');
    if (what === 'publish') publish(b);
    else if (what === 'unpublish') A.confirm('下架這篇故事？', '讀者會看不到它；草稿與歷史版本都留著，隨時可以再發布。', '下架', true).then(function (ok) {
      if (ok) A.run(b, function () { return A.api('POST', '/api/admin/stories/' + S.id + '/unpublish', {}).then(function () { S.story.published_at = 0; S.story.dirty = true; head(); A.toast('已下架'); }); }).catch(function () {});
    });
    else if (what === 'slug') A.dialog({
      title: '網址代碼', ok: '儲存',
      body: '<div class="field adm-form"><label for="stSlug">' + esc(location.host) + '/story/</label><input id="stSlug" name="slug" required maxlength="40" value="' + esc(S.story.slug) + '"></div><p class="adm-note">換了之後，舊的網址就打不開了。</p>',
    }).then(function (data) {
      if (data) return A.api('PUT', '/api/admin/stories/' + S.id, { slug: String(data.get('slug')).trim() }).then(function (r) { S.story.slug = r.slug; head(); A.toast('已更新網址'); });
    }).catch(function (e) { A.toast(e.message); });
    else if (what === 'delete') A.confirm('刪除〈' + (S.story.title || '') + '〉？', '草稿、已發布的版本與所有歷史版本都會刪掉，不能復原。', '刪除', true).then(function (ok) {
      if (ok) A.run(b, function () { return A.api('DELETE', '/api/admin/stories/' + S.id).then(function () { A.toast('已刪除'); A.go('/admin/stories', true); }); }).catch(function () {});
    });
  }

  A.sections.stories = {
    mount: function (el, rest) {
      S = { el: el, tab: 'edit' };
      if (rest[0] && /^\d+$/.test(rest[0])) detail(el, +rest[0]);
      else list(el);
    },
    unmount: function () {
      if (!S) return;
      if (S.editor) { S.editor.flush(); S.editor.destroy(); }
      if (S.preview) S.preview.destroy();
      S.el.onclick = null;
      S.el.onchange = null;
      S = null;
    },
  };
})();
