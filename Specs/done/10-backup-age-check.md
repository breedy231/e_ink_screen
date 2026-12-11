# Backup age check: say so when the newest BYOS backup is too old

## Problem

`scripts/backup-byos-db.sh` exits 0 with one stderr line when the BYOS
container is not running, and nothing checks how old the newest backup is.
If Docker stays down (or the launchd job dies), backups stop and nobody is
told. This is the same failure the install script's own comment describes
for fitlocal.

## What to build

A `--max-age-hours N` check in `scripts/prune-backups.py` (stdlib, testable
offline with spec 02's approach): exit non-zero and print a clear line when
the newest `byos-*.sqlite` is older than N hours. `backup-byos-db.sh` would
call it on both paths and pass a failure to
`~/Projects/home-ai/scripts/job-alert.sh` when that exists.

## Decisions (Brendan, 2026-12-10)

1. Threshold: 6 hours.
2. Alerts go through home-ai's `job-alert.sh`, as rss-digest's `run.sh` does.
3. The night agent does only the Python half. The shell wiring is done by day.

## Scope

- In: `scripts/prune-backups.py --max-age-hours N [dir]`. When the newest `byos-*.sqlite` (by the
  timestamp in its filename) is older than N hours, or there is no backup at all, print one clear
  line to stderr and exit 3. Otherwise behave exactly as today. Without the flag nothing changes.
  Document exit code 3 in the module docstring. Tests in the existing style from spec 02: fresh
  backup, stale backup, empty directory, missing directory, bad N (not a positive number: exit 2
  with a usage line), and that pruning still runs before the age verdict.
- Out: `scripts/backup-byos-db.sh`, launchd, Docker, `job-alert.sh`. Do not edit the shell script;
  add a line to `NIGHT_TODOS.md` (or the report) saying the shell wiring with
  `--max-age-hours 6` is left for a daytime session.

## Done when

The new tests pass under the repo's checks and the no-flag behavior is unchanged.
