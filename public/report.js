/* report.js：記錄畫面——聲音（聆聽、錄音檔）、相片牆、標籤、表單、送件、草稿保護與待傳清單。
 * 一則紀錄是一段聲音或幾張相片（或兩者都有）加上位置；聲音是主角：聆聽與結果卡交給 listen.js，相片處理交給 photo.js；
 * 暫存、補送與送件交給 outbox.js；河川提示交給 river-suggest.js。
 * 首頁與記錄是同一份文件：首頁選的相片、錄的聲音直接留在記憶體，不需跨頁交接。
 * 每張處理好的相片、錄音與表單即時存成草稿；分頁被系統關掉、重新整理或更新後可原樣接續。 */
(function () {
  'use strict';
  var MAX = 10;
  var Kit = window.PhotoKit, Box = window.RiverEyeOutbox, River = window.RiverSuggest;
  var form = document.getElementById('repForm');
  if (!form || !Kit || !Box || !River) return;
  var tab = tabID();
  var tabReady = Promise.resolve();   // 存活鎖取得後才寫草稿（boot 時換成 claimTab()）
  var records = []; // { id, source, camera, lone, at, file, thumb, url, meta, hash, key, status: pending|ready|error, error }
  var M = window.RiverEyeMotion, popped = {}; // popped：已經彈出過的相片格子（重畫時不再彈）
  var queue = Promise.resolve();      // 相片逐張處理，避免十張原圖同時佔記憶體
  var saving = Promise.resolve();     // 草稿相片依序入庫，保持順序
  var requestID = '';                 // 內容不變的重送沿用同一送件編號；任何修改即作廢
  var submitting = false;
  var persisting = true;              // 草稿屬於其他分頁時，本分頁只留在記憶體
  var restoring = false;
  var formTimer = 0;
  var offered = null;                 // 其他分頁留下、等待使用者決定的草稿
  var carry = '';                     // 舊版待傳回報的聯絡方式：表單不再收，原樣帶著送，送件編號才能沿用

  function $(id) { return document.getElementById(id); }
  function noop() {}

  function tabID() {
    try {
      var id = sessionStorage.getItem('rivereye-tab');
      if (!id) { id = Box.uid(); sessionStorage.setItem('rivereye-tab', id); }
      return id;
    } catch (_) { return Box.uid(); }
  }

  /* 持有本分頁的存活鎖。「複製分頁」會連 sessionStorage 帶著同一個 id：鎖已被別的分頁持有就換新 id。
   * 重新整理時舊頁面的鎖可能晚一點才釋放，先稍候重試再下結論。 */
  async function claimTab() {
    for (var i = 0; i < 3; i++) {
      if (await Box.hold(tab)) return;
      await new Promise(function (r) { setTimeout(r, 300); });
    }
    tab = Box.uid();
    try { sessionStorage.setItem('rivereye-tab', tab); } catch (_) {}
    await Box.hold(tab);
  }

  /* 草稿保護狀態寫在固定的提示框（其他訊息不會蓋掉）。 */
  function guard(text) {
    $('draftWarn').textContent = text || '';
    $('draftWarn').hidden = !text;
  }

  /* 草稿屬於另一份時，這裡的內容只留在記憶體；明確告知，並看看那份草稿的主人是否其實已經關閉。 */
  function unprotected() {
    if (!persisting) return;
    persisting = false;
    guard(BUSY);
    recheck();
  }

  /* 重新確認草稿歸屬：已沒有別人的草稿就恢復保存；主人已關閉就讓使用者接續或捨棄。 */
  async function recheck() {
    var d = await Box.draft.peek().catch(function () { return null; });
    if (!d || d.owner === tab) { reprotect(); return; }
    if ((await Box.alive(d.owner)) !== true) offer(d);
  }

  /* 衝突解除：恢復自動保存，把還沒入庫的相片與表單補寫進本分頁的草稿。 */
  function reprotect() {
    persisting = true;
    guard('');
    ready().forEach(function (r) { if (r.key == null) persist(r); });
    saveForm();
  }

  var BUSY = '另一個分頁正在填寫紀錄，這裡的內容不會自動保存';
  var STASHED = '已存在手機，連線後自動送出';

  /* 一閃即過的結果用通知，不佔版面；沒有外殼（不該發生）時退回訊息列。 */
  function notify(text) {
    if (window.RiverEyeApp) RiverEyeApp.toast(text);
    else say('gateMsg', text, true);
  }

  function buzz(kind) { if (window.RiverEyeApp) RiverEyeApp.buzz(kind); }
  function busy(button, on) {
    if (on) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }

  function say(id, text, ok) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('ok', Boolean(text && ok));
    el.classList.toggle('err', Boolean(text && !ok));
  }

  function el(tag, props, children) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'text') node.textContent = props[k];
      else if (k === 'className') node.className = props[k];
      else node.setAttribute(k, props[k]);
    });
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  }

  function icon(name) { return el('span', { className: 'i i-' + name, 'aria-hidden': 'true' }); }

  function ready() { return records.filter(function (r) { return r.status === 'ready'; }); }

  /* 標籤（tags.go）：一則可以勾很多個（拍水鳥時看到油污：鳥類＋油污），都選填。聲音辨識與 AI 的結果只是建議：
   * 建議的先勾好、標上 ✦，使用者拿掉的記成拒絕（tags_no，之後模型不再建議）——一律以使用者的選擇為準。
   * 晶片由頁面裡的標籤快照（#tags）畫出：第一排是勾了與建議的、第二排是河的聲音，其他（需要關注、生命、景象、其他）收在「更多標籤」；
   * 隱藏的不列（舊草稿勾著的照留）。
   * 說明的提示依勾的種類換例子；勾「其他」時多一個「是什麼」。 */
  var HINTS = { issue: '例如：橋下水面有油污，有刺鼻味', life: '例如：清晨溪邊很多鳥在叫' };
  var SEED = [['鳥類', 'life', 'bird'], ['兩棲類', 'life', 'frog'], ['昆蟲', 'life', 'bug'], ['流水', 'sound', 'wave'], ['風景', 'view', 'cat-view'],
    ['垃圾', 'issue', 'cat-trash'], ['油污', 'issue', 'cat-oil'], ['泡沫', 'issue', 'cat-foam'], ['異味', 'issue', 'cat-odor'], ['死魚', 'issue', 'cat-fish'], ['噪音', 'issue', 'noise'], ['其他', 'other', 'cat-more']];
  var KIND_NAME = { issue: '需要關注', life: '生命', sound: '河的聲音', view: '景象', other: '其他' };
  var picked = [], suggested = [], declined = [], moreOpen = false;
  function allTags() {
    try { var list = JSON.parse(($('tags') || {}).textContent || 'null'); if (Array.isArray(list) && list.length) return list; } catch (_) {}
    return SEED.map(function (c) { return { name: c[0], kind: c[1], icon: c[2] }; });
  }
  function kindOf(name) { return (allTags().filter(function (t) { return t.name === name; })[0] || {}).kind || 'other'; }
  function drawTags() {
    var box = $('r-tags'), all = allTags().filter(function (t) { return !t.hidden || picked.indexOf(t.name) >= 0; });
    function chip(t) {
      var hint = suggested.indexOf(t.name) >= 0;
      var input = el('input', { type: 'checkbox', value: t.name });
      input.checked = picked.indexOf(t.name) >= 0;
      input.disabled = submitting;
      return el('label', { className: 'tag-chip is-' + t.kind + (hint ? ' is-hint' : '') }, [input,
        el('span', {}, [el('span', { className: 'i i-' + t.icon }), document.createTextNode(t.name), hint ? el('span', { className: 'tag-hint', title: '建議', text: '✦' }) : null])]);
    }
    var top = all.filter(function (t) { return t.kind !== 'sound' && (picked.indexOf(t.name) >= 0 || suggested.indexOf(t.name) >= 0); });
    var sounds = all.filter(function (t) { return t.kind === 'sound'; });
    var rest = all.filter(function (t) { return t.kind !== 'sound' && top.indexOf(t) < 0; });
    var more = el('details', { className: 'tags-more' }, [el('summary', {}, [el('span', { className: 'i i-plus' }), document.createTextNode('更多標籤（' + rest.length + '）')])].concat(['issue', 'life', 'view', 'other'].map(function (k) {
      var list = rest.filter(function (t) { return t.kind === k; });
      return list.length ? el('div', { className: 'tags-row' }, [el('p', { className: 'tags-label is-' + k, text: KIND_NAME[k] })].concat(list.map(chip))) : null;
    })));
    if (moreOpen) more.open = true;
    more.addEventListener('toggle', function () { moreOpen = more.open; });
    box.replaceChildren.apply(box, [
      top.length ? el('div', { className: 'tags-row' }, top.map(chip)) : null,
      el('div', { className: 'tags-row' }, [el('p', { className: 'tags-label is-sound', text: '河的聲音' })].concat(sounds.map(chip))),
      rest.length ? more : null].filter(Boolean)); // replaceChildren 會把 null 變成「null」字樣
    describeHint();
  }
  function setTag(name, on) {
    var i = picked.indexOf(name);
    if (on && i < 0) picked.push(name);
    if (!on && i >= 0) picked.splice(i, 1);
    var d = declined.indexOf(name);
    if (on && d >= 0) declined.splice(d, 1);
    if (!on && suggested.indexOf(name) >= 0 && d < 0) declined.push(name);
  }
  /* 模型的建議：先勾好；使用者拿掉過的不再勾回去。 */
  function suggest(list) {
    var known = allTags().map(function (t) { return t.name; });
    (list || []).forEach(function (name) {
      if (known.indexOf(name) < 0) return;
      if (suggested.indexOf(name) < 0) suggested.push(name);
      if (declined.indexOf(name) < 0 && picked.indexOf(name) < 0) picked.push(name);
    });
    drawTags();
  }
  function describeHint() {
    var kinds = picked.map(kindOf);
    $('r-desc').placeholder = kinds.indexOf('issue') >= 0 ? HINTS.issue : kinds.indexOf('life') >= 0 || sound ? HINTS.life : '想讓大家知道的事';
    $('otherField').hidden = picked.indexOf('其他') < 0;
  }

  function hasText() {
    return ['r-river', 'r-loc', 'r-desc', 'r-other', 'r-capsule'].some(function (id) { return $(id).value.trim(); }) || picked.length > 0
      || Boolean($('r-taken').dataset.touched && $('r-taken').value) || Boolean($('r-coord').dataset.touched && $('r-coord').value);
  }

  function dirty() { return submitting || records.length > 0 || hasText() || Boolean(sound) || listening; }

  /* ---------- 聲音（listen.js）：一則一段、最長 60 秒（32 kHz），跟相片一樣存進草稿與待傳回報，送出時是 audio 欄 ----------
   * 聆聽時逐段的結果先顯示，停下來就收起聆聽畫面、整段在背景確認（畫面不等）。辨識建議的標籤先勾好；
   * 錄音當下的定位與時間帶進還沒手改的位置與時間。辨識結果存在草稿的表單裡，還原時不必重新辨識。 */
  var sound = null; // { blob, secs, url, key, pcm, rate, result, at, takenAt, checked, checking, segments, start, file }
  var listening = false;
  var cardCtl = null;
  function drawSound() {
    var box = $('soundCard');
    if (cardCtl) { cardCtl.stop(); cardCtl = null; }
    box.hidden = !sound;
    $('soundAdd').hidden = Boolean(sound) || !records.length || !window.RiverEyeListen;
    if (!sound) { box.replaceChildren(); return; }
    cardCtl = RiverEyeListen.card(box, sound, {
      onAgain: function () { if (!window.confirm('重聽會取代目前這段聲音，確定嗎？')) return; listenNow(); },
      onDelete: function () { if (!window.confirm('刪除這段聲音？')) return; setSound(null, true); edited(); update(); },
      onSegment: function (seg) { useSegment(seg); }
    });
  }
  function setSound(next, store) {
    if (sound && sound.url) URL.revokeObjectURL(sound.url);
    sound = next;
    if (store) persistSound();
    drawSound();
  }
  /* 辨識結果（逐段或整段）：建議的標籤勾好；位置與時間由 autofill 推導（還沒手改、相片也沒給的才用錄音的）。 */
  function useResult(s) {
    if (s.result) suggest(s.result.tags);
    autofill();
  }
  function confirmSound(s) {
    s.checking = true;
    drawSound();
    var at = coordNow() || s.at;
    RiverEyeListen.confirm(s.blob, at).then(function (r) {
      if (sound !== s) return;
      s.checking = false;
      if (r) { s.result = r; s.checked = true; buzz('ok'); }
      useResult(s);
      drawSound();
      saveFormSoon();
    });
  }
  async function listenNow() {
    if (listening || submitting || !window.RiverEyeListen) return;
    if (window.RiverEyeApp) RiverEyeApp.show('report', { push: true });
    listening = true;
    try {
      var got = await RiverEyeListen.live({ near: coordNow() });
      if (!got) return;
      setSound(got, true);
      useResult(got);
      edited();
      update();
      confirmSound(got);
    } catch (e) {
      if (!(e && e.shown)) notify((e && e.message) || '這個裝置不能錄音');
    } finally { listening = false; }
  }
  async function audioFile(file) {
    if (!file || submitting || !window.RiverEyeListen) return;
    if (window.RiverEyeApp) RiverEyeApp.show('report', { push: true });
    if (sound && !window.confirm('換成這個錄音檔會取代目前這段聲音，確定嗎？')) return;
    say('gateMsg', '讀取錄音檔…', true);
    try {
      var got = await RiverEyeListen.fromFile(file, { near: coordNow(), progress: function (i, n) { if (n > 1) say('gateMsg', '辨識第 ' + (i + 1) + '／' + n + ' 分鐘…', true); } });
      say('gateMsg', '');
      setSound(got, true);
      useResult(got);
      edited();
      update();
    } catch (e) {
      say('gateMsg', (e && e.message) || '讀不懂這個錄音檔', false);
    }
  }
  /* 超過一分鐘的錄音檔：換成另一分鐘（每一分鐘都辨識過了）。 */
  function useSegment(seg) {
    if (!sound || !seg || seg.start === sound.start) return;
    var next = Object.assign({}, sound, { blob: seg.blob, secs: seg.secs, pcm: seg.pcm, result: seg.result, checked: Boolean(seg.checked), start: seg.start,
      takenAt: sound.takenAt - Math.round(sound.start || 0) + Math.round(seg.start), url: null, key: null });
    setSound(next, true);
    useResult(next);
    edited();
    update();
  }
  function persistSound() {
    if (!persisting || restoring) return;
    var s = sound;
    saving = saving.then(function () {
      if (!s) return Box.draft.removeAudio(tab);
      return Box.draft.setAudio(tab, s).then(function (key) {
        if (key == null) { unprotected(); return; }
        if (sound === s) s.key = key;
      });
    }).catch(noop);
  }
  /* ---------- 時光：這裡有舊相片就可以對準拍（align.js）；給未來的話 ---------- */
  var aligned = null;  // { id, bearing }：對準哪一則拍的
  var capsuleAt = 0;   // 給未來的話的開啟時間（選了就固定，重送時送件編號才對得上）
  var nearTimer = 0, nearKey = '';
  function coordNow() {
    var parts = $('r-coord').value.split(/[,，;\s]+/).filter(Boolean).map(Number);
    return parts.length === 2 && parts.every(isFinite) && (parts[0] || parts[1]) ? { lat: parts[0], lon: parts[1] } : null;
  }
  function nearSoon() {
    clearTimeout(nearTimer);
    nearTimer = setTimeout(loadNear, 600);
  }
  function loadNear() {
    var c = coordNow(), box = $('nearBox');
    if (!c || !window.RiverEyeAlign || navigator.onLine === false) { box.hidden = true; return; }
    var key = c.lat.toFixed(4) + ',' + c.lon.toFixed(4);
    if (key === nearKey) return;
    nearKey = key;
    fetch('/api/reports/near?lat=' + c.lat + '&lon=' + c.lon, { cache: 'no-store', headers: window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {} })
      .then(function (r) { return r.ok ? r.json() : { items: [] }; })
      .then(function (d) {
        if (key !== nearKey) return;
        var items = (d.items || []).slice(0, 6);
        box.hidden = !items.length;
        box.replaceChildren(el('p', { className: 'near-head', text: aligned ? '已對準 #' + aligned.id + ' 拍' : '這裡有舊相片，可以對準拍一張' }),
          el('div', { className: 'near-strip' }, items.map(function (it) {
            var b = el('button', { type: 'button', className: 'near-item' + (aligned && aligned.id === it.id ? ' is-on' : ''), 'data-near': String(it.id), 'aria-label': '對準 #' + it.id + ' 拍' },
              [el('img', { src: '/api/reports/' + it.id + '/thumb', alt: '', loading: 'lazy' }), el('span', { text: new Date(it.at * 1000).toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric' }) })]);
            b.__item = it;
            return b;
          })));
      }).catch(function () { nearKey = ''; box.hidden = true; });
  }
  function alignWith(it) {
    if (submitting || !window.RiverEyeAlign) return;
    RiverEyeAlign.open(it).then(function (got) {
      if (!got) return;
      aligned = { id: it.id, bearing: got.bearing };
      nearKey = '';
      add([got.file], 'camera');
      loadNear();
    });
  }
  function capsuleSync() {
    var text = $('r-capsule').value.trim();
    $('capWhen').hidden = !text;
    if (!text) { capsuleAt = 0; return; }
    if (!capsuleAt) capsuleWhen();
  }
  function capsuleWhen() {
    var on = form.querySelector('input[name="cap-when"]:checked');
    capsuleAt = Math.floor(Date.now() / 1000) + Number(on ? on.value : 365) * 86400;
  }

  /* unix 秒 → datetime-local 的本機時間字串。 */
  function localInput(sec) {
    var d = new Date(sec * 1000);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ---------- 畫面 ---------- */
  function render() {
    var wall = $('g-wall'), fresh = 0;
    wall.replaceChildren();
    records.forEach(function (rec, i) {
      var error = rec.status === 'error';
      var cell = wall.appendChild(el('figure', { className: 'pick-cell' + (error ? ' is-error' : '') }, [
        rec.url ? el('img', { src: rec.url, alt: '第 ' + (i + 1) + ' 張相片' }) : el('div', { className: 'pick-wait', 'aria-hidden': 'true' }),
        error ? el('figcaption', { text: rec.error }) : rec.status === 'pending' ? el('figcaption', { text: '處理中…' }) : null,
        error ? el('button', { type: 'button', className: 'btn btn--secondary btn--small', 'data-retry': rec.id, text: '重試' }) : null,
        el('button', { type: 'button', className: 'pick-del i-x', 'data-del': rec.id, 'aria-label': '刪除第 ' + (i + 1) + ' 張相片', title: '刪除' })
      ]));
      if (!popped[rec.id] && M) M.go(cell, [{ opacity: 0, transform: 'scale(.8)' }, { opacity: 1, transform: 'none' }], { duration: M.T.base, delay: 50 * fresh++, easing: M.E.pop }); // 新選的相片一張張彈進格子
      popped[rec.id] = true;
    });
    var blank = !records.length && !sound;
    if (blank) {
      // 什麼都還沒有：取景框裡兩顆一樣大的主鍵——聽與拍（聆聽與拍照都是紀錄的一種），下面各一個「錄音檔」「相簿」。
      wall.appendChild(el('div', { className: 'pick-act' }, [
        el('button', { type: 'button', className: 'pick-add pick-main', 'data-listen': '', 'aria-label': '聽：辨識是什麼生物的聲音' }, [el('span', { className: 'pick-ic' }, [icon('listen')]), el('span', { text: '聽' })]),
        el('button', { type: 'button', className: 'pick-link', 'data-pick': 'audio', text: '錄音檔' })]));
      wall.appendChild(el('div', { className: 'pick-act' }, [
        el('button', { type: 'button', className: 'pick-add pick-main', 'data-pick': 'camera', 'aria-label': '拍照' }, [el('span', { className: 'pick-ic' }, [icon('camera')]), el('span', { text: '拍' })]),
        el('button', { type: 'button', className: 'pick-link', 'data-pick': 'library', text: '相簿' })]));
    } else if (records.length < MAX) {
      wall.appendChild(el('button', { type: 'button', className: 'pick-add', 'data-pick': 'camera' }, [el('span', { className: 'pick-ic' }, [icon('camera')]), el('span', { text: '拍照' })]));
      wall.appendChild(el('button', { type: 'button', className: 'pick-add', 'data-pick': 'library' }, [el('span', { className: 'pick-ic' }, [icon('image')]), el('span', { text: '從相簿選' })]));
    }
    wall.classList.toggle('is-empty', blank);
    $('soundAdd').hidden = Boolean(sound) || !records.length || !window.RiverEyeListen;
    $('g-count').textContent = records.length ? '已選 ' + records.length + '／' + MAX + ' 張' : '';
    $('talkGo').disabled = submitting;
    $('reportFormSec').hidden = blank && !hasText(); // 刪光相片與聲音但已填內容時，表單仍要看得到
    var resume = $('resumeReport');
    if (resume) resume.hidden = !records.length && !sound && !hasText() && !offered;
    wall.querySelectorAll('button').forEach(function (b) { b.disabled = submitting; });
    syncSubmit();
    talkDraw();
  }

  function blocker() {
    if (!records.length && !sound) return '先聽一段聲音或拍張相片';
    if (records.some(function (r) { return r.status === 'pending'; })) return '相片處理中…';
    if (records.some(function (r) { return r.status === 'error'; })) return '有相片無法處理，請重試或刪除';
    return Kit.spread(ready().map(function (r) { return r.meta; }));
  }

  function syncSubmit() {
    var problem = blocker();
    $('repSubmit').disabled = submitting || Boolean(problem);
    $('repSubmit').textContent = submitting ? '送出中…' : '送出紀錄';
    busy($('repSubmit'), submitting);
    $('submitHint').textContent = submitting ? '' : problem;
  }

  /* Android 的 Chrome 沒有媒體位置權限，從相簿選取的相片 GPS 會被系統清零（實機驗證，換哪種挑選器都一樣）。
   * 這正是引導安裝聽見河唱 Android App（android/，UA 含 RiverEyeApp/）的時機：App 自己讀原檔。
   * 網頁另一條保住途徑：在 Files by Google 選相片 → 分享 → 已安裝的聽見河唱（manifest share_target）。 */
  var IN_APP = /RiverEyeApp\//.test(navigator.userAgent);
  function stripped() {
    return /Android/i.test(navigator.userAgent) && ready().some(function (r) { return r.meta && r.meta.gpsHidden; });
  }
  /* 已安裝 App 就改開 App 的回報頁：另開視窗（target）才不會觸發「要離開網站嗎？」，這頁也留著。 */
  function strippedHint() {
    if (IN_APP) return ['讀不到相片位置：請到「設定 › 應用程式 › 聽見河唱 › 權限」允許「相片和影片」後重選。'];
    var open = window.RiverEyeApp && RiverEyeApp.appLink('/report');
    var link = open ? el('a', { href: open, target: '_blank', text: '改用 App' })
      : el('a', { href: '/rivereye.apk', download: '聽見河唱.apk', text: '安裝 App' });
    return ['瀏覽器移除了相片位置，', link, '可保留。'];
  }

  /* 相片的拍攝資訊自動帶入未手改的欄位，相片沒有給的用錄音當下的定位與時間（聆聽或錄音檔）；
   * 最後一個帶資訊的相片或錄音刪除時，自動值一併清除。 */
  function autofill() {
    var s = Kit.summary(ready().map(function (r) { return r.meta; }));
    var heard = false;
    if (s.lat == null && sound && sound.at) { s.lat = sound.at.lat; s.lon = sound.at.lon; heard = true; }
    if (!s.taken && sound && sound.takenAt) s.taken = sound.takenAt;
    var taken = $('r-taken'), coord = $('r-coord');
    var tv = s.taken ? localInput(s.taken) : '';
    var cv = s.lat != null ? s.lat.toFixed(6) + ', ' + s.lon.toFixed(6) : '';
    var changed = false;
    if (!taken.dataset.touched && taken.value !== tv) { taken.value = tv; changed = true; }
    if (!coord.dataset.touched && coord.value !== cv) {
      coord.value = cv;
      changed = true;
      River.coordChanged();
    }
    if (!coord.dataset.touched) {
      var acc = ready().map(function (r) { return r.meta && r.meta.acc; }).filter(Boolean);
      var hint = $('coordHint');
      if (ready().length && !cv && stripped()) hint.replaceChildren.apply(hint, strippedHint());
      else hint.textContent = heard ? (sound.at.acc ? '錄音當下的定位，誤差約 ' + sound.at.acc + ' 公尺' : '')
        : !ready().length ? ''
        : !cv ? '相片沒有位置'
        : acc.length ? '拍照當下的定位，誤差約 ' + Math.max.apply(null, acc) + ' 公尺' : '';
    }
    if (changed) saveFormSoon();
  }

  function update() {
    render();
    autofill();
    nearSoon();
  }

  /* ---------- 相片 ---------- */
  /* from：camera（拍照鈕）／library（從相簿選）／share（分享進來）。 */
  function add(files, from) {
    if (!files.length) return;
    if (window.RiverEyeApp) RiverEyeApp.show('report', { push: true });
    if (submitting) { say('gateMsg', '送出中，請稍候', false); return; }
    var room = MAX - records.length;
    say('gateMsg', files.length > room ? '一則最多十張，有 ' + (files.length - room) + ' 張未加入' : '', false);
    var now = Math.floor(Date.now() / 1000);
    files.slice(0, Math.max(0, room)).forEach(function (file) {
      var rec = { id: Box.uid(), source: file, camera: from === 'camera', lone: from === 'library' && files.length === 1, at: now, status: 'pending' };
      records.push(rec);
      queue = queue.then(function () { return prepare(rec); });
    });
    edited();
    update();
  }

  /* 拍照當下的裝置位置；誤差超過 300 公尺（同一則相片的距離上限）不採用。一分鐘內的定位直接重用，
   * 連拍只問一次。允許之後 15 秒拿不到、或一分鐘沒人回答權限詢問就算了（perm.js），相片不會一直卡在處理中。 */
  function devicePosition() {
    if (!window.RiverEyePerm) return Promise.resolve(null);
    return RiverEyePerm.where({ timeout: 15000, cap: 60000 }).then(function (pos) {
      var c = pos.coords;
      return c.accuracy <= 300 ? { lat: Math.round(c.latitude * 1e6) / 1e6, lon: Math.round(c.longitude * 1e6) / 1e6, acc: Math.max(1, Math.round(c.accuracy)) } : null;
    }, function () { return null; });
  }

  async function prepare(rec) {
    if (records.indexOf(rec) < 0) return;
    try {
      var out = await Kit.prepare(rec.source);
      if (records.indexOf(rec) < 0) return;
      var twin = out.hash && records.find(function (r) { return r !== rec && r.status === 'ready' && r.hash === out.hash; });
      if (twin) throw new Error('與「' + (twin.source.name || '另一張相片') + '」是同一張相片');
      var meta = Object.assign({}, out.meta);
      // 剛拍、沒有 EXIF 時間或位置（iOS 拍照不給 EXIF）：以拍攝當下為準——時間取檔案建立時間，
      // 位置取此刻的裝置定位。剛拍＝檔案時間在 20 秒內，且來自拍照鈕；或是「從相簿選」只選一張、
      // 完全沒有 EXIF 時間與 GPS 欄位——iOS 的相簿選單也有「拍照」，網頁無法移除也無法得知選了哪個。
      // 桌機的相機鈕其實是選舊檔，檔案時間不在剛剛就都不填。
      var made = Math.floor((rec.source.lastModified || 0) / 1000);
      var fresh = made && Math.abs(made - rec.at) <= 20 &&
        (rec.camera || (rec.lone && !meta.takenAt && meta.lat == null && !meta.gpsHidden));
      if (fresh && !meta.takenAt) meta.takenAt = made;
      if (fresh && meta.lat == null) {
        var here = await devicePosition();
        if (records.indexOf(rec) < 0) return;
        if (here) Object.assign(meta, here);
      }
      Object.assign(rec, { file: out.file, thumb: out.thumb, meta: meta, hash: out.hash, status: 'ready', error: '' });
      rec.url = URL.createObjectURL(out.thumb || out.file);
      persist(rec);
    } catch (e) {
      if (records.indexOf(rec) < 0) return;
      rec.status = 'error';
      rec.error = (e && e.message) || '無法處理這張相片';
    }
    update();
  }

  function persist(rec) {
    if (!persisting || restoring) return;
    saving = saving.then(function () {
      if (records.indexOf(rec) < 0 || !persisting) return;
      return Box.draft.addPhoto(tab, rec).then(function (key) {
        if (key == null) { unprotected(); return; } // 草稿屬於其他開著的分頁
        if (records.indexOf(rec) < 0) return Box.draft.removePhoto(tab, key);
        rec.key = key;
      });
    }).catch(noop);
  }

  function remove(rec) {
    if (submitting || records.indexOf(rec) < 0) return;
    records = records.filter(function (r) { return r !== rec; });
    if (rec.url) URL.revokeObjectURL(rec.url);
    if (rec.key != null) Box.draft.removePhoto(tab, rec.key).catch(noop);
    edited();
    update();
    if (!records.length && !sound && !hasText()) discardDraft(false);
  }

  /* 等進行中的相片入庫完成再捨棄，草稿不會殘留半套。force：送出成功或使用者清空，一定刪；
   * 否則（內容剛被刪光）輪到執行時本頁若又有內容就不刪。只會刪本分頁自己的草稿。 */
  function discardDraft(force) {
    return saving = saving.then(function () {
      if (!force && (records.length || sound || hasText())) return;
      return Box.draft.discard(tab);
    }).catch(noop);
  }

  function retry(rec) {
    if (submitting || rec.status !== 'error') return;
    rec.status = 'pending';
    rec.error = '';
    queue = queue.then(function () { return prepare(rec); });
    update();
  }

  /* ---------- 草稿 ---------- */
  function formState() {
    return {
      river: $('r-river').value, location: $('r-loc').value, tags: picked.slice(), suggested: suggested.slice(), declined: declined.slice(), other_what: $('r-other').value,
      capsule: $('r-capsule').value, capsule_at: capsuleAt, aligned: aligned,
      description: $('r-desc').value, contact: carry, taken: $('r-taken').value, coord: $('r-coord').value,
      touched: { river: Boolean($('r-river').dataset.touched), taken: Boolean($('r-taken').dataset.touched), coord: Boolean($('r-coord').dataset.touched) },
      pick: River.pick(), request_id: requestID,
      listen: sound ? { result: sound.result || null, at: sound.at || null, takenAt: sound.takenAt || 0, checked: Boolean(sound.checked), start: sound.start || 0, file: sound.file || '' } : null
    };
  }

  function saveForm() {
    clearTimeout(formTimer);
    if (!persisting || restoring) return;
    if (!records.length && !sound && !hasText()) { discardDraft(false); return; } // 內容刪光：草稿也刪，重開不會再冒出來
    var state = formState();
    saving = saving.then(function () { return Box.draft.saveForm(tab, state); })
      .then(function (keys) {
        if (keys === false) { unprotected(); return; }
        // 草稿為準：相片的 key 已不在草稿裡（草稿曾被其他分頁接手或捨棄），重新存入本分頁的草稿。
        ready().forEach(function (r) {
          if (r.key != null && keys.indexOf(r.key) < 0) { r.key = null; persist(r); }
        });
        if (sound && sound.key != null && keys.audio !== sound.key) { sound.key = null; persistSound(); }
      }).catch(noop);
  }

  function saveFormSoon() {
    clearTimeout(formTimer);
    formTimer = setTimeout(saveForm, 500);
  }

  /* 內容改變：舊送件編號作廢，草稿稍後保存。 */
  function edited() {
    requestID = '';
    saveFormSoon();
  }

  /* 待傳回報的內容就是當初送出的內容：時間與座標都視為已確認，相片資訊不再覆寫（送件編號才能沿用）。 */
  function entryForm(e) {
    return {
      river: e.river, location: e.location, category: e.category, other_what: e.other_what, description: e.description, contact: e.contact,
      tags: String(e.tags || '').split(',').filter(Boolean), declined: String(e.tags_no || '').split(',').filter(Boolean),
      capsule: e.capsule, capsule_at: Number(e.capsule_at) || 0, aligned: Number(e.align_to) ? { id: Number(e.align_to), bearing: e.bearing === '' || e.bearing == null ? null : Number(e.bearing) } : null,
      taken: Number(e.taken_at) > 0 ? localInput(Number(e.taken_at)) : '',
      coord: e.photo_lat !== '' && e.photo_lon !== '' ? e.photo_lat + ', ' + e.photo_lon : '',
      touched: { river: true, taken: true, coord: true },
      pick: e.river_code ? { name: e.river, code: e.river_code, basin: e.basin, authority: e.authority } : null,
      request_id: e.request_id
    };
  }

  function apply(f) {
    [['r-river', 'river'], ['r-loc', 'location'], ['r-desc', 'description'], ['r-other', 'other_what'], ['r-capsule', 'capsule'], ['r-taken', 'taken'], ['r-coord', 'coord']]
      .forEach(function (pair) { $(pair[0]).value = f[pair[1]] || ''; });
    capsuleAt = Number(f.capsule_at) || 0;
    aligned = f.aligned || null;
    $('capWhen').hidden = !$('r-capsule').value.trim();
    nearKey = '';
    nearSoon();
    carry = f.contact || '';
    picked = (f.tags || []).slice();
    if (f.category && picked.indexOf(f.category) < 0) picked.push(f.category); // 舊版的草稿或待傳：單一類別換成同名標籤
    suggested = (f.suggested || []).slice();
    declined = (f.declined || []).slice();
    suggested = suggested.concat(declined.filter(function (t) { return suggested.indexOf(t) < 0; }));
    drawTags();
    var touched = f.touched || {};
    ['taken', 'coord'].forEach(function (k) {
      if (touched[k]) $('r-' + k).dataset.touched = '1';
      else delete $('r-' + k).dataset.touched;
    });
    if (f.river) River.restore(f.pick && f.pick.name === f.river ? f.pick : null);
    else { River.reset(); River.coordChanged(); }
  }

  /* 把草稿（含相片）載入畫面；回傳無法還原的相片數。 */
  async function load(d) {
    restoring = true;
    var lost = 0;
    try {
      var rows = await Box.loadPhotos(d.photos || []);
      rows.forEach(function (row) {
        if (!row) { lost++; return; }
        var file = new File([row.bytes], row.name, { type: row.type });
        var thumb = row.thumb ? new Blob([row.thumb], { type: 'image/jpeg' }) : null;
        records.push({
          id: Box.uid(), source: file, file: file, thumb: thumb, url: URL.createObjectURL(thumb || file),
          meta: row.meta || { takenAt: 0, lat: null, lon: null }, hash: row.hash || '', key: row.key, status: 'ready'
        });
      });
      if (d.audio != null) {
        var a = (await Box.loadPhotos([d.audio]))[0];
        if (a) setSound({ blob: Box.blobOf(a), secs: (a.meta || {}).secs || 0, key: d.audio }, false);
      }
      var f = d.form || (d.entry ? entryForm(d.entry) : null);
      if (f) apply(f);
      if (sound && f && f.listen) { Object.assign(sound, f.listen); drawSound(); }
      requestID = f && f.request_id || '';
    } finally { restoring = false; }
    update();
    if (d.entry) saveForm(); // 從待傳清單載入：立即存成表單草稿
    return lost;
  }

  /* 讓使用者決定一則主人已不在（或無法確認）的草稿：在這裡接續，或捨棄。 */
  function offer(d) {
    offered = d;
    var when = new Date(d.ts || Date.now());
    var what = [(d.photos || []).length ? (d.photos || []).length + ' 張相片' : '', d.audio != null ? '一段聲音' : ''].filter(Boolean).join('、');
    $('draftOfferText').textContent = '有一則未完成的紀錄（' + (what ? what + '，' : '')
      + when.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + '）';
    $('draftOffer').hidden = false;
    render();
  }

  function hideOffer() {
    offered = null;
    $('draftOffer').hidden = true;
    render();
  }

  /* 載入草稿並恢復保存；載入失敗時不讓它與之後的新相片混在一起，留給使用者重試或捨棄。 */
  async function resume(d, message) {
    try {
      var lost = await load(d);
      reprotect();
      if (lost) say('gateMsg', '有 ' + lost + ' 張相片無法還原，請重新加入', false);
      else if (message) notify(message);
    } catch (e) {
      persisting = false;
      say('gateMsg', '無法還原未完成的紀錄（' + ((e && e.message) || '裝置儲存錯誤') + '），請重新整理再試', false);
      offer(d);
    }
  }

  function empty(d) { return !(d.photos || []).length && d.audio == null && !d.form && !d.entry; }

  /* 開頁時接續草稿：主人是本分頁（重新整理），或主人分頁確定已關閉（App 被系統結束後重開）就直接接續。
   * 主人分頁還開著：只提示，不給可能誤刪對方內容的按鈕；無法確認或本頁已有內容：讓使用者決定。 */
  async function restore() {
    await tabReady;
    var d = await Box.draft.peek().catch(function () { return null; });
    if (!d || empty(d)) return;
    if (d.owner !== tab) {
      var alive = await Box.alive(d.owner);
      if (alive === true) {
        persisting = false;
        guard(BUSY);
        return;
      }
      if (alive === null || records.length || sound || hasText()) { offer(d); return; }
      d = await Box.draft.claim(tab, d).catch(function () { return null; });
      if (!d) { recheck(); return; }
    }
    await resume(d, ''); // 開頁自動接續：內容本身就是回饋，首頁另有「繼續未完成的回報」
  }

  /* ---------- 送出 ---------- */
  function fail(id, message) { var e = new Error(message); e.field = id; return e; }

  /* 必填只有聲音或相片、與位置；標籤選填（tags＝最後勾的、tags_no＝拒絕的建議）；河川空白時伺服器依位置推導，地標與說明選填。 */
  function readFields() {
    function v(id) { return $(id).value.trim(); }
    var fields = { river: v('r-river'), location: v('r-loc'), category: '', description: v('r-desc'), contact: carry };
    fields.tags = picked.slice().sort().join(',');
    fields.tags_no = declined.filter(function (t) { return picked.indexOf(t) < 0; }).sort().join(',');
    fields.other_what = $('otherField').hidden ? '' : v('r-other');
    fields.capsule = v('r-capsule');
    fields.capsule_at = fields.capsule ? String(capsuleAt || 0) : '';
    fields.align_to = aligned ? String(aligned.id) : '';
    var dir = aligned && aligned.bearing != null ? aligned.bearing : (ready().map(function (r) { return r.meta && r.meta.bearing; }).filter(function (b) { return b != null; })[0]);
    fields.bearing = dir != null ? String(dir) : '';
    if (!v('r-coord')) throw fail('r-coord', '請標出位置：按「目前位置」或「在地圖上選」');
    if (fields.river && Array.from(fields.river).length < 2) throw fail('r-river', '河川名稱至少 2 個字');
    fields.taken_at = '';
    if (v('r-taken')) {
      var sec = Math.floor(new Date(v('r-taken')).getTime() / 1000);
      if (!(sec >= 946684800 && sec <= 4102444800)) throw fail('r-taken', '時間格式不正確');
      fields.taken_at = String(sec);
    }
    fields.photo_lat = fields.photo_lon = '';
    if (v('r-coord')) {
      var parts = v('r-coord').split(/[,，;\s]+/).filter(Boolean);
      var lat = Number(parts[0]), lon = Number(parts[1]);
      if (parts.length !== 2 || !isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (!lat && !lon)) {
        throw fail('r-coord', '座標格式：緯度, 經度（例如 24.15, 120.68）');
      }
      fields.photo_lat = String(lat);
      fields.photo_lon = String(lon);
    }
    var river = River.pick();
    var bound = river && river.name === fields.river;
    fields.river_code = bound ? river.code : '';
    fields.basin = bound ? river.basin : '';
    fields.authority = bound ? river.authority : '';
    return fields;
  }

  function setSubmitting(value) {
    submitting = value;
    form.querySelectorAll('input, select, textarea, button').forEach(function (node) { node.disabled = value; });
    render();
  }

  /* 清空畫面（不動資料庫）；message 顯示在相片區上方。 */
  function clear(message, ok) {
    records.forEach(function (r) { if (r.url) URL.revokeObjectURL(r.url); });
    records = [];
    requestID = '';
    clearTimeout(formTimer);
    form.reset();
    carry = '';
    setSound(null, false);
    picked = [];
    suggested = [];
    declined = [];
    drawTags();
    aligned = null;
    capsuleAt = 0;
    nearKey = '';
    $('nearBox').hidden = true;
    $('capWhen').hidden = true;
    talkReset();
    describeHint();
    ['r-taken', 'r-coord', 'r-river'].forEach(function (id) { delete $(id).dataset.touched; });
    River.reset();
    $('coordHint').textContent = '';
    say('repMsg', '');
    say('gateMsg', message, ok);
    update();
    window.scrollTo(0, 0);
  }

  async function stash(fields, auth, reason) {
    await saving; // 進行中的草稿相片入庫先完成，相片列才不會兩邊都沒人擁有
    var photos = ready();
    var bytes = photos.reduce(function (sum, r) { return sum + r.file.size; }, 0);
    if (!(await Box.room(bytes))) throw new Error('手機儲存空間不足，無法暫存（' + reason + '）');
    // 每張都帶完整相片：草稿若已被別的分頁接手，outbox.js 會改寫新列，不沿用別人的。
    await Box.stash(tab, fields, photos, { user_id: auth && auth.token ? auth.id : null, token: auth && auth.token || '',
      audio: sound ? { blob: sound.blob, secs: sound.secs, key: sound.key } : null });
    clear(STASHED, true);
    recheck(); // 畫面清空了：重新確認草稿歸屬，保存狀態與提示一致
    Box.keep();
  }

  function cheer(f) { // 送出或暫存成功；在這裡記錄過，時光點附近的提醒這半天就不問這裡
    buzz('ok');
    if (window.RiverEyeMascot) RiverEyeMascot.cheer(true);
    if (window.RiverEyeTime && f.photo_lat) RiverEyeTime.been(+f.photo_lat, +f.photo_lon);
  }
  /* 送出：表單的送出鈕與「說給河聽」共用。回 { ok, msg }（ok＝已送出或已暫存在手機）。 */
  async function submit(event) {
    if (event) event.preventDefault();
    if (submitting) return { msg: '送出中…' };
    var problem = blocker();
    if (problem) { say('repMsg', problem, false); return { msg: problem }; }
    var fields;
    try { fields = readFields(); }
    catch (e) {
      say('repMsg', e.message, false);
      var bad = e.field && $(e.field);
      if (bad && !sheet.open) (bad.querySelector('input') || bad).focus();
      return { msg: e.message };
    }
    var auth = window.RiverEyeAuth ? RiverEyeAuth.read() : null;
    fields.request_id = requestID || (requestID = Box.uid());
    saveForm();
    setSubmitting(true);
    try {
      if (navigator.onLine === false) { await stash(fields, auth, '目前離線'); cheer(fields); return { ok: true, msg: STASHED }; }
      say('repMsg', '', true);
      // 畫面上最多等 3 分鐘；網路太慢就改存裝置，由背景補送（較長期限）接手，不讓畫面長時間卡住。
      var result = await Box.send(fields, ready().map(function (r) { return { blob: r.file, name: r.file.name }; }), auth && auth.token, 180000, sound ? sound.blob : null);
      if (result.id) {
        // 匿名送出的最後一則：問問河的「我最近的回報」前提用（登入的由帳號查）
        if (!(auth && auth.token)) { try { localStorage.setItem('rivereye-last-report', JSON.stringify({ id: result.id, category: picked[0] || (sound && sound.result && (sound.result.species || [])[0] ? sound.result.species[0].zh : '') || '', river: fields.river || '', lat: +fields.photo_lat || 0, lon: +fields.photo_lon || 0 })); } catch (_) {} }
        var shot = ready()[0] ? ready()[0].file : null, heardNow = sound && sound.result ? sound.result.species || [] : [];
        discardDraft(true).then(recheck);
        var done = result.review === '通過' ? '已公開（#' + result.id + '）' : '已送出（#' + result.id + '），審查通過後公開';
        clear(done, true);
        var noiseNow = sound && sound.result && sound.result.share ? sound.result.share.engine || 0 : null;
        if (window.RiverEyeTime && fields.photo_lat) RiverEyeTime.after($('afterSent'), result.id, fields.request_id, shot, heardNow, noiseNow); // 這裡的第幾次、跟上次比
        if (window.RiverEyeCollect) RiverEyeCollect.gain({ id: result.id, heard: heardNow, share: sound && sound.result ? sound.result.share : null, sounds: sound && sound.result ? sound.result.sounds : null, at: Number(fields.taken_at) > 0 ? Number(fields.taken_at) * 1000 : Date.now() }); // 收進圖鑑的
        cheer(fields);
        return { ok: true, msg: done };
      }
      if (result.retry) { await stash(fields, auth, result.error); cheer(fields); return { ok: true, msg: STASHED }; }
      buzz('err');
      if (result.status === 401) {
        say('repMsg', '登入已失效，尚未送出。再按一次會以匿名送出，或先重新登入。', false);
        if (window.RiverEyeAuth) RiverEyeAuth.paintNav();
        return { msg: '登入已失效，尚未送出。再送一次會以匿名送出，或先重新登入。' };
      }
      say('repMsg', result.error, false);
      return { msg: result.error || '送出失敗' };
    } catch (e) {
      buzz('err');
      say('repMsg', (e && e.message) || '送出失敗', false);
      return { msg: (e && e.message) || '送出失敗' };
    } finally {
      setSubmitting(false);
    }
  }

  /* ---------- 說給河聽（assist.go）----------
   * 記錄畫面右下角的麥克風：按住說一句話（點一下改成打字），例如「幫我送出這張相片，時間是昨天下午三點，地點在永安橋，看到很多垃圾」，
   * 連同表單的狀態交給伺服器，回要改哪些欄位，talkApply 寫進表單。已有的值（相片、錄音自動帶入，或使用者自己填的）不靜默覆寫：
   * 與 AI 的值相符或接近就沿用原本的，不同的列在面板上請使用者確認（按鈕，或接著說「用相片的時間」）。
   * 送出一定由使用者確認：按「送出紀錄」，或面板上已有結果時說「送出／確定／好」——由這裡的程式比對，不交給 AI。
   * 這一輪是用說的，就把 AI 那句話念出來（RiverEyeVoice.say）。 */
  var talk = { ai: {}, pending: [], last: '', note: '', seq: 0, sent: '', mode: '', typing: false, voice: false, swallow: false };
  var sheet = $('talkSheet');
  var YES = /^((好的?|對的?|確定|送出去?|送吧|可以|沒問題|就這樣|ok)(吧|了|喔|啊|呀|囉|嘍)*)+$/i;
  var FIELD_ID = { taken: 'r-taken', at: 'r-coord', location: 'r-loc', description: 'r-desc', other_what: 'r-other', capsule: 'r-capsule' };
  var LABEL = { taken: '時間', at: '位置', location: '地標', description: '說明', other_what: '是什麼', capsule: '給未來的話', tags_off: '拿掉標籤' };
  var SRC = { photo: '相片的', sound: '錄音的', user: '你填的', ai: '' };
  function shrink(file) {
    return createImageBitmap(file).then(function (bmp) {
      var s = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * s));
      c.height = Math.max(1, Math.round(bmp.height * s));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      return new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.82); });
    }).catch(function () { return null; });
  }
  function anonID() {
    try {
      var k = localStorage.getItem('rivereye-chat-anon');
      if (!k) { k = Box.uid(); localStorage.setItem('rivereye-chat-anon', k); }
      return k;
    } catch (_) { return Box.uid(); }
  }
  function yes(t) { return YES.test(String(t).replace(/[\s，,。.！!～~、…]/g, '')); }
  function fmtTime(sec) {
    var d = new Date(sec * 1000);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function takenNow() {
    var v = $('r-taken').value, t = v ? Math.floor(new Date(v).getTime() / 1000) : 0;
    return t > 0 ? t : 0;
  }
  function meters(a, b) {
    var r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    var h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.pow(Math.sin(dLon / 2), 2);
    return 12742000 * Math.asin(Math.sqrt(h));
  }
  function ckey(c) { return c ? c.lat.toFixed(5) + ',' + c.lon.toFixed(5) : ''; }
  function norm(s) { return String(s || '').replace(/台/g, '臺').replace(/[\s\p{P}]/gu, ''); }

  /* 每一欄的值從哪裡來：相片、錄音（自動帶入）、使用者自己填的、這次對話裡 AI 填的。 */
  function srcOf(field) {
    var s = Kit.summary(ready().map(function (r) { return r.meta; }));
    if (field === 'taken') {
      var t = takenNow();
      if (!t) return '';
      if (talk.ai.taken === t) return 'ai';
      if ($('r-taken').dataset.touched) return 'user';
      return s.taken ? 'photo' : 'sound';
    }
    if (field === 'at') {
      var c = coordNow();
      if (!c) return '';
      if (talk.ai.at === ckey(c)) return 'ai';
      if ($('r-coord').dataset.touched) return 'user';
      return s.lat != null ? 'photo' : 'sound';
    }
    var v = $(FIELD_ID[field]).value.trim();
    if (!v) return '';
    return talk.ai[field] === v ? 'ai' : 'user';
  }
  function talkState() {
    var s = Kit.summary(ready().map(function (r) { return r.meta; })), from = {};
    Object.keys(FIELD_ID).forEach(function (f) { var v = srcOf(f); if (v) from[f] = v; });
    return {
      photos: ready().length, photo_taken: Boolean(s.taken), photo_at: s.lat != null,
      sound: sound ? Math.round(sound.secs || 0) : 0,
      heard: sound && sound.result ? (sound.result.species || []).slice(0, 5).map(function (x) { return { zh: x.zh || x.sci || '', tier: x.tier || '' }; }) : [],
      tags: picked.slice(), taken: takenNow(), at: Boolean(coordNow()),
      river: $('r-river').value.trim(), location: $('r-loc').value.trim(), description: $('r-desc').value.trim(),
      other_what: $('otherField').hidden ? '' : $('r-other').value.trim(), capsule: $('r-capsule').value.trim(),
      from: from, pending: talk.pending.map(function (p) { return { field: p.field, old: p.old, new: p.next }; })
    };
  }

  /* 待確認：同一欄只留最新的一項。 */
  function propose(field, old, next, apply) {
    talk.pending = talk.pending.filter(function (p) { return p.field !== field; });
    talk.pending.push({ field: field, old: old, next: next, apply: apply });
  }
  function resolve(field, useNew) {
    var p = talk.pending.filter(function (x) { return x.field === field; })[0];
    if (!p) return;
    talk.pending.splice(talk.pending.indexOf(p), 1);
    if (useNew) { p.apply(); drawTags(); edited(); update(); }
  }
  function talkDrop(field) { // 使用者自己改了那一欄：待確認的提議過時了
    var n = talk.pending.length;
    talk.pending = talk.pending.filter(function (p) { return p.field !== field; });
    if (n !== talk.pending.length) talkDraw();
  }
  function pickCapWhen(days) {
    var r = form.querySelector('input[name="cap-when"][value="' + days + '"]');
    if (r) r.checked = true;
    capsuleAt = 0;
    capsuleSync();
  }

  /* AI 的結果寫進表單：空的或這次對話裡 AI 填的直接寫；相符就沿用原本的；不同就列成待確認。 */
  async function talkApply(d, spoke) {
    var wrote = false;
    Object.keys(d.choose || {}).forEach(function (f) { resolve(f, d.choose[f] === 'new'); });
    if ((d.tags || []).length) {
      suggest(d.tags);
      if (spoke) d.tags.forEach(function (t) { if (picked.indexOf(t) < 0) setTag(t, true); }); // 自己說要加的，拒絕過也加回來
      wrote = true;
    }
    var mine = [];
    (d.tags_off || []).forEach(function (t) {
      if (picked.indexOf(t) < 0) return;
      if (suggested.indexOf(t) >= 0) { setTag(t, false); wrote = true; } // 模型或錄音建議的：直接拿掉（記成拒絕）
      else mine.push(t);
    });
    if (mine.length) propose('tags_off', mine.join('、') + '（你勾的）', '拿掉', function () { mine.forEach(function (t) { setTag(t, false); }); });
    drawTags();
    ['location', 'description', 'other_what', 'capsule'].forEach(function (f) {
      var v = d[f];
      if (v == null) return;
      var box = $(FIELD_ID[f]), cur = box.value.trim();
      if (v === cur) return;
      var set = function () {
        box.value = v;
        talk.ai[f] = v;
        if (f === 'capsule') { if (d.capsule_days) pickCapWhen(d.capsule_days); else capsuleSync(); }
      };
      if (!cur || talk.ai[f] === cur || (v && norm(v).indexOf(norm(cur)) >= 0)) { set(); wrote = true; return; } // 空的、AI 填的、只是補充
      if (v && norm(cur).indexOf(norm(v)) >= 0) return; // 相符：沿用原本的
      propose(f, cur + '（' + SRC[srcOf(f)].replace(/的$/, '') + '）', v || '清空', set);
    });
    if (d.capsule == null && d.capsule_days && $('r-capsule').value.trim()) { pickCapWhen(d.capsule_days); wrote = true; }
    if (d.taken) {
      var now = takenNow(), rg = d.taken_range || [d.taken - 1800, d.taken + 1800];
      var setT = function () { $('r-taken').value = localInput(d.taken); $('r-taken').dataset.touched = '1'; talk.ai.taken = takenNow(); };
      if (!now || talk.ai.taken === now) { setT(); wrote = true; }
      else if (now < rg[0] || now > rg[1]) propose('taken', fmtTime(now) + '（' + SRC[srcOf('taken')].replace(/的$/, '') + '）', fmtTime(d.taken), setT);
    }
    var pt = null, label = '';
    if (d.here) { // 「這裡」：裝置定位比地名準；定位不到才用說出的地點
      pt = await devicePosition();
      label = '目前位置';
      if (!pt && !d.at) talk.note = '定位不到目前的位置，可以在地圖上選';
    }
    if (!pt && d.at) {
      d.here = false;
      pt = d.at;
      label = d.at.name;
    } else if (!pt && d.place && !d.here) talk.note = '找不到「' + d.place + '」在哪裡，可以在地圖上選';
    if (pt) {
      var c = coordNow();
      var setC = function () {
        $('r-coord').value = pt.lat.toFixed(6) + ', ' + pt.lon.toFixed(6);
        $('r-coord').dataset.touched = '1';
        talk.ai.at = ckey(coordNow());
        talk.place = d.here ? '' : label;
        $('coordHint').textContent = d.here ? (pt.acc ? '目前位置，誤差約 ' + pt.acc + ' 公尺' : '') : '依你說的「' + label + '」，可以在地圖上調整';
        River.coordChanged();
      };
      if (!c || talk.ai.at === ckey(c)) { setC(); wrote = true; }
      else if (meters(c, pt) > (d.here ? 300 : 1000)) propose('at', (SRC[srcOf('at')] || '原本的') + '位置', label + (d.at && d.at.sub ? '（' + d.at.sub + '）' : ''), setC);
    }
    if (!pt && d.river && !coordNow() && !$('r-river').value.trim()) { $('r-river').value = d.river; wrote = true; }
    if (wrote) { edited(); update(); }
  }

  /* 面板：listen（按住時的即時逐字稿）、work（整理中）、result（AI 的回覆＋這則紀錄的摘要）、type（打字）。 */
  function talkOpen() {
    if (sheet.open) return;
    sheet.show(); // 不用 showModal：按住時麥克風鈕要收得到放開（inert 會吃掉）
    history.pushState(Object.assign({}, history.state || {}, { talk: 1 }), '', location.href);
  }
  function talkClose() {
    if (!sheet.open) return;
    sheet.close();
    if (history.state && history.state.talk) { talk.swallow = true; history.back(); }
  }
  function hide() { // app.js 換到別的畫面時（例如通知的「怎麼開」）：面板搬到了 body 底下，不會跟著記錄畫面藏起來
    if (sheet.open) sheet.close();
  }
  function back() { // app.js 的 popstate 先問這裡
    if (talk.swallow) { talk.swallow = false; return true; }
    if (sheet.open) { sheet.close(); return true; }
    return false;
  }
  function talkShow(mode, said) {
    talk.mode = mode;
    if (mode === 'type') talk.typing = true;
    talkOpen();
    if (said != null) $('talkSaid').textContent = said;
    $('talkSaid').classList.toggle('is-live', mode === 'listen');
    var reply = $('talkReply');
    if (mode === 'work') { reply.textContent = '整理中…'; reply.setAttribute('aria-busy', 'true'); }
    else {
      reply.removeAttribute('aria-busy');
      reply.textContent = mode === 'listen' ? '' : [talk.last, talk.note].filter(Boolean).join(' ');
    }
    $('talkType').hidden = !talk.typing;
    sheet.querySelector('[data-t="type"]').setAttribute('aria-pressed', talk.typing ? 'true' : 'false');
    talkDraw();
    if (mode === 'type') $('talkText').focus();
  }
  function talkBlock() {
    if (talk.pending.length) return '先確認' + talk.pending.map(function (p) { return LABEL[p.field]; }).join('、');
    return blocker() || (coordNow() ? '' : '還沒有位置');
  }
  function talkDraw() {
    if (!sheet.open) return;
    var rows = [];
    talk.pending.forEach(function (p) {
      rows.push(el('div', { className: 'talk-ask' }, [el('b', { text: LABEL[p.field] }),
        el('p', {}, [el('span', { text: '原本：' + p.old }), el('span', { text: '你說的：' + p.next })]),
        el('div', { className: 'talk-ask-do' }, [
          el('button', { type: 'button', className: 'btn btn--primary btn--small', 'data-t-new': p.field, text: '用你說的' }),
          el('button', { type: 'button', className: 'btn btn--secondary btn--small', 'data-t-old': p.field, text: '保留原本的' })])]));
    });
    function mark(f) { return srcOf(f) === 'ai' ? el('span', { className: 'talk-ai', title: 'AI 填的', text: '✦' }) : null; }
    function row(k, go, value, f) {
      return el('button', { type: 'button', className: 'talk-row', 'data-t-go': go }, [el('span', { className: 'talk-k', text: k }), el('span', { className: 'talk-v' }, [document.createTextNode(value), f ? mark(f) : null])]);
    }
    function miss(k, text, acts) {
      return el('div', { className: 'talk-row is-miss' }, [el('span', { className: 'talk-k', text: k }), el('span', {}, [el('span', { className: 'talk-v', text: text }), el('div', { className: 'talk-acts' }, acts)])]);
    }
    function act(attrs, text) { return el('button', Object.assign({ type: 'button', className: 'btn btn--secondary btn--small', text: text }, attrs)); }
    var media = [ready().length ? ready().length + ' 張相片' : '', sound ? '一段 ' + Math.max(1, Math.round(sound.secs || 0)) + ' 秒的聲音' : ''].filter(Boolean).join('・');
    rows.push(media ? row('相片聲音', 'g-wall', media) : miss('相片聲音', '還沒有相片或聲音', [act({ 'data-pick': 'camera' }, '拍照'), act({ 'data-pick': 'library' }, '相簿'), act({ 'data-listen': '' }, '聽')]));
    rows.push(el('button', { type: 'button', className: 'talk-row', 'data-t-go': 'r-tags' }, [el('span', { className: 'talk-k', text: '標籤' }),
      el('span', { className: 'talk-v' }, picked.length ? picked.map(function (t, i) { return el('span', {}, [document.createTextNode((i ? '、' : '') + t), suggested.indexOf(t) >= 0 ? el('span', { className: 'talk-ai', text: '✦' }) : null]); }) : [document.createTextNode('沒有')])]));
    var t = takenNow();
    rows.push(row('時間', 'r-taken', t ? fmtTime(t) : '沒有', 'taken'));
    var c = coordNow(), river = $('r-river').value.trim();
    if (c) {
      var src = srcOf('at');
      rows.push(row('位置', 'r-coord', (src === 'ai' ? talk.place || '目前位置' : SRC[src] + '位置') + (river ? '・' + river : ''), 'at'));
    } else rows.push(miss('位置', '還沒有位置', [act({ 'data-t-do': 'here' }, '目前位置'), act({ 'data-t-do': 'map' }, '在地圖上選')]));
    [['地標', 'location'], ['說明', 'description'], ['是什麼', 'other_what'], ['給未來的話', 'capsule']].forEach(function (x) {
      var v = $(FIELD_ID[x[1]]).value.trim();
      if (v && !(x[1] === 'other_what' && $('otherField').hidden)) rows.push(row(x[0], FIELD_ID[x[1]], v, x[1]));
    });
    $('talkSum').replaceChildren.apply($('talkSum'), talk.mode === 'listen' && !talk.last ? [] : rows);
    var why = submitting ? '' : talkBlock();
    $('talkSend').disabled = submitting || Boolean(why) || talk.mode === 'work';
    busy($('talkSend'), submitting);
    $('talkWhy').textContent = why;
  }
  function talkSay(text, voice) {
    var V = window.RiverEyeVoice;
    if (!voice || !text || !V || !V.say.ok()) return;
    V.say.start();
    V.say.feed(text);
    V.say.end();
  }
  function talkReset() {
    talk.seq++; // 進行中的整理作廢
    talk.ai = {};
    talk.pending = [];
    talk.last = talk.note = talk.sent = talk.place = '';
  }

  /* 一句話進來：面板上已有結果、這句又是「送出／確定／好」就送出；其他交給伺服器。 */
  function talkHeard(text, voice) {
    talk.voice = voice;
    $('talkSaid').textContent = text;
    if (talk.last && text && yes(text)) { talkConfirm(voice); return; }
    talkAsk(text, voice);
  }
  async function talkAsk(text, voice) {
    if (submitting) return;
    var mine = ++talk.seq;
    talk.note = '';
    talkShow('work', text);
    try {
      var data = new FormData();
      data.append('text', text);
      data.append('state', JSON.stringify(talkState()));
      data.append('last', talk.last);
      var near = coordNow() || (sound && sound.at) || null;
      if (near) { data.append('lat', String(near.lat)); data.append('lon', String(near.lon)); }
      var ids = ready().slice(0, 4).map(function (r) { return r.id; }).join(',');
      if (ids !== talk.sent) { // 相片換過才再送：之後的修正不必重看相片
        for (var rec of ready().slice(0, 4)) {
          var small = await shrink(rec.file);
          if (small) data.append('photo', small, 'photo.jpg');
        }
      }
      var h = window.RiverEyeAuth ? RiverEyeAuth.headers({}) : {};
      h['X-Chat-Anon'] = anonID();
      var res = await fetch('/api/reports/assist', { method: 'POST', body: data, headers: h, cache: 'no-store' });
      var d = await res.json().catch(function () { return {}; });
      if (mine !== talk.seq) return;
      if (!res.ok) throw new Error(d.error || 'AI 暫時沒有回應，請再試一次');
      talk.sent = ids;
      talk.last = d.reply || '';
      await talkApply(d, Boolean(text));
      if (mine !== talk.seq) return;
      talkShow('result');
      talkSay([talk.last, talk.note].filter(Boolean).join(' '), voice);
      buzz('ok');
    } catch (e) {
      if (mine !== talk.seq) return;
      talk.note = (e && e.message) || 'AI 暫時沒有回應';
      talkShow('result');
      talkSay(talk.note, voice);
      buzz('err');
    }
  }
  /* 送出（按鈕或說「送出」）：還有待確認或缺東西就說出缺什麼，不送。 */
  async function talkConfirm(voice) {
    if (submitting) return;
    var why = talkBlock();
    if (why) {
      var p = talk.pending[0];
      talk.note = p ? LABEL[p.field] + '要用原本的' + p.old.replace(/（.*）$/, '') + '，還是你說的' + p.next + '？' : why;
      talkShow('result');
      talkSay(talk.note, voice);
      return;
    }
    if (window.RiverEyeVoice) RiverEyeVoice.say.unlock();
    $('talkReply').textContent = '送出中…';
    var out = await submit(); // 送出成功時 clear() 已經把對話重設；失敗就留著，還能接著說「送出」再試
    talk.note = out.msg || '';
    talkShow('result');
    talkSay(talk.note, voice);
    if (out.ok) setTimeout(function () { if (!submitting && !records.length && !sound) talkClose(); }, 1800);
  }
  function talkBind(button) {
    RiverEyeVoice.bind(button, {
      start: function () { talk.seq++; talkShow('listen', ''); },
      text: function (t) { $('talkSaid').textContent = t; },
      end: function (t, held) {
        t = t.trim();
        if (t) { talkHeard(t, true); return; }
        if (held > 700) { talk.note = '沒聽到，按住再說一次'; talkShow('result'); return; } // 按住了卻沒聽到：不切到打字（鍵盤會蓋住麥克風）
        talkShow(talk.last ? 'result' : 'type'); // 點一下（沒說話）：打字
      },
      fail: function (msg, kind) { talk.note = msg; talkShow(kind ? 'result' : 'type'); } // 權限的問題不切到打字：鍵盤會蓋住「設定」
    });
  }
  function talkBoot() {
    document.body.appendChild(sheet); // 移出 main：main 進場動畫的堆疊層會把它壓在頂列、分頁列與安裝提示下面
    sheet.addEventListener('close', function () { if (window.RiverEyeVoice) RiverEyeVoice.say.stop(); });
    sheet.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); talkClose(); } });
    var downOut = false; // 按下也在面板外面才算點到外面：按麥克風打開面板後、放開時接著的 click 會落在遮罩上
    sheet.addEventListener('pointerdown', function (e) { downOut = e.target === sheet; });
    sheet.addEventListener('click', function (e) {
      if (e.target === sheet) { if (downOut) talkClose(); downOut = false; return; } // 點到面板外面
      var b = e.target.closest('[data-t], [data-t-new], [data-t-old], [data-t-go], [data-t-do]');
      if (!b) return;
      if (b.hasAttribute('data-t-new') || b.hasAttribute('data-t-old')) {
        resolve(b.getAttribute('data-t-new') || b.getAttribute('data-t-old'), b.hasAttribute('data-t-new'));
        talkDraw();
        return;
      }
      var go = b.getAttribute('data-t-go');
      if (go) {
        talkClose();
        setTimeout(function () { var x = $(go); if (x) { x.scrollIntoView({ block: 'center' }); if (x.focus && /^(INPUT|TEXTAREA)$/.test(x.tagName)) x.focus({ preventScroll: true }); } }, 60);
        return;
      }
      var t = b.getAttribute('data-t') || b.getAttribute('data-t-do');
      if (t === 'close') talkClose();
      else if (t === 'type') { talk.typing = !talk.typing; talkShow(talk.typing ? 'type' : 'result'); }
      else if (t === 'send') talkConfirm(false);
      else if (t === 'here') $('useHere').click();
      else if (t === 'map') $('pickOnMap').click();
    });
    $('talkType').addEventListener('submit', function (e) {
      e.preventDefault();
      var t = $('talkText').value.trim();
      if (!t && !ready().length) { $('talkText').focus(); return; }
      $('talkText').value = '';
      talkHeard(t, false);
    });
    $('talkText').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('talkType').requestSubmit(); }
    });
    var typeOnly = function () { $('talkMic').hidden = true; $('talkGo').addEventListener('click', function () { if (!submitting) talkShow('type'); }); };
    if (!window.RiverEyeVoice) { typeOnly(); return; }
    RiverEyeVoice.can().then(function (on) {
      if (!on) { typeOnly(); return; }
      talkBind($('talkGo'));
      talkBind($('talkMic'));
    });
  }

  /* ---------- 待傳清單 ---------- */
  async function renderPending() {
    var items = await Box.list().catch(function () { return null; });
    if (!items) return;
    $('pendingReports').hidden = !items.length;
    if (!items.length && $('gateMsg').textContent === STASHED) say('gateMsg', ''); // 已補送完：暫存提示過時了
    $('pendingList').replaceChildren.apply($('pendingList'), items.map(function (item) {
      var note = item.sending ? '送出中…' : item.error || '等待連線';
      return el('article', { className: 'pending-item' + (item.state === 'blocked' ? ' is-blocked' : '') }, [
        el('b', { text: [item.tags || item.category, item.river, item.location].filter(Boolean).join('・') || '未填寫的紀錄' }),
        el('p', { text: note }),
        el('small', { text: [item.count ? item.count + ' 張相片' : '', item.audio ? '一段聲音' : ''].filter(Boolean).join('、') + '・' + new Date(item.ts).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }),
        el('div', { className: 'actions' }, [
          el('button', { type: 'button', className: 'btn btn--secondary btn--small', 'data-act': 'edit', 'data-key': item.key, text: '編輯' }),
          item.state === 'blocked' ? el('button', { type: 'button', className: 'btn btn--secondary btn--small', 'data-act': 'retry', 'data-key': item.key, text: '重送' }) : null,
          el('button', { type: 'button', className: 'btn--link btn--danger', 'data-act': 'remove', 'data-key': item.key, text: '刪除' })
        ])
      ]);
    }));
  }

  /* ---------- 已送出（outbox.js 的 sent）：這台裝置送出的最近 20 則（裝置記得 200 則，圖鑑用），可以撤銷——審查中的＝取消送審。
   * 匿名送的只有這台記得送件編號，所以只能在這裡撤銷；剛送出的十分鐘內預設打開（送錯帳號、選錯相片時馬上找得到）。 */
  function renderSent() {
    var list = Box.sent ? Box.sent.list().slice(0, 20) : [];
    var box = $('sentReports');
    box.hidden = !list.length;
    if (!list.length) return;
    $('sentCount').textContent = list.length;
    if (Date.now() - (list[0].at || 0) < 10 * 60 * 1000) box.open = true;
    $('sentList').replaceChildren.apply($('sentList'), list.map(function (x) {
      return el('div', { className: 'sent-item' }, [
        el('span', { className: 'sent-main' }, [
          el('b', { text: x.what || '紀錄' }),
          el('small', { text: '#' + x.id + '・' + new Date(x.at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) })
        ]),
        el('button', { type: 'button', className: 'btn--link btn--danger', 'data-withdraw': String(x.id), text: '撤銷' })
      ]);
    }));
  }
  async function withdraw(button) {
    var id = Number(button.getAttribute('data-withdraw'));
    if (button.disabled || !window.confirm('撤銷第 ' + id + ' 則？相片與錄音會一起刪掉，不能復原。')) return;
    button.disabled = true;
    busy(button, true);
    try {
      var r = await Box.sent.withdraw(id);
      if (r.ok || r.gone) { say('sentMsg', ''); notify(r.ok ? '已撤銷第 ' + id + ' 則' : '第 ' + id + ' 則已經不在了'); return; }
      say('sentMsg', r.error, false);
    } catch (_) { say('sentMsg', '連不上網路，請稍後再撤銷', false); }
    button.disabled = false;
    busy(button, false);
  }

  async function pendingAction(act, key) {
    try {
      if (act === 'edit') {
        if (submitting || records.length || sound || hasText()) throw new Error('請先送出或清空目前的紀錄');
        await saving;
        var d = await Box.toDraft(tab, key);
        say('pendingMsg', '');
        await resume(d, '已載入，確認後送出');
        $('reportFormSec').scrollIntoView({ block: 'start' });
      } else if (act === 'retry') {
        await Box.retry(key, window.RiverEyeAuth ? RiverEyeAuth.read() : null);
        say('pendingMsg', '重送中…', true);
        var sent = await Box.flush();
        say('pendingMsg', sent ? '已送出 ' + sent + ' 則' : '還沒送出，請看上方原因', Boolean(sent));
      } else if (act === 'remove') {
        if (!window.confirm('刪除這則待傳紀錄？無法復原。')) return;
        await Box.remove(key);
        say('pendingMsg', '');
        notify('已刪除');
      }
    } catch (e) { say('pendingMsg', (e && e.message) || '操作失敗，請重試', false); }
  }

  /* ---------- 事件 ---------- */
  function who(u) {
    var box = $('reportWho');
    if (u === undefined) {
      var s = window.RiverEyeAuth ? RiverEyeAuth.read() : null;
      u = s && s.token ? { username: s.username || '已登入帳號', unverified: true } : null;
    }
    box.replaceChildren();
    if (u) box.textContent = '以「' + u.username + '」記錄' + (u.unverified ? '（登入狀態待確認）' : '');
    else box.append('匿名記錄　', el('a', { href: '/login?next=/report', text: '登入' }));
  }

  /* 從其他 App 分享進來的相片與錄音（sw.js 暫存；Android App 是 shared=app，以一次性的鑰匙向 App 取）：
   * 交給相片牆或聆聽後清掉暫存，網址還原成 /report。 */
  async function takeShared() {
    var q = new URLSearchParams(location.search), flag = q.get('shared'), files = [];
    if (flag !== '0' && flag !== '1' && flag !== 'app') return;
    history.replaceState(history.state, '', '/report' + location.hash);
    var none = function () { say('gateMsg', '沒有收到分享的檔案，請再分享一次', false); };
    if (flag === 'app') {
      var got = await fetch('/__app/shared?k=' + encodeURIComponent(q.get('k') || ''), { cache: 'no-store' }).catch(function () { return null; });
      if (!got || !got.ok) { none(); return; }
      var data = await got.blob();
      files.push(new File([data], decodeURIComponent(got.headers.get('X-Name') || 'shared-audio'), { type: data.type }));
    } else {
      if (flag === '0' || !window.caches) { none(); return; }
      var cache = await caches.open('rivereye-share');
      for (var key of await cache.keys()) {
        var res = await cache.match(key);
        if (!res) continue;
        var blob = await res.blob();
        files.push(new File([blob], decodeURIComponent(res.headers.get('X-Name') || 'photo.jpg'), { type: blob.type }));
      }
      await caches.delete('rivereye-share');
    }
    var audio = files.filter(function (f) { return /^audio\//.test(f.type) || /\.(m4a|mp3|wav|aac|ogg|opus|flac|amr|3gp)$/i.test(f.name); });
    if (audio.length) audioFile(audio[0]);
    files = files.filter(function (f) { return audio.indexOf(f) < 0; });
    if (files.length) add(files, 'share');
  }

  function boot() {
    drawTags();
    drawSound();
    $('r-tags').addEventListener('change', function (event) {
      var box = event.target;
      if (!box || box.type !== 'checkbox') return;
      setTag(box.value, box.checked);
      drawTags();
      var chip = box.checked && M && $('r-tags').querySelector('input[value="' + CSS.escape(box.value) + '"] + span');
      if (chip) M.go(chip, [{ transform: 'scale(.86)' }, { transform: 'none' }], { duration: M.T.base, easing: M.E.pop }); // 勾到的那一顆回彈
      edited();
      update();
    });
    $('nearBox').addEventListener('click', function (event) {
      var b = event.target.closest('[data-near]');
      if (b && b.__item) alignWith(b.__item);
    });
    $('r-capsule').addEventListener('input', capsuleSync);
    $('capWhen').addEventListener('change', function () { capsuleWhen(); edited(); });
    $('r-coord').addEventListener('input', nearSoon);
    ['pickCamera', 'pickLibrary'].forEach(function (id) {
      var input = $(id);
      input.addEventListener('change', function () {
        var files = Array.from(input.files || []);
        input.value = ''; // 同一張相片可再選一次
        add(files, id === 'pickCamera' ? 'camera' : 'library');
      });
    });
    $('pickAudio').addEventListener('change', function () {
      var file = ($('pickAudio').files || [])[0];
      $('pickAudio').value = '';
      audioFile(file);
    });
    // 聽、拍照、相簿、錄音檔的按鈕可在首頁或記錄畫面任何位置；按下即在使用者手勢內開啟（麥克風與選擇器都要手勢）。
    var PICK = { camera: 'pickCamera', library: 'pickLibrary', audio: 'pickAudio' };
    document.addEventListener('click', function (event) {
      if (!event.target.closest || submitting) return;
      if (event.target.closest('[data-listen]')) { listenNow(); return; }
      var target = event.target.closest('[data-pick]');
      if (target && PICK[target.getAttribute('data-pick')]) $(PICK[target.getAttribute('data-pick')]).click();
    });
    $('g-wall').addEventListener('click', function (event) {
      var del = event.target.closest('[data-del]'), again = event.target.closest('[data-retry]');
      var id = del ? del.getAttribute('data-del') : again ? again.getAttribute('data-retry') : '';
      var rec = records.find(function (r) { return r.id === id; });
      if (rec && del) remove(rec);
      else if (rec) retry(rec);
    });
    ['r-taken', 'r-coord'].forEach(function (id) {
      $(id).addEventListener('input', function () { $(id).dataset.touched = '1'; if (id === 'r-coord') $('coordHint').textContent = ''; });
    });
    form.addEventListener('input', edited);
    form.addEventListener('submit', submit);
    River.onChange = edited;
    $('useHere').addEventListener('click', function () {
      var button = this;
      if (!navigator.geolocation || !window.RiverEyePerm) { $('coordHint').textContent = '這個瀏覽器無法定位'; return; }
      button.disabled = true;
      busy(button, true);
      $('coordHint').textContent = '定位中…';
      RiverEyePerm.where({ timeout: 20000 }).then(function (pos) {
        button.disabled = submitting;
        busy(button, false);
        buzz('ok');
        var c = pos.coords;
        $('r-coord').value = c.latitude.toFixed(6) + ', ' + c.longitude.toFixed(6);
        $('r-coord').dataset.touched = '1';
        $('coordHint').textContent = '誤差約 ' + Math.round(c.accuracy) + ' 公尺';
        River.coordChanged();
        talkDrop('at');
        edited();
        talkDraw();
      }, function (err) {
        button.disabled = submitting;
        busy(button, false);
        buzz('err');
        $('coordHint').textContent = err.code === 1 ? RiverEyePerm.denied('geo')
          : err.code === 3 ? '定位逾時，請到空曠處再試' : '暫時無法定位';
      });
    });
    /* 在地圖上選：從目前的座標（沒有就從地圖畫面上次的視野）開始，選好的點視同手動輸入。 */
    $('pickOnMap').addEventListener('click', function () {
      if (!window.RiverEyeMap) return;
      var parts = $('r-coord').value.split(/[,，;\s]+/).filter(Boolean).map(Number);
      var at = parts.length === 2 && parts.every(isFinite) ? { lat: parts[0], lon: parts[1] } : null;
      RiverEyeMap.pick(at).then(function (point) {
        if (!point) return;
        $('r-coord').value = point.lat.toFixed(6) + ', ' + point.lon.toFixed(6);
        $('r-coord').dataset.touched = '1';
        $('coordHint').textContent = '';
        River.coordChanged();
        talkDrop('at');
        edited();
        talkDraw();
      });
    });
    // 說給河聽：右下角的麥克風與面板；使用者自己改了某一欄，那一欄待確認的提議就作廢
    talkBoot();
    form.addEventListener('input', function (event) {
      var f = Object.keys(FIELD_ID).filter(function (k) { return FIELD_ID[k] === event.target.id; })[0];
      if (f) talkDrop(f);
    });
    // 問問河的回報草稿「在表單裡編輯」：相片與欄位帶進來（視同手動輸入）；表單已有內容時先問要不要取代。
    document.addEventListener('rivereye:report-fill', function (event) {
      var d = event.detail || {};
      if (submitting) return;
      if (dirty()) {
        if (!window.confirm('記錄的表單已經有內容，要改成問問河整理的這一份嗎？')) return;
        discardDraft(true).then(recheck);
        clear('', true);
      }
      if (d.files && d.files.length) add(d.files, 'chat');
      (d.tags || (d.category ? [d.category] : [])).forEach(function (t) { setTag(t, true); }); // 使用者在確認卡上看過：當成自己勾的
      drawTags();
      if (d.lat != null && d.lon != null) {
        $('r-coord').value = Number(d.lat).toFixed(6) + ', ' + Number(d.lon).toFixed(6);
        $('r-coord').dataset.touched = '1';
        River.coordChanged();
      }
      if (d.taken) { $('r-taken').value = localInput(Number(d.taken)); $('r-taken').dataset.touched = '1'; }
      if (d.location) $('r-loc').value = d.location;
      if (d.description) $('r-desc').value = d.description;
      edited();
      update();
    });
    // 地圖卡片的「從這裡回報」、時光的「記錄這裡」：座標視同手動輸入，之後選的相片帶的拍攝位置不會覆蓋它（記在同一個地方）。
    document.addEventListener('rivereye:report-at', function (event) {
      if (submitting) return;
      $('r-coord').value = event.detail.lat.toFixed(6) + ', ' + event.detail.lon.toFixed(6);
      $('r-coord').dataset.touched = '1';
      $('coordHint').textContent = event.detail.label ? '時光：' + event.detail.label : '';
      River.coordChanged();
      edited();
    });
    $('repClear').addEventListener('click', function () {
      if (submitting || (dirty() && !window.confirm('清空這則紀錄？無法復原。'))) return;
      discardDraft(true).then(recheck);
      clear('', true);
    });
    // 接續／捨棄都只作用在提示中的那一份草稿；草稿在這期間被改動過就不動它，重新確認後再說。
    $('draftResume').addEventListener('click', async function () {
      if (!offered) return;
      if (records.length || sound || hasText()) { say('gateMsg', '請先送出或清空目前的紀錄', false); return; }
      var seen = offered;
      var d = await Box.draft.claim(tab, seen).catch(function () { return null; });
      hideOffer();
      if (!d) { say('gateMsg', '這則草稿剛剛有變動，請再試一次', false); recheck(); return; }
      await resume(d, '已接續');
    });
    $('draftDrop').addEventListener('click', async function () {
      if (!offered || !window.confirm('捨棄這則未完成的紀錄？無法復原。')) return;
      var seen = offered;
      var dropped = await Box.draft.discard(tab, seen).catch(function () { return false; });
      hideOffer();
      if (!dropped) { say('gateMsg', '這則草稿剛剛有變動，沒有捨棄', false); recheck(); return; }
      reprotect(); // 衝突解除：本頁內容開始自動保存
    });
    $('sentList').addEventListener('click', function (event) {
      var button = event.target.closest('[data-withdraw]');
      if (button) withdraw(button);
    });
    $('pendingList').addEventListener('click', function (event) {
      var button = event.target.closest('[data-act]');
      if (button) pendingAction(button.getAttribute('data-act'), Number(button.getAttribute('data-key')));
    });
    document.addEventListener('rivereye:auth', function (event) { who(event.detail); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { if (formTimer) saveForm(); return; }
      if (!persisting && !offered) recheck(); // 回到頁面時，占用草稿的分頁可能已經關閉
    });
    window.addEventListener('pagehide', function () { if (formTimer) saveForm(); });
    window.addEventListener('beforeunload', function (event) {
      if (!dirty()) return;
      event.preventDefault();
      event.returnValue = '';
    });
    Box.subscribe(renderPending);
    Box.subscribe(renderSent);
    // 草稿寫入一律排在「取得存活鎖、接續舊草稿」之後，開頁初期加入的相片不會寫進別人的草稿。
    tabReady = claimTab();
    who();
    update();
    saving = restore().catch(noop);
    takeShared().catch(function () { say('gateMsg', '讀取分享的檔案失敗，請再分享一次', false); });
    renderPending();
    renderSent();
  }

  window.RiverEyeReport = { dirty: dirty, listen: listenNow, audioFile: audioFile, back: back, hide: hide, align: alignWith };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
