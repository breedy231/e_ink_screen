# Battery alert: 3 send tries per level, not per discharge

## Problem

Spec 09 gave each alert at most 3 send tries per episode. For the battery
alert an episode is one whole discharge. If the 10% alert fails 3 times, the
budget is spent, so the later 5% alert is sent once and never retried. The
most urgent alert gets the least effort.

## Decision (Brendan, 2026-12-11)

Each battery level gets its own budget of 3 tries (the first try plus 2
retries, one per later evaluation).

## Scope

- In: `battery-alert.js` and its tests. The try count is kept per level. A
  failed send re-arms only the level that failed. Crossing into a lower level
  starts that level with a fresh count, whatever happened to the level above.
  All counts reset when the episode ends, as today.
- Tests: 10% fails 3 times, then 5% is tried up to 3 times; a success at one
  level latches that level only; counts reset when the battery recovers.
- Out: the other three alerts, thresholds, wording, timing, any real Discord
  call in tests.

## Done when

`cd server && npm test` passes with the new tests, and no existing battery
alert test changed its expected behaviour for the send-succeeds path.
