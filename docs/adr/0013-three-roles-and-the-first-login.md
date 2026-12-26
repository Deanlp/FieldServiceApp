# Three roles, and how the first login is made

Agreed on 25 December 2026 (#36).

Everyone signs in with a 6-digit code sent to their email address. There are no passwords and no shared logins.

- **Three roles.** An owner does everything. The office does the work on jobs, contacts and visits, but can't open the settings or the users. A technician sees their own visits and the history of those jobs, and what is assigned to them (ADR 0021). Since #46 that includes the partner's name, because of the release form, and the billing contact's name and number, because "Job finished" can go to them. It leaves out every price and the numbers of partners, quotes, invoices and orders.
- **A lost phone.** The owner presses "Sign out all devices", or switches the login off. Both work on that person's next request, and the app then clears the screen. Nothing from the server is kept on a phone (`cache-control: no-store`).
- **An owner is always left.** Nobody can switch off their own login or change their own role, and the database refuses a change that would leave no owner.
- **Users are never deleted.** Old visits and notes keep their name.
- **The first login** is made at `/setup`, with a key that only somebody with access to the Cloudflare account can set. The page works until somebody has signed in, so that a mistyped address can be put right, and never after that.

## Considered Options

- Open sign-up: rejected. The app holds client details, so the owner adds each person.
- Making the first login by hand in the database, or with a command: rejected, because the owner should be able to do it from a phone.

## Consequences

- Without a mail service nobody can sign in, and the sign-in page says so.
- Changing somebody's email address or role signs them out.
