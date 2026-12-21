#!/usr/bin/env node

const ical = require('node-ical');
const fs = require('fs');
const path = require('path');
const config = require('./config');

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

class CalendarService {
    constructor(options = {}) {
        // Calendar URL is private (contains an auth token) — never hardcode it.
        // Set CALENDAR_URL in the environment (see server/.env.example).
        this.calendarUrl = options.calendarUrl || config.CALENDAR_URL;
        this.timezone = options.timezone || config.TIMEZONE;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.cacheTimeout = options.cacheTimeout || 15 * 60 * 1000; // 15 minutes
        this.mockData = options.mockData || false;

        // The cache folder is created on first write (ensureCacheDir), not here,
        // so constructing a service touches nothing on disk.
    }

    /** Create the cache folder right before a write; constructors never do. */
    ensureCacheDir() {
        fs.mkdirSync(this.cacheDir, { recursive: true });
    }

    getCacheFilePath() {
        return path.join(this.cacheDir, 'calendar_cache.json');
    }

    isCacheValid() {
        try {
            const cacheFile = this.getCacheFilePath();
            if (!fs.existsSync(cacheFile)) return false;
            const stat = fs.statSync(cacheFile);
            return (Date.now() - stat.mtimeMs) < this.cacheTimeout;
        } catch (error) {
            return false;
        }
    }

    loadCachedData() {
        try {
            const data = fs.readFileSync(this.getCacheFilePath(), 'utf8');
            return JSON.parse(data);
        } catch (error) {
            return null;
        }
    }

    saveCachedData(data) {
        try {
            this.ensureCacheDir();
            fs.writeFileSync(this.getCacheFilePath(), JSON.stringify(data));
        } catch (error) {
            console.warn(`Failed to save calendar cache: ${error.message}`);
        }
    }

    getMockCalendarData() {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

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
    async fetchCalendarData() {
        const data = await ical.async.fromURL(this.calendarUrl);
        const events = Object.values(data).filter(e => e.type === 'VEVENT');
        return {
            events: this.mapEvents(events),
            _source: 'api',
            _timestamp: Date.now()
        };
    }

    /**
     * Pure: node-ical VEVENTs -> the shape stored in the cache file.
     *
     * An all-day event is a DATE, not a moment. node-ical hands back local
     * midnight of THIS process's time zone, which toISOString() turns into an
     * instant that means a different day under another zone. So all-day events
     * also store startDate/endDate ("YYYY-MM-DD", end exclusive), read from the
     * local calendar fields right now, while the process zone is still the one
     * node-ical used. start/end stay as they were for older readers.
     */
    mapEvents(vevents) {
        return vevents.map((e) => {
            const start = new Date(e.start);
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
        });
    }

    /**
     * Get calendar data with caching
     */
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

    async getCalendarData() {
        if (this.mockData) {
            return { _source: 'mock', ...this.getMockCalendarData() };
        }

        if (!this.calendarUrl) {
            console.warn('CalendarService: no calendar URL configured (set CALENDAR_URL); showing empty calendar');
            return this.getEmptyCalendarData();
        }

        // Check cache first
        if (this.isCacheValid()) {
            const cachedData = this.loadCachedData();
            if (cachedData) {
                cachedData._source = 'cache';
                return cachedData;
            }
        }

        try {
            const data = await this.fetchCalendarData();
            this.saveCachedData(data);
            return data;
        } catch (error) {
            console.warn(`Calendar API failed: ${error.message}`);

            // Try expired cache
            const cachedData = this.loadCachedData();
            if (cachedData) {
                cachedData._source = 'expired-cache';
                return cachedData;
            }

            // Fall back to mock
            return { _source: 'mock', ...this.getMockCalendarData() };
        }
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

module.exports = CalendarService;
