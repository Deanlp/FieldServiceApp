import { dayInWords } from "./day";
import { allHere, openParts, type PartCounts } from "./part-status";
import type { ClosingReason, JobStatus } from "./job-lifecycle";

/** What the line about a Job's next step is made of. */
export interface NextFacts {
  status: JobStatus;
  waitsForFee: boolean;
  inWorkshop: boolean;
  /** The first Visit that isn't done. */
  visit: { date: string; technician: string } | null;
  /** Somebody has been there. */
  visited: boolean;
  parts: PartCounts;
  /** Who has to agree to a quote, when that is a Partner. */
  partner: string | null;
  reason: ClosingReason | null;
  closedOn: string | null;
}

/** One line that says what happens next with a Job, for the list and the top of its page. */
export function nextLine(job: NextFacts, today: string): string {
  const day = (iso: string) => dayInWords(iso, today);
  const { needed, quoted, approved, arrived, expected } = job.parts;
  switch (job.status) {
    case "To book":
      if (job.waitsForFee) return "Waiting for the assessment fee";
      if (needed + quoted + approved > 0) return "Order the parts";
      if (allHere(job.parts)) return "All parts are here, book the return visit";
      return job.visited ? "Book the return visit" : "Book the first visit";
    case "In progress":
      if (job.visit && job.visit.date < today) return `No report yet from ${day(job.visit.date)}, ${job.visit.technician}`;
      if (job.visit) return `${job.visit.date === today ? "Today" : day(job.visit.date)} with ${job.visit.technician}`;
      return job.inWorkshop ? "Repair in the workshop" : "No visit is planned";
    case "To check":
      return needed > 0 ? "Check the report, then quote" : "Check the report, then close";
    case "Waiting for approval":
      return `The quote is with ${job.partner ?? "the client"}`;
    case "Waiting for parts":
      if (openParts(job.parts) === 0) return "List the parts";
      if (needed + approved > 0) return "Order the parts";
      if (quoted > 0) return "The parts are quoted";
      if (arrived > 0) return allHere(job.parts) ? "All parts are here" : `${arrived} of ${openParts(job.parts)} parts are here`;
      return expected === null ? "The parts are ordered" : expected < today ? `The parts are late, they were due ${day(expected)}` : `The parts are due ${day(expected)}`;
    case "To submit to SMEG":
      return "Put it in the monthly SMEG claim";
    case "Closed":
      return [job.reason ?? "Closed", job.closedOn && `closed ${day(job.closedOn)}`].filter(Boolean).join(", ");
  }
}
