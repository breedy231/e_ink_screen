#!/usr/bin/env node

/**
 * Tests for RssService
 * Run with: node server/rss-service.test.js
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const RssService = require('./rss-service');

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

// The reply when there is no digest to show: one theme that says so, never sample stories.
function isUnavailable(r) {
    return r.source === 'unavailable' && r.generated === null && r.lead === null
        && r.themes.length === 1 && r.themes[0].title === 'Digest unavailable'
        && r.themes[0].summary === '' && Array.isArray(r.themes[0].items) && r.themes[0].items.length === 0
        && r.alsoCount === '?' && r.watchCount === '?' && typeof r._timestamp === 'number';
}

async function runTests() {
    console.log('\n🧪 Running RssService Tests\n');

    const service = new RssService({ useFixtures: true });

    console.log('Fixture fallback:');
    const data = await service.getRssData();
    assert(data.source === 'fixture', 'useFixtures serves fixture source');
    assert(typeof data.generated === 'string', 'generated timestamp passes through');
    assert(typeof data.lead === 'string' && data.lead.length > 0, 'lead passes through');

    console.log('\nThemes:');
    assert(data.themes.length > 0 && data.themes.length <= 4, 'themes present and capped at 4');
    assert(data.themes.every(t => t.items.length <= 3), 'items per theme capped at 3');
    assert(data.themes[0].title && data.themes[0].summary, 'theme carries title and summary');
    assert(data.themes[0].items[0].feed !== undefined, 'items carry feed name');

    console.log('\nCounts:');
    assert(typeof data.watchCount === 'number', 'watchCount is numeric');
    assert(typeof data.alsoCount === 'number', 'alsoCount is numeric');

    console.log('\nCaps on oversized input:');
    const big = service.parseDigest({
        generated: '2026-09-10T08:00:00',
        lead: 'lead',
        themes: Array.from({ length: 8 }, (_, i) => ({
            title: `T${i}`, summary: 's',
            items: Array.from({ length: 6 }, (_, j) => ({ feed: `f${j}`, title: `i${j}` }))
        })),
        videos: [1, 2, 3],
        also: [1, 2]
    });
    assert(big.themes.length === 4, '8 themes trimmed to 4');
    assert(big.themes[0].items.length === 3, '6 items trimmed to 3');
    assert(big.watchCount === 3 && big.alsoCount === 2, 'counts reflect raw array sizes');

    console.log('\nEmpty digest:');
    const empty = service.parseDigest({});
    assert(empty.themes.length === 0 && empty.lead === null, 'empty digest parses to empty shape');

    console.log('\nNo digest address:');
    const noAddress = new RssService({ cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-')) });
    noAddress.digestUrl = '';
    assert(isUnavailable(await noAddress.getRssData()), 'no digest URL, no cache -> unavailable placeholder');

    console.log('\nUnreachable digest server:');
    const noUrl = new RssService({
        digestUrl: 'http://127.0.0.1:1/last_digest.json',
        requestTimeout: 500,
        cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'))
    });
    const fallback = await noUrl.getRssData();
    assert(isUnavailable(fallback), 'unreachable URL with no cache -> unavailable placeholder, not the fixture');

    console.log('\nparseDigest tolerates odd shapes:');
    const strThemes = service.parseDigest({ themes: 'x', videos: 'abc' });
    assert(Array.isArray(strThemes.themes) && strThemes.themes.length === 0, 'themes as string -> []');
    assert(strThemes.watchCount === 0, 'videos as string -> watchCount 0');
    const objThemes = service.parseDigest({ themes: { a: 1 }, also: { length: 9 } });
    assert(objThemes.themes.length === 0 && objThemes.alsoCount === 0, 'themes/also as object -> empty / 0');
    const oddThemes = service.parseDigest({
        themes: [
            null,
            'str',
            { title: 'A', summary: 's', items: 5 },
            { title: 'B', summary: 's', items: 'abc' },
            { title: 'C', summary: 's', items: [null, 'x', { feed: 'f', title: 'i' }] }
        ]
    });
    assert(oddThemes.themes.map(t => t.title).join(',') === 'A,B,C', 'null / non-object themes skipped');
    assert(oddThemes.themes[0].items.length === 0 && oddThemes.themes[1].items.length === 0, 'items not an array -> []');
    assert(oddThemes.themes[2].items.length === 1 && oddThemes.themes[2].items[0].title === 'i', 'null / non-object items skipped');
    const junkFirst = service.parseDigest({
        themes: [null, null, null, null, { title: 'T1' }, { title: 'T2' }]
    });
    assert(junkFirst.themes.length === 2, 'junk themes do not use up the cap of 4');
    const nullDigest = service.parseDigest(null);
    assert(nullDigest.themes.length === 0 && nullDigest.watchCount === 0 && nullDigest.alsoCount === 0, 'null digest -> empty shape');

    console.log('\nBad payloads must not poison the cache:');
    // After the parser hardening no JSON shape makes parseDigest throw, so the
    // chain tests force a throw with a marker payload ({ __bad: true }).
    const GOOD = { generated: '2026-09-10T08:00:00', lead: 'good-lead', themes: [{ title: 'T', summary: 's', items: [] }] };
    const BAD = { __bad: true };
    const isGood = (r) => r.lead === 'good-lead';
    const makeSvc = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'));
        const svc = new RssService({ digestUrl: 'http://127.0.0.1:1/x', cacheDir: dir });
        const realParse = svc.parseDigest.bind(svc);
        svc.parseDigest = (raw) => {
            if (raw && raw.__bad) throw new Error('unparseable payload');
            return realParse(raw);
        };
        return { svc, dir, file: path.join(dir, 'rss_cache.json') };
    };
    const old = new Date(Date.now() - 24 * 3600 * 1000);
    const origWarn = console.warn;
    console.warn = () => {};
    try {
        // 1. Bad API payload, no cache
        let t = makeSvc();
        t.svc.fetchDigest = async () => BAD;
        let r = await t.svc.getRssData();
        assert(isUnavailable(r), 'bad API payload, no cache -> unavailable');
        assert(!fs.existsSync(t.file), 'bad payload not written to cache');

        // 2. Bad API payload, good older cache
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(GOOD));
        fs.utimesSync(t.file, old, old);
        t.svc.fetchDigest = async () => BAD;
        r = await t.svc.getRssData();
        assert(r.source === 'expired-cache' && isGood(r), 'bad API payload -> expired cache with good data');
        assert(JSON.stringify(JSON.parse(fs.readFileSync(t.file, 'utf8'))) === JSON.stringify(GOOD), 'good cache left intact');

        // 3. Fresh bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        t.svc.fetchDigest = async () => { throw new Error('down'); };
        r = await t.svc.getRssData();
        assert(isUnavailable(r), 'fresh bad cache + API down -> unavailable, no throw');

        // 4. Expired bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        fs.utimesSync(t.file, old, old);
        t.svc.fetchDigest = async () => { throw new Error('down'); };
        r = await t.svc.getRssData();
        assert(isUnavailable(r), 'expired bad cache + API down -> unavailable, no throw');

        // 5. Fresh bad cache, API good: bad cache skipped, cache repaired
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        t.svc.fetchDigest = async () => GOOD;
        r = await t.svc.getRssData();
        assert(r.source === 'api' && isGood(r), 'fresh bad cache is skipped, API result used');
        assert(JSON.stringify(JSON.parse(fs.readFileSync(t.file, 'utf8'))) === JSON.stringify(GOOD), 'good API payload replaces bad cache');

        // 6. Hand-written cache that is not JSON at all, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, '{"themes": [');
        t.svc.fetchDigest = async () => { throw new Error('down'); };
        r = await t.svc.getRssData();
        assert(isUnavailable(r), 'truncated cache file + API down -> unavailable, no throw');

        // 7. Valid flows unchanged
        t = makeSvc();
        t.svc.fetchDigest = async () => GOOD;
        r = await t.svc.getRssData();
        assert(r.source === 'api' && isGood(r), 'good API payload -> source api');
        assert(fs.existsSync(t.file), 'good API payload cached');
        t.svc.fetchDigest = async () => { throw new Error('should not be called'); };
        r = await t.svc.getRssData();
        assert(r.source === 'cache' && isGood(r), 'fresh good cache -> source cache');
        fs.utimesSync(t.file, old, old);
        r = await t.svc.getRssData();
        assert(r.source === 'expired-cache' && isGood(r), 'expired good cache + API down -> expired-cache');
    } finally {
        console.warn = origWarn;
    }

    console.log('\nA 200 reply without a themes array is a failed fetch:');
    // Real HTTP against a local server (127.0.0.1, random port), so the check
    // inside fetchDigest() itself is what is under test, not a stub.
    let responseBody = '';
    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(responseBody);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/last_digest.json`;
    const makeHttpSvc = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'));
        return { svc: new RssService({ digestUrl: url, cacheDir: dir }), dir, file: path.join(dir, 'rss_cache.json') };
    };
    const origWarn2 = console.warn;
    console.warn = () => {};
    try {
        // A real empty digest is still valid data.
        responseBody = JSON.stringify({ themes: [] });
        let h = makeHttpSvc();
        let r = await h.svc.getRssData();
        assert(r.source === 'api' && r.themes.length === 0, '{ themes: [] } -> source api, zero themes');
        assert(r.alsoCount === 0 && r.watchCount === 0, '{ themes: [] } keeps numeric counts');
        assert(fs.existsSync(h.file), '{ themes: [] } is cached');

        // Each wrong shape rejects from fetchDigest itself.
        const badBodies = ['{}', '{"error":"x"}', '{"themes":{}}', '[]', 'null'];
        for (const body of badBodies) {
            responseBody = body;
            h = makeHttpSvc();
            let message = null;
            try {
                await h.svc.fetchDigest();
            } catch (error) {
                message = error.message;
            }
            assert(message === 'RSS digest has no themes array', `body ${body} rejects with "no themes array"`);
        }

        // Bad body, good older cache: expired cache served, file untouched.
        for (const body of badBodies) {
            responseBody = body;
            h = makeHttpSvc();
            fs.writeFileSync(h.file, JSON.stringify(GOOD));
            fs.utimesSync(h.file, old, old);
            const before = fs.readFileSync(h.file, 'utf8');
            const mtimeBefore = fs.statSync(h.file).mtimeMs;
            r = await h.svc.getRssData();
            assert(r.source === 'expired-cache' && isGood(r), `body ${body} + older cache -> expired-cache with good data`);
            assert(fs.readFileSync(h.file, 'utf8') === before && fs.statSync(h.file).mtimeMs === mtimeBefore,
                `body ${body} leaves the good cache file unchanged`);
        }

        // Bad body, no cache: unavailable placeholder, nothing written.
        for (const body of badBodies) {
            responseBody = body;
            h = makeHttpSvc();
            r = await h.svc.getRssData();
            assert(isUnavailable(r), `body ${body}, no cache -> unavailable`);
            assert(!fs.existsSync(h.file), `body ${body}, no cache -> nothing written`);
        }

        // A full valid payload still comes through unchanged.
        responseBody = JSON.stringify(GOOD);
        h = makeHttpSvc();
        r = await h.svc.getRssData();
        assert(r.source === 'api' && isGood(r) && r.themes.length === 1, 'valid payload -> source api, parsed as before');
    } finally {
        console.warn = origWarn2;
        await new Promise((resolve) => server.close(resolve));
    }

    console.log('\nA cut or trickling reply must not hang the fetch:');
    // Cut: send half of a promised body, then drop the socket. Trickle: one
    // byte every 50 ms for ever. Both used to leave the promise pending.
    let mode = 'cut';
    const trickleTimers = new Set();
    const badServer = http.createServer((req, res) => {
        if (mode === 'cut') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
            res.write('{"themes": [');
            setTimeout(() => req.socket.destroy(), 20);
        } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            const timer = setInterval(() => { if (!res.destroyed) res.write(' '); }, 50);
            trickleTimers.add(timer);
            res.on('close', () => { clearInterval(timer); trickleTimers.delete(timer); });
        }
    });
    await new Promise((resolve) => badServer.listen(0, '127.0.0.1', resolve));
    const badUrl = `http://127.0.0.1:${badServer.address().port}/last_digest.json`;
    const makeBadSvc = (requestTimeout) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'));
        return {
            svc: new RssService({ digestUrl: badUrl, cacheDir: dir, requestTimeout }),
            file: path.join(dir, 'rss_cache.json')
        };
    };
    const TOO_LONG = Symbol('still pending');
    const within = (promise, ms) => {
        let timer;
        const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(TOO_LONG), ms); });
        return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
    };
    const origWarn3 = console.warn;
    console.warn = () => {};
    try {
        mode = 'cut';
        let b = makeBadSvc(300);
        fs.writeFileSync(b.file, JSON.stringify(GOOD));
        fs.utimesSync(b.file, old, old);
        let before = fs.readFileSync(b.file, 'utf8');
        let mtimeBefore = fs.statSync(b.file).mtimeMs;
        let started = Date.now();
        let r = await within(b.svc.getRssData(), 2000);
        assert(r !== TOO_LONG, 'cut reply: getRssData settles');
        assert(r !== TOO_LONG && r.source === 'expired-cache' && isGood(r), 'cut reply + old good cache -> expired-cache');
        assert(Date.now() - started < 2000, 'cut reply settles in under 2 s');
        assert(fs.readFileSync(b.file, 'utf8') === before && fs.statSync(b.file).mtimeMs === mtimeBefore,
            'cut reply leaves the cache file unchanged');

        b = makeBadSvc(300);
        r = await within(b.svc.getRssData(), 2000);
        assert(r !== TOO_LONG && isUnavailable(r), 'cut reply, no cache -> unavailable');
        assert(!fs.existsSync(b.file), 'cut reply, no cache -> nothing written');

        mode = 'trickle';
        b = makeBadSvc(100);
        fs.writeFileSync(b.file, JSON.stringify(GOOD));
        fs.utimesSync(b.file, old, old);
        started = Date.now();
        r = await within(b.svc.getRssData(), 2000);
        assert(r !== TOO_LONG && r.source === 'expired-cache' && isGood(r), 'trickling reply + old good cache -> expired-cache');
        assert(Date.now() - started < 2000, 'trickling reply settles in under 2 s');

        // requestTimeout is read at call time: change it after construction.
        b = makeBadSvc(60000);
        b.svc.requestTimeout = 100;
        started = Date.now();
        r = await within(b.svc.getRssData(), 2000);
        assert(r !== TOO_LONG && Date.now() - started < 2000, 'requestTimeout changed after construction is honoured');
    } finally {
        console.warn = origWarn3;
        for (const timer of trickleTimers) clearInterval(timer);
        badServer.closeAllConnections();
        await new Promise((resolve) => badServer.close(resolve));
    }

    console.log('\nNo hand-written request code left:');
    // Spec 60: covers all five services that moved to http-get.js, kept here
    // because rss-service.test.js is the one test file that can reach all of them.
    for (const file of ['weather-service.js', 'transit-service.js', 'todoist-service.js', 'fitness-service.js', 'rss-service.js']) {
        const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
        assert(!source.includes('https.get(') && !source.includes('http.get('), `${file} has no https.get( / http.get(`);
    }

    console.log('\nShared cache chain (feed-cache.js):');
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'));
        const svc = new RssService({ digestUrl: 'http://127.0.0.1:1/x', cacheDir: dir });
        let fetches = 0;
        svc.fetchDigest = async () => {
            fetches++;
            await new Promise(resolve => setTimeout(resolve, 20));
            return { themes: [{ title: 'T', summary: 'S', items: [] }] };
        };
        const three = await Promise.all([svc.getRssData(), svc.getRssData(), svc.getRssData()]);
        assert(fetches === 1, '3 calls at once with a cold cache make 1 fetch');
        assert(three.every(x => x.source === 'api'), 'all 3 calls get the live result');
        assert(new Set(three).size === 3, 'each call gets its own result object');

        // A still-fresh rss_cache.json holding {} (written before spec 49) is not a digest.
        const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'));
        const svc2 = new RssService({ digestUrl: 'http://127.0.0.1:1/x', cacheDir: dir2 });
        fs.writeFileSync(path.join(dir2, 'rss_cache.json'), '{}');
        fetches = 0;
        svc2.fetchDigest = async () => {
            fetches++;
            return { themes: [{ title: 'Live', summary: 'S', items: [] }] };
        };
        const healed = await svc2.getRssData();
        assert(fetches === 1 && healed.source === 'api' && healed.themes[0].title === 'Live',
            'a fresh {} cache file leads to a live fetch');
        const quiet = console.warn;
        console.warn = () => {};
        try {
            fs.writeFileSync(path.join(dir2, 'rss_cache.json'), '{}');
            const old = new Date(Date.now() - 24 * 3600 * 1000);
            fs.utimesSync(path.join(dir2, 'rss_cache.json'), old, old);
            svc2.fetchDigest = async () => { throw new Error('down'); };
            assert(isUnavailable(await svc2.getRssData()), 'an old {} cache with the feed down -> unavailable');
        } finally {
            console.warn = quiet;
        }
    }

    console.log('\nA digest more than 48 hours old counts as a broken feed:');
    {
        const { FeedHealth } = require('./feed-health');
        const { FeedAlertState } = require('./feed-alert');
        const NOW = Date.UTC(2026, 8, 15, 18, 0, 0); // fixed clock
        // `generated` is zone-less local time; ages far from 48 h keep the machine's zone out of it.
        const generatedAgo = (ms) => {
            const d = new Date(NOW - ms);
            const p = (n) => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
        };
        const HOUR = 3600 * 1000;
        const digestBody = (generated) => {
            const body = { lead: 'old-lead', themes: [{ title: 'T', summary: 's', items: [] }] };
            if (generated !== undefined) body.generated = generated;
            return body;
        };
        let replyBody = digestBody();
        const ageServer = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(replyBody));
        });
        await new Promise((resolve) => ageServer.listen(0, '127.0.0.1', resolve));
        const ageUrl = `http://127.0.0.1:${ageServer.address().port}/last_digest.json`;
        const makeAge = (extra = {}) => {
            const health = new FeedHealth({ now: () => NOW });
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'));
            const svc = new RssService({ digestUrl: ageUrl, cacheDir: dir, health, now: () => NOW, ...extra });
            return { svc, health, dir, file: path.join(dir, 'rss_cache.json') };
        };
        try {
            // 5 days old
            replyBody = digestBody(generatedAgo(5 * 24 * HOUR));
            let a = makeAge();
            let r = await a.svc.getRssData();
            let f = a.health.get('rss');
            assert(f.state === 'failing', '5 days old: rss is failing');
            assert(f.lastError === 'digest is 5 days old', `5 days old: error says "digest is 5 days old" (got ${f.lastError})`);
            assert(r.source === 'api' && r.lead === 'old-lead' && r.themes.length === 1, '5 days old: headlines still returned, source api');
            assert(fs.existsSync(a.file), '5 days old: body still cached');

            // 60 hours old is "2 days" (whole days, rounded down)
            replyBody = digestBody(generatedAgo(60 * HOUR));
            a = makeAge();
            await a.svc.getRssData();
            assert(a.health.get('rss').lastError === 'digest is 2 days old', '60 hours old: "digest is 2 days old"');

            // 12 hours old
            replyBody = digestBody(generatedAgo(12 * HOUR));
            a = makeAge();
            await a.svc.getRssData();
            assert(a.health.get('rss').state === 'ok', '12 hours old: ok');

            // missing or unreadable generated, or one in the future
            for (const generated of [undefined, 'x', null, 12345, generatedAgo(-5 * 24 * HOUR)]) {
                replyBody = digestBody(generated);
                a = makeAge();
                await a.svc.getRssData();
                assert(a.health.get('rss').state === 'ok', `generated ${JSON.stringify(generated)}: ok`);
            }

            // an old digest, then a new one: back to ok
            replyBody = digestBody(generatedAgo(5 * 24 * HOUR));
            a = makeAge({ cacheTimeout: 1 });
            await a.svc.getRssData();
            assert(a.health.get('rss').state === 'failing', 'old digest first: failing');
            replyBody = digestBody(generatedAgo(2 * HOUR));
            await new Promise((resolve) => setTimeout(resolve, 5));
            await a.svc.getRssData();
            f = a.health.get('rss');
            assert(f.state === 'ok' && f.failingSince === null && f.lastError === null, 'a new digest brings rss back to ok');

            // the same old digest, fetched again and again: one failingSince, never ok, one alert
            replyBody = digestBody(generatedAgo(5 * 24 * HOUR));
            a = makeAge({ cacheTimeout: 1 });
            const states = [];
            const alert = new FeedAlertState({ thresholdMs: 2 * HOUR, minFailures: 3 });
            let alerts = 0;
            let clock = NOW;
            const tick = (entry) => {
                if (alert.evaluate(entry, clock).notify) alerts++;
            };
            a.health.onReport = (name, entry) => { states.push(entry.state); tick(entry); };
            const sinceSeen = new Set();
            for (let i = 0; i < 4; i++) {
                await new Promise((resolve) => setTimeout(resolve, 5));
                await a.svc.getRssData();
                clock += 2 * HOUR;
                a.health.now = () => clock;
                sinceSeen.add(a.health.get('rss').failingSince);
            }
            assert(states.length === 4 && states.every(s => s === 'failing'), 'repeated fetches of an old digest never report ok');
            assert(sinceSeen.size === 1, 'repeated fetches keep one failingSince');
            assert(alerts === 1, `FeedAlertState sends one alert (sent ${alerts})`);

            // a fresh cache hit on an old digest adds no failure
            replyBody = digestBody(generatedAgo(5 * 24 * HOUR));
            a = makeAge();
            fs.writeFileSync(a.file, JSON.stringify(replyBody));
            r = await a.svc.getRssData();
            f = a.health.get('rss');
            assert(r.source === 'cache' && f.failures === 0 && f.state === 'ok', 'fresh cache hit on an old digest: no failure');

            // no digest address: still unconfigured, not failing
            a = makeAge();
            a.svc.digestUrl = '';
            await a.svc.getRssData();
            assert(a.health.get('rss').state === 'unconfigured', 'no URL: still unconfigured');
        } finally {
            ageServer.closeAllConnections();
            await new Promise((resolve) => ageServer.close(resolve));
        }
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests().catch((error) => {
    console.error(`Test run crashed: ${error.message}`);
    process.exit(1);
});
