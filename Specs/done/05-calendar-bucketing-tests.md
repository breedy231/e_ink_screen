# 05: Calendar day-bucketing takes a clock and has tests

## Goal

`CalendarService.formatForDashboard()` in `server/calendar-service.js` sorts
events into today / tomorrow / upcoming using Chicago local time. It reads
`new Date()` inside, so it cannot be tested at a fixed moment, and it has no
test file. Evening is where this kind of code breaks (the UTC date is already
tomorrow from 6 or 7 pm; see `local-date.js`). Add an injectable clock and
pin the behavior for timed events and for the fallback chain.

## Scope

In:
- `formatForDashboard(calendarData, now = new Date())` and
  `getFormattedCalendar(now)` passing it through. Default keeps every
  existing caller unchanged. No other logic change.
- New `server/calendar-service.test.js` (async style of
  `rss-service.test.js`); append to the `test` script in
  `server/package.json` (not `test:nodeps`: it loads `node-ical`).

Out:
- All-day events. Their bucketing compares a real instant with a
  shifted-local date and depends on the process time zone. Do not test, pin
  or fix them here. Add one line to `NIGHT_TODOS.md` describing what you see.
- No change to which events are shown, to labels, or to the mock data.
- No network: never call `fetchCalendarData()` for real. Replace it on the
  instance (`service.fetchCalendarData = async () => ...`).
- Never use the real `cache/`: pass `cacheDir: fs.mkdtempSync(...)`.

## The tests must not depend on the machine

CI runs in UTC on Linux; the night clone runs in Chicago on macOS. Every
test passes `timezone: 'America/Chicago'` and a fixed `now`. Before
committing, run the file both ways and make sure both pass:
`TZ=UTC node calendar-service.test.js` and
`TZ=America/Chicago node calendar-service.test.js`. If a timed-event case
gives different results under the two, stop: leave that case out, put the
detail in `NIGHT_TODOS.md`, and say so in the commit message.

## Behavior to pin (timed events, `allDay: false`)

Input shape is what `fetchCalendarData()` returns:
`{ events: [{ summary, start, end, allDay }], _source, _timestamp }` with
ISO strings. Use `now = 2026-10-16T01:30:00Z` (Thu Oct 15, 8:30 pm CDT)
unless stated.

- Event Thu 9:00-10:00 pm CDT → `today`, time `9:00 PM`.
- Event Thu 6:00-7:00 pm CDT (already over) → not in `today`.
- Event Thu 8:00-9:00 pm CDT (in progress) → `today`, listed before the
  9:00 pm one.
- Event Fri 12:30 am CDT → `tomorrow` (it is "today" by UTC date; this is
  the regression that matters).
- Event Fri 10:00 am CDT → `tomorrow`, time `10:00 AM`.
- Event Sat 9:00 am CDT → `upcoming`, `time` is `Sat, Oct 17`,
  `timeSuffix` is `9:00 AM`.
- Event 7 days out or later (Thu Oct 22, any time) → in no list.
- Event earlier this week → in no list.
- Each list is sorted by start time; `_sortTime` is not in the output.
- `source` is the input's `_source`; `_timestamp` is passed through.
- Winter check with `now = 2026-12-07T01:30:00Z` (Sun Dec 6, 7:30 pm CST):
  an event at Mon 12:15 am CST is `tomorrow`.
- Already-formatted input (has a `today` key) is returned unchanged.

Fallback chain (`getCalendarData()`):
- `mockData: true` → `_source: 'mock'`, fetch stub not called.
- No `calendarUrl` → `source: 'unconfigured'` with three empty lists, fetch
  stub not called.
- Fetch succeeds → `_source: 'api'`, and a second call within the cache
  time returns `_source: 'cache'` without calling the stub again.
- Fetch throws with an expired cache file present (age the file with
  `fs.utimesSync`; `cacheTimeout: 0` falls back to the default) →
  `_source: 'expired-cache'`.
- Fetch throws with no cache → `_source: 'mock'` (pin as is; whether mock
  events are right here is a question for Brendan, not tonight).

## Done when

Both `TZ=` runs pass; `cd server && npm test` green; the diff to
`calendar-service.js` is only the `now` parameter.
