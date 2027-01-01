# 107: error texts do not show file paths

## Goal

`safeErrorText` in `server/feed-health.js` hides `scheme://` addresses and key-like values, but not file paths. Python and
Node errors (the optimizer reason on `/health`, the "Last error" field in Discord) can carry full paths from the Pi.

## Scope

- `safeErrorText`: replace an absolute path that starts with `/home/`, `/Users/`, `/tmp/`, `/var/`, `/private/`, `/opt/` or
  `/usr/` with `[path]/<last part>` (the file name stays, the folders go), where the path ends at the next space, quote,
  comma, semicolon, colon or `)`. Match only where the path does not follow a letter, digit, `_`, `.` or `-`. Run it after the address rule and
  before the cut to 200 characters. Keep the regex linear.
- Other slashes stay: `/tasks/filter`, `/recovery-summary`, `and/or`.
- Out: log lines on the Pi (they keep the full path, for debugging), host names without a scheme.

## Tests (`server/feed-health.test.js`)

- `No such file or directory: '/home/pi/x/temp/a.png'` becomes `... '[path]/a.png'` (fails today).
- A `/Users/...` path and a `/tmp/...` path lose their folders; `/home/pi/s/x.js:12:5` becomes `[path]/x.js:12:5`.
- `Todoist /tasks/filter returned no results array` is unchanged.
- A `https://` address still becomes `[url]`, not `[path]`.
- A 2000-character run of slashes and letters returns quickly.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
