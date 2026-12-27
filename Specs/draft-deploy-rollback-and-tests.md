# Draft: who changes `deploy-to-pi.sh` (rollback and tests)

## The question

A deploy whose `/health` fails leaves the new, broken code on the Pi. The fix
belongs in `deploy-to-pi.sh`, but `NIGHT_SHIFT.md` forbids the night agent to
edit it or to run it, so a test with fake `ssh`/`rsync` is also out. Who does
this work?

## Options

1. A day session does it (with Brendan merging).
2. Allow the night agent, in `NIGHT_SHIFT.md`, to edit this one script and to
   run it only from a test with fake `ssh`, `rsync` and `md5` first on `PATH`.
   Risk: a mistake in the test setup reaches the real Pi, and a mistake in the
   script deploys by itself the same night.
3. Leave it.

## Recommendation

Option 1. Design to build:

- Before changing anything, ask `/health` on the Pi. If it answers, copy
  `server/` (without `node_modules*`, `cache`, logs) to
  `~/dashboard-server/.code-prev/`. If it does not answer, keep the old copy
  and do not roll back in this run. So broken code never replaces a good copy
  (the night harness retries a failed deploy once).
- If the health check fails after the restart: copy the code back; move
  `node_modules.prev` back only if this run swapped packages; restart; check
  `/health`; exit 1 and say what was restored.
- Tests with fake commands that log their arguments: package install fails
  (nothing synced), health fails (restored), Pi unhealthy before (no restore),
  `--skip-install`, md5 missing from `PATH`.
- After spec 79, end with `node server/check-deploy.js`.

Also seen (read 2026-12-27): the script never installs
`server/requirements.txt`, so a new Python package would not reach the Pi.
CI uses Node 20 and the Pi runs Node 22.
