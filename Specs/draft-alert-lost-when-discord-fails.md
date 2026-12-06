# Draft: an alert that fails to send is lost

## Problem

The four alert state machines (`battery-alert.js`, `bedtime-alert.js`,
`staleness-alert.js`, `trmnl-staleness-alert.js`) set their "already
alerted" latch inside `evaluate()`, before `local-dashboard-server.js` calls
Discord. If that one POST fails (Pi offline for a minute, Discord 5xx or
429), the only trace is an ERROR line in the Pi's journal. The latch stays
set, so the alert is not sent again for that episode. A Kindle that goes
silent while the Pi's internet is down is never reported.

## Sketch

Give each state a `sendFailed()` that re-arms the latch, and call it from the
`.catch()` blocks, so the next evaluation tries again. All four are pure and
already unit tested, so this is testable offline.

## Needs from Brendan

1. Retry on every later evaluation until it sends (staleness: every 5 min;
   battery and TRMNL: every Kindle poll, 15 min), or cap it (I suggest at
   most 3 tries per episode)?
2. Bedtime alert: if it only gets through after the 21:00-22:00 window, send
   it late or drop it?
