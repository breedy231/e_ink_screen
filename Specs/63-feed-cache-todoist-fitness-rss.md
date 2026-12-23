# 63: One feed cache module; Todoist, FitLocal and RSS use it

Project A, step 5 of 7. Needs specs 59-60. Closes the `NIGHT_TODOS.md` lines
about `tryParse` being copied, the wrong "Todoist API failed" log, and
`rss_cache.json` holding `{}`.

## Goal

The cache and fallback chain is copied in seven services, and every bug fix in
Specs/done 31, 32, 47-49, 54, 55, 57 had to be made once per copy. Put it in
one tested module and move the three services that share one shape.

## True today (reproduced 2026-12-23)

- Cache files are written with `writeFileSync` in place. A power cut in the
  middle leaves half a file. With `{"tasks":[{"content":"real` in
  `todoist_cache.json` and the API down, `getTodoistData()` returns
  `source: 'fixture'`: sample tasks on the wall ("Reply to Sarah re: API
  contract") as if they were real.
- Three `getTodoistData()` calls at once with a cold cache make 6 API calls
  instead of 2.

## Scope

- In: new `server/feed-cache.js` and `server/feed-cache.test.js` (add to the
  `test` script); `todoist-service.js`, `fitness-service.js`,
  `rss-service.js`.
- Out: transit, weather, calendar, horoscope (spec 64), TTLs, file names, file
  contents, output fields, `source` values.

### `class FeedCache { constructor({ label, file, ttlMs }) }`

- `ageMs()`: now minus file mtime; `null` with no file; a future mtime gives 0
  (it counts as fresh today, and `local-dashboard-server.test.js` runs with a
  fake clock that relies on it).
- `isFresh()`: age is not null and less than `ttlMs`.
- `read()`: parsed JSON, or `null` if missing or not JSON.
- `write(data)`: create the folder, write `<file>.tmp`, rename. On an error
  warn once with the label, remove the temp file, return false. Never throw.
  An existing good file survives a failed write.

### `async loadFeed({ cache, fetch, parse, checkCached })`

Returns `{ value, source, ageMs, error }`. `error` is the message of the last
failed fetch or parse in this call, else `null`; callers that share one fetch
all get it (weather needs it for `_error` in spec 64). In order:

1. Fresh cache that reads, passes `checkCached` (optional, throws if unusable)
   and parses: `source: 'cache'`.
2. `await fetch()`. `null` means not configured: go to 3. Otherwise `parse`
   first, then `write` the raw body: `source: 'api'`, `ageMs: 0`.
3. Any cache, whatever its age, that passes the same checks:
   `source: 'expired-cache'`.
4. `{ value: null, source: null, ageMs: null, error }`; the service picks its fixture.

- An error in `fetch` logs `<label> fetch failed: ...`; an error in `parse` of
  a fetched body logs `<label> payload unusable: ...`. Neither escapes.
- While a call is past step 1, another call for the same `cache` object waits
  for that result; cleared when it settles, on success or failure. Callers do
  not change the returned `value`: they build a new object.

### Services

Each public method becomes: `useFixtures` check, `loadFeed`, fixture. Keep
`getCacheFilePath`, `isCacheValid`, `loadCachedData`, `saveCachedData` as
one-line delegates where a test or another file uses them; delete `tryParse`.
RSS passes `checkCached` requiring a `themes` array.

`parse` depends on the clock for Todoist (work hours, overdue), so it still
runs on every call, not once per fetch.

## Behavior to test

`feed-cache.test.js`: every branch of 1-4; torn file; `ageMs` in the three
cases; a failed write (make `file`'s folder path an ordinary file) keeps going;
no `.tmp` left; good file kept when the rename target cannot be replaced (skip
that one if running as root); 3 calls at once make 1 fetch and all get the
result; after a rejected shared fetch the next call fetches again.

Per service: 3 calls at once make one set of API calls; an `rss_cache.json`
with `{}` that is still fresh leads to a live fetch.

## Done when

`cd server && npm test` and `npm run lint` pass with **no existing assertion
changed** in the three service tests. Remove the three `NIGHT_TODOS.md` lines
named above.
