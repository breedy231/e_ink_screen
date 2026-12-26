# 74: Fail when a test file is not in `npm test`

## Goal

`npm test` is a hand-written chain of 26 commands. A new `*.test.js` that is
not added there is never run by CI or by the night check, and nobody notices.
Specs 59-69 add four test files.

## True today (checked 2026-12-23)

All 26 files are listed. Nothing enforces it; `NIGHT_SHIFT.md` only asks.

## Scope

- In: new `server/test-script.test.js`, added to `test` and `test:nodeps`,
  in the style of `env-example.test.js`. It reads `package.json` and the
  folder:
  - every `server/*.test.js` appears in `scripts.test` as `node <file>`,
    exactly once;
  - every file named in `scripts.test` and `scripts.test:nodeps` exists;
  - everything in `test:nodeps` is also in `test`;
  - the commands are joined only by `&&` (a `;` or `||` would hide a failure).
- Put the logic in a function `problems(files, scripts)` in the test file that
  returns a list of messages, so it can be tested with made-up input.
- Out: a test framework, a runner script, reordering, changing CI.

## Behavior to test

Made-up input: a missing file, a file listed twice, a listed file that does
not exist, one in `test:nodeps` only, a `;` join, and `foo.test.js` when only
`xfoo.test.js` is listed (no substring match). Each gives one message naming
the file. The real folder gives none.

To prove it, add an empty `zz.test.js`, see the failure, delete it.

## Done when

`cd server && npm test`, `npm run test:nodeps` and `npm run lint` pass.
