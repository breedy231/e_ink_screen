/**
 * Retry bookkeeping for failed Discord alert sends, shared by the four alert
 * state machines (battery, bedtime, staleness, trmnl-staleness).
 *
 * Failed sends are retried up to MAX_SEND_ATTEMPTS tries per episode: the first
 * try plus two retries, one per later evaluation. After that the latch stays
 * set until the episode ends, exactly as it did before retries existed. The
 * battery alert is the exception: it counts tries per level (spec 17), so each
 * of its levels gets 3. Retries ride on the next evaluation, so battery and
 * bedtime retry only if the Kindle polls again; staleness and
 * trmnl-staleness run on timers/polls of their own.
 *
 * Each send gets an id. A failure only counts if it belongs to the LATEST send:
 * Discord calls are async (10s timeout), so by the time a failure comes back a
 * new episode may already have fired its own alert, and the old failure must
 * not re-arm that one. See Specs/done/09-*.
 */

const MAX_SEND_ATTEMPTS = 3;

class SendRetry {
    constructor() {
        this.attempts = 0;
        this.key = null; // which alert the attempts belong to (bucket, date, or null)
        this.id = 0;     // id of the latest send; never reset, so old ids stay stale
        this.restore = null; // latch value to put back if the latest send fails
    }

    /** The episode ended: forget the attempt count. Old send ids stay stale. */
    reset() {
        this.attempts = 0;
        this.key = null;
        this.restore = null;
    }

    /**
     * Record that a send is going out.
     * @param {*} [key] alert identity; a different key starts a fresh count
     *   (leave unset when the whole episode shares one budget)
     * @param {*} [restore] what the caller's latch held before this send, for
     *   machines whose latch is a value rather than a flag
     * @returns {number} the send id to hand back to canRetry()
     */
    begin(key = null, restore = null) {
        this.attempts = this.key === key ? this.attempts + 1 : 1;
        this.key = key;
        this.restore = restore;
        this.id += 1;
        return this.id;
    }

    /** True if this send is the latest one, its episode is live, and it has tries left. */
    canRetry(sendId) {
        return sendId === this.id && this.attempts > 0 && this.attempts < MAX_SEND_ATTEMPTS;
    }
}

module.exports = { MAX_SEND_ATTEMPTS, SendRetry };
