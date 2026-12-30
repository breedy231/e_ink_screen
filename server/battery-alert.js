/**
 * Low-battery alert decision logic.
 *
 * Split out of local-dashboard-server.js so it can be unit tested without
 * pulling in the canvas render pipeline.
 *
 * The Kindle reports its battery level on every dashboard fetch. We want one
 * Discord ping per 5% bucket as the level falls (15, 10, 5, 0), and we want
 * that to happen again on the NEXT discharge cycle — the original inline
 * version never cleared its high-water mark, so after a single drain to ~3%
 * it latched at bucket 0 and stayed silent for the life of the process.
 */

const LOW_BATTERY_THRESHOLD = 15;   // start warning at or below this
const CRITICAL_THRESHOLD = 5;       // "Critical" rather than "Low"
const BUCKET_SIZE = 5;

const { SendRetry, MAX_SEND_ATTEMPTS } = require('./alert-retry');

class BatteryAlertState {
    constructor() {
        this.lastNotifiedBucket = null; // last 5%-bucket we notified at
        // Failed-send retries: 3 tries per bucket (specs 09, 17). A new, lower
        // bucket starts its own count, so a failing 10% alert cannot use up the
        // tries the more urgent 5% alert needs. reset() ends the episode.
        // `tries` is the real per-bucket budget: a bucket re-entered after a
        // lower one failed (latch fell back) still stops at 3. `retry` only
        // supplies the latest send's id and restore value (its own count
        // restarts on a bucket change, so it can't enforce this alone).
        this.retry = new SendRetry();
        this.tries = new Map();
        this.sentBucket = null; // bucket of the latest send
    }

    /** Re-arm so the next discharge cycle alerts again. */
    reset() {
        this.lastNotifiedBucket = null;
        this.retry.reset();
        this.tries.clear();
    }

    /**
     * The Discord send for a notify decision failed: re-arm so the next reading
     * in that bucket tries again. No-op (false) if the bucket's 3 sends are
     * used, or the send is not the latest (a lower bucket has fired since) or
     * its episode ended (charged or recovered while it was in flight).
     *
     * @param {number} sendId the `sendId` from the notify decision
     * @returns {boolean} true if the alert will be tried again
     */
    sendFailed(sendId) {
        if (!this.retry.canRetry(sendId) || this.tries.get(this.sentBucket) >= MAX_SEND_ATTEMPTS
            || this.lastNotifiedBucket !== this.sentBucket) return false;
        this.lastNotifiedBucket = this.retry.restore;
        return true;
    }

    /**
     * Decide whether to alert for this reading.
     *
     * @param {string|number} batteryLevel percent, as reported by the Kindle
     * @param {string} chargingStatus lipc isCharging value ("1" when charging)
     * @returns {{notify: boolean, level: number|null, bucket: number|null,
     *            severity: 'Low'|'Critical'|null, critical: boolean, sendId?: number}}
     */
    evaluate(batteryLevel, chargingStatus) {
        const none = { notify: false, level: null, bucket: null, severity: null, critical: false };

        if (batteryLevel === null || batteryLevel === undefined || batteryLevel === '') return none;

        // parseInt takes a number too (it converts to text first); its typing only says string.
        const level = parseInt(/** @type {string} */ (batteryLevel), 10);
        if (isNaN(level)) return none;

        // Charging, or recovered above the threshold: re-arm and stay quiet.
        // This is the fix — without it the high-water mark below never clears.
        if (chargingStatus === '1' || level > LOW_BATTERY_THRESHOLD) {
            this.reset();
            return { ...none, level };
        }

        // Only ping once per bucket as the level drops.
        const bucket = Math.floor(level / BUCKET_SIZE) * BUCKET_SIZE;
        if (this.lastNotifiedBucket !== null && bucket >= this.lastNotifiedBucket) {
            return { ...none, level, bucket };
        }

        const sendId = this.retry.begin(bucket, this.lastNotifiedBucket);
        this.sentBucket = bucket;
        this.tries.set(bucket, (this.tries.get(bucket) || 0) + 1);
        this.lastNotifiedBucket = bucket;

        const critical = level <= CRITICAL_THRESHOLD;
        return {
            notify: true,
            level,
            bucket,
            severity: critical ? 'Critical' : 'Low',
            critical,
            sendId
        };
    }
}

module.exports = {
    BatteryAlertState,
    LOW_BATTERY_THRESHOLD,
    CRITICAL_THRESHOLD
};
