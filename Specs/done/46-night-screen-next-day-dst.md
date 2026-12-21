# 46: Night screen: the evening before spring-forward must say Sunday, not Monday

## Problem

`server/night-screen.js` lines 65-66 build the "next day" by adding a fixed
24 hours: `nextDay = new Date(now.getTime() + DAY_MS)` (and the "evening" date
by subtracting 24 hours). The day Chicago springs forward is 23 hours long, so
a screen drawn at 23:00 or later on the Saturday before it lands on the
Monday. Checked with `buildNightModel` and `America/Chicago`: at
`2026-03-07T23:30:00-06:00` it returns `nextDayName: 'Monday'`,
`nextDayHeading: 'Tomorrow'` (should be Sunday), and `nextIso` (line 71) points
at Monday's weather and calendar day. Only draws at 23:00 or later are hit, so
this needs `ACTIVE_HOURS_END` set to 23 or later (default is 22); it happens
one night a year. Same class of bug as spec 7 (calendar day boundaries).

## Scope

In:
- `server/night-screen.js`: compute the evening and next-day dates from the
  local calendar date, not by adding milliseconds. With
  `todayIso = localDateIso(now, timeZone)` ("YYYY-MM-DD"):
  - not after midnight: evening date is `todayIso`, next day is `todayIso + 1 day`;
  - after midnight (`hour < wakeHour`): evening date is `todayIso - 1 day`,
    next day is `todayIso`.
  Add and subtract days on the date string with `Date.UTC(y, m - 1, d + n)`
  (no time zone involved), and make the labels by formatting that date at
  12:00 UTC with `timeZone: 'UTC'` (so no zone can move it to another day).
  `nextIso` becomes the next-day string directly. `nightOf`, `nextDayName` and
  every other field must keep exactly the same text as today for normal days
  (the existing tests must pass unchanged). Remove `DAY_MS` only if nothing
  else uses it.
- `server/night-screen.test.js` (existing, in `npm test`): add cases, same
  style, `timeZone: 'America/Chicago'`, `wakeHour: 7`:
  1. `2026-03-07T23:30:00-06:00`: `nextDayName` is `'Sunday'`, `nextDayHeading`
     is `'Tomorrow'`, `nightOf` is `'Saturday, Mar 7'`, and a `weather.days`
     entry with `isoDate: '2026-03-08'` is the one chosen.
  2. `2026-03-08T03:30:00-05:00` (after midnight, spring day): `nextDayName`
     `'Sunday'`, heading `'Today'`, `nightOf` `'Saturday, Mar 7'`.
  3. `2026-10-31T23:30:00-05:00`: `nextDayName` `'Sunday'`, `nightOf`
     `'Saturday, Oct 31'`.
  4. `2026-11-01T23:30:00-06:00` (the day clocks go back): `nextDayName`
     `'Monday'`, `nightOf` `'Sunday, Nov 1'`.
  5. `2026-11-02T01:30:00-06:00` (after midnight): heading `'Today'`,
     `nextDayName` `'Monday'`, `nightOf` `'Sunday, Nov 1'`.

Out of scope: the NightComponent drawing, calendar bucketing, wording.

## Done when

`cd server && node night-screen.test.js` passes (also `TZ=UTC` and
`TZ=America/Chicago`), `npm test` passes. Move this file to `Specs/done/`.
