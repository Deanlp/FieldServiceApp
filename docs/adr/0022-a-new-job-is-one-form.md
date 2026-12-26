# A new job is one form, with two people, one address and one appliance

Agreed on 25 December 2026 (#50).

- **Two people.** A job has a contact at the address and a billing contact. They are the same person unless somebody unticks that. Either can be found by phone number, name or company, or added on the way, and what was already filled in stays.
- **An address of its own.** It starts as the contact's address. Changing it changes only the job.
- **One appliance.** "Same address, another appliance" on a job starts the next one with the same people, address and gate code. The partner, the fee and the appliance are asked again.
- **One question about the fee**, with three answers: "Client pays before the visit", "None, partner job" and "None, SMEG warranty". It fills in `fee_before_visit` and `warranty` together. Editing a job asks it the same way.
- **A warranty needs a partner that joins the monthly claim** (ADR 0012), or the job would never be claimed. The server refuses it otherwise. For such a partner nothing is chosen beforehand, because the job can also be out of warranty.
- **A warning, never a block,** when the job may be there already: the same partner number on any job, or an open job for the same person or phone number and the same kind of appliance. The billing contact doesn't count, because an agent has many jobs.

## Considered options

- Choosing the contact on a screen of its own first, as before: replaced. The agreed screens have one form, and #51 fills in that same form from a pasted message.
- Refusing a job that looks the same: rejected. A home can have two ovens.
