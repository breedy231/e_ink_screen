# 50: Calendar: show timed repeating events

## Goal

Brendan's decision (2026-12-20): repeating events must appear. `CALENDAR_URL`
is set on the Pi (checked 2026-12-20), so this is live. This spec covers
timed repeating events (a weekly class). All-day repeats are spec 51; do
them after this one.

Checked 2026-12-20: `server/calendar-service.js` `fetchCalendarData()` keeps
one entry per VEVENT and `mapEvents()` never reads `rrule`, `exdate` or
`recurrences` (no match anywhere in `server/`). node-ical does not expand
repeats, so a repeating event shows only on its first date. See
`docs/reviews/2026-09-review.md` finding F2.

## Scope

- In: `server/calendar-service.js`. Add a pure method
  `expandRecurring(vevents, windowStart, windowEnd)` (both `Date`s) that
  returns a flat list of single-instance VEVENT-like objects, and call it from
  `fetchCalendarData()` before `mapEvents()`. Timed events only here; leave
  `datetype === 'date'` events exactly as they are today (spec 51).
  - Non-repeating events pass through unchanged.
  - Window: the calendar tile shows today through today+6 (Chicago dates, see
    `formatForDashboard`). Expand from the start of today in `this.timezone`
    through the start of today+8 days, so the cache (15 minutes) never runs
    short at a day edge. Use `this.zonedMidnightMs` / `this.addDaysToKey`.
  - Instance start/end: keep the master's duration (`end - start`) for each
    occurrence. Keep wall-clock time across a DST change (a 9:00 AM Chicago
    event stays 9:00 AM after the clocks move). Prefer the occurrence dates
    the library gives; do not add 24 hours by hand.
  - Skip occurrences on `exdate` dates (node-ical exposes `exdate` as an
    object keyed by date string or ms; handle what the installed version
    gives).
  - Edited instances: node-ical puts RECURRENCE-ID overrides in the master's
    `recurrences` object. For an occurrence that has an override, use the
    override's start, end and summary instead (it may move to another day;
    include it only if it falls in the window). An override whose
    RECURRENCE-ID matches no generated occurrence is still included if its
    own start is in the window.
  - Keep the summary from the master unless overridden.
- Library: node-ical `^0.27.7` is in `server/package.json` and its lockfile
  shows it depends on `rrule-temporal` (already installed with it). The
  checkout had no `node_modules` when this spec was written, so the night
  agent must first run `cd server && npm ci` if needed, then read
  `node_modules/node-ical/README.md` and the node-ical source to see what a
  parsed repeating VEVENT exposes (`rrule`, which method lists occurrences
  between two dates, how `exdate` and `recurrences` are keyed). Use only what
  is installed. Do NOT add any new dependency. If the installed version gives
  no usable expansion API, stop, write what you found in `NIGHT_TODOS.md`, and
  leave the spec unfinished.
- Out: all-day events (spec 51), `formatForDashboard` logic, `/api/agenda`,
  the cache file shape, the screen layout, fetching.

## Behavior to test (new cases in `server/calendar-service.test.js`)

Parse fixture .ics text with `ical.sync.parseICS(text)` (no network, no
files outside `os.tmpdir()`), take `Object.values(...)` VEVENTs, pass them to
`expandRecurring` with fixed window dates and `timezone: 'America/Chicago'`.
Put the fixture .ics strings inline in the test file.

| case | wanted |
| :- | :- |
| weekly (`FREQ=WEEKLY;BYDAY=TU`) 9:00 AM Chicago class, window of 8 days | exactly the Tuesdays inside the window, each 9:00 AM Chicago, same duration |
| daily event with `COUNT=3` starting 2 days before the window | only the occurrences that fall inside the window |
| `EXDATE` on one of the weekly dates | that date is missing, others present |
| `RECURRENCE-ID` override moves one occurrence 2 hours later and renames it | the override's time and summary appear once; no duplicate at the old time |
| override moves an occurrence to a different day inside the window | appears on the new day only |
| DST crossing: weekly 9:00 AM Chicago, window spans 2027-03-14 (spring forward) | every occurrence is 9:00 AM Chicago wall time (UTC offset changes from -06:00 to -05:00) |
| DST crossing: fall back 2027-11-07, same check | same |
| non-repeating timed event | unchanged |
| `fetchCalendarData()` with `ical.async.fromURL` stubbed to return the parsed fixture | cache-shaped result contains the expanded instances |
| end to end: expanded result through `formatForDashboard` with a fixed `now` | the occurrence shows under today / tomorrow / upcoming for its Chicago date |

Run the test under `TZ=UTC`, `TZ=America/Chicago` and `TZ=Asia/Tokyo`; it
must pass in all three.

## Done when

`cd server && npm test` passes, and `TZ=UTC node calendar-service.test.js`
passes. Existing calendar tests are unchanged. Remove nothing from other
specs. Mention in `CHANGELOG.md` only if the repo's existing style does so for
fixes.
