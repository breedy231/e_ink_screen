# 103: never show made-up headlines

## Goal

With no digest address, or a failed fetch and no usable cache, `getRssData` in `server/rss-service.js` returns
`server/fixtures/rss/digest.json`. The tile shows old sample stories as today's news. Decided: never show sample data.

An empty digest would read as "0 more stories", and the BYOS recipes are not deployed by the merge, so the reply itself
must make the **unmodified** recipes say the digest is unavailable.

## Scope

- `getRssData`: when `useFixtures` is false and `loadFeed` gives no value, return
  `generated: null`, `lead: null`, `themes: [{ title: 'Digest unavailable', summary: '', items: [] }]`,
  `alsoCount: '?'`, `watchCount: '?'`, `source: 'unavailable'`, `_timestamp`. The two counts are only printed by the
  recipes. Every size prints the theme titles.
- Cached data, fresh or expired, is still used before this.
- `useFixtures: true` still returns the fixture.
- Fix any comment that says the failure case serves the fixture.
- Out: recipes, digest age (spec 105).

## Tests

- `rss-service.test.js`: no address, unreachable address, bad body, torn or `{}` cache with no good data: the reply above.
  Update the tests that expect `fixture` there. A good old cache is still served. A real `{ themes: [] }` digest still
  gives `themes: []` and numeric counts. `useFixtures` unchanged.
- `local-dashboard-server.test.js`: update the dead-digest-URL assertion.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
