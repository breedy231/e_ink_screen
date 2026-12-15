# 29: Reject odd layout names, and test the layout loader

## Problem

`server/local-dashboard-server.js` `resolveLayout()` returns `?layout=` as-is,
and `server/generate.js` `loadLayout(name)` does
`path.join(LAYOUTS_DIR, name + '.json')` with no check. A name like
`../package` resolves to `server/package.json`, which parses, so the render
runs with no `components` and draws a blank screen instead of an error.
`getAvailableLayouts`, `loadLayout`, `getLayoutDataNeeds` and
`enrichLayoutWithData` (dashboard-engine.js) have no direct tests.

## Scope

- In: `server/generate.js` `loadLayout`: throw
  `new Error('Invalid layout name: ...')` unless the name matches
  `/^[A-Za-z0-9_-]+$/`. All 11 existing names in `server/layouts/` match
  (check this with a test, do not rename anything). Keep the existing
  "Layout file not found" and "Failed to parse" errors for valid names.
- In: new `server/generate.test.js`, appended to the `test` script in
  `server/package.json` (append, do not reorder). Plain node script with a
  `check` helper. Do not call `generateDashboard`, `engine.render` or anything
  that draws; these tests are about data and file handling only.
- Out: layout JSON contents, the HTTP error response format, canvas output.

## Behavior to test

| case | wanted |
| :- | :- |
| `getAvailableLayouts()` | includes `wild-swiss`, `trmnl`, `night`; every returned name passes the new name check |
| `loadLayout('wild-swiss')` | object with a non-empty `components` array |
| every layout from `getAvailableLayouts()` loads and every component `type` exists in `COMPONENT_REGISTRY` | true |
| `loadLayout('../package')`, `('a/b')`, `('')`, `('x.json')`, `('..')` | throws "Invalid layout name", never reads outside `layouts/` |
| `loadLayout('does-not-exist')` | throws "Layout file not found" |
| `getLayoutDataNeeds({})` and `({ components: [{ type: 'nope' }] })` | empty Set, no throw |
| `getLayoutDataNeeds` for the `weather` layout | contains `weather` |
| `enrichLayoutWithData(layout, { weather: null })` | does not mutate the input layout; injects nothing for `null`/`undefined` data; injects a given value under the component's `DATA_CONFIG_KEYS` key |

## Done when

`cd server && npm test` passes (also under `TZ=UTC`) and the Python unittest run
passes. A valid layout name behaves exactly as before.
