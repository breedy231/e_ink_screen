# 12: only the Kindle can acknowledge a WiFi hold

## Goal

`deploy-kindle.sh` sets a hold (`GET /hold?minutes=30`), then waits until
`GET /api/hold/status` says `acked` before it copies files. The Kindle's own
loop (`kindle/dashboard-loop.sh`, `wifi_hold_requested`) calls `GET /api/hold`
right after each fetch; that call is what proves the Kindle is holding its
radio. Today the `/api/hold` case in `server/local-dashboard-server.js` (the
`case '/api/hold':` block in the request switch) sets `wifiHoldAckAt` for any
caller, so a manual `curl /api/hold` makes the status say `acked` too early
and the deploy copies while the radio may be asleep.

## Decision (Brendan, 2026-12-10)

- The server counts an `/api/hold` call as the acknowledgement only when it
  comes from the Kindle's own address. The address is a config value. No
  change on the Kindle.
- A manual `curl /hold` can still SET a hold. A manual `/api/hold` from any
  other address still answers `1` or `0` as today but never acknowledges.

## Scope

In:
- `server/config.js`: new `KINDLE_IP`, read from `process.env.KINDLE_IP`,
  trimmed, default empty. This is the same name `deploy-kindle.sh` and
  `network.example.env` already use. Do NOT write any real address in code,
  tests, `.env.example` or docs (use `192.0.2.x` or `127.0.0.x` in tests).
- `server/.env.example`: add a documented `KINDLE_IP=` line, empty (it is an
  address, not a secret, but the real value lives in the Pi's `.env`).
  `server/env-example.test.js` must pass.
- `server/local-dashboard-server.js`:
  - Constructor option `kindleIp` (falls back to `config.KINDLE_IP`), like the
    other constructor options.
  - A small method `isKindleRequest(req)`: compares
    `req.socket.remoteAddress` to the configured address, after stripping a
    leading `::ffff:` from the remote address. Never read `X-Forwarded-For`
    or any other header.
  - In the `/api/hold` case: set `wifiHoldAckAt` only when held AND
    `isKindleRequest(req)`. The response body (`1`/`0`) is unchanged.
  - Configured address blank or whitespace (the default): keep today's
    behavior (any caller acknowledges), and log one `WARN` line at startup
    saying `KINDLE_IP` is not set so any caller can acknowledge a hold. No
    crash, no new failure mode before the Pi's `.env` is updated.
- `server/local-dashboard-server.js` also: `isKindleRequest(req)` must treat a
  request with no `req.socket` (or no `remoteAddress`) as not the Kindle,
  without throwing. The existing tests pass a fake `req` with no socket.
- `server/local-dashboard-server.test.js`: this file opens no socket. Its
  `get(server, url, method)` helper (~line 86) passes a fake req
  `{ url, method, headers: {} }` and `makeServer()` (~line 59) takes no
  options. Change the helpers, not the server:
  - `get()` gets an optional fourth argument `remoteAddress`; when given, it
    adds `socket: { remoteAddress }` to the fake req (and an optional
    `headers` override for the `X-Forwarded-For` row).
  - `makeServer(options = {})` spreads `options` into the constructor options.
    It must force the blank case when asked: in the server constructor use
    `'kindleIp' in options ? options.kindleIp : config.KINDLE_IP` (or `??`),
    never `||`, so a test passing `kindleIp: ''` gets legacy behavior even if
    `KINDLE_IP` is set in the environment.
  - Existing tests that call `/api/hold` keep passing unchanged: they run with
    `kindleIp` unset in `makeServer()` and the test file clears
    `config.KINDLE_IP` (as it does for `TRMNL_MODE`, and restores it in
    `restore()`), so today's any-caller behavior holds for them.
  - New test after Test 3, rows below. "Kindle" row: `makeServer({ kindleIp:
    '192.0.2.10' })` and `get(..., '192.0.2.10')`; "other address" row calls
    from `192.0.2.11`. Test `isKindleRequest` directly with fake `req`
    objects for the `::ffff:` form, for a missing `socket`, and for a request
    that carries `X-Forwarded-For` naming the Kindle address (must NOT count).
- Delete the `NIGHT_TODOS.md` line that starts
  `- server/local-dashboard-server.js:633`.

Out:
- `deploy-kindle.sh`, `kindle/*.sh`, `/hold?minutes=` parsing (done in spec
  08), `wifiHoldSetAt` timing, any change to the Pi's real `.env`.

## Behavior

| caller | wanted `/api/hold/status` |
| :- | :- |
| address equals `KINDLE_IP` calls `/api/hold` while held | `acked` |
| any other address calls `/api/hold` while held | `waiting`; `/api/hold` still answers `1` |
| other address, then the Kindle address | `acked` after the Kindle call only |
| `KINDLE_IP` blank or whitespace | legacy: any caller acks; one startup WARN; no crash |
| remote address `::ffff:` plus the configured address | counts as the Kindle |
| `X-Forwarded-For` naming the Kindle, real peer is someone else | does not count |

## Tests that must fail before the change

Row 2 (other address stays `waiting`) fails on the current code.

## Done when

- `cd server && npm test` passes (`node local-dashboard-server.test.js` and
  `node env-example.test.js` while iterating).
- Say in the commit message what to do in the morning: add `KINDLE_IP` to the
  Pi's `.env` (value from `network.local.env`) on the next manual deploy;
  until then behavior is unchanged.
- Move this file to `Specs/done/`.
