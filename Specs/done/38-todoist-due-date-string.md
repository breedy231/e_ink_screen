# 38: Todoist: a non-string `due.date` must not reject the whole payload

## Problem

`server/todoist-service.js` `parseTasks` (~line 162):
`const dueDate = t.due && t.due.date ? t.due.date.slice(0, 10) : null;`.
If `due.date` is a truthy non-string (number, object), `.slice` throws, so the
whole payload is rejected and the dashboard falls back to cache or fixture
instead of showing the other tasks. `formatDueTime` is already safe.

## Scope

In:
- `server/todoist-service.js` `parseTasks`: use the date only when
  `typeof t.due.date === 'string'`; otherwise `dueDate = null` (not overdue,
  no time). Valid payloads must give identical output.
- `server/todoist-service.test.js` (existing, in `npm test`): add cases with a
  fixed `now` and the existing way the file builds raw payloads:
  1. a task with `due: { date: 20261201 }` (number) and a second normal task:
     no throw, both tasks present, the bad one has `time: null` and
     `isOverdue: false`.
  2. `due: { date: { x: 1 } }`: same.
  3. `due: null` and `due: {}`: same (guards the existing behaviour).
- `NIGHT_TODOS.md`: delete the `due.date` bullet (`parseTasks ... .slice`).

Out of scope: filtering, work-hours logic, the 200-without-`results` problem
(see `draft-bad-200-body-keeps-cache.md`), log wording.

## Done when

`cd server && node todoist-service.test.js` passes (also `TZ=UTC`), `npm test`
passes. Move this file to `Specs/done/`.
