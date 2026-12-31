#!/usr/bin/env node

const ical = require('node-ical');
const path = require('path');
const config = require('./config');
const { feedCacheFor, loadFeed } = require('./feed-cache');
const { reporterFor } = require('./feed-health');

/**
 * Calendar Service Module using iCal
 * Fetches calendar events with caching and error handling
 */

/**
 * Pure: a node-ical SUMMARY -> a plain, trimmed title string.
 * node-ical returns { params, val } instead of a string when the iCal line
 * carries parameters (SUMMARY;LANGUAGE=en-US:Dentist). Anything that is not a
 * non-blank string, or an object holding one in `val`, is 'Untitled'.
 */
function summaryText(summary) {
    const text = summary !== null && typeof summary === 'object' ? summary.val : summary;
    if (typeof text !== 'string') return 'Untitled';
    return text.trim() || 'Untitled';
}

/**
 * Pure: a failed calendar request -> a short message that is safe to log.
 * The library's own messages can hold the full calendar address (it carries
 * the secret token), so only these fixed phrases, a 3-digit HTTP status, or a
 * plain A-Z_ error code from `cause` ever get through; never the original text.
 */
function safeFetchError(error) {
    const isAbort = (e) => Boolean(e) && (e.name === 'TimeoutError' || e.name === 'AbortError');
    if (isAbort(error) || (error && isAbort(error.cause))) return 'calendar request timed out';
    const message = error && typeof error.message === 'string' ? error.message : '';
    const status = /^(\d{3})(?!\d)/.exec(message);
    if (status) return `calendar server answered ${status[1]}`;
    const code = error && error.cause && error.cause.code;
    if (typeof code === 'string' && /^[A-Z_]+$/.test(code)) return `calendar request failed ${code}`;
    return 'calendar request failed';
}

// Per repeating event, per expansion window (8 days): hourly is 192, every 30
// minutes is 384. Anything denser is not a calendar entry anyone reads.
const MAX_INSTANCES_PER_EVENT = 500;
const DAY_MS = 24 * 60 * 60 * 1000; // only for sizing a search net, never for date math

class CalendarService {
    constructor(options = {}) {
        // Calendar URL is private (contains an auth token) — never hardcode it.
        // Set CALENDAR_URL in the environment (see server/.env.example).
        this.calendarUrl = options.calendarUrl || config.CALENDAR_URL;
        this.timezone = options.timezone || config.TIMEZONE;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.cacheTimeout = options.cacheTimeout || 15 * 60 * 1000; // 15 minutes
        this.mockData = options.mockData || false;
        this.health = options.health || null; // FeedHealth (feed-health.js); none = report nothing
        // Whole-request cap (connect, headers and body) for the calendar fetch.
        this.feed = null; // FeedCache, see feedCache()
        this.requestTimeout = options.requestTimeout || 20 * 1000;

        // The cache folder is created on first write (FeedCache.write), not here,
        // so constructing a service touches nothing on disk.
    }

    getCacheFilePath() {
        return path.join(this.cacheDir, 'calendar_cache.json');
    }

