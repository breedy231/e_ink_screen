# DRAFT: what should a bus with no estimate ("DLY") show?

**Question for Brendan:** `server/transit-service.js` `parseBusPredictions`
turns any non-numeric countdown, including CTA's `DLY` (delayed, no
estimate), into `0` minutes. On the screen that reads as "due now", which is
wrong for a bus that has no time. Spec 30 kept this on purpose and a test pins
it.

Options: 1. Drop the row (screen shows the next bus, or "no buses").
2. Show it as "DLY" in place of minutes. 3. Leave as is.

Option 2 is more honest but needs a layout change in the transit component.
Which do you want?

Not numbered, so night shift ignores it.
