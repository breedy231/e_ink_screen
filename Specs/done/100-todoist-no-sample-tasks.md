# 100: never show made-up tasks, and never show a failure as "All clear"

## Goal

With no token, or a failed fetch and no usable cache, `getTodoistData` in `server/todoist-service.js` returns the tasks in
`server/fixtures/todoist/`. The wall shows invented tasks as if they were real. Decided: never show sample data.

An empty task list is not enough: every BYOS Todoist recipe prints `All clear.` for it, and the `half_horizontal` and
`half_vertical` sizes do not print `context` at all. The recipes on BYOS are not deployed by the merge, so the reply itself
must make the **unmodified** recipes say the tasks are unavailable.

## Scope

- `getTodoistData`: when `useFixtures` is false and `loadFeed` gives no value, return
  - `tasks: [{ content: 'Tasks unavailable', project: null, priority: 4, time: null, isOverdue: false }]`
    (every size prints `content`; keep it 20 characters or fewer, the `quadrant` cut);
  - `counts: { overdue: 0, today: '?', total: 0 }`. `today` is only printed, so `?` is safe. `overdue` and `total` must
    stay numbers: the recipes compare them;
  - `context: 'unavailable'`, `source: 'unavailable'`, `_timestamp`.
- Cached data, fresh or expired, is still used before this.
- `useFixtures: true` still returns the fixture.
- Update the file's header comment, and the "Unset = ... fixtures" comments for Todoist in `server/config.js` and
  `server/.env.example`.
- Out: recipes, `parseTasks`, the cache chain.

## Tests (`server/todoist-service.test.js`)

- No token and no cache: exactly the one `Tasks unavailable` task, the counts above, `source` `unavailable` (fails today).
- Failed fetch or bad body with no usable cache: same. Update the tests that expect `fixture` there.
- Failed fetch with a good old cache still serves the cache.
- A good reply with nothing due still has `tasks: []` and numeric counts.
- `useFixtures` still gives `fixture`.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
