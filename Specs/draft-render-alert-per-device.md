# Draft: whose render failures raise "Dashboard cannot draw"

## The question

There is one render record for every device (`reportRender` in
`server/local-dashboard-server.js`). A failed `?device=kitchen` render counts
toward the alert that says the Kindle is not getting a new screen, and a good
one clears a real desk Kindle outage. Should only the desk Kindle count?

## Recommendation

Yes: only requests that resolve to the default device report to `render`.
Nothing changes today (the kitchen screen does not poll). If the kitchen screen
goes live, give it its own record and alert then. The night agent raised this
on 2026-12-28 and left spec 80's behavior in place.
