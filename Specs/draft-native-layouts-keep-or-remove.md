# Draft: keep, split, or remove the old portrait layouts

## The question

`server/dashboard-engine.js` is 1,683 lines. With `TRMNL_MODE=only`, the wall
uses two of its 13 components: `trmnl` and `night`. The others, with the
Pokemon code (about 780 lines of service and selector plus the data file) and
the quotes, are drawn only by `wild-swiss`, when BYOS has no screen at all, or
when someone opens `?layout=...` by hand. The 2026-09 review (F19) proposed
removing them; nothing records your answer.

It matters because upkeep still goes there: specs 20, 35, 42, 45, 58, 61 and
73 are all for code that the wall normally never shows.

## Options

1. **Keep** everything as it is.
2. **Split** the file into one file per component. No behavior change, easier
   to read, but it is work on code that is mostly unused.
3. **Remove** the unused layouts, components, Pokemon and quotes, after a git
   tag. A one-component landscape page ("No screen from BYOS since 2:15 PM")
   replaces `wild-swiss` as the fallback. `night`, `trmnl` and
   `weather-service.js` stay.

## Recommendation

Option 3 if you do not miss the daily Pokemon and the quotes. If you want them
back on the wall one day, option 1. Option 2 only makes sense together with a
plan to use them.
