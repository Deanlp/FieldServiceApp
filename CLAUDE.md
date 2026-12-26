# Happy Appliances field service app

Job-management app for Happy Home Appliance Repairs (Pty) Ltd, Cape Town. Read `GLOSSARY.md` before naming anything, `docs/adr/` before changing architecture, and `docs/design/screens/` before building a screen. The plan is GitHub issue #29.

Defaults: South African English, ZAR, POPIA applies to all customer and technician personal information.

## Working rules

- Examples, tests and screenshots always use made-up people, addresses and tickets. Ticket numbers start with 000.
- In `src/worker/app.ts`, mount routes a Technician may use before the Office-only ones. The routers mounted at `/` guard everything that comes after them.
- Parts left out of the first version are switched off in `src/domain/features.ts`. Don't build on them, and don't delete them. A new route of such a part goes in `FEATURE_ROUTES` in `src/worker/app.ts`.
- Every record belongs to a business (ADR 0010). A new table gets `business_id TEXT NOT NULL REFERENCES business(id)` and a place in `OWNED` in `src/worker/business.ts`, unless its rows only hang off a parent that has one. A link to another such record includes the business: `FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id)`.
- After sign-in, routes use `c.var.db`, never `c.env.DB`, and write `:business` in their queries. Never take the business from the request. Check that a parent belongs to the business before reading or changing rows that only hang off it.
- A Job's status and labels change in one place: `applyJobEvent` in `src/worker/jobs.ts`, which asks `src/domain/job-lifecycle.ts` (ADR 0011). Never write `job.status` anywhere else, except in the copy from Bigin (`src/worker/bigin-jobs.ts`, ADR 0016).
- A Visit has a day, a Technician and a place in that day, and no time (ADR 0007). Work out `visit.position` in the same statement that saves it, as `atTheEnd` in `src/worker/visits.ts` does, and sort by it. `start_time` and `duration_minutes` are old: write `''` and 0, and never show them.
- What is known about a Job changes through `PATCH /jobs/:id`. `readDetails` in `src/worker/jobs.ts` checks it for a new Job and for a change alike, and the history says what each thing was and is now. A new field goes in both, and in `WORDS`.
- The line that says what happens next comes from `src/domain/next-line.ts`, for the list and the Job's page. Write a day in words with `src/domain/day.ts`.
- The client messages are written in `src/domain/client-messages.ts`, from the wording in the settings. What isn't known stays in square brackets. Never give that module a gate code, a price or a bank detail.
- A client message is opened in the person's own WhatsApp, and never sent by the app (ADR 0017). `src/worker/messages.ts` gathers the facts and keeps the note. On screen it is "Opened in WhatsApp", never "Sent".
- A gate code never goes in the history, a message or a log. `applyJobEvent` wipes it when the Job closes.
- Never test a partner's name. What a partner needs is a rule on the `partner` table that the owner can tick (ADR 0012).
- Fees, names and message wording come from `loadSettings` in `src/worker/settings.ts`, read each time. Leave real amounts out of the code and tests.
- Who may do what is guarded in the worker with `requireOwner` and `requireRole`, never only by hiding a button (ADR 0013). `test/server/access.test.ts` takes a new route for an office route, unless you add it to another list there.
- What a Technician gets comes only from the routes under `/my`: their own Visits and to-dos, and the Jobs they may open. `MAY_OPEN` in `src/worker/sql.ts` is the one place that says which (ADR 0021). Never select a price, the fee, an email address, a supplier, or a partner, quote, invoice or order number there, and the gate code only while the Job is open. `test/server/technician-day.test.ts` checks the data that is sent.
- A visit report is saved in `src/worker/close-out.ts`, for the Technician and the Office alike, and must never be lost or saved twice (ADR 0019). Taking a Visit away from somebody leaves a row in `visit_before`, so use `takeOff` or the route that moves it.
- Only what a Technician typed into a report is kept on a phone, through `src/web/unsent.ts`: ids and their own words, and never a name, number or address of a client. Everything else stays on the server (ADR 0003).
- A part is one record from needed to fitted, also when the wrong one came (ADR 0025). Every step goes in `part_event`, and a step from a Visit report has its `visit_id`. The Office moves parts with `movedTo` in `src/worker/part-moves.ts`. Never match parts by their number: a Technician doesn't always know it. Write a part with `partText`.
- Jobs for the same appliance are found by `job.serial_key`, which SQLite works out from `serial_number`, and `serialKey` in `src/domain/serial-number.ts` (ADR 0027). What a Technician reads of an earlier Job goes through `withoutClient`, always.
- A photo hangs on a Job and has a kind (ADR 0020). Everything about photos on the server is in `src/worker/photos.ts`, and on screen in `src/web/Photos.tsx`. Send one only through `addPhotos` in `src/web/unsent-photos.ts`, which gives it its id, and never store one on the phone.
- A pasted message for a new Job is read in `src/worker/job-reader.ts` (ADR 0023). Never save it, log it or put it in an error, and never save a Job from an answer: it only fills in the form. `checkAnswer` in `src/domain/job-note.ts` drops whatever the message or the lists don't hold. A new field goes in there and in `src/domain/sample-messages.ts`.
- The AI service is Cloudflare Workers AI, behind `JobReader` in `src/worker/adapters/workers-ai.ts`. Never give it a gateway, which can keep what is sent. `src/worker/reader-trial.ts` tries it on the made-up messages in the live app, and never on anything of the business.
- When a table, an outside service or a role changes, change `docs/privacy.md` too.
- Every screen has its own address and starts with `Page` (ADR 0014). Add it to the lists in `src/web/main.tsx`, link to it with `Link`, and add it to `test/browser/screens.test.ts`.
- Never put a name, phone number, email or anything typed in an address: pass it as `find` or `note` (ADR 0018). A screen with somebody's name as its title gets a `tab` too.
- Write to the log only with `logProblem`, and never what an error says.
- Put `PrivateNumberNote` under every box for a sentence or more.
- The app loads nothing from another website. `src/web/public/_headers` blocks it, so a part that needs one changes that file too.
- Colours are set once, at the top of `src/web/styles.css`. Read data with `useLoad`, confirm with `say("Saved")`, and word errors with `explain`, all in `src/web/ui.tsx`.
- On screen, write in sentence case with the words of the agreed screens: "New job", "Billing contact", "Planner", "People".
- Bigin is only read (ADR 0015). Never add a call that writes to it, and never edit a contact that has a row in `contact_bigin`, except in `src/worker/bigin-copy.ts`.
- The files and backup of Bigin are in `src/worker/bigin-backup.ts` (ADR 0029). The only POSTs to Bigin are the SELECT and the export in `src/worker/adapters/bigin-archive.ts`, which change nothing there. Save what a step did together with the place to go on from, and never read every row of `bigin_file` in a step or for the screen: the counts are in `bigin_backup`.
- The switch from Bigin is in `src/worker/switch.ts` (ADR 0030, `docs/switch-day.md`). Only the owner makes it, on the screen: never call `POST /api/switch/go` or `/back` on the live app, whoever asks. `here_at` on a job or contact from Bigin means that the copy leaves it alone, so every write of the copy has to look at it. A job gets its number from `NEXT_NUMBER` in `src/worker/job-numbers.ts` and nowhere else.
- Jobs, photos and contacts are only deleted for good in `src/worker/old-records.ts` and `src/worker/one-person.ts` (ADR 0031), after the owner's yes to that list or person, with the files before the records. Never approve a list on the live app, whoever asks. A new table or file that belongs to a Job goes in `deleteJobs` there, and what is about a person goes in `everythingAbout` too. The highest number of a deleted Job stays in `deleted_jobs`.
- Everything can be cleared once, in `src/worker/test-records.ts` (ADR 0032), and never when anything real may be here. Never call `POST /api/test-records/clear` on the live app, whoever asks. A new table with something of a client goes in `TABLES` there, and a new way in for real records, such as another import, goes in `REAL`.
- Zoho Books is only read (ADR 0028). `zohoBooksReader` makes GET calls and drops amounts and names as they come in: never add another kind of call, or a field about money, to it. A trial on `/books-links` writes nothing, in the database or as a file.
- A contact or company changes only in `src/worker/contacts.ts`, and every change there gets a line in `contact_event` (ADR 0024). A new field goes in `changesInWords`, and in the merge.
- A job that is still copied from Bigin is read-only (ADR 0016). `unlessFromBigin` in `src/worker/app.ts` guards every route under `/jobs/:id`, `/visits/:id`, `/my/visits/:id` and `/parts/:id`. A route that changes a job from another address needs that guard too. A visit from Bigin may be with somebody who has no login here.
- `app_user` holds one row that isn't a person, "Bigin copy". Leave out `is_system` rows wherever people are listed or counted.
- A phone number may be one that isn't valid, kept as typed. Check with `isPhone` before calling, messaging or matching, and show it with `PhoneLine`. A valid number can be from another country: only `isSaPhone` says that it is South African.
- A new route goes in the lists in `test/server/businesses.test.ts`, which fails until it is there.
- D1 accepts at most 100 bound values in a query. For a list of ids, use `selectByIds` in `src/worker/by-ids.ts`.

## Agent skills

### Issue tracker

GitHub Issues on `deanlp/fieldserviceapp`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
