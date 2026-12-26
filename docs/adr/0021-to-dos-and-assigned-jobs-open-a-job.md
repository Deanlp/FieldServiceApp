# A to-do, or being assigned to it, opens a job for a technician

Agreed on 25 December 2026 (#49).

A technician sees their own visits, "and anything assigned to them". Until now a visit was the only way in.

There are three reasons why a technician may open a job, and `MAY_OPEN` in `src/worker/sql.ts` is the one place that says so:

1. **A visit** of theirs on it. This one lasts: they see the job after it closes too.
2. **The job is assigned to them**, for as long as it is open. A job is assigned to one person at most.
3. **An open to-do** of theirs that names the job. It ends when the to-do is ticked off, given to somebody else, moved to another job or deleted.

What they get is the same each time: what is needed on site, and no price, fee or partner number (ADR 0013).

## To-dos

- A to-do is for one person, and says what to do. A day and a job are optional.
- The office makes, changes and deletes them for anybody. A technician can only add one for themselves, and it never names a job, so nobody can let themselves in.
- Ticking one off keeps who did it and when. A technician can take their own tick back on the same day, because a thumb slips. After that only the office opens it again.
- A to-do isn't part of the job's history. It leads to no status, and closing a job doesn't wait for it.
- A job that still belongs to Bigin (ADR 0016) can have a to-do, because that changes nothing about the job. It can't be assigned.

## Considered options

- Using a visit for everything: rejected. Fetching a part or phoning a supplier isn't a visit, and would stand in the Planner as one.
- Several people on one job: left out. More than one person can have a to-do on it.
- Reminders by message or email: left out. The app only sends sign-in codes.
