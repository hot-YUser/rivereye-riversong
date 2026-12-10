/* story.js：河川故事（/story/網址代碼；/story 是故事總覽，window.RiverEyeStory）。標題不綁河：河川是選填的標籤（river、basin），
 * 有標籤才有整條河高亮、河川名片的即時資料、「聽著讀」的預設錄音與導覽，故事也會出現在那條河的名片上。內容在後台寫、存資料庫（/api/stories），文件格式見 rich.go／rich.js：
 * 封面（相片、標題、副標、封面的地圖）＋自由排列的區塊，像 Word 一樣：
 *   一般區塊連在一起排成文章（.story-article，全幅排版，相片可以加寬、滿版）。
 *   章名（chapter：時代、章名、可選的章節封面）是選用的段落樣式，給錨點與章節列。
 *   地圖敘事（scrolly）是選用的區塊：一張固定的地圖配一張張步驟卡，每一步有自己的地圖狀態（at 視野、year 年份或 base 底圖、river 整條河高亮、pins 標記點；
 *     沒寫就沿用上一步），閱讀線上的那一步決定地圖。連續的地圖敘事（中間只有沒封面的章名）併成一段，地圖不中斷。
 * 沒有地圖敘事就沒有地圖；有的話頁面上只有一張：讀到哪一段地圖敘事，就搬到那一段的固定區。地圖不能拖動，點了交給主地圖。
 * 「聽著讀」播放這條河附近的錄音：故事指定的（sound），沒有或放不出來就用名片資料裡第一段可播放的。
 * mount(el, story, {preview}) 給後台預覽：草稿裡「先不公開」的區塊半透明顯示。 */
