# 78: `/health` shows which code is running

Project D, step 2. Needs spec 77.

## Goal

One look at `/health` says whether a deploy arrived and the server restarted.

## Scope

- In: `server/local-dashboard-server.js` and its test.
  - The constructor calls `computeCodeId()` once and keeps the result.
    `options.codeId` replaces it in tests.
  - `/health` gets `code: { id, files, startedAt }`. `startedAt` is the ISO
    time the server object was made.
  - `start()` logs `Code id: <id>`.
  - Keep every old `/health` key, `version` included. `status` stays
    `healthy` and the answer stays 200 also when `id` is null:
    `kindle/fetch-dashboard.sh` gives up on a failing `/health`.
- Out: recomputing per request (a process that was not restarted must keep
  showing its old id), alerts.
- Add a short "Which code is running?" part to `PI_PRODUCTION_GUIDE.md`:
  compare `code.id` in `/health` with `node server/code-id.js` on a clean,
  up-to-date checkout of `main`.

## Behavior to test

| case | wanted |
| :- | :- |
| default server | `code.id` equals `computeCodeId().id` |
| `codeId: { id: 'abc', files: 1 }` | those values in `/health` |
| `codeId: { id: null, files: 0 }` | 200, `status` `healthy` |
| two `/health` calls with a later fake clock | same `startedAt` |

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
