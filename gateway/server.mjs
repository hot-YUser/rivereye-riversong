// gateway/server.mjs：基於 @earendil-works/pi-agent-core 與 @earendil-works/pi-ai 的輕量 HTTP 代理閘道。
// 每個專案透過 manifest 提供系統提示與 JSON Schema 工具宣告；閘道負責執行代理迴圈、以 SSE 串流事件並記錄滾動預算帳本。
//   POST /v1/run       執行一次代理迴圈（Bearer 權杖）；回傳 SSE：start、turn、think_start、think、think_end、reason、text、retract、tool_start、tool_end、done、error
//   POST /v1/complete  單次補全（不帶工具，用於標題或結構化整理）；回傳 JSON {text, cost, stop}
//   GET  /v1/usage     查詢專案滾動預算用量與套件版本（Bearer 權杖）
//   GET  /healthz      存活檢查與套件版本
// 安全邊界：使用者輸入一律僅作為 user 訊息，不解析任何斜線或指令字元，也不掛載本機檔案或執行環境工具；
// 所有工具皆由專案 manifest 宣告，經 HTTP 呼叫專案內網端點。本服務僅監聽容器內網，不對外開埠。

import http from 'node:http';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { Agent } from '@earendil-works/pi-agent-core';
import { Type } from '@earendil-works/pi-ai';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';

const PORT = Number(process.env.PORT || 8480);
const BIND = process.env.BIND || '127.0.0.1';
const DATA = process.env.PIGW_DATA || './data';
const CONFIG_PATH = process.env.PIGW_CONFIG || './projects.json';
const TOOL_TEXT_MAX = 8192;
const PREVIEW_MAX = 8192;
const BODY_MAX = 24 << 20;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const WINDOWS = { '5h': 5, day: 24, week: 168, month: 720 };

const HERE = dirname(fileURLToPath(import.meta.url));
const versionOf = name => {
  try {
    return JSON.parse(readFileSync(join(HERE, 'node_modules', '@earendil-works', name, 'package.json'), 'utf8')).version;
  } catch {
    return '';
  }
};
const VERSIONS = {
  'pi-agent-core': versionOf('pi-agent-core'),
  'pi-ai': versionOf('pi-ai'),
  node: process.versions.node,
};
const BUILT = process.env.PIGW_BUILT || '';

if (!existsSync(CONFIG_PATH)) {
  console.error(`找不到專案設定檔 ${CONFIG_PATH}（可複製 projects.example.json 並設定對應環境變數）`);
  process.exit(1);
}

mkdirSync(DATA, { recursive: true });
const models = builtinModels();

// ---- 專案設定 ----