(function () {
  'use strict';
  var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var R = window.RiverEyeRich;
  function noop() {}
  function esc(value) { return R.esc(value); }
  function app() { return window.RiverEyeApp; }
  function rv() { return window.RiverEyeRiver; }
  function url(slug) { return '/story/' + encodeURIComponent(slug); }
  function store(key, value) { try { if (value === undefined) return JSON.parse(localStorage.getItem(key) || 'null'); localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} return null; }
  function json(r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); }

  /* 故事清單（首頁、河川名片的入口卡片）；離線時用上次的。 */
  var loading = null;
  function load() {
    if (!loading) {
      loading = fetch('/api/stories').then(json).then(function (d) {
        store('rivereye-stories', d.stories || []);
        return d.stories || [];
      }, function (error) {
        var last = store('rivereye-stories');
        return last || Promise.reject(error);
      });
      loading.then(function () { setTimeout(function () { loading = null; }, 60000); }, function () { loading = null; });
    }
    return loading;
  }
  /* 一篇故事；離線時用最近讀過的那一篇。 */
  function get(slug) {
    return fetch(url(slug).replace('/story/', '/api/stories/')).then(json).then(function (d) {
      store('rivereye-story', d);
      return d;
    }, function (error) {
      var last = store('rivereye-story');
      if (last && last.slug === slug) return last;
      return Promise.reject(error);
    });
  }

  /* 入口卡片：box 裡放這條河的故事（沒給河名＝首頁：最前面兩篇，更多時連到總覽）。 */
  function tagsOf(s) {
    var out = [], list = s && Array.isArray(s.rivers) ? s.rivers : [];
    if (s && s.river) out.push(s.river);
    list.forEach(function (r) { if (r && out.indexOf(r) < 0) out.push(r); });
    return out;
  }
  function cardHTML(s) {
    var tags = tagsOf(s);
    return '<a class="story-card" href="' + url(s.slug) + '">' + (s.img ? R.img(s.img, '(min-width: 960px) 680px, 100vw') : '')
      + '<span class="story-card-text"><small>河川故事' + (tags.length ? '・' + esc(tags.join('・')) : '') + '</small><b>' + esc(s.title) + '</b><span>' + esc(s.sub) + '</span></span>'
      + '<span class="story-card-go">讀故事<span class="i i-chevron"></span></span></a>';
  }
  function cardInto(box, name) {
    if (!box) return;
    load().then(function (list) {
      var mine = list.filter(function (s) { return !name || tagsOf(s).indexOf(name) >= 0; }), shown = name ? mine : mine.slice(0, 2);
      box.innerHTML = shown.map(cardHTML).join('') + (mine.length > shown.length ? '<a class="story-all" href="/story">全部 ' + mine.length + ' 篇河川故事<span class="i i-chevron"></span></a>' : '');
      box.hidden = !mine.length;
    }).catch(function () { box.hidden = true; });
  }
  /* 故事總覽（/story）：全部已發布的故事。 */
  function index(el) {
    if (S) stop();
    el.innerHTML = '<div class="story-index"><h1 class="screen-title screen-head">河川故事</h1><div class="story-list"><span class="skel skel--w60"></span><span class="skel"></span></div></div>';
    document.title = '河川故事｜聽見河唱';
    load().then(function (list) {
      if (!el.isConnected) return;
      el.querySelector('.story-list').innerHTML = list.map(cardHTML).join('') || '<p class="story-off">還沒有故事</p>';
    }, function () {
      el.querySelector('.story-list').innerHTML = '<p class="story-off">' + (navigator.onLine === false ? '離線中，連線後再試' : '故事暫時載不到') + '</p>';
    });
  }

  /* ---------- 一篇故事 ---------- */
  var S = null; // { story, el, river, basin, sound, cover, chapters, steps:[{ el, st, ch }], stage, ctrl, io, shown, want, audio… }
  var STAGE = '<div class="story-stage"></div>';

  function render(el, story, opts) {
    if (S) stop();
    opts = opts || {};
    var doc = story.doc || {}, attrs = doc.attrs || {}, nodes = doc.content || [], coverNode = nodes[0] || {};
    var cv = coverNode.attrs || {}, title = R.plain((coverNode.content || [])[0]), sub = R.plain((coverNode.content || [])[1]);
    var c = R.ctx({ preview: opts.preview, river: attrs.river, basin: attrs.basin });
    S = { story: story, el: el, slug: story.slug, title: title, sub: sub, river: attrs.river || '', basin: attrs.basin || '', sound: attrs.sound,
      cover: cv.map || {}, chapters: [], steps: [], ctrl: null, shown: '', want: null, seq: 0, lines: null, audio: null, playing: false, profile: null, preview: !!opts.preview };
    var html = '', run = null, flow = '', state = S.cover, ci = -1, list = nodes.slice(1).filter(function (n) { return S.preview || !(n.attrs && n.attrs.hidden); });
    function closeFlow() { // 連在一起的一般區塊＝一段文章
      if (flow) html += '<div class="story-article rich" data-a="' + ci + '">' + flow + '</div>';
      flow = '';
    }
    function closeRun() {
      closeFlow();
      if (run !== null) html += '<div class="story-scrolly">' + STAGE + '<div class="story-flow">' + run + '</div></div>';
      run = null;
    }
    list.forEach(function (n, k) {
      var a = n.attrs || {}, hid = S.preview && a.hidden ? ' is-hidden' : '';
      if (n.type === 'chapter') {
        closeFlow();
        ci = S.chapters.length;
        var name = R.plain(n);
        S.chapters.push({ id: a.id, era: a.era, title: name });
        var head = (a.era ? '<p class="story-era">' + esc(a.era) + '</p>' : '') + (name ? '<h2>' + esc(name) + '</h2>' : '');
        var next = list[k + 1];
        if (a.img) { // 章節封面：滿版相片壓上章名，打斷地圖敘事
          closeRun();
          html += '<header class="story-ch-cover' + hid + '" id="story-' + esc(a.id) + '" data-a="' + ci + '">' + R.img(a.img, '100vw') + '<div class="story-ch-cover-text">' + head + '</div>' + R.credit(a.img) + '</header>';
        } else if (next && next.type === 'scrolly') { // 緊接地圖敘事：章名放進那一段，地圖不中斷
          if (run === null) run = '';
          run += '<header class="story-ch-head' + hid + '" id="story-' + esc(a.id) + '" data-a="' + ci + '">' + head + '</header>';
        } else {
          closeRun();
          html += '<header class="story-ch-head is-solo' + hid + '" id="story-' + esc(a.id) + '" data-a="' + ci + '">' + head + '</header>';
        }
      } else if (n.type === 'scrolly') {
        closeFlow();
        if (run === null) run = '';
        (n.content || []).forEach(function (step) {
          var sa = step.attrs || {};
          if (sa.map) state = sa.map;
          var body = R.blocks(step.content, c);
          if (!body) return;
          S.steps.push({ st: state, ch: ci });
          run += '<div class="story-step rich' + hid + (S.preview && sa.hidden ? ' is-hidden' : '') + '" data-i="' + (S.steps.length - 1) + '">' + body + '</div>';
        });
      } else {
        if (run !== null) closeRun();
        flow += R.blocks([n], c);
      }
    });
    closeRun();
    var at = story.published_at ? new Date(story.published_at * 1000) : null;
    var tagHTML = tagsOf(attrs).map(function (t) {
      return t === S.river
        ? '<a class="story-tag" href="/river/' + encodeURIComponent(S.river) + (S.basin ? '?basin=' + encodeURIComponent(S.basin) : '') + '">' + esc(t) + '</a>'
        : '<span class="story-tag">' + esc(t) + '</span>';
    }).join('');
    el.innerHTML = '<header class="story-hero">' + (cv.img ? R.img(cv.img, '100vw') : '')
      + '<div class="story-hero-text"><p class="story-kicker">河川故事' + tagHTML + '</p><h1>' + esc(title) + '</h1>' + (sub ? '<p class="story-sub">' + esc(sub) + '</p>' : '')
      + '<div class="story-hero-acts">' + (S.river || (S.sound && S.sound.audio) ? '<button type="button" class="btn btn--primary" data-st="listen" aria-pressed="false"><span class="i i-sound"></span>聽著讀</button>' : '')
      + '<button type="button" class="btn btn--secondary" data-st="share" aria-label="分享"><span class="i i-share"></span></button></div>'
      + '<p class="story-listening" hidden></p></div>' + (cv.img && cv.img.by ? R.credit(cv.img) : '') + '</header>'
      + html
      + '<footer class="story-end">' + (c.notes.length ? '<h2>出處</h2>' + R.notes(c) : '')
      + '<p>相片、錄音與歷史地圖依各自的授權使用，署名標在原處。' + (at ? '更新於 ' + at.getFullYear() + '-' + String(at.getMonth() + 1).padStart(2, '0') + '-' + String(at.getDate()).padStart(2, '0') + '。' : '') + '</p>'
      + (S.preview ? '' : '<p class="story-more" hidden><a href="/story">更多河川故事<span class="i i-chevron"></span></a></p>') + '</footer>';
    el.querySelectorAll('.story-step').forEach(function (node, k) { S.steps[k].el = node; });
    S.stage = document.createElement('div');
    S.stage.className = 'story-stage-in';
    S.stage.innerHTML = '<div class="story-map"></div><nav class="story-rail" aria-label="章節">' + S.chapters.map(function (ch, ci) {
      return ch.era || ch.title ? '<button type="button" data-ch="' + ci + '">' + esc(ch.era || ch.title) + '</button>' : '';
    }).join('') + '</nav><div class="story-tools">' + (S.river || (S.sound && S.sound.audio) ? '<button type="button" class="map-btn story-listen" data-st="listen" aria-pressed="false" aria-label="聽著讀"><span class="i i-sound"></span></button>' : '')
      + '<button type="button" class="map-btn" data-st="explore" aria-label="在地圖上探索"><span class="i i-expand"></span></button></div><span class="story-year" hidden></span>';
    var first = el.querySelector('.story-stage');
    if (first) first.appendChild(S.stage);
    el.onclick = click;
    R.bind(el);
    var M = window.RiverEyeMotion; // 進故事：封面的標題逐字浮上、相片慢慢退開；章名與段落捲到才浮上（只播一次）
    if (M && !S.preview && !M.calm()) {
      var h1 = el.querySelector('.story-hero h1'), photo = el.querySelector('.story-hero > img');
      h1.innerHTML = Array.from(h1.textContent).map(function (c) { return /\s/.test(c) ? c : '<span>' + esc(c) + '</span>'; }).join('');
      M.stagger(h1.children, { delay: 120, step: 45, max: 40, duration: 560, frames: [{ opacity: 0, transform: 'translateY(45%)' }, { opacity: 1, transform: 'none' }] });
      M.stagger(el.querySelectorAll('.story-kicker, .story-sub, .story-hero-acts'), { delay: 280, step: 70 });
      if (photo) M.go(photo, [{ transform: 'scale(1.12)' }, { transform: 'none' }], { duration: 1400, easing: M.E.out });
      M.seen(el.querySelectorAll('.story-ch-head, .story-ch-cover-text, .story-step, .story-article > *, .story-end > *'));
    }
    if (!S.preview) load().then(function (list) { var more = el.querySelector('.story-more'); if (more && list.length > 1) more.hidden = false; }, noop);
    observe();
    live();
    if (first) buildMap();
  }

  /* ---------- 閱讀線：上方固定地圖的下面（手機）或畫面中間（桌機）那一條線碰到的步 ---------- */
  var timer = 0;
  function observe() {
    if (S.io) S.io.disconnect();
    if (!window.IntersectionObserver) return;
    var stage = S.el.querySelector('.story-stage'), vh = window.innerHeight, wide = window.matchMedia('(min-width: 960px)').matches;
    var top = wide || !stage ? 0 : stage.offsetHeight + parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--appbar-h') || 56);
    var y = Math.round(top + (vh - top) * (wide ? 0.5 : 0.35));
    S.io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        if (e.target.hasAttribute('data-i')) activate(+e.target.getAttribute('data-i'));
        else rail(+e.target.getAttribute('data-a')); // 文章段落、章名：只換章節
      });
    }, { rootMargin: -y + 'px 0px ' + -(vh - y - 1) + 'px 0px' });
    S.steps.forEach(function (x) { S.io.observe(x.el); });
    S.el.querySelectorAll('[data-a]').forEach(function (n) { S.io.observe(n); });
    var hero = S.el.querySelector('.story-hero');
    hero.setAttribute('data-i', '-1'); // 捲回封面：回到封面的地圖
    S.io.observe(hero);
  }
  window.addEventListener('resize', function () { if (S && S.el.isConnected && !S.el.closest('[hidden]')) observe(); });
  function rail(ci) {
    S.stage.querySelectorAll('.story-rail [data-ch]').forEach(function (b) { b.setAttribute('aria-current', String(+b.getAttribute('data-ch') === ci)); });
  }
  function activate(i) {
    var x = i < 0 ? { st: S.cover, ch: -1 } : S.steps[i];
    if (!x) return;
    S.steps.forEach(function (y, k) { y.el.classList.toggle('is-on', k === i); });
    rail(x.ch);
    if (x.el) { // 地圖搬到這一步所在的那一段
      var stage = x.el.closest('.story-scrolly').querySelector('.story-stage');
      if (stage && S.stage.parentNode !== stage) {
        stage.appendChild(S.stage);
        if (S.ctrl) S.ctrl.map.invalidateSize();
      }
    }
    clearTimeout(timer);
    timer = setTimeout(function () { apply(x.st); }, calm ? 0 : 160); // 捲得快時只套最後停下的那一步
  }

  /* ---------- 地圖 ---------- */
  function buildMap() {
    var box = S.stage.querySelector('.story-map'), c = S.cover.at || [23.7, 120.95, 7], mine = S;
    if (!window.RiverEyeMap) return;
    RiverEyeMap.create(box, { view: { lat: c[0], lon: c[1], z: c[2] }, remember: false, bare: true, base: S.cover.base || 'photo' }).then(function (ctrl) {
      if (S !== mine) { ctrl.destroy(); return; }
      S.ctrl = ctrl;
      ctrl.map.on('click', explore);
      apply(S.want || S.cover);
    }, function () { box.classList.add('is-off'); });
  }
  function shape() {
    if (!S.lines) S.lines = fetch('/api/rivers/shape?name=' + encodeURIComponent(S.river) + '&basin=' + encodeURIComponent(S.basin)).then(json).then(function (d) { return d.lines; });
    S.lines.catch(function () { S.lines = null; });
    return S.lines;
  }
  function apply(st) {
    S.want = st;
    var key = JSON.stringify(st);
    if (!S.ctrl || key === S.shown || S.el.closest('[hidden]')) return;
    S.shown = key;
    var ctrl = S.ctrl, m = ctrl.map, at = st.at, mine = ++S.seq;
    if (at) {
      if (calm) m.setView([at[0], at[1]], at[2], { animate: false });
      else m.flyTo([at[0], at[1]], at[2], { duration: 1.1 });
    }
    var old = st.year || /^y:/.test(st.base || '');
    if (old) year(st.year ? st.year + ' 年' : '歷史地圖', true); // 歷史圖磚要一兩秒：年份先出來並顯示處理中，載好換成圖名
    (st.year ? ctrl.year(st.year, at) : ctrl.base(st.base || 'photo')).then(function (name) {
      if (mine === S.seq) year(old ? name : '');
    }, function () { if (mine === S.seq) { ctrl.base('photo').catch(noop); year(''); } });
    if (st.river && S.river) shape().then(function (lines) { if (mine === S.seq && lines) ctrl.highlight(lines); }, noop);
    else ctrl.highlight(null);
    pins(st.pins || []);
  }
  /* 標記點（淨溪集合點這類地點）：常駐的小標籤。 */
  function pins(list) {
    if (S.pinLayer) { S.pinLayer.remove(); S.pinLayer = null; }
    if (!list.length || !window.L) return;
    S.pinLayer = L.layerGroup(list.map(function (p) {
      return L.marker([p.at[0], p.at[1]], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'story-pin', html: '<span>' + esc(p.t) + '</span>', iconSize: null }) });
    })).addTo(S.ctrl.map);
  }
  function year(name, busy) {
    var tag = S.stage.querySelector('.story-year');
    tag.textContent = name;
    tag.hidden = !name;
    tag.classList.toggle('is-busy', Boolean(busy));
  }
  /* 交給主地圖：同樣的視野；看的是歷史圖就換成同一張。 */
  function explore() {
    if (!S.ctrl || S.preview) return;
    var c = S.ctrl.map.getCenter(), z = S.ctrl.map.getZoom(), st = S.want || {};
    app().mapGo({ at: [c.lat, c.lng, z], card: function (api) {
      if (st.year && api.year) api.year(st.year).catch(noop);
      else if (/^y:/.test(st.base || '') && api.base) api.base(st.base).catch(noop);
    } });
  }

  /* ---------- 即時資料：河川名片的同一份資料（前端共用十分鐘） ---------- */
  function live() {
    var mine = S, nodes = S.el.querySelectorAll('[data-live]');
    function drop(n) { var step = n.closest('.story-step'); (step || n).hidden = true; }
    if (nodes.length && !S.river) { nodes.forEach(drop); return; } // 此刻的資料取自河川名片：沒綁河就不顯示
    if (!nodes.length || !rv() || !rv().profile) return;
    rv().profile(S.river, S.basin).then(function (p) {
      if (S !== mine) return;
      S.profile = p;
      nodes.forEach(function (n) {
        var k = n.getAttribute('data-live'), html = rv().part(p, k);
        // 這條河沒有這類資料：整步不顯示（水質那步的文字講的是採樣，沒有 RPI 測站也不顯示——伺服器剛啟動時環境部資料還在載）
        if (!html || (k === 'quality' && !((p.quality || {}).rpi || []).length)) { drop(n); return; }
        n.innerHTML = html;
        rv().bind(n, p);
      });
    }, function () {
      if (S !== mine) return;
      nodes.forEach(function (n) { n.innerHTML = '<p class="story-off">' + (navigator.onLine === false ? '離線中，連線後再看此刻的資料' : '此刻的資料暫時載不到') + '</p>'; });
    });
  }

  /* ---------- 聽著讀 ---------- */
  function soundOf() {
    var a = S.sound;
    if (a && a.audio && !S.soundFailed) return a;
    var list = ((S.profile || {}).eco || {}).sounds || [];
    return list.filter(function (x) { return x.audio; })[0] || null;
  }
  function listen() {
    if (S.playing) { S.audio.pause(); return; }
    var x = soundOf();
    if (!x) {
      if (!S.profile && rv() && S.river) { rv().profile(S.river, S.basin).then(function (p) { S.profile = p; if (soundOf()) listen(); else say(); }, say); return; }
      say();
      return;
    }
    if (!S.audio || S.audio.getAttribute('data-src') !== x.audio) {
      if (S.audio) S.audio.pause();
      var au = S.audio = new Audio(x.audio);
      au.setAttribute('data-src', x.audio);
      au.loop = true;
      au.volume = 0.7;
      au.addEventListener('play', function () { if (S && S.audio === au) { S.playing = true; sync(x); } });
      au.addEventListener('pause', function () { if (S && S.audio === au) { S.playing = false; sync(x); } });
      au.addEventListener('error', function () {
        if (!S || S.audio !== au) return;
        S.playing = false;
        sync(x);
        if (x === S.sound) { S.soundFailed = true; listen(); } else say();
      });
    }
    var p = S.audio.play();
    if (p && p.catch) p.catch(noop);
  }
  function say() { if (app()) app().toast(navigator.onLine === false ? '離線中，連線後才能聽' : '這條河的聲音暫時放不出來'); }
  function sync(x) {
    S.el.querySelectorAll('[data-st="listen"]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(S.playing));
      var ic = b.querySelector('.i');
      ic.className = 'i ' + (S.playing ? 'i-pause' : 'i-sound');
      if (b.classList.contains('btn')) b.lastChild.textContent = S.playing ? '停止' : '聽著讀';
    });
    var line = S.el.querySelector('.story-listening');
    line.hidden = !S.playing;
    if (S.playing) line.innerHTML = '正在聽：' + esc(x.name || x.sci || '') + '・' + esc(x.by || '') + '・' + esc(x.lic || '保留所有權利')
      + (R.href(x.page) ? '・<a href="' + esc(R.href(x.page)) + '" target="_blank" rel="noopener">' + (/xeno-canto/.test(x.page) ? 'xeno-canto' : 'iNaturalist') + '</a>' : '');
  }
  // 故事裡的其他錄音（「聽見」那一步）開始播放時，背景的聲音先停
  document.addEventListener('play', function (event) { if (S && S.audio && event.target !== S.audio && S.playing) S.audio.pause(); }, true);

  /* ---------- 點擊 ---------- */
  function click(event) {
    var t = event.target, b = t.closest('[data-st]');
    if (b) {
      var what = b.getAttribute('data-st');
      if (what === 'listen') listen();
      else if (what === 'explore') explore();
      else if (S.preview) return;
      else if (what === 'tour' && rv()) rv().tour(S.river, S.basin);
      else if (what === 'ask') app().ask({ ctx: { kind: 'river', river: S.river, basin: S.basin } });
      else if (what === 'share') share();
      return;
    }
    var q = t.closest('[data-ask]');
    if (q) { if (!S.preview) app().ask({ ctx: { kind: 'river', river: S.river, basin: S.basin }, prompt: q.getAttribute('data-ask'), send: true }); return; }
    var ch = t.closest('[data-ch]');
    if (ch) chapter((S.chapters[+ch.getAttribute('data-ch')] || {}).id);
  }
  function chapter(id) {
    var head = id && document.getElementById('story-' + id);
    if (head) head.scrollIntoView({ behavior: calm ? 'auto' : 'smooth' });
  }
  function share() {
    var link = location.origin + url(S.slug);
    if (navigator.share) { navigator.share({ title: S.title + '｜河川故事｜聽見河唱', url: link }).catch(noop); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(link).then(function () { app().toast('已複製連結'); }, noop);
  }

  function stop() {
    if (S.audio) S.audio.pause();
    if (S.io) S.io.disconnect();
    if (S.ctrl) S.ctrl.destroy();
    S = null;
  }

  /* show(el, 網址代碼, #章節)：同一篇再次顯示時只對齊地圖與跳章節。 */
  function show(el, slug, hash) {
    var id = (hash || '').replace(/^#/, '');
    if (!slug) { index(el); return; }
    if (S && S.el === el && S.slug === slug && !S.preview) {
      if (S.ctrl) S.ctrl.map.invalidateSize();
      observe();
      if (S.want) { S.shown = ''; apply(S.want); }
      if (id) chapter(id);
      return;
    }
    if (S) stop();
    if (window.RiverEyeMascot) RiverEyeMascot.leave(true); // 從清單點進文章：秧仔從站的地方揮手離場
    el.innerHTML = '<div class="story-hero is-skel"><div class="story-hero-text"><span class="skel skel--w60"></span><span class="skel"></span></div></div>';
    get(slug).then(function (story) {
      if (!el.isConnected) return;
      render(el, story);
      document.title = S.title + '｜河川故事｜聽見河唱';
      if (id) chapter(id);
    }, function (error) {
      el.innerHTML = '<p class="story-off">' + (/404/.test(error && error.message) ? '還沒有這篇故事' : navigator.onLine === false ? '離線中，連線後再試' : '故事暫時載不到') + '</p>';
    });
  }
  /* 離開故事畫面：聲音停下（地圖與捲動位置留著，回來接著讀）。 */
  function hide() { if (S && S.audio) S.audio.pause(); }
  /* 後台預覽：直接給文件（草稿），先不公開的區塊半透明。 */
  function mount(el, story, opts) {
    render(el, story, opts);
    return { destroy: function () { if (S && S.el === el) stop(); } };
  }

  window.RiverEyeStory = { show: show, hide: hide, cardInto: cardInto, load: load, mount: mount };
})();
