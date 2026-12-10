/* outbox.js：裝置暫存（IndexedDB）——待傳紀錄、紀錄草稿與送件。頁面與 service worker 共用，不碰 DOM。
 * 一則紀錄是一段聲音或幾張相片（或兩者都有）：只有錄音的也能暫存與補送。
 * 相片以 ArrayBuffer 存在獨立的 photos 表：清單只讀小筆資料，也避開部分 Safari 版本 Blob 入庫後讀不回的問題。
 * 每張相片列只屬於一個容器（草稿或某則待傳回報），所有搬移都在單一交易內完成。
 * 待傳回報不因期限或配額自動刪除：只有收到伺服器有效編號，或使用者明確取消才移除。 */
(function (root) {
'use strict';
var DB_NAME = 'rivereye';
var REPORTS = 'outbox', PHOTOS = 'photos', DRAFT = 'draft', DRAFT_KEY = 'current';
var MAX_PENDING = 20;
var SEND_MAX_MS = 30 * 60 * 1000;
var LEASE_MS = SEND_MAX_MS + 60 * 1000; // 沒有 Web Locks 的瀏覽器靠租約：至少要比最長送件時間長
var FIELDS = ['request_id', 'river', 'river_code', 'basin', 'authority', 'location', 'category', 'description', 'contact', 'taken_at', 'photo_lat', 'photo_lon',
  'other_what', 'capsule', 'capsule_at', 'align_to', 'bearing', 'tags', 'tags_no']; // 第二行是 v112 起的欄位：舊版存的回報沒有，送出時是空的（伺服器當作沒填）
var owner = uid();
var locks = root.navigator && root.navigator.locks;
var dbJob = null;
var flushJob = null;
var flushAgain = false;
var listeners = [];
var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('rivereye-outbox') : null;
if (channel) channel.onmessage = function () { emit(); };

function noop() {}

function uid() {
  var c = root.crypto;
  if (c.randomUUID) return c.randomUUID();
  var bytes = c.getRandomValues(new Uint8Array(16));
  return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
}

function emit() { listeners.slice().forEach(function (fn) { try { fn(); } catch (_) {} }); }
function changed() { emit(); if (channel) channel.postMessage('changed'); }

function open() {
  if (!dbJob) {
    dbJob = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(REPORTS)) db.createObjectStore(REPORTS, { autoIncrement: true });
        if (!db.objectStoreNames.contains(PHOTOS)) db.createObjectStore(PHOTOS, { autoIncrement: true });
        if (!db.objectStoreNames.contains(DRAFT)) db.createObjectStore(DRAFT);
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () { db.close(); dbJob = null; };
        db.onclose = function () { dbJob = null; };
        resolve(db);
      };
      req.onerror = function () { reject(req.error || new Error('無法開啟裝置儲存空間')); };
      req.onblocked = function () { reject(new Error('手機儲存被本站的其他分頁占用，請關閉其他分頁後重試')); };
    });
    dbJob.catch(function () { dbJob = null; });
  }
  return dbJob;
}

/* 單一交易：work(tx, done, abort)。交易完成才 resolve；abort(err) 以 err 拒絕。
 * iOS 背景久了會關閉連線（InvalidStateError），重新開啟後重試一次。 */
function run(stores, mode, work, retried) {
  return open().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx, result, reason = null;
      try { tx = db.transaction(stores, mode); }
      catch (e) { dbJob = null; reject(e); return; }
      tx.oncomplete = function () { resolve(result); };
      tx.onabort = function () { reject(reason || tx.error || new Error('裝置儲存未完成，請重試')); };
      try {
        work(tx, function (value) { result = value; }, function (error) { reason = error; tx.abort(); });
      } catch (e) {
        reason = e;
        try { tx.abort(); } catch (_) { reject(e); }
      }
    });
  }).catch(function (e) {
    if (!retried && e && e.name === 'InvalidStateError') return run(stores, mode, work, true);
    throw e;
  });
}

function bytesOf(blob) { return blob.arrayBuffer ? blob.arrayBuffer() : new Response(blob).arrayBuffer(); }

