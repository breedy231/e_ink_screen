#!/usr/bin/env python3
"""Tiered retention for BYOS DB backups.

Keeps:
  - Last 24 hourly snapshots (rolling 1-day window at fine granularity)
  - Latest snapshot from each of the last 14 distinct days
  - Latest snapshot from each of the last 8 distinct ISO weeks

Anything outside those three sets is deleted.

Expects filenames in the format written by scripts/backup-byos-db.sh:
  byos-YYYYMMDD-HHMMSS.sqlite

Called at the end of backup-byos-db.sh. Safe to run standalone:
  python3 scripts/prune-backups.py [--max-age-hours N] [dir]
  # dir defaults to $BYOS_BACKUP_DIR, then ~/byos-backups

With --max-age-hours N, after pruning, also check that the newest backup (by
the timestamp in its filename, read as local wall-clock time) is no more than
N hours old. N is a positive number (fractions are fine). Without the flag
nothing about the behaviour below changes.

Prints one line per pruned file to stdout. Exit codes:
  0  success (including "no such directory" and "nothing to prune" when
     --max-age-hours is not given)
  1  one or more deletes failed (every other delete was still attempted)
  2  refused to run: the directory resolved to the bare current directory, or
     the arguments are bad (usage line on stderr, nothing was deleted), or
     PRUNE_BACKUPS_NOW is malformed
  3  --max-age-hours only: the newest backup is older than N hours, or there
     is no backup at all (empty or missing directory). One line on stderr.
     Wins over 1 if both apply. Pruning has already run by then.

Age is plain wall-clock subtraction, so across a DST change it can be off by
up to an hour (early at spring-forward, late at fall-back); fine for a limit
measured in hours.

Testing: PRUNE_BACKUPS_NOW=YYYYMMDD-HHMMSS pins "now" for the age check. Test
seam only; it must never be set in the launchd job's environment.
"""

from __future__ import annotations

import math
import os
import re
import sys
from datetime import date, datetime
from pathlib import Path

HOURLY_KEEP = 24
DAILY_KEEP = 14
WEEKLY_KEEP = 8

NAME_RE = re.compile(r"^byos-(\d{8})-(\d{6})\.sqlite$")

USAGE = "usage: prune-backups.py [--max-age-hours N] [dir]"
EXIT_STALE = 3


def parse_args(argv: list[str]) -> tuple[str, float | None] | None:
    """Return (raw directory argument, max age in hours or None), or None if the
    arguments are bad. The directory is the first argument that is not the flag
    or its value, as before the flag existed (an empty string is still "given")."""
    raw: str | None = None
    max_age: float | None = None
    args = argv[1:]
    i = 0
    while i < len(args):
        a = args[i]
        value: str | None = None
        if a == "--max-age-hours":
            if i + 1 >= len(args):
                return None
            value = args[i + 1]
            i += 1
        elif a.startswith("--max-age-hours="):
            value = a.split("=", 1)[1]
        elif raw is None:
            raw = a
        if value is not None:
            try:
                max_age = float(value)
            except ValueError:
                return None
            if not math.isfinite(max_age) or max_age <= 0:
                return None
        i += 1
    return (raw if raw is not None else "", max_age)


def age_verdict(
    newest: tuple[datetime, str] | None, max_age: float, backup_dir: Path, now: datetime
) -> int:
    """0 if the newest backup is within max_age hours, else EXIT_STALE with one stderr line."""
    if newest is None:
        print(
            f"[prune-backups] no backup found in {backup_dir} (limit {max_age:g} hours)",
            file=sys.stderr,
        )
        return EXIT_STALE
    age_hours = (now - newest[0]).total_seconds() / 3600
    if age_hours > max_age:
        print(
            f"[prune-backups] newest backup {newest[1]} is {age_hours:.1f} hours old "
            f"(limit {max_age:g} hours)",
            file=sys.stderr,
        )
        return EXIT_STALE
    return 0


def main(argv: list[str]) -> int:
    # Path("") is ".", so a blank value must never reach Path(): pruning
    # wherever the script happened to be started would delete files from the
    # wrong place. A blank argument or a blank BYOS_BACKUP_DIR counts as not
    # given and falls through to the default. backup-byos-db.sh agrees: it
    # trims the value and maps empty, blank, "." and "./" to
    # $HOME/byos-backups. The difference is "." and "./": the pruner does not
    # default them, it refuses them with exit 2, as it does "./." and any
    # other spelling that resolves to ".". The shell script never passes the
    # exact "." and "./" on, so that refusal is a second guard. A non-blank
    # value is not trimmed here; the shell script trims it before calling.
    parsed = parse_args(argv)
    if parsed is None:
        print(f"[prune-backups] {USAGE}", file=sys.stderr)
        return 2
    raw, max_age = parsed
    now = datetime.now()
    pinned = os.environ.get("PRUNE_BACKUPS_NOW", "")
    if max_age is not None and pinned:
        try:
            now = datetime.strptime(pinned, "%Y%m%d-%H%M%S")
        except ValueError:
            print(
                "[prune-backups] PRUNE_BACKUPS_NOW must look like YYYYMMDD-HHMMSS", file=sys.stderr
            )
            return 2
    if not raw.strip():
        raw = os.environ.get("BYOS_BACKUP_DIR", "")
    if not raw.strip():
        raw = "~/byos-backups"
    backup_dir = Path(raw).expanduser()

    if str(backup_dir) == ".":  # "." and "./" both normalise to "."
        print("[prune-backups] refusing to prune the current directory", file=sys.stderr)
        return 2

    if not backup_dir.is_dir():
        if max_age is not None:  # the age verdict below is the one line printed
            return age_verdict(None, max_age, backup_dir, now)
        print(f"[prune-backups] no such directory: {backup_dir}", file=sys.stderr)
        return 0

    items: list[tuple[datetime, str]] = []
    for name in os.listdir(backup_dir):
        m = NAME_RE.match(name)
        if not m:
            continue
        try:
            dt = datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S")
        except ValueError:
            continue
        items.append((dt, name))

    if not items:
        return 0 if max_age is None else age_verdict(None, max_age, backup_dir, now)

    items.sort()  # chronological; newest last
    keep: set[str] = set()

    # 1. Last N snapshots by wall time.
    for _, name in items[-HOURLY_KEEP:]:
        keep.add(name)

    # 2. Latest per calendar day, newest N days.
    by_day: dict[date, str] = {}
    for dt, name in items:
        by_day[dt.date()] = name  # later writes overwrite, so value is latest-of-day
    for day in sorted(by_day.keys(), reverse=True)[:DAILY_KEEP]:
        keep.add(by_day[day])

    # 3. Latest per ISO week, newest N weeks.
    by_week: dict[tuple[int, int], str] = {}
    for dt, name in items:
        iso = dt.isocalendar()
        year = getattr(iso, "year", iso[0])
        week = getattr(iso, "week", iso[1])
        by_week[(year, week)] = name
    for wk in sorted(by_week.keys(), reverse=True)[:WEEKLY_KEEP]:
        keep.add(by_week[wk])

    # Only touches files matching NAME_RE, so anything a human drops in this
    # directory (a hand-labelled snapshot, a .corrupt file) is never removed.
    failed = 0
    for _, name in items:
        if name in keep:
            continue
        path = backup_dir / name
        try:
            path.unlink()
            print(f"[prune-backups] pruned {name}")
        except OSError as e:
            failed += 1
            print(f"[prune-backups] failed to remove {name}: {e}", file=sys.stderr)

    stale = age_verdict(items[-1], max_age, backup_dir, now) if max_age is not None else 0
    if stale:
        return stale
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
