# 58: Pokemon: test that the daily pick is the same at 00:30 and at noon

## Goal

Test-only spec, from a `NIGHT_TODOS.md` line. `selectPokemon` in
`server/pokemon-selector.js` (around line 399) seeds its tie-break with
`date.getFullYear() * 1000 + dayOfYear(date)`. Spec 42 fixed `dayOfYear` so
that 00:30 gives the same day number as noon in daylight time, but only
`_fallbackSelection` has a regression test; the real selector does not. If
the seed ever drifts, the Pokemon on the screen would change at 01:00 instead
of midnight. Nothing is wrong today: this pins it.

## Scope

- In: new cases in `server/pokemon-service.test.js` (append; the file is
  already in `npm test`). No change to `pokemon-selector.js`.
  - Build each `PokemonSelector` with `historyFile` in a fresh
    `fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-seed-test-'))` folder
    (add `os` to the requires if missing). Clean the folders up at the end.
  - Use a new selector and new history file for each call, so the "already
    picked today" shortcut cannot hide the seed.
  - Call `selectPokemon({ date })` with dates built from local fields
    (`new Date(y, m, d, h, min)`), no weather and no calendar data. Compare
    `id`.
- Out: any production code, the DB, the sprite code.

## Behavior to test

| case | wanted |
| :- | :- |
| 2026-06-10 at 00:30 vs 12:00 vs 23:30 | same `id` |
| 2026-03-08 (spring-forward day) at 00:30 vs 12:00 | same `id` |
| 2026-11-01 (fall-back day) at 00:30 vs 12:00 | same `id` |
| 2026-12-31 vs 2027-01-01 | each day stays stable within itself (same id at 00:30 and 12:00) |
| 2026-06-10 vs 2026-06-11, same selector options | not asserted equal or different; only that both calls return an object with a numeric `id` |

Skip the whole block when `getTotalCount()` is 0, like the neighbouring
test does. Remove the `NIGHT_TODOS.md` line that starts
`- server/pokemon-selector.js:399`.

These tests pass today; that is expected for a regression guard. To prove they
bite, temporarily change the seed to use `date.getTime()` and see the 00:30 vs
noon rows fail, then revert (do not commit the change).

## Done when

`cd server && npm test` passes, and `TZ=UTC node pokemon-service.test.js` and
`TZ=Asia/Tokyo node pokemon-service.test.js` pass.
