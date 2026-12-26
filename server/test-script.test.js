#!/usr/bin/env node

/**
 * Guards the `test` and `test:nodeps` scripts in package.json: every
 * server/*.test.js must be run by `npm test`, exactly once, and nothing may
 * hide a failure. A test file nobody lists is never run by CI.
 * Run with: node server/test-script.test.js
 */

const fs = require('fs');
const path = require('path');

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

// Splits a script into the files it runs and the joiners between commands.
// Returns { files: [name], problems: [message] } for one script.
function parseScript(label, script) {
    const files = [];
    const problems = [];
    const parts = String(script || '').split(/(&&|\|\||[;|&])/);
    // parts alternates: command, joiner, command, joiner, ... command
    for (let i = 0; i < parts.length; i += 2) {
        const command = parts[i].trim();
        const joiner = parts[i + 1];
        const match = command.match(/^node (\S+\.test\.js)$/);
        if (match) {
            files.push(match[1]);
            if (joiner !== undefined && joiner !== '&&') {
                problems.push(
                    `${label}: ${match[1]} is followed by "${joiner}", ` +
                    'which can hide a failure; join commands with "&&" only'
                );
            }
        } else if (command !== '') {
            problems.push(`${label}: "${command}" is not "node <file>.test.js"`);
        }
    }
    return { files, problems };
}

/**
 * files: the *.test.js names that exist in server/.
 * scripts: the package.json scripts object (uses `test` and `test:nodeps`).
 * Returns a list of messages, empty when everything is in order.
 */
function problems(files, scripts) {
    const out = [];
    const existing = new Set(files);
    for (const name of ['test', 'test:nodeps']) {
        if (!scripts[name]) out.push(`${name}: script is missing from package.json`);
    }
    const full = parseScript('test', scripts.test);
    const fast = parseScript('test:nodeps', scripts['test:nodeps']);
    out.push(...full.problems, ...fast.problems);

    const counts = new Map();
    for (const f of full.files) counts.set(f, (counts.get(f) || 0) + 1);

    const fastSet = new Set(fast.files);
    for (const f of [...files].sort()) {
        if (counts.has(f)) continue;
        out.push(fastSet.has(f)
            ? `test:nodeps: ${f} is run there but is not in test`
            : `test: ${f} exists but is not run by npm test; add "node ${f}" to scripts.test in server/package.json`);
    }
    for (const [f, n] of counts) {
        if (n > 1) out.push(`test: ${f} is listed ${n} times`);
    }
    for (const f of new Set(full.files)) {
        if (!existing.has(f)) out.push(`test: ${f} is listed but does not exist`);
    }
    for (const f of fastSet) {
        if (!existing.has(f)) out.push(`test:nodeps: ${f} is listed but does not exist`);
    }
    return out;
}

function mentions(messages, name) {
    return messages.filter((m) => m.split(/[\s"]+/).includes(name));
}

console.log('\ntest script guard');

const ok = { test: 'node a.test.js && node b.test.js', 'test:nodeps': 'node a.test.js' };
check(problems(['a.test.js', 'b.test.js'], ok).length === 0, 'consistent input gives no messages');

let r = problems(['a.test.js', 'b.test.js', 'c.test.js'], ok);
check(r.length === 1 && mentions(r, 'c.test.js').length === 1, 'a file missing from test is named once', r.join(' | '));

r = problems(['a.test.js', 'b.test.js'], { ...ok, test: 'node a.test.js && node b.test.js && node b.test.js' });
check(r.length === 1 && mentions(r, 'b.test.js').length === 1, 'a file listed twice is named once', r.join(' | '));

r = problems(['a.test.js', 'b.test.js'], { ...ok, test: 'node a.test.js && node b.test.js && node gone.test.js' });
check(r.length === 1 && mentions(r, 'gone.test.js').length === 1, 'a listed file that does not exist is named once', r.join(' | '));

r = problems(['a.test.js', 'b.test.js'], { ...ok, 'test:nodeps': 'node a.test.js && node gone.test.js' });
check(r.length === 1 && mentions(r, 'gone.test.js').length === 1,
    'a missing file in test:nodeps is named once', r.join(' | '));

r = problems(['a.test.js', 'b.test.js'], { test: 'node a.test.js', 'test:nodeps': 'node a.test.js && node b.test.js' });
check(r.length === 1 && mentions(r, 'b.test.js').length === 1,
    'a file only in test:nodeps is named once', r.join(' | '));

r = problems(['a.test.js', 'b.test.js'], { ...ok, test: 'node a.test.js; node b.test.js' });
check(r.length === 1 && mentions(r, 'a.test.js').length === 1 && r[0].includes('";"'), 'a ";" join gives one message naming the file', r.join(' | '));

r = problems(['a.test.js', 'b.test.js'], { ...ok, test: 'node a.test.js || node b.test.js' });
check(r.length === 1 && mentions(r, 'a.test.js').length === 1 && r[0].includes('"||"'), 'a "||" join gives one message naming the file', r.join(' | '));

r = problems(['foo.test.js', 'xfoo.test.js'], { test: 'node xfoo.test.js', 'test:nodeps': 'node xfoo.test.js' });
check(r.length === 1 && mentions(r, 'foo.test.js').length === 1, 'foo.test.js is not satisfied by xfoo.test.js', r.join(' | '));

r = problems(['a.test.js'], { test: 'node a.test.js && npm run lint', 'test:nodeps': 'node a.test.js' });
check(r.length === 1 && r[0].includes('npm run lint'), 'a command that is not "node <file>.test.js" is reported', r.join(' | '));

// The real folder.
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const real = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'));
r = problems(real, pkg.scripts);
check(r.length === 0, 'every real test file is run by npm test', r.join(' | '));

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed === 0 ? 0 : 1);
