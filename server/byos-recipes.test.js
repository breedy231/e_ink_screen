#!/usr/bin/env node

/**
 * Text checks on the BYOS recipe markup (byos-recipes/fitness, byos-recipes/cta).
 * There is no Liquid engine here, so these read the files as text.
 * Run with: node server/byos-recipes.test.js
 */

const fs = require('fs');
const path = require('path');

const RECIPES = path.join(__dirname, '..', 'byos-recipes');

let testsPassed = 0;
let testsFailed = 0;

function assert(condition, message) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}`);
        testsFailed++;
    }
}

function liquidFiles(dir) {
    return fs
        .readdirSync(path.join(RECIPES, dir))
        .filter((f) => f.endsWith('.liquid'))
        .map((f) => ({ name: `${dir}/${f}`, text: fs.readFileSync(path.join(RECIPES, dir, f), 'utf8') }));
}

const count = (text, re) => (text.match(re) || []).length;

/** Index of the {% endif %} that closes the {% if %} whose tag starts at `start` (-1 if unbalanced). */
function endOfIf(text, start) {
    const tags = /\{%-?\s*(if|endif)\b/g;
    tags.lastIndex = start;
    let depth = 0;
    for (let m = tags.exec(text); m; m = tags.exec(text)) {
        depth += m[1] === 'if' ? 1 : -1;
        if (depth === 0) return m.index;
    }
    return -1;
}

/** True when `at` sits inside the block of some {% if %} whose tag contains `guardText`. */
function insideGuard(text, guardText, at) {
    let from = text.indexOf(guardText);
    while (from !== -1) {
        const open = text.lastIndexOf('{%', from);
        const end = endOfIf(text, open);
        if (open < at && at < end) return true;
        from = text.indexOf(guardText, from + 1);
    }
    return false;
}

const fitness = liquidFiles('fitness');
const cta = liquidFiles('cta');

console.log('Recipe files are found');
assert(fitness.length === 3, `3 fitness files (found ${fitness.length})`);
assert(cta.length === 3, `3 cta files (found ${cta.length})`);

console.log('Fitness: unavailable branch');
for (const f of fitness) {
    assert(f.text.includes("data.source == 'unavailable'"), `${f.name} has the unavailable branch`);
    assert(f.text.includes('Fitness unavailable'), `${f.name} says "Fitness unavailable"`);
}

console.log('Fitness: no division by a target that may be 0');
for (const f of fitness) {
    const divisions = [...f.text.matchAll(/divided_by:\s*data\.nutrition\.(\w+)\.target/g)];
    assert(divisions.length > 0, `${f.name} has a division to check`);
    for (const d of divisions) {
        const guard = `data.nutrition.${d[1]}.target > 0`;
        assert(insideGuard(f.text, guard, d.index), `${f.name}: ${d[1]} division is inside "{% if ${guard} %}"`);
    }
    assert(!/\{\{\s*data\.nutrition\.\w+\.target\s*\}\}/.test(f.text), `${f.name} prints no raw target (uses "-" fallback)`);
}

console.log('CTA: unavailable branches');
for (const f of cta) {
    assert(f.text.includes("data.rail.source == 'unavailable'"), `${f.name} has the rail branch`);
    assert(f.text.includes("data.bus.source == 'unavailable'"), `${f.name} has the bus branch`);
    assert(f.text.includes('Trains unavailable'), `${f.name} says "Trains unavailable"`);
    assert(f.text.includes('Buses unavailable'), `${f.name} says "Buses unavailable"`);
    const noDep = f.text.indexOf('No departures right now');
    const guard = "data.rail.source != 'unavailable' and data.bus.source != 'unavailable'";
    assert(noDep !== -1 && insideGuard(f.text, guard, noDep), `${f.name}: "No departures" line is inside a guard on both sources`);
}

console.log('Tags are balanced');
for (const f of [...fitness, ...cta]) {
    assert(count(f.text, /\{%-?\s*if\b/g) === count(f.text, /\{%-?\s*endif\b/g), `${f.name}: if = endif`);
    assert(count(f.text, /\{%-?\s*unless\b/g) === count(f.text, /\{%-?\s*endunless\b/g), `${f.name}: unless = endunless`);
    assert(count(f.text, /\{%-?\s*for\b/g) === count(f.text, /\{%-?\s*endfor\b/g), `${f.name}: for = endfor`);
}

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
