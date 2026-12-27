# 83: Another caller's battery number no longer shows on the Kindle

Single. Needs nothing. Closes the `NIGHT_TODOS.md` line that starts
"a stranger's ?battery=".

## True today (reproduced 2026-12-27)

`/dashboard?device=stranger&battery=3`, then the desk Kindle's
`/dashboard?battery=90` within 60 s: one render only, with level 3. Spec 72
made strangers share the bare cache entry, and the battery is not in the key.

## Scope

- In: `handleDashboardRequest` in `server/local-dashboard-server.js`.
  - `deviceStats` is built only when the resolved id is `DEFAULT_DEVICE_ID` or
    has a profile (`deviceAlerts.profiles`, checked with `hasOwnProperty` as `getCacheKey`
    does: `constructor` is a valid device id), the same ids the cache key knows.
  - A cache entry remembers whether it was drawn with `deviceStats`. A request
    that has `deviceStats` does not use an entry drawn without; it renders and
    replaces it. A request without `deviceStats` may use any entry.
- Out: the cache key, alerts, `batteryLevelFromQuery`.

## Behavior to test

| case | wanted |
| :- | :- |
| `?device=stranger&battery=3`, render stubbed (also `?device=constructor`) | renderer gets `null` |
| then `?battery=90` | a second render, with level 90 |
| then `?device=stranger` and no-battery calls | cached, no render |
| `?battery=50` then `?battery=49` | one render, as today (Test 6) |
| `?device=kitchen&battery=40` | renderer gets level 40 |
| the 200 junk requests of Test 6c | still 1 render |

## Done when

`cd server && npm test` passes, the `NIGHT_TODOS.md` line is gone. Move this
file to `Specs/done/`.
