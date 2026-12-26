# Contacts and companies are kept in two lists, and can be merged

Agreed on 25 December 2026 (#52).

- **A company is a contact of another kind.** Both sit in `contact`, so either can be on a job. A contact can belong to one company, or to none. Taking a contact out of a company, or deleting the company, keeps the contact and its jobs.
- **A company page shows the jobs of all its contacts**, with who it is and whether they are at the address, billing or both.
- **Every change is in the history:** who, when, and what it was before. Changes that come from Bigin aren't, because Bigin has them.
- **A contact on a job can't be deleted**, in either role. Nor can one with a message in the history of a job, also once they are off that job (#87).
- **Merging is only for the owner**, because it can't be undone. The owner sees both and chooses what to keep. The jobs, messages, contacts and history of the other one move over, and the history of each job and of the contact says so.
- **What comes from Bigin stays read-only until the switch** (ADR 0015), so it can't be deleted or merged here either.

## Considered options

- A table of its own for companies: rejected. A job can be for a person or a company, and would need two links for each role.
- Finding doubles by itself and merging them: rejected. A family or an office can share a number. The app only warns.
- Keeping a merged contact as a hidden record: rejected. The history has what it was, and nobody has to know about hidden ones.
