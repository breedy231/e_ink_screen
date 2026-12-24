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
const REDIRECT_STATUSES = [301, 302, 307, 308];

function withoutAuthorization(headers) {
    const kept = {};
    for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() !== 'authorization') kept[name] = value;
    }
    return kept;
}

/**
 * @param {string|URL} url
 * @param {object} [options]
 * @param {string} [options.label]          start of every error message
 * @param {object} [options.headers]        request headers
 * @param {number} [options.idleTimeoutMs]  socket quiet for this long: fail
 * @param {number} [options.deadlineMs]     whole request cap (default 2 x idle)
 * @param {number} [options.maxBytes]       larger reply: fail
 * @param {number} [options.maxRedirects]   301/302/307/308 hops to follow (default 0:
 *                                          a redirect is an "HTTP 302" error). One more
 *                                          than this rejects "<label>: too many redirects".
 *                                          The deadline covers all hops; an Authorization
 *                                          header is dropped when the origin changes.
 * @returns {Promise<Buffer>}
 */
function httpGet(url, options = {}) {
    return new Promise((resolve, reject) => {
        const label = options.label || 'HTTP';
        const idleTimeoutMs = options.idleTimeoutMs || DEFAULT_IDLE_TIMEOUT_MS;
        const deadlineMs = options.deadlineMs || 2 * idleTimeoutMs;
        const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;
        const maxRedirects = options.maxRedirects || 0;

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

        const parseUrl = (value, base) => {
            try {
                return new URL(value, base);
            } catch (error) {
                return null;
            }
        };

        // One hop. `redirects` counts the hops followed so far; the deadline
        // timer and `settled` are shared by every hop.
        const request = (parsed, headers, redirects) => {
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                fail(`${label} request failed: unsupported protocol ${parsed.protocol}`);
                return;
            }
            const client = parsed.protocol === 'https:' ? https : http;

            let thisReq;
            try {
                thisReq = client.get(parsed, { timeout: idleTimeoutMs, headers }, (res) => {
                    if (settled || req !== thisReq) return;

                    if (maxRedirects > 0 && REDIRECT_STATUSES.includes(res.statusCode) && res.headers.location) {
                        res.resume();
                        if (redirects >= maxRedirects) {
                            fail(`${label}: too many redirects`);
                            return;
                        }
                        const next = parseUrl(res.headers.location, parsed);
                        if (!next) {
                            fail(`${label} request failed: invalid redirect`);
                            return;
                        }
                        // A token must not follow the reply to another server.
                        const nextHeaders = next.origin === parsed.origin ? headers : withoutAuthorization(headers);
                        thisReq.destroy();
                        request(next, nextHeaders, redirects + 1);
                        return;
                    }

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
            req = thisReq;

            // Events of a hop we already left (destroyed after a redirect) are ignored.
            thisReq.on('timeout', () => {
                if (req === thisReq) fail(`${label} timed out after ${idleTimeoutMs}ms`);
            });
            thisReq.on('error', (error) => {
                if (req === thisReq) fail(`${label} request failed: ${error.code || 'network error'}`);
            });
        };

        const first = parseUrl(url);
        if (!first) {
            fail(`${label} request failed: invalid URL`);
            return;
        }
        // Started before the first request so it covers every hop.
        deadlineTimer = setTimeout(() => fail(`${label} timed out after ${deadlineMs}ms`), deadlineMs);
        request(first, options.headers || {}, 0);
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
