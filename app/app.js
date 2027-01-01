import * as L from './logic.js';
import { diff, apply } from './sync.js';

const STORE = 'energy-planner';
const app = document.getElementById('app'), sayBox = document.getElementById('say');
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => L.dateKey(new Date());
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const dayName = (k, weekday = 'long') => L.keyDate(k).toLocaleDateString('en-GB', { weekday });
const minus = (n) => n < 0 ? '−' + -n : String(n);

// `sync` is what the server last confirmed. It is stored with the plan so the two can never drift apart.
let sync = {}, S = load(), broken = false;
let server = false, signedIn = false, busy = false, again = false, trouble = '', agents = 0, pushKey = '', alerts = 'none';
let seen = today(), cur = seen, view = '', form = null, checks = [], keep = null, picks = null, wipe = false, sayTimer;
let plan = null, pf = null, evStep = 0, evKey = '', dropping = false;
let goalId = '', gf = null, gBack = false, noting = '';
// Screens with typing in them are never redrawn by syncing.
const typing = () => ['form', 'pattern', 'evening', 'goalform'].includes(view) || (view === 'goals' && !!noting);

function load() {
  let raw = null;
  try { raw = localStorage.getItem(STORE); sync = {}; if (!raw) return L.newState();
    const v = JSON.parse(raw); if (v._sync?.base) sync = { rev: v._sync.rev, base: L.sanitize(v._sync.base), wipe: !!v._sync.wipe }; return L.sanitize(v); }
  catch { if (raw) try { localStorage.setItem(STORE + '-damaged', raw); } catch {} return L.newState(); }
}
function store() {
  try { localStorage.setItem(STORE, JSON.stringify(sync.base ? { ...S, _sync: sync } : S)); broken = false; } catch { broken = true; }
}
function save() { store(); push(); }

// Syncing, used only when the app is served by its own server. Offline edits wait here until it answers.
const post = (path, body = {}) => fetch('api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
async function push() {
  if (!server || !signedIn) return false;
  if (busy) { again = true; return false; }
  busy = true;
  let ok = false, changed = false;
  try {
    const sent = L.sanitize(S), wiping = !!sync.wipe;
    const res = await post('sync', { rev: sync.rev, changes: diff(sync.base || L.newState(), sent), wipe: wiping });
    if (res.status === 401) { signedIn = false; changed = true; }
    else if (!res.ok) throw new Error(String(res.status));
    else {
      const got = await res.json();
      if (got.state) {
        const base = L.sanitize(got.state), next = apply(base, diff(sent, S));
        changed = Object.keys(diff(S, next)).length > 0;
        S = next; sync = { rev: got.rev, base, wipe: !wiping && !!sync.wipe }; store();
      }
      ok = true;
    }
    if (trouble) { trouble = ''; changed = true; }
  } catch { if (!trouble) { trouble = 'Not synced yet. Your changes are safe on this device.'; changed = view === 'settings'; } }
  busy = false;
  if (changed && !typing()) render();
  if (again) { again = false; return push(); }
  return ok;
}
async function connect() {
  try {
    const res = await fetch('api/me', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    const me = res.ok && res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    if (me?.planner) { server = true; signedIn = me.signedIn; agents = me.agents || 0; pushKey = me.pushKey || ''; }
  } catch { if (sync.base) { server = signedIn = true; } }
  await checkAlerts().catch(() => {});
}

// Rest reminders that arrive with the app closed. Each device is turned on separately.
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const subscription = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
async function checkAlerts() {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) {
    const apple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    alerts = apple && !navigator.standalone ? 'home' : 'none'; return;
  }
  if (Notification.permission === 'denied') { alerts = 'blocked'; return; }
  const sub = Notification.permission === 'granted' && signedIn && await subscription();
  alerts = 'off';
  if (!sub) return;
  // Tell the server again each time, in case the time zone or this sign-in has changed.
  try { alerts = (await post('push', { subscription: sub, zone: zone() })).ok ? 'on' : 'off'; } catch { alerts = 'on'; }
}
async function stopAlerts() {
  const sub = await subscription(); if (!sub) return;
  await post('push/off', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe();
}
const day = (k = cur) => S.days[k] || (S.days[k] = L.newDay());
const clock = () => cur === today() ? nowMin() : cur > today() ? -1 : 1440;
const restNow = () => (S.days[today()]?.items || []).find((i) => i.kind === 'rest' && i.status === 'resting')
  || (S.days[today()]?.items || []).find((i) => i.kind === 'rest' && !i.status && nowMin() >= L.toMin(i.start) && nowMin() < L.toMin(i.end));

// Until 4 in the morning, looking back still means the day that has just gone.
const lookDay = () => nowMin() < 240 ? L.shift(today(), -1) : today();
const reflect = () => { const d = day(evKey), r = d.reflect ||= L.newReflect(S.focus); if (!r.pattern && !r.done) r.pattern = S.focus; return r; };
const eveningNow = () => nowMin() >= Math.min(1080, S.prompts.evening ? L.toMin(S.prompts.evening) : 1080);
const lowDay = () => !!S.days[today()]?.check && L.budgetOf(S, today()) < S.usual * 0.75;

function say(text) { sayBox.textContent = text; clearTimeout(sayTimer); sayTimer = setTimeout(() => { sayBox.textContent = ''; }, 3500); }
function go(v) { if (location.hash === '#' + v) render(); else location.hash = v; }

// Drawing pieces
const btn = (act, label, { v = '', cls = '', on, aria, here } = {}) =>
  `<button type="button" data-act="${act}" data-v="${esc(v)}" class="${cls}"${on === undefined ? '' : ` aria-pressed="${on}"`}${here ? ' aria-current="page"' : ''}${aria ? ` aria-label="${esc(aria)}"` : ''}>${label}</button>`;
const head = (title, link = '') => `<div class="bar"><h1 tabindex="-1">${title}</h1>${link}</div>`;
const back = btn('go', 'Back', { v: 'today', cls: 'link' });
const choices = (act, list, chosen, cls = 'two') => `<div class="${cls}">${list.map(([v, label]) => btn(act, esc(label), { v, on: [].concat(chosen).includes(v) })).join('')}</div>`;
const same = (list) => list.map((x) => [x, x]);
const ask = (title, body, hint = '') => `<div class="stack" role="group" aria-label="${esc(title)}"><div><h2>${title}</h2>${hint && `<p class="soft">${hint}</p>`}</div>${body}</div>`;
const write = (attr, key, label, value, { hint = '', rows = 2, max = 500 } = {}) => `<label class="f"><span>${label}${hint && `<small class="soft">${hint}</small>`}</span>${rows ? `<textarea id="${attr}-${esc(key)}" data-${attr}="${esc(key)}" rows="${rows}" maxlength="${max}">${esc(value)}</textarea>` : `<input id="${attr}-${key}" data-${attr}="${key}" maxlength="${max}" autocomplete="off" value="${esc(value)}">`}</label>`;

// What the person is working on, kept at the top of today.
function focusCard() {
  const p = L.focusOf(S), d = S.days[today()], i = d?.intent, k = lookDay();
  const look = eveningNow() || k !== today() ? S.days[k]?.reflect?.done ? '' : btn('look', 'Look back on ' + (k === today() ? 'today' : dayName(k)), { cls: 'main' }) : '';
  if (!p) return i && !look ? '' : `<div class="note cool">${look || `<p>What are you working on at the moment?</p><div class="row">${btn('go', 'Choose', { v: 'patterns' })}${btn('notice', 'Just notice for now')}</div>`}</div>`;
  const line = i?.pattern === p.id && p.tries[i.use];
  return `<div class="note cool"><div><p class="soft">Working on</p><h2>${esc(p.name)}</h2></div>${line ? `<p>If it happens: <b>${esc(line)}</b></p>` : ''}
    ${look}<div class="row">${btn('go', "It's happening now", { v: 'moment' })}${line ? '' : btn('go', 'Get ready for today', { v: 'morning' })}${btn('go', 'Change', { v: 'patterns' })}</div></div>`;
}

// The two halves of the app. The number is how many goals have no answer yet.
function tabs(at) {
  const n = L.unmarked(S, lookDay());
  return `<nav class="two tabs">${btn('go', 'Day plan', { v: 'today', here: at === 'plan' })}${btn('go', n ? `Goals, ${n} to check` : 'Goals', { v: 'goals', here: at === 'goals' })}</nav>`;
}
const MARK = { yes: 'Yes', bit: 'A bit', no: 'No' };
const shortDate = (k) => L.keyDate(k).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });
const dot = (d, label = '') => `<i class="dot ${d.mark}">${label}</i>`;
function goalRows(key, open = true) {
  return `<div>${L.activeGoals(S).map((g) => {
    const m = L.markOf(S, key, g.id), id = key + '|' + g.id, days = L.goalDays(S, g.id, key), n = L.countMarks(days);
    return `<div class="q" role="group" aria-label="${esc(g.name)}"><div><h2>${esc(g.name)}</h2>${g.good ? `<p class="soft">${esc(g.good)}</p>` : ''}</div>
      <div class="three">${L.MARKS.map((x) => btn('mark', MARK[x], { v: `${key}|${x}|${g.id}`, on: m.mark === x })).join('')}</div>
      ${noting === id ? write('note', id, 'Anything to add?', m.note) : `${m.note ? `<p class="wrap">${esc(m.note)}</p>` : ''}`}
      <div class="bar">${noting === id ? btn('noted', 'Done', { cls: 'link', aria: `Close the note for ${g.name}` }) : btn('note', m.note ? 'Change note' : 'Add a note', { v: id, cls: 'link', aria: `${m.note ? 'Change' : 'Add'} a note for ${g.name}` })}
      ${open ? btn('openg', `<span class="dots" aria-hidden="true">${days.map((d) => dot(d)).join('')}</span><span>${n.yes}, aim ${g.aim}</span>`, { v: g.id, cls: 'link prog', aria: `${g.name}: yes on ${n.yes} of the last seven days, aiming for ${g.aim}. See progress` }) : ''}</div></div>`;
  }).join('')}</div>`;
}

