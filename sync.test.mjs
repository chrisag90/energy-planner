import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from './app/logic.js';
import { diff, apply } from './app/sync.js';
const K = '2026-12-24';
const item = (id, name, more = {}) => ({ id, name, kind: 'do', base: 3, extras: [], start: '09:00', end: '10:00', ...more });
const start = () => { const s = L.newState(); L.putItem(s, K, item('a', 'Work')); s.days[K].check = { sleep: 1, yesterday: 1, noise: 0, food: 0 }; return L.sanitize(s); };
const clone = structuredClone;

test('applying a diff gives the other state', () => {
  const a = start(), b = clone(a);
  b.usual = 18; b.days[K].quiet = true; L.putItem(b, '2026-12-25', item('b', 'Lunch | with Sam')); L.sendLater(b, K, b.days[K].items[0], 'l1');
  assert.deepEqual(diff(apply(a, diff(a, b)), b), {});
  assert.deepEqual(diff(a, a), {});
});
test('edits made in two places are both kept', () => {
  const base = start(), phone = clone(base), agent = clone(base);
  L.putItem(phone, K, item('p', 'Shop')); L.putItem(agent, K, item('g', 'Dentist'));
  const merged = apply(agent, diff(base, phone));
  assert.deepEqual(merged.days[K].items.map((i) => i.id).sort(), ['a', 'g', 'p']);
});
test('a device that has not heard about a removal does not bring it back', () => {
  const base = start(), server = clone(base); server.days[K].items = [];
  assert.equal(apply(server, diff(base, clone(base))).days[K].items.length, 0);
});
test('first sign-in adds this device to what the server has', () => {
  const server = start(); server.usual = 15;
  const phone = L.newState(); L.putItem(phone, K, item('p', 'Shop'));
  const merged = apply(server, diff(L.newState(), phone));
  assert.equal(merged.days[K].items.length, 2); assert.equal(merged.usual, 15);
});
test('hostile keys and values are dropped', () => {
  const s = apply(start(), JSON.parse('{"i|__proto__|x":{"name":"x"},"t|__proto__":{"name":"ok","base":999},"d|nope|check":{},"zzz":1,"i|2026-12-24|q":{"name":"<b>","start":"25:00","end":"26:00"}}'));
  assert.deepEqual(Object.keys(s.days), [K]); assert.equal(s.templates.ok.base, 10); assert.equal({}.name, undefined); assert.equal(s.days[K].items.length, 1);
});
