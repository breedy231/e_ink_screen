#!/usr/bin/env node

/**
 * Pins the failure alerting of scripts/backup-byos-db.sh, the hourly job
 * that is the only backup of the BYOS config database.
 *
 * Never touches Docker, the real container, ~/byos-backups or Discord: a
 * fake `docker` goes first on the PATH, the backup dir is a temp dir, and
 * JOB_ALERT points at a stub that appends to a file.
 * Needs bash, sqlite3 and python3 on the PATH.
 * Run with: node server/backup-byos-db.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'backup-byos-db.sh');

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

for (const tool of ['bash', 'sqlite3', 'python3']) {
    const probe = spawnSync(tool, ['--version'], { encoding: 'utf8' });
    if (probe.error || probe.status !== 0) {
        console.error(`FATAL: ${tool} is not on the PATH; backup-byos-db.sh cannot be tested.`);
        process.exit(1);
    }
}

// ---- helpers --------------------------------------------------------------

// The fake docker answers only the four calls the script makes. FAKE_RUNNING
// says whether the container is "up"; FAKE_DB is the file `docker cp` hands
// back as the snapshot.
const FAKE_DOCKER = `#!/bin/sh
[ -z "$DOCKER_LOG" ] || echo "$*" >> "$DOCKER_LOG"
case "$1" in
  inspect) [ "$FAKE_RUNNING" = 1 ] && echo true || { echo "Error: No such object" >&2; exit 1; } ;;
  exec) exit 0 ;;
  cp) cp "$FAKE_DB" "$3" ;;
  *) echo "fake docker: unexpected call: $*" >&2; exit 99 ;;
esac
`;

// Stands in for python3 (the script calls it only to run prune-backups.py) so a
// prune failure can be forced: exits with $FAKE_PRUNE_RC.
// Logs its arguments to $PY_LOG so a test can see which calls were made.
const FAKE_PYTHON = `#!/bin/sh
[ -z "$PY_LOG" ] || echo "$*" >> "$PY_LOG"
exit "$FAKE_PRUNE_RC"
`;

// Stands in for date so a run gets a fixed snapshot name: $FAKE_DATE for the
// name format, the real date for anything else (the alert path uses +%s).
const FAKE_DATE_SCRIPT = `#!/bin/sh
if [ "$1" = "+%Y%m%d-%H%M%S" ]; then echo "$FAKE_DATE"; else exec /bin/date "$@"; fi
`;

const ALERT_STUB = `#!/bin/sh
{ echo "TITLE=$1"; cat; echo "END"; } >> "$ALERT_LOG"
`;

function sqlite(file, sql) {
    const r = spawnSync('sqlite3', [file, sql], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`sqlite3 failed: ${r.stderr}`);
}

// One sandbox per test: fake docker, alert stub, fixture DBs, empty backup dir.
function withSandbox(fn) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'byos-backup-test-'));
    try {
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const stub = path.join(root, 'alert-stub.sh');
        fs.writeFileSync(stub, ALERT_STUB, { mode: 0o755 });

        const good = path.join(root, 'good.sqlite');
        sqlite(good, 'create table devices(id integer); insert into devices values (1);');
        const empty = path.join(root, 'empty.sqlite');
        sqlite(empty, 'create table devices(id integer);');
        const garbage = path.join(root, 'garbage.sqlite');
        fs.writeFileSync(garbage, 'this is not a sqlite database\n'.repeat(50));

        const sb = {
            root,
            dest: path.join(root, 'backups'),
            alertLog: path.join(root, 'alerts.log'),
            stub,
            db: { good, empty, garbage },
            env: {}
        };
        sb.state = path.join(sb.dest, '.alert-state');
        sb.dockerLog = path.join(root, 'docker.log');
        sb.pyLog = path.join(root, 'python.log');
        sb.pyCalls = () => (fs.existsSync(sb.pyLog)
            ? fs.readFileSync(sb.pyLog, 'utf8').split('\n').filter(Boolean)
            : []);
        sb.ageChecks = () => sb.pyCalls().filter((c) => c.includes('--max-age-hours'));
        // A snapshot-named empty file; `hoursAgo` null means the year-2020 one.
        sb.addSnapshot = (hoursAgo) => {
            fs.mkdirSync(sb.dest, { recursive: true });
            const stamp = hoursAgo === null ? '20200101-000000' : localStamp(new Date(Date.now() - hoursAgo * 3600 * 1000));
            fs.writeFileSync(path.join(sb.dest, `byos-${stamp}.sqlite`), '');
        };
        sb.dockerCalls = () => (fs.existsSync(sb.dockerLog)
            ? fs.readFileSync(sb.dockerLog, 'utf8').split('\n').filter(Boolean)
            : []);
        sb.run = (opts = {}) => {
            // A fake python3 goes first on the PATH only for runs that force a prune result.
            let pathDirs = bin;
            if (opts.pruneRc !== undefined) {
                const pyBin = path.join(root, 'bin-python');
                fs.mkdirSync(pyBin, { recursive: true });
                fs.writeFileSync(path.join(pyBin, 'python3'), FAKE_PYTHON, { mode: 0o755 });
                pathDirs = `${pyBin}${path.delimiter}${bin}`;
            }
            if (opts.fixedDate !== undefined) {
                const dateBin = path.join(root, 'bin-date');
                fs.mkdirSync(dateBin, { recursive: true });
                fs.writeFileSync(path.join(dateBin, 'date'), FAKE_DATE_SCRIPT, { mode: 0o755 });
                pathDirs = `${dateBin}${path.delimiter}${pathDirs}`;
            }
            const env = {
                ...process.env,
                DOCKER_LOG: sb.dockerLog,
                PY_LOG: sb.pyLog,
                FAKE_DATE: opts.fixedDate || '',
                PATH: `${pathDirs}${path.delimiter}${process.env.PATH}`,
                FAKE_PRUNE_RC: String(opts.pruneRc === undefined ? 0 : opts.pruneRc),
                BYOS_BACKUP_DIR: sb.dest,
                JOB_ALERT: stub,
                ALERT_LOG: sb.alertLog,
                FAKE_RUNNING: opts.running === false ? '0' : '1',
                FAKE_DB: opts.db || good,
                ...(opts.env || {})
            };
            // Inherited overrides must never steer a test at the real thing.
            delete env.BYOS_BACKUP_STATE;
            delete env.BYOS_CONTAINER;
            // `null` in opts.env means "unset this variable".
            for (const [key, value] of Object.entries(env)) if (value === null) delete env[key];
            return spawnSync('bash', [SCRIPT], { encoding: 'utf8', env, cwd: opts.cwd });
        };
        sb.alerts = () => (fs.existsSync(sb.alertLog)
            ? fs.readFileSync(sb.alertLog, 'utf8').split('END\n').filter(Boolean)
            : []);
        sb.snapshots = () => (fs.existsSync(sb.dest)
            ? fs.readdirSync(sb.dest).filter((n) => /^byos-\d{8}-\d{6}\.sqlite$/.test(n))
            : []);
        sb.files = () => (fs.existsSync(sb.dest) ? fs.readdirSync(sb.dest).sort() : []);
        sb.backdateAlert = (seconds) => {
            const text = fs.readFileSync(sb.state, 'utf8')
                .replace(/^last_alert=(\d+)$/m, (_, t) => `last_alert=${Number(t) - seconds}`);
            fs.writeFileSync(sb.state, text);
        };
        fn(sb);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

// Container down. The age check is stubbed to "backups are fresh" (fake python3
// exits 0), so the older tests keep testing the plain exit-4 path; the
// stale-backup rows below use DOWN_REAL, which runs the real prune-backups.py.
const DOWN = { running: false, pruneRc: 0 };
const DOWN_REAL = { running: false };

// YYYYMMDD-HHMMSS in the machine's local time, the format `date` writes in the script.
function localStamp(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---- tests ----------------------------------------------------------------

console.log('\nsuccess');
withSandbox((sb) => {
    const r = sb.run();
    check(r.status === 0, 'exit code 0', `status ${r.status}: ${r.stderr}`);
    check(sb.snapshots().length === 1, 'one snapshot is written', sb.files().join(', '));
    check(/wrote .*byos-\d{8}-\d{6}\.sqlite \(.*1 device\(s\)\)/.test(r.stdout), 'prints the "wrote" line', r.stdout);
    check(sb.alerts().length === 0, 'no alert');
    check(!fs.existsSync(sb.state), 'no latch file is left behind');
});

console.log('\ncontainer not running');
withSandbox((sb) => {
    let r = sb.run(DOWN);
    check(r.status === 4, 'first failed run exits 4, not 0', `status ${r.status}`);
    check(r.stderr.includes('is not running'), 'says the container is not running', r.stderr);
    check(sb.alerts().length === 0, 'first failed run does not alert (Docker may still be starting at login)');
    check(sb.snapshots().length === 0, 'no snapshot is written');

    r = sb.run(DOWN);
    check(r.status === 4, 'second failed run exits 4', `status ${r.status}`);
    check(sb.alerts().length === 1, 'second failed run in a row alerts', `${sb.alerts().length} alerts`);
    const alert = sb.alerts()[0] || '';
    check(alert.includes('TITLE=BYOS backup failed'), 'the title is the first argument', alert);
    check(alert.includes('is not running'), 'the body (stdin) carries the error text', alert);
    check(alert.includes('exit 4, 2 failed run(s) in a row'), 'the body carries the exit code and the count', alert);

    sb.run(DOWN);
    sb.run(DOWN);
    check(sb.alerts().length === 1, 'an ongoing outage does not alert again every run', `${sb.alerts().length} alerts`);

    sb.backdateAlert(24 * 3600 + 60);
    sb.run(DOWN);
    check(sb.alerts().length === 2, 'it alerts again once 24 hours have passed', `${sb.alerts().length} alerts`);
    sb.run(DOWN);
    check(sb.alerts().length === 2, 'and is latched again after that', `${sb.alerts().length} alerts`);
});

console.log('\nrecovery');
withSandbox((sb) => {
    sb.run(DOWN);
    sb.run(DOWN);
    check(sb.alerts().length === 1 && fs.existsSync(sb.state), 'outage is latched');

    const r = sb.run();
    check(r.status === 0, 'the next good run exits 0', `status ${r.status}: ${r.stderr}`);
    check(!fs.existsSync(sb.state), 'the good run clears the latch');
    check(r.stdout.includes('recovered after 2 failed run(s)'), 'the good run logs the recovery', r.stdout);
    check(sb.alerts().length === 1, 'recovery itself does not alert');

    sb.run(DOWN);
    check(sb.alerts().length === 1, 'a new outage starts counting from one again');
    sb.run(DOWN);
    check(sb.alerts().length === 2, 'and alerts on its own second failed run', `${sb.alerts().length} alerts`);
});

console.log('\na single failed run between good runs');
withSandbox((sb) => {
    sb.run();
    sb.run(DOWN);
    sb.run();
    sb.run(DOWN);
    check(sb.alerts().length === 0, 'non-consecutive "not running" failures never alert', `${sb.alerts().length} alerts`);
});

console.log('\nintegrity failure');
withSandbox((sb) => {
    let r = sb.run({ db: sb.db.garbage });
    check(r.status === 2, 'exit code 2', `status ${r.status}: ${r.stderr}`);
    check(sb.alerts().length === 1, 'alerts on the first failed run (not a startup race)', `${sb.alerts().length} alerts`);
    check((sb.alerts()[0] || '').includes('integrity check FAILED'), 'the alert carries the integrity message', sb.alerts()[0]);
    check(sb.snapshots().length === 0, 'the bad snapshot is not promoted');
    check(sb.files().some((n) => n.endsWith('.sqlite.corrupt')), 'the bad snapshot is kept as .corrupt', sb.files().join(', '));

    r = sb.run({ db: sb.db.garbage });
    check(r.status === 2 && sb.alerts().length === 1, 'the same failure an hour later is latched', `${sb.alerts().length} alerts`);
});

console.log('\nsnapshot with no devices');
withSandbox((sb) => {
    const r = sb.run({ db: sb.db.empty });
    check(r.status === 3, 'exit code 3', `status ${r.status}: ${r.stderr}`);
    check(sb.alerts().length === 1, 'alerts on the first failed run', `${sb.alerts().length} alerts`);
    check(sb.files().some((n) => n.endsWith('.sqlite.suspect')), 'the snapshot is kept as .suspect', sb.files().join(', '));
});

console.log('\na different failure during a latched outage');
withSandbox((sb) => {
    sb.run(DOWN);
    sb.run(DOWN);
    check(sb.alerts().length === 1, 'outage is latched');
    const r = sb.run({ db: sb.db.garbage });
    check(r.status === 2 && sb.alerts().length === 2, 'a new kind of failure alerts at once', `${sb.alerts().length} alerts`);
});

console.log('\na docker command that fails part-way');
withSandbox((sb) => {
    const r = sb.run({ db: path.join(sb.root, 'no-such-file.sqlite') });
    check(r.status !== 0, 'a failed `docker cp` fails the run', `status ${r.status}`);
    check(sb.alerts().length === 1, 'and alerts', `${sb.alerts().length} alerts`);
    check(sb.snapshots().length === 0, 'no snapshot is written');
});

console.log('\nalert helper missing (home-ai not checked out)');
withSandbox((sb) => {
    const gone = { ...DOWN, env: { JOB_ALERT: path.join(sb.root, 'no-such-helper.sh') } };
    sb.run(gone);
    const r = sb.run(gone);
    check(r.status === 4, 'the script still runs and exits 4', `status ${r.status}`);
    check(r.stderr.includes('cannot alert'), 'says it could not alert', r.stderr);
    sb.run(DOWN);
    check(sb.alerts().length === 1, 'the alert goes out once the helper is back (latch was not set)', `${sb.alerts().length} alerts`);
});

// A throwaway HOME and a fresh empty working directory: the folder the script
// picks must be <home>/byos-backups, and nothing may land in the cwd.
function withHomeAndCwd(fn) {
    withSandbox((sb) => {
        const home = path.join(sb.root, 'home');
        const cwd = path.join(sb.root, 'cwd');
        fs.mkdirSync(home);
        fs.mkdirSync(cwd);
        fn(sb, home, cwd);
    });
}
const homeSnapshots = (home) => {
    const dir = path.join(home, 'byos-backups');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^byos-\d{8}-\d{6}\.sqlite$/.test(n)) : [];
};

console.log('\nBYOS_BACKUP_DIR unset, empty, blank, or only dots and slashes ("." "./" "./." "././" ".//"): the default folder, nothing in the cwd');
for (const [label, value] of [['unset', null], ['empty', ''], ['whitespace only', '   '], ['"."', '.'], ['"./"', './'], ['"./."', './.'], ['"././"', '././'], ['".//"', './/'], ['"./././."', './././.'], ['"././/"', '././/'], ['"." with padding', '  .  '], ['"./." with padding', ' \t./.\t '], ['tab only', '\t'], ['newline only', '\n']]) {
    withHomeAndCwd((sb, home, cwd) => {
        const r = sb.run({ cwd, env: { HOME: home, BYOS_BACKUP_DIR: value } });
        check(r.status === 0, `${label}: exit code 0`, `status ${r.status}: ${r.stderr}`);
        check(homeSnapshots(home).length === 1, `${label}: the snapshot is in <HOME>/byos-backups`, fs.readdirSync(home).join(', '));
        check(fs.readdirSync(cwd).length === 0, `${label}: nothing was written to the current directory`, fs.readdirSync(cwd).join(', '));
    });
}

console.log('\nBYOS_BACKUP_DIR with surrounding whitespace and a real path: that path, trimmed');
withHomeAndCwd((sb, home, cwd) => {
    const r = sb.run({ cwd, env: { HOME: home, BYOS_BACKUP_DIR: `  ${sb.dest}  ` } });
    check(r.status === 0, 'exit code 0', `status ${r.status}: ${r.stderr}`);
    check(sb.snapshots().length === 1, 'the snapshot is in the trimmed path', sb.files().join(', '));
    check(fs.readdirSync(cwd).length === 0 && !fs.existsSync(path.join(home, 'byos-backups')), 'no stray folders elsewhere');
});

console.log('\nBYOS_BACKUP_DIR a real path: used as given (unchanged)');
withHomeAndCwd((sb, home, cwd) => {
    const r = sb.run({ cwd, env: { HOME: home } });
    check(r.status === 0 && sb.snapshots().length === 1, 'the snapshot is in the given folder', `status ${r.status}`);
    check(!fs.existsSync(path.join(home, 'byos-backups')), 'the default folder is not created');
});

// Relative values that are NOT just "the current directory" must still be used
// as given. The cwd is the throwaway <sandbox>/cwd, so nothing lands anywhere real.
console.log('\nBYOS_BACKUP_DIR a relative path with a real name or "..": used as given, not the default');
for (const [label, value, expected] of [
    ['"./x"', './x', 'x'],
    ['".hidden"', '.hidden', '.hidden'],
    ['"./.hidden"', './.hidden', '.hidden'],
    ['"./x/."', './x/.', 'x']
]) {
    withHomeAndCwd((sb, home, cwd) => {
        sb.run({ cwd, env: { HOME: home, BYOS_BACKUP_DIR: value } });
        const dir = path.join(cwd, expected);
        const snaps = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^byos-\d{8}-\d{6}\.sqlite$/.test(n)) : [];
        check(snaps.length === 1, `${label}: the snapshot is in <cwd>/${expected}`, fs.readdirSync(cwd).join(', '));
        check(!fs.existsSync(path.join(home, 'byos-backups')), `${label}: the default folder is not created`);
    });
}
for (const [label, value, where] of [['".."', '..', (cwd) => path.dirname(cwd)], ['"./.."', './..', (cwd) => path.dirname(cwd)]]) {
    withHomeAndCwd((sb, home, cwd) => {
        sb.run({ cwd, env: { HOME: home, BYOS_BACKUP_DIR: value } });
        const snaps = fs.readdirSync(where(cwd)).filter((n) => /^byos-\d{8}-\d{6}\.sqlite$/.test(n));
        check(snaps.length === 1, `${label}: the snapshot is in the parent of the cwd`, fs.readdirSync(where(cwd)).join(', '));
        check(!fs.existsSync(path.join(home, 'byos-backups')), `${label}: the default folder is not created`);
    });
}

console.log('\nprune-backups.py fails after the snapshot was written');
for (const pruneRc of [1, 2]) {
    withSandbox((sb) => {
        const r = sb.run({ pruneRc });
        check(r.status === 5, `prune exit ${pruneRc}: the run exits 5`, `status ${r.status}`);
        check(sb.snapshots().length === 1, `prune exit ${pruneRc}: the snapshot is kept`, sb.files().join(', '));
        check(r.stderr.includes(`snapshot saved, but pruning old backups failed (prune-backups.py exit ${pruneRc}) - old backups are not being removed`),
            `prune exit ${pruneRc}: the warning names the pruner's code`, r.stderr);
        check(sb.alerts().length === 1 && /exit 5\b/.test(sb.alerts()[0]), `prune exit ${pruneRc}: alerts at once, as exit 5`, sb.alerts().join('|'));
        check(sb.alerts()[0] && !sb.alerts()[0].includes('Newest good backup: none'), `prune exit ${pruneRc}: the alert knows the new snapshot exists`, sb.alerts().join('|'));
    });
}
withSandbox((sb) => {
    const r = sb.run({ pruneRc: 0 });
    check(r.status === 0 && sb.alerts().length === 0, 'prune exit 0: exit 0, no alert (unchanged)', `status ${r.status}`);
});
withSandbox((sb) => {
    sb.run({ pruneRc: 1 });
    sb.run({ pruneRc: 1 });
    check(sb.alerts().length === 1, 'a repeated prune failure is held to one alert (normal 24h latch)', `${sb.alerts().length} alerts`);
    const ok = sb.run();
    check(ok.status === 0 && !fs.existsSync(sb.state), 'the next good run clears the latch');
});
withSandbox((sb) => {
    // Exit 2 from the pruner must not be mistaken for the integrity failure (also 2).
    const r = sb.run({ pruneRc: 2 });
    check(r.status !== 2, 'a prune exit 2 is not reported as the integrity exit 2', `status ${r.status}`);
    check(!sb.files().some((n) => n.endsWith('.corrupt')), 'and nothing is marked corrupt');
});

console.log('\nthe repeated clock hour on DST fall-back: a snapshot with the same name is never overwritten');
const FIXED = '20261101-010500';
withSandbox((sb) => {
    fs.mkdirSync(sb.dest, { recursive: true });
    const existing = path.join(sb.dest, `byos-${FIXED}.sqlite`);
    fs.writeFileSync(existing, 'the earlier snapshot');
    const r = sb.run({ fixedDate: FIXED });
    check(r.status === 0, 'same name already there: exit code 0 (a skip is a success)', `status ${r.status}: ${r.stderr}`);
    check(fs.readFileSync(existing, 'utf8') === 'the earlier snapshot', 'the earlier snapshot is not overwritten');
    check(!sb.dockerCalls().some((c) => c.startsWith('cp ')), 'no docker cp was made', sb.dockerCalls().join(' | '));
    check(!sb.dockerCalls().some((c) => c.startsWith('exec ')), 'no docker exec was made', sb.dockerCalls().join(' | '));
    check(sb.alerts().length === 0, 'no alert');
    check(!fs.existsSync(sb.state), 'no latch file');
    check(r.stderr.includes(`already exists (clock went back?) - skipping this run`) && r.stderr.includes(existing), 'says it is skipping, on stderr', r.stderr);
    check(sb.files().join(',') === `byos-${FIXED}.sqlite`, 'nothing else was written', sb.files().join(', '));
});
withSandbox((sb) => {
    const r = sb.run({ fixedDate: FIXED });
    check(r.status === 0, 'no file with that name: exit code 0', `status ${r.status}: ${r.stderr}`);
    check(sb.files().includes(`byos-${FIXED}.sqlite`), 'a normal backup is written under the fixed name', sb.files().join(', '));
    check(sb.dockerCalls().some((c) => c.startsWith('cp ')), 'docker cp was called');
    check(!r.stderr.includes('skipping this run'), 'no skip message');
});
withSandbox((sb) => {
    fs.mkdirSync(sb.dest, { recursive: true });
    const other = path.join(sb.dest, 'byos-20261101-010459.sqlite');
    fs.writeFileSync(other, 'a different second');
    const r = sb.run({ fixedDate: FIXED });
    check(r.status === 0, 'existing file is a different second: exit code 0', `status ${r.status}: ${r.stderr}`);
    check(fs.readFileSync(other, 'utf8') === 'a different second', 'the other snapshot is untouched');
    check(sb.files().includes(`byos-${FIXED}.sqlite`), 'and a normal backup is written', sb.files().join(', '));
});

withSandbox((sb) => {
    // exit 0 only ends the backup subshell, so the skip takes the normal success path.
    sb.run(DOWN);
    sb.run(DOWN);
    check(fs.existsSync(sb.state), 'outage is latched before the skip');
    fs.writeFileSync(path.join(sb.dest, `byos-${FIXED}.sqlite`), 'the earlier snapshot');
    const r = sb.run({ fixedDate: FIXED });
    check(r.status === 0 && r.stderr.includes('skipping this run'), 'skip with a latch present: exit 0', `status ${r.status}`);
    check(!fs.existsSync(sb.state), 'the skip clears the latch, like any success');
    check(sb.alerts().length === 1, 'and sends no new alert', `${sb.alerts().length} alerts`);
});

console.log('\nstale-backup check while the container is down (spec 23)');
withSandbox((sb) => {
    sb.addSnapshot(1);
    let r = sb.run(DOWN_REAL);
    check(r.status === 4, 'newest backup 1 hour old: exit 4, unchanged', `status ${r.status}: ${r.stderr}`);
    check(sb.alerts().length === 0, 'first run: no alert');
    r = sb.run(DOWN_REAL);
    check(r.status === 4 && sb.alerts().length === 1, 'second run: still exit 4, one alert', `status ${r.status}, ${sb.alerts().length} alerts`);
    check(sb.alerts()[0].includes('exit 4,'), 'the alert says exit 4', sb.alerts()[0]);
});
withSandbox((sb) => {
    sb.addSnapshot(null);
    let r = sb.run(DOWN_REAL);
    check(r.status === 6, 'newest backup from 2020, first run: exit 6', `status ${r.status}: ${r.stderr}`);
    check(sb.alerts().length === 0, 'first run: no alert (failures = 1; may be the login run)', `${sb.alerts().length} alerts`);
    r = sb.run(DOWN_REAL);
    check(r.status === 6, 'second run in a row: exit 6', `status ${r.status}`);
    check(sb.alerts().length === 1, 'second run: one alert', `${sb.alerts().length} alerts`);
    const alert = sb.alerts()[0] || '';
    check(/hours old/.test(alert), 'the alert body carries the "hours old" line', alert);
    check(alert.includes('exit 6, 2 failed run(s) in a row'), 'and the exit code and count', alert);
    check(alert.includes('is not running'), 'and the container message', alert);
    r = sb.run(DOWN_REAL);
    check(r.status === 6 && sb.alerts().length === 1, 'third run right after: exit 6, no second alert (24h latch)', `status ${r.status}, ${sb.alerts().length} alerts`);
    check(sb.snapshots().length === 1, 'the stale snapshot is kept, not pruned away', sb.files().join(', '));
    sb.backdateAlert(24 * 3600 + 60);
    sb.run(DOWN_REAL);
    check(sb.alerts().length === 2, 'it alerts again after 24 hours', `${sb.alerts().length} alerts`);
});
withSandbox((sb) => {
    let r = sb.run(DOWN_REAL);
    check(r.status === 6, 'no backups at all, first run: exit 6', `status ${r.status}: ${r.stderr}`);
    check(sb.alerts().length === 0, 'first run: no alert');
    r = sb.run(DOWN_REAL);
    check(r.status === 6 && sb.alerts().length === 1, 'second run: exit 6, alert', `status ${r.status}, ${sb.alerts().length} alerts`);
    check(/no backup found/.test(sb.alerts()[0] || ''), 'the alert says no backup was found', sb.alerts()[0]);
});
withSandbox((sb) => {
    // An outage first latched as exit 4 (fresh backup) turns into exit 6 as the backup ages.
    sb.addSnapshot(1);
    sb.run(DOWN_REAL);
    sb.run(DOWN_REAL);
    check(sb.alerts().length === 1, 'exit 4 outage is latched');
    fs.rmSync(path.join(sb.dest, fs.readdirSync(sb.dest).find((n) => n.endsWith('.sqlite'))));
    sb.addSnapshot(null);
    const r = sb.run(DOWN_REAL);
    check(r.status === 6 && sb.alerts().length === 2, 'the code changing to 6 alerts at once', `status ${r.status}, ${sb.alerts().length} alerts`);
});
withSandbox((sb) => {
    const r = sb.run({ pruneRc: 0 });
    check(r.status === 0, 'container up, backup succeeds: exit 0', `status ${r.status}`);
    check(sb.ageChecks().length === 0, 'the age check is not run', sb.pyCalls().join(' | '));
    check(sb.pyCalls().length === 1, 'only the usual prune call is made', sb.pyCalls().join(' | '));
});
withSandbox((sb) => {
    sb.addSnapshot(null);
    const r = sb.run({ ...DOWN, pruneRc: 0 });
    check(r.status === 4, 'age check exits 0: the exit stays 4', `status ${r.status}`);
    check(sb.ageChecks().length === 1 && /--max-age-hours 6 /.test(sb.ageChecks()[0]) && sb.ageChecks()[0].endsWith(sb.dest), 'it is called with --max-age-hours 6 and the backup dir', sb.pyCalls().join(' | '));
});
withSandbox((sb) => {
    sb.addSnapshot(null);
    sb.run({ ...DOWN, pruneRc: 1 });
    const r = sb.run({ ...DOWN, pruneRc: 1 });
    check(r.status === 4, 'age check itself exits 1: the exit stays 4', `status ${r.status}`);
    check(/age check could not run \(prune-backups\.py exit 1\)/.test(r.stderr), 'and a line says the check could not run', r.stderr);
    check(sb.alerts().length === 1 && sb.alerts()[0].includes('age check could not run'), 'the alert carries that line', sb.alerts()[0]);
});
withSandbox((sb) => {
    sb.addSnapshot(null);
    const r = sb.run({ ...DOWN, pruneRc: 2 });
    check(r.status === 4 && /exit 2\)/.test(r.stderr), 'age check exits 2: the exit stays 4, check could not run', `status ${r.status}: ${r.stderr}`);
});
withSandbox((sb) => {
    let r = sb.run({ db: sb.db.garbage, pruneRc: 0 });
    check(r.status === 2 && sb.alerts().length === 1, 'integrity failure: exit 2, alert on the first run (unchanged)', `status ${r.status}`);
    r = sb.run({ db: sb.db.empty, pruneRc: 0 });
    check(r.status === 3 && sb.alerts().length === 2, 'no devices: exit 3, alert on the first run (unchanged)', `status ${r.status}`);
    r = sb.run({ pruneRc: 1 });
    check(r.status === 5 && sb.alerts().length === 3, 'prune failed: exit 5, alert (unchanged)', `status ${r.status}`);
    check(sb.ageChecks().length === 0, 'none of those ran the age check', sb.pyCalls().join(' | '));
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
