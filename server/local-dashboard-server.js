#!/usr/bin/env node

const http = require('http');
const { URL } = require('url');
const config = require('./config');
const { computeCodeId } = require('./code-id');
const { generateDashboard, optimizeForEink, createServices } = require('./generate');
const { FeedHealth } = require('./feed-health');
const { FeedAlertState, MIN_FAILURES, feedLabel } = require('./feed-alert');
const { sendDiscordNotification } = require('./notify');
const { DeviceAlertRegistry, DEFAULT_DEVICE_ID } = require('./device-alerts');
const { TrmnlStalenessAlertState } = require('./trmnl-staleness-alert');

// "Dashboard cannot draw": every fresh render failed for 30 minutes AND at
// least 3 times. One Kindle fetch retries 3 times within seconds, so the 3
// alone proves little: in practice the 30 minutes (two failing polls that far
// apart) is what gates the alert.
const RENDER_ALERT_AFTER_MS = 30 * 60 * 1000;
const RENDER_ALERT_MIN_FAILURES = 3;

/**
 * Clean the ?battery= query value for display. Returns the whole number as a
 * string when raw is 1-3 digits and 0-100 ('078' -> '78'); null for anything
 * else ('N/A', '101', '-5', '7.5', ' 50', '50%', '', null).
 */
function batteryLevelFromQuery(raw) {
    if (typeof raw !== 'string' || !/^\d{1,3}$/.test(raw)) return null;
    const n = parseInt(raw, 10);
    return n >= 0 && n <= 100 ? String(n) : null;
}

/**
 * Local HTTP Server for Kindle Dashboard
 *
 * Thin HTTP layer: routing, caching, and battery notifications.
 * Dashboard generation lives in generate.js (shared with the CLI).
 */