const projects = {};
for (const [id, p] of Object.entries(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')))) {
  const token = process.env[p.tokenEnv] || '';
  const model = models.getModel(p.provider, p.model);
  if (!token || !model) {
    console.log(`專案 ${id} 停用：${!token ? '沒有權杖 ' + p.tokenEnv : '找不到模型 ' + p.provider + '/' + p.model}`);
    continue;
  }
  projects[id] = {
    ...p,
    id,
    model,
    token,
    userAgent: p.userAgent || 'rivereye-gateway/1',
    budget: p.budget || {},
    base: process.env['PIGW_BASE_' + id.toUpperCase()] || p.base,
    active: 0,
    manifest: null,
  };
}

const digest = s => createHash('sha256').update(String(s)).digest();
const authed = (p, req) => timingSafeEqual(digest(p.token), digest((req.headers.authorization || '').replace(/^Bearer /, '')));

// ---- 帳本：每小時一格的費用（美元），保留 30 天 ----

const hourKey = t => new Date(t).toISOString().slice(0, 13);
function ledger(p) {
  if (!p.ledger) {
    try { p.ledger = JSON.parse(readFileSync(join(DATA, p.id + '.ledger.json'), 'utf8')); } catch { p.ledger = {}; }
  }
  return p.ledger;
}
function spent(p) {
  const l = ledger(p), now = Date.now(), out = {};
  for (const [w, hours] of Object.entries(WINDOWS)) {
    let sum = 0;
    for (let i = 0; i < hours; i++) sum += l[hourKey(now - i * 3600e3)] || 0;
    out[w] = { used: Math.round(sum * 1e4) / 1e4, cap: p.budget[w] || 0 };
  }
  return out;
}
function charge(p, cost) {
  if (!(cost > 0)) return;
  const l = ledger(p), k = hourKey(Date.now()), oldest = hourKey(Date.now() - WINDOWS.month * 3600e3);
  l[k] = (l[k] || 0) + cost;
  for (const key of Object.keys(l)) if (key < oldest) delete l[key];
  const file = join(DATA, p.id + '.ledger.json');
  writeFileSync(file + '.tmp', JSON.stringify(l));
  renameSync(file + '.tmp', file);
}
const overBudget = p => Object.entries(spent(p)).find(([, v]) => v.cap > 0 && v.used >= v.cap)?.[0];

// ---- manifest：系統提示＋工具宣告（版本變動重抓，否則快取一小時）----

async function manifest(p, version) {
  const m = p.manifest;
  if (m && (version ? m.version === version : Date.now() - m.at < 3600e3)) return m;
  const res = await fetch(p.base + p.manifestPath, {
    headers: { authorization: 'Bearer ' + p.token },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error('manifest HTTP ' + res.status);
  const d = await res.json();
  p.manifest = { version: d.version || '', system: d.system, tools: d.tools || [], at: Date.now() };
  return p.manifest;
}

const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…（已截斷）' : s);

function agentTools(p, m, runToken) {
  return m.tools.map(t => ({
    name: t.name,
    label: t.label || t.name,
    description: t.description,
    parameters: Type.Unsafe(t.parameters || { type: 'object', properties: {} }),
    execute: async (_id, args, signal) => {
      const res = await fetch(p.base + p.toolPath + encodeURIComponent(t.name), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + p.token,
          'x-agent-run': runToken,
        },
        body: JSON.stringify(args ?? {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(p.toolTimeoutMs || 30000)].filter(Boolean)),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d) throw new Error((d && d.error) || '工具暫時無法使用（HTTP ' + res.status + '）');
      const content = [{ type: 'text', text: clip(String(d.text ?? ''), TOOL_TEXT_MAX) }];
      for (const im of d.images || []) {
        if (IMAGE_TYPES.has(im.mime) && im.data) content.push({ type: 'image', mimeType: im.mime, data: im.data });
      }
      return { content, details: d.client ?? null, terminate: !!d.end };
    },
  }));
}

function toMessages(p, list) {
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  return list.map((m, i) => {
    const ts = i + 1;
    if (m.role === 'assistant') {
      return { role: 'assistant', content: [{ type: 'text', text: String(m.content || '') }], api: p.model.api, provider: p.model.provider, model: p.model.id, usage: zero, stopReason: 'stop', timestamp: ts };
    }
    const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content || []);
    const content = [];
    for (const c of parts) {
      if (c.type === 'text' && c.text) content.push({ type: 'text', text: String(c.text) });
      if (c.type === 'image' && IMAGE_TYPES.has(c.mime) && c.data) content.push({ type: 'image', mimeType: c.mime, data: c.data });
    }
    return { role: 'user', content, timestamp: ts };
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', c => { n += c.length; if (n > BODY_MAX) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function json(res, status, v) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(v));
}

const resultText = r => (r && Array.isArray(r.content) ? r.content.filter(c => c.type === 'text').map(c => c.text).join('\n') : '');

// ---- POST /v1/run ----

async function run(p, body, req, res) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user' || typeof body.session !== 'string' || !body.session) {
    return json(res, 400, { error: 'bad request' });
  }
  const over = overBudget(p);
  if (over) return json(res, 429, { error: 'budget', window: over });
  if (p.active >= (p.maxConcurrent || 8)) return json(res, 429, { error: 'busy' });
  let m;
  try {
    m = await manifest(p, body.manifest);
  } catch (e) {
    console.log(`[${p.id}] manifest 失敗：${e.message}`);
    return json(res, 502, { error: 'manifest' });
  }

  p.active++;
  const started = Date.now();
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  const send = (ev, data) => { if (!res.writableEnded) res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); };
  const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 15000);

  const usage = { input: 0, output: 0, cacheRead: 0, reasoning: 0 };
  let cost = 0, turns = 0, calls = 0, stop = 'stop', error = '', shown = '', turnText = '', newTurn = false;
  const history = toMessages(p, msgs);
  const last = history.pop();
  const agent = new Agent({
    initialState: { systemPrompt: m.system, model: p.model, thinkingLevel: p.thinking || 'low', tools: agentTools(p, m, String(body.run || '')), messages: history },
    streamFn: (model, ctx, o) => models.streamSimple(model, ctx, { ...o, maxTokens: p.maxTokens, headers: { ...(o && o.headers), 'User-Agent': p.userAgent } }),
    sessionId: body.session,
    beforeToolCall: async () => {
      if (++calls > (p.maxToolCalls || 16) || turns >= (p.maxTurns || 8)) {
        return { block: true, reason: '這次查詢的次數已達上限，請直接用已經取得的資料回答。' };
      }
    },
    finishTurn: async () => (turns > (p.maxTurns || 8) ? { action: 'end' } : undefined),
  });
  res.on('close', () => { if (!res.writableFinished) agent.abort(); });
  agent.subscribe(ev => {
    switch (ev.type) {
      case 'turn_start':
        turns++;
        newTurn = true;
        turnText = '';
        send('turn', { n: turns });
        break;
      case 'message_update': {
        const e = ev.assistantMessageEvent;
        if (e.type === 'text_delta') {
          const d = (shown && newTurn ? '\n\n' : '') + e.delta;
          newTurn = false;
          shown += d;
          turnText += d;
          send('text', { d });
        } else if (e.type === 'thinking_start') {
          send('think_start', {});
        } else if (e.type === 'thinking_delta') {
          send('think', { d: e.delta });
        } else if (e.type === 'thinking_end') {
          send('think_end', {});
        } else if (e.type === 'toolcall_start' && turnText) {
          send('retract', { text: turnText });
          shown = shown.slice(0, shown.length - turnText.length);
          turnText = '';
        }
        break;
      }
      case 'tool_execution_start':
        send('tool_start', { id: ev.toolCallId, name: ev.toolName, args: ev.args });
        break;
      case 'tool_execution_end':
        send('tool_end', {
          id: ev.toolCallId,
          name: ev.toolName,
          ok: !ev.isError,
          ms: ev.durationMs,
          preview: clip(resultText(ev.result), PREVIEW_MAX),
          client: ev.isError ? null : ev.result && ev.result.details,
        });
        break;
      case 'message_end':
        if (ev.message.role === 'assistant') {
          const u = ev.message.usage || {};
          usage.input += u.input || 0;
          usage.output += u.output || 0;
          usage.cacheRead += u.cacheRead || 0;
          usage.reasoning += u.reasoning || 0;
          cost += (u.cost && u.cost.total) || 0;
          stop = ev.message.stopReason;
          if (stop === 'error') error = ev.message.errorMessage || 'provider error';
          send('reason', { tokens: u.reasoning || 0, output: u.output || 0 });
        }
        break;
    }
  });
  send('start', { model: p.model.id, thinking: p.thinking || 'low' });
  try {
    await agent.prompt(last);
  } catch (e) {
    stop = 'error';
    error = e.message;
  }
  clearInterval(ping);
  p.active--;
  charge(p, cost);
  const ms = Date.now() - started;
  const sess = createHash('sha256').update(body.session).digest('hex').slice(0, 8);
  console.log(`[${p.id}] ${sess} ${stop} turns=${turns} tools=${calls} in=${usage.input} cache=${usage.cacheRead} out=${usage.output} think=${usage.reasoning} $${cost.toFixed(5)} ${ms}ms${error ? ' err=' + error.slice(0, 200) : ''}`);
  if (stop === 'error') send('error', { code: /429|rate|limit|quota/i.test(error) ? 'limit' : 'provider' });
  else send('done', { stop, usage, cost: Math.round(cost * 1e6) / 1e6, turns, tools: calls, ms });
  res.end();
}

