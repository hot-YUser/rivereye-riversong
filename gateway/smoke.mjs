// gateway/smoke.mjs：在容器或本機對閘道做一次工具呼叫循環（/v1/run）與單次補全（/v1/complete）檢查。
// 用法：node smoke.mjs [project] [tokenEnv]
const [project = 'rivereye', tokenEnv = 'RIVEREYE_AGENT_TOKEN'] = process.argv.slice(2);
const token = process.env[tokenEnv];
const base = 'http://127.0.0.1:' + (process.env.PORT || 8480);
const auth = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
const fail = msg => { console.log('SMOKE FAIL: ' + msg); process.exit(1); };

for (let i = 0; i < 30; i++) {
  try { if ((await fetch(base + '/healthz')).ok) break; } catch {}
  await new Promise(r => setTimeout(r, 1000));
}
const res = await fetch(base + '/v1/run?project=' + project, {
  method: 'POST', headers: auth, signal: AbortSignal.timeout(120000),
  body: JSON.stringify({ session: 'smoke-' + Date.now(), run: '', messages: [{ role: 'user', content: '請呼叫 today 工具查今日河川，然後用一句話回答。' }] }),
});
if (!res.ok) fail('run HTTP ' + res.status);
const seen = {};
let text = '';
const dec = new TextDecoder();
let buf = '';
for await (const chunk of res.body) {
  buf += dec.decode(chunk, { stream: true });
  let i;
  while ((i = buf.indexOf('\n\n')) >= 0) {
    const block = buf.slice(0, i); buf = buf.slice(i + 2);
    const ev = /^event: (\w+)/m.exec(block), data = /^data: (.*)$/m.exec(block);
    if (!ev) continue;
    seen[ev[1]] = (seen[ev[1]] || 0) + 1;
    if (ev[1] === 'text') text += JSON.parse(data[1]).d;
  }
}
if (seen.error || !seen.done) fail('run ended without done: ' + JSON.stringify(seen));
if (!seen.tool_start || !seen.tool_end) fail('no tool round trip: ' + JSON.stringify(seen));
if (!text.trim()) fail('no text');
const c = await fetch(base + '/v1/complete?project=' + project, {
  method: 'POST', headers: auth, signal: AbortSignal.timeout(60000),
  body: JSON.stringify({ system: '只回答兩個字：正常', messages: [{ role: 'user', content: '測試' }], maxTokens: 200 }),
});
const d = await c.json().catch(() => ({}));
if (!c.ok || !d.text) fail('complete HTTP ' + c.status);
console.log('SMOKE OK ' + JSON.stringify(seen));
