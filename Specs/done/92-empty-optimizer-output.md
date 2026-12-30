# 92: An empty optimizer result never reaches the Kindle

Single. Needs spec 85 (same files and tests). Closes the `NIGHT_TODOS.md` line
about an optimizer that exits 0 with an empty output file.

## True today (read)

In the `close` handler of `optimizeForEink` (`server/generate.js`), exit 0
with a 0-byte output file resolves with the empty buffer. The server sends it
as the dashboard with HTTP 200. Spec 81 only reports it on `/health`.

## Scope

- In: that branch resolves with the original buffer, logs one WARN, and still
  reports `{ ok: false, reason: 'empty output file' }`. Fix the doc comment.
- Out: checking the PNG's content, other branches.

## Behavior to test (`generate.test.js`, fake optimizer)

Exit 0 with an empty output file: the result equals the input (fails today),
`onResult` is called once with that reason, no temp files left.

## Done when

`cd server && npm test` and `npm run lint` pass, the `NIGHT_TODOS.md` line is
gone. Move this file to `Specs/done/`.
