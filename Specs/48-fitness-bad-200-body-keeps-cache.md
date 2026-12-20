# 48: FitLocal: a 200 reply without the expected field is a failed fetch

## Goal

Brendan's decision (2026-12-20): a 200 reply whose body lacks the expected
field counts as a failed fetch, so the chain falls back to the cache and the
good cache is not overwritten. A real empty answer (`recovery.muscles: []`)
is still valid data.

Today (checked 2026-12-20): `fetchAll()` in `server/fitness-service.js` returns
whatever `/goals/daily-nutrition` and `/recovery-summary` sent. A body like
`{ error: 'x' }` or `{}` parses to empty nutrition and no recovery, becomes
`source: 'api'`, and overwrites the good cache.

## Scope

- In: `server/fitness-service.js` `fetchAll()`. After the three requests,
  throw an `Error` naming the endpoint if (a) the nutrition body is not a
  non-null, non-array object, or (b) the recovery body is not an object with
  `Array.isArray(recovery.muscles)`. `/health-snapshots` stays as tolerant as
  it is now (a non-array is already treated as "no weight"). Do not require
  specific keys inside `nutrition`. `getFitnessData()` already catches throws;
  do not change it.
- In: new cases in `server/fitness-service.test.js` (existing file; stub
  `httpGetJson` on the instance, temp cache dir from `os.tmpdir()`).
- Out: `parseData`, HTTP client, fixtures, TTLs, the other services.

## Behavior to test

| case | wanted |
| :- | :- |
| nutrition `{ calories: {...} }`, recovery `{ muscles: [] }`, snapshots `[]` | no throw, `source: 'api'`, cache written |
| nutrition `{ error: 'x' }` is accepted (an object), but `null`, `[]`, `'x'` | rejects |
| recovery `{}`, `{ error: 'x' }`, `{ muscles: {} }`, `null` | rejects |
| bad 200 body, good older cache file | `source: 'expired-cache'`, good data, cache file unchanged |
| bad 200 body, no cache | `source: 'fixture'`, nothing written |

## Done when

`cd server && npm test` passes. Valid payloads and the existing fixtures give
identical output. Remove the matching fitness/rss line from `NIGHT_TODOS.md`
only when spec 49 has also landed (edit the line to say which service is
left).
