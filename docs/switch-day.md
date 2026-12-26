# The day of the switch

How the business goes from Bigin to this app (#58, ADR 0030). The owner picks the day and makes the switch. Choose a quiet day, early in the week, on which the owner is in the office all day.

## Before a day is picked

- [ ] The test records were cleared before the copy was started: **Settings → Clear the test records**. It works once (ADR 0032).
- [ ] The copy from Bigin is on, and has run for at least a week without an error (README, "Connect Bigin").
- [ ] The partners, the assessment fee and the wording of the messages are in **Settings**.
- [ ] Everybody has a login, with the same email as in Bigin, and has signed in on their own phone.
- [ ] The photos have come across, and the backup is saved (README, "Bring the photos across").
- [ ] The owner has a list of everything else that writes to Bigin. See the next part.

## Everything else that writes to Bigin

Each of these has to be moved to the app or stopped, or it goes on filling Bigin where nobody looks. The owner fills in the list. Names and links stay out of this file.

| What it may be | Where to look | What to do with it |
|---|---|---|
| Forms on the website that make a contact or a job | Bigin: Settings, web forms. The website itself | Send them to the office's mailbox, and make the job here |
| Bigin's own workflows, and messages that it sends by itself | Bigin: Settings, workflows | Switch them off on the day |
| The link between Bigin and Zoho Books | Zoho Books: Settings, Integrations | Read the warning below first |
| Email, telephone or WhatsApp that is connected to Bigin | Bigin: Settings, channels and integrations | Disconnect |
| Zapier, Make, Zoho Flow and the like | The account at each of them | Switch off, or point somewhere else |
| Daily routines, scripts and AI assistants that read or fill in jobs, such as an evening wrap-up or a tool that makes quotes | Wherever they are kept | Stop them on the day. Make a new one for this app only when it is still needed |
| People who type into Bigin from a phone or a saved link | Ask everybody | Take the app off the phone, and give them the new address |

**The link with Zoho Books.** Zoho's help says that a contact that is deleted in Bigin can be deleted in Zoho Books too. So never clear out Bigin while the two are linked. Turn the link off first, and then check that a few clients and their invoices are still in Zoho Books. Read the numbers of the quotes and invoices into this app before that (README, "Connect Zoho Books to read it"), because it finds many of them by that link.

## The week before

- [ ] Work on a few real jobs in the app, from booking to closing: open the job and press **Work on this job here**. Use the messages, the visit report on a phone, photos and parts.
- [ ] Write down every problem. Each is put right, or everybody agrees to live with it.
- [ ] Put right what the copy leaves out: **Menu → Copy from Bigin**.
- [ ] Start going through the open jobs: **Menu → Open jobs before the switch**. Look at the status, the people, the partner and the next visit. Something wrong is put right in Bigin. A tick goes away when the job changes afterwards, so leave the busiest jobs for the last day.
- [ ] Tell everybody the day, and that Bigin is only for looking things up from then on.

## On the day

| | Who | What |
|---|---|---|
| 1 | Owner | Tell everybody to stop working in Bigin. Technicians send their reports of the day before first |
| 2 | Office | Stop everything on the list above |
| 3 | Owner | **Menu → Copy from Bigin → Read everything again**, and leave the screen open until it has finished |
| 4 | Office | **Menu → Open jobs before the switch**: go through what isn't ticked yet, or was changed since |
| 5 | Owner | **Menu → Switch from Bigin**: every point says Ready. If one doesn't, it says what is missing |
| 6 | Owner | Look up the highest job number in Bigin itself, type it, and press **Switch to the app** |
| 7 | Office | Make the first new job. It gets the next number |
| 8 | Office | Close the SMEG jobs that are in a claim already: **Jobs → To submit to SMEG → In the claim, close it** |
| 9 | Everybody | Work in the app. A technician sees the visits of today, and can open one and start its report |
| 10 | Owner | At the end of the day, ask everybody what went wrong, and decide: stay, or go back |

## Going back the same day

When something is so wrong that the work stops. It is possible for two days after the switch.

1. **Owner:** tell everybody to stop in the app, and to send the reports that are still on their phones.
2. **Owner:** **Menu → Switch from Bigin → Go back to Bigin**. From then on the app follows Bigin again.
3. **Office:** the same screen lists every job and contact that was changed here. Open each one, type it into Bigin, and press **It's in Bigin**. Photos that were taken here have to be added in Bigin too, or stay on the job here.
4. **Office:** new jobs are on the list as well. Make them in Bigin in the order of the list, so that they most likely get the same numbers again. The history of each job says which number the client was given.
5. **Owner:** start what was stopped in step 2 of the day again.
6. **Owner:** when the list is empty, **Read everything again**, and pick a new day once the problem is solved.

If the app itself doesn't open any more, work in Bigin and go back in the app when it does. The database can also be put back to an earlier moment, but then everything since is lost (docs/privacy.md).

## After it

- For one month Bigin is only for looking things up.
- [ ] The day after: save the last backup, now that nothing changes in Bigin any more. **Menu → Photos and backup of Bigin → Count again**, and then copy. Only new files are copied.
- [ ] Compare the counts on that screen with Bigin, and 20 records at random. Download the backup and keep a copy away from Cloudflare.
- [ ] After a month: turn off the link with Zoho Books, as above. Then the owner ends Bigin, and takes the app's key for it away in Zoho.
- [ ] Switch `biginCopy`, `biginBackup` and `biginSwitch` off in `src/domain/features.ts`. The lists of the backup stay in the storage, until the owner deletes them as an old record (ADR 0031). A copy that somebody downloaded has to be deleted by hand at the same time.