    /** The shared cache + fallback chain's cache object; rebuilt if the path or TTL changed. */
    feedCache() {
        this.feed = feedCacheFor(this.feed, {
            label: 'Calendar',
            file: this.getCacheFilePath(),
            ttlMs: this.cacheTimeout
        });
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

    getMockCalendarData() {
        return {
            today: [
                { time: '2:00 PM', name: 'Piano tuning - Marriot', allDay: false },
                { time: '5:30 PM', name: 'Dinner with Sarah', allDay: false }
            ],
            tomorrow: [
                { time: 'All day', name: 'Emmy move-in day', allDay: true },
                { time: '10:00 AM', name: 'Coffee with Alex', allDay: false }
            ],
            upcoming: [
                { time: 'Thu, Mar 12', name: 'Dentist', allDay: false },
                { time: 'Fri, Mar 13', name: 'Date night', allDay: false }
            ],
            source: 'mock',
            _timestamp: Date.now()
        };
    }

    /**
     * Fetch raw calendar data from iCal URL
     */
    async fetchCalendarData(now = new Date()) {
        // iCloud's "copy link" gives webcal://, which fetch cannot open: ask for
        // the same address over https. Only the request changes.
        const url = String(this.calendarUrl).trim().replace(/^webcal:\/\//i, 'https://');
        // On failure, throw a fixed-phrase error with no `cause`: the library's
        // message and cause can hold the private calendar address.
        const request = /** @type {Promise<any>} */ (/** @type {unknown} */ ( // any: node-ical types this form as void; it returns a promise
            ical.async.fromURL(url, { signal: AbortSignal.timeout(this.requestTimeout) })));
        const data = await request
            .catch((error) => { throw new Error(safeFetchError(error)); });
        const events = Object.values(data).filter(e => e.type === 'VEVENT');
        // Expand timed repeats over today..today+8 (see expansionWindow).
        const { windowStart, windowEnd } = this.expansionWindow(now);
        return {
            events: this.mapEvents(this.expandRecurring(events, windowStart, windowEnd)),
            _source: 'api',
            _timestamp: Date.now()
        };
    }

    /**
     * Pure: the span repeats are expanded over: the start of today (Chicago)
     * through the start of today+8. The tile shows today..today+6; the extra
     * day keeps the 15-minute cache from running short at a day edge.
     */
    expansionWindow(now) {
        const todayKey = this.dateKeyInTimezone(now);
        return {
            windowStart: new Date(this.zonedMidnightMs(todayKey)),
            windowEnd: new Date(this.zonedMidnightMs(this.addDaysToKey(todayKey, 8)))
        };
    }

    /**
     * Pure: replace each timed repeating VEVENT by one single-instance
     * VEVENT-like object per occurrence that starts in [windowStart, windowEnd).
     *
     * Uses node-ical's own expandRecurringEvent, which walks the RRULE in the
     * event's DTSTART zone (so 9:00 AM Chicago stays 9:00 AM across a DST
     * change), drops EXDATE dates, applies RECURRENCE-ID overrides (an edited
     * instance replaces the generated one, may move to another day, and an
     * override that matches no generated occurrence still counts) and keeps
     * the master's duration. Each instance gets `status` from inst.event (the
     * override when there is one, else the master) so mapEvents can drop cancelled days.
     *
     * - Events without an RRULE pass through as the same object, in or out of
     *   the window.
     * - All-day (datetype 'date') repeating events go through
     *   expandAllDayRepeat (date keys, not instants) and, unlike timed ones,
     *   include an instance that began before today but still covers it.
     * - A rule that cannot be expanded (runaway rule, broken data), or that
     *   yields more than MAX_INSTANCES_PER_EVENT instances in the window (an
     *   every-5-minutes rule would flood the tile and the cache), is logged
     *   and the master is kept as it is, so one bad event never drops the rest.
     *   An instance still in progress at windowStart is not included (only
     *   instances that START in the window are), unlike a non-repeating event.
     *
     * Known limits: a repeat whose DTSTART has no TZID and no Z (floating time)
     * is walked in the process zone, as a single floating event already is
     * (the Pi runs in America/Chicago). The only side effect is the
     * console.warn on the fallbacks above.
     *
     * windowEnd is exclusive. The library treats `to` as inclusive and, when
     * `to` is local midnight in the PROCESS zone, widens it to the end of that
     * day, which would make the result depend on the machine's TZ; stepping
     * back 1 ms avoids that in every zone.
     */
    expandRecurring(vevents, windowStart, windowEnd) {
        const from = new Date(windowStart.getTime());
        const to = new Date(windowEnd.getTime() - 1);
        const out = [];
        for (const e of vevents) {
            if (!e.rrule) {
                out.push(e);
                continue;
            }
            try {
                if (e.datetype === 'date') {
                    out.push(...this.expandAllDayRepeat(e, windowStart, windowEnd));
                    continue;
                }
                const instances = ical.expandRecurringEvent(e, { from, to });
                if (instances.length > MAX_INSTANCES_PER_EVENT) {
                    throw new Error(`${instances.length} instances in the window (limit ${MAX_INSTANCES_PER_EVENT})`);
                }
                for (const inst of instances) {
                    // Drop the repeat data, keep the rest (uid, datetype, ...).
                    const instance = { ...e, summary: inst.summary, start: inst.start, end: inst.end, status: inst.event?.status };
                    delete instance.rrule;
                    delete instance.exdate;
                    delete instance.recurrences;
                    out.push(instance);
                }
            } catch (error) {
                console.warn(`Calendar: could not expand repeating event "${summaryText(e.summary)}": ${error.message}`);
                out.push(e);
            }
        }
        return out;
    }

    /**
     * Pure: one all-day (datetype 'date') repeating VEVENT -> one VEVENT-like
     * object per occurrence whose date range overlaps the window's dates.
     * Throws when the rule cannot be expanded; expandRecurring catches that.
     *
     * An all-day event is a date, so this works in date keys, not instants.
     * node-ical walks a DATE-valued DTSTART as local midnight of the process
     * zone on the right calendar date (checked under UTC, Chicago and Tokyo,
     * across DST changes), so each occurrence's date is read with the same
     * local fields mapEvents uses and rebuilt as new Date(y, m, d). Nothing
     * adds 24 hours.
     *
     * The library only returns instances that START inside its from..to. To
     * catch a multi-day instance that began before today, `from` goes back by
     * the event's length (plus slack for zone offsets), then instances are
     * filtered by date: kept when start < windowEnd's date and end > today.
     * The widened request is only a net; the date test is the truth.
     */
    expandAllDayRepeat(e, windowStart, windowEnd) {
        const todayKey = this.dateKeyInTimezone(windowStart);
        const endKey = this.dateKeyInTimezone(windowEnd); // exclusive
        const keyOf = (date) => this.localDateKey(new Date(date));
        const dayNumber = (key) => {
            const [y, m, d] = key.split('-').map(Number);
            return Date.UTC(y, m - 1, d) / DAY_MS; // whole number: UTC has no DST
        };
        const midnightOf = (key) => {
            const [y, m, d] = key.split('-').map(Number);
            return new Date(y, m - 1, d);
        };

        const masterStartKey = keyOf(e.start);
        const masterEnd = e.end == null ? null : new Date(e.end);
        const masterEndKey = masterEnd && !Number.isNaN(masterEnd.getTime()) ? keyOf(masterEnd) : masterStartKey;
        const lengthDays = Math.max(1, dayNumber(masterEndKey) - dayNumber(masterStartKey));

        const slackMs = 2 * DAY_MS;
        const from = new Date(windowStart.getTime() - (lengthDays * DAY_MS + slackMs));
        const to = new Date(windowEnd.getTime() + slackMs);
        const instances = ical.expandRecurringEvent(e, { from, to });
        if (instances.length > MAX_INSTANCES_PER_EVENT) {
            throw new Error(`${instances.length} instances in the window (limit ${MAX_INSTANCES_PER_EVENT})`);
        }

        const out = [];
        for (const inst of instances) {
            const startKey = keyOf(inst.start);
            // An override has its own end; with no end (or one not after its start)
            // it is one day, as RFC 5545 says for a DATE value.
            let instEndKey = inst.end == null ? null : keyOf(inst.end);
            if (instEndKey === null || instEndKey <= startKey) {
                instEndKey = this.addDaysToKey(startKey, lengthDays);
            }
            if (!(startKey < endKey && instEndKey > todayKey)) continue;

            const instance = { ...e, summary: inst.summary, start: midnightOf(startKey), end: midnightOf(instEndKey), status: inst.event?.status };
            delete instance.rrule;
            delete instance.exdate;
            delete instance.recurrences;
            out.push(instance);
        }
        return out;
    }

    /**
     * Pure: node-ical VEVENTs -> the shape stored in the cache file.
     * Events with STATUS:CANCELLED (any case) are left out; status is not stored.
     *
     * An all-day event is a DATE, not a moment. node-ical hands back local
     * midnight of THIS process's time zone, which toISOString() turns into an
     * instant that means a different day under another zone. So all-day events
     * also store startDate/endDate ("YYYY-MM-DD", end exclusive), read from the
     * local calendar fields right now, while the process zone is still the one
     * node-ical used. start/end stay as they were for older readers.
     */
    mapEvents(vevents) {
        const out = [];
        let noStart = 0;
        let unreadable = 0;
        for (const e of vevents) {
            // A cancelled event (or one cancelled day of a repeat, whose instance
            // carries the override's status) is gone, not skipped: no count, no warning.
            if (typeof e?.status === 'string' && e.status.toUpperCase() === 'CANCELLED') continue;
            try {
                const event = this.mapEvent(e);
                if (event === null) noStart++;
                else out.push(event);
            } catch (error) {
                unreadable++; // no title, no error text: either could hold private data
            }
        }
        if (noStart > 0) console.warn(`Calendar: skipped ${noStart} event(s) with no usable start`);
        if (unreadable > 0) console.warn(`Calendar: skipped ${unreadable} event(s) that could not be read`);
        return out;
    }

    /** One VEVENT -> the cache shape, or null when its start is not a valid date. */
    mapEvent(e) {
        if (e.start == null) return null;
        const start = new Date(e.start);
        if (Number.isNaN(start.getTime())) return null;
        const allDay = e.datetype === 'date';
        // node-ical sets no `end` when the VEVENT has no DTEND. RFC 5545:
        // a date-only event then lasts one day, a timed one has no length.
        // Built from local fields: a DST day is 23 or 25 hours long.
        let end = e.end == null ? null : new Date(e.end);
        if (end === null || Number.isNaN(end.getTime())) {
            end = allDay
                ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1)
                : new Date(start);
        }
        const event = {
            summary: summaryText(e.summary),
            start: start.toISOString(),
            end: end.toISOString(),
            allDay
        };
        if (allDay) {
            event.startDate = this.localDateKey(start);
            event.endDate = this.localDateKey(end);
        }
        return event;
    }

    /**
     * Empty calendar shown when no CALENDAR_URL is configured —
     * better a blank section than fake mock events on a real display.
     */
    getEmptyCalendarData() {
        return {
            today: [],
            tomorrow: [],
            upcoming: [],
            source: 'unconfigured',
            _timestamp: Date.now()
        };
    }

    /**
     * The same empty lists when the fetch failed and nothing is cached: never
     * sample events, and `source` says the calendar is down rather than free.
     * (formatForDashboard returns anything with a `today` list as it is, so
     * `source` reaches /api/calendar and the layouts unchanged.)
     */
    getUnavailableCalendarData() {
        return { ...this.getEmptyCalendarData(), source: 'unavailable', _source: 'unavailable' };
    }

    /**
     * Get calendar data with caching
     */
    async getCalendarData() {
        if (this.mockData) {
            return { _source: 'mock', ...this.getMockCalendarData() };
        }

        if (!this.calendarUrl) {
            console.warn('CalendarService: no calendar URL configured (set CALENDAR_URL); showing empty calendar');
            const report = reporterFor(this.health, 'calendar');
            if (report) report({ outcome: 'unconfigured' });
            return this.getEmptyCalendarData();
        }

        // Fresh cache -> live fetch -> expired cache (feed-cache.js); each caller
        // gets its own copy, so setting _source on one cannot touch another.
        // (A live reply cannot be a "bad body": fetchCalendarData builds `events`
        // itself, so the only failure it reports is a failed or timed-out request.)
        const { value, source } = await loadFeed({
            cache: this.feedCache(),
            fetch: () => this.fetchCalendarData(),
            parse: (raw) => structuredClone(raw),
            report: reporterFor(this.health, 'calendar'),
            checkCached: (raw) => {
                if (!raw || typeof raw !== 'object' || !Array.isArray(raw.events)) {
                    throw new Error('no events list');
                }
                // formatForDashboard reads event.start on every entry.
                if (!raw.events.every(e => e !== null && typeof e === 'object' && typeof e.start === 'string')) {
                    throw new Error('an event has no start');
                }
            }
        });
        if (value) {
            value._source = source;
            return value;
        }

        // No live reply, no usable cache: say so, never invent events.
        return this.getUnavailableCalendarData();
    }

    /** "YYYY-MM-DD" of an instant as seen on the wall clock in this.timezone. */
    dateKeyInTimezone(date) {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: this.timezone, year: 'numeric', month: '2-digit', day: '2-digit'
        }).formatToParts(date);
        const get = (type) => parts.find((p) => p.type === type).value;
        return `${get('year')}-${get('month')}-${get('day')}`;
    }

    /** "YYYY-MM-DD" from the process-local calendar fields (for date-only values). */
    localDateKey(date) {
        const pad = (n) => String(n).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    }

    /**
     * Epoch ms of midnight starting the calendar day `key` in this.timezone.
     * Used to sort all-day events among timed ones: UTC midnight of a Chicago
     * day is the evening before, which would sort it above that evening's events.
     */
    zonedMidnightMs(key) {
        const [y, m, d] = key.split('-').map(Number);
        const wallAsUtc = Date.UTC(y, m - 1, d);
        const offsetAt = (ms) => {
            const parts = new Intl.DateTimeFormat('en-US', {
                timeZone: this.timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric',
                day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
            }).formatToParts(new Date(ms));
            const get = (type) => Number(parts.find((p) => p.type === type).value);
            return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - ms;
        };
        // Two passes so a DST change between the guess and the answer still lands on midnight.
        let ms = wallAsUtc - offsetAt(wallAsUtc);
        ms = wallAsUtc - offsetAt(ms);
        return ms;
    }

    /** Pure calendar arithmetic on a date key; no time zone or DST involved. */
    addDaysToKey(key, days) {
        const [y, m, d] = key.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
    }

    /**
     * Format calendar data for dashboard display
     */
    formatForDashboard(calendarData, now = new Date()) {
        // If already formatted (mock data), return as-is
        if (calendarData.today) {
            return calendarData;
        }

        // Buckets are Chicago calendar dates ("YYYY-MM-DD" keys), never
        // millisecond offsets, so 23- and 25-hour DST days still bucket right.
        const todayKey = this.dateKeyInTimezone(now);
        const tomorrowKey = this.addDaysToKey(todayKey, 1);
        const dayAfterKey = this.addDaysToKey(todayKey, 2);
        const upcomingEndKey = this.addDaysToKey(todayKey, 7); // exclusive

        const todayEvents = [];
        const tomorrowEvents = [];
        const upcomingEvents = [];

        for (const event of calendarData.events) {
            const start = new Date(event.start);
            const end = new Date(event.end);
            if (Number.isNaN(start.getTime())) continue; // unparseable start: skip, as before

            if (event.allDay) {
                // Use the date keys stored at fetch time. A cache written before
                // they existed has only the instants, which are local midnight of
                // the WRITER's zone: read those back with the process-local
                // getters, as before. End is exclusive.
                const startKey = event.startDate || this.localDateKey(start);
                let endKey = event.endDate || this.localDateKey(end);
                if (endKey <= startKey) endKey = this.addDaysToKey(startKey, 1);
                const covers = (key) => startKey <= key && key < endKey;

                // All-day events are listed for all of their day (never "over").
                if (covers(todayKey)) {
                    todayEvents.push(this.formatEvent(event, start));
                }
                if (covers(tomorrowKey)) {
                    tomorrowEvents.push(this.formatEvent(event, start));
                }
                if (startKey < upcomingEndKey && endKey > dayAfterKey) {
                    upcomingEvents.push(this.formatEvent(event, start, true));
                }
                continue;
            }

            const startKey = this.dateKeyInTimezone(start);

            // Today's events (not yet ended; one that started earlier stays out)
            if (startKey === todayKey && end > now) {
                todayEvents.push(this.formatEvent(event, start));
            }
            if (startKey === tomorrowKey) {
                tomorrowEvents.push(this.formatEvent(event, start));
            }
            // Upcoming: day after tomorrow through the end of the 7-day window
            if (startKey >= dayAfterKey && startKey < upcomingEndKey) {
                upcomingEvents.push(this.formatEvent(event, start, true));
            }
        }

        // Sort by time
        const sortFn = (a, b) => {
            if (a.allDay && !b.allDay) return -1;
            if (!a.allDay && b.allDay) return 1;
            return a._sortTime - b._sortTime;
        };

        todayEvents.sort(sortFn);
        tomorrowEvents.sort(sortFn);
        upcomingEvents.sort((a, b) => a._sortTime - b._sortTime);

        return {
            today: todayEvents.map(({ _sortTime, ...e }) => e),
            tomorrow: tomorrowEvents.map(({ _sortTime, ...e }) => e),
            upcoming: upcomingEvents.map(({ _sortTime, ...e }) => e),
            source: calendarData._source || 'unknown',
            _timestamp: calendarData._timestamp
        };
    }

    formatEvent(event, start, includeDate = false) {
        // A date-only event's date is its stored date key (or, for an older cache
        // file, the process-local date of its midnight instant). Label it from
        // that date in UTC, to avoid shifting it, instead of converting the
        // midnight instant to Chicago, which can land on the day before.
        const allDayKey = event.allDay ? (event.startDate || this.localDateKey(start)) : null;
        let labelDate = start;
        if (event.allDay) {
            const [y, m, d] = allDayKey.split('-').map(Number);
            labelDate = new Date(Date.UTC(y, m - 1, d));
        }
        const dateLabel = includeDate ? labelDate.toLocaleDateString('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            timeZone: event.allDay ? 'UTC' : this.timezone
        }) : null;

        if (event.allDay) {
            return {
                time: dateLabel || 'All day',
                name: event.summary,
                allDay: true,
                _sortTime: this.zonedMidnightMs(allDayKey)
            };
        }

        const timeStr = start.toLocaleTimeString('en-US', {
            hour: 'numeric',
            minute: '2-digit',
            hour12: true,
            timeZone: this.timezone
        });

        return {
            time: dateLabel ? `${dateLabel}` : timeStr,
            timeSuffix: dateLabel ? timeStr : null,
            name: event.summary,
            allDay: false,
            _sortTime: start.getTime()
        };
    }

    /**
     * Get formatted calendar data for dashboard
     */
    async getFormattedCalendar(now = new Date()) {
        const data = await this.getCalendarData();
        return this.formatForDashboard(data, now);
    }
}

module.exports = Object.assign(CalendarService, { safeFetchError });
