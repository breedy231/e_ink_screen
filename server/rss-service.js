#!/usr/bin/env node

const { httpGetJson } = require('./http-get');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { feedCacheFor, loadFeed } = require('./feed-cache');
const { reporterFor } = require('./feed-health');

/**
 * RSS Service Module — headlines from the rss-digest pipeline's
 * last_digest.json, served by its http.server on the Mac (plain HTTP,
 * LAN). The digest regenerates nightly at 17:00 CT, so "stale" here is
 * normal for most of the day — `generated` ships through so the recipe
 * can show data age. Same cache + fallback chain as transit-service.js, but
 * the last step is a "Digest unavailable" placeholder, never sample stories
 * (the fixture is served only with `useFixtures`, for mock previews).
 */

const MAX_THEMES = 4;
const MAX_ITEMS_PER_THEME = 3;
// One missed 17:00 run is normal; a digest older than this means the job stopped.
const MAX_DIGEST_AGE_MS = 48 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The reply when there is no digest address, or the fetch failed and no cache
 * can be used. Shaped so the BYOS RSS recipes, unmodified, say so: every size
 * prints the theme titles, and the two counts are only printed (so '?' is
 * safe, where an empty digest would read as "0 more stories").
 */
function unavailableData() {
    return {
        generated: null,
        lead: null,
        themes: [{ title: 'Digest unavailable', summary: '', items: [] }],
        alsoCount: '?',
        watchCount: '?'
    };
}

class RssService {
    constructor(options = {}) {
        this.digestUrl = options.digestUrl || config.RSS_DIGEST_URL;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.fixturesDir = options.fixturesDir || path.join(__dirname, 'fixtures', 'rss');
        this.cacheTimeout = options.cacheTimeout || config.RSS_CACHE_TTL_MS;
        this.requestTimeout = options.requestTimeout || 10000;
        this.useFixtures = options.useFixtures || false;
        this.health = options.health || null; // FeedHealth (feed-health.js); none = report nothing
        this.now = options.now || Date.now; // clock for the digest-age check (tests pass a fixed one)

        // The cache folder is created on first write (FeedCache.write), not here,
        // so constructing a service touches nothing on disk.
    }

    getCacheFilePath() {
        return path.join(this.cacheDir, 'rss_cache.json');
    }

    /** The shared cache + fallback chain's cache object; rebuilt if the path or TTL changed. */
    feedCache() {
        this.feed = feedCacheFor(this.feed, { label: 'RSS', file: this.getCacheFilePath(), ttlMs: this.cacheTimeout });
        return this.feed;
    }

    isCacheValid() {
        return this.feedCache().isFresh();
    }

    loadCachedData() {
        return this.feedCache().read();
    }

    saveCachedData(data) {
        return this.feedCache().write(data);
    }

    loadFixture() {
        const raw = fs.readFileSync(path.join(this.fixturesDir, 'digest.json'), 'utf8');
        return JSON.parse(raw);
    }

    /**
     * Resolves with the raw digest, null when no URL is configured, and
     * rejects on a non-200, bad JSON, or a body without a `themes` array.
     */
    async fetchDigest() {
        if (!this.digestUrl) return null;
        const body = await httpGetJson(this.digestUrl, {
            label: 'RSS digest',
            idleTimeoutMs: this.requestTimeout
        });
        // A 200 without a themes array (`{}`, an error object, `null`) is a
        // failed fetch, so the chain falls back to the cache instead of
        // overwriting it. `{ themes: [] }` is a real empty digest: valid.
        if (body === null || typeof body !== 'object' || !Array.isArray(body.themes)) {
            throw new Error('RSS digest has no themes array');
        }
        return body;
    }

    parseDigest(raw) {
        const objects = (list) => (Array.isArray(list) ? list : []).filter(x => x && typeof x === 'object');
        // Junk entries are dropped before the caps so they don't use up slots.
        const themes = objects(raw && raw.themes)
            .slice(0, MAX_THEMES)
            .map(t => ({
                title: t.title,
                summary: t.summary,
                items: objects(t.items).slice(0, MAX_ITEMS_PER_THEME).map(i => ({
                    feed: i.feed,
                    title: i.title
                }))
            }));

        return {
            generated: (raw && raw.generated) || null,
            lead: (raw && raw.lead) || null,
            themes,
            watchCount: Array.isArray(raw && raw.videos) ? raw.videos.length : 0,
            alsoCount: Array.isArray(raw && raw.also) ? raw.also.length : 0
        };
    }

    /**
     * Whole days (at least 2) when the digest's `generated` is more than 48 h
     * before now, else null. `generated` is local time without a zone, and the
     * Mac and the Pi are both in Chicago. Missing, unreadable or future: not old.
     */
    digestAgeDays(generated) {
        if (typeof generated !== 'string') return null;
        const made = Date.parse(generated);
        if (!Number.isFinite(made)) return null;
        const age = this.now() - made;
        return age > MAX_DIGEST_AGE_MS ? Math.floor(age / DAY_MS) : null;
    }

    async getRssData() {
        if (!this.useFixtures) {
            // A live fetch that works but returns a weeks-old digest is a broken
            // feed (the Mac's job stopped, its web server did not). loadFeed only
            // reports `ok`, so remember the fetched body's `generated` and turn
            // that one report into a failure. Data and caching are untouched.
            const reportTo = reporterFor(this.health, 'rss');
            let fetchedGenerated = null;
            const { value, source } = await loadFeed({
                cache: this.feedCache(),
                fetch: async () => {
                    const body = await this.fetchDigest();
                    fetchedGenerated = body && body.generated;
                    return body;
                },
                parse: (raw) => this.parseDigest(raw),
                report: reportTo && ((/** @type {any} */ result) => {
                    const days = result && result.outcome === 'ok' ? this.digestAgeDays(fetchedGenerated) : null;
                    reportTo(days === null ? result : { outcome: 'failed', error: `digest is ${days} days old` });
                }),
                checkCached: (raw) => {
                    // A cache file without a themes array (an old `{}`) is not a digest.
                    if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.themes)) {
                        throw new Error('RSS digest has no themes array');
                    }
                }
            });
            if (value) return { ...value, source, _timestamp: Date.now() };
            return { ...unavailableData(), source: 'unavailable', _timestamp: Date.now() };
        }

        return { ...this.parseDigest(this.loadFixture()), source: 'fixture', _timestamp: Date.now() };
    }
}

module.exports = RssService;
