# 54: Transit: a 200 reply that is an error body keeps the cache

## Goal

Same bug class as specs 47-49 (Todoist, FitLocal, RSS), now for transit. Today
`fetchWithFallback` in `server/transit-service.js` caches any truthy JSON body
that comes back with HTTP 200. CTA reports a bad key, a day-limit overrun and
similar faults inside a 200 reply, for example
`{"bustime-response":{"error":[{"msg":"Invalid API access key supplied"}]}}`
or `{"ctatt":{"errCd":"101","errNm":"Invalid API key"}}`. That body is parsed
into "no buses, no trains" and written over the good cache, so the transit tile
goes empty for the whole cache TTL.

Checked 2026-12-22: `fetchBusPredictions`, `fetchTrainArrivals` and
`fetchAlerts` return the raw `httpGetJson` result with no shape check. There is
an open `NIGHT_TODOS.md` line about this (see Scope).

## Scope

- In: `server/transit-service.js`. Add three pure methods and call each one on
  the body inside its fetcher (after `httpGetJson`, before returning). A method
  that finds a fault throws an `Error`; `fetchWithFallback` already turns a
  throw into expired cache, then fixture. Do not change `fetchWithFallback`.
  The key-less path (`return Promise.resolve(null)`) stays as it is.
  - `checkBusBody(body)`: throw unless `body` is a non-null, non-array object
    whose `'bustime-response'` is a non-null, non-array object. Also throw when
    that object has no `prd` (missing, or an empty list) AND has an `error`
    (one object or a list) where at least one `msg` is a string matching
    `/key|transaction|limit|invalid|access|unauthor/i`. Any other error text,
    for example "No service scheduled" or "No arrival times", is a real empty
    answer and passes.
  - `checkTrainBody(body)`: throw unless `body.ctatt` is a non-null,
    non-array object. Also throw when `ctatt.errCd` is present and
    `String(errCd) !== '0'`.
  - `checkAlertsBody(body)`: throw unless `body.CTAAlerts` is a non-null,
    non-array object. Also throw when `CTAAlerts.ErrorCode` is present and
    `String(ErrorCode) !== '0'`. A reply with no `Alert` at all is fine (no
    alerts is a real answer).
  - Error messages name the feed ("bus", "train", "alerts") and never include
    the API key or the request URL.
- In: remove the `NIGHT_TODOS.md` line that starts
  `- server/transit-service.js:139`.
- Out: the parsers, the fixtures, layouts, cache TTLs, the HTTP code.

## Behavior to test (new cases in `server/transit-service.test.js`)

Use a temp cache dir from `os.tmpdir()`. The three fixture bodies in
`server/fixtures/transit/` must pass their check.

| input | wanted |
| :- | :- |
| `checkBusBody`: `null`, `[]`, `{}`, `{ 'bustime-response': null }` | throws |
| bus body with only `error: [{ msg: 'Invalid API access key supplied' }]` | throws |
| bus body with only `error: [{ msg: 'Transaction limit for current day has been exceeded.' }]` | throws |
| bus body with only `error: [{ msg: 'No service scheduled' }]` | passes |
| bus body with `prd` and also an `error` entry about a key | passes (data wins) |
| `checkTrainBody`: `{}`, `{ ctatt: null }`, `{ ctatt: { errCd: '101' } }` | throws |
| train body with `errCd: '0'` and no `eta` | passes |
| `checkAlertsBody`: `{}`, `{ CTAAlerts: { ErrorCode: '3' } }` | throws |
| alerts body with `ErrorCode: '0'` and no `Alert` | passes |
| end to end: a `TransitService` with a fake bus key, a fresh-expired cache file holding good bus data, `httpGetJson` stubbed to return the bad key body | `getTransitData()` serves the old cache data as `expired-cache`, and the cache file on disk is unchanged |
| same, with no cache file | falls back to the fixture, no throw |

These must fail before the change (the bad body is cached today).

## Done when

`cd server && npm test` passes, and `TZ=UTC node transit-service.test.js`
passes.
