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

/** A Contact as Bigin receives it: only what marketing needs (POPIA minimality). */
export interface CrmContact {
  appId: string;
  kind: "person" | "organisation";
  name: string;
  email: string | null;
  /** E.164. The first is the main number. */
  phones: string[];
  suburb: string | null;
}

/**
 * Bigin: receives Contacts one way (ADR 0005), per docs/research/bigin-api.md.
 * A person is a Bigin Contact; an organisation is a Bigin Company. Nothing is read back
 * except the record id, when linking an existing record the first time.
 */
export interface Crm {
  /** Looks for an existing Bigin record of this kind with one of these phone numbers or this email. */
  findContact(kind: CrmContact["kind"], match: { phones: string[]; email: string | null }): Promise<string | null>;
  /** Creates the record (idempotently, keyed on the app's Contact id) and returns its Bigin id. */
  createContact(contact: CrmContact): Promise<string>;
  /** Overwrites the Bigin record with the app's details; returns its id (a new one if it had been deleted in Bigin). */
  updateContact(recordId: string, contact: CrmContact): Promise<string>;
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

export interface Adapters {
  mailer: Mailer;
  ledger: Ledger;
  crm: Crm;
  distance: Distance;
}
