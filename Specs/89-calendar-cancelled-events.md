# 89: Cancelled events leave the calendar

Single. Needs nothing.

## True today (reproduced 2026-12-28)

`server/calendar-service.js` never reads `STATUS`. A feed with a
`STATUS:CANCELLED` event shows it, and so does one cancelled day of a repeating
event (a `RECURRENCE-ID` override with `STATUS:CANCELLED`), timed or all-day.

## Scope

- In: `expandRecurring` and `expandAllDayRepeat` give each instance the status
  of `inst.event` (the override when there is one, else the master; node-ical's
  `expandRecurringEvent` returns it). `mapEvents` leaves out events whose
  status is `CANCELLED` (any case), without counting them as skipped or warning.
- The stored event shape does not change. An old cache file may show a
  cancelled event until the next fetch (15 minutes).
- Out: `TENTATIVE`, declined invitations, `EXDATE` (already works).

## Behavior to test (`ical.sync.parseICS`, fixed `now`)

| feed | wanted |
| :- | :- |
| single event, `CANCELLED` | not listed, no warning |
| daily x3, 2nd day overridden as `CANCELLED` (timed) | days 1 and 3 |
| the same, all-day | days 1 and 3 |
| repeating master `CANCELLED` | nothing |
| `CONFIRMED`, `TENTATIVE`, no status | listed |

## Done when

`cd server && npm test` and `npm run lint` pass, also the calendar test with
`TZ=UTC`. Move this file to `Specs/done/`.
