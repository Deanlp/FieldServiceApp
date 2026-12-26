# A visit report is never lost, and saved once

Agreed on 25 December 2026 (#47). It fills in the exception in ADR 0003.

A **Technician** types the report on site, sometimes without a signal, on their own phone. So:

- **Kept as it is typed.** Each change goes into the phone's local storage at once, with the ids of the visit and of the person (`src/web/unsent.ts`). The app adds no name, number or address of a client. Only the same person sees it after signing in on that phone. It goes when the server has answered that the report is saved, when they throw it away, or when they sign out after a warning.
- **Sent until there is an answer.** After Save, the app tries again by itself: when the connection is back, when the app is opened, and once a minute. "Try again" does it by hand.
- **Saved once.** The report has an id that is made on the phone. The server saves it with the visit (`visit.report_id`, unique), so that a report that comes in twice is found and not saved again. When the server stopped between saving the report and moving the job, the next try goes on from there (`visit.job_moved`).
- **Changed after it was sent.** The first one may have arrived, so the changed report gets a new id.

## When the office changed the visit meanwhile

The technician was there, so the report counts whatever happened to the visit in the planner:

| What the office did | What happens to the report |
| --- | --- |
| Moved the visit to another day | It is saved on that visit |
| Took it off, or gave it to somebody else | It gets a visit of its own, on the day it was planned for. `visit_before` remembers who had which visit |
| Filled in the report itself | It gets a visit of its own beside that one, and doesn't move the job |

In each case the job says "Look at the report", with the reason, until somebody in the office has looked.

## Correcting a report

The office can fill in or correct a report while the job is open. The history says what it was and what it is now. When the result changes, the job follows only while it is still where the report took it, and only for the last visit.

## Consequences

- A half-typed report is lost with the phone, and when the browser's data is cleared. An iPhone clears it for a website that wasn't opened for a week, and not for the app on the home screen.
- Photos aren't kept on the phone. They go up one by one, and never keep a report from being saved (ADR 0020).
