#!/usr/bin/env node

/**
 * Tests for TrmnlStalenessAlertState
 * Run with: node server/trmnl-staleness-alert.test.js
 */

const { TrmnlStalenessAlertState } = require('./trmnl-staleness-alert');

let testsPassed = 0;
let testsFailed = 0;

function assert(condition, message) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}`);
        testsFailed++;
    }
}

const MIN = 60 * 1000;
const T0 = 1_700_000_000_000;

function runTests() {
    console.log('\n🧪 Running TrmnlStalenessAlertState Tests\n');

    console.log('Healthy sources:');
    {
        const s = new TrmnlStalenessAlertState();
        for (const source of ['api', 'cache', 'mock']) {
            const d = s.evaluate({ source, fetchedAt: T0 }, T0);
            assert(!d.stale && !d.notify, `${source} is healthy`);
        }
    }

    console.log('\nFailure before threshold:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 }, T0 + 10 * MIN);
        const d = s.evaluate({ source: 'expired-cache', fetchedAt: T0 }, T0 + 25 * MIN);
        assert(!d.stale && !d.notify, 'failing for 15 min stays quiet');
        assert(d.staleMinutes === 25, 'staleMinutes reports screen age');
        assert(d.failingMinutes === 15, 'failingMinutes reports time since first failure');
    }

    console.log('\nNotify once failing past threshold:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 }, T0 + 15 * MIN);
        const first = s.evaluate({ source: 'expired-cache', fetchedAt: T0 }, T0 + 60 * MIN);
        assert(first.stale && first.notify, 'failing 45 min notifies');
        assert(first.staleMinutes === 60 && first.hadScreen, 'carries screen age and hadScreen');
        const second = s.evaluate({ source: 'expired-cache', fetchedAt: T0 }, T0 + 75 * MIN);
        assert(second.stale && !second.notify, 'latch holds — no repeat notification');
    }

    console.log('\nSlow renders that land in the background are not an outage:');
    {
        // 2026-11-03: every poll hit the 15s wait and served expired-cache,
        // but each background render finished seconds later.
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 - 15 * MIN }, T0);
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 1 * MIN }, T0 + 15 * MIN);
        const d = s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 16 * MIN }, T0 + 31 * MIN);
        assert(!d.stale && !d.notify, 'three slow-but-landing renders stay quiet');
        assert(d.failingMinutes === 0, 'clock restarts when a fetch lands');
        assert(d.staleMinutes === 15, 'staleMinutes still reports screen age');
    }

    console.log('\nOutage after a slow render still alerts:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 - 15 * MIN }, T0);
        // background render landed at T0+1, then BYOS went down
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 1 * MIN }, T0 + 15 * MIN);
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 1 * MIN }, T0 + 30 * MIN);
        const quiet = s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 1 * MIN }, T0 + 45 * MIN);
        assert(!quiet.notify, 'quiet at exactly the threshold');
        const d = s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 1 * MIN }, T0 + 60 * MIN);
        assert(d.stale && d.notify, 'notifies once fetches stop landing for 30+ min');
        assert(d.staleMinutes === 59, 'reports real screen age');
    }

    console.log('\nRe-arm on recovery:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 }, T0);
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 }, T0 + 45 * MIN);
        const ok = s.evaluate({ source: 'api', fetchedAt: T0 + 50 * MIN }, T0 + 50 * MIN);
        assert(!ok.stale && !ok.notify, 'successful fetch clears the episode');
        s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 50 * MIN }, T0 + 60 * MIN);
        const again = s.evaluate({ source: 'expired-cache', fetchedAt: T0 + 50 * MIN }, T0 + 95 * MIN);
        assert(again.notify, 'a new episode past threshold notifies again');
    }

    console.log('\nNo cached screen at all:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        const early = s.evaluate(null, T0);
        assert(!early.notify && !early.hadScreen, 'null result anchors to first failure, quiet at first');
        const later = s.evaluate(null, T0 + 31 * MIN);
        assert(later.notify && !later.hadScreen, 'null result notifies once threshold passes from first failure');
    }

    console.log('\nOvernight gap is not an outage (2026-10 regression):');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        // Last fetch 21:45, nothing overnight, 07:00 render slow -> expired-cache.
        const morning = s.evaluate({ source: 'expired-cache', fetchedAt: T0 - 555 * MIN }, T0);
        assert(!morning.notify, 'first morning poll with a 9h-old cache does not alert');
        assert(morning.staleMinutes === 555, 'still reports the real screen age');
        const next = s.evaluate({ source: 'cache', fetchedAt: T0 + 2 * MIN }, T0 + 15 * MIN);
        assert(!next.stale, 'background fetch landing clears it');
    }

    console.log('\nOne bad poll at night and one in the morning (spec 90):');
    {
        const bad = (fetchedAt) => ({ source: 'expired-cache', fetchedAt });
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate(bad(T0 - 60 * MIN), T0);
        const morning = s.evaluate(bad(T0 - 60 * MIN), T0 + 9 * 60 * MIN);
        assert(!morning.stale && !morning.notify, 'failing at 0 and 9 h later does not alert');
        assert(morning.failingMinutes === 0, 'the clock restarted at the morning poll');
        let notifies = 0;
        for (const m of [15, 30, 45]) {
            const d = s.evaluate(bad(T0 - 60 * MIN), T0 + 9 * 60 * MIN + m * MIN);
            if (d.notify) notifies++;
            if (m === 30) assert(!d.notify, 'quiet at exactly 30 min');
        }
        assert(notifies === 1, 'then one alert after more than 30 min of polls');
    }

    console.log('\nAn outage already reported is not reported again next morning:');
    {
        const bad = { source: 'expired-cache', fetchedAt: T0 - 60 * MIN };
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate(bad, T0);
        assert(s.evaluate(bad, T0 + 45 * MIN).notify, 'first alert fires');
        const morning = s.evaluate(bad, T0 + 45 * MIN + 9 * 60 * MIN);
        assert(!morning.notify, 'the 9 h gap poll does not alert again');
        let again = false;
        for (let m = 15; m <= 60; m += 15) {
            if (s.evaluate(bad, T0 + 45 * MIN + 9 * 60 * MIN + m * MIN).notify) again = true;
        }
        assert(!again, 'failing for 1 h more does not alert again');
    }

    console.log('\nA failed send still has its retries after a long gap:');
    {
        const bad = { source: 'expired-cache', fetchedAt: T0 - 60 * MIN };
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate(bad, T0);
        s.evaluate(bad, T0 + 45 * MIN);
        s.sendFailed(s.retry.id); // attempt 1 failed
        s.evaluate(bad, T0 + 10 * 60 * MIN); // morning: restart, not cleared
        assert(s.retry.attempts === 1, 'retry count survives the restart');
    }

    console.log('\nThe gap is measured from the last failing poll, not from the first:');
    {
        const bad = { source: 'expired-cache', fetchedAt: T0 - 60 * MIN };
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate(bad, T0);
        // exactly 60 min gap: clock not restarted
        const d = s.evaluate(bad, T0 + 60 * MIN);
        assert(d.failingMinutes === 60 && d.notify, 'gap of exactly 60 min keeps the clock');
        const s2 = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s2.evaluate(bad, T0);
        const d2 = s2.evaluate(bad, T0 + 60 * MIN + 1);
        assert(d2.failingMinutes === 0 && !d2.notify, 'a gap just over 60 min restarts it');
        // long outage polled every 15 min for 10 h never has a long gap
        const s3 = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        let n = 0;
        for (let m = 0; m <= 600; m += 15) if (s3.evaluate(bad, T0 + m * MIN).notify) n++;
        assert(n === 1, 'a 10 h outage polled every 15 min alerts once');
    }

    console.log('\nA threshold above maxGapMs still alerts (the gap is between polls):');
    {
        const bad = { source: 'expired-cache', fetchedAt: T0 - 60 * MIN };
        const s = new TrmnlStalenessAlertState({ thresholdMs: 90 * MIN });
        let n = 0;
        for (let m = 0; m <= 120; m += 15) if (s.evaluate(bad, T0 + m * MIN).notify) n++;
        assert(n === 1, 'thresholdMs 90 min, failing every 15 min for 2 h: one alert');
    }

    console.log('\nSparse polls past the threshold still alert:');
    {
        const bad = { source: 'expired-cache', fetchedAt: T0 - 60 * MIN };
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate(bad, T0);
        assert(s.evaluate(bad, T0 + 45 * MIN).notify, 'failing at 0 and at 45 min alerts at 45');
    }

    console.log('\nmaxGapMs is configurable:');
    {
        const bad = { source: 'expired-cache', fetchedAt: T0 - 60 * MIN };
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN, maxGapMs: 20 * MIN });
        s.evaluate(bad, T0);
        const d = s.evaluate(bad, T0 + 25 * MIN);
        assert(d.failingMinutes === 0, 'a 25 min gap restarts the clock when maxGapMs is 20 min');
    }

    console.log('\nRecovery clears the last-failure memory:');
    {
        const bad = { source: 'expired-cache', fetchedAt: T0 };
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        s.evaluate(bad, T0);
        s.evaluate({ source: 'api', fetchedAt: T0 + 5 * MIN }, T0 + 5 * MIN);
        assert(s.lastFailureAt === null, 'lastFailureAt is cleared by a healthy result');
    }

    console.log('\nA failed send re-arms, at most 3 attempts per episode:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        const bad = { source: 'expired-cache', fetchedAt: T0 };
        s.evaluate(bad, T0 + 5 * MIN);
        assert(s.evaluate(bad, T0 + 40 * MIN).notify, 'attempt 1 fires');
        assert(s.sendFailed(s.retry.id) === true, 'failure 1 re-arms');
        assert(s.evaluate(bad, T0 + 45 * MIN).notify, 'attempt 2 fires');
        assert(s.sendFailed(s.retry.id) === true, 'failure 2 re-arms');
        assert(s.evaluate(bad, T0 + 50 * MIN).notify, 'attempt 3 fires');
        assert(s.sendFailed(s.retry.id) === false, 'failure 3 does not re-arm');
        assert(!s.evaluate(bad, T0 + 55 * MIN).notify, 'latched until the episode ends');
    }

    console.log('\nSuccess after a failure latches normally:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        const bad = { source: 'expired-cache', fetchedAt: T0 };
        s.evaluate(bad, T0 + 5 * MIN);
        s.evaluate(bad, T0 + 40 * MIN);
        s.sendFailed(s.retry.id);
        assert(s.evaluate(bad, T0 + 45 * MIN).notify, 'retry fires');
        assert(!s.evaluate(bad, T0 + 50 * MIN).notify, 'no repeat once it got through');
    }

    console.log('\nTry count resets when BYOS recovers:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        const bad = { source: 'expired-cache', fetchedAt: T0 };
        s.evaluate(bad, T0 + 5 * MIN);
        for (const m of [40, 45, 50]) { s.evaluate(bad, T0 + m * MIN); s.sendFailed(s.retry.id); }
        s.evaluate({ source: 'api', fetchedAt: T0 + 60 * MIN }, T0 + 60 * MIN);
        const bad2 = { source: 'expired-cache', fetchedAt: T0 + 60 * MIN };
        s.evaluate(bad2, T0 + 70 * MIN);
        assert(s.evaluate(bad2, T0 + 110 * MIN).notify, 'new episode alerts');
        assert(s.sendFailed(s.retry.id) === true, 'with a fresh 3 tries');
    }

    console.log('\nsendFailed is a no-op when BYOS recovered mid-send:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        assert(s.sendFailed(s.retry.id) === false, 'nothing pending -> no re-arm');
        const bad = { source: 'expired-cache', fetchedAt: T0 };
        s.evaluate(bad, T0 + 5 * MIN);
        s.evaluate(bad, T0 + 40 * MIN);
        s.evaluate({ source: 'api', fetchedAt: T0 + 41 * MIN }, T0 + 41 * MIN);
        assert(s.sendFailed(s.retry.id) === false, 'late failure after recovery does not re-arm');
    }

    console.log('\nA late failure from a previous episode never re-arms a new one:');
    {
        const s = new TrmnlStalenessAlertState({ thresholdMs: 30 * MIN });
        const bad = { source: 'expired-cache', fetchedAt: T0 };
        s.evaluate(bad, T0 + 5 * MIN);
        const old = s.evaluate(bad, T0 + 40 * MIN);
        s.evaluate({ source: 'api', fetchedAt: T0 + 41 * MIN }, T0 + 41 * MIN);
        const bad2 = { source: 'expired-cache', fetchedAt: T0 + 41 * MIN };
        s.evaluate(bad2, T0 + 50 * MIN);
        const fresh = s.evaluate(bad2, T0 + 90 * MIN);
        assert(old.notify && fresh.notify, 'both episodes alerted');
        assert(s.sendFailed(old.sendId) === false, 'episode A failure arriving late is ignored');
        assert(s.sendFailed(fresh.sendId) === true, "episode B's own failure re-arms");
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests();
