/* admin-review.js：審查佇列（/admin/review）。一則一張卡：相片（左右滑、點了放大翻頁；只有聲音的是聲譜圖）、焦點那一則的小地圖、
 * 當時的環境與兩公里內的放流口、標籤（模型的建議 ✓／✕、使用者勾的可拿掉、可加）、可以直接改的欄位；
 * 通過／不通過（預設理由加自訂，理由會出現在記錄者的「我的紀錄」）。預設看最舊的待審查。
 * 快捷鍵（不在輸入框時）：A 通過、R 不通過、J 下一則、K 上一則、X 勾選。勾選多則可以一次通過或不通過。
 * 未公開回報的相片要帶身分取（blob 網址），離開時釋放。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc;
  var CATS = ['鳥類', '兩棲類', '昆蟲', '流水', '風景', '活動', '垃圾', '油污', '泡沫', '異味', '死魚', '噪音', '其他'];
  try { // 標籤快照（tags.go 放在頁面裡）：隱藏的也列，篩選與舊紀錄才對得上
    var snap = JSON.parse((document.getElementById('tags') || {}).textContent || 'null');
    if (Array.isArray(snap) && snap.length) CATS = snap.map(function (c) { return c.name; });
  } catch (_) {}
  var SRC = { user: '使用者', admin: '管理員', sound: '聲音辨識', photo: '相片辨識', ai: 'AI 整理' };
  var AI_STATE = { queued: '排隊中', retry: '稍後重試', failed: '失敗', off: '沒有開放' };
  var LEVEL = ['沒有', '零星', '明顯', '大量'], NEED = ['不用處理', '值得留意', '需要處理', '緊急'];
  var REASONS = ['相片看不清楚', '和河川沒有關係', '重複的紀錄', '位置不正確', '相片含有個人資料', '內容不適合公開'];
  var PAGE = 20;
  var S = null;

  function q(name) { return new URLSearchParams(location.search).get(name); }
  function query() {
    var p = new URLSearchParams({ limit: String(PAGE), offset: String(S.items.length), order: S.order === 'ai' ? 'asc' : S.order });
    if (S.order === 'ai') p.set('sort', 'ai');
    if (S.status) p.set('status', S.status);
    if (S.category) p.set('tag', S.category);
    if (S.q) p.set('q', S.q);
    return '/api/admin/reports?' + p.toString();
  }
  function remember() { // 篩選條件寫進網址，重新整理還在
    var p = new URLSearchParams();
    if (S.status !== '待審查') p.set('status', S.status || 'all');
    if (S.category) p.set('tag', S.category);
    if (S.q) p.set('q', S.q);
    if (S.order !== 'asc') p.set('order', S.order);
    history.replaceState(history.state, '', '/admin/review' + (p.toString() ? '?' + p.toString() : ''));
  }

  /* ---------- 畫面 ---------- */
  function shell() {
    var c = S.counts, total = (c['待審查'] || 0) + (c['通過'] || 0) + (c['不通過'] || 0);
    var seg = [['待審查', '待審查'], ['通過', '通過'], ['不通過', '不通過'], ['', '全部']].map(function (x) {
      var n = x[0] ? c[x[0]] || 0 : total;
      return '<button type="button" data-status="' + x[0] + '" aria-pressed="' + (S.status === x[0]) + '">' + x[1] + '<b>' + A.num(n) + '</b></button>';
    }).join('');
    return A.head('審查', '<button type="button" class="btn btn--small btn--secondary" data-new><span class="i i-plus"></span>新增紀錄</button>' + A.csvButton('reports'),
      '<span class="rv-keys"><kbd>A</kbd> 通過　<kbd>R</kbd> 不通過　<kbd>J</kbd><kbd>K</kbd> 下一則／上一則　<kbd>X</kbd> 勾選</span>')
      + '<div class="adm-seg" role="group" aria-label="狀態">' + seg + '</div>'
      + '<div class="adm-filters"><input type="search" data-q placeholder="搜尋編號、河川、地標、說明、帳號" value="' + esc(S.q) + '" aria-label="搜尋">'
      + '<select data-cat aria-label="標籤"><option value="">全部標籤</option>' + CATS.map(function (k) { return '<option' + (k === S.category ? ' selected' : '') + '>' + k + '</option>'; }).join('') + '</select>'
      + '<select data-order aria-label="排序"><option value="asc"' + (S.order === 'asc' ? ' selected' : '') + '>最舊的先</option><option value="desc"' + (S.order === 'desc' ? ' selected' : '') + '>最新的先</option><option value="ai"' + (S.order === 'ai' ? ' selected' : '') + '>AI 建議優先</option></select></div>'
      + '<div class="rv-bar" data-batch hidden><span>已選 <b data-n>0</b> 則</span><button type="button" class="btn btn--small rv-ok" data-batch-act="ok">全部通過</button>'
      + '<button type="button" class="btn btn--small btn--secondary btn--danger" data-batch-act="no">全部不通過</button><button type="button" class="btn--link" data-batch-act="all">全選這一頁</button>'
      + '<button type="button" class="btn--link" data-batch-act="clear">取消</button></div>'
      + '<div class="rv-list" data-list></div><div class="adm-acts" data-moreline hidden><button type="button" class="btn btn--secondary btn--block" data-more>再載入 ' + PAGE + ' 則</button></div>';
  }
  function statusChip(st) { return '<span class="adm-chip ' + (st === '通過' ? 'is-ok' : st === '不通過' ? 'is-danger' : 'is-warn') + '" data-st>' + esc(st) + '</span>'; }
  function opts(list, cur) {
    var all = cur && list.indexOf(cur) < 0 ? [cur].concat(list) : list;
    return all.map(function (k) { return '<option' + (k === cur ? ' selected' : '') + '>' + esc(k) + '</option>'; }).join('');
  }
  function context(c) {
    if (!c) return '<li>沒有快照（較早的紀錄，或送出時沒有資料）</li>';
    var out = [];
    (c.alerts || []).forEach(function (a) { out.push('示警：' + esc(a.title)); });
    if (c.water) out.push('水位站 ' + esc(c.water.station) + '（' + km(c.water.dist) + '）' + (typeof c.water.level === 'number' ? ' ' + c.water.level.toFixed(2) + ' m' : '') + (/^[123]$/.test(c.water.state) ? '・' + c.water.state + ' 級警戒' : ''));
    if (c.rain && typeof c.rain.h24 === 'number') out.push('雨量 ' + esc(c.rain.station) + '：24 小時 ' + c.rain.h24 + ' mm');
    if (c.rpi && typeof c.rpi.value === 'number') out.push('水質 ' + esc(c.rpi.station) + '：RPI ' + c.rpi.value + '（' + esc(c.rpi.date) + '）');
    if (c.outlets && c.outlets.n) out.push('兩公里內放流口 ' + c.outlets.n + ' 個' + (c.outlets.penalized ? '（' + c.outlets.penalized + ' 個近三年被裁處過）' : ''));
    return out.length ? out.map(function (x) { return '<li>' + x + '</li>'; }).join('') : '<li>附近沒有測站資料</li>';
  }
  function km(m) { return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(1) + ' km'; }
  function cardHTML(x) {
    var n = x.photos.length, at = x.photo_lat != null ? x.photo_lat + ',' + x.photo_lon : '';
    return '<article class="rv-card" data-id="' + x.id + '" tabindex="-1"><div class="rv-media"><div class="rv-photos" data-gallery>'
      + (n ? x.photos.map(function (pid, i) { return '<div class="rv-photo" data-pid="' + pid + '"><span class="skel" aria-label="第 ' + (i + 1) + ' 張相片載入中"></span></div>'; }).join('')
        : x.audio ? '<div class="rv-photo rv-spec" data-spec><span class="skel" aria-label="聲譜圖載入中"></span></div>' : '')
      + '</div>' + (n > 1 ? '<span class="rv-count">1 / ' + n + '</span>' : '')
      + '<label class="rv-pick"><input type="checkbox" data-pick aria-label="勾選第 ' + x.id + ' 則"></label><div class="rv-map"></div></div>'
      + '<div class="rv-body"><div class="rv-meta"><b>#' + x.id + '</b>' + statusChip(x.status) + '<span>・' + A.ago(x.created_at) + '</span>'
      + '<span>・' + (x.username ? esc(x.username) : '匿名') + '</span>' + (x.demo ? '<span class="adm-chip is-brand">示範</span>' : '') + '</div>'
      + '<p class="rv-place">' + esc(x.river || '（河川未定）') + (x.location ? '・' + esc(x.location) : '') + (x.basin ? '・' + esc(x.basin.replace(/流域$/, '')) + '流域' : '')
      + (at ? '　<a href="/map#@' + at + '" target="_blank" rel="noopener">在地圖上看</a>' : '') + '</p>'
      + '<div class="rv-env"><b>當時的環境' + (x.taken_at ? '・拍攝於 ' + A.when(x.taken_at) : '') + '</b><ul>' + context(x.context) + '</ul>'
      + (at ? '<button type="button" class="btn--link" data-outlet>列出兩公里內的放流口</button><div data-outlets></div>' : '') + '</div>'
      + '<div class="rv-tags" data-tags>' + tagsHTML(x) + '</div>'
      + '<div class="rv-ai" data-aibox>' + aiHTML(x) + '</div>'
      + '<form class="rv-fields adm-form" data-form><div class="field"><label>河川</label><input name="river" value="' + esc(x.river) + '"></div>'
      + '<div class="field"><label>地標</label><input name="location" value="' + esc(x.location) + '"></div>'
      + '<div class="field"><label>說明</label><textarea name="description" rows="3">' + esc(x.description) + '</textarea></div>'
      + '<div class="field"><label>給記錄者的話（不通過的理由）</label><input name="note" value="' + esc(x.note) + '"></div>'
      + (x.contact ? '<div class="field"><label>聯絡方式</label><input name="contact" value="' + esc(x.contact) + '"></div>' : '') + '</form>'
      + '<div class="rv-acts"><button type="button" class="btn rv-ok" data-act="ok"><span class="i i-check"></span>通過</button><button type="button" class="btn rv-no" data-act="no"><span class="i i-x"></span>不通過</button></div>'
      + '<div class="rv-more"><button type="button" class="btn--link" data-act="save">儲存修改</button>' + (n ? '<button type="button" class="btn--link btn--danger" data-act="block">拉黑相片</button>' : '') + '<button type="button" class="btn--link btn--danger" data-act="del">刪除</button>'
      + '<span class="rv-log" data-log>' + log(x) + '</span></div></div></article>';
  }
  /* 標籤（tags.go）：採用的（可拿掉）、模型的建議（✓ 採用／✕ 不用）、加一個；改了就 PUT /api/reports/{id}/tags（同一個交易寫操作紀錄）。 */
  function tagsHTML(x) {
    var list = x.tags || [], on = list.filter(function (t) { return t.state === 'on'; }), hint = list.filter(function (t) { return t.state === 'suggest'; });
    var used = list.map(function (t) { return t.tag; });
    return '<div class="rv-tag-row"><b>標籤</b>' + (on.length ? on.map(function (t) {
      return '<span class="adm-chip rv-tag is-' + esc(t.kind) + '" title="' + esc(SRC[t.src] || t.src) + '">' + esc(t.tag) + '<button type="button" class="btn--link" data-tag-off="' + esc(t.tag) + '" aria-label="拿掉 ' + esc(t.tag) + '">✕</button></span>';
    }).join('') : '<span class="adm-note">沒有</span>')
      + '<select data-tag-add aria-label="加標籤"><option value="">＋ 加標籤</option>' + CATS.filter(function (k) { return used.indexOf(k) < 0 || hint.some(function (t) { return t.tag === k; }); }).map(function (k) { return '<option>' + esc(k) + '</option>'; }).join('') + '</select></div>'
      + (hint.length ? '<div class="rv-tag-row"><b>建議</b>' + hint.map(function (t) {
        return '<span class="adm-chip rv-tag is-hint" title="' + esc(SRC[t.src] || t.src) + '">' + esc(t.tag) + '<button type="button" class="btn--link" data-tag-yes="' + esc(t.tag) + '" aria-label="採用 ' + esc(t.tag) + '">✓</button>'
          + '<button type="button" class="btn--link btn--danger" data-tag-no="' + esc(t.tag) + '" aria-label="不用 ' + esc(t.tag) + '">✕</button></span>';
      }).join('') + '</div>' : '');
  }
  function setTags(card, x, on, no) {
    return A.api('PUT', '/api/reports/' + x.id + '/tags', { on: on, no: no }).then(function (r) {
      x.tags = r.tags || [];
      card.querySelector('[data-tags]').innerHTML = tagsHTML(x);
    });
  }
  function tagAct(card, x, kind, name, btn) {
    var on = (x.tags || []).filter(function (t) { return t.state === 'on'; }).map(function (t) { return t.tag; });
    var next = kind === 'off' ? on.filter(function (t) { return t !== name; }) : on.indexOf(name) < 0 ? on.concat([name]) : on;
    var no = kind === 'no' ? [name] : [];
    var job = function () { return setTags(card, x, kind === 'no' ? on : next, no); };
    if (btn) A.run(btn, job).catch(function () {});
    else job().catch(function (e) { A.toast(e.message); });
  }

  /* AI 的整理（reportai.go）：摘要與三個數字可以改；通過＝一起確認（通過之後才做完的要按「確認」）。
   * 也列出村里、同一件事的其他回報、「其他是什麼」、物種候選（✓ 確認／✕ 否定）與給未來的話。 */
  function aiHTML(x) {
    var a = x.ai, out = '<div class="rv-ai-head"><b>AI 整理</b>' + (AI_STATE[x.ai_state] ? '<span class="adm-chip is-warn">' + AI_STATE[x.ai_state] + '</span>' : '')
      + (a && x.ai_ok ? '<span class="adm-chip is-ok">已確認</span>' : '') + '</div>';
    var tags = [];
    if (x.town || x.village) tags.push(esc((x.town || '') + (x.village || '')));
    if (x.event_n > 1) tags.push('同一件事 ' + x.event_n + ' 則' + (x.event_id !== x.id ? '（#' + x.event_id + ' 起）' : ''));
    if (x.other_what) tags.push('其他：' + esc(x.other_what));
    if (a && a.other_norm) tags.push('AI 歸類：' + esc(a.other_norm));
    if (tags.length) out += '<p class="rv-ai-tags">' + tags.join('・') + '</p>';
    if (a) {
      var flags = [];
      if (a.privacy && a.privacy.faces) flags.push('有人臉');
      if (a.privacy && a.privacy.plates) flags.push('有車牌');
      if (a.mismatch) flags.push('相片跟標籤對不上');
      if (flags.length) out += '<p class="rv-ai-flags">' + flags.map(function (f) { return '<span class="adm-chip is-danger">' + f + '</span>'; }).join('') + '</p>';
      function sel(name, list, v) { return '<select name="' + name + '">' + list.map(function (t, i) { return '<option value="' + i + '"' + (i === v ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select>'; }
      out += '<form class="adm-form" data-aiform><div class="field"><label>摘要</label><input name="summary" maxlength="80" value="' + esc(a.summary) + '"></div>'
        + '<div class="rv-ai-nums"><div class="field"><label>死魚</label><input name="dead_fish" type="number" min="0" max="99999" value="' + (a.dead_fish || 0) + '"></div>'
        + '<div class="field"><label>垃圾量</label>' + sel('trash_level', LEVEL, a.trash_level || 0) + '</div>'
        + '<div class="field"><label>需要處理</label>' + sel('severity', NEED, a.severity || 0) + '</div></div></form>';
      var facts = [];
      if ((a.objects || []).length) facts.push('垃圾：' + a.objects.map(function (o) { return esc(o.what) + ' ' + o.n; }).join('、'));
      if ((a.life || []).length) facts.push('生物：' + a.life.map(function (o) { return esc(o.what) + (o.n ? ' ' + o.n : ''); }).join('、'));
      if (a.water && a.water.color) facts.push('水色：' + esc(a.water.color) + (a.water.foam ? '・有泡沫' : '') + (a.water.oil ? '・有油膜' : ''));
      if (a.scene) facts.push('場景：' + esc(a.scene));
      if (facts.length) out += '<p class="adm-note">' + facts.join('　') + '</p>';
    }
    if (x.audio) out += '<div class="rv-audio"><audio controls preload="none" data-audio="' + x.id + '"></audio><span>' + Math.round(x.audio.secs) + ' 秒'
      + (x.audio.human ? '・<b>有人聲</b>' : '') + (x.bio_state && x.bio_state !== 'done' ? '・辨識' + ({ queued: '排隊中', retry: '稍後重試', skipped: '略過', off: '沒有開放' }[x.bio_state] || '') : '') + '</span>'
      + '<button type="button" class="btn--link" data-act="audio-pub">' + (x.audio.public ? '設為不公開' : '設為公開') + '</button></div>';
    var sp = x.species || [];
    if (sp.length) out += '<ul class="rv-species">' + sp.map(function (s) {
      return '<li data-sp="' + s.id + '"><b>' + esc(s.zh || s.sci) + '</b> <i>' + esc(s.sci) + '</i> <span class="adm-chip' + (s.tier === 'likely' || s.tier === 'confirmed' ? ' is-ok' : s.tier === 'rejected' ? ' is-danger' : '') + '">' + esc(s.tier) + '</span>'
        + ' <small>' + [s.birdnet ? 'BirdNET ' + s.birdnet.toFixed(2) : '', s.perch ? 'Perch ' + s.perch.toFixed(2) : '', s.bioclip ? 'BioCLIP ' + s.bioclip.toFixed(2) : ''].filter(Boolean).join('・') + '</small>'
        + '<button type="button" class="btn--link" data-act="sp-ok" aria-label="確認">✓</button><button type="button" class="btn--link btn--danger" data-act="sp-no" aria-label="否定">✕</button></li>';
    }).join('') + '</ul>';
    if (x.capsule) out += '<p class="rv-capsule"><b>給未來的話</b>（' + A.when(x.capsule_at) + ' 開啟）<br>' + esc(x.capsule) + '</p>';
    out += '<div class="rv-more">' + (a && !x.ai_ok && x.status === '通過' ? '<button type="button" class="btn--link" data-act="ai-ok">確認 AI 整理</button>' : '')
      + '<button type="button" class="btn--link" data-act="ai-redo">重新整理</button></div>';
    return out;
  }
  function aiChanges(card, x) {
    var f = card.querySelector('[data-aiform]');
    if (!f || !x.ai) return null;
    var a = x.ai, next = Object.assign({}, a, {
      summary: f.elements.summary.value.trim(), dead_fish: Number(f.elements.dead_fish.value) || 0,
      trash_level: Number(f.elements.trash_level.value) || 0, severity: Number(f.elements.severity.value) || 0
    });
    return next.summary !== a.summary || next.dead_fish !== (a.dead_fish || 0) || next.trash_level !== (a.trash_level || 0) || next.severity !== (a.severity || 0) ? next : null;
  }
  function saveAI(card, x, confirm) {
    var next = aiChanges(card, x);
    if (!next && !confirm) return Promise.resolve(false);
    return A.api('POST', '/api/admin/reports/' + x.id + '/ai', next ? { ai: next } : {}).then(function (r) {
      x.ai = r.ai;
      x.ai_ok = 1;
      if (x.ai_state === 'queued' || x.ai_state === 'retry') x.ai_state = 'done';
      redrawAI(card, x);
      return true;
    });
  }
  function log(x) { return x.reviewed_at ? '由 ' + esc(x.reviewed_by || '（已刪除的帳號）') + ' 於 ' + A.when(x.reviewed_at) + ' 審查' : ''; }

  /* ---------- 資料 ---------- */
  function load(reset) {
    if (reset) {
      S.items = [];
      S.picked = {};
      S.focus = -1;
      S.el.querySelector('[data-list]').innerHTML = '<p class="adm-wait"><span class="skel skel--w60"></span><span class="skel"></span></p>';
    }
    var mine = ++S.seq;
    return A.api('GET', query()).then(function (d) {
      if (!S || mine !== S.seq) return;
      S.counts = d.counts || {};
      S.total = d.total;
      A.badge(S.counts['待審查'] || 0);
      S.el.querySelectorAll('[data-status]').forEach(function (b) {
        var k = b.getAttribute('data-status'), c = S.counts, n = k ? c[k] || 0 : (c['待審查'] || 0) + (c['通過'] || 0) + (c['不通過'] || 0);
        b.querySelector('b').textContent = A.num(n);
      });
      var list = S.el.querySelector('[data-list]');
      if (reset) list.innerHTML = '';
      d.items.forEach(function (x) { S.items.push(x); list.insertAdjacentHTML('beforeend', cardHTML(x)); });
      if (!S.items.length) list.innerHTML = '<p class="adm-empty"><span class="i i-check"></span>' + (S.status === '待審查' && !S.q && !S.category ? '沒有待審查的紀錄' : '沒有符合的紀錄') + '</p>';
      S.el.querySelector('[data-moreline]').hidden = S.items.length >= S.total;
      list.querySelectorAll('.rv-card:not([data-seen])').forEach(function (card) { card.setAttribute('data-seen', ''); S.io.observe(card); S.near.observe(card); });
      if (reset && S.items.length) focus(0, true);
      batch();
    });
  }
  function item(id) { return S.items.filter(function (x) { return x.id === id; })[0]; }
  function cardOf(id) { return S.el.querySelector('.rv-card[data-id="' + id + '"]'); }

  /* 相片：卡片接近畫面才取第一張，滑到哪張取哪張 */
  /* 錄音：沒有公開的也要聽，帶身分取成 blob 網址 */
  function redrawAI(card, x) { card.querySelector('[data-aibox]').innerHTML = aiHTML(x); audioOf(card); }
  function audioOf(card) {
    var a = card.querySelector('audio[data-audio]');
    if (!a) return;
    if (card.__audio) { a.src = card.__audio; return; }
    if (card.__audioLoading) return;
    card.__audioLoading = true;
    A.blobURL('/api/reports/' + a.getAttribute('data-audio') + '/audio').then(function (u) {
      if (!S) { URL.revokeObjectURL(u); return; }
      S.urls.push(u);
      card.__audio = u;
      card.querySelectorAll('audio[data-audio]').forEach(function (x) { x.src = u; });
    }, function () {});
  }
  function photo(card, i) {
    var box = card.querySelectorAll('.rv-photo')[i];
    if (!box || box.__loading) return;
    box.__loading = true;
    var x = item(+card.getAttribute('data-id'));
    A.blobURL('/api/photos/' + box.getAttribute('data-pid') + '/blob').then(function (u) {
      if (!S) { URL.revokeObjectURL(u); return; }
      S.urls.push(u);
      box.innerHTML = '<img src="' + u + '" alt="#' + x.id + ' 的第 ' + (i + 1) + ' 張相片" data-z>';
    }, function () { box.innerHTML = '<p class="adm-empty">相片讀不到</p>'; });
  }
  function spec(card) { // 只有聲音：伺服器由錄音推導的聲譜圖（未公開的要帶身分取）
    var box = card.querySelector('[data-spec]');
    if (!box || box.__loading) return;
    box.__loading = true;
    A.blobURL('/api/reports/' + card.getAttribute('data-id') + '/thumb').then(function (u) {
      if (!S) { URL.revokeObjectURL(u); return; }
      S.urls.push(u);
      box.innerHTML = '<img src="' + u + '" alt="聲譜圖">';
    }, function () { box.innerHTML = '<p class="adm-empty">聲譜圖讀不到</p>'; });
  }

  /* 焦點：鍵盤或捲到畫面中間的那一則；小地圖搬到焦點那一張 */
  function focus(i, quiet) {
    var cards = S.el.querySelectorAll('.rv-card');
    if (!cards.length) return;
    i = Math.max(0, Math.min(cards.length - 1, i));
    if (i === S.focus && !quiet) return;
    S.focus = i;
    cards.forEach(function (c, k) { c.classList.toggle('is-focus', k === i); });
    var card = cards[i], x = item(+card.getAttribute('data-id'));
    if (!quiet) card.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    miniMap(card, x);
  }
  function miniMap(card, x) {
    if (!x || x.photo_lat == null) return;
    var slot = card.querySelector('.rv-map');
    if (!S.mapEl) {
      S.mapEl = document.createElement('div');
      S.mapEl.style.cssText = 'position:relative;width:100%;height:100%;min-height:180px';
      A.script('/map.js').then(function () {
        return RiverEyeMap.create(S.mapEl, { view: { lat: x.photo_lat, lon: x.photo_lon, z: 16 }, remember: false, bare: true, base: 'photo' });
      }).then(function (ctrl) {
        if (!S) { ctrl.destroy(); return; }
        S.map = ctrl;
        S.dot = L.circleMarker([0, 0], { radius: 9, color: '#fff', weight: 3, fillColor: '#e2601a', fillOpacity: 1, interactive: false }).addTo(ctrl.map);
        place(S.want);
      }).catch(function () {});
    }
    slot.appendChild(S.mapEl);
    S.want = x;
    place(x);
  }
  function place(x) {
    if (!S.map || !x) return;
    S.map.map.invalidateSize();
    S.map.map.setView([x.photo_lat, x.photo_lon], 16, { animate: false });
    S.dot.setLatLng([x.photo_lat, x.photo_lon]);
  }

  /* ---------- 動作 ---------- */
  function changes(card, x) {
    var body = {};
    card.querySelectorAll('[data-form] [name]').forEach(function (f) {
      var v = f.value.replace(/\r\n/g, '\n');
      if (v.trim() !== String(x[f.name] == null ? '' : x[f.name]).trim()) body[f.name] = v.trim();
    });
    return body;
  }
  function save(card, x) {
    var body = changes(card, x);
    if (!Object.keys(body).length) return Promise.resolve(false);
    return A.api('PUT', '/api/reports/' + x.id, body).then(function () { Object.assign(x, body); return true; });
  }
  function review(ids, status, note) {
    var body = { ids: ids, status: status };
    if (note !== undefined) body.note = note;
    return A.api('POST', '/api/admin/reports/review', body).then(function (r) {
      ids.forEach(function (id) {
        var x = item(id), card = cardOf(id);
        if (!x) return;
        x.status = status;
        if (note !== undefined) x.note = note;
        x.reviewed_at = r.at;
        x.reviewed_by = A.me.username;
        if (!card) return;
        card.querySelector('[data-st]').outerHTML = statusChip(status);
        card.querySelector('[data-log]').innerHTML = log(x);
        var n = card.querySelector('[name="note"]');
        if (n && note !== undefined) n.value = note;
        if (S.status && S.status !== status) drop(card, x);
      });
      return load2counts();
    });
  }
  function load2counts() { // 只更新筆數（不重畫清單）
    return A.api('GET', '/api/admin/reports?limit=1&status=' + encodeURIComponent('待審查')).then(function (d) {
      if (!S) return;
      S.counts = d.counts || S.counts;
      A.badge(S.counts['待審查'] || 0);
      S.el.querySelectorAll('[data-status]').forEach(function (b) {
        var k = b.getAttribute('data-status'), c = S.counts, n = k ? c[k] || 0 : (c['待審查'] || 0) + (c['通過'] || 0) + (c['不通過'] || 0);
        b.querySelector('b').textContent = A.num(n);
      });
    }, function () {});
  }
  function drop(card, x) { // 審完離開這個篩選：淡出，焦點移到下一則
    var cards = [].slice.call(S.el.querySelectorAll('.rv-card')), i = cards.indexOf(card);
    delete S.picked[x.id];
    card.classList.add('is-out');
    setTimeout(function () {
      if (S && S.mapEl && card.contains(S.mapEl)) S.mapEl.remove();
      card.remove();
      S.items = S.items.filter(function (y) { return y !== x; });
      S.total--;
      if (!S.el.querySelector('.rv-card')) {
        if (S.items.length < S.total) load(true); else S.el.querySelector('[data-list]').innerHTML = '<p class="adm-empty"><span class="i i-check"></span>這一批都審完了</p>';
      } else focus(Math.min(i, S.el.querySelectorAll('.rv-card').length - 1), true);
      batch();
    }, 260);
  }
  function reason(n) {
    return A.dialog({
      title: n > 1 ? '這 ' + n + ' 則不通過' : '不通過', ok: '不通過', danger: true,
      body: '<div class="adm-reasons">' + REASONS.map(function (r) { return '<button type="button" class="chip-btn" data-r>' + esc(r) + '</button>'; }).join('') + '</div>'
        + '<div class="field adm-form"><label for="rvNote">給記錄者的話</label><input id="rvNote" name="note" maxlength="500" placeholder="選一個理由或自己寫"></div>',
      open: function (d) { d.addEventListener('click', function (event) { var b = event.target.closest('[data-r]'); if (b) d.querySelector('[name="note"]').value = b.textContent; }); },
    }).then(function (data) { return data ? String(data.get('note') || '').trim() : null; });
  }
  function act(card, what, btn) {
    var x = item(+card.getAttribute('data-id'));
    if (!x) return;
    if (what === 'ok') A.run(btn, function () {
      return save(card, x).then(function () { return saveAI(card, x, false); }).then(function () { return review([x.id], '通過'); }).then(function () {
        if (x.ai) { x.ai_ok = 1; redrawAI(card, x); }
        A.toast('#' + x.id + ' 已通過');
      });
    }).catch(function () {});
    else if (what === 'ai-ok') A.run(btn, function () { return saveAI(card, x, true).then(function () { A.toast('已確認 AI 整理'); }); }).catch(function () {});
    else if (what === 'ai-redo') A.run(btn, function () {
      return A.api('POST', '/api/admin/ai/requeue', { ids: [x.id] }).then(function () {
        x.ai = null; x.ai_ok = 0; x.ai_state = 'queued';
        redrawAI(card, x);
        A.toast('已排隊重新整理');
      });
    }).catch(function () {});
    else if (what === 'audio-pub') A.run(btn, function () {
      var next = !x.audio.public;
      return A.api('POST', '/api/admin/reports/' + x.id + '/audio', { public: next }).then(function () {
        x.audio.public = next;
        redrawAI(card, x);
        A.toast(next ? '錄音公開' : '錄音不公開');
      });
    }).catch(function () {});
    else if (what === 'sp-ok' || what === 'sp-no') {
      var sid = +btn.closest('[data-sp]').getAttribute('data-sp');
      A.run(btn, function () {
        return A.api('POST', '/api/admin/species/' + sid, { tier: what === 'sp-ok' ? 'confirmed' : 'rejected' }).then(function (r) {
          (x.species || []).forEach(function (s) { if (s.id === sid) s.tier = r.tier; });
          redrawAI(card, x);
        });
      }).catch(function () {});
    }
    else if (what === 'no') reason(1).then(function (note) {
      if (note === null) return;
      A.run(btn, function () { return save(card, x).then(function () { return review([x.id], '不通過', note); }).then(function () { A.toast('#' + x.id + ' 不通過'); }); }).catch(function () {});
    });
    else if (what === 'save') A.run(btn, function () { return save(card, x).then(function (changed) { A.toast(changed ? '已儲存' : '沒有修改'); }); }).catch(function () {});
    else if (what === 'block') block(card, x, btn);
    else if (what === 'del') A.confirm('刪除第 ' + x.id + ' 則？', (x.username || '匿名') + (x.demo ? '（示範）' : '') + '・' + A.when(x.created_at) + ' 送出。紀錄、相片與錄音都會刪掉，不能復原。', '刪除', true).then(function (ok) {
      if (!ok) return;
      A.run(btn, function () { return A.api('DELETE', '/api/reports/' + x.id).then(function () { A.toast('已刪除'); drop(card, x); load2counts(); }); }).catch(function () {});
    });
  }
  /* 拉黑相片（blocks.go）：勾選這則的相片（預設全部），之後誰都不能再用它記錄（以雜湊判定）；可以順便刪掉這則。
   * 誤拉黑可以在「工具 › 黑名單」取消，所以刪除預設不勾——刪掉的紀錄找不回來。 */
  function block(card, x, btn) {
    A.dialog({
      title: '拉黑第 ' + x.id + ' 則的相片', ok: '拉黑', danger: true,
      body: '<div class="tl-media rv-block">' + x.photos.map(function (pid, i) {
        return '<label><img alt="第 ' + (i + 1) + ' 張" data-bpid="' + pid + '"><input type="checkbox" name="pid" value="' + pid + '" checked aria-label="第 ' + (i + 1) + ' 張"></label>';
      }).join('') + '</div><p class="adm-note">選到的相片之後誰都不能再用來記錄（同一個檔案才擋得住）。可以在「工具 › 黑名單」取消。</p>'
        + '<div class="field adm-form"><label for="rvBlockNote">理由</label><input id="rvBlockNote" name="note" maxlength="200" placeholder="選填，只有管理員看得到"></div>'
        + '<label class="adm-check"><input type="checkbox" name="del"> 同時刪除這則紀錄</label>',
      open: function (d) {
        d.querySelectorAll('[data-bpid]').forEach(function (img) {
          var pid = img.getAttribute('data-bpid'), shown = card.querySelector('.rv-photo[data-pid="' + pid + '"] img');
          if (shown) { img.src = shown.src; return; }
          A.blobURL('/api/photos/' + pid + '/blob').then(function (u) { if (S) S.urls.push(u); img.src = u; }, function () {});
        });
      },
      check: function (data) { return data.getAll('pid').length ? '' : '至少選一張'; },
    }).then(function (data) {
      if (!data) return;
      var body = { report_id: x.id, photos: data.getAll('pid').map(Number), note: String(data.get('note') || '').trim(), delete: data.get('del') === 'on' };
      A.run(btn, function () {
        return A.api('POST', '/api/admin/blocks', body).then(function (r) {
          A.toast('已拉黑 ' + r.blocked + ' 張' + (r.deleted ? '，第 ' + x.id + ' 則已刪除' : ''));
          if (r.deleted) { drop(card, x); load2counts(); }
        });
      }).catch(function () {});
    });
  }
  function batch() {
    var ids = Object.keys(S.picked), bar = S.el.querySelector('[data-batch]');
    bar.hidden = !ids.length;
    bar.querySelector('[data-n]').textContent = ids.length;
    S.el.querySelectorAll('.rv-card').forEach(function (c) {
      var on = !!S.picked[c.getAttribute('data-id')];
      c.classList.toggle('is-picked', on);
      c.querySelector('[data-pick]').checked = on;
    });
  }
  function outlets(card, x, btn) {
    var box = card.querySelector('[data-outlets]'), lat = x.photo_lat, lon = x.photo_lon;
    var b = [lat - 0.019, lon - 0.021, lat + 0.019, lon + 0.021].map(function (v) { return v.toFixed(3); }).join(',');
    A.run(btn, function () {
      return A.api('GET', '/api/gov/outlet?bbox=' + b).then(function (res) {
        var near = (res.rows || []).map(function (o) { return { o: o, d: dist(lat, lon, o[2], o[3]) }; }).filter(function (y) { return y.d <= 2000; })
          .sort(function (p, q2) { return (q2.o[6] - p.o[6]) || (p.d - q2.d); }).slice(0, 12);
        box.innerHTML = near.length ? '<ul>' + near.map(function (y) {
          var o = y.o;
          return '<li>' + esc(o[1]) + '｜排入 ' + esc(o[4] || '—') + '｜' + km(y.d) + (o[6] ? '｜<b>近三年裁處 ' + o[6] + ' 次</b>' : '') + '</li>';
        }).join('') + '</ul><p class="adm-note">公開的行政紀錄，只是線索，不代表污染來源。</p>' : '<p class="adm-note">兩公里內沒有申報中的放流口。</p>';
        btn.hidden = true;
      });
    }).catch(function () {});
  }
  function dist(lat1, lon1, lat2, lon2) {
    var r = Math.PI / 180, a = Math.sin((lat2 - lat1) * r / 2), b = Math.sin((lon2 - lon1) * r / 2);
    return 12742000 * Math.asin(Math.sqrt(a * a + Math.cos(lat1 * r) * Math.cos(lat2 * r) * b * b));
  }

  /* 後台快速新增（管理員代為登錄，相片必填；河川空白時依座標推導；標籤先給一個，之後在卡片上加） */
  function create() {
    A.dialog({
      title: '新增紀錄', ok: '送出', wide: true,
      body: '<div class="adm-form"><div class="adm-row2"><div class="field"><label>標籤</label><select name="category"><option value="">（不選）</option>' + CATS.map(function (k) { return '<option>' + k + '</option>'; }).join('') + '</select></div>'
        + '<div class="field"><label>座標（緯度, 經度）</label><input name="coord" required inputmode="decimal" placeholder="24.156, 120.622"></div></div>'
        + '<div class="adm-row2"><div class="field"><label>河川 <span class="opt">空白依座標推導</span></label><input name="river"></div><div class="field"><label>地標</label><input name="location"></div></div>'
        + '<div class="field"><label>說明</label><textarea name="description" rows="3"></textarea></div>'
        + '<div class="field"><label>相片（最多十張）</label><input type="file" name="photo" accept="image/jpeg,image/png,image/webp" multiple required></div></div>',
      check: function (data) {
        var ll = String(data.get('coord') || '').split(/[,，\s]+/).filter(Boolean);
        if (ll.length !== 2 || isNaN(+ll[0]) || isNaN(+ll[1])) return '座標的格式：緯度, 經度';
        return '';
      },
    }).then(function (data) {
      if (!data) return;
      var form = new FormData(), ll = String(data.get('coord')).split(/[,，\s]+/).filter(Boolean);
      ['category', 'river', 'location', 'description'].forEach(function (k) { form.append(k, data.get(k) || ''); });
      form.append('photo_lat', ll[0]);
      form.append('photo_lon', ll[1]);
      form.append('request_id', 'adm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
      data.getAll('photo').forEach(function (f) { if (f && f.size) form.append('photo', f, f.name); });
      return A.api('POST', '/api/reports', form).then(function (r) { A.toast('已新增第 ' + r.id + ' 則'); load(true); });
    }).catch(function (e) { A.toast(e.message); });
  }

  /* ---------- 事件 ---------- */
  function onClick(event) {
    var t = event.target, b;
    if ((b = t.closest('[data-status]'))) { pickStatus(b.getAttribute('data-status')); remember(); load(true).catch(fail); return; }
    if ((b = t.closest('[data-more]'))) { A.run(b, function () { return load(false); }).catch(function () {}); return; }
    if ((b = t.closest('[data-new]'))) { create(); return; }
    if ((b = t.closest('[data-batch-act]'))) {
      var what = b.getAttribute('data-batch-act'), ids = Object.keys(S.picked).map(Number);
      if (what === 'clear') { S.picked = {}; batch(); return; }
      if (what === 'all') { S.items.forEach(function (x) { S.picked[x.id] = true; }); batch(); return; }
      if (what === 'ok') A.run(b, function () { return review(ids, '通過').then(function () { A.toast(ids.length + ' 則已通過'); S.picked = {}; batch(); }); }).catch(function () {});
      if (what === 'no') reason(ids.length).then(function (note) {
        if (note !== null) A.run(b, function () { return review(ids, '不通過', note).then(function () { A.toast(ids.length + ' 則不通過'); S.picked = {}; batch(); }); }).catch(function () {});
      });
      return;
    }
    var card = t.closest('.rv-card');
    if (!card) return;
    var cards = [].slice.call(S.el.querySelectorAll('.rv-card'));
    if (cards.indexOf(card) !== S.focus) focus(cards.indexOf(card), true);
    if ((b = t.closest('[data-act]'))) { act(card, b.getAttribute('data-act'), b); return; }
    var x = item(+card.getAttribute('data-id'));
    if ((b = t.closest('[data-tag-off]'))) { tagAct(card, x, 'off', b.getAttribute('data-tag-off'), b); return; }
    if ((b = t.closest('[data-tag-yes]'))) { tagAct(card, x, 'yes', b.getAttribute('data-tag-yes'), b); return; }
    if ((b = t.closest('[data-tag-no]'))) { tagAct(card, x, 'no', b.getAttribute('data-tag-no'), b); return; }
    if ((b = t.closest('[data-outlet]'))) { outlets(card, item(+card.getAttribute('data-id')), b); return; }
  }
  function onChange(event) {
    var t = event.target;
    if (t.matches('[data-pick]')) {
      var id = t.closest('.rv-card').getAttribute('data-id');
      if (t.checked) S.picked[id] = true; else delete S.picked[id];
      batch();
    } else if (t.matches('[data-tag-add]')) {
      var card = t.closest('.rv-card'), name = t.value;
      if (name) tagAct(card, item(+card.getAttribute('data-id')), 'yes', name, null);
    } else if (t.matches('[data-cat]')) { S.category = t.value; remember(); load(true).catch(fail); }
    else if (t.matches('[data-order]')) { S.order = t.value; remember(); load(true).catch(fail); }
  }
  function onInput(event) {
    if (!event.target.matches('[data-q]')) return;
    clearTimeout(S.typing);
    S.typing = setTimeout(function () {
      S.q = event.target.value.trim();
      if (/^#?\d+$/.test(S.q) && S.status) pickStatus(''); // 找編號不限狀態
      remember();
      load(true).catch(fail);
    }, 400);
  }
  function pickStatus(st) {
    S.status = st;
    S.order = st === '待審查' ? 'asc' : 'desc';
    S.el.querySelector('[data-order]').value = S.order;
    S.el.querySelectorAll('[data-status]').forEach(function (x) { x.setAttribute('aria-pressed', String(x.getAttribute('data-status') === st)); });
  }
  function onScroll(event) { // 相片左右滑：計數與載入那一張
    var strip = event.target;
    if (!strip.classList || !strip.classList.contains('rv-photos')) return;
    var i = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth)), card = strip.closest('.rv-card'), count = card.querySelector('.rv-count');
    if (count) count.textContent = (i + 1) + ' / ' + strip.children.length;
    photo(card, i);
  }
  function onKey(event) {
    if (!S || event.metaKey || event.ctrlKey || event.altKey || document.querySelector('dialog[open]')) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName)) return;
    var k = event.key.toLowerCase(), cards = S.el.querySelectorAll('.rv-card'), card = cards[S.focus];
    if (k === 'j') { event.preventDefault(); focus(S.focus + 1); }
    else if (k === 'k') { event.preventDefault(); focus(S.focus - 1); }
    else if (card && k === 'a') { event.preventDefault(); act(card, 'ok', card.querySelector('[data-act="ok"]')); }
    else if (card && k === 'r') { event.preventDefault(); act(card, 'no', card.querySelector('[data-act="no"]')); }
    else if (card && k === 'x') { event.preventDefault(); var box = card.querySelector('[data-pick]'); box.checked = !box.checked; box.dispatchEvent(new Event('change', { bubbles: true })); }
  }
  function fail(e) { if (S) S.el.querySelector('[data-list]').innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; }

  A.sections.review = {
    mount: function (el) {
      var st = q('status');
      S = { el: el, status: st === 'all' ? '' : st || '待審查', category: q('tag') || q('category') || '', q: q('q') || '', order: q('order') || 'asc', items: [], picked: {}, counts: {}, total: 0, focus: -1, seq: 0, urls: [], map: null, mapEl: null };
      if (S.status && S.status !== '待審查' && !q('order')) S.order = 'desc';
      el.innerHTML = shell();
      A.script('/rich.js').then(function () { if (S) RiverEyeRich.bind(el); }).catch(function () {});
      // 捲到畫面中間的那一則成為焦點（手機上小地圖跟著走）；接近畫面的先取相片
      S.io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (!e.isIntersecting || !S) return;
          var cards = [].slice.call(S.el.querySelectorAll('.rv-card'));
          focus(cards.indexOf(e.target), true);
        });
      }, { rootMargin: '-45% 0px -54% 0px' });
      S.near = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) { if (e.isIntersecting) { photo(e.target, 0); spec(e.target); audioOf(e.target); S.near.unobserve(e.target); } });
      }, { rootMargin: '600px 0px' });
      el.addEventListener('click', onClick);
      el.addEventListener('change', onChange);
      el.addEventListener('input', onInput);
      el.addEventListener('scroll', onScroll, true);
      document.addEventListener('keydown', onKey);
      load(true).catch(fail);
    },
    unmount: function () {
      if (!S) return;
      S.el.removeEventListener('click', onClick);
      S.el.removeEventListener('change', onChange);
      S.el.removeEventListener('input', onInput);
      S.el.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('keydown', onKey);
      S.io.disconnect();
      S.near.disconnect();
      if (S.map) S.map.destroy();
      S.urls.forEach(function (u) { URL.revokeObjectURL(u); });
      S = null;
    },
  };
})();
