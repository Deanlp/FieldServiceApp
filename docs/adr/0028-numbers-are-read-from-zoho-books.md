# The numbers of quotes, invoices and purchase orders are read from Zoho Books

Agreed on 25 December 2026 (#56). ADR 0009 still stands: a person makes every document by hand, and the app never writes to Zoho Books.

- **The app reads the lists of quotes, invoices and purchase orders, and puts each number on its job.** Only the owner can start it. It can be done again until the switch, and changes nothing where nothing changed.
- **Reading is all that it can do.** The part that reads makes no other call than a GET, and the key needs no right to change anything.
- **No money and no people.** Zoho sends amounts and names along with the lists. They are dropped as they come in, and are never kept, shown or logged.
- **A trial comes first, and it writes nothing.** It shows how many have a job, and every document that is left out with the reason. The button that saves only shows after a trial that went to the end.
- **The job is found by the link to Bigin that Zoho Books keeps on a document, and otherwise by the AR number** in its reference, or in one of the extra fields of a purchase order. When the two don't agree, or there is more than one AR number, the app reports it and a person decides.
- **A document that is void or cancelled gets no job.**
- **Zoho's id is kept with the number** (`book_number.zoho_id`). So a document that got another job or number moves with it, with a line in the history of each job. A number that somebody typed has no such id, and is never changed. A number that was read and then removed by hand comes back when it is read again: correct the document in Zoho Books instead.
- **The full list is kept as one Excel file** in the private storage where the photos are, and only the owner can download it. Each run that saves takes the place of the one before. The list of a trial can be downloaded too, straight from the screen, and is kept nowhere. The browser makes the file, because a long list asks more than a request to the server may take on the free plan.

## Considered options

- Asking Zoho Books for the documents of each job: rejected. That is one call for every job, and it wouldn't show the documents that belong to none.
- Choosing the link to Bigin when it differs from the number: rejected. A wrong number on a job is harder to find afterwards than a line on a list.
- Leaving out what Zoho's list doesn't say. Its description of the lists doesn't mention the link to Bigin. When it is missing the trial says for how many, and the app doesn't offer to save.
