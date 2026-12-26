# The files in Bigin come across, and Bigin is saved once in full

Agreed on 25 December 2026 (#57). It goes with the copy of contacts, companies, jobs and visits (ADR 0015 and 0016), and is meant to be done before Bigin is ended.

- **The owner sees the size and the cost first.** The app lists the files that Bigin has, which copies none, and waits. Nothing is copied until the owner says so on that screen, and the jobs have to be here first.
- **Bigin is only read.** Two of its lists can only be asked for with a POST: a query, which is always a SELECT, and an export. The key has no right to change anything.
- **A little at a time.** What a step did and the place to go on from are saved together, and a file is saved under Bigin's own id. So it can stop at any point and go on, and doing it again copies only what is new. While the owner's screen is open it does one step after the other, and otherwise the schedule goes on, in turns with the copy of the jobs.
- **Every file is checked after it is saved**: it has to be as big as Bigin says, and has to open as what its name says. A file that fails is listed with the reason, and the rest goes on. What did arrive is kept, but doesn't show on a job.
- **A file is stored once.** A photo on a job points to the same file as the backup, so the backup doesn't cost its size again.
- **A photo hangs on its job, and on the visit it was added to, with the date it got in Bigin.** A photo on a note goes to the job or visit that the note is on. It has no kind, and somebody says what is on it when they next open the job (ADR 0020). That is the one change that the app allows on a job that is still copied from Bigin. Nobody can remove such a photo by hand, because it is the backup too. It goes when it is too old to keep, and then from the backup as well (ADR 0031).
- **Other files on a job**, such as a PDF, and photos in a kind that browsers don't show, can be downloaded from the job by the office. They never open inside the app.
- **The backup** is one list for each kind of record, as Bigin exports it, with the notes and a list of all files as CSV. Beside each is the number that Bigin itself gives, where it gives one. Only the owner can download them.

## Considered options

- Copying only the files on jobs and visits: rejected. After Bigin is ended there is no second chance, and the rest is little more.
- Asking for the files of each job: rejected. That is a call for every job and every visit, also for those without any.
- One large file with everything in it: rejected. It can't go on from where it stopped, and one mistake spoils all of it. The storage can be downloaded as a whole with any tool that can read it (README).
- Making small pictures of the photos: left out. It costs time for each one, and the job shows few at once.
