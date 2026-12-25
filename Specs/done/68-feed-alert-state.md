# 68: Decide when a broken feed deserves an alert

Project B, step 3 of 4. Needs spec 66. Pure logic; nothing is sent yet.

## Goal

One Discord message per outage of a feed: not for a blip, not every five
minutes, and again for the next outage. Same style as `staleness-alert.js` and
`trmnl-staleness-alert.js`, including the retry rules of `alert-retry.js`.

## True today (read)

There are four alert state machines (battery, bedtime, staleness, TRMNL
staleness), all sharing `SendRetry`. None looks at a data feed.

## Scope

- In: new `server/feed-alert.js` and `server/feed-alert.test.js` (add to
  `test` and `test:nodeps`); `FEED_ALERT_AFTER_MS` in `server/config.js`
  (default 2 hours, `parseInt(...) || default` like its neighbours) with a
  commented line in `server/.env.example` (`env-example.test.js` checks it).
- Out: sending, the server file.

### `class FeedAlertState { constructor({ thresholdMs, minFailures = 3 }) }`

`evaluate(health, now)` takes one feed's record from `FeedHealth.get()` and
returns `{ notify, sendId?, failingMinutes }`.

- Any state except `failing`: re-arm, reset the retry count, no alert.
- `failing`: alert once when **both** are true: `now - failingSince >=
  thresholdMs` and `failures >= minFailures`. Then stay quiet until re-armed.
- `failures` matters because feeds are asked only when a screen needs them. A
  failure at 21:59 and one at 07:00 look like nine hours but are two tries.
- A changed `failingSince` without an `ok` seen in between also counts as a
  new episode.
- `sendFailed(sendId)`: as in `trmnl-staleness-alert.js`, up to 3 sends per
  episode, and an old id does nothing.

### Also in the file

- `FEED_LABELS`: `weather` "Weather", `calendar` "Calendar", `todoist`
  "Todoist", `fitness` "FitLocal", `rss` "RSS digest", `transit-bus` "CTA
  bus", `transit-train` "CTA train", `transit-alerts` "CTA alerts",
  `horoscope` "Horoscope". Unknown name: the name itself.
- `MIN_FAILURES`: `{ weather: 2 }`. The server's own weather is asked about
  once a night (the night screen), so three tries would take three nights.

## Behavior to test

Fixed epoch numbers, no real clock.

| case | wanted |
| :- | :- |
| 5 failures in 1 h 59 min | no alert |
| the next one at 2 h | alert, `failingMinutes: 120` |
| more after it | no alert |
| `ok`, then a new outage of 2 h | alert again |
| 2 failures 9 h apart | no alert; the third gives one |
| same with `minFailures: 2` | alert on the second |
| `unconfigured`, `unknown` | never |
| `sendFailed` for the latest id, three times | re-sent twice, then quiet |
| `sendFailed` with an old id, or after `ok` | false, no effect |
| `failures` or `failingSince` missing | no alert, no throw |

## Done when

`cd server && npm test`, `npm run test:nodeps` and `npm run lint` pass.
