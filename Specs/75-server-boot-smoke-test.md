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
- Get a free port: listen on 0, read the port, close.
- Spawn `process.execPath -e` with a one-line script: require
  `./local-dashboard-server`, construct it with `port`, `host: '127.0.0.1'`
  and `cacheRoot` (a folder from `os.tmpdir()`), call `start()`.
  Spawn it with `cwd` set to `server/`.
- The child's `env` is only `PATH`, `TRMNL_MODE=only`, `TRMNL_BASE_URL`,
  `TRMNL_DEVICE_MAC=AA`, `TRMNL_API_KEY=test`,
  `PYTHON_BIN=/nonexistent`. Do not pass `process.env` on.
- Poll `/health` until it answers, at most 15 s. If the child exits first,
  fail and print its output.
- Always kill the child (`SIGKILL`), close the fake BYOS and remove the folder,
  also on failure. Cap every request at 10 s.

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
