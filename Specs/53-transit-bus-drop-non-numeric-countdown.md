# 53: Transit: drop a bus prediction with no numeric countdown

## Goal

Brendan's decision (2026-12-20): a bus prediction whose countdown is not a
number (CTA's `DLY` means "delayed, no estimate") is dropped, not shown as
0 minutes. The screen then shows the next bus, or "no buses" if none is left.

Today (checked 2026-12-20): `parseBusPredictions` in
`server/transit-service.js` computes
`p.prdctdn === 'DUE' ? 0 : Math.max(0, parseInt(p.prdctdn, 10) || 0)`, so
`DLY` or any junk becomes 0 minutes, which reads as "due now". Spec 30 added a
test that pins this on purpose.

## Scope

- In: `server/transit-service.js` `parseBusPredictions`. Rules for
  `prdctdn`:
  - `'DUE'` gives 0 minutes (unchanged).
  - A string of digits with an optional leading minus sign (after trim), or a
    finite number, gives `Math.max(0, n)` (negative still clamps to 0).
  - Anything else (`'DLY'`, `'soon'`, `''`, `null`, missing, an object) drops
    that prediction. Do this before the sort and `slice(0, 3)`, so a dropped
    row does not use up one of the 3 slots.
  - Keep `isDelayed` from `dly` unchanged. Do not touch the train parser or the
    screen layout.
- In: update the test in `server/transit-service.test.js` (the block with the
  comment "Pins today's behavior on purpose (spec 30)", near line 74): replace
  it with the new behavior and remove the "Not endorsed: see NIGHT_TODOS.md"
  comment.
- Out: the layout, rail arrivals, fetching, the cache chain.

## Behavior to test

| input `prdctdn` | wanted |
| :- | :- |
| `'DUE'` | kept, `minutes: 0` |
| `'5'`, `' 7 '` | kept, 5 and 7 |
| `'-2'` | kept, 0 |
| `'DLY'`, `'soon'`, `''`, `null`, missing | dropped |
| four valid rows and one `'DLY'` row for the same stop | the 3 soonest valid rows; `'DLY'` never appears |
| only `'DLY'` rows for a stop | `arrivals: []` for that stop (stop still present) |
| every remaining `minutes` | `Number.isFinite` |
| existing fixture tests (`isDelayed` still flagged for `dly: true`) | unchanged |

## Done when

`cd server && npm test` passes. Remove the `parseBusPredictions` / `DLY` line
from `NIGHT_TODOS.md`.
