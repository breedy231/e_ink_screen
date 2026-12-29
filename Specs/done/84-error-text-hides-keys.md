# 84: Error texts on `/health` and Discord hide key-like values

Single. Needs nothing. Closes the `NIGHT_TODOS.md` line about
`safeErrorText`.

## True today (reproduced 2026-12-27)

`safeErrorText(new Error('bad key=abc123 token: zzz Bearer qqq'))` in
`server/feed-health.js` returns the text unchanged. It only replaces
`scheme://...`. No real error is known to carry a key; this is a guard, since
the text goes to `/health` and Discord.

## Scope

- In: `safeErrorText`: after the address rule and before the 200 cut, in this
  order (the other way round, `token: Bearer abc` keeps `abc`):
  1. `Bearer <value>` becomes `Bearer [hidden]`;
  2. `key`, `token`, `secret` or `password` (any case, also as the end of a
     longer name), an optional quote, then directly `=` or `:`, optional
     spaces, then a value: keep the name, the value becomes `[hidden]`. A
     quoted value goes up to its closing quote; any other up to a space, `&`,
     `,`, `;` or quote. Do not match the front part of the name (`[\w-]*key` is
     slow on long text).
- Keep only the first 2000 characters before any rule runs: the address rule is
  very slow on a long run of letters (400,000 took over a minute).
- Out: other callers, log lines, other kinds of data.

## Behavior to test (`feed-health.test.js`)

| input has | result |
| :- | :- |
| `key=abc123&x=1` | `abc123` gone, `x=1` stays |
| `TODOIST_API_TOKEN=abc`, `Access-Token: abc`, `"token":"abc def"` | `abc` and `def` gone |
| `Bearer abc.def`, `token: Bearer abc.def` | `abc.def` gone |
| `Unexpected token '<' at position 0`, `Unexpected token : in JSON at position 5` | unchanged |
| `request failed: ECONNRESET`, `returned HTTP 503` | unchanged |
| a 500-character message | still 200 characters |
| 400,000 letters `a` | 200 characters, within 1 s |

## Done when

`cd server && npm test` passes, the `NIGHT_TODOS.md` line is gone. Move this
file to `Specs/done/`.
