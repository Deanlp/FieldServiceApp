# Photos belong to a job, and say what is on them

Agreed on 25 December 2026 (#48).

The owner wants to find the rating plate and the signed release form without scrolling through other photos. Later, AI reads these two.

- **On the job.** A photo hangs on a job, and on a visit when it was taken on one. The office can add one too, such as a form that came by email.
- **A kind.** Rating plate, release form, fault or appliance (`src/domain/photo.ts`). A photo without one, such as an old photo from Bigin, is with the others until somebody in the office says what it is.
- **Two places at the top.** The rating plate is one tap from the top of every job and visit report. The release form is there only when the partner's rule asks for it (ADR 0012).
- **The last one counts.** A new rating plate goes before the one that was there, which stays as an earlier one. The same goes when the office gives another photo that kind (`photo.kind_at`).
- **Readable.** The phone makes a photo smaller before sending it: 2,000 px on the long side, so that the small print on a rating plate stays readable.

## A photo that doesn't go

- It says "Not sent" with "Try again", and tries by itself once a minute and when the connection is back. It never keeps a report from being saved or a job from being closed.
- Its id is made on the phone, so that a photo that is sent twice is there once.
- It is kept only while the app is open, and never stored on the phone (ADR 0003). So the app says to stay open, and asks before the page is left or somebody signs out.
- It is added to the job also when the office moved the visit to somebody else or took it off meanwhile, or closed the job.

## Taking one away

Whoever added a photo can take it away until the report of that visit is in, or the job is closed. The history says so.

## Considered options

- Keeping unsent photos on the phone, as with a typed report: rejected for now. Technicians hardly ever have no signal, and photos of a client's home would then stay on the phone.
- A separate small picture for each photo: left out. The lists load the photo itself, and the ones further down only when they come into view.
