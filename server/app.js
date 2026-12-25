import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { planStore } from './db.js';
import { checkPassword, sessions, oauth, SCOPE } from './auth.js';
import { buildMcp } from './mcp.js';
import { notifier } from './notify.js';
import { apply } from '../app/sync.js';

export function createApp({ db, publicUrl, zone = 'Europe/London', proxies = 'loopback', send }) {
  const app = express(), plan = planStore(db), session = sessions(db), base = new URL(publicUrl), secure = base.protocol === 'https:';
  const resource = new URL('/mcp', base), auth = oauth(db, resource), NAME = secure ? '__Host-planner' : 'planner';
  const cookie = (req) => (req.headers.cookie || '').split(/; */).find((c) => c.startsWith(NAME + '='))?.slice(NAME.length + 1);
  const notify = app.locals.notify = notifier(db, plan, { publicUrl, send }), device = (req) => session.key(cookie(req));
  app.disable('x-powered-by'); app.set('trust proxy', proxies);
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
    if (secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // Wrong passwords count towards one limit, wherever they are typed.
  const tries = rateLimit({ windowMs: 15 * 60e3, limit: 10, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: 'Too many tries. Wait 15 minutes, then try again.' });
  const ours = (req, res, next) => req.get('origin') === base.origin ? next() : res.sendStatus(403);
  const signedIn = (req, res, next) => session.valid(cookie(req)) ? next() : res.sendStatus(401);

  const api = express.Router();
  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.get('/me', (req, res) => { const ok = session.valid(cookie(req)); res.json({ planner: true, signedIn: ok, ...(ok && { agents: auth.agents(), pushKey: notify.key }) }); });
  api.use(ours);
  api.post('/login', tries, express.json({ limit: '2kb' }), async (req, res) => {
    if (!await checkPassword(db, req.body?.password)) return res.sendStatus(401);
    res.cookie(NAME, session.open(), { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge: session.length * 1000 }).json({ ok: true });
  });
  api.use(signedIn, express.json({ limit: '4mb' }));
  api.post('/sync', (req, res) => {
    const { rev, changes, wipe } = req.body || {};
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length > 50000) return res.sendStatus(400);
    const now = Object.keys(changes).length || wipe ? plan.change((s) => apply(s, changes), { wipe: wipe === true }) : plan.read();
    res.json(now.rev === rev ? { rev } : { rev: now.rev, state: now.state });
  });
  api.post('/logout', (req, res) => { session.close(cookie(req)); res.clearCookie(NAME, { path: '/', secure, httpOnly: true, sameSite: 'strict' }).json({ ok: true }); });
  api.post('/push', (req, res) => notify.add(req.body, device(req)) ? res.json({ ok: true }) : res.sendStatus(400));
  api.post('/push/off', (req, res) => { notify.remove(String(req.body?.endpoint), device(req)); res.json({ ok: true }); });
  api.post('/push/test', async (req, res) => { res.json({ ok: await notify.test(req.body?.endpoint, device(req)) }); });
  api.post('/unlink', (req, res) => { auth.unlink(); res.json({ ok: true }); });
  app.use('/api', api, (req, res) => res.sendStatus(404));

  app.post('/oauth/approve', ours, tries, express.urlencoded({ extended: false, limit: '4kb' }), auth.approve);
  // Gemini sends its client details in a header, which the library below doesn't read.
  app.use(['/token', '/revoke'], express.urlencoded({ extended: false, limit: '20kb', inflate: false }), (req, res, next) => {
    const basic = /^Basic ([\w+/=-]+)$/i.exec(req.get('authorization') || '');
    if (!basic) return next();
    const text = Buffer.from(basic[1], 'base64').toString(), at = text.indexOf(':');
    try {
      const [id, key] = [text.slice(0, at), text.slice(at + 1)].map((v) => decodeURIComponent(v.replace(/\+/g, ' ')));
      if (at < 1) throw 0;
      req.body = { ...req.body, client_id: id, ...(key && { client_secret: key }) };
      next();
    } catch { res.status(400).json({ error: 'invalid_client' }); }
  });
  app.use(mcpAuthRouter({ provider: auth.provider, issuerUrl: base, resourceServerUrl: resource, scopesSupported: [SCOPE], resourceName: 'Energy planner', clientRegistrationOptions: { clientSecretExpirySeconds: 0 } }));
  const bearer = requireBearerAuth({ verifier: auth.provider, requiredScopes: [SCOPE], resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource), expectedResource: resource });
  app.post('/mcp', bearer, express.json({ limit: '200kb' }), async (req, res) => {
    const server = buildMcp(plan, zone), transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', bearer, (req, res) => res.set('Allow', 'POST').sendStatus(405));

  app.use(express.static(fileURLToPath(new URL('../app', import.meta.url)), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.use((req, res) => res.sendStatus(404));
  app.use((err, req, res, next) => {
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error('Request failed:', req.method, req.path, err.stack);
    if (res.headersSent) return next(err);
    res.sendStatus(status);
  });
  return app;
}
