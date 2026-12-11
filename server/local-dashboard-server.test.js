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
const config = require('./config');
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
    Date.now = realDateNow;
    config.TRMNL_MODE = realTrmnlMode;
    config.TRMNL_SLOT_MINUTES = realSlotMinutes;
    config.KINDLE_IP = realKindleIp;
}

function makeServer(options = {}) {
    // The services built by the constructor create their cache directories
    // (cache/...) on construction. Nothing in this test needs them, so make
    // the real cache/ tree untouchable for the duration of the constructor.
    const realMkdirSync = fs.mkdirSync;
    fs.mkdirSync = () => {};
    let server;
    try {
        server = new LocalDashboardServer({ port: 3999, host: '127.0.0.1', layout: 'wild-swiss', cacheTimeout: 60000, ...options });
    } finally {
        fs.mkdirSync = realMkdirSync;
    }
    server.log = () => {};
    return server;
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

    // ---- cache key --------------------------------------------------------

    console.log('\nTest 4: getCacheKey');
    {
        now = BASE + MIN;
        const s = makeServer();
        const key = s.getCacheKey('/dashboard?battery=5&charging=1&t=9&device=kitchen&b=1&a=2');
        check(key.startsWith('/dashboard?a=2&b=1&device=kitchen#q'),
            'battery/charging/t removed, device kept, params sorted', key);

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
