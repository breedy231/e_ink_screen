- NIGHT_SHIFT.md:29,32 say CI has "no Pillow" and "nothing runs Python tests"; after spec 11 CI installs server/requirements.txt and runs `unittest discover -s server -p "test_*.py"`. Update those lines (night agent does not edit its own rules file).
- NIGHT_TODOS: `python3 -m unittest discover -s server -p "test_*.py"` errors locally with `No module named 'PIL'` (test_optimize_for_eink, test_trmnl_preview), before and after spec 30; CI installs requirements so it passes there.
- server/dashboard-engine.js:1158: `temperature || '--°'` never falls back now that the weather service gives 'N/A' (truthy); check that 'N/A' fits the 100px header zone on a real render.
server/pokemon-service.js:108 raw sprite file name ignores spriteType, so switching pixel/artwork reuses the wrong raw file (and the optimized one)
server/pokemon-service.js:~182 optimizeForEink builds a shell string for exec; execFile would let the 30s timeout kill Python itself, not just sh
server/http-get.js redirect: an https-to-http downgrade is followed (only the configurable horoscope feed URL could hit it)
server/feed-alert.js:29 says weather is asked once a night, but under TRMNL_MODE=only the native layouts are not rendered and there is no /api/weather route: check /health feeds.weather on the Pi; the weather MIN_FAILURES rule may never fire
- server/local-dashboard-server.js:488 render health is one global record: a failed or good ?device=kitchen render counts against the v0 wall; spec 82's "Dashboard cannot draw" alert now fires on it too (a broken kitchen render alerts as if the v0 wall were down); decide per-device (needs Brendan).
- server/feed-health.js:27 safeErrorText only hides scheme:// addresses; an error text with a bare host/path (no scheme) would reach /health.
- server/feed-health.js:27 (safeErrorText): strips only scheme:// addresses, so file paths in Python/OS error text (optimizer reason from spec 81) show on /health; consider stripping absolute paths.
