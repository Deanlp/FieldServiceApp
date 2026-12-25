# Visits have a day and a driving order, not a time

Agreed on 25 December 2026.

A **Visit** has a day, a **Technician** and a place in that technician's driving order. It has no start time and no length, because the business does not promise exact times. The **Office** decides the day, the technician and the order by hand.

## Considered Options

- Keep the start time and length, and hide them: rejected, because made-up times cause false overlap warnings and end up in messages to clients.
- Work out the best order automatically: on the later list.

## Consequences

The day board, which places visits by time, is replaced by a planner (#45). Until that ticket lands, the app still asks for a start time.
