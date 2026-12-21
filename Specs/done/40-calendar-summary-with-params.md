# 40: Calendar: an event title with iCal parameters must stay a string

## Problem

`server/calendar-service.js` `mapEvents` (line ~124): `summary: e.summary || 'Untitled'`.
node-ical returns `summary` as an object, `{ params: {...}, val: 'Dentist' }`,
when the iCal line carries parameters, for example
`SUMMARY;LANGUAGE=en-US:Dentist`. (Checked in node-ical's `ical.js` line 274,
`storeParameter`, and by parsing that line: the result is
`{"params":{"LANGUAGE":"en-US"},"val":"Dentist"}`.) Apple and Outlook
calendars write this form. The object is truthy, so it is stored as the
title. It then reaches `formatEvent` (`name: event.summary`), the `/api/calendar`
JSON, the night screen (`(e.name || '').trim()` throws on an object) and the
canvas components (`truncateText(ctx, event.name, ...)`). The result is a
thrown error or "[object Object]" instead of the title.

## Scope

In:
- `server/calendar-service.js`: add a small pure helper (module-level function
  or method) `summaryText(summary)`:
  - a string: trim it; if empty, `'Untitled'`;
  - an object with a string `val`: same rules applied to `val`;
  - anything else (undefined, null, number, object without a string `val`):
    `'Untitled'`.
  Use it in `mapEvents` for `summary`. A normal string title that has no
  leading or trailing spaces must give exactly the same output as today.
- `server/calendar-service.test.js` (existing, in `npm test`): add a test next
  to Test 14 (the `mapEvents` test), same style, using fake VEVENT objects:
  1. `summary: { params: { LANGUAGE: 'en-US' }, val: 'Dentist' }` gives `'Dentist'`.
  2. `summary: '  Lunch  '` gives `'Lunch'`.
  3. `summary: { params: {}, val: 42 }`, `summary: {}`, `summary: ''`,
     `summary: null`, no summary: all give `'Untitled'`.
  Also run one of them through `formatForDashboard` with a fixed `now` and
  `America/Chicago` and check `name` is the plain string.

Out of scope: recurring events (see `draft-calendar-recurring-events.md`), the
cache format, `formatEvent`, any other field, the unused lines in
`getMockCalendarData` (spec 41 does those).

## Done when

`cd server && node calendar-service.test.js` passes (also with `TZ=UTC`),
`npm test` passes. Move this file to `Specs/done/`.
