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
case "$1" in
  inspect) [ "$FAKE_RUNNING" = 1 ] && echo true || { echo "Error: No such object" >&2; exit 1; } ;;
  exec) exit 0 ;;
  cp) cp "$FAKE_DB" "$3" ;;
  *) echo "fake docker: unexpected call: $*" >&2; exit 99 ;;
esac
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
        sb.run = (opts = {}) => {
            const env = {
                ...process.env,
                PATH: `${bin}${path.delimiter}${process.env.PATH}`,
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
            return spawnSync('bash', [SCRIPT], { encoding: 'utf8', env });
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

const DOWN = { running: false };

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

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
