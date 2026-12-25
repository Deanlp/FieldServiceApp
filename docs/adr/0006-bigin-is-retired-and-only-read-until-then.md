# Bigin is retired after the switch, and only read until then

Agreed on 25 December 2026. Supersedes ADR 0005 where it says that Bigin stays.

The app replaces Bigin. Until the owner trusts the app, Bigin keeps running as it does today, and the app only copies from it: contacts, companies, jobs and visits (#38, #39). The app never writes to Bigin. Then there is one switch day (#58), and after it all work happens in the app.

This ends the push of new and changed **Contacts** to Bigin. The push to Zoho Books ends too (ADR 0009).

## Consequences

Until the switch, Bigin is right wherever the two differ, and a copy may overwrite what the app holds. The code that pushed to Bigin has since been taken out (ADR 0015). The push to Zoho Books stays in the repository, switched off (`contactPush` in `src/domain/features.ts`).
