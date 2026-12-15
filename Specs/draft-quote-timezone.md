# DRAFT: Daily quote and Pokemon seed use the machine's time zone

**Question for Brendan:** What is the time zone setting of the Raspberry Pi
(`timedatectl`)? If it is America/Chicago, nothing is wrong and this can be
dropped. If it is UTC, the daily quote and Pokemon seed roll over at 6-7 pm
Chicago time instead of midnight, and fixing it changes which quote or Pokemon
shows from that evening on (visible change, so the owner decides).

## Where

- `server/render-utils.js` `getDailyQuote`: `now.getFullYear()` and the
  day-of-year from `now - new Date(year, 0, 0)` are machine-local.
- `server/pokemon-selector.js` (line with `dayOfYear` / `seed`) and
  `server/pokemon-service.js` (`dayOfYear`): same pattern.

## Wanted if approved

Compute the year and day-of-year from `localDateIso(now, config.TIMEZONE)`
(`server/local-date.js`), with `now` and the zone injectable, and tests that
pin 11 pm Chicago and 1 am UTC the next day to the same quote. CI runs in UTC
and the night clone in Chicago, so tests must pass in both.
