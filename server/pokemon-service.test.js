#!/usr/bin/env node

/**
 * Tests for PokemonService and PokemonSelector
 * Run with: node server/pokemon-service.test.js
 */

const PokemonService = require('./pokemon-service');
const PokemonSelector = require('./pokemon-selector');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

/**
 * The UTC instant at which Chicago's wall clock reads y-m-d h:min (m is
 * 0-based). Independent of the machine's zone, so CI (UTC) and a Mac in
 * Chicago build the same instants.
 */
function chicago(y, m, d, h = 0, min = 0) {
    const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago', hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'
    });
    const wall = (t) => {
        const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
        return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    };
    const target = Date.UTC(y, m, d, h, min);
    let t = target;
    for (let i = 0; i < 3; i++) t += target - wall(t);
    return new Date(t);
}

// A tiny complete PNG: signature, filler, then an IEND chunk (no canvas needed).
const PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('not a real image body'),
    Buffer.from([0, 0, 0, 0]), Buffer.from('IEND'), Buffer.from([0xae, 0x42, 0x60, 0x82])
]);

/**
 * Loopback sprite server on 127.0.0.1:<random port>. `mode` picks the reply:
 * 'png' (complete), 'cut' (3 bytes, then the socket is destroyed), 'html'.
 * `requests` lists every request path.
 */
async function startSpriteServer() {
    const state = { mode: 'png', requests: [] };
    const sockets = new Set();
    const server = http.createServer((req, res) => {
        state.requests.push(req.url);
        if (state.mode === 'cut') {
            res.writeHead(200, { 'Content-Length': String(PNG.length) });
            res.write(PNG.subarray(0, 3));
            setTimeout(() => res.socket.destroy(), 30);
        } else if (state.mode === 'html') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html>Rate limited, try later</html>');
        } else {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(PNG);
        }
    });
    server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        state,
        close: async () => {
            for (const socket of sockets) socket.destroy();
            await new Promise((resolve) => server.close(resolve));
        }
    };
}

// Test utilities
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

function assertEquals(actual, expected, message) {
    assert(actual === expected, `${message} (expected: ${expected}, got: ${actual})`);
}

