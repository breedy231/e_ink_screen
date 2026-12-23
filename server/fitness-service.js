#!/usr/bin/env node

const https = require('https');
const fs = require('fs');
const path = require('path');
const config = require('./config');

/**
 * Fitness Service Module — daily numbers from the FitLocal prod API
 * (Fly.io, auto-stop machines: first hit after idle takes ~10s to wake,
 * hence the generous request timeout).
 *
 * Sources: /goals/daily-nutrition (targets + today's intake),
 * /recovery-summary (per-muscle recoveryPct), /health-snapshots (latest
 * bodyWeightKg — rows can lag by months, so the date ships with the
 * number). Same cache + fallback chain as transit-service.js; no API key
 * configured means fixtures. A 200 reply missing its expected field counts
 * as a failed fetch, so the cache is kept.
 */

/**
 * A usable body weight: a number, or a numeric string, that is finite and > 0.
 * Returns it as a number, else null. Booleans, arrays and objects are rejected
 * (Number(true) is 1, Number([80]) is 80) so they can't pass as a weight.
 */
function positiveFiniteNumber(v) {
    if (typeof v !== 'number' && typeof v !== 'string') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
}

/** Throw unless body is a non-null, non-array object. */
function requireObject(body, endpoint) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw new Error(`FitLocal ${endpoint} returned an unexpected body`);
    }
}

class FitnessService {
    constructor(options = {}) {
        this.apiUrl = options.apiUrl || config.FITLOCAL_API_URL;
        this.apiKey = options.apiKey || config.FITLOCAL_API_KEY;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.fixturesDir = options.fixturesDir || path.join(__dirname, 'fixtures', 'fitness');
        this.cacheTimeout = options.cacheTimeout || config.FITLOCAL_CACHE_TTL_MS;
        this.requestTimeout = options.requestTimeout || 30000;
        this.useFixtures = options.useFixtures || false;

        // The cache folder is created on first write (ensureCacheDir), not here,
        // so constructing a service touches nothing on disk.
    }

    /** Create the cache folder right before a write; constructors never do. */
    ensureCacheDir() {
        fs.mkdirSync(this.cacheDir, { recursive: true });
    }

    getCacheFilePath() {
        return path.join(this.cacheDir, 'fitness_cache.json');
    }

    isCacheValid() {
        try {
            const stat = fs.statSync(this.getCacheFilePath());
            return (Date.now() - stat.mtimeMs) < this.cacheTimeout;
        } catch (error) {
            return false;
        }
    }

    loadCachedData() {
        try {
            return JSON.parse(fs.readFileSync(this.getCacheFilePath(), 'utf8'));
        } catch (error) {
            return null;
        }
    }

    saveCachedData(data) {
        try {
            this.ensureCacheDir();
            fs.writeFileSync(this.getCacheFilePath(), JSON.stringify(data));
        } catch (error) {
            console.warn(`Failed to save fitness cache: ${error.message}`);
        }
    }

    loadFixture() {
        const raw = fs.readFileSync(path.join(this.fixturesDir, 'fitlocal.json'), 'utf8');
        return JSON.parse(raw);
    }

