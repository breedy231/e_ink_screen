# 67: `/health` shows each feed and each Kindle

Project B, step 2 of 4. Needs spec 66. Finding F8 of
`docs/reviews/2026-09-review.md`, still open.

## Goal

One phone-friendly address that answers "what is broken?".

## True today (run 2026-12-23)

`/health` says `status: 'healthy'` whatever the feeds do. It has no feed
information and no time of the last Kindle fetch, although
`StalenessAlertState` holds `lastFetchAt`.

## Scope

- In: `handleHealthCheck` and the constructor in
  `server/local-dashboard-server.js`; `server/local-dashboard-server.test.js`.
  The server makes the `FeedHealth` and passes it to `createServices`.
- Out: Discord, routes, `kindle/`.

Add two keys, keep all existing ones as they are:

```json
"feeds": {
  "todoist": { "state": "failing", "lastOkAt": "ISO or null",
               "failingSince": "ISO or null", "failures": 3,
               "lastError": "Todoist API returned HTTP 503" }
},
"devices": {
  "v0": { "monitored": true, "lastFetchAt": "ISO or null" }
}
```

- `feeds` lists all names of spec 66 except horoscope unless it has been
  reported, in a fixed order; a feed nobody asked for yet is `unknown`.
- `devices` lists the monitored devices only. Unknown ids that somebody typed
  in a URL are not listed. Times are ISO strings.
- **The answer stays HTTP 200 and `status` stays `healthy` when feeds fail.**
  `kindle/fetch-dashboard.sh` asks `/health` before each fetch and gives up on
  an error, so a failing Todoist must not blank the wall.
- The handler does not fetch anything and does not call the services' public
  data methods.

## Behavior to test (`local-dashboard-server.test.js`, existing fakes)

| case | wanted |
| :- | :- |
| fresh server | 200, all feeds `unknown`, `v0.lastFetchAt` null, old keys still present |
| after a stubbed failing `/api/todoist` | `feeds.todoist.state` is `failing`, `failures` 1, still 200 and `healthy` |
| after it works again | `ok`, `failingSince` null |
| after `/dashboard?battery=50` (stubbed render) | `devices.v0.lastFetchAt` is the fake now |
| after `/dashboard?device=stranger` | `v0` unchanged, no `stranger` |
| failure whose message holds a URL | the URL is not in the body |
| no service fetch method is called by `/health` | true |

## Done when

`cd server && npm test` and `npm run lint` pass. Add the two keys to the
`/health` text in `PI_PRODUCTION_GUIDE.md` if it describes the reply.
