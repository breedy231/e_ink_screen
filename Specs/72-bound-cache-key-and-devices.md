# 72: Junk query parameters no longer cause renders or fill memory

Finding F14 of `docs/reviews/2026-09-review.md`, still open.

## Goal

The Pi also runs the home's DNS. An address with changing junk in it should not
cost a full render and a Python process each time.

## True today (reproduced 2026-12-23)

200 requests for `/dashboard?x=<i>&device=a<i>` (render stubbed) gave 200
renders, 200 cached images, and 201 entries in `deviceAlerts.devices`. The
image cache is cleaned by a timer; the device entries stay until restart.

## Scope

- In: `getCacheKey` in `server/local-dashboard-server.js`: build the key only
  from what changes the picture:
  - `layout`: the override if given, else the parameter;
  - `grid`: only when it is exactly `true` (that is all the renderer reads);
  - `device`: `deviceAlerts.resolveId(value)`, and only if the id has a
    profile (see below) and is not the default device; else left out.
  - Sorted, then `#q<quarter>` as today.
- In: `server/device-alerts.js`: `get()` for an id that is neither in the
  profiles nor monitored returns one shared inert entry with id `unknown`, and
  stores nothing in the map. Add `isKnown(id)` (profile or monitored). It must
  still never count as the default device: that is the point of this class.
- Out: `resolveId`, alert rules, unknown layout names (they fail to render and
  are not cached), `/api/*`.

An unknown device therefore gets the same picture as before, from the shared
cache entry.

## Behavior to test

| case | wanted |
| :- | :- |
| the 200 junk requests above | 1 render, 1 cached image, `devices.size` 1 |
| `?device=kitchen` and none | two entries, as today |
| `?device=v0` and none | the same entry |
| `?device=V0` | the same entry |
| `?grid=true`, `?grid=false`, none | two entries: `false` equals none |
| `?layout=debug` and `?layout=night` | two entries |
| `/dashboard.png` and `/dashboard` | as today (path is in the key) |
| `?device=stranger&battery=5&charging=0` with a webhook set | no alert, `v0` `lastFetchAt` unchanged |

Existing assertions to change on purpose: the first check of Test 4 expects
`a=2&b=1` in the key; those are now dropped, so the key starts
`/dashboard?device=kitchen#q`. In `device-alerts.test.js`, change only checks
that an unknown id gets its **own** entry; keep every check that it is inert
and never credited to `v0`. Name them in the commit.

## Done when

`cd server && npm test` and `npm run lint` pass.
