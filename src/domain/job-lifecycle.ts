/**
 * The seven statuses of a Job and what moves it from one to the next (ADR 0011).
 * Pure: routes ask `applyEvent` what should happen and save the answer (see `applyJobEvent` in src/worker/jobs.ts).
 */

import type { PartStatus } from "./part-status";

export const JOB_STATUSES = ["To book", "In progress", "To check", "Waiting for approval", "Waiting for parts", "To submit to SMEG", "Closed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const CLOSING_REASONS = ["Repaired", "Client declined", "Can't be repaired", "Cancelled"] as const;
export type ClosingReason = (typeof CLOSING_REASONS)[number];

export const VISIT_RESULTS = ["Finished", "Parts needed", "Taken to the workshop", "Nobody home", "Can't be repaired"] as const;
export type VisitResult = (typeof VISIT_RESULTS)[number];
export const isVisitResult = (v: unknown): v is VisitResult => VISIT_RESULTS.includes(v as VisitResult);

/** Everything about a Job that its status depends on. */
export interface JobState {
  status: JobStatus;
  /** A Warranty Job of a Partner whose finished Jobs wait for the monthly claim. */
  joinsClaim: boolean;
  feeBeforeVisit: boolean;
  feePaid: boolean;
  inWorkshop: boolean;
  /** A Visit that isn't done yet is on somebody's day. */
  visitPlanned: boolean;
  /** The closing reason. Known before the Job closes when the Technician or the check already settled it. */
  reason: ClosingReason | null;
}

export type JobEvent =
  | { type: "feePaid" }
  | { type: "feeNotPaid" }
  | { type: "visitBooked" }
  | { type: "visitTakenOff" }
  | { type: "visitSaved"; result: VisitResult }
  /** The Office changed the result of the last report. */
  | { type: "reportCorrected"; from: VisitResult; result: VisitResult }
  | { type: "takenToWorkshop" }
  | { type: "workshopDone" }
  | { type: "quoteSent" }
  | { type: "approved"; partsToOrder: boolean }
  | { type: "partsApproved" }
  | { type: "partsOrdered" }
  | { type: "partsArrived" }
  | { type: "partsMissing" }
  /** The Office took a step with a part back, before it was ordered. */
  | { type: "partsBack"; to: PartStatus }
  | { type: "checked"; reason?: unknown }
  | { type: "claimed" }
  | { type: "movedByHand"; to: unknown; reason?: unknown };

export type EventResult = { ok: true; job: JobState } | { ok: false; error: "move_not_allowed" | "reason_required" };

export const isOpen = (status: string) => status !== "Closed";
export const isStatus = (v: unknown): v is JobStatus => JOB_STATUSES.includes(v as JobStatus);
const isReason = (v: unknown): v is ClosingReason => CLOSING_REASONS.includes(v as ClosingReason);

/** What shows beside the status. */
export function jobLabels(job: Pick<JobState, "status" | "feeBeforeVisit" | "feePaid" | "inWorkshop">): string[] {
  const labels = [];
  if (waitsForFee(job)) labels.push("Waiting for fee");
  if (job.inWorkshop && isOpen(job.status)) labels.push("In the workshop");
  return labels;
}
export const waitsForFee = (job: Pick<JobState, "status" | "feeBeforeVisit" | "feePaid">) => job.status === "To book" && job.feeBeforeVisit && !job.feePaid;

/** What happens to a Job. An event that doesn't concern its status leaves it as it is; one that makes no sense there is refused. */
export function applyEvent(job: JobState, event: JobEvent): EventResult {
  const { status } = job;
  const to = (next: JobStatus, more: Partial<JobState> = {}): EventResult => ({ ok: true, job: { ...job, status: next, ...more } });
  const stay = (more: Partial<JobState> = {}) => to(status, more);
  const close = (reason: ClosingReason) => to("Closed", { reason, inWorkshop: false });
  const refuse: EventResult = { ok: false, error: "move_not_allowed" };
  /** Nothing is holding the repair up any more: it goes on in the workshop, or somebody has to go back. */
  const carryOn = job.inWorkshop || job.visitPlanned ? "In progress" : "To book";

  switch (event.type) {
    case "movedByHand": {
      if (!isStatus(event.to) || event.to === status) return refuse;
      if (event.to === "Closed") return isReason(event.reason) ? close(event.reason) : { ok: false, error: "reason_required" };
      return to(event.to, { reason: null });
    }
    case "visitTakenOff":
      return status === "In progress" ? to(carryOn) : stay();
    // A report that comes in after the office closed the Job is kept, and moves nothing.
    case "visitSaved":
      if (!isOpen(status)) return stay();
      if (event.result === "Nobody home") return to("To book", { reason: null });
      if (event.result === "Taken to the workshop") return to("In progress", { reason: null, inWorkshop: true });
      if (event.result === "Finished") return to("To check", { reason: "Repaired", inWorkshop: false });
      return to("To check", { reason: event.result === "Can't be repaired" ? event.result : null });
    // Only while the Job is still where the report took it. Once somebody went on from there, that counts.
    case "reportCorrected": {
      const then = applyEvent(job, { type: "visitSaved", result: event.from });
      if (!isOpen(status) || job.visitPlanned || !then.ok || then.job.status !== status || then.job.inWorkshop !== job.inWorkshop) return stay();
      return applyEvent(event.from === "Taken to the workshop" ? { ...job, inWorkshop: false } : job, { type: "visitSaved", result: event.result });
    }
  }
  if (!isOpen(status)) return refuse;

  switch (event.type) {
    case "feePaid":
      return stay({ feePaid: true });
    case "feeNotPaid":
      return stay({ feePaid: false });
    case "visitBooked":
      return to("In progress", { reason: null });
    case "takenToWorkshop":
      if (status === "To submit to SMEG" || job.inWorkshop) return refuse;
      return to(status === "Waiting for approval" || status === "Waiting for parts" ? status : "In progress", { inWorkshop: true });
    case "workshopDone":
      if (!job.inWorkshop) return refuse;
      return to(status === "In progress" && !job.visitPlanned ? "To book" : status, { inWorkshop: false });
    case "quoteSent":
      return status === "To check" || (status === "In progress" && job.inWorkshop) ? to("Waiting for approval", { reason: null }) : refuse;
    case "approved":
      return status === "Waiting for approval" ? to(event.partsToOrder ? "Waiting for parts" : carryOn) : refuse;
    case "partsApproved":
    case "partsOrdered":
      // Parts ordered while a Visit is still planned don't call it off.
      if (status === "To book" || status === "To check" || status === "Waiting for approval" || (status === "In progress" && job.inWorkshop)) return to("Waiting for parts", { reason: null });
      return stay();
    case "partsArrived":
      return status === "Waiting for parts" ? to(carryOn) : stay();
    case "partsMissing":
      return status === "To book" || (status === "In progress" && job.inWorkshop) ? to("Waiting for parts") : stay();
    case "partsBack":
      if (event.to === "Quoted") return status === "Waiting for parts" ? to("Waiting for approval") : stay();
      return event.to === "Needed" && (status === "Waiting for approval" || status === "Waiting for parts") ? to("To check") : stay();
    case "checked": {
      if (status !== "To check") return refuse;
      const reason = event.reason ?? job.reason;
      if (!isReason(reason)) return { ok: false, error: "reason_required" };
      return job.joinsClaim ? to("To submit to SMEG", { reason, inWorkshop: false }) : close(reason);
    }
    case "claimed":
      return status === "To submit to SMEG" ? close(job.reason ?? "Repaired") : refuse;
  }
}
