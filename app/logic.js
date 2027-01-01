// Pure rules: no DOM, no storage. Times are "HH:MM", days are "YYYY-MM-DD" in local time.
export const QUESTIONS = [
  { id: 'sleep', text: 'How did you sleep?', options: [['Badly', -4], ['Okay', 0], ['Well', 2]] },
  { id: 'yesterday', text: 'How full was yesterday?', options: [['Light', 0], ['Normal', 0], ['Heavy', -3]] },
  { id: 'noise', text: 'Noise and light right now?', options: [['Fine', 0], ['A bit much', -2], ['Too much', -5]] },
  { id: 'food', text: 'Eaten and had a drink?', options: [['Both', 0], ['One', -1], ['Not yet', -2]] },
];
export const EXTRAS = ['Noise or light', 'Other people', 'Masking', 'Travel', 'Somewhere new', 'Uncertain plan'];
export const SIGNS = ['Noise felt too much', 'Skipped a meal', 'Shorter replies', "Couldn't settle"];
export const FACTS = ['Cancelled something', "Couldn't start something", 'Stayed up late', 'Rushed or ran late', 'Hid away for a while', 'Something went well'];
export const FRICTION = ['Starting', 'Switching', 'People', 'Noise or light', 'Change of plan', 'Too much at once'];
export const USED = 'Used my plan', ELSE = 'Something else';
export const MARKS = ['yes', 'bit', 'no'];
export const PROMPTS = { morning: '08:00', evening: '20:30' };
export const HEAVY = 0.85;
const REST_AFTER_POINTS = 6, REST_AFTER_MINS = 120, MIN_GAP = 15, THIN = 0.2;

const pad = (n) => String(n).padStart(2, '0');
export const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const toTime = (n) => { const c = Math.max(0, Math.min(1439, Math.round(n))); return pad(Math.floor(c / 60)) + ':' + pad(c % 60); };
export const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const keyDate = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
export const shift = (k, n) => { const d = keyDate(k); d.setDate(d.getDate() + n); return dateKey(d); };
export const tplKey = (name) => name.trim().toLowerCase();

export const newState = () => ({ v: 1, usual: 20, templates: {}, days: {}, later: [], patterns: [], goals: [], focus: '', prompts: { ...PROMPTS }, share: false });
export const newDay = () => ({ check: null, quiet: false, items: [], signs: [], dismissed: [], reviewed: false, intent: null, reflect: null, marks: [] });
// The evening look back. `came` is whether the pattern being worked on showed up.
export const newReflect = (pattern = '') => ({ pattern, facts: [], where: [], kinds: [], came: '', saw: '', about: '', did: [], next: '', note: '', done: false });
export const focusOf = (state) => state.patterns.find((p) => p.id === state.focus) || null;

export const budgetFrom = (check, usual) =>
  Math.max(1, QUESTIONS.reduce((n, q) => n + q.options[check[q.id]][1], usual));
export const budgetOf = (state, key) => {
  const day = state.days[key];
  return day && day.check ? budgetFrom(day.check, state.usual) : state.usual;
};

// Change in energy: negative for activities, positive for rest. A skipped rest gives nothing.
export const change = (it) => it.kind === 'rest'
  ? (it.status === 'skipped' ? 0 : it.base)
  : -Math.max(0, it.base + it.extras.length + (it.felt || 0));
export const sorted = (items) => [...items].sort((a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end));
export const spent = (day) => Math.max(0, -day.items.reduce((n, it) => n + change(it), 0));

export function run(items, budget) {
  let e = budget;
  return sorted(items).map((it) => { const before = e; e += change(it); return { it, before, after: e }; });
}

export function energyAt(items, budget, now) {
  return Math.round(items.reduce((e, it) => {
    const s = toMin(it.start), f = toMin(it.end);
    const share = now >= f ? 1 : now <= s ? 0 : (now - s) / (f - s);
    return e + change(it) * share;
  }, budget));
}

