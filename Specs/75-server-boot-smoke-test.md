# 75: Start the real server in a test

Project C, step 1. Needs nothing.

## Goal

A merge deploys to the Pi by itself. A change that stops the server from
starting, or breaks the path the wall uses, must fail `npm test` first.

## True today (checked 2026-12-27)

No test calls `LocalDashboardServer.start()`. `local-dashboard-server.test.js`
drives `handleRequest()` with fakes and stubs the render. A child process
started with a fake BYOS on 127.0.0.1 answers `/dashboard` with 200 (tried by
hand).

## Scope

- In: new `server/server-boot.test.js`; add it to `scripts.test` in
  `server/package.json` (before `test-script.test.js`, not in `test:nodeps`).
- Out: any change to server code, pixel checks, real network.

## How

- A fake BYOS `http` server in the test on `127.0.0.1:0`. `/api/display`
  answers `{"image_url":"/screen.png"}`; `/screen.png` answers a small fixed
  PNG (a base64 constant in the test).
- Spawn `process.execPath -e` with a short script, `cwd` set to `server/`:
  require `./local-dashboard-server`, construct it with `host: '127.0.0.1'`
  and `cacheRoot` (a new folder in `os.tmpdir()`), set `server.port = 0` (the
  option cannot be 0: `options.port ||` falls back to 3000), call `start()`,
  and on `listening` of the returned server print
  `TEST_PORT=<address().port>`. The test reads the port from the output. Never
  use a fixed port, and do not pick a "free" one first (another program can
  take it).
- The script also ends the child when its stdin closes
  (`process.stdin.resume()` and `process.exit()` on `end`), with stdin a pipe,
  so no server stays behind if the test itself is killed.
- The child's `env` is only `PATH`, `TRMNL_MODE=only`, `TRMNL_BASE_URL`,
  `TRMNL_DEVICE_MAC=AA`, `TRMNL_API_KEY=test`, `DEFAULT_LAYOUT=trmnl` (the
  normal default asks the real weather service when BYOS fails) and
  `PYTHON_BIN=/nonexistent`. Do not pass `process.env` on.
- Wait at most 15 s for the port. If the child exits first, fail and print its
  output.
- Always kill the child (`SIGKILL`), close the fake BYOS and remove the folder,
  also on failure. Cap every request at 10 s and the whole test at 60 s.

## Behavior to test

| case | wanted |
| :- | :- |
| `/health` | 200, `status` `healthy`, `trmnl.mode` `only` |
| `/dashboard` | 200, `image/png`, body starts with the PNG signature |
| the child's output | has `layout: trmnl`, not `falling back` |
| `/health` afterwards | `trmnl.lastScreenFetchedAt` is not null |
| `/api` | 200 |

To prove it, add `throw new Error('x')` as the first line of `start()` in
`local-dashboard-server.js`, see the test fail, remove it.

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
