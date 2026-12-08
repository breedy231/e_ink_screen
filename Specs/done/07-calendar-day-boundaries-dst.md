# 07: Calendar day buckets use Chicago calendar days, not fixed 24 hours

## Goal

`CalendarService.formatForDashboard()` in `server/calendar-service.js`
(~lines 176-192, verified on `origin/main`) builds `tomorrowStart`,
`dayAfterTomorrow` and `upcomingEnd` by adding a fixed `DAY_MS` (24 h) to
`todayStart`. On a DST change day that is wrong: 2026-11-01 has 25 hours and
2027-03-14 has 23 (America/Chicago). Events land in the wrong bucket and the
7-day edge is an hour off. Separately, all-day events (date-only, `datetype`
`date`, which node-ical emits as local midnight of the PROCESS time zone) are
compared as real instants against Chicago wall-clock values, so the result
depends on the server's TZ. Fix both by deciding buckets from Chicago calendar
dates, not from millisecond offsets.

## Scope

In:
- `server/calendar-service.js`, `formatForDashboard()` only (plus a small
  private helper in the same file if needed).
  - Compute a Chicago date key `YYYY-MM-DD` for `now` and for each event start
    and end, with `Intl.DateTimeFormat` / `toLocaleDateString('en-CA', {
    timeZone: this.timezone })`. Never build `Date` objects from
    `toLocaleString` output.
  - Add days with pure calendar arithmetic on the key: `new Date(Date.UTC(y,
    m-1, d + n))` then format as UTC `YYYY-MM-DD`. Define `todayKey`,
    `tomorrowKey` (+1), `dayAfterKey` (+2), `upcomingEndKey` (+7, exclusive).
  - Timed events (`allDay: false`), same rules as today, by key:
    today = start key equals `todayKey` and `end > now` (a real-instant
    compare); tomorrow = start key equals `tomorrowKey`; upcoming =
    `dayAfterKey <= start key < upcomingEndKey`. An event that started before
    today but is still running stays out of Today (current behavior; keep).
  - All-day events: take the date from the event itself, not from Chicago
    conversion. For `allDay: true`, read `start`/`end` with the PROCESS-local
    getters (`getFullYear/getMonth/getDate`), because that is how node-ical
    builds date-only values; this gives `startKey` and `endKey` (end is
    exclusive, per iCalendar). An all-day event is in a bucket when that
    bucket's date `D` satisfies `startKey <= D < endKey`. A one-day event has
    `endKey = startKey + 1`; if `endKey <= startKey` treat it as one day.
    For Today also require it not "over": all-day events are listed all of
    their day (do not apply the `end > now` rule). For Upcoming, use
    any day in `[dayAfterKey, upcomingEndKey)`; an event appears at most once
    per list, and one event may be in several lists (today + tomorrow) when it
    spans days, as now.
  - Labels (`formatEvent`) are unchanged. `_sortTime` and sort order unchanged.
- `server/calendar-service.test.js`: add a new section; keep existing cases
  passing. Append nothing to `package.json` (file already in `test`).

Out:
- No change to `fetchCalendarData`, caching, mock data, `formatEvent` output,
  or which window is shown (today, tomorrow, next 7 days).
- Do not change the `now` parameter signature.
- No network, no real `cache/` (use `cacheDir: fs.mkdtempSync(...)`).

## Table test (fixed `now`, `timezone: 'America/Chicago'`)

Build instants with explicit UTC offsets. Chicago is UTC-5 (CDT) until
2026-11-01 02:00 local, then UTC-6; on 2027-03-14 it jumps from UTC-6 to UTC-5
at 02:00 local.

Fall back day, `now = 2026-11-01T16:00:00Z` (Sun Nov 1, 10:00 am CST):

| event | expect |
|---|---|
| 2026-11-01T23:30 CST (= 2026-11-02T05:30Z), 1 h | today (before: tomorrow) |
| 2026-11-02T00:30 CST (= 06:30Z) | tomorrow |
| 2026-11-01T01:30 CDT (= 06:30Z), already ended | in no list |
| 2026-11-08T00:30 CST (= 2026-11-08T06:30Z), 7 days out | no list |
| 2026-11-07T23:30 CST (= 2026-11-08T05:30Z) | upcoming |

Night before it, `now = 2026-11-01T04:00:00Z` (Sat Oct 31, 11:00 pm CDT):
2026-11-01T00:30 CDT (= 05:30Z) is tomorrow; 2026-11-02T00:30 CST (= 06:30Z)
is upcoming (day after tomorrow).

Spring forward day, `now = 2027-03-14T15:00:00Z` (Sun Mar 14, 10:00 am CDT):

| event | expect |
|---|---|
| 2027-03-15T00:30 CDT (= 05:30Z) | tomorrow (before: today) |
| 2027-03-14T23:30 CDT (= 2027-03-15T04:30Z), 1 h | today |
| 2027-03-21T00:30 CDT (= 05:30Z) | no list |
| 2027-03-20T23:30 CDT (= 2027-03-21T04:30Z) | upcoming |

All-day events, same two `now` values, `allDay: true`. Build `start`/`end` as
LOCAL-midnight Dates of the test process (`new Date(2026, 10, 1)`), exactly like
node-ical, and run the file under both `TZ=UTC` and `TZ=America/Chicago` and
`TZ=Asia/Tokyo`:
- Nov 1 to Nov 2 (one day) at `now` 2026-11-01T16:00Z: in today only, label
  `All day`.
- Nov 2 to Nov 3 at that `now`: tomorrow only.
- Oct 31 to Nov 3 (three days) at that `now`: today and tomorrow, listed once
  each, not upcoming.
- Nov 3 to Nov 4: upcoming, label like `Tue, Nov 3`.
- Mar 14 to Mar 15 at the March `now`: today only. Mar 15 to Mar 16: tomorrow
  only.
- Date-only event ending the day before (Oct 31 to Nov 1) at Nov 1 `now`:
  in no list.

Existing tests (Oct 15 and Dec 6 cases) must keep passing unchanged.

## Notes

The DST failures appear only when the PROCESS time zone observes DST, because
the old code builds wall-clock Dates in the process zone. So prove
fail-before-fix with `TZ=America/Chicago node calendar-service.test.js`
against the old code (stash the .js change, run, restore). CI runs UTC: the new
tests must pass there too. Run the file under all three TZ values above before
committing.

## Done when

- `cd server && npm test` green; `TZ=UTC`, `TZ=America/Chicago` and
  `TZ=Asia/Tokyo` runs of `node calendar-service.test.js` green.
- On completion: delete the two `NIGHT_TODOS.md` lines beginning
  `- server/calendar-service.js:192` and `- server/calendar-service.js:176`.
- Move this file to `Specs/done/`.
