const $ = (id) => document.getElementById(id);
const PAGE = 30;
const MAX_CODE = 100_000;

let historyRequest = 0; // answers to anything but the latest request are ignored
let nextBefore = null;
let openId = null;

const currentUser = () => $('user').value.trim();

async function api(path, options) {
  let res;
  try {
    res = await fetch(path, options);
  } catch {
    throw new Error('Could not reach Reviewbot. Check your connection and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error ?? 'Something went wrong. Please try again.');
  return data;
}

// Code and reviews are only ever inserted as text, never as HTML.
function show(review) {
  openId = review.id;
  $('result-date').textContent = `${new Date(review.created_at).toLocaleString()} · ${review.user}`;
  $('result-review').textContent = review.review;
  $('result-code').textContent = review.code;
  $('result').hidden = false;
  markOpen();
  $('result').focus({ preventScroll: true });
  $('result').scrollIntoView({ block: 'nearest' });
}

function markOpen() {
  for (const button of $('history').querySelectorAll('button')) {
    if (button.dataset.id === openId) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function historyItem(review) {
  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = review.code.trim().split('\n', 1)[0].slice(0, 200);
  const date = document.createElement('span');
  date.className = 'date';
  date.textContent = new Date(review.created_at).toLocaleString();
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.id = review.id;
  button.append(title, date);
  button.addEventListener('click', () => show(review));
  const item = document.createElement('li');
  item.append(button);
  return item;
}

async function loadHistory({ append = false } = {}) {
  const request = ++historyRequest;
  const user = currentUser();
  const q = $('search').value;
  const status = $('history-status');

  if (!append) {
    nextBefore = null;
    $('more').hidden = true;
  }
  if (!user) {
    $('history').replaceChildren();
    status.textContent = 'Enter your user name to see your reviews.';
    return;
  }

  const params = new URLSearchParams({ user, limit: PAGE });
  if (q) params.set('q', q);
  if (append && nextBefore) params.set('before', nextBefore);
  $('more').disabled = true;
  try {
    const data = await api(`/api/${q ? 'search' : 'reviews'}?${params}`);
    if (request !== historyRequest) return;
    const items = data.reviews.map(historyItem);
    if (append) $('history').append(...items);
    else $('history').replaceChildren(...items);
    nextBefore = data.next_before ?? null;
    $('more').hidden = !nextBefore;
    if ($('history').children.length) status.textContent = '';
    else status.textContent = q ? 'No reviews match your search.' : 'No reviews yet.';
    markOpen();
  } catch (err) {
    if (request !== historyRequest) return;
    if (!append) $('history').replaceChildren();
    status.textContent = err.message;
  } finally {
    if (request === historyRequest) $('more').disabled = false;
  }
}

let timer;
function loadHistorySoon() {
  // Drop any answer still on its way: it is for the old text.
  historyRequest++;
  $('more').hidden = true;
  clearTimeout(timer);
  timer = setTimeout(loadHistory, 250);
}

$('user').addEventListener('input', () => {
  try {
    localStorage.setItem('reviewbot-user', currentUser());
  } catch { /* storage is off */ }
  // Don't leave the previous person's reviews on screen.
  $('history').replaceChildren();
  $('history-status').textContent = '';
  $('result').hidden = true;
  openId = null;
  loadHistorySoon();
});
$('search').addEventListener('input', loadHistorySoon);
$('more').addEventListener('click', () => loadHistory({ append: true }));

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if ($('submit').disabled) return;
  const user = currentUser();
  const code = $('code').value;
  const problem = (message, field) => {
    $('error').textContent = message;
    $(field).focus();
  };
  $('error').textContent = '';
  if (!user) {
    problem('Enter your user name first.', 'user');
    return;
  }
  if (!code.trim()) {
    problem('Paste some code to review.', 'code');
    return;
  }
  if (code.length > MAX_CODE) {
    problem(`Code can be at most ${MAX_CODE.toLocaleString()} characters; this is ${code.length.toLocaleString()}.`, 'code');
    return;
  }

  $('submit').disabled = true;
  $('status').textContent = 'Reviewing…';
  try {
    const review = await api('/api/reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user, code }),
    });
    if (user === currentUser()) {
      show(review);
      $('search').value = '';
      loadHistory();
    }
  } catch (err) {
    $('error').textContent = err.message;
  } finally {
    $('submit').disabled = false;
    $('status').textContent = '';
  }
});

try {
  $('user').value = localStorage.getItem('reviewbot-user') ?? '';
} catch { /* storage is off */ }
loadHistory();