/* 相片列：{ name, type, bytes, thumb, meta, hash }；先在交易外讀成 bytes，交易內只做寫入。 */
function rowOf(photo) {
  return Promise.all([bytesOf(photo.file), photo.thumb ? bytesOf(photo.thumb) : null]).then(function (parts) {
    return {
      name: photo.name || photo.file.name || 'photo.jpg', type: photo.file.type || 'image/jpeg',
      bytes: parts[0], thumb: parts[1], meta: photo.meta || null, hash: photo.hash || ''
    };
  });
}

function blobOf(row) { return new Blob([row.bytes], { type: row.type || 'image/jpeg' }); }

/* 依序讀相片列；遺失的位置回 null。 */
function loadPhotos(keys) {
  keys = keys || [];
  if (!keys.length) return Promise.resolve([]);
  return run([PHOTOS], 'readonly', function (tx, done) {
    var store = tx.objectStore(PHOTOS), out = new Array(keys.length), left = keys.length;
    keys.forEach(function (key, i) {
      store.get(key).onsuccess = function (e) {
        var row = e.target.result;
        out[i] = row ? Object.assign({ key: key }, row) : null;
        if (!--left) done(out);
      };
    });
  });
}

function dropAll(photoStore, keys) { (keys || []).forEach(function (key) { photoStore.delete(key); }); }

/* ---- 分頁存活：每個分頁開著的期間持有自己的 tab 鎖，鎖隨分頁關閉或被系統結束自動釋放。 ---- */
function tabLock(tab) { return 'rivereye-tab-' + tab; }

/* 持有 tab 鎖。同一 id 已被另一個開著的分頁持有（「複製分頁」會連 sessionStorage 一起複製）時回 false。 */
function hold(tab) {
  if (!locks) return Promise.resolve(true);
  return new Promise(function (resolve) {
    locks.request(tabLock(tab), { ifAvailable: true }, function (lock) {
      resolve(Boolean(lock));
      return lock ? new Promise(noop) : null;
    }).catch(function () { resolve(true); });
  });
}

/* 草稿的主人分頁是否還開著：true／false；瀏覽器不支援查詢時回 null。 */
function alive(tab) {
  if (!locks || !locks.query) return Promise.resolve(null);
  return locks.query().then(function (state) {
    return (state.held || []).some(function (l) { return l.name === tabLock(tab); });
  }, function () { return null; });
}

/* ---- 草稿：一次只有一份，由建立它的分頁（tab id，存於 sessionStorage）擁有；只有擁有者能改寫。 ---- */
function draftOf(tx, fn) {
  tx.objectStore(DRAFT).get(DRAFT_KEY).onsuccess = function (e) { fn(e.target.result || null); };
}

