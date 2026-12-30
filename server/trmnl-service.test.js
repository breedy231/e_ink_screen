#!/usr/bin/env node

/**
 * Tests for TrmnlService
 * Run with: node server/trmnl-service.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const TrmnlService = require('./trmnl-service');
const { generateDashboard, createServices } = require('./generate');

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

/**
 * Render TrmnlComponent against a stub 2D context and report where it put the
 * image. Only the calls the component actually makes are implemented; anything
 * new it starts calling will throw loudly rather than silently pass.
 */
async function recordTrmnlPlacement(rotation, imagePath) {
    const { COMPONENT_REGISTRY } = require('./dashboard-engine');
    const component = new COMPONENT_REGISTRY.trmnl({
        rotation,
        padding: 0,
        trmnlData: { imagePath }
    });

    const placement = { rotated: null, texts: [] };
    const ctx = {
        save() {}, restore() {}, beginPath() {}, closePath() {}, fill() {}, stroke() {},
        moveTo() {}, lineTo() {}, arcTo() {}, fillRect() {}, strokeRect() {},
        fillText(text) { placement.texts.push(text); },
        translate() {},
        rotate(angle) { placement.rotated = angle; },
        drawImage(_image, _x, _y, width, height) {
            placement.drawWidth = width;
            placement.drawHeight = height;
        }
    };

    await component.render(ctx, { x: 0, y: 0, width: 600, height: 800 });
    return placement;
}

// Every cache folder this file uses is a fresh private temp dir, so two runs
// at once (a reviewer and the night shift, CI on one checkout) can never delete
// each other's seeded files, and nothing is written under the real cache/.
const tempDirs = [];
function freshCacheDir(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `trmnl-test-${name}-`));
    tempDirs.push(dir);
    return dir;
}

