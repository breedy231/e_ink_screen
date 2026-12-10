# 15: all-day calendar events are cached as a date, not a midnight instant

## Goal

`fetchCalendarData()` in `server/calendar-service.js` (the `events.map(...)`
near line 95) stores every event's `start` and `end` as
`new Date(e.start).toISOString()`. For an all-day event node-ical gives local
midnight of the process time zone, so the cache holds an instant such as
`2026-12-25T06:00:00.000Z` (Chicago) or `2026-12-25T00:00:00.000Z` (UTC).
`formatForDashboard()` then reads the day back with the process-local getters
(`localDateKey`, and `formatEvent` for all-day labels). If the cache file is
read under another zone than the one that wrote it (copied from the dev Mac,
or the Pi's zone changes), the day shifts. An all-day event is a date, not a
moment: store the date.

## Scope

In:
- `server/calendar-service.js`:
  - Pull the node-ical event mapping out of `fetchCalendarData()` into a pure
    method (for example `mapEvents(vevents)`) so tests can call it without a
    network. `fetchCalendarData()` keeps calling `ical.async.fromURL` and
    passes the result in.
  - For `allDay` events, also store `startDate` and `endDate` as `YYYY-MM-DD`
    strings, built at fetch time from the date-only value's local calendar
    fields (`getFullYear/getMonth/getDate`; at that moment the process zone is
    the one node-ical used to build the value). Keep `start`/`end` as they are
    so old readers and the sort time still work. Timed events are unchanged.
  - `formatForDashboard()`: for `allDay` events use `startDate`/`endDate` when
    present. When absent (cache files written before this change), derive the
    keys the old way (`localDateKey(start)`, same end rules as today, an end
    not after the start counts as one day). `formatEvent` labels an all-day
    event from the key too (via `Date.UTC` on the key's parts, as it does
    today), and its `_sortTime` for all-day events becomes the UTC midnight of
    the key, so ordering does not depend on the zone either.
  - Use `server/local-date.js` only if a helper there fits; do not widen it.
- `server/calendar-service.test.js`: new tests, rows below. Pass `now` and
  `America/Chicago` explicitly. The cross-zone rows run the writer and the
  reader in two child processes (`child_process.spawnSync(process.execPath,
  [...], { env: { ...process.env, TZ: '<zone>' } })`) so the zone really
  differs; pass the cache JSON between them through stdout or a temp file.
  Every row must also pass when the whole file runs under `TZ=UTC`.
- Delete the `NIGHT_TODOS.md` line that starts
  `- server/calendar-service.js:95`.

Out:
- Timed-event bucketing and the DST rules (specs 05 and 07, Tests 1-13 in the
  existing test file must pass unchanged, under Chicago and `TZ=UTC`).
- The mock and empty calendar paths, rendering, `CALENDAR_URL` handling.

## Behavior

| case | wanted day |
| :- | :- |
| All-day event on Fri Dec 25, 2026, mapped and read in Chicago | Fri Dec 25 |
| Same, mapped under `TZ=UTC`, read under `TZ=America/Chicago` | Fri Dec 25 (today it shows Thu Dec 24) |
| Same, mapped in Chicago, read under `TZ=UTC` | Fri Dec 25 |
| Multi-day all-day event Sat Dec 26 to Sun Dec 27 (feed end Dec 28, exclusive) | both days, no shift |
| Old cache file without `startDate`/`endDate` | loads; same result as today |
| Timed event at 11:30 pm Chicago | unchanged from spec 07 |

## Done when

- The cross-zone rows fail before the change and pass after; existing calendar
  tests pass under both `TZ=UTC` and `TZ=America/Chicago`.
- `cd server && npm test` passes.
- Say in the commit message: the Pi's existing `cache/calendar_cache.json`
  still loads (old format); it gains the keys at the next fetch.
- Move this file to `Specs/done/`.
