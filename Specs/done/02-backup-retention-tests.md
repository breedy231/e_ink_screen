# 02: Tests for the backup retention script

## Goal

`scripts/prune-backups.py` deletes BYOS database backups (it runs hourly at
the end of `scripts/backup-byos-db.sh`). It is the only code in this repo
whose job is to delete data that exists nowhere else, and it has no tests.
Pin its retention rules.

## Scope

In:
- New `server/prune-backups.test.js`. It lives in `server/` (not next to the
  script) because `cd server && npm test` is the only check the harness and
  CI run. Plain node, style of `server/word-clock.test.js`, summary line,
  non-zero exit on failure.
- Append ` && node prune-backups.test.js` to the `test` script in
  `server/package.json` (not `test:nodeps`; it needs `python3`).

Out:
- No change to `scripts/prune-backups.py` or `scripts/backup-byos-db.sh`.
  Never run `backup-byos-db.sh` (it needs Docker).
- If you find wrong behavior, do not fix or pin it; add a line to
  `NIGHT_TODOS.md`. Known and not to pin: when a delete fails the script
  prints to stderr but still exits 0.

## How to test

For each case make a fresh directory with `fs.mkdtempSync(path.join(
os.tmpdir(), 'prune-'))`, create empty files, then run
`child_process.spawnSync('python3', [script, dir])` with the script path
resolved from `__dirname` (`../scripts/prune-backups.py`). Compare
`fs.readdirSync(dir)` with what you expect. Remove the directory afterwards.
The script only reads file NAMES (`byos-YYYYMMDD-HHMMSS.sqlite`), never the
clock or file times, so every case is deterministic. If `python3` is not on
the PATH, fail with a clear message; do not skip silently.

## Behavior to pin

Rules (from the script): keep the newest 24 snapshots, plus the latest
snapshot of each of the newest 14 calendar days that have one, plus the
latest snapshot of each of the newest 8 ISO weeks that have one. Delete
every other matching file.

- 24 or fewer snapshots: nothing is deleted.
- Hourly snapshots for 30 days ending 2026-11-30 23:00 (720 files):
  the survivors are exactly the union of (a) the 24 newest, (b) the
  `23:00` file of each of the last 14 days, (c) the latest file of each of
  the last 8 ISO weeks. Compute that expected set in the test from the rules,
  independently of the script, and compare as sorted arrays. Also assert the
  count.
- Gaps: with snapshots on only 3 separate days a month apart (one file
  each), all 3 survive (days and weeks count only those that have a file).
- Year boundary: daily snapshots from 2026-12-20 to 2027-01-10. ISO week 53
  of 2026 (Mon 2026-12-28 to Sun 2027-01-03) is one week: only its latest
  file can be kept by the weekly rule.
- Files that don't match the pattern are never deleted: `notes.txt`,
  `byos-20261130-230000.sqlite.corrupt`, `byos-20261130-230000.sqlite.suspect`,
  `byos-manual.sqlite`, `byos-20261340-000000.sqlite` (impossible date).
- Output: one `[prune-backups] pruned <name>` line on stdout per deleted
  file; exit code 0.
- Directory argument that does not exist: exit code 0, one line on stderr,
  nothing created.
- No argument: uses `BYOS_BACKUP_DIR` from the environment (pass `env` to
  `spawnSync`; never let a test run against the real `~/byos-backups`:
  every invocation must pass a temp dir by argument or by that variable).
- Running it twice in a row deletes nothing the second time.

## Done when

- `cd server && npm test` runs the new file and passes.
- `git diff scripts/` is empty.
