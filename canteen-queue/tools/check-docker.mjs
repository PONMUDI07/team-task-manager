#!/usr/bin/env node
// check-docker.mjs: reads your Dockerfile, .dockerignore and compose file and points out what Task 3 still needs.
//   node tools/check-docker.mjs                               (in the repository root)
//   node tools/check-docker.mjs --dockerfile Dockerfile.first  (check another Dockerfile)
//   node tools/check-docker.mjs --md                          (a Markdown table for your write-up)
// It reads text only and never runs Docker, so "docker compose up" still has the final word.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const root = path.resolve(option('--dir', '.'));
const results = [];
const add = (status, check, detail) => results.push({ status, check, detail });
const read = (name) => {
  const p = path.join(root, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
};

// Joins continued lines (ending in a backslash), drops comments and blank lines, and splits into instructions.
function instructions(text) {
  const out = [];
  let buffer = '';
  let startLine = 0;
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    const t = line.trim();
    if (t === '' || t.startsWith('#')) return;
    if (!buffer) startLine = i + 1;
    if (t.endsWith('\\')) {
      buffer += `${t.slice(0, -1)} `;
      return;
    }
    buffer += t;
    const m = /^(\w+)\s*([\s\S]*)$/.exec(buffer);
    if (m) out.push({ op: m[1].toUpperCase(), arg: m[2].trim(), line: startLine });
    buffer = '';
  });
  return out;
}

const sourcesOf = (arg) => {
  if (arg.startsWith('[')) {
    try {
      return JSON.parse(arg).slice(0, -1);
    } catch {
      return [];
    }
  }
  return arg.split(/\s+/).filter((p) => !p.startsWith('--')).slice(0, -1);
};

