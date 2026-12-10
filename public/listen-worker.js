/* listen-worker.js：手機上的辨識（listen.js 開的 Web Worker，不擋畫面）。
 * onnxruntime-web（vendor/ort，MIT）的 wasm 單執行緒跑 BirdNET v2.4（與伺服器同一個檔；聲譜的計算包在模型裡，輸入是 48 kHz 的 3 秒原始音訊）。
 * 不開 COOP/COEP（會擋掉 Google 嵌入與跨站圖片），所以只用單執行緒；太慢的手機由 listen.js 改走伺服器。
 * 訊息：
 *   {type:'init', meta}       meta＝/api/listen/meta：下載模型（有進度；service worker 存在 rivereye-models，離線也能用）→ {type:'progress', got, total} … {type:'ready', ms}
 *   {type:'run', id, pcm}     pcm＝Float32Array(144000) → {type:'result', id, ms, hits:[[索引, 分數]]}（只留臺灣有紀錄的、sigmoid ≥ 0.5，最多五個）
 *   失敗一律 {type:'error', id?, message}。 */
'use strict';
importScripts('/vendor/ort/ort.wasm.min.js');

var session = null, taiwan = null, CACHE = 'rivereye-models', MIN = 0.5;

function sigmoid(x) { return 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, x)))); }

async function download(url, size) {
  var res = await fetch(url);
  if (!res.ok) throw new Error('模型下載失敗（HTTP ' + res.status + '）');
  var total = Number(res.headers.get('Content-Length')) || size || 0;
  if (!res.body || !res.body.getReader) return new Uint8Array(await res.arrayBuffer());
  var reader = res.body.getReader(), parts = [], got = 0, last = 0;
  for (;;) {
    var step = await reader.read();
    if (step.done) break;
    parts.push(step.value);
    got += step.value.length;
    if (got - last > 512 * 1024) { last = got; postMessage({ type: 'progress', got: got, total: total }); }
  }
  var out = new Uint8Array(got), o = 0;
  parts.forEach(function (p) { out.set(p, o); o += p.length; });
  postMessage({ type: 'progress', got: got, total: got });
  return out;
}

/* 舊版的模型與執行環境（網址帶雜湊）用不到了就刪掉，不讓手機一直累積。 */
function prune(keep) {
  if (!self.caches) return;
  caches.open(CACHE).then(function (c) {
    return c.keys().then(function (reqs) {
      return Promise.all(reqs.filter(function (r) { return keep.every(function (k) { return r.url.indexOf(k) < 0; }); }).map(function (r) { return c.delete(r); }));
    });
  }).catch(function () {});
}

async function init(meta) {
  var t0 = Date.now();
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = meta.wasm;
  taiwan = new Map();
  meta.labels.forEach(function (l) { taiwan.set(l[0], true); });
  var bytes = await download(meta.model, meta.size);
  session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  prune([meta.model, meta.wasm]);
  postMessage({ type: 'ready', ms: Date.now() - t0 });
}

async function run(id, pcm) {
  var t0 = Date.now();
  var out = await session.run({ input: new ort.Tensor('float32', pcm, [1, pcm.length]) });
  var logits = out.output ? out.output.data : out[Object.keys(out)[0]].data, hits = [];
  for (var i = 0; i < logits.length; i++) {
    if (!taiwan.has(i)) continue;
    var s = sigmoid(logits[i]);
    if (s >= MIN) hits.push([i, Math.round(s * 1000) / 1000]);
  }
  hits.sort(function (a, b) { return b[1] - a[1]; });
  postMessage({ type: 'result', id: id, ms: Date.now() - t0, hits: hits.slice(0, 5) });
}

onmessage = function (e) {
  var d = e.data || {};
  var job = d.type === 'init' ? init(d.meta) : d.type === 'run' && session ? run(d.id, d.pcm) : Promise.reject(new Error('還沒準備好'));
  job.catch(function (err) { postMessage({ type: 'error', id: d.id, message: String(err && err.message || err) }); });
};