var draft = {
  peek: function () {
    return run([DRAFT], 'readonly', function (tx, done) { draftOf(tx, done); });
  },
  /* 接手草稿。seen 是先前讀到的草稿：只有它仍是同一份（主人與時間都沒變）才接手，
   * 不會搶走另一個分頁剛建立的新草稿。 */
  claim: function (tab, seen) {
    return run([DRAFT], 'readwrite', function (tx, done) {
      draftOf(tx, function (d) {
        if (!d || !same(d, seen)) { done(null); return; }
        d.owner = tab;
        tx.objectStore(DRAFT).put(d, DRAFT_KEY);
        done(d);
      });
    });
  },
  /* 新增已處理好的相片：寫入相片列並掛到草稿，同一交易；草稿屬於其他分頁時不寫（回 null）。 */
  addPhoto: function (tab, photo) {
    return rowOf(photo).then(function (row) {
      return run([PHOTOS, DRAFT], 'readwrite', function (tx, done) {
        draftOf(tx, function (d) {
          if (d && d.owner !== tab) { done(null); return; }
          tx.objectStore(PHOTOS).add(row).onsuccess = function (e) {
            d = d || { owner: tab, form: null, entry: null, photos: [] };
            d.photos.push(e.target.result);
            d.ts = Date.now();
            tx.objectStore(DRAFT).put(d, DRAFT_KEY);
            done(e.target.result);
          };
        });
      });
    });
  },
  removePhoto: function (tab, key) {
    return run([PHOTOS, DRAFT], 'readwrite', function (tx) {
      draftOf(tx, function (d) {
        if (!d || d.owner !== tab) return;
        tx.objectStore(PHOTOS).delete(key);
        d.photos = d.photos.filter(function (k) { return k !== key; });
        tx.objectStore(DRAFT).put(d, DRAFT_KEY);
      });
    });
  },
  /* 表單狀態（由 report.js 定義形狀）；沒有草稿時建立。成功回傳草稿目前的相片 key，
   * 讓頁面發現「以為已存、其實不在草稿裡」的相片（草稿曾被別的分頁接手或捨棄）；草稿屬於其他分頁回 false。 */
  saveForm: function (tab, form) {
    return run([DRAFT], 'readwrite', function (tx, done) {
      draftOf(tx, function (d) {
        if (d && d.owner !== tab) { done(false); return; }
        d = d || { owner: tab, photos: [] };
        d.form = form;
        d.entry = null;
        d.ts = Date.now();
        tx.objectStore(DRAFT).put(d, DRAFT_KEY);
        var keys = d.photos.slice();
        keys.audio = d.audio == null ? null : d.audio; // 錄音的 key 一起交回（同樣用來發現「以為存了其實不在」）
        done(keys);
      });
    });
  },
  /* 環境錄音（一則一段）：跟相片一樣存在 photos 表（kind: audio），草稿以 audio 欄指向它；換一段就刪掉舊的。 */
  setAudio: function (tab, sound) {
    return bytesOf(sound.blob).then(function (bytes) {
      var row = { kind: 'audio', name: 'sound.wav', type: 'audio/wav', bytes: bytes, thumb: null, meta: { secs: sound.secs }, hash: '' };
      return run([PHOTOS, DRAFT], 'readwrite', function (tx, done) {
        draftOf(tx, function (d) {
          if (d && d.owner !== tab) { done(null); return; }
          var store = tx.objectStore(PHOTOS);
          if (d && d.audio != null) store.delete(d.audio);
          store.add(row).onsuccess = function (e) {
            d = d || { owner: tab, form: null, entry: null, photos: [] };
            d.audio = e.target.result;
            d.ts = Date.now();
            tx.objectStore(DRAFT).put(d, DRAFT_KEY);
            done(e.target.result);
          };
        });
      });
    });
  },
  removeAudio: function (tab) {
    return run([PHOTOS, DRAFT], 'readwrite', function (tx) {
      draftOf(tx, function (d) {
        if (!d || d.owner !== tab || d.audio == null) return;
        tx.objectStore(PHOTOS).delete(d.audio);
        d.audio = null;
        tx.objectStore(DRAFT).put(d, DRAFT_KEY);
      });
    });
  },
  /* 捨棄草稿與它的相片：本分頁的草稿（送出成功或清空），或使用者在提示中捨棄的那一份（seen）。
   * 回傳是否真的刪除。 */
  discard: function (tab, seen) {
    return run([PHOTOS, DRAFT], 'readwrite', function (tx, done) {
      draftOf(tx, function (d) {
        if (!d || (seen ? !same(d, seen) : d.owner !== tab)) { done(false); return; }
        dropAll(tx.objectStore(PHOTOS), d.photos.concat(d.audio == null ? [] : [d.audio]));
        tx.objectStore(DRAFT).delete(DRAFT_KEY);
        done(true);
      });
    });
  }
};

function same(a, b) { return Boolean(b) && a.owner === b.owner && a.ts === b.ts; }

/* ---- 待傳回報 ----
 * 送件中的判定：有 Web Locks 時以「送件鎖」為準——鎖隨持有的分頁或 worker 消失自動釋放，
 * 送到一半被關掉的分頁不會讓這則回報卡住；沒有 Web Locks 的瀏覽器才看租約期限。 */
function lockName(key) { return 'rivereye-send-' + key; }

