# DRAFT: calendar drops repeating events (weekly, daily, yearly)

**Question for Brendan:** Is `CALENDAR_URL` set on the Pi now, and do you want
repeating events (a weekly class, a yearly birthday) to appear on the calendar
tile and the night screen?

What is wrong: `server/calendar-service.js` `mapEvents` keeps one entry per
VEVENT and never reads `rrule`, `exdate` or `recurrences` (searching `server/`
finds none of them). node-ical does not expand repeats, so a repeating event
only shows on its first date and is missing every day after. The September
review (`docs/reviews/2026-09-review.md`, finding F2) calls this out and I
confirmed it is still true. The fix is real work: expand each rule over the
next 8 days, skip the cancelled dates, use edited instances, and keep all-day
repeats on the right date in Chicago time. It also changes what the screen
shows (new events appear), and I cannot test it against your real calendar
from here.

Answers I need: 1. Do you want it done? 2. Does your calendar have repeating
events you expect to see? If the answer is yes I will write it as one spec for
timed repeats and one for all-day repeats.

Not numbered, so night shift ignores it.
