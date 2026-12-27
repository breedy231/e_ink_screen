# 84: Error texts on `/health` and Discord hide key-like values

Single. Needs nothing. Closes the `NIGHT_TODOS.md` line about
`safeErrorText`.

## True today (reproduced 2026-12-27)

`safeErrorText(new Error('bad key=abc123 token: zzz Bearer qqq'))` in
`server/feed-health.js` returns the text unchanged. It only replaces
`scheme://...`. No real error is known to carry a key; this is a guard, since
the text goes to `/health` and Discord.

## Scope

- In: `safeErrorText`: after the address rule and before the 200 cut:
  - a name ending in `key`, `token`, `secret` or `password` (any case, with
    `_` or `-` parts, quoted or not), then `=` or `:`, then a value: keep the
    name, value becomes `[hidden]`;
  - `Bearer <value>` becomes `Bearer [hidden]`.
- Out: other callers, log lines, other kinds of data.

## Behavior to test (`feed-health.test.js`)

| input has | result |
| :- | :- |
| `key=abc123&x=1` | `abc123` gone, `x=1` stays |
| `TODOIST_API_TOKEN=abc`, `Access-Token: abc`, `"token":"abc"` | `abc` gone |
| `Bearer abc.def` | `abc.def` gone |
| `Unexpected token '<' at position 0` | unchanged |
| `request failed: ECONNRESET`, `returned HTTP 503` | unchanged |
| a 500-character message | still 200 characters |

## Done when

`cd server && npm test` passes, the `NIGHT_TODOS.md` line is gone. Move this
file to `Specs/done/`.
