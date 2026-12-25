/**
 * Calendar date (YYYY-MM-DD) as seen in `timeZone`.
 *
 * `toISOString().slice(0, 10)` is the UTC date, which in Chicago rolls over
 * to tomorrow at 7pm (6pm in winter) — enough to make an evening screen
 * treat tomorrow as today.
 */
function localDateIso(date = new Date(), timeZone) {
    // en-CA formats as YYYY-MM-DD
    return new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(date);
}

/**
 * 1-based day of the year of `date`.
 *
 * With `timeZone`, the calendar date is the one seen in that zone; without,
 * the machine's local calendar fields.
 *
 * Subtracting two local-midnight Dates is an hour short while daylight saving
 * time is on, so the number would be one too small from 00:00 to 00:59.
 * Using the calendar fields through Date.UTC removes the zone from the math.
 */
function dayOfYear(date = new Date(), timeZone) {
    let y, m, d;
    if (timeZone) {
        [y, m, d] = localDateIso(date, timeZone).split('-').map(Number);
        m -= 1;
    } else {
        y = date.getFullYear();
        m = date.getMonth();
        d = date.getDate();
    }
    return Math.round((Date.UTC(y, m, d) - Date.UTC(y, 0, 0)) / 86400000);
}

module.exports = { localDateIso, dayOfYear };
