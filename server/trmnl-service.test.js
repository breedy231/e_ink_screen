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
