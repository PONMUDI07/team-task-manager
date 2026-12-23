// app.mjs: the HTTP routes, with no framework, so every step is visible.
//   GET  /                  the page                  GET  /api/queue          today's queue
//   POST /api/tokens        take a token              GET  /api/tokens/T042    follow one token
//   POST /api/queue/next    staff call the next token (needs the X-Staff-Key header)
//   GET  /healthz           "the app is running"      (for the host's health check)
//   GET  /readyz            "the app can do its job"  (for the uptime monitor)
//   GET  /metrics           counters in the Prometheus text format
// HEAD works wherever GET does, because some uptime monitors send HEAD.
import { readFile } from 'node:fs/promises';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { formatToken, estimateWait, parseToken, istDay } from './queue.mjs';
import { createMetrics } from './metrics.mjs';

const PUBLIC = new URL('../public/', import.meta.url);
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8', 'no-cache'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8', 'public, max-age=300'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8', 'public, max-age=300'],
};
const ROUTES = new Set(['/healthz', '/readyz', '/metrics', '/api/queue', '/api/queue/next', '/api/tokens']);
const ROUTINE = new Set(['/healthz', '/readyz', '/metrics']);
const MAX_BODY = 1024;
const TIMEOUT = Symbol('timeout');

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Reads a JSON body of up to 1 KB. Over the limit it answers 413 at once but keeps reading (and dropping) the upload:
// destroying the request would also cut the connection before the answer arrives.
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        settled = true;
        reject(new HttpError(413, 'too-large', 'The request body is larger than 1 KB.'));
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'bad-json', 'The request body is not valid JSON.'));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

// sameKey compares the staff key in constant time: both sides are hashed to 32 bytes first, so neither the length
// nor the first wrong character can be timed from outside.
export function sameKey(given, expected) {
  const a = createHash('sha256').update(String(given)).digest();
  const b = createHash('sha256').update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

// routeName('/api/tokens/T042') is '/api/tokens/:token', so /metrics keeps one line per route, not one per token.
export function routeName(pathname) {
  if (STATIC[pathname] || ROUTES.has(pathname)) return pathname;
  if (/^\/api\/tokens\/[^/]+$/.test(pathname)) return '/api/tokens/:token';
  return 'other';
}

// readiness: can the app do its job right now? The uptime monitor watches /readyz, so this decides when you get an alert.
export async function readiness(store, config, timeoutMs = 2000) {
  if (config.forceUnhealthy) return { status: 503, body: { status: 'unhealthy', reason: 'FORCE_UNHEALTHY is on (alert drill)' } };
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
  });
  try {
    const result = await Promise.race([store.ping(), late]);
    if (result === TIMEOUT) {
      return { status: 503, body: { status: 'unhealthy', reason: `the ${store.kind} store did not answer within ${timeoutMs / 1000} s` } };
    }
    return { status: 200, body: { status: 'ready', store: store.kind } };
  } catch {
    // Never pass the error text on: database errors can name the host or the user.
    return { status: 503, body: { status: 'unhealthy', reason: `the ${store.kind} store check failed` } };
  } finally {
    clearTimeout(timer);
  }
}

