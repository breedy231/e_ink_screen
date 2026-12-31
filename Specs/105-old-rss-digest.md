# 105: a digest more than 48 hours old counts as a broken feed

Needs 103 (it edits the same `getRssData`; 103 leaves an `unavailable` result when there is no data).

## Goal

If the digest job on the Mac stops but its web server keeps running, the fetch works, `/health` says `rss` is `ok`, no
alert is sent, and the wall shows the same headlines for weeks. 48 hours allows one missed 17:00 run.

## Scope

- `getRssData` in `server/rss-service.js`: when a live fetch works but the digest's `generated` is more than 48 hours
  before now, report `{ outcome: 'failed', error: 'digest is N days old' }` (N = whole days, at least 2) instead of `ok`.
  Do it by wrapping the reporter passed to `loadFeed`, and the `fetch` so the reporter can see the fetched body's
  `generated`; `server/feed-cache.js` does not change.
- The returned data is unchanged: same headlines, same `source`, and the body is still cached.
- Leave `cached` and `unconfigured` reports as they are, so a fresh cache hit does not add a failure.
- `generated` is local time without a zone (`2026-09-10T08:59:49`); `Date.parse` is fine, since the Mac and the Pi are both
  in Chicago. A missing or unreadable `generated` is not old.
- Take the clock from an option (`options.now`, default `Date.now`) for tests.
- `checkFeedAndNotify` in `server/local-dashboard-server.js`: when there is no `lastOkAt`, the text ends "so the tile may
  show sample data." That is wrong for this case and, after specs 99-103, for most feeds. End it after "since it started."
  and update the test that pins the sentence.
- Out: the recipes, thresholds of `FeedAlertState`, showing the date on the tile.

## Tests

`rss-service.test.js`, with a local HTTP server and a fixed clock, using ages far from the limit so the machine's time zone
cannot matter (also run with `TZ=UTC`):

- 5 days old: `rss` is `failing`, the error says `digest is 5 days old`, headlines are still returned (fails today);
- 12 hours old: `ok`;
- no `generated`, or `generated: 'x'`: `ok`;
- after an old digest, a new one brings `rss` back to `ok`;
- repeated live fetches of the same old digest keep one `failingSince` and never report `ok` in between, so
  `FeedAlertState` sends one alert;
- a fresh cache hit on an old digest adds no failure.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
