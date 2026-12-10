# Draft: the hourly BYOS backup is silent when it can't run

## Problem

`scripts/backup-byos-db.sh` exits 0 with one stderr line when the BYOS
container is not running, and nothing checks how old the newest backup is.
If Docker stays down (or the launchd job dies), backups stop and nobody is
told. This is the same failure the install script's own comment describes
for fitlocal.

## Sketch

A `--max-age-hours N` check in `scripts/prune-backups.py` (stdlib, testable
offline with spec 02's approach): exit non-zero and print a clear line when
the newest `byos-*.sqlite` is older than N hours. `backup-byos-db.sh` would
call it on both paths and pass a failure to
`~/Projects/home-ai/scripts/job-alert.sh` when that exists.

## Needs from Brendan

1. How old may the newest backup get before you want a message? (I suggest
   6 hours; the job is hourly but the Mac sleeps.)
2. Alert through home-ai's `job-alert.sh` (as rss-digest's `run.sh` does)?
3. The shell half can't be tested at night (Docker, launchd). OK for the
   night agent to do only the Python check, and you wire the shell by day?

## Status (2026-12-09)

Partly done by hand in branch `fix/byos-backup-alert`: a failed run
(container down, integrity, no devices, docker error) now alerts through
`job-alert.sh`, with a latch. Still open from this draft: the newest-backup
age check, which is the only thing that would catch the launchd job itself
not running.
