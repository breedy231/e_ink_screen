# Four service tests hardcode /tmp, so `npm test` cannot finish in the night sandbox

## Problem

Four test files make their temp cache folder with a literal `/tmp` prefix
instead of `os.tmpdir()`. In the night sandbox `/tmp` is not writable, so they
crash (EPERM) and the full `npm test` never reaches the files after them.
Checked on `origin/main`; these are the only hardcoded `/tmp` uses in
`server/*.test.js`, `server/test_*.py`, `scripts/` and `kindle/` that matter
(`scripts/backup-byos-db.sh:68` is a path inside the Docker container and
`kindle/fetch-dashboard.sh:274` is on the Kindle; leave both).

| file | line | today |
| :- | :- | :- |
| `server/fitness-service.test.js` | 61 | `fs.mkdtempSync('/tmp/fitness-test-')` |
| `server/rss-service.test.js` | 68 | `fs.mkdtempSync('/tmp/rss-test-')` |
| `server/horoscope-service.test.js` | 33 | `fs.mkdtempSync('/tmp/horoscope-test-')` |
| `server/todoist-service.test.js` | 78 | `fs.mkdtempSync('/tmp/todoist-test-')` |

## Scope

- In: in each file, build the prefix with `path.join(os.tmpdir(), '<same name>-')`
  and add `const os = require('os');` next to the other requires. `path` is
  already required in the horoscope and todoist files; add
  `const path = require('path');` to the fitness and rss files. Same prefixes
  as today, nothing else changes.
- In: delete the `NIGHT_TODOS.md` line that starts
  `- server/fitness-service.test.js:61`.
- Out: any other test logic, other test files (they already use
  `os.tmpdir()`), the production code, `package.json`.

## Done when

- `grep -n "'/tmp" server/*.test.js` finds nothing.
- `cd server && npm test` passes, and each of the four files passes alone
  (`node <name>.test.js`).
- Say in the commit message that the full `npm test` can now run in the night
  sandbox.
