# Draft: the Pi deploy never installs changed packages

Finding F4 of `docs/reviews/2026-09-review.md`, still in the script on
2026-12-23 (read, not run). It is a draft because `NIGHT_SHIFT.md` forbids the
night agent to edit `deploy-*.sh`, and it cannot be tested without the Pi.

## What is wrong

`deploy-to-pi.sh` copies `server/` first, `package.json` included, and only
then compares the Pi's `package.json` with the local one. They are then always
equal, so `npm install` never runs.

Checked on the Pi on 2026-12-23 with `npm ls`: node-ical 0.27.7 and date-fns
4.4.0 are current, so somebody or something installed them. canvas is 2.11.2,
but `package.json` wants 3.2.5 (bumped 2026-12-14). That is not known to break
anything today. But security fixes do not arrive by deploy, tests run on
another canvas than the Pi, and the first change that needs a new package
breaks the wall on deploy.

## Options

1. Fix it by day in one small PR: take the Pi's hash of `package-lock.json`
   before the copy; if it differs from the new one, run `npm ci --omit=dev`
   before the restart, and stop without restarting if that fails.
2. Allow the night agent to change this one script, and check it in the
   morning.

## Recommendation

Option 1, soon. The first real install also brings canvas 2 to 3, so do it
when you can look at the screen afterwards.
