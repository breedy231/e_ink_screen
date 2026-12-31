#!/usr/bin/env node

/**
 * Tests for code-id.js: the fingerprint of the server code that lets the Mac
 * and the Pi be compared. Uses temp folders only; the last case reads the real
 * server folder.
 * Run with: node server/code-id.test.js
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { computeCodeId } = require('./code-id');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message, detail) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}${detail ? ` (${detail})` : ''}`);
        testsFailed++;
    }
}

const BASE = {
    'a.js': 'module.exports = 1;\n',
    'b.py': 'print(1)\n',
    'c.json': '{"a":1}\n',
    'layouts/one.json': '{"layout":1}\n',
    'layouts/deep/two.json': '{"layout":2}\n',
    'fixtures/f.json': '{"fixture":1}\n',
    'fixtures/sub/g.xml': '<a/>\n'
};

const roots = [];
function makeDir(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-id-test-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'layouts'));
    fs.mkdirSync(path.join(root, 'fixtures'));
    for (const [rel, content] of Object.entries(files)) {
        const full = path.join(root, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
    return root;
}

function withBase(changes) {
    const files = { ...BASE };
    for (const [rel, content] of Object.entries(changes)) {
        if (content === null) delete files[rel];
        else files[rel] = content;
    }
    return files;
}

try {
    console.log('\ncode-id');

    const base = computeCodeId(makeDir(BASE));
    check(/^[0-9a-f]{12}$/.test(base.id), 'id is 12 hex characters', base.id);
    check(base.files === Object.keys(BASE).length, 'counts every hashed file', String(base.files));

    check(computeCodeId(makeDir(BASE)).id === base.id, 'same files in another folder give the same id');
    check(computeCodeId(makeDir(BASE)).files === base.files, 'same files give the same count');

    // Order of creation must not matter.
    const reversed = {};
    for (const key of Object.keys(BASE).reverse()) reversed[key] = BASE[key];
    check(computeCodeId(makeDir(reversed)).id === base.id, 'order of creation does not change the id');

    for (const rel of ['a.js', 'b.py', 'c.json', 'layouts/one.json', 'layouts/deep/two.json', 'fixtures/f.json', 'fixtures/sub/g.xml']) {
        const changed = computeCodeId(makeDir(withBase({ [rel]: BASE[rel].replace(/.$/m, 'X') })));
        check(changed.id !== base.id, `one byte changed in ${rel} gives a new id`);
    }

    // Same length, different content, and content moved between files.
    const moved = computeCodeId(makeDir(withBase({ 'a.js': BASE['b.py'], 'b.py': BASE['a.js'] })));
    check(moved.id !== base.id, 'swapping the contents of two files gives a new id');

    for (const [from, to] of [['a.js', 'z.js'], ['layouts/one.json', 'layouts/uno.json'], ['fixtures/f.json', 'fixtures/sub/f.json']]) {
        const renamed = computeCodeId(makeDir(withBase({ [from]: null, [to]: BASE[from] })));
        check(renamed.id !== base.id, `renaming ${from} to ${to} gives a new id`);
    }

    check(computeCodeId(makeDir(withBase({ 'extra.js': '1' }))).id !== base.id, 'an added .js gives a new id');
    check(computeCodeId(makeDir(withBase({ 'a.js': null }))).id !== base.id, 'a removed .js gives a new id');
    check(computeCodeId(makeDir(withBase({ 'extra.json': '{}' }))).files === base.files + 1, 'an added .json is counted');

    // requirements.txt is the one .txt file that counts (deploy-to-pi.sh copies it).
    const withReqs = withBase({ 'requirements.txt': 'pillow==10.0.0\n' });
    const reqsResult = computeCodeId(makeDir(withReqs));
    check(reqsResult.id !== base.id && reqsResult.files === base.files + 1, 'an added requirements.txt gives a new id and is counted', JSON.stringify(reqsResult));
    const reqsChanged = computeCodeId(makeDir(withBase({ 'requirements.txt': 'pillow==10.0.1\n' })));
    check(reqsChanged.id !== reqsResult.id, 'changing the content of requirements.txt gives a new id');
    const reqsOther = computeCodeId(makeDir({ ...withReqs, 'requirements-dev.txt': 'pytest\n', 'notes.txt': 'a\n' }));
    check(reqsOther.id === reqsResult.id && reqsOther.files === reqsResult.files, 'requirements-dev.txt and notes.txt do not count', JSON.stringify(reqsOther));
    const devChanged = computeCodeId(makeDir({ ...withReqs, 'requirements-dev.txt': 'pytest\n' }));
    const devChanged2 = computeCodeId(makeDir({ ...withReqs, 'requirements-dev.txt': 'pytest\nruff\n' }));
    check(devChanged.id === devChanged2.id, 'changing requirements-dev.txt does not change the id');
    const notesChanged = computeCodeId(makeDir({ ...withReqs, 'notes.txt': 'a\n' }));
    const notesChanged2 = computeCodeId(makeDir({ ...withReqs, 'notes.txt': 'b\n' }));
    check(notesChanged.id === reqsResult.id && notesChanged2.id === reqsResult.id, 'adding or changing notes.txt does not change the id');
    const subReqs = computeCodeId(makeDir(withBase({ 'sub/requirements.txt': 'x\n', 'other/requirements.txt': 'y\n' })));
    check(subReqs.id === base.id && subReqs.files === base.files, 'a requirements.txt in a subfolder outside layouts/ and fixtures/ does not count', JSON.stringify(subReqs));

    // Things that must not count.
    const ignored = {
        'a.test.js': 'test',
        'test_a.py': 'test',
        'eslint.config.js': 'module.exports = [];',
        '.env': 'SECRET=1',
        '.hidden.js': 'x',
        'x.log': 'log',
        'notes.txt': 'notes',
        'node_modules/y.js': 'dep',
        'node_modules.prev/y.js': 'dep',
        'cache/z.json': '{}',
        'fixtures/x.log': 'log',
        'fixtures/.DS_Store': 'junk',
        'fixtures/cache/z.json': '{}',
        'fixtures/node_modules/q.json': '{}',
        'fixtures/node_modules.prev/q.json': '{}',
        'fixtures/sub/.hidden/h.json': '{}',
        'layouts/.DS_Store': 'junk',
        'layouts/deep/x.log': 'log',
        'layouts/deep/cache/c.json': '{}'
    };
    const withIgnored = computeCodeId(makeDir(withBase(ignored)));
    check(withIgnored.id === base.id, 'test files, dotfiles, logs, node_modules and cache do not change the id', withIgnored.id);
    check(withIgnored.files === base.files, 'and are not counted', String(withIgnored.files));

    // Only regular files count: a folder named like a file and a symlink do not.
    const odd = makeDir(BASE);
    fs.mkdirSync(path.join(odd, 'dir.js'));
    fs.writeFileSync(path.join(odd, 'dir.js', 'inner.js'), 'x');
    fs.symlinkSync(path.join(odd, 'a.js'), path.join(odd, 'link.js'));
    fs.symlinkSync(path.join(odd, 'a.js'), path.join(odd, 'layouts', 'link.json'));
    const oddId = computeCodeId(odd);
    check(oddId.id === base.id && oddId.files === base.files, 'a folder named dir.js and symlinks are skipped', JSON.stringify(oddId));

    // The exact recipe, written out independently: sorted by code point ('B.js' before
    // 'a2.js', unlike localeCompare), length in bytes (the 'é' is two), zero bytes between.
    const recipeFiles = withBase({ 'B.js': 'é', 'a2.js': '2' });
    const recipeOrder = ['B.js', 'a.js', 'a2.js', 'b.py', 'c.json', 'fixtures/f.json', 'fixtures/sub/g.xml', 'layouts/deep/two.json', 'layouts/one.json'];
    const recipe = crypto.createHash('sha256');
    for (const rel of recipeOrder) {
        const content = Buffer.from(recipeFiles[rel]);
        recipe.update(Buffer.concat([Buffer.from(rel), Buffer.from([0]), Buffer.from(String(content.length)), Buffer.from([0]), content]));
    }
    const recipeResult = computeCodeId(makeDir(recipeFiles));
    check(recipeResult.id === recipe.digest('hex').slice(0, 12), 'the id follows the recipe: code-point order, byte lengths, zero bytes', recipeResult.id);
    check(recipeResult.files === recipeOrder.length, 'and counts the files', String(recipeResult.files));

    // Failures give null, never a throw.
    const none = { id: null, files: 0 };
    check(JSON.stringify(computeCodeId(path.join(os.tmpdir(), 'code-id-test-does-not-exist'))) === JSON.stringify(none), 'a missing folder gives { id: null, files: 0 }');

    const noLayouts = makeDir(BASE);
    fs.rmSync(path.join(noLayouts, 'layouts'), { recursive: true });
    check(JSON.stringify(computeCodeId(noLayouts)) === JSON.stringify(none), 'a missing layouts/ gives { id: null, files: 0 }');

    const noFixtures = makeDir(BASE);
    fs.rmSync(path.join(noFixtures, 'fixtures'), { recursive: true });
    check(JSON.stringify(computeCodeId(noFixtures)) === JSON.stringify(none), 'a missing fixtures/ gives { id: null, files: 0 }');

    const fileNotFolder = makeDir(BASE);
    fs.rmSync(path.join(fileNotFolder, 'layouts'), { recursive: true });
    fs.writeFileSync(path.join(fileNotFolder, 'layouts'), 'x');
    check(JSON.stringify(computeCodeId(fileNotFolder)) === JSON.stringify(none), 'layouts as a file gives { id: null, files: 0 }');

    const isFile = path.join(makeDir(BASE), 'a.js');
    check(JSON.stringify(computeCodeId(isFile)) === JSON.stringify(none), 'a path that is a file gives { id: null, files: 0 }');

    // An unreadable file. Skipped when running as root (root can read anything).
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        const locked = makeDir(BASE);
        const lockedFile = path.join(locked, 'layouts', 'one.json');
        fs.chmodSync(lockedFile, 0o000);
        let result;
        try {
            result = computeCodeId(locked);
        } catch (err) {
            result = `threw ${err.message}`;
        }
        fs.chmodSync(lockedFile, 0o644);
        check(JSON.stringify(result) === JSON.stringify(none), 'an unreadable file gives { id: null, files: 0 }', JSON.stringify(result));
    }

    // The real folder.
    const real = computeCodeId();
    check(/^[0-9a-f]{12}$/.test(real.id), 'the real folder gives 12 hex characters', String(real.id));
    check(real.files > 20, 'the real folder hashes more than 20 files', String(real.files));
    check(computeCodeId(__dirname).id === real.id, 'default folder is the folder of code-id.js');

    // As a script it prints the id.
    const printed = execFileSync(process.execPath, [path.join(__dirname, 'code-id.js')], { encoding: 'utf8' }).trim();
    check(printed === real.id, 'node code-id.js prints the id', printed);
} finally {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
