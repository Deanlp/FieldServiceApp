# Jobs and visits are copied from Bigin, one way

Agreed on 25 December 2026 (#39). It goes on from ADR 0015: the same check, the same copy, the same screen, and Bigin is still only read. It stays switched off with `biginCopy`.

- **One pass, in order:** companies, people, jobs, visits, and then what was deleted in Bigin. A job needs its contact and a visit needs its job.
- **A copied job is read-only here** until the switch (#58), apart from messages (ADR 0017). One guard in front of the routes refuses every change, so a new route is covered by itself. Bigin's API calls jobs Pipelines and visits Events.
- **"Work on this job here"** ends the copy for one job, for good. From then on nothing from Bigin reaches the job, its visits or its address, and everything can be changed here. The office may press it.
- **Made by "Bigin copy".** That is a row in `app_user` that nobody can sign in as and no list shows (`is_system`). The history of a job shows it as the one who moved the job.
- **An exception to ADR 0011:** the copy writes `job.status` itself, in `src/worker/bigin-jobs.ts`. A copied job is wherever Bigin says it is, not where our lifecycle would take it. No listener hears about it, and nothing is sent or looked up because of it.

## Stages

`src/domain/bigin-job.ts` holds the table from #39. Some of Bigin's lists were renamed on screen and kept their old value underneath ("Today" shows as "Doing"), so both are known. A stage that isn't in the table is reported, and never guessed: a new job in it is left out, and one that is here stays as it was.

"Doing" is In progress while the job has a visit that isn't done, and To book otherwise. That is worked out again at the end of each pass, because a visit can change without its job.

## What becomes what

- **Number:** "AR1234" is 1234. A job without a number, or with one that another job has, is left out and listed.
- **Contact:** Bigin's one contact is both the billing contact and the contact at the address. Without a person it is the company. The contact's address goes on the job, and is kept up to date while the job is open.
- **Partner:** Bigin's `Client`, when a partner here has that name. Other names are listed, and no partner is made up.
- **Type and make:** "Other" when Bigin's word isn't on our list, with Bigin's word in a note on the job. The list got "Electric oven / hob" and "Gas oven / hob", because Bigin doesn't tell an oven from a hob.
- **Parts:** Bigin's stage says only that there are parts. The job shows one part, "Parts from Bigin", as Needed, Quoted or Ordered. Once the job is worked on here it is a part like any other, and the office can give it its real name (ADR 0025).
- **Visits:** the day without the time (ADR 0007), done once somebody saved a result or a report. The technician's report, the other findings and the result go in the notes.
- **Who goes:** the user with the same email. Without one, the name from Bigin is kept with the visit and it gets a list of its own in the planner.

A record that is left out, or a name that is unknown, is put right in Bigin or in Settings. "Read everything again" then brings it in.

## Deleted in Bigin

A visit that is deleted in Bigin goes here too, so that nobody drives to it. A deleted job stays and is listed, because deleting may have been a mistake. When Bigin won't say what was deleted, the rest of the copy still counts and the screen says so.

## Not copied

Photos and files (#57), Bigin's list of dated notes, its time of a visit, and the day on which a job was closed: Bigin doesn't record that, so only a job that closes while the copy runs gets one.

## Consequences

- A job made here before the switch gets a number from AR90001 up (`FIRST_OWN_NUMBER`, #50), because Bigin still gives out its own. At the switch the numbers carry on from the highest one in Bigin, and not from this range (ADR 0030).
- A usual pass takes two scheduled runs, so a change shows within 30 minutes on Cloudflare's smallest plan.
