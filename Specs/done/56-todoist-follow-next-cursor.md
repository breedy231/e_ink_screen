# 56: Todoist: follow next_cursor so a long list is not cut at 100

## Goal

`fetchTasksAndProjects` in `server/todoist-service.js` asks for
`/tasks/filter?...&limit=100` and `/projects?limit=200` and ignores
`next_cursor`. With more than 100 overdue-or-today tasks, the rest are
silently missing. That matters because `parseTasks` filters work vs personal
AFTER the fetch and shows counts (`overdue`, `today`, `total`): a long overdue
backlog can fill the 100 with the wrong context and show wrong counts. Raised
by the 2026-12-21 night review of spec 47 (not yet in `NIGHT_TODOS.md`).

Todoist's unified v1 API wraps lists as `{ results, next_cursor }`; pass the
cursor back as `&cursor=<value>` (URL-encoded). `next_cursor` is `null` on the
last page.

## Scope

- In: `server/todoist-service.js`. Add `async fetchAllPages(basePath, endpoint)` that
  calls `this.httpGetJson(basePath)`, then while the reply has a non-empty
  string `next_cursor` and fewer than `MAX_PAGES` (new constant, 5) pages were
  read, calls `this.httpGetJson(`${basePath}&cursor=${encodeURIComponent(c)}`)`.
  It returns the concatenated `results` arrays. Each page goes through the
  existing `requireResults` check, so a bad page throws and the whole fetch
  fails over to the cache (a half list must never be cached).
  - Hit the page cap with a cursor still present: keep what was read and
    `console.warn` once (no secret in the message).
  - Use it for both endpoints in `fetchTasksAndProjects`. The base paths
    already carry `?`, so `&cursor=` is correct. Keep `limit=100` / `limit=200`.
- Out: the parser, caching, filters, `MAX_TASKS`, the screen.

## Behavior to test (new cases in `server/todoist-service.test.js`)

Stub `svc.httpGetJson(urlPath)` with a function that records the paths and
serves pages by cursor. Temp cache dir.

| case | wanted |
| :- | :- |
| one page, `next_cursor: null` | one call, results unchanged (existing tests still pass) |
| three pages (`next_cursor: 'a'`, then `'b encoded/+'`, then `null`) | three calls per endpoint as needed; second path ends `&cursor=a`, third `&cursor=b%20encoded%2F%2B`; results are all pages joined in order |
| endless cursors | stops at 5 pages for that endpoint, returns 5 pages of results, one warning |
| page 2 returns `{ error: 'x' }` | the fetch throws; `getTodoistData()` serves the old cache and the cache file is unchanged |
| a task list of 150 items over two pages | `parseTasks` counts reflect all 150 (counts.total, with the work filter off or on a personal-context `now`) |

The multi-page rows must fail before the change.

## Done when

`cd server && npm test` passes, and `TZ=UTC node todoist-service.test.js`
passes.
