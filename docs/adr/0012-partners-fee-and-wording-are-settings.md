# Partners, the fee and message wording are settings

Agreed on 25 December 2026 (#35).

The owner changes these on the Settings screen, without a developer. Another business can have its own (ADR 0010).

- **Partners** are a list of their own, no longer contacts with a tick. A partner has a name, an on or off switch, and two rules: "asks for a photo of the signed release form" and "warranty jobs join the monthly SMEG claim". The code looks at the rules and never at the name. A partner that is switched off leaves the dropdown, and old jobs keep it. Partners are never deleted.
- **The fee, the name in messages and the cover period** are read each time a message is written. The fee and the cover period start empty, and nothing in the code guesses them.
- **The wording** of each message starts from `src/domain/message-wording.ts`. Only a wording that the owner changed is saved. Words in square brackets are filled in from the job or the settings, and a word that the app can't fill in is refused when the wording is saved.

## Considered Options

- Keeping partners as contacts: rejected. A partner is chosen from a short dropdown, and the rules have no place on a contact.
- Fixed wording in the code: rejected, because every change would need a developer.

## Consequences

- A warranty job needs a partner. Without one, nothing says whether it joins the claim, and it could close without being claimed.
- How a job came in (`lead_channel`) is no longer asked. The column stays, for the statistics screen that is switched off.
- Only the owner can open or change the settings. The office sees the list of partners that are switched on.
