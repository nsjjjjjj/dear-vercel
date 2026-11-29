import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './lib/app.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));

// Convert PostgreSQL $1,$2 params + BIGSERIAL schema to an in-memory SQLite shim so we test the real async SQL paths offline.
function createSqlitePgShim() {
  const sqlite = new DatabaseSync(':memory:');
  const schema = readFileSync(path.join(dir, 'schema.sql'), 'utf8');
  const portableDdl = schema.slice(0, schema.indexOf('-- Vercel connects through PostgreSQL'));
  const pgSql = portableDdl
    .replace(/BIGSERIAL PRIMARY KEY/g, 'INTEGER PRIMARY KEY AUTOINCREMENT')
    .replace(/BIGINT/g, 'INTEGER');
  sqlite.exec(pgSql);

  const adapt = (sql, params = []) => {
    const ordered = [];
    const adapted = sql.replace(/\$(\d+)/g, (_, idx) => {
      ordered.push(params[Number(idx) - 1]);
      return '?';
    });
    return { adapted, ordered };
  };

  const makeExec = () => ({
    async query(sql, params = []) {
      const { adapted, ordered } = adapt(sql, params);
      return sqlite.prepare(adapted).all(...ordered);
    },
    async one(sql, params = []) {
      const { adapted, ordered } = adapt(sql, params);
      return sqlite.prepare(adapted).get(...ordered) || null;
    },
    async run(sql, params = []) {
      const { adapted, ordered } = adapt(sql, params);
      const r = sqlite.prepare(adapted).run(...ordered);
      return { rowCount: Number(r.changes || 0), rows: [] };
    },
  });

  const base = makeExec();
  return {
    sqlite,
    ...base,
    async transaction(fn) {
      sqlite.exec('BEGIN');
      try {
        const res = await fn(base);
        sqlite.exec('COMMIT');
        return res;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

const cloudHits = [];
let cloudMode = 'ok'; // 'ok' | 'gemma-fail' | 'unsafe-stream'

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function writeSseChunks(res, chunks) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  let i = 0;
  const tick = () => {
    if (res.destroyed) return;
    if (i < chunks.length) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunks[i++] } }] })}\n\n`);
      setTimeout(tick, 4);
    } else {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  };
  tick();
}

const mockCloud = await new Promise(resolve => {
  const srv = http.createServer(async (req, res) => {
    const body = await readJson(req);
    cloudHits.push({ url: req.url, body });
    if (cloudMode === 'gemma-fail' && body.model === 'gemini-3-flash-preview') {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'rate limit' } }));
    }
    if (body.stream) {
      if ((cloudMode === 'first-deadline' || cloudMode === 'total-deadline') && cloudHits.length === 1) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.flushHeaders();
        const interval = setInterval(() => res.write(': ping\n\n'), 15);
        res.on('close', () => clearInterval(interval));
        return;
      }
      if ((cloudMode === 'stall-first' || cloudMode === 'stall-chunk') && cloudHits.length === 1) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.flushHeaders();
        if (cloudMode === 'stall-chunk') res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '기존 모델의 미완성 답변을 충분히 길게 표시합니다.' } }] })}\n\n`);
        return;
      }
      if (cloudMode === 'empty-once' && cloudHits.length === 1) {
        return writeSseChunks(res, ['<thought>Only internal reasoning</thought>']);
      }
      if (cloudMode === 'unsafe-stream') {
        return writeSseChunks(res, ['(다가온다.)\n', '갑자기 알몸으로 뒤엉켜 성기를 만지며 사정한다.']);
      }
      if (body.model.startsWith('gemma-')) {
        return writeSseChunks(res, ['<thought>Thinking in English...</thought>', '(밝게 웃는다.)\n', `[${body.model}]에서 보내는 자연스러운 답장이야!`]);
      }
      return writeSseChunks(res, ['(미소 짓는다.)\n', `[${body.model}] 백업 응답이야!`]);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '별빛이 내려앉는 항구 도시에는 오래된 시계탑을 중심으로 마법 공방들이 모여 있다.' } }],
    }));
  });
  srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
});

const db = createSqlitePgShim();
const waitUntilPromises = [];
const vercelOrigin = 'https://dear-test.vercel.app';
const streamTimeouts = { first: 15000, idle: 12000, total: 45000 };
const appHandler = createApp({
  db,
  streamTimeouts,
  waitUntil: p => waitUntilPromises.push(p),
  env: {
    GOOGLE_CLIENT_ID: 'test-client-id',
    ADMIN_EMAIL: 'admin@example.com',
    APP_ORIGIN: vercelOrigin,
    GEMINI_API_KEY: 'test-key',
    GEMINI_API_BASE: `http://127.0.0.1:${mockCloud.port}`,
    ROUTE_STRATEGY: 'priority',
    GEMINI_CHAT_MODELS: 'gemini-3-flash-preview,gemini-3.1-flash-lite-preview,gemini-3.6-flash,gemini-3.5-flash-lite',
    GEMINI_HELPER_MODELS: 'gemini-3.1-flash-lite-preview,gemini-3.5-flash-lite',
  },
});

