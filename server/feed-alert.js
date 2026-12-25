'use strict';

/**
 * Decides when a broken data feed deserves a Discord alert. Pure: no timers,
 * no I/O, nothing is sent here. The caller feeds it one feed's record from
 * FeedHealth.get() each time something reports, and sends the message when
 * `notify` comes back true.
 *
 * One alert per outage: not for a blip (the outage must last thresholdMs),
 * not every few minutes (latched until the feed recovers), and again for the
 * next outage. Same shape and retry rules as trmnl-staleness-alert.js.
 *
 * Feeds are only asked when a screen needs them, so time alone proves
 * nothing: a failure at 21:59 and one at 07:00 look like nine hours but are
 * two tries. An alert needs `minFailures` failures as well as the time.
 */

const { SendRetry } = require('./alert-retry');

const DEFAULT_THRESHOLD_MS = 2 * 60 * 60 * 1000;
const DEFAULT_MIN_FAILURES = 3;

/** Feed names as FeedHealth knows them, and how to say them in a message. */
const FEED_LABELS = {
    weather: 'Weather',
    calendar: 'Calendar',
    todoist: 'Todoist',
    fitness: 'FitLocal',
    rss: 'RSS digest',
    'transit-bus': 'CTA bus',
    'transit-train': 'CTA train',
    'transit-alerts': 'CTA alerts',
    horoscope: 'Horoscope',
};

/**
 * Feeds that need fewer failures than the default. The server's own weather
 * is asked about once a night (the night screen), so three tries would take
 * three nights.
 */
const MIN_FAILURES = { weather: 2 };

/** The words for a feed in a message; an unknown feed is its own name. */
function feedLabel(name) {
    return Object.prototype.hasOwnProperty.call(FEED_LABELS, name) ? FEED_LABELS[name] : name;
}

class FeedAlertState {
    /**
     * @param {object} [opts]
     * @param {number} [opts.thresholdMs] how long a feed must have been failing
     * @param {number} [opts.minFailures] how many failed tries it takes
     */
    constructor({ thresholdMs = DEFAULT_THRESHOLD_MS, minFailures = DEFAULT_MIN_FAILURES } = {}) {
        this.thresholdMs = thresholdMs;
        this.minFailures = minFailures;
        this.episodeSince = null; // failingSince of the outage being tracked
        this.alerted = false; // latch: one notification per outage
        this.retry = new SendRetry(); // failed-send retries, per outage
    }

    /**
     * The Discord send for a notify decision failed: re-arm so the next
     * evaluation tries again, up to 3 sends per outage. No-op (false) if the
     * cap is reached, or the send is not the latest or its outage already
     * ended while it was in flight.
     *
     * @param {number} sendId the `sendId` from the notify decision
     * @returns {boolean} true if the alert will be tried again
     */
    sendFailed(sendId) {
        if (!this.alerted || !this.retry.canRetry(sendId)) return false;
        this.alerted = false;
        return true;
    }

    /**
     * @param {{state?: string, failingSince?: number|null, failures?: number}|null} health
     *   one feed's record from FeedHealth.get()
     * @param {number} now epoch ms
     * @returns {{notify: boolean, sendId?: number, failingMinutes: number|null}}
     */
    evaluate(health, now) {
        if (!health || health.state !== 'failing') {
            // Recovered, never configured, or never asked: re-arm.
            this.alerted = false;
            this.retry.reset();
            this.episodeSince = null;
            return { notify: false, failingMinutes: null };
        }

        const { failingSince, failures } = health;
        if (!Number.isFinite(failingSince) || !Number.isFinite(failures)) {
            // A failing record that cannot be read: say nothing, change nothing.
            return { notify: false, failingMinutes: null };
        }

        // A different start time without an `ok` in between is a new outage.
        if (failingSince !== this.episodeSince) {
            this.episodeSince = failingSince;
            this.alerted = false;
            this.retry.reset();
        }

        const failingMs = now - failingSince;
        const failingMinutes = Math.round(failingMs / 60000);

        if (this.alerted || failingMs < this.thresholdMs || failures < this.minFailures) {
            return { notify: false, failingMinutes };
        }

        this.alerted = true;
        const sendId = this.retry.begin();
        return { notify: true, sendId, failingMinutes };
    }
}

module.exports = { FeedAlertState, FEED_LABELS, MIN_FAILURES, feedLabel };
