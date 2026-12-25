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
  /** The Technician needs parts that nobody has ordered yet. */
  partsNeeded: boolean;
  /** Bigin says a quote for the parts was sent. */
  partsQuoted: boolean;
  ordered: number;
  arrived: number;
  /** When the first part that isn't here yet should arrive. */
  expected: string | null;
  /** Who has to agree to a quote, when that is a Partner. */
  partner: string | null;
  reason: ClosingReason | null;
  closedOn: string | null;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Tuesday 12 January", with the year when it isn't this year's. */
export function dayInWords(iso: string, today: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const year = iso.slice(0, 4);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year === today.slice(0, 4) ? "" : ` ${year}`}`;
}

/** One line that says what happens next with a Job, for the list and the top of its page. */
export function nextLine(job: NextFacts, today: string): string {
  const day = (iso: string) => dayInWords(iso, today);
  switch (job.status) {
    case "To book":
      if (job.waitsForFee) return "Waiting for the assessment fee";
      if (job.partsNeeded) return "Order the parts";
      if (job.ordered > 0 && job.arrived === job.ordered) return "All parts are here, book the return visit";
      return job.visited ? "Book the return visit" : "Book the first visit";
    case "In progress":
      if (job.visit && job.visit.date < today) return `No report yet from ${day(job.visit.date)}, ${job.visit.technician}`;
      if (job.visit) return `${job.visit.date === today ? "Today" : day(job.visit.date)} with ${job.visit.technician}`;
      return job.inWorkshop ? "Repair in the workshop" : "No visit is planned";
    case "To check":
      return job.partsNeeded ? "Check the report, then quote" : "Check the report, then close";
    case "Waiting for approval":
      return `The quote is with ${job.partner ?? "the client"}`;
    case "Waiting for parts":
      if (job.partsNeeded) return "Order the parts";
      if (job.arrived > 0) return job.arrived === job.ordered ? "All parts are here" : `${job.arrived} of ${job.ordered} parts are here`;
      if (job.partsQuoted) return "The parts are quoted";
      return job.expected === null ? "The parts are ordered" : job.expected < today ? `The parts are late, they were due ${day(job.expected)}` : `The parts are due ${day(job.expected)}`;
    case "To submit to SMEG":
      return "Put it in the monthly SMEG claim";
    case "Closed":
      return [job.reason ?? "Closed", job.closedOn && `closed ${day(job.closedOn)}`].filter(Boolean).join(", ");
  }
}