const views = {
  goals() {
    const now = lookDay(), key = L.shift(now, gBack ? -1 : 0), live = L.activeGoals(S), resting = S.goals.filter((g) => g.paused);
    if (!S.goals.length) return tabs('goals') + `<h1 tabindex="-1">What do you want more of?</h1><p>Add the things you're working on in yourself. Each day you can answer yes, a bit or no for each one, with a note if you want to say more.</p><div class="end">${btn('newg', 'Add a goal', { cls: 'main' })}</div>`;
    return tabs('goals') + head(key === today() ? 'How is today going?' : `How did ${dayName(key)} go?`, btn('gday', gBack ? 'Back' : 'Do ' + dayName(L.shift(now, -1)), { v: gBack ? '' : 'back', cls: 'link', aria: gBack ? 'Back to the latest day' : `Check in for ${dayName(L.shift(now, -1))}` }))
      + (live.length ? goalRows(key) + '<p class="soft">The dots are the last seven days, and the number is how many were a yes. Tap them to see more.</p>' : '<p>All your goals are paused.</p>')
      + (resting.length ? `<div class="stack"><h2>Paused</h2>${resting.map((g) => btn('openg', esc(g.name), { v: g.id })).join('')}</div>` : '')
      + `<div class="end">${btn('newg', 'Add a goal', { cls: 'outline' })}</div>`;
  },

  goal() {
    const g = S.goals.find((x) => x.id === goalId), now = lookDay(), n = L.countMarks(L.goalDays(S, g.id, now)), at = (L.keyDate(now).getDay() + 6) % 7;
    const days = L.goalDays(S, g.id, now, 22 + at), all = L.countMarks(days), notes = Object.keys(S.days).sort().reverse().map((key) => ({ key, ...L.markOf(S, key, g.id) })).filter((d) => d.note).slice(0, 20);
    return head(esc(g.name), btn('go', 'Back', { v: 'goals', cls: 'link' })) + (g.good || g.why ? `<div class="stack">${g.good ? `<p>${esc(g.good)}</p>` : ''}${g.why ? `<p class="soft">${esc(g.why)}</p>` : ''}</div>` : '')
      + `<div class="points"><b>${n.yes}</b><p>${n.yes === 1 ? 'day' : 'days'} with a yes in the last seven.<br>You're aiming for ${g.aim === 7 ? 'every day' : g.aim}.</p></div>
      <div class="stack"><h2>This week and the three before</h2><div class="month" role="img" aria-label="Yes on ${all.yes} days, a bit on ${all.bit}, no on ${all.no}">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => `<small>${x}</small>`).join('')}${days.map((d) => dot(d, +d.key.slice(8))).join('')}</div>
      <p class="soft key">${dot({ mark: 'yes' })} Yes, ${all.yes} ${dot({ mark: 'bit' })} A bit, ${all.bit} ${dot({ mark: 'no' })} No, ${all.no}</p></div>`
      + (notes.length ? `<div class="stack"><h2>Your notes</h2>${notes.map((d) => `<div><p class="soft">${dayName(d.key, 'short')} ${shortDate(d.key)}${d.mark ? ', ' + MARK[d.mark].toLowerCase() : ''}</p><p class="wrap">${esc(d.note)}</p></div>`).join('')}</div>` : '')
      + `<div class="end"><div class="two">${btn('editg', 'Change it', { v: g.id })}${btn('pauseg', g.paused ? 'Start again' : 'Pause it', { v: g.id })}</div></div>`;
  },

  goalform() {
    const f = gf, old = S.goals.some((g) => g.id === f.id);
    return head(old ? 'Change this goal' : 'Add a goal', btn('go', 'Cancel', { v: 'goals', cls: 'link' }))
      + write('gf', 'name', 'What do you want to do or be more of?', f.name, { rows: 0, max: 80 })
      + write('gf', 'good', 'What would count as a yes?', f.good, { hint: 'Optional. Something you could point to makes it quicker to answer.' })
      + write('gf', 'why', 'Why does it matter to you?', f.why, { hint: 'Optional.' })
      + `<div class="bar"><div><h2>Days a week</h2><p class="soft">${f.aim === 7 ? 'Every day.' : 'You can still check in every day.'}</p></div><div class="step">${btn('aim', '−', { v: -1, aria: 'One day fewer' })}<b>${f.aim}</b>${btn('aim', '+', { v: 1, aria: 'One day more' })}</div></div>
      <div class="end">${f.err ? `<p class="err" role="alert">${f.err}</p>` : ''}${btn('saveg', 'Save', { cls: 'main' })}
      ${!old ? '' : dropping ? `<p class="err">This deletes the goal and all its check-ins. Pausing keeps them.</p><div class="two">${btn('dropg', 'Delete it')}${btn('askdrop', 'Keep it', { cls: 'main' })}</div>` : btn('askdrop', 'Delete this goal', { v: 'yes', cls: 'link' })}</div>`;
  },

  checkin() {
    const y = L.ratio(S, L.shift(today(), -1));
    picks = picks || S.days[today()]?.check || { sleep: 1, yesterday: y === null ? 1 : y >= L.HEAVY ? 2 : y < 0.4 ? 0 : 1, noise: 0, food: 0 };
    return tabs('plan') + head(new Date().getHours() < 12 ? 'Good morning' : 'Check in') + `<p class="soft">Four taps to set today's points.</p>`
      + L.QUESTIONS.map((q) => `<div class="stack" role="group" aria-label="${esc(q.text)}"><h2>${q.text}</h2><div class="three">${q.options.map((o, i) => btn('pick', o[0], { v: q.id + ':' + i, on: picks[q.id] === i })).join('')}</div></div>`).join('')
      + `<div class="end"><div class="points"><b>${L.budgetFrom(picks, S.usual)}</b><p>points for today.<br>A usual day is ${S.usual}.</p></div>
      <div class="two">${btn('checked', 'Plan my day', { cls: 'main' })}${btn('checked', 'Quiet day', { v: 'quiet', cls: 'outline' })}</div></div>`;
  },

  morning() {
    const p = L.focusOf(S), note = L.lastNote(S, today());
    if (!p) return views.patterns();
    plan = plan || { ...(S.days[today()]?.intent?.pattern === p.id ? S.days[today()].intent : { when: '', use: 0 }) };
    const items = L.sorted((S.days[today()]?.items || []).filter((i) => i.kind === 'do' && L.toMin(i.end) > nowMin())).map((i) => i.name);
    const parts = [['Morning', 720], ['Afternoon', 1020], ['Evening', 1440]].filter(([, end]) => nowMin() < end).map(([n]) => n);
    return head('What to have ready', btn('go', 'Skip', { v: 'today', cls: 'link' }))
      + (note ? `<div class="note cool"><p class="soft">Your note from ${dayName(note.key)}</p><p>${esc(note.note)}</p></div>` : '')
      + `<div><p class="soft">You're working on</p><h2 class="mid">${esc(p.name)}</h2>${p.sign ? `<p>First sign: ${esc(p.sign)}</p>` : ''}${btn('go', 'Work on something else', { v: 'patterns', cls: 'link' })}</div>`
      + (lowDay() ? `<div class="note"><p>You're starting with fewer points than usual, so this may be harder today. Taking a break early counts as doing it.</p></div>` : '')
      + ask('When is it most likely today?', choices('when', same([...new Set([...items, ...parts, 'Not sure'])]), plan.when))
      + (p.tries.length ? ask('If it happens, I will', `<div class="stack">${p.tries.map((t, i) => btn('usetry', esc(t), { v: i, on: plan.use === i, cls: 'say' })).join('')}</div>`) : '')
      + `<div class="end">${btn('ready', "I'm ready", { cls: 'main' })}${btn('ready', "That's all I can do today", { v: 'light', cls: 'link' })}</div>`;
  },

  moment() {
    const p = L.focusOf(S); if (!p) return views.today();
    const first = S.days[today()]?.intent?.use || 0, list = [p.tries[first], ...p.tries.filter((_, i) => i !== first)].filter(Boolean);
    return `<div class="bar"><p>${esc(p.name)}</p>${back}</div><h1 tabindex="-1">Stop here first. You don't have to fix this right now.</h1>
      ${list.map((t) => `<p class="line">${esc(t)}</p>`).join('')}
      <div class="end">${btn('usedit', 'I did one of these', { cls: 'main' })}${btn('away', 'Take 20 minutes, then go back')}<p>The break goes in today's plan. ${alerts === 'on' ? "You'll get a notification when it's time to go back." : 'Keep the app open to see when it ends.'}</p></div>`;
  },

  evening() {
    evKey = evKey || lookDay();
    const d = S.days[evKey] || L.newDay(), r = d.reflect || L.newReflect(S.focus), p = S.patterns.find((x) => x.id === (r.pattern || (r.done ? '' : S.focus)));
    const steps = [...(L.activeGoals(S).length ? ['goals'] : []), 'facts', 'friction', ...(p ? ['pattern'] : []), 'note'], n = Math.min(evStep, steps.length - 1), step = steps[n];
    const body = {
      goals: () => goalRows(evKey, false),
      facts: () => ask('What happened?', choices('sign', same(L.SIGNS), d.signs) + choices('fact', same(L.FACTS), r.facts), "Only things that happened. You don't need to know how you felt."),
      friction: () => ask('What was the friction about?', choices('kinds', same(L.FRICTION), r.kinds), 'Leave this empty if there was none.')
        + (r.kinds.length ? ask('Where in the day?', choices('where', same([...new Set([...L.sorted(d.items).filter((i) => i.kind === 'do').map((i) => i.name), 'Morning', 'Afternoon', 'Evening', ...r.where])]), r.where)) : ''),
      pattern: () => `<p class="soft">${esc(p.name)}</p>` + ask('Did it come up today?', choices('came', [['yes', 'Yes'], ['no', 'No'], ['unsure', 'Not sure']], r.came, 'three'))
        + (r.came === 'yes' ? write('ev', 'saw', 'What did you see or hear?', r.saw, { hint: 'Just what a camera would have picked up.' })
          + (p.people ? ask('Was it about you?', choices('about', [['yes', 'Yes'], ['no', 'No'], ['unsure', "Don't know"]], r.about, 'three')) : '')
          + ask('What did you do?', choices('did', same([...new Set([...p.moves, L.USED, L.ELSE])]), r.did)) + write('ev', 'next', 'What happened next?', r.next) : r.came === 'no' ? '<p>Good to know. Nothing more to answer here.</p>' : ''),
      note: () => write('ev', 'note', "One line for tomorrow's you", r.note, { hint: 'It shows in the morning. You can leave it empty.', rows: 3 })
        + (d.items.some((i) => i.kind === 'do') && evKey === today() ? btn('go', 'Score what today cost in points', { v: 'review', cls: 'link' }) : ''),
    }[step]();
    return `<div class="bar"><span class="soft">${dayName(evKey)}, ${n + 1} of ${steps.length}</span>${back}</div>` + (n === 0 ? `<h1 tabindex="-1">Look back on ${evKey === today() ? 'today' : dayName(evKey)}</h1>` : '<h1 tabindex="-1" class="gone">Look back</h1>') + body
      + `<div class="end">${step === 'note' ? btn('enough', 'Finish', { cls: 'main' }) : btn('step', 'Next', { v: n + 1, cls: 'main' })}<div class="bar">${n ? btn('step', 'Previous', { v: n - 1, cls: 'link' }) : '<span></span>'}${step === 'note' ? '' : btn('enough', "That's enough for tonight", { cls: 'link' })}</div></div>`;
  },

  patterns() {
    const p = L.focusOf(S), rest = S.patterns.filter((x) => x !== p), seenOften = L.lookBack(S, today(), 14), hints = seenOften.evenings >= 3 ? seenOften.kinds.filter(([, n]) => n >= 2).slice(0, 2) : [];
    return head('What are you working on?', back) + `<p class="soft">One at a time is enough. The others wait here.</p>`
      + (p ? `<div class="note cool"><p class="soft">Now</p><h2>${esc(p.name)}</h2><div class="row">${btn('openp', 'See or change it', { v: p.id })}${btn('focus', 'Pause it')}</div></div>` : '')
      + (rest.length ? `<div class="stack"><h2>${p ? 'Work on a different one' : 'Choose one'}</h2>${rest.map((x) => btn('focus', esc(x.name), { v: x.id })).join('')}</div>` : '')
      + (hints.length ? `<div class="stack"><div><h2>From your evenings</h2><p class="soft">These came up more than once in two weeks.</p></div>${hints.map(([k, n]) => btn('newp', `${k}, ${n} evenings`, { v: k })).join('')}</div>` : '')
      + `<div class="end">${btn('newp', 'Add a pattern', { cls: S.patterns.length ? 'outline' : 'main' })}${p ? '' : btn('notice', "I'm not sure yet, just notice", { cls: 'link' })}${btn('go', 'What keeps coming up', { v: 'look', cls: 'link' })}</div>`;
  },

  pattern() {
    const f = pf, old = S.patterns.some((p) => p.id === f.id);
    return head(old ? 'Change this pattern' : 'Add a pattern', btn('go', 'Cancel', { v: 'patterns', cls: 'link' })) + '<p class="soft">Rough words are fine. Only the first and the "do instead" lines are needed.</p>'
      + write('pf', 'name', 'What do you want to do less of?', f.name, { rows: 0, max: 80 }) + write('pf', 'trigger', 'What sets it off?', f.trigger)
      + write('pf', 'sign', "What's the first sign?", f.sign, { hint: 'Something you do can be easier to spot than a feeling.' })
      + write('pf', 'move0', 'What do you usually do?', f.move0, { rows: 0, max: 80 }) + write('pf', 'move1', 'Anything else you do?', f.move1, { rows: 0, max: 80 })
      + write('pf', 'need', "What is it trying to do for you?", f.need) + write('pf', 'cost', 'What does it cost?', f.cost)
      + write('pf', 'try0', 'What will you say or do instead?', f.try0) + write('pf', 'try1', "And if that's too much?", f.try1, { hint: 'Something smaller, such as taking a break.' })
      + btn('people', "It's about how I react to someone", { on: f.people })
      + `<div class="end">${f.err ? `<p class="err" role="alert">${f.err}</p>` : ''}${btn('savep', 'Save', { cls: 'main' })}
      ${!old ? '' : dropping ? `<p class="err">This removes the pattern. Your evening notes stay.</p><div class="two">${btn('dropp', 'Remove it')}${btn('askdrop', 'Keep it', { cls: 'main' })}</div>` : btn('askdrop', 'Remove this pattern', { v: 'yes', cls: 'link' })}</div>`;
  },

  look() {
    const w = L.lookBack(S, today()), p = L.focusOf(S), of = (n) => `${n} of ${w.evenings}`, list = (rows) => rows.slice(0, 4).map(([k, n]) => `<div class="day"><span class="grow">${esc(k)}</span><span>${of(n)}</span></div>`).join('');
    if (!w.evenings) return head('Nothing to look back on yet', back) + '<p>This fills in as you finish evenings. A few are enough to start seeing what repeats.</p>';
    return head('What keeps coming up', back) + `<p class="soft">From the ${w.evenings} evening${w.evenings === 1 ? '' : 's'} you recorded in the last seven days.${w.evenings < 3 ? ' Too few to call anything a pattern yet.' : ''}</p>`
      + (p && w.asked ? `<div class="note cool"><h2>${esc(p.name)}</h2><p>Came up on ${w.came} of ${w.asked} evening${w.asked === 1 ? '' : 's'}.${w.came ? ` You used your plan ${w.used === 1 ? 'once' : w.used === 2 ? 'twice' : w.used ? `${w.used} times` : 'on none of them yet'}.` : ''}</p>
        ${p.people && w.came ? `<p>Was it about you? Yes ${w.about.yes}, no ${w.about.no}, don't know ${w.about.unsure}.</p>` : ''}</div>` : '')
      + (w.kinds.length ? `<div class="stack"><h2>Kinds of friction</h2><div>${list(w.kinds)}</div></div>` : '') + (w.where.length ? `<div class="stack"><h2>Where it was</h2><div>${list(w.where)}</div></div>` : '')
      + (w.facts.length ? `<div class="stack"><h2>What happened</h2><div>${list(w.facts)}</div></div>` : '')
      + `<div class="end">${p ? `<h2>Is this still the right thing to work on?</h2>${btn('go', 'Keep going', { v: 'today', cls: 'main' })}<div class="two">${btn('openp', 'Adjust it', { v: p.id })}${btn('go', 'Swap it', { v: 'patterns' })}</div>` : btn('go', 'Choose something to work on', { v: 'patterns', cls: 'main' })}</div>`;
  },

  today() {
    const d = day(), isToday = cur === today(), now = clock(), budget = L.budgetOf(S, cur);
    const other = isToday ? btn('day', 'Plan tomorrow', { v: L.shift(today(), 1), cls: 'link' }) : btn('day', 'Back to today', { v: today(), cls: 'link' });
    const top = tabs('plan') + `<div class="bar"><span>${isToday ? dayName(cur) : 'Tomorrow, ' + dayName(cur)}</span>${other}</div>` + (isToday ? focusCard() : '');
    const foot = `<div class="end"><div class="two">${btn('new', 'Add activity', { cls: 'main' })}${isToday ? btn('look', 'Look back', { cls: 'outline' }) : btn('go', 'Quiet day', { v: 'quiet', cls: 'outline' })}</div>
      ${isToday ? btn('go', 'Something came up, or I need a break', { v: 'quick' }) : ''}
      <div class="bar">${btn('go', 'Last seven days', { v: 'week', cls: 'link' })}${isToday ? btn('go', 'Check-in', { v: 'checkin', cls: 'link' }) : ''}${btn('go', 'Settings', { v: 'settings', cls: 'link' })}</div></div>`;
    if (d.quiet) return top + `<h1 tabindex="-1" class="big">Quiet day</h1><p>${d.items.length ? 'Only these. The rest of the day is for resting.' : 'Nothing has to happen. The day is for resting.'}</p>
      <div class="stack">${L.sorted(d.items).map((i) => `<button type="button" class="card${i.kind === 'rest' ? ' rest' : ''}" data-act="edit" data-v="${esc(i.id)}"><div><strong>${esc(i.name)}</strong><small>${i.start} to ${i.end}</small></div></button>`).join('')}</div>
      ${btn('loud', 'Go back to planning with points', { cls: 'link' })}` + foot;
    if (!d.items.length) {
      const last = L.shift(cur, -7);
      return top + `<h1 tabindex="-1">Nothing planned yet</h1><p class="soft">You have ${budget} points. Add the things you already know about, including rest.</p>
        ${S.days[last]?.items.length ? btn('copy', `Copy last ${dayName(cur)}`, { v: last }) : ''}` + foot;
    }
    const rows = L.run(d.items, budget), left = rows.at(-1).after, tip = L.suggestRest(d, now, budget);
    const dry = rows.find((r) => r.after < 0);
    let title = left === 0 ? 'You finish with none left' : `You finish with ${left} left`;
    if (dry) title = left < 0 ? `This plan needs ${-left} more than you have` : `You run out during ${esc(dry.it.name)}`;
    const sub = isToday && now >= L.toMin(rows[0].it.start) ? `Around ${minus(L.energyAt(d.items, budget, now))} left now, from ${budget} this morning.` : `You start with ${budget} points.`;
    let notes = '';
    const w = L.week(S, today()), limit = w.limitDay === cur ? w.limit : null, need = L.spent(d);
    if (limit && need > limit) notes += `<div class="note"><p>After the last few days, aim for ${limit} points or fewer. This plan uses ${need}.</p></div>`;
    const drop = dry && L.costliestAhead(d.items, now);
    if (drop) notes += `<div class="note"><p>Moving ${esc(drop.name)} to another day gives you ${-L.change(drop)} back.</p><div class="row">${btn('later', 'Move it', { v: drop.id })}</div></div>`;
    if (tip?.type === 'tight') notes += `<div class="note"><p>There's no room to rest between ${esc(tip.from)} and ${esc(tip.to)}. Could one of them move?</p></div>`;
    return top + `<div><h1 tabindex="-1">${title}</h1><p class="soft">${sub}</p></div>` + notes + river(rows, budget, tip, now) + foot;
  },

  form() {
    const f = form, rest = f.kind === 'rest', total = f.base + f.extras.length;
    const all = Object.values(S.templates).reverse().sort((a, b) => b.uses - a.uses), saved = all.slice(0, 6);
    const known = S.templates[L.tplKey(f.name)];
    return head(f.id ? 'Change this' : rest ? 'Add rest' : 'Add activity', btn('go', 'Cancel', { v: 'today', cls: 'link' }))
      + `<div class="two">${btn('kind', 'Uses energy', { v: 'do', on: !rest })}${btn('kind', 'Gives energy', { v: 'rest', on: rest })}</div>`
      + (!f.id && S.later.length ? `<div class="stack"><h2>Waiting from another day</h2><div class="two">${S.later.map((l) => btn('waiting', esc(l.name), { v: l.id, on: f.later === l.id })).join('')}</div></div>` : '')
      + (!f.id && saved.length ? `<div class="stack"><h2>Used before</h2><div class="two">${saved.map((t) => btn('saved', esc(t.name), { v: L.tplKey(t.name), on: L.tplKey(f.name) === L.tplKey(t.name) })).join('')}</div></div>` : '')
      + `<label class="f">What is it?<input id="name" data-in="name" list="names" maxlength="80" autocomplete="off" value="${esc(f.name)}"></label><datalist id="names">${all.map((t) => `<option value="${esc(t.name)}"></option>`).join('')}</datalist>
      <div class="two"><label class="f">From<input id="start" type="time" data-in="start" value="${f.start}"></label><label class="f">Until<input id="end" type="time" data-in="end" value="${f.end}"></label></div>
      <div class="bar"><div><h2>${rest ? 'Points it gives back' : 'The task itself'}</h2><p class="soft">${known ? `You usually give this ${known.base}.` : rest ? '2 is a fair first guess.' : '1 is easy, 10 is a whole evening gone.'}</p></div>
      <div class="step">${btn('base', '−', { v: -1, aria: 'One point less' })}<b>${f.base}</b>${btn('base', '+', { v: 1, aria: 'One point more' })}</div></div>`
      + (rest ? '' : `<div class="stack"><div><h2>What else comes with it?</h2><p class="soft">Each one adds a point.</p></div><div class="two">${L.EXTRAS.map((x) => btn('extra', x, { v: x, on: f.extras.includes(x), cls: 'extra' })).join('')}</div></div>`)
      + `<div class="end">${f.err ? `<p class="err" role="alert">${f.err}</p>` : ''}${btn('save', f.id ? 'Save' : rest ? `Add, gives ${f.base} back` : `Add for ${total} point${total === 1 ? '' : 's'}`, { cls: 'main' })}
      ${f.id ? `<div class="two">${btn('later', 'Move to another day', { v: f.id })}${btn('remove', 'Remove', { v: f.id })}</div>` : ''}</div>`;
  },

  quick() {
    return head('What do you need?', back) + `<div class="stack">${btn('break', 'A break now, 30 minutes', { cls: 'main' })}</div>
      <div class="stack"><div><h2>Log something that came up</h2><p class="soft">How much did it take out of you?</p></div>
      ${[['A little', 2], ['A fair bit', 4], ['A lot', 6]].map((o) => btn('log', `${o[0]}, ${o[1]} points`, { v: o[1] })).join('')}
      <p class="soft">It goes in as the last half hour. You can name it later by tapping it.</p></div>`;
  },

  rest() {
    const r = restNow();
    if (!r) return views.today();
    const used = -S.days[today()].items.filter((i) => i.kind === 'do' && L.toMin(i.end) <= nowMin()).reduce((n, i) => n + L.change(i), 0);
    if (r.status === 'resting') return `<p>Until ${r.end}</p><h1 tabindex="-1" class="big">${esc(r.name)}</h1>
      <p>${nowMin() >= L.toMin(r.end) ? r.back ? 'Time to go back, even just to say you need longer.' : 'The planned time is up. Take longer if you can.' : "Nothing else needs you until then."}</p><div class="end">${btn('rested', r.back ? 'Go back' : 'Finish resting', { cls: 'main' })}</div>`;
    return `<p>${r.start} to ${r.end}</p><h1 tabindex="-1" class="big">Time to rest: ${esc(r.name)}</h1>
      ${used ? `<p>You may not feel tired yet. You've used ${used} points today.</p>` : ''}
      <div class="stack"><h2>Check these before you go</h2>${['Had a drink', 'Had something to eat', 'Been to the loo', 'Unclenched jaw and shoulders'].map((c, i) => btn('tick', `<span>${c}</span><span>${checks.includes(i) ? 'Done' : ''}</span>`, { v: i, on: checks.includes(i), cls: 'tick' })).join('')}</div>
      <div class="end">${btn('resting', 'Start resting', { v: r.id, cls: 'main' })}${btn('snooze', 'Remind me in 10 minutes', { v: r.id })}${btn('skip', "I can't rest this time", { v: r.id, cls: 'link' })}</div>`;
  },

  review() {
    const d = day(today()), list = L.sorted(d.items.filter((i) => i.kind === 'do'));
    const lessons = [...new Set(list.map((i) => L.tplKey(i.name)))].map((k) => [k, S.templates[k]]).filter(([, t]) => t && L.lesson(t));
    return head('What did today cost?', back) + `<p class="soft">${list.length ? "Leave anything you're not sure about." : 'Nothing to score today.'}</p>`
      + `<div>${list.map((i) => `<div class="q" role="group" aria-label="${esc(i.name)}"><div class="bar"><h2>${esc(i.name)}</h2><span class="soft">planned ${i.base + i.extras.length}</span></div><div class="three">${[['Less', -1], ['As planned', 0], ['More', 1]].map((o) => btn('felt', o[0], { v: i.id + ':' + o[1], on: i.felt === o[1] })).join('')}</div></div>`).join('')}</div>`
      + lessons.map(([k, t]) => { const l = L.lesson(t); return `<div class="note"><p>${esc(t.name)} has cost ${l.felt > 0 ? 'more' : 'less'} than planned three times running. Change it from ${t.base} to ${l.to}?</p><div class="row">${btn('learn', `Use ${l.to}`, { v: k })}${btn('unlearn', `Keep ${t.base}`, { v: k })}</div></div>`; }).join('')
      + `<div class="stack"><h2>Any of these today?</h2><div class="two">${L.SIGNS.map((s) => btn('sign', s, { v: s, on: d.signs.includes(s), cls: 'extra' })).join('')}</div></div>
      <div class="end">${btn('finish', 'Finish the day', { cls: 'main' })}</div>`;
  },

  week() {
    const w = L.week(S, today()), top = Math.max(...w.days.map((d) => Math.max(d.used, d.budget)));
    const words = ['', '', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'], pc = (n) => (n / top * 100).toFixed(1) + '%';
    const forToday = w.limitDay === today();
    const known = w.days.filter((d) => d.known).length, aim = S.days[w.limitDay], plan = aim?.items.length ? L.spent(aim) : null;
    const signs = {};
    for (const d of w.days) { const x = S.days[d.key]; if (!x) continue;
      for (const s of new Set([...x.signs, ...(x.check?.noise === 2 ? [L.SIGNS[0]] : []), ...(x.check?.sleep === 0 ? ['Slept badly'] : [])])) (signs[s] = signs[s] || []).push(dayName(d.key, 'short')); }
    return head(w.streak >= 2 ? `${words[w.streak]} full days ${forToday ? 'just gone' : 'in a row'}` : known ? 'Your last seven days' : 'Nothing recorded yet', back)
      + `<p class="soft">${w.streak >= 2 ? 'Tiredness from these may not have reached you yet.' : known >= 3 ? 'No run of full days at the moment.' : 'This gets useful after a few days.'}</p>
      <div>${w.days.map((d) => { const over = d.used - d.budget; return `<div class="day"><span>${dayName(d.key, 'short')}</span><div class="track">${d.known ? `<i style="width:${pc(d.budget)};border:2px solid var(--river)"></i><i style="width:${pc(Math.min(d.used, d.budget))};background:var(--river)"></i>${over > 0 ? `<i style="left:${pc(d.budget)};width:${pc(over)};background:var(--over)"></i>` : ''}` : ''}</div><span>${d.known ? over > 0 ? `<b>${over} over</b>` : -over + ' left' : 'no plan'}</span></div>`; }).join('')}</div>
      <p class="soft">Filled is used, outline is what you had, orange is over.</p>`
      + (Object.keys(signs).length ? `<div class="stack"><h2>Signs you ticked</h2>${Object.entries(signs).map(([s, k]) => `<p>${s}: ${k.join(', ')}</p>`).join('')}</div>` : '')
      + btn('go', 'What keeps coming up', { v: 'look', cls: 'link' }) + `<div class="end">${w.limit ? `<div class="note cool"><p><b>Keep ${forToday ? 'today' : 'tomorrow'} to ${w.limit} points or fewer.</b>${plan === null ? '' : ` You have ${plan} planned.`}</p>${forToday ? btn('go', 'Make today quieter', { v: 'quiet', cls: 'main' }) : btn('tomorrow', 'Make tomorrow quieter', { v: 'quiet', cls: 'main' })}</div>` : btn('tomorrow', 'Plan tomorrow', { v: 'today', cls: 'main' })}</div>`;
  },

  quiet() {
    const list = movable();
    if (!keep) keep = [];
    return head(`Quiet ${cur === today() ? 'day' : dayName(cur)}`, back) + `<p>Keep only what has to happen. No points to work out.</p>
      <div class="stack">${list.map((i) => btn('keep', `<span>${esc(i.name)}</span><span>${keep.includes(i.id) ? 'Keep' : 'Move'}</span>`, { v: i.id, on: keep.includes(i.id), cls: 'keep' })).join('')}</div>
      <p>${list.length ? "Everything else becomes rest. Moved things wait in a list until you're ready." : 'Nothing is planned, so there is nothing to move.'}</p>
      <div class="end">${btn('hush', !list.length ? 'Start a quiet day' : keep.length === list.length ? 'Keep everything' : keep.length ? `Keep ${keep.length}, move the rest` : 'Move everything', { cls: 'main' })}</div>`;
  },

  signin() {
    return head('Energy planner', sync.base ? back : '') + `<form class="stack" data-signin><label class="f">Password<input id="password" type="password" autocomplete="current-password" required></label>
      <p class="err" role="alert" id="signerr"></p><button class="main">Sign in</button></form>`;
  },

  settings() {
    return head('Settings', back) + `<div class="bar"><div><h2>Points in a usual day</h2><p class="soft">Lower this if days keep running over.</p></div><div class="step">${btn('usual', '−', { v: -1, aria: 'One point less' })}<b>${S.usual}</b>${btn('usual', '+', { v: 1, aria: 'One point more' })}</div></div>
      <div class="stack"><h2>Your data</h2><p class="soft">${server ? (!signedIn ? 'Signed out. Changes are staying on this device.' : trouble || 'Saved on your server, with a copy on this device.') : 'Everything stays in this browser on this device. Clearing browser data deletes it, so save a backup now and then.'}</p>
      ${btn('export', 'Save a backup')}<label class="file">Restore a backup<input type="file" accept="application/json,.json" data-file></label>${server && signedIn ? btn('signout', 'Sign out on this device') : ''}</div>
      ${server && signedIn ? `<div class="stack"><h2>AI assistants</h2><p class="soft">${agents ? 'Connected. Claude or Gemini can read and change your plan.' : 'Not connected.'}</p>
      <p class="soft">${S.share ? 'They can also read and change your goals, patterns and evening notes.' : "They can't see or change your goals, patterns or evening notes."}</p>${btn('share', S.share ? 'Stop sharing goals and notes' : 'Share goals and notes')}${agents ? btn('unlink', 'Disconnect assistants') : ''}</div>` : ''}
      <div class="stack"><h2>Daily prompts</h2>${[['morning', 'Morning'], ['evening', 'Evening']].map(([k, t]) => S.prompts[k] ? `<div class="bar"><label class="f row">${t}<input id="p-${k}" type="time" data-prompt="${k}" value="${S.prompts[k]}"></label>${btn('prompt', 'Turn off', { v: k, cls: 'link', aria: `Turn off the ${k} prompt` })}</div>` : `<div class="bar"><b>${t}</b>${btn('prompt', 'Turn on', { v: k, cls: 'link', aria: `Turn on the ${k} prompt` })}</div>`).join('')}</div>
      <div class="stack"><h2>Notifications</h2>${alertsBox()}</div>
      <div class="end">${wipe ? `<p class="err">This deletes every day, saved activity, goal, pattern and note. It can't be undone.</p><div class="two">${btn('wipe', 'Delete it all')}${btn('unwipe', 'Keep it', { cls: 'main' })}</div>` : btn('askwipe', 'Delete everything', { cls: 'link' })}</div>`;
  },
};

function alertsBox() {
  if (!server || !signedIn) return `<p class="soft">These appear while the app is open. ${server ? 'Sign in to get them when it\'s closed.' : "It can't alert you when it's closed."}</p>`;
  if (alerts === 'on') return `<p class="soft">On for this device. You'll get your daily prompts and planned rests, even with the app closed.</p><div class="two">${btn('alerttest', 'Send a test')}${btn('alertsoff', 'Turn off')}</div>`;
  if (alerts === 'blocked') return `<p class="soft">Notifications are blocked. Allow them for Energy planner in this device's settings, then open the app again.</p>`;
  if (alerts === 'home') return `<p class="soft">On an iPhone or iPad these only work from the home screen. Tap Share, then Add to Home Screen, and open the app from its icon.</p>`;
  if (alerts === 'none') return `<p class="soft">These appear while the app is open. This browser can't show them when it's closed.</p>`;
  return `<p class="soft">Get your daily prompts and planned rests as notifications, even with the app closed.</p>${btn('alertson', 'Turn on for this device', { cls: 'main' })}`;
}

const movable = () => L.sorted(day().items.filter((i) => i.kind === 'do' && L.toMin(i.end) > clock()));

function river(rows, budget, tip, now) {
  const H = 70, list = rows.map((r) => ({ ...r }));
  if (tip?.type === 'gap') {
    const at = list.findIndex((r) => r.it.id === tip.after) + 1, e = list[at - 1].after;
    list.splice(at, 0, { it: { name: usualRest().name, start: tip.start, end: tip.end, base: usualRest().base }, before: e, after: e, ask: true });
  }
  const half = (v) => v <= 0 ? 0 : 5 + Math.min(20, v) * 1.45, n = list.length;
  const wide = [budget, ...list.map((r) => r.after)].map(half);
  let p = `M${36 + wide[0]} 0`, dry = '';
  for (let i = 0; i < n; i++) { const y = i * H, a = 36 + wide[i], b = 36 + wide[i + 1]; p += `C${a} ${y + 20} ${b} ${y + 14} ${b} ${y + 35}V${y + H}`; if (!wide[i + 1]) dry += `M36 ${y + 28}V${y + H}`; }
  p += `H${36 - wide[n]}`;
  for (let i = n - 1; i >= 0; i--) { const y = i * H, a = 36 - wide[i], b = 36 - wide[i + 1]; p += `V${y + 35}C${b} ${y + 14} ${a} ${y + 20} ${a} ${y}`; }
  let mark = '';
  if (now >= 0 && now < 1440) {
    let y = n * H;
    for (let i = 0; i < n; i++) { const s = L.toMin(list[i].it.start), f = L.toMin(list[i].it.end); if (now < s) { y = i * H; break; } if (now < f) { y = (i + (now - s) / (f - s)) * H; break; } }
    y = Math.max(2, Math.min(n * H - 2, y));
    mark = `<path class="now" d="M0 ${y}H14M58 ${y}H72"/>`;
  }
  return `<div class="river"><svg aria-hidden="true" width="72" height="${n * H}"><path d="${p}Z"/><path class="dry" d="${dry || 'M0 0'}"/>${mark}</svg>${list.map((r) => {
    const i = r.it, rest = i.kind === 'rest', on = !r.ask && now >= L.toMin(i.start) && now < L.toMin(i.end), c = r.ask ? 0 : L.change(i);
    const num = `<b class="${r.after <= 1 ? 'low' : ''}" aria-hidden="true"><span>${minus(r.after)}</span></b>`;
    if (r.ask) return `<div class="r">${num}<div class="card ask"><div><strong>${esc(i.name)}</strong><small>Rest at ${i.start}?</small></div>${btn('addrest', `Add +${i.base}`, { v: [tip.start, tip.end].join() })}${btn('nothanks', 'No', { v: tip.after, cls: 'no', aria: 'No rest here' })}</div></div>`;
    const status = i.status === 'skipped' ? 'Skipped' : on ? `Now, until ${i.end}` : `${i.start} to ${i.end}`;
    return `<div class="r">${num}<button type="button" class="card${rest ? ' rest' : ''}${on ? ' on' : ''}" data-act="edit" data-v="${esc(i.id)}" aria-label="${esc(`${i.name}, ${status}, ${rest ? 'gives ' + c : 'costs ' + -c}, leaves ${r.after}. Change`)}"><div><strong>${esc(i.name)}</strong><small>${status}</small></div><em>${c > 0 ? '+' + c : minus(c)}</em></button></div>`;
  }).join('')}</div>`;
}

const usualRest = () => L.usualRest(S);
const remember = (it) => L.remember(S, it);
function newForm() {
  const ends = day().items.map((i) => L.toMin(i.end)), c = clock();
  const start = Math.min(1380, Math.max(ends.length ? Math.max(...ends) : 540, c > 0 ? Math.ceil(c / 15) * 15 : 0));
  return { name: '', kind: 'do', base: 3, extras: [], start: L.toTime(start), end: L.toTime(start + 60) };
}
const use = (t) => { form = { ...form, name: t.name, kind: t.kind, base: t.base, extras: [...t.extras] }; };
const find = (id, k = cur) => day(k).items.find((i) => i.id === id);
const sendLater = (it) => L.sendLater(S, cur, it, uid());

// Notes in the moment that the pattern came up, so the evening questions start half answered.
const came = (used) => { evKey = lookDay(); const r = reflect(); r.pattern = S.focus; r.came = 'yes'; r.done = false; if (used && !r.did.includes(L.USED)) r.did.push(L.USED); evKey = ''; };

const acts = {
  go: (v) => { if (view === 'week' && v === 'quiet') cur = today(); keep = null; picks = null; wipe = false; plan = null; dropping = false; gBack = false; noting = ''; if (v !== 'review') evKey = ''; go(v); },
  day: (v) => { cur = v; go('today'); },
  tomorrow: (v) => { cur = L.shift(today(), 1); keep = null; go(v); },
  pick: (v) => { const [q, i] = v.split(':'); picks = { ...picks, [q]: +i }; render(); },
  checked: (v) => { cur = today(); day().check = picks; if (v !== 'quiet') day().quiet = false; picks = null; keep = null; save(); go(v || (L.focusOf(S) && !day().intent ? 'morning' : 'today')); },
  new: () => { form = newForm(); go('form'); },
  edit: (v) => { const i = find(v); if (i) { form = { ...i, extras: [...i.extras] }; go('form'); } },
  kind: (v) => { if (form.kind !== v) form = { ...form, kind: v, base: v === 'rest' ? 2 : 3, extras: [] }; render(); },
  base: (v) => { form.base = Math.max(1, Math.min(10, form.base + +v)); render(); },
  extra: (v) => { form.extras = form.extras.includes(v) ? form.extras.filter((x) => x !== v) : [...form.extras, v]; render(); },
  saved: (v) => { use(S.templates[v]); form.later = undefined; render(); },
  waiting: (v) => { use(S.later.find((l) => l.id === v)); form.later = v; render(); },
  save: () => {
    const f = form, name = f.name.trim();
    f.err = !name ? 'Give it a name first.' : !f.start || !f.end ? 'Add both times.' : f.end <= f.start ? 'The end needs to be after the start, on the same day.' : '';
    if (f.err) return render();
    const { later, err, ...rest } = f, it = { ...rest, name, id: f.id || uid() };
    L.putItem(S, cur, it);
    if (later) S.later = S.later.filter((l) => l.id !== later);
    save(); go('today');
  },
  remove: (v) => { day().items = day().items.filter((i) => i.id !== v); save(); say('Removed'); go('today'); },
  later: (v) => { const i = find(v); if (i) { sendLater(i); save(); say(`${i.name} is waiting under Add activity`); } go('today'); },
  addrest: (v) => { const [start, end] = v.split(','), t = usualRest(); const it = { id: uid(), name: t.name, kind: 'rest', base: t.base, extras: [], start, end }; day().items.push(it); remember(it); save(); render(); },
  nothanks: (v) => { day().dismissed.push(v); save(); render(); },
  copy: (v) => { day().items = S.days[v].items.map(({ felt, status, ...i }) => ({ ...i, extras: [...i.extras], base: S.templates[L.tplKey(i.name)]?.base || i.base, id: uid() })); save(); render(); },
  log: (v) => { cur = today(); const e = Math.max(1, nowMin()); day().items.push({ id: uid(), name: 'Something unplanned', kind: 'do', base: +v, extras: [], start: L.toTime(Math.max(0, e - 30)), end: L.toTime(e) }); save(); say('Logged'); go('today'); },
  break: (v) => { cur = today(); const s = Math.min(1438, nowMin()), t = v ? { name: 'Short break', base: 1 } : usualRest(); day().items.push({ id: uid(), name: t.name, kind: 'rest', base: t.base, extras: [], start: L.toTime(s), end: L.toTime(s + (+v || 30)), status: 'resting', ...(v && { back: true }) }); save(); go('rest'); },
  tick: (v) => { checks = checks.includes(+v) ? checks.filter((c) => c !== +v) : [...checks, +v]; render(); },
  resting: (v) => { const i = find(v, today()); if (i) i.status = 'resting'; checks = []; save(); render(); },
  rested: () => { const r = restNow(); if (r) r.status = 'done'; save(); cur = today(); go('today'); },
  snooze: (v) => { const i = find(v, today()); if (i) { L.snoozeRest(i, nowMin()); save(); } go('today'); },
  skip: (v) => { const i = find(v, today()); if (i) i.status = 'skipped'; save(); say('Taken off today’s points'); go('today'); },
  felt: (v) => {
    const [id, f] = v.split(':'), i = find(id, today());
    if (i) { L.setFelt(S, i, i.felt === +f ? undefined : +f); save(); }
    render();
  },
  learn: (v) => { const t = S.templates[v]; t.base = L.lesson(t).to; t.history = []; save(); say(`${t.name} now starts at ${t.base}`); render(); },
  unlearn: (v) => { S.templates[v].history = []; save(); render(); },
  look: () => { evKey = lookDay(); evStep = 0; day(evKey); go('evening'); },
  step: (v) => { evStep = +v; render(); scrollTo(0, 0); app.querySelector('h1')?.focus({ preventScroll: true }); },
  enough: () => { reflect().done = true; save(); const sunday = L.keyDate(evKey).getDay() === 0; evKey = ''; evStep = 0; cur = today(); say("Saved. That's all for tonight"); go(sunday ? 'look' : 'today'); },
  ...Object.fromEntries([['fact', 'facts'], ['kinds', 'kinds'], ['where', 'where'], ['did', 'did']].map(([act, k]) => [act, (v) => { const r = reflect(); r[k] = r[k].includes(v) ? r[k].filter((x) => x !== v) : [...r[k], v]; save(); render(); }])),
  ...Object.fromEntries(['came', 'about'].map((k) => [k, (v) => { const r = reflect(); r[k] = r[k] === v ? '' : v; save(); render(); }])),
  when: (v) => { plan.when = plan.when === v ? '' : v; render(); },
  usetry: (v) => { plan.use = +v; render(); },
  ready: (v) => { cur = today(); const p = L.focusOf(S); day().intent = { pattern: p.id, when: v ? '' : plan.when, use: v ? Math.max(0, p.tries.length - 1) : plan.use }; plan = null; save(); go('today'); },
  notice: () => { cur = today(); day().intent = { pattern: '', when: '', use: 0 }; save(); say('Fine. The evenings will show what repeats'); go('today'); },
  usedit: () => { came(true); save(); cur = today(); say('Noted for this evening'); go('today'); },
  away: () => { came(true); acts.break('20'); },
  focus: (v) => { S.focus = v; plan = null; day(today()).intent = null; save(); go(v ? 'morning' : 'patterns'); render(); },
  newp: (v) => { pf = { id: uid(), name: v, trigger: '', sign: '', move0: '', move1: '', need: '', cost: '', try0: '', try1: '', people: v === 'People' }; go('pattern'); },
  openp: (v) => { const p = S.patterns.find((x) => x.id === v); if (p) { pf = { ...p, move0: p.moves[0] || '', move1: p.moves[1] || '', try0: p.tries[0] || '', try1: p.tries[1] || '' }; go('pattern'); } },
  people: () => { pf.people = !pf.people; render(); },
  savep: () => {
    const { move0, move1, try0, try1, err, ...p } = pf; p.name = p.name.trim(); p.tries = [try0, try1].map((x) => x.trim()).filter(Boolean); p.moves = [move0, move1, ...(p.moves || []).slice(2)].map((x) => x.trim()).filter(Boolean);
    pf.err = !p.name ? 'Say what you want to do less of.' : !p.tries.length ? 'Add one thing to say or do instead.' : '';
    if (pf.err) return render();
    const at = S.patterns.findIndex((x) => x.id === p.id);
    if (at < 0) { S.patterns.push(p); S.focus = p.id; day(today()).intent = null; } else S.patterns[at] = p;
    save(); go(at < 0 ? 'morning' : 'patterns');
  },
  // The day comes first and the goal last, so an id can hold any character.
  mark: (v) => { const key = v.slice(0, 10), [mark] = v.slice(11).split('|'), id = v.slice(12 + mark.length); L.setMark(S, key, id, { mark: L.markOf(S, key, id).mark === mark ? '' : mark }); save(); render(); },
  note: (v) => { noting = v; render(); document.getElementById('note-' + v)?.focus(); },
  noted: () => { noting = ''; save(); render(); },
  gday: (v) => { gBack = !!v; noting = ''; render(); },
  openg: (v) => { goalId = v; noting = ''; go('goal'); },
  newg: () => { gf = { id: uid(), name: '', good: '', why: '', aim: 7, paused: false }; dropping = false; go('goalform'); },
  editg: (v) => { gf = { ...S.goals.find((g) => g.id === v) }; dropping = false; go('goalform'); },
  aim: (v) => { gf.aim = Math.max(1, Math.min(7, gf.aim + +v)); render(); },
  saveg: () => {
    const { err, ...g } = gf; g.name = g.name.trim(); g.good = g.good.trim(); g.why = g.why.trim();
    const at = S.goals.findIndex((x) => x.id === g.id);
    gf.err = !g.name ? 'Say what you want more of.' : at < 0 && S.goals.length >= 30 ? 'You have 30 goals already. Delete one first.' : '';
    if (gf.err) return render();
    if (at < 0) S.goals.push(g); else S.goals[at] = g;
    save(); go('goals');
  },
  pauseg: (v) => { const g = S.goals.find((x) => x.id === v); g.paused = !g.paused; save(); say(g.paused ? 'Paused. Your check-ins are kept' : 'Back on your list'); go('goals'); },
  dropg: () => { S.goals = S.goals.filter((g) => g.id !== gf.id); S = L.sanitize(S); dropping = false; save(); say('Goal deleted'); go('goals'); },
  askdrop: (v) => { dropping = !!v; render(); },
  dropp: () => { S.patterns = S.patterns.filter((p) => p.id !== pf.id); if (S.focus === pf.id) S.focus = ''; dropping = false; save(); say('Pattern removed'); go('patterns'); },
  share: () => { S.share = !S.share; save(); render(); },
  prompt: (v) => { S.prompts[v] = S.prompts[v] ? '' : L.PROMPTS[v]; save(); render(); },
  sign: (v) => { const d = day(view === 'evening' ? evKey : today()); d.signs = d.signs.includes(v) ? d.signs.filter((s) => s !== v) : [...d.signs, v]; save(); render(); },
  finish: () => { day(today()).reviewed = true; save(); go(evKey ? 'evening' : 'week'); },
  keep: (v) => { keep = keep.includes(v) ? keep.filter((k) => k !== v) : [...keep, v]; render(); },
  hush: () => { for (const i of movable()) if (!keep.includes(i.id)) sendLater(i); day().quiet = true; keep = null; save(); go('today'); },
  loud: () => { day().quiet = false; save(); render(); },
  usual: (v) => { S.usual = Math.max(5, Math.min(60, S.usual + +v)); save(); render(); },
  export: () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(S)], { type: 'application/json' })); a.download = `energy-planner-${today()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); },
  signout: async () => {
    if (!await push()) { say("Can't sign out until your changes have synced"); return; }
    try { if (!(await post('logout')).ok) throw 0; } catch { say("Couldn't sign out. Try again when you're online"); return; }
    await stopAlerts().catch(() => {}); alerts = 'off';
    signedIn = false; sync = {}; S = L.newState(); try { localStorage.removeItem(STORE); } catch {} go('signin'); render();
  },
  unlink: async () => { try { if (!(await post('unlink')).ok) throw 0; agents = 0; say('Assistants are disconnected'); } catch { say("Couldn't disconnect. Try again when you're online"); } render(); },
  alertson: async () => {
    try {
      const allowed = await Notification.requestPermission();
      if (allowed === 'granted') {
        sayBox.textContent = 'Turning on. This can take half a minute.';
        const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(no, 10000))]);
        const old = await reg.pushManager.getSubscription(); if (old) await old.unsubscribe();
        const key = Uint8Array.from(atob(pushKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
        await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      await checkAlerts(); say(alerts === 'on' ? 'Reminders are on' : "Reminders weren't turned on");
    } catch { say("Couldn't turn reminders on. Try again when you're online"); }
    render();
  },
  alertsoff: async () => { try { await stopAlerts(); alerts = 'off'; say('Reminders are off'); } catch { say("Couldn't turn them off. Try again"); } render(); },
  alerttest: async () => { try { const sub = await subscription(); if (!(await (await post('push/test', { endpoint: sub?.endpoint })).json()).ok) throw 0; say('Sent. It can take a few seconds'); } catch { say("The test couldn't be sent. Try again"); } },
  askwipe: () => { wipe = true; render(); },
  unwipe: () => { wipe = false; render(); },
  wipe: () => { S = L.newState(); if (sync.base) sync.wipe = true; wipe = false; cur = today(); save(); say('Everything deleted'); go('checkin'); },
};

function render() {
  let v = location.hash.slice(1);
  if (!views[v] || (v === 'signin' && (!server || signedIn))) v = 'today';
  if (server && !signedIn && !sync.base) v = 'signin';
  if (v === 'form' && !form) v = 'today';
  if (v === 'pattern' && !pf) v = 'patterns';
  if (v === 'goalform' && !gf) v = 'goals';
  if (v === 'goal' && !S.goals.some((g) => g.id === goalId)) v = 'goals';
  if (v === 'moment' && !L.focusOf(S)) v = 'today';
  if (v === 'morning') { cur = today(); if (!S.days[cur]?.check) v = 'checkin'; else if (!L.focusOf(S)) v = 'patterns'; }
  if (v === 'rest' && !restNow()) v = 'today';
  if (v === 'today' && cur === today()) { if (restNow()) v = 'rest'; else if (!S.days[cur]?.check) v = 'checkin'; }
  const moved = v !== view, el = document.activeElement, focus = !moved && el && (el.id ? '#' + CSS.escape(el.id) : el.dataset?.act ? `[data-act="${el.dataset.act}"][data-v="${CSS.escape(el.dataset.v)}"]` : null);
  view = v;
  document.body.classList.toggle('calm', v === 'rest' || v === 'moment');
  app.innerHTML = (broken ? `<div class="note" role="alert"><p>This browser won't let the app save. Your changes will be lost when you close it.</p></div>` : '') + (server && !signedIn && v !== 'signin' ? `<div class="note"><p>You're signed out. Changes are staying on this device.</p><div class="row">${btn('go', 'Sign in', { v: 'signin' })}</div></div>` : '') + views[v]();
  if (moved) { scrollTo(0, 0); app.querySelector('h1')?.focus({ preventScroll: true }); }
  else if (focus) app.querySelector(focus)?.focus({ preventScroll: true });
}

app.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) acts[b.dataset.act](b.dataset.v); });
app.addEventListener('submit', async (e) => {
  if (!('signin' in e.target.dataset)) return;
  e.preventDefault();
  const box = document.getElementById('password'), tell = (t) => { const el = document.getElementById('signerr'); if (el) el.textContent = t; };
  tell('');
  try {
    const res = await post('login', { password: box.value });
    if (res.status === 429) return tell('Too many tries. Wait 15 minutes, then try again.');
    if (!res.ok) { box.value = ''; return tell("That password isn't right."); }
    await connect(); await push(); go('today'); render();
  } catch { tell("Can't reach the server. Check your connection."); }
});
app.addEventListener('input', (e) => { const { in: k, ev, pf: p, gf: g, note } = e.target.dataset, v = e.target.value; if (k) form[k] = v; if (p) pf[p] = v; if (g) gf[g] = v; if (note) L.setMark(S, note.slice(0, 10), note.slice(11), { note: v }); if (ev) reflect()[ev] = v; });
app.addEventListener('change', async (e) => {
  if (e.target.dataset.ev || e.target.dataset.note) save();
  if (e.target.dataset.prompt && e.target.value) { S.prompts[e.target.dataset.prompt] = e.target.value; save(); }
  if (e.target.dataset.in === 'name' && !form.id) { const t = S.templates[L.tplKey(form.name)]; if (t) { use(t); setTimeout(render); } }
  if ('file' in e.target.dataset && e.target.files[0]) {
    try {
      const next = L.sanitize(JSON.parse(await e.target.files[0].text())), n = Object.keys(next.days).length;
      if (confirm(`Replace everything here with this backup of ${n} day${n === 1 ? '' : 's'}?`)) { S = next; save(); say('Backup restored'); }
    } catch { say("That file isn't an energy planner backup"); }
    render();
  }
});
addEventListener('hashchange', render);
addEventListener('storage', (e) => { if (e.key === STORE) { S = load(); if (!typing()) render(); } });
// Refresh the clock on the calm screens only, so nothing changes under your fingers.
function beat() {
  if (document.hidden) return;
  push();
  if (typing()) return;
  if (today() !== seen) { seen = cur = today(); picks = null; keep = null; gBack = false; go('today'); }
  else if (view === 'today' || (view === 'rest' && restNow()?.status === 'resting')) render();
}
setInterval(beat, 20000);
document.addEventListener('visibilitychange', beat);
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // A reminder was tapped while the app was already open.
  navigator.serviceWorker.addEventListener('message', (e) => { if (['today', 'morning', 'evening'].includes(e.data)) { cur = today(); if (e.data === 'evening') { evKey = lookDay(); evStep = 0; } go(e.data); push(); } });
}
addEventListener('online', push);
// Show the saved plan straight away when there is one; otherwise find out first whether to ask for a password.
if (sync.base) render();
connect().then(() => { render(); push(); });
