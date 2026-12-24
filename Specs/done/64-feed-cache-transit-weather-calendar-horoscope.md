# 64: Transit, weather, calendar and horoscope use the feed cache too

Project A, step 6 of 7. Needs spec 63 (`server/feed-cache.js`).

## Goal

Finish the move, so there is one cache chain in the server. Same fixes for
these four: no half-written cache file, one fetch for calls that arrive
together, no unusable cache served.

## True today

- Read: `transit-service.js`, `weather-service.js` and `calendar-service.js`
  each have their own `isCacheValid`, `loadCachedData`, `saveCachedData` and
  chain, and write the file in place. `horoscope-service.js` writes safely
  (temp and rename) but has its own copy of that.
- Reproduced 2026-12-23: a `calendar_cache.json` holding `{}` makes
  `getFormattedCalendar()` throw `calendarData.events is not iterable`, so
  `/api/calendar` answers 500 until the file ages out.

## Scope

- In: the four services, and their test files for new cases.
- Transit: one `FeedCache` per source (`bus`, `train`, `alerts`), same file
  names. `fetchWithFallback` keeps its name and arguments and the `_source`
  values `cache`, `api`, `expired-cache`, `fixture`. It also returns
  `_ageMs`: the age from `loadFeed` (0 for `api` and `fixture`). Spec 65 uses
  it. `_ageMs` must not reach the `/api/transit` JSON.
- Weather: keep the labels `cache`, `api`, `cache_expired`, `mock_fallback`
  (tests and the screen's "Source:" line use them), `_error`, and the file
  indented by 2. `checkCached`: the existing `checkWeatherBody`.
- Calendar: `checkCached`: an object with an `events` array. Labels as today.
  With no usable cache it still returns the mock events: that is an open
  question in `draft-calendar-failure-fallback.md`, do not decide it here.
- Horoscope: only `loadCachedData`/`saveCachedData` go through `FeedCache`
  (its freshness is by date, not age, so `loadFeed` does not fit). No other
  change.
- Keep the small public methods other files or tests call
  (`isCacheValid`, `loadCachedData`, `saveCachedData`, `getCacheFilePath`) as
  delegates. Do not move code that is not about caching.
- Out: parsers, TTLs, `trmnl-service.js` and `pokemon-selector.js` (different
  shapes), any output field.

## Behavior to test

| service | case | wanted |
| :- | :- | :- |
| each of transit, weather, calendar | torn cache file, fetch fails | same result as no cache, no throw |
| each | write leaves no `.tmp` | true |
| each | 3 calls at once, cold cache | one fetch per source |
| calendar | fresh `{}` cache, fetch works | `api` |
| calendar | fresh `{}` cache, fetch fails | `getFormattedCalendar()` does not throw |
| weather | fresh `{}` cache, fetch works | `api` |
| weather | 2 calls at once | each caller gets its own object (`_source` on one does not change the other) |
| transit | `/api/transit` data | same keys as before |

## Done when

`cd server && npm test` and `npm run lint` pass with no existing assertion
changed; the four test files also pass with `TZ=UTC`. None of the
four services calls `writeFileSync` any more. Update the "Service" step in CLAUDE.md's "How to add a
dashboard component" to name `http-get.js` and `feed-cache.js`.
