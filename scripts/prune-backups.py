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
  python3 scripts/prune-backups.py [dir]   # default: ~/byos-backups

Prints one line per pruned file to stdout. Exit codes:
  0  success (including "no such directory" and "nothing to prune")
  1  one or more deletes failed (every other delete was still attempted)
  2  refused to run: the directory resolved to the bare current directory
"""
from __future__ import annotations

import os
import re
import sys
from datetime import datetime
from pathlib import Path

HOURLY_KEEP = 24
DAILY_KEEP = 14
WEEKLY_KEEP = 8

NAME_RE = re.compile(r"^byos-(\d{8})-(\d{6})\.sqlite$")


def main(argv: list[str]) -> int:
    # Path("") is ".", so a blank value must never reach Path(): pruning
    # wherever the script happened to be started would delete files from the
    # wrong place. A blank argument or a blank BYOS_BACKUP_DIR counts as not
    # given and falls through to the default. For an empty value that matches
    # backup-byos-db.sh (${BYOS_BACKUP_DIR:-$HOME/byos-backups}); a
    # whitespace-only value still differs there (see NIGHT_TODOS.md).
    raw = argv[1] if len(argv) > 1 else ""
    if not raw.strip():
        raw = os.environ.get("BYOS_BACKUP_DIR", "")
    if not raw.strip():
        raw = "~/byos-backups"
    backup_dir = Path(raw).expanduser()

    if str(backup_dir) == ".":  # "." and "./" both normalise to "."
        print("[prune-backups] refusing to prune the current directory", file=sys.stderr)
        return 2

    if not backup_dir.is_dir():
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
        return 0

    items.sort()  # chronological; newest last
    keep: set[str] = set()

    # 1. Last N snapshots by wall time.
    for _, name in items[-HOURLY_KEEP:]:
        keep.add(name)

    # 2. Latest per calendar day, newest N days.
    by_day: dict[object, str] = {}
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

    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
