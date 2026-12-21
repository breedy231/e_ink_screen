# 43: Weather: missing fields must not show "NaN°F" or "undefined%", or throw

## Problem

`server/weather-service.js` `formatWeatherForDashboard` trusts every field
of a payload that only has to be JSON and have a `current` key:
- lines 290-293: `Math.round(current.temperature_2m)` gives `NaN°F` when the
  field is missing or null; `${current.relative_humidity_2m}%` gives
  `undefined%`; `Math.round(current.wind_speed_10m)` gives `NaN mph`.
  Checked: `formatWeatherForDashboard({ current: { weather_code: 1 } })` returns
  `temperature: "NaN°F"`, `humidity: "undefined%"`, `windSpeed: "NaN mph"`.
- lines 308-330 (inside the `daily` loop): `weatherData.daily.weather_code[i]`,
  `temperature_2m_max[i]` and `temperature_2m_min[i]` throw `TypeError` when
  one of those arrays is missing (checked: a `daily` with only `time`
  throws "Cannot read properties of undefined (reading '0')"). An array that
  is shorter than `time` gives `NaN°`.
The throw is caught in `generate.js` (~line 139) but then the whole weather
section of the screen is lost, instead of just one bad value.

## Scope

In:
- `server/weather-service.js`: add two small pure helpers (module-level):
  `roundedOrNull(value)` returns `Math.round(value)` when `value` is a finite
  number (a numeric string such as `'72.4'` also counts) else `null`;
  and use them like this:
  - `current.temperature`: `'<n>°F'` or `'N/A'`; `humidity`: `'<n>%'` or
    `'N/A'`; `windSpeed`: `'<n> mph'` or `'N/A'` ("N/A" is the text the
    existing error shape already uses).
  - In the `daily` loop read the arrays through a guard (`Array.isArray(x) ? x[i] : undefined`):
    a missing weather code gives the `Unknown` description and `unknown` icon
    (what `getWeatherInfo` already does for an unknown code); a missing high or
    low gives `'--°'` for `highTemp`/`lowTemp` (the dashboard engine already
    uses `'--°'` as its placeholder in `dashboard-engine.js` ~line 1158). Apply
    this in both the `days` entry and the `forecast` entry. A day with a missing
    `time[i]` entry (not a string) is skipped entirely.
  - Valid payloads must produce exactly the same output as today (the existing
    tests 8, 9 and 11 must still pass untouched).
- `server/weather-service.test.js` (existing, in `npm test`): add a test after
  Test 11, same style, using `makeService(...)` and fixed `now`
  (`new Date('2026-12-13T07:00:00Z')`):
  1. `{ current: { weather_code: 1 } }`: temperature, humidity and windSpeed
     are all `'N/A'`; no throw; `condition` is `'Mainly clear'`.
  2. `{ current: { temperature_2m: null, relative_humidity_2m: 'x', wind_speed_10m: 7.6 } }`:
     `'N/A'`, `'N/A'`, `'8 mph'`.
  3. `daily: { time: ['2026-12-14', '2026-12-15'] }` only (no other arrays):
     no throw; `forecast.length` is 2; each has `highTemp` `'--°'`,
     `lowTemp` `'--°'`, `condition` `'Unknown'`.
  4. `daily` where `temperature_2m_max` has one entry but `time` has two:
     the second day shows `'--°'` for high, the first shows its rounded value.
  5. `daily.time` containing `null` between two valid dates: the bad entry is
     skipped, the others stay.

Out of scope: the cache chain, a 200 body without `current` that overwrites a
good cache (same question as `draft-bad-200-body-keeps-cache.md`), mock data,
the dashboard components.

## Done when

`cd server && node weather-service.test.js` passes (also `TZ=UTC`), `npm test`
passes. Move this file to `Specs/done/`.
