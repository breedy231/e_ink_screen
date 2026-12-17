# 27: Tests for render-utils, and no crash when quotes.json is unusable

## Problem

`server/render-utils.js` holds the shared drawing helpers (`roundTimeToNearest`,
`getWeatherSymbol`, `truncateText`, `wrapText`, `getDailyQuote`, `batteryIcon`)
used by most screens. No test file covers it. One real gap:
`getDailyQuote()` does `quotes[dayOfYear % quotes.length]`. If `quotes.json`
parses but is an empty array, or is not an array (for example `{}`), the result
is `undefined` (or `NaN` index) and the Quote component then reads
`q.text` on `undefined` and throws, which would blank the whole render. Only a
missing or unparseable file currently gets the placeholder quote.

## Scope

- In: new `server/render-utils.test.js` (plain node script, `check`/`assert`
  helper style like `word-clock.test.js`, exit 1 on failure), appended to the
  `test` script in `server/package.json` (append, do not reorder).
- In: one small change in `getDailyQuote`: when the parsed value is not a
  non-empty array, return the same placeholder object the read-error branch
  returns (`{ text: 'Add quotes to server/quotes.json', author: '', source: '' }`).
  To make this testable without touching the real file, give the function an
  optional second argument `quotesPath = path.join(__dirname, 'quotes.json')`.
  Default behaviour and the quote picked for any date must not change.
- Out: the time zone of the day-of-year calculation (it uses the machine's
  local time; see `Specs/draft-quote-timezone.md`), the contents of
  `quotes.json`, any component drawing code.

## Behavior to test

Build every `Date` with the local-time constructor (for example
`new Date(2026, 0, 15, 12, 0)`), so the tests pass in both Chicago and UTC.

| case | wanted |
| :- | :- |
| `roundTimeToNearest` 3:40 and 3:28, 15 min | 3:30 and 3:15 (floor, not nearest); default interval is 15 |
| `getWeatherSymbol('rain')`, `('nope')`, `(undefined)` | `☂`, `?`, `?` |
| `truncateText` with a fake ctx whose `measureText` returns `{ width: text.length * 10 }` | unchanged when it fits; ends in `...` and fits `maxWidth` when not; never loops forever on a very small `maxWidth` |
| `wrapText` with the same fake ctx | breaks on spaces, a single word longer than the width stays on one line, empty string gives `[]` |
| `getDailyQuote` with a temp `quotes.json` of 3 entries | same day gives same quote; consecutive days walk the list and wrap around |
| temp file with `[]`, with `{}`, with `not json`, and a path that does not exist | placeholder object each time, no throw |
| `getDailyQuote()` with the real file | returns an object with a non-empty `text` |
| `batteryIcon` at 0, 10, 11, 25, 26, 50, 51, 75, 76, 100 | the thresholds in the source (`▁ ▁ ▃ ▃ ▅ ▅ ▇ ▇ █ █`) |

Use a temp dir from `os.tmpdir()` for the quote files.

## Done when

`cd server && npm test` passes (also with `TZ=UTC node render-utils.test.js`),
and `python3 -m unittest discover -s server -p "test_*.py"` passes. The only
production change is the guard and the optional path argument.
