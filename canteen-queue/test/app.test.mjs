// Tests for the routes, the settings and the logs. Each test starts the app on a free port with the memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, readiness, routeName, sameKey } from '../src/app.mjs';
import { loadConfig, checkConfig, describeConfig } from '../src/config.mjs';
import { memoryStore } from '../src/store-memory.mjs';
import { makeLogger, redact } from '../src/log.mjs';

const KEY = 'counter-key-123';
const base = loadConfig({ APP_VERSION: 'test-1', STAFF_KEY: KEY });

async function start({ config = {}, lines = [] } = {}) {
  const log = makeLogger('debug', (line) => lines.push(line));
  const app = createApp({ store: memoryStore(), config: { ...base, ...config }, log, now: () => new Date('2026-12-07T05:00:00Z') });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, init = {}) => {
    const res = await fetch(origin + path, init);
    const text = await res.text();
    const json = /json/.test(res.headers.get('content-type') || '') && text ? JSON.parse(text) : null;
    return { status: res.status, headers: res.headers, text, json };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

const TAKE = { method: 'POST' };
const next = (key) => ({ method: 'POST', headers: key === undefined ? {} : { 'X-Staff-Key': key } });

test('GET /healthz says ok, with the version and the uptime', async () => {
  const app = await start();
  try {
    const r = await app.call('/healthz');
    assert.equal(r.status, 200);
    assert.equal(r.json.status, 'ok');
    assert.equal(r.json.version, 'test-1');
    assert.equal(typeof r.json.uptimeSeconds, 'number');
  } finally {
    await app.close();
  }
});

test('HEAD /healthz works too, because some uptime monitors send HEAD', async () => {
  const app = await start();
  try {
    const r = await app.call('/healthz', { method: 'HEAD' });
    assert.equal(r.status, 200);
    assert.equal(r.text, '');
  } finally {
    await app.close();
  }
});

test('GET /readyz is ready with the memory store, and answers 503 during the alert drill', async () => {
  const app = await start();
  const drill = await start({ config: { forceUnhealthy: true } });
  try {
    const ok = await app.call('/readyz');
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { status: 'ready', store: 'memory' });
    const down = await drill.call('/readyz');
    assert.equal(down.status, 503);
    assert.match(down.json.reason, /FORCE_UNHEALTHY/);
  } finally {
    await app.close();
    await drill.close();
  }
});

test('readiness answers 503, without the error text, when the store fails or is slow', async () => {
  const failing = { kind: 'postgres', ping: async () => { throw new Error('password authentication failed for user "canteen"'); } };
  const failed = await readiness(failing, base);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(JSON.stringify(failed.body), /password|canteen/);
  const slow = { kind: 'postgres', ping: () => new Promise((resolve) => setTimeout(resolve, 200)) };
  const late = await readiness(slow, base, 50);
  assert.equal(late.status, 503);
  assert.match(late.body.reason, /0\.05 s/);
});

test('POST /api/tokens gives T001, then T002 with one ahead', async () => {
  const app = await start();
  try {
    const first = await app.call('/api/tokens', TAKE);
    assert.equal(first.status, 201);
    assert.equal(first.json.token, 'T001');
    assert.equal(first.json.ahead, 0);
    assert.equal(first.json.waitMinutes, 0);
    const second = await app.call('/api/tokens', TAKE);
    assert.equal(second.json.token, 'T002');
    assert.equal(second.json.ahead, 1);
    assert.equal(second.json.waitMinutes, 2);
  } finally {
    await app.close();
  }
});

test('GET /api/tokens/T002 follows a token; unknown and badly written tokens get 404 and 400', async () => {
  const app = await start();
  try {
    await app.call('/api/tokens', TAKE);
    await app.call('/api/tokens', TAKE);
    const mine = await app.call('/api/tokens/T002');
    assert.equal(mine.status, 200);
    assert.equal(mine.json.status, 'waiting');
    assert.equal(mine.json.ahead, 1);
    assert.equal((await app.call('/api/tokens/T099')).status, 404);
    assert.equal((await app.call('/api/tokens/hello')).status, 400);
  } finally {
    await app.close();
  }
});

test('GET /api/queue shows who is being served and who is waiting', async () => {
  const app = await start();
  try {
    for (let i = 0; i < 3; i += 1) await app.call('/api/tokens', TAKE);
    await app.call('/api/queue/next', next(KEY));
    const q = await app.call('/api/queue');
    assert.equal(q.status, 200);
    assert.equal(q.json.nowServing, 'T001');
    assert.equal(q.json.waitingCount, 2);
    assert.deepEqual(q.json.waiting, ['T002', 'T003']);
    assert.equal(q.json.nextWaitMinutes, 3);
    assert.equal(q.json.day, '2026-12-07');
  } finally {
    await app.close();
  }
});

test('POST /api/queue/next needs the right staff key', async () => {
  const app = await start();
  try {
    assert.equal((await app.call('/api/queue/next', next())).status, 401);
    assert.equal((await app.call('/api/queue/next', next('not-the-key-at-all'))).status, 401);
    const empty = await app.call('/api/queue/next', next(KEY));
    assert.equal(empty.status, 404);
    assert.equal(empty.json.error, 'queue-empty');
    await app.call('/api/tokens', TAKE);
    const called = await app.call('/api/queue/next', next(KEY));
    assert.equal(called.status, 200);
    assert.equal(called.json.called, 'T001');
    assert.equal((await app.call('/api/tokens/T001')).json.status, 'called');
  } finally {
    await app.close();
  }
});

