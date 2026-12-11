#!/usr/bin/env node

/**
 * Tests for SendRetry (alert-retry.js), the failed-send bookkeeping shared by
 * the four alert state machines.
 * Run with: node server/alert-retry.test.js
 */

const { SendRetry, MAX_SEND_ATTEMPTS } = require('./alert-retry');

let passed = 0;
let failed = 0;
function assertEquals(actual, expected, message) {
    if (actual === expected) {
        console.log(`  ✓ ${message}`);
        passed++;
    } else {
        console.error(`  ✗ ${message} (expected: ${expected}, got: ${actual})`);
        failed++;
    }
}

console.log('\nCap is 3 sends:');
{
    assertEquals(MAX_SEND_ATTEMPTS, 3, 'MAX_SEND_ATTEMPTS is 3');
    const r = new SendRetry();
    const ids = [r.begin(), r.begin(), r.begin()];
    assertEquals(r.canRetry(ids[0]), false, 'an older send id is never retryable');
    assertEquals(r.canRetry(ids[2]), false, 'third send has used the budget');
    const r2 = new SendRetry();
    r2.begin();
    assertEquals(r2.canRetry(r2.id), true, 'first send can be retried');
    r2.begin();
    assertEquals(r2.canRetry(r2.id), true, 'second send can be retried');
}

console.log('\nNothing pending:');
{
    const r = new SendRetry();
    assertEquals(r.canRetry(0), false, 'no send yet -> cannot retry');
    r.begin();
    r.reset();
    assertEquals(r.canRetry(r.id), false, 'episode reset -> late failure cannot retry');
}

console.log('\nreset() keeps old ids stale:');
{
    const r = new SendRetry();
    const old = r.begin();
    r.reset();
    r.begin();
    assertEquals(r.canRetry(old), false, 'old id rejected after a new episode starts');
    assertEquals(r.canRetry(r.id), true, 'new episode starts with a fresh budget');
}

console.log('\nKeys:');
{
    const r = new SendRetry();
    r.begin('a'); r.begin('a');
    r.begin('b');
    assertEquals(r.attempts, 1, 'a different key restarts the count');
    assertEquals(r.key, 'b', 'key tracks the latest send');
    const r2 = new SendRetry();
    r2.begin('x', 7);
    assertEquals(r2.restore, 7, 'restore value is stored for the latest send');
    r2.reset();
    assertEquals(r2.restore, null, 'and cleared on reset');
}

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
