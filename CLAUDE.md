# Happy Home Field Service

Job-management app for Happy Home Appliance Repairs (Pty) Ltd, Cape Town. Read `GLOSSARY.md` before naming anything, `docs/adr/` before changing architecture, and `docs/design/screens/` before building a screen. The plan is GitHub issue #29.

Defaults: South African English, ZAR, POPIA applies to all customer and technician personal information.

## Working rules

- Examples, tests and screenshots always use made-up people, addresses and tickets. Ticket numbers start with 000.
- In `src/worker/app.ts`, mount routes a Technician may use before the Office-only ones. The routers mounted at `/` guard everything that comes after them.
- Parts left out of the first version are switched off in `src/domain/features.ts`. Don't build on them, and don't delete them. A new route of such a part goes in `FEATURE_ROUTES` in `src/worker/app.ts`.
- D1 accepts at most 100 bound values in a query. For a list of ids, use `selectByIds` in `src/worker/by-ids.ts`.

## Agent skills

### Issue tracker

GitHub Issues on `deanlp/fieldserviceapp`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
