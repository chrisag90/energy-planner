import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as L from './app/logic.js';
import { diff, apply } from './app/sync.js';
import { openDb, planStore } from './server/db.js';
import { buildMcp, clockIn } from './server/mcp.js';
import { dueBacks, duePrompts, notifier } from './server/notify.js';
import { sessions } from './server/auth.js';

const PATTERN = { id: 'p1', name: 'Saying yes too fast', trigger: 'Someone asks a favour', sign: 'I answer straight away', moves: ['Said yes'], need: '', cost: 'SECRETCOST', tries: ['Let me check and tell you tomorrow'], people: true };
const DAY = '2026-12-24', today = clockIn('Europe/London').today;
const seeded = (key = DAY) => { const s = L.newState(); s.patterns.push(structuredClone(PATTERN)); s.focus = 'p1'; s.days[key] = L.newDay();
  s.days[key].intent = { pattern: 'p1', when: 'Evening', use: 0 }; s.days[key].reflect = { ...L.newReflect('p1'), kinds: ['People'], where: ['Evening'], came: 'yes', about: 'no', did: [L.USED], saw: 'SECRETSAW', note: 'Go slowly', done: true }; return s; };

test('patterns and evening notes survive saving, and older plans still open', () => {
  const s = seeded(); assert.deepEqual(L.sanitize(JSON.parse(JSON.stringify(s))), s); assert.deepEqual(apply(L.newState(), diff(L.newState(), s)), s);
  const old = L.sanitize({ v: 1, usual: 20, templates: {}, days: { [DAY]: { items: [] } }, later: [] });
  assert.deepEqual(old.patterns, []); assert.equal(old.share, false); assert.deepEqual(old.prompts, L.PROMPTS); assert.equal(old.days[DAY].reflect, null);
});
test('hostile pattern data is dropped', () => {
  const s = L.sanitize({ v: 1, days: { [DAY]: { reflect: { kinds: ['<b>', 'People'], came: 'x', saw: 'a'.repeat(9999), did: 5 }, intent: 'x' } }, patterns: [null, { id: 'a' }, { id: 'b', name: 'B', tries: 'no' }], focus: 'zzz', share: 'yes', prompts: { morning: '99:99', evening: '' } });
  assert.equal(s.patterns.length, 1); assert.equal(s.focus, ''); assert.equal(s.share, false); assert.deepEqual(s.prompts, { morning: '08:00', evening: '' });
  const r = s.days[DAY].reflect; assert.deepEqual(r.kinds, ['People']); assert.equal(r.came, ''); assert.equal(r.saw.length, 500); assert.deepEqual(r.did, []); assert.equal(s.days[DAY].intent, null);
});
test('notes from two devices are both kept', () => {
  const base = seeded(), a = structuredClone(base), b = structuredClone(base);
  a.days[DAY].signs = ['Skipped a meal']; b.days['2026-12-23'] = { ...L.newDay(), reflect: { ...L.newReflect('p1'), note: 'Other', done: true } }; b.prompts.evening = '21:00';
  const both = apply(apply(base, diff(base, a)), diff(base, b));
  assert.deepEqual(both.days[DAY].signs, ['Skipped a meal']); assert.equal(both.days['2026-12-23'].reflect.note, 'Other'); assert.equal(both.prompts.evening, '21:00');
});
test('looking back counts only finished evenings', () => {
  const s = seeded(); s.days['2026-12-23'] = { ...L.newDay(), reflect: { ...L.newReflect('p1'), kinds: ['People', 'Starting'], came: 'no', done: true } };
  s.days['2026-12-22'] = { ...L.newDay(), reflect: { ...L.newReflect('p1'), kinds: ['People'], came: 'yes' } };
  const w = L.lookBack(s, DAY); assert.equal(w.evenings, 2); assert.deepEqual(w.kinds, [['People', 2], ['Starting', 1]]); assert.equal(w.asked, 2); assert.equal(w.came, 1); assert.equal(w.used, 1); assert.deepEqual(w.about, { yes: 0, no: 1, unsure: 0 });
  assert.equal(L.lastNote(s, '2026-12-25').note, 'Go slowly'); assert.equal(L.lastNote(s, '2026-12-29'), null);
});
test('prompts come at the chosen times, once, and stop when answered or turned off', () => {
  const s = L.newState(), at = (t) => duePrompts(s, { today: DAY, minutes: L.toMin(t) });
  assert.deepEqual(at('07:59'), []); assert.deepEqual(at('08:00'), ['morning']); assert.deepEqual(at('09:00'), []); assert.deepEqual(at('20:30'), ['evening']);
  s.days[DAY] = seeded().days[DAY]; assert.deepEqual([...at('08:00'), ...at('20:30')], []); delete s.days[DAY]; s.prompts.morning = ''; assert.deepEqual(at('08:00'), []);
});
test('prompts and breaks reach the device once and give nothing private away', async () => {
  const db = openDb(':memory:'), plan = planStore(db), out = [], s = sessions(db), id = s.open();
  const n = notifier(db, plan, { publicUrl: 'https://planner.example', send: async (_, b) => { out.push(JSON.parse(b)); } });
  n.add({ subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }, zone: 'Europe/London' }, s.key(id));
  plan.change(() => { const x = seeded('2026-12-20'); x.days[DAY] = L.newDay(); x.days[DAY].items = [{ id: 'b', name: 'Short break', kind: 'rest', base: 1, extras: [], start: '18:00', end: '18:20', status: 'resting', back: true }]; return x; });
  for (const t of ['08:00', '08:01', '18:19', '18:20', '18:21', '20:30', '20:31']) await n.tick(new Date(`${DAY}T${t}:00Z`));
  assert.deepEqual(out.map((o) => o.title), ['Ready to start the day?', 'Your break is up', 'Time to look back']); assert.deepEqual(out.map((o) => o.open), ['morning', undefined, 'evening']);
  assert.ok(!/Saying yes|SECRET|tomorrow/.test(JSON.stringify(out)));
  assert.deepEqual(dueBacks({ days: { [DAY]: { items: [{ back: true, status: 'done', end: '18:20' }] } } }, { today: DAY, minutes: 1100 }), []);
});
test('assistants see nothing private unless sharing is on', async () => {
  const plan = planStore(openDb(':memory:')); plan.change(() => seeded(today));
  const open = async () => { const c = new Client({ name: 't', version: '1' }), [x, y] = InMemoryTransport.createLinkedPair(); await buildMcp(plan, 'Europe/London').connect(x); await c.connect(y); return c; };
  const c = await open(), off = await c.callTool({ name: 'get_reflections', arguments: {} }); assert.ok(off.isError); assert.match(JSON.stringify(off), /turned off/);
  const answers = [await c.callTool({ name: 'get_day', arguments: {} }), await c.callTool({ name: 'get_week', arguments: {} }), await c.callTool({ name: 'review_day', arguments: { finished: true } }), await c.callTool({ name: 'undo_last_save', arguments: {} })];
  assert.ok(!/SECRET|Saying yes|Go slowly|favour/.test(JSON.stringify(answers))); assert.equal(plan.read().state.days[today].reflect.saw, 'SECRETSAW');
  plan.change((s) => { s.share = true; return s; });
  const d = await open(); assert.match(JSON.stringify(await d.callTool({ name: 'get_reflections', arguments: {} })), /SECRETSAW/);
  plan.change((s) => { s.share = false; return s; }); assert.ok(!/SECRET/.test(JSON.stringify(await d.callTool({ name: 'get_reflections', arguments: {} }))));
});
