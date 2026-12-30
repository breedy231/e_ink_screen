#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { createCanvas } = require('canvas');
const config = require('./config');
const { httpGet, httpGetJson } = require('./http-get');

/**
 * TRMNL Service Module
 *
 * Polls a self-hosted TRMNL BYOS server (e.g. usetrmnl/byos_laravel) the
 * same way the real TRMNL firmware would: GET /api/display with ID/
 * Access-Token headers, then download the returned image_url. The fetched
 * screen is cached to disk so a slow/down BYOS never blocks a dashboard
 * request.
 */

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const NEGATIVE_CACHE_MS = 30 * 1000; // avoid double-hitting a down BYOS per request

class TrmnlService {
    constructor(options = {}) {
        this.baseUrl = options.baseUrl || config.TRMNL_BASE_URL;
        this.deviceMac = options.deviceMac || config.TRMNL_DEVICE_MAC;
        this.apiKey = options.apiKey || config.TRMNL_API_KEY;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache', 'trmnl');
        this.cacheTimeout = options.cacheTimeout || config.TRMNL_CACHE_TTL_MS;
        // How long a dashboard request waits on BYOS before serving the
        // previous screen. The fetch itself keeps going for up to
        // renderTimeout: BYOS renders mashups synchronously (60-90s of
        // headless Chromium), so a 15s cap alone dropped ~1 in 4 fetches and
        // tripped the staleness alert while the Mac was perfectly healthy.
        this.requestTimeout = options.requestTimeout || 15000;
        this.renderTimeout = options.renderTimeout || 120000;
        // Socket idle timeout for the PNG download, once BYOS has finished rendering.
        this.imageTimeout = options.imageTimeout || 15000;
        this._inflight = null;
        this._advancing = null;
        this.mockData = options.mockData || false;

        this._lastFailureAt = 0;

        // The cache folder is created on first write (ensureCacheDir), not here,
        // so constructing a service touches nothing on disk.
    }

    /** Create the cache folder right before a write; constructors never do. */
    ensureCacheDir() {
        fs.mkdirSync(this.cacheDir, { recursive: true });
    }

    isConfigured() {
        return Boolean(this.baseUrl && this.deviceMac && this.apiKey);
    }

    getScreenPath() {
        return path.join(this.cacheDir, 'screen.png');
    }

    getMetaPath() {
        return path.join(this.cacheDir, 'screen.meta.json');
    }

    isCacheValid() {
        try {
            const stat = fs.statSync(this.getScreenPath());
            return (Date.now() - stat.mtimeMs) < this.cacheTimeout;
        } catch (error) {
            return false;
        }
    }

    hasCache() {
        return fs.existsSync(this.getScreenPath());
    }

    saveMeta(meta) {
        try {
            this.ensureCacheDir();
            fs.writeFileSync(this.getMetaPath(), JSON.stringify(meta));
        } catch (error) {
            console.warn(`Failed to save TRMNL meta: ${error.message}`);
        }
    }

    loadMeta() {
        try {
            return JSON.parse(fs.readFileSync(this.getMetaPath(), 'utf8'));
        } catch (error) {
            return {};
        }
    }

    /**
     * GET <baseUrl>/api/display — the same contract the TRMNL firmware
     * uses. Response fields of interest: image_url (absolute or relative),
     * refresh_rate.
     */
    async fetchDisplayJson(timeoutMs = this.requestTimeout) {
        // BYOS stays silent while it renders, so idle and deadline are both
        // the full timeout (renderTimeout is 120s).
        return httpGetJson(new URL('/api/display', this.baseUrl), {
            label: 'TRMNL display API',
            headers: {
                ID: this.deviceMac,
                'Access-Token': this.apiKey
            },
            idleTimeoutMs: timeoutMs,
            deadlineMs: timeoutMs
        });
    }

    /**
     * Download image_url to a temp file, verify it's a PNG, then atomically
     * rename over the previous cache — a bad/partial download must never
     * clobber a good cached screen.
     */
    async downloadImage(imageUrl) {
        const resolvedUrl = new URL(imageUrl, this.baseUrl);
        const tempPath = `${this.getScreenPath()}.tmp`;

        const buffer = await httpGet(resolvedUrl, {
            label: 'TRMNL image download',
            idleTimeoutMs: this.imageTimeout,
            deadlineMs: 4 * this.imageTimeout
        });

        if (!buffer.subarray(0, 8).equals(PNG_MAGIC)) {
            throw new Error('TRMNL image is not PNG (BYOS may be serving BMP — see TRMNL_SETUP.md)');
        }

        this.ensureCacheDir();
        fs.writeFileSync(tempPath, buffer);
        fs.renameSync(tempPath, this.getScreenPath());
        return this.getScreenPath();
    }

