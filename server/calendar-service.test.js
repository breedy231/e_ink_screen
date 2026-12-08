#!/usr/bin/env node

/**
 * Tests for CalendarService day bucketing (timed events) and its fallback
 * chain. Every case passes an explicit time zone and a fixed `now`, so the
 * result does not depend on the machine's clock or TZ. All-day cases build
 * local-midnight Dates like node-ical does; run under several TZ values.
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

    // ---- Chicago calendar days, DST change days, all-day events ----
    const where = (out, name) => ['today', 'tomorrow', 'upcoming'].filter((k) => names(out[k]).includes(name));
    const placed = (out, name) => where(out, name).join('+') || 'none';
    const hoursLater = (iso, h) => new Date(new Date(iso).getTime() + h * 3600 * 1000).toISOString();
    const timed = (name, startIso, hours = 1) => ev(name, startIso, hoursLater(startIso, hours));
    const dayEv = (name, y, m, d, endY, endM, endD) => ({
        summary: name,
        // Local midnight of the TEST PROCESS, exactly what node-ical emits for DATE values.
        start: new Date(y, m - 1, d).toISOString(),
        end: new Date(endY, endM - 1, endD).toISOString(),
        allDay: true
    });

    console.log('\nTest 7: fall-back day (Sun Nov 1 2026 has 25 hours), now = 10:00 am CST');
    {
        const service = makeService();
        const now = new Date('2026-11-01T16:00:00Z');
        const out = service.formatForDashboard(input([
            timed('late today', '2026-11-02T05:30:00Z'),               // Sun Nov 1 11:30 pm CST
            timed('after midnight', '2026-11-02T06:30:00Z'),           // Mon Nov 2 12:30 am CST
            timed('ended early today', '2026-11-01T06:30:00Z'),        // Sun Nov 1 1:30 am CDT
            timed('seven days out', '2026-11-08T06:30:00Z'),           // Sun Nov 8 12:30 am CST
            timed('last upcoming slot', '2026-11-08T05:30:00Z')        // Sat Nov 7 11:30 pm CST
        ]), now);
        assertEquals(placed(out, 'late today'), 'today', '11:30 pm on the 25-hour day is today');
        assertEquals(placed(out, 'after midnight'), 'tomorrow', '12:30 am the next day is tomorrow');
        assertEquals(placed(out, 'ended early today'), 'none', 'event already over is in no list');
        assertEquals(placed(out, 'seven days out'), 'none', 'the 7-day edge is midnight of the 8th calendar day');
        assertEquals(placed(out, 'last upcoming slot'), 'upcoming', 'the last slot before the edge is upcoming');
    }

    console.log('\nTest 8: night before the fall-back day, now = Sat Oct 31 11:00 pm CDT');
    {
        const service = makeService();
        const out = service.formatForDashboard(input([
            timed('early sunday', '2026-11-01T05:30:00Z'),             // Sun Nov 1 12:30 am CDT
            timed('monday', '2026-11-02T06:30:00Z')                    // Mon Nov 2 12:30 am CST
        ]), new Date('2026-11-01T04:00:00Z'));
        assertEquals(placed(out, 'early sunday'), 'tomorrow', '12:30 am Sunday is tomorrow');
        assertEquals(placed(out, 'monday'), 'upcoming', 'Monday 12:30 am is the day after tomorrow');
    }

    console.log('\nTest 9: spring-forward day (Sun Mar 14 2027 has 23 hours), now = 10:00 am CDT');
    {
        const service = makeService();
        const now = new Date('2027-03-14T15:00:00Z');
        const out = service.formatForDashboard(input([
            timed('after midnight', '2027-03-15T05:30:00Z'),           // Mon Mar 15 12:30 am CDT
            timed('late today', '2027-03-15T04:30:00Z'),               // Sun Mar 14 11:30 pm CDT
            timed('seven days out', '2027-03-21T05:30:00Z'),           // Sun Mar 21 12:30 am CDT
            timed('last upcoming slot', '2027-03-21T04:30:00Z')        // Sat Mar 20 11:30 pm CDT
        ]), now);
        assertEquals(placed(out, 'after midnight'), 'tomorrow', '12:30 am the next day is tomorrow');
        assertEquals(placed(out, 'late today'), 'today', '11:30 pm on the 23-hour day is today');
        assertEquals(placed(out, 'seven days out'), 'none', '7 days out is in no list');
        assertEquals(placed(out, 'last upcoming slot'), 'upcoming', 'the last slot before the edge is upcoming');
    }

    console.log('\nTest 10: still-running event that started before today stays out of Today');
    {
        const service = makeService();
        const out = service.formatForDashboard(input([
            timed('overnight', '2026-10-15T23:00:00-05:00', 6)         // Thu 11 pm to Fri 5 am
        ]), new Date('2026-10-16T08:00:00Z'));                          // Fri 3:00 am CDT
        assertEquals(placed(out, 'overnight'), 'none', 'started yesterday, so not listed (intentional, pinned from before)');
    }

    console.log('\nTest 11: all-day (date-only) events do not depend on the process time zone (TZ=' +
        (process.env.TZ || 'unset') + ')');
    {
        const service = makeService();
        const nov = new Date('2026-11-01T16:00:00Z');
        const out = service.formatForDashboard(input([
            dayEv('today only', 2026, 11, 1, 2026, 11, 2),
            dayEv('tomorrow only', 2026, 11, 2, 2026, 11, 3),
            dayEv('three days', 2026, 10, 31, 2026, 11, 3),
            dayEv('later', 2026, 11, 3, 2026, 11, 4),
            dayEv('ended yesterday', 2026, 10, 31, 2026, 11, 1),
            dayEv('seven days out', 2026, 11, 8, 2026, 11, 9),
            dayEv('last upcoming day', 2026, 11, 7, 2026, 11, 8),
            dayEv('week long', 2026, 11, 4, 2026, 11, 20),
            { summary: 'bad end', start: new Date(2026, 10, 1).toISOString(), end: new Date(2026, 10, 1).toISOString(), allDay: true }
        ]), nov);
        assertEquals(placed(out, 'today only'), 'today', 'one-day event on Nov 1 is today only');
        assertEquals(placed(out, 'tomorrow only'), 'tomorrow', 'one-day event on Nov 2 is tomorrow only');
        assertEquals(placed(out, 'three days'), 'today+tomorrow', 'Oct 31 to Nov 3 is today and tomorrow, not upcoming');
        assertEquals(placed(out, 'later'), 'upcoming', 'Nov 3 is upcoming');
        assertEquals(placed(out, 'ended yesterday'), 'none', 'event that ended the day before is in no list');
        assertEquals(placed(out, 'seven days out'), 'none', 'Nov 8 is outside the window');
        assertEquals(placed(out, 'last upcoming day'), 'upcoming', 'Nov 7 is the last upcoming day');
        assertEquals(placed(out, 'week long'), 'upcoming', 'a multi-day event inside the window is upcoming');
        assertEquals(placed(out, 'bad end'), 'today', 'end not after start counts as one day');
        assertEquals(out.today.find((e) => e.name === 'today only').time, 'All day', 'today label is All day');
        assertEquals(out.upcoming.find((e) => e.name === 'later').time, 'Tue, Nov 3', 'upcoming label is the event date');
        check(out.today.filter((e) => e.name === 'three days').length === 1 &&
            out.tomorrow.filter((e) => e.name === 'three days').length === 1, 'listed once per list');
        check(out.today.every((e) => !('_sortTime' in e)), '_sortTime is not in the output');
    }

    console.log('\nTest 12: all-day events across the March DST change');
    {
        const service = makeService();
        const out = service.formatForDashboard(input([
            dayEv('today only', 2027, 3, 14, 2027, 3, 15),
            dayEv('tomorrow only', 2027, 3, 15, 2027, 3, 16)
        ]), new Date('2027-03-14T15:00:00Z'));
        assertEquals(placed(out, 'today only'), 'today', 'Mar 14 all-day is today only');
        assertEquals(placed(out, 'tomorrow only'), 'tomorrow', 'Mar 15 all-day is tomorrow only');
    }

    console.log('\nTest 13: all-day sorts before timed events in a list');
    {
        const service = makeService();
        const out = service.formatForDashboard(input([
            timed('timed', '2026-11-01T18:00:00Z'),
            dayEv('allday', 2026, 11, 1, 2026, 11, 2)
        ]), new Date('2026-11-01T16:00:00Z'));
        check(names(out.today).join('|') === 'allday|timed', 'all-day first', names(out.today).join('|'));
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
