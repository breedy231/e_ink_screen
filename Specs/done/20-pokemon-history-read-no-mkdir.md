# Pokemon history: a plain read must not create the folder

## Problem

`PokemonSelector._loadHistory()` in `server/pokemon-selector.js` (line 135)
runs `fs.mkdirSync(dir, { recursive: true })` when the history folder is
missing, before it even checks whether the history file exists. So reading
history creates `cache/` (or any `historyFile` folder a caller passes) as a
side effect. Spec 13 made the other services create folders only on first
write; this one was left alone. `_saveHistory()` (line 153) also makes the
folder, and that is right: it is a write.

Note the existing test `new PokemonSelector()` in
`server/pokemon-service.test.js` (about line 115) uses the real default
`cache/pokemon-history.json`, so today a test run can create the repo's
`cache/` folder.

## Scope

- In: `_loadHistory()`: remove the `existsSync(dir)` / `mkdirSync` block. If
  the history file does not exist, return the same default
  `{ shown: [], lastDate: null, lastPokemonId: null }` as now. A corrupt or
  unreadable file still returns the default with the same warning.
- In: tests in `server/pokemon-service.test.js` (append after the last
  test; keep its `check`/assert style). Use a fresh folder under
  `os.tmpdir()` and a `historyFile` inside a sub-folder that does not exist.
- Out: `_saveHistory()` (keeps creating the folder), selection logic, the
  history format, `pokemon-service.js`.

## Behavior

| case | wanted |
| :- | :- |
| `historyFile` in a folder that does not exist, call `_loadHistory()` | returns the default object; the folder still does not exist |
| file exists with valid JSON | returned as before |
| file contains `not json` | default object, warning, no throw |
| `_saveHistory(h)` then `_loadHistory()` | creates the folder on save; round-trips `h` |

## Done when

- The first row fails before the change and passes after.
- `cd server && npm test` passes.