export function createApp({ store, config, log = () => {}, now = () => new Date() }) {
  const metrics = createMetrics(config.version);
  const started = Date.now();
  const files = new Map();

  async function page(pathname) {
    const [name, type, cache] = STATIC[pathname];
    if (!files.has(name)) files.set(name, await readFile(new URL(name, PUBLIC)));
    return { status: 200, type, cache, body: files.get(name) };
  }

  async function tokenView(day, token) {
    const called = Boolean(token.calledAt);
    const ahead = called ? 0 : await store.countAhead(day, token.number);
    return {
      token: formatToken(token.number),
      status: called ? 'called' : 'waiting',
      ahead,
      waitMinutes: called ? 0 : estimateWait(ahead, config.averageSeconds),
      issuedAt: token.issuedAt,
      calledAt: token.calledAt,
    };
  }

  async function route(req, method, pathname) {
    const day = istDay(now());
    if (method === 'GET' && pathname === '/healthz') {
      return { status: 200, json: { status: 'ok', version: config.version, uptimeSeconds: Math.round((Date.now() - started) / 1000) } };
    }
    if (method === 'GET' && pathname === '/readyz') {
      const r = await readiness(store, config);
      return { status: r.status, json: r.body };
    }
    if (method === 'GET' && pathname === '/metrics') {
      const { waitingCount } = await store.summary(day);
      return { status: 200, type: 'text/plain; version=0.0.4; charset=utf-8', cache: 'no-store', body: metrics.render(waitingCount) };
    }
    if (method === 'GET' && STATIC[pathname]) return page(pathname);
    if (pathname === '/api/queue') {
      if (method !== 'GET') throw new HttpError(405, 'method-not-allowed', 'Use GET here.');
      const s = await store.summary(day);
      return {
        status: 200,
        json: {
          day,
          nowServing: s.nowServing ? formatToken(s.nowServing) : null,
          waitingCount: s.waitingCount,
          waiting: s.waiting.map((n) => formatToken(n)),
          issued: s.issued,
          averageSeconds: config.averageSeconds,
          nextWaitMinutes: estimateWait(s.waitingCount, config.averageSeconds),
        },
      };
    }
    if (pathname === '/api/tokens') {
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed', 'Use POST here to take a token.');
      await readJson(req);
      const token = await store.issue(day);
      metrics.tokenIssued();
      return { status: 201, json: await tokenView(day, token) };
    }
    const one = /^\/api\/tokens\/([^/]+)$/.exec(pathname);
    if (one) {
      if (method !== 'GET') throw new HttpError(405, 'method-not-allowed', 'Use GET here.');
      const number = parseToken(one[1]);
      if (!number) throw new HttpError(400, 'bad-token', 'A token looks like T042.');
      const token = await store.find(day, number);
      if (!token) throw new HttpError(404, 'not-found', `There is no token ${formatToken(number)} today.`);
      return { status: 200, json: await tokenView(day, token) };
    }
    if (pathname === '/api/queue/next') {
      if (method !== 'POST') throw new HttpError(405, 'method-not-allowed', 'Use POST here.');
      if (!config.staffKey) throw new HttpError(403, 'staff-key-not-set', 'Calling tokens is switched off: STAFF_KEY is not set on the server.');
      if (!sameKey(req.headers['x-staff-key'] || '', config.staffKey)) throw new HttpError(401, 'wrong-staff-key', 'That staff key is not right.');
      const token = await store.callNext(day);
      if (!token) throw new HttpError(404, 'queue-empty', 'Nobody is waiting.');
      metrics.tokenCalled();
      const { waitingCount } = await store.summary(day);
      return { status: 200, json: { called: formatToken(token.number), waitingCount } };
    }
    if (ROUTES.has(pathname) || STATIC[pathname]) throw new HttpError(405, 'method-not-allowed', 'That method is not used here.');
    throw new HttpError(404, 'not-found', 'There is nothing at this address.');
  }

  return async function handler(req, res) {
    const t0 = performance.now();
    const given = String(req.headers['x-request-id'] || '');
    const requestId = /^[\w-]{8,64}$/.test(given) ? given : randomUUID();
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const { pathname } = new URL(req.url, 'http://app.local');
    let out;
    try {
      out = await route(req, method, pathname);
    } catch (err) {
      if (err instanceof HttpError) out = { status: err.status, json: { error: err.code, message: err.message } };
      else {
        log('error', 'unhandled error', { requestId, method: req.method, path: pathname, error: err.message, stack: err.stack });
        out = { status: 500, json: { error: 'server-error', message: 'Something went wrong. Quote this id if you report it.', requestId } };
      }
    }
    const headers = { 'X-Request-Id': requestId, 'X-Content-Type-Options': 'nosniff' };
    if (out.json) Object.assign(headers, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    else Object.assign(headers, { 'Content-Type': out.type, 'Cache-Control': out.cache });
    res.writeHead(out.status, headers);
    res.end(out.json ? JSON.stringify(out.json) : out.body);
    const seconds = (performance.now() - t0) / 1000;
    metrics.request(req.method, routeName(pathname), out.status, seconds);
    const quiet = out.status === 200 && ROUTINE.has(pathname);
    log(out.status >= 500 ? 'error' : quiet ? 'debug' : 'info', 'request',
      { requestId, method: req.method, path: pathname, status: out.status, ms: Math.round(seconds * 1000) });
  };
}
