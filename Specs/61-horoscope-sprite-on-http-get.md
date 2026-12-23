# 61: Horoscope feed and Pokemon sprites use the shared HTTP helper

Project A, step 3 of 7. Needs spec 59.

## Goal

The last two hand-written downloads. The sprite one hangs `/dashboard` and
also leaves a broken file behind for ever.

## True today (reproduced 2026-12-23, Node 22.22)

`PokemonService.downloadSprite(25)` with the connection cut after 3 bytes:

- the promise is still pending after 2 s (`response.pipe(file)` never
  finishes, and this request has no timeout at all);
- `pokemon_25_raw.png` is on disk with 3 bytes. The next call sees the file
  and returns it as downloaded. That Pokemon can never be drawn again.

This runs when the server draws `wild-swiss`, the fallback used when BYOS has
no screen, so it is one failure on top of another.

`horoscope-service.js` `fetchFeed` has the same missing cut-reply handling
(read).

## Scope

- In: `http-get.js` gets `maxRedirects` (default 0). With it, 301, 302, 307
  and 308 with a `Location` are followed, resolved against the current URL.
  One more than allowed rejects `<label>: too many redirects`. The deadline
  covers all hops. Drop an `Authorization` header when the origin changes.
- In: `horoscope-service.js` `fetchFeed()`: use `httpGet` with
  `maxRedirects: 3`, `maxBytes: MAX_FEED_BYTES`, the same two headers; still
  resolves a string, or null with no URL.
- In: `pokemon-service.js` `downloadSprite`:
  - fetch through `httpGet`, then write `<raw>.tmp` and rename;
  - reject when the bytes are not a complete PNG (8-byte signature at the
    start and an `IEND` chunk in the last 12 bytes); write nothing;
  - an existing raw file is reused only if it is a complete PNG, else it is
    downloaded again;
  - new constructor option `spriteBaseUrl`, defaulting to today's
    `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon`.
- In: `optimizeForEink` in the same file: pass `{ timeout: 30000 }` to
  `execPromise`, so a stuck Python cannot hang the render.
- Out: which Pokemon is picked, the Python scripts, the horoscope parser.

## Behavior to test

`http-get.test.js`: one redirect followed; a relative `Location`; 4 hops with
`maxRedirects: 3` rejects; a 302 with the default 0 rejects "HTTP 302"; a
redirect to a second loopback port does not carry `Authorization`, one to the
same port does.

`pokemon-service.test.js` (loopback server and `spriteBaseUrl`; build the PNG
bytes from a tiny constant buffer, no canvas):

| case | wanted |
| :- | :- |
| complete PNG | resolves the raw path, bytes match, no `.tmp` left |
| cut after 3 bytes | rejects under 2 s; no raw file, no `.tmp` |
| 200 with HTML | rejects; no raw file |
| a 3-byte raw file already on disk, server healthy | downloaded again, complete |
| a complete raw file on disk | no request made |
| cut reply through `getTodaysPokemonSprite()` | `source: 'error'`, `spritePath: null`, no throw |

The existing test near line 93 replaces `https.get` with a two-argument stub.
Rewrite it on the loopback server; keep what it asserts (folder made on first
download).

`horoscope-service.test.js` stays unchanged and passes (it already covers a
301). Add: feed cut in the middle with an old cache gives `expired-cache`.

## Done when

`cd server && npm test` and `npm run lint` pass, and no file in `server/`
except `http-get.js`, `build-pokemon-db.js` and tests calls `http.get(` or `https.get(`.
