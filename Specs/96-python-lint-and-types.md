# 96: lint and type-check the Python scripts

## Goal

Six Python files have tests at most: `scripts/prune-backups.py`, and in `server/` `optimize-for-eink.py`,
`optimize-sprite-for-eink.py`, `trmnl-preview.py`, `test_optimize_for_eink.py`, `test_trmnl_preview.py`.
Add ruff and mypy, as in the other Python repos. Both are in `server/requirements-dev.txt` and in `venv/`.
If `venv/bin/ruff` is missing, skip this spec and say so in the report.

## In scope

1. `pyproject.toml` in the repo root, tool config only:
   - ruff: `line-length = 100`, `target-version = "py39"`, lint
     `select = ["E", "F", "W", "I", "UP", "B", "FA102"]`, exclude `venv` and `node_modules`.
   - mypy: `files` = the six files, `check_untyped_defs = true`, `warn_unused_ignores = true`.
2. Run `ruff format`, then fix the rest. On 2026-12-28: 22 lint errors (13 are long lines), 6 files to
   format, 17 mypy errors.
3. Put the formatting in the same commit, but say in the commit message which changes are not formatting.
4. Add these to the check list in `NIGHT_SHIFT.md`: `venv/bin/ruff check .`, `venv/bin/ruff format --check .`,
   `venv/bin/mypy`.
5. In `.github/workflows/ci.yml`, remove the `if` / `fi` around the Python lint step and its "Does nothing
   until" comment. Keep the four commands, so CI fails if the config ever goes missing.

## Rules

- **The Pi runs Python 3.9.2** (checked 2026-12-29), but CI and the dev Mac run newer versions, so no test
  notices code that is too new. A script that fails to load there means every picture is sent unoptimized.
  Use no syntax or library feature newer than 3.9. `X | None` in a type hint crashes on 3.9 unless the file
  starts with `from __future__ import annotations`, so add that line to every script that gets type hints.
  `FA102` checks this.
- No change to the pictures these scripts make or to `prune-backups.py`'s choice of files to delete. The
  scripts keep running on the Pi with `requirements.txt` only.

## Out of scope

mypy `strict` (about 160 errors), new tests, renaming the files.

## Done when

The three commands above pass, and so do `venv/bin/python3 -m unittest discover -s server -p "test_*.py"` and
`cd server && npm test`.
