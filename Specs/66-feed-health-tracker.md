# 66: Keep track of whether each data feed is working

Project B, step 1 of 4 (see `Specs/README.md`). Needs specs 63-64.

## Goal

The server watches the Kindle and BYOS, but nothing watches the data feeds.
When Todoist, FitLocal, the calendar or CTA fails, the tile shows an old cache,
or sample data, and the only trace is a line in the Pi's log. This step records
the facts; 67 shows them, 68 and 69 raise the alert.

## True today (read, and checked 2026-12-23)

- Services report failure only through `console.warn` and a `source` field.
  No recipe reads `source` except the unused horoscope draft.
- `/health` returned `status, timestamp, uptime, version, layout, cache,
  trmnl`; nothing about feeds.

## Scope

- In: new `server/feed-health.js` (pure, no timers, no I/O) with
  `server/feed-health.test.js` in the `test` and `test:nodeps` scripts;
  `feed-cache.js`; the services; `createServices` in `generate.js`.
- Out: HTTP routes, Discord, any output field of the services.

### `class FeedHealth { constructor({ now = Date.now, onReport } = {}) }`

`report(name, result)`, where `result` is one of:

- `{ outcome: 'ok' }`: a live fetch worked and its body was usable.
- `{ outcome: 'failed', error }`: it was tried and failed.
- `{ outcome: 'unconfigured' }`: no key or URL, nothing tried.
- `{ outcome: 'cached', ageMs }`: served from a fresh cache, nothing tried.

`get(name)` and `all()` return copies:
`{ state, lastOkAt, failingSince, failures, lastError }`.

| report | effect |
| :- | :- |
| `ok` | state `ok`, `lastOkAt` now, failing fields cleared |
| `failed` | state `failing`, `failures` + 1, `failingSince` set on the first one only, `lastError` set |
| `unconfigured` | state `unconfigured`, failing fields cleared |
| `cached` | changes nothing, except: if `lastOkAt` is null it becomes now - `ageMs`, and state `unknown` becomes `ok` |

- A feed never reported has state `unknown`.
- `lastError` is made safe: only the message, text matching `\w+://\S+`
  replaced by `[url]`, cut to 200 characters. It is shown on `/health`, and
  the calendar address and API keys are secrets.
- `onReport(name, copy)` is called after each report. A throw in it is caught
  and warned about: it must never break a data request.

### Wiring

- `loadFeed` takes an optional `report` function and calls it exactly once per
  real run (callers sharing one in-flight fetch give one report). A body that
  does not parse is `failed`.
- Each service takes `options.health` (default none: no reporting) and reports
  as `weather`, `calendar`, `todoist`, `fitness`, `rss`, `transit-bus`,
  `transit-train`, `transit-alerts`. Fixture or mock mode reports nothing. The
  calendar with no `CALENDAR_URL` reports `unconfigured`.
- Horoscope reports a rejected feed as `failed` and a parsed one as `ok`.
  "Today's column is not out yet" is neither: report nothing.
- `createServices(options)` makes one `FeedHealth`, or uses `options.health`,
  gives it to every service, and does **not** add it to the returned object,
  which holds only services. The server passes its own instance in.

## Behavior to test

`feed-health.test.js`: every row of the table; three failures keep the first
`failingSince`; `ok` after failures clears them; `cached` while failing keeps
`failing`; copies cannot change the tracker; an error with
`https://host/SECRET` and one of 1000 characters; a throwing `onReport`.

Per service, with `httpGetJson` or `fetchCalendarData` stubbed: a good fetch,
a rejected one, a bad body, a missing key, a fresh cache, each giving the
expected state. Transit with only the bus failing marks only `transit-bus`.
No `health` option: works as before.

## Done when

`cd server && npm test`, `npm run test:nodeps` and `npm run lint` pass.
Service outputs are unchanged.
