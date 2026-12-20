# 36: Rail arrivals survive a garbage `tmst`

## Problem

`server/transit-service.js` `parseTrainArrivals(raw, nowMs)` (~line 200):
`const now = nowMs || (... new Date(raw.ctatt.tmst).getTime() : Date.now())`.
If `tmst` is a non-empty string that does not parse, `now` is `NaN`, every
`minutes` becomes `NaN`, and (since spec 30) every train is dropped, so the
whole rail row goes blank. CTA normally sends a valid `tmst`, so this is a
rare edge, but a blank row is worse than using the clock.

## Scope

In:
- `server/transit-service.js` `parseTrainArrivals`: pick `now` as, in order,
  `nowMs` if it is a finite number, else the parsed `tmst` if it is a string
  that parses to a finite number, else `Date.now()`. Valid inputs must give
  exactly the same result as today.
- `server/transit-service.test.js` (existing, in `npm test`): add cases:
  1. `tmst: 'garbage'` with an `eta` whose `arrT` is "now + 3 min" computed from
     `Date.now()` at test time: the train is kept and `minutes` is 3 (allow 3 or
     4 for slow runners by building `arrT` as `Date.now() + 3.4 * 60000`; use
     the same ISO-without-zone format the existing fixture uses, and mind that
     CTA times are Chicago local: read how the existing test builds them and
     copy it).
     If this is awkward to build deterministically, instead stub `Date.now`
     for the duration of the call and restore it in `finally`.
  2. `tmst` missing: same.
  3. Valid `tmst` and no `nowMs`: unchanged (the existing test already covers
     this; do not duplicate).
  4. `nowMs: NaN` with a valid `tmst`: falls back to `tmst`.
- `NIGHT_TODOS.md`: delete the `parseTrainArrivals` bullet.

Out of scope: bus parsing (`DLY`, see `draft-transit-bus-delayed-label.md`),
stops, the fixture, rendering.

## Done when

`cd server && node transit-service.test.js` passes (also `TZ=UTC`), `npm test`
passes. Move this file to `Specs/done/`.
