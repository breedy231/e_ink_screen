# 44: Dashboard request: a junk `?battery=` must not reach the screen

## Problem

`server/local-dashboard-server.js` `handleDashboardRequest`, lines ~403-415:
any non-empty `?battery=` value becomes `deviceStats.battery.level`
(`battery: { level: batteryLevel, ... }`). The Kindle builds it in
`kindle/fetch-dashboard.sh` (~line 322) from `gasgauge-info -c ... | tr -d ' %'`
and only checks that it is not empty, so an error message from the tool or a
value like `N/A` would be sent. On the screen:
- `batteryLabel()` in `dashboard-engine.js` (~line 931; the production TRMNL
  clock strip and corner chip) prints `${level}%`, so `N/A%` or a long error
  text is drawn on the screen.
- the status bars in `dashboard-engine.js` (~lines 525 and 1319) do
  `parseInt(level)` and `batteryIcon(NaN)` and print `NaN%`.
(The alert code already ignores a non-number: `battery-alert.js` line 71 and
`bedtime-alert.js` line 114 check `isNaN`. Do not touch it.)

## Scope

In:
- `server/local-dashboard-server.js`: add a small pure module-level function
  `batteryLevelFromQuery(raw)`: returns a string of the whole number when `raw`
  is a string of 1 to 3 digits only (`/^\d{1,3}$/`) and the number is 0 to 100
  (`'078'` gives `'78'`, `'100'` gives `'100'`); returns `null` for anything
  else (`'N/A'`, `'101'`, `'-5'`, `'7.5'`, `' 50'`, `'50%'`, `''`, null).
  Export it as a property for tests without changing the default export:
  `module.exports.batteryLevelFromQuery = batteryLevelFromQuery;` placed after
  the existing `module.exports = LocalDashboardServer;`.
  In `handleDashboardRequest`, build `deviceStats` from the cleaned value:
  `null` when it is `null`, otherwise the same object as today with the
  cleaned `level`. The calls to `checkBatteryAndNotify` and
  `checkBedtimeAndNotify` keep receiving the raw `batteryLevel` exactly as
  today, and `deviceAlerts.recordFetch` is untouched.
- `server/local-dashboard-server.test.js` (existing, in `npm test`): add a test
  next to Test 6 using the same helpers (`makeServer`, `get`, a stubbed
  `generateDashboardBuffer`). It checks:
  1. `batteryLevelFromQuery` for `'78'`, `'078'`, `'0'`, `'100'`, `'N/A'`,
     `'101'`, `'-5'`, `'7.5'`, `'50%'`, `''`, `null`.
  2. With a stub `s.generateDashboardBuffer = async (layout, deviceStats) => { seen = deviceStats; ... }`:
     `/dashboard?battery=78` gives `seen.battery.level === '78'`;
     `/dashboard?battery=N/A` gives `seen === null`. Use a different `device`
     value or a later fake `now` per request so the render cache does not
     answer instead (read how Test 6 moves `now`).

Out of scope: alert logic, the Kindle script, cache keys, the charging flag,
dashboard-engine drawing code.

## Done when

`cd server && node local-dashboard-server.test.js` passes (also `TZ=UTC`),
`npm test` passes. Move this file to `Specs/done/`.
