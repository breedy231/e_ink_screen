# 65: Transit: cached countdowns keep counting down

Project A, step 7 of 7. Needs spec 64 (`_ageMs`). Finding F11 of
`docs/reviews/2026-09-review.md`, still open.

## Goal

"Red line 3 min" must not be on the wall three hours after that train left.

## True today (reproduced 2026-12-23)

Bus and train caches 3 hours old, API down. `getTransitData()` returns
`expired-cache` with route 8 at `[5, 19]` and the first rail line at
`[3, 12]`, the same numbers as at fetch time, and `hasAnyArrivals: true`. The
bus feed gives relative minutes, and `parseTrainArrivals` measures against the
reply's own `tmst`. No recipe reads `source`, so nothing on the tile says it
is old. A normal cache hit has the same error, up to 5 minutes.

## Scope

- In: `server/transit-service.js`.
  - Both parsers get the age of the raw data in whole minutes,
    `Math.floor(_ageMs / 60000)`, default 0.
  - Bus: `minutes - ageMinutes`. Rail: the unclamped
    `Math.round((arrT - reference) / 60000) - ageMinutes`. Do not compare
    `arrT` with the clock: it is a Chicago time without a zone and CI runs in
    UTC.
  - Age 0: exactly today's result, including negatives shown as 0.
  - Age over 0: drop a row below 0 (it has left). Rows at 0 stay. Drop
    before the sort and `slice(0, 3)`, so later buses move up.
  - `isApproaching` is false once the age is over 0.
- Out: alerts, the recipes in `byos-recipes/`, cache times, the JSON keys. An
  outage of some length therefore ends in the tile's existing "No arrivals"
  text. Warning Brendan about the outage is specs 66-69.

## Behavior to test (`transit-service.test.js`)

| age | bus in | wanted |
| :- | :- | :- |
| 0 | 5, 19, `-2` | 0, 5, 19 |
| 4 min 59 s | 5, 19 | 1, 15 |
| 5 min | 5, 19 | 0, 14 |
| 6 min | 5, 19 | 13 |
| 6 min | 1, 2, 10, 11, 12 | 4, 5, 6 |
| 3 h | 5, 19 | none |

The same ages for rail with the fixture times. End to end with files aged by
`fs.utimesSync`: 3 h old and API down gives `expired-cache`, every `arrivals`
empty and `hasAnyArrivals: false`; 2 min old and fresh gives `cache` with
minutes reduced by 2; stops and lines are still listed with their labels.

Existing test to change on purpose: Test 12 (spec 54) ages its cache one hour
and asserts "Old cached arrivals are still shown". Make that cache 2 minutes
old (its `cacheTimeout` is 60 s) and keep the assertion. Say so in the commit.

## Done when

`cd server && npm test` passes, and `TZ=UTC` and `TZ=Asia/Tokyo` for
`transit-service.test.js`.
