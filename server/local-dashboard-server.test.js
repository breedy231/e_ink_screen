#!/usr/bin/env node

/**
 * Tests for the HTTP layer of local-dashboard-server.js: the WiFi-hold
 * handshake deploy-kindle.sh waits on, the image cache key, layout choice
 * (TRMNL vs default), and /dashboard caching. Nothing here opens a socket or
 * renders: handleRequest() is driven with fake req/res objects, the clock is
 * replaced, and PNG generation is stubbed.
 * Run with: node server/local-dashboard-server.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServices } = require('./generate');
const config = require('./config');
const { computeCodeId } = require('./code-id');
// Record what the four existing alerts send (Test 12) without a network. Must
// happen before the server module is loaded, which takes the function at require
// time. With no recorder set it passes straight through to the real sender.
const notifyModule = require('./notify');
const realSendDiscord = notifyModule.sendDiscordNotification;
let sentRecorder = null;
notifyModule.sendDiscordNotification = (url, payload, opts) => {
    if (!sentRecorder) return realSendDiscord(url, payload, opts);
    sentRecorder.push(payload);
    return Promise.resolve();
};
const LocalDashboardServer = require('./local-dashboard-server');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message, detail) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}${detail !== undefined ? ` (${detail})` : ''}`);
        testsFailed++;
    }
}

function assertEquals(actual, expected, message) {
    check(actual === expected, message, `expected: ${JSON.stringify(expected)}, got: ${JSON.stringify(actual)}`);
}

// A Discord webhook would make the server send real alerts. Refuse to run.
if (config.DISCORD_WEBHOOK_URL) {
    console.error('FATAL: DISCORD_WEBHOOK_URL is set; unset it before running this test.');
    process.exit(1);
}

// ---- fakes ----------------------------------------------------------------

// 2026-10-15 20:00:00 CDT = 2026-10-16T01:00:00Z, the top of a quarter hour.
const BASE = Date.parse('2026-10-16T01:00:00Z');
const MIN = 60 * 1000;
let now = BASE;
const realDateNow = Date.now;
Date.now = () => now;

const realTrmnlMode = config.TRMNL_MODE;
const realSlotMinutes = config.TRMNL_SLOT_MINUTES;
const realKindleIp = config.KINDLE_IP;
config.TRMNL_MODE = 'off';
config.KINDLE_IP = ''; // legacy any-caller hold ack unless a test passes kindleIp
config.TRMNL_SLOT_MINUTES = 15;

function restore() {
    fs.rmSync(CACHE_ROOT, { recursive: true, force: true });
    Date.now = realDateNow;
    config.TRMNL_MODE = realTrmnlMode;
    config.TRMNL_SLOT_MINUTES = realSlotMinutes;
    config.KINDLE_IP = realKindleIp;
}

// Every server built here keeps its caches under one throwaway root, never the
// real cache/ tree. Removed at the end of the run (see restore()).
const CACHE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-server-test-'));
const REPO_CACHE = path.join(__dirname, '..', 'cache');

function makeServer(options = {}) {
    const server = new LocalDashboardServer({
        port: 3999, host: '127.0.0.1', layout: 'wild-swiss', cacheTimeout: 60000,
        cacheRoot: path.join(CACHE_ROOT, 'server'), ...options
    });
    server.log = () => {};
    return server;
}

// Entries of the real <repo>/cache, or null when it does not exist.
function listRepoCache() {
    return fs.existsSync(REPO_CACHE) ? fs.readdirSync(REPO_CACHE).sort() : null;
}

function fakeRes() {
    return {
        headersSent: false,
        statusCode: null,
        headers: null,
        body: null,
        writeHead(code, headers) { this.statusCode = code; this.headers = headers; this.headersSent = true; },
        end(body) { this.body = body; }
    };
}

// remoteAddress, when given, becomes req.socket.remoteAddress (the real
// connection peer). headers overrides the request headers.
async function get(server, url, method = 'GET', remoteAddress, headers = {}) {
    const res = fakeRes();
    const req = { url, method, headers };
    if (remoteAddress !== undefined) req.socket = { remoteAddress };
    await server.handleRequest(req, res);
    return res;
}

const text = (res) => String(res.body);

async function main() {
    // ---- hold handshake ---------------------------------------------------

    console.log('\nTest 1: fresh server');
    {
        now = BASE;
        const s = makeServer();
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', '/api/hold/status is waiting');
        assertEquals(text(await get(s, '/api/hold')), '0', '/api/hold is 0');
        assertEquals(text(await get(s, '/api/poke')), '0', '/api/poke is 0');
    }

    console.log('\nTest 2: /hold minutes parsing');
    {
        const cases = [
            ['/hold', '30 min', 'default is 30'],
            ['/hold?minutes=500', '120 min', 'capped at 120'],
            ['/hold?minutes=', '30 min', 'empty falls back to 30'],
            ['/hold?minutes=0', '1 min', '0 is raised to 1'],
            ['/hold?minutes=-0', '1 min', '-0 is raised to 1'],
            ['/hold?minutes=1.9', '1 min', 'fractions round down'],
            ['/hold?minutes=Infinity', '120 min', 'Infinity is capped at 120'],
            ['/hold?minutes=120', '120 min', '120 is kept'],
            ['/hold?minutes=1', '1 min', '1 is kept'],
            ['/hold?minutes=abc', '30 min', 'non-numeric falls back to 30'],
            ['/hold?minutes=-5', '1 min', 'negative is raised to 1'],
            ['/hold?minutes=45', '45 min', 'in-range value is kept']
        ];
        for (const [url, expected, label] of cases) {
            now = BASE;
            const s = makeServer();
            const res = await get(s, url);
            check(res.statusCode === 200 && text(res).includes(`for ${expected},`), `${url}: ${label}`,
                `status ${res.statusCode}, body ${JSON.stringify(text(res))}`);
        }
    }

    console.log('\nTest 3: hold handshake (waiting -> acked -> expired)');
    {
        now = BASE;
        const s = makeServer();
        await get(s, '/hold');
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', 'waiting after /hold until the Kindle asks');

        now = BASE + 1000;
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', 'still waiting on a later status poll');
        assertEquals(text(await get(s, '/api/hold')), '1', 'Kindle asks /api/hold: held');
        assertEquals(text(await get(s, '/api/hold/status')), 'acked', 'status is acked after the Kindle asked');

        now = BASE + 2000;
        await get(s, '/hold');
        assertEquals(text(await get(s, '/api/hold/status')), 'acked', 'extending an acked hold stays acked');

        // Past the end of the extended hold (30 min after BASE + 2000).
        now = BASE + 2000 + 30 * MIN;
        assertEquals(text(await get(s, '/api/hold')), '0', 'after the hold ends /api/hold is 0');
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', 'after the hold ends status is waiting');

        now += 1000;
        await get(s, '/hold');
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', 'a new hold after expiry is waiting again');
        now += 1000;
        assertEquals(text(await get(s, '/api/hold')), '1', 'Kindle asks again: held');
        assertEquals(text(await get(s, '/api/hold/status')), 'acked', 'new hold is acked after the Kindle asks');
    }

    console.log('\nTest 3b: only the Kindle\'s address acknowledges a hold (KINDLE_IP set)');
    {
        const KINDLE = '192.0.2.10';
        const OTHER = '192.0.2.11';
        now = BASE;

        // other address: still answers 1, never acknowledges
        let s = makeServer({ kindleIp: KINDLE });
        await get(s, '/hold');
        now = BASE + 1000;
        assertEquals(text(await get(s, '/api/hold', 'GET', OTHER)), '1', 'other address: /api/hold still answers 1');
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', 'other address: status stays waiting');

        // then the Kindle
        now = BASE + 2000;
        assertEquals(text(await get(s, '/api/hold', 'GET', KINDLE)), '1', 'Kindle address: /api/hold answers 1');
        assertEquals(text(await get(s, '/api/hold/status')), 'acked', 'Kindle address: status is acked');

        // a later manual call from elsewhere does not matter either way
        now = BASE + 3000;
        await get(s, '/api/hold', 'GET', OTHER);
        assertEquals(text(await get(s, '/api/hold/status')), 'acked', 'acked stays acked');

        // not held: both answer 0 and nothing is acknowledged
        now = BASE + 40 * MIN;
        assertEquals(text(await get(s, '/api/hold', 'GET', KINDLE)), '0', 'no hold: /api/hold is 0 for the Kindle');
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', 'no hold: status is waiting');

        // the IPv4-mapped IPv6 form of the peer counts as the Kindle
        now = BASE + 50 * MIN;
        s = makeServer({ kindleIp: KINDLE });
        await get(s, '/hold');
        now += 1000;
        await get(s, '/api/hold', 'GET', '::ffff:' + KINDLE);
        assertEquals(text(await get(s, '/api/hold/status')), 'acked', '::ffff: peer address counts as the Kindle');

        // X-Forwarded-For never counts: the real peer is someone else
        now = BASE + 60 * MIN;
        s = makeServer({ kindleIp: KINDLE });
        await get(s, '/hold');
        now += 1000;
        await get(s, '/api/hold', 'GET', OTHER, { 'x-forwarded-for': KINDLE });
        assertEquals(text(await get(s, '/api/hold/status')), 'waiting', 'X-Forwarded-For naming the Kindle does not acknowledge');
    }

    console.log('\nTest 3c: isKindleRequest');
    {
        const s = makeServer({ kindleIp: ' 192.0.2.10 ' });
        assertEquals(s.isKindleRequest({ socket: { remoteAddress: '192.0.2.10' }, headers: {} }), true, 'exact address (configured value is trimmed)');
        assertEquals(s.isKindleRequest({ socket: { remoteAddress: '::ffff:192.0.2.10' }, headers: {} }), true, '::ffff: form');
        assertEquals(s.isKindleRequest({ socket: { remoteAddress: '192.0.2.11' }, headers: {} }), false, 'other address');
        assertEquals(s.isKindleRequest({ socket: { remoteAddress: '192.0.2.101' }, headers: {} }), false, 'a longer address with the same prefix');
        assertEquals(s.isKindleRequest({ headers: {} }), false, 'no socket: false, no throw');
        assertEquals(s.isKindleRequest({ socket: {}, headers: {} }), false, 'no remoteAddress: false, no throw');
        assertEquals(s.isKindleRequest({ socket: { remoteAddress: '192.0.2.11' }, headers: { 'x-forwarded-for': '192.0.2.10' } }), false, 'X-Forwarded-For is ignored');
        assertEquals(s.isKindleRequest({ socket: { remoteAddress: '192.0.2.11' }, headers: { 'x-real-ip': '192.0.2.10', forwarded: 'for=192.0.2.10' } }), false, 'other proxy headers are ignored');
    }

    console.log('\nTest 3d: KINDLE_IP blank keeps today\'s any-caller behavior, with one startup WARN');
    for (const [label, kindleIp] of [['empty', ''], ['whitespace', '   '], ['not passed (config is blank)', undefined]]) {
        now = BASE;
        const s = makeServer(kindleIp === undefined ? {} : { kindleIp });
        const lines = [];
        s.log = (message, level) => lines.push(`${level || 'INFO'}: ${message}`);
        await get(s, '/hold');
        now = BASE + 1000;
        assertEquals(text(await get(s, '/api/hold', 'GET', '192.0.2.99')), '1', `${label}: any caller gets 1`);
        assertEquals(text(await get(s, '/api/hold/status')), 'acked', `${label}: any caller acknowledges`);
        const noSocket = makeServer(kindleIp === undefined ? {} : { kindleIp });
        await get(noSocket, '/hold');
        await get(noSocket, '/api/hold');
        assertEquals(text(await get(noSocket, '/api/hold/status')), 'acked', `${label}: a request with no socket still works`);
        s.warnIfKindleIpUnset();
        const warns = lines.filter((l) => l.startsWith('WARN') && l.includes('KINDLE_IP'));
        assertEquals(warns.length, 1, `${label}: exactly one WARN naming KINDLE_IP`);
    }
    {
        // Explicit undefined/null mean "not given": never the string "undefined".
        for (const v of [undefined, null]) {
            const s = makeServer({ kindleIp: v });
            assertEquals(s.kindleIp, '', `kindleIp: ${v} falls back to the blank config value`);
        }
        // Config value is used when the option is not given; '' still forces blank.
        config.KINDLE_IP = '192.0.2.10';
        try {
            assertEquals(makeServer({}).kindleIp, '192.0.2.10', 'config KINDLE_IP is used when no option is passed');
            assertEquals(makeServer({ kindleIp: undefined }).kindleIp, '192.0.2.10', 'explicit undefined falls back to config');
            assertEquals(makeServer({ kindleIp: '' }).kindleIp, '', "kindleIp: '' forces the blank any-caller behavior");
        } finally {
            config.KINDLE_IP = '';
        }
    }
    {
        const s = makeServer({ kindleIp: '192.0.2.10' });
        const lines = [];
        s.log = (message, level) => lines.push(`${level || 'INFO'}: ${message}`);
        s.warnIfKindleIpUnset();
        assertEquals(lines.length, 0, 'no WARN when KINDLE_IP is set');
    }

    // ---- cache folders are created on first write, not on construction ----

    console.log('\nTest 3e: constructing services creates no folders');
    {
        const before = listRepoCache();
        const root = path.join(CACHE_ROOT, 'ctor');
        fs.mkdirSync(root);
        const services = createServices({ cacheRoot: root });
        createServices(); // no root: the default paths must not be created either
        check(Object.keys(services).length >= 9, 'createServices built every service', Object.keys(services).join(','));
        assertEquals(fs.readdirSync(root).length, 0, 'nothing created under the given cache root');
        assertEquals(JSON.stringify(listRepoCache()), JSON.stringify(before), 'the real <repo>/cache is untouched');

        const missingRoot = path.join(CACHE_ROOT, 'never-created');
        makeServer({ cacheRoot: missingRoot });
        assertEquals(fs.existsSync(missingRoot), false, 'LocalDashboardServer with a cacheRoot creates nothing');
        assertEquals(JSON.stringify(listRepoCache()), JSON.stringify(before), 'and the real <repo>/cache is still untouched');
    }

    console.log('\nTest 3f: cacheRoot moves every cache path; no root keeps today\'s defaults');
    {
        const root = path.join(CACHE_ROOT, 'paths');
        const s = createServices({ cacheRoot: root });
        for (const name of ['weather', 'calendar', 'transit', 'todoist', 'fitness', 'rss', 'horoscope']) {
            assertEquals(s[name].cacheDir, root, `${name} cacheDir is the root`);
        }
        assertEquals(s.trmnl.cacheDir, path.join(root, 'trmnl'), 'trmnl cacheDir is <root>/trmnl');
        assertEquals(s.pokemon.cacheDir, path.join(root, 'pokemon'), 'pokemon cacheDir is <root>/pokemon');
        assertEquals(s.pokemon.selector.historyFile, path.join(root, 'pokemon-history.json'), 'pokemon history file moves with the root');

        const d = createServices();
        const repoCache = path.join(__dirname, '..', 'cache');
        for (const name of ['weather', 'calendar', 'transit', 'todoist', 'fitness', 'rss', 'horoscope']) {
            assertEquals(d[name].cacheDir, repoCache, `default ${name} cacheDir is cache/`);
        }
        assertEquals(d.trmnl.cacheDir, path.join(repoCache, 'trmnl'), 'default trmnl cacheDir is cache/trmnl');
        assertEquals(d.pokemon.cacheDir, path.join(repoCache, 'pokemon'), 'default pokemon cacheDir is cache/pokemon');
        assertEquals(d.pokemon.selector.historyFile, path.join(repoCache, 'pokemon-history.json'), 'default history file is cache/pokemon-history.json');
    }

    console.log('\nTest 3g: a service creates its folder on its first successful fetch');
    {
        const root = path.join(CACHE_ROOT, 'first-write', 'nested');
        const { calendar } = createServices({ cacheRoot: root });
        calendar.calendarUrl = 'http://127.0.0.1:1/not-fetched.ics';
        calendar.fetchCalendarData = async () => ({ events: [], _source: 'api', _timestamp: Date.now() });
        const data = await calendar.getCalendarData();
        assertEquals(data._source, 'api', 'the (stubbed) fetch succeeded');
        check(fs.existsSync(path.join(root, 'calendar_cache.json')), 'folder and cache file appear under the root');
        assertEquals((await calendar.getCalendarData())._source, 'cache', 'and the next call reads that cache');
    }

    console.log('\nTest 3h: a missing cache root reads through the fallback chain without throwing');
    {
        const root = path.join(CACHE_ROOT, 'missing-root');
        const s = createServices({ cacheRoot: root });
        const quiet = console.warn;
        console.warn = () => {};
        try {
            // Plain read paths on every service that has them.
            for (const name of ['calendar', 'todoist', 'fitness', 'rss']) {
                check(typeof s[name].isCacheValid === 'function' && typeof s[name].loadCachedData === 'function', `${name}: has cache read methods`);
                assertEquals(s[name].isCacheValid(), false, `${name}: no valid cache, no throw`);
                assertEquals(s[name].loadCachedData(), null, `${name}: nothing cached, no throw`);
            }
            assertEquals(s.transit.loadCachedData('bus'), null, 'transit: nothing cached, no throw');
            check(s.trmnl.hasCache() === false && s.trmnl.isCacheValid() === false, 'trmnl: no cache, no throw');
            assertEquals(await s.pokemon.cleanOldSprites(), 0, 'pokemon cleanOldSprites returns 0');

            // Whole chains, offline: unreachable sources fall to fixtures/empty/null.
            s.calendar.calendarUrl = 'http://127.0.0.1:1/x.ics';
            s.calendar.fetchCalendarData = async () => { throw new Error('offline'); };
            assertEquals((await s.calendar.getCalendarData())._source, 'unavailable', 'calendar: fetch failure with no cache is unavailable, not mock');
            s.todoist.useFixtures = true;
            assertEquals((await s.todoist.getTodoistData()).source, 'fixture', 'todoist: fixture');
            s.fitness.useFixtures = true;
            assertEquals((await s.fitness.getFitnessData()).source, 'fixture', 'fitness: fixture');
            s.rss.digestUrl = 'http://127.0.0.1:1/last_digest.json';
            s.rss.requestTimeout = 500;
            assertEquals((await s.rss.getRssData()).source, 'unavailable', 'rss: dead digest URL with no cache is unavailable, not the fixture');
            s.horoscope.useFixtures = true;
            check(await s.horoscope.getHoroscopeData(new Date()), 'horoscope: fixture');
            s.trmnl.baseUrl = 'http://127.0.0.1:1';
            s.trmnl.deviceMac = 'AA:BB:CC:DD:EE:FF';
            s.trmnl.apiKey = 'test';
            s.trmnl.requestTimeout = 500;
            assertEquals(await s.trmnl.getFormattedTrmnl(), null, 'trmnl: unreachable BYOS and no cache gives null');
        } finally {
            console.warn = quiet;
        }
        check(!fs.existsSync(path.join(root, 'trmnl', 'screen.png')), 'a failed fetch left no screen behind');
        check(!fs.existsSync(path.join(root, 'calendar_cache.json')), 'a failed calendar fetch cached nothing');
    }

    console.log('\nTest 3i: /api/calendar never shows sample events or a failure as a free day');
    {
        const quiet = console.warn;
        console.warn = () => {};
        try {
            const MARKER = { time: '', name: 'Calendar unavailable', allDay: false };
            const json = (res) => JSON.parse(text(res));
            const serverFor = (name, setup) => {
                const s = makeServer({ cacheRoot: path.join(CACHE_ROOT, name) });
                s.services.calendar.calendarUrl = 'https://calendar.invalid/x.ics';
                setup(s.services.calendar);
                return s;
            };
            const expectMarker = (body, label) => {
                assertEquals(JSON.stringify(body.today), JSON.stringify([MARKER]), `${label}: today is the one unavailable entry`);
                assertEquals(JSON.stringify(body.tomorrow), JSON.stringify([MARKER]), `${label}: tomorrow is the one unavailable entry`);
                assertEquals(JSON.stringify(body.upcoming), '[]', `${label}: upcoming is empty`);
            };

            // No CALENDAR_URL
            const unconfigured = serverFor('api-cal-unconfigured', (c) => { c.calendarUrl = ''; });
            let body = json(await get(unconfigured, '/api/calendar'));
            assertEquals(body.source, 'unconfigured', 'no CALENDAR_URL: source unconfigured');
            expectMarker(body, 'no CALENDAR_URL');
            check(!JSON.stringify(body).includes('Piano') && !JSON.stringify(body).includes('Dentist'), 'no CALENDAR_URL: no sample events');

            // Failing fetch, no cache
            const failing = serverFor('api-cal-failing', (c) => {
                c.fetchCalendarData = async () => { throw new Error('offline'); };
            });
            body = json(await get(failing, '/api/calendar'));
            assertEquals(body.source, 'unavailable', 'failed fetch, no cache: source unavailable');
            expectMarker(body, 'failed fetch, no cache');

            // The service itself never carries the entry (native layouts and the night screen read it)
            const raw = await failing.services.calendar.getFormattedCalendar();
            assertEquals(raw.today.length + raw.tomorrow.length + raw.upcoming.length, 0, 'the service result has no marker entry');

            // Working, empty calendar: empty lists, no marker
            const working = serverFor('api-cal-working', (c) => {
                c.fetchCalendarData = async () => ({ events: [], _source: 'api', _timestamp: Date.now() });
            });
            body = json(await get(working, '/api/calendar'));
            assertEquals(body.source, 'api', 'working empty calendar: source api');
            assertEquals(JSON.stringify([body.today, body.tomorrow, body.upcoming]), '[[],[],[]]', 'working empty calendar: empty lists, no marker');
        } finally {
            console.warn = quiet;
        }
    }

    // ---- cache key --------------------------------------------------------

    console.log('\nTest 4: getCacheKey');
    {
        now = BASE + MIN;
        const s = makeServer();
        const key = s.getCacheKey('/dashboard?battery=5&charging=1&t=9&device=kitchen&b=1&a=2');
        check(key.startsWith('/dashboard?device=kitchen#q'),
            'battery/charging/t and unrelated params removed, known device kept', key);

        const bare = s.getCacheKey('/dashboard');
        check(bare.startsWith('/dashboard#q'), 'bare path has no "?"', bare);

        check(s.getCacheKey('/dashboard', 'trmnl').startsWith('/dashboard?layout=trmnl#q'),
            'layout override sets layout', s.getCacheKey('/dashboard', 'trmnl'));
        check(s.getCacheKey('/dashboard?layout=debug', 'trmnl').startsWith('/dashboard?layout=trmnl#q'),
            'layout override replaces a layout param', s.getCacheKey('/dashboard?layout=debug', 'trmnl'));

        now = BASE + 14 * MIN;
        const sameQuarter = s.getCacheKey('/dashboard');
        assertEquals(sameQuarter, bare, 'same quarter hour -> same key');
        now = BASE + 15 * MIN;
        const nextQuarter = s.getCacheKey('/dashboard');
        check(nextQuarter !== bare, 'crossing a quarter-hour boundary changes the key', nextQuarter);
        assertEquals(nextQuarter.split('#')[0], bare.split('#')[0], 'only the #q suffix differs');
    }

    console.log('\nTest 4b: getCacheKey keeps only what changes the picture');
    {
        now = BASE + MIN;
        const s = makeServer();
        const k = (u, o) => s.getCacheKey(u, o);
        assertEquals(k('/dashboard?device=v0'), k('/dashboard'), '?device=v0 is the bare entry');
        assertEquals(k('/dashboard?device=V0'), k('/dashboard'), '?device=V0 is the bare entry');
        check(k('/dashboard?device=kitchen') !== k('/dashboard'), '?device=kitchen is its own entry');
        assertEquals(k('/dashboard?device=Kitchen'), k('/dashboard?device=kitchen'), 'device case is folded');
        assertEquals(k('/dashboard?device=stranger'), k('/dashboard'), 'an unknown device shares the bare entry');
        assertEquals(k('/dashboard?device=../x%00&x=1'), k('/dashboard'), 'a malformed device shares it too');
        assertEquals(k('/dashboard?grid=false'), k('/dashboard'), '?grid=false is the bare entry');
        assertEquals(k('/dashboard?grid=1'), k('/dashboard'), '?grid=1 is the bare entry');
        assertEquals(k('/dashboard?grid=TRUE'), k('/dashboard'), '?grid=TRUE is the bare entry (renderer needs exactly "true")');
        check(k('/dashboard?grid=true') !== k('/dashboard'), '?grid=true is its own entry');
        check(k('/dashboard?layout=debug') !== k('/dashboard?layout=night'), 'two layouts, two entries');
        check(k('/dashboard?layout=debug').startsWith('/dashboard?layout=debug#q'), 'layout parameter kept without an override');
        assertEquals(k('/dashboard?layout=debug', 'trmnl').split('#')[0], '/dashboard?layout=trmnl', 'override wins');
        check(k('/dashboard.png') !== k('/dashboard'), 'the path stays in the key');
        assertEquals(k('/dashboard?x=1&y=2&device=kitchen&grid=true').split('#')[0],
            '/dashboard?device=kitchen&grid=true', 'sorted, junk dropped');
    }

    console.log('\nTest 6c: junk query parameters do not multiply renders, images or device entries');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer();
        let calls = 0;
        s.generateDashboardBuffer = async () => { calls++; return Buffer.from('png'); };
        const devicesBefore = s.deviceAlerts.devices.size;
        for (let i = 0; i < 200; i++) {
            const res = await get(s, `/dashboard?x=${i}&device=a${i}`);
            if (res.statusCode !== 200) { check(false, 'junk request answered 200', res.statusCode); break; }
        }
        assertEquals(calls, 1, '200 junk requests: 1 render');
        assertEquals(s.imageCache.size, 1, '1 cached image');
        assertEquals(s.deviceAlerts.devices.size, devicesBefore, 'device entries did not grow');
        assertEquals(s.deviceAlerts.devices.size, 1, 'devices.size is 1');
        check(s.getCacheKey('/dashboard?device=lab') === s.getCacheKey('/dashboard')
            && makeServer({ monitoredDevices: ['v0', 'lab'] }).getCacheKey('/dashboard?device=lab')
                === s.getCacheKey('/dashboard'),
            'a device with no profile shares the bare entry even when monitored');

        await get(s, '/dashboard?device=kitchen');
        assertEquals(s.imageCache.size, 2, '?device=kitchen adds one entry');
        await get(s, '/dashboard?device=V0');
        assertEquals(s.imageCache.size, 2, '?device=V0 adds none');
        await get(s, '/dashboard?grid=false');
        assertEquals(s.imageCache.size, 2, '?grid=false adds none');
        await get(s, '/dashboard?grid=true');
        assertEquals(s.imageCache.size, 3, '?grid=true adds one');
    }

    console.log('\nTest 6d: a stranger\'s fetch raises no alert and does not vouch for the desk Kindle');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = new LocalDashboardServer({
            services: createServices({ mockData: true }), port: 0,
            cacheRoot: path.join(CACHE_ROOT, 'server'),
        });
        s.log = () => {};
        s.discordWebhookUrl = 'https://example.invalid/hook';
        const sent = [];
        sentRecorder = sent;
        s.generateDashboardBuffer = async () => Buffer.from('png');
        const v0 = s.deviceAlerts.get('v0');
        const lastBefore = v0.staleness.lastFetchAt;
        now = BASE + MIN;
        const res = await get(s, '/dashboard?device=stranger&battery=5&charging=0');
        sentRecorder = null;
        assertEquals(res.statusCode, 200, 'answers 200');
        assertEquals(sent.length, 0, 'no alert was sent');
        assertEquals(v0.staleness.lastFetchAt, lastBefore, 'v0 lastFetchAt unchanged');
        now = BASE;
    }

    // ---- layout choice ----------------------------------------------------

    console.log('\nTest 5: resolveLayout');
    {
        now = BASE;
        const s = makeServer();
        let trmnlCalls = 0;
        let trmnlResult = null;
        s.services.trmnl.getFormattedTrmnl = async () => { trmnlCalls++; return trmnlResult; };
        const url = (q = '') => new URL(`http://127.0.0.1:3999/dashboard${q}`);

        for (const mode of ['off', 'only', 'alternate']) {
            config.TRMNL_MODE = mode;
            trmnlCalls = 0;
            assertEquals(await s.resolveLayout(url('?layout=debug')), 'debug', `?layout=debug wins in ${mode}`);
            assertEquals(trmnlCalls, 0, `explicit layout does not ask TRMNL in ${mode}`);
        }

        config.TRMNL_MODE = 'off';
        trmnlCalls = 0;
        assertEquals(await s.resolveLayout(url()), 'wild-swiss', 'off: default layout');
        assertEquals(trmnlCalls, 0, 'off: TRMNL is never asked');

        config.TRMNL_MODE = 'only';
        trmnlResult = null;
        assertEquals(await s.resolveLayout(url()), 'wild-swiss', 'only + no TRMNL screen: default layout, never trmnl');
        trmnlResult = { source: 'api' };
        trmnlCalls = 0;
        assertEquals(await s.resolveLayout(url()), 'trmnl', 'only + TRMNL screen: trmnl');
        assertEquals(trmnlCalls, 1, 'only: TRMNL is asked exactly once per request');

        config.TRMNL_MODE = 'alternate';
        trmnlResult = { source: 'api' };
        const slotMs = config.TRMNL_SLOT_MINUTES * 60000;
        const slot = Math.floor(BASE / slotMs);
        const evenSlotStart = (slot % 2 === 0 ? slot : slot + 1) * slotMs;
        now = evenSlotStart + MIN;
        assertEquals(await s.resolveLayout(url()), 'trmnl', 'alternate: even slot -> trmnl');
        now = evenSlotStart + slotMs + MIN;
        trmnlCalls = 0;
        assertEquals(await s.resolveLayout(url()), 'wild-swiss', 'alternate: odd slot -> default layout');
        assertEquals(trmnlCalls, 0, 'alternate: odd slot does not ask TRMNL');
        now = evenSlotStart + 2 * slotMs + MIN;
        assertEquals(await s.resolveLayout(url()), 'trmnl', 'alternate: next even slot -> trmnl');
        trmnlResult = null;
        assertEquals(await s.resolveLayout(url()), 'wild-swiss', 'alternate: even slot with no TRMNL screen falls back');

        config.TRMNL_MODE = 'off';
        now = BASE;
    }

    // ---- /dashboard -------------------------------------------------------

    console.log('\nTest 6: /dashboard caching (stubbed render)');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer();
        let calls = 0;
        s.generateDashboardBuffer = async () => { calls++; return Buffer.from('png'); };

        const a = await get(s, '/dashboard?battery=50&t=1');
        now = BASE + 20 * 1000;
        const b = await get(s, '/dashboard?battery=49&t=2');
        assertEquals(calls, 1, 'same minute, different battery/t: rendered once');
        check(a.statusCode === 200 && b.statusCode === 200, 'both answer 200', `${a.statusCode}, ${b.statusCode}`);
        check(a.headers['Content-Type'] === 'image/png' && b.headers['Content-Type'] === 'image/png',
            'both are image/png');
        check(Buffer.isBuffer(a.body) && a.body.equals(Buffer.from('png')) && b.body.equals(Buffer.from('png')),
            'both carry the stub bytes');

        await get(s, '/dashboard?device=kitchen&battery=50');
        assertEquals(calls, 2, '?device=kitchen is a separate cache entry');
        await get(s, '/dashboard?device=kitchen&battery=10');
        assertEquals(calls, 2, 'and is itself cached');

        now = BASE + 2 * MIN;
        await get(s, '/dashboard');
        assertEquals(calls, 3, 'after the cache TTL (60s) a new render happens');
    }

    console.log('\nTest 6b: ?battery= is cleaned before it reaches the screen');
    {
        const { batteryLevelFromQuery } = LocalDashboardServer;
        assertEquals(typeof batteryLevelFromQuery, 'function', 'batteryLevelFromQuery is exported as a property');
        const expected = [
            ['78', '78'], ['078', '78'], ['0', '0'], ['100', '100'],
            ['N/A', null], ['101', null], ['-5', null], ['7.5', null],
            ['50%', null], [' 50', null], ['', null], [null, null],
        ];
        for (const [raw, want] of expected) {
            assertEquals(batteryLevelFromQuery(raw), want, `batteryLevelFromQuery(${JSON.stringify(raw)})`);
        }

        // A fresh server per request, so the render cache cannot answer instead.
        const statsFor = async (url) => {
            now = BASE;
            config.TRMNL_MODE = 'off';
            const s = makeServer();
            let seen;
            s.generateDashboardBuffer = async (layout, deviceStats) => { seen = deviceStats; return Buffer.from('png'); };
            const res = await get(s, url);
            check(res.statusCode === 200, `${url} answers 200`, res.statusCode);
            return seen;
        };
        const good = await statsFor('/dashboard?battery=078&charging=1');
        assertEquals(good && good.battery.level, '78', 'battery=078 reaches the renderer as "78"');
        assertEquals(good && good.charging, true, 'charging flag is untouched');
        assertEquals(await statsFor('/dashboard?battery=N/A'), null, 'battery=N/A: no deviceStats');
        assertEquals(await statsFor('/dashboard?battery=101'), null, 'battery=101: no deviceStats');
        assertEquals(await statsFor('/dashboard'), null, 'no battery param: no deviceStats');
    }

    console.log('\nTest 6e: a stranger\'s battery is not drawn, and does not leave a drawn-on entry for the desk Kindle');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer();
        const seen = [];
        s.generateDashboardBuffer = async (layout, deviceStats) => { seen.push(deviceStats); return Buffer.from('png'); };

        await get(s, '/dashboard?device=stranger&battery=3');
        assertEquals(seen.length, 1, 'stranger: one render');
        assertEquals(seen[0], null, 'stranger: renderer gets null');

        await get(s, '/dashboard?battery=90');
        assertEquals(seen.length, 2, 'desk Kindle after a stranger: a second render');
        assertEquals(seen[1] && seen[1].battery.level, '90', 'desk Kindle: renderer gets level 90');

        await get(s, '/dashboard?device=stranger');
        await get(s, '/dashboard');
        await get(s, '/dashboard?device=stranger&battery=3');
        assertEquals(seen.length, 2, 'later stranger and no-battery calls are served from cache');

        await get(s, '/dashboard?battery=49');
        assertEquals(seen.length, 2, 'desk Kindle again: served from the entry drawn with stats');

        // `constructor` is a valid device id but not an own key of the profiles.
        const c = makeServer();
        const cSeen = [];
        c.generateDashboardBuffer = async (layout, deviceStats) => { cSeen.push(deviceStats); return Buffer.from('png'); };
        await get(c, '/dashboard?device=constructor&battery=3');
        assertEquals(cSeen[0], null, '?device=constructor: renderer gets null');
        await get(c, '/dashboard?battery=90');
        assertEquals(cSeen.length, 2, '?device=constructor then the desk Kindle: a second render');

        // A device with a profile still gets its level drawn.
        const k = makeServer();
        let kSeen;
        k.generateDashboardBuffer = async (layout, deviceStats) => { kSeen = deviceStats; return Buffer.from('png'); };
        await get(k, '/dashboard?device=kitchen&battery=40');
        assertEquals(kSeen && kSeen.battery.level, '40', '?device=kitchen: renderer gets level 40');
    }

    console.log('\nTest 7: /dashboard render failure');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer();
        let fail = true;
        let calls = 0;
        s.generateDashboardBuffer = async () => {
            calls++;
            if (fail) throw new Error('canvas exploded');
            return Buffer.from('png');
        };
        const res = await get(s, '/dashboard');
        assertEquals(res.statusCode, 500, 'render error -> 500');
        let parsed = null;
        try { parsed = JSON.parse(text(res)); } catch (e) { /* asserted below */ }
        check(parsed && typeof parsed.error === 'string' && parsed.details === 'canvas exploded',
            'body is JSON with error and details', text(res));
        assertEquals(s.imageCache.size, 0, 'nothing is cached');
        fail = false;
        const ok = await get(s, '/dashboard');
        check(ok.statusCode === 200 && calls === 2, 'next request renders again and succeeds', `status ${ok.statusCode}, calls ${calls}`);
    }

    console.log('\nTest 8: methods and unknown paths');
    {
        const s = makeServer();
        assertEquals((await get(s, '/dashboard', 'POST')).statusCode, 405, 'POST /dashboard -> 405');
        assertEquals((await get(s, '/health', 'POST')).statusCode, 405, 'POST /health -> 405');
        assertEquals((await get(s, '/nope')).statusCode, 404, '/nope -> 404');
    }
    console.log('\nTest 9: failed alert sends are retried, capped at 3 (wiring)');
    {
        const s = makeServer();
        // An unparseable webhook URL rejects inside notify.js with no network.
        s.discordWebhookUrl = 'not a url';
        const lines = [];
        s.log = (message, level) => lines.push(`${level || 'INFO'}: ${message}`);
        const device = s.deviceAlerts.get('v0');
        const tick = () => new Promise((resolve) => setImmediate(resolve));
        for (let i = 0; i < 4; i++) {
            s.checkBatteryAndNotify(device, 10, '0');
            await tick();
        }
        const sends = lines.filter((l) => l.includes('sending Discord notification')).length;
        const retries = lines.filter((l) => l.includes('will retry')).length;
        const giveUps = lines.filter((l) => l.includes('not retrying')).length;
        assertEquals(sends, 3, 'battery alert is attempted 3 times, not 4');
        assertEquals(retries, 2, 'first two failures say they will retry');
        assertEquals(giveUps, 1, 'third failure is not retried');

        // Staleness: walk the timer path through the same wiring.
        const s2 = makeServer();
        s2.discordWebhookUrl = 'not a url';
        const lines2 = [];
        s2.log = (message, level) => lines2.push(`${level || 'INFO'}: ${message}`);
        now = BASE;
        s2.checkStaleness();           // enters active hours: grace anchor
        await tick();
        now = BASE + 60 * MIN;
        for (let i = 0; i < 4; i++) {
            s2.checkStaleness();
            await tick();
        }
        assertEquals(lines2.filter((l) => l.includes('Silent for')).length, 3, 'staleness alert is attempted 3 times, not 4');
        now = BASE;
    }

    console.log('\nTest 10: /health shows each feed and each monitored device');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer();
        let healthFetchCalls = 0;
        const health = async () => {
            const before = fetchCalls;
            const res = await get(s, '/health');
            healthFetchCalls += fetchCalls - before;
            return { res, body: JSON.parse(text(res)) };
        };
        const FEEDS = ['weather', 'calendar', 'todoist', 'fitness', 'rss',
            'transit-bus', 'transit-train', 'transit-alerts'];

        // No service fetch method may run for /health (path helpers are not fetches).
        let fetchCalls = 0;
        for (const service of Object.values(s.services)) {
            for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(service))) {
                if (/^(get|fetch)/.test(name) && !/Path/.test(name) && typeof service[name] === 'function') {
                    service[name] = async () => { fetchCalls++; return {}; };
                }
            }
        }

        let { res, body } = await health();
        assertEquals(res.statusCode, 200, 'fresh: 200');
        assertEquals(body.status, 'healthy', 'fresh: status healthy');
        for (const key of ['timestamp', 'uptime', 'version', 'layout', 'cache', 'trmnl']) {
            check(key in body, `fresh: old key ${key} still present`);
        }
        assertEquals(JSON.stringify(Object.keys(body.feeds)), JSON.stringify(FEEDS),
            'fresh: feeds listed in fixed order, no horoscope');
        check(FEEDS.every((n) => body.feeds[n].state === 'unknown'), 'fresh: every feed unknown');
        assertEquals(body.feeds.todoist.lastOkAt, null, 'fresh: lastOkAt null');
        assertEquals(body.feeds.todoist.failures, 0, 'fresh: failures 0');
        assertEquals(JSON.stringify(Object.keys(body.devices)), '["v0"]', 'fresh: only v0 listed');
        assertEquals(body.devices.v0.monitored, true, 'fresh: v0 monitored');
        assertEquals(body.devices.v0.lastFetchAt, null, 'fresh: v0 lastFetchAt null');

        // A failing todoist, through the real /api/todoist route.
        let todoistFails = true;
        s.services.todoist.getTodoistData = async () => {
            s.feedHealth.report('todoist', todoistFails
                ? { outcome: 'failed', error: new Error('Todoist API returned HTTP 503 from https://api.todoist.com/x?token=SECRET') }
                : { outcome: 'ok' });
            return {};
        };
        await get(s, '/api/todoist');
        ({ res, body } = await health());
        assertEquals(res.statusCode, 200, 'failing todoist: still 200');
        assertEquals(body.status, 'healthy', 'failing todoist: status still healthy');
        assertEquals(body.feeds.todoist.state, 'failing', 'failing todoist: state failing');
        assertEquals(body.feeds.todoist.failures, 1, 'failing todoist: failures 1');
        assertEquals(body.feeds.todoist.failingSince, new Date(BASE).toISOString(), 'failing todoist: failingSince is an ISO string');
        check(body.feeds.todoist.lastError.includes('HTTP 503'), 'failing todoist: lastError kept');
        check(!text(res).includes('api.todoist.com') && !text(res).includes('SECRET'), 'failing todoist: URL not in the body', text(res));
        assertEquals(body.feeds.weather.state, 'unknown', 'failing todoist: others unaffected');

        todoistFails = false;
        now = BASE + 5 * MIN;
        await get(s, '/api/todoist');
        ({ body } = await health());
        assertEquals(body.feeds.todoist.state, 'ok', 'recovered: state ok');
        assertEquals(body.feeds.todoist.failingSince, null, 'recovered: failingSince null');
        assertEquals(body.feeds.todoist.lastOkAt, new Date(BASE + 5 * MIN).toISOString(), 'recovered: lastOkAt is the fake now');

        // Horoscope is listed only once it has been reported.
        s.feedHealth.report('horoscope', { outcome: 'ok' });
        ({ body } = await health());
        assertEquals(JSON.stringify(Object.keys(body.feeds)), JSON.stringify([...FEEDS, 'horoscope']),
            'horoscope listed last once reported');
        assertEquals(body.feeds.horoscope.state, 'ok', 'horoscope state ok');

        // Devices.
        s.generateDashboardBuffer = async () => Buffer.from('png');
        now = BASE + 10 * MIN;
        await get(s, '/dashboard?battery=50');
        ({ body } = await health());
        assertEquals(body.devices.v0.lastFetchAt, new Date(BASE + 10 * MIN).toISOString(), 'v0 lastFetchAt is the fake now');
        now = BASE + 20 * MIN;
        await get(s, '/dashboard?device=stranger');
        ({ body } = await health());
        assertEquals(body.devices.v0.lastFetchAt, new Date(BASE + 10 * MIN).toISOString(), 'stranger: v0 unchanged');
        check(!('stranger' in body.devices), 'stranger: not listed');

        assertEquals(healthFetchCalls, 0, '/health called no service fetch method');
    }

    console.log('\nTest 11: /health lists every monitored device');
    {
        now = BASE;
        const s = makeServer({ monitoredDevices: ['v0', 'kitchen'] });
        s.generateDashboardBuffer = async () => Buffer.from('png');
        now = BASE + MIN;
        await get(s, '/dashboard?device=kitchen');
        const body = JSON.parse(text(await get(s, '/health')));
        assertEquals(JSON.stringify(Object.keys(body.devices)), '["v0","kitchen"]', 'v0 and kitchen listed');
        assertEquals(body.devices.kitchen.lastFetchAt, new Date(BASE + MIN).toISOString(), 'kitchen lastFetchAt set');
        assertEquals(body.devices.v0.lastFetchAt, null, 'v0 untouched by kitchen fetch');
        now = BASE;
    }

    console.log('\nTest 11b: /health shows which code is running (spec 78)');
    {
        now = BASE;
        const s = makeServer();
        let body = JSON.parse(text(await get(s, '/health')));
        const real = computeCodeId();
        assertEquals(body.code.id, real.id, 'default server: code.id is computeCodeId().id');
        assertEquals(body.code.files, real.files, 'default server: code.files matches');
        check(typeof body.code.id === 'string' && body.code.files > 0, 'default server: a real id from real files');
        assertEquals(body.code.startedAt, new Date(BASE).toISOString(), 'startedAt is when the server object was made');
        for (const key of ['status', 'timestamp', 'uptime', 'version', 'layout', 'cache', 'trmnl', 'feeds', 'devices']) {
            check(key in body, `old /health key kept: ${key}`);
        }
        assertEquals(body.version, '2.0.0', 'version unchanged');

        const injected = makeServer({ codeId: { id: 'abc', files: 1 } });
        body = JSON.parse(text(await get(injected, '/health')));
        assertEquals(JSON.stringify({ id: body.code.id, files: body.code.files }), '{"id":"abc","files":1}', 'codeId option shows in /health');

        const unknown = makeServer({ codeId: { id: null, files: 0 } });
        const res = await get(unknown, '/health');
        body = JSON.parse(text(res));
        assertEquals(res.statusCode, 200, 'null id: still 200');
        assertEquals(body.status, 'healthy', 'null id: status still healthy');
        assertEquals(body.code.id, null, 'null id shown as null');

        // A process that was not restarted keeps its old id and start time.
        const first = JSON.parse(text(await get(s, '/health'))).code;
        now = BASE + 90 * MIN;
        const later = JSON.parse(text(await get(s, '/health')));
        const again = JSON.parse(text(await get(s, '/health')));
        assertEquals(later.code.startedAt, first.startedAt, 'startedAt same after the clock moves');
        assertEquals(again.code.startedAt, first.startedAt, 'startedAt same on a second call');
        assertEquals(later.code.id, first.id, 'id same after the clock moves');
        now = BASE;
    }

    console.log('\nTest 11c: /health shows whether pictures can be drawn (spec 80)');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer({ monitoredDevices: ['v0', 'kitchen'] });
        let broken = false;
        let errorText = 'canvas exploded';
        s.generateDashboardBuffer = async (layout) => {
            if (broken || layout === 'nope' || layout === '../x') throw new Error(errorText);
            return Buffer.from('png');
        };
        const render = async () => {
            const res = await get(s, '/health');
            return { res, render: JSON.parse(text(res)).render };
        };

        let { res, render: r } = await render();
        assertEquals(r.state, 'unknown', 'new server: render unknown');
        assertEquals(r.failures, 0, 'new server: failures 0');
        assertEquals(r.lastOkAt, null, 'new server: lastOkAt null');
        assertEquals(res.statusCode, 200, 'new server: 200');

        await get(s, '/dashboard');
        ({ render: r } = await render());
        assertEquals(r.state, 'ok', 'one good render: ok');
        assertEquals(r.lastOkAt, new Date(BASE).toISOString(), 'one good render: lastOkAt is the fake now');
        assertEquals(s.feedHealth.get('render').state, 'unknown', 'render is not tracked by the feed tracker');
        check(!('render' in JSON.parse(text(await get(s, '/health'))).feeds), 'render is not in feeds');

        // Three failed renders (each in its own quarter hour so none is cached).
        broken = true;
        for (let i = 1; i <= 3; i++) {
            now = BASE + i * 15 * MIN;
            assertEquals((await get(s, '/dashboard')).statusCode, 500, `failed render ${i}: 500 as before`);
        }
        ({ res, render: r } = await render());
        assertEquals(res.statusCode, 200, 'failing: /health still 200');
        assertEquals(JSON.parse(text(res)).status, 'healthy', 'failing: status still healthy');
        assertEquals(r.state, 'failing', 'three failed renders: failing');
        assertEquals(r.failures, 3, 'three failed renders: failures 3');
        assertEquals(r.failingSince, new Date(BASE + 15 * MIN).toISOString(), 'failingSince is the first failure');
        assertEquals(r.lastOkAt, new Date(BASE).toISOString(), 'lastOkAt kept while failing');
        assertEquals(r.lastError, 'canvas exploded', 'lastError kept');

        // Hand-opened layouts change nothing, good or bad.
        now = BASE + 60 * MIN;
        for (const url of ['/dashboard?layout=nope', '/dashboard?layout=../x', '/dashboard?layout=night']) {
            assertEquals((await get(s, url)).statusCode, 500, `${url}: 500 as before`);
        }
        broken = false;
        assertEquals((await get(s, '/dashboard?layout=debug')).statusCode, 200, 'good ?layout=debug: 200');
        assertEquals((await get(s, '/dashboard?layout=nope')).statusCode, 500, 'nope still 500 when not broken');
        ({ render: r } = await render());
        assertEquals(r.state, 'failing', 'hand-opened layouts: still failing');
        assertEquals(r.failures, 3, 'hand-opened layouts: failures unchanged');

        // An empty ?layout= is a bare request: it counts.
        now = BASE + 70 * MIN;
        broken = true;
        await get(s, '/dashboard?layout=');
        ({ render: r } = await render());
        assertEquals(r.failures, 4, 'empty ?layout= counts as a bare request');
        broken = false;

        // A good bare render clears it.
        now = BASE + 75 * MIN;
        assertEquals((await get(s, '/dashboard')).statusCode, 200, 'good bare render: 200');
        ({ render: r } = await render());
        assertEquals(r.state, 'ok', 'recovered: ok');
        assertEquals(r.failures, 0, 'recovered: failures 0');
        assertEquals(r.lastError, null, 'recovered: lastError null');
        assertEquals(r.failingSince, null, 'recovered: failingSince null');
        assertEquals(r.lastOkAt, new Date(BASE + 75 * MIN).toISOString(), 'recovered: lastOkAt is the fake now');
    }

    console.log('\nTest 11c2: /health shows whether the e-ink optimizer works (spec 81)');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer();
        const optimizerOf = async () => JSON.parse(text(await get(s, '/health'))).optimizer;
        let o = await optimizerOf();
        assertEquals(o.state, 'unknown', 'new server: optimizer unknown');
        assertEquals(o.failures, 0, 'new server: failures 0');
        s.renderHealth.report('optimizer', { outcome: 'failed', error: "exit code 1: ModuleNotFoundError: No module named 'PIL'" });
        o = await optimizerOf();
        assertEquals(o.state, 'failing', 'after a failed call: failing');
        assertEquals(o.failures, 1, 'after a failed call: failures 1');
        check(o.lastError.includes('No module named'), 'lastError shows why');
        assertEquals(JSON.parse(text(await get(s, '/health'))).render.state, 'unknown', 'render block is not touched');
        s.renderHealth.report('optimizer', { outcome: 'ok' });
        o = await optimizerOf();
        assertEquals(o.state, 'ok', 'after a good call: ok');
        assertEquals(o.lastError, null, 'after a good call: lastError null');
        assertEquals(o.lastOkAt, new Date(BASE).toISOString(), 'lastOkAt is the fake now');
    }

    console.log('\nTest 11d: a cached answer reports nothing; only the desk Kindle\'s renders count (spec 80, 98)');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer({ monitoredDevices: ['v0', 'kitchen'] });
        let broken = false;
        s.generateDashboardBuffer = async (layout, stats) => {
            if (broken) throw new Error('render failed');
            return Buffer.from('png');
        };
        const renderOf = async () => JSON.parse(text(await get(s, '/health'))).render;

        await get(s, '/dashboard');
        broken = true;
        assertEquals((await get(s, '/dashboard?device=kitchen')).statusCode, 500, 'kitchen render fails: 500 as before');
        let r = await renderOf();
        assertEquals(r.state, 'ok', 'failed ?device=kitchen: render unchanged (ok)');
        assertEquals(r.failures, 0, 'failed ?device=kitchen: failures 0');

        // A good bare render is cached; a cached answer reports nothing.
        broken = false;
        s.renderHealth.report('render', { outcome: 'failed', error: 'earlier failure' });
        assertEquals((await get(s, '/dashboard')).statusCode, 200, 'cached bare answer: 200');
        r = await renderOf();
        assertEquals(r.state, 'failing', 'cached bare answer: still failing (it reported nothing)');
        assertEquals(r.failures, 1, 'cached bare answer: failures still 1');

        // A throw while resolving the layout is a failed render too.
        const t = makeServer();
        t.resolveLayout = async () => { throw new Error('BYOS check blew up'); };
        assertEquals((await get(t, '/dashboard')).statusCode, 500, 'resolveLayout throws: 500');
        assertEquals(JSON.parse(text(await get(t, '/health'))).render.state, 'failing', 'resolveLayout throws: failing');

        // A throw after the render (writing the answer) is not a render failure.
        const w = makeServer();
        w.generateDashboardBuffer = async () => Buffer.from('png');
        const res = fakeRes();
        const realWriteHead = res.writeHead;
        let writeFailed = false;
        res.writeHead = function (...args) {
            if (!writeFailed) { writeFailed = true; throw new Error('socket closed'); }
            return realWriteHead.apply(this, args);
        };
        await w.handleDashboardRequest({ url: '/dashboard' }, res, new URL('/dashboard', 'http://x'));
        const wr = JSON.parse(text(await get(w, '/health'))).render;
        assertEquals(wr.state, 'ok', 'write error after a good render: still ok');
        assertEquals(wr.failures, 0, 'write error after a good render: failures 0');
    }

    console.log('\nTest 11f: only the desk Kindle\'s renders reach the render record (spec 98)');
    {
        config.TRMNL_MODE = 'off';
        const failOne = async (s, url, minute) => {
            now = BASE + minute * MIN; // its own quarter hour, so nothing is cached
            return (await get(s, url)).statusCode;
        };
        const build = (monitored) => {
            const s = makeServer({ monitoredDevices: monitored });
            s.broken = true;
            s.generateDashboardBuffer = async () => {
                if (s.broken) throw new Error('render failed');
                return Buffer.from('png');
            };
            return s;
        };
        const renderOf = async (s) => JSON.parse(text(await get(s, '/health'))).render;

        // Failures with no device, ?device=v0 and ?device=V0 count.
        for (const [name, url] of [['no device', '/dashboard'], ['device=v0', '/dashboard?device=v0'], ['device=V0', '/dashboard?device=V0'], ['device= (empty)', '/dashboard?device=']]) {
            const s = build(['v0', 'kitchen']);
            assertEquals(await failOne(s, url, 15), 500, `${name}: 500`);
            assertEquals((await renderOf(s)).failures, 1, `${name}: counts`);
        }

        // Kitchen, a stranger and an invalid id do not.
        for (const [name, url] of [['kitchen', '/dashboard?device=kitchen'], ['stranger', '/dashboard?device=stranger'], ['invalid id', '/dashboard?device=../x%00']]) {
            const s = build(['v0', 'kitchen']);
            assertEquals(await failOne(s, url, 15), 500, `${name}: 500 as before`);
            const r = await renderOf(s);
            assertEquals(r.state, 'unknown', `${name}: render untouched`);
            assertEquals(r.failures, 0, `${name}: failures 0`);
        }

        // A good kitchen / stranger render does not clear a desk outage; a good desk render does.
        const s = build(['v0', 'kitchen']);
        for (const m of [15, 30, 45]) await failOne(s, '/dashboard', m);
        assertEquals((await renderOf(s)).failures, 3, 'desk failures counted');
        s.broken = false;
        assertEquals(await failOne(s, '/dashboard?device=kitchen', 60), 200, 'good kitchen render: 200');
        assertEquals(await failOne(s, '/dashboard?device=stranger', 61), 200, 'good stranger render: 200');
        let r = await renderOf(s);
        assertEquals(r.state, 'failing', 'good kitchen/stranger renders leave the outage');
        assertEquals(r.failures, 3, 'failures still 3');
        assertEquals(await failOne(s, '/dashboard?device=V0', 75), 200, 'good desk render: 200');
        r = await renderOf(s);
        assertEquals(r.state, 'ok', 'a good desk render clears it');

        // A resolveLayout failure for the kitchen is not counted either.
        const t = makeServer({ monitoredDevices: ['v0', 'kitchen'] });
        t.resolveLayout = async () => { throw new Error('BYOS check blew up'); };
        assertEquals((await get(t, '/dashboard?device=kitchen')).statusCode, 500, 'kitchen resolveLayout throws: 500');
        assertEquals((await renderOf(t)).state, 'unknown', 'kitchen resolveLayout throws: untouched');
        assertEquals((await get(t, '/dashboard')).statusCode, 500, 'desk resolveLayout throws: 500');
        assertEquals((await renderOf(t)).state, 'failing', 'desk resolveLayout throws: failing');
        now = BASE;
    }

    console.log('\nTest 11e: an address in the render error is not shown on /health (spec 80)');
    {
        now = BASE;
        config.TRMNL_MODE = 'off';
        const s = makeServer();
        s.generateDashboardBuffer = async () => {
            throw new Error('fetch failed for https://secret.example.com/cal?token=SECRET123');
        };
        await get(s, '/dashboard');
        const res = await get(s, '/health');
        const render = JSON.parse(text(res)).render;
        assertEquals(render.state, 'failing', 'url error: failing');
        check(render.lastError.includes('fetch failed for'), 'url error: message kept', render.lastError);
        check(!text(res).includes('secret.example.com') && !text(res).includes('SECRET123'),
            'url error: address not in /health', text(res));
    }

    console.log('\nTest 12: the four existing alerts send the same embeds (same as before the sendAlert refactor; checked against HEAD)');
    {
        const RealDate = Date;
        class FrozenDate extends RealDate {
            constructor(...args) { if (args.length) super(...args); else super(now); }
        }
        global.Date = FrozenDate;
        const sent = [];
        sentRecorder = sent;
        const tick = () => new Promise((resolve) => setImmediate(resolve));
        try {
            const timeAt = (ms) => new RealDate(ms).toLocaleString('en-US', { timeZone: config.TIMEZONE });

            // battery
            now = BASE;
            let s = makeServer();
            s.discordWebhookUrl = 'https://example.invalid/hook';
            s.checkBatteryAndNotify(s.deviceAlerts.get('v0'), 10, '0');
            await tick();
            // bedtime (21:10 CDT, inside the window)
            now = BASE + 70 * MIN;
            s.checkBedtimeAndNotify(s.deviceAlerts.get('v0'), 10, '0');
            await tick();
            // staleness
            now = BASE;
            s.checkStaleness();
            now = BASE + 60 * MIN;
            s.checkStaleness();
            await tick();
            // trmnl staleness
            now = BASE;
            s.checkTrmnlStalenessAndNotify({ source: 'expired-cache', fetchedAt: BASE - 5 * MIN });
            now = BASE + 40 * MIN;
            s.checkTrmnlStalenessAndNotify({ source: 'expired-cache', fetchedAt: BASE - 5 * MIN });
            await tick();

            const label = s.deviceAlerts.get('v0').profile.label;
            const expected = [
                {
                    title: `${label} Battery Low`,
                    description: 'Battery at **10%**. Time to charge soon.',
                    color: 0xFEE75C,
                    fields: [
                        { name: 'Device', value: label, inline: true },
                        { name: 'Battery', value: '10%', inline: true },
                        { name: 'Severity', value: 'Low', inline: true },
                        { name: 'Time', value: timeAt(BASE), inline: true }
                    ]
                },
                {
                    title: `${label} Needs Charging Tonight`,
                    description: 'Battery at **10%** going into the overnight window. It will likely die before morning — put it on the charger tonight.',
                    color: 0xE67E22,
                    fields: [
                        { name: 'Device', value: label, inline: true },
                        { name: 'Battery', value: '10%', inline: true },
                        { name: 'Safe level', value: `${config.BEDTIME_SAFE_LEVEL}%`, inline: true },
                        { name: 'Time', value: timeAt(BASE + 70 * MIN), inline: true }
                    ]
                },
                {
                    title: `${label} Silent`,
                    description: `No fetch from **${label}** in **60 min** during active hours. It may be dead, crashed, or off WiFi.`,
                    color: 0xED4245,
                    fields: [
                        { name: 'Device', value: label, inline: true },
                        { name: 'Silent for', value: '60 min', inline: true },
                        { name: 'Time', value: timeAt(BASE + 60 * MIN), inline: true }
                    ]
                },
                {
                    title: 'Kindle Dashboard Screen Stale',
                    description: `BYOS screen fetches have been failing — the Kindle is showing a screen last fetched **45 min ago**. Check the BYOS container / Mac reachability (\`${config.TRMNL_BASE_URL}\`).`,
                    color: 0xE67E22,
                    fields: [
                        { name: 'Stale for', value: '45 min', inline: true },
                        { name: 'BYOS', value: String(config.TRMNL_BASE_URL), inline: true },
                        { name: 'Time', value: timeAt(BASE + 40 * MIN), inline: true }
                    ]
                }
            ];
            assertEquals(sent.length, 4, 'four alerts sent');
            for (let i = 0; i < expected.length; i++) {
                check(JSON.stringify(sent[i]) === JSON.stringify(expected[i]),
                    `alert ${i + 1} embed unchanged`, JSON.stringify(sent[i]));
            }
        } finally {
            sentRecorder = null;
            global.Date = RealDate;
            now = BASE;
        }
    }

    // ---- feed alerts (spec 69) --------------------------------------------

    // A server with a (fake) webhook whose alerts are recorded, not sent. Todoist
    // and CTA are given keys and stubbed fetches, so a failure goes through the
    // real service -> loadFeed -> FeedHealth -> checkFeedAndNotify path.
    // The services log each failed fetch; the feed tests cause hundreds.
    const realConsoleWarn = console.warn;
    const realConsoleError = console.error;
    console.warn = () => {};
    console.error = (...args) => { if (!/fetch failed|health report/.test(String(args[0]))) realConsoleError(...args); };
    const feedTick = () => new Promise((resolve) => setImmediate(resolve));
    function makeFeedServer({ webhook = 'https://example.invalid/hook' } = {}) {
        const s = makeServer({ cacheRoot: fs.mkdtempSync(path.join(CACHE_ROOT, 'feed-')) });
        s.discordWebhookUrl = webhook;
        s.alerts = [];
        s.sendAlert = (embed) => { s.alerts.push(embed); };
        s.todoistOk = false;
        s.services.todoist.apiToken = 'tok';
        s.services.todoist.fetchTasksAndProjects = async () => {
            if (!s.todoistOk) throw new Error('Todoist API returned HTTP 503 from https://api.todoist.com/x?token=SECRET');
            return s.services.todoist.loadFixture();
        };
        s.fitnessOk = false;
        s.services.fitness.fetchAll = async () => { throw new Error('FitLocal down'); };
        return s;
    }
    const dropTodoistCache = (s) => fs.rmSync(s.services.todoist.feedCache().file, { force: true });
    // Ask /api/todoist every 10 minutes from `from` (inclusive) to `to` (inclusive); returns statuses.
    async function pollTodoist(s, from, to) {
        const statuses = [];
        for (let t = from; t <= to; t += 10 * MIN) {
            now = t;
            statuses.push((await get(s, '/api/todoist')).statusCode);
            await feedTick();
        }
        return statuses;
    }
    const allEqual = (arr, v) => arr.every((x) => x === v);

    console.log('\nTest 13: a feed failing for 2 hours sends one alert');
    {
        const s = makeFeedServer();
        const statuses = await pollTodoist(s, BASE, BASE + 150 * MIN);
        assertEquals(s.alerts.length, 1, 'one alert for 2h30 of failures');
        check(allEqual(statuses, 200), 'every answer is still 200', statuses.join(','));
        const e = s.alerts[0];
        assertEquals(e.title, 'Todoist feed failing', 'title names the feed');
        assertEquals(e.color, 0xE67E22, 'orange');
        // The alert goes out at the first poll at or after 2 h: 13th failure.
        assertEquals(e.description,
            `No good reply for **2h 0m** (13 tries). The server has had no good reply since it started, so the tile may show sample data.`,
            'description: never worked since start');
        assertEquals(e.fields.map((f) => f.name).join(','), 'Last error,Time', 'fields');
        assertEquals(e.fields[1].value, new Date(BASE + 120 * MIN).toLocaleString('en-US', { timeZone: config.TIMEZONE }), 'Time field is the Chicago time of the alert');
        check(e.fields[0].value.includes('HTTP 503'), 'Last error is shown');
        check(!/https?:\/\/|SECRET|api\.todoist/.test(JSON.stringify(e)), 'no URL, key or token in the embed', JSON.stringify(e));
        now = BASE;
    }

    console.log('\nTest 14: works once, then fails for 2 hours: a second alert, with the last good time');
    {
        const s = makeFeedServer();
        await pollTodoist(s, BASE, BASE + 150 * MIN);
        assertEquals(s.alerts.length, 1, 'first outage: one alert');
        s.todoistOk = true;
        now = BASE + 160 * MIN;
        await get(s, '/api/todoist');
        await feedTick();
        dropTodoistCache(s); // the cache file has a real mtime and would look fresh
        s.todoistOk = false;
        const statuses = await pollTodoist(s, BASE + 170 * MIN, BASE + 310 * MIN);
        assertEquals(s.alerts.length, 2, 'second outage: a second alert');
        check(allEqual(statuses, 200), 'every answer still 200');
        const e = s.alerts[1];
        const lastOk = new Date(BASE + 160 * MIN).toLocaleString('en-US', { timeZone: config.TIMEZONE });
        assertEquals(e.description,
            `No good reply for **2h 0m** (13 tries). The screen shows data from **${lastOk}**.`,
            'description names the last good time');
        now = BASE;
    }

    console.log('\nTest 15: only the CTA bus call fails');
    {
        const s = makeFeedServer();
        const transit = s.services.transit;
        transit.busApiKey = 'k';
        transit.trainApiKey = '';
        transit.fetchBusPredictions = async () => { throw new Error('CTA bus down'); };
        transit.fetchAlerts = async () => ({ CTAAlerts: { ErrorCode: '0', Alert: [] } });
        const statuses = [];
        for (let t = BASE; t <= BASE + 150 * MIN; t += 10 * MIN) {
            now = t;
            statuses.push((await get(s, '/api/transit')).statusCode);
            await feedTick();
        }
        assertEquals(s.alerts.length, 1, 'one alert');
        assertEquals(s.alerts[0].title, 'CTA bus feed failing', 'it is the bus feed');
        check(allEqual(statuses, 200), 'every answer still 200');
        now = BASE;
    }

    console.log('\nTest 16: Todoist and FitLocal both failing: one alert each');
    {
        const s = makeFeedServer();
        for (let t = BASE; t <= BASE + 150 * MIN; t += 10 * MIN) {
            now = t;
            await get(s, '/api/todoist');
            await get(s, '/api/fitness');
            await feedTick();
        }
        const titles = s.alerts.map((a) => a.title).sort();
        assertEquals(JSON.stringify(titles), JSON.stringify(['FitLocal feed failing', 'Todoist feed failing']), 'one alert per feed');
        now = BASE;
    }

    console.log('\nTest 17: no webhook: no alert, no throw');
    {
        const s = makeFeedServer({ webhook: '' });
        const statuses = await pollTodoist(s, BASE, BASE + 150 * MIN);
        assertEquals(s.alerts.length, 0, 'nothing sent');
        check(allEqual(statuses, 200), 'every answer still 200');
        assertEquals(s.feedAlerts.size, 0, 'no alert state was even made');
        now = BASE;
    }

    console.log('\nTest 18: sendAlert throws: the API request still answers 200');
    {
        const s = makeFeedServer();
        let calls = 0;
        s.sendAlert = () => { calls++; throw new Error('boom'); };
        const statuses = await pollTodoist(s, BASE, BASE + 150 * MIN);
        check(calls >= 1, 'sendAlert was tried');
        check(allEqual(statuses, 200), 'every answer still 200', statuses.join(','));
        now = BASE;
    }

    console.log('\nTest 19: a send that fails each time is tried 3 times, then quiet');
    {
        const s = makeFeedServer({ webhook: 'not a url' });
        const real = LocalDashboardServer.prototype.sendAlert;
        let tries = 0;
        s.sendAlert = (embed, onFailed) => { tries++; return real.call(s, embed, onFailed); };
        const lines = [];
        s.log = (message, level) => lines.push(`${level || 'INFO'}: ${message}`);
        await pollTodoist(s, BASE, BASE + 200 * MIN);
        assertEquals(tries, 3, 'sent 3 times, not more');
        assertEquals(lines.filter((l) => l.includes('Discord notification error')).length, 3, 'three failures logged');
        assertEquals(lines.filter((l) => l.includes('will retry')).length, 2, 'two said they will retry');
        assertEquals(lines.filter((l) => l.includes('not retrying')).length, 1, 'the last gave up');
        check(!lines.some((l) => l.includes('not a url') || l.includes('SECRET')), 'logs hold no webhook or secret');
        now = BASE;
    }

    console.log('\nTest 20: weather needs only 2 failures; an unconfigured feed never alerts');
    {
        const s = makeFeedServer();
        for (let i = 0; i < 2; i++) {
            now = BASE + i * 130 * MIN;
            s.feedHealth.report('weather', { outcome: 'failed', error: new Error('down') });
        }
        assertEquals(s.alerts.length, 1, 'weather: 2 failures over 2h10 alert');
        assertEquals(s.alerts[0].title, 'Weather feed failing', 'weather title');
        s.feedHealth.report('calendar', { outcome: 'unconfigured' });
        assertEquals(s.alerts.length, 1, 'unconfigured feed: no alert');
        now = BASE;
    }

    // ---- render alert (spec 82) -------------------------------------------

    // A server whose bare /dashboard render can be broken; alerts are recorded.
    function makeRenderServer({ webhook = 'https://example.invalid/hook' } = {}) {
        const s = makeFeedServer({ webhook });
        s.renderBroken = true;
        s.generateDashboardBuffer = async () => {
            if (s.renderBroken) throw new Error('canvas failed for https://secret.example.com/x?token=SECRET');
            return Buffer.from('png');
        };
        return s;
    }
    // Ask /dashboard at each time in `times` (ms since BASE, in minutes); returns statuses.
    async function pollRender(s, minutes) {
        const statuses = [];
        for (const m of minutes) {
            now = BASE + m * MIN;
            statuses.push((await get(s, '/dashboard')).statusCode);
            await feedTick();
        }
        return statuses;
    }

    console.log('\nTest 21: 3 render failures within a minute: no alert');
    {
        const s = makeRenderServer();
        const statuses = await pollRender(s, [0, 0.2, 0.5]);
        assertEquals(s.alerts.length, 0, 'no alert');
        check(allEqual(statuses, 500), 'every answer is still 500', statuses.join(','));
        now = BASE;
    }

    console.log('\nTest 22: failures every 15 min for 1 h: exactly one alert, at 30 min');
    {
        const s = makeRenderServer();
        let alertsAt = [];
        for (const m of [0, 15, 30, 45, 60]) {
            const before = s.alerts.length;
            await pollRender(s, [m]);
            if (s.alerts.length > before) alertsAt.push(m);
        }
        assertEquals(s.alerts.length, 1, 'one alert');
        assertEquals(alertsAt.join(','), '30', 'sent on the first failure at or after 30 min');
        const e = s.alerts[0];
        assertEquals(e.title, 'Dashboard cannot draw', 'title');
        assertEquals(e.color, 0xED4245, 'red');
        assertEquals(e.description,
            'Every picture has failed for **30m** (3 tries). The Kindle is not getting a new screen.',
            'description');
        assertEquals(e.fields.map((f) => f.name).join(','), 'Last error,Time', 'fields');
        assertEquals(e.fields[1].value, new Date(BASE + 30 * MIN).toLocaleString('en-US', { timeZone: config.TIMEZONE }), 'Time field');
        check(e.fields[0].value.includes('canvas failed'), 'Last error shown', e.fields[0].value);
        check(!/https?:\/\/|SECRET|secret\.example/.test(JSON.stringify(e)), 'no address or key in the embed', JSON.stringify(e));
        now = BASE;
    }

    console.log('\nTest 23: 2 render failures 40 min apart: no alert');
    {
        const s = makeRenderServer();
        await pollRender(s, [0, 40]);
        assertEquals(s.alerts.length, 0, 'no alert');
        now = BASE;
    }

    console.log('\nTest 24: good render, then 40 min of failures again: a second alert');
    {
        const s = makeRenderServer();
        await pollRender(s, [0, 15, 30, 45]);
        assertEquals(s.alerts.length, 1, 'first outage: one alert');
        s.renderBroken = false;
        assertEquals((await pollRender(s, [60]))[0], 200, 'good render: 200');
        s.renderBroken = true;
        await pollRender(s, [120, 135, 150, 165]);
        assertEquals(s.alerts.length, 2, 'second outage: a second alert');
        now = BASE;
    }

    console.log('\nTest 25: render alert send fails each time: 3 tries, then quiet');
    {
        const s = makeRenderServer({ webhook: 'not a url' });
        const real = LocalDashboardServer.prototype.sendAlert;
        let tries = 0;
        s.sendAlert = (embed, onFailed) => { tries++; return real.call(s, embed, onFailed); };
        const lines = [];
        s.log = (message, level) => lines.push(`${level || 'INFO'}: ${message}`);
        await pollRender(s, [0, 15, 30, 45, 60, 75, 90, 105]);
        assertEquals(tries, 3, 'sent 3 times, not more');
        assertEquals(lines.filter((l) => l.includes('will retry')).length, 2, 'two said they will retry');
        assertEquals(lines.filter((l) => l.includes('not retrying')).length, 1, 'the last gave up');
        check(!lines.filter((l) => /Alert|Discord|notification/.test(l)).some((l) => l.includes('not a url') || l.includes('SECRET')), 'alert logs hold no webhook or secret');
        now = BASE;
    }

    console.log('\nTest 26: render alert with no webhook, or a sendAlert that throws: answered 500, no throw');
    {
        const s = makeRenderServer({ webhook: '' });
        const statuses = await pollRender(s, [0, 15, 30, 45]);
        assertEquals(s.alerts.length, 0, 'no webhook: nothing sent');
        check(allEqual(statuses, 500), 'no webhook: every answer 500', statuses.join(','));

        const t = makeRenderServer();
        let calls = 0;
        t.sendAlert = () => { calls++; throw new Error('boom'); };
        const tStatuses = await pollRender(t, [0, 15, 30, 45, 60, 75]);
        assertEquals(calls, 3, 'throwing sendAlert: tried 3 times, then quiet');
        check(allEqual(tStatuses, 500), 'throwing sendAlert: every answer 500', tStatuses.join(','));

        // The same through the real sendAlert with a throwing webhook sender is covered by Test 25.
        now = BASE;
    }

    console.log('\nTest 27: optimizer failures never raise the render alert');
    {
        const s = makeRenderServer();
        s.renderBroken = false;
        for (const m of [0, 15, 30, 45, 60]) {
            now = BASE + m * MIN;
            s.renderHealth.report('optimizer', { outcome: 'failed', error: 'no PIL' });
        }
        assertEquals(s.alerts.length, 0, 'no alert for the optimizer');
        now = BASE;
    }

    console.warn = realConsoleWarn;
    console.error = realConsoleError;

}

main().then(() => {
    restore();
    console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
    process.exit(testsFailed > 0 ? 1 : 0);
}).catch((err) => {
    restore();
    console.error('Test run crashed:', err);
    process.exit(1);
});
