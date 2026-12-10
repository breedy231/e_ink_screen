# Tests for the Python image scripts

## Problem

`server/optimize-for-eink.py` (runs on every render in production),
`server/optimize-sprite-for-eink.py` and `to_kindle_png()` in
`server/trmnl-preview.py` have no tests. They need Pillow. Neither the night
harness nor CI installs Pillow or runs any Python test, so the agent could
write tests but nothing would run them.

## What to build

- `server/test_optimize_for_eink.py` (unittest): an RGBA 300x400 PNG built in
  a temp dir comes out 600x800, mode `L`, PNG, no alpha; a 600x800 `L` image
  keeps its size; a missing or non-image input exits 1; `--check` reports
  without writing. Sizes and modes only, never pixel values.
- `to_kindle_png(png_bytes, rotation)`: `cw`/`ccw` turn 800x480 into
  600x800; `none` letterboxes.
- Also worth fixing then: the script prints its error to stdout, and
  `generate.js::optimizeForEink` only captures stderr, so the WARN line
  "E-ink optimization failed (code 1)" never says why.

## Decisions (Brendan, 2026-12-10)

1. Yes: the night harness gets a Pillow venv and a unittest check for this repo (night-shift
   `repos.toml`; the check only runs once `server/test_*.py` exists).
2. Yes: add the same two steps to `.github/workflows/ci.yml` as part of this spec (a
   `actions/setup-python` step, `pip install -r server/requirements.txt`, then
   `python3 -m unittest discover -s server -p "test_*.py"`).

## Before starting

Run `venv/bin/python3 -c "import PIL"` from the repo root. If it fails, the harness change has not
landed yet: skip this spec, leave it in place, and say so in the report. Do not write tests that
nothing can run.

## Done when

`venv/bin/python3 -m unittest discover -s server -p "test_*.py"` passes, `cd server && npm test`
still passes, and CI runs both.
