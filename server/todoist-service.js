#!/usr/bin/env node

const { httpGetJson } = require('./http-get');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { feedCacheFor, loadFeed } = require('./feed-cache');
const { reporterFor } = require('./feed-health');
const { localDateIso } = require('./local-date');

/**
 * Todoist Service Module — today + overdue tasks for the dashboard.
 *
 * Same cache + fallback chain as transit-service.js (live -> cache ->
 * expired cache), but the last step is a "Tasks unavailable" placeholder,
 * never sample tasks. An unset TODOIST_API_TOKEN skips the live attempt
 * entirely, so "unconfigured" and "down" both land there (source
 * 'unavailable') unless a cache can be used. The fixture is served only
 * with `useFixtures` (mock previews).
 */

const TODOIST_API_BASE = 'https://api.todoist.com/api/v1';
const MAX_TASKS = 12;
const MAX_PAGES = 5;         // pages followed per endpoint via next_cursor
const WORK_PROJECT = 'Work';
const WORK_START_HOUR = 9;   // Mon-Fri 9:00-17:00 Central shows only #Work
const WORK_END_HOUR = 17;

// A due value with a time and a trailing "Z" or "+hh:mm"/"-hh:mm" has a fixed zone.
const ZONE_SUFFIX = /(Z|[+-]\d{2}:\d{2})$/;
const ZONED_DUE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

const zoneFormatters = new Map();
function zoneFormatter(timeZone) {
    if (!zoneFormatters.has(timeZone)) {
        zoneFormatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
            timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit'
        }));
    }
    return zoneFormatters.get(timeZone);
}

