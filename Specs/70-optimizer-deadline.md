# 70: A stuck image optimizer no longer hangs the dashboard

## Goal

Every `/dashboard` image passes through a Python process. If that process
hangs, the Kindle's request never ends, and its busybox `wget` has no timeout.

## True today (reproduced 2026-12-23, Node 22.22)

With `PYTHON_BIN` set to a script that only sleeps, `optimizeForEink()` in
`server/generate.js` was still pending after 5 s and has nothing that would
end it. A wrong exit code and a missing program are handled: both give the
original image.

## Scope

- In: `optimizeForEink` in `server/generate.js`; tests in
  `server/generate.test.js`.
  - Third argument `options`: `timeoutMs` (default 30000) and `pythonBin`
    (default `config.PYTHON_BIN`).
  - After `timeoutMs`: kill with `SIGKILL`, log one WARN (`E-ink optimization
    timed out after 30000ms, using original image`), remove both temp files,
    resolve the original buffer.
  - Settle once: `close` after the kill, or `error` followed by `close`, does
    nothing more and logs nothing more. Clear the timer in every case.
- Out: the Python script, the sprite optimizer (spec 61), what the image looks
  like, the image cache.

## Behavior to test

Use fake "python" shell scripts written to a temp folder with mode 0755. The
arguments are `<script.py> <input> -o <output>`, so `$2` and `$4` are the
files. No pixels, no canvas: the input is any buffer.

| fake program | wanted |
| :- | :- |
| `exec sleep 30`, `timeoutMs: 200` | original buffer, under 3 s, one WARN, no temp files left, process gone |
| `cp "$2" "$4"; printf x >> "$4"` | the new bytes |
| `exit 3` | original buffer, the existing WARN |
| exits 0, writes nothing | original buffer |
| a path that does not exist | original buffer, the existing ERROR once |

"No temp files left": compare the list of `dashboard_*` files in `<repo>/temp`
before and after. Skip nothing on Linux; `/bin/sh`, `cp` and `sleep` are on
both systems.

The first row fails before the change (the test's own 5 s cap ends it).

## Done when

`cd server && npm test` and `npm run lint` pass.
