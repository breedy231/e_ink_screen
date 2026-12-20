#!/usr/bin/env bash
# Online backup of the BYOS (byos_laravel) sqlite DB — device registration,
# API key, plugins/recipes and playlists. That config exists nowhere else:
# it lives only in the Docker named volume `prod_database` on this Mac, so
# losing the volume means re-registering the device and rebuilding every
# recipe by hand.
#
# Mirrors fitlocal's scripts/backup-db.sh: online snapshot, verify, promote,
# tiered retention. Differences are forced by the container:
#   - the DB is inside a Docker volume, not on the host filesystem, and the
#     larapaper image has no sqlite3 CLI — so the snapshot is taken with
#     PHP's PDO `VACUUM INTO` (SQLite's online-backup path, safe against a
#     live writer) and then copied out with `docker cp`.
#   - integrity is checked host-side, where sqlite3 does exist.
#
# Writes to ~/byos-backups/ as byos-YYYYMMDD-HHMMSS.sqlite.
# Safe to run against the live container; does not stop or pause BYOS.
#
# Failures alert through home-ai's job-alert.sh (a Discord DM). This is the
# only backup of that config, so a run that fails must not end in a log file
# nobody reads:
#   - any non-zero exit alerts, including "container not running" (exit 4;
#     it used to print "nothing to back up" and exit 0).
#   - "container not running" (4) and "backups more than 6 hours old while the
#     container is down" (6) alert only on the 2nd consecutive failed run: the
#     job also runs at login, when Docker may not be up yet.
#   - a latch in $DEST_DIR/.alert-state holds an ongoing outage to one alert
#     per 24 hours (a different exit code alerts again at once). The next
#     successful run clears it.
# Exit codes: 0 ok, 2 integrity check failed, 3 snapshot has no devices,
# 4 container not running, 5 snapshot kept but prune-backups.py failed (old
# backups are not being removed; the disk slowly fills), 6 backups are more
# than 6 hours old while the container is down (the age check runs only on
# exit 4; it replaces 4 with 6), anything else from docker.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${BYOS_CONTAINER:-prod-app-1}"
DB_IN_CONTAINER="${BYOS_DB_PATH:-database/storage/database.sqlite}"
# Backup folder: BYOS_BACKUP_DIR with surrounding whitespace trimmed. Unset,
# empty, blank, and any relative spelling of "the current directory" ("." "./"
# "./." "././" ".//") all mean the default, so a stray value can never make
# mkdir create a folder in the current directory (or one named "   ") that
# prune-backups.py would then refuse. Anything with another character, a "..",
# or a leading "/" (absolute) is left exactly as given.
DEST_DIR="${BYOS_BACKUP_DIR-}"
DEST_DIR="${DEST_DIR#"${DEST_DIR%%[![:space:]]*}"}"
DEST_DIR="${DEST_DIR%"${DEST_DIR##*[![:space:]]}"}"
case "$DEST_DIR" in
  /*|*..*|*[!./]*) ;;
  .*) DEST_DIR="" ;;
esac
case "$DEST_DIR" in
  ''|.|./) DEST_DIR="$HOME/byos-backups" ;;
esac
# Overridable so tests (and a manual dry run) can point at a stub.
JOB_ALERT="${JOB_ALERT:-$HOME/Projects/home-ai/scripts/job-alert.sh}"
STATE_FILE="${BYOS_BACKUP_STATE:-$DEST_DIR/.alert-state}"
EXIT_NOT_RUNNING=4
EXIT_PRUNE_FAILED=5
EXIT_STALE=6
MAX_AGE_HOURS=6
REALERT_SECS=86400

# The backup itself. Runs in a subshell (see the bottom of this file), so
# `exit` and `set -e` here end the backup, not the alerting around it.
run_backup() {
  if ! docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true; then
    echo "[backup-byos] container '$CONTAINER' is not running — no backup taken" >&2
    exit "$EXIT_NOT_RUNNING"
  fi

  mkdir -p "$DEST_DIR"

  TS="$(date +%Y%m%d-%H%M%S)"
  DEST="$DEST_DIR/byos-$TS.sqlite"
  # When the clocks fall back the 01:xx hour happens twice, and a run on the
  # same second as one from the first pass would get the same name; the final
  # mv would silently replace that snapshot. The earlier one is at most an hour
  # old, which is all the hourly job promises, so skip this run. A success.
  if [ -e "$DEST" ]; then
    echo "[backup-byos] $DEST already exists (clock went back?) - skipping this run" >&2
    exit 0
  fi
  TMP="$DEST.partial"
  SNAPSHOT_IN_CONTAINER="/tmp/byos-backup-$TS.sqlite"

  # VACUUM INTO takes a consistent snapshot of a live DB without blocking
  # writers, and (unlike a file copy) can't catch a torn page or miss the WAL.
  # Paths go in as env vars rather than interpolated into the PHP so a path with
  # a quote in it can't break out of the snippet.
  docker exec -e "SRC=$DB_IN_CONTAINER" -e "SNAP=$SNAPSHOT_IN_CONTAINER" "$CONTAINER" php -r '
  $db = new PDO("sqlite:" . getenv("SRC"));
  $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
  $db->exec("VACUUM INTO " . $db->quote(getenv("SNAP")));
  '

  docker cp "$CONTAINER:$SNAPSHOT_IN_CONTAINER" "$TMP"
  docker exec "$CONTAINER" rm -f "$SNAPSHOT_IN_CONTAINER"

  # Verify the copy is readable and structurally sound before promoting it —
  # a backup that silently isn't a database is worse than no backup.
  if ! sqlite3 "$TMP" "PRAGMA integrity_check;" | grep -q '^ok$'; then
    echo "[backup-byos] integrity check FAILED on $TMP — keeping as .corrupt for inspection" >&2
    mv "$TMP" "$DEST.corrupt"
    exit 2
  fi

  # Sanity-check that this is actually a BYOS DB with real config in it, not an
  # empty/reinitialized one. Restoring an empty snapshot over a working instance
  # would be indistinguishable from the disaster it's meant to prevent.
  DEVICES="$(sqlite3 "$TMP" "select count(*) from devices;" 2>/dev/null || echo 0)"
  if [ "$DEVICES" -lt 1 ]; then
    echo "[backup-byos] snapshot contains no devices — refusing to promote it" >&2
    mv "$TMP" "$DEST.suspect"
    exit 3
  fi

  mv "$TMP" "$DEST"
  rm -f "$TMP-shm" "$TMP-wal"
  echo "[backup-byos] wrote $DEST ($(du -h "$DEST" | cut -f1), $DEVICES device(s))"

  # Tiered retention: 24 hourly + 14 daily + 8 weekly. Only touches files
  # matching byos-YYYYMMDD-HHMMSS.sqlite.
  # The snapshot is safe on disk by now, so a pruner failure must not look like
  # "no backup" (prune-backups.py exits 2 for a refused folder, the same code
  # as the integrity check above). Capture its code instead of tripping set -e.
  prune_rc=0
  python3 "$REPO_ROOT/scripts/prune-backups.py" "$DEST_DIR" || prune_rc=$?
  if [ "$prune_rc" -ne 0 ]; then
    echo "[backup-byos] snapshot saved, but pruning old backups failed (prune-backups.py exit $prune_rc) - old backups are not being removed" >&2
    exit "$EXIT_PRUNE_FAILED"
  fi
}

# Reads one numeric field from the latch file; prints nothing if absent.
state_get() {
  if [ -f "$STATE_FILE" ]; then
    sed -n "s/^$1=\([0-9][0-9]*\)\$/\1/p" "$STATE_FILE" | head -n 1
  fi
}

ERR_LOG="$(mktemp "${TMPDIR:-/tmp}/byos-backup-err.XXXXXX")"
trap 'rm -f "$ERR_LOG"' EXIT

# Not `( run_backup ) || rc=$?`: bash turns `set -e` off inside anything on
# the left of `||`, and a failed `docker cp` would then be ignored.
set +e
( set -e; run_backup ) 2>"$ERR_LOG"
rc=$?
set -e

# Docker down says nothing about how old the newest backup is. Ask the pruner
# (exit 3 = older than MAX_AGE_HOURS, or none at all) and give that its own
# code: 3 already means "snapshot has no devices". Only for exit 4: the other
# failures alert on the first run and a backup was attempted. The pruner's
# stderr goes to the same log, so the "N hours old" line lands in the alert.
# The pruner applies the usual retention too (it only ever removes what a
# normal run would), and a pruner exit of 1 or 2 is reported as "could not run".
if [ "$rc" -eq "$EXIT_NOT_RUNNING" ]; then
  age_rc=0
  python3 "$REPO_ROOT/scripts/prune-backups.py" --max-age-hours "$MAX_AGE_HOURS" "$DEST_DIR" 2>>"$ERR_LOG" || age_rc=$?
  if [ "$age_rc" -eq 3 ]; then
    rc="$EXIT_STALE"
  elif [ "$age_rc" -ne 0 ]; then
    echo "[backup-byos] age check could not run (prune-backups.py exit $age_rc)" >>"$ERR_LOG"
  fi
fi

cat "$ERR_LOG" >&2

if [ "$rc" -eq 0 ]; then
  if [ -f "$STATE_FILE" ]; then
    echo "[backup-byos] recovered after $(state_get failures) failed run(s)"
    rm -f "$STATE_FILE"
  fi
  exit 0
fi

failures="$(state_get failures)"
failures=$(( ${failures:-0} + 1 ))
last_alert="$(state_get last_alert)"
last_alert_rc="$(state_get last_alert_rc)"
now="$(date +%s)"

threshold=1
if [ "$rc" -eq "$EXIT_NOT_RUNNING" ] || [ "$rc" -eq "$EXIT_STALE" ]; then
  threshold=2
fi

should_alert=0
if [ "$failures" -ge "$threshold" ]; then
  if [ -z "$last_alert" ] || [ "$last_alert_rc" != "$rc" ] \
     || [ $(( now - last_alert )) -ge "$REALERT_SECS" ]; then
    should_alert=1
  fi
fi

if [ "$should_alert" -eq 1 ]; then
  if [ -x "$JOB_ALERT" ]; then
    newest="$(ls "$DEST_DIR" 2>/dev/null | grep -E '^byos-[0-9]{8}-[0-9]{6}\.sqlite$' | tail -n 1 || true)"
    {
      echo "exit $rc, $failures failed run(s) in a row. Newest good backup: ${newest:-none}"
      echo "Next alert in 24h if it stays broken. Log: ~/Library/Logs/com.byos.backup.err"
      cat "$ERR_LOG"
    } | "$JOB_ALERT" "BYOS backup failed" || true
    last_alert="$now"
    last_alert_rc="$rc"
    echo "[backup-byos] alert sent (exit $rc, $failures failed run(s) in a row)" >&2
  else
    # Latch stays unset, so the alert goes out once the helper is back.
    echo "[backup-byos] cannot alert: $JOB_ALERT is missing or not executable" >&2
  fi
fi

# A latch that can't be written means an alert every run, which is the safe
# way round for the only backup of this database.
mkdir -p "$(dirname "$STATE_FILE")" 2>/dev/null || true
{
  echo "failures=$failures"
  [ -n "$last_alert" ] && echo "last_alert=$last_alert"
  [ -n "$last_alert_rc" ] && echo "last_alert_rc=$last_alert_rc"
  true
} > "$STATE_FILE" 2>/dev/null || echo "[backup-byos] could not write $STATE_FILE" >&2

exit "$rc"
