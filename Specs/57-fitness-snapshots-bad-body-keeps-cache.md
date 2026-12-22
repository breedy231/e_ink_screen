# 57: FitLocal: a bad /health-snapshots body keeps the cache

## Goal

Follow-up to spec 48. Its report noted that a non-array `/health-snapshots`
reply still counts as success: `fetchAll` in `server/fitness-service.js`
(around line 136) does `Array.isArray(snapshots) ? snapshots : []`, so
the result is "no weight". That result is cached over a good cache that had a
weight, and the screen loses the body weight for up to
`FITLOCAL_CACHE_TTL_MS` (30 min). An empty list `[]` is a real answer and stays
valid.

## Scope

- In: `server/fitness-service.js` `fetchAll`: throw
  `Error('FitLocal /health-snapshots returned an unexpected body')` when
  `snapshots` is not an array (use the same style as the existing
  `requireObject` helper, no new file). Then the filter/sort code can drop the
  `Array.isArray` ternary. A list whose rows are all unusable (no valid
  `bodyWeightKg`) is still a valid answer and gives `latestSnapshot: null`.
- Out: the nutrition check (an object is still accepted on purpose), the
  recovery check, parseData, the cache chain, FitLocal itself.

## Behavior to test (new cases in `server/fitness-service.test.js`)

Reuse the file's existing `stubFetch` helper and temp-dir style.

| `/health-snapshots` reply | wanted |
| :- | :- |
| `{ error: 'x' }`, `null`, a string | `fetchAll` rejects; with a good cache on disk `getFitnessData()` serves it (expired-cache) and the file is unchanged; with no cache it serves the fixture |
| `[]` | valid: `latestSnapshot: null`, cached, no throw |
| `[ { date: '2026-12-01', bodyWeightKg: 80 } ]` | unchanged result |
| rows with `bodyWeightKg: 'abc'` or 0 only | valid, `latestSnapshot: null` |

The first row must fail before the change. Existing tests that stub the
snapshots endpoint with a non-array must be updated only if they relied on the
old behavior, and say so in the commit message.

## Done when

`cd server && npm test` passes, and `TZ=UTC node fitness-service.test.js`
passes.
