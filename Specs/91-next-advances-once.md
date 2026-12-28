# 91: `/next` and a Kindle poll do not advance BYOS twice

Single. Needs nothing.

## True today (reproduced 2026-12-28)

`forceAdvance` in `server/trmnl-service.js` does not set `_inflight`. While it
waits for BYOS (60-90 s), a poll with an old cache starts a second
`/api/display`, and so does a second tap on `/next`. Each call moves the
playlist on, and both downloads write the same `screen.png.tmp`. A stubbed
`fetchDisplayJson` counted 3 calls for two `forceAdvance` and one poll.

## Scope

- In: `forceAdvance` waits while any fetch is running (check `_inflight` again
  after each wait: a poll may have started one), then uses `startFetch()`
  (same steps), so polls see `_inflight`. With nothing running, `startFetch()`
  is called before the first `await`. Calls to `forceAdvance` that overlap
  share one promise, stored before the first `await` and cleared when it
  settles, success or failure.
- A failed advance now also sets `_lastFailureAt` (from `startFetch`), so polls
  serve the old screen for 30 s. That is fine.
- `startFetch`'s cleanup clears `_inflight` only if it still holds its own
  promise. Otherwise the older fetch's cleanup can clear the newer one.
- Errors still reject to `/next` as today (unconfigured and mock included).
- Out: timeouts, `getFormattedTrmnl`'s order of checks, the `/next` page.

## Behavior to test (stubbed fetch and download, temp `cacheDir`)

| case | `/api/display` calls |
| :- | :- |
| `forceAdvance`, poll with old cache, `forceAdvance` together | 1 |
| poll's fetch running, then two `forceAdvance` | 2, one after the other |
| advance fails, then advance again | 2, the first rejects |
| poll during an advance, no cache file | 1, poll gets the screen |

After each, `_inflight` is null. The cut-reply tests stay unchanged.

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
