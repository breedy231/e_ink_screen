#!/usr/bin/env node

/**
 * Tests for FeedCache and loadFeed
 * Run with: node server/feed-cache.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { FeedCache, loadFeed } = require('./feed-cache');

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

const GOOD = { n: 1 };
const OLD = new Date(Date.now() - 24 * 3600 * 1000);
const parse = (raw) => {
    if (!raw || raw.bad) throw new Error('bad payload');
    return { parsed: raw.n };
};

function makeCache(ttlMs = 60000) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-cache-test-'));
    const file = path.join(dir, 'sub', 'feed.json');
    return { dir, file, cache: new FeedCache({ label: 'Test', file, ttlMs }) };
}

function seed(t, data, age) {
    fs.mkdirSync(path.dirname(t.file), { recursive: true });
    fs.writeFileSync(t.file, typeof data === 'string' ? data : JSON.stringify(data));
    if (age) fs.utimesSync(t.file, age, age);
}

function failingFetch(message = 'down') {
    const f = async () => { f.calls++; throw new Error(message); };
    f.calls = 0;
    return f;
}

function okFetch(body) {
    const f = async () => { f.calls++; return body; };
    f.calls = 0;
    return f;
}

async function runTests() {
    console.log('\n🧪 Running FeedCache Tests\n');
    const warns = [];
    const origWarn = console.warn;
    console.warn = (msg) => { warns.push(String(msg)); };

    try {
        console.log('ageMs / isFresh:');
        let t = makeCache(60000);
        assert(t.cache.ageMs() === null, 'no file -> ageMs null');
        assert(t.cache.isFresh() === false, 'no file -> not fresh');
        seed(t, GOOD);
        assert(t.cache.ageMs() < 5000, 'new file -> small age');
        assert(t.cache.isFresh() === true, 'new file -> fresh');
        seed(t, GOOD, OLD);
        assert(t.cache.ageMs() >= 23 * 3600 * 1000, 'old file -> large age');
        assert(t.cache.isFresh() === false, 'old file -> not fresh');
        const future = new Date(Date.now() + 3600 * 1000);
        fs.utimesSync(t.file, future, future);
        assert(t.cache.ageMs() === 0, 'future mtime -> age 0');
        assert(t.cache.isFresh() === true, 'future mtime -> fresh');

        console.log('\nread:');
        t = makeCache();
        assert(t.cache.read() === null, 'missing file -> null');
        seed(t, '{"tasks":[{"content":"real');
        assert(t.cache.read() === null, 'torn file -> null');
        seed(t, GOOD);
        assert(t.cache.read().n === 1, 'good file -> parsed JSON');

        console.log('\nwrite:');
        t = makeCache();
        assert(t.cache.write(GOOD) === true, 'write creates the folder and returns true');
        assert(t.cache.read().n === 1, 'written file reads back');
        assert(!fs.existsSync(`${t.file}.tmp`), 'no .tmp left after a good write');

        // Folder path is an ordinary file: mkdir fails, write returns false.
        t = makeCache();
        const blocker = path.join(t.dir, 'blocker');
        fs.writeFileSync(blocker, 'x');
        const blocked = new FeedCache({ label: 'Test', file: path.join(blocker, 'feed.json'), ttlMs: 1000 });
        warns.length = 0;
        assert(blocked.write(GOOD) === false, 'folder path is a file -> false, no throw');
        assert(warns.length === 1 && warns[0].includes('Test'), 'one warning naming the label');

        // Rename target is a non-empty folder: rename fails, tmp is removed.
        t = makeCache();
        fs.mkdirSync(path.join(t.file, 'inner'), { recursive: true });
        assert(t.cache.write(GOOD) === false, 'rename fails -> false, no throw');
        assert(!fs.existsSync(`${t.file}.tmp`), 'no .tmp left after a failed rename');

        // A good file survives a failed write (read-only folder; root ignores modes).
        if (typeof process.getuid === 'function' && process.getuid() !== 0) {
            t = makeCache();
            seed(t, GOOD);
            fs.chmodSync(path.dirname(t.file), 0o555);
            try {
                assert(t.cache.write({ n: 2 }) === false, 'read-only folder -> false');
                assert(t.cache.read().n === 1, 'the existing good file survives');
            } finally {
                fs.chmodSync(path.dirname(t.file), 0o755);
            }
        } else {
            console.log('  - skipped: running as root');
        }

        console.log('\nloadFeed chain:');
        // 1. fresh cache
        t = makeCache();
        seed(t, GOOD);
        let f = okFetch({ n: 9 });
        let r = await loadFeed({ cache: t.cache, fetch: f, parse });
        assert(r.source === 'cache' && r.value.parsed === 1 && f.calls === 0, 'fresh cache served, no fetch');
        assert(r.ageMs < 5000 && r.error === null, 'cache result has age, no error');

        // 1b. fresh but checkCached throws -> fetch
        f = okFetch({ n: 9 });
        r = await loadFeed({
            cache: t.cache, fetch: f, parse,
            checkCached: () => { throw new Error('no themes'); }
        });
        assert(r.source === 'api' && r.value.parsed === 9 && f.calls === 1, 'fresh cache failing checkCached -> live fetch');
        assert(t.cache.read().n === 9, 'fetched body replaced the cache');

        // 1c. fresh but torn -> fetch
        t = makeCache();
        seed(t, '{"tasks":[{"content":"real');
        f = okFetch(GOOD);
        r = await loadFeed({ cache: t.cache, fetch: f, parse });
        assert(r.source === 'api' && f.calls === 1, 'fresh torn file -> live fetch');

        // 1d. fresh but unparsable -> fetch
        t = makeCache();
        seed(t, { bad: true });
        f = okFetch(GOOD);
        r = await loadFeed({ cache: t.cache, fetch: f, parse });
        assert(r.source === 'api' && f.calls === 1, 'fresh unparsable cache -> live fetch');

        // 2. api, no cache
        t = makeCache();
        f = okFetch(GOOD);
        r = await loadFeed({ cache: t.cache, fetch: f, parse });
        assert(r.source === 'api' && r.ageMs === 0 && r.error === null, 'api result: age 0, no error');
        assert(t.cache.read().n === 1, 'raw body written to cache');

        // 2b. not configured (null) with no cache
        t = makeCache();
        r = await loadFeed({ cache: t.cache, fetch: okFetch(null), parse });
        assert(r.value === null && r.source === null && r.ageMs === null && r.error === null, 'null fetch, no cache -> nothing, no error');

        // 2c. not configured with old cache -> expired-cache
        t = makeCache();
        seed(t, GOOD, OLD);
        r = await loadFeed({ cache: t.cache, fetch: okFetch(null), parse });
        assert(r.source === 'expired-cache' && r.value.parsed === 1 && r.error === null, 'null fetch, old cache -> expired-cache');
        assert(r.ageMs >= 23 * 3600 * 1000, 'expired-cache reports its age');

        // 3. fetch fails, expired cache
        t = makeCache();
        seed(t, GOOD, OLD);
        warns.length = 0;
        r = await loadFeed({ cache: t.cache, fetch: failingFetch('down'), parse });
        assert(r.source === 'expired-cache' && r.error === 'down', 'fetch failed -> expired-cache with the error');
        assert(warns.some(w => w === 'Test fetch failed: down'), 'logs "<label> fetch failed: ..."');

        // 3b. bad body: parse fails, cache kept
        t = makeCache();
        seed(t, GOOD, OLD);
        warns.length = 0;
        r = await loadFeed({ cache: t.cache, fetch: okFetch({ bad: true }), parse });
        assert(r.source === 'expired-cache' && r.error === 'bad payload', 'bad body -> expired-cache with the parse error');
        assert(t.cache.read().n === 1, 'bad body never reached the cache');
        assert(warns.some(w => w === 'Test payload unusable: bad payload'), 'logs "<label> payload unusable: ..."');

        // 3c. torn expired cache -> nothing, error from the fetch
        t = makeCache();
        seed(t, '{"tasks":[{"content":"real', OLD);
        r = await loadFeed({ cache: t.cache, fetch: failingFetch('down'), parse });
        assert(r.value === null && r.source === null && r.error === 'down', 'torn cache + fetch down -> nothing (caller picks fixture)');

        // 3d. expired cache that fails checkCached
        t = makeCache();
        seed(t, {}, OLD);
        r = await loadFeed({
            cache: t.cache, fetch: failingFetch(), parse,
            checkCached: (raw) => { if (!Array.isArray(raw.themes)) throw new Error('no themes'); }
        });
        assert(r.source === null, 'expired cache failing checkCached is not served');

        // 4. nothing at all, fetch fails
        t = makeCache();
        r = await loadFeed({ cache: t.cache, fetch: failingFetch('boom'), parse });
        assert(r.value === null && r.source === null && r.ageMs === null && r.error === 'boom', 'no cache, fetch down -> nothing + error');

        // A cache write failure still returns the live value.
        t = makeCache();
        fs.writeFileSync(path.join(t.dir, 'blocker'), 'x');
        const unwritable = new FeedCache({ label: 'Test', file: path.join(t.dir, 'blocker', 'f.json'), ttlMs: 1000 });
        r = await loadFeed({ cache: unwritable, fetch: okFetch(GOOD), parse });
        assert(r.source === 'api' && r.value.parsed === 1, 'failed cache write still returns the live value');

        console.log('\nloadFeed concurrency:');
        t = makeCache();
        let release;
        const gate = new Promise(res => { release = res; });
        let calls = 0;
        const slow = async () => { calls++; await gate; return GOOD; };
        const three = [1, 2, 3].map(() => loadFeed({ cache: t.cache, fetch: slow, parse }));
        release();
        const results = await Promise.all(three);
        assert(calls === 1, '3 calls at once make 1 fetch');
        assert(results.every(x => x.source === 'api' && x.value.parsed === 1), 'all 3 get the result');
        assert(new Set(results.map(x => x.value)).size === 3, 'each caller gets its own value object');

        // Shared failure: all get the error and the expired cache; next call fetches again.
        t = makeCache();
        seed(t, GOOD, OLD);
        let rejectIt;
        const gate2 = new Promise((_, rej) => { rejectIt = rej; });
        calls = 0;
        const slowFail = async () => { calls++; await gate2; };
        const two = [1, 2].map(() => loadFeed({ cache: t.cache, fetch: slowFail, parse }));
        rejectIt(new Error('shared down'));
        const failed = await Promise.all(two);
        assert(calls === 1, 'shared failing fetch ran once');
        assert(failed.every(x => x.source === 'expired-cache' && x.error === 'shared down'), 'all callers get expired-cache and the error');
        assert(t.cache.inflight === null, 'in-flight slot cleared after a rejection');
        f = okFetch({ n: 5 });
        r = await loadFeed({ cache: t.cache, fetch: f, parse });
        assert(f.calls === 1 && r.source === 'api' && r.value.parsed === 5, 'after a rejected shared fetch the next call fetches again');
        assert(t.cache.inflight === null, 'in-flight slot cleared after success');

        // Parse runs per call, not once per fetch.
        t = makeCache();
        let parseCalls = 0;
        const counting = (raw) => { parseCalls++; return parse(raw); };
        let releaseParse;
        const gateParse = new Promise(res => { releaseParse = res; });
        const fetchGated = async () => { await gateParse; return GOOD; };
        const pair = [1, 2].map(() => loadFeed({ cache: t.cache, fetch: fetchGated, parse: counting }));
        releaseParse();
        await Promise.all(pair);
        assert(parseCalls >= 2, 'each caller runs its own parse');

        console.log('\nloadFeed: health reports');
        const collect = () => { const r = []; const fn = (x) => r.push(x); fn.got = r; return fn; };

        t = makeCache();
        let rep = collect();
        await loadFeed({ cache: t.cache, fetch: okFetch(GOOD), parse, report: rep });
        assert(rep.got.length === 1 && rep.got[0].outcome === 'ok', 'a good live fetch reports ok once');

        rep = collect();
        const fresh = await loadFeed({ cache: t.cache, fetch: okFetch(GOOD), parse, report: rep });
        assert(fresh.source === 'cache' && rep.got.length === 1 && rep.got[0].outcome === 'cached'
            && typeof rep.got[0].ageMs === 'number', 'a fresh cache reports cached with its age');

        t = makeCache();
        seed(t, GOOD, OLD);
        rep = collect();
        await loadFeed({ cache: t.cache, fetch: failingFetch('secret https://h/TOKEN'), parse, report: rep });
        assert(rep.got.length === 1 && rep.got[0].outcome === 'failed' && rep.got[0].error.message.includes('secret'),
            'a rejected fetch reports failed with the error');

        rep = collect();
        await loadFeed({ cache: t.cache, fetch: okFetch({ bad: true }), parse, report: rep });
        assert(rep.got.length === 1 && rep.got[0].outcome === 'failed', 'a body that does not parse reports failed');

        rep = collect();
        await loadFeed({ cache: t.cache, fetch: okFetch(null), parse, report: rep });
        assert(rep.got.length === 1 && rep.got[0].outcome === 'unconfigured', 'a null body reports unconfigured');

        t = makeCache();
        rep = collect();
        let releaseShared;
        const gateShared = new Promise(res => { releaseShared = res; });
        const sharedFetch = async () => { await gateShared; return GOOD; };
        const three2 = [1, 2, 3].map(() => loadFeed({ cache: t.cache, fetch: sharedFetch, parse, report: rep }));
        releaseShared();
        await Promise.all(three2);
        assert(rep.got.length === 1, 'callers sharing one fetch give one report');

        t = makeCache();
        rep = collect();
        let rejectShared;
        const gateFail = new Promise((_, rej) => { rejectShared = rej; });
        const failShared = async () => { await gateFail; };
        const three3 = [1, 2, 3].map(() => loadFeed({ cache: t.cache, fetch: failShared, parse, report: rep }));
        rejectShared(new Error('shared down'));
        await Promise.all(three3);
        assert(rep.got.length === 1 && rep.got[0].outcome === 'failed', 'callers sharing one failing fetch give one failed report');

        t = makeCache();
        for (const thrown of [new Error('report broke'), null, undefined]) {
            const throws = () => { throw thrown; };
            const ok = await loadFeed({ cache: t.cache, fetch: okFetch(GOOD), parse, report: throws });
            assert(ok.value.parsed === 1, `a reporter throwing ${thrown === null ? 'null' : thrown === undefined ? 'undefined' : 'an error'} does not break the load`);
            t = makeCache();
        }

        t = makeCache();
        const boom = () => { throw new Error('report broke'); };
        const survived = await loadFeed({ cache: t.cache, fetch: okFetch(GOOD), parse, report: boom });
        assert(survived.source === 'api' && survived.value.parsed === 1, 'a throwing report does not break the load');

        t = makeCache();
        const plain = await loadFeed({ cache: t.cache, fetch: okFetch(GOOD), parse });
        assert(plain.source === 'api', 'no report function works as before');
    } finally {
        console.warn = origWarn;
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
    process.exit(testsFailed > 0 ? 1 : 0);
}

runTests().catch((error) => {
    console.error(error);
    process.exit(1);
});
