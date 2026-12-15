# DRAFT: ESLint for server/ (not ready, needs one decision)

**Question for Brendan:** OK to add `eslint`, `@eslint/js` and `globals` as
`devDependencies` in `server/package.json` (plus a new `npm run lint` step in
CI)? The night agent has no network and none of them are in `package.json`,
`package-lock.json` (no `eslint` entry) or `node_modules`, so it cannot install
them. Someone with network must run `cd server && npm install -D eslint @eslint/js globals`
first. If no: the fallback is a `node --check` loop over `server/*.js` in the
`test` script, which needs no dependencies but catches syntax errors only.

## Goal (once the dependencies are installed and the lockfile is committed)

- `server/eslint.config.js`: flat config, CommonJS, `@eslint/js` recommended,
  `globals.node`, `sourceType: 'commonjs'`, ecmaVersion 2022. Only
  `server/*.js` and `server/layouts` are linted; ignore `node_modules`,
  `fixtures`, `pokemon-data.json`.
- `"lint": "eslint ."` in `server/package.json`; add a "Lint" step to
  `.github/workflows/ci.yml` after "Install dependencies".
- First run will report existing problems (unused vars, empty catch blocks).
  Fix only real problems (undefined variables, unreachable code, dupes).
  For style-only rules that fire on existing code, set them to `off` or `warn`
  in the config instead of rewriting files: no behavior or output change.
- No Prettier in this spec.

## Done when

`cd server && npm run lint && npm test` pass and the Python unittest run
passes. Do not change any file under `Specs/done/`.
