import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const COLUMNS = 'id, user, code, review, created_at';

export function openStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'reviewbot.db'));
  // seq gives a strict order even when two reviews share a millisecond.
  // id is random, so one review's address does not reveal the others.
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS reviews (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      user TEXT NOT NULL,
      code TEXT NOT NULL,
      review TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reviews_by_user ON reviews (user, seq);
  `);

  const insert = db.prepare(
    'INSERT INTO reviews (id, user, code, review, created_at) VALUES (?, ?, ?, ?, ?)');
  const byId = db.prepare(`SELECT ${COLUMNS} FROM reviews WHERE id = ?`);
  const seqOf = db.prepare('SELECT seq FROM reviews WHERE id = ? AND user = ?');
  const list = db.prepare(`
    SELECT ${COLUMNS} FROM reviews
    WHERE user = ? AND seq < ?
    ORDER BY seq DESC LIMIT ?`);
  const search = db.prepare(`
    SELECT ${COLUMNS} FROM reviews
    WHERE user = ? AND seq < ?
      AND (code LIKE ? ESCAPE '\\' OR review LIKE ? ESCAPE '\\')
    ORDER BY seq DESC LIMIT ?`);

  return {
    add(user, code, review) {
      const row = { id: randomUUID(), user, code, review, created_at: new Date().toISOString() };
      insert.run(row.id, user, code, review, row.created_at);
      return row;
    },
    get: (id) => byId.get(id),
    /** Newest first. Returns null if `before` is not one of this user's reviews. */
    find({ user, text = '', before, limit }) {
      let seq = Number.MAX_SAFE_INTEGER;
      if (before) {
        const row = seqOf.get(before, user);
        if (!row) return null;
        seq = row.seq;
      }
      let rows; // one extra row tells us whether there is another page
      if (text) {
        const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
        rows = search.all(user, seq, pattern, pattern, limit + 1);
      } else {
        rows = list.all(user, seq, limit + 1);
      }
      const more = rows.length > limit;
      if (more) rows.pop();
      return { reviews: rows, more };
    },
    close: () => db.close(),
  };
}
