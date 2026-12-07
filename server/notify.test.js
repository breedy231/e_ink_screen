#!/usr/bin/env node

/**
 * Tests for sendDiscordNotification(): request shape, error reporting, and
 * the timeout that stops an unanswered webhook from hanging forever. A fake
 * `request` is injected, so there are no sockets and no network.
 * Run with: node server/notify.test.js
 */

const { EventEmitter } = require('events');
const { sendDiscordNotification } = require('./notify');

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

// .test is a reserved TLD: even if the injected fake were ignored, nothing
// could resolve. The path stands in for the secret token.
const SECRET_PATH = '/api/webhooks/123456789/SECRET-TOKEN-abc';
const WEBHOOK = `https://discord.test${SECRET_PATH}?wait=true`;

const uncaught = [];
process.on('uncaughtException', (err) => uncaught.push(err));

// Fake https.request. `onEnd(req, callback, calls)` runs after req.end() and
// plays the server's side. destroy(err) emits 'error' like the real thing.
function makeFake(onEnd) {
    const calls = { options: null, body: '', destroyed: 0, req: null, requests: 0 };
    const request = (options, callback) => {
        calls.requests++;
        calls.options = options;
        const req = new EventEmitter();
        req.write = (chunk) => { calls.body += chunk; };
        req.end = () => { setImmediate(() => onEnd(req, callback, calls)); };
        req.destroy = (err) => {
            calls.destroyed++;
            if (err) process.nextTick(() => req.emit('error', err));
        };
        calls.req = req;
        return req;
    };
    return { request, calls };
}

function fakeResponse(statusCode, body) {
    const res = new EventEmitter();
    res.statusCode = statusCode;
    res.resumed = 0;
    res.resume = () => { res.resumed++; };
    res.play = () => {
        process.nextTick(() => {
            if (body) res.emit('data', body);
            res.emit('end');
        });
    };
    return res;
}

// A promise that never settles (the bug this module guards against) must fail
// the test, not silently end the run, so race it against a watchdog.
async function outcome(promise) {
    let watchdog;
    const hung = new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('promise never settled')), 2000);
    });
    try {
        await Promise.race([promise, hung]);
        return { ok: true };
    } catch (err) {
        return { ok: false, err };
    } finally {
        clearTimeout(watchdog);
    }
}

const settleLater = () => new Promise((r) => setTimeout(r, 20));

