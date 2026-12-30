# Night shift: e_ink_screen

Repo-specific rules for the unattended night agent (harness lives in
`~/Projects/night-shift`). Read `CLAUDE.md` too. This file wins where they
conflict.

## What this product is

Personal e-ink dashboards. A Raspberry Pi runs a Node server (`server/`) that
renders grayscale PNGs; a jailbroken Kindle Touch (600x800) fetches one every
15 minutes and shows it. Production is `TRMNL_MODE=only`: the server pulls
screens from a TRMNL BYOS instance and the Kindle just displays them. A
second Kindle (kitchen, 1072x1448) is planned. The Kindle scripts in
`kindle/` are POSIX shell for busybox ash, not bash. The e-ink display is
slow, grayscale, and battery powered.

## Check list (all must pass before every commit)

```bash
cd server && npm test                 # the harness runs this
cd server && npm run test:nodeps      # fastest subset; run it first while iterating
cd server && npm run typecheck        # tsc over server/*.js (checkJs)
venv/bin/ruff check .                 # Python lint (config in pyproject.toml)
venv/bin/ruff format --check .        # Python formatting
venv/bin/mypy                         # Python types (the six files in pyproject.toml)
sh -n kindle/*.sh                     # only if you touched a Kindle script
```

Single test file: `cd server && node <name>.test.js` (plain node scripts, no
test framework; they print pass/fail and exit non-zero on failure).

CI (`.github/workflows/ci.yml`) runs lint, `cd server && npm test` and the Python
tests on every pull request: Linux, Node 20, Python 3.12, time zone UTC, no
secrets. The Pi runs Python 3.9. The night
clone runs on macOS in Chicago time. A test must pass on both, so never rely
on the machine's time zone (check date logic with `TZ=UTC node <file>` as
well). Nothing runs `scripts/validate.sh`. A `*.test.js` that is
not in the `test` script of `server/package.json` makes `npm test` fail
(`server/test-script.test.js`).

**Network.** None of the `server/*.test.js` files call the real internet. The
service tests use fixtures (`server/fixtures/`), `mockData`/`useFixtures`, a
local HTTP server on `127.0.0.1:<random port>` (horoscope, trmnl), or a dead
address (`127.0.0.1:1`) to test fallbacks. So `npm test` should pass offline,
as long as the sandbox allows loopback sockets. If a test fails only because
of a socket or DNS error, note it in the report and fall back to
`npm run test:nodeps` (battery, staleness, bedtime, device-alerts tests,
no sockets, no canvas). Never edit a test to make it pass offline.

## Rules

- **Never deploy or touch hardware.** Do not run `deploy-to-pi.sh`,
  `deploy-kindle.sh`, `watch-and-update.sh`, `scripts/setup-*.sh`,
  `scripts/stage-*.sh`, anything in `pi/`, `ssh`, `scp`, `rsync`, or `curl`
  to the Pi/Kindle/BYOS. Production is a manual rsync to `~/dashboard-server`
  on the Pi; nothing here is verified by a deploy. Don't run
  `./scripts/validate.sh` either (it's fine to read it).
- **No secrets.** Don't read, create, or edit `.env` files. `CALENDAR_URL`,
  `TODOIST_API_TOKEN`, CTA keys, the Discord webhook, and `KINDLE_PASSWORD`
  never appear in code, tests, fixtures, or logs. New config goes in
  `server/config.js` with a safe default and a line in `server/.env.example`.
- **Do not fix or rely on rendering output.** node-canvas renders solid black
  on the dev Mac and the real fix is not in this repo. Never "fix" black PNGs,
  never assert on pixel values or image appearance, never commit generated
  PNGs, and don't run `generate-flexible-dashboard.js` to check your work.
  Test the data and layout logic (models, strings, bounds, fallbacks) instead.
- Services follow the fallback chain in CLAUDE.md (API, then cache, then
  expired cache, then fixture/empty). A failed fetch must never produce a
  broken image or a thrown error. Test the fallback path.
- New tests go in a `<module>.test.js` next to the module and must be added
  to the `test` script in `server/package.json` (append, don't reorder).
  Tests must be deterministic: pass `now` and the time zone explicitly
  (`America/Chicago`), use temp cache dirs, never the real `cache/`.
- Dates are local (Chicago), not UTC; see `local-date.js` and the UTC-date
  regression tests.
- E-ink constraints (CLAUDE.md, `DASHBOARD_LAYOUTS.md`): 600x800 portrait
  grayscale, no alpha, pure black on white, no gradients, fonts 14px minimum
  and bold preferred, sans-serif. TRMNL tiles are 800x480 landscape and are
  rotated for the Kindle. Don't add per-pixel or animated effects.
- Kindle scripts: POSIX `sh` only. No `[[ ]]`, arrays, `source`,
  `pipefail`, process substitution, `command -v`, `head -c`,
  `grep -E`. Don't change `UPDATE_INTERVAL` (900) or
  `TRMNL_CACHE_TTL_MS` unless a spec says so; they were tuned by hand.
- Don't edit `hardware/`, `pi/`, `deploy-*.sh`, `SECURITY_ROTATION.md`, or
  `.claude/`. Don't touch `venv/` or `server/node_modules/`.
- Daytime-only, skip tonight: viewing a render on the real Kindle,
  `trmnl:preview`/`trmnl:serve`, curl on the Pi's `/api/*` or `/health`,
  BYOS recipe edits (`BYOS_RECIPES.md`), `.env` changes on the Pi,
  "verify after deploy" steps. If a spec needs one, finish the
  code, say in the commit message what to check in the morning.

## Reviewer focus

- **designer**: glanceable from across the room; high contrast, grayscale
  only, big type, nothing under 14px, no dense tables; works rotated; empty
  and fallback states still read as intentional, not broken.
- **domain-expert**: Chicago local time and DST edges, CTA/transit and
  Todoist "today" semantics, Kindle quirks (busybox, no ICMP, radio state),
  and that the fallback chain behaves the same for existing data.
- **performance**: battery is the budget. Fewer fetches, longer cache TTLs,
  no work per request that can be done once per poll, and nothing that keeps
  the Kindle radio on or shortens the 15-minute cadence. Server-side
  renders should stay cheap on a Pi.
