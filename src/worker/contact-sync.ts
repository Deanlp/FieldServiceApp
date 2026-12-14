import type { Context } from "hono";
import { OutsideSystemError } from "./adapters";
import type { AppContext, Deps } from "./app";
import { loadContacts, type Contact } from "./contacts";

/**
 * One-way Contact pushes to outside systems (ADR 0005), with a visible status
 * and automatic retries. The app is the master: nothing is read back.
 *
 * - Bigin gets every new or changed Contact.
 * - Zoho Books gets a Contact only once a Quote or invoice needs it (or the
 *   Office sends it); after that, every change.
 */

export type SyncSystem = "zoho_books" | "bigin";
export const SYSTEMS: SyncSystem[] = ["zoho_books", "bigin"];

export interface SyncStatus {
  status: "pending" | "ok" | "failed";
  externalId: string | null;
  lastError: string | null;
  lastAttemptAt: number | null;
  nextAttemptAt: number | null;
  syncedAt: number | null;
}

/** As shown on a Contact: one entry per system, null if never sent there. */
export interface SyncStatuses {
  zohoBooks: SyncStatus | null;
  bigin: SyncStatus | null;
}

type SyncRow = {
  contact_id: string;
  system: SyncSystem;
  external_id: string | null;
  external_person_id: string | null;
  external_module: string | null;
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
  externalModule: string | null;
}

const MINUTE = 60_000;
/** Wait before automatic retry n (after n failures). After the last one, only the Office's Retry tries again. */
const BACKOFF = [5, 15, 60, 180, 720, 1440].map((m) => m * MINUTE);

const toStatus = (r: SyncRow): SyncStatus => ({
  status: r.status,
  externalId: r.external_id,
  lastError: r.last_error,
  lastAttemptAt: r.last_attempt_at,
  nextAttemptAt: r.next_attempt_at,
  syncedAt: r.synced_at,
});

/** Pushes one Contact to one system: update if linked, else link to a match, else create. */
async function pushTo(system: SyncSystem, deps: Deps, c: Contact, link: Link | null): Promise<Link> {
  if (system === "zoho_books") {
    const contact = { appId: c.id, kind: c.kind, name: c.name, email: c.email, phones: c.phones, address: c.addresses[0] ?? null };
    let ref;
    if (link) {
      ref = await deps.ledger.updateContact({ contactId: link.externalId, personId: link.externalPersonId }, contact);
    } else {
      const existing = await deps.ledger.findContact({ phones: c.phones, email: c.email });
      ref = existing ? await deps.ledger.updateContact({ contactId: existing, personId: null }, contact) : await deps.ledger.createContact(contact);
    }
    return { externalId: ref.contactId, externalPersonId: ref.personId, externalModule: null };
  }

  const contact = { appId: c.id, kind: c.kind, name: c.name, email: c.email, phones: c.phones, suburb: c.addresses[0]?.suburb || null };
  const module = c.kind === "person" ? "Contacts" : "Accounts";
  let id;
  if (link && link.externalModule === module) {
    id = await deps.crm.updateContact(link.externalId, contact);
  } else {
    // Never linked, or the Contact changed between person and organisation: Bigin keeps those in different modules.
    const existing = await deps.crm.findContact(c.kind, { phones: c.phones, email: c.email });
    id = existing ? await deps.crm.updateContact(existing, contact) : await deps.crm.createContact(contact);
  }
  return { externalId: id, externalPersonId: null, externalModule: module };
}

const systemName: Record<SyncSystem, string> = { zoho_books: "Zoho Books", bigin: "Bigin" };

async function syncRow(db: D1Database, contactId: string, system: SyncSystem) {
  return db.prepare("SELECT * FROM contact_sync WHERE contact_id = ? AND system = ?").bind(contactId, system).first<SyncRow>();
}

export async function syncStatuses(db: D1Database, contactId: string): Promise<SyncStatuses> {
  const { results } = await db.prepare("SELECT * FROM contact_sync WHERE contact_id = ?").bind(contactId).all<SyncRow>();
  const of = (s: SyncSystem) => {
    const r = results.find((x) => x.system === s);
    return r ? toStatus(r) : null;
  };
  return { zohoBooks: of("zoho_books"), bigin: of("bigin") };
}

