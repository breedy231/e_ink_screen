# 79: A command that says if the Pi runs this code

Project D, step 3. Needs spec 78.

## Goal

A deploy that failed quietly shows up with one command and a non-zero exit
code, which a person or a later script can use.

## Scope

- In: new `server/check-deploy.js` and `server/check-deploy.test.js` (add to
  `test`, before `test-script.test.js`; not `test:nodeps`, it opens a socket).
- `node check-deploy.js http://host:3000` reads `<address>/health` with
  `httpGetJson` (`deadlineMs: 10000`) and compares `code.id` with `computeCodeId()`.
- Export `checkDeploy(baseUrl, { localId })` returning
  `{ exitCode, message }`; the script prints and exits with it.
- Exit 0: `Pi runs this code (<id>)`. Exit 1: ids differ, both named,
  with the hint that this checkout may be the one that is not up to date. Exit 2:
  no address, cannot reach it, reply has no
  text `code.id`, also when the reply is `null` ("the Pi runs code from
  before this check, or is not this server"), or the local id is null.
- No default address, and do not read `network.local.env` or any `.env`.
- Out: `deploy-to-pi.sh` and every other deploy file, alerts, timers.
- Add the command to the part of `PI_PRODUCTION_GUIDE.md` from spec 78.

## Behavior to test (local `http` server on 127.0.0.1)

| case | wanted |
| :- | :- |
| same id | 0 |
| other id | 1, both ids in the message |
| reply without `code`, reply `null` | 2 |
| `code.id` null | 2 |
| HTTP 500, not JSON, nothing listening (`127.0.0.1:1`) | 2 |
| no argument (run as a child process) | 2 with a usage line |

## Done when

`cd server && npm test` and `npm run lint` pass. Move this file to
`Specs/done/`.
