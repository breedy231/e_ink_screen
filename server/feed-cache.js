'use strict';

const fs = require('fs');
const path = require('path');

/**
 * The cache + fallback chain shared by the Todoist, FitLocal and RSS
 * services: fresh cache -> live fetch -> any cache -> nothing (the service
 * then says "unavailable", or for FitLocal still picks its fixture).
 *
 * The cache file holds the raw body of the last good fetch. It is written
 * through a temp file and a rename, so a power cut leaves the old file or the
 * new one, never half of one.
 */
class FeedCache {
    /**
     * @param {object} options
     * @param {string} options.label  names the feed in log lines ("Todoist")
     * @param {string} options.file   absolute path of the cache file
     * @param {number} options.ttlMs  how long a cache file counts as fresh
     * @param {number} [options.indent]  JSON indent for the file (default: compact)
     */
    constructor({ label, file, ttlMs, indent }) {
        this.label = label;
        this.file = file;
        this.ttlMs = ttlMs;
        this.indent = indent;
        // The shared live fetch while one is running (see loadFeed).
        this.inflight = null;
    }

    /** Milliseconds since the file was written; null with no file. A future mtime counts as 0. */
    ageMs() {
        try {
            return Math.max(0, Date.now() - fs.statSync(this.file).mtimeMs);
        } catch (error) {
            return null;
        }
    }

    isFresh() {
        const age = this.ageMs();
        return age !== null && age < this.ttlMs;
    }

    /** Parsed JSON, or null if the file is missing or not JSON. */
    read() {
        try {
            return JSON.parse(fs.readFileSync(this.file, 'utf8'));
        } catch (error) {
            return null;
        }
    }

    /** Write atomically. Returns false (after one warning) on failure; never throws. */
    write(data) {
        const tmp = `${this.file}.tmp`;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            // fsync before the rename, so a power cut leaves the old file or the new one.
            const fd = fs.openSync(tmp, 'w');
            try {
                fs.writeFileSync(fd, JSON.stringify(data, null, this.indent)); // loops until every byte is written
                fs.fsyncSync(fd);
            } finally {
                fs.closeSync(fd);
            }
            fs.renameSync(tmp, this.file);
            return true;
        } catch (error) {
            console.warn(`Failed to save ${this.label} cache: ${error.message}`);
            try {
                fs.rmSync(tmp, { force: true });
            } catch (cleanupError) {
                // Nothing more to do; the original error was already reported.
            }
            return false;
        }
    }
}

/**
 * @param {object} args
 * @param {FeedCache} args.cache
 * @param {() => Promise<any>} args.fetch   raw body; null = not configured; rejects on failure
 * @param {(raw: any) => any} args.parse    raw -> value; throws on an unusable payload
 * @param {(raw: any) => void} [args.checkCached]  throws if a cached body is unusable
 * @param {(result: object) => void} [args.report]  feed-health reporter (see feed-health.js)
 * @returns {Promise<{value: any, source: 'cache'|'api'|'expired-cache'|null, ageMs: number|null, error: string|null}>}
 *
 * `source: null` (value null) means the caller should use its fixture.
 * `error` is the message of the last failed fetch or parse of a fetched body
 * in this call, else null.
 *
 * `report` gets one result per real run: `cached` for a fresh cache hit,
 * else (for the call that does the fetch) `ok`, `failed` (fetch threw, or the
 * body did not parse) or `unconfigured` (fetch returned null). Calls that
 * share that fetch report nothing more.
 *
 * Concurrent calls on one cache object that miss the fresh cache share one
 * fetch. Each still runs its own `parse` (it may depend on the clock), so
 * callers get separate value objects.
 */
async function loadFeed({ cache, fetch, parse, checkCached, report }) {
    // One report per real run; never lets the bookkeeping break a data request.
    const say = (result) => {
        if (typeof report !== 'function') return;
        try {
            report(result);
        } catch (reportError) {
            // `reportError &&`: a reporter can throw null or undefined.
            console.warn(`${cache.label} health report failed: ${reportError && reportError.message}`);
        }
    };

    const fromCache = () => {
        const raw = cache.read();
        if (raw === null) return null;
        try {
            if (checkCached) checkCached(raw);
            return parse(raw);
        } catch (error) {
            console.warn(`${cache.label} cache payload unusable: ${error.message}`);
            return null;
        }
    };

    const age = cache.ageMs();
    if (age !== null && age < cache.ttlMs) {
        const value = fromCache();
        if (value) {
            say({ outcome: 'cached', ageMs: age });
            return { value, source: 'cache', ageMs: age, error: null };
        }
    }

    let shared = cache.inflight;
    const leader = !shared;
    if (leader) {
        shared = cache.inflight = (async () => {
            let body;
            try {
                body = await fetch();
            } catch (fetchError) {
                console.warn(`${cache.label} fetch failed: ${fetchError.message}`);
                say({ outcome: 'failed', error: fetchError });
                return { body: null, error: fetchError.message };
            }
            if (!body) {
                say({ outcome: 'unconfigured' });
                return { body: null, error: null };
            }
            // Parse first: a payload that fails to parse must never reach the cache.
            try {
                parse(body);
            } catch (parseError) {
                console.warn(`${cache.label} payload unusable: ${parseError.message}`);
                say({ outcome: 'failed', error: parseError });
                return { body: null, error: parseError.message };
            }
            cache.write(body);
            say({ outcome: 'ok' });
            return { body, error: null };
        })().finally(() => {
            cache.inflight = null;
        });
    }

    const result = await shared;
    let error = result.error;
    if (result.body !== null) {
        try {
            return { value: parse(result.body), source: 'api', ageMs: 0, error: null };
        } catch (parseError) {
            // The leader's own parse passed; this call's clock disagreed. Treat as unusable.
            if (!leader) console.warn(`${cache.label} payload unusable: ${parseError.message}`);
            error = parseError.message;
        }
    }

    const value = fromCache();
    if (value) return { value, source: 'expired-cache', ageMs: cache.ageMs(), error };
    return { value: null, source: null, ageMs: null, error };
}

/**
 * `current` if it still matches file and TTL, else a new FeedCache (tests change cacheDir/TTL after construction).
 *
 * @param {FeedCache | null | undefined} current
 * @param {{ label: string, file: string, ttlMs: number, indent?: number }} options
 * @returns {FeedCache}
 */
function feedCacheFor(current, { label, file, ttlMs, indent }) {
    if (current && current.file === file && current.ttlMs === ttlMs && current.indent === indent) return current;
    return new FeedCache({ label, file, ttlMs, indent });
}

module.exports = { FeedCache, loadFeed, feedCacheFor };
