#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

/**
 * Central configuration — the single place environment-specific values live.
 *
 * Every value can be overridden via environment variables. On the Pi, the
 * systemd unit loads them from server/.env (EnvironmentFile=); locally,
 * export them in your shell. No dotenv dependency needed.
 */

function resolvePythonBin() {
    if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
    // pi/setup-auto-deploy.sh creates the venv at <repo>/venv;
    // test_env is the legacy dev-machine location.
    const candidates = [
        path.join(__dirname, '..', 'venv', 'bin', 'python3'),
        path.join(__dirname, '..', 'test_env', 'bin', 'python3')
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
    }
    return 'python3';
}

/**
 * Read an integer setting where 0 is a real value (an hour, a percentage).
 * `parseInt(x, 10) || fallback` would turn 0 into the fallback, so this
 * returns the number only when `raw` is a whole number inside [min, max]
 * and `fallback` for anything else (unset, empty, 'abc', '9abc', '7.5', out of range).
 */
function intInRange(raw, fallback, min, max) {
    const text = String(raw ?? '').trim();
    if (!/^-?\d+$/.test(text)) return fallback;
    const n = parseInt(text, 10);
    return n >= min && n <= max ? n : fallback;
}

module.exports = {
    // HTTP server
    PORT: parseInt(process.env.PORT, 10) || 3000,
    // 0.0.0.0 so the Kindle can reach the server over the LAN;
    // set HOST=localhost to restrict to loopback.
    HOST: process.env.HOST || '0.0.0.0',
    DEFAULT_LAYOUT: process.env.DEFAULT_LAYOUT || 'wild-swiss',
    CACHE_TTL_MS: parseInt(process.env.CACHE_TTL_MS, 10) || 60000,

    // Location & time
    TIMEZONE: process.env.TIMEZONE || 'America/Chicago',
    LATITUDE: parseFloat(process.env.LATITUDE) || 41.8781,   // Chicago
    LONGITUDE: parseFloat(process.env.LONGITUDE) || -87.6298,

    // Staleness alert — must match kindle/config/dashboard.conf's
    // ACTIVE_HOURS_START/END or this will false-alarm at the edges of the day.
    STALE_THRESHOLD_MS: parseInt(process.env.STALE_THRESHOLD_MS, 10) || 45 * 60 * 1000,
    STALE_CHECK_INTERVAL_MS: parseInt(process.env.STALE_CHECK_INTERVAL_MS, 10) || 5 * 60 * 1000,
    // ACTIVE_HOURS_START accepts 0-23 (0 = midnight); out-of-range or non-numeric
    // values fall back to 7 instead of being used as-is.
    ACTIVE_HOURS_START: intInRange(process.env.ACTIVE_HOURS_START, 7, 0, 23),
    ACTIVE_HOURS_END: parseInt(process.env.ACTIVE_HOURS_END, 10) || 22,

    // Bedtime low-battery alert — fires once per evening if battery is below
    // safeLevel (default 40%) during the bedtime window (default one hour before
    // active hours end, e.g. 21:00-22:00). The window end is ACTIVE_HOURS_END.
    // BEDTIME_SAFE_LEVEL accepts 0-100 and BEDTIME_WINDOW_START 0-23. At 0 the
    // alert only fires when the battery reads exactly 0% (bedtime-alert.js
    // compares `level > safeLevel`), so it is effectively off.
    BEDTIME_SAFE_LEVEL: intInRange(process.env.BEDTIME_SAFE_LEVEL, 40, 0, 100),
    BEDTIME_WINDOW_START: intInRange(process.env.BEDTIME_WINDOW_START, 21, 0, 23),

    // Which devices raise alerts. Comma-separated ids from DEVICE_PROFILES in
    // device-alerts.js ('v0', 'kitchen'). This is DEPLOYMENT state, not
    // capability — add 'kitchen' only once that screen is actually polling, or
    // it will go stale immediately and alert every check interval.
    MONITORED_DEVICES: (process.env.MONITORED_DEVICES || 'v0')
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),

    // The Kindle's own address. Only a /api/hold call from this address counts
    // as the Kindle acknowledging a WiFi hold (deploy-kindle.sh waits for that).
    // Blank = any caller can acknowledge (the old behavior). It is an address,
    // not a secret, but the real value lives only in the Pi's .env.
    KINDLE_IP: (process.env.KINDLE_IP || '').trim(),

    // Display
    CANVAS_WIDTH: 600,
    CANVAS_HEIGHT: 800,

    // Secrets / integrations (no defaults — features disable when unset)
    CALENDAR_URL: process.env.CALENDAR_URL || null,
    DISCORD_WEBHOOK_URL: process.env.DISCORD_WEBHOOK_URL || null,

    // CTA transit — two separate keys (see TRANSIT_SCREEN_PLAN.md), both
    // request-and-wait from CTA. Unset = transit-service.js falls back to
    // fixtures for bus/train; alerts need no key and always go live.
    CTA_BUS_API_KEY: process.env.CTA_BUS_API_KEY || null,
    CTA_TRAIN_API_KEY: process.env.CTA_TRAIN_API_KEY || null,
    TRANSIT_CACHE_TTL_MS: parseInt(process.env.TRANSIT_CACHE_TTL_MS, 10) || 5 * 60 * 1000,

    // Todoist — unset token (and no cache) = todoist-service.js shows "Tasks unavailable"; never sample tasks.
    TODOIST_API_TOKEN: process.env.TODOIST_API_TOKEN || null,
    TODOIST_CACHE_TTL_MS: parseInt(process.env.TODOIST_CACHE_TTL_MS, 10) || 10 * 60 * 1000,

    // FitLocal (prod Fly.io API) — unset key = fitness-service.js serves fixtures.
    FITLOCAL_API_URL: process.env.FITLOCAL_API_URL || 'https://fitlocal-app.fly.dev/api',
    FITLOCAL_API_KEY: process.env.FITLOCAL_API_KEY || null,
    FITLOCAL_CACHE_TTL_MS: parseInt(process.env.FITLOCAL_CACHE_TTL_MS, 10) || 30 * 60 * 1000,

    // RSS digest — last_digest.json served by rss-digest's http.server on the Mac.
    // Mac's Tailscale IP (MAC_TAILSCALE_IP), not LAN IP or mDNS name: the Mac's Wi-Fi MAC rotates
    // (macOS private Wi-Fi address) so its DHCP lease drifts, and the Pi's
    // long-running Node process loses `.local` resolution after a drift
    // (ENOTFOUND until restart). MagicDNS names don't resolve on the Pi (it is
    // its own DNS server), so use the raw 100.x address.
    RSS_DIGEST_URL: process.env.RSS_DIGEST_URL
        || (process.env.MAC_TAILSCALE_IP ? `http://${process.env.MAC_TAILSCALE_IP}:8765/last_digest.json` : null),
    RSS_CACHE_TTL_MS: parseInt(process.env.RSS_CACHE_TTL_MS, 10) || 30 * 60 * 1000,

    // Horoscope — Sun-Times site RSS (Georgia Nicols column). Spike; see
    // docs/scoping/horoscope-tile.md. RETRY_MS throttles re-fetching the feed
    // while today's column hasn't been published yet.
    HOROSCOPE_FEED_URL: process.env.HOROSCOPE_FEED_URL || 'https://chicago.suntimes.com/rss/index.xml',
    HOROSCOPE_SIGNS: (process.env.HOROSCOPE_SIGNS || 'taurus,libra')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    HOROSCOPE_RETRY_MS: parseInt(process.env.HOROSCOPE_RETRY_MS, 10) || 30 * 60 * 1000,

    // TRMNL (self-hosted BYOS) — off unless TRMNL_MODE is set and
    // TRMNL_BASE_URL/DEVICE_MAC/API_KEY are all configured. See TRMNL_SETUP.md.
    TRMNL_MODE: process.env.TRMNL_MODE || 'off',   // 'off' | 'alternate' | 'only'
    TRMNL_BASE_URL: process.env.TRMNL_BASE_URL || null,
    TRMNL_DEVICE_MAC: process.env.TRMNL_DEVICE_MAC || null,
    TRMNL_API_KEY: process.env.TRMNL_API_KEY || null,
    TRMNL_CACHE_TTL_MS: parseInt(process.env.TRMNL_CACHE_TTL_MS, 10) || 600000,
    TRMNL_ROTATION: process.env.TRMNL_ROTATION || 'cw',   // 'cw' | 'ccw'
    // Word-clock strip along the top of TRMNL screens, in px; 0 disables.
    // Only drawn for BYOS pre-rotated portrait output (TRMNL_ROTATION=none).
    TRMNL_CLOCK_STRIP_PX: parseInt(process.env.TRMNL_CLOCK_STRIP_PX || '52', 10),
    TRMNL_SLOT_MINUTES: parseInt(process.env.TRMNL_SLOT_MINUTES, 10) || 15,
    // How old the last good BYOS screen may get, while fetches fail, before
    // the Discord staleness alert fires. See trmnl-staleness-alert.js.
    TRMNL_STALENESS_THRESHOLD_MS: parseInt(process.env.TRMNL_STALENESS_THRESHOLD_MS, 10) || 30 * 60 * 1000,

    // How long a data feed (weather, calendar, ...) must have been failing
    // before the Discord feed alert fires. See feed-alert.js.
    FEED_ALERT_AFTER_MS: parseInt(process.env.FEED_ALERT_AFTER_MS, 10) || 2 * 60 * 60 * 1000,

    // Python for e-ink optimization scripts
    PYTHON_BIN: resolvePythonBin()
};
