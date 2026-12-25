import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

const scrypt = promisify(scryptCb), COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const DAY = 86400, SESSION = 180 * DAY, ACCESS = 3600, REFRESH = 90 * DAY, CODE = 60, PENDING = 600, GRACE = 60;
export const SCOPE = 'planner';
const now = () => Math.floor(Date.now() / 1000);
const secret = () => randomBytes(32).toString('base64url');
const hash = (v) => createHash('sha256').update(v).digest('hex');
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export async function setPassword(db, password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 200) throw new Error('Use 12 to 200 characters.');
  const salt = randomBytes(16), key = await scrypt(password, salt, 32, COST);
  db.prepare("INSERT OR REPLACE INTO setting VALUES ('password', ?)").run(salt.toString('hex') + ':' + key.toString('hex'));
  db.exec('DELETE FROM session; DELETE FROM token; DELETE FROM client;');
}
export async function checkPassword(db, password) {
  const row = db.prepare("SELECT value FROM setting WHERE name = 'password'").get();
  if (!row || typeof password !== 'string' || password.length > 200) return false;
  const [salt, key] = row.value.split(':').map((v) => Buffer.from(v, 'hex'));
  return timingSafeEqual(key, await scrypt(password, salt, 32, COST));
}

export const sessions = (db) => ({
  length: SESSION,
  key: (id) => hash(id),
  open() {
    const id = secret();
    db.prepare('DELETE FROM session WHERE expires < ?').run(now());
    db.prepare('INSERT INTO session VALUES (?, ?)').run(hash(id), now() + SESSION);
    return id;
  },
  valid: (id) => !!id && !!db.prepare('SELECT 1 FROM session WHERE hash = ? AND expires > ?').get(hash(id), now()),
  close: (id) => { if (id) db.prepare('DELETE FROM session WHERE hash = ?').run(hash(id)); },
});

// Only Claude, Gemini, or a program on the same computer as the person signing in, can receive a sign-in.
// Google shares its return address between many services, so only those for a person's own Gemini connector count.
// https://developers.google.com/connected-apps/mcp/oauth
const CLAUDE = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];
const isGemini = (uri) => /^https:\/\/oauth-redirect(-sandbox|-test)?\.googleusercontent\.com\/[ra]\/user_bound_custom-mcp-[\w-]+$/.test(uri);
const allowed = (uri) => CLAUDE.includes(uri) || isGemini(uri) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/[\w/.-]*$/.test(uri);

