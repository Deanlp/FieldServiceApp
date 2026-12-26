# One record for each part, from needed to fitted

Agreed on 25 December 2026 (#53).

- **A part is one record on a job.** It goes through six steps:

| Status | What moves a part here |
|---|---|
| Needed | The technician lists it in the visit report, or the office does. Or the one that came was the wrong part |
| Quoted | The office made the quote in Zoho Books |
| Approved | The client paid, or the partner agreed |
| Ordered | The office placed the order. The supplier, the order number in Zoho Books and the day it is expected are optional |
| Arrived | The office received it |
| Fitted | A visit ended as Finished |

- **Steps can be skipped**, because not every part needs a quote. A mistake goes one step back.
- **Every step keeps who and when**, in `part_event`. What a visit report says about parts is there too, under its visit.
- **The job stands where its last part stands.** It moves once every open part got that far: to Waiting for approval, Waiting for parts, and To book when the last one arrives (ADR 0011). A job in the workshop goes back to In progress. A job with a visit planned stays where it is.
- **A quote covers all the parts of a job**, so marking the quote as sent or approved on the job moves its parts too. The Parts screen can move all parts of a job that stand in the same place.
- **A wrong part is the same record.** It goes back to Needed, with a short note and how often it happened. So the next order is for the same part, and the job shows what went wrong before.
- **No prices.** They are in Zoho Books (ADR 0009). A technician sees no supplier and no order number.
- **A part in a report can't be removed.** Correcting the report takes it off.

## Considered options

- Keeping what is needed and what is ordered in two tables: rejected. The two had to be linked by hand, and nothing showed that a part was quoted or approved.
- One order with several parts in it: rejected. The order is in Zoho Books, and its number is on each part.
- A status "Wrong part": rejected. Somebody would have to list the right one again.
