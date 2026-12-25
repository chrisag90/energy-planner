import { openDb } from './db.js';
import { createApp } from './app.js';

const port = +(process.env.PORT || 4180), host = process.env.HOST || '127.0.0.1';
const publicUrl = process.env.PUBLIC_URL || `http://localhost:${port}`;
const db = openDb(process.env.DATA_FILE || 'data/planner.db');
if (!db.prepare("SELECT 1 FROM setting WHERE name = 'password'").get()) console.warn('No password is set, so nobody can sign in. Run: npm run set-password');
const proxies = /^\d+$/.test(process.env.TRUST_PROXY || '') ? +process.env.TRUST_PROXY : process.env.TRUST_PROXY || 'loopback';
const app = createApp({ db, publicUrl, zone: process.env.PLANNER_ZONE || 'Europe/London', proxies });
const server = app.listen(port, host, (e) => {
  if (e) { console.error(e.message); process.exit(1); }
  app.locals.notify.start();
  console.log(`Energy planner is at ${publicUrl}`);
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { app.locals.notify.stop(); server.close(() => { db.close(); process.exit(0); }); server.closeIdleConnections(); });
