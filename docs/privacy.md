# What the app stores, where, and who can see it

Written for the privacy check (#44) on 25 December 2026. Change it when a table, an outside service or a role changes. It is not legal advice: the owner confirms the points at the end, with a lawyer where needed.

## What is stored

| What | Details | Who can see it |
|---|---|---|
| Contacts and companies | Name, phone numbers, email, addresses, the company a person belongs to, notes, and a history of what somebody changed, with what it was before and who did it | Office and owner. A technician sees only the person at the address and the billing contact of their own jobs, by name and phone number, and no email |
| Jobs | Address, gate code, partner and order numbers, the parts with their supplier and who moved them, the numbers of quotes, invoices and purchase orders, the appliance with its serial number and purchase date, the problem, a history of every change with who made it, and who went through an open job before the switch from Bigin | Office and owner. A technician sees the jobs they have a visit on, the open jobs that are assigned to them, and a job they have a to-do for until it is ticked off, with the partner's name and, while the job is open, the gate code. Never the fee, a price, or a partner, quote, invoice or order number. Of other jobs for the same serial number a technician reads the problem, what was done and the parts fitted, without the names, addresses, phone numbers, emails and gate codes that the app can recognise. A name that somebody only typed in a report, and that isn't one of the job's contacts, can't be recognised (ADR 0027) |
| Visits | Day, technician, the report with its result, the parts, and who had the visit before it was moved to somebody else or taken off | Office and owner. A technician sees all the visits of a job they can see |
| To-dos | What to do, for whom, by which day and for which job, who made it, and who ticked it off and when | Office and owner. A technician sees their own |
| Photos | The picture, what is on it, and who added it and when. A signed release form can hold a name and a signature. A photo is drawn again on the phone before it is sent, which leaves out the place and the phone that are hidden in the original | The same people as the job, after signing in. There is no public link |
| Client messages | Which message, for whom, at which number, the text, and who opened it in WhatsApp | Office and owner |
| Messages that were read for a new job | Only how many on the last day, so that it can't run up a bill. Never the text | Nobody, on any screen |
| The list of what was read from Zoho Books | One file with, for each quote, invoice and purchase order, its number, date, status, what somebody typed as its reference, and its job. No amounts and no names, except a name that somebody typed in the reference. Switched off until the owner says so (ADR 0028) | Owner |
| Files and a full backup of Bigin | Every photo and file on a record in Bigin, and a list of everything in it: contacts, companies, jobs, visits, tasks, calls, products and notes. It holds what anybody ever typed there. Switched off until the owner says so (ADR 0029) | Owner, for the lists. Photos on a job: the same people as the job. Other files on a job: office and owner |
| What was deleted because it was old | How many jobs, photos and contacts, when, and which owner approved it. For each month how many of its jobs are deleted. No names (ADR 0031) | Owner |
| Users | Name, email, phone, role and last sign-in | Owner. The office sees the technicians' names in the planner |
| Sign-ins | A fingerprint of each session and each code, never the code or session itself, and the number of tries per network address in the current hour | Nobody, on any screen |

Not stored, and there is no field for it: ID numbers, card numbers, bank details, passwords and payments. The app warns when somebody types a number that looks like one of these into a problem, a note, a visit report, a message or the box for a pasted message.

Technicians' locations are not asked for or stored.

## Where

| Where | What | Notes |
|---|---|---|
| Cloudflare D1 | Everything above except the photos | In Western Europe. Encrypted by Cloudflare |
| Cloudflare R2 | The photos, the list of what was read from Zoho Books, and the files and backup of Bigin | In Western Europe. The app makes no public link to a photo. Leave public access to the bucket switched off |
| Resend | Staff email addresses and their sign-in codes | No client details are in an email |
| WhatsApp | The text that somebody opens in WhatsApp, and the number it is for | From then on it is in that person's own WhatsApp, on their own phone. The number and the text are in the link that opens WhatsApp |
| Bigin | Still the place of record. The app can only read it, once the copy or the backup is switched on | |
| Zoho Books | Quotes, invoices, payments and purchase orders are made there by hand. The app sends nothing to it. Once that part is on, the app reads the lists and keeps only the numbers and what is in the list above | The key for it can only read |
| Cloudflare Workers AI | Nothing of a client yet: the part that uses it is switched off, and it only gets made-up messages (ADR 0023). Once it is on, the whole pasted text goes there, with the names, numbers and address in it | Its terms, read on 26 December 2026: Cloudflare doesn't train on the text and doesn't keep it after the answer ([data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)). They don't say in which country it is read. The model is `JOB_READER_MODEL` in `wrangler.jsonc`. The app refuses to send a text that seems to hold an ID, card or bank account number |
| Phones and computers | Nothing from the server is kept. What somebody searches for stays in the open tab, and never in an address | One exception: a visit report that a technician typed stays on that phone until it is saved. See below |

**An unsent report on a phone** holds what the technician typed: the result, the report in their words, the parts, and a changed model or serial number. The app adds only the ids of the visit and the person, and no name, phone number or address. The phone's own screen lock protects it. It goes when the report is saved, when the technician throws it away, or when they sign out, after a warning. Somebody else who signs in on that phone doesn't see it. "Sign out all devices" doesn't remove it, and it can't be sent until that person signs in again.

**An unsent photo** is kept only while the app is open, and goes when it is closed. The app doesn't store it on the phone. Whether the phone keeps a copy of a photo that was taken with its camera is up to the phone.

## How it is protected

- Everyone has a login of their own and signs in with a code by email. Codes work once, for ten minutes and for five tries, and tries are limited per person and per network.
- The server checks the role on every request. `test/server/access.test.ts` tries every route as nobody, a technician, the office and the owner.
- A lost phone: **Menu → Users → the person → Sign out all devices**. It works on that phone's next request.
- A technician stays signed in for 90 days, and the office and the owner for 14.
- The app loads nothing from other websites, and other websites can't show it inside theirs (`src/web/public/_headers`, `src/worker/security-headers.ts`).
- Nothing is kept of who opened which page. When something goes wrong, the log gets the kind of error and the place in the code, and never what somebody typed.

## How long

| What | How long |
|---|---|
| Sign-in codes, sessions and counts of tries | Deleted in the night after they run out |
| Gate codes | Wiped when the job closes |
| A pasted message for a new job | Not kept by the app. It is gone when somebody leaves the form or saves the job |
| An unsent report on a phone | Until it is saved, thrown away or signed out |
| An unsent photo | Until it is sent, or the app is closed |
| Jobs, with everything on them | Until the owner decides. 5 years after closing is the suggestion. The part of the app that does it is built and switched off (ADR 0031). Once it is on, the owner approves a list every month, and nothing goes without that |
| Photos | The same way. 2 years after the job is closed is the suggestion |
| Contacts | Go once no job and no message needs them, and nobody changed them for as long as jobs are kept |
| The full backup of Bigin | The same way, as a whole. 1 year after it was saved is the suggestion. A photo on a job is in the backup only once, so it leaves the backup when it is deleted from the job |
| What is deleted | Gone from the app and the photo storage at once. Cloudflare can still put the database back to a point before it, for 30 days on the Workers Paid plan and 7 days on the free one. After that it is gone there too |
| Test records | Until the owner clears them, once, before real records come in (**Settings → Clear the test records**, ADR 0032). Everything goes together, also the photos |
| A copy that somebody downloaded or exported | Until that person deletes it. The app doesn't know of it |

Until that part is on, a contact without jobs or messages can be deleted, and a photo can only be taken away by who added it, until the report of the visit is in or the job is closed.

## Putting the database back to an earlier point

Cloudflare keeps every change to the database: for 30 days on the Workers Paid plan and 7 days on the free one ([Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)). Photos aren't part of it: a photo that is deleted is gone.

It replaces the whole database, so everything saved after that moment is lost. Write that moment down, tell everyone to stop working, and then, on a computer that is signed in to Cloudflare (`npx wrangler login`):

```bash
# 1. Keep a copy of how it is now. It holds client details: delete it when you are done.
npx wrangler d1 export DB --remote --output before-restore.sql
# 2. Find the moment, in South African time.
npx wrangler d1 time-travel info DB --timestamp "2027-01-15T09:30:00+02:00"
# 3. Go back to it. Write down the bookmark it prints: that one undoes this.
npx wrangler d1 time-travel restore DB --timestamp "2027-01-15T09:30:00+02:00"
```

Then deploy the version of the app that belongs to that moment if there was a database change in between.

Tried on 25 December 2026 with made-up records, on a copy on a development computer: a saved copy was put into an empty database after the first one was damaged on purpose, and every table and record came back the same. Time Travel itself only works at Cloudflare, and hasn't been tried yet. `docs/restore-trial.md` has the steps to try it on a spare database.

## For the owner to confirm

Under the Protection of Personal Information Act (POPIA):

1. **Information officer.** Who it is, and that they are registered with the Information Regulator.
2. **Telling clients.** Where clients can read what is kept about them, why, and who gets it, such as partners and suppliers.
3. **Outside South Africa.** The data is kept in Western Europe. Confirm that the terms with Cloudflare and Resend cover this, and keep a copy of their data processing agreements.
4. **How long.** How long to keep jobs with their messages, photos, and the full backup of Bigin. The suggestions are 5, 2 and 1 years. Ask the accountant whether the law wants some of it longer. The part that deletes them can then be switched on (`oldRecords`).
5. **A client who asks.** Who answers when a client wants to see, correct or remove their details. The history of a job, and of a contact, also holds what a field was before a change. Once `oldRecords` is on, the owner can save everything about one person as a zip, or delete it with all of their jobs. The lists in the backup of Bigin, Zoho Books, and chats on the phones of staff have to be looked at by hand.
6. **Staff phones.** Staff use their own phones and their own WhatsApp, so chats with clients stay there. Agree on a screen lock, telling the owner at once about a lost phone, and what happens to those chats when somebody leaves.
7. **When something goes wrong.** Who decides, and who tells the Information Regulator and the clients.
8. **Access to Cloudflare, GitHub, Resend and the mailbox.** Whoever can open these can reach the data, or the sign-in codes. Confirm who has access, and that two-step sign-in is on.
