#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const { DashboardEngine, getLayoutDataNeeds, enrichLayoutWithData } = require('./dashboard-engine');
const WeatherService = require('./weather-service');
const PokemonService = require('./pokemon-service');
const CalendarService = require('./calendar-service');
const TrmnlService = require('./trmnl-service');
const TransitService = require('./transit-service');
const TodoistService = require('./todoist-service');
const FitnessService = require('./fitness-service');
const RssService = require('./rss-service');
const HoroscopeService = require('./horoscope-service');
const { FeedHealth } = require('./feed-health');

/**
 * Unified dashboard generation pipeline — the single implementation shared
 * by the HTTP server (local-dashboard-server.js) and the CLI generator
 * (generate-flexible-dashboard.js). Layout loading, data-service
 * orchestration, enrichment, and rendering all live here; keeping two copies
 * of this logic is how the server and CLI drifted apart in the past.
 */

const LAYOUTS_DIR = path.join(__dirname, 'layouts');

function getAvailableLayouts() {
    try {
        return fs.readdirSync(LAYOUTS_DIR)
            .filter(file => file.endsWith('.json'))
            .map(file => path.basename(file, '.json'));
    } catch (error) {
        console.warn('Could not read layouts directory:', error.message);
        return [];
    }
}

// Layout names are file basenames in layouts/. Anything else (path
// separators, dots, empty) could resolve outside that folder.
const LAYOUT_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

function isValidLayoutName(layoutName) {
    return typeof layoutName === 'string' && LAYOUT_NAME_PATTERN.test(layoutName);
}

function loadLayout(layoutName) {
    if (!isValidLayoutName(layoutName)) {
        throw new Error(`Invalid layout name: ${JSON.stringify(layoutName)}`);
    }
    const layoutPath = path.join(LAYOUTS_DIR, `${layoutName}.json`);
    if (!fs.existsSync(layoutPath)) {
        throw new Error(`Layout file not found: ${layoutPath}`);
    }
    try {
        return JSON.parse(fs.readFileSync(layoutPath, 'utf8'));
    } catch (error) {
        throw new Error(`Failed to parse layout file ${layoutName}: ${error.message}`, { cause: error });
    }
}

/**
 * Build the default service set. Callers may pass their own long-lived
 * instances (the HTTP server does, to share caches across requests).
 */
function createServices(options = {}) {
    const mockData = options.mockData || false;
    // cacheRoot (tests, previews) moves every cache under one folder, using the
    // same layout as the defaults: <root>, <root>/trmnl, <root>/pokemon. Absent,
    // nothing is passed and each service keeps its own default path.
    const root = options.cacheRoot;
    const dir = (sub) => (root ? { cacheDir: sub ? path.join(root, sub) : root } : {});
    // One tracker for every feed service. It is not part of the returned object,
    // which holds only services; a caller that wants it passes its own in.
    const health = options.health || new FeedHealth();
    return {
        weather: new WeatherService({
            latitude: config.LATITUDE,
            longitude: config.LONGITUDE,
            timezone: config.TIMEZONE,
            mockData,
            health,
            ...dir()
        }),
        pokemon: new PokemonService({
            mockData,
            ...dir('pokemon'),
            ...(root ? { historyFile: path.join(root, 'pokemon-history.json') } : {})
        }),
        calendar: new CalendarService({
            calendarUrl: config.CALENDAR_URL,
            timezone: config.TIMEZONE,
            mockData,
            health,
            ...dir()
        }),
        trmnl: new TrmnlService({
            baseUrl: config.TRMNL_BASE_URL,
            deviceMac: config.TRMNL_DEVICE_MAC,
            apiKey: config.TRMNL_API_KEY,
            cacheTimeout: config.TRMNL_CACHE_TTL_MS,
            mockData,
            ...dir('trmnl')
        }),
        transit: new TransitService({
            busApiKey: config.CTA_BUS_API_KEY,
            trainApiKey: config.CTA_TRAIN_API_KEY,
            cacheTimeout: config.TRANSIT_CACHE_TTL_MS,
            health,
            ...dir()
        }),
        todoist: new TodoistService({ useFixtures: mockData, health, ...dir() }),
        fitness: new FitnessService({ useFixtures: mockData, health, ...dir() }),
        rss: new RssService({ useFixtures: mockData, health, ...dir() }),
        horoscope: new HoroscopeService({ useFixtures: mockData, health, ...dir() })
    };
}

