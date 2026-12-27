# 81: `/health` shows when the e-ink optimizer is not working

Project E, step 2. Needs spec 80.

## Goal

If Python or Pillow is missing on the Pi, every picture goes out unoptimized
and only a log line says so. The deploy script does not install Python
packages, so this can happen after a deploy.

## True today (read)

`optimizeForEink` in `server/generate.js` resolves with the original buffer on
a spawn error, a non-zero exit, a timeout or a missing output file. The caller
cannot tell. Python's error text goes to a DEBUG line only.

## Scope

- In: `server/generate.js`: new option `onResult({ ok, reason })`, called
  exactly once per call, when the promise settles (a later `close` after a
  timeout or spawn error adds no second one). `reason` is a short text: `timed out`, `exit code 1:
  <last non-empty stderr line>`, `spawn error: <code>`, or the write or read
  error message. A throw from `onResult` is caught and never stops the render.
- In: `generateDashboardBuffer` in `local-dashboard-server.js` passes it and
  reports to `this.renderHealth` under `optimizer` (`ok` or `failed`).
- In: `/health` gets `optimizer` with the same shape as `render`.
- Out: what the optimizer does, alerts, installing anything. The returned
  buffer and the existing log lines stay the same.

## Behavior to test

Use the fake "python" scripts already in `generate.test.js`.

| fake | wanted |
| :- | :- |
| works | `ok: true` once |
| `echo "ModuleNotFoundError: No module named 'PIL'" >&2; exit 1` | `ok: false`, reason has `No module named` |
| `exec sleep 30`, `timeoutMs: 200` | `ok: false`, `timed out`, once |
| missing program | `ok: false`, once |
| exits 0, writes nothing | `ok: false` |
| `onResult` throws | the promise still resolves with the buffer |

And one server test: `/health` shows `optimizer.state` `failing` after a
failed call reported through `this.renderHealth`.

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
