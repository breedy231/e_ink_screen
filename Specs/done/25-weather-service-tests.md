# Weather service: unit tests for the fallback chain and the forecast

## Problem

`server/weather-service.js` feeds the weather block on every screen and has
no test file of its own (only `night-screen.test.js` touches it). Its
fallback chain (fresh cache, API, expired cache, mock) and its forecast
formatting are not pinned. `fetchWeatherData()` calls the real Open-Meteo
over `https` with a hardcoded URL, so a test must replace it on the instance,
never let it reach the network.

## Scope

- In: new `server/weather-service.test.js` (plain node script in the style of
  `todoist-service.test.js`; `check`/`assert` helper, exit 1 on failure),
  appended to the `test` script in `server/package.json` (append, do not
  reorder). Temp cache dir from `os.tmpdir()`. Replace
  `svc.fetchWeatherData = async () => ...` or `() => Promise.reject(...)`.
  Never call the real one.
- In: one tiny code change so the forecast can be pinned: let
  `formatWeatherForDashboard(weatherData, now = new Date())` take `now` and use
  it where it currently does `localDateIso(new Date(), this.timezone)`
  (line ~299). No other behavior change.
- Out: rendering, the API URL, icons, the mock data contents, the night
  screen.

## Behavior to test (timezone `America/Chicago`, all dates built in the test)

| case | wanted |
| :- | :- |
| `mockData: true` | `getWeatherData()` returns mock; `fetchWeatherData` never called |
| fresh cache file (mtime now), API stubbed to throw | `_source` is `cache`; API not called |
| cache file aged past `cacheTimeout` (set with `fs.utimesSync`), API ok | API data, `_source` `api`, cache file rewritten |
| aged cache, API rejects | cached data with `_source` `cache_expired` |
| no cache, API rejects | mock data with `_source` `mock_fallback` and `_error` set |
| corrupt cache file (`not json`), API rejects | falls through to mock, no throw |
| `formatWeatherForDashboard(null)` and `({})` | the `N/A` / `source: 'error'` shape, no throw |
| daily list of 5 days starting today, `now` pinned to that day at 11 pm Chicago | `forecast` has the next 3 days (not today); `days` has all 5; `highTemp` like `41°` (rounded) |
| `now` pinned to 1 am UTC the next day (still "today" in Chicago) | same split: today is skipped by Chicago date, not UTC |
| unknown `weather_code` (for example 1234) | condition `Unknown`, icon `unknown` |
| `sunrise` `2026-12-12T07:08` | `7:08 AM`; a missing sunrise gives `null` |
| constructing the service | creates no folder (cache dir stays absent until a save) |

## Done when

- `cd server && npm test` passes with the new file, also under `TZ=UTC`
  (`TZ=UTC node weather-service.test.js`).
- The only production change is the optional `now` argument.