/**
 * Generate a dashboard canvas for a layout.
 *
 * Only the data the layout's components declare (via static dataNeeds) is
 * fetched. Data failures degrade gracefully: the component renders its
 * "unavailable" state rather than failing the whole dashboard.
 *
 * @param {string} layoutName  Layout JSON basename (e.g. 'wild-swiss')
 * @param {{
 *   services?: any,
 *   deviceStats?: any,
 *   mockData?: boolean,
 *   showGrid?: boolean,
 *   log?: (message: string, level?: string) => void
 * }} [opts]
 *   services:    { weather, pokemon, calendar } service instances (optional)
 *   deviceStats: device stats object from the caller (server: query params)
 *   mockData:    build mock services when none are passed
 *   showGrid:    render the debug grid
 *   log:         logger fn (message, level) — defaults to console
 * @returns {Promise<{canvas, layoutConfig, data}>}
 */
async function generateDashboard(layoutName, opts = {}) {
    const log = opts.log || ((msg) => console.log(msg));
    const services = opts.services || createServices({ mockData: opts.mockData });

    const layoutConfig = loadLayout(layoutName);
    const needs = getLayoutDataNeeds(layoutConfig);
    const data = { deviceStats: opts.deviceStats || null };

    if (needs.has('weather')) {
        try {
            data.weather = await services.weather.getFormattedWeather();
            log(`Weather: ${data.weather.source || 'unknown'} source`);
        } catch (error) {
            log(`Failed to get weather data: ${error.message}`, 'WARN');
            data.weather = null;
        }
    }

    if (needs.has('calendar')) {
        try {
            data.calendar = await services.calendar.getFormattedCalendar();
            log(`Calendar: ${data.calendar.today.length} today, ${data.calendar.tomorrow.length} tomorrow (${data.calendar.source})`);
        } catch (error) {
            log(`Failed to get calendar data: ${error.message}`, 'WARN');
            data.calendar = null;
        }
    }

    if (needs.has('pokemon')) {
        try {
            // Weather + calendar context drives contextual selection
            data.pokemon = await services.pokemon.getFormattedPokemon({
                weatherData: data.weather || null,
                calendarData: data.calendar || null
            });
            log(`Pokemon: #${data.pokemon.id} ${data.pokemon.name} (${data.pokemon.source}, reason: ${data.pokemon.reason})`);
        } catch (error) {
            log(`Failed to get Pokemon data: ${error.message}`, 'WARN');
            data.pokemon = null;
        }
    }

    if (needs.has('trmnl')) {
        try {
            data.trmnl = await services.trmnl.getFormattedTrmnl();
            log(`TRMNL: ${data.trmnl ? data.trmnl.source : 'unavailable'}`);
        } catch (error) {
            log(`Failed to get TRMNL screen: ${error.message}`, 'WARN');
            data.trmnl = null;
        }
    }

    const engine = new DashboardEngine({
        width: config.CANVAS_WIDTH,
        height: config.CANVAS_HEIGHT,
        backgroundColor: '#FFFFFF'
    });

    engine.loadLayout(enrichLayoutWithData(layoutConfig, data));
    const canvas = await engine.render({ showGrid: opts.showGrid || false });

    return { canvas, layoutConfig, data };
}

/** Why the optimizer did not give us a picture: exit code plus Python's last stderr line. */
function failureReason(code, signal, stderr) {
    // Exit 0 only reaches here when the output file was never written.
    if (code === 0) return 'no output file';
    const lines = String(stderr).split('\n').map(l => l.trim()).filter(Boolean);
    const last = lines.length ? lines[lines.length - 1] : '';
    const head = code === null ? `killed by ${signal || 'a signal'}` : `exit code ${code}`;
    return last ? `${head}: ${last}` : head;
}

/**
 * Run the Python e-ink optimizer (grayscale + autocontrast) over a PNG
 * buffer. Resolves with the original buffer if optimization fails, writes an
 * empty file, or takes longer than `timeoutMs` — a slightly-less-crisp
 * dashboard beats no dashboard, and the Kindle's fetch has no timeout of its own.
 *
 * options: { timeoutMs = 30000, pythonBin = config.PYTHON_BIN, onResult,
 *             tempDir = <repo>/temp }
 *
 * `tempDir` is where the input and output PNGs go (created if missing;
 * a relative path is resolved against the working directory). Tests pass
 * their own folder so they do not share `temp/` with other processes.
 *
 * `onResult({ ok, reason })` is called exactly once per call, when the promise
 * settles, so a caller (the /health `optimizer` block) can tell a real
 * optimization from a fallback. `reason` is only set when `ok` is false:
 * `timed out`, `exit code N: <last stderr line>`, `spawn error: <code>`,
 * `no output file`, `empty output file`, or the error message when
 * creating `tempDir`, writing the input or reading the output fails.
 * A throw from `onResult` is caught: it never stops the render.
 */
