# Test records are cleared once, before real ones come in

Agreed on 26 December 2026 (#100). The app is tried out with made-up jobs and contacts, and those have to be gone before the first copy from Bigin. The owner clears them with one button in Settings: every job and contact with everything on them, also the photos. Logins, partners, settings and lists stay, and the jobs start at the first number again.

A button that deletes everything is the most dangerous one in the app, and the app can't tell a made-up name from a real one. So:

- **It works once.** After that everything in the app counts as real. The app keeps when it was done, by whom, and how many records went, without names.
- **It never works once something real may be here:** when the copy from Bigin or the backup has started, when something is linked to Zoho Books, when the business has switched, or when there are more than 50 jobs or 100 contacts. A check of Bigin doesn't count, because it adds nothing.
- **The owner sees every job and contact by name**, and says that all of them are made up. Only the list that they saw goes. When something was added or changed since, nothing goes.
- **All or nothing.** The records go in one step, which looks at all of the above once more. The photos go before that (ADR 0031), so when it stops in between, the same button finishes it.

What it can't stop: an owner who types in a real client without clearing the test records first, and then says that every name on the list is made up. That is why the names are on the screen. The database can then still go back to a point before it for some days (`docs/privacy.md`), but the photos can't.

## Considered options

- Marking each record as a test when it is made: rejected. Somebody forgets it, in either direction.
- Emptying the live database by hand: rejected. A mistake there hits everything, and the photos stay behind.
- A button that keeps working until the owner says that real work starts: rejected. Nobody would press that, and the button would stay for good.
