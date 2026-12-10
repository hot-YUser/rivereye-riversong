import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// 後台的安全與資料不變條件：真 HTTP＋獨立 SQLite（TEMP），結束自清。
// 舊憑證遷移、舊格式故事的遷移、SQL 白名單、文件驗證、草稿與發布、相片、公告、審查、匯出、撤銷登入。
const root = fileURLToPath(new URL('.', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'rivereye-admin-check-'));
const dataDir = join(temp, 'data');
const dbFile = join(dataDir, 'rivereye.db');
const binary = join(temp, process.platform === 'win32' ? 'rivereye.exe' : 'rivereye');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ADMIN_PASS = 'check-admin-pass';
const sampleImg = readFileSync(join(root, 'public/og-home.jpg'));

// 寫入一份最小外部種子故事，驗證 DATA_DIR/seed-stories/ 匯入、公開版隱藏待補步驟與刪除後不再匯入。
function writeSeedFixture() {
  const dir = join(dataDir, 'seed-stories');
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(root, 'public/og-home.jpg'), join(dir, 'sample.jpg'));
  const P = (text, hidden = false) => ({ type: 'paragraph', attrs: { align: 'left', hidden }, content: [{ type: 'text', text }] });
  const story = {
    slug: '範例溪',
    type: 'story',
    attrs: { river: '筏子溪', basin: '烏溪', sound: null },
    content: [
      { type: 'cover', attrs: { img: { src: 'sample.jpg', alt: '範例封面', cap: '', by: '', lic: '', link: '', fx: 0.5, fy: 0.5 }, map: null },
        content: [{ type: 'title', content: [{ type: 'text', text: '範例溪' }] }, { type: 'subtitle', content: [{ type: 'text', text: '種子匯入測試' }] }] },
      { type: 'chapter', attrs: { id: 'c1', era: '現在', img: null, hidden: false }, content: [{ type: 'text', text: '第一章' }] },
      { type: 'scrolly', attrs: { hidden: false }, content: [
        { type: 'step', attrs: { map: { at: [24.15, 120.62, 13], year: 0, base: '', river: true, pins: [] }, hidden: false }, content: [P('公開內容段落')] },
        { type: 'step', attrs: { map: { at: [24.15, 120.62, 13], year: 0, base: '', river: true, pins: [] }, hidden: true }, content: [P('（待補）內部草稿段落')] },
      ] },
    ],
  };
  writeFileSync(join(dir, 'sample.json'), JSON.stringify(story));
}

let server;
let base;

async function start() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  server = spawn(binary, [], {
    cwd: root,
    env: { ...process.env, BIND: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, ADMIN_PASS },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let log = '';
  server.stderr.setEncoding('utf8').on('data', (chunk) => { log += chunk; });
  base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  while (true) {
    if (server.exitCode !== null) throw new Error(`驗證服務提早結束：${log}`);
    try {
      const response = await fetch(`${base}/api/health`);
      await response.arrayBuffer();
      if (response.ok) return;
    } catch {}
    if (Date.now() >= deadline) throw new Error(`驗證服務未就緒：${log}`);
    await delay(50);
  }
}

async function stop() {
  if (server && server.exitCode === null && server.signalCode === null && server.pid) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
}

async function call(method, path, { body, token, form, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
  if (raw) return { status: response.status, headers: response.headers, buf: Buffer.from(await response.arrayBuffer()) };
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json, headers: response.headers };
}

function jpegWidth(buf) {
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xff) return 0;
    const marker = buf[i + 1];
    if (marker === 0xc0 || marker === 0xc2) return buf.readUInt16BE(i + 7);
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return 0;
}

function walk(node, fn) {
  fn(node);
  (node.content || []).forEach((child) => walk(child, fn));
}