/* 修改、取消、重送前先拿到這則的送件鎖：拿得到代表沒有分頁或 worker 正在送它，
 * 而且持有期間也不會有人開始送。locked 為 true 時，殘留的租約來自已消失的送件者。 */
function exclusive(key, work) {
  if (!locks) return work(false);
  return locks.request(lockName(key), { ifAvailable: true }, function (lock) {
    if (!lock) throw new Error(SENDING);
    return work(true);
  });
}

/* 目前正在送件的 key 集合；不支援查詢時回 null（改看租約）。 */
function senders() {
  if (!locks || !locks.query) return Promise.resolve(null);
  return locks.query().then(function (state) {
    return new Set((state.held || []).map(function (l) { return l.name; }));
  }, function () { return null; });
}

function leased(v, held, key) {
  return held ? held.has(lockName(key)) : Boolean(v.lease && v.lease.until > Date.now());
}

function summary(key, v, held) {
  return {
    key: key, category: v.category || '', tags: String(v.tags || '').split(',').filter(Boolean).join('、'), river: v.river || '', location: v.location || '',
    count: (v.photos || []).length, audio: v.audio != null,
    state: v.state, error: v.error || '', ts: v.ts || 0, user_id: v.user_id || null, sending: leased(v, held, key)
  };
}

function list() {
  return senders().then(function (held) {
    return run([REPORTS], 'readonly', function (tx, done) {
      var items = [];
      tx.objectStore(REPORTS).openCursor().onsuccess = function (e) {
        var c = e.target.result;
        if (!c) { done(items); return; }
        items.push(summary(c.key, c.value, held));
        c.continue();
      };
    });
  });
}

/* 暫存一則回報。photos：[{ key?, file, thumb, meta, hash, name? }]，全部先在交易外讀成 bytes。
 * 交易內只沿用「本分頁草稿確實擁有」的相片列；其餘（草稿已被別的分頁接手或捨棄）一律寫入新列，
 * 待傳回報永遠不會指向別人的或已刪除的相片。草稿屬於本分頁時連同沒用到的相片列一併移除。 */
function stash(tab, fields, photos, extra) {
  var sound = extra && extra.audio; // { blob, secs, key? }：環境錄音
  return Promise.all(photos.map(rowOf).concat(sound ? [bytesOf(sound.blob)] : [])).then(function (rows) {
    var soundRow = sound ? { kind: 'audio', name: 'sound.wav', type: 'audio/wav', bytes: rows.pop(), thumb: null, meta: { secs: sound.secs }, hash: '' } : null;
    return run([REPORTS, PHOTOS, DRAFT], 'readwrite', function (tx, done, abort) {
      var reports = tx.objectStore(REPORTS), store = tx.objectStore(PHOTOS);
      reports.count().onsuccess = function (e) {
        if (!(extra && extra.force) && e.target.result >= MAX_PENDING) {
          abort(new Error('待傳紀錄已有 20 則，請先處理'));
          return;
        }
        draftOf(tx, function (d) {
          var mine = d && d.owner === tab ? d.photos : [];
          var keys = new Array(photos.length), left = photos.length + (soundRow ? 1 : 0), audioKey = null;
          function save() {
            var entry = Object.assign({}, fields, {
              photos: keys, audio: audioKey, user_id: extra && extra.user_id || null, token: extra && extra.token || '',
              state: extra && extra.state || 'pending', error: extra && extra.error || '', lease: null, ts: Date.now()
            });
            reports.add(entry).onsuccess = function (ev) { done(ev.target.result); };
            if (d && d.owner === tab) {
              dropAll(store, mine.filter(function (k) { return keys.indexOf(k) < 0; }).concat(d.audio != null && d.audio !== audioKey ? [d.audio] : []));
              tx.objectStore(DRAFT).delete(DRAFT_KEY);
            }
          }
          if (!left) { save(); return; }
          if (soundRow) {
            if (sound.key != null && d && d.owner === tab && d.audio === sound.key) { audioKey = sound.key; if (!--left) save(); }
            else store.add(soundRow).onsuccess = function (ev) { audioKey = ev.target.result; if (!--left) save(); };
          }
          photos.forEach(function (p, i) {
            if (p.key != null && mine.indexOf(p.key) >= 0) { keys[i] = p.key; if (!--left) save(); return; }
            store.add(rows[i]).onsuccess = function (ev) { keys[i] = ev.target.result; if (!--left) save(); };
          });
        });
      };
    });
  }).then(function (key) { changed(); return key; });
}

