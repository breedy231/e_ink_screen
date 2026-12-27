# 77: A fingerprint of the server code

Project D, step 1. Needs nothing.

## Goal

The Pi has no git checkout, so nothing says which code it runs. From 23 to 26
December it ran old code while merges looked fine. A fingerprint of the files
lets the Mac and the Pi be compared. It needs no change to the deploy script.

## True today (read)

`/health` has a fixed `version: '2.0.0'`. `deploy-to-pi.sh` rsyncs `server/`
except `node_modules`, `node_modules.prev`, `cache` and `*.log`.

## Scope

- In: new `server/code-id.js`, new `server/code-id.test.js` (add to `test` and
  `test:nodeps`, before `test-script.test.js`).
- `computeCodeId(dir = __dirname)` returns `{ id, files }`: `id` is the first
  12 hex characters of a SHA-256, `files` the number of files hashed.
- Hashed: top-level `*.js` (not `*.test.js`, not `eslint.config.js`),
  top-level `*.py` (not `test_*`), top-level `*.json`, and every file under
  `layouts/` and `fixtures/`, at any depth. Regular files only.
- Skip, at every level, names that start with a dot and what the deploy does
  not copy: `node_modules`, `node_modules.prev`, `cache`, `*.log`. Otherwise
  the Mac and the Pi never match.
- Feed the hash, for each file in sorted relative-path order (`/`
  separators, plain code-point sort, no `localeCompare`): path, a zero byte,
  content length, a zero byte, content.
- A file or folder that cannot be read (also a missing `layouts/` or
  `fixtures/`) gives `{ id: null, files: 0 }`. Never
  throws.
- Run as a script (`node code-id.js`), it prints the id.
- Out: `/health` (spec 78), git commit names, hashing `node_modules`.

## Behavior to test (temp folders, each with `layouts/` and `fixtures/`)

| case | wanted |
| :- | :- |
| same files in two folders | same id |
| one byte changed in a `.js`, a layout, or a fixture | new id |
| a file renamed | new id |
| added: `a.test.js`, `test_a.py`, `.env`, `x.log`, `node_modules/y.js`, `cache/z.json`, `fixtures/x.log`, `fixtures/.DS_Store`, `fixtures/cache/z.json` | same id |
| folder that does not exist | `{ id: null, files: 0 }` |
| the real folder | 12 hex characters, `files` above 20 |

## Done when

`cd server && npm test`, `npm run test:nodeps` and `npm run lint` pass. Move
this file to `Specs/done/`.
