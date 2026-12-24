'use strict';

const http = require('http');
const https = require('https');

/**
 * Small HTTP GET helper that always settles.
 *
 * Node's `timeout` request option is an idle timer on the socket, so it never
 * fires once the socket is gone, and it never ends a reply that keeps
 * trickling bytes. A reply cut off in the middle emits no `end`, no request
 * `error` and no `timeout`: a bare http.get() promise then hangs for ever.
 * This helper listens for the cut (reply `error` / `close` with
 * `complete === false`), caps the whole request with a deadline, and caps
 * the body size.
 *
 * Error messages never contain the URL, its path, or a header value: some
 * callers have secrets there (private calendar URL, API tokens).
 */

const DEFAULT_IDLE_TIMEOUT_MS = 15000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * @param {string|URL} url
 * @param {object} [options]
 * @param {string} [options.label]          start of every error message
 * @param {object} [options.headers]        request headers
 * @param {number} [options.idleTimeoutMs]  socket quiet for this long: fail
 * @param {number} [options.deadlineMs]     whole request cap (default 2 x idle)
 * @param {number} [options.maxBytes]       larger reply: fail
 * @returns {Promise<Buffer>}
 */
function httpGet(url, options = {}) {
    return new Promise((resolve, reject) => {
        const label = options.label || 'HTTP';
        const headers = options.headers || {};
        const idleTimeoutMs = options.idleTimeoutMs || DEFAULT_IDLE_TIMEOUT_MS;
        const deadlineMs = options.deadlineMs || 2 * idleTimeoutMs;
        const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;

        let req = null;
        let deadlineTimer = null;
        let settled = false;

        const succeed = (buffer) => {
            if (settled) return;
            settled = true;
            clearTimeout(deadlineTimer);
            resolve(buffer);
        };
        const fail = (message) => {
            if (settled) return;
            settled = true;
            clearTimeout(deadlineTimer);
            if (req) req.destroy();
            reject(new Error(message));
        };

        let parsed;
        try {
            parsed = new URL(url);
        } catch (error) {
            fail(`${label} request failed: invalid URL`);
            return;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            fail(`${label} request failed: unsupported protocol ${parsed.protocol}`);
            return;
        }
        const client = parsed.protocol === 'https:' ? https : http;

        try {
            req = client.get(parsed, { timeout: idleTimeoutMs, headers }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    fail(`${label} returned HTTP ${res.statusCode}`);
                    return;
                }

                const declared = Number(res.headers['content-length']);
                if (Number.isFinite(declared) && declared > maxBytes) {
                    res.resume();
                    fail(`${label} reply is larger than ${maxBytes} bytes`);
                    return;
                }

                const chunks = [];
                let received = 0;
                res.on('data', (chunk) => {
                    received += chunk.length;
                    if (received > maxBytes) {
                        fail(`${label} reply is larger than ${maxBytes} bytes`);
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => succeed(Buffer.concat(chunks)));
                // A reply cut in the middle emits `error` ("aborted") and
                // `close` with complete === false, but no `end`.
                res.on('error', () => fail(`${label} connection closed before the reply was complete`));
                res.on('close', () => {
                    if (!res.complete) {
                        fail(`${label} connection closed before the reply was complete`);
                    }
                });
            });
        } catch (error) {
            // e.g. an invalid header value; never echo it back.
            fail(`${label} request failed: could not send request`);
            return;
        }

        req.on('timeout', () => fail(`${label} timed out after ${idleTimeoutMs}ms`));
        req.on('error', (error) => fail(`${label} request failed: ${error.code || 'network error'}`));

        deadlineTimer = setTimeout(() => fail(`${label} timed out after ${deadlineMs}ms`), deadlineMs);
    });
}

/**
 * Same as httpGet, parsing the reply as UTF-8 JSON.
 */
async function httpGetJson(url, options = {}) {
    const label = options.label || 'HTTP';
    const buffer = await httpGet(url, options);
    try {
        return JSON.parse(buffer.toString('utf8'));
    } catch (error) {
        throw new Error(`Failed to parse ${label} response: ${error.message}`, { cause: error });
    }
}

module.exports = { httpGet, httpGetJson };
