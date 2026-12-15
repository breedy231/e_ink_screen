# 32: Fitness and RSS: a bad payload must not poison the cache

## Problem

Same chain bug as spec 31, in two more services. In
`server/fitness-service.js` `getFitnessData()` and
`server/rss-service.js` `getRssData()`, the raw API payload is cached before it
is parsed, and the cache and expired-cache branches parse outside any try.
Payload shapes that throw today:

- fitness `parseData`: `raw.recovery.muscles` truthy but not an array (`.map`
  throws); a muscle entry that is `null`; `recoveryPct` missing gives
  `pct: NaN`, which shows as `NaN%` and breaks the sort.
- rss `parseDigest`: `raw.themes` an object or string (`.slice` throws); a
  `null` theme; `t.items` not an array; `raw.videos`/`raw.also` as a string
  (the `.length` then counts characters).

A throw returns HTTP 500 for `/api/fitness` or `/api/rss`, and the poisoned
cache keeps it failing until someone deletes the file.

## Scope

- In: `server/fitness-service.js`, `server/rss-service.js`, and new cases in
  `fitness-service.test.js` and `rss-service.test.js` (existing files).
  1. Parse before saving the cache; only save when parsing succeeds. Wrap
     cache and expired-cache parses in try; on failure continue down the chain
     to the fixture (same pattern as spec 31; if spec 31 has landed, copy its
     style).
  2. `parseData`: `Array.isArray` check for `muscles`; skip non-object
     entries; skip entries whose `recoveryPct` is not a finite number.
  3. `parseDigest`: `Array.isArray` for `themes`, `items`, `videos`, `also`
     (otherwise `[]`); skip non-object themes and items.
- Out: what is shown for valid data (thresholds, rounding, kg to lb), HTTP
  clients, fixtures, TTLs.

## Behavior to test (temp cache dirs from `os.tmpdir()`, stub the fetch method on the instance)

| case | wanted |
| :- | :- |
| fitness `parseData({ recovery: { muscles: {} } })` | `recovery: []`, `fullyRecovered: false`, no throw |
| muscles `[null, {name:'Quads'}, {name:'Lats', recoveryPct: 80}]` | only `Lats` |
| rss `parseDigest({ themes: 'x', videos: 'abc' })` | `themes: []`, `watchCount: 0` |
| rss theme `null` and theme with `items: 5` | skipped / empty items, no throw |
| API returns a bad shape with no cache | `source: 'fixture'`, nothing written to the cache file |
| API returns a bad shape with a good older cache | good data, `source: 'expired-cache'` |
| hand-written bad cache file, API rejects | fixture, no throw |

## Done when

`cd server && npm test` passes and the Python unittest run passes. Valid
payloads and the existing fixtures give identical output.
