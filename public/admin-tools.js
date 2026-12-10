/* admin-tools.js：工具（/admin/tools/分頁）。SQL（唯讀，白名單見 sql-query.go）、資料表結構、全部的 CSV 匯出、
 * 故事與公告的相片（沒有被用到的可以清掉）、操作紀錄、AI（每週河川的重寫與上下架、類別演化的提案與試算、隱藏類別）、
 * 系統（版本、清除資料庫：再輸入一次密碼）。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc;
  var TABS = { sql: 'SQL', schema: '資料表', export: '匯出', media: '相片', blocks: '黑名單', audit: '操作紀錄', ai: 'AI', system: '系統' };
  var S = null;

  function shell(tab) {
    return A.head('工具') + '<div class="adm-seg tl-tabs" role="tablist">' + Object.keys(TABS).map(function (k) {
      return '<a class="btn btn--small" role="tab" href="/admin/tools/' + k + '" aria-pressed="' + (k === tab) + '" style="' + (k === tab ? 'background:var(--brand);color:var(--on-brand)' : 'background:var(--surface);box-shadow:inset 0 0 0 1px var(--line);color:var(--ink-2)') + '">' + TABS[k] + '</a>';
    }).join('') + '</div><div data-pane></div>';
  }
  function table(cols, rows) {
    return '<div class="adm-table-wrap"><table class="adm-table"><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>'
      + rows.map(function (r) { return '<tr>' + r.map(function (v) { return '<td>' + (v === null ? '<span class="adm-note">NULL</span>' : esc(v)) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  }
  function csv(cols, rows) {
    var q = function (v) { var s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    return '\ufeff' + [cols].concat(rows).map(function (r) { return r.map(q).join(','); }).join('\r\n') + '\r\n';
  }

  /* SQL：只讀、單句、三秒、兩百列；問問河對話、登入憑證、密碼雜湊與影像本體查不到 */
  var SAMPLES = [
    ['各河川的紀錄數', "SELECT river, COUNT(*) AS n FROM reports WHERE status='通過' GROUP BY river ORDER BY n DESC LIMIT 20"],
    ['最近 7 天每天的紀錄', "SELECT date(created_at,'unixepoch','+8 hours') AS day, COUNT(*) AS n FROM reports WHERE created_at > strftime('%s','now') - 7*86400 GROUP BY day ORDER BY day"],
    ['誰審查了多少則', 'SELECT u.username, COUNT(*) AS n FROM reports r JOIN users u ON u.id = r.reviewed_by GROUP BY u.username ORDER BY n DESC'],
    ['各標籤通過率', "SELECT t.tag, COUNT(*) AS n, ROUND(100.0*SUM(r.status='通過')/COUNT(*),1) AS 通過率 FROM report_tags t JOIN reports r ON r.id=t.report_id WHERE t.state='on' GROUP BY t.tag ORDER BY n DESC"],
    ['模型建議的採用率', "SELECT src, COUNT(*) AS n, SUM(state='on') AS 採用, SUM(state='no') AS 拒絕, SUM(state='suggest') AS 未決定 FROM report_tags WHERE src<>'user' GROUP BY src"],
  ];
  function sql(pane) {
    pane.innerHTML = '<div class="tl-sql"><div class="adm-acts" style="margin-bottom:8px">' + SAMPLES.map(function (x, i) { return '<button type="button" class="chip-btn" data-sample="' + i + '">' + esc(x[0]) + '</button>'; }).join('') + '</div>'
      + '<textarea data-sql spellcheck="false" aria-label="SQL">' + esc(S.sql || SAMPLES[0][1]) + '</textarea>'
      + '<div class="adm-acts" style="margin-top:8px"><button type="button" class="btn btn--primary" data-run><span class="i i-play"></span>執行（Ctrl＋Enter）</button><button type="button" class="btn btn--secondary" data-sqlcsv hidden><span class="i i-upload"></span>結果存成 CSV</button></div>'
      + '<p class="adm-note">只能查詢（SELECT／WITH），一次一句、最多三秒與兩百列。別人的問問河對話、登入憑證、密碼雜湊與相片本體查不到；相片可以用 length() 看大小。</p><div class="tl-out" data-out></div></div>';
  }
  function runSQL(btn) {
    var text = S.el.querySelector('[data-sql]').value;
    S.sql = text;
    A.run(btn, function () {
      return A.api('POST', '/api/query', { sql: text }).then(function (r) {
        S.result = r;
        var out = S.el.querySelector('[data-out]');
        out.innerHTML = '<p class="adm-note">' + r.rows.length + ' 列' + (r.truncated ? '（只顯示前面的部分）' : '') + '</p>' + table(r.columns, r.rows);
        S.el.querySelector('[data-sqlcsv]').hidden = !r.rows.length;
      }, function (e) { S.el.querySelector('[data-out]').innerHTML = '<p class="form-msg err">' + esc(e.message) + '</p>'; throw e; });
    }).catch(function () {});
  }

  function schema(pane) {
    A.api('GET', '/api/schema').then(function (d) {
      pane.innerHTML = '<p class="adm-note">SQL 查得到的資料表與欄位。</p><div class="tl-schema">' + Object.keys(d).sort().map(function (t) {
        return '<details><summary>' + esc(t) + ' <span class="adm-note">' + d[t].length + ' 欄</span></summary><ul>' + d[t].map(function (c) {
          return '<li><b class="adm-mono">' + esc(c.name) + '</b> <span class="adm-note">' + esc(c.type) + (c.pk ? '・主鍵' : '') + (c.notnull ? '・必填' : '') + (c.dflt_value != null ? '・預設 ' + esc(c.dflt_value) : '') + '</span></li>';
        }).join('') + '</ul></details>';
      }).join('') + '</div>';
    }).catch(function (e) { pane.innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }

  function exports(pane) {
    var items = [['reports', '紀錄', '全部紀錄（含審查結果、聯絡方式）'], ['users', '帳號', '用戶名、聯絡資料、紀錄數（不含密碼）'], ['stories', '河川故事', '每篇的狀態、版本與修改紀錄'],
      ['notices', '公告', '每則的狀態與發布時間'], ['audit', '操作紀錄', '誰在什麼時候做了什麼'], ['usage', '用量', 'Google、TDX 與問問河每天的提問數']];
    pane.innerHTML = '<p class="adm-note">UTF-8 CSV，Excel 直接打開；時間是臺北時間。匯出也會記進操作紀錄。</p><div class="adm-grid">' + items.map(function (x) {
      return '<div class="adm-card"><div class="adm-card-head"><h2>' + esc(x[1]) + '</h2>' + A.csvButton(x[0], '下載') + '</div><p class="adm-note">' + esc(x[2]) + '</p></div>';
    }).join('') + '</div>';
  }

  function media(pane) {
    A.api('GET', '/api/admin/media?limit=200').then(function (rows) {
      var unused = rows.filter(function (m) { return !m.used; }).length;
      pane.innerHTML = '<div class="adm-acts" style="margin-bottom:10px"><button type="button" class="btn btn--secondary btn--danger" data-prune' + (unused ? '' : ' disabled') + '>清掉沒有用到的相片</button></div>'
        + '<p class="adm-note">「沒用到」＝任何故事（含歷史版本）與公告都沒有引用；剛上傳一天內的不會清。共 ' + rows.length + ' 張，' + unused + ' 張沒有用到。</p>'
        + '<div class="tl-media">' + rows.map(function (m) {
          return '<figure><img src="' + esc(m.src) + '?w=640" alt="" loading="lazy">' + (m.used ? '' : '<span class="adm-chip is-warn">沒用到</span>') + '<figcaption>' + m.w + '×' + m.h + '・' + A.bytes(m.size) + '<br>' + esc(m.by || '') + ' ' + A.when(m.at).slice(0, 10) + '</figcaption></figure>';
        }).join('') + '</div>';
    }).catch(function (e) { pane.innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }

  /* 相片黑名單（blocks.go）：拉黑時只留短邊 96 的小縮圖，給誤拉黑時認得出來、取消。 */
  function blocks(pane) {
    A.api('GET', '/api/admin/blocks?limit=200').then(function (d) {
      pane.innerHTML = '<p class="adm-note">黑名單裡的相片誰都不能再用來記錄（同一個檔案才擋得住）；在審查卡片按「拉黑相片」加入。共 ' + d.total + ' 張。</p>'
        + (d.items.length ? '<div class="tl-media tl-blocks">' + d.items.map(function (b) {
          var from = b.exists ? '<a href="/admin/review?status=all&q=%23' + b.report + '">#' + b.report + '</a>' : '#' + b.report + '（已刪除）';
          return '<figure>' + (b.thumb ? '<img src="' + esc(b.thumb) + '" alt="">' : '<span class="tl-nothumb"><span class="i i-image"></span></span>')
            + '<figcaption>' + from + '・' + esc(b.by || '—') + ' ' + A.when(b.at).slice(0, 10) + (b.note ? '<br>' + esc(b.note) : '') + (b.name ? '<br>' + esc(b.name) : '')
            + '<button type="button" class="btn--link" data-unblock="' + esc(b.hash) + '">取消拉黑</button></figcaption></figure>';
        }).join('') + '</div>' : '<p class="adm-empty"><span class="i i-check"></span>黑名單是空的</p>');
    }).catch(function (e) { pane.innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }

  var ACTIONS = { 'report.review': '審查', 'report.edit': '修改紀錄', 'report.delete': '刪除紀錄', 'report.withdraw': '撤銷紀錄', 'photo.block': '拉黑相片', 'photo.unblock': '取消拉黑', 'story.create': '新增故事', 'story.publish': '發布故事', 'story.unpublish': '下架故事',
    'story.restore': '還原故事', 'story.mark': '故事留言', 'story.rev_note': '版本說明', 'story.delete': '刪除故事', 'story.meta': '故事設定', 'notice.create': '新增公告', 'notice.update': '修改公告', 'notice.delete': '刪除公告',
    'user.update': '修改帳號', 'user.revoke': '登出帳號', 'media.delete': '刪除相片', 'media.prune': '清理相片', 'export': '匯出', 'admin.reset': '清除資料庫',
    'report.ai': 'AI 整理', 'report.species': '物種', 'report.audio': '錄音', 'report.recategorize': '改標類別', 'weekly.run': '重寫週報', 'weekly.published': '上架週報', 'weekly.hidden': '下架週報',
    'category.approve': '新增標籤', 'category.reject': '駁回標籤', 'category.active': '顯示標籤', 'category.hidden': '隱藏標籤', 'report.tags': '改標籤' };
  function audit(pane) {
    pane.innerHTML = '<div class="adm-filters"><select data-act aria-label="動作"><option value="">全部動作</option><option value="report">審查與紀錄</option><option value="story">故事</option><option value="notice">公告</option><option value="user">帳號</option><option value="media">相片</option><option value="photo">黑名單</option><option value="export">匯出</option></select>'
      + A.csvButton('audit') + '</div><div data-log><p class="adm-wait"><span class="skel"></span></p></div>';
    loadAudit();
  }
  function loadAudit() {
    var a = (S.el.querySelector('[data-act]') || {}).value || '';
    A.api('GET', '/api/admin/audit?limit=200' + (a ? '&action=' + encodeURIComponent(a) : '')).then(function (rows) {
      var box = S.el.querySelector('[data-log]');
      if (!box) return;
      box.innerHTML = rows.length ? table(['時間', '帳號', '動作', '對象', '內容'], rows.map(function (r) { return [A.when(r.at), r.username || '—', ACTIONS[r.action] || r.action, r.target, r.detail]; })) : '<p class="adm-empty">還沒有紀錄</p>';
    }).catch(function (e) { S.el.querySelector('[data-log]').innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }

  /* AI：每週河川與類別演化 */
  var WEEK_ST = { published: ['已發布', 'is-ok'], running: ['撰寫中', 'is-warn'], failed: ['失敗', 'is-danger'], hidden: ['已下架', ''] };
  var GRP = { life: '生命', sound: '河的聲音', view: '景象', issue: '需要關注', other: '其他' };
  var PROPOSE = { issue: '需要關注', view: '景象' };
  function ai(pane) {
    Promise.all([A.api('GET', '/api/admin/weekly'), A.api('GET', '/api/admin/categories')]).then(function (x) {
      var w = x[0], c = x[1], th = c.threshold;
      var weeks = w.items.length ? table(['週', '標題', '狀態', '說明', '試了', '費用', ''], []).replace('<tbody></tbody>', '<tbody>' + w.items.map(function (r) {
        var st = WEEK_ST[r.status] || [r.status, ''];
        return '<tr><td><a href="/week/' + esc(r.week) + '" target="_blank" rel="noopener">' + esc(r.week) + '</a><br><span class="adm-note">' + esc(r.range) + '</span></td><td>' + esc(r.title || '—') + '</td>'
          + '<td><span class="adm-chip ' + st[1] + '">' + st[0] + '</span></td><td>' + esc(r.note || '') + '</td><td>' + r.tries + '</td><td>$' + r.cost + '</td>'
          + '<td><button type="button" class="btn--link" data-week-run="' + esc(r.week) + '">重寫</button>'
          + (r.status === 'published' ? '<button type="button" class="btn--link btn--danger" data-week-hide="' + esc(r.week) + '">下架</button>' : r.status === 'hidden' ? '<button type="button" class="btn--link" data-week-show="' + esc(r.week) + '">上架</button>' : '') + '</td></tr>';
      }).join('') + '</tbody>') : '<p class="adm-note">還沒有週報。</p>';
      var pend = c.proposals.filter(function (p) { return p.status === 'pending'; });
      var cats = '<ul class="adm-list">' + c.tags.map(function (k) {
        return '<li><span><span class="i i-' + esc(k.icon) + '"></span> ' + esc(k.name) + ' <span class="adm-note">' + (GRP[k.kind] || k.kind) + '・' + A.num(k.n) + ' 則' + (k.origin === 'ai' ? '・AI 提案' : '') + '</span></span>'
          + (k.name === '其他' ? '' : '<button type="button" class="btn--link' + (k.hidden ? '' : ' btn--danger') + '" data-cat-hide="' + esc(k.name) + '" data-hidden="' + (!k.hidden) + '">' + (k.hidden ? '顯示' : '隱藏') + '</button>') + '</li>';
      }).join('') + '</ul>';
      var props = pend.length ? pend.map(function (p) {
        return '<div class="adm-card"><div class="adm-card-head"><h2>新標籤「' + esc(p.name) + '」</h2></div><p class="adm-note">' + esc(p.why) + '</p>'
          + '<dl class="adm-kv"><dt>AI 的歸類</dt><dd>' + esc(p.norm) + '</dd><dt>近 ' + th.Weeks + ' 週</dt><dd>' + p.n + ' 則（' + Math.round(p.share * 100) + '%）・' + p.days + ' 天・' + p.places + ' 個村里・連續 ' + p.streak + ' 週</dd></dl>'
          + '<div class="adm-form adm-row2"><div class="field"><label>名稱</label><input data-pname value="' + esc(p.name) + '" maxlength="6"></div>'
          + '<div class="field"><label>種類</label><select data-pgrp>' + Object.keys(PROPOSE).map(function (g) { return '<option value="' + g + '"' + (g === p.kind ? ' selected' : '') + '>' + PROPOSE[g] + '</option>'; }).join('') + '</select></div></div>'
          + '<div class="field adm-form"><label>圖示</label><select data-picon>' + c.icons.map(function (i) { return '<option' + (i === p.icon ? ' selected' : '') + '>' + esc(i) + '</option>'; }).join('') + '</select></div>'
          + '<div class="adm-acts"><button type="button" class="btn btn--small rv-ok" data-cat-ok="' + esc(p.norm) + '">核准並上線</button><button type="button" class="btn btn--small btn--secondary btn--danger" data-cat-no="' + esc(p.norm) + '">駁回</button></div>'
          + '<p class="adm-note">核准後那一群勾「其他」的紀錄會改標成新標籤，寫進操作紀錄。</p></div>';
      }).join('') : '<p class="adm-note">沒有待審的提案。</p>';
      var trial = c.clusters.length ? table(['AI 的歸類', '則數', '佔比', '天數', '村里', '達標', '民眾寫的'], c.clusters.slice(0, 20).map(function (k) {
        var ok = function (v, need) { return v >= need ? '✓ ' : '… '; };
        return [k.norm, ok(k.n, th.N) + k.n + '／' + th.N, ok(k.share, th.Share) + Math.round(k.share * 100) + '%／' + Math.round(th.Share * 100) + '%', ok(k.days, th.Days) + k.days + '／' + th.Days,
          ok(k.places, th.Places) + k.places + '／' + th.Places, k.met ? '是' : '否', (k.says || []).join('、')];
      })) : '<p class="adm-note">近 ' + th.Weeks + ' 週沒有 AI 歸類過的「其他」紀錄。</p>';
      pane.innerHTML = '<section class="adm-card"><div class="adm-card-head"><h2>每週河川</h2><button type="button" class="btn btn--small btn--secondary" data-week-run="' + esc(w.last_week) + '"' + (w.on ? '' : ' disabled') + '><span class="i i-spark"></span>寫上一週（' + esc(w.last_week) + '）</button></div>'
        + '<p class="adm-note">每週一 06:00 自動寫上一週；數字都經過核對。重寫要幾分鐘，之後重新整理看狀態。</p>' + weeks + '</section>'
        + '<h2 class="adm-h2">標籤</h2>' + props
        + '<section class="adm-card"><div class="adm-card-head"><h2>現有的標籤</h2></div><p class="adm-note">名稱不改也不刪；隱藏後表單不再列出，舊紀錄照樣保留。筆數只算使用者採用的。</p>' + cats + '</section>'
        + '<section class="adm-card"><div class="adm-card-head"><h2>標籤演化試算</h2></div><p class="adm-note">勾「其他」的紀錄依 AI 的歸類分群。一群要 ' + th.N + ' 則以上、佔全部紀錄 ' + Math.round(th.Share * 100) + '% 以上、' + th.Days + ' 天以上、' + th.Places
        + ' 個村里以上，而且連續 ' + th.Streak + ' 週都達標，AI 才提案（每週一檢查）。近 ' + th.Weeks + ' 週共 ' + A.num(c.total) + ' 則公開紀錄。</p>' + trial + '</section>';
    }).catch(function (e) { pane.innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }

  function system(pane) {
    Promise.all([fetch('/api/health').then(function (r) { return r.json(); }), A.api('GET', '/api/admin/overview')]).then(function (x) {
      var h = x[0], o = x[1];
      pane.innerHTML = '<div class="adm-grid"><div class="adm-card"><div class="adm-card-head"><h2>版本</h2></div><dl class="adm-kv"><dt>網站</dt><dd class="adm-mono">' + esc(h.shell) + '</dd>'
        + '<dt>資料庫</dt><dd>' + A.bytes(o.content.db_bytes) + '</dd><dt>你的帳號</dt><dd>' + esc(A.me.username) + '</dd></dl></div>'
        + '<div class="adm-card"><div class="adm-card-head"><h2>清除資料庫</h2></div><p class="adm-note">清掉紀錄、問問河對話、其他帳號與所有登入（保留你的帳號、故事、公告、相片與操作紀錄）。要再輸入一次密碼。</p>'
        + '<button type="button" class="btn btn--secondary btn--danger" data-wipe>清除所有資料庫…</button></div></div>';
    }).catch(function (e) { pane.innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }
  function wipe(btn) {
    A.dialog({ title: '清除資料庫', ok: '清除', danger: true, body: '<p class="adm-dlg-text">紀錄、問問河對話、其他帳號與所有登入都會刪掉，不能復原。</p><div class="field adm-form"><label for="tlPw">你的密碼</label><input id="tlPw" name="pw" type="password" required autocomplete="current-password"></div>' })
      .then(function (d) { if (d) return A.api('POST', '/api/admin/reset', { password: d.get('pw') }).then(function () { A.toast('已清除'); location.href = '/login'; }); })
      .catch(function (e) { A.toast(e.message); });
  }

  function click(event) {
    var b = event.target.closest('[data-run]');
    if (b) { runSQL(b); return; }
    if ((b = event.target.closest('[data-sample]'))) { S.el.querySelector('[data-sql]').value = SAMPLES[+b.getAttribute('data-sample')][1]; return; }
    if ((b = event.target.closest('[data-sqlcsv]'))) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv(S.result.columns, S.result.rows)], { type: 'text/csv;charset=utf-8' }));
      a.download = 'rivereye-query.csv';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      return;
    }
    if ((b = event.target.closest('[data-prune]'))) {
      A.confirm('清掉沒有用到的相片？', '任何故事（含歷史版本）與公告都沒有引用、上傳超過一天的相片會刪掉。', '清掉', true).then(function (ok) {
        if (ok) A.run(b, function () { return A.api('POST', '/api/admin/media/prune', {}).then(function (r) { A.toast('清掉 ' + r.removed + ' 張'); media(S.el.querySelector('[data-pane]')); }); }).catch(function () {});
      });
      return;
    }
    if ((b = event.target.closest('[data-unblock]'))) {
      var hash = b.getAttribute('data-unblock');
      A.confirm('取消拉黑？', '這張相片之後又可以用來記錄。', '取消拉黑').then(function (ok) {
        if (ok) A.run(b, function () { return A.api('DELETE', '/api/admin/blocks/' + hash).then(function () { A.toast('已取消拉黑'); blocks(S.el.querySelector('[data-pane]')); }); }).catch(function () {});
      });
      return;
    }
    if ((b = event.target.closest('[data-wipe]'))) { wipe(b); return; }
    var pane = S.el.querySelector('[data-pane]');
    if ((b = event.target.closest('[data-week-run]'))) {
      var wk = b.getAttribute('data-week-run');
      A.confirm('重寫 ' + wk + '？', '會用掉一點 AI 的額度；寫好之前舊的那一份照樣公開。', '重寫').then(function (ok) {
        if (ok) A.run(b, function () { return A.api('POST', '/api/admin/weekly/' + wk + '/run', {}).then(function () { A.toast('開始撰寫，幾分鐘後重新整理'); }); }).catch(function () {});
      });
      return;
    }
    if ((b = event.target.closest('[data-week-hide], [data-week-show]'))) {
      var hide = b.hasAttribute('data-week-hide'), code = b.getAttribute(hide ? 'data-week-hide' : 'data-week-show');
      A.run(b, function () { return A.api('POST', '/api/admin/weekly/' + code, { hidden: hide }).then(function () { A.toast(hide ? '已下架' : '已上架'); ai(pane); }); }).catch(function () {});
      return;
    }
    if ((b = event.target.closest('[data-cat-hide]'))) {
      var name = b.getAttribute('data-cat-hide'), h = b.getAttribute('data-hidden') === 'true';
      A.run(b, function () { return A.api('POST', '/api/admin/categories/' + encodeURIComponent(name), { hidden: h }).then(function () { A.toast(h ? '已隱藏' : '已顯示'); ai(pane); }); }).catch(function () {});
      return;
    }
    if ((b = event.target.closest('[data-cat-ok], [data-cat-no]'))) {
      var okay = b.hasAttribute('data-cat-ok'), norm = b.getAttribute(okay ? 'data-cat-ok' : 'data-cat-no'), card = b.closest('.adm-card');
      var body = okay ? { action: 'approve', name: card.querySelector('[data-pname]').value.trim(), kind: card.querySelector('[data-pgrp]').value, icon: card.querySelector('[data-picon]').value } : { action: 'reject' };
      (okay ? A.confirm('新增類別「' + body.name + '」？', '表單、問問河與統計都會出現這個類別，那一群「其他」紀錄改標成它。', '核准') : A.confirm('駁回？', '12 週內不會再提這一群。', '駁回', true)).then(function (yes) {
        if (yes) A.run(b, function () { return A.api('POST', '/api/admin/categories/proposals/' + encodeURIComponent(norm), body).then(function (r) { A.toast(okay ? '已上線，改標 ' + r.moved + ' 則' : '已駁回'); ai(pane); }); }).catch(function () {});
      });
    }
  }

  A.sections.tools = {
    mount: function (el, rest) {
      var tab = TABS[rest[0]] ? rest[0] : 'sql';
      S = S && S.el === el ? Object.assign(S, { tab: tab }) : { el: el, tab: tab };
      el.innerHTML = shell(tab);
      var pane = el.querySelector('[data-pane]');
      ({ sql: sql, schema: schema, export: exports, media: media, blocks: blocks, audit: audit, ai: ai, system: system })[tab](pane);
      el.onclick = click;
      el.onchange = function (event) { if (event.target.matches('[data-act]')) loadAudit(); };
      el.onkeydown = function (event) { if (event.target.matches('[data-sql]') && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); runSQL(el.querySelector('[data-run]')); } };
    },
    unmount: function () { if (S) { S.el.onclick = S.el.onchange = S.el.onkeydown = null; } },
  };
})();