// Test suite
async function runTests() {
    console.log('\n🧪 Running PokemonService Tests\n');
    console.log('═══════════════════════════════════════════\n');

    // Test 1: Mock data returns expected format
    console.log('Test 1: Mock Data Format');
    const mockService = new PokemonService({ mockData: true });
    const mockData = mockService.getMockPokemonData();
    assert(mockData.id !== undefined, 'Mock data has id');
    assert(mockData.name !== undefined, 'Mock data has name');
    assert(mockData.source === 'mock', 'Mock data has correct source');
    assert(Array.isArray(mockData.types), 'Mock data has types array');
    console.log();

    // Test 2: Sprite paths are correct
    console.log('Test 2: Sprite Path Generation');
    const testCacheDir = path.join(__dirname, '..', 'cache', 'pokemon');
    const testService = new PokemonService({ cacheDir: testCacheDir });
    const paths = testService.getSpritePaths(25);
    assert(paths.raw.includes('pokemon_25_raw.png'), 'Raw sprite path includes Pokemon ID');
    assert(paths.optimized.includes('pokemon_25_eink.png'), 'Optimized sprite path includes Pokemon ID');
    console.log();

    // Test 3: Pokemon name lookup from database
    console.log('Test 3: Pokemon Name Lookup');
    const service = new PokemonService({ mockData: false, timezone: 'America/Chicago' });
    const name = service.getPokemonName(25);
    assert(name === 'Pikachu' || name.includes('#25'), `Pokemon #25 name lookup works: ${name}`);
    console.log();

    // Test 4: Formatted output structure includes name in displayName
    console.log('Test 4: Dashboard Format');
    const mockPokemon = { id: 25, name: 'Pikachu', types: ['electric'], reason: 'weather', spritePath: '/path/to/sprite.png', source: 'cache' };
    const formatted = service.formatPokemonForDashboard(mockPokemon);
    assertEquals(formatted.id, 25, 'Formatted data has id');
    assertEquals(formatted.name, 'Pikachu', 'Formatted data has name');
    assertEquals(formatted.displayName, '#25 Pikachu', 'Formatted data has displayName with number and name');
    assert(formatted.hasSprite === true, 'Formatted data indicates sprite availability');
    assert(formatted.reason === 'weather', 'Formatted data includes selection reason');
    assert(Array.isArray(formatted.types), 'Formatted data includes types');
    console.log();

    // Test 5: Error handling for missing sprite
    console.log('Test 5: Error Handling');
    const errorPokemon = { id: 1, name: 'Bulbasaur', types: ['grass', 'poison'], reason: 'fallback', spritePath: null, source: 'error', error: 'Network failure' };
    const formattedError = service.formatPokemonForDashboard(errorPokemon);
    assert(formattedError.hasSprite === false, 'Error state correctly indicates no sprite');
    console.log();

    // Test 6: Cache directory is created on first write, not on construction
    console.log('Test 6: Cache Directory Initialization');
    const tempCacheDir = path.join(require('os').tmpdir(), `pokemon_test_temp_${process.pid}`);
    if (fs.existsSync(tempCacheDir)) {
        fs.rmSync(tempCacheDir, { recursive: true });
    }
    const spriteServer = await startSpriteServer();
    const lazyService = new PokemonService({ cacheDir: tempCacheDir, spriteBaseUrl: spriteServer.url });
    assert(!fs.existsSync(tempCacheDir), 'Constructing the service creates no directory');
    assertEquals(await lazyService.cleanOldSprites(), 0, 'cleanOldSprites on a missing directory returns 0');
    assert(!fs.existsSync(tempCacheDir), 'Reading does not create the directory either');

    // The download is written after the fetch, so the folder must appear with
    // the file on the first download (loopback server, no network).
    try {
        const spritePath = await lazyService.downloadSprite(25);
        assert(fs.existsSync(tempCacheDir), 'First sprite download creates the directory');
        assert(fs.existsSync(spritePath), 'and writes the sprite into it');
    } finally {
        await spriteServer.close();
    }
    fs.rmSync(tempCacheDir, { recursive: true });
    console.log();

    // Test 7: PokemonSelector - Weather type mapping
    console.log('Test 7: Weather Type Mapping');
    const selector = new PokemonSelector({ timezone: 'America/Chicago' });
    const rainyWeather = { current: { icon: 'rain', temperature: '55°F' } };
    const weatherTypes = selector.getWeatherTypes(rainyWeather);
    assert(weatherTypes.includes('water'), 'Rain maps to water type');
    assert(weatherTypes.includes('electric'), 'Rain maps to electric type');

    const snowyWeather = { current: { icon: 'snow', temperature: '25°F' } };
    const snowTypes = selector.getWeatherTypes(snowyWeather);
    assert(snowTypes.includes('ice'), 'Snow maps to ice type');
    console.log();

    // Test 8: PokemonSelector - Holiday detection
    console.log('Test 8: Holiday Detection');
    // Use noon times to avoid timezone issues
    const halloween = selector.getHolidayContext(new Date('2025-10-31T17:00:00Z'));
    assert(halloween !== null, 'October 31 is detected as a holiday');
    assert(halloween.name === 'Halloween', `Holiday name is Halloween: ${halloween.name}`);
    assert(halloween.types.includes('ghost'), 'Halloween includes ghost type');

    const christmas = selector.getHolidayContext(new Date('2025-12-25T17:00:00Z'));
    assert(christmas !== null, 'December 25 is detected as a holiday');
    assert(christmas.name === 'Christmas', `Holiday name is Christmas: ${christmas.name}`);
    console.log();

    // Test 9: PokemonSelector - Calendar context
    console.log('Test 9: Calendar Event Matching');
    const calendarData = {
        today: [
            { name: 'Birthday party for Alex', allDay: false },
            { name: 'Gym session', allDay: false }
        ],
        tomorrow: []
    };
    const calCtx = selector.getCalendarContext(calendarData);
    assert(calCtx.types.has('fairy'), 'Birthday maps to fairy type');
    assert(calCtx.types.has('fighting'), 'Gym maps to fighting type');
    console.log();

    // Test 10: PokemonSelector - No-repeat with temp history
    console.log('Test 10: No-Repeat Selection');
    const tempHistoryFile = path.join(__dirname, '..', 'cache', 'pokemon-history-test.json');
    if (fs.existsSync(tempHistoryFile)) fs.unlinkSync(tempHistoryFile);

    const testSelector = new PokemonSelector({ historyFile: tempHistoryFile });
    if (testSelector.getTotalCount() > 0) {
        const result1 = testSelector.selectPokemon({ date: new Date('2025-06-01') });
        // Force a new day by clearing lastDate
        const hist = JSON.parse(fs.readFileSync(tempHistoryFile, 'utf8'));
        hist.lastDate = null;
        fs.writeFileSync(tempHistoryFile, JSON.stringify(hist));

        const result2 = testSelector.selectPokemon({ date: new Date('2025-06-02') });
        assert(result1.id !== result2.id, `Two different days select different Pokemon (${result1.id} vs ${result2.id})`);

        // Check history was updated
        const histAfter = JSON.parse(fs.readFileSync(tempHistoryFile, 'utf8'));
        assert(histAfter.shown.length === 2, `History shows 2 Pokemon selected: ${histAfter.shown.length}`);
        assert(!histAfter.shown.includes(undefined), 'No undefined values in history');
    } else {
        console.log('  ⚠ Skipping no-repeat test (pokemon-data.json not available)');
    }
    if (fs.existsSync(tempHistoryFile)) fs.unlinkSync(tempHistoryFile);
    console.log();

    // Test 11: Fallback selection works without database
    console.log('Test 11: Fallback Selection');
    const fallback = service._fallbackSelection(new Date('2025-11-12T18:00:00Z'));
    assert(fallback.id >= 1 && fallback.id <= 1025, `Fallback ID in valid range: ${fallback.id}`);
    assert(fallback.source === 'fallback', 'Fallback source is correct');
    // One Chicago day, early morning vs afternoon: UTC instants, so the
    // check means the same thing in any machine zone (CI is UTC).
    assertEquals(
        service._fallbackSelection(new Date('2026-06-10T05:30:00Z')).id,
        service._fallbackSelection(new Date('2026-06-10T17:00:00Z')).id,
        'Fallback Pokemon is the same at 00:30 and 12:00 Chicago on one day'
    );
    // Ids from the code before spec 73, run in Chicago time.
    assertEquals(service._fallbackSelection(new Date('2026-03-15T18:00:00Z')).id, 675, 'Fallback id, 2026-03-15');
    assertEquals(service._fallbackSelection(new Date('2026-06-10T18:00:00Z')).id, 762, 'Fallback id, 2026-06-10');
    assertEquals(service._fallbackSelection(new Date('2026-12-31T18:00:00Z')).id, 966, 'Fallback id, 2026-12-31');
    console.log();

    // Test 12: History stats
    console.log('Test 12: History Stats');
    const stats = service.getHistoryStats();
    assert(typeof stats.shown === 'number', 'Stats has shown count');
    assert(typeof stats.total === 'number', 'Stats has total count');
    assert(typeof stats.percentComplete === 'number', 'Stats has percent complete');
    console.log();

    // Test 13: reading history must not create the folder (spec 20)
    console.log('Test 13: PokemonSelector history read does not create the folder; save does');
    {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-history-test-'));
        const sub = path.join(root, 'sub');
        const file = path.join(sub, 'history.json');
        const defaults = JSON.stringify({ shown: [], lastDate: null, lastPokemonId: null });
        const reader = new PokemonSelector({ historyFile: file });
        assertEquals(JSON.stringify(reader._loadHistory()), defaults, 'missing folder: returns the default history');
        assert(!fs.existsSync(sub), 'missing folder: a read does not create it');

        const saved = { shown: [1, 4, 7], lastDate: '2026-12-13', lastPokemonId: 7 };
        reader._saveHistory(saved);
        assert(fs.existsSync(sub), 'save creates the folder');
        assertEquals(JSON.stringify(reader._loadHistory()), JSON.stringify(saved), 'save then load round-trips');

        fs.writeFileSync(file, 'not json');
        const warn = console.warn;
        let warned = 0;
        console.warn = () => { warned++; };
        let corrupt;
        try { corrupt = reader._loadHistory(); } finally { console.warn = warn; }
        assertEquals(JSON.stringify(corrupt), defaults, 'corrupt file: returns the default history');
        assertEquals(warned, 1, 'corrupt file: warns once, does not throw');
        fs.rmSync(root, { recursive: true, force: true });
    }
    console.log();

    // Test 14: the daily seed in selectPokemon is stable across one local day (spec 58)
    console.log('Test 14: selectPokemon seed is stable within a local day');
    if (new PokemonSelector({}).getTotalCount() > 0) {
        const seedRoots = [];
        // A fresh selector and history file per call, so the "already picked
        // today" shortcut cannot hide the seed.
        const pick = (y, m, d, h, min) => {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-seed-test-'));
            seedRoots.push(root);
            const sel = new PokemonSelector({
                historyFile: path.join(root, 'history.json'),
                timezone: 'America/Chicago'
            });
            const log = console.log;
            console.log = () => {};
            try { return sel.selectPokemon({ date: chicago(y, m, d, h, min) }); } finally { console.log = log; }
        };
        try {
            const sameDay = (label, y, m, d, times) => {
                const ids = times.map(([h, min]) => pick(y, m, d, h, min).id);
                assert(ids.every(id => id === ids[0]),
                    `${label}: same id at ${times.map(([h, min]) => `${h}:${String(min).padStart(2, '0')}`).join(', ')} (${ids.join(', ')})`);
            };
            sameDay('2026-06-10', 2026, 5, 10, [[0, 30], [12, 0], [23, 30]]);
            sameDay('2026-03-08 (spring forward)', 2026, 2, 8, [[0, 30], [12, 0]]);
            sameDay('2026-11-01 (fall back)', 2026, 10, 1, [[0, 30], [12, 0]]);
            sameDay('2026-12-31', 2026, 11, 31, [[0, 30], [12, 0]]);
            sameDay('2027-01-01', 2027, 0, 1, [[0, 30], [12, 0]]);

            // The pick depends on the Chicago date only: every day of June 2026,
            // noon and 10 PM Chicago give one id (the old seed used the machine's
            // zone, so in UTC the evening hit the next day's seed).
            const mismatched = [];
            for (let day = 1; day <= 30; day++) {
                if (pick(2026, 5, day, 12, 0).id !== pick(2026, 5, day, 22, 0).id) mismatched.push(day);
            }
            assertEquals(mismatched.join(','), '', 'June 2026: noon and 10 PM Chicago pick the same id on every day');
            assertEquals(pick(2026, 11, 31, 23, 30).id, pick(2026, 11, 31, 12, 0).id, 'Dec 31: 11:30 PM and noon Chicago pick the same id');

            // Ids from the code before spec 73, run in Chicago time.
            assertEquals(pick(2026, 2, 15, 12, 0).id, 162, 'Chicago pick, 2026-03-15');
            assertEquals(pick(2026, 5, 10, 12, 0).id, 886, 'Chicago pick, 2026-06-10');
            assertEquals(pick(2026, 11, 31, 12, 0).id, 385, 'Chicago pick, 2026-12-31');

            const a = pick(2026, 5, 10, 12, 0);
            const b = pick(2026, 5, 11, 12, 0);
            assert(typeof a.id === 'number' && typeof b.id === 'number', 'consecutive days both return a Pokemon with a numeric id');
        } finally {
            for (const root of seedRoots) fs.rmSync(root, { recursive: true, force: true });
        }
    } else {
        console.log('  ⚠ Skipping seed test (pokemon-data.json not available)');
    }
    console.log();

    // Test 15: downloads are checked, written whole, and never leave a broken file (spec 61)
    console.log('Test 15: Sprite download is complete or nothing');
    {
        const server = await startSpriteServer();
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pokemon-sprite-test-'));
        const makeService = (dir, extra = {}) => new PokemonService({
            cacheDir: dir,
            spriteBaseUrl: server.url,
            historyFile: path.join(root, 'history.json'),
            ...extra
        });
        const settle = async (promise) => {
            const started = Date.now();
            const result = await promise.then((value) => ({ value }), (error) => ({ error }));
            return { ...result, ms: Date.now() - started };
        };
        const warn = console.warn;
        console.warn = () => {};
        try {
            // complete PNG
            let dir = path.join(root, 'ok');
            let svc = makeService(dir);
            let r = await settle(svc.downloadSprite(25));
            assertEquals(r.value, svc.getSpritePaths(25).raw, 'complete PNG: resolves the raw path');
            assert(r.value && fs.readFileSync(r.value).equals(PNG), 'complete PNG: bytes match');
            assert(!fs.existsSync(`${r.value}.tmp`), 'complete PNG: no .tmp left');
            assertEquals(server.state.requests[0], '/25.png', 'pixel sprites are fetched from <base>/<id>.png');

            // artwork URL
            svc = makeService(path.join(root, 'art'), { spriteType: 'artwork' });
            await settle(svc.downloadSprite(7));
            assertEquals(server.state.requests[server.state.requests.length - 1], '/other/official-artwork/7.png', 'artwork sprites use the official-artwork path');

            // cut after 3 bytes
            server.state.mode = 'cut';
            dir = path.join(root, 'cut');
            svc = makeService(dir);
            r = await settle(svc.downloadSprite(25));
            assert(r.error && r.ms < 2000, `cut after 3 bytes: rejects under 2s (${r.ms}ms)`);
            assert(!fs.existsSync(svc.getSpritePaths(25).raw), 'cut after 3 bytes: no raw file');
            assert(!fs.existsSync(`${svc.getSpritePaths(25).raw}.tmp`), 'cut after 3 bytes: no .tmp file');

            // 200 with HTML
            server.state.mode = 'html';
            dir = path.join(root, 'html');
            svc = makeService(dir);
            r = await settle(svc.downloadSprite(25));
            assert(r.error && /complete PNG/.test(r.error.message), `200 with HTML rejects (${r.error && r.error.message})`);
            assert(!fs.existsSync(svc.getSpritePaths(25).raw), 'HTML: no raw file');
            assert(!fs.existsSync(`${svc.getSpritePaths(25).raw}.tmp`), 'HTML: no .tmp file');

            // a 3-byte raw file already on disk, healthy server
            server.state.mode = 'png';
            dir = path.join(root, 'stale');
            fs.mkdirSync(dir, { recursive: true });
            svc = makeService(dir);
            fs.writeFileSync(svc.getSpritePaths(25).raw, Buffer.from([1, 2, 3]));
            r = await settle(svc.downloadSprite(25));
            assert(r.value && fs.readFileSync(svc.getSpritePaths(25).raw).equals(PNG), '3-byte raw file on disk: downloaded again, complete');

            // a complete raw file on disk: no request
            const before = server.state.requests.length;
            r = await settle(svc.downloadSprite(25));
            assertEquals(r.value, svc.getSpritePaths(25).raw, 'complete raw file on disk: reused');
            assertEquals(server.state.requests.length, before, 'complete raw file on disk: no request made');

            // cut reply through getTodaysPokemonSprite(): error state, no throw
            server.state.mode = 'cut';
            svc = makeService(path.join(root, 'daily'));
            const daily = await settle(svc.getTodaysPokemonSprite());
            assert(!daily.error, 'cut reply through getTodaysPokemonSprite() does not throw');
            assertEquals(daily.value && daily.value.source, 'error', 'cut reply: source is error');
            assertEquals(daily.value && daily.value.spritePath, null, 'cut reply: spritePath is null');
            assert(daily.ms < 2000, `cut reply: settles under 2s (${daily.ms}ms)`);
        } finally {
            console.warn = warn;
            await server.close();
            fs.rmSync(root, { recursive: true, force: true });
        }
    }
    console.log();

    console.log('No hand-written request code left (spec 61):');
    for (const file of ['pokemon-service.js', 'horoscope-service.js']) {
        const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
        assert(!source.includes('https.get(') && !source.includes('http.get('), `${file} has no https.get( / http.get(`);
    }
    console.log();

    // Summary
    console.log('═══════════════════════════════════════════\n');
    console.log(`Tests passed: ${testsPassed}`);
    console.log(`Tests failed: ${testsFailed}`);
    console.log(`Total: ${testsPassed + testsFailed}\n`);

    if (testsFailed === 0) {
        console.log('✅ All tests passed!\n');
        process.exit(0);
    } else {
        console.error('❌ Some tests failed!\n');
        process.exit(1);
    }
}

// Run tests
runTests().catch(error => {
    console.error('Test suite error:', error);
    process.exit(1);
});
