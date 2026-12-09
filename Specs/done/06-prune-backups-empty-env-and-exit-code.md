# 06: prune-backups: a blank BYOS_BACKUP_DIR means "use the default"

## Status

Most of this spec shipped on 2026-12-07 (b6e5688, PR #30): the script never
prunes the current directory, and a failed delete exits 1. That run stopped on
one contradiction in the old spec text. This version keeps only what is left.

## Decision (Brendan, 2026-12-08)

`BYOS_BACKUP_DIR` set but empty or whitespace-only, with no argument, counts
as **unset**: the script uses `~/byos-backups`. It does not refuse.

Why: `scripts/backup-byos-db.sh` writes to `${BYOS_BACKUP_DIR:-$HOME/byos-backups}`,
so for an empty value the backup job already writes to the default. The prune
must look in the same place.

## Scope

In:
- `scripts/prune-backups.py`, `main()` only. Resolve the directory as:
  `argv[1]` if given and not blank, else `BYOS_BACKUP_DIR` if not blank, else
  `~/byos-backups`; then `.expanduser()`. Update the comment above it (drop
  "Whether it should default instead is an open question").
- Keep: refuse (exit 2, stderr `[prune-backups] refusing ...`) when the
  resolved path is the bare current directory (argument `.` or `./`, or
  `BYOS_BACKUP_DIR=.`). Keep exit 1 on a failed delete and exit 0 for a
  missing directory.
- `server/prune-backups.test.js`, Test 8: the empty (`''`) and blank (`'   '`)
  `BYOS_BACKUP_DIR` cases now expect the default. Run them with cwd = a temp
  dir holding 40 snapshot files AND `HOME` = a different fresh empty temp dir
  (no `byos-backups` inside). Expect exit 0, the "no such directory" stderr
  line naming `<HOME>/byos-backups`, and all 40 files in cwd still present.
  Never touch the real home. Keep the argument `.` refuse case. Add a case:
  `BYOS_BACKUP_DIR='.'`, no argument, exits 2 and deletes nothing.
- Remove the old "spec also asked ..." comment near Test 11 if it no longer
  applies.
- NIGHT_TODOS.md: delete the line that starts `- scripts/prune-backups.py:38`.

Out:
- `scripts/backup-byos-db.sh` (its whitespace-only and exit-code issues stay on
  NIGHT_TODOS line `- scripts/backup-byos-db.sh:23`). Never run it.
- Retention rules, `NAME_RE`.

## Done when

- `cd server && npm test` passes. The changed Test 8 env cases fail against the
  current script (it refuses with exit 2).
- Move this file to `Specs/done/`.
