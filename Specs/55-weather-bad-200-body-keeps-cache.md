# 55: Weather: a 200 reply with no current block keeps the cache

## Goal

Same bug class as specs 47-49, now for weather. `fetchWeatherData` in
`server/weather-service.js` accepts any JSON that parses, stamps it and returns
it, and `getWeatherData` writes it over the good cache. A body such as `{}` or
`{"error":true,"reason":"..."}` (Open-Meteo sends the second shape for bad
parameters) then shows "N/A / Unknown" on the big temperature for the whole
cache TTL, although yesterday's good data is on disk.

Checked 2026-12-22: `formatWeatherForDashboard` turns a missing `current` into
the "N/A" error shape, so the screen shows it without a crash. The existing
weather tests replace `fetchWeatherData` whole, so none of them reach the
parse step.

## Scope

- In: `server/weather-service.js`.
  1. Split the network part out of `fetchWeatherData` into a new method
     `httpGetJson(url)` (same code: `https.get`, status check, timeout, parse;
     resolves the parsed body, no `_source`/`_timestamp` yet). Keep the URL
     building in `fetchWeatherData`.
  2. `fetchWeatherData` awaits `httpGetJson(url)`, then calls a new pure
     method `checkWeatherBody(body)`, then sets `_source = 'api'` and
     `_timestamp` and returns it.
  3. `checkWeatherBody` throws `Error('Weather API returned no current block')`
     unless `body` is a non-null, non-array object whose `current` is a
     non-null, non-array object. Missing `daily` is allowed (the formatter
     already copes). Individual missing fields inside `current` are allowed
     (they read "N/A" per the existing tests).
  `getWeatherData` itself does not change: a throw already goes to the expired
  cache, then the mock.
- Out: the formatter, the URL, the TTL, the mock data, other services.

## Behavior to test (new cases in `server/weather-service.test.js`)

Temp cache dir, explicit time zone. Stub `svc.httpGetJson` (not
`fetchWeatherData`) so the new check runs.

| case | wanted |
| :- | :- |
| `checkWeatherBody` with `null`, `[]`, `{}`, `{ error: true }`, `{ current: null }`, `{ current: [] }` | throws |
| body with `current: {}` and no `daily` | passes |
| expired cache file with good data, `httpGetJson` returns `{}` | `getWeatherData()` returns the old data with `_source: 'cache_expired'`, and the cache file is unchanged |
| no cache file, `httpGetJson` returns `{ error: true }` | `_source: 'mock_fallback'`, no throw, nothing written to the cache |
| `httpGetJson` returns a good body | cached, `_source: 'api'` |
| `httpGetJson` rejects | same as the first fallback row |

The first two fallback rows must fail before the change.

## Done when

`cd server && npm test` passes, and `TZ=UTC node weather-service.test.js`
passes. Existing weather tests are unchanged.