    httpGetJson(urlPath) {
        return new Promise((resolve, reject) => {
            const req = https.get(`${this.apiUrl}${urlPath}`, {
                timeout: this.requestTimeout,
                headers: { Authorization: `Bearer ${this.apiKey}` }
            }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    reject(new Error(`FitLocal API returned HTTP ${res.statusCode}`));
                    return;
                }
                let data = '';
                res.on('data', (chunk) => { data += chunk; });
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(data));
                    } catch (error) {
                        reject(new Error(`Failed to parse FitLocal response: ${error.message}`));
                    }
                });
            });
            req.on('timeout', () => req.destroy(new Error('FitLocal API request timed out')));
            req.on('error', (error) => reject(new Error(`FitLocal API request failed: ${error.message}`)));
        });
    }

    async fetchAll() {
        if (!this.apiKey) return null;
        const [nutrition, recovery, snapshots] = await Promise.all([
            this.httpGetJson('/goals/daily-nutrition'),
            this.httpGetJson('/recovery-summary'),
            this.httpGetJson('/health-snapshots')
        ]);
        // A 200 whose body lacks the expected field (or has it in the wrong shape) is a failed fetch: throwing
        // here sends getFitnessData() to the cache, so a good cache is never
        // overwritten. A real empty answer (`muscles: []`, `[]` snapshots) still passes.
        requireObject(nutrition, '/goals/daily-nutrition');
        requireObject(recovery, '/recovery-summary');
        if (!Array.isArray(recovery.muscles)) {
            throw new Error('FitLocal /recovery-summary returned no muscles array');
        }
        if (!Array.isArray(snapshots)) {
            throw new Error('FitLocal /health-snapshots returned an unexpected body');
        }
        // Keep only what we render — /health-snapshots is ~350 rows and
        // this raw blob gets cached to disk.
        const weighted = snapshots
            .filter(r => r && typeof r === 'object' && positiveFiniteNumber(r.bodyWeightKg) !== null)
            .sort((a, b) => String(a.date).localeCompare(String(b.date)));
        const latest = weighted[weighted.length - 1] || null;
        return {
            nutrition,
            recovery,
            latestSnapshot: latest
                ? { date: latest.date, bodyWeightKg: positiveFiniteNumber(latest.bodyWeightKg) }
                : null
        };
    }

    parseData(raw) {
        const n = (raw && raw.nutrition) || {};
        const rawMuscles = raw && raw.recovery && Array.isArray(raw.recovery.muscles)
            ? raw.recovery.muscles.filter(m => m && typeof m === 'object')
            : [];
        // An entry with no usable recoveryPct is dropped from the list, but it
        // still means "recovery unknown", so it blocks fullyRecovered (the old
        // NaN did the same by failing `>= 100`).
        const hasUnknown = rawMuscles.some(m => !Number.isFinite(m.recoveryPct));
        const muscles = rawMuscles
            .filter(m => Number.isFinite(m.recoveryPct))
            .map(m => ({ muscle: m.name, pct: Math.round(m.recoveryPct) }))
            .sort((a, b) => a.pct - b.pct);
        const snap = raw && raw.latestSnapshot;
        // Old cache files and fixtures never went through fetchAll's filter,
        // so a bad weight is re-checked here: null hides it, never "NaN lb".
        const kg = snap && typeof snap === 'object' ? positiveFiniteNumber(snap.bodyWeightKg) : null;

        return {
            weight: kg === null ? null : {
                lb: Math.round(kg * 2.2046 * 10) / 10,
                date: snap.date
            },
            nutrition: {
                date: n.date || null,
                isStale: n.isStale === true,
                isInCut: n.isInCut === true,
                calories: n.calories || { current: 0, target: 0 },
                protein: n.protein || { current: 0, target: 0 }
            },
            // Least-recovered first — that's the "don't train this" signal.
            recovery: muscles,
            fullyRecovered: !hasUnknown && muscles.length > 0 && muscles.every(m => m.pct >= 100)
        };
    }

    /** parseData that returns null instead of throwing on a malformed payload. */
    tryParse(raw, label) {
        try {
            return this.parseData(raw);
        } catch (error) {
            console.warn(`FitLocal ${label} payload unusable: ${error.message}`);
            return null;
        }
    }

    async getFitnessData() {
        let raw;
        let parsed;
        if (!this.useFixtures && this.isCacheValid()) {
            raw = this.loadCachedData();
            parsed = raw && this.tryParse(raw, 'cache');
            if (parsed) return { ...parsed, source: 'cache', _timestamp: Date.now() };
        }

        if (!this.useFixtures) {
            try {
                raw = await this.fetchAll();
                if (raw) {
                    // Parse first: a payload that fails to parse must never reach the cache.
                    parsed = this.parseData(raw);
                    this.saveCachedData(raw);
                    return { ...parsed, source: 'api', _timestamp: Date.now() };
                }
            } catch (error) {
                console.warn(`FitLocal API failed: ${error.message}`);
            }

            raw = this.loadCachedData();
            parsed = raw && this.tryParse(raw, 'expired-cache');
            if (parsed) return { ...parsed, source: 'expired-cache', _timestamp: Date.now() };
        }

        return { ...this.parseData(this.loadFixture()), source: 'fixture', _timestamp: Date.now() };
    }
}

module.exports = FitnessService;
