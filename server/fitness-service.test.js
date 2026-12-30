#!/usr/bin/env node

/**
 * Tests for FitnessService
 * Run with: node server/fitness-service.test.js
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const FitnessService = require('./fitness-service');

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
    console.log('\n🧪 Running FitnessService Tests\n');

    const service = new FitnessService({ useFixtures: true });

    console.log('Fixture fallback:');
    const data = await service.getFitnessData();
    assert(data.source === 'fixture', 'useFixtures serves fixture source');

    console.log('\nWeight:');
    assert(data.weight !== null, 'weight present');
    assert(data.weight.lb === 164.7, 'kg converts to lb rounded to 0.1 (74.71kg -> 164.7lb)');
    assert(data.weight.date === '2026-06-24', 'weight carries its snapshot date');

    console.log('\nNutrition:');
    assert(data.nutrition.calories.current === 703 && data.nutrition.calories.target === 1800, 'calorie current/target pass through');
    assert(data.nutrition.protein.target === 170, 'protein target passes through');
    assert(data.nutrition.isStale === true, 'stale flag passes through');
    assert(data.nutrition.isInCut === false, 'cut flag passes through');

    console.log('\nRecovery:');
    assert(data.recovery.length === 10, 'all muscle groups present');
    assert(data.recovery[0].pct <= data.recovery[data.recovery.length - 1].pct, 'sorted least-recovered first');
    assert(data.recovery[0].muscle === 'quads' && data.recovery[0].pct === 55, 'least-recovered muscle first');
    assert(data.fullyRecovered === false, 'not fully recovered with sub-100 muscles');

    console.log('\nFully recovered:');
    const allRecovered = service.parseData({
        nutrition: {},
        recovery: { muscles: [{ name: 'chest', recoveryPct: 100 }, { name: 'back', recoveryPct: 100 }] },
        latestSnapshot: null
    });
    assert(allRecovered.fullyRecovered === true, 'fullyRecovered true when every muscle at 100');
    assert(allRecovered.weight === null, 'missing snapshot yields null weight');
    assert(allRecovered.nutrition.calories.current === 0, 'missing nutrition defaults to zeros');

    console.log('\nUnconfigured:');
    const noKey = new FitnessService({ apiKey: null, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-test-')) });
    const fallback = await noKey.getFitnessData();
    assert(fallback.source === 'fixture', 'missing key falls through to fixture');

    console.log('\nparseData tolerates odd shapes:');
    const objMuscles = service.parseData({ recovery: { muscles: {} } });
    assert(Array.isArray(objMuscles.recovery) && objMuscles.recovery.length === 0, 'muscles as object -> recovery []');
    assert(objMuscles.fullyRecovered === false, 'muscles as object -> fullyRecovered false');
    const strMuscles = service.parseData({ recovery: { muscles: 'quads' } });
    assert(strMuscles.recovery.length === 0, 'muscles as string -> recovery []');
    const mixed = service.parseData({
        recovery: { muscles: [null, { name: 'Quads' }, { name: 'Lats', recoveryPct: 80 }] }
    });
    assert(mixed.recovery.length === 1 && mixed.recovery[0].muscle === 'Lats' && mixed.recovery[0].pct === 80,
        'null entry and entry without recoveryPct skipped, only Lats kept');
    const odd = service.parseData({
        recovery: { muscles: [
            'str', 7, [],
            { name: 'a', recoveryPct: '80' },
            { name: 'b', recoveryPct: NaN },
            { name: 'c', recoveryPct: Infinity },
            { name: 'd', recoveryPct: null },
            { name: 'zero', recoveryPct: 0 },
            { name: 'ok', recoveryPct: 49.6 }
        ] }
    });
    assert(odd.recovery.map(m => m.muscle).join(',') === 'zero,ok', 'non-finite / non-number recoveryPct skipped; 0 kept');
    assert(odd.recovery[1].pct === 50, 'valid pct still rounded');
    assert(odd.recovery.every(m => Number.isFinite(m.pct)), 'no NaN pct reaches the sort');
    const unknownBlocks = service.parseData({
        recovery: { muscles: [{ name: 'Quads' }, { name: 'Lats', recoveryPct: 100 }] }
    });
    assert(unknownBlocks.fullyRecovered === false && unknownBlocks.recovery.length === 1,
        'entry with unknown recovery blocks fullyRecovered');
    const nullDoesNotBlock = service.parseData({ recovery: { muscles: [null, { name: 'Lats', recoveryPct: 100 }] } });
    assert(nullDoesNotBlock.fullyRecovered === true, 'a null entry alone does not block fullyRecovered');
    const noRecovery = service.parseData({ recovery: null });
    assert(noRecovery.recovery.length === 0 && noRecovery.fullyRecovered === false, 'null recovery -> empty');

    console.log('\nBody weight must be a positive finite number:');
    const weightOf = (bodyWeightKg) =>
        service.parseData({ latestSnapshot: { bodyWeightKg, date: '2026-12-01' } }).weight;
    assert(weightOf('abc') === null, "'abc' -> weight null, not NaN lb");
    assert(weightOf('80') && weightOf('80').lb === 176.4, "numeric string '80' -> 176.4 lb");
    assert(weightOf(0) === null, '0 -> weight null');
    assert(weightOf(-5) === null, 'negative -> weight null');
    assert(weightOf(null) === null && weightOf(undefined) === null, 'null / missing -> weight null');
    assert(weightOf(Infinity) === null && weightOf(NaN) === null, 'Infinity / NaN -> weight null');
    assert(weightOf(true) === null && weightOf([80]) === null && weightOf('') === null,
        'true / [80] / empty string -> weight null');
    const w80 = weightOf(80);
    assert(w80 && w80.lb === 176.4 && w80.date === '2026-12-01', '80 kg -> 176.4 lb with its date (unchanged)');
    assert(weightOf(74.71).lb === 164.7, '74.71 kg -> 164.7 lb (unchanged)');
    assert(service.parseData({ latestSnapshot: 'oops' }).weight === null, 'non-object snapshot -> weight null');
    assert(service.parseData({ latestSnapshot: 5 }).weight === null, 'number snapshot -> weight null');

    console.log('\nfetchAll picks the newest usable weight row:');
    const stubFetch = (snapshots) => {
        const svc = new FitnessService({
            apiKey: 'test-key',
            cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-test-'))
        });
        svc.httpGetJson = async (urlPath) => {
            if (urlPath === '/health-snapshots') return snapshots;
            if (urlPath === '/recovery-summary') return { muscles: [] };
            return {};
        };
        return svc;
    };
    let fetched = await stubFetch([
        { date: '2026-12-05', bodyWeightKg: 'abc' },
        { date: '2026-12-04', bodyWeightKg: 0 },
        { date: '2026-12-03', bodyWeightKg: -2 },
        { date: '2026-12-02', bodyWeightKg: {} },
        null,
        'row',
        { date: '2026-12-01', bodyWeightKg: 80 },
        { date: '2026-11-01', bodyWeightKg: 79 }
    ]).fetchAll();
    assert(fetched.latestSnapshot && fetched.latestSnapshot.date === '2026-12-01',
        'bad newer rows skipped, newest good row chosen');
    assert(fetched.latestSnapshot.bodyWeightKg === 80, 'good weight stored');
    fetched = await stubFetch([{ date: '2026-12-02', bodyWeightKg: '81.5' }]).fetchAll();
    assert(fetched.latestSnapshot.bodyWeightKg === 81.5, 'numeric string is stored as a number');
    fetched = await stubFetch([{ date: '2026-12-02', bodyWeightKg: 'abc' }, { date: '2026-12-01', bodyWeightKg: null }]).fetchAll();
    assert(fetched.latestSnapshot === null, 'no usable rows -> latestSnapshot null');
    assert(fetched.latestSnapshot === null && service.parseData(fetched).weight === null, 'and weight null end to end');

    console.log('\nA 200 reply without the expected field is a failed fetch:');
    const bodies = (nutrition, recovery, snapshots = []) => async (urlPath) => {
        if (urlPath === '/goals/daily-nutrition') return nutrition;
        if (urlPath === '/recovery-summary') return recovery;
        if (urlPath === '/health-snapshots') return snapshots;
        throw new Error(`unexpected path ${urlPath}`);
    };
    const withBodies = (nutrition, recovery, snapshots) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-test-'));
        const svc = new FitnessService({ apiKey: 'test-key', cacheDir: dir });
        svc.httpGetJson = bodies(nutrition, recovery, snapshots);
        return { svc, dir, file: path.join(dir, 'fitness_cache.json') };
    };
    const rejection = async (svc) => {
        try {
            await svc.fetchAll();
            return null;
        } catch (error) {
            return error;
        }
    };
    const origWarn2 = console.warn;
    console.warn = () => {};
    try {
        // Valid: a real empty recovery answer is still data.
        let v = withBodies({ calories: { current: 1, target: 2 } }, { muscles: [] }, []);
        let res = await v.svc.getFitnessData();
        assert(res.source === 'api', 'valid nutrition + empty muscles [] -> source api');
        assert(fs.existsSync(v.file), 'valid empty-recovery answer is cached');
        assert(res.recovery.length === 0 && res.nutrition.calories.current === 1, 'empty recovery parses as empty');

        // Nutrition: any object passes (even { error }), non-objects reject.
        v = withBodies({ error: 'x' }, { muscles: [] });
        assert(await rejection(v.svc) === null, "nutrition { error: 'x' } is accepted (it is an object)");
        for (const [label, body] of [['null', null], ['[]', []], ["'x'", 'x'], ['undefined', undefined], ['5', 5]]) {
            const err = await rejection(withBodies(body, { muscles: [] }).svc);
            assert(err instanceof Error && err.message.includes('/goals/daily-nutrition'),
                `nutrition ${label} rejects, naming the endpoint`);
        }

        // Recovery: needs a muscles array.
        for (const [label, body] of [
            ['{}', {}], ["{ error: 'x' }", { error: 'x' }], ['{ muscles: {} }', { muscles: {} }],
            ['{ muscles: null }', { muscles: null }], ['null', null], ['[]', []], ["'x'", 'x'], ['undefined', undefined]
        ]) {
            const err = await rejection(withBodies({}, body).svc);
            assert(err instanceof Error && err.message.includes('/recovery-summary'),
                `recovery ${label} rejects, naming the endpoint`);
        }

        // Snapshots: a non-array body is a failed fetch; an array (even empty
        // or all-unusable rows) is a real answer.
        const cachedWithWeight = {
            nutrition: { calories: { current: 5, target: 9 } },
            recovery: { muscles: [{ name: 'Lats', recoveryPct: 80 }] },
            latestSnapshot: { date: '2026-11-01', bodyWeightKg: 80 }
        };
        const snapLongAgo = new Date(Date.now() - 24 * 3600 * 1000);
        for (const [label, body] of [["{ error: 'x' }", { error: 'x' }], ['null', null], ["'oops'", 'oops']]) {
            v = withBodies({}, { muscles: [] }, body);
            const err = await rejection(v.svc);
            assert(err instanceof Error && err.message === 'FitLocal /health-snapshots returned an unexpected body',
                `snapshots ${label} rejects, naming the endpoint`);

            v = withBodies({}, { muscles: [] }, body);
            fs.writeFileSync(v.file, JSON.stringify(cachedWithWeight));
            fs.utimesSync(v.file, snapLongAgo, snapLongAgo);
            const before = fs.readFileSync(v.file, 'utf8');
            res = await v.svc.getFitnessData();
            assert(res.source === 'expired-cache' && res.weight && res.weight.lb === 176.4,
                `snapshots ${label} + older cache -> expired-cache keeps the weight`);
            assert(fs.readFileSync(v.file, 'utf8') === before, `snapshots ${label}: cache file unchanged`);

            v = withBodies({}, { muscles: [] }, body);
            res = await v.svc.getFitnessData();
            assert(res.source === 'fixture', `snapshots ${label}, no cache -> fixture`);
            assert(!fs.existsSync(v.file), `snapshots ${label}, no cache: nothing written`);
        }

        // [] is a real answer: valid, no weight, cached.
        v = withBodies({}, { muscles: [] }, []);
        res = await v.svc.getFitnessData();
        assert(res.source === 'api' && res.weight === null, 'snapshots [] -> api, no weight');
        assert(fs.existsSync(v.file) && JSON.parse(fs.readFileSync(v.file, 'utf8')).latestSnapshot === null,
            'snapshots [] is cached with latestSnapshot null');

        // One good row: unchanged.
        v = withBodies({}, { muscles: [] }, [{ date: '2026-12-01', bodyWeightKg: 80 }]);
        fetched = await v.svc.fetchAll();
        assert(fetched.latestSnapshot.date === '2026-12-01' && fetched.latestSnapshot.bodyWeightKg === 80,
            'snapshots with one good row -> that row');

        // Rows with no valid weight: valid answer, no weight.
        v = withBodies({}, { muscles: [] }, [
            { date: '2026-12-02', bodyWeightKg: 'abc' }, { date: '2026-12-01', bodyWeightKg: 0 }
        ]);
        res = await v.svc.getFitnessData();
        assert(res.source === 'api' && res.weight === null, 'all-unusable rows -> api, no weight');
        assert(JSON.parse(fs.readFileSync(v.file, 'utf8')).latestSnapshot === null, 'all-unusable rows cached as null');

        // Bad 200 body + good older cache -> expired-cache, cache untouched.
        const cachedGood = {
            nutrition: { calories: { current: 5, target: 9 } },
            recovery: { muscles: [{ name: 'Lats', recoveryPct: 80 }] },
            latestSnapshot: null
        };
        const longAgo = new Date(Date.now() - 24 * 3600 * 1000);
        for (const [label, nBody, rBody] of [
            ['recovery { error }', {}, { error: 'x' }],
            ['recovery {}', {}, {}],
            ['nutrition null', null, { muscles: [] }]
        ]) {
            v = withBodies(nBody, rBody);
            fs.writeFileSync(v.file, JSON.stringify(cachedGood));
            fs.utimesSync(v.file, longAgo, longAgo);
            const before = fs.readFileSync(v.file, 'utf8');
            res = await v.svc.getFitnessData();
            assert(res.source === 'expired-cache' && res.recovery.length === 1 && res.recovery[0].muscle === 'Lats'
                && res.nutrition.calories.current === 5,
                `bad body (${label}) + older cache -> expired-cache with the good data`);
            assert(fs.readFileSync(v.file, 'utf8') === before, `bad body (${label}): cache file unchanged`);
        }

        // Bad 200 body + no cache -> fixture, nothing written.
        v = withBodies({ error: 'x' }, { error: 'x' });
        res = await v.svc.getFitnessData();
        assert(res.source === 'fixture', 'bad body, no cache -> fixture');
        assert(!fs.existsSync(v.file), 'bad body, no cache: nothing written');
    } finally {
        console.warn = origWarn2;
    }

    console.log('\nBad payloads must not poison the cache:');
    // After the parser hardening no JSON shape makes parseData throw, so the
    // chain tests force a throw with a marker payload ({ __bad: true }).
    const GOOD = {
        nutrition: {},
        recovery: { muscles: [{ name: 'Lats', recoveryPct: 80 }] },
        latestSnapshot: null
    };
    const BAD = { __bad: true };
    const isGood = (r) => r.recovery.length === 1 && r.recovery[0].muscle === 'Lats';
    const makeSvc = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-test-'));
        const svc = new FitnessService({ apiKey: 'test-key', cacheDir: dir });
        const realParse = svc.parseData.bind(svc);
        svc.parseData = (raw) => {
            if (raw && raw.__bad) throw new Error('unparseable payload');
            return realParse(raw);
        };
        return { svc, dir, file: path.join(dir, 'fitness_cache.json') };
    };
    const old = new Date(Date.now() - 24 * 3600 * 1000);
    const origWarn = console.warn;
    console.warn = () => {};
    try {
        // 1. Bad API payload, no cache
        let t = makeSvc();
        t.svc.fetchAll = async () => BAD;
        let r = await t.svc.getFitnessData();
        assert(r.source === 'fixture', 'bad API payload, no cache -> fixture');
        assert(!fs.existsSync(t.file), 'bad payload not written to cache');

        // 2. Bad API payload, good older cache
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(GOOD));
        fs.utimesSync(t.file, old, old);
        t.svc.fetchAll = async () => BAD;
        r = await t.svc.getFitnessData();
        assert(r.source === 'expired-cache' && isGood(r), 'bad API payload -> expired cache with good data');
        assert(JSON.stringify(JSON.parse(fs.readFileSync(t.file, 'utf8'))) === JSON.stringify(GOOD), 'good cache left intact');

        // 3. Fresh bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        t.svc.fetchAll = async () => { throw new Error('down'); };
        r = await t.svc.getFitnessData();
        assert(r.source === 'fixture', 'fresh bad cache + API down -> fixture, no throw');

        // 4. Expired bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        fs.utimesSync(t.file, old, old);
        t.svc.fetchAll = async () => { throw new Error('down'); };
        r = await t.svc.getFitnessData();
        assert(r.source === 'fixture', 'expired bad cache + API down -> fixture, no throw');

        // 5. Fresh bad cache, API good: bad cache skipped, cache repaired
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        t.svc.fetchAll = async () => GOOD;
        r = await t.svc.getFitnessData();
        assert(r.source === 'api' && isGood(r), 'fresh bad cache is skipped, API result used');
        assert(JSON.stringify(JSON.parse(fs.readFileSync(t.file, 'utf8'))) === JSON.stringify(GOOD), 'good API payload replaces bad cache');

        // 6. Hand-written cache that is not JSON at all, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, '{"recovery": {"muscles": [');
        t.svc.fetchAll = async () => { throw new Error('down'); };
        r = await t.svc.getFitnessData();
        assert(r.source === 'fixture', 'truncated cache file + API down -> fixture, no throw');

        // 7. Valid flows unchanged
        t = makeSvc();
        t.svc.fetchAll = async () => GOOD;
        r = await t.svc.getFitnessData();
        assert(r.source === 'api' && isGood(r), 'good API payload -> source api');
        assert(fs.existsSync(t.file), 'good API payload cached');
        t.svc.fetchAll = async () => { throw new Error('should not be called'); };
        r = await t.svc.getFitnessData();
        assert(r.source === 'cache' && isGood(r), 'fresh good cache -> source cache');
        fs.utimesSync(t.file, old, old);
        r = await t.svc.getFitnessData();
        assert(r.source === 'expired-cache' && isGood(r), 'expired good cache + API down -> expired-cache');
    } finally {
        console.warn = origWarn;
    }

    console.log('\nOver real HTTP (loopback):');
    // apiUrl may be plain http://127.0.0.1:<port>, so the request code itself
    // is under test: header sent, three good replies, one cut reply.
    const seenAuth = [];
    let cutPath = null;
    const nutritionBody = { calories: { current: 1, target: 2 } };
    const bodies3 = {
        '/goals/daily-nutrition': nutritionBody,
        '/recovery-summary': { muscles: [{ name: 'Lats', recoveryPct: 80 }] },
        '/health-snapshots': [{ date: '2026-12-01', bodyWeightKg: 80 }]
    };
    const fitServer = http.createServer((req, res) => {
        seenAuth.push(req.headers.authorization);
        if (req.url === cutPath) {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '500' });
            res.write('{"muscles": [');
            setTimeout(() => req.socket.destroy(), 20);
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(bodies3[req.url]));
    });
    await new Promise((resolve) => fitServer.listen(0, '127.0.0.1', resolve));
    const fitUrl = `http://127.0.0.1:${fitServer.address().port}`;
    const makeHttpSvc = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-test-'));
        return {
            svc: new FitnessService({ apiUrl: fitUrl, apiKey: 'test-key', cacheDir: dir, requestTimeout: 500 }),
            file: path.join(dir, 'fitness_cache.json')
        };
    };
    const origWarnHttp = console.warn;
    console.warn = () => {};
    try {
        let h = makeHttpSvc();
        let r = await h.svc.getFitnessData();
        assert(r.source === 'api', 'three good replies -> source api');
        assert(r.recovery.length === 1 && r.recovery[0].muscle === 'Lats', 'reply bodies are parsed');
        assert(seenAuth.length === 3 && seenAuth.every(a => a === 'Bearer test-key'),
            'every request carried Authorization: Bearer <key>');
        assert(fs.existsSync(h.file), 'good replies are cached');

        // One cut reply out of three: the whole fetch fails, old cache is served.
        cutPath = '/recovery-summary';
        h = makeHttpSvc();
        fs.writeFileSync(h.file, JSON.stringify(GOOD));
        fs.utimesSync(h.file, old, old);
        const before = fs.readFileSync(h.file, 'utf8');
        const started = Date.now();
        r = await h.svc.getFitnessData();
        assert(r.source === 'expired-cache' && isGood(r), 'one cut reply out of three -> expired-cache');
        assert(Date.now() - started < 2000, 'cut reply settles in under 2 s');
        assert(fs.readFileSync(h.file, 'utf8') === before, 'cut reply leaves the cache file unchanged');
    } finally {
        console.warn = origWarnHttp;
        fitServer.closeAllConnections();
        await new Promise((resolve) => fitServer.close(resolve));
    }

    console.log('\nShared cache chain (feed-cache.js):');
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-test-'));
        const svc = new FitnessService({ apiKey: 'test-key', cacheDir: dir });
        const urls = [];
        svc.httpGetJson = async (urlPath) => {
            urls.push(urlPath);
            await new Promise(resolve => setTimeout(resolve, 20));
            if (urlPath === '/recovery-summary') return { muscles: [] };
            return urlPath === '/health-snapshots' ? [] : {};
        };
        const three = await Promise.all([svc.getFitnessData(), svc.getFitnessData(), svc.getFitnessData()]);
        assert(urls.length === 3, '3 calls at once with a cold cache make 3 API calls, not 9');
        assert(three.every(x => x.source === 'api'), 'all 3 calls get the live result');
        assert(new Set(three).size === 3, 'each call gets its own result object');
        assert(!fs.existsSync(`${path.join(dir, 'fitness_cache.json')}.tmp`), 'no temp file left behind');
    }

    console.log('\nA trickling reply is cut at requestTimeout, not twice it:');
    {
        const trickle = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100000' });
            const t = setInterval(() => res.write(' '), 100);
            res.on('close', () => clearInterval(t));
        });
        await new Promise((resolve) => trickle.listen(0, '127.0.0.1', resolve));
        const svc = new FitnessService({
            apiUrl: `http://127.0.0.1:${trickle.address().port}`, apiKey: 'test-key', requestTimeout: 500
        });
        let message = '';
        const started = Date.now();
        try {
            try { await svc.httpGetJson('/recovery-summary'); } catch (e) { message = e.message; }
        } finally {
            trickle.closeAllConnections();
            await new Promise((resolve) => trickle.close(resolve));
        }
        const elapsed = Date.now() - started;
        assert(message.includes('timed out after 500ms'), `trickling reply rejects with "timed out after 500ms" (got "${message}")`);
        assert(elapsed < 900, `the cut comes at the deadline, not twice it (${elapsed}ms)`);
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests().catch((error) => {
    console.error(`Test run crashed: ${error.message}`);
    process.exit(1);
});
