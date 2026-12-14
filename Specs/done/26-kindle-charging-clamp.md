# 26: Only send `charging=0` or `charging=1` from the Kindle

## Goal

`kindle/fetch-dashboard.sh` (the "Append charging status via lipc" block,
around lines 332-341) appends whatever `lipc-get-prop com.lab126.powerd
isCharging` prints, or the word `unknown`, as `&charging=...` on the
dashboard URL. `kindle/dashboard-loop.sh` (around line 196) already clamps the
same value: `case "$charging" in 0|1) url="${url}&charging=${charging}" ;; esac`.

The branch that held the original clamp is gone. Brendan's decision
(2026-12-13): write it fresh, the same way as `dashboard-loop.sh`.

## Scope

In:
- `kindle/fetch-dashboard.sh`: add `charging` to the URL only when the value
  is exactly `0` or `1`. For anything else (empty, `unknown`, other text)
  leave the parameter off. Keep the `?` or `&` handling and the debug log
  line; the log should still show the raw value.
- Busybox ash only: no `[[ ]]`, no bashisms. Check with `sh -n kindle/*.sh`.
- The server treats only `charging === '1'` as charging (`battery-alert.js`
  `evaluate`), so no alert changes. If a server test covers a missing
  `charging` parameter, leave it; if none does, add one in the existing
  battery-alert tests.

Out: `dashboard-loop.sh`, the battery level parameter, server behaviour.
This script is not covered by `npm test`; say so in the report. It reaches
the Kindle only when Brendan next deploys to it.

## Done when

`sh -n kindle/*.sh` and `cd server && npm test` pass. Move this file to
`Specs/done/`.
