# AI fills in the form of a new job, and a person saves it

Agreed on 25 December 2026 (#51).

Jobs come by email, WhatsApp or phone, and somebody types them over. The office can paste the text on New job, and an AI service reads the fields from it.

- **It only fills in the form.** What it filled in is marked until somebody changes it. Nothing is saved until a person presses Save, on the same form with the same checks as without it.
- **The answer isn't trusted.** `checkAnswer` in `src/domain/job-note.ts` keeps a name, number, address, partner or make only when the message holds it, and an appliance only when it is on the list. So an instruction inside a message can at most fill in a wrong word that the message itself has. The description of the problem is the one field in the service's own words.
- **A field stays empty when the message doesn't say.** Reading another message takes away what the first one filled in, and leaves what a person typed.
- **People are found by phone number**, never by name alone. When more than one contact shares the number, a person chooses. Otherwise a new contact starts with what the message says.
- **The text isn't kept** or logged. It goes to the service and nowhere else, and not at all when it seems to hold an ID, card or bank account number.
- **It can't run up a bill:** at most 6 000 characters at a time and 60 messages a day for a business. `job_reader_use` holds the count.
- **The service sits behind an adapter**, `JobReader`. The owner chose Cloudflare Workers AI to try first (26 December 2026, #81). It is in the account that the app already has, so there is no new account or key, and by its terms it doesn't train on the text or keep it. The part stays switched off until the owner has seen how well it reads.
- **It is tried in the live app, on made-up messages only.** Workers AI has no local version, so the scheduled run asks each model once and keeps the answers in `reader_trial`. That table and the messages hold nothing of the business.

## Considered options

- Saving the job straight from the message: rejected. A wrong number or address would only show at the door.
- Reading the inbox by itself: not now. Somebody decides which message is a job.
- Fixed rules for each partner's email instead of AI: rejected. A WhatsApp or a phone note has no fixed form.
