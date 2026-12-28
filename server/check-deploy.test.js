#!/usr/bin/env node

/**
 * Tests for check-deploy.js: compares code.id on the Pi's /health with this
 * checkout's id. Uses a local http server on 127.0.0.1 (random port); no
 * network beyond loopback.
 * Run with: node server/check-deploy.test.js
 */

const http = require('http');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { checkDeploy } = require('./check-deploy');
const { computeCodeId } = require('./code-id');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message, detail) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}${detail ? ` (${detail})` : ''}`);
        testsFailed++;
    }
}

const LOCAL = 'aaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbb';

// `reply` is { status, body } where body is sent as is; `seen` collects paths.
function startServer(reply, seen) {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            if (seen) seen.push(req.url);
            res.writeHead(reply.status || 200, { 'Content-Type': 'application/json' });
            res.end(reply.body);
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

async function run(reply, options, suffix = '') {
    const seen = [];
    const server = await startServer(reply, seen);
    try {
        const base = `http://127.0.0.1:${server.address().port}${suffix}`;
        const result = await checkDeploy(base, options);
        return { result, seen };
    } finally {
        server.close();
    }
}

const health = (code) => ({ body: JSON.stringify({ status: 'healthy', version: '1', code }) });

(async () => {
    console.log('Test 1: same id');
    {
        const { result, seen } = await run(health({ id: LOCAL, files: 30, startedAt: 'x' }), { localId: LOCAL });
        check(result.exitCode === 0, 'exit 0', JSON.stringify(result));
        check(result.message === `Pi runs this code (${LOCAL})`, 'message names the id', result.message);
        check(seen.length === 1 && seen[0] === '/health', 'asked /health once', seen.join(','));
    }

    console.log('Test 2: trailing slash on the address');
    {
        const { result, seen } = await run(health({ id: LOCAL }), { localId: LOCAL }, '/');
        check(result.exitCode === 0 && seen[0] === '/health', 'still /health, exit 0', JSON.stringify([result, seen]));
    }

    console.log('Test 3: other id');
    {
        const { result } = await run(health({ id: OTHER }), { localId: LOCAL });
        check(result.exitCode === 1, 'exit 1', JSON.stringify(result));
        check(result.message.includes(LOCAL) && result.message.includes(OTHER), 'both ids named', result.message);
        check(/not up to date/.test(result.message), 'hints the checkout may be out of date', result.message);
    }

    console.log('Test 4: replies that carry no id -> 2');
    const bad = {
        'no code key': { body: JSON.stringify({ status: 'healthy' }) },
        'reply null': { body: 'null' },
        'code is null': { body: JSON.stringify({ code: null }) },
        'code.id null': health({ id: null, files: 0 }),
        'code.id a number': health({ id: 123 }),
        'code.id empty': health({ id: '' }),
        'reply an array': { body: '[]' },
        'reply a string': { body: '"hello"' },
        'HTTP 500': { status: 500, body: '{"code":{"id":"' + LOCAL + '"}}' },
        'not JSON': { body: '<html>nope</html>' }
    };
    for (const [name, reply] of Object.entries(bad)) {
        const { result } = await run(reply, { localId: LOCAL });
        check(result.exitCode === 2 && typeof result.message === 'string' && result.message.length > 0, `${name}: exit 2`, JSON.stringify(result));
    }
    {
        const { result } = await run({ body: 'null' }, { localId: LOCAL });
        check(/before this check|not this server/.test(result.message), 'null reply explains old code or other server', result.message);
    }

    {
        const { result } = await run(health({ id: null, files: 0 }), { localId: LOCAL });
        check(/empty|read its own files/.test(result.message) && !/before this check/.test(result.message), 'null code.id says the Pi could not read its files', result.message);
        const redirect = await run({ status: 302, body: '' }, { localId: LOCAL });
        check(redirect.result.exitCode === 2, 'a redirect is exit 2, not followed', JSON.stringify(redirect.result));
    }

    console.log('Test 5: nothing listening');
    {
        const result = await checkDeploy('http://127.0.0.1:1', { localId: LOCAL });
        check(result.exitCode === 2, 'exit 2', JSON.stringify(result));
    }

    console.log('Test 6: no address, bad address, no local id');
    {
        for (const arg of [undefined, '', '   ']) {
            const result = await checkDeploy(arg, { localId: LOCAL });
            check(result.exitCode === 2 && /usage/i.test(result.message), `address ${JSON.stringify(arg)}: exit 2 with usage`, JSON.stringify(result));
        }
        const garbage = await checkDeploy('not a url', { localId: LOCAL });
        check(garbage.exitCode === 2, 'unparseable address: exit 2', JSON.stringify(garbage));
        const { result } = await run(health({ id: LOCAL }), { localId: null });
        check(result.exitCode === 2, 'local id null: exit 2 even if the Pi answers', JSON.stringify(result));
        const unset = await run(health({ id: computeCodeId().id }), {});
        check(unset.result.exitCode === 0, 'localId defaults to computeCodeId()', JSON.stringify(unset.result));
    }

    console.log('Test 7: as a script');
    {
        const script = path.join(__dirname, 'check-deploy.js');
        const none = spawnSync(process.execPath, [script], { encoding: 'utf8' });
        check(none.status === 2, 'no argument: exit 2', String(none.status));
        check(/usage/i.test(none.stdout + none.stderr), 'no argument: prints a usage line', none.stdout + none.stderr);

        const server = await startServer(health({ id: computeCodeId().id }));
        const base = `http://127.0.0.1:${server.address().port}`;
        // spawnSync would block this process's event loop and the server with it.
        const child = await new Promise((resolve) => {
            const proc = spawn(process.execPath, [script, base], { encoding: 'utf8' });
            let out = '';
            proc.stdout.on('data', (d) => (out += d));
            proc.stderr.on('data', (d) => (out += d));
            proc.on('close', (code) => resolve({ code, out }));
        });
        server.close();
        check(child.code === 0, 'matching Pi: exit 0', `${child.code} ${child.out}`);
        check(child.out.includes(computeCodeId().id), 'prints the message', child.out);

        const dead = spawnSync(process.execPath, [script, 'http://127.0.0.1:1'], { encoding: 'utf8' });
        check(dead.status === 2, 'unreachable: exit 2', String(dead.status));
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
    process.exit(testsFailed > 0 ? 1 : 0);
})();
