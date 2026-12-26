import { dateInWords, dayInWords } from "./day";
import type { ClosingReason, JobStatus } from "./job-lifecycle";
import { MESSAGE_KINDS, messageKind, type MessageKey } from "./message-wording";

/**
 * Writes the client messages about a Job (#41). Pure: it is given the facts and the wording, and sends nothing.
 * What isn't known stays as the word in square brackets, so that the sender sees it and fills it in. Nothing is guessed.
 * A gate code, a price or a bank detail is never given to it, so none can end up in a message. The one amount is the fee.
 */

export interface MessageContact {
  id: string;
  name: string;
  /** A company is greeted by its whole name. */
  isCompany: boolean;
}

/** Room for the longest wording with the longest report in it. */
export const MAX_MESSAGE = 6000;

/** What the messages need to know about a Job. */
export interface MessageJob {
  number: number;
  status: JobStatus;
  applianceType: string;
  partner: string | null;
  /** The client pays the assessment fee before the visit. */
  clientPays: boolean;
  atAddress: MessageContact;
  billing: MessageContact;
  /** The Visits that aren't done, soonest first. */
  planned: { date: string; technician: string }[];
  /** Somebody has been there. */
  visited: boolean;
  /** What the Technician wrote after the last Visit, in their own words. */
  report: string | null;
  /** The Technician needs parts that nobody has quoted yet. */
  partsNeeded: boolean;
  /** Parts are quoted or approved, and not ordered yet. */
  toOrder: boolean;
  /** The parts that were ordered. `expected` is null until the supplier gives a date. */
  parts: { arrived: boolean; expected: string | null }[];
  reason: ClosingReason | null;
}

/** From the settings, read each time, so that a change shows in the next message. */
export interface MessageSettings {
  messageName: string;
  fee: string | null;
  coverPeriod: string | null;
  wording: Record<MessageKey, string>;
}

/** The two people a message can go to. */
export type Role = "atAddress" | "billing";

/** Who a message goes to unless the sender chooses otherwise. One person in both roles gets it once. */
export function recipients(key: MessageKey, job: Pick<MessageJob, "atAddress" | "billing">): Role[] {
  const roles = messageKind(key)!.roles;
  return job.atAddress.id === job.billing.id ? [roles[0]!] : [...roles];
}

const TITLE = /^(mr|mrs|ms|miss|dr|prof|adv|rev|ds|mnr|mev|mej|me)\.?$/i;
/** The start of a surname, and not a first name: "Van der Merwe", "De Wet". */
const SURNAME = /^(van|von|der|den|de|du|le|la|st)$/i;
const INITIALS = /^(\p{L}|(\p{L}\.)+\p{L}?)$/u;

/** How a message greets somebody: "Nandi", "Mrs Example", or the whole name of a company. Null without a name. */
export function greetingName({ name, isCompany }: Pick<MessageContact, "name" | "isCompany">): string | null {
  const whole = name.trim().replace(/\s+/g, " ");
  if (!whole) return null;
  if (isCompany) return whole;
  const turned = whole.match(/^[^,]+, ?(.+)$/); // "Example, Nandi"
  const words = (turned?.[1] ?? whole).split(" ");
  const first = words[0]!;
  // A title or an initial says nothing by itself.
  return TITLE.test(first) || SURNAME.test(first) || INITIALS.test(first) ? whole : first;
}

/** "Electric oven / hob" reads "electric oven/hob". A type that isn't on the list is an "appliance". */
const applianceInWords = (type: string) => {
  const words = type.trim().toLowerCase().replace(/\s*\/\s*/g, "/");
  return !words || words === "other" ? "appliance" : words;
};

/** When the last part that isn't here yet should be here. Null when that isn't known, or the date has passed. */
function partsDate(job: MessageJob, today: string): string | null {
  const dates = job.parts.filter((p) => !p.arrived).map((p) => p.expected);
  if (dates.length === 0 || dates.includes(null)) return null;
  const last = (dates as string[]).reduce((a, b) => (a > b ? a : b));
  return last < today ? null : dateInWords(last, today);
}

