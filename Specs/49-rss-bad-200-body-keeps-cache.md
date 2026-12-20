# 49: RSS digest: a 200 reply without `themes` is a failed fetch

## Goal

Brendan's decision (2026-12-20): a 200 reply whose body lacks the expected
field counts as a failed fetch, so the chain falls back to the cache and the
good cache is not overwritten. A real empty digest (`themes: []`) is still
valid data.

Today (checked 2026-12-20): `fetchDigest()` in `server/rss-service.js`
resolves with any JSON body. `{}` or `{ error: 'x' }` parses to an empty
digest, becomes `source: 'api'`, and overwrites the good cache.

## Scope

- In: `server/rss-service.js` `fetchDigest()`. After `JSON.parse`, reject with
  an `Error` (`RSS digest has no themes array`) unless the body is a non-null
  object with `Array.isArray(body.themes)`. Keep the existing "no URL returns
  null" behavior. `getRssData()` already catches rejects; do not change it.
- In: new cases in `server/rss-service.test.js` (existing file). The file may
  already use a local HTTP server on `127.0.0.1:<random port>`; if not, stub
  `fetchDigest`'s transport the way the existing tests do. No real network.
- Out: `parseDigest`, fixtures, TTLs, the other services.

## Behavior to test

| case | wanted |
| :- | :- |
| body `{ themes: [] }` | resolves, `source: 'api'`, zero themes, cache written |
| body `{}`, `{ error: 'x' }`, `{ themes: {} }`, `[]`, `null` | rejects |
| bad 200 body, good older cache file | `source: 'expired-cache'`, cache file unchanged |
| bad 200 body, no cache | `source: 'fixture'`, nothing written |

## Done when

`cd server && npm test` passes. Valid payloads and the existing fixture give
identical output. Finish the `NIGHT_TODOS.md` cleanup described in spec 48.
