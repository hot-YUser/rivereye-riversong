/* admin-editor.js：故事編輯器與公告編輯器（window.RiverEyeEditor）。核心是 ProseMirror（public/vendor/prosemirror.js，只在後台載入）；
 * 文件就是 ProseMirror 的 JSON，規格與伺服器的 rich.go、前台的 rich.js 一一對應（存檔前伺服器再驗一次）。
 * 故事像 Word 一樣自由：封面之後直接寫，章名是段落樣式之一、地圖敘事是可插入的區塊，都不預設、不強迫。
 * 兩種模式、同一份文件、切換是瞬間的：
 *   在版面上寫（page）：編輯區就是故事頁的樣子（封面、文章、章名、地圖敘事的步驟卡），桌機右側的地圖跟著游標所在的那一步換。
 *   左寫右看（split）：左邊是精簡的條列，右邊是 story.js 的即時預覽（iframe，可以切手機／電腦寬度、淺色／深色）。
 * 文字格式在工具列（桌機黏在上方、手機停在鍵盤上方）；「＋ 插入」加相片版型與其他區塊；相片、地圖、數字重點…點了開對話框設定。
 * 停手 2 秒自動存草稿（帶版號，別處改過回 409 時讓人選重新載入或覆蓋）；Ctrl＋S 立刻存。
 * story(容器, 故事, {saved}) → {flush, saving, dirty, destroy}；note(容器, 內文) → {doc, dirty, clean, destroy}（公告：只有文字與相片，由頁面的按鈕存）。 */
