// schedule.js — all the scheduling rules, as pure functions (no network, no DOM).
//
// The browser (app.js) and the tests (test/schedule.test.js) both import this file,
// so every rule that decides "is this shift short?" or "can this person cover?" lives
// here and is tested. See README.md › "How the rules work" for the plain-English version.
//
// TIME MODEL
// Every moment is an integer "absolute minute": dayNumber(date) * 1440 + minutes since
// midnight. dayNumber counts days since 1970-01-01 using UTC, so daylight-saving changes
// and time zones never shift anything: "2026-12-14" + "07:00" is always the same number.
// A span is { from, to } in absolute minutes, `to` exclusive. A shift whose end time is
// at or before its start time (e.g. 23:00–07:00) runs past midnight into the next day.

export const DAY = 1440;

/** "2026-12-14" -> days since 1970-01-01. */
export function dayNumber(date) {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}

/** Days since 1970-01-01 -> "2026-12-14". */
export function dateFromDay(n) {
  return new Date(n * 86400000).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. (1970-01-01 was a Thursday.) */
export function weekday(date) {
  return (dayNumber(date) + 4) % 7;
}

/** The Sunday that starts the week containing `date`. */
export function weekStart(date) {
  return dateFromDay(dayNumber(date) - weekday(date));
}

/** "07:30" -> 450. */
export function toMin(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** A date plus start/end clock times -> span. End <= start means it ends the next day. */
export function span(date, start, end) {
  const from = dayNumber(date) * DAY + toMin(start);
  let to = dayNumber(date) * DAY + toMin(end);
  if (to <= from) to += DAY;
  return { from, to };
}

/** Absolute minute -> short US clock label: 7a, 3:30p, 12a. */
export function fmtTime(abs) {
  const m = ((abs % DAY) + DAY) % DAY;
  const h = Math.floor(m / 60), mm = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${mm ? ':' + String(mm).padStart(2, '0') : ''}${h < 12 ? 'a' : 'p'}`;
}

/** Absolute minute -> "HH:MM" (for <input type="time">). */
export function toHHMM(abs) {
  const m = ((abs % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export const overlaps = (a, b) => a.from < b.to && b.from < a.to;

/** Sort and join overlapping/touching spans. */
export function merge(spans) {
  const out = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out[out.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ from: s.from, to: s.to });
  }
  return out;
}

/** `spans` with every part covered by `holes` cut out. */
export function subtract(spans, holes) {
  let rest = merge(spans);
  for (const h of holes) {
    rest = rest.flatMap((s) => {
      if (!overlaps(s, h)) return [s];
      const parts = [];
      if (s.from < h.from) parts.push({ from: s.from, to: h.from });
      if (h.to < s.to) parts.push({ from: h.to, to: s.to });
      return parts;
    });
  }
  return rest;
}

// ---------------------------------------------------------------------------
// Staffing need
// ---------------------------------------------------------------------------

/**
 * How many staff a shift needs.
 * need:  the shift_needs record for this date + shift block, or undefined if none set.
 * house: the houses record (holds the low/medium/high defaults and the default level).
 * If she typed a number for this shift (`custom` is true) that wins, even 0
 * (e.g. every client is home for the holiday). Otherwise the activity level decides.
 */
export function requiredCount(need, house) {
  if (need?.custom) return need.required_count;
  const level = need?.activity || house.default_activity || 'medium';
  return { low: house.count_low, medium: house.count_medium, high: house.count_high }[level];
}

// ---------------------------------------------------------------------------
// Who is actually working
// ---------------------------------------------------------------------------

/** Span of an exception record. No times = the whole day. */
export function exceptionSpan(ex) {
  return ex.start && ex.end ? span(ex.date, ex.start, ex.end) : { from: dayNumber(ex.date) * DAY, to: (dayNumber(ex.date) + 1) * DAY };
}

const isOff = (ex) => ex.kind === 'callout' || ex.kind === 'pto';

/**
 * Assignments that still stand: an assignment is dropped if the same person has a
 * call-out or PTO exception overlapping it. Nothing is deleted, so if she removes the
 * call-out the person is back on the schedule. Each result gets a `.span`.
 */
export function effectiveAssignments(assignments, exceptions) {
  const off = exceptions.filter(isOff).map((ex) => ({ person: ex.person, ...exceptionSpan(ex) }));
  return assignments
    .map((a) => ({ ...a, span: span(a.date, a.start, a.end) }))
    .filter((a) => !off.some((o) => o.person === a.person && overlaps(o, a.span)));
}

// ---------------------------------------------------------------------------
// Gaps
// ---------------------------------------------------------------------------

/**
 * The uncovered parts of a shift window.
 * window:   { from, to } of the shift block.
 * required: staff needed for the whole window.
 * spans:    the working spans (one per effective assignment) — any that miss the window are ignored.
 * Returns [{ from, to, short }]: each piece of the window where fewer than `required`
 * people are on, and by how many. Neighbouring pieces with the same shortfall are joined,
 * so someone covering 7a–11a of a 7a–3p shift that needs 1 gives [{11a–3p, short 1}].
 */
export function findGaps(window, required, spans) {
  const inside = spans.filter((s) => overlaps(s, window));
  const cuts = new Set([window.from, window.to]);
  for (const s of inside) {
    if (s.from > window.from) cuts.add(s.from);
    if (s.to < window.to) cuts.add(s.to);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const on = inside.filter((s) => s.from <= a && s.to >= b).length;
    const short = required - on;
    const last = gaps[gaps.length - 1];
    if (short <= 0) continue;
    if (last && last.to === a && last.short === short) last.to = b;
    else gaps.push({ from: a, to: b, short });
  }
  return gaps;
}

// ---------------------------------------------------------------------------
// Availability and the 7-day rule
// ---------------------------------------------------------------------------

/**
 * When a person can work between day numbers `fromDay` and `toDay` (inclusive):
 * their weekly pattern, plus "extra" exceptions, minus call-out/PTO exceptions.
 * Starts one day early so an overnight pattern from the day before is included.
 */
export function availableSpans(personId, availability, exceptions, fromDay, toDay) {
  const mine = availability.filter((a) => a.person === personId);
  const myEx = exceptions.filter((e) => e.person === personId);
  const spans = [];
  for (let d = fromDay - 1; d <= toDay; d++) {
    const date = dateFromDay(d);
    for (const a of mine) if (a.weekday === weekday(date)) spans.push(span(date, a.start, a.end));
  }
  for (const e of myEx) if (e.kind === 'extra') spans.push(exceptionSpan(e));
  return subtract(spans, myEx.filter(isOff).map(exceptionSpan));
}

/** Minutes of `window` covered by `spans`. */
function coveredMinutes(window, spans) {
  return merge(spans).reduce((sum, s) => sum + Math.max(0, Math.min(s.to, window.to) - Math.max(s.from, window.from)), 0);
}

/**
 * How many days in a row the person would be working if they also worked `day`.
 * workDays: Set of day numbers they already have an (effective) assignment on.
 * An assignment counts toward the day it STARTS (an 11p–7a shift counts for the 11p day).
 */
export function streak(workDays, day) {
  let n = 1;
  for (let d = day - 1; workDays.has(d); d--) n++;
  for (let d = day + 1; workDays.has(d); d++) n++;
  return n;
}

/** 7+ days in a row is blocked; 5–6 is a warning. */
export function streakStatus(n) {
  return n >= 7 ? 'blocked' : n >= 5 ? 'warn' : 'ok';
}

/**
 * Who could fill a gap.
 * gap:   { from, to } (a piece returned by findGaps).
 * people, availability, exceptions: records from the database.
 * working: effectiveAssignments(...) for a range wide enough to see 6 days either side.
 * Returns one entry per person who is free for at least part of the gap and not already
 * working during it: { person, fit: 'full' | 'partial', streak, status }, best first —
 * allowed before warned before blocked, full before partial, shortest streak first.
 */
export function candidates(gap, people, availability, exceptions, working) {
  const day = Math.floor(gap.from / DAY);
  const order = { ok: 0, warn: 1, blocked: 2 };
  return people
    .map((p) => {
      const mine = working.filter((w) => w.person === p.id);
      if (mine.some((w) => overlaps(w.span, gap))) return null; // already on shift then
      const free = availableSpans(p.id, availability, exceptions, day, Math.floor((gap.to - 1) / DAY));
      const covered = coveredMinutes(gap, free);
      if (covered === 0) return null;
      const n = streak(new Set(mine.map((w) => Math.floor(w.span.from / DAY))), day);
      return { person: p, fit: covered >= gap.to - gap.from ? 'full' : 'partial', streak: n, status: streakStatus(n) };
    })
    .filter(Boolean)
    .sort((a, b) => order[a.status] - order[b.status] || (a.fit === 'full' ? 0 : 1) - (b.fit === 'full' ? 0 : 1) || a.streak - b.streak || a.person.name.localeCompare(b.person.name));
}
