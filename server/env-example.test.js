#!/usr/bin/env node

/**
 * Guards .env.example against falling behind config.js: every environment
 * variable the server reads must be documented there, once, and the secret
 * ones must ship empty.
 * Run with: node server/env-example.test.js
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

// Names the server reads: every process.env.NAME in a non-test server/*.js.
function envNamesRead() {
    const names = new Set();
    const files = fs.readdirSync(__dirname)
        .filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
    for (const file of files) {
        const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
        for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
            names.add(m[1]);
        }
    }
    return names;
}

// Every `NAME=value` or `# NAME=value` at the start of a line, in file order.
function envExampleEntries() {
    const src = fs.readFileSync(path.join(__dirname, '.env.example'), 'utf8');
    const entries = [];
    for (const line of src.split('\n')) {
        const m = line.match(/^(?:#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/);
        if (m) entries.push({ name: m[1], value: m[2].trim() });
    }
    return entries;
}

const SECRETS = [
    'CALENDAR_URL', 'DISCORD_WEBHOOK_URL', 'KINDLE_PASSWORD',
    'CTA_BUS_API_KEY', 'CTA_TRAIN_API_KEY', 'TODOIST_API_TOKEN',
    'FITLOCAL_API_KEY', 'TRMNL_API_KEY'
];

const read = envNamesRead();
const entries = envExampleEntries();
const documented = new Set(entries.map((e) => e.name));

console.log('\nTest 1: scan sanity');
check(read.size > 0, 'found environment variables read by the server', `found ${read.size}`);
check(read.has('PORT') && read.has('TRMNL_API_KEY'), 'scan sees names from config.js');

console.log('\nTest 2: every variable the server reads is in .env.example');
const missing = [...read].filter((n) => !documented.has(n)).sort();
check(missing.length === 0, 'no undocumented variables', `missing: ${missing.join(', ')}`);

console.log('\nTest 3: no variable is defined twice');
const seen = new Set();
const dupes = new Set();
for (const { name } of entries) {
    if (seen.has(name)) dupes.add(name);
    seen.add(name);
}
check(dupes.size === 0, 'no duplicate definitions', `duplicated: ${[...dupes].join(', ')}`);

console.log('\nTest 4: secrets ship empty');
for (const name of SECRETS) {
    const defs = entries.filter((e) => e.name === name);
    check(defs.length > 0 && defs.every((e) => e.value === ''),
        `${name} is present with an empty value`,
        defs.map((e) => `value "${e.value}"`).join(', ') || 'not in .env.example');
}

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