// First useful gap for a rest, or a stretch with no gap at all. `now` is minutes, or -1 for a future day.
// Also suggests one before anything that would leave under a fifth of the day's points.
export function suggestRest(day, now, budget = Infinity) {
  const list = sorted(day.items.filter((i) => i.status !== 'skipped'));
  let points = 0, mins = 0, end = 0, tight = null, from = null, energy = budget;
  for (let i = 0; i < list.length - 1; i++) {
    const it = list[i], next = list[i + 1];
    end = Math.max(end, toMin(it.end));
    energy += change(it);
    if (it.kind === 'rest') { points = 0; mins = 0; from = null; continue; }
    from = from || it.name;
    points -= change(it);
    mins += toMin(it.end) - toMin(it.start);
    const thin = energy + change(next) < budget * THIN;
    if (next.kind === 'rest' || (points < REST_AFTER_POINTS && mins < REST_AFTER_MINS && !thin)) continue;
    const start = Math.max(end, now), gap = toMin(next.start) - start;
    if (gap >= MIN_GAP) {
      if (day.dismissed.includes(it.id)) { points = 0; mins = 0; from = null; continue; }
      return { type: 'gap', after: it.id, start: toTime(start), end: toTime(start + Math.min(30, gap)) };
    }
    if (!tight && !(thin && points < REST_AFTER_POINTS && mins < REST_AFTER_MINS) && toMin(next.start) - end < MIN_GAP && toMin(next.start) > now) tight = { type: 'tight', from, to: next.name };
  }
  return tight;
}

export const costliestAhead = (items, now) =>
  sorted(items).reverse().filter((i) => i.kind === 'do' && toMin(i.start) > now).sort((a, b) => change(a) - change(b))[0] || null;

// Three matching answers in a row means the saved estimate is probably wrong.
export function lesson(tpl) {
  const last = (tpl.history || []).slice(-3);
  if (last.length < 3 || !last[0].felt || last.some((h) => h.felt !== last[0].felt)) return null;
  const to = tpl.base + last[0].felt;
  return to < 1 ? null : { felt: last[0].felt, to };
}

export const ratio = (state, key) => {
  const d = state.days[key];
  return d && d.items.length ? spent(d) / budgetOf(state, key) : null;
};
export function week(state, today) {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const key = shift(today, -i), d = state.days[key], r = ratio(state, key);
    days.push({ key, known: r !== null, used: r === null ? 0 : spent(d), budget: budgetOf(state, key), heavy: r !== null && r >= HEAVY });
  }
  // A run that ended yesterday still matters: tiredness lags, so the advice is then about today.
  const last = days[6].heavy ? 6 : 5;
  let streak = 0;
  for (let i = last; i >= 0 && days[i].heavy; i--) streak++;
  const limit = streak >= 3 ? 0.6 : streak === 2 ? 0.75 : null;
  return { days, streak, limitDay: last === 6 ? shift(today, 1) : today, limit: limit && Math.max(1, Math.round(state.usual * limit)) };
}

const tally = (lists) => Object.entries(lists.flat().reduce((o, x) => (o[x] = (o[x] || 0) + 1, o), Object.create(null))).sort((a, b) => b[1] - a[1]);
// What keeps coming up over the last `n` days. Counts evenings, and only those that were recorded.
export function lookBack(state, today, n = 7) {
  const all = [];
  for (let i = n - 1; i >= 0; i--) { const key = shift(today, -i), r = state.days[key]?.reflect; if (r?.done) all.push({ key, ...r }); }
  const mine = all.filter((r) => r.pattern && r.pattern === state.focus), came = mine.filter((r) => r.came === 'yes');
  return { evenings: all.length, kinds: tally(all.map((r) => r.kinds)), where: tally(all.map((r) => r.where)), facts: tally(all.map((r) => r.facts)),
    asked: mine.length, came: came.length, used: came.filter((r) => r.did.includes(USED)).length,
    about: { yes: came.filter((r) => r.about === 'yes').length, no: came.filter((r) => r.about === 'no').length, unsure: came.filter((r) => r.about === 'unsure').length } };
}
// The last note left for "tomorrow's you", if it is recent enough to still make sense.
export function lastNote(state, today) {
  for (let i = 1; i <= 3; i++) { const key = shift(today, -i), note = state.days[key]?.reflect?.note; if (note) return { key, note }; }
  return null;
}

