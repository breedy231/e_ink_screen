# A failed alert send is retried, at most 3 tries

## Problem

The four alert state machines (`battery-alert.js`, `bedtime-alert.js`,
`staleness-alert.js`, `trmnl-staleness-alert.js`) set their "already
alerted" latch inside `evaluate()`, before `local-dashboard-server.js` calls
Discord. If that one POST fails (Pi offline for a minute, Discord 5xx or
429), the only trace is an ERROR line in the Pi's journal. The latch stays
set, so the alert is not sent again for that episode. A Kindle that goes
silent while the Pi's internet is down is never reported.

## What to build

Give each state a `sendFailed()` that re-arms the latch, and call it from the
`.catch()` blocks, so the next evaluation tries again. All four are pure and
already unit tested, so this is testable offline.

## Decisions (Brendan, 2026-12-10)

1. Cap it: at most 3 send attempts per episode (the first try plus 2 retries, one per later
   evaluation). After the third failure the latch stays set until the episode ends as it does today.
2. Bedtime alert: never send it outside the 21:00-22:00 window. If the retries have not got through
   by the end of the window, drop it.

## Scope

- In: `sendFailed()` (or equivalent) on the four state machines, the `.catch()` wiring in
  `local-dashboard-server.js`, unit tests for: a failure re-arms; the third failure does not; a
  success after a failure latches normally; the try count resets when the episode ends; bedtime does
  not re-arm outside its window.
- Out: changing alert wording, thresholds or timing; any real Discord call in tests.

## Done when

`cd server && npm test` passes with the new tests, and no existing alert test changed its expected
behavior for the send-succeeds path.
