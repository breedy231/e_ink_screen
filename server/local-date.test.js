#!/usr/bin/env node

/**
 * Tests for local-date helpers
 * Run with: node server/local-date.test.js
 *
 * Dates are built from LOCAL fields so the cases pass in any time zone.
 */

const { dayOfYear, localDateIso } = require('./local-date');

let testsPassed = 0;
let testsFailed = 0;

function assertEquals(actual, expected, message) {
    if (actual === expected) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message} (expected: ${expected}, got: ${actual})`);
        testsFailed++;
    }
}

console.log('\nTest 1: dayOfYear is 1-based on the local calendar date');
assertEquals(dayOfYear(new Date(2026, 0, 1, 12)), 1, 'Jan 1');
assertEquals(dayOfYear(new Date(2026, 2, 8, 12)), 67, 'Mar 8 (US DST start day)');
assertEquals(dayOfYear(new Date(2026, 11, 31, 12)), 365, 'Dec 31, common year');
assertEquals(dayOfYear(new Date(2028, 11, 31, 12)), 366, 'Dec 31, leap year');

console.log('\nTest 2: dayOfYear does not change within a local day (summer time)');
assertEquals(dayOfYear(new Date(2026, 5, 10, 0, 30)), 161, 'Jun 10 00:30');
assertEquals(dayOfYear(new Date(2026, 5, 10, 23, 55)), 161, 'Jun 10 23:55');

console.log('\nTest 3: localDateIso uses the given time zone, not UTC');
// 05:00 UTC Dec 13 = 23:00 CST Dec 12
assertEquals(
    localDateIso(new Date('2026-12-13T05:00:00Z'), 'America/Chicago'),
    '2026-12-12',
    'Chicago evening is still the 12th'
);

console.log('\nTest 4: dayOfYear with a time zone uses that zone\'s calendar date');
assertEquals(dayOfYear(new Date('2026-06-02T03:00:00Z'), 'America/Chicago'), 152, 'Chicago: still June 1');
assertEquals(dayOfYear(new Date('2026-06-02T03:00:00Z'), 'UTC'), 153, 'UTC: already June 2');
assertEquals(dayOfYear(new Date('2027-01-01T03:00:00Z'), 'America/Chicago'), 365, 'Chicago: still Dec 31, common year');
assertEquals(dayOfYear(new Date('2024-12-31T18:00:00Z'), 'America/Chicago'), 366, 'Chicago: Dec 31, leap year');
assertEquals(dayOfYear(new Date('2026-06-02T03:00:00Z'), 'Asia/Tokyo'), 153, 'Tokyo: June 2 at noon');

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
