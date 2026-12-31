import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from './store.js';
import { AiError, reviewCode } from './ai.js';

const MAX_USER = 100;
const MAX_CODE = 100_000;
const MAX_QUERY = 200;
const MAX_BODY = 1_000_000; // bytes; leaves room for JSON escaping of MAX_CODE characters
const MAX_PAGE = 100;

function fail(message) {
  console.error(`Reviewbot cannot start: ${message}`);
  process.exit(1);
}

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1) fail(`${name} must be a positive whole number.`);
  return value;
}

const PORT = Number(process.env.PORT);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  fail('set PORT to a port number, e.g. PORT=3000.');
}
const AI_URL = process.env.AI_URL;
if (!URL.canParse(AI_URL) || !/^https?:$/.test(new URL(AI_URL).protocol)) {
  fail('set AI_URL to the http(s) address of the AI.');
}
const AI_TIMEOUT_MS = numberFromEnv('AI_TIMEOUT_MS', 30_000);
const MAX_ACTIVE_REVIEWS = numberFromEnv('MAX_ACTIVE_REVIEWS', 200);

const store = openStore(process.env.DATA_DIR || join(import.meta.dirname, 'data'));

const asset = (name, type) => ({
  type: `${type}; charset=utf-8`,
  body: readFileSync(join(import.meta.dirname, 'public', name)),
});
const ASSETS = {
  '/': asset('index.html', 'text/html'),
  '/app.js': asset('app.js', 'text/javascript'),
  '/style.css': asset('style.css', 'text/css'),
};

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function sendJson(res, status, data, headers = {}) {
  if (res.destroyed) return; // the client has gone
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) {
        chunks.push(chunk);
        return;
      }
      chunks.length = 0; // keep draining without storing, so the client can read our answer
      reject(new HttpError(413, 'That is too much code for one review.', { connection: 'close' }));
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => reject(new HttpError(400, 'The request was cut off.')));
  });
}

function cleanUser(value) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'A user name is required.');
  const user = value.trim().toWellFormed().normalize('NFC');
  if (user.length > MAX_USER) {
    throw new HttpError(400, `User names can be at most ${MAX_USER} characters.`);
  }
  if (/\p{Cc}/u.test(user)) throw new HttpError(400, 'User names cannot contain control characters.');
  return user;
}

function cleanCode(value) {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'Some code is required.');
  if (value.length > MAX_CODE) {
    throw new HttpError(413, `Code can be at most ${MAX_CODE.toLocaleString('en')} characters.`);
  }
  if (value.includes('\0')) throw new HttpError(400, 'That looks like a binary file, not code.');
  return value.toWellFormed();
}

let activeReviews = 0;

async function createReview(req, res) {
  const body = await readBody(req);
  let input;
  try {
    input = JSON.parse(body);
  } catch {
    throw new HttpError(400, 'The request body must be valid JSON.');
  }
  const user = cleanUser(input?.user);
  const code = cleanCode(input?.code);

  if (activeReviews >= MAX_ACTIVE_REVIEWS) {
    throw new HttpError(503, 'Reviewbot is very busy. Please try again in a moment.', { 'retry-after': '5' });
  }
  activeReviews++;
  try {
    // Saved even if the client has disconnected: the review will be in their history.
    const review = await reviewCode(AI_URL, code, AI_TIMEOUT_MS);
    const saved = store.add(user, code, review);
    sendJson(res, 201, saved, { location: `/api/reviews/${saved.id}` });
  } finally {
    activeReviews--;
  }
}

function findReviews(params, res, text) {
  const user = cleanUser(params.get('user'));
  const limit = Number(params.get('limit') ?? MAX_PAGE);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
    throw new HttpError(400, `limit must be between 1 and ${MAX_PAGE}.`);
  }
  const found = store.find({ user, text, before: params.get('before'), limit });
  if (!found) throw new HttpError(400, "before must be the id of one of this user's reviews.");
  const body = { reviews: found.reviews };
  if (found.more) body.next_before = found.reviews.at(-1).id;
  sendJson(res, 200, body);
}

function searchReviews(params, res) {
  const q = params.get('q');
  if (q === null) throw new HttpError(400, 'q, the text to search for, is required.');
  if (q.length > MAX_QUERY) {
    throw new HttpError(400, `Searches can be at most ${MAX_QUERY} characters.`);
  }
  findReviews(params, res, q);
}

function allow(req, ...methods) {
  if (!methods.includes(req.method)) {
    throw new HttpError(405, 'Method not allowed.', { allow: methods.join(', ') });
  }
}

async function route(req, res) {
  const url = URL.parse(req.url, 'http://localhost');
  if (!url) throw new HttpError(400, 'Bad address.');
  const { pathname, searchParams } = url;

  if (Object.hasOwn(ASSETS, pathname)) {
    allow(req, 'GET', 'HEAD');
    const { type, body } = ASSETS[pathname];
    res.writeHead(200, {
      'content-type': type,
      'content-length': body.length,
      'cache-control': 'no-cache',
    });
    res.end(body); // Node leaves the body out for HEAD
    return;
  }
  if (pathname === '/api/reviews') {
    allow(req, 'GET', 'HEAD', 'POST');
    if (req.method === 'POST') await createReview(req, res);
    else findReviews(searchParams, res);
    return;
  }
  if (pathname === '/api/search') {
    allow(req, 'GET', 'HEAD');
    searchReviews(searchParams, res);
    return;
  }
  const id = pathname.match(/^\/api\/reviews\/([^/]+)$/)?.[1];
  if (id) {
    allow(req, 'GET', 'HEAD');
    const review = store.get(id);
    if (!review) throw new HttpError(404, 'There is no such review.');
    sendJson(res, 200, review);
    return;
  }
  throw new HttpError(404, 'Not found.');
}

const server = createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy',
    "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  try {
    await route(req, res);
  } catch (err) {
    const known = err instanceof HttpError || err instanceof AiError;
    // Never log user names or code.
    if (err instanceof AiError) console.error(`AI request failed: ${err.detail}`);
    else if (!known) console.error('Unexpected error:', err);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const message = known ? err.message : 'Something went wrong. Please try again.';
    sendJson(res, known ? err.status : 500, { error: message }, known ? err.headers : {});
  }
});

server.on('error', (err) => fail(err.code === 'EADDRINUSE' ? `port ${PORT} is already in use.` : err.message));
server.listen(PORT, process.env.HOST, () => console.log(`Reviewbot is running on http://localhost:${PORT}`));

// On stop, finish reviews already under way so nobody loses one.
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  const deadline = Date.now() + AI_TIMEOUT_MS + 1000;
  const timer = setInterval(() => {
    if (activeReviews > 0 && Date.now() < deadline) return;
    clearInterval(timer);
    // Give the last answers a moment to be sent.
    setTimeout(() => {
      server.closeAllConnections();
      store.close();
      process.exit(0);
    }, 100);
  }, 50);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
