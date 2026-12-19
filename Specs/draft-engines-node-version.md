# DRAFT: bump `engines.node` in server/package.json?

**Question for Brendan:** `server/package.json` says `"node": ">=14.0.0"`, but
ESLint 10 (dev only) needs Node 20.19 or newer. What Node version does the Pi
run? If it is 20.19+ (or you do not mind npm warning on the Pi), the spec is
one line: set `engines.node` to `>=20.19.0`. If the Pi is older, leave it and
note that lint only runs in CI.

Why it needs a decision: `engines` is shown to the Pi's `npm install`, and a
newer floor could print warnings (or fail with `engine-strict`) on a deploy.
Night shift cannot check the Pi.

Not numbered, so night shift ignores it.
