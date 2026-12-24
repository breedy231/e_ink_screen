- NIGHT_SHIFT.md:29,32 say CI has "no Pillow" and "nothing runs Python tests"; after spec 11 CI installs server/requirements.txt and runs `unittest discover -s server -p "test_*.py"`. Update those lines (night agent does not edit its own rules file).
- NIGHT_TODOS: `python3 -m unittest discover -s server -p "test_*.py"` errors locally with `No module named 'PIL'` (test_optimize_for_eink, test_trmnl_preview), before and after spec 30; CI installs requirements so it passes there.
- server/todoist-service.js:213 a parse failure on a fresh API response is logged as "Todoist API failed" (same as a network error); cosmetic.
- server/fitness-service.js, rss-service.js, todoist-service.js, transit-service.js: `tryParse` and the cache/expired-cache chain are copied four times; extract one shared helper.
- server/render-utils.js:93 still has its own copy of the day-of-year formula; switch getDailyQuote to `dayOfYear` from local-date.js.
- server/dashboard-engine.js:1158: `temperature || '--°'` never falls back now that the weather service gives 'N/A' (truthy); check that 'N/A' fits the 100px header zone on a real render.
- server/rss-service.js getRssData (fresh-cache branch): an `rss_cache.json` holding `{}` written before spec 49 is still served as `cache` until RSS_CACHE_TTL_MS expires; self-heals, no code needed unless wanted.
- server/pokemon-selector.js:174,241,399 holiday lookup uses `this.timezone` (Chicago) but the seed uses the machine's zone; they only agree when the server runs in Chicago time (spec 58 test passes `timezone` explicitly to dodge it).
- server/pokemon-service.test.js:130,135 'Holiday name is Halloween/Christmas' fail under `TZ=Asia/Tokyo` (parse `new Date('2025-10-31T12:00:00')` in machine zone vs Chicago selector zone); pass on Chicago and UTC.
- server/fitness-service.js:46, server/transit-service.js:57: with http-get's 2x deadline a cut reply in a parallel batch can take up to 60 s (fitness) / 30 s (transit) before the cache fallback runs; consider deadlineMs (domain-expert note, spec 60)
server/pokemon-service.js:108 raw sprite file name ignores spriteType, so switching pixel/artwork reuses the wrong raw file (and the optimized one)
server/pokemon-service.js:~182 optimizeForEink builds a shell string for exec; execFile would let the 30s timeout kill Python itself, not just sh
server/http-get.js redirect: an https-to-http downgrade is followed (only the configurable horoscope feed URL could hit it)
