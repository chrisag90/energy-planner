import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, planStore } from './server/db.js';
import { backup } from './server/backup.js';

test('a backup of the running planner can be opened, and only 14 are kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'planner-')), file = join(dir, 'planner.db'), db = openDb(file);
  try {
    planStore(db).change((s) => { s.usual = 17; return s; });
    let last; for (let i = 1; i <= 16; i++) last = backup(file, `2026-12-${String(i).padStart(2, '0')}`);
    backup(file, '2026-12-16');
    const kept = readdirSync(join(dir, 'backups')).sort();
    assert.equal(kept.length, 14); assert.equal(kept[0], 'planner-2026-12-03.db');
    const copy = openDb(last); assert.equal(planStore(copy).read().state.usual, 17); copy.close();
  } finally { db.close(); rmSync(dir, { recursive: true }); }
});
