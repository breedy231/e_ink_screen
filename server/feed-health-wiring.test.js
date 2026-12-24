#!/usr/bin/env node

/**
 * Tests that each data service reports to FeedHealth, and that createServices
 * shares one tracker. The tracker itself is tested in feed-health.test.js.
 * Run with: node server/feed-health-wiring.test.js
 *
 * No network: httpGetJson / fetchCalendarData / fetchFeed are stubbed on the
 * service instance, RSS talks to a loopback server.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { FeedHealth } = require('./feed-health');
const WeatherService = require('./weather-service');
const CalendarService = require('./calendar-service');
const TodoistService = require('./todoist-service');
const FitnessService = require('./fitness-service');
const RssService = require('./rss-service');
const TransitService = require('./transit-service');
const HoroscopeService = require('./horoscope-service');
const { createServices } = require('./generate');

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

const tmpDirs = [];
function tempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-health-wiring-'));
    tmpDirs.push(dir);
    return dir;
}

const states = (health) => Object.fromEntries(Object.entries(health.all()).map(([k, v]) => [k, v.state]));
const warnQuiet = (fn) => async (...args) => {
    const orig = console.warn;
    console.warn = () => {};
    try {
        return await fn(...args);
    } finally {
        console.warn = orig;
    }
};

/**
 * Run one scenario for a service:
 *   build(health, dir) -> service, call(service) -> the data request.
 * Checks the state after a good fetch, a rejected one, a bad body, a missing
 * key, a fresh cache; and that a service with no tracker still works.
 */
