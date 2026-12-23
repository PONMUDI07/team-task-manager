// log.mjs: one JSON line per event, so a host's log search can filter on level, msg, status or requestId.
// Fields with secret-looking names are hidden, and a password inside an address is masked.

const ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_NAME = /pass(word)?|secret|api[-_]?key|staff[-_]?key|authorization|cookie|database[-_]?url|access[-_]?token/i;
const PASSWORD_IN_URL = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^\s@/]+)(@)/gi;

export function redact(value, name = '') {
  if (name && SECRET_NAME.test(name)) return value === undefined || value === null || value === '' ? value : '[hidden]';
  if (typeof value === 'string') return value.replace(PASSWORD_IN_URL, '$1***$3');
  if (Array.isArray(value)) return value.map((v) => redact(v));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  return value;
}

const print = (line, isError) => (isError ? console.error(line) : console.log(line));

// makeLogger('info') returns log(level, msg, fields). Lines below the chosen level are skipped.
export function makeLogger(level = 'info', write = print) {
  const min = ORDER[level] ?? ORDER.info;
  return function log(lvl, msg, fields = {}) {
    if ((ORDER[lvl] ?? ORDER.info) < min) return;
    write(JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...redact(fields) }), lvl === 'error');
  };
}