var SENDING = '這則紀錄正在送出，請稍候再試';

/* 載入修改：待傳回報轉成本分頁的草稿（同一交易）。已有草稿時拒絕，避免互相覆蓋。 */
function toDraft(tab, key) {
  return exclusive(key, function (locked) {
    return run([REPORTS, DRAFT], 'readwrite', function (tx, done, abort) {
      draftOf(tx, function (d) {
        if (d && d.owner !== tab) { abort(new Error('還有一則未完成的紀錄，請先接續或捨棄')); return; }
        if (d && (d.photos.length || d.audio != null)) { abort(new Error('請先送出或清空目前的紀錄')); return; }
        var reports = tx.objectStore(REPORTS);
        reports.get(key).onsuccess = function (e) {
          var v = e.target.result;
          if (!v) { abort(new Error('這則暫存已送出或取消')); return; }
          if (!locked && v.lease && v.lease.until > Date.now()) { abort(new Error(SENDING)); return; }
          var fields = {};
          FIELDS.forEach(function (k) { fields[k] = v[k] == null ? '' : String(v[k]); });
          reports.delete(key);
          var next = { owner: tab, form: null, entry: fields, photos: v.photos || [], audio: v.audio == null ? null : v.audio, ts: Date.now() };
          tx.objectStore(DRAFT).put(next, DRAFT_KEY);
          done(next);
        };
      });
    });
  }).then(function (d) { changed(); return d; });
}

function drop(key) {
  return run([REPORTS, PHOTOS], 'readwrite', function (tx) {
    var reports = tx.objectStore(REPORTS);
    reports.get(key).onsuccess = function (e) {
      var v = e.target.result;
      if (!v) return;
      dropAll(tx.objectStore(PHOTOS), (v.photos || []).concat(v.audio == null ? [] : [v.audio]));
      reports.delete(key);
    };
  });
}

/* 使用者取消一則待傳回報：刪除它與它的相片。 */
function remove(key) {
  return exclusive(key, function (locked) {
    if (locked) return drop(key);
    return run([REPORTS], 'readonly', function (tx, done) {
      tx.objectStore(REPORTS).get(key).onsuccess = function (e) { done(e.target.result); };
    }).then(function (v) {
      if (v && v.lease && v.lease.until > Date.now()) throw new Error(SENDING);
      return drop(key);
    });
  }).then(changed);
}

/* 重新補送：原本登入送出的回報必須由同一帳號補送，不降級為匿名。 */
function retry(key, auth) {
  return exclusive(key, function (locked) {
    return run([REPORTS], 'readwrite', function (tx, done, abort) {
      var reports = tx.objectStore(REPORTS);
      reports.get(key).onsuccess = function (e) {
        var v = e.target.result;
        if (!v) { done(false); return; }
        if (!locked && v.lease && v.lease.until > Date.now()) { abort(new Error(SENDING)); return; }
        if (v.user_id && !(auth && auth.token && auth.id === v.user_id)) {
          abort(new Error('請登入原帳號後重送，或按「編輯」以目前身分送出'));
          return;
        }
        if (!v.user_id && v.status === 401) { // 舊版暫存只留 token 沒有帳號，無法換成新的登入
          abort(new Error('登入已失效，請按「編輯」重新送出'));
          return;
        }
        if (v.user_id) v.token = auth.token;
        v.state = 'pending';
        v.error = '';
        v.lease = null;
        reports.put(v, key);
        done(true);
      };
    });
  }).then(function (ok) { changed(); return ok; });
}