function optimizeForEink(imageBuffer, log = console.log, options = {}) {
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30000;
    const pythonBin = options.pythonBin || config.PYTHON_BIN;
    const onResult = typeof options.onResult === 'function' ? options.onResult : null;

    return new Promise((resolve) => {
        const tempDir = typeof options.tempDir === 'string' && options.tempDir !== ''
            ? path.resolve(options.tempDir)
            : path.join(__dirname, '..', 'temp');

        const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const tempInput = path.join(tempDir, `dashboard_${stamp}.png`);
        const tempOutput = path.join(tempDir, `dashboard_${stamp}_optimized.png`);

        const cleanup = () => {
            try {
                if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput);
                if (fs.existsSync(tempOutput)) fs.unlinkSync(tempOutput);
            } catch (e) { /* best effort */ }
        };

        // Whichever of close / error / timeout comes first wins; later ones do nothing.
        let settled = false;
        let timer = null;
        const settle = (value, result) => {
            if (settled) return false;
            settled = true;
            clearTimeout(timer);
            cleanup();
            resolve(value);
            if (onResult) {
                try {
                    onResult(result);
                } catch (error) {
                    log(`E-ink optimization result callback threw: ${error.message}`, 'WARN');
                }
            }
            return true;
        };

        try {
            // Inside the try: a folder that cannot be made (a parent is a file,
            // no permission) falls back to the original image, it never rejects.
            if (!fs.existsSync(tempDir)) {
                fs.mkdirSync(tempDir, { recursive: true });
            }
            fs.writeFileSync(tempInput, imageBuffer);

            const pythonScript = path.join(__dirname, 'optimize-for-eink.py');
            const python = spawn(pythonBin, [pythonScript, tempInput, '-o', tempOutput]);

            let stderr = '';
            python.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

            timer = setTimeout(() => {
                python.kill('SIGKILL');
                if (settle(imageBuffer, { ok: false, reason: 'timed out' })) {
                    log(`E-ink optimization timed out after ${timeoutMs}ms, using original image`, 'WARN');
                }
            }, timeoutMs);

            python.on('close', (code, signal) => {
                if (settled) {
                    // Killed or errored earlier: the process has now really exited,
                    // so remove anything it wrote in the meantime.
                    cleanup();
                    return;
                }
                if (code === 0 && fs.existsSync(tempOutput)) {
                    let optimized = null;
                    let readError = null;
                    try {
                        optimized = fs.readFileSync(tempOutput);
                    } catch (error) {
                        readError = error;
                        log(`E-ink optimization read error: ${error.message}`, 'ERROR');
                    }
                    if (optimized && optimized.length > 0) {
                        settle(optimized, { ok: true });
                    } else if (optimized) {
                        // Exit 0 but a 0-byte file: send the original picture, never
                        // an empty body, and let /health say the optimizer failed.
                        if (settle(imageBuffer, { ok: false, reason: 'empty output file' })) {
                            log('E-ink optimization wrote an empty file, using original image', 'WARN');
                        }
                    } else {
                        settle(imageBuffer, { ok: false, reason: readError.message });
                    }
                } else if (settle(imageBuffer, { ok: false, reason: failureReason(code, signal, stderr) })) {
                    log(`E-ink optimization failed (code ${code}), using original image`, 'WARN');
                    if (stderr) log(`Python error: ${stderr}`, 'DEBUG');
                }
            });

            python.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
                if (settle(imageBuffer, { ok: false, reason: `spawn error: ${error.code || error.message}` })) {
                    log(`Python spawn error (${pythonBin}): ${error.message}`, 'ERROR');
                }
            });
        } catch (error) {
            if (settle(imageBuffer, { ok: false, reason: error.message })) {
                log(`E-ink optimization error: ${error.message}`, 'ERROR');
            }
        }
    });
}

module.exports = {
    generateDashboard,
    optimizeForEink,
    createServices,
    getAvailableLayouts,
    loadLayout,
    isValidLayoutName
};