async function main() {
    console.log('\nTest 1: success (204) builds the right request');
    {
        let res;
        const { request, calls } = makeFake((req, cb) => { res = fakeResponse(204); cb(res); res.play(); });
        const r = await outcome(sendDiscordNotification(WEBHOOK, { title: 'Hi' }, { request }));
        check(r.ok, 'resolves on 204', r.err && r.err.message);
        check(calls.options.method === 'POST', 'method is POST', calls.options.method);
        check(calls.options.hostname === 'discord.test', 'hostname is the webhook host', calls.options.hostname);
        check(calls.options.path === `${SECRET_PATH}?wait=true`, 'path is pathname + search', calls.options.path);
        check(calls.options.headers['Content-Type'] === 'application/json', 'JSON content type');
        const body = JSON.parse(calls.body);
        check(Array.isArray(body.embeds) && body.embeds.length === 1, 'body has one embed');
        check(body.embeds[0].title === 'Hi', 'embed title');
        check(!('description' in body.embeds[0]) && !('color' in body.embeds[0]) && !('fields' in body.embeds[0]),
            'description, color and fields are omitted when not given', JSON.stringify(body.embeds[0]));
        check(res.resumed === 1, '2xx response is drained with res.resume()', `resumed ${res.resumed}`);
    }

    console.log('\nTest 2: optional embed fields');
    {
        const { request, calls } = makeFake((req, cb) => { const res = fakeResponse(204); cb(res); res.play(); });
        const fields = [{ name: 'a', value: 'b', inline: true }];
        await outcome(sendDiscordNotification(WEBHOOK,
            { title: 'T', description: 'D', color: 0, fields }, { request }));
        const embed = JSON.parse(calls.body).embeds[0];
        check(embed.description === 'D', 'description included when given');
        check(embed.color === 0, 'color 0 is kept', JSON.stringify(embed.color));
        check(JSON.stringify(embed.fields) === JSON.stringify(fields), 'fields included when given');
    }

    console.log('\nTest 3: Content-Length is the UTF-8 byte length');
    {
        const { request, calls } = makeFake((req, cb) => { const res = fakeResponse(204); cb(res); res.play(); });
        await outcome(sendDiscordNotification(WEBHOOK, { title: 'Café é' }, { request }));
        const bytes = Buffer.byteLength(calls.body);
        check(bytes > calls.body.length, 'test body has multi-byte characters');
        check(calls.options.headers['Content-Length'] === bytes, 'Content-Length equals byte length',
            `${calls.options.headers['Content-Length']} vs ${bytes}`);
    }

    console.log('\nTest 4: error responses');
    {
        const { request } = makeFake((req, cb) => { const res = fakeResponse(429, '{"message":"rate limited"}'); cb(res); res.play(); });
        const r = await outcome(sendDiscordNotification(WEBHOOK, { title: 'T' }, { request }));
        check(!r.ok && /429/.test(r.err.message) && r.err.message.includes('rate limited'),
            '429 rejects with status and body', r.err && r.err.message);

        const long = 'x'.repeat(1000);
        const fake2 = makeFake((req, cb) => { const res = fakeResponse(500, long); cb(res); res.play(); });
        const r2 = await outcome(sendDiscordNotification(WEBHOOK, { title: 'T' }, { request: fake2.request }));
        const prefix = 'Discord webhook 500: ';
        check(!r2.ok && r2.err.message === prefix + 'x'.repeat(300), 'a 1000-character body is cut to 300',
            r2.err && r2.err.message.length);
    }

    console.log('\nTest 5: timeout');
    {
        const { request, calls } = makeFake((req) => { req.emit('timeout'); });
        const r = await outcome(sendDiscordNotification(WEBHOOK, { title: 'T' }, { request, timeoutMs: 1234 }));
        check(!r.ok && /timed out after 1234ms/.test(r.err.message), 'rejects with "timed out after"', r.err && r.err.message);
        check(calls.destroyed === 1, 'request destroyed once', calls.destroyed);
    }

    console.log('\nTest 6: connection error');
    {
        const { request } = makeFake((req) => { req.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:443')); });
        const r = await outcome(sendDiscordNotification(WEBHOOK, { title: 'T' }, { request }));
        check(!r.ok && r.err.message === 'connect ECONNREFUSED 127.0.0.1:443', 'rejects with the error message', r.err && r.err.message);
    }

    console.log('\nTest 7: timeout then a late error settles once');
    {
        const { request, calls } = makeFake((req) => {
            req.emit('timeout');
            setTimeout(() => req.emit('error', new Error('socket hang up')), 5);
        });
        const p = sendDiscordNotification(WEBHOOK, { title: 'T' }, { request });
        let settled = 0;
        let message = null;
        p.then(() => { settled++; }, (err) => { settled++; message = err.message; });
        await settleLater();
        check(settled === 1, 'promise settled exactly once', settled);
        check(/timed out after/.test(message), 'with the timeout error, not the late one', message);
        check(uncaught.length === 0, 'no uncaught exception', uncaught.map((e) => e.message).join('; '));
        check(calls.destroyed === 1, 'destroy called once', calls.destroyed);
    }

    console.log('\nTest 8: timeout option');
    {
        const a = makeFake((req, cb) => { const res = fakeResponse(204); cb(res); res.play(); });
        await outcome(sendDiscordNotification(WEBHOOK, { title: 'T' }, { request: a.request }));
        check(a.calls.options.timeout === 10000, 'default timeout is 10000', a.calls.options.timeout);
        const b = makeFake((req, cb) => { const res = fakeResponse(204); cb(res); res.play(); });
        await outcome(sendDiscordNotification(WEBHOOK, { title: 'T' }, { request: b.request, timeoutMs: 250 }));
        check(b.calls.options.timeout === 250, 'timeoutMs is passed through', b.calls.options.timeout);
    }

    console.log('\nTest 9: invalid URL');
    {
        const { request, calls } = makeFake(() => {});
        let promise;
        let threw = false;
        try {
            promise = sendDiscordNotification('not a url', { title: 'T' }, { request });
        } catch (e) {
            threw = true;
        }
        check(!threw, 'does not throw synchronously');
        const r = await outcome(promise);
        check(!r.ok && r.err instanceof Error, 'rejects', r.err && r.err.message);
        check(calls.requests === 0, 'no request is made');
    }

    console.log('\nTest 10: the webhook path never appears in an error message');
    {
        const secretBits = ['SECRET-TOKEN', '123456789', SECRET_PATH];
        const scenarios = [
            ['timeout', makeFake((req) => { req.emit('timeout'); })],
            ['429', makeFake((req, cb) => { const res = fakeResponse(429, 'slow down'); cb(res); res.play(); })],
            ['connection error', makeFake((req) => { req.emit('error', new Error('connect ECONNREFUSED')); })]
        ];
        for (const [name, fake] of scenarios) {
            const r = await outcome(sendDiscordNotification(WEBHOOK, { title: 'T' }, { request: fake.request }));
            check(!r.ok && secretBits.every((s) => !r.err.message.includes(s)), `${name}: message has no webhook path`,
                r.err && r.err.message);
        }
        const bad = await outcome(sendDiscordNotification(`not a url ${SECRET_PATH}`, { title: 'T' }, {}));
        check(!bad.ok && secretBits.every((s) => !bad.err.message.includes(s)), 'invalid URL: message has no webhook path',
            bad.err && bad.err.message);
    }

    console.log('\nTest 11: two-argument callers still work');
    {
        // No options object at all: must not throw before reaching the (real)
        // request; use an invalid URL so nothing leaves the process.
        let threw = false;
        let promise;
        try { promise = sendDiscordNotification('not a url', { title: 'T' }); } catch (e) { threw = true; }
        check(!threw, 'two-argument call does not throw');
        const r = await outcome(promise);
        check(!r.ok, 'two-argument call with a bad URL rejects');
    }

    console.log('\nTest 12: nothing escaped');
    await settleLater();
    check(uncaught.length === 0, 'no uncaught exceptions during the whole run', uncaught.map((e) => e.message).join('; '));
}

main().then(() => {
    console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
    process.exit(testsFailed > 0 ? 1 : 0);
}).catch((err) => {
    console.error('Test run crashed:', err);
    process.exit(1);
});
