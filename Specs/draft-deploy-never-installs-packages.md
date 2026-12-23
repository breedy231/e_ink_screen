# Draft: the Pi deploy never installs changed packages

Finding F4 of `docs/reviews/2026-09-review.md`, still in the script on
2026-12-23 (read, not run). It is a draft because `NIGHT_SHIFT.md` forbids the
night agent to edit `deploy-*.sh`, and it cannot be tested without the Pi.

## What is wrong

`deploy-to-pi.sh` copies `server/` first, `package.json` included, and only
then compares the Pi's `package.json` with the local one. They are then always
equal, so `npm install` never runs.

Since then `package.json` has moved to node-ical 0.27.7 (2026-12-10), date-fns
4.4.0 (2026-12-10) and canvas 3.2.5 (2026-12-14). Unless somebody ran `npm
install` on the Pi by hand, it still runs the old packages. That is not
known to break anything today: node-ical 0.25.6, the version locked before the
bump, already has the `expandRecurringEvent` that specs 50 and 51 use. But security
fixes do not arrive, tests run on other versions than the Pi, and the first
change that needs a new version or a new package breaks the wall on deploy.

## Check first (by day)

`ssh pi 'cd ~/dashboard-server/server && npm ls node-ical canvas date-fns'`

## Options

1. Fix it by day in one small PR: take the Pi's hash of `package-lock.json`
   before the copy; if it differs from the new one, run `npm ci --omit=dev`
   before the restart, and stop without restarting if that fails.
2. Allow the night agent to change this one script, and check it in the
   morning.

## Recommendation

Option 1, soon. The first real install also brings canvas 2 to 3, so do it
when you can look at the screen afterwards.
