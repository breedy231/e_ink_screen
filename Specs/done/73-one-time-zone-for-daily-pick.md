# 73: The daily Pokemon uses one time zone; one day-of-year formula

Closes the `NIGHT_TODOS.md` lines about `render-utils.js:93`,
`pokemon-selector.js:174,241,399` and `pokemon-service.test.js:130,135`.

## Goal

The holiday lookup and "already picked today" use the configured zone
(Chicago), but the random seed uses the machine's zone. Make the seed use the
configured zone, so the pick depends only on the Chicago date.

## True today (reproduced 2026-12-23)

- `TZ=UTC`: for all 30 days of June 2026, a fresh selector picks a different
  Pokemon at noon and at 10 PM Chicago of the same day (June 1: 246, then
  772). With `TZ=America/Chicago`: 0 of 30. `calendar-service.js` says the Pi
  runs in Chicago time, so the wall is right today; the history file also
  hides it. This removes the hidden dependency.
- `TZ=Asia/Tokyo node pokemon-service.test.js`: 2 failures ("Holiday name is
  Halloween", "... Christmas"), because those tests build machine-local dates
  and read them in Chicago.
- `render-utils.js` `getDailyQuote` repeats the formula of `dayOfYear` in
  `local-date.js`.

## Scope

- In: `local-date.js`: `dayOfYear(date, timeZone)`. With a zone, use that
  zone's calendar date (through `localDateIso`); without, exactly as today.
- In: `pokemon-selector.js`: year and day of the seed both come from
  `this.timezone`. `pokemon-service.js` `_fallbackSelection`: the same, with
  the selector's zone.
- In: `render-utils.js`: `getDailyQuote` calls `dayOfYear(now)`. Same quotes
  on the same days, no zone added.
- In: Test 11 of `pokemon-service.test.js`: build its two same-day times as UTC
  instants of one Chicago day (05:30Z and 17:00Z on 2026-06-10). CI runs in UTC,
  where the machine-local times fall on two Chicago days.
- In: the two holiday tests: pass fixed UTC instants (17:00Z on the day). Test 14 can
  drop its workaround of giving the selector the machine's zone: use
  `America/Chicago` and dates built as UTC instants.
- Out: scoring, history, holiday rules, the data file.

## Behavior to test

| case | wanted |
| :- | :- |
| `dayOfYear(2026-06-02T03:00Z, 'America/Chicago')` | 152 (June 1) |
| same instant, `'UTC'` | 153 |
| 2027-01-01T03:00Z, Chicago | 365 |
| 2024-12-31T18:00Z, Chicago | 366 |
| noon and 10 PM Chicago, each day of June 2026, fresh selector and history each | same id |
| 11:30 PM Chicago on Dec 31 and noon that day | same id |
| existing quote tests | unchanged |

Run `pokemon-service`, `local-date` and `render-utils` tests under `TZ=UTC`,
`America/Chicago` and `Asia/Tokyo`: all pass. In Chicago the pick for a given
date must be the same as before the change (compare three dates, by hand, with
the old code; put the ids in the test).

## Done when

`cd server && npm test` passes, and the three `NIGHT_TODOS.md` lines are gone.
