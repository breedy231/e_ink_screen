# 86: Timed tasks show in clock order

Project F, step 1. Needs nothing.

## True today (reproduced 2026-12-28)

`parseTasks` in `server/todoist-service.js` sorts by the display text
("9:00 AM"). Same priority, due 09:00, 10:00, 13:00 and no time, comes out as
`1:00 PM, 10:00 AM, 9:00 AM, (none)`. The tile shows only the first 6, so the
morning task can drop off.

## Scope

- In: the last sort key in `parseTasks` becomes the 24-hour clock time taken
  from `due.date` ("09:00"), tasks without a time last.
- Out: the overdue-then-priority order, `formatDueTime`, the shape of
  `/api/todoist` (the sort key is not returned).

## Behavior to test (`todoist-service.test.js`, fixed `now`, non-work hours)

| input | order |
| :- | :- |
| 13:00, 10:00, 09:00, date only | 09:00, 10:00, 13:00, date only |
| 12:00, 00:30, 11:59 | 00:30, 11:59, 12:00 |
| P1 at 17:00, P2 at 08:00 | P1 first |
| 13 tasks, the earliest one listed last | it is in the 12 returned |

Each returned task has the same keys as today.

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
