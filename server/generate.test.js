#!/usr/bin/env node

/**
 * Tests for layout loading in generate.js and the layout helpers in
 * dashboard-engine.js. Data and file handling only: nothing here calls
 * generateDashboard or engine.render, and nothing draws.
 * Run with: node server/generate.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { getAvailableLayouts, loadLayout, isValidLayoutName, optimizeForEink } = require('./generate');
const { COMPONENT_REGISTRY, getLayoutDataNeeds, enrichLayoutWithData } = require('./dashboard-engine');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.log(`  ✗ ${message}`);
        testsFailed++;
    }
}

function throwsMessage(fn) {
    try {
        fn();
        return null;
    } catch (error) {
        return error.message;
    }
}

console.log('Test 1: getAvailableLayouts');
const names = getAvailableLayouts();
for (const wanted of ['wild-swiss', 'trmnl', 'night']) {
    check(names.includes(wanted), `includes ${wanted}`);
}
check(names.length >= 11, `lists at least the 11 shipped layouts (${names.length})`);
const badNames = names.filter(name => !isValidLayoutName(name));
check(badNames.length === 0, `every name passes the name check${badNames.length ? ` (failed: ${badNames.join(', ')})` : ''}`);

console.log('\nTest 2: loadLayout of a real layout');
const wild = loadLayout('wild-swiss');
check(wild && Array.isArray(wild.components) && wild.components.length > 0, 'wild-swiss has a non-empty components array');

console.log('\nTest 3: every layout loads and uses only registered components');
for (const name of names) {
    let layout = null;
    const err = throwsMessage(() => { layout = loadLayout(name); });
    check(err === null && layout && Array.isArray(layout.components), `${name} loads with a components array`);
    const unknown = ((layout && layout.components) || [])
        .map(component => component.type)
        .filter(type => !Object.prototype.hasOwnProperty.call(COMPONENT_REGISTRY, type));
    check(unknown.length === 0, `${name}: every component type is registered${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}`);
}

console.log('\nTest 4: odd names are rejected before touching the disk');
const oddNames = ['../package', 'a/b', '', 'x.json', '..', '.', 'a b', 'wild-swiss\n', '..\\package', undefined, null, 5, {}];
for (const odd of oddNames) {
    const message = throwsMessage(() => loadLayout(odd));
    check(message !== null && message.startsWith('Invalid layout name'), `loadLayout(${JSON.stringify(odd)}) -> "${message}"`);
}
check(isValidLayoutName('wild-swiss') && isValidLayoutName('weather_pokemon-v2') && isValidLayoutName('A1'), 'isValidLayoutName accepts letters, digits, - and _');
check(!isValidLayoutName('../package') && !isValidLayoutName(undefined), 'isValidLayoutName rejects traversal and non-strings');

console.log('\nTest 5: a valid name with no file');
const missing = throwsMessage(() => loadLayout('does-not-exist'));
check(missing !== null && missing.startsWith('Layout file not found'), `throws "Layout file not found" (${missing && missing.split(':')[0]})`);

console.log('\nTest 6: getLayoutDataNeeds');
const empty = getLayoutDataNeeds({});
check(empty instanceof Set && empty.size === 0, '{} -> empty Set');
let unknownNeeds = null;
const unknownErr = throwsMessage(() => { unknownNeeds = getLayoutDataNeeds({ components: [{ type: 'nope' }] }); });
check(unknownErr === null && unknownNeeds.size === 0, 'unknown component type -> empty Set, no throw');
check(getLayoutDataNeeds(loadLayout('weather')).has('weather'), 'the weather layout needs weather');

console.log('\nTest 7: enrichLayoutWithData');
const weatherLayout = loadLayout('weather');
const before = JSON.stringify(weatherLayout);
const weatherIndex = weatherLayout.components.findIndex(component => component.type === 'weather');
check(weatherIndex >= 0, 'the weather layout has a weather component');

const nullEnriched = enrichLayoutWithData(weatherLayout, { weather: null });
check(JSON.stringify(weatherLayout) === before, 'does not mutate the input layout');
check(nullEnriched !== weatherLayout, 'returns a new object');
check(!('weatherData' in (nullEnriched.components[weatherIndex].config || {})), 'null data injects nothing');
const undefEnriched = enrichLayoutWithData(weatherLayout, { weather: undefined });
check(!('weatherData' in (undefEnriched.components[weatherIndex].config || {})), 'undefined data injects nothing');
const noDataEnriched = enrichLayoutWithData(weatherLayout);
check(!('weatherData' in (noDataEnriched.components[weatherIndex].config || {})), 'no data argument injects nothing');

const payload = { temperature: 61, condition: 'Clear' };
const enriched = enrichLayoutWithData(weatherLayout, { weather: payload });
check(enriched.components[weatherIndex].config.weatherData.temperature === 61, 'a given value is injected under weatherData');
check(JSON.stringify(weatherLayout) === before, 'input still unchanged after injecting');
const clockIndex = weatherLayout.components.findIndex(component => component.type === 'clock');
check(clockIndex < 0 || !('weatherData' in (enriched.components[clockIndex].config || {})), 'components that do not need weather get nothing');

// Fake "python" programs: the optimizer calls <bin> <script.py> <input> -o <output>,
// so in a shell script $2 is the input file and $4 the output file.
// Every optimizeForEink call below gets its own folder (set in optimizerTests),
// so another process writing to the repo's temp/ cannot fail the leftover checks.
const SHARED_TEMP_DIR = path.join(__dirname, '..', 'temp');
let ownTempDir = null;

function filesIn(dir) {
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

function dashboardTempFiles() {
    return filesIn(ownTempDir);
}

function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e.code === 'EPERM';
    }
}

function within(ms, promise, what) {
    let timer;
    const cap = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} still pending after ${ms}ms`)), ms); });
    return Promise.race([promise, cap]).finally(() => clearTimeout(timer));
}

async function waitUntilGone(pid, ms) {
    const until = Date.now() + ms;
    while (processAlive(pid) && Date.now() < until) {
        await new Promise(r => setTimeout(r, 50));
    }
    return !processAlive(pid);
}

async function runOptimizer(fakeDir, name, body, options) {
    const bin = path.join(fakeDir, name);
    fs.writeFileSync(bin, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.chmodSync(bin, 0o755);
    const logs = [];
    const input = Buffer.from('original-bytes');
    const filesBefore = dashboardTempFiles();
    const started = Date.now();
    const result = await within(5000, optimizeForEink(input, (msg, level = 'INFO') => logs.push({ msg, level }), { pythonBin: bin, tempDir: ownTempDir, ...options }), `optimizeForEink(${name})`);
    return {
        input,
        result,
        logs,
        elapsed: Date.now() - started,
        leftover: dashboardTempFiles().filter(f => !filesBefore.includes(f)),
    };
}

async function optimizerTests() {
    const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-python-'));
    ownTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eink-temp-'));
    try {
        console.log('\nTest 8: optimizeForEink gives up on a stuck optimizer');
        const stuck = await runOptimizer(fakeDir, 'stuck.sh', 'exec sleep 30', { timeoutMs: 200 });
        check(stuck.result === stuck.input, 'resolves the original buffer');
        check(stuck.elapsed >= 150 && stuck.elapsed < 3000, `resolves soon after the deadline (${stuck.elapsed}ms)`);
        const warns = stuck.logs.filter(l => l.level === 'WARN');
        check(warns.length === 1 && warns[0].msg === 'E-ink optimization timed out after 200ms, using original image', `one timeout WARN (${warns.map(w => w.msg).join(' | ')})`);
        check(stuck.logs.length === 1, `nothing else logged (${stuck.logs.length} lines)`);
        check(stuck.leftover.length === 0, `no temp files left (${stuck.leftover.join(', ')})`);
        // The late close event after the kill must not log or change anything.
        await new Promise(r => setTimeout(r, 300));
        check(stuck.logs.length === 1, 'still one log line after the killed process closed');

        // A cold shell can take more than 200ms to start, so the pid is only
        // reliably written with a longer deadline.
        const pidFile = path.join(fakeDir, 'stuck.pid');
        const pidRun = await runOptimizer(fakeDir, 'stuck-pid.sh', `echo $$ > "${pidFile}"\nexec sleep 30`, { timeoutMs: 3000 });
        check(pidRun.result === pidRun.input && pidRun.elapsed < 5000, `second stuck run also gives up (${pidRun.elapsed}ms)`);
        const stuckPid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : NaN;
        check(Number.isInteger(stuckPid), 'the fake program started and recorded its pid');
        check(Number.isInteger(stuckPid) && await waitUntilGone(stuckPid, 3000), 'the stuck process is gone');

        console.log('\nTest 9: optimizeForEink with a program that works');
        const good = await runOptimizer(fakeDir, 'good.sh', 'cp "$2" "$4"; printf x >> "$4"');
        check(good.result.toString() === 'original-bytesx', 'returns the optimized bytes');
        check(good.logs.length === 0, 'logs nothing');
        check(good.leftover.length === 0, 'no temp files left');

        console.log('\nTest 10: optimizeForEink with a program that fails');
        const failed = await runOptimizer(fakeDir, 'fail.sh', 'exit 3');
        check(failed.result === failed.input, 'exit 3 -> original buffer');
        const failWarns = failed.logs.filter(l => l.level === 'WARN');
        check(failWarns.length === 1 && failWarns[0].msg === 'E-ink optimization failed (code 3), using original image', 'exit 3 -> the existing WARN');
        check(failed.leftover.length === 0, 'no temp files left');

        console.log('\nTest 11: optimizeForEink when nothing is written');
        const silent = await runOptimizer(fakeDir, 'silent.sh', 'exit 0');
        check(silent.result === silent.input, 'exit 0 with no output file -> original buffer');
        check(silent.leftover.length === 0, 'no temp files left');

        console.log('\nTest 12: optimizeForEink with a missing program');
        const filesBefore = dashboardTempFiles();
        const missingLogs = [];
        const missingInput = Buffer.from('original-bytes');
        const missingResult = await optimizeForEink(missingInput, (msg, level = 'INFO') => missingLogs.push({ msg, level }), { pythonBin: path.join(fakeDir, 'no-such-program'), tempDir: ownTempDir });
        check(missingResult === missingInput, 'original buffer');
        const errors = missingLogs.filter(l => l.level === 'ERROR');
        check(errors.length === 1 && errors[0].msg.startsWith('Python spawn error ('), 'the existing ERROR, once');
        check(missingLogs.length === 1, 'nothing else logged');
        check(dashboardTempFiles().filter(f => !filesBefore.includes(f)).length === 0, 'no temp files left');
        await new Promise(r => setTimeout(r, 100));
        check(missingLogs.length === 1, 'a later close event logs nothing more');

        console.log('\nTest 13: onResult says whether the optimizer worked (spec 81)');
        const seen = (name, body, options) => {
            const calls = [];
            return runOptimizer(fakeDir, name, body, { ...options, onResult: (r) => calls.push(r) }).then(run => ({ run, calls }));
        };
        let t = await seen('r-good.sh', 'cp "$2" "$4"');
        check(t.calls.length === 1 && t.calls[0].ok === true, `works -> ok once (${JSON.stringify(t.calls)})`);

        t = await seen('r-pil.sh', `echo "ModuleNotFoundError: No module named 'PIL'" >&2; exit 1`);
        check(t.calls.length === 1 && t.calls[0].ok === false, 'missing Pillow -> not ok, once');
        check(t.calls[0].reason === "exit code 1: ModuleNotFoundError: No module named 'PIL'", `reason is exit code + last stderr line (${t.calls[0].reason})`);
        check(t.run.result === t.run.input, 'still the original buffer');

        t = await seen('r-lines.sh', 'printf "Traceback (most recent call last):\\n  File x\\nValueError: bad\\n\\n" >&2; exit 2');
        check(t.calls[0].reason === 'exit code 2: ValueError: bad', `last non-empty stderr line (${t.calls[0].reason})`);

        t = await seen('r-quiet.sh', 'exit 4');
        check(t.calls.length === 1 && t.calls[0].reason === 'exit code 4', `no stderr -> just the code (${t.calls[0].reason})`);

        t = await seen('r-stuck.sh', 'exec sleep 30', { timeoutMs: 200 });
        check(t.calls.length === 1 && t.calls[0].ok === false && t.calls[0].reason === 'timed out', `timeout -> timed out (${JSON.stringify(t.calls)})`);
        await new Promise(r => setTimeout(r, 300));
        check(t.calls.length === 1, 'the late close after the kill adds no second call');

        t = await seen('r-silent.sh', 'exit 0');
        check(t.calls.length === 1 && t.calls[0].ok === false && t.calls[0].reason === 'no output file', `exit 0, no file -> not ok (${JSON.stringify(t.calls)})`);

        t = await seen('r-empty.sh', ': > "$4"');
        check(t.calls.length === 1 && t.calls[0].ok === false && t.calls[0].reason === 'empty output file', `exit 0, empty file -> not ok (${JSON.stringify(t.calls)})`);
        check(t.run.result === t.run.input, 'exit 0, empty file -> the original buffer goes out, not an empty one (spec 92)');
        check(t.run.result.length > 0, 'the result is never empty');
        check(t.run.leftover.length === 0, `exit 0, empty file -> no temp files left (${t.run.leftover})`);
        const emptyWarns = t.run.logs.filter(l => l.level === 'WARN');
        check(emptyWarns.length === 1 && /empty/.test(emptyWarns[0].msg), `exactly one WARN naming the empty output (${JSON.stringify(t.run.logs)})`);

        const missingCalls = [];
        await optimizeForEink(Buffer.from('x'), () => {}, { pythonBin: path.join(fakeDir, 'no-such-program'), tempDir: ownTempDir, onResult: (r) => missingCalls.push(r) });
        await new Promise(r => setTimeout(r, 100));
        check(missingCalls.length === 1 && missingCalls[0].ok === false && missingCalls[0].reason === 'spawn error: ENOENT', `missing program -> spawn error, once (${JSON.stringify(missingCalls)})`);

        const throwLogs = [];
        const throwInput = Buffer.from('original-bytes');
        const throwBin = path.join(fakeDir, 'r-throw.sh');
        fs.writeFileSync(throwBin, '#!/bin/sh\ncp "$2" "$4"; printf y >> "$4"\n', { mode: 0o755 });
        const throwResult = await within(5000, optimizeForEink(throwInput, (msg, level = 'INFO') => throwLogs.push({ msg, level }), { pythonBin: throwBin, tempDir: ownTempDir, onResult: () => { throw new Error('boom'); } }), 'onResult throws');
        check(throwResult.toString() === 'original-bytesy', 'a throwing onResult still resolves with the optimized buffer');
        check(throwLogs.length === 1 && throwLogs[0].level === 'WARN', 'the throw is logged as one WARN');

        const noCallback = await runOptimizer(fakeDir, 'r-none.sh', 'exit 1');
        check(noCallback.result === noCallback.input, 'no onResult given -> same as before');

        console.log('\nTest 14: options.tempDir (spec 85)');
        // The fake program records the paths it was given.
        const argsFile = path.join(fakeDir, 'args.txt');
        const recorded = await runOptimizer(fakeDir, 'rec.sh', `printf '%s\\n%s\\n' "$2" "$4" > "${argsFile}"\ncp "$2" "$4"`);
        const [recIn, recOut] = fs.existsSync(argsFile) ? fs.readFileSync(argsFile, 'utf8').split('\n') : ['', ''];
        check(path.dirname(recIn) === ownTempDir && path.dirname(recOut) === ownTempDir, `input and output paths are inside tempDir (${recIn}, ${recOut})`);
        check(recorded.leftover.length === 0, 'tempDir is empty afterwards');

        // A tempDir that does not exist yet is created.
        const nested = path.join(ownTempDir, 'a', 'b');
        const created = await runOptimizer(fakeDir, 'mk.sh', 'cp "$2" "$4"', { tempDir: nested });
        check(created.result.toString() === 'original-bytes' && fs.existsSync(nested), 'a missing tempDir is created');
        check(filesIn(nested).length === 0, 'the created folder holds no leftovers');

        // Regression guard (writes a file into the real ../temp, removed in finally):
        // a stray file there during a case must not matter. The leftover check only
        // looks at ownTempDir; the write into the shared folder is deliberate.
        const stray = path.join(SHARED_TEMP_DIR, `dashboard_stray_${process.pid}.png`);
        fs.mkdirSync(SHARED_TEMP_DIR, { recursive: true });
        try {
            const strayRun = await runOptimizer(fakeDir, 'stray.sh', `: > "${stray}"\ncp "$2" "$4"`);
            check(fs.existsSync(stray), 'the stray file really was written to ../temp');
            check(strayRun.leftover.length === 0, 'a stray dashboard_x.png in ../temp is not a leftover');
        } finally {
            fs.rmSync(stray, { force: true });
        }

        // tempDir under a path that is a file: original buffer, one onResult, no rejection.
        const aFile = path.join(fakeDir, 'a-file');
        fs.writeFileSync(aFile, 'x');
        const badCalls = [];
        const badLogs = [];
        const badInput = Buffer.from('original-bytes');
        let badRejected = null;
        const badResult = await within(5000, optimizeForEink(badInput, (msg, level = 'INFO') => badLogs.push({ msg, level }), { pythonBin: path.join(fakeDir, 'good.sh'), tempDir: path.join(aFile, 'sub'), onResult: (r) => badCalls.push(r) }), 'tempDir under a file').catch((e) => { badRejected = e; });
        check(badRejected === null, `does not reject (${badRejected && badRejected.message})`);
        check(badResult === badInput, 'resolves the original buffer');
        check(badCalls.length === 1 && badCalls[0].ok === false && typeof badCalls[0].reason === 'string', `one onResult, not ok (${JSON.stringify(badCalls)})`);
        check(badLogs.filter(l => l.level === 'ERROR').length === 1, 'one ERROR logged');

        // No tempDir (or an empty one): the optimizer still works with the default folder.
        // Not asserted: what is left in ../temp, because another process may use it.
        const defaultRun = await within(5000, optimizeForEink(Buffer.from('q'), () => {}, { pythonBin: path.join(fakeDir, 'good.sh') }), 'default tempDir');
        check(defaultRun.toString() === 'qx', 'no tempDir -> still works');
        const emptyRun = await within(5000, optimizeForEink(Buffer.from('q'), () => {}, { pythonBin: path.join(fakeDir, 'good.sh'), tempDir: '' }), 'empty tempDir');
        check(emptyRun.toString() === 'qx', 'empty tempDir -> falls back to the default');
    } finally {
        fs.rmSync(fakeDir, { recursive: true, force: true });
        fs.rmSync(ownTempDir, { recursive: true, force: true });
    }
}

optimizerTests().then(() => {
    console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
    process.exit(testsFailed > 0 ? 1 : 0);
}, (error) => {
    console.log(`  ✗ optimizer tests crashed: ${error.stack}`);
    process.exit(1);
});