    /**
     * Placeholder screen for --mock/tests — no network.
     */
    getMockScreen() {
        const width = 800;
        const height = 480;
        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, width - 4, height - 4);
        ctx.fillStyle = '#000000';
        ctx.font = 'bold 48px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('TRMNL (mock)', width / 2, height / 2);

        const mockPath = path.join(this.cacheDir, 'mock-screen.png');
        this.ensureCacheDir();
        fs.writeFileSync(mockPath, canvas.toBuffer('image/png'));

        return {
            imagePath: mockPath,
            width,
            height,
            source: 'mock'
        };
    }

    /**
     * Manually step the playlist forward one screen: hit /api/display now
     * (BYOS advances on every authenticated poll), download the new image,
     * and refresh the disk cache so the next Kindle poll serves it without
     * waiting out TRMNL_CACHE_TTL_MS. BYOS renders mashups synchronously
     * (60-90s of headless Chromium), hence the long timeout.
     */
    forceAdvance() {
        if (this.mockData || !this.isConfigured()) {
            return Promise.reject(new Error('TRMNL is not configured'));
        }

        // Taps that overlap share one advance: a second BYOS call would move
        // the playlist on twice.
        if (this._advancing) {
            return this._advancing;
        }

        // The async body runs up to its first await synchronously, so with
        // nothing running startFetch() registers _inflight before this returns.
        const advancing = (async () => {
            // Let a background fetch finish first, or BYOS advances twice. A
            // poll may start another while we wait, so look again each time.
            while (this._inflight) {
                await this._inflight.catch(() => {});
            }
            return this.startFetch();
        })();
        this._advancing = advancing;

        const clear = () => {
            if (this._advancing === advancing) {
                this._advancing = null;
            }
        };
        advancing.then(clear, clear);

        return advancing;
    }

    /**
     * Fetch the current TRMNL screen with a fallback chain:
     * mock -> unconfigured=null -> fresh cache -> API -> expired cache -> null.
     * Never fabricates content for the real display — the caller falls
     * back to the default layout when this resolves to null.
     */
    async getFormattedTrmnl() {
        if (this.mockData) {
            return this.getMockScreen();
        }

        if (!this.isConfigured()) {
            console.warn('TrmnlService: TRMNL_BASE_URL/DEVICE_MAC/API_KEY not fully configured; skipping');
            return null;
        }

        if (this.isCacheValid()) {
            return { imagePath: this.getScreenPath(), ...this.loadMeta(), source: 'cache' };
        }

        // Short negative memo so a down BYOS isn't re-hit on every request.
        if (Date.now() - this._lastFailureAt < NEGATIVE_CACHE_MS && this.hasCache()) {
            return { imagePath: this.getScreenPath(), ...this.loadMeta(), source: 'expired-cache' };
        }

        // A previous request's fetch is still rendering — don't wait on it
        // again (resolveLayout and the component each call this per poll).
        if (this._inflight && this.hasCache()) {
            return { imagePath: this.getScreenPath(), ...this.loadMeta(), source: 'expired-cache' };
        }

        const fetch = this._inflight || this.startFetch();
        let timer;
        const waited = new Promise((resolve) => {
            timer = setTimeout(() => resolve('pending'), this.requestTimeout);
        });

        try {
            const result = await Promise.race([fetch, waited]);
            if (result !== 'pending') {
                return result;
            }
            console.warn(`TrmnlService: BYOS still rendering after ${this.requestTimeout}ms; serving previous screen, fetch continues in background`);
        } catch (error) {
            // startFetch() already logged and memoed the failure.
        } finally {
            clearTimeout(timer);
        }

        if (this.hasCache()) {
            return { imagePath: this.getScreenPath(), ...this.loadMeta(), source: 'expired-cache' };
        }

        return null;
    }

    /**
     * One BYOS fetch at a time, allowed the full renderTimeout. Updates the
     * disk cache when it lands, even if the request that started it has
     * already given up and served the old screen.
     */
    startFetch() {
        const fetching = (async () => {
            const display = await this.fetchDisplayJson(this.renderTimeout);
            if (!display.image_url) {
                throw new Error('TRMNL display response missing image_url');
            }

            await this.downloadImage(display.image_url);

            const meta = { refreshRate: display.refresh_rate || null, fetchedAt: Date.now() };
            this.saveMeta(meta);
            this._lastFailureAt = 0;

            return { imagePath: this.getScreenPath(), ...meta, source: 'api' };
        })();
        this._inflight = fetching;

        fetching
            .catch((error) => {
                console.warn(`TrmnlService: fetch failed: ${error.message}`);
                this._lastFailureAt = Date.now();
            })
            .finally(() => {
                // Only clear our own entry; a newer fetch may have replaced it.
                if (this._inflight === fetching) {
                    this._inflight = null;
                }
            });

        return fetching;
    }
}

module.exports = TrmnlService;
