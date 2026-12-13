# House Schedule

A weekly staffing timeline for one residential care house. It shows where a shift is short-staffed, down to the exact hours, and who from the staff/sub/residential bank could fill it without breaking the "no 7 days in a row" rule.

Built for one manager. It runs on the homelab at `https://schedule.cadensantiago.com`.

- Requirements and the reasoning behind them: [requirements-expanded.md](requirements-expanded.md)
- Status: **V1** (one house). V2 (several houses sharing one bank) is planned; see [V2 notes](#v2-notes).

---

## How she uses it

1. **Settings:** set the shift blocks (seeded as Day 7a–3p, Evening 3p–11p, Overnight 11p–7a) and the staff needed per activity level (low 3, medium 4, high 5).
2. **People:** add everyone with phone, type (staff / sub / residential), qualification tags, and their **weekly availability** (e.g. Mon 07:00–15:00).
3. **Week:** each day has a card per shift block.
   - Pick the activity level, or type a number in **need** to override it, e.g. when clients are on a home visit.
   - **+ Assign** puts someone on the shift. Times are editable, so partial shifts work.
   - **Red buttons** are gaps, like `11a–3p · 1 short`. Tap one to see who could cover, with Call / Text buttons, and log **Asked / Declined / Accepted**. Accepted puts the person on the schedule.
   - **Home visits:** record clients away (initials only). They show on the timeline as a reminder to lower the need.
4. **Call-outs / PTO:** on the person's page, add an exception. They drop off any shift it overlaps and the gap appears. Delete the exception and they're back on.

---

## Architecture

```
Browser (phone / laptop)
   │  HTTPS
   ▼
Caddy  (existing homelab reverse proxy, ~/media/caddy/Caddyfile)
   │  http://schedule:8090   (Docker network, no published ports)
   ▼
PocketBase container  ─ serves pb_public/ (the page)
                      ─ REST API /api/... (login + data)
                      ─ SQLite database in pb_data/ (volume on the VM)
```

One container does everything. [PocketBase](https://pocketbase.io) is a single Go binary: a SQLite database with a REST API, user accounts, an admin UI, and a static file server. The page is plain HTML/CSS/JavaScript modules, with **no build step and no npm dependencies**, so there is nothing to compile or keep updated except PocketBase itself.

### Files

| Path | What it is |
|---|---|
| `pb_public/index.html` | The single page shell. |
| `pb_public/app.js` | The whole UI: login, Week / People / Settings views, dialogs, and event handling. Starts with a one-paragraph explanation of how it's wired. |
| `pb_public/schedule.js` | **All scheduling rules** as pure functions: time math, gaps, availability, 7-day rule, candidate ranking. No network, no DOM. |
| `pb_public/api.js` | ~60-line client for PocketBase's REST API (login, list, create, update, delete). |
| `pb_public/style.css` | Styles. 7 columns on wide screens, one stacked list under 900px. Light/dark follows the device. |
| `pb_migrations/1700000000_init.js` | Creates every database table and access rule, seeds the first house, locks sign-up, sets rate limits and nightly backups. Runs once, automatically. |
| `test/schedule.test.js` | Tests for `schedule.js`. Run `npm test` (needs Node 20+). |
| `Dockerfile` | Builds the image: downloads a pinned PocketBase release, checks its SHA-256, adds migrations and page. |
| `deploy/compose-service.yml` | Service block to paste into the homelab's `~/media/compose.yml`. |
| `deploy/Caddyfile-site` | Site block to paste into the homelab Caddyfile. |

---

## Data model

PocketBase calls tables "collections". All of them need a signed-in user for every operation.

| Collection | One row is… | Key fields |
|---|---|---|
| `users` | a login (built in to PocketBase) | email, password. **Public sign-up is off**: accounts are made in the admin UI. |
| `houses` | a house | `count_low/medium/high` (staff per level), `default_activity` |
| `people` | a staff member, sub or residential staff (shared by all houses) | `name`, `phone`, `type`, `qualifications` (comma-separated text), `active` |
| `shift_templates` | a shift block of a house | `name`, `start`, `end` (`"HH:MM"`, end ≤ start = overnight), `sort` |
| `availability` | one weekly slot a person can work | `person`, `weekday` (0 = Sun), `start`, `end` |
| `exceptions` | a one-off change | `person`, `date`, `kind` (`callout` / `pto` / `extra`), optional `start`/`end` (blank = all day) |
| `assignments` | someone scheduled to work | `house`, `person`, `date` (the day it **starts**), `start`, `end` |
| `shift_needs` | the activity level of one block on one date | `template`, `date`, `activity`, `custom` + `required_count` (manual override). Unique per template + date. No row means the house default. |
| `home_visits` | a client away | `client` (**initials only**), `start_date`, `end_date` |
| `cover_requests` | one "asked X to cover" log entry | `person`, `date`, `start`, `end` (the gap), `status` (`asked` / `declined` / `accepted`) |

Dates are stored as text `"YYYY-MM-DD"` and times as `"HH:MM"`, never as timestamps. This keeps time zones and daylight saving out of the data entirely.

Deleting a person deletes their availability, exceptions, assignments and cover log (cascade). To keep history, untick **Active** instead.

---

## How the rules work

All of this is in `pb_public/schedule.js`, and each rule has a test.

**Time.** Every moment becomes one number: `days since 1970-01-01 × 1440 + minutes since midnight`. A shift is a `{from, to}` pair of those numbers. If the end time is at or before the start (23:00–07:00), it ends the next day.

**Staff needed** (`requiredCount`). If she typed a number for that shift, that number is used, even 0. Otherwise it's the activity level's count (low/medium/high from Settings), and with no level set, the house's default level.

**Who's actually working** (`effectiveAssignments`). Assignments, minus any whose person has a call-out or PTO exception overlapping them. Nothing is deleted, so removing the call-out restores the shift.

**Gaps** (`findGaps`). The shift window is cut at every point where someone starts or stops. Each piece is checked for `needed − people on`. Short pieces are joined when they touch and have the same shortfall. Example: the Day shift needs 2, A works 7a–3p and B works 7a–11a, so the result is `11a–3p · 1 short`.

**Availability** (`availableSpans`). The weekly pattern, plus "extra" exceptions, minus call-out/PTO exceptions. The day before is included so an overnight pattern counts.

**7-day rule** (`streak`, `streakStatus`). Counts the days in a row the person would be working if they also took this shift, looking both back and forward. A shift counts toward the day it **starts**, so an 11p–7a shift counts for the 11p day. 5–6 days shows a warning (assigning asks to confirm). 7 or more is blocked and can't be accepted or assigned. Only shifts at houses in this app count. In V1 that means a sub's days at other homes are invisible.

**Candidates** (`candidates`). Everyone active who is free for at least part of the gap and isn't already working then. They're sorted allowed → warned → blocked, then fully free → partly free, then shortest streak, then name. Accepting assigns the largest part of the gap the person is free for.

---

## Running it locally

Needs [PocketBase](https://pocketbase.io/docs/) (same version as the `Dockerfile`) and Node for the tests.

```bash
npm test
```

```bash
./pocketbase serve --dir=pb_data --migrationsDir=pb_migrations --publicDir=pb_public
```

Then open http://127.0.0.1:8090/_/ to create the superuser, add a user in the `users` collection, and sign in at http://127.0.0.1:8090/. Or use Docker:

```bash
docker build -t house-schedule . && docker run --rm -p 8090:8090 -v "$PWD/pb_data:/pb/pb_data" house-schedule
```

`pb_data/` is git-ignored. It holds real names and phone numbers once used.

---

## Deploying to the homelab

Done once, on the media VM (`ssh caden@100.109.15.56`):

1. `git clone <this repo> ~/terri-scheduling`
2. Paste `deploy/compose-service.yml` into `~/media/compose.yml` under `services:`.
3. Append `deploy/Caddyfile-site` to `~/media/caddy/Caddyfile`. Add `schedule.cadensantiago.com` to `DOMAINS` of `cloudflare-ddns`. Copy both changes into `homelab/config/` too.
4. `cd ~/media && docker compose up -d --build schedule && docker compose up -d cloudflare-ddns && docker restart caddy`
5. Create the superuser **from home or over Tailscale** (the Caddy block hides the admin UI from the internet). Open `https://schedule.cadensantiago.com/_/`, or get the one-time install link with `docker logs schedule`.
6. In the admin UI → `users` → New record: her email + a strong password, **Verified** ticked.
7. She signs in at `https://schedule.cadensantiago.com`.

### Updating

- App changes: `cd ~/terri-scheduling && git pull && cd ~/media && docker compose up -d --build schedule`. Any new migration runs on start.
- PocketBase upgrade: read its release notes for every version in between (look for breaking changes to JS migrations), then change `PB_VERSION` and `PB_SHA256` in the `Dockerfile` (the hash is in the release's `checksums.txt`) and rebuild.

### Backups

> ⚠️ The homelab has **no off-machine backup yet** (see the homelab README). Until it does, this data lives on one disk.

- **Automatic:** PocketBase makes a nightly backup zip at 03:00 in `~/media/schedule/pb_data/backups/` and keeps 14 (set by the migration, changeable in admin UI → Settings → Backups).
- **Off the VM:** once `/mnt/backup` exists (homelab storage steps 9–11), add `~/media/schedule/pb_data/backups` to its nightly rsync.
- **By hand:** Settings tab → *Download backup* saves every record as JSON. Do this now and then until the above is in place.
- **Restore:** admin UI → Settings → Backups → upload/restore the zip.

---

## Security

- Every collection requires login. Public sign-up is disabled, so only accounts created in the admin UI exist.
- PocketBase's login rate limiting is on, and it reads the real visitor IP from Caddy's `X-Forwarded-For`.
- The admin UI and superuser login API are reachable only from the LAN (`10.0.0.0/24`) and Tailscale (`100.64.0.0/10`).
- Everything typed into the page is HTML-escaped before display (`esc()` in `app.js`).
- Clients are stored by initials only.
- Open question: whether her employer allows staff names and phone numbers on a personal server.

---

## Known limits (V1)

- One house. `app.js` uses the first `houses` row (marked `shortcut:` in the code).
- The 7-day rule only sees shifts entered here.
- No staff logins, notifications, hours/overtime, or auto-scheduling (deliberately out of scope).
- Overnight shifts count toward the day they start. Confirm this matches her workplace's rule.
- The page reloads the week's data after every change. Fine at this size (tens of people).

## V2 notes

The data model is ready for multiple houses: schedule rows carry `house`, and `people` is shared. V2 needs:
- a house picker in the nav, filtering by the chosen house instead of `houses[0]`;
- the 7-day count to load assignments from **all** houses (drop the house filter on assignments in `load()`);
- a "who can cover House B's call-out" view, which is `candidates()` run against another house's gap;
- probably one login per manager, each limited to their house(s) via PocketBase API rules.
