# 03: Tests for the HTTP layer

## Goal

`server/local-dashboard-server.js` (800 lines) is the process that runs on
the Pi and it has no test file. Three parts carry real risk and need no
rendering: the WiFi-hold handshake that `deploy-kindle.sh` waits on, the
image cache key, and the fallback from the TRMNL layout to the default
layout. Pin them.

## Scope

In:
- New `server/local-dashboard-server.test.js`; append it to the `test`
  script in `server/package.json` (not `test:nodeps`: the module loads
  `canvas`).
- Tests only.

Out:
- No change to `local-dashboard-server.js`. Wrong-looking behavior goes in
  `NIGHT_TODOS.md`, not into code or a test.
- Never call `start()`, never open a socket, never render: no
  `generateDashboard`, no `optimizeForEink`, no PNG assertions.
- No Discord: `config.DISCORD_WEBHOOK_URL` must be null in the test (assert
  it at the top and fail loudly if it is set).

## How to test

- `const server = new LocalDashboardServer({ port: 3999, host: '127.0.0.1' })`,
  then `server.log = () => {}`.
- Call `await server.handleRequest(req, res)` with fakes:
  `req = { url, method: 'GET', headers: {} }` and a `res` object with
  `headersSent`, `writeHead(code, headers)` and `end(body)` that record what
  they get.
- Time: replace `Date.now` with a function returning a variable you control,
  and restore it at the end (see how `night-screen.test.js` restores `Date`).
- For `/dashboard`, replace `server.generateDashboardBuffer` with a stub
  that counts calls and returns `Buffer.from('png')`.
- For TRMNL cases set `config.TRMNL_MODE` on the required `config` object and
  stub `server.services.trmnl.getFormattedTrmnl`; restore `TRMNL_MODE` after.

## Behavior to pin (verified against the current code)

Hold handshake:
- Fresh server: `/api/hold/status` → `waiting`; `/api/hold` → `0`.
- `/hold` → 200, text contains `30 min`. `/hold?minutes=500` → `120 min`;
  `?minutes=0`, `?minutes=abc` → `30 min`; `?minutes=-5` → `1 min`.
- After `/hold`: status is `waiting` until the Kindle asks `/api/hold`
  (→ `1`); after that status is `acked`.
- Calling `/hold` again while an acked hold is active keeps status `acked`.
- When time passes the end of the hold: `/api/hold` → `0`, status `waiting`.
  A new `/hold` after expiry is `waiting` again until the next `/api/hold`.
- `/api/poke` → `0` on a fresh server.

Cache key (`getCacheKey`):
- `battery`, `charging` and `t` are removed; `device` and other params stay;
  params are sorted: `/dashboard?battery=5&charging=1&t=9&device=kitchen&b=1&a=2`
  → starts with `/dashboard?a=2&b=1&device=kitchen#q`.
- A layout override replaces/sets `layout`: `getCacheKey('/dashboard', 'trmnl')`
  → `/dashboard?layout=trmnl#q...`.
- The `#q` suffix changes when time crosses a quarter-hour boundary and not
  within one.

Layout choice (`resolveLayout(new URL(...))`):
- `?layout=debug` wins in every mode.
- `TRMNL_MODE=off`: the server's default layout.
- `only` + `getFormattedTrmnl()` resolves `null`: default layout (never
  `trmnl`). `only` + `{ source: 'api' }`: `trmnl`.
- `alternate`: `trmnl` in even `TRMNL_SLOT_MINUTES` slots, default in odd.

`/dashboard` (stubbed buffer):
- Two GETs in the same minute with different `battery`/`t` values call the
  stub once; both answer 200 `image/png` with the stub's bytes.
- A GET with `?device=kitchen` is a separate cache entry.
- The stub throwing → 500 JSON with `error` and `details`; nothing cached.
- `POST /dashboard` and `POST /health` → 405; `/nope` → 404.

## Done when

`cd server && npm test` runs the new file and passes; `git diff` touches only
the new test, `package.json` and `Specs/`.
