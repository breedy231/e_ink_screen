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
        assertEquals(fallback._source, 'unavailable', 'fetch fails with no cache: unavailable');
        assertEquals(fallback.source, 'unavailable', 'fetch fails with no cache: source is unavailable');
        check(fallback.today.length === 0 && fallback.tomorrow.length === 0 && fallback.upcoming.length === 0,
            'fetch fails with no cache: three empty lists, no made-up events');
        const fallbackFormatted = none.formatForDashboard(fallback);
        assertEquals(fallbackFormatted.source, 'unavailable', 'formatForDashboard hands on source unavailable');
        check(fallbackFormatted.today.length === 0, 'formatForDashboard: still no events');

        // fetch fails, good OLD cache: the cache still wins over the fallback
        const cachedSvc = makeService();
        cachedSvc.fetchCalendarData = async () => input([ev('kept', '2026-10-16T10:00:00-05:00', '2026-10-16T11:00:00-05:00')]);
        await cachedSvc.getCalendarData();
        const aged = new Date(Date.now() - 2 * 60 * 60 * 1000);
        fs.utimesSync(cachedSvc.getCacheFilePath(), aged, aged); // past the 15 minutes: the fetch is tried
        let triedFetch = false;
        cachedSvc.fetchCalendarData = async () => { triedFetch = true; throw new Error('network down'); };
        const kept = await quietly(() => cachedSvc.getCalendarData());
        check(triedFetch, 'old cache: the fetch was tried');
        check(kept._source === 'expired-cache' && kept.events[0].summary === 'kept',
            'failed fetch with an old cache: the cache is served, not the fallback');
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

    // ---- all-day events are cached as a date, not a midnight instant (spec 15) ----

    console.log('\nTest 14: mapEvents (pure) keeps the old shape and adds date keys for all-day events only');
    {
        const service = makeService();
        const vevents = [
            { type: 'VEVENT', summary: 'Xmas', start: new Date(2026, 11, 25), end: new Date(2026, 11, 26), datetype: 'date' },
            { type: 'VEVENT', summary: 'Trip', start: new Date(2026, 11, 26), end: new Date(2026, 11, 28), datetype: 'date' },
            { type: 'VEVENT', start: new Date('2026-12-24T19:00:00-06:00'), end: new Date('2026-12-24T20:00:00-06:00'), datetype: 'date-time' }
        ];
        const [xmas, trip, timedEv] = service.mapEvents(vevents);
        assertEquals(xmas.startDate, '2026-12-25', 'one-day event: startDate is its date');
        assertEquals(xmas.endDate, '2026-12-26', 'one-day event: endDate is the exclusive end date');
        assertEquals(trip.startDate + '..' + trip.endDate, '2026-12-26..2026-12-28', 'multi-day event keeps its exclusive end');
        assertEquals(xmas.allDay, true, 'allDay is set');
        assertEquals(xmas.start, new Date(2026, 11, 25).toISOString(), 'start is still the old ISO instant');
        assertEquals(xmas.end, new Date(2026, 11, 26).toISOString(), 'end is still the old ISO instant');
        assertEquals(timedEv.allDay, false, 'timed event is not all-day');
        assertEquals(timedEv.summary, 'Untitled', 'missing summary becomes Untitled, as before');
        check(!('startDate' in timedEv) && !('endDate' in timedEv), 'timed events get no date keys');
        assertEquals(timedEv.start, '2026-12-25T01:00:00.000Z', 'timed start is unchanged');
    }

    console.log('\nTest 14b: mapEvents turns any summary into a plain string title');
    {
        const service = makeService();
        const start = new Date('2026-12-24T19:00:00-06:00');
        const end = new Date('2026-12-24T20:00:00-06:00');
        const titleOf = (extra) => service.mapEvents([{ type: 'VEVENT', start, end, datetype: 'date-time', ...extra }])[0].summary;
        // node-ical gives { params, val } when the line has parameters (SUMMARY;LANGUAGE=en-US:Dentist).
        assertEquals(titleOf({ summary: { params: { LANGUAGE: 'en-US' }, val: 'Dentist' } }), 'Dentist', 'summary with iCal parameters gives its val');
        assertEquals(titleOf({ summary: { params: {}, val: '  Dentist  ' } }), 'Dentist', 'val is trimmed too');
        assertEquals(titleOf({ summary: { params: {}, val: '   ' } }), 'Untitled', 'blank val becomes Untitled');
        assertEquals(titleOf({ summary: '  Lunch  ' }), 'Lunch', 'string title is trimmed');
        assertEquals(titleOf({ summary: 'Lunch' }), 'Lunch', 'plain string title is unchanged');
        assertEquals(titleOf({ summary: { params: {}, val: 42 } }), 'Untitled', 'non-string val becomes Untitled');
        assertEquals(titleOf({ summary: {} }), 'Untitled', 'empty object becomes Untitled');
        assertEquals(titleOf({ summary: '' }), 'Untitled', 'empty string becomes Untitled');
        assertEquals(titleOf({ summary: '   ' }), 'Untitled', 'blank string becomes Untitled');
        assertEquals(titleOf({ summary: null }), 'Untitled', 'null becomes Untitled');
        assertEquals(titleOf({ summary: 42 }), 'Untitled', 'number becomes Untitled');
        assertEquals(titleOf({}), 'Untitled', 'missing summary becomes Untitled');

        // End to end: the dashboard name is the plain string, not "[object Object]".
        const events = service.mapEvents([
            { type: 'VEVENT', summary: { params: { LANGUAGE: 'en-US' }, val: 'Dentist' }, start, end, datetype: 'date-time' }
        ]);
        const out = service.formatForDashboard({ events, _source: 'api', _timestamp: 1 }, new Date('2026-12-24T18:00:00Z'));
        assertEquals(names(out.today).join('|'), 'Dentist', 'formatForDashboard name is the plain string title');
        assertEquals(typeof out.today[0].name, 'string', 'name is a string');
    }

    console.log('\nTest 15: fetchCalendarData maps what node-ical returns');
    {
        const ical = require('node-ical');
        const realFromURL = ical.async.fromURL;
        ical.async.fromURL = async () => ({
            a: { type: 'VEVENT', summary: 'Xmas', start: new Date(2026, 11, 25), end: new Date(2026, 11, 26), datetype: 'date' },
            b: { type: 'VTIMEZONE', tzid: 'x' }
        });
        try {
            const data = await makeService().fetchCalendarData();
            assertEquals(data.events.length, 1, 'non-VEVENT entries are dropped');
            assertEquals(data.events[0].startDate, '2026-12-25', 'the mapped event carries its date key');
            assertEquals(data._source, 'api', 'source is api');
        } finally {
            ical.async.fromURL = realFromURL;
        }
    }

    // Writer and reader run in separate processes so the zone really differs.
    const { spawnSync } = require('child_process');
    const CHILD_PRELUDE = `const CalendarService = require(${JSON.stringify(path.join(__dirname, 'calendar-service'))});
        const svc = new CalendarService({ calendarUrl: 'x', timezone: 'America/Chicago', cacheDir: ${JSON.stringify(os.tmpdir())} });`;
    function writeCacheUnder(zone, specs) {
        // specs: [{ summary, y, m, d, endY, endM, endD }] all-day, built as node-ical does.
        const script = CHILD_PRELUDE + `
            const specs = ${JSON.stringify(specs)};
            const events = svc.mapEvents(specs.map((s) => ({ type: 'VEVENT', summary: s.summary, datetype: 'date',
                start: new Date(s.y, s.m - 1, s.d), end: new Date(s.endY, s.endM - 1, s.endD) })));
            process.stdout.write(JSON.stringify({ events, _source: 'api', _timestamp: 1 }));`;
        const r = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: zone }, encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`writer under ${zone} failed: ${r.stderr}`);
        return r.stdout;
    }
    function readCacheUnder(zone, cacheJson, nowIso) {
        const script = CHILD_PRELUDE + `
            const data = JSON.parse(require('fs').readFileSync(0, 'utf8'));
            process.stdout.write(JSON.stringify(svc.formatForDashboard(data, new Date(${JSON.stringify(nowIso)}))));`;
        const r = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: zone }, input: cacheJson, encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`reader under ${zone} failed: ${r.stderr}`);
        return JSON.parse(r.stdout);
    }
    const XMAS = [{ summary: 'Xmas', y: 2026, m: 12, d: 25, endY: 2026, endM: 12, endD: 26 }];
    const NOON_DEC_25 = '2026-12-25T18:00:00Z'; // Fri Dec 25, noon CST
    const NOON_DEC_20 = '2026-12-20T18:00:00Z'; // Sun Dec 20, noon CST

    console.log('\nTest 16: the day does not shift when the cache is read under another time zone');
    for (const [writer, reader] of [['America/Chicago', 'America/Chicago'], ['UTC', 'America/Chicago'], ['America/Chicago', 'UTC'], ['Asia/Tokyo', 'America/Chicago'], ['Pacific/Honolulu', 'UTC']]) {
        const cache = writeCacheUnder(writer, XMAS);
        const onTheDay = readCacheUnder(reader, cache, NOON_DEC_25);
        assertEquals(names(onTheDay.today).join('|'), 'Xmas', `written ${writer}, read ${reader}: Fri Dec 25 is today`);
        assertEquals(names(onTheDay.tomorrow).join('|'), '', `written ${writer}, read ${reader}: not also tomorrow`);
        const eve = readCacheUnder(reader, cache, '2026-12-24T18:00:00Z');
        assertEquals(names(eve.tomorrow).join('|'), 'Xmas', `written ${writer}, read ${reader}: Thu Dec 24 sees it as tomorrow`);
        assertEquals(names(eve.today).join('|'), '', `written ${writer}, read ${reader}: not today on Dec 24`);
        const ahead = readCacheUnder(reader, cache, NOON_DEC_20);
        assertEquals(ahead.upcoming.map((e) => e.time).join('|'), 'Fri, Dec 25', `written ${writer}, read ${reader}: upcoming label is Fri, Dec 25`);
    }

    console.log('\nTest 17: a multi-day all-day event (feed end exclusive) covers exactly its days (written under UTC, read in Chicago)');
    {
        const cache = writeCacheUnder('UTC', [{ summary: 'Trip', y: 2026, m: 12, d: 26, endY: 2026, endM: 12, endD: 28 }]);
        const day = (iso) => readCacheUnder('America/Chicago', cache, iso);
        assertEquals(names(day('2026-12-25T18:00:00Z').tomorrow).join('|'), 'Trip', 'Fri Dec 25: starts tomorrow');
        assertEquals(names(day('2026-12-26T18:00:00Z').today).join('|'), 'Trip', 'Sat Dec 26: today');
        assertEquals(names(day('2026-12-27T18:00:00Z').today).join('|'), 'Trip', 'Sun Dec 27: today');
        const mon = day('2026-12-28T18:00:00Z');
        assertEquals(names(mon.today).concat(names(mon.tomorrow), names(mon.upcoming)).join('|'), '', 'Mon Dec 28 (exclusive end): gone');
    }

    console.log('\nTest 18: an old cache file without startDate/endDate still loads, as before');
    {
        const service = makeService();
        const old = input([dayEv('old format', 2026, 12, 25, 2026, 12, 26), dayEv('old multi', 2026, 12, 26, 2026, 12, 28)]);
        check(!('startDate' in old.events[0]), 'fixture really has no date keys');
        const out = service.formatForDashboard(old, new Date(NOON_DEC_25));
        assertEquals(names(out.today).join('|'), 'old format', 'old-format event lands on its day (same zone)');
        const later = service.formatForDashboard(old, new Date('2026-12-27T18:00:00Z'));
        assertEquals(names(later.today).join('|'), 'old multi', 'old-format multi-day event still covers its days');
        const ahead = service.formatForDashboard(old, new Date(NOON_DEC_20));
        assertEquals(ahead.upcoming.map((e) => e.time).join('|'), 'Fri, Dec 25|Sat, Dec 26', 'old-format upcoming labels unchanged');
    }

    console.log('\nTest 19: upcoming sorts an all-day event by its Chicago midnight, not UTC midnight');
    {
        const service = makeService();
        const events = service.mapEvents([
            { type: 'VEVENT', summary: 'Xmas all-day', start: new Date(2026, 11, 25), end: new Date(2026, 11, 26), datetype: 'date' },
            { type: 'VEVENT', summary: 'Eve 7pm', start: new Date('2026-12-25T01:00:00Z'), end: new Date('2026-12-25T02:00:00Z'), datetype: 'date-time' }
        ]);
        const out = service.formatForDashboard({ events, _source: 'api', _timestamp: 1 }, new Date('2026-12-20T18:00:00Z'));
        assertEquals(names(out.upcoming).join('|'), 'Eve 7pm|Xmas all-day', 'Dec 24 7 pm (Chicago) comes before the Dec 25 all-day event');
        const oldFormat = service.formatForDashboard(input([dayEv('Xmas all-day', 2026, 12, 25, 2026, 12, 26), ev('Eve 7pm', '2026-12-25T01:00:00Z', '2026-12-25T02:00:00Z')]), new Date('2026-12-20T18:00:00Z'));
        assertEquals(names(oldFormat.upcoming).join('|'), 'Eve 7pm|Xmas all-day', 'same for an old-format cache');
        const sameDay = service.formatForDashboard({ events: service.mapEvents([
            { type: 'VEVENT', summary: 'b all-day', start: new Date(2026, 11, 26), end: new Date(2026, 11, 27), datetype: 'date' },
            { type: 'VEVENT', summary: 'a all-day', start: new Date(2026, 11, 25), end: new Date(2026, 11, 26), datetype: 'date' }
        ]), _source: 'api', _timestamp: 1 }, new Date('2026-12-20T18:00:00Z'));
        assertEquals(names(sameDay.upcoming).join('|'), 'a all-day|b all-day', 'all-day events sort by their date');
    }

    console.log('\nTest 20: a timed event at 11:30 pm Chicago is unchanged');
    {
        const service = makeService();
        const out = service.formatForDashboard({ events: service.mapEvents([
            { type: 'VEVENT', summary: 'late', start: new Date('2026-12-26T05:30:00Z'), end: new Date('2026-12-26T06:30:00Z'), datetype: 'date-time' }
        ]), _source: 'api', _timestamp: 1 }, new Date('2026-12-25T18:00:00Z'));
        assertEquals(names(out.today).join('|'), 'late', 'Fri Dec 25 11:30 pm CST is still today');
    }

    console.log('\nTest 21: an event with no end does not throw (RFC 5545: all-day lasts one day, timed has no length)');
    {
        const service = makeService();
        const allDay = (summary, y, m, d, extra = {}) => ({ type: 'VEVENT', summary, start: new Date(y, m - 1, d), datetype: 'date', ...extra });
        const [xmas] = service.mapEvents([allDay('Xmas', 2026, 12, 25)]);
        assertEquals(xmas.startDate + '..' + xmas.endDate, '2026-12-25..2026-12-26', 'all-day without end covers exactly one day');
        const fmt = (day) => service.formatForDashboard({ events: [xmas], _source: 'api', _timestamp: 1 }, new Date(`2026-12-${day}T18:00:00Z`));
        assertEquals(names(fmt(25).today).join('|'), 'Xmas', 'shows on Dec 25');
        assertEquals(names(fmt(26).today).join('|'), '', 'does not show on Dec 26');
        assertEquals(service.mapEvents([allDay('Spring', 2026, 3, 8)])[0].endDate, '2026-03-09', 'spring-forward day ends the next date');
        assertEquals(service.mapEvents([allDay('Fall', 2026, 11, 1)])[0].endDate, '2026-11-02', 'fall-back day ends the next date');
        assertEquals(service.mapEvents([allDay('NYE', 2026, 12, 31)])[0].endDate, '2027-01-01', 'month and year roll over');
        const start = new Date('2026-12-24T19:00:00-06:00');
        const [timedNoEnd] = service.mapEvents([{ type: 'VEVENT', summary: 'Eve', start, datetype: 'date-time' }]);
        assertEquals(timedNoEnd.end, start.toISOString(), 'timed without end: end equals start');
        check(!('endDate' in timedNoEnd), 'timed event still gets no date keys');
        const [nul] = service.mapEvents([allDay('null end', 2026, 12, 25, { end: null })]);
        const [bad] = service.mapEvents([allDay('invalid end', 2026, 12, 25, { end: new Date('nope') })]);
        assertEquals(nul.endDate, '2026-12-26', 'end: null is handled like missing');
        assertEquals(bad.endDate, '2026-12-26', 'an Invalid Date end is handled like missing');
        const mixed = service.mapEvents([
            allDay('before', 2026, 12, 24, { end: new Date(2026, 11, 25) }),
            allDay('no end', 2026, 12, 25),
            { type: 'VEVENT', summary: 'after', start: new Date('2026-12-26T18:00:00Z'), end: new Date('2026-12-26T19:00:00Z'), datetype: 'date-time' }
        ]);
        assertEquals(mixed.map((e) => e.summary).join('|'), 'before|no end|after', 'one bad event does not drop the others');
        const [withEnd] = service.mapEvents([allDay('Trip', 2026, 12, 26, { end: new Date(2026, 11, 28) })]);
        assertEquals(withEnd.endDate, '2026-12-28', 'an event with an end is unchanged');
    }

    // ---- Spec 50: timed repeating events -------------------------------------
    {
        const ical = require('node-ical');
        const service = makeService();
        const chicagoFmt = new Intl.DateTimeFormat('en-CA', {
            timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
        });
        // "2027-03-02 09:00" as seen on a Chicago wall clock.
        const wall = (d) => chicagoFmt.format(d).replace(',', '');
        const veventsOf = (...bodies) => {
            const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...bodies, 'END:VCALENDAR'].join('\r\n');
            return Object.values(ical.sync.parseICS(text)).filter((e) => e.type === 'VEVENT');
        };
        const vevent = (uid, lines) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'].join('\r\n');
        const chi = (stamp) => `;TZID=America/Chicago:${stamp}`;
        // Window = today (startKey) through the start of today+8, like fetchCalendarData builds it.
        const expand = (vevents, startKey) => {
            const { windowStart, windowEnd } = service.expansionWindow(new Date(service.zonedMidnightMs(startKey) + 3600 * 1000));
            return service.expandRecurring(vevents, windowStart, windowEnd);
        };
        const walls = (list) => list.map((e) => wall(e.start)).sort();

        // Weekly class: 9:00-10:30 AM Chicago on Tuesdays, started the week before the window.
        const weeklyClass = (extra = []) => vevent('class@test', [
            `DTSTART${chi('20270223T090000')}`, `DTEND${chi('20270223T103000')}`,
            'RRULE:FREQ=WEEKLY;BYDAY=TU', 'SUMMARY:Pottery class', ...extra
        ]);

        console.log('\nSpec 50 case 1: weekly timed repeat expands to the Tuesdays in the window');
        {
            const out = expand(veventsOf(weeklyClass()), '2027-03-02'); // Tue Mar 2 .. Tue Mar 9 inclusive
            assertEquals(walls(out).join('|'), '2027-03-02 09:00|2027-03-09 09:00', 'exactly the two Tuesdays, both 9:00 AM Chicago');
            check(out.every((e) => e.end - e.start === 90 * 60 * 1000), 'each instance keeps the 90 minute duration');
            check(out.every((e) => e.type === 'VEVENT' && e.datetype === 'date-time'), 'instances are timed VEVENT-like objects');
            check(out.every((e) => !('rrule' in e) && !('exdate' in e) && !('recurrences' in e)), 'instances carry no repeat data');
            assertEquals(out[0].summary, 'Pottery class', 'summary comes from the master');
            const mapped = service.mapEvents(out);
            assertEquals(mapped.map((e) => e.allDay).join(','), 'false,false', 'mapEvents keeps them timed');
        }

        console.log('\nSpec 50 case 2: COUNT-limited daily event that began before the window');
        {
            const ics = vevent('daily@test', [`DTSTART${chi('20270228T180000')}`, `DTEND${chi('20270228T190000')}`, 'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:Medication']);
            assertEquals(walls(expand(veventsOf(ics), '2027-03-02')).join('|'), '2027-03-02 18:00', 'only the occurrence inside the window (Feb 28 and Mar 1 are before it)');
            // COUNT=3 starting inside the window: nothing past the count.
            const ics2 = vevent('daily2@test', [`DTSTART${chi('20270303T180000')}`, `DTEND${chi('20270303T190000')}`, 'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:Medication']);
            assertEquals(walls(expand(veventsOf(ics2), '2027-03-02')).join('|'), '2027-03-03 18:00|2027-03-04 18:00|2027-03-05 18:00', 'exactly COUNT occurrences, no more');
        }

        console.log('\nSpec 50 case 3: EXDATE removes one occurrence');
        {
            const out = expand(veventsOf(weeklyClass([`EXDATE${chi('20270309T090000')}`])), '2027-03-02');
            assertEquals(walls(out).join('|'), '2027-03-02 09:00', 'Mar 9 is missing, Mar 2 is kept');
        }

        console.log('\nSpec 50 case 4: RECURRENCE-ID overrides');
        {
            const override = (recId, start, end, summary) => vevent('class@test', [
                `RECURRENCE-ID${chi(recId)}`, `DTSTART${chi(start)}`, `DTEND${chi(end)}`, `SUMMARY:${summary}`
            ]);
            // Moved 2 hours later and renamed, same day.
            let out = expand(veventsOf(weeklyClass(), override('20270309T090000', '20270309T110000', '20270309T123000', 'Pottery (late start)')), '2027-03-02');
            assertEquals(walls(out).join('|'), '2027-03-02 09:00|2027-03-09 11:00', 'the override replaces the 9:00 AM Mar 9 instance, no duplicate');
            const moved = out.find((e) => wall(e.start) === '2027-03-09 11:00');
            assertEquals(moved.summary, 'Pottery (late start)', 'override summary is used');
            assertEquals(moved.end - moved.start, 90 * 60 * 1000, 'override keeps its own duration');
            assertEquals(out.find((e) => wall(e.start) === '2027-03-02 09:00').summary, 'Pottery class', 'other instances keep the master summary');

            // Moved to another day inside the window: Mar 9 -> Thu Mar 4.
            out = expand(veventsOf(weeklyClass(), override('20270309T090000', '20270304T140000', '20270304T153000', 'Pottery (moved)')), '2027-03-02');
            assertEquals(walls(out).join('|'), '2027-03-02 09:00|2027-03-04 14:00', 'appears on the new day only');

            // Moved out of the window: the old slot does not come back.
            out = expand(veventsOf(weeklyClass(), override('20270309T090000', '20270316T090000', '20270316T103000', 'Pottery (next week)')), '2027-03-02');
            assertEquals(walls(out).join('|'), '2027-03-02 09:00', 'an override moved outside the window is not shown');

            // An occurrence outside the window moved into it.
            out = expand(veventsOf(weeklyClass(), override('20270316T090000', '20270305T100000', '20270305T113000', 'Pottery (early)')), '2027-03-02');
            assertEquals(walls(out).join('|'), '2027-03-02 09:00|2027-03-05 10:00|2027-03-09 09:00', 'an override from a later week that now lands in the window is included');

            // RECURRENCE-ID that matches no generated occurrence (a Wednesday).
            out = expand(veventsOf(weeklyClass(), override('20270303T090000', '20270305T160000', '20270305T170000', 'Orphan edit')), '2027-03-02');
            assertEquals(walls(out).join('|'), '2027-03-02 09:00|2027-03-05 16:00|2027-03-09 09:00', 'an orphan override is included when its own start is in the window');
        }

        console.log('\nSpec 50 case 5: wall-clock time holds across DST changes');
        {
            const springOut = expand(veventsOf(weeklyClass()), '2027-03-09'); // Tue Mar 9 .. Tue Mar 16 around Sun Mar 14
            assertEquals(walls(springOut).join('|'), '2027-03-09 09:00|2027-03-16 09:00', 'spring forward: both Tuesdays are 9:00 AM Chicago');
            assertEquals(springOut.map((e) => e.start.toISOString().slice(11, 16)).sort().join('|'), '14:00|15:00', 'the UTC offset changes from -06:00 to -05:00');
            const fallOut = expand(veventsOf(weeklyClass()), '2027-11-02'); // Tue Nov 2 .. Tue Nov 9 around Sun Nov 7
            assertEquals(walls(fallOut).join('|'), '2027-11-02 09:00|2027-11-09 09:00', 'fall back: both Tuesdays are 9:00 AM Chicago');
            assertEquals(fallOut.map((e) => e.start.toISOString().slice(11, 16)).sort().join('|'), '14:00|15:00', 'the UTC offset changes from -05:00 to -06:00');
            check(springOut.concat(fallOut).every((e) => e.end - e.start === 90 * 60 * 1000), 'duration is 90 minutes on both sides of a change');
        }

        console.log('\nSpec 50 case 6: events that are not timed repeats pass through unchanged');
        {
            const [single, allDayRepeat] = veventsOf(
                vevent('one@test', [`DTSTART${chi('20260105T090000')}`, `DTEND${chi('20260105T100000')}`, 'SUMMARY:Long ago']),
                vevent('birthday@test', ['DTSTART;VALUE=DATE:20270302', 'DTEND;VALUE=DATE:20270303', 'RRULE:FREQ=YEARLY', 'SUMMARY:Birthday'])
            );
            check(single !== undefined && allDayRepeat !== undefined, 'fixtures parsed');
            const out = expand([single, allDayRepeat], '2027-03-02');
            assertEquals(out.length, 2, 'both kept');
            check(out[0] === single, 'a non-repeating event is the same object, even outside the window');
            // Spec 51 changed this: an all-day repeat is now expanded (cases below), so it is a new instance.
            check(out[1] !== allDayRepeat && service.mapEvents([out[1]])[0].startDate === '2027-03-02', 'an all-day repeating event becomes its Mar 2 instance (spec 51)');
        }

        console.log('\nSpec 50 case 7: a repeat rule that cannot be expanded does not break the rest');
        {
            const runaway = vevent('runaway@test', [`DTSTART${chi('20270301T090000')}`, `DTEND${chi('20270301T090001')}`, 'RRULE:FREQ=SECONDLY', 'SUMMARY:Runaway']);
            const vevents = veventsOf(runaway, weeklyClass());
            const out = await quietly(() => expand(vevents, '2027-03-02'));
            check(out.some((e) => e.summary === 'Pottery class'), 'the other event is still expanded');
            check(Array.isArray(out), 'no throw');
            check(out.some((e) => e.uid === 'runaway@test'), 'the failed master is kept as it was');
            check(out.length < 10, 'a runaway rule does not flood the list', out.length);

            // A rule that expands fine but is far too dense for a wall tile (2304 in 8 days).
            const dense = vevent('dense@test', [`DTSTART${chi('20270301T090000')}`, `DTEND${chi('20270301T090500')}`, 'RRULE:FREQ=MINUTELY;INTERVAL=5', 'SUMMARY:Dense']);
            const denseOut = await quietly(() => expand(veventsOf(dense), '2027-03-02'));
            assertEquals(denseOut.length, 1, 'a rule over the per-event limit falls back to the master only');
            check(denseOut[0].uid === 'dense@test' && 'rrule' in denseOut[0], 'and that master is unchanged');
            // An hourly rule is under the limit and expands fully (8 days x 24).
            const hourly = vevent('hourly@test', [`DTSTART${chi('20270301T000000')}`, `DTEND${chi('20270301T003000')}`, 'RRULE:FREQ=HOURLY', 'SUMMARY:Chime']);
            assertEquals(expand(veventsOf(hourly), '2027-03-02').length, 192, 'an hourly rule is expanded in full');
        }

        console.log('\nSpec 50 case 8: fetchCalendarData expands repeats; formatForDashboard buckets them');
        {
            const now = new Date('2027-03-02T12:00:00Z'); // Tue Mar 2, 6:00 AM Chicago
            const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN',
                vevent('class@test', [
                    `DTSTART${chi('20270223T090000')}`, `DTEND${chi('20270223T103000')}`,
                    'RRULE:FREQ=WEEKLY;BYDAY=TU,WE,FR', 'SUMMARY:Pottery class'
                ]),
                vevent('once@test', [`DTSTART${chi('20270303T200000')}`, `DTEND${chi('20270303T210000')}`, 'SUMMARY:Concert']),
                'END:VCALENDAR'].join('\r\n');
            const realFromURL = ical.async.fromURL;
            ical.async.fromURL = async () => ical.sync.parseICS(text);
            try {
                const svc = makeService();
                const data = await svc.fetchCalendarData(now);
                assertEquals(data._source, 'api', 'source is api');
                assertEquals(typeof data._timestamp, 'number', 'cache shape keeps _timestamp');
                const classes = data.events.filter((e) => e.summary === 'Pottery class');
                assertEquals(classes.map((e) => wall(new Date(e.start))).sort().join('|'),
                    '2027-03-02 09:00|2027-03-03 09:00|2027-03-05 09:00|2027-03-09 09:00',
                    'cache holds the instances inside today..today+8 (Wed Mar 10 is past the window)');
                check(data.events.some((e) => e.summary === 'Concert'), 'the single event is still there');
                check(data.events.every((e) => typeof e.start === 'string' && typeof e.end === 'string' && e.allDay === false),
                    'every stored event has the old cache shape');

                const out = svc.formatForDashboard(data, now);
                assertEquals(out.today.map((e) => `${e.name}@${e.time}`).join('|'), 'Pottery class@9:00 AM', 'today shows the Tuesday instance');
                assertEquals(out.tomorrow.map((e) => `${e.name}@${e.time}`).join('|'), 'Pottery class@9:00 AM|Concert@8:00 PM', 'tomorrow shows the Wednesday instance and the one-off, in time order');
                assertEquals(out.upcoming.map((e) => `${e.name}@${e.time} ${e.timeSuffix}`).join('|'), 'Pottery class@Fri, Mar 5 9:00 AM', 'upcoming shows Friday only (Mar 9 is past the 7-day tile)');
            } finally {
                ical.async.fromURL = realFromURL;
            }
        }
    }

    // ---- Spec 51: all-day repeating events -----------------------------------
    {
        const ical = require('node-ical');
        const service = makeService();
        const veventsOf = (...bodies) => {
            const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...bodies, 'END:VCALENDAR'].join('\r\n');
            return Object.values(ical.sync.parseICS(text)).filter((e) => e.type === 'VEVENT');
        };
        const vevent = (uid, lines) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'].join('\r\n');
        // Window = today (startKey) through the start of today+8, as fetchCalendarData builds it.
        const expand = (vevents, startKey) => {
            const { windowStart, windowEnd } = service.expansionWindow(new Date(service.zonedMidnightMs(startKey) + 3600 * 1000));
            return service.expandRecurring(vevents, windowStart, windowEnd);
        };
        const days = (list) => service.mapEvents(list).map((e) => `${e.startDate}..${e.endDate}`).sort();
        const dow = (key) => new Date(`${key}T00:00:00Z`).getUTCDay(); // 1 = Monday
        // Chicago noon of a date key, as a `now`.
        const noon = (key) => new Date(service.zonedMidnightMs(key) + 12 * 3600 * 1000);

        const birthday = (extra = []) => vevent('bday@test', [
            'DTSTART;VALUE=DATE:20100305', 'RRULE:FREQ=YEARLY', 'SUMMARY:Sam birthday', ...extra
        ]);
        const mondays = (extra = []) => vevent('mon@test', [
            'DTSTART;VALUE=DATE:20270201', 'RRULE:FREQ=WEEKLY;BYDAY=MO', 'SUMMARY:Trash day', ...extra
        ]);

        console.log('\nSpec 51 case 1: yearly birthday lands on its own date');
        {
            const out = expand(veventsOf(birthday()), '2027-03-02');
            assertEquals(out.length, 1, 'one instance in the window');
            const [m] = service.mapEvents(out);
            assertEquals(m.startDate, '2027-03-05', 'startDate is Mar 5');
            assertEquals(m.endDate, '2027-03-06', 'endDate is the next day (no DTEND = one day)');
            assertEquals(m.allDay, true, 'still all-day');
            assertEquals(expand(veventsOf(birthday()), '2027-03-06').length, 0, 'a window after Mar 5 has none');
            assertEquals(expand(veventsOf(birthday()), '2027-02-20').length, 0, 'a window ending before Mar 5 has none (Feb 20..27)');
            check(out.every((e) => !('rrule' in e) && !('exdate' in e) && !('recurrences' in e)), 'instances carry no repeat data');
        }

        console.log('\nSpec 51 case 2: weekly Monday never shifts across DST changes');
        {
            for (const [label, first, last] of [['spring-forward 2027-03-14', '2027-03-01', '2027-03-25'], ['fall-back 2027-11-07', '2027-10-25', '2027-11-15']]) {
                let bad = [];
                let n = 0;
                for (let key = first; key <= last; key = service.addDaysToKey(key, 1)) {
                    const keys = service.mapEvents(expand(veventsOf(mondays()), key)).map((e) => e.startDate);
                    n += keys.length;
                    bad = bad.concat(keys.filter((k) => dow(k) !== 1));
                    // The Monday in [key, key+7] must be present exactly once.
                    const expected = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => service.addDaysToKey(key, i)).filter((k) => dow(k) === 1);
                    if (keys.slice().sort().join() !== expected.join()) bad.push(`window ${key}: got ${keys}, wanted ${expected}`);
                }
                assertEquals(bad.join(' ; '), '', `${label}: every window holds exactly the Monday dates, none on Sunday/Tuesday (${n} instances)`);
            }
            const out = service.mapEvents(expand(veventsOf(mondays()), '2027-03-10'));
            assertEquals(out.map((e) => `${e.startDate}..${e.endDate}`).join('|'), '2027-03-15..2027-03-16', 'Mar 15 instance spans exactly one date');
        }

        console.log('\nSpec 51 case 3: EXDATE;VALUE=DATE removes that date');
        {
            const out = expand(veventsOf(mondays(['EXDATE;VALUE=DATE:20270308'])), '2027-03-08');
            assertEquals(days(out).join('|'), '2027-03-15..2027-03-16', 'Mar 8 is missing, Mar 15 is kept');
        }

        console.log('\nSpec 51 case 4: RECURRENCE-ID;VALUE=DATE override');
        {
            const rename = vevent('mon@test', ['RECURRENCE-ID;VALUE=DATE:20270308', 'DTSTART;VALUE=DATE:20270308', 'SUMMARY:Trash day (holiday)']);
            const out = expand(veventsOf(mondays(), rename), '2027-03-08');
            assertEquals(out.length, 2, 'Mar 8 and Mar 15: one instance each, no duplicate');
            const [mar8, mar15] = service.mapEvents(out).sort((a, b) => a.startDate.localeCompare(b.startDate));
            assertEquals(`${mar8.startDate} ${mar8.summary}`, '2027-03-08 Trash day (holiday)', 'Mar 8 is renamed');
            assertEquals(`${mar15.startDate} ${mar15.summary}`, '2027-03-15 Trash day', 'Mar 15 keeps the master name');
            // Moved to another day in the window (Mon Mar 8 -> Thu Mar 11).
            const moved = vevent('mon@test', ['RECURRENCE-ID;VALUE=DATE:20270308', 'DTSTART;VALUE=DATE:20270311', 'SUMMARY:Trash day (moved)']);
            assertEquals(days(expand(veventsOf(mondays(), moved), '2027-03-08')).join('|'), '2027-03-11..2027-03-12|2027-03-15..2027-03-16', 'an override that moves the day shows on the new date only');
        }

        console.log('\nSpec 51 case 5: 3-day repeat keeps its length and covers today');
        {
            const trip = vevent('trip@test', ['DTSTART;VALUE=DATE:20270301', 'DTEND;VALUE=DATE:20270304', 'RRULE:FREQ=WEEKLY;BYDAY=MO', 'SUMMARY:Cabin']);
            // Window starts Wed Mar 3: the Mar 1..4 instance began before today but still runs.
            const out = expand(veventsOf(trip), '2027-03-03');
            assertEquals(days(out).join('|'), '2027-03-01..2027-03-04|2027-03-08..2027-03-11', 'each instance spans 3 dates; the running one is included');
            const shown = service.formatForDashboard({ events: service.mapEvents(out), _source: 'api' }, noon('2027-03-03'));
            assertEquals(names(shown.today).join('|'), 'Cabin', 'the running instance is listed under today');
            assertEquals(shown.tomorrow.length, 0, 'but not under tomorrow: the end date (Mar 4) is exclusive');
            // Window starts Thu Mar 4: the Mar 1..4 instance ended before today, so it is out.
            assertEquals(days(expand(veventsOf(trip), '2027-03-04')).join('|'), '2027-03-08..2027-03-11', 'an instance that ended before today is dropped');
        }

        console.log('\nSpec 51 case 6: through fetchCalendarData and formatForDashboard');
        {
            const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN',
                vevent('trash@test', ['DTSTART;VALUE=DATE:20270225', 'RRULE:FREQ=WEEKLY;BYDAY=TH', 'SUMMARY:Trash day']),
                'END:VCALENDAR'].join('\r\n');
            const realFromURL = ical.async.fromURL;
            ical.async.fromURL = async () => ical.sync.parseICS(text);
            try {
                const svc = makeService();
                const show = async (key) => svc.formatForDashboard(await svc.fetchCalendarData(noon(key)), noon(key));
                let out = await show('2027-03-04'); // Thursday
                assertEquals(out.today.map((e) => `${e.name}@${e.time}`).join('|'), 'Trash day@All day', 'Thursday: "All day" under today');
                assertEquals(out.tomorrow.length + out.upcoming.length, 0, 'nothing else that week shown');
                out = await show('2027-03-03'); // Wednesday
                assertEquals(out.tomorrow.map((e) => `${e.name}@${e.time}`).join('|'), 'Trash day@All day', 'Wednesday: "All day" under tomorrow');
                assertEquals(out.today.length, 0, 'not under today');
                out = await show('2027-03-01'); // Monday
                assertEquals(out.upcoming.map((e) => `${e.name}@${e.time}`).join('|'), 'Trash day@Thu, Mar 4', 'Monday: upcoming with the Thu, Mar 4 label');
            } finally {
                ical.async.fromURL = realFromURL;
            }
        }

        console.log('\nSpec 51 case 7: non-repeating all-day events and timed repeats are unchanged');
        {
            const single = veventsOf(vevent('once@test', ['DTSTART;VALUE=DATE:20270305', 'DTEND;VALUE=DATE:20270307', 'SUMMARY:Conference']))[0];
            const out = expand([single], '2027-03-02');
            check(out.length === 1 && out[0] === single, 'the same object passes through');
            const far = expand([single], '2027-06-01');
            check(far.length === 1 && far[0] === single, 'and is not filtered by the window (as before)');
            assertEquals(days(out).join('|'), '2027-03-05..2027-03-07', 'dates as before');
        }

        console.log('\nSpec 51 case 8: an all-day repeat the library cannot expand keeps the master');
        {
            const warn = console.warn;
            let warned = 0;
            console.warn = () => { warned++; };
            try {
                const vevents = veventsOf(birthday(), mondays());
                vevents.find((e) => e.summary === 'Sam birthday').rrule = {}; // not a real rule: the library throws
                const out = expand(vevents, '2027-03-02');
                assertEquals(warned, 1, 'one warning for the broken event');
                check(out.includes(vevents.find((e) => e.summary === 'Sam birthday')), 'the broken master is kept as it is');
                assertEquals(days(out.filter((e) => e.summary === 'Trash day')).join('|'), '2027-03-08..2027-03-09', 'the other repeat still expands (Mon Mar 8)');
            } finally {
                console.warn = warn;
            }
        }
    }

    // ---- Spec 62: deadline, bad events, no leaked address, webcal ----
    {
        const http = require('http');
        const ical = require('node-ical');

        // Collect console.warn lines while fn runs.
        async function collectWarnings(fn) {
            const lines = [];
            const warn = console.warn;
            console.warn = (...args) => { lines.push(args.join(' ')); };
            try {
                await fn();
            } finally {
                console.warn = warn;
            }
            return lines;
        }

        // A loopback server; handler(req, res) decides what to do. Returns { url, close }.
        async function listen(handler) {
            const sockets = new Set();
            const server = http.createServer(handler);
            server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            return {
                url: `http://127.0.0.1:${server.address().port}/cal.ics`,
                close: () => new Promise((resolve) => {
                    for (const s of sockets) s.destroy();
                    server.close(resolve);
                })
            };
        }

        // A regression must fail in seconds, not wait for the HTTP client's own long defaults.
        const withDeadline = (promise) => Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error('getCalendarData did not settle in 5 s')), 5000).unref())
        ]);

        const oldCache = { events: [{ summary: 'Old', start: '2026-12-25T15:00:00.000Z', end: '2026-12-25T16:00:00.000Z', allDay: false }], _source: 'api', _timestamp: 1 };
        // An expired cache: written, then made older than cacheTimeout.
        function serviceWithOldCache(options) {
            const service = makeService({ cacheTimeout: 1000, ...options });
            service.saveCachedData(oldCache);
            const past = new Date(Date.now() - 60 * 60 * 1000);
            fs.utimesSync(service.getCacheFilePath(), past, past);
            return service;
        }

        console.log('\nSpec 62 case 1: a server that never answers ends at requestTimeout');
        {
            const srv = await listen(() => { /* accept, never reply */ });
            try {
                const service = serviceWithOldCache({ calendarUrl: srv.url, requestTimeout: 200 });
                const t0 = Date.now();
                let data;
                const warnings = await collectWarnings(async () => { data = await withDeadline(service.getCalendarData()); });
                const took = Date.now() - t0;
                assertEquals(data._source, 'expired-cache', 'falls back to the expired cache');
                check(took < 2000, 'and does so quickly', `${took} ms`);
                check(warnings.some((w) => w.includes('calendar request timed out')), 'the log says it timed out', warnings.join(' | '));
            } finally {
                await srv.close();
            }
        }

        console.log('\nSpec 62 case 2: a reply that starts and then trickles ends at requestTimeout');
        {
            let timer;
            const srv = await listen((req, res) => {
                res.writeHead(200, { 'Content-Type': 'text/calendar' });
                res.write('BEGIN:VCALENDAR\r\n');
                timer = setInterval(() => res.write('X-PAD:1\r\n'), 50);
                res.on('close', () => clearInterval(timer));
            });
            try {
                const service = serviceWithOldCache({ calendarUrl: srv.url, requestTimeout: 200 });
                const t0 = Date.now();
                let data;
                await quietly(async () => { data = await withDeadline(service.getCalendarData()); });
                const took = Date.now() - t0;
                assertEquals(data._source, 'expired-cache', 'falls back to the expired cache');
                check(took < 2000, 'and does so quickly', `${took} ms`);
            } finally {
                clearInterval(timer);
                await srv.close();
            }
        }

        console.log('\nSpec 62 case 3: a small good .ics is read');
        {
            const ics = [
                'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN',
                'BEGIN:VEVENT', 'UID:good@test', 'DTSTAMP:20261201T000000Z',
                'DTSTART:20261225T150000Z', 'DTEND:20261225T160000Z', 'SUMMARY:Good event',
                'END:VEVENT', 'END:VCALENDAR', ''
            ].join('\r\n');
            const srv = await listen((req, res) => {
                res.writeHead(200, { 'Content-Type': 'text/calendar' });
                res.end(ics);
            });
            try {
                const service = makeService({ calendarUrl: srv.url, requestTimeout: 5000 });
                const data = await service.getCalendarData();
                assertEquals(data._source, 'api', 'source is api');
                assertEquals(data.events.map((e) => e.summary).join('|'), 'Good event', 'the event is present');
            } finally {
                await srv.close();
            }
        }

        console.log('\nSpec 62 cases 4-6: events with no usable start');
        {
            const GOOD = ['BEGIN:VEVENT', 'UID:good@test', 'DTSTAMP:20261201T000000Z', 'DTSTART:20261225T150000Z', 'DTEND:20261225T160000Z', 'SUMMARY:Good event', 'END:VEVENT'];
            const withBad = (...badLines) => [
                'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN',
                ...GOOD,
                'BEGIN:VEVENT', 'UID:bad@test', 'DTSTAMP:20261201T000000Z', ...badLines, 'SUMMARY:Secret title', 'END:VEVENT',
                'END:VCALENDAR', ''
            ].join('\r\n');
            const runWith = async (text, service) => {
                const realFromURL = ical.async.fromURL;
                ical.async.fromURL = async () => ical.sync.parseICS(text);
                try {
                    let data;
                    const warnings = await collectWarnings(async () => { data = await service.getCalendarData(); });
                    return { data, warnings };
                } finally {
                    ical.async.fromURL = realFromURL;
                }
            };

            const variants = [
                ['no DTSTART', []],
                ['DTSTART:garbage', ['DTSTART:garbage']],
                ['empty DTSTART', ['DTSTART:']]
            ];
            for (const [label, lines] of variants) {
                const { data, warnings } = await runWith(withBad(...lines), makeService());
                assertEquals(data._source, 'api', `${label}: the fetch still counts as good`);
                assertEquals(data.events.map((e) => e.summary).join('|'), 'Good event', `${label}: only the good event is kept`);
                const skipLines = warnings.filter((w) => w.includes('skipped'));
                assertEquals(warnings.length, 1, `${label}: exactly one warning`);
                assertEquals(skipLines[0], 'Calendar: skipped 1 event(s) with no usable start', `${label}: the warning text`);
                check(!warnings.join('\n').includes('Secret title'), `${label}: the warning has no title`);
            }

            // Two bad ones count as 2, still one line.
            {
                const text = withBad('DTSTART:garbage').replace('END:VCALENDAR', ['BEGIN:VEVENT', 'UID:bad2@test', 'DTSTAMP:20261201T000000Z', 'SUMMARY:Another', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
                const { warnings } = await runWith(text, makeService());
                assertEquals(warnings.join('|'), 'Calendar: skipped 2 event(s) with no usable start', 'two bad events: one line, count 2');
            }

            // Only bad events: a good fetch of nothing, cached.
            {
                const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VEVENT', 'UID:bad@test', 'DTSTAMP:20261201T000000Z', 'DTSTART:garbage', 'SUMMARY:x', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
                const service = makeService();
                const { data } = await runWith(text, service);
                assertEquals(data._source, 'api', 'only bad events: api');
                assertEquals(data.events.length, 0, 'only bad events: no events');
                const cached = service.loadCachedData();
                check(cached !== null && Array.isArray(cached.events) && cached.events.length === 0, 'only bad events: the empty result is cached');
            }

            // A bad DTEND with a good start is kept, as today.
            {
                const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VEVENT', 'UID:e@test', 'DTSTAMP:20261201T000000Z', 'DTSTART:20261225T150000Z', 'DTEND:garbage', 'SUMMARY:Bad end', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
                const { data, warnings } = await runWith(text, makeService());
                assertEquals(data._source, 'api', 'bad DTEND: api');
                assertEquals(data.events.map((e) => e.summary).join('|'), 'Bad end', 'bad DTEND: the event is kept');
                assertEquals(warnings.length, 0, 'bad DTEND: no warning');
            }

            // An unexpected throw for one event skips that event only.
            {
                const service = makeService();
                const boom = { type: 'VEVENT', start: new Date('2026-12-25T15:00:00Z'), end: new Date('2026-12-25T16:00:00Z'), datetype: 'date-time' };
                Object.defineProperty(boom, 'summary', { get() { throw new Error('boom'); } });
                const good = { type: 'VEVENT', summary: 'Fine', start: new Date('2026-12-25T17:00:00Z'), end: new Date('2026-12-25T18:00:00Z'), datetype: 'date-time' };
                let out;
                const warnings = await collectWarnings(async () => { out = service.mapEvents([boom, good]); });
                assertEquals(out.map((e) => e.summary).join('|'), 'Fine', 'a throwing event is skipped, the rest kept');
                assertEquals(warnings.length, 1, 'one warning line');
                check(!warnings.join('\n').includes('boom'), 'and it carries no error text');
            }
        }

        console.log('\nSpec 62 case 7: a failed fetch never logs the address');
        {
            for (const [label, url] of [
                ['malformed URL', 'not a url SECRETTOKEN'],
                ['dead port with a path', 'http://127.0.0.1:1/SECRETTOKEN']
            ]) {
                const service = makeService({ calendarUrl: url, requestTimeout: 2000 });
                let data;
                const warnings = await collectWarnings(async () => { data = await service.getCalendarData(); });
                check(warnings.length >= 1, `${label}: the failure is logged`);
                check(!warnings.join('\n').includes('SECRETTOKEN'), `${label}: no log line has the token`, warnings.join(' | '));
                assertEquals(data._source, 'unavailable', `${label}: still falls back (no cache)`);
            }
        }

        console.log('\nSpec 62 case 8: webcal:// is requested as https://');
        {
            const realFromURL = ical.async.fromURL;
            const seen = [];
            ical.async.fromURL = async (url) => { seen.push(url); return {}; };
            try {
                await makeService({ calendarUrl: 'webcal://127.0.0.1/x' }).fetchCalendarData();
                await makeService({ calendarUrl: 'WebCal://127.0.0.1/y' }).fetchCalendarData();
                await makeService({ calendarUrl: 'https://127.0.0.1/z' }).fetchCalendarData();
            } finally {
                ical.async.fromURL = realFromURL;
            }
            assertEquals(seen.join(' '), 'https://127.0.0.1/x https://127.0.0.1/y https://127.0.0.1/z', 'webcal (any case) becomes https; https is untouched');
        }

        console.log('\nSpec 62: fromURL gets an abort signal; requestTimeout defaults to 20 s');
        {
            const realFromURL = ical.async.fromURL;
            let options;
            ical.async.fromURL = async (url, opts) => { options = opts; return {}; };
            try {
                const service = makeService();
                assertEquals(service.requestTimeout, 20000, 'default requestTimeout is 20000');
                await service.fetchCalendarData();
            } finally {
                ical.async.fromURL = realFromURL;
            }
            check(options && options.signal instanceof AbortSignal, 'options.signal is an AbortSignal');
        }

        console.log('\nSpec 62: safeFetchError');
        {
            const safe = CalendarService.safeFetchError;
            const named = (name, message) => Object.assign(new Error(message), { name });
            assertEquals(safe(named('TimeoutError', 'The operation was aborted due to timeout')), 'calendar request timed out', 'TimeoutError');
            assertEquals(safe(named('AbortError', 'This operation was aborted')), 'calendar request timed out', 'AbortError');
            assertEquals(safe(Object.assign(new TypeError('fetch failed'), { cause: named('TimeoutError', 'x') })), 'calendar request timed out', 'a timeout wrapped as a cause');
            assertEquals(safe(new Error('404 Not Found')), 'calendar server answered 404', 'status in the message');
            assertEquals(safe(new Error('Failed to parse URL from https://x/SECRETTOKEN')), 'calendar request failed', 'no code: just failed');
            assertEquals(safe(Object.assign(new Error('fetch failed https://x/SECRETTOKEN'), { cause: { code: 'ECONNREFUSED' } })), 'calendar request failed ECONNREFUSED', 'plain cause code');
            assertEquals(safe(Object.assign(new Error('fetch failed'), { cause: { code: 'bad code SECRETTOKEN' } })), 'calendar request failed', 'a cause code that is not A-Z_ is ignored');
            assertEquals(safe(Object.assign(new Error('fetch failed'), { cause: { code: 'ERR_X9' } })), 'calendar request failed', 'digits are not a plain A-Z_ word');
            assertEquals(safe(null), 'calendar request failed', 'null is safe');
            assertEquals(safe('4040 weird'), 'calendar request failed', 'a non-Error is safe');
            assertEquals(safe(new Error('4040 weird')), 'calendar request failed', 'four digits is not a status');
        }
    }

    console.log('\nShared cache chain (feed-cache.js):');
    {
        const goodEvent = ev('x', '2026-10-16T10:00:00-05:00', '2026-10-16T11:00:00-05:00');
        const write = (svc, content) => {
            fs.mkdirSync(svc.cacheDir, { recursive: true });
            fs.writeFileSync(svc.getCacheFilePath(), typeof content === 'string' ? content : JSON.stringify(content));
        };

        // Torn file, fetch fails: same as no cache, no throw.
        const torn = makeService();
        write(torn, '{"events": [{"summary": "x');
        torn.fetchCalendarData = async () => { throw new Error('network down'); };
        const bare = makeService();
        bare.fetchCalendarData = torn.fetchCalendarData;
        const a = await quietly(() => torn.getCalendarData());
        const b = await quietly(() => bare.getCalendarData());
        assertEquals(a._source, 'unavailable', 'torn cache file + failed fetch: unavailable');
        check(a.today.length === 0 && a.tomorrow.length === 0 && a.upcoming.length === 0, 'torn cache file + failed fetch: empty lists');
        check(JSON.stringify(a.today) === JSON.stringify(b.today), 'same as no cache at all');

        // No .tmp after a write; file name unchanged.
        const writer = makeService();
        writer.fetchCalendarData = async () => input([goodEvent]);
        const wrote = await writer.getCalendarData();
        assertEquals(wrote._source, 'api', 'a working fetch is labelled api');
        const file = writer.getCacheFilePath();
        check(path.basename(file) === 'calendar_cache.json' && fs.existsSync(file) && !fs.existsSync(`${file}.tmp`),
            'cache written under the same name, no .tmp left');

        // 3 calls at once, cold cache: one fetch.
        const three = makeService();
        let fetches = 0;
        three.fetchCalendarData = async () => {
            fetches++;
            await new Promise(resolve => setTimeout(resolve, 20));
            return input([goodEvent]);
        };
        const all = await Promise.all([three.getCalendarData(), three.getCalendarData(), three.getCalendarData()]);
        assertEquals(fetches, 1, '3 calls at once: one fetch');
        check(new Set(all).size === 3 && all.every(d => d._source === 'api'), 'each gets its own object, all api');
        all[0]._source = 'changed';
        assertEquals(all[1]._source, 'api', "changing one's _source leaves the others alone");

        // Fresh {} cache.
        const emptyOk = makeService();
        write(emptyOk, {});
        emptyOk.fetchCalendarData = async () => input([goodEvent]);
        assertEquals((await emptyOk.getCalendarData())._source, 'api', 'fresh {} cache + working fetch: api');

        const emptyFail = makeService();
        write(emptyFail, {});
        emptyFail.fetchCalendarData = async () => { throw new Error('network down'); };
        let formatted = null;
        let threw = false;
        try {
            formatted = await quietly(() => emptyFail.getFormattedCalendar(NOW));
        } catch (error) {
            threw = true;
        }
        check(!threw && formatted && Array.isArray(formatted.today), 'fresh {} cache + failed fetch: getFormattedCalendar does not throw');
        assertEquals(formatted && formatted.source, 'unavailable', 'and says the calendar is unavailable');
        check(formatted && formatted.today.length === 0 && formatted.tomorrow.length === 0 && formatted.upcoming.length === 0,
            'with empty lists, no made-up events');

        // A cache with a bad entry is refused too (formatForDashboard reads event.start).
        for (const bad of [{ events: [null] }, { events: ['x'] }, { events: [{ summary: 'no start' }] }]) {
            const svc = makeService();
            write(svc, bad);
            svc.fetchCalendarData = async () => { throw new Error('network down'); };
            let ok = true;
            try { await quietly(() => svc.getFormattedCalendar(NOW)); } catch (error) { ok = false; }
            check(ok, `cache ${JSON.stringify(bad)} + failed fetch: getFormattedCalendar does not throw`);
        }

        // Labels for a good cache.
        const good = makeService();
        write(good, input([goodEvent]));
        good.fetchCalendarData = async () => { throw new Error('network down'); };
        assertEquals((await good.getCalendarData())._source, 'cache', 'fresh good cache: cache');
        const when = new Date(Date.now() - 3600000);
        fs.utimesSync(good.getCacheFilePath(), when, when);
        assertEquals((await quietly(() => good.getCalendarData()))._source, 'expired-cache', 'old good cache + failed fetch: expired-cache');
    }

    // ---- Spec 89: cancelled events leave the calendar -------------------------
    {
        const ical = require('node-ical');
        const service = makeService();
        const vevent = (uid, lines) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...lines, 'END:VEVENT'].join('\r\n');
        const chi = (stamp) => `;TZID=America/Chicago:${stamp}`;
        // Parse a feed, expand it over today (2027-03-01) .. +8 days, map it; collect console.warn output.
        const run = (...bodies) => {
            const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...bodies, 'END:VCALENDAR'].join('\r\n');
            const vevents = Object.values(ical.sync.parseICS(text)).filter((e) => e.type === 'VEVENT');
            const { windowStart, windowEnd } = service.expansionWindow(new Date(service.zonedMidnightMs('2027-03-01') + 3600 * 1000));
            const warnings = [];
            const realWarn = console.warn;
            console.warn = (...args) => warnings.push(args.join(' '));
            let events;
            try { events = service.mapEvents(service.expandRecurring(vevents, windowStart, windowEnd)); } finally { console.warn = realWarn; }
            return { events, warnings };
        };
        const timed = (uid, day, extra = []) => vevent(uid, [`DTSTART${chi(`${day}T090000`)}`, `DTEND${chi(`${day}T100000`)}`, 'SUMMARY:Standup', ...extra]);
        const days = (events) => events.map((e) => e.start.slice(0, 10)).sort().join('|');

        console.log('\nSpec 89 case 1: a single cancelled event is not listed, and no warning');
        {
            const { events, warnings } = run(timed('one@test', '20270302', ['STATUS:CANCELLED']));
            assertEquals(events.length, 0, 'cancelled single event is left out');
            assertEquals(warnings.length, 0, 'no warning for a cancelled event');
            const lower = run(timed('two@test', '20270302', ['STATUS:cancelled']));
            assertEquals(lower.events.length, 0, 'status in lower case is also left out');
            const allDay = run(vevent('three@test', ['DTSTART;VALUE=DATE:20270302', 'DTEND;VALUE=DATE:20270303', 'SUMMARY:Off', 'STATUS:CANCELLED']));
            assertEquals(allDay.events.length, 0, 'cancelled single all-day event is left out');
        }

        console.log('\nSpec 89 case 2: one cancelled day of a repeating timed event');
        {
            const master = vevent('daily@test', [`DTSTART${chi('20270302T090000')}`, `DTEND${chi('20270302T100000')}`, 'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:Standup', 'STATUS:CONFIRMED']);
            const cancelled = vevent('daily@test', [`RECURRENCE-ID${chi('20270303T090000')}`, `DTSTART${chi('20270303T090000')}`, `DTEND${chi('20270303T100000')}`, 'SUMMARY:Standup', 'STATUS:CANCELLED']);
            const { events, warnings } = run(master, cancelled);
            assertEquals(days(events), '2027-03-02|2027-03-04', 'days 1 and 3 are listed, day 2 is not');
            assertEquals(warnings.length, 0, 'no warning');
        }

        console.log('\nSpec 89 case 3: one cancelled day of a repeating all-day event');
        {
            const master = vevent('trip@test', ['DTSTART;VALUE=DATE:20270302', 'DTEND;VALUE=DATE:20270303', 'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:Remote day', 'STATUS:CONFIRMED']);
            const cancelled = vevent('trip@test', ['RECURRENCE-ID;VALUE=DATE:20270303', 'DTSTART;VALUE=DATE:20270303', 'DTEND;VALUE=DATE:20270304', 'SUMMARY:Remote day', 'STATUS:CANCELLED']);
            const { events, warnings } = run(master, cancelled);
            assertEquals(events.map((e) => e.startDate).sort().join('|'), '2027-03-02|2027-03-04', 'days 1 and 3 are listed, day 2 is not');
            assertEquals(warnings.length, 0, 'no warning');
        }

        console.log('\nSpec 89 case 4: a cancelled repeating master lists nothing');
        {
            const timedMaster = vevent('m1@test', [`DTSTART${chi('20270302T090000')}`, `DTEND${chi('20270302T100000')}`, 'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:Standup', 'STATUS:CANCELLED']);
            assertEquals(run(timedMaster).events.length, 0, 'timed repeat: nothing');
            const allDayMaster = vevent('m2@test', ['DTSTART;VALUE=DATE:20270302', 'DTEND;VALUE=DATE:20270303', 'RRULE:FREQ=DAILY;COUNT=3', 'SUMMARY:Remote day', 'STATUS:CANCELLED']);
            assertEquals(run(allDayMaster).events.length, 0, 'all-day repeat: nothing');
        }

        console.log('\nSpec 89 case 5: CONFIRMED, TENTATIVE and no status are listed; shape unchanged');
        {
            for (const [label, extra] of [['CONFIRMED', ['STATUS:CONFIRMED']], ['TENTATIVE', ['STATUS:TENTATIVE']], ['no status', []]]) {
                const single = run(timed('s@test', '20270302', extra));
                assertEquals(single.events.length, 1, `${label}: single event listed`);
                const repeat = run(vevent('r@test', [`DTSTART${chi('20270302T090000')}`, `DTEND${chi('20270302T100000')}`, 'RRULE:FREQ=DAILY;COUNT=2', 'SUMMARY:Standup', ...extra]));
                assertEquals(repeat.events.length, 2, `${label}: repeating event listed`);
                const allDayRepeat = run(vevent('a@test', ['DTSTART;VALUE=DATE:20270302', 'DTEND;VALUE=DATE:20270303', 'RRULE:FREQ=DAILY;COUNT=2', 'SUMMARY:Off', ...extra]));
                assertEquals(allDayRepeat.events.length, 2, `${label}: all-day repeating event listed`);
            }
            const [e] = run(timed('shape@test', '20270302', ['STATUS:CONFIRMED'])).events;
            assertEquals(Object.keys(e).sort().join(','), 'allDay,end,start,summary', 'the stored event shape has no status field');
        }

        console.log('\nSpec 89 case 6: a cancelled master with a confirmed override still lists the override');
        {
            const master = vevent('mix@test', [`DTSTART${chi('20270302T090000')}`, `DTEND${chi('20270302T100000')}`, 'RRULE:FREQ=DAILY;COUNT=2', 'SUMMARY:Standup', 'STATUS:CANCELLED']);
            const confirmed = vevent('mix@test', [`RECURRENCE-ID${chi('20270303T090000')}`, `DTSTART${chi('20270303T090000')}`, `DTEND${chi('20270303T100000')}`, 'SUMMARY:Standup', 'STATUS:CONFIRMED']);
            assertEquals(days(run(master, confirmed).events), '2027-03-03', 'the override has its own status');
        }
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
