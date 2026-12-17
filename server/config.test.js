#!/usr/bin/env node
/**
 * Tests for the integer settings in config.js that must accept 0
 * (ACTIVE_HOURS_START, BEDTIME_WINDOW_START, BEDTIME_SAFE_LEVEL).
 *
 * config.js reads process.env when it is loaded, so each case loads it in a
 * child process whose environment holds only PATH plus the variable under test.
 */

const { execFileSync } = require('child_process');

let passed = 0;
let failed = 0;

function loadConfig(env) {
    const out = execFileSync(
        process.execPath,
        ['-e', "console.log(JSON.stringify(require('./config')))"],
        { cwd: __dirname, env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }
    );
    return JSON.parse(out);
}

function check(label, env, key, expected) {
    const actual = loadConfig(env)[key];
    if (actual === expected) {
        passed++;
        console.log(`  ✓ ${label}: ${key} = ${actual}`);
    } else {
        failed++;
        console.log(`  ✗ ${label}: ${key} expected ${expected}, got ${actual}`);
    }
}

console.log('config numeric env settings');

// Nothing set: the same values as before this change.
for (const [key, expected] of [
    ['ACTIVE_HOURS_START', 7], ['BEDTIME_WINDOW_START', 21], ['BEDTIME_SAFE_LEVEL', 40],
    ['ACTIVE_HOURS_END', 22]
]) {
    check('unset', {}, key, expected);
}

// 0 is a real value.
check('zero', { ACTIVE_HOURS_START: '0' }, 'ACTIVE_HOURS_START', 0);
check('zero', { BEDTIME_SAFE_LEVEL: '0' }, 'BEDTIME_SAFE_LEVEL', 0);
check('zero', { BEDTIME_WINDOW_START: '0' }, 'BEDTIME_WINDOW_START', 0);

// Ordinary values.
check('in range', { ACTIVE_HOURS_START: '9' }, 'ACTIVE_HOURS_START', 9);
check('upper edge', { ACTIVE_HOURS_START: '23' }, 'ACTIVE_HOURS_START', 23);
check('in range', { BEDTIME_WINDOW_START: '20' }, 'BEDTIME_WINDOW_START', 20);
check('upper edge', { BEDTIME_SAFE_LEVEL: '100' }, 'BEDTIME_SAFE_LEVEL', 100);

// Nonsense falls back to the default.
for (const bad of ['25', '24', '-1', 'abc', '', '7.5', '9abc', ' ']) {
    check(`bad ${JSON.stringify(bad)}`, { ACTIVE_HOURS_START: bad }, 'ACTIVE_HOURS_START', 7);
}
check('bad "24"', { BEDTIME_WINDOW_START: '24' }, 'BEDTIME_WINDOW_START', 21);
check('bad "-1"', { BEDTIME_WINDOW_START: '-1' }, 'BEDTIME_WINDOW_START', 21);
check('bad "101"', { BEDTIME_SAFE_LEVEL: '101' }, 'BEDTIME_SAFE_LEVEL', 40);
check('bad "-5"', { BEDTIME_SAFE_LEVEL: '-5' }, 'BEDTIME_SAFE_LEVEL', 40);
check('bad "abc"', { BEDTIME_SAFE_LEVEL: 'abc' }, 'BEDTIME_SAFE_LEVEL', 40);

// Whitespace around a good value (systemd EnvironmentFile can leave it).
check('padded', { ACTIVE_HOURS_START: ' 6 ' }, 'ACTIVE_HOURS_START', 6);

// Settings that keep `||` are untouched.
check('unchanged', { ACTIVE_HOURS_END: '0' }, 'ACTIVE_HOURS_END', 22);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
