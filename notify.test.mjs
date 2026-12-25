import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import * as webpush from 'web-push';
import { openDb, planStore } from './server/db.js';
import { createApp } from './server/app.js';
import { sessions, setPassword } from './server/auth.js';
import { notifier } from './server/notify.js';
import * as L from './app/logic.js';

const FCM = 'https://fcm.googleapis.com/fcm/send/', at = (t, d = '2026-12-24') => new Date(`${d}T${t}:00Z`);
const device = (n) => ({ endpoint: FCM + n, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } });
function setup() {
  const db = openDb(':memory:'), plan = planStore(db), out = [], reply = {};
  const send = async (sub, body, o) => { const code = reply[sub.endpoint]; if (code) throw Object.assign(new Error('no'), { statusCode: code }); out.push({ to: sub.endpoint.slice(FCM.length), ...JSON.parse(body), ttl: o.TTL }); };
  const n = notifier(db, plan, { publicUrl: 'https://planner.example', send }), s = sessions(db), id = s.open(), key = s.key(id);
  const item = (o, date = '2026-12-24') => plan.change((st) => { (st.days[date] ||= L.newDay()).items.push({ id: 'r', name: 'Lie down', kind: 'rest', base: 2, extras: [], start: '14:00', end: '14:30', ...o }); return st; });
  return { db, plan, out, reply, n, s, id, key, item };
}

