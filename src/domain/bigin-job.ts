import { line, plain, type BiginRecord } from "./bigin-record";
import type { ClosingReason, JobStatus } from "./job-lifecycle";

/**
 * What a job and a visit in Bigin become here (#39, ADR 0016). Its API calls them Pipelines and Events.
 * Some lists in Bigin were renamed on screen and kept their old value underneath: "Today" shows as "Doing".
 * The API may give either, so both are known here.
 */

export type PartStatus = "Needed" | "Quoted" | "Ordered";
interface Stage {
  /** "Doing" depends on whether a visit is planned: see `doingStatus`. */
  status: JobStatus | "Doing";
  reason?: ClosingReason;
  inWorkshop?: boolean;
  part?: PartStatus;
}

/** Each stage as Bigin's screen shows it. */
export const STAGES: Record<string, Stage> = {
  "Doing": { status: "Doing" },
  "Ready for scheduling": { status: "To book" },
  "Waiting for pricing": { status: "To check", part: "Needed" },
  "Proposal/Price Quote": { status: "Waiting for approval", part: "Quoted" },
  "Negotiation/Review": { status: "Waiting for approval", part: "Quoted" },
  "Parts Ordered": { status: "Waiting for parts", part: "Ordered" },
  "In the workshop": { status: "In progress", inWorkshop: true },
  "To Be Invoiced": { status: "To check" },
  "SMEG tickets to be submitted": { status: "To submit to SMEG" },
  "Closed Job Complete": { status: "Closed", reason: "Repaired" },
  "Quote Declined / Expired after assessment": { status: "Closed", reason: "Client declined" },
  "Closed declined assessment": { status: "Closed", reason: "Client declined" },
  "Closed unable to repair": { status: "Closed", reason: "Can't be repaired" },
};

/** The value underneath, where it isn't what the screen shows. */
const RENAMED = {
  stage: {
    "Today": "Doing", "Appointment Booked": "Ready for scheduling", "Qualification": "Waiting for pricing", "Needs Analysis": "In the workshop", "Invoiced": "To Be Invoiced",
    "Closed Won": "Closed Job Complete", "Closed Lost": "Closed declined assessment", "Quote Declined / Expired": "Quote Declined / Expired after assessment",
  },
  type: { "New Business": "Tumble Dryer", "Existing Business": "Washing Machine", "Extractor Fan": "Extractor" }, // the last one is only our word for it
  result: {
    "No Fault Found": "Assessed - No Fault Found", "Parts needed": "Assessed - Parts needed", "Repair Complete": "Job Complete", "Unit Collected for Workshop repair": "Collected for Workshop repair",
  },
} satisfies Record<string, Record<string, string>>;

/** A choice from one of Bigin's lists as its screen shows it, or "" when nothing is chosen. */
function chosen(list: keyof typeof RENAMED, v: unknown): string {
  const value = line(v);
  if (!value || /^-?none-?$/i.test(value)) return "";
  const names: Record<string, string> = RENAMED[list];
  return Object.hasOwn(names, value) ? names[value]! : value;
}

/** Bigin's "Doing" is a job that is on a day, or that still has to be put on one. */
export const doingStatus = (visitPlanned: boolean): JobStatus => (visitPlanned ? "In progress" : "To book");

const idOf = (v: unknown) => {
  const id = (v as { id?: unknown } | null | undefined)?.id;
  return id === undefined || id === null || id === "" ? null : String(id);
};
const nameOf = (v: unknown) => line((v as { name?: unknown } | null | undefined)?.name);

export interface CopiedJob {
  biginId: string;
  /** What Bigin calls the job, for the report. */
  name: string;
  /** 1234 from "AR1234", or null. */
  number: number | null;
  stage: string;
  contactBiginId: string | null;
  contactName: string;
  companyBiginId: string | null;
  /** Bigin's Client: who sent the job. Empty when it came direct. */
  partner: string;
  reference: string | null;
  warranty: boolean;
  type: string;
  make: string;
  model: string | null;
  serial: string | null;
  problem: string;
  serviceReport: string | null;
  createdAt: number | null;
}

