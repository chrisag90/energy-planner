import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as L from './app/logic.js';
import { openDb, planStore } from './server/db.js';
import { buildMcp, clockIn, lookDay } from './server/mcp.js';

const today = () => clockIn('Europe/London').today;
async function open(share = true) {
  const plan = planStore(openDb(':memory:')); plan.change((s) => { s.share = share; return s; });
  const c = new Client({ name: 't', version: '1' }), [x, y] = InMemoryTransport.createLinkedPair(); await buildMcp(plan, 'Europe/London').connect(x); await c.connect(y);
  const call = async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
  return { plan, c, call, state: () => plan.read().state };
}
const latest = () => lookDay(clockIn('Europe/London'));

test('add, answer, pause and delete goals, and undo', async () => {
  const { call, state } = await open();
  const g = (await call('save_goal', { name: 'Up on time', days_a_week: 5, counts_as_yes: 'Up by 6:30' })).goals[0]; assert.equal(g.days_a_week, 5);
  await call('save_goal', { name: 'See friends' });
  const r = await call('record_goals', { answers: [{ id: g.id, answer: 'a bit', note: 'Ten minutes late' }] });
  assert.deepEqual(r.answers, [{ goal: 'Up on time', answer: 'a bit', note: 'Ten minutes late' }]); assert.deepEqual(r.not_answered, ['See friends']); assert.equal(L.markOf(state(), latest(), g.id).mark, 'bit');
  await call('record_goals', { answers: [{ id: g.id, answer: 'yes' }] }); assert.deepEqual(L.markOf(state(), latest(), g.id), { goal: g.id, mark: 'yes', note: 'Ten minutes late' });
  await call('record_goals', { date: L.shift(latest(), -7), answers: [{ id: g.id, answer: 'yes' }] });
  assert.match((await call('record_goals', { date: L.shift(latest(), -8), answers: [{ id: g.id, answer: 'yes' }] })).error, /Nothing was saved/);
  assert.match((await call('record_goals', { date: L.shift(today(), 1), answers: [{ id: g.id, answer: 'yes' }] })).error, /Nothing was saved/);
  const got = (await call('get_goals', { days: 30 })).goals[0]; assert.deepEqual(got.last_seven_days, { yes: 1, a_bit: 0, no: 0 }); assert.equal(got.history.length, 2);
  // One wrong id stops the whole check-in.
  assert.match((await call('record_goals', { answers: [{ id: g.id, answer: 'no' }, { id: 'nope', answer: 'no' }] })).error, /No goal with id nope/); assert.equal(L.markOf(state(), latest(), g.id).mark, 'yes');
  const p = await call('save_goal', { id: g.id, paused: true }); assert.equal(p.goals[0].paused, true); assert.equal(p.goals[0].counts_as_yes, 'Up by 6:30');
  const before = state(); await call('delete_goal', { id: g.id }); assert.equal(state().goals.length, 1); assert.deepEqual(state().days[latest()].marks, []);
  await call('undo_last_save'); assert.deepEqual(state().days[latest()].marks, before.days[latest()].marks); assert.equal(state().goals.length, 2);
  assert.match((await call('save_goal', {})).error, /needs a name/); assert.match((await call('save_goal', { id: 'nope', name: 'x' })).error, /No goal/);
});
test('add a pattern, get ready, look back, switch and delete', async () => {
  const { call, state } = await open();
  assert.match((await call('prepare_morning', {})).error, /not working on/); assert.match((await call('save_pattern', { name: 'x' })).error, /something to do instead/);
  const a = await call('save_pattern', { name: 'Saying yes too fast', do_instead: ['Let me check', 'Take a break'], usually_do: ['Said yes'] }), id = a.working_on; assert.equal(a.patterns[0].id, id);
  assert.equal((await call('prepare_morning', { likely_when: 'Evening', plan: 2 })).this_morning.plan, 'Take a break'); assert.equal(state().days[today()].intent.use, 1);
  await call('record_evening', { pattern_came_up: 'yes', did: [L.USED], friction: ['People'], signs: ['Skipped a meal'], note_for_tomorrow: 'Go slowly' });
  const e = await call('record_evening', { finished: true }); assert.equal(e.evening.note, 'Go slowly'); assert.equal(e.evening.pattern, id); assert.equal(e.evening.done, true); assert.deepEqual(e.signs, ['Skipped a meal']);
  const g = await call('get_patterns'); assert.equal(g.last_seven_days.came_up, '1 of 1'); assert.equal(g.last_seven_days.used_plan, 1);
  await call('save_pattern', { id, trigger: 'A favour' }); assert.deepEqual(state().patterns[0].tries, ['Let me check', 'Take a break']); assert.ok(state().days[today()].intent);
  await call('save_pattern', { name: 'Hiding away', do_instead: ['Send one message'] }); assert.notEqual(state().focus, id); assert.equal(state().days[today()].intent, null);
  await call('choose_pattern', { id }); assert.equal(state().focus, id); await call('choose_pattern'); assert.equal(state().focus, '');
  await call('prepare_morning', { just_notice: true }); assert.equal(state().days[today()].intent.pattern, '');
  await call('choose_pattern', { id }); await call('delete_pattern', { id }); assert.equal(state().focus, ''); assert.equal(state().patterns.length, 1); assert.equal(state().days[latest()].reflect.note, 'Go slowly');
});
test('start, finish, move and skip rests', async () => {
  const { plan, call, state } = await open(false), rest = (id, more) => ({ id, name: 'Lie down', kind: 'rest', base: 2, extras: [], start: '12:00', end: '12:30', ...more });
  plan.change((s) => { s.days[today()] = L.newDay(); s.days[today()].items = [rest('a'), rest('b'), rest('c'), rest('w', { kind: 'do' })]; return s; });
  const status = (id) => state().days[today()].items.find((i) => i.id === id)?.status;
  await call('manage_rest', { action: 'start', id: 'a' }); assert.equal(status('a'), 'resting');
  assert.match((await call('manage_rest', { action: 'start_now' })).error, /already under way/); assert.match((await call('manage_rest', { action: 'start', id: 'b' })).error, /already under way/);
  await call('manage_rest', { action: 'finish' }); assert.equal(status('a'), 'done'); assert.match((await call('manage_rest', { action: 'finish' })).error, /No rest is under way/);
  await call('manage_rest', { action: 'skip', id: 'b' }); assert.equal(status('b'), 'skipped'); assert.match((await call('manage_rest', { action: 'snooze', id: 'b' })).error, /already skipped/);
  await call('manage_rest', { action: 'snooze', id: 'c' }); const c = state().days[today()].items.find((i) => i.id === 'c'); assert.ok(c.start !== '12:00' && c.start < c.end);
  assert.match((await call('manage_rest', { action: 'skip', id: 'w' })).error, /No rest with id w/); assert.match((await call('manage_rest', { action: 'skip' })).error, /Give the id/);
  await call('manage_rest', { action: 'start_now', minutes: 20, come_back: true }); const n = state().days[today()].items.find((i) => i.status === 'resting'); assert.equal(n.name, 'Short break'); assert.equal(n.back, true);
});
test('settings, declined rests and cleared scores', async () => {
  const { call, state } = await open(false), date = L.shift(today(), 1);
  assert.deepEqual(await call('change_settings', { usual_day: 18, morning_prompt: 'off', evening_prompt: '21:15' }), { saved: true, usual_day: 18, morning_prompt: 'off', evening_prompt: '21:15', sharing: false });
  assert.equal((await call('get_settings')).usual_day, 18); assert.ok((await call('change_settings', { evening_prompt: '25:00' })).error); assert.equal(state().prompts.evening, '21:15');
  await call('change_settings', { sharing: true }); assert.equal(state().share, false);
  const d = await call('save_plan', { date, add: [{ name: 'Work', start: '09:00', end: '12:00', points: 7 }, { name: 'Shop', start: '14:00', end: '15:00', points: 2 }] }); assert.ok(d.rest_advice);
  assert.equal((await call('save_plan', { date, decline_rest_advice: true })).rest_advice, undefined); assert.match((await call('save_plan', { date, decline_rest_advice: true })).error, /no suggested rest/);
  const t = await call('save_plan', { date: today(), add: [{ name: 'Gym', start: '00:10', end: '00:20', points: 3 }] }), id = t.activities[0].id;
  await call('review_day', { date: today(), costs: [{ id, cost: 'more' }] }); assert.equal(state().days[today()].items[0].felt, 1);
  await call('review_day', { date: today(), costs: [{ id, cost: 'not scored' }] }); assert.equal(state().days[today()].items[0].felt, undefined);
});
test('every private tool refuses while sharing is off, and changes nothing', async () => {
  const { plan, c, call, state } = await open(); const g = (await call('save_goal', { name: 'SECRETGOAL' })).goals[0].id, p = (await call('save_pattern', { name: 'SECRETPATTERN', do_instead: ['x'] })).working_on;
  plan.change((s) => { s.share = false; return s; }); const before = state();
  const tries = { get_goals: {}, get_patterns: {}, get_reflections: {}, record_goals: { answers: [{ id: g, answer: 'yes' }] }, save_goal: { name: 'x' }, delete_goal: { id: g }, save_pattern: { name: 'x', do_instead: ['y'] }, choose_pattern: {}, delete_pattern: { id: p }, prepare_morning: { just_notice: true }, record_evening: { finished: true } };
  const { tools } = await c.listTools(); assert.deepEqual(tools.filter((t) => /Needs sharing/.test(t.description)).map((t) => t.name).sort(), Object.keys(tries).sort());
  for (const [name, args] of Object.entries(tries)) { const r = await call(name, args); assert.match(r.error || '', /Sharing is turned off/, name); assert.ok(!/SECRET/.test(r.error)); }
  assert.deepEqual(state(), before);
  for (const name of ['get_day', 'get_week', 'get_settings', 'undo_last_save']) assert.ok(!/SECRET/.test(JSON.stringify(await call(name))), name);
});
test('before 4am, the day just gone is still the latest', () => {
  assert.equal(lookDay({ today: '2027-01-01', minutes: 239 }), '2026-12-31'); assert.equal(lookDay({ today: '2027-01-01', minutes: 240 }), '2027-01-01');
});
