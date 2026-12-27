// Sends each device its rest reminders and the morning and evening prompts, so they arrive with the app closed.
import * as webpush from 'web-push';
import * as L from '../app/logic.js';
import { clockIn } from './mcp.js';

const LATE = 15, PROMPT_LATE = 60, DEVICES = 10, EVERY = 20e3;
// Only the browsers' own notification services, so the server can't be pointed at anything else.
const SERVICES = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com)$/;
const now = () => Math.floor(Date.now() / 1000);

export function dueRests(state, clock) {
  return (state.days[clock.today]?.items || []).filter((i) => {
    const start = L.toMin(i.start);
    return i.kind === 'rest' && !i.status && clock.minutes >= start && clock.minutes < Math.min(L.toMin(i.end), start + LATE);
  });
}

// Breaks taken with a promise to come back, once their time is up.
export const dueBacks = (state, clock) => (state.days[clock.today]?.items || []).filter((i) => i.back && i.status === 'resting' && clock.minutes >= L.toMin(i.end) && clock.minutes < L.toMin(i.end) + LATE);
// These say nothing about what the person is working on, because anyone may see the lock screen.
const PROMPT = { morning: ['Ready to start the day?', 'Three minutes to choose what to have ready.'], evening: ['Time to look back', 'Three minutes on how today went. One tap is enough.'] };
export function duePrompts(state, clock) {
  const day = state.days[clock.today], done = { morning: !!day?.intent, evening: !!day?.reflect?.done };
  return Object.keys(PROMPT).filter((k) => { const t = state.prompts[k], at = t && L.toMin(t); return t && !done[k] && clock.minutes >= at && clock.minutes < at + PROMPT_LATE; });
}
function due(state, clock) {
  const left = (end) => Math.max(60, (end - clock.minutes) * 60);
  return [
    ...dueRests(state, clock).map((r) => ({ key: [clock.today, r.id, r.start], seconds: left(L.toMin(r.end)), message: { title: `Time to rest: ${r.name}`, body: `Until ${r.end}. You may not feel tired yet.`, tag: r.id } })),
    ...dueBacks(state, clock).map((r) => ({ key: [clock.today, r.id, 'back', r.end], seconds: 1800, message: { title: 'Your break is up', body: 'Go back if you can, even just to say you need longer.', tag: r.id } })),
    ...duePrompts(state, clock).map((k) => ({ key: [clock.today, 'prompt', k], seconds: left(L.toMin(state.prompts[k]) + PROMPT_LATE), message: { title: PROMPT[k][0], body: PROMPT[k][1], tag: k, open: k } })),
  ];
}

export function notifier(db, plan, { publicUrl, send = webpush.sendNotification }) {
  db.exec(`CREATE TABLE IF NOT EXISTS push (endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL, session TEXT NOT NULL, zone TEXT NOT NULL, added INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sent (rest TEXT NOT NULL, endpoint TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (rest, endpoint));`);
  let keys = db.prepare("SELECT value FROM setting WHERE name = 'push-keys'").get();
  if (keys) keys = JSON.parse(keys.value);
  else { keys = webpush.generateVAPIDKeys(); db.prepare("INSERT INTO setting VALUES ('push-keys', ?)").run(JSON.stringify(keys)); }
  // Notification services want an address for whoever runs this. The planner's own is enough.
  const vapidDetails = { subject: publicUrl.startsWith('https:') ? publicUrl : 'https://example.com', ...keys };
  let running = false, timer;

  const remove = (endpoint, session) => session
    ? db.prepare('DELETE FROM push WHERE endpoint = ? AND session = ?').run(endpoint, session)
    : db.prepare('DELETE FROM push WHERE endpoint = ?').run(endpoint);

  function add(body, session) {
    const { endpoint, keys: k } = body?.subscription || {}, zone = String(body?.zone || '');
    try {
      const u = new URL(endpoint);
      if (u.protocol !== 'https:' || u.port || u.username || !SERVICES.test(u.hostname) || endpoint.length > 1000) return false;
      if (![k?.p256dh, k?.auth].every((v) => /^[\w-]{16,120}=*$/.test(v)) || !zone) return false;
      clockIn(zone);
    } catch { return false; }
    db.prepare('INSERT INTO push VALUES (?, ?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET keys = excluded.keys, session = excluded.session, zone = excluded.zone, added = excluded.added')
      .run(endpoint, JSON.stringify({ p256dh: k.p256dh, auth: k.auth }), session, zone, now());
    db.prepare('DELETE FROM push WHERE endpoint NOT IN (SELECT endpoint FROM push ORDER BY endpoint = ? DESC, added DESC, rowid DESC LIMIT ?)').run(endpoint, DEVICES);
    return true;
  }

  // True once the notification service has taken it. A device that has gone away is forgotten.
  async function deliver(d, message, seconds) {
    try {
      await send({ endpoint: d.endpoint, keys: JSON.parse(d.keys) }, JSON.stringify(message), { vapidDetails, TTL: seconds, urgency: 'high', timeout: 10000 });
      return true;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) remove(d.endpoint);
      else console.error('A reminder was not accepted by', new URL(d.endpoint).hostname + ':', e.statusCode || e.code || e.message);
      return false;
    }
  }

  async function tick(at = new Date()) {
    if (running) return; running = true;
    try {
      // Signing out, or changing the password, stops reminders to that device.
      db.prepare('DELETE FROM push WHERE session NOT IN (SELECT hash FROM session WHERE expires > ?)').run(now());
      db.prepare('DELETE FROM sent WHERE at < ?').run(now() - 2 * 86400);
      const devices = db.prepare('SELECT * FROM push').all();
      if (!devices.length) return;
      const { state } = plan.read();
      await Promise.all(devices.map(async (d) => {
        const clock = clockIn(d.zone, at);
        for (const r of due(state, clock)) {
          const rest = r.key.join('|');
          if (db.prepare('SELECT 1 FROM sent WHERE rest = ? AND endpoint = ?').get(rest, d.endpoint)) continue;
          const ok = await deliver(d, r.message, r.seconds);
          if (ok) db.prepare('INSERT OR IGNORE INTO sent VALUES (?, ?, ?)').run(rest, d.endpoint, now());
        }
      }));
    } finally { running = false; }
  }

  async function test(endpoint, session) {
    const d = db.prepare('SELECT * FROM push WHERE endpoint = ? AND session = ?').get(String(endpoint), session);
    return !!d && deliver(d, { title: 'Notifications are on', body: 'This is what one looks like.', tag: 'test' }, 300);
  }
  return {
    key: keys.publicKey, add, remove, test, tick,
    start() { timer = setInterval(() => tick().catch((e) => console.error('Reminders failed:', e.message)), EVERY); },
    stop() { clearInterval(timer); },
  };
}
