# 14: make the TRMNL slow-render test deterministic

## Goal

`NIGHT_TODOS.md`: the slow-render case in `server/trmnl-service.test.js`
(Test 3b, "Slow BYOS Render Completes In Background", the case that starts
around line 107; the `first.source` assert is line 146 and the `third.source` assert is line 151) failed once in a
reviewer's full `npm test` run with `Cannot read properties of null (reading
'source')` and passed standalone. The report gave no line. Most likely it was
`third` (line 151): `first` and `second` are called right after the seed,
while `third` runs after a 1000 ms wait, which is when another run deleting
the shared `cache/trmnl_test_slow` folder would remove `screen.png`. That
points at the shared-folder theory, not the timing one. A flaky test in the only CI check trains
everyone to rerun and ignore red builds. Find why the case can see `null`, and
make it pass every time without weakening what it checks.

What the code says (verify, do not trust): `getFormattedTrmnl()` in
`server/trmnl-service.js` returns `null` only when unconfigured, or when the
fetch did not finish within `requestTimeout` AND `hasCache()` is false (no
`screen.png`). The test seeds `screen.png` first, so a `null` means the seeded
file was missing or removed when the service looked. Leads to check:
- `freshCacheDir()` in the test file puts every case's folder under the REAL
  `<repo>/cache/trmnl_test_<name>` and deletes it first. Two test runs at once
  (reviewer plus night clone, or CI matrix on one checkout) delete each other's
  seeded files. This also breaks the `NIGHT_SHIFT.md` rule: use temp dirs.
- Timing: the fake BYOS answers after a real 600 ms timer, the service gives
  up after `requestTimeout: 100`, and the test waits a real 1000 ms. The image
  download also reuses `requestTimeout` (100 ms) as its socket timeout, so a
  slow machine can make the background fetch fail instead of land.

## Scope

In:
- `server/trmnl-service.test.js`: make `freshCacheDir()` return a folder under
  `os.tmpdir()` (`fs.mkdtempSync`), and remove all of them in a `finally` at
  the end of `runTests()`. Replace the fixed `setTimeout(..., 1000)` wait in
  Test 3b with waiting on a controlled signal (for example the fake server
  resolves a promise when it sends the image, then `await` the service's
  `_inflight` promise or poll `hasCache()`/`loadMeta().fetchedAt` with a
  generous cap). The fake BYOS's 600 ms delay may become a promise the test
  releases. The case keeps its own local server on port 0 and its own temp
  cache. It must still assert: first call serves `expired-cache`, second call
  during the render does not re-hit BYOS (`displayHits === 1`), third call
  returns `source: 'cache'` with a newer `fetchedAt`, exactly one BYOS request.
- Test 5 (`generateDashboard('trmnl', { mockData: true })`, ~line 179) builds
  services with default paths, so it writes under the real `cache/`. Either
  (a) pass `services: createServices({ mockData: true, cacheRoot: <tmp> })`
  (`generateDashboard` accepts `opts.services`; this DEPENDS ON SPEC 13, which
  adds `cacheRoot`, so do spec 13 first), or (b) if spec 13 is not merged,
  leave Test 5 alone and use the narrowed criterion in "Done when".
- `server/trmnl-service.js`: ONLY if the null comes from a real race in the
  service (for example `downloadImage` using the short `requestTimeout` as its
  socket timeout so a slow image fetch fails after the render finished). Then
  fix it, add a test that failed before, and say so in the commit message. The
  fallback chain must still end in a usable result or `null`, never a throw.
  If spec 13 already moved the folder creation, work on top of that.
- Delete the `NIGHT_TODOS.md` line that starts
  `- server/trmnl-service.test.js:151`.

Out:
- `TRMNL_CACHE_TTL_MS`, other test files, rendering. Never edit a test just to
  make it pass: the case must still check the same slow-render behavior.

## Behavior

| run | wanted |
| :- | :- |
| `node trmnl-service.test.js` 20 times in a row | 20 passes |
| Full `npm test` 5 times in a row | 5 passes |
| Same under `TZ=UTC` | passes |
| Two copies of `node trmnl-service.test.js` started at the same time | both pass (no shared folder) |
| Service really returns null on slow render (if found) | fixed, with a test that failed before |

## Done when

- The repeated runs above pass; the commit message states the cause found
  (shared real `cache/` folder, test timing, or a service race).
- `cd server && npm test` passes. With (a), nothing is created under the real
  `cache/` by this test file. With (b), the criterion is narrowed: Test 3b and
  `freshCacheDir()` create nothing under the real `cache/` (Test 5 may still
  write there until spec 13 lands).
- Move this file to `Specs/done/`.