/**
 * Pushes one Contact to one system now. Never throws for an outside failure:
 * the failure is recorded on the Contact and a retry scheduled when worth it.
 * Quotes and invoices call this for Zoho Books before they need the Payer there.
 */
export async function pushContact(db: D1Database, deps: Deps, system: SyncSystem, contactId: string, now: number): Promise<SyncStatus | null> {
  const [contact] = await loadContacts(db, [contactId]);
  if (!contact) return null;
  const row = await syncRow(db, contactId, system);
  const link = row?.external_id ? { externalId: row.external_id, externalPersonId: row.external_person_id, externalModule: row.external_module } : null;
  try {
    const l = await pushTo(system, deps, contact, link);
    await db
      .prepare(
        `INSERT INTO contact_sync (contact_id, system, external_id, external_person_id, external_module, status, attempts, last_error, last_attempt_at, next_attempt_at, synced_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'ok', 0, NULL, ?6, NULL, ?6)
         ON CONFLICT (contact_id, system) DO UPDATE SET external_id = ?3, external_person_id = ?4, external_module = ?5, status = 'ok', attempts = 0,
           last_error = NULL, last_attempt_at = ?6, next_attempt_at = NULL, synced_at = ?6`,
      )
      .bind(contactId, system, l.externalId, l.externalPersonId, l.externalModule, now)
      .run();
  } catch (e) {
    const known = e instanceof OutsideSystemError;
    if (!known) console.error(`Unexpected error pushing a Contact to ${systemName[system]}`, e);
    const retryable = known ? e.retryable : true;
    const message = e instanceof Error ? e.message : String(e);
    const attempts = (row?.attempts ?? 0) + 1;
    const next = retryable && attempts <= BACKOFF.length ? now + BACKOFF[attempts - 1]! : null;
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
 * Runs `work` after the response has been sent, so saving a Contact doesn't wait
 * for Bigin or Zoho. Without an execution context (tests), runs it straight away.
 * Work cut short is still picked up by the scheduled retry.
 */
async function afterResponse(c: Context<AppContext>, work: () => Promise<unknown>) {
  let ctx: { waitUntil(p: Promise<unknown>): void } | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  if (ctx) ctx.waitUntil(work().catch((e) => console.error("Contact push failed", e)));
  else await work();
}

/**
 * After a Contact is created or edited: queue it for Bigin (always) and for
 * Zoho Books (only if it is already there), then push after the response.
 */
export async function contactSaved(c: Context<AppContext>, contactId: string) {
  const db = c.env.DB;
  const now = c.var.deps.clock.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO contact_sync (contact_id, system, status, next_attempt_at) VALUES (?1, 'bigin', 'pending', ?2)
         ON CONFLICT (contact_id, system) DO UPDATE SET status = 'pending', next_attempt_at = ?2`,
      )
      .bind(contactId, now),
    db.prepare("UPDATE contact_sync SET status = 'pending', next_attempt_at = ? WHERE contact_id = ? AND system = 'zoho_books'").bind(now, contactId),
  ]);
  const { results } = await db.prepare("SELECT system FROM contact_sync WHERE contact_id = ?").bind(contactId).all<{ system: SyncSystem }>();
  const deps = c.var.deps;
  await afterResponse(c, async () => {
    for (const r of results) await pushContact(db, deps, r.system, contactId, now);
  });
}

/** Retries pushes that are due, in any system. Run on a schedule. */
export async function retryDuePushes(db: D1Database, deps: Deps, now: number, limit = 20) {
  const { results } = await db
    .prepare("SELECT contact_id, system FROM contact_sync WHERE status != 'ok' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?")
    .bind(now, limit)
    .all<{ contact_id: string; system: SyncSystem }>();
  for (const r of results) await pushContact(db, deps, r.system, r.contact_id, now);
  return results.length;
}
