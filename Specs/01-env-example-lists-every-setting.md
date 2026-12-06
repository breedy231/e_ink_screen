# 01: .env.example lists every setting

## Goal

`server/config.js` reads 39 environment variables. `server/.env.example`
documents 12 of them. Missing today (checked 2026-12-06): `PORT`, `HOST`,
`DEFAULT_LAYOUT`, `CACHE_TTL_MS`, `TIMEZONE`, `LATITUDE`, `LONGITUDE`, `PYTHON_BIN`,
`STALE_THRESHOLD_MS`, `STALE_CHECK_INTERVAL_MS`, `ACTIVE_HOURS_START`,
`ACTIVE_HOURS_END`, `BEDTIME_SAFE_LEVEL`, `BEDTIME_WINDOW_START`,
`MONITORED_DEVICES`, `TODOIST_API_TOKEN`, `TODOIST_CACHE_TTL_MS`,
`FITLOCAL_API_URL`, `FITLOCAL_API_KEY`, `FITLOCAL_CACHE_TTL_MS`,
`RSS_DIGEST_URL`, `RSS_CACHE_TTL_MS`, `HOROSCOPE_FEED_URL`,
`HOROSCOPE_SIGNS`, `HOROSCOPE_RETRY_MS`, `TRMNL_CLOCK_STRIP_PX`,
`TRMNL_STALENESS_THRESHOLD_MS`. Add them, and add a test so the file can't
fall behind again.

## Scope

In:
- New `server/env-example.test.js`, written in the style of
  `server/word-clock.test.js` (plain node, counters, `N passed, M failed`
  line, non-zero exit on failure). No dependencies, no sockets.
- Append ` && node env-example.test.js` to BOTH the `test` and the
  `test:nodeps` scripts in `server/package.json` (append, don't reorder).
- New lines in `server/.env.example`.

Out:
- Do not change `server/config.js`, any default, or any existing line of
  `.env.example` (some existing values look dated; leave them).
- Do not read or create a real `.env`.
- Do not update the "14 test files" count in `.github/workflows/ci.yml`
  (comment only; note it in the commit message instead).

## The test (write first; it must fail listing the 27 names above)

1. Read `config.js` as text; collect every name matching
   `process\.env\.([A-Z][A-Z0-9_]*)`. Do the same for every other
   `server/*.js` that is not a `*.test.js`, so a variable read outside
   `config.js` is caught too (there are none today).
2. Read `.env.example`; collect every name defined at the start of a line,
   either live (`NAME=`) or commented out (`# NAME=`).
3. Assert each name from step 1 is in step 2, matching whole names
   (`TRMNL_CACHE_TTL_MS=` does not count for `CACHE_TTL_MS`). On failure
   print the missing names.
4. Assert no name is defined twice in `.env.example`.
5. Assert every name in this list has an empty value in `.env.example` (so a
   real secret is never pasted in): `CALENDAR_URL`, `DISCORD_WEBHOOK_URL`,
   `KINDLE_PASSWORD`, `CTA_BUS_API_KEY`, `CTA_TRAIN_API_KEY`,
   `TODOIST_API_TOKEN`, `FITLOCAL_API_KEY`, `TRMNL_API_KEY`.

Names in `.env.example` that `config.js` does not read (`KINDLE_PASSWORD`)
are allowed.

## The new .env.example lines

- Secrets (`TODOIST_API_TOKEN`, `FITLOCAL_API_KEY`): live line with an empty
  value, like the existing `CALENDAR_URL=`.
- Everything else: commented out, showing the default that `config.js` uses,
  for example `# STALE_THRESHOLD_MS=2700000`. Commented so that copying the
  file changes no behavior.
- One short comment line above each, taken from the comment in `config.js`
  (what it does, units). Group them under headings matching `config.js`
  sections. `RSS_DIGEST_URL` shows its default; it is a tailnet address, not
  a secret.
- `PYTHON_BIN`: say it defaults to `../venv/bin/python3` when that exists,
  else `python3`.

## Done when

- `cd server && npm test` and `npm run test:nodeps` both run the new file
  and pass.
- `git diff server/config.js` is empty.
