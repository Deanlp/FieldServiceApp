# Contacts and companies are copied from Bigin, one way

Agreed on 25 December 2026 (#38). Builds on ADR 0006: until the switch (#58), Bigin is right and the app only reads it.

- **No code can write to Bigin.** The push of contacts to Bigin is taken out, not only switched off. `src/worker/adapters/bigin.ts` has one way to Bigin's data and it is a GET. The key it uses gets a reading scope only, so Bigin itself would refuse anything else.
- **Switched off for now.** `biginCopy` in `src/domain/features.ts` stays off until the privacy check (#44) is done and the owner says so.
- **Check first.** A check reads all of Bigin and adds or changes no contact. It shows how many would be added, joined or left out, and what a person should look at. The copy can only be started by the owner, after a check of at most a week old.
- **A page at a time.** A pass reads companies, then people, newest change first, and then jobs and visits (ADR 0016). Each page's changes and the place to go on from are saved together, so a pass that stops goes on from the same page. While the owner's screen is open it asks for one page after the other. Otherwise the schedule does a few pages every 15 minutes, as many as stay inside the limits of Cloudflare's smallest plan.
- **After the first pass** each run asks only for what changed since ten minutes before the last one began.
- **Who is who.** Bigin's own id is kept with the contact (`contact_bigin`). Without one, a contact that was already here is joined when exactly one has the same number or email. With two, the Bigin record is left out and listed for a person. Two Bigin records are never joined to each other: the screen lists the numbers and emails that they share.
- **A copied contact is read-only here** until the switch (ADR 0030), and says "Change this in Bigin".

## What is copied

Name, all phone numbers, email, address, Bigin's Description (as notes) and the person's company.

- A number that isn't a valid South African one is kept as it was typed and marked "Check this number".
- Street and suburb are filled apart when Bigin has both. Otherwise all of the address goes in the street line. Only the country "South Africa" is left out.
- A person's company is kept in `contact_company` and not in a column on `contact`. That lets the database itself refuse a company of another business, without rebuilding the contact table.

## Not copied

- Bigin's list of dated notes on a contact, its photos, its tags and its own custom fields.
- Deleting: a contact that is deleted in Bigin stays here until the owner removes it.

## Consequences

- A check keeps names, numbers and emails that more than one record has, for a week at most.
- The order of the pages rests on Bigin sorting by its Modified Time. The app stops with an error when an answer comes in another order, because it could then miss changes.
