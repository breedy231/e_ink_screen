# BYOS backup: alert when backups have stopped for 6 hours

## Problem

Spec 10 added `prune-backups.py --max-age-hours N` (exit 3 when the newest
`byos-*.sqlite` is older than N hours, or there is none) and left the shell
wiring for later. `scripts/backup-byos-db.sh` does not call it. Today a Mac
that is off, or Docker that stays down, produces exit 4 ("container not
running") and the alert fires on the second failed run in a row. That
covers "Docker is down", but nothing tells Brendan how old the newest backup
is. Decided on 2026-12-10: threshold 6 hours, alerts through `job-alert.sh`
(the script already does this through `$JOB_ALERT`, which tests point at a
stub; never call the real `~/Projects/home-ai/scripts/job-alert.sh`).

## Traps (from the old TODO notes, checked against the script on main)

- Exit 3 is taken: 3 already means "snapshot has no devices" (`.suspect`).
  Exit 2 is integrity, 4 is container down, 5 is prune failed. Use a new
  code, `EXIT_STALE=6`, and map the pruner's 3 to it.
- Do not run the age check inside `run_backup()` and pass its code through.
  Run it after the subshell returns, in the main body.
- The two-consecutive-failure rule: the job also runs at login, when Docker
  or the Mac may have just come up, so a stale verdict on the first failed run
  must not alert. Give `EXIT_STALE` the same `threshold=2` as
  `EXIT_NOT_RUNNING`.

## Scope

- In: `scripts/backup-byos-db.sh`.
  - Constants `EXIT_STALE=6` and `MAX_AGE_HOURS=6`.
  - After the subshell finishes and before `cat "$ERR_LOG" >&2`: only when
    `rc` equals `EXIT_NOT_RUNNING`, run
    `python3 "$REPO_ROOT/scripts/prune-backups.py" --max-age-hours "$MAX_AGE_HOURS" "$DEST_DIR"`
    with its stderr appended to `$ERR_LOG` (so the "newest backup is N hours
    old" line lands in the alert text). Pruner exit 0: keep `rc` 4. Exit 3:
    set `rc` to `EXIT_STALE`. Any other exit (1 or 2): keep `rc` 4 and add
    one line to the log saying the age check could not run.
  - The age check does not run when `rc` is 0 (the newest backup is fresh by
    definition) or 2, 3, 5 (those already alert on the first failure, and a
    backup was attempted).
  - `threshold=2` for `EXIT_STALE` as well.
  - Header comment: add `6 backups are more than 6 hours old while the
    container is down` to the exit-code list and the alert rules.
- In: `server/backup-byos-db.test.js`: rows below, in the existing style
  (sandbox, fake `docker`, alert stub). Stale fixtures are empty files named
  like `byos-20200101-000000.sqlite`; a fresh one is named from the current
  local time (`date +%Y%m%d-%H%M%S` formatted in JS). Use the real `python3`
  for these rows (the sandbox only fakes it when `pruneRc` is passed); the
  one row that needs a failing age check uses the fake with `pruneRc: 1`.
  Run twice against the same backup dir to reach the second failure.
- In: delete the two `NIGHT_TODOS.md` lines about the backup age-check wiring
  (they start `- scripts/backup-byos-db.sh (end of run_backup)` and
  `- scripts/backup-byos-db.sh (wiring for spec 10)`).
- Out: `prune-backups.py` (do not change it), launchd, `job-alert.sh`, the
  other exit codes, retention. Never run the real script against Docker.

## Behavior

| case | wanted |
| :- | :- |
| Docker down, newest backup 1 hour old | exit 4 (unchanged); alert only on the 2nd run |
| Docker down, newest backup from 2020, first run | exit 6, no alert (failures = 1) |
| same, second run in a row | exit 6, one alert whose body has the "hours old" line |
| same, third run right after | exit 6, no second alert (24h latch) |
| Docker down, no backups at all, two runs | exit 6, alert on the second |
| Docker up, backup succeeds | exit 0, age check not run (unchanged) |
| Docker down, age check itself exits 1 | exit 4, a line saying the check could not run |
| snapshot has no devices (3), integrity (2), prune failed (5) | unchanged codes and alerts |

## Done when

- The stale rows fail before the change and pass after.
- `cd server && npm test` passes; `bash -n scripts/backup-byos-db.sh` passes.
