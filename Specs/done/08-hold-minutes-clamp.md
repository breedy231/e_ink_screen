# 08: /hold?minutes= clamps 0 and negatives to 1

## Goal

`handleWifiHold` in `server/local-dashboard-server.js` (~line 300, verified on
`origin/main`) parses with `Number(x) || 30` BEFORE clamping, so `?minutes=0`
falls to the default 30 while `?minutes=-5` becomes 1. Inconsistent. Decision:

- Missing, empty, or non-numeric (NaN) -> default 30.
- Any finite number below 1 (0, -5, 0.4) -> 1.
- Above 120 -> 120 (unchanged).
- Fractions in range: round down to a whole minute (`Math.floor`) after the
  clamp to [1, 120]; `1.9` -> 1. `Infinity` -> 120, `-Infinity` -> 1.

## Scope

In:
- `server/local-dashboard-server.js`: only the `minutes` line in
  `handleWifiHold`. Parse the raw string: if `null` or trimmed empty, use 30;
  else `Number(raw)`; if `Number.isNaN`, use 30; else clamp then floor.
  The response text and log line keep using the final minutes value.
- `server/local-dashboard-server.test.js` Test 2 (`/hold minutes parsing`):
  change the `?minutes=0` case from `30 min` to `1 min` with label
  `0 is raised to 1`. Add cases: `?minutes=` (empty) -> 30,
  `?minutes=1.9` -> 1, `?minutes=-0` -> 1, `?minutes=Infinity` -> 120,
  `?minutes=120` -> 120, `?minutes=1` -> 1. Keep the others.

Out:
- No change to `/api/hold`, ack logic, `wifiHoldSetAt`, or `deploy-kindle.sh`
  (it passes a positive value; do not edit it).
- Do not touch the constructor stubbing of `fs.mkdirSync`.

## Tests that must fail before the fix

`?minutes=0` -> `1 min` and `?minutes=1.9` -> `1 min` fail on the old code
(old: 30 and 1.9). Confirm by running the test before changing the source.

## Done when

- `cd server && npm test` passes (`node local-dashboard-server.test.js` alone
  is enough while iterating).
- On completion: delete the `NIGHT_TODOS.md` line beginning
  `- server/local-dashboard-server.js:300`.
- Move this file to `Specs/done/`.
