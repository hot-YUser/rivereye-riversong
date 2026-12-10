/* admin-home.js：後台總覽（營運儀表板）。數字來自 /api/admin/overview（問問河只數筆數，不讀對話）與 /api/sources；每張卡都能匯出 CSV。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc, num = A.num;
  var timer = 0, el = null;
  var SKU = { tiles: '地圖圖磚', autocomplete: '地點搜尋', details: '地點詳情', geocode: '地址反查', elevation: '海拔' };
  var CATS = ['鳥類', '兩棲類', '昆蟲', '哺乳類', '魚類', '爬蟲類', '植物', '流水', '雨聲', '風聲', '雷聲', '引擎聲', '狗吠', '風景', '活動', '垃圾', '油污', '泡沫', '異味', '死魚', '噪音', '其他'];

  function meter(label, used, cap, unit) {
    var pct = cap > 0 ? Math.min(100, used / cap * 100) : 0;
    return '<div class="adm-meter"><div><span>' + esc(label) + '</span><b>' + num(used) + ' / ' + num(cap) + (unit ? ' ' + unit : '') + '</b></div>'
      + '<span class="adm-track"><i class="' + (pct >= 90 ? 'is-danger' : pct >= 70 ? 'is-warn' : '') + '" style="width:' + pct.toFixed(1) + '%"></i></span></div>';
  }
  function spark(days) {
    var max = Math.max.apply(null, days.concat(1)), w = 300, h = 64, bw = w / days.length;
    return '<svg class="adm-spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" role="img" aria-label="近 30 天每天新增的紀錄">' + days.map(function (n, i) {
      var bh = n ? Math.max(3, n / max * (h - 2)) : 2;
      return '<rect' + (n ? '' : ' class="is-zero"') + ' x="' + (i * bw + 1).toFixed(1) + '" y="' + (h - bh).toFixed(1) + '" width="' + (bw - 2).toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="1.5"><title>' + n + ' 則</title></rect>';
    }).join('') + '</svg><div class="adm-spark-axis"><span>30 天前</span><span>今天</span></div>';
  }
  function card(icon, title, body, csv) {
    return '<section class="adm-card"><div class="adm-card-head"><h2><span class="i i-' + icon + '"></span>' + esc(title) + '</h2>' + (csv ? A.csvButton(csv, 'CSV') : '') + '</div>' + body + '</section>';
  }

  function render(o, src) {
    var r = o.reports, c = o.chat, ct = o.content;
    var cats = Object.keys(r.by_tag || {}).map(function (k) { return [k, r.by_tag[k] || 0]; }).filter(function (x) { return x[1]; })
      .sort(function (p, q) { return (CATS.indexOf(p[0]) < 0 ? 99 : CATS.indexOf(p[0])) - (CATS.indexOf(q[0]) < 0 ? 99 : CATS.indexOf(q[0])); });
    var catMax = Math.max.apply(null, cats.map(function (x) { return x[1]; }).concat(1));
    var html = A.head('總覽', '<button type="button" class="btn btn--small btn--secondary" data-reload><span class="i i-refresh"></span>更新</button>', '更新於 ' + A.when(o.at));
    html += '<div class="adm-grid is-3">';
    // 紀錄
    html += card('record', '紀錄', '<div class="adm-big"><a href="/admin/review"' + (r.pending ? ' class="is-alert"' : '') + '><small>待審查</small><b>' + num(r.pending) + '</b></a>'
      + '<span><small>今天新增</small><b>' + num(r.today) + '</b></span><span><small>全部</small><b>' + num(r.total) + '</b></span></div>'
      + spark(r.days)
      + '<dl class="adm-kv"><dt>審查時間（中位數）</dt><dd>' + (r.review_median >= 0 ? A.span(r.review_median) + '（近 90 天 ' + num(r.reviewed_90d) + ' 則）' : '—') + '</dd>'
      + (r.oldest_pending ? '<dt>最久的待審</dt><dd>' + A.ago(r.oldest_pending) + '</dd>' : '')
      + '<dt>通過／不通過</dt><dd>' + num(r.by_status['通過']) + '／' + num(r.by_status['不通過']) + '</dd></dl>'
      + (cats.length ? '<div class="adm-bars">' + cats.map(function (x) {
        return '<div><span>' + esc(x[0]) + '</span><span class="adm-track"><i style="width:' + (x[1] / catMax * 100).toFixed(1) + '%"></i></span><span>' + num(x[1]) + '</span></div>';
      }).join('') + '</div>' : ''), 'reports');
    // 問問河（只有筆數）
    var bud = c.budget && c.budget.windows ? Object.keys(c.budget.windows).map(function (k) {
      var w = c.budget.windows[k] || {};
      return meter({ day: '今天的額度', week: '本週的額度', month: '本月的額度', hour: '這一小時的額度' }[k] || k, Math.round(w.used || 0), Math.round(w.cap || 0));
    }).join('') : '';
    html += card('spark', '問問河', o.chat_on ? '<div class="adm-big"><span><small>今天提問</small><b>' + num(c.today) + '</b></span><span><small>本月提問</small><b>' + num(c.month) + '</b></span>'
      + '<span' + (c.errors_today ? ' class="is-alert"' : '') + '><small>今天出錯</small><b>' + num(c.errors_today) + '</b></span></div>'
      + (c.down_since ? '<p class="adm-note is-alert">AI 服務連不上・' + esc(A.ago(c.down_since)) + '起</p>' : '') + bud
      + '<p class="adm-note">只統計筆數，後台看不到任何人的對話內容。目前保留 ' + num(c.convs) + ' 段對話（匿名七天沒動就刪）。</p>'
      : '<p class="adm-note">沒有設定 AGENT_URL／AGENT_TOKEN，問問河關閉中。</p>', 'usage');
    // AI 整理（reportai.go）：排隊、失敗、通過後還沒確認的
    var ai = o.ai || {}, st = ai.states || {}, waiting = (st.queued || 0) + (st.retry || 0);
    html += card('spark', 'AI 整理', ai.on ? '<div class="adm-big"><span' + (waiting > 20 ? ' class="is-alert"' : '') + '><small>排隊中</small><b>' + num(waiting) + '</b></span>'
      + '<span' + (st.failed ? ' class="is-alert"' : '') + '><small>失敗</small><b>' + num(st.failed || 0) + '</b></span>'
      + '<a href="/admin/review?status=' + encodeURIComponent('通過') + '"' + (ai.unconfirmed ? ' class="is-alert"' : '') + '><small>待確認</small><b>' + num(ai.unconfirmed || 0) + '</b></a></div>'
      + meter('今天整理', ai.today || 0, ai.daily_max || 0)
      + (ai.paused_until ? '<p class="adm-note is-alert">預算用完，暫停到 ' + esc(A.when(ai.paused_until)) + '</p>' : ai.last_error ? '<p class="adm-note is-alert">最近的錯誤：' + esc(ai.last_error) + '</p>' : '')
      + (st.failed || st.off ? '<div class="adm-acts"><button type="button" class="btn btn--small btn--secondary" data-requeue><span class="i i-refresh"></span>重新整理失敗的</button></div>' : '')
      + '<p class="adm-note">待確認＝通過之後才整理好、還沒看過的；確認過的才算進公開統計。</p>'
      : '<p class="adm-note">沒有設定 AI 服務，送出的紀錄只做地點與事件歸併。</p>');
    // 資料來源
    var by = { ok: 0, late: 0, wait: 0, fail: 0, off: 0 }, bad = [];
    (src.items || []).forEach(function (s) { by[s.state] = (by[s.state] || 0) + 1; if (s.state === 'late' || s.state === 'fail') bad.push(s); });
    html += card('drop', '資料來源', '<div class="adm-big"><span><small>正常</small><b>' + num(by.ok) + '</b></span>'
      + '<span' + (by.late ? ' class="is-alert"' : '') + '><small>延遲</small><b>' + num(by.late) + '</b></span>'
      + '<span' + (by.fail ? ' class="is-alert"' : '') + '><small>失敗</small><b>' + num(by.fail) + '</b></span>'
      + '<span><small>等待／未啟用</small><b>' + num(by.wait + by.off) + '</b></span></div>'
      + (bad.length ? '<ul class="adm-list">' + bad.slice(0, 8).map(function (s) {
        return '<li><span>' + esc(s.name) + '</span><span class="adm-chip ' + (s.state === 'fail' ? 'is-danger' : 'is-warn') + '">' + (s.state === 'fail' ? '失敗' : '延遲') + '</span></li>';
      }).join('') + '</ul>' : '<p class="adm-note">全部正常。</p>') + '<p class="adm-note"><a href="/data" target="_blank" rel="noopener">看全部資料來源</a></p>');
    // Google
    var g = o.google;
    html += card('map', 'Google 用量', g.on ? g.items.map(function (x) {
      return meter(SKU[x.sku] + '・今天', x.day, x.day_cap) + meter(SKU[x.sku] + '・本月', x.month, x.month_cap);
    }).join('') + '<p class="adm-note">上限是免費額度的九成；任一項到了就自動停用，絕不付費。</p>' : '<p class="adm-note">沒有設定 Google 金鑰，Google 圖層關閉中。</p>', 'usage');
    // TDX
    var t = o.tdx;
    html += card('route', '交通部 TDX', t.on ? meter('本月點數', Math.round(t.points * 100) / 100, t.cap) + '<dl class="adm-kv"><dt>呼叫次數</dt><dd>' + num(t.calls) + '</dd><dt>下載量</dt><dd>' + A.bytes(t.bytes) + '</dd></dl>'
      + '<p class="adm-note">每月 3 點、用到八成就停到下個月。</p>' : '<p class="adm-note">沒有設定 TDX 金鑰。</p>', 'usage');
    // 內容與儲存
    html += card('photos', '內容與儲存', '<dl class="adm-kv"><dt>河川故事</dt><dd><a href="/admin/stories">' + num(ct.stories_live) + ' 篇已發布</a>（共 ' + num(ct.stories) + ' 篇' + (ct.stories_dirty ? '，' + num(ct.stories_dirty) + ' 篇有還沒發布的修改' : '') + '）</dd>'
      + '<dt>公告</dt><dd><a href="/admin/notices">' + num(ct.notices) + ' 則已發布</a>' + (ct.notices_draft ? '（草稿 ' + num(ct.notices_draft) + '）' : '') + '</dd>'
      + '<dt>帳號</dt><dd><a href="/admin/users">' + num(ct.users) + ' 個</a>（管理員 ' + num(ct.admins) + '）</dd>'
      + '<dt>故事與公告的相片</dt><dd>' + num(ct.media) + ' 張・' + A.bytes(ct.media_bytes) + '</dd>'
      + '<dt>紀錄的相片</dt><dd>' + A.bytes(ct.photo_bytes) + '</dd>'
      + '<dt>資料庫</dt><dd>' + A.bytes(ct.db_bytes) + '</dd></dl>', 'stories');
    html += '</div>';
    el.innerHTML = html;
    A.badge(r.pending);
  }

  function load() {
    return Promise.all([A.api('GET', '/api/admin/overview'), fetch('/api/sources').then(function (r) { return r.ok ? r.json() : {}; }, function () { return {}; })]).then(function (x) {
      if (el) render(x[0], x[1]);
    });
  }

  A.sections.home = {
    mount: function (root) {
      el = root;
      load().catch(function (e) { if (el) el.innerHTML = A.head('總覽') + '<p class="adm-empty">' + esc(e.message) + '</p>'; });
      root.onclick = function (event) {
        var b = event.target.closest('[data-reload]');
        if (b) A.run(b, load).catch(function () {});
        var q = event.target.closest('[data-requeue]');
        if (q) A.run(q, function () { return A.api('POST', '/api/admin/ai/requeue', {}).then(function (r) { A.toast('已重新排隊 ' + r.n + ' 則'); return load(); }); }).catch(function () {});
      };
      timer = setInterval(function () { if (!document.hidden) load().catch(function () {}); }, 60000);
    },
    unmount: function () { clearInterval(timer); if (el) el.onclick = null; el = null; },
  };
})();
