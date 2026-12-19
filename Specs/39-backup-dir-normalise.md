# 39: Backup folder: `./.` and `././` count as "unset"

## Problem

`scripts/backup-byos-db.sh` lines ~45-47: only `''`, `.` and `./` map to the
default `$HOME/byos-backups`. A hand-set `BYOS_BACKUP_DIR` of `./.`, `././`,
`.//` or `./` repeated passes through, `mkdir -p` makes the snapshot in the
current directory, then `prune-backups.py` refuses it and the job alerts with
exit 5. Rare, but it is the same class of mistake the existing `case` guards.

## Scope

In:
- `scripts/backup-byos-db.sh`: after the whitespace trim and before the `case`,
  if `DEST_DIR` is non-empty and made only of `.` and `/` characters AND does
  not contain `..` (so `./.`, `././`, `.//`, `./`, `.` all qualify), set it
  to empty so the existing `case` maps it to the default. Use a `case` pattern
  such as `*[!./]*) ;;` (has another character: leave alone) and a separate
  check for `*..*`; no regex needed. `..`, `../x`, `./x`, `.hidden` and
  absolute paths must behave exactly as before. Update the comment above.
- `server/backup-byos-db.test.js` (existing, in `npm test`): extend the test
  near line 318 ("unset, empty, blank, `.` or `./`") with `./.`, `././`, `.//`.
  Read how that test and the one near line 336 ("used as given") assert, and
  copy them. Add `./x` to the "used as given" side only if it can be asserted
  without writing into the test's real cwd; otherwise skip it and say so.
- `NIGHT_TODOS.md`: delete the `scripts/backup-byos-db.sh:45-46` bullet.

Out of scope: prune script, alert logic, scheduling, touching the real
`~/byos-backups` (the test uses a temp HOME; keep it that way, and never run
the script for real).

## Done when

`cd server && node backup-byos-db.test.js` passes, `npm test` passes,
`bash -n scripts/backup-byos-db.sh` passes. Move this file to `Specs/done/`.
