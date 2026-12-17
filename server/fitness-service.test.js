#!/usr/bin/env node

/**
 * Tests for FitnessService
 * Run with: node server/fitness-service.test.js
 */

const fs = require('fs');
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

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests().catch((error) => {
    console.error(`Test run crashed: ${error.message}`);
    process.exit(1);
});
