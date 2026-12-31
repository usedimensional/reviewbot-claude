// Runs the real start.sh against a stand-in AI.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'reviewbot-'));
const normal = (res) => res.end(JSON.stringify({ text: 'Looks good' }));
let answer = normal;
let app, base, ai, port, lastPrompt;
let dropNext = false;

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function start() {
  app = spawn(join(import.meta.dirname, '../start.sh'), {
    env: {
      ...process.env,
      PORT: port,
      DATA_DIR: dir,
      AI_TIMEOUT_MS: '800',
      MAX_ACTIVE_REVIEWS: '30',
      AI_URL: `http://127.0.0.1:${ai.address().port}/`,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await once(app.stdout, 'data');
}

async function stop() {
  const exited = once(app, 'exit');
  app.kill('SIGTERM');
  assert.equal((await exited)[0], 0);
}

before(async () => {
  ai = createServer((req, res) => {
    if (dropNext) {
      dropNext = false;
      req.socket.destroy();
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      lastPrompt = JSON.parse(body).prompt;
      answer(res);
    });
  });
  await listen(ai);
  const probe = createServer();
  port = await listen(probe);
  probe.close();
  base = `http://127.0.0.1:${port}`;
  await start();
});

after(async () => {
  await stop();
  ai.close();
  ai.closeAllConnections();
  rmSync(dir, { recursive: true });
});

const raw = (body) => fetch(`${base}/api/reviews`, { method: 'POST', body });
const post = (user, code) => raw(JSON.stringify({ user, code }));
const get = async (path) => (await fetch(base + path)).json();
const search = async (user, q) => {
  const { reviews } = await get(`/api/search?${new URLSearchParams({ user, q })}`);
  return reviews.map((r) => r.code);
};

test('creates, lists, fetches, and keeps reviews after a restart', async () => {
  const code = 'let a = "<b>é😀";\n';
  const res = await post('ann', code);
  assert.equal(res.status, 201);
  const first = await res.json();
  assert.deepEqual(Object.keys(first), ['id', 'user', 'code', 'review', 'created_at']);
  assert.equal(first.code, code);
  assert.ok(lastPrompt.includes(code));
  const second = await (await post('ann', 'two')).json();
  await post('bob', 'other');

  await stop();
  await start();
  assert.deepEqual(await get('/api/reviews?user=ann'), { reviews: [second, first] });
  assert.deepEqual(await get(`/api/reviews/${first.id}`), first);
  assert.equal((await fetch(`${base}/api/reviews/nope`)).status, 404);
  assert.deepEqual(await get("/api/reviews?user=' OR 1=1 --"), { reviews: [] });
});

test('search matches literal text in code or review, for one user', async () => {
  for (const code of ['100% sure', 'snake_case', 'back\\slash', 'plain']) await post('sam', code);
  await post('zed', '100% other');
  assert.deepEqual(await search('sam', '%'), ['100% sure']);
  assert.deepEqual(await search('sam', '_'), ['snake_case']);
  assert.deepEqual(await search('sam', '\\'), ['back\\slash']);
  assert.deepEqual(await search('sam', 'PLAIN'), ['plain']);
  assert.equal((await search('sam', 'looks good')).length, 4);
  assert.deepEqual(await search('sam', 'missing'), []);
});

test('rejects bad input', async () => {
  for (const body of ['{', 'null', '[]', '{"user":"x"}', '{"user":" ","code":"x"}', '{"user":"x","code":5}']) {
    assert.equal((await raw(body)).status, 400, body);
  }
  assert.equal((await post('x', 'a'.repeat(100_001))).status, 413);
  assert.equal((await post('x', 'a'.repeat(3_000_000))).status, 413);
  assert.equal((await fetch(`${base}/api/reviews`)).status, 400);
  assert.equal((await fetch(`${base}/api/search?user=x`)).status, 400);
  assert.equal((await fetch(`${base}/api/reviews`, { method: 'DELETE' })).status, 405);
});

test('AI failures give a clear error, save nothing, and do not break later reviews', async () => {
  const cases = [
    [502, (res) => { res.statusCode = 500; res.end('secret detail'); }],
    [502, (res) => res.end('not json')],
    [502, (res) => res.end('{"text":""}')],
    [504, () => {}],
  ];
  for (const [status, bad] of cases) {
    answer = bad;
    const res = await post('fay', 'x');
    assert.equal(res.status, status);
    assert.match((await res.json()).error, /^The AI .* try again\.$/);
  }
  answer = normal;
  assert.deepEqual(await get('/api/reviews?user=fay'), { reviews: [] });
  dropNext = true; // one dropped connection is retried
  assert.equal((await post('fay', 'x')).status, 201);
});

test('reviews run at the same time, up to a limit, and pages cover everything', async () => {
  answer = (res) => setTimeout(() => normal(res), 400);
  const started = Date.now();
  const posts = Array.from({ length: 35 }, (_, i) => post('pat', `n${i}`));
  const statuses = (await Promise.all(posts)).map((r) => r.status);
  answer = normal;
  assert.ok(Date.now() - started < 2000);
  assert.equal(statuses.filter((s) => s === 201).length, 30);
  assert.equal(statuses.filter((s) => s === 503).length, 5);

  const seen = new Set();
  let next = '';
  do {
    const page = await get(`/api/reviews?user=pat&limit=7&before=${next}`);
    page.reviews.forEach((r) => seen.add(r.id));
    next = page.next_before;
  } while (next);
  assert.equal(seen.size, 30);
});

test('stopping finishes a review already under way', async () => {
  answer = (res) => setTimeout(() => normal(res), 500);
  const pending = post('quinn', 'x');
  await new Promise((resolve) => setTimeout(resolve, 150));
  await stop();
  assert.equal((await pending).status, 201);
  answer = normal;
  await start();
  assert.equal((await get('/api/reviews?user=quinn')).reviews.length, 1);
});