test('a rest reminds each device once, at its start', async () => {
  const x = setup(); x.item(); x.item({ id: 'w', name: 'Work', kind: 'do' });
  for (const d of ['one', 'two']) assert.ok(x.n.add({ subscription: device(d), zone: 'Europe/London' }, x.key));
  await x.n.tick(at('13:59')); assert.equal(x.out.length, 0);
  await x.n.tick(at('14:00')); await x.n.tick(at('14:00')); await x.n.tick(at('14:05'));
  assert.deepEqual(x.out.map((o) => o.to).sort(), ['one', 'two']);
  assert.equal(x.out[0].title, 'Time to rest: Lie down'); assert.match(x.out[0].body, /Until 14:30/); assert.equal(x.out[0].ttl, 1800);
});
test('no reminder for a rest already started, finished or skipped, or long past its start', async () => {
  const x = setup(); x.n.add({ subscription: device('one'), zone: 'Europe/London' }, x.key);
  ['resting', 'done', 'skipped'].forEach((status) => x.item({ id: status, status }));
  await x.n.tick(at('14:01')); x.item({ id: 'late' }); await x.n.tick(at('14:15')); assert.equal(x.out.length, 0);
});
test('moving or snoozing a rest reminds again at the new time', async () => {
  const x = setup(); x.item(); x.n.add({ subscription: device('one'), zone: 'Europe/London' }, x.key);
  await x.n.tick(at('14:00'));
  x.plan.change((s) => { L.snoozeRest(s.days['2026-12-24'].items[0], 14 * 60 + 2); return s; });
  await x.n.tick(at('14:05')); assert.equal(x.out.length, 1);
  await x.n.tick(at('14:12')); assert.equal(x.out.length, 2);
  const it = { start: '14:00', end: '14:10' }; L.snoozeRest(it, 14 * 60 + 5); assert.deepEqual(it, { start: '14:15', end: '14:25' });
  const late = { start: '23:40', end: '23:55' }; L.snoozeRest(late, 1435); assert.ok(late.start < late.end);
});
test('times follow the device, including summer time', async () => {
  const x = setup(); x.item({}, '2026-07-01'); x.item({}, '2026-12-24');
  x.n.add({ subscription: device('london'), zone: 'Europe/London' }, x.key); x.n.add({ subscription: device('paris'), zone: 'Europe/Paris' }, x.key);
  await x.n.tick(at('13:00', '2026-07-01')); assert.deepEqual(x.out.map((o) => o.to), ['london']); x.out.length = 0;
  await x.n.tick(at('13:00')); assert.deepEqual(x.out.map((o) => o.to), ['paris']);
});
test('a failed reminder is tried again, and a device that has gone is forgotten', async () => {
  const x = setup(); x.item(); for (const d of ['busy', 'gone', 'fine']) x.n.add({ subscription: device(d), zone: 'Europe/London' }, x.key);
  x.reply[FCM + 'busy'] = 503; x.reply[FCM + 'gone'] = 410;
  await x.n.tick(at('14:00')); assert.deepEqual(x.out.map((o) => o.to), ['fine']);
  delete x.reply[FCM + 'busy']; await x.n.tick(at('14:01')); assert.deepEqual(x.out.map((o) => o.to), ['fine', 'busy']);
  assert.equal(x.db.prepare('SELECT COUNT(*) n FROM push').get().n, 2);
});
test('signing out or changing the password stops reminders', async () => {
  for (const stop of [(x) => x.s.close(x.id), (x) => setPassword(x.db, 'a long enough password')]) {
    const x = setup(); x.item(); x.n.add({ subscription: device('one'), zone: 'Europe/London' }, x.key);
    await stop(x); await x.n.tick(at('14:00')); assert.equal(x.out.length, 0); assert.equal(x.db.prepare('SELECT COUNT(*) n FROM push').get().n, 0);
  }
});
test('only real notification services are accepted, and only when signed in', async (t) => {
  const x = setup(), good = device('a');
  for (const endpoint of ['http://fcm.googleapis.com/a', 'https://127.0.0.1/a', 'https://evil.example/a', 'https://fcm.googleapis.com.evil.example/a', 'https://evilpush.apple.com/a', 'https://fcm.googleapis.com:8443/a', 'https://a@fcm.googleapis.com/a', 'nope', undefined])
    assert.equal(x.n.add({ subscription: { ...good, endpoint }, zone: 'Europe/London' }, x.key), false, String(endpoint));
  for (const endpoint of ['https://web.push.apple.com/a', 'https://updates.push.services.mozilla.com/wpush/v2/a', 'https://db5p.notify.windows.com/w/?token=a']) assert.ok(x.n.add({ subscription: { ...good, endpoint }, zone: 'Europe/London' }, x.key), endpoint);
  assert.equal(x.n.add({ subscription: good, zone: 'Not/AZone' }, x.key), false); assert.equal(x.n.add(null, x.key), false);
  for (let i = 0; i < 12; i++) x.n.add({ subscription: device('d' + i), zone: 'Europe/London' }, x.key);
  assert.equal(x.db.prepare('SELECT COUNT(*) n FROM push').get().n, 10);

  const base = 'http://localhost:4999', out = [], app = createApp({ db: x.db, publicUrl: base, send: async (s) => { out.push(s.endpoint); } });
  const h = app.listen(0, '127.0.0.1'); t.after(() => { h.close(); h.closeAllConnections(); }); await new Promise((r) => h.once('listening', r));
  const post = (path, body, cookie, origin = base) => fetch(`http://127.0.0.1:${h.address().port}/api/${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie: 'planner=' + cookie }) }, body: JSON.stringify(body) });
  const mine = { subscription: device('mine'), zone: 'Europe/London' }, other = x.s.open();
  assert.equal((await post('push', mine)).status, 401); assert.equal((await post('push', mine, x.id, 'https://evil.example')).status, 403);
  assert.equal((await post('push', mine, x.id)).status, 200); assert.equal((await post('push', { subscription: 5 }, x.id)).status, 400);
  assert.deepEqual(await (await post('push/test', { endpoint: FCM + 'mine' }, other)).json(), { ok: false });
  assert.deepEqual(await (await post('push/test', { endpoint: FCM + 'mine' }, x.id)).json(), { ok: true }); assert.deepEqual(out, [FCM + 'mine']);
  await post('push/off', { endpoint: FCM + 'mine' }, x.id);
  assert.deepEqual(await (await post('push/test', { endpoint: FCM + 'mine' }, x.id)).json(), { ok: false });
});
test('messages are encrypted for the device, and the keys survive a restart', () => {
  const x = setup(), again = notifier(x.db, x.plan, { publicUrl: 'https://planner.example' }); assert.equal(again.key, x.n.key);
  const ec = createECDH('prime256v1'); ec.generateKeys();
  const keys = JSON.parse(x.db.prepare("SELECT value FROM setting WHERE name = 'push-keys'").get().value);
  const r = webpush.generateRequestDetails({ endpoint: FCM + 'x', keys: { p256dh: ec.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } }, 'Lie down', { vapidDetails: { subject: 'https://planner.example', ...keys } });
  assert.ok(!r.body.includes('Lie down')); assert.ok(r.headers.Authorization);
});
