import type { NoteQuestion } from "../../domain/job-note";
import type { BookDocument } from "../../domain/book-link";
import type { BookKind } from "../../domain/book-number";
import type { BiginModule, BiginRecord } from "../../domain/bigin-record";
/**
 * Outside systems the app talks to. Each sits behind an interface so tests can
 * swap in a recording fake and assert on what the app *tried* to do.
 * Operations are added by the tickets that need them.
 */

export interface OutgoingEmail {
  to: string[];
  subject: string;
  text: string;
}

/** Sends sign-in codes and Partner Updates (R4 chooses the provider). */
export interface Mailer {
  /** False while no mail service is set up: then no code can be sent to anyone. */
  ready: boolean;
  send(email: OutgoingEmail): Promise<void>;
}

/** A Contact as the ledger receives it (ADR 0005: the app is master, pushed one way). */
export interface LedgerContact {
  appId: string;
  kind: "person" | "organisation";
  name: string;
  email: string | null;
  /** E.164, e.g. +27821234567. The first is the main number. */
  phones: string[];
  address: { line: string; suburb: string } | null;
}

/** Where a Contact lives in the ledger: the contact, and its primary contact person if it has one. */
export interface LedgerContactRef {
  contactId: string;
  personId: string | null;
}

/** An item (part or service) from the ledger's item list. Prices are ex-VAT ZAR. */
export interface LedgerItem {
  itemId: string;
  sku: string | null;
  name: string;
  description: string | null;
  rate: number;
  unit: string | null;
}

/** A failed call to an outside system. `retryable` is true for rate limits, outages and network errors. */
export class OutsideSystemError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
  ) {
    super(message);
    this.name = "OutsideSystemError";
  }
}

/** A failed Zoho Books call. */
export class LedgerError extends OutsideSystemError {}

/** A failed Bigin call. */
export class CrmError extends OutsideSystemError {}

/** Zoho Books: the ledger of record (ADR 0002). Operations per docs/research/zoho-books-api.md. */
export interface Ledger {
  /** Looks for an existing ledger contact with one of these phone numbers or this email (first-time linking only). */
  findContact(match: { phones: string[]; email: string | null }): Promise<string | null>;
  createContact(contact: LedgerContact): Promise<LedgerContactRef>;
  /** Overwrites the ledger contact with the app's details. `personId` null means "find or add the primary person". */
  updateContact(ref: LedgerContactRef, contact: LedgerContact): Promise<LedgerContactRef>;
  /** Every active item in the item list. */
  listItems(): Promise<LedgerItem[]>;
}

/** The documents in Zoho Books, which are only read (ADR 0028). There is nothing here that writes, and nothing may be added. */
export interface BooksReader {
  /** Whether the app is connected to Zoho Books. */
  ready: boolean;
  /** One page of quotes, invoices or purchase orders. Pages count from 1. */
  page(kind: BookKind, page: number): Promise<{ documents: BookDocument[]; more: boolean }>;
}

/** One page of records from Bigin, and the way to the next one. */
export interface BiginPage {
  records: BiginRecord[];
  next: { token: string; expiresAt: number | null } | null;
}

/** Bigin, which the app only ever reads (ADR 0015). There is nothing here that writes, and nothing may be added. */
export interface Crm {
  /** Whether the app is connected to Bigin. */
  ready: boolean;
  /** Records of one kind that changed after `since`, or all of them when it is null, newest change first. */
  page(module: BiginModule, from: { since: number | null; token: string | null }): Promise<BiginPage>;
  /** The ids of records that were deleted in Bigin, a page at a time, in no order. Pages count from 1. */
  deleted(module: BiginModule, page: number): Promise<{ ids: string[]; more: boolean }>;
}

/** A failed distance lookup (Geoapify). */
export class DistanceError extends OutsideSystemError {}

/** A driving round trip, as two directed legs: they differ with one-way streets and freeway ramps. */
export interface RoundTrip {
  outboundKm: number;
  returnKm: number;
  /** How it was worked out, kept with the figure so a claim can be explained later, e.g. "Geoapify drive (balanced)". */
  method: string;
}

/** Driving distance from the base to a service address and back (docs/research/maps-distance-provider.md). */
export interface Distance {
  roundTrip(base: string, address: string): Promise<RoundTrip>;
}

/** The AI service couldn't read a message. Its message never holds any of the text. */
export class ReaderError extends OutsideSystemError {}

/** One answer of an AI service, with what it took. */
export interface ReaderAnswer {
  answer: unknown;
  /** What the service counts, and charges for above its free amount. */
  tokens: { in: number; out: number };
}

/** The AI service that reads a pasted message for a new Job (ADR 0023). */
export interface JobReader {
  /** Whether the app is connected to one. */
  ready: boolean;
  /** Asks it, and gives back the answer as it is: `checkAnswer` in src/domain/job-note.ts decides what of it counts. */
  read(question: NoteQuestion): Promise<unknown>;
}

/** The kinds of record that Bigin exports as a list. */
export const ARCHIVE_MODULES = ["Contacts", "Accounts", "Pipelines", "Events", "Tasks", "Calls", "Products"] as const;
export type ArchiveModule = (typeof ARCHIVE_MODULES)[number] | "Notes";

/** A file on its way, so that it never has to fit in memory. `size` is null when the sender doesn't say. */
export interface StreamedFile {
  body: ReadableStream;
  size: number | null;
}
export interface BiginNote {
  id: string;
  /** What it is about: a kind of record and its id. */
  module: ArchiveModule | null;
  recordId: string;
  title: string;
  content: string;
  /** Times as Bigin writes them. */
  madeAt: string;
  changedAt: string;
  by: string;
}
export interface BiginFile {
  id: string;
  name: string;
  size: number;
  madeAt: number;
  module: ArchiveModule | null;
  recordId: string;
}

/** Everything in Bigin, to keep before it is cancelled (ADR 0029). It is only read: there is nothing here that writes, and nothing may be added. */
export interface BiginArchive {
  ready: boolean;
  count(module: ArchiveModule): Promise<number>;
  /** Has Bigin make a list of every record of a kind, with all of its fields. Gives an id to ask after it. */
  startExport(module: ArchiveModule): Promise<string>;
  /** Null while Bigin is still busy with it. */
  exported(id: string): Promise<{ count: number } | null>;
  /** The list, as a zip with a CSV file in it. */
  exportFile(id: string): Promise<StreamedFile>;
  /** The next notes and files after an id, lowest id first. None when there are no more. */
  notes(after: string | null): Promise<BiginNote[]>;
  files(after: string | null): Promise<BiginFile[]>;
  file(file: { module: ArchiveModule; recordId: string; id: string }): Promise<StreamedFile | { gone: string }>;
}

export interface Adapters {
  mailer: Mailer;
  ledger: Ledger;
  booksReader: BooksReader;
  crm: Crm;
  biginArchive: BiginArchive;
  distance: Distance;
  jobReader: JobReader;
}
