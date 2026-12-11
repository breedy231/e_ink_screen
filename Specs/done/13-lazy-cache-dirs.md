# 13: building the services does not create cache folders

## Goal

`createServices()` in `server/generate.js` (the function starts near line 55)
builds nine services (weather, pokemon, calendar, trmnl, transit, todoist, fitness, rss, horoscope). Each service's own constructor calls
`fs.mkdirSync(this.cacheDir, { recursive: true })` (calendar, rss, fitness,
pokemon, horoscope, todoist, transit, trmnl, weather; verify with
`grep -n mkdirSync server/*-service.js`). So creating a `LocalDashboardServer`
creates the real `cache/` tree, and `makeServer()` in
`server/local-dashboard-server.test.js` stubs `fs.mkdirSync` around the
constructor to avoid that. `NIGHT_SHIFT.md` says tests use temp cache dirs.
Fix: each service creates its folder right before its first write, and the
caller can pass a cache root.

## Scope

In:
- Each `*-service.js` constructor above: remove the `existsSync`/`mkdirSync`
  block. Add `fs.mkdirSync(this.cacheDir, { recursive: true })` immediately
  before each `fs.writeFileSync` / temp-file write that targets `cacheDir`
  (calendar `saveCachedData`, rss, fitness, todoist, transit, weather, the
  horoscope temp-file write, trmnl `saveMeta` and the image write in
  `downloadImage`, the mock-screen write in trmnl, and the pokemon sprite
  write: `fs.createWriteStream(paths.raw)` in `downloadSprite`
  (`pokemon-service.js` ~line 131), which is a stream, not a
  `writeFileSync`, so it is easy to miss; plus the optimizer output if it
  writes into `cacheDir`).
  Put it in a small private helper per service if there are several write
  sites. Writes already sit inside try/catch in most services: keep their
  error handling as it is.
- `server/pokemon-selector.js`: its history file is `cache/pokemon-history.json`
  and it already creates the parent directory inside its save path (check
  lines ~137 and ~155). Leave as is unless the constructor creates it.
- Read paths must not throw when the folder is missing: `loadCachedData`,
  `isCacheValid`, `hasCache`, `loadMeta` already catch. Check
  `PokemonService.cleanOldSprites` (it calls `readdirSync(this.cacheDir)`
  unguarded): make it return 0 when the folder does not exist.
- `server/generate.js` `createServices(options)`: new optional `cacheRoot`.
  When given, pass `cacheDir` to each service as `cacheRoot` for the services
  that default to `cache/`, `path.join(cacheRoot, 'trmnl')` for trmnl, and
  `path.join(cacheRoot, 'pokemon')` for pokemon (the same shapes as today's
  defaults). `cacheRoot` also moves the Pokemon history file: today
  `PokemonService` hands `PokemonSelector` a `historyFile` defaulting to
  `<repo>/cache/pokemon-history.json` (`pokemon-service.js` ~line 34), so
  with a root, pass `historyFile: path.join(cacheRoot, 'pokemon-history.json')`.
  When absent, pass nothing, so default paths are unchanged.
- `server/local-dashboard-server.js`: constructor option `cacheRoot`, passed to
  `createServices`. Default unchanged.
- `server/local-dashboard-server.test.js`: delete the `fs.mkdirSync` stub in
  `makeServer()` and pass a `cacheRoot` that is a fresh `os.tmpdir()` folder
  (removed at the end of the run).
- A new test (in an existing test file, for example
  `server/calendar-service.test.js` or `local-dashboard-server.test.js`;
  no new file needed):
  1. Constructing every service from `createServices({ cacheRoot: <tmp> })`
     creates nothing under `<tmp>` and nothing under the real
     `<repo>/cache` (assert by checking that `<repo>/cache` has the same
     entries before and after, whether or not it already exists).
  2. One service (calendar or weather, with a stubbed fetch) writes its cache
     on first successful fetch: folder and file appear under `<tmp>`.
  3. A service pointed at a root that does not exist reads through its
     fallback chain without throwing.
- Delete the `NIGHT_TODOS.md` line that starts `- server/generate.js:55`.

Out:
- Cache TTLs (`TRMNL_CACHE_TTL_MS` and others), the fallback chain order,
  rendering, anything on the Pi. The existing tests that pass their own
  `cacheDir` keep working unchanged.

## Behavior

| case | wanted |
| :- | :- |
| Construct `LocalDashboardServer` with a temp `cacheRoot`, no requests | no folder created under the real `cache/` or the temp root |
| First successful fetch for a service | its folder is created under the given root and the file written |
| Cache root missing, read path | falls through the fallback chain, no throw |
| No root passed (production) | same paths as today (`cache/`, `cache/trmnl`, `cache/pokemon`) |

## Done when

- `cd server && npm test` passes with the stub removed, and the new test would
  fail if a constructor created a folder again.
- The commit message says what to check in the morning: after the next manual
  deploy the Pi still writes its cache under the same paths.
- Move this file to `Specs/done/`.
