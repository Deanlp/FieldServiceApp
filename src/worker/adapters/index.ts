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

/** A failed ledger call. `retryable` is true for rate limits, outages and network errors. */
export class LedgerError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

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

/** Bigin: receives Contacts one way (ADR 0005). R2 shapes the operations. */
export interface Crm {}

/** Round-trip driving distance from base to a service address (R3 chooses the provider). */
export interface Distance {
  roundTripKm(from: string, to: string): Promise<number>;
}

export interface Adapters {
  mailer: Mailer;
  ledger: Ledger;
  crm: Crm;
  distance: Distance;
}
