// app.js — the whole user interface: login, Week, People, Settings, and the pop-up dialogs.
//
// How it works, in one paragraph:
//   load() fetches everything the current week needs into `st` (the app state).
//   render() rebuilds the page from `st` as HTML strings. Buttons carry data-act="…",
//   inputs data-change="…", forms data-form="…"; three document-level listeners route
//   those to the ACTIONS / CHANGES / FORMS tables at the bottom. Every write goes through
//   run(), which saves, reloads, and re-renders — the data is small, so reloading
//   everything after each change keeps the code simple and the screen always correct.
// All scheduling rules (gaps, 7-day rule, candidates) come from schedule.js.

import * as api from './api.js';
import {
  DAY, dayNumber, dateFromDay, weekStart, span, toMin, fmtTime, toHHMM, overlaps,
  requiredCount, effectiveAssignments, findGaps, candidates, availableSpans, streak, streakStatus,
} from './schedule.js';

const app = document.querySelector('#app');
const dlg = document.querySelector('#dialog');

const COLLECTIONS = ['houses', 'people', 'shift_templates', 'availability', 'exceptions', 'assignments', 'shift_needs', 'home_visits', 'cover_requests'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LEVELS = ['low', 'medium', 'high'];
const KINDS = { callout: 'Call-out', pto: 'PTO', extra: 'Extra availability' };

// --- small helpers -----------------------------------------------------------

/** Escape text before putting it in HTML (names, notes…), so typed text can't inject markup. */
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toLocaleDateString('en-CA'); // local date as YYYY-MM-DD
const label = (date, opts = { weekday: 'short', month: 'short', day: 'numeric' }) =>
  new Date(dayNumber(date) * 86400000).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
const range = (sp) => `${fmtTime(sp.from)}–${fmtTime(sp.to)}`;
const nameOf = (id) => st.people.find((p) => p.id === id)?.name ?? '(deleted)';
const opts = (values, selected, labels = {}) =>
  values.map((v) => `<option value="${esc(v)}" ${String(v) === String(selected) ? 'selected' : ''}>${esc(labels[v] ?? v)}</option>`).join('');

// --- state and loading -------------------------------------------------------

const st = { view: 'week', week: weekStart(today()), panel: null };

async function load() {
  const ws = dayNumber(st.week);
  const weekEnd = dateFromDay(ws + 6);
  // Assignments and exceptions are loaded 7 days either side of the week, because the
  // 7-day rule needs to see up to 6 days before and after any shift in this week.
  const wideFrom = dateFromDay(ws - 7), wideTo = dateFromDay(ws + 13);
  const between = (field, a, b) => `${field} >= "${a}" && ${field} <= "${b}"`;
  const [houses, templates, people, availability, exceptions, assignments, needs, visits, requests] = await Promise.all([
    api.list('houses', '', 'created'),
    api.list('shift_templates', '', 'sort,start'),
    api.list('people', '', 'name'),
    api.list('availability', '', 'weekday,start'),
    api.list('exceptions', between('date', wideFrom, wideTo), 'date'),
    api.list('assignments', between('date', wideFrom, wideTo), 'date,start'),
    api.list('shift_needs', between('date', st.week, weekEnd)),
    api.list('home_visits', `start_date <= "${weekEnd}" && end_date >= "${st.week}"`, 'start_date'),
    api.list('cover_requests', between('date', dateFromDay(ws - 1), weekEnd), 'created'),
  ]);
  // shortcut: V1 uses the first house only; V2 adds a house picker and filters by st.house.
  st.house = houses[0];
  const mine = (r) => r.house === st.house.id;
  Object.assign(st, {
    templates: templates.filter(mine), people, availability, exceptions,
    assignments: assignments.filter(mine), needs: needs.filter(mine), visits: visits.filter(mine), requests: requests.filter(mine),
  });
  // Assignments still standing after call-outs/PTO (see schedule.js effectiveAssignments).
  st.working = effectiveAssignments(st.assignments, st.exceptions);
}

/** Everything about one shift block on one date: need, who's on, and the gaps. */
function cellInfo(date, t) {
  const win = span(date, t.start, t.end);
  const need = st.needs.find((n) => n.template === t.id && n.date === date);
  const required = requiredCount(need, st.house);
  const all = st.assignments.map((a) => ({ ...a, span: span(a.date, a.start, a.end) })).filter((a) => overlaps(a.span, win));
  const on = st.working.filter((a) => overlaps(a.span, win));
  return { win, need, required, all, on, gaps: findGaps(win, required, on.map((a) => a.span)) };
}

/** Days-in-a-row check for putting `personId` on a shift starting on day `day`. */
function streakFor(personId, day) {
  const days = new Set(st.working.filter((w) => w.person === personId).map((w) => Math.floor(w.span.from / DAY)));
  const n = streak(days, day);
  return { n, status: streakStatus(n) };
}

// --- views -------------------------------------------------------------------

function renderLogin() {
  return `<form class="login card" data-form="login">
    <h1>House Schedule</h1>
    <label>Email <input name="email" type="email" autocomplete="username" required></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
    <button>Sign in</button>
  </form>`;
}

function renderNav() {
  const tab = (v, text) => `<button class="tab ${st.view === v ? 'active' : ''}" data-act="view" data-view="${v}" ${st.view === v ? 'aria-current="page"' : ''}>${text}</button>`;
  return `<nav>${tab('week', 'Week')}${tab('people', 'People')}${tab('settings', 'Settings')}
    <span class="spacer"></span><span class="muted">${esc(st.house?.name)}</span><button class="link" data-act="signout">Sign out</button></nav>`;
}

function renderWeek() {
  if (!st.templates.length) return '<p class="card">No shift blocks yet — add them in Settings.</p>';
  const ws = dayNumber(st.week);
  let gapCount = 0;
  const days = [...Array(7)].map((_, i) => dateFromDay(ws + i)).map((date) => {
    const away = st.visits.filter((v) => v.start_date <= date && v.end_date >= date);
    const cells = st.templates.map((t) => {
      const c = cellInfo(date, t);
      gapCount += c.gaps.length;
      const standing = new Set(c.on.map((a) => a.id));
      const level = c.need?.custom ? '' : (c.need?.activity || st.house.default_activity);
      const ids = `data-date="${date}" data-template="${t.id}"`;
      const staff = c.all.map((a) => {
        const partial = a.span.from > c.win.from || a.span.to < c.win.to;
        return `<li class="${standing.has(a.id) ? '' : 'out'}">${esc(nameOf(a.person))}
          ${partial ? `<span class="muted">${range(a.span)}</span>` : ''}
          ${standing.has(a.id) ? '' : '<span class="tag">called out</span>'}
          <button class="x" data-act="unassign" data-id="${a.id}" aria-label="Remove ${esc(nameOf(a.person))} from this shift">×</button></li>`;
      }).join('');
      const gaps = c.gaps.map((g) => `<button class="gap" data-act="gap" data-from="${g.from}" data-to="${g.to}">${range(g)} · ${g.short} short</button>`).join('');
      return `<section class="cell ${c.gaps.length ? 'short' : 'ok'}">
        <header><strong>${esc(t.name)}</strong> <span class="muted">${range(c.win)}</span></header>
        <div class="need">
          <select data-change="activity" ${ids} aria-label="Activity level, ${esc(t.name)} ${label(date)}">
            ${opts(LEVELS, level)}${c.need?.custom ? '<option value="" selected>custom</option>' : ''}
          </select>
          <label>need <input type="number" min="0" max="20" value="${c.required}" data-change="count" ${ids}></label>
        </div>
        <ul class="staff">${staff}</ul>${gaps}
        <button class="link" data-act="assign" ${ids}>+ Assign</button>
      </section>`;
    }).join('');
    return `<div class="day ${date === today() ? 'today' : ''}">
      <h3>${label(date)}</h3>
      ${away.length ? `<p class="away">Home visit: ${away.map((v) => esc(v.client)).join(', ')}</p>` : ''}
      ${cells}</div>`;
  }).join('');
  return `<div class="weekbar">
      <button data-act="week" data-step="-7" aria-label="Previous week">‹</button>
      <h2>Week of ${label(st.week, { month: 'long', day: 'numeric', year: 'numeric' })}</h2>
      <button data-act="week" data-step="7" aria-label="Next week">›</button>
      <button data-act="week" data-step="0">This week</button>
      <button data-act="visits">Home visits</button>
    </div>
    <p class="summary ${gapCount ? 'bad' : 'good'}">${gapCount ? `${gapCount} gap${gapCount > 1 ? 's' : ''} to fill` : 'Fully staffed'}</p>
    <div class="week">${days}</div>`;
}

function renderPeople() {
  const rows = st.people.map((p) => `<tr class="${p.active ? '' : 'inactive'}">
      <td><button class="link" data-act="person" data-id="${p.id}">${esc(p.name)}</button></td>
      <td>${esc(p.type)}</td><td>${p.phone ? `<a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : ''}</td>
      <td>${esc(p.qualifications)}</td><td>${p.active ? '' : 'inactive'}</td></tr>`).join('');
  return `<div class="card"><div class="row"><h2>People</h2><button data-act="person">+ Add person</button></div>
    <div class="scroll"><table><thead><tr><th>Name</th><th>Type</th><th>Phone</th><th>Qualifications</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5">Nobody yet.</td></tr>'}</tbody></table></div></div>`;
}

function renderSettings() {
  const h = st.house;
  const templates = st.templates.map((t) => `<form class="inline" data-form="template" data-id="${t.id}">
      <input name="name" value="${esc(t.name)}" aria-label="Name" required>
      <input name="start" type="time" value="${t.start}" aria-label="Start" required>
      <input name="end" type="time" value="${t.end}" aria-label="End" required>
      <input name="sort" type="number" value="${t.sort}" aria-label="Order" class="narrow">
      <button>Save</button><button type="button" class="link danger" data-act="deltemplate" data-id="${t.id}">Delete</button>
    </form>`).join('');
  return `<div class="card"><h2>House</h2>
    <form data-form="house" class="grid">
      <label>Name <input name="name" value="${esc(h.name)}" required></label>
      <label>Low needs <input name="count_low" type="number" min="0" value="${h.count_low}"></label>
      <label>Medium needs <input name="count_medium" type="number" min="0" value="${h.count_medium}"></label>
      <label>High needs <input name="count_high" type="number" min="0" value="${h.count_high}"></label>
      <label>Default level <select name="default_activity">${opts(LEVELS, h.default_activity)}</select></label>
      <button>Save</button>
    </form></div>
  <div class="card"><h2>Shift blocks</h2>
    <p class="muted">An end time at or before the start time runs past midnight (e.g. 23:00–07:00).</p>
    ${templates}
    <form class="inline" data-form="template">
      <input name="name" placeholder="New block name" aria-label="Name" required>
      <input name="start" type="time" aria-label="Start" required><input name="end" type="time" aria-label="End" required>
      <input name="sort" type="number" value="${st.templates.length}" aria-label="Order" class="narrow"><button>Add</button>
    </form></div>
  <div class="card"><h2>Backup</h2>
    <p class="muted">Downloads every record as one JSON file. The server also keeps its own backups (see README).</p>
    <button data-act="export">Download backup</button></div>`;
}

// --- dialogs -----------------------------------------------------------------

const PANELS = {
  /** Fill a gap: cover log + ranked candidates. */
  gap({ from, to }) {
    const gap = { from, to };
    const day = Math.floor(from / DAY);
    const log = st.requests.filter((r) => overlaps(span(r.date, r.start, r.end), gap));
    const lastStatus = (pid) => log.filter((r) => r.person === pid).at(-1)?.status;
    const list = candidates(gap, st.people.filter((p) => p.active), st.availability, st.exceptions, st.working);
    const btn = (pid, status, text, disabled = false) =>
      `<button data-act="cover" data-person="${pid}" data-status="${status}" ${disabled ? 'disabled' : ''}>${text}</button>`;
    const rows = list.map((c) => {
      const p = c.person, last = lastStatus(p.id);
      const rule = c.status === 'blocked' ? `<span class="tag bad">would be ${c.streak} days in a row — not allowed</span>`
        : c.status === 'warn' ? `<span class="tag warn">day ${c.streak} in a row</span>` : '';
      return `<li class="cand ${c.status}">
        <div><strong>${esc(p.name)}</strong> <span class="muted">${esc(p.type)}</span>
          ${c.fit === 'partial' ? '<span class="tag">free for part of it</span>' : ''} ${rule}
          ${last ? `<span class="tag ${last}">${last}</span>` : ''}
          <div class="muted">${esc(p.qualifications)}</div></div>
        <div class="actions">${p.phone ? `<a class="button" href="tel:${esc(p.phone)}">Call</a><a class="button" href="sms:${esc(p.phone)}">Text</a>` : ''}
          ${btn(p.id, 'asked', 'Asked')}${btn(p.id, 'declined', 'Declined')}${btn(p.id, 'accepted', 'Accepted', c.status === 'blocked')}</div></li>`;
    }).join('');
    return `<h2>${label(dateFromDay(day))} · ${range(gap)}</h2>
      ${log.length ? `<h3>Asked so far</h3><ul class="log">${log.map((r) => `<li>${esc(nameOf(r.person))} — ${r.status} <span class="muted">${new Date(r.created).toLocaleString()}</span></li>`).join('')}</ul>` : ''}
      <h3>Who could cover</h3>
      <ul class="cands">${rows || '<li>Nobody with availability entered is free then.</li>'}</ul>
      <p class="muted">Not listed? Close this and use “+ Assign” on the shift. Availability comes from each person's weekly pattern (People tab).</p>`;
  },

  /** Put someone on a shift (any times, so partial shifts work). */
  assign({ date, template }) {
    const t = st.templates.find((x) => x.id === template);
    const people = st.people.filter((p) => p.active);
    return `<h2>Assign · ${esc(t.name)} · ${label(date)}</h2>
      <form data-form="assign" data-date="${date}" class="grid">
        <label>Person <select name="person" required><option value="">Choose…</option>${people.map((p) => `<option value="${p.id}">${esc(p.name)} (${esc(p.type)})</option>`).join('')}</select></label>
        <label>Start <input name="start" type="time" value="${t.start}" required></label>
        <label>End <input name="end" type="time" value="${t.end}" required></label>
        <label>Note <input name="note"></label>
        <button>Assign</button>
      </form>`;
  },

  /** Home visits overlapping this week, plus a form to add one. */
  visits() {
    const rows = st.visits.map((v) => `<li>${esc(v.client)}: ${label(v.start_date)} – ${label(v.end_date)} ${esc(v.note)}
      <button class="link danger" data-act="delvisit" data-id="${v.id}">Delete</button></li>`).join('');
    return `<h2>Home visits this week</h2>
      <p class="muted">Use initials only. Visits show on the timeline; lower the “need” number on affected shifts by hand.</p>
      <ul>${rows || '<li>None.</li>'}</ul>
      <form data-form="visit" class="grid">
        <label>Client initials <input name="client" maxlength="12" required></label>
        <label>From <input name="start_date" type="date" value="${st.week}" required></label>
        <label>To <input name="end_date" type="date" value="${st.week}" required></label>
        <label>Note <input name="note"></label>
        <button>Add visit</button>
      </form>`;
  },

  /** Add or edit a person, their weekly pattern, and their one-off exceptions. */
  person({ id }) {
    const p = st.people.find((x) => x.id === id) ?? { active: true, type: 'staff' };
    const form = `<form data-form="person" ${id ? `data-id="${id}"` : ''} class="grid">
        <label>Name <input name="name" value="${esc(p.name)}" required></label>
        <label>Phone <input name="phone" type="tel" value="${esc(p.phone)}"></label>
        <label>Type <select name="type">${opts(['staff', 'sub', 'residential'], p.type)}</select></label>
        <label>Qualifications <input name="qualifications" value="${esc(p.qualifications)}" placeholder="med cert, drives"></label>
        <label>Notes <input name="notes" value="${esc(p.notes)}"></label>
        <label class="check"><input name="active" type="checkbox" ${p.active ? 'checked' : ''}> Active</label>
        <button>${id ? 'Save' : 'Add person'}</button>
        ${id ? `<button type="button" class="link danger" data-act="delperson" data-id="${id}">Delete person</button>` : ''}
      </form>`;
    if (!id) return `<h2>New person</h2>${form}`;
    const avail = st.availability.filter((a) => a.person === id).map((a) => `<li>${WEEKDAYS[a.weekday]} ${fmtTime(toMin(a.start))}–${fmtTime(toMin(a.end))}
      <button class="link danger" data-act="delavail" data-id="${a.id}">Remove</button></li>`).join('');
    const exs = (st.personExceptions ?? []).map((e) => `<li>${label(e.date)} · ${KINDS[e.kind]} ${e.start ? `${e.start}–${e.end}` : '(all day)'} ${esc(e.note)}
      <button class="link danger" data-act="delexception" data-id="${e.id}">Remove</button></li>`).join('');
    return `<h2>${esc(p.name)}</h2>${form}
      <h3>Weekly availability</h3><ul>${avail || '<li>None — they will never show as a candidate.</li>'}</ul>
      <form data-form="avail" data-person="${id}" class="inline">
        <select name="weekday" aria-label="Day">${opts([0, 1, 2, 3, 4, 5, 6], 1, WEEKDAYS)}</select>
        <input name="start" type="time" value="07:00" aria-label="From" required><input name="end" type="time" value="15:00" aria-label="To" required>
        <button>Add</button></form>
      <h3>Call-outs, PTO, extra days <span class="muted">(last 30 days onward)</span></h3><ul>${exs || '<li>None.</li>'}</ul>
      <form data-form="exception" data-person="${id}" class="inline">
        <input name="date" type="date" value="${today()}" aria-label="Date" required>
        <select name="kind" aria-label="Kind">${opts(Object.keys(KINDS), 'callout', KINDS)}</select>
        <input name="start" type="time" aria-label="From (blank = all day)"><input name="end" type="time" aria-label="To (blank = all day)">
        <input name="note" placeholder="Note" aria-label="Note"><button>Add</button></form>
      <p class="muted">Leave the times blank for the whole day. A call-out or PTO takes them off any shift it overlaps.</p>`;
  },
};

// --- rendering ---------------------------------------------------------------

function render() {
  if (!api.isSignedIn()) { app.innerHTML = renderLogin(); if (dlg.open) dlg.close(); return; }
  app.innerHTML = renderNav() + { week: renderWeek, people: renderPeople, settings: renderSettings }[st.view]();
  if (st.panel) {
    dlg.innerHTML = `<button class="x close" data-act="close" aria-label="Close">×</button>${PANELS[st.panel.type](st.panel)}`;
    if (!dlg.open) dlg.showModal();
  } else if (dlg.open) dlg.close();
}

async function refresh() {
  await load();
  if (st.panel?.type === 'person' && st.panel.id) {
    st.personExceptions = await api.list('exceptions', `person = "${st.panel.id}" && date >= "${dateFromDay(dayNumber(today()) - 30)}"`, 'date');
  }
  render();
}

/** Do a change, then reload and redraw. Errors are shown instead of silently lost. */
async function run(fn) {
  try { await fn(); await refresh(); } catch (err) { alert(err.message); }
}

/** Create or update the shift_needs row for one shift block on one date. */
function saveNeed({ date, template }, fields) {
  const need = st.needs.find((n) => n.template === template && n.date === date);
  return need ? api.update('shift_needs', need.id, fields)
    : api.create('shift_needs', { house: st.house.id, template, date, activity: st.house.default_activity, required_count: 0, ...fields });
}

/** Refuse an assignment that overlaps the person's other shifts or breaks the 7-day rule. */
function checkAssignment(personId, date, start, end) {
  const sp = span(date, start, end);
  if (st.working.some((w) => w.person === personId && overlaps(w.span, sp))) throw new Error(`${nameOf(personId)} is already working then.`);
  const s = streakFor(personId, dayNumber(date));
  if (s.status === 'blocked') throw new Error(`${nameOf(personId)} would be working ${s.n} days in a row (7 is not allowed).`);
  if (s.status === 'warn' && !confirm(`${nameOf(personId)} will be on day ${s.n} in a row. Assign anyway?`)) throw new Error('Not assigned.');
}

// --- event routing -----------------------------------------------------------

const ACTIONS = {
  view: ({ view }) => { st.view = view; st.panel = null; render(); },
  week: ({ step }) => run(() => { st.week = +step ? dateFromDay(dayNumber(st.week) + +step) : weekStart(today()); }),
  signout: () => { api.signOut(); render(); },
  close: () => { st.panel = null; render(); },
  gap: ({ from, to }) => { st.panel = { type: 'gap', from: +from, to: +to }; render(); },
  assign: ({ date, template }) => { st.panel = { type: 'assign', date, template }; render(); },
  visits: () => { st.panel = { type: 'visits' }; render(); },
  person: ({ id }) => { st.panel = { type: 'person', id }; st.personExceptions = []; run(() => {}); },
  unassign: ({ id }) => confirm('Remove this person from the shift?') && run(() => api.remove('assignments', id)),
  delvisit: ({ id }) => run(() => api.remove('home_visits', id)),
  delavail: ({ id }) => run(() => api.remove('availability', id)),
  delexception: ({ id }) => run(() => api.remove('exceptions', id)),
  deltemplate: ({ id }) => confirm('Delete this shift block? Its activity levels are deleted too; assignments stay.') && run(() => api.remove('shift_templates', id)),
  delperson: ({ id }) => confirm('Delete this person and all their shifts, availability and history? Untick "Active" instead to keep history.')
    && run(async () => { await api.remove('people', id); st.panel = null; }),
  cover: ({ person, status }) => run(async () => {
    const { from, to } = st.panel;
    const gap = { from, to };
    let piece = gap;
    if (status === 'accepted') {
      // Assign the largest part of the gap they're free for (all of it if fully free).
      const day = Math.floor(from / DAY);
      piece = availableSpans(person, st.availability, st.exceptions, day, day + 1)
        .map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, to) }))
        .filter((s) => s.to > s.from)
        .sort((a, b) => (b.to - b.from) - (a.to - a.from))[0] ?? gap;
      const date = dateFromDay(Math.floor(piece.from / DAY));
      checkAssignment(person, date, toHHMM(piece.from), toHHMM(piece.to));
      await api.create('assignments', { house: st.house.id, person, date, start: toHHMM(piece.from), end: toHHMM(piece.to), note: 'covered gap' });
      st.panel = null;
    }
    await api.create('cover_requests', { house: st.house.id, person, status, date: dateFromDay(Math.floor(gap.from / DAY)), start: toHHMM(gap.from), end: toHHMM(gap.to) });
  }),
  export: async () => {
    try {
      const data = Object.fromEntries(await Promise.all(COLLECTIONS.map(async (c) => [c, await api.list(c)])));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `house-schedule-${today()}.json`;
      a.click();
    } catch (err) { alert(err.message); }
  },
};

