# 90: No "screen stale" alert from one bad poll at night and one in the morning

Single. Needs nothing.

## True today (reproduced 2026-12-28)

`TrmnlStalenessAlertState` (`server/trmnl-staleness-alert.js`) keeps
`firstFailureAt` across the night, when nothing polls. One failing poll at
21:45, then a slow first poll at 07:00 (served from the old cache), alerts
"stale for 570 min" at once. Its own comment says the night must not count.

## Scope

- In: remember when the last failing evaluation was, updated on EVERY failing
  evaluation (the gap is between two polls in a row, never measured from
  `firstFailureAt`, or a long outage would never alert). A failing evaluation more
  than `maxGapMs` (constructor option, default 60 minutes) after it restarts
  `firstFailureAt` at `now`.
- The restart does not clear `alerted` or the retry count: an outage already
  reported is not reported again the next morning. A healthy result clears the
  new field too.
- `maxGapMs` must stay well above the Kindle's 15-minute cadence.
- Out: the threshold, the message, the other alerts.

## Behavior to test (`trmnl-staleness-alert.test.js`)

| polls | wanted |
| :- | :- |
| failing at 0, failing 9 h later | no alert, `failingMinutes` 0 (fails today) |
| then every 15 min | one alert after more than 30 min |
| alert sent, 9 h gap, failing for 1 h more | no second alert |
| gap of exactly 60 min | clock not restarted |
| `thresholdMs` 90 min, failing every 15 min for 2 h | one alert (the gap is between polls) |
| threshold 30 min, failing at 0 and at 45 min | alert at 45 |
| all existing cases | unchanged |

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
