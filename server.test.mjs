import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openDb } from './server/db.js';
import { createApp } from './server/app.js';
import { setPassword } from './server/auth.js';
import { clockIn } from './server/mcp.js';
import * as L from './app/logic.js';
import { diff } from './app/sync.js';

const PASSWORD = randomBytes(12).toString('hex'), BACK = 'http://localhost:9/callback';
let db, http, url, cookie;
const today = () => clockIn('Europe/London').today;

async function serve() {
  const d = openDb(':memory:'); await setPassword(d, PASSWORD);
  const probe = createApp({ db: d, publicUrl: 'http://localhost:1' }).listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r)); const { port } = probe.address(); await new Promise((r) => probe.close(r));
  const base = `http://localhost:${port}`, h = createApp({ db: d, publicUrl: base }).listen(port, '127.0.0.1');
  await new Promise((r) => h.once('listening', r));
  return { d, h, base };
}
before(async () => { const s = await serve(); db = s.d; http = s.h; url = s.base; });
after(() => { http.close(); http.closeAllConnections(); });

const post = (path, body, headers = {}, base = url) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { origin: base, 'content-type': 'application/json', ...(cookie && { cookie }), ...headers }, body: JSON.stringify(body) });
const form = (path, body, headers = {}, base = url) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });

async function register(more = {}) {
  const r = await post('/register', { redirect_uris: [BACK], token_endpoint_auth_method: 'none', client_name: 'Test', ...more });
  return { status: r.status, body: await r.json() };
}
async function openPage(client, more = {}) {
  const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ client_id: client, redirect_uri: BACK, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's1', scope: 'planner', resource: url + '/mcp', ...more });
  const res = await fetch(`${url}/authorize?${q}`, { redirect: 'manual' }), html = await res.text();
  return { res, html, verifier, id: html.match(/name="id" value="([^"]+)"/)?.[1] };
}
async function connect() {
  const { body: { client_id } } = await register(), p = await openPage(client_id);
  const ok = await form('/oauth/approve', { id: p.id, password: PASSWORD }), to = new URL(ok.headers.get('location'));
  const grant = { grant_type: 'authorization_code', client_id, code: to.searchParams.get('code'), code_verifier: p.verifier, redirect_uri: BACK, resource: url + '/mcp' };
  const t = await form('/token', grant);
  return { client_id, grant, to, tokens: await t.json(), status: t.status };
}
async function agent(token) {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return { c, call: async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); const text = r.content[0].text; return r.isError ? { error: text } : JSON.parse(text); } };
}