async function runTests() {
    console.log('\n🧪 Running TrmnlService Tests\n');
    console.log('═══════════════════════════════════════════\n');

    // Test 1: Mock mode returns a placeholder screen, no network
    console.log('Test 1: Mock Mode');
    const mockService = new TrmnlService({ mockData: true, cacheDir: freshCacheDir('mock') });
    const mockScreen = await mockService.getFormattedTrmnl();
    assert(mockScreen !== null, 'Mock mode returns a screen');
    assert(mockScreen.source === 'mock', 'Mock screen source is "mock"');
    assert(fs.existsSync(mockScreen.imagePath), 'Mock screen PNG exists on disk');
    assert(mockScreen.width === 800 && mockScreen.height === 480, 'Mock screen is 800x480');
    console.log();

    // Test 2: Unconfigured (no baseUrl/mac/key) returns null, not fake data
    console.log('Test 2: Unconfigured');
    const unconfiguredService = new TrmnlService({ cacheDir: freshCacheDir('unconfigured') });
    assert(unconfiguredService.isConfigured() === false, 'isConfigured() is false with no baseUrl/mac/key');
    const unconfiguredResult = await unconfiguredService.getFormattedTrmnl();
    assert(unconfiguredResult === null, 'Unconfigured service returns null (caller falls back to default layout)');
    console.log();

    // Test 3: Unreachable base URL with a seeded cache falls back to expired-cache
    console.log('Test 3: Unreachable BYOS With Seeded Cache');
    const cacheDir = freshCacheDir('expired');
    fs.mkdirSync(cacheDir, { recursive: true });
    const staleScreenPath = path.join(cacheDir, 'screen.png');
    fs.writeFileSync(staleScreenPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    fs.writeFileSync(path.join(cacheDir, 'screen.meta.json'), JSON.stringify({ fetchedAt: Date.now() - 999999 }));
    const staleTime = new Date(Date.now() - 999999);
    fs.utimesSync(staleScreenPath, staleTime, staleTime); // backdate mtime so isCacheValid() sees it as expired

    const downService = new TrmnlService({
        baseUrl: 'http://127.0.0.1:1', // nothing listens here
        deviceMac: 'AA:BB:CC:DD:EE:FF',
        apiKey: 'test-key',
        cacheDir,
        cacheTimeout: 60000, // 1 min — the backdated mtime above already exceeds this
        requestTimeout: 500
    });
    const expiredResult = await downService.getFormattedTrmnl();
    assert(expiredResult !== null, 'Down BYOS with a seeded cache still returns a screen');
    assert(expiredResult.source === 'expired-cache', `Falls back to expired-cache (got: ${expiredResult && expiredResult.source})`);
    console.log();

    // Test 3b: slow BYOS render. The request gives up and serves the old
    // screen, but the fetch keeps going and lands in the cache — a slow
    // mashup render is not an outage.
    console.log('Test 3b: Slow BYOS Render Completes In Background');
    const http = require('http');
    const { createCanvas: mkCanvas } = require('canvas');
    const slowPng = mkCanvas(10, 10).toBuffer('image/png');
    let displayHits = 0;
    // The fake BYOS holds its /api/display answer until the test releases it,
    // so "the render is slower than requestTimeout" is a fact, not a race
    // between two timers.
    let releaseRender;
    const renderReleased = new Promise((resolve) => { releaseRender = resolve; });
    const slowServer = http.createServer((req, res) => {
        if (req.url === '/api/display') {
            displayHits++;
            renderReleased.then(() => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ image_url: '/screen.png', refresh_rate: 900 }));
            });
        } else {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(slowPng);
        }
    });
    await new Promise(resolve => slowServer.listen(0, '127.0.0.1', resolve));
    const slowDir = freshCacheDir('slow');
    fs.mkdirSync(slowDir, { recursive: true });
    const oldShot = path.join(slowDir, 'screen.png');
    fs.writeFileSync(oldShot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const oldFetchedAt = Date.now() - 999999;
    fs.writeFileSync(path.join(slowDir, 'screen.meta.json'), JSON.stringify({ fetchedAt: oldFetchedAt }));
    fs.utimesSync(oldShot, new Date(oldFetchedAt), new Date(oldFetchedAt));

    const slowService = new TrmnlService({
        baseUrl: `http://127.0.0.1:${slowServer.address().port}`,
        deviceMac: 'AA:BB:CC:DD:EE:FF',
        apiKey: 'test-key',
        cacheDir: slowDir,
        cacheTimeout: 60000,
        // The render is held until released, so this only has to be shorter than
        // "forever". Generous because downloadImage reuses it as its socket idle
        // timeout (see NIGHT_TODOS), and a loaded machine must not trip it.
        requestTimeout: 400,
        renderTimeout: 5000
    });
    const first = await slowService.getFormattedTrmnl();
    assert(first.source === 'expired-cache', `Slow render serves the previous screen (got: ${first.source})`);
    const second = await slowService.getFormattedTrmnl();
    assert(second.source === 'expired-cache' && displayHits === 1, `Second call during the render doesn't re-hit BYOS (hits: ${displayHits})`);
    // Let the render finish, then wait for the service's own background fetch to
    // land (a generous cap, not a fixed sleep), instead of guessing how long it takes.
    const background = slowService._inflight;
    assert(background, 'The render is still in flight after the previous screen was served');
    releaseRender();
    let capTimer;
    const cap = new Promise((_, reject) => { capTimer = setTimeout(() => reject(new Error('background fetch did not land within 15s')), 15000); });
    try {
        await Promise.race([background, cap]);
    } finally {
        clearTimeout(capTimer);
    }
    const third = await slowService.getFormattedTrmnl();
    assert(third.source === 'cache', `Background fetch landed in the cache (got: ${third.source})`);
    assert(third.fetchedAt > oldFetchedAt, 'fetchedAt advanced, so the staleness alert stays quiet');
    assert(displayHits === 1, `Exactly one BYOS request (got ${displayHits})`);
    slowServer.close();
    console.log();

    // Test 4: Non-PNG bytes (e.g. BMP) are rejected as a fetch failure, not a crash
    console.log('Test 4: Garbage/Non-PNG Bytes Rejected');
    const rejectDir = freshCacheDir('reject');
    const rejectService = new TrmnlService({
        baseUrl: 'http://127.0.0.1:1',
        deviceMac: 'AA:BB:CC:DD:EE:FF',
        apiKey: 'test-key',
        cacheDir: rejectDir
    });
    let threw = false;
    try {
        // downloadImage() rejects non-PNG content directly
        await rejectService.downloadImage('data:not-a-real-url');
    } catch (error) {
        threw = true;
    }
    assert(threw, 'downloadImage() rejects when given an unreachable/invalid URL rather than writing garbage');
    assert(!fs.existsSync(rejectService.getScreenPath()), 'No screen.png written on failure');
    console.log();

    // Test 5: Full pipeline — generateDashboard('trmnl', {mockData:true}) produces a 600x800 canvas
    console.log('Test 5: Full Dashboard Pipeline (mock)');
    const pipelineRoot = path.join(freshCacheDir('pipeline'), 'cache');
    const { canvas } = await generateDashboard('trmnl', {
        mockData: true,
        services: createServices({ mockData: true, cacheRoot: pipelineRoot })
    });
    assert(canvas.width === 600 && canvas.height === 800, `Canvas is 600x800 (got ${canvas.width}x${canvas.height})`);
    console.log();

    // Test 6: TrmnlComponent placement geometry. Asserted against a recording
    // stub rather than real pixels so it still means something on this dev
    // Mac, where node-canvas renders everything solid black.
    console.log('Test 6: TrmnlComponent Rotation Geometry');
    const placements = {};
    for (const rotation of ['cw', 'ccw', 'none']) {
        placements[rotation] = await recordTrmnlPlacement(rotation, mockScreen.imagePath);
    }

    // Rotated: the 800-wide source is scaled to the canvas's 800px height, so
    // it fills the screen. Unrotated: scaled to the canvas's 600px width.
    assert(
        Math.round(placements.cw.drawWidth) === 800 && Math.round(placements.cw.drawHeight) === 480,
        `cw fills the canvas (800x480 drawn, got ${Math.round(placements.cw.drawWidth)}x${Math.round(placements.cw.drawHeight)})`
    );
    assert(placements.cw.rotated === Math.PI / 2, 'cw rotates +90 degrees');
    assert(placements.ccw.rotated === -Math.PI / 2, 'ccw rotates -90 degrees');
    assert(placements.none.rotated === null, 'none does not rotate at all');
    assert(
        Math.round(placements.none.drawWidth) === 600 && Math.round(placements.none.drawHeight) === 360,
        `none letterboxes upright to 600x360 (got ${Math.round(placements.none.drawWidth)}x${Math.round(placements.none.drawHeight)})`
    );
    console.log();

    // Test 7: clock strip on BYOS's pre-rotated portrait output. The screen
    // shrinks into the columns left of the strip instead of being covered.
    console.log('Test 7: Clock Strip');
    const { createCanvas } = require('canvas');
    const portraitPath = path.join(freshCacheDir('mock'), 'portrait.png');
    fs.mkdirSync(path.dirname(portraitPath), { recursive: true });
    fs.writeFileSync(portraitPath, createCanvas(600, 800).toBuffer('image/png'));
    const strip = require('./config').TRMNL_CLOCK_STRIP_PX;
    const withStrip = await recordTrmnlPlacement('none', portraitPath);
    assert(strip > 0, `strip enabled by default (${strip}px)`);
    assert(
        Math.round(withStrip.drawWidth) === 600 - strip,
        `portrait screen shrinks to ${600 - strip}px wide beside the strip (got ${Math.round(withStrip.drawWidth)})`
    );
    assert(withStrip.rotated === Math.PI / 2, 'strip text is rotated cw to match the content');
    assert(
        withStrip.texts.some(t => /o\u2019clock|quarter|half|noon|midnight/.test(t)),
        `strip draws the word clock (got ${JSON.stringify(withStrip.texts)})`
    );
    assert(placements.none.texts.length === 0, 'no strip on landscape (non-pre-rotated) screens');
    console.log();

    // Test 8: the image download has its own timeout, separate from requestTimeout
    console.log('Test 8: downloadImage uses imageTimeout, not requestTimeout');
    {
        const http = require('http');
        const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a fake png')]);
        const timers = new Set();
        const server = http.createServer((req, res) => {
            const url = new URL(req.url, 'http://127.0.0.1');
            const wait = Number(url.searchParams.get('wait') || 0);
            const respond = () => {
                if (url.pathname === '/500') { res.statusCode = 500; res.end('boom'); return; }
                res.statusCode = 200;
                res.end(url.pathname === '/bmp' ? Buffer.from('BM not a png at all') : PNG_BYTES);
            };
            const timer = setTimeout(() => { timers.delete(timer); respond(); }, wait);
            timers.add(timer);
            res.on('close', () => { clearTimeout(timer); timers.delete(timer); });
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        const make = (name, extra = {}) => new TrmnlService({
            baseUrl: base, deviceMac: 'AA:BB:CC:DD:EE:FF', apiKey: 'test-key', cacheDir: freshCacheDir(name), ...extra
        });
        try {
            const defaults = make('defaults');
            assert(defaults.imageTimeout === 15000, 'imageTimeout defaults to 15000');
            assert(defaults.requestTimeout === 15000, 'requestTimeout is still 15000');
            assert(make('custom', { imageTimeout: 2500, requestTimeout: 100 }).imageTimeout === 2500, 'imageTimeout option is honoured');

            const slowOk = make('image-ok', { requestTimeout: 100 });
            let saved = null;
            let error = null;
            try { saved = await slowOk.downloadImage('/png?wait=300'); } catch (e) { error = e; }
            assert(error === null, `a 300ms image download succeeds with requestTimeout 100 (${error && error.message})`);
            assert(saved !== null && fs.existsSync(saved), 'and the screen is written');

            const tight = make('image-tight', { imageTimeout: 100 });
            error = null;
            try { await tight.downloadImage('/png?wait=400'); } catch (e) { error = e; }
            assert(error !== null, 'a 400ms image download rejects with imageTimeout 100');
            assert(error !== null && error.message.includes('100ms'), `the message names the image timeout (${error && error.message})`);
            assert(!fs.existsSync(tight.getScreenPath()), 'nothing is written on a timeout');

            error = null;
            try { await make('image-500').downloadImage('/500'); } catch (e) { error = e; }
            assert(error !== null && error.message.includes('HTTP 500'), `HTTP 500 is still rejected (${error && error.message})`);
            error = null;
            try { await make('image-bmp').downloadImage('/bmp'); } catch (e) { error = e; }
            assert(error !== null && error.message.includes('not PNG'), `non-PNG bytes are still rejected (${error && error.message})`);
        } finally {
            for (const timer of timers) clearTimeout(timer);
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        }
    }
    console.log();

    // Test 9: a connection cut in the middle of a reply must not freeze the
    // service. Before http-get.js, the promise never settled, _inflight was
    // never cleared and the wall kept the old screen until a restart.
    console.log('Test 9: Reply Cut In The Middle Does Not Freeze The Service');
    {
        const http = require('http');
        const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a fake png')]);
        const mode = { display: 'ok', image: 'ok' };
        const sockets = new Set();
        const server = http.createServer((req, res) => {
            if (req.url === '/api/display') {
                if (mode.display === 'cut') {
                    res.writeHead(200, { 'Content-Length': '1000' });
                    res.write('{"image');
                    setTimeout(() => res.socket.destroy(), 20);
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ image_url: '/screen.png', refresh_rate: 900 }));
                return;
            }
            if (mode.image === 'cut') {
                res.writeHead(200, { 'Content-Length': '1000' });
                res.write(PNG.subarray(0, 8));
                setTimeout(() => res.socket.destroy(), 20);
                return;
            }
            res.writeHead(200);
            res.end(PNG);
        });
        server.on('connection', (socket) => {
            sockets.add(socket);
            socket.on('close', () => sockets.delete(socket));
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const withCap = async (promise) => {
            let timer;
            const cap = new Promise((resolve) => { timer = setTimeout(() => resolve({ hung: true }), 5000); });
            const result = await Promise.race([promise.then((value) => ({ value }), (error) => ({ error })), cap]);
            clearTimeout(timer);
            return result;
        };
        const until = async (condition) => {
            for (let i = 0; i < 100 && !condition(); i++) await sleep(20);
        };

        const oldBytes = Buffer.concat([PNG, Buffer.from('OLD')]);
        const seed = (name) => {
            const dir = freshCacheDir(name);
            const screen = path.join(dir, 'screen.png');
            fs.writeFileSync(screen, oldBytes);
            fs.writeFileSync(path.join(dir, 'screen.meta.json'), JSON.stringify({ fetchedAt: 1 }));
            const old = new Date(Date.now() - 999999);
            fs.utimesSync(screen, old, old);
            return { dir, screen };
        };
        const make = (dir) => new TrmnlService({
            baseUrl: base, deviceMac: 'AA:BB:CC:DD:EE:FF', apiKey: 'test-key', cacheDir: dir,
            cacheTimeout: 60000, requestTimeout: 500, renderTimeout: 600, imageTimeout: 300
        });

        try {
            for (const stage of ['image', 'display']) {
                mode.display = stage === 'display' ? 'cut' : 'ok';
                mode.image = stage === 'image' ? 'cut' : 'ok';
                const { dir, screen } = seed(`cut-${stage}`);
                const service = make(dir);

                const first = await withCap(service.getFormattedTrmnl());
                assert(first.value && first.value.source === 'expired-cache', `cut ${stage} reply: serves expired-cache (${first.value && first.value.source})`);
                await until(() => service._inflight === null);
                assert(service._inflight === null, `cut ${stage} reply: _inflight is cleared`);
                assert(service._lastFailureAt > 0, `cut ${stage} reply: failure is memoed`);
                assert(fs.readFileSync(screen).equals(oldBytes), `cut ${stage} reply: the old screen file is unchanged`);

                mode.display = 'ok';
                mode.image = 'ok';
                service._lastFailureAt = 0;
                const healed = await withCap(service.getFormattedTrmnl());
                assert(healed.value && healed.value.source === 'api', `cut ${stage} reply: next call fetches again (${healed.value && healed.value.source})`);

                mode.display = stage === 'display' ? 'cut' : 'ok';
                mode.image = stage === 'image' ? 'cut' : 'ok';
                const advance = await withCap(make(seed(`advance-${stage}`).dir).forceAdvance());
                assert(advance.error && !advance.hung, `cut ${stage} reply: forceAdvance rejects (${advance.error && advance.error.message})`);
            }
        } finally {
            for (const socket of sockets) socket.destroy();
            await new Promise((resolve) => server.close(resolve));
        }
    }
    console.log();

    // Test 10: /next (forceAdvance) and a Kindle poll must not move the BYOS
    // playlist twice. Every /api/display call advances the playlist, so the
    // count of those calls is the behavior. Fetch and download are stubbed;
    // each stubbed /api/display call waits on a gate the test opens.
    console.log('Test 10: forceAdvance And Polls Share One BYOS Fetch');
    {
        const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake')]);
        const tick = () => new Promise((resolve) => setImmediate(resolve));
        const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

        // calls: every stubbed /api/display call; gates: one open() per call, in order.
        const makeStub = (name, { withCache }) => {
            const dir = freshCacheDir(name);
            const screen = path.join(dir, 'screen.png');
            if (withCache) {
                fs.writeFileSync(screen, PNG);
                fs.writeFileSync(path.join(dir, 'screen.meta.json'), JSON.stringify({ fetchedAt: 1 }));
                const old = new Date(Date.now() - 999999);
                fs.utimesSync(screen, old, old);
            }
            const service = new TrmnlService({
                baseUrl: 'http://127.0.0.1:1', deviceMac: 'AA:BB:CC:DD:EE:FF', apiKey: 'test-key',
                cacheDir: dir, cacheTimeout: 60000, requestTimeout: 2000, renderTimeout: 5000
            });
            const stub = { calls: 0, running: 0, maxRunning: 0, downloads: 0, gates: [], failNext: false };
            service.fetchDisplayJson = () => {
                stub.calls++;
                stub.running++;
                stub.maxRunning = Math.max(stub.maxRunning, stub.running);
                const fail = stub.failNext;
                stub.failNext = false;
                return new Promise((resolve, reject) => {
                    stub.gates.push(() => {
                        stub.running--;
                        if (fail) reject(new Error('BYOS down'));
                        else resolve({ image_url: '/screen.png', refresh_rate: 900 });
                    });
                });
            };
            service.downloadImage = async () => {
                stub.downloads++;
                service.ensureCacheDir();
                fs.writeFileSync(screen, PNG);
                return screen;
            };
            return { service, stub, screen };
        };
        const settled = (promise) => {
            const state = { done: false };
            state.promise = promise.then((value) => { state.done = true; state.value = value; return value; },
                (error) => { state.done = true; state.error = error; });
            return state;
        };
        const quiet = (fn) => {
            const original = console.warn;
            console.warn = () => {};
            return fn().finally(() => { console.warn = original; });
        };

        await quiet(async () => {
            // a) advance, poll with an old cache, advance, all together: 1 call
            {
                const { service, stub } = makeStub('adv-a', { withCache: true });
                const first = settled(service.forceAdvance());
                assert(service._inflight !== null, 'a: forceAdvance registers _inflight before its first await');
                const poll = settled(service.getFormattedTrmnl());
                const second = settled(service.forceAdvance());
                await settle();
                assert(stub.calls === 1, `a: one /api/display call for advance + poll + advance (got ${stub.calls})`);
                assert(poll.done && poll.value.source === 'expired-cache', `a: the poll is served the old screen at once (${poll.value && poll.value.source})`);
                stub.gates[0]();
                await Promise.all([first.promise, second.promise]);
                assert(first.value && first.value.source === 'api' && second.value && second.value.source === 'api', 'a: both advances resolve with the new screen');
                assert(stub.calls === 1 && stub.downloads === 1, `a: still one fetch and one download (calls ${stub.calls}, downloads ${stub.downloads})`);
                await settle();
                assert(service._inflight === null && service._advancing == null, 'a: nothing left running');
            }

            // b) a poll's fetch is running, then two advances: 2 calls, one after the other
            {
                const { service, stub } = makeStub('adv-b', { withCache: true });
                const poll = settled(service.getFormattedTrmnl());
                await settle();
                assert(stub.calls === 1 && service._inflight !== null, `b: the poll started a fetch (calls ${stub.calls})`);
                const first = settled(service.forceAdvance());
                const second = settled(service.forceAdvance());
                await settle();
                assert(stub.calls === 1, `b: advances wait for the poll's fetch (calls ${stub.calls})`);
                stub.gates[0](); // the poll's fetch lands
                await poll.promise;
                await settle();
                assert(stub.calls === 2, `b: then exactly one advance fetch for both advances (calls ${stub.calls})`);
                assert(!first.done && !second.done, 'b: the advances are still waiting on their own fetch');
                stub.gates[1]();
                await Promise.all([first.promise, second.promise]);
                assert(first.value && second.value, 'b: both advances resolve');
                assert(stub.calls === 2 && stub.maxRunning === 1, `b: 2 calls, never two at once (calls ${stub.calls}, max ${stub.maxRunning})`);
                await settle();
                assert(service._inflight === null && service._advancing == null, 'b: nothing left running');
            }

            // b2) a poll right as the fetch an advance waits on ends: no overlap.
            // (The poll reuses the ending fetch's entry, so this guards the invariant,
            // not the loop in forceAdvance by itself.)
            {
                const { service, stub } = makeStub('adv-b2', { withCache: true });
                const poll1 = settled(service.getFormattedTrmnl());
                await settle();
                const advance = settled(service.forceAdvance());
                await settle();
                stub.gates[0]();
                const poll2 = settled(service.getFormattedTrmnl());
                await Promise.all([poll1.promise, poll2.promise]);
                for (let i = 0; i < 10 && !advance.done; i++) {
                    stub.gates.splice(0).forEach((open) => open());
                    await settle();
                }
                assert(advance.value && advance.value.source === 'api', 'b2: the advance resolves');
                assert(stub.maxRunning === 1, `b2: never two /api/display calls at once (max ${stub.maxRunning})`);
                await settle();
                assert(service._inflight === null && service._advancing == null, 'b2: nothing left running');
            }

            // c) an advance fails, then another: 2 calls, the first rejects
            {
                const { service, stub } = makeStub('adv-c', { withCache: true });
                stub.failNext = true;
                const first = settled(service.forceAdvance());
                await settle();
                stub.gates[0]();
                await first.promise;
                assert(first.error && first.error.message === 'BYOS down', `c: the first advance rejects (${first.error && first.error.message})`);
                assert(service._lastFailureAt > 0, 'c: the failure is memoed, so polls serve the old screen for a while');
                assert(service._inflight === null && service._advancing == null, 'c: nothing left running after the failure');
                const second = settled(service.forceAdvance());
                await settle();
                assert(stub.calls === 2, `c: the second advance makes its own call despite the memo (calls ${stub.calls})`);
                stub.gates[1]();
                await second.promise;
                assert(second.value && second.value.source === 'api', 'c: the second advance succeeds');
                assert(service._lastFailureAt === 0, 'c: success clears the failure memo');
                assert(service._inflight === null && service._advancing == null, 'c: nothing left running');
            }

            // d) a poll during an advance with no cache file: 1 call, the poll gets the screen
            {
                const { service, stub } = makeStub('adv-d', { withCache: false });
                const advance = settled(service.forceAdvance());
                const poll = settled(service.getFormattedTrmnl());
                await settle();
                assert(stub.calls === 1, `d: one /api/display call (got ${stub.calls})`);
                assert(!poll.done, 'd: the poll waits for the screen, there is no old one to serve');
                stub.gates[0]();
                await Promise.all([advance.promise, poll.promise]);
                assert(poll.value && poll.value.source === 'api', `d: the poll gets the new screen (${poll.value && poll.value.source})`);
                assert(advance.value && advance.value.source === 'api', 'd: the advance resolves');
                assert(stub.calls === 1 && stub.downloads === 1, `d: one fetch, one download (calls ${stub.calls}, downloads ${stub.downloads})`);
                await settle();
                assert(service._inflight === null && service._advancing == null, 'd: nothing left running');
            }

            // e) unconfigured and mock still reject, and leave nothing behind
            {
                const unconfigured = new TrmnlService({ cacheDir: freshCacheDir('adv-e1') });
                let error = null;
                try { await unconfigured.forceAdvance(); } catch (e) { error = e; }
                assert(error && error.message === 'TRMNL is not configured', 'e: unconfigured forceAdvance rejects');
                assert(unconfigured._advancing == null, 'e: nothing left running');
                const mock = new TrmnlService({ mockData: true, cacheDir: freshCacheDir('adv-e2') });
                error = null;
                try { await mock.forceAdvance(); } catch (e) { error = e; }
                assert(error && error.message === 'TRMNL is not configured', 'e: mock forceAdvance rejects');
            }

            // f) an older fetch's cleanup must not clear a newer fetch's _inflight
            {
                const { service, stub } = makeStub('adv-f', { withCache: true });
                const older = service.startFetch();
                const olderHandled = settled(older);
                const newer = service.startFetch(); // forced overlap: what the cleanup guard protects against
                const newerHandled = settled(newer);
                assert(service._inflight === newer, 'f: _inflight holds the newer fetch');
                stub.gates[0]();
                await olderHandled.promise;
                await settle();
                assert(service._inflight === newer, 'f: the older fetch finishing leaves the newer one registered');
                stub.gates[1]();
                await newerHandled.promise;
                await settle();
                assert(service._inflight === null, 'f: the newer fetch clears its own entry');
            }
        });
    }
    console.log();

    // Summary
    console.log('═══════════════════════════════════════════\n');
    console.log(`Tests passed: ${testsPassed}`);
    console.log(`Tests failed: ${testsFailed}`);
    console.log(`Total: ${testsPassed + testsFailed}\n`);

    if (testsFailed === 0) {
        console.log('✅ All tests passed!\n');
    } else {
        console.error('❌ Some tests failed!\n');
        process.exitCode = 1; // the temp dirs are removed in the .finally below
    }
}

runTests().catch(error => {
    console.error('Test suite error:', error);
    process.exitCode = 1;
}).finally(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
    process.exit(process.exitCode || 0);
});
