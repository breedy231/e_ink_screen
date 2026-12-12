# DRAFT: Kindle charging-status clamp (needs the source lines)

**Question for Brendan:** the branch `origin/claude/kindle-discord-battery-notifs-8d9wxx`
that holds the ~6-line clamp does not exist on `origin` any more (`git fetch`
then `git ls-remote origin` lists only `main`, `night/2026-12-11`,
`specs/17-battery-alert-tries`, `claude/kitchen-screen` and a dependabot
branch; no local copy either). I cannot quote the lines to port, and I will
not rewrite them from memory. Where is the clamp now (a commit hash, a
local branch, a stash)? Paste or point at it, and this becomes a ready spec.

## What I verified on `origin/main`

- `kindle/fetch-dashboard.sh` lines 332-341 take `isCharging` from
  `lipc-get-prop com.lab126.powerd isCharging` and append whatever it prints,
  or the word `unknown`, as `&charging=...` on the dashboard URL.
- `kindle/dashboard-loop.sh` line 196 already clamps the same value for the
  night screen: `case "$charging" in 0|1) url="${url}&charging=${charging}" ;; esac`.
- The server only treats `charging === '1'` as charging (`battery-alert.js`
  `evaluate`), so `unknown` and any junk already count as "not charging".
  A clamp would stop junk reaching the URL; it would not change an alert.

## Likely shape once the lines are known

Port the clamp into `fetch-dashboard.sh` in busybox ash (no `[[ ]]`, no
bashisms), check with `sh -n kindle/*.sh`. Not testable by `npm test`; the
night agent can only run `sh -n` on it. Write it to leave `charging` off the
URL when the value is not `0` or `1`, unless the source lines say otherwise.
