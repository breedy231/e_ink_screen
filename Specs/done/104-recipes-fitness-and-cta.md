# 104: Fitness recipe survives a zero target; Fitness and CTA recipes can say "unavailable"

## Goal

Every Fitness recipe size divides by `data.nutrition.calories.target` (and `full` and `half_vertical` by the protein
target). `parseData` in `server/fitness-service.js` gives target 0 when FitLocal sends no calories or protein, so the
template divides by zero.

The server cannot yet stop sending sample data for Fitness and CTA (see the two drafts): today's recipes would read the
empty reply as a real state. These recipe lines must be on BYOS first.

These files are not deployed by the merge. Brendan pushes them to BYOS by hand (`byos-recipes/README.md`).

## Scope

In `byos-recipes/`, every size of each tile:

- `fitness/*.liquid`: compute each percentage only when its target is greater than 0, else use 0; print `-` in place of a
  target that is not greater than 0. When `data.source == 'unavailable'`, show only the heading and
  `Fitness unavailable`.
- `cta/*.liquid`: when `data.rail.source == 'unavailable'`, show `Trains unavailable` in place of the rail line rows; when
  `data.bus.source == 'unavailable'`, show `Buses unavailable` in place of the bus stop rows. Show the
  `No departures right now` line only when neither source is `unavailable`.
- Same style as the text around it. No layout changes beyond these lines.
- Out: Todoist, Calendar and RSS (specs 99, 100, 103 need no recipe change), weather, horoscope, server code, pushing
  anything.

## Tests (new `server/byos-recipes.test.js`, added to the `test` script in `server/package.json`)

There is no Liquid engine here and none may be added, so check the text of the files:

- every Fitness file contains a `data.source == 'unavailable'` branch; every CTA file contains both the
  `data.rail.source` and `data.bus.source` branches;
- in every Fitness file, each `divided_by: data.nutrition.<x>.target` comes after an
  `{% if data.nutrition.<x>.target > 0 %}`;
- in each file the number of `{% if` equals the number of `{% endif %}`, and `{% unless` equals `{% endunless %}`.

Say in the commit message that the recipes were not rendered and need a push by hand.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
