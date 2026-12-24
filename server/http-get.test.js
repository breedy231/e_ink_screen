#!/usr/bin/env node

/**
 * Tests for http-get.js. Run with: node server/http-get.test.js
 * A local server on 127.0.0.1:<random port>; no real network.
 */

const http = require('http');
const { httpGet, httpGetJson } = require('./http-get');

let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        passed++;
    } else {
        console.error(`  ✗ ${message}`);
        failed++;
    }
}

/** Settle a promise or give up after 5 s, so a hang fails instead of blocking. */
async function outcome(promise) {
    const started = Date.now();
    let timer;
    const cap = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ hung: true }), 5000);
    });
    const result = await Promise.race([
        promise.then((value) => ({ value }), (error) => ({ error })),
        cap
    ]);
    clearTimeout(timer);
    return { ...result, ms: Date.now() - started };
}

async function run() {
    console.log('\n🧪 Running http-get Tests\n');

    const sockets = new Set();
    const timers = new Set();
    let otherBase = '';
    const other = http.createServer((req, res) => {
        res.writeHead(200);
        res.end(`other:${req.headers.authorization || 'none'}`);
    });
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const hop = url.pathname.match(/^\/hop\/(\d+)$/);
        const slow = url.pathname.match(/^\/slow\/(\d+)$/);
        if (hop) {
            const n = Number(hop[1]);
            if (n < 4) { res.writeHead(302, { Location: `/hop/${n + 1}` }); res.end(); } else { res.writeHead(200); res.end('end'); }
            return;
        }
        if (slow) {
            const timer = setTimeout(() => {
                timers.delete(timer);
                res.writeHead(302, { Location: `/slow/${Number(slow[1]) + 1}` });
                res.end();
            }, 200);
            timers.add(timer);
            return;
        }
        switch (url.pathname) {
            case '/redirect':
                res.writeHead(302, { Location: '/body' });
                res.end();
                break;
            case '/dir/start':
                res.writeHead(301, { Location: '../body' });
                res.end();
                break;
            case '/redirect-no-location':
                res.writeHead(302);
                res.end();
                break;
            case '/to-ftp':
                res.writeHead(302, { Location: 'ftp://127.0.0.1/secret-path' });
                res.end();
                break;
            case '/to-garbage':
                res.writeHead(302, { Location: 'http://' });
                res.end();
                break;
            case '/echo-auth':
                res.writeHead(200);
                res.end(`same:${req.headers.authorization || 'none'}`);
                break;
            case '/to-same':
                res.writeHead(307, { Location: `http://127.0.0.1:${server.address().port}/echo-auth` });
                res.end();
                break;
            case '/to-other':
                res.writeHead(308, { Location: `${otherBase}/echo-auth` });
                res.end();
                break;
            case '/body':
                res.writeHead(200);
                res.end(Buffer.from([0, 1, 2, 250, 255]));
                break;
            case '/json':
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end('{"a":1}');
                break;
            case '/html':
                res.writeHead(200);
                res.end('<html>nope</html>');
                break;
            case '/500':
                res.writeHead(500);
                res.end('boom');
                break;
            case '/cut-length':
                res.writeHead(200, { 'Content-Length': '1000' });
                res.write('12345678');
                setTimeout(() => res.socket.destroy(), 30);
                break;
            case '/cut-chunked':
                res.writeHead(200);
                res.write('12345678');
                setTimeout(() => res.socket.destroy(), 30);
                break;
            case '/silent':
                break; // never answers
            case '/trickle': {
                res.writeHead(200);
                const timer = setInterval(() => res.write('x'), 50);
                timers.add(timer);
                res.on('close', () => { clearInterval(timer); timers.delete(timer); });
                break;
            }
            case '/big':
                res.writeHead(200);
                res.end(Buffer.alloc(5000, 1));
                break;
            case '/big-chunked': {
                res.writeHead(200);
                res.write(Buffer.alloc(3000, 1));
                setTimeout(() => res.end(Buffer.alloc(3000, 1)), 20);
                break;
            }
            default:
                res.writeHead(404);
                res.end();
        }
    });
    server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
    otherBase = `http://127.0.0.1:${other.address().port}`;
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
        console.log('Test 1: 200 with a body gives the exact bytes');
        let r = await outcome(httpGet(`${base}/body`, { label: 'T' }));
        assert(r.value && r.value.equals(Buffer.from([0, 1, 2, 250, 255])), 'bytes match');
        console.log();

        console.log('Test 2: httpGetJson');
        r = await outcome(httpGetJson(`${base}/json`, { label: 'T' }));
        assert(r.value && r.value.a === 1, 'JSON is parsed');
        r = await outcome(httpGetJson(`${base}/html`, { label: 'T' }));
        assert(r.error && r.error.message.startsWith('Failed to parse T response'), `HTML rejects with "Failed to parse" (${r.error && r.error.message})`);
        console.log();

        console.log('Test 3: non-200 rejects');
        r = await outcome(httpGet(`${base}/500`, { label: 'T' }));
        assert(r.error && r.error.message === 'T returned HTTP 500', `HTTP 500 (${r.error && r.error.message})`);
        console.log();

        console.log('Test 4: reply cut short rejects, never hangs');
        r = await outcome(httpGet(`${base}/cut-length`, { label: 'T' }));
        assert(r.error && !r.hung && r.ms < 2000, `Content-Length reply cut: rejects within 2s (${r.ms}ms)`);
        assert(r.error && r.error.message === 'T connection closed before the reply was complete', `message (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/cut-chunked`, { label: 'T' }));
        assert(r.error && !r.hung && r.ms < 2000, `chunked reply cut: rejects within 2s (${r.ms}ms)`);
        assert(r.error && r.error.message === 'T connection closed before the reply was complete', `message (${r.error && r.error.message})`);
        console.log();

        console.log('Test 5: idle timeout');
        r = await outcome(httpGet(`${base}/silent`, { label: 'T', idleTimeoutMs: 200 }));
        assert(r.error && r.error.message.includes('200ms'), `names the timeout (${r.error && r.error.message})`);
        console.log();

        console.log('Test 6: deadline ends a trickling reply');
        r = await outcome(httpGet(`${base}/trickle`, { label: 'T', idleTimeoutMs: 200, deadlineMs: 400 }));
        assert(r.error && r.error.message.includes('400ms'), `names the deadline (${r.error && r.error.message})`);
        assert(r.ms >= 350 && r.ms < 1000, `rejects near 400ms (${r.ms}ms)`);
        console.log();

        console.log('Test 7: maxBytes');
        r = await outcome(httpGet(`${base}/big`, { label: 'T', maxBytes: 1000 }));
        assert(r.error && r.error.message.includes('larger than 1000'), `declared length too big (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/big-chunked`, { label: 'T', maxBytes: 4000 }));
        assert(r.error && r.error.message.includes('larger than 4000'), `streamed body too big (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/big`, { label: 'T', maxBytes: 5000 }));
        assert(r.value && r.value.length === 5000, 'exactly maxBytes is allowed');
        console.log();

        console.log('Test 8: errors never contain the URL, path or header values');
        r = await outcome(httpGet('http://127.0.0.1:1/secret-path', { label: 'T', headers: { 'Access-Token': 'secret-token' } }));
        assert(r.error && !r.error.message.includes('secret'), `refused connection (${r.error && r.error.message})`);
        r = await outcome(httpGet('nope secret', { label: 'T' }));
        assert(r.error && !r.error.message.includes('secret'), `bad URL rejects, not throws (${r.error && r.error.message})`);
        r = await outcome(httpGet('ftp://127.0.0.1/secret-path', { label: 'T' }));
        assert(r.error && !r.error.message.includes('secret'), `other protocol rejects (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/500?token=secret`, { label: 'T' }));
        assert(r.error && !r.error.message.includes('secret'), `HTTP error (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/silent?token=secret`, { label: 'T', idleTimeoutMs: 100 }));
        assert(r.error && !r.error.message.includes('secret'), `timeout (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/body`, { label: 'T', headers: { 'X-Key': 'secret\nbad' } }));
        assert(r.error && !r.error.message.includes('secret'), `bad header value (${r.error && r.error.message})`);
        console.log();

        console.log('Test 9: redirects');
        const bytes = Buffer.from([0, 1, 2, 250, 255]);
        r = await outcome(httpGet(`${base}/redirect`, { label: 'T', maxRedirects: 3 }));
        assert(r.value && r.value.equals(bytes), 'one redirect is followed');
        r = await outcome(httpGet(`${base}/dir/start`, { label: 'T', maxRedirects: 3 }));
        assert(r.value && r.value.equals(bytes), 'a relative Location is resolved against the current URL');
        r = await outcome(httpGet(`${base}/hop/1`, { label: 'T', maxRedirects: 3 }));
        assert(r.value && r.value.toString() === 'end', 'exactly maxRedirects hops is allowed');
        r = await outcome(httpGet(`${base}/hop/0`, { label: 'T', maxRedirects: 3 }));
        assert(r.error && r.error.message === 'T: too many redirects', `4 hops with maxRedirects 3 rejects (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/redirect`, { label: 'T' }));
        assert(r.error && r.error.message === 'T returned HTTP 302', `default maxRedirects 0 rejects "HTTP 302" (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/redirect-no-location`, { label: 'T', maxRedirects: 3 }));
        assert(r.error && r.error.message === 'T returned HTTP 302', `302 without Location rejects "HTTP 302" (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/to-ftp`, { label: 'T', maxRedirects: 3 }));
        assert(r.error && r.error.message === 'T request failed: unsupported protocol ftp:', `redirect to another protocol rejects (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/to-garbage`, { label: 'T', maxRedirects: 3 }));
        assert(r.error && r.error.message === 'T request failed: invalid redirect', `unparseable Location rejects (${r.error && r.error.message})`);
        r = await outcome(httpGet(`${base}/slow/0`, { label: 'T', maxRedirects: 10, idleTimeoutMs: 1000, deadlineMs: 500 }));
        assert(r.error && r.error.message.includes('500ms') && r.ms < 1500, `one deadline covers all hops (${r.error && r.error.message}, ${r.ms}ms)`);
        console.log();

        console.log('Test 10: Authorization is dropped when the origin changes');
        const auth = { Authorization: 'Bearer abc', 'User-Agent': 'x' };
        r = await outcome(httpGet(`${base}/to-other`, { label: 'T', maxRedirects: 3, headers: auth }));
        assert(r.value && r.value.toString() === 'other:none', `other port: no Authorization (${r.value && r.value.toString()})`);
        r = await outcome(httpGet(`${base}/to-same`, { label: 'T', maxRedirects: 3, headers: auth }));
        assert(r.value && r.value.toString() === 'same:Bearer abc', `same origin: kept (${r.value && r.value.toString()})`);
        r = await outcome(httpGet(`${base}/to-other`, { label: 'T', maxRedirects: 3, headers: { authorization: 'Bearer abc' } }));
        assert(r.value && r.value.toString() === 'other:none', `lower-case header name is dropped too (${r.value && r.value.toString()})`);
        console.log();
    } finally {
        await new Promise((resolve) => other.close(resolve));
        for (const timer of timers) clearInterval(timer);
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
    }

    console.log(`${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
}

run().catch((error) => {
    console.error('Test suite error:', error);
    process.exitCode = 1;
}).finally(() => process.exit(process.exitCode || 0));
