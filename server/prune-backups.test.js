#!/usr/bin/env node

/**
 * Pins the retention rules of scripts/prune-backups.py, the hourly job that
 * deletes BYOS database backups. The script only reads file NAMES, so every
 * case is deterministic. Needs python3 on the PATH.
 * Run with: node server/prune-backups.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'prune-backups.py');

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

function sameList(actual, expected, message) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    const detail = a === e
        ? ''
        : `expected ${expected.length} files, got ${actual.length}; ` +
          `missing: ${expected.filter((n) => !actual.includes(n)).slice(0, 5).join(', ')}; ` +
          `extra: ${actual.filter((n) => !expected.includes(n)).slice(0, 5).join(', ')}`;
    check(a === e, message, detail);
}

// ---- helpers --------------------------------------------------------------

const pad = (n, w = 2) => String(n).padStart(w, '0');

// Snapshot name for a UTC-agnostic wall-clock moment (the script never uses a
// time zone; it parses the digits as written).
function snapName(y, mo, d, h = 0, mi = 0, s = 0) {
    return `byos-${y}${pad(mo)}${pad(d)}-${pad(h)}${pad(mi)}${pad(s)}.sqlite`;
}

// Wall-clock fields as a plain object, via Date.UTC so no local zone or DST
// can shift the arithmetic.
function stamp(ms) {
    const dt = new Date(ms);
    return {
        y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(),
        h: dt.getUTCHours(), mi: dt.getUTCMinutes(), s: dt.getUTCSeconds()
    };
}

function nameFromMs(ms) {
    const t = stamp(ms);
    return snapName(t.y, t.mo, t.d, t.h, t.mi, t.s);
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// ISO week key "YYYY-Www" computed independently of the script (Thursday rule).
function isoWeekKey(ms) {
    const dt = new Date(ms);
    const day = (dt.getUTCDay() + 6) % 7; // Mon=0
    const thursday = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() - day + 3));
    const jan1 = Date.UTC(thursday.getUTCFullYear(), 0, 1);
    const week = Math.floor((thursday.getTime() - jan1) / (7 * DAY)) + 1;
    return `${thursday.getUTCFullYear()}-W${pad(week)}`;
}

function dayKey(ms) {
    const t = stamp(ms);
    return `${t.y}-${pad(t.mo)}-${pad(t.d)}`;
}

// Expected survivors from the rules alone: newest 24, latest of each of the
// newest 14 days with a file, latest of each of the newest 8 ISO weeks.
function expectedSurvivors(msList) {
    const sorted = [...msList].sort((a, b) => a - b);
    const keep = new Set();
    sorted.slice(-24).forEach((ms) => keep.add(ms));

    const latestPerDay = new Map();
    const latestPerWeek = new Map();
    for (const ms of sorted) {
        latestPerDay.set(dayKey(ms), ms);
        latestPerWeek.set(isoWeekKey(ms), ms);
    }
    [...latestPerDay.keys()].sort().reverse().slice(0, 14)
        .forEach((k) => keep.add(latestPerDay.get(k)));
    [...latestPerWeek.keys()].sort().reverse().slice(0, 8)
        .forEach((k) => keep.add(latestPerWeek.get(k)));

    return [...keep].sort((a, b) => a - b).map(nameFromMs);
}

function makeDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'prune-'));
}

function touch(dir, names) {
    for (const n of names) fs.writeFileSync(path.join(dir, n), '');
}

function list(dir) {
    return fs.readdirSync(dir).sort();
}

// Always passes a temp dir (argument or BYOS_BACKUP_DIR), never ~/byos-backups.
function run(args, env) {
    const childEnv = { ...process.env, ...env };
    // An inherited BYOS_BACKUP_DIR must never steer a test at a real directory.
    if (!env || !('BYOS_BACKUP_DIR' in env)) delete childEnv.BYOS_BACKUP_DIR;
    return spawnSync('python3', [SCRIPT, ...args], { encoding: 'utf8', env: childEnv });
}

function withDir(fn) {
    const dir = makeDir();
    try {
        fn(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// ---- tests ----------------------------------------------------------------

const probe = spawnSync('python3', ['--version'], { encoding: 'utf8' });
if (probe.error || probe.status !== 0) {
    console.error('FATAL: python3 is not on the PATH; prune-backups.py cannot be tested.');
    process.exit(1);
}

console.log('\nTest 1: 24 or fewer snapshots: nothing is deleted');
withDir((dir) => {
    const start = Date.UTC(2026, 10, 1, 0, 0, 0);
    const names = [];
    for (let i = 0; i < 24; i++) names.push(nameFromMs(start + i * HOUR));
    touch(dir, names);
    const r = run([dir]);
    check(r.status === 0, 'exit code 0', `status ${r.status}`);
    check(r.stdout === '', 'no pruned lines', r.stdout);
    sameList(list(dir), [...names].sort(), 'all 24 files remain');
});

console.log('\nTest 2: 30 days of hourly snapshots ending 2026-11-30 23:00');
withDir((dir) => {
    const end = Date.UTC(2026, 10, 30, 23, 0, 0);
    const all = [];
    for (let i = 0; i < 720; i++) all.push(end - i * HOUR);
    touch(dir, all.map(nameFromMs));
    const expected = expectedSurvivors(all);

    // Cross-check the independent expectation against the spec's wording.
    const newest24 = all.slice(0, 24).map(nameFromMs);
    const dailyLast14 = [];
    for (let d = 0; d < 14; d++) dailyLast14.push(nameFromMs(end - d * DAY)); // each day's 23:00
    check(newest24.every((n) => expected.includes(n)), 'expectation includes the 24 newest');
    check(dailyLast14.every((n) => expected.includes(n)), 'expectation includes 23:00 of each of the last 14 days');

    const r = run([dir]);
    check(r.status === 0, 'exit code 0', `status ${r.status}`);
    sameList(list(dir), [...expected].sort(), 'survivors are exactly the union of the three rules');
    check(list(dir).length === expected.length, `survivor count is ${expected.length}`, `got ${list(dir).length}`);
    const pruned = r.stdout.split('\n').filter(Boolean);
    check(pruned.length === 720 - expected.length, 'one pruned line per deleted file',
        `${pruned.length} lines for ${720 - expected.length} deletions`);
    check(pruned.every((l) => /^\[prune-backups\] pruned byos-\d{8}-\d{6}\.sqlite$/.test(l)),
        'pruned lines have the documented format');

    const second = run([dir]);
    check(second.status === 0 && second.stdout === '', 'second run prints nothing', second.stdout);
    sameList(list(dir), [...expected].sort(), 'second run deletes nothing');
});

console.log('\nTest 3: gaps: days and weeks count only those that have a file');
withDir((dir) => {
    // Three single-file days a month apart, plus 24 newer hourly files so the
    // old three are outside the "24 newest" rule and survive only through the
    // daily/weekly rules (which count days and weeks that have a file).
    const old = [
        snapName(2026, 8, 1, 10), snapName(2026, 9, 1, 10), snapName(2026, 10, 1, 10)
    ];
    const recentStart = Date.UTC(2026, 10, 30, 0, 0, 0);
    const recent = [];
    for (let i = 0; i < 24; i++) recent.push(nameFromMs(recentStart + i * HOUR));
    touch(dir, [...old, ...recent]);
    run([dir]);
    sameList(list(dir), [...old, ...recent].sort(),
        'three single-file days a month apart all survive alongside the newest 24');
});

console.log('\nTest 4: year boundary, daily snapshots 2026-12-20 to 2027-01-10');
withDir((dir) => {
    const start = Date.UTC(2026, 11, 20, 12, 0, 0);
    const all = [];
    for (let i = 0; i < 22; i++) all.push(start + i * DAY);
    // Make the days distinguishable within a week and keep the "24 newest"
    // rule from covering everything: 22 files < 24, so add earlier filler.
    const filler = [];
    for (let i = 1; i <= 30; i++) filler.push(Date.UTC(2026, 11, 20, 12, 0, 0) - i * DAY);
    const msList = [...filler, ...all];
    touch(dir, msList.map(nameFromMs));
    const expected = expectedSurvivors(msList);
    run([dir]);
    const left = list(dir);
    sameList(left, [...expected].sort(), 'survivors match the independent expectation');

});
withDir((dir) => {
    // Isolate the weekly rule: 24 newest hourly files push the old week-53
    // files out of the hourly rule, and 14+ newer days push them out of the
    // daily rule, leaving only the weekly rule to keep one of them.
    const wk53 = [
        snapName(2026, 12, 28, 9), snapName(2026, 12, 30, 9), snapName(2027, 1, 3, 9)
    ];
    const msList = wk53.map((n) => {
        const m = n.match(/byos-(\d{4})(\d{2})(\d{2})-(\d{2})/);
        return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]);
    });
    // 14 newer days, one file each, 2027-01-10 .. 2027-01-23 noon
    for (let i = 0; i < 14; i++) msList.push(Date.UTC(2027, 0, 10 + i, 12));
    // 24 newest hourly files on 2027-02-01
    for (let i = 0; i < 24; i++) msList.push(Date.UTC(2027, 1, 1, 0) + i * HOUR);
    touch(dir, msList.map(nameFromMs));
    run([dir]);
    const left = list(dir);
    check(left.includes(snapName(2027, 1, 3, 9)), 'latest file of week 53 is kept by the weekly rule');
    check(!left.includes(snapName(2026, 12, 28, 9)) && !left.includes(snapName(2026, 12, 30, 9)),
        'earlier files of week 53 are deleted: the week counts once');
});

console.log('\nTest 4b: caps: 24 hourly, 14 daily, 8 weekly');
withDir((dir) => {
    // 25 hourly files over two days: only the oldest is outside the newest 24,
    // and it is not the latest of its day.
    const start = Date.UTC(2026, 10, 10, 0, 0, 0);
    const names = [];
    for (let i = 0; i < 25; i++) names.push(nameFromMs(start + i * HOUR));
    touch(dir, names);
    const r = run([dir]);
    sameList(list(dir), names.slice(1).sort(), 'with 25 snapshots exactly the oldest is deleted');
    check(r.stdout.trim() === `[prune-backups] pruned ${names[0]}`, 'and only that one is reported', r.stdout);
});
withDir((dir) => {
    // 12 weekly files (one per ISO week, months before the rest), 14 daily
    // files for the 14 newest days and 24 newest hourly files. Daily and hourly
    // rules cannot keep the old files; only the weekly rule can, for 8 weeks
    // counting the weeks the newer files occupy.
    const msList = [];
    for (let k = 0; k < 12; k++) msList.push(Date.UTC(2026, 5, 1, 10) + k * 7 * DAY);
    for (let i = 0; i < 14; i++) msList.push(Date.UTC(2026, 10, 16, 12) + i * DAY);
    for (let i = 0; i < 24; i++) msList.push(Date.UTC(2026, 10, 30, 0) + i * HOUR);
    touch(dir, msList.map(nameFromMs));
    run([dir]);
    const expected = expectedSurvivors(msList);
    sameList(list(dir), [...expected].sort(), 'survivors match the independent expectation');
    const oldKept = list(dir).filter((n) => n.startsWith('byos-202606') || n.startsWith('byos-202607') || n.startsWith('byos-202608'));
    const newerWeeks = new Set(msList.slice(12).map(isoWeekKey)).size;
    check(oldKept.length === 8 - newerWeeks, `only ${8 - newerWeeks} of the 12 old weekly files are kept`, `kept ${oldKept.length}`);
    check(!list(dir).includes(nameFromMs(msList[0])), 'the oldest weekly file is deleted');
});

console.log('\nTest 5: files that do not match the pattern are never deleted');
withDir((dir) => {
    const foreign = [
        'notes.txt',
        'byos-20261130-230000.sqlite.corrupt',
        'byos-20261130-230000.sqlite.suspect',
        'byos-manual.sqlite',
        'byos-20261340-000000.sqlite' // impossible date: month 13
    ];
    const start = Date.UTC(2026, 9, 1, 0, 0, 0);
    const snaps = [];
    for (let i = 0; i < 100; i++) snaps.push(nameFromMs(start + i * HOUR));
    touch(dir, [...foreign, ...snaps]);
    const r = run([dir]);
    check(r.status === 0, 'exit code 0', `status ${r.status}`);
    const left = list(dir);
    for (const f of foreign) check(left.includes(f), `${f} is untouched`);
    check(r.stdout.split('\n').every((l) => !/notes|corrupt|suspect|manual|20261340/.test(l)),
        'no pruned line names a foreign file');
    const kept = left.filter((n) => !foreign.includes(n));
    check(kept.length < snaps.length, 'real snapshots are still pruned in the same directory',
        `${kept.length} of ${snaps.length} kept`);
});

console.log('\nTest 6: missing directory');
{
    const parent = makeDir();
    const missing = path.join(parent, 'does-not-exist');
    try {
        const r = run([missing]);
        check(r.status === 0, 'exit code 0', `status ${r.status}`);
        const lines = r.stderr.split('\n').filter(Boolean);
        check(lines.length === 1, 'one line on stderr', JSON.stringify(r.stderr));
        check(r.stdout === '', 'nothing on stdout', r.stdout);
        check(!fs.existsSync(missing), 'directory is not created');
        check(fs.readdirSync(parent).length === 0, 'nothing created next to it either');
    } finally {
        fs.rmSync(parent, { recursive: true, force: true });
    }
}

console.log('\nTest 7: no argument uses BYOS_BACKUP_DIR');
withDir((dir) => {
    const start = Date.UTC(2026, 9, 1, 0, 0, 0);
    const snaps = [];
    for (let i = 0; i < 100; i++) snaps.push(nameFromMs(start + i * HOUR));
    touch(dir, snaps);
    const r = run([], { BYOS_BACKUP_DIR: dir });
    check(r.status === 0, 'exit code 0', `status ${r.status}`);
    check(list(dir).length < snaps.length, 'files in BYOS_BACKUP_DIR were pruned',
        `${list(dir).length} of ${snaps.length} remain`);
    check(list(dir).length >= 24, 'at least the 24 newest remain');
});

// ---- directory resolution and exit codes ----------------------------------
// Each case runs with the temp dir as the child's cwd, so a regression can
// only ever hurt the temp dir.

function runIn(cwd, args, env) {
    const childEnv = { ...process.env, ...env };
    if (!env || !('BYOS_BACKUP_DIR' in env)) delete childEnv.BYOS_BACKUP_DIR;
    return spawnSync('python3', [SCRIPT, ...args], { encoding: 'utf8', env: childEnv, cwd });
}

function fortySnapshots() {
    const start = Date.UTC(2026, 9, 1, 0, 0, 0);
    const names = [];
    for (let i = 0; i < 40; i++) names.push(nameFromMs(start + i * HOUR));
    return names.sort();
}

console.log('\nTest 8: empty or blank BYOS_BACKUP_DIR counts as unset: the default, never the cwd');
for (const [label, value] of [['empty', ''], ['whitespace-only', '   ']]) {
    withDir((dir) => {
        withDir((home) => {
            const names = fortySnapshots();
            touch(dir, names);
            const r = runIn(dir, [], { BYOS_BACKUP_DIR: value, HOME: home });
            check(r.status === 0, `${label}: exit code 0`, `status ${r.status}`);
            check(r.stderr.includes('no such directory') && r.stderr.includes(path.join(home, 'byos-backups')),
                `${label}: reports the missing default directory`, r.stderr);
            check(r.stderr.split('\n').filter(Boolean).length === 1, `${label}: exactly one stderr line`, r.stderr);
            check(r.stdout === '', `${label}: nothing pruned`, r.stdout);
            check(!fs.existsSync(path.join(home, 'byos-backups')), `${label}: nothing created`);
            sameList(list(dir), names, `${label}: all 40 files in the cwd still present`);
        });
    });
}
withDir((dir) => {
    const names = fortySnapshots();
    touch(dir, names);
    const r = runIn(dir, [], { BYOS_BACKUP_DIR: '.' });
    check(r.status === 2, 'BYOS_BACKUP_DIR=".": exit code 2', `status ${r.status}`);
    check(r.stderr.startsWith('[prune-backups] refusing'), 'BYOS_BACKUP_DIR=".": stderr starts with refusing', r.stderr);
    check(r.stdout === '', 'BYOS_BACKUP_DIR=".": nothing pruned', r.stdout);
    sameList(list(dir), names, 'BYOS_BACKUP_DIR=".": all 40 files still present');
});

console.log('\nTest 9: explicit "." or empty argument');
withDir((dir) => {
    const names = fortySnapshots();
    touch(dir, names);
    for (const arg of ['.', './']) {
        const r = runIn(dir, [arg]);
        check(r.status === 2, `argument ${JSON.stringify(arg)}: exit code 2`, `status ${r.status}`);
        check(r.stderr.includes('refusing'), `argument ${JSON.stringify(arg)}: refuses`, r.stderr);
        sameList(list(dir), names, `argument ${JSON.stringify(arg)}: all 40 files still present`);
    }
});
withDir((cwd) => {
    withDir((envDir) => {
        const cwdNames = fortySnapshots();
        touch(cwd, cwdNames);
        touch(envDir, fortySnapshots());
        const r = runIn(cwd, [''], { BYOS_BACKUP_DIR: envDir });
        check(r.status === 0, 'empty argument falls through to BYOS_BACKUP_DIR: exit 0', `status ${r.status}`);
        check(list(envDir).length < 40, 'the env dir was pruned', `${list(envDir).length} remain`);
        sameList(list(cwd), cwdNames, 'the cwd was not touched');
    });
});

console.log('\nTest 10: a relative path other than the bare current directory still works');
withDir((cwd) => {
    const snaps = path.join(cwd, 'snaps');
    fs.mkdirSync(snaps);
    touch(snaps, fortySnapshots());
    const r = runIn(cwd, ['./snaps']);
    check(r.status === 0, 'exit code 0', `status ${r.status}`);
    check(list(snaps).length < 40, './snaps was pruned', `${list(snaps).length} remain`);
});

console.log('\nTest 11: unset BYOS_BACKUP_DIR falls to ~/byos-backups');
for (const [label, env] of [['unset', {}]]) {
    withDir((home) => {
        const r = runIn(home, [], { ...env, HOME: home });
        check(r.status === 0, `${label}: exit code 0`, `status ${r.status}`);
        check(r.stderr.includes('no such directory') && r.stderr.includes(path.join(home, 'byos-backups')),
            `${label}: reports the missing default directory`, r.stderr);
        check(!fs.existsSync(path.join(home, 'byos-backups')), `${label}: nothing created`);
    });
}

console.log('\nTest 12: a failed delete is reported and exits 1, other deletes still happen');
withDir((dir) => {
    const stuck = 'byos-20260101-000000.sqlite';
    const names = fortySnapshots();
    touch(dir, names);
    // A later file the same day keeps the daily/weekly rules from saving the
    // stuck entry, so the script really does try to delete it.
    fs.writeFileSync(path.join(dir, 'byos-20260101-120000.sqlite'), '');
    // A non-empty directory with a matching name: unlink() raises on it.
    fs.mkdirSync(path.join(dir, stuck));
    fs.writeFileSync(path.join(dir, stuck, 'keep.txt'), 'x');
    const r = runIn(dir, [dir]);
    check(r.status === 1, 'exit code 1', `status ${r.status}`);
    check(r.stderr.includes(`failed to remove ${stuck}`), 'stderr names the file that failed', r.stderr);
    check(fs.existsSync(path.join(dir, stuck, 'keep.txt')), 'the undeletable entry is untouched');
    const remaining = list(dir).filter((n) => n !== stuck && n !== 'byos-20260101-120000.sqlite');
    check(remaining.length < 40, 'other prunable files were still removed', `${remaining.length} remain`);
    check(r.stdout.split('\n').filter(Boolean).length === 40 - remaining.length,
        'one pruned line per file actually removed', r.stdout);
});

// ---- --max-age-hours (spec 10) ----------------------------------------------
// PRUNE_BACKUPS_NOW pins "now" (wall-clock digits, like the filenames) so
// every case is deterministic and independent of the machine's time zone.

const NOW_ENV = { PRUNE_BACKUPS_NOW: '20261201-120000' };
const NOW_MS = Date.UTC(2026, 11, 1, 12, 0, 0);
const hoursAgo = (h) => nameFromMs(NOW_MS - h * HOUR);

console.log('\nTest 13: fresh newest backup: exit 0, silent');
withDir((dir) => {
    touch(dir, [hoursAgo(1), hoursAgo(2)]);
    const r = run(['--max-age-hours', '6', dir], NOW_ENV);
    check(r.status === 0, 'exit code 0', `status ${r.status}`);
    check(r.stderr === '' && r.stdout === '', 'nothing printed', r.stderr + r.stdout);
});

console.log('\nTest 14: stale newest backup: one clear stderr line, exit 3');
withDir((dir) => {
    touch(dir, [hoursAgo(7), hoursAgo(30)]);
    const r = run(['--max-age-hours', '6', dir], NOW_ENV);
    check(r.status === 3, 'exit code 3', `status ${r.status}`);
    const lines = r.stderr.split('\n').filter(Boolean);
    check(lines.length === 1, 'exactly one stderr line', r.stderr);
    check(lines[0].includes(hoursAgo(7)) && lines[0].includes('7.0 hours old (limit 6 hours)'),
        'names the newest file, its age and the limit', r.stderr);
    check(lines[0].startsWith('[prune-backups]'), 'uses the script prefix', r.stderr);
});

console.log('\nTest 15: boundary: exactly N hours old is fine, N hours and a second is stale');
withDir((dir) => {
    touch(dir, [hoursAgo(6)]);
    check(run(['--max-age-hours', '6', dir], NOW_ENV).status === 0, 'exactly 6h: exit 0');
});
withDir((dir) => {
    touch(dir, [nameFromMs(NOW_MS - 6 * HOUR - 1000)]);
    check(run(['--max-age-hours', '6', dir], NOW_ENV).status === 3, '6h 1s: exit 3');
});
withDir((dir) => {
    touch(dir, [hoursAgo(1)]);
    check(run(['--max-age-hours', '0.5', dir], NOW_ENV).status === 3, 'fractional N works (1h old vs 0.5h)');
    check(run(['--max-age-hours=6', dir], NOW_ENV).status === 0, '--max-age-hours=6 form works');
    check(run([dir, '--max-age-hours', '6'], NOW_ENV).status === 0, 'flag may follow the directory');
});

console.log('\nTest 16: newest is judged by the filename timestamp, not by file order or mtime');
withDir((dir) => {
    touch(dir, [hoursAgo(20), hoursAgo(2), hoursAgo(40)]);
    fs.utimesSync(path.join(dir, hoursAgo(2)), new Date(0), new Date(0)); // ancient mtime
    check(run(['--max-age-hours', '6', dir], NOW_ENV).status === 0, 'fresh by name wins over old mtime');
});
withDir((dir) => {
    touch(dir, [hoursAgo(20)]);
    fs.writeFileSync(path.join(dir, 'byos-latest.sqlite'), '');
    fs.writeFileSync(path.join(dir, 'notes.txt'), '');
    check(run(['--max-age-hours', '6', dir], NOW_ENV).status === 3, 'files that do not match the name pattern are ignored');
});

console.log('\nTest 17: no backup at all: empty directory and missing directory both exit 3');
withDir((dir) => {
    const r = run(['--max-age-hours', '6', dir], NOW_ENV);
    check(r.status === 3, 'empty directory: exit code 3', `status ${r.status}`);
    check(r.stderr.split('\n').filter(Boolean).length === 1 && r.stderr.includes('no backup'),
        'empty directory: one line saying there is no backup', r.stderr);
});
withDir((dir) => {
    const missing = path.join(dir, 'nope');
    const r = run(['--max-age-hours', '6', missing], NOW_ENV);
    check(r.status === 3, 'missing directory: exit code 3', `status ${r.status}`);
    check(r.stderr.includes('no backup') && r.stderr.includes(missing) && r.stderr.split('\n').filter(Boolean).length === 1,
        'missing directory: one line saying so and naming it', r.stderr);
    check(run(['--max-age-hours', '6', dir, '--max-age-hours=x'], NOW_ENV).status === 2, 'a bad value anywhere is a usage error');
    check(run(['--max-age-hours', '6', dir], { PRUNE_BACKUPS_NOW: 'garbage' }).status === 2, 'a malformed PRUNE_BACKUPS_NOW is a usage-style error');
});

console.log('\nTest 18: bad N: exit 2 with a usage line, nothing deleted');
for (const bad of ['0', '-3', 'abc', '', 'nan', 'inf', '1e999']) {
    withDir((dir) => {
        const names = fortySnapshots();
        touch(dir, names);
        const r = run(['--max-age-hours', bad, dir], NOW_ENV);
        check(r.status === 2, `N=${JSON.stringify(bad)}: exit code 2`, `status ${r.status}`);
        check(r.stderr.includes('usage'), `N=${JSON.stringify(bad)}: prints a usage line`, r.stderr);
        sameList(list(dir), names, `N=${JSON.stringify(bad)}: nothing deleted`);
    });
}
withDir((dir) => {
    const r = run([dir, '--max-age-hours'], NOW_ENV);
    check(r.status === 2 && r.stderr.includes('usage'), 'missing value: exit 2 with usage', `status ${r.status} ${r.stderr}`);
});

console.log('\nTest 19: pruning still runs before the age verdict');
withDir((dir) => {
    // 40 old snapshots, all stale at the pinned "now": prune deletes, then exit 3.
    const start = NOW_MS - 30 * DAY;
    const names = [];
    for (let i = 0; i < 40; i++) names.push(nameFromMs(start + i * HOUR));
    touch(dir, names);
    const r = run(['--max-age-hours', '6', dir], NOW_ENV);
    check(r.status === 3, 'stale: exit code 3', `status ${r.status}`);
    check(list(dir).length < 40, 'old snapshots were still pruned', `${list(dir).length} remain`);
    check(r.stdout.split('\n').filter(Boolean).length === 40 - list(dir).length, 'pruned lines printed on stdout', r.stdout);
});

console.log('\nTest 19b: stale wins over a failed delete (exit 3, not 1), and the failure is still reported');
withDir((dir) => {
    const stuck = 'byos-20260101-000000.sqlite';
    const start = Date.UTC(2026, 9, 1, 0, 0, 0);
    for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(dir, nameFromMs(start + i * HOUR)), '');
    fs.writeFileSync(path.join(dir, 'byos-20260101-120000.sqlite'), '');
    // Same recipe as Test 12: a non-empty directory with a matching name can't be unlinked.
    fs.mkdirSync(path.join(dir, stuck));
    fs.writeFileSync(path.join(dir, stuck, 'keep.txt'), 'x');
    const r = run(['--max-age-hours', '6', dir], NOW_ENV);
    check(r.status === 3, 'exit code 3', `status ${r.status}`);
    check(r.stderr.includes(`failed to remove ${stuck}`), 'the failed delete is still reported', r.stderr);
    check(r.stderr.includes('hours old (limit 6 hours)'), 'and so is the stale verdict', r.stderr);
});

console.log('\nTest 20: without the flag nothing changes');
withDir((dir) => {
    touch(dir, [hoursAgo(500)]);
    const r = run([dir], NOW_ENV);
    check(r.status === 0 && r.stderr === '', 'stale backup, no flag: exit 0, silent', `status ${r.status} ${r.stderr}`);
});
withDir((dir) => {
    const r = run([dir], NOW_ENV);
    check(r.status === 0 && r.stderr === '', 'empty directory, no flag: exit 0, silent', `status ${r.status} ${r.stderr}`);
});
withDir((dir) => {
    const r = run([path.join(dir, 'nope')], NOW_ENV);
    check(r.status === 0 && r.stderr.includes('no such directory'), 'missing directory, no flag: exit 0 as before', `status ${r.status}`);
});

console.log('\nTest 21: refusing the current directory still wins');
withDir((dir) => {
    const r = runIn(dir, ['--max-age-hours', '6', '.'], NOW_ENV);
    check(r.status === 2 && r.stderr.includes('refusing'), 'exit 2 refusing, with the flag too', `status ${r.status} ${r.stderr}`);
});

console.log('\nTest 22: the directory can come from BYOS_BACKUP_DIR with the flag');
withDir((dir) => {
    touch(dir, [hoursAgo(9)]);
    const r = run(['--max-age-hours', '6'], { ...NOW_ENV, BYOS_BACKUP_DIR: dir });
    check(r.status === 3, 'stale via env dir: exit 3', `status ${r.status}`);
});


console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
