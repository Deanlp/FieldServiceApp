# Online-only: no offline mode

> Still stands. Confirmed by the owner on 25 December 2026: technicians hardly ever have no signal. One exception was added, below.

The app assumes a working data connection on every device. We deliberately do not build offline storage and sync for technicians. Offline-first roughly doubles the complexity of every write (conflict resolution, queued actions, stale data), and our technicians work in metro Cape Town where mobile data is generally available.

## Consequences

If a technician has no signal, they wait or update the **Job** later. Adding offline support later means reworking how every screen reads and writes data, so revisit this only if lost signal becomes a real operational problem.

## Exception: a visit report that hasn't been sent

What a **Technician** has typed into a visit report stays on the phone until the server has answered that it is saved (#47). Nothing else is stored on the phone. ADR 0019 says how.

## Kept possible

Full offline use is on the later list. To keep it possible, rules and checks live in the API and not in the screens, and the routes for reports and photos take an id made on the phone, so sending something twice never saves it twice (#47, #48).
