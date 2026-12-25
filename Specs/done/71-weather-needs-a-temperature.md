# 71: Weather: a reply with no temperature keeps the cache

## Goal

Left over from spec 55, raised in the 2026-12-23 night report. A reply whose
`current` block has no temperature must not replace good data on disk.

## True today (reproduced 2026-12-23)

Old cache with 30 degrees, reply `{"current":{}}`: `getFormattedWeather()`
gives `N/A` and `weather_cache.json` now holds the empty block, so "N/A" stays
for the 30 minutes of the cache. Spec 55 allowed `current: {}` on purpose; this
spec changes that. It follows Brendan's rule of 2026-12-20: a 200 reply without
the field we need is a failed fetch.

## Scope

- In: `checkWeatherBody` in `server/weather-service.js`: after the existing
  check, throw `Error('Weather API returned no current temperature')` unless
  `finiteOrNull(body.current.temperature_2m)` is not null. So a number or a
  numeric string passes, and 0 and negative values pass.
- Unchanged: humidity, wind, weather code and `daily` may be missing; the
  formatter shows placeholders.
- If spec 64 is in, the same check runs on a cached file: a cache written
  before this change with no temperature is then ignored. Good.
- Out: the formatter, the mock data (see `draft-sample-data-on-the-wall.md`).

## Behavior to test (`weather-service.test.js`)

| `current` | wanted |
| :- | :- |
| `{}`, `{ temperature_2m: null }`, `''`, `'abc'`, `NaN`, `{ weather_code: 1 }` | throws the new message |
| `{ temperature_2m: 0 }`, `-12.5`, `'61.2'` | passes |
| old good cache + reply `{ current: {} }` | `cache_expired`, old temperature, file unchanged |
| no cache + reply `{ current: {} }` | `mock_fallback`, nothing written |

Change on purpose in Test 13: "current: {} with no daily passes" becomes
`current: { temperature_2m: 1 }`. Formatter tests stay as they are. Give any
other stubbed body that goes through `httpGetJson` a temperature if it lacks
one, and say so in the commit.

## Done when

`cd server && npm test` passes, and `TZ=UTC node weather-service.test.js`.