export function copiedJob(r: BiginRecord): CopiedJob {
  const number = /^AR\s*0*([1-9]\d{0,8})$/i.exec(line(r.Job_Number))?.[1];
  const partner = line(r.Client);
  const name = line(r.Deal_Name);
  const created = Date.parse(String(r.Created_Time ?? ""));
  return {
    biginId: String(r.id),
    name: name || line(r.Job_Number) || "No name",
    number: number === undefined ? null : Number(number),
    stage: chosen("stage", r.Stage),
    contactBiginId: idOf(r.Contact_Name),
    contactName: nameOf(r.Contact_Name),
    companyBiginId: idOf(r.Account_Name),
    partner: /^(-?none-?|word of mouth)$/i.test(partner) ? "" : partner,
    reference: line(r.SMEG_Ticket_Number) || null,
    warranty: r.Warranty === true,
    type: chosen("type", r.Type),
    make: line(r.Make),
    model: line(r.Model).toUpperCase() || null,
    serial: line(r.Serial_Number).toUpperCase() || null,
    problem: plain(r.Description) || name || "Nothing written in Bigin",
    serviceReport: plain(r.ServiceReport) || null,
    createdAt: Number.isNaN(created) ? null : created,
  };
}

/** What a technician may have filled in on a visit, each under its own name. `ServiceREport` is how Bigin spells it. */
const FINDINGS: [field: string, label: string][] = [
  ["Reported_Issue", "Reported"], ["Visual_Condition", "Looks"], ["Error_Codes", "Error codes"], ["Tech_Component_Testing", "Tested"],
  ["Primary_Cause_of_Failure", "Cause"], ["Secondary_Damage", "Other damage"], ["Required_Parts", "Parts needed"],
];

const RESULT = "Result in Bigin";
const OURS = new RegExp(`^(${[...FINDINGS.map(([, label]) => label), RESULT].join("|")}): `);

/** Only what the technician wrote on a copied visit, without the lines that the copy adds under it. For a message to the client. */
export function technicianWords(notes: string): string | null {
  const lines = notes.split("\n");
  const added = lines.findIndex((l) => OURS.test(l));
  return (added < 0 ? lines : lines.slice(0, added)).join("\n").trim() || null;
}

export interface CopiedVisit {
  biginId: string;
  name: string;
  jobBiginId: string | null;
  /** YYYY-MM-DD in Cape Town, or null when Bigin's date can't be read. The time isn't used (ADR 0007). */
  date: string | null;
  owner: { name: string; email: string };
  /** Somebody saved a result or a report. */
  done: boolean;
  notes: string | null;
}

export function copiedVisit(r: BiginRecord): CopiedVisit {
  const start = line(r.Start_DateTime);
  const at = Date.parse(start);
  const result = chosen("result", r.Repair_Status);
  const report = plain(r.ServiceREport);
  const findings = FINDINGS.flatMap(([field, label]) => (plain(r[field]) ? [`${label}: ${plain(r[field])}`] : []));
  const notes = [report, ...findings, result && `${RESULT}: ${result}`].filter(Boolean).join("\n");
  const owner = r.Owner as { name?: unknown; email?: unknown } | null | undefined;
  return {
    biginId: String(r.id),
    name: line(r.Event_Title) || "No title",
    jobBiginId: idOf(r.Related_To),
    date: /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : Number.isNaN(at) ? null : new Date(at + 2 * 3_600_000).toISOString().slice(0, 10), // no daylight saving here
    owner: { name: nameOf(owner) || line(owner?.email) || "Nobody", email: line(owner?.email).toLowerCase() },
    done: notes !== "",
    notes: notes || null,
  };
}
