# 93: A trickling FitLocal or CTA reply falls back to the cache sooner

Single. Needs nothing. Closes the `NIGHT_TODOS.md` line about http-get's 2x
deadline.

## True today (read)

`httpGet` caps a request at twice the idle timeout unless `deadlineMs` is
given. `server/fitness-service.js` and `server/transit-service.js` pass only
`idleTimeoutMs`, so `/api/fitness` can take 60 s and `/api/transit` 30 s before
the cached data is served.

## Scope

- In: both services' `httpGetJson` methods also pass
  `deadlineMs: this.requestTimeout` (30 s and 15 s by default). FitLocal's
  cold start of about 10 s still fits.
- Out: `http-get.js`, other services, the timeout values.

## Behavior to test (local server on 127.0.0.1 that sends a byte every 100 ms)

For each service with `requestTimeout: 500`: `httpGetJson` rejects with
`timed out after 500ms` (today: 1000ms). The existing tests pass unchanged.

## Done when

`cd server && npm test` and `npm run lint` pass, the `NIGHT_TODOS.md` line is
gone. Move this file to `Specs/done/`.