export function oauth(db, resource) {
  const pending = new Map(), codes = new Map();
  const tidy = (map) => { for (const [k, v] of map) if (v.expires < now()) map.delete(k); while (map.size > 100) map.delete(map.keys().next().value); };
  const right = (r) => !r || r.href.replace(/\/$/, '') === resource.href;

  function issue(client, keep) {
    const access = secret(), refresh = keep || secret(), add = db.prepare('INSERT INTO token VALUES (?, ?, ?, ?)');
    db.prepare('DELETE FROM token WHERE expires < ?').run(now());
    add.run(hash(access), 'access', client, now() + ACCESS);
    if (!keep) add.run(hash(refresh), 'refresh', client, now() + REFRESH);
    return { access_token: access, token_type: 'bearer', expires_in: ACCESS, refresh_token: refresh, scope: SCOPE };
  }
  function page(res, id, p, error = '') {
    const where = new URL(p.redirectUri), local = where.protocol === 'http:', gemini = isGemini(p.redirectUri);
    res.status(error ? 401 : 200).set({
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${where.origin}; frame-ancestors 'none'; base-uri 'none'`,
      'Cache-Control': 'no-store',
    }).type('html').send(`<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to Energy planner</title>
<style>:root{color-scheme:light dark}body{font:18px/1.5 Verdana,sans-serif;max-width:400px;margin:0 auto;padding:24px 20px;background:light-dark(#EDF1EF,#152021);color:light-dark(#1C2B2D,#E6ECEA)}label{display:block;font-weight:700}input,button{font:inherit;box-sizing:border-box;width:100%;min-height:48px;margin-top:8px;padding:6px 12px;border-radius:14px;border:2px solid #6E8583}button{margin-top:16px;font-weight:700;background:light-dark(#1C2B2D,#E6ECEA);color:light-dark(#fff,#152021)}</style>
<h1>Connect to your planner?</h1><p><b>${gemini ? 'Google Gemini' : esc(where.host)}</b>${local ? ' (a program on this computer)' : gemini ? ` (${esc(where.host)})` : ''} will be able to read and change your plan, including your check-ins and energy history.</p>
<p>Only continue if you started this yourself.</p>
<form method="post" action="/oauth/approve"><input type="hidden" name="id" value="${esc(id)}"><label>Planner password<input type="password" name="password" autocomplete="current-password" required autofocus></label>
${error ? `<p role="alert"><b>${esc(error)}</b></p>` : ''}<button>Connect</button></form></html>`);
  }

  const provider = {
    clientsStore: {
      getClient: (id) => { const r = db.prepare('SELECT info FROM client WHERE id = ?').get(id); return r && JSON.parse(r.info); },
      registerClient(info) {
        const uris = info.redirect_uris.map(String), refused = uris.filter((u) => !allowed(u));
        if (!uris.length || uris.length > 6 || refused.length) {
          console.warn('Refused a connection:', uris.length, 'addresses, not allowed:', JSON.stringify(refused.slice(0, 6).map((u) => u.slice(0, 200))));
          throw new InvalidClientMetadataError('Only Claude or Gemini can connect to this planner');
        }
        const kept = { client_id: info.client_id, client_id_issued_at: info.client_id_issued_at, client_secret: info.client_secret, client_secret_expires_at: info.client_secret_expires_at,
          redirect_uris: info.redirect_uris, token_endpoint_auth_method: info.token_endpoint_auth_method, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_name: String(info.client_name || (isGemini(uris[0]) ? 'Gemini' : 'Assistant')).slice(0, 80) };
        // Anyone can register, so forget those that never got as far as the password.
        db.prepare('DELETE FROM client WHERE created < ? AND id NOT IN (SELECT client FROM token)').run(now() - DAY);
        db.prepare('INSERT INTO client VALUES (?, ?, ?)').run(kept.client_id, JSON.stringify(kept), now());
        return kept;
      },
    },
    async authorize(client, params, res) {
      if (!right(params.resource)) throw new InvalidTargetError('Unknown resource');
      const id = secret(), p = { client: client.client_id, redirectUri: params.redirectUri, state: params.state, challenge: params.codeChallenge, expires: now() + PENDING };
      pending.set(id, p); tidy(pending);
      page(res, id, p);
    },
    async challengeForAuthorizationCode(client, code) {
      const c = codes.get(hash(code));
      if (!c || c.client !== client.client_id || c.expires < now()) throw new InvalidGrantError('Code is not valid');
      return c.challenge;
    },
    async exchangeAuthorizationCode(client, code, _v, redirectUri, target) {
      const c = codes.get(hash(code)); codes.delete(hash(code));
      if (!c || c.client !== client.client_id || c.expires < now() || (redirectUri && redirectUri !== c.redirectUri)) throw new InvalidGrantError('Code is not valid');
      if (!right(target)) throw new InvalidTargetError('Unknown resource');
      return issue(client.client_id);
    },
    async exchangeRefreshToken(client, token, _scopes, target) {
      const row = db.prepare("SELECT expires FROM token WHERE hash = ? AND kind = 'refresh' AND client = ? AND expires > ?").get(hash(token), client.client_id, now());
      if (!row) throw new InvalidGrantError('Refresh token is not valid');
      if (!right(target)) throw new InvalidTargetError('Unknown resource');
      // Google asks for the same refresh token to be kept and its expiry extended.
      if (client.redirect_uris.every(isGemini)) {
        db.prepare('UPDATE token SET expires = ? WHERE hash = ?').run(now() + REFRESH, hash(token));
        return issue(client.client_id, token);
      }
      // A short overlap, so a lost reply doesn't disconnect Claude.
      db.prepare('UPDATE token SET expires = MIN(expires, ?) WHERE hash = ?').run(now() + GRACE, hash(token));
      return issue(client.client_id);
    },
    async verifyAccessToken(token) {
      const r = db.prepare("SELECT client, expires FROM token WHERE hash = ? AND kind = 'access' AND expires > ?").get(hash(token), now());
      if (!r) throw new InvalidTokenError('Token is not valid');
      return { token, clientId: r.client, scopes: [SCOPE], expiresAt: r.expires, resource };
    },
    async revokeToken(client) { db.prepare('DELETE FROM token WHERE client = ?').run(client.client_id); },
  };

  async function approve(req, res) {
    const id = String(req.body?.id || ''), p = pending.get(id);
    if (!p || p.expires < now()) return res.status(400).type('text').send('This sign-in has expired. Go back to your assistant and connect again.');
    if (!await checkPassword(db, req.body.password)) return page(res, id, p, "That password isn't right.");
    if (!pending.delete(id)) return res.status(400).type('text').send('This sign-in was already used.');
    const code = secret(), to = new URL(p.redirectUri);
    codes.set(hash(code), { ...p, expires: now() + CODE }); tidy(codes);
    to.searchParams.set('code', code);
    if (p.state) to.searchParams.set('state', p.state);
    // Google passes the browser on to a second address, which this page's form rules would block, so open it as a new page.
    if (isGemini(p.redirectUri)) return res.set({ 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'", 'Cache-Control': 'no-store' }).type('html')
      .send(`<!doctype html><html lang="en-GB"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0;url=${esc(to.href)}"><title>Returning to Gemini</title><p>Returning to Gemini. <a href="${esc(to.href)}">Continue</a></p></html>`);
    res.redirect(303, to.href);
  }
  return {
    provider, approve,
    agents: () => db.prepare("SELECT COUNT(DISTINCT client) n FROM token WHERE kind = 'refresh' AND expires > ?").get(now()).n,
    unlink: () => db.exec('DELETE FROM token; DELETE FROM client;'),
  };
}
