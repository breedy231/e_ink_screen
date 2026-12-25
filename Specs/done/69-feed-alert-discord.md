# 69: Send a Discord message when a feed has been broken for two hours

Project B, step 4 of 4. Needs specs 67 and 68.

## Goal

Brendan learns that Todoist, FitLocal, the calendar, RSS, CTA or weather is
broken from Discord, not by noticing an odd tile days later. The token expiry
of a feed is the usual cause and needs him.

## True today (read)

`local-dashboard-server.js` builds and sends four alerts, each with its own
copy of the send, `.then(log)`, `.catch(log, logRetry(sendFailed))` block.

## Scope

- In: `server/local-dashboard-server.js` and its test.
  1. One method `sendAlert(embed, onFailed)`: sends, logs success, on failure
     logs `Discord notification error: ...` and calls
     `this.logRetry(onFailed())`. Use it in the four existing alerts with the
     same titles, texts, colours and fields. Tests may replace it.
  2. `checkFeedAndNotify(name, health)`, called from `FeedHealth`'s
     `onReport`. One `FeedAlertState` per feed name, made on first use, with
     `FEED_ALERT_AFTER_MS` and `MIN_FAILURES`. Does nothing without a webhook.
- Out: timers (the check runs when a feed is asked, which is when we learn
  something), a "works again" message, daily summaries, changing the old
  alerts' rules.

### The message

- Title: `<label> feed failing`. Colour `0xE67E22` (orange, as for the stale
  screen).
- Description: `No good reply for **2h 5m** (7 tries). The screen shows data
  from **<Chicago date and time>**.` With no `lastOkAt`: `The server has had
  no good reply since it started, so the tile may show sample data.`
- Fields: `Last error` (the safe `lastError`), `Time` as in the other alerts.
- No URL, key or token anywhere.

## Behavior to test (`local-dashboard-server.test.js`)

Replace `sendAlert` with a recorder, or keep the file's
`discordWebhookUrl = 'not a url'` trick, which rejects without a network.

| case | wanted |
| :- | :- |
| `/api/todoist` failing every 10 min on the fake clock for 2 h 30 | one alert, "Todoist feed failing", every answer still 200 |
| works once, then fails for 2 h again | a second alert |
| only the bus call of transit fails | one alert, "CTA bus feed failing" |
| Todoist and FitLocal both fail | one alert each |
| no webhook | none, no throw |
| `sendAlert` throws | the API request still answers 200 |
| send fails each time | tried 3 times, then quiet |
| no `lastOkAt` | the "since it started" text |
| the error holds a URL | it is not in the embed |

Pin the four existing alerts first: record the embed of each before the
refactor, and assert deep equality after (freeze the clock for `Time`).

The clock in this test file is fake but file times are real, so a cache file
written by a good fetch always looks fresh. Delete the cache file after a good
fetch, before the outage begins.

## Done when

`cd server && npm test` and `npm run lint` pass. Test 9 is unchanged. Add a
short "Feed alerts" paragraph to `PI_PRODUCTION_GUIDE.md`: what triggers one,
the setting, and to look at `/health` first.
