import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from './app/logic.js';
let n = 0;
const it = (name, start, end, base, kind = 'do', more = {}) => ({ id: 'i' + ++n, name, start, end, base, extras: [], kind, ...more });
const day = (...items) => ({ ...L.newDay(), items });
const board = () => day(it('Travel in', '08:30', '09:15', 3), it('Team meeting', '09:30', '10:45', 5), it('Quiet room', '11:00', '11:30', 2, 'rest'),
  it('Focused work', '11:30', '13:00', 3), it('Lunch', '13:00', '14:00', 2, 'rest'), it('Video call', '14:00', '15:00', 4), it('Supermarket', '17:00', '18:00', 5));

test('check-in sets the budget', () => {
  assert.equal(L.budgetFrom({ sleep: 1, yesterday: 1, noise: 1, food: 0 }, 20), 18);
  assert.equal(L.budgetFrom({ sleep: 0, yesterday: 2, noise: 2, food: 2 }, 5), 1);
});
test('the design board day ends with 2 left', () => {
  assert.deepEqual(L.run(board().items, 18).map((r) => r.after), [15, 10, 12, 9, 11, 7, 2]);
});
test('energy now is part-way through the current activity', () => {
  assert.equal(L.energyAt(board().items, 18, L.toMin('14:30')), 9);
  assert.equal(L.energyAt(board().items, 18, 0), 18);
});
test('suggests a rest in the first gap after 6 points', () => {
  const d = day(it('A', '09:00', '10:00', 6), it('B', '11:00', '12:00', 3));
  assert.deepEqual(L.suggestRest(d, -1), { type: 'gap', after: d.items[0].id, start: '10:00', end: '10:30' });
  assert.equal(L.suggestRest(d, L.toMin('10:50')), null);
  d.dismissed = [d.items[0].id];
  assert.equal(L.suggestRest(d, -1), null);
});
test('suggests after two hours even when cheap', () => {
  assert.equal(L.suggestRest(day(it('A', '09:00', '11:00', 1), it('B', '12:00', '13:00', 1)), -1).start, '11:00');
});
test('no suggestion when a rest is already next', () => {
  assert.equal(L.suggestRest(day(it('A', '09:00', '11:00', 6), it('R', '12:00', '13:00', 2, 'rest'), it('B', '14:00', '15:00', 1)), -1), null);
});
test('suggests a rest before the day runs thin', () => {
  const d = board();
  assert.deepEqual(L.suggestRest(d, -1, 18), { type: 'gap', after: d.items[5].id, start: '15:00', end: '15:30' });
  assert.equal(L.suggestRest(d, -1, 40), null);
});
test('says when there is no room to rest', () => {
  assert.deepEqual(L.suggestRest(day(it('A', '09:00', '10:00', 6), it('B', '10:00', '11:00', 2)), -1), { type: 'tight', from: 'A', to: 'B' });
});
test('overlapping activities do not create a false gap', () => {
  assert.equal(L.suggestRest(day(it('Long', '09:00', '13:00', 6), it('Short', '09:30', '10:00', 1), it('C', '12:00', '14:00', 1)), -1).type, 'tight');
});
test('skipped rest gives nothing; felt changes the cost', () => {
  assert.equal(L.change(it('R', '09:00', '10:00', 2, 'rest', { status: 'skipped' })), 0);
  assert.equal(L.change(it('A', '09:00', '10:00', 3, 'do', { extras: ['Travel'], felt: 1 })), -5);
});
test('learns only after three matching answers', () => {
  const h = (...f) => ({ base: 5, history: f.map((felt, i) => ({ id: '' + i, felt })) });
  assert.equal(L.lesson(h(1, 1)), null);
  assert.equal(L.lesson(h(1, 0, 1)), null);
  assert.deepEqual(L.lesson(h(0, 1, 1, 1)), { felt: 1, to: 6 });
  assert.equal(L.lesson({ ...h(-1, -1, -1), base: 1 }), null);
});
test('three heavy days lower tomorrow to 12', () => {
  const s = L.newState();
  for (const k of ['2026-12-31', '2027-01-01', '2027-01-02']) s.days[k] = day(it('A', '09:00', '10:00', 18));
  const w = L.week(s, '2027-01-02');
  assert.equal(w.streak, 3); assert.equal(w.limit, 12); assert.equal(w.days[0].key, '2026-12-27');
});
test('dates survive month ends and clock changes', () => {
  assert.equal(L.shift('2027-03-27', 2), '2027-03-29');
  assert.equal(L.shift('2026-12-31', 1), '2027-01-01');
});
test('backup round-trips, and bad ones are refused or cleaned', () => {
  const s = L.newState(); s.days['2026-12-24'] = board();
  assert.deepEqual(L.sanitize(JSON.parse(JSON.stringify(s))), s);
  assert.throws(() => L.sanitize({ hello: 1 }));
  const c = L.sanitize({ v: 1, usual: 'x', days: { '2026-12-24': { items: [{ name: 'A', start: '"><b>', end: '10:00' }] }, '__proto__x': {} } });
  assert.equal(c.days['2026-12-24'].items.length, 0); assert.equal(c.usual, 20);
});
test('suggests moving the costliest activity, later one on a tie', () => {
  assert.equal(L.costliestAhead(board().items, -1).name, 'Supermarket');
  assert.equal(L.costliestAhead(board().items, L.toMin('18:30')), null);
});
test('a run of full days that ended yesterday gives advice for today', () => {
  const s = L.newState();
  for (const k of ['2027-01-01', '2027-01-02']) s.days[k] = day(it('A', '09:00', '10:00', 18));
  s.days['2027-01-03'] = day(it('B', '09:00', '10:00', 4));
  const w = L.week(s, '2027-01-03');
  assert.deepEqual([w.streak, w.limit, w.limitDay], [2, 15, '2027-01-03']);
  assert.equal(L.week(s, '2027-01-02').limitDay, '2027-01-03');
  assert.equal(L.week(s, '2027-01-04').limit, null);
});
