# Old records go, after the owner has looked at the list

Agreed on 25 December 2026 (#59). POPIA says not to keep people's details longer than needed. This is how the app gets rid of them. It is switched off (`oldRecords`) until the owner has said how long to keep records.

- **The owner sets three periods:** for jobs, for their photos, and for the full backup of Bigin. 5, 2 and 1 years are suggestions on the screen. Until the owner saves them there is no list, and nothing can be deleted.
- **A list comes first.** The app makes it in the first night of every month, and the owner gets a to-do when there is something on it. The owner opens it, leaves out what is still needed, says that they looked, and approves it. Only what is on that list goes. A list that changed since the owner saw it can't be approved, and one that nobody approves is replaced by the next.
- **An open job is never on it**, however old, and neither is a job with an open to-do. Just before something goes, the app looks once more whether it still may. A job that was opened again, or a contact that was used again, stays.
- **It counts from the day the job was closed.** Bigin doesn't say when its jobs were closed. For those it is the last day on which something is known to have happened: when the job was made, its last visit or its last photo. The list says "about" with such a day.
- **A job goes with everything on it:** visits, parts, messages, to-dos, numbers of quotes and invoices, history, photos and files. What stays is how many jobs of each month are deleted, without names, and the highest number among them, so that no new job gets that number.
- **A contact goes** once no job and no message needs it any more and nobody changed it for as long as jobs are kept. Of a contact from Bigin it isn't known when it was last changed there, so it goes with its last job. One that came without any job counts from the day it was copied. A company with contacts stays.
- **Files first, then the records.** They can't go in one step, because the photos are in another storage. When it stops in between, the same few are done again, so no photo is left behind without a job that points to it.

## What came from Bigin

- It stays until two days after the switch. Before that the copy would bring it back, or the business could still go back (ADR 0030). It also stays while its files are still being copied.
- **A photo from Bigin is stored once, for the job and the backup** (ADR 0029). So deleting it takes it out of the backup too. That is meant: a photo that is still in a backup isn't deleted. Its id stays, without its name, so that it is never copied or hung on a job again.
- **The lists of the backup can't lose one person.** They are files as Bigin made them, with everybody in them. So the backup goes as a whole, and has a period of its own, which can be short: it is there for when something turns out to be missing after the switch. All of its files go with it, except those on a job that is still here. Those stay with that job.

## One person who asks

The owner can save everything about one person as a zip, with a text file and the photos, or delete it. The text is plain, because a job can hold something about somebody else that has to come out before it is sent.

Deleting takes the contact and every job they are on. It is refused while one of those is open. When somebody else is on a job too, such as a landlord, the screen says so first: to keep that job, somebody changes who is on it before. The whole name also goes from the history and texts of other jobs. What can't be found is a name that was typed in another way. For a company there is no such button, because it would take all jobs of a partner.

## Considered options

- Deleting by itself once something is old enough: rejected. It can't be undone, and a record can be needed for a reason that the app doesn't know, such as a dispute.
- Taking the names out and keeping the job: rejected. Names are also in reports, histories and photos, so it would only look as if they were gone.
- Keeping a photo in the backup when its job loses it: rejected, as above.
- Taking one person's lines out of the backup: rejected. It means rewriting zip files of Bigin, and a mistake there spoils the backup.
