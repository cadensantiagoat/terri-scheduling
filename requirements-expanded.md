# Terri Scheduling — Expanded Requirements (grill-me, 2026-12-12)

One manager schedules staff at one residential care house. The tool shows a weekly timeline of staffing gaps and who from a sub/residential bank could fill each one.

## Scope & Constraints
- **User:** one manager (V1). Uses phone and laptop equally → responsive (7-day grid on wide screens, day list on phone).
- **Data volume:** tiny. ~1 house, tens of staff/subs, a few clients, ~21 shift blocks/week.
- **Hosting:** homelab. Static page + PocketBase (SQLite, auth, admin UI) as containers in `~/media/compose.yml`, served by the existing Caddy at a public subdomain (e.g. `schedule.cadensantiago.com`).
- **Hard constraints:** no client names (initials/nicknames only); login required (public internet); data must be backed up (homelab has no backup today).
- **Failure tolerance:** homelab down = she can't see the schedule. Acceptable for V1 only if a recent export exists (see Rollback).

## Data Model
| Entity | Key fields | Notes |
|---|---|---|
| ShiftTemplate | name, start, end | Configurable blocks (she defines them). |
| Person | name, phone, type (staff \| sub \| residential), qualifications[] (med-cert, drives, knows-house…) | One bank, filtered by type. |
| RecurringAvailability | person → weekday, start, end | Standard weekly pattern. |
| AvailabilityException | person → date, start, end, kind (call-out \| PTO \| extra) | One-off changes override the pattern. |
| Assignment | person → date, start, end | Who is actually working. Partial shifts allowed. |
| ShiftNeed | date + template → activity (low \| med \| high), required_count (override) | Defaults low 3 / med 4 / high 5, editable in settings and per shift. |
| HomeVisit | client initials → date range | Shown on timeline; she lowers required_count by hand. |
| CoverRequest | gap → person, status (asked \| declined \| accepted), timestamp | Log so she doesn't call someone twice. |

V2-ready: every row except Person gets a `house` field from day one (one house in V1). Cheap now, painful to add later.

History: keep past weeks (needed for the consecutive-day count across week boundaries). No audit trail beyond PocketBase defaults.

## Behavior & Workflows
- **Happy path:** open week → timeline shows coverage per block with exact uncovered hours ("11a–3p: 1 short") → tap gap → candidate list (available that window, not blocked by 7-day rule, sorted by warning level, with qualifications + tap-to-call phone) → log asked/declined/accepted → accepted = assignment created, gap closes.
- **Gap math:** per hour slice, `required_count − assigned people covering that slice`. Show runs of short slices as one gap.
- **7-day rule:** no 7 consecutive working days. Count days with any assignment, looking back and forward across week boundaries. Warn at 5–6 consecutive days if assigned; **block** if the assignment would make 7.
- **Edge cases:**
  - Overnight shifts (11p–7a) span two dates. Decide which day they count for in the consecutive rule (assume: start date).
  - Call-out on an already-assigned shift → assignment removed, gap reappears.
  - Over-staffed shifts → show as surplus, not an error.
  - Week with no ShiftNeed set → fall back to a default activity level.
- **Notifications:** none.

## Integration & Dependencies
- PocketBase REST/JS SDK from a static frontend. No other APIs.
- Caddy: new site block + `import hardening`. Reach PocketBase by container name (`pocketbase:8090`), per the homelab rule.
- Secrets (PocketBase admin) in `~/media/.env`, not in this repo.

## Non-Functional
- **Performance:** trivial; whole week loads in one request.
- **Security:** PocketBase auth on every collection (no public read rules); admin UI not exposed publicly (block `/_/` in Caddy or Tailscale-only); HTTPS via Caddy; rate limits on login.
- **Backup:** nightly copy of `pb_data` off the VM (prerequisite: homelab steps 9–11, or an offsite copy) + in-app "Export JSON".
- **Tests:** unit tests for gap math and the consecutive-day rule (the only real logic).

## Trade-offs & Assumptions
**Out of scope (V1):** staff logins/views, SMS/email, hours/overtime/payroll, auto-scheduling, multi-house (V2).

| Assumption | Confidence |
|---|---|
| One manager, one house in V1 | HIGH |
| Home visits only affect counts through her manual override | HIGH |
| 7-day rule = calendar days with any assignment at *this* house only (subs' other-home days invisible until V2) | MEDIUM — a sub could be blocked elsewhere and the tool won't know |
| Overnight shifts count toward their start date | LOW — confirm with her |
| Employer allows staff names/phones on a personal server | LOW — she should check |

**Blind spots:**
- The homelab has no backup, so it's a single point of failure for work data. Fix backup before she relies on it.
- Proxmox can't snapshot VM 100, so a botched update has no rollback.
- Public login page = attack surface. Keep PocketBase updated with the media stack.

**Rollback:** all data exportable to JSON; the static page could fall back to browser-only storage if PocketBase is abandoned.

## V2 (scalability)
Multiple houses share one Person bank. Consecutive-day count spans all houses. "Who can cover this called-out shift at House B" = the same candidate query with `house` dropped from the filter. Likely adds manager accounts per house.

## Open questions for her
1. Which date does an overnight shift count toward for the 7-day rule?
2. Is storing staff phone numbers on a personal server OK with her employer?
3. Qualification list: which tags actually matter?
4. Default activity level when she hasn't set one?
