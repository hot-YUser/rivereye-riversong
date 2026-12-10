/* chat.js：問問河（/chat）——河川 AI 助理的聊天畫面（window.RiverEyeChat）。
 * 對話是一棵樹：編輯使用者訊息＝新分支、重新產生＝新的回覆分支，以「‹ 1/2 ›」切換；狀態都在記憶體，
 * 換到地圖或回報再回來不會重新整理，產生中的回覆在背景照常進行。
 * 對話以伺服器給的隨機序號（32 字）存取；回覆以 SSE 串流（POST /api/chat/send），重新整理或回來時以 /api/chat/{序號}/stream/{回覆} 接續。
 * 每則回覆的過程（steps）：模型邊想邊給的思考摘要即時顯示（開始回答後收合），以及查了哪些資料、查資料前說的話；工具的回傳內容不顯示。
 * 前提：輸入框上方一列，一鍵附上目前位置、地圖這一帶、最近看的河、我最近的回報（一則最多 4 個）。
 * 模型要使用者的位置時（locate 事件）向瀏覽器定位，結果回給伺服器（/api/chat/{序號}/locate/{回覆}）；第一次由瀏覽器詢問權限。
 * 新對話的標題由伺服器另請模型取（title 事件），使用者改名後就不再自動改。
 * 匿名以瀏覽器的隨機識別碼（localStorage）區分，伺服器 7 天後刪除；登入後收進帳號。
 * 相片先經 PhotoKit 認圖與轉檔，再以 canvas 縮到長邊 1600（順便去掉 EXIF），位置與時間另外送。
 * 紀錄草稿：確認卡「送出紀錄」走 RiverEyeOutbox.send（與 report.js 同一個格式），「在表單裡編輯」以 rivereye:report-fill 交給 report.js。
 *   標籤可以勾很多個（只列需要關注、景象與其他；生物與聲音由專門的辨識模型推導）。 */
