# Draft: what the calendar tile shows when it cannot load and nothing is cached

## The question

When the calendar feed fails and there is no cache file at all (first boot, or
after the cache is deleted), `getCalendarData` in
`server/calendar-service.js` falls back to `getMockCalendarData()`: made-up
events ("Piano tuning - Marriot", "Dinner with Sarah", "Emmy move-in day") are
drawn on the real screen as if they were real. The "no CALENDAR_URL set" case
already shows an empty calendar for this reason (its comment says "better a
blank section than fake mock events on a real display"). The 2026-09 review
lists this "mock-vs-empty policy" as an open point.

Which should the failure case show?

## Options

1. Keep the sample events (today's behavior; matches the "fixture" step in the
   fallback chain of the other services).
2. Show an empty calendar, same as the unconfigured case. A short "Calendar
   unavailable" line could be added later, but that touches the layout and
   needs a look at a real render, so it would be a separate step.

## Recommendation

Option 2. Fake events on a wall display look like real appointments; an empty
section is honest. It is a ~5-line change plus tests once decided.
