// server.mjs: starts Canteen Queue. Settings come from config.mjs, the routes from app.mjs.
import http from 'node:http';
import { loadConfig, checkConfig, describeConfig } from './config.mjs';
import { createApp } from './app.mjs';
import { memoryStore } from './store-memory.mjs';
import { makeLogger } from './log.mjs';

const config = loadConfig();
const log = makeLogger(config.logLevel);
const problems = checkConfig(config);
if (problems.length) {
  for (const problem of problems) log('error', 'bad setting', { problem });
  log('error', 'not starting: fix the settings above (they are environment variables)');
  process.exit(1);
}

// With DATABASE_URL the tokens go to Postgres; without it, to memory. A database that is still starting (usual with
// Docker Compose) gets five tries, two seconds apart.
async function openStore() {
  if (!config.databaseUrl) return memoryStore();
  const { postgresStore } = await import('./store-postgres.mjs');
  const pg = await postgresStore(config.databaseUrl);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await pg.init();
      return pg;
    } catch (err) {
      log('warn', 'the database is not answering yet', { attempt, error: err.message });
      if (attempt >= 5) {
        await pg.close().catch(() => {});
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

let store;
try {
  store = await openStore();
} catch {
  log('error', 'not starting: cannot reach the database. Check DATABASE_URL and that the database is running.');
  process.exit(1);
}

const server = http.createServer(createApp({ store, config, log }));
server.on('error', (err) => {
  const message = err.code === 'EADDRINUSE' ? `port ${config.port} is already in use: stop the other program or set PORT` : 'the server could not start';
  log('error', message, { error: err.message });
  process.exit(1);
});
server.listen(config.port, config.host, () => {
  const shown = config.host === '0.0.0.0' ? 'localhost' : config.host;
  log('info', 'started', { ...describeConfig(config), store: store.kind, url: `http://${shown}:${config.port}/` });
});

// Containers and hosts stop the app with SIGTERM: finish the requests in progress, close the store, then exit.
let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  log('info', 'stopping', { signal });
  server.close(async () => {
    await store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
