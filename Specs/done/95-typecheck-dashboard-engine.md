# 95: type-check dashboard-engine.js

Needs 94.

## Goal

`server/dashboard-engine.js` is the last server file left out of the type check (`// @ts-nocheck` on line 2). It had 104 errors on
2026-12-28. Nearly all have one cause: the base widget's options are typed from the defaults in its
constructor, so each widget's own options (`weatherData`, `titleSize`, `showNumber`, `deviceStats`, ...)
"do not exist".

## In scope

1. Describe the shared options once in a `@typedef`, and each widget's own options where the widget is
   defined. Fix the cause, not 104 separate lines.
2. Remove the `// @ts-nocheck` line from `dashboard-engine.js`.

## Rules

Same as spec 94, and now no `@ts-nocheck` anywhere. Types and comments only: no drawing, layout or default value may change. If one `any` for
the options is the only way that does not touch running code, stop and leave a note in `NIGHT_TODOS.md`.

## Done when

`npm run typecheck`, `npm run lint` and `npm test` pass in `server/`, and `git diff` shows no changed
runtime line in `dashboard-engine.js`, or the commit message explains each one.
