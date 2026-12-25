# SMEG details are tracked in the SMEG portal, not in the app

Agreed on 25 December 2026. Supersedes ADR 0002 where it says that the app generates the monthly **Warranty Claim**.

The app does not track what is entered in the SMEG portal, spares, exchange units, claim money or claim deadlines. A finished **Warranty Job** waits in one status until it is in the monthly claim, and then it is closed (#34, #54). Filtering the jobs by that status shows what the claim still needs.

## Consequences

The Warranty screen, the warranty section on a job and travel km are switched off (`warranty` and `travelKm` in `src/domain/features.ts`). Their tables stay. While the warranty section is off, a **Warranty Job** can move on without a serial number or purchase date, because there is nowhere to add them afterwards.
