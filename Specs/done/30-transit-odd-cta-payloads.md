# 30: Transit parsers must survive odd CTA payloads

## Problem

`server/transit-service.js` parsers assume the CTA JSON is well formed:

- `parseBusPredictions`: `prds.filter(...)` throws if `bustime-response.prd`
  is a single object instead of an array (XML-to-JSON services often do this
  for one result; `parseAlerts` already guards against it).
- `parseTrainArrivals`: same for `ctatt.eta`. Also an entry with a missing or
  bad `arrT` makes `minutes` `NaN` (`Math.max(0, NaN)` is `NaN`), which sorts
  unpredictably and serializes as `null`.
- Either parser throws if a list holds `null`.

A throw in `getTransitData()` returns HTTP 500 to the BYOS recipe, so the
transit screen shows nothing instead of the remaining good rows.

## Scope

- In: `server/transit-service.js` `parseBusPredictions`, `parseTrainArrivals`,
  `parseAlerts`. Add a tiny local helper `asList(x)`: array stays, a plain
  object becomes `[x]`, anything else becomes `[]`; drop entries that are not
  objects. In the train parser, skip any entry whose `minutes` would be `NaN`
  (bad `arrT`). In the bus parser, an unparseable `prdctdn` that is not `DUE`
  keeps today's result (0).
- In: new cases in `server/transit-service.test.js` (existing file; use
  `parseBusPredictions` / `parseTrainArrivals` / `parseAlerts` directly with
  hand-built objects and a fixed `nowMs`; no network, no keys).
- Out: HTTP fetching, key handling, the cache chain, treating CTA error
  payloads as failures (decision for the owner), fixtures, the screen layout.

## Behavior to test

| input | wanted |
| :- | :- |
| `{ 'bustime-response': { prd: <one object> } }` | that arrival appears for its stop |
| `prd: null`, `prd: 'x'`, `prd: [null, {...}]` | no throw; only the valid object is used |
| `{ ctatt: { eta: <one object> } }` | arrival appears |
| `eta: [{ rt: 'Red', stpId: '30256', arrT: 'garbage' }, <good one>]` | only the good one; no `NaN` anywhere (assert `Number.isFinite`) |
| `raw` is `null`, `{}`, a string | every stop and line still present with `arrivals: []` |
| `Alert: null` or `[null]` | `[]` |
| existing fixture-based tests | unchanged results |

## Done when

`cd server && npm test` passes, the Python unittest run passes, and output for
the existing fixtures is identical to before.
