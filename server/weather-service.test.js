#!/usr/bin/env node

/**
 * Tests for WeatherService: the fallback chain (fresh cache, API, expired
 * cache, unavailable) and the forecast formatting.
 *
 * Never touches the network: fetchWeatherData() (Tests 1-12) or httpGetJson()
 * (Tests 13-14, so the body check runs) is replaced on each instance.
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

    console.log('\nTest 5: no cache and a failing API say unavailable, never a made-up forecast');
    await quietly(async () => {
        const { svc } = makeService('none', boom);
        const data = await svc.getWeatherData();
        assertEquals(data._source, 'unavailable', 'source is unavailable');
        assert(typeof data._error === 'string' && data._error.includes('network down'), '_error carries the reason');
        assertEquals(data.current, null, 'current is null');
        assertEquals(data.daily, null, 'daily is null');
        assert(typeof data._timestamp === 'number', 'it is stamped');
        assert(!fs.existsSync(svc.getCacheFilePath()), 'and nothing is written to the cache');
        const out = svc.formatWeatherForDashboard(data);
        assertEquals(out.current.temperature, 'N/A', 'formatted: temperature is N/A');
        assertEquals(out.current.icon, 'unknown', 'formatted: icon is unknown');
        assertEquals(out.forecast.length, 0, 'formatted: no forecast');
        assertEquals(out.days, undefined, 'formatted: no days');
        assertEquals((await svc.getFormattedWeather()).current.temperature, 'N/A', 'getFormattedWeather says N/A too');
    });

    console.log('\nTest 6: a corrupt cache file does not throw');
    await quietly(async () => {
        for (const [label, ageMs] of [['fresh', 0], ['expired', 31 * 60 * 1000]]) { // default cacheTimeout is 30 min
            const { svc } = makeService(`corrupt-${label}`, boom);
            writeCache(svc, 'not json', ageMs);
            const data = await svc.getWeatherData();
            assertEquals(data._source, 'unavailable', `${label} corrupt cache + API down: unavailable`);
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

    console.log('\nTest 11b: missing current fields read N/A, not NaN or undefined');
    {
        const { svc } = makeService('missing-current', boom);
        const now = new Date('2026-12-13T07:00:00Z');
        let out;
        try {
            out = svc.formatWeatherForDashboard({ current: { weather_code: 1 } }, now);
        } catch (e) {
            out = null;
            assert(false, `no throw (${e.message})`);
        }
        if (out) {
            assertEquals(out.current.temperature, 'N/A', 'missing temperature is N/A');
            assertEquals(out.current.humidity, 'N/A', 'missing humidity is N/A');
            assertEquals(out.current.windSpeed, 'N/A', 'missing wind is N/A');
            assertEquals(out.current.condition, 'Mainly clear', 'condition still comes from the code');
        }

        const odd = svc.formatWeatherForDashboard({
            current: { temperature_2m: null, relative_humidity_2m: 'x', wind_speed_10m: 7.6 }
        }, now);
        assertEquals(odd.current.temperature, 'N/A', 'null temperature is N/A');
        assertEquals(odd.current.humidity, 'N/A', 'non-numeric humidity is N/A');
        assertEquals(odd.current.windSpeed, '8 mph', 'a valid wind still rounds');

        const strs = svc.formatWeatherForDashboard({
            current: { temperature_2m: '72.4', relative_humidity_2m: '', wind_speed_10m: Infinity }
        }, now);
        assertEquals(strs.current.temperature, '72°F', 'a numeric string counts');
        assertEquals(strs.current.humidity, 'N/A', 'an empty string is N/A');
        assertEquals(strs.current.windSpeed, 'N/A', 'Infinity is N/A');

        const blank = svc.formatWeatherForDashboard({
            current: { temperature_2m: '  ', relative_humidity_2m: true, wind_speed_10m: [] }
        }, now);
        assertEquals(blank.current.temperature, 'N/A', 'a whitespace-only string is N/A, not 0');
        assertEquals(blank.current.humidity, 'N/A', 'a boolean is N/A');
        assertEquals(blank.current.windSpeed, 'N/A', 'an array is N/A');

        const cold = svc.formatWeatherForDashboard({
            current: { temperature_2m: 0, relative_humidity_2m: 0, wind_speed_10m: 0 }
        }, now);
        assertEquals(cold.current.temperature, '0°F', 'zero temperature is shown, not N/A');
        assertEquals(cold.current.humidity, '0%', 'zero humidity is shown');
        assertEquals(cold.current.windSpeed, '0 mph', 'zero wind is shown');
        const below = svc.formatWeatherForDashboard({ current: { temperature_2m: -5.4 } }, now);
        assertEquals(below.current.temperature, '-5°F', 'a below-zero temperature is shown');

        const frac = svc.formatWeatherForDashboard({ current: { relative_humidity_2m: 65.4 } }, now);
        assertEquals(frac.current.humidity, '65.4%', 'a valid humidity is not rounded (output unchanged)');
    }

    console.log('\nTest 11c: a daily block with no data arrays shows placeholders, not a throw');
    {
        const { svc } = makeService('missing-daily', boom);
        const now = new Date('2026-12-13T07:00:00Z');
        let out = null;
        try {
            out = svc.formatWeatherForDashboard({
                current: { weather_code: 1 },
                daily: { time: ['2026-12-14', '2026-12-15'] }
            }, now);
        } catch (e) {
            assert(false, `no throw (${e.message})`);
        }
        if (out) {
            assertEquals(out.forecast.length, 2, 'both days are in the forecast');
            for (const [i, f] of out.forecast.entries()) {
                assertEquals(f.highTemp, '--°', `forecast ${i} high is --°`);
                assertEquals(f.lowTemp, '--°', `forecast ${i} low is --°`);
                assertEquals(f.condition, 'Unknown', `forecast ${i} condition is Unknown`);
                assertEquals(f.icon, 'unknown', `forecast ${i} icon is unknown`);
            }
            assertEquals(out.days.length, 2, 'days has both too');
            assertEquals(out.days[0].highTemp, '--°', 'days high is --°');
            assertEquals(out.days[0].lowTemp, '--°', 'days low is --°');
            assertEquals(out.days[0].condition, 'Unknown', 'days condition is Unknown');
        }
    }

    console.log('\nTest 11d: an array shorter than time only affects the missing days');
    {
        const { svc } = makeService('short-array', boom);
        const out = svc.formatWeatherForDashboard({
            current: { weather_code: 1 },
            daily: {
                time: ['2026-12-14', '2026-12-15'],
                weather_code: [3, 3],
                temperature_2m_max: [40.6],
                temperature_2m_min: [30.4, 31.4]
            }
        }, new Date('2026-12-13T07:00:00Z'));
        assertEquals(out.forecast[0].highTemp, '41°', 'the first day keeps its rounded high');
        assertEquals(out.forecast[1].highTemp, '--°', 'the second day has no high');
        assertEquals(out.forecast[1].lowTemp, '31°', 'but keeps its low');
        assertEquals(out.days[1].highTemp, '--°', 'days agrees');
    }

    console.log('\nTest 11e: a day with a bad time entry is skipped');
    {
        const { svc } = makeService('bad-time', boom);
        const out = svc.formatWeatherForDashboard({
            current: { weather_code: 1 },
            daily: {
                time: ['2026-12-14', null, '2026-12-16'],
                weather_code: [3, 3, 3],
                temperature_2m_max: [40, 41, 42],
                temperature_2m_min: [30, 31, 32]
            }
        }, new Date('2026-12-13T07:00:00Z'));
        assertEquals(out.days.map((d) => d.isoDate).join(' | '), '2026-12-14 | 2026-12-16', 'days skips the null');
        assertEquals(out.forecast.length, 2, 'forecast has the two good days');
        assertEquals(out.forecast[1].highTemp, '42°', 'values stay with their own day');

        for (const bad of ['2026-12-14', {}, 5]) {
            const odd = svc.formatWeatherForDashboard({ current: { weather_code: 1 }, daily: { time: bad } }, new Date('2026-12-13T07:00:00Z'));
            assertEquals(odd.days.length, 0, `a non-array time (${JSON.stringify(bad)}) gives no days`);
            assertEquals(odd.forecast.length, 0, `and no forecast`);
        }
    }

    console.log('\nTest 11f: a null daily high or low is a placeholder, not 0°');
    {
        const { svc } = makeService('null-high', boom);
        const out = svc.formatWeatherForDashboard({
            current: { weather_code: 1 },
            daily: {
                time: ['2026-12-14'],
                weather_code: [3],
                temperature_2m_max: [null],
                temperature_2m_min: [0],
                sunrise: 'not-an-array'
            }
        }, new Date('2026-12-13T07:00:00Z'));
        assertEquals(out.forecast[0].highTemp, '--°', 'a null high is --°');
        assertEquals(out.forecast[0].lowTemp, '0°', 'a real zero low is shown');
        assertEquals(out.days[0].sunrise, null, 'a non-array sunrise is null');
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

    // Tests 13-14 stub httpGetJson (the network step), not fetchWeatherData, so
    // the body check inside fetchWeatherData runs.
    function makeHttpService(name, http, options = {}) {
        const svc = new WeatherService({ timezone: TZ, cacheDir: tempDir(name), ...options });
        const calls = { n: 0 };
        svc.httpGetJson = async (url) => {
            calls.n++;
            calls.url = url;
            return http();
        };
        return { svc, calls };
    }
    const throwsNoCurrent = (svc, body) => {
        try {
            svc.checkWeatherBody(body);
            return false;
        } catch (e) {
            return e.message === 'Weather API returned no current block';
        }
    };

    console.log('\nTest 13: checkWeatherBody accepts only a body with a current object');
    {
        const { svc } = makeHttpService('check', async () => ({}));
        for (const [label, body] of [
            ['null', null], ['[]', []], ['{}', {}], ['{ error: true }', { error: true, reason: 'bad' }],
            ['{ current: null }', { current: null }], ['{ current: [] }', { current: [] }],
            ['a string', 'oops'], ['{ current: 5 }', { current: 5 }]
        ]) {
            assert(throwsNoCurrent(svc, body), `${label} throws "no current block"`);
        }
        let ok = true;
        try {
            svc.checkWeatherBody({ current: { temperature_2m: 1 } });
            svc.checkWeatherBody({ current: { temperature_2m: 1, weather_code: 1 }, daily: { time: [] } });
        } catch (e) {
            ok = false;
        }
        assert(ok, 'current with a temperature and no daily passes');
    }

    console.log('\nTest 13b: checkWeatherBody needs a current temperature');
    {
        const { svc } = makeHttpService('check-temp', async () => ({}));
        const throwsNoTemp = (body) => {
            try {
                svc.checkWeatherBody(body);
                return false;
            } catch (e) {
                return e.message === 'Weather API returned no current temperature';
            }
        };
        for (const [label, current] of [
            ['{}', {}], ['temperature_2m: null', { temperature_2m: null }],
            ["temperature_2m: ''", { temperature_2m: '' }], ["temperature_2m: 'abc'", { temperature_2m: 'abc' }],
            ['temperature_2m: NaN', { temperature_2m: NaN }], ['only weather_code', { weather_code: 1 }]
        ]) {
            assert(throwsNoTemp({ current }), `${label} throws "no current temperature"`);
        }
        for (const [label, temperature_2m] of [['0', 0], ['-12.5', -12.5], ["'61.2'", '61.2']]) {
            let passed = true;
            try {
                svc.checkWeatherBody({ current: { temperature_2m } });
            } catch (e) {
                passed = false;
            }
            assert(passed, `temperature_2m ${label} passes`);
        }
    }

    console.log('\nTest 14: a 200 reply with no current block keeps the cache');
    await quietly(async () => {
        {
            const { svc, calls } = makeHttpService('bad-expired', async () => ({}), { cacheTimeout: 60000 });
            const file = writeCache(svc, apiData('old'), 61000);
            const before = fs.readFileSync(file, 'utf8');
            const data = await svc.getWeatherData();
            assertEquals(calls.n, 1, 'httpGetJson was called');
            assertEquals(data._source, 'cache_expired', '{} body: source is cache_expired');
            assertEquals(data.marker, 'old', 'the old data is returned');
            assertEquals(fs.readFileSync(file, 'utf8'), before, 'and the cache file is unchanged');
        }
        {
            const { svc, calls } = makeHttpService('bad-none', async () => ({ error: true, reason: 'bad parameter' }));
            const data = await svc.getWeatherData();
            assertEquals(calls.n, 1, 'httpGetJson was called');
            assertEquals(data._source, 'unavailable', 'error body, no cache: source is unavailable');
            assert(typeof data._error === 'string' && data._error.includes('no current block'), '_error names the reason');
            assert(!fs.existsSync(svc.getCacheFilePath()), 'nothing is written to the cache');
            assertEquals(svc.formatWeatherForDashboard(data).current.temperature, 'N/A', 'and the screen says N/A, not a made-up temperature');
        }
        {
            const { svc, calls } = makeHttpService('no-temp-expired', async () => ({ current: {} }), { cacheTimeout: 60000 });
            const file = writeCache(svc, apiData('old'), 61000);
            const before = fs.readFileSync(file, 'utf8');
            const data = await svc.getWeatherData();
            assertEquals(calls.n, 1, 'httpGetJson was called');
            assertEquals(data._source, 'cache_expired', 'current: {} body: source is cache_expired');
            assertEquals(data.current.temperature_2m, 50, 'the old temperature is returned');
            assertEquals(fs.readFileSync(file, 'utf8'), before, 'and the cache file is unchanged');
            assertEquals(svc.formatWeatherForDashboard(data).current.temperature, '50°F', 'and the screen shows it');
        }
        {
            const { svc, calls } = makeHttpService('no-temp-none', async () => ({ current: {} }));
            const data = await svc.getWeatherData();
            assertEquals(calls.n, 1, 'httpGetJson was called');
            assertEquals(data._source, 'unavailable', 'current: {} body, no cache: unavailable');
            assert(typeof data._error === 'string' && data._error.includes('no current temperature'), '_error names the reason');
            assert(!fs.existsSync(svc.getCacheFilePath()), 'nothing is written to the cache');
        }
        {
            const { svc } = makeHttpService('old-no-temp-cache', async () => { throw new Error('network down'); }, { cacheTimeout: 60000 });
            writeCache(svc, { current: { weather_code: 1 }, marker: 'bad-old' });
            const data = await svc.getWeatherData();
            assertEquals(data._source, 'unavailable', 'a cache file with no temperature is not used (and the fetch failed): unavailable');
        }
        {
            const { svc, calls } = makeHttpService('good', async () => ({ current: { temperature_2m: 61.2, weather_code: 1 } }));
            const data = await svc.getWeatherData();
            assertEquals(calls.n, 1, 'httpGetJson was called');
            assertEquals(data._source, 'api', 'a good body: source is api');
            assert(typeof data._timestamp === 'number', 'it is stamped');
            assert(calls.url.startsWith('https://api.open-meteo.com/v1/forecast?'), 'the URL is still built by fetchWeatherData');
            const cached = JSON.parse(fs.readFileSync(svc.getCacheFilePath(), 'utf8'));
            assertEquals(cached.current.temperature_2m, 61.2, 'and it is cached');
        }
        {
            const { svc, calls } = makeHttpService('rejects', boom, { cacheTimeout: 60000 });
            const file = writeCache(svc, apiData('old'), 61000);
            const before = fs.readFileSync(file, 'utf8');
            const data = await svc.getWeatherData();
            assertEquals(calls.n, 1, 'httpGetJson was called');
            assertEquals(data._source, 'cache_expired', 'a rejection: source is cache_expired');
            assertEquals(fs.readFileSync(file, 'utf8'), before, 'and the cache file is unchanged');
            const none = makeHttpService('rejects-none', boom).svc;
            const fallback = await none.getWeatherData();
            assertEquals(fallback._source, 'unavailable', 'a rejection with no cache: unavailable');
            assert(!fs.existsSync(none.getCacheFilePath()), 'nothing is written to the cache');
        }
    });

    console.log('\nShared cache chain (feed-cache.js):');
    await quietly(async () => {
        {
            const { svc } = makeService('torn', boom);
            const file = writeCache(svc, '{"current": {"temperature_2m": 5');
            const { svc: bare } = makeService('torn-bare', boom);
            const a = await svc.getWeatherData();
            const b = await bare.getWeatherData();
            assertEquals(a._source, 'unavailable', 'torn cache file + failed fetch: unavailable');
            assertEquals(b._source, a._source, 'same as no cache at all');
            assertEquals(a._error, 'network down', 'with the _error of the failed fetch');
            assert(fs.existsSync(file), 'the torn file is left alone');
        }
        {
            const { svc } = makeService('tmp', async () => apiData('x'));
            await svc.getWeatherData();
            const file = svc.getCacheFilePath();
            assert(fs.existsSync(file) && !fs.existsSync(`${file}.tmp`), 'write leaves no .tmp file');
            assert(fs.readFileSync(file, 'utf8').startsWith('{\n  "current"'), 'the file is still indented by 2');
        }
        {
            const { svc, calls } = makeService('empty-ok', async () => apiData('live'));
            writeCache(svc, {});
            const data = await svc.getWeatherData();
            assertEquals(data._source, 'api', 'fresh {} cache + working fetch: api');
            assertEquals(calls.n, 1, 'the fetch ran once');
        }
        {
            const { svc } = makeService('empty-fail', boom);
            writeCache(svc, {});
            const data = await svc.getWeatherData();
            assertEquals(data._source, 'unavailable', 'fresh {} cache + failed fetch: unavailable');
        }
        {
            const { svc, calls } = makeService('two', async () => {
                await new Promise(resolve => setTimeout(resolve, 20));
                return apiData('shared');
            });
            const [a, b] = await Promise.all([svc.getWeatherData(), svc.getWeatherData()]);
            assertEquals(calls.n, 1, '2 calls at once: one fetch');
            assert(a !== b && a.current !== b.current, 'each caller gets its own object');
            a._source = 'changed';
            a.current.temperature_2m = 99;
            assertEquals(b._source, 'api', "changing one's _source leaves the other alone");
            assertEquals(b.current.temperature_2m, 50, "and so does changing a nested value");
        }
        {
            const { svc } = makeService('labels', boom, { cacheTimeout: 60000 });
            writeCache(svc, apiData('c'));
            assertEquals((await svc.getWeatherData())._source, 'cache', 'fresh cache: cache');
            writeCache(svc, apiData('c'), 61000);
            assertEquals((await svc.getWeatherData())._source, 'cache_expired', 'old cache + failed fetch: cache_expired');
        }
    });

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
