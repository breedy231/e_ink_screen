# 99: never show made-up calendar events, and never show a failure as a free day

## Goal

When the calendar fetch fails and there is no usable cache, `getCalendarData` in `server/calendar-service.js` returns
`getMockCalendarData()`: invented appointments drawn as if they were real. `getCalendarForApi` in
`server/local-dashboard-server.js` also swaps in the invented events when no `CALENDAR_URL` is set, and that is what the
BYOS calendar tile reads. Decided: never show sample data.

Empty lists alone are not enough. The BYOS calendar recipes print `Nothing scheduled.` for an empty list, and the native
layouts print `No events` or an empty column. Both say the day is free. The recipes on BYOS are not deployed by the merge,
so the server's reply must make the **unmodified** recipes say the calendar is unavailable.

## Scope

- `getCalendarData`: the last fallback returns the shape of `getEmptyCalendarData()` with `source: 'unavailable'` and
  `_source: 'unavailable'`. `formatForDashboard` must hand it on with `source: 'unavailable'`. The unconfigured result is
  unchanged. Cached data, fresh or expired, is still used before this fallback.
- `getCalendarForApi`: remove the unconfigured-to-mock substitution and its comment. Format whatever `getCalendarData`
  returned. Then, when the formatted `source` is `unavailable` or `unconfigured`, set both `today` and `tomorrow` to one
  entry `{ time: '', name: 'Calendar unavailable', allDay: false }` and `upcoming` to `[]`. Every recipe size prints
  `time` and `name` of these entries. This entry is added **only** here: the service and the native layouts never see it
  (it must not become an event on the night screen).
- `buildNightModel` (`server/night-screen.js`): add `calendarUnavailable: true` when `calendar.source` is `'unavailable'`,
  else `false`. `NightComponent.render` in `server/dashboard-engine.js`: in that case write `Calendar unavailable` where it
  writes `Nothing on the calendar` today.
- `CalendarComponent.render` (`server/dashboard-engine.js`): when `calendarData.source` is `'unavailable'`, write
  `Calendar unavailable` and return, as it already does for no data.
- `SwissPosterComponent.render` (same file; this is the default `wild-swiss` layout, drawn when no TRMNL screen is
  available): when `calendarData.source` is `'unavailable'`, write `Calendar unavailable` in place of the TODAY and
  TOMORROW columns. The quote and status below still follow.
- `mockData: true` keeps returning the sample events (previews and tests).
- Out: the BYOS recipes, weather, Todoist.

## Tests

- `calendar-service.test.js`: failed fetch with no cache, with a `{}` cache and with a torn cache file gives empty
  `today`, `tomorrow`, `upcoming` and `source` `unavailable` (the tests that pin `mock` today are updated; drop the
  comment that points at the old draft). A failed fetch with a good old cache still serves the cache. `mockData` still gives
  `mock`.
- `local-dashboard-server.test.js`: `/api/calendar` with no `CALENDAR_URL`, and with a failing fetch and no cache, has
  the single `Calendar unavailable` entry in `today` and in `tomorrow`, empty `upcoming`, and `source` `unconfigured` or
  `unavailable` (fails today). A working, empty calendar has empty lists and no such entry. Update the assertion that
  expects `mock` after a fetch failure.
- `night-screen.test.js`: `calendarUnavailable` true for an unavailable calendar, false for an empty working one and for
  no calendar argument.
- Same file or `generate.test.js`: render `CalendarComponent` and `SwissPosterComponent` with a stub context that records
  `fillText` (see the stub in `trmnl-service.test.js`): an unavailable calendar writes `Calendar unavailable` and no
  `No events`.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