(function () {
  'use strict';
  var A = window.RiverEyeAdmin, esc = A.esc;
  var PM, R, S = null;
  var coarse = matchMedia('(pointer: coarse)').matches;

  /* ---------- schema（與 rich.go 的 richNodes 一致；預設值也一致） ---------- */
  var SCHEMAS = null;
  function schemas() {
    if (SCHEMAS) return SCHEMAS;
    function at(o) { return Object.assign({ hidden: { default: false } }, o || {}); }
    function cls(base, n) { return base + (n.attrs.hidden ? ' is-hidden' : ''); }
    function center(n) { return n.attrs.align === 'center' ? ' is-center' : ''; }
    function atom(group, attrs, name) {
      var a = {};
      Object.keys(attrs).forEach(function (k) { a[k] = { default: attrs[k] }; });
      return { group: group, atom: true, draggable: true, selectable: true, attrs: at(a),
        toDOM: function (n) { return ['div', { 'data-ed': name, 'data-attrs': JSON.stringify(n.attrs) }]; },
        parseDOM: [{ tag: 'div[data-ed="' + name + '"]', getAttrs: function (d) { try { return JSON.parse(d.getAttribute('data-attrs')); } catch (_) { return false; } } }] };
    }
    var TB = 'block noteblock sideblock';
    var nodes = {
      story: { content: 'cover (block | chapter | scrolly)*', attrs: { river: { default: '' }, basin: { default: '' }, rivers: { default: [] }, sound: { default: null } } },
      note: { content: 'noteblock*' },
      cover: { content: 'title subtitle', isolating: true, attrs: { img: { default: null }, map: { default: null } }, toDOM: function () { return ['header', { class: 'ed-cover' }, 0]; } },
      title: { content: 'text*', marks: '', defining: true, toDOM: function () { return ['h1', { class: 'ed-title' }, 0]; } },
      subtitle: { content: 'text*', marks: '', defining: true, toDOM: function () { return ['p', { class: 'ed-sub' }, 0]; } },
      scrolly: { content: 'step+', isolating: true, attrs: at(), toDOM: function (n) { return ['div', { class: cls('ed-section is-scrolly', n) }, 0]; } },
      step: { content: 'block+', isolating: true, attrs: at({ map: { default: null } }), toDOM: function (n) { return ['div', { class: cls('story-step rich', n) }, 0]; } },
      paragraph: { group: TB, content: 'inline*', attrs: at({ align: { default: 'left' } }),
        toDOM: function (n) { return ['p', { class: cls('r-p' + center(n), n) }, 0]; }, parseDOM: [{ tag: 'p' }] },
      chapter: { content: 'text*', marks: '', defining: true, attrs: at({ id: { default: '' }, era: { default: '' }, img: { default: null } }), // 章名：只在最上層的段落樣式
        toDOM: function (n) { return ['h2', { class: cls('ed-chtitle', n), 'data-era': n.attrs.era, 'data-img': n.attrs.img ? JSON.stringify(n.attrs.img) : '' }, 0]; },
        parseDOM: [{ tag: 'h2.ed-chtitle', priority: 60, getAttrs: function (d) { var img = null; try { img = JSON.parse(d.getAttribute('data-img') || 'null'); } catch (_) {} return { era: d.getAttribute('data-era') || '', img: imgOK(img) ? img : null }; } }] },
      heading: { group: TB, content: 'inline*', defining: true, attrs: at({ level: { default: 2 }, align: { default: 'left' } }),
        toDOM: function (n) { return [n.attrs.level === 3 ? 'h4' : 'h3', { class: cls('r-h' + center(n), n) }, 0]; },
        parseDOM: [{ tag: 'h1', attrs: { level: 2 } }, { tag: 'h2', attrs: { level: 2 } }, { tag: 'h3', attrs: { level: 2 } }, { tag: 'h4', attrs: { level: 3 } }, { tag: 'h5', attrs: { level: 3 } }, { tag: 'h6', attrs: { level: 3 } }] },
      bullet_list: { group: TB, content: 'list_item+', attrs: at(), toDOM: function (n) { return ['ul', { class: cls('r-list', n) }, 0]; }, parseDOM: [{ tag: 'ul' }] },
      ordered_list: { group: TB, content: 'list_item+', attrs: at({ order: { default: 1 } }),
        toDOM: function (n) { return ['ol', { class: cls('r-list', n), start: n.attrs.order }, 0]; },
        parseDOM: [{ tag: 'ol', getAttrs: function (d) { return { order: Math.max(1, Math.min(9999, +d.getAttribute('start') || 1)) }; } }] },
      list_item: { content: 'paragraph (paragraph | bullet_list | ordered_list)*', defining: true, toDOM: function () { return ['li', 0]; }, parseDOM: [{ tag: 'li' }] },
      quote: { group: TB, content: 'paragraph+', defining: true, attrs: at({ who: { default: '' } }), toDOM: function (n) { return ['blockquote', { class: cls('story-quote', n) }, 0]; }, parseDOM: [{ tag: 'blockquote' }] },
      photo: atom('block noteblock', { img: null, size: 'column', wrap: 'm' }, 'photo'),
      gallery: atom('block noteblock', { kind: 'pair', items: [], cap: '', size: 'column' }, 'gallery'),
      compare: atom('block', { a: null, b: null, labels: ['', ''], cap: '', size: 'column' }, 'compare'),
      overlay: { group: 'block', content: 'paragraph+', isolating: true, attrs: at({ img: { default: null }, pos: { default: 'bottom' } }), toDOM: function () { return ['figure', { class: 'r-overlay' }, 0]; } },
      side: { group: 'block', content: 'sideblock+', isolating: true, attrs: at({ img: { default: null }, side: { default: 'left' } }), toDOM: function () { return ['div', { class: 'r-side' }, 0]; } },
      timeline: { group: 'block', content: 'moment+', attrs: at(), toDOM: function (n) { return ['ol', { class: cls('r-timeline', n) }, 0]; } },
      moment: { content: 'paragraph+', isolating: true, attrs: { when: { default: '' } }, toDOM: function () { return ['li', 0]; } },
      stats: atom('block', { items: [], src: null }, 'stats'),
      divider: atom('block noteblock', { kind: 'line' }, 'divider'),
      video: atom('block noteblock', { yt: '', start: 0, cap: '' }, 'video'),
      chart: atom('block', { title: '', unit: '', rows: [], src: null }, 'chart'),
      live: atom('block', { part: 'now' }, 'live'),
      ask: atom('block', { q: [] }, 'ask'),
      act: atom('block', {}, 'act'),
      text: { group: 'inline' },
      hard_break: { inline: true, group: 'inline', selectable: false, toDOM: function () { return ['br']; }, parseDOM: [{ tag: 'br' }] },
      footnote: { inline: true, group: 'inline', atom: true, attrs: { t: { default: '' }, u: { default: '' } },
        toDOM: function (n) { return ['sup', { class: 'r-fn ed-fn', title: n.attrs.t }, '[註]']; } },
    };
    var marks = {
      link: { attrs: { href: {} }, inclusive: false,
        toDOM: function (m) { return ['a', { href: m.attrs.href, class: 'ed-link', title: m.attrs.href }, 0]; },
        parseDOM: [{ tag: 'a[href]', getAttrs: function (d) { var u = R.href(d.getAttribute('href')); return u ? { href: u } : false; } }] },
      color: { attrs: { color: { default: 'red' } }, toDOM: function (m) { return ['span', { class: 'tc-' + m.attrs.color }, 0]; },
        parseDOM: [{ tag: 'span[class^="tc-"]', getAttrs: function (d) { var c = /^tc-(red|orange|green|blue|gray)$/.exec(d.className); return c ? { color: c[1] } : false; } }] },
      mark: { attrs: { color: { default: 'yellow' } }, toDOM: function (m) { return ['mark', { class: 'mk-' + m.attrs.color }, 0]; },
        parseDOM: [{ tag: 'mark', getAttrs: function (d) { var c = /mk-(yellow|green|blue|pink)/.exec(d.className); return { color: c ? c[1] : 'yellow' }; } }] },
      strong: { toDOM: function () { return ['strong', 0]; }, parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: function (d) { return d.style.fontWeight !== 'normal' && null; } }, { style: 'font-weight', getAttrs: function (v) { return /^(bold(er)?|[6-9]\d\d)$/.test(v) && null; } }] },
      em: { toDOM: function () { return ['em', 0]; }, parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }] },
      underline: { toDOM: function () { return ['u', 0]; }, parseDOM: [{ tag: 'u' }, { style: 'text-decoration=underline' }] },
      strike: { toDOM: function () { return ['s', 0]; }, parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }, { style: 'text-decoration=line-through' }] },
    };
    SCHEMAS = { story: new PM.model.Schema({ nodes: nodes, marks: marks, topNode: 'story' }), note: new PM.model.Schema({ nodes: nodes, marks: marks, topNode: 'note' }) };
    return SCHEMAS;
  }

  /* ---------- 小工具 ---------- */
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function bar(html, cls) { var b = el('div', 'ed-bar' + (cls ? ' ' + cls : ''), html); b.contentEditable = 'false'; return b; }
  function btn(act, label, icon, extra) { return '<button type="button" class="ed-btn" data-ed="' + act + '"' + (extra || '') + '>' + (icon ? '<span class="i i-' + icon + '"></span>' : '') + (label ? '<span>' + esc(label) + '</span>' : '') + '</button>'; }
  function cid() { return 'c' + Math.random().toString(36).slice(2, 7); }
  function imgOK(im) { return im && /^\/api\/media\/[0-9a-f]{64}$/.test(im.src); }
  function thumb(im, cls) { return imgOK(im) ? '<img class="' + (cls || '') + '" src="' + esc(im.src) + '?w=640" alt="" style="object-position:' + Math.round((im.fx == null ? .5 : im.fx) * 100) + '% ' + Math.round((im.fy == null ? .5 : im.fy) * 100) + '%">' : ''; }
  function mapLabel(m) {
    if (!m) return '沿用上一步的地圖';
    var base = m.year ? m.year + ' 年的地圖' : /^y:/.test(m.base) ? '歷史地圖' : { emap: '電子地圖', photo: '正射影像', terrain: '地形', gray: '灰階' }[m.base] || '正射影像';
    return base + '・層級 ' + Math.round(m.at[2]) + (m.river ? '・整條河' : '') + (m.pins && m.pins.length ? '・' + m.pins.length + ' 個標記' : '');
  }

  /* ---------- node views ---------- */
  // 每個 node view 的 dom 帶 .ed-nv 與 edView，工具列上的按鈕（data-ed）由編輯器根元素統一處理
  function NV(node, view, getPos, dom, contentDOM) {
    this.node = node; this.view = view; this.getPos = getPos; this.dom = dom; this.contentDOM = contentDOM || null;
    dom.classList.add('ed-nv');
    dom.edView = this;
  }
  NV.prototype.stopEvent = function (e) { return !!(e.target.closest && e.target.closest('.ed-bar')) && e.target.closest('.ed-nv') === this.dom; };
  NV.prototype.ignoreMutation = function (m) { return !this.contentDOM || !this.contentDOM.contains(m.target) || m.target === this.contentDOM && m.type === 'attributes'; };
  NV.prototype.update = function (node) {
    if (node.type !== this.node.type) return false;
    var old = this.node;
    this.node = node;
    this.dom.classList.toggle('is-hidden', !!node.attrs.hidden);
    if (this.paint && JSON.stringify(old.attrs) !== JSON.stringify(node.attrs)) this.paint();
    return true;
  };
  NV.prototype.selectNode = function () { this.dom.classList.add('is-sel'); };
  NV.prototype.deselectNode = function () { this.dom.classList.remove('is-sel'); };
  function hidBtn(n) { return btn('hide', n.attrs.hidden ? '已設先不公開' : '先不公開', n.attrs.hidden ? 'shield' : '', ' aria-pressed="' + !!n.attrs.hidden + '"'); }

  var views = {
    cover: function (node, view, getPos) {
      var dom = el('header', 'story-hero ed-cover'), content = el('div', 'story-hero-text');
      var self = new NV(node, view, getPos, dom, content);
      self.paint = function () {
        var n = self.node, img = dom.querySelector(':scope > img.ed-cover-img');
        if (img) img.remove();
        if (imgOK(n.attrs.img)) dom.insertAdjacentHTML('afterbegin', thumb(n.attrs.img, 'ed-cover-img'));
        var d = view.state.doc.attrs, tags = (d.river ? [d.river] : []).concat((Array.isArray(d.rivers) ? d.rivers : []).filter(function (r) { return r && r !== d.river; }));
        b.innerHTML = btn('cover-img', imgOK(n.attrs.img) ? '換封面相片' : '加封面相片', 'image') + btn('cover-map', '封面的地圖', 'map') + btn('tag', tags.length ? '河川：' + tags.join('・') : '綁一條河', 'river') + btn('sound', '聽著讀的錄音', 'sound');
      };
      var b = bar('', 'is-top');
      dom.appendChild(b);
      dom.appendChild(content);
      self.paint();
      return self;
    },
    chapter: function (node, view, getPos) {
      var dom = el('div', 'ed-chapter'), content = el('h2', 'ed-chtitle'), b = bar('', 'is-chapter');
      var self = new NV(node, view, getPos, dom, content);
      self.paint = function () {
        var n = self.node;
        dom.classList.toggle('is-hidden', !!n.attrs.hidden);
        b.innerHTML = '<span class="ed-kind"><span class="i i-river"></span>章名</span><label class="ed-era"><input data-era maxlength="12" value="' + esc(n.attrs.era) + '" placeholder="時代（選填）" aria-label="時代（選填）"></label>'
          + (imgOK(n.attrs.img) ? thumb(n.attrs.img, 'ed-chimg') : '') + btn('ch-img', imgOK(n.attrs.img) ? '章節封面' : '加章節封面', 'image'); // 移動、先不公開、刪除用上方工具列（和一般段落一樣）
      };
      dom.appendChild(b);
      dom.appendChild(content);
      self.paint();
      b.addEventListener('change', function (e) {
        if (!e.target.matches('[data-era]')) return;
        setAttrs(view, self.getPos(), { era: e.target.value.trim().slice(0, 12) });
      });
      self.update = function (n) {
        if (n.type !== self.node.type) return false;
        var focused = document.activeElement && b.contains(document.activeElement);
        var changed = JSON.stringify(self.node.attrs) !== JSON.stringify(n.attrs);
        self.node = n;
        if (changed && !focused) self.paint();
        return true;
      };
      return self;
    },
    scrolly: function (node, view, getPos) {
      var dom = el('div', 'ed-section is-scrolly story-scrolly'), content = el('div', 'story-flow');
      var self = new NV(node, view, getPos, dom, content), b = bar('', 'is-section');
      self.paint = function () { b.innerHTML = '<span class="ed-kind"><span class="i i-map"></span>地圖敘事</span>' + btn('convert', '改成一般內文') + hidBtn(self.node) + btn('up', '', 'back', ' aria-label="往前移"') + btn('down', '', 'chevron', ' aria-label="往後移"') + btn('del', '', 'trash', ' aria-label="刪除這一段"'); };
      var stage = el('div', 'story-stage ed-stage');
      stage.contentEditable = 'false';
      dom.appendChild(b);
      dom.appendChild(stage);
      dom.appendChild(content);
      self.stage = stage;
      self.paint();
      return self;
    },
    step: function (node, view, getPos) {
      var dom = el('div', 'story-step rich ed-step'), content = el('div', 'ed-step-body');
      var self = new NV(node, view, getPos, dom, content), b = bar('', 'is-step');
      self.paint = function () {
        var n = self.node;
        dom.classList.toggle('is-hidden', !!n.attrs.hidden);
        b.innerHTML = '<button type="button" class="ed-mapchip" data-ed="map"><span class="i i-map"></span><span>' + esc(mapLabel(n.attrs.map)) + '</span><span class="i i-pencil"></span></button>'
          + hidBtn(n) + btn('up', '', 'back', ' aria-label="往前移"') + btn('down', '', 'chevron', ' aria-label="往後移"') + btn('add-step', '', 'plus', ' title="在後面加一步" aria-label="在後面加一步"') + btn('del', '', 'trash', ' aria-label="刪除這一步"');
      };
      dom.appendChild(b);
      dom.appendChild(content);
      self.paint();
      return self;
    },
    quote: function (node, view, getPos) {
      var dom = el('blockquote', 'story-quote ed-quote'), content = el('div');
      var self = new NV(node, view, getPos, dom, content), who = bar('<label class="ed-who">——<input data-who maxlength="120" placeholder="說話的人（例如 林先生，在地河川志工）"></label>');
      dom.appendChild(content);
      dom.appendChild(who);
      var input = who.querySelector('input');
      input.value = node.attrs.who;
      self.paint = function () { if (document.activeElement !== input) input.value = self.node.attrs.who; dom.classList.toggle('is-hidden', !!self.node.attrs.hidden); };
      input.addEventListener('change', function () { setAttrs(view, self.getPos(), { who: input.value.trim().slice(0, 120) }); });
      return self;
    },
    moment: function (node, view, getPos) {
      var dom = el('li', 'ed-moment'), content = el('div');
      var self = new NV(node, view, getPos, dom, content), w = bar('<input class="r-when" data-when maxlength="20" placeholder="年份或日期">');
      dom.appendChild(w);
      dom.appendChild(content);
      var input = w.querySelector('input');
      input.value = node.attrs.when;
      self.paint = function () { if (document.activeElement !== input) input.value = self.node.attrs.when; };
      input.addEventListener('change', function () { setAttrs(view, self.getPos(), { when: input.value.trim().slice(0, 20) }); });
      return self;
    },
    overlay: function (node, view, getPos) {
      var dom = el('figure', 'r-overlay ed-overlay'), content = el('div', 'r-overlay-text');
      var self = new NV(node, view, getPos, dom, content), b = bar('', 'is-float');
      self.paint = function () {
        var n = self.node, img = dom.querySelector(':scope > img');
        if (img) img.remove();
        dom.insertAdjacentHTML('afterbegin', thumb(n.attrs.img));
        dom.className = 'r-overlay ed-overlay ed-nv is-' + n.attrs.pos + (n.attrs.hidden ? ' is-hidden' : '');
        b.innerHTML = btn('edit', '設定相片與文字位置', 'image') + hidBtn(n) + btn('del', '', 'trash', ' aria-label="刪除"');
      };
      dom.appendChild(b);
      dom.appendChild(content);
      self.paint();
      return self;
    },
    side: function (node, view, getPos) {
      var dom = el('div', 'r-side ed-side'), content = el('div', 'r-side-text'), fig = el('figure', 'r-side-fig');
      var self = new NV(node, view, getPos, dom, content);
      fig.contentEditable = 'false';
      self.paint = function () {
        var n = self.node;
        dom.className = 'r-side ed-side ed-nv is-' + n.attrs.side + (n.attrs.hidden ? ' is-hidden' : '');
        fig.innerHTML = thumb(n.attrs.img) + '<div class="ed-bar">' + btn('edit', '換相片', 'image') + btn('flip', '左右對調', 'compare') + hidBtn(n) + btn('del', '', 'trash', ' aria-label="刪除"') + '</div>';
      };
      dom.appendChild(fig);
      dom.appendChild(content);
      self.paint();
      self.stopEvent = function (e) { return fig.contains(e.target); };
      return self;
    },
    footnote: function (node, view, getPos) {
      var dom = el('sup', 'r-fn ed-fn');
      var self = new NV(node, view, getPos, dom);
      self.paint = function () { dom.innerHTML = '<button type="button" data-ed="footnote" title="' + esc(self.node.attrs.t) + '">[' + esc(short(self.node.attrs.t)) + ']</button>'; };
      self.stopEvent = function (e) { return e.type === 'click' || e.type === 'mousedown'; };
      self.paint();
      return self;
    },
  };
  function short(t) { t = String(t || '出處'); return t.length > 8 ? t.slice(0, 8) + '…' : t; }
  // 原子區塊：畫出來的樣子＝前台（rich.js），右上角有「設定」
  ['photo', 'gallery', 'compare', 'stats', 'divider', 'video', 'chart', 'live', 'ask', 'act'].forEach(function (type) {
    views[type] = function (node, view, getPos) {
      var dom = el('div', 'ed-atom is-' + type), inner = el('div', 'ed-atom-in'), b = bar('', 'is-float');
      var self = new NV(node, view, getPos, dom);
      self.paint = function () {
        var n = self.node, json = n.toJSON(), html;
        json.attrs = Object.assign({}, json.attrs, { hidden: false });
        if (type === 'live') html = '<div class="story-live ed-live"><span class="i i-drop"></span>此刻的資料：' + ({ now: '水位與即時影像', quality: '水質', eco: '鳥類與生物', sound: '聽見', people: '大家的紀錄' }[n.attrs.part] || '') + '<small>讀者看到的是即時資料；這條河沒有這類資料時整步不顯示</small></div>';
        else html = R.blocks([json], R.ctx({ preview: true, river: S && S.river, basin: S && S.basin }));
        inner.innerHTML = html || '<p class="ed-empty-atom">（還沒設定）</p>';
        dom.classList.toggle('is-hidden', !!n.attrs.hidden);
        var settable = type !== 'act';
        b.innerHTML = (settable ? btn('edit', '設定', 'pencil') : '') + hidBtn(n) + btn('up', '', 'back', ' aria-label="往前移"') + btn('down', '', 'chevron', ' aria-label="往後移"') + btn('del', '', 'trash', ' aria-label="刪除"');
      };
      dom.appendChild(b);
      dom.appendChild(inner);
      self.paint();
      self.stopEvent = function (e) { return b.contains(e.target) || (e.type !== 'mousedown' && e.type !== 'click' && e.type !== 'dragstart' && inner.contains(e.target) && e.target.closest('input, button, a')); };
      return self;
    };
  });

  /* ---------- 文件操作 ---------- */
  function setAttrs(view, pos, attrs) {
    var node = view.state.doc.nodeAt(pos);
    if (!node) return;
    view.dispatch(view.state.tr.setNodeMarkup(pos, null, Object.assign({}, node.attrs, attrs)));
  }
  function nodeAtPos(view, pos) { return view.state.doc.nodeAt(pos); }
  /* 目前的區塊：選到的原子區塊，或游標所在、直接放在故事最上層／步／公告裡的那一塊（封面不算） */
  var CONTAINERS = { story: 1, step: 1, note: 1 };
  function current(state) {
    var sel = state.selection, $f = sel.$from, r = null;
    if (sel.node && $f.parent && CONTAINERS[$f.parent.type.name]) r = { node: sel.node, pos: sel.from };
    else for (var d = $f.depth; d > 0 && !r; d--) if (CONTAINERS[$f.node(d - 1).type.name]) r = { node: $f.node(d), pos: $f.before(d) };
    return r && r.node.type.name !== 'cover' ? r : null;
  }
  function ancestor(state, name) {
    var $f = state.selection.$from;
    if (state.selection.node && state.selection.node.type.name === name) return { node: state.selection.node, pos: state.selection.from };
    for (var d = $f.depth; d > 0; d--) if ($f.node(d).type.name === name) return { node: $f.node(d), pos: $f.before(d) };
    return null;
  }
  function focusIn(tr, pos) { // 選到 pos 這個節點：原子區塊整塊選取，其他把游標放進去
    var n = tr.doc.nodeAt(pos), sel = PM.state;
    if (n && (n.isAtom || n.type.spec.atom)) return tr.setSelection(sel.NodeSelection.create(tr.doc, pos));
    return tr.setSelection(sel.Selection.near(tr.doc.resolve(Math.min(tr.doc.content.size, pos + 1))));
  }
  function move(view, pos, dir) {
    var state = view.state, $p = state.doc.resolve(pos), parent = $p.parent, i = $p.index(), node = parent.child(i), j = i + dir;
    if (j < 0 || j >= parent.childCount || parent.child(j).type.name === 'cover') { A.toast(dir < 0 ? '已經在最前面' : '已經在最後面'); return; }
    var other = parent.child(j), tr = state.tr, at;
    if (dir < 0) { at = pos - other.nodeSize; tr.delete(pos, pos + node.nodeSize).insert(at, node); }
    else { tr.delete(pos, pos + node.nodeSize); at = pos + other.nodeSize; tr.insert(at, node); }
    view.dispatch(focusIn(tr, at).scrollIntoView());
  }
  function remove(view, pos) {
    var $p = view.state.doc.resolve(pos), parent = $p.parent, node = parent.child($p.index());
    var min = { scrolly: 1, step: 1, quote: 1, overlay: 1, side: 1, timeline: 1, moment: 1, bullet_list: 1, ordered_list: 1 }[parent.type.name] || 0;
    if (parent.childCount <= min) { A.toast({ scrolly: '一段地圖敘事至少要有一步', step: '一步至少要有一塊內容' }[parent.type.name] || '這裡至少要留一塊'); return; }
    var tr = view.state.tr;
    if (parent.type.name === 'story' && parent.childCount <= 2) tr.replaceWith(pos, pos + node.nodeSize, empty(view.state)); // 刪到只剩封面：留一段空白可以接著寫
    else tr.delete(pos, pos + node.nodeSize);
    view.dispatch(tr.setSelection(PM.state.Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)))).scrollIntoView());
  }
  function empty(s) { return s.schema.nodes.paragraph.create(); }
  function newStep(s, map) { return s.schema.nodes.step.create({ map: map || null }, [empty(s)]); }
  /* 插入一塊：放在目前那一塊後面（游標在封面就放在封面後面）；目前是空段落就取代它。
     章名、地圖敘事不能放進步裡：放到那段地圖敘事的後面。 */
  function insertBlock(view, node) {
    var state = view.state, cur = current(state), tr = state.tr, first = state.doc.firstChild;
    function fits(pos, replace) { var $p = state.doc.resolve(pos); return $p.parent.canReplaceWith($p.index(), $p.index() + (replace ? 1 : 0), node.type); }
    if (cur && cur.node.type.name === 'paragraph' && !cur.node.content.size && !cur.node.attrs.hidden && fits(cur.pos, true)) {
      tr.replaceWith(cur.pos, cur.pos + cur.node.nodeSize, node);
      view.dispatch(focusIn(tr, cur.pos).scrollIntoView());
      return;
    }
    var pos = cur ? cur.pos + cur.node.nodeSize : first && first.type.name === 'cover' ? first.nodeSize : state.doc.content.size;
    if (!fits(pos)) { var sc = ancestor(state, 'scrolly'); pos = sc ? sc.pos + sc.node.nodeSize : -1; }
    if (pos < 0 || !fits(pos)) { A.toast('這裡不能放這種區塊'); return; }
    tr.insert(pos, node);
    view.dispatch(focusIn(tr, pos).scrollIntoView());
  }
  function insertAfter(view, found, node) {
    if (!found) return;
    var pos = found.pos + found.node.nodeSize, tr = view.state.tr.insert(pos, node);
    view.dispatch(tr.setSelection(PM.state.Selection.near(tr.doc.resolve(pos + 1))).scrollIntoView());
  }
  function unwrap(view, pos) { // 地圖敘事 → 一般內文：拿掉每一步的地圖，內容照搬（先不公開的照樣先不公開）
    var s = view.state, sec = s.doc.nodeAt(pos), blocks = [];
    sec.forEach(function (step) {
      step.forEach(function (b) { blocks.push(sec.attrs.hidden || step.attrs.hidden ? b.type.create(Object.assign({}, b.attrs, { hidden: true }), b.content, b.marks) : b); });
    });
    var tr = s.tr.replaceWith(pos, pos + sec.nodeSize, blocks);
    view.dispatch(tr.setSelection(PM.state.Selection.near(tr.doc.resolve(pos + 1))).scrollIntoView());
  }
  /* 章的代碼（網址錨點）自動給：新的、切換樣式來的、複製貼上而重複的都補一個 */
  function chapterIds() {
    return new PM.state.Plugin({ appendTransaction: function (trs, old, state) {
      if (!trs.some(function (t) { return t.docChanged; })) return null;
      var seen = {}, tr = null;
      state.doc.forEach(function (n, pos) {
        if (n.type.name !== 'chapter') return;
        var id = n.attrs.id;
        if (!/^[a-z0-9-]{1,24}$/.test(id) || seen[id]) {
          do { id = cid(); } while (seen[id]);
          tr = (tr || state.tr).setNodeMarkup(pos, null, Object.assign({}, n.attrs, { id: id }));
        }
        seen[id] = 1;
      });
      return tr;
    } });
  }
  /* 這一步的地圖（沒寫就沿用前一步，最前面沿用封面） */
  function mapFor(doc, stepPos) {
    var m = doc.firstChild && doc.firstChild.attrs.map || null;
    doc.descendants(function (n, pos) {
      if (pos > stepPos) return false;
      if (n.type.name === 'step' && n.attrs.map) m = n.attrs.map;
      return true;
    });
    return m;
  }

  /* ---------- 指令與工具列 ---------- */
  function markActive(state, type) {
    var s = state.selection;
    if (s.empty) return !!type.isInSet(state.storedMarks || s.$from.marks());
    return state.doc.rangeHasMark(s.from, s.to, type);
  }
  function setMark(view, type, attrs) { // attrs 為 null：拿掉
    var s = view.state, sel = s.selection, tr = s.tr;
    if (sel.empty) { tr = attrs ? tr.addStoredMark(type.create(attrs)) : tr.removeStoredMark(type); view.dispatch(tr); return; }
    tr.removeMark(sel.from, sel.to, type);
    if (attrs) tr.addMark(sel.from, sel.to, type.create(attrs));
    view.dispatch(tr);
  }
  function blockKind(state) {
    var p = state.selection.$from.parent;
    if (p.type.name === 'heading') return 'h' + p.attrs.level;
    if (p.type.name === 'chapter') return 'ch';
    return p.type.name === 'paragraph' ? 'p' : '';
  }
  function setAlign(view) {
    var s = view.state, tr = s.tr, on = s.selection.$from.parent.attrs.align !== 'center';
    s.doc.nodesBetween(s.selection.from, s.selection.to, function (n, pos) {
      if (n.type.name === 'paragraph' || n.type.name === 'heading') tr.setNodeMarkup(pos, null, Object.assign({}, n.attrs, { align: on ? 'center' : 'left' }));
    });
    view.dispatch(tr);
  }
  var TOOLS = '<div class="ed-tools" role="toolbar" aria-label="格式">'
    + '<button type="button" data-cmd="undo" title="復原（Ctrl＋Z）" aria-label="復原"><span class="i i-undo"></span></button>'
    + '<button type="button" data-cmd="redo" title="重做（Ctrl＋Y）" aria-label="重做"><span class="i i-undo ed-flip"></span></button>'
    + '<select data-cmd="block" aria-label="段落樣式"><option value="p">內文</option><option value="ch">章名</option><option value="h2">小標題</option><option value="h3">次小標</option></select>'
    + '<button type="button" data-cmd="strong" title="粗體（Ctrl＋B）"><b>粗</b></button><button type="button" data-cmd="em" title="斜體（Ctrl＋I）"><i>斜</i></button>'
    + '<button type="button" data-cmd="underline" title="底線（Ctrl＋U）"><u>底</u></button><button type="button" data-cmd="strike" title="刪除線"><s>刪</s></button>'
    + '<button type="button" data-cmd="mark" title="螢光標記" aria-haspopup="true"><span class="ed-swatch mk-yellow">螢光</span></button>'
    + '<button type="button" data-cmd="color" title="文字顏色" aria-haspopup="true"><span class="tc-red">字色</span></button>'
    + '<button type="button" data-cmd="link" title="連結（Ctrl＋K）"><span class="i i-link"></span></button>'
    + '<button type="button" data-cmd="footnote" title="註腳（出處）">註</button>'
    + '<button type="button" data-cmd="bullet" title="項目清單">•≡</button><button type="button" data-cmd="ordered" title="編號清單">1≡</button>'
    + '<button type="button" data-cmd="quote" title="引言">“”</button><button type="button" data-cmd="center" title="置中">置中</button>'
    + '<button type="button" data-cmd="insert" class="is-primary"><span class="i i-plus"></span><span>插入</span></button>'
    + '<span class="ed-sep"></span><button type="button" data-cmd="up" title="這一塊往上" aria-label="往上"><span class="i i-back ed-rot"></span></button>'
    + '<button type="button" data-cmd="down" title="這一塊往下" aria-label="往下"><span class="i i-chevron ed-rot"></span></button>'
    + '<button type="button" data-cmd="hide" title="這一塊先不公開">先不公開</button><button type="button" data-cmd="dup" title="複製這一塊" aria-label="複製這一塊"><span class="i i-copy"></span></button>'
    + '<button type="button" data-cmd="del" title="刪除這一塊" aria-label="刪除這一塊"><span class="i i-trash"></span></button></div>';
  var COLORS = { mark: [['yellow', '黃'], ['green', '綠'], ['blue', '藍'], ['pink', '粉紅']], color: [['red', '紅'], ['orange', '橘'], ['green', '綠'], ['blue', '藍'], ['gray', '灰']] };
  function popover(anchor, kind, view) {
    var old = document.querySelector('.ed-pop');
    if (old) { old.remove(); if (old.kind === kind) return; }
    var p = el('div', 'ed-pop', COLORS[kind].map(function (c) {
      return '<button type="button" data-c="' + c[0] + '" class="' + (kind === 'mark' ? 'mk-' : 'tc-') + c[0] + '">' + c[1] + '</button>';
    }).join('') + '<button type="button" data-c="">清除</button>');
    p.kind = kind;
    document.body.appendChild(p);
    var r = anchor.getBoundingClientRect(), top = r.bottom + 6;
    if (top + p.offsetHeight > innerHeight) top = r.top - p.offsetHeight - 6;
    p.style.top = top + 'px';
    p.style.left = Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, r.left)) + 'px';
    p.addEventListener('mousedown', function (e) { e.preventDefault(); });
    p.addEventListener('click', function (e) {
      var b = e.target.closest('[data-c]');
      if (!b) return;
      var type = view.state.schema.marks[kind], c = b.getAttribute('data-c');
      setMark(view, type, c ? { color: c } : null);
      p.remove();
      view.focus();
    });
    setTimeout(function () { document.addEventListener('click', function off(e) { if (!p.contains(e.target)) { p.remove(); document.removeEventListener('click', off); } }); }, 0);
  }
  function command(ed, cmd, anchor) {
    var view = ed.view, s = view.state, schema = s.schema, n = schema.nodes, m = schema.marks, C = PM.commands, L = PM.schemaList;
    var run = function (fn) { fn(view.state, view.dispatch, view); view.focus(); };
    switch (cmd) {
      case 'undo': run(PM.history.undo); break;
      case 'redo': run(PM.history.redo); break;
      case 'strong': case 'em': case 'underline': case 'strike': run(C.toggleMark(m[cmd])); break;
      case 'mark': case 'color': popover(anchor, cmd, view); break;
      case 'link': link(view); break;
      case 'footnote': footnote(view); break;
      case 'bullet': run(listToggle(n.bullet_list)); break;
      case 'ordered': run(listToggle(n.ordered_list)); break;
      case 'quote': run(function (st, d) { var q = ancestor(st, 'quote'); return q ? C.lift(st, d) : C.wrapIn(n.quote)(st, d); }); break;
      case 'center': setAlign(view); view.focus(); break;
      case 'insert': insertMenu(ed); break;
      case 'up': case 'down': { var c = current(s); if (c) move(view, c.pos, cmd === 'up' ? -1 : 1); break; }
      case 'hide': { var h = current(s); if (h) setAttrs(view, h.pos, { hidden: !h.node.attrs.hidden }); break; }
      case 'dup': { var d = current(s); if (d) { var tr = s.tr.insert(d.pos + d.node.nodeSize, d.node.copy(d.node.content)); view.dispatch(focusIn(tr, d.pos + d.node.nodeSize).scrollIntoView()); } break; }
      case 'del': { var x = current(s); if (x) remove(view, x.pos); break; }
    }
  }
  function listToggle(type) {
    return function (state, dispatch) {
      var inList = ancestor(state, 'list_item');
      if (inList) return PM.schemaList.liftListItem(state.schema.nodes.list_item)(state, dispatch);
      return PM.schemaList.wrapInList(type)(state, dispatch);
    };
  }
  function sync(ed) { // 工具列的按下狀態
    var s = ed.view.state, m = s.schema.marks, box = ed.tools;
    ['strong', 'em', 'underline', 'strike'].forEach(function (k) { box.querySelector('[data-cmd="' + k + '"]').setAttribute('aria-pressed', String(markActive(s, m[k]))); });
    box.querySelector('[data-cmd="link"]').setAttribute('aria-pressed', String(markActive(s, m.link)));
    var kind = blockKind(s), sel = box.querySelector('[data-cmd="block"]'), ch = sel.querySelector('option[value="ch"]');
    sel.disabled = !kind;
    if (kind) sel.value = kind;
    if (ch) ch.disabled = kind !== 'ch' && !(s.schema.nodes.chapter && PM.commands.setBlockType(s.schema.nodes.chapter)(s)); // 章名只在最上層
    box.querySelector('[data-cmd="undo"]').disabled = !PM.history.undoDepth(s);
    box.querySelector('[data-cmd="redo"]').disabled = !PM.history.redoDepth(s);
    var c = current(s);
    box.querySelector('[data-cmd="hide"]').setAttribute('aria-pressed', String(!!(c && c.node.attrs.hidden)));
    ['up', 'down', 'hide', 'dup', 'del'].forEach(function (k) { box.querySelector('[data-cmd="' + k + '"]').disabled = !c; });
  }

  /* ---------- 對話框：連結、註腳 ---------- */
  function link(view) {
    var s = view.state, type = s.schema.marks.link, cur = '';
    s.doc.nodesBetween(s.selection.from, Math.max(s.selection.to, s.selection.from + 1), function (n) { var l = type.isInSet(n.marks); if (l) cur = l.attrs.href; });
    if (s.selection.empty && !cur) { A.toast('先選取要加連結的文字'); return; }
    A.dialog({ title: '連結', ok: '套用', body: '<div class="field adm-form"><label for="edHref">網址（https:// 開頭，或本站的 /路徑）</label><input id="edHref" name="href" value="' + esc(cur) + '" inputmode="url" placeholder="https://"></div><p class="adm-note">清空就是拿掉連結。</p>',
      check: function (d) { var v = String(d.get('href')).trim(); return !v || R.href(v) ? '' : '只能是 https:// 開頭或本站路徑'; } })
      .then(function (d) {
        if (!d) return;
        var v = String(d.get('href')).trim(), st = view.state, sel = st.selection, from = sel.from, to = sel.to;
        if (sel.empty) { // 游標在連結裡：整段連結
          var $p = sel.$from, start = $p.parent.childAfter($p.parentOffset);
          if (start.node) { from = $p.start() + start.offset; to = from + start.node.nodeSize; }
        }
        var tr = st.tr.removeMark(from, to, type);
        if (v) tr.addMark(from, to, type.create({ href: R.href(v) }));
        view.dispatch(tr);
        view.focus();
      });
  }
  function footnote(view, pos) {
    var node = pos != null ? view.state.doc.nodeAt(pos) : null, a = node ? node.attrs : { t: '', u: '' };
    A.dialog({ title: node ? '註腳' : '加註腳（出處）', ok: node ? '儲存' : '加入',
      body: '<div class="adm-form"><div class="field"><label for="edFnT">出處名稱</label><input id="edFnT" name="t" required maxlength="200" value="' + esc(a.t) + '" placeholder="例如 公視新聞網〈…〉2018-03-10"></div>'
        + '<div class="field"><label for="edFnU">網址</label><input id="edFnU" name="u" value="' + esc(a.u) + '" inputmode="url" placeholder="https://"></div></div>'
        + '<p class="adm-note">文中顯示成上標的 [1]、[2]，文末自動列出全部出處；同一個出處用同一個號碼。</p>' + (node ? '<button type="button" class="btn--link btn--danger" data-fn-del>刪掉這個註腳</button>' : ''),
      check: function (d) { var u = String(d.get('u')).trim(); return !u || R.href(u) ? '' : '網址只能是 https:// 開頭'; },
      open: function (dlg) {
        var del = dlg.querySelector('[data-fn-del]');
        if (del) del.addEventListener('click', function () { view.dispatch(view.state.tr.delete(pos, pos + 1)); dlg.querySelector('[data-cancel]').click(); });
      } })
      .then(function (d) {
        if (!d) return;
        var attrs = { t: String(d.get('t')).trim(), u: R.href(String(d.get('u')).trim()) || '' };
        if (node) setAttrs(view, pos, attrs);
        else { var st = view.state; view.dispatch(st.tr.insert(st.selection.to, st.schema.nodes.footnote.create(attrs))); }
        view.focus();
      });
  }

  /* ---------- 相片 ---------- */
  var LICS = ['自行拍攝（作者同意使用）', '經授權使用', 'CC BY 4.0', 'CC BY-SA 4.0', 'CC BY 2.0', 'CC BY-SA 2.0', 'CC BY-NC 4.0', 'CC0', '公眾領域'];
  function upload(file) {
    return window.PhotoKit.media(file).then(function (x) {
      var form = new FormData();
      form.append('file', x.file, x.file.name);
      return A.api('POST', '/api/admin/media', form);
    }).then(function (r) { return { src: r.src, w: r.w, h: r.h, alt: '', cap: '', by: '', lic: '', link: '', fx: 0.5, fy: 0.5 }; });
  }
  /* photos(o)：挑相片並填說明。o = { title, min, max, items, extra（版型選項的 HTML）, labels（每張的名稱，例如 之前／之後） } → { items, data } 或 null */
  function photos(o) {
    var items = (o.items || []).filter(imgOK).map(function (x) { return Object.assign({}, x); });
    return A.dialog({
      title: o.title, ok: o.ok || '完成', wide: true,
      body: '<div class="ed-ph" data-list></div><div class="adm-acts"><label class="btn btn--secondary ed-upload"><span class="i i-upload"></span>上傳相片<input type="file" accept="image/*" ' + (o.max > 1 ? 'multiple' : '') + ' hidden data-file></label>'
        + '<button type="button" class="btn btn--secondary" data-recent><span class="i i-photos"></span>從最近上傳挑</button></div><div class="ed-recent" data-grid hidden></div>' + (o.extra || ''),
      open: function (d) {
        var list = d.querySelector('[data-list]'), grid = d.querySelector('[data-grid]');
        function paint() {
          list.innerHTML = items.map(function (x, i) {
            return '<div class="ed-ph-item" data-i="' + i + '"><div class="ed-ph-img" title="點相片設定裁切焦點">' + thumb(x) + '<span class="ed-focus" style="left:' + x.fx * 100 + '%;top:' + x.fy * 100 + '%"></span>'
              + (o.labels ? '<span class="adm-chip is-brand">' + esc(o.labels[i] || '') + '</span>' : '') + '</div><div class="adm-form">'
              + '<div class="field"><label>圖說</label><input data-k="cap" maxlength="500" value="' + esc(x.cap) + '"></div>'
              + '<div class="field"><label>替代文字（看不到圖的讀者聽到的描述）</label><input data-k="alt" maxlength="300" value="' + esc(x.alt) + '"></div>'
              + '<div class="adm-row2"><div class="field"><label>拍攝者</label><input data-k="by" maxlength="120" value="' + esc(x.by) + '"></div>'
              + '<div class="field"><label>授權</label><input data-k="lic" maxlength="80" list="edLics" value="' + esc(x.lic) + '"></div></div>'
              + '<div class="field"><label>原圖連結（選填）</label><input data-k="link" inputmode="url" value="' + esc(x.link) + '" placeholder="https://"></div>'
              + '<div class="adm-acts">' + (o.max > 1 ? '<button type="button" class="btn btn--small btn--secondary" data-mv="-1"' + (i ? '' : ' disabled') + '>往前</button><button type="button" class="btn btn--small btn--secondary" data-mv="1"' + (i < items.length - 1 ? '' : ' disabled') + '>往後</button>' : '')
              + '<button type="button" class="btn btn--small btn--secondary btn--danger" data-rm>拿掉</button></div></div></div>';
          }).join('') + '<datalist id="edLics">' + LICS.map(function (l) { return '<option value="' + esc(l) + '">'; }).join('') + '</datalist>'
            + (items.length ? '' : '<p class="adm-empty">還沒有相片</p>');
        }
        paint();
        list.addEventListener('input', function (e) { var k = e.target.getAttribute('data-k'); if (k) items[+e.target.closest('[data-i]').getAttribute('data-i')][k] = e.target.value; });
        list.addEventListener('click', function (e) {
          var item = e.target.closest('[data-i]');
          if (!item) return;
          var i = +item.getAttribute('data-i'), b;
          if ((b = e.target.closest('[data-rm]'))) { items.splice(i, 1); paint(); return; }
          if ((b = e.target.closest('[data-mv]'))) { var j = i + +b.getAttribute('data-mv'); items.splice(j, 0, items.splice(i, 1)[0]); paint(); return; }
          var box = e.target.closest('.ed-ph-img');
          if (box) { // 焦點：裁切時保留的位置
            var r = box.getBoundingClientRect();
            items[i].fx = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 1000) / 1000;
            items[i].fy = Math.round(Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) * 1000) / 1000;
            paint();
          }
        });
        d.querySelector('[data-file]').addEventListener('change', function (e) {
          var files = [].slice.call(e.target.files || []).slice(0, Math.max(0, o.max - items.length));
          e.target.value = '';
          if (!files.length) { A.toast('最多 ' + o.max + ' 張'); return; }
          var label = d.querySelector('.ed-upload');
          A.busy(label, true);
          files.reduce(function (p, f) { return p.then(function () { return upload(f).then(function (x) { items.push(x); paint(); }); }); }, Promise.resolve())
            .catch(function (err) { A.toast(err.message || '上傳失敗'); }).finally(function () { A.busy(label, false); });
        });
        d.querySelector('[data-recent]').addEventListener('click', function () {
          grid.hidden = !grid.hidden;
          if (grid.hidden || grid.childElementCount) return;
          A.api('GET', '/api/admin/media?limit=60').then(function (rows) {
            grid.innerHTML = rows.map(function (m) { return '<button type="button" data-src="' + esc(m.src) + '" data-w="' + m.w + '" data-h="' + m.h + '"><img src="' + esc(m.src) + '?w=640" alt="" loading="lazy"></button>'; }).join('') || '<p class="adm-note">還沒有上傳過相片</p>';
          }).catch(function (err) { grid.innerHTML = '<p class="adm-note">' + esc(err.message) + '</p>'; });
        });
        grid.addEventListener('click', function (e) {
          var b = e.target.closest('[data-src]');
          if (!b) return;
          if (items.length >= o.max) { if (o.max === 1) items = []; else { A.toast('最多 ' + o.max + ' 張'); return; } }
          items.push({ src: b.getAttribute('data-src'), w: +b.getAttribute('data-w'), h: +b.getAttribute('data-h'), alt: '', cap: '', by: '', lic: '', link: '', fx: 0.5, fy: 0.5 });
          paint();
        });
        if (o.open) o.open(d);
      },
      check: function () {
        if (items.length < o.min) return o.min === 1 ? '請選一張相片' : '要有 ' + o.min + ' 張以上';
        if (items.some(function (x) { return x.link && !R.href(x.link); })) return '原圖連結要是 https:// 開頭';
        return '';
      },
    }).then(function (data) {
      return data ? { items: items.map(function (x) { return { src: x.src, alt: x.alt.trim(), cap: x.cap.trim(), by: x.by.trim(), lic: x.lic.trim(), link: R.href(x.link.trim()) || '', fx: x.fx, fy: x.fy, w: x.w || 0, h: x.h || 0 }; }), data: data } : null;
    });
  }
  function chips(name, list, cur) {
    return '<div class="field"><label>' + esc(name[1]) + '</label><div class="adm-seg ed-chips">' + list.map(function (x) {
      return '<label><input type="radio" name="' + name[0] + '" value="' + x[0] + '"' + (x[0] === cur ? ' checked' : '') + '><span>' + esc(x[1]) + '</span></label>';
    }).join('') + '</div></div>';
  }
  var SIZE3 = [['column', '欄寬'], ['wide', '加寬'], ['full', '滿版']];

  /* ---------- 各區塊的設定 ---------- */
  function edit(view, pos, fresh) { // fresh：剛插入的新區塊（取消就拿掉）
    var node = view.state.doc.nodeAt(pos);
    if (!node) return Promise.resolve();
    var a = node.attrs, t = node.type.name, put = function (attrs) { setAttrs(view, pos, attrs); };
    var p;
    if (t === 'photo') p = photos({ title: '相片', min: 1, max: 1, items: [a.img], extra: chips(['size', '版型'], [['column', '欄寬'], ['wide', '加寬'], ['full', '滿版'], ['left', '靠左，文字繞著'], ['right', '靠右，文字繞著']], a.size) + chips(['wrap', '繞文時的大小'], [['s', '小'], ['m', '中'], ['l', '大']], a.wrap) })
      .then(function (r) { if (r) put({ img: r.items[0], size: r.data.get('size'), wrap: r.data.get('wrap') }); return r; });
    else if (t === 'gallery') p = photos({ title: '多張相片', min: 2, max: 24, items: a.items, extra: chips(['kind', '排法'], [['pair', '兩張並排'], ['trio', '三張一列'], ['mosaic', '拼貼格'], ['slide', '滑動相簿']], a.kind) + chips(['size', '寬度'], SIZE3, a.size) + '<div class="field adm-form"><label>整組的說明（選填）</label><input name="cap" maxlength="500" value="' + esc(a.cap) + '"></div>' })
      .then(function (r) { if (r) put({ items: r.items, kind: r.data.get('kind'), size: r.data.get('size'), cap: String(r.data.get('cap') || '').trim() }); return r; });
    else if (t === 'compare') p = photos({ title: '今昔對比（第一張在左、第二張在右）', min: 2, max: 2, items: [a.a, a.b], labels: ['左：之前', '右：之後'],
      extra: '<div class="adm-row2 adm-form"><div class="field"><label>左邊的標籤</label><input name="la" maxlength="20" value="' + esc(a.labels[0]) + '" placeholder="例如 1966"></div><div class="field"><label>右邊的標籤</label><input name="lb" maxlength="20" value="' + esc(a.labels[1]) + '" placeholder="例如 今天"></div></div>'
        + chips(['size', '寬度'], SIZE3, a.size) + '<div class="field adm-form"><label>說明（選填）</label><input name="cap" maxlength="500" value="' + esc(a.cap) + '"></div>' })
      .then(function (r) { if (r) put({ a: r.items[0], b: r.items[1], labels: [String(r.data.get('la') || '').trim(), String(r.data.get('lb') || '').trim()], size: r.data.get('size'), cap: String(r.data.get('cap') || '').trim() }); return r; });
    else if (t === 'overlay') p = photos({ title: '相片疊字', min: 1, max: 1, items: [a.img], extra: chips(['pos', '文字的位置'], [['bottom', '下方'], ['middle', '中間'], ['top', '上方']], a.pos) })
      .then(function (r) { if (r) put({ img: r.items[0], pos: r.data.get('pos') }); return r; });
    else if (t === 'side') p = photos({ title: '圖文並排', min: 1, max: 1, items: [a.img], extra: chips(['side', '相片在'], [['left', '左邊'], ['right', '右邊']], a.side) })
      .then(function (r) { if (r) put({ img: r.items[0], side: r.data.get('side') }); return r; });
    else if (t === 'stats') p = A.dialog({ title: '數字重點', ok: '完成',
      body: '<div class="adm-form">' + [0, 1, 2, 3].map(function (i) {
        var x = a.items[i] || { v: '', unit: '', label: '' };
        return '<div class="adm-row2 ed-stat"><div class="field"><label>數字 ' + (i + 1) + '</label><input name="v' + i + '" maxlength="16" value="' + esc(x.v) + '" placeholder="例如 2,000"></div><div class="field"><label>單位</label><input name="u' + i + '" maxlength="12" value="' + esc(x.unit) + '" placeholder="公斤"></div></div>'
          + '<div class="field"><label>說明</label><input name="l' + i + '" maxlength="80" value="' + esc(x.label) + '" placeholder="例如 淨溪清出的垃圾"></div>';
      }).join('') + '<div class="adm-row2"><div class="field"><label>資料來源</label><input name="st" maxlength="200" value="' + esc((a.src || {}).t || '') + '"></div><div class="field"><label>來源網址</label><input name="su" inputmode="url" value="' + esc((a.src || {}).u || '') + '"></div></div></div>',
      check: function (d) { return [0, 1, 2, 3].some(function (i) { return String(d.get('v' + i)).trim(); }) ? (String(d.get('su')).trim() && !R.href(String(d.get('su')).trim()) ? '來源網址要是 https:// 開頭' : '') : '至少填一個數字'; } })
      .then(function (d) {
        if (!d) return d;
        var items = [0, 1, 2, 3].map(function (i) { return { v: String(d.get('v' + i)).trim(), unit: String(d.get('u' + i)).trim(), label: String(d.get('l' + i)).trim() }; }).filter(function (x) { return x.v; });
        var st = String(d.get('st')).trim(), su = R.href(String(d.get('su')).trim()) || '';
        put({ items: items, src: st || su ? { t: st, u: su } : null });
        return d;
      });
    else if (t === 'divider') p = A.dialog({ title: '分隔', ok: '完成', body: chips(['kind', '樣式'], [['line', '一條線'], ['dots', '三個點'], ['space', '留白']], a.kind) }).then(function (d) { if (d) put({ kind: d.get('kind') }); return d; });
    else if (t === 'video') p = A.dialog({ title: 'YouTube 影片', ok: '完成',
      body: '<div class="adm-form"><div class="field"><label for="edYt">影片網址</label><input id="edYt" name="url" required value="' + (a.yt ? 'https://youtu.be/' + esc(a.yt) : '') + '" inputmode="url" placeholder="https://www.youtube.com/watch?v=…"></div>'
        + '<div class="adm-row2"><div class="field"><label>從第幾秒開始（選填）</label><input name="start" value="' + (a.start || '') + '" placeholder="例如 1:30"></div><div class="field"><label>說明（選填）</label><input name="cap" maxlength="300" value="' + esc(a.cap) + '"></div></div></div>'
        + '<p class="adm-note">讀者按了播放才會連到 YouTube（不按不會留下紀錄）。</p>',
      check: function (d) { return yt(String(d.get('url'))) ? '' : '看不出影片代碼，請貼 YouTube 的分享網址'; } })
      .then(function (d) { if (d) put({ yt: yt(String(d.get('url'))), start: secs(String(d.get('start'))), cap: String(d.get('cap')).trim() }); return d; });
    else if (t === 'chart') p = A.dialog({ title: '統計圖（長條）', ok: '完成',
      body: '<div class="adm-form"><div class="adm-row2"><div class="field"><label>標題</label><input name="title" maxlength="80" value="' + esc(a.title) + '"></div><div class="field"><label>單位</label><input name="unit" maxlength="12" value="' + esc(a.unit) + '"></div></div>'
        + '<div class="field"><label>資料（一行一筆：名稱, 數字）</label><textarea name="rows" rows="6" placeholder="菸蒂, 320&#10;免洗餐具, 280">' + esc(a.rows.map(function (r) { return r[0] + ', ' + r[1]; }).join('\n')) + '</textarea></div>'
        + '<div class="adm-row2"><div class="field"><label>資料來源</label><input name="st" maxlength="200" value="' + esc((a.src || {}).t || '') + '"></div><div class="field"><label>來源網址</label><input name="su" inputmode="url" value="' + esc((a.src || {}).u || '') + '"></div></div></div>',
      check: function (d) { return rows(String(d.get('rows'))) ? '' : '每一行要是「名稱, 數字」'; } })
      .then(function (d) { if (d) { var st = String(d.get('st')).trim(), su = R.href(String(d.get('su')).trim()) || ''; put({ title: String(d.get('title')).trim(), unit: String(d.get('unit')).trim(), rows: rows(String(d.get('rows'))), src: st || su ? { t: st, u: su } : null }); } return d; });
    else if (t === 'live') p = A.dialog({ title: '此刻的資料', ok: '完成', body: chips(['part', '放哪一段（取自這條河的河川名片）'], [['now', '水位與即時影像'], ['quality', '水質'], ['eco', '鳥類與生物'], ['sound', '聽見'], ['people', '大家的紀錄']], a.part) })
      .then(function (d) { if (d) put({ part: d.get('part') }); return d; });
    else if (t === 'ask') p = A.dialog({ title: '問問河的問題', ok: '完成',
      body: '<div class="field adm-form"><label>一行一個問題（最多四個）</label><textarea name="q" rows="4" placeholder="筏子溪最常見的鳥是什麼？">' + esc(a.q.join('\n')) + '</textarea></div><p class="adm-note">讀者點了就帶著這條河去問問河。</p>',
      check: function (d) { var q = String(d.get('q')).split('\n').map(function (x) { return x.trim(); }).filter(Boolean); return q.length >= 1 && q.length <= 4 ? '' : '要有 1 到 4 個問題'; } })
      .then(function (d) { if (d) put({ q: String(d.get('q')).split('\n').map(function (x) { return x.trim().slice(0, 80); }).filter(Boolean) }); return d; });
    else return Promise.resolve();
    return p.then(function (r) {
      if (!r && fresh) { var n = view.state.doc.nodeAt(pos); if (n && n.type.name === t) view.dispatch(view.state.tr.delete(pos, pos + n.nodeSize)); }
      view.focus();
    });
  }
  function yt(u) {
    u = u.trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(u)) return u;
    var m = /(?:youtu\.be\/|v=|\/embed\/|\/shorts\/|\/live\/)([A-Za-z0-9_-]{11})/.exec(u);
    return m ? m[1] : '';
  }
  function secs(s) {
    s = s.trim();
    if (!s) return 0;
    var parts = s.split(':').map(Number);
    if (parts.some(isNaN)) return 0;
    return Math.min(86400, parts.reduce(function (t, x) { return t * 60 + x; }, 0));
  }
  function rows(text) {
    var out = [], ok = true;
    text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean).forEach(function (l) {
      var m = /^(.+?)[,，\s]\s*(-?[\d.,]+)$/.exec(l);
      if (!m) { ok = false; return; }
      out.push([m[1].trim().slice(0, 40), Number(m[2].replace(/,/g, ''))]);
    });
    return ok && out.length <= 40 ? out : null;
  }

  /* ---------- 插入選單 ---------- */
  var MENU = [
    ['文字', [['paragraph', '內文', 'list'], ['chapter', '章名', 'river'], ['h2', '小標題', 'label'], ['bullet', '項目清單', 'list'], ['quote', '引言', 'chat-dots'], ['timeline', '時間軸', 'clock'], ['stats', '數字重點', 'chart']]],
    ['相片', [['photo', '單張相片', 'image'], ['gallery', '多張相片', 'photos'], ['compare', '今昔對比', 'compare'], ['overlay', '相片疊字', 'image'], ['side', '圖文並排', 'grid']]],
    ['地圖', [['scrolly', '地圖敘事', 'map'], ['step', '地圖敘事的下一步', 'plus']]],
    ['其他', [['divider', '分隔線或留白', 'more'], ['video', 'YouTube 影片', 'play'], ['chart', '統計圖', 'chart'], ['live', '此刻的資料', 'drop'], ['ask', '問問河的問題', 'spark'], ['act', '行動按鈕', 'camera']]],
  ];
  var NOTE_MENU = [['插入', [['paragraph', '內文', 'list'], ['h2', '小標題', 'label'], ['bullet', '項目清單', 'list'], ['quote', '引言', 'chat-dots'], ['photo', '單張相片', 'image'], ['gallery', '多張相片', 'photos'], ['divider', '分隔線或留白', 'more'], ['video', 'YouTube 影片', 'play']]]];
  function insertMenu(ed) {
    var inStep = !!ancestor(ed.view.state, 'step'), menu = ed.kind === 'note' ? NOTE_MENU : MENU;
    A.dialog({ title: '插入', ok: false, wide: true,
      body: menu.map(function (g) {
        return '<h3 class="ed-menu-h">' + esc(g[0]) + '</h3><div class="ed-menu">' + g[1].filter(function (x) { return x[0] !== 'step' || inStep; }).map(function (x) {
          return '<button type="button" data-ins="' + x[0] + '"><span class="i i-' + x[2] + '"></span>' + esc(x[1]) + '</button>';
        }).join('') + '</div>';
      }).join(''),
      open: function (d) {
        d.addEventListener('click', function (e) {
          var b = e.target.closest('[data-ins]');
          if (!b) return;
          d.querySelector('[data-cancel]').click();
          setTimeout(function () { insert(ed, b.getAttribute('data-ins')); }, 50);
        });
      } });
  }
  function insert(ed, what) {
    var view = ed.view, s = view.state, n = s.schema.nodes, p = function (text) { return n.paragraph.create(null, text ? s.schema.text(text) : null); };
    var simple = { paragraph: function () { return p(); }, h2: function () { return n.heading.create({ level: 2 }); },
      bullet: function () { return n.bullet_list.create(null, [n.list_item.create(null, [p()])]); },
      quote: function () { return n.quote.create(null, [p()]); },
      timeline: function () { return n.timeline.create(null, [n.moment.create({ when: '' }, [p()]), n.moment.create({ when: '' }, [p()])]); },
      act: function () { return n.act.create(); },
      chapter: function () { return n.chapter.create({ id: cid() }); },
      scrolly: function () { return n.scrolly.create(null, [newStep(s)]); } };
    if (simple[what]) { insertBlock(view, simple[what]()); view.focus(); return; }
    if (what === 'step') { var st = ancestor(s, 'step'); if (!st) { A.toast('游標要在地圖敘事的某一步裡'); return; } insertAfter(view, st, newStep(s)); view.focus(); return; }
    // 要先設定的區塊：先插入空的，設定好才留下（取消就拿掉）
    var blank = { photo: function () { return n.photo.create(); }, gallery: function () { return n.gallery.create({ items: [] }); }, compare: function () { return n.compare.create(); },
      overlay: function () { return n.overlay.create(null, [p('一段大字')]); }, side: function () { return n.side.create(null, [p()]); },
      stats: function () { return n.stats.create({ items: [] }); }, divider: function () { return n.divider.create(); }, video: function () { return n.video.create(); },
      chart: function () { return n.chart.create({ rows: [] }); }, live: function () { return n.live.create(); }, ask: function () { return n.ask.create({ q: [] }); } }[what];
    if (!blank) return;
    var before = view.state.doc.content.size;
    insertBlock(view, blank());
    if (view.state.doc.content.size === before) return;
    var sel = view.state.selection, pos = sel.node ? sel.from : current(view.state).pos;
    edit(view, pos, true);
  }

  /* ---------- 設地圖 ---------- */
  function mapDialog(view, pos, isCover) {
    var node = view.state.doc.nodeAt(pos), cur = node.attrs.map, inherit = isCover ? null : mapFor(view.state.doc, pos - 1);
    var start = cur || inherit || { at: S.home || [23.7, 120.95, 8], year: 0, base: 'photo', river: true, pins: [] };
    var pins = (start.pins || []).map(function (x) { return { at: x.at.slice(), t: x.t }; }), ctrl = null, layer = null, result = null, follow = false;
    return A.dialog({
      title: isCover ? '封面的地圖' : '這一步的地圖', ok: '用這個畫面', wide: true,
      body: '<p class="adm-note">拖動、縮放地圖，讓要看的地方在中間。</p><div class="ed-map"><div class="ed-map-box" data-map></div><span class="ed-cross" aria-hidden="true"></span></div>'
        + '<div class="adm-form ed-map-form"><div class="adm-row2"><div class="field"><label for="edBase">底圖</label><select id="edBase" name="base"><option value="photo">正射影像（今天）</option></select></div>'
        + '<div class="field"><label class="adm-check" style="margin-top:26px"' + (S.river ? '' : ' title="先在封面綁一條河"') + '><input type="checkbox" name="river"' + (start.river && S.river ? ' checked' : '') + (S.river ? '' : ' disabled') + '>整條河高亮</label></div></div>'
        + '<div class="field"><label for="edPin">標記點（例如 淨溪集合點）</label><div class="adm-acts"><input id="edPin" data-pin maxlength="40" placeholder="標記的名稱" style="flex:1;min-width:0"><button type="button" class="btn btn--small btn--secondary" data-addpin>在畫面中心加上</button></div><ul class="ed-pins" data-pins></ul></div>'
        + (isCover ? '' : '<button type="button" class="btn--link" data-inherit>' + (cur ? '改回「沿用上一步的地圖」' : '目前沿用上一步的地圖；按「用這個畫面」就改成這一步自己的') + '</button>') + '</div>',
      open: function (d) {
        var box = d.querySelector('[data-map]'), sel = d.querySelector('#edBase'), want = start.year ? 'year:' + start.year : start.base || 'photo';
        function paintPins() {
          d.querySelector('[data-pins]').innerHTML = pins.map(function (x, i) { return '<li><span>' + esc(x.t || '（沒有名稱）') + '</span><button type="button" class="btn--link btn--danger" data-rmpin="' + i + '">拿掉</button></li>'; }).join('');
          if (!ctrl) return;
          if (layer) layer.remove();
          layer = L.layerGroup(pins.map(function (x) { return L.marker(x.at, { interactive: false, icon: L.divIcon({ className: 'story-pin', html: '<span>' + esc(x.t) + '</span>', iconSize: null }) }); })).addTo(ctrl.map);
        }
        function years() { // 底圖清單：今天的地圖＋畫面中心這裡有的歷史圖與歷年影像
          var c = ctrl.map.getCenter(), keep = sel.value && sel.options.length > 1 ? sel.value : want;
          ctrl.yearsAt([c.lat, c.lng]).then(function (list) {
            sel.innerHTML = ctrl.bases().map(function (b) { return '<option value="' + b.id + '">' + esc(b.name) + '（今天）</option>'; }).join('')
              + list.map(function (y) { return '<option value="' + esc(y.id) + '" data-year="' + y.year + '">' + esc(y.name) + '</option>'; }).join('');
            var hit = [].slice.call(sel.options).filter(function (o) { return o.value === keep || (keep.indexOf('year:') === 0 && o.getAttribute('data-year') === keep.slice(5)); })[0];
            sel.value = hit ? hit.value : 'photo';
          }).catch(function () {});
        }
        A.script('/map.js').then(function () {
          return RiverEyeMap.create(box, { view: { lat: start.at[0], lon: start.at[1], z: start.at[2] }, remember: false, bare: true, base: /^y:/.test(start.base || '') ? start.base : start.base || 'photo' });
        }).then(function (c) {
          ctrl = c;
          ['dragging', 'touchZoom', 'scrollWheelZoom', 'doubleClickZoom'].forEach(function (h) { c.map[h].enable(); });
          L.control.zoom({ position: 'bottomright', zoomInTitle: '放大', zoomOutTitle: '縮小' }).addTo(c.map);
          if (start.year) c.year(start.year, start.at).catch(function () {});
          if (start.river && S.river) riverLines().then(function (lines) { if (ctrl && d.querySelector('[name="river"]').checked) ctrl.highlight(lines); }).catch(function () {});
          paintPins();
          years();
          var t = 0;
          c.map.on('moveend', function () { clearTimeout(t); t = setTimeout(years, 600); });
        }).catch(function () { box.innerHTML = '<p class="adm-empty">地圖載入失敗</p>'; });
        sel.addEventListener('change', function () { if (ctrl) ctrl.base(sel.value).catch(function () {}); });
        d.querySelector('[name="river"]').addEventListener('change', function (e) {
          if (!ctrl) return;
          if (e.target.checked && S.river) riverLines().then(function (lines) { if (ctrl) ctrl.highlight(lines); }).catch(function () {}); else ctrl.highlight(null);
        });
        d.addEventListener('click', function (e) {
          var b = e.target.closest('[data-addpin], [data-rmpin], [data-inherit]');
          if (!b) return;
          if (b.hasAttribute('data-inherit')) { follow = true; d.querySelector('form').requestSubmit(); return; }
          if (!ctrl) return;
          if (b.hasAttribute('data-addpin')) {
            if (pins.length >= 20) { A.toast('最多 20 個標記'); return; }
            var c = ctrl.map.getCenter(), input = d.querySelector('[data-pin]');
            pins.push({ at: [Math.round(c.lat * 1e6) / 1e6, Math.round(c.lng * 1e6) / 1e6], t: input.value.trim().slice(0, 40) });
            input.value = '';
            paintPins();
          } else { pins.splice(+b.getAttribute('data-rmpin'), 1); paintPins(); }
        });
        d.addEventListener('close', function () { if (ctrl) { ctrl.destroy(); ctrl = null; } });
      },
      check: function (data) { // 送出那一刻記下畫面（關掉對話框時地圖就收掉了）
        if (follow) { result = null; return ''; }
        if (!ctrl) return '地圖還在載入';
        var c = ctrl.map.getCenter(), z = Math.round(ctrl.map.getZoom() * 10) / 10, base = String(data.get('base') || 'photo');
        result = { at: [Math.round(c.lat * 1e6) / 1e6, Math.round(c.lng * 1e6) / 1e6, Math.max(6, Math.min(19, z))], year: 0, base: base, river: data.get('river') === 'on', pins: pins };
        return '';
      },
    }).then(function (data) {
      if (data) setAttrs(view, pos, { map: result });
      view.focus();
    });
  }
  function riverLines() {
    if (!S.linesP) S.linesP = fetch('/api/rivers/shape?name=' + encodeURIComponent(S.river) + '&basin=' + encodeURIComponent(S.basin || '')).then(function (r) { return r.json(); }).then(function (x) { S.lines = x.lines; return x.lines; });
    S.linesP.catch(function () { S.linesP = null; });
    return S.linesP;
  }

  /* ---------- 編輯器 ---------- */
  function placeholders(kind) {
    var PH = { title: '故事標題', subtitle: '一句話介紹這篇故事（選填）', chapter: '章名', heading: '小標題' };
    return new PM.state.Plugin({ props: { decorations: function (state) {
      var decos = [], sel = state.selection;
      state.doc.descendants(function (n, pos) {
        if (!n.isTextblock || n.content.size) return true;
        var ph = PH[n.type.name];
        var parent = state.doc.resolve(pos).parent;
        if (!ph && n.type.name === 'paragraph' && (sel.$from.parent === n || parent.childCount === (parent.type.name === 'story' ? 2 : 1))) ph = kind === 'note' ? '寫公告的內文…' : '寫點什麼…（輸入「## 」變小標、「- 」變清單、「> 」變引言）';
        if (ph) decos.push(PM.view.Decoration.node(pos, pos + n.nodeSize, { class: 'is-empty', 'data-ph': ph }));
        return false;
      });
      return PM.view.DecorationSet.create(state.doc, decos);
    } } });
  }
  function rules(schema) {
    var I = PM.inputrules, n = schema.nodes;
    return I.inputRules({ rules: [
      I.textblockTypeInputRule(/^(#{2,3})\s$/, n.heading, function (m) { return { level: m[1].length }; }),
      I.wrappingInputRule(/^\s*([-+*•])\s$/, n.bullet_list),
      I.wrappingInputRule(/^(\d+)\.\s$/, n.ordered_list, function (m) { return { order: +m[1] }; }, function (m, node) { return node.childCount + node.attrs.order === +m[1]; }),
      I.wrappingInputRule(/^\s*>\s$/, n.quote),
    ] });
  }
  function keys(schema, ed) {
    var C = PM.commands, L = PM.schemaList, n = schema.nodes, m = schema.marks;
    var k = {
      'Mod-z': PM.history.undo, 'Mod-y': PM.history.redo, 'Shift-Mod-z': PM.history.redo,
      'Mod-b': C.toggleMark(m.strong), 'Mod-i': C.toggleMark(m.em), 'Mod-u': C.toggleMark(m.underline),
      'Mod-k': function () { link(ed.view); return true; },
      'Mod-s': function () { if (ed.save) ed.save(true); return true; },
      'Shift-Enter': C.chainCommands(C.exitCode, function (state, dispatch) { if (dispatch) dispatch(state.tr.replaceSelectionWith(n.hard_break.create()).scrollIntoView()); return true; }),
      'Enter': L.splitListItem(n.list_item), 'Tab': L.sinkListItem(n.list_item), 'Shift-Tab': L.liftListItem(n.list_item),
    };
    return [PM.keymap.keymap(k), PM.keymap.keymap(C.baseKeymap)];
  }
  function make(kind, mount, json, onChange) {
    var schema = schemas()[kind], ed = { kind: kind };
    var doc;
    try { doc = schema.nodeFromJSON(json); doc.check(); } catch (e) { doc = schema.topNodeType.createAndFill(); A.toast('文件格式有問題，已重新整理成可以編輯的樣子'); }
    var state = PM.state.EditorState.create({ doc: doc, plugins: [rules(schema)].concat(keys(schema, ed), [PM.history.history(), PM.dropcursor.dropCursor({ color: 'var(--brand)', width: 3 }), PM.gapcursor.gapCursor(), placeholders(kind)], kind === 'story' ? [chapterIds()] : []) });
    ed.view = new PM.view.EditorView(mount, {
      state: state,
      nodeViews: views,
      attributes: { class: 'ed-doc rich' + (kind === 'note' ? ' ed-note' : ''), spellcheck: 'false' },
      dispatchTransaction: function (tr) {
        var view = ed.view, next = view.state.apply(tr);
        view.updateState(next);
        if (ed.tools) sync(ed);
        if (tr.docChanged) onChange(tr);
        if (ed.onSelect) ed.onSelect();
      },
      handleDoubleClickOn: function (view, pos, node, nodePos, event, direct) {
        if (direct && node.isAtom && node.isBlock && node.type.name !== 'act') { edit(view, nodePos); return true; }
        return false;
      },
    });
    return ed;
  }
  function toolbar(ed, root, before) {
    var tmp = el('div', '', TOOLS);
    ed.tools = tmp.firstChild;
    root.insertBefore(ed.tools, before);
    if (ed.kind === 'note') ed.tools.querySelectorAll('[data-cmd="footnote"]').forEach(function (b) { b.remove(); });
    ed.tools.addEventListener('mousedown', function (e) { if (e.target.closest('button')) e.preventDefault(); }); // 按工具列不讓編輯區失去選取
    ed.tools.addEventListener('click', function (e) { var b = e.target.closest('[data-cmd]'); if (b && b.tagName === 'BUTTON') command(ed, b.getAttribute('data-cmd'), b); });
    ed.tools.querySelector('[data-cmd="block"]').addEventListener('change', function (e) {
      var v = e.target.value, n = ed.view.state.schema.nodes, C = PM.commands;
      (v === 'p' ? C.setBlockType(n.paragraph) : v === 'ch' ? C.setBlockType(n.chapter) : C.setBlockType(n.heading, { level: v === 'h2' ? 2 : 3 }))(ed.view.state, ed.view.dispatch);
      ed.view.focus();
    });
    sync(ed);
    keyboardDock(ed);
  }
  /* 手機：工具列停在鍵盤正上方（visualViewport） */
  function keyboardDock(ed) {
    if (!window.visualViewport) return;
    ed.dock = function () {
      var vv = visualViewport, kb = Math.max(0, innerHeight - vv.height - vv.offsetTop);
      ed.tools.style.setProperty('--kb', kb + 'px');
      ed.tools.classList.toggle('is-kb', kb > 80);
    };
    visualViewport.addEventListener('resize', ed.dock);
    visualViewport.addEventListener('scroll', ed.dock);
  }
  /* 節點上的按鈕（data-ed）：章、段落、步、原子區塊的工具列 */
  function nodeButtons(ed, root) {
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ed]');
      if (!b) return;
      var nv = b.closest('.ed-nv');
      if (!nv || !nv.edView) return;
      e.preventDefault();
      var v = nv.edView, pos = v.getPos(), view = ed.view, what = b.getAttribute('data-ed');
      if (pos == null) return;
      if (what === 'hide') setAttrs(view, pos, { hidden: !v.node.attrs.hidden });
      else if (what === 'up' || what === 'down') move(view, pos, what === 'up' ? -1 : 1);
      else if (what === 'del') {
        var name = { scrolly: '這一段地圖敘事', step: '這一步' }[v.node.type.name];
        if (name) A.confirm('刪除' + name + '？', '裡面的內容會一起刪掉（可以用「復原」找回來）。', '刪除', true).then(function (ok) { if (ok) remove(view, v.getPos()); });
        else remove(view, pos);
      } else if (what === 'edit') edit(view, pos);
      else if (what === 'map') mapDialog(view, pos, false);
      else if (what === 'cover-map') mapDialog(view, pos, true);
      else if (what === 'add-step') insertAfter(view, { pos: pos, node: v.node }, newStep(view.state));
      else if (what === 'convert') A.confirm('改成一般內文？', '每一步的地圖設定會拿掉，文字與相片都留著（可以用「復原」找回來）。', '改成一般內文').then(function (ok) { if (ok) unwrap(view, v.getPos()); });
      else if (what === 'flip') setAttrs(view, pos, { side: v.node.attrs.side === 'left' ? 'right' : 'left' });
      else if (what === 'footnote') footnote(view, pos);
      else if (what === 'cover-img' || what === 'ch-img') photos({ title: what === 'ch-img' ? '章節封面（滿版相片壓上章名）' : '封面相片', min: 0, max: 1, items: [v.node.attrs.img], ok: '完成' })
        .then(function (r) { if (r) setAttrs(view, v.getPos(), { img: r.items[0] || null }); });
      else if (what === 'sound') { if (S.river) sound(view, pos); else A.toast('先綁一條河，才有那條河的錄音可以挑'); }
      else if (what === 'tag') riverTag(view, v);
    });
  }
  /* 河川標籤：故事寫什麼主題都可以，綁一條河才有整條河高亮、河川名片的即時資料與錄音，故事也會出現在那條河的名片上；可加其他河川標籤一起顯示 */
  function riverTag(view, cover) {
    var d = view.state.doc.attrs, field = A.riverField(d.river ? { river: d.river, basin: d.basin } : null), get = null;
    var extras = (Array.isArray(d.rivers) ? d.rivers : []).filter(function (r) { return r && r !== d.river; });
    A.dialog({ title: '河川標籤', ok: '完成', body: field.html
      + '<div class="field adm-form"><label for="edExtraRivers">其他河川標籤（選填，多條用頓號或逗號隔開）</label><input id="edExtraRivers" name="extra" maxlength="160" value="' + esc(extras.join('、')) + '" placeholder="例如 綠川"></div>'
      + '<p class="adm-note">主要河川控制地圖高亮、即時資料與錄音；其他河川標籤會一起顯示在故事封面與總覽卡片上。</p>',
      open: function (dlg) { get = field.bind(dlg); } }).then(function (data) {
      if (!data) return;
      var pick = get() || { river: '', basin: '' };
      var seen = {}, rivers = [];
      var add = function (x) { x = String(x || '').trim().slice(0, 40); if (x && !seen[x] && rivers.length < 8) { seen[x] = 1; rivers.push(x); } };
      add(pick.river);
      String(data.get('extra') || '').split(/[、,，\s]+/).forEach(add);
      S.river = pick.river;
      S.basin = pick.basin;
      S.linesP = null;
      view.dispatch(view.state.tr.setDocAttribute('river', pick.river).setDocAttribute('basin', pick.basin).setDocAttribute('rivers', rivers));
      if (cover && cover.paint) cover.paint();
      view.focus();
    });
  }

  /* 聽著讀：從這條河附近的公民科學錄音挑一段（沒挑就用名片資料的第一段） */
  function sound(view) {
    var cur = view.state.doc.attrs.sound, list = [];
    A.dialog({ title: '聽著讀的錄音', ok: '完成', wide: true, body: '<p class="adm-note">讀者按「聽著讀」時循環播放。只列可以播放的錄音（保留所有權利的不給音檔）。</p><div class="ed-sounds" data-sounds><p class="adm-wait"><span class="skel"></span></p></div>',
      open: function (d) {
        fetch('/api/river/profile?name=' + encodeURIComponent(S.river) + '&basin=' + encodeURIComponent(S.basin || '')).then(function (r) { return r.json(); }).then(function (p) {
          list = ((p.eco || {}).sounds || []).filter(function (x) { return x.audio; });
          var known = cur && list.some(function (x) { return x.audio === cur.audio; });
          d.querySelector('[data-sounds]').innerHTML = '<label class="adm-check"><input type="radio" name="s" value=""' + (cur ? '' : ' checked') + '>自動（河川名片的第一段錄音）</label>'
            + (cur && !known ? '<label class="adm-check"><input type="radio" name="s" value="keep" checked>' + esc((cur.name || '') + '・' + (cur.by || '')) + '（目前的）</label>' : '')
            + list.map(function (x, i) {
              return '<div class="ed-sound"><label class="adm-check"><input type="radio" name="s" value="' + i + '"' + (cur && cur.audio === x.audio ? ' checked' : '') + '>' + esc((x.name || x.sci || '') + '・' + (x.by || '') + '・' + (x.lic || '')) + '</label><audio controls preload="none" src="' + esc(x.audio) + '"></audio></div>';
            }).join('');
        }).catch(function () { d.querySelector('[data-sounds]').innerHTML = '<p class="adm-note">讀不到這條河的錄音</p>'; });
      } }).then(function (data) {
      if (!data) return;
      var v = data.get('s');
      if (v === 'keep' || v == null) return;
      var x = v === '' ? null : list[+v];
      view.dispatch(view.state.tr.setDocAttribute('sound', x ? { audio: x.audio, name: x.name || x.sci || '', by: x.by || '', lic: x.lic || '', page: R.href(x.page) || '' } : null));
    });
  }

  /* ---------- 版面上寫：右側地圖跟著游標所在的那一步 ---------- */
  function stageFollow(ed) {
    var timer = 0, want = '';
    ed.onSelect = function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (!S || S.ed !== ed || S.mode !== 'page' || matchMedia('(max-width: 959px)').matches) return;
        var st = ancestor(ed.view.state, 'step');
        if (!st) return;
        var dom = ed.view.nodeDOM(st.pos), section = dom && dom.closest('.ed-section'), stage = section && section.querySelector('.ed-stage');
        if (!stage) return;
        var m = mapFor(ed.view.state.doc, st.pos) || { at: S.home || [23.7, 120.95, 8], base: 'photo', river: true };
        if (!S.stageEl) {
          S.stageEl = el('div', 'story-stage-in');
          S.stageEl.innerHTML = '<div class="story-map"></div><span class="story-year" hidden></span>';
          A.script('/map.js').then(function () {
            return RiverEyeMap.create(S.stageEl.querySelector('.story-map'), { view: { lat: m.at[0], lon: m.at[1], z: m.at[2] }, remember: false, bare: true, base: 'photo' });
          }).then(function (c) { if (!S) { c.destroy(); return; } S.stageMap = c; want = ''; ed.onSelect(); }).catch(function () {});
        }
        if (S.stageEl.parentNode !== stage) { stage.appendChild(S.stageEl); if (S.stageMap) S.stageMap.map.invalidateSize(); }
        var key = JSON.stringify(m);
        if (!S.stageMap || key === want) return;
        want = key;
        var c = S.stageMap, tag = S.stageEl.querySelector('.story-year');
        c.map.setView([m.at[0], m.at[1]], m.at[2], { animate: false });
        var old = m.year || /^y:/.test(m.base || '');
        tag.hidden = !old;
        tag.textContent = old ? (m.year ? m.year + ' 年' : '歷史地圖') : '';
        (m.year ? c.year(m.year, m.at) : c.base(m.base || 'photo')).then(function (name) { if (want === key && old) tag.textContent = name; }, function () {});
        if (m.river && S.river) riverLines().then(function (lines) { if (want === key) c.highlight(lines); }).catch(function () {});
        else c.highlight(null);
        if (S.pinLayer) S.pinLayer.remove();
        if (m.pins && m.pins.length && window.L) S.pinLayer = L.layerGroup(m.pins.map(function (p) { return L.marker(p.at, { interactive: false, icon: L.divIcon({ className: 'story-pin', html: '<span>' + esc(p.t) + '</span>', iconSize: null }) }); })).addTo(c.map);
      }, 250);
    };
  }

  /* ---------- 左寫右看：右側的即時預覽（iframe 裡跑前台的 story.js，寬度與外觀可以切換） ---------- */
  function previewFrame(box) {
    var v = encodeURIComponent(A.ver), f = el('iframe', 'ed-frame');
    f.title = '預覽';
    f.srcdoc = '<!doctype html><html lang="zh-Hant-TW" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="rivereye-shell" content="' + esc(A.ver) + '">'
      + '<base href="' + location.origin + '/"><link rel="stylesheet" href="/styles.css?v=' + v + '"><style>body{background:var(--bg)}main{padding-bottom:40px}' + (document.getElementById('accentCSS') || { textContent: '' }).textContent + '</style>'
      + '<script src="/rich.js?v=' + v + '"></script><script src="/map.js?v=' + v + '"></script><script src="/river.js?v=' + v + '"></script><script src="/story.js?v=' + v + '"></script></head>'
      + '<body><main class="wide"><div id="storyView"><article id="storyPage"></article></div></main><script>'
      + 'var O=parent.location.origin,cur=null;addEventListener("message",function(e){if(e.origin!==O)return;var d=e.data||{};if(d.theme)document.documentElement.setAttribute("data-theme",d.theme);if(!d.doc)return;'
      + 'var y=scrollY;if(cur)cur.destroy();cur=RiverEyeStory.mount(document.getElementById("storyPage"),{slug:d.slug,doc:d.doc,published_at:d.at},{preview:true});requestAnimationFrame(function(){scrollTo(0,y);});});'
      + 'parent.postMessage({edReady:1},O);</script></body></html>';
    box.appendChild(f);
    return f;
  }

  /* ---------- 故事編輯器 ---------- */
  function story(container, st, opts) {
    var ed;
    var saved = null;
    try { saved = localStorage.getItem('rivereye-ed-mode'); } catch (_) {}
    var E = S = { river: st.river, basin: st.basin, mode: saved === 'split' ? 'split' : 'page', device: 'phone', theme: document.documentElement.getAttribute('data-theme') || 'light', rev: st.rev, saved: JSON.stringify(st.doc) };
    var cover = (st.doc.content || [])[0];
    E.home = cover && cover.attrs && cover.attrs.map ? cover.attrs.map.at : null;
    container.innerHTML = '<div class="ed" data-mode="' + E.mode + '"><div class="ed-head"><div class="adm-seg ed-modes" role="group" aria-label="編輯模式">'
      + '<button type="button" data-mode="page" aria-pressed="' + (E.mode === 'page') + '">在版面上寫</button><button type="button" data-mode="split" aria-pressed="' + (E.mode === 'split') + '">左寫右看</button></div>'
      + '<span class="ed-status" data-status role="status">已儲存</span><button type="button" class="btn btn--small btn--secondary" data-commit>存檔留言</button><button type="button" class="btn btn--small btn--secondary ed-pv-open" data-pv-open>預覽</button></div>'
      + '<div class="ed-main"><div class="ed-left"></div><div class="ed-right"><div class="ed-pv-bar"><div class="adm-seg"><button type="button" data-dev="phone" aria-pressed="true">手機</button><button type="button" data-dev="desk" aria-pressed="false">電腦</button></div>'
      + '<div class="adm-seg"><button type="button" data-th="light" aria-pressed="' + (E.theme === 'light') + '">淺色</button><button type="button" data-th="dark" aria-pressed="' + (E.theme === 'dark') + '">深色</button></div>'
      + '<button type="button" class="btn btn--small btn--secondary ed-pv-close" data-pv-close>回到編輯</button></div><div class="ed-pv-box" data-pvbox></div></div></div></div>';
    var root = container.querySelector('.ed'), left = root.querySelector('.ed-left');
    ed = make('story', left, st.doc, changed);
    toolbar(ed, root, root.querySelector('.ed-main'));
    nodeButtons(ed, left);
    stageFollow(ed);
    ed.save = function (now) { return save(now); };
    E.ed = ed;

    /* 自動儲存 */
    var timer = 0, inflight = null, again = false, failed = false, clash = null, status = root.querySelector('[data-status]');
    function say(text, cls) { status.textContent = text; status.className = 'ed-status' + (cls ? ' is-' + cls : ''); }
    function changed() {
      clearTimeout(timer);
      say('有修改…');
      timer = setTimeout(save, 2000);
      clearTimeout(E.pvt);
      E.pvt = setTimeout(pushPreview, 900);
    }
    function save(now) {
      clearTimeout(timer);
      if (inflight) { again = true; return inflight; }
      var doc = ed.view.state.doc.toJSON(), js = JSON.stringify(doc);
      if (js === E.saved) { if (!failed) say('已儲存'); return Promise.resolve(); }
      say('儲存中…');
      inflight = A.api('PUT', '/api/admin/stories/' + st.id + '/draft', { rev: E.rev, doc: doc }).then(function (r) {
        E.rev = r.rev;
        E.saved = js;
        failed = false;
        say('已儲存・' + A.when(r.at).slice(11));
        if (opts.saved) opts.saved(r.rev, r.at, doc);
      }, function (e) {
        failed = true;
        if (e.status === 409) { clash = e.data || {}; return; } // 存檔結束後再問（不能接在這個存檔的 promise 上）
        if (e.status === 400) { say('沒存到：' + e.message, 'err'); return; }
        say('沒存到（' + e.message + '），稍後自動再試', 'err');
        timer = setTimeout(save, 10000);
      }).finally(function () {
        inflight = null;
        if (clash) { var d = clash; clash = null; again = false; conflict(d); return; }
        if (again) { again = false; save(); }
      });
      void now;
      return inflight;
    }
    function commit(note) {
      clearTimeout(timer);
      return (inflight || Promise.resolve()).then(function () {
        var doc = ed.view.state.doc.toJSON(), js = JSON.stringify(doc);
        say('儲存中…');
        inflight = A.api('PUT', '/api/admin/stories/' + st.id + '/draft', { rev: E.rev, doc: doc, note: note, mark: true }).then(function (r) {
          E.rev = r.rev;
          E.saved = js;
          failed = false;
          say('已存檔留言・' + A.when(r.at).slice(11));
          if (opts.saved) opts.saved(r.rev, r.at, doc);
          A.toast('已存檔並留下說明');
        }, function (e) {
          failed = true;
          if (e.status === 409) { clash = e.data || {}; return; }
          say('沒存到：' + e.message, 'err');
          throw e;
        }).finally(function () {
          inflight = null;
          if (clash) { var d = clash; clash = null; again = false; conflict(d); return; }
          if (again) { again = false; save(); }
        });
        return inflight;
      });
    }
    function conflict(d) {
      say('別處改過了', 'err');
      return A.dialog({ title: '這篇故事在別處改過了', ok: '用我這邊的覆蓋', danger: true,
        body: '<p class="adm-dlg-text">' + esc(d.updated_by || '有人') + ' 在 ' + A.when(d.updated_at) + ' 存了新的版本（第 ' + d.rev + ' 版）。<br>可以重新載入看對方的版本（你這邊沒存到的修改會不見），或用你這邊的覆蓋（對方那一版會留在歷史版本裡）。</p>'
          + '<button type="button" class="btn btn--secondary btn--block" data-reload>重新載入對方的版本</button>',
        open: function (dlg) {
          dlg.querySelector('[data-reload]').addEventListener('click', function () {
            dlg.querySelector('[data-cancel]').click();
            A.api('GET', '/api/admin/stories/' + st.id).then(function (fresh) {
              E.rev = fresh.rev;
              E.saved = JSON.stringify(fresh.doc);
              failed = false;
              var schema = schemas().story;
              ed.view.updateState(PM.state.EditorState.create({ doc: schema.nodeFromJSON(fresh.doc), plugins: ed.view.state.plugins }));
              sync(ed);
              say('已載入第 ' + fresh.rev + ' 版');
              if (opts.saved) opts.saved(fresh.rev, fresh.updated_at, fresh.doc);
            });
          });
        } }).then(function (ok) { if (ok) { E.rev = d.rev; failed = false; return save(true); } });
    }
    function onUnload(e) { if (inflight || JSON.stringify(ed.view.state.doc.toJSON()) !== E.saved) { save(); e.preventDefault(); e.returnValue = ''; } }
    window.addEventListener('beforeunload', onUnload);
    A.leave = function () { // 換到後台別頁：先存；上一次存檔失敗才問
      if (JSON.stringify(ed.view.state.doc.toJSON()) === E.saved) return true;
      if (failed) return window.confirm('還有修改沒存到，確定要離開？');
      save();
      return true;
    };

    /* 模式與預覽 */
    var frame = null, ready = false;
    function pushPreview() {
      if (!frame || !ready || (E.mode !== 'split' && !root.classList.contains('is-pv'))) return;
      frame.contentWindow.postMessage({ doc: ed.view.state.doc.toJSON(), slug: st.slug, at: st.published_at, theme: E.theme }, location.origin);
    }
    function onMessage(e) { if (e.origin === location.origin && e.data && e.data.edReady && frame && e.source === frame.contentWindow) { ready = true; pushPreview(); } }
    window.addEventListener('message', onMessage);
    function ensureFrame() { if (!frame) { frame = previewFrame(root.querySelector('[data-pvbox]')); } fit(); pushPreview(); }
    function fit() { // 電腦寬度在窄欄裡縮小顯示
      if (!frame) return;
      var box = root.querySelector('[data-pvbox]'), w = box.clientWidth || 390, devW = E.device === 'desk' ? 1280 : 390, scale = Math.min(1, w / devW);
      frame.style.width = devW + 'px';
      frame.style.height = Math.round((box.clientHeight || 700) / scale) + 'px';
      frame.style.transform = scale < 1 ? 'scale(' + scale + ')' : '';
    }
    function mode(m) {
      E.mode = m;
      try { localStorage.setItem('rivereye-ed-mode', m); } catch (_) {}
      root.setAttribute('data-mode', m);
      root.querySelectorAll('[data-mode]').forEach(function (b) { if (b.tagName === 'BUTTON') b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') === m)); });
      if (m === 'split' && matchMedia('(min-width: 1100px)').matches) ensureFrame();
      if (ed.onSelect) ed.onSelect();
    }
    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-mode], [data-dev], [data-th], [data-pv-open], [data-pv-close], [data-commit]');
      if (!b || b.tagName !== 'BUTTON') return;
      if (b.hasAttribute('data-mode')) mode(b.getAttribute('data-mode'));
      else if (b.hasAttribute('data-dev')) { E.device = b.getAttribute('data-dev'); root.querySelectorAll('[data-dev]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); fit(); }
      else if (b.hasAttribute('data-th')) { E.theme = b.getAttribute('data-th'); root.querySelectorAll('[data-th]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); if (frame && ready) frame.contentWindow.postMessage({ theme: E.theme }, location.origin); }
      else if (b.hasAttribute('data-pv-open')) { root.classList.add('is-pv'); ensureFrame(); history.pushState({ admPv: 1 }, ''); }
      else if (b.hasAttribute('data-pv-close')) closePv();
      else if (b.hasAttribute('data-commit')) {
        A.dialog({
          title: '存檔留言', ok: '儲存',
          body: '<div class="field adm-form"><label for="edCommitNote">這次改了什麼</label><input id="edCommitNote" name="note" required maxlength="200" placeholder="例如：補完專訪第二段、修正錯字"></div>'
            + '<p class="adm-note">會存成一筆重點版本並記下你的帳號，不會直接發布。</p>',
        }).then(function (data) {
          if (!data) return;
          var note = String(data.get('note') || '').trim();
          if (note) A.run(b, function () { return commit(note); }).catch(function () {});
        });
      }
    });
    function closePv() { root.classList.remove('is-pv'); if (history.state && history.state.admPv) history.back(); }
    function onPop() { if (root.classList.contains('is-pv') && !(history.state && history.state.admPv)) root.classList.remove('is-pv'); }
    window.addEventListener('popstate', onPop, true);
    window.addEventListener('resize', fit);
    mode(E.mode);
    if (!coarse) ed.view.focus();

    return {
      flush: function () { return save(true); },
      saving: function () { return inflight || save(true); },
      commit: commit,
      dirty: function () { return JSON.stringify(ed.view.state.doc.toJSON()) !== E.saved; },
      destroy: function () {
        clearTimeout(timer);
        window.removeEventListener('beforeunload', onUnload);
        window.removeEventListener('message', onMessage);
        window.removeEventListener('popstate', onPop, true);
        window.removeEventListener('resize', fit);
        if (ed.dock) { visualViewport.removeEventListener('resize', ed.dock); visualViewport.removeEventListener('scroll', ed.dock); }
        if (E.stageMap) E.stageMap.destroy();
        A.leave = null;
        ed.view.destroy();
        if (S === E) S = null;
      },
    };
  }

  /* ---------- 公告編輯器（簡化版：文字與相片） ---------- */
  function note(container, json) {
    S = S || { river: '', basin: '' };
    container.innerHTML = '<div class="ed is-note"><div class="ed-main"><div class="ed-left"></div></div></div>';
    var root = container.querySelector('.ed'), left = root.querySelector('.ed-left');
    var start = JSON.stringify(json && json.type === 'note' ? json : { type: 'note', content: [] });
    var doc = JSON.parse(start);
    if (!doc.content || !doc.content.length) doc.content = [{ type: 'paragraph' }];
    var ed = make('note', left, doc, function () {});
    toolbar(ed, root, root.querySelector('.ed-main'));
    nodeButtons(ed, left);
    var clean = JSON.stringify(ed.view.state.doc.toJSON());
    return {
      doc: function () { return ed.view.state.doc.toJSON(); },
      dirty: function () { return JSON.stringify(ed.view.state.doc.toJSON()) !== clean; },
      clean: function () { clean = JSON.stringify(ed.view.state.doc.toJSON()); },
      destroy: function () { if (ed.dock) { visualViewport.removeEventListener('resize', ed.dock); visualViewport.removeEventListener('scroll', ed.dock); } ed.view.destroy(); },
    };
  }

  /* 載入相依：ProseMirror、rich.js、相片處理、地圖、故事（預覽） */
  function load() {
    A.style('/vendor/prosemirror.css');
    A.style('/admin-editor.css');
    return Promise.all([A.script('/vendor/prosemirror.js'), A.script('/rich.js'), A.script('/photo.js'), A.script('/map.js')]).then(function () {
      PM = window.PM;
      R = window.RiverEyeRich;
    });
  }
  var loading = null;
  window.RiverEyeEditor = {
    ready: function () { return loading || (loading = load()); },
    story: function (container, st, opts) {
      container.innerHTML = '<p class="adm-wait"><span class="skel"></span><span class="skel skel--w60"></span></p>';
      var api = { flush: function () { return Promise.resolve(); }, saving: function () { return Promise.resolve(); }, dirty: function () { return false; }, destroy: function () { dead = true; } }, dead = false;
      window.RiverEyeEditor.ready().then(function () {
        if (dead) return;
        var real = story(container, st, opts || {});
        Object.assign(api, real);
      }, function (e) { container.innerHTML = '<p class="adm-empty">編輯器載入失敗：' + esc(e.message) + '</p>'; });
      return api;
    },
    note: function (container, json) { return note(container, json); }, // 先 ready()
  };
})();
