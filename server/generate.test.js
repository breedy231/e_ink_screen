#!/usr/bin/env node

/**
 * Tests for layout loading in generate.js and the layout helpers in
 * dashboard-engine.js. Data and file handling only: nothing here calls
 * generateDashboard or engine.render, and nothing draws.
 * Run with: node server/generate.test.js
 */

const { getAvailableLayouts, loadLayout, isValidLayoutName } = require('./generate');
const { COMPONENT_REGISTRY, getLayoutDataNeeds, enrichLayoutWithData } = require('./dashboard-engine');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.log(`  ✗ ${message}`);
        testsFailed++;
    }
}

function throwsMessage(fn) {
    try {
        fn();
        return null;
    } catch (error) {
        return error.message;
    }
}

console.log('Test 1: getAvailableLayouts');
const names = getAvailableLayouts();
for (const wanted of ['wild-swiss', 'trmnl', 'night']) {
    check(names.includes(wanted), `includes ${wanted}`);
}
check(names.length >= 11, `lists at least the 11 shipped layouts (${names.length})`);
const badNames = names.filter(name => !isValidLayoutName(name));
check(badNames.length === 0, `every name passes the name check${badNames.length ? ` (failed: ${badNames.join(', ')})` : ''}`);

console.log('\nTest 2: loadLayout of a real layout');
const wild = loadLayout('wild-swiss');
check(wild && Array.isArray(wild.components) && wild.components.length > 0, 'wild-swiss has a non-empty components array');

console.log('\nTest 3: every layout loads and uses only registered components');
for (const name of names) {
    let layout = null;
    const err = throwsMessage(() => { layout = loadLayout(name); });
    check(err === null && layout && Array.isArray(layout.components), `${name} loads with a components array`);
    const unknown = ((layout && layout.components) || [])
        .map(component => component.type)
        .filter(type => !Object.prototype.hasOwnProperty.call(COMPONENT_REGISTRY, type));
    check(unknown.length === 0, `${name}: every component type is registered${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}`);
}

console.log('\nTest 4: odd names are rejected before touching the disk');
const oddNames = ['../package', 'a/b', '', 'x.json', '..', '.', 'a b', 'wild-swiss\n', '..\\package', undefined, null, 5, {}];
for (const odd of oddNames) {
    const message = throwsMessage(() => loadLayout(odd));
    check(message !== null && message.startsWith('Invalid layout name'), `loadLayout(${JSON.stringify(odd)}) -> "${message}"`);
}
check(isValidLayoutName('wild-swiss') && isValidLayoutName('weather_pokemon-v2') && isValidLayoutName('A1'), 'isValidLayoutName accepts letters, digits, - and _');
check(!isValidLayoutName('../package') && !isValidLayoutName(undefined), 'isValidLayoutName rejects traversal and non-strings');

console.log('\nTest 5: a valid name with no file');
const missing = throwsMessage(() => loadLayout('does-not-exist'));
check(missing !== null && missing.startsWith('Layout file not found'), `throws "Layout file not found" (${missing && missing.split(':')[0]})`);

console.log('\nTest 6: getLayoutDataNeeds');
const empty = getLayoutDataNeeds({});
check(empty instanceof Set && empty.size === 0, '{} -> empty Set');
let unknownNeeds = null;
const unknownErr = throwsMessage(() => { unknownNeeds = getLayoutDataNeeds({ components: [{ type: 'nope' }] }); });
check(unknownErr === null && unknownNeeds.size === 0, 'unknown component type -> empty Set, no throw');
check(getLayoutDataNeeds(loadLayout('weather')).has('weather'), 'the weather layout needs weather');

console.log('\nTest 7: enrichLayoutWithData');
const weatherLayout = loadLayout('weather');
const before = JSON.stringify(weatherLayout);
const weatherIndex = weatherLayout.components.findIndex(component => component.type === 'weather');
check(weatherIndex >= 0, 'the weather layout has a weather component');

const nullEnriched = enrichLayoutWithData(weatherLayout, { weather: null });
check(JSON.stringify(weatherLayout) === before, 'does not mutate the input layout');
check(nullEnriched !== weatherLayout, 'returns a new object');
check(!('weatherData' in (nullEnriched.components[weatherIndex].config || {})), 'null data injects nothing');
const undefEnriched = enrichLayoutWithData(weatherLayout, { weather: undefined });
check(!('weatherData' in (undefEnriched.components[weatherIndex].config || {})), 'undefined data injects nothing');
const noDataEnriched = enrichLayoutWithData(weatherLayout);
check(!('weatherData' in (noDataEnriched.components[weatherIndex].config || {})), 'no data argument injects nothing');

const payload = { temperature: 61, condition: 'Clear' };
const enriched = enrichLayoutWithData(weatherLayout, { weather: payload });
check(enriched.components[weatherIndex].config.weatherData.temperature === 61, 'a given value is injected under weatherData');
check(JSON.stringify(weatherLayout) === before, 'input still unchanged after injecting');
const clockIndex = weatherLayout.components.findIndex(component => component.type === 'clock');
check(clockIndex < 0 || !('weatherData' in (enriched.components[clockIndex].config || {})), 'components that do not need weather get nothing');

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
