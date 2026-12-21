#!/usr/bin/env node

/**
 * Tests for the shared drawing helpers in render-utils.js
 * Run with: node server/render-utils.test.js
 *
 * Every Date is built with the local-time constructor, so these pass in
 * both America/Chicago and UTC. The quote checks include 00:05 on purpose:
 * getDailyQuote must flip at local midnight in daylight time too.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    roundTimeToNearest,
    getWeatherSymbol,
    truncateText,
    wrapText,
    getDailyQuote,
    batteryIcon
} = require('./render-utils');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}`);
        testsFailed++;
    }
}

function assertEquals(actual, expected, message) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message} (expected: ${e}, got: ${a})`);
        testsFailed++;
    }
}

// Fake canvas context: every character is 10px wide.
const ctx = { measureText: (text) => ({ width: text.length * 10 }) };

const hm = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

console.log('\nTest 1: roundTimeToNearest floors to the current interval');
assertEquals(hm(roundTimeToNearest(new Date(2026, 0, 15, 3, 40), 15)), '3:30', '3:40 -> 3:30');
assertEquals(hm(roundTimeToNearest(new Date(2026, 0, 15, 3, 28), 15)), '3:15', '3:28 -> 3:15');
assertEquals(hm(roundTimeToNearest(new Date(2026, 0, 15, 3, 40))), '3:30', 'default interval is 15');
assertEquals(hm(roundTimeToNearest(new Date(2026, 0, 15, 3, 30, 59, 999))), '3:30', 'seconds and ms are dropped');

console.log('\nTest 2: getWeatherSymbol');
assertEquals(getWeatherSymbol('rain'), '☂', 'rain');
assertEquals(getWeatherSymbol('nope'), '?', 'unknown name');
assertEquals(getWeatherSymbol(undefined), '?', 'undefined');

console.log('\nTest 3: truncateText');
assertEquals(truncateText(ctx, 'hello', 50), 'hello', 'exactly fits: unchanged');
assertEquals(truncateText(ctx, 'hi', 100), 'hi', 'short: unchanged');
{
    const out = truncateText(ctx, 'hello world, this is long', 100);
    check(out.endsWith('...'), `long text ends in "..." (got "${out}")`);
    check(ctx.measureText(out).width <= 100, 'and fits maxWidth');
    check(out.length > 3, 'and keeps some of the text');
}
{
    const out = truncateText(ctx, 'hello world', 5);
    check(typeof out === 'string' && out.endsWith('...'), `tiny maxWidth terminates (got "${out}")`);
}

console.log('\nTest 4: wrapText');
assertEquals(wrapText(ctx, 'aaa bbb ccc', 70), ['aaa bbb', 'ccc'], 'breaks on spaces');
assertEquals(wrapText(ctx, 'aaa bbb ccc', 1000), ['aaa bbb ccc'], 'all fits on one line');
assertEquals(wrapText(ctx, 'abcdefghijklmnop', 50), ['abcdefghijklmnop'], 'a single long word stays on one line');
assertEquals(wrapText(ctx, 'hi abcdefghijklmnop yo', 50), ['hi', 'abcdefghijklmnop', 'yo'], 'long word gets its own line');
assertEquals(wrapText(ctx, '', 50), [], 'empty string gives []');

console.log('\nTest 5: getDailyQuote with a temp quotes file');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-utils-test-'));
function writeQuotes(name, contents) {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, contents);
    return p;
}
const PLACEHOLDER = { text: 'Add quotes to server/quotes.json', author: '', source: '' };
try {
    const three = writeQuotes('three.json', JSON.stringify([
        { text: 'A', author: 'a', source: '' },
        { text: 'B', author: 'b', source: '' },
        { text: 'C', author: 'c', source: '' }
    ]));
    // 00:05 is the case that used to break: in Chicago summer the old
    // day-of-year math was an hour short, so the quote only flipped at 01:00.
    const morning = getDailyQuote(new Date(2026, 5, 10, 0, 5), three);
    const evening = getDailyQuote(new Date(2026, 5, 10, 23, 55), three);
    assertEquals(evening, morning, 'same day gives the same quote');

    const texts = [];
    for (let day = 10; day < 16; day++) {
        texts.push(getDailyQuote(new Date(2026, 5, day, 12, 0), three).text);
    }
    const order = ['A', 'B', 'C'];
    const startIdx = order.indexOf(texts[0]);
    check(startIdx >= 0, 'first day picks a listed quote');
    assertEquals(
        texts,
        Array.from({ length: 6 }, (_, i) => order[(startIdx + i) % 3]),
        'consecutive days walk the list and wrap around'
    );

    // Summer and winter: 00:05 and 23:55 agree, and the next day's 00:05 differs.
    for (const [y, m, d] of [[2026, 6, 4], [2026, 0, 15]]) {
        const label = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const early = getDailyQuote(new Date(y, m, d, 0, 5), three);
        const late = getDailyQuote(new Date(y, m, d, 23, 55), three);
        const nextEarly = getDailyQuote(new Date(y, m, d + 1, 0, 5), three);
        assertEquals(early, late, `${label}: 00:05 and 23:55 give the same quote`);
        check(late.text !== nextEarly.text, `${label}: 23:55 and the next 00:05 give different quotes`);
    }

    // Winter noon is unchanged from the old formula: Jan 15 is day 15, so quotes[15 % 3].
    assertEquals(
        getDailyQuote(new Date(2026, 0, 15, 12, 0), three),
        { text: 'A', author: 'a', source: '' },
        'noon on 2026-01-15 is day 15 -> quotes[0]'
    );
    assertEquals(
        getDailyQuote(new Date(2026, 0, 16, 12, 0), three),
        { text: 'B', author: 'b', source: '' },
        'noon on 2026-01-16 is day 16 -> quotes[1]'
    );

    console.log('\nTest 6: unusable quotes file gives the placeholder');
    const noon = new Date(2026, 5, 10, 12, 0);
    assertEquals(getDailyQuote(noon, writeQuotes('empty.json', '[]')), PLACEHOLDER, 'empty array');
    assertEquals(getDailyQuote(noon, writeQuotes('object.json', '{}')), PLACEHOLDER, 'object, not an array');
    assertEquals(getDailyQuote(noon, writeQuotes('null.json', 'null')), PLACEHOLDER, 'null');
    assertEquals(getDailyQuote(noon, writeQuotes('bad.json', 'not json')), PLACEHOLDER, 'not json');
    assertEquals(getDailyQuote(noon, path.join(tmpDir, 'missing.json')), PLACEHOLDER, 'missing file');

    console.log('\nTest 6b: unusable entries inside the list are skipped');
    const mixed = writeQuotes('mixed.json', JSON.stringify([
        null, 5, 'x', {}, { text: '' }, { text: '   ' }, { text: 'Good', author: 'A' }
    ]));
    // Seven entries, one usable: without the filter, some of these days land on a bad entry.
    for (const day of [1, 2, 3, 4, 5, 6, 7, 8]) {
        assertEquals(
            getDailyQuote(new Date(2026, 5, day, 12, 0), mixed),
            { text: 'Good', author: 'A', source: '' },
            `June ${day}: only the usable entry is ever picked`
        );
    }
    assertEquals(getDailyQuote(noon, writeQuotes('allbad.json', '[null, {}]')), PLACEHOLDER, 'no usable entry gives the placeholder');
    assertEquals(
        getDailyQuote(noon, writeQuotes('badauthor.json', JSON.stringify([{ text: 'T', author: 7 }]))),
        { text: 'T', author: '', source: '' },
        'non-string author becomes an empty string'
    );
    assertEquals(
        getDailyQuote(noon, writeQuotes('arr.json', JSON.stringify([['x'], { text: 'T', author: '', source: 3 }]))),
        { text: 'T', author: '', source: '' },
        'an array entry is skipped; non-string source becomes an empty string'
    );

    console.log('\nTest 7: the real quotes.json');
    const real = getDailyQuote(new Date(2026, 5, 10, 12, 0));
    check(real && typeof real.text === 'string' && real.text.length > 0, 'returns an object with non-empty text');
    check(real.text !== PLACEHOLDER.text, 'and is not the placeholder');
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('\nTest 8: batteryIcon thresholds');
const expected = [[0, '▁'], [10, '▁'], [11, '▃'], [25, '▃'], [26, '▅'], [50, '▅'], [51, '▇'], [75, '▇'], [76, '█'], [100, '█']];
for (const [level, icon] of expected) {
    assertEquals(batteryIcon(level), icon, `${level}% -> ${icon}`);
}

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
