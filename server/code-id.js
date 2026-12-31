#!/usr/bin/env node

/**
 * A fingerprint of the server code. The Pi has no git checkout, so nothing
 * says which code it runs; compare this id on the Mac and on the Pi.
 *
 * Hashed: top-level *.js (not *.test.js, not eslint.config.js), top-level *.py
 * (not test_*), top-level *.json, the top-level requirements.txt (not
 * requirements-dev.txt, no other .txt), and every file under layouts/ and fixtures/.
 * The id says which requirements.txt the Pi has, not that its packages are
 * installed: deploy-to-pi.sh copies the file and installs nothing, so a matching
 * id still does not mean the Python packages match.
 * Skipped at every level: names that start with a dot (a rule of this file,
 * not of the deploy), and what deploy-to-pi.sh does not copy (node_modules,
 * node_modules.prev, cache, *.log).
 * Regular files only (a symlink is skipped).
 *
 * The hash is fed, for each file in sorted relative-path order ('/' separators,
 * code-point order): path, a zero byte, the content length in bytes (decimal),
 * a zero byte, the content.
 *
 * Run as a script (node code-id.js) it prints the id.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEPLOY_SKIPPED_NAMES = new Set(['node_modules', 'node_modules.prev', 'cache']);
const TREES = ['layouts', 'fixtures'];

function isSkippedName(name) {
    return name.startsWith('.') || DEPLOY_SKIPPED_NAMES.has(name) || name.endsWith('.log');
}

function isTopLevelCodeFile(name) {
    if (name.endsWith('.js')) return !name.endsWith('.test.js') && name !== 'eslint.config.js';
    if (name.endsWith('.py')) return !name.startsWith('test_');
    if (name === 'requirements.txt') return true;
    return name.endsWith('.json');
}

// Relative paths ('/' separators) of the regular files under `dir`.
// Throws if a folder cannot be read.
function walk(dir, relDir, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (isSkippedName(entry.name)) continue;
        const rel = `${relDir}/${entry.name}`;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), rel, out);
        else if (entry.isFile()) out.push(rel);
    }
}

function listFiles(dir) {
    const rel = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (isSkippedName(entry.name)) continue;
        if (entry.isFile() && isTopLevelCodeFile(entry.name)) rel.push(entry.name);
    }
    for (const tree of TREES) walk(path.join(dir, tree), tree, rel);
    // UTF-8 byte order is code-point order (plain .sort() would be UTF-16 order).
    return rel.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

function computeCodeId(dir = __dirname) {
    try {
        const files = listFiles(dir);
        const hash = crypto.createHash('sha256');
        const zero = Buffer.from([0]);
        for (const rel of files) {
            const content = fs.readFileSync(path.join(dir, ...rel.split('/')));
            hash.update(rel);
            hash.update(zero);
            hash.update(String(content.length));
            hash.update(zero);
            hash.update(content);
        }
        return { id: hash.digest('hex').slice(0, 12), files: files.length };
    } catch {
        return { id: null, files: 0 };
    }
}

module.exports = { computeCodeId };

if (require.main === module) {
    const { id } = computeCodeId();
    if (id === null) {
        console.log('unknown');
        process.exitCode = 1;
    } else {
        console.log(id);
    }
}