/* 取得送件權。locked 表示已持有送件鎖：殘留的租約來自已消失的分頁，直接接手。 */
function claim(key, locked) {
  return run([REPORTS], 'readwrite', function (tx, done) {
    var reports = tx.objectStore(REPORTS);
    reports.get(key).onsuccess = function (e) {
      var v = e.target.result;
      if (!v || v.state === 'blocked' || (!locked && v.lease && v.lease.until > Date.now())) { done(null); return; }
      v.lease = { owner: owner, until: Date.now() + LEASE_MS };
      reports.put(v, key);
      done(v);
    };
  });
}

function settle(key, result) {
  return run([REPORTS], 'readwrite', function (tx) {
    var reports = tx.objectStore(REPORTS);
    reports.get(key).onsuccess = function (e) {
      var v = e.target.result;
      if (!v || !v.lease || v.lease.owner !== owner) return;
      v.lease = null;
      v.state = result.retry ? 'pending' : 'blocked';
      v.status = result.status || 0;
      v.error = result.error || '';
      reports.put(v, key);
    };
  });
}

/* 送出成功的紀錄記在這台裝置（localStorage rivereye-sent，最多 200 則；畫面上列最新 20 則，圖鑑算全部）：送件編號就是撤銷的憑證（伺服器的 X-Report-Key），
 * 匿名送的只有這台能撤銷（report.js「已送出」）。worker 裡沒有 localStorage，背景補送成功的不記。 */
