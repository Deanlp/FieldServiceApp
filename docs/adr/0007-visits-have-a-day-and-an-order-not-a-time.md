# Visits have a day and a driving order, not a time

Agreed on 25 December 2026.

A **Visit** has a day, a **Technician** and a place in that technician's driving order. It has no start time and no length, because the business does not promise exact times. The **Office** decides the day, the technician and the order by hand.

## Considered Options

- Keep the start time and length, and hide them: rejected, because made-up times cause false overlap warnings and end up in messages to clients.
- Work out the best order automatically: on the later list.

## Consequences

- The day board, which placed visits by time, is replaced by a planner (#45): the jobs to book on one side, and each technician's stops in driving order on the other. Visits from before that ticket keep their start time and length in the database, where nothing reads them.
- The place in the day is worked out in the statement that saves it, and moving a stop is "one earlier" or "one later" in the day as it is at that moment. So two people can change the same day at once.
- A visit is Planned or Done. "On my way" and "On site" are gone, with the time and place they noted. "On the way" is a message to the client, and it is noted on the job when somebody opens it (ADR 0017).
- The Live map was one of the parts that are switched off and kept. It showed where technicians were between those two taps, so it is deleted instead, with its table. No phone is asked where it is.
- A job has one planned visit at a time. A copied job may have more, because Bigin does.
- A visit that is taken off its day is deleted, and the job's history says so. One that already has photos stays, so that nothing gets lost.
