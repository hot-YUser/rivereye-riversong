import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// 真 HTTP＋獨立 SQLite：錯誤郵箱型別不得清空聯絡資料或部分改名。
const root = fileURLToPath(new URL('.', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'rivereye-profile-check-'));
let server;
try {
  const binary = join(temp, process.platform === 'win32' ? 'rivereye.exe' : 'rivereye');
  execFileSync('go', ['build', '-o', binary, '.'], { cwd: root, stdio: 'inherit' });
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  server = spawn(binary, [], {
    cwd: root,
    env: { ...process.env, BIND: '127.0.0.1', PORT: String(port), DATA_DIR: join(temp, 'data') },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let log = '';
  let startupError;
  server.stderr.setEncoding('utf8').on('data', chunk => { log += chunk; });
  server.on('error', error => { startupError = error; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  while (true) {
    if (startupError) throw startupError;
    if (server.exitCode !== null) throw new Error(`驗證服務提早結束：${log}`);
    try {
      const response = await fetch(`${base}/api/health`);
      await response.arrayBuffer();
      if (response.ok) break;
    } catch {}
    if (Date.now() >= deadline) throw new Error(`驗證服務未就緒：${log}`);
    await delay(50);
  }
  async function request(path, body, token) {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  const account = await request('/api/auth/register', {
    username: '原始帳號', phone: '0912345678', email: 'profile@fixture.test', password: 'fixture-pass',
  });
  assert.equal(account.status, 200, JSON.stringify(account));
  const token = account.body.token;
  const before = (await request('/api/auth/me', undefined, token)).body;
  const rejected = await request('/api/auth/profile', { username: '不應改名', emails: [17] }, token);
  assert.equal(rejected.status, 400, '非字串郵箱應回 400，不得靜默清空');
  const after = (await request('/api/auth/me', undefined, token)).body;
  assert.deepEqual(
    { username: after.username, phone: after.phone, emails: after.emails },
    { username: before.username, phone: before.phone, emails: before.emails },
    '更新失敗必須保留原帳號與完整聯絡資料',
  );
  console.log('帳號原子更新檢查通過：非字串郵箱拒絕，原資料完整保留。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (server && server.exitCode === null && server.signalCode === null && server.pid) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  rmSync(temp, { recursive: true, force: true });
}
