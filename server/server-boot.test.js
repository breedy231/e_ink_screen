#!/usr/bin/env node

/**
 * Boot smoke test: starts the real LocalDashboardServer (start() and all) in a
 * child process, pointed at a fake BYOS on 127.0.0.1, and checks the path the
 * wall uses: /health, /dashboard (a PNG, from the trmnl layout), /api.
 * A change that stops the server from starting fails here before it deploys.
 * No pixel checks, no real network. Run with: node server/server-boot.test.js
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT_WAIT_MS = 15000;
const REQUEST_MS = 10000;
const TEST_MS = 60000;

// A 1x1 grayscale PNG.
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==';
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Runs in the child: construct, start on a free port, report the port.
// The child ends when its stdin closes, so nothing is left behind if the
// test is killed.
const childScript = cacheRoot => `
const LocalDashboardServer = require('./local-dashboard-server');
const server = new LocalDashboardServer({ host: '127.0.0.1', cacheRoot: ${JSON.stringify(cacheRoot)} });
server.port = 0;
const http = server.start();
http.on('listening', () => console.log('TEST_PORT=' + http.address().port));
process.stdin.on('end', () => process.exit());
process.stdin.resume();
`;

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

function get(port, urlPath) {
    return new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: REQUEST_MS }, res => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        req.on('timeout', () => req.destroy(new Error(`GET ${urlPath} timed out`)));
        req.on('error', reject);
    });
}

function startFakeByos() {
    const png = Buffer.from(PNG_BASE64, 'base64');
    const server = http.createServer((req, res) => {
        if (req.url.startsWith('/api/display')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ image_url: '/screen.png' }));
        } else if (req.url === '/screen.png') {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(png);
        } else {
            res.writeHead(404);
            res.end();
        }
    });
    return new Promise((resolve, reject) => {
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

// Shared so the overall timer can clean up and show the server's output too.
let byos = null;
let child = null;
let cacheRoot = null;
let output = '';
let exited = false;

function cleanup() {
    if (child) child.kill('SIGKILL');
    if (byos) byos.close();
    if (cacheRoot) fs.rmSync(cacheRoot, { recursive: true, force: true });
}

function showServerOutput() {
    console.error('--- server output ---');
    console.error(output);
}

// Server log lines come over a different pipe than the HTTP reply, so give
// the one we want a moment to arrive.
async function logHas(pattern) {
    for (let i = 0; i < 40; i++) {
        if (pattern.test(output)) return true;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return pattern.test(output);
}

async function step(name, fn) {
    try {
        await fn();
    } catch (error) {
        check(false, `${name}: ${error.message}`);
    }
}

async function run() {
    byos = await startFakeByos();
    cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'server-boot-test-'));

    child = spawn(process.execPath, ['-e', childScript(cacheRoot)], {
        cwd: __dirname,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
            PATH: process.env.PATH,
            TRMNL_MODE: 'only',
            TRMNL_BASE_URL: `http://127.0.0.1:${byos.address().port}`,
            TRMNL_DEVICE_MAC: 'AA',
            TRMNL_API_KEY: 'test',
            DEFAULT_LAYOUT: 'trmnl',
            PYTHON_BIN: '/nonexistent'
        }
    });
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    child.on('exit', () => { exited = true; });

    const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no port after ${PORT_WAIT_MS}ms`)), PORT_WAIT_MS);
        const poll = setInterval(() => {
            const match = output.match(/TEST_PORT=(\d+)/);
            if (match || exited) {
                clearInterval(poll);
                clearTimeout(timer);
                if (match) resolve(Number(match[1]));
                else reject(new Error('server exited before it was listening'));
            }
        }, 50);
    });

    console.log('Boot smoke test');

    await step('/health', async () => {
        const health = await get(port, '/health');
        check(health.status === 200, '/health answers 200', `got ${health.status}`);
        const json = JSON.parse(health.body.toString());
        check(json.status === 'healthy', '/health status is healthy', String(json.status));
        check(json.trmnl && json.trmnl.mode === 'only', '/health trmnl.mode is only', JSON.stringify(json.trmnl));
    });

    await step('/dashboard', async () => {
        const dashboard = await get(port, '/dashboard');
        check(dashboard.status === 200, '/dashboard answers 200', `got ${dashboard.status}`);
        check(String(dashboard.headers['content-type']).startsWith('image/png'),
            '/dashboard is image/png', String(dashboard.headers['content-type']));
        check(dashboard.body.subarray(0, 8).equals(PNG_MAGIC), '/dashboard body starts with the PNG signature');
        check(await logHas(/layout: trmnl/), 'server rendered the trmnl layout');
        check(await logHas(/layout: trmnl/) && !/falling back/.test(output), 'server did not fall back to the default layout');
    });

    await step('/health afterwards', async () => {
        const json = JSON.parse((await get(port, '/health')).body.toString());
        check(json.trmnl && json.trmnl.lastScreenFetchedAt != null,
            '/health afterwards: trmnl.lastScreenFetchedAt is set', JSON.stringify(json.trmnl));
    });

    await step('/api', async () => {
        const api = await get(port, '/api');
        check(api.status === 200, '/api answers 200', `got ${api.status}`);
    });
}

const overall = setTimeout(() => {
    console.error(`✗ boot test took longer than ${TEST_MS}ms`);
    showServerOutput();
    cleanup();
    process.exit(1);
}, TEST_MS);

run()
    .catch(error => check(false, `start the server and wait for its port: ${error.message}`))
    .then(() => {
        clearTimeout(overall);
        if (testsFailed > 0) showServerOutput();
        cleanup();
        console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
        process.exit(testsFailed > 0 ? 1 : 0);
    })
    .catch(error => {
        console.error(error);
        process.exit(1);
    });
