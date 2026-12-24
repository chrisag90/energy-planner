// Writes a dated copy of the database next to it, and keeps the last 14.
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function backup(file, name = new Date().toISOString().slice(0, 10), keep = 14) {
  if (!existsSync(file)) throw new Error('There is no database to back up');
  const dir = join(dirname(file), 'backups'), part = join(dir, 'unfinished.tmp'), to = join(dir, `planner-${name}.db`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(part, { force: true });
  const db = new DatabaseSync(file);
  try { db.prepare('VACUUM INTO ?').run(part); } finally { db.close(); }
  const copy = new DatabaseSync(part, { readOnly: true });
  try { if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('The backup is damaged'); } finally { copy.close(); }
  chmodSync(part, 0o600); renameSync(part, to);
  for (const old of readdirSync(dir).filter((f) => /^planner-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -keep)) rmSync(join(dir, old));
  return to;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log('Saved', backup(process.env.DATA_FILE || 'data/planner.db'));
