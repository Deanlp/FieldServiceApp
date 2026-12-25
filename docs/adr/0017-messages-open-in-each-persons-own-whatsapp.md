# Client messages open in each person's own WhatsApp

Agreed on 25 December 2026 (#42). The app writes the message, a person checks it, and "Open in WhatsApp" opens their own WhatsApp on the right chat with the text filled in. They press send there. The app sends nothing.

- **The note on the job says "Opened in WhatsApp", never "Sent"**, because the app can't know. It keeps which message, for whom and at which number, the final text, who opened it and when, in `client_message`. A note is never changed.
- **The link is a real link** (`https://wa.me/`), not something a script opens later: a phone only goes to another app straight from a tap. The note is saved at the same moment, with `keepalive`, so that it still arrives when the browser goes to the background. When it doesn't, the screen says so and offers to note it again.
- **A number from another country** opens too, when it has its country code (`src/domain/phone.ts`). A short list of the codes in use decides that, not a package with every country's rules, so a number can look right and still not exist.
- **A number that isn't valid** can't be opened. The screen says "Check this number" and offers to copy the text. That isn't noted.
- **Somebody with more than one number** is messaged on the first valid number that isn't a South African landline.
- **Technicians have two messages**, On the way and Job finished, only from a visit of their own. `src/worker/messages.ts` guards that, not the screen. As on the agreed screens, they can choose between the person at the address and the billing contact, so on that screen they see the billing contact's name and number.
- **A job that is still copied from Bigin** has its messages too, because a note changes nothing about the job. From a visit copied from Bigin, only the technician's own report goes into a message, and not the other findings.

## Consequences

One shared WhatsApp number, or messages that the app sends itself, would need WhatsApp's own business service. The note then gets a state of its own.
