const https = require('https');
const { URL } = require('url');

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_ERROR_BODY_CHARS = 300;

/**
 * Send a Discord notification via webhook.
 *
 * Rejects (never hangs, never throws synchronously) on a bad URL, a network
 * error, a non-2xx answer, or when the connection goes quiet for timeoutMs.
 * Error messages never include the webhook URL or path: the path is the
 * secret.
 *
 * @param {string} webhookUrl - Full Discord webhook URL
 * @param {object} payload
 * @param {string} payload.title - Embed title
 * @param {string} [payload.description] - Embed description
 * @param {number} [payload.color] - Embed sidebar color (decimal)
 * @param {Array<{name: string, value: string, inline?: boolean}>} [payload.fields]
 * @param {object} [options]
 * @param {number} [options.timeoutMs=10000] - Socket idle timeout (not a total
 *   deadline: the same pattern as transit-service.js and trmnl-service.js)
 * @param {Function} [options.request=https.request] - Injected in tests so they need no network
 * @returns {Promise<void>}
 */
function sendDiscordNotification(webhookUrl, { title, description, color, fields }, options) {
    options = options || {};
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_TIMEOUT_MS;
    const request = options.request || https.request;

    return new Promise((resolve, reject) => {
        // Settle exactly once: a timeout is followed by the 'error' that
        // destroy() emits, and either can race a response.
        let settled = false;
        const succeed = () => { if (!settled) { settled = true; resolve(); } };
        const fail = (err) => { if (!settled) { settled = true; reject(err); } };

        const embed = { title };
        if (description) embed.description = description;
        if (color != null) embed.color = color;
        if (fields) embed.fields = fields;

        const body = JSON.stringify({ embeds: [embed] });

        let parsed;
        try {
            parsed = new URL(webhookUrl);
        } catch (err) {
            // Don't pass the URL parser's error along: the input is the secret.
            fail(new Error('Invalid Discord webhook URL'));
            return;
        }

        const req = request({
            hostname: parsed.hostname,
            path: parsed.pathname + parsed.search,
            method: 'POST',
            timeout: timeoutMs,
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        }, (res) => {
            // A response that dies mid-body must reject, not throw an
            // unhandled 'error' event.
            res.on('error', fail);
            // Destroyed mid-body without an 'error' (older Node): still reject.
            res.on('aborted', () => fail(new Error('Discord webhook response aborted')));

            // Discord returns 204 on success
            if (res.statusCode >= 200 && res.statusCode < 300) {
                res.resume(); // drain so the socket is freed
                succeed();
            } else {
                // No resume() needed: the 'data' listener keeps the stream flowing.
                let data = '';
                res.on('data', chunk => { data += chunk; });
                res.on('end', () => fail(new Error(
                    `Discord webhook ${res.statusCode}: ${data.slice(0, MAX_ERROR_BODY_CHARS)}`)));
            }
        });

        req.on('timeout', () => req.destroy(new Error(`Discord webhook timed out after ${timeoutMs}ms`)));
        req.on('error', fail);
        req.write(body);
        req.end();
    });
}

module.exports = { sendDiscordNotification };
