/* admin-feedback.js：意見回饋（/admin/feedback，後端 feedback.go）。
 * 兩種：「辨識不對」指著一則紀錄的一個物種，同一張卡片上直接否定或確認那個物種（/api/admin/species），否定後自動標成處理好了；
 * 「意見」是對整個網站的建議。處理好了的可以重新打開。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc;
  var TIER = { confirmed: '已確認', likely: '很可能', maybe: '可能', rejected: '已否定' };
  var S = null;

  function shell() {
    var seg = [['open', '待處理'], ['done', '處理好了'], ['all', '全部']].map(function (x) {
      return '<button type="button" data-st="' + x[0] + '" aria-pressed="' + (S.status === x[0]) + '">' + x[1] + '</button>';
    }).join('');
    return A.head('回饋', '', '民眾按「辨識不對？」與「意見回饋」送來的。')
      + '<div class="adm-seg" role="group" aria-label="狀態">' + seg + '</div><div class="st-list" data-list><p class="adm-wait"><span class="skel"></span></p></div>';
  }
  function item(f) {
    var who = (f.user ? esc(f.user) : '匿名') + '・' + A.ago(f.at) + (f.ver ? '・' + esc(f.ver.replace('rivereye-', '')) : '');
    var body = '', acts = '';
    if (f.kind === 'species') {
      body = '<p class="fb-adm-sp"><a href="/admin/review?status=all&amp;q=' + f.report + '">#' + f.report + '</a> 標成「<b>' + esc(f.zh || f.sci) + '</b>」<i>' + esc(f.sci) + '</i>'
        + (f.tier ? '<span class="adm-chip' + (f.tier === 'rejected' ? ' is-danger' : f.tier === 'confirmed' ? ' is-ok' : '') + '">' + (TIER[f.tier] || esc(f.tier)) + '</span>' : '') + '</p>'
        + '<p>' + (f.text ? '回報說應該是「' + esc(f.text) + '」' : '回報說不對（沒寫應該是什麼）') + '</p>';
      if (f.species_id && f.status === 'open') acts += '<button type="button" class="btn btn--small btn--secondary btn--danger" data-act="sp-no">否定這個物種</button>'
        + '<button type="button" class="btn btn--small btn--secondary" data-act="sp-ok">其實是對的</button>';
    } else body = '<p class="fb-adm-text">' + esc(f.text) + '</p>' + (f.contact ? '<p class="adm-note">聯絡：' + esc(f.contact) + '</p>' : '');
    if (f.status === 'done') body += '<p class="adm-note">' + esc(f.done_by || '') + ' ' + A.ago(f.done_at) + '處理好了' + (f.note ? '：' + esc(f.note) : '') + '</p>';
    acts += f.status === 'open' ? '<button type="button" class="btn btn--small btn--primary" data-act="done">處理好了</button>' : '<button type="button" class="btn--link" data-act="open">重新打開</button>';
    return '<article class="st-item fb-adm" style="grid-template-columns:' + (f.kind === 'species' ? '72px 1fr' : '1fr') + '" data-id="' + f.id + '">'
      + (f.kind === 'species' ? '<img class="fb-adm-img" alt="" data-thumb="' + f.report + '">' : '')
      + '<div class="st-info"><div class="st-line"><span class="adm-chip ' + (f.kind === 'species' ? 'is-warn' : 'is-brand') + '">' + (f.kind === 'species' ? '辨識不對' : '意見') + '</span><span>' + who + '</span>'
      + (f.page && f.page !== '/' ? '<span>在 ' + esc(f.page) + '</span>' : '') + '</div>' + body + '<div class="adm-acts fb-adm-acts">' + acts + '</div></div></article>';
  }
  function load() {
    var el = S.el, my = ++S.seq;
    A.api('GET', '/api/admin/feedback?status=' + S.status).then(function (rows) {
      if (!S || S.el !== el || my !== S.seq) return;
      S.rows = rows;
      var list = el.querySelector('[data-list]');
      list.innerHTML = rows.length ? rows.map(item).join('') : '<p class="adm-empty"><span class="i i-check"></span>' + (S.status === 'open' ? '沒有待處理的回饋' : '還沒有回饋') + '</p>';
      list.querySelectorAll('[data-thumb]').forEach(function (img) {
        A.blobURL('/api/reports/' + img.getAttribute('data-thumb') + '/thumb').then(function (u) { img.src = u; S.urls.push(u); }).catch(function () {});
      });
    }).catch(function (e) { el.querySelector('[data-list]').innerHTML = '<p class="adm-empty">' + esc(e.message) + '</p>'; });
  }
  function mark(id, status, note) {
    return A.api('POST', '/api/admin/feedback/' + id, { status: status, note: note || '' }).then(function () {
      var o = A.overview;
      if (o && o.feedback && A.fbBadge) { o.feedback.open = Math.max(0, o.feedback.open + (status === 'done' ? -1 : 1)); A.fbBadge(o.feedback.open); }
    });
  }
  function click(e) {
    var seg = e.target.closest('[data-st]');
    if (seg) {
      S.status = seg.getAttribute('data-st');
      history.replaceState(history.state, '', '/admin/feedback' + (S.status === 'open' ? '' : '?status=' + S.status));
      S.el.querySelectorAll('[data-st]').forEach(function (b) { b.setAttribute('aria-pressed', String(b === seg)); });
      load();
      return;
    }
    var b = e.target.closest('[data-act]'), card = b && b.closest('[data-id]');
    if (!card) return;
    var f = S.rows.filter(function (x) { return String(x.id) === card.getAttribute('data-id'); })[0], what = b.getAttribute('data-act');
    if (!f) return;
    A.run(b, function () {
      if (what === 'sp-no' || what === 'sp-ok') {
        var no = what === 'sp-no';
        return A.api('POST', '/api/admin/species/' + f.species_id, { tier: no ? 'rejected' : 'confirmed' })
          .then(function () { return mark(f.id, 'done', no ? '已否定「' + (f.zh || f.sci) + '」' : '確認「' + (f.zh || f.sci) + '」是對的'); })
          .then(function () { A.toast(no ? '已否定，前台不再顯示這個物種' : '已確認'); load(); });
      }
      return mark(f.id, what === 'done' ? 'done' : 'open').then(function () { A.toast(what === 'done' ? '標成處理好了' : '重新打開了'); load(); });
    }).catch(function () {});
  }

  A.sections.feedback = {
    mount: function (el, rest, search) {
      var st = new URLSearchParams(search || '').get('status');
      S = { el: el, status: st === 'done' || st === 'all' ? st : 'open', rows: [], seq: 0, urls: [] };
      el.innerHTML = shell();
      el.addEventListener('click', click);
      load();
    },
    unmount: function () {
      if (!S) return;
      S.el.removeEventListener('click', click);
      S.urls.forEach(function (u) { URL.revokeObjectURL(u); });
      S = null;
    }
  };
})();
