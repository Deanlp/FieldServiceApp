# The switch from Bigin is one button, with a way back for two days

Agreed on 25 December 2026 (#58). It carries out ADR 0006: one day, after which all work happens in the app.

- **Only the owner makes it.** The owner picks the day and presses the button. The app never does it by itself, and neither does an agent.
- **It stays shut while something is red.** The last copy has to have read everything in the last 24 hours and copied in the last hour. Nothing may be left behind, unless the owner says so for exactly those records. A person has to have ticked every open job. The app has to know the highest job number in Bigin. After an earlier try, everything that was done here has to be in Bigin.
- **The owner types the highest number in Bigin.** It has to be the one that the app found. That shows a mistake in a number before the first new job gets the next one, and nobody presses the button by accident.
- **The app looks in Bigin once more** at that moment. When something changed there since the last copy began, it doesn't switch.
- **A tick goes away** when the copy changes something on the job, its visits or its contact afterwards.
- **What the switch does** is what "Work on this job here" does (ADR 0016), for every job and contact at once: `here_at` says since when the copy leaves them alone. The copy is turned off, and refuses to start again.
- **Job numbers carry on** from the highest one in Bigin, also when that job was left behind. Jobs that were made here before the switch keep their number from AR90001 up.

## Going back

The owner can go back for two days. After that there is too much to type over, and it is easier to put the problem right here.

- What nobody changed here follows Bigin again, from the next copy on.
- What was changed here stays as it is and is listed. Somebody types it into Bigin and says so, and from then on Bigin is right for it again. So nothing is lost, and nobody has to remember what was done.
- A job that was made here gives its number back, because Bigin gives out the same one. Its history says which number it had. When it is in Bigin, the one here is closed.
- The next switch needs all of the checks again, with every open job ticked once more.

## Considered options

- Writing the changes back into Bigin: rejected. No code here can write to Bigin (ADR 0015), and one day's work is typed over in little time.
- Putting the whole database back to the moment of the switch: rejected as the usual way. It takes everything along that was done in the meantime, also the reports of the technicians. It stays possible (docs/privacy.md).
- Working in both for a while: rejected. Nobody would know which one is right.
