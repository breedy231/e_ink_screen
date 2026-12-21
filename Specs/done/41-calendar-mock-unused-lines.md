# 41: Calendar: delete two unused lines in the mock data

## Problem

`server/calendar-service.js` `getMockCalendarData()` lines 66-67:

```js
const now = new Date();
const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
```

Spec 34 removed the only use of these. Nothing else in the function reads
`now` or `today` (the body only uses `Date.now()` for `_timestamp`), so the
linter reports unused variables.

## Scope

In:
- `server/calendar-service.js`: delete those two lines and nothing else. First
  re-read the function and confirm neither name is used below them; if one is
  used, stop and leave the file as it is, and say so in the commit message.
- `NIGHT_TODOS.md`: delete the two bullets about `calendar-service.js:67` and
  `calendar-service.js:68` (both are about these same lines).

Out of scope: any other lint warning, changing the mock events.

## Done when

`cd server && node calendar-service.test.js` passes, `npm test` passes. If
`npx eslint server/calendar-service.js` runs on the night machine, it reports
no unused-variable warning for these lines (if eslint cannot run, say so; do
not install anything). Move this file to `Specs/done/`.