var SENT = 'rivereye-sent', SENT_MAX = 200;
function sentList() {
  try { var a = JSON.parse(root.localStorage.getItem(SENT) || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}
function sentSave(a) {
  try { root.localStorage.setItem(SENT, JSON.stringify(a.slice(0, SENT_MAX))); } catch (_) { return; }
  changed();
}
function sentKeep(id, fields) {
  if (!fields.request_id || !root.localStorage) return;
  sentSave([{ id: id, key: String(fields.request_id), at: Date.now(), what: [fields.tags || fields.category, fields.river, fields.location].filter(Boolean).join('・') }]
    .concat(sentList().filter(function (x) { return x.id !== id; })));
}
/* 撤銷：這台記得送件編號就帶著它（不必登入），否則以登入的本人身分。成功或那則已經不在了都從清單拿掉。 */
function withdraw(id, token) {
  var x = sentList().filter(function (s) { return s.id === id; })[0];
  var headers = x ? { 'X-Report-Key': x.key } : token ? { Authorization: 'Bearer ' + token } : {};
  return fetch('/api/reports/' + encodeURIComponent(id), { method: 'DELETE', headers: headers }).then(function (res) {
    if (res.ok || res.status === 404) sentSave(sentList().filter(function (s) { return s.id !== id; }));
    return res.json().catch(function () { return {}; }).then(function (body) {
      return { ok: res.ok, gone: res.status === 404, error: res.ok ? '' : (body && body.error) || '撤銷失敗（HTTP ' + res.status + '）' };
    });
  });
}

/* 送出一則回報。成功回 { id }；失敗回 { status, retry, timeout, error }，retry 表示稍後可自動重送。
 * 背景補送的期限依資料量估算（至少每秒 25 KB，最長 30 分鐘），慢速網路上傳數十 MB 也有機會送完；
 * 畫面上的直接送出由呼叫方給較短的 limit，逾時就改存裝置、交給背景補送，畫面不會長時間卡住。 */
function send(fields, photos, token, limit, audio) {
  var data = new FormData();
  var bytes = 0;
  FIELDS.forEach(function (k) { data.append(k, fields[k] == null ? '' : String(fields[k])); });
  photos.forEach(function (p) { bytes += p.blob.size; data.append('photo', p.blob, p.name || 'photo.jpg'); });
  if (audio) { bytes += audio.size; data.append('audio', audio, 'sound.wav'); }
  var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  var timedOut = false;
  var timer = ctrl ? setTimeout(function () { timedOut = true; ctrl.abort(); }, limit || Math.min(SEND_MAX_MS, 60 * 1000 + bytes / 25.6)) : 0;
  return fetch('/api/reports', {
    method: 'POST', body: data, headers: token ? { Authorization: 'Bearer ' + token } : {}, signal: ctrl ? ctrl.signal : undefined
  }).then(function (res) {
    return res.json().catch(function () { return null; }).then(function (body) {
      body = body && typeof body === 'object' ? body : {};
      if (res.ok && body.ok === true && Number.isInteger(body.id) && body.id > 0) { sentKeep(body.id, fields); return { id: body.id, review: body.status || '' }; } // review：通過＝管理員送的，直接公開
      var retry = res.ok || res.status >= 500 || res.status === 408 || res.status === 429;
      return {
        status: res.status, retry: retry,
        error: res.ok ? '伺服器沒有確認收到，稍後自動重試' : body.error || '送出失敗（HTTP ' + res.status + '）'
      };
    });
  }, function () {
    return { status: 0, retry: true, timeout: timedOut, error: timedOut ? '上傳時間過長' : '連線中斷' };
  }).finally(function () { clearTimeout(timer); });
}

async function sendClaimed(key, locked) {
  var entry = await claim(key, locked);
  if (!entry) return null;
  var rows = await loadPhotos(entry.photos || []);
  if (rows.some(function (r) { return !r; })) {
    await settle(key, { retry: false, error: '相片已遺失，請按「編輯」重新選取' });
    return null;
  }
  // 錄音不見了（不該發生）：還有相片就只送相片；只有錄音的那則就卡住，請使用者處理
  var sound = entry.audio != null ? (await loadPhotos([entry.audio]))[0] : null;
  if (!rows.length && !sound) {
    await settle(key, { retry: false, error: '錄音已遺失，請按「編輯」重新錄' });
    return null;
  }
  var result = await send(entry, rows.map(function (r) { return { blob: blobOf(r), name: r.name }; }), entry.token, 0, sound ? blobOf(sound) : null);
  if (result.id) await drop(key);
  else await settle(key, result);
  return result;
}

/* 同一則回報同時只由一個分頁或 worker 送出（萬一重送，伺服器以送件編號冪等，不會重複建立）。 */
function sendOne(key) {
  if (!locks) return sendClaimed(key, false);
  return locks.request(lockName(key), { ifAvailable: true }, function (lock) {
    return lock ? sendClaimed(key, true) : null;
  });
}

/* 依序補送所有可送的回報，回傳成功筆數。補送進行中又被要求補送（例如剛按「重新補送」）時，
 * 這一輪結束後重新讀清單再送一輪，剛解除阻擋的回報不會被漏掉。 */
function flush() {
  if (flushJob) { flushAgain = true; return flushJob; }
  if (root.navigator && root.navigator.onLine === false) return Promise.resolve(0);
  flushJob = (async function () {
    var sent = 0;
    do {
      flushAgain = false;
      for (var item of await list()) {
        if (item.state === 'blocked' || item.sending) continue;
        var result = await sendOne(item.key).catch(function () { return null; });
        if (result && result.id) sent++;
        else if (result && result.status === 0 && !result.timeout) return sent; // 連不上就不必逐筆再試；單筆逾時則繼續送其他
      }
    } while (flushAgain);
    return sent;
  })().finally(function () { flushJob = null; changed(); });
  return flushJob;
}

/* 寫入前估算空間；瀏覽器不提供估算時放行（寫入失敗仍會明確報錯）。 */
function room(bytes) {
  var storage = root.navigator && root.navigator.storage;
  if (!storage || !storage.estimate) return Promise.resolve(true);
  return storage.estimate().then(function (v) {
    return !v || !v.quota || (v.usage || 0) + bytes < v.quota * 0.9;
  }, function () { return true; });
}

/* 要求持久保存並登記背景補送（Android Chrome 可在關閉 App 後補送；其他瀏覽器忽略）。 */
function keep() {
  var nav = root.navigator;
  try { if (nav.storage && nav.storage.persist) nav.storage.persist().catch(noop); } catch (_) {}
  try {
    if (nav.serviceWorker) nav.serviceWorker.ready.then(function (reg) { return reg.sync && reg.sync.register('rivereye-outbox'); }).catch(noop);
  } catch (_) {}
}

/* ---- 舊版資料搬移（v56 以前：rivereye-outbox 存 Blob、rivereye-report-pick 存首頁交接相片）。
 * 逐筆搬入新庫後才刪舊筆，中斷可續；舊庫清空才刪除。不存在的舊庫不會被建立。 ---- */
function legacyOpen(name) {
  return new Promise(function (resolve) {
    var req;
    try { req = indexedDB.open(name); } catch (_) { resolve(null); return; }
    req.onupgradeneeded = function () { req.transaction.abort(); };
    req.onerror = function () { resolve(null); };
    req.onblocked = function () { resolve(null); };
    req.onsuccess = function () { resolve(req.result); };
  });
}

function legacyRows(db, store) {
  return new Promise(function (resolve, reject) {
    if (!db.objectStoreNames.contains(store)) { resolve([]); return; }
    var rows = [];
    var tx = db.transaction(store, 'readonly');
    tx.objectStore(store).openCursor().onsuccess = function (e) {
      var c = e.target.result;
      if (c) { rows.push({ key: c.key, value: c.value }); c.continue(); }
    };
    tx.oncomplete = function () { resolve(rows); };
    tx.onabort = function () { reject(tx.error); };
  });
}

function legacyDelete(db, store, key) {
  return new Promise(function (resolve) {
    var tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = tx.onabort = function () { resolve(); };
  });
}

async function migrateOne(name, store, pick) {
  var db = await legacyOpen(name);
  if (!db) return;
  var rows = await legacyRows(db, store).catch(function () { return null; });
  if (!rows) { db.close(); return; }
  for (var row of rows) {
    var v = Array.isArray(row.value) ? { files: row.value } : row.value || {};
    var photos = [], lost = 0;
    for (var p of (pick ? v.files : v.photos) || []) {
      try {
        // v56 存 Blob／File；v55 以前存 { name, type, data: number[] }。
        var bytes = p instanceof Blob ? await bytesOf(p) : p && Array.isArray(p.data) && p.data.length ? new Uint8Array(p.data) : null;
        if (bytes) photos.push({ file: new Blob([bytes], { type: p.type || 'image/jpeg' }), name: p.name });
        else lost++;
      } catch (_) { lost++; } // Blob 已無法讀取（舊版 Safari 問題）：其餘相片與表單照搬
    }
    var fields = {};
    FIELDS.forEach(function (k) { fields[k] = pick || v[k] == null ? '' : String(v[k]); });
    fields.request_id = fields.request_id || uid();
    var error = pick ? '相片還沒填寫紀錄，請按「編輯」繼續'
      : lost ? '舊版暫存有 ' + lost + ' 張相片無法讀取，請按「編輯」確認後送出' : v.error || '';
    try {
      await stash(null, fields, photos, {
        force: true, user_id: pick ? null : v.user_id, token: pick ? '' : v.token,
        state: pick || lost || v.state === 'blocked' || !photos.length ? 'blocked' : 'pending', error: error
      });
    } catch (_) { db.close(); return; } // 新庫寫不進去：保留舊資料，下次再搬
    await legacyDelete(db, store, row.key);
  }
  db.close();
  await new Promise(function (resolve) {
    var req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = function () { resolve(); };
  });
}

function migrate() {
  function work() {
    return migrateOne('rivereye-outbox', 'reports', false)
      .then(function () { return migrateOne('rivereye-report-pick', 'pick', true); });
  }
  // 多個分頁同時開啟時只搬一次。
  return (locks ? locks.request('rivereye-migrate', work) : work()).catch(noop);
}

root.RiverEyeOutbox = {
  uid: uid, send: send, flush: flush, list: list, stash: stash, toDraft: toDraft, remove: remove, retry: retry,
  loadPhotos: loadPhotos, blobOf: blobOf, draft: draft, hold: hold, alive: alive, room: room, keep: keep, migrate: migrate,
  sent: { list: sentList, withdraw: withdraw },
  subscribe: function (fn) { listeners.push(fn); }
};
})(self);
