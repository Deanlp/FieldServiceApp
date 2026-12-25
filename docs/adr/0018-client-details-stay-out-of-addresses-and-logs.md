# Client details stay out of addresses, logs and other websites

From the privacy check on 25 December 2026 (#44). `docs/privacy.md` says what is stored, where and who can see it.

- **Addresses hold record ids, job numbers, filters and days, never a name or a number.** A browser keeps addresses in its history and people share them. What somebody searches for is in the history entry of that tab (`find` in `src/web/router.tsx`), so Back and refresh still show the same search. A shared link to a search isn't possible any more. The browser tab of a contact says "Contact".
- **The log says what kind of error and where in the code, never what the error says.** An error can repeat what somebody typed. `logProblem` in `src/worker/log.ts` is the only way to write to it. Cloudflare's own request log is switched off in `wrangler.jsonc`, because it would keep every address.
- **The app loads nothing from other websites.** The headers in `src/web/public/_headers` make browsers hold it to that. Cloudflare serves the pages without the Worker, so the API sets its own headers.
- **Only the live app has an address.** Preview versions are switched off, because they would open the same database.
- **A number that looks like an ID, card or bank account number gets a warning**, and is still saved: a long number can be something else. It is checked on the screen only, and isn't sent anywhere or noted.

## Consequences

A fault that only happens live is harder to find: the log gives the place, and not the values. Ask the person what they did.