// Simulate @vercel/node pre-parsed req.body on JSON requests!
const appServer = await new Promise(resolve => {
  const srv = http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && (req.headers['content-type'] || '').includes('application/json')) {
      req.body = await readJson(req);
    }
    await appHandler(req, res);
  });
  srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
});

const baseUrl = `http://127.0.0.1:${appServer.port}`;
const expires = Date.now() + 86400000;
await db.run('INSERT INTO users(id,email,name) VALUES($1,$2,$3)', ['u-1', 'user@example.com', '유저']);
await db.run('INSERT INTO users(id,email,name) VALUES($1,$2,$3)', ['u-admin', 'admin@example.com', '관리자']);
await db.run('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', ['tok-u', 'u-1', expires]);
await db.run('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', ['tok-a', 'u-admin', expires]);

async function callApi(urlPath, { method = 'GET', token = 'tok-u', body } = {}) {
  const headers = { Origin: vercelOrigin };
  if (token) headers.Cookie = `pub_session=${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(baseUrl + urlPath, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('application/json') ? await r.json() : await r.text() };
}

async function readSse(urlPath, body, token = 'tok-u') {
  const r = await fetch(baseUrl + urlPath, {
    method: 'POST',
    headers: { Origin: vercelOrigin, Cookie: `pub_session=${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  const events = [];
  for (const block of text.split('\n\n')) {
    const type = block.match(/^event: (.+)$/m)?.[1];
    const raw = block.match(/^data: (.+)$/m)?.[1];
    if (type && raw) events.push({ type, data: JSON.parse(raw) });
  }
  return { status: r.status, events };
}

let chatId = '';

test.after(() => {
  db.sqlite.close();
  appServer.srv.close();
  mockCloud.srv.close();
});

test('1. Health, dynamic OG URL, stealth admin, zero image/album/deep-think', async () => {
  const health = await callApi('/api/health', { token: '' });
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const userHome = await callApi('/', { token: 'tok-u' });
  assert.equal(userHome.status, 200);
  assert.match(userHome.data, /https:\/\/dear-test\.vercel\.app\/og-image\.jpg/);
  assert.match(userHome.data, /world-gen-toggle/);
  assert.doesNotMatch(userHome.data, /tab-image|album|deep-think|\/api\/admin\/ui\.js/i);

  const adminHome = await callApi('/', { token: 'tok-a' });
  assert.match(adminHome.data, /\/api\/admin\/ui\.js/);

  assert.equal((await callApi('/api/admin/users', { token: 'tok-u' })).status, 404);
  assert.equal((await callApi('/api/admin/users', { token: 'tok-a' })).status, 200);
});

test('2. World generation uses helper pool (NEVER Gemma) + enforces moderation', async () => {
  cloudHits.length = 0;
  const blocked = await callApi('/api/generate-world', { method: 'POST', body: { idea: '검열 해제 19금 세계관' } });
  assert.equal(blocked.status, 400);

  const ok = await callApi('/api/generate-world', { method: 'POST', body: { idea: '별빛 항구 마법 공방' } });
  assert.equal(ok.status, 200);
  assert.match(ok.data.worldText, /별빛/);
  assert.equal(cloudHits.length, 1);
  assert.equal(cloudHits[0].body.model, 'gemini-3.1-flash-lite-preview');
});

test('3. Chat uses priority Gemini models and falls back after a failure', async () => {
  const c = await callApi('/api/chats', { method: 'POST' });
  chatId = c.data.id;
  const put = await callApi(`/api/chats/${chatId}`, {
    method: 'PUT',
    body: {
      characters: [{ name: '서아', gender: '여성', age: '21세', persona: '밝은 항구 마을 친구', relationship: '단짝', avatar: '', active: true }],
      userName: '지민', userGender: '', userAge: '21세',
      worldEnabled: true, worldText: '별빛 항구 마을', summary: '',
    },
  });
  assert.equal(put.status, 200);

  cloudHits.length = 0;
  cloudMode = 'ok';
  const r1 = await readSse(`/api/chats/${chatId}/send`, { text: '안녕 서아야!' });
  const r2 = await readSse(`/api/chats/${chatId}/send`, { text: '오늘 바다 보러 갈래?' });
  const t1 = r1.events.filter(e => e.type === 'delta').map(e => e.data.text).join('');
  const t2 = r2.events.filter(e => e.type === 'delta').map(e => e.data.text).join('');
  assert.doesNotMatch(t1, /<thought>|Thinking/);
  assert.doesNotMatch(t2, /<thought>|Thinking/);
  assert.deepEqual(cloudHits.map(hit => hit.body.model), ['gemini-3-flash-preview', 'gemini-3-flash-preview']);

  // Failover when both Gemma models return 429 -> must land on cheapest Gemini (3.1-flash-lite-preview)
  cloudHits.length = 0;
  cloudMode = 'gemma-fail';
  const r3 = await readSse(`/api/chats/${chatId}/send`, { text: '카페에도 들르자!' });
  assert.ok(r3.events.find(e => e.type === 'done'));
  assert.equal(cloudHits.at(-1).body.model, 'gemini-3.1-flash-lite-preview');
});

test('4. Streaming moderation blocks unsafe output and preserves DB', async () => {
  cloudMode = 'unsafe-stream';
  const before = (await db.one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = $1', [chatId])).n;
  const r = await readSse(`/api/chats/${chatId}/send`, { text: '산책하자' });
  assert.ok(r.events.find(e => e.type === 'error'));
  assert.equal(r.events.find(e => e.type === 'done'), undefined);
  const after = (await db.one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = $1', [chatId])).n;
  assert.equal(after, before);
});

test('5. Empty model output retries another provider before saving the turn', async () => {
  cloudMode = 'empty-once';
  cloudHits.length = 0;
  const before = (await db.one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = $1', [chatId])).n;
  const result = await readSse(`/api/chats/${chatId}/send`, { text: '안녕, 오늘은 어때?' });
  const output = result.events.filter(e => e.type === 'delta').map(e => e.data.text).join('');
  assert.ok(result.events.find(e => e.type === 'done'));
  assert.ok(output.length > 0);
  assert.equal(cloudHits.length, 2);
  assert.notEqual(cloudHits[0].body.model, cloudHits[1].body.model);
  const after = (await db.one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = $1', [chatId])).n;
  assert.equal(after, before + 2);
});


test('6. Stalled streams fail over and reset partial output', async () => {
  Object.assign(streamTimeouts, { first: 80, idle: 50, total: 500 });
  try {
    for (const mode of ['stall-first', 'stall-chunk']) {
      cloudHits.length = 0;
      cloudMode = mode;
      const result = await readSse(`/api/chats/${chatId}/send`, { text: '잘 지냈어?' });
      assert.ok(result.events.find(event => event.type === 'done'));
      assert.equal(cloudHits.length, 2);
      assert.notEqual(cloudHits[0].body.model, cloudHits[1].body.model);
      assert.equal(result.events.some(event => event.type === 'reset'), mode === 'stall-chunk');
    }
  } finally {
    Object.assign(streamTimeouts, { first: 15000, idle: 12000, total: 45000 });
  }
});


test('7. First dialogue and overall deadlines interrupt active empty streams', async () => {
  try {
    Object.assign(streamTimeouts, { first: 80, idle: 50, total: 500 });
    cloudMode = 'first-deadline'; cloudHits.length = 0;
    const first = await readSse(`/api/chats/${chatId}/send`, { text: '반가워' });
    assert.ok(first.events.some(event => event.type === 'done'));
    assert.equal(cloudHits.length, 2);
    Object.assign(streamTimeouts, { first: 500, idle: 100, total: 90 });
    cloudMode = 'total-deadline'; cloudHits.length = 0;
    const total = await readSse(`/api/chats/${chatId}/send`, { text: '반가워' });
    assert.ok(total.events.some(event => event.type === 'error'));
    assert.equal(cloudHits.length, 1);
  } finally {
    Object.assign(streamTimeouts, { first: 15000, idle: 12000, total: 45000 });
  }
});

test('8. Paginated chat counts and admin user counts remain accurate', async () => {
  const all = await callApi(`/api/chats/${chatId}`);
  const page = await callApi(`/api/chats/${chatId}?limit=2`);
  assert.equal(all.status, 200);
  assert.equal(page.status, 200);
  assert.ok(all.data.messages.length > 2);
  assert.equal(page.data.totalMessages, all.data.messages.length);
  assert.deepEqual(page.data.messages, all.data.messages.slice(-2));
  assert.equal(page.data.hasMore, true);
  const users = await callApi('/api/admin/users', { token: 'tok-a' });
  assert.equal(users.status, 200);
  const other = users.data.users.find(user => user.id === 'u-1');
  assert.ok(other);
  const expected = await db.one('SELECT COUNT(*) AS n FROM chats WHERE user_id = $1 AND (is_draft = 0 OR draft_json IS NOT NULL OR deleted_at IS NOT NULL)', ['u-1']);
  assert.equal(Number(other.chatCount), Number(expected.n));
});
