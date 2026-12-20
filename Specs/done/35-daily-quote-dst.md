# 35: Daily quote flips at midnight in summer too

## Problem

`server/render-utils.js` `getDailyQuote` (~lines 89-90) computes the day of
the year as `Math.floor((now - start) / 86400000)` with `start` = local
midnight of Dec 31. Between the March and November clock changes in Chicago
the clock is one hour ahead of `start`'s offset, so the day number only
increases at 01:00. The quote shown from 00:00 to 00:59 is yesterday's. UTC
machines (CI) are not affected, which is why no test caught it.

## Scope

In:
- `server/render-utils.js` `getDailyQuote`: compute the day of the year from
  calendar fields only, so the time zone offset and DST cannot matter:
  `Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(now.getFullYear(), 0, 0)) / 86400000)`
  (this equals the old value at all other times of day, so winter and daytime
  results do not change). Keep the rest of the function, including the
  placeholder paths.
- `server/render-utils.test.js` (existing, already in the `test` script):
  - In "Test 5" the comment says the test uses 02:00 to avoid the bug, and the
    `morning` value uses `new Date(2026, 5, 10, 2, 0)`. Change it to
    `new Date(2026, 5, 10, 0, 5)` and update the comment. This must pass in
    both `TZ=America/Chicago` and `TZ=UTC`.
  - Add a case: 00:05 and 23:55 on `2026-07-04` (summer) and on `2026-01-15`
    (winter) give the same quote; 23:55 on one day and 00:05 on the next give
    different quotes (three quotes in the temp file).
  - Add a case that the index equals the old formula at noon on a winter date,
    e.g. compare against a hard-coded expected quote for `new Date(2026, 0, 15, 12, 0)`
    (day 15, so `quotes[15 % 3]`).
- `NIGHT_TODOS.md`: delete the `getDailyQuote` day-of-year bullet (done).

Out of scope: `quotes.json`, the Quote component, other date code.

## Done when

`cd server && node render-utils.test.js` passes with `TZ=America/Chicago` and
with `TZ=UTC`; `npm test` passes. Say in the commit message that from 00:00 to
00:59 during daylight time the quote now changes at midnight instead of 01:00.
Move this file to `Specs/done/`.
