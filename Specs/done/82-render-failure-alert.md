# 82: Discord message when the server cannot draw

Project E, step 3. Needs spec 80.

## Goal

A server that answers 500 to the Kindle for half an hour sends one message.

## Scope

- In: `server/local-dashboard-server.js` and its test.
  - `renderHealth` gets an `onReport` that, for the name `render` only, asks
    one `FeedAlertState({ thresholdMs: 30 * 60 * 1000, minFailures: 3 })`.
    Both must be true: one Kindle fetch retries three times within seconds.
  - On `notify`, send with `this.sendAlert`: title `Dashboard cannot draw`,
    colour `0xED4245`, description `Every picture has failed for **<duration>**
    (<n> tries). The Kindle is not getting a new screen.`, fields `Last error`
    (the safe `lastError`) and `Time` as in the other alerts. Failure handling
    as in `checkFeedAndNotify`, including a `sendAlert` that throws.
  - Nothing without a webhook.
  - `logRetry`: change the text `bedtime window closed` to `or the time for it
    passed`; it now serves every alert.
- Out: timers, a "works again" message, alerts for `optimizer`, new settings.

## Behavior to test (fake clock, recorder instead of `sendAlert`)

| case | wanted |
| :- | :- |
| 3 failures within 1 minute | no alert |
| failures every 15 min for 1 h | exactly one, on the first failure at or after 30 min |
| 2 failures, 40 min apart | none |
| good render, then 40 min of failures again | a second alert |
| send fails each time | 3 tries, then quiet |
| no webhook; `sendAlert` throws | no throw, request answered 500 as today |
| the earlier alert tests | unchanged |

Add a short paragraph beside "Feed alerts" in `PI_PRODUCTION_GUIDE.md`.

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
