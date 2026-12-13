#!/usr/bin/env node

/**
 * Tests for WeatherService: the fallback chain (fresh cache, API, expired
 * cache, mock) and the forecast formatting.
 *
 * Never touches the network: fetchWeatherData() is replaced on each instance.
 * Caches live in temp dirs; the time zone and "now" are explicit.
 * Run with: node weather-service.test.js (from server/)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const WeatherService = require('./weather-service');

const TZ = 'America/Chicago';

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
    assert(actual === expected, `${message} (expected: ${JSON.stringify(expected)}, got: ${JSON.stringify(actual)})`);
}

const tempDirs = [];
function tempDir(name) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `weather-test-${name}-`));
    tempDirs.push(dir);
    return dir;
}

// A service whose API is replaced by `fetch`; `calls.n` counts how often it ran.
function makeService(name, fetch, options = {}) {
    const svc = new WeatherService({ timezone: TZ, cacheDir: tempDir(name), ...options });
    const calls = { n: 0 };
    svc.fetchWeatherData = async () => {
        calls.n++;
        return fetch();
    };
    return { svc, calls };
}

const apiData = (marker) => ({ current: { temperature_2m: 50, weather_code: 0 }, marker, _source: 'api', _timestamp: 1 });
const boom = () => Promise.reject(new Error('network down'));

function writeCache(svc, content, ageMs = 0) {
    fs.mkdirSync(svc.cacheDir, { recursive: true });
    const file = svc.getCacheFilePath();
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    const when = new Date(Date.now() - ageMs);
    fs.utimesSync(file, when, when);
    return file;
}

async function quietly(fn) {
    const warn = console.warn;
    console.warn = () => {};
    try {
        return await fn();
    } finally {
        console.warn = warn;
    }
}

// Five Open-Meteo daily rows starting Sat Dec 12 2026 (Chicago).
function dailyFrom(isoDates, extra = {}) {
    return {
        current: { temperature_2m: 40.4, relative_humidity_2m: 70, weather_code: 3, wind_speed_10m: 9.6 },
        daily: {
            time: isoDates,
            weather_code: isoDates.map(() => 3),
            temperature_2m_max: isoDates.map((_, i) => 40.6 + i),
            temperature_2m_min: isoDates.map((_, i) => 30.4 + i),
            sunrise: isoDates.map((d) => `${d}T07:08`),
            ...extra
        },
        _source: 'api',
        _timestamp: 1
    };
}
const FIVE_DAYS = ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16'];

async function runTests() {
    console.log('\n🧪 Running WeatherService Tests\n');

    console.log('Test 1: mock mode returns mock data and never calls the API');
    {
        const { svc, calls } = makeService('mock', boom, { mockData: true });
        const data = await svc.getWeatherData();
        assertEquals(data._source, 'mock', 'source is mock');
        assertEquals(calls.n, 0, 'fetchWeatherData was not called');
    }

    console.log('\nTest 2: a fresh cache is used and the API is not called');
    {
        const { svc, calls } = makeService('fresh', boom);
        writeCache(svc, apiData('cached'));
        const data = await svc.getWeatherData();
        assertEquals(data._source, 'cache', 'source is cache');
        assertEquals(data.marker, 'cached', 'the cached data is returned');
        assertEquals(calls.n, 0, 'fetchWeatherData was not called');
    }

    console.log('\nTest 3: an expired cache is refreshed from the API and rewritten');
    {
        const { svc, calls } = makeService('aged', async () => apiData('fresh'), { cacheTimeout: 60000 });
        const file = writeCache(svc, apiData('old'), 61000);
        const data = await svc.getWeatherData();
        assertEquals(data._source, 'api', 'source is api');
        assertEquals(data.marker, 'fresh', 'the API data is returned');
        assertEquals(calls.n, 1, 'fetchWeatherData was called once');
        assertEquals(JSON.parse(fs.readFileSync(file, 'utf8')).marker, 'fresh', 'the cache file was rewritten');
        assert(Date.now() - fs.statSync(file).mtimeMs < 10000, 'and the cache file has a new modification time');
        const again = await svc.getWeatherData();
        assertEquals(again._source, 'cache', 'the next call is served from the new cache');
        assertEquals(calls.n, 1, 'without another API call');
    }

    console.log('\nTest 4: an expired cache and a failing API give the cached data as cache_expired');
    await quietly(async () => {
        const { svc } = makeService('expired', boom, { cacheTimeout: 60000 });
        writeCache(svc, apiData('old'), 61000);
        const data = await svc.getWeatherData();
        assertEquals(data._source, 'cache_expired', 'source is cache_expired');
        assertEquals(data.marker, 'old', 'the old data is returned');
    });

    console.log('\nTest 5: no cache and a failing API give mock data as mock_fallback');
    await quietly(async () => {
        const { svc } = makeService('none', boom);
        const data = await svc.getWeatherData();
        assertEquals(data._source, 'mock_fallback', 'source is mock_fallback');
        assert(typeof data._error === 'string' && data._error.includes('network down'), '_error carries the reason');
        assert(data.current && data.daily, 'it still has weather in it');
        assert(!fs.existsSync(svc.getCacheFilePath()), 'and the mock is not written to the cache');
    });

    console.log('\nTest 6: a corrupt cache file does not throw');
    await quietly(async () => {
        for (const [label, ageMs] of [['fresh', 0], ['expired', 31 * 60 * 1000]]) { // default cacheTimeout is 30 min
            const { svc } = makeService(`corrupt-${label}`, boom);
            writeCache(svc, 'not json', ageMs);
            const data = await svc.getWeatherData();
            assertEquals(data._source, 'mock_fallback', `${label} corrupt cache + API down: mock data`);
        }
        const { svc } = makeService('corrupt-api-ok', async () => apiData('fresh'));
        writeCache(svc, 'not json');
        assertEquals((await svc.getWeatherData())._source, 'api', 'fresh corrupt cache + API up: API data');
    });

    console.log('\nTest 7: formatting nothing gives the error shape');
    {
        const { svc } = makeService('format-empty', boom);
        for (const [label, input] of [['null', null], ['{}', {}]]) {
            const out = svc.formatWeatherForDashboard(input);
            assertEquals(out.source, 'error', `${label}: source is error`);
            assertEquals(out.current.temperature, 'N/A', `${label}: temperature is N/A`);
            assertEquals(out.current.icon, 'unknown', `${label}: icon is unknown`);
            assertEquals(out.forecast.length, 0, `${label}: no forecast`);
        }
    }

    console.log('\nTest 8: forecast skips today by the Chicago date (11 pm Chicago, 05:00 UTC the next day)');
    {
        const { svc } = makeService('forecast', boom);
        const out = svc.formatWeatherForDashboard(dailyFrom(FIVE_DAYS), new Date('2026-12-13T05:00:00Z'));
        assertEquals(out.forecast.length, 3, 'forecast has 3 days');
        assertEquals(out.forecast[0].date, 'Sun, Dec 13', 'the first is tomorrow, labelled by its own date');
        assertEquals(out.forecast[2].date, 'Tue, Dec 15', 'the third is Tue Dec 15');
        assertEquals(out.days.length, 5, 'days keeps all 5, today included');
        assertEquals(out.days[0].isoDate, '2026-12-12', 'days starts today');
        assertEquals(out.days[0].highTemp, '41°', 'high 40.6 rounds to 41°');
        assertEquals(out.days[0].lowTemp, '30°', 'low 30.4 rounds to 30°');
        assertEquals(out.forecast[0].highTemp, '42°', 'a forecast high is rounded too');
        assertEquals(out.current.temperature, '40°F', 'current temperature is rounded');
        assertEquals(out.current.windSpeed, '10 mph', 'wind is rounded');
        assertEquals(out.current.condition, 'Overcast', 'current condition comes from the code');
    }

    console.log('\nTest 9: 1 am UTC the next day is still "today" in Chicago');
    {
        const { svc } = makeService('forecast-utc', boom);
        const out = svc.formatWeatherForDashboard(dailyFrom(FIVE_DAYS), new Date('2026-12-13T01:00:00Z'));
        assertEquals(out.forecast.map((f) => f.date).join(' | '), 'Sun, Dec 13 | Mon, Dec 14 | Tue, Dec 15', 'same split: today (Dec 12) is skipped, not Dec 13');
        assertEquals(out.days.length, 5, 'days keeps all 5');
        const later = svc.formatWeatherForDashboard(dailyFrom(FIVE_DAYS), new Date('2026-12-13T07:00:00Z'));
        assertEquals(later.forecast[0].date, 'Mon, Dec 14', 'an hour after Chicago midnight the split moves a day');
    }

    console.log('\nTest 10: an unknown weather code reads Unknown');
    {
        const { svc } = makeService('unknown-code', boom);
        const data = dailyFrom(['2026-12-12', '2026-12-13']);
        data.current.weather_code = 1234;
        data.daily.weather_code = [1234, 1234];
        const out = svc.formatWeatherForDashboard(data, new Date('2026-12-12T18:00:00Z'));
        assertEquals(out.current.condition, 'Unknown', 'current condition is Unknown');
        assertEquals(out.current.icon, 'unknown', 'current icon is unknown');
        assertEquals(out.forecast[0].condition, 'Unknown', 'forecast condition is Unknown');
        assertEquals(out.forecast[0].icon, 'unknown', 'forecast icon is unknown');
        assertEquals(out.days[0].condition, 'Unknown', 'days condition is Unknown');
    }

    console.log('\nTest 11: sunrise is a clock time, or null when missing');
    {
        const { svc } = makeService('sunrise', boom);
        const out = svc.formatWeatherForDashboard(dailyFrom(['2026-12-12', '2026-12-13', '2026-12-14'], {
            sunrise: ['2026-12-12T07:08', '2026-12-13T00:05', undefined]
        }), new Date('2026-12-12T18:00:00Z'));
        assertEquals(out.days[0].sunrise, '7:08 AM', 'T07:08 is 7:08 AM');
        assertEquals(out.days[1].sunrise, '12:05 AM', 'T00:05 is 12:05 AM');
        assertEquals(out.days[2].sunrise, null, 'a missing entry is null');
        const none = svc.formatWeatherForDashboard(dailyFrom(['2026-12-12'], { sunrise: undefined }), new Date('2026-12-12T18:00:00Z'));
        assertEquals(none.days[0].sunrise, null, 'no sunrise list at all is null');
    }

    console.log('\nTest 12: constructing the service creates no folder');
    {
        const root = tempDir('lazy');
        const cacheDir = path.join(root, 'nested', 'cache');
        const svc = new WeatherService({ timezone: TZ, cacheDir });
        assert(!fs.existsSync(cacheDir) && !fs.existsSync(path.join(root, 'nested')), 'the cache dir is absent after construction');
        assertEquals(svc.isCacheValid(), false, 'a cache check on the missing folder is false');
        assertEquals(svc.loadCachedData(), null, 'a load from the missing folder is null');
        assert(!fs.existsSync(cacheDir), 'and still absent after reading');
        svc.saveCachedData(apiData('x'));
        assert(fs.existsSync(svc.getCacheFilePath()), 'the first save creates it');
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
    process.exitCode = testsFailed > 0 ? 1 : 0;
}

runTests().catch((error) => {
    console.error('Test run crashed:', error);
    process.exitCode = 1;
}).finally(() => {
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
    process.exit(process.exitCode || 0);
});
