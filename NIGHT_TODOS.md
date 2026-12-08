- scripts/prune-backups.py:38 an empty `BYOS_BACKUP_DIR=` (set but empty) makes `Path('')` resolve to the current directory, so a no-argument run would prune `.`; use `or` instead of the `os.environ.get` default.
- server/local-dashboard-server.js:300 `?minutes=0` gives 30 min (the `|| 30` runs before the clamp) while `?minutes=-5` gives 1 min; pinned as-is in local-dashboard-server.test.js.
- server/local-dashboard-server.js:633 `/api/hold` marks the hold acknowledged for any caller, so a manual `curl /api/hold` makes `/api/hold/status` say `acked` before the Kindle has actually held its radio (deploy-kindle.sh would copy too early).
- server/generate.js:55 `createServices()` creates the real `cache/*` directories on construction, so a test cannot build `LocalDashboardServer` without touching `cache/` (local-dashboard-server.test.js stubs `fs.mkdirSync` around the constructor).
- server/trmnl-service.test.js:151 the slow-render case failed once in a reviewer's full `npm test` run ("Cannot read properties of null (reading 'source')") and passed standalone for me; possible timing flake.

- scripts/backup-byos-db.sh:23 `${BYOS_BACKUP_DIR:-...}` passes a whitespace-only or `.` value through; `mkdir -p` makes a stray dir and prune-backups.py now refuses (exit 2). Also line 74: prune exit 1/2 now fails the whole job under `set -e` although the snapshot was written.

- server/calendar-service.js:95 all-day events are cached as ISO instants of local midnight in the writer's process TZ and read back with process-local getters; if the cache is copied from another TZ or the Pi TZ changes, all-day events shift a day. Safer: store a YYYY-MM-DD key at fetch time.
