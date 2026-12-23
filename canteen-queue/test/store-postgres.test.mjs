// Tests for the Postgres store with a pretend database, so no real Postgres is needed. The pretend database
// understands only the exact statements the store sends, so these tests also catch a changed or broken SQL statement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postgresStore, SCHEMA } from '../src/store-postgres.mjs';

const DAY = '2026-12-07';
const flat = (sql) => sql.replace(/\s+/g, ' ').trim();
const SQL = {
  insert: flat(`INSERT INTO tokens (day, number) SELECT $1::date, COALESCE(MAX(number), 0) + 1 FROM tokens WHERE day = $1::date
    RETURNING number, issued_at, called_at`),
  find: 'SELECT number, issued_at, called_at FROM tokens WHERE day = $1::date AND number = $2',
  ahead: 'SELECT count(*) AS ahead FROM tokens WHERE day = $1::date AND called_at IS NULL AND number < $2',
  next: flat(`UPDATE tokens SET called_at = now() WHERE day = $1::date AND number = ( SELECT number FROM tokens
    WHERE day = $1::date AND called_at IS NULL ORDER BY number LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING number, issued_at, called_at`),
  totals: flat(`SELECT count(*) AS issued, count(called_at) AS called, max(number) FILTER (WHERE called_at IS NOT NULL)
    AS now_serving FROM tokens WHERE day = $1::date`),
  waiting: 'SELECT number FROM tokens WHERE day = $1::date AND called_at IS NULL ORDER BY number LIMIT 50',
};

// A pretend pg.Pool. Like the real one it returns INTEGER columns as numbers, counts (bigint) as text and times as Dates.
function pretendDatabase({ clashes = 0, down = false } = {}) {
  const rows = [];
  const sent = [];
  let clashesLeft = clashes;
  class Pool {
    constructor(options) {
      Pool.options = options;
    }
    on() {}
    async end() {
      Pool.ended = true;
    }
    async query(sql, params = []) {
      const q = flat(sql);
      sent.push({ sql: q, params });
      if (down) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
      const [day, number] = params;
      const today = rows.filter((r) => r.day === day);
      const out = (r) => ({ number: r.number, issued_at: r.issued_at, called_at: r.called_at });
      if (q === flat(SCHEMA) || q === 'SELECT 1') return { rows: [] };
      if (q === SQL.insert) {
        if (clashesLeft > 0) {
          clashesLeft -= 1;
          throw Object.assign(new Error('duplicate key value violates unique constraint "tokens_pkey"'), { code: '23505' });
        }
        const row = { day, number: today.reduce((m, r) => Math.max(m, r.number), 0) + 1, issued_at: new Date('2026-12-07T05:00:00Z'), called_at: null };
        rows.push(row);
        return { rows: [out(row)] };
      }
      if (q === SQL.find) return { rows: today.filter((r) => r.number === number).map(out) };
      if (q === SQL.ahead) return { rows: [{ ahead: String(today.filter((r) => !r.called_at && r.number < number).length) }] };
      if (q === SQL.next) {
        const row = today.filter((r) => !r.called_at).sort((a, b) => a.number - b.number)[0];
        if (!row) return { rows: [] };
        row.called_at = new Date('2026-12-07T05:10:00Z');
        return { rows: [out(row)] };
      }
      if (q === SQL.totals) {
        const called = today.filter((r) => r.called_at);
        const serving = called.length ? Math.max(...called.map((r) => r.number)) : null;
        return { rows: [{ issued: String(today.length), called: String(called.length), now_serving: serving }] };
      }
      if (q === SQL.waiting) return { rows: today.filter((r) => !r.called_at).sort((a, b) => a.number - b.number).map((r) => ({ number: r.number })) };
      throw new Error(`the pretend database does not understand: ${q}`);
    }
  }
  return { Pool, rows, sent };
}

test('init creates the tokens table, and the pool gets the address and sensible limits', async () => {
  const db = pretendDatabase();
  const store = await postgresStore('postgresql://canteen:pw@db:5432/canteen', { Pool: db.Pool });
  await store.init();
  assert.equal(db.sent[0].sql, flat(SCHEMA));
  assert.equal(db.Pool.options.connectionString, 'postgresql://canteen:pw@db:5432/canteen');
  assert.equal(db.Pool.options.max, 5);
  assert.ok(db.Pool.options.connectionTimeoutMillis > 0);
  assert.equal(store.kind, 'postgres');
});

test('issue numbers tokens from 1 and gives back numbers and ISO times', async () => {
  const db = pretendDatabase();
  const store = await postgresStore('postgres://x', { Pool: db.Pool });
  const first = await store.issue(DAY);
  const second = await store.issue(DAY);
  assert.deepEqual([first.number, second.number], [1, 2]);
  assert.equal(first.issuedAt, '2026-12-07T05:00:00.000Z');
  assert.equal(first.calledAt, null);
});

test('issue tries again after a clash with another insert, and gives up after five tries', async () => {
  const lucky = pretendDatabase({ clashes: 2 });
  const store = await postgresStore('postgres://x', { Pool: lucky.Pool });
  assert.equal((await store.issue(DAY)).number, 1);
  assert.equal(lucky.sent.length, 3);
  const unlucky = pretendDatabase({ clashes: 9 });
  const stuck = await postgresStore('postgres://x', { Pool: unlucky.Pool });
  await assert.rejects(stuck.issue(DAY), { code: '23505' });
  assert.equal(unlucky.sent.length, 5);
});

test('callNext calls tokens in order with FOR UPDATE SKIP LOCKED, and returns null when nobody waits', async () => {
  const db = pretendDatabase();
  const store = await postgresStore('postgres://x', { Pool: db.Pool });
  await store.issue(DAY);
  await store.issue(DAY);
  assert.equal((await store.callNext(DAY)).number, 1);
  assert.equal((await store.callNext(DAY)).calledAt, '2026-12-07T05:10:00.000Z');
  assert.equal(await store.callNext(DAY), null);
  assert.match(db.sent.at(-1).sql, /FOR UPDATE SKIP LOCKED/);
});

test('find, countAhead and summary turn database text into numbers', async () => {
  const db = pretendDatabase();
  const store = await postgresStore('postgres://x', { Pool: db.Pool });
  for (let i = 0; i < 3; i += 1) await store.issue(DAY);
  await store.callNext(DAY);
  assert.equal((await store.find(DAY, 3)).number, 3);
  assert.equal(await store.find(DAY, 9), null);
  assert.equal(await store.countAhead(DAY, 3), 1);
  assert.deepEqual(await store.summary(DAY), { issued: 3, called: 1, waitingCount: 2, waiting: [2, 3], nowServing: 1 });
});

test('every value travels as a parameter, never inside the SQL text', async () => {
  const db = pretendDatabase();
  const store = await postgresStore('postgres://x', { Pool: db.Pool });
  await store.issue(DAY);
  await store.find(DAY, 1);
  await store.countAhead(DAY, 1);
  await store.callNext(DAY);
  await store.summary(DAY);
  for (const { sql } of db.sent) assert.ok(!sql.includes(DAY), `the day was pasted into: ${sql}`);
});

test('ping works when the database answers and fails when it is down; close ends the pool', async () => {
  const up = pretendDatabase();
  const store = await postgresStore('postgres://x', { Pool: up.Pool });
  assert.equal(await store.ping(), true);
  await store.close();
  assert.equal(up.Pool.ended, true);
  const down = pretendDatabase({ down: true });
  const broken = await postgresStore('postgres://x', { Pool: down.Pool });
  await assert.rejects(broken.ping(), { code: 'ECONNREFUSED' });
});
