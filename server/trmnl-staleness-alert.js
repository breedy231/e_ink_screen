/**
 * TRMNL screen staleness alert decision logic.
 *
 * The Kindle->Pi leg has staleness-alert.js, but the Pi->BYOS leg had
 * nothing: when the Mac hosting BYOS becomes unreachable (IP drift, Docker
 * down, FileVault-locked after reboot), trmnl-service.js silently serves
 * its expired cache and every health signal stays green — the 2026-09-11
 * outage sat unnoticed for three days that way.
 *
 * Evaluated on each Kindle poll (resolveLayout), so there is no timer and
 * no active-hours math here — polls only happen during active hours.
 *
 * The threshold is measured from the first failing poll of the current run
 * of failures, NOT from the cached screen's fetchedAt. A run restarts after
 * a gap of more than maxGapMs between two failing polls: that is the night.
 * Nothing fetches overnight, so the first morning poll always finds a ~9h-old
 * cache; when that render is slow (trmnl-service.js lets it finish in the
 * background and serves the expired cache meanwhile) the old fetchedAt anchor
 * alerted "stale for 555 min" every morning. Cost: a service restart mid-outage
 * restarts the clock, delaying the alert by one threshold, and so does a
 * daytime stretch of more than maxGapMs with no failing poll (the Kindle
 * missing four quarters in a row). staleMinutes still reports the screen's age.
 *
 * Split out like battery-alert.js so it can be unit tested without the
 * render deps.
 */

const { SendRetry } = require('./alert-retry');

class TrmnlStalenessAlertState {
    /**
     * @param {object} [opts]
     * @param {number} [opts.thresholdMs] how old the last successful BYOS
     *   fetch may get, while fetches are failing, before alerting (default
     *   30 min — six missed 5-min cycles, enough to survive a Mac reboot)
     * @param {number} [opts.maxGapMs] longest quiet stretch between two
     *   failing evaluations that still counts as one run of failures (default
     *   60 min; keep it well above the Kindle's 15-min cadence, so one or two
     *   missed quarters never restart the clock). A longer gap is the night,
     *   when nothing polls, and restarts the clock.
     */
    constructor({ thresholdMs = 30 * 60 * 1000, maxGapMs = 60 * 60 * 1000 } = {}) {
        this.thresholdMs = thresholdMs;
        this.maxGapMs = maxGapMs;
        this.firstFailureAt = null;
        this.lastFailureAt = null; // previous failing evaluation, any age
        this.alerted = false; // latch: one notification per stale episode
        this.retry = new SendRetry(); // failed-send retries, per episode
    }

    /**
     * The Discord send for a notify decision failed: re-arm so the next
     * evaluation tries again, up to 3 sends per episode. No-op (false) if the
     * cap is reached, or the send is not the latest or its episode already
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
     * @param {{source: string, fetchedAt?: number}|null} result what
     *   getFormattedTrmnl() resolved to for this poll
     * @param {number} now epoch ms
     * @returns {{stale: boolean, notify: boolean, staleMinutes: number|null, failingMinutes: number|null, hadScreen: boolean, sendId?: number}}
     */
    evaluate(result, now) {
        const source = result && result.source;
        const healthy = source === 'api' || source === 'cache' || source === 'mock';

        if (healthy) {
            this.alerted = false; // re-arm for the next episode
            this.retry.reset();
            this.firstFailureAt = null;
            this.lastFailureAt = null;
            return { stale: false, notify: false, staleMinutes: null, failingMinutes: null, hadScreen: true };
        }

        // Failing: expired-cache, or null (no cached screen at all).
        const lastGoodAt = (result && result.fetchedAt) || null;

        // A fetch that landed after the episode began means BYOS is slow, not
        // down: renders over trmnl-service.js's 15s wait finish in the
        // background, so a run of slow renders serves expired-cache on every
        // poll while the screen still updates one quarter behind. Restart the
        // clock instead of letting it run to the threshold (2026-11-03 false
        // "stale for 16 min" after three slow renders in a row).
        //
        // A quiet stretch longer than maxGapMs since the previous FAILING
        // evaluation is the night (nothing polls), not an outage: restart the
        // clock. The gap is between two polls in a row, never from
        // firstFailureAt, or a long outage would never alert. A restart keeps
        // `alerted` and the retry count, so an outage already reported is not
        // reported again next morning.
        if (this.firstFailureAt === null
            || (lastGoodAt !== null && lastGoodAt > this.firstFailureAt)
            || now - this.lastFailureAt > this.maxGapMs) {
            this.firstFailureAt = now;
        }
        this.lastFailureAt = now;

        const failingMs = now - this.firstFailureAt;
        const failingMinutes = Math.round(failingMs / 60000);
        // Age of what the Kindle is showing; with no cached screen there is
        // nothing to age, so fall back to how long fetches have failed.
        const staleMinutes = lastGoodAt !== null ? Math.round((now - lastGoodAt) / 60000) : failingMinutes;
        const hadScreen = lastGoodAt !== null;
        const base = { staleMinutes, failingMinutes, hadScreen };

        if (failingMs <= this.thresholdMs) {
            return { stale: false, notify: false, ...base };
        }

        if (this.alerted) {
            return { stale: true, notify: false, ...base };
        }

        this.alerted = true;
        const sendId = this.retry.begin();
        return { stale: true, notify: true, sendId, ...base };
    }
}

module.exports = { TrmnlStalenessAlertState };
