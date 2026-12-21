# 45: Daily quote: skip unusable entries in quotes.json

## Problem

`server/render-utils.js` `getDailyQuote` (lines 79-96) guards a missing or
empty file but returns `quotes[dayOfYear % quotes.length]` as it is. If the
entry picked for the day is `null`, a string, or has no text, then
`dashboard-engine.js` `wrapText(ctx, quote.text, ...)` (~line 479) throws on
`undefined.split` and the whole render fails (checked: an entry `null` makes
`quote.text` throw; `wrapText` calls `text.split`). A missing `author` prints
`— undefined` (line ~487 and ~1280). The real `quotes.json` has 30 good entries
today, so this only bites after a hand edit with a typo, but the file is hand
edited and the failure would hit on one day only, which is hard to find.

## Scope

In:
- `server/render-utils.js` `getDailyQuote`: after the array check, keep only
  usable entries: an object (not null, not an array) whose `text` is a
  non-empty string after trim. If none are usable, return the placeholder as
  today. Pick from the usable list with the same day-of-year index. For a
  chosen entry, return `{ ...entry, author, source }` where `author` and
  `source` are the entry's value when it is a string, else `''`. An entry that
  is already complete must come back deeply equal to what it is today (the
  existing tests 5 and 7 stay untouched and pass). Do not change the
  day-of-year code.
- `server/render-utils.test.js` (existing, in `npm test`): add a test after
  Test 6, same style (temp file via the existing `writeQuotes`):
  1. `[null, 5, 'x', {}, {text: ''}, {text: '   '}, {text: 'Good', author: 'A'}]`
     gives `{ text: 'Good', author: 'A', source: '' }` on any day.
  2. `[null, {}]` gives the placeholder.
  3. `[{text: 'T', author: 7}]` gives `{ text: 'T', author: '', source: '' }`.
  Keep to local-field dates (`new Date(2026, 5, 10, 12, 0)`) as the other cases do.

Out of scope: the Quote components, the day-of-year code, how the dash before
an empty author looks, `quotes.json` content (do not edit it).

## Done when

`cd server && node render-utils.test.js` passes (also `TZ=UTC`), `npm test`
passes. Move this file to `Specs/done/`.
