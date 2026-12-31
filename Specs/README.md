# Specs

Work queue for the night shift (see `NIGHT_SHIFT.md`). The agent takes specs
in filename order, one commit each, and moves finished ones to `done/`.

- `NN-short-name.md`: ready. The agent will pick it up tonight.
- `draft-*.md`: not ready. The agent ignores it.

A good spec says: the goal, what's in and out of scope, behavior including
edge cases, and how to know it's done. The more `CLAUDE.md` and
`NIGHT_SHIFT.md` already explain, the shorter a spec can be.

## Projects in the queue (written 2026-12-23)

A merged night deploys to the Pi by itself, so the server must work after
every single step. If a step cannot be finished, skip the later steps that
name it under "Needs", and go on with the ones that do not.

### Project A: feeds that cannot hang, lose their cache, or show old minutes (59-65)

Why: the fetch code and the cache chain are copied across the services, and
the copies share the same faults. The worst one freezes the wall: when the
connection to BYOS drops in the middle of a reply, the server never fetches a
screen again until it is restarted.

| step | what | needs |
| :- | :- | :- |
| 59 | `http-get.js` with a deadline; TRMNL uses it (the freeze) | - |
| 60 | weather, transit, Todoist, FitLocal, RSS use it | 59 |
| 61 | horoscope and Pokemon sprites use it | 59 |
| 62 | calendar: timeout, one bad event, no address in the log | - |
| 63 | `feed-cache.js`; Todoist, FitLocal, RSS use it | 59, 60 |
| 64 | transit, weather, calendar, horoscope use it | 63 |
| 65 | transit: cached countdowns keep counting down | 64 |

### Project B: tell Brendan when a feed is broken (66-69)

Why: the server watches the Kindle and BYOS, but nothing watches the data. A
dead token shows old or sample data with no sign of it.

| step | what | needs |
| :- | :- | :- |
| 66 | record the state of each feed | 63, 64 |
| 67 | show it, and each Kindle's last fetch, on `/health` | 66 |
| 68 | decide when an outage deserves an alert | 66 |
| 69 | send the Discord message | 67, 68 |

### Single specs (70-74)

Independent of each other and of the projects: 70 optimizer deadline, 71
weather without a temperature, 72 junk query parameters, 73 one time zone for
the daily Pokemon, 74 every test file is run.

## Batch of 2026-12-27 (75-84): a bad deploy or a blank wall is not quiet

From 23 to 26 December night deploys failed and the Pi ran old code. This set
makes that kind of thing show up. It does not change `deploy-to-pi.sh` (see
`draft-deploy-rollback-and-tests.md`).

| step | what | needs |
| :- | :- | :- |
| 75 | a test starts the real server and fetches a picture | - |
| 76 | a test fails on a require or native package the Pi cannot take | - |
| 77 | fingerprint of the server code | - |
| 78 | `/health` shows it | 77 |
| 79 | `check-deploy.js`: does the Pi run this code? | 78 |
| 80 | `/health` shows failed renders | - |
| 81 | `/health` shows a broken optimizer | 80 |
| 82 | Discord message when the server cannot draw | 80 |
| 83 | a stranger's battery number is not drawn | - |
| 84 | error texts hide key-like values | - |

## Batch of 2026-12-28 (85-93): what the wall says is right

Specs 83 and 84 above are still queued and run first.

| step | what | needs |
| :- | :- | :- |
| 85 | optimizer tests use their own temp folder | - |
| 86 | Todoist: timed tasks in clock order | - |
| 87 | Todoist: fixed-zone times in Chicago time | 86 |
| 88 | Todoist: no Markdown marks in task names | - |
| 89 | calendar: cancelled events are left out | - |
| 90 | no "screen stale" alert across the night | - |
| 91 | `/next` advances BYOS once | - |
| 92 | an empty optimizer result is not sent | 85 |
| 93 | FitLocal and CTA fetches give up sooner | - |

## Type and lint checks (94-96, written 2026-12-28)

The end-of-turn check on the dev Mac and CI could not see type errors here, because nothing was set up. CI
runs each new check as soon as its script or config exists.

| step | what | needs |
| :- | :- | :- |
| 94 | type-check `server/*.js`, except `dashboard-engine.js` | - |
| 95 | type-check `dashboard-engine.js` | 94 |
| 96 | ruff and mypy for the Python scripts | - |

## Batch of 2026-12-30 (97-107): no sample data on the wall

Specs 97-99 are named `097`-`099` so that they sort before `100`.

| step | what | needs |
| :- | :- | :- |
| 97 | `requirements.txt` is part of the code id | - |
| 98 | only desk Kindle renders count for "cannot draw" | - |
| 99 | calendar: no made-up events | - |
| 100 | Todoist: no made-up tasks | - |
| 101 | weather: no made-up forecast | - |
| 103 | RSS: no made-up headlines | - |
| 104 | Fitness zero target; Fitness and CTA recipes say "unavailable" (push by hand) | - |
| 105 | a digest over 48 hours old alerts | 103 |
| 106 | night screen keeps numbers in event titles | - |
| 107 | error texts hide file paths | - |

## Decisions (do not re-propose)

- 2026-12-30: a feed with no real data says "unavailable", never sample data, and never looks like an empty day. Sample
  data is only for `--mock` and `useFixtures`. FitLocal and CTA wait for a recipe push
  (`draft-fitness-no-sample-numbers.md`, `draft-transit-no-sample-arrivals.md`). The horoscope recipe is not
  imported and already marks sample data, so it stays as it is.
- 2026-12-30: until the kitchen screen is live, only desk Kindle renders raise "Dashboard cannot draw".
