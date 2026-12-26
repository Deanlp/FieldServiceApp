# Earlier jobs for the same appliance

Agreed on 25 December 2026 (#55).

- **The serial number says that it is the same appliance.** Spaces, dashes, other signs and capitals don't count. "N/A", "unknown", zeros only and anything under five characters never match.
- **The database works out the number that is matched** (`job.serial_key`), so every way a serial number gets on a job counts, the copy from Bigin included.
- **"Seen before" shows on the job, for the office and the technician,** with the date, the problem, what was done and the parts fitted. It also shows under a serial number while somebody types it on New job or a visit report. A job that nobody has seen before shows nothing extra.
- **A technician isn't told who the earlier job was for.** The answer has no name, address or number, and in what people wrote the app leaves out the names and addresses of that job's contacts, and anything that looks like a phone number, an email address or a gate code. It does so also when the client is the same.
- **A technician can only open an earlier job that was theirs.** Of any other they read what is in the list.

## Considered options

- Leaving out everything that somebody wrote on an earlier job: rejected. What was wrong and what was done is the reason to show it. What stays is a name that is only in the text itself, such as a tenant who isn't a contact.
- One record for each appliance, with its jobs: rejected. It needs somebody to keep it right, and the serial number does the same.
