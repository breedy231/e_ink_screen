'use strict';

/**
 * Keeps track of whether each data feed (weather, calendar, Todoist, ...) is
 * working. Pure: no timers, no I/O. The services and loadFeed report what
 * happened; later steps read the facts (/health) and raise alerts.
 *
 * report(name, result), where result is one of:
 *   { outcome: 'ok' }                  a live fetch worked and its body was usable
 *   { outcome: 'failed', error }       it was tried and failed
 *   { outcome: 'unconfigured' }        no key or URL, nothing tried
 *   { outcome: 'cached', ageMs }       served from a fresh cache, nothing tried
 */

const MAX_ERROR_LENGTH = 200;
// The address rule is very slow on a long run of letters, so look at only the
// start of the message before any rule runs.
const MAX_SCAN_LENGTH = 2000;

// `Bearer <value>`: the value runs up to a space, quote, `&`, `,` or `;`.
const BEARER_VALUE = /\bBearer\s+[^\s"'&,;]+/gi;
// key / token / secret / password, also as the end of a longer name (the front
// of the name is not matched, which keeps this fast), an optional quote, then
// directly `=` or `:`, optional spaces and a value. A quoted value goes up to
// its closing quote; any other up to a space, `&`, `,`, `;` or quote.
const NAMED_VALUE = /((?:key|token|secret|password)["']?[=:]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|["']?[^\s&,;"']+)/gi;

// An absolute path under a folder the Pi or the Mac keeps files in. It does not
// follow a letter, digit, `_`, `.` or `-` (so `/api/home/x` and `and/or` stay),
// and ends at a space, quote, comma, semicolon, colon or `)`.
const ABSOLUTE_PATH = /(?<![\p{L}\p{N}_.-])\/(?:home|Users|tmp|var|private|opt|usr)\/[^\s"',;:)]*/gu;

/**
 * Only the message of an error, with every address (scheme://...) replaced by
 * `[url]`, every absolute file path reduced to `[path]/<file name>` and every
 * key-like value (`key=...`, `token: ...`, `Bearer ...`)
 * replaced by `[hidden]`, cut to 200 characters. The result is shown on
 * /health and in Discord, and the calendar address and API keys are secrets.
 */
function safeErrorText(error) {
    let message = '';
    if (typeof error === 'string') message = error;
    else if (error && typeof error.message === 'string') message = error.message;
    if (message === '') message = 'unknown error';
    return message
        .slice(0, MAX_SCAN_LENGTH)
        .replace(/\w+:\/\/\S+/g, '[url]')
        .replace(ABSOLUTE_PATH, (path) => `[path]/${path.slice(path.lastIndexOf('/') + 1)}`)
        // Bearer first: otherwise `token: Bearer abc` would hide only `Bearer`.
        .replace(BEARER_VALUE, 'Bearer [hidden]')
        .replace(NAMED_VALUE, '$1[hidden]')
        .slice(0, MAX_ERROR_LENGTH);
}

class FeedHealth {
    /**
     * @param {object} [options]
     * @param {() => number} [options.now]  clock, ms since the epoch
     * @param {(name: string, entry: object) => void | Promise<unknown>} [options.onReport]
     *   called after each report with a copy of the feed's entry; a throw in it is warned about, never raised
     */
    constructor({ now = Date.now, onReport } = {}) {
        this.now = now;
        this.onReport = onReport;
        this.feeds = new Map();
    }

    static blank() {
        return { state: 'unknown', lastOkAt: null, failingSince: null, failures: 0, lastError: null };
    }

    /** Record one result. Never throws: a data request must not break because of bookkeeping. */
    report(name, result) {
        const outcome = result && result.outcome;
        if (typeof name !== 'string' || name === '') {
            console.warn('FeedHealth: report without a feed name ignored');
            return;
        }
        const entry = this.feeds.get(name) || FeedHealth.blank();

        if (outcome === 'ok') {
            entry.state = 'ok';
            entry.lastOkAt = this.now();
            this.clearFailing(entry);
        } else if (outcome === 'failed') {
            entry.state = 'failing';
            entry.failures += 1;
            if (entry.failingSince === null) entry.failingSince = this.now();
            entry.lastError = safeErrorText(result.error);
        } else if (outcome === 'unconfigured') {
            entry.state = 'unconfigured';
            this.clearFailing(entry);
        } else if (outcome === 'cached') {
            const age = Number.isFinite(result.ageMs) && result.ageMs > 0 ? result.ageMs : 0;
            if (entry.lastOkAt === null) entry.lastOkAt = this.now() - age;
            if (entry.state === 'unknown') entry.state = 'ok';
        } else {
            console.warn(`FeedHealth: unknown outcome ${JSON.stringify(String(outcome))} for ${name} ignored`);
            return;
        }

        this.feeds.set(name, entry);
        this.notify(name, entry);
    }

    clearFailing(entry) {
        entry.failingSince = null;
        entry.failures = 0;
        entry.lastError = null;
    }

    notify(name, entry) {
        if (typeof this.onReport !== 'function') return;
        const warn = (error) => console.warn(`FeedHealth: onReport failed: ${error && error.message}`);
        try {
            const returned = this.onReport(name, { ...entry });
            if (returned && typeof returned.catch === 'function') returned.catch(warn);
        } catch (error) {
            warn(error);
        }
    }

    /** A copy of one feed's entry; a feed never reported is `unknown`. */
    get(name) {
        return { ...(this.feeds.get(name) || FeedHealth.blank()) };
    }

    /** Copies of every feed reported so far, by name. */
    all() {
        const out = {};
        for (const [name, entry] of this.feeds) out[name] = { ...entry };
        return out;
    }
}

/**
 * The function loadFeed calls for one feed, or undefined when there is no
 * tracker (then nothing is reported and the service works as before).
 */
function reporterFor(health, name) {
    if (!health || typeof health.report !== 'function') return undefined;
    return (result) => health.report(name, result);
}

module.exports = { FeedHealth, reporterFor, safeErrorText };