async function runFeed(name, { build, call, good, bad, reject, unconfigured }) {
    console.log(`\n${name}:`);
    const quietCall = warnQuiet(call);

    // good fetch
    let h = new FeedHealth();
    let svc = build(h, tempDir());
    good(svc);
    await quietCall(svc);
    assert(h.get(name).state === 'ok' && h.get(name).lastOkAt !== null, 'a good fetch is ok');

    // fresh cache, nothing tried: a new tracker learns the feed is ok from the cache age
    const dir = tempDir();
    h = new FeedHealth();
    svc = build(h, dir);
    good(svc);
    await quietCall(svc);
    h = new FeedHealth();
    svc = build(h, dir);
    reject(svc); // would fail if it were called
    await quietCall(svc);
    assert(h.get(name).state === 'ok' && h.get(name).failures === 0, 'a fresh cache reports cached: ok, nothing tried');

    // rejected fetch
    h = new FeedHealth();
    svc = build(h, tempDir());
    reject(svc);
    await quietCall(svc);
    assert(h.get(name).state === 'failing' && h.get(name).failures === 1, 'a rejected fetch is failing');
    assert(!/SECRET|https?:\/\//.test(h.get(name).lastError || ''), 'lastError holds no address');
    await quietCall(svc);
    assert(h.get(name).failures === 2, 'a second failure counts');

    // bad body
    if (bad) {
        h = new FeedHealth();
        svc = build(h, tempDir());
        bad(svc);
        await quietCall(svc);
        assert(h.get(name).state === 'failing', 'a bad body is failing');
    }

    // missing key / address
    if (unconfigured) {
        h = new FeedHealth();
        svc = build(h, tempDir());
        unconfigured(svc);
        await quietCall(svc);
        assert(h.get(name).state === 'unconfigured', 'no key or address is unconfigured');
    }

    // no tracker: works as before
    svc = build(undefined, tempDir());
    good(svc);
    let threw = false;
    try { await quietCall(svc); } catch (e) { threw = true; }
    assert(!threw, 'with no health option it works as before');
}

const fail = () => Promise.reject(new Error('GET https://api.example.com/SECRET?key=SECRET failed'));

async function main() {
    console.log('\n🧪 Running feed health wiring tests\n');

    await runFeed('weather', {
        build: (health, cacheDir) => new WeatherService({ cacheDir, health }),
        call: (s) => s.getWeatherData(),
        good: (s) => { s.httpGetJson = async () => ({ current: { temperature_2m: 70 } }); },
        bad: (s) => { s.httpGetJson = async () => ({ error: true, reason: 'bad' }); },
        reject: (s) => { s.httpGetJson = fail; }
    });

    await runFeed('calendar', {
        build: (health, cacheDir) => new CalendarService({ cacheDir, health, calendarUrl: 'https://cal.example.com/SECRET' }),
        call: (s) => s.getCalendarData(),
        good: (s) => { s.fetchCalendarData = async () => ({ events: [], _source: 'api', _timestamp: 1 }); },
        reject: (s) => { s.fetchCalendarData = fail; },
        unconfigured: (s) => { s.calendarUrl = ''; }
    });

    const todoistGood = (s) => { s.apiToken = 't'; s.httpGetJson = async () => ({ results: [] }); };
    await runFeed('todoist', {
        build: (health, cacheDir) => new TodoistService({ cacheDir, health, apiToken: 't' }),
        call: (s) => s.getTodoistData(),
        good: todoistGood,
        bad: (s) => { s.httpGetJson = async () => ({}); },
        reject: (s) => { s.httpGetJson = fail; },
        unconfigured: (s) => { s.apiToken = ''; }
    });

    await runFeed('fitness', {
        build: (health, cacheDir) => new FitnessService({ cacheDir, health, apiKey: 'k', apiUrl: 'http://fit.example' }),
        call: (s) => s.getFitnessData(),
        good: (s) => {
            s.httpGetJson = async (p) => (p === '/recovery-summary' ? { muscles: [] } : p === '/health-snapshots' ? [] : {});
        },
        bad: (s) => { s.httpGetJson = async () => ({}); },
        reject: (s) => { s.httpGetJson = fail; },
        unconfigured: (s) => { s.apiKey = ''; }
    });

    // RSS has no stubbable method for the request itself: use a loopback server.
    let rssBody = '{"themes":[]}';
    let rssStatus = 200;
    const server = http.createServer((req, res) => {
        res.writeHead(rssStatus, { 'Content-Type': 'application/json' });
        res.end(rssBody);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const rssUrl = `http://127.0.0.1:${server.address().port}/digest.json`;
    try {
        await runFeed('rss', {
            build: (health, cacheDir) => new RssService({ cacheDir, health, digestUrl: rssUrl }),
            call: (s) => s.getRssData(),
            good: () => { rssBody = '{"themes":[]}'; rssStatus = 200; },
            bad: () => { rssBody = '{}'; rssStatus = 200; },
            reject: () => { rssBody = 'down'; rssStatus = 500; },
            unconfigured: (s) => { s.digestUrl = ''; }
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }

    // ---- transit: three sources, three names ----
    console.log('\ntransit:');
    const busOk = { 'bustime-response': { prd: [{ rt: '8', stpid: '1', prdctdn: '5' }] } };
    const stub = (s, { bus = busOk, train = { ctatt: {} }, alerts = { CTAAlerts: {} } } = {}) => {
        s.httpGetJson = async (url) => {
            const body = url.includes('getpredictions') ? bus : url.includes('ttarrivals') ? train : alerts;
            if (body instanceof Error) throw body;
            return body;
        };
    };
    const quietTransit = warnQuiet((s) => s.getTransitData());
    {
        const h = new FeedHealth();
        const s = new TransitService({ cacheDir: tempDir(), health: h, busApiKey: 'b', trainApiKey: 't' });
        stub(s);
        await quietTransit(s);
        assert(JSON.stringify(states(h)) === JSON.stringify({ 'transit-bus': 'ok', 'transit-train': 'ok', 'transit-alerts': 'ok' }),
            'all three good: transit-bus, transit-train, transit-alerts are ok');
    }
    {
        const h = new FeedHealth();
        const s = new TransitService({ cacheDir: tempDir(), health: h, busApiKey: 'b', trainApiKey: 't' });
        stub(s, { bus: new Error('bus down https://ctabustracker.com/x?key=SECRET') });
        await quietTransit(s);
        const st = states(h);
        assert(st['transit-bus'] === 'failing' && st['transit-train'] === 'ok' && st['transit-alerts'] === 'ok',
            'only the bus failing marks only transit-bus');
        assert(!h.get('transit-bus').lastError.includes('SECRET'), 'the bus error holds no key');
    }
    {
        const h = new FeedHealth();
        const s = new TransitService({ cacheDir: tempDir(), health: h, busApiKey: 'b', trainApiKey: 't' });
        stub(s, { bus: {}, train: { ctatt: { errCd: '101' } }, alerts: {} });
        await quietTransit(s);
        const st = states(h);
        assert(st['transit-bus'] === 'failing' && st['transit-train'] === 'failing' && st['transit-alerts'] === 'failing',
            'bad bodies mark each source failing');
    }
    {
        const h = new FeedHealth();
        const s = new TransitService({ cacheDir: tempDir(), health: h, busApiKey: '', trainApiKey: '' });
        s.busApiKey = '';
        s.trainApiKey = '';
        stub(s);
        await quietTransit(s);
        const st = states(h);
        assert(st['transit-bus'] === 'unconfigured' && st['transit-train'] === 'unconfigured' && st['transit-alerts'] === 'ok',
            'no CTA keys: bus and train unconfigured, keyless alerts ok');
    }
    {
        const h = new FeedHealth();
        const s = new TransitService({ cacheDir: tempDir(), health: h, useFixtures: true });
        await quietTransit(s);
        assert(Object.keys(h.all()).length === 0, 'fixture mode reports nothing');
    }
    {
        const dir = tempDir();
        const first = new TransitService({ cacheDir: dir, health: new FeedHealth(), busApiKey: 'b', trainApiKey: 't' });
        stub(first);
        await quietTransit(first);
        const h = new FeedHealth();
        const s = new TransitService({ cacheDir: dir, health: h, busApiKey: 'b', trainApiKey: 't' });
        s.httpGetJson = async () => { throw new Error('should not be called'); };
        await quietTransit(s);
        assert(Object.values(states(h)).every(v => v === 'ok') && Object.keys(h.all()).length === 3,
            'fresh caches report cached: all three ok, nothing tried');
        const plain = new TransitService({ cacheDir: tempDir(), busApiKey: 'b', trainApiKey: 't' });
        stub(plain);
        const data = await quietTransit(plain);
        assert(data && data.bus.source === 'api', 'transit with no health option works as before');
    }

    // ---- fixture / mock modes report nothing ----
    console.log('\nFixture and mock modes:');
    {
        const h = new FeedHealth();
        const dir = tempDir();
        await warnQuiet(async () => {
            await new TodoistService({ cacheDir: dir, health: h, useFixtures: true }).getTodoistData();
            await new FitnessService({ cacheDir: dir, health: h, useFixtures: true }).getFitnessData();
            await new RssService({ cacheDir: dir, health: h, useFixtures: true }).getRssData();
            await new WeatherService({ cacheDir: dir, health: h, mockData: true }).getWeatherData();
            await new CalendarService({ cacheDir: dir, health: h, mockData: true }).getCalendarData();
            await new HoroscopeService({ cacheDir: dir, health: h, useFixtures: true }).getHoroscopeData();
        })();
        assert(Object.keys(h.all()).length === 0, 'fixture or mock mode reports nothing');
    }

    // ---- horoscope ----
    console.log('\nhoroscope:');
    {
        const NOW = new Date('2027-01-15T18:00:00Z'); // after the fixture's column date
        const quiet = warnQuiet((s) => s.getHoroscopeData(NOW));
        const xml = (s) => s.loadFixtureFeed();

        let h = new FeedHealth();
        let s = new HoroscopeService({ cacheDir: tempDir(), health: h, feedUrl: 'http://x', retryMs: 0 });
        s.fetchFeed = async () => xml(s);
        await quiet(s);
        assert(h.get('horoscope').state === 'ok', 'a parsed feed is ok');

        h = new FeedHealth();
        s = new HoroscopeService({ cacheDir: tempDir(), health: h, feedUrl: 'http://x', retryMs: 0 });
        s.fetchFeed = fail;
        await quiet(s);
        assert(h.get('horoscope').state === 'failing' && !/SECRET/.test(h.get('horoscope').lastError), 'a rejected feed is failing');

        h = new FeedHealth();
        s = new HoroscopeService({ cacheDir: tempDir(), health: h, feedUrl: 'http://x', retryMs: 0 });
        s.fetchFeed = async () => '<rss><channel><item><title>Lakefront</title></item></channel></rss>';
        await quiet(s);
        assert(Object.keys(h.all()).length === 0, 'no column in the feed (not out yet) reports nothing');

        h = new FeedHealth();
        s = new HoroscopeService({ cacheDir: tempDir(), health: h, retryMs: 0 });
        s.feedUrl = '';
        await quiet(s);
        assert(h.get('horoscope').state === 'unconfigured', 'no feed address is unconfigured');

        h = new FeedHealth();
        s = new HoroscopeService({ cacheDir: tempDir(), health: h, feedUrl: 'http://x', retryMs: 0 });
        s.fetchFeed = fail;
        await quiet(s);
        s.fetchFeed = async () => '';
        await quiet(s);
        assert(h.get('horoscope').state === 'failing' && h.get('horoscope').failures === 2, 'an empty reply is a failure, not unconfigured');

        const dir = tempDir();
        s = new HoroscopeService({ cacheDir: dir, feedUrl: 'http://x', retryMs: 0 });
        s.fetchFeed = async () => xml(s);
        const first = await quiet(s);
        h = new FeedHealth();
        s = new HoroscopeService({ cacheDir: dir, health: h, feedUrl: 'http://x', retryMs: 0 });
        s.fetchFeed = fail;
        const cachedNow = new Date(`${first.date}T18:00:00Z`);
        const hit = await s.getHoroscopeData(cachedNow);
        assert(hit.source === 'cache' && h.get('horoscope').state === 'ok', "today's cached column reports cached: ok, nothing tried");

        s = new HoroscopeService({ cacheDir: tempDir(), feedUrl: 'http://x', retryMs: 0 });
        s.fetchFeed = async () => xml(s);
        const data = await quiet(s);
        assert(data.source === 'api', 'with no health option it works as before');
    }

    // ---- createServices ----
    console.log('\ncreateServices:');
    {
        const h = new FeedHealth();
        const services = createServices({ health: h, cacheRoot: tempDir() });
        assert(!('health' in services) && !Object.values(services).includes(h), 'the tracker is not in the returned object');
        const reporting = ['weather', 'calendar', 'transit', 'todoist', 'fitness', 'rss', 'horoscope'];
        assert(reporting.every(n => services[n].health === h), 'every feed service gets the given tracker');

        const own = createServices({ cacheRoot: tempDir() });
        const trackers = new Set(reporting.map(n => own[n].health));
        assert(trackers.size === 1 && [...trackers][0] instanceof FeedHealth, 'without one, a single tracker is made and shared');
        assert(!('health' in own), 'and it is not in the returned object either');
    }

    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
