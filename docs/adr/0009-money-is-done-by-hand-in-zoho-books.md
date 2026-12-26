# Quotes, invoices and payments are done by hand in Zoho Books

Agreed on 25 December 2026. ADR 0002 still stands: Zoho Books is the ledger of record. This replaces the parts of it where the app creates estimates and pushes jobs.

A person makes every quote, invoice, payment and purchase order in Zoho Books. The app never writes to Zoho Books in this version. It can hold their numbers on a job (ADR 0026), and it holds no prices, no price list and no bank details.

Closing a job never waits for payment.

## Consequences

Searching the Zoho Books item list for parts is switched off (`itemSearch` in `src/domain/features.ts`), so parts are typed in. The app reads the numbers of quotes, invoices and purchase orders from Zoho Books, and nothing else (ADR 0028).
