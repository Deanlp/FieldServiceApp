/**
 * The Job status lifecycle as data. To add a status, add it to JOB_STATUSES
 * and add its moves to TRANSITIONS; the transition logic doesn't change.
 * (Provisional: the owner will add more steps.)
 */

export const JOB_STATUSES = [
  "New",
  "Scheduled",
  "Awaiting quote approval",
  "Awaiting parts",
  "Ready to invoice",
  "Ready to claim",
  "Invoiced",
  "Claimed",
  "Closed",
  "Cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const CLOSING_OUTCOMES = ["Repaired", "Beyond economic repair", "Quote declined"] as const;
export type Outcome = (typeof CLOSING_OUTCOMES)[number] | "Cancelled";

const FINAL: readonly JobStatus[] = ["Closed", "Cancelled"];

type Applies = "any" | "private" | "warranty";
interface Transition {
  from: JobStatus;
  to: JobStatus;
  for?: Applies;
  /** Outcomes allowed when `to` is Closed. */
  outcomes?: readonly Outcome[];
}

const EARLY_CLOSE: readonly Outcome[] = ["Beyond economic repair", "Quote declined"];

const TRANSITIONS: Transition[] = [
  { from: "New", to: "Scheduled" },
  { from: "New", to: "Awaiting quote approval", for: "private" },
  { from: "New", to: "Awaiting parts" },
  { from: "New", to: "Ready to invoice", for: "private" },
  { from: "New", to: "Ready to claim", for: "warranty" },

  { from: "Scheduled", to: "New" },
  { from: "Scheduled", to: "Awaiting quote approval", for: "private" },
  { from: "Scheduled", to: "Awaiting parts" },
  { from: "Scheduled", to: "Ready to invoice", for: "private" },
  { from: "Scheduled", to: "Ready to claim", for: "warranty" },

  { from: "Awaiting quote approval", to: "Awaiting parts", for: "private" },
  { from: "Awaiting quote approval", to: "Scheduled", for: "private" },
  { from: "Awaiting quote approval", to: "Ready to invoice", for: "private" },

  { from: "Awaiting parts", to: "Scheduled" },

  { from: "Ready to invoice", to: "Invoiced", for: "private" },
  { from: "Ready to invoice", to: "Scheduled", for: "private" },

  { from: "Ready to claim", to: "Claimed", for: "warranty" },
  { from: "Ready to claim", to: "Scheduled", for: "warranty" },

  { from: "Invoiced", to: "Closed", for: "private", outcomes: CLOSING_OUTCOMES },
  { from: "Claimed", to: "Closed", for: "warranty", outcomes: CLOSING_OUTCOMES },
  { from: "Claimed", to: "Ready to claim", for: "warranty" },

  // Any other open status can close early without a repair.
  ...(["New", "Scheduled", "Awaiting quote approval", "Awaiting parts", "Ready to invoice", "Ready to claim"] as const).map(
    (from): Transition => ({ from, to: "Closed", outcomes: EARLY_CLOSE }),
  ),
];

const applies = (t: Transition, warranty: boolean) => !t.for || t.for === "any" || t.for === (warranty ? "warranty" : "private");

export const isFinal = (s: string) => FINAL.includes(s as JobStatus);

/** Statuses the Job can move to next, in a stable order. */
export function nextStatuses(from: string, warranty: boolean): JobStatus[] {
  if (isFinal(from)) return [];
  const targets = new Set(TRANSITIONS.filter((t) => t.from === from && applies(t, warranty)).map((t) => t.to));
  targets.add("Cancelled");
  return JOB_STATUSES.filter((s) => targets.has(s));
}

export type TransitionCheck =
  | { ok: true; outcome: Outcome | null }
  | { ok: false; error: "transition_not_allowed" | "outcome_required" };

export function checkTransition(from: string, to: string, warranty: boolean, outcome: unknown): TransitionCheck {
  if (isFinal(from) || !JOB_STATUSES.includes(to as JobStatus)) return { ok: false, error: "transition_not_allowed" };
  if (to === "Cancelled") return { ok: true, outcome: "Cancelled" };
  const candidates = TRANSITIONS.filter((t) => t.from === from && t.to === to && applies(t, warranty));
  if (candidates.length === 0) return { ok: false, error: "transition_not_allowed" };
  if (to !== "Closed") return { ok: true, outcome: null };

  if (!CLOSING_OUTCOMES.includes(outcome as (typeof CLOSING_OUTCOMES)[number])) return { ok: false, error: "outcome_required" };
  const allowed = candidates.some((t) => t.outcomes?.includes(outcome as Outcome));
  return allowed ? { ok: true, outcome: outcome as Outcome } : { ok: false, error: "transition_not_allowed" };
}
