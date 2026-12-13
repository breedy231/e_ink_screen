# Calendar: an event with no end must not throw

## Problem

`CalendarService.mapEvents()` in `server/calendar-service.js` (about lines
110-126) does `const end = new Date(e.end);` and later `end.toISOString()`.
node-ical sets no `end` on an event whose VEVENT has no DTEND. `new
Date(undefined)` is an Invalid Date and `toISOString()` throws a RangeError,
so one such event makes `fetchCalendarData()` fail and the whole calendar
falls back to the expired cache or the empty calendar. Real feeds do this:
a date-only DTSTART with no DTEND is common.

RFC 5545 says what such an event means: a date-only (all-day) event with no
DTEND lasts one day; a timed event with no DTEND has zero length.

## Scope

- In: `mapEvents()`. Treat `e.end` as missing when it is undefined, null, or
  an Invalid Date.
  - All-day (`datetype === 'date'`): `end` is the next local calendar day at
    local midnight, built with the date fields, not `+ 86400000` (a DST day is
    23 or 25 hours): `new Date(y, m, d + 1)` from the start's local fields.
    `endDate` is then the exclusive end key as for any all-day event.
  - Timed: `end` equals `start`.
  - An event with an end behaves exactly as today.
  - An event with an Invalid `start` is out of scope, but it must not make
    this change worse.
- In: tests in `server/calendar-service.test.js` (append a new numbered test
  after the last one; call `mapEvents` directly with plain objects, as Test 14
  does, and run `formatForDashboard` on the result where noted).
- In: delete the `NIGHT_TODOS.md` line that starts
  `- server/calendar-service.js:~110`.
- Out: `fetchCalendarData()` network code, formatting, bucketing, sort order.

## Behavior

| input | wanted |
| :- | :- |
| all-day, start Fri Dec 25 2026, no `end` | no throw; `startDate` `2026-12-25`, `endDate` `2026-12-26`; shows only on Dec 25 |
| all-day, start Sun Mar 8 2026 (US spring-forward), no `end` | `endDate` `2026-03-09` |
| all-day, start Sun Nov 1 2026 (fall-back), no `end` | `endDate` `2026-11-02` |
| all-day with `end` set | unchanged (Test 14 still passes) |
| timed, start 7 pm Dec 24 Chicago, no `end` | no throw; `end` equals `start` |
| `end` is `null` or `new Date('nope')` | handled like missing |
| a list with one bad event and two normal ones | all three mapped |

## Done when

- The no-`end` rows fail before the change and pass after; the rows pass
  under both `TZ=UTC` and `TZ=America/Chicago`.
- Existing calendar tests pass unchanged.
- `cd server && npm test` passes.
