# DRAFT: a 200 reply that is not real data should keep the cache

**Question for Brendan:** Todoist, FitLocal and the RSS digest can get an HTTP
200 whose body is not real data (`{error: ...}`, `{}`). Today it parses to an
empty result, is marked `source: 'api'`, and overwrites a good cache. The
screen then shows "nothing due" or blank fitness data instead of the last good
data. Fix: treat a body without the expected field as a failed fetch, so the
chain falls to cache. The expected fields would be Todoist `results` array,
fitness a `nutrition` object or `recovery.muscles` array, RSS a `themes` array.

Decision needed: is a genuinely empty answer (a real "no tasks today") ever
sent as a body without `results`? I believe not, but I cannot check the live
API from here. If you say yes, I will turn this into one spec per service.

Not numbered, so night shift ignores it.