/** A sentence that says how long the work is covered makes no sense until the owner has filled that in. */
const COVER_SENTENCE = /[^.!?\n]*\[cover period\][^.!?\n]*[.!?]*/g;

/** One message, ready to be checked and sent. `today` is the date in Cape Town, such as "2027-01-12". */
export function clientMessage(key: MessageKey, job: MessageJob, settings: MessageSettings, today: string, to: Role = recipients(key, job)[0]!): string {
  const visit = job.planned.find((v) => v.date >= today);
  const values: Record<string, string | null> = {
    name: greetingName(job[to]),
    appliance: applianceInWords(job.applianceType),
    "AR number": `AR${job.number}`,
    fee: settings.fee,
    partner: job.partner,
    day: visit ? dayInWords(visit.date, today) : null,
    technician: visit?.technician ?? null,
    business: settings.messageName,
    date: partsDate(job, today),
    "short report": job.report,
    "cover period": settings.coverPeriod,
  };
  let wording = settings.wording[key];
  if (!settings.coverPeriod?.trim()) wording = wording.replace(COVER_SENTENCE, "").replace(/ {2,}/g, " ");
  const text = wording
    .trim()
    // In one go, so that brackets in a name or a report are left alone.
    .replace(/\[([^\][]+)\]([.!?]?)/g, (asIs, field: string, end: string) => {
      const value = values[field]?.trim();
      if (!value) return asIs;
      return end && /[.!?]$/.test(value) ? value : value + end; // no two full stops after a report
    });
  return `${text}\n\n${settings.messageName.trim() || "[business]"}`;
}

/** The message that fits where the Job stands, or null when none does, so that nothing untrue is offered. */
export function suggestedMessage(job: MessageJob, today: string): MessageKey | null {
  const waiting = job.parts.filter((p) => !p.arrived);
  const allHere = job.parts.length > 0 && waiting.length === 0 && !job.partsNeeded && !job.toOrder;
  /** Closed without a repair, there is nothing to say about what we did. */
  const finished = job.reason === null || job.reason === "Repaired" ? "finished" : null;
  switch (job.status) {
    case "To book":
      if (allHere) return "parts-arrived";
      return job.visited ? null : job.clientPays ? "received-client" : "received-partner";
    case "In progress":
      return job.planned.some((v) => v.date >= today) ? "booked" : null;
    case "To check":
      return job.partsNeeded ? "quote" : finished;
    case "Waiting for approval":
      return "quote";
    case "Waiting for parts":
      if (allHere) return "parts-arrived";
      if (waiting.length === 0) return null;
      return waiting.some((p) => p.expected !== null && p.expected < today) ? "parts-delayed" : "parts-ordered";
    case "To submit to SMEG":
    case "Closed":
      return finished;
  }
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const FIELDS = new Set<string>(["name", ...MESSAGE_KINDS.flatMap((m) => m.fields)]);

/** What the sender still has to fill in: "[day]". Other brackets are their own. */
export const blanks = (text: string): string[] => [...new Set((text.match(/\[[^\][]+\]/g) ?? []).filter((b) => FIELDS.has(b.slice(1, -1))))];

/**
 * A text that somebody changed, now greeting another person: only the name in the greeting is replaced, and every change stays.
 * `original` is the text as it was written for `from`, and shows how far in the greeting is.
 */
export function greetSomebodyElse(changed: string, original: string, from: string | null, to: string | null): string {
  const [old, next] = [from ?? "[name]", to ?? "[name]"];
  const before = original.indexOf(old);
  if (before < 0) return changed;
  const words = Math.max(3, original.slice(0, before).split(/\s+/).length + 1);
  const greeting = new RegExp(`^(\\s*(?:\\S+\\s+){0,${words}}?[^\\p{L}\\p{N}\\s[]*)${escaped(old)}(?![\\p{L}\\p{N}])`, "u");
  return changed.replace(greeting, (_, start: string) => start + next);
}
