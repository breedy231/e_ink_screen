#!/usr/bin/env node

/**
 * Tests for TransitService
 * Run with: node server/transit-service.test.js
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const TransitService = require('./transit-service');
const STOPS = require('./transit-stops');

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

function loadFixture(name) {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'transit', name), 'utf8'));
}

const GOOD_BUS = { stpid: '5759', rt: '8', des: '79th', dly: false, prdctdn: '5' };
const GOOD_TRAIN = { stpId: '30256', rt: 'Red', destNm: '95th/Dan Ryan', arrT: '2026-08-10T08:35:00', isApp: '1', isDly: '0' };
const TRAIN_NOW = new Date('2026-08-10T08:32:00').getTime();

function throws(fn) {
    try { fn(); return false; } catch (e) { return true; }
}

function busFor(result, route) {
    return result.find(b => b.route === route);
}

function allBusStopsPresentAndEmpty(result) {
    return result.length === STOPS.bus.length && result.every(b => Array.isArray(b.arrivals) && b.arrivals.length === 0);
}

function allLinesPresentAndEmpty(result) {
    return result.length === STOPS.rail.lines.length && result.every(l => Array.isArray(l.arrivals) && l.arrivals.length === 0);
}

function runOddPayloadTests(service) {
    console.log('Test 8: parseBusPredictions with odd payloads');
    const oneBus = service.parseBusPredictions({ 'bustime-response': { prd: GOOD_BUS } });
    assert(busFor(oneBus, '8').arrivals.length === 1 && busFor(oneBus, '8').arrivals[0].minutes === 5,
        'A single prd object (not an array) still shows up for its stop');
    assert(oneBus.length === STOPS.bus.length, 'Every configured stop is still returned');

    for (const [label, prd] of [['null', null], ['a string', 'x'], ['a number', 7], ['undefined', undefined]]) {
        let result;
        const threw = throws(() => { result = service.parseBusPredictions({ 'bustime-response': { prd } }); });
        assert(!threw && allBusStopsPresentAndEmpty(result), `prd: ${label} gives empty arrivals for every stop, no throw`);
    }

    let mixed;
    assert(!throws(() => { mixed = service.parseBusPredictions({ 'bustime-response': { prd: [null, 'x', 3, [], GOOD_BUS] } }); }),
        'prd with null/string/number/array entries does not throw');
    assert(busFor(mixed, '8').arrivals.length === 1, 'Only the valid object in a mixed list is used');

    for (const [label, raw] of [['null', null], ['an empty object', {}], ['a string', 'oops'], ['bustime-response null', { 'bustime-response': null }], ['bustime-response a string', { 'bustime-response': 'x' }]]) {
        let result;
        const threw = throws(() => { result = service.parseBusPredictions(raw); });
        assert(!threw && allBusStopsPresentAndEmpty(result), `raw is ${label}: every stop present with arrivals: []`);
    }

    // Spec 53: a prediction with no numeric countdown (CTA's 'DLY') is dropped,
    // not shown as 0 minutes.
    const minutesFor = prdctdn => {
        const r = service.parseBusPredictions({ 'bustime-response': { prd: [{ ...GOOD_BUS, prdctdn }] } });
        return busFor(r, '8').arrivals.map(a => a.minutes);
    };
    const withoutCountdown = { ...GOOD_BUS };
    delete withoutCountdown.prdctdn;
    assert(JSON.stringify(minutesFor('DUE')) === '[0]', 'DUE is kept as 0 minutes');
    assert(JSON.stringify(minutesFor('5')) === '[5]', '"5" is kept as 5');
    assert(JSON.stringify(minutesFor(' 7 ')) === '[7]', '" 7 " (padded) is kept as 7');
    assert(JSON.stringify(minutesFor('-2')) === '[0]', '"-2" is kept and clamped to 0');
    assert(JSON.stringify(minutesFor(4)) === '[4]', 'A finite number 4 is kept as 4');
    assert(JSON.stringify(minutesFor(-3)) === '[0]', 'A negative number clamps to 0');
    for (const [label, v] of [['DLY', 'DLY'], ['soon', 'soon'], ['empty string', ''], ['null', null], ['NaN', NaN], ['Infinity', Infinity], ['an object', {}], ['"5 min"', '5 min']]) {
        assert(minutesFor(v).length === 0, `prdctdn ${label} is dropped`);
    }
    const missing = service.parseBusPredictions({ 'bustime-response': { prd: [withoutCountdown] } });
    assert(busFor(missing, '8').arrivals.length === 0, 'A missing prdctdn is dropped');

    const withDly = service.parseBusPredictions({ 'bustime-response': { prd: [
        { ...GOOD_BUS, prdctdn: '12' },
        { ...GOOD_BUS, prdctdn: 'DLY', des: 'LATE' },
        { ...GOOD_BUS, prdctdn: '3' },
        { ...GOOD_BUS, prdctdn: '20' },
        { ...GOOD_BUS, prdctdn: '8' }
    ] } });
    const kept = busFor(withDly, '8').arrivals;
    assert(JSON.stringify(kept.map(a => a.minutes)) === '[3,8,12]', 'Four valid rows plus one DLY give the 3 soonest valid rows');
    assert(!kept.some(a => a.destination === 'LATE'), 'The DLY row never appears');

    const onlyDly = service.parseBusPredictions({ 'bustime-response': { prd: [{ ...GOOD_BUS, prdctdn: 'DLY' }, { ...GOOD_BUS, prdctdn: 'DLY' }] } });
    assert(allBusStopsPresentAndEmpty(onlyDly), 'Only DLY rows gives arrivals: [] with every stop still present');

    const dlyFlag = service.parseBusPredictions({ 'bustime-response': { prd: [{ ...GOOD_BUS, dly: true, prdctdn: '6' }] } });
    assert(busFor(dlyFlag, '8').arrivals[0].isDelayed === true, 'isDelayed still comes from dly');
    assert(withDly.every(b => b.arrivals.every(a => Number.isFinite(a.minutes))), 'Bus minutes are always finite');
    console.log();

    console.log('Test 9: parseTrainArrivals with odd payloads');
    const oneTrain = service.parseTrainArrivals({ ctatt: { eta: GOOD_TRAIN } }, TRAIN_NOW);
    const oneRed = oneTrain.find(l => l.route === 'Red');
    assert(oneRed.arrivals.length === 1 && oneRed.arrivals[0].minutes === 3, 'A single eta object (not an array) still shows up');
    assert(oneRed.arrivals[0].isApproaching === true, 'The single eta keeps its fields');

    for (const [label, eta] of [['null', null], ['a string', 'x'], ['a number', 7], ['undefined', undefined]]) {
        let result;
        const threw = throws(() => { result = service.parseTrainArrivals({ ctatt: { eta } }, TRAIN_NOW); });
        assert(!threw && allLinesPresentAndEmpty(result), `eta: ${label} gives empty arrivals for every line, no throw`);
    }

    let mixedTrains;
    assert(!throws(() => { mixedTrains = service.parseTrainArrivals({ ctatt: { eta: [null, 'x', GOOD_TRAIN] } }, TRAIN_NOW); }),
        'eta with null/string entries does not throw');
    assert(mixedTrains.find(l => l.route === 'Red').arrivals.length === 1, 'Only the valid object in a mixed eta list is used');

    const badArrT = [
        { rt: 'Red', stpId: '30256', arrT: 'garbage' },
        { rt: 'Red', stpId: '30256' },
        { rt: 'Red', stpId: '30256', arrT: null },
        { rt: 'Red', stpId: '30256', arrT: '' },
        GOOD_TRAIN
    ];
    const filtered = service.parseTrainArrivals({ ctatt: { eta: badArrT } }, TRAIN_NOW);
    const filteredRed = filtered.find(l => l.route === 'Red');
    assert(filteredRed.arrivals.length === 1, 'Entries with a missing or bad arrT are skipped; only the good one is kept');
    assert(filtered.every(l => l.arrivals.every(a => Number.isFinite(a.minutes))), 'No NaN minutes anywhere (Number.isFinite)');
    assert(!/"minutes":null/.test(JSON.stringify(filtered)), 'Serialized output has no null minutes');

    for (const [label, raw] of [['null', null], ['an empty object', {}], ['a string', 'oops'], ['ctatt null', { ctatt: null }]]) {
        let result;
        const threw = throws(() => { result = service.parseTrainArrivals(raw, TRAIN_NOW); });
        assert(!threw && allLinesPresentAndEmpty(result), `raw is ${label}: every line present with arrivals: []`);
    }

    // A tmst that does not parse must not blank the rail row: fall back to the
    // clock. Date.now is stubbed (and restored) so the result is deterministic
    // in any time zone; GOOD_TRAIN arrives 3 minutes after TRAIN_NOW.
    const realNow = Date.now;
    const redMinutesWithClockAt = (clockMs, raw, nowMs) => {
        Date.now = () => clockMs;
        try {
            const red = service.parseTrainArrivals(raw, nowMs).find(l => l.route === 'Red');
            return red.arrivals.map(a => a.minutes);
        } finally {
            Date.now = realNow;
        }
    };
    const validTmst = '2026-08-10T08:30:00';
    assert(JSON.stringify(redMinutesWithClockAt(TRAIN_NOW, { ctatt: { tmst: 'garbage', eta: GOOD_TRAIN } })) === '[3]',
        'A garbage tmst falls back to the clock: the train is kept with correct minutes');
    assert(JSON.stringify(redMinutesWithClockAt(TRAIN_NOW, { ctatt: { eta: GOOD_TRAIN } })) === '[3]',
        'A missing tmst falls back to the clock');
    assert(JSON.stringify(redMinutesWithClockAt(TRAIN_NOW, { ctatt: { tmst: '', eta: GOOD_TRAIN } })) === '[3]',
        'An empty tmst falls back to the clock');
    assert(JSON.stringify(redMinutesWithClockAt(TRAIN_NOW, { ctatt: { tmst: 12345, eta: GOOD_TRAIN } })) === '[3]',
        'A non-string tmst falls back to the clock');
    assert(JSON.stringify(redMinutesWithClockAt(TRAIN_NOW, { ctatt: { tmst: validTmst, eta: GOOD_TRAIN } }, NaN)) === '[5]',
        'nowMs: NaN with a valid tmst falls back to tmst (not the clock)');
    assert(JSON.stringify(redMinutesWithClockAt(TRAIN_NOW, { ctatt: { tmst: 'garbage', eta: GOOD_TRAIN } }, NaN)) === '[3]',
        'nowMs: NaN and a garbage tmst falls back to the clock');
    assert(JSON.stringify(redMinutesWithClockAt(0, { ctatt: { tmst: validTmst, eta: GOOD_TRAIN } }, TRAIN_NOW)) === '[3]',
        'A finite nowMs wins over tmst and the clock');
    console.log();

    console.log('Test 10: parseAlerts with odd payloads');
    for (const [label, raw] of [
        ['Alert: null', { CTAAlerts: { Alert: null } }],
        ['Alert: [null]', { CTAAlerts: { Alert: [null] } }],
        ['Alert: a string', { CTAAlerts: { Alert: 'x' } }],
        ['raw null', null],
        ['raw {}', {}],
        ['raw a string', 'oops']
    ]) {
        let result;
        const threw = throws(() => { result = service.parseAlerts(raw); });
        assert(!threw && Array.isArray(result) && result.length === 0, `${label} gives []`);
    }

    const goodAlert = { Headline: 'Red Line delays', SeverityCSS: 'major', MajorAlert: '1', ImpactedService: { Service: { ServiceId: 'Red' } } };
    const singleAlert = service.parseAlerts({ CTAAlerts: { Alert: goodAlert } });
    assert(singleAlert.length === 1 && singleAlert[0].routes[0] === 'Red', 'A single Alert object still parses (existing behavior kept)');
    let oddServices;
    assert(!throws(() => {
        oddServices = service.parseAlerts({ CTAAlerts: { Alert: [null, { ...goodAlert, ImpactedService: { Service: [null, { ServiceId: 'Brn' }] } }] } });
    }), 'A null entry in Alert or in Service does not throw');
    assert(oddServices.length === 1 && oddServices[0].routes.length === 1 && oddServices[0].routes[0] === 'Brn',
        'Only the valid alert and service are kept');
    console.log();
}

function runBadBodyTests(service) {
    console.log('Test 11: checkBusBody / checkTrainBody / checkAlertsBody');
    const bus = (inner) => ({ 'bustime-response': inner });
    for (const [label, body] of [['null', null], ['an array', []], ['{}', {}], ['null bustime-response', bus(null)], ['array bustime-response', bus([])]]) {
        assert(throws(() => service.checkBusBody(body)), `checkBusBody throws on ${label}`);
    }
    assert(throws(() => service.checkBusBody(bus({ error: [{ msg: 'Invalid API access key supplied' }] }))),
        'Bus body with only a bad-key error throws');
    assert(throws(() => service.checkBusBody(bus({ error: { msg: 'Invalid API access key supplied' } }))),
        'Bus body with a single (non-list) bad-key error throws');
    assert(throws(() => service.checkBusBody(bus({ prd: [], error: [{ msg: 'Invalid API access key supplied' }] }))),
        'Bus body with an empty prd list and a bad-key error throws');
    assert(throws(() => service.checkBusBody(bus({ error: [{ msg: 'Transaction limit for current day has been exceeded.' }] }))),
        'Bus body with only a day-limit error throws');
    assert(!throws(() => service.checkBusBody(bus({ error: [{ msg: 'No service scheduled' }] }))),
        'Bus body with only "No service scheduled" passes');
    assert(!throws(() => service.checkBusBody(bus({ error: [{ msg: 'No arrival times' }] }))),
        'Bus body with only "No arrival times" passes');
    assert(!throws(() => service.checkBusBody(bus({ prd: [GOOD_BUS], error: [{ msg: 'Invalid API access key supplied' }] }))),
        'Bus body with prd and a key error passes (data wins)');
    assert(!throws(() => service.checkBusBody(loadFixture('bus-predictions.json'))), 'Bus fixture passes');
    assert(!throws(() => service.checkBusBody(loadFixture('bus-predictions-empty.json'))), 'Empty bus fixture passes');

    for (const [label, body] of [['{}', {}], ['null', null], ['ctatt: null', { ctatt: null }], ['ctatt: []', { ctatt: [] }], ['errCd 101', { ctatt: { errCd: '101' } }], ['numeric errCd 101', { ctatt: { errCd: 101 } }]]) {
        assert(throws(() => service.checkTrainBody(body)), `checkTrainBody throws on ${label}`);
    }
    assert(!throws(() => service.checkTrainBody({ ctatt: { errCd: '0' } })), 'Train body with errCd "0" and no eta passes');
    assert(!throws(() => service.checkTrainBody({ ctatt: { errCd: 0 } })), 'Train body with numeric errCd 0 passes');
    assert(!throws(() => service.checkTrainBody(loadFixture('train-arrivals.json'))), 'Train fixture passes');
    assert(!throws(() => service.checkTrainBody(loadFixture('train-arrivals-empty.json'))), 'Empty train fixture passes');

    for (const [label, body] of [['{}', {}], ['null', null], ['CTAAlerts: null', { CTAAlerts: null }], ['ErrorCode 3', { CTAAlerts: { ErrorCode: '3' } }]]) {
        assert(throws(() => service.checkAlertsBody(body)), `checkAlertsBody throws on ${label}`);
    }
    assert(!throws(() => service.checkAlertsBody({ CTAAlerts: { ErrorCode: '0' } })), 'Alerts body with ErrorCode "0" and no Alert passes');
    assert(!throws(() => service.checkAlertsBody(loadFixture('alerts.json'))), 'Alerts fixture passes');

    let message = '';
    try { service.checkBusBody(bus({ error: [{ msg: 'Invalid API access key supplied' }] })); } catch (e) { message = e.message; }
    assert(/bus/i.test(message), 'Error message names the feed');
    console.log();
}

async function runBadBodyEndToEndTests() {
    console.log('Test 12: a 200 reply with an error body keeps the cache');
    const badBody = { 'bustime-response': { error: [{ msg: 'Invalid API access key supplied' }] } };
    const goodCache = { 'bustime-response': { prd: [GOOD_BUS] } };
    const makeService = (dir) => {
        const svc = new TransitService({ cacheDir: dir, busApiKey: 'fake-key', trainApiKey: null, cacheTimeout: 60000 });
        svc.httpGetJson = async (url) => (url.includes('getpredictions') ? badBody : loadFixture('alerts.json'));
        return svc;
    };
    const originalWarn = console.warn;
    console.warn = () => {};
    const dirs = [];
    try {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transit-badbody-'));
        dirs.push(dir);
        const cacheFile = path.join(dir, 'transit_bus_cache.json');
        fs.writeFileSync(cacheFile, JSON.stringify(goodCache));
        // 2 minutes old (spec 65): past the 60 s timeout, but young enough that
        // its 5-minute bus is still on the way once the age is subtracted.
        const old = new Date(Date.now() - 2 * 60 * 1000);
        fs.utimesSync(cacheFile, old, old);
        const before = fs.readFileSync(cacheFile, 'utf8');
        const data = await makeService(dir).getTransitData();
        assert(data.bus.source === 'expired-cache', 'Bad key body serves the old cache as expired-cache');
        assert(data.bus.stops.some(s => s.arrivals.length > 0), 'Old cached arrivals are still shown');
        assert(fs.readFileSync(cacheFile, 'utf8') === before, 'Cache file on disk is unchanged');

        const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'transit-badbody-'));
        dirs.push(dir2);
        const data2 = await makeService(dir2).getTransitData();
        assert(data2.bus.source === 'fixture', 'With no cache, falls back to the fixture');
        assert(!fs.existsSync(path.join(dir2, 'transit_bus_cache.json')), 'Bad body is not written to the cache');
    } finally {
        console.warn = originalWarn;
        for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    }
    console.log();
}

async function runTests() {
    console.log('\n🧪 Running TransitService Tests\n');
    console.log('═══════════════════════════════════════════\n');

    const service = new TransitService({ cacheDir: path.join(__dirname, '..', 'cache', 'transit-test') });

    // Test 1: bus parsing groups by route+stop and sorts arrivals
    console.log('Test 1: parseBusPredictions');
    const bus = service.parseBusPredictions(loadFixture('bus-predictions.json'));
    assert(bus.length === 3, 'Returns one entry per configured bus stop/route');
    const route8 = bus.find(b => b.route === '8');
    assert(route8.arrivals.length === 2, 'Route 8 has 2 arrivals from fixture');
    assert(route8.arrivals[0].minutes === 5, 'Route 8 arrivals sorted ascending by minutes');
    const route146 = bus.find(b => b.route === '146');
    assert(route146.arrivals.some(a => a.isDelayed === true), 'Delayed bus prediction flagged isDelayed');
    console.log();

    // Test 2: bus error/empty response yields empty arrivals, not a crash
    console.log('Test 2: parseBusPredictions empty state');
    const busEmpty = service.parseBusPredictions(loadFixture('bus-predictions-empty.json'));
    assert(busEmpty.every(b => b.arrivals.length === 0), 'All stops have empty arrivals on a "No arrival times" response');
    console.log();

    // Test 3: train parsing filters by exact platform stpId (direction)
    console.log('Test 3: parseTrainArrivals filters by direction');
    const trainRaw = loadFixture('train-arrivals.json');
    const now = new Date(trainRaw.ctatt.tmst).getTime();
    const rail = service.parseTrainArrivals(trainRaw, now);
    const red = rail.find(l => l.route === 'Red');
    const brn = rail.find(l => l.route === 'Brn');
    assert(red.arrivals.length === 2, 'Red Line only counts the Loop-bound (South) platform, not Howard-bound');
    assert(brn.arrivals.length === 2, 'Brown Line only counts the Loop-bound platform, not Kimball-bound');
    assert(red.arrivals[0].minutes === 3, 'Red Line arrival minutes computed from arrT - tmst');
    assert(red.rideMinutesToLoop === 15, 'Red Line carries the static ride-time-to-Loop estimate');
    assert(brn.arrivals.some(a => a.isDelayed === true), 'Delayed train arrival flagged isDelayed');
    console.log();

    // Test 4: train empty response (late night) yields empty arrivals
    console.log('Test 4: parseTrainArrivals empty state');
    const railEmpty = service.parseTrainArrivals(loadFixture('train-arrivals-empty.json'));
    assert(railEmpty.every(l => l.arrivals.length === 0), 'No etas in feed means empty arrivals for every line');
    console.log();

    // Test 5: alerts parsing
    console.log('Test 5: parseAlerts');
    const alerts = service.parseAlerts(loadFixture('alerts.json'));
    assert(alerts.length === 2, 'Parses both alerts from fixture');
    assert(alerts[0].routes.includes('Red'), 'Alert carries its impacted route id(s)');
    assert(alerts[0].isMajor === true, 'MajorAlert="1" maps to isMajor true');
    assert(alerts[1].isMajor === false, 'MajorAlert="0" maps to isMajor false');
    console.log();

    // Test 6: end-to-end getTransitData falls back to fixtures when no API keys are configured
    console.log('Test 6: getTransitData without API keys uses fixtures, alerts still live');
    const unconfigured = new TransitService({
        cacheDir: path.join(__dirname, '..', 'cache', 'transit-test'),
        busApiKey: null,
        trainApiKey: null
    });
    const data = await unconfigured.getTransitData();
    assert(data.bus.source === 'fixture', 'Bus falls back to fixture with no key configured');
    assert(data.rail.source === 'fixture', 'Train falls back to fixture with no key configured');
    assert(data.hasAnyArrivals === true, 'Fixture data reports arrivals present');
    assert(Array.isArray(data.alerts), 'Alerts array present (attempted live, no key needed)');
    console.log();

    // Test 7: late-night fixtures produce hasAnyArrivals=false for the empty-state UI
    console.log('Test 7: late-night empty state');
    const lateNight = new TransitService({
        cacheDir: path.join(__dirname, '..', 'cache', 'transit-test-latenight'),
        useFixtures: true,
        fixturesDir: path.join(__dirname, 'fixtures', 'transit-late-night')
    });
    const lateNightData = await lateNight.getTransitData();
    assert(lateNightData.hasAnyArrivals === false, 'Empty bus + train fixtures produce hasAnyArrivals=false');
    console.log();

    // Tests 8-10: odd CTA payloads (numbered in the order they were added).
    runOddPayloadTests(service);

    runBadBodyTests(service);
    await runBadBodyEndToEndTests();
    await runSharedCacheTests();
    await runDeadlineTests();
    await runAgeTests(service);

    // Cleanup test cache dirs
    for (const dir of ['transit-test', 'transit-test-latenight']) {
        const p = path.join(__dirname, '..', 'cache', dir);
        if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
    }

    console.log('═══════════════════════════════════════════');
    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

// ---- spec 64: shared cache chain (feed-cache.js) ----
async function runSharedCacheTests() {
    console.log('Shared cache chain (feed-cache.js):');
    const quiet = async (fn) => {
        const warn = console.warn;
        console.warn = () => {};
        try { return await fn(); } finally { console.warn = warn; }
    };
    const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'transit-shared-'));
    const dirs = [];
    const make = (options = {}) => {
        const dir = newDir();
        dirs.push(dir);
        return new TransitService({ cacheDir: dir, busApiKey: 'fake-key', trainApiKey: 'fake-key', cacheTimeout: 60000, ...options });
    };
    const fail = () => Promise.reject(new Error('network down'));
    const busBody = loadFixture('bus-predictions.json');

    // Torn cache file, fetch fails: same result as no cache, no throw.
    {
        const torn = make();
        fs.writeFileSync(torn.getCacheFilePath('bus'), '{"bustime-response": {"prd": [');
        const bare = make();
        const a = await quiet(() => torn.fetchWithFallback('bus', fail, 'bus-predictions.json'));
        const b = await quiet(() => bare.fetchWithFallback('bus', fail, 'bus-predictions.json'));
        assert(a._source === 'fixture' && b._source === 'fixture', 'torn cache file + failed fetch -> fixture, same as no cache');
        assert(JSON.stringify(a) === JSON.stringify(b), 'and the same result');
    }

    // Write leaves no .tmp; file name unchanged.
    {
        const svc = make();
        await svc.fetchWithFallback('bus', async () => busBody, 'bus-predictions.json');
        const file = svc.getCacheFilePath('bus');
        assert(path.basename(file) === 'transit_bus_cache.json' && fs.existsSync(file), 'cache file keeps its name');
        assert(!fs.existsSync(`${file}.tmp`), 'no temp file left behind');
    }

    // 3 calls at once, cold cache: one fetch per source.
    {
        const svc = make();
        const counts = { bus: 0, train: 0, alerts: 0 };
        const slow = (name, body) => async () => {
            counts[name]++;
            await new Promise(resolve => setTimeout(resolve, 20));
            return body;
        };
        svc.fetchBusPredictions = slow('bus', busBody);
        svc.fetchTrainArrivals = slow('train', loadFixture('train-arrivals.json'));
        svc.fetchAlerts = slow('alerts', loadFixture('alerts.json'));
        const three = await Promise.all([svc.getTransitData(), svc.getTransitData(), svc.getTransitData()]);
        assert(counts.bus === 1 && counts.train === 1 && counts.alerts === 1, '3 calls at once: one fetch per source');
        assert(three.every(d => d.bus.source === 'api' && d.rail.source === 'api'), 'all 3 calls get the live result');
        assert(new Set(three).size === 3, 'each call gets its own result object');
    }

    // _ageMs and _source for each branch; /api/transit output has no _ageMs.
    {
        const svc = make();
        const api = await svc.fetchWithFallback('bus', async () => busBody, 'bus-predictions.json');
        assert(api._source === 'api' && api._ageMs === 0, 'api: _ageMs is 0');
        const cached = await svc.fetchWithFallback('bus', fail, 'bus-predictions.json');
        assert(cached._source === 'cache' && cached._ageMs >= 0 && cached._ageMs < 5000, 'cache: _ageMs is the file age');
        const when = new Date(Date.now() - 120000);
        fs.utimesSync(svc.getCacheFilePath('bus'), when, when);
        const expired = await quiet(() => svc.fetchWithFallback('bus', fail, 'bus-predictions.json'));
        assert(expired._source === 'expired-cache' && expired._ageMs >= 119000 && expired._ageMs < 130000, 'expired-cache: _ageMs is the file age');
        const fixture = await quiet(() => make().fetchWithFallback('bus', fail, 'bus-predictions.json'));
        assert(fixture._source === 'fixture' && fixture._ageMs === 0, 'fixture: _ageMs is 0');
        const forced = make({ useFixtures: true });
        const f2 = await forced.fetchWithFallback('bus', async () => busBody, 'bus-predictions.json');
        assert(f2._source === 'fixture' && !fs.existsSync(forced.getCacheFilePath('bus')), 'useFixtures never touches the cache');

        const out = await quiet(() => svc.getTransitData());
        assert(!JSON.stringify(out).includes('_ageMs'), '_ageMs does not reach the getTransitData output');
        assert(['rail', 'bus', 'alerts', 'hasAnyArrivals', '_timestamp'].join() === Object.keys(out).join(), 'getTransitData has the same keys as before');
    }

    // A cache file that is JSON but not that source's reply is refused (all 3 sources).
    {
        for (const [source, fixtureName, fetchFn] of [
            ['bus', 'bus-predictions.json', async () => busBody],
            ['train', 'train-arrivals.json', async () => loadFixture('train-arrivals.json')],
            ['alerts', 'alerts.json', async () => loadFixture('alerts.json')]
        ]) {
            const svc = make();
            fs.writeFileSync(svc.getCacheFilePath(source), '{}');
            const live = await svc.fetchWithFallback(source, fetchFn, fixtureName);
            assert(live._source === 'api', `${source}: fresh {} cache + working fetch -> api`);
            const dead = make();
            fs.writeFileSync(dead.getCacheFilePath(source), '{}');
            const down = await quiet(() => dead.fetchWithFallback(source, fail, fixtureName));
            assert(down._source === 'fixture', `${source}: fresh {} cache + failed fetch -> fixture`);
        }
    }

    // The old public methods still work.
    {
        const svc = make();
        assert(svc.isCacheValid('alerts') === false && svc.loadCachedData('alerts') === null, 'no file: not valid, null');
        svc.saveCachedData('alerts', { a: 1 });
        assert(svc.isCacheValid('alerts') === true && svc.loadCachedData('alerts').a === 1, 'save then load round-trips');
    }

    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    console.log();
}

async function runDeadlineTests() {
    console.log('\nA trickling reply is cut at requestTimeout, not twice it:');
    {
        const trickle = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100000' });
            const t = setInterval(() => res.write(' '), 100);
            res.on('close', () => clearInterval(t));
        });
        await new Promise((resolve) => trickle.listen(0, '127.0.0.1', resolve));
        const svc = new TransitService({ requestTimeout: 500, useFixtures: true });
        let message = '';
        const started = Date.now();
        try {
            try { await svc.httpGetJson(`http://127.0.0.1:${trickle.address().port}/x`); } catch (e) { message = e.message; }
        } finally {
            trickle.closeAllConnections();
            await new Promise((resolve) => trickle.close(resolve));
        }
        const elapsed = Date.now() - started;
        assert(message.includes('timed out after 500ms'), `trickling reply rejects with "timed out after 500ms" (got "${message}")`);
        assert(elapsed < 900, `the cut comes at the deadline, not twice it (${elapsed}ms)`);
    }
    console.log();
}

// ---- spec 65: cached countdowns keep counting down ----
async function runAgeTests(service) {
    console.log('Spec 65: arrivals are reduced by the age of the cached data');
    const busPrd = (...mins) => ({ 'bustime-response': { prd: mins.map((m, i) => ({ ...GOOD_BUS, vid: String(i), prdctdn: String(m) })) } });
    const bus8 = (raw, age) => busFor(service.parseBusPredictions(raw, age), '8').arrivals.map(a => a.minutes);
    const json = (x) => JSON.stringify(x);

    // Bus: the table in the spec (ageMinutes = floor(_ageMs / 60000)).
    assert(json(bus8(busPrd(5, 19, '-2'))) === '[0,5,19]', 'bus age 0: -2 is shown as 0, as before');
    assert(json(bus8(busPrd(5, 19, '-2'), 0)) === '[0,5,19]', 'bus age 0 given explicitly: same');
    assert(json(bus8(busPrd(5, 19), 4)) === '[1,15]', 'bus age 4 (4 min 59 s): 1, 15');
    assert(json(bus8(busPrd(5, 19), 5)) === '[0,14]', 'bus age 5: 0 stays, 14');
    assert(json(bus8(busPrd(5, 19), 6)) === '[13]', 'bus age 6: the bus that left is dropped');
    assert(json(bus8(busPrd(1, 2, 10, 11, 12), 6)) === '[4,5,6]', 'bus age 6: dropped rows free slots, later buses move up');
    assert(json(bus8(busPrd(5, 19), 180)) === '[]', 'bus age 3 h: none');
    assert(json(bus8(busPrd('-2', 5), 1)) === '[4]', 'bus age 1: a negative countdown is not clamped to 0 first, so it is dropped');
    assert(json(bus8({ 'bustime-response': { prd: [{ ...GOOD_BUS, prdctdn: 'DUE' }] } }, 1)) === '[]', 'bus age 1: DUE (0) has left');
    assert(json(bus8({ 'bustime-response': { prd: [{ ...GOOD_BUS, prdctdn: 'DUE' }] } }, 0)) === '[0]', 'bus age 0: DUE stays 0');
    for (const bad of [undefined, null, NaN, -5, Infinity, 'x']) {
        assert(json(bus8(busPrd(5, 19), bad)) === '[5,19]', `bus age ${String(bad)} is treated as 0`);
    }
    const stopsAfter = service.parseBusPredictions(busPrd(5), 180);
    assert(stopsAfter.length === STOPS.bus.length && stopsAfter.every(s => s.label && s.stopName), 'bus: every stop is still listed with its label');

    // Rail: fixture times against the reply's own tmst. Red 3, 12; Brown 6, 20.
    const trainRaw = loadFixture('train-arrivals.json');
    const lineMins = (raw, route, age, nowMs) => service.parseTrainArrivals(raw, nowMs, age).find(l => l.route === route).arrivals.map(a => a.minutes);
    assert(json(lineMins(trainRaw, 'Red', 0)) === '[3,12]', 'rail age 0: Red 3, 12');
    assert(json(lineMins(trainRaw, 'Red', 4)) === '[8]', 'rail age 4: Red 3 has left, 12 -> 8');
    assert(json(lineMins(trainRaw, 'Red', 5)) === '[7]', 'rail age 5: Red 7');
    assert(json(lineMins(trainRaw, 'Brn', 4)) === '[2,16]', 'rail age 4: Brown 2, 16');
    assert(json(lineMins(trainRaw, 'Brn', 5)) === '[1,15]', 'rail age 5: Brown 1, 15');
    assert(json(lineMins(trainRaw, 'Brn', 6)) === '[0,14]', 'rail age 6: Brown 0 stays, 14');
    assert(json(lineMins(trainRaw, 'Red', 6)) === '[6]', 'rail age 6: Red 6');
    assert(json(lineMins(trainRaw, 'Red', 180)) === '[]' && json(lineMins(trainRaw, 'Brn', 180)) === '[]', 'rail age 3 h: none');
    const lines180 = service.parseTrainArrivals(trainRaw, undefined, 180);
    assert(lines180.length === STOPS.rail.lines.length && lines180.every(l => l.label), 'rail: every line is still listed with its label');

    // Rail age 0 keeps today's clamp; age > 0 uses the unclamped number.
    const late = { ctatt: { tmst: '2026-08-10T08:32:00', eta: [
        { ...GOOD_TRAIN, arrT: '2026-08-10T08:30:00', isApp: '0' },
        { ...GOOD_TRAIN, arrT: '2026-08-10T08:35:00', isApp: '0' }
    ] } };
    assert(json(lineMins(late, 'Red', 0)) === '[0,3]', 'rail age 0: a train 2 min past is shown as 0');
    assert(json(lineMins(late, 'Red', 1)) === '[2]', 'rail age 1: the unclamped -2 is dropped, 3 -> 2');
    assert(json(lineMins(trainRaw, 'Red', 2, new Date('2026-08-10T08:33:00').getTime())) === '[0,9]',
        'rail: the age is subtracted on top of a given nowMs too');

    // isApproaching
    const approaching = (age) => service.parseTrainArrivals({ ctatt: { tmst: '2026-08-10T08:32:00', eta: [GOOD_TRAIN] } }, undefined, age)
        .find(l => l.route === 'Red').arrivals.map(a => a.isApproaching);
    assert(json(approaching(0)) === '[true]', 'isApproaching is kept at age 0');
    assert(json(approaching(1)) === '[false]', 'isApproaching is false once the age is over 0');

    // End to end with aged cache files.
    const dirs = [];
    const quiet = async (fn) => {
        const warn = console.warn;
        console.warn = () => {};
        try { return await fn(); } finally { console.warn = warn; }
    };
    const aged = (ageSeconds, apiUp, cacheTimeout) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transit-age-'));
        dirs.push(dir);
        const svc = new TransitService({ cacheDir: dir, busApiKey: 'fake-key', trainApiKey: 'fake-key', cacheTimeout });
        const bodies = { getpredictions: loadFixture('bus-predictions.json'), ttarrivals: trainRaw, alerts: loadFixture('alerts.json') };
        svc.httpGetJson = async (url) => {
            if (!apiUp) throw new Error('network down');
            return bodies[Object.keys(bodies).find(k => url.includes(k))];
        };
        const when = new Date(Date.now() - ageSeconds * 1000);
        for (const [name, body] of [['bus', bodies.getpredictions], ['train', trainRaw], ['alerts', bodies.alerts]]) {
            const file = svc.getCacheFilePath(name);
            fs.writeFileSync(file, JSON.stringify(body));
            fs.utimesSync(file, when, when);
        }
        return svc;
    };

    const old = await quiet(() => aged(3 * 3600, false, 60000).getTransitData());
    assert(old.bus.source === 'expired-cache' && old.rail.source === 'expired-cache', '3 h old, API down: expired-cache');
    assert(old.bus.stops.every(s => s.arrivals.length === 0) && old.rail.lines.every(l => l.arrivals.length === 0), '3 h old: every arrivals list is empty');
    assert(old.hasAnyArrivals === false, '3 h old: hasAnyArrivals is false');
    assert(old.bus.stops.length === STOPS.bus.length && old.rail.lines.length === STOPS.rail.lines.length, '3 h old: stops and lines are still listed');

    const fresh = await aged(120, true, 300000).getTransitData();
    assert(fresh.bus.source === 'cache' && fresh.rail.source === 'cache', '2 min old and fresh: cache');
    assert(json(busFor(fresh.bus.stops, '8').arrivals.map(a => a.minutes)) === '[3,17]', '2 min old: route 8 is 3, 17 (was 5, 19)');
    assert(json(fresh.rail.lines.find(l => l.route === 'Red').arrivals.map(a => a.minutes)) === '[1,10]', '2 min old: Red is 1, 10 (was 3, 12)');
    assert(fresh.bus.stops.every(s => s.label) && fresh.rail.lines.every(l => l.label), '2 min old: labels are kept');
    assert(fresh.hasAnyArrivals === true, '2 min old: hasAnyArrivals is true');

    const justUnder = await aged(299, true, 600000).getTransitData();
    assert(json(busFor(justUnder.bus.stops, '8').arrivals.map(a => a.minutes)) === '[1,15]', '4 min 59 s old: route 8 is 1, 15');
    const five = await aged(300, true, 600000).getTransitData();
    assert(json(busFor(five.bus.stops, '8').arrivals.map(a => a.minutes)) === '[0,14]', '5 min old: route 8 is 0, 14');

    const live = await aged(3600, true, 60000).getTransitData();
    assert(live.bus.source === 'api' && json(busFor(live.bus.stops, '8').arrivals.map(a => a.minutes)) === '[5,19]', 'a live reply is not reduced');
    const fx = await new TransitService({ cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'transit-age-')), useFixtures: true }).getTransitData();
    assert(fx.bus.source === 'fixture' && json(busFor(fx.bus.stops, '8').arrivals.map(a => a.minutes)) === '[5,19]', 'a fixture is not reduced');

    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    console.log();
}

runTests().catch(error => {
    console.error('Test run failed:', error);
    process.exit(1);
});