test('nothing is readable before signing in', async () => {
  assert.deepEqual(await (await fetch(url + '/api/me')).json(), { planner: true, signedIn: false });
  assert.equal((await post('/api/sync', { changes: {} })).status, 401);
  assert.equal((await post('/api/login', { password: 'wrong password here' })).status, 401);
  const r = await fetch(url + '/mcp', { method: 'POST' });
  assert.equal(r.status, 401);
  const meta = r.headers.get('www-authenticate').match(/resource_metadata="([^"]+)"/)[1];
  const about = await (await fetch(meta)).json();
  assert.equal(about.resource, url + '/mcp');
  const as = await (await fetch(url + '/.well-known/oauth-authorization-server')).json();
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']); assert.ok(as.registration_endpoint);
});
test('files outside the app are not served', async () => {
  for (const p of ['/package.json', '/../package.json', '/%2e%2e/server/app.js', '/data/planner.db', '/server/app.js']) assert.equal((await fetch(url + p)).status, 404, p);
});
test('sign in, and other sites cannot use the session', async () => {
  assert.equal((await post('/api/login', { password: PASSWORD }, { origin: 'https://evil.example' })).status, 403);
  const r = await post('/api/login', { password: PASSWORD }), set = r.headers.get('set-cookie');
  assert.equal(r.status, 200); assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/);
  cookie = set.split(';')[0];
  assert.equal((await post('/api/sync', { changes: { usual: 5 } }, { origin: 'https://evil.example' })).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM session WHERE hash = ?').get(cookie.split('=')[1]).n, 0);
});
test('only Claude, Gemini or a local program can register', async () => {
  for (const u of ['https://evil.example/cb', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'http://localhost.evil.example/cb', 'http://localhost@evil.example/cb', 'javascript:alert(1)'])
    assert.equal((await register({ redirect_uris: [u] })).status, 400, u);
  assert.equal((await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'client_secret_post' })).status, 201);
});
const G = ['', '-sandbox', '-test'].flatMap((h) => ['r', 'a'].map((p) => `https://oauth-redirect${h}.googleusercontent.com/${p}/user_bound_custom-mcp-52daa21e`));
test('Gemini can connect, and other Google services cannot', async () => {
  const o = 'https://oauth-redirect.googleusercontent.com';
  for (const u of [o + '/r/some-project', o + '/r/user_bound_custom-mcp-1/../x', o + '/r/user_bound_custom-mcp-1%2e', o + '.evil.example/r/user_bound_custom-mcp-1', 'https://x.googleusercontent.com/r/user_bound_custom-mcp-1', o.replace('https', 'http') + '/r/user_bound_custom-mcp-1'])
    assert.equal((await register({ redirect_uris: [...G.slice(1), u] })).status, 400, u);
  const { status, body: { client_id, client_secret } } = await register({ redirect_uris: G, token_endpoint_auth_method: 'client_secret_basic', client_name: undefined, scope: 'offline_access' });
  assert.equal(status, 201);
  const p = await openPage(client_id, { redirect_uri: G[0] }); assert.match(p.html, /Google Gemini/);
  const ok = await form('/oauth/approve', { id: p.id, password: PASSWORD }), html = await ok.text();
  assert.equal(ok.status, 200); assert.ok(!ok.headers.get('content-security-policy').includes('form-action'));
  const to = new URL(html.match(/url=([^"]+)"/)[1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)));
  assert.equal(to.origin + to.pathname, G[0]); assert.equal(to.searchParams.get('state'), 's1');
  const basic = (key) => ({ authorization: 'Basic ' + Buffer.from(`${client_id}:${key}`).toString('base64') });
  const grant = { grant_type: 'authorization_code', code: to.searchParams.get('code'), code_verifier: p.verifier, redirect_uri: G[0] };
  assert.equal((await form('/token', grant, basic('wrong'))).status, 400);
  assert.equal((await form('/token', grant, { authorization: 'Basic JQ==' })).status, 400);
  const t = await (await form('/token', grant, basic(client_secret))).json();
  for (let i = 0; i < 2; i++) {
    const r = await (await form('/token', { grant_type: 'refresh_token', refresh_token: t.refresh_token }, basic(client_secret))).json();
    assert.equal(r.refresh_token, t.refresh_token);
    const { c } = await agent(r.access_token); assert.equal((await c.listTools()).tools.length, 22); await c.close();
  }
  assert.equal((await form('/revoke', { token: t.refresh_token }, basic(client_secret))).status, 200);
  assert.equal((await form('/token', { grant_type: 'refresh_token', refresh_token: t.refresh_token }, basic(client_secret))).status, 400);
});
test('connecting needs the password, and each code works once', async () => {
  const { body: { client_id } } = await register({ client_name: '<script>x</script>' }), p = await openPage(client_id);
  assert.ok(!p.html.includes('<script>')); assert.match(p.res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await form('/oauth/approve', { id: p.id, password: 'not the password' })).status, 401);
  assert.equal((await form('/oauth/approve', { id: p.id, password: PASSWORD }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await openPage(client_id, { resource: 'https://other.example/mcp' })).id, undefined);
  const a = await connect();
  assert.equal(a.status, 200); assert.equal(a.to.searchParams.get('state'), 's1');
  assert.equal((await form('/token', a.grant)).status, 400);
  const p2 = await openPage(client_id), ok = await form('/oauth/approve', { id: p2.id, password: PASSWORD });
  const code = new URL(ok.headers.get('location')).searchParams.get('code');
  assert.equal((await form('/token', { grant_type: 'authorization_code', client_id, code, code_verifier: 'x'.repeat(43), redirect_uri: BACK })).status, 400);
  const fresh = await form('/token', { grant_type: 'refresh_token', client_id: a.client_id, refresh_token: a.tokens.refresh_token });
  assert.equal(fresh.status, 200);
  assert.equal((await form('/token', { grant_type: 'refresh_token', client_id, refresh_token: a.tokens.refresh_token })).status, 400);
  assert.equal((await fetch(url + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${a.tokens.refresh_token}` } })).status, 401);
});
test('plan a day by chat, and see it on the phone', async () => {
  const { tokens } = await connect(), { c, call } = await agent(tokens.access_token), date = L.shift(today(), 1);
  assert.equal((await c.listTools()).tools.length, 22); assert.match(c.getInstructions(), /believe them/);
  assert.equal((await call('check_in', { sleep: 'badly', yesterday: 'normal', noise_and_light: 'fine', eaten_and_drunk: 'both' })).starts_with, 16);
  const add = [{ name: 'Dentist', start: '11:00', end: '12:00', points: 5, extras: ['Noise or light'] }, { name: 'Call', start: '14:00', end: '15:30', points: 4 }];
  const look = await call('preview_plan', { date, add });
  assert.equal(look.saved, false); assert.equal(look.finishes_with, 10); assert.match(look.rest_advice, /12:00 to 12:30/);
  assert.equal((await call('get_day', { date })).activities.length, 0);
  assert.match((await call('save_plan', { date, add: [{ name: 'Mystery', start: '09:00', end: '10:00' }] })).error, /Ask how many points/);
  assert.match((await call('save_plan', { date, add: [...add, { name: 'Bad', start: '12:00', end: '11:00', points: 1 }] })).error, /Nothing was saved/);
  assert.equal((await call('get_day', { date })).activities.length, 0);
  const saved = await call('save_plan', { date, add: [...add, { name: 'Lie down', type: 'rest', start: '12:00', end: '12:30' }].map((x) => ({ points: 2, ...x })) });
  assert.equal(saved.finishes_with, 12); assert.equal(saved.rest_advice, undefined);
  const got = await (await post('/api/sync', { changes: {} })).json();
  assert.deepEqual(got.state.days[date].items.map((i) => i.name).sort(), ['Call', 'Dentist', 'Lie down']);
  // The phone adds something offline from an older copy; both survive.
  const old = L.sanitize(got.state), mine = structuredClone(old); L.putItem(mine, date, { id: 'phone', name: 'Shop', kind: 'do', base: 2, extras: [], start: '16:00', end: '17:00' });
  const dentist = saved.activities.find((x) => x.name === 'Dentist').id;
  await call('save_plan', { date, change: [{ id: dentist, start: '10:00' }], move_to_waiting: [saved.activities.find((x) => x.name === 'Call').id] });
  const merged = (await (await post('/api/sync', { rev: got.rev, changes: diff(old, mine) })).json()).state;
  assert.deepEqual(L.sorted(merged.days[date].items).map((i) => i.name + i.start), ['Dentist10:00', 'Lie down12:00', 'Shop16:00']); assert.equal(merged.later[0].name, 'Call');
  const undone = await call('undo_last_save'); assert.match(undone.undone, /changes to/);
  assert.deepEqual((await call('get_day', { date })).activities.map((i) => i.name + i.start), ['Dentist11:00', 'Lie down12:00', 'Call14:00', 'Shop16:00']);
  assert.match((await call('save_plan', { date: L.shift(today(), -1), quiet_day: true })).error, /can be changed from/);
  assert.match((await call('save_plan', { date: '2026-02-31', quiet_day: true })).error, /real date/);
  assert.match((await call('review_day', { costs: [{ id: 'nope', cost: 'more' }] })).error, /Nothing was saved/);
  const now = await call('save_plan', { date: today(), add: [{ name: 'Dentist', start: '00:10', end: '00:20' }] });
  assert.equal(now.activities[0].effect, -6);
  assert.equal((await call('review_day', { costs: [{ id: now.activities[0].id, cost: 'more' }], signs: ['Skipped a meal'] })).activities[0].effect, -7);
  assert.equal((await call('get_week')).days.at(-1).used, 7);
  assert.equal((await call('set_usual_points', { name: 'dentist', points: 6 })).saved, true); assert.match((await call('set_usual_points', { name: 'constructor', points: 6 })).error, /hasn't been used/);
  await c.close();
});
test('deleting everything clears the undo history too', async () => {
  const s = await (await post('/api/sync', { changes: {} })).json(), changes = diff(s.state, L.newState());
  await post('/api/sync', { changes, wipe: true });
  assert.deepEqual((await (await post('/api/sync', { changes: {} })).json()).state, L.newState());
  assert.equal(db.prepare('SELECT COUNT(*) n FROM undo').get().n, 0);
});
test('disconnecting and signing out take effect at once', async () => {
  const { tokens } = await connect(), ask = () => fetch(url + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' }, body: '{}' });
  assert.notEqual((await ask()).status, 401); await post('/api/unlink', {}); assert.equal((await ask()).status, 401);
  await post('/api/logout', {}); assert.equal((await post('/api/sync', { changes: {} })).status, 401);
});
test('guessing passwords is stopped, in both places', async () => {
  const s = await serve(); let last;
  for (let i = 0; i < 10; i++) last = (await post('/api/login', { password: 'guess number ' + i }, {}, s.base)).status;
  assert.equal(last, 401);
  assert.equal((await post('/api/login', { password: PASSWORD }, {}, s.base)).status, 429);
  assert.equal((await form('/oauth/approve', { id: 'x', password: PASSWORD }, {}, s.base)).status, 429);
  s.h.close(); s.h.closeAllConnections();
});
test('London time, including summer time', () => {
  assert.deepEqual(clockIn('Europe/London', new Date('2026-07-01T23:30:00Z')), { today: '2026-07-02', minutes: 30 });
  assert.deepEqual(clockIn('Europe/London', new Date('2026-12-24T00:05:00Z')), { today: '2026-12-24', minutes: 5 });
});
