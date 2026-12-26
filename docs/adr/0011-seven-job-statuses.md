# Seven job statuses, moved by what happens

Agreed on 25 December 2026 (#34).

| Status | It is here while | It moves on when |
| --- | --- | --- |
| To book | somebody has to book a visit | a visit is booked: In progress |
| In progress | a technician has the job on a day, or the appliance is in the workshop | the visit report is saved: To check. Nobody home: To book. Taken to the workshop: it stays |
| To check | the office reads the report | the quote is sent: Waiting for approval. The last part is ordered: Waiting for parts (ADR 0025). Checked: Closed, or To submit to SMEG for a warranty job |
| Waiting for approval | the client or partner decides | yes: Waiting for parts, or To book when nothing has to be ordered. No: Closed |
| Waiting for parts | parts are on order | the last one arrives: To book |
| To submit to SMEG | a finished warranty job waits for the monthly claim | it is in the claim: Closed |
| Closed | the job is done, with a closing reason and a date | somebody opens it again by hand |

Two labels sit beside the status, and a third one says "Look at the report" when one came in for a visit that was changed meanwhile (ADR 0019). "Waiting for fee" shows on a job in To book until the fee is marked as paid. "In the workshop" stays on while the job waits for approval or parts. When nothing holds a job in the workshop up any more, it goes back to In progress and not to To book.

The office can move any job to any status by hand. Closing always asks for a reason.

`src/domain/job-lifecycle.ts` holds the rules and touches no database. Everything that changes a status goes through `applyJobEvent` in `src/worker/jobs.ts`.

## Considered Options

- The ten statuses the app had: rejected. Four of them were about invoicing, which happens in Zoho Books (ADR 0009), and none said that a report still has to be checked.
- "Waiting for fee" and "In the workshop" as statuses: rejected. Both are true at the same time as another status, so a job would have to lose one to show the other.
- A fixed list of allowed hand moves: rejected. Real work skips steps, and a refused move only gets worked around.

## Consequences

- Something new that moves a job is a new event in the lifecycle, with a row in `test/modules/job-lifecycle.test.ts`.
- Old timeline entries keep the words that were used at the time.
- The status of a closed job says nothing about money.
