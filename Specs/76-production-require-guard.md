# 76: Fail when the Pi could not load or install the server

Project C, step 2. Needs nothing.

## Goal

The Pi installs with `npm ci --omit=dev` and compiles native packages on 1 GB
of memory. A merge that requires a dev-only package, or adds a second package
with an install script, breaks the deploy. CI installs everything, so it does
not notice.

## True today (checked 2026-12-27)

Runtime files require only Node built-ins, relative files, `canvas`,
`date-fns` and `node-ical`. In `package-lock.json` the only non-dev package
with `hasInstallScript` is `node_modules/canvas`. Nothing enforces either.

## Scope

- In: new `server/production-deps.test.js`, added to `test` and `test:nodeps`
  in `server/package.json` (before `test-script.test.js`). No packages
  needed: read files only.
- Out: changing dependencies, engines checks, CI.

## Rules it checks

Runtime files are `server/*.js` except `*.test.js` and `eslint.config.js`.
Find `require('...')` and `require("...")` with a literal string.

1. A bare name is in `module.builtinModules` (with or without `node:`), or its
   package name (`a` of `a/b`, `@s/a` of `@s/a/b`) is in `dependencies`.
2. A relative path resolves to a file that exists, **with the same letter
   case** (the Mac ignores case, the Pi does not). Compare each path part with
   `fs.readdirSync`. Try the path, `.js`, `.json`.
3. The lock entries with `hasInstallScript` and without `dev` are exactly
   `node_modules/canvas`. The message says a new one needs Brendan's OK.

Put the logic in functions that take made-up input, as
`test-script.test.js` does.

## Behavior to test

| made-up input | wanted |
| :- | :- |
| `require('eslint')`, only a devDependency | one message naming file and package |
| `require('fs')`, `require('node:path')`, `require('date-fns/format')` | none |
| `require('./Config')` when the file is `config.js` | one message |
| `require('./gone')` | one message |
| a second non-dev `hasInstallScript` entry | one message |
| a dev `hasInstallScript` entry | none |
| the real folder | none |

## Done when

`cd server && npm test`, `npm run test:nodeps` and `npm run lint` pass. Move
this file to `Specs/done/`.
