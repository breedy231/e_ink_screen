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

    console.log('\nUnreachable digest server:');
    const noUrl = new RssService({
        digestUrl: 'http://127.0.0.1:1/last_digest.json',
        requestTimeout: 500,
        cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rss-test-'))
    });
    const fallback = await noUrl.getRssData();
    assert(fallback.source === 'fixture', 'unreachable URL with no cache falls through to fixture');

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
        assert(r.source === 'fixture', 'bad API payload, no cache -> fixture');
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
        assert(r.source === 'fixture', 'fresh bad cache + API down -> fixture, no throw');

        // 4. Expired bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        fs.utimesSync(t.file, old, old);
        t.svc.fetchDigest = async () => { throw new Error('down'); };
        r = await t.svc.getRssData();
        assert(r.source === 'fixture', 'expired bad cache + API down -> fixture, no throw');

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
        assert(r.source === 'fixture', 'truncated cache file + API down -> fixture, no throw');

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

        // Bad body, no cache: fixture, nothing written.
        for (const body of badBodies) {
            responseBody = body;
            h = makeHttpSvc();
            r = await h.svc.getRssData();
            assert(r.source === 'fixture', `body ${body}, no cache -> fixture`);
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

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests().catch((error) => {
    console.error(`Test run crashed: ${error.message}`);
    process.exit(1);
});
