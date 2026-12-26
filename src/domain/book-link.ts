import type { BookKind } from "./book-number";
import { jobRef } from "./job-number";

/** A quote, invoice or purchase order as Zoho Books lists it, with nothing about money or people. */
export interface BookDocument {
  /** Zoho's own id. */
  id: string;
  kind: BookKind;
  number: string;
  /** YYYY-MM-DD, or null when Zoho gives none. */
  date: string | null;
  /** Zoho's word, such as "draft" or "void". */
  status: string;
  /** What is in its reference field. */
  reference: string;
  /** What is in its own extra fields. Only read for a purchase order, which names its job there. */
  extra: string[];
  /** The Bigin job that it hangs on. Null when it hangs on none, and undefined when Zoho's list doesn't say. */
  biginJobId: string | null | undefined;
}

/** A Job that a document may belong to. */
export interface LinkedJob {
  id: string;
  number: number;
  /** Null for a Job that was made here. */
  biginId: string | null;
}

/** Why a document isn't on a Job. */
export type NoLink =
  /** The ways to find the Job disagree, so a person has to say which it is. */
  | "differs"
  /** It names more than one Job. */
  | "several"
  /** It says which Job, but that one isn't here. */
  | "not_here"
  /** Nothing on it says which Job. */
  | "says_nothing"
  | "void";

export type Link = { job: LinkedJob; by: "bigin" | "number" } | { job: null; why: NoLink; detail: string };

/** Every AR number in a text, each once: "AR5590 / ar-5591" gives 5590 and 5591. */
export function jobNumbersIn(texts: string[]): number[] {
  const found = texts.flatMap((text) => [...text.matchAll(/(?<![A-Za-z0-9])AR[\s.:#-]{0,3}0*(\d{1,9})(?!\d)/gi)].map((m) => Number(m[1])));
  return [...new Set(found)].filter((n) => n > 0);
}

/**
 * The Job that a document belongs to: by the Bigin job it hangs on, and otherwise by the AR number on it. When both are there and
 * they aren't about the same Job, nothing is chosen.
 */
export function linkOf(doc: BookDocument, byBiginId: (id: string) => LinkedJob | undefined, byNumber: (number: number) => LinkedJob | undefined): Link {
  const no = (why: NoLink, detail: string): Link => ({ job: null, why, detail });
  if (/^(void|cancel)/i.test(doc.status)) return no("void", `${doc.status} in Zoho Books`);
  const numbers = jobNumbersIn([doc.reference, ...doc.extra]);
  const named = numbers.map(jobRef).join(" and ");

  if (doc.biginJobId) {
    const job = byBiginId(doc.biginJobId);
    if (job) return numbers.every((n) => n === job.number) ? { job, by: "bigin" } : no("differs", `Linked to ${jobRef(job.number)} in Bigin, but it names ${named}`);
    // The Job with that number is another one, or two in Bigin have the same number.
    return numbers.some((n) => byNumber(n)) ? no("differs", `Linked to a job in Bigin that isn't here, but it names ${named}`) : no("not_here", `Its job in Bigin isn't here${named && `. It names ${named}`}`);
  }
  if (numbers.length === 0) return no("says_nothing", doc.reference ? `Its reference is ${doc.reference}` : "");
  if (numbers.length > 1) return no("several", `It names ${named}`);
  const job = byNumber(numbers[0]!);
  return job ? { job, by: "number" } : no("not_here", `There is no ${named} here`);
}