try {
  execFileSync('go', ['build', '-o', binary, '.'], { cwd: root, stdio: 'inherit' });

  writeSeedFixture();
  // ---- 舊版明碼憑證：遷移後仍能登入，資料庫只剩雜湊 ----
  await start();
  await stop();
  {
    const db = new DatabaseSync(dbFile);
    db.exec('DROP TABLE sessions');
    db.exec('CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)');
    const now = Math.floor(Date.now() / 1000);
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('legacy-token-alive', 1, now, now + 3600);
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('legacy-token-expired', 1, now - 7200, now - 3600);
    // v121 以前的故事格式：封面＋章；章＝章名＋地圖敘事或文章
    const P = (text, hidden = false) => ({ type: 'paragraph', attrs: { align: 'left', hidden }, content: [{ type: 'text', text }] });
    const old = JSON.stringify({ type: 'story', attrs: { river: '', basin: '', sound: null }, content: [
      { type: 'cover', attrs: { img: null, map: null }, content: [{ type: 'title', content: [{ type: 'text', text: '舊格式的故事' }] }, { type: 'subtitle' }] },
      { type: 'chapter', attrs: { id: 'old1', era: '過去', img: null, hidden: false }, content: [
        { type: 'chapter_title', content: [{ type: 'text', text: '第一章' }] },
        { type: 'scrolly', attrs: { hidden: false }, content: [{ type: 'step', attrs: { map: { at: [24.15, 120.62, 13], year: 0, base: '', river: false, pins: [] }, hidden: false }, content: [P('地圖敘事的文字')] }] },
        { type: 'article', attrs: { hidden: false }, content: [P('文章的文字'), P('文章裡先不公開的', true)] }] },
      { type: 'chapter', attrs: { id: 'old2', era: '', img: null, hidden: true }, content: [
        { type: 'chapter_title', content: [{ type: 'text', text: '先不公開的一章' }] },
        { type: 'article', attrs: { hidden: false }, content: [P('整章先不公開')] }] },
    ] });
    const sid = db.prepare("INSERT INTO stories(slug,title,draft,draft_rev,published,published_at,sort,updated_at,created_at) VALUES('old-format','舊格式的故事',?,1,?,?,9,?,?)").run(old, old, now, now, now).lastInsertRowid;
    db.prepare("INSERT INTO story_revs(story_id,rev,kind,doc,at) VALUES(?,1,'publish',?,?)").run(sid, old, now);
    db.close();
  }
  await start();
  const legacy = await call('GET', '/api/auth/me', { token: 'legacy-token-alive' });
  assert.equal(legacy.status, 200, '舊憑證遷移後應仍可登入');
  assert.equal(legacy.body.is_admin, true);
  assert.equal((await call('GET', '/api/auth/me', { token: 'legacy-token-expired' })).status, 401, '過期的舊憑證不搬');
  const login = await call('POST', '/api/auth/login', { body: { login: 'admin', password: ADMIN_PASS } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const admin = login.body.token;
  {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    const cols = db.prepare('SELECT name FROM pragma_table_info(?)').all('sessions').map((c) => c.name);
    assert.deepEqual(cols.includes('token'), false, 'sessions 不再有明碼 token 欄');
    const hashes = db.prepare('SELECT token_hash FROM sessions').all().map((r) => r.token_hash);
    assert.ok(hashes.includes(sha256(admin)) && hashes.includes(sha256('legacy-token-alive')), '只存 sha256');
    assert.ok(!hashes.includes(admin), '不存明碼');
    db.close();
  }

  // ---- 舊格式的故事：啟動時轉成扁平的格式（草稿、發布版、歷史版本），讀者看到的內容不變 ----
  {
    const types = (d) => d.content.map((n) => n.type + (n.attrs && n.attrs.hidden ? '*' : ''));
    const adm = (await call('GET', '/api/admin/stories', { token: admin })).body.find((x) => x.slug === 'old-format');
    const got = (await call('GET', `/api/admin/stories/${adm.id}`, { token: admin })).body;
    assert.deepEqual(types(got.doc), ['cover', 'chapter', 'scrolly', 'paragraph', 'paragraph*', 'chapter*', 'paragraph*'], '草稿轉成扁平的格式（先不公開照舊）');
    assert.equal(got.doc.content[1].content[0].text, '第一章', '章名變成章名段落');
    assert.equal(got.doc.content[1].attrs.id, 'old1', '章的代碼（網址錨點）不變');
    const pubOld = (await call('GET', '/api/stories/old-format')).body;
    assert.deepEqual(types(pubOld.doc), ['cover', 'chapter', 'scrolly', 'paragraph'], '公開版本只有原本公開的');
    assert.ok(!JSON.stringify(pubOld.doc).includes('先不公開'), '先不公開的章與段落照樣不公開');
    assert.deepEqual((await call('GET', '/api/stories')).body.stories.find((x) => x.slug === 'old-format').chapters.map((c) => c.title), ['第一章'], '章節清單');
    const db = new DatabaseSync(dbFile, { readOnly: true });
    const left = db.prepare("SELECT (SELECT COUNT(*) FROM stories WHERE draft LIKE '%chapter_title%' OR published LIKE '%chapter_title%')+(SELECT COUNT(*) FROM story_revs WHERE doc LIKE '%chapter_title%') AS n").get().n;
    db.close();
    assert.equal(left, 0, '歷史版本也轉好');
    const rid = (await call('GET', `/api/admin/stories/${adm.id}/revs`, { token: admin })).body[0].id;
    const back = await call('POST', `/api/admin/stories/${adm.id}/restore/${rid}`, { token: admin, body: { rev: 1 } });
    assert.equal(back.status, 200, '還原轉過的歷史版本：' + JSON.stringify(back.body));
    assert.equal((await call('DELETE', `/api/admin/stories/${adm.id}`, { token: admin })).status, 200);
  }

  // ---- SQL 主控台白名單 ----
  const sql = async (q) => call('POST', '/api/query', { token: admin, body: { sql: q } });
  for (const q of [
    'SELECT * FROM chat_messages', 'SELECT token_hash FROM sessions', 'SELECT pass_hash FROM users', 'SELECT * FROM users',
    "SELECT id FROM users WHERE pass_hash LIKE 'p%'", 'SELECT username FROM users ORDER BY pass_hash',
    'SELECT (SELECT text FROM chat_messages LIMIT 1)', 'SELECT data FROM sqlite_dbpage', "SELECT * FROM pragma_table_info('users')",
    "SELECT * FROM json_each('[1]')", 'SELECT photo_blob FROM report_photos', 'SELECT hex(avatar_blob) FROM users',
    'SELECT blob FROM media', 'SELECT count(*) FROM chat_usage', 'SELECT * FROM main.sessions', 'SELECT thumb FROM photo_blocks',
  ]) {
    const res = await sql(q);
    assert.equal(res.status, 400, `應拒絕：${q} → ${JSON.stringify(res.body)}`);
  }
  for (const q of [
    'SELECT id,username,is_admin FROM users', 'SELECT length(pass_hash) FROM users', 'SELECT length(photo_blob) FROM report_photos',
    'SELECT name FROM sqlite_schema', 'SELECT slug,title FROM stories', 'SELECT sha,width,length(blob) FROM media', 'SELECT count(*) FROM audit_log', 'SELECT hash,length(thumb) FROM photo_blocks',
  ]) {
    const res = await sql(q);
    assert.equal(res.status, 200, `應允許：${q} → ${JSON.stringify(res.body)}`);
  }
  const schema = await call('GET', '/api/schema', { token: admin });
  assert.equal(schema.status, 200);
  assert.ok(!schema.body.chat_messages && !schema.body.sessions, '資料表結構不列問問河對話與登入憑證');
  assert.ok(schema.body.stories && !schema.body.users.some((c) => c.name === 'pass_hash'), '不列密碼雜湊');

  // ---- 清除資料庫要再輸入一次密碼（真的清除在最後） ----
  const reset = await call('POST', '/api/admin/reset', { token: admin, body: { password: 'wrong-password' } });
  assert.equal(reset.status, 403, '密碼不對時清除要被拒絕');

  // ---- 動態 OG 預覽圖：依請求網域即時壓印並回傳 Vary: Host ----
  {
    const fetchHost = (path, host) => new Promise((resolve, reject) => {
      const u = new URL(base + path);
      const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'GET', headers: { Host: host } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.end();
    });
    const ogA = await fetchHost('/og-home.jpg', 'alpha.example.org');
    const ogB = await fetchHost('/og-home.jpg', 'beta.example.org');
    assert.equal(ogA.status, 200);
    assert.equal(ogA.headers['content-type'], 'image/jpeg');
    assert.match(ogA.headers.vary || '', /Host/i);
    assert.equal(jpegWidth(ogA.buf), 1200, 'OG 預覽圖寬度 1200');
    assert.ok(!ogA.buf.equals(ogB.buf), '不同網域請求應產出不同的動態預覽圖');
  }

  // ---- 種子故事：公開版本拿掉先不公開的步 ----
  const list = await call('GET', '/api/stories');
  assert.equal(list.status, 200);
  const sample = list.body.stories.find((s) => s.slug === '範例溪');
  assert.ok(sample && sample.title === '範例溪' && sample.chapters.length === 1, '範例溪匯入');
  const pub = await call('GET', '/api/stories/' + encodeURIComponent('範例溪'));
  assert.equal(pub.status, 200);
  assert.deepEqual(pub.body.doc.content.map((n) => n.type), ['cover', 'chapter', 'scrolly'], '種子是扁平的格式');
  const pubText = JSON.stringify(pub.body.doc);
  assert.ok(!pubText.includes('（待補）') && !pubText.includes('"hidden"'), '公開版本沒有待補的步');
  assert.equal((await call('GET', '/api/stories/' + encodeURIComponent('範例溪') + '?draft=1')).status, 401, '草稿要管理員');
  const draftView = await call('GET', '/api/stories/' + encodeURIComponent('範例溪') + '?draft=1', { token: admin });
  assert.ok(JSON.stringify(draftView.body.doc).includes('（待補）'), '草稿看得到待補的步');
  const etag = pub.headers.get('etag');
  const again = await fetch(base + '/api/stories/' + encodeURIComponent('範例溪'), { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304, '沒變就回 304');

  // ---- 相片：只收圖片、拿掉 EXIF、縮小版 ----
  let photoSrc;
  walk(pub.body.doc, (n) => { if (!photoSrc && n.attrs && n.attrs.img && n.attrs.img.src) photoSrc = n.attrs.img.src; });
  const photo = await call('GET', photoSrc, { raw: true });
  assert.equal(photo.status, 200);
  assert.match(photo.headers.get('cache-control'), /immutable/);
  assert.equal(sha256(photo.buf), photoSrc.split('/').pop(), '網址就是內容雜湊');
  const small = await call('GET', photoSrc + '?w=640', { raw: true });
  assert.equal(jpegWidth(small.buf), 640, '?w=640 是 640 寬');
  const jpeg = sampleImg;
  const exif = Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08\0\0GPSSECRET', 'latin1');
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 0xff]), exif]);
  const withExif = Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
  const upload = (buf, name, type) => {
    const form = new FormData();
    form.append('file', new Blob([buf], { type }), name);
    return call('POST', '/api/admin/media', { token: admin, form });
  };
  const up = await upload(withExif, 'gps.jpg', 'image/jpeg');
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const stored = await call('GET', up.body.src, { raw: true });
  assert.ok(!stored.buf.includes('GPSSECRET') && !stored.buf.includes('Exif'), 'EXIF 要拿掉');
  assert.equal((await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.jpg', 'image/jpeg')).status, 400, '不是相片要拒絕');
  assert.equal((await upload(withExif, 'gps.jpg', 'image/jpeg')).body.sha, up.body.sha, '同一張只存一份');
  const anonUpload = new FormData();
  anonUpload.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'a.jpg');
  assert.equal((await call('POST', '/api/admin/media', { form: anonUpload })).status, 401, '上傳要管理員');

  // ---- 新故事：草稿與發布分開、409、還原、先不公開 ----
  assert.equal((await call('POST', '/api/admin/stories', { token: admin, body: { river: '旱溪' } })).status, 400, '新增故事要有標題');
  const loose = await call('POST', '/api/admin/stories', { token: admin, body: { title: '一位淨溪志工：二十年' } });
  assert.equal(loose.status, 200, JSON.stringify(loose.body));
  assert.equal(loose.body.slug, '一位淨溪志工-二十年', '網址代碼由標題推導');
  const looseDoc = (await call('GET', `/api/admin/stories/${loose.body.id}`, { token: admin })).body;
  assert.ok(looseDoc.title === '一位淨溪志工：二十年' && looseDoc.river === '' && looseDoc.doc.attrs.river === '', '不綁河也能寫');
  const created = await call('POST', '/api/admin/stories', { token: admin, body: { title: '旱溪的過去與現在', river: '旱溪', basin: '烏溪' } });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const sid = created.body.id;
  const slug = created.body.slug;
  const loaded = await call('GET', `/api/admin/stories/${sid}`, { token: admin });
  const doc = loaded.body.doc;
  assert.deepEqual(doc.content.map((n) => n.type), ['cover', 'paragraph'], '新故事只有封面和一段空白內文（不預設章名與地圖）');
  const para = (text, extra = {}) => ({ type: 'paragraph', attrs: { align: 'left', hidden: false, ...extra }, content: [{ type: 'text', text }] });
  doc.content.splice(1, 1, para('第一版的文字'), para('等受訪者同意', { hidden: true }), { type: 'photo', attrs: { img: { src: up.body.src, alt: '河', cap: '' }, size: 'wide' } });
  const save = (d, rev) => call('PUT', `/api/admin/stories/${sid}/draft`, { token: admin, body: { rev, doc: d } });
  const s2 = await save(doc, 1);
  assert.equal(s2.status, 200, JSON.stringify(s2.body));
  assert.equal(s2.body.rev, 2);
  assert.equal((await call('GET', '/api/stories/' + encodeURIComponent(slug))).status, 404, '沒發布前讀者看不到');
  assert.equal((await call('POST', `/api/admin/stories/${sid}/publish`, { token: admin, body: { rev: 1 } })).status, 409, '發布舊版號要 409');
  const published = await call('POST', `/api/admin/stories/${sid}/publish`, { token: admin, body: { rev: 2, note: '首次公開發布' } });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  const live = await call('GET', '/api/stories/' + encodeURIComponent(slug));
  assert.equal(live.status, 200);
  assert.ok(JSON.stringify(live.body.doc).includes('第一版的文字') && !JSON.stringify(live.body.doc).includes('等受訪者同意'), '先不公開的段落不出現');
  doc.content[1] = para('第二版的文字');
  const s3 = await save(doc, 2);
  assert.equal(s3.body.rev, 3);
  assert.equal((await save(doc, 2)).status, 409, '別處改過要 409');
  // 同一作者對剛自動存檔的草稿補寫存檔留言：原地升格成 mark，不重複長一版
  const markSame = await call('PUT', `/api/admin/stories/${sid}/draft`, { token: admin, body: { rev: 3, doc, note: '改寫第一段開頭', mark: true } });
  assert.equal(markSame.status, 200, JSON.stringify(markSame.body));
  assert.equal(markSame.body.rev, 3, '內容未變的存檔留言不另增版號');
  const still = await call('GET', '/api/stories/' + encodeURIComponent(slug));
  assert.ok(JSON.stringify(still.body.doc).includes('第一版的文字'), '草稿不影響已發布的版本');
  const revs = await call('GET', `/api/admin/stories/${sid}/revs`, { token: admin });
  assert.equal(revs.body[0].kind, 'mark', '剛剛的自動存檔升格成 mark');
  assert.equal(revs.body[0].note, '改寫第一段開頭', '存檔留言寫進 story_revs.note');
  assert.equal(revs.body[0].username, 'admin', '歷史版本回傳正確作者帳號');
  const firstPublish = revs.body.find((r) => r.kind === 'publish');
  assert.equal(firstPublish.note, '首次公開發布', '發布說明寫進 story_revs.note');
  // 補改既有版本的說明
  const editNote = await call('PUT', `/api/admin/stories/${sid}/revs/${firstPublish.id}`, { token: admin, body: { note: '初版公開（含相片）' } });
  assert.equal(editNote.status, 200, JSON.stringify(editNote.body));
  assert.equal((await call('GET', `/api/admin/stories/${sid}/revs/${firstPublish.id}`, { token: admin })).body.note, '初版公開（含相片）', '單版查詢讀得到修改後的說明');
  const restored = await call('POST', `/api/admin/stories/${sid}/restore/${firstPublish.id}`, { token: admin, body: { rev: 3, note: '退回初版重寫' } });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(restored.body.rev, 4);
  const revsAfterRestore = await call('GET', `/api/admin/stories/${sid}/revs`, { token: admin });
  assert.equal(revsAfterRestore.body[0].note, '還原自第 2 版：退回初版重寫', '還原版本記錄來源版號與說明');
  const afterRestore = await call('GET', `/api/admin/stories/${sid}`, { token: admin });
  assert.ok(JSON.stringify(afterRestore.body.doc).includes('第一版的文字'), '還原回第一次發布的版本');

  // ---- 文件驗證 ----
  const bad = async (mutate, why) => {
    const d = structuredClone(afterRestore.body.doc);
    mutate(d);
    const res = await save(d, 4);
    assert.equal(res.status, 400, `${why} → ${JSON.stringify(res.body)}`);
  };
  const firstText = (d) => d.content[1].content[0];
  const chapter = (id, text) => ({ type: 'chapter', attrs: { id, era: '', img: null }, content: text ? [{ type: 'text', text }] : [] });
  const scrolly = (map, kids) => ({ type: 'scrolly', content: [{ type: 'step', attrs: { map }, content: kids }] });
  await bad((d) => { firstText(d).marks = [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]; }, 'javascript: 連結');
  await bad((d) => { firstText(d).marks = [{ type: 'link', attrs: { href: '//evil.example/x' } }]; }, '// 開頭的連結');
  await bad((d) => { d.content.push({ type: 'script', content: [] }); }, '未知節點');
  await bad((d) => { firstText(d).marks = [{ type: 'font', attrs: { family: 'x' } }]; }, '未知 mark');
  await bad((d) => { firstText(d).text = '長'.repeat(20001); }, '超長文字');
  await bad((d) => { d.content.push({ type: 'photo', attrs: { img: { src: 'https://evil.example/x.jpg' } } }); }, '外部相片');
  await bad((d) => { d.content.push({ type: 'video', attrs: { yt: '"><script>' } }); }, 'YouTube 代碼');
  await bad((d) => { firstText(d).marks = [{ type: 'mark', attrs: { color: 'url(x)' } }]; }, '色票以外的顏色');
  await bad((d) => { d.content.push(scrolly({ at: [0, 0, 12] }, [para('x')])); }, '地圖座標超出範圍');
  await bad((d) => { d.content.push(chapter('c1', '一'), chapter('c1', '二')); }, '章的代碼重複');
  await bad((d) => { d.content.push(scrolly(null, [chapter('c2', '步裡的章名')])); }, '章名只在最上層');
  await bad((d) => { d.content.push({ type: 'chapter', attrs: { id: 'c3' }, content: [{ type: 'text', text: '粗體章名', marks: [{ type: 'strong' }] }] }); }, '章名不能加格式');
  {
    const d = structuredClone(afterRestore.body.doc);
    d.content.push({ type: 'chapter', attrs: { id: 'zz' }, content: [{ type: 'chapter_title' }, { type: 'article', content: [para('x')] }] });
    const res = await save(d, 4);
    assert.ok(res.status === 400 && /重新整理/.test(res.body.error), '還開著的舊編輯器送舊格式：請他重新整理 → ' + JSON.stringify(res.body));
  }
  const unknownAttr = structuredClone(afterRestore.body.doc);
  firstText(unknownAttr).attrs = { onclick: 'alert(1)' };
  unknownAttr.content[1].attrs.onclick = 'alert(1)';
  const s5 = await save(unknownAttr, 4);
  assert.equal(s5.status, 200);
  const cleaned = await call('GET', `/api/admin/stories/${sid}`, { token: admin });
  assert.ok(!JSON.stringify(cleaned.body.doc).includes('onclick'), '未知屬性丟掉');
  // 章名、地圖敘事都是選用的：放在文章的任何位置
  const mixed = structuredClone(cleaned.body.doc);
  mixed.content.splice(2, 0, chapter('c9', '中間的章名'), scrolly({ at: [24.15, 120.62, 13], year: 0, base: '', river: false, pins: [] }, [para('地圖敘事的一步')]), para('地圖敘事之後的內文'));
  mixed.content.push(chapter('c10', ''));
  const s6 = await save(mixed, s5.body.rev);
  assert.equal(s6.status, 200, '章名、地圖敘事、內文自由交錯 → ' + JSON.stringify(s6.body));
  assert.deepEqual((await call('GET', `/api/admin/stories/${sid}`, { token: admin })).body.doc.content.map((n) => n.type),
    ['cover', 'paragraph', 'chapter', 'scrolly', 'paragraph', 'paragraph', 'photo', 'chapter'], '照寫的順序存');

  // ---- 公告 ----
  const note = { type: 'note', content: [para('公告內文'), para('還沒定案的部分', { hidden: true })] };
  const n1 = await call('POST', '/api/admin/notices', { token: admin, body: { tag: '活動', title: '淨溪活動', body: note, status: 'published' } });
  assert.equal(n1.status, 200, JSON.stringify(n1.body));
  const n2 = await call('POST', '/api/admin/notices', { token: admin, body: { tag: '更新', title: '草稿公告', body: note, status: 'draft' } });
  assert.equal(n2.status, 200);
  assert.equal((await call('POST', '/api/admin/notices', { token: admin, body: { tag: '<b>', title: 'x', status: 'draft' } })).status, 400, '標籤白名單');
  const notices = await call('GET', '/api/notices');
  assert.deepEqual(notices.body.notices.map((n) => n.title), ['淨溪活動'], '只列已發布的公告');
  assert.ok(!JSON.stringify(notices.body).includes('還沒定案'), '公告的先不公開區塊不出現');
  assert.equal((await call('DELETE', `/api/admin/notices/${n2.body.id}`, { token: admin })).status, 200);

  // ---- 審查：批次不通過、理由與紀錄 ----
  const form = new FormData();
  for (const [k, v] of Object.entries({ category: '垃圾', photo_lat: '24.15', photo_lon: '120.62', description: '=HYPERLINK("http://x")', request_id: 'check-admin-1' })) form.append(k, v);
  form.append('photo', new Blob([jpeg], { type: 'image/jpeg' }), 'r.jpg');
  const rep = await call('POST', '/api/reports', { form });
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  const queue = await call('GET', '/api/admin/reports?status=' + encodeURIComponent('待審查'), { token: admin });
  const item = queue.body.items.find((x) => x.id === rep.body.id);
  assert.ok(item && item.photos.length === 1 && queue.body.counts['待審查'] >= 1, '佇列有相片與筆數');
  const review = await call('POST', '/api/admin/reports/review', { token: admin, body: { ids: [rep.body.id], status: '不通過', note: '相片太模糊' } });
  assert.equal(review.status, 200, JSON.stringify(review.body));
  const one = await call('GET', `/api/reports/${rep.body.id}`, { token: admin });
  assert.equal(one.body.status, '不通過');
  assert.equal(one.body.note, '相片太模糊');
  const after = await call('GET', '/api/admin/reports?status=' + encodeURIComponent('不通過'), { token: admin });
  assert.equal(after.body.items.find((x) => x.id === rep.body.id).reviewed_by, 'admin', '記下審查者');
  assert.equal((await call('POST', '/api/admin/reports/review', { body: { ids: [rep.body.id], status: '通過' } })).status, 401, '審查要管理員');

  // ---- 重複相片與刪除：用錯帳號（示範）送出，刪掉那一則再用管理員重送 ----
  const demo = await call('POST', '/api/auth/register', { body: { username: '示範測試', email: 'demo@fixture.test', password: 'demo-pass' } });
  assert.equal((await call('PUT', `/api/users/${demo.body.id}`, { token: admin, body: { demo: true } })).status, 200);
  const dupPhoto = Buffer.concat([jpeg, Buffer.from('dup-check')]);
  const sendAs = (token, rid, n = 1) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ photo_lat: '24.16', photo_lon: '120.63', request_id: rid })) f.append(k, v);
    for (let i = 0; i < n; i++) f.append('photo', new Blob([dupPhoto], { type: 'image/jpeg' }), 'dup.jpg');
    return call('POST', '/api/reports', { form: f, token });
  };
  assert.ok((await sendAs(admin, 'check-admin-dup-0', 2)).body.error.includes('選了兩次'), '同一則選了兩次');
  const wrong = await sendAs(demo.body.token, 'check-admin-dup-1');
  assert.equal(wrong.status, 200, JSON.stringify(wrong.body));
  const waiting = await call('GET', '/api/admin/reports?status=' + encodeURIComponent('待審查'), { token: admin });
  assert.ok(!waiting.body.items.some((x) => x.id === wrong.body.id), '示範帳號的直接通過，不在待審查');
  const twice = await sendAs(admin, 'check-admin-dup-2');
  assert.equal(twice.status, 409);
  assert.ok(twice.body.error.includes(`第 ${wrong.body.id} 則（示範測試・通過）`), '管理員看得到重複在哪一則：' + twice.body.error);
  assert.ok((await sendAs(demo.body.token, 'check-admin-dup-3')).body.error.includes(`你的第 ${wrong.body.id} 則`), '主人看得到是自己的哪一則');
  const anon = await sendAs(undefined, 'check-admin-dup-4');
  assert.ok(anon.status === 409 && !anon.body.error.includes('第 '), '其他人不知道在哪一則：' + anon.body.error);
  const byId = await call('GET', `/api/admin/reports?q=${encodeURIComponent('#' + wrong.body.id)}`, { token: admin });
  assert.deepEqual(byId.body.items.map((x) => x.id), [wrong.body.id], '後台搜尋編號');
  assert.equal((await call('DELETE', `/api/reports/${wrong.body.id}`, { token: admin })).status, 200);
  const moved = await sendAs(admin, 'check-admin-dup-5');
  assert.equal(moved.status, 200, '刪掉那一則之後同一張相片送得出去：' + JSON.stringify(moved.body));
  assert.equal(moved.body.status, '通過');

  // ---- 撤銷自己的紀錄：登入的本人，或匿名帶著送出時的送件編號 ----
  const other = await call('POST', '/api/auth/register', { body: { username: '另一位', email: 'other@fixture.test', password: 'other-pass' } });
  const photoB = Buffer.concat([jpeg, Buffer.from('withdraw-check')]);
  const sendB = (token, rid) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ photo_lat: '24.16', photo_lon: '120.63', request_id: rid })) f.append(k, v);
    f.append('photo', new Blob([photoB], { type: 'image/jpeg' }), 'w.jpg');
    return call('POST', '/api/reports', { form: f, token });
  };
  const del = async (id, headers) => (await fetch(`${base}/api/reports/${id}`, { method: 'DELETE', headers })).status;
  const ridA = randomUUID();
  const anonRep = await sendB(undefined, ridA);
  assert.equal(anonRep.body.status, '待審查');
  assert.equal(await del(anonRep.body.id, { 'X-Report-Key': randomUUID() }), 404, '送件編號不對不能撤銷');
  assert.equal(await del(anonRep.body.id, { Authorization: `Bearer ${other.body.token}` }), 404, '別人不能撤銷');
  assert.equal(await del(anonRep.body.id, {}), 404, '匿名沒有送件編號不能撤銷');
  assert.equal(await del(anonRep.body.id, { 'X-Report-Key': ridA }), 200, '匿名帶送件編號撤銷＝取消送審');
  const mineRep = await sendB(other.body.token, randomUUID());
  assert.equal(mineRep.status, 200, '撤銷之後同一張相片送得出去：' + JSON.stringify(mineRep.body));
  assert.equal(await del(mineRep.body.id, { Authorization: `Bearer ${other.body.token}` }), 200, '登入的本人撤銷');
  assert.equal((await call('GET', '/api/admin/audit?action=report.withdraw', { token: admin })).body.length, 2, '撤銷記在操作紀錄');

  // ---- 相片黑名單：以雜湊永遠擋下、留小縮圖、可以取消 ----
  const banned = await sendB(other.body.token, randomUUID());
  const badPhotos = (await call('GET', `/api/admin/reports?q=${encodeURIComponent("#" + banned.body.id)}`, { token: admin })).body.items[0].photos;
  const blockBody = { report_id: banned.body.id, photos: badPhotos, note: '含有個人資料', delete: true };
  assert.equal((await call('POST', '/api/admin/blocks', { token: other.body.token, body: blockBody })).status, 401, '拉黑要管理員');
  const blocked = await call('POST', '/api/admin/blocks', { token: admin, body: blockBody });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.blocked, 1);
  assert.equal((await call('GET', `/api/reports/${banned.body.id}`, { token: admin })).status, 404, '勾了「一起刪除」就刪掉那則');
  const refused = await sendB(other.body.token, randomUUID());
  assert.ok(refused.status === 409 && refused.body.error.includes('不能用來記錄') && !refused.body.error.includes('黑名單'), '一般人只知道不能用：' + refused.body.error);
  assert.ok((await sendB(admin, randomUUID())).body.error.includes('黑名單'), '管理員看得到是黑名單');
  const blocks = await call('GET', '/api/admin/blocks', { token: admin });
  assert.equal(blocks.body.total, 1);
  const entry = blocks.body.items[0];
  assert.ok(entry.thumb.startsWith('data:image/jpeg;base64,') && entry.thumb.length < 20000, '只留小縮圖：' + entry.thumb.length);
  assert.ok(entry.note === '含有個人資料' && entry.exists === false && entry.by === 'admin' && entry.name === 'w.jpg', JSON.stringify({ ...entry, thumb: '' }));
  assert.equal((await call('GET', '/api/admin/blocks')).status, 401, '黑名單要管理員');
  assert.equal((await call('DELETE', `/api/admin/blocks/${entry.hash}`, { token: admin })).status, 200);
  assert.equal((await call('DELETE', `/api/admin/blocks/${entry.hash}`, { token: admin })).status, 404);
  assert.equal((await sendB(other.body.token, randomUUID())).status, 200, '取消拉黑之後送得出去');

  // ---- 匯出：BOM、公式注入防護 ----
  const csv = await call('GET', '/api/admin/export/reports.csv', { token: admin, raw: true });
  assert.equal(csv.status, 200);
  assert.deepEqual([...csv.buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM');
  const csvText = csv.buf.toString('utf8');
  assert.ok(csvText.includes(`"'=HYPERLINK(""http://x"")"`), '公式開頭加單引號：' + csvText.split('\n')[1]);
  assert.equal((await call('GET', '/api/admin/export/reports.csv')).status, 401, '匯出要管理員');
  const users = await call('GET', '/api/admin/export/users.csv', { token: admin, raw: true });
  assert.ok(!users.buf.toString('utf8').includes('pbkdf2'), '不匯出密碼雜湊');

  // ---- 操作紀錄 ----
  const audit = await call('GET', '/api/admin/audit', { token: admin });
  const actions = audit.body.map((a) => a.action);
  for (const a of ['story.create', 'story.publish', 'story.restore', 'notice.create', 'notice.delete', 'report.review', 'report.withdraw', 'photo.block', 'photo.unblock', 'export']) {
    assert.ok(actions.includes(a), '操作紀錄有 ' + a);
  }

  // ---- 撤銷登入與登出 ----
  const member = await call('POST', '/api/auth/register', { body: { username: '測試成員', email: 'member@fixture.test', password: 'member-pass' } });
  const memberId = member.body.id;
  assert.equal((await call('GET', '/api/auth/me', { token: member.body.token })).status, 200);
  const revoke = await call('POST', `/api/admin/users/${memberId}/revoke`, { token: admin });
  assert.equal(revoke.status, 200);
  assert.equal((await call('GET', '/api/auth/me', { token: member.body.token })).status, 401, '撤銷後登不進');
  assert.equal((await call('POST', '/api/auth/logout', { token: 'legacy-token-alive' })).status, 200);
  assert.equal((await call('GET', '/api/auth/me', { token: 'legacy-token-alive' })).status, 401, '登出後失效');

  // ---- 刪故事後不再匯入種子 ----
  const sampleId = (await call('GET', '/api/admin/stories', { token: admin })).body.find((s) => s.slug === '範例溪').id;
  assert.equal((await call('DELETE', `/api/admin/stories/${sampleId}`, { token: admin })).status, 200);
  await stop();
  await start();
  assert.ok(!(await call('GET', '/api/stories')).body.stories.some((s) => s.slug === '範例溪'), '刪掉的種子故事不會在重啟後回來');

  // ---- 清除資料庫：密碼對就清掉回報、對話、其他帳號與登入，故事、公告、相片與操作紀錄留著 ----
  const relogin = (await call('POST', '/api/auth/login', { body: { login: 'admin', password: ADMIN_PASS } })).body.token;
  const storiesBefore = (await call('GET', '/api/admin/stories', { token: relogin })).body.length;
  const wiped = await call('POST', '/api/admin/reset', { token: relogin, body: { password: ADMIN_PASS } });
  assert.equal(wiped.status, 200, JSON.stringify(wiped.body));
  assert.equal((await call('GET', '/api/auth/me', { token: relogin })).status, 401, '清除後所有登入都撤銷');
  const after2 = (await call('POST', '/api/auth/login', { body: { login: 'admin', password: ADMIN_PASS } })).body.token;
  assert.equal((await call('POST', '/api/auth/login', { body: { login: member.body.username, password: 'member-pass' } })).status, 401, '其他帳號清掉');
  assert.equal((await call('GET', '/api/admin/reports', { token: after2 })).body.total, 0, '回報清掉');
  assert.equal((await call('GET', '/api/admin/stories', { token: after2 })).body.length, storiesBefore, '故事留著');
  assert.ok((await call('GET', '/api/admin/audit?action=admin.reset', { token: after2 })).body.length === 1, '清除記在操作紀錄');

  console.log('後台檢查通過：憑證遷移、舊格式故事的遷移、SQL 白名單、文件驗證、故事（不綁河、不預設章名與地圖）、草稿與發布、相片、公告、審查、重複相片與刪除、撤銷、相片黑名單、匯出、撤銷登入、清除資料庫。');
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
} finally {
  await stop();
  rmSync(temp, { recursive: true, force: true });
}
