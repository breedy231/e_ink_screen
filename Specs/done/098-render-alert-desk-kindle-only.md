# 98: only the desk Kindle's renders count for "Dashboard cannot draw"

## Goal

There is one render record for every device (`reportRender` in `server/local-dashboard-server.js`). A failed
`?device=kitchen` render counts toward the alert that says the Kindle is not getting a new screen, and a good kitchen render
clears a real desk Kindle outage.

## Scope

- `reportRender(parsedUrl, result)`: report to `render` only when
  `this.deviceAlerts.resolveId(parsedUrl.searchParams.get('device'))` is `DEFAULT_DEVICE_ID` (and, as today, there is no
  non-empty `?layout=`). The desk Kindle's fetch (`kindle/fetch-dashboard.sh`) sends no `device`. So no param, `device=v0` and `device=V0` report; `kitchen`, unknown ids and invalid ids do not.
  This covers both the success and the failure calls, including the `resolveLayout` failure.
- Update the method's comment. If the kitchen screen goes live it gets its own record then; do not build that now.
- Out: the `optimizer` record (stays shared by all requests), device staleness and battery alerts, the cache key.

## Tests (`server/local-dashboard-server.test.js`)

- A failing render for `?device=kitchen` leaves `/health` `render` unchanged (fails today).
- After desk failures, a good `?device=kitchen` render leaves `render` failing (fails today).
- Failures with no `device` and with `device=V0` still count; a stranger id does not.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