test('POST /api/queue/next is switched off when STAFF_KEY is not set', async () => {
  const app = await start({ config: { staffKey: '' } });
  try {
    const r = await app.call('/api/queue/next', next('anything-at-all'));
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'staff-key-not-set');
  } finally {
    await app.close();
  }
});

test('the staff key never appears in the logs', async () => {
  const lines = [];
  const app = await start({ lines });
  try {
    await app.call('/api/queue/next', next('a-wrong-guess-999'));
    await app.call('/api/queue/next', next(KEY));
  } finally {
    await app.close();
  }
  assert.ok(lines.length >= 2, 'each request should log one line');
  const all = lines.join('\n');
  assert.ok(!all.includes(KEY) && !all.includes('a-wrong-guess-999'));
});

test('GET /metrics counts requests by route, and tokens issued and waiting', async () => {
  const app = await start();
  try {
    await app.call('/api/tokens', TAKE);
    await app.call('/api/tokens', TAKE);
    await app.call('/api/tokens/T001');
    const m = await app.call('/metrics');
    assert.equal(m.status, 200);
    assert.match(m.headers.get('content-type'), /^text\/plain/);
    assert.match(m.text, /^canteen_tokens_issued_total 2$/m);
    assert.match(m.text, /^canteen_queue_waiting 2$/m);
    assert.match(m.text, /route="\/api\/tokens\/:token",status="200"\} 1$/m);
    assert.match(m.text, /^canteen_app_info\{version="test-1"\} 1$/m);
  } finally {
    await app.close();
  }
});

test('unknown addresses get 404 and wrong methods get 405, as JSON', async () => {
  const app = await start();
  try {
    const missing = await app.call('/wp-admin');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'not-found');
    assert.equal((await app.call('/api/tokens')).status, 405);
    assert.equal((await app.call('/healthz', { method: 'POST' })).status, 405);
  } finally {
    await app.close();
  }
});

test('bodies over 1 KB get 413 and broken JSON gets 400', async () => {
  const app = await start();
  try {
    assert.equal((await app.call('/api/tokens', { method: 'POST', body: 'x'.repeat(2000) })).status, 413);
    assert.equal((await app.call('/api/tokens', { method: 'POST', body: '{broken' })).status, 400);
  } finally {
    await app.close();
  }
});

test('the page and its files are served with the right types', async () => {
  const app = await start();
  try {
    const home = await app.call('/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /^text\/html/);
    assert.match(home.text, /Canteen Queue/);
    assert.match((await app.call('/app.js')).headers.get('content-type'), /^text\/javascript/);
    assert.match((await app.call('/styles.css')).headers.get('content-type'), /^text\/css/);
  } finally {
    await app.close();
  }
});

test('routeName groups token addresses for /metrics', () => {
  assert.equal(routeName('/api/tokens/T042'), '/api/tokens/:token');
  assert.equal(routeName('/api/queue'), '/api/queue');
  assert.equal(routeName('/wp-admin'), 'other');
});

test('sameKey accepts only the exact key, whatever the length', () => {
  assert.equal(sameKey(KEY, KEY), true);
  assert.equal(sameKey('short', KEY), false);
  assert.equal(sameKey('', KEY), false);
});

test('checkConfig accepts good settings and names each bad one', () => {
  assert.deepEqual(checkConfig(loadConfig({})), []);
  assert.deepEqual(checkConfig(loadConfig({ PORT: '8080', STAFF_KEY: KEY, NODE_ENV: 'production', APP_VERSION: 'a1b2c3d' })), []);
  const problems = checkConfig(loadConfig({ PORT: 'abc', AVG_SERVICE_SECONDS: '5', LOG_LEVEL: 'loud', STAFF_KEY: 'short', APP_VERSION: 'v 1' }));
  assert.equal(problems.length, 5, problems.join(' | '));
  assert.deepEqual(checkConfig(loadConfig({ NODE_ENV: 'production' })), ['STAFF_KEY is not set (needed in production so staff can call tokens)']);
});

test('describeConfig never shows the staff key', () => {
  const shown = JSON.stringify(describeConfig(loadConfig({ STAFF_KEY: KEY })));
  assert.ok(!shown.includes(KEY));
  assert.match(shown, /set \(hidden\)/);
});

test('redact hides secret settings and passwords inside addresses, but not token numbers', () => {
  const out = redact({ staffKey: KEY, note: 'postgres://canteen:s3cret@db:5432/canteen', token: 'T042' });
  assert.equal(out.staffKey, '[hidden]');
  assert.equal(out.note, 'postgres://canteen:***@db:5432/canteen');
  assert.equal(out.token, 'T042');
});

test('checkConfig wants a Postgres address in DATABASE_URL, and describeConfig hides it', () => {
  assert.deepEqual(checkConfig(loadConfig({ DATABASE_URL: 'postgresql://canteen:pw@db:5432/canteen' })), []);
  assert.deepEqual(checkConfig(loadConfig({ DATABASE_URL: 'mysql://canteen:pw@db/canteen' })),
    ['DATABASE_URL must start with postgres:// or postgresql://']);
  const shown = JSON.stringify(describeConfig(loadConfig({ DATABASE_URL: 'postgres://canteen:s3cret@db:5432/canteen' })));
  assert.ok(!shown.includes('s3cret'));
  assert.match(shown, /"database":"set \(hidden\)"/);
});
