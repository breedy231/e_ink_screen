# 47: Todoist: a 200 reply without `results` is a failed fetch

## Goal

Brendan's decision (2026-12-20): a 200 reply whose body lacks the expected
field counts as a failed fetch, so the chain falls back to the cache and the
good cache is not overwritten. A real empty answer (`results: []`) is still
valid data ("nothing due").

Today (checked 2026-12-20): `fetchTasksAndProjects()` in
`server/todoist-service.js` turns a body like `{ error: 'x' }` into
`{ tasks: [], projects: [] }`. That parses fine, gets `source: 'api'`, is
written to the cache, and the screen shows "nothing due". (Specs 31 already
made parse-before-save and array checks; this closes the remaining gap.)

## Scope

- In: `server/todoist-service.js` `fetchTasksAndProjects()` only. If
  `tasksResp` or `projectsResp` is not an object with `Array.isArray(results)`,
  throw an `Error` naming the endpoint (`Todoist /tasks/filter returned no
  results array`). `getTodoistData()` already catches a throw and falls to
  expired cache, then fixture; do not change it.
- In: new cases in `server/todoist-service.test.js` (existing file; stub
  `httpGetJson` on the instance, temp cache dir from `os.tmpdir()`).
- Out: the HTTP client, parsing, work-hours logic, fixtures, the other
  services (specs 48 and 49).

## Behavior to test

| case | wanted |
| :- | :- |
| `httpGetJson` returns `{ results: [] }` for both | `{ tasks: [], projects: [] }`, no throw, `getTodoistData()` gives `source: 'api'` with zero tasks and writes the cache |
| tasks endpoint returns `{ error: 'x' }` (or `{}`, `null`, `[]`, a string) | `fetchTasksAndProjects()` rejects |
| projects endpoint returns a body without `results` | rejects |
| bad 200 body, good older cache file | `source: 'expired-cache'` with the good data; cache file content unchanged |
| bad 200 body, no cache | `source: 'fixture'`; no cache file written |

## Done when

`cd server && npm test` passes (also `TZ=UTC node todoist-service.test.js`).
Valid payloads give identical output. Remove the matching line about
`todoist-service.js:113` from `NIGHT_TODOS.md`.
