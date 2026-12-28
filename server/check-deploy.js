#!/usr/bin/env node

/**
 * Says whether the Pi runs this checkout's code.
 *
 *   node check-deploy.js http://<pi-address>:3000
 *
 * Reads <address>/health and compares its code.id with computeCodeId() of this
 * folder. Exit 0: same code. Exit 1: different code. Exit 2: could not tell
 * (no address, cannot reach the Pi, the reply has no code.id, or this
 * checkout's own id cannot be computed).
 *
 * There is deliberately no default address and no .env is read: the address
 * is always given by the caller.
 */

const { computeCodeId } = require('./code-id');
const { httpGetJson } = require('./http-get');

const USAGE = 'Usage: node check-deploy.js http://<pi-address>:3000';
const HEALTH_LABEL = 'Pi /health';
const DEADLINE_MS = 10000;

function isText(value) {
    return typeof value === 'string' && value.length > 0;
}

/**
 * @param {string} baseUrl  the Pi's address, e.g. http://host:3000
 * @param {object} [options]
 * @param {string|null} [options.localId]  replaces computeCodeId().id (tests)
 * @returns {Promise<{exitCode: number, message: string}>} never rejects
 */
async function checkDeploy(baseUrl, options = {}) {
    const address = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : '';
    if (address === '') return { exitCode: 2, message: USAGE };

    // An explicit localId: null must stay null (exit 2), so no `??` here.
    const localId = Object.prototype.hasOwnProperty.call(options, 'localId') ? options.localId : computeCodeId().id;
    if (!isText(localId)) {
        return { exitCode: 2, message: "Cannot tell: this checkout's own code id could not be computed (node code-id.js prints 'unknown')." };
    }

    let reply;
    try {
        reply = await httpGetJson(`${address}/health`, { label: HEALTH_LABEL, deadlineMs: DEADLINE_MS });
    } catch (error) {
        return { exitCode: 2, message: `Cannot tell: ${error.message}. Is ${address} the Pi (with http://), and is the service running?` };
    }

    const code = reply !== null && typeof reply === 'object' ? reply.code : undefined;
    const piId = code !== null && typeof code === 'object' ? code.id : undefined;
    if (!isText(piId)) {
        if (code !== null && typeof code === 'object') {
            return { exitCode: 2, message: 'Cannot tell: the Pi answered, but its code.id is empty (it could not read its own files).' };
        }
        return { exitCode: 2, message: 'Cannot tell: the reply has no code.id. The Pi runs code from before this check, or is not this server.' };
    }

    if (piId === localId) return { exitCode: 0, message: `Pi runs this code (${localId})` };
    return {
        exitCode: 1,
        message:
            `Pi runs different code: Pi ${piId}, this checkout ${localId}. ` +
            'Either the deploy did not arrive or the service was not restarted, ' +
            'or this checkout may be the one that is not up to date (use a clean, up-to-date main).'
    };
}

module.exports = { checkDeploy };

if (require.main === module) {
    checkDeploy(process.argv[2]).then(({ exitCode, message }) => {
        // The answers (same / different) go to stdout; "could not tell" to stderr.
        if (exitCode === 2) console.error(message);
        else console.log(message);
        process.exitCode = exitCode;
    });
}
