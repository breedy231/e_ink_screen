# 42: Daily Pokemon: flip at midnight in summer, not at 01:00

## Problem

Two places compute the day of year as
`Math.floor((date - new Date(date.getFullYear(), 0, 0)) / 86400000)`:
- `server/pokemon-service.js` `_fallbackSelection`, lines 67-69
- `server/pokemon-selector.js`, line 398 (the seed for choosing among the top
  scored Pokemon)

Subtracting two local-midnight Dates is an hour short while daylight saving
time is on (Jan 1 is in winter time, the date is in summer time). So from
March to November, between 00:00 and 00:59 local time the day number is one
too small and the seed still belongs to yesterday; the Pokemon changes at
01:00. Spec 35 fixed the same thing for the daily quote in
`render-utils.js` `getDailyQuote` (it uses `Date.UTC` of the calendar fields).
In UTC the old code is correct, so a UTC-only test never sees it.

## Scope

In:
- `server/local-date.js`: add and export `dayOfYear(date)`: the 1-based day of
  the year of `date`'s local calendar fields (`getFullYear`, `getMonth`,
  `getDate`), computed as
  `Math.round((Date.UTC(y, m, d) - Date.UTC(y, 0, 0)) / 86400000)`. Keep the
  existing `localDateIso` export unchanged.
- `server/pokemon-service.js` and `server/pokemon-selector.js`: use
  `dayOfYear(date)` instead of the inline formula, at the two lines above.
  Add the `require('./local-date')` import where it is missing. Nothing else
  in those files changes. For any time of day except 00:00-00:59 in summer
  time, the number is the same as before, so the same Pokemon is chosen.
- New `server/local-date.test.js` (plain node script, same style as
  `word-clock.test.js`), with `dayOfYear` cases built from LOCAL fields so they
  pass in any time zone: `new Date(2026, 0, 1, 12)` is 1, `new Date(2026, 5, 10, 0, 30)`
  is 161, `new Date(2026, 5, 10, 23, 55)` is 161, `new Date(2026, 11, 31, 12)`
  is 365, `new Date(2028, 11, 31, 12)` is 366 (leap year), `new Date(2026, 2, 8, 12)`
  is 67. Also a `localDateIso(new Date('2026-12-13T05:00:00Z'), 'America/Chicago')`
  case that gives `'2026-12-12'`. Append `&& node local-date.test.js` to the end
  of the `test` script in `server/package.json` (append, do not reorder; touch
  no other line of package.json, and do not change the lockfile).
- `server/pokemon-service.test.js` (existing): add one case near Test 11: with
  the existing `service`, `_fallbackSelection(new Date(2026, 5, 10, 0, 30)).id`
  equals `_fallbackSelection(new Date(2026, 5, 10, 12, 0)).id`. (It fails
  before the change only when the machine's zone has daylight saving time,
  such as Chicago; it passes everywhere after.)
- `NIGHT_TODOS.md`: delete the bullet that starts
  `server/pokemon-service.js:67-68 and server/pokemon-selector.js:398`.

Out of scope: how Pokemon are scored or chosen, the history file,
`render-utils.js`, any other date logic.

## Done when

`cd server && node local-date.test.js` and `node pokemon-service.test.js` pass,
also with `TZ=UTC` and `TZ=America/Chicago`; `npm test` passes. Move this file
to `Specs/done/`.
