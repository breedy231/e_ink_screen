# 51: Calendar: show all-day repeating events on the right date

## Goal

Brendan's decision (2026-12-20): repeating events must appear, including
all-day ones (a yearly birthday, a weekly trash day) on the correct Chicago
date. Do spec 50 first; reuse its `expandRecurring` method and tests.

An all-day event is a DATE, not a moment (see the comment on `mapEvents` in
`server/calendar-service.js`, and specs 15 and 19). node-ical hands back
local midnight of the process's time zone. If a repeat is expanded as
instants, a Pi in UTC or a DST day can put the occurrence on the day before
or after.

## Scope

- In: `server/calendar-service.js` `expandRecurring` (from spec 50): extend it
  to events with `datetype === 'date'`. Same window as spec 50.
  - Work in date keys (`YYYY-MM-DD`), not instants. For each occurrence the
    library gives, read its date from the same local calendar fields that
    `mapEvents` uses (`localDateKey`), while the process zone is still the one
    node-ical used. Build each instance as a local-midnight `Date` for that
    date (`new Date(y, m, d)`), not by adding 24 hours, so that
    `mapEvents` stores the right `startDate`/`endDate`.
  - Duration: a multi-day all-day repeat keeps its length in days (end date
    minus start date); no DTEND means one day (spec 19 behavior).
  - Skip `exdate` dates, compared as date keys. Use `recurrences` overrides
    as in spec 50 (an override can move or rename the day).
  - Window test: an occurrence is in if its date range overlaps today
    through today+8 (Chicago dates); an occurrence that began before today but
    is still running today is in.
    Checked 2026-12-22: node-ical's `expandRecurringEvent` returns only
    instances that START inside `from..to`. So for these events move `from`
    back by the event's length in days, then drop instances that ended before
    today.
  - Check how the installed node-ical/rrule-temporal treats a DATE-valued
    DTSTART (floating date vs UTC midnight). If an occurrence comes back as
    UTC midnight, convert using its UTC date fields, not the local ones. The
    test cases below decide which is right: they must pass under all three
    time zones.
- Out: timed events (spec 50), `formatForDashboard`, `formatEvent`, the
  screen layout. No new dependencies.

## Behavior to test (new cases in `server/calendar-service.test.js`)

Inline fixture .ics text, parsed with `ical.sync.parseICS`.

| case | wanted |
| :- | :- |
| yearly birthday (`DTSTART;VALUE=DATE:20100305`, `RRULE:FREQ=YEARLY`), window around 2027-03-05 | one instance with `startDate: '2027-03-05'`, `endDate: '2027-03-06'`, `allDay: true` |
| weekly all-day (`FREQ=WEEKLY;BYDAY=MO`) across the spring-forward day 2027-03-14 and the fall-back day 2027-11-07 | every occurrence is a Monday date key; none shifts to Sunday or Tuesday |
| `EXDATE;VALUE=DATE:...` on one date | that date missing |
| `RECURRENCE-ID;VALUE=DATE:...` override that renames one day | one instance, renamed |
| 3-day all-day repeat (DTEND = start + 3) | each instance spans 3 dates; an instance that began before today but covers today appears under today |
| all-day repeat through `formatForDashboard` with fixed `now` | listed as "All day" under today / tomorrow, date label in `upcoming`, on the right Chicago date |
| non-repeating all-day event | unchanged |

Run under `TZ=UTC`, `TZ=America/Chicago` and `TZ=Asia/Tokyo`; all pass.

## Done when

`cd server && npm test` passes and `TZ=UTC node calendar-service.test.js`
passes. Existing calendar tests and spec 50's tests still pass. Delete the
`docs/reviews/2026-09-review.md` F2 follow-up note only if the review file has
a status list that tracks it; otherwise leave the review alone.
