# Reviewbot notes

Run: `PORT=3000 AI_URL=http://... ./start.sh`. Test: `node --test`.

## Know before launch

- **There are no logins.** The brief identifies people by user name only, so anyone who can reach the app can
  read any user's reviews by typing their name. The page says so. If the app will be reachable by people who
  should not see each other's code, put it behind a login first.
- **There is no per-person rate limit**, for the same reason. Total AI use is capped (see `MAX_ACTIVE_REVIEWS`).
- It speaks plain HTTP on all network interfaces. For the internet, put an HTTPS proxy in front and set
  `HOST=127.0.0.1`. The proxy's timeout must be longer than `AI_TIMEOUT_MS`.

## What I chose and why

- **Node 24 with no packages.** Its built-in web server, `fetch` and SQLite cover everything here, so there is
  nothing to download or keep patched. The AI takes about a second, and Node handles other requests while it waits.
- **SQLite, in `data/reviewbot.db`.** Reviews survive restarts without a database server. Run one copy of the
  app. To back up while it is running, use `sqlite3 data/reviewbot.db ".backup copy.db"`; copying just the
  `.db` file can miss recent reviews.
- **A plain HTML page**, with no build step. Code and reviews are shown as text, never as HTML.

## Behaviour the brief left open

- Lists return at most 100 reviews. If there are more, the answer also has `next_before`; pass it back as
  `&before=...` for the next page. `&limit=` asks for smaller pages. This stops a long history from
  stalling the app for everyone.
- Search treats `%` and `_` as ordinary characters and ignores case for A–Z only. It reads through all of that
  user's reviews, which is fine for thousands; far beyond that, add a full-text index.
- Review ids are random, so they cannot be guessed by counting. User names are case-sensitive.
- Limits: 100,000 characters of code, 100 for a user name, 200 for a search.
- If the AI fails the answer is 502, if it is too slow 504, and if Reviewbot is full 503. Nothing is saved, and
  the page keeps the code so the person can try again. Errors look like `{"error": "..."}`.
- Stopping the app lets reviews already under way finish first.

## Optional settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | all interfaces | Address to listen on |
| `DATA_DIR` | `./data` | Where the database lives |
| `AI_TIMEOUT_MS` | `30000` | How long to wait for the AI |
| `MAX_ACTIVE_REVIEWS` | `200` | Reviews in progress at once, across all users |
