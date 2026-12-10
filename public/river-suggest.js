/* river-suggest.js：河川名稱提示與座標衍生資訊（附近河川、水情）。
 * 同名多碼必須從含代碼的選項明確選取，不默默綁定第一筆；過期的非同步回覆一律丟棄。
 * 對外：pick() 目前綁定、reset()、restore(river)、coordChanged()（座標被程式改寫後呼叫）、onChange（自動帶值時通知）。 */
(function () {
  'use strict';
  var selected = null;
  var explicit = false;
  var items = [];
  var lastQuery = '';
  var querySeq = 0;
  var coordSeq = 0;
  var queryAbort = null, riverAbort = null, hydroAbort = null;
  var queryTimer = 0, coordTimer = 0;
  var api = { pick: function () { return selected; }, reset: reset, restore: restore, coordChanged: refreshCoordinate, onChange: null };

  function $(id) { return document.getElementById(id); }
  function notify() { if (api.onChange) api.onChange(); }
  function optionLabel(item) {
    return [item.name, item.code, item.basin_name || '', item.authority || ''].filter(Boolean).join('・');
  }
  function setHint(text) { if ($('riverHint')) $('riverHint').textContent = text; }
  function choose(item, isExplicit) {
    selected = item ? { name: item.name, code: item.code, basin: item.basin_name || item.basin || '', authority: item.authority || '' } : null;
    explicit = Boolean(isExplicit && selected);
    if (!selected) return;
    var basin = selected.basin && !/流域$/.test(selected.basin) ? selected.basin + '流域' : selected.basin; // 兩個來源一個帶「流域」一個不帶
    setHint([basin, selected.authority].filter(Boolean).join('・')); // 對應到的流域與管理機關
  }
  function matchCurrent() {
    var input = $('r-river');
    if (!input) return;
    var text = input.value.trim();
    var exact = items.find(function (item) { return optionLabel(item) === text; });
    if (exact) { input.value = exact.name; choose(exact, true); notify(); return; }
    if (explicit && selected && selected.name === text) return;
    var matches = items.filter(function (item) { return item.name === text; });
    if (matches.length === 1) { choose(matches[0], false); return; }
    choose(null, false);
    setHint(matches.length > 1 ? '有 ' + matches.length + ' 條同名河川，請從清單選一條' : '');
  }
  function renderOptions(next) {
    items = Array.isArray(next) ? next : [];
    var list = $('riverList');
    if (list) {
      list.replaceChildren();
      items.forEach(function (item) {
        var option = document.createElement('option');
        option.value = optionLabel(item);
        list.appendChild(option);
      });
    }
    matchCurrent();
  }
  async function query(text) {
    if (text === lastQuery) { matchCurrent(); return; }
    lastQuery = text;
    var seq = ++querySeq;
    if (queryAbort) queryAbort.abort();
    if (Array.from(text).length < 2) { renderOptions([]); return; }
    queryAbort = new AbortController();
    try {
      var response = await fetch('/api/rivers?q=' + encodeURIComponent(text) + '&limit=8', { signal: queryAbort.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var data = await response.json();
      if (seq !== querySeq) return;
      renderOptions(data.items);
    } catch (error) {
      if (seq !== querySeq || error.name === 'AbortError') return;
      lastQuery = '';
      renderOptions([]); // 提示只是輔助：取不到就照填，不另外報錯
    }
  }

  function coordinate() {
    var input = $('r-coord');
    var parts = input ? input.value.trim().split(/[,，;\s]+/).filter(Boolean) : [];
    if (parts.length !== 2 || !parts.every(function (part) { return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(part); })) return null;
    var lat = Number(parts[0]), lon = Number(parts[1]);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { lat: lat, lon: lon };
  }
  function invalidateCoordinate() {
    ++coordSeq;
    if (riverAbort) riverAbort.abort();
    if (hydroAbort) hydroAbort.abort();
    clearTimeout(coordTimer);
  }
  function distance(m) { return m >= 1000 ? (m / 1000).toFixed(1) + ' 公里' : Math.round(m) + ' 公尺'; }
  function node(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }
  /* 水情列：標題、站名＋距離，第二行是數值。說明（未品管、不等於現場水深）放在常見問題。 */
  function hydroRows(data) {
    var rows = [];
    var level = data.water_level || {};
    if (level.station) {
      var facts = [];
      if (level.water_level_m != null) {
        facts.push('水位 ' + Number(level.water_level_m).toFixed(2) + ' 公尺');
        if (level.observed_at) facts.push(String(level.observed_at).slice(11, 16));
        if (level.margin_to_level_3_m != null) facts.push('距三級警戒 ' + level.margin_to_level_3_m + ' 公尺');
        else if (level.margin_to_level_2_m != null) facts.push('距二級警戒 ' + level.margin_to_level_2_m + ' 公尺');
      }
      if (level.stale) facts.push('資料逾時');
      if (level.notice) facts.push(level.notice);
      rows.push(['水位站', level.station, level.station_distance_m, facts.join('　'), null]);
    }
    var camera = data.camera || {};
    if (camera.name) rows.push(['監視影像', camera.name, camera.distance_m, '', /^https:\/\//.test(camera.image_url || '') ? camera.image_url : null]);
    return rows;
  }
  function renderHydro(data) {
    var box = $('hydroBox'), peek = $('hydroPeek');
    var rows = hydroRows(data);
    if (peek) peek.textContent = rows.length ? rows[0][1] + '・' + distance(rows[0][2]) : '附近沒有測站';
    box.replaceChildren.apply(box, rows.map(function (r) {
      var item = node('div', 'hydro-row');
      item.append(node('span', 'hydro-kind', r[0]), node('b', '', r[1]), node('span', 'hydro-far', distance(r[2])));
      if (r[3]) item.append(node('span', 'hydro-facts', r[3]));
      if (r[4]) {
        var link = node('a', 'hydro-link', '查看影像');
        link.href = r[4];
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        item.append(link);
      }
      return item;
    }));
  }
  async function loadHydro(point, seq) {
    var card = $('hydroCard'), box = $('hydroBox');
    if (!card || !box) return;
    hydroAbort = new AbortController();
    card.hidden = false;
    box.textContent = '讀取中…';
    if ($('hydroPeek')) $('hydroPeek').textContent = '';
    try {
      var response = await fetch('/api/hydro?lat=' + point.lat + '&lon=' + point.lon, { signal: hydroAbort.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var data = await response.json();
      if (seq !== coordSeq) return;
      renderHydro(data);
    } catch (error) {
      if (seq !== coordSeq || error.name === 'AbortError') return;
      card.hidden = true; // 水情只是參考：取不到就不顯示
    }
  }
  async function loadRiver(point, seq) {
    var input = $('r-river');
    if (!input || input.dataset.touched) return;
    riverAbort = new AbortController();
    try {
      var response = await fetch('/api/river-info?lat=' + point.lat + '&lon=' + point.lon, { signal: riverAbort.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var data = await response.json();
      if (seq !== coordSeq || input.dataset.touched) return;
      var river = data.river || {}, spatial = data.spatial || {};
      if (!river.name || !(spatial.distance_to_river_m >= 0 && spatial.distance_to_river_m <= 1000) || !(spatial.confidence >= 0.6)) return;
      input.value = river.name;
      if (river.code) choose({ name: river.name, code: river.code, basin_name: (data.basin && data.basin.names || [])[0] || '', authority: river.authority || '' }, true);
      else { choose(null, false); setHint('依座標推測，請確認'); }
      if (data.warning) setHint(data.warning);
      notify();
      await query(river.name);
    } catch (_) { /* 河川提示只是參考，取不到時保留手填。 */ }
  }
  /* 座標換了：自動帶入（未手改）的河川名稱作廢，重新查附近河川與水情。 */
  function refreshCoordinate() {
    invalidateCoordinate();
    var input = $('r-river');
    if (input && !input.dataset.touched && input.value) {
      input.value = '';
      ++querySeq;
      if (queryAbort) queryAbort.abort();
      lastQuery = '';
      choose(null, false);
      setHint('');
      renderOptions([]);
      notify();
    }
    var point = coordinate();
    if (!point) { if ($('hydroCard')) $('hydroCard').hidden = true; return; }
    var seq = coordSeq;
    loadHydro(point, seq);
    loadRiver(point, seq);
  }

  function reset() {
    clearTimeout(queryTimer);
    invalidateCoordinate();
    ++querySeq;
    if (queryAbort) queryAbort.abort();
    lastQuery = '';
    items = [];
    selected = null;
    explicit = false;
    if ($('riverList')) $('riverList').replaceChildren();
    if ($('r-river')) delete $('r-river').dataset.touched;
    if ($('hydroCard')) $('hydroCard').hidden = true;
    setHint('');
  }
  /* 還原草稿：名稱視為使用者確認過的值，不再被座標覆寫。 */
  function restore(river) {
    reset();
    if ($('r-river')) $('r-river').dataset.touched = '1';
    if (river && river.code) choose(river, true);
    refreshCoordinate();
  }

  function boot() {
    var input = $('r-river'), coord = $('r-coord');
    if (!input || !coord) return;
    input.addEventListener('input', function () {
      input.dataset.touched = '1';
      explicit = false;
      matchCurrent();
      clearTimeout(queryTimer);
      // debounce 前先作廢舊回覆：清空名稱時，慢回應不能把舊選項帶回來。
      ++querySeq;
      if (queryAbort) queryAbort.abort();
      lastQuery = '';
      queryTimer = setTimeout(function () { query(input.value.trim()); }, 250);
    });
    input.addEventListener('change', matchCurrent);
    coord.addEventListener('input', function () {
      invalidateCoordinate();
      if ($('hydroCard')) $('hydroCard').hidden = true;
      coordTimer = setTimeout(refreshCoordinate, 400);
    });
  }
  window.RiverSuggest = api;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
