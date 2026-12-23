#!/usr/bin/env node

const https = require('https');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { localDateIso } = require('./local-date');

/**
 * Todoist Service Module — today + overdue tasks for the dashboard.
 *
 * Same cache + fallback chain as transit-service.js (live -> cache ->
 * expired cache -> fixture). An unset TODOIST_API_TOKEN skips the live
 * attempt entirely, so "unconfigured" and "down" both land on the
 * fixture — matching how CTA behaved before its keys arrived.
 */

const TODOIST_API_BASE = 'https://api.todoist.com/api/v1';
const MAX_TASKS = 12;
const MAX_PAGES = 5;         // pages followed per endpoint via next_cursor
const WORK_PROJECT = 'Work';
const WORK_START_HOUR = 9;   // Mon-Fri 9:00-17:00 Central shows only #Work
const WORK_END_HOUR = 17;

class TodoistService {
    constructor(options = {}) {
        this.apiToken = options.apiToken || config.TODOIST_API_TOKEN;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.fixturesDir = options.fixturesDir || path.join(__dirname, 'fixtures', 'todoist');
        this.cacheTimeout = options.cacheTimeout || config.TODOIST_CACHE_TTL_MS;
        this.requestTimeout = options.requestTimeout || 15000;
        this.useFixtures = options.useFixtures || false;

        // The cache folder is created on first write (ensureCacheDir), not here,
        // so constructing a service touches nothing on disk.
    }

    /** Create the cache folder right before a write; constructors never do. */
    ensureCacheDir() {
        fs.mkdirSync(this.cacheDir, { recursive: true });
    }

    getCacheFilePath() {
        return path.join(this.cacheDir, 'todoist_cache.json');
    }

    isCacheValid() {
        try {
            const stat = fs.statSync(this.getCacheFilePath());
            return (Date.now() - stat.mtimeMs) < this.cacheTimeout;
        } catch (error) {
            return false;
        }
    }

    loadCachedData() {
        try {
            return JSON.parse(fs.readFileSync(this.getCacheFilePath(), 'utf8'));
        } catch (error) {
            return null;
        }
    }

    saveCachedData(data) {
        try {
            this.ensureCacheDir();
            fs.writeFileSync(this.getCacheFilePath(), JSON.stringify(data));
        } catch (error) {
            console.warn(`Failed to save todoist cache: ${error.message}`);
        }
    }

    loadFixture() {
        const raw = fs.readFileSync(path.join(this.fixturesDir, 'tasks.json'), 'utf8');
        return JSON.parse(raw);
    }

    httpGetJson(urlPath) {
        return new Promise((resolve, reject) => {
            const req = https.get(`${TODOIST_API_BASE}${urlPath}`, {
                timeout: this.requestTimeout,
                headers: { Authorization: `Bearer ${this.apiToken}` }
            }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    reject(new Error(`Todoist API returned HTTP ${res.statusCode}`));
                    return;
                }
                let data = '';
                res.on('data', (chunk) => { data += chunk; });
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(data));
                    } catch (error) {
                        reject(new Error(`Failed to parse Todoist response: ${error.message}`));
                    }
                });
            });
            req.on('timeout', () => req.destroy(new Error('Todoist API request timed out')));
            req.on('error', (error) => reject(new Error(`Todoist API request failed: ${error.message}`)));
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
     * v1 folds any due time into `due.date` as a naive local datetime
     * ("2026-09-14T22:30:00"); date-only tasks stay "2026-09-14". Format
     * the clock time directly off the string — no Date/timezone round trip.
     */
    formatDueTime(dueDate) {
        if (typeof dueDate !== 'string' || !dueDate.includes('T')) return null;
        const timePart = dueDate.slice(11, 16);
        if (!/^\d{2}:\d{2}/.test(timePart)) return null;
        const [h, m] = timePart.split(':').map(Number);
        const suffix = h >= 12 ? 'PM' : 'AM';
        const hour12 = h % 12 === 0 ? 12 : h % 12;
        return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`;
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
                const dueDate = t.due && typeof t.due.date === 'string' && t.due.date
                    ? t.due.date.slice(0, 10)
                    : null;
                return {
                    content: t.content,
                    project: projectNames[t.project_id] || null,
                    priority: 5 - (t.priority || 1),   // API 4..1 -> display P1..P4
                    time: this.formatDueTime(t.due && t.due.date),
                    isOverdue: dueDate !== null && dueDate < today
                };
            })
            .filter(t => workHours ? t.project === WORK_PROJECT : t.project !== WORK_PROJECT)
            .sort((a, b) =>
                Number(b.isOverdue) - Number(a.isOverdue) ||
                a.priority - b.priority ||
                String(a.time || '￿').localeCompare(String(b.time || '￿'))
            );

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

    /** parseTasks that returns null instead of throwing on a malformed payload. */
    tryParse(raw, label) {
        try {
            return this.parseTasks(raw);
        } catch (error) {
            console.warn(`Todoist ${label} payload unusable: ${error.message}`);
            return null;
        }
    }

    async getTodoistData() {
        let raw;
        let parsed;
        if (!this.useFixtures && this.isCacheValid()) {
            raw = this.loadCachedData();
            parsed = raw && this.tryParse(raw, 'cache');
            if (parsed) return { ...parsed, source: 'cache', _timestamp: Date.now() };
        }

        if (!this.useFixtures) {
            try {
                raw = await this.fetchTasksAndProjects();
                if (raw) {
                    // Parse first: a payload that fails to parse must never reach the cache.
                    parsed = this.parseTasks(raw);
                    this.saveCachedData(raw);
                    return { ...parsed, source: 'api', _timestamp: Date.now() };
                }
            } catch (error) {
                console.warn(`Todoist API failed: ${error.message}`);
            }

            raw = this.loadCachedData();
            parsed = raw && this.tryParse(raw, 'expired-cache');
            if (parsed) return { ...parsed, source: 'expired-cache', _timestamp: Date.now() };
        }

        const fixture = this.loadFixture();
        return { ...this.parseTasks(fixture, fixture._todayIso), source: 'fixture', _timestamp: Date.now() };
    }
}

module.exports = TodoistService;
