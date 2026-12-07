#!/usr/bin/env node

/**
 * Tests for CalendarService day bucketing (timed events) and its fallback
 * chain. Every case passes an explicit time zone and a fixed `now`, so the
 * result does not depend on the machine's clock or TZ. All-day events are
 * deliberately not covered here (see NIGHT_TODOS.md).
 * Run with: node calendar-service.test.js (from server/)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const CalendarService = require('./calendar-service');

let testsPassed = 0;
let testsFailed = 0;

function check(condition, message, detail) {
    if (condition) {
        console.log(`  ✓ ${message}`);
        testsPassed++;
    } else {
        console.error(`  ✗ ${message}${detail !== undefined ? ` (${detail})` : ''}`);
        testsFailed++;
    }
}

function assertEquals(actual, expected, message) {
    check(actual === expected, message, `expected: ${JSON.stringify(expected)}, got: ${JSON.stringify(actual)}`);
}

const TZ = 'America/Chicago';
const tmpDirs = [];

function makeService(options = {}) {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-test-'));
    tmpDirs.push(cacheDir);
    return new CalendarService({
        calendarUrl: 'https://calendar.invalid/test.ics', // never fetched: fetchCalendarData is stubbed
        timezone: TZ,
        cacheDir,
        ...options
    });
}

// A timed event from ISO strings (always with an explicit offset or Z).
const ev = (summary, start, end) => ({ summary, start, end, allDay: false });
const input = (events) => ({ events, _source: 'api', _timestamp: 1234567890 });
const names = (list) => list.map((e) => e.name);

// Thu Oct 15 2026, 8:30 pm CDT.
const NOW = new Date('2026-10-16T01:30:00Z');

// Silence the service's console.warn while a case expects fallbacks.
async function quietly(fn) {
    const warn = console.warn;
    console.warn = () => {};
    try {
        return await fn();
    } finally {
        console.warn = warn;
    }
}

async function main() {
    console.log('\nTest 1: evening bucketing (Thu Oct 15, 8:30 pm CDT)');
    {
        const service = makeService();
        const out = service.formatForDashboard(input([
            ev('over', '2026-10-15T18:00:00-05:00', '2026-10-15T19:00:00-05:00'),
            ev('later', '2026-10-15T21:00:00-05:00', '2026-10-15T22:00:00-05:00'),
            ev('in progress', '2026-10-15T20:00:00-05:00', '2026-10-15T21:00:00-05:00'),
            ev('just after midnight', '2026-10-16T00:30:00-05:00', '2026-10-16T01:30:00-05:00'),
            ev('friday morning', '2026-10-16T10:00:00-05:00', '2026-10-16T11:00:00-05:00'),
            ev('saturday', '2026-10-17T09:00:00-05:00', '2026-10-17T10:00:00-05:00'),
            ev('last upcoming slot', '2026-10-21T23:30:00-05:00', '2026-10-22T00:30:00-05:00'),
            ev('next thursday', '2026-10-22T09:00:00-05:00', '2026-10-22T10:00:00-05:00'),
            ev('next thursday night', '2026-10-22T23:00:00-05:00', '2026-10-23T00:00:00-05:00'),
            ev('earlier this week', '2026-10-12T09:00:00-05:00', '2026-10-12T10:00:00-05:00')
        ]), NOW);

        check(names(out.today).join('|') === 'in progress|later',
            'today: the in-progress event, then the 9 pm one; the finished 6 pm one is gone', names(out.today).join('|'));
        const later = out.today.find((e) => e.name === 'later');
        assertEquals(later && later.time, '9:00 PM', '9 pm event shows 9:00 PM');
        assertEquals(later && later.allDay, false, 'timed event is not all-day');

        check(names(out.tomorrow).join('|') === 'just after midnight|friday morning',
            'tomorrow: 12:30 am Fri (still "today" by UTC date) and 10 am Fri', names(out.tomorrow).join('|'));
        const morning = out.tomorrow.find((e) => e.name === 'friday morning');
        assertEquals(morning && morning.time, '10:00 AM', 'Friday 10 am shows 10:00 AM');
        assertEquals(out.tomorrow[0].time, '12:30 AM', '12:30 am event shows 12:30 AM');

        check(names(out.upcoming).join('|') === 'saturday|last upcoming slot',
            'upcoming: Saturday and the last slot before the 7-day edge; Oct 22 and later are in no list',
            names(out.upcoming).join('|'));
        const sat = out.upcoming.find((e) => e.name === 'saturday');
        assertEquals(sat && sat.time, 'Sat, Oct 17', 'upcoming time is the date label');
        assertEquals(sat && sat.timeSuffix, '9:00 AM', 'upcoming timeSuffix is the clock time');

        const all = [...out.today, ...out.tomorrow, ...out.upcoming].map((e) => e.name);
        check(!all.includes('next thursday') && !all.includes('next thursday night'), 'events 7 days out are in no list');
        check(!all.includes('earlier this week') && !all.includes('over'), 'past events are in no list');
    }

    console.log('\nTest 2: output shape and sorting');
    {
        const service = makeService();
        const out = service.formatForDashboard(input([
            ev('c', '2026-10-16T15:00:00-05:00', '2026-10-16T16:00:00-05:00'),
            ev('a', '2026-10-16T09:00:00-05:00', '2026-10-16T10:00:00-05:00'),
            ev('b', '2026-10-16T12:00:00-05:00', '2026-10-16T13:00:00-05:00'),
            ev('u2', '2026-10-19T09:00:00-05:00', '2026-10-19T10:00:00-05:00'),
            ev('u1', '2026-10-17T18:00:00-05:00', '2026-10-17T19:00:00-05:00')
        ]), NOW);
        check(names(out.tomorrow).join('') === 'abc', 'tomorrow is sorted by start time', names(out.tomorrow).join(''));
        check(names(out.upcoming).join('|') === 'u1|u2', 'upcoming is sorted by start time', names(out.upcoming).join('|'));
        const anyEvent = [...out.tomorrow, ...out.upcoming];
        check(anyEvent.every((e) => !('_sortTime' in e)), '_sortTime is not in the output');
        assertEquals(out.source, 'api', 'source is the input _source');
        assertEquals(out._timestamp, 1234567890, '_timestamp is passed through');
        check(Array.isArray(out.today) && out.today.length === 0, 'empty bucket is an empty list');
    }

    console.log('\nTest 3: winter (CST): Sun Dec 6, 7:30 pm');
    {
        const service = makeService();
        const winterNow = new Date('2026-12-07T01:30:00Z');
        const out = service.formatForDashboard(input([
            ev('past midnight', '2026-12-07T00:15:00-06:00', '2026-12-07T01:00:00-06:00'),
            ev('tonight', '2026-12-06T21:00:00-06:00', '2026-12-06T22:00:00-06:00')
        ]), winterNow);
        check(names(out.tomorrow).join('|') === 'past midnight', 'Mon 12:15 am CST is tomorrow', names(out.tomorrow).join('|'));
        check(names(out.today).join('|') === 'tonight', 'Sun 9 pm CST is today', names(out.today).join('|'));
    }

    console.log('\nTest 4: already-formatted input is returned unchanged');
    {
        const service = makeService();
        const formatted = { today: [{ time: '2:00 PM', name: 'x', allDay: false }], tomorrow: [], upcoming: [], source: 'mock' };
        check(service.formatForDashboard(formatted, NOW) === formatted, 'same object comes back');
    }

    console.log('\nTest 5: getFormattedCalendar passes `now` through');
    {
        const service = makeService();
        service.fetchCalendarData = async () => input([
            ev('later', '2026-10-15T21:00:00-05:00', '2026-10-15T22:00:00-05:00')
        ]);
        const out = await service.getFormattedCalendar(NOW);
        check(names(out.today).join('|') === 'later', 'bucketed relative to the given now', names(out.today).join('|'));
    }

    console.log('\nTest 6: fallback chain');
    {
        // mock
        let calls = 0;
        const mockSvc = makeService({ mockData: true });
        mockSvc.fetchCalendarData = async () => { calls++; return input([]); };
        const mock = await mockSvc.getCalendarData();
        assertEquals(mock._source, 'mock', 'mockData: _source is mock');
        assertEquals(calls, 0, 'mockData: fetch is not called');

        // unconfigured (also ignore any CALENDAR_URL in the environment)
        calls = 0;
        const bare = makeService();
        bare.calendarUrl = null;
        bare.fetchCalendarData = async () => { calls++; return input([]); };
        const empty = await quietly(() => bare.getCalendarData());
        assertEquals(empty.source, 'unconfigured', 'no URL: source is unconfigured');
        check(empty.today.length === 0 && empty.tomorrow.length === 0 && empty.upcoming.length === 0,
            'no URL: three empty lists');
        assertEquals(calls, 0, 'no URL: fetch is not called');

        // api, then cache
        calls = 0;
        const svc = makeService();
        svc.fetchCalendarData = async () => { calls++; return input([ev('x', '2026-10-16T10:00:00-05:00', '2026-10-16T11:00:00-05:00')]); };
        const first = await svc.getCalendarData();
        assertEquals(first._source, 'api', 'first call: _source is api');
        const second = await svc.getCalendarData();
        assertEquals(second._source, 'cache', 'second call within the cache time: _source is cache');
        assertEquals(calls, 1, 'second call does not fetch again');

        // fetch fails, expired cache present
        const stale = makeService();
        stale.fetchCalendarData = async () => input([ev('cached', '2026-10-16T10:00:00-05:00', '2026-10-16T11:00:00-05:00')]);
        await stale.getCalendarData();
        const cacheFile = stale.getCacheFilePath();
        const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
        fs.utimesSync(cacheFile, old, old);
        stale.fetchCalendarData = async () => { throw new Error('network down'); };
        const expired = await quietly(() => stale.getCalendarData());
        assertEquals(expired._source, 'expired-cache', 'fetch fails with an old cache: expired-cache');
        check(expired.events && expired.events[0].summary === 'cached', 'expired cache content is served');

        // fetch fails, no cache
        const none = makeService();
        none.fetchCalendarData = async () => { throw new Error('network down'); };
        const fallback = await quietly(() => none.getCalendarData());
        assertEquals(fallback._source, 'mock', 'fetch fails with no cache: mock (pinned as is)');
    }
}

main().then(() => {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
    console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
    process.exit(testsFailed > 0 ? 1 : 0);
}).catch((err) => {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
    console.error('Test run crashed:', err);
    process.exit(1);
});
