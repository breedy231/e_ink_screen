# 88: Task names lose their Markdown marks

Project F, step 3. Needs nothing.

## True today (reproduced 2026-12-28)

Todoist task text is Markdown. `parseTasks` passes it through, so the wall
shows `[Pay bill](https://example.com/a) **now**`, and the tile cuts it at 34
characters, mostly address.

## Scope

- In: a pure helper in `server/todoist-service.js`, applied to `content` in
  `parseTasks`: `[text](address)` becomes `text`; `**text**`, `~~text~~` and
  `` `text` `` become `text`.
- Leave single `*` and `_` alone (file names, `2 * 3`). If the result is
  blank, keep the original. A non-string `content` stays as it is.
- The patterns must be linear on long input (no nested repeats); Todoist
  allows long content.
- Out: project names, the recipes.

## Behavior to test

| in | out |
| :- | :- |
| `[Pay bill](https://example.com/a) **now**` | `Pay bill now` |
| `[a](u) and [b](u)` | `a and b` |
| `fix my_file_name, 2 * 3` | unchanged |
| `[draft] (later)` | unchanged |
| `****` | unchanged |
| 100,000 `[` characters | returns within 1 s |

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
