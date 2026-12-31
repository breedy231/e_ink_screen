#!/usr/bin/env node

/**
 * Tests for TodoistService
 * Run with: node server/todoist-service.test.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const TodoistService = require('./todoist-service');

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

function loadFixture() {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'todoist', 'tasks.json'), 'utf8'));
}

// Fixed clocks (config.TIMEZONE = America/Chicago, CDT = UTC-5 in September):
const PERSONAL_TIME = new Date('2026-09-12T18:00:00Z'); // Saturday 1pm
const WORK_TIME = new Date('2026-09-16T16:00:00Z');     // Wednesday 11am
const EVENING_TIME = new Date('2026-09-16T23:30:00Z');  // Wednesday 6:30pm

// The reply for "no token, or a failed fetch and no usable cache" (spec 100).
// The unmodified BYOS recipes print `content` in every size, compare
// counts.overdue / counts.total as numbers, and print counts.today as text.
function assertUnavailable(r, label) {
    assert(r.tasks.length === 1 &&
        JSON.stringify(r.tasks[0]) === JSON.stringify({
            content: 'Tasks unavailable', project: null, priority: 4, time: null, isOverdue: false
        }), `${label}: exactly the one "Tasks unavailable" task`);
    assert(r.tasks.length === 1 && r.tasks[0].content.length <= 20, `${label}: content fits the 20-character quadrant cut`);
    assert(r.counts.overdue === 0 && r.counts.total === 0 && r.counts.today === '?', `${label}: counts overdue 0, total 0, today "?"`);
    assert(typeof r.counts.overdue === 'number' && typeof r.counts.total === 'number', `${label}: overdue and total stay numbers`);
    assert(r.context === 'unavailable', `${label}: context unavailable`);
    assert(r.source === 'unavailable', `${label}: source unavailable`);
    assert(typeof r._timestamp === 'number', `${label}: has _timestamp`);
}

async function runTests() {
    console.log('\n🧪 Running TodoistService Tests\n');

    const service = new TodoistService({ useFixtures: true });
    const fixture = loadFixture();

    console.log('Work-hours detection:');
    assert(service.isWorkHours(WORK_TIME) === true, 'weekday 11am is work hours');
    assert(service.isWorkHours(PERSONAL_TIME) === false, 'Saturday is not work hours');
    assert(service.isWorkHours(EVENING_TIME) === false, 'weekday 6:30pm is not work hours');

    console.log('\nPersonal context (weekend):');
    const personal = service.parseTasks(fixture, fixture._todayIso, PERSONAL_TIME);
    assert(personal.context === 'personal', 'context is personal');
    assert(personal.tasks.length === 5, 'work tasks excluded, 5 personal remain');
    assert(personal.tasks.every(t => t.project !== 'Work'), 'no Work project tasks');

    console.log('\nWork context (weekday 11am):');
    const work = service.parseTasks(fixture, fixture._todayIso, WORK_TIME);
    assert(work.context === 'work', 'context is work');
    assert(work.tasks.length === 2, 'only the 2 Work tasks shown');
    assert(work.tasks.every(t => t.project === 'Work'), 'all tasks from Work project');
    assert(work.counts.total === 2, 'counts reflect the filtered set');
    assert(work.tasks[0].content === 'Reply to Sarah re: API contract', 'higher priority work task first');

    console.log('\nOrdering (personal set):');
    assert(personal.tasks[0].isOverdue && personal.tasks[1].isOverdue, 'overdue tasks sort first');
    assert(personal.tasks[0].content === 'Pay water bill', 'higher-priority overdue task first');

    console.log('\nClock-time order (spec 86):');
    {
        const projects = [{ id: 'p1', name: 'Inbox' }];
        const mk = (content, date, priority = 1) => ({ content, project_id: 'p1', priority, due: { date } });
        const order = (tasks) => service.parseTasks({ tasks, projects }, '2026-09-12', PERSONAL_TIME)
            .tasks.map(t => t.content);

        assert(
            order([
                mk('1pm', '2026-09-12T13:00:00'), mk('10am', '2026-09-12T10:00:00'),
                mk('9am', '2026-09-12T09:00:00'), mk('dateonly', '2026-09-12')
            ]).join(',') === '9am,10am,1pm,dateonly',
            '13:00, 10:00, 09:00, date only -> 09:00, 10:00, 13:00, date only'
        );
        assert(
            order([
                mk('noon', '2026-09-12T12:00:00'), mk('half past midnight', '2026-09-12T00:30:00'),
                mk('11:59', '2026-09-12T11:59:00')
            ]).join(',') === 'half past midnight,11:59,noon',
            '12:00, 00:30, 11:59 -> 00:30, 11:59, 12:00 (AM/PM text order would differ)'
        );
        assert(
            order([
                mk('p2 early', '2026-09-12T08:00:00', 3), mk('p1 late', '2026-09-12T17:00:00', 4)
            ]).join(',') === 'p1 late,p2 early',
            'priority still beats time'
        );
        assert(
            order([
                mk('overdue late', '2026-09-10T23:00:00'), mk('today early', '2026-09-12T06:00:00')
            ]).join(',') === 'overdue late,today early',
            'overdue still beats time'
        );

        const many = Array.from({ length: 12 }, (_, i) => mk(`t${i}`, `2026-09-12T${String(10 + i % 10).padStart(2, '0')}:00:00`));
        many.push(mk('earliest', '2026-09-12T06:15:00'));
        const cappedByTime = service.parseTasks({ tasks: many, projects }, '2026-09-12', PERSONAL_TIME);
        assert(cappedByTime.tasks.length === 12 && cappedByTime.counts.total === 13, '13 tasks -> 12 returned');
        assert(cappedByTime.tasks[0].content === 'earliest', 'the earliest task, listed last, is in the 12 (and first)');

        const keys = Object.keys(service.parseTasks({ tasks: [mk('x', '2026-09-12T09:00:00')], projects }, '2026-09-12', PERSONAL_TIME).tasks[0]).sort();
        assert(keys.join(',') === 'content,isOverdue,priority,project,time', 'returned task keys unchanged (no sort key leaks)');
    }

    console.log('\nFixed-zone due times (spec 87):');
    {
        const projects = [{ id: 'p1', name: 'Inbox' }];
        const mk = (content, date, priority = 1) => ({ content, project_id: 'p1', priority, due: { date } });
        const one = (date) => service.parseTasks({ tasks: [mk('x', date)], projects }, '2026-12-27', PERSONAL_TIME).tasks[0];

        let t = one('2026-12-28T02:00:00Z');
        assert(t.time === '8:00 PM' && t.isOverdue === false, 'Z value 02:00 UTC on the 28th -> 8:00 PM, not overdue');
        t = one('2026-12-27T04:00:00.000000Z');
        assert(t.time === '10:00 PM' && t.isOverdue === true, 'Z value 04:00 UTC on the 27th -> 10:00 PM on the 26th, overdue');
        assert(one('2026-07-01T14:00:00Z').time === '9:00 AM', 'summer time: 14:00 UTC -> 9:00 AM CDT');
        t = one('2026-12-27T20:00:00');
        assert(t.time === '8:00 PM' && t.isOverdue === false, 'floating time is unchanged');
        t = one('2026-12-27');
        assert(t.time === null && t.isOverdue === false, 'date-only has no time');
        let junk;
        try { junk = one('garbageTgarbageZ'); } catch (e) { junk = null; }
        assert(junk && junk.time === null && junk.isOverdue === false, 'garbageTgarbageZ -> no time, not overdue, no throw');

        assert(one('2026-12-28T01:00:00+01:00').time === '6:00 PM', '+01:00 offset converts to Chicago (18:00 on the 27th)');
        assert(one('2026-12-28T01:00:00+01:00').isOverdue === false, '+01:00 value lands on the 27th, not overdue');
        assert(one('2026-12-27T20:00:00-06:00').time === '8:00 PM', '-06:00 offset equal to Chicago winter time is unchanged');
        assert(one('2026-12-27T20:00:00-05:00').time === '7:00 PM', '-05:00 offset converts to Chicago winter time');
        assert(one('2026-12-27T00:00:00Z').time === '6:00 PM', 'midnight UTC -> 6:00 PM previous day');
        assert(one('2026-12-27T06:00:00Z').time === '12:00 AM', 'midnight Chicago shows 12:00 AM, not 24:00');
        assert(one('2026-12-27T06:00:00Z').isOverdue === false, 'midnight Chicago on the 27th is today');
        assert(one('2026-12-27T05:59:00Z').isOverdue === true, 'one minute before midnight Chicago is the 26th, overdue');
        assert(one('2026-03-08T07:59:00Z').time === '1:59 AM' && one('2026-03-08T08:00:00Z').time === '3:00 AM', 'across the spring-forward gap');

        for (const bad of ['2026-13-45T10:00:00Z', '2026-12-27T25:00:00Z', '2026-02-30T10:00:00Z', '2026-12-27T10:00:00+99:00',
                           'TZ', '2026-12-27T:Z', '2026-12-27T10:00:00+05:77']) {
            let r;
            try { r = one(bad); } catch (e) { r = null; }
            assert(r && r.time === null && r.isOverdue === false, `unparseable zone value ${JSON.stringify(bad)} -> no time, not overdue`);
        }

        // sort key and day use the converted value
        const ordered = service.parseTasks({
            tasks: [mk('late', '2026-12-28T03:00:00Z'), mk('early', '2026-12-28T01:00:00Z'), mk('floating mid', '2026-12-27T18:30:00')],
            projects
        }, '2026-12-27', PERSONAL_TIME).tasks.map(x => x.content).join(',');
        assert(ordered === 'floating mid,early,late',
            'sort uses the Chicago clock of Z values (18:30 floating, 19:00, 21:00)');

        assert(service.formatDueTime('2026-12-28T02:00:00Z') === '8:00 PM', 'formatDueTime converts a Z value');
        assert(service.formatDueTime('garbageTgarbageZ') === null, 'formatDueTime of a bad zone value -> null');
    }

    console.log('\nParsing:');
    assert(personal.tasks[0].priority === 1, 'API priority 4 maps to display P1');
    const timed = personal.tasks.find(t => t.content === 'Dec LTCG true-up prep');
    assert(timed && timed.time === '10:00 AM', 'naive local due datetime formats as clock time');
    assert(personal.tasks[0].project === 'Finance', 'project id resolves to name');

    console.log('\nMAX_TASKS cap:');
    const manyTasks = Array.from({ length: 20 }, (_, i) => ({
        content: `Task ${i}`, project_id: 'p1', priority: 1, due: { date: '2026-09-10' }
    }));
    const capped = service.parseTasks({ tasks: manyTasks, projects: [{ id: 'p1', name: 'Inbox' }] }, '2026-09-10', PERSONAL_TIME);
    assert(capped.tasks.length === 12, 'tasks capped at 12');
    assert(capped.counts.total === 20, 'counts.total reports uncapped size');

    console.log('\nUnconfigured:');
    const noToken = new TodoistService({ apiToken: null, cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'todoist-test-')) });
    noToken.apiToken = null; // `apiToken: null` falls back to config (the shell's TODOIST_API_TOKEN); force it off
    const fallback = await noToken.getTodoistData();
    assertUnavailable(fallback, 'missing token and no cache');
    assert(fallback.source !== 'fixture', 'missing token never serves the sample tasks');

    console.log('\nuseFixtures still serves the fixture (spec 100):');
    {
        const fx = await new TodoistService({ useFixtures: true }).getTodoistData();
        assert(fx.source === 'fixture' && fx.tasks.length > 0, 'useFixtures: true -> source fixture, sample tasks');
        assert(!fx.tasks.some(t => t.content === 'Tasks unavailable'), 'fixture has no unavailable placeholder');
    }

    console.log('\nformatDueTime:');
    assert(service.formatDueTime('2026-09-14T') === null, 'empty time part -> null');
    assert(service.formatDueTime('2026-09-14T9') === null, 'one-digit time part -> null');
    assert(service.formatDueTime('2026-09-14T22:30:00') === '10:30 PM', 'valid datetime formats');
    assert(service.formatDueTime('2026-09-14T00:05:00') === '12:05 AM', 'midnight formats as 12:05 AM');
    assert(service.formatDueTime('2026-09-14') === null, 'date-only -> null');
    assert(service.formatDueTime(null) === null, 'null -> null');
    assert(service.formatDueTime(undefined) === null, 'undefined -> null');

    console.log('\nparseTasks skips junk entries:');
    const junk = service.parseTasks(
        { tasks: [null, { content: 'a' }, 'str', 7, undefined], projects: [null, 'x', { name: 'no id' }, { id: 'p1', name: 'Inbox' }] },
        '2026-09-10', PERSONAL_TIME
    );
    assert(junk.tasks.length === 1 && junk.tasks[0].content === 'a', 'null/non-object tasks skipped, one task kept');
    const noId = service.parseTasks(
        { tasks: [{ content: 'b', project_id: undefined }], projects: [{ name: 'Orphan' }] },
        '2026-09-10', PERSONAL_TIME
    );
    assert(noId.tasks[0].project === null, 'project without id is not used for lookups');
    const nulls = service.parseTasks({ tasks: [null, { content: 'a' }], projects: [null] }, '2026-09-10', PERSONAL_TIME);
    assert(nulls.tasks.length === 1, 'spec case: [null, {content}] with projects [null] -> one task');

    console.log('\nparseTasks tolerates a non-string due.date:');
    const badDues = [
        ['number', { date: 20261201 }],
        ['object', { date: { x: 1 } }],
        ['null due', null],
        ['empty due', {}]
    ];
    for (const [label, due] of badDues) {
        let parsed = null;
        let threw = false;
        try {
            parsed = service.parseTasks(
                { tasks: [{ content: 'bad', project_id: 'p1', priority: 1, due }, { content: 'ok', project_id: 'p1', priority: 1, due: { date: '2026-09-10' } }],
                    projects: [{ id: 'p1', name: 'Inbox' }] },
                '2026-09-12', PERSONAL_TIME
            );
        } catch (e) {
            threw = true;
        }
        assert(!threw, `${label}: does not throw`);
        const bad = parsed && parsed.tasks.find(t => t.content === 'bad');
        const ok = parsed && parsed.tasks.find(t => t.content === 'ok');
        assert(parsed && parsed.tasks.length === 2 && ok, `${label}: both tasks present`);
        assert(bad && bad.time === null && bad.isOverdue === false, `${label}: bad task has time null, not overdue`);
        assert(ok && ok.isOverdue === true, `${label}: normal task still parsed (overdue)`);
    }

    console.log('\nfetchTasksAndProjects rejects bad 200 bodies:');
    const odd = new TodoistService({ apiToken: 'test-token', cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'todoist-test-')) });
    odd.httpGetJson = async () => ({ results: [{ id: '1' }] });
    const goodResult = await odd.fetchTasksAndProjects();
    assert(goodResult.tasks.length === 1 && goodResult.projects.length === 1, 'array results pass through');
    odd.httpGetJson = async () => ({ results: [] });
    const emptyResult = await odd.fetchTasksAndProjects();
    assert(emptyResult.tasks.length === 0 && emptyResult.projects.length === 0, 'real empty answer (results: []) is valid, no throw');

    const rejects = async (svc, expectedText) => {
        try {
            await svc.fetchTasksAndProjects();
            return false;
        } catch (error) {
            return error.message.includes(expectedText);
        }
    };
    const BAD_BODIES = [
        ['{ error }', { error: 'x' }],
        ['{}', {}],
        ['null', null],
        ['[]', []],
        ['a string', 'oops'],
        ['results not an array', { results: { error: 'nope' } }]
    ];
    for (const [label, body] of BAD_BODIES) {
        odd.httpGetJson = async (urlPath) => (urlPath.startsWith('/tasks/filter') ? body : { results: [] });
        assert(await rejects(odd, 'Todoist /tasks/filter returned no results array'), `tasks body ${label} -> rejects naming /tasks/filter`);
        odd.httpGetJson = async (urlPath) => (urlPath.startsWith('/projects') ? body : { results: [] });
        assert(await rejects(odd, 'Todoist /projects returned no results array'), `projects body ${label} -> rejects naming /projects`);
    }

    console.log('\nBad 200 body falls back via getTodoistData:');
    {
        const mk = () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todoist-test-'));
            return { svc: new TodoistService({ apiToken: 'test-token', cacheDir: dir }), file: path.join(dir, 'todoist_cache.json') };
        };
        const GOOD_RAW = {
            tasks: [{ content: 'good-home', project_id: 'h', priority: 1, due: { date: '2026-09-10' } },
                    { content: 'good-work', project_id: 'w', priority: 1, due: { date: '2026-09-10' } }],
            projects: [{ id: 'h', name: 'Home' }, { id: 'w', name: 'Work' }]
        };
        const warn = console.warn;
        console.warn = () => {};
        try {
            // Both endpoints answer { results: [] }: valid "nothing due", cached
            let t = mk();
            t.svc.httpGetJson = async () => ({ results: [] });
            let r = await t.svc.getTodoistData();
            assert(r.source === 'api' && r.tasks.length === 0, 'results: [] -> source api, zero tasks');
            assert(fs.existsSync(t.file) && JSON.stringify(JSON.parse(fs.readFileSync(t.file, 'utf8'))) === JSON.stringify({ tasks: [], projects: [] }), 'empty answer written to cache');

            // Bad 200 body, older good cache: expired-cache, file unchanged
            t = mk();
            fs.writeFileSync(t.file, JSON.stringify(GOOD_RAW));
            const old = new Date(Date.now() - 24 * 3600 * 1000);
            fs.utimesSync(t.file, old, old);
            const before = fs.readFileSync(t.file, 'utf8');
            t.svc.httpGetJson = async () => ({ error: 'x' });
            r = await t.svc.getTodoistData();
            assert(r.source === 'expired-cache' && r.tasks.length === 1 && /^good-/.test(r.tasks[0].content), 'bad 200 body -> expired cache with the good data');
            assert(fs.readFileSync(t.file, 'utf8') === before, 'good cache file content unchanged');

            // Bad 200 body, no cache: unavailable, nothing written
            t = mk();
            t.svc.httpGetJson = async () => ({ error: 'x' });
            r = await t.svc.getTodoistData();
            assertUnavailable(r, 'bad 200 body, no cache');
            assert(!fs.existsSync(t.file), 'no cache file written');

            // Failed fetch, no cache: unavailable, nothing written
            t = mk();
            t.svc.httpGetJson = async () => { throw new Error('down'); };
            r = await t.svc.getTodoistData();
            assertUnavailable(r, 'failed fetch, no cache');
            assert(!fs.existsSync(t.file), 'no cache file written after a failed fetch');

            // Failed fetch, good fresh cache: the cache, not the placeholder
            t = mk();
            fs.writeFileSync(t.file, JSON.stringify(GOOD_RAW));
            t.svc.httpGetJson = async () => { throw new Error('down'); };
            r = await t.svc.getTodoistData();
            assert(r.source === 'cache' && r.tasks.length === 1 && /^good-/.test(r.tasks[0].content), 'good fresh cache still served');

            // Failed fetch, good old cache: the expired cache
            t = mk();
            fs.writeFileSync(t.file, JSON.stringify(GOOD_RAW));
            fs.utimesSync(t.file, old, old);
            t.svc.httpGetJson = async () => { throw new Error('down'); };
            r = await t.svc.getTodoistData();
            assert(r.source === 'expired-cache' && r.tasks.length === 1 && /^good-/.test(r.tasks[0].content), 'failed fetch with a good old cache still serves it');

            // A good reply with nothing due: a real empty list, numeric counts
            t = mk();
            t.svc.httpGetJson = async () => ({ results: [] });
            r = await t.svc.getTodoistData();
            assert(r.source === 'api' && Array.isArray(r.tasks) && r.tasks.length === 0, 'nothing due -> tasks: []');
            assert(r.counts.overdue === 0 && r.counts.today === 0 && r.counts.total === 0, 'nothing due -> numeric counts, not "?"');
            assert(r.context === 'work' || r.context === 'personal', 'nothing due -> real context, not unavailable');
        } finally {
            console.warn = warn;
        }
    }

    console.log('\nBad payloads must not poison the cache:');
    // Distinctive tasks in both a Work and a non-Work project, so the visible
    // one is known whatever the clock says (getTodoistData has no `now`).
    const GOOD = {
        tasks: [
            { content: 'good-home', project_id: 'h', priority: 1, due: { date: '2026-09-10' } },
            { content: 'good-work', project_id: 'w', priority: 1, due: { date: '2026-09-10' } }
        ],
        projects: [{ id: 'h', name: 'Home' }, { id: 'w', name: 'Work' }]
    };
    const BAD = { tasks: {}, projects: [] };
    const isGood = (r) => r.tasks.length === 1 && /^good-/.test(r.tasks[0].content);
    const makeSvc = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todoist-test-'));
        const svc = new TodoistService({ apiToken: 'test-token', cacheDir: dir });
        return { svc, dir, file: path.join(dir, 'todoist_cache.json') };
    };
    const origWarn = console.warn;
    console.warn = () => {};
    try {
        // 1. Bad API shape, no cache
        let t = makeSvc();
        t.svc.fetchTasksAndProjects = async () => BAD;
        let r = await t.svc.getTodoistData();
        assertUnavailable(r, 'bad API shape, no cache');
        assert(!fs.existsSync(t.file), 'bad payload not written to cache');

        // 2. Good (expired) cache, bad API shape
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(GOOD));
        const old = new Date(Date.now() - 24 * 3600 * 1000);
        fs.utimesSync(t.file, old, old);
        t.svc.fetchTasksAndProjects = async () => BAD;
        r = await t.svc.getTodoistData();
        assert(r.source === 'expired-cache' && isGood(r), 'bad API shape -> expired cache with good data');
        assert(JSON.stringify(JSON.parse(fs.readFileSync(t.file, 'utf8'))) === JSON.stringify(GOOD), 'good cache left intact');

        // 3. Fresh bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        t.svc.fetchTasksAndProjects = async () => { throw new Error('down'); };
        r = await t.svc.getTodoistData();
        assertUnavailable(r, 'fresh bad cache + API down (no throw)');

        // 4. Expired bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        fs.utimesSync(t.file, old, old);
        t.svc.fetchTasksAndProjects = async () => { throw new Error('down'); };
        r = await t.svc.getTodoistData();
        assertUnavailable(r, 'expired bad cache + API down (no throw)');

        // 5. Fresh bad cache, API good: bad cache is skipped, API used and cache repaired
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        t.svc.fetchTasksAndProjects = async () => GOOD;
        r = await t.svc.getTodoistData();
        assert(r.source === 'api' && isGood(r), 'fresh bad cache is skipped, API result used');
        assert(JSON.stringify(JSON.parse(fs.readFileSync(t.file, 'utf8'))) === JSON.stringify(GOOD), 'good API payload replaces bad cache');

        // 6. Valid flows unchanged
        t = makeSvc();
        t.svc.fetchTasksAndProjects = async () => GOOD;
        r = await t.svc.getTodoistData();
        assert(r.source === 'api' && isGood(r), 'good API payload -> source api');
        assert(fs.existsSync(t.file), 'good API payload cached');
        t.svc.fetchTasksAndProjects = async () => { throw new Error('should not be called'); };
        r = await t.svc.getTodoistData();
        assert(r.source === 'cache' && isGood(r), 'fresh good cache -> source cache');
    } finally {
        console.warn = origWarn;
    }

    console.log('\nPagination (next_cursor):');
    {
        const mk = () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todoist-test-'));
            return { svc: new TodoistService({ apiToken: 'test-token', cacheDir: dir }), file: path.join(dir, 'todoist_cache.json') };
        };
        // Serve pages by cursor; `pages[endpoint]` is an array of { results, next_cursor }
        // and the cursor value for page i+1 is whatever page i's next_cursor says.
        const stubPages = (svc, pagesFor) => {
            const calls = [];
            const seen = { tasks: 0, projects: 0 };
            svc.httpGetJson = async (urlPath) => {
                calls.push(urlPath);
                const endpoint = urlPath.startsWith('/tasks/filter') ? 'tasks' : 'projects';
                return pagesFor(endpoint)(seen[endpoint]++, urlPath);
            };
            return calls;
        };
        const callsFor = (calls, prefix) => calls.filter(c => c.startsWith(prefix));
        const warns = [];
        const origWarnP = console.warn;
        console.warn = (msg) => { warns.push(String(msg)); };
        try {
            // One page, next_cursor null: a single call per endpoint, no cursor param
            let t = mk();
            let calls = stubPages(t.svc, () => () => ({ results: [{ id: '1' }], next_cursor: null }));
            let raw = await t.svc.fetchTasksAndProjects();
            assert(calls.length === 2, 'single page: one call per endpoint');
            assert(calls.every(c => !c.includes('cursor=')), 'single page: no cursor param sent');
            assert(raw.tasks.length === 1 && raw.projects.length === 1, 'single page: results unchanged');
            assert(callsFor(calls, '/tasks/filter')[0].endsWith('&limit=100') && callsFor(calls, '/projects')[0] === '/projects?limit=200', 'limits kept at 100 / 200');

            // Three pages on tasks (cursors need encoding); projects one page
            t = mk();
            const taskPages = [
                { results: [{ id: 't1' }, { id: 't2' }], next_cursor: 'a' },
                { results: [{ id: 't3' }], next_cursor: 'b encoded/+' },
                { results: [{ id: 't4' }], next_cursor: null }
            ];
            calls = stubPages(t.svc, (endpoint) => (i) =>
                endpoint === 'tasks' ? taskPages[i] : { results: [{ id: 'p1' }], next_cursor: null });
            raw = await t.svc.fetchTasksAndProjects();
            const tc = callsFor(calls, '/tasks/filter');
            assert(tc.length === 3, 'three pages: three task calls');
            assert(!tc[0].includes('cursor='), 'three pages: first path has no cursor');
            assert(typeof tc[1] === 'string' && tc[1].endsWith('&cursor=a'), 'three pages: second path ends &cursor=a');
            assert(typeof tc[2] === 'string' && tc[2].endsWith('&cursor=b%20encoded%2F%2B'),'three pages: third path has the cursor URL-encoded');
            assert(raw.tasks.map(x => x.id).join(',') === 't1,t2,t3,t4', 'three pages: results joined in order');
            assert(callsFor(calls, '/projects').length === 1 && raw.projects.length === 1, 'three pages: projects still one call');

            // Cursors on projects too
            t = mk();
            calls = stubPages(t.svc, (endpoint) => (i) =>
                endpoint === 'projects'
                    ? { results: [{ id: `p${i}` }], next_cursor: i === 0 ? 'x' : null }
                    : { results: [], next_cursor: null });
            raw = await t.svc.fetchTasksAndProjects();
            assert(callsFor(calls, '/projects').length === 2 && callsFor(calls, '/projects')[1] === '/projects?limit=200&cursor=x', 'projects follow the cursor too');
            assert(raw.projects.map(x => x.id).join(',') === 'p0,p1', 'projects pages joined');

            // Empty-string / non-string cursor ends paging
            t = mk();
            calls = stubPages(t.svc, () => () => ({ results: [{ id: '1' }], next_cursor: '' }));
            await t.svc.fetchTasksAndProjects();
            assert(calls.length === 2, 'empty-string cursor stops paging');
            t = mk();
            calls = stubPages(t.svc, () => () => ({ results: [{ id: '1' }], next_cursor: 42 }));
            await t.svc.fetchTasksAndProjects();
            assert(calls.length === 2, 'non-string cursor stops paging');

            // Endless cursors: capped at 5 pages, one warning
            t = mk();
            warns.length = 0;
            calls = stubPages(t.svc, (endpoint) => (i) =>
                endpoint === 'tasks'
                    ? { results: [{ id: `t${i}` }], next_cursor: `c${i}` }
                    : { results: [{ id: 'p' }], next_cursor: null });
            raw = await t.svc.fetchTasksAndProjects();
            assert(callsFor(calls, '/tasks/filter').length === 5, 'endless cursors: stops at 5 task pages');
            assert(raw.tasks.length === 5, 'endless cursors: 5 pages of results kept');
            assert(warns.length === 1 && warns[0].includes('/tasks/filter') && !/test-token|Bearer/.test(warns[0]), 'endless cursors: exactly one warning, naming /tasks/filter, no secret in it');

            // Exactly 5 pages, last one has no cursor: no warning
            t = mk();
            warns.length = 0;
            calls = stubPages(t.svc, (endpoint) => (i) =>
                endpoint === 'tasks'
                    ? { results: [{ id: `t${i}` }], next_cursor: i < 4 ? `c${i}` : null }
                    : { results: [], next_cursor: null });
            raw = await t.svc.fetchTasksAndProjects();
            assert(callsFor(calls, '/tasks/filter').length === 5 && raw.tasks.length === 5, 'exactly 5 pages: all read');
            assert(warns.length === 0, 'exactly 5 pages ending in null: no warning');

            // Page 2 is an error body: fetch throws, cache untouched
            t = mk();
            stubPages(t.svc, (endpoint) => (i) =>
                endpoint === 'tasks'
                    ? (i === 0 ? { results: [{ id: 't1' }], next_cursor: 'a' } : { error: 'x' })
                    : { results: [], next_cursor: null });
            let msg = 'no throw';
            try { await t.svc.fetchTasksAndProjects(); } catch (e) { msg = e.message; }
            assert(/Todoist \/tasks\/filter returned no results array/.test(msg), 'bad page 2 -> fetch throws');
            const GOOD_RAW = {
                tasks: [{ content: 'good-home', project_id: 'h', priority: 1, due: { date: '2026-09-10' } },
                        { content: 'good-work', project_id: 'w', priority: 1, due: { date: '2026-09-10' } }],
                projects: [{ id: 'h', name: 'Home' }, { id: 'w', name: 'Work' }]
            };
            fs.writeFileSync(t.file, JSON.stringify(GOOD_RAW));
            const old = new Date(Date.now() - 24 * 3600 * 1000);
            fs.utimesSync(t.file, old, old);
            const before = fs.readFileSync(t.file, 'utf8');
            const r = await t.svc.getTodoistData();
            assert(r.source === 'expired-cache' && r.tasks.length === 1 && /^good-/.test(r.tasks[0].content), 'bad page 2 -> old cache served');
            assert(fs.readFileSync(t.file, 'utf8') === before, 'bad page 2 -> cache file unchanged');

            // 150 tasks over two pages: counts reflect all of them
            t = mk();
            const mkTasks = (from, n) => Array.from({ length: n }, (_, i) =>
                ({ content: `task ${from + i}`, project_id: 'h', priority: 1, due: { date: '2026-09-10' } }));
            calls = stubPages(t.svc, (endpoint) => (i) =>
                endpoint === 'tasks'
                    ? (i === 0 ? { results: mkTasks(0, 100), next_cursor: 'n' } : { results: mkTasks(100, 50), next_cursor: null })
                    : { results: [{ id: 'h', name: 'Home' }], next_cursor: null });
            raw = await t.svc.fetchTasksAndProjects();
            const parsed = t.svc.parseTasks(raw, '2026-09-12', PERSONAL_TIME);
            assert(raw.tasks.length === 150, '150 tasks over two pages all fetched');
            assert(parsed.counts.total === 150 && parsed.counts.overdue === 150, 'counts reflect all 150 tasks');
        } finally {
            console.warn = origWarnP;
        }
    }

    console.log('\nShared cache chain (feed-cache.js):');
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todoist-test-'));
        const svc = new TodoistService({ apiToken: 'test-token', cacheDir: dir });
        const urls = [];
        svc.httpGetJson = async (urlPath) => {
            urls.push(urlPath);
            await new Promise(resolve => setTimeout(resolve, 20));
            return { results: [] };
        };
        const three = await Promise.all([svc.getTodoistData(), svc.getTodoistData(), svc.getTodoistData()]);
        assert(urls.length === 2, '3 calls at once with a cold cache make 2 API calls, not 6');
        assert(three.every(x => x.source === 'api'), 'all 3 calls get the live result');
        assert(new Set(three).size === 3, 'each call gets its own result object');
        assert(!fs.existsSync(`${path.join(dir, 'todoist_cache.json')}.tmp`), 'no temp file left behind');
    }

    console.log('\nPlain-text task names (Markdown marks removed):');
    {
        const plain = TodoistService.plainText;
        assert(typeof plain === 'function', 'TodoistService.plainText is exposed');
        const same = (s) => plain(s) === s;
        assert(plain('[Pay bill](https://example.com/a) **now**') === 'Pay bill now', 'link and bold');
        assert(plain('[a](u) and [b](u)') === 'a and b', 'two links');
        assert(plain('~~old~~ task') === 'old task', 'strikethrough');
        assert(plain('run `make test` now') === 'run make test now', 'code');
        assert(plain('[**a**](u)') === 'a', 'bold inside a link text');
        assert(plain('**[a](u)**') === 'a', 'link inside bold');
        assert(plain('[a](u) $1 $& done') === 'a $1 $& done', 'dollar signs stay literal');
        assert(same('fix my_file_name, 2 * 3'), 'single * and _ untouched');
        assert(same('[draft] (later)'), 'brackets with a gap untouched');
        assert(same('****'), '**** untouched');
        assert(same('[](u)'), 'blank result keeps the original');
        assert(same('** **'), 'bold marks around only a space keep the original');
        assert(same('2 ** 3 ** 4'), 'spaced ** pair is not bold');
        assert(same(''), 'empty string unchanged');
        assert(plain(null) === null && plain(undefined) === undefined && plain(5) === 5, 'non-strings pass through');
        const obj = {};
        assert(plain(obj) === obj, 'object passes through');

        const hostile = {
            '100,000 [': '['.repeat(100000),
            '[a]( x25000': '[a](' .repeat(25000),
            '[a](u x25000': '[a](u '.repeat(25000),
            '** x50000': '**'.repeat(50000),
            '**a x30000': '**a '.repeat(30000),
            '**a* x30000': '**a*'.repeat(30000),
            '~~a x30000': '~~a '.repeat(30000),
            '`a x50000': '`a'.repeat(50000),
            '[a] ( x25000': '[a] ('.repeat(25000)
        };
        for (const [name, input] of Object.entries(hostile)) {
            const t0 = Date.now();
            const out = plain(input);
            const ms = Date.now() - t0;
            assert(typeof out === 'string' && ms < 1000, `hostile input ${name} returns within 1 s (${ms} ms)`);
        }

        const parsed = service.parseTasks({
            tasks: [
                { content: '[Pay bill](https://example.com/a) **now**', project_id: 'p1', priority: 1 },
                { content: 42, project_id: 'p1', priority: 1 },
                { content: '', project_id: 'p1', priority: 1 }
            ],
            projects: [{ id: 'p1', name: 'Home' }]
        }, '2026-09-12', PERSONAL_TIME);
        assert(parsed.tasks[0].content === 'Pay bill now', 'parseTasks applies it to content');
        assert(parsed.tasks[1].content === 42, 'parseTasks leaves non-string content');
        assert(parsed.tasks[2].content === '', 'parseTasks leaves empty content');
    }

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests().catch((error) => {
    console.error(`Test run crashed: ${error.message}`);
    process.exit(1);
});
