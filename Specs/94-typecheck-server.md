# 94: type-check the server code

## Goal

`server/` has 71 JavaScript files that are linted but never type-checked. Turn on TypeScript's checker for
plain JavaScript (`checkJs`), so a wrong property or argument is caught before it reaches the wall.
`typescript` and `@types/node` are already installed.

## In scope

1. `server/tsconfig.json`: `allowJs`, `checkJs`, `noEmit`, `strict: false`, `target: ES2022`,
   `module: commonjs`, `resolveJsonModule`, `skipLibCheck`, `types: ["node"]`. Include `*.js`. Exclude
   `*.test.js` and, for this spec only, `dashboard-engine.js` (spec 95).
2. Script `"typecheck": "tsc"` in `server/package.json`.
3. Fix the errors. On 2026-12-28 there were 47 outside `dashboard-engine.js`, nearly all from JSDoc that is
   too vague: `@param {object}`, an options argument with a `{}` default, or a return type without `sendId`.
   Fix them with better JSDoc (`@typedef`, `@param {{ now?: Date }} [options]`, optional properties).
4. Add `cd server && npm run typecheck` to the check list in `NIGHT_SHIFT.md`, and to `CLAUDE.md` where the
   checks are listed. CI already runs it once the script exists.

## Rules

- Comments and types only: no change in behavior. `module.exports = X; module.exports.y = ...` (TS2309 in
  three files) may be rewritten only if every existing `require` still gets the same thing.
- No `@ts-nocheck`. `@ts-expect-error` or `any` only with a reason on the same line.
- A checker error that turns out to be a real bug: fix it with a test if it is small, else write it in
  `NIGHT_TODOS.md`. Say so in the commit message.

## Out of scope

`strict: true` (about 890 errors), test files, `.ts` files, any new dependency.

## Done when

`npm run typecheck`, `npm run lint` and `npm test` pass in `server/`. A temporary wrong argument in
`bedtime-alert.js` makes `npm run typecheck` fail (try it, then undo it).
