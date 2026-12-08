# 06: prune-backups must not prune the current directory, and must fail loudly

## Goal

`scripts/prune-backups.py` deletes BYOS database backups that exist nowhere
else. Two defects in `main()` (verified on `origin/main`):

1. `os.environ.get("BYOS_BACKUP_DIR", "~/byos-backups")` returns `''` when the
   variable is set but empty (`BYOS_BACKUP_DIR=`). `Path('')` is `.`, so a
   no-argument run prunes whatever directory it was started from.
2. When `path.unlink()` fails the script prints to stderr but still returns 0,
   so `backup-byos-db.sh` and any caller think the prune worked.

Highest priority of this batch: it is the only code here that deletes data.

## Scope

In:
- `scripts/prune-backups.py`: only `main()`.
  - Resolve the directory as: argv[1] if given and non-empty, else
    `os.environ.get("BYOS_BACKUP_DIR") or "~/byos-backups"`, then
    `.expanduser()`. Empty or whitespace-only values count as unset.
  - Refuse to run when the resolved directory is `''` or `.` (this also covers
    `argv[1]` of `.` or `''`): print one line to stderr starting with
    `[prune-backups] refusing`, delete nothing, exit 2. Do not refuse for other
    relative paths such as `./snaps` (only the bare current directory).
  - Count failed deletes. After the loop, if any failed, still try every other
    delete, then return 1. Keep the existing per-file stderr line.
  - Keep: exit 0 and one stderr line for a directory that does not exist;
    exit 0 when nothing matches; stdout `[prune-backups] pruned <name>` lines.
  - Update the module docstring line "Exit 0 on success" to list 0, 1 (a
    delete failed), 2 (refused).
- `server/prune-backups.test.js`: add cases below. Do not change existing ones
  except where they conflict (none should). The file already strips an
  inherited `BYOS_BACKUP_DIR` unless the case passes it; keep that.

Out:
- No change to retention rules, `NAME_RE`, or `scripts/backup-byos-db.sh`.
  Never run `backup-byos-db.sh`.
- Do not make a missing directory a non-zero exit (the backup job runs before
  the first backup exists).

## Tests that must fail before the fix

Run each in a temp dir that is also passed as the child's `cwd`
(`spawnSync(..., { cwd })`), so a regression can only hurt the temp dir.
Fill the temp dir with 40 matching snapshot names (empty files) so a wrongful
prune is visible.

- `BYOS_BACKUP_DIR=''` (set, empty), no argument, cwd = temp dir: exit 2,
  stderr contains `refusing`, all 40 files still present. (Before: files
  pruned, exit 0.)
- `BYOS_BACKUP_DIR='   '`: same result.
- Argument `.`, cwd = temp dir: exit 2, all 40 files present.
- Argument `''` and `BYOS_BACKUP_DIR` pointing at a different populated temp
  dir: the env dir is pruned normally, exit 0 (empty argument counts as unset).
- `BYOS_BACKUP_DIR` unset and empty both fall to the `~/byos-backups` default:
  run with `HOME` set to a fresh empty temp dir (no `byos-backups` inside):
  exit 0 and the "no such directory" stderr line. Never touch the real home.
- Failed delete: make one old snapshot undeletable by replacing it with a
  non-empty directory of the same name (`byos-20260101-000000.sqlite/` holding
  a file; `unlink()` raises on it). Expect exit 1, stderr contains
  `failed to remove byos-20260101-000000.sqlite`, and every other prunable file
  was still removed. (Before: exit 0.) Skip nothing silently; this works as a
  normal user on macOS and Linux. Note `NAME_RE` matches the name, so the
  script tries it.
- Success run still exits 0 (existing tests cover it).

## Done when

- `cd server && npm test` passes. New cases fail against the old script
  (check with `git stash` of the .py change, then restore).
- On completion: delete the first two lines of `NIGHT_TODOS.md` that begin
  `- scripts/prune-backups.py:38` and `- scripts/prune-backups.py:94`.
- Move this file to `Specs/done/`.

## Open question (night shift 2026-12-08)

The spec contradicts itself for a set-but-empty `BYOS_BACKUP_DIR` with no
argument: Tests 1/2 want exit 2 "refusing", while the Scope bullet and the
`~/byos-backups` default test want it treated as unset. Implemented: refuse
(exit 2); unset still defaults. If you want empty-means-default instead,
change `main()` and replace Test 8's env cases (`server/prune-backups.test.js`)
with the HOME-temp-dir default case. The `:38` NIGHT_TODOS line is kept until
this is answered; the `:94` line (exit code) is done.