// Todoist task text is Markdown; the wall shows plain text. Every pattern is
// linear on long input: no nested repeats, and each scan stops at the next
// delimiter it cannot contain (brackets/parens/whitespace in a link, the
// mark character in a span), so a start position never rescans far.
const MD_LINK = /\[([^[\]]*)\]\(([^()\s]*)\)/g;       // [text](address) -> text
const MD_BOLD = /\*\*(?!\s)([^*]+?)(?<!\s)\*\*/g;     // **text** -> text
const MD_STRIKE = /~~(?!\s)([^~]+?)(?<!\s)~~/g;       // ~~text~~ -> text
const MD_CODE = /`([^`]+)`/g;                         // `text` -> text

/**
 * Task text without its Markdown marks. Single `*` and `_` are left alone
 * (file names, "2 * 3"), as is an address that holds parentheses. A non-string
 * is returned as it is; a result that is blank returns the original text.
 */
function plainText(text) {
    if (typeof text !== 'string') return text;
    const out = text
        .replace(MD_LINK, '$1')
        .replace(MD_BOLD, '$1')
        .replace(MD_STRIKE, '$1')
        .replace(MD_CODE, '$1');
    return out.trim() === '' ? text : out;
}

/**
 * The reply when there is no token, or the fetch failed and no cache can be
 * used: one task that says so, never sample tasks. Shaped so the BYOS Todoist
 * recipes, unmodified, print "Tasks unavailable" instead of "All clear.":
 * every size prints `content` (kept to 20 characters, the quadrant cut);
 * `overdue` and `total` stay numbers because the recipes compare them;
 * `today` is only printed, so "?" is safe.
 */
function unavailableData() {
    return {
        context: 'unavailable',
        tasks: [{ content: 'Tasks unavailable', project: null, priority: 4, time: null, isOverdue: false }],
        counts: { overdue: 0, today: '?', total: 0 }
    };
}

class TodoistService {
    constructor(options = {}) {
        this.apiToken = options.apiToken || config.TODOIST_API_TOKEN;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.fixturesDir = options.fixturesDir || path.join(__dirname, 'fixtures', 'todoist');
        this.cacheTimeout = options.cacheTimeout || config.TODOIST_CACHE_TTL_MS;
        this.requestTimeout = options.requestTimeout || 15000;
        this.useFixtures = options.useFixtures || false;
        this.health = options.health || null; // FeedHealth (feed-health.js); none = report nothing

        // The cache folder is created on first write (FeedCache.write), not here,
        // so constructing a service touches nothing on disk.
    }

    getCacheFilePath() {
        return path.join(this.cacheDir, 'todoist_cache.json');
    }

    /** The shared cache + fallback chain's cache object; rebuilt if the path or TTL changed. */
    feedCache() {
        this.feed = feedCacheFor(this.feed, { label: 'Todoist', file: this.getCacheFilePath(), ttlMs: this.cacheTimeout });
        return this.feed;
    }

    isCacheValid() {
        return this.feedCache().isFresh();
    }

    loadCachedData() {
        return this.feedCache().read();
    }

    saveCachedData(data) {
        return this.feedCache().write(data);
    }

    loadFixture() {
        const raw = fs.readFileSync(path.join(this.fixturesDir, 'tasks.json'), 'utf8');
        return JSON.parse(raw);
    }

    httpGetJson(urlPath) {
        return httpGetJson(`${TODOIST_API_BASE}${urlPath}`, {
            label: 'Todoist API',
            idleTimeoutMs: this.requestTimeout,
            headers: { Authorization: `Bearer ${this.apiToken}` }
        });
    }

    async fetchTasksAndProjects() {
        if (!this.apiToken) return null;
        // Unified v1 API (REST v2 started returning 410 Gone in 2026).
        // Both endpoints wrap payloads in { results, next_cursor }.
        const query = encodeURIComponent('overdue | today');
        // Each endpoint follows next_cursor, up to MAX_PAGES pages (so at most
        // 500 tasks / 1000 projects are counted). The two endpoints run in parallel.
        const [tasks, projects] = await Promise.all([
            this.fetchAllPages(`/tasks/filter?query=${query}&limit=100`, '/tasks/filter'),
            this.fetchAllPages('/projects?limit=200', '/projects')
        ]);
        return { tasks, projects };
    }

    /**
     * GET basePath and every following page (next_cursor), concatenating the
     * `results` arrays. basePath already carries `?`, so the cursor is `&cursor=`.
     * A bad page (no results array) throws via requireResults: a 200 without a
     * results array is a failed fetch, not "nothing due", so the whole fetch
     * falls back to the cache and a half list is never cached. A real empty
     * answer ({ results: [] }) is still valid.
     * Hitting MAX_PAGES with a cursor still present keeps what was read and
     * warns (once per endpoint per fetch).
     */
    async fetchAllPages(basePath, endpoint) {
        const results = [];
        let urlPath = basePath;
        for (let page = 1; page <= MAX_PAGES; page++) {
            const body = await this.httpGetJson(urlPath);
            results.push(...this.requireResults(body, endpoint));
            const cursor = body.next_cursor;
            if (typeof cursor !== 'string' || cursor === '') return results;
            urlPath = `${basePath}&cursor=${encodeURIComponent(cursor)}`;
        }
        console.warn(`Todoist ${endpoint} has more than ${MAX_PAGES} pages; keeping the first ${MAX_PAGES}`);
        return results;
    }

    requireResults(body, endpoint) {
        if (!body || typeof body !== 'object' || !Array.isArray(body.results)) {
            throw new Error(`Todoist ${endpoint} returned no results array`);
        }
        return body.results;
    }

    /**
     * v1 puts any due time in `due.date`, in one of three forms:
     *   - "2026-09-14"                full-day, no time
     *   - "2026-09-14T22:30:00"       floating: naive local time, shown as written
     *   - "2026-09-14T22:30:00Z"      fixed time zone: stored in UTC (also
     *     "...000000Z" and "+hh:mm"/"-hh:mm" offsets); converted to
     *     config.TIMEZONE for the day, the clock time and the sort key.
     * Floating and full-day values are read straight off the string; only a
     * zoned value goes through Intl. A zoned value that does not parse has no
     * day and no time.
     */
    formatDueTime(dueDate) {
        const timePart = this.dueClock(dueDate);
        if (timePart === null) return null;
        const [h, m] = timePart.split(':').map(Number);
        const suffix = h >= 12 ? 'PM' : 'AM';
        const hour12 = h % 12 === 0 ? 12 : h % 12;
        return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`;
    }

    /**
     * The local day ("2026-09-14") and 24-hour clock ("09:00") of a due value;
     * clock is null for a full-day task. null when there is no usable date
     * (not a non-empty string, or a zoned value that does not parse).
     */
    dueLocal(dueDate) {
        if (typeof dueDate !== 'string' || !dueDate) return null;
        if (!ZONE_SUFFIX.test(dueDate) || !dueDate.includes('T')) {
            // full-day or floating: exactly the text, as before
            const clock = dueDate.includes('T') ? dueDate.slice(11, 16) : null;
            return { day: dueDate.slice(0, 10), clock: clock !== null && /^\d{2}:\d{2}/.test(clock) ? clock : null };
        }
        const m = ZONED_DUE.exec(dueDate);
        if (!m) return null;
        const [, y, mo, d, h, mi, s, off] = m;
        const [Y, MO, D, H, MI, S] = [y, mo, d, h, mi, s || '0'].map(Number);
        const utc = new Date(Date.UTC(Y, MO - 1, D, H, MI, S));
        if (utc.getUTCFullYear() !== Y || utc.getUTCMonth() !== MO - 1 || utc.getUTCDate() !== D ||
            H > 23 || MI > 59 || S > 59) return null;
        let offsetMin = 0;
        if (off !== 'Z') {
            const oh = Number(off.slice(1, 3));
            const om = Number(off.slice(4, 6));
            if (oh > 23 || om > 59) return null;
            offsetMin = (off[0] === '-' ? -1 : 1) * (oh * 60 + om);
        }
        const instant = new Date(utc.getTime() - offsetMin * 60000);
        const p = {};
        for (const part of zoneFormatter(config.TIMEZONE).formatToParts(instant)) p[part.type] = part.value;
        return { day: `${p.year}-${p.month}-${p.day}`, clock: `${p.hour}:${p.minute}` };
    }

    /** The local day ("2026-09-14") of a due value, or null. Used for isOverdue. */
    dueDay(dueDate) {
        const local = this.dueLocal(dueDate);
        return local ? local.day : null;
    }

    /**
     * The 24-hour clock time ("09:00") of a due datetime, or null for a
     * date-only task. Same validity rule as formatDueTime; used as the sort
     * key, because the display text ("9:00 AM") does not sort by the clock.
     */
    dueClock(dueDate) {
        const local = this.dueLocal(dueDate);
        return local ? local.clock : null;
    }

    /**
     * Weekday 9-5 (config.TIMEZONE) is work context: the dashboard shows
     * only #Work tasks. Any other time it shows everything else — work
     * tasks are noise on the wall outside work hours, and vice versa.
     */
    isWorkHours(now = new Date()) {
        const parts = new Intl.DateTimeFormat('en-US', {
            weekday: 'short', hour: 'numeric', hour12: false, timeZone: config.TIMEZONE
        }).formatToParts(now);
        const weekday = parts.find(p => p.type === 'weekday').value;
        const hour = parseInt(parts.find(p => p.type === 'hour').value, 10) % 24;
        return !['Sat', 'Sun'].includes(weekday) && hour >= WORK_START_HOUR && hour < WORK_END_HOUR;
    }

    /**
     * Raw Todoist shape -> ours. Overdue first, then by priority (Todoist
     * p1 = API priority 4) and time. `todayIso`/`now` injectable for tests.
     */
    parseTasks(raw, todayIso, now) {
        const today = todayIso || localDateIso(now || new Date(), config.TIMEZONE);
        const workHours = this.isWorkHours(now);
        const projectNames = {};
        for (const p of (raw && raw.projects) || []) {
            if (p && typeof p === 'object' && p.id != null) projectNames[p.id] = p.name;
        }

        const tasks = ((raw && raw.tasks) || [])
            .filter(t => t && typeof t === 'object')
            .map(t => {
                // Only a non-empty string is a usable date; anything else (number,
                // object) is treated as "no due date" rather than rejecting the payload.
                const dueDate = this.dueDay(t.due && t.due.date);
                return {
                    task: {
                        content: plainText(t.content),
                        project: projectNames[t.project_id] || null,
                        priority: 5 - (t.priority || 1),   // API 4..1 -> display P1..P4
                        time: this.formatDueTime(t.due && t.due.date),
                        isOverdue: dueDate !== null && dueDate < today
                    },
                    clock: this.dueClock(t.due && t.due.date)   // sort key only, not returned
                };
            })
            .filter(e => workHours ? e.task.project === WORK_PROJECT : e.task.project !== WORK_PROJECT)
            .sort((a, b) =>
                Number(b.task.isOverdue) - Number(a.task.isOverdue) ||
                a.task.priority - b.task.priority ||
                // "HH:MM" strings sort as clock times; no time goes last
                (a.clock === b.clock ? 0 : a.clock === null ? 1 : b.clock === null ? -1 : (a.clock < b.clock ? -1 : 1))
            )
            .map(e => e.task);

        return {
            context: workHours ? 'work' : 'personal',
            tasks: tasks.slice(0, MAX_TASKS),
            counts: {
                overdue: tasks.filter(t => t.isOverdue).length,
                today: tasks.filter(t => !t.isOverdue).length,
                total: tasks.length
            }
        };
    }

    async getTodoistData() {
        if (this.useFixtures) {
            const fixture = this.loadFixture();
            return { ...this.parseTasks(fixture, fixture._todayIso), source: 'fixture', _timestamp: Date.now() };
        }

        const { value, source } = await loadFeed({
            cache: this.feedCache(),
            fetch: () => this.fetchTasksAndProjects(),
            parse: (raw) => this.parseTasks(raw),
            report: reporterFor(this.health, 'todoist')
        });
        if (value) return { ...value, source, _timestamp: Date.now() };

        return { ...unavailableData(), source: 'unavailable', _timestamp: Date.now() };
    }
}

TodoistService.plainText = plainText;

module.exports = TodoistService;
