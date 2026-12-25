import type { Context } from "hono";
import { isSaPhone } from "../domain/phone";
import { afterResponse, nextAttemptAt } from "./background";
import { OutsideSystemError } from "./adapters";
import type { AppContext, Deps } from "./app";
import { hasOutsideAccounts, type BusinessDb } from "./business";
import { loadContacts, type Contact } from "./contacts";
import { logProblem } from "./log";

/**
 * One-way Contact pushes to Zoho Books, switched off since ADR 0009 (`contactPush`), with a visible status
 * and automatic retries. The app is the master: nothing is read back. Zoho Books gets a Contact only once a
 * Quote or invoice needs it (or the Office sends it); after that, every change. Nothing goes to Bigin (ADR 0015).
 */

export type SyncSystem = "zoho_books";

export interface SyncStatus {
  status: "pending" | "ok" | "failed";
  externalId: string | null;
  lastError: string | null;
  lastAttemptAt: number | null;
  nextAttemptAt: number | null;
  syncedAt: number | null;
}

/** As shown on a Contact: null if never sent there. */
export interface SyncStatuses {
  zohoBooks: SyncStatus | null;
}

type SyncRow = {
  contact_id: string;
  system: SyncSystem;
  external_id: string | null;
  external_person_id: string | null;
  status: SyncStatus["status"];
  attempts: number;
  last_error: string | null;
  last_attempt_at: number | null;
  next_attempt_at: number | null;
  synced_at: number | null;
};

/** Where the Contact lives in the other system. */
interface Link {
  externalId: string;
  externalPersonId: string | null;
}

const toStatus = (r: SyncRow): SyncStatus => ({
  status: r.status,
  externalId: r.external_id,
  lastError: r.last_error,
  lastAttemptAt: r.last_attempt_at,
  nextAttemptAt: r.next_attempt_at,
  syncedAt: r.synced_at,
});

/** Pushes one Contact to Zoho Books: update if linked, else link to a match, else create. */
async function pushTo(deps: Deps, c: Contact, link: Link | null): Promise<Link> {
  const phones = c.phones.filter(isSaPhone);
  const contact = { appId: c.id, kind: c.kind, name: c.name, email: c.email, phones, address: c.addresses[0] ?? null };
  let ref;
  if (link) {
    ref = await deps.ledger.updateContact({ contactId: link.externalId, personId: link.externalPersonId }, contact);
  } else {
    const existing = await deps.ledger.findContact({ phones, email: c.email });
    ref = existing ? await deps.ledger.updateContact({ contactId: existing, personId: null }, contact) : await deps.ledger.createContact(contact);
  }
  return { externalId: ref.contactId, externalPersonId: ref.personId };
}

const systemName: Record<SyncSystem, string> = { zoho_books: "Zoho Books" };

async function syncRow(db: BusinessDb, contactId: string, system: SyncSystem) {
  return db.prepare("SELECT * FROM contact_sync WHERE contact_id = ? AND system = ?").bind(contactId, system).first<SyncRow>();
}

export async function syncStatuses(db: BusinessDb, contactId: string): Promise<SyncStatuses> {
  const row = await syncRow(db, contactId, "zoho_books");
  return { zohoBooks: row && toStatus(row) };
}

/**
 * Pushes one Contact to one system now. Never throws for an outside failure:
 * the failure is recorded on the Contact and a retry scheduled when worth it.
 * Quotes and invoices call this for Zoho Books before they need the Payer there.
 */
export async function pushContact(db: BusinessDb, deps: Deps, system: SyncSystem, contactId: string, now: number): Promise<SyncStatus | null> {
  const [contact] = await loadContacts(db, [contactId]);
  if (!contact) return null;
  const row = await syncRow(db, contactId, system);
  const link = row?.external_id ? { externalId: row.external_id, externalPersonId: row.external_person_id } : null;
  try {
    const l = await pushTo(deps, contact, link);
    await db
      .prepare(
        `INSERT INTO contact_sync (contact_id, system, external_id, external_person_id, status, attempts, last_error, last_attempt_at, next_attempt_at, synced_at)
         VALUES (?1, ?2, ?3, ?4, 'ok', 0, NULL, ?5, NULL, ?5)
         ON CONFLICT (contact_id, system) DO UPDATE SET external_id = ?3, external_person_id = ?4, status = 'ok', attempts = 0,
           last_error = NULL, last_attempt_at = ?5, next_attempt_at = NULL, synced_at = ?5`,
      )
      .bind(contactId, system, l.externalId, l.externalPersonId, now)
      .run();
  } catch (e) {
    const known = e instanceof OutsideSystemError;
    if (!known) logProblem(`Unexpected error pushing a Contact to ${systemName[system]}`, e);
    const retryable = known ? e.retryable : true;
    const message = e instanceof Error ? e.message : String(e);
    const attempts = (row?.attempts ?? 0) + 1;
    const next = nextAttemptAt(attempts, retryable, now);
    await db
      .prepare(
        `INSERT INTO contact_sync (contact_id, system, status, attempts, last_error, last_attempt_at, next_attempt_at)
         VALUES (?1, ?2, 'failed', ?3, ?4, ?5, ?6)
         ON CONFLICT (contact_id, system) DO UPDATE SET status = 'failed', attempts = ?3, last_error = ?4, last_attempt_at = ?5, next_attempt_at = ?6`,
      )
      .bind(contactId, system, attempts, message.slice(0, 500), now, next)
      .run();
  }
  return toStatus((await syncRow(db, contactId, system))!);
}

/**
 * After a Contact is edited: queue it for Zoho Books if it is already there, then push after the response.
 * Does nothing while Contact pushes are switched off.
 */
export async function contactSaved(c: Context<AppContext>, contactId: string) {
  const db = c.var.db;
  if (!c.var.deps.features.contactPush || !hasOutsideAccounts(db)) return;
  const now = c.var.deps.clock.now();
  const { meta } = await db.prepare("UPDATE contact_sync SET status = 'pending', next_attempt_at = ? WHERE contact_id = ? AND system = 'zoho_books'").bind(now, contactId).run();
  const deps = c.var.deps;
  if (meta.changes > 0) await afterResponse(c, () => pushContact(db, deps, "zoho_books", contactId, now));
}

/** Retries pushes that are due. Run on a schedule. */
export async function retryDuePushes(db: BusinessDb, deps: Deps, now: number, limit = 20) {
  const { results } = await db
    .prepare(
      `SELECT s.contact_id, s.system FROM contact_sync s JOIN contact c ON c.id = s.contact_id
       WHERE c.business_id = :business AND s.system = 'zoho_books' AND s.status != 'ok' AND s.next_attempt_at IS NOT NULL AND s.next_attempt_at <= ? ORDER BY s.next_attempt_at LIMIT ?`,
    )
    .bind(now, limit)
    .all<{ contact_id: string; system: SyncSystem }>();
  for (const r of results) await pushContact(db, deps, r.system, r.contact_id, now);
  return results.length;
}
