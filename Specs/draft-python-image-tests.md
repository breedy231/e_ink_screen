# Draft: tests for the Python image scripts

## Problem

`server/optimize-for-eink.py` (runs on every render in production),
`server/optimize-sprite-for-eink.py` and `to_kindle_png()` in
`server/trmnl-preview.py` have no tests. They need Pillow. Neither the night
harness nor CI installs Pillow or runs any Python test, so the agent could
write tests but nothing would run them.

## Sketch (once the checks can run it)

- `server/test_optimize_for_eink.py` (unittest): an RGBA 300x400 PNG built in
  a temp dir comes out 600x800, mode `L`, PNG, no alpha; a 600x800 `L` image
  keeps its size; a missing or non-image input exits 1; `--check` reports
  without writing. Sizes and modes only, never pixel values.
- `to_kindle_png(png_bytes, rotation)`: `cw`/`ccw` turn 800x480 into
  600x800; `none` letterboxes.
- Also worth fixing then: the script prints its error to stdout, and
  `generate.js::optimizeForEink` only captures stderr, so the WARN line
  "E-ink optimization failed (code 1)" never says why.

## Needs from Brendan

1. OK to change `~/Projects/night-shift/repos.toml` for `e_ink_screen`?
   - `setup`: add `python3 -m venv venv && venv/bin/pip install -q -r server/requirements.txt`
   - `checks`: add `venv/bin/python3 -m unittest discover -s server -p "test_*.py"`
2. OK to add the same two steps to `.github/workflows/ci.yml`?
   (Until both are done this stays a draft.)
