# 85: The optimizer tests stop failing when something else writes to `temp/`

Single. Needs nothing. Run before the other new specs: this flake can fail any
night's check. Closes the `NIGHT_TODOS.md` line about `generate.test.js`
"no temp files left".

## True today (read; seen on the night of 2026-12-28)

`optimizeForEink` in `server/generate.js` always writes to the repo's
`temp/`. `generate.test.js` compares that shared folder before and after each
case, so a second test run at the same time makes it fail.

## Scope

- In: `optimizeForEink` takes `options.tempDir` (default: `../temp` as today),
  created if missing. A folder that cannot be created resolves with the
  original buffer and `onResult({ ok: false, ... })`, never a rejection.
- In: `generate.test.js` passes its own `fs.mkdtempSync` folder in every
  `optimizeForEink` call, checks that folder for leftovers, and removes it.
- Out: file names, the server's call, the timeout logic.

## Behavior to test (fails today)

- With a `tempDir`, a fake optimizer that records its arguments gets input and
  output paths inside it.
- A stray `dashboard_x.png` put in `../temp` during a case does not fail the
  leftover check (remove the stray file afterwards).
- `tempDir` under a path that is a file: original buffer, one `onResult`.

## Done when

`cd server && npm test` and `npm run lint` pass, the `NIGHT_TODOS.md` line is
gone. Move this file to `Specs/done/`.
