# 62: Calendar: a silent server or one broken event no longer loses the calendar

Project A, step 4 of 7. Independent of 59-61.

## Goal

Two ways to lose the whole calendar tile, and one way to print the private
calendar address in the log.

## True today (reproduced 2026-12-23, Node 22.22)

1. **No timeout.** `ical.async.fromURL(this.calendarUrl)` against a server
   that accepts and never answers: `getCalendarData()` still pending after
   4 s, with nothing in our code to stop it. `/dashboard?layout=night` waits
   on this.
2. **One bad event drops all.** A feed with one good event and one VEVENT with
   no `DTSTART` (also `DTSTART:garbage`, also an empty `DTSTART:`):
   `mapEvents()` throws `Invalid time value` from `toISOString()`. The fetch
   counts as failed, so the screen gets the old cache, or with no cache the
   made-up mock events.
3. **The address leaks.** For a malformed URL the library's error is
   `Failed to parse URL from <the full URL>`, and `getCalendarData` logs
   `error.message`. The address holds the secret token.
4. A `webcal://` address (what iCloud's "copy link" gives) always fails:
   `fetch failed`, cause `unknown scheme`.

## Scope

- In: `server/calendar-service.js`.
  - `fetchCalendarData`: call `ical.async.fromURL(url, { signal:
    AbortSignal.timeout(this.requestTimeout) })`. New option `requestTimeout`,
    default 20000. The installed node-ical passes options to `fetch`; checked:
    the signal stops both a silent and a trickling reply. Keep `fromURL`:
    existing tests stub it.
  - Change a leading `webcal://` (any case) to `https://` for the request
    only.
  - `mapEvents` skips an event whose start is not a valid date. Count the
    skipped ones and log one line per fetch, `Calendar: skipped N event(s)
    with no usable start`, without titles.
  - An unexpected throw for one event in `mapEvents` skips that event only.
    `expandRecurring` still keeps the master event, as today (a test pins it).
  - Failed fetch: log and rethrow a safe message. A small pure helper
    `safeFetchError(error)` gives `calendar request timed out` for a
    `TimeoutError`/`AbortError`, `calendar server answered <3-digit status>`
    when the message starts with one, else `calendar request failed` plus
    `error.cause.code` if that is a plain `A-Z_` word. Never the original
    message.
- Out: what the tile shows when it all fails (`draft-calendar-failure-fallback.md`),
  repeats, bucketing, the cache file shape.

## Behavior to test (`calendar-service.test.js`)

| case | wanted |
| :- | :- |
| loopback server never answers, `requestTimeout: 200`, old cache | `expired-cache` under 2 s |
| loopback server sends `BEGIN:VCALENDAR` then trickles, same timeout | same |
| loopback server sends a small good .ics | `_source: 'api'`, event present |
| parsed feed: good event + each of the three bad starts | `api`, only the good event, one warning |
| only bad events | `api`, `events: []`, cached |
| bad `DTEND` with a good start | kept (as today) |
| `calendarUrl: 'not a url SECRETTOKEN'`, and a dead port with path `/SECRETTOKEN` | no `console.warn` line contains `SECRETTOKEN` |
| `webcal://127.0.0.1/x` with `fromURL` stubbed | stub is called with `https://127.0.0.1/x` |

Rows 1, 2, 4, 5, 7 (first URL) and 8 fail before the change. Run the file
under `TZ=UTC`, `America/Chicago` and `Asia/Tokyo`.

## Done when

`cd server && npm test` and `npm run lint` pass; existing calendar tests are
unchanged.
