# prune-backups.py: fix a comment that is no longer true

## Problem

`scripts/prune-backups.py` in `main()` (lines 111-114) says: "For an empty
value that matches backup-byos-db.sh (${BYOS_BACKUP_DIR:-$HOME/byos-backups});
a whitespace-only value still differs there (see NIGHT_TODOS.md)". Spec 16
changed `backup-byos-db.sh` to trim the value and treat empty, blank, `.` and
`./` as the default, so the two now agree on whitespace-only values. The
NIGHT_TODOS.md line the comment points at is gone too. Checked on
`origin/main`: the comment is still there.

## Scope

- In: rewrite that part of the comment only. What the code does (checked):
  a blank or whitespace-only argument, then a blank `BYOS_BACKUP_DIR`, falls
  through to `~/byos-backups` (`raw.strip()` tests). A value of `.` or `./`
  is NOT defaulted: it is refused with exit 2. `backup-byos-db.sh` now trims
  the value and maps empty, blank, `.` and `./` to `$HOME/byos-backups`, so
  the only remaining difference is `.` and `./` (the shell script defaults
  them and never passes them on, so the pruner's refusal is a second guard).
  Say that. Do not mention NIGHT_TODOS.md.
- In: delete the `NIGHT_TODOS.md` line that starts
  `- scripts/prune-backups.py:111-114`.
- Out: any code change, including making the pruner default `.`.

## Done when

- Only comment lines changed in `scripts/prune-backups.py`
  (`git diff` shows no code line).
- `cd server && npm test` passes (it runs `prune-backups.test.js`).
