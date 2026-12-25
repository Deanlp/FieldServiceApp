# Every screen has its own address, and one look

Agreed on 25 December 2026 (#37). The look comes from the agreed screens in `docs/design/screens/`.

- **Addresses.** `/jobs`, `/jobs/AR9010`, `/planner`, `/parts`, `/people`, `/people/<id>`, `/settings` and `/users` for the office and the owner. `/my-day`, `/my-jobs`, `/visits/<id>` for a technician. Filters and the day of the planner are in the address too. Back, refresh and a shared link therefore work, and after signing in again a person is back where they were.
- **A Job's address is its number**, because that is what people read out and send to each other. The server accepts the number wherever a Job is opened, within the person's own business.
- **An address gives no access.** The server decides what a person may see. The lists of screens per role only decide what is offered.
- **One look.** The colours, in light and dark, are set once at the top of `src/web/styles.css`. The font file is part of the app. Nothing loads from another website.
- **One way to say things.** `Page`, `useLoad`, `say` and `explain` in `src/web/ui.tsx` hold the heading, loading and trying again, short confirmations, and errors in plain words.

## Considered Options

- A routing library: rejected. The app needs a list of addresses, a link and a way back, which is about a hundred lines (`src/web/router.tsx`).
- A Job's id in its address: rejected, because nobody can read it out.

## Consequences

- A new screen needs an address, a place in the list for its role, and a line in the browser test.
- The browser test needs Chrome. GitHub's machines have it.
