// Asks for the password without showing it, so it never lands in shell history.
import { openDb } from './db.js';
import { setPassword } from './auth.js';

function ask(label) {
  return new Promise((done) => {
    const { stdin, stdout } = process; let v = '';
    stdout.write(label); stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    stdin.on('data', function on(chunk) {
      for (const c of chunk) {
        if (c === '\u0003') { stdin.setRawMode(false); stdout.write('\n'); process.exit(1); }
        if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); stdout.write('\n'); return done(v); }
        if (c === '\u007f' || c === '\b') v = v.slice(0, -1); else v += c;
      }
    });
  });
}
if (!process.stdin.isTTY) { console.error('Run this in a terminal.'); process.exit(1); }
const a = await ask('New planner password (12 characters or more): '), b = await ask('Type it again: ');
if (a !== b) { console.error("They don't match. Nothing was changed."); process.exit(1); }
try { await setPassword(openDb(process.env.DATA_FILE || 'data/planner.db'), a); console.log('Password saved. Every device and assistant will need to sign in again.'); }
catch (e) { console.error(e.message); process.exit(1); }
