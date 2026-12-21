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
