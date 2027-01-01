// The plan as separate pieces, so two devices only overwrite the pieces they both changed.
import { newState, newDay, sanitize } from './logic.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const PARTS = ['check', 'quiet', 'reviewed', 'signs', 'dismissed', 'intent', 'reflect'];
const EMPTY = newDay();

export function flatten(state) {
  const out = new Map([['usual', state.usual], ['focus', state.focus], ['share', state.share], ['prompts', state.prompts]]);
  for (const p of state.patterns) out.set('p|' + p.id, p);
  for (const g of state.goals) out.set('g|' + g.id, g);
  for (const [k, t] of Object.entries(state.templates)) out.set('t|' + k, t);
  for (const l of state.later) out.set('l|' + l.id, l);
  for (const [k, d] of Object.entries(state.days)) {
    for (const p of PARTS) if (!same(d[p], EMPTY[p])) out.set(`d|${k}|${p}`, d[p]);
    for (const m of d.marks) out.set(`m|${k}|${m.goal}`, m);
    for (const i of d.items) out.set(`i|${k}|${i.id}`, i);
  }
  return out;
}

function build(flat) {
  const raw = { ...newState(), templates: [], days: Object.create(null) };
  const day = (k) => raw.days[k] || (raw.days[k] = newDay());
  for (const [key, v] of flat) {
    const [type, a, b] = key.split('|');
    if (['usual', 'focus', 'share', 'prompts'].includes(key)) raw[key] = v;
    else if (type === 'p') raw.patterns.push(v);
    else if (type === 'g') raw.goals.push(v);
    else if (type === 'm') day(a).marks.push(v);
    else if (type === 't') raw.templates.push(v);
    else if (type === 'l') raw.later.push(v);
    else if (type === 'd' && PARTS.includes(b)) day(a)[b] = v;
    else if (type === 'i') day(a).items.push(v);
  }
  return sanitize(raw);
}

// { key: value }, where null means the piece was removed.
export function diff(from, to) {
  const a = flatten(sanitize(from)), b = flatten(sanitize(to)), out = {};
  for (const [k, v] of b) if (!same(a.get(k), v)) out[k] = v;
  for (const k of a.keys()) if (!b.has(k)) out[k] = null;
  return out;
}

export function apply(state, changes) {
  const flat = flatten(sanitize(state));
  for (const [k, v] of Object.entries(changes)) if (v === null) flat.delete(k); else flat.set(k, v);
  return build(flat);
}
