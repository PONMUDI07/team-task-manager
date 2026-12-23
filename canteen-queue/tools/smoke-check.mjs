#!/usr/bin/env node
// smoke-check.mjs: proves a running Canteen Queue works, from the outside, the way a user would see it.
//   node tools/smoke-check.mjs http://localhost:8080                   read-only checks (safe on production)
//   node tools/smoke-check.mjs https://your-staging.example --write     also takes a real token (staging and local only)
// Options:
//   --expect-version <commit>   wait until /healthz reports this version (a full or a short commit id)
//   --expect-store postgres     fail unless /readyz says the tokens are kept in Postgres
//   --wait <seconds>            how long to keep trying while the app starts or wakes up (default 60)
//   --remember <file>           with --write: save the token taken, to look for it after a restart
//   --check-remembered <file>   check that the saved token is still there (proves the data survived)
// Exit code 0 = all good, 1 = something failed (roll back), 2 = wrong usage.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const USAGE = 'Usage: node tools/smoke-check.mjs <address> [--write] [--expect-version <commit>] [--expect-store postgres] '
  + '[--wait <seconds>] [--remember <file> | --check-remembered <file>]';
const VALUE_OPTIONS = new Set(['--expect-version', '--expect-store', '--wait', '--remember', '--check-remembered']);
const opts = {};
let base = '';
let write = false;
function usage(message) {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
}
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const a = args[i];
  if (a === '--write') write = true;
  else if (VALUE_OPTIONS.has(a)) {
    if (args[i + 1] === undefined) usage(`${a} needs a value.`);
    opts[a] = args[i + 1];
    i += 1;
  } else if (/^https?:\/\//i.test(a)) base = a.replace(/\/+$/, '');
  else usage(`Not understood: ${a}`);
}
if (!base) usage('Give the address of the app, starting with http:// or https://');
const expect = opts['--expect-version'] || '';
const expectStore = opts['--expect-store'] || '';
const waitSeconds = Number(opts['--wait'] ?? 60);
if (!Number.isFinite(waitSeconds) || waitSeconds < 0) usage('--wait needs a number of seconds.');
if (opts['--remember'] && !write) usage('--remember needs --write (it saves the token that --write takes).');

let failed = false;
const line = (ok, step, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}: ${detail}`);
  return Boolean(ok);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(path, init = {}) {
  const t0 = performance.now();
  const res = await fetch(base + path, { ...init, headers: { 'X-Request-Id': `smoke-${Date.now()}`, ...(init.headers || {}) }, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // not JSON (the page, or an error page from the host)
  }
  return { status: res.status, json, text, ms: Math.round(performance.now() - t0) };
}

const sameVersion = (live) => !expect || live === expect || (live.length >= 7 && expect.startsWith(live)) || (expect.length >= 7 && live.startsWith(expect));

async function waitForLive() {
  const until = Date.now() + waitSeconds * 1000;
  let tries = 0;
  let last;
  for (;;) {
    tries += 1;
    try {
      const r = await call('/healthz');
      const version = String(r.json?.version ?? '');
      if (r.status === 200 && sameVersion(version)) {
        return line(true, 'Health', `version ${version}, ${r.ms} ms${tries > 1 ? ` (after ${tries} tries)` : ''}`);
      }
      last = r.status === 200 ? `running version ${version}, waiting for ${expect}` : `status ${r.status}`;
    } catch (err) {
      last = err.cause?.code || err.name;
    }
    if (Date.now() >= until) break;
    console.log(`wait  Health: ${last}`);
    await sleep(Math.min(5000, Math.max(250, until - Date.now())));
  }
  return line(false, 'Health', expect ? `version ${expect} did not appear within ${waitSeconds} s (last: ${last})`
    : `/healthz did not answer 200 within ${waitSeconds} s (last: ${last})`);
}

async function main() {
  console.log(`Smoke check of ${base}${expect ? `, expecting version ${expect}` : ''}${write ? ' (with --write)' : ' (read-only)'}`);
  if (!(await waitForLive())) return;
  const ready = await call('/readyz');
  const store = ready.json?.store;
  line(ready.status === 200, 'Ready', ready.status === 200 ? `store: ${store}, ${ready.ms} ms` : `${ready.status} ${ready.json?.reason || ready.text.slice(0, 120)}`);
  if (expectStore) {
    line(store === expectStore, 'Store', store === expectStore ? `tokens are kept in ${store}` : `expected ${expectStore}, the app says ${store}: is DATABASE_URL set?`);
  }
  const queue = await call('/api/queue');
  line(queue.status === 200 && typeof queue.json?.waitingCount === 'number', 'Queue', queue.status === 200
    ? `${queue.json?.waitingCount} waiting, now serving ${queue.json?.nowServing || 'nobody yet'}, ${queue.ms} ms` : `${queue.status} ${queue.text.slice(0, 120)}`);
  const page = await call('/', { headers: { Accept: 'text/html' } });
  line(page.status === 200 && /<html/i.test(page.text), 'Page', `${page.status}, ${page.ms} ms`);
  const metrics = await call('/metrics');
  line(metrics.status === 200 && /canteen_app_info/.test(metrics.text), 'Metrics', `${metrics.status}, ${metrics.ms} ms`);
  if (write) {
    const made = await call('/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const token = made.json?.token || '';
    if (line(made.status === 201 && /^T\d{3,}$/.test(token), 'Take a token', made.status === 201 ? `${token}, ${made.ms} ms` : `${made.status} ${made.text.slice(0, 120)}`)) {
      const again = await call(`/api/tokens/${token}`);
      line(again.status === 200 && again.json?.token === token, 'Follow the token', `${again.status}, ${again.json?.ahead ?? '?'} ahead, ${again.ms} ms`);
      if (opts['--remember']) {
        writeFileSync(opts['--remember'], `${JSON.stringify({ base, token, day: queue.json?.day, savedAt: new Date().toISOString() }, null, 2)}\n`);
        console.log(`note  Saved ${token} in ${opts['--remember']}. Restart the app, then run with --check-remembered ${opts['--remember']}`);
      }
    }
  }
  if (opts['--check-remembered']) {
    const file = opts['--check-remembered'];
    if (!existsSync(file)) line(false, 'Remembered token', `${file} does not exist: run with --write --remember ${file} first`);
    else {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (saved.day && queue.json?.day && saved.day !== queue.json.day) {
        line(false, 'Remembered token', `${saved.token} was taken on ${saved.day}; numbering started again on ${queue.json.day}. Take a new one.`);
      } else {
        const r = await call(`/api/tokens/${saved.token}`);
        line(r.status === 200, 'Remembered token', r.status === 200 ? `${saved.token} is still there after the restart (${r.json?.status})`
          : `${saved.token} is gone (${r.status}): the tokens did not survive the restart`);
      }
    }
  }
}

main()
  .catch((err) => line(false, 'Smoke check', err.cause?.code || err.message))
  .finally(() => {
    console.log(failed ? '\nSmoke check FAILED. Follow "Roll back" in your runbook.' : '\nSmoke check passed.');
    process.exitCode = failed ? 1 : 0;
  });
