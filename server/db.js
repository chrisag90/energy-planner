import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import * as L from '../app/logic.js';
import { diff, apply } from '../app/sync.js';

const UNDO_KEPT = 50;

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  if (file !== ':memory:') chmodSync(file, 0o600);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS plan (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS undo (id INTEGER PRIMARY KEY, what TEXT NOT NULL, back TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS setting (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS client (id TEXT PRIMARY KEY, info TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS token (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, client TEXT NOT NULL, expires INTEGER NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO plan VALUES (1, 0, ?)').run(JSON.stringify(L.newState()));
  return db;
}

export function planStore(db) {
  const read = () => { const r = db.prepare('SELECT rev, state FROM plan').get(); return { rev: r.rev, state: L.sanitize(JSON.parse(r.state)) }; };
  // `edit` gets the current plan and returns the next one. `what` marks an agent's change, which can be undone.
  function change(edit, { what, wipe } = {}) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const { rev, state } = read(), before = structuredClone(state), next = L.sanitize(edit(state));
      const back = diff(next, before), changed = Object.keys(back).length > 0;
      if (changed) db.prepare('UPDATE plan SET rev = ?, state = ?').run(rev + 1, JSON.stringify(next));
      if (changed && what) {
        db.prepare('INSERT INTO undo (what, back) VALUES (?, ?)').run(what, JSON.stringify(back));
        db.prepare('DELETE FROM undo WHERE id <= (SELECT MAX(id) FROM undo) - ?').run(UNDO_KEPT);
      }
      if (wipe) db.exec('DELETE FROM undo');
      db.exec('COMMIT');
      return { rev: changed ? rev + 1 : rev, state: next, changed };
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function undo() {
    const last = db.prepare('SELECT id, what, back FROM undo ORDER BY id DESC LIMIT 1').get();
    if (!last) return null;
    const done = change((s) => apply(s, JSON.parse(last.back)));
    db.prepare('DELETE FROM undo WHERE id = ?').run(last.id);
    return { ...done, what: last.what };
  }
  return { read, change, undo };
}
