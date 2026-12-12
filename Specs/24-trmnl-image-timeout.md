# TRMNL: the image download gets its own timeout

## Problem

`TrmnlService.downloadImage()` in `server/trmnl-service.js` (line 147) uses
`this.requestTimeout` as the socket idle timeout for the PNG download, and
the timeout message at line 176 repeats it. `requestTimeout` is how long a
dashboard request waits on BYOS before it serves the previous screen (15s in
production, 100 to 500 ms in tests). It was never meant to bound a
background image fetch that already finished rendering. Today it is harmless;
a short `requestTimeout` could kill a download of a screen that BYOS has
already rendered. Checked on `origin/main`: still shared.

## Scope

- In: add an `imageTimeout` option in the constructor (line 35 area):
  `this.imageTimeout = options.imageTimeout || 15000;`, with a one-line
  comment. Use it for the `timeout` option at line 147 and in the message at
  line 176. Do not change `requestTimeout`, `renderTimeout`, or what 15s
  means for production (same value as today).
- In: `server/trmnl-service.test.js`: a new test in the existing style (local
  HTTP server on `127.0.0.1`, random port, temp cache dir via the file's
  `freshCacheDir`).
- Out: the display JSON fetch (`fetchDisplayJson`), `renderTimeout`, retry
  logic, config/env (this is a constructor option only; no new env var).

## Behavior

| case | wanted |
| :- | :- |
| `requestTimeout: 100`, image server waits 300 ms before it answers, `imageTimeout` unset | download succeeds (fails before the change) |
| `imageTimeout: 100`, image server waits 400 ms | rejects with a message that says `100ms` |
| `imageTimeout` and `requestTimeout` both unset | 15000 each, as today |
| non-PNG bytes, HTTP 500 | same errors as today (Tests 4 and others unchanged) |

Call `svc.downloadImage(url)` directly (no dashboard request involved). Test the wait with a `setTimeout` in the fake server, and give the 300 ms row
a total test time well under a second so it cannot flake; do not assert on
timing, only on success or rejection.

## Done when

- The first row fails before the change and passes after.
- Delete the `NIGHT_TODOS.md` line that starts `- server/trmnl-service.js:~142`.
- `cd server && npm test` passes.
