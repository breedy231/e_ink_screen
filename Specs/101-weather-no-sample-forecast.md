# 101: never show a made-up forecast

## Goal

With a failed fetch and no usable cache, `getWeatherData` in `server/weather-service.js` returns `getMockWeatherData()` as
`mock_fallback`: 73°F and an invented tomorrow, drawn on the night screen as real. Decided: say unavailable.

## Scope

- `getWeatherData`: the last resort returns
  `{ current: null, daily: null, _source: 'unavailable', _error, _timestamp }`, with `_error` as today.
- `formatWeatherForDashboard` already turns a missing `current` into `N/A` values, an empty `forecast` and no `days`, so the
  night screen already says `Forecast unavailable`. Keep that shape.
- `mockData: true` keeps the sample data.
- Grep for `mock_fallback` and for callers of `getWeatherData`; each must accept `current: null`.
- Out: `server/pokemon-selector.js` mappings (it already treats icon `unknown` as normal), the BYOS weather recipe (it does
  not read this server).

## Tests

- `weather-service.test.js`: the `mock_fallback` tests now expect `unavailable` and `current: null`; formatting that result
  gives temperature `N/A` and no forecast. A good old cache is still used. `mockData` unchanged.
- `night-screen.test.js`: a model built from that formatted result has `weather: null`.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
