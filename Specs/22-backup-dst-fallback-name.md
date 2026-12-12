# BYOS backup: a repeated clock hour must not overwrite a snapshot

## Problem

`scripts/backup-byos-db.sh` names a snapshot with
`TS="$(date +%Y%m%d-%H%M%S)"` (about line 65) in local time, then
`mv "$TMP" "$DEST"` (about line 90). When the clocks fall back (first Sunday
of November) the 01:xx hour happens twice. An hourly run in the second pass
that lands on the same second as one in the first pass gets an identical
name, and `mv` replaces the earlier snapshot. It is rare, and not
reproduced, but this is the only backup of the BYOS config and `mv` over a
good file is silent.

Also, the name is read back as local wall-clock time by `prune-backups.py`
and its age check, so the name format must not change.

## Decision (made here, no owner input needed)

Do not rename. If the target name already exists, skip this run: the earlier
snapshot is at most an hour old, which is what the hourly job promises
anyway.

## Scope

- In: `scripts/backup-byos-db.sh`, in `run_backup()`, right after `DEST` is
  computed and before any `docker exec` or `docker cp`: if `"$DEST"` exists,
  print `[backup-byos] $DEST already exists (clock went back?) - skipping this run` to
  stderr and `exit 0`. Nothing else in the script changes. The skip is a
  success: the latch clears and no alert is sent.
- In: `server/backup-byos-db.test.js`: new rows in the existing style. Put a
  fake `date` first on the sandbox `PATH` that prints a fixed value
  (`20261101-010500`) for `+%Y%m%d-%H%M%S` and runs the real `date` for any
  other format (the alert path uses `+%s`). Rows below.
- Out: the name format, `prune-backups.py`, alert logic, anything
  that touches Docker for real.

## Behavior

| case | wanted |
| :- | :- |
| `byos-20261101-010500.sqlite` already in the backup dir, fixed date same second | exit 0, that file's bytes unchanged, no `docker cp` call, no alert, a message on stderr |
| same, but the backup dir has no such file | normal backup (unchanged) |
| the existing file is a different second | normal backup (unchanged) |

To check "no docker cp", have the fake `docker` append each call to a log file
the test reads.

## Done when

- The first row fails before the change (the file is overwritten) and passes
  after.
- `cd server && npm test` passes; `bash -n scripts/backup-byos-db.sh` passes.
- Delete the `NIGHT_TODOS.md` line that starts
  `- scripts/backup-byos-db.sh:~90`.
