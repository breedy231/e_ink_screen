# 04: Discord alerts can't hang silently

## Goal

Every alert this server sends (battery, bedtime, Kindle silent, TRMNL stale)
goes through `sendDiscordNotification()` in `server/notify.js`. It has no
timeout. If Discord accepts the connection and never answers, the promise
never settles: no "sent" line, no error line, and the alert is gone, because
the alert state machines latch before sending. `notify.js` also has no tests.
Give it a timeout, like every other outbound request in this repo, and tests.

## Current behavior

`https.request(...)` with `req.on('error', reject)` only. Non-2xx rejects
with `Discord webhook <code>: <body>`. No timeout. A malformed webhook URL
throws inside the promise executor (so it rejects; keep that).

## Wanted behavior

- Signature: `sendDiscordNotification(webhookUrl, payload, options = {})`
  with `options.timeoutMs` (default 10000) and `options.request` (default
  `https.request`; exists so tests need no network). Existing two-argument
  callers keep working unchanged.
- Pass `timeout: timeoutMs` in the request options and add
  `req.on('timeout', () => req.destroy(new Error(`Discord webhook timed out
  after ${timeoutMs}ms`)))`, the same pattern as `transit-service.js` and
  `trmnl-service.js`. The promise then rejects through the existing `error`
  handler.
- A 2xx response must be drained (`res.resume()`) before resolving so the
  socket is freed.
- An error response body is cut to 300 characters in the error message.
- The error message must never contain the webhook URL or its path (the path
  is the secret).
- The promise settles exactly once (a timeout followed by a late `error`
  event must not throw or double-reject).

No change to `local-dashboard-server.js`: its four `.catch()` blocks already
log `Discord notification error: <message>` at ERROR level.

## Tests first

New `server/notify.test.js` (async style of `rss-service.test.js`, summary
line, non-zero exit). Append it to BOTH `test` and `test:nodeps` in
`server/package.json`. Use a fake `request(options, callback)` that returns
an `EventEmitter` with `write`, `end` and `destroy(err)` (destroy emits
`error`), and captures `options` and the written body. No sockets, no real
timers longer than a few milliseconds.

- Success: fake answers 204 → resolves; the request was `POST` to the
  webhook's hostname and `pathname + search`; body is
  `{"embeds":[{...}]}` with `title`, and with `description`, `color`,
  `fields` only when given (`color: 0` is kept).
- `Content-Length` equals the UTF-8 byte length (use a title with `é`).
- 429 with a body → rejects, message has `429` and the body; a 1000-char
  body is cut to 300.
- Fake emits `timeout` → rejects with `timed out after`; `destroy` was
  called once.
- Fake emits `error` (ECONNREFUSED) → rejects with that message.
- `timeout` then `error` again → still one rejection, no uncaught exception.
- `options.timeout` passed to the fake is 10000 by default and the given
  value when `timeoutMs` is set.
- Invalid URL (`'not a url'`) → rejects, does not throw synchronously.
- No rejection message contains the webhook path used in the test.

## Done when

Tests fail before the change (timeout cases) and pass after;
`cd server && npm test` and `npm run test:nodeps` green.
