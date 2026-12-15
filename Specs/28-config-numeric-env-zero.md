# 28: A 0 in the environment must not silently become the default

## Problem

`server/config.js` parses numbers as `parseInt(process.env.X, 10) || default`.
`0` is falsy, so `ACTIVE_HOURS_START=0`, `BEDTIME_WINDOW_START=0` and
`BEDTIME_SAFE_LEVEL=0` (turn the bedtime low-battery alert off) are silently
replaced by 7, 21 and 40. Nonsense values (`ACTIVE_HOURS_START=25`, `-3`,
`abc`) are used as-is or become the default with no hint. These three feed the
staleness alert, the bedtime alert and the night screen wake time.

## Scope

- In: `server/config.js`. Add a small helper, for example
  `intInRange(raw, fallback, min, max)`: returns the integer when `raw` parses
  and is within `[min, max]` (0 allowed), otherwise `fallback`. Use it for
  `ACTIVE_HOURS_START` (0-23, default 7), `BEDTIME_WINDOW_START` (0-23,
  default 21) and `BEDTIME_SAFE_LEVEL` (0-100, default 40). Keep the literal
  text `process.env.ACTIVE_HOURS_START` (and the others) in the file, because
  `env-example.test.js` finds variable names by that text. Pass the value in:
  `intInRange(process.env.ACTIVE_HOURS_START, 7, 0, 23)`.
- In: new `server/config.test.js`, appended to the `test` script in
  `server/package.json` (append, do not reorder). `config.js` reads the
  environment at load time, so the test spawns `node -e "console.log(JSON.stringify(require('./config')))"`
  with `child_process.execFileSync`, `cwd: __dirname`, and an explicit `env`
  (start from `{ PATH: process.env.PATH }`, set only the variable under test).
- In: update the comment above these settings in `config.js` if it mentions
  the default only.
- Out: every other setting (`ACTIVE_HOURS_END`, ports, TTLs keep `||`), the
  Kindle `dashboard.conf`, `.env.example` values.

## Behavior to test

| env | wanted |
| :- | :- |
| none set | 7, 21, 40 |
| `ACTIVE_HOURS_START=0` | 0 |
| `BEDTIME_SAFE_LEVEL=0` | 0 |
| `BEDTIME_WINDOW_START=0` | 0 |
| `ACTIVE_HOURS_START=25`, `-1`, `abc`, empty string | 7 |
| `BEDTIME_SAFE_LEVEL=101` | 40 |
| `ACTIVE_HOURS_START=9` | 9 |

Also check that `bedtime-alert.js` and `staleness-alert.js` treat a
`safeLevel`/`activeHoursStart` of 0 correctly when passed in (read them: if one
of them uses `||` or a truthiness check on these values, fix it and add a test
in its existing test file; if not, say so in the commit message).

## Done when

`cd server && npm test` passes (also under `TZ=UTC`), `env-example.test.js`
still passes, and the Python unittest run passes. With the environment unset,
every value is exactly what it was before.
