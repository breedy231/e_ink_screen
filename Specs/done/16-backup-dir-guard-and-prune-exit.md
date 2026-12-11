# 16: BYOS backup: refuse a bad backup folder, and report a prune failure without losing the backup

## Status of the prerequisite

The "alert when Docker is down" change is already on `main` (f0d50bd, "backup-byos-db: alert on failed runs"). The
script runs the backup in a subshell, maps failures to exit codes, alerts
through `job-alert.sh`, and `server/backup-byos-db.test.js` drives it with a
fake `docker` (already in the `test` script). Build on that. Line numbers in
the old note are out of date: `DEST_DIR=` is now near line 36 and the
`prune-backups.py` call is the last line of `run_backup()` (near line 95).

## Goal

1. `DEST_DIR="${BYOS_BACKUP_DIR:-$HOME/byos-backups}"` handles unset and empty
   but passes a whitespace-only value or `.` through, so `mkdir -p` makes a
   stray folder in the current directory (or one named with spaces), and then
   `prune-backups.py` refuses it (exit 2, spec 06).
2. When the snapshot was written and promoted but `prune-backups.py` fails,
   the run ends with the pruner's own code (1 or 2). Exit 2 is also
   "integrity check failed", so the alert reads as if there were no backup.
   Old backups that never get pruned would slowly fill this Mac's disk, so the
   failure must still be reported, but as its own thing.

## Decision (Brendan, 2026-12-10) and one correction

- Snapshot saved but prune failed: keep the snapshot, print a clear warning,
  exit with a code of its own so the existing alert path reports it.
- Brendan said code 3. **3 is taken**: this script already exits 3 for "snapshot
  has no devices" (`.suspect`). Use **5** instead (4 is "container not
  running"). If Brendan wants a different number, change `EXIT_PRUNE_FAILED`
  and the header comment only.

## Scope

In:
- `scripts/backup-byos-db.sh` (POSIX-friendly bash like the rest of it):
  - Resolve the folder: take `${BYOS_BACKUP_DIR-}`, trim leading and trailing
    whitespace; if the result is empty, `.`, or `./`, use `$HOME/byos-backups`;
    else use the trimmed value. Do this before anything uses `DEST_DIR`
    (`STATE_FILE` defaults from it). No folder is created for the rejected
    values.
  - New constant `EXIT_PRUNE_FAILED=5`. Replace the final bare
    `python3 .../prune-backups.py "$DEST_DIR"` with a call that cannot trip
    `set -e`; on non-zero print
    `[backup-byos] snapshot saved, but pruning old backups failed (prune-backups.py exit N) - old backups are not being removed`
    to stderr and `exit "$EXIT_PRUNE_FAILED"`. Everything after "wrote ..." is
    already safe on disk at that point.
  - Update the header comment's exit-code list: 5 = snapshot kept, prune failed.
  - Leave the alert latch logic as is: code 5 is a different code from 4, it
    alerts on the first failed run and re-alerts on the normal 24 hour rule.
- `server/backup-byos-db.test.js`: new rows in the existing style (sandbox,
  fake `docker`, alert stub). To force a prune failure put a fake `python3`
  that exits with `$FAKE_PRUNE_RC` first on the sandbox `PATH` (the script
  calls only `python3` for pruning). Never touch the real `~/byos-backups`:
  for the default-folder rows set `HOME` to a fresh temp dir and
  `BYOS_BACKUP_DIR` as below, then assert on `<HOME>/byos-backups`. The
  sandbox's `spawnSync` call currently sets no `cwd`, so the OLD code would
  write a backup and `.alert-state` into the folder the test runs from for the
  `.` and `./` rows. Require `cwd: <a fresh empty sandbox dir>` for those rows
  and assert that folder is still empty afterwards (this is what makes them
  fail before the change and keeps stray files out of the repo).
  Already wired in `server/package.json`; do not add a second entry.
- Delete the `NIGHT_TODOS.md` line that starts `- scripts/backup-byos-db.sh:23`.

Out:
- `scripts/prune-backups.py` (specs 06 and 10), `scripts/install-byos-backup.sh`,
  the Docker-down logic that is already on main, the `--max-age-hours`
  wiring (spec 10 leaves the shell wiring for a daytime session; keep this
  change from touching that call site beyond the prune call above), anything
  on the Pi (this job runs on the Mac, not the Pi). Never run the real script against Docker.

## Behavior

| `BYOS_BACKUP_DIR` / prune result | wanted |
| :- | :- |
| unset | `$HOME/byos-backups` (unchanged) |
| empty or `"   "` | `$HOME/byos-backups`; no stray folder in the current directory |
| `.` or `./` | `$HOME/byos-backups`; nothing written to the current directory |
| a real path | that path (unchanged) |
| snapshot written, prune exits 0 | exit 0 (unchanged) |
| snapshot written, prune exits 1 | snapshot file kept, warning on stderr, exit 5, alert sent |
| snapshot written, prune exits 2 | same as above (not confused with the integrity exit 2) |

## Done when

- The blank, whitespace, `.`, and both prune-failure rows fail before the
  change and pass after.
- `cd server && npm test` passes, including the new rows; `sh -n` is not
  usable on a bash script, so run `bash -n scripts/backup-byos-db.sh`.
- Move this file to `Specs/done/`.
