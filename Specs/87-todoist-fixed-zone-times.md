# 87: Tasks with a fixed time zone show the Chicago time and day

Project F, step 2. Needs spec 86.

## True today (reproduced 2026-12-28)

Todoist's API gives three forms of `due.date`: `2026-12-27`,
`2026-12-27T20:00:00` (floating, local) and, for a task with a fixed time zone,
`2026-12-28T02:00:00Z` (UTC). `server/todoist-service.js` slices the text of
all three, so the last one (8 PM on the 27th in Chicago) shows `2:00 AM` and
belongs to the wrong day.

The public API v1 docs ("Due dates", read 2026-12-28) confirm it: a fixed-zone
due has `date` like `2016-12-06T13:00:00.000000Z`, "stored in UTC", plus a
`timezone` name; floating and full-day dues have no `Z` and `timezone: null`.

## Scope

- In: in `parseTasks` and `formatDueTime`, a value with a time AND a trailing
  `Z` or `+hh:mm` / `-hh:mm` offset is converted to `config.TIMEZONE` before
  the date (for `isOverdue`), the shown time and spec 86's sort key are taken.
  Use `Intl.DateTimeFormat` (hour cycle `h23`), not process-local getters.
- Update the `formatDueTime` doc comment (it says every time is naive local).
- A value with a zone that does not parse: no due date and no time.
- Out: floating and date-only values (byte-for-byte as today), the fetch, the
  cache (it holds the raw reply, so nothing to migrate).

## Behavior to test (also run with `TZ=UTC`)

| `due.date`, today = 2026-12-27 | wanted |
| :- | :- |
| `2026-12-28T02:00:00Z` | `8:00 PM`, not overdue |
| `2026-12-27T04:00:00.000000Z` | `10:00 PM`, overdue |
| `2026-07-01T14:00:00Z` | `9:00 AM` (summer time) |
| `2026-12-27T20:00:00` | `8:00 PM` |
| `2026-12-27` | no time |
| `garbageTgarbageZ` | no time, not overdue, no throw |

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
