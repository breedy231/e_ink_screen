#!/usr/bin/env node

/**
 * Tests for FeedAlertState: when a broken data feed deserves a Discord alert.
 * Run with: node server/feed-alert.test.js
 */

const { FeedAlertState, FEED_LABELS, MIN_FAILURES, feedLabel } = require('./feed-alert');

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
const HOUR = 60 * MIN;
const T0 = 1_700_000_000_000;
const TWO_HOURS = 2 * HOUR;

function failing(failures, failingSince = T0) {
    return { state: 'failing', lastOkAt: null, failingSince, failures, lastError: 'boom' };
}
function ok() {
    return { state: 'ok', lastOkAt: T0, failingSince: null, failures: 0, lastError: null };
}

function runTests() {
    console.log('\n🧪 Running FeedAlertState Tests\n');

    console.log('Below the threshold, then at it:');
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        let d;
        for (let i = 1; i <= 5; i++) {
            d = s.evaluate(failing(i), T0 + i * 23 * MIN); // last one at 1h55
        }
        assert(!d.notify, '5 failures in under 2 h: no alert');
        d = s.evaluate(failing(6), T0 + 119 * MIN);
        assert(!d.notify && d.failingMinutes === 119, '1 h 59 min: no alert');
        d = s.evaluate(failing(7), T0 + TWO_HOURS);
        assert(d.notify === true, 'at 2 h: alert');
        assert(d.failingMinutes === 120, 'failingMinutes is 120');
        assert(typeof d.sendId === 'number', 'a sendId comes with the alert');
        d = s.evaluate(failing(8), T0 + TWO_HOURS + 5 * MIN);
        assert(!d.notify && d.sendId === undefined, 'more failures after it: quiet');
        d = s.evaluate(failing(40), T0 + 30 * HOUR);
        assert(!d.notify, 'still quiet a day later');
    }

    console.log('\nRe-arming after ok:');
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        assert(s.evaluate(failing(5), T0 + TWO_HOURS).notify, 'first outage alerts');
        const d = s.evaluate(ok(), T0 + 3 * HOUR);
        assert(!d.notify && d.failingMinutes === null, 'ok: no alert, failingMinutes null');
        const later = T0 + 10 * HOUR;
        assert(!s.evaluate(failing(1, later), later).notify, 'new outage starts quietly');
        assert(!s.evaluate(failing(4, later), later + TWO_HOURS - MIN).notify, 'new outage below 2 h: quiet');
        const again = s.evaluate(failing(5, later), later + TWO_HOURS);
        assert(again.notify && again.failingMinutes === 120, 'new outage of 2 h alerts again');
    }

    console.log('\nA changed failingSince is a new episode:');
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        assert(s.evaluate(failing(5), T0 + TWO_HOURS).notify, 'first episode alerts');
        assert(!s.evaluate(failing(6), T0 + 3 * HOUR).notify, 'quiet within it');
        const since2 = T0 + 4 * HOUR;
        // no ok seen in between (e.g. the tracker restarted and failed again)
        assert(!s.evaluate(failing(3, since2), since2 + HOUR).notify, 'new failingSince, below threshold: quiet');
        assert(s.evaluate(failing(4, since2), since2 + TWO_HOURS).notify, 'alerts again for the new episode');
    }

    console.log('\nFailures that are far apart (minFailures):');
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        let d = s.evaluate(failing(1), T0);
        assert(!d.notify, 'first failure: no alert');
        d = s.evaluate(failing(2), T0 + 9 * HOUR);
        assert(!d.notify && d.failingMinutes === 540, '2 failures 9 h apart: no alert');
        d = s.evaluate(failing(3), T0 + 24 * HOUR);
        assert(d.notify, 'the third failure alerts');

        const s2 = new FeedAlertState({ thresholdMs: TWO_HOURS, minFailures: 2 });
        s2.evaluate(failing(1), T0);
        assert(s2.evaluate(failing(2), T0 + 9 * HOUR).notify, 'minFailures 2: alert on the second');

        const s3 = new FeedAlertState({ thresholdMs: TWO_HOURS });
        assert(s3.minFailures === 3, 'default minFailures is 3');
    }

    console.log('\nStates that never alert:');
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        for (const state of ['unconfigured', 'unknown', 'ok']) {
            const d = s.evaluate({ state, lastOkAt: null, failingSince: T0, failures: 9, lastError: null }, T0 + 9 * HOUR);
            assert(!d.notify && d.failingMinutes === null, `${state}: never`);
        }
    }

    console.log('\nsendFailed:');
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        const d1 = s.evaluate(failing(5), T0 + TWO_HOURS);
        assert(d1.notify, 'send 1 goes out');
        assert(s.sendFailed(d1.sendId) === true, 'send 1 failed: will retry');
        const d2 = s.evaluate(failing(6), T0 + TWO_HOURS + 5 * MIN);
        assert(d2.notify && d2.sendId !== d1.sendId, 'send 2 goes out with a new id');
        assert(s.sendFailed(d1.sendId) === false, 'the old id does nothing');
        assert(!s.evaluate(failing(7), T0 + 3 * HOUR).notify, 'old id did not re-arm');
        assert(s.sendFailed(d2.sendId) === true, 'send 2 failed: will retry');
        const d3 = s.evaluate(failing(8), T0 + 3 * HOUR);
        assert(d3.notify, 'send 3 goes out');
        assert(s.sendFailed(d3.sendId) === false, 'send 3 failed: no more tries');
        assert(!s.evaluate(failing(9), T0 + 4 * HOUR).notify, 'quiet after three sends');
    }
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        const d = s.evaluate(failing(5), T0 + TWO_HOURS);
        s.evaluate(ok(), T0 + 3 * HOUR);
        assert(s.sendFailed(d.sendId) === false, 'sendFailed after ok: false');
        assert(!s.evaluate(ok(), T0 + 4 * HOUR).notify, 'and no effect');
        assert(s.sendFailed(999) === false, 'unknown id: false');
    }
    {
        // A failure that comes back after a new episode fired must not re-arm it.
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        const old = s.evaluate(failing(5), T0 + TWO_HOURS);
        s.evaluate(ok(), T0 + 3 * HOUR);
        const since = T0 + 5 * HOUR;
        const fresh = s.evaluate(failing(5, since), since + TWO_HOURS);
        assert(fresh.notify, 'second episode alerts');
        assert(s.sendFailed(old.sendId) === false, 'first episode send id is stale');
        assert(!s.evaluate(failing(6, since), since + 3 * HOUR).notify, 'second episode stays latched');
    }
    {
        // Each episode gets a fresh budget of three sends.
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        let d = s.evaluate(failing(5), T0 + TWO_HOURS);
        s.sendFailed(d.sendId);
        d = s.evaluate(failing(6), T0 + TWO_HOURS + MIN);
        s.sendFailed(d.sendId);
        s.evaluate(ok(), T0 + 3 * HOUR);
        const since = T0 + 6 * HOUR;
        d = s.evaluate(failing(5, since), since + TWO_HOURS);
        assert(d.notify && s.sendFailed(d.sendId) === true, 'new episode: budget is fresh');
    }

    console.log('\nMissing or odd data:');
    {
        const s = new FeedAlertState({ thresholdMs: TWO_HOURS });
        const cases = [
            ['no failures field', { state: 'failing', failingSince: T0 }],
            ['no failingSince field', { state: 'failing', failures: 9 }],
            ['failingSince null', { state: 'failing', failingSince: null, failures: 9 }],
            ['failures NaN', { state: 'failing', failingSince: T0, failures: NaN }],
            ['empty object', {}],
            ['null', null],
            ['undefined', undefined],
        ];
        for (const [label, health] of cases) {
            let d;
            let threw = false;
            try { d = s.evaluate(health, T0 + 9 * HOUR); } catch { threw = true; }
            assert(!threw && d && d.notify === false, `${label}: no alert, no throw`);
        }
        // Bad data must not have used up the alert.
        assert(s.evaluate(failing(5), T0 + TWO_HOURS).notify, 'a good record afterwards still alerts');
    }

    console.log('\nLabels and per-feed minimums:');
    {
        const expected = {
            weather: 'Weather', calendar: 'Calendar', todoist: 'Todoist', fitness: 'FitLocal',
            rss: 'RSS digest', 'transit-bus': 'CTA bus', 'transit-train': 'CTA train',
            'transit-alerts': 'CTA alerts', horoscope: 'Horoscope',
        };
        assert(JSON.stringify(FEED_LABELS) === JSON.stringify(expected), 'FEED_LABELS match the spec');
        assert(feedLabel('fitness') === 'FitLocal', 'feedLabel of a known feed');
        assert(feedLabel('mystery') === 'mystery', 'unknown name: the name itself');
        assert(feedLabel('toString') === 'toString', 'prototype names are not labels');
        assert(MIN_FAILURES.weather === 2, 'weather needs 2 failures');
        assert(Object.keys(MIN_FAILURES).length === 1, 'only weather is special');

        // Weather is asked once a night: two nights of failure must alert.
        const w = new FeedAlertState({ thresholdMs: TWO_HOURS, minFailures: MIN_FAILURES.weather });
        const night1 = T0;
        assert(!w.evaluate(failing(1, night1), night1).notify, 'weather: first night, no alert');
        assert(w.evaluate(failing(2, night1), night1 + 24 * HOUR).notify, 'weather: second night alerts');
    }

    console.log(`\n📊 ${testsPassed} passed, ${testsFailed} failed\n`);
    process.exit(testsFailed > 0 ? 1 : 0);
}

runTests();
