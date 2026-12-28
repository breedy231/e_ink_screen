- NIGHT_SHIFT.md:29,32 say CI has "no Pillow" and "nothing runs Python tests"; after spec 11 CI installs server/requirements.txt and runs `unittest discover -s server -p "test_*.py"`. Update those lines (night agent does not edit its own rules file).
- NIGHT_TODOS: `python3 -m unittest discover -s server -p "test_*.py"` errors locally with `No module named 'PIL'` (test_optimize_for_eink, test_trmnl_preview), before and after spec 30; CI installs requirements so it passes there.
- server/dashboard-engine.js:1158: `temperature || '--°'` never falls back now that the weather service gives 'N/A' (truthy); check that 'N/A' fits the 100px header zone on a real render.
- server/fitness-service.js:46, server/transit-service.js:57: with http-get's 2x deadline a cut reply in a parallel batch can take up to 60 s (fitness) / 30 s (transit) before the cache fallback runs; consider deadlineMs (domain-expert note, spec 60)
server/pokemon-service.js:108 raw sprite file name ignores spriteType, so switching pixel/artwork reuses the wrong raw file (and the optimized one)
server/pokemon-service.js:~182 optimizeForEink builds a shell string for exec; execFile would let the 30s timeout kill Python itself, not just sh
server/http-get.js redirect: an https-to-http downgrade is followed (only the configurable horoscope feed URL could hit it)
server/feed-health.js:safeErrorText only strips scheme://... text; a bare key/token in an error message (e.g. a `key=...` fragment from a parser error in http-get.js:183) would reach /health and the feed-failing Discord alert
server/feed-alert.js:29 says weather is asked once a night, but under TRMNL_MODE=only the native layouts are not rendered and there is no /api/weather route: check /health feeds.weather on the Pi; the weather MIN_FAILURES rule may never fire
server/local-dashboard-server.js:logRetry give-up text mentions "bedtime window closed", misleading for feed alerts
- server/local-dashboard-server.js:~500 a stranger's ?battery=/&charging= now feed the shared bare cache entry (battery is not in the key), so for up to 60s the desk Kindle could be served a picture drawn with it (only when the layout shows battery); consider ignoring deviceStats for unknown devices (spec 72 review)
- server/local-dashboard-server.js:488 render health is one global record: a failed or good ?device=kitchen render counts against the v0 wall; decide per-device before spec 82 alerts on it.
- server/feed-health.js:27 safeErrorText only hides scheme:// addresses; an error text with a bare host/path (no scheme) would reach /health.