(function () {
  'use strict';
  // 草稿可以勾的標籤：伺服器放在頁面裡的快照（#tags，tags.go）裡需要關注、景象與其他的；讀不到用種子
  var TAGS = [['垃圾', 'issue'], ['油污', 'issue'], ['泡沫', 'issue'], ['異味', 'issue'], ['死魚', 'issue'], ['噪音', 'issue'], ['風景', 'view'], ['活動', 'view'], ['其他', 'other']]
    .map(function (t) { return { name: t[0], kind: t[1] }; });
  try {
    var snap = JSON.parse((document.getElementById('tags') || {}).textContent || 'null');
    if (Array.isArray(snap) && snap.length) TAGS = snap.filter(function (t) { return !t.hidden && /^(issue|view|other)$/.test(t.kind); });
  } catch (_) {}
  var EDGE = 1600, MAX_FILES = 4, MAX_CTX = 4;
  var ERR = { off: '問問河暫停服務', budget: '問問河今天的額度用完了，暫停服務', limit: '問得太快或今天的次數用完了', busy: '現在問的人太多，請稍後再試',
    offline: '連不上問問河，請稍後再試', provider: '模型暫時沒有回應，請重新產生', timeout: '回覆時間太長，已中斷', restart: '伺服器重新啟動，這則回覆中斷了' };
  var TIPS = {
    home: ['我附近的河現在怎麼樣？', '哪裡正在下大雨？', '看到死魚可以找誰？', '筏子溪有哪些鳥？'],
    place: ['這裡現在怎麼樣？', '附近有什麼生態？', '這附近有污染紀錄嗎？', '這裡有問題可以找誰？'],
    river: ['這條河現在怎麼樣？', '水質好嗎？', '有哪些生態？', '這條河歸誰管？'],
    report: ['這則紀錄是什麼狀況？', '當時的環境怎麼樣？', '可以找誰處理？']
  };
  var S = { conv: '', title: '', msgs: {}, leaf: 0, list: [], status: null, ctxs: [], files: [], live: null, editing: 0, built: false, scroll: 0, open: {}, mine: null, locating: false, wait: false, reading: 0, opening: 0 };
  var root, $log, $scroll, $input, $files, $pre, $send, $list, $hello, $title, $side, $compose;
  var photoURLs = {};

  function $(id) { return document.getElementById(id); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function toast(t) { if (window.RiverEyeApp) RiverEyeApp.toast(t); }
  function buzz(k) { if (window.RiverEyeApp) RiverEyeApp.buzz(k); }
  function done(btn) { // 完成的確認：圖示換成打勾一會兒
    var ic = btn.querySelector('.i'), was = ic && ic.className;
    if (!ic) return;
    ic.className = 'i i-check';
    btn.classList.add('is-done');
    setTimeout(function () { ic.className = was; btn.classList.remove('is-done'); }, 1200);
  }
  function uid() {
    if (window.RiverEyeOutbox) return RiverEyeOutbox.uid();
    return Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(16)), function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }
  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) {} }
  function load(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  var anonKey = '';
  function anon() {
    if (!anonKey) { anonKey = load('rivereye-chat-anon') || ''; if (!anonKey) { anonKey = uid(); store('rivereye-chat-anon', anonKey); } }
    return anonKey;
  }
  function hdrs(extra) {
    var h = window.RiverEyeAuth ? RiverEyeAuth.headers(extra || {}) : (extra || {});
    h['X-Chat-Anon'] = anon();
    return h;
  }
  function api(path, opts) {
    opts = opts || {};
    opts.headers = hdrs(opts.headers);
    opts.cache = 'no-store';
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var e = new Error(d.error || 'HTTP ' + r.status); e.code = d.code; e.status = r.status; throw e; } return d; });
    });
  }

  /* ---------- 精簡、安全的 Markdown：段落、標題、清單、引用、表格、粗體、斜體、程式碼、連結 ---------- */
  // 外部連結只放行資料來源的網域（模型偶爾會編網址）；其他的只留文字
  var HOSTS = /(^|\.)(gov\.tw|edu\.tw|xeno-canto\.org|inaturalist\.org|iriver\.tw|wikipedia\.org|wikimedia\.org|ebird\.org|openstreetmap\.org|tbiadata\.tw|transportdata\.tw|taiwan\.net\.tw|google\.com)$/i;
  function inline(s) {
    // 行內程式碼原樣顯示（跳脫後就不再套其他格式），其餘片段才處理連結與粗斜體
    return String(s).split(/(`[^`\n]+`)/).map(function (part, i) {
      return i % 2 ? '<code>' + esc(part.slice(1, -1)) + '</code>' : inlineText(part);
    }).join('');
  }
  function inlineText(s) {
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ''); // 圖片語法不顯示
    s = esc(s);
    s = s.replace(/\[([^\]]+)\]\(\s*([^)\s]+)\s*\)/g, function (_, text, href) {
      href = href.replace(/&amp;/g, '&');
      href = href.replace(/^https?:\/\/(river\.hlp\.qzz\.io|rivereye\.tw|www\.rivereye\.tw)(?=\/)/i, ''); // 模型偶爾自己加網域
      if (/^\/(?!\/)/.test(href)) return '<a href="' + esc(href) + '" data-chat-link>' + text + '</a>';
      if (/^https:\/\//i.test(href)) {
        var host = '';
        try { host = new URL(href).hostname; } catch (_) {}
        if (HOSTS.test(host)) return '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a>';
      }
      return text;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>').replace(/~~([^~]+)~~/g, '<s>$1</s>');
    s = s.replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, '$1<i>$2</i>');
    return s;
  }
  function md(text) {
    var lines = String(text || '').replace(/\r/g, '').split('\n'), out = [], i = 0;
    function para(buf) { if (buf.length) out.push('<p>' + buf.map(inline).join('<br>') + '</p>'); }
    var buf = [];
    while (i < lines.length) {
      var l = lines[i], m;
      if (!l.trim()) { para(buf); buf = []; i++; continue; }
      if ((m = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.\-]*)/.exec(l))) { // 程式碼區塊（串流中還沒收尾的也照樣顯示）
        para(buf); buf = [];
        var fence = m[1], lang = m[2], code = [];
        i++;
        while (i < lines.length && !(lines[i].trim().indexOf(fence) === 0 && !lines[i].trim().slice(fence.length).trim())) { code.push(lines[i]); i++; }
        i++;
        out.push('<div class="md-code"><div class="md-code-bar"><span>' + esc(lang) + '</span><button type="button" data-copy-code aria-label="複製程式碼"><span class="i i-copy"></span></button></div>'
          + '<pre><code>' + esc(code.join('\n')) + '</code></pre></div>');
        continue;
      }
      if ((m = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(l))) { para(buf); buf = []; out.push('<h4>' + inline(m[2]) + '</h4>'); i++; continue; }
      if (/^\s{0,3}([-*_])\s*\1\s*\1[\s\-*_]*$/.test(l)) { para(buf); buf = []; out.push('<hr>'); i++; continue; }
      if (/^\s*>/.test(l)) {
        para(buf); buf = [];
        var q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out.push('<blockquote>' + md(q.join('\n')) + '</blockquote>');
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?[\s:\-|]+\|?\s*$/.test(lines[i + 1])) {
        para(buf); buf = [];
        var cells = function (row) { return row.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return inline(c.trim()); }); };
        var head = cells(l), rows = [];
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
        out.push('<div class="md-table"><table><thead><tr><th>' + head.join('</th><th>') + '</th></tr></thead><tbody>'
          + rows.map(function (r) { return '<tr><td>' + r.join('</td><td>') + '</td></tr>'; }).join('') + '</tbody></table></div>');
        continue;
      }
      if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
        para(buf); buf = [];
        var ordered = /^\s*\d+[.)]/.test(l), start = ordered ? Math.min(999999, parseInt(l, 10) || 1) : 1, items = [], cur = null;
        while (i < lines.length && lines[i].trim()) {
          var li = lines[i], lm = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/.exec(li);
          if (lm && lm[1].length < 2) { cur = { text: lm[3], sub: [] }; items.push(cur); }
          else if (lm && cur) cur.sub.push(lm[3]);
          else if (cur) cur.text += '\n' + li.trim();
          else break;
          i++;
        }
        var tag = ordered ? 'ol' : 'ul';
        out.push('<' + tag + (start > 1 ? ' start="' + start + '"' : '') + '>' + items.map(function (it) {
          return '<li>' + inline(it.text).replace(/\n/g, '<br>') + (it.sub.length ? '<ul>' + it.sub.map(function (s) { return '<li>' + inline(s) + '</li>'; }).join('') + '</ul>' : '') + '</li>';
        }).join('') + '</' + tag + '>');
        continue;
      }
      buf.push(l);
      i++;
    }
    para(buf);
    return out.join('');
  }

  /* ---------- 對話樹 ---------- */
  function sortedKids(parent, role) {
    var list = [];
    for (var id in S.msgs) { var m = S.msgs[id]; if (m.parent === parent && (!role || m.role === role)) list.push(m); }
    return list.sort(function (a, b) { return a.id - b.id; });
  }
  function deepest(id) {
    for (;;) {
      var kids = sortedKids(id);
      if (!kids.length) return id;
      id = kids[kids.length - 1].id;
    }
  }
  function path() {
    var out = [], id = S.leaf, guard = 0;
    while (id && S.msgs[id] && guard++ < 500) { out.unshift(S.msgs[id]); id = S.msgs[id].parent; }
    return out;
  }
  function meta(m) { if (!m.meta || typeof m.meta !== 'object') m.meta = {}; return m.meta; }

  /* ---------- 畫面 ---------- */
  function build() {
    root = $('chatView');
    root.innerHTML = '<aside class="chat-side" id="chatSide" aria-label="對話列表">'
      + '<div class="chat-side-head"><button class="btn btn--secondary btn--small chat-new" type="button" data-c="new"><span class="i i-plus"></span>新對話</button>'
      + '<button class="appbar-btn chat-side-x" type="button" data-c="side" aria-label="關閉"><span class="i i-x"></span></button></div>'
      + '<p class="chat-anon" id="chatAnon" hidden>匿名對話保留 7 天・<a href="/login?next=%2Fchat">登入保存</a></p>'
      + '<ul class="chat-list" id="chatList"></ul></aside>'
      + '<div class="chat-main"><div class="chat-head">'
      + '<button class="appbar-btn chat-menu" type="button" data-c="side" aria-label="對話列表"><span class="i i-list"></span></button>'
      + '<h1 class="chat-title" id="chatTitle">問問河</h1>'
      + '<button class="appbar-btn" type="button" data-c="new" aria-label="新對話"><span class="i i-compose"></span></button></div>'
      + '<div class="chat-scroll" id="chatScroll"><div class="chat-hello" id="chatHello"></div><div class="chat-log" id="chatLog" aria-live="polite"></div></div>'
      + '<form class="chat-compose" id="chatCompose" novalidate><div class="chat-pre" id="chatPre" aria-label="前提"></div><div class="chat-files" id="chatFiles" hidden></div>'
      + '<div class="chat-row"><button class="chat-btn" type="button" data-c="photo" aria-label="附相片"><span class="i i-image"></span></button>'
      + '<textarea id="chatInput" rows="1" maxlength="4000" placeholder="問問河" enterkeyhint="send" aria-label="訊息"></textarea>'
      + '<button class="chat-btn chat-mic" id="chatMic" type="button" aria-label="按住講話" aria-pressed="false" hidden><span class="i i-mic"></span></button>'
      + '<button class="chat-send" id="chatSend" type="submit" aria-label="送出"><span class="i i-send"></span></button></div>'
      + '<p class="chat-foot">AI 可能出錯，重要資訊請查證</p></form>'
      + '<input id="chatPick" class="sr-only" type="file" accept="image/*" multiple tabindex="-1" aria-hidden="true"></div>'
      + '<div class="chat-scrim" data-c="side"></div>';
    $log = $('chatLog'); $scroll = $('chatScroll'); $input = $('chatInput'); $files = $('chatFiles'); $pre = $('chatPre');
    $send = $('chatSend'); $list = $('chatList'); $hello = $('chatHello'); $title = $('chatTitle'); $side = $('chatSide'); $compose = $('chatCompose');
    root.addEventListener('click', onClick);
    $compose.addEventListener('submit', function (e) { e.preventDefault(); submit(); });
    $input.addEventListener('input', grow);
    $input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); submit(); }
    });
    $('chatPick').addEventListener('change', function (e) { addFiles(Array.prototype.slice.call(e.target.files || [])); e.target.value = ''; });
    $list.addEventListener('click', onList);
    if (window.visualViewport) {
      var kb = function () { if (!root.hidden) root.style.setProperty('--kb', Math.max(0, window.innerHeight - visualViewport.height - visualViewport.offsetTop) + 'px'); };
      visualViewport.addEventListener('resize', kb);
      visualViewport.addEventListener('scroll', kb);
    }
    document.addEventListener('rivereye:auth', function (e) { if (e.detail && !e.detail.unverified) adopt(); else refreshList(); loadMine(); });
    // 按住講話：邊講邊寫進輸入框，放開就送出；用說的問，回答就念出來（這台不能語音輸入就不顯示）
    var mic = $('chatMic');
    if (window.RiverEyeVoice) RiverEyeVoice.can().then(function (on) {
      if (!on) return;
      mic.hidden = false;
      RiverEyeVoice.bind(mic, {
        start: function () {},
        text: function (t) { $input.value = t; grow(); },
        end: function (t) { if (t.trim()) { $input.value = t.trim(); submit(true); } },
        fail: function (m, kind) { if (kind !== 'perm') toast(m); }
      });
    });
    S.built = true;
  }

  /* ---------- 朗讀（RiverEyeVoice.say）----------
   * 用說的問（這裡或首頁的麥克風），回答就邊產生邊念：每湊滿一句就念，查資料前說的話被拿掉（retract）時往回調；
   * 每則回答的「朗讀」可以重聽或停止，同一時間只念一則。念之前去掉 Markdown：連結只念文字，程式碼、表格與網址跳過。 */
  function voice() { var V = window.RiverEyeVoice; return V && V.say.ok() ? V.say : null; }
  function plain(text) {
    return String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ')
      .replace(/^\s*\|.*\|\s*$/gm, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
      .replace(/[*_~]+/g, '');
  }
  function readStart(id) {
    var say = voice();
    if (!say) return null;
    S.reading = id;
    say.start(function () { if (S.reading === id) { S.reading = 0; paintRead(); } });
    paintRead();
    return say;
  }
  function readStop() { var say = voice(); if (say && S.reading) say.stop(); }
  function paintRead() {
    if (!S.built) return;
    $log.querySelectorAll('[data-m="say"]').forEach(function (b) {
      var on = Number(b.closest('.msg').getAttribute('data-id')) === S.reading;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', on ? '停止朗讀' : '朗讀');
    });
  }
  /* 串流中的回答：只念到最後一個完整的句子（Markdown 連結不會被切在半路）；final＝回答結束，念完剩下的。 */
  function readLive(live, m, final) {
    if (!live.voice || !m) return;
    if (!live.reading) {
      live.reading = true;
      live.said = 0;
      if (!readStart(m.id)) { live.voice = false; return; }
    }
    if (S.reading !== m.id) return; // 使用者按了停止或改念別則
    var say = voice(), raw = m.text;
    if (!final) {
      var cut = Math.max(raw.lastIndexOf('。'), raw.lastIndexOf('！'), raw.lastIndexOf('？'), raw.lastIndexOf('\n'));
      raw = cut >= 0 ? raw.slice(0, cut + 1) : '';
    }
    var p = plain(raw);
    if (p.length < live.said) live.said = p.length;
    say.feed(p.slice(live.said));
    live.said = p.length;
    if (final) say.end();
  }

  function grow() { $input.style.height = 'auto'; $input.style.height = Math.min(160, $input.scrollHeight) + 'px'; }
  function nearBottom() { return $scroll.scrollHeight - $scroll.scrollTop - $scroll.clientHeight < 120; }
  function toBottom() { $scroll.scrollTop = $scroll.scrollHeight; }

  function ctxsOf(x) { return !x || !x.ctx ? [] : Array.isArray(x.ctx) ? x.ctx : [x.ctx]; } // 舊訊息存的是單一物件
  function ctxText(c) {
    if (!c) return '';
    if (c.kind === 'me') return '目前位置';
    if (c.kind === 'river') return c.river + (c.basin && c.basin !== c.river ? '（' + c.basin + '流域）' : '');
    if (c.kind === 'report') return c.label || '紀錄 #' + c.report;
    if (c.kind === 'photo') return c.label || '記錄表單的相片';
    return c.label || (c.lat ? c.lat.toFixed(4) + ', ' + c.lon.toFixed(4) : '');
  }
  function ctxIcon(c) { return c.kind === 'me' ? 'i-locate' : c.kind === 'river' ? 'i-river' : c.kind === 'report' ? 'i-camera' : c.kind === 'photo' ? 'i-image' : 'i-pin'; }

  /* 歡迎區：秧仔（白腹秧雞，吉祥物）是問問河的主人，站在右邊（3D 的秧仔來了就換掉 2D 的），左邊的對話框是牠說的話（mascot.js 會把話說在這裡） */
  var HI = '欸～你有聽見嗎？\n河的大小事，都可以問我！';
  function renderHello() {
    var empty = !path().length, flip = $hello.hidden === empty, yz = window.RiverEyeMascot && !root.hidden;
    if (flip && yz) RiverEyeMascot.leave(true); // 歡迎區出現或收起：秧仔從站的地方跳過去（歡迎區 ↔ 輸入框）
    $hello.hidden = !empty;
    if (empty) {
      var kind = S.ctxs.length && TIPS[S.ctxs[0].kind] ? S.ctxs[0].kind : 'home';
      var off = S.status && !S.status.on, hi = off ? ERR[S.status.reason] || ERR.off : HI;
      var host = '<div class="yz-host is-big"><div class="yz-host-hi"><h2>問問河</h2><p class="yz-line' + (off ? ' is-off' : '') + '" data-say="' + esc(hi) + '">' + esc(hi) + '</p></div>'
        + '<div class="yz-stage"><svg class="yz2d" viewBox="0 0 120 120" aria-hidden="true"><use href="#yz2d"/></svg></div></div>';
      var more = (load('rivereye-chat-ok') ? '' : '<div class="chat-consent"><p>問問河由 AI 模型回答。對話、相片與你分享的位置會傳給 AI 模型服務，並可能用於改進模型；請勿輸入個資。</p>'
          + '<button class="btn btn--primary btn--small" type="button" data-c="consent">同意並開始</button> <a href="/faq#faq-chat">了解更多</a></div>')
        + (off ? '' : dataCard())
        + '<div class="chat-tips">' + TIPS[kind].map(function (t) { return '<button class="chip-btn" type="button" data-tip="' + esc(t) + '">' + esc(t) + '</button>'; }).join('')
        + (kind === 'home' ? '<button class="chip-btn" type="button" data-c="photo"><span class="i i-image"></span>幫我看看相片</button>' + (window.RiverEyeGuide ? '<button class="chip-btn" type="button" data-c="guide"><span class="i i-route"></span>帶我逛一圈</button>' : '') : '') + '</div>';
      // 秧仔站的那一塊沒變就不重畫（話說到一半、3D 的秧仔站在裡面）；下面的分類與建議按鈕各自重畫
      if (host !== $hello._host) { $hello._host = host; $hello._more = null; $hello.innerHTML = host + '<div class="chat-more"></div>'; }
      if (more !== $hello._more) { $hello._more = more; $hello.querySelector('.chat-more').innerHTML = more; }
    }
    if (flip && yz) RiverEyeMascot.view('chat');
  }

  /* ---------- 資料摘要：問問河查得到的資料（/api/sources 裡不是 map_only 的），依目錄分組 ----------
   * 每組標出最快的更新頻率（pace），總覽附即時來源中最新的觀測時間。先用資料來源頁存的同一份快取，五分鐘內不重抓。 */
  var SRC = null, srcAt = 0;
  var GROUP_IC = { 即時水情: 'i-gauge', 示警與氣象: 'i-rain', 水質與污染: 'i-quality', 生態與人文: 'i-eco', 民間與公民科學: 'i-photos', 交通: 'i-bike' };
  var GROUP_NAME = { 內嵌的參照資料: '河川基本資料' };
  var GROUP_ASK = { 本站紀錄: '最近大家在{R}記錄了什麼？', 即時水情: '{R}現在的水位怎麼樣？', 示警與氣象: '{R}現在有下雨或警戒嗎？', 水質與污染: '{R}的水質最近好嗎？',
    生態與人文: '{R}有哪些鳥？', 民間與公民科學: '最近民間在{R}記錄到哪些生物？', 交通: '{R}有自行車道嗎？', 內嵌的參照資料: '{R}從哪裡流到哪裡？' };
  function groupAsk(name) { // 點一組資料就幫你問：有附上河就問那條河，附上地點就問這附近，沒有就問展示的筏子溪
    var q = GROUP_ASK[name], c = S.ctxs[0];
    if (!q) return '';
    if (c && c.kind === 'river') return q.replace('{R}', c.river);
    if (c) return name === '內嵌的參照資料' ? '這附近是哪條河？' : q.replace('{R}', '這附近');
    return q.replace('{R}', '筏子溪');
  }
  function groupHTML(name, inner) { var q = groupAsk(name); return q ? '<button type="button" data-tip="' + esc(q) + '">' + inner + '</button>' : inner; }
  var PACE = ['live', 'hour', 'forecast', 'day', 'slow', 'fixed'];
  var PACE_NAME = { live: '即時', hour: '每小時', forecast: '預報', day: '每天', slow: '定期', fixed: '固定' };
  function loadSources() {
    if (!SRC) SRC = saved('rivereye-sources');
    if (Date.now() - srcAt < 300000) return;
    srcAt = Date.now();
    fetch('/api/sources', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || !d.items) return;
      SRC = d;
      store('rivereye-sources', JSON.stringify(d));
      if (S.built && !$hello.hidden) renderHello();
    }).catch(function () { srcAt = 0; });
  }
  function dataCard() {
    var items = SRC && SRC.items ? SRC.items.filter(function (x) { return !x.map_only && x.state !== 'off'; }) : [];
    if (!items.length) return '';
    var groups = [], by = {}, live = 0, latest = '';
    items.forEach(function (x) {
      var g = by[x.group];
      if (!g) { g = by[x.group] = { name: x.group, list: [], pace: 'fixed' }; groups.push(g); }
      g.list.push(x.name);
      if (PACE.indexOf(x.pace) >= 0 && PACE.indexOf(x.pace) < PACE.indexOf(g.pace)) g.pace = x.pace;
      if (x.pace === 'live') { live++; if (x.observed && x.observed > latest) latest = x.observed; }
    });
    var at = latest ? new Date(latest).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
    // 第一格是本站自己的紀錄：所有公開回報都查得到，登入後也能查自己的
    var st = window.RiverEyeApp && RiverEyeApp.feedStats ? RiverEyeApp.feedStats() : null, n = st && st.reports;
    var mine = '<li class="is-site">' + groupHTML('本站紀錄', '<b><span class="i i-camera"></span>本站紀錄</b><small><span class="cd-pace is-live">即時</span>'
      + (n ? n.toLocaleString('zh-TW') + ' 則公開紀錄・' : '所有公開紀錄・') + '你自己的紀錄</small>') + '</li>';
    return '<section class="chat-data" aria-label="問問河查得到的資料"><p class="cd-sum"><span class="cd-dot" aria-hidden="true"></span>'
      + '<span>連線 <b>' + items.length + '</b> 份政府與民間資料・<b>' + live + '</b> 份即時更新</span>' + (at ? '<small>最新 ' + at + '</small>' : '') + '</p>'
      + '<ul class="cd-groups">' + mine + groups.map(function (g) {
        return '<li>' + groupHTML(g.name, '<b><span class="i ' + (GROUP_IC[g.name] || 'i-river') + '"></span>' + esc(GROUP_NAME[g.name] || g.name) + '</b>'
          + '<small><span class="cd-pace is-' + g.pace + '">' + PACE_NAME[g.pace] + '</span>' + esc(g.list.join('・')) + '</small>') + '</li>';
      }).join('') + '</ul>'
      + '<button class="cd-more" type="button" data-c="sources">看問問河可以查的全部資料<span class="i i-chevron"></span></button></section>';
  }

  /* ---------- 前提：已附上的（可移除）＋可以一鍵附上的（有資料的才出現） ---------- */
  function saved(k) { try { return JSON.parse(load(k) || 'null'); } catch (_) { return null; } }
  function inTW(lat, lon) { return lat > 20 && lat < 27 && lon > 116 && lon < 124; }
  function lastReport() { // 帳號的最新一則，或這個瀏覽器匿名送出的最後一則
    var a = saved('rivereye-last-report'), b = S.mine;
    return a && b ? (a.id > b.id ? a : b) : a || b;
  }
  function loadMine() {
    var auth = window.RiverEyeAuth && RiverEyeAuth.read();
    if (!auth || !auth.token) { S.mine = null; renderPre(); return; }
    fetch('/api/reports?mine=1&limit=1', { headers: RiverEyeAuth.headers({}), cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : []; }).then(function (list) {
      var r = Array.isArray(list) && list[0];
      S.mine = r ? { id: r.id, category: (r.tags || [])[0] || r.category || '', river: r.river, lat: r.photo_lat, lon: r.photo_lon } : null;
      renderPre();
    }).catch(function () {});
  }
  function quick() {
    var out = [], view = saved('rivereye-map-view'), river = saved('rivereye-last-river'), rep = lastReport();
    if (navigator.geolocation) out.push({ pre: 'me', icon: 'i-locate', text: '目前位置' });
    if (view && inTW(view.lat, view.lon)) out.push({ pre: 'map', icon: 'i-map', text: '地圖這一帶', ctx: { kind: 'place', label: '地圖這一帶', lat: view.lat, lon: view.lon } });
    if (river && river.name) out.push({ pre: 'river', icon: 'i-river', text: river.name, ctx: { kind: 'river', river: river.name, basin: river.basin || '' } });
    if (rep && rep.id) out.push({ pre: 'report', icon: 'i-record', text: '我最近的紀錄', ctx: { kind: 'report', report: rep.id, label: '#' + rep.id + ' ' + [rep.category, rep.river].filter(Boolean).join('・'), lat: rep.lat || 0, lon: rep.lon || 0 } });
    return out.filter(function (q) {
      return !S.ctxs.some(function (c) { return c.pre === q.pre || (q.ctx && c.kind === q.ctx.kind && ((c.river && c.river === q.ctx.river) || (c.report && c.report === q.ctx.report))); });
    });
  }
  function renderPre() {
    if (!$pre) return;
    var on = S.ctxs.map(function (c, i) {
      return '<span class="pre is-on"><span class="i ' + ctxIcon(c) + '"></span><span class="pre-t">' + esc(ctxText(c)) + '</span><button type="button" data-unpre="' + i + '" aria-label="移除"><span class="i i-x"></span></button></span>';
    }).join('');
    var add = S.ctxs.length < MAX_CTX ? quick() : [];
    $pre.innerHTML = on + add.map(function (q) {
      return '<button class="pre" type="button" data-pre="' + q.pre + '"' + (S.locating && q.pre === 'me' ? ' aria-busy="true"' : '') + '><span class="i ' + q.icon + '"></span><span class="pre-t">' + esc(q.text) + '</span></button>';
    }).join('');
    $pre.hidden = !on && !add.length;
  }
  function where(ok, fail) {
    if (!navigator.geolocation || !window.RiverEyePerm) { fail({ code: 0 }); return; }
    RiverEyePerm.where({ timeout: 20000, cap: 45000 }).then(ok, fail); // 伺服器等定位最多 50 秒
  }
  function addPre(id) {
    var q = quick().filter(function (x) { return x.pre === id; })[0];
    if (!q || S.ctxs.length >= MAX_CTX) return;
    if (q.ctx) { q.ctx.pre = id; S.ctxs.push(q.ctx); renderPre(); renderHello(); return; }
    if (S.locating) return;
    S.locating = true;
    renderPre();
    where(function (p) {
      S.locating = false;
      var c = p.coords;
      buzz(inTW(c.latitude, c.longitude) ? 'ok' : 'err');
      if (!inTW(c.latitude, c.longitude)) toast('目前位置不在臺灣');
      else if (S.ctxs.length < MAX_CTX) S.ctxs.push({ pre: 'me', kind: 'me', lat: +c.latitude.toFixed(5), lon: +c.longitude.toFixed(5), acc: Math.round(c.accuracy || 0) });
      renderPre();
    }, function (e) {
      S.locating = false;
      renderPre();
      buzz('err');
      if (e.code === 1) RiverEyePerm.denied('geo');
      else toast('暫時無法定位');
    });
  }
  // 模型要使用者的位置：向瀏覽器定位（第一次會詢問權限），結果或原因回給伺服器；同一則回覆只問一次
  function geoAnswer(live) {
    if (live.geo || !live.reply) return;
    live.geo = true;
    var post = function (body) {
      fetch('/api/chat/' + live.conv + '/locate/' + live.reply, { method: 'POST', headers: hdrs({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) }).catch(function () {});
    };
    if (!navigator.geolocation) { post({ error: 'unsupported' }); return; }
    where(function (p) {
      post({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy || 0 });
    }, function (e) { post({ error: e.code === 1 ? 'denied' : e.code === 3 ? 'timeout' : 'unavailable' }); });
  }

  function renderCompose() {
    renderPre();
    $files.hidden = !S.files.length;
    $files.innerHTML = S.files.map(function (f, i) {
      return '<span class="chat-file' + (f.ready ? '' : ' is-busy') + '">' + (f.url ? '<img src="' + f.url + '" alt="">' : '') + '<button type="button" data-unfile="' + i + '" aria-label="移除相片"><span class="i i-x"></span></button></span>';
    }).join('');
    var running = Boolean(S.live), icon = running ? 'i-stop' : 'i-send';
    $send.classList.toggle('is-stop', running);
    $send.setAttribute('aria-label', running ? '停止' : '送出');
    if (!$send.querySelector('.' + icon)) $send.innerHTML = '<span class="i ' + icon + '"></span>'; // 只在換狀態時換圖示（新圖示淡入）
    $send.disabled = !running && (S.wait || Boolean(S.status && !S.status.on));
    $('chatMic').disabled = running || S.wait || Boolean(S.status && !S.status.on);
    if (S.wait) $send.setAttribute('aria-busy', 'true'); else $send.removeAttribute('aria-busy'); // 等相片處理好才送
  }

  function photoPath(id) { return '/api/chat/' + S.conv + '/photo/' + id; }
  function photoImg(id) {
    var key = S.conv + '/' + id;
    if (photoURLs[key]) return Promise.resolve(photoURLs[key]);
    return fetch(photoPath(id), { headers: hdrs() }).then(function (r) { if (!r.ok) throw new Error(); return r.blob(); }).then(function (b) {
      photoURLs[key] = URL.createObjectURL(b);
      return photoURLs[key];
    });
  }
  function fillPhotos(el) {
    el.querySelectorAll('img[data-photo]').forEach(function (img) {
      photoImg(img.getAttribute('data-photo')).then(function (u) { img.src = u; }).catch(function () { img.remove(); });
    });
  }

  function navHTML(m) {
    var sibs = sortedKids(m.parent, m.role);
    if (sibs.length < 2) return '';
    var at = sibs.indexOf(m);
    return '<span class="msg-nav"><button type="button" data-nav="-1" aria-label="上一個版本"' + (at ? '' : ' disabled') + '><span class="i i-back"></span></button>'
      + '<span>' + (at + 1) + '/' + sibs.length + '</span><button type="button" data-nav="1" aria-label="下一個版本"' + (at < sibs.length - 1 ? '' : ' disabled') + '><span class="i i-chevron"></span></button></span>';
  }

  /* 過程：模型邊想邊給的思考摘要（還沒開始回答時整段攤開、即時更新，開始回答後收合）、查了哪些資料、查資料前說的話。
   * 舊訊息沒有 steps，只有 tools／notes，照樣畫。 */
  function stepsOf(m) {
    var x = meta(m);
    if (x.steps) return x.steps;
    return (x.notes || []).map(function (n) { return { k: 'note', text: n }; }).concat((x.tools || []).map(function (t) { return { k: 'tool', label: t.label, state: t.state }; }));
  }
  function secs(ms) { return ms < 1000 ? '不到 1 秒' : Math.round(ms / 1000) + ' 秒'; }
  function stepHTML(st) {
    if (st.k === 'think') {
      var run = st.state === 'run';
      if (!run && !st.text && !st.ms && !st.tokens) return '';
      return '<li class="st st--think' + (run ? ' is-run' : '') + '"><span class="i i-spark"></span><div><b>' + (run ? '思考中' : st.ms ? '思考了 ' + secs(st.ms) : '思考') + '</b>'
        + (st.text ? '<div class="st-text">' + md(st.text) + '</div>' : '') + '</div></li>';
    }
    if (st.k === 'note') return '<li class="st st--note"><span class="i i-chat-dots"></span><div><p>' + esc(st.text) + '</p></div></li>';
    var icon = st.state === 'run' ? '<span class="step-spin"></span>' : '<span class="i ' + (st.state === 'fail' ? 'i-alert' : 'i-check') + '"></span>';
    return '<li class="st st--tool is-' + esc(st.state || 'ok') + '">' + icon + '<div><p>' + esc(st.label || st.name) + '</p></div></li>';
  }
  function stepsHTML(m) {
    var steps = stepsOf(m), live = m.status === 'running';
    var html = steps.map(stepHTML).join('');
    if (!html) return live && !m.text ? '<div class="msg-steps is-live"><span class="msg-think">思考中</span></div>' : '';
    if (live && !m.text) return '<div class="msg-steps is-live"><ol class="st-list">' + html + '</ol></div>';
    var ms = steps.reduce(function (n, s) { return n + (s.k === 'think' ? s.ms || 0 : 0); }, 0);
    var tools = steps.filter(function (s) { return s.k === 'tool'; }).length;
    var thought = steps.some(function (s) { return s.k === 'think' && (s.text || s.tokens || s.ms); });
    var sum = [ms ? '思考了 ' + secs(ms) : thought ? '思考過程' : '', tools ? '查了 ' + tools + ' 項資料' : ''].filter(Boolean).join('・') || '過程';
    return '<details class="msg-steps"' + (S.open[m.id] ? ' open' : '') + '><summary>' + esc(sum) + '</summary><ol class="st-list">' + html + '</ol></details>';
  }

  function draftHTML(m) {
    var d = meta(m).draft;
    if (!d) return '';
    var sent = load('rivereye-chat-sent-' + m.id);
    var place = [d.river, d.lat != null ? Number(d.lat).toFixed(5) + ', ' + Number(d.lon).toFixed(5) : ''].filter(Boolean).join('・');
    var chosen = d.tags || (d.category ? [d.category] : []);
    return '<div class="draft" data-draft="' + m.id + '"><div class="draft-head"><span class="i i-record"></span><b>紀錄草稿</b></div>'
      + ((d.photos || []).length ? '<div class="draft-photos">' + d.photos.map(function (id) { return '<img data-photo="' + id + '" alt="">'; }).join('') + '</div>' : '<p class="draft-warn">還沒有相片：請到表單加上相片，或錄一段聲音</p>')
      + '<div class="draft-cats" role="group" aria-label="標籤">' + TAGS.map(function (t) {
        return '<label class="draft-cat is-' + esc(t.kind) + '"><input type="checkbox" value="' + esc(t.name) + '"' + (chosen.indexOf(t.name) >= 0 ? ' checked' : '') + (sent ? ' disabled' : '') + '><span>' + esc(t.name) + '</span></label>';
      }).join('') + '</div>'
      + '<p class="draft-place"><span class="i i-pin"></span>' + (place ? esc(place) : '還沒有位置，請到表單選位置') + '</p>'
      + '<input class="draft-loc" maxlength="120" placeholder="地標（選填）" value="' + esc(d.location || '') + '"' + (sent ? ' disabled' : '') + '>'
      + '<textarea class="draft-desc" rows="3" maxlength="2000" placeholder="說明（選填）"' + (sent ? ' disabled' : '') + '>' + esc(d.description || '') + '</textarea>'
      + (sent ? '<p class="draft-msg is-ok"><span class="i i-check"></span>已送出（#' + esc(sent) + '），審查通過後公開</p>'
        : (d.photos || []).length && d.lat != null
          ? '<div class="draft-actions"><button class="btn btn--primary btn--small" type="button" data-d="send">送出紀錄</button><button class="btn btn--secondary btn--small" type="button" data-d="form">在表單裡編輯</button></div><p class="draft-msg" role="status"></p>'
          : '<div class="draft-actions"><button class="btn btn--primary btn--small" type="button" data-d="form">到表單補上' + ((d.photos || []).length ? '位置' : '相片') + '</button></div>')
      + '</div>';
  }

  var WHO = '<p class="msg-who"><span class="yz-ava"><svg viewBox="34 12 66 66" aria-hidden="true"><use href="#yz2d"/></svg></span>秧仔</p>'; // 回答的是秧仔
  function msgHTML(m) {
    var x = meta(m);
    if (m.role === 'user') {
      if (S.editing === m.id) {
        return '<div class="msg msg--user is-editing" data-id="' + m.id + '"><textarea class="msg-edit" rows="3" maxlength="4000">' + esc(m.text) + '</textarea>'
          + '<div class="msg-edit-bar"><button class="btn--link" type="button" data-m="cancel">取消</button><button class="btn btn--primary btn--small" type="button" data-m="resend">送出</button></div></div>';
      }
      return '<div class="msg msg--user" data-id="' + m.id + '">'
        + ctxsOf(x).map(function (c) { return '<p class="msg-ctx"><span class="i ' + ctxIcon(c) + '"></span>' + esc(ctxText(c)) + '</p>'; }).join('')
        + ((x.photos || []).length ? '<div class="msg-photos">' + x.photos.map(function (id) { return '<img data-photo="' + id + '" alt="附的相片">'; }).join('') + '</div>' : '')
        + (m.text ? '<div class="msg-bubble">' + esc(m.text).replace(/\n/g, '<br>') + '</div>' : '')
        + '<div class="msg-bar">' + navHTML(m) + (m.text ? '<button type="button" data-m="copy" aria-label="複製"><span class="i i-copy"></span></button>' : '')
        + (S.live ? '' : '<button type="button" data-m="edit" aria-label="編輯"><span class="i i-pencil"></span></button>') + '</div></div>';
    }
    var err = m.status === 'error' ? '<p class="msg-err"><span class="i i-alert"></span>' + esc(ERR[x.error] || ERR.offline) + '</p>' : '';
    var stopped = m.status === 'stopped' ? '<p class="msg-stopped">已停止</p>' : '';
    return '<div class="msg msg--bot' + (m.status === 'running' ? ' is-live' : '') + '" data-id="' + m.id + '">' + WHO + stepsHTML(m)
      + '<div class="msg-md">' + md(m.text) + '</div>' + draftHTML(m) + err + stopped
      + (m.status === 'running' ? '' : '<div class="msg-bar">' + navHTML(m)
        + (m.text ? '<button type="button" data-m="copy" aria-label="複製"><span class="i i-copy"></span></button>' : '')
        + (m.text && voice() ? '<button type="button" data-m="say" aria-label="' + (S.reading === m.id ? '停止朗讀' : '朗讀') + '" aria-pressed="' + (S.reading === m.id) + '"><span class="i i-speaker"></span></button>' : '')
        + (S.live ? '' : '<button type="button" data-m="regen" aria-label="重新產生"><span class="i i-refresh"></span></button>') + '</div>')
      + '</div>';
  }

  function yzNow() { // 秧仔跟著回答：正在用的工具決定手上拿什麼（查物種拿望遠鏡、查地點看地圖、看畫面拿相機…），開始寫回答就打筆電
    if (!window.RiverEyeMascot) return;
    var m = S.live && S.live.reply && S.msgs[S.live.reply], tool = '', st, i;
    if (m && !m.text) for (st = stepsOf(m), i = st.length - 1; i >= 0 && !tool; i--) if (st[i].k === 'tool') tool = st[i].label === '看畫面' ? 'look' : st[i].name || '';
    RiverEyeMascot.think(Boolean(S.live), tool);
  }
  function render() {
    if (!S.built) return;
    var keep = nearBottom();
    $title.textContent = S.title || '問問河';
    $log.innerHTML = path().map(msgHTML).join('');
    fillPhotos($log);
    enterMsgs();
    renderHello();
    yzNow();
    renderCompose();
    renderList();
    if (!path().length) $scroll.scrollTop = 0; // 空白對話從標題與資料摘要看起
    else if (keep) toBottom();
  }

  /* 訊息進場（motion.js）：自己的泡泡從輸入框的位置飛上去，回答一出現就浮上來。串流時那則回答每格重畫（renderLive），
   * 進場要接在新的元素上（負的延遲＝從經過的時間接著播）。打開別的對話時，已經有的訊息不動。 */
  var shown = {}, entered = {}, flyFrom = null, shownConv = null, ENTER = 420;
  function rise(n, past) {
    var M = window.RiverEyeMotion;
    if (M) M.go(n, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: ENTER, delay: -past, easing: M.E.out });
  }
  function enterMsgs() {
    var M = window.RiverEyeMotion, all = $log.querySelectorAll('.msg[data-id]');
    if (S.conv !== shownConv && !S.live) { shownConv = S.conv; all.forEach(function (n) { shown[n.getAttribute('data-id')] = true; }); return; }
    shownConv = S.conv;
    all.forEach(function (n) {
      var id = n.getAttribute('data-id');
      if (shown[id]) return;
      shown[id] = true;
      if (!M) return;
      if (n.classList.contains('msg--user') && flyFrom && Date.now() - flyFrom.t < 8000) {
        M.from(n.querySelector('.msg-bubble') || n, flyFrom.rect, { r0: 22, r1: 18 });
        flyFrom = null;
        return;
      }
      entered[id] = performance.now();
      rise(n, 0);
    });
  }

  var frame = 0;
  function renderLive(id) {
    if (frame) return;
    frame = requestAnimationFrame(function () {
      frame = 0;
      var m = S.msgs[id], el = $log.querySelector('.msg[data-id="' + id + '"]');
      if (!m || !el) { render(); return; }
      var keep = nearBottom();
      var tmp = document.createElement('div');
      tmp.innerHTML = msgHTML(m);
      var fresh = tmp.firstChild, t0 = entered[id], past = t0 ? performance.now() - t0 : ENTER;
      el.replaceWith(fresh);
      yzNow();
      if (past < ENTER) rise(fresh, past); // 進場還沒播完：在新的元素上接著播
      fillPhotos($log);
      if (keep) toBottom();
    });
  }

  /* ---------- 對話列表 ---------- */
  function when(sec) {
    var d = new Date(sec * 1000), now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
    return (d.getMonth() + 1) + '/' + d.getDate();
  }
  function renderList() {
    if (!$list) return;
    $list.innerHTML = S.list.map(function (c) {
      return '<li class="chat-item' + (c.id === S.conv ? ' is-on' : '') + '" data-conv="' + esc(c.id) + '"><button class="chat-open" type="button">' + esc(c.title || '對話') + '<small>' + when(c.at) + '</small></button>'
        + '<button class="chat-act" type="button" data-l="rename" aria-label="改名"><span class="i i-pencil"></span></button>'
        + '<button class="chat-act" type="button" data-l="delete" aria-label="刪除"><span class="i i-trash"></span></button></li>';
    }).join('') || '<li class="chat-none">還沒有對話</li>';
    var login = window.RiverEyeAuth && RiverEyeAuth.read();
    $('chatAnon').hidden = Boolean(login && login.token);
  }
  function refreshList() {
    return api('/api/chat').then(function (d) { S.list = d.items || []; renderList(); }).catch(function () {});
  }
  function adopt() {
    api('/api/chat/adopt', { method: 'POST' }).catch(function () {}).then(refreshList);
  }
  function onList(e) {
    var li = e.target.closest('[data-conv]');
    if (!li) return;
    var id = li.getAttribute('data-conv'), act = e.target.closest('[data-l]');
    if (!act) { openConv(id); side(false); return; }
    var c = S.list.filter(function (x) { return x.id === id; })[0];
    if (act.getAttribute('data-l') === 'rename') {
      var t = window.prompt('對話名稱（清空＝自動命名）', c ? c.title : '');
      if (t == null) return;
      api('/api/chat/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: t.trim() }) }).then(function (d) {
        if (c) c.title = d.title;
        if (id === S.conv) S.title = d.title;
        render();
      }).catch(function (err) { toast(err.message); });
      return;
    }
    if (!window.confirm('刪除這個對話？無法復原。')) return;
    api('/api/chat/' + id, { method: 'DELETE' }).then(function () {
      S.list = S.list.filter(function (x) { return x.id !== id; });
      if (id === S.conv) fresh();
      render();
      toast('已刪除');
    }).catch(function (err) { toast(err.message); });
  }
  function side(open) {
    root.classList.toggle('is-side', open == null ? !root.classList.contains('is-side') : open);
    if (root.classList.contains('is-side')) refreshList();
  }

  /* ---------- 開啟、新對話 ---------- */
  function fresh() {
    readStop();
    S.opening++;
    S.live = null;
    S.conv = ''; S.title = ''; S.msgs = {}; S.leaf = 0; S.editing = 0;
    store('rivereye-chat-conv', null);
  }
  function openConv(id) {
    var mine = ++S.opening; // 期間開了新對話或送出了新訊息：晚到的這份不要蓋掉它
    return api('/api/chat/' + id).then(function (d) {
      if (mine !== S.opening) return;
      S.live = null;
      S.conv = d.id; S.title = d.title; S.msgs = {}; S.editing = 0; S.ctxs = [];
      (d.messages || []).forEach(function (m) { S.msgs[m.id] = m; });
      S.leaf = d.leaf && S.msgs[d.leaf] ? deepest(d.leaf) : deepest(0);
      store('rivereye-chat-conv', d.id);
      render();
      toBottom();
      var last = S.msgs[S.leaf];
      if (last && last.status === 'running') resume(last.id);
    }).catch(function () { if (mine === S.opening) { fresh(); render(); } });
  }
  var leafTimer = 0;
  function saveLeaf() {
    clearTimeout(leafTimer);
    var conv = S.conv, leaf = S.leaf;
    if (!conv) return;
    leafTimer = setTimeout(function () {
      api('/api/chat/' + conv, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leaf: leaf }) }).catch(function () {});
    }, 600);
  }

  /* ---------- 相片 ---------- */
  function shrink(file) {
    return createImageBitmap(file).then(function (bmp) {
      var s = Math.min(1, EDGE / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas');
      c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      return new Promise(function (res) { c.toBlob(function (b) { c.width = c.height = 0; res(b); }, 'image/jpeg', 0.85); });
    });
  }
  function addFiles(list) {
    var room = MAX_FILES - S.files.length;
    if (list.length > room) toast('一則最多 ' + MAX_FILES + ' 張相片');
    list.slice(0, Math.max(0, room)).forEach(function (file) {
      var f = { ready: false, url: '' };
      S.files.push(f);
      f.job = (window.PhotoKit ? PhotoKit.prepare(file) : Promise.resolve({ file: file, meta: {} })).then(function (out) {
        f.lat = out.meta && out.meta.lat; f.lon = out.meta && out.meta.lon; f.taken = out.meta && out.meta.takenAt;
        return shrink(out.file);
      }).then(function (blob) {
        if (!blob) throw new Error('相片處理失敗');
        f.blob = blob; f.url = URL.createObjectURL(blob); f.ready = true;
        renderCompose();
      }).catch(function (e) {
        S.files.splice(S.files.indexOf(f), 1);
        toast((e && e.message) || '相片處理失敗');
        renderCompose();
      });
    });
    renderCompose();
  }

  /* ---------- 送出與串流 ---------- */
  function readSSE(res, on) {
    var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
    function pump(r) {
      if (r.done) return;
      buf += dec.decode(r.value, { stream: true });
      var i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        var block = buf.slice(0, i), ev = 'message', data = '';
        buf = buf.slice(i + 2);
        block.split('\n').forEach(function (line) {
          if (line.indexOf('event: ') === 0) ev = line.slice(7);
          else if (line.indexOf('data: ') === 0) data += line.slice(6);
        });
        if (data) { try { on(ev, JSON.parse(data)); } catch (_) {} }
      }
      return reader.read().then(pump);
    }
    return reader.read().then(pump);
  }

  // 一則產生中的回覆的事件（live 物件被換掉——換了對話——之後就不再動畫面）
  function handler(live) {
    return function (ev, d) {
      if (ev === 'title') { // 自動標題在回覆結束後才到：對話還是同一個就更新
        S.list.forEach(function (c) { if (c.id === live.conv) c.title = d.title; });
        if (S.conv === live.conv) { S.title = d.title; $title.textContent = d.title; }
        renderList();
        return;
      }
      if (S.live !== live) return;
      var m = live.reply && S.msgs[live.reply];
      switch (ev) {
        case 'meta':
          live.conv = d.conv;
          if (!S.conv) {
            S.conv = d.conv; S.title = d.title;
            S.list.unshift({ id: d.conv, title: d.title, at: Math.floor(Date.now() / 1000) });
            store('rivereye-chat-conv', d.conv);
          }
          if (live.user) S.msgs[d.user] = { id: d.user, parent: live.parent, role: 'user', text: live.text, meta: { ctx: live.ctxs, photos: d.photos || live.keep || [] }, status: 'done' };
          S.msgs[d.reply] = { id: d.reply, parent: d.user, role: 'assistant', text: '', meta: { steps: [] }, status: 'running' };
          live.reply = d.reply;
          S.leaf = d.reply;
          render();
          toBottom();
          return;
        case 'snapshot':
          if (!m) return;
          m.text = d.text || ''; meta(m).steps = d.steps || []; if (d.draft) meta(m).draft = d.draft;
          if (d.locate) geoAnswer(live);
          break;
        case 'locate': // 模型要使用者的位置
          geoAnswer(live);
          return;
        case 'text':
          if (m) { m.text += d.d || ''; readLive(live, m, false); }
          break;
        case 'retract': // 查資料前說的話：從回答拿掉（伺服器另以 step 事件放進過程）
          if (m && d.text && m.text.slice(-d.text.length) === d.text) m.text = m.text.slice(0, m.text.length - d.text.length);
          break;
        case 'step':
          if (!m) return;
          (meta(m).steps = meta(m).steps || [])[d.i] = d.step;
          break;
        case 'draft':
          if (m) meta(m).draft = d;
          break;
        case 'done':
        case 'error':
          if (m) {
            m.status = ev === 'error' ? 'error' : d.status || 'done';
            if (ev === 'error') { meta(m).error = d.code; if (d.text) m.text = d.text; }
            (meta(m).steps || []).forEach(function (x) { if (x && x.state === 'run') x.state = 'fail'; });
            if (m.status === 'done') readLive(live, m, true);
            else if (live.reading && S.reading === m.id) readStop();
          }
          // 等了一陣子的回答好了（或出錯）：使用者多半已移開視線。自己按停止、不在問問河畫面就不震
          if (live.t0 && !root.hidden) {
            if (ev === 'error') buzz('err');
            else if (m && m.status === 'done' && Date.now() - live.t0 >= 10000) buzz('ok');
          }
          S.live = null;
          render();
          refreshList();
          return;
      }
      if (live.reply) renderLive(live.reply);
    };
  }

  function stream(live, res) {
    return readSSE(res, handler(live)).then(function () {
      // 連線結束卻沒收到 done：伺服器可能還在產生（例如網路切換），改用接續
      if (S.live === live && live.reply) { S.live = null; resume(live.reply); }
    }, function () {
      if (S.live === live && live.reply) { S.live = null; setTimeout(function () { if (S.conv === live.conv) resume(live.reply); }, 1500); }
      else if (S.live === live) { S.live = null; toast(ERR.offline); render(); }
    });
  }

  function resume(id) {
    if (S.live) return;
    var live = { reply: id, conv: S.conv };
    S.live = live;
    renderCompose();
    fetch('/api/chat/' + S.conv + '/stream/' + id, { headers: hdrs(), cache: 'no-store' }).then(function (res) {
      if (!res.ok || (res.headers.get('Content-Type') || '').indexOf('text/event-stream') < 0) {
        // 已經結束：重新讀一次對話
        if (S.live === live) S.live = null;
        if (S.conv) openConv(S.conv);
        return;
      }
      return stream(live, res);
    }).catch(function () { if (S.live === live) { S.live = null; render(); } });
  }

  function consented() { return Boolean(load('rivereye-chat-ok')); }

  /* send：新訊息（parent＝目前末端）、編輯（parent＝原訊息的父節點、keep＝原本的相片）、重新產生（regen＋parent＝使用者訊息）。 */
  function send(o) {
    if (S.live || S.wait) return;
    if (!consented()) { pendingSend = o; renderHello(); toast('請先看一下問問河的說明'); toBottom(); return; }
    if (S.status && !S.status.on) { toast(ERR[S.status.reason] || ERR.off); return; }
    var files = o.files || [];
    if (files.some(function (f) { return !f.ready; })) {
      S.wait = true;
      renderCompose();
      Promise.all(files.map(function (f) { return f.job; })).then(function () {
        S.wait = false;
        o.files = files.filter(function (f) { return f.ready; }); // 處理失敗的那張已經提示過，拿掉（否則會一直等下去）
        send(o);
      });
      return;
    }
    var fd = new FormData();
    fd.set('text', o.text || '');
    if (S.conv) fd.set('conv', S.conv);
    if (o.parent) fd.set('parent', String(o.parent));
    if (o.regen) fd.set('regen', '1');
    if (o.ctxs && o.ctxs.length) fd.set('ctx', JSON.stringify(o.ctxs));
    if (o.keep && o.keep.length) fd.set('keep', o.keep.join(','));
    if (files.length) {
      files.forEach(function (f, i) { fd.append('photo', f.blob, 'photo' + i + '.jpg'); });
      fd.set('photo_meta', JSON.stringify(files.map(function (f) { return { lat: f.lat || 0, lon: f.lon || 0, taken: f.taken || 0 }; })));
    }
    var live = { user: !o.regen, parent: o.parent || 0, text: o.text || '', ctxs: o.ctxs || [], keep: o.keep || null, reply: 0, conv: S.conv, t0: Date.now(), voice: Boolean(o.voice) };
    var input = $('chatInput'), ir = !o.regen && input && input.getBoundingClientRect(); // 自己的泡泡從這裡飛上去（enterMsgs）
    flyFrom = ir && ir.width ? { rect: ir, t: Date.now() } : null;
    readStop();
    S.opening++; // 還在載入的舊對話不要蓋掉這則
    S.live = live;
    S.editing = 0;
    renderCompose();
    fetch('/api/chat/send', { method: 'POST', body: fd, headers: hdrs() }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (d) {
          if (S.live === live) S.live = null;
          toast(d.error || ERR[d.code] || ERR.offline);
          if (o.restore) o.restore();
          render();
        });
      }
      return stream(live, res);
    }).catch(function () {
      if (S.live === live) S.live = null;
      toast(ERR.offline);
      if (o.restore) o.restore();
      render();
    });
  }
  var pendingSend = null;

  function submit(spoken) { // spoken：用說的（麥克風放開）——回答要念出來
    if (S.live) { stop(); return; }
    if (S.wait) return;
    var text = $input.value.trim(), files = S.files.slice(), ctxs = S.ctxs.slice();
    if (!text && !files.length && !ctxs.length) { $input.focus(); return; }
    $input.value = ''; grow();
    S.files = []; S.ctxs = [];
    var restore = function () { if (!$input.value) { $input.value = text; grow(); } S.files = files; S.ctxs = ctxs; renderCompose(); };
    send({ text: text, files: files, ctxs: ctxs, parent: S.leaf, restore: restore, voice: spoken === true });
  }

  function stop() {
    readStop();
    var live = S.live;
    if (!live || !live.reply) return;
    fetch('/api/chat/' + live.conv + '/stop/' + live.reply, { method: 'POST', headers: hdrs() }).catch(function () {});
  }

  /* ---------- 點擊 ---------- */
  function onClick(e) {
    var t = e.target;
    var sum = t.closest('.msg-steps > summary'); // 記住過程有沒有打開（串流時整則重畫）
    if (sum) { S.open[Number(sum.closest('.msg').getAttribute('data-id'))] = !sum.parentNode.open; return; }
    var link = t.closest('a[data-chat-link]');
    if (link) { followLink(e, link.getAttribute('href')); return; }
    var code = t.closest('[data-copy-code]');
    if (code) {
      navigator.clipboard.writeText(code.closest('.md-code').querySelector('code').textContent).then(function () { done(code); toast('已複製'); }, function () { toast('無法複製'); });
      return;
    }
    var c = t.closest('[data-c]');
    if (c) {
      var act = c.getAttribute('data-c');
      if (act === 'new') { fresh(); S.ctxs = []; render(); side(false); $input.focus(); }
      else if (act === 'side') side();
      else if (act === 'photo') $('chatPick').click();
      else if (act === 'sources') { if (window.RiverEyeApp) RiverEyeApp.sources('ai'); }
      else if (act === 'guide') { if (window.RiverEyeGuide) RiverEyeGuide.start(); }
      else if (act === 'consent') {
        store('rivereye-chat-ok', '1');
        render();
        if (pendingSend) { var o = pendingSend; pendingSend = null; send(o); }
      }
      return;
    }
    var pre = t.closest('[data-pre]');
    if (pre) { addPre(pre.getAttribute('data-pre')); return; }
    var unpre = t.closest('[data-unpre]');
    if (unpre) { S.ctxs.splice(Number(unpre.getAttribute('data-unpre')), 1); renderPre(); renderHello(); return; }
    var tip = t.closest('[data-tip]');
    if (tip) { tipAsk(tip.getAttribute('data-tip')); return; }
    var unfile = t.closest('[data-unfile]');
    if (unfile) { var f = S.files.splice(Number(unfile.getAttribute('data-unfile')), 1)[0]; if (f && f.url) URL.revokeObjectURL(f.url); renderCompose(); return; }
    var msgEl = t.closest('.msg[data-id]');
    var m = msgEl && S.msgs[Number(msgEl.getAttribute('data-id'))];
    if (!m) return;
    var nav = t.closest('[data-nav]');
    if (nav) {
      var sibs = sortedKids(m.parent, m.role), next = sibs[sibs.indexOf(m) + Number(nav.getAttribute('data-nav'))];
      if (next) { S.leaf = deepest(next.id); render(); saveLeaf(); }
      return;
    }
    var mb = t.closest('[data-m]');
    if (mb) {
      var a = mb.getAttribute('data-m');
      if (a === 'copy') { navigator.clipboard.writeText(m.text).then(function () { done(mb); toast('已複製'); }, function () { toast('無法複製'); }); }
      else if (a === 'say') {
        if (S.reading === m.id) { readStop(); return; }
        if (voice()) voice().unlock();
        var say = readStart(m.id);
        if (say) { say.feed(plain(m.text)); say.end(); }
      }
      else if (a === 'regen') send({ regen: true, parent: m.parent });
      else if (a === 'edit') { S.editing = m.id; render(); var ta = $log.querySelector('.msg-edit'); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
      else if (a === 'cancel') { S.editing = 0; render(); }
      else if (a === 'resend') {
        var text = (msgEl.querySelector('.msg-edit').value || '').trim();
        if (!text) return;
        send({ text: text, parent: m.parent, ctxs: ctxsOf(meta(m)), keep: meta(m).photos || [] });
      }
      return;
    }
    var dbtn = t.closest('[data-d]');
    if (dbtn) draftAction(m, dbtn.closest('.draft'), dbtn.getAttribute('data-d'), dbtn);
  }

  function tipAsk(text) { // 「我附近…」不用先定位：模型需要時會自己要（locate）
    var ctxs = S.ctxs;
    S.ctxs = [];
    send({ text: text, ctxs: ctxs, parent: S.leaf, files: S.files.splice(0) });
  }

  /* 站內連結：地圖點位交給地圖畫面（@＝放圖釘開「這裡是哪裡」），回報開詳情面板，其他交給 app.js 的切換。 */
  function followLink(e, href) {
    var app = window.RiverEyeApp, m;
    if (!app) return;
    if ((m = /^\/map#(@?)(-?[\d.]+),(-?[\d.]+)(?:,(\d+))?/.exec(href))) {
      e.preventDefault();
      var lat = Number(m[2]), lon = Number(m[3]), pin = m[1] === '@';
      app.mapGo({ at: [lat, lon, Number(m[4]) || 16], card: function (live) { if (pin) live.here(lat, lon); else live.focus(lat, lon); } });
      return;
    }
    if ((m = /^\/r\/(\d+)/.exec(href))) { e.preventDefault(); app.openReport(m[1]); }
  }

  /* ---------- 紀錄草稿 ---------- */
  function draftFields(m, card) {
    var d = Object.assign({}, meta(m).draft || {});
    d.tags = Array.prototype.map.call(card.querySelectorAll('.draft-cats input:checked'), function (x) { return x.value; });
    delete d.category;
    d.location = card.querySelector('.draft-loc').value.trim();
    d.description = card.querySelector('.draft-desc').value.trim();
    return d;
  }
  function draftBlobs(d) {
    return Promise.all((d.photos || []).map(function (id) {
      return fetch(photoPath(id), { headers: hdrs() }).then(function (r) { if (!r.ok) throw new Error('讀不到相片'); return r.blob(); });
    }));
  }
  function draftAction(m, card, act, btn) {
    var d = draftFields(m, card), msg = card.querySelector('.draft-msg');
    meta(m).draft = d;
    function say(t) { if (msg) msg.textContent = t; }
    if (act === 'form' || !(d.photos || []).length || d.lat == null) return toForm(d, act === 'form' ? '' : '紀錄需要相片或錄音與位置，已帶到表單');
    var Box = window.RiverEyeOutbox;
    if (!Box) return toForm(d, '');
    card.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    btn.setAttribute('aria-busy', 'true');
    say('送出中…');
    var key = 'rivereye-chat-req-' + m.id, req = load(key) || uid();
    store(key, req);
    draftBlobs(d).then(function (blobs) {
      var auth = window.RiverEyeAuth ? RiverEyeAuth.read() : null;
      var fields = { river: '', river_code: '', basin: '', authority: '', location: d.location || '', category: '', tags: (d.tags || []).slice().sort().join(','), description: d.description || '', contact: '',
        taken_at: d.taken_at ? String(d.taken_at) : '', photo_lat: String(d.lat), photo_lon: String(d.lon), request_id: req };
      return Box.send(fields, blobs.map(function (b, i) { return { blob: b, name: 'photo' + (i + 1) + '.jpg' }; }), auth && auth.token, 180000);
    }).then(function (r) {
      if (r.id) {
        store('rivereye-chat-sent-' + m.id, String(r.id));
        if (!(window.RiverEyeAuth && (RiverEyeAuth.read() || {}).token)) store('rivereye-last-report', JSON.stringify({ id: r.id, category: (d.tags || [])[0] || '', river: d.river || '', lat: d.lat, lon: d.lon }));
        store(key, null);
        renderLive(m.id);
        buzz('ok');
        toast('已送出（#' + r.id + '），審查通過後公開');
        if (window.RiverEyeMascot) RiverEyeMascot.cheer(true); // 和記錄頁送出一樣歡呼
        return;
      }
      buzz('err');
      if (r.retry) return toForm(d, '現在送不出去，已帶到記錄的表單，可以暫存稍後自動送出');
      say(r.error || '送出失敗');
      card.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
      btn.removeAttribute('aria-busy');
    }).catch(function (err) {
      buzz('err');
      say((err && err.message) || '送出失敗');
      card.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
      btn.removeAttribute('aria-busy');
    });
  }
  function toForm(d, note) {
    draftBlobs(d).catch(function () { return []; }).then(function (blobs) {
      var files = blobs.map(function (b, i) { return new File([b], 'photo' + (i + 1) + '.jpg', { type: 'image/jpeg', lastModified: Date.now() }); });
      if (window.RiverEyeApp) RiverEyeApp.show('report', { push: true });
      document.dispatchEvent(new CustomEvent('rivereye:report-fill', { detail: { files: files, tags: d.tags || (d.category ? [d.category] : []), lat: d.lat, lon: d.lon, location: d.location, description: d.description, taken: d.taken_at || 0 } }));
      if (note) toast(note);
    });
  }

  /* ---------- 對外 ---------- */
  function status() {
    clearTimeout(S.statusT);
    return api('/api/chat/status').then(function (s) { S.status = s; render(); }).catch(function () { S.status = { on: false, reason: 'offline' }; render(); })
      .then(function () { if (S.status.reason === 'offline') S.statusT = setTimeout(status, 30000); }); // 連不上時每 30 秒再問，恢復了就能送
  }
  function show() {
    loadSources();
    if (!S.built) {
      build();
      var saved = load('rivereye-chat-conv') || '';
      status();
      refreshList();
      loadMine();
      if (/^[0-9a-f]{32}$/.test(saved)) openConv(saved); else render(); // 舊版存的是流水號：不再接受
    } else {
      root.style.removeProperty('--kb');
      renderCompose(); // 前提的來源（地圖視野、最近看的河、回報）可能在別的畫面變了
      $scroll.scrollTop = S.scroll;
    }
    var M = window.RiverEyeMotion; // 開場白的建議依序浮上
    if (M) M.stagger(document.querySelectorAll('#chatHello .chip-btn'), { delay: 120, step: 40 });
  }
  function hide() { if (S.built) S.scroll = $scroll.scrollTop; readStop(); } // 離開問問河就不念了

  /* ask：從網站其他地方帶著情境打開問問河。prompt＋send＝直接問；否則把情境放在輸入框上方，給對應的建議問題。 */
  function ask(o) {
    o = o || {};
    if (!S.built) show();
    if (S.live || S.conv) fresh();
    S.ctxs = o.ctx ? [o.ctx] : [];
    S.files = [];
    render();
    if (o.files && o.files.length) addFiles(o.files);
    if (o.prompt && o.send) {
      var ctxs = S.ctxs;
      S.ctxs = [];
      send({ text: o.prompt, ctxs: ctxs, files: S.files.splice(0), parent: 0, voice: Boolean(o.voice) });
    } else if (o.prompt) { $input.value = o.prompt; grow(); }
  }

  window.RiverEyeChat = { show: show, hide: hide, ask: ask };
})();
