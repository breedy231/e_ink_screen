# 60: Weather, transit, Todoist, FitLocal and RSS use the shared HTTP helper

Project A, step 2 of 7. Needs spec 59 (`server/http-get.js`).

## Goal

The bug of spec 59 is copied in five more services. A dropped or trickling
connection makes the request never answer.

## True today (reproduced 2026-12-23, Node 22.22)

- `RssService.getRssData()` against a loopback server that cuts the reply, and
  one that sends a byte every 100 ms: still pending after 2 s with
  `requestTimeout: 300`. A good cache on disk does not help, because the
  fallback only runs when the fetch rejects.
- `weather-service.js`, `transit-service.js`, `todoist-service.js` and
  `fitness-service.js` have the same `https.get` block (read, not run).
- `/dashboard?layout=night` awaits weather, and the Kindle's busybox `wget`
  has no timeout option (CLAUDE.md), so a hang here can hold up the Kindle
  loop too.

## Scope

- In: replace the hand-written request code with `http-get.js`:
  - `weather-service.js`, `transit-service.js`, `todoist-service.js`,
    `fitness-service.js`: keep the `httpGetJson(...)` method with the same
    argument (tests stub it); its body becomes one call to the helper.
  - `rss-service.js`: `fetchDigest()` keeps its contract (null with no URL,
    `RSS digest has no themes array` on a bad body).
  - `idleTimeoutMs` is `this.requestTimeout`, read at call time (tests change
    it after construction). Deadline: the helper's default of twice that.
  - Labels: `Weather API`, `Transit API`, `Todoist API`, `FitLocal API`,
    `RSS digest`. Todoist and FitLocal still send their `Authorization`
    header.
- In: remove `https`/`http` requires that become unused.
- Out: the fallback chains, body checks, parsers, URLs, cache files, horoscope
  and Pokemon (spec 61), calendar (spec 62).

## Behavior to test

RSS over loopback, because it takes any URL (new cases in
`rss-service.test.js`):

| server does | with | wanted |
| :- | :- | :- |
| cuts the reply | old good cache | `expired-cache`, file unchanged, under 2 s |
| cuts the reply | no cache | `fixture`, nothing written |
| trickles for ever, `requestTimeout: 100` | old good cache | `expired-cache`, under 2 s |

FitLocal takes `apiUrl`. After this change it may be `http://127.0.0.1:<port>`:
assert the server saw `Authorization: Bearer <test key>`, that three good
replies give `source: 'api'`, and that one cut reply out of three gives
`expired-cache`.

For weather, transit and Todoist the host is fixed, so the existing tests that
stub `httpGetJson` cover the chain. Add one check that none of the five files
still contains `https.get(` or `http.get(`.

## Done when

`cd server && npm test` and `npm run lint` pass, also with `TZ=UTC` for the
two changed test files. No existing assertion is changed.
