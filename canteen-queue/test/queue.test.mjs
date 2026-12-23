// Tests for the queue rules and the memory store. Run them with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatToken, estimateWait, parseToken, istDay } from '../src/queue.mjs';
import { memoryStore } from '../src/store-memory.mjs';

test('formatToken pads numbers to three digits', () => {
  assert.equal(formatToken(7), 'T007');
  assert.equal(formatToken(42), 'T042');
  assert.equal(formatToken(100), 'T100');
});

test('formatToken keeps every digit of big numbers', () => {
  assert.equal(formatToken(1234), 'T1234');
});

test('formatToken refuses numbers that cannot be tokens', () => {
  for (const bad of [0, -3, 2.5, '7', NaN, null]) {
    assert.throws(() => formatToken(bad), RangeError, `formatToken(${String(bad)}) should throw a RangeError`);
  }
});

test('estimateWait is 0 minutes when nobody is ahead', () => {
  assert.equal(estimateWait(0, 90), 0);
});

test('estimateWait rounds part minutes up', () => {
  assert.equal(estimateWait(3, 90), 5);
  assert.equal(estimateWait(1, 61), 2);
});

test('estimateWait gives exact minutes when they divide evenly', () => {
  assert.equal(estimateWait(2, 30), 1);
  assert.equal(estimateWait(4, 90), 6);
});

test('estimateWait refuses impossible values', () => {
  for (const [ahead, seconds] of [[-1, 90], [1.5, 90], ['2', 90], [2, 0], [2, -30], [2, '90']]) {
    assert.throws(() => estimateWait(ahead, seconds), RangeError, `estimateWait(${ahead}, ${seconds}) should throw a RangeError`);
  }
});

test('parseToken reads token text in either case', () => {
  assert.equal(parseToken('T042'), 42);
  assert.equal(parseToken('t7'), 7);
  assert.equal(parseToken('T000'), null);
  assert.equal(parseToken('42'), null);
  assert.equal(parseToken('T42x'), null);
});

test('istDay changes at midnight in India, not midnight UTC', () => {
  assert.equal(istDay(new Date('2026-12-07T18:29:59Z')), '2026-12-07');
  assert.equal(istDay(new Date('2026-12-07T18:30:00Z')), '2026-12-08');
});

test('the memory store numbers tokens from 1 each day', async () => {
  const store = memoryStore();
  assert.equal((await store.issue('2026-12-07')).number, 1);
  assert.equal((await store.issue('2026-12-07')).number, 2);
  assert.equal((await store.issue('2026-12-08')).number, 1);
});

test('the memory store calls tokens in order and says when nobody is waiting', async () => {
  const store = memoryStore();
  const day = '2026-12-07';
  await store.issue(day);
  await store.issue(day);
  assert.equal((await store.callNext(day)).number, 1);
  assert.equal(await store.countAhead(day, 2), 0);
  assert.equal((await store.callNext(day)).number, 2);
  assert.equal(await store.callNext(day), null);
  const s = await store.summary(day);
  assert.deepEqual([s.issued, s.called, s.waitingCount, s.nowServing], [2, 2, 0, 2]);
});
