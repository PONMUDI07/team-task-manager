// The page: shows the queue, takes a token, follows it, and lets staff call the next one.
// Text goes in with textContent only, never innerHTML.
const $ = (id) => document.getElementById(id);
const SAVED = 'canteen-queue-token';

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  } catch {
    $('status').textContent = 'The server is not answering.';
    throw new Error('The server is not answering. Try again in a moment.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || `The server answered ${res.status}.`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// The same day as the server: India time.
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

function savedToken() {
  try {
    const item = JSON.parse(localStorage.getItem(SAVED) || 'null');
    return item && item.day === today() ? item.token : null;
  } catch {
    return null;
  }
}

function forget() {
  localStorage.removeItem(SAVED);
  $('my-token').textContent = 'You have no token yet.';
  $('my-wait').textContent = '';
}

function showMine(view) {
  $('my-token').textContent = view.token;
  if (view.status === 'called') $('my-wait').textContent = 'Your token has been called. Please go to the counter.';
  else if (view.ahead === 0) $('my-wait').textContent = 'You are next.';
  else $('my-wait').textContent = `${view.ahead} ahead of you, about ${view.waitMinutes} min.`;
}

async function refresh() {
  try {
    const q = await api('/api/queue');
    $('serving').textContent = q.nowServing || '-';
    $('waiting').textContent = String(q.waitingCount);
    $('next-wait').textContent = `${q.nextWaitMinutes} min`;
    $('error').textContent = '';
    const mine = savedToken();
    if (mine) {
      try {
        showMine(await api(`/api/tokens/${encodeURIComponent(mine)}`));
      } catch (err) {
        if (err.status === 404) forget();
      }
    }
  } catch (err) {
    $('error').textContent = `Could not load the queue. ${err.message}`;
  }
}

$('take').addEventListener('click', async () => {
  $('error').textContent = '';
  $('take').disabled = true;
  try {
    const view = await api('/api/tokens', { method: 'POST', body: '{}' });
    localStorage.setItem(SAVED, JSON.stringify({ day: today(), token: view.token }));
    showMine(view);
    await refresh();
  } catch (err) {
    $('error').textContent = err.message;
  } finally {
    $('take').disabled = false;
  }
});

$('call').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = $('call-result');
  result.textContent = '';
  try {
    const r = await api('/api/queue/next', {
      method: 'POST',
      body: '{}',
      headers: { 'Content-Type': 'application/json', 'X-Staff-Key': $('key').value },
    });
    result.textContent = `Called ${r.called}. ${r.waitingCount} still waiting.`;
    await refresh();
  } catch (err) {
    result.textContent = err.message;
  }
});

api('/healthz')
  .then((h) => {
    $('status').textContent = `Server OK, version ${String(h.version).slice(0, 12)}`;
  })
  .catch(() => {
    $('status').textContent = 'The server is not answering.';
  });
refresh();
setInterval(refresh, 10000);
