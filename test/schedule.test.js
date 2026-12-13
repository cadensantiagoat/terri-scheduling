// Tests for pb_public/schedule.js — the scheduling rules. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as s from '../pb_public/schedule.js';

const house = { count_low: 3, count_medium: 4, count_high: 5, default_activity: 'medium' };
const at = (date, hhmm) => s.dayNumber(date) * s.DAY + s.toMin(hhmm);
const MON = '2026-12-14'; // a Monday

test('dates and weekdays', () => {
  assert.equal(s.weekday(MON), 1);
  assert.equal(s.weekStart(MON), '2026-12-13');
  assert.equal(s.dateFromDay(s.dayNumber(MON)), MON);
});

test('overnight span ends the next day', () => {
  const sp = s.span(MON, '23:00', '07:00');
  assert.equal(sp.to - sp.from, 8 * 60);
  assert.equal(s.fmtTime(sp.from), '11p');
  assert.equal(s.fmtTime(sp.to), '7a');
  assert.equal(s.fmtTime(at(MON, '12:30')), '12:30p');
});

test('required count: activity level, default level, and custom override (even 0)', () => {
  assert.equal(s.requiredCount(undefined, house), 4);
  assert.equal(s.requiredCount({ activity: 'high' }, house), 5);
  assert.equal(s.requiredCount({ activity: 'high', custom: true, required_count: 2 }, house), 2);
  assert.equal(s.requiredCount({ activity: 'low', custom: true, required_count: 0 }, house), 0);
});

test('gaps show exact uncovered hours for partial coverage', () => {
  const win = s.span(MON, '07:00', '15:00');
  const gaps = s.findGaps(win, 2, [s.span(MON, '07:00', '15:00'), s.span(MON, '07:00', '11:00')]);
  assert.deepEqual(gaps, [{ from: at(MON, '11:00'), to: at(MON, '15:00'), short: 1 }]);
});

test('gaps with different shortfalls stay separate; fully covered gives none', () => {
  const win = s.span(MON, '07:00', '15:00');
  const gaps = s.findGaps(win, 2, [s.span(MON, '11:00', '15:00')]);
  assert.deepEqual(gaps.map((g) => g.short), [2, 1]);
  assert.deepEqual(s.findGaps(win, 1, [s.span(MON, '06:00', '16:00')]), []);
});

test('call-out removes the assignment from coverage without deleting it', () => {
  const asg = [{ person: 'a', date: MON, start: '07:00', end: '15:00' }, { person: 'b', date: MON, start: '07:00', end: '15:00' }];
  const ex = [{ person: 'a', date: MON, kind: 'callout' }];
  assert.deepEqual(s.effectiveAssignments(asg, ex).map((a) => a.person), ['b']);
});

test('availability = weekly pattern + extra − call-out/PTO', () => {
  const avail = [{ person: 'a', weekday: 1, start: '07:00', end: '15:00' }];
  const ex = [{ person: 'a', date: MON, kind: 'pto', start: '07:00', end: '09:00' }, { person: 'a', date: '2026-12-15', kind: 'extra', start: '15:00', end: '23:00' }];
  const d = s.dayNumber(MON);
  const free = s.availableSpans('a', avail, ex, d, d + 1);
  assert.deepEqual(free, [s.span(MON, '09:00', '15:00'), s.span('2026-12-15', '15:00', '23:00')]);
});

test('overnight pattern from the day before counts', () => {
  const avail = [{ person: 'a', weekday: 0, start: '23:00', end: '07:00' }]; // Sunday night
  const d = s.dayNumber(MON);
  assert.deepEqual(s.availableSpans('a', avail, [], d, d), [s.span('2026-12-13', '23:00', '07:00')]);
});

test('streak counts days in a row on both sides; 5–6 warn, 7 blocked', () => {
  const d = s.dayNumber(MON);
  const days = new Set([d - 3, d - 2, d - 1, d + 1, d + 2]);
  assert.equal(s.streak(days, d), 6);
  assert.equal(s.streakStatus(4), 'ok');
  assert.equal(s.streakStatus(5), 'warn');
  assert.equal(s.streakStatus(6), 'warn');
  assert.equal(s.streakStatus(7), 'blocked');
});

test('candidates: free, partial, busy, blocked — sorted best first', () => {
  const people = [{ id: 'free', name: 'Free' }, { id: 'part', name: 'Part' }, { id: 'busy', name: 'Busy' }, { id: 'tired', name: 'Tired' }, { id: 'none', name: 'None' }];
  const wd = s.weekday(MON);
  const avail = [
    { person: 'free', weekday: wd, start: '07:00', end: '15:00' },
    { person: 'part', weekday: wd, start: '07:00', end: '11:00' },
    { person: 'busy', weekday: wd, start: '07:00', end: '15:00' },
    { person: 'tired', weekday: wd, start: '07:00', end: '15:00' },
  ];
  const asg = [{ person: 'busy', date: MON, start: '07:00', end: '15:00' }];
  for (let i = 1; i <= 6; i++) asg.push({ person: 'tired', date: s.dateFromDay(s.dayNumber(MON) - i), start: '07:00', end: '15:00' });
  const working = s.effectiveAssignments(asg, []);
  const list = s.candidates(s.span(MON, '07:00', '15:00'), people, avail, [], working);
  assert.deepEqual(list.map((c) => [c.person.id, c.fit, c.status]), [['free', 'full', 'ok'], ['part', 'partial', 'ok'], ['tired', 'full', 'blocked']]);
  assert.equal(list[2].streak, 7);
});
