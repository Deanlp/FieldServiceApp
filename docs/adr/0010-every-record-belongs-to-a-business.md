# Every record belongs to a business

Agreed on 25 December 2026 (#33).

The app starts with one business and should be able to hold more, in one database. Users, contacts, jobs, visits, parts, photos, pick-lists and settings each have a `business_id`. Rows that only hang off one of these, such as a contact's phone numbers or a job's timeline, take it from their parent.

The business comes from the signed-in user, in one place: `requireUser` makes `c.var.db`, and `src/worker/business.ts` fills in `:business` in every query. It is never read from what the browser sends. A query on a table with a `business_id` that leaves `:business` out fails.

The database guards it too. `business_id` can't be empty, and the links between jobs, contacts, visits, parts and photos include it, so a job can't point at another business's contact.

## Considered Options

- A database per business: rejected for now. It separates them fully, but every change to the tables would have to run on each one.
- Adding it once there is a second business: rejected, because it means changing thousands of live records.

## Consequences

- Job numbers, pick-lists and settings are per business.
- An email address is the login, so it can be used once in the whole app.
- The Zoho Books and Bigin keys on the Worker belong to the first business. No other business can use the parts that need them.
- Signing up a second business, billing and branding are not built.
