# 34: Clear the 4 ESLint warnings from spec 33

## Goal

`cd server && npm run lint` reports 4 warnings (spec 33 left them on purpose).
Fix each with the smallest change so lint prints zero warnings. No behaviour
change, nothing rendered differently.

## Scope

In (verify each line still matches before editing; line numbers may drift):
1. `server/calendar-service.js` `getMockCalendarData()` (~line 68): the local
   `const tomorrow = ...` is never used. Delete that line only. Keep `today`
   if it is used; if `today` becomes unused too, report it and leave it.
2. `server/dashboard-engine.js` (~line 1181, weather block): the last
   `detailY += 20;` on the Humidity line is a useless assignment (nothing
   reads `detailY` after it). Remove only that trailing `detailY += 20;`
   statement. Keep the one on the Wind line.
3. `server/generate.js` (~line 58, layout JSON parse):
   `throw new Error(\`Failed to parse layout file ${layoutName}: ${error.message}\`)`
   becomes `throw new Error(<same message>, { cause: error })`.
4. `server/pokemon-service.js` (~line 172, `E-ink optimization failed`): same
   change, add `{ cause: error }` as the second argument. Message text stays
   identical.
5. In `server/eslint.config.js`, once `npm run lint` shows 0 warnings, leave the
   rule levels as they are (`warn`); do not tighten them here.

Out of scope: any other lint rule, other files, the `engines` field (see
`draft-engines-node-version.md`), tests (no new test file needed).

## Done when

- `cd server && npm run lint` exits 0 and prints no warnings. If you cannot
  run it (missing `node_modules/.bin/eslint`), say so and still make the
  edits; do not install anything.
- `cd server && npm test` passes.
- Existing tests that match on the layout-parse or optimizer error message
  still pass unchanged (the message text must not change).
- Move this file to `Specs/done/`.
