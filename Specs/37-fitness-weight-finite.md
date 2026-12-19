# 37: Fitness: a bad body weight must not show as `NaN lb`

## Problem

`server/fitness-service.js`:
- `fetchAll` (~line 109) keeps rows with a truthy `bodyWeightKg`, so a string
  like `"abc"` counts as a weight and can be picked as the latest snapshot.
- `parseData` (~line 135) does `Math.round(snap.bodyWeightKg * 2.2046 * 10) / 10`,
  which gives `NaN` for a non-numeric value, and the screen would read `NaN lb`.

## Scope

In:
- `fetchAll`: the `.filter` keeps a row only when `Number.isFinite(Number(r.bodyWeightKg))`
  and `Number(r.bodyWeightKg) > 0` (and `r` is an object). Store the number
  (`Number(...)`) in `latestSnapshot.bodyWeightKg`.
- `parseData`: build `weight` only when `snap` is an object and
  `Number(snap.bodyWeightKg)` is finite and greater than 0; otherwise
  `weight: null` (the component already handles `null`; read how the
  Fitness component in `dashboard-engine.js` uses `weight` and confirm).
  A valid weight must give exactly the same `lb` as today.
- `server/fitness-service.test.js` (existing): add cases for `parseData` with
  `latestSnapshot: { bodyWeightKg: 'abc', date: '2026-12-01' }` (weight null),
  `{ bodyWeightKg: '80', ... }` (numeric string: `176.4`), `{ bodyWeightKg: 0 }`
  (null), `{ bodyWeightKg: 80 }` (176.4, same as before). For `fetchAll`, stub
  `httpGetJson` on the instance (look at how existing tests construct the
  service with a fake key and temp cache dir) so snapshots contain a bad newest
  row and a good older row: the older good row is chosen.
- `NIGHT_TODOS.md`: delete the `bodyWeightKg` bullet.

Out of scope: the "usable-data gate" for non-payload 200 bodies (see
`draft-bad-200-body-keeps-cache.md`), `tryParse` sharing, units.

## Done when

`cd server && node fitness-service.test.js` passes (also `TZ=UTC`), `npm test`
passes. Move this file to `Specs/done/`.
