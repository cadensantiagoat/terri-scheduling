/// <reference path="../pb_data/types.d.ts" />
// 1700000000_init.js — creates the whole V1 database the first time PocketBase starts.
//
// PocketBase runs every file in pb_migrations/ once, in filename order, and remembers which
// ones ran (in pb_data). To change the schema later, ADD a new migration file; never edit
// this one after it has run on the server. See README.md › "Data model" for what each
// collection means.
//
// Security: every collection requires a logged-in user, and public sign-up on the `users`
// collection is turned off, so the only accounts are ones created in the admin UI.

const SIGNED_IN = '@request.auth.id != ""';
const DATE = '^\\d{4}-\\d{2}-\\d{2}$';           // "2026-12-14"
const TIME = '^([01]\\d|2[0-3]):[0-5]\\d$';       // "07:00" (24-hour)

// Order matters: collections are created top to bottom and deleted bottom to top.
const NAMES = ['houses', 'people', 'shift_templates', 'availability', 'exceptions', 'assignments', 'shift_needs', 'home_visits', 'cover_requests'];

migrate((app) => {
  const ids = {};
  const make = (name, fields, indexes = []) => {
    const c = new Collection({
      type: 'base', name, fields, indexes,
      listRule: SIGNED_IN, viewRule: SIGNED_IN, createRule: SIGNED_IN, updateRule: SIGNED_IN, deleteRule: SIGNED_IN,
    });
    c.fields.add(new AutodateField({ name: 'created', onCreate: true }));
    c.fields.add(new AutodateField({ name: 'updated', onCreate: true, onUpdate: true }));
    app.save(c);
    ids[name] = c.id;
  };
  const rel = (name, target, extra = {}) => ({ name, type: 'relation', collectionId: ids[target], maxSelect: 1, required: true, cascadeDelete: true, ...extra });
  const text = (name, extra = {}) => ({ name, type: 'text', ...extra });
  const date = (name, required = true) => text(name, { required, pattern: DATE });
  const time = (name, required = true) => text(name, { required, pattern: TIME });
  const num = (name, extra = {}) => ({ name, type: 'number', onlyInt: true, min: 0, ...extra });
  const select = (name, values, required = true) => ({ name, type: 'select', values, maxSelect: 1, required });

  // A residential house. V1 has one; every schedule row points at a house so V2 can add more.
  make('houses', [
    text('name', { required: true }),
    num('count_low'), num('count_medium'), num('count_high'),   // staff needed per activity level
    select('default_activity', ['low', 'medium', 'high']),      // used when a shift has no level set
  ]);

  // Staff, subs and residential staff — one bank shared by all houses.
  make('people', [
    text('name', { required: true }),
    text('phone'),
    select('type', ['staff', 'sub', 'residential']),
    text('qualifications'),                    // comma-separated tags, e.g. "med cert, drives"
    text('notes'),
    { name: 'active', type: 'bool' },          // unticked = hidden from lists, history kept
  ]);

  // The shift blocks she defines in Settings, e.g. Day 07:00–15:00.
  make('shift_templates', [
    rel('house', 'houses'),
    text('name', { required: true }),
    time('start'), time('end'),                // end <= start means it runs past midnight
    num('sort'),                               // display order
  ]);

  // A person's normal weekly pattern: one row per weekday + time range they can work.
  make('availability', [
    rel('person', 'people'),
    num('weekday', { max: 6 }),                // 0 = Sunday … 6 = Saturday
    time('start'), time('end'),
  ]);

  // One-off changes to the pattern. No start/end = the whole day.
  make('exceptions', [
    rel('person', 'people'),
    date('date'),
    select('kind', ['callout', 'pto', 'extra']),   // callout/pto = can't work; extra = can work
    time('start', false), time('end', false),
    text('note'),
  ]);

  // Who is scheduled to work. Times are free-form so partial shifts work.
  make('assignments', [
    rel('house', 'houses'),
    rel('person', 'people'),
    date('date'),                              // the day the shift STARTS
    time('start'), time('end'),
    text('note'),
  ]);

  // Activity level for one shift block on one date. Missing row = house default.
  make('shift_needs', [
    rel('house', 'houses'),
    rel('template', 'shift_templates'),
    date('date'),
    select('activity', ['low', 'medium', 'high']),
    { name: 'custom', type: 'bool' },          // true = use required_count instead of the level
    num('required_count'),
  ], ['CREATE UNIQUE INDEX idx_shift_needs_template_date ON shift_needs (template, date)']);

  // A client away on a home visit. Initials only — never full names.
  make('home_visits', [
    rel('house', 'houses'),
    text('client', { required: true, max: 12 }),
    date('start_date'), date('end_date'),
    text('note'),
  ]);

  // Log of who she asked to cover a gap, and what they said.
  make('cover_requests', [
    rel('house', 'houses'),
    rel('person', 'people'),
    date('date'),
    time('start'), time('end'),                // the gap that was offered
    select('status', ['asked', 'declined', 'accepted']),
    text('note'),
  ]);

  // Starting data she can edit: one house with the agreed defaults and a 3 x 8h day.
  const house = new Record(app.findCollectionByNameOrId('houses'));
  house.set('name', 'Main house');
  house.set('count_low', 3); house.set('count_medium', 4); house.set('count_high', 5);
  house.set('default_activity', 'medium');
  app.save(house);
  [['Day', '07:00', '15:00'], ['Evening', '15:00', '23:00'], ['Overnight', '23:00', '07:00']].forEach(([name, start, end], i) => {
    const t = new Record(app.findCollectionByNameOrId('shift_templates'));
    t.set('house', house.id); t.set('name', name); t.set('start', start); t.set('end', end); t.set('sort', i);
    app.save(t);
  });

  // No public sign-up: accounts are created by the admin only.
  const users = app.findCollectionByNameOrId('users');
  users.createRule = null;
  app.save(users);

  // Slow down password guessing, and read the visitor's real IP from Caddy's header.
  const settings = app.settings();
  settings.meta.appName = 'House Schedule';
  settings.rateLimits.enabled = true;
  settings.trustedProxy.headers = ['X-Forwarded-For'];
  // Nightly database backup at 03:00 into pb_data/backups, keeping 14. Same disk as the
  // database, so README › Backups also copies them off the VM.
  settings.backups.cron = '0 3 * * *';
  settings.backups.cronMaxKeep = 14;
  app.save(settings);
}, (app) => {
  for (const name of [...NAMES].reverse()) app.delete(app.findCollectionByNameOrId(name));
  const users = app.findCollectionByNameOrId('users');
  users.createRule = '';
  app.save(users);
});