// Goals are things to do more of. `aim` is how many days in seven would feel right; only a "yes" counts towards it.
export const activeGoals = (state) => state.goals.filter((g) => !g.paused);
export const markOf = (state, key, goal) => state.days[key]?.marks.find((m) => m.goal === goal) || { goal, mark: '', note: '' };
export const unmarked = (state, key) => activeGoals(state).filter((g) => !markOf(state, key, g.id).mark).length;
export function setMark(state, key, goal, change) {
  const day = state.days[key] || (state.days[key] = newDay()), next = { ...markOf(state, key, goal), ...change }, at = day.marks.findIndex((m) => m.goal === goal);
  if (!next.mark && !next.note) day.marks = day.marks.filter((m) => m.goal !== goal);
  else if (at < 0) day.marks.push(next); else day.marks[at] = next;
}
export function goalDays(state, goal, today, n = 7) {
  const days = [];
  for (let i = n - 1; i >= 0; i--) { const key = shift(today, -i), { mark, note } = markOf(state, key, goal); days.push({ key, mark, note }); }
  return days;
}
export const countMarks = (days) => Object.fromEntries(MARKS.map((m) => [m, days.filter((d) => d.mark === m).length]));

// Edits shared by the app and the server. They change `state` in place.
export const usualRest = (state) => Object.values(state.templates).filter((t) => t.kind === 'rest').sort((a, b) => b.uses - a.uses)[0]
  || { name: 'Quiet rest', kind: 'rest', base: 2, extras: [] };
export function remember(state, it) {
  const k = tplKey(it.name), old = state.templates[k];
  state.templates[k] = { name: it.name, kind: it.kind, base: it.base, extras: [...it.extras], uses: (old?.uses || 0) + 1, history: old && old.base === it.base ? old.history : [] };
}
export function putItem(state, key, it) {
  const day = state.days[key] || (state.days[key] = newDay()), old = day.items.find((i) => i.id === it.id);
  if (old && (old.start !== it.start || old.end !== it.end)) delete it.status;
  day.items = [...day.items.filter((i) => i.id !== it.id), it];
  remember(state, it);
}
// Moves a rest 10 minutes on. It keeps its end time unless that would leave under 10 minutes.
export function snoozeRest(it, now) {
  const start = Math.min(1429, now + 10);
  it.end = toTime(Math.max(toMin(it.end), start + 10)); it.start = toTime(start);
}
export function sendLater(state, key, it, id) {
  state.later.push({ id, name: it.name, kind: it.kind, base: it.base, extras: [...it.extras] });
  state.days[key].items = state.days[key].items.filter((i) => i !== it);
}
export function setFelt(state, it, felt) {
  const t = state.templates[tplKey(it.name)];
  if (felt === undefined) delete it.felt; else it.felt = felt;
  if (!t) return;
  t.history = t.history.filter((h) => h.id !== it.id);
  if (felt !== undefined) t.history.push({ id: it.id, felt });
}