// ---- POST /v1/complete ----

async function complete(p, body, res) {
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  if (!msgs.length || typeof body.system !== 'string') return json(res, 400, { error: 'bad request' });
  const over = overBudget(p);
  if (over) return json(res, 429, { error: 'budget', window: over });
  if ((p.completing || 0) >= (p.completeConcurrent || 4)) return json(res, 429, { error: 'busy' });
  const ctx = { systemPrompt: body.system, messages: toMessages(p, msgs) };
  const opts = {
    reasoning: p.completeThinking || 'minimal',
    maxTokens: Math.min(Number(body.maxTokens) || 300, p.completeMaxTokens || 1000),
    sessionId: 'complete-' + randomUUID(),
    headers: { 'User-Agent': p.userAgent },
    signal: AbortSignal.timeout(p.completeTimeoutMs || 30000),
  };
  p.completing = (p.completing || 0) + 1;
  let msg;
  try {
    msg = await models.completeSimple(p.model, ctx, opts);
  } catch (e) {
    console.log(`[${p.id}] complete 失敗：${e.message}`);
    return json(res, 502, { error: 'provider' });
  } finally {
    p.completing--;
  }
  const cost = (msg.usage && msg.usage.cost && msg.usage.cost.total) || 0;
  charge(p, cost);
  if (msg.stopReason === 'error' || msg.stopReason === 'aborted') return json(res, 502, { error: 'provider' });
  const text = msg.content.filter(c => c.type === 'text').map(c => c.text).join('');
  json(res, 200, { text, cost: Math.round(cost * 1e6) / 1e6, stop: msg.stopReason });
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
for (const s of [process.stdout, process.stderr]) s.on('error', () => {});

// ---- HTTP ----

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/healthz') return json(res, 200, { ok: true, projects: Object.keys(projects), versions: VERSIONS, built: BUILT });
    const p = projects[url.searchParams.get('project') || ''];
    if (url.pathname === '/v1/usage' && req.method === 'GET') {
      if (!p || !authed(p, req)) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, { model: p.model.id, thinking: p.thinking || 'low', windows: spent(p), active: p.active, versions: VERSIONS, built: BUILT });
    }
    if ((url.pathname === '/v1/run' || url.pathname === '/v1/complete') && req.method === 'POST') {
      if (!p || !authed(p, req)) return json(res, 401, { error: 'unauthorized' });
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      return url.pathname === '/v1/run' ? await run(p, body, req, res) : await complete(p, body, res);
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    console.log('請求失敗：' + e.message);
    if (!res.headersSent) json(res, 400, { error: 'bad request' });
    else res.end();
  }
}).listen(PORT, BIND, () => console.log(`gateway 監聽 ${BIND}:${PORT}，專案：${Object.keys(projects).join('、') || '（無）'}`));
