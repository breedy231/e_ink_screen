# 52: Set engines.node to >=20.19.0

## Goal

Brendan's decision (2026-12-20): set `engines.node` in `server/package.json`
to `>=20.19.0`. The Pi runs Node v22.15.0 (checked 2026-12-20), so the Pi's
`npm install` will not warn. It matches ESLint 10, which needs Node 20.19+.
Today the field says `>=14.0.0`.

## Scope

- In: `server/package.json` `engines.node` only. Change the value; touch
  nothing else in the file (read it first, edit in place).
- In: `server/package-lock.json`: the root package entry (`packages[""]`)
  mirrors `engines`. If it has an `engines` block, update it the same way by
  running `cd server && npm install --package-lock-only` (npm 10), and check
  with `git diff` that only the engines line changed. If npm changes anything
  else, revert the lockfile change and edit that one line by hand.
- Out: CI Node version (already 20; leave it), any other file, any code.

## Done when

`cd server && npm test` passes and `git diff --stat` shows only
`server/package.json` (and the one lockfile line if it exists).
Remove the `engines` line from `NIGHT_TODOS.md`.
