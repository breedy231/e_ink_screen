#!/usr/bin/env node

const { httpGetJson } = require('./http-get');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { feedCacheFor, loadFeed } = require('./feed-cache');
const { reporterFor } = require('./feed-health');
const STOPS = require('./transit-stops');

/**
 * Transit Service Module — CTA bus + train + alerts, Loop-bound only.
 *
 * CTA runs three separate APIs with two separate keys (see
 * TRANSIT_SCREEN_PLAN.md): Bus Tracker, Train Tracker, and keyless Alerts.
 * Each source gets its own cache + fallback chain (cache -> expired cache
 * -> fixture), following calendar-service.js/weather-service.js. Bus/train
 * fall back to fixtures whenever their key isn't configured (not just on
 * error) — until CTA approves the keys, "unconfigured" and "down" look the
 * same on purpose. Alerts need no key, so they always attempt a live fetch.
 */

const ROUTE_IDS_FOR_ALERTS = ['8', '146', '151', 'Red', 'Brn'];

/**
 * CTA's JSON comes from an XML converter, so a list with one item arrives as
 * a bare object, and an empty or odd one may be null or a string. Return an
 * array of plain objects only: an array stays an array, a lone object becomes
 * [object], anything else becomes []. Entries that are not plain objects
 * (null, strings, numbers, nested arrays) are dropped so the parsers can read
 * fields without guarding each one.
 */
function isPlainObject(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x);
}

function asList(x) {
    const list = Array.isArray(x) ? x : [x];
    return list.filter(isPlainObject);
}

// Bus countdown (CTA `prdctdn`) -> minutes, or null when there is no
// numeric estimate. 'DUE' is 0. Negative values (delayed buses) are returned
// as they are; the caller clamps them to 0 (age 0) or drops them (aged data).
function parseBusCountdown(v) {
    if (v === 'DUE') return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return parseInt(v.trim(), 10);
    return null;
}

