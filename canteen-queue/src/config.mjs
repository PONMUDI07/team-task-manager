// config.mjs: every setting comes from an environment variable, so the same code runs on your laptop, in CI, in a
// container and on the host. Secrets (the staff key and the database address) are set where the app runs, never written in the code.

const LEVELS = ['debug', 'info', 'warn', 'error'];

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT || 8080),
    // Hosts set PORT and need the app to listen on every network address; on your own computer it stays private.
    host: env.HOST || (env.PORT ? '0.0.0.0' : '127.0.0.1'),
    production: env.NODE_ENV === 'production',
    version: String(env.APP_VERSION || 'dev').trim(),
    staffKey: env.STAFF_KEY || '',
    averageSeconds: Number(env.AVG_SERVICE_SECONDS || 90),
    logLevel: String(env.LOG_LEVEL || 'info').trim().toLowerCase(),
    databaseUrl: String(env.DATABASE_URL || '').trim(),
    forceUnhealthy: env.FORCE_UNHEALTHY === '1',
  };
}

// Returns a list of problems (empty when all is well). The server refuses to start while the list is not empty.
// Messages name the setting but never show a secret's value.
export function checkConfig(c) {
  const problems = [];
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) problems.push('PORT must be a whole number from 1 to 65535');
  if (!Number.isInteger(c.averageSeconds) || c.averageSeconds < 10 || c.averageSeconds > 1800) {
    problems.push('AVG_SERVICE_SECONDS must be a whole number from 10 to 1800');
  }
  if (!LEVELS.includes(c.logLevel)) problems.push(`LOG_LEVEL must be one of: ${LEVELS.join(', ')}`);
  if (!/^[\w.-]{1,64}$/.test(c.version)) problems.push('APP_VERSION may use only letters, digits, dots, dashes and underscores (up to 64)');
  if (c.staffKey && c.staffKey.length < 12) problems.push('STAFF_KEY must be at least 12 characters');
  if (c.production && !c.staffKey) problems.push('STAFF_KEY is not set (needed in production so staff can call tokens)');
  if (c.databaseUrl && !/^postgres(ql)?:\/\//i.test(c.databaseUrl)) problems.push('DATABASE_URL must start with postgres:// or postgresql://');
  return problems;
}

// What the server prints when it starts: every setting, with the secrets hidden.
export function describeConfig(c) {
  return {
    port: c.port,
    host: c.host,
    production: c.production,
    version: c.version,
    averageSeconds: c.averageSeconds,
    logLevel: c.logLevel,
    staffKey: c.staffKey ? 'set (hidden)' : 'not set: nobody can call the next token',
    database: c.databaseUrl ? 'set (hidden)' : 'not set: tokens are kept in memory and lost on restart',
    forceUnhealthy: c.forceUnhealthy,
  };
}