function checkDockerfile(name, text) {
  const ins = instructions(text);
  const fromAt = ins.map((ins1, k) => (ins1.op === 'FROM' ? k : -1)).filter((k) => k >= 0);
  if (!fromAt.length) {
    add('FAIL', 'Base image', `${name} has no FROM line`);
    return;
  }
  const globalArgs = {};
  for (const i of ins.slice(0, fromAt[0])) {
    if (i.op !== 'ARG') continue;
    const [key, ...value] = i.arg.split('=');
    globalArgs[key.trim()] = value.join('=').trim().replace(/^["']|["']$/g, '');
  }
  const expand = (s) => s.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, a, b) => globalArgs[a || b] ?? all);
  const froms = fromAt.map((k) => {
    const parts = expand(ins[k].arg).split(/\s+/).filter((p) => !p.startsWith('--'));
    return { image: parts[0], alias: /^as$/i.test(parts[1] || '') ? parts[2] : null, k };
  });
  const aliases = new Set(froms.map((f) => f.alias).filter(Boolean));
  const imageOf = (image, seen = new Set()) => {
    const stage = froms.find((f) => f.alias === image);
    if (!stage || seen.has(image)) return image;
    seen.add(image);
    return imageOf(stage.image, seen);
  };
  const external = froms.filter((f) => !aliases.has(f.image) && f.image !== 'scratch');
  const unpinned = external.filter((f) => (!f.image.includes(':') && !f.image.includes('@')) || /:latest$/.test(f.image));
  if (unpinned.length) add('FAIL', 'Pinned base image', `pin a version instead of ${unpinned.map((f) => f.image).join(', ')} (for example node:26-alpine)`);
  else add('PASS', 'Pinned base image', [...new Set(external.map((f) => f.image))].join(', '));
  const finalImage = imageOf(froms.at(-1).image);
  if (/alpine|slim|distroless|chainguard|scratch/i.test(finalImage)) add('PASS', 'Small final image', finalImage);
  else add('WARN', 'Small final image', `${finalImage} is a full image (about 1 GB for node); use the -alpine or -slim variant`);
  add(froms.length >= 2 ? 'PASS' : 'FAIL', 'Multi-stage build', froms.length >= 2
    ? `${froms.length} stages: ${froms.map((f) => f.alias || f.image).join(' -> ')}` : 'one stage only: Task 3 step 4 asks for a multi-stage build');

  const finalStage = ins.slice(fromAt.at(-1) + 1);
  const user = finalStage.filter((i) => i.op === 'USER').map((i) => i.arg.split(':')[0]).at(-1);
  if (!user) add('FAIL', 'Not root', 'the final stage has no USER line, so the app runs as root: add USER node (the node images have that user)');
  else if (user === 'root' || user === '0') add('FAIL', 'Not root', `USER ${user} is root`);
  else add('PASS', 'Not root', `runs as ${user}`);

  const runs = ins.filter((i) => i.op === 'RUN');
  const installAt = ins.findIndex((i) => i.op === 'RUN' && /\bnpm\s+(ci|install|i)\b/.test(i.arg));
  if (runs.some((r) => /\bnpm\s+ci\b/.test(r.arg))) add('PASS', 'Exact installs', 'npm ci installs exactly what package-lock.json lists');
  else if (installAt >= 0) add('WARN', 'Exact installs', 'npm install can change versions: use npm ci (it needs package-lock.json)');
  else add('INFO', 'Exact installs', 'no npm install step found');
  const prodOnly = runs.some((r) => /\bnpm\s+(ci|install|i)\b[^&|;]*(--omit[= ]dev|--only[= ]prod|--production)/.test(r.arg))
    || ins.some((i, k) => i.op === 'ENV' && /NODE_ENV[= ]["']?production/.test(i.arg) && k < installAt);
  if (installAt >= 0) add(prodOnly ? 'PASS' : 'WARN', 'Production packages only', prodOnly ? 'dev tools (ESLint and the like) stay out of the image' : 'add --omit=dev to npm ci, so ESLint and other dev tools stay out of the image');

  if (installAt >= 0) {
    const early = ins.slice(0, installAt).filter((i) => (i.op === 'COPY' || i.op === 'ADD') && !/--from=/.test(i.arg));
    if (early.some((i) => sourcesOf(i.arg).includes('.'))) {
      add('WARN', 'Layer order', 'COPY . . comes before the install, so every code change reinstalls all packages: copy package.json and package-lock.json first');
    } else add('PASS', 'Layer order', 'the packages are installed before the code is copied, so code changes reuse the cached install');
  }
  if (ins.some((i) => (i.op === 'COPY' || i.op === 'ADD') && sourcesOf(i.arg).some((s) => /(^|\/)\.env(\.|$)/.test(s) && !s.endsWith('.example')))) {
    add('FAIL', 'No secrets in the image', 'a COPY puts a .env file into the image');
  }
  const secret = ins.find((i) => (i.op === 'ENV' || i.op === 'ARG') && /(PASS(WORD)?|SECRET|TOKEN|API_?KEY|STAFF_KEY|DATABASE_URL)\w*\s*[= ]\s*["']?[^\s"'$]+/i.test(i.arg));
  if (secret) add('FAIL', 'No secrets in the image', `line ${secret.line}: ${secret.op} sets a secret inside the image, where anyone who pulls it can read it; pass it when the container starts`);
  else add('PASS', 'No secrets in the image', 'no ENV or ARG sets a password, key or token');

  const cmd = ins.filter((i) => i.op === 'CMD' || i.op === 'ENTRYPOINT').at(-1);
  if (!cmd) add('FAIL', 'Start command', 'no CMD: add CMD ["node", "src/server.mjs"]');
  else if (!cmd.arg.startsWith('[')) add('WARN', 'Start command', `shell form (${cmd.arg}): node will not receive SIGTERM, so docker stop waits 10 s; use CMD ["node", "src/server.mjs"]`);
  else if (/"npm"/.test(cmd.arg)) add('WARN', 'Start command', 'npm in the middle may not pass SIGTERM on: start node directly, CMD ["node", "src/server.mjs"]');
  else add('PASS', 'Start command', `exec form: ${cmd.arg}`);
  const health = ins.find((i) => i.op === 'HEALTHCHECK');
  add(health && !/^NONE$/i.test(health.arg) ? 'PASS' : 'WARN', 'Health check', health ? 'HEALTHCHECK calls the app' : 'no HEALTHCHECK: add one that calls /healthz (or one in the compose file)');
}

const dockerfileName = option('--dockerfile', 'Dockerfile');
const dockerfile = read(dockerfileName);
if (dockerfile === null) add('FAIL', 'Dockerfile', `${dockerfileName} was not found in ${root}`);
else checkDockerfile(dockerfileName, dockerfile);

const ignore = read('.dockerignore');
if (ignore === null) add('FAIL', '.dockerignore', 'missing: node_modules, .git and .env are sent to the build, and COPY . . puts them in the image');
else {
  const entries = ignore.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const want = [['node_modules', /^(\*\*\/)?node_modules\/?$/], ['.git', /^\.git\/?$/], ['.env', /^\.env(\*|\.\*)?$/]];
  const missing = want.filter(([, re]) => !entries.some((l) => re.test(l))).map(([n]) => n);
  add(missing.length ? 'FAIL' : 'PASS', '.dockerignore', missing.length ? `add: ${missing.join(', ')}` : 'keeps node_modules, .git and .env out of the build');
}

const scripts = [];
for (const dir of ['.', 'docker', 'scripts']) {
  const full = path.join(root, dir);
  if (!existsSync(full)) continue;
  for (const f of readdirSync(full)) if (f.endsWith('.sh')) scripts.push(path.join(dir, f));
}
const crlf = scripts.filter((s) => readFileSync(path.join(root, s), 'utf8').includes('\r\n'));
if (crlf.length) {
  add('FAIL', 'Line endings', `${crlf.join(', ')} use Windows line endings (CRLF), which make Linux fail with "no such file or directory". `
    + 'Add "*.sh text eol=lf" to .gitattributes and save them with LF.');
}

// Splits the services: block of a compose file into one text block per service (enough for these checks).
function services(text) {
  const all = text.replace(/\r\n/g, '\n').split('\n').filter((l) => !/^\s*#/.test(l));
  const start = all.findIndex((l) => /^services:\s*$/.test(l));
  const out = {};
  if (start < 0) return out;
  let indent = null;
  let current = null;
  for (const l of all.slice(start + 1)) {
    if (/^\S/.test(l)) break;
    const key = /^(\s+)([\w.-]+):\s*$/.exec(l);
    if (key && (indent === null || key[1].length === indent)) {
      indent = key[1].length;
      current = key[2];
      out[current] = '';
      continue;
    }
    if (current) out[current] += `${l}\n`;
  }
  return out;
}

function checkCompose(name, text) {
  const svc = services(text);
  const names = Object.keys(svc);
  if (!names.length) {
    add('FAIL', 'Compose services', `${name} has no services: block`);
    return;
  }
  const db = names.find((n) => /^\s+image:\s*["']?(docker\.io\/)?(library\/)?postgres([:@\s"']|$)/m.test(svc[n]));
  const app = names.find((n) => /^\s+build:/m.test(svc[n]));
  add(app && db ? 'PASS' : 'FAIL', 'Compose services', `${names.join(', ')}${app ? '' : ' (no service builds the app: add build: .)'}${db ? '' : ' (no postgres service)'}`);
  if (db) {
    const block = svc[db];
    const image = (/^\s+image:\s*["']?([^\s"']+)/m.exec(block) || [])[1] || '';
    const major = Number((/postgres:(\d+)/.exec(image) || [])[1]) || 0;
    add(major ? 'PASS' : 'FAIL', 'Database image', major ? image : `pin a major version, for example postgres:18-alpine (now: ${image})`);
    const target = (/(?::|target:)\s*(\/var\/lib\/postgresql(?:\/data)?)\/?["']?\s*$/m.exec(block) || [])[1];
    if (!target) add('FAIL', 'Database volume', 'no volume for the data, so docker compose down deletes every token: mount a named volume');
    else if (major >= 18 && target === '/var/lib/postgresql/data') {
      add('FAIL', 'Database volume', `postgres ${major} keeps its data in /var/lib/postgresql (the image changed in version 18): mount the volume there`);
    } else if (major && major < 18 && target === '/var/lib/postgresql') {
      add('FAIL', 'Database volume', `postgres ${major} keeps its data in /var/lib/postgresql/data: mount the volume there, or the data is not kept`);
    } else add('PASS', 'Database volume', `${target}${major ? ` (right for postgres ${major})` : ''}`);
    const named = /-\s*["']?([\w-]+):\/var\/lib\/postgresql/.exec(block);
    if (named && !new RegExp(`^volumes:\\s*\\n(?:\\s+.*\\n)*?\\s+${named[1]}:`, 'm').test(text.replace(/\r\n/g, '\n'))) {
      add('FAIL', 'Named volume', `the volume ${named[1]} is used but not listed under the top-level volumes: key`);
    }
    add(/healthcheck:/.test(block) && /pg_isready/.test(block) ? 'PASS' : 'FAIL', 'Database health check',
      /pg_isready/.test(block) ? 'pg_isready tells compose when the database is ready' : 'add a healthcheck that runs pg_isready, so the app can wait for it');
    const pw = /POSTGRES_PASSWORD\s*[:=]\s*["']?([^\s"'#]+)/.exec(block);
    if (pw && !pw[1].startsWith('$')) add('WARN', 'Database password', 'POSTGRES_PASSWORD is typed into the compose file: put it in .env and write ${POSTGRES_PASSWORD}');
    else if (!pw && !/env_file:/.test(block)) add('FAIL', 'Database password', 'the postgres image does not start without POSTGRES_PASSWORD');
    else add('PASS', 'Database password', 'comes from .env, not from the compose file');
    const published = /^\s*-\s*["']?(?:([\d.]+|localhost):)?\d+:5432\b/m.exec(block);
    if (published && !['127.0.0.1', 'localhost'].includes(published[1])) {
      add('WARN', 'Database port', '5432 is published on every network address: remove ports from db, or write "127.0.0.1:5432:5432"');
    }
  }
  if (app) {
    const block = svc[app];
    if (db) {
      const waits = /depends_on:[\s\S]*condition:\s*service_healthy/.test(block);
      add(waits ? 'PASS' : 'FAIL', 'Start order', waits ? `${app} waits until ${db} is healthy` : `add depends_on: ${db}: condition: service_healthy, so the app does not start before the database`);
      const url = (/DATABASE_URL\s*[:=]\s*(.+)$/m.exec(block) || [])[1]?.trim().replace(/^["']|["']$/g, '');
      if (!url && !/env_file:/.test(block)) add('FAIL', 'Database address', 'the app has no DATABASE_URL, so it keeps tokens in memory');
      else if (url && /:\/\/[^:@/]+:[^@${}]+@/.test(url)) add('WARN', 'Database address', 'DATABASE_URL has the password typed in: build it from ${POSTGRES_PASSWORD}');
      else if (url && !url.includes(`@${db}:`) && !url.includes(`@${db}/`)) add('WARN', 'Database address', `inside compose the database is reached by its service name: @${db}:5432`);
      else add('PASS', 'Database address', url ? `reaches the database at ${db}` : 'from env_file');
    }
    add(/^\s+ports:/m.test(block) ? 'PASS' : 'WARN', 'App port', /^\s+ports:/m.test(block) ? 'published, so the browser can reach it' : 'add ports: - "8080:8080"');
    add(/restart:\s*["']?(unless-stopped|always|on-failure)/.test(block) ? 'PASS' : 'INFO', 'Restart policy',
      /restart:/.test(block) ? 'set' : 'restart: unless-stopped brings the app back after a crash');
  }
}

const composeName = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'].find((n) => existsSync(path.join(root, n)));
if (!composeName) add('FAIL', 'Compose file', 'no compose.yaml (or docker-compose.yml) in the repository root');
else checkCompose(composeName, read(composeName));

if (args.includes('--md')) {
  console.log('| Check | Result | Detail |\n|---|---|---|');
  for (const r of results) console.log(`| ${r.check} | ${r.status} | ${r.detail.replace(/\|/g, '\\|')} |`);
} else {
  for (const r of results) console.log(`${r.status.padEnd(5)} ${r.check}: ${r.detail}`);
}
const fails = results.filter((r) => r.status === 'FAIL').length;
const warns = results.filter((r) => r.status === 'WARN').length;
console.log(`\n${fails} FAIL, ${warns} WARN. ${fails ? 'Fix the FAIL lines, then build and run again.' : 'Now prove it: docker compose up --build, then tools/smoke-check.mjs.'}`);
process.exitCode = fails ? 1 : 0;
