import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as L from './app/logic.js';
import { diff, apply } from './app/sync.js';
import { openDb, planStore } from './server/db.js';
import { buildMcp, clockIn } from './server/mcp.js';

const DAY = '2026-12-24', today = clockIn('Europe/London').today;
const goal = (id, name, more = {}) => ({ id, name, good: '', why: '', aim: 7, paused: false, ...more });
const seeded = (key = DAY) => { const s = L.newState(); s.goals.push(goal('g|1', 'SECRETGOAL', { aim: 3 }), goal('g2', 'Up on time')); L.setMark(s, key, 'g|1', { mark: 'yes', note: 'SECRETNOTE' }); return s; };

test('goals and check-ins survive saving and syncing, and older plans still open', () => {
  const s = seeded(); assert.deepEqual(L.sanitize(JSON.parse(JSON.stringify(s))), s); assert.deepEqual(apply(L.newState(), diff(L.newState(), s)), s);
  const old = L.sanitize({ v: 1, days: { [DAY]: { items: [] } } }); assert.deepEqual(old.goals, []); assert.deepEqual(old.days[DAY].marks, []);
});
test('check-ins for different goals on two devices are both kept', () => {
  const base = seeded(), a = structuredClone(base), b = structuredClone(base);
  L.setMark(a, DAY, 'g2', { mark: 'no' }); L.setMark(b, DAY, 'g|1', { mark: 'bit' });
  const both = apply(apply(base, diff(base, a)), diff(base, b));
  assert.equal(L.markOf(both, DAY, 'g2').mark, 'no'); assert.deepEqual(L.markOf(both, DAY, 'g|1'), { goal: 'g|1', mark: 'bit', note: 'SECRETNOTE' });
});
test('clearing an answer keeps its note, and clearing both removes the check-in', () => {
  const s = seeded(); L.setMark(s, DAY, 'g|1', { mark: '' }); assert.equal(s.days[DAY].marks[0].note, 'SECRETNOTE'); assert.equal(L.unmarked(s, DAY), 2);
  L.setMark(s, DAY, 'g|1', { note: '' }); assert.deepEqual(s.days[DAY].marks, []);
});
test('counts cover the last seven days, and paused goals are not asked about', () => {
  const s = seeded(); L.setMark(s, L.shift(DAY, -6), 'g|1', { mark: 'yes' }); L.setMark(s, L.shift(DAY, -7), 'g|1', { mark: 'yes' }); L.setMark(s, L.shift(DAY, -1), 'g|1', { mark: 'bit' });
  assert.deepEqual(L.countMarks(L.goalDays(s, 'g|1', DAY)), { yes: 2, bit: 1, no: 0 });
  assert.equal(L.unmarked(s, DAY), 1); s.goals[1].paused = true; assert.equal(L.unmarked(s, DAY), 0);
});
test('hostile goal data is dropped, and removing a goal removes its check-ins', () => {
  const s = L.sanitize({ v: 1, goals: [null, { id: 'a' }, { id: 'b', name: 'B', aim: 99, paused: 'yes' }, { id: 'b', name: 'Again' }], days: { [DAY]: { marks: [null, { goal: 'b', mark: '<b>' }, { goal: 'b', mark: 'no', note: 'a'.repeat(9999) }, { goal: 'b', mark: 'yes' }, { goal: 'zzz', mark: 'yes' }] } } });
  assert.deepEqual(s.goals, [goal('b', 'B')]); assert.equal(s.days[DAY].marks.length, 1); assert.equal(s.days[DAY].marks[0].note.length, 500);
  s.goals = []; assert.deepEqual(L.sanitize(s).days[DAY].marks, []);
});
test('assistants see goals only while sharing is on', async () => {
  const plan = planStore(openDb(':memory:')); plan.change(() => seeded(today));
  const open = async () => { const c = new Client({ name: 't', version: '1' }), [x, y] = InMemoryTransport.createLinkedPair(); await buildMcp(plan, 'Europe/London').connect(x); await c.connect(y); return c; };
  const c = await open(); for (const name of ['get_day', 'get_week']) assert.ok(!/SECRET/.test(JSON.stringify(await c.callTool({ name, arguments: {} }))));
  plan.change((s) => { s.share = true; return s; });
  const text = JSON.stringify(await (await open()).callTool({ name: 'get_reflections', arguments: {} })); assert.match(text, /SECRETGOAL/); assert.match(text, /SECRETNOTE/);
});
