# 31: Todoist: a bad payload must not poison the cache

## Problem

`server/todoist-service.js`:

- `fetchTasksAndProjects()` returns `(tasksResp && tasksResp.results) || []`.
  If `results` is truthy but not an array (an error object, a string), it
  passes through, and `parseTasks` throws on `.map`.
- `getTodoistData()` calls `saveCachedData(raw)` BEFORE `parseTasks(raw)`. If
  parsing throws, the bad payload is already on disk. The catch then reads
  `loadCachedData()` (now the bad payload) and calls `parseTasks` again OUTSIDE
  any try, so the request fails with HTTP 500 and every later request fails
  the same way until the cache file is deleted. The fixture fallback is never
  reached.
- `parseTasks` throws on a `null` entry in `tasks`/`projects`.
- `formatDueTime('2026-09-14T')` returns `12:undefined AM`.

## Scope

- In: `server/todoist-service.js` only, plus tests in
  `server/todoist-service.test.js` (existing file).
  1. `fetchTasksAndProjects`: use `Array.isArray(...) ? ... : []` for both.
  2. `getTodoistData`: parse first, save the raw payload to the cache only
     after `parseTasks` succeeds. Wrap the parse in the cache and
     expired-cache branches too: if a cached payload fails to parse, treat it
     as absent and continue down the chain to the fixture.
  3. `parseTasks`: skip entries that are not objects; skip projects without an
     `id`.
  4. `formatDueTime`: return `null` unless the time part matches
     `/^\d{2}:\d{2}/`.
- Out: filtering rules, work-hours logic, sort order, the HTTP client, the
  fixture file, what is shown for valid data.

## Behavior to test (temp cache dir from `os.tmpdir()`, stub `fetchTasksAndProjects` on the instance, fixed `now`)

| case | wanted |
| :- | :- |
| API returns `{ tasks: {}, projects: [] }` (object, not array), no cache | fixture result, `source: 'fixture'`, no throw, no cache file written with the bad data |
| good cache exists, API returns bad shape | `source: 'expired-cache'` or `cache` with the good data |
| cache file holds a bad shape (hand-written), API rejects | falls to fixture, no throw |
| `parseTasks({ tasks: [null, {content:'a'}], projects: [null] })` | one task, no throw |
| `formatDueTime('2026-09-14T')`, `('2026-09-14T9')`, `('2026-09-14T22:30:00')`, `(null)` | `null`, `null`, `10:30 PM`, `null` |

## Done when

`cd server && npm test` passes (also `TZ=UTC node todoist-service.test.js`),
Python unittest run passes. Valid payloads give exactly the same output.
