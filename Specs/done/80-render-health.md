# 80: `/health` shows when pictures cannot be drawn

Project E, step 1. Needs nothing.

## Goal

`/health` says whether `/dashboard` works, not only that the process is up.

## True today (reproduced 2026-12-27)

With `generateDashboardBuffer` made to throw, ten `/dashboard` calls each got
500, no alert was sent, and `/health` still showed nothing wrong. The fetch
still counts for the "Kindle silent" alert, because
`handleDashboardRequest` records it before it renders.

## Scope

- In: `server/local-dashboard-server.js` and its test.
  - `this.renderHealth = new FeedHealth()`: a second tracker, **not**
    `this.feedHealth` (that one raises "feed failing" alerts).
  - After a fresh render: `report('render', { outcome: 'ok' })`. When
    `generateDashboardBuffer` or `resolveLayout` throws (not a later error, such
    as writing the answer): `report('render', { outcome: 'failed',
    error })`. A cached answer reports nothing.
  - A request with a non-empty `?layout=` reports nothing, good or bad. The
    Kindle's 15-minute fetch never sends one. A layout opened by hand must not
    look like a broken wall, and a good one must not hide a broken wall. The
    once-a-night `?layout=night` is left out too; the Kindle has its own
    fallback for it.
  - `/health` gets `render: { state, lastOkAt, failingSince, failures,
    lastError }`, times as ISO strings, as `feedsForHealth` does.
  - `status` stays `healthy`, HTTP stays 200.
- Out: alerts (spec 82), the 500 answer itself, the optimizer (spec 81).

## Behavior to test

| case | wanted |
| :- | :- |
| new server | `render.state` `unknown`, `failures` 0 |
| one good render | `ok`, `lastOkAt` is the fake now |
| three failed renders | `failing`, `failures` 3, `failingSince` the first |
| then a good one | `ok`, `failures` 0, `lastError` null |
| good bare render, failed `?device=kitchen`, then the cached bare answer | still `failing`, `failures` 1 |
| `?layout=nope` and `?layout=../x` | 500 as today, record unchanged |
| failed bare renders, then a good `?layout=debug` | still `failing` |
| the error text holds a URL | not in `/health` |

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
