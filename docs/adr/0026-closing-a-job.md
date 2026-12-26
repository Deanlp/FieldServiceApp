# Closing a job, and the list for the SMEG claim

Agreed on 25 December 2026 (#54).

- **One button after the check.** A **Warranty Job** of a partner that joins the claim goes to To submit to SMEG. Any other job closes, with a reason. An out-of-warranty job of the same partner just closes.
- **The month's claim is the jobs list, filtered by To submit to SMEG.** The office ticks the jobs that are in the claim and closes them together. Nothing else about the claim is kept (ADR 0008).
- **The list downloads as an Excel file**, with the ticket number, AR number, name, appliance, serial number, last visit and report. It holds every job in that status.
- **Closing never asks** about a payment, an invoice number or a photo. Closing a warranty job by hand, past the claim, shows a warning and is allowed.
- **Closing sets the date and wipes the gate code** for good. A closed month can be chosen in the list.
- **Opening a job again needs a reason**, which goes in its history. The gate code doesn't come back.
- **A job can hold numbers from Zoho Books:** quotes, invoices and purchase orders, more than one of each, typed by hand, also after it is closed. An order number on a part shows there too, and changes on the part.

## Considered options

- A CSV file: rejected. Excel drops the zeros in front of a ticket number, and with South African settings it puts a whole line in one column. An Excel file needs about a hundred lines of our own and no package.
- Closing several jobs in one request: rejected. Each one goes through the same step as a single job, so one that somebody else moved meanwhile doesn't stop the rest.
