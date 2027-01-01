# 106: the night screen keeps numbers that are part of an event title

## Goal

`stripTrailingTime` in `server/night-screen.js` removes a trailing number that equals the start hour, even with no minutes
and no am/pm: `Meet at Gate 9` at 9:00 AM is drawn as `Meet at Gate`. It also ignores am/pm: `Call 9pm` at 9:00 AM becomes
`Call`. Both were checked by running `buildNightModel` on 2026-12-30.

## Scope

- `stripTrailingTime` only: strip the trailing text only when it has minutes (`9:00`) or an am/pm mark (`9am`, `9 pm`),
  and, when it has a mark, the mark matches the AM/PM of the event's time. Hour and minute must match as today.
- A bare `Tuning 9` is then kept. That is intended.
- Out: the calendar service, the BYOS calendar tile.

## Tests (`server/night-screen.test.js`)

- `Meet at Gate 9` at `9:00 AM` is unchanged; `Call 9pm` at `9:00 AM` is unchanged (both fail today).
- `Haircut 3pm` at `3:00 PM`, `Haircut 3 PM`, `Tuning 9:00` and `Piano spa day 10:00` are still stripped.
- The existing cases (`Route 66`, `Day 2`) still pass.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
