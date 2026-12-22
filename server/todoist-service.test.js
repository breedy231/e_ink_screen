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
    const fallback = await noToken.getTodoistData();
    assert(fallback.source === 'fixture', 'missing token falls through to fixture');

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

            // Bad 200 body, no cache: fixture, nothing written
            t = mk();
            t.svc.httpGetJson = async () => ({ error: 'x' });
            r = await t.svc.getTodoistData();
            assert(r.source === 'fixture', 'bad 200 body, no cache -> fixture');
            assert(!fs.existsSync(t.file), 'no cache file written');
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
        assert(r.source === 'fixture', 'bad API shape, no cache -> fixture');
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
        assert(r.source === 'fixture', 'fresh bad cache + API down -> fixture, no throw');

        // 4. Expired bad cache, API rejects
        t = makeSvc();
        fs.writeFileSync(t.file, JSON.stringify(BAD));
        fs.utimesSync(t.file, old, old);
        t.svc.fetchTasksAndProjects = async () => { throw new Error('down'); };
        r = await t.svc.getTodoistData();
        assert(r.source === 'fixture', 'expired bad cache + API down -> fixture, no throw');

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

    console.log(`\n${testsPassed} passed, ${testsFailed} failed\n`);
    if (testsFailed > 0) process.exit(1);
}

runTests().catch((error) => {
    console.error(`Test run crashed: ${error.message}`);
    process.exit(1);
});
