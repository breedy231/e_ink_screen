#!/usr/bin/env node

/**
 * Tests for FeedHealth
 * Run with: node server/feed-health.test.js
 */

const { FeedHealth, reporterFor, safeErrorText } = require('./feed-health');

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

function makeClock(start = 1_000_000) {
    const clock = { t: start, now: () => clock.t };
    return clock;
}

function silence(fn) {
    const warns = [];
    const orig = console.warn;
    console.warn = (...args) => warns.push(args.join(' '));
    try {
        fn();
    } finally {
        console.warn = orig;
    }
    return warns;
}

function runTests() {
    console.log('\n🧪 Running FeedHealth Tests\n');

    console.log('A feed never reported:');
    {
        const h = new FeedHealth({ now: makeClock().now });
        assert(JSON.stringify(h.get('weather')) === JSON.stringify({
            state: 'unknown', lastOkAt: null, failingSince: null, failures: 0, lastError: null
        }), 'is unknown with empty fields');
        assert(Object.keys(h.all()).length === 0, 'all() lists nothing');
    }

    console.log('\nok:');
    {
        const c = makeClock();
        const h = new FeedHealth({ now: c.now });
        h.report('weather', { outcome: 'ok' });
        const e = h.get('weather');
        assert(e.state === 'ok' && e.lastOkAt === 1_000_000, 'state ok, lastOkAt is now');
        assert(e.failingSince === null && e.failures === 0 && e.lastError === null, 'failing fields empty');
    }

    console.log('\nfailed:');
    {
        const c = makeClock();
        const h = new FeedHealth({ now: c.now });
        h.report('todoist', { outcome: 'ok' });
        c.t += 1000;
        h.report('todoist', { outcome: 'failed', error: new Error('boom one') });
        c.t += 1000;
        h.report('todoist', { outcome: 'failed', error: new Error('boom two') });
        c.t += 1000;
        h.report('todoist', { outcome: 'failed', error: new Error('boom three') });
        const e = h.get('todoist');
        assert(e.state === 'failing', 'state failing');
        assert(e.failures === 3, 'failures counted: 3');
        assert(e.failingSince === 1_001_000, 'three failures keep the first failingSince');
        assert(e.lastError === 'boom three', 'lastError is the latest');
        assert(e.lastOkAt === 1_000_000, 'lastOkAt kept from the last good fetch');

        c.t += 1000;
        h.report('todoist', { outcome: 'cached', ageMs: 5000 });
        assert(h.get('todoist').state === 'failing' && h.get('todoist').failures === 3, 'cached while failing keeps failing');
        assert(h.get('todoist').lastOkAt === 1_000_000, 'cached does not move an existing lastOkAt');

        c.t += 1000;
        h.report('todoist', { outcome: 'ok' });
        const ok = h.get('todoist');
        assert(ok.state === 'ok' && ok.failures === 0 && ok.failingSince === null && ok.lastError === null,
            'ok after failures clears them');
        assert(ok.lastOkAt === 1_005_000, 'ok moves lastOkAt to now');

        h.report('todoist', { outcome: 'failed', error: new Error('again') });
        assert(h.get('todoist').failingSince === 1_005_000 && h.get('todoist').failures === 1,
            'a new failing run starts a new failingSince');
    }

    console.log('\nunconfigured:');
    {
        const c = makeClock();
        const h = new FeedHealth({ now: c.now });
        h.report('calendar', { outcome: 'ok' });
        h.report('calendar', { outcome: 'failed', error: 'x' });
        h.report('calendar', { outcome: 'unconfigured' });
        const e = h.get('calendar');
        assert(e.state === 'unconfigured', 'state unconfigured');
        assert(e.failingSince === null && e.failures === 0 && e.lastError === null, 'failing fields cleared');
        assert(e.lastOkAt === 1_000_000, 'lastOkAt kept');
        h.report('fresh', { outcome: 'unconfigured' });
        h.report('fresh', { outcome: 'cached', ageMs: 1000 });
        assert(h.get('fresh').state === 'unconfigured', 'cached does not change unconfigured');
    }

    console.log('\ncached:');
    {
        const c = makeClock();
        const h = new FeedHealth({ now: c.now });
        h.report('rss', { outcome: 'cached', ageMs: 60000 });
        const e = h.get('rss');
        assert(e.state === 'ok', 'unknown becomes ok');
        assert(e.lastOkAt === 1_000_000 - 60000, 'lastOkAt is now minus ageMs');
        c.t += 5000;
        h.report('rss', { outcome: 'cached', ageMs: 65000 });
        assert(h.get('rss').lastOkAt === 1_000_000 - 60000, 'a second cached report changes nothing');

        h.report('bad', { outcome: 'cached', ageMs: NaN });
        assert(h.get('bad').lastOkAt === c.t, 'a bad ageMs counts as 0');
    }

    console.log('\nCopies:');
    {
        const h = new FeedHealth({ now: makeClock().now });
        h.report('weather', { outcome: 'ok' });
        const g = h.get('weather');
        g.state = 'failing';
        g.failures = 99;
        const a = h.all();
        a.weather.state = 'failing';
        delete a.weather;
        assert(h.get('weather').state === 'ok' && h.get('weather').failures === 0, 'get() copy cannot change the tracker');
        assert(h.all().weather && h.all().weather.state === 'ok', 'all() copy cannot change the tracker');
        const unknown = h.get('never');
        unknown.state = 'failing';
        assert(h.get('never').state === 'unknown', 'a copy of an unknown feed cannot change it either');
    }

    console.log('\nlastError is safe:');
    {
        const h = new FeedHealth({ now: makeClock().now });
        h.report('calendar', { outcome: 'failed', error: new Error('GET https://host/SECRET failed, webcal://h/TOKEN too') });
        const msg = h.get('calendar').lastError;
        assert(!msg.includes('SECRET') && !msg.includes('TOKEN'), 'addresses are removed');
        assert(msg === 'GET [url] failed, [url] too', `addresses become [url] (got "${msg}")`);

        h.report('calendar', { outcome: 'failed', error: new Error('x'.repeat(1000)) });
        assert(h.get('calendar').lastError.length === 200, 'cut to 200 characters');

        const withStack = new Error('plain');
        h.report('calendar', { outcome: 'failed', error: withStack });
        assert(h.get('calendar').lastError === 'plain', 'only the message, no stack');

        h.report('calendar', { outcome: 'failed' });
        assert(h.get('calendar').lastError === 'unknown error', 'no error given gets a placeholder');
    }

    console.log('\nonReport:');
    {
        const calls = [];
        const h = new FeedHealth({ now: makeClock().now, onReport: (name, copy) => { calls.push([name, copy]); copy.state = 'changed'; } });
        h.report('weather', { outcome: 'ok' });
        assert(calls.length === 1 && calls[0][0] === 'weather' && calls[0][1].lastOkAt === 1_000_000, 'called once with the name and entry');
        assert(h.get('weather').state === 'ok', 'the entry it got is a copy');

        const throwing = new FeedHealth({ onReport: () => { throw new Error('hook broke'); } });
        let threw = false;
        const warns = silence(() => {
            try { throwing.report('weather', { outcome: 'ok' }); } catch (e) { threw = true; }
        });
        assert(!threw, 'a throwing onReport does not escape report()');
        assert(warns.some(w => w.includes('hook broke')), 'and is warned about');
        assert(throwing.get('weather').state === 'ok', 'the report still counted');
    }

    console.log('\nBad input:');
    {
        const h = new FeedHealth({ now: makeClock().now });
        const warns = silence(() => {
            h.report('weather', { outcome: 'nonsense' });
            h.report('weather', null);
            h.report('', { outcome: 'ok' });
        });
        assert(warns.length === 3, 'each is warned about');
        assert(Object.keys(h.all()).length === 0, 'and recorded as nothing');
    }

    console.log('\nreporterFor:');
    {
        const h = new FeedHealth({ now: makeClock().now });
        assert(reporterFor(null, 'x') === undefined && reporterFor(undefined, 'x') === undefined, 'no tracker, no reporter');
        reporterFor(h, 'rss')({ outcome: 'ok' });
        assert(h.get('rss').state === 'ok', 'a reporter reports under its name');
    }

    console.log('\nsafeErrorText:');
    {
        const t = (msg) => safeErrorText(new Error(msg));
        let r = t('bad key=abc123&x=1');
        assert(!r.includes('abc123') && r.includes('key=') && r.includes('&x=1'), 'key=value hides the value, keeps the rest');
        r = t('TODOIST_API_TOKEN=abc failed');
        assert(!r.includes('abc') && r.includes('TODOIST_API_TOKEN='), 'a longer name ending in TOKEN');
        r = t('Access-Token: abc');
        assert(!r.includes('abc') && r.includes('Access-Token:'), 'a header style name, colon and space');
        r = t('body {"token":"abc def"} end');
        assert(!r.includes('abc') && !r.includes('def') && r.includes('end'), 'a quoted value goes up to its closing quote');
        r = t("password='abc def' next");
        assert(!r.includes('abc') && !r.includes('def') && r.includes('next'), 'single quotes too');
        r = t('key="ab\\"cd" x');
        assert(!r.includes('cd') && r.includes(' x'), 'an escaped quote does not end a quoted value');
        r = t('SECRET=abc;Path=/');
        assert(!r.includes('abc') && r.includes('Path=/'), 'a value ends at ;');
        r = t('Bearer abc.def');
        assert(!r.includes('abc.def') && r.includes('Bearer [hidden]'), 'Bearer value hidden');
        r = t('token: Bearer abc.def');
        assert(!r.includes('abc') && !r.includes('def'), 'token: Bearer value hides the whole value');
        r = t('bad key=abc123 token: zzz Bearer qqq');
        assert(!/abc123|zzz|qqq/.test(r), 'the reproduction from the spec');
        for (const msg of [
            "Unexpected token '<' at position 0",
            'Unexpected token : in JSON at position 5',
            'request failed: ECONNRESET',
            'returned HTTP 503',
        ]) assert(t(msg) === msg, `unchanged: ${msg}`);
        assert(t('http://host/x?key=abc').includes('[url]') && !t('http://host/x?key=abc').includes('abc'), 'the address rule still works');
        assert(t('x'.repeat(500)).length === 200, 'a 500 character message is cut to 200');
        // File paths: the folders go, the file name stays.
        assert(
            t("No such file or directory: '/home/pi/x/temp/a.png'") === "No such file or directory: '[path]/a.png'",
            'a path in quotes loses its folders'
        );
        assert(t('cannot open /Users/brendan/Projects/e_ink/out.png now') === 'cannot open [path]/out.png now', 'a /Users path');
        assert(t('wrote /tmp/foo/bar.json, retrying') === 'wrote [path]/bar.json, retrying', 'a /tmp path ends at a comma');
        assert(t('at /home/pi/s/x.js:12:5') === 'at [path]/x.js:12:5', 'a path stops at the colon of a line number');
        assert(t('(/var/log/x.log)') === '([path]/x.log)', 'a path stops at )');
        assert(t('bad "/opt/a/b.py";/usr/lib/c.so') === 'bad "[path]/b.py";[path]/c.so', 'stops at a quote and at ;');
        assert(t('in /private/var/x/') === 'in [path]/', 'a folder path keeps an empty last part');
        assert(
            t('Todoist /tasks/filter returned no results array') === 'Todoist /tasks/filter returned no results array',
            'other slashes are unchanged'
        );
        assert(t('/recovery-summary and/or /api/home/x') === '/recovery-summary and/or /api/home/x', 'slashes after a letter stay');
        assert(t('a_/home/x b-/tmp/y c./usr/z 1/opt/w') === 'a_/home/x b-/tmp/y c./usr/z 1/opt/w', 'not after a letter, digit, _, . or -');
        assert(t('é/home/pi/x.png') === 'é/home/pi/x.png', 'not after a non-ASCII letter either');
        assert(t('/home/pi/token=abc.json') === '[path]/token=[hidden]', 'a key-like value in a file name is still hidden');
        r = t('GET https://host/home/pi/a.png failed');
        assert(r === 'GET [url] failed' && !r.includes('[path]'), 'an https address is [url], not [path]');
        let slow = Date.now();
        r = t('/home/' + 'a/'.repeat(1000));
        assert(r.length <= 200 && Date.now() - slow < 1000, '2000 characters of slashes and letters return quickly');
        slow = Date.now();
        r = t('/'.repeat(2000) + 'a'.repeat(2000));
        assert(r.length <= 200 && Date.now() - slow < 1000, 'a run of bare slashes is fast');
        const started = Date.now();
        const long = t('a'.repeat(400000));
        assert(long.length === 200 && Date.now() - started < 1000, '400,000 letters: 200 characters within 1 s');
        assert(safeErrorText(null) === 'unknown error' && safeErrorText('key=abc') === 'key=[hidden]', 'strings and empty input');
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests();
