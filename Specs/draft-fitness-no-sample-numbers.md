# Draft: stop showing sample Fitness numbers (after the recipe push)

## The question

Have you pushed the Fitness recipe from spec 104 to BYOS? If yes, this can become a ready spec.

## Why it waits

With no key, or a failed fetch and no cache, `getFitnessData` in `server/fitness-service.js` returns
`server/fixtures/fitness/`. Already decided: never show sample data. But the empty result has calorie and protein targets of
0, and the recipe that is on BYOS today divides by the target. The server change deploys by itself at night, so it must not
go out before the recipe that guards the division.

## The spec then

Return `parseData({})` with `source: 'unavailable'` when `useFixtures` is false and there is no value; update the tests that
expect `fixture`. The recipe lines are in spec 104.
