# Draft: never show made-up trains and buses (after the recipe push)

## The question

Have you pushed the CTA recipe from spec 104 to BYOS? If yes, this can become a ready spec.

## Why it waits

The server can only send empty arrival lists. The CTA recipes on BYOS today print `No arrivals`, `--` and
`No departures right now` for them, which says no trains are coming. No field they print can carry "unavailable" in every
size. The CTA keys have been on the Pi since 2026-08-16, so the sample data only appears if a feed fails with no cache, or
a key is lost.

## The spec then

- `fetchWithFallback` in `server/transit-service.js`: when `useFixtures` is false and there is no value, return
  `{ _source: 'unavailable', _ageMs: 0 }`. The three parsers already give empty arrivals and alerts for that.
- `createServices` in `server/generate.js`: pass `useFixtures: mockData` to `TransitService`, as for Todoist.
- Update the file's header comment and the CTA key comments in `server/config.js` and `server/.env.example`.
- Tests (`server/transit-service.test.js`): no keys, or a failed fetch with no, torn or `{}` cache, gives `unavailable`,
  empty arrivals and alerts `[]`; a good old cache is still used; `useFixtures` gives the fixture;
  `createServices({ mockData: true }).transit.useFixtures` is true.