// Imported files are untrusted: rebuild them field by field.
export function sanitize(raw) {
  if (!raw || raw.v !== 1 || typeof raw.days !== 'object' || !raw.days) throw new Error('Not an energy planner backup');
  const int = (v, lo, hi, d) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d;
  const str = (v) => String(v ?? '').slice(0, 80);
  const arr = (v) => Array.isArray(v) ? v : [];
  const time = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const text = (v) => String(v ?? '').slice(0, 500), texts = (v, n) => [...new Set(arr(v).map(str).filter((x) => x.trim()))].slice(0, n), one = (v, of) => of.includes(v) ? v : '';
  const extras = (v) => [...new Set(arr(v).filter((x) => EXTRAS.includes(x)))];
  const base = (o) => ({ name: str(o.name), kind: o.kind === 'rest' ? 'rest' : 'do', base: int(o.base, 1, 10, 3), extras: extras(o.extras) });
  const out = newState();
  out.usual = int(raw.usual, 5, 60, 20);
  out.share = raw.share === true;
  for (const k of Object.keys(PROMPTS)) { const v = raw.prompts?.[k]; if (v === '' || time(v)) out.prompts[k] = v; }
  out.patterns = arr(raw.patterns).filter((p) => p && str(p.id) && str(p.name).trim()).slice(0, 30).map((p) => ({ id: str(p.id), name: str(p.name), trigger: text(p.trigger), sign: text(p.sign),
    moves: texts(p.moves, 3), need: text(p.need), cost: text(p.cost), tries: arr(p.tries).map(text).filter((x) => x.trim()).slice(0, 2), people: p.people === true }));
  const ids = new Set();
  out.goals = arr(raw.goals).filter((g) => g && str(g.id) && str(g.name).trim() && !ids.has(str(g.id)) && ids.add(str(g.id))).slice(0, 30)
    .map((g) => ({ id: str(g.id), name: str(g.name), good: text(g.good), why: text(g.why), aim: int(g.aim, 1, 7, 7), paused: g.paused === true }));
  if (out.patterns.some((p) => p.id === raw.focus)) out.focus = raw.focus;
  for (const t of Object.values(raw.templates || {})) {
    if (!t || !str(t.name).trim()) continue;
    out.templates[tplKey(str(t.name))] = { ...base(t), uses: int(t.uses, 0, 1e6, 1),
      history: arr(t.history).filter(Boolean).map((h) => ({ id: str(h.id), felt: int(h.felt, -1, 1, 0) })).slice(-10) };
  }
  for (const [k, d] of Object.entries(raw.days)) {
    if (!/^\d{4}-\d\d-\d\d$/.test(k) || !d) continue;
    const day = newDay();
    if (d.check && QUESTIONS.every((q) => [0, 1, 2].includes(d.check[q.id]))) day.check = Object.fromEntries(QUESTIONS.map((q) => [q.id, d.check[q.id]]));
    day.quiet = !!d.quiet; day.reviewed = !!d.reviewed;
    day.signs = arr(d.signs).filter((s) => SIGNS.includes(s));
    day.dismissed = arr(d.dismissed).map(str);
    if (d.intent && typeof d.intent === 'object') day.intent = { pattern: str(d.intent.pattern), when: str(d.intent.when), use: int(d.intent.use, 0, 1, 0) };
    if (d.reflect && typeof d.reflect === 'object') {
      const r = d.reflect;
      day.reflect = { pattern: str(r.pattern), facts: arr(r.facts).filter((x) => FACTS.includes(x)), where: texts(r.where, 40), kinds: arr(r.kinds).filter((x) => FRICTION.includes(x)), came: one(r.came, ['yes', 'no', 'unsure']),
        saw: text(r.saw), about: one(r.about, ['yes', 'no', 'unsure']), did: texts(r.did, 8), next: text(r.next), note: text(r.note), done: r.done === true };
    }
    // Check-ins for a goal that has been removed go with it.
    const seen = new Set();
    for (const m of arr(d.marks)) {
      const goal = str(m?.goal), mark = one(m?.mark, MARKS), note = text(m?.note);
      if ((mark || note) && !seen.has(goal) && out.goals.some((g) => g.id === goal)) { seen.add(goal); day.marks.push({ goal, mark, note }); }
    }
    day.items = arr(d.items).filter((i) => i && time(i.start) && time(i.end) && i.start < i.end && str(i.name).trim()).map((i) => {
      const it = { id: str(i.id), ...base(i), start: i.start, end: i.end };
      if ([-1, 0, 1].includes(i.felt)) it.felt = i.felt;
      if (['resting', 'done', 'skipped'].includes(i.status)) it.status = i.status;
      if (i.back === true) it.back = true;
      return it;
    });
    out.days[k] = day;
  }
  out.later = arr(raw.later).filter((l) => l && str(l.name).trim()).map((l) => ({ id: str(l.id), ...base(l) }));
  return out;
}
