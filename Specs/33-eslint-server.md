# 33: ESLint for `server/`

Decided by Brendan on 2026-12-15: yes, add ESLint.

## State of the repo (already done, do not redo)

`eslint` (10.x), `@eslint/js` and `globals` are already in
`server/package.json` `devDependencies` and locked in
`server/package-lock.json` (committed separately on 2026-12-15, with network).
The night-shift setup runs `npm ci` before you start, so the packages are in
`server/node_modules/`. You have no network: do NOT run `npm install` or `npm
update`, and do not edit `package-lock.json` or the `devDependencies` block. If
`server/node_modules/.bin/eslint` is missing, stop and write NEEDS INPUT; do not
try to fetch it. ESLint 10 needs Node 20.19 or newer (CI uses Node 20, which
resolves to a new enough 20.x; the Pi never runs lint).

## Goal

A lint step that catches real mistakes (undefined variables, unreachable code,
duplicate keys) in `server/*.js`, run by `npm run lint` and by CI.

## Scope

In:
1. `server/eslint.config.js` (new, CommonJS, flat config) exporting an array:
   - `{ ignores: ['node_modules/**', 'fixtures/**', 'pokemon-data.json'] }`
   - `js.configs.recommended` from `@eslint/js`
   - a block for `files: ['**/*.js']` with `languageOptions: { ecmaVersion: 2022,
     sourceType: 'commonjs', globals: { ...globals.node } }`.
   All `server/*.js` files are CommonJS today (no `import`/`export` lines), so
   `commonjs` is right. `server/layouts/` holds only JSON, so it needs no entry.
2. `server/package.json`: add `"lint": "eslint ."` to `scripts` (append after
   `test:nodeps`; do not reorder). Do NOT add lint to the `test` script.
3. `.github/workflows/ci.yml`: add a step "Lint" with `working-directory: server`
   and `run: npm run lint`, right after "Install dependencies" and before "Run
   tests".
4. First run: a trial run with this config showed 34 findings in the existing
   code and none that is a real bug: `no-unused-vars` (31),
   `no-useless-assignment` (1), `preserve-caught-error` (2). Do not rewrite
   files to satisfy them. In the config set `no-unused-vars` to `['warn', {
   args: 'none', caughtErrors: 'none' }]` (this may clear most of them) and
   set any other style-only rule that still fires on existing code to `'warn'`
   (or `'off'` if it fires and is not useful) with a one-line comment saying
   why. `npm run lint` must exit 0 (warnings are fine). Count the warnings and
   put the number in the commit message.
5. Real problems (`no-undef`, `no-unreachable`, `no-dupe-keys`,
   `no-redeclare`, `no-const-assign`, `no-self-assign` and the like) that the
   run reports: fix them with the smallest change, one line each in the commit
   message. If you find none, say so. A fix must not change behaviour or what is
   rendered; if a "problem" would need a behaviour change, set that rule to
   `warn`, list it under NEEDS INPUT, and move on.
6. Add one line to `CLAUDE.md` (where the test command is described, if there is
   one; otherwise skip this item) saying `cd server && npm run lint`.

## Out of scope

Prettier or any formatter, TypeScript, linting `kindle/*.sh` or the Python
files, any new dependency, editing tests to satisfy lint, `package-lock.json`,
changing the `test` script, anything under `Specs/done/`.

## Tests

No new test file. The checks are the commands below. Keep the `test` script's
test list as it is (append-only rule from `NIGHT_SHIFT.md` does not apply:
nothing is added to it).

## Done when

- `cd server && npm run lint` exits 0.
- `cd server && npm test` passes (and `TZ=UTC` for any file you touched, per
  `NIGHT_SHIFT.md`).
- `python3 -m unittest discover -s server -p "test_*.py"` still passes if
  Pillow is available; otherwise say it could not run.
- `git diff --stat` shows `server/eslint.config.js`, `server/package.json`
  (only the new script), `.github/workflows/ci.yml`, optionally `CLAUDE.md`,
  and only the `.js` files with a real fix from item 5.
- Move this file to `Specs/done/`.
