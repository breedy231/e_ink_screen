# 59: A shared HTTP helper, and a cut connection no longer freezes the TRMNL screen

Project A, step 1 of 7 (see `Specs/README.md`).

## Goal

If the connection to BYOS drops in the middle of a reply, the wall freezes on
the old screen until somebody restarts the server. Fix that with one small HTTP
helper that always settles, and use it in `server/trmnl-service.js`. Specs
60-62 move the other feeds onto it.

## True today (reproduced 2026-12-23 on Node 22.22 and Node 24)

A loopback server answers `/api/display`, then for the image sends
`Content-Length: 1000`, 8 bytes, and destroys the socket:

- `downloadImage()` never resolves or rejects. Node emits no `end`, no request
  `error`, and no `timeout` (the socket is gone); the reply's own `error`
  (`aborted`) has no listener.
- So `_inflight` in `TrmnlService` is never cleared. 3 s later, with
  `renderTimeout: 600`, it was still set, and `_lastFailureAt` was still 0.
- From then on `getFormattedTrmnl()` returns `expired-cache` at once and never
  fetches again, and `forceAdvance()` (the `/next` button) waits forever on
  `_inflight`.

A reply that trickles bytes for ever also never ends: `timeout` in `http.get`
is an idle timer, not a deadline.

## Scope

- In: new `server/http-get.js` exporting `httpGet` and `httpGetJson`; new
  `server/http-get.test.js`, added to the `test` script; `fetchDisplayJson`
  and `downloadImage` in `server/trmnl-service.js`.
- Out: every other service, `startFetch`/`getFormattedTrmnl` logic, cache
  times, `notify.js`.

### `httpGet(url, options)` resolves to a `Buffer`

| option | default | meaning |
| :- | :- | :- |
| `label` | `'HTTP'` | start of every error message, e.g. `TRMNL image` |
| `headers` | `{}` | request headers |
| `idleTimeoutMs` | 15000 | socket quiet for this long: fail |
| `deadlineMs` | 2 x `idleTimeoutMs` | whole request, start to last byte |
| `maxBytes` | 5 MB | larger reply: fail |

- `http:` or `https:` by the URL. A bad URL or other protocol rejects; it
  never throws synchronously, and the message must not contain the URL.
- Status other than 200: reject `<label> returned HTTP <code>`.
- Reply cut short: listen to the reply's `error` and `close`
  (`res.complete === false`) and reject
  `<label> connection closed before the reply was complete`.
- Idle timeout and deadline messages both contain the number of ms
  (`timed out after 100ms`); an existing TRMNL test checks for `100ms`.
- Settle once. On every outcome clear the deadline timer; on failure destroy
  the request. No message contains the URL, its path, or a header value: some
  callers have secrets there.
- No redirects yet (spec 61 adds them).

`httpGetJson(url, options)` parses the buffer as UTF-8 JSON and rejects with
`Failed to parse <label> response: ...`.

### TRMNL

- `fetchDisplayJson(timeoutMs)`: idle and deadline both `timeoutMs` (BYOS is
  silent while it renders, so 120 s must stay allowed).
- `downloadImage`: idle `imageTimeout`, deadline 4 x `imageTimeout`. Keep the
  PNG check, the temp file and the rename. `new URL(imageUrl, this.baseUrl)`
  still resolves relative URLs.

## Behavior to test

`http-get.test.js`, with a server on `127.0.0.1:<random port>`:

| server does | wanted |
| :- | :- |
| 200 with a body | the exact bytes |
| 200 JSON / 200 `<html>` through `httpGetJson` | parsed / rejects "Failed to parse" |
| 500 | rejects, "HTTP 500" |
| `Content-Length: 1000`, some bytes, socket destroyed | rejects within 2 s |
| chunked reply, one chunk, socket destroyed | rejects within 2 s |
| never answers, idle 200 ms | rejects, message has `200ms` |
| one byte every 50 ms for ever, idle 200, deadline 400 | rejects near 400 ms |
| more than `maxBytes` | rejects |
| `http://127.0.0.1:1/secret-path`, `'nope secret'` | rejects; `secret` not in the message |

Wrap each wait in the test's own 5 s cap so a hang fails, not blocks.

`trmnl-service.test.js`, new case: seeded old `screen.png`, image reply cut in
the middle. `getFormattedTrmnl()` gives `expired-cache`; soon after,
`_inflight` is `null` and `_lastFailureAt > 0`; the old file is unchanged.
Reset `_lastFailureAt = 0`, make the server healthy: the next call gives
`source: 'api'`. The same for a cut `/api/display` reply. `forceAdvance()`
rejects on a cut reply. These fail before the change.

## Done when

`cd server && npm test` and `npm run lint` pass; existing TRMNL tests are
unchanged.