/** 125 -> '2h 5m', 45 -> '45m'. */
function formatDuration(minutes) {
    const m = Math.max(0, Math.round(minutes));
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

// Feeds shown on /health, in this order. These are the names the services
// report under (reporterFor / health.report in each *-service.js); a feed added
// there must be added here too, or it will not show on /health.
const HEALTH_FEEDS = ['weather', 'calendar', 'todoist', 'fitness', 'rss',
    'transit-bus', 'transit-train', 'transit-alerts', 'horoscope'];

// ms since the epoch as an ISO string, or null when there is no time.
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

class LocalDashboardServer {
    constructor(options = {}) {
        this.port = options.port || config.PORT;
        this.host = options.host || config.HOST;
        this.cacheEnabled = options.cache !== false;
        this.cacheTimeout = options.cacheTimeout || config.CACHE_TTL_MS;
        this.layout = options.layout || config.DEFAULT_LAYOUT;

        // Which code this process loaded: computed once, never per request, so a
        // process that was not restarted keeps showing its old id on /health.
        // id is null when the files could not be read; /health still answers 200.
        this.codeId = options.codeId ?? computeCodeId();
        // Date.now(), not a bare new Date(): tests replace the clock through Date.now.
        this.startedAt = new Date(Date.now()).toISOString();

        this.imageCache = new Map();
        // Alert state is per-device: a second screen polling this server must
        // not re-arm the first screen's staleness alert. See device-alerts.js.
        this.deviceAlerts = new DeviceAlertRegistry({
            monitored: options.monitoredDevices || config.MONITORED_DEVICES,
            alertConfig: {
                staleThresholdMs: config.STALE_THRESHOLD_MS,
                activeHoursStart: config.ACTIVE_HOURS_START,
                activeHoursEnd: config.ACTIVE_HOURS_END,
                bedtimeSafeLevel: config.BEDTIME_SAFE_LEVEL,
                bedtimeWindowStart: config.BEDTIME_WINDOW_START,
                timezone: config.TIMEZONE
            }
        });
        this.discordWebhookUrl = config.DISCORD_WEBHOOK_URL;
        // `??`, not `||`: a caller passing '' must get the blank, any-caller
        // behavior even when KINDLE_IP is set in the environment; undefined or
        // null means "not given" and falls back to config.
        this.kindleIp = String(options.kindleIp ?? config.KINDLE_IP ?? '').trim();

        // Long-lived services so weather/calendar caches persist across requests
        // Tracks whether each data feed works (feed-health.js); later steps read it.
        // Each report also asks whether the feed has been broken long enough to alert (checkFeedAndNotify).
        this.feedAlerts = new Map(); // feed name -> FeedAlertState, made on first use
        this.feedHealth = new FeedHealth({ onReport: (name, entry) => this.checkFeedAndNotify(name, entry) });
        this.services = createServices({ mockData: false, cacheRoot: options.cacheRoot, health: this.feedHealth });
        // Whether /dashboard can draw a picture at all. A second tracker, not
        // this.feedHealth: that one raises "feed failing" alerts. This one is
        // shown on /health, and only `render` raises an alert (checkRenderAndNotify).
        this.renderAlert = new FeedAlertState({ thresholdMs: RENDER_ALERT_AFTER_MS, minFailures: RENDER_ALERT_MIN_FAILURES });
        this.renderHealth = new FeedHealth({ onReport: (name, entry) => { if (name === 'render') this.checkRenderAndNotify(entry); } });

        // Pi->BYOS leg watchdog — the Kindle-side staleness alert can't see
        // this failure mode (the Kindle keeps polling happily while the Pi
        // serves it an ever-older cached TRMNL screen).
        this.trmnlStaleness = new TrmnlStalenessAlertState({
            thresholdMs: config.TRMNL_STALENESS_THRESHOLD_MS
        });

        // Raised by /next; the Kindle loop polls /api/poke between full
        // fetches and refreshes immediately when this advances (seconds
        // epoch — busybox sh arithmetic is safer below 32 bits).
        this.pokeAt = 0;

        // Raised by /hold: the Kindle keeps its radio on between fetches
        // until this passes (ms epoch), so it can be reached over SSH. With
        // WIFI_BETWEEN_FETCHES=off it's otherwise up ~10s per quarter hour.
        this.wifiHoldUntil = 0;
        // When /hold was set, and when the Kindle last saw an active hold
        // (it only checks right after a fetch). deploy-kindle.sh waits for
        // ack >= set, i.e. the radio is now being held, before copying.
        this.wifiHoldSetAt = 0;
        this.wifiHoldAckAt = 0;
    }

    /**
     * True if the request's TCP peer is the Kindle's configured address.
     * Only the socket's remote address is trusted: never X-Forwarded-For or
     * any other header, which a manual caller could set to anything.
     * Always false when no address is configured or the request has no socket.
     */
    isKindleRequest(req) {
        const remote = req && req.socket && req.socket.remoteAddress;
        if (!remote || !this.kindleIp) return false;
        const strip = (addr) => String(addr).replace(/^::ffff:/i, '');
        return strip(remote) === strip(this.kindleIp);
    }

    /** One startup WARN when any caller can still acknowledge a WiFi hold. */
    warnIfKindleIpUnset() {
        if (this.kindleIp) return;
        this.log('KINDLE_IP is not set, so any caller can acknowledge a WiFi hold (/api/hold); set it in .env to accept only the Kindle', 'WARN');
    }

    log(message, level = 'INFO') {
        const timestamp = new Date().toISOString();
        console.log(`[${timestamp}] [${level}] ${message}`);
    }

    /**
     * After a failed Discord send: say whether the alert will be tried again.
     * Giving up means 3 tries are used, the episode ended, or the time for the
     * alert passed; retries only happen if the condition still holds at the
     * next evaluation.
     */
    logRetry(willRetry) {
        this.log(willRetry
            ? 'Alert not delivered; will retry at the next check if still needed'
            : 'Alert not delivered; not retrying (3 tries used, episode ended, or the time for it passed)', 'WARN');
    }

    /**
     * Send one Discord embed. Success and failure are logged; on failure
     * `onFailed()` (the alert state's sendFailed) says whether it will be tried
     * again, and that is logged too. Never throws: sendDiscordNotification
     * rejects instead.
     */
    sendAlert(embed, onFailed) {
        return sendDiscordNotification(this.discordWebhookUrl, embed).then(() => {
            this.log('Discord notification sent');
        }).catch((err) => {
            this.log(`Discord notification error: ${err.message}`, 'ERROR');
            this.logRetry(onFailed());
        });
    }

    /**
     * Called each time a data feed reports (feed-health.js onReport), which is
     * when we learn something: there is no timer. Sends one alert per outage
     * once the feed has failed for FEED_ALERT_AFTER_MS and at least
     * MIN_FAILURES times (feed-alert.js decides). Does nothing without a webhook.
     */
    checkFeedAndNotify(name, health) {
        if (!this.discordWebhookUrl) return;

        let state = this.feedAlerts.get(name);
        if (!state) {
            const minFailures = Object.prototype.hasOwnProperty.call(MIN_FAILURES, name) ? MIN_FAILURES[name] : undefined;
            state = new FeedAlertState({ thresholdMs: config.FEED_ALERT_AFTER_MS, minFailures });
            this.feedAlerts.set(name, state);
        }

        const decision = state.evaluate(health, Date.now());
        if (!decision.notify) return;

        const label = feedLabel(name);
        const tries = health.failures === 1 ? '1 try' : `${health.failures} tries`;
        const failingFor = formatDuration(decision.failingMinutes);
        const description = Number.isFinite(health.lastOkAt)
            ? `No good reply for **${failingFor}** (${tries}). The screen shows data from **${new Date(health.lastOkAt).toLocaleString('en-US', { timeZone: config.TIMEZONE })}**.`
            : `No good reply for **${failingFor}** (${tries}). The server has had no good reply since it started, so the tile may show sample data.`;

        this.log(`${label} feed failing for ${failingFor} (${tries}) — sending Discord notification`, 'WARN');

        const embed = {
            title: `${label} feed failing`,
            description,
            color: 0xE67E22, // orange, as for the stale screen
            fields: [
                { name: 'Last error', value: health.lastError || 'unknown error', inline: false },
                { name: 'Time', value: new Date(Date.now()).toLocaleString('en-US', { timeZone: config.TIMEZONE }), inline: true }
            ]
        };
        this.sendAlertSafely(embed, () => state.sendFailed(decision.sendId));
    }

    /**
     * Called each time a fresh render is reported (renderHealth onReport).
     * Sends one alert per outage once every render has failed for 30 minutes
     * and at least 3 times (one Kindle fetch retries 3 times within seconds).
     * Does nothing without a webhook.
     */
    checkRenderAndNotify(health) {
        if (!this.discordWebhookUrl) return;

        const decision = this.renderAlert.evaluate(health, Date.now());
        if (!decision.notify) return;

        const tries = health.failures === 1 ? '1 try' : `${health.failures} tries`;
        const failingFor = formatDuration(decision.failingMinutes);
        this.log(`Dashboard cannot draw: every picture failed for ${failingFor} (${tries}) — sending Discord notification`, 'WARN');

        this.sendAlertSafely({
            title: 'Dashboard cannot draw',
            description: `Every picture has failed for **${failingFor}** (${tries}). The Kindle is not getting a new screen.`,
            color: 0xED4245, // red
            fields: [
                { name: 'Last error', value: health.lastError || 'unknown error', inline: false },
                { name: 'Time', value: new Date(Date.now()).toLocaleString('en-US', { timeZone: config.TIMEZONE }), inline: true }
            ]
        }, () => this.renderAlert.sendFailed(decision.sendId));
    }

    /** sendAlert, but a send that throws instead of rejecting is handled like a failed send. */
    sendAlertSafely(embed, onFailed) {
        try {
            this.sendAlert(embed, onFailed);
        } catch (err) {
            this.log(`Discord notification error: ${err && err.message}`, 'ERROR');
            this.logRetry(onFailed());
        }
    }

    checkBatteryAndNotify(device, batteryLevel, chargingStatus) {
        if (!this.discordWebhookUrl) return;
        // Null when this device has no battery alerting — e.g. a screen on a
        // permanent charger, where the warning could never be actionable.
        if (!device.battery) return;

        // Bucketing, charging skip, and re-arm-on-recharge live in
        // BatteryAlertState so they can be tested without the render deps.
        const decision = device.battery.evaluate(batteryLevel, chargingStatus);
        if (!decision.notify) return;

        const { level, critical, severity } = decision;
        const color = critical ? 0xED4245 : 0xFEE75C; // red or yellow

        this.log(`[${device.id}] Battery ${severity.toLowerCase()}: ${level}% — sending Discord notification`, 'WARN');

        this.sendAlert({
            title: `${device.profile.label} Battery ${severity}`,
            description: `Battery at **${level}%**. ${critical ? 'Charge immediately!' : 'Time to charge soon.'}`,
            color,
            fields: [
                { name: 'Device', value: device.profile.label, inline: true },
                { name: 'Battery', value: `${level}%`, inline: true },
                { name: 'Severity', value: severity, inline: true },
                { name: 'Time', value: new Date().toLocaleString('en-US', { timeZone: config.TIMEZONE }), inline: true }
            ]
        }, () => device.battery.sendFailed(decision.sendId));
    }

    checkBedtimeAndNotify(device, batteryLevel, chargingStatus) {
        if (!this.discordWebhookUrl) return;
        if (!device.bedtime) return;

        // Bedtime charge check: once per evening in the window before active
        // hours end, if battery is still low, send a reminder to plug it in
        // before it dies overnight.
        const decision = device.bedtime.evaluate(batteryLevel, chargingStatus, Date.now());
        if (!decision.notify) return;

        const { level } = decision;

        this.log(`[${device.id}] Bedtime check: battery ${level}% below safe overnight level — sending Discord notification`, 'WARN');

        this.sendAlert({
            title: `${device.profile.label} Needs Charging Tonight`,
            description: `Battery at **${level}%** going into the overnight window. It will likely die before morning — put it on the charger tonight.`,
            color: 0xE67E22, // orange
            fields: [
                { name: 'Device', value: device.profile.label, inline: true },
                { name: 'Battery', value: `${level}%`, inline: true },
                { name: 'Safe level', value: `${config.BEDTIME_SAFE_LEVEL}%`, inline: true },
                { name: 'Time', value: new Date().toLocaleString('en-US', { timeZone: config.TIMEZONE }), inline: true }
            ]
        }, () => device.bedtime.sendFailed(decision.sendId, Date.now()));
    }

    /**
     * Runs on a timer (not per-request, since a dead device stops sending
     * requests). Fires once per device that goes quiet during active hours and
     * stays quiet past the threshold; re-arms on that device's next fetch.
     *
     * Walks every monitored device independently — one screen still polling
     * must never vouch for another that has gone dark.
     */
    checkStaleness() {
        if (!this.discordWebhookUrl) return;

        const now = Date.now();
        for (const device of this.deviceAlerts.stalenessWatched()) {
            const decision = device.staleness.evaluate(now);
            if (!decision.notify) continue;

            this.log(`[${device.id}] Silent for ${decision.silentMinutes} min during active hours — sending Discord notification`, 'WARN');

            this.sendAlert({
                title: `${device.profile.label} Silent`,
                description: `No fetch from **${device.profile.label}** in **${decision.silentMinutes} min** during active hours. It may be dead, crashed, or off WiFi.`,
                color: 0xED4245,
                fields: [
                    { name: 'Device', value: device.profile.label, inline: true },
                    { name: 'Silent for', value: `${decision.silentMinutes} min`, inline: true },
                    { name: 'Time', value: new Date().toLocaleString('en-US', { timeZone: config.TIMEZONE }), inline: true }
                ]
            }, () => device.staleness.sendFailed(decision.sendId));
        }
    }

    /**
     * Cache key: only what changes the picture, so junk query parameters
     * cannot cost a render, a Python process and a cache entry each. The
     * Kindle's ?battery=N&charging=N&t=... telemetry is not in it either.
     *
     * - layout: the resolved layout (layoutOverride, from resolveLayout()) if
     *   given, else the ?layout= parameter. Pinning it to the resolved one
     *   matters because TRMNL alternation picks the layout for a bare
     *   `/dashboard`.
     * - grid: only when exactly "true", which is all the renderer reads.
     * - device: only a device with a profile that is not the default device.
     *   The screens are meant to diverge, so a real second device keeps its
     *   own entry; v0, `V0`, no param and any stranger share the bare one.
     *
     * Everything else in the query is dropped. The path stays in the key.
     */
    getCacheKey(url, layoutOverride = null) {
        const parsedUrl = new URL(url, `http://${this.host}:${this.port}`);
        const query = parsedUrl.searchParams;
        const params = new URLSearchParams();

        const layout = layoutOverride || query.get('layout');
        if (layout) params.set('layout', layout);

        if (query.get('grid') === 'true') params.set('grid', 'true');

        const deviceId = this.deviceAlerts.resolveId(query.get('device'));
        if (deviceId !== DEFAULT_DEVICE_ID && this.isDrawnDevice(deviceId)) {
            params.set('device', deviceId);
        }

        params.sort();
        const search = params.toString();
        // Never serve an image across a quarter-hour boundary: the TRMNL
        // clock strip names the quarter, and a poll at :00:30 must not get a
        // render cached at :59:50 (e.g. after a manual /next or a restart).
        const quarter = Math.floor(Date.now() / (15 * 60 * 1000));
        return `${parsedUrl.pathname}${search ? '?' + search : ''}#q${quarter}`;
    }

    /**
     * True for the default device and for any device with a profile (an own
     * key: `constructor` is a valid device id). These are the ids the cache key
     * tells apart and the only ones whose ?battery= is drawn on the screen.
     */
    isDrawnDevice(deviceId) {
        return deviceId === DEFAULT_DEVICE_ID
            || Object.prototype.hasOwnProperty.call(this.deviceAlerts.profiles, deviceId);
    }

    /**
     * Decide which layout to render: an explicit ?layout= always wins;
     * otherwise TRMNL_MODE drives it. 'alternate' flips on a stateless
     * epoch-slot parity (no timers/state to keep in sync across restarts).
     * When TRMNL would be shown, pre-check getFormattedTrmnl() so a
     * down/unconfigured BYOS falls back to the default layout instead of
     * rendering the TRMNL component's placeholder text on the real display.
     */
    async resolveLayout(parsedUrl) {
        const explicit = parsedUrl.searchParams.get('layout');
        if (explicit) return explicit;

        const mode = config.TRMNL_MODE;
        if (mode !== 'only' && mode !== 'alternate') return this.layout;

        let wantsTrmnl = mode === 'only';
        if (mode === 'alternate') {
            const slotMs = config.TRMNL_SLOT_MINUTES * 60000;
            wantsTrmnl = Math.floor(Date.now() / slotMs) % 2 === 0;
        }
        if (!wantsTrmnl) return this.layout;

        const trmnlData = await this.services.trmnl.getFormattedTrmnl();
        this.checkTrmnlStalenessAndNotify(trmnlData);
        if (!trmnlData) {
            this.log('TRMNL_MODE wants the trmnl layout but no screen is available; falling back to default layout', 'WARN');
            return this.layout;
        }
        return 'trmnl';
    }

    /**
     * Pi->BYOS staleness. Evaluated on each poll that wants the trmnl
     * layout; fires once per episode, re-arms on the next good fetch.
     */
    checkTrmnlStalenessAndNotify(trmnlData) {
        if (!this.discordWebhookUrl) return;

        const decision = this.trmnlStaleness.evaluate(trmnlData, Date.now());
        if (!decision.notify) return;

        this.log(`TRMNL screen stale for ${decision.staleMinutes} min — sending Discord notification`, 'WARN');

        const description = decision.hadScreen
            ? `BYOS screen fetches have been failing — the Kindle is showing a screen last fetched **${decision.staleMinutes} min ago**. Check the BYOS container / Mac reachability (\`${config.TRMNL_BASE_URL}\`).`
            : `BYOS screen fetches have been failing for **${decision.staleMinutes} min** and there is no cached screen at all — the Kindle is on the fallback layout. Check the BYOS container / Mac reachability (\`${config.TRMNL_BASE_URL}\`).`;

        this.sendAlert({
            title: 'Kindle Dashboard Screen Stale',
            description,
            color: 0xE67E22, // orange — screen still shows something, unlike device-silent red
            fields: [
                { name: 'Stale for', value: `${decision.staleMinutes} min`, inline: true },
                { name: 'BYOS', value: String(config.TRMNL_BASE_URL), inline: true },
                { name: 'Time', value: new Date().toLocaleString('en-US', { timeZone: config.TIMEZONE }), inline: true }
            ]
        }, () => this.trmnlStaleness.sendFailed(decision.sendId));
    }

    /**
     * Manual "next screen" button (phone-bookmarkable). Advances the BYOS
     * playlist, refreshes the TRMNL disk cache, and drops the rendered-PNG
     * cache — the Kindle then shows the new screen on its next poll.
     */
    async handleNextScreen(req, res) {
        try {
            await this.services.trmnl.forceAdvance();
            this.imageCache.clear();
            this.pokeAt = Math.floor(Date.now() / 1000);
            this.log('Playlist advanced manually via /next');
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Kindle Dashboard</title></head>
<body style="font-family:-apple-system,sans-serif; text-align:center; padding-top:15vh; background:#fff; color:#000;">
<h1 style="font-size:2rem;">Screen advanced &#10003;</h1>
<p style="font-size:1.1rem; color:#444;">The Kindle shows it on its next refresh (within 15 min).</p>
<p style="margin-top:3rem;"><a href="/next" style="display:inline-block; padding:1.2rem 2.5rem; border:3px solid #000; border-radius:8px; text-decoration:none; color:#000; font-size:1.4rem; font-weight:bold;">Next screen &rarr;</a></p>
</body></html>`);
        } catch (error) {
            this.handleError(res, error, 'Failed to advance TRMNL screen');
        }
    }

    /**
     * Keep the Kindle's radio on for ?minutes= (default 30) so it can be
     * reached for a deploy or debugging. Takes effect at its next fetch.
     * deploy-kindle.sh calls this itself.
     */
    handleWifiHold(req, res, parsedUrl) {
        // Missing, empty or non-numeric -> 30. Any number is clamped to [1, 120]
        // (0 and negatives become 1), then rounded down to whole minutes.
        const raw = parsedUrl.searchParams.get('minutes');
        const requested = raw === null || raw.trim() === '' ? NaN : Number(raw);
        const minutes = Number.isNaN(requested) ? 30 : Math.floor(Math.min(Math.max(requested, 1), 120));
        // Extending an already-acknowledged hold stays acknowledged
        if (Date.now() >= this.wifiHoldUntil || this.wifiHoldAckAt < this.wifiHoldSetAt) {
            this.wifiHoldSetAt = Date.now();
        }
        this.wifiHoldUntil = Date.now() + minutes * 60000;
        this.log(`Kindle WiFi hold for ${minutes} min`);
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(`Kindle radio stays on for ${minutes} min, starting at its next fetch (within 15 min).\n`);
    }

    handlePoke(req, res) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(String(this.pokeAt));
    }

    isCacheValid(cacheEntry) {
        if (!this.cacheEnabled || !cacheEntry) return false;
        return Date.now() - cacheEntry.timestamp < this.cacheTimeout;
    }

    /**
     * Generate an e-ink-optimized dashboard PNG buffer.
     * Generation + optimization live in generate.js (shared with the CLI).
     */
    async generateDashboardBuffer(layout, deviceStats = null, showGrid = false) {
        this.log(`Generating dashboard with layout: ${layout}`);

        const { canvas } = await generateDashboard(layout, {
            services: this.services,
            deviceStats,
            showGrid,
            log: (msg, level = 'INFO') => this.log(msg, level)
        });

        const imageBuffer = canvas.toBuffer('image/png', {
            compressionLevel: 9,
            filters: canvas.PNG_FILTER_NONE
        });

        this.log(`Dashboard generated: ${imageBuffer.length} bytes, applying e-ink optimization...`);
        // Unlike `render`, this is reported for every layout: whether Python and
        // Pillow work does not depend on which layout was asked for.
        const optimizedBuffer = await optimizeForEink(imageBuffer, (msg, level = 'INFO') => this.log(msg, level), {
            onResult: ({ ok, reason }) => this.renderHealth.report('optimizer', ok ? { outcome: 'ok' } : { outcome: 'failed', error: reason })
        });
        this.log(`E-ink optimization complete: ${optimizedBuffer.length} bytes`);
        return optimizedBuffer;
    }

    /**
     * Record one fresh render on /health's `render` block, which feeds the
     * "Dashboard cannot draw" alert ("the Kindle is not getting a new screen").
     * That record is the desk Kindle's. Only a request that resolves to the
     * default device counts: no ?device=, `v0` or `V0` (kindle/fetch-dashboard.sh
     * sends none). A kitchen, unknown or invalid device reports nothing, good or
     * bad, so a failing kitchen render cannot raise the desk alert and a good
     * one cannot clear a real outage. If the kitchen screen goes live it gets
     * its own record then.
     *
     * A request with a non-empty ?layout= reports nothing either: the Kindle's
     * 15-minute fetch never sends one (the once-a-night ?layout=night has its
     * own fallback on the Kindle), so a layout opened by hand must not look
     * like a broken wall, and a good one must not hide a broken wall.
     */
    reportRender(parsedUrl, result) {
        if (parsedUrl.searchParams.get('layout')) return;
        if (this.deviceAlerts.resolveId(parsedUrl.searchParams.get('device')) !== DEFAULT_DEVICE_ID) return;
        this.renderHealth.report('render', result);
    }

    async handleDashboardRequest(req, res, parsedUrl) {
        try {
            let resolvedLayout;
            try {
                resolvedLayout = await this.resolveLayout(parsedUrl);
            } catch (error) {
                this.reportRender(parsedUrl, { outcome: 'failed', error });
                throw error;
            }
            const cacheKey = this.getCacheKey(req.url, resolvedLayout);
            const cached = this.imageCache.get(cacheKey);

            // Any fetch at all proves the device is alive, independent of
            // whether it sent battery telemetry — but it only vouches for the
            // device that sent it. A missing ?device= means the desk Kindle,
            // which has always fetched without one.
            const deviceId = this.deviceAlerts.resolveId(parsedUrl.searchParams.get('device'));
            const device = this.deviceAlerts.recordFetch(deviceId, Date.now());

            // Check battery level from the device
            const batteryLevel = parsedUrl.searchParams.get('battery');
            const chargingStatus = parsedUrl.searchParams.get('charging');
            if (batteryLevel) {
                this.checkBatteryAndNotify(device, batteryLevel, chargingStatus);
                this.checkBedtimeAndNotify(device, batteryLevel, chargingStatus);
            }

            // Construct deviceStats from query params. The screen only ever
            // sees a clean 0-100 number: a junk value (gasgauge error text,
            // "N/A") is dropped rather than drawn. So is any number from a
            // device the cache key does not tell apart (a stranger shares the
            // desk Kindle's entry, so its level must not end up in it).
            const screenBatteryLevel = batteryLevelFromQuery(batteryLevel);
            const deviceStats = screenBatteryLevel !== null && this.isDrawnDevice(deviceId) ? {
                battery: { level: screenBatteryLevel, voltage: 'unknown' },
                charging: chargingStatus === '1',
            } : null;

            let imageBuffer;

            // Check cache first. A request that brings a battery level does not
            // use an entry drawn without one: it renders and replaces it. A
            // request without one may use any entry.
            if (this.isCacheValid(cached) && (!deviceStats || cached.withStats)) {
                this.log(`Serving cached dashboard for ${cacheKey}`);
                imageBuffer = cached.buffer;
            } else {
                const showGrid = parsedUrl.searchParams.get('grid') === 'true';

                // Generate new image
                try {
                    imageBuffer = await this.generateDashboardBuffer(resolvedLayout, deviceStats, showGrid);
                } catch (error) {
                    this.reportRender(parsedUrl, { outcome: 'failed', error });
                    throw error;
                }
                this.reportRender(parsedUrl, { outcome: 'ok' });

                // Cache the result
                if (this.cacheEnabled) {
                    this.imageCache.set(cacheKey, {
                        buffer: imageBuffer,
                        timestamp: Date.now(),
                        withStats: deviceStats !== null
                    });
                    this.log(`Cached dashboard for ${cacheKey}`);
                }
            }

            // Set headers for PNG image
            res.writeHead(200, {
                'Content-Type': 'image/png',
                'Content-Length': imageBuffer.length,
                'Cache-Control': `public, max-age=${Math.floor(this.cacheTimeout / 1000)}`,
                'X-Generated-By': 'Kindle Dashboard Server (Local)',
                'X-Optimized-For': 'E-ink Display'
            });

            res.end(imageBuffer);
            this.log(`Served dashboard image: ${imageBuffer.length} bytes`);

        } catch (error) {
            this.handleError(res, error, 'Failed to generate dashboard');
        }
    }

    /**
     * The feeds block of /health: what feed-health.js has recorded, in a fixed
     * order. Reads recorded facts only; it never fetches or calls a service.
     * Horoscope is listed only once it has been reported (it is a spike).
     */
    feedsForHealth() {
        const all = this.feedHealth.all();
        const names = HEALTH_FEEDS.filter((name) => name !== 'horoscope' || name in all);
        const feeds = {};
        for (const name of names) {
            const entry = all[name] || FeedHealth.blank();
            feeds[name] = {
                state: entry.state,
                lastOkAt: iso(entry.lastOkAt),
                failingSince: iso(entry.failingSince),
                failures: entry.failures,
                lastError: entry.lastError
            };
        }
        return feeds;
    }

    /**
     * The render block of /health: can /dashboard draw a picture? Recorded
     * facts only. `ok` means a picture was made, not that its data was live or
     * that the Kindle got the TRMNL screen (the fallback layout renders fine).
     */
    renderForHealth() {
        return this.healthEntry('render');
    }

    /** The optimizer block of /health: did the Pillow pass work, or is the wall unoptimized? */
    optimizerForHealth() {
        return this.healthEntry('optimizer');
    }

    healthEntry(name) {
        const entry = this.renderHealth.get(name);
        return {
            state: entry.state,
            lastOkAt: iso(entry.lastOkAt),
            failingSince: iso(entry.failingSince),
            failures: entry.failures,
            lastError: entry.lastError
        };
    }

    /** The devices block of /health: monitored devices only, never ids typed in a URL. */
    devicesForHealth() {
        const devices = {};
        for (const id of this.deviceAlerts.monitored) {
            const staleness = this.deviceAlerts.get(id).staleness;
            const last = staleness ? staleness.lastFetchAt : null;
            devices[id] = {
                monitored: true,
                lastFetchAt: iso(last)
            };
        }
        return devices;
    }

    handleHealthCheck(req, res) {
        const trmnlMeta = this.services.trmnl.loadMeta();
        const status = {
            status: 'healthy',
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            version: '2.0.0',
            code: { id: this.codeId.id, files: this.codeId.files, startedAt: this.startedAt },
            layout: this.layout,
            cache: {
                enabled: this.cacheEnabled,
                entries: this.imageCache.size,
                timeout: this.cacheTimeout
            },
            trmnl: {
                mode: config.TRMNL_MODE,
                configured: this.services.trmnl.isConfigured(),
                lastScreenFetchedAt: trmnlMeta.fetchedAt ? new Date(trmnlMeta.fetchedAt).toISOString() : null
            },
            // Always HTTP 200 and status 'healthy' whatever the feeds do:
            // kindle/fetch-dashboard.sh gives up on an error from /health, so
            // a failing feed must not blank the wall.
            feeds: this.feedsForHealth(),
            render: this.renderForHealth(),
            optimizer: this.optimizerForHealth(),
            devices: this.devicesForHealth()
        };

        res.writeHead(200, {
            'Content-Type': 'application/json',
            'X-Generated-By': 'Kindle Dashboard Server'
        });

        res.end(JSON.stringify(status, null, 2));
        this.log('Health check requested');
    }

    async handleApiTransit(req, res) {
        try {
            const data = await this.services.transit.getTransitData();
            res.writeHead(200, {
                'Content-Type': 'application/json',
                'X-Generated-By': 'Kindle Dashboard Server'
            });
            res.end(JSON.stringify(data, null, 2));
            this.log('Transit data served');
        } catch (error) {
            this.handleError(res, error, 'Failed to fetch transit data');
        }
    }

    async handleApiJson(res, name, fetchFn) {
        try {
            const data = await fetchFn();
            res.writeHead(200, {
                'Content-Type': 'application/json',
                'X-Generated-By': 'Kindle Dashboard Server'
            });
            res.end(JSON.stringify(data, null, 2));
            this.log(`${name} data served`);
        } catch (error) {
            this.handleError(res, error, `Failed to fetch ${name} data`);
        }
    }

    async getCalendarForApi() {
        const calendar = this.services.calendar;
        const formatted = calendar.formatForDashboard(await calendar.getCalendarData());
        if (formatted.source === 'unavailable' || formatted.source === 'unconfigured') {
            // The BYOS recipes print "Nothing scheduled." for empty lists, which
            // reads as a free day. One entry they print as it is says what is
            // true. Added here only: the service and native layouts never see it.
            const notice = () => [{ time: '', name: 'Calendar unavailable', allDay: false }];
            return { ...formatted, today: notice(), tomorrow: notice(), upcoming: [], _timestamp: Date.now() };
        }
        return { ...formatted, _timestamp: Date.now() };
    }

    handleApiInfo(req, res) {
        const info = {
            title: 'Kindle Dashboard Local Server',
            description: 'HTTP server for generating e-ink optimized dashboard images with weather and flexible layouts',
            version: '2.0.0',
            endpoints: {
                '/dashboard': {
                    method: 'GET',
                    description: 'Generate and serve dashboard PNG image',
                    parameters: {
                        layout: 'string - Layout name (weather, compact, minimal, device)'
                    },
                    example: '/dashboard?layout=weather'
                },
                '/api/transit': {
                    method: 'GET',
                    description: 'CTA bus/train arrivals + alerts near home, Loop-bound (JSON)'
                },
                '/api/todoist': {
                    method: 'GET',
                    description: 'Todoist today + overdue tasks (JSON)'
                },
                '/api/calendar': {
                    method: 'GET',
                    description: 'Calendar events: today / tomorrow / upcoming (JSON)'
                },
                '/api/fitness': {
                    method: 'GET',
                    description: 'FitLocal daily numbers: nutrition, recovery, weight (JSON)'
                },
                '/api/rss': {
                    method: 'GET',
                    description: 'RSS digest headlines from the nightly rss-digest run (JSON)'
                },
                '/api/horoscope': {
                    method: 'GET',
                    description: 'Sun-Times daily horoscope: Moon Alert + configured signs (JSON, spike)'
                },
                '/health': {
                    method: 'GET',
                    description: 'Server health check and status'
                },
                '/api': {
                    method: 'GET',
                    description: 'API information and documentation'
                }
            },
            cache: {
                enabled: this.cacheEnabled,
                timeout_seconds: Math.floor(this.cacheTimeout / 1000)
            },
            default_layout: this.layout
        };

        res.writeHead(200, {
            'Content-Type': 'application/json',
            'X-Generated-By': 'Kindle Dashboard Server'
        });

        res.end(JSON.stringify(info, null, 2));
        this.log('API info requested');
    }

    handle404(req, res) {
        const message = `Not Found: ${req.url}`;
        res.writeHead(404, {
            'Content-Type': 'text/plain',
            'X-Generated-By': 'Kindle Dashboard Server'
        });
        res.end(message);
        this.log(`404 - ${req.url}`, 'WARN');
    }

    handleError(res, error, message = 'Internal Server Error') {
        this.log(`Error: ${message} - ${error.message}`, 'ERROR');

        if (!res.headersSent) {
            res.writeHead(500, {
                'Content-Type': 'application/json',
                'X-Generated-By': 'Kindle Dashboard Server'
            });

            res.end(JSON.stringify({
                error: message,
                details: error.message,
                timestamp: new Date().toISOString()
            }));
        }
    }

    async handleRequest(req, res) {
        try {
            const parsedUrl = new URL(req.url, `http://${this.host}:${this.port}`);
            const pathname = parsedUrl.pathname;

            this.log(`${req.method} ${req.url} - ${req.headers['user-agent'] || 'Unknown'}`);

            // Route requests
            switch (pathname) {
                case '/dashboard':
                case '/dashboard.png':
                    if (req.method === 'GET') {
                        await this.handleDashboardRequest(req, res, parsedUrl);
                    } else {
                        res.writeHead(405, { 'Allow': 'GET' });
                        res.end('Method Not Allowed');
                    }
                    break;

                case '/api/transit':
                    if (req.method === 'GET') {
                        await this.handleApiTransit(req, res);
                    } else {
                        res.writeHead(405, { 'Allow': 'GET' });
                        res.end('Method Not Allowed');
                    }
                    break;

                case '/api/todoist':
                    await this.handleApiJson(res, 'Todoist', () => this.services.todoist.getTodoistData());
                    break;

                case '/api/calendar':
                    await this.handleApiJson(res, 'Calendar', () => this.getCalendarForApi());
                    break;

                case '/api/fitness':
                    await this.handleApiJson(res, 'Fitness', () => this.services.fitness.getFitnessData());
                    break;

                case '/api/rss':
                    await this.handleApiJson(res, 'RSS', () => this.services.rss.getRssData());
                    break;

                case '/api/horoscope':
                    await this.handleApiJson(res, 'Horoscope', () => this.services.horoscope.getHoroscopeData());
                    break;

                case '/next':
                    await this.handleNextScreen(req, res);
                    break;

                case '/api/poke':
                    this.handlePoke(req, res);
                    break;

                case '/hold':
                    this.handleWifiHold(req, res, parsedUrl);
                    break;

                case '/api/hold': {
                    const held = Date.now() < this.wifiHoldUntil;
                    // Only the Kindle's own call proves its radio is held; a manual
                    // request still gets 1/0 but must not acknowledge. With no
                    // KINDLE_IP configured, any caller acknowledges (legacy).
                    if (held && (!this.kindleIp || this.isKindleRequest(req))) this.wifiHoldAckAt = Date.now();
                    res.writeHead(200, { 'Content-Type': 'text/plain' });
                    res.end(held ? '1' : '0');
                    break;
                }

                case '/api/hold/status':
                    res.writeHead(200, { 'Content-Type': 'text/plain' });
                    res.end(Date.now() < this.wifiHoldUntil && this.wifiHoldAckAt >= this.wifiHoldSetAt
                        ? 'acked' : 'waiting');
                    break;

                case '/health':
                    if (req.method === 'GET') {
                        this.handleHealthCheck(req, res);
                    } else {
                        res.writeHead(405, { 'Allow': 'GET' });
                        res.end('Method Not Allowed');
                    }
                    break;

                case '/api':
                case '/':
                    if (req.method === 'GET') {
                        this.handleApiInfo(req, res);
                    } else {
                        res.writeHead(405, { 'Allow': 'GET' });
                        res.end('Method Not Allowed');
                    }
                    break;

                default:
                    this.handle404(req, res);
                    break;
            }
        } catch (error) {
            this.handleError(res, error, 'Request handling failed');
        }
    }

    cleanupCache() {
        const now = Date.now();
        for (const [key, entry] of this.imageCache.entries()) {
            if (now - entry.timestamp > this.cacheTimeout) {
                this.imageCache.delete(key);
            }
        }
    }

    start() {
        const server = http.createServer((req, res) => {
            this.handleRequest(req, res).catch(error => {
                this.handleError(res, error, 'Unhandled request error');
            });
        });

        // Set up cache cleanup interval
        if (this.cacheEnabled) {
            setInterval(() => this.cleanupCache(), this.cacheTimeout);
        }

        // Liveness check: the Kindle dying stops requests, so this has to
        // run on its own timer rather than piggyback on a handler.
        if (this.discordWebhookUrl) {
            setInterval(() => this.checkStaleness(), config.STALE_CHECK_INTERVAL_MS);
        }

        server.listen(this.port, this.host, () => {
            this.log(`🚀 Kindle Dashboard Local Server started`);
            this.log(`📊 Dashboard endpoint: http://${this.host}:${this.port}/dashboard`);
            this.log(`💚 Health check: http://${this.host}:${this.port}/health`);
            this.log(`📋 API info: http://${this.host}:${this.port}/api`);
            this.log(`Code id: ${this.codeId.id === null ? 'unknown' : this.codeId.id}`);
            this.log(`🎨 Default layout: ${this.layout}`);
            this.log(`🗄️  Cache: ${this.cacheEnabled} (${this.cacheTimeout}ms TTL)`);
            this.warnIfKindleIpUnset();
            if (this.discordWebhookUrl) {
                this.log(`🔋 Battery notifications enabled via Discord webhook`);
                this.log(`📡 Staleness alert enabled: threshold ${config.STALE_THRESHOLD_MS / 60000}min, active hours ${config.ACTIVE_HOURS_START}:00-${config.ACTIVE_HOURS_END}:00 ${config.TIMEZONE}`);
            } else {
                this.log(`🔋 Battery/staleness notifications disabled (set DISCORD_WEBHOOK_URL env var to enable)`);
            }
        });

        // Graceful shutdown
        process.on('SIGINT', () => {
            this.log('Received SIGINT, shutting down gracefully...');
            server.close(() => {
                this.log('Server closed');
                process.exit(0);
            });
        });

        return server;
    }
}

// CLI functionality
function main() {
    const args = process.argv.slice(2);

    if (args.includes('--help') || args.includes('-h')) {
        console.log(`
Kindle Dashboard Local Server (v2.0.0)

Usage:
  node local-dashboard-server.js [options]

Options (env vars in server/.env override the built-in defaults):
  --port <number>       Server port (default: PORT env or 3000)
  --host <string>       Server host (default: HOST env or 0.0.0.0)
  --layout <string>     Default layout (default: DEFAULT_LAYOUT env or wild-swiss)
  --no-cache            Disable image caching
  --cache-timeout <ms>  Cache timeout in ms (default: CACHE_TTL_MS env or 60000)
  --help, -h            Show this help

Layouts: run 'npm run generate -- --list' to see all available layouts

Examples:
  node local-dashboard-server.js
  node local-dashboard-server.js --layout weather --no-cache
  node local-dashboard-server.js --cache-timeout 30000

Endpoints:
  GET /dashboard                    # Generate dashboard with default layout
  GET /dashboard?layout=weather     # Generate with specific layout
  GET /health                       # Health check
  GET /api                          # API documentation
        `);
        return;
    }

    // Parse command line arguments
    const options = {};

    for (let i = 0; i < args.length; i++) {
        switch (args[i]) {
            case '--port':
                options.port = parseInt(args[++i]) || config.PORT;
                break;
            case '--host':
                options.host = args[++i] || config.HOST;
                break;
            case '--layout':
                options.layout = args[++i] || config.DEFAULT_LAYOUT;
                break;
            case '--no-cache':
                options.cache = false;
                break;
            case '--cache-timeout':
                options.cacheTimeout = parseInt(args[++i]) || 60000;
                break;
        }
    }

    // Start server
    const server = new LocalDashboardServer(options);
    server.start();
}

// Export for use as module
module.exports = Object.assign(LocalDashboardServer, { batteryLevelFromQuery });

// Run if called directly
if (require.main === module) {
    main();
}