const CHANGES = {
  activity: (el) => run(() => saveNeed(el.dataset, { activity: el.value, custom: false })),
  count: (el) => run(() => saveNeed(el.dataset, { custom: true, required_count: Math.max(0, +el.value || 0) })),
};

const FORMS = {
  login: (d) => run(() => api.signIn(d.email, d.password)),
  house: (d) => run(() => api.update('houses', st.house.id, { ...d, count_low: +d.count_low, count_medium: +d.count_medium, count_high: +d.count_high })),
  template: (d, { id }) => run(() => (id ? api.update('shift_templates', id, { ...d, sort: +d.sort }) : api.create('shift_templates', { ...d, sort: +d.sort, house: st.house.id }))),
  assign: (d, { date }) => run(async () => {
    checkAssignment(d.person, date, d.start, d.end);
    await api.create('assignments', { ...d, date, house: st.house.id });
    st.panel = null;
  }),
  visit: (d) => run(async () => {
    if (d.end_date < d.start_date) throw new Error('"To" is before "From".');
    await api.create('home_visits', { ...d, house: st.house.id });
  }),
  person: (d, { id }) => run(async () => {
    const data = { ...d, active: Boolean(d.active) };
    const saved = id ? await api.update('people', id, data) : await api.create('people', data);
    st.panel = { type: 'person', id: saved.id }; // new person: stay open to add availability
  }),
  avail: (d, { person }) => run(() => api.create('availability', { ...d, weekday: +d.weekday, person })),
  exception: (d, { person }) => run(async () => {
    if (Boolean(d.start) !== Boolean(d.end)) throw new Error('Fill both times, or leave both blank for the whole day.');
    await api.create('exceptions', { ...d, person });
  }),
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) ACTIONS[el.dataset.act](el.dataset);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el) CHANGES[el.dataset.change](el);
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  FORMS[f.dataset.form](Object.fromEntries(new FormData(f)), f.dataset);
});
dlg.addEventListener('close', () => { if (st.panel) { st.panel = null; render(); } }); // Esc key

// --- start -------------------------------------------------------------------

if (api.isSignedIn()) {
  api.refreshAuth().then(refresh, () => { api.signOut(); render(); });
} else {
  render();
}