/** An age in whole minutes; anything that is not a positive finite number is 0. */
function wholeMinutes(n) {
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Whole minutes since the raw data was fetched, from the feed cache's `_ageMs`. */
function ageMinutesOf(ageMs) {
    return wholeMinutes(ageMs / 60000);
}

/**
 * Minutes to show for a countdown measured when the data was fetched.
 * Age 0: negatives show as 0, as always. Age over 0: subtract the age; a
 * result below 0 means the vehicle has left, so return null (drop the row).
 */
function minutesAfterAge(minutes, ageMinutes) {
    if (ageMinutes === 0) return Math.max(0, minutes);
    const left = minutes - ageMinutes;
    return left < 0 ? null : left;
}

class TransitService {
    constructor(options = {}) {
        this.busApiKey = options.busApiKey || config.CTA_BUS_API_KEY;
        this.trainApiKey = options.trainApiKey || config.CTA_TRAIN_API_KEY;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.fixturesDir = options.fixturesDir || path.join(__dirname, 'fixtures', 'transit');
        this.cacheTimeout = options.cacheTimeout || config.TRANSIT_CACHE_TTL_MS;
        this.requestTimeout = options.requestTimeout || 15000;
        this.health = options.health || null; // FeedHealth (feed-health.js); none = report nothing
        this.useFixtures = options.useFixtures || false; // force fixtures even if keys are set (tests/preview)
        this.feeds = {}; // one FeedCache per source, see feedCache()

        // The cache folder is created on first write (FeedCache.write), not here,
        // so constructing a service touches nothing on disk.
    }

    // ---- cache helpers (one file per source) ----

    getCacheFilePath(sourceName) {
        return path.join(this.cacheDir, `transit_${sourceName}_cache.json`);
    }

    /** The shared cache + fallback chain's cache object for one source; rebuilt if the path or TTL changed. */
    feedCache(sourceName) {
        this.feeds[sourceName] = feedCacheFor(this.feeds[sourceName], {
            label: `Transit ${sourceName}`,
            file: this.getCacheFilePath(sourceName),
            ttlMs: this.cacheTimeout
        });
        return this.feeds[sourceName];
    }

    isCacheValid(sourceName) {
        return this.feedCache(sourceName).isFresh();
    }

    loadCachedData(sourceName) {
        return this.feedCache(sourceName).read();
    }

    saveCachedData(sourceName, data) {
        return this.feedCache(sourceName).write(data);
    }

    loadFixture(fileName) {
        const raw = fs.readFileSync(path.join(this.fixturesDir, fileName), 'utf8');
        return JSON.parse(raw);
    }

    /**
     * Shared cache + fallback chain for one source (feed-cache.js): cache ->
     * live fetch -> expired cache -> fixture. `fetchFn` returning null means
     * "not configured" and skips straight past the live attempt. Also returns
     * `_ageMs`: the cache file's age (0 for a live reply or a fixture).
     */
    async fetchWithFallback(sourceName, fetchFn, fixtureFileName) {
        if (!this.useFixtures) {
            const { value, source, ageMs } = await loadFeed({
                cache: this.feedCache(sourceName),
                fetch: fetchFn,
                // A cache file that is JSON but not this source's reply (an old {})
                // would show no buses/trains for a whole TTL: refuse it.
                checkCached: (raw) => this.checkBody(sourceName, raw),
                report: reporterFor(this.health, `transit-${sourceName}`),
                parse: (raw) => {
                    if (!isPlainObject(raw)) throw new Error('not an object');
                    return structuredClone(raw); // callers sharing one fetch must not share nested arrays
                }
            });
            if (value) return { ...value, _source: source, _ageMs: ageMs };
        }

        return { ...this.loadFixture(fixtureFileName), _source: 'fixture', _ageMs: 0 };
    }

    // ---- HTTP fetchers ----

    httpGetJson(url) {
        return httpGetJson(url, {
            label: 'Transit API',
            idleTimeoutMs: this.requestTimeout,
            deadlineMs: this.requestTimeout
        });
    }

    fetchBusPredictions() {
        if (!this.busApiKey) return Promise.resolve(null);
        const stopIds = [...new Set(STOPS.bus.map(s => s.stopId))].join(',');
        const routes = STOPS.bus.map(s => s.route).join(',');
        const url = `https://ctabustracker.com/bustime/api/v3/getpredictions?` +
            `key=${encodeURIComponent(this.busApiKey)}&rt=${routes}&stpid=${stopIds}&format=json`;
        return this.httpGetJson(url).then((body) => { this.checkBusBody(body); return body; });
    }

    fetchTrainArrivals() {
        if (!this.trainApiKey) return Promise.resolve(null);
        const url = `https://lapi.transitchicago.com/api/1.0/ttarrivals.aspx?` +
            `key=${encodeURIComponent(this.trainApiKey)}&mapid=${STOPS.rail.mapid}&outputType=JSON`;
        return this.httpGetJson(url).then((body) => { this.checkTrainBody(body); return body; });
    }

    fetchAlerts() {
        const routeParams = ROUTE_IDS_FOR_ALERTS.map(r => `routeid=${encodeURIComponent(r)}`).join('&');
        const url = `https://lapi.transitchicago.com/api/1.0/alerts.aspx?outputType=JSON&activeonly=true&${routeParams}`;
        return this.httpGetJson(url).then((body) => { this.checkAlertsBody(body); return body; });
    }

    // ---- body checks (a 200 reply can still be an error body) ----
    // CTA reports a bad key, a day-limit overrun and similar faults inside a
    // 200 reply. Each check throws on one, so fetchWithFallback keeps the old
    // cache instead of overwriting it with "no buses, no trains". Messages
    // name the feed only: never the key or the request URL.

    /** Run the check for one source ('bus', 'train', 'alerts'); unknown sources pass. */
    checkBody(sourceName, body) {
        const check = {
            bus: (b) => this.checkBusBody(b),
            train: (b) => this.checkTrainBody(b),
            alerts: (b) => this.checkAlertsBody(b)
        }[sourceName];
        if (check) check(body);
    }

    checkBusBody(body) {
        const resp = body && body['bustime-response'];
        if (!isPlainObject(resp)) {
            throw new Error('Transit bus reply is not a bustime-response object');
        }
        const hasPrd = Array.isArray(resp.prd) ? resp.prd.length > 0 : Boolean(resp.prd);
        if (hasPrd) return;
        const faults = asList(resp.error).filter(e =>
            typeof e.msg === 'string' && /key|transaction|limit|invalid|access|unauthor/i.test(e.msg));
        if (faults.length > 0) {
            throw new Error('Transit bus reply is an API error (key or quota)');
        }
    }

    checkTrainBody(body) {
        const ctatt = body && body.ctatt;
        if (!isPlainObject(ctatt)) {
            throw new Error('Transit train reply is not a ctatt object');
        }
        if (ctatt.errCd !== undefined && ctatt.errCd !== null && String(ctatt.errCd) !== '0') {
            throw new Error(`Transit train reply is an API error (errCd ${String(ctatt.errCd).slice(0, 20)})`);
        }
    }

    checkAlertsBody(body) {
        const alerts = body && body.CTAAlerts;
        if (!isPlainObject(alerts)) {
            throw new Error('Transit alerts reply is not a CTAAlerts object');
        }
        if (alerts.ErrorCode !== undefined && alerts.ErrorCode !== null && String(alerts.ErrorCode) !== '0') {
            throw new Error(`Transit alerts reply is an API error (ErrorCode ${String(alerts.ErrorCode).slice(0, 20)})`);
        }
    }

    // ---- parsers (raw CTA shape -> our shape) ----

    /**
     * `ageMinutes`: how old the raw data is (default 0). Countdowns are
     * relative to the fetch, so they are reduced by it; buses that have left
     * are dropped before the sort and slice, so later buses move up.
     */
    parseBusPredictions(raw, ageMinutes = 0) {
        const age = wholeMinutes(ageMinutes);
        const prds = asList(raw && raw['bustime-response'] && raw['bustime-response'].prd);
        return STOPS.bus.map(stopCfg => {
            const arrivals = prds
                .filter(p => p.rt === stopCfg.route && p.stpid === stopCfg.stopId)
                .map(p => {
                    const countdown = parseBusCountdown(p.prdctdn);
                    return {
                        minutes: countdown === null ? null : minutesAfterAge(countdown, age),
                        destination: p.des,
                        isDelayed: p.dly === true || p.dly === 'true'
                    };
                })
                // No numeric countdown (CTA's 'DLY') means no estimate, and an
                // aged one below 0 has left: drop both here, before the sort
                // and slice, so they use no slot.
                .filter(a => a.minutes !== null)
                .sort((a, b) => a.minutes - b.minutes)
                .slice(0, 3);
            return {
                route: stopCfg.route,
                label: stopCfg.label,
                stopId: stopCfg.stopId,
                stopName: stopCfg.stopName,
                walkMinutes: stopCfg.walkMinutes,
                arrivals
            };
        });
    }

    /** `ageMinutes`: as in parseBusPredictions; subtracted from the minutes measured against the reference time. */
    parseTrainArrivals(raw, nowMs, ageMinutes = 0) {
        const age = wholeMinutes(ageMinutes);
        const etas = asList(raw && raw.ctatt && raw.ctatt.eta);
        // Reference time, in order: a finite nowMs, a tmst that parses, the
        // clock. A garbage tmst must not make every minutes NaN (that drops
        // every train and blanks the rail row).
        const tmst = raw && raw.ctatt && raw.ctatt.tmst;
        const tmstMs = typeof tmst === 'string' ? new Date(tmst).getTime() : NaN;
        const now = Number.isFinite(nowMs) ? nowMs : (Number.isFinite(tmstMs) ? tmstMs : Date.now());
        return STOPS.rail.lines.map(lineCfg => {
            const arrivals = etas
                .filter(e => e.rt === lineCfg.route && e.stpId === lineCfg.platformStopId)
                .map(e => {
                    // new Date(null) is the epoch, not NaN, so only parse a
                    // non-empty string; anything else has no usable arrival time.
                    const minutes = typeof e.arrT === 'string' && e.arrT
                        ? Math.round((new Date(e.arrT).getTime() - now) / 60000)
                        : NaN;
                    return {
                        minutes: Number.isFinite(minutes) ? minutesAfterAge(minutes, age) : null,
                        destination: e.destNm,
                        isDelayed: e.isDly === '1',
                        // "Approaching" was true when the data was fetched.
                        isApproaching: age === 0 && e.isApp === '1'
                    };
                })
                // An entry without a usable time would show as NaN (null in
                // JSON) and sort unpredictably, and an aged one below 0 has
                // left; show the good rows instead.
                .filter(a => a.minutes !== null)
                .sort((a, b) => a.minutes - b.minutes)
                .slice(0, 3);
            return {
                route: lineCfg.route,
                label: lineCfg.label,
                rideMinutesToLoop: lineCfg.rideMinutesToLoop,
                arrivals
            };
        });
    }

    parseAlerts(raw) {
        return asList(raw && raw.CTAAlerts && raw.CTAAlerts.Alert)
            // 'special-note' is amenity noise (elevator/escalator outages) —
            // CTA tags these with our routes too since they sit on the line,
            // but they're not something a departure screen should surface.
            .filter(a => a.SeverityCSS !== 'special-note')
            .map(a => {
                const serviceList = asList(a.ImpactedService && a.ImpactedService.Service);
                return {
                    routes: serviceList.map(s => s.ServiceId).filter(Boolean),
                    headline: a.Headline,
                    severity: a.SeverityCSS || 'unknown',
                    isMajor: a.MajorAlert === '1'
                };
            })
            .sort((a, b) => Number(b.isMajor) - Number(a.isMajor))
            .slice(0, 4);
    }

    // ---- public API ----

    async getTransitData() {
        const [busRaw, trainRaw, alertsRaw] = await Promise.all([
            this.fetchWithFallback('bus', () => this.fetchBusPredictions(), 'bus-predictions.json'),
            this.fetchWithFallback('train', () => this.fetchTrainArrivals(), 'train-arrivals.json'),
            this.fetchWithFallback('alerts', () => this.fetchAlerts(), 'alerts.json')
        ]);

        // Countdowns are relative to the fetch: subtract the cache's age.
        const bus = this.parseBusPredictions(busRaw, ageMinutesOf(busRaw._ageMs));
        const rail = this.parseTrainArrivals(trainRaw, undefined, ageMinutesOf(trainRaw._ageMs)); // undefined nowMs: measure against the reply's tmst
        const alerts = this.parseAlerts(alertsRaw);

        const hasAnyArrivals = bus.some(s => s.arrivals.length > 0) || rail.some(l => l.arrivals.length > 0);

        return {
            rail: {
                stationName: STOPS.rail.stationName,
                mapid: STOPS.rail.mapid,
                walkMinutes: STOPS.rail.walkMinutes,
                lines: rail,
                source: trainRaw._source
            },
            bus: {
                stops: bus,
                source: busRaw._source
            },
            alerts,
            hasAnyArrivals,
            _timestamp: Date.now()
        };
    }
}

module.exports = TransitService;
