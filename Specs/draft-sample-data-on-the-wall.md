# Draft: what a tile shows when there is no real data at all

The calendar half of this question is already in
`draft-calendar-failure-fallback.md`. This is the rest. One answer can settle
both.

## The question

With no cache (first start, or the cache folder was deleted) and a failed
fetch, or with no key set, these end in sample data that looks real:

| tile | what it shows (checked 2026-12-23) |
| :- | :- |
| weather (night screen, fallback layout) | 73°F now, 68° / 61° tomorrow |
| Todoist | "Reply to Sarah re: API contract" and others |
| CTA bus and train | Red Line in 3 and 12 minutes (and buses) |
| FitLocal, RSS | the numbers and headlines in `server/fixtures/` |

Only the unused horoscope recipe marks it, with a SAMPLE badge. After Project A
a half-written cache file no longer causes this, so it becomes rare.

## Options

1. Leave it.
2. Never show sample data on the real server. The feed returns its normal
   shape with empty lists; weather reads "N/A" and the night screen says
   "Forecast unavailable", which it already can. Sample data stays for
   `--mock` and previews. Server only, no recipe change. Weakness: an empty
   Todoist tile says "All clear."
3. Keep sample data and add a SAMPLE badge to every recipe, as horoscope has.
   Needs recipe pushes to BYOS by hand and a look at the real screen.

## Recommendation

Option 2, for the calendar too. With the alerts of specs 66-69 you also hear
about it. The "All clear." wording could then become "Tasks unavailable" as a
small recipe change by day.
