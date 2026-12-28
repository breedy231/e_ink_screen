#!/usr/bin/env node

/**
 * Guards what the Pi can load and install. The Pi runs `npm ci --omit=dev` and
 * compiles native packages on 1 GB of memory, so a runtime file must not
 * require a dev-only package, must not require a file whose letter case is
 * wrong (the Mac ignores case, the Pi does not), and the lock file must not
 * gain a second production package with an install script. CI installs
 * everything, so nothing else notices.
 * Run with: node server/production-deps.test.js
 */

const fs = require('fs');
const path = require('path');
const { isBuiltin } = require('module');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message, detail) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}${detail ? ` (${detail})` : ''}`);
        testsFailed++;
    }
}

// The only production package allowed to have an install script.
const ALLOWED_INSTALL_SCRIPT = 'node_modules/canvas';

// Literal require('x') / require("x") names in a source text. Whole-line
// comments are skipped; a require built from a variable cannot be checked.
// Known limits (none occur today): a require split over several lines, an
// import() or require.resolve is not seen; a require inside a string or
// trailing comment is wrongly seen (fails loudly); a folder require
// (./lib) passes without checking for lib/index.js; only dependencies is read,
// not optionalDependencies; only top-level server/*.js files are scanned.
function requiresIn(source) {
    const names = [];
    let inBlock = false;
    for (const line of String(source).split('\n')) {
        const trimmed = line.trim();
        if (inBlock) {
            if (trimmed.includes('*/')) inBlock = false;
            continue;
        }
        if (trimmed.startsWith('/*')) {
            if (!trimmed.includes('*/')) inBlock = true;
            continue;
        }
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
        for (const m of line.matchAll(/\brequire\(\s*(['"])([^'"\n]+)\1\s*\)/g)) {
            names.push(m[2]);
        }
    }
    return names;
}

// 'a/b' -> 'a', '@s/a/b' -> '@s/a'
function packageName(spec) {
    const parts = spec.split('/');
    return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * Does the relative require `spec` from `file` (both relative to server/) name
 * a file that exists with exactly this letter case? listDir(relDir) takes a
 * path relative to server/ ('' is server/ itself) and returns the names in
 * that folder, or null when it cannot be read.
 * Returns '' when it resolves, otherwise a short reason.
 */
function relativeProblem(file, spec, listDir) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
    if (target === '..' || target.startsWith('../')) {
        return 'is outside server/, which is all the Pi gets';
    }
    for (const candidate of [target, `${target}.js`, `${target}.json`]) {
        const parts = candidate.split('/').filter((p) => p && p !== '.');
        let dir = '';
        let found = true;
        for (let i = 0; i < parts.length; i++) {
            const names = listDir(dir);
            if (!names || !names.includes(parts[i])) {
                found = false;
                break;
            }
            dir = dir ? `${dir}/${parts[i]}` : parts[i];
        }
        if (found) return '';
    }
    return 'does not match any file (the Pi is case-sensitive)';
}

/**
 * file: path relative to server/. source: its text.
 * dependencies: the package.json `dependencies` object (not devDependencies).
 * Returns a list of messages, empty when the file loads on the Pi.
 */
function fileProblems(file, source, dependencies, listDir) {
    const out = [];
    for (const spec of requiresIn(source)) {
        if (spec.startsWith('./') || spec.startsWith('../')) {
            const why = relativeProblem(file, spec, listDir);
            if (why) out.push(`${file}: require('${spec}') ${why}`);
        } else if (!isBuiltin(spec)) {
            const pkg = packageName(spec);
            if (!Object.prototype.hasOwnProperty.call(dependencies, pkg)) {
                out.push(
                    `${file}: requires package "${pkg}", which is not in dependencies; ` +
                    'the Pi installs with --omit=dev'
                );
            }
        }
    }
    return out;
}

/**
 * lock: the parsed package-lock.json. Production packages (no `dev` flag) with
 * an install script must be exactly canvas. Returns a list of messages.
 */
function lockProblems(lock) {
    const out = [];
    const found = Object.entries((lock && lock.packages) || {})
        .filter(([, entry]) => entry && entry.hasInstallScript && !entry.dev)
        .map(([name]) => name);
    for (const name of found.sort()) {
        if (name !== ALLOWED_INSTALL_SCRIPT) {
            out.push(
                `package-lock.json: ${name} is a production package with an install script; ` +
                "the Pi compiles these on 1 GB of memory, so adding one needs Brendan's OK"
            );
        }
    }
    if (!found.includes(ALLOWED_INSTALL_SCRIPT)) {
        out.push(
            `package-lock.json: ${ALLOWED_INSTALL_SCRIPT} no longer has an install script ` +
            'as a production package; update ALLOWED_INSTALL_SCRIPT in production-deps.test.js'
        );
    }
    return out;
}

// A made-up server/ folder: { '': [names in server/], 'lib': [names in server/lib] }.
function fakeList(tree) {
    return (dir) => tree[dir] || null;
}

console.log('\nproduction dependency guard');

const deps = { canvas: '^3', 'date-fns': '^4', '@scope/pkg': '^1' };
const tree = fakeList({ '': ['config.js', 'data.json', 'lib', 'app.js'], lib: ['util.js'] });
const run = (src, file = 'app.js') => fileProblems(file, src, deps, tree);

let r = run("const e = require('eslint');");
check(r.length === 1 && r[0].includes('app.js') && r[0].includes('"eslint"'),
    'a devDependency-only package gives one message naming file and package', r.join(' | '));

r = run("const f = require('fs'); const p = require('node:path'); const d = require('date-fns/format'); require('canvas');");
check(r.length === 0, 'built-ins, node: names, a subpath of a dependency, and canvas give no messages', r.join(' | '));

r = run("require('fs/promises'); require('node:fs/promises'); require('@scope/pkg/deep/file');");
check(r.length === 0, 'fs/promises and a scoped package subpath give no messages', r.join(' | '));

r = run("require('@scope/other/x');");
check(r.length === 1 && r[0].includes('"@scope/other"'), 'an unknown scoped package is named by its scope and name', r.join(' | '));

r = run('require("eslint");');
check(r.length === 1 && r[0].includes('"eslint"'), 'double-quoted require is checked', r.join(' | '));

r = run("require('./Config');");
check(r.length === 1 && r[0].includes("'./Config'"), 'a wrong letter case gives one message', r.join(' | '));

r = run("require('./gone');");
check(r.length === 1 && r[0].includes("'./gone'"), 'a missing file gives one message', r.join(' | '));

r = run("require('./config'); require('./config.js'); require('./data.json'); require('./data'); require('./lib/util');");
check(r.length === 0, 'existing files resolve with and without extension', r.join(' | '));

r = run("require('./lib/Util');");
check(r.length === 1, 'a wrong letter case in a nested file gives one message', r.join(' | '));

r = run("require('./Lib/util');");
check(r.length === 1, 'a wrong letter case in a folder name gives one message', r.join(' | '));

r = fileProblems('lib/util.js', "require('../config'); require('./util');", deps, tree);
check(r.length === 0, 'a require from a nested file resolves against its own folder', r.join(' | '));

r = run("require('../outside');");
check(r.length === 1 && r[0].includes('outside server/'), 'a require that leaves server/ gives one message', r.join(' | '));

r = run("// const e = require('eslint');\n/*\n require('eslint');\n*/\n * require('eslint');\nconst v = require(name);");
check(r.length === 0, 'commented-out and non-literal requires are ignored', r.join(' | '));

r = run("require('eslint');\nrequire('./gone');");
check(r.length === 2, 'two bad requires give two messages', r.join(' | '));

const lock = (extra) => ({
    packages: {
        '': { name: 'x' },
        'node_modules/canvas': { hasInstallScript: true },
        'node_modules/plain': {},
        ...extra,
    },
});
check(lockProblems(lock({})).length === 0, 'canvas alone is allowed an install script');

r = lockProblems(lock({ 'node_modules/native-thing': { hasInstallScript: true } }));
check(r.length === 1 && r[0].includes('node_modules/native-thing') && r[0].includes("Brendan's OK"),
    'a second production install-script package gives one message', r.join(' | '));

r = lockProblems(lock({ 'node_modules/esbuild': { hasInstallScript: true, dev: true } }));
check(r.length === 0, 'a dev install-script package gives no message', r.join(' | '));

r = lockProblems({ packages: { 'node_modules/plain': {} } });
check(r.length === 1 && r[0].includes('no longer has an install script'),
    'canvas losing its install script asks for the guard to be updated', r.join(' | '));

// The real folder.
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const realLock = JSON.parse(fs.readFileSync(path.join(__dirname, 'package-lock.json'), 'utf8'));
const realList = (dir) => {
    try {
        return fs.readdirSync(path.join(__dirname, dir));
    } catch {
        return null;
    }
};
const runtime = fs.readdirSync(__dirname)
    .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js') && f !== 'eslint.config.js')
    .sort();
check(runtime.length > 0 && runtime.includes('config.js'), 'the real runtime file list is not empty', runtime.join(' '));
const realProblems = runtime.flatMap((f) =>
    fileProblems(f, fs.readFileSync(path.join(__dirname, f), 'utf8'), pkg.dependencies || {}, realList));
check(realProblems.length === 0, 'every real runtime file loads with production dependencies only', realProblems.join(' | '));
const realLockProblems = lockProblems(realLock);
check(realLockProblems.length === 0, 'the real lock file has only canvas with an install script', realLockProblems.join(' | '));

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed === 0 ? 0 : 1);
