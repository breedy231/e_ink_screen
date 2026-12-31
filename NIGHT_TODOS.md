- NIGHT_SHIFT.md:29,32 say CI has "no Pillow" and "nothing runs Python tests"; after spec 11 CI installs server/requirements.txt and runs `unittest discover -s server -p "test_*.py"`. Update those lines (night agent does not edit its own rules file).
- NIGHT_TODOS: `python3 -m unittest discover -s server -p "test_*.py"` errors locally with `No module named 'PIL'` (test_optimize_for_eink, test_trmnl_preview), before and after spec 30; CI installs requirements so it passes there.
- server/dashboard-engine.js:1158: `temperature || '--°'` never falls back now that the weather service gives 'N/A' (truthy); check that 'N/A' fits the 100px header zone on a real render.
server/pokemon-service.js:108 raw sprite file name ignores spriteType, so switching pixel/artwork reuses the wrong raw file (and the optimized one)
server/pokemon-service.js:~182 optimizeForEink builds a shell string for exec; execFile would let the 30s timeout kill Python itself, not just sh
server/http-get.js redirect: an https-to-http downgrade is followed (only the configurable horoscope feed URL could hit it)
server/feed-alert.js:29 says weather is asked once a night, but under TRMNL_MODE=only the native layouts are not rendered and there is no /api/weather route: check /health feeds.weather on the Pi; the weather MIN_FAILURES rule may never fire
- server/feed-health.js safeErrorText: an error text with a bare host (no scheme) would reach /health (file paths: spec 107).
- server/dashboard-engine.js:1725 ctx.textRenderingOptimization is not a node-canvas property (not in its typings); the assignment is probably a no-op. Spec 95 left it and put a @ts-expect-error on it; decide whether to delete the line.
- server/feed-cache.js expired cache has no age limit: after a long outage CTA countdowns all drop ("No departures right now") and a calendar cache over 7 days old can show empty days; both look like real quiet, not a failure.
- NIGHT_SHIFT.md:68 says the fallback chain ends in "fixture/empty"; Todoist and Calendar now end in an "unavailable" placeholder (specs 99, 100).
- server/feed-cache.js:7-9 header says "the service then picks its fixture"; Todoist now returns a "Tasks unavailable" placeholder instead (spec 100).
- server/weather-service.js:266 the formatter reports `source: 'error'` for an unavailable feed, so the native weather widget (dashboard-engine.js:830) would print "Source: error" and generate.js logs "error source"; consider hiding it or passing the real source (spec 101 kept the shape).
